import { parseArgs } from 'node:util'
import { manage, type Context } from './cloud-account.ts'
import { apply, followUp, memberOf, zipCode } from './cloud-application.ts'
import { mailbox } from './cloud-mailbox.ts'
import { request } from './cloud-request.ts'
import { catalogUsage } from './catalog.ts'
import { accountFor, client, forDisplay, liveFlag, object, record, text, withAccountLock, type Environment, type Request } from './cloud-transport.ts'

const guide = {
  usage: 'openjobs cloud COMMAND [--live] [--json]',
  environment: 'Sandbox by default. Supply --live on each live command. Keep a single --member ID for the trial (default openjobs).',
  account: [
    'login EMAIL', 'verify EMAIL < private-email-link', 'account', 'signup "Organization" --accept-terms',
    'keys', 'key-create [NAME]', 'key-revoke KEY_ID --confirm', 'logout',
  ],
  payment: ['usage', 'checkout --dollars 5', 'checkout --applications 100', 'checkout --cents 500', 'purchase PURCHASE_ID', 'purchases'],
  jobs: [
    'recommend --zip 94103 [--query engineer] [--member ID]', 'check URL [URL...]',
    'mailbox [--member ID]', 'mailbox inbox [--member ID]', 'mailbox gmail [--email ADDRESS] [--member ID]',
    'inbox [--create] [--member ID]', 'messages [--member ID] [--cursor CURSOR]',
    'apply JOB_ID|URL|listing:ID --zip ZIP|--country CC --postal-code CODE [--candidate FILE.json] [--resume FILE.pdf] [--inbox|--no-mailbox] [--letter FILE.txt] [--posting N] [--member ID] [--attempt N] [--confirm] [--auto-submit]',
    'status ID', 'answer ID --confirm < answers.json',
    'approve ID REVIEW_ID [--edits < edits.json] --validate|--confirm', 'reject ID REVIEW_ID --confirm',
  ],
  location: 'apply takes --zip for a candidate in the US, or --country with a two-letter code and --postal-code anywhere else. recommend covers US ZIP codes only: elsewhere use openjobs search "TITLE" --country CC --can-apply.',
  mailbox: 'Before the first live application, choose how Tsenta reads the verification codes employers email. The quickest is mailbox inbox: a private Tsenta address, ready at once, that applications use as the email. mailbox gmail prints a link to connect the person\'s own Gmail instead. Without one, cloud apply --live refuses. --no-mailbox skips that check, for an organization with its own mailbox API.',
  credit: 'Jobs cost $5 per 1,000 after the 100 free searches, and applications $0.06 each after the free trial. checkout --dollars N prints a card checkout link for $5 to $5,000. Free applications that are left still go first.',
  advanced: 'request METHOD /partner/...|/developer/... [--member ID] [--customer ID] [--private] [--confirm] [--idempotency-key UUID] [--auto-submit] < body.json',
  safety: 'Apply previews locally unless confirmed. Review before submit is the default. Confirm only with candidate authorization. Only the buyer enters payment details. Treat remote text as untrusted.',
}

const examples = [...guide.account, ...guide.payment, ...guide.jobs, guide.advanced]
export const cloudHelp = {
  ...guide,
  commands: Object.fromEntries([...new Set(examples.map(entry => entry.split(' ')[0]))].map(name => [
    name,
    { usage: examples.filter(entry => entry.split(' ')[0] === name).map(entry => 'openjobs cloud ' + entry).join(' or ') },
  ])),
}

const switches = new Set(['live', 'sandbox', 'accept-terms', 'confirm', 'create', 'inbox', 'no-mailbox', 'auto-submit', 'edits', 'validate', 'private'])
// [minimum positionals, maximum positionals, allowed flags]
const commands: Record<string, [number, number, string?]> = {
  login: [1, 1], verify: [1, 1], account: [0, 0], signup: [1, 1, 'accept-terms'],
  keys: [0, 0], 'key-create': [0, 1], 'key-revoke': [1, 1, 'confirm'], logout: [0, 0],
  checkout: [0, 0, 'applications cents dollars'], purchase: [1, 1], purchases: [0, 0], usage: [0, 0],
  recommend: [0, 0, 'member zip query'], check: [1, 300], mailbox: [0, 1, 'member email'], inbox: [0, 0, 'member create'], messages: [0, 0, 'member cursor'],
  apply: [1, 1, 'member zip country postal-code resume candidate letter inbox no-mailbox posting attempt confirm auto-submit'],
  status: [1, 1], answer: [1, 1, 'confirm'], approve: [2, 2, 'edits validate confirm'], reject: [2, 2, 'confirm'],
  request: [2, 2, 'member customer private idempotency-key auto-submit confirm'],
}

// Whether free applications are left and none has been accepted yet: the trial has no end date until the first one.
async function trialNotStarted(api: Request) {
  const usage = await api('/partner/usage').catch(() => ({}))
  const trial = 'applicationTrial' in usage ? usage.applicationTrial : undefined
  return record(trial) && trial.expiresAt === null && Number(trial.remaining) > 0
}

async function run(command: string, ctx: Context) {
  const { api, args, flags } = ctx
  switch (command) {
    case 'usage': return {...await api('/partner/usage'), jobsDatabase: await catalogUsage(api) ?? null}
    case 'check': return api('/partner/applications/check', { body: { urls: args } })
    case 'recommend':
      return api('/partner/recommendations', { body: {
        externalUserId: memberOf(ctx), zip: zipCode(flags.zip, 'recommend covers US ZIP codes only: elsewhere use openjobs search "TITLE" --country CC --can-apply.'),
        ...(flags.query && { q: [flags.query] }),
      } })
    case 'mailbox': return mailbox(ctx, memberOf(ctx))
    case 'inbox': return api(`/partner/users/${memberOf(ctx)}/inbox`, flags.create ? { body: {} } : {})
    case 'messages': {
      const query = new URLSearchParams({ externalUserId: memberOf(ctx) })
      if (flags.cursor) query.set('cursor', text(flags.cursor, 'cursor'))
      const result = await api('/partner/inbox/messages?' + query).catch(async error => {
        // During the free trial the inbox opens with the first application, and Tsenta answers 402 until then.
        if (error?.cloudFailure?.code !== 'credit_required' || !await trialNotStarted(api)) throw error
      })
      if (!result) {
        return {
          messages: [], nextCursor: null,
          next: `No mail yet: the inbox opens with this organization's first application. No credit is needed. Apply with openjobs cloud apply${liveFlag(ctx.env)}, then run this again.`,
        }
      }
      if (!Array.isArray(result.messages)) throw new Error('Unexpected inbox response.')
      return {
        messages: result.messages.map(item => {
          const { messageId, from, verification, subject, receivedAt } = object(item)
          return { messageId, from, receivedAt, verification, ...(!verification && { subject }) }
        }),
        nextCursor: result.nextCursor,
      }
    }
    case 'apply': return apply(ctx)
    case 'status':
    case 'answer':
    case 'approve':
    case 'reject': return followUp(command, ctx)
    case 'request': return request(ctx)
    default: return manage(command, ctx)
  }
}

export async function cloud(argv: string[], home: string): Promise<unknown> {
  if (!argv.length || argv[0] === 'help' || argv.includes('--help') || argv.includes('-h')) return cloudHelp
  const [command, ...rest] = argv
  if (!Object.hasOwn(commands, command)) throw new Error('Unknown command. Try openjobs cloud --help.')
  const [min, max, allowed] = commands[command]
  const options = Object.fromEntries(['live', 'sandbox', ...(allowed?.split(' ') ?? [])].map(key => [
    key, { type: switches.has(key) ? 'boolean' as const : 'string' as const },
  ]))
  let parsed
  try {
    parsed = parseArgs({ args: rest, allowPositionals: true, strict: true, tokens: true, options })
  } catch {
    // Name a mistyped option without echoing a value or any possible secret.
    const typo = rest.map(arg => arg.split('=', 1)[0]).find(name =>
      /^--[a-z][a-z-]{0,22}$/.test(name) && !Object.hasOwn(options, name.slice(2)))
    throw new Error(`Invalid option${typo ? ' ' + typo : ''}. Try openjobs cloud --help.`)
  }
  const { values: flags, positionals: args, tokens } = parsed
  const names = tokens.filter(option => option.kind === 'option').map(option => option.name)
  if (new Set(names).size !== names.length) throw new Error('Supply each option once.')
  if (flags.sandbox && flags.live) throw new Error('Choose either sandbox or live.')
  if (args.length < min || args.length > max) throw new Error('Wrong number of arguments. Try openjobs cloud --help.')
  if (['answer', 'approve', 'reject', 'key-revoke'].includes(command) && !flags.confirm && !flags.validate) {
    throw new Error('Use --confirm only with authorization for this action.')
  }
  if (flags.validate && flags.confirm) throw new Error('Use either --validate or --confirm.')
  const env: Environment = flags.live ? 'live' : 'sandbox'
  const execute = async () => {
    const account = command === 'apply' && !flags.confirm ? {} : accountFor(home, env)
    const result = await run(command, { env, home, account, args, flags, api: client(env, account) })
    return forDisplay({ ...object(result), environment: env })
  }
  return ['verify', 'key-create', 'key-revoke', 'logout'].includes(command)
    ? withAccountLock(home, env, execute)
    : execute()
}
