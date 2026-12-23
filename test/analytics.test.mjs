import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store, random } from '../server/store.mjs'
import { analyticsMeter } from '../server/analytics.mjs'
import { usageMeter } from '../server/usage.mjs'
import { createCloudApp } from '../cloud/http.mjs'
import { createProviders } from '../server/providers.mjs'

const day = 86400000
const start = Date.parse('2026-03-07T15:00Z')
function sample(id = '51', remote = '123', age = 1) {
  return {
    id,
    author_id: remote,
    created_at: new Date(start - age * day).toISOString(),
    text: 'private fixture ' + id,
    public_metrics: {
      like_count: 10,
      reply_count: 4,
      retweet_count: 2,
      quote_count: 1,
      impression_count: 200,
      bookmark_count: 3,
    },
    non_public_metrics: { user_profile_clicks: 6, url_link_clicks: 2 },
  }
}
function fixture(t, live = true) {
  t.mock.timers.enable({ apis: ['Date'], now: start })
  const store = new Store({ live })
  t.after(() => store.db.close())
  const connect = (id, platform = 'x') =>
    store.connect(
      platform,
      { id, name: 'fixture', handle: '@fixture' + id },
      { accessToken: 'private token' },
    )
  const one = connect('123'),
    two = connect('456'),
    other = connect('789', 'linkedin')
  const calls = []
  const providers = {
    async analyticsUser({ remote, tokens }) {
      assert.equal(tokens.accessToken, 'private token')
      calls.push('user' + remote)
      return { data: { id: remote, public_metrics: { followers_count: providers.followers } } }
    },
    async analyticsPosts({ remote, limit }) {
      calls.push(['posts' + remote, limit])
      return providers.page ?? { data: [sample('51', remote), sample('52', remote, 8)] }
    },
    followers: 50,
  }
  const usage = usageMeter(store)
  const meter = analyticsMeter(store, providers, usage.record)
  const submit = (body, recheck) =>
    meter.update({ confirm: true, revision: meter.summary().revision, ...body }, recheck)
  const settings = (params = {}) =>
    submit({ action: 'settings', dailyLimit: 180, accountIds: [], ...params })
  const refresh = (accountId = one, recheck) => submit({ action: 'refresh', accountId }, recheck)
  return { store, meter, usage, providers, one, two, other, calls, settings, refresh }
}

test('analytics is owner opt-in, enforces stale writes, invalid inputs and one workspace cap', async (t) => {
  const { one, two, other, calls, meter, settings, refresh, store, providers } = fixture(t)
  assert.equal(meter.due(), null)
  assert.equal(meter.summary().dailyLimit, 0)
  assert.equal(meter.summary().cost, 60)
  assert.equal(meter.report().totals.followers, null)
  assert.equal(meter.report().series.length, 30)
  assert.equal(meter.report({ days: 90 }).series.length, 90)
  assert.throws(() => meter.report({ days: 1 }))
  assert.throws(() => meter.report({ accountId: other }))
  await meter.tick()
  await assert.rejects(refresh(), { status: 409 })
  for (const change of [
    { confirm: false },
    { accountIds: [other] },
    { accountIds: [one, one] },
    { accountIds: [two], dailyLimit: 59 },
    { limit: 4 },
    { limit: 101 },
    { limit: '5' },
    { dailyLimit: 1.2 },
    { dailyLimit: null },
  ])
    await assert.rejects(settings(change))
  await settings({ dailyLimit: 35, limit: 5 })
  await assert.rejects(settings({ revision: 0 }), { status: 409 })
  await assert.rejects(refresh(other))
  assert.deepEqual(calls, [])
  const result = await refresh()
  assert.equal(result.reserved, 35)
  assert.equal(result.used, 20)
  assert.deepEqual(calls, ['user123', ['posts123', 5]])
  await assert.rejects(refresh(two), { status: 409 })
  const restarted = analyticsMeter(store, providers)
  assert.equal(restarted.summary().reserved, 35)
  await settings({ dailyLimit: 0 })
  await settings({ dailyLimit: 35 })
  await assert.rejects(refresh(two), { status: 409 })
  t.mock.timers.tick(day)
  assert.equal(meter.summary().reserved, 0)
  await refresh(two)
  assert.equal(meter.summary().used, 20)
})

test('X metrics, local weekday recommendations, encrypted previews and follower history', async (t) => {
  const { one, two, store, meter, usage, settings, refresh, providers } = fixture(t)
  await settings()
  await refresh()
  const report = () => meter.report({ accountId: one })
  const { totals, series, posts, suggestedTimes } = report()
  assert.equal(totals.posts, 2)
  assert.equal(totals.engagements, 48)
  assert.equal(totals.engagementRate, 12)
  assert.equal(totals.profileVisits, 12)
  assert.equal(totals.urlClicks, 4)
  assert.equal(totals.followers, 50)
  assert.equal(totals.followerGrowth, null)
  assert.equal(totals.conversionRate, null)
  assert.equal(series.at(-2).engagements, 24)
  assert.equal(posts[0].text, 'private fixture 51')
  assert.equal(posts[0].url, 'https://x.com/i/status/51')
  assert.equal(JSON.stringify(meter.summary()).includes('private'), false)
  const row = store.get('SELECT * FROM xPostStats LIMIT 1')
  assert.equal(Buffer.from(row.preview).toString().includes('private'), false)
  assert.equal(row.metrics.includes('private'), false)
  assert.deepEqual(suggestedTimes[one], [{ weekday: 5, time: '09:00', posts: 2, engagementRate: 12 }])
  assert.equal(meter.report({ days: 7 }).posts.length, 1)
  assert.equal(meter.report({ accountId: two }).posts.length, 0)
  assert.equal(meter.report().totals.followers, null)
  assert.equal(usage.summary().spent, 20)
  t.mock.timers.tick(60001)
  await refresh()
  assert.equal(usage.summary().spent, 20)
  assert.equal(meter.summary().reserved, 120)
  assert.equal(report().totals.posts, 2)
  assert.equal(report().totals.followerGrowth, null)
  t.mock.timers.tick(day)
  providers.followers = 53
  providers.page = {
    data: [{ ...sample(), public_metrics: { ...sample().public_metrics, impression_count: 500 } }],
  }
  await refresh()
  assert.equal(report().posts[0].impressions, 500)
  assert.equal(report().totals.impressions, 700)
  assert.equal(report().totals.engagementRate, (48 * 100) / 700)
  assert.equal(report().totals.followerGrowth, 3)
  assert.equal(report().totals.conversionRate, 25)
  assert.equal(report().series.at(-1).followerGrowth, 3)
  t.mock.timers.tick(91 * day)
  providers.page = { meta: { result_count: 0 } }
  await refresh()
  assert.equal(report().totals.posts, 0)
  assert.equal(store.get('SELECT count(*) AS n FROM xPostStats').n, 0)
  assert.equal(store.get('SELECT count(*) AS n FROM xFollowerDays').n, 1)
})

test('daily schedules track local DST, avoid double runs, and stop on failure without leaking provider errors', async (t) => {
  const { one, two, calls, meter, providers, settings, refresh } = fixture(t)
  await settings({ accountIds: [one, two], dailyLimit: 120 })
  assert.equal(meter.due(), Date.parse('2026-03-08T11:00Z'))
  await meter.tick()
  assert.equal(calls.length, 0)
  t.mock.timers.tick(meter.due() - Date.now())
  await Promise.all([meter.tick(), meter.tick(), meter.tick()])
  assert.equal(calls.length, 4)
  assert.equal(meter.summary().used, 40)
  assert.equal(meter.due(), Date.parse('2026-03-09T11:00Z'))
  t.mock.timers.tick(day)
  await refresh(two)
  providers.analyticsPosts = async () => {
    throw Object.assign(new Error('private bearer detail'), { providerStatus: 403 })
  }
  await meter.tick()
  const state = meter.summary()
  assert.equal(state.accounts[0].daily, false)
  assert.match(state.accounts[0].error, /403/)
  assert.equal(state.accounts[0].lastAt, Date.parse('2026-03-08T11:00Z'))
  assert.equal(state.reserved, 120)
  assert.equal(state.used, 30)
  assert.equal(JSON.stringify(state).includes('private'), false)
  assert.equal(meter.report().totals.posts, 4)
  await settings()
  const previousCalls = calls.length
  assert.ok(meter.due() > Date.now())
  t.mock.timers.tick(91 * day)
  await meter.tick()
  assert.equal(calls.length, previousCalls)
  assert.ok(meter.summary().accounts.every((a) => a.followers === null))
  assert.equal(meter.due(), null)
})

test('simulation, concurrent requests, and owner session expiry fail closed', async (t) => {
  const { store, meter, providers, one, two, settings, refresh, calls } = fixture(t)
  await settings({ dailyLimit: 60 })
  const first = refresh()
  assert.equal(analyticsMeter(store, providers).summary().reserved, 60)
  await assert.rejects(refresh(two), { status: 409 })
  await first
  await settings()
  await assert.rejects(refresh(), { status: 429 })
  await assert.rejects(
    refresh(two, () => {
      if (calls.length > 2) throw Object.assign(new Error('Owner required'), { status: 401 })
    }),
    { status: 401 },
  )
  assert.deepEqual(calls, ['user123', ['posts123', 10], 'user456'])
  assert.equal(meter.summary().reserved, 120)
  store.live = false
  assert.deepEqual(meter.summary().accounts, [])
  await assert.rejects(refresh(one))
})

test('empty timelines and missing private fields remain unknown, invalid authors roll back', async (t) => {
  const { one, meter, providers, settings, refresh } = fixture(t)
  await settings()
  providers.page = { meta: { result_count: 0 } }
  await refresh()
  assert.equal(meter.report({ accountId: one }).totals.followers, 50)
  assert.equal(meter.report().totals.engagementRate, null)
  t.mock.timers.tick(61000)
  providers.page = { data: [{ ...sample(), non_public_metrics: undefined }] }
  await refresh()
  const { totals } = meter.report()
  assert.equal(totals.profileVisits, null)
  assert.equal(totals.urlClicks, null)
  assert.equal(totals.engagements, 16)
  assert.equal(totals.partial, true)
  t.mock.timers.tick(61000)
  providers.page = { data: [sample('61'), sample('62', '456')] }
  providers.followers = 72
  const state = await refresh()
  assert.ok(state.accounts[0].error)
  assert.equal(state.accounts[0].followers, 50)
  assert.equal(meter.report().totals.posts, 1)
})

test('cloud owner can make one read per endpoint. Agents, browser origins and report views cannot', async (t) => {
  const { one, store } = fixture(t)
  const origin = 'https://example.org',
    password = random()
  const reads = []
  const providers = createProviders({
    fetchImpl: async (input, init) => {
      const url = new URL(input)
      assert.equal(url.origin, 'https://api.x.com')
      assert.equal(init.method ?? 'GET', 'GET')
      assert.equal(init.headers.Authorization, 'Bearer private token')
      reads.push(url.pathname)
      if (url.pathname === '/2/users/123') {
        assert.equal(url.searchParams.get('user.fields'), 'public_metrics')
        return Response.json({ data: { id: '123', public_metrics: { followers_count: 12 } } })
      }
      assert.equal(url.pathname, '/2/users/123/tweets')
      assert.equal(url.searchParams.get('max_results'), '10')
      assert.equal(url.searchParams.get('exclude'), 'retweets')
      assert.equal(url.searchParams.get('expansions'), null)
      assert.equal(
        url.searchParams.get('tweet.fields'),
        'id,author_id,text,created_at,public_metrics,non_public_metrics',
      )
      assert.equal(Date.parse(url.searchParams.get('start_time')), start - 29 * day)
      return Response.json({ data: [sample()] })
    },
  })
  const app = createCloudApp({ store, origin, env: { OWNER_PASSWORD: password }, providers })
  let cookie = ''
  const request = (body, headers = {}, path = '/api/analytics') =>
    app.fetch(
      new Request(origin + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          origin,
          cookie,
          'x-postdesk': 'owner',
          'content-type': 'application/json',
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    )
  assert.equal((await request()).status, 401)
  const settings = { action: 'settings', dailyLimit: 60, revision: 0, accountIds: [], confirm: true }
  assert.equal((await request(settings, { authorization: 'Bearer ' + random() })).status, 403)
  const login = await request({ password }, {}, '/api/login')
  cookie = login.headers.get('set-cookie').split(';')[0]
  assert.equal((await request(settings, { origin: 'https://evil.example' })).status, 403)
  assert.equal((await request(settings)).status, 200)
  assert.deepEqual(reads, [])
  const refresh = await request({ action: 'refresh', accountId: one, revision: 1, confirm: true })
  const state = await refresh.json()
  assert.equal(state.accounts[0].error, null)
  assert.equal(state.used, 15)
  const report = await request(undefined, {}, '/api/analytics?accountId=' + one + '&days=7')
  assert.equal((await report.json()).totals.posts, 1)
  assert.deepEqual(reads, ['/2/users/123', '/2/users/123/tweets'])
})

test('a manual refresh disarms overdue alarms and a depleted budget defers other scheduled accounts', async (t) => {
  const { one, two, meter, calls, settings, refresh, providers } = fixture(t)
  await settings({ dailyLimit: 60, accountIds: [one] })
  t.mock.timers.tick(meter.due() - Date.now())
  await refresh(two)
  await meter.tick()
  assert.equal(calls.length, 2)
  assert.ok(meter.due() > Date.now())
  assert.match(meter.summary().accounts[0].error, /budget/)
  t.mock.timers.tick(meter.due() - Date.now())
  const manual = refresh(one)
  await meter.tick()
  await manual
  assert.equal(calls.length, 4)
  assert.ok(meter.due() > Date.now())
  t.mock.timers.tick(meter.due() - Date.now())
  providers.analyticsUser = undefined
  await meter.tick()
  assert.ok(meter.due() > Date.now())
  assert.equal(meter.summary().accounts[0].daily, false)
  assert.equal(meter.summary().reserved, 0)
})

test('large reports page counters and limit previews to the top 100', async (t) => {
  const { one, meter, providers, settings, refresh } = fixture(t)
  await settings({ limit: 100, dailyLimit: 3060 })
  for (let n = 0; n < 6; n++) {
    providers.page = {
      data: Array.from({ length: 100 }, (_, index) => {
        const post = sample(String(1000 + n * 100 + index))
        post.public_metrics.impression_count = n * 100 + index
        return post
      }),
    }
    await refresh()
    t.mock.timers.tick(61000)
  }
  const result = meter.report({ accountId: one })
  assert.equal(result.posts.length, 100)
  assert.equal(result.posts[0].text, 'private fixture 1599')
  assert.equal(result.totals.posts, 600)
  assert.equal(result.totals.impressions, (600 * 599) / 2)
})

test('a restart cannot replay an in-flight alarm or overwrite a later explicit opt-out', async (t) => {
  const { store, one, settings, providers, meter, calls } = fixture(t)
  await settings({ accountIds: [one] })
  t.mock.timers.tick(meter.due() - Date.now())
  const user = providers.analyticsUser
  providers.analyticsUser = async (request) => {
    const restarted = analyticsMeter(store, providers)
    const { revision, reserved, accounts } = restarted.summary()
    assert.equal(reserved, 60)
    assert.equal(accounts[0].daily, false)
    await restarted.tick()
    await restarted.update({
      action: 'settings',
      confirm: true,
      revision,
      dailyLimit: 180,
      accountIds: [],
    })
    return user(request)
  }
  await meter.tick()
  assert.deepEqual(calls, ['user123'])
  assert.equal(meter.summary().accounts[0].daily, false)
  assert.equal(meter.due(), null)
})

test('faster analytics schedules require sufficient budget and share it with manual refreshes', async (t) => {
  const { one, two, meter, settings, refresh, calls } = fixture(t)
  const schedule = { accountIds: [one], intervalHours: 6, dailyLimit: 240 }
  assert.equal(meter.summary().intervalHours, 24)
  await assert.rejects(settings({ ...schedule, intervalHours: 5 }))
  await assert.rejects(settings({ ...schedule, dailyLimit: 239 }))
  await assert.rejects(settings({ ...schedule, accountIds: [one, two] }))
  await settings(schedule)
  assert.equal(meter.due(), Date.parse('2026-03-07T18:00Z'))
  assert.deepEqual(calls, [])
  await refresh(two)
  t.mock.timers.tick(60001)
  await refresh(two)
  t.mock.timers.tick(60001)
  await refresh(two)
  t.mock.timers.tick(meter.due() - Date.now())
  await meter.tick()
  assert.equal(meter.summary().reserved, 240)
  assert.equal(meter.due(), Date.parse('2026-03-08T00:00Z'))
  t.mock.timers.tick(meter.due() - Date.now())
  await meter.tick()
  assert.equal(calls.length, 8)
  assert.equal(meter.due(), Date.parse('2026-03-08T06:00Z'))
  t.mock.timers.tick(meter.due() - Date.now())
  await meter.tick()
  assert.equal(meter.summary().reserved, 60)
  assert.equal(meter.due(), Date.parse('2026-03-08T11:00Z'))
  await settings({ ...schedule, intervalHours: 24 })
  assert.equal(meter.due(), Date.parse('2026-03-09T11:00Z'))
})

test('hourly X reads skip the spring gap and avoid double billing in the repeated fall hour', async (t) => {
  const { one, settings, calls, meter, providers } = fixture(t)
  providers.page = { data: [] }
  t.mock.timers.tick(Date.parse('2026-03-08T07:05Z') - Date.now())
  await settings({ accountIds: [one], intervalHours: 1, dailyLimit: 1440 })
  assert.equal(meter.due(), Date.parse('2026-03-08T08:00Z'))
  t.mock.timers.tick(Date.parse('2026-11-01T06:00Z') - Date.now())
  await meter.tick()
  assert.equal(meter.due(), Date.parse('2026-11-01T08:00Z'))
  t.mock.timers.tick(3600000)
  await meter.tick()
  assert.equal(calls.length, 2)
})
