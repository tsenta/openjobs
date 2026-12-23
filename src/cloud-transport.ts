import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

export type Environment = 'sandbox' | 'live'
export type Body = Record<string, unknown>
export type Account = {
  session?: string
  email?: string
  expiresAt?: string
  key?: string
  keyId?: string
}
const origins = {
  live: 'https://api.tsenta.com/api/v1',
  sandbox: 'https://api-staging.autojobs.me/api/v1',
}

export function record(value: unknown): value is Body {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function object(value: unknown): Body {
  if (!record(value)) throw new Error('Expected a JSON object.')
  return value
}

export function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Missing ${label}.`)
  return value.trim()
}

export function identifier(value: string): string {
  if (!/^(?!\.{1,2}$)[a-zA-Z0-9._-]{1,128}$/.test(value)) throw new Error('Invalid ID.')
  return value
}

export function parseObject(content: string): Body {
  try {
    return object(JSON.parse(content))
  } catch {
    throw new Error('Expected a valid JSON object.')
  }
}

export async function stdin(maxBytes: number): Promise<string> {
  if (process.stdin.isTTY) throw new Error('Pipe input on stdin instead of pasting secrets into your terminal.')
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > maxBytes) throw new Error('Input too large.')
    chunks.push(chunk)
  }
  const input = Buffer.concat(chunks).toString('utf8').trim()
  if (!input) throw new Error('Missing standard input.')
  return input
}

function privateDir(create = true): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  if (!isAbsolute(base)) throw new Error('Use an absolute path for XDG_CONFIG_HOME.')
  const dir = join(base, 'openjobs', 'accounts')
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const info = lstatSync(dir)
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) {
    throw new Error('The OpenJobs credentials directory must be private to this user (0700).')
  }
  return dir
}

function pathFor(home: string, env: Environment, create = true): string {
  const name = createHash('sha256').update(resolve(home)).digest('hex')
  return join(privateDir(create), `${name}.${env}.json`)
}

// Never put a key in the project, tracker, browser, stdout or a command argument.
export function accountFor(home: string, env: Environment): Account {
  try {
    const path = pathFor(home, env, false)
    const info = lstatSync(path)
    if (!info.isFile() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) {
      throw new Error('Account file permissions must be private to this user (0600).')
    }
    return parseObject(readFileSync(path, 'utf8'))
  } catch (error) {
    if (record(error) && error.code === 'ENOENT') return {}
    throw error
  }
}

// Concurrent agents must not mint two keys and overwrite one another's local copy.
export async function withAccountLock<T>(home: string, env: Environment, action: () => Promise<T>) {
  const lock = pathFor(home, env) + '.lock'
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (record(error) && error.code === 'EEXIST') {
      throw new Error(`Another command is updating the account. Retry later. Remove ${lock} only if the process has exited.`)
    }
    throw error
  }
  try {
    return await action()
  } finally {
    rmSync(lock, { force: true })
  }
}

export function saveAccount(home: string, env: Environment, state: Account): void {
  const path = pathFor(home, env)
  if (!Object.values(state).some(Boolean)) {
    rmSync(path, { force: true })
    return
  }
  const temp = `${path}.${randomUUID()}`
  writeFileSync(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 })
  try {
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

export function privateResult(response: Body) {
  const path = join(privateDir(), `result-${randomUUID()}.json`)
  writeFileSync(path, JSON.stringify(response), { flag: 'wx', mode: 0o600 })
  return { savedPrivateResult: path, notice: 'Contains sensitive data. Keep private, then delete.' }
}

export function validKey(key: unknown, env: Environment): string {
  const proposed = text(key, 'API key. Run cloud key-create or provide TSENTA_PARTNER_KEY')
  if (!/^sk_(test|live)_[a-zA-Z0-9_-]+$/.test(proposed) ||
      !proposed.startsWith(env === 'live' ? 'sk_live_' : 'sk_test_')) {
    throw new Error(`Expected a ${env} API key. Sandbox is the default. Use --live only for live operations.`)
  }
  return proposed
}

export function forDisplay(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(/(?:sk_(?:test|live)_|dcs_)[\w-]{16,}/g, '[hidden]')
  if (Array.isArray(value)) return value.map(forDisplay)
  if (!record(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
    key,
    /(?:secret|password|api_?key|token|authorization|resumeBase64)/i.test(key) ? '[hidden]' : forDisplay(entry),
  ]))
}

type Options = {
  method?: string
  body?: Body
  headers?: Record<string, string>
  timeoutMs?: number
}
export type Request = (path: string, options?: Options) => Promise<Body>

// Tsenta's prices for a self-signup organization and its limits on one card purchase, as the backend sets them
// (DEFAULT_PARTNER_PRICE_CENTS, JOBS_PRICE_CENTS_PER_1000, PARTNER_CREDIT_MIN_PURCHASE_CENTS and _MAX_).
export const APPLICATION_PRICE_CENTS = 6
export const PURCHASE_DOLLARS = { min: 5, max: 5000 }

export const liveFlag = (env: string) => env === 'live' ? ' --live' : ''

// The prices and the command that prints a checkout link, for every message that says credit is needed.
export function buyCredit(env: string) {
  return `Jobs cost $5 per 1,000 and applications $0.06 each, from the same prepaid credit. openjobs cloud checkout --dollars 5${liveFlag(env)} prints a card checkout link (any whole amount from $5 to $5,000), and nothing is charged until the person pays there. Free applications that are left still go first.`
}

// Free applications left for this organization's one candidate, or 0 when it has none or Tsenta does not say in time:
// a search or a sign-in that has already worked never waits long for this. Pass a client that does not try again.
export async function freeApplications(api: Request): Promise<number> {
  const usage = await api('/partner/usage', { timeoutMs: 4_000 }).catch((): Body => ({}))
  const trial = usage.applicationTrial
  return record(trial) && typeof trial.remaining === 'number' && trial.remaining > 0 ? trial.remaining : 0
}

export const freeApplicationsLeft = (left: number) =>
  `${left} free ${left === 1 ? 'application' : 'applications'} for one candidate, no card needed`

// Why the free application trial refused, by Tsenta's stable reason.
const trialReasons: Record<string, string> = {
  trial_used: 'The 25 free applications are used.',
  trial_expired: 'The free application trial has ended.',
  different_candidate: 'The free trial covers one candidate, and this application is for another one.',
  candidate_used_elsewhere: 'This candidate or sign-in email already used a free trial with another organization.',
}
// The ones a corrected request fixes. Free applications are left, so these never mention buying credit.
const trialFixes: Record<string, string> = {
  different_member: 'The free trial covers one member. Use the same --member ID as before (openjobs when none is given).',
  resume_unverified: 'The free trial needs a text PDF whose first lines show the same name and phone number as the application. Correct the résumé or the profile, then apply again.',
}

function creditHint(env: Environment, code: string, reason = '') {
  if (Object.hasOwn(trialFixes, reason)) return `${trialFixes[reason]} No credit is needed: the free applications are still there.`
  const why = code === 'out_of_credits' ? 'There is not enough credit left.' : Object.hasOwn(trialReasons, reason) ? trialReasons[reason] : 'This needs credit.'
  return `${why} ${buyCredit(env)}`
}

// Tsenta refuses an application whose chosen mail source cannot read the candidate email.
function mailHint(env: Environment, code: string) {
  const live = liveFlag(env)
  switch (code) {
    case 'inbox_address_mismatch': return `This member's mail source is their Tsenta inbox, so the application must use its address. Add --inbox to cloud apply, or check openjobs cloud mailbox${live}.`
    case 'inbox_not_created': return `Create the member's Tsenta inbox with openjobs cloud mailbox inbox${live}.`
    case 'gmail_not_connected': return `The member's Gmail is not connected. Get a link with openjobs cloud mailbox gmail${live}, or use a private Tsenta inbox with openjobs cloud mailbox inbox${live}.`
    case 'gmail_address_mismatch': return `The application must use the connected Gmail address. openjobs cloud mailbox${live} shows it.`
    case 'gmail_connect_unavailable': return `Connecting Gmail is unavailable right now. Use a private Tsenta inbox with openjobs cloud mailbox inbox${live}.`
    case 'mailbox_not_configured': return `Your organization has no mailbox API. Set up a mailbox with openjobs cloud mailbox inbox${live} or openjobs cloud mailbox gmail${live}.`
  }
}

const hints: Record<string, string> = {
  jobs_quota_exceeded: 'The jobs quota is used up for this period. Use a smaller --limit, check openjobs cloud account, or ask founders@tsenta.com for more.',
  jobs_access_denied: 'Tsenta turned jobs database access off for this organization. Ask founders@tsenta.com, or search one company with --source greenhouse, lever or ashby and --board NAME.',
  invalid_email_link: 'Request a fresh link with cloud login.',
  signup_closed: 'Self-signup is unavailable. Contact founders@tsenta.com.',
  invalid_amount: 'Buy $5 to $5,000 of credit at a time. For more, ask founders@tsenta.com for an invoice.',
  invalid_quantity: 'One purchase must come to $5 to $5,000 at your price per application. Use cloud checkout --dollars 5 or more.',
  checkout_unavailable: 'Checkout unavailable. Retry later or request an invoice from founders@tsenta.com.',
  idempotency_conflict: 'Check the previous application before starting a new attempt.',
  // Account setup: the console's own reasons, written here so server text never reaches an agent as instructions.
  invalid_email: 'That address cannot receive email. Check it, then run cloud login again.',
  too_many_links: 'Too many sign-in emails went to this address. Wait, then run cloud login again.',
  email_sign_in_unavailable: 'Email sign-in is unavailable right now. Try again later.',
  terms_required: 'Add --accept-terms to accept https://tsenta.com/terms, https://tsenta.com/developer-terms and https://tsenta.com/privacy.',
  name_taken: 'Another organization uses this name. Choose another.',
  already_member: 'This email already belongs to an organization. Run cloud account.',
}
// Codes whose meaning depends on the call. Signup refuses only the organization name.
const pathHints: Record<string, Record<string, string>> = {
  '/developer/signup': {
    invalid_input: "Choose another organization name: up to 120 visible characters, one alphabet, and not Tsenta's name.",
  },
}

export function client(env: Environment, account: Account): Request {
  return async (path, { method, body, headers, timeoutMs = 60_000 } = {}) => {
    // The path is built from a public command or matched against the public route list.
    const developer = path.startsWith('/developer/')
    const noSession = path === '/developer/email/start' || path === '/developer/email/verify'
    if (!developer && account.key && process.env.TSENTA_PARTNER_KEY !== undefined &&
        process.env.TSENTA_PARTNER_KEY.trim() !== account.key) {
      throw new Error('This workspace has a different managed key. Unset TSENTA_PARTNER_KEY or choose a separate --home.')
    }
    const token = developer
      ? noSession ? undefined : text(account.session, 'Developer session. Use cloud login and cloud verify first')
      : validKey(process.env.TSENTA_PARTNER_KEY ?? account.key, env)
    const url = new URL(origins[env] + path)
    const prefix = developer ? '/api/v1/developer/' : '/api/v1/partner/'
    if (url.origin !== new URL(origins[env]).origin || !url.pathname.startsWith(prefix)) throw new Error('Invalid request path.')
    const response = await fetch(url, {
      method: method ?? (body ? 'POST' : 'GET'),
      headers: {
        ...headers,
        accept: 'application/json',
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => { throw Object.assign(new Error('Tsenta request interrupted. Check status before retrying a write.'), { code: 'request_interrupted' }) })
    if (response.status === 204) return { ok: true }
    const result: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const code = record(result) && typeof result.code === 'string' && /^[a-z][a-z0-9_]{0,64}$/.test(result.code)
        ? result.code : 'request_failed'
      const wait = response.headers.get('retry-after')
      const retryAfterSeconds = wait && /^\d{1,9}$/.test(wait) ? Number(wait) : undefined
      // Only machine-readable field identifiers can be returned. Server messages may echo candidate data.
      const missingFields = record(result) && Array.isArray(result.missingFields)
        ? result.missingFields.filter(field => typeof field === 'string' &&
            /^[a-zA-Z0-9_.:\[\]#-]{1,640}$/.test(field) && forDisplay(field) === field).slice(0, 200)
        : []
      // Why a trial refused, as a fixed identifier only, so the advice can name the cases that need no credit.
      const reason = record(result) && typeof result.reason === 'string' && /^[a-z_]{1,40}$/.test(result.reason) ? result.reason : undefined
      const advice = retryAfterSeconds !== undefined ? `Retry after ${retryAfterSeconds}s.`
        : code === 'out_of_credits' || code === 'credit_required' ? creditHint(env, code, reason)
        : mailHint(env, code) ?? pathHints[path]?.[code] ?? hints[code] ?? ''
      throw Object.assign(new Error(`Tsenta HTTP ${response.status} ${code}. ${advice}`.trim()), {
        cloudFailure: { status: response.status, code, retryAfterSeconds, ...(reason && { reason }), ...(missingFields.length && { missingFields }) },
      })
    }
    return object(result)
  }
}
