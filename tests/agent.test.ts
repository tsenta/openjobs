import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentSummary, knownWords, numbers, quoted, plain, recordAgentWork, staleParts, unknownNames } from '../src/agent.ts'
import type { Job, Profile } from '../src/types.ts'

const resume = [
  '# Sam Rivera', 'sam@example.invalid | +1 202 555 0199',
  '- Built a “customer” portal in React and TypeScript for 1,200 users.',
  '- Cut cloud costs by 18% with Terraform.',
  '- Helped with on-call for a payments API.',
].join('\n')
const profile: Profile = {name: 'Sam Rivera', email: '', phone: '', resume, resumePath: '', keywords: [], location: '', remote: true, minSalary: 0}
const job = {id: 'abc123abc123', title: 'Senior Engineer', company: 'Web3 Works', description: 'Lead a team of 6 engineers.'} as Job
const fit = {score: 72, decision: 'apply', reasons: ['React and TypeScript match'], strengths: [{requirement: 'React', evidence: 'Built a "customer" portal in React and TypeScript'}], gaps: []}

test('quotes match the résumé as whole words, ignoring case, quotes, bullets and end punctuation', () => {
  const text = plain(resume)
  assert.ok(quoted(text, 'built a "customer" portal in react'))
  assert.ok(quoted(text, '* Cut cloud costs by 18% with Terraform.'))
  assert.ok(quoted(text, 'cut   cloud\ncosts'))
  assert.ok(!quoted(text, 'ut cloud cost'))
  assert.ok(!quoted(text, 'Led on-call for a payments API'))
  assert.ok(!quoted(text, '...'))
})

test('numbers ignore thousands separators and keep decimals', () => {
  assert.deepEqual([...numbers('Grew to $1,200,000 (3.5x) in 2024, up 40%.')], ['1200000', '3.5', '2024', '40'])
  assert.ok(numbers(resume).has('1200'))
})

test('a record with grounded quotes and numbers is saved with a résumé version', () => {
  const raw = JSON.stringify({
    by: 'Test agent', fit,
    resume: {text: '# Sam Rivera\n- Built a React and TypeScript portal for 1200 users\n- Cut cloud costs by 18%', claims: [{claim: '1,200 users', evidence: 'for 1,200 users'}]},
    letter: {text: 'Dear Web3 Works team,\nI cut cloud costs by 18% with Terraform.', claims: [{claim: 'Cut costs', evidence: 'Cut cloud costs by 18% with Terraform'}]},
    interview: {text: 'Practice: tell us about the first 90 days.'},
  })
  const result = recordAgentWork(job, profile, raw, '2026-12-21T00:00:00.000Z')
  assert.deepEqual(result.saved, ['fit', 'resume', 'letter', 'interview'])
  assert.equal(result.checked.quotes, 3)
  assert.equal(result.agent.by, 'Test agent')
  assert.equal(result.agent.fit?.decision, 'apply')
  // The interview may hold practice numbers. A résumé or letter may not.
  assert.equal(result.agent.interview?.claims.length, 0)
  const summary = agentSummary({...job, agent: result.agent}, profile)
  assert.deepEqual(summary, {score: 72, decision: 'apply', drafts: ['resume', 'letter', 'interview'], stale: false, updatedAt: '2026-12-21T00:00:00.000Z'})
  assert.equal(agentSummary({...job, agent: result.agent}, {...profile, resume: resume + '\nNew line'})?.stale, true)
})

test('invented quotes, numbers and inflated claims are rejected with every problem listed', () => {
  const raw = JSON.stringify({
    fit: {...fit, strengths: [{requirement: 'Leadership', evidence: 'Led on-call for a payments API'}]},
    letter: {text: 'I led a team of 6 and cut costs by 25%.', claims: [{claim: 'Led a team', evidence: 'Led a team of engineers'}]},
  })
  assert.throws(() => recordAgentWork(job, profile, raw), (error: Error & {problems: string[], code: string}) => {
    assert.equal(error.code, 'invalid_record')
    assert.deepEqual(error.problems, [
      'fit.strengths[0] quotes text that is not in the résumé: "Led on-call for a payments API".',
      'letter.claims[0] quotes text that is not in the résumé: "Led a team of engineers".',
      'letter.text states the number 6, which the résumé does not.',
      'letter.text states the number 25, which the résumé does not.',
    ])
    return true
  })
})

test('numbers from the job title and company name are allowed', () => {
  const raw = JSON.stringify({letter: {text: 'Dear Web3 Works team,', claims: [{claim: 'Payments', evidence: 'for a payments API'}]}})
  assert.deepEqual(recordAgentWork(job, profile, raw).saved, ['letter'])
  // Numbers in the posting are the employer's, not the candidate's.
  assert.throws(() => recordAgentWork(job, profile, JSON.stringify({letter: {text: 'I can lead 6 engineers.', claims: [{claim: 'x', evidence: 'for a payments API'}]}})), /number 6/)
})

test('the record shape is strict and bounded', () => {
  const bad = [
    ['not json', /valid JSON/],
    ['[]', /JSON object/],
    ['{}', /at least one/],
    [JSON.stringify({fit, extra: 1}), /unknown fields: extra/],
    [JSON.stringify({fit: {...fit, score: 101}}), /0 to 100/],
    [JSON.stringify({fit: {...fit, score: 70.5}}), /0 to 100/],
    [JSON.stringify({fit: {...fit, decision: 'maybe'}}), /apply or skip/],
    [JSON.stringify({fit: {...fit, reasons: []}}), /at least one/],
    [JSON.stringify({resume: {text: 'Cut cloud costs'}}), /resume.claims must be a list/],
    [JSON.stringify({letter: {text: 'x'.repeat(8001), claims: [{claim: 'a', evidence: 'for a payments API'}]}}), /longer than 8000/],
    [JSON.stringify({letter: {text: ' ', claims: []}}), /must not be empty/],
  ] as const
  for (const [raw, error] of bad) assert.throws(() => recordAgentWork(job, profile, raw), error, raw.slice(0, 60))
  assert.throws(() => recordAgentWork(job, {...profile, resume: ''}, JSON.stringify({fit})), /Add a résumé first/)
  // A one-word quote proves nothing about the sentence it supports.
  assert.throws(() => recordAgentWork(job, profile, JSON.stringify({letter: {text: 'Staff engineer.', claims: [{claim: 'Senior', evidence: 'I'}]}})), /fewer than 3 words/)
})

test('a new record replaces the parts it names and keeps the rest', () => {
  const first = recordAgentWork(job, profile, JSON.stringify({fit, letter: {text: 'Hello', claims: [{claim: 'a', evidence: 'for a payments API'}]}}))
  const next = recordAgentWork({...job, agent: first.agent}, profile, JSON.stringify({fit: {...fit, score: 40, decision: 'skip'}}))
  assert.equal(next.agent.fit?.score, 40)
  assert.equal(next.agent.letter?.text, 'Hello')
})

test('a quote taken from a negated phrase does not count, and format characters in the résumé are ignored', () => {
  const text = plain('I did not lead the migration. Led develop\u00ADment of the billing service.')
  assert.ok(!quoted(text, 'lead the migration'))
  assert.ok(quoted(text, 'did not lead the migration'))
  assert.ok(quoted(text, 'Led development of the billing service'))
  assert.deepEqual([...numbers('In 2020,2021 and 1,200,000')], ['2020', '2021', '1200000'])
})

test('names found in neither the résumé nor the posting are warnings, not refusals', () => {
  const raw = JSON.stringify({letter: {
    text: 'Dear Web3 Works team,\n\nI built a customer portal in React at Google. PhD holder. AWS certified, and I know TypeScript.',
    claims: [{claim: 'Portal', evidence: 'portal in React and TypeScript'}],
  }})
  const result = recordAgentWork(job, profile, raw)
  assert.deepEqual(result.warnings, ['letter.text names Google, PhD, AWS, found in neither the résumé nor the posting. Remove each one the person cannot back up.'])
  const known = knownWords(resume + ' Senior Engineer at Web3 Works. Uses Node.js and PostgreSQL.')
  assert.deepEqual(unknownNames('Sam Rivera\n- Senior Engineer at Web3 Works, on a PostgreSQL-backed Node.js API (React/TypeScript).', known), [])
  assert.deepEqual(unknownNames('Shipped it at Google-scale on Kubernetes.', known), ['Google-scale', 'Kubernetes'])
})

test('each part keeps the résumé version it was checked against', () => {
  const first = recordAgentWork(job, profile, JSON.stringify({letter: {text: 'Hello', claims: [{claim: 'a', evidence: 'for a payments API'}]}}))
  const changed = {...profile, resume: resume + '\n- Wrote runbooks for the payments API.'}
  assert.deepEqual(staleParts(first.agent, changed), ['letter'])
  // Recording a fresh fit does not make the older letter look current.
  const next = recordAgentWork({...job, agent: first.agent}, changed, JSON.stringify({fit}))
  assert.deepEqual(staleParts(next.agent, changed), ['letter'])
  assert.equal(agentSummary({...job, agent: next.agent}, changed)?.stale, true)
  assert.equal(next.agent.by, undefined)
})
