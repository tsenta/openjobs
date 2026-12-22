import { APPLICATION_PRICE_CENTS, identifier, liveFlag, object, PURCHASE_DOLLARS, saveAccount, stdin, text, validKey } from './cloud-transport.ts'
import type { Account, Body, Environment, Request } from './cloud-transport.ts'

export type Context = {
  env: Environment
  home: string
  api: Request
  account: Account
  args: string[]
  flags: Record<string, string | boolean | undefined>
}

function proof(input: string, env: Environment) {
  const token = /^[A-Za-z0-9_-]{43}$/
  if (token.test(input)) return input
  const link = URL.parse(input)
  const fragment = new URLSearchParams(link?.hash.slice(1))
  const value = fragment.get('token')
  // Parse the link locally. Never open a link or submit proof to the sender's URL.
  if (!link || link.protocol !== 'https:' || link.pathname !== '/developer/email' ||
    link.username || link.password || fragment.get('env') !== env ||
    !value || !token.test(value)) throw new Error('Expected a sign-in token or matching Developer email link on stdin.')
  return value
}

export function integer(input: unknown, name: string): number {
  const raw = text(input, name)
  if (!/^[1-9]\d{0,8}$/.test(raw)) throw new Error(`Expected a positive whole number for ${name}.`)
  return Number(raw)
}

// Paid is the provider outcome. A later reversal can remove some or all of that credit.
function purchaseState(value: unknown, expectedId?: string) {
  const purchase = object(value)
  if (expectedId && purchase.purchaseId !== expectedId) throw new Error('Unexpected purchase ID in checkout status.')
  const { amountCents, creditedCents, reversedCents } = purchase
  if (typeof amountCents !== 'number' || typeof creditedCents !== 'number' || typeof reversedCents !== 'number' ||
    ![amountCents, creditedCents, reversedCents].every(Number.isSafeInteger) || amountCents <= 0 ||
    creditedCents < 0 || reversedCents < 0 || reversedCents > creditedCents) throw new Error('Unexpected credit amounts. Check cloud purchases before retrying.')
  return {
    ...purchase,
    creditedInFull: purchase.status === 'paid' && creditedCents === amountCents && reversedCents === 0,
    netCreditedCents: creditedCents - reversedCents,
  }
}

// Trade the one-time link or token for a console session and save it for this workspace.
export async function verifyEmail(ctx: Context, address: string, input: string) {
  const { env, api, home, account } = ctx
  if (account.email && address.trim().toLowerCase() !== account.email.toLowerCase()) {
    throw new Error('This workspace is linked to another address. Use a separate --home or logout first.')
  }
  const token = proof(input, env)
  const result = await api('/developer/email/verify', { body: { email: address, token } })
  const email = text(result.email, 'verified email')
  const session = text(result.sessionToken, 'Developer session')
  const expiresAt = text(result.expiresAt, 'session expiry')
  if (email.toLowerCase() !== address.trim().toLowerCase() || !/^dcs_[\w-]+$/.test(session)) {
    throw new Error('Unexpected sign-in response.')
  }
  saveAccount(home, env, { ...account, email, session, expiresAt })
  return { email, expiresAt }
}

// The Developer session buys an exact amount. It lasts 7 days, and the API key, which does not expire, buys whole
// applications only, so --dollars without a working session buys the applications that cover the amount.
async function startPurchase({ api, account, flags }: Context, cents: number | undefined, orKey: boolean) {
  const managed = process.env.TSENTA_PARTNER_KEY !== undefined
  const session = !managed && account.session && !(Date.parse(account.expiresAt ?? '') <= Date.now())
  if (cents !== undefined && (session || !orKey)) {
    const body: Body = { amountCents: cents }
    try {
      return { exact: true, body, order: await api('/developer/credit/purchases', { body }) }
    } catch (error) {
      if (!orKey || !account.key || (error as { cloudFailure?: { status?: number } }).cloudFailure?.status !== 401) throw error
    }
  }
  const most = Math.floor(PURCHASE_DOLLARS.max * 100 / APPLICATION_PRICE_CENTS)
  const body: Body = { applications: cents === undefined ? integer(flags.applications, 'applications') : Math.min(most, Math.ceil(cents / APPLICATION_PRICE_CENTS)) }
  return { exact: false, body, order: await api('/partner/credit/purchases', { body }) }
}

export async function manage(command: string, ctx: Context) {
  const { env, api, home, account, flags, args: [value] } = ctx
  switch (command) {
    case 'login': {
      await api('/developer/email/start', { body: { email: value } })
      return { sent: true, next: 'Pipe the one-time link or token from your authorized inbox to cloud verify EMAIL. Use the same environment.' }
    }
    case 'verify': {
      const { expiresAt } = await verifyEmail(ctx, value, await stdin(4096))
      return { verified: true, expiresAt, next: 'Use cloud account to check membership before signup.' }
    }
    case 'account': {
      const membership = await api('/developer/signup')
      if (!membership.organization) {
        return { signupOpen: membership.signupOpen, organization: null, terms: 'https://tsenta.com/terms', developerTerms: 'https://tsenta.com/developer-terms', privacy: 'https://tsenta.com/privacy' }
      }
      return api('/developer/account')
    }
    case 'signup': {
      if (!flags['accept-terms']) throw new Error('Use --accept-terms only with authorization to accept https://tsenta.com/terms, https://tsenta.com/developer-terms and https://tsenta.com/privacy and to apply with candidate permission.')
      return api('/developer/signup', { body: { organizationName: text(value, 'organization name'), acceptTerms: true } })
    }
    case 'keys': return api('/developer/keys')
    case 'key-create': {
      if (process.env.TSENTA_PARTNER_KEY !== undefined) throw new Error('Unset TSENTA_PARTNER_KEY before creating a managed key.')
      if (account.key) throw new Error('A local key already exists. Revoke it before replacing it.')
      const result = await api('/developer/keys', { body: { name: value ?? 'OpenJobs' } })
      const keyId = identifier(text(result.keyId, 'key ID'))
      try {
        saveAccount(home, env, { ...account, keyId, key: validKey(result.apiKey, env) })
      } catch {
        // If the disk failed, avoid leaving a working key the caller cannot access.
        await api(`/developer/keys/${keyId}`, { method: 'DELETE' }).catch(() => {
          throw new Error(`Could not save or revoke the new key. Use cloud key-revoke ${keyId} --confirm.`)
        })
        throw new Error('Could not save the key. It has been revoked.')
      }
      return { keyId, stored: true, next: 'Use cloud usage to check your trial or credit.' }
    }
    case 'key-revoke': {
      const keyId = identifier(value)
      await api(`/developer/keys/${keyId}`, { method: 'DELETE' })
      if (account.keyId === keyId) saveAccount(home, env, { ...account, key: undefined, keyId: undefined })
      return { keyId, revoked: true }
    }
    case 'logout': {
      if (account.session) await api('/developer/email/sign-out', { method: 'POST' })
      saveAccount(home, env, {})
      return { signedOut: true, ...(account.keyId && { activeKeyId: account.keyId, notice: 'Local copy removed. Use cloud key-revoke to revoke the key on Tsenta.' }) }
    }
    case 'checkout': {
      if (['applications', 'cents', 'dollars'].filter(name => flags[name] !== undefined).length !== 1) {
        throw new Error(`Say how much credit to buy with exactly one of --dollars, --applications or --cents, for example openjobs cloud checkout --dollars 5${liveFlag(env)}. The minimum is $5.`)
      }
      const dollars = flags.dollars === undefined ? undefined : integer(flags.dollars, 'dollars')
      if (dollars !== undefined && (dollars < PURCHASE_DOLLARS.min || dollars > PURCHASE_DOLLARS.max)) {
        throw new Error('Buy $5 to $5,000 of credit at a time. For more, ask founders@tsenta.com for an invoice.')
      }
      const cents = dollars === undefined ? flags.cents === undefined ? undefined : integer(flags.cents, 'cents') : dollars * 100
      if (flags.cents !== undefined && process.env.TSENTA_PARTNER_KEY !== undefined) {
        throw new Error('Exact cents uses the Developer account. Unset TSENTA_PARTNER_KEY or use --dollars or --applications.')
      }
      const { exact, body, order } = await startPurchase(ctx, cents, dollars !== undefined)
      const url = URL.parse(text(order.checkoutUrl, 'hosted checkout link'))
      if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
        !['checkout.dodopayments.com', 'test.checkout.dodopayments.com'].includes(url.hostname)) {
        throw new Error('Unexpected checkout address. Verify your purchase before retrying.')
      }
      const purchaseId = identifier(text(order.purchaseId, 'purchase ID'))
      if (order.status !== 'pending' || typeof order.amountCents !== 'number' || !Number.isSafeInteger(order.amountCents) ||
        order.amountCents <= 0 || (exact ? order.amountCents !== body.amountCents : order.applications !== body.applications)) {
        throw new Error('Unexpected checkout details. Check cloud purchases before retrying.')
      }
      // The key buys whole applications, so --dollars can come to a few cents more, never another amount.
      if (dollars !== undefined && Math.abs(order.amountCents - dollars * 100) >= APPLICATION_PRICE_CENTS) {
        throw new Error('Your organization has its own price per application, so this came to another amount. Nothing was charged. Sign in again with cloud login and cloud verify to buy an exact amount, or use --applications.')
      }
      return {
        purchaseId, amount: '$' + (order.amountCents / 100).toFixed(2), amountCents: order.amountCents, applications: order.applications,
        status: order.status, checkoutUrl: url.href, currency: 'USD', creditedInFull: false,
        resumeArgs: ['cloud', 'purchase', purchaseId, ...(env === 'live' ? ['--live'] : [])],
        handoff: 'Send this private link to the buyer, who pays by card there, with any sales tax added. Nothing is charged until then. Never request card details. Any free applications left stay, and go first. Check cloud purchase ID for confirmation.',
      }
    }
    case 'purchases':
    case 'purchase': {
      const scope = process.env.TSENTA_PARTNER_KEY !== undefined || account.key ? 'partner' : 'developer'
      if (command === 'purchases') {
        const rows = scope === 'partner' ? (await api('/partner/credit/purchases')).data : (await api('/developer/credit')).purchases
        if (!Array.isArray(rows)) throw new Error('Unexpected purchases response.')
        return { data: rows.map(row => purchaseState(row)) }
      }
      const id = identifier(value)
      return purchaseState(await api(`/${scope}/credit/purchases/${id}`), id)
    }
    default: throw new Error('Unknown Developer command.')
  }
}
