# Job Application API for Developers | Tsenta

Send a job posting's URL and a candidate's details. Tsenta fills and submits the application on supported company career sites, and sends you any question it can't answer. Built for job products, AI agents, placement firms and workforce programs that apply for the people they serve. Your candidates never need a Tsenta account.

[Get an API key](https://platform.tsenta.com/developer/signup). Use Google or verify your email to create an organization. 25 free applications. No card needed.

Read the docs: https://docs.tsenta.com/api/introduction/

Give this to your coding agent:

```text
Set up the Tsenta API in this project with https://openjobs.sh/api/SKILL.md
```

It works in Claude Code, Codex, Cursor and any agent that reads the web.

[Browser-free API setup](https://docs.tsenta.com/api/agent-access.md) covers email verification, API keys and sending the buyer a checkout link.

## The numbers

- 98% success rate. The most reliable way to apply.
- 30s median to fill and submit, across every ATS. The fastest out there.
- 3M jobs to search and apply to. Or send any job URL you already have.
- $0.06 per submitted application. The cheapest out there.

## Apply with one request

```ts
import { Tsenta } from "@tsenta/sdk"

const tsenta = new Tsenta()

await tsenta.applications.create({
  externalUserId: "member_123",
  jobUrl: "https://careers.example.com/jobs/4821",
  candidate: {
    firstName: "Jordan",
    lastName: "Lee",
    email: "jordan.lee@apply.example.com",
    phone: "+13125550123",
    zip: "60616",
    resumeUrl: "https://files.example.com/jordan.pdf",
  },
})
```

```py
from tsenta import Tsenta

tsenta = Tsenta()

tsenta.applications.create({
    "externalUserId": "member_123",
    "jobUrl": "https://careers.example.com/jobs/4821",
    "candidate": {
        "firstName": "Jordan",
        "lastName": "Lee",
        "email": "jordan.lee@apply.example.com",
        "phone": "+13125550123",
        "zip": "60616",
        "resumeUrl": "https://files.example.com/jordan.pdf",
    },
})
```

```sh
curl https://api.tsenta.com/api/v1/partner/applications \
  -H "Authorization: Bearer $TSENTA_PARTNER_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{
    "externalUserId": "member_123",
    "jobUrl": "https://careers.example.com/jobs/4821",
    "candidate": {
      "firstName": "Jordan",
      "lastName": "Lee",
      "email": "jordan.lee@apply.example.com",
      "phone": "+13125550123",
      "zip": "60616",
      "resumeUrl": "https://files.example.com/jordan.pdf"
    }
  }'
```

## Your coding agent can do the integration.

Paste one line. It asks what it needs once, works in the sandbox, and stops before anything reaches a real employer.

### Agent skill

A setup runbook for Claude Code, Codex, Cursor and other agents. It asks you what it needs once and keeps your key out of the chat.

```sh
npx skills add https://openjobs.sh --skill tsenta-api
```

### Docs MCP server

Your agent searches and reads every guide while it works. No key needed.

```sh
claude mcp add --transport http tsenta-docs https://docs.tsenta.com/mcp
```

### SDKs

Typed clients for TypeScript, Python and Go that retry safely and verify webhooks.

```sh
npm install @tsenta/sdk
pip install tsenta
go get github.com/tsenta/tsenta-go
```

## Filling the form is the easy part.

CAPTCHAs, logins, emailed codes and odd questions are where applications get stuck. Tsenta handles them, and asks you when it should.

### It takes care of the CAPTCHA.

Tsenta handles CAPTCHAs end to end. There's no solver to buy or wire in, and nothing for your user to click.

### It signs up, so your user doesn't.

When a career site wants an account, Tsenta makes one and reads the emailed code or link, from a Tsenta inbox, the candidate's Gmail or a mailbox you host.

### It asks instead of guessing.

A question the candidate's details don't answer comes back to you with its choices. Send the answer and the application carries on.

### It waits for a yes, if you want one.

Turn on review and Tsenta stops at the filled form. Your team or your user edits it, approves it, or rejects it and gets the credit back.

### It tells you what happened.

Every status change is posted to your URL, signed with HMAC-SHA256 and retried for up to 24 hours.

### Résumé tailoring

Ask for it on an application and Tsenta tailors the résumé to the job before it applies.

### Cover letters

Send your own for free, or have Tsenta write one where the form takes it.

### Job search

Search 3 million jobs by title, place, salary and visa sponsorship, then apply to a result.

## Cheaper than running your own.

An apply bot in production needs everything on this bill, plus someone to fix it each time a career site changes. With Tsenta there's nothing to manage.

- Cloud browsers: included
- Proxies: included
- CAPTCHA solving: included
- Inboxes for emailed codes: included
- AI to answer the questions: included
- Retries and monitoring: included
- Fixes when a career site changes: included

Per submitted application: $0.06. Failed applications are refunded.

## Pay when it's submitted.

Six cents for each application that goes through. No subscription and no seats.

### Tsenta API

Prepaid credit, in US dollars.

- $0.06 per submitted application
- +$0.06 for résumé tailoring, charged only when it's used
- +$0.03 for a cover letter we write, charged only when it's used
- $5 per 1,000 jobs from job search, after the first 100 free searches

A failed application is refunded, and so is one you reject at review. 25 free applications. No card needed.

Buy prepaid credit by card, starting at $5. For an invoice or volume pricing, write to founders@tsenta.com.

## Before you build

### How long does an application take?

The median is 30 seconds to fill and submit, across every ATS. Systems with accounts and many pages take a minute or two. An application can also wait a few minutes in line before its form opens.

### What happens when one fails?

You get a failed event with the reason, and the credit goes back to your balance. An application counts as sent only when its status is SUBMITTED.

### Do my users need a Tsenta account?

No. You send their details with your own ID for them, and they stay inside your product.

### Can I try it without applying to a real job?

Yes. A sandbox key runs the whole flow on sample jobs, screening question and webhooks included, and nothing reaches an employer.

### Is there anything Tsenta won't apply to?

Apply only with each candidate's permission for each employer. Tsenta never applies to a recruiting agency, staffing firm or job board.

## Your first 25 applications are free.

No card needed. Start in the sandbox and go live when you're ready.
