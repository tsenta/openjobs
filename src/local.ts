import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { agentSummary, recordAgentWork, staleParts } from './agent.ts'
import { asText } from './handoff.ts'
import { searchFeed } from './feeds.ts'
import { catalogEnvironment, catalogUsage, type CatalogFilters, FREE_JOBS_PER_SEARCH, retrying, searchCatalog, type SearchStop } from './catalog.ts'
import { accountFor, buyCredit, client, freeApplications, freeApplicationsLeft, liveFlag } from './cloud-transport.ts'
import { asCsv, integer, readJobs, resumeProfile, writeNew, type ImportIssue } from './files.ts'
import { addJobs, collapseRoles, getJob, rerank, trackJob, validateStatus, type JobInput } from './jobs.ts'
import { prepare } from './prepare.ts'
import { readState, updateState } from './store.ts'
import type { Job, Profile } from './types.ts'

function options(args: string[], strings: string[], booleans: string[], min: number, max: number) {
  const definition: Record<string, {type: 'string' | 'boolean'}> = {}
  strings.forEach(key => { definition[key] = {type: 'string'} })
  booleans.forEach(key => { definition[key] = {type: 'boolean'} })
  const { values, positionals, tokens } = parseArgs({ args, options: definition, allowPositionals: true, strict: true, tokens: true })
  const keys = tokens.filter(token => token.kind === 'option').map(token => token.name)
  if (new Set(keys).size !== keys.length) throw new Error('Each option may only be supplied once.')
  if (positionals.length < min || positionals.length > max) throw new Error('Check the number of arguments. Run this command with --help.')
  return {
    args: positionals,
    flags: Object.fromEntries(strings.map(key => [key, values[key]])) as Record<string, string | undefined>,
    has: (key: string) => !!values[key],
  }
}

const catalogFilterOptions = ['country', 'state', 'city', 'workplace', 'seniority', 'sponsorship', 'days']

// Search filters for the Tsenta jobs database, checked here so a typo fails before a search is spent.
function catalogFilters(flags: Record<string, string | undefined>, remote: boolean, has: (name: string) => boolean = () => false): CatalogFilters {
  const pick = (key: string, allowed: string[]) => {
    const value = flags[key]?.trim().toLowerCase().replace(/[\s-]+/g, '_')
    if (value === undefined) return undefined
    if (!allowed.includes(value)) throw new Error(`--${key} must be one of ${allowed.join(', ')}.`)
    return value.toUpperCase()
  }
  const country = flags.country?.trim()
  if (country !== undefined && !/^[A-Za-z]{2}$/.test(country)) throw new Error('--country must be a two-letter country code, such as US or IN.')
  const text = (key: string) => {
    const value = flags[key]?.trim()
    if (value !== undefined && (value.length < 1 || value.length > 80)) throw new Error(`--${key} must be 1 to 80 characters.`)
    return value
  }
  const workplace = pick('workplace', ['remote', 'hybrid', 'onsite'])
  if (remote && workplace && workplace !== 'REMOTE') throw new Error('Choose either --remote or --workplace.')
  return {
    country: country?.toUpperCase(), state: text('state'), city: text('city'),
    workplaceType: remote ? 'REMOTE' : workplace,
    seniority: text('seniority'),
    sponsorship: pick('sponsorship', ['sponsors', 'case_by_case', 'no_sponsorship']),
    postedWithinDays: flags.days === undefined ? undefined : String(integer(flags.days, '--days', 1, 30)),
    excludeClearance: has('no-clearance') ? 'true' : undefined,
    excludeCitizenOnly: has('no-citizen-only') ? 'true' : undefined,
  }
}

function summary(job: Job, profile: Profile) {
  const {description, notes, applicationMember, agent, ...row} = job
  return {...row, agent: agentSummary(job, profile)}
}

function readRecord(input: string) {
  // A record is small. Read stdin with "-" so an agent can pipe it without a temporary file.
  const raw = input === '-' ? readFileSync(0, 'utf8') : (() => {
    if (!/\.json$/i.test(input)) throw new Error('Pass a .json file or - for stdin.')
    return readFileSync(resolve(input), 'utf8')
  })()
  if (raw.length > 200_000) throw new Error('Keep a record under 200,000 characters.')
  return raw
}

function recordCommand(argv: string[], home: string) {
  const { args, has } = options(argv, [], ['check', 'clear'], 1, 2)
  const [id, input] = args
  if (has('clear')) {
    if (input || has('check')) throw new Error('Use --clear on its own: openjobs record ID --clear.')
    if (!getJob(readState(home), id, home).agent) return {id, cleared: false, message: 'This job has no agent record.'}
    const state = updateState(home, state => {
      const job = getJob(state, id, home)
      delete job.agent
      job.updatedAt = new Date().toISOString()
    })
    return {id, cleared: true, job: summary(getJob(state, id, home), state.profile)}
  }
  if (!input) throw new Error('Pass the record file: openjobs record ID FILE.json, or - for stdin.')
  const raw = readRecord(input)
  if (has('check')) {
    const state = readState(home)
    const {saved, checked, warnings} = recordAgentWork(getJob(state, id, home), state.profile, raw)
    return {id, valid: true, saved: [], wouldSave: saved, checked, warnings,
      next: warnings.length ? 'Checks passed with warnings. Resolve each one, then run the same command without --check.' : 'Checks passed. Run the same command without --check to save.'}
  }
  getJob(readState(home), id, home)
  let result!: ReturnType<typeof recordAgentWork>
  const state = updateState(home, state => {
    const job = getJob(state, id, home)
    result = recordAgentWork(job, state.profile, raw)
    job.agent = result.agent
    job.updatedAt = result.agent.updatedAt
  })
  const job = getJob(state, id, home)
  const next = result.saved.some(name => name === 'resume' || name === 'letter') && ['saved', 'shortlisted'].includes(job.status)
    ? 'Show the drafts to the person. Once they approve, run openjobs track ' + id + ' prepared.'
    : job.agent?.fit?.decision === 'apply' && job.status === 'saved'
      ? 'If the person agrees, run openjobs track ' + id + ' shortlisted.'
      : 'Run openjobs show ' + id + ' to read the stored record.'
  return {id, valid: true, saved: result.saved, checked: result.checked, warnings: result.warnings, job: summary(job, state.profile), next}
}

function save(home: string, incoming: JobInput[]) {
  const jobs: Job[] = []
  let updated = 0
  const state = updateState(home, state => {
    const known = new Set(state.jobs.map(job => job.id))
    updated = addJobs(state, incoming).updated ?? 0
    jobs.push(...state.jobs.filter(job => !known.has(job.id)))
  })
  return {home, added: jobs.length, duplicates: incoming.length - jobs.length, ...(updated && {descriptionsAdded: updated}),
    total: state.jobs.length, jobs: jobs.map(job => summary(job, state.profile))}
}

// A search lists every job it matched, in the source's order, each marked new or already saved, so a repeat search
// still shows all of them. The same role in several cities is one job, saved once with every location.
function saveSearch(home: string, found: JobInput[] & {merged?: number}) {
  const incoming = collapseRoles(found)
  const merged = (found.merged ?? 0) + (incoming.merged ?? 0)
  let result: ReturnType<typeof addJobs> = {added: 0, duplicates: 0, landed: []}
  let known = new Set<string>()
  const state = updateState(home, state => {
    known = new Set(state.jobs.map(job => job.id))
    result = addJobs(state, incoming, {sameRole: true})
  })
  const byId = new Map(state.jobs.map(job => [job.id, job]))
  const jobs = [...new Set(result.landed)].flatMap(id => byId.has(id) ? [byId.get(id)!] : [])
  return {home, matched: jobs.length, added: result.added, duplicates: incoming.length - result.added,
    ...(result.updated && {descriptionsAdded: result.updated}), ...(merged && {merged}),
    total: state.jobs.length, jobs: jobs.map(job => ({...summary(job, state.profile), new: !known.has(job.id)}))}
}

async function profileCommand(command: string, args: string[], home: string) {
  const { flags, has } = options(args,
    ['resume', 'name', 'email', 'phone', 'keywords', 'location', 'min-salary'], ['remote', 'onsite', 'full'], 0, 0)
  const change: Partial<Profile> = {}
  if (flags.resume !== undefined) Object.assign(change, await resumeProfile(flags.resume))
  for (const key of ['name', 'email', 'phone', 'location'] as const) {
    if (flags[key] !== undefined) change[key] = flags[key].trim()
  }
  if (flags.keywords !== undefined) change.keywords = [...new Set(flags.keywords.split(',').map(word => word.trim()).filter(Boolean))]
  if (flags['min-salary'] !== undefined) change.minSalary = integer(flags['min-salary'], '--min-salary')
  if (has('remote') && has('onsite')) throw new Error('Choose --remote or --onsite.')
  if (has('remote') || has('onsite')) change.remote = has('remote')
  const state = command === 'init' || Object.keys(change).length ? updateState(home, state => {
    Object.assign(state.profile, change)
    rerank(state)
  }) : readState(home)
  const {resume, ...profile} = state.profile
  return { home, profile: has('full') ? state.profile : profile, resumeCharacters: resume.length, total: state.jobs.length,
    next: !resume && !profile.keywords.length ? 'Set up matching with openjobs init --resume FILE or openjobs profile --keywords "React,SQL".'
      : state.jobs.length ? 'Check inferred contact details. Use openjobs list for ranked jobs.'
      : 'Check your details, then run openjobs import jobs.csv or openjobs search "engineer".' }
}

async function demo(home: string) {
  const example = (file: string) => fileURLToPath(new URL('../examples/' + file, import.meta.url))
  const resume = await resumeProfile(example('resume.md'))
  const jobs = readJobs(example('jobs.csv'))
  const state = updateState(home, state => {
    if (state.jobs.length || Object.values(state.profile).some(value => Array.isArray(value) ? value.length : value)) {
      throw new Error('Demo needs an empty workspace. Use openjobs demo --home ./demo-data.')
    }
    Object.assign(state.profile, resume, { keywords: ['TypeScript', 'React', 'Node.js'], remote: true, minSalary: 150_000 })
    addJobs(state, jobs.map(job => ({...job, source: 'demo'})))
    const statuses = ['shortlisted', 'prepared', 'saved', 'interview', 'applied', 'saved', 'shortlisted', 'saved']
    state.jobs.forEach((job, i) => trackJob(job, statuses[i] ?? 'saved'))
  })
  return { home, demo: true, jobs: state.jobs.map(job => summary(job, state.profile)), total: state.jobs.length,
    next: 'Fictional jobs only. Use the same --home with openjobs list, openjobs prepare ID, or openjobs dashboard.' }
}

function importJobs(home: string, argv: string[]) {
  const { args, flags, has } = options(argv, ['title', 'company', 'description', 'location', 'salary-min', 'salary-max'], ['remote', 'skip-invalid'], 1, 1000)
  const [input] = args
  let incoming: JobInput[]
  const issues: ImportIssue[] = []
  if (/^\w+:\/\//i.test(input)) {
    if (has('skip-invalid')) throw new Error('Use --skip-invalid with CSV or text files only.')
    incoming = args.map(url => ({
      url, title: flags.title, company: flags.company, description: flags.description,
      location: flags.location, remote: has('remote') || undefined,
      salaryMin: integer(flags['salary-min'] ?? '0', '--salary-min'),
      salaryMax: integer(flags['salary-max'] ?? '0', '--salary-max'),
    }))
  } else {
    if (argv.length !== (has('skip-invalid') ? 2 : 1)) throw new Error('Import one file at a time. Supply job details inside the CSV.')
    incoming = readJobs(input, has('skip-invalid') ? issues : undefined)
  }
  return { ...save(home, incoming), skipped: issues.length, issues: issues.slice(0, 20) }
}

// A throwaway address gets no free searches (freeAllowance 0). Anyone else has used their free searches.
function outOfCredit(usage: Record<string, unknown> | undefined, env: string) {
  const boards = ' Company boards stay free: --source greenhouse, lever or ashby with --board NAME.'
  if (usage?.freeAllowance === 0) {
    return 'This account gets no free searches: free searches need a work or personal email, not a throwaway one. Sign in with another address, or buy credit. ' + buyCredit(env) + boards
  }
  const allowance = typeof usage?.freeAllowance === 'number' ? usage.freeAllowance + ' free searches are' : 'free searches are'
  return `Your ${allowance} used and there is no credit left. ${buyCredit(env)}` + boards
}

function stopReason(stop: SearchStop, env: string) {
  const what = stop.detailsSkipped ? `Stopped reading descriptions after ${stop.after} jobs` : `Stopped after ${stop.after} jobs`
  if (stop.status === 429) return `${what}: Tsenta's rate limit.${stop.retryAfterSeconds ? ` Retry in ${stop.retryAfterSeconds}s.` : ' Retry shortly.'} The jobs found are saved.`
  if (stop.code === 'out_of_credits') return `${what}: credit ran out. The jobs found are saved. ${buyCredit(env)}`
  return `${what}: Tsenta refused the rest (${stop.code}). The jobs found are saved.`
}

// Free applications are worth offering only beside a job Tsenta can apply to that has not been started.
function offerFor(jobs: Pick<Job, 'id' | 'canApply' | 'status'>[], left: number, env: string) {
  const ready = jobs.filter(job => job.canApply && ['saved', 'shortlisted', 'prepared'].includes(job.status))
  if (!left || !ready.length) return {}
  return {freeApplicationsLeft: left, offer: `You have ${freeApplicationsLeft(left)}. Want Tsenta to apply to ${ready.length === 1 ? 'the one it can here' : `one of the ${ready.length} it can here`}? ` +
    `Preview it with openjobs cloud apply ID --zip ZIP --resume FILE.pdf${liveFlag(env)} (outside the US, --country CC --postal-code CODE instead of --zip). Nothing is sent until you add --confirm.`}
}

const filters = ['status', 'min-score', 'limit', 'offset']

function selectJobs(home: string, flags: Record<string, string | undefined>, defaultLimit?: number) {
  if (flags.status !== undefined) validateStatus(flags.status)
  const score = integer(flags['min-score'] ?? '0', '--min-score', 0, 100)
  const state = readState(home)
  const all = state.jobs
  const jobs = all.filter(job => job.score >= score && (!flags.status || job.status === flags.status))
  const offset = integer(flags.offset ?? '0', '--offset')
  const limit = flags.limit === undefined ? defaultLimit ?? jobs.length : integer(flags.limit, '--limit', 1)
  return { workspaceTotal: all.length, total: jobs.length, jobs: jobs.slice(offset, offset + limit), profile: state.profile }
}

export async function localCommand(command: string, argv: string[], home: string) {
  switch (command) {
    case 'demo':
      options(argv, [], [], 0, 0)
      return demo(home)
    case 'init':
    case 'profile':
      return profileCommand(command, argv, home)
    case 'import':
      return importJobs(home, argv)
    case 'search': {
      const { args, flags, has } = options(argv, ['source', 'board', 'limit', ...catalogFilterOptions], ['details', 'can-apply', 'live', 'sandbox', 'remote', 'no-clearance', 'no-citizen-only'], 0, 1)
      const source = flags.source ?? 'tsenta'
      const limit = integer(flags.limit ?? '20', '--limit', 1, 100)
      if (source !== 'tsenta') {
        if (has('details') || has('can-apply') || has('live') || has('sandbox') || has('remote') || has('no-clearance') || has('no-citizen-only') || catalogFilterOptions.some(key => flags[key]))
          throw new Error('--details, --can-apply, --live, --sandbox, --remote, --country, --state, --city, --workplace, --seniority, --sponsorship, --days, --no-clearance and --no-citizen-only apply only to the Tsenta jobs database.')
        return {source, ...saveSearch(home, await searchFeed(source, flags.board ?? '', args[0] ?? '', limit))}
      }
      if (flags.board) throw new Error('--board applies to --source greenhouse, lever or ashby.')
      if (has('live') && has('sandbox')) throw new Error('Choose either --live or --sandbox.')
      const filters = catalogFilters(flags, has('remote'), has)
      const env = catalogEnvironment(home, has('live') ? 'live' : has('sandbox') ? 'sandbox' : undefined)
      const once = client(env, accountFor(home, env))
      const api = retrying(once)
      // While free searches remain, ask for one page of at most 50 jobs, which is what a free search returns.
      const before = await catalogUsage(api)
      const free = typeof before?.freeRemaining === 'number' && before.freeRemaining > 0
      const perSearch = typeof before?.freeJobsPerSearch === 'number' && before.freeJobsPerSearch > 0 ? before.freeJobsPerSearch : FREE_JOBS_PER_SEARCH
      const jobs = await searchCatalog(args[0] ?? '', free ? Math.min(limit, perSearch) : limit,
        { env, home, api, details: has('details'), canApply: has('can-apply'), singlePage: free, filters }).catch(error => {
        if (error?.cloudFailure?.code !== 'out_of_credits') throw error
        throw Object.assign(new Error(outOfCredit(before, env)), {code: 'out_of_credits', cloudFailure: error.cloudFailure})
      })
      const saved = saveSearch(home, jobs)
      const applicable = saved.jobs.some(job => job.canApply)
      const [usage, freeLeft] = await Promise.all([catalogUsage(api), applicable ? freeApplications(once) : 0])
      // Say the price when this search used the last of it, not only when the next one is refused.
      const empty = !jobs.stopped && usage?.plan === 'pay_as_you_go' && usage.remaining === 0
      // Without the posting text the keyword match sees only the title and listing tags, so a good fit can score near zero.
      const state = readState(home)
      const found = new Set(saved.jobs.map(job => job.id))
      const tags = new Set(jobs.map(job => job.description))
      // A job read with --details earlier keeps its posting text, so its description is not one of this search's tag lines.
      const tagsOnly = !has('details') && Boolean(state.profile.resume || state.profile.keywords.length) &&
        state.jobs.some(job => found.has(job.id) && tags.has(job.description))
      return {source, environment: env, ...saved, jobsUsage: usage, ...offerFor(saved.jobs, freeLeft, env),
        ...(tagsOnly && {scoreNote: 'Match scores used each job\'s title and listing tags, not the posting text. Add --details to score against it. After the free searches that counts each job twice.'}),
        ...(empty && {creditNeeded: 'No free searches or credit left in the Tsenta jobs database. ' + buyCredit(env)}),
        ...(free && limit > perSearch && {limited: `A free search returns up to ${perSearch} jobs.`}),
        ...(jobs.stopped && {stopped: jobs.stopped, stoppedReason: stopReason(jobs.stopped, env)})}
    }
    case 'list': {
      const { flags } = options(argv, filters, [], 0, 0)
      const { total, jobs, workspaceTotal, profile } = selectJobs(home, flags, 50)
      const next = workspaceTotal === 0 ? 'No jobs in this workspace. Check --home or OPENJOBS_HOME, or import a file with openjobs import jobs.csv.'
        : !jobs.length ? 'No matches on this page. Check your filters and offset.' : undefined
      return {home, total, workspaceTotal, jobs: jobs.map(job => summary(job, profile)), next}
    }
    case 'show': {
      const { args } = options(argv, [], [], 1, 1)
      const state = readState(home)
      const job = getJob(state, args[0], home)
      return job.agent ? {...job, agentStale: staleParts(job.agent, state.profile)} : job
    }
    case 'record':
      return recordCommand(argv, home)
    case 'track': {
      const { args, flags } = options(argv, ['notes'], [], 2, 2)
      getJob(readState(home), args[0], home)
      const state = updateState(home, state => trackJob(getJob(state, args[0], home), args[1], flags.notes))
      return getJob(state, args[0], home)
    }
    case 'prepare': {
      const { args, flags } = options(argv, ['out'], [], 1, 1)
      const state = readState(home)
      return prepare(getJob(state, args[0], home), state.profile, flags.out)
    }
    case 'export': {
      const { flags } = options(argv, ['format', 'out', ...filters], [], 0, 0)
      const format = flags.format ?? 'json'
      if (!['csv', 'json', 'text'].includes(format)) throw new Error('Use --format json, csv, or text.')
      if (format === 'text') flags.limit = String(integer(flags.limit ?? '5', '--limit', 1, 5))
      const { jobs: selected, profile } = selectJobs(home, flags)
      // Drafts can hold contact details. JSON export keeps the agent's summary; show ID prints the drafts.
      const jobs = format !== 'json' ? selected : selected.map(job => job.agent ? {...job, agent: agentSummary(job, profile)} as unknown as Job : job)
      const output = format === 'text' ? asText(jobs) : format === 'csv' ? asCsv(jobs) : JSON.stringify(jobs, null, 2) + '\n'
      if (!flags.out) return format === 'json' ? jobs : output
      writeNew(resolve(flags.out), output)
      return {file: resolve(flags.out), total: jobs.length, format}
    }
    case 'shortlist':
      throw new Error('To shortlist a job, run openjobs track ID shortlisted.')
    default:
      throw new Error('Unknown command. Run openjobs help.')
  }
}
