import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { catalogEnvironment, catalogJob, searchCatalog } from '../src/catalog.ts'
import { localCommand } from '../src/local.ts'

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  listingId: id, url: `https://boards.example.invalid/jobs/${id}`, title: 'Data Scientist', companyName: 'Example Co',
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
  const filters = { country: 'US', workplaceType: 'REMOTE', seniority: 'entry', postedWithinDays: '14' }
  const plain = await searchCatalog('software engineer', 1, { env: 'live', home: '/nonexistent', api, filters })
  const query = new URLSearchParams(calls[0].split('?')[1])
  assert.deepEqual([query.get('country'), query.get('workplaceType'), query.get('seniority'), query.get('postedWithinDays')], ['US', 'REMOTE', 'entry', '14'])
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
