import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { dashboard, startDashboard } from '../src/dashboard.ts'
import { readState, updateState } from '../src/store.ts'
import { recordAgentWork } from '../src/agent.ts'

const sample = {
  title: 'Analyst',
  company: 'Yellowline',
  url: 'https://example.invalid/analyst',
  location: 'Remote',
  description: 'Build reports in SQL',
  salaryMin: 72000,
  salaryMax: 87000,
}

async function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'openjobs-board-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const { url, server } = await startDashboard(home)
  t.after(() => { server.close() })
  const { origin, hostname, hash } = new URL(url)
  assert.equal(hostname, '127.0.0.1')
  const api = (method = 'GET', data?: unknown, headers: Record<string, string> = {}) => fetch(origin + '/api/jobs', {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + hash.slice(1),
      ...headers,
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  })
  return { home, origin, api }
}

test('opens a local dashboard with bundled assets and no access to private files', async t => {
  const { api, origin, home } = await setup(t)
  updateState(home, state => {
    state.profile.resume = 'private résumé'
    state.profile.email = 'private@example.invalid'
  })
  for (const path of ['/', '/app.js', '/app.css', '/dm-sans.woff2', '/newsreader.woff2', '/mark.svg']) {
    const result = await fetch(origin + path)
    assert.equal(result.status, 200)
    assert.match(result.headers.get('content-security-policy') ?? '', /default-src 'self'/)
    assert.equal(result.headers.get('cache-control'), 'no-store')
    assert.ok((await result.arrayBuffer()).byteLength)
  }
  assert.equal((await fetch(origin + '/state.json')).status, 404)
  assert.equal((await fetch(origin + '/api/jobs')).status, 401)
  assert.equal((await api('POST', sample, { Origin: 'https://example.invalid' })).status, 403)
  assert.equal((await api('POST', sample, { 'Content-Type': 'text/plain' })).status, 415)
  const data = await (await api()).json()
  assert.deepEqual(data.jobs, [])
  assert.ok(!JSON.stringify(data).includes('private'))
})

test('adding a job uses the CLI ranking, link deduplication and persistent local store', async t => {
  const { api, home } = await setup(t)
  updateState(home, state => { state.profile.keywords = ['sql'] })
  const response = await api('POST', sample)
  assert.equal(response.status, 201)
  const [job] = (await response.json()).jobs
  assert.equal(job.score, 100)
  assert.equal(job.status, 'saved')
  assert.equal(job.remote, true)
  assert.equal(job.salaryMax, 87000)
  assert.ok(!job.allowedStatuses.includes('applying'))
  assert.equal((await api('POST', { ...sample, url: sample.url + '?utm_source=test' })).status, 409)
  assert.equal((await api('POST', { ...sample, url: 'http://example.invalid' })).status, 400)
  assert.equal((await api('POST', { ...sample, salaryMax: 50000 })).status, 400)
  assert.equal((await api('POST', null)).status, 400)
  assert.equal((await api('POST', { description: 'd'.repeat(100001) })).status, 413)
  assert.equal(readState(home).jobs.length, 1)
})

test('edits preserve the latest version and never overwrite a concurrent CLI update', async t => {
  const { api, home } = await setup(t)
  const [job] = (await (await api('POST', sample)).json()).jobs
  const edit = { id: job.id, version: job.version }
  assert.equal((await api('PATCH', { ...edit, status: 'unknown' })).status, 400)
  assert.equal((await api('PATCH', { ...edit, status: 'applying' })).status, 400)
  const response = await api('PATCH', { ...edit, status: 'interview', notes: 'Call Monday' })
  assert.equal(response.status, 200)
  const [updated] = (await response.json()).jobs
  assert.equal(updated.notes, 'Call Monday')
  assert.equal(updated.status, 'interview')
  assert.notEqual(updated.version, job.version)
  updateState(home, state => { state.jobs[0]!.notes = 'Moved to Friday' })
  const stale = await api('PATCH', { id: job.id, version: updated.version, notes: 'Call today' })
  assert.equal(stale.status, 409)
  assert.equal(readState(home).jobs[0]!.notes, 'Moved to Friday')
})

test('only the CLI advances pending cloud applications, notes remain editable', async t => {
  const { api, home } = await setup(t)
  await api('POST', sample)
  updateState(home, state => {
    state.jobs[0]!.status = 'applying'
    state.jobs[0]!.applicationId = 'remote-id'
  })
  const [pending] = (await (await api()).json()).jobs
  assert.deepEqual(pending.allowedStatuses, ['applying'])
  assert.equal(pending.applicationId, undefined)
  const edit = { id: pending.id, version: pending.version }
  assert.equal((await api('PATCH', { ...edit, status: 'applied' })).status, 400)
  assert.equal((await api('PATCH', { ...edit, notes: 'Follow up' })).status, 200)
  assert.equal(readState(home).jobs[0]!.status, 'applying')
})

test('the dashboard accepts a local port only', async () => {
  for (const args of [['--port', '65536'], ['--port'], ['--port', '-1'], ['--port', '3.7'], ['--host', 'example.invalid']]) {
    await assert.rejects(dashboard(args, ''), /openjobs dashboard/)
  }
})

test('the dashboard shows the agent record read-only and never leaks its résumé quotes into edits', async t => {
  const { api, home } = await setup(t)
  updateState(home, state => { state.profile.resume = 'Built reports in SQL for finance teams.' })
  const [job] = (await (await api('POST', sample)).json()).jobs
  assert.equal(job.agent, undefined)
  updateState(home, state => {
    const raw = JSON.stringify({by: 'Agent', fit: {score: 77, decision: 'apply', reasons: ['SQL reports'], strengths: [{requirement: 'SQL', evidence: 'Built reports in SQL'}], gaps: []},
      letter: {text: 'Dear Yellowline team,', claims: [{claim: 'SQL', evidence: 'Built reports in SQL'}]}})
    state.jobs[0]!.agent = recordAgentWork(state.jobs[0]!, state.profile, raw).agent
  })
  const [shown] = (await (await api()).json()).jobs
  assert.deepEqual([shown.agent.fit.score, shown.agent.letter, shown.agent.stale, shown.agent.by], [77, 'Dear Yellowline team,', [], 'Agent'])
  assert.equal(shown.agent.resumeVersion, undefined)
  const response = await api('PATCH', { id: shown.id, version: shown.version, status: 'shortlisted', agent: null })
  assert.equal(response.status, 200)
  assert.equal(readState(home).jobs[0]!.agent?.fit?.score, 77)
  updateState(home, state => { state.profile.resume = 'A different résumé.' })
  assert.deepEqual((await (await api()).json()).jobs[0].agent.stale, ['fit', 'letter'])
})

test('the dashboard shows verify results read-only', async t => {
  const { api, home } = await setup(t)
  const [job] = (await (await api('POST', sample)).json()).jobs
  const liveness = {state: 'gone', reason: 'The Greenhouse board loaded and no longer lists this job.', checkedAt: '2026-12-22T00:00:00.000Z', system: 'greenhouse'}
  updateState(home, state => { state.jobs[0]!.liveness = liveness as never })
  const data = await (await api()).json()
  assert.deepEqual(data.jobs[0].liveness, liveness)
  // Edits keep the verify result; the dashboard cannot write it.
  const moved = await api('PATCH', { id: job.id, version: data.jobs[0].version, status: 'archived', liveness: null })
  assert.equal(moved.status, 200)
  assert.deepEqual([readState(home).jobs[0]!.status, readState(home).jobs[0]!.liveness?.state], ['archived', 'gone'])
})
