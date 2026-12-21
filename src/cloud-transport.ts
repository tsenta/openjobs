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
}
export type Request = (path: string, options?: Options) => Promise<Body>

const hints: Record<string, string> = {
  credit_required: 'Check cloud account, trial eligibility and cloud checkout.',
  jobs_quota_exceeded: 'The jobs quota is used up for this period. Use a smaller --limit, check openjobs cloud account, or ask founders@tsenta.com for more.',
  jobs_access_denied: 'Tsenta turned jobs database access off for this organization. Ask founders@tsenta.com, or search one company with --source greenhouse, lever or ashby and --board NAME.',
  out_of_credits: 'Out of credit: the free searches are used, or an application needs more. Use cloud checkout to get a link for the buyer.',
  invalid_email_link: 'Request a fresh link with cloud login.',
  signup_closed: 'Self-signup is unavailable. Contact founders@tsenta.com.',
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
  return async (path, { method, body, headers } = {}) => {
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
      signal: AbortSignal.timeout(60_000),
    }).catch(() => { throw new Error('Tsenta request interrupted. Check status before retrying a write.') })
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
      const advice = retryAfterSeconds !== undefined
        ? `Retry after ${retryAfterSeconds}s.` : pathHints[path]?.[code] ?? hints[code] ?? ''
      throw Object.assign(new Error(`Tsenta HTTP ${response.status} ${code}. ${advice}`.trim()), {
        cloudFailure: { status: response.status, code, retryAfterSeconds, ...(missingFields.length && { missingFields }) },
      })
    }
    return object(result)
  }
}
