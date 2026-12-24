import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

// A new process for each invocation, as an assistant would use it. Replace the
// network entirely and provide no inherited credentials or personal config.
test('CLI streams email proof, keeps credentials across invocations and returns JSON failures', t => {
  const root = mkdtempSync(join(tmpdir(), 'openjobs-cli-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const mock = join(root, 'sandbox.mjs')
  writeFileSync(mock, `
    import assert from 'node:assert/strict'
    globalThis.fetch = async (url, init) => {
      assert.equal(url.origin, 'https://api-staging.autojobs.me')
      const body = JSON.parse(init.body || '{}')
      const auth = init.headers.authorization
      const session = 'dcs_' + 's'.repeat(43)
      const key = 'sk_test_' + 'k'.repeat(43)
      switch (url.pathname) {
        case '/api/v1/developer/email/start':
          assert.equal(body.email, 'person@example.invalid')
          return Response.json({ sent: true }, { status: 202 })
        case '/api/v1/developer/email/verify':
          assert.equal(body.token, 'x'.repeat(43))
          return Response.json({ sessionToken: session, email: body.email, expiresAt: '2099-01-01T00:00:00Z' })
        case '/api/v1/developer/keys':
          assert.equal(auth, 'Bearer ' + session)
          return Response.json({ keyId: 'one', apiKey: key }, { status: 201 })
        case '/api/v1/partner/usage':
          assert.equal(auth, 'Bearer ' + key)
          return Response.json({ code: 'credit_required', message: 'private-server-detail' }, { status: 402 })
        case '/api/v1/partner/credit/purchases':
          assert.equal(auth, 'Bearer ' + key)
          assert.deepEqual(body, { applications: 100 })
          return Response.json({
            status: 'pending', purchaseId: 'order', amountCents: 600, applications: 100,
            checkoutUrl: 'https://test.checkout.dodopayments.com/session/fixture'
          }, { status: 201 })
        case '/api/v1/partner/credit/purchases/order':
          assert.equal(auth, 'Bearer ' + key)
          assert.equal(init.method, 'GET')
          return Response.json({ purchaseId: 'order', amountCents: 600, creditedCents: 600, reversedCents: 0, status: 'paid' })
        default: throw new Error('Unexpected request.')
      }
    }
  `)
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  function run(args: string[], input = '', exit = 0) {
    const child = spawnSync(process.execPath, ['--import', pathToFileURL(mock).href, cli, 'cloud', ...args, '--json'], {
      input,
      encoding: 'utf8',
      cwd: root,
      env: { HOME: root, OPENJOBS_HOME: join(root, 'data'), XDG_CONFIG_HOME: join(root, 'config') },
      timeout: 10_000,
    })
    assert.doesNotMatch(child.stdout + child.stderr, /sk_test_|dcs_|x{43}|private-server-detail/)
    assert.equal(child.status, exit, child.stderr)
    assert.equal(exit === 0 ? child.stderr : child.stdout, '')
    return JSON.parse(exit === 0 ? child.stdout : child.stderr)
  }
  const address = 'person@example.invalid'
  assert.equal(run(['login', address]).sent, true)
  assert.equal(run(['verify', address], 'x'.repeat(43) + '\n').verified, true)
  assert.equal(run(['key-create']).stored, true)
  assert.deepEqual(run(['usage'], '', 1).cloudFailure, { code: 'credit_required', status: 402 })
  const payment = run(['checkout', '--applications', '100'])
  assert.equal(payment.purchaseId, 'order')
  assert.deepEqual(payment.resumeArgs, ['cloud', 'purchase', 'order'])
  assert.equal(run(payment.resumeArgs.slice(1)).creditedInFull, true)
})
