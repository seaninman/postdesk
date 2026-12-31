// Exercise the patched landing Worker in Miniflare. No request reaches the
// production site, a real poll, a deployment button, or a GA collector.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

const root = resolve(process.argv[2] || '.')
const read = (name) => readFileSync(resolve(root, name))
const site = 'https://postdesk.fyi'
const tag = 'https://www.googletagmanager.com/gtag/js?id=G-YFGY5CTMYX'
const executablePath = [
  process.env.CHROME_PATH,
  chromium.executablePath(),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p))
assert(executablePath, 'Set CHROME_PATH')
const worker = new Miniflare(
  convertV4MiniflareOptions({
    workers: [
      {
        name: 'local-landing',
        compatibilityDate: '2026-01-01',
        modules: true,
        script: read('worker.mjs').toString(),
        serviceBindings: {
          ASSETS: (request) => {
            const path = new URL(request.url).pathname
            const type = path.endsWith('.webp')
              ? 'image/webp'
              : path.endsWith('.mp4')
                ? 'video/mp4'
                : 'image/png'
            return new Response(read('public' + path), { headers: { 'content-type': type } })
          },
        },
        durableObjects: { INTEREST: { className: 'HostingInterest', useSQLite: true } },
      },
    ],
  }),
)
const browser = await chromium.launch({ executablePath, headless: true })
try {
  const ctx = await browser.newContext({ serviceWorkers: 'block' })
  const external = [],
    hits = [],
    errors = [],
    actions = []
  let loaded = 0
  let failVote = false
  const routeHandler = async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === site) {
      if (url.pathname === '/api/event') actions.push(req.postDataJSON().event)
      if (failVote && url.pathname === '/api/interest' && req.method() === 'POST')
        return route.fulfill({ status: 503 })
      const headers = await req.allHeaders()
      const body = req.postDataBuffer()
      const response = await worker.dispatchFetch(url.href, {
        method: req.method(),
        headers,
        body,
        redirect: 'manual',
      })
      return route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      })
    }
    external.push(url.hostname)
    if (req.url() === tag && req.method() === 'GET') {
      assert(!req.headers().referer)
      const response = await route.fetch({ maxRedirects: 0 })
      assert.equal(response.status(), 200)
      loaded++
      return route.fulfill({ response })
    }
    if (url.pathname.endsWith('/collect')) {
      hits.push(decodeURIComponent(url.search + '\n' + (req.postData() || '')))
      return route.fulfill({ status: 204 })
    }
    errors.push('Unexpected external request to ' + url.hostname + url.pathname)
    return route.abort()
  }
  await ctx.route('**/*', routeHandler)
  const page = await ctx.newPage()
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (/content security policy|violates.*directive/i.test(m.text())) errors.push(m.text())
  })
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) =>
      console.error('Content Security Policy violation ' + e.violatedDirective),
    )
  })
  const go = (path) =>
    page.goto(site + path, { waitUntil: 'load', referer: 'https://example.test/referrer-canary' })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const cookieNames = async () => (await ctx.cookies()).map((c) => c.name)
  const recorded = (name) =>
    hits.join('\n').match(new RegExp('(?:^|[?&\\n])en=' + name + '(?:&|$|\\n)', 'g'))?.length || 0
  const until = async (condition, description) => {
    for (let i = 0; i < 100; i++) {
      if (await condition()) return
      await delay(100)
    }
    assert.fail(
      description +
        ' ' +
        JSON.stringify({ external, errors, loaded, events: hits.map((h) => h.match(/en=(\w+)/)?.[1]) }),
    )
  }
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 850 })
    await go('/')
    await button('Allow').waitFor()
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    if (process.env.PREVIEW_DIR)
      await page.screenshot({ path: resolve(process.env.PREVIEW_DIR, width + '.png') })
  }
  assert.deepEqual(external, [])
  await page.evaluate(() => window.addEventListener('click', (e) => e.preventDefault(), { once: true }))
  await page.locator('a[aria-label="GitHub repository"]').first().click()
  await until(() => actions.includes('githubClicks'), 'First-party analytics should work independently')
  await button('Decline').click()
  await go('/privacy')
  assert.equal(await button('Allow').isVisible(), false)
  assert.deepEqual(external, [])
  await page.setViewportSize({ width: 1280, height: 900 })
  await go(
    '/?email=private-canary%40example.test&utm_source=source-canary&gclid=ads-canary#fragment-canary',
  )
  await button('Analytics settings').click()
  await button('Allow').press('Enter')
  await until(() => recorded('page_view') === 1, 'Missing page view')
  assert.equal(loaded, 1)
  assert(hits[0].includes('dl=' + site + '/&'))
  const gaCookies = (await ctx.cookies()).filter((c) => c.name.includes('_ga'))
  assert(gaCookies.length >= 1)
  assert(
    gaCookies.every((c) => c.domain === 'postdesk.fyi' && c.name.startsWith('pdsite_ga') && c.secure),
  )
  assert(!hits.join('').includes('canary'), 'Unexpected URL or referrer')
  const outbound = async (selector) => {
    // Cancel navigation after the real document handlers run.
    await page.evaluate(() => window.addEventListener('click', (e) => e.preventDefault(), { once: true }))
    await page.locator(selector).first().click()
  }
  await outbound('a[aria-label="GitHub repository"]')
  await outbound('a[href^="https://deploy.workers.cloudflare.com/"]')
  failVote = true
  await page.locator('.vote').click()
  await page.getByText('Vote unavailable. Please retry.').waitFor()
  failVote = false
  await page.locator('.vote').click()
  await page.locator('.vote[aria-pressed=true]').waitFor()
  await until(
    () =>
      ['github_click', 'deploy_cloudflare_click', 'paid_hosting_vote'].every((n) => recorded(n) === 1),
    'Missing custom events',
  )
  assert.deepEqual(actions.sort(), ['deployClicks', 'githubClicks'])
  await page.reload()
  await page.locator('.vote[aria-pressed=true]').waitFor()
  await page.locator('.vote').click()
  await page.locator('.vote[aria-pressed=false]').waitFor()
  await until(() => recorded('page_view') === 2, 'Consent was not retained')
  assert((await cookieNames()).some((n) => n.startsWith('pdsite_ga')))
  await button('Analytics settings').click()
  await Promise.all([page.waitForEvent('load'), button('Decline').click()])
  assert(!(await cookieNames()).some((n) => n.startsWith('pdsite_ga')))
  const count = external.length
  await go('/docs')
  assert.equal(external.length, count)
  for (const [key, value] of [
    ['globalPrivacyControl', true],
    ['doNotTrack', '1'],
  ]) {
    const isolated = await browser.newContext({ serviceWorkers: 'block' })
    await isolated.route('**/*', routeHandler)
    const p = await isolated.newPage()
    await p.addInitScript(([k, v]) => Object.defineProperty(navigator, k, { get: () => v }), [key, value])
    await p.addInitScript(() =>
      localStorage.setItem(
        'pd.analytics.v1',
        JSON.stringify({ value: 'yes', until: Date.now() + 60000 }),
      ),
    )
    await p.goto(site + '/')
    assert.equal(await p.locator('#analytics-choice').isVisible(), false)
    assert.equal(await p.locator('#ga-settings').isVisible(), false)
    await isolated.close()
  }
  assert.equal(external.length, count)
  assert.equal(recorded('paid_hosting_vote'), 1)
  assert.equal(recorded('page_view'), 2)
  assert(!hits.join('').includes('canary'), 'Untrusted URL fields reached Google Analytics')
  assert(
    !hits.join('').includes('github.com') && !hits.join('').includes('deploy.workers.cloudflare.com'),
  )
  assert(
    !hits.join('').match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i),
    'First-party ID reached GA',
  )
  assert.deepEqual(errors, [])
  console.log(
    'Local Worker passed: opt-in, privacy signals, withdrawal, first-party counts, GA4 page views and 3 events. Google tag loads:',
    loaded,
    'CSP errors: 0. Collection requests intercepted:',
    hits.length,
  )
} finally {
  await browser.close()
  await worker.dispose()
}
