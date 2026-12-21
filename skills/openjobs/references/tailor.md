# Tailor a résumé and write a cover letter

Write materials only for a job the person wants to pursue. Judge fit first with [evaluate.md](evaluate.md) if `openjobs show ID --json` has no `agent.fit`: you need its list of requirements, what the résumé meets, and the gaps.

Before you write, ask the person about anything you would need that the résumé does not say. Their answer has to go into their résumé file, followed by `openjobs init --resume FILE`, before `openjobs record` accepts a claim built on it.

## The résumé

- Start from the person's résumé, not a template. Keep every employer, title, date, school and degree exactly as written. Never add a role, title, degree or certification.
- Put the bullets that answer the posting's must haves first within each role. Shorten or drop bullets that do not help this application.
- Open with a two or three line summary built only from résumé facts, aimed at this role.
- List only skills the résumé shows, in the order the posting cares about them. Use the posting's name for a tool only when the résumé shows the same tool.
- Keep each number exactly as the résumé states it. Add no new number, and never round one.
- Write from what the person did. Do not paste the posting back: avoid any run of five or more words taken from the posting, apart from names, job titles and lists of tools. A recruiter notices their own sentences.
- Keep it no longer than the original. Use plain Markdown that applicant tracking systems read well: headings and bullets, no tables, columns or images.
- Copy contact details from the résumé into the file, but do not repeat them in chat.

## The cover letter

- Plain text, 200 to 350 words, three or four short paragraphs, signed with the person's name from the profile.
- Open with the role and one specific reason this job appeals, taken from the posting: the product, the problem, or the team. Skip flattery.
- In the middle, answer two or three of the posting's must haves, each with one concrete example from the résumé, and its number when the résumé has one.
- For an important gap, either leave it out or name the nearest real experience plainly. Never claim it.
- Close with an invitation to talk. Leave out salary, visa or availability unless the person asks you to include them.
- Avoid stock phrases such as "I am writing to express my interest", "passionate", "team player", "fast-paced environment" and "hit the ground running". Say something only this person could say.

## Check before you record

1. Build the claims list for each draft: every statement about the person, with the exact résumé text that supports it as `evidence`, at least three words long. The interview prep may omit claims, but the résumé and letter need at least one.
2. Delete or soften each statement that has no quote.
3. Run `openjobs record ID drafts.json --check --json`. It fails on a quote missing from the résumé and on a number written in digits that the résumé does not contain, and warns about names found in neither the résumé nor the posting. Fix each problem, resolve each warning, and run it again.
4. The check cannot see a sentence you left off the claims list, a number written as a word, or a claim that says more than its quote. Read every sentence of both drafts against the résumé as a skeptical recruiter would, and cut back anything the résumé does not say.
5. Show the person both drafts and tell them which gaps you left out and why. Record with `openjobs record ID drafts.json` once the check passes. Run `openjobs track ID prepared` only after the person says they approve, never in the same turn you wrote the drafts.

```json
{
  "resume": {
    "text": "# Riley Chen\n\n## Summary\nProduct engineer who builds TypeScript and React interfaces and Node.js APIs...",
    "claims": [
      {"claim": "Builds TypeScript and React interfaces", "evidence": "Built a TypeScript dashboard and reusable React components"},
      {"claim": "Cut API response time by 35%", "evidence": "Designed a Node.js API backed by PostgreSQL and cut response time by 35%."}
    ]
  },
  "letter": {
    "text": "Dear Daybreak hiring team,\n\n...",
    "claims": [{"claim": "Designed a Node.js API on PostgreSQL", "evidence": "Designed a Node.js API backed by PostgreSQL"}]
  }
}
```
