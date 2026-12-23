import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createApp } from '../server/http.mjs'
import { Store } from '../server/store.mjs'

// An isolated, unscheduled simulation with no credentials or off-site requests.
const folder = mkdtempSync(join(tmpdir(), 'postdesk-formats-'))
const probe = createServer().listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = probe.address().port,
  origin = 'http://127.0.0.1:' + port
probe.close()
const store = new Store()
const x = store.connect('x', { id: '123', name: 'Sample', handle: '@sample' })
const li = store.connect('linkedin', { id: 'abc', name: 'Example', handle: 'Example' })
const draft = store.create({
  targets: [
    { accountId: x, posts: [{ text: 'Which one?' }] },
    { accountId: li, posts: [{ text: '' }] },
  ],
})
const { server } = createApp({ store, origin, folder })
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
  browser = await chromium.launch({ headless: true, executablePath })
  const p = await browser.newPage({ viewport: { width: 1440, height: 940 } })
  const errors = []
  p.setDefaultTimeout(5000)
  p.on('pageerror', (error) => errors.push(error.message))
  await p.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    errors.push('Off-site request')
    return route.abort()
  })
  const button = (name) => p.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const dlg = p.locator('dialog')
  const format = async (kind) => {
    await click('Post options')
    await dlg.getByLabel('Format').selectOption(kind)
  }
  const options = async () => {
    await dlg.getByLabel('Option 1').fill('A')
    await dlg.getByLabel('Option 2').fill('a')
    assert.equal(await button('Apply options').isDisabled(), true)
    await dlg.getByLabel('Option 2').fill('B')
    await click('Add option')
    await dlg.getByLabel('Option 3', { exact: true }).fill('C')
    await click('Remove option 3')
  }
  const review = async () => {
    await p.locator('button.primary').filter({ hasText: 'Review' }).click()
    await dlg.locator('.reviewblock').first().waitFor()
  }
  await p.goto(origin)
  await click('Write')
  await format('article')
  await dlg.getByLabel('Article title').fill('An article')
  await click('Apply options')
  await p.getByLabel('Post 1', { exact: true }).fill('# Header\n> Quote\nhttps://x.com/i/status/123')
  await p.locator('.device .articleView .header-one').waitFor()
  assert.equal(await button('Add to thread').count(), 0)
  const [file] = await Promise.all([p.waitForEvent('download'), click('Export Markdown')])
  assert.match(readFileSync(await file.path(), 'utf8'), /^# An article\n\n# Header/)
  await review()
  assert.match(await dlg.innerText(), /Embedded X post 123/)
  await click('Close')
  await format('post')
  await click('Apply options')
  await p.getByLabel('Post 1', { exact: true }).fill('Which one?')
  await click('Add to thread')
  await p.getByLabel('Post 2', { exact: true }).fill('And why?')
  await format('poll')
  await options()
  await dlg.getByLabel('Who can reply').selectOption('following')
  await dlg.getByLabel('Add a thread finisher').check()
  await dlg.getByLabel('Closing message').fill('Share the original')
  await click('Apply options')
  await p.locator('.device .finisherCard').waitFor()
  assert.equal(await p.locator('article').first().getByRole('button', { name: 'Add image' }).count(), 0)
  await p.locator('.target').nth(1).click()
  await click('Hide sidebar')
  await click('Close preview')
  await p.setViewportSize({ width: 390, height: 844 })
  await format('poll')
  await options()
  await dlg.getByLabel('Question').fill('Is it useful?')
  await dlg.getByLabel('Duration').selectOption('4320')
  assert.ok(await dlg.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await click('Apply options')
  await review()
  assert.equal(await dlg.locator('.ballotCard').count(), 2)
  assert.match(await dlg.innerText(), /People you follow/)
  assert.match(await dlg.innerText(), /Share the original/)
  assert.match(await dlg.innerText(), /Is it useful\?/)
  await click('Simulate publish')
  await p.getByText('Simulated locally on', { exact: false }).waitFor()
  const saved = store.draft(draft.id)
  assert.equal(saved.status, 'posted')
  assert.equal(saved.receipts.length, 4)
  assert.equal(saved.targets[1].poll.durationMinutes, 4320)
  assert.deepEqual(errors, [])
  console.log(
    'Passed article export, native previews, poll editing, reply audience, thread finisher and simulated approval.',
  )
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
  store.db.close()
  rmSync(folder, { recursive: true, force: true })
}
