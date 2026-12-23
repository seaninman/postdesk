import { pdf } from './document-fixture.mjs'
// Use a local in-memory workspace. No provider calls or social publishing.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { Store, random } from '../server/store.mjs'
import { createApp } from '../server/http.mjs'

const probe = createServer().listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = probe.address().port
await new Promise((r) => probe.close(r))
const origin = 'http://127.0.0.1:' + port
const folder = mkdtempSync(join(tmpdir(), 'postdesk-linkedin-ui-'))
const store = new Store({ live: true })
const accountId = store.connect(
  'linkedin',
  { id: 'member', name: 'Example', handle: 'Example' },
  { accessToken: random(), expiresAt: Date.now() + 3600000 },
)
store.create({ targets: [{ accountId, posts: [{ text: 'Thanks' }] }] })
const ownerPassword = random()
const { server } = createApp({
  origin,
  folder,
  ownerPassword,
  store,
  paused: true,
  providers: { configured: () => false },
})
server.listen(port, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  const executablePath = [
    process.env.CHROME_PATH,
    chromium.executablePath(),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find((p) => p && existsSync(p))
  browser = await chromium.launch({ headless: true, executablePath })
  const page = await browser.newPage({ viewport: { width: 1220, height: 850 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    errors.push('Unexpected external request')
    return route.abort()
  })
  page.setDefaultTimeout(4000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const modal = page.locator('dialog[open]')
  await page.goto(origin)
  await page.getByLabel('Owner password').fill(ownerPassword)
  await click('Sign in')
  await click('Write')
  await click('Company mentions')
  await modal.getByLabel('Company name').fill('Example Company')
  await modal.getByLabel('LinkedIn Page ID').fill('42')
  await click('Add mention')
  await page.locator('article .linkedReferences a').waitFor()
  await click('Repost on LinkedIn')
  await modal.locator('input').fill('https://www.linkedin.com/feed/update/urn:li:activity:99/')
  await click('Add repost')
  await modal.getByRole('alert').waitFor()
  await modal.locator('input').fill('https://www.linkedin.com/feed/update/urn:li:share:99/')
  await click('Add repost')
  await button('Edit LinkedIn repost').waitFor()
  assert.equal(await button('Add PDF carousel').count(), 0)
  assert.equal(await button('Add video').count(), 0)
  await click('Edit LinkedIn repost')
  await click('Remove repost')
  await click('Add video')
  await modal.getByText('MP4 video for LinkedIn').waitFor()
  await click('Close')
  await click('Add PDF carousel')
  await modal.locator('input[type=file]').setInputFiles({
    name: 'Sample.pdf',
    mimeType: 'application/pdf',
    buffer: pdf,
  })
  assert.equal(await modal.getByLabel('Document title').inputValue(), 'Sample')
  await click('Attach PDF')
  await page.locator('article .documentCard').waitFor()
  assert.equal(await button('Add image').count(), 0)
  await page.waitForFunction(() => document.body.innerText.includes('Saved'))
  const target = store.drafts()[0].targets[0]
  assert.equal(target.posts[0].text, 'Thanks @Example Company')
  assert.equal(target.mentions[0].organizationId, '42')
  assert.equal(target.posts[0].mediaIds.length, 1)
  assert.equal(target.repostUrn, undefined)
  await click('Accounts')
  await click('Add account')
  await modal.getByRole('button', { name: 'LinkedIn', exact: true }).click()
  await click('Connect a company Page')
  await modal.getByText(origin + '/oauth/linkedin-page/callback').waitFor()
  assert.equal(await modal.getByLabel('Page app client secret').getAttribute('type'), 'password')
  assert.deepEqual(errors, [])
  console.log('Passed local LinkedIn Page setup, mention, repost, PDF and video controls')
} finally {
  await browser?.close()
  server.close()
  store.db.close()
  rmSync(folder, { recursive: true, force: true })
}
