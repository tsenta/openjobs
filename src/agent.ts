import { createHash } from 'node:crypto'
import type { AgentDraft, AgentFit, AgentRecord, Job, Profile } from './types.ts'

// OpenJobs never calls a model. The person's own agent does the judgment work and
// stores its results here. This file only checks shape, size and grounding: every
// quote must appear in the résumé, and every number in a résumé or letter must too.

const DECISIONS = ['apply', 'skip'] as const
const DOCUMENTS = ['resume', 'letter', 'interview'] as const
type Document = typeof DOCUMENTS[number]
const TEXT_LIMITS: Record<Document, number> = {resume: 20_000, letter: 8_000, interview: 20_000}

class RecordError extends Error {
  code = 'invalid_record'
  problems: string[]
  constructor(message: string, problems: string[] = []) {
    super(message + (problems.length ? ' ' + problems.slice(0, 5).join(' ') + (problems.length > 5 ? ' And ' + (problems.length - 5) + ' more.' : '') : ''))
    this.problems = problems
  }
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RecordError(label + ' must be a JSON object.')
  return value as Record<string, unknown>
}

function only(value: Record<string, unknown>, keys: string[], label: string) {
  const extra = Object.keys(value).filter(key => !keys.includes(key))
  if (extra.length) throw new RecordError(label + ' has unknown fields: ' + extra.join(', ') + '. Run openjobs help record --json.')
}

function text(value: unknown, label: string, max: number, required = true) {
  if (value === undefined && !required) return ''
  if (typeof value !== 'string') throw new RecordError(label + ' must be text.')
  const clean = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f\p{Cf}]/gu, '').trim()
  if (required && !clean) throw new RecordError(label + ' must not be empty.')
  if (clean.length > max) throw new RecordError(label + ' is longer than ' + max + ' characters.')
  return clean
}

function list<T>(value: unknown, label: string, max: number, item: (entry: unknown, label: string) => T, required = false): T[] {
  if (value === undefined && !required) return []
  if (!Array.isArray(value) || (required && !value.length)) throw new RecordError(label + ' must be a list' + (required ? ' with at least one entry.' : '.'))
  if (value.length > max) throw new RecordError(label + ' can have at most ' + max + ' entries.')
  return value.map((entry, i) => item(entry, label + '[' + i + ']'))
}

function evidence(entry: unknown, label: string, name: 'requirement' | 'claim') {
  const value = object(entry, label)
  only(value, [name, 'evidence'], label)
  return {[name]: text(value[name], label + '.' + name, 500), evidence: text(value.evidence, label + '.evidence', 1_000)}
}

function parseFit(value: unknown): AgentFit {
  const fit = object(value, 'fit')
  only(fit, ['score', 'decision', 'reasons', 'strengths', 'gaps'], 'fit')
  const score = fit.score
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 100) throw new RecordError('fit.score must be a whole number from 0 to 100.')
  if (!DECISIONS.some(decision => decision === fit.decision)) throw new RecordError('fit.decision must be apply or skip.')
  return {
    score, decision: fit.decision as AgentFit['decision'],
    reasons: list(fit.reasons, 'fit.reasons', 8, (entry, label) => text(entry, label, 500), true),
    strengths: list(fit.strengths, 'fit.strengths', 15, (entry, label) => evidence(entry, label, 'requirement') as AgentFit['strengths'][number]),
    gaps: list(fit.gaps, 'fit.gaps', 15, (entry, label) => {
      const gap = object(entry, label)
      only(gap, ['requirement', 'note'], label)
      return {requirement: text(gap.requirement, label + '.requirement', 500), note: text(gap.note, label + '.note', 500, false)}
    }),
  }
}

function parseDraft(value: unknown, name: Document): AgentDraft {
  const draft = object(value, name)
  only(draft, ['text', 'claims'], name)
  return {
    text: text(draft.text, name + '.text', TEXT_LIMITS[name]),
    // Interview prep can hold practice questions with no claim in them.
    claims: list(draft.claims, name + '.claims', 80, (entry, label) => evidence(entry, label, 'claim') as AgentDraft['claims'][number], name !== 'interview'),
  }
}

// Compare words, not formatting: case, curly quotes, dashes, bullets and Markdown marks are ignored.
export function plain(value: string) {
  return ' ' + value.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, '')
    .replace(/[\u2018\u2019\u201b\u2032]/g, "'").replace(/[\u201c\u201d\u201f\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[*_`#>•·▪●◦]+/g, ' ')
    .replace(/\s+/g, ' ').trim() + ' '
}

// A quote must appear in the résumé as whole words. End punctuation on the quote is ignored.
export function quoted(resume: string, quote: string) {
  const needle = plain(quote).trim().replace(/[.,;:!?]+$/, '')
  if (!/[\p{L}\p{N}]/u.test(needle)) return false
  for (let at = resume.indexOf(needle); at !== -1; at = resume.indexOf(needle, at + 1)) {
    const before = resume[at - 1] ?? ' '
    const after = resume[at + needle.length] ?? ' '
    // "lead the migration" taken from "did not lead the migration" reverses its meaning.
    const negated = /\b(?:not|never|no|without|n't)\s*$/.test(resume.slice(Math.max(0, at - 12), at))
    if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after) && !negated) return true
  }
  return false
}

const MIN_QUOTE_WORDS = 3

// Whole numbers and decimals, without thousands separators: "$1,200" and "1200" match, "30%" matches "30".
export function numbers(value: string) {
  return new Set([...value.normalize('NFKC').matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)].map(match => match[0].replaceAll(',', '')))
}

export function resumeVersion(profile: Profile) {
  return createHash('sha256').update(profile.resume).digest('hex').slice(0, 12)
}

// Capitalized words that look like names (employers, schools, tools) and appear in neither the résumé
// nor the posting. A heuristic, so it warns instead of refusing. The first word of a sentence counts
// only when it has a second capital or a digit, as in "PhD" or "AWS".
const edges = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}+#]+$/gu

// Words of the résumé and posting, whole and split at dots, hyphens and slashes: "Node.js", "node", "js".
export function knownWords(text: string) {
  const words = new Set<string>()
  for (const raw of plain(text).split(' ')) {
    const word = raw.replace(edges, '').replace(/['’]s$/, '')
    if (!word) continue
    words.add(word)
    for (const part of word.split(/[-/.]/)) if (part) words.add(part)
  }
  return words
}

export function unknownNames(text: string, known: Set<string>) {
  const found = new Set<string>()
  for (const line of text.split('\n')) {
    const words = line.replace(/^\s*(?:#+|[-*•]|\d+[.)])\s*/, '').split(/\s+/)
    words.forEach((raw, i) => {
      const word = raw.replace(edges, '').replace(/['’]s$/, '')
      if (!/^\p{Lu}/u.test(word) || /^I(?:['’].*)?$/.test(word)) return
      const opensSentence = i === 0 || /[.!?:]["”’)]*$/.test(words[i - 1] ?? '')
      if (opensSentence && !/^\p{Lu}.*[\p{Lu}\p{N}]/u.test(word)) return
      // In "PostgreSQL-backed" only the capitalized part is a name to check.
      const names = word.split(/[-/.]/).filter(part => /^\p{Lu}/u.test(part))
      if (!known.has(plain(word).trim()) && !names.every(part => known.has(plain(part).trim()))) found.add(word)
    })
  }
  return [...found]
}

function ground(input: {fit?: AgentFit, drafts: Partial<Record<Document, AgentDraft>>}, job: Job, profile: Profile) {
  const resume = plain(profile.resume)
  const known = numbers(profile.resume + ' ' + job.title + ' ' + job.company)
  const context = knownWords([profile.resume, profile.name, job.title, job.company, job.description, job.location].join(' '))
  const problems: string[] = []
  const warnings: string[] = []
  let quotes = 0
  const check = (quote: string, where: string) => {
    quotes++
    if (plain(quote).trim().split(' ').length < MIN_QUOTE_WORDS) {
      problems.push(where + ' quotes fewer than ' + MIN_QUOTE_WORDS + ' words: "' + quote.slice(0, 80) + '". Quote the whole résumé phrase.')
    } else if (!quoted(resume, quote)) problems.push(where + ' quotes text that is not in the résumé: "' + quote.slice(0, 80) + '".')
  }
  input.fit?.strengths.forEach((item, i) => check(item.evidence, 'fit.strengths[' + i + ']'))
  let checkedNumbers = 0
  for (const name of DOCUMENTS) {
    const draft = input.drafts[name]
    if (!draft) continue
    draft.claims.forEach((item, i) => check(item.evidence, name + '.claims[' + i + ']'))
    if (name === 'interview') continue
    // A number the résumé never states is the most common invented fact. Reject it outright.
    for (const value of numbers(draft.text)) {
      checkedNumbers++
      if (!known.has(value)) problems.push(name + '.text states the number ' + value + ', which the résumé does not.')
    }
    const names = unknownNames(draft.text, context)
    if (names.length) warnings.push(name + '.text names ' + names.slice(0, 10).join(', ') + ', found in neither the résumé nor the posting. Remove each one the person cannot back up.')
  }
  return {problems, warnings, quotes, numbers: checkedNumbers}
}

export function parseRecord(raw: string) {
  let value: unknown
  try { value = JSON.parse(raw) } catch { throw new RecordError('The record is not valid JSON. Run openjobs help record --json for its shape.') }
  const record = object(value, 'The record')
  only(record, ['fit', 'resume', 'letter', 'interview', 'by'], 'The record')
  const fit = record.fit === undefined ? undefined : parseFit(record.fit)
  const drafts: Partial<Record<Document, AgentDraft>> = {}
  for (const name of DOCUMENTS) if (record[name] !== undefined) drafts[name] = parseDraft(record[name], name)
  if (!fit && !Object.keys(drafts).length) throw new RecordError('Include at least one of fit, resume, letter or interview.')
  const by = text(record.by, 'by', 60, false)
  return {fit, drafts, by}
}

// Validate and merge one record into a job. Throws with every grounding problem found.
export function recordAgentWork(job: Job, profile: Profile, raw: string, now = new Date().toISOString()) {
  if (!profile.resume) throw new RecordError('Add a résumé first with openjobs init --resume FILE, so claims can be checked against it.')
  const input = parseRecord(raw)
  const checked = ground(input, job, profile)
  if (checked.problems.length) {
    throw new RecordError('Nothing was saved. Remove or fix each unsupported claim, then record again.', checked.problems)
  }
  // Each part remembers the résumé it was checked against, so keeping an older part keeps its staleness.
  const version = resumeVersion(profile)
  const agent: AgentRecord = {...job.agent, updatedAt: now}
  if (input.by) agent.by = input.by
  else delete agent.by
  if (input.fit) agent.fit = {...input.fit, resumeVersion: version}
  for (const [name, draft] of Object.entries(input.drafts)) agent[name as Document] = {...draft, resumeVersion: version}
  return {
    agent, saved: [...(input.fit ? ['fit'] : []), ...Object.keys(input.drafts)],
    checked: {quotes: checked.quotes, numbers: checked.numbers}, warnings: checked.warnings,
  }
}

export function staleParts(agent: AgentRecord, profile: Profile) {
  const version = resumeVersion(profile)
  return (['fit', ...DOCUMENTS] as const).filter(name => agent[name] && agent[name].resumeVersion !== version)
}

// The compact form used by list, export and the dashboard card.
export function agentSummary(job: Job, profile: Profile) {
  const agent = job.agent
  if (!agent) return undefined
  return {
    score: agent.fit?.score, decision: agent.fit?.decision,
    drafts: DOCUMENTS.filter(name => agent[name]),
    stale: staleParts(agent, profile).length > 0, updatedAt: agent.updatedAt,
  }
}

export const recordHelp = {
  input: {
    by: 'Optional label for the agent, such as "Claude Code". Replaced on every record.',
    fit: {
      score: '0 to 100, your judgment of fit',
      decision: 'apply or skip',
      reasons: ['Why apply or skip, one point per entry'],
      strengths: [{requirement: 'What the posting asks for', evidence: 'An exact quote from the résumé'}],
      gaps: [{requirement: 'What the posting asks for', note: 'What is missing or unconfirmed'}],
    },
    resume: {text: 'The tailored résumé in Markdown', claims: [{claim: 'A statement in the draft', evidence: 'The exact résumé quote it rests on'}]},
    letter: {text: 'The cover letter in plain text', claims: [{claim: 'A statement in the letter', evidence: 'The exact résumé quote it rests on'}]},
    interview: {text: 'Interview prep in Markdown', claims: '[optional, same shape]'},
  },
  merge: 'A part you include replaces the stored one. Parts you leave out are kept. Each part is marked stale when the résumé changes after it was checked.',
  limits: {
    record: '200,000 characters', 'resume.text': '20,000 characters', 'letter.text': '8,000 characters', 'interview.text': '20,000 characters',
    claims: '80 per draft', 'fit.reasons': '1 to 8', 'fit.strengths': 15, 'fit.gaps': 15, evidence: 'at least 3 words, up to 1,000 characters',
  },
  checks: [
    'Every evidence quote must appear in the stored résumé as whole words, ignoring case, spacing, quotes and Markdown marks, and not right after "not", "never", "no" or "without".',
    'Every number written in digits in resume.text and letter.text must appear in the résumé, the job title or the company name. Numbers written as words are not checked.',
    'A failed check saves nothing and lists each problem.',
    'Capitalized names in resume.text and letter.text found in neither the résumé nor the posting are listed as warnings. They do not block saving.',
    'Nothing checks that the claims cover every statement in a draft, or that a claim says no more than its quote. Read every draft.',
  ],
}
