import { mergeLocations, roleKey, type JobInput } from './jobs.ts'
import { accountFor, client, record, type Body, type Environment, type Request } from './cloud-transport.ts'

// Tsenta's jobs database: active listings classified across many employers, searched with the
// organization's API key (GET /catalog/jobs). Every signed-in account gets 100 free searches of up to 50 jobs each.
// After that each returned job counts once against the credit or a quota from Tsenta, and --details counts one more per job.
const MAX_PAGES = 5

const list = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
const str = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const words = (value: unknown) => str(value).toLowerCase().replace(/_/g, ' ')

function annual(job: Body, field: 'salaryMin' | 'salaryMax') {
  const value = job[field]
  return typeof value === 'number' && Number.isFinite(value) && value > 0 &&
    /year|annual/i.test(str(job.salaryPeriod)) && (!job.salaryCurrency || job.salaryCurrency === 'USD')
    ? value : undefined
}

// Search results carry structured fields only, so the stored text is built from them. A detail
// read adds the employer's description and the extracted requirements.
function describe(job: Body, detail?: Body) {
  const facts = [
    words(job.roleFamily), words(job.seniorityLevel || job.jobType), words(job.employmentType),
    words(job.workplaceType), job.sponsorship && job.sponsorship !== 'UNKNOWN' ? 'visa: ' + words(job.sponsorship) : '',
    job.clearanceRequired === true ? 'requires a security clearance' : '', job.citizenOnly === true ? 'US citizens only' : '',
  ].filter(Boolean).join(' · ')
  if (!detail) return facts
  const section = (title: string, items: string[]) => items.length ? `${title}: ${items.join('; ')}` : ''
  return [
    facts, str(detail.jobSummary), section('Responsibilities', list(detail.coreResponsibilities)),
    section('Must have', list(detail.qualificationsMustHave)), section('Preferred', list(detail.qualificationsPreferred)),
    section('Skills', list(detail.skillTags)), str(detail.description),
  ].filter(Boolean).join('\n')
}

export function catalogJob(job: Body, detail?: Body, env?: Environment): JobInput {
  const remote = job.workplaceType === 'REMOTE' ? true : job.workplaceType ? false : undefined
  return {
    title: str(job.title), company: str(job.companyName), url: str(job.url), source: 'tsenta',
    location: list(job.locations).join('; ') || [list(job.cities)[0], list(job.states)[0], list(job.countries)[0]].filter(Boolean).join(', '),
    remote, salaryMin: annual(job, 'salaryMin'), salaryMax: annual(job, 'salaryMax'), description: describe(job, detail),
    ...(env && str(job.listingId) ? { listingId: str(job.listingId), canApply: job.canApply === true, listingEnvironment: env } : {}),
  }
}

// Prefer the key the person chose; otherwise live when this workspace holds a live key, then sandbox.
export function catalogEnvironment(home: string, choice?: Environment): Environment {
  if (choice) return choice
  const managed = process.env.TSENTA_PARTNER_KEY?.trim()
  if (managed) return managed.startsWith('sk_live_') ? 'live' : 'sandbox'
  if (accountFor(home, 'live').key) return 'live'
  if (accountFor(home, 'sandbox').key) return 'sandbox'
  throw Object.assign(new Error(LOGIN_PROMPT + ' To search one company\'s board without an account, use --source greenhouse, lever or ashby with --board NAME.'), {code: 'login_required'})
}

export const LOGIN_PROMPT = 'Run openjobs login to search the Tsenta jobs database: 100 free searches.'
export const FREE_JOBS_PER_SEARCH = 50

// The jobs database usage worth showing after a search. Free searches are counted per search, jobs after that.
export async function catalogUsage(api: Request) {
  try {
    const usage = await api('/partner/catalog/usage')
    const pick = ['plan', 'freeAllowance', 'freeRemaining', 'freeJobsPerSearch', 'remaining', 'paidJobs', 'chargedCents', 'pricePer1000JobsCents']
    return Object.fromEntries(pick.filter(key => typeof usage[key] === 'number' || typeof usage[key] === 'string').map(key => [key, usage[key]]))
  } catch {
    return undefined
  }
}

// Why a search ended early: out of credit or quota (402), or rate limited (429), after some jobs were already charged.
export type SearchStop = { code: string, status: number, after: number, retryAfterSeconds?: number, detailsSkipped?: boolean }

function refusal(error: unknown): { code: string, status: number, retryAfterSeconds?: number } | undefined {
  const failure = (error as { cloudFailure?: { code?: unknown, status?: unknown, retryAfterSeconds?: unknown } })?.cloudFailure
  if (!failure || (failure.status !== 402 && failure.status !== 429)) return undefined
  return { code: String(failure.code), status: failure.status,
    ...(typeof failure.retryAfterSeconds === 'number' && { retryAfterSeconds: failure.retryAfterSeconds }) }
}

// Tsenta answers 429 rate_limited before a request reaches the jobs database, and 503 catalog_query_timeout before it
// counts any job or free search, so asking again never charges twice. 429 jobs_quota_exceeded is a quota, not a pace,
// and any other failure, a dropped connection included, may have been counted: those are never tried again.
// Usage reads are never counted, so any 503 there is tried again too.
const TRIES = 3
const MAX_WAIT_MS = 20_000

type Failure = { code?: unknown, status?: unknown, retryAfterSeconds?: unknown }

function retryable(failure: Failure, path: string) {
  if (failure.status === 429) return failure.code !== 'jobs_quota_exceeded'
  return failure.status === 503 && (failure.code === 'catalog_query_timeout' || path.startsWith('/partner/catalog/usage'))
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// The jobs database client, trying a rate limited or timed out read again: after Retry-After when Tsenta sends one,
// otherwise after about 1s and then 2s with jitter. At most 3 tries and 20s of waiting, then a clear error.
export function retrying(api: Request, { sleep = pause, random = Math.random } = {}): Request {
  return async (path, options) => {
    let waited = 0
    for (let attempt = 1; ; attempt++) {
      try {
        return await api(path, options)
      } catch (error) {
        const failure = (error as { cloudFailure?: Failure })?.cloudFailure
        if (!failure || (options?.method ?? 'GET') !== 'GET' || !retryable(failure, path)) throw error
        const after = typeof failure.retryAfterSeconds === 'number' ? failure.retryAfterSeconds * 1000 : undefined
        const delay = after ?? Math.round(1000 * 2 ** (attempt - 1) * (0.5 + random()))
        if (attempt >= TRIES || waited + delay > MAX_WAIT_MS) throw stillRefused(error as Error, failure, attempt)
        await sleep(delay)
        waited += delay
      }
    }
  }
}

function stillRefused(error: Error, failure: Failure, tries: number) {
  const wait = typeof failure.retryAfterSeconds === 'number' ? `Wait ${failure.retryAfterSeconds}s` : 'Wait a minute'
  const message = failure.status === 429
    ? `Tsenta HTTP 429 ${failure.code}: Tsenta's rate limit still refused this after ${tries} ${tries === 1 ? 'try' : 'tries'}. ${wait}, then search again. Refused requests are not charged. --details makes one request per job, so a smaller --limit makes fewer.`
    : `Tsenta HTTP 503 ${failure.code}: the jobs database was busy for ${tries} ${tries === 1 ? 'try' : 'tries'}. Search again shortly, or narrow it with --country, --days or --seniority. Nothing was charged for it.`
  return Object.assign(new Error(message), { cloudFailure: { ...failure, tries } })
}

// The jobs database matches title words, so "full-stack" finds only titles written with the hyphen and "full stack"
// finds both. A hyphen inside a word becomes a space; a leading "-", which excludes a word, stays.
export function catalogQuery(query: string) {
  return query.trim().replace(/(?<=[\p{L}\p{N}])[-\u2010\u2011](?=[\p{L}\p{N}])/gu, ' ').replace(/\s+/g, ' ')
}

// Filters the jobs database applies before it returns anything, so a search spends nothing on jobs outside them.
export type CatalogFilters = { country?: string, state?: string, city?: string, workplaceType?: string, seniority?: string, sponsorship?: string, postedWithinDays?: string, excludeClearance?: string, excludeCitizenOnly?: string }

export async function searchCatalog(query: string, limit: number, options: { env: Environment, home: string, details?: boolean, canApply?: boolean, api?: Request, singlePage?: boolean, filters?: CatalogFilters }) {
  const q = catalogQuery(query)
  if (q.length < 2 || q.length > 120) throw new Error('Give a job title to search for, 2 to 120 characters.')
  const api = options.api ?? retrying(client(options.env, accountFor(options.home, options.env)))
  // Jobs already returned were charged, so a refusal after the first page keeps them and stops.
  const jobs: JobInput[] & { stopped?: SearchStop, merged?: number } = []
  // The same role in another city joins the first posting's locations, and its description is never read.
  const roles = new Map<string, JobInput>()
  let details = options.details
  let cursor: string | null = null
  // A free search is one request, so a free search never follows the cursor to a second page.
  for (let page = 0; page < (options.singlePage ? 1 : MAX_PAGES) && jobs.length < limit; page++) {
    const params = new URLSearchParams({ q, limit: String(Math.min(100, limit - jobs.length)) })
    if (options.canApply) params.set('canApply', 'true')
    for (const [key, value] of Object.entries(options.filters ?? {})) if (value) params.set(key, value)
    if (cursor) params.set('cursor', cursor)
    let response
    try {
      response = await api('/partner/catalog/jobs?' + params)
    } catch (error) {
      const stop = refusal(error)
      if (!stop || !jobs.length) throw error
      jobs.stopped = { ...stop, after: jobs.length }
      break
    }
    const rows = Array.isArray(response.jobs) ? response.jobs.filter(record) : []
    for (const row of rows) {
      const job = catalogJob(row, undefined, options.env)
      if (!job.title || !URL.canParse(job.url) || new URL(job.url).protocol !== 'https:') continue
      const key = roleKey(job)
      const first = key ? roles.get(key) : undefined
      if (first) {
        first.location = mergeLocations(first.location, job.location)
        jobs.merged = (jobs.merged ?? 0) + 1
        continue
      }
      if (jobs.length >= limit) continue
      const id = str(row.listingId)
      let detail: Body | undefined
      if (details && /^[A-Za-z0-9._:-]{1,128}$/.test(id)) {
        try {
          detail = await api('/partner/catalog/jobs/' + encodeURIComponent(id))
        } catch (error) {
          // Keep the job without its description, and read no more descriptions in this search.
          const stop = refusal(error)
          if (!stop) throw error
          details = false
          jobs.stopped = { ...stop, after: jobs.length, detailsSkipped: true }
        }
      }
      if (detail) job.description = catalogJob(row, detail).description
      if (key) roles.set(key, job)
      jobs.push(job)
    }
    const pagination = record(response.pagination) ? response.pagination : {}
    cursor = typeof pagination.nextCursor === 'string' ? pagination.nextCursor : null
    if (!cursor) break
  }
  return jobs
}
