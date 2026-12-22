# OpenJobs

![The OpenJobs dashboard with demo jobs on a board and an agent's recorded fit for one job: score 88, apply, with résumé quotes and one gap](docs/hero.png)

**Your AI agent finds jobs, judges fit, writes the materials, and can actually submit the application.**

[openjobs.sh](https://openjobs.sh)

![OpenJobs in a terminal: the demo, a ranked list, and a search of one company's Greenhouse board](docs/demo.gif)

OpenJobs gives the agent you already use (Claude Code, Codex, Cursor or OpenClaw) your résumé, a job list and a tracker on your computer. With a Tsenta account it can also hand an application to Tsenta's hosted service, which fills in the employer's form and submits it, with no browser running on your machine. Searching the Tsenta jobs database and applying through Tsenta need a Tsenta account (`openjobs login`): it comes with 100 free searches and up to 25 free applications for one candidate, then jobs cost $5 per 1,000 and applications $0.06 each from credit. Everything else, including company board search and the tracker, is free and needs no account.

## What only OpenJobs does: hosted submission

Tsenta's [application API](https://docs.tsenta.com/api/apply/) does the part an agent cannot do alone. The hosted service is separate from this MIT-licensed project.

- **It checks before it sends.** `openjobs cloud check URL` asks Tsenta whether it can apply to a posting. A job board's own page, an unsupported application system or a staffing agency is refused before anything is created or charged.
- **It handles employer accounts.** On sites that make every candidate create an account first, such as Workday, iCIMS, SuccessFactors and UKG Pro, Tsenta creates the account with the candidate's email and confirms it.
- **It reads verification codes.** Tsenta reads the codes and links employers send from a mail source you choose: a private Tsenta inbox, the candidate's own Gmail, or your mailbox API. `openjobs cloud mailbox` sets it up, and a live application waits until one is ready.
- **You review before it submits.** By default the application stops at the filled form and nothing goes to the employer until you approve. Some systems, Workday among them, cannot pause for review. OpenJobs then stops instead of switching review off.
- **It asks instead of guessing.** Questions Tsenta cannot answer from the candidate's details come back to you, and `openjobs cloud status` reports each application's state.

Tsenta does not publish a fixed list of supported systems, so check each posting with `cloud check`. See the [Cloud guide](CLOUD.md).

## Free and paid

| What | Cost | Notes |
| --- | --- | --- |
| Profile from a résumé (PDF, Markdown or text) | Free, no account | Stays in a private folder on your computer. |
| Import jobs from a CSV, a file of links or a URL | Free, no account | A URL alone is a bookmark and is never fetched. |
| Keyword match | Free, no account | Counts words shared by the posting and your profile and résumé. It is not AI and cannot predict hiring. |
| Tracker, export and local dashboard | Free, no account | Statuses, notes, CSV, JSON and a private board in your browser. |
| Template drafts (`openjobs prepare`) | Free, no account | An offline starting point built from your résumé lines. |
| Greenhouse, Lever and Ashby board search | Free, no account | One company's public board per search. |
| Check a saved job is still open (`openjobs verify`) | Free, no account | Reads the employer's own job board. Sends only each posting's link and board name. |
| AI help through your own agent | Free, no account | Fit evaluation, a tailored résumé, a cover letter and interview prep, written by your agent on your own model plan. OpenJobs makes no model calls. |
| Tsenta jobs database search | Tsenta account (`openjobs login`) | Postings from many employers, classified by role, seniority, location, pay and sponsorship. Every signed-in account gets 100 free searches of up to 50 jobs each, then $5 per 1,000 jobs from credit, up to 300 jobs a search. Throwaway email addresses get no free searches. See [Jobs database](https://docs.tsenta.com/api/jobs-database/). |
| Submitting applications | Tsenta account, then prepaid credit | 25 free standard applications for one candidate on an eligible live organization. After that, $0.06 per standard application at the standard rate, charged only when it is submitted. Your rate is on your account's Overview page. Add-ons cost extra: Tsenta tailoring the résumé or writing the cover letter. A letter you send, such as one your agent wrote, is free. Top-ups are $5 to $5,000 before tax, by card. See [Credits and billing](https://docs.tsenta.com/api/credits/). |

The trial starts with the first accepted application, must begin within 14 days of signup and lasts 14 days. Each candidate can use it once. Buying credit keeps the free applications you have left, and they go first. Prices and terms are Tsenta's and can change: the [pricing page](https://docs.tsenta.com/api/credits/) is current.

## Try the demo

Use Node 24 (minimum 22.18).

```sh
npm install -g @tsenta/openjobs
openjobs demo --home ./demo-data
openjobs list --home ./demo-data --limit 3
openjobs dashboard --home ./demo-data
```

Or run it once without installing: `npx @tsenta/openjobs demo --home ./demo-data`.

From a source checkout, use Bun to install dependencies and compile the CLI.

```sh
bun install --frozen-lockfile
bun run build
node dist/cli.js demo --home ./demo-data
node dist/cli.js list --home ./demo-data --json
node dist/cli.js dashboard --home ./demo-data
```

The demo creates a fictional profile and eight jobs in an empty folder. Some demo jobs are already shortlisted, prepared, or applied so you can explore the full board. Keep the dashboard URL private. The source checkout includes the examples directly. With an npm install find them in the package's `examples/` folder. Open the URL printed by the dashboard command on this computer. Press Ctrl+C to stop it. Every step is also available from the terminal.

In a project with a local installation (`npm install @tsenta/openjobs`), replace `openjobs` below with `npx openjobs`. From source, use `node dist/cli.js`.

## Your first shortlist

Use a private directory outside your repository. Keep separate homes for different candidates and for practice.

```sh
export OPENJOBS_HOME="$HOME/.openjobs"
openjobs init --resume ./resume.pdf --keywords "TypeScript,React,SQL" --remote
openjobs profile
openjobs import ./jobs.csv
openjobs list --limit 5
```

Check the inferred fields with `profile`. Use `profile --name "Riley Chen"` to correct a value. Text PDFs, Markdown and plain text work. Scans need OCR first. Import a CSV with a `url` column (see [example](examples/jobs.csv)), a text file of links, or a URL with `--title`, `--company` and `--description`. A URL alone is a bookmark and is never fetched automatically.

### Find more jobs

```sh
openjobs login
openjobs search "software engineer" --limit 10
openjobs search "data scientist" --limit 10 --details
openjobs search "product designer" --limit 10 --can-apply
openjobs search "engineer" --source greenhouse --board stripe --limit 10
openjobs list --min-score 50 --json
```

The default source is the Tsenta jobs database: active postings from many employers, classified by role, seniority, location, pay and visa sponsorship. Sign in once with `openjobs login`, which emails you a link, asks you to accept the terms and saves a key, or set `TSENTA_PARTNER_KEY` (see [Cloud commands](CLOUD.md)). Every signed-in account gets 100 free searches of up to 50 jobs each, then $5 per 1,000 jobs from credit, up to 300 jobs a search. Throwaway email addresses get no free searches. It uses the live key when this workspace has one, else the sandbox key; choose with `--live` or `--sandbox`. After the free searches, each job returned counts once, and `--details` counts one more per job to read the full description, which improves matching. `--can-apply` returns only jobs Tsenta can apply to, which `openjobs list` marks with "Tsenta can apply". Search lists every job it matched, each marked new or already saved, and counts the same role posted in several cities once, with every location. Without a key, the Greenhouse, Lever and Ashby public feeds search one company by its board slug. Search sends only the search terms and board, never your résumé or profile. Respect each publisher's terms and rate limits. Check the original posting before relying on pay, location or opening status.

### Prepare and track

Substitute a real job ID from your list for `JOB_ID`.

```sh
openjobs show JOB_ID
openjobs track JOB_ID shortlisted --notes "Check timezone overlap"
openjobs prepare JOB_ID --out ./private-drafts
openjobs export --format csv --status shortlisted --out ./shortlist.csv
openjobs export --format text --limit 3
```

The keyword match describes word overlap with your preferences and résumé. It cannot predict hiring odds. Inspect the evidence before using a draft. `prepare` produces editable template Markdown and leaves the tracker status unchanged. Use `openjobs track JOB_ID prepared` once you finish editing. For an evaluated fit, a tailored résumé, a letter and interview prep, use your agent as described below.

### Check a posting is still open

```sh
openjobs verify
openjobs verify JOB_ID --json
```

`verify` checks each saved, shortlisted or prepared job on the employer's own system and marks it live, gone, reposted (this link is closed but the board has an open posting with the same title, which can also be the same role in another city) or unknown, with the reason. It reads each Greenhouse, Lever or Ashby board once, each SmartRecruiters or Workday posting by its ID, and any other job page by its status, its schema.org `JobPosting` data or a closed notice. Workday and plain pages are not documented APIs, so treat their result as a hint. Sites behind bot protection, including some Workday tenants, refuse the check and report unknown; OpenJobs does not try to get past them. LinkedIn, Indeed and similar job boards are not checked: save the employer's own link. A failed request is reported as unknown, never as gone. Run it before you spend an application.

## AI help through your own agent

OpenJobs does the bookkeeping. Your agent does the thinking, on your own model plan. Install the skill from your agent workspace with the binary on PATH.

```sh
openjobs skill install codex
openjobs skill install claude
openjobs skill install cursor
openjobs skill install openclaw
```

Each command installs project-local instructions and guides, keeps your edits, and upgrades an unedited copy from an earlier release. Start a new session to load them. See [the skill](skills/openjobs/SKILL.md) and [compatibility](COMPATIBILITY.md). The agent then:

1. **Pre-filters with the keyword match** to choose which postings to read.
2. **Judges fit for each job**: what would rule it out, each requirement against your résumé with quotes, a score from 0 to 100, apply or skip, the reasons and the gaps ([guide](skills/openjobs/references/evaluate.md)).
3. **Tailors your résumé and writes a cover letter** for a job you pick ([guide](skills/openjobs/references/tailor.md)).
4. **Prepares you for the interview**: likely questions, stories from your résumé, honest answers for the gaps, and a mock interview ([guide](skills/openjobs/references/interview.md)).

It stores the results with `openjobs record JOB_ID FILE.json`, so `list`, `show` and the dashboard display them beside the keyword match. Every claim must come from your résumé. The agent keeps a list pairing each statement about you with the exact résumé text behind it, and rereads each draft against your résumé. `record` then refuses to save when a quoted line is not in your résumé, or when a résumé or letter states a number in digits that your résumé does not, and it warns about names that appear in neither your résumé nor the posting. `--check` runs those checks without saving. They are a safety net, not proof: they cannot tell whether a sentence says more than your résumé does, so read every draft before you send it.

Try it in a checkout:

> Using OpenJobs, load an offline demo in a new private folder. Evaluate the top three jobs by keyword match and record your evaluations. Shortlist the strongest, write a tailored résumé and cover letter, and record them. Stop before contacting anyone.

Use `openjobs help --json`, `openjobs help record --json` and `openjobs cloud help --json` to discover commands. Results go to stdout. Errors go to stderr with a nonzero exit code.

## Apply with Tsenta

[Cloud guide](CLOUD.md) · [Application API](https://docs.tsenta.com/api/apply/) · [Pricing](https://docs.tsenta.com/api/credits/)

An authorized agent can verify a mailbox, create an organization, provision a key and manage an application over HTTPS. The default is sandbox. Use `--live` explicitly for each live operation. Preview first and get the candidate's permission. A live draft can share information with an employer. Review mode stops before final submission. Never retry a review refusal by switching it off without authorization. Send a letter your agent wrote and you approved with `--letter FILE.txt`. A buyer completes any card payment through a hosted link.

## Privacy and development

Local files include your résumé, tracker, notes, your agent's records and exports. Keep them in a private folder on an encrypted disk. Your assistant's data policy still applies to anything it reads. Never commit your workspace, private links or credentials. Public feed queries, `verify` checks and cloud actions leave the machine. Only use them with permission.

Run `bun run typecheck`, `bun run test` and `bun run build` before contributing. See [Contributing](CONTRIBUTING.md) and the [MIT license](LICENSE).
