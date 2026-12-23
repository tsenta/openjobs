import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { manage, verifyEmail, type Context } from './cloud-account.ts'
import { accountFor, client, freeApplications, freeApplicationsLeft, record, stdin, withAccountLock, type Environment } from './cloud-transport.ts'

export const TERMS = {
  terms: 'https://tsenta.com/terms',
  developerTerms: 'https://tsenta.com/developer-terms',
  privacy: 'https://tsenta.com/privacy',
}

export const loginUsage = 'openjobs login [EMAIL] | openjobs login EMAIL --send | openjobs login EMAIL --verify --accept-terms [--organization NAME] [--key-name NAME] < link [--sandbox]'

// Prompts go to stderr so stdout keeps the result alone, and --json stays parseable.
export type Prompt = {ask: (question: string) => Promise<string>, say: (line: string) => void, close: () => void}

function terminal(): Prompt {
  const lines = createInterface({input: process.stdin, output: process.stderr})
  return {ask: question => lines.question(question), say: line => { process.stderr.write(line + '\n') }, close: () => lines.close()}
}

function contextFor(home: string, env: Environment, args: string[] = [], flags: Context['flags'] = {}): Context {
  const account = accountFor(home, env)
  return {env, home, account, args, flags, api: client(env, account)}
}

function address(value: string | undefined) {
  const email = value?.trim() ?? ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('Enter the email address to sign in with.')
  return email
}

// Free jobs database searches for this organization, or nothing when the server does not say.
export async function freeSearches(ctx: Context) {
  try {
    const usage = await ctx.api('/partner/catalog/usage')
    return typeof usage.freeRemaining === 'number' ? {freeSearchesLeft: usage.freeRemaining} : {}
  } catch {
    return {}
  }
}

// What the account can still do for free: jobs database searches, and applications sent by Tsenta.
async function allowances(ctx: Context): Promise<{freeSearchesLeft?: number, freeApplicationsLeft?: number}> {
  const [searches, left] = await Promise.all([freeSearches(ctx), freeApplications(ctx.api)])
  return {...searches, ...(left && {freeApplicationsLeft: left})}
}

async function finish(home: string, env: Environment, email: string, organization: string | undefined, keyName: string | undefined, accepted: boolean) {
  let ctx = contextFor(home, env)
  const membership = await ctx.api('/developer/signup')
  let created = false
  if (!membership.organization) {
    if (!accepted) throw Object.assign(new Error('Accept the Terms, Developer Terms and Privacy Policy to create your organization. Agents add --accept-terms only with the person\'s permission.'), {code: 'terms_required'})
    if (membership.signupOpen === false) throw Object.assign(new Error('Self-signup is unavailable. Contact founders@tsenta.com.'), {code: 'signup_closed'})
    await manage('signup', contextFor(home, env, [organization ?? email], {'accept-terms': true}))
    created = true
  }
  ctx = contextFor(home, env)
  let keyId = ctx.account.keyId
  if (!ctx.account.key) keyId = (await manage('key-create', contextFor(home, env, [keyName ?? 'OpenJobs'])) as Record<string, unknown>).keyId as string
  const name = record(membership.organization) && typeof membership.organization.name === 'string' ? membership.organization.name : organization ?? email
  const free = await allowances(contextFor(home, env))
  return {
    signedIn: true, email, environment: env, organization: name, organizationCreated: created, keyId, keyStored: true, ...free,
    next: 'Search with openjobs search "product engineer" --can-apply.' +
      (free.freeApplicationsLeft ? ` Then pick a job for Tsenta to apply to: you have ${freeApplicationsLeft(free.freeApplicationsLeft)}.` : '') +
      ' Company boards work without an account: --source greenhouse, lever or ashby.',
  }
}

async function interactiveFinish(home: string, env: Environment, email: string, io: Prompt, organization?: string, keyName?: string) {
  const membership = await contextFor(home, env).api('/developer/signup')
  if (membership.organization) return finish(home, env, email, organization, keyName, false)
  io.say('To create your Tsenta organization, read and accept:')
  io.say('  Terms of Service   ' + TERMS.terms)
  io.say('  Developer Terms    ' + TERMS.developerTerms)
  io.say('  Privacy Policy     ' + TERMS.privacy)
  if (!/^(?:y|yes)$/i.test((await io.ask('Do you accept them? (yes/no): ')).trim())) {
    throw Object.assign(new Error('Not signed in: the terms were not accepted, so no organization or key was created. Run openjobs login again to continue.'), {code: 'terms_required'})
  }
  let name = organization ?? ((await io.ask(`Organization name (Enter for ${email}): `)).trim() || email)
  // A taken name, or one Tsenta refuses (such as one with "Tsenta" in it), asks again.
  for (let attempt = 1; ; attempt++) {
    try {
      return await finish(home, env, email, name, keyName, true)
    } catch (error) {
      const code = (error as {cloudFailure?: {code?: string}}).cloudFailure?.code
      if (attempt >= 3 || (code !== 'name_taken' && code !== 'invalid_input')) throw error
      io.say(code === 'name_taken' ? `Another organization is called "${name}".` : `Tsenta cannot use "${name}" as an organization name.`)
      name = (await io.ask('Choose another organization name: ')).trim() || name
    }
  }
}

export async function login(argv: string[], home: string, prompt?: Prompt) {
  const {values, positionals} = parseArgs({args: argv, allowPositionals: true, strict: true, options: {
    send: {type: 'boolean'}, verify: {type: 'boolean'}, 'accept-terms': {type: 'boolean'},
    organization: {type: 'string'}, 'key-name': {type: 'string'}, sandbox: {type: 'boolean'}, live: {type: 'boolean'},
  }})
  if (positionals.length > 1 || (values.send && values.verify) || (values.sandbox && values.live)) throw new Error('Usage: ' + loginUsage)
  // The free searches are on live organizations. The sandbox is for testing the flow.
  const env: Environment = values.sandbox ? 'sandbox' : 'live'
  if (process.env.TSENTA_PARTNER_KEY !== undefined) {
    throw new Error('TSENTA_PARTNER_KEY is set, so OpenJobs already uses that key. Unset it to sign in with your own account.')
  }
  const existing = accountFor(home, env)
  if (existing.key) {
    return {signedIn: true, email: existing.email, environment: env, keyId: existing.keyId, alreadySignedIn: true, ...await allowances(contextFor(home, env)),
      next: 'Already signed in for this workspace. Use openjobs cloud logout to switch accounts.'}
  }

  // A verified session from an earlier step finishes setup without a new link, for example after a missing --accept-terms.
  const session = existing.session && existing.email && Date.parse(existing.expiresAt ?? '') > Date.now() &&
    (!positionals[0] || positionals[0].trim().toLowerCase() === existing.email.toLowerCase())
  if (session && !values.send && !values.verify) {
    const email = existing.email!
    const interactive = !!prompt || !!process.stdin.isTTY
    if (!interactive || values['accept-terms']) {
      return withAccountLock(home, env, () => finish(home, env, email, values.organization, values['key-name'], !!values['accept-terms']))
    }
    const io = prompt ?? terminal()
    try {
      return await withAccountLock(home, env, () => interactiveFinish(home, env, email, io, values.organization, values['key-name']))
    } finally {
      io.close()
    }
  }

  if (values.send) {
    const email = address(positionals[0])
    await manage('login', contextFor(home, env, [email]))
    return {sent: true, email, environment: env,
      next: `Pipe the link from the email to openjobs login ${email} --verify --accept-terms${env === 'sandbox' ? ' --sandbox' : ''}. Add --accept-terms only with the person's permission. The link works once, for 15 minutes.`}
  }
  if (values.verify) {
    const email = address(positionals[0])
    const link = await stdin(4096)
    return withAccountLock(home, env, async () => {
      await verifyEmail(contextFor(home, env), email, link)
      return finish(home, env, email, values.organization, values['key-name'], !!values['accept-terms'])
    })
  }

  if (!prompt && !process.stdin.isTTY) {
    throw new Error('openjobs login asks questions in a terminal. From an agent, run openjobs login EMAIL --send, then pipe the emailed link to openjobs login EMAIL --verify --accept-terms.')
  }
  const io = prompt ?? terminal()
  try {
    const email = address(positionals[0] ?? await io.ask('Email address: '))
    await manage('login', contextFor(home, env, [email]))
    io.say(`We sent a sign-in link to ${email}. It works once, for 15 minutes. Do not open it in a browser.`)
    const link = (await io.ask('Paste the link from the email: ')).trim()
    return await withAccountLock(home, env, async () => {
      await verifyEmail(contextFor(home, env), email, link)
      if (values['accept-terms']) return finish(home, env, email, values.organization, values['key-name'], true)
      return interactiveFinish(home, env, email, io, values.organization, values['key-name'])
    })
  } finally {
    io.close()
  }
}
