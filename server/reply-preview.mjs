import { z } from 'zod'

// Supplied context is unverified. The post ID, never the preview, controls delivery.
const photo = z
  .string()
  .max(512)
  .regex(/^https:\/\/pbs\.twimg\.com\/profile_images\/\d+\/[a-zA-Z0-9_-]+\.(?:png|jpg|jpeg|webp)$/i)
const attachment = z.strictObject({
  url: z
    .string()
    .max(512)
    .regex(
      /^https:\/\/pbs\.twimg\.com\/(?:media\/|(?:ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\/(?:\d+\/pu\/img\/)?)[a-zA-Z0-9_-]+\.(?:png|jpg|jpeg|webp)$/i,
    ),
  alt: z.string().max(2000).optional(),
  video: z.boolean().optional(),
})
export const replyPreview = z.strictObject({
  id: z.string().regex(/^[1-9]\d{0,19}$/),
  handle: z.string().regex(/^@[A-Za-z0-9_]{1,15}$/),
  name: z.string().trim().min(1).max(100).optional(),
  text: z.string().trim().min(1).max(25000),
  created_at: z.iso.datetime({ offset: true }).optional(),
  profile_image_url: photo.optional(),
  media: z.array(attachment).max(4).optional(),
})

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…' }
function plain(html) {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (literal, name) => {
      if (!name.startsWith('#')) return Object.hasOwn(entities, name) ? entities[name] : literal
      const code = Number(name.slice(1).replace(/^x/i, '0x'))
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : literal
    })
    .trim()
}

// Consume only the text of the public blockquote. Never embed third-party HTML or script.
async function lookup(id, request) {
  const url = new URL('https://publish.x.com/oembed')
  url.search = new URLSearchParams({
    url: 'https://x.com/i/status/' + id,
    omit_script: 'true',
    hide_thread: 'true',
    dnt: 'true',
  })
  const response = await request(url, {
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(6000),
  })
  if (!response.ok || !response.body) return null
  const decoder = new TextDecoder()
  let raw = ''
  for await (const chunk of response.body) {
    raw += decoder.decode(chunk, { stream: true })
    if (raw.length > 128000) return null
  }
  const data = JSON.parse(raw + decoder.decode())
  const ref = String(data.url).match(
    /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/(\w{1,15})\/status\/(\d+)\/?$/i,
  )
  const body = typeof data.html === 'string' && data.html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)
  if (!ref || ref[2] !== id || !body) return null
  const parsed = replyPreview.safeParse({
    id,
    handle: '@' + ref[1],
    name: data.author_name || undefined,
    text: plain(body[1]),
  })
  if (!parsed.success) return null
  const ttl = Number(data.cache_age)
  return { preview: parsed.data, ttl: Number.isFinite(ttl) ? Math.max(0, Math.min(900, ttl)) : 900 }
}

// Bounded per workspace. Do not persist public previews into a draft or cache failed requests.
export function publicReplies(request = fetch) {
  const entries = new Map()
  return async (id) => {
    if (!/^[1-9]\d{0,19}$/.test(id)) return null
    const cached = entries.get(id)
    if (cached?.until > Date.now()) return cached.preview
    const result = await lookup(id, request).catch(() => null)
    if (!result) return null
    if (entries.size >= 100) entries.delete(entries.keys().next().value)
    entries.set(id, { preview: result.preview, until: Date.now() + result.ttl * 1000 })
    return result.preview
  }
}

// Only provider responses may establish eligibility. Never trust author names,
// matching text, or IDs supplied in agent previews for this decision.
export function checkedReply(response, id, remote) {
  const { data, includes } = response
  if (data?.id !== id || !data.author_id || !remote) return null
  const author = includes?.users?.find((u) => u.id === data.author_id)
  if (!author || author.protected !== false) return null
  const mention = data.entities?.mentions?.some((m) => m.id === remote)
  const quote = data.referenced_tweets?.some(
    (ref) =>
      ref.type === 'quoted' &&
      includes.tweets?.some((post) => post.id === ref.id && post.author_id === remote),
  )
  const media = []
  for (const key of data.attachments?.media_keys || []) {
    const m = includes.media?.find((item) => item.media_key === key)
    if (!m) continue
    const video = m.type !== 'photo'
    const parsed = attachment.safeParse({
      url: video ? m.preview_image_url : m.url,
      alt: m.alt_text,
      video,
    })
    if (parsed.success) media.push(parsed.data)
  }
  // Drop only links identified by X as an attached media item.
  let text = data.note_tweet?.text || data.text || ''
  for (const e of data.entities?.urls || []) {
    if (
      media.length &&
      e.media_key &&
      data.attachments.media_keys.includes(e.media_key) &&
      text.endsWith(e.url)
    )
      text = text.slice(0, -e.url.length).trim()
  }
  const preview = replyPreview.safeParse({
    id,
    handle: '@' + author.username,
    name: author.name,
    text: text || data.text,
    created_at: data.created_at,
    profile_image_url: photo.safeParse(author.profile_image_url).data,
    media,
  })
  return preview.success ? { preview: preview.data, eligible: Boolean(mention || quote) } : null
}
