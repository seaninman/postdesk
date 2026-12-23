import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DateTime } from 'luxon'
import { Store, random } from '../server/store.mjs'
import { linkedInAnalytics } from '../server/linkedin-analytics.mjs'
import * as metrics from '../server/linkedin-metrics.mjs'
const at = Date.UTC(2026, 10, 5, 10)
function payload(path) {
  const url = new URL(path)
  const followers = url.pathname.endsWith('memberFollowersCount')
  const field = followers ? 'memberFollowersCount' : 'count'
  const daily =
    url.searchParams.get('aggregation') === 'DAILY' || url.searchParams.get('q') === 'dateRange'
  const number = followers ? 2 : url.searchParams.get('queryType') === 'IMPRESSION' ? 100 : 1
  return {
    elements: daily
      ? Array.from({ length: 90 }, (_, i) => {
          const { year, month, day } = DateTime.fromMillis(at, { zone: 'utc' }).minus({ days: 90 - i })
          return { [field]: number, dateRange: { start: { year, month, day } } }
        })
      : [{ [field]: followers ? 910 : number }],
  }
}
test('LinkedIn read-only queries use whole days, both URN types, weighted engagement and a bounded sample', async () => {
  const requests = []
  const accessToken = random()
  const client = metrics.linkedInMetrics(async (label, url, { headers }) => {
    assert.equal(headers.Authorization, 'Bearer ' + accessToken)
    assert.equal(headers['LinkedIn-Version'], '202611')
    requests.push(url)
    return payload(url)
  }, '202611')
  const posts = Array.from({ length: 10 }, (_, i) => ({
    id: 'urn:li:' + (i % 2 ? 'ugcPost' : 'share') + ':' + (11 + i),
    day: '2026-11-03',
  }))
  const snap = await client.load({ accessToken, at, posts, active: () => {} })
  assert.equal(requests.length, 36)
  assert.ok(requests.some((s) => s.includes('entity=(share:urn%3Ali%3Ashare%3A11)')))
  assert.ok(requests.some((s) => s.includes('entity=(ugc:urn%3Ali%3AugcPost%3A12)')))
  assert.ok(
    requests.some((s) => s.includes('start:(year:2026,month:10,day:29),end:(year:2026,month:11,day:5)')),
  )
  for (const days of [7, 30, 90]) {
    const report = metrics.linkedInReport(snap, days)
    assert.equal(report.series.length, days)
    assert.equal(report.series.at(-1).day, '2026-11-04')
    assert.equal(report.followers, 910)
    assert.equal(report.totals.impressions, days * 100)
    assert.equal(report.totals.engagementRate, 3)
    assert.equal(report.totals.newFollowers, days * 2)
    assert.equal(report.posts.length, 6)
    assert.equal(report.posts[0].engagements, 3)
  }
  snap.series.at(-1).impressions = 0
  assert.equal(metrics.linkedInReport(snap, 7).totals.engagementRate, 3.5)
  snap.series.at(-1).reactions = null
  assert.equal(metrics.linkedInReport(snap, 7).totals.engagementRate, null)
  assert.throws(() => metrics.linkedInReport(snap, 31), { status: 422 })
})
test('Denied or missing metrics do not become zeros or invalidate available counters', async () => {
  const client = metrics.linkedInMetrics(async (label, url) => {
    if (url.includes('PROFILE_VIEW_FROM_CONTENT'))
      throw Object.assign(Error('private'), { providerStatus: 403 })
    if (url.includes('COMMENT')) return { elements: [] }
    return payload(url)
  }, '202611')
  const snap = await client.load({ accessToken: random(), at, posts: [], active: () => {} })
  const report = metrics.linkedInReport(snap, 30)
  assert.equal(report.partial, true)
  assert.equal(report.profileViews, null)
  assert.equal(report.totals.impressions, 3000)
  assert.equal(report.totals.comments, null)
  assert.equal(report.totals.engagements, null)
})
test('Scheduled reads use only linked receipts, expire, respect revocation and preserve publishing', async (t) => {
  const store = new Store({ live: true })
  t.after(() => store.db.close())
  const accountId = store.connect(
    'linkedin',
    { id: 'member1', name: 'Member', handle: 'Member' },
    { accessToken: random() },
  )
  const orig = store.get('SELECT secret FROM accounts WHERE id=?', accountId).secret
  const at = new Date(Date.now() - 2 * 86400000).toISOString()
  const d = store.create({ targets: [{ accountId, posts: [{ text: 'Example' }] }] })
  store.run(
    "UPDATE drafts SET status='posted',postedAt=?,receipts=? WHERE id=?",
    at,
    JSON.stringify([{ accountId, id: 'urn:li:share:999', at }]),
    d.id,
  )
  let block = false,
    release
  const grant = random()
  const client = {
    authorize: ({ state }) => state,
    exchange: async () => ({ accessToken: grant, expiresAt: Date.now() + 3 * 86400000 }),
    load: async ({ accessToken, posts }) => {
      assert.equal(accessToken, grant)
      assert.equal(posts.length, 1)
      assert.equal(posts[0].text, 'Example')
      if (block) await new Promise((r) => (release = r))
      return { series: [{ day: at.slice(0, 10) }], posts, periods: {}, followers: 12 }
    },
  }
  const m = linkedInAnalytics(store, client, 'https://workspace.example', new Map())
  const session = random()
  const update = (action, opts) => m.update({ action, accountId, ...opts }, session, () => {})
  const { link } = await update('connect', { confirm: true, clientId: random(), clientSecret: random() })
  const callback = new URL(
    'https://workspace.example/oauth/linkedin-analytics/callback?code=code&state=' + link,
  )
  await assert.rejects(
    m.finish(callback, 'other', () => {}),
    { status: 403 },
  )
  await m.finish(callback, session, () => {})
  assert.equal(m.report(accountId, 7).nextAt, null)
  await update('schedule', { daily: true })
  const next = DateTime.fromMillis(m.due(), { zone: store.zone })
  assert.equal(next.hour, 6)
  store.run('UPDATE linkedInInsights SET nextAt=?', Date.now() - 100)
  await m.tick()
  assert.equal(m.report(accountId, 7).report.followers, 12)
  store.run('UPDATE linkedInInsights SET savedAt=?', Date.now() - 86400001)
  await m.tick()
  assert.equal(store.get('SELECT snapshot FROM linkedInInsights').snapshot, null)
  block = true
  const pending = update('refresh')
  await assert.rejects(update('refresh'), { status: 409 })
  await update('disconnect', { confirm: true })
  release()
  await assert.rejects(pending, { status: 409 })
  assert.equal(m.due(), null)
  assert.equal(m.report(accountId, 7).connected, false)
  assert.deepEqual(store.get('SELECT secret FROM accounts WHERE id=?', accountId).secret, orig)
})
