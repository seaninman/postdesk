import { linkedInPageClient } from './linkedin-pages.mjs'
import * as companyPosts from './linkedin-posts.mjs'
import { articleContent } from './article-content.mjs'
import { pollPayload, audience } from './post-formats.mjs'
import { linkedInMetrics } from './linkedin-metrics.mjs'
import { checkedReply } from './reply-preview.mjs'
import { publicationType } from './usage.mjs'
import { linkedInPhoto, xPhoto } from './photos.mjs'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const X = 'https://api.x.com/2'
const LI = 'https://api.linkedin.com'
const LI_TOKEN = 'https://www.linkedin.com/oauth/v2/accessToken'
const X_ID = /^\d{1,22}$/
const MEDIA_ID = /^\d{1,19}$/
const SEGMENT_BYTES = 4 * 1024 * 1024
const LI_ID = /^[A-Za-z0-9_-]{1,128}$/

function validate(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { uncertain: false })
}

// No raw provider errors, access tokens, signed upload URLs or response bodies
// leave this module. Only a final create request can put delivery in doubt.
function failure(action, uncertain, status) {
  const suffix = status ? ' (HTTP ' + status + ')' : ''
  const guidance = uncertain
    ? ' Check the account before retrying.'
    : status === 401
      ? ' Reconnect the account.'
      : status === 402
        ? ' Check the provider credit balance.'
        : status === 403
          ? ' Check account access and provider restrictions.'
          : status === 429
            ? ' The provider rate limit was reached.'
            : ''
  const error = new Error(
    action + (uncertain ? ' could not be confirmed' : ' failed') + suffix + '.' + guidance,
  )
  error.uncertain = uncertain
  error.providerStatus = status
  return error
}

function pkce(verifier) {
  validate(typeof verifier === 'string' && /^[\w.~-]{43,128}$/.test(verifier), 'Invalid OAuth verifier.')
  return {
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }
}

function checkRedirect(redirectUri, native) {
  const url = URL.parse(redirectUri)
  const loopback = ['127.0.0.1', '[::1]'].includes(url?.hostname)
  validate(
    url &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)),
    'OAuth requires an HTTPS or loopback callback.',
  )
  validate(!native || loopback, 'LinkedIn native OAuth requires a loopback IP.')
}

async function loadMedia(source, x) {
  if (typeof source.load !== 'function') return source
  let item
  try {
    item = await source.load()
  } catch {
    throw failure('Image retrieval', false)
  }
  validate(item?.mime?.startsWith('image/'), 'Invalid image attachment.')
  checkMedia([item], x)
  return item
}
function checkMedia(images, x) {
  validate(Array.isArray(images) && images.length <= 20, 'Too many images for this network.')
  if (images.some((item) => item?.mime === 'application/pdf')) {
    const doc = images[0]
    validate(
      !x &&
        images.length === 1 &&
        doc.bytes instanceof Uint8Array &&
        doc.bytes.length > 0 &&
        doc.bytes.length <= 5000000 &&
        typeof doc.alt === 'string' &&
        doc.alt.trim() &&
        doc.alt.length <= 200,
      'Use a single LinkedIn PDF with a title.',
    )
    return
  }
  if (images.some((item) => item?.mime === 'video/mp4')) {
    validate(images.length === 1, 'Attach one video without any other media.')
    const { bytes, alt, readRange, size } = images[0]
    const length = bytes instanceof Uint8Array ? bytes.length : typeof readRange === 'function' ? size : 0
    validate(
      Number.isSafeInteger(length) && length > 0 && length <= 100_000_000,
      'Use an MP4 up to 100 MB.',
    )
    validate(x || length >= 75000, 'LinkedIn videos require at least 75 KB.')
    validate(alt == null || alt === '', 'Image descriptions cannot be applied to videos.')
    return
  }
  for (const image of images) {
    if (images.length > 4 && typeof image?.load === 'function') continue
    validate(
      image &&
        image.bytes instanceof Uint8Array &&
        image.bytes.length > 0 &&
        image.bytes.length <= 5_000_000 &&
        ['image/png', 'image/jpeg'].includes(image.mime),
      'Images must be JPEG or PNG files up to 5 MB each.',
    )
    validate(
      image.alt == null || (typeof image.alt === 'string' && [...image.alt].length <= 1000),
      'Image descriptions must be 1,000 characters or fewer.',
    )
  }
}

export function createProviders({
  env = process.env,
  fetchImpl = globalThis.fetch,
  recordUsage = () => {},
  wait = delay,
  avatar,
} = {}) {
  const nativeLinkedIn = env.LINKEDIN_NATIVE_PKCE === 'true'
  const linkedInVersion = env.LINKEDIN_VERSION || '202611'

  function configured(platform) {
    if (platform === 'x') return Boolean(env.X_CLIENT_ID && env.X_CLIENT_SECRET)
    return (
      platform === 'linkedin' &&
      Boolean(
        env.LINKEDIN_CLIENT_ID &&
        (nativeLinkedIn || env.LINKEDIN_CLIENT_SECRET) &&
        /^\d{4}(0[1-9]|1[0-2])$/.test(linkedInVersion),
      )
    )
  }

  async function request(action, url, init, { final = false, json = true, allowEmpty = false } = {}) {
    let response
    try {
      response = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(45_000) })
    } catch {
      throw failure(action, final)
    }
    if (!response.ok) {
      const status = response.status
      await response.body?.cancel().catch(() => {})
      throw failure(action, final && (status < 400 || status === 408 || status >= 500), status)
    }
    if (allowEmpty && response.status === 204) return
    if (!json) {
      await response.body?.cancel().catch(() => {})
      return response.headers
    }
    try {
      return await response.json()
    } catch {
      throw failure(action, final)
    }
  }

  function authorize({ platform, redirectUri, state, verifier }) {
    validate(configured(platform), 'Configure the provider before connecting.')
    validate(typeof state === 'string' && state.length >= 16, 'Invalid OAuth state.')
    const x = platform === 'x'
    const native = !x && nativeLinkedIn
    checkRedirect(redirectUri, native)
    const url = new URL(
      x
        ? 'https://x.com/i/oauth2/authorize'
        : native
          ? 'https://www.linkedin.com/oauth/native-pkce/authorization'
          : 'https://www.linkedin.com/oauth/v2/authorization',
    )
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: x ? env.X_CLIENT_ID : env.LINKEDIN_CLIENT_ID,
      redirect_uri: redirectUri,
      scope: x
        ? 'tweet.read tweet.write users.read media offline.access'
        : 'openid profile w_member_social',
      state,
      ...(x || native ? pkce(verifier) : {}),
    })
      .toString()
      .replaceAll('+', '%20')
    return url.href
  }

  async function tokenRequest(platform, fields) {
    validate(configured(platform), 'Configure the provider before connecting.')
    const x = platform === 'x'
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' }
    const body = new URLSearchParams(fields)
    if (x) {
      headers.Authorization =
        'Basic ' + Buffer.from(env.X_CLIENT_ID + ':' + env.X_CLIENT_SECRET).toString('base64')
    } else {
      body.set('client_id', env.LINKEDIN_CLIENT_ID)
      if (!nativeLinkedIn) body.set('client_secret', env.LINKEDIN_CLIENT_SECRET)
    }
    const data = await request('OAuth token exchange', x ? X + '/oauth2/token' : LI_TOKEN, {
      method: 'POST',
      headers,
      body,
    })
    if (!x && fields.grant_type === 'authorization_code' && typeof data?.scope === 'string') {
      const granted = new Set(data.scope.split(/[ ,]+/))
      validate(
        ['openid', 'profile', 'w_member_social'].every((scope) => granted.has(scope)),
        'LinkedIn did not grant all required profile and sharing permissions.',
      )
    }
    const seconds = Number(data?.expires_in)
    validate(
      typeof data?.access_token === 'string' &&
        data.access_token &&
        Number.isSafeInteger(seconds) &&
        seconds > 0,
      'Provider returned incomplete access details. Reconnect the account.',
    )
    const result = { accessToken: data.access_token, expiresAt: Date.now() + seconds * 1000 }
    const refreshToken = data.refresh_token || fields.refresh_token
    if (typeof refreshToken === 'string' && refreshToken) result.refreshToken = refreshToken
    return result
  }

  async function checkReply({ id, remote, tokens }) {
    validate(typeof id === 'string' && X_ID.test(id), 'Invalid reply target.')
    const params = new URLSearchParams({
      expansions: 'author_id,attachments.media_keys,referenced_tweets.id',
      'tweet.fields': 'author_id,created_at,entities,referenced_tweets,attachments,note_tweet',
      'user.fields': 'username,name,protected,profile_image_url',
      'media.fields': 'media_key,type,url,preview_image_url,alt_text',
    })
    const data = await request('Reply check', X + '/tweets/' + id + '?' + params, {
      headers: { Authorization: 'Bearer ' + tokens.accessToken },
    })
    if (data?.data?.id) recordUsage(remote, 'read', data.data.id)
    for (const post of data?.includes?.tweets ?? []) if (post?.id) recordUsage(remote, 'read', post.id)
    for (const user of data?.includes?.users ?? []) if (user?.id) recordUsage(remote, 'user', user.id)
    return checkedReply(data, id, remote)
  }
  function analyticsUser({ remote, tokens }) {
    validate(typeof remote === 'string' && X_ID.test(remote), 'Invalid X account.')
    return request('X follower count', X + '/users/' + remote + '?user.fields=public_metrics', {
      headers: { Authorization: 'Bearer ' + tokens.accessToken },
    })
  }

  function analyticsPosts({ remote, tokens, limit }) {
    validate(typeof remote === 'string' && X_ID.test(remote), 'Invalid X account.')
    validate(Number.isInteger(limit) && limit >= 5 && limit <= 100, 'Invalid post count.')
    const params = new URLSearchParams({
      max_results: String(limit),
      exclude: 'retweets',
      'tweet.fields': 'id,author_id,text,created_at,public_metrics,non_public_metrics',
      start_time: new Date(Date.now() - 29 * 86400000).toISOString(),
    })
    return request('X post metrics', X + '/users/' + remote + '/tweets?' + params, {
      headers: { Authorization: 'Bearer ' + tokens.accessToken },
    })
  }

  async function xUser(tokens) {
    const profile = await request('Account lookup', X + '/users/me?user.fields=profile_image_url', {
      headers: { Authorization: 'Bearer ' + tokens.accessToken },
    })
    if (profile?.data?.id) recordUsage(profile.data.id, 'user', profile.data.id)
    return profile?.data
  }

  function linkedInUser(tokens) {
    return request('Account lookup', LI + '/v2/userinfo', {
      headers: { Authorization: 'Bearer ' + tokens.accessToken },
    })
  }

  async function refreshLinkedInPhoto({ remote, tokens }) {
    const user = await linkedInUser(tokens)
    validate(user?.sub === remote, 'LinkedIn member changed. Reconnect the original profile.')
    return linkedInPhoto(user.picture, fetchImpl, avatar)
  }

  async function exchange({ platform, redirectUri, code, verifier }) {
    const x = platform === 'x'
    validate(typeof code === 'string' && code, 'Missing authorization code.')
    checkRedirect(redirectUri, !x && nativeLinkedIn)
    const fields = { grant_type: 'authorization_code', redirect_uri: redirectUri, code }
    if (x || nativeLinkedIn) {
      pkce(verifier)
      fields.code_verifier = verifier
    }
    const tokens = await tokenRequest(platform, fields)
    const user = x ? await xUser(tokens) : await linkedInUser(tokens)
    const id = x ? user?.id : user?.sub
    const name = (typeof user?.name === 'string' && user.name.trim()) || (x ? user?.username : null)
    validate(
      typeof id === 'string' &&
        (x ? X_ID : LI_ID).test(id) &&
        typeof name === 'string' &&
        name &&
        (!x || (typeof user.username === 'string' && /^\w{1,15}$/.test(user.username))),
      'Provider returned an incomplete identity. Check the profile scopes and reconnect.',
    )
    const photo = x
      ? await xPhoto(user.profile_image_url, fetchImpl, avatar)
      : await linkedInPhoto(user.picture, fetchImpl, avatar)
    return {
      identity: { id, name, handle: x ? '@' + user.username : name, ...(photo && { photo }) },
      tokens,
    }
  }

  async function refresh({ platform, tokens }) {
    validate(
      tokens?.refreshToken && (platform !== 'linkedin' || !nativeLinkedIn),
      'Reconnect the account to renew authorization.',
    )
    return tokenRequest(platform, { grant_type: 'refresh_token', refresh_token: tokens.refreshToken })
  }

  async function waitForXMedia(id, result, headers) {
    // Only the initial upload or finalize response can signal synchronous success
    // by omitting processing_info. Once pending, require an explicit success.
    const deadline = Date.now() + 300_000
    for (let checks = 0; ; checks++) {
      validate(
        result?.data?.id === id && !result.errors?.length,
        'X did not confirm the uploaded media. The post was held.',
      )
      const info = result.data.processing_info
      if ((!checks && info === undefined) || info?.state === 'succeeded') return id
      validate(
        info?.state === 'pending' || info?.state === 'in_progress',
        'X could not process this media. Check its format and account limits.',
      )
      const seconds = info.check_after_secs ?? 1
      validate(Number.isSafeInteger(seconds) && seconds >= 0, 'Invalid X media processing delay.')
      const ms = Math.max(1, seconds) * 1000
      validate(
        checks < 120 && Date.now() + ms <= deadline,
        'X media processing timed out. The post was held.',
      )
      await wait(ms)
      result = await request('X media status', X + '/media/upload?command=STATUS&media_id=' + id, {
        method: 'GET',
        headers,
      })
    }
  }

  async function uploadXVideo(video, headers, remote) {
    const length = video.bytes instanceof Uint8Array ? video.bytes.length : video.size
    const url = X + '/media/upload'
    const init = await request('X video initialization', url + '/initialize', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        media_type: video.mime,
        media_category: 'tweet_video',
        total_bytes: length,
      }),
    })
    const id = init?.data?.id
    validate(
      typeof id === 'string' && MEDIA_ID.test(id) && !init.errors?.length,
      'Invalid X video upload ID.',
    )
    const session = url + '/' + id
    for (let offset = 0; offset < length; offset += SEGMENT_BYTES) {
      const size = Math.min(SEGMENT_BYTES, length - offset)
      // Read R2 clips one X segment at a time. A 100 MB buffer and its Blob
      // copies would exceed a Worker's memory limit.
      let chunk
      try {
        chunk =
          video.bytes instanceof Uint8Array
            ? video.bytes.subarray(offset, offset + size)
            : await video.readRange(offset, size)
      } catch {
        throw failure('Video read', false)
      }
      validate(chunk instanceof Uint8Array && chunk.length === size, 'Incomplete video segment.')
      const body = new FormData()
      body.set('segment_index', String(offset / SEGMENT_BYTES))
      body.set('media', new Blob([chunk], { type: video.mime }), 'chunk.mp4')
      const append = await request(
        'X video segment',
        session + '/append',
        { method: 'POST', headers, body },
        { allowEmpty: true },
      )
      validate(
        append === undefined || (append?.data && !append.errors?.length),
        'X rejected a video segment.',
      )
    }
    const result = await request('X video finalization', session + '/finalize', {
      method: 'POST',
      headers,
    })
    recordUsage(remote, 'upload')
    return waitForXMedia(id, result, headers)
  }

  async function uploadXImage(image, headers, remote) {
    const body = new FormData()
    body.set('media_category', 'tweet_image')
    body.set(
      'media',
      new Blob([image.bytes], { type: image.mime }),
      image.mime === 'image/png' ? 'post.png' : 'post.jpg',
    )
    const result = await request('X image upload', X + '/media/upload', { method: 'POST', headers, body })
    const id = result?.data?.id
    validate(typeof id === 'string' && MEDIA_ID.test(id), 'Invalid X image upload ID.')
    recordUsage(remote, 'upload')
    await waitForXMedia(id, result, headers)
    if (image.alt) {
      const meta = await request('X image description', X + '/media/metadata', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, metadata: { alt_text: { text: image.alt } } }),
      })
      recordUsage(remote, 'metadata')
      validate(meta?.data?.id === id && !meta.errors?.length, 'X did not confirm the image description.')
    }
    return id
  }

  async function publish({
    platform,
    tokens,
    identity,
    text,
    replyTo,
    quoteId,
    images = [],
    mentions,
    repostUrn,
    poll,
    article,
    replySettings,
    madeWithAi = false,
    paidPartnership = false,
  }) {
    validate(platform === 'x' || platform === 'linkedin', 'Unsupported provider.')
    const x = platform === 'x'
    const page = !x && /^organization:[1-9]\d{0,21}$/.test(identity?.id)
    validate(
      typeof identity?.id === 'string' &&
        (page ? tokens?.page === identity.id : !tokens?.page && (x ? X_ID : LI_ID).test(identity.id)),
      'Invalid account identity.',
    )
    validate(
      tokens?.accessToken && tokens.expiresAt > Date.now(),
      'Renew authorization before publishing.',
    )
    checkMedia(images, x)
    if (article) {
      validate(
        x && !replyTo && !quoteId && !poll && !replySettings && !madeWithAi && !paidPartnership,
        'X Articles must be standalone posts.',
      )
      validate(
        typeof article.title === 'string' &&
          article.title.trim() &&
          !/[\r\n]/.test(article.title) &&
          [...article.title].length <= 100 &&
          typeof text === 'string' &&
          text.trim() &&
          text.length <= 100_000,
        'Enter a valid article title and body.',
      )
      validate(
        images.length <= 1 && images.every((img) => img.mime.startsWith('image/')),
        'Use a single image for the article cover.',
      )
    }
    validate(
      !poll || (!images.length && !replyTo && !quoteId && !article),
      'Polls require an original post without media.',
    )
    const ballot = poll && pollPayload(poll, x)
    validate(
      !replySettings || (x && audience.includes(replySettings) && !replyTo && !article),
      'Invalid reply audience.',
    )
    validate(
      typeof text === 'string' && (text.trim() || images.length || (!x && (repostUrn || ballot))),
      'Add post text or media.',
    )
    const commentary = companyPosts.validateLinkedIn(
      { repostUrn, mentions, poll, posts: [{ text, mediaIds: images }] },
      { platform },
      true,
    )
    const auth = { Authorization: 'Bearer ' + tokens.accessToken }
    const headers = { ...auth, 'Content-Type': 'application/json' }
    if (x) {
      validate(!(replyTo && quoteId), 'Choose either a reply or a quote.')
      if (article) {
        const payload = { title: article.title, content_state: articleContent(text) }
        if (images.length) {
          payload.cover_media = {
            media_category: 'tweet_image',
            media_id: await uploadXImage(images[0], auth, identity.id),
          }
        }
        const draft = await request('X Article draft', X + '/articles/draft', {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        })
        const articleId = draft?.data?.id
        if (typeof articleId !== 'string' || !/^\d{1,19}$/.test(articleId))
          throw failure('X Article draft', false)
        recordUsage(identity.id, 'articleDraft')
        const response = await request(
          'X Article publication',
          X + '/articles/' + articleId + '/publish',
          { method: 'POST', headers },
          { final: true },
        )
        const id = response?.data?.post_id
        if (typeof id !== 'string' || !X_ID.test(id)) throw failure('X Article publication', true)
        recordUsage(identity.id, 'article')
        return { id, url: 'https://x.com/i/status/' + id }
      }
      const activity = publicationType(text, replyTo)
      const body = text ? { text } : {}
      if (ballot) body.poll = ballot
      if (replySettings) body.reply_settings = replySettings
      if (replyTo) {
        validate(typeof replyTo === 'string' && X_ID.test(replyTo), 'Invalid X reply target.')
        body.reply = { in_reply_to_tweet_id: replyTo }
      }
      if (quoteId) {
        validate(env.X_QUOTE_ENABLED === 'true', 'Live X quote posts require Enterprise access.')
        validate(typeof quoteId === 'string' && X_ID.test(quoteId), 'Invalid X quote target.')
        body.quote_tweet_id = quoteId
      }
      if (madeWithAi === true) body.made_with_ai = true
      if (paidPartnership === true) body.paid_partnership = true
      if (images.length) {
        const media_ids = []
        for (const source of images) {
          const item = await loadMedia(source, true)
          const upload = item.mime === 'video/mp4' ? uploadXVideo : uploadXImage
          media_ids.push(await upload(item, auth, identity.id))
        }
        body.media = { media_ids }
      }
      const result = await request(
        'X publication',
        X + '/tweets',
        { method: 'POST', headers, body: JSON.stringify(body) },
        { final: true },
      )
      const id = result?.data?.id
      if (typeof id !== 'string' || !X_ID.test(id)) throw failure('X publication', true)
      recordUsage(identity.id, activity)
      return { id, url: 'https://x.com/i/status/' + id }
    }

    validate(!replyTo && !quoteId, 'LinkedIn supports original posts only.')
    headers['LinkedIn-Version'] = linkedInVersion
    headers['X-Restli-Protocol-Version'] = '2.0.0'
    const author = (page ? 'urn:li:' : 'urn:li:person:') + identity.id
    const body = {
      author,
      commentary,
      ...(repostUrn && { reshareContext: { parent: repostUrn } }),
      visibility: 'PUBLIC',
      distribution: {
        feedDistribution: 'MAIN_FEED',
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    }
    if (ballot) body.content = { poll: ballot }
    const media = []
    for (const image of images)
      media.push(
        await companyPosts.uploadLinkedIn(await loadMedia(image, false), author, headers, request, wait),
      )
    if (media.length === 1) body.content = { media: media[0] }
    if (media.length > 1) body.content = { multiImage: { images: media } }
    const result = await request(
      'LinkedIn publication',
      LI + '/rest/posts',
      { method: 'POST', headers, body: JSON.stringify(body) },
      { final: true, json: false },
    )
    const id = result.get('x-restli-id')
    if (!/^urn:li:(share|ugcPost):\d+$/.test(id)) throw failure('LinkedIn publication', true)
    return { id, url: 'https://www.linkedin.com/feed/update/' + id + '/' }
  }

  async function credits(tokens) {
    const result = await request('Credit lookup', X + '/usage/credits', {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + tokens.accessToken },
    })
    const data = result?.data
    const valid = (v) => Number.isFinite(v) && Math.abs(v) < 1e9
    validate(
      !result?.errors?.length &&
        data &&
        [data.total_balance, data.prepaid_balance, data.free_balance].every(valid) &&
        data.total_balance >= 0 &&
        data.free_balance >= 0 &&
        Math.abs(Math.max(0, data.prepaid_balance + data.free_balance) - data.total_balance) < 0.001,
      'X returned an invalid balance.',
    )
    const expiries = Array.isArray(data.free_grants)
      ? data.free_grants
          .filter(
            (g) =>
              g?.amount > 0 &&
              typeof g.expires_at === 'string' &&
              Number.isFinite(Date.parse(g.expires_at)),
          )
          .map((g) => new Date(g.expires_at).toISOString())
          .sort()
      : []
    return {
      paid: Math.round(data.prepaid_balance * 1000),
      free: Math.round(data.free_balance * 1000),
      total: Math.round(data.total_balance * 1000),
      expires: expiries[0] ?? null,
    }
  }

  return {
    configured,
    authorize,
    exchange,
    refreshLinkedInPhoto,
    linkedInPage: linkedInPageClient(request, linkedInVersion),
    linkedInMetrics: linkedInMetrics(request, linkedInVersion),
    refresh,
    publish,
    xUser,
    checkReply,
    credits,
    analyticsUser,
    analyticsPosts,
  }
}
