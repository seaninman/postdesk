// Render the README using a fresh in-memory workspace and fictional data only.
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { Store, random } from '../server/store.mjs'
import { createApp } from '../server/http.mjs'
import { seed } from '../server/sample.mjs'
import { createServer } from 'node:net'
const probe = createServer().listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const origin = 'http://127.0.0.1:' + port
const sample = new Store()
await seed(sample)
const store = new Store({ live: true })
for (const a of sample.accounts()) {
  if (a.platform === 'x')
    store.connect('x', { id: String(a.id), name: a.name, handle: a.handle }, { accessToken: random() })
  else
    store.connect(
      'linkedin',
      { id: 'example', name: a.name, handle: a.handle },
      { accessToken: random() },
    )
}
const image = sample.image(1)
store.insertImage(image.bytes, image.mime, image.alt)
for (const draft of sample.drafts().filter((d) => d.status === 'draft')) {
  const { title, tags, targets, author, updatedAt } = draft
  const id = store.create({ title, tags, targets: targets.slice(0, 1) }).id
  store.run('UPDATE drafts SET author=?, updatedAt=? WHERE id=?', author, updatedAt, id)
}
const folder = mkdtempSync(join(tmpdir(), 'postdesk-capture-'))
const ownerPassword = random()
const { server } = createApp({ store, folder, origin, ownerPassword, env: {} })
server.listen(port, '127.0.0.1')
let browser
try {
  const executablePath = [
    process.env.CHROME_PATH,
    chromium.executablePath(),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find((p) => p && existsSync(p))
  browser = await chromium.launch({ executablePath, headless: true })
  const ctx = await browser.newContext({
    viewport: { width: 1480, height: 1000 },
    serviceWorkers: 'block',
  })
  await ctx.route('**/*', (r) =>
    new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
  )
  const login = await ctx.request.post(origin + '/api/login', {
    headers: { origin, 'x-postdesk': 'owner' },
    data: { password: ownerPassword },
  })
  if (!login.ok()) throw new Error('Fixture login failed')
  const page = await ctx.newPage()
  page.setDefaultTimeout(5000)
  await page.goto(origin, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'Write', exact: true }).click()
  await page.locator('article').first().waitFor()
  await page.evaluate(() => document.fonts.ready)
  const button = (name) => page.getByRole('button', { name, exact: true }).click()
  await page.screenshot({ path: 'docs/workspace.png' })
  await button('Accounts')
  await button('Add account')
  await page.getByText('Set up X API').waitFor()
  await page.locator('dialog').screenshot({ path: 'docs/accounts.png' })
  await button('Set up X API')
  await button('Close')
  await page.locator('.snippet').nth(1).click()
  await button('Draft actions')
  await button('Finish in browser')
  await page.getByText('Publish to X', { exact: true }).waitFor()
  await page.locator('dialog').screenshot({ path: 'docs/handoff.png' })
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
  sample.db.close()
  store.db.close()
  rmSync(folder, { recursive: true, force: true })
}
