import { BOARD_SLUG, readPublic } from './feeds.ts'
import type { Job, Liveness } from './types.ts'

// Checks whether a saved posting is still open on the employer's own system. Only public
// endpoints are read: the posting's link, a board name and a posting ID leave the computer,
// never the profile, résumé, notes or tracker. A failure is never reported as a closed job.

type Request = typeof fetch
type State = Liveness['state']

const NAMES = {
  greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', smartrecruiters: 'SmartRecruiters', workday: 'Workday', page: 'the job page',
}
const POSTING_ID = /^[A-Za-z0-9-]{1,100}$/
// A Workday posting path: readable words, dashes, underscores and dots, as Workday writes them.
const WORKDAY_PART = /^[\p{L}\p{N}._-]{1,200}$/u
// Job boards whose terms forbid automated reading. Save the employer's own link instead.
const NOT_CHECKED = /(^|\.)(linkedin\.com|indeed\.com|glassdoor\.[a-z.]+|ziprecruiter\.com)$/

/** Where a link points: the employer's system, its board name and the posting's ID there. */
export interface Located {
  system: keyof typeof NAMES
  board?: string
  postingId?: string
  /** The API host to ask. Lever keeps EU boards on their own host. */
  api?: string
  /** Workday's site and posting path, as {site}/job/{path}. */
  path?: string
}

interface Posting {
  id: string
  title: string
  url: string
  postedAt?: string
}

function slug(value: string | null | undefined) {
  return value && BOARD_SLUG.test(value) ? value : undefined
}

function id(value: string | null | undefined) {
  return value && POSTING_ID.test(value) ? value : undefined
}

function segments(pathname: string) {
  try {
    return pathname.split('/').filter(Boolean).map(part => decodeURIComponent(part))
  } catch {
    return []
  }
}

export function locate(raw: string): Located {
  const url = URL.parse(raw)
  if (!url || url.protocol !== 'https:' || url.username || url.password) return {system: 'page'}
  const host = url.hostname.toLowerCase()
  const parts = segments(url.pathname)
  if (/^(boards|job-boards)(\.eu)?\.greenhouse\.io$/.test(host)) {
    // Embedded application pages name the board and posting in the query.
    const board = parts[0] === 'embed' ? slug(url.searchParams.get('for')) : slug(parts[0])
    const posting = parts[0] === 'embed' ? id(url.searchParams.get('token')) : parts[1] === 'jobs' ? id(parts[2]) : undefined
    if (board && posting) return {system: 'greenhouse', board, postingId: posting}
  }
  if (/^jobs(\.eu)?\.lever\.co$/.test(host) && slug(parts[0]) && id(parts[1])) {
    return {system: 'lever', board: parts[0], postingId: parts[1], api: host.includes('.eu.') ? 'api.eu.lever.co' : 'api.lever.co'}
  }
  if (host === 'jobs.ashbyhq.com' && slug(parts[0]) && id(parts[1])) {
    return {system: 'ashby', board: parts[0], postingId: parts[1]}
  }
  // jobs.smartrecruiters.com/{company}/{numeric id}-{title words}
  const smart = parts[1]?.match(/^(\d{6,20})(-|$)/)
  if (host === 'jobs.smartrecruiters.com' && slug(parts[0]) && smart) {
    return {system: 'smartrecruiters', board: parts[0], postingId: smart[1]}
  }
  // {tenant}.wd{n}.myworkdayjobs.com/[locale/]{site}/job/{location}/{title}_{requisition}
  const tenant = host.match(/^([a-z0-9-]{1,63})\.wd\d{1,3}\.myworkdayjobs\.com$/)?.[1]
  const rest = /^[a-z]{2}-[A-Z]{2}$/.test(parts[0] ?? '') ? parts.slice(1) : parts
  const job = rest.indexOf('job')
  if (tenant && job === 1 && slug(rest[0]) && rest.length > 2 && rest.slice(2).every(part => WORKDAY_PART.test(part))) {
    return {system: 'workday', board: tenant, api: host, path: rest[0] + '/job/' + rest.slice(2).map(encodeURIComponent).join('/')}
  }
  return {system: 'page'}
}

// A posting date as an ISO string, from an ISO string or epoch milliseconds.
function when(value: unknown) {
  const date = typeof value === 'number' || typeof value === 'string' ? new Date(value) : undefined
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined
}

const text = (value: unknown) => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const entries = (value: unknown) => Array.isArray(value) ? value.filter(isObject) : []
const listing = (value: unknown) => entries(isObject(value) ? value.jobs : undefined)
const ok = (status: number) => status >= 200 && status <= 299

// Whole boards: one read answers every saved job on that board, and shows reposts.
const boards = {
  greenhouse: {
    endpoint: (place: Located) => `https://boards-api.greenhouse.io/v1/boards/${place.board}/jobs`,
    postings: (body: unknown): Posting[] => listing(body).map(row =>
      ({id: text(row.id), title: text(row.title), url: text(row.absolute_url), postedAt: when(row.first_published)})),
  },
  lever: {
    endpoint: (place: Located) => `https://${place.api}/v0/postings/${place.board}?mode=json`,
    postings: (body: unknown): Posting[] => entries(body).map(row =>
      ({id: text(row.id), title: text(row.text), url: text(row.hostedUrl), postedAt: when(row.createdAt)})),
  },
  ashby: {
    endpoint: (place: Located) => `https://api.ashbyhq.com/posting-api/job-board/${place.board}`,
    postings: (body: unknown): Posting[] => listing(body).map(row =>
      ({id: text(row.id), title: text(row.title), url: text(row.jobUrl), postedAt: when(row.publishedAt)})),
  },
}

type BoardSystem = keyof typeof boards
type Board = {found: true, postings: Posting[]} | {found: false}

const isBoard = (place: Located): place is Located & {system: BoardSystem} => Object.hasOwn(boards, place.system)

async function readBoard(place: Located & {system: BoardSystem}, request: Request): Promise<Board> {
  const page = await readPublic(boards[place.system].endpoint(place), request)
  if (page.status === 404) return {found: false}
  if (!ok(page.status)) throw new Error('HTTP ' + page.status)
  const body = JSON.parse(page.body) as unknown
  if (!Array.isArray(body) && !Array.isArray(isObject(body) ? body.jobs : undefined)) throw new Error('unexpected response')
  return {found: true, postings: boards[place.system].postings(body).filter(posting => posting.id)}
}

const titleKey = (value: string) => value.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export function age(postedAt: string | undefined, now: Date) {
  if (!postedAt) return ''
  const days = Math.floor((now.getTime() - new Date(postedAt).getTime()) / 86_400_000)
  return days <= 0 ? 'posted today' : days === 1 ? 'posted 1 day ago' : `posted ${days} days ago`
}

function result(state: State, reason: string, now: Date, extra: Partial<Liveness> = {}): Liveness {
  return {state, reason, checkedAt: now.toISOString(), ...Object.fromEntries(Object.entries(extra).filter(([, value]) => value))}
}

const live = (where: string, postedAt: string | undefined, now: Date, extra: Partial<Liveness>) =>
  result('live', `Listed on ${where}${postedAt ? ', ' + age(postedAt, now) : ''}.`, now, {postedAt, ...extra})

// Decides one job against the board it belongs to.
export function judge(job: Pick<Job, 'title'>, place: Located, board: Board, now: Date): Liveness {
  const name = NAMES[place.system]
  const system = place.system
  if (!board.found) return result('unknown', `No ${name} board named ${place.board} was found, so this could not be checked.`, now, {system})
  const exact = board.postings.find(posting => posting.id === place.postingId)
  if (exact) return live(`the ${name} board`, exact.postedAt, now, {system, postingId: exact.id})
  const title = titleKey(job.title)
  const again = board.postings.filter(posting => title && titleKey(posting.title) === title)
    .sort((a, b) => (b.postedAt ?? '').localeCompare(a.postedAt ?? ''))[0]
  if (again) {
    return result('reposted', `This link is no longer listed, but the ${name} board has an open posting with the same title` +
      (again.postedAt ? `, ${age(again.postedAt, now)}` : '') + '. It may be a repost or the same role in another location.', now, {system, postedAt: again.postedAt, postingId: again.id, url: again.url})
  }
  return result('gone', `The ${name} board loaded and no longer lists this job.`, now, {system})
}

async function smartRecruiters(place: Located, request: Request, now: Date): Promise<Liveness> {
  const system = place.system
  const page = await readPublic(`https://api.smartrecruiters.com/v1/companies/${place.board}/postings/${place.postingId}`, request)
  if (page.status === 404) return result('gone', 'SmartRecruiters no longer has this posting.', now, {system})
  if (!ok(page.status)) throw new Error('HTTP ' + page.status)
  const posting = JSON.parse(page.body) as unknown
  if (!isObject(posting)) throw new Error('unexpected response')
  if (posting.active === false) return result('gone', 'SmartRecruiters marks this posting as closed.', now, {system, postingId: place.postingId})
  return live('SmartRecruiters', when(posting.releasedDate), now, {system, postingId: place.postingId})
}

// The same JSON a Workday careers page loads for itself. Not a documented API, so anything
// unexpected is reported as unknown.
async function workday(place: Located, request: Request, now: Date): Promise<Liveness> {
  const system = place.system
  const page = await readPublic(`https://${place.api}/wday/cxs/${place.board}/${place.path}`, request)
  if (page.status === 404) return result('gone', 'Workday no longer has this posting.', now, {system})
  if (!ok(page.status)) throw new Error('HTTP ' + page.status)
  const body = JSON.parse(page.body) as unknown
  const info = isObject(body) && isObject(body.jobPostingInfo) ? body.jobPostingInfo : undefined
  if (!info) throw new Error('unexpected response')
  const postingId = text(info.jobReqId) || undefined
  if (info.canApply === false || info.posted === false) return result('gone', 'Workday shows this posting but no longer takes applications.', now, {system, postingId})
  return live('Workday', when(info.startDate), now, {system, postingId})
}

// Phrases employers' pages use for a closed posting. Kept specific so an open page is not misread.
const CLOSED = [
  'no longer accepting applications', 'job is no longer available', 'position is no longer available',
  'this job has expired', 'this posting has expired', 'job posting has expired', 'position has been filled',
  'this job is closed', 'this position is closed', 'job you are looking for is no longer',
]

function jobPostings(html: string) {
  const found: Record<string, unknown>[] = []
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit)
    if (!isObject(value)) return
    const type = value['@type']
    if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'))) found.push(value)
    visit(value['@graph'])
  }
  for (const [, body] of html.matchAll(/<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(body)) } catch { /* Ignore malformed structured data. */ }
  }
  return found
}

// Any other employer page: its HTTP status, then the schema.org JobPosting most career sites
// publish for search engines, then a closed-posting notice in the page text.
async function anyPage(url: string, request: Request, now: Date): Promise<Liveness> {
  const system = 'page'
  const page = await readPublic(url, request, {accept: 'text/html', redirect: 'follow', maxBytes: 2 * 1024 * 1024})
  if (page.status === 404 || page.status === 410) return result('gone', `The job page no longer exists (HTTP ${page.status}).`, now, {system})
  if (!ok(page.status)) throw new Error('HTTP ' + page.status)
  const [posting] = jobPostings(page.body)
  if (posting) {
    const until = when(posting.validThrough)
    if (until && until < now.toISOString()) {
      return result('gone', `The page says applications closed on ${until.slice(0, 10)}.`, now, {system, postedAt: when(posting.datePosted)})
    }
    return live('the employer\'s job page', when(posting.datePosted), now, {system})
  }
  const words = page.body.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').toLowerCase()
  const notice = CLOSED.find(phrase => words.includes(phrase))
  if (notice) return result('gone', `The page says "${notice}".`, now, {system})
  return result('unknown', 'The page loaded but does not say whether the job is open.', now, {system})
}

function failure(name: string, error: unknown, now: Date, system: string): Liveness {
  const cause = error instanceof Error && /^HTTP \d{3}$/.test(error.message) ? error.message : ''
  // Many career sites sit behind bot protection that refuses scripts. That is not a closed job.
  if (cause === 'HTTP 403' || cause === 'HTTP 429') {
    return result('unknown', `${name.charAt(0).toUpperCase() + name.slice(1)} refused an automated check (${cause}). Open the link to check it yourself.`, now, {system})
  }
  return result('unknown', `Could not read ${name}${cause && ' (' + cause + ')'}. Nothing changed; try again later.`, now, {system})
}

interface Task {
  host: string
  run: () => Promise<void>
}

// At most `width` requests at once, and one at a time per host, so no publisher sees a burst.
async function inTurn(tasks: Task[], width = 4) {
  const byHost = new Map<string, Task[]>()
  for (const task of tasks) byHost.set(task.host, [...byHost.get(task.host) ?? [], task])
  const queues = [...byHost.values()]
  let next = 0
  const worker = async () => {
    while (next < queues.length) {
      for (const task of queues[next++]) await task.run()
    }
  }
  await Promise.all(Array.from({length: Math.min(width, queues.length)}, worker))
}

/** Checks each job and returns a result per job ID. Reads each board once, however many jobs it holds. */
export async function verifyJobs(jobs: Job[], request: Request = fetch, now = new Date()): Promise<Map<string, Liveness>> {
  const results = new Map<string, Liveness>()
  const tasks: Task[] = []
  const byBoard = new Map<string, {place: Located & {system: BoardSystem}, jobs: Job[]}>()
  for (const job of jobs) {
    const place = locate(job.url)
    const url = URL.parse(job.url)
    if (job.source === 'demo') {
      results.set(job.id, result('unknown', 'Demo jobs are fictional and are never checked online.', now))
    } else if (!url || url.protocol !== 'https:' || url.username || url.password) {
      results.set(job.id, result('unknown', 'Only public HTTPS links are checked.', now))
    } else if (NOT_CHECKED.test(url.hostname.toLowerCase())) {
      results.set(job.id, result('unknown', 'Job boards such as LinkedIn and Indeed are not checked. Save the employer\'s own link to check it.', now))
    } else if (isBoard(place)) {
      const key = [place.system, place.api, place.board].join(':')
      const group = byBoard.get(key) ?? {place, jobs: []}
      group.jobs.push(job)
      byBoard.set(key, group)
    } else {
      const check = place.system === 'smartrecruiters' ? () => smartRecruiters(place, request, now)
        : place.system === 'workday' ? () => workday(place, request, now) : () => anyPage(url.href, request, now)
      tasks.push({host: place.system === 'smartrecruiters' ? 'api.smartrecruiters.com' : url.host, run: async () => {
        results.set(job.id, await check().catch(error => failure(NAMES[place.system], error, now, place.system)))
      }})
    }
  }
  for (const {place, jobs: group} of byBoard.values()) {
    tasks.push({host: new URL(boards[place.system].endpoint(place)).host, run: async () => {
      let board: Board | undefined
      let error: unknown
      try { board = await readBoard(place, request) } catch (cause) { error = cause }
      for (const job of group) {
        results.set(job.id, board ? judge(job, locate(job.url), board, now) : failure(NAMES[place.system], error, now, place.system))
      }
    }})
  }
  await inTurn(tasks)
  return results
}
