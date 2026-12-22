---
name: tsenta-api
description: Integrate the Tsenta API, which applies to jobs for a product's users and candidates. Send a job posting's URL and a candidate's details, and Tsenta fills and submits the application on supported company career sites. Use when a developer asks to add job applications, auto apply, job search or the Tsenta SDK to their product. Covers the sandbox key, the TypeScript, Python and Go SDKs, a first sandbox application, webhooks and going live.
---

# Tsenta API

Tsenta applies to jobs for the people a product serves. Your code sends a job posting's URL and a candidate's details, Tsenta fills and submits the application on supported company career sites, and sends back any question it can't answer. You are setting it up in this project. Work in the sandbox, where nothing reaches a real employer, until the person tells you to go live.

## Ask once, before you start

Ask these together in one message, then wait for the answers:

1. Which server code should call Tsenta. The SDKs cover TypeScript (Node.js 20 or later), Python 3.9 or later and Go 1.24 or later. Other languages use HTTP.
2. Whether they already have a Tsenta organization and a sandbox key in the server environment.
3. Where webhooks should arrive: a public HTTPS URL, or none for now.

## Rules

- Never ask for, display, log or commit an API key. The key lives in the server environment as `TSENTA_PARTNER_KEY`. If someone pastes a key into the chat, tell them to revoke it and create a new one.
- Use a sandbox key, which starts with `sk_test_`, until the person says to go live. If the key starts with `sk_live_` and they have not said so, stop and ask.
- Call Tsenta from server code only, never from a browser or a mobile app.
- Ask before sending any application, even in the sandbox.
- Apply only with each candidate's permission, for each employer. Tsenta never applies to a recruiting agency, staffing firm or job board.
- An application has gone through only when its status is `SUBMITTED`.

## 1. Get a sandbox key

The simplest way is for the person to do it. Ask them to:

1. Open https://platform.tsenta.com/developer/signup, sign in with Google or a verified email link, choose **Sandbox** and create their organization.
2. Create a key on https://platform.tsenta.com/developer/keys. It starts with `sk_test_`.
3. Put it in the server environment as `TSENTA_PARTNER_KEY`, for example in a git-ignored `.env`, outside this chat.

If they have given you access to an inbox and permission to accept the terms, you can sign up without a browser instead: https://docs.tsenta.com/api/agent-access.md.

## 2. Install the SDK and check the connection

Follow https://docs.tsenta.com/sdks/quickstart.md: it has the install command and current version for each language, and a read-only balance check. Use the project's package manager. A balance of 0 is a successful answer for a new organization.

## 3. Send a sandbox application

Follow https://docs.tsenta.com/sdks/applications.md. A new sandbox organization has no credit: the person buys test credit with a test card on the Sandbox overview, which never charges real money, or writes to founders@tsenta.com. Send a sample job from the guide with a fictional candidate, answer the sandbox's screening question with `yes`, and check that the status reaches `SUBMITTED`.

## 4. Webhooks

Every status change is posted to the person's endpoint, signed with HMAC-SHA256 and retried for up to 24 hours. They register the endpoint on https://platform.tsenta.com/developer/webhooks and keep the signing secret in the server environment. Verify each event's signature with the SDK's webhook helper (https://docs.tsenta.com/api/sdks.md, under Webhooks) before you act on it. The events and their order: https://docs.tsenta.com/api/webhooks.md.

## 5. Go live, when the person asks

- They create a live key, which starts with `sk_live_`, in Developer mode and replace the sandbox key.
- A live organization made in Developer mode gets a free trial of 25 standard applications for one candidate, with no card. It starts within 14 days of signup and lasts 14 days from the first application. Buying credit keeps the free applications that are left. Check `applicationTrial` in the usage response. After that, they buy prepaid credit by card, from $5: $0.06 per submitted application, +$0.06 for résumé tailoring, charged only when it's used, +$0.03 for a cover letter we write, charged only when it's used, $5 per 1,000 jobs from job search, after the first 100 free searches. A failed application is refunded, and so is one you reject at review.
- Keep review before submit on while they check the first live applications: https://docs.tsenta.com/api/review-before-submit.md.
- Go through the go-live checklist in https://docs.tsenta.com/agent-setup.md.

## More

- Everything an agent needs to integrate, in one file: https://docs.tsenta.com/agent-setup.md
- Every docs page as markdown: https://docs.tsenta.com/llms.txt
- Docs MCP server, no key needed: https://docs.tsenta.com/mcp
- The API's OpenAPI document: https://docs.tsenta.com/partner-openapi.json
- About the API: https://openjobs.sh/api.md
- Questions: founders@tsenta.com
