import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { searchFeed } from '../src/feeds.ts'
import { resumeProfile } from '../src/files.ts'
import { addJobs, trackJob } from '../src/jobs.ts'
import { localCommand } from '../src/local.ts'
import { readState, updateState } from '../src/store.ts'

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const file = (name: string) => fileURLToPath(new URL('../examples/' + name, import.meta.url))

function temp(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'openjobs-test-'))
  t.after(() => rmSync(path, {force: true, recursive: true}))
  return join(path, 'userdata')
}

function run(home: string, args: string[], ok = true) {
  const result = spawnSync(process.execPath, [cli, '--json', ...args, '--home', home], {
    encoding: 'utf8', env: { PATH: process.env.PATH },
  })
  assert.equal(result.status, ok ? 0 : 1, result.stderr)
  assert.equal(ok ? result.stderr : result.stdout, '')
  return JSON.parse(ok ? result.stdout : result.stderr)
}

test('help, version, errors and read-only commands work without initializing a profile', t => {
  const home = temp(t)
  const {commands, statuses} = run(home, ['help'])
  assert.match(commands.list.usage, /--min-score/)
  assert.ok(statuses.includes('shortlisted'))
  assert.equal(run(home, ['--version']).name, '@tsenta/openjobs')
  assert.equal(run(home, ['list']).total, 0)
  assert.match(run(home, ['show', 'missing'], false).error, /Unknown job/)
  assert.match(run(home, ['list', '--limit', '100.0'], false).error, /whole number/)
  assert.match(run(home, ['not-real'], false).error, /Unknown command/)
  assert.throws(() => statSync(home), { code: 'ENOENT' })
})

test('CLI demo ranks the right jobs, supports review, tracker, draft files and export', t => {
  const home = temp(t)
  const demo = run(home, ['demo'])
  assert.equal(demo.total, 8)
  assert.equal(demo.jobs[0].company, 'Daybreak')
  assert.ok(demo.jobs[0].score > demo.jobs.at(-1).score)
  assert.match(demo.jobs[0].reasons.join(' '), /TypeScript/)
  const id = demo.jobs[0].id
  assert.equal(run(home, ['list', '--min-score', '90']).total, 1)
  assert.equal(run(home, ['list', '--status', 'saved', '--limit', '1']).jobs.length, 1)
  assert.equal(run(home, ['show', id]).title, 'Product Engineer')
  assert.ok(run(home, ['demo'], false).error.includes('empty'))
  const out = join(home, 'drafts')
  const packet = run(home, ['prepare', id, '--out', out])
  assert.equal(packet.files.length, 3)
  assert.ok(packet.evidence.length > 0)
  assert.equal(packet.resume, null)
  assert.ok(!JSON.stringify(packet).includes("riley@example.invalid"))
  for (const path of packet.files) {
    assert.match(readFileSync(path, 'utf8'), /Daybreak/)
    if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600)
  }
  assert.match(run(home, ['prepare', id, '--out', out], false).error, /exists/)
  assert.equal(run(home, ['track', id, 'shortlist'], false).code, 'invalid_status')
  assert.equal(run(home, ['track', id, 'interview', '--notes', 'Team call']).status, 'interview')
  assert.equal(run(home, ['show', id]).notes, 'Team call')
  assert.equal(run(home, ['import', file('jobs.csv')]).duplicates, 8)
  assert.equal(run(home, ['show', id]).status, 'interview')
  const tracker = run(home, ['export'])
  assert.ok(Array.isArray(tracker))
  const shortlist = run(home, ['export', '--status', 'shortlisted'])
  assert.equal(shortlist.length, 1)
  assert.ok(shortlist.every((item: {status: string}) => item.status === 'shortlisted'))
  const selected = run(home, ['export', '--min-score', '60', '--limit', '2', '--offset', '1'])
  assert.deepEqual(selected, tracker.slice(1, 3))
  assert.ok(!JSON.stringify(tracker).includes('riley@example'))
  const path = join(home, 'tracker.csv')
  assert.equal(run(home, ['export', '--format', 'csv', '--out', path]).total, 8)
  assert.match(readFileSync(path, 'utf8'), /Team call/)
  assert.equal(run(home, ['export', '--out', path], false).code, 'output_exists')
  if (process.platform !== 'win32') {
    assert.equal(statSync(home).mode & 0o777, 0o700)
    assert.equal(statSync(join(home,'state.json')).mode & 0o777, 0o600)
  }
})

test('profile import handles Markdown, text, CLI overrides and reranking', async t => {
  const home = temp(t)
  await localCommand('import', [file('jobs.csv')], home)
  assert.ok(readState(home).jobs.every(job => job.score === 0))
  const result = run(home, ['init', '--resume', file('resume.md'), '--email', 'override@example.invalid', '--remote', '--keywords', 'TypeScript, React, Node.js', '--min-salary', '150000'])
  assert.equal(result.profile.email, 'override@example.invalid')
  assert.equal(result.profile.name, 'Riley Chen')
  assert.equal(result.profile.phone, '+1 202 555 0142')
  assert.equal(result.profile.resume, undefined)
  assert.ok(result.profile.remote)
  assert.match(run(home, ['profile', '--full']).profile.resume, /PostgreSQL/)
  const before = readState(home)
  assert.equal(before.jobs[0].company, 'Daybreak')
  await localCommand('profile', ['--keywords', 'forecasting,inventory', '--onsite', '--min-salary', '0'], home)
  assert.equal(readState(home).jobs[0].company, 'Sprig')
  const second = join(home, 'new.txt')
  writeFileSync(second, 'Casey Park\nSystems Engineer')
  await localCommand('profile', ['--resume', second], home)
  assert.equal(readState(home).profile.email, '')
  await assert.rejects(localCommand('profile', ['--min-salary', '-1000'], home))
  // A US number written with its area code in brackets keeps the opening bracket.
  writeFileSync(second, 'Morgan Lee\nOakland, CA · (510) 555-0172')
  await localCommand('profile', ['--resume', second], home)
  assert.equal(readState(home).profile.phone, '(510) 555-0172')
})

test('URL bookmarks preserve required query parameters and deduplicate tracking tags', async t => {
  const home = temp(t)
  const url = 'https://jobs.example.invalid/post/?role=123&utm_source=mail'
  await localCommand('import', [url, '--title', 'Engineer', '--company', 'Example'], home)
  await localCommand('import', ['https://jobs.example.invalid/post?role=123'], home)
  await localCommand('import', ['https://jobs.example.invalid/post?role=456'], home)
  const jobs = readState(home).jobs
  assert.equal(jobs.length, 2)
  assert.equal(jobs[0].url, url)
  await assert.rejects(localCommand('import', ['http://example.invalid'], home), /HTTPS/)
  await assert.rejects(localCommand('import', ['https://user@example.invalid'], home), /credentials/)
  await assert.rejects(localCommand('import', ['https://example.invalid', '--salary-min', '100', '--salary-max', '5'], home), /exceeds/)
  assert.equal(readState(home).jobs.length, 2)
})

test('importing details for a URL bookmark ranks the job and uses the employer in drafts', async t => {
  const home = temp(t)
  const url = 'https://example.invalid/jobs/42'
  await localCommand('init', ['--keywords', 'React', '--location', 'Bengaluru', '--remote'], home)
  await localCommand('import', [url], home)
  const [bookmark] = readState(home).jobs
  await localCommand('track', [bookmark.id, 'shortlisted', '--notes', 'Follow up Monday'], home)
  const details = [url, '--title', 'React Developer', '--company', 'Example', '--location', 'Bengaluru',
    '--remote', '--description', 'Build dashboards in TypeScript.', '--salary-min', '90000', '--salary-max', '110000']
  const result = run(home, ['import', ...details])
  assert.deepEqual([result.added, result.duplicates, result.descriptionsAdded], [0, 1, 1])
  const list = run(home, ['list', '--min-score', '70'])
  assert.equal(list.total, 1)
  const [job] = list.jobs
  assert.deepEqual([job.id, job.score, job.title, job.company], [bookmark.id, 100, 'React Developer', 'Example'])
  assert.deepEqual([job.location, job.remote, job.salaryMin, job.salaryMax], ['Bengaluru', true, 90000, 110000])
  assert.match(run(home, ['prepare', job.id]).letter, /React Developer role at Example/)
  const saved = readState(home).jobs
  assert.deepEqual([saved[0].status, saved[0].notes, saved[0].createdAt], ['shortlisted', 'Follow up Monday', bookmark.createdAt])
  await localCommand('import', details, home)
  assert.deepEqual(readState(home).jobs, saved)
})

test('CSV fills missing fields without a longer description or overwriting known values', async t => {
  const home = temp(t)
  const url = 'https://example.invalid/jobs/42'
  const csv = join(home, 'details.csv')
  await localCommand('init', ['--keywords', 'React'], home)
  await localCommand('import', [url, '--company', 'Original', '--description', 'Build dashboards.', '--salary-min', '90000'], home)
  const header = 'url,title,company,location,remote,salaryMin,salaryMax\n'
  writeFileSync(csv, header + url + ',React Developer,Other,Bengaluru,false,80000,110000\n')
  assert.equal(run(home, ['import', csv]).descriptionsAdded, undefined)
  const [job] = readState(home).jobs
  assert.deepEqual([job.title, job.company, job.score, job.description], ['React Developer', 'Original', 100, 'Build dashboards.'])
  assert.deepEqual([job.remoteKnown, job.remote, job.salaryMin, job.salaryMax], [true, false, 90000, 110000])
  await localCommand('import', [url, '--title', 'Other', '--remote', '--location', 'Mumbai'], home)
  assert.deepEqual(readState(home).jobs, [job])
})

test('a Lever search fills a saved link with the same details as a fresh search', async t => {
  const url = 'https://example.invalid/roles/engineer'
  t.mock.method(globalThis, 'fetch', async () => Response.json([{
    hostedUrl: url, text: 'React Developer', categories: {location: 'Bengaluru'},
    workplaceType: 'remote', descriptionPlain: 'Build dashboards.',
  }]))
  const search = async (bookmark: boolean) => {
    const home = temp(t)
    await localCommand('init', ['--keywords', 'React', '--remote', '--location', 'Bengaluru'], home)
    if (bookmark) await localCommand('import', [url], home)
    const result = await localCommand('search', ['React', '--source', 'lever', '--board', 'example'], home) as {jobs: {title: string, score: number}[]}
    assert.deepEqual(result.jobs.map(job => [job.title, job.score]), [['React Developer', 100]])
    const [{source, createdAt, updatedAt, ...job}] = readState(home).jobs
    return job
  }
  assert.deepEqual(await search(true), await search(false))
})

test('bookmark updates infer remote work and never create an inverted salary range', async t => {
  const home = temp(t)
  const url = 'https://example.invalid/role'
  await localCommand('import', [url, '--salary-max', '80000'], home)
  await localCommand('import', [url, '--location', 'Remote US', '--salary-min', '90000'], home)
  const [job] = readState(home).jobs
  assert.deepEqual([job.remoteKnown, job.remote, job.salaryMin, job.salaryMax], [true, true, 0, 80000])
})

test('another city for the same role cannot fill pay or remote details on the saved posting', t => {
  const state = readState(temp(t))
  const role = { company: 'Example', title: 'Developer' }
  addJobs(state, [{...role, url: 'https://example.invalid/1', location: 'Bengaluru'}])
  addJobs(state, [{...role, url: 'https://example.invalid/2', location: 'Mumbai', remote: true, salaryMin: 90000}], {sameRole: true})
  const [job] = state.jobs
  assert.equal(state.jobs.length, 1)
  assert.deepEqual([job.remoteKnown, job.remote, job.salaryMin], [false, false, 0])
})

test('CSV parser handles BOM, quoted multiline fields, annual salary and spreadsheet escaping', async t => {
  const home = temp(t)
  mkdirSync(home)
  const path = join(home, 'jobs.csv')
  writeFileSync(path, '\uFEFFjob_url,title,company,description,remote,salary_min\r\nhttps://example.invalid/1,"Design, lead",=ABC,"Team\nlead",yes,"$120,000"\r\n')
  await localCommand('import', [path], home)
  const job = readState(home).jobs[0]
  assert.equal(job.description, 'Team lead')
  assert.equal(job.title, 'Design, lead')
  assert.equal(job.remote, true)
  assert.equal(job.salaryMin, 120000)
  const csv = await localCommand('export', ['--format', 'csv'], home)
  assert.ok(typeof csv === 'string' && csv.includes("'=ABC"))
  writeFileSync(path, 'url\nhttps://example.invalid/2\ninvalid')
  await assert.rejects(localCommand('import', [path], home), /HTTPS/)
  assert.equal(readState(home).jobs.length, 1)
})

test('state updates refuse concurrent edits, roll back errors and preserve corrupt files', t => {
  const home = temp(t)
  updateState(home, state => {
    addJobs(state, [{url:'https://example.invalid'}])
    assert.throws(() => updateState(home, () => {}), /edit is in progress/)
  })
  assert.throws(() => updateState(home, state => {
    state.jobs = []
    throw new Error('undo')
  }), /undo/)
  assert.equal(readState(home).jobs.length, 1)
  writeFileSync(join(home, 'state.json'), '{broken')
  assert.throws(() => updateState(home, () => {}), /backup/)
  assert.equal(readFileSync(join(home, 'state.json'), 'utf8'), '{broken')
})

test('manual tracking protects managed application status', t => {
  const state = readState(temp(t))
  addJobs(state, [{url: 'https://example.invalid'}])
  const job = state.jobs[0]
  assert.throws(() => trackJob(job, 'applying'), /cloud status/)
  assert.throws(() => trackJob(job, 'no-such-status'), /status/)
  Object.assign(job, {status: 'applying', applicationId: 'demo'})
  assert.throws(() => trackJob(job, 'applied'), /cloud status/)
  trackJob(job, 'applying', 'pending')
  assert.equal(job.notes, 'pending')
})

test('public feed connectors normalize publisher fields and make bounded requests', async () => {
  const url = 'https://example.invalid/job'
  const fixtures = [
    ['lever', [{hostedUrl:url, text:'Engineer', descriptionPlain:'Code'}]],
    ['greenhouse', {jobs:[{absolute_url:url, title:'Engineer', content:'&lt;p&gt;Code&lt;/p&gt;'}]}],
    ['ashby', {jobs:[{jobUrl:url, title:'Engineer', descriptionPlain:'Code'}]}],
  ] as const
  for (const [name, fixture] of fixtures) {
    const request: typeof fetch = async (url, options) => {
      assert.ok(String(url).startsWith('https://'))
      assert.ok(options?.signal)
      assert.equal(options?.redirect, 'error')
      return Response.json(fixture)
    }
    const board = 'ABC'
    const jobs = await searchFeed(name, board, 'engineer', 1, request)
    assert.equal(jobs[0].title, 'Engineer')
    assert.equal(jobs[0].description, 'Code')
    assert.equal(jobs[0].company, 'ABC')
    assert.equal(jobs[0].source, name)
    assert.deepEqual(await searchFeed(name, board, 'other', 1, request), [])
  }
  await assert.rejects(searchFeed('greenhouse', '../bad', '', 1), /slug/)
  await assert.rejects(searchFeed('constructor', '', '', 1), /source/)
  await assert.rejects(searchFeed('remotive', '', '', 1), /source/)
  await assert.rejects(searchFeed('greenhouse', 'ABC', '', 1, async () => new Response('down', {status: 500})), /Unable/)
})

test('feed descriptions decode text the publisher escaped inside its HTML', async () => {
  const url = 'https://example.invalid/job'
  const greenhouse = '&lt;p&gt;R&amp;amp;D&amp;nbsp;team &amp;mdash; it&amp;#8217;s &amp;lt;fast&amp;gt; &amp;bogus;&lt;/p&gt;'
  const html = '<p>R&amp;D&nbsp;team &mdash; it&#x2019;s fast &bogus;</p>'
  const fixtures = [
    ['greenhouse', {jobs: [{absolute_url: url, title: 'Engineer', content: greenhouse}]}, 'R&D team — it’s <fast> &bogus;'],
    ['lever', [{hostedUrl: url, text: 'Engineer', description: html}], 'R&D team — it’s fast &bogus;'],
    ['ashby', {jobs: [{jobUrl: url, title: 'Engineer', descriptionHtml: html}]}, 'R&D team — it’s fast &bogus;'],
  ] as const
  for (const [name, fixture, expected] of fixtures) {
    const jobs = await searchFeed(name, 'ABC', 'engineer', 1, async () => Response.json(fixture))
    assert.equal(jobs[0].description, expected, name)
  }
})

test('board search ranks title matches before description matches, then applies the limit', async () => {
  const job = (title: string, content: string) => ({absolute_url: `https://example.invalid/${title}`, title, content})
  const request: typeof fetch = async () => Response.json({jobs: [
    job('Account Executive', 'Partner with our software engineers'),
    job('Sales Lead', 'Work with engineers on platform demos'),
    job('Platform Engineer', 'Run the platform'),
    job('Software Engineer', 'Build the platform API'),
    job('Recruiter', 'Hire people'),
  ]})
  const titles = async (query: string, limit: number) =>
    (await searchFeed('greenhouse', 'ABC', query, limit, request)).map(item => item.title)
  assert.deepEqual(await titles('engineer', 1), ['Platform Engineer'])
  assert.deepEqual(await titles('engineer', 3), ['Platform Engineer', 'Software Engineer', 'Account Executive'])
  assert.deepEqual(await titles('platform engineer', 5), ['Platform Engineer', 'Software Engineer', 'Sales Lead'])
  assert.deepEqual(await titles('', 2), ['Account Executive', 'Sales Lead'])
})

test('board search counts a role posted in several cities once, with every location', async () => {
  const post = (id: string, title: string, city: string) =>
    ({absolute_url: `https://example.invalid/jobs/${id}`, title, location: {name: city}, content: 'Build it'})
  const request: typeof fetch = async () => Response.json({jobs: [
    post('1', 'Backend Engineer', 'Austin, TX'), post('2', 'Backend Engineer', 'Denver, CO'),
    post('3', 'Backend engineer ', 'Austin, TX'), post('4', 'Data Engineer', 'Denver, CO'),
  ]})
  const jobs = await searchFeed('greenhouse', 'ABC', 'engineer', 2, request)
  assert.deepEqual(jobs.map(job => [job.title, job.location]), [['Backend Engineer', 'Austin, TX; Denver, CO'], ['Data Engineer', 'Denver, CO']])
  assert.equal((jobs as {merged?: number}).merged, 2)
})

function pdfFixture() {
  const stream = 'BT /F1 10 Tf 72 720 Td (Riley Chen) Tj 0 -20 Td (riley@example.invalid) Tj ET'
  const records = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ]
  let pdf = '%PDF-1.4\n'
  const rows: string[] = []
  for (const [i, record] of records.entries()) {
    rows.push(String(pdf.length).padStart(10, '0') + ' 00000 n \n')
    pdf += `${i + 1} 0 obj\n${record}\nendobj\n`
  }
  return pdf + 'xref\n0 6\n0000000000 65535 f \n' + rows.join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n'
}

test('PDF parsing reads real PDF bytes, keeps stdout clean and rejects malformed documents', async t => {
  const home = temp(t)
  mkdirSync(home)
  const path = join(home, 'resume.pdf')
  writeFileSync(path, pdfFixture())
  const result = run(home, ['init', '--resume', path])
  assert.equal(result.profile.name, 'Riley Chen')
  assert.equal(result.profile.email, 'riley@example.invalid')
  writeFileSync(path, 'malformed')
  await assert.rejects(resumeProfile(path), /Cannot read/)
})

test('text handoff includes only public listing fields, attribution and brief reasons', async t => {
  const home = temp(t)
  updateState(home, state => {
    state.profile.name = 'Private Candidate'
    state.profile.email = 'private@example.invalid'
    state.profile.resume = 'Unshared CV term'
    state.profile.keywords = ['private-keyword']
    addJobs(state, [
      { title: 'Developer', company: 'Example', url: 'https://example.invalid/role?gh_jid=123', source: 'tsenta', description: 'private-keyword internal description' },
      { title: 'Developer', company: 'Example', url: 'https://example.invalid/sensitive?token=secret' },
      { title: 'Developer', company: 'Example', url: 'https://example.invalid/post#private' },
      { title: 'private@example.invalid', company: 'https://example.invalid?key=secret', url: 'https://example.invalid/item?gh_jid=123&key=secret' },
    ])
    for (const job of state.jobs) {
      job.notes = 'confidential note'
      job.applicationId = 'private-id'
      job.applicationMember = 'private-member'
    }
  })
  const text = await localCommand('export', ['--format', 'text'], home)
  assert.ok(typeof text === 'string')
  assert.match(text, /Developer at Example/)
  assert.match(text, /match · target terms · Source: Tsenta jobs database/)
  assert.match(text, /https:\/\/example.invalid\/role\?gh_jid=123/)
  assert.doesNotMatch(text, /private|confidential|unshared|description|sensitive|secret|post#|item\?/i)
  assert.equal(text.match(/Link withheld/g)?.length, 3)
})

test('text export is bounded, supports pagination, and respects status filters', async t => {
  const home = temp(t)
  await localCommand('demo', [], home)
  const text = run(home, ['export', '--format', 'text'])
  assert.equal(text.match(/Source: Fictional demo/g)?.length, 5)
  assert.equal(run(home, ['export', '--format', 'text', '--offset', '5']).match(/Source:/g).length, 3)
  assert.equal(run(home, ['export', '--format', 'text', '--status', 'shortlisted']).match(/Source:/g).length, 2)
  assert.match(run(home, ['export', '--format', 'text', '--limit', '6'], false).error, /1 to 5/)
})

test('a preparation packet prioritizes measured contributions and checks gaps without inventing qualifications', async t => {
  const home = temp(t)
  await localCommand('demo', [], home)
  const jobs = readState(home).jobs
  const job = jobs[0]
  const packet = run(home, ['prepare', job.id])
  assert.match(packet.evidence[0], /35%/)
  assert.match(packet.letter, /I designed a Node\.js API/)
  assert.match(packet.letter, /synthetic analytics project/)
  assert.doesNotMatch(packet.resume, /Original résumé|riley@example|202 555/)
  assert.match(packet.gaps.join(' '), /real-time dashboard/)
  assert.match(packet.gaps.join(' '), /data model/)
  assert.match(packet.questions.join(' '), /35%/)
  assert.match(packet.questions.join(' '), /baseline/)
  assert.match(packet.questions.join(' '), /data model/)
  const written = run(home, ['prepare', job.id, '--out', join(home, 'drafts')])
  assert.deepEqual(Object.keys(packet), Object.keys(written))
  assert.equal(written.letter, null)
  assert.equal(written.description, null)
  assert.equal(written.resume, null)
  assert.equal(readFileSync(written.files[1], 'utf8').trim(), packet.letter)
  assert.match(written.next, /track .* prepared/)
  assert.equal(jobs.find(job => job.company === 'Sprig')?.score, 0)
  assert.match(jobs.find(job => job.company === 'Cinder Labs')!.gaps!.join(' '), /Remote mismatch/)
  const csv = run(home, ['export', '--format', 'csv'])
  assert.match(csv, /score,reasons,gaps/)
})

test('CSV row errors point to the physical line, fail atomically and only skip bad rows on request', t => {
  const home = temp(t)
  mkdirSync(home)
  const input = join(home, 'list.csv')
  writeFileSync(input, 'url,title,remote\nhttps://example.invalid/good,"First\nTitle",yes\nbad,Second,yes\nhttps://example.invalid/bad,Third,wat')
  const error = run(home, ['import', input], false)
  assert.equal(error.line, 4)
  assert.equal(error.code, 'invalid_row')
  assert.match(error.error, /Nothing was imported/)
  assert.equal(readState(home).jobs.length, 0)
  const result = run(home, ['import', input, '--skip-invalid'])
  assert.equal(result.added, 1)
  assert.equal(result.skipped, 2)
  assert.deepEqual(result.issues.map((issue: {line: number}) => issue.line), [4, 5])
  const modified = statSync(join(home, 'state.json')).mtimeMs
  assert.equal(run(home, ['import', input, '--skip-invalid']).duplicates, 1)
  assert.equal(statSync(join(home, 'state.json')).mtimeMs, modified)
  writeFileSync(input, 'url,title\nhttps://example.invalid/"abc,"oops')
  assert.equal(run(home, ['import', input, '--skip-invalid'], false).code, 'invalid_csv')
})

test('workspace hints and structured errors recover from a wrong home, misspelled option and missing file', t => {
  const home = temp(t)
  assert.match(run(home, ['profile']).next, /openjobs init/)
  const page = run(home, ['list'])
  assert.equal(page.home, home)
  assert.match(page.next, /--home/)
  const error = run(home, ['track', 'unknown', 'shortlisted'], false)
  assert.equal(error.code, 'job_not_found')
  assert.ok(error.error.includes(home))
  assert.throws(() => statSync(home), {code: 'ENOENT'})
  assert.equal(run(home, ['list', '--limt', '2'], false).code, 'unknown_option')
  assert.equal(run(home, ['import', join(home, 'missing.csv')], false).code, 'missing_path')
  assert.match(run(home, ['shortlist', 'abc'], false).error, /track ID shortlisted/)
})

test('local human views include evidence, review prompts, filtered counts and draft guidance', async t => {
  const home = temp(t)
  await localCommand('demo', [], home)
  const id = readState(home).jobs[0].id
  function human(...args: string[]) {
    const result = spawnSync(process.execPath, [cli, ...args, '--home', home], {encoding: 'utf8'})
    assert.equal(result.status, 0, result.stderr)
    assert.doesNotMatch(result.stdout, /^\{/)
    return result.stdout
  }
  assert.match(human('profile'), /Riley Chen/)
  assert.match(human('show', id), /Gaps to check/)
  assert.match(human('list', '--status', 'shortlisted', '--limit', '1'), /1 shown · 2 matching · 8 total/)
  assert.match(human('prepare', id), /Interview practice/)
  assert.match(human('track', id, 'shortlisted'), /Product Engineer/)
})

test('record stores the agent\'s work from a file or stdin, and list, show, export and clear use it', t => {
  const home = temp(t)
  const id = run(home, ['demo']).jobs[0].id
  const record = {
    by: 'Test agent',
    fit: {score: 81, decision: 'apply', reasons: ['Core stack matches'],
      strengths: [{requirement: 'PostgreSQL API', evidence: 'Designed a Node.js API backed by PostgreSQL'}],
      gaps: [{requirement: 'Real-time dashboard', note: 'Ask about it'}]},
    letter: {text: 'Dear Daybreak hiring team,\n\nI cut response time by 35%.', claims: [{claim: 'Faster API', evidence: 'cut response time by 35%.'}]},
  }
  const path = join(home, 'record.json')
  writeFileSync(path, JSON.stringify(record))
  const before = readFileSync(join(home, 'state.json'), 'utf8')
  const checked = run(home, ['record', id, path, '--check'])
  assert.deepEqual([checked.valid, checked.saved, checked.wouldSave], [true, [], ['fit', 'letter']])
  assert.equal(readFileSync(join(home, 'state.json'), 'utf8'), before)

  const saved = run(home, ['record', id, path])
  assert.deepEqual(saved.saved, ['fit', 'letter'])
  assert.deepEqual(saved.checked, {quotes: 2, numbers: 1})
  assert.equal(run(home, ['show', id]).status, 'shortlisted')
  const row = run(home, ['list']).jobs.find((job: {id: string}) => job.id === id)
  assert.deepEqual([row.agent.score, row.agent.decision, row.agent.drafts, row.agent.stale], [81, 'apply', ['letter'], false])
  assert.equal(row.agent.letter, undefined)
  assert.equal(run(home, ['show', id]).agent.letter.text, record.letter.text)
  assert.match(run(home, ['export', '--format', 'csv']), /agentScore,agentDecision\r\n"2fc348a0b687".*"81","apply"\r\n/)
  assert.match(run(home, ['export', '--format', 'text', '--limit', '1']), /100% keyword match · agent: apply \(81\)/)
  // JSON export leaves the drafts, which can hold contact details, to show ID.
  assert.deepEqual(run(home, ['export', '--limit', '1'])[0].agent.drafts, ['letter'])
  assert.equal(JSON.stringify(run(home, ['export'])).includes('Dear Daybreak'), false)

  // A piped record that invents a number saves nothing and lists the problem.
  const piped = (input: string) => spawnSync(process.execPath, [cli, '--json', 'record', id, '-', '--home', home], {encoding: 'utf8', input, env: {PATH: process.env.PATH}})
  const invented = piped(JSON.stringify({letter: {...record.letter, text: 'I cut response time by 50%.'}}))
  assert.equal(invented.status, 1)
  assert.deepEqual(JSON.parse(invented.stderr).problems, ['letter.text states the number 50, which the résumé does not.'])
  assert.equal(run(home, ['show', id]).agent.letter.text, record.letter.text)
  assert.equal(piped(JSON.stringify({interview: {text: 'Practice questions'}})).status, 0)
  assert.equal(run(home, ['show', id]).agent.interview.text, 'Practice questions')

  // A new résumé marks the record as checked against an older one.
  const second = join(home, 'new.md')
  writeFileSync(second, '# Riley Chen\nDesigned a Node.js API backed by PostgreSQL.')
  run(home, ['profile', '--resume', second])
  assert.deepEqual(run(home, ['show', id]).agentStale, ['fit', 'letter', 'interview'])
  assert.equal(run(home, ['list']).jobs.find((job: {id: string}) => job.id === id).agent.stale, true)

  assert.equal(run(home, ['record', id, '--clear']).cleared, true)
  assert.equal(run(home, ['record', id, '--clear']).cleared, false)
  assert.equal(run(home, ['show', id]).agent, undefined)
  assert.match(run(home, ['record', id], false).error, /record file/)
  assert.match(run(home, ['record', id, join(home, 'record.txt')], false).error, /\.json file/)
  assert.match(run(home, ['record', 'missing', path], false).error, /Unknown job/)
  assert.match(run(home, ['record', id, path, '--clear'], false).error, /on its own/)
  assert.equal(run(home, ['help', 'record']).commands.record.checks.length, 5)
  assert.ok(run(home, ['help', 'record']).commands.record.limits)
})
