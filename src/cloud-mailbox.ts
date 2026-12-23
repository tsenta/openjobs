import type { Context } from './cloud-account.ts'
import { liveFlag, text, type Body, type Environment, type Request } from './cloud-transport.ts'
import { readState } from './store.ts'

// Where Tsenta reads a member's employer mail (verification codes and links) while it applies:
// - tsenta_inbox: a private address Tsenta creates for the member. Only mail sent to that address arrives and nothing
//   is forwarded to it, so the application must give it to the employer as the candidate email.
// - gmail: the member's own Gmail, connected through a link they open. The candidate email must be that address.
// - mailbox_api: the organization's own mailbox API, set up in Developer mode.
// - auto (no choice made): the member's Gmail when it receives the candidate email, else the inbox when the candidate
//   email is its address, else the mailbox API. When none can serve it, Tsenta accepts a live application and fails it
//   at once with mailbox_not_configured, whether or not the employer would have sent a code.
type Mail = {
  source: string
  inbox: string | null
  gmail: { connected: boolean, status: string, emailAddress: string | null }
}

// Whether mail sent to `address` reaches `mailbox`, as Tsenta decides: case and a +tag aside, and for Gmail addresses
// the dots and googlemail.com too.
export function receives(mailbox: string | null, address: string | undefined) {
  const canonical = (value: string) => {
    const [name, domain = ''] = value.trim().toLowerCase().split('@')
    const [local] = name.split('+')
    return ['gmail.com', 'googlemail.com'].includes(domain) ? local.replaceAll('.', '') + '@gmail.com' : local + '@' + domain
  }
  return Boolean(mailbox && address) && canonical(mailbox!) === canonical(address!)
}

const string = (value: unknown) => typeof value === 'string' && value ? value : null

async function readInbox(api: Request, member: string) {
  const found = await api(`/partner/users/${member}/inbox`)
  return found.created === true ? string(found.address) : null
}

async function readGmail(api: Request, member: string): Promise<Mail['gmail']> {
  const found = await api(`/partner/users/${member}/gmail`)
  return { connected: found.connected === true, status: string(found.status) ?? 'not_connected', emailAddress: string(found.emailAddress) }
}

async function readSource(api: Request, member: string) {
  return string((await api(`/partner/users/${member}/mail-source`)).mailSource) ?? 'auto'
}

// The flags a suggested command needs to reach the same member and environment.
const scope = (member: string, env: Environment) => (member === 'openjobs' ? '' : ' --member ' + member) + liveFlag(env)

function choices(member: string, env: Environment) {
  const s = scope(member, env)
  return `The quickest is a private Tsenta inbox, ready at once with nothing to connect: openjobs cloud mailbox inbox${s}. Employers write to that address instead of the person's, interview invitations included, and openjobs cloud messages${s} lists the mail. Suggest it and set it up once the person agrees. If they want employers to write to their own address, connect their Gmail: openjobs cloud mailbox gmail${s} prints a Google link they open to let Tsenta read it.`
}

const unusedInbox = (address: string, email: string | undefined, s: string) =>
  `This member has a private Tsenta inbox (${address}), but the application's email is ${email ?? 'empty'}, and only mail sent to the inbox address arrives there. Run openjobs cloud mailbox inbox${s} to apply with the inbox address from now on, or add --inbox to one application.`

const otherGmail = (gmail: string | null, email: string | undefined, s: string) =>
  `The connected Gmail is ${gmail}, but the application's email is ${email ?? 'empty'}, so Tsenta cannot read what employers send there. Apply with the Gmail address (openjobs profile --email ADDRESS, or email in the --candidate file), or connect the other address with openjobs cloud mailbox gmail --email ADDRESS${s}.`

// Whether Tsenta can read the employer's mail for `email`, and what to do when it cannot.
function readiness({ source, inbox, gmail }: Mail, email: string | undefined, member: string, env: Environment): { using: string | null, next: string } {
  const s = scope(member, env)
  if (source === 'mailbox_api') return { using: source, next: 'Tsenta asks your organization\'s own mailbox API, set in Developer mode, for the codes.' }
  if (source === 'tsenta_inbox') {
    return inbox
      ? { using: source, next: `Ready. Applications give employers ${inbox} as the email. openjobs cloud messages${s} lists their mail.` }
      : { using: null, next: `This member's private Tsenta inbox does not exist yet. Create it with openjobs cloud mailbox inbox${s}.` }
  }
  const matches = gmail.connected && receives(gmail.emailAddress, email)
  if (matches) return { using: 'gmail', next: `Ready. Tsenta reads the verification emails sent to ${gmail.emailAddress}.` }
  if (source === 'gmail' && !gmail.connected) {
    return { using: null, next: `This member's Gmail is ${gmail.status === 'expired' ? 'no longer connected: Google stopped accepting the access' : 'not connected yet'}. The person opens the link from openjobs cloud mailbox gmail${s} and allows access. To use a private Tsenta inbox instead: openjobs cloud mailbox inbox${s}.` }
  }
  if (source !== 'gmail' && receives(inbox, email)) return { using: 'tsenta_inbox', next: `Ready. Employers write to ${inbox}. openjobs cloud messages${s} lists their mail.` }
  if (gmail.connected) return { using: null, next: otherGmail(gmail.emailAddress, email, s) }
  if (inbox) return { using: null, next: unusedInbox(inbox, email, s) }
  return { using: null, next: `No mailbox is set up for employers' verification emails. ${choices(member, env)}` }
}

function refuse(reason: string): never {
  throw Object.assign(new Error(`Nothing was sent: Tsenta fails a live application at once when it cannot read the employer's email. ${reason} Then apply again. Only if your organization runs its own mailbox API, add --no-mailbox to skip this check.`), { code: 'mailbox_required' })
}

// A check that did not finish says nothing about the mailbox. The person decides whether to try again or skip it.
function unchecked(error: unknown): never {
  const failure = (error as { cloudFailure?: { status: number, code: string, retryAfterSeconds?: number } }).cloudFailure
  const interrupted = (error as { code?: string }).code === 'request_interrupted'
  if (!interrupted && !(failure && (failure.status >= 500 || failure.status === 429))) throw error
  const why = failure ? `HTTP ${failure.status} ${failure.code}` : 'the connection failed'
  throw Object.assign(new Error(`Could not check whether a mailbox is set up for employer email (${why}), so nothing was sent. Your setup may be fine. ${failure?.retryAfterSeconds ? `Try again in ${failure.retryAfterSeconds}s` : 'Try again shortly'}, or add --no-mailbox to apply without the check: with no mailbox set up, Tsenta fails the application at once.`), {
    code: 'mailbox_check_failed', ...(failure && { cloudFailure: failure }),
  })
}

// Before a live application: the Tsenta inbox address to apply with, or undefined to keep the candidate's own email.
// Refuses when Tsenta could not read the employer's mail. `useInbox` is apply's --inbox.
export async function mailboxFor(api: Request, member: string, env: Environment, email: string, useInbox: boolean): Promise<string | undefined> {
  try {
    const source = useInbox ? 'tsenta_inbox' : await readSource(api, member)
    const mail: Mail = { source, inbox: null, gmail: { connected: false, status: 'not_connected', emailAddress: null } }
    if (source === 'mailbox_api') return
    if (source !== 'tsenta_inbox') mail.gmail = await readGmail(api, member)
    if (source !== 'gmail' && !(mail.gmail.connected && receives(mail.gmail.emailAddress, email))) mail.inbox = await readInbox(api, member)
    const { using, next } = readiness(mail, email, member, env)
    if (!using) refuse(next)
    return source === 'tsenta_inbox' ? mail.inbox! : undefined
  } catch (error) {
    // Without credit or a trial these reads are refused, but an application accepted earlier is still answered when it
    // is sent again. Tsenta refuses a new one itself, with the reason, so let it decide.
    if (!useInbox && (error as { cloudFailure?: { status?: number } }).cloudFailure?.status === 402) return
    unchecked(error)
  }
}

// Consumer mail hosts that never receive mail in Gmail. A company address on Google Workspace can connect.
const NOT_GMAIL = /@(?:outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|pm)\.[a-z.]+$/i

// openjobs cloud mailbox [inbox|gmail]: show how the member's employer mail is read, or set it up.
export async function mailbox(ctx: Context, member: string) {
  const { api, env, home, flags, args: [action] } = ctx
  const s = scope(member, env)
  const { profile } = readState(home)
  const choose = (mailSource: string) => api(`/partner/users/${member}/mail-source`, { method: 'PUT', body: { mailSource } })
  if (action !== undefined && action !== 'inbox' && action !== 'gmail') throw new Error('Use cloud mailbox, cloud mailbox inbox or cloud mailbox gmail.')
  if (flags.email !== undefined && action !== 'gmail') throw new Error('--email goes with cloud mailbox gmail.')
  if (action === 'inbox') {
    const [firstName, ...rest] = profile.name.trim().split(/\s+/)
    const body: Body = { ...(firstName && { firstName: firstName.slice(0, 100) }), ...(rest.length && { lastName: rest.join(' ').slice(0, 100) }) }
    const address = text((await api(`/partner/users/${member}/inbox`, { body })).address, 'inbox address in the response')
    await choose('tsenta_inbox')
    return {
      member, mailSource: 'tsenta_inbox', ready: true, address,
      next: (env === 'live' ? `openjobs cloud apply --live now gives employers ${address} as the email` : 'Add --inbox to openjobs cloud apply to use this address in the sandbox') +
        `, and Tsenta reads the verification codes sent there. Interview invitations go there too, not to the person's own email, so check openjobs cloud messages${s} after the first application. Tsenta never sends from this address: answer employers from the person's own email. To use their Gmail instead, run openjobs cloud mailbox gmail${s}.`,
    }
  }
  if (action === 'gmail') {
    const email = text(flags.email ?? profile.email, 'Gmail address. Add --email ADDRESS')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Use --email with the Gmail address to connect.')
    if (NOT_GMAIL.test(email)) throw new Error(`${email} is not a Gmail address, so Tsenta cannot read it this way. Add --email with a Gmail address, or use a private Tsenta inbox: openjobs cloud mailbox inbox${s}.`)
    const link = await api(`/partner/users/${member}/gmail/connect-links`, { body: { email } })
    const url = URL.parse(text(link.url, 'connect link in the response'))
    if (!url || url.protocol !== 'https:' || url.username || url.password) throw new Error('Unexpected connect link. Try again later.')
    await choose('gmail')
    return {
      member, mailSource: 'gmail', ready: false, email, connectUrl: url.href, expiresAt: link.expiresAt,
      next: `The person opens connectUrl in their own browser, signs in to Google as ${email} and allows access. The link works once, within an hour. Google asks to let Tsenta read their email: Tsenta looks only for the verification emails of these applications and never sends from the account. Then run openjobs cloud mailbox${s} to check that it is ready. Applications must use ${email} as the email${receives(email, profile.email) ? '' : ` (the profile has ${profile.email || 'none'}: run openjobs profile --email ${email})`}. To use a private Tsenta inbox instead, run openjobs cloud mailbox inbox${s}.`,
    }
  }
  const mail: Mail = { source: await readSource(api, member), inbox: await readInbox(api, member), gmail: await readGmail(api, member) }
  const { using, next } = readiness(mail, profile.email.trim() || undefined, member, env)
  return {
    member, ready: using !== null, using, mailSource: mail.source, inboxAddress: mail.inbox,
    gmail: { status: mail.gmail.status, emailAddress: mail.gmail.emailAddress }, next,
  }
}
