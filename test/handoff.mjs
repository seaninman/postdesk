// Exercise the same entry point as npm start without loading the operator's .env.
// Every X navigation, including a popup's first request, stops in this process.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { chromium } from 'playwright-core'

const executablePath = [
  process.env.CHROME_PATH,
  chromium.executablePath(),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((path) => path && existsSync(path))
assert(executablePath, 'Set CHROME_PATH to a local Chrome or Chromium executable')

const probe = createServer().listen(0, '127.0.0.1')
await once(probe, 'listening')
const { port } = probe.address()
await new Promise((resolve) => probe.close(resolve))
const origin = 'http://127.0.0.1:' + port
const folder = mkdtempSync(join(tmpdir(), 'postdesk-handoff-'))
const service = spawn(process.execPath, ['server/main.mjs'], {
  env: { PORT: String(port), DATA_DIR: folder },
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser
try {
  await Promise.race([
    once(service.stdout, 'data', { signal: AbortSignal.timeout(10000) }),
    once(service, 'exit').then(() => {
      throw new Error('Temporary Postdesk server exited before startup')
    }),
  ])
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 920 },
    serviceWorkers: 'block',
  })
  const errors = []
  const quotes = []
  const intents = []
  const memberSecret = randomBytes(24).toString('base64url')
  let linkedInConsent = false
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === origin) return route.continue()
    if (url.origin === 'https://www.linkedin.com' && url.pathname === '/oauth/v2/authorization') {
      const callback = url.searchParams.get('redirect_uri')
      linkedInConsent =
        callback === origin + '/oauth/linkedin/callback' &&
        !url.href.includes(memberSecret) &&
        url.searchParams.get('scope') === 'openid profile w_member_social'
      return route.fulfill({
        status: 302,
        headers: {
          location:
            origin +
            '/oauth/linkedin/callback?error=unauthorized_scope_error&state=' +
            url.searchParams.get('state'),
        },
      })
    }
    if (
      url.origin === 'https://x.com' &&
      url.pathname === '/intent/tweet' &&
      request.method() === 'GET' &&
      request.isNavigationRequest()
    ) {
      intents.push(url)
      return route.fulfill({
        contentType: 'text/html',
        body: '<title>Local intent stub</title><link rel="icon" href="data:,">',
      })
    }
    if (
      url.href === 'https://x.com/i/status/78901234' &&
      request.method() === 'GET' &&
      request.isNavigationRequest()
    ) {
      quotes.push(url)
      return route.fulfill({ contentType: 'text/html', body: '<title>Local quote stub</title>' })
    }
    errors.push('Unexpected network request to ' + url.origin)
    return route.abort()
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(7000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const dialog = page.locator('dialog[open]')
  const owner = async (path, data) => {
    const response = await context.request.fetch(origin + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      data,
      headers: { origin, 'x-postdesk': 'owner' },
      maxRedirects: 0,
    })
    assert(response.ok(), path + ' returned HTTP ' + response.status())
    return response.json()
  }

  await page.goto(origin)
  const password = randomBytes(32).toString('base64url')
  await page.getByLabel('Owner password').fill(password)
  await page.getByLabel('Confirm password').fill(password)
  await click('Create workspace')
  await click('Add account')
  await click('LinkedIn')
  assert.equal(await button('Continue to LinkedIn').isDisabled(), true)
  await click('Set up LinkedIn')
  await dialog.getByText(origin + '/oauth/linkedin/callback').waitFor()
  await dialog.getByLabel('Client ID').fill('fixture-member-app')
  await dialog.getByLabel('Client secret').fill(memberSecret)
  assert.equal(await dialog.getByLabel('Client secret').getAttribute('type'), 'password')
  await click('Save LinkedIn app')
  await click('Continue to LinkedIn')
  await dialog.getByText(/LinkedIn could not complete sign-in/).waitFor()
  assert.equal(linkedInConsent, true)
  assert.ok(!JSON.stringify(await owner('state')).includes(memberSecret))
  await click('LinkedIn app settings')
  assert.equal(await dialog.getByLabel('Client secret').inputValue(), '')
  await click('Close')
  console.log('Passed LinkedIn setup, private credentials and recovery from denied scopes')

  await click('Add account')
  for (const [name, handle] of [
    ['North', '@north_test'],
    ['South', '@south_test'],
  ]) {
    const browserOption = page.getByRole('button', { name: /^Browser/ })
    const apiOption = page.getByRole('button', { name: /^X API/ })
    assert.equal(await apiOption.getAttribute('aria-pressed'), 'true')
    assert.equal(await button('Continue to provider').isDisabled(), true)
    await button('Set up X API').waitFor()
    await browserOption.click()
    await page.getByLabel('Display name').fill(name)
    await page.getByLabel('X handle').fill(handle)
    await click('Add X account')
    await dialog.getByText(name, { exact: true }).waitFor()
    if (name === 'North') await click('Add account')
  }
  await click('Close')
  await click('Workspace settings')
  await click('X API setup')
  await dialog.getByText(origin + '/oauth/x/callback').waitFor()
  const clientId = dialog.getByLabel('Client ID')
  const clientSecret = dialog.getByLabel('Client secret')
  await clientId.fill('a'.repeat(25))
  await clientSecret.fill('b'.repeat(50))
  await click('Save X app')
  await dialog.getByRole('alert').waitFor()
  assert.equal((await owner('state')).providers.x.configured, false)
  // Exercise a legacy saved pair. Intercept it before sending the browser to X.
  await owner('x-app', { clientId: 'a'.repeat(25), clientSecret: 'b'.repeat(50) })
  await page.reload()
  await click('Write')
  await click('Accounts')
  await click('Add account')
  await click('Continue to provider')
  await dialog.getByRole('alert').waitFor()
  assert.equal(page.url(), origin + '/')
  await click('Edit X API credentials')
  await clientId.fill('test-client')
  await dialog.getByLabel('Client secret').fill('test-secret')
  await click('Save X app')
  await button('Continue to provider').waitFor()
  assert.equal(await button('Continue to provider').isEnabled(), true)
  await click('Close')
  const state = await owner('state')
  assert(state.live && state.paused)
  assert.deepEqual(
    state.accounts.map((a) => [a.handle, a.method]),
    [
      ['@north_test', 'browser'],
      ['@south_test', 'browser'],
    ],
  )
  assert.equal(state.drafts.length, 0)
  const [north, south] = state.accounts
  const { file } = await owner('grant', { name: 'South writer', accountIds: [south.id] })
  assert(resolve(file).startsWith(resolve(folder) + sep))
  const key = readFileSync(file, 'utf8').trim()
  const agent = async (path, method = 'GET', data, expectedStatus = 200) => {
    const response = await fetch(origin + '/v2/social-sets/' + path, {
      method,
      redirect: 'error',
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: data && JSON.stringify(data),
    })
    assert.equal(response.status, expectedStatus, method + ' ' + path)
    return response.json()
  }
  const fields = (text) => ({
    draft_title: 'South launch',
    platforms: { x: { posts: [{ text }] } },
  })
  const path = south.id + '/drafts'
  await agent(north.id + '/drafts', 'POST', fields('Blocked'), 403)
  const draft = await agent(path, 'POST', fields('Original text'))
  const item = path + '/' + draft.id
  await page.reload()
  await click('Write')
  await page.locator('article').first().waitFor()
  assert.equal(await button('Schedule').count(), 0)
  await click('Review & publish')
  await dialog.getByText('Original text', { exact: true }).waitFor()

  // Editing an agent draft behind the owner's open dialog invalidates that review.
  const text = 'First & second + 100% café\nhttps://example.org/path?a=1&b=2#third #Update'
  await agent(item, 'PATCH', { version: draft.version, ...fields(text) })
  await click('Publish to X')
  await page.getByRole('alert').first().waitFor()
  assert.equal((await agent(item)).status, 'draft')
  assert.equal(intents.length, 0)
  await page.reload()
  await click('Write')
  await click('Review & publish')
  assert.match(await dialog.innerText(), /@south_test/)
  const [popup] = await Promise.all([
    context.waitForEvent('page', { timeout: 7000 }),
    click('Publish to X'),
  ])
  await popup.waitForURL('https://x.com/intent/tweet?*', { timeout: 7000 })
  assert.equal(intents.length, 1)
  assert.deepEqual([...intents[0].searchParams], [['text', text]])
  assert.equal(await popup.evaluate(() => window.opener === null), true)
  await popup.close()
  const manual = await agent(item)
  assert.equal(manual.status, 'manual')
  assert.equal(manual.published_at, null)
  await agent(item, 'PATCH', { version: manual.version, ...fields('Blocked in review') }, 409)
  const pending = (await owner('state')).drafts[0]
  assert.deepEqual(pending.receipts, [])
  assert.equal(pending.scheduledAt, null)
  console.log(
    'Passed first-run setup, browser profiles, scoped agent, stale review and isolated X composer',
  )

  await page.setViewportSize({ width: 390, height: 844 })
  // A pending handoff must survive a reload without launching another intent.
  await page.reload()
  await click('Show sidebar')
  await click('Write')
  await click('Confirm X post')
  assert.equal(intents.length, 1)
  const link = page.getByLabel('Published post URL')
  await link.waitFor()
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await link.fill('https://x.com/north_test/status/23456789')
  await click('Confirm posted')
  await page.getByRole('alert').first().waitFor()
  assert.equal((await agent(item)).status, 'manual')
  const permalink = 'https://x.com/south_test/status/23456789'
  await link.fill(permalink)
  await click('Confirm posted')
  await page.locator('a[href="' + permalink + '"]').waitFor()
  const confirmed = (await owner('state')).drafts[0]
  assert.equal(confirmed.status, 'posted')
  assert.equal(confirmed.receipts.length, 1)
  assert.equal(confirmed.receipts[0].method, 'browser')
  assert.equal(confirmed.receipts[0].url, permalink)
  assert.equal(intents.length, 1)
  console.log('Passed mobile account mismatch and manual confirmation without contacting X')

  // A canceled reply must keep both the draft and its reply context.
  await page.setViewportSize({ width: 1280, height: 820 })
  const reply = await agent(path, 'POST', {
    draft_title: 'Follow up',
    platforms: {
      x: {
        posts: [{ text: 'Thanks for the feedback.' }],
        settings: {
          reply_to_url: 'https://x.com/north_test/status/45454545',
          reply_preview: {
            id: '45454545',
            handle: '@north_test',
            name: 'North',
            text: 'Original text from the writer.',
          },
        },
      },
    },
  })
  await agent(path, 'POST', { ...fields('Ready next'), draft_title: 'Next up' })
  await page.reload()
  await click('Write')
  await page.locator('.snippet').filter({ hasText: 'Follow up' }).click()
  await page.locator('.column .original').getByText('Original text from the writer.').waitFor()
  await page
    .locator('.column .original')
    .getByText(/Unverified/)
    .waitFor()
  await click('Reply on X')
  await dialog.getByText('Original text from the writer.').waitFor()
  await page.evaluate(() => {
    const original = window.open
    window.open = () => {
      window.open = original
      return null
    }
  })
  await dialog.getByRole('button', { name: 'Reply on X', exact: true }).click()
  await dialog.getByText(/Allow pop-ups/).waitFor()
  assert.equal((await agent(path + '/' + reply.id)).status, 'draft')
  const [replyPopup] = await Promise.all([
    context.waitForEvent('page', { timeout: 7000 }),
    dialog.getByRole('button', { name: 'Reply on X', exact: true }).click(),
  ])
  await replyPopup.waitForURL('https://x.com/intent/tweet?*', { timeout: 7000 })
  assert.equal(intents.length, 2)
  assert.equal(intents[1].searchParams.get('in_reply_to'), '45454545')
  assert.equal(intents[1].searchParams.get('text'), 'Thanks for the feedback.')
  await replyPopup.close()
  await dialog.waitFor({ state: 'detached' })
  await page.locator('.snippet.chosen').filter({ hasText: 'Next up' }).waitFor()
  const opened = await agent(path + '/' + reply.id)
  assert.equal(opened.status, 'opened')
  assert.equal(opened.published_at, null)
  await agent(path + '/' + reply.id, 'PATCH', { version: opened.version, ...fields('Locked') }, 409)
  await page.reload()
  await click('Write')
  await click('Posted')
  await page.locator('.snippet').filter({ hasText: 'Follow up' }).getByText('Unverified').click()
  await page.getByText(/Postdesk can’t verify/).waitFor()
  assert.equal(await button('Confirm X post').count(), 0)
  await click('Move back to drafts')
  await button('Reply on X').waitFor()
  const resumed = await agent(path + '/' + reply.id)
  assert.equal(resumed.status, 'draft')
  assert.equal(resumed.published_at, null)
  assert.match(resumed.platforms.x.settings.reply_to_url, /45454545$/)
  console.log(
    'Passed blocked popups, automatic filing under Posted, persistence and undo without delivery',
  )

  const quote = await agent(path, 'POST', {
    draft_title: 'Threaded quote',
    platforms: {
      x: {
        posts: [
          { text: 'A quote', quote_post_url: 'https://x.com/north_test/status/78901234' },
          { text: 'Continuation' },
        ],
      },
    },
  })
  await page.reload()
  await click('Write')
  await click('Review & publish')
  await dialog.getByText('Continuation', { exact: true }).waitFor()
  assert.equal(await button('Copy text').count(), 2)
  const [quotePopup] = await Promise.all([
    context.waitForEvent('page', { timeout: 7000 }),
    click('Open original on X'),
  ])
  await quotePopup.waitForURL('https://x.com/i/status/78901234', { timeout: 7000 })
  assert.equal(quotes.length, 1)
  assert.equal(intents.length, 2)
  await quotePopup.close()
  const [reopened] = await Promise.all([
    context.waitForEvent('page', { timeout: 7000 }),
    click('Open X again'),
  ])
  await reopened.waitForURL('https://x.com/i/status/78901234', { timeout: 7000 })
  assert.equal(quotes.length, 2)
  await reopened.close()
  await click('Return to draft')
  await button('Review & publish').waitFor()
  assert.equal((await agent(path + '/' + quote.id)).status, 'draft')
  assert.deepEqual(errors, [])
  console.log('Passed threaded quote fallback without sending the draft to a composer')
} finally {
  await browser?.close()
  if (service.exitCode === null && service.signalCode === null) {
    const stopped = once(service, 'exit')
    service.kill()
    await stopped
  }
  rmSync(folder, { recursive: true, force: true })
}
