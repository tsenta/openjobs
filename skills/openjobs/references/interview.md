# Prepare for an interview

Use this for a job that is shortlisted, prepared, applied or at interview, or when the person asks. Read the posting with `openjobs show ID --json`, the stored fit if there is one (`agent.fit`), and the résumé from `openjobs profile --full --json`.

## What to write

Write Markdown with these sections, and record it as `interview.text`.

1. **What they will judge.** Three to five points from the posting: the must haves and the problems the role exists to solve.
2. **Likely questions.** Eight to twelve, each tied to a requirement: some on the core skills, some behavioral, at least one on each important gap, and one or two on why this company and role.
3. **Stories to tell.** Three to five stories from the résumé, each matched to the questions it answers, laid out as situation, what the person did, and the result. Use only what the résumé says. Where a story needs detail the résumé lacks, leave a prompt for the person, such as "[In your words: what made this hard?]". Never fill it in yourself.
4. **Answering the gaps.** For each gap, a frame for an honest answer: say what they have not done, the nearest thing they have done, and how they would get up to speed.
5. **Questions to ask them.** Four to six questions specific to this posting, about the work, the team and how success is measured.

Facts about the company that are not in the posting need a source. If you look something up, cite where it came from. Otherwise leave it out or mark it as something to check.

## Practice

Offer a mock interview. Ask one question at a time and wait for the answer. Give feedback on structure, evidence and length, and point to résumé facts the person could use. Do not script answers with experience they did not describe.

## Record it

`claims` is optional here. Include one for each story so the check covers the quotes you used.

```json
{
  "interview": {
    "text": "## What they will judge\n- ...\n\n## Likely questions\n1. ...",
    "claims": [{"claim": "Story: speeding up the PostgreSQL-backed API", "evidence": "cut response time by 35%"}]
  }
}
```

Run `openjobs record ID prep.json --check --json`, then without `--check`.
