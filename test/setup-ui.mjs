// All accounts, provider responses and keys are temporary fixtures.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createApp } from '../server/http.mjs'
import { Store, random } from '../server/store.mjs'

const executablePath = [
  process.env.CHROME_PATH,
  chromium.executablePath(),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((path) => path && existsSync(path))
assert(executablePath, 'Set CHROME_PATH to a local Chrome or Chromium executable')

async function exercise(browser, agent) {
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  const origin = 'http://127.0.0.1:' + port
  const folder = mkdtempSync(join(tmpdir(), 'postdesk-setup-'))
  const ownerPassword = random()
  const store = new Store({ live: true })
  const errors = []
  const { server } = createApp({
    origin,
    folder,
    store,
    ownerPassword,
    env: {},
    providers: {
      configured: (p) => p === 'x' && agent,
      authorize: ({ redirectUri, state }) =>
        redirectUri + '?code=simulated&state=' + encodeURIComponent(state),
      exchange: async () => ({
        identity: { id: '500', name: 'Paperplane', handle: '@paperplane' },
        tokens: { accessToken: random(), expiresAt: Date.now() + 3600000 },
      }),
      publish: () => errors.push('Unexpected delivery'),
    },
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const page = await browser.newPage({
    viewport: agent ? { width: 320, height: 670 } : { width: 1360, height: 860 },
    colorScheme: agent ? 'dark' : 'light',
    serviceWorkers: 'block',
  })
  try {
    page.setDefaultTimeout(6000)
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin === origin) {
        if (['/api/delivery', '/api/change'].includes(url.pathname)) errors.push(url.pathname)
        return route.continue()
      }
      errors.push('Unexpected outbound request')
      return route.abort()
    })
    const dialog = page.locator('dialog[open]')
    const wizard = page.getByRole('region', { name: /first account|write your drafts|first draft/ })
    const click = (name) => page.getByRole('button', { name, exact: true }).click()
    const step = async (name) => {
      await wizard.locator('[aria-current=step]').filter({ hasText: name }).waitFor()
      if (process.env.POSTDESK_SETUP_SHOTS)
        await page.screenshot({
          path: 'test-results/setup-' + name + (agent ? '-mobile' : '') + '.png',
          animations: 'disabled',
        })
      assert(await wizard.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    }
    await page.goto(origin)
    await page.getByLabel('Owner password').fill(ownerPassword)
    await click('Sign in')
    await step('Account')
    assert.equal(
      await wizard.getByRole('button', { name: 'Choose X API' }).getAttribute('aria-pressed'),
      'true',
    )
    if (!agent) {
      await click('Skip setup')
      await click('Show setup guide')
      await click('Choose LinkedIn')
      await click('Add account')
      await dialog.getByText('Set up LinkedIn', { exact: true }).waitFor()
      await click('Close')
      await click('Choose X in your browser')
    }
    await click('Add account')
    if (agent) {
      await click('Continue to provider')
      await dialog.getByText(/@paperplane · API/).waitFor()
    } else {
      await dialog.getByLabel('Display name').fill('Sundial')
      await dialog.getByLabel('X handle').fill('@sundial')
      await click('Add X account')
    }
    await click('Continue setup')
    await step('Agent')
    assert.equal(store.agents().length, 0)
    assert.equal(store.drafts().length, 0)
    if (agent) {
      await wizard.getByRole('button', { name: /Set up an agent/ }).click()
      await dialog.getByLabel('Agent name').fill('Demo writer')
      assert(await dialog.getByRole('button', { name: 'Create draft-only key' }).isDisabled())
      await dialog.getByText('Paperplane', { exact: true }).click()
      await click('Create draft-only key')
      await click('Done')
      assert.deepEqual(store.agents()[0].accountIds, [store.accounts()[0].id])
      assert.deepEqual(store.agents()[0].autoPublish, {})
      await click('connection guide')
      await dialog.getByRole('button', { name: 'Hosted MCP' }).waitFor()
      await click('Close')
    } else {
      await wizard.getByRole('button', { name: /Write it myself/ }).click()
      await click('Agent options')
      await step('Agent')
      await wizard.getByRole('button', { name: /Write it myself/ }).click()
      await click('Add another account')
      await dialog.getByRole('button', { name: /^Browser/ }).click()
      await dialog.getByLabel('Display name').fill('Paperplane')
      await dialog.getByLabel('X handle').fill('@paperplane')
      await click('Add X account')
      await click('Continue setup')
      await wizard.getByLabel('Destination').selectOption({ label: 'X · @paperplane · Browser' })
      assert.equal(store.agents().length, 0)
    }
    await step('Draft')
    assert.equal(store.drafts().length, 0)
    await click('Create first draft')
    await page.locator('article').first().waitFor()
    const drafts = store.drafts()
    assert.equal(drafts.length, 1)
    assert.equal(drafts[0].status, 'draft')
    assert.equal(
      drafts[0].targets[0].accountId,
      store.accounts().find((a) => a.handle === '@paperplane').id,
    )
    assert.equal(await page.evaluate(() => sessionStorage.getItem('postdesk.setupGuide')), null)
    await page.reload()
    await page.locator('.insights').waitFor()
    assert.equal(await wizard.count(), 0)
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
    server.close()
    store.db.close()
    rmSync(folder, { recursive: true, force: true })
  }
}

const browser = await chromium.launch({ executablePath, headless: true })
try {
  await exercise(browser, false)
  await exercise(browser, true)
  console.log(
    'Passed new owner setup, browser and OAuth profiles, optional draft access and first draft on desktop and mobile',
  )
} finally {
  await browser.close()
}
