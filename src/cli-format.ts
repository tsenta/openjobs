import type { AgentRecord, Job, Liveness, Profile } from './types.ts'
import type { prepare } from './prepare.ts'
import type { ImportIssue } from './files.ts'
import type { agentSummary } from './agent.ts'

type JobRow = Omit<Job, 'agent'> & {agent?: ReturnType<typeof agentSummary>, new?: boolean}

type JobList = {
  home: string, total: number, jobs: JobRow[], next?: string, added?: number, duplicates?: number,
  skipped?: number, issues?: ImportIssue[], workspaceTotal?: number, matched?: number, merged?: number,
  jobsUsage?: Record<string, unknown>, creditNeeded?: string, limited?: string, stoppedReason?: string,
}

type ProfileView = {
  home: string, profile: Partial<Profile>, resumeCharacters: number, total: number, next: string,
}

function section(label: string, entries: string[] = []) {
  return entries.length ? '\n' + label + '\n' + entries.map(entry => '  • ' + entry).join('\n') : ''
}

function usd(value: number) {
  return '$' + value.toLocaleString('en-US')
}

function role(job: Pick<Job, 'title' | 'company' | 'canApply'>) {
  return job.title + ' · ' + job.company + (job.canApply ? ' · Tsenta can apply' : '')
}

function agentFit(fit: {score?: number, decision?: string} | undefined, stale?: boolean) {
  if (fit?.score === undefined) return ''
  return 'agent fit ' + fit.score + ' · ' + fit.decision + (stale ? ' (résumé changed since)' : '')
}

function agentView(agent: AgentRecord | undefined, stale: string[] = []) {
  if (!agent) return ''
  const fit = agent.fit
  return [
    '\nYour agent\'s evaluation' + (agent.by ? ' (' + agent.by + ')' : '') + '   ' + agent.updatedAt.slice(0, 10) +
      (stale.length ? '\n  The résumé changed after these were recorded: ' + stale.join(', ') + '. Check them again before using them.' : ''),
    fit && '  ' + agentFit(fit),
    fit && section('Reasons', fit.reasons),
    fit && section('Why it fits', fit.strengths.map(item => item.requirement + ': "' + item.evidence + '"')),
    fit && section('Gaps', fit.gaps.map(item => item.requirement + (item.note ? ': ' + item.note : ''))),
    agent.resume && '\nTailored résumé\n' + agent.resume.text,
    agent.letter && '\nCover letter\n' + agent.letter.text,
    agent.interview && '\nInterview prep\n' + agent.interview.text,
  ].filter(Boolean).join('\n')
}

const OPENNESS = {live: 'live', gone: 'closed', reposted: 'reposted', unknown: 'not checked'}

function openness(liveness?: Liveness) {
  return liveness ? 'Posting ' + OPENNESS[liveness.state] + ' · ' + liveness.reason + (liveness.url ? ' ' + liveness.url : '') +
    '  (' + liveness.checkedAt.slice(0, 10) + ')' : ''
}

function jobView(job: Job & {agentStale?: string[]}) {
  const salary = [job.salaryMin && usd(job.salaryMin), job.salaryMax && usd(job.salaryMax)].filter(Boolean).join(' to ')
  const arrangement = job.remote ? 'remote' : job.remoteKnown ? 'onsite or hybrid' : ''
  return [
    role(job),
    [job.score + '% keyword match', agentFit(job.agent?.fit, job.agentStale?.includes('fit')), job.status, job.id].filter(Boolean).join('  ·  '),
    [job.location, arrangement, salary && salary + ' per year'].filter(Boolean).join('  ·  '),
    job.source + '  ·  ' + job.url,
    openness(job.liveness),
    job.listingId && `Tsenta listing ${job.listingId} (${job.listingEnvironment})  ·  ${job.canApply ? 'apply with openjobs cloud apply ' + job.id + (job.listingEnvironment === 'live' ? ' --live' : '') : 'Tsenta cannot apply to this one'}`,
    section('Keyword evidence', job.reasons),
    section('Gaps to check', job.gaps),
    agentView(job.agent, job.agentStale),
    job.notes && '\nNotes\n' + job.notes,
    job.description && '\nPosting\n' + job.description,
  ].filter(Boolean).join('\n')
}

function profileView(result: ProfileView) {
  const p = result.profile
  return [
    'Profile   ·   ' + result.home,
    [p.name, p.email, p.phone].filter(Boolean).join('  ·  '),
    result.resumeCharacters ? 'Résumé   ' + result.resumeCharacters + ' characters stored locally' : 'No résumé imported',
    [p.remote && 'Remote preferred', p.location, p.minSalary && 'Minimum ' + usd(p.minSalary)].filter(Boolean).join('  ·  '),
    p.keywords?.length && 'Target terms   ' + p.keywords.join(', '),
    'Tracked jobs   ' + result.total,
    p.resume && '\n' + p.resume,
    '\n' + result.next,
  ].filter(Boolean).join('\n')
}

function listView(result: JobList) {
  return [
    'OpenJobs   ·   ' + result.home,
    result.added === undefined ? undefined
      : (result.matched === undefined ? '' : `${result.matched} matched · `) + `${result.added} added · ${result.duplicates} already saved`,
    result.merged ? `${result.merged} ${result.merged === 1 ? 'posting' : 'postings'} of the same roles in other locations merged, their locations added` : '',
    result.skipped ? `${result.skipped} skipped · first ${result.issues?.length} listed` : '',
    ...result.issues?.map(item => 'Line ' + item.line + '   ' + item.reason) ?? [],
    result.workspaceTotal === undefined ? result.total + ' total'
      : `${result.jobs.length} shown · ${result.total} matching · ${result.workspaceTotal} total`,
    ...result.jobs.map(job =>
      [job.id, String(job.score).padStart(3) + '%', job.status.padEnd(11), role(job) + (job.agent?.score === undefined ? '' : '  ·  ' + agentFit(job.agent, job.agent.stale)) +
        (job.liveness && job.liveness.state !== 'unknown' && job.liveness.state !== 'live' ? '  ·  posting ' + OPENNESS[job.liveness.state] : '') +
        (job.new === undefined ? '' : (job.location ? '  ·  ' + job.location : '') + (job.new ? '  ·  new' : '  ·  already saved'))].join('  ')),
    result.limited,
    result.stoppedReason,
    result.creditNeeded ?? usageLine(result.jobsUsage),
    result.next || (result.total === 0 ? 'Try openjobs search or openjobs import.' : 'Use openjobs show ID for details.'),
  ].filter(Boolean).join('\n')
}

// One line on what the Tsenta jobs database search used, from GET /catalog/usage.
function usageLine(usage?: Record<string, unknown>) {
  if (!usage) return ''
  const {freeRemaining, freeAllowance, remaining, plan} = usage
  if (typeof freeRemaining === 'number' && freeRemaining > 0) {
    return `Tsenta jobs database: ${freeRemaining}${typeof freeAllowance === 'number' ? ' of ' + freeAllowance : ''} free searches left.` +
      (freeRemaining <= 10 ? ' After that, jobs cost $5 per 1,000 from credit.' : '')
  }
  if (plan === 'pay_as_you_go') return 'Tsenta jobs database: no free searches left. Jobs cost $5 per 1,000 from credit' + (typeof remaining === 'number' ? `, ${remaining} jobs available now.` : '.')
  return typeof remaining === 'number' ? `Tsenta jobs database: ${remaining} jobs left in your quota.` : ''
}

function preparationView(packet: ReturnType<typeof prepare>) {
  return [
    'Drafts   ·   ' + packet.role, packet.url,
    section('Private files', packet.files),
    packet.resume && '\n' + packet.resume,
    packet.letter && '\nCover letter\n' + packet.letter,
    section('Gaps to check', packet.gaps),
    section('Interview practice', packet.questions),
    section('Before sharing', packet.instructions),
    '\n' + packet.next,
  ].filter(Boolean).join('\n')
}

type RecordResult = {id: string, valid: boolean, saved: string[], wouldSave?: string[], checked: {quotes: number, numbers: number}, warnings: string[], next: string}

const count = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's')

function recordView(result: RecordResult) {
  const parts = result.wouldSave ?? result.saved
  return [
    (result.wouldSave ? 'Checks passed for ' : 'Saved ') + parts.join(', ') + ' on ' + result.id,
    [count(result.checked.quotes, 'résumé quote'), count(result.checked.numbers, 'number')].join(' and ') + ' checked',
    ...result.warnings.map(warning => 'Warning: ' + warning),
    result.next,
  ].join('\n')
}

type VerifyResult = {checked: number, counts: Record<string, number>, jobs: (Pick<Job, 'id' | 'title' | 'company'> & {liveness?: Liveness})[], next: string}

function verifyView(result: VerifyResult) {
  const counts = Object.entries(result.counts).filter(([, n]) => n).map(([state, n]) => n + ' ' + OPENNESS[state as Liveness['state']])
  return [
    'Checked ' + count(result.checked, 'job') + (counts.length ? '   ·   ' + counts.join(' · ') : ''),
    ...result.jobs.map(job => [job.id, (OPENNESS[job.liveness!.state]).padEnd(11), job.title + ' · ' + job.company].join('  ') +
      '\n' + ' '.repeat(14) + job.liveness!.reason + (job.liveness!.url ? ' ' + job.liveness!.url : '')),
    result.next,
  ].join('\n')
}


export function localView(value: object) {
  if ('checked' in value && 'counts' in value && 'jobs' in value) return verifyView(value as VerifyResult)
  if ('valid' in value && 'checked' in value && 'saved' in value) return recordView(value as RecordResult)
  if ('cleared' in value && 'id' in value) return value.cleared ? 'Removed the agent record from ' + value.id : 'No agent record on ' + value.id
  if ('profile' in value && 'resumeCharacters' in value) return profileView(value as ProfileView)
  if ('role' in value && 'questions' in value && 'files' in value) return preparationView(value as ReturnType<typeof prepare>)
  if ('jobs' in value && 'total' in value && 'home' in value) return listView(value as JobList)
  if ('id' in value && 'reasons' in value && 'company' in value) return jobView(value as Job)
  if ('file' in value && 'total' in value && 'format' in value) return `Exported ${value.total} roles to ${value.file}`
}

export function explain(error: unknown) {
  const fields = error as { code?: string, line?: number, path?: string, cloudFailure?: {code?: string}, problems?: string[] }
  const message = error instanceof Error ? error.message : 'Command failed.'
  const option = message.match(/'(--?[a-zA-Z-]{1,40})(?: <value>)?'/)?.[1]
  switch (fields.code) {
    case 'ERR_PARSE_ARGS_UNKNOWN_OPTION':
      return {code: 'unknown_option', error: 'Unknown option' + (option ? ' ' + option : '') + '. Run this command with --help.'}
    case 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE':
      return {code: 'invalid_option', error: 'Check the value for ' + (option ?? 'this option') + '. Run this command with --help.'}
    case 'ENOENT':
    case 'ENOTDIR':
      return {code: 'missing_path', error: 'Check the file path and its parent folder. Could not find ' + (fields.path ?? 'the requested path') + '.'}
    case 'EACCES':
    case 'EPERM':
      return {code: 'permission_denied', error: 'Permission denied. Check the file and workspace directory permissions.'}
    default:
      return {
        code: fields.cloudFailure?.code ?? fields.code ?? 'invalid_input',
        error: message, line: fields.line, cloudFailure: fields.cloudFailure, problems: fields.problems,
      }
  }
}
