import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readPublic } from '../src/feeds.ts'
import { localCommand } from '../src/local.ts'
import { localView } from '../src/cli-format.ts'
import { readState, updateState } from '../src/store.ts'
import type { Job } from '../src/types.ts'
import { locate, verifyJobs, type Located } from '../src/verify.ts'

test('public reads return any status with its body, and refuse oversized bodies', async () => {
  const seen: RequestInit[] = []
  const request: typeof fetch = async (_url, init) => {
    seen.push(init ?? {})
    return new Response('{"ok":false}', {status: 404})
  }
  assert.deepEqual(await readPublic('https://example.invalid/jobs', request), {status: 404, body: '{"ok":false}'})
  assert.equal(seen[0].redirect, 'error')
  assert.equal((seen[0].headers as Record<string, string>).Accept, 'application/json')
  await readPublic('https://example.invalid/page', request, {accept: 'text/html', redirect: 'follow'})
  assert.equal(seen[1].redirect, 'follow')
  assert.deepEqual(await readPublic('https://example.invalid/empty', async () => new Response(null, {status: 204})), {status: 204, body: ''})
  const big: typeof fetch = async () => new Response('x'.repeat(2_000))
  await assert.rejects(readPublic('https://example.invalid/big', big, {maxBytes: 1_000}), /larger/)
})

const now = new Date('2026-12-22T12:00:00Z')

function saved(id: string, url: string, title = 'Backend Engineer', source = 'manual') {
  return {id, url, title, source, company: 'Example', status: 'saved'} as Job
}

// A fake publisher: each board answers from a table, and every request is recorded.
function boards(table: Record<string, unknown>, log: string[] = []): typeof fetch {
  return async input => {
    const url = String(input)
    log.push(url)
    if (!(url in table)) return new Response('missing', {status: 404})
    const value = table[url]
    if (value instanceof Error) throw value
    if (value instanceof Response) return value
    return Response.json(value)
  }
}

test('links are located on the employer system, and anything else is left as a page', () => {
  const cases: [string, Partial<Located>][] = [
    ['https://boards.greenhouse.io/acme/jobs/4012345', {system: 'greenhouse', board: 'acme', postingId: '4012345'}],
    ['https://job-boards.greenhouse.io/acme/jobs/4012345?gh_src=x', {system: 'greenhouse', board: 'acme', postingId: '4012345'}],
    ['https://job-boards.eu.greenhouse.io/acme/jobs/4012345', {system: 'greenhouse', board: 'acme', postingId: '4012345'}],
    ['https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345', {system: 'greenhouse', board: 'acme', postingId: '4012345'}],
    ['https://jobs.lever.co/acme/0f1e2d3c-aaaa-bbbb-cccc-1234567890ab/apply', {system: 'lever', board: 'acme', postingId: '0f1e2d3c-aaaa-bbbb-cccc-1234567890ab', api: 'api.lever.co'}],
    ['https://jobs.eu.lever.co/acme/0f1e2d3c-aaaa', {system: 'lever', api: 'api.eu.lever.co'}],
    ['https://jobs.ashbyhq.com/acme/9a8b7c6d-1111', {system: 'ashby', board: 'acme', postingId: '9a8b7c6d-1111'}],
    ['https://boards.greenhouse.io/acme', {system: 'page'}],
    ['https://boards.greenhouse.io/ac%2Fme/jobs/1', {system: 'page'}],
    ['https://jobs.lever.co/acme/bad%20id', {system: 'page'}],
    ['http://boards.greenhouse.io/acme/jobs/1', {system: 'page'}],
    ['https://evil.example/boards.greenhouse.io/acme/jobs/1', {system: 'page'}],
    ['https://www.linkedin.com/jobs/view/123', {system: 'page'}],
    ['not a link', {system: 'page'}],
  ]
  for (const [url, expected] of cases) {
    const found = locate(url)
    for (const [key, value] of Object.entries(expected)) assert.equal(found[key as keyof Located], value, url + ' ' + key)
  }
})

test('verify reads each board once and decides live, reposted and gone from it', async () => {
  const log: string[] = []
  const request = boards({
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs': {jobs: [
      {id: 1, title: 'Backend Engineer', absolute_url: 'https://boards.greenhouse.io/acme/jobs/1', first_published: '2026-12-15T00:00:00Z'},
      {id: 9, title: 'Data  Engineer!', absolute_url: 'https://boards.greenhouse.io/acme/jobs/9', first_published: '2026-12-20T00:00:00Z'},
    ]},
  }, log)
  const results = await verifyJobs([
    saved('a', 'https://boards.greenhouse.io/acme/jobs/1'),
    saved('b', 'https://job-boards.greenhouse.io/acme/jobs/2', 'Data engineer'),
    saved('c', 'https://boards.greenhouse.io/acme/jobs/3', 'Designer'),
  ], request, now)
  assert.deepEqual(log, ['https://boards-api.greenhouse.io/v1/boards/acme/jobs'])
  assert.deepEqual(results.get('a'), {state: 'live', reason: 'Listed on the Greenhouse board, posted 7 days ago.', checkedAt: now.toISOString(),
    system: 'greenhouse', postedAt: '2026-12-15T00:00:00.000Z', postingId: '1'})
  const repost = results.get('b')!
  assert.equal(repost.state, 'reposted')
  assert.equal(repost.url, 'https://boards.greenhouse.io/acme/jobs/9')
  assert.match(repost.reason, /open posting with the same title, posted 2 days ago. It may be a repost or the same role in another location./)
  assert.equal(results.get('c')!.state, 'gone')
})

test('Lever and Ashby boards are read from their public APIs', async () => {
  const request = boards({
    'https://api.lever.co/v0/postings/acme?mode=json': [
      {id: 'aaaa-1', text: 'Backend Engineer', hostedUrl: 'https://jobs.lever.co/acme/aaaa-1', createdAt: Date.parse('2026-12-21T00:00:00Z')},
    ],
    'https://api.eu.lever.co/v0/postings/acme?mode=json': [],
    'https://api.ashbyhq.com/posting-api/job-board/acme': {jobs: [
      {id: 'bbbb-2', title: 'Backend Engineer', jobUrl: 'https://jobs.ashbyhq.com/acme/bbbb-2', publishedAt: '2026-12-22T08:00:00Z'},
    ]},
  })
  const results = await verifyJobs([
    saved('lever', 'https://jobs.lever.co/acme/aaaa-1'),
    saved('eu', 'https://jobs.eu.lever.co/acme/aaaa-1'),
    saved('ashby', 'https://jobs.ashbyhq.com/acme/bbbb-2'),
  ], request, now)
  assert.equal(results.get('lever')!.reason, 'Listed on the Lever board, posted 1 day ago.')
  assert.equal(results.get('eu')!.state, 'gone')
  assert.equal(results.get('ashby')!.reason, 'Listed on the Ashby board, posted today.')
})

test('a failure is never reported as gone', async () => {
  const request = boards({
    'https://boards-api.greenhouse.io/v1/boards/down/jobs': new Response('busy', {status: 503}),
    'https://boards-api.greenhouse.io/v1/boards/odd/jobs': {unexpected: true},
    'https://boards-api.greenhouse.io/v1/boards/slow/jobs': new Error('timeout'),
  })
  const results = await verifyJobs([
    saved('down', 'https://boards.greenhouse.io/down/jobs/1'),
    saved('odd', 'https://boards.greenhouse.io/odd/jobs/1'),
    saved('slow', 'https://boards.greenhouse.io/slow/jobs/1'),
    saved('missing', 'https://boards.greenhouse.io/nosuchboard/jobs/1'),
    saved('demo', 'https://boards.greenhouse.io/acme/jobs/1', 'Engineer', 'demo'),
    saved('board', 'https://www.linkedin.com/jobs/view/123'),
    saved('plain', 'http://careers.example/jobs/1'),
  ], request, now)
  assert.deepEqual([...results.values()].map(item => item.state), Array(7).fill('unknown'))
  assert.match(results.get('down')!.reason, /HTTP 503/)
  assert.match(results.get('missing')!.reason, /No Greenhouse board named nosuchboard/)
  assert.match(results.get('demo')!.reason, /never checked online/)
  assert.match(results.get('board')!.reason, /LinkedIn and Indeed are not checked/)
  assert.match(results.get('plain')!.reason, /HTTPS/)
})

test('requests run at most four at a time and one at a time per host', async () => {
  let active = 0
  let peak = 0
  const perHost = new Map<string, number>()
  const request: typeof fetch = async input => {
    const host = new URL(String(input)).host
    active++
    perHost.set(host, (perHost.get(host) ?? 0) + 1)
    assert.equal(perHost.get(host), 1, 'two requests at once to ' + host)
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 5))
    active--
    perHost.set(host, perHost.get(host)! - 1)
    return Response.json({jobs: []})
  }
  const jobs = Array.from({length: 12}, (_, i) => saved('g' + i, `https://boards.greenhouse.io/b${i}/jobs/1`))
    .concat(Array.from({length: 3}, (_, i) => saved('a' + i, `https://jobs.ashbyhq.com/b${i}/x-1`)))
  const results = await verifyJobs(jobs, request, now)
  assert.equal(results.size, 15)
  assert.ok(peak <= 2, 'only two hosts, so at most two requests at once')
})

test('verify command saves results, keeps older state files loading and checks only unapplied jobs by default', async t => {
  const home = mkdtempSync(join(tmpdir(), 'openjobs-verify-'))
  t.after(() => rmSync(home, {recursive: true, force: true}))
  await localCommand('demo', [], home)
  const [first, second] = readState(home).jobs
  await localCommand('track', [second.id, 'applied'], home)
  const unapplied = readState(home).jobs.filter(job => ['saved', 'shortlisted', 'prepared'].includes(job.status)).length
  const result = await localCommand('verify', [], home) as {checked: number, counts: Record<string, number>, jobs: {id: string}[]}
  assert.equal(result.checked, unapplied)
  assert.deepEqual(result.counts, {live: 0, gone: 0, reposted: 0, unknown: unapplied})
  assert.ok(!result.jobs.some(job => job.id === second.id))
  assert.equal(readState(home).jobs.find(job => job.id === first.id)!.liveness!.state, 'unknown')
  assert.equal(readState(home).jobs.find(job => job.id === second.id)!.liveness, undefined)
  assert.equal((await localCommand('verify', [second.id], home) as {checked: number}).checked, 1)
  const applied = readState(home).jobs.filter(job => job.status === 'applied').length
  assert.equal((await localCommand('verify', ['--status', 'applied'], home) as {checked: number}).checked, applied)
  await assert.rejects(localCommand('verify', [first.id, '--status', 'saved'], home), /not both/)
  await assert.rejects(localCommand('verify', ['--status', 'nope'], home), /Choose one status/)
  await assert.rejects(localCommand('verify', ['missing'], home), /Unknown job/)
})

test('SmartRecruiters and Workday links are checked one posting at a time', async () => {
  const log: string[] = []
  const request = boards({
    'https://api.smartrecruiters.com/v1/companies/Acme/postings/744000167364809': {id: '744000167364809', active: true, releasedDate: '2026-12-16T06:26:09.271Z'},
    'https://api.smartrecruiters.com/v1/companies/Acme/postings/744000100000001': {id: '744000100000001', active: false},
    'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/job/Bangalore/Lead-Engineer_R174234':
      {jobPostingInfo: {jobReqId: 'R174234', canApply: true, posted: true, startDate: '2026-12-17'}},
    'https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/Careers/job/Remote/Closed-Role_R1': {jobPostingInfo: {jobReqId: 'R1', canApply: false}},
    'https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/Careers/job/Remote/Odd_R2': {something: 'else'},
  }, log)
  const results = await verifyJobs([
    saved('sr', 'https://jobs.smartrecruiters.com/Acme/744000167364809-sr-ai-engineer'),
    saved('sr-closed', 'https://jobs.smartrecruiters.com/Acme/744000100000001'),
    saved('sr-gone', 'https://jobs.smartrecruiters.com/Acme/744000999999999-old'),
    saved('wd', 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Bangalore/Lead-Engineer_R174234?source=x'),
    saved('wd-closed', 'https://acme.wd1.myworkdayjobs.com/Careers/job/Remote/Closed-Role_R1'),
    saved('wd-gone', 'https://acme.wd1.myworkdayjobs.com/Careers/job/Remote/Old-Role_R0'),
    saved('wd-odd', 'https://acme.wd1.myworkdayjobs.com/Careers/job/Remote/Odd_R2'),
  ], request, now)
  const states = Object.fromEntries([...results].map(([key, value]) => [key, value.state]))
  assert.deepEqual(states, {sr: 'live', 'sr-closed': 'gone', 'sr-gone': 'gone', wd: 'live', 'wd-closed': 'gone', 'wd-gone': 'gone', 'wd-odd': 'unknown'})
  assert.equal(results.get('sr')!.reason, 'Listed on SmartRecruiters, posted 6 days ago.')
  assert.equal(results.get('wd')!.postedAt, '2026-12-17T00:00:00.000Z')
  assert.equal(results.get('wd')!.postingId, 'R174234')
  assert.equal(log.length, 7)
  assert.deepEqual(locate('https://acme.wd5.myworkdayjobs.com/External/job/../../x'), {system: 'page'})
  assert.equal(locate('https://acme.wd5.myworkdayjobs.com/External').system, 'page')
})

test('any other employer page is judged by status, structured data, then a closed notice', async () => {
  const ld = (value: unknown) => `<html><head><script type="application/ld+json">${JSON.stringify(value)}</script></head><body>Apply now</body></html>`
  const html = (body: string, status = 200) => new Response(body, {status, headers: {'Content-Type': 'text/html'}})
  const seen: RequestInit[] = []
  const table: Record<string, Response> = {
    'https://careers.acme.example/open': html(ld({'@context': 'https://schema.org', '@type': 'JobPosting', datePosted: '2026-12-21', validThrough: '2027-01-31'})),
    'https://careers.acme.example/graph': html(ld({'@graph': [{'@type': 'Organization'}, {'@type': ['JobPosting'], datePosted: '2026-12-01'}]})),
    'https://careers.acme.example/expired': html(ld([{'@type': 'JobPosting', validThrough: '2026-12-01T00:00:00Z'}])),
    'https://careers.acme.example/notice': html('<h1>Engineer</h1><p>This job is no longer   accepting applications.</p>'),
    'https://careers.acme.example/script-only': html('<script>var t = "no longer accepting applications"</script><p>Apply</p>'),
    'https://careers.acme.example/broken': html('<script type="application/ld+json">{not json</script>'),
    'https://careers.acme.example/removed': html('gone', 410),
    'https://careers.acme.example/blocked': html('denied', 403),
  }
  const request: typeof fetch = async (input, init) => {
    seen.push(init ?? {})
    return table[String(input)] ?? html('missing', 404)
  }
  const ids = [...Object.keys(table), 'https://careers.acme.example/missing']
  const results = await verifyJobs(ids.map(url => saved(url, url)), request, now)
  const state = (path: string) => results.get('https://careers.acme.example/' + path)!
  assert.equal(state('open').state, 'live')
  assert.equal(state('open').reason, 'Listed on the employer\'s job page, posted 1 day ago.')
  assert.equal(state('graph').postedAt, '2026-12-01T00:00:00.000Z')
  assert.equal(state('expired').reason, 'The page says applications closed on 2026-12-01.')
  assert.equal(state('notice').state, 'gone')
  assert.equal(state('script-only').state, 'unknown')
  assert.equal(state('broken').state, 'unknown')
  assert.equal(state('removed').reason, 'The job page no longer exists (HTTP 410).')
  assert.equal(state('missing').state, 'gone')
  assert.equal(state('blocked').reason, 'The job page refused an automated check (HTTP 403). Open the link to check it yourself.')
  assert.equal(state('blocked').state, 'unknown')
  assert.ok(seen.every(init => init.redirect === 'follow' && (init.headers as Record<string, string>).Accept === 'text/html'))
})

test('terminal views summarise verify results and show each posting\'s state', async t => {
  const home = mkdtempSync(join(tmpdir(), 'openjobs-views-'))
  t.after(() => rmSync(home, {recursive: true, force: true}))
  await localCommand('demo', [], home)
  const verify = localView(await localCommand('verify', [], home) as object)!
  assert.match(verify, /^Checked \d+ jobs {3}· {3}\d+ not checked/)
  assert.match(verify, /Demo jobs are fictional/)
  updateState(home, state => {
    state.jobs[0].liveness = {state: 'reposted', reason: 'Listed again.', checkedAt: '2026-12-22T00:00:00Z', url: 'https://example.invalid/new'}
  })
  const job = readState(home).jobs[0]
  assert.match(localView(await localCommand('show', [job.id], home) as object)!, /Posting reposted · Listed again\. https:\/\/example\.invalid\/new {2}\(2026-12-22\)/)
  assert.match(localView(await localCommand('list', [], home) as object)!, /posting reposted/)
})
