import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { integer, type Context } from './cloud-account.ts'
import { mailboxFor } from './cloud-mailbox.ts'
import { identifier, liveFlag, parseObject, stdin, text, type Body } from './cloud-transport.ts'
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
    'hasReliableTransportation', 'resumeUrl',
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

function updateJob(ctx: Context, original: Job, applicationId: string, status: unknown, attempt?: number) {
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

export function zipCode(input: unknown) {
  const zip = text(input, '--zip or candidate.zip')
  if (!/^\d{5}(?:-\d{4})?$/.test(zip)) throw new Error('Use --zip with a five-digit US ZIP or ZIP+4, for example 94103 or 94103-1234.')
  return zip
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
  const posting = job ? (job.listingId && job.listingEnvironment === env ? { listingId: identifier(job.listingId) } : { jobUrl: validateUrl(job.url, 'job') }) :
    target.startsWith('listing:') ? { listingId: identifier(target.slice(8)) } : { jobUrl: validateUrl(target, 'job') }
  const member = memberOf(ctx)
  const [firstName, ...rest] = profile.name.trim().split(/\s+/)
  const candidate: Body = {
    firstName, lastName: rest.join(' '), phone: profile.phone, email: profile.email,
    ...(flags.candidate && candidateFile(text(flags.candidate, 'candidate file'))),
  }
  candidate.zip = zipCode(flags.zip ?? candidate.zip)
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
  const key = applicationKey(env, member, job?.url ?? target, attempt)
  const reviewBeforeSubmit = !flags['auto-submit']
  if (!flags.confirm) {
    return {
      preview: true, target: posting, externalUserId: member, reviewBeforeSubmit, attempt,
      fields: Object.keys(candidate), coverLetterIncluded: Boolean(coverLetter), useTsentaInbox: Boolean(flags.inbox),
      notice: (reviewBeforeSubmit
        ? 'No request sent. With permission add --confirm to start in review mode. Live runs may create employer drafts, reserve credit and share candidate information.'
        : 'No request sent. WARNING: review is OFF. With --confirm a live application may be submitted to the employer without another approval and spend credit.') +
        (env === 'live' && !flags['no-mailbox'] ? ' Before it sends, a live run checks that Tsenta can read the employer\'s email (openjobs cloud mailbox' + (member === 'openjobs' ? '' : ' --member ' + member) + ' --live).' : ''),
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
      updateJob(ctx, job, applicationId, result.status, attempt)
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
