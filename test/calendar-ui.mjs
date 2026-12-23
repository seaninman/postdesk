import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { chromium } from 'playwright-core'
import { DateTime } from 'luxon'
import { Store } from '../server/store.mjs'
import { createApp } from '../server/http.mjs'

const socket = createServer().listen(0, '127.0.0.1')
await once(socket, 'listening')
const port = socket.address().port
const origin = 'http://127.0.0.1:' + port
socket.close()
const store = new Store()
const a = store.connect('x', { id: '1', handle: '@sample', name: 'Example' })
store.connect('x', { id: '2', handle: '@other', name: 'Second' })
const nextWeek = DateTime.now().setZone(store.zone).startOf('week').plus({ weeks: 1 })
const at = (hour) => nextWeek.set({ hour }).toUTC().toISO()
const draft = (title) => store.create({ title, targets: [{ accountId: a, posts: [{ text: title }] }] })
const draftId = draft('Unplanned example').id
const scheduled = draft('Scheduled example')
store.change(scheduled.id, scheduled.version, 'approve', at(9))
const { server } = createApp({ store, origin, env: {} })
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
  assert(executablePath, 'Set CHROME_PATH to a local Chrome or Chromium executable')
  browser = await chromium.launch({ headless: true, executablePath })
  const page = await browser.newPage({ viewport: { width: 1440, height: 910 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== origin) errors.push('Unexpected outbound URL')
  })
  const btn = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => btn(name).click()
  const dialog = page.locator('dialog')
  // Existing performance history is a fixture. No refresh or provider request.
  await page.route('**/api/analytics', (route) =>
    route.fulfill({ json: { suggestedTimes: { [a]: [{ weekday: 1, time: '13:00' }] } } }),
  )
  await page.goto(origin)
  await click('Plan')
  await click('Next week')
  await page.locator('.hourGrid').waitFor()
  await page.locator('.planAccounts button').first().click()
  await page.locator('.timeSlot').first().waitFor()
  await page.locator('[data-hour="13"] .timeSlot.best').waitFor()
  await click('Posting times')
  await dialog.getByLabel('Posting time', { exact: true }).fill('10:00')
  await dialog.getByLabel('Add time to').selectOption('0')
  await click('Add')
  await click('Save times')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(store.account(a).weeklySlots[0], ['09:00', '10:00', '15:00'])
  assert.deepEqual(store.account(a).weeklySlots[1], ['09:00', '15:00'])
  await page.locator('[data-hour="10"] .timeSlot').first().click()
  await dialog.getByRole('combobox', { name: 'Draft' }).selectOption(String(draftId))
  await click('Plan draft')
  await page.locator('.planCard.draft').waitFor()
  assert.equal(store.draft(draftId).planAt, at(10))
  assert.equal(store.draft(draftId).status, 'draft')
  await page.locator('.planCard.scheduled').dragTo(page.locator('[data-hour="11"] .planCell').first())
  await btn('Confirm reschedule').waitFor()
  assert.equal(store.draft(scheduled.id).scheduledAt, at(9))
  await click('Confirm reschedule')
  await page.locator('[data-hour="11"] .planCard.scheduled').waitFor()
  assert.equal(store.draft(scheduled.id).scheduledAt, at(11))
  await click('Change time for Scheduled example')
  await dialog
    .locator('input[type=datetime-local]')
    .fill(nextWeek.set({ hour: 12 }).toFormat("yyyy-MM-dd'T'HH:mm"))
  const pending = store.draft(scheduled.id)
  store.change(scheduled.id, pending.version, 'reschedule', at(14))
  await click('Confirm reschedule')
  await dialog.getByText(/Draft changed/).waitFor()
  assert.equal(store.draft(scheduled.id).scheduledAt, at(14))
  await click('Close')
  await click('Posting times')
  await click('Save times')
  await page.locator('[data-hour="14"] .planCard.scheduled').waitFor()
  await click('Change time for Scheduled example')
  await click('Unschedule')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(store.draft(scheduled.id).status, 'draft')
  await click('Filtered')
  await dialog.getByLabel('Status').selectOption('posted')
  await click('Done')
  assert.equal(await page.locator('.planCard').count(), 0)
  await click('Clear filters')
  await click('Display')
  await dialog.getByLabel('Display timezone').selectOption('UTC')
  await click('Done')
  await page
    .locator('[data-hour="' + DateTime.fromISO(at(10), { zone: 'UTC' }).hour + '"] .planCard.draft')
    .waitFor()
  await click('Month')
  await page.locator('.dateGrid').waitFor()
  assert.ok((await page.locator('.planDates .planCell').count()) >= 28)
  await page.keyboard.press('f')
  await page.locator('.tabs button.selected').filter({ hasText: 'Flex' }).waitFor()
  await page.setViewportSize({ width: 375, height: 775 })
  await page.locator('.agendaGrid').waitFor()
  await click('Plan')
  await click('Week')
  await page.locator('.planDate .icon').first().click()
  await dialog.getByLabel('Post', { exact: true }).fill('Phone draft')
  await dialog.getByLabel('Tags').fill('phone, tests')
  await click('Create planned draft')
  await page.locator('.planCard').filter({ hasText: 'Phone draft' }).waitFor()
  await click('Change time for Phone draft')
  await click('Remove planned date')
  await dialog.waitFor({ state: 'hidden' })
  const phone = store.drafts().find((d) => d.tags.includes('phone'))
  assert.equal(phone.status, 'draft')
  assert.equal(phone.planAt, null)
  await click('Posting times')
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await click('Close')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.ok(await page.locator('.calendar').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await page.locator('.planInfo').first().click()
  await click('Schedule')
  await dialog.getByText('Suggested time', { exact: false }).first().waitFor()
  await dialog
    .locator('input[type=datetime-local]')
    .fill(nextWeek.set({ hour: 13 }).toFormat("yyyy-MM-dd'T'HH:mm"))
  await click('Save as planned draft')
  await click('Show sidebar')
  await click('Plan')
  assert.equal(store.draft(draftId).planAt, at(13))
  assert.equal(store.draft(draftId).status, 'draft')
  assert.deepEqual(errors, [])
  console.log(
    'Calendar passed desktop and mobile planning, slots, filter, timezone, reschedule and cancel',
  )
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
  store.db.close()
}
