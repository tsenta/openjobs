import { createHash } from 'node:crypto'
import { STATUSES, type Job, type Posting, type Profile, type State } from './types.ts'

export interface JobInput {
  url: string
  title?: string
  company?: string
  description?: string
  source?: string
  location?: string
  remote?: boolean
  salaryMin?: number
  salaryMax?: number
  listingId?: string
  canApply?: boolean
  listingEnvironment?: 'sandbox' | 'live'
  postings?: Posting[]
}

export function webAddress(raw: string): URL {
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('Enter a complete HTTPS job URL.') }
  if (url.protocol !== 'https:' || url.username || url.password || raw.length > 4_096) {
    throw new Error('Use an HTTPS job URL without embedded credentials, up to 4096 characters.')
  }
  return url
}

function idFrom(url: URL) {
  const normalized = new URL(url)
  for (const key of [...normalized.searchParams.keys()]) {
    if (/^(utm_.*|gclid|fbclid|gh_src|lever-source)$/i.test(key)) normalized.searchParams.delete(key)
  }
  normalized.pathname = normalized.pathname.replace(/\/+$/, '')
  normalized.searchParams.sort()
  return createHash('sha256').update(normalized.href).digest('hex').slice(0, 12)
}

const STOP_WORDS = new Set([
  'a an at as by do did if in is it of on or so to up we he she no not new any also one each other',
  'would should could may must own us be been being apply some will help about skills which looking',
  'jobs need than there these those such where when only able through but them its their both very',
  'whom his her make most come for how are have who from with what that they your our this the job',
  'you full time work years experience team more contact phone using plus required like position and',
  'role all can has including into use craft write prefer bring strong want great join ll re',
].join(' ').split(' '))

function normalize(text: string): string {
  return text.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}.+#]+/gu, ' ').replace(/\.+(?= |$)/g, '').trim()
}

export function terms(text: string): string[] {
  return [...new Set(normalize(text).split(' ').filter(token =>
    token.length >= 2 && !STOP_WORDS.has(token) && /\p{L}/u.test(token)
  ))]
}

// A phrase missing from a document is a question to verify, never a claim
// that a person lacks the skill. Prefer exact phrases over unrelated single words.
export function questionsToCheck(job: Job, profile: Profile) {
  if (!profile.resume || !job.description) return []
  const cv = ' ' + normalize(profile.resume) + ' '
  const found = new Set<string>()
  const words = job.description.slice(0, 1800).split(/\s+/)
  for (const [i, token] of words.entries()) {
    const second = words[i + 1]
    if (!second || !/^[\p{L}][\p{L}\p{N}.+#-]{1,32}$/u.test(token) || token.endsWith('.')) continue
    const next = second.replace(/[.,!?;:]+$/, '')
    if (!/^[\p{L}][\p{L}\p{N}.+#-]{1,32}$/u.test(next) || !terms(token).length || !terms(next).length) continue
    const phrase = token + ' ' + next
    if (cv.includes(' ' + normalize(phrase) + ' ')) continue
    if (token.includes('-') || !cv.includes(' ' + normalize(token) + ' ')) {
      found.add(phrase)
      if (found.size >= 2) break
    }
  }
  if (!found.size) {
    for (const term of terms(job.description)) {
      if (!cv.includes(' ' + term + ' ')) found.add(term)
      if (found.size >= 2) break
    }
  }
  return [...found]
}

export function scoreJob(job: Job, profile: Profile): Pick<Job, 'score' | 'reasons' | 'gaps'> {
  const gaps: string[] = []
  if (!job.description) gaps.push('A job description would improve this match.')
  if (!profile.resume) gaps.push('Add a résumé to check experience against the posting.')
  for (const topic of questionsToCheck(job, profile)) gaps.push('Check résumé evidence for “' + topic + '”.')
  const reasons: string[] = []
  let earned = 0
  let possible = 0
  const content = ' ' + normalize([job.title, job.description].join(' ')) + ' '
  if (profile.keywords.length) {
    const matches = profile.keywords.filter(phrase => content.includes(' ' + normalize(phrase) + ' '))
    earned += 40 * matches.length / profile.keywords.length
    possible += 40
    reasons.push(matches.length ? 'Target terms found: ' + matches.join(', ') : 'No target terms found')
  }
  if (profile.resume) {
    // Use overlap as evidence of fit. In particular, do not invent qualifications or salary.
    const cv = new Set(terms(profile.resume))
    const role = terms(content)
    const matches = role.filter(word => cv.has(word))
    possible += 35
    earned += 35 * Math.min(1, matches.length / Math.min(8, Math.max(3, role.length)))
    reasons.push(matches.length ? 'Résumé overlap: ' + matches.slice(0, 8).join(', ') : 'No matching résumé terms')
  }
  if (profile.remote) {
    possible += 15
    if (job.remote) earned += 15
    if (job.remote) reasons.push('Remote listed')
    else gaps.push(job.remoteKnown ? 'Remote mismatch. The listing rules out fully remote work.' : 'Remote preference unconfirmed.')
  }
  if (profile.location) {
    possible += 15
    const matches = (' ' + normalize(job.location) + ' ').includes(' ' + normalize(profile.location) + ' ')
    if (matches) earned += 15
    if (matches) reasons.push('Location matches')
    else gaps.push('Preferred location unconfirmed.')
  }
  if (profile.minSalary) {
    possible += 10
    if (job.salaryMin >= profile.minSalary) {
      earned += 10
      reasons.push('Salary meets minimum')
    } else if (job.salaryMax >= profile.minSalary) {
      earned += 5
      reasons.push('Salary range includes target')
      gaps.push('Only part of the pay range meets your target.')
    } else {
      gaps.push(job.salaryMax ? 'Salary below minimum.' : 'Salary unconfirmed.')
    }
  }
  if (!possible) reasons.push('Add a résumé or preferences to rank jobs')
  if (job.remote && job.location && !/^(remote|worldwide|anywhere)$/i.test(job.location)) {
    gaps.push('Check the location and time zone requirements for ' + job.location + '.')
  }
  return {score: possible ? Math.round(100 * earned / possible) : 0, reasons, gaps}
}

export function rerank(state: State) {
  for (const job of state.jobs) Object.assign(job, scoreJob(job, state.profile))
  state.jobs.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}

function amount(value?: number) {
  if (value == null) return 0
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Enter a whole annual salary in USD.')
  return value
}

function tidy(text: string | undefined, cap: number) {
  return (text ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, cap)
}

// One role an employer posts once per city: the same company and title on the same site, a URL per location.
// Empty when either name is missing, so nothing unnamed is merged.
export function roleKey(job: {title?: string, company?: string, url: string}) {
  const company = normalize(job.company ?? '')
  const title = normalize(job.title ?? '')
  if (!company || !title || !URL.canParse(job.url)) return ''
  return [company, title, new URL(job.url).hostname.toLowerCase().replace(/^www\./, '')].join('|')
}

const LOCATION_CAP = 200
const MORE = /^and (\d+) more$/

// The places in a location, once each, and how many more a capped one left out.
function places(values: (string | undefined)[]) {
  const seen = new Map<string, string>()
  let hidden = 0
  for (const value of values) {
    for (const place of (value ?? '').split(';').map(part => tidy(part, LOCATION_CAP))) {
      const more = MORE.exec(place)
      if (more) hidden += Number(more[1])
      else if (place && !seen.has(place.toLowerCase())) seen.set(place.toLowerCase(), place)
    }
  }
  return { all: [...seen.values()], hidden }
}

// Every place a role is posted, once each.
export function mergeLocations(...values: (string | undefined)[]) {
  const { all, hidden } = places(values)
  return [...all, ...hidden ? [`and ${hidden} more`] : []].join('; ')
}

// A location within the 200 characters a saved job keeps: the first places, then how many more.
export function fitLocation(value: string | undefined) {
  const whole = tidy(value, 100_000)
  if (whole.length <= LOCATION_CAP) return whole
  const { all, hidden } = places([whole])
  let out = ''
  for (const [i, place] of all.entries()) {
    const next = out ? out + '; ' + place : place
    const left = all.length - i - 1 + hidden
    if ((next + (left ? `; and ${left} more` : '')).length > LOCATION_CAP) return out ? `${out}; and ${left + 1} more` : tidy(place, LOCATION_CAP)
    out = next
  }
  return out
}

// The posting a job or a search result links to, with its Tsenta listing when it has a usable one.
function postingOf(item: JobInput): Posting {
  const { listingId, listingEnvironment } = item
  const listed = listingId && /^[A-Za-z0-9._:-]{1,128}$/.test(listingId) && (listingEnvironment === 'sandbox' || listingEnvironment === 'live')
  return { url: item.url, location: fitLocation(item.location), ...(listed && { listingId, listingEnvironment, canApply: item.canApply === true }) }
}

// Adds another city's posting of the same role to the first one, which keeps every location and every link.
export function joinRole(first: JobInput, item: JobInput) {
  first.postings = [...first.postings ?? [postingOf(first)], ...item.postings ?? [postingOf(item)]]
  first.location = mergeLocations(first.location, item.location)
}

// Collapses the same role posted in several cities into its first posting, which keeps the others.
export function collapseRoles<T extends JobInput>(inputs: T[]) {
  const kept = new Map<string, T>()
  const jobs: T[] & {merged?: number} = []
  let merged = 0
  for (const item of inputs) {
    const key = roleKey(item)
    const first = key ? kept.get(key) : undefined
    if (first) {
      joinRole(first, item)
      merged++
      continue
    }
    const copy = {...item}
    if (key) kept.set(key, copy)
    jobs.push(copy)
  }
  if (merged) jobs.merged = merged
  return jobs
}

// Remembers postings a saved role did not have yet. Returns whether there were any.
function addPostings(job: Job, found: Posting[]) {
  const usable = found.flatMap(posting => {
    try { return [{ ...posting, url: webAddress(posting.url).href }] } catch { return [] }
  })
  const key = (posting: Posting) => idFrom(new URL(posting.url))
  const known = job.postings ?? [postingOf(job)]
  // A role saved before its postings were kept has every city on its first link. Give that link its own city back.
  const own = !job.postings && usable.find(posting => key(posting) === key(known[0]))
  if (own) known[0].location = own.location
  const seen = new Set(known.map(key))
  const added = usable.filter(posting => !seen.has(key(posting)) && seen.add(key(posting)))
  if (!added.length) return false
  job.postings = [...known, ...added]
  if (added.some(posting => posting.canApply)) job.canApply = true
  return true
}

const POSTINGS_NAMED = 10

// The posting to apply to. A role with several is never a guess: the person's choice, then the one an earlier
// application went to, then the only location that matches the profile. Anything else asks.
export function choosePosting(job: Job, { location, env, number }: { location: string, env: 'sandbox' | 'live', number?: number }) {
  const all = (job.postings ?? [postingOf(job)]).map((posting, i) => ({ ...posting, number: i + 1 }))
  if (number !== undefined) {
    const chosen = all.find(posting => posting.number === number)
    if (!chosen) throw new Error(`Use --posting with a number from 1 to ${all.length}. openjobs show ${job.id} lists them.`)
    return chosen
  }
  if (job.applicationId) return all.find(posting => posting.url === job.applicationUrl) ?? all[0]
  const place = normalize(location)
  const near = place ? all.filter(posting => (' ' + normalize(posting.location) + ' ').includes(' ' + place + ' ')) : []
  const left = near.length ? near : all
  // The same city posted twice is not a question for the person.
  if (left.every(posting => normalize(posting.location) === normalize(left[0].location))) {
    return left.find(posting => posting.canApply && posting.listingEnvironment === env) ?? left[0]
  }
  const names = left.slice(0, POSTINGS_NAMED).map(posting => `${posting.number}: ${posting.location || 'no location given'}`).join(' | ')
  throw Object.assign(new Error(`This role has ${all.length} postings in different places. Add --posting with the number of the right one: ${names}` +
    (left.length > POSTINGS_NAMED ? ` | and ${left.length - POSTINGS_NAMED} more. openjobs show ${job.id} lists them all.` : '.')), { code: 'choose_posting' })
}

// sameRole: a search result counts as saved when the tracker already holds the same role from another city.
export function addJobs(state: State, inputs: JobInput[], {sameRole = false} = {}) {
  const ids = new Set(state.jobs.map(job => job.id))
  const roles = new Map(sameRole ? state.jobs.map(job => [roleKey(job), job] as const).filter(([key]) => key) : [])
  const date = new Date().toISOString()
  let added = 0
  let updated = 0
  // The saved job each input landed on, in input order.
  const landed: string[] = []
  for (const item of inputs) {
    const url = webAddress(item.url)
    let id = idFrom(url)
    const sibling = !ids.has(id) && sameRole ? roles.get(roleKey(item)) : undefined
    if (sibling) {
      id = sibling.id
      if (addPostings(sibling, item.postings ?? [postingOf(item)])) sibling.updatedAt = date
      // A location already cut to "and N more" stays as it is, so repeat searches never count a place twice.
      const location = /; and \d+ more$/.test(sibling.location) ? sibling.location : fitLocation(mergeLocations(sibling.location, item.location))
      if (location !== sibling.location) {
        sibling.location = location
        sibling.updatedAt = date
      }
    }
    if (ids.has(id)) {
      landed.push(id)
      // A job saved earlier without its posting text gets it when a later search reads it (--details).
      const known = state.jobs.find(job => job.id === id)
      if (known && !sibling && item.postings && addPostings(known, item.postings)) known.updatedAt = date
      const description = tidy(item.description, 16_000)
      if (known && description.length > (known.description?.length ?? 0)) {
        known.description = description
        known.updatedAt = date
        updated++
      }
      continue
    }
    const location = fitLocation(item.location)
    const salaryMin = amount(item.salaryMin)
    const salaryMax = amount(item.salaryMax)
    if (salaryMax && salaryMin > salaryMax) throw new Error('Minimum salary exceeds maximum salary.')
    const job: Job = {
      id, url: url.href, title: tidy(item.title, 250) || 'Untitled job',
      company: tidy(item.company, 200) || url.hostname, location,
      remote: item.remote ?? (/\bremote\b/i.test(location) && !/\b(?:no|not|non[- ]?|hybrid|on[- ]?site)\b/i.test(location)),
      remoteKnown: item.remote !== undefined || /\b(?:remote|hybrid|on[- ]?site)\b/i.test(location),
      salaryMin, salaryMax,
      description: tidy(item.description, 16_000), source: tidy(item.source, 100) || 'manual',
      score: 0, reasons: [], status: 'saved', notes: '', createdAt: date, updatedAt: date,
    }
    if (item.listingId && /^[A-Za-z0-9._:-]{1,128}$/.test(item.listingId) &&
        (item.listingEnvironment === 'sandbox' || item.listingEnvironment === 'live')) {
      job.listingId = item.listingId
      job.listingEnvironment = item.listingEnvironment
      job.canApply = item.canApply === true
    }
    if (item.postings) addPostings(job, item.postings)
    ids.add(id)
    if (sameRole && roleKey(job)) roles.set(roleKey(job), job)
    state.jobs.push(job)
    landed.push(id)
    added++
  }
  if (added || updated) rerank(state)
  return { added, duplicates: inputs.length - added, ...(updated && { updated }), landed }
}

export function getJob(state: State, id: string, home?: string): Job {
  const found = state.jobs.find(job => job.id === id)
  if (!found) {
    const location = home ? ' in ' + home : ''
    throw Object.assign(new Error('Unknown job ID' + location + '. Check --home and use the full ID from openjobs list.'), { code: 'job_not_found' })
  }
  return found
}

export function validateStatus(status: string) {
  if (!STATUSES.some(value => value === status)) {
    throw Object.assign(new Error('Choose one status from ' + STATUSES.join(', ')), {code: 'invalid_status'})
  }
}

export function trackJob(job: Job, status: string, notes?: string) {
  validateStatus(status)
  if (status !== job.status && (status === 'applying' || (job.applicationId && job.status === 'applying'))) {
    throw new Error('Use cloud status to sync an in-progress application.')
  }
  job.status = status
  if (notes !== undefined) job.notes = notes
  job.updatedAt = new Date().toISOString()
}
