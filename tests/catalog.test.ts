import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { catalogEnvironment, catalogJob, catalogQuery, retrying, searchCatalog } from '../src/catalog.ts'
import { fitLocation, mergeLocations } from '../src/jobs.ts'
import { localView } from '../src/cli-format.ts'
import { localCommand } from '../src/local.ts'

// Each row is its own role. Rows that share a title and company are one role posted in several places.
const row = (id: string, extra: Record<string, unknown> = {}) => ({
  listingId: id, url: `https://boards.example.invalid/jobs/${id}`, title: `Data Scientist ${id}`, companyName: 'Example Co',
  roleFamily: 'DATA_SCIENCE', seniorityLevel: 'SENIOR', jobType: 'EXPERIENCED', employmentType: 'FULL_TIME',
  workplaceType: 'REMOTE', locations: ['Remote, United States'], sponsorship: 'SPONSORS',
  salaryMin: 150000, salaryMax: 190000, salaryCurrency: 'USD', salaryPeriod: 'YEAR', ...extra,
})

test('maps a Tsenta catalog job to a tracker job from its structured fields', () => {
  const job = catalogJob(row('a1'))
  assert.equal(job.source, 'tsenta')
  assert.equal(job.company, 'Example Co')
  assert.equal(job.location, 'Remote, United States')
  assert.equal(job.remote, true)
  assert.equal(job.salaryMin, 150000)
  assert.match(job.description ?? '', /data science · senior · full time · remote · visa: sponsors/)
  // Hourly or non-USD pay is not read as an annual salary.
  assert.equal(catalogJob(row('a2', { salaryPeriod: 'HOUR' })).salaryMin, undefined)
  assert.equal(catalogJob(row('a3', { salaryCurrency: 'EUR' })).salaryMax, undefined)
  assert.equal(catalogJob(row('a4', { workplaceType: 'ONSITE' })).remote, false)
})

test('searches pages up to the limit, and reads details only when asked', async () => {
  const calls: string[] = []
  const api = async (path: string) => {
    calls.push(path)
    if (path.startsWith('/partner/catalog/jobs/')) {
      return { jobSummary: 'Build models.', qualificationsMustHave: ['Python', 'SQL'], skillTags: ['ml'] }
    }
    const cursor = new URLSearchParams(path.split('?')[1]).get('cursor')
    return cursor
      ? { jobs: [row('b2'), row('b3')], pagination: { limit: 2, hasMore: true, nextCursor: 'c2' } }
      : { jobs: [row('b1'), { listingId: 'bad', url: 'http://insecure.invalid', title: 'x' }], pagination: { limit: 2, hasMore: true, nextCursor: 'c1' } }
  }
  const jobs = await searchCatalog('data scientist', 2, { env: 'sandbox', home: '/nonexistent', api })
  assert.deepEqual(jobs.map(job => job.url.split('/').pop()), ['b1', 'b2'])
  assert.match(calls[0], /^\/partner\/catalog\/jobs\?q=data\+scientist&limit=2$/)
  assert.match(calls[1], /cursor=c1/)
  assert.ok(!calls.some(path => path.startsWith('/partner/catalog/jobs/')))

  calls.length = 0
  const detailed = await searchCatalog('data scientist', 1, { env: 'sandbox', home: '/nonexistent', api, details: true })
  assert.deepEqual(calls, ['/partner/catalog/jobs?q=data+scientist&limit=1', '/partner/catalog/jobs/b1'])
  assert.match(detailed[0].description ?? '', /Build models\.\nMust have: Python; SQL\nSkills: ml/)
  await assert.rejects(searchCatalog('x', 5, { env: 'sandbox', home: '/nonexistent', api }), /2 to 120/)
})

test('keeps the listing ID and canApply, and --can-apply asks the catalog for applyable jobs only', async () => {
  const calls: string[] = []
  const api = async (path: string) => {
    calls.push(path)
    return { jobs: [row('c1', { canApply: true }), row('c2', { canApply: false })], pagination: { limit: 2, hasMore: false, nextCursor: null } }
  }
  const jobs = await searchCatalog('designer', 2, { env: 'live', home: '/nonexistent', api, canApply: true })
  assert.match(calls[0], /canApply=true/)
  assert.deepEqual(jobs.map(job => [job.listingId, job.canApply, job.listingEnvironment]), [['c1', true, 'live'], ['c2', false, 'live']])
  const home = mkdtempSync(join(tmpdir(), 'openjobs-catalog-list-'))
  try {
    const { addJobs } = await import('../src/jobs.ts')
    const { updateState } = await import('../src/store.ts')
    updateState(home, state => { addJobs(state, [...jobs, { ...jobs[0], url: 'https://x.invalid/bad', listingId: 'has spaces' }]) })
    const list = await localCommand('list', [], home) as { jobs: { listingId?: string, canApply?: boolean }[] }
    assert.deepEqual(list.jobs.map(job => job.listingId).sort(), ['c1', 'c2', undefined].sort())
    const text = await localCommand('export', ['--format', 'text'], home)
    assert.ok(typeof text === 'string')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('sends search filters to the catalog, and a later read fills in a saved job\'s posting text', async () => {
  const calls: string[] = []
  const api = async (path: string) => {
    calls.push(path)
    if (path.startsWith('/partner/catalog/jobs/')) return { description: 'Build the payments API in TypeScript.' }
    return { jobs: [row('f1')], pagination: { limit: 1, hasMore: false, nextCursor: null } }
  }
  const filters = { country: 'US', workplaceType: 'REMOTE', seniority: 'entry', postedWithinDays: '14', excludeClearance: 'true', excludeCitizenOnly: 'true' }
  const plain = await searchCatalog('software engineer', 1, { env: 'live', home: '/nonexistent', api, filters })
  const query = new URLSearchParams(calls[0].split('?')[1])
  assert.deepEqual([query.get('country'), query.get('workplaceType'), query.get('seniority'), query.get('postedWithinDays'), query.get('excludeClearance'), query.get('excludeCitizenOnly')], ['US', 'REMOTE', 'entry', '14', 'true', 'true'])
  const detailed = await searchCatalog('software engineer', 1, { env: 'live', home: '/nonexistent', api, details: true })
  const home = mkdtempSync(join(tmpdir(), 'openjobs-catalog-details-'))
  try {
    const { addJobs } = await import('../src/jobs.ts')
    const { readState, updateState } = await import('../src/store.ts')
    updateState(home, state => { addJobs(state, plain) })
    const before = readState(home).jobs[0].description
    let result: { updated?: number } = {}
    updateState(home, state => { result = addJobs(state, detailed) })
    assert.equal(result.updated, 1)
    const after = readState(home).jobs[0].description
    assert.ok(after.length > before.length)
    assert.match(after, /payments API/)
    // A shorter text never replaces a longer one.
    updateState(home, state => { result = addJobs(state, plain) })
    assert.equal(result.updated, undefined)
    assert.equal(readState(home).jobs[0].description, after)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('rejects search filters it cannot send, before any search is spent', async () => {
  const home = mkdtempSync(join(tmpdir(), 'openjobs-catalog-filters-'))
  try {
    await assert.rejects(localCommand('search', ['engineer', '--country', 'USA'], home), /two-letter country code/)
    await assert.rejects(localCommand('search', ['engineer', '--workplace', 'office'], home), /--workplace must be one of remote, hybrid, onsite/)
    await assert.rejects(localCommand('search', ['engineer', '--sponsorship', 'maybe'], home), /--sponsorship must be one of/)
    await assert.rejects(localCommand('search', ['engineer', '--days', '45'], home), /--days/)
    await assert.rejects(localCommand('search', ['engineer', '--remote', '--workplace', 'onsite'], home), /either --remote or --workplace/)
    await assert.rejects(localCommand('search', ['engineer', '--source', 'greenhouse', '--board', 'x', '--country', 'US'], home), /apply only to the Tsenta jobs database/)
    await assert.rejects(localCommand('search', ['engineer', '--source', 'greenhouse', '--board', 'x', '--no-clearance'], home), /apply only to the Tsenta jobs database/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('picks the key environment and explains how to search without a key', async () => {
  const home = mkdtempSync(join(tmpdir(), 'openjobs-catalog-'))
  const saved = process.env.TSENTA_PARTNER_KEY
  try {
    delete process.env.TSENTA_PARTNER_KEY
    assert.throws(() => catalogEnvironment(home), (error: Error & {code: string}) =>
      error.message.startsWith('Run openjobs login to search the Tsenta jobs database: 100 free searches.') && /--source greenhouse/.test(error.message) && error.code === 'login_required')
    assert.equal(catalogEnvironment(home, 'live'), 'live')
    process.env.TSENTA_PARTNER_KEY = 'sk_live_example'
    assert.equal(catalogEnvironment(home), 'live')
    process.env.TSENTA_PARTNER_KEY = 'sk_test_example'
    assert.equal(catalogEnvironment(home), 'sandbox')
    delete process.env.TSENTA_PARTNER_KEY
    await assert.rejects(localCommand('search', ['engineer'], home), /Run openjobs login/)
    await assert.rejects(localCommand('search', ['engineer', '--board', 'stripe'], home), /--board applies/)
    await assert.rejects(localCommand('search', ['engineer', '--source', 'greenhouse', '--board', 'x', '--details'], home), /only to the Tsenta/)
  } finally {
    if (saved === undefined) delete process.env.TSENTA_PARTNER_KEY
    else process.env.TSENTA_PARTNER_KEY = saved
    rmSync(home, { recursive: true, force: true })
  }
})

test('CLI formats default Tsenta search in human mode while keeping --json and cloud JSON output', t => {
  const root = mkdtempSync(join(tmpdir(), 'openjobs-catalog-cli-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const mock = join(root, 'catalog-mock.mjs')
  writeFileSync(mock, `
    globalThis.fetch = async (url) => {
      if (url.pathname === '/api/v1/partner/catalog/jobs') {
        return Response.json({
          jobs: [
            { listingId: 'c1', url: 'https://boards.example.invalid/jobs/c1', title: 'Data Scientist', companyName: 'Example Co', canApply: true },
            { listingId: 'c2', url: 'https://boards.example.invalid/jobs/c2', title: 'ML Engineer', companyName: 'Other Co', canApply: false },
          ],
          pagination: { limit: 2, hasMore: false, nextCursor: null },
        })
      }
      if (url.pathname === '/api/v1/partner/usage') {
        return Response.json({ home: 'remote', total: 1, jobs: [] })
      }
      throw new Error('Unexpected request: ' + url.pathname)
    }
  `)
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  const run = (args: string[]) => spawnSync(process.execPath, ['--import', pathToFileURL(mock).href, cli, ...args], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: root,
      XDG_CONFIG_HOME: join(root, 'config'),
      TSENTA_PARTNER_KEY: 'sk_test_' + 'k'.repeat(43),
    },
    timeout: 10_000,
  })

  const human = run(['search', 'data scientist', '--limit', '2', '--home', join(root, 'human')])
  assert.equal(human.status, 0, human.stderr)
  assert.equal(human.stderr, '')
  assert.doesNotMatch(human.stdout, /^\{/)
  assert.match(human.stdout, /2 added · 0 already saved/)
  assert.match(human.stdout, /Data Scientist · Example Co · Tsenta can apply/)
  assert.match(human.stdout, /ML Engineer · Other Co(?! · Tsenta can apply)/)

  const machine = run(['search', 'data scientist', '--limit', '2', '--home', join(root, 'json'), '--json'])
  assert.equal(machine.status, 0, machine.stderr)
  const parsed = JSON.parse(machine.stdout)
  assert.equal(parsed.source, 'tsenta')
  assert.equal(parsed.environment, 'sandbox')
  assert.equal(parsed.added, 2)

  // Cloud responses must still render as JSON even when their payload has localView-like keys.
  const cloudOut = run(['cloud', 'usage', '--home', join(root, 'human')])
  assert.equal(cloudOut.status, 0, cloudOut.stderr)
  assert.equal(JSON.parse(cloudOut.stdout).environment, 'sandbox')
})

test('a refusal after jobs were returned keeps them: paging stops, and a failed detail read keeps the job without a description', async () => {
  const refused = (status: number, code: string, retryAfterSeconds?: number) =>
    Object.assign(new Error(`Tsenta HTTP ${status} ${code}.`), { cloudFailure: { status, code, retryAfterSeconds } })
  const pages = (second: Error) => async (path: string) => {
    if (new URLSearchParams(path.split('?')[1]).get('cursor')) throw second
    return { jobs: [row('p1'), row('p2')], pagination: { hasMore: true, nextCursor: 'c1' } }
  }
  const out = await searchCatalog('data scientist', 10, { env: 'live', home: '/nonexistent', api: pages(refused(402, 'out_of_credits')) })
  assert.deepEqual(out.map(job => job.listingId), ['p1', 'p2'])
  assert.deepEqual(out.stopped, { status: 402, code: 'out_of_credits', after: 2 })
  const limited = await searchCatalog('data scientist', 10, { env: 'live', home: '/nonexistent', api: pages(refused(429, 'rate_limited', 20)) })
  assert.deepEqual(limited.stopped, { status: 429, code: 'rate_limited', retryAfterSeconds: 20, after: 2 })
  // Other failures, and a refusal before any job, still fail the search.
  await assert.rejects(searchCatalog('data scientist', 10, { env: 'live', home: '/nonexistent', api: pages(refused(500, 'request_failed')) }), /500/)
  await assert.rejects(searchCatalog('data scientist', 10, { env: 'live', home: '/nonexistent', api: async () => { throw refused(402, 'out_of_credits') } }), /402/)

  const reads: string[] = []
  const details = async (path: string) => {
    reads.push(path)
    if (path === '/partner/catalog/jobs/d2') throw refused(402, 'out_of_credits')
    if (path.startsWith('/partner/catalog/jobs/')) return { jobSummary: 'Build models.' }
    return { jobs: [row('d1'), row('d2'), row('d3')], pagination: { hasMore: false, nextCursor: null } }
  }
  const described = await searchCatalog('data scientist', 3, { env: 'live', home: '/nonexistent', api: details, details: true })
  assert.deepEqual(described.map(job => job.listingId), ['d1', 'd2', 'd3'])
  assert.match(described[0].description ?? '', /Build models/)
  assert.doesNotMatch(described[1].description ?? '', /Build models/)
  assert.ok(!reads.includes('/partner/catalog/jobs/d3'))
  assert.deepEqual(described.stopped, { status: 402, code: 'out_of_credits', after: 1, detailsSkipped: true })
})

// Runs a CLI command in this process against a mocked Tsenta API, signed in with a sandbox key.
async function withTsenta<T>(answer: (url: URL) => Response | Promise<Response>, run: () => Promise<T>) {
  const saved = { fetch: globalThis.fetch, key: process.env.TSENTA_PARTNER_KEY, config: process.env.XDG_CONFIG_HOME }
  const config = mkdtempSync(join(tmpdir(), 'openjobs-catalog-config-'))
  globalThis.fetch = (async (url: string | URL) => answer(new URL(String(url)))) as typeof fetch
  process.env.TSENTA_PARTNER_KEY = 'sk_test_' + 'k'.repeat(43)
  process.env.XDG_CONFIG_HOME = config
  try {
    return await run()
  } finally {
    globalThis.fetch = saved.fetch
    for (const [name, value] of [['TSENTA_PARTNER_KEY', saved.key], ['XDG_CONFIG_HOME', saved.config]] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    rmSync(config, { recursive: true, force: true })
  }
}

type SearchResult = { matched: number, added: number, duplicates: number, merged?: number, jobs: { listingId?: string, location: string, new: boolean, id: string }[] }

test('a repeat search lists every job it matched, each marked new or already saved', async t => {
  const home = mkdtempSync(join(tmpdir(), 'openjobs-catalog-repeat-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  let ids = ['r1', 'r2', 'r3']
  const answer = (url: URL) => url.pathname.endsWith('/catalog/usage')
    ? Response.json({ plan: 'pay_as_you_go', freeAllowance: 100, freeRemaining: 90, freeJobsPerSearch: 50 })
    : Response.json({ jobs: ids.map(id => row(id)), pagination: { hasMore: false, nextCursor: null } })
  const first = await withTsenta(answer, () => localCommand('search', ['data scientist', '--limit', '15'], home)) as SearchResult
  assert.deepEqual([first.matched, first.added, first.duplicates], [3, 3, 0])
  assert.ok(first.jobs.every(job => job.new))
  ids = ['r2', 'r4', 'r1', 'r3', 'r5']
  const again = await withTsenta(answer, () => localCommand('search', ['data scientist', '--limit', '15'], home)) as SearchResult
  // Every match, in the order the jobs database ranked them, not only the two new ones.
  assert.deepEqual(again.jobs.map(job => [job.listingId, job.new]), [['r2', false], ['r4', true], ['r1', false], ['r3', false], ['r5', true]])
  assert.deepEqual([again.matched, again.added, again.duplicates], [5, 2, 3])
  const human = localView(again) ?? ''
  assert.match(human, /5 matched · 2 added · 3 already saved/)
  assert.match(human, /Data Scientist r2 · Example Co {2}· {2}Remote, United States {2}· {2}already saved/)
  assert.match(human, /Data Scientist r4 · Example Co {2}· {2}Remote, United States {2}· {2}new/)
  // import still lists only what it added.
  const imported = await localCommand('import', ['https://boards.example.invalid/jobs/r1', 'https://boards.example.invalid/jobs/i1'], home) as SearchResult
  assert.deepEqual([imported.added, imported.duplicates, imported.jobs.length, imported.matched], [1, 1, 1, undefined])
})

test('the same role posted in several cities is one job with every location, and its other postings cost no detail reads', async t => {
  const home = mkdtempSync(join(tmpdir(), 'openjobs-catalog-cities-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const city = (id: string, place: string, extra: Record<string, unknown> = {}) =>
    row(id, { title: 'Backend Engineer', companyName: 'Acme', locations: [place], workplaceType: 'ONSITE', ...extra })
  let page = [
    city('a1', 'Austin, TX'), city('a2', 'Denver, CO'), city('a3', 'Austin, TX', { title: 'Backend engineer,' }),
    city('b1', 'Austin, TX', { companyName: 'Other Co' }),
    city('c1', 'Boston, MA', { url: 'https://careers.acme.invalid/jobs/c1' }),
    city('a4', 'Seattle, WA'),
  ]
  const reads: string[] = []
  const answer = (url: URL) => {
    if (url.pathname.endsWith('/catalog/usage')) return Response.json({ plan: 'pay_as_you_go', freeRemaining: 0 })
    if (url.pathname.startsWith('/api/v1/partner/catalog/jobs/')) {
      reads.push(url.pathname.split('/').pop()!)
      return Response.json({ jobSummary: 'Build the API.' })
    }
    return Response.json({ jobs: page, pagination: { hasMore: false, nextCursor: null } })
  }
  const found = await withTsenta(answer, () => localCommand('search', ['backend engineer', '--limit', '15', '--details'], home)) as SearchResult
  assert.deepEqual(found.jobs.map(job => [job.listingId, job.location]), [
    ['a1', 'Austin, TX; Denver, CO; Seattle, WA'], ['b1', 'Austin, TX'], ['c1', 'Boston, MA']])
  assert.equal(found.merged, 3)
  // Only the postings kept are read, so the other cities cost nothing more.
  assert.deepEqual(reads, ['a1', 'b1', 'c1'])
  const human = localView(found) ?? ''
  assert.match(human, /3 postings of the same roles in other locations merged/)

  // A later search that ranks another city's posting first finds the role already saved, and adds the new city.
  page = [city('a5', 'Chicago, IL'), city('a2', 'Denver, CO')]
  const later = await withTsenta(answer, () => localCommand('search', ['backend engineer', '--limit', '15'], home)) as SearchResult
  assert.deepEqual(later.jobs.map(job => [job.id, job.new]), [[found.jobs[0].id, false]])
  assert.deepEqual([later.added, later.duplicates, later.merged], [0, 1, 1])
  assert.equal(later.jobs[0].location, 'Austin, TX; Denver, CO; Seattle, WA; Chicago, IL')
  const { readState } = await import('../src/store.ts')
  assert.equal(readState(home).jobs.length, 3)

  // A saved job keeps at most 200 characters of places, and says how many more there are.
  const many = fitLocation(mergeLocations(...Array.from({ length: 40 }, (_, i) => `City Number ${i}, ST`)))
  assert.ok(many.length <= 200)
  assert.match(many, /^City Number 0, ST; .*; City Number 8, ST; and 31 more$/)
  assert.equal(fitLocation(mergeLocations(many, 'City Number 1, ST')), many)
  assert.equal(fitLocation('Austin;Denver'), 'Austin;Denver')
})

test('rate limited and timed out reads are tried again, at most 3 times and 20s, and nothing that may have been charged is', async () => {
  const refused = (status: number, code: string, retryAfterSeconds?: number) =>
    Object.assign(new Error(`Tsenta HTTP ${status} ${code}.`), { cloudFailure: { status, code, retryAfterSeconds } })
  const run = async (failures: Error[], path = '/partner/catalog/jobs?q=x', options?: { method: string }) => {
    const waits: number[] = []
    let calls = 0
    const api = retrying(async () => {
      calls++
      const failure = failures.shift()
      if (failure) throw failure
      return { ok: true }
    }, { sleep: async ms => { waits.push(ms) }, random: () => 0.5 })
    const result = await api(path, options).catch((error: Error & { cloudFailure?: unknown }) => error)
    return { result, waits, calls }
  }
  // Retry-After is followed.
  assert.deepEqual(await run([refused(429, 'rate_limited', 2)]), { result: { ok: true }, waits: [2000], calls: 2 })
  // Without it: about 1s, then 2s.
  assert.deepEqual(await run([refused(503, 'catalog_query_timeout'), refused(429, 'request_failed')]), { result: { ok: true }, waits: [1000, 2000], calls: 3 })
  // Three refusals end with a clear error that keeps the failure for the search's own handling.
  const out = await run([refused(429, 'rate_limited', 1), refused(429, 'rate_limited', 1), refused(429, 'rate_limited', 30)])
  assert.equal(out.calls, 3)
  assert.match(String((out.result as Error).message), /^Tsenta HTTP 429 rate_limited: Tsenta's rate limit still refused this after 3 tries\. Wait 30s, then search again\. Refused requests are not charged\./)
  assert.deepEqual((out.result as { cloudFailure?: unknown }).cloudFailure, { status: 429, code: 'rate_limited', retryAfterSeconds: 30, tries: 3 })
  // A wait past the 20s budget is not made.
  const long = await run([refused(429, 'rate_limited', 45)])
  assert.deepEqual([long.calls, long.waits], [1, []])
  assert.match(String((long.result as Error).message), /after 1 try\. Wait 45s/)
  // Never tried again: a quota, out of credit, a 503 a search may have been charged for, a write, a dropped connection.
  for (const [failure, path, options] of [
    [refused(429, 'jobs_quota_exceeded')], [refused(402, 'out_of_credits')], [refused(503, 'request_failed')],
    [refused(429, 'rate_limited', 1), '/partner/applications', { method: 'POST' }], [new Error('Tsenta request interrupted.')],
  ] as const) {
    const once = await run([failure], path, options)
    assert.deepEqual([once.calls, once.waits, once.result], [1, [], failure])
  }
  // Usage reads are never charged, so any 503 there is tried again.
  assert.equal((await run([refused(503, 'request_failed')], '/partner/catalog/usage')).calls, 2)
})

test('search tries a rate limited request again through the real client, after Retry-After', async t => {
  const home = mkdtempSync(join(tmpdir(), 'openjobs-catalog-retry-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  let searches = 0
  const answer = (url: URL) => {
    if (url.pathname.endsWith('/catalog/usage')) return Response.json({ plan: 'pay_as_you_go', freeRemaining: 0 })
    if (++searches === 1) return Response.json({ code: 'rate_limited' }, { status: 429, headers: { 'retry-after': '0' } })
    return Response.json({ jobs: [row('t1')], pagination: { hasMore: false, nextCursor: null } })
  }
  const result = await withTsenta(answer, () => localCommand('search', ['data scientist'], home)) as SearchResult
  assert.equal(searches, 2)
  assert.equal(result.added, 1)
})

test('a hyphen inside a word is sent as a space, so both spellings of a title match', async () => {
  assert.equal(catalogQuery(' Full-Stack  engineer '), 'Full Stack engineer')
  assert.equal(catalogQuery('front‑end developer'), 'front end developer')
  // A leading "-" excludes a word, and other punctuation is the server's to read.
  assert.equal(catalogQuery('engineer -senior'), 'engineer -senior')
  assert.equal(catalogQuery('C++ developer - remote'), 'C++ developer - remote')
  const calls: string[] = []
  await searchCatalog('full-stack engineer', 1, { env: 'live', home: '/nonexistent', api: async path => {
    calls.push(path)
    return { jobs: [], pagination: { hasMore: false, nextCursor: null } }
  } })
  assert.equal(new URLSearchParams(calls[0].split('?')[1]).get('q'), 'full stack engineer')
})

test('a job that needs a clearance or US citizenship says so in its summary', async () => {
  const { catalogJob } = await import('../src/catalog.ts')
  const plain = catalogJob(row('c0')).description ?? ''
  assert.doesNotMatch(plain, /clearance|citizens/)
  const gated = catalogJob({ ...row('c1'), clearanceRequired: true, citizenOnly: true }).description ?? ''
  assert.match(gated, /requires a security clearance/)
  assert.match(gated, /US citizens only/)
})

test('a search says when match scores did not use the posting text', async t => {
  const home = mkdtempSync(join(tmpdir(), 'openjobs-catalog-titles-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  await localCommand('profile', ['--keywords', 'python'], home)
  const answer = (url: URL) => {
    if (url.pathname.endsWith('/catalog/usage')) return Response.json({ plan: 'pay_as_you_go', freeAllowance: 100, freeRemaining: 90, freeJobsPerSearch: 50 })
    if (url.pathname.startsWith('/api/v1/partner/catalog/jobs/')) return Response.json({ jobSummary: 'Build services in Python.' })
    return Response.json({ jobs: [row('t1')], pagination: { hasMore: false, nextCursor: null } })
  }
  const plain = await withTsenta(answer, () => localCommand('search', ['data scientist'], home))
  assert.match(localView(plain) ?? '', /not the posting text\. Add --details/)
  const detailed = await withTsenta(answer, () => localCommand('search', ['data scientist', '--details'], home))
  assert.doesNotMatch(localView(detailed) ?? '', /not the posting text/)
  // The posting text read above is kept, so a later plain search of the same job has nothing to warn about.
  const later = await withTsenta(answer, () => localCommand('search', ['data scientist'], home))
  assert.doesNotMatch(localView(later) ?? '', /not the posting text/)
})
