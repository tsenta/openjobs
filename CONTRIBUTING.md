# Contributing to OpenJobs

Use Node.js 24 and Bun. Start with an empty local directory for test data. Use only synthetic candidate details, example.invalid URLs and mocked responses in tests.

```sh
bun install --frozen-lockfile
bun run typecheck
bun run test
bun run build
node dist/cli.js demo --home ./demo-data
node dist/cli.js list --home ./demo-data --json
```

Keep personal data, private links, application identifiers, cloud account files and the generated `dist` directory out of contributions. Local commands must work without credentials. Never submit an application, send email or create a payment in tests. OpenJobs makes no model calls and ships no model keys. Judgment belongs to the person's agent through the skill in `skills/openjobs` and `openjobs record`.

## Add a public job feed

1. Confirm the publisher allows this use and document its attribution, query limits and geographic coverage.
2. Add one entry to the `feeds` registry in `src/feeds.ts`. Use a fixed publisher HTTPS endpoint. Keep company board names as validated slugs. Do not send profile, résumé, notes, account or tracker data to the publisher.
3. Return an array from `listings` and map each item to a `JobInput`. Preserve the original listing URL. Use plain text, a real employer name if available and the source's explicit remote flag where possible. Salary fields are whole annual USD. Leave them unknown when the source uses a different unit, currency or pay period.
4. Exercise the mapper with synthetic rows and a mocked request in `tests/local.test.ts`. Check missing fields and empty results. Reuse the request timeout, response cap and duplicate handling.
5. Add a usage example and update the source help. Include attribution in the CLI and dashboard when required.

Example for a fictional public company feed, using a synthetic response shaped like `{ "jobs": [{ "title": "Engineer", "link": "https://example.invalid/jobs/123" }] }`.

```ts
example: {
  boardRequired: true,
  endpoint: board => 'https://example.invalid/boards/' + board,
  listings: response => object(response).jobs,
  map: (row, board) => ({
    title: text(row.title), url: text(row.link), company: board,
    description: plain(row.description),
  }),
},
```

## Check a new hiring system in verify

`openjobs verify` lives in `src/verify.ts`. A whole-board system (Greenhouse, Lever, Ashby) goes in `boards`: one read answers every saved job on that board and shows reposts. A system that is read one posting at a time (SmartRecruiters, Workday) gets its own small function.

1. Recognise its links in `locate()`. Accept only HTTPS, validate board names with `BOARD_SLUG` and posting IDs with a strict pattern, and fall back to `page` for anything else.
2. Read it with `readPublic` so the timeout and size cap apply. Send only the posting's link, board name and ID.
3. Call a posting gone only when the system answered and the posting is missing or closed. A timeout, a 403, a 429, a 5xx or an unexpected response throws, which reports unknown. Give every result a reason a person can check.
4. Test it in `tests/verify.test.ts` with synthetic responses and a mocked request: live, gone, missing board, failure and malformed links.

## Adjust the keyword match

The keyword match in `src/jobs.ts` ranks evidence. It is a pre-filter for the person's own agent, not an AI judgment, so keep it fast, offline and explainable. Only configured signals count toward the denominator.

| Signal | Maximum points |
| --- | ---: |
| Target phrases present in title or description | 40 |
| Shared words in résumé and posting | 35 |
| Remote arrangement when requested | 15 |
| Preferred location mentioned in the listing | 15 |
| Salary floor met | 10 |

Each signal contributes up to its maximum. A salary range that reaches the minimum earns half the salary points. The total is normalized to 100. Missing data can lower the score, and a high score cannot confirm eligibility. When changing the matcher, include counterexamples and preserve the human-readable reasons. Do not infer protected characteristics.

## Check the package locally

Run `npm pack` and inspect the archive. Install the resulting file into an empty folder and use `node_modules/.bin/openjobs` to repeat the offline demo. Verify that the dashboard, license, skills and guides are included. Never publish packages as part of testing.

## Release

Releases publish from GitHub Actions, never from a laptop. Bump `version` in `package.json` on `main`, then push a matching tag: `git tag v0.1.2 && git push origin v0.1.2`. The [Publish workflow](.github/workflows/publish.yml) checks that the tag matches, runs the type check and tests, and publishes to npm with trusted publishing, so no npm token is stored anywhere. A version can be published only once.
