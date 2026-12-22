import { STATUSES } from './types.ts'
import { sources } from './feeds.ts'
import { recordHelp } from './agent.ts'

const profile = '[--resume FILE.pdf|FILE.txt|FILE.md] [--name TEXT] [--email ADDRESS] [--phone NUMBER] [--keywords CSV] [--remote|--onsite] [--location TEXT] [--min-salary USD]'

const filters = '[--status STATUS] [--min-score 0..100] [--limit N] [--offset N]'

const commands = {
  init: [profile, 'Create a local profile. Existing fields are preserved unless supplied. Check inferred contact details.'],
  demo: ['', 'Load an offline fictional profile and eight jobs into an empty workspace.'],
  profile: [profile + ' [--full]', 'View or update the local profile. Add --full to include the résumé text.'],
  import: ['FILE.csv|FILE.txt|URL... [--skip-invalid] [--title TEXT] [--company TEXT] [--location TEXT] [--description TEXT] [--remote] [--salary-min USD] [--salary-max USD]', 'Save jobs locally. Direct URLs are bookmarked without fetching. CSV requires a url column. Add --skip-invalid to import valid rows and report the first 20 bad lines. Malformed CSV syntax stops the import.'],
  search: ['QUERY [--source NAME] [--board SLUG] [--limit 1..100] [--details] [--can-apply] [--country CC] [--state NAME] [--city NAME] [--remote|--workplace remote|hybrid|onsite] [--seniority TEXT] [--sponsorship sponsors|case_by_case|no_sponsorship] [--days 1..30] [--no-clearance] [--no-citizen-only] [--live|--sandbox]', 'Search jobs and save results. In the Tsenta jobs database QUERY matches part of a job title, so use title words such as "software engineer", not short fragments such as "AI". Narrow with --country US, --remote, --seniority entry and --days (posted within, 7 by default) before spending searches. --no-clearance leaves out jobs that require a security clearance or a US Public Trust check, and --no-citizen-only leaves out US-citizen-only jobs. --details reads the posting text, and fills it in for jobs already saved. Search lists every job it matched, each marked new or already saved, and saves the same role posted in several cities once, with every location. A rate limited or timed out request is tried again by itself, up to 3 times. The default source is the Tsenta jobs database: run openjobs login once, or set TSENTA_PARTNER_KEY. Every signed-in account gets 100 free searches of up to 50 jobs each, then $5 per 1,000 jobs from credit, up to 300 jobs a search. Throwaway email addresses get no free searches. Buy credit with openjobs cloud checkout --dollars 5 --live. After the free searches each job returned counts once, and --details counts one more to read its description. --can-apply returns only jobs Tsenta can apply to. Greenhouse, Lever and Ashby search one company without a key and require --board. Only the source, query and board leave this computer.'],
  list: [filters, 'Rank up to 50 roles by default with the offline keyword match: overlap between the posting and your profile and résumé. JSON total counts matches before pagination. workspaceTotal counts all jobs. The keyword match is a pre-filter, not a judgment of fit. A recorded agent evaluation shows beside it.'],
  show: ['ID', 'View one job, including its description, match reasons and notes.'],
  track: ['ID STATUS [--notes TEXT]', 'Update the local tracker only. Supplied notes replace previous notes.'],
  record: ['ID FILE.json|- [--check] | ID --clear', 'Store your own AI agent\'s fit evaluation, tailored résumé, cover letter or interview prep for a job, so list, show and the dashboard display them. OpenJobs makes no model calls. Each evidence quote must appear in the résumé and each number written in digits in a résumé or letter must too, or nothing is saved. Unknown names are listed as warnings. The checks cannot tell whether a draft says more than its quotes. --check validates without saving. --clear removes the record.'],
  verify: ['[ID...] [--status STATUS]', 'Check whether saved jobs are still open on the employer\'s own job board, before you spend an application on them. Each job gets live, gone, reposted (this link is closed but the board has an open posting with the same title) or unknown, with the reason. By default checks jobs that are saved, shortlisted or prepared. Reads each Greenhouse, Lever or Ashby board once, however many of its jobs you saved, and each SmartRecruiters or Workday posting by its ID. Any other employer page is judged by its HTTP status, the schema.org JobPosting it publishes, or a closed-posting notice. Workday and plain pages are not documented APIs, so read their result as a hint, and sites behind bot protection report unknown. LinkedIn, Indeed and similar job boards are not checked. Only each posting\'s link and board name leave this computer. A failed request is reported as unknown, never as gone.'],
  prepare: ['ID [--out DIR]', 'Return drafts, résumé evidence and interview prompts. With --out, write Markdown files in DIR/ID and return null for resume, letter and description. No application is sent.'],
  export: ['[--format json|csv|text] [--out FILE] ' + filters, 'Export the tracker without the profile. JSON keeps only the agent\'s score, decision and which drafts exist. Use show ID for the drafts. Text shares at most five summaries and withholds ambiguous links. Review before sharing. Never overwrites an existing file.'],
  dashboard: ['[--port N]', 'Start the local dashboard. Open the printed URL in your browser.'],
  skill: ['install codex|claude|cursor|openclaw', 'Install OpenJobs instructions in the current agent workspace. Keeps existing edits.'],
  login: ['[EMAIL] | EMAIL --send | EMAIL --verify --accept-terms [--organization NAME] [--key-name NAME] < link [--sandbox]', 'Sign in to Tsenta in one step: an emailed link, the terms, an organization if you have none, and a saved key. Every signed-in account gets 100 free searches of up to 50 jobs each, then $5 per 1,000 jobs from credit, up to 300 jobs a search. Throwaway email addresses get no free searches. In a terminal it asks each question. An agent runs --send, then pipes the emailed link to --verify, adding --accept-terms only with the person\'s permission. A verified session finishes without a new link. Live by default.'],
  cloud: ['help', 'Use optional Tsenta-hosted services. Run openjobs cloud help for all operations.'],
  help: ['[COMMAND]', 'Show usage. Add --json for a machine-readable command index.'],
}

export function help(command?: string) {
  if (command && !Object.hasOwn(commands, command)) throw new Error('Unknown command. Run openjobs help.')
  const entries = Object.entries(commands).filter(([key]) => !command || key === command)
  return {
    usage: 'openjobs [--home PATH] [--json] <command> [options]',
    global: 'Local data lives in OPENJOBS_HOME or ~/.openjobs. Use --home to isolate projects.',
    commands: Object.fromEntries(entries.map(([name, [args, description]]) => [name, {
      usage: ('openjobs ' + name + ' ' + args).trim(), description, ...(name === 'record' && command === 'record' ? recordHelp : {}),
    }])),
    sources, statuses: STATUSES,
    examples: [
      'openjobs demo --home ./demo-data',
      'openjobs init --resume resume.pdf --keywords "React,TypeScript" --remote',
      'openjobs import jobs.csv',
      'openjobs login',
      'openjobs search "product engineer" --limit 10',
      'openjobs list --json',
      'openjobs record JOB_ID fit.json --check',
    ],
  }
}
