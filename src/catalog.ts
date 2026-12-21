import type { JobInput } from './jobs.ts'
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

// Filters the jobs database applies before it returns anything, so a search spends nothing on jobs outside them.
export type CatalogFilters = { country?: string, state?: string, city?: string, workplaceType?: string, seniority?: string, sponsorship?: string, postedWithinDays?: string }

export async function searchCatalog(query: string, limit: number, options: { env: Environment, home: string, details?: boolean, canApply?: boolean, api?: Request, singlePage?: boolean, filters?: CatalogFilters }) {
  const q = query.trim()
  if (q.length < 2 || q.length > 120) throw new Error('Give a job title to search for, 2 to 120 characters.')
  const api = options.api ?? client(options.env, accountFor(options.home, options.env))
  // Jobs already returned were charged, so a refusal after the first page keeps them and stops.
  const jobs: JobInput[] & { stopped?: SearchStop } = []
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
      if (jobs.length >= limit) break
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
      const job = catalogJob(row, detail, options.env)
      if (job.title && URL.canParse(job.url) && new URL(job.url).protocol === 'https:') jobs.push(job)
    }
    const pagination = record(response.pagination) ? response.pagination : {}
    cursor = typeof pagination.nextCursor === 'string' ? pagination.nextCursor : null
    if (!cursor) break
  }
  return jobs
}
