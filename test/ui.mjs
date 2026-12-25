import { unzipSync } from 'fflate'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { Store, random } from '../server/store.mjs'
import { seed } from '../server/sample.mjs'
import { createApp } from '../server/http.mjs'
import { createServer } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const temp = mkdtempSync(join(tmpdir(), 'postdesk-ui-'))
const socket = createServer().listen(0, '127.0.0.1')
await once(socket, 'listening')
const port = socket.address().port,
  origin = 'http://127.0.0.1:' + port
socket.close()
const store = new Store()
await seed(store)
const { server } = createApp({ store, folder: temp, origin })
server.listen(port, '127.0.0.1')
let browser
try {
  const exe = [
    process.env.CHROME_PATH,
    chromium.executablePath(),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find((p) => p && existsSync(p))
  assert(exe, 'Set CHROME_PATH to a local Chrome or Chromium executable')
  browser = await chromium.launch({ headless: true, executablePath: exe })
  const p = await browser.newPage({ viewport: { width: 1440, height: 910 } })
  const errors = []
  p.on('pageerror', (err) => errors.push(err.message))
  p.on('request', (r) => {
    if (new URL(r.url()).origin !== origin) errors.push('Unexpected outbound URL')
  })
  p.setDefaultTimeout(4000)
  const btn = (name) => p.getByRole('button', { name, exact: true })
  const click = async (name) => btn(name).click()
  const dlg = p.locator('dialog')
  const text = (selector) => p.locator(selector).innerText()
  await p.goto(origin)
  await p.locator('.insights').waitFor()
  await p.emulateMedia({ colorScheme: 'dark' })
  await p.locator('html[data-theme="dark"]').waitFor()
  assert.equal(await p.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(19, 25, 35)')
  await click('Workspace settings')
  await dlg.getByLabel('Appearance').selectOption('light')
  await p.reload()
  await p.locator('html[data-theme="light"]').waitFor()
  await p.emulateMedia({ colorScheme: 'light' })
  await click('Write')
  await p.waitForSelector('article')
  const originalTitle = await p.getByLabel('Draft title').inputValue()
  await p.getByLabel('Draft title').fill('Testing revisions')
  await click('Comments')
  await dlg.getByLabel('New comment').fill('Review this')
  await click('Add comment')
  await click('Reply')
  await dlg.getByRole('textbox').fill('Handled')
  await click('Add reply')
  await dlg.getByText('Handled').waitFor()
  await click('Resolve')
  await btn('Reopen').waitFor()
  await p.keyboard.press('Escape')
  await p.locator('.detail button').first().click()
  await dlg
    .getByRole('button', { name: /^Version / })
    .first()
    .click()
  await dlg.getByRole('button', { name: /^Restore version/ }).click()
  await p.waitForFunction(
    (title) => document.querySelector('[aria-label="Draft title"]').value === title,
    originalTitle,
  )
  console.log('Passed appearance, comments, resolution, and revision restore')
  assert.equal(await p.locator('article').count(), 2)
  assert.equal(await p.locator('.device .gallery img').count(), 1)
  await p.locator('.target').nth(1).click()
  await p.waitForSelector('.device.li')
  await click('Desktop preview')
  await p.waitForSelector('.device.large')
  await click('Plan')
  await p.waitForSelector('.calendar')
  await click('Next week')
  await click('Previous week')
  assert.deepEqual(
    await p
      .locator('.session button')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label'))),
    ['Usage', 'Trash', 'Workspace settings'],
  )
  await click('Usage')
  await p.getByText('No X API activity recorded.').waitFor()
  await click('Set balance')
  await dlg.getByLabel('Paid credits (USD)').fill('8.40')
  await dlg.getByLabel('Free credits (USD)').fill('0')
  await click('Save balance')
  await p
    .locator('.usageNotice')
    .getByText(/Very low/)
    .waitFor()
  await click('Alerts')
  await dlg.getByLabel('Critical (USD)').fill('9')
  await click('Save alerts')
  await p
    .locator('.usageNotice')
    .getByText(/Critical/)
    .waitFor()
  await click('Write')
  await p.locator('.usageFloat').waitFor()
  await click('Dismiss credit alert')
  await click('Usage')
  await click('Update balance')
  await dlg.getByLabel('Paid credits (USD)').fill('55')
  await dlg.getByLabel('Free credits (USD)').fill('5')
  await click('Save balance')
  await p.getByText('Healthy', { exact: true }).waitFor()
  await click('Analyze')
  await click('Publishing activity')
  await p.waitForSelector('.numbers')
  await click('Write')
  await click('Accounts')
  await click('Add account')
  await p.getByLabel('Display name').fill('Other team')
  await p.getByLabel('X handle').fill('other_team')
  await click('Add demo profile')
  await dlg.getByText('@other_team', { exact: false }).click()
  await click('New draft')
  const title = p.getByLabel('Draft title')
  await title.fill('Discard sample')
  const discard = async (name = 'Discard sample') => {
    await click('Draft actions')
    await click('Move to Trash')
    await dlg.getByText(name).waitFor()
    await dlg.getByRole('button', { name: 'Move to Trash', exact: true }).click()
    await p.getByText(/Moved to Trash ·/).waitFor()
  }
  await discard()
  await p.locator('.session').getByRole('button', { name: 'Trash' }).click()
  await btn('Restore draft').waitFor()
  await p.locator('.trashNotice').waitFor()
  await click('Restore draft')
  await p.getByText('Draft restored').waitFor()
  assert.equal(await title.inputValue(), 'Discard sample')
  await discard()
  await click('Filter drafts')
  await p.locator('.pop').getByRole('button', { name: 'Trash', exact: true }).click()
  await click('Delete permanently')
  await click('Cancel')
  assert.equal(store.drafts().find((d) => d.title === 'Discard sample').status, 'trashed')
  await click('Delete permanently')
  await dlg.getByRole('button', { name: 'Delete permanently', exact: true }).click()
  await p.getByText('Draft deleted permanently').waitFor()
  assert.equal(
    store.drafts().some((d) => d.title === 'Discard sample'),
    false,
  )
  await click('Back to drafts')
  await click('New draft')
  console.log('Passed trash navigation, restore, cancellation, and permanent deletion')
  await title.fill('Smoke test')
  await p.getByLabel('Post 1', { exact: true }).fill('First entry')
  await click('Add to thread')
  await p.getByLabel('Post 2', { exact: true }).fill('Second entry')
  await p.getByRole('button', { name: 'Add image' }).first().click()
  await p
    .locator('input[type=file]')
    .setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: store.image(1).bytes })
  await p.getByLabel('Image description').fill('Sample alt')
  await click('Attach image')
  await p.locator('.postbody img').first().waitFor()
  await click('Choose destinations')
  await dlg.getByText('LinkedIn · ID 4').click()
  await click('Apply destinations')
  await p.locator('.target').nth(1).click()
  await p.getByLabel('Post 1', { exact: true }).fill('Separate LinkedIn version')
  await click('Schedule')
  await click('Review schedule')
  assert.match(await dlg.innerText(), /Second entry/)
  assert.match(await dlg.innerText(), /Separate LinkedIn version/)
  assert.match(await dlg.innerText(), /Sample alt/)
  await click('Simulate schedule')
  await click('Cancel schedule')
  await p.locator('button.primary').filter({ hasText: 'Review' }).click()
  await click('Simulate publish')
  await p.getByText('Simulated locally on', { exact: false }).waitFor()
  const posted = store.drafts().find((d) => d.title === 'Smoke test')
  assert.equal(posted.status, 'posted')
  assert.deepEqual(
    posted.receipts.map((r) => r.accountId),
    [5, 5, 4],
  )
  console.log(
    'Passed desktop, calendar, profile creation, thread, images, cross-post, schedule, cancel and simulated delivery',
  )
  await click('Agents')
  await click('Hosted MCP')
  await dlg.getByText(origin + '/v2/mcp', { exact: true }).waitFor()
  await click('All connections')
  await click('Agent skills')
  const link = await dlg.getByRole('link', { name: 'Download agent skill' }).getAttribute('href')
  const archive = await p.request.get(origin + link)
  assert.equal(archive.status(), 200)
  const files = unzipSync(await archive.body())
  assert.deepEqual(Object.keys(files), ['postdesk/SKILL.md'])
  assert.deepEqual(Buffer.from(files['postdesk/SKILL.md']), readFileSync('skills/postdesk/SKILL.md'))
  await click('All connections')
  await click('New agent')
  await p.getByLabel('Agent name').fill('Test writer')
  await dlg.getByText('Other team').click()
  await click('Create draft-only key')
  await dlg.getByText('Agent key saved').waitFor()
  const file = await dlg.locator('code').innerText()
  assert(file.startsWith(temp))
  await click('Done')
  const hosted = new Client({ name: 'ui-test', version: '1.0' })
  await hosted.connect(
    new StreamableHTTPClientTransport(new URL(origin + '/v2/mcp'), {
      requestInit: { headers: { authorization: 'Bearer ' + readFileSync(file, 'utf8').trim() } },
    }),
  )
  const listed = await hosted.callTool({ name: 'list_social_sets', arguments: {} })
  assert.equal(JSON.parse(listed.content[0].text).count, 1)
  await hosted.close()
  const client = new Client({ name: 'ui-test', version: '1.0' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['server/mcp.mjs'],
      env: { POSTDESK_TOKEN_FILE: file, POSTDESK_URL: origin },
    }),
  )
  try {
    const sets = await client.callTool({ name: 'list_social_sets', arguments: {} })
    assert.equal(JSON.parse(sets.content[0].text).count, 1)
    const input = {
      social_set_id: 5,
      idempotency_key: 'create-1',
      draft_title: 'From MCP',
      platforms: { x: { posts: [{ text: 'Draft via stdio' }] } },
    }
    const result = await client.callTool({ name: 'create_draft', arguments: input })
    assert.equal(JSON.parse(result.content[0].text).status, 'draft')
    const repeat = await client.callTool({ name: 'create_draft', arguments: input })
    assert.equal(JSON.parse(repeat.content[0].text).id, JSON.parse(result.content[0].text).id)
    const blocked = await client.callTool({
      name: 'create_draft',
      arguments: { ...input, social_set_id: 1, idempotency_key: 'create-2' },
    })
    assert.equal(blocked.isError, true)
    await click('Agents')
    await click('Revoke')
    await click('Revoke access')
    await dlg.getByText('New agent').waitFor()
    const denied = await client.callTool({ name: 'list_social_sets', arguments: {} })
    assert.equal(denied.isError, true)
  } finally {
    await client.close()
  }
  console.log(
    'Passed owner grant, real stdio MCP and HTTP handoff, duplicate prevention, scoped denial and revocation',
  )
  await p.setViewportSize({ width: 390, height: 844 })
  await p.reload()
  await p.locator('.insights').waitFor()
  await click('Show sidebar')
  await click('Write')
  await p.waitForSelector('article')
  assert.equal(await p.getByLabel('Draft title').inputValue(), 'From MCP')
  await click('Toggle preview')
  await p.getByText('Draft via stdio', { exact: true }).last().waitFor()
  await click('Close preview')
  await discard('From MCP')
  await click('Show sidebar')
  await p.locator('.session').getByRole('button', { name: 'Trash' }).click()
  await p.locator('.snippet').filter({ hasText: 'From MCP' }).click()
  await btn('Restore draft').waitFor()
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await click('Delete permanently')
  await click('Cancel')
  await click('Restore draft')
  await p.getByText('Draft restored').waitFor()
  await click('Show sidebar')
  await p.locator('.switcher').click()
  await dlg.getByText('Sundial', { exact: true }).click()
  await p.getByText('Sundial', { exact: true }).first().waitFor()
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await click('Show sidebar')
  await click('Usage')
  await p.getByText('$60.00', { exact: true }).waitFor()
  await click('30 days')
  await click('By activity')
  assert.ok(await p.locator('.usageScroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.deepEqual(errors, [])
  console.log('Passed mobile layout, preview, account switching and no outbound browser requests')
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
  store.db.close()
  rmSync(temp, { recursive: true, force: true })
}
