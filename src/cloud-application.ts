import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { integer, type Context } from './cloud-account.ts'
import { mailboxFor } from './cloud-mailbox.ts'
import { identifier, liveFlag, parseObject, stdin, text, type Body } from './cloud-transport.ts'
import { choosePosting } from './jobs.ts'
import { readState, updateState } from './store.ts'
import type { Job } from './types.ts'

function file(path: string, limit: number): Buffer {
  try {
    const info = statSync(path)
    if (info.isFile() && info.size <= limit) {
      const data = readFileSync(path)
      if (data.length <= limit) return data
    }
  } catch {
    throw new Error('Cannot read input file. Check the path and permissions.')
  }
  throw new Error(`Expected a regular file of at most ${limit} bytes.`)
}

function pdf(path: string): string {
  const data = file(path, 5 * 1024 * 1024)
  if (!data.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Error('Use a PDF résumé of at most 5 MiB.')
  return data.toString('base64')
}

function candidateFile(path: string) {
  const fields = new Set([
    'firstName', 'lastName', 'email', 'phone', 'zip', 'streetAddress', 'city', 'state',
    'workHistory', 'education', 'languages', 'links', 'skills', 'licenses', 'selfIdentification',
    'availability', 'authorizedToWorkInUS', 'needsSponsorship', 'visaStatus', 'over18',
    'expectedAnnualSalary', 'desiredHourlyPay', 'yearsOfExperience', 'willingToRelocate',
    'hasReliableTransportation', 'resumeUrl', 'country', 'postalCode', 'workAuthorizations', 'citizenshipCountries',
  ])
  const details = parseObject(file(path, 512 * 1024).toString('utf8'))
  if (Object.keys(details).some(k => !fields.has(k))) throw new Error('Unknown candidate property. Use the candidate object from the Tsenta apply reference.')
  return details
}

// Same attempt across process restarts, including an ambiguous timeout. The API rejects a
// changed payload under this key instead of starting another application.
function applicationKey(env: string, member: string, posting: string, attempt: number) {
  const bytes = createHash('sha256').update(JSON.stringify(['openjobs', env, member, posting, attempt])).digest()
  bytes[6] = (bytes[6] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  return bytes.toString('hex', 0, 16).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}

function updateJob(ctx: Context, original: Job, applicationId: string, status: unknown, attempt?: number, url?: string) {
  const { home, env } = ctx
  updateState(home, state => {
    const current = state.jobs.find(j => j.id === original.id)
    if (!current || current.url !== original.url || (
      current.applicationId !== original.applicationId && current.applicationId !== applicationId
    )) throw new Error(`Tracker changed. Use cloud status ${applicationId} to check the application.`)
    if (current.applicationId === applicationId && current.status !== 'applying') return
    current.applicationId = applicationId
    current.applicationEnvironment = env
    if (attempt !== undefined) {
      current.applicationAttempt = attempt
      current.applicationMember = memberOf(ctx)
      if (current.postings) current.applicationUrl = url
    }
    current.status = status === 'SUBMITTED' ? 'applied' : status === 'FAILED' ? 'prepared' : 'applying'
    current.updatedAt = new Date().toISOString()
  })
}

function validateUrl(url: string, kind: string) {
  const parsed = URL.parse(url)
  if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error(`Expected a direct HTTPS ${kind} URL.`)
  return url
}

export function checkLiveTarget(body: Body) {
  const url = typeof body.jobUrl === 'string' ? URL.parse(body.jobUrl) : undefined
  const host = url?.hostname.toLowerCase().replace(/\.$/, '')
  if (host?.endsWith('.invalid') || (host === 'jobs.example.com' && url?.pathname.startsWith('/tsenta-partner-sandbox/'))) {
    throw new Error('Demo and sandbox postings cannot be used for live applications.')
  }
  if (body.candidate && typeof body.candidate === 'object' && 'email' in body.candidate &&
      String(body.candidate.email).toLowerCase() === 'riley@example.invalid') {
    throw new Error('The demonstration profile cannot be used for live applications.')
  }
}

const ELSEWHERE = 'Outside the US use --country and --postal-code instead, for example --country IN --postal-code 560001.'

export function zipCode(input: unknown, elsewhere = ELSEWHERE) {
  if (typeof input !== 'string' || !/^\d{5}(?:-\d{4})?$/.test(input.trim())) {
    throw new Error('Use --zip with a five-digit US ZIP or ZIP+4, for example 94103 or 94103-1234. ' + elsewhere)
  }
  return input.trim()
}

// The US and the territories that use its ZIP codes. Everyone else sends a country and its postal code.
const ZIP_COUNTRIES = new Set(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM'])

// Where the candidate lives, as the API takes it: zip in the US, country and postalCode elsewhere. A flag replaces
// the same detail in the candidate file, but never its country alone: the rest of that address is for somewhere else.
// Without a postal code the request still goes: some countries have none, and
// Tsenta names the field when it needs one.
function setLocation(candidate: Body, flags: Context['flags']) {
  if (flags.zip !== undefined && flags['postal-code'] !== undefined) throw new Error('Use --zip in the US, or --country with --postal-code elsewhere, not both.')
  // Tsenta reads null and an empty string in the file as left out.
  const filled = (value: unknown) => value === null || (typeof value === 'string' && !value.trim()) ? undefined : value
  const code = (value: unknown) => {
    if (value === undefined) return undefined
    const country = String(value).trim().toUpperCase()
    if (country === 'UK') throw new Error('The country code for the United Kingdom is GB.')
    if (!/^[A-Z]{2}$/.test(country)) throw new Error('Use --country with a two-letter code, for example IN, GB or DE.')
    return country
  }
  const saved = code(filled(candidate.country))
  const country = code(flags.country) ?? saved
  const moved = saved !== undefined ? country !== saved : filled(candidate.zip) !== undefined && country !== undefined && !ZIP_COUNTRIES.has(country)
  if (moved) throw new Error(`The candidate file's address is in ${saved ?? 'the US'}, not ${country}. Change the country, postal code, city and state in the file, and leave out --country.`)
  // A code given as a flag stands alone, so an older one in the file never conflicts with it.
  const flagged = flags.zip !== undefined || flags['postal-code'] !== undefined
  const zip = flagged ? flags.zip : filled(candidate.zip)
  const postal = flagged ? flags['postal-code'] : filled(candidate.postalCode)
  if (zip !== undefined && postal !== undefined) throw new Error('The candidate file has both zip and postalCode. Keep zip in the US, or postalCode elsewhere.')
  delete candidate.zip
  delete candidate.postalCode
  delete candidate.country
  if (country !== undefined) candidate.country = country
  if (country === undefined || ZIP_COUNTRIES.has(country)) {
    if (postal !== undefined && country === undefined) throw new Error('Add --country with --postal-code, for example --country IN --postal-code 560001.')
    if (zip === undefined && postal === undefined) throw new Error('Say where the candidate lives: --zip 94103 in the US. ' + ELSEWHERE)
    candidate.zip = zipCode(zip ?? postal)
  } else {
    if (zip !== undefined) throw new Error(`--zip and candidate.zip are for US ZIP codes. For ${country} use --postal-code.`)
    if (postal !== undefined) candidate.postalCode = text(postal, '--postal-code or candidate.postalCode')
  }
}

export function memberOf(ctx: Context) {
  return identifier(text(ctx.flags.member ?? 'openjobs', 'member ID'))
}

export async function apply(ctx: Context) {
  const { api, home, env, flags, args: [target] } = ctx
  const { jobs, profile } = readState(home)
  const job = jobs.find(item => item.id === target)
  if (job?.applicationId && (job.applicationEnvironment !== env || job.status !== 'prepared')) {
    throw new Error(`Already tracked. Check cloud status ${job.applicationId} in ${job.applicationEnvironment}.`)
  }
  if (job && !['saved', 'shortlisted', 'prepared'].includes(job.status)) throw new Error('Only saved, shortlisted or prepared jobs can be started.')
  if (!job && !target.includes(':')) throw new Error('Unknown job ID. Check --home and openjobs list, pass a direct URL or use listing:ID.')
  // A listing ID belongs to the environment it was found in; elsewhere the job goes by its URL.
  const chosen = job && choosePosting(job, { location: profile.location, env, number: flags.posting === undefined ? undefined : integer(flags.posting, 'posting') })
  if (!job && flags.posting !== undefined) throw new Error('--posting picks one posting of a saved job. Pass the job ID from openjobs list.')
  const posting = chosen ? (chosen.listingId && chosen.listingEnvironment === env ? { listingId: identifier(chosen.listingId) } : { jobUrl: validateUrl(chosen.url, 'job') }) :
    target.startsWith('listing:') ? { listingId: identifier(target.slice(8)) } : { jobUrl: validateUrl(target, 'job') }
  const member = memberOf(ctx)
  const [firstName, ...rest] = profile.name.trim().split(/\s+/)
  const candidate: Body = {
    firstName, lastName: rest.join(' '), phone: profile.phone, email: profile.email,
    ...(flags.candidate && candidateFile(text(flags.candidate, 'candidate file'))),
  }
  setLocation(candidate, flags)
  if (flags.resume && candidate.resumeUrl) throw new Error('Supply only one of --resume or candidate.resumeUrl.')
  if (flags.resume) candidate.resumeBase64 = pdf(text(flags.resume, 'résumé file'))
  if (env === 'live' && !candidate.resumeBase64 && !candidate.resumeUrl) {
    throw new Error('Live applications require --resume file.pdf or a candidate.resumeUrl.')
  }
  if (candidate.resumeUrl) candidate.resumeUrl = validateUrl(text(candidate.resumeUrl, 'résumé URL'), 'résumé')
  for (const key of ['firstName', 'lastName', 'phone', ...(flags.inbox ? [] : ['email'])]) {
    candidate[key] = text(candidate[key], `candidate ${key}`)
  }
  const attempt = integer(flags.attempt ?? '1', 'attempt')
  if (job?.applicationId) {
    const next = (job.applicationAttempt ?? 1) + 1
    if (attempt !== next) throw new Error(`Check the failed application before using --attempt ${next}.`)
    if (job.applicationMember && member !== job.applicationMember) throw new Error('Use the same --member ID as the previous application.')
  }
  const coverLetter = flags.letter ? text(file(text(flags.letter, 'letter file'), 32_768).toString('utf8'), 'letter text') : undefined
  if (coverLetter && coverLetter.length > 5_000) throw new Error('Use at most 5,000 characters in a cover letter.')
  if (flags.inbox && flags['no-mailbox']) throw new Error('Choose --inbox or --no-mailbox.')
  const key = applicationKey(env, member, chosen?.url ?? target, attempt)
  const reviewBeforeSubmit = !flags['auto-submit']
  if (!flags.confirm) {
    return {
      preview: true, target: posting, ...(job?.postings && chosen && { posting: { number: chosen.number, location: chosen.location, url: chosen.url } }),
      externalUserId: member, reviewBeforeSubmit, attempt,
      fields: Object.keys(candidate), coverLetterIncluded: Boolean(coverLetter), useTsentaInbox: Boolean(flags.inbox),
      notice: (reviewBeforeSubmit
        ? 'No request sent. With permission add --confirm to start in review mode. Live runs may create employer drafts, reserve credit and share candidate information.'
        : 'No request sent. WARNING: review is OFF. With --confirm a live application may be submitted to the employer without another approval and spend credit.') +
        (env === 'live' && !flags['no-mailbox'] ? ' Before it sends, a live run checks that Tsenta can read the employer\'s email (openjobs cloud mailbox' + (member === 'openjobs' ? '' : ' --member ' + member) + ' --live).' : '') +
        (candidate.zip || candidate.postalCode ? '' : ` No postal code given. Leave it out only if ${candidate.country} has none.`),
    }
  }
  if (job?.source === 'demo') throw new Error('Demo jobs are offline only.')
  if (env === 'live') checkLiveTarget({ ...posting, candidate })
  if (job?.applicationId) {
    // A user can edit the board after submission. Verify failure with the service before a new attempt.
    const previous = await api('/partner/applications/' + identifier(job.applicationId))
    if (previous.applicationId !== job.applicationId || previous.status !== 'FAILED' || previous.externalUserId !== member) {
      throw new Error('Only a failed application for the same member can be retried.')
    }
  }
  // Sandbox applications read no mail, so only --inbox needs an address there.
  const inbox = flags.inbox || (env === 'live' && !flags['no-mailbox'])
    ? await mailboxFor(api, member, env, String(candidate.email), Boolean(flags.inbox)) : undefined
  if (inbox) candidate.email = inbox
  const body = {
    ...posting, candidate, externalUserId: member, reviewBeforeSubmit,
    ...(inbox && { mailSource: 'tsenta_inbox' }),
    ...(coverLetter && { coverLetter }),
  }
  const result = await api('/partner/applications', { body, headers: { 'Idempotency-Key': key } })
  const applicationId = identifier(text(result.applicationId, 'application ID'))
  if (job) {
    try {
      updateJob(ctx, job, applicationId, result.status, attempt, chosen?.url)
    } catch {
      return { ...result, trackerWarning: 'Application accepted but tracker write failed. Check cloud status by application ID before retrying.' }
    }
  }
  return { ...result, attempt, reviewBeforeSubmit, ...(inbox && { tsentaInbox: inbox }) }
}

export async function followUp(command: string, ctx: Context) {
  const { api, args: [id, reviewId], flags, home, env } = ctx
  const jobs = readState(home).jobs
  const job = jobs.find(item => item.applicationId === id || item.id === id)
  if (job && (!job.applicationId || job.applicationEnvironment !== env)) {
    throw new Error('No matching application for this job in the selected environment.')
  }
  const applicationId = identifier(job?.applicationId ?? id)
  const path = '/partner/applications/' + applicationId
  if (command === 'answer') {
    const answers = parseObject(await stdin(512 * 1024)).answers
    if (!Array.isArray(answers) || !answers.length) throw new Error('Send an object containing answers on stdin.')
    return api(path + '/answers', { body: { answers } })
  }
  if (command !== 'status') {
    const body: Body = { reviewId: identifier(reviewId), decision: command }
    if (flags.edits) {
      const { edits } = parseObject(await stdin(512 * 1024))
      if (!Array.isArray(edits)) throw new Error('Send an object containing edits on stdin.')
      body.edits = edits
    }
    if (flags.validate) body.validateOnly = true
    return api(path + '/review', { body })
  }
  const result = await api(path)
  if (job && result.applicationId === applicationId) updateJob(ctx, job, applicationId, result.status)
  if (result.status === 'FAILED' && result.failureReason === 'mailbox_not_configured') {
    return { ...result, next: `Tsenta had no mailbox to read this employer's email, so the application failed and cost nothing. Set one up with openjobs cloud mailbox inbox${liveFlag(env)} or openjobs cloud mailbox gmail${liveFlag(env)}, then apply again with --attempt ${(job?.applicationAttempt ?? 1) + 1}.` }
  }
  return result
}
