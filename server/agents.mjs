import { agentSchedule } from './agent-schedule.mjs'
import { suggestions, listRequests } from './suggestions.mjs'
import { review } from './review.mjs'
import { formatFields } from './post-formats.mjs'
import { submitPost } from './auto-publish.mjs'
import { replyPreview } from './reply-preview.mjs'
import { z } from 'zod'

function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

export const keySchema = z.string().regex(/^[\x21-\x7e](?:[\x20-\x7e]{0,178}[\x21-\x7e])?$/)
const id = z.number().int().positive()
const idString = z.string().regex(/^[1-9]\d{0,15}$/)
const mediaIds = z
  .array(z.union([id, idString]))
  .max(20)
  .optional()
const post = z.strictObject({
  text: z.string().max(100000),
  media_ids: mediaIds,
})
const xPost = post.extend({
  quote_post_url: z.string().max(512).optional(),
  paid_partnership: z.boolean().optional(),
  made_with_ai: z.boolean().optional(),
})
const poll = z
  .strictObject({
    options: z.array(z.string().max(60)).min(2).max(4),
    duration_minutes: id,
    question: z.string().max(280).optional(),
  })
  .optional()
const channel = z.strictObject({
  poll,
  enabled: z.boolean().optional(),
  account_id: id.optional(),
  posts: z.array(post).length(1).optional(),
})
const x = channel.extend({
  reply_settings: formatFields.replySettings,
  article: formatFields.article,
  finisher: formatFields.finisher,
  posts: z.array(xPost).min(1).max(25).optional(),
  settings: z
    .strictObject({
      reply_to_url: z.string().max(512).optional(),
      reply_preview: replyPreview.optional(),
    })
    .optional(),
})
const platforms = z.strictObject({
  x: x.optional(),
  linkedin: channel
    .extend({
      mentions: z
        .array(
          z.strictObject({
            name: z.string().max(200),
            organization_id: z.string().regex(/^[1-9]\d{0,21}$/),
          }),
        )
        .max(20)
        .optional(),
      repost_urn: z.string().max(60).optional(),
    })
    .optional(),
})
const fields = {
  draft_title: z.string().max(160).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  plan_at: z.iso.datetime({ offset: true }).nullable().optional(),
}
export const createSchema = z.strictObject({ ...fields, platforms })
export const patchSchema = z.strictObject({
  ...fields,
  platforms: platforms.optional(),
  version: id,
})
export const statuses = z.enum([
  'draft',
  'planned',
  'scheduled',
  'waiting',
  'manual',
  'opened',
  'sending',
  'posted',
  'failed',
  'uncertain',
  'archived',
])

function xId(url) {
  if (url === undefined) return undefined
  const match =
    /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/([1-9]\d{0,19})\/?(?:\?[^\s#]*)?$/i.exec(
      url,
    )
  if (!match) fail(422, 'Provide a full HTTPS X status URL.')
  return match[1]
}

function readTargets(input, primary, accounts) {
  const destinations = [primary.platform, ...(primary.platform === 'x' ? ['linkedin'] : [])]
  if (!input[primary.platform] || input[primary.platform].enabled === false)
    fail(422, 'The primary account must have an enabled platform.')
  if (primary.platform === 'linkedin' && input.x && input.x.enabled !== false)
    fail(422, 'Use the X account as the primary destination for cross-posts.')

  return destinations
    .filter((p) => input[p] && input[p].enabled !== false)
    .map((p) => {
      const config = input[p]
      const accountId = config.account_id ?? (p === primary.platform ? primary.id : undefined)
      if (!accountId) fail(422, 'Set linkedin.account_id for a cross-post.')
      if (accounts.get(accountId)?.platform !== p || (primary.platform === p && accountId !== primary.id))
        fail(403, 'The selected account is outside this route or grant.')
      if (!config.posts?.length) fail(422, 'Each enabled platform needs a post.')
      const posts = config.posts.map(({ text, media_ids }) => {
        const media = (media_ids ?? []).map(Number)
        if (media.some((n) => !Number.isSafeInteger(n)) || new Set(media).size !== media.length)
          fail(422, 'Provide unique valid media IDs.')
        if (
          !text.trim() &&
          !media.length &&
          !config.repost_urn &&
          !(p === 'linkedin' && config.poll?.question)
        )
          fail(422, 'Add text or media to every post.')
        return { text, mediaIds: media }
      })
      const options = config.poll
        ? {
            poll: {
              options: config.poll.options,
              durationMinutes: config.poll.duration_minutes,
              question: config.poll.question,
            },
          }
        : {}
      if (p !== 'x')
        return {
          accountId,
          posts,
          ...options,
          ...(config.repost_urn !== undefined && { repostUrn: config.repost_urn }),
          ...(config.mentions && {
            mentions: config.mentions.map((m) => ({ name: m.name, organizationId: m.organization_id })),
          }),
        }
      const [first, ...rest] = config.posts
      if (rest.some((item) => item.quote_post_url !== undefined))
        fail(422, 'Only the first X post can be a quote.')
      if (
        rest.some(
          (item) =>
            !!item.made_with_ai !== !!first.made_with_ai ||
            !!item.paid_partnership !== !!first.paid_partnership,
        )
      )
        fail(422, 'Apply the same X disclosures to every post in the thread.')
      const quoteId = xId(first.quote_post_url)
      const replyTo = xId(config.settings?.reply_to_url)
      const context = config.settings?.reply_preview
      if (context && context.id !== replyTo) fail(422, 'The preview must match the reply post ID.')
      if (quoteId && replyTo) fail(422, 'Choose either a reply or a quote.')
      return {
        accountId,
        posts,
        ...options,
        ...(config.reply_settings && { replySettings: config.reply_settings }),
        ...(config.article && { article: config.article }),
        ...(config.finisher !== undefined && { finisher: config.finisher }),
        ...(quoteId && { quoteId }),
        ...(replyTo && { replyTo }),
        ...(context && { replyPreview: context }),
        madeWithAi: !!first.made_with_ai,
        paidPartnership: !!first.paid_partnership,
      }
    })
}

function changes(body, primary, accounts, previous) {
  if (body && Object.hasOwn(body, 'publish_at'))
    fail(
      403,
      'Use plan_at to suggest a time. Auto-publish requires a separate account permission and a new post.',
    )
  const result = (previous ? patchSchema : createSchema).safeParse(body)
  if (!result.success) {
    const path = result.error.issues[0]?.path.join('.')
    fail(422, path ? `Invalid or missing field: ${path}.` : 'Unknown or invalid draft fields.')
  }
  const value = result.data
  if (previous && value.version !== previous.version)
    fail(409, 'This draft changed. Read the latest version before editing.')
  if (previous && Object.keys(value).length === 1) fail(422, 'Specify at least one edit.')
  let planAt = previous?.planAt ?? null
  if (value.plan_at !== undefined) {
    if (value.plan_at && !(Date.parse(value.plan_at) > Date.now()))
      fail(422, 'Use a future plan_at with a timezone.')
    planAt = value.plan_at ? new Date(value.plan_at).toISOString() : null
  }
  return {
    title: value.draft_title ?? previous?.title ?? '',
    tags: value.tags ?? previous?.tags ?? [],
    targets: value.platforms ? readTargets(value.platforms, primary, accounts) : previous.targets,
    planAt,
  }
}

function statusOf(draft) {
  return draft.status === 'draft' && draft.planAt ? 'planned' : draft.status
}

const urlOf = (number) => `https://x.com/i/web/status/${number}`

function present(draft, accountId, accounts) {
  if (
    !draft.targets.some((target) => target.accountId === accountId) ||
    !draft.targets.every((t) => accounts.has(t.accountId))
  )
    fail(404, 'Draft unavailable.')
  const platforms = {}
  for (const target of draft.targets) {
    const { platform } = accounts.get(target.accountId)
    platforms[platform] = {
      enabled: true,
      account_id: target.accountId,
      ...(target.poll && {
        poll: {
          options: target.poll.options,
          duration_minutes: target.poll.durationMinutes,
          ...(target.poll.question && { question: target.poll.question }),
        },
      }),
      ...(target.article && { article: target.article }),
      ...(target.finisher && { finisher: target.finisher }),
      ...(target.replySettings && { reply_settings: target.replySettings }),
      ...(target.repostUrn && { repost_urn: target.repostUrn }),
      ...(target.mentions && {
        mentions: target.mentions.map((m) => ({ name: m.name, organization_id: m.organizationId })),
      }),
      posts: target.posts.map((post, index) => ({
        text: post.text,
        media_ids: post.mediaIds?.map(String) ?? [],
        ...(platform === 'x' && {
          paid_partnership: !!target.paidPartnership,
          made_with_ai: !!target.madeWithAi,
          ...(index === 0 && target.quoteId && { quote_post_url: urlOf(target.quoteId) }),
        }),
      })),
      ...(target.replyTo && {
        settings: {
          reply_to_url: urlOf(target.replyTo),
          ...(target.replyPreview && { reply_preview: target.replyPreview }),
        },
      }),
    }
  }
  return {
    id: draft.id,
    social_set_id: accountId,
    version: draft.version,
    status: statusOf(draft),
    created_at: draft.createdAt,
    updated_at: draft.updatedAt,
    scheduled_date: draft.scheduledAt ?? (draft.status === 'draft' ? draft.planAt : null),
    plan_at: draft.status === 'draft' ? draft.planAt : null,
    published_at: draft.postedAt,
    draft_title: draft.title,
    tags: draft.tags,
    preview: platforms[accounts.get(accountId).platform].posts[0].text.slice(0, 160),
    x_post_enabled: !!platforms.x,
    linkedin_post_enabled: !!platforms.linkedin,
    platforms,
  }
}

function page(url, items, map) {
  const limit = Number(url.searchParams.get('limit') ?? 10)
  const offset = Number(url.searchParams.get('offset') ?? 0)
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 || !Number.isSafeInteger(offset) || offset < 0)
    fail(422, 'Use limit from 1 to 50 and offset of zero or greater.')
  const link = (start) => {
    const params = new URLSearchParams(url.searchParams)
    params.set('offset', String(start))
    return url.pathname + '?' + params
  }
  return {
    results: items.slice(offset, offset + limit).map(map),
    count: items.length,
    limit,
    offset,
    previous: offset > 0 ? link(Math.max(0, offset - limit)) : null,
    next: offset + limit < items.length ? link(offset + limit) : null,
  }
}

function queue(url, drafts, accountId, accounts) {
  const start = url.searchParams.get('start_date')
  const end = url.searchParams.get('end_date')
  if (
    [start, end].some((day) => day !== null && !z.iso.date().safeParse(day).success) ||
    (start && end && start > end)
  )
    fail(422, 'Use an ordered date range in YYYY-MM-DD format.')
  const days = new Map()
  for (const draft of drafts) {
    if (!['scheduled', 'planned', 'waiting'].includes(statusOf(draft))) continue
    const item = present(draft, accountId, accounts)
    const at = new Date(item.scheduled_date).toISOString()
    const day = at.slice(0, 10)
    if ((start && day < start) || (end && day > end)) continue
    if (!days.has(day)) days.set(day, [])
    days.get(day).push({ at, kind: 'custom_time', draft: item })
  }
  return {
    social_set_id: accountId,
    start_date: start,
    end_date: end,
    days: [...days.keys()].sort().map((date) => ({
      date,
      items: days.get(date).sort((a, b) => a.at.localeCompare(b.at)),
    })),
  }
}

function summary({ id, name, handle, platform, method }) {
  return { id, name, platform, ...(method && { method }), username: handle.replace(/^@/, ''), handle }
}

// Authentication happens in the HTTP layer. Keep every projection scoped and
// explicit. Never serialize the raw account, draft, or provider record here.
export async function routeAgent({ method, url, body, agent, store, idempotencyKey, paused = true }) {
  if (!agent || !Array.isArray(agent.accountIds)) fail(401, 'Agent authentication required.')
  const scheduled = agentSchedule(store, agent, url, method, body)
  if (scheduled) return scheduled
  const route =
    /^\/v2\/social-sets(?:\/([1-9]\d*)(?:\/(queue|requests|drafts)(?:\/([1-9]\d*)(?:\/(comments|suggestions))?)?)?)?\/?$/.exec(
      url.pathname,
    )
  if (!route || (route[2] !== 'drafts' && route[3])) fail(404, 'Unknown agent route.')
  const accounts = new Map(
    store
      .accounts()
      .filter((a) => agent.accountIds.includes(a.id))
      .map((a) => [a.id, a]),
  )
  const describe = (account) => {
    const cap = agent.autoPublish?.[account.id]
    return {
      ...summary(account),
      ...(agent.scheduleAccounts?.includes(account.id) && { manage_schedule: true }),
      ...(cap && { auto_publish: { limit_per_24h: cap, paused } }),
    }
  }
  if (!route[1]) {
    if (method !== 'GET') fail(405, 'Account list is read-only.')
    return page(url, [...accounts.values()], describe)
  }
  const accountId = Number(route[1])
  const primary = accounts.get(accountId)
  if (!primary) fail(403, 'Account unavailable for this grant.')
  if (!route[2]) {
    if (method !== 'GET') fail(405, 'Account settings are owner-only.')
    return describe(primary)
  }
  const entries = () =>
    store
      .drafts(agent)
      .filter(
        (d) =>
          d.targets.some((t) => t.accountId === accountId) &&
          d.targets.every((t) => accounts.has(t.accountId)),
      )
  if (route[2] === 'requests') {
    if (method !== 'GET') fail(405, 'Revision requests are read-only.')
    return listRequests(store, entries(), agent)
  }
  if (route[2] === 'queue') {
    if (method !== 'GET') fail(405, 'The queue is read-only.')
    return queue(url, entries(), accountId, accounts)
  }
  const view = (d) => present(d, accountId, accounts)
  if (!route[3]) {
    if (method === 'GET') {
      const status = url.searchParams.get('status')
      if (status && !statuses.safeParse(status).success) fail(422, 'Invalid draft status.')
      return page(
        url,
        entries().filter((d) => !status || statusOf(d) === status),
        view,
      )
    }
    if (method === 'POST') {
      if (idempotencyKey != null && !keySchema.safeParse(idempotencyKey).success)
        fail(422, 'Use a printable idempotency key of 1 to 180 characters.')
      if (body?.publish_at === 'now' && agent.autoPublish?.[accountId]) {
        if (paused) fail(409, 'Publishing paused by the operator.')
        const { publish_at, ...input } = body
        return view(submitPost(store, changes(input, primary, accounts), agent, idempotencyKey))
      }
      return view(store.create(changes(body, primary, accounts), agent, idempotencyKey))
    }
    fail(405, 'Use GET or POST on the drafts collection.')
  }
  const draft = entries().find((d) => d.id === Number(route[3]))
  if (!draft) fail(404, 'Draft unavailable.')
  if (route[4] === 'suggestions') return suggestions(store, draft.id, method, body, agent)
  if (route[4]) return review(store, draft.id, method, body, agent)
  if (method === 'GET') return view(draft)
  if (method !== 'PATCH') fail(405, 'Use GET or PATCH on a draft.')
  if (draft.status !== 'draft') fail(409, 'Only unapproved drafts can be edited.')
  if (draft.targets.length > 1 && primary.platform !== 'x')
    fail(422, 'Edit cross-posts through their X account.')
  const data = changes(body, primary, accounts, draft)
  return view(store.update(draft.id, data, draft.version, agent))
}
