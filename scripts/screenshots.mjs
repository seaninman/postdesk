// Render the README using a fresh in-memory workspace and fictional data only.
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DateTime } from 'luxon'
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
  const id = store.create({ title, tags, targets }).id
  store.run('UPDATE drafts SET author=?, updatedAt=? WHERE id=?', author, updatedAt, id)
}
store.grant('Grokbot', [1, 2, 4], random())
const nextWeek = DateTime.now().setZone(store.zone).startOf('week').plus({ weeks: 1 })
for (const [day, hour, accountId, text] of [
  [0, 9, 1, 'Map labels now stay readable at every zoom level.'],
  [0, 14, 4, 'How we designed Paperplane for a train ride without Wi-Fi.'],
  [1, 11, 2, 'Try our new shortcut to reschedule a focus block.'],
  [2, 9, 4, 'A look behind the scenes with our map design team.'],
  [2, 15, 1, 'Three coastal hikes within an hour of the city.'],
  [3, 12, 3, 'Field notes from a week of offline testing.'],
  [4, 10, 1, 'A weekend guide with room for a detour.'],
  [5, 13, 2, 'Set quiet hours for your weekend.'],
]) {
  const draft = store.create({ title: text, targets: [{ accountId, posts: [{ text }] }] })
  const at = nextWeek.plus({ days: day, hours: hour }).toUTC().toISO()
  store.run("UPDATE drafts SET status='scheduled',scheduledAt=? WHERE id=?", at, draft.id)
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
  await page.mouse.move(0, 0)
  await page.screenshot({ path: 'docs/workspace.png', animations: 'disabled' })
  await button('Agents')
  await page.getByRole('button', { name: 'Hosted MCP', exact: true }).waitFor()
  await page.locator('dialog img').evaluateAll((imgs) => Promise.all(imgs.map((i) => i.decode())))
  await page.locator('dialog').screenshot({ animations: 'disabled', path: 'docs/agents.png' })
  await button('Close')
  await button('Accounts')
  await button('Add account')
  await page.getByText('Set up X API').waitFor()
  await page.locator('dialog').screenshot({ animations: 'disabled', path: 'docs/accounts.png' })
  await button('Set up X API')
  await button('Close')
  await page.locator('.snippet').nth(1).click()
  await button('Draft actions')
  await button('Finish in browser')
  await page.getByText('Publish to X', { exact: true }).waitFor()
  await page.locator('dialog').screenshot({ animations: 'disabled', path: 'docs/handoff.png' })
  await button('Close')
  await page.setViewportSize({ width: 1480, height: 1300 })
  await button('Plan')
  await button('Next week')
  await page.locator('.planCard.scheduled').first().waitFor()
  await page.mouse.move(0, 0)
  await page.screenshot({ path: 'docs/calendar.png', animations: 'disabled' })
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
  sample.db.close()
  store.db.close()
  rmSync(folder, { recursive: true, force: true })
}
