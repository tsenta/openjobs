import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { localView } from '../src/cli-format.ts'
import { receives } from '../src/cloud-mailbox.ts'
import { cloud } from '../src/cloud.ts'
import { addJobs, collapseRoles } from '../src/jobs.ts'
import { readState, updateState } from '../src/store.ts'

const email = 'test@example.invalid'
const token = 'T'.repeat(43)
const sessionToken = 'dcs_' + 'S'.repeat(43)
const apiKey = 'sk_test_' + 'K'.repeat(43)
const liveKey = 'sk_live_' + 'L'.repeat(43)
const jobUrl = 'https://example.test/job/one'
const candidate = { firstName: 'Alex', lastName: 'River', email, phone: '+12025550101', zip: '94103' }

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'openjobs-cloud-'))
  const home = join(root, 'data')
  const old = { config: process.env.XDG_CONFIG_HOME, key: process.env.TSENTA_PARTNER_KEY }
  const originalStdin = Object.getOwnPropertyDescriptor(process, 'stdin')!
  process.env.XDG_CONFIG_HOME = join(root, 'config')
  delete process.env.TSENTA_PARTNER_KEY
  t.after(() => {
    Object.defineProperty(process, 'stdin', originalStdin)
    if (old.config === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = old.config
    if (old.key === undefined) delete process.env.TSENTA_PARTNER_KEY
    else process.env.TSENTA_PARTNER_KEY = old.key
    rmSync(root, { recursive: true, force: true })
  })
  const requests: { path: string, method: string, headers: Headers, body: unknown, origin: string }[] = []
  const responses: Response[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(init.redirect, 'error')
    assert.ok(url.pathname.startsWith('/api/v1/'))
    assert.equal(url.protocol, 'https:')
    requests.push({
      path: url.pathname.slice(7) + url.search, method: init.method!, headers: new Headers(init.headers),
      origin: url.origin, body: init.body ? JSON.parse(String(init.body)) : undefined,
    })
    const response = responses.shift()
    if (!response) throw new Error('Unexpected request')
    return response
  })
  const queue = (...values: unknown[]) => {
    for (const value of values) responses.push(value instanceof Response ? value : Response.json(value))
  }
  const call = async (args: string[], input?: string) => {
    Object.defineProperty(process, 'stdin', { configurable: true, value: Readable.from(input ? [Buffer.from(input)] : []) })
    const result = await cloud(args, home)
    for (const secret of [token, sessionToken, liveKey, apiKey]) assert.ok(!JSON.stringify(result).includes(secret))
    return result as Record<string, unknown>
  }
  const dir = join(process.env.XDG_CONFIG_HOME, 'openjobs', 'accounts')
  const creds = () => join(dir, readdirSync(dir).find(name => name.endsWith('.sandbox.json'))!)
  const verify = async () => {
    queue({ email, sessionToken, expiresAt: '2099-01-01T12:00:00.000Z' })
    return call(['verify', email], `https://enterprise.tsenta.com/developer/email#token=${token}&env=sandbox\n`)
  }
  return { call, requests, queue, home, creds, verify, dir, root }
}

test('email, signup, key, payment handoff and revocation stay environment-specific without exposing credentials', async t => {
  const { call, requests, queue, creds, verify, dir, home } = setup(t)
  queue({ sent: true })
  assert.equal((await call(['login', email])).sent, true)
  assert.equal((await verify()).verified, true)
  assert.equal(requests[0].path, '/developer/email/start')
  assert.equal(requests[1].path, '/developer/email/verify')
  assert.equal(requests[1].headers.has('Authorization'), false)
  assert.deepEqual(requests[1].body, { email, token })
  await assert.rejects(call(['signup', 'Example Team']), /accept-terms/)
  // The console's reason is told locally: a refused name says what to change, and the server's own text is never shown.
  queue(Response.json({ code: 'invalid_input', message: 'Do not print this' }, { status: 400 }))
  await assert.rejects(call(['signup', 'Tsenta Team', '--accept-terms']), (error: Error) =>
    /Choose another organization name/.test(error.message) && !error.message.includes('Do not print'))
  await assert.rejects(call(['account', '--live']), /Developer session/)
  queue({ signupOpen: true, organization: null }, { id: 'org' }, { apiKey, keyId: 'one' })
  assert.equal((await call(['account'])).signupOpen, true)
  await call(['signup', 'Example Team', '--accept-terms'])
  assert.deepEqual(requests.at(-1)?.body, { organizationName: 'Example Team', acceptTerms: true })
  assert.equal((await call(['key-create'])).stored, true)
  process.env.TSENTA_PARTNER_KEY = 'sk_test_other'
  await assert.rejects(call(['usage']), /different managed key/)
  delete process.env.TSENTA_PARTNER_KEY
  assert.equal(requests.at(-1)?.headers.get('Authorization'), 'Bearer ' + sessionToken)
  assert.equal(statSync(creds()).mode & 0o777, 0o600)
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  assert.ok(!creds().startsWith(home))
  await assert.rejects(call(['key-create']), /already exists/)
  const purchase = { purchaseId: 'purchase', amountCents: 500, status: 'pending', checkoutUrl: 'https://test.checkout.dodopayments.com/session/example' }
  queue({ balanceCents: 0 }, { plan: 'pay_as_you_go', freeAllowance: 100, freeRemaining: 100, freeJobsPerSearch: 50, remaining: 5000, extra: 'dropped' }, purchase, { purchaseId: 'purchase', status: 'paid', amountCents: 500, creditedCents: 500, reversedCents: 0 }, { ...purchase, amountCents: 600, applications: 100 })
  // Usage includes the jobs database's free searches, read from its own unmetered route.
  assert.deepEqual((await call(['usage'])).jobsDatabase, { plan: 'pay_as_you_go', freeAllowance: 100, freeRemaining: 100, freeJobsPerSearch: 50, remaining: 5000 })
  assert.equal(requests.at(-1)?.path, '/partner/catalog/usage')
  assert.equal(requests.at(-1)?.headers.get('Authorization'), 'Bearer ' + apiKey)
  assert.equal((await call(['checkout', '--cents', '500'])).checkoutUrl, purchase.checkoutUrl)
  assert.deepEqual(requests.at(-1)?.body, { amountCents: 500 })
  assert.equal(requests.at(-1)?.path, '/developer/credit/purchases')
  assert.equal((await call(['purchase', 'purchase'])).status, 'paid')
  assert.equal(requests.at(-1)?.path, '/partner/credit/purchases/purchase')
  await call(['checkout', '--applications', '100'])
  assert.deepEqual(requests.at(-1)?.body, { applications: 100 })
  assert.ok(requests.every(req => req.origin === 'https://api-staging.autojobs.me'))
  await assert.rejects(call(['key-revoke', 'one']), /confirm/)
  queue(new Response(null, { status: 204 }), new Response(null, { status: 204 }))
  await call(['key-revoke', 'one', '--confirm'])
  assert.equal(requests.at(-1)?.method, 'DELETE')
  assert.equal(requests.at(-1)?.path, '/developer/keys/one')
  await assert.rejects(call(['usage']), /API key/)
  await call(['logout'])
  assert.deepEqual(readdirSync(dir), [])
})

test('wrong proof environment, environment keys and malformed input fail before dispatch', async t => {
  const { call, requests } = setup(t)
  await assert.rejects(call(['verify', email], `https://enterprise.tsenta.com/developer/email#token=${token}&env=live`), /matching Developer/)
  await assert.rejects(call(['verify', email, token]), /arguments/)
  await assert.rejects(call(['verify', email, '--token', token]), /option/)
  await assert.rejects(call(['usage', '--live=true']), /option/)
  await assert.rejects(call(['usage', '--live', '--sandbox']), /either/)
  await assert.rejects(call(['checkout', '--cents', '500', '--cents', '600']), /once/)
  await assert.rejects(call(['verify', email], 'a'.repeat(4200)), /too large/)
  process.env.TSENTA_PARTNER_KEY = liveKey
  await assert.rejects(call(['usage']), /sandbox API key/)
  await assert.rejects(call(['checkout', '--cents', '500', '--live']), /Developer account/)
  await assert.rejects(call(['checkout', '--applications', '1.5']), /whole number/)
  await assert.rejects(call(['checkout', '--applications', '1', '--cents', '500']), /exactly one/)
  process.env.TSENTA_PARTNER_KEY = apiKey
  await assert.rejects(call(['usage', '--live']), /live API key/)
  assert.equal(requests.length, 0)
})

test('local PDF, mailbox and tracking use the same member and stable replay key', async t => {
  const { call, requests, queue, home, root } = setup(t)
  process.env.TSENTA_PARTNER_KEY = liveKey
  updateState(home, state => {
    Object.assign(state.profile, { name: 'Alex River', phone: candidate.phone, email })
    state.jobs.push({ id: 'job1', title: 'Reporter', company: 'Example', url: jobUrl, status: 'saved' } as typeof state.jobs[number])
  })
  const resume = join(root, 'resume.pdf')
  writeFileSync(resume, '%PDF-1.4\nexample')
  const args = ['apply', 'job1', '--member', 'user1', '--live', '--zip', candidate.zip, '--inbox', '--resume', resume]
  const preview = await call(args)
  assert.equal(preview.preview, true)
  assert.equal(requests.length, 0)
  await assert.rejects(call(['apply', 'https://example.invalid/demo', ...args.slice(2), '--confirm']), /sandbox postings/)
  assert.equal(requests.length, 0)
  const inbox = { address: 'applicant@example.invalid', created: true }
  const accepted = { applicationId: 'app1', status: 'QUEUED' }
  queue(inbox, inbox, new Response('offline', { status: 503 }), inbox, accepted)
  await call(['inbox', '--create', '--member', 'user1', '--live'])
  await assert.rejects(call([...args, '--confirm']), /HTTP 503/)
  assert.equal(readState(home).jobs[0].status, 'saved')
  await call([...args, '--confirm'])
  assert.deepEqual(requests.map(r => r.path), [
    '/partner/users/user1/inbox', '/partner/users/user1/inbox', '/partner/applications',
    '/partner/users/user1/inbox', '/partner/applications',
  ])
  const key = requests[2].headers.get('idempotency-key')
  assert.match(key!, /^[0-9a-f-]{36}$/)
  assert.equal(key, requests[4].headers.get('idempotency-key'))
  assert.equal(requests[4].origin, 'https://api.tsenta.com')
  assert.deepEqual(requests[4].body, {
    jobUrl, candidate: { ...candidate, email: inbox.address, resumeBase64: readFileSync(resume, 'base64') },
    externalUserId: 'user1', reviewBeforeSubmit: true, mailSource: 'tsenta_inbox',
  })
  assert.equal(readState(home).jobs[0].status, 'applying')
  await assert.rejects(call([...args, '--confirm']), /Already tracked/)
  await assert.rejects(call(['status', 'job1']), /selected environment/)
  queue({ ...accepted, status: 'NEEDS_REVIEW' }, { valid: true }, { status: 'QUEUED' }, { ...accepted, status: 'SUBMITTED' })
  await call(['status', 'job1', '--live'])
  assert.equal(requests.at(-1)?.path, '/partner/applications/app1')
  await assert.rejects(call(['approve', 'app1', 'review', '--live']), /confirm/)
  const edits = [{ fieldId: 'one', value: 'Yes' }]
  await call(['approve', 'app1', 'review', '--edits', '--validate', '--live'], JSON.stringify({ edits }))
  assert.deepEqual(requests.at(-1)?.body, { decision: 'approve', reviewId: 'review', edits, validateOnly: true })
  await call(['approve', 'app1', 'review', '--edits', '--confirm', '--live'], JSON.stringify({ edits }))
  assert.deepEqual(requests.at(-1)?.body, { decision: 'approve', reviewId: 'review', edits })
  await call(['status', 'app1', '--live'])
  assert.equal(readState(home).jobs[0].status, 'applied')
})

test('candidate from file, sandbox listing, screening answers, recommendations and mail metadata', async t => {
  const { call, requests, queue, root } = setup(t)
  process.env.TSENTA_PARTNER_KEY = apiKey
  const details = join(root, 'person.json')
  writeFileSync(details, JSON.stringify(candidate))
  queue({ jobs: [] }, { results: [] }, { applicationId: 'one' }, { status: 'QUEUED' }, { messages: [
    { verification: true, subject: 'secret', snippet: 'secret' }, { verification: false, subject: 'Hello', snippet: 'private' },
  ] })
  await call(['recommend', '--zip', '94103', '--query', 'Data'])
  assert.deepEqual(requests[0].body, { externalUserId: 'openjobs', zip: '94103', q: ['Data'] })
  await call(['check', jobUrl])
  assert.deepEqual(requests[1].body, { urls: [jobUrl] })
  await call(['apply', 'listing:abc', '--candidate', details, '--auto-submit', '--confirm'])
  assert.deepEqual(requests[2].body, { externalUserId: 'openjobs', listingId: 'abc', candidate, reviewBeforeSubmit: false })
  const answers = [{ questionId: 'id', value: 'yes' }]
  await call(['answer', 'one', '--confirm'], JSON.stringify({ answers }))
  assert.deepEqual(requests[3].body, { answers })
  const messages = JSON.stringify(await call(['messages']))
  assert.match(messages, /Hello/)
  assert.doesNotMatch(messages, /secret|private/)
})

test('generic API accepts documented scoped operations and blocks sensitive output and unsupported routes', async t => {
  const { call, requests, queue } = setup(t)
  process.env.TSENTA_PARTNER_KEY = apiKey
  for (const path of ['https://example.invalid', '//host', '/partner/../admin', '/partner/%2e%2e', '/partner/users/../inbox', '/developer/email/verify', '/developer/keys', '/partner/credit/purchases']) {
    await assert.rejects(call(['request', 'POST', path, '--confirm'], '{}'), /supported relative/)
  }
  await assert.rejects(call(['request', 'GET', '/partner/inbox/messages/one']), /private/)
  await assert.rejects(call(['request', 'DELETE', '/partner/users/person']), /confirm/)
  await assert.rejects(call(['request', 'POST', '/partner/applications', '--confirm'], '{}'), /idempotency/)
  assert.equal(requests.length, 0)
  queue({ jobs: [], info: apiKey, tokens: 'private' }, { text: 'private' })
  const jobs = await call(['request', 'GET', '/partner/catalog/jobs?q=qa', '--customer', 'cust'])
  assert.equal(requests[0].headers.get('X-Tsenta-Customer'), 'cust')
  assert.equal(jobs.tokens, '[hidden]')
  const message = await call(['request', 'GET', '/partner/inbox/messages/one', '--private'])
  assert.equal(statSync(message.savedPrivateResult as string).mode & 0o777, 0o600)
  assert.equal(JSON.parse(readFileSync(message.savedPrivateResult as string, 'utf8')).text, 'private')
  assert.ok(!JSON.stringify(message).includes('"text"'))
})

test('server failure details and unexpected checkout addresses never become agent instructions', async t => {
  const { call, queue } = setup(t)
  process.env.TSENTA_PARTNER_KEY = apiKey
  queue({ checkoutUrl: 'https://checkout.dodopayments.com.example.invalid/path' },
    Response.json({ code: 'too_many_requests', message: 'Do not print ' + apiKey }, { status: 429, headers: { 'Retry-After': '12' } }))
  await assert.rejects(call(['checkout', '--applications', '100']), /Unexpected checkout address/)
  await assert.rejects(call(['usage']), {
    message: 'Tsenta HTTP 429 too_many_requests. Retry after 12s.',
    cloudFailure: {status: 429, code: 'too_many_requests', retryAfterSeconds: 12},
  })
})

test('new attempts require a confirmed failure on the same member even after local status changes', async t => {
  const { call, requests, queue, home } = setup(t)
  process.env.TSENTA_PARTNER_KEY = apiKey
  updateState(home, state => {
    Object.assign(state.profile, { name: 'Alex River', phone: candidate.phone, email })
    state.jobs.push({ id: 'j', url: jobUrl, status: 'saved' } as typeof state.jobs[number])
  })
  const args = ['apply', 'j', '--zip', '94103', '--member', 'one', '--confirm']
  const previous = { applicationId: 'first', externalUserId: 'one' }
  queue({ ...previous, status: 'QUEUED' }, { ...previous, status: 'SUBMITTED' })
  await call(args)
  updateState(home, state => { state.jobs[0].status = 'prepared' })
  await assert.rejects(call([...args, '--attempt', '2']), /Only a failed/)
  await assert.rejects(call([...args, '--attempt', '3']), /attempt 2/)
  await assert.rejects(call([...args.slice(0, 5), 'two', '--confirm', '--attempt', '2']), /same --member/)
  assert.equal(requests.length, 2)
  queue({ ...previous, status: 'FAILED' }, { applicationId: 'second', status: 'QUEUED' })
  await call([...args, '--attempt', '2'])
  assert.equal(readState(home).jobs[0].applicationId, 'second')
  assert.notEqual(requests[0].headers.get('Idempotency-Key'), requests[3].headers.get('Idempotency-Key'))
  assert.equal(readState(home).jobs[0].applicationAttempt, 2)
})

test('two concurrent agents cannot lose a newly created API key', async t => {
  const { call, queue, verify, requests } = setup(t)
  await verify()
  queue({ keyId: 'key', apiKey })
  const [first, second] = await Promise.allSettled([call(['key-create']), call(['key-create'])])
  assert.equal(first.status, 'fulfilled')
  assert.equal(second.status, 'rejected')
  assert.equal(requests.filter(req => req.path === '/developer/keys').length, 1)
})

test('preview checks ZIP offline, names the flag, and explicitly warns when review is disabled', async t => {
  const { call, requests, home, root } = setup(t)
  const file = join(root, 'candidate.json')
  writeFileSync(file, JSON.stringify({ ...candidate, zip: 'oops' }))
  updateState(home, state => Object.assign(state.profile, { name: 'Alex River', phone: candidate.phone, email }))
  process.env.XDG_CONFIG_HOME = 'unavailable'
  await assert.rejects(call(['apply', jobUrl]), /--zip/)
  await assert.rejects(call(['apply', jobUrl, '--candidate', file]), /--zip/)
  await assert.rejects(call(['apply', jobUrl, '--zip', '9410']), /--zip/)
  await assert.rejects(call(['apply', jobUrl, '--zpi', '94103']), /--zpi/)
  const preview = await call(['apply', jobUrl, '--zip', '02108-1234', '--auto-submit'])
  assert.equal(preview.reviewBeforeSubmit, false)
  assert.match(String(preview.notice), /review is off/i)
  assert.equal(requests.length, 0)
})

test('candidates outside the US apply with a country and postal code, from flags or the candidate file', async t => {
  const { call, requests, queue, home, root } = setup(t)
  process.env.TSENTA_PARTNER_KEY = apiKey
  updateState(home, state => Object.assign(state.profile, { name: 'Asha Rao', phone: '+919876543210', email }))
  const file = join(root, 'candidate.json')
  const write = (value: object) => writeFileSync(file, JSON.stringify(value))
  const sent = async (...args: string[]) => {
    queue({ applicationId: 'one' })
    await call(['apply', jobUrl, '--confirm', ...args])
    const { zip, country, postalCode } = (requests.at(-1)!.body as { candidate: Record<string, unknown> }).candidate
    return { zip, country, postalCode }
  }
  const india = { zip: undefined, country: 'IN', postalCode: '560001' }
  assert.deepEqual(await sent('--country', 'in', '--postal-code', ' 560001 '), india)
  const workAuthorizations = [{ country: 'IN', authorized: true, needsSponsorship: false, basis: 'citizen' }]
  write({ country: 'IN', postalCode: '560001', city: 'Bengaluru', workAuthorizations, citizenshipCountries: ['IN'] })
  assert.deepEqual(await sent('--candidate', file), india)
  assert.deepEqual((requests.at(-1)!.body as { candidate: Record<string, unknown> }).candidate.workAuthorizations, workAuthorizations)
  // A flag replaces the code in the file, whichever kind the file has.
  assert.deepEqual(await sent('--candidate', file, '--postal-code', '110001'), { ...india, postalCode: '110001' })
  assert.deepEqual(await sent('--candidate', file, '--country', 'IN'), india)
  // Tsenta reads an empty string as left out.
  write({ country: 'US', zip: '94103', postalCode: '' })
  assert.deepEqual(await sent('--candidate', file), { zip: '94103', country: 'US', postalCode: undefined })
  write({ zip: '94103' })
  assert.deepEqual(await sent('--candidate', file), { zip: '94103', country: undefined, postalCode: undefined })
  // US territories use ZIP codes, and a country without postal codes needs none.
  assert.deepEqual(await sent('--country', 'PR', '--postal-code', '00901'), { zip: '00901', country: 'PR', postalCode: undefined })
  assert.deepEqual(await sent('--country', 'AE'), { zip: undefined, country: 'AE', postalCode: undefined })
  assert.match(String((await call(['apply', jobUrl, '--country', 'AE'])).notice), /No postal code given\. Leave it out only if AE has none/)

  const before = requests.length
  await assert.rejects(call(['apply', jobUrl]), /--zip 94103 in the US.*--country IN --postal-code 560001/)
  await assert.rejects(call(['apply', jobUrl, '--zip', '560001']), /--country IN --postal-code 560001/)
  await assert.rejects(call(['apply', jobUrl, '--postal-code', '560001']), /Add --country/)
  await assert.rejects(call(['apply', jobUrl, '--country', 'India', '--postal-code', '560001']), /two-letter code/)
  await assert.rejects(call(['apply', jobUrl, '--country', 'UK', '--postal-code', 'SW1A 1AA']), /United Kingdom is GB/)
  // Another country never goes out with the file's old code or city.
  for (const [saved, country] of [[{ country: 'IN', postalCode: '560001', city: 'Bengaluru' }, 'GB'], [{ country: 'DE', postalCode: '10115' }, 'US'], [{ zip: '94103', city: 'San Francisco' }, 'IN']] as const) {
    write(saved)
    await assert.rejects(call(['apply', jobUrl, '--candidate', file, '--country', country]), /address is in (?:IN|DE|the US), not/)
    await assert.rejects(call(['apply', jobUrl, '--candidate', file, '--country', country, '--postal-code', '94103']), /address is in/)
  }
  await assert.rejects(call(['apply', jobUrl, '--country', 'IN', '--zip', '94103']), /For IN use --postal-code/)
  await assert.rejects(call(['apply', jobUrl, '--country', 'US', '--postal-code', '560001']), /five-digit US ZIP/)
  await assert.rejects(call(['apply', jobUrl, '--zip', '94103', '--postal-code', '94103']), /not both/)
  write({ zip: '94103', postalCode: '560001', country: 'IN' })
  await assert.rejects(call(['apply', jobUrl, '--candidate', file]), /both zip and postalCode/)
  await assert.rejects(call(['recommend', '--zip', '560001']), /openjobs search "TITLE" --country CC --can-apply/)
  assert.equal(requests.length, before)
})

test('missing field IDs survive structured errors without exposing credentials or server text', async t => {
  const { call, queue } = setup(t)
  process.env.TSENTA_PARTNER_KEY = apiKey
  queue(Response.json({
    code: 'missing_fields', message: 'sensitive', missingFields: ['zip', 'role::description::0', apiKey, null],
  }, { status: 422 }))
  await assert.rejects(call(['approve', 'id', 'review', '--validate']), (error: any) => {
    assert.deepEqual(error.cloudFailure.missingFields, ['zip', 'role::description::0'])
    assert.doesNotMatch(error.message, /sensitive|sk_test_/)
    return true
  })
})

test('checkout hands off to the buyer and resumes by ID without mistaking refunds or partial payment for full credit', async t => {
  const { call, queue, requests } = setup(t)
  process.env.TSENTA_PARTNER_KEY = liveKey
  const pending = { purchaseId: 'order', status: 'pending', amountCents: 600, applications: 100, creditedCents: 0, reversedCents: 0 }
  const paid = { ...pending, status: 'paid', creditedCents: 600 }
  queue(
    { ...pending, checkoutUrl: 'https://checkout.dodopayments.com/session/example' },
    { data: [pending] }, pending, paid, { ...paid, reversedCents: 600 },
    { ...paid, creditedCents: 500 }, { ...paid, purchaseId: 'different' },
  )
  const purchase = await call(['checkout', '--applications', '100', '--live'])
  const resume = ['purchase', 'order', '--live']
  assert.deepEqual(purchase.resumeArgs, ['cloud', ...resume])
  assert.equal(purchase.creditedInFull, false)
  assert.deepEqual((await call(['purchases', '--live'])).data, [{ ...pending, creditedInFull: false, netCreditedCents: 0 }])
  assert.equal((await call(resume)).creditedInFull, false)
  assert.equal((await call(resume)).creditedInFull, true)
  const refunded = await call(resume)
  assert.equal(refunded.creditedInFull, false)
  assert.equal(refunded.netCreditedCents, 0)
  assert.equal((await call(resume)).creditedInFull, false)
  await assert.rejects(call(resume), /purchase ID/)
  assert.ok(requests.slice(1).every(req => req.method === 'GET'))
})

test('a job saved from a Tsenta search applies by its listing ID only in the environment it came from', async t => {
  const { call, requests, queue, root, home } = setup(t)
  process.env.TSENTA_PARTNER_KEY = apiKey
  const details = join(root, 'person.json')
  writeFileSync(details, JSON.stringify(candidate))
  updateState(home, state => {
    state.jobs.push({ id: 'sbx', url: jobUrl, status: 'saved', listingId: 'lst_1', listingEnvironment: 'sandbox', canApply: true } as typeof state.jobs[number])
    state.jobs.push({ id: 'liv', url: 'https://example.test/job/two', status: 'saved', listingId: 'lst_2', listingEnvironment: 'live', canApply: true } as typeof state.jobs[number])
  })
  queue({ applicationId: 'a1' }, { applicationId: 'a2' })
  await call(['apply', 'sbx', '--candidate', details, '--confirm'])
  assert.deepEqual((requests[0].body as Record<string, unknown>).listingId, 'lst_1')
  assert.equal((requests[0].body as Record<string, unknown>).jobUrl, undefined)
  // A live listing ID means nothing in the sandbox, so that job goes by its URL.
  await call(['apply', 'liv', '--candidate', details, '--confirm'])
  assert.equal((requests[1].body as Record<string, unknown>).listingId, undefined)
  assert.equal((requests[1].body as Record<string, unknown>).jobUrl, 'https://example.test/job/two')
})

test('a role in several cities applies to the posting for the person\'s city, and asks when that is unclear', async t => {
  const { call, requests, queue, root, home } = setup(t)
  process.env.TSENTA_PARTNER_KEY = apiKey
  const details = join(root, 'person.json')
  writeFileSync(details, JSON.stringify(candidate))
  const post = (id: string, location: string, canApply = true) =>
    ({ title: 'Engineer', company: 'Acme', url: 'https://jobs.example.test/' + id, location, listingId: id, listingEnvironment: 'sandbox' as const, canApply })
  const found = collapseRoles([post('tokyo', 'Tokyo, Japan', false), post('paris', 'Paris, France', false), post('paris2', 'Paris, France'), post('nyc', 'New York, NY')])
  let id = ''
  updateState(home, state => {
    state.profile.location = 'Paris'
    addJobs(state, found, { sameRole: true })
    id = state.jobs[0].id
  })
  assert.equal(readState(home).jobs[0].canApply, true)
  const apply = (...extra: string[]) => call(['apply', id, '--candidate', details, ...extra])
  const place = (location: string) => updateState(home, state => { state.profile.location = location })

  // Two Paris postings are one answer: the one Tsenta can apply to.
  const preview = await apply()
  assert.deepEqual([preview.target, (preview.posting as Record<string, unknown>).location], [{ listingId: 'paris2' }, 'Paris, France'])
  // No match, or no location: nothing is sent, and the error numbers the choices.
  for (const elsewhere of ['Berlin', '']) {
    place(elsewhere)
    await assert.rejects(apply('--confirm'), (error: Error & { code: string }) =>
      error.code === 'choose_posting' && /1: Tokyo, Japan \| 2: Paris, France \| .*4: New York, NY/.test(error.message))
  }
  await assert.rejects(apply('--posting', '9'), /from 1 to 4/)
  await assert.rejects(call(['apply', jobUrl, '--candidate', details, '--posting', '1']), /saved job/)
  assert.equal(requests.length, 0)

  // The person's choice wins over the profile, and a retry goes back to the same posting without asking.
  place('Paris')
  queue({ applicationId: 'a1', status: 'QUEUED' }, { applicationId: 'a1', status: 'FAILED' },
    { applicationId: 'a1', status: 'FAILED', externalUserId: 'openjobs' }, { applicationId: 'a2', status: 'QUEUED' })
  await apply('--posting', '4', '--confirm')
  assert.equal((requests[0].body as Record<string, unknown>).listingId, 'nyc')
  assert.match(localView(readState(home).jobs[0]) ?? '', /4\. New York, NY .*your application went here/)
  await call(['status', 'a1'])
  await apply('--attempt', '2', '--confirm')
  assert.equal((requests[3].body as Record<string, unknown>).listingId, 'nyc')
  assert.notEqual(requests[0].headers.get('idempotency-key'), requests[3].headers.get('idempotency-key'))
})

test('openjobs login: an agent sends the link, then verifies, accepts the terms and saves a live key in one step', async t => {
  const { requests, queue, dir } = setup(t)
  const { login } = await import('../src/login.ts')
  const { localCommand } = await import('../src/local.ts')
  const home = join(dir, '..', '..', 'login-home')
  const pipe = (input: string) => Object.defineProperty(process, 'stdin', { configurable: true, value: Readable.from([Buffer.from(input)]) })
  queue({ sent: true })
  const sent = await login([email, '--send'], home)
  assert.equal(sent.sent, true)
  assert.equal(requests[0].origin, 'https://api.tsenta.com')
  assert.match(String(sent.next), /--verify --accept-terms/)

  // Without --accept-terms the email is verified, nothing is created, and a rerun with it finishes without a new link.
  queue({ email, sessionToken, expiresAt: '2099-01-01T12:00:00.000Z' }, { signupOpen: true, organization: null })
  pipe(`https://enterprise.tsenta.com/developer/email#token=${token}&env=live\n`)
  await assert.rejects(login([email, '--verify'], home), { code: 'terms_required' })
  assert.ok(!requests.some(request => request.method === 'POST' && request.path === '/developer/signup'))

  queue({ signupOpen: true, organization: null }, { id: 'org' }, { apiKey: liveKey, keyId: 'k1' },
    { plan: 'pay_as_you_go', freeAllowance: 100, freeRemaining: 100, freeJobsPerSearch: 50, remaining: 5000 },
    { applicationTrial: { limit: 25, remaining: 25, expiresAt: null } })
  pipe('')
  const done = await login([email, '--accept-terms', '--organization', 'Riley search'], home)
  assert.deepEqual([done.signedIn, done.organizationCreated, done.keyId, done.freeSearchesLeft, done.environment], [true, true, 'k1', 100, 'live'])
  assert.equal((done as Record<string, unknown>).freeApplicationsLeft, 25)
  assert.match(String(done.next), /you have 25 free applications for one candidate, no card needed/)
  const signup = requests.find(request => request.method === 'POST' && request.path === '/developer/signup')
  assert.deepEqual(signup?.body, { organizationName: 'Riley search', acceptTerms: true })
  assert.ok(!JSON.stringify(done).includes(liveKey))

  queue({ plan: 'pay_as_you_go', freeRemaining: 99 }, { balanceCents: 0 })
  const again = await login([], home) as Record<string, unknown>
  assert.deepEqual([again.alreadySignedIn, again.freeApplicationsLeft], [true, undefined])

  // The saved live key now runs a free search: one page of at most 50 jobs, however large --limit is.
  queue({ plan: 'pay_as_you_go', freeAllowance: 100, freeRemaining: 99, freeJobsPerSearch: 50 },
    { jobs: [{ listingId: 'l1', url: 'https://boards.example.invalid/l1', title: 'Engineer', companyName: 'Example' }], pagination: { hasMore: true, nextCursor: 'c1' } },
    { plan: 'pay_as_you_go', freeAllowance: 100, freeRemaining: 98, freeJobsPerSearch: 50 })
  const result = await localCommand('search', ['engineer', '--limit', '100'], home) as Record<string, unknown>
  assert.match(requests.at(-2)!.path, /^\/partner\/catalog\/jobs\?q=engineer&limit=50$/)
  assert.ok(!requests.some(request => request.path.includes('cursor=')))
  assert.deepEqual([result.added, (result.jobsUsage as Record<string, unknown>).freeRemaining, result.environment], [1, 98, 'live'])
  assert.match(String(result.limited), /up to 50 jobs/)

  // Tsenta cannot apply to that job, so nothing was offered or read. One it can apply to brings up the free applications.
  assert.equal(result.offer, undefined)
  const searchWith = async (usage: unknown) => {
    queue({ plan: 'pay_as_you_go', freeRemaining: 97 },
      { jobs: [{ listingId: 'l9', url: 'https://boards.example.invalid/l9', title: 'Data Engineer', companyName: 'Example', canApply: true }] },
      { plan: 'pay_as_you_go', freeRemaining: 96 }, usage)
    return await localCommand('search', ['engineer'], home) as Record<string, unknown>
  }
  const offered = await searchWith({ applicationTrial: { limit: 25, remaining: 25, expiresAt: null } })
  assert.equal(offered.freeApplicationsLeft, 25)
  assert.match(String(offered.offer), /^You have 25 free applications for one candidate, no card needed\. Want Tsenta to apply to the one it can here\?.*--live.*Nothing is sent until you add --confirm\.$/)
  assert.ok(localView(offered)?.includes(String(offered.offer)))
  // Used up, not on offer, or unknown: no word of it, and the search still answers.
  for (const usage of [{ applicationTrial: { limit: 25, remaining: 0, expiresAt: '2026-01-01T00:00:00.000Z' } }, { balanceCents: 0 }, Response.json({}, { status: 503 })]) {
    const none = await searchWith(usage)
    assert.deepEqual([none.matched, none.offer, none.freeApplicationsLeft], [1, undefined, undefined])
  }

  // A throwaway address gets no free searches, so its first search is refused.
  queue({ plan: 'pay_as_you_go', freeAllowance: 0, freeRemaining: 0 }, Response.json({ code: 'out_of_credits' }, { status: 402 }))
  await assert.rejects(localCommand('search', ['engineer'], home), (error: Error & {code: string}) =>
    error.code === 'out_of_credits' && /throwaway/.test(error.message) && /cloud checkout --dollars 5 --live/.test(error.message))
  // Someone who used the 100 is told so, without the throwaway sentence.
  queue({ plan: 'pay_as_you_go', freeAllowance: 100, freeRemaining: 0 }, Response.json({ code: 'out_of_credits' }, { status: 402 }))
  await assert.rejects(localCommand('search', ['engineer'], home), (error: Error) =>
    /^Your 100 free searches are used and there is no credit left\. Jobs cost \$5 per 1,000 and applications \$0\.06 each.*openjobs cloud checkout --dollars 5 --live prints a card checkout link/.test(error.message) && !/throwaway/.test(error.message))
  // The search that uses the last of it says so at once, in JSON and in the terminal.
  queue({ plan: 'pay_as_you_go', freeAllowance: 100, freeRemaining: 1 }, { jobs: [] }, { plan: 'pay_as_you_go', freeAllowance: 100, freeRemaining: 0, remaining: 0 })
  const last = await localCommand('search', ['engineer'], home) as Record<string, unknown>
  assert.match(String(last.creditNeeded), /^No free searches or credit left.*checkout --dollars 5 --live/)
  assert.ok(localView(last)?.includes(String(last.creditNeeded)))

  // Credit that runs out on page two keeps and saves the paid jobs from page one.
  queue({ plan: 'pay_as_you_go', freeAllowance: 100, freeRemaining: 0 },
    { jobs: [{ listingId: 'm1', url: 'https://boards.example.invalid/m1', title: 'Backend Engineer', companyName: 'Example' },
      { listingId: 'm2', url: 'https://boards.example.invalid/m2', title: 'Frontend Engineer', companyName: 'Example' }], pagination: { hasMore: true, nextCursor: 'c1' } },
    Response.json({ code: 'out_of_credits' }, { status: 402 }), { plan: 'pay_as_you_go', freeRemaining: 0, remaining: 0 })
  const partial = await localCommand('search', ['engineer', '--limit', '10'], home) as Record<string, unknown>
  assert.equal(partial.added, 2)
  assert.match(String(partial.stoppedReason), /^Stopped after 2 jobs: credit ran out\. The jobs found are saved\. Jobs cost \$5 per 1,000 .*checkout --dollars 5 --live/)
  assert.equal(partial.creditNeeded, undefined)

  process.env.TSENTA_PARTNER_KEY = apiKey
  await assert.rejects(login([], home), /TSENTA_PARTNER_KEY is set/)
})

test('openjobs login in a terminal asks for the email, the link and a yes to the terms', async t => {
  const { requests, queue, dir } = setup(t)
  const { login } = await import('../src/login.ts')
  const said: string[] = []
  const prompt = (answers: string[]) => ({ ask: async (question: string) => { said.push(question); return answers.shift() ?? '' }, say: (line: string) => { said.push(line) }, close: () => {} })

  const declined = join(dir, '..', '..', 'declined')
  queue({ sent: true }, { email, sessionToken, expiresAt: '2099-01-01T12:00:00.000Z' }, { signupOpen: true, organization: null })
  await assert.rejects(login([], declined, prompt([email, `https://enterprise.tsenta.com/developer/email#token=${token}&env=live`, 'no'])), { code: 'terms_required' })
  assert.ok(!requests.some(request => request.method === 'POST' && request.path === '/developer/signup'))
  for (const link of ['https://tsenta.com/terms', 'https://tsenta.com/developer-terms', 'https://tsenta.com/privacy']) assert.ok(said.some(line => line.includes(link)))

  const home = join(dir, '..', '..', 'accepted')
  queue({ sent: true }, { email, sessionToken, expiresAt: '2099-01-01T12:00:00.000Z' }, { signupOpen: true, organization: null },
    { signupOpen: true, organization: null }, Response.json({ code: 'name_taken' }, { status: 409 }),
    { signupOpen: true, organization: null }, { id: 'org' }, { apiKey: liveKey, keyId: 'k2' }, Response.json({ code: 'not_found' }, { status: 404 }))
  const done = await login([], home, prompt([email, `https://enterprise.tsenta.com/developer/email#token=${token}&env=live`, 'yes', '', 'Riley search']))
  assert.deepEqual([done.signedIn, done.keyId, done.freeSearchesLeft], [true, 'k2', undefined])
  const signups = requests.filter(request => request.method === 'POST' && request.path === '/developer/signup').map(request => request.body)
  assert.deepEqual(signups, [{ organizationName: email, acceptTerms: true }, { organizationName: 'Riley search', acceptTerms: true }])
  assert.ok(said.some(line => line.includes('Another organization is called')))
  await assert.rejects(login([], join(dir, '..', '..', 'agent')), /--send/)
})

const inboxAddress = 'alex.river_0123456789ab@inbox.example.invalid'
const noInbox = { created: false, address: null, createdAt: null }
const noGmail = { connected: false, status: 'not_connected', emailAddress: null, connectedAt: null }
const users = '/partner/users/openjobs'

function applicant(t: TestContext, key = liveKey, address = email) {
  const context = setup(t)
  process.env.TSENTA_PARTNER_KEY = key
  updateState(context.home, state => {
    Object.assign(state.profile, { name: 'Alex River', phone: candidate.phone, email: address })
    state.jobs.push({ id: 'job1', url: jobUrl, status: 'saved' } as typeof state.jobs[number])
  })
  const resume = join(context.root, 'resume.pdf')
  writeFileSync(resume, '%PDF-1.4\nexample')
  return { ...context, args: ['apply', 'job1', '--zip', '94103', '--resume', resume, '--live', '--confirm'] }
}

test('a live application is refused before anything is sent when Tsenta cannot read the employer email', async t => {
  const { call, requests, queue, home, args } = applicant(t)
  queue({ mailSource: 'auto' }, noGmail, noInbox)
  await assert.rejects(call(args), (error: Error & { code: string }) => {
    assert.equal(error.code, 'mailbox_required')
    for (const part of ['Nothing was sent', 'openjobs cloud mailbox inbox --live', 'openjobs cloud mailbox gmail --live', '--no-mailbox']) assert.ok(error.message.includes(part), part)
    return true
  })
  assert.deepEqual(requests.map(r => [r.method, r.path]), [['GET', users + '/mail-source'], ['GET', users + '/gmail'], ['GET', users + '/inbox']])
  assert.equal(readState(home).jobs[0].status, 'saved')

  // An inbox that exists but would not get this application's mail, another Gmail, and an expired one each say so.
  queue({ mailSource: 'auto' }, noGmail, { created: true, address: inboxAddress })
  await assert.rejects(call(args), new RegExp(`private Tsenta inbox \\(${inboxAddress}\\).*--inbox`))
  queue({ mailSource: 'auto' }, { connected: true, status: 'connected', emailAddress: 'other@gmail.com' }, noInbox)
  await assert.rejects(call(args), /connected Gmail is other@gmail\.com, but the application's email is test@example\.invalid/)
  queue({ mailSource: 'gmail' }, { connected: false, status: 'expired', emailAddress: 'other@gmail.com' })
  await assert.rejects(call([...args, '--member', 'one']), /no longer connected.*cloud mailbox gmail --member one --live/)
  queue({ mailSource: 'tsenta_inbox' }, noInbox)
  await assert.rejects(call(args), /inbox does not exist yet/)
  assert.ok(requests.every(r => r.method === 'GET'))

  // --no-mailbox sends the application as it is, with no check.
  queue({ applicationId: 'app', status: 'QUEUED' })
  await call([...args, '--no-mailbox'])
  assert.equal((requests.at(-1)?.body as any).candidate.email, email)
  await assert.rejects(call(['apply', jobUrl, ...args.slice(2), '--no-mailbox', '--inbox']), /--inbox or --no-mailbox/)
})

test('a live application uses the chosen mailbox: the inbox address, the matching Gmail or the mailbox API', async t => {
  const { call, requests, queue, args } = applicant(t, liveKey, 'alex.river+jobs@gmail.com')
  const direct = (n: number) => ['apply', `${jobUrl}/${n}`, ...args.slice(2)]
  const sent = () => requests.at(-1)?.body as { candidate: { email: string }, mailSource?: string }
  queue({ mailSource: 'tsenta_inbox' }, { created: true, address: inboxAddress }, { applicationId: 'a' })
  assert.equal((await call(direct(1))).tsentaInbox, inboxAddress)
  assert.deepEqual([sent().candidate.email, sent().mailSource], [inboxAddress, 'tsenta_inbox'])
  for (const mailSource of ['auto', 'gmail']) {
    queue({ mailSource }, { connected: true, status: 'connected', emailAddress: 'alexriver@gmail.com' }, { applicationId: 'b' })
    await call(direct(2))
    assert.deepEqual([sent().candidate.email, sent().mailSource], ['alex.river+jobs@gmail.com', undefined])
  }
  queue({ mailSource: 'mailbox_api' }, { applicationId: 'c' })
  await call(direct(3))
  assert.equal(sent().candidate.email, 'alex.river+jobs@gmail.com')
  assert.deepEqual([receives('a.b@googlemail.com', 'AB+x@gmail.com'), receives('a.b@example.com', 'ab@example.com'), receives(null, 'a@b.c'), receives('a@b.c', undefined)], [true, false, false, false])
})

test('a mailbox check that fails says so, and one refused for credit leaves the answer to the application', async t => {
  const { call, requests, queue, args } = applicant(t)
  queue(new Response('down', { status: 503 }))
  await assert.rejects(call(args), (error: any) => error.code === 'mailbox_check_failed' && error.cloudFailure.status === 503 &&
    /Could not check .*HTTP 503 request_failed.*nothing was sent.*--no-mailbox/.test(error.message) && !/No mailbox is set up/.test(error.message))
  // No queued response: the connection fails.
  await assert.rejects(call(args), /Could not check .*connection failed/)
  assert.ok(requests.every(r => r.method === 'GET'))
  // A used up trial refuses the check, but an application accepted earlier is still answered when it is sent again.
  const used = () => Response.json({ code: 'credit_required', reason: 'trial_used', message: 'private' }, { status: 402 })
  queue(used(), used())
  await assert.rejects(call(args), (error: any) => error.cloudFailure.reason === 'trial_used' &&
    /The 25 free applications are used\. .*\$0\.06 each.*checkout --dollars 5 --live/.test(error.message) && !/private/.test(error.message))
  assert.equal(requests.at(-1)?.path, '/partner/applications')
  // An unusable key is reported as itself.
  delete process.env.TSENTA_PARTNER_KEY
  await assert.rejects(call(args), /Missing API key/)
})

test('sandbox applications need no mailbox, and a mail source refusal says what to run', async t => {
  const { call, requests, queue, args } = applicant(t, apiKey)
  const sandbox = args.filter(arg => arg !== '--live')
  queue(Response.json({ code: 'inbox_address_mismatch', message: 'private' }, { status: 422 }), { applicationId: 'app', status: 'QUEUED' })
  await assert.rejects(call(sandbox), /Add --inbox to cloud apply, or check openjobs cloud mailbox\./)
  await call(sandbox)
  assert.deepEqual(requests.map(r => r.path), ['/partner/applications', '/partner/applications'])
  queue({ applicationId: 'app', status: 'FAILED', failureReason: 'mailbox_not_configured' })
  assert.match(String((await call(['status', 'app'])).next), /cloud mailbox inbox or openjobs cloud mailbox gmail, then apply again with --attempt 2/)
})

test('cloud mailbox shows the setup, creates the private inbox and prints a Gmail connect link', async t => {
  const { call, requests, queue, home } = applicant(t)
  queue({ mailSource: 'auto', updatedAt: null }, noInbox, noGmail)
  const none = await call(['mailbox', '--live'])
  assert.deepEqual([none.ready, none.using, none.member], [false, null, 'openjobs'])
  assert.match(String(none.next), /cloud mailbox inbox --live.*cloud mailbox gmail --live/)

  queue(Response.json({ created: true, address: inboxAddress }, { status: 201 }), { mailSource: 'tsenta_inbox' })
  const created = await call(['mailbox', 'inbox', '--live'])
  assert.deepEqual([created.ready, created.address], [true, inboxAddress])
  assert.match(String(created.next), new RegExp(`cloud apply --live now gives employers ${inboxAddress}.*cloud messages --live`))
  assert.deepEqual(requests.slice(-2).map(r => [r.method, r.path, r.body]), [
    ['POST', users + '/inbox', { firstName: 'Alex', lastName: 'River' }], ['PUT', users + '/mail-source', { mailSource: 'tsenta_inbox' }],
  ])

  // The profile's address cannot be read through Google when another provider receives it.
  updateState(home, state => { state.profile.email = 'alex@outlook.com' })
  await assert.rejects(call(['mailbox', 'gmail', '--live']), /not a Gmail address.*cloud mailbox inbox --live/)
  const connectUrl = 'https://api.example.invalid/api/v1/partner-connect/gmail/link.signature'
  queue({ linkId: 'one', url: connectUrl, expiresAt: '2099-01-01T00:00:00Z' }, { mailSource: 'gmail' })
  const link = await call(['mailbox', 'gmail', '--email', 'alex@gmail.com', '--member', 'one', '--live'])
  assert.deepEqual([link.connectUrl, link.ready], [connectUrl, false])
  assert.match(String(link.next), /within an hour.*openjobs cloud mailbox --member one --live.*openjobs profile --email alex@gmail\.com/)
  assert.deepEqual(requests.slice(-2).map(r => [r.path, r.body]), [
    ['/partner/users/one/gmail/connect-links', { email: 'alex@gmail.com' }], ['/partner/users/one/mail-source', { mailSource: 'gmail' }],
  ])
  await assert.rejects(call(['mailbox', 'outlook', '--live']), /cloud mailbox gmail/)
  await assert.rejects(call(['mailbox', 'inbox', '--email', email]), /--email goes with/)
})

test('checkout --dollars prints a link for that amount with the session, or with the key once the session ends', async t => {
  const { call, requests, queue, verify, creds } = setup(t)
  await verify()
  queue({ apiKey, keyId: 'one' })
  await call(['key-create'])
  const order = { purchaseId: 'order', status: 'pending', checkoutUrl: 'https://test.checkout.dodopayments.com/session/example' }
  await assert.rejects(call(['checkout']), /exactly one of --dollars.*checkout --dollars 5\./)
  await assert.rejects(call(['checkout', '--dollars', '4']), /\$5 to \$5,000/)
  await assert.rejects(call(['checkout', '--dollars', '5001']), /\$5 to \$5,000/)
  queue({ ...order, amountCents: 2000 })
  const bought = await call(['checkout', '--dollars', '20'])
  assert.deepEqual([bought.checkoutUrl, bought.amount], [order.checkoutUrl, '$20.00'])
  assert.deepEqual([requests.at(-1)?.path, requests.at(-1)?.body], ['/developer/credit/purchases', { amountCents: 2000 }])

  // Tsenta ended the session: the key buys the 84 applications that cover $5.
  queue(Response.json({ code: 'unauthorized' }, { status: 401 }), { ...order, amountCents: 504, applications: 84 })
  assert.equal((await call(['checkout', '--dollars', '5'])).amount, '$5.04')
  assert.deepEqual([requests.at(-1)?.path, requests.at(-1)?.body], ['/partner/credit/purchases', { applications: 84 }])
  // A session past its expiry is not tried, and the most stays within one purchase.
  writeFileSync(creds(), JSON.stringify({ ...JSON.parse(readFileSync(creds(), 'utf8')), expiresAt: '2020-01-01T00:00:00Z' }))
  const before = requests.length
  queue({ ...order, amountCents: 499_998, applications: 83_333 })
  assert.equal((await call(['checkout', '--dollars', '5000'])).amount, '$4999.98')
  assert.equal(requests.length, before + 1)
  // Another price per application would charge another amount, so no link is given.
  queue({ ...order, amountCents: 840, applications: 84 })
  await assert.rejects(call(['checkout', '--dollars', '5']), /own price per application/)
})

test('an application refused for credit names the price and the command that prints a checkout link', async t => {
  const { call, queue } = applicant(t, apiKey)
  const apply = ['apply', jobUrl, '--zip', '94103', '--confirm']
  const refused = (code: string, reason?: string) => Response.json({ code, reason }, { status: 402 })
  queue(refused('out_of_credits'), refused('credit_required', 'resume_unverified'), refused('credit_required', 'constructor'),
    refused('credit_required', 'different_member'), refused('credit_required', 'different_candidate'))
  await assert.rejects(call(apply), /^Error: Tsenta HTTP 402 out_of_credits\. There is not enough credit left\. .*\$0\.06 each.*openjobs cloud checkout --dollars 5 prints/)
  await assert.rejects(call(apply), /text PDF whose first lines show the same name and phone number[^$]*No credit is needed[^$]*$/)
  await assert.rejects(call(apply), /This needs credit\. Jobs cost/)
  await assert.rejects(call(apply), /same --member ID as before[^$]*No credit is needed[^$]*$/)
  await assert.rejects(call(apply), /this application is for another one\. Jobs cost/)
})

test('the inbox before the first free application says when it opens, and asks for credit only when it is needed', async t => {
  const { call, requests, queue } = applicant(t)
  const refused = () => Response.json({ code: 'credit_required' }, { status: 402 })
  queue(refused(), { applicationTrial: { limit: 25, remaining: 25, expiresAt: null } })
  const empty = await call(['messages', '--live'])
  assert.deepEqual(empty.messages, [])
  assert.match(String(empty.next), /opens with this organization's first application.*No credit is needed.*cloud apply --live/)
  assert.deepEqual(requests.map(r => r.path.split('?')[0]), ['/partner/inbox/messages', '/partner/usage'])

  // No trial, a trial that ended, or a usage check that failed: the refusal stands.
  for (const usage of [{}, { applicationTrial: { limit: 25, remaining: 0, expiresAt: '2026-01-01T00:00:00.000Z' } }, Response.json({}, { status: 503 })]) {
    queue(refused(), usage)
    await assert.rejects(call(['messages', '--live']), /credit_required\. This needs credit\. Jobs cost/)
  }
  // Any other failure is reported as it is, with no second request.
  const before = requests.length
  queue(Response.json({ code: 'not_found' }, { status: 404 }))
  await assert.rejects(call(['messages', '--live']), /HTTP 404 not_found/)
  assert.equal(requests.length, before + 1)
})
