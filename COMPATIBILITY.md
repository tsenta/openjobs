# Agent compatibility

OpenJobs works through a local command, machine-readable output and an optional HTTPS API. It makes no model calls: the agent reads the `--json` output, does the evaluation and writing, and stores results with `openjobs record`. An agent needs access to a private workspace and permission to run commands. A read-only web fetcher can read a guide, but cannot run the CLI.

| Client | How to use it |
| --- | --- |
| Codex | In a checkout, use AGENTS.md. In a consumer project run `openjobs skill install codex` and put `openjobs` on PATH. |
| Claude Code | In a checkout, CLAUDE.md imports the workflow. For another project run `openjobs skill install claude` and use `/openjobs`. |
| Cursor | Run `openjobs skill install cursor` in your project. |
| OpenClaw | Install the binary in the execution environment. Run `openjobs skill install openclaw` from the OpenClaw workspace. Start a new session and check `openclaw skills list`. Sandboxed tool environments need the binary and files inside the sandbox. |
| Muse | If the account offers a private execution environment, use the CLI or a custom HTTPS connector with the Developer and partner contracts. Respect the platform's own confirmation prompts. |
| Instinct | Share a redacted shortlist or plain-text job links by private message. If the client has an authorized HTTP tool it can follow the Developer guide. A messaging-only client needs a separate runner for execution. |

## Try a task

> Use OpenJobs in a fresh demo workspace. Evaluate the top two roles by keyword match and record your evaluations. Shortlist the stronger one, write a tailored résumé and cover letter, record them and export a CSV. Keep it offline and stop before applying.

For messaging assistants such as Instinct, generate a compact handoff with `openjobs export --format text --status shortlisted --limit 3`. Inspect the text before sharing it. Include only the title, company, canonical posting URL, relevant match evidence, open question and next action. Omit private contact details and credentials. An assistant with authorized mailbox access can receive a sign-in email, but must be able to pipe the proof privately to use the CLI. Never forward sign-in links through chat.

## Developer accounts and personal accounts

Use the [Developer API](https://docs.tsenta.com/api/agent-access/) for organization keys and partner billing. [Personal Agent Protocol discovery](https://tsenta.com/.well-known/poppy.json) and [Tsenta's personal MCP server](https://github.com/tsenta/tsenta-mcp) are for an individual's Tsenta account and have their own consent requirements. Keep those identities separate.

These are integration instructions. This project does not claim a native marketplace listing or endorsement. [Muse connector rules](https://platform.muse.ai/docs) require review and completion of supported tasks, including checkout when offered. The OpenJobs payment flow deliberately hands card entry to the buyer. [Instinct](https://instinct.com/) describes texting, calling, browser and [connected inbox access](https://instinct.com/privacy-policy). Its public materials do not establish support for installing this CLI. See [OpenClaw skills](https://docs.openclaw.ai/tools/skills) for the loader and workspace rules.
