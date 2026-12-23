import { z } from 'zod'
import twitter from 'twitter-text'

export const audience = ['following', 'mentionedUsers', 'subscribers', 'verified']
const durations = { 1440: 'ONE_DAY', 4320: 'THREE_DAYS', 10080: 'SEVEN_DAYS', 20160: 'FOURTEEN_DAYS' }
export const formatFields = {
  poll: z
    .strictObject({
      question: z.string().max(280).optional(),
      options: z.array(z.string().max(60)).min(2).max(4),
      durationMinutes: z.number().int().positive(),
    })
    .optional(),
  article: z.strictObject({ title: z.string().max(200) }).optional(),
  replySettings: z.enum(audience).optional(),
  finisher: z.string().max(1000).optional(),
}

function requireFormat(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 422, uncertain: false })
}

export function pollPayload(poll, x) {
  const { question, options, durationMinutes: duration } = poll
  requireFormat(
    Array.isArray(options) && options.length >= 2 && options.length <= 4,
    'Choose two to four poll options.',
  )
  const max = x ? 25 : 30
  requireFormat(
    options.every((v) => typeof v === 'string' && v.trim() && [...v].length <= max && !/[\n\r]/.test(v)),
    'Enter poll options of 1 to ' + max + ' characters each.',
  )
  requireFormat(
    new Set(options.map((v) => v.trim().toLowerCase())).size === options.length,
    'Use distinct poll options.',
  )
  requireFormat(Number.isInteger(duration), 'Choose a poll duration.')
  if (x) {
    requireFormat(question === undefined, 'Use the X post text for your poll question.')
    requireFormat(
      duration >= 5 && duration <= 10080,
      'Choose an X poll duration from 5 minutes to 7 days.',
    )
    return { options, duration_minutes: duration }
  }
  requireFormat(
    typeof question === 'string' && question.trim() && [...question].length <= 140,
    'Enter a LinkedIn poll question of 1 to 140 characters.',
  )
  requireFormat(durations[duration], 'Choose a LinkedIn poll duration of 1, 3, 7 or 14 days.')
  return {
    question,
    options: options.map((text) => ({ text })),
    settings: { duration: durations[duration] },
  }
}

export function publicationPosts(t, firstId) {
  if (t.finisher === undefined) return t.posts
  const url = 'https://x.com/i/status/' + (firstId || '1')
  return [...t.posts, { text: t.finisher.trim() + '\n\n' + url, mediaIds: [] }]
}

export function validateFormats(t, a, delivery) {
  const x = a.platform === 'x'
  requireFormat(
    t.posts.every((p) => p.text.length <= (x && t.article ? 100000 : 10000)),
    x && t.article
      ? 'Limit the article to 100,000 characters.'
      : 'Limit draft posts to 10,000 characters.',
  )
  if (!t.poll && !t.article && !t.replySettings && t.finisher === undefined) return
  requireFormat(
    a.method !== 'browser' && delivery !== 'browser',
    'Use a connected API account for these publishing options.',
  )
  requireFormat(!t.replyTo, 'Reply audiences, articles, polls and finishers require an original post.')
  if (t.replySettings)
    requireFormat(x && audience.includes(t.replySettings), 'Choose a valid X reply audience.')
  if (t.article) {
    requireFormat(
      x &&
        !t.poll &&
        !t.replySettings &&
        !t.quoteId &&
        !t.madeWithAi &&
        !t.paidPartnership &&
        t.posts.length === 1 &&
        t.posts[0].mediaIds.length <= 1,
      'An X Article needs its own post and at most one cover image.',
    )
    requireFormat(
      !/[\r\n]/.test(t.article.title) && [...t.article.title].length <= 100,
      'Limit the article title to one line and 100 characters.',
    )
    if (delivery)
      requireFormat(
        t.article.title.trim() && t.posts[0].text.trim(),
        'Enter an X Article title and body.',
      )
  }
  if (t.poll) {
    requireFormat(
      !t.quoteId && !t.repostUrn && !t.posts[0].mediaIds.length,
      'Remove media, quotes and reposts from the poll post.',
    )
    pollPayload(t.poll, x)
  }
  if (t.finisher !== undefined) {
    requireFormat(
      x && !t.article && t.posts.length >= 2 && t.posts.length < 25,
      'A thread finisher needs 2 to 24 X posts.',
    )
    const last = publicationPosts(t).at(-1)
    requireFormat(
      t.finisher.trim() && twitter.parseTweet(last.text).valid,
      'Enter a thread finisher that fits with the first post link.',
    )
  }
}
