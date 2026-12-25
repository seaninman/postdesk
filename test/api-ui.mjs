// Real local server and Chromium. Both browser navigation and provider requests stay local.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { chromium } from 'playwright-core'
import { createApp } from '../server/http.mjs'
import { Store, random } from '../server/store.mjs'

const folder = mkdtempSync(join(tmpdir(), 'postdesk-api-flow-'))
const probe = createServer().listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const origin = 'http://127.0.0.1:' + port
const store = new Store({ live: true })
const browserId = store.addBrowser('Local', '@south_test')
store.create({ targets: [{ accountId: browserId, posts: [{ text: 'Sample' }] }] })
const ownerPassword = random()
const sends = []
const accessToken = random()
let activeHandle = 'wrong_account'
const photo = await sharp({ create: { width: 50, height: 50, channels: 3, background: 'red' } })
  .webp()
  .toBuffer()
let checks = 0
let creditChecks = 0
let analyticsCalls = 0
const providers = {
  refreshLinkedInPhoto: async ({ remote, tokens }) => {
    assert.equal(remote, 'Member_123')
    assert.equal(tokens.accessToken, accessToken)
    return photo
  },
  analyticsUser: async ({ remote }) => {
    analyticsCalls++
    return { data: { id: remote, public_metrics: { followers_count: 720 } } }
  },
  analyticsPosts: async ({ remote }) => {
    analyticsCalls++
    return {
      data: Array.from({ length: 10 }, (_, i) => ({
        author_id: remote,
        id: String(5550 + i),
        text: 'Field notes from our community event ' + i,
        created_at: new Date(Date.now() - (i + 1) * 86400000).toISOString(),
        public_metrics: {
          like_count: i + 1,
          impression_count: 100 * (i + 1),
          reply_count: 2,
          retweet_count: 1,
          quote_count: 0,
          bookmark_count: 3,
        },
        non_public_metrics: { user_profile_clicks: 4, url_link_clicks: 5 },
      })),
    }
  },
  credits: async (tokens) => {
    assert.equal(tokens.accessToken, accessToken)
    creditChecks++
    return { paid: 15000, free: 20500, total: 35500, expires: null }
  },
  checkReply: async ({ id }) => {
    checks++
    return {
      eligible: true,
      preview: {
        id,
        handle: '@author',
        name: 'Author',
        text: 'What is working for your team? We just released our new design and would love your feedback.\n\nWhat would you change?',
        profile_image_url: 'https://pbs.twimg.com/profile_images/22/profile.jpg',
        media: [{ url: 'https://pbs.twimg.com/media/sample.jpg', alt: 'Design sample' }],
      },
    }
  },
  configured: (p) => p === 'x',
  authorize: ({ redirectUri, state }) =>
    redirectUri + '?state=' + encodeURIComponent(state) + '&code=fixture',
  exchange: async () => ({
    identity: { id: '300', handle: '@' + activeHandle, name: 'South', photo },
    tokens: { accessToken, expiresAt: Date.now() + 3600000 },
  }),
  publish: async (data) => {
    sends.push(data)
    return { id: '345678', url: 'https://x.com/i/status/345678' }
  },
}
const { server } = createApp({
  origin,
  store,
  providers,
  ownerPassword,
  folder,
  env: {
    X_REPLY_CHECKS: 'true',
    WEBSITE_REPORTS: {
      fetch() {
        const totals = { active: 5, visitors: 4, upvotes: 1, conversionRate: 25 }
        return Response.json({ totals, converted: 1, series: [{ day: '2026-01-10', ...totals }] })
      },
    },
  },
})
server.listen(port, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  const clip = join(folder, 'clip.mp4')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=320x240:d=2',
    '-c:v',
    'libx264',
    '-threads',
    '1',
    '-movflags',
    '+faststart',
    clip,
  ])
  const executablePath = [
    process.env.CHROME_PATH,
    chromium.executablePath(),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find((x) => x && existsSync(x))
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 1320, height: 920 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => {
    if (new URL(r.request().url()).origin === origin) return r.continue()
    errors.push('Unexpected external request')
    return r.abort()
  })
  page.setDefaultTimeout(6000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const dialog = page.locator('dialog[open]')
  await page.goto(origin)
  await page.getByLabel('Owner password').fill(ownerPassword)
  await click('Sign in')
  await page.locator('.insights').waitFor()
  await click('Website')
  const website = page.locator('.websiteReport')
  await website.getByText('1 of 4').waitFor()
  await website.getByRole('button', { name: /Visitor conversion/ }).click()
  await website.getByRole('slider', { name: 'Visitor conversion by day' }).waitFor()
  assert.match(await website.innerText(), /25%/)
  await page.setViewportSize({ width: 390, height: 844 })
  await website.getByLabel('Website date range').selectOption('7')
  await website.getByText('1 of 4').waitFor()
  assert.ok(await website.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.setViewportSize({ width: 1320, height: 920 })
  await click('X performance')
  assert.equal(analyticsCalls, 0)
  await click('Write')
  const connect = async () => {
    await click('Connect @south_test to the X API')
    await click('Continue to provider')
  }
  await connect()
  await page.getByText(/Wrong X account/).waitFor()
  assert.equal(store.accounts().length, 1)
  activeHandle = 'south_test'
  await connect()
  await dialog.getByText(/@south_test · API/).waitFor()
  const avatar = dialog.locator('img.profilePhoto')
  await avatar.evaluate((img) => img.decode())
  assert.equal(await avatar.evaluate((img) => img.naturalWidth), 50)
  assert.equal((await fetch(origin + store.accounts()[1].photo)).status, 401)
  await click('Remove browser profile @south_test')
  await dialog.getByText(/Move 1 draft to/).waitFor()
  await click('Cancel')
  assert.equal(store.accounts().length, 2)
  await click('Review API delivery')
  await click('Enable API delivery')
  await click('Switch this draft to the API profile')
  await dialog.getByText(/@south_test · API/).waitFor()
  await click('Close')
  await click('Accounts')
  await click('Remove browser profile @south_test')
  await click('Move drafts and remove')
  await page.getByText('Browser profile removed').waitFor()
  assert.equal(store.accounts().length, 1)
  assert.equal(store.drafts()[0].status, 'draft')
  assert.equal(store.drafts()[0].targets[0].accountId, store.accounts()[0].id)
  await page
    .locator('article img.profilePhoto')
    .first()
    .evaluate((img) => img.decode())
  await click('Usage')
  await click('Refresh from X')
  await dialog.getByLabel('X profile').waitFor()
  assert.equal(await dialog.getByLabel('Refresh every hour').isChecked(), false)
  assert.equal(creditChecks, 0)
  await dialog.getByLabel('Refresh every hour').check()
  await click('Refresh now')
  await page.getByText('$35.50', { exact: true }).waitFor()
  await page.getByText(/Hourly sync · Next check/).waitFor()
  await click('Refresh from X')
  await click('Stop hourly')
  await page.getByText(/Hourly sync off/).waitFor()
  assert.equal(creditChecks, 1)
  await click('Write')
  await click('Add video')
  await dialog.locator('input[type=file]').setInputFiles(clip)
  await dialog.locator('video').evaluate((v) => v.play())
  await click('Attach video')
  await page.locator('article video').waitFor()
  await page.locator('article video').evaluate(async (v) => {
    await v.play()
    v.currentTime = 1
  })
  assert.equal(await button('Add image').count(), 0)
  await click('Review & publish')
  await dialog.getByText(/Public via API/).waitFor()
  await dialog.locator('video').waitFor()
  assert.equal(sends.length, 0)
  await click('Approve & publish')
  await page.getByText(/Published on/).waitFor()
  assert.equal(sends.length, 1)
  assert.equal(sends[0].tokens.accessToken, accessToken)
  assert.equal(sends[0].images[0].mime, 'video/mp4')
  assert.equal(sends[0].identity.handle, '@south_test')
  const accountId = store.accounts().find((a) => a.method === 'api').id
  store.grant('Grokbot', [accountId], random())
  const memberId = store.connect(
    'linkedin',
    { id: 'Member_123', name: 'Test Member', handle: 'Test Member' },
    { accessToken, expiresAt: Date.now() + 3600000 },
  )
  await page.reload()
  await click('LinkedIn')
  await dialog.waitFor({ state: 'detached' })
  await page.getByText(origin + '/oauth/linkedin-analytics/callback').waitFor()
  assert.equal(await page.getByLabel('Analytics client secret').getAttribute('type'), 'password')
  assert.equal(analyticsCalls, 0)
  const stub = origin + '/api/linkedin-analytics?*'
  await page.route(stub, (route) => {
    const days = Number(new URL(route.request().url()).searchParams.get('days'))
    const sample = {
      impressions: 120,
      reactions: 6,
      reposts: 1,
      comments: 2,
      engagementRate: 7.5,
      newFollowers: 3,
      engagements: 9,
    }
    const series = Array.from({ length: days }, (_, i) => ({
      ...sample,
      day: new Date(Date.now() - (days - i) * 86400000).toISOString().slice(0, 10),
    }))
    return route.fulfill({
      json: {
        connected: true,
        expires: Date.now() + 86400000,
        remaining: 1,
        lastAt: Date.now(),
        report: {
          totals: sample,
          series,
          followers: 2700,
          reach: 80,
          profileViews: 9,
          suggestedTimes: [],
          posts: [
            {
              ...sample,
              text: 'LinkedIn sample',
              accountId: memberId,
              id: 'urn:li:share:120',
              url: 'https://www.linkedin.com/feed/update/urn:li:share:120/',
              createdAt: new Date().toISOString(),
            },
          ],
        },
      },
    })
  })
  await page.goto(origin + '/?connection=insights&member=' + memberId)
  await page.locator('.insTable').getByText('LinkedIn sample').waitFor()
  await page.getByLabel('Chart metric').selectOption('reactions')
  await page.getByRole('slider', { name: 'Reactions by day' }).waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByLabel('LinkedIn date range').selectOption('7')
  await page.locator('.insBar').nth(6).waitFor()
  assert.equal(await page.locator('.insBar').count(), 7)
  assert.ok(
    await page.locator('.insights .orgbody').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  )
  assert.equal(await button('CSV').count(), 0)
  await page.setViewportSize({ width: 1320, height: 920 })
  await page.unroute(stub)
  await page.reload()
  await page.locator('.insights').waitFor()
  assert.equal(analyticsCalls, 0)
  console.log(
    'Passed Analyze landing, LinkedIn setup, simulated OAuth return, mobile report and saved-only reads',
  )
  await click('Write')
  await click('Accounts')
  await click('Refresh LinkedIn photo for Test Member')
  await dialog.locator('img[src^="/api/photos/' + memberId + '?"]').evaluate((img) => img.decode())
  await click('Close')
  await click('Workspace settings')
  const go = (name) => dialog.getByRole('navigation').getByRole('button', { name, exact: true }).click()
  const shot = async (name) => {
    if (process.env.POSTDESK_TEST_SHOT)
      await dialog.screenshot({ path: '.wrangler/setup-' + name + '.png' })
  }
  await shot('general')
  // Use the local fixture for every request, including the simulated HTTPS deployment.
  const secure = await browser.newPage()
  try {
    const deployment = 'https://workspace.example'
    await secure.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== deployment || route.request().method() !== 'GET') return route.abort()
      await route.fulfill({ response: await page.request.get(origin + url.pathname + url.search) })
    })
    await secure.goto(deployment)
    const choose = (key) =>
      secure.getByRole('button', { name: key, exact: true }).click({ timeout: 4000 })
    await choose('Agents')
    await choose('Grokbot')
    const prompt = await secure.locator('dialog code').innerText()
    assert.ok(prompt.includes(deployment + '/v2/mcp') && prompt.includes('CF-Access-Client-Secret'))
    await choose('All connections')
    await choose('Claude Code')
    const template = async () =>
      JSON.parse(await secure.locator('dialog code').innerText()).mcpServers.postdesk
    assert.deepEqual(Object.keys((await template()).headers), ['Authorization'])
    await secure.getByLabel('My API is protected by Cloudflare Access').check()
    assert.equal((await template()).headers['CF-Access-Client-Id'], '${POSTDESK_ACCESS_CLIENT_ID}')
    await choose('All connections')
    await choose('Cursor')
    assert.equal(
      (await template()).headers['CF-Access-Client-Secret'],
      '${env:POSTDESK_ACCESS_CLIENT_SECRET}',
    )
  } finally {
    await secure.close()
  }
  await go('X analytics')
  await dialog.getByLabel('Daily limit (USD)').waitFor()
  assert.equal(analyticsCalls, 0)
  await go('Agents & integrations')
  const brands = dialog.locator('.connectionGrid img')
  assert.equal(await brands.count(), 6)
  await brands.evaluateAll((images) => Promise.all(images.map((img) => img.decode())))
  for (const method of ['Grokbot', 'Claude Code', 'Cursor', 'Agent skills', 'Hosted MCP', 'Local MCP']) {
    assert.match(await button(method).locator('img').getAttribute('src'), /^data:image\/svg\+xml/)
  }
  assert.ok(
    (await dialog.locator('.writerRow img').getAttribute('src')) ===
      (await button('Grokbot').locator('img').getAttribute('src')),
  )
  await shot('agents')
  await click('Webhooks')
  await dialog.getByText('Webhooks are off').waitFor()
  await click('All connections')
  await click('REST API')
  await dialog.getByText(origin + '/v2/social-sets', { exact: true }).waitFor()
  await click('All connections')
  for (const name of ['Claude Code', 'Cursor', 'Local MCP']) {
    await click(name)
    const entry = JSON.parse(await dialog.locator('code').innerText()).mcpServers.postdesk
    if (name === 'Local MCP') assert.equal(entry.env.POSTDESK_URL, origin)
    else {
      assert.equal(entry.url, origin + '/v2/mcp')
      assert.equal(
        entry.headers.Authorization,
        name === 'Cursor' ? 'Bearer ${env:POSTDESK_TOKEN}' : 'Bearer ${POSTDESK_TOKEN}',
      )
    }
    await click('All connections')
  }
  await page.setViewportSize({ width: 360, height: 780 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot('mobile')
  const fits = () => dialog.locator('.dialogbody').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
  assert.ok(await fits())
  await click('Grokbot')
  assert.ok(await fits())
  await shot('grok')
  await dialog.getByLabel('Settings section', { exact: true }).selectOption('accounts')
  await dialog.getByText('Add account', { exact: true }).waitFor()
  await dialog.getByLabel('Settings section', { exact: true }).selectOption('agents')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1320, height: 920 })
  await click('Publishing')
  await click('Set up')
  await dialog.getByLabel(/Maximum posts/).fill('2')
  assert.ok(await button('Enable auto-publish').isDisabled())
  await dialog.getByRole('checkbox').check()
  await click('Enable auto-publish')
  await dialog.getByText('Auto-publish · @south_test').waitFor()
  assert.equal(store.agents()[0].autoPublish[accountId], 2)
  await click('Publishing')
  await click('Allow drafts')
  assert.deepEqual(store.agents()[0].accountIds, [accountId])
  await click('Grant draft access for Test Member')
  await click('Publishing')
  assert.deepEqual(store.agents()[0].accountIds, [accountId, memberId])
  await click('Remove access')
  await click('Remove draft access for Test Member')
  await click('Publishing')
  assert.deepEqual(store.agents()[0].accountIds, [accountId])
  assert.deepEqual(store.agents()[0].autoPublish, { [accountId]: 2 })
  await click('Turn off')
  await dialog.getByText('New agent').waitFor()
  assert.deepEqual(store.agents()[0].autoPublish, {})
  assert.equal(sends.length, 1)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  // Simulate only the cloud grant response. Never touch the OS clipboard.
  const oneTimeKey = random()
  await page.route(origin + '/api/grant', (route) => route.fulfill({ json: { token: oneTimeKey } }))
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          window.copied = value
        },
      },
    })
  })
  await click('Agents')
  await click('Grokbot')
  await click('Copy prompt')
  const prompt = await page.evaluate(() => window.copied)
  assert.ok(prompt.includes(origin + '/v2/mcp') && prompt.includes('list_social_sets'))
  assert.ok(!prompt.includes(oneTimeKey))
  await click('New agent')
  await page.getByLabel('Agent name').fill('Sample writer')
  await dialog.getByText(/@south_test · API/).click()
  await click('Create draft-only key')
  const field = dialog.getByLabel('Draft-only key')
  assert.equal(await field.getAttribute('type'), 'password')
  await click('Show key')
  assert.equal(await field.getAttribute('type'), 'text')
  await click('Hide key')
  await click('Copy key')
  await page.getByText('Key copied').waitFor()
  assert.ok(await page.evaluate((key) => window.copied === key, oneTimeKey))
  await click('Continue setup')
  await dialog.getByText('Copy prompt').waitFor()
  assert.ok(!(await dialog.innerText()).includes(oneTimeKey))
  await click('Close')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await page.getByLabel('Draft-only key').count(), 0)
  assert.ok(
    await page.evaluate(
      (key) =>
        ![
          document.body.innerHTML,
          JSON.stringify(localStorage),
          JSON.stringify(sessionStorage),
          location.href,
        ].some((v) => v.includes(key)),
      oneTimeKey,
    ),
  )
  console.log('Passed masked one-time cloud key handoff with a simulated clipboard')
  const id = '1234567890123456789'
  const draft = store.create({
    title: 'Reply via browser',
    targets: [
      {
        accountId: store.accounts().find((a) => a.method === 'api').id,
        replyTo: id,
        posts: [{ text: 'Draft reply' }],
      },
    ],
  })
  let lookups = 0
  await page.route(origin + '/api/reply-preview', (r) => {
    assert.deepEqual(r.request().postDataJSON(), {
      draftId: draft.id,
      id,
      accountId: draft.targets[0].accountId,
    })
    return r.fulfill({
      json: {
        preview:
          ++lookups === 1 ? null : { id, handle: '@author', name: 'Author', text: 'Original <img> text' },
      },
    })
  })
  await page.reload()
  await click('Write')
  const original = page.locator('.column .original')
  await original.getByText('Public preview unavailable.').waitFor()
  assert.equal(await original.locator('a').getAttribute('href'), 'https://x.com/i/status/' + id)
  await original.getByText('Retry preview').click()
  await original.getByText('Original <img> text').waitFor()
  assert.equal(await original.locator('img').count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Schedule', exact: true }).count(), 0)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Reply on X', exact: true }).waitFor()
  assert.ok(await original.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  console.log('Passed public reply fallback, retry and mobile layout for an API account')
  await click('Hide sidebar')
  await click('Close preview')
  await click('Check reply')
  await dialog.getByText(/One paid X API request/).waitFor()
  assert.equal(checks, 0)
  await page.unroute(origin + '/api/reply-preview')
  await page.route('https://pbs.twimg.com/**', (r) =>
    r.fulfill({ body: photo, contentType: 'image/webp' }),
  )
  await click('Use X credits and check')
  await original.getByAltText('Design sample').waitFor()
  await original.locator('img').evaluateAll((els) => Promise.all(els.map((img) => img.decode())))
  assert.equal(await original.locator('img').count(), 2)
  assert.equal(checks, 1)
  assert.ok(await original.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.setViewportSize({ width: 1320, height: 920 })
  await button('Review & publish').waitFor()
  assert.equal(await button('Schedule').count(), 1)
  assert.equal((await original.boundingBox()).width, 568)
  await click('Edit link')
  assert.equal(await dialog.getByLabel('Original post URL').inputValue(), 'https://x.com/i/status/' + id)
  await dialog.getByLabel('Original post URL').fill('https://x.com/another/status/9999')
  await page.route(origin + '/api/reply-preview', (r) => r.fulfill({ json: { preview: null } }))
  await click('Save options')
  await button('Reply on X').waitFor()
  assert.equal(await original.locator('img').count(), 0)
  assert.equal(
    await original.locator('.originalMeta').getAttribute('href'),
    'https://x.com/i/status/9999',
  )
  assert.equal(checks, 1)
  assert.equal(sends.length, 1)
  console.log('Passed payment confirmation, checked reply, attachments and clearing a changed target')
  if (!(await button('Analyze').isVisible())) await click('Show sidebar')
  await click('Analyze')
  await click('Workspace settings')
  await go('X analytics')
  await dialog.getByLabel('Daily limit (USD)').fill('0.06')
  await click('Save settings')
  await button('Load recent posts').waitFor()
  assert.equal(analyticsCalls, 0)
  await click('Analytics settings')
  assert.equal(await dialog.getByLabel('Daily limit (USD)').inputValue(), '0.06')
  const frequency = dialog.getByLabel(/Automatic refresh/)
  assert.equal(await frequency.inputValue(), '24')
  await frequency.selectOption('6')
  const profileChoice = dialog.getByRole('checkbox').first()
  await profileChoice.check()
  assert.equal(await button('Enable automatic reads · $0.24').isDisabled(), true)
  await frequency.selectOption('24')
  assert.equal(await button('Enable daily reads · $0.06').isDisabled(), false)
  await profileChoice.uncheck()
  await click('Save settings')
  await click('Load recent posts')
  assert.equal(analyticsCalls, 0)
  await click('Refresh now · $0.06')
  await page.getByText('5,500', { exact: true }).waitFor()
  assert.equal(analyticsCalls, 2)
  await page.getByLabel('Analytics account').selectOption(String(store.accounts()[0].id))
  await page.getByLabel('Date range').selectOption('90')
  await page.locator('.insTimes b').first().waitFor()
  await page.getByLabel('Chart metric').selectOption('followers')
  await page.getByRole('slider', { name: 'Followers by day' }).press('End')
  await page.getByLabel('Rank posts by').selectOption('likes')
  await page.getByLabel('Filter posts').fill('event 4')
  assert.equal(await page.locator('.insTable tbody tr').count(), 1)
  await page.getByLabel('Chart metric').selectOption('impressions')
  await page.getByLabel('Date range').selectOption('30')
  await page.locator('.insGraph').waitFor()
  if (process.env.POSTDESK_TEST_SHOT) await page.screenshot({ path: '.wrangler/analytics-desktop.png' })
  await click('Refresh from X')
  assert.equal(await button('Refresh now · $0.06').isDisabled(), true)
  await click('Adjust daily limit')
  assert.equal(await dialog.getByLabel('Daily limit (USD)').inputValue(), '0.06')
  assert.equal(analyticsCalls, 2)
  await click('Close')
  await page.setViewportSize({ width: 390, height: 844 })
  if (await button('Hide sidebar').isVisible()) await click('Hide sidebar')
  assert.ok(
    await page.locator('.insights .orgbody').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  )
  if (process.env.POSTDESK_TEST_SHOT) await page.screenshot({ path: '.wrangler/analytics-mobile.png' })
  await click('Publishing activity')
  await page.locator('.numbers').waitFor()
  assert.equal(analyticsCalls, 2)
  console.log('Passed analytics budgeting, manual refresh, ranking, desktop and mobile reports')
  assert.deepEqual(errors, [])
  console.log(
    'Passed wrong-account protection, OAuth profile selection, delivery opt-in, MP4 preview and simulated API publishing',
  )
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
  store.db.close()
  rmSync(folder, { recursive: true, force: true })
}
