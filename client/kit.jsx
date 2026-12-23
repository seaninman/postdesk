import React, { useRef, useEffect } from 'react'
import {
  X,
  Send,
  Sun,
  MessageCircle,
  Repeat2,
  Heart,
  ChartNoAxesColumn,
  Bookmark,
  Share,
  ThumbsUp,
  MoreHorizontal,
  Globe,
  ArrowUpRight,
} from 'lucide-react'
import { DateTime } from 'luxon'
export async function api(path, body) {
  const res = await fetch(
    path,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-postdesk': 'owner' },
          body: JSON.stringify(body),
        },
  )
  const result = await res.json()
  if (!res.ok) throw Object.assign(new Error(result.error || 'Request failed'), { status: res.status })
  return result
}
export const acct = (state, id) =>
  state.accounts.find((a) => a.id === id) ?? state.removedBrowsers?.find((a) => a.id === id)
export const parts = ({ title, tags, planAt, targets }) => ({ title, tags, targets, planAt })
export const label = (d) => d.title || d.targets[0].posts[0].text.slice(0, 55) || 'Untitled draft'
export const tabOf = (d) =>
  ({ draft: 'Drafts', manual: 'Drafts', archived: 'Archive', trashed: 'Trash', posted: 'Posted' })[
    d.status
  ] || 'Queue'
export const timing = (d) =>
  d.status === 'trashed' ? d.updatedAt : d.postedAt || d.scheduledAt || d.planAt || d.updatedAt
export const fmt = (s, zone, format = 'LLL d, h:mm a') =>
  s ? DateTime.fromISO(s, { zone }).toFormat(format) : ''
export const icon = (Icon, title, fn, props = {}) => (
  <button type="button" title={title} aria-label={title} className="icon" onClick={fn} {...props}>
    <Icon size={17} />
  </button>
)
export const empty = (accountId, text = '') => ({ accountId, posts: [{ text, mediaIds: [] }] })
export function Mark({ platform = 'x', size = 15 }) {
  return platform === 'x' ? (
    <svg width={size} height={size} aria-label="X" role="img" viewBox="0 0 24 24">
      <path
        fill="currentColor"
        d="M18.9 2H22l-7.2 8.3L23.3 22h-6.7l-5.3-7.1L5 22H1.8l7.9-9L1.5 2h6.9l4.8 6.4zM17.7 20h1.9L7.4 3.9h-2z"
      />
    </svg>
  ) : (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-label="LinkedIn" role="img">
      <rect width="20" height="20" rx="3.2" fill="#0a66c2" />
      <path
        d="M3 8h3v9H3zm5 0h2.8v1.3C12.6 6.7 17 7.2 17 12v5h-3v-5c0-2.6-3-2.4-3 .2V17H8z"
        fill="white"
      />
      <circle cx="4.5" cy="4.8" r="1.65" fill="white" />
    </svg>
  )
}
export function Avatar({ a, size = 36, badge = false }) {
  const [failed, setFailed] = React.useState(null)
  const plane = a.handle === '@paperplane',
    sun = a.handle === '@sundial'
  return (
    <span
      className={'avatar tone' + (a.id % 6)}
      style={{ width: size, height: size, fontSize: size * 0.36 }}
    >
      {a.photo && failed !== a.photo ? (
        <img className="profilePhoto" src={a.photo} alt="" onError={() => setFailed(a.photo)} />
      ) : plane ? (
        <Send size={size * 0.55} fill="#fff" strokeWidth={1.4} />
      ) : sun ? (
        <Sun size={size * 0.64} />
      ) : (
        a.name
          .split(/\s+/)
          .map((w) => w[0])
          .slice(0, 2)
          .join('')
          .toUpperCase()
      )}
      {badge && (
        <span className="badge">
          <Mark platform={a.platform} size={12} />
        </span>
      )}
    </span>
  )
}
export function Modal({ title, close, children, wide = false }) {
  const ref = useRef(null)
  useEffect(() => {
    const node = ref.current
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={wide ? 'wide' : ''}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="dialogbody">
        <header>
          <h2>{title}</h2>
          {icon(X, 'Close', close)}
        </header>
        {children}
      </div>
    </dialog>
  )
}
export const hasVideo = (state, post) =>
  post.mediaIds.length === 1 && state.media.find((m) => m.id === post.mediaIds[0])?.mime === 'video/mp4'

function AttachedVideo({ id }) {
  const [failed, setFailed] = React.useState(false)
  return (
    <>
      <video
        src={'/api/media/' + id}
        aria-label="Attached video"
        controls
        playsInline
        preload="metadata"
        onError={() => setFailed(true)}
        onLoadedMetadata={() => setFailed(false)}
      />
      {failed && (
        <small role="alert">Video unavailable. Check your sign-in and browser playback support.</small>
      )}
    </>
  )
}

export function PostMedia({ post, state, remove }) {
  return post.mediaIds.length ? (
    <div className={'gallery grid' + post.mediaIds.length}>
      {post.mediaIds.map((id, i) => {
        const m = state.media.find((m) => m.id === id)
        const video = m?.mime === 'video/mp4'
        return (
          <div key={id}>
            {video ? (
              <AttachedVideo id={id} />
            ) : (
              <img src={'/api/media/' + id} alt={m?.alt || 'Attached image'} title={m?.alt} />
            )}
            {remove && icon(X, video ? 'Remove video' : 'Remove image ' + (i + 1), () => remove(id))}
          </div>
        )
      })}
    </div>
  ) : null
}
// Share one request between the editor, preview and review dialog. Keep public content
// out of localStorage, autosave, and the post being sent.
const pendingReplies = new Map()
function requestOriginal(draftId, id) {
  const key = draftId + ':' + id
  if (!pendingReplies.has(key)) {
    const task = api('/api/reply-preview', { draftId, id })
      .then(({ preview }) => (preview?.id === id ? preview : null))
      .catch(() => null)
      .finally(() => pendingReplies.delete(key))
    pendingReplies.set(key, task)
  }
  return pendingReplies.get(key)
}

function postTime(id, fallback) {
  // X snowflake IDs encode the creation time in their high bits.
  const ms = Number(BigInt(id) >> 22n) + 1288834974657
  if (id.length >= 15 && ms <= Date.now()) return new Date(ms).toISOString()
  return fallback
}

function Original({ t, draftId, live, connected }) {
  const id = t.replyTo
  const supplied = t.replyPreview?.id === id ? t.replyPreview : null
  const [result, setResult] = React.useState(undefined)
  const [attempt, retry] = React.useState(0)
  const [expanded, expand] = React.useState(false)
  const lookup = live && (!supplied || attempt > 0)
  useEffect(() => {
    if (!lookup) return
    let current = true
    setResult(undefined)
    // Give the editor a chance to save a just-changed reference.
    const timer = setTimeout(
      () =>
        requestOriginal(draftId, id).then((value) => {
          if (current) setResult(value)
        }),
      650,
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [id, draftId, lookup, attempt])
  const p = result || supplied
  const time = postTime(id, p?.created_at)
  const loading = lookup && result === undefined
  const long = p && (p.text.length > 460 || p.text.split('\n').length > 8)
  const avatar = p && {
    id: 0,
    name: p.name || p.handle.slice(1),
    handle: '',
    photo: !result ? supplied?.profile_image_url : undefined,
  }
  return (
    <section aria-label="Original X post" className={'original' + (connected ? ' connected' : '')}>
      <div className="spine">
        {avatar ? (
          <Avatar a={avatar} size={40} />
        ) : (
          <span className="originalMark">
            <Mark size={17} />
          </span>
        )}
      </div>
      <div className="originalBody">
        <div className="originalMeta">
          <strong dir="auto">{p?.name || p?.handle || 'Original post'}</strong>
          {p?.name && <span>{p.handle}</span>}
          {time && (
            <time dateTime={time} title={new Date(time).toLocaleString()}>
              {new Date(time).toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              })}
            </time>
          )}
          <a
            href={'https://x.com/i/status/' + id}
            target="_blank"
            rel="noreferrer"
            title={'Open X post ' + id}
          >
            View on X <ArrowUpRight size={13} />
          </a>
        </div>
        {p && (
          <div className={'originalText' + (long && !expanded ? ' folded' : '')} dir="auto">
            {p.text}
          </div>
        )}
        {long && (
          <button type="button" onClick={() => expand(!expanded)} aria-expanded={expanded}>
            {expanded ? 'Show less' : 'Show full post'}
          </button>
        )}
        <div className="originalSource" role="status">
          {p && !result && <span>Supplied with draft · Unverified</span>}
          {loading
            ? 'Loading original from X…'
            : lookup && !result
              ? 'Public preview unavailable.'
              : !p
                ? 'Preview unavailable in simulation.'
                : null}
          {live && !loading && !result && (
            <button type="button" onClick={() => retry(attempt + 1)}>
              {attempt || !supplied ? 'Retry preview' : 'Check on X'}
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
export function Reference({ t, draftId, live, connected = false }) {
  if (t.replyTo) return <Original key={draftId + ':' + t.replyTo} {...{ t, draftId, live, connected }} />
  if (!t.quoteId) return null
  return (
    <a
      className="reference"
      href={'https://x.com/i/status/' + t.quoteId}
      target="_blank"
      rel="noreferrer"
    >
      Quote X post {t.quoteId} <ArrowUpRight size={13} />
    </a>
  )
}
export function Preview({ state, t, mobile, draftId }) {
  const a = acct(state, t.accountId),
    x = a.platform === 'x'
  return (
    <div className={'device ' + (mobile ? 'small' : 'large') + (x ? ' x' : ' li')}>
      {x ? (
        <>
          <div className="nethead">
            <Mark size={23} />
          </div>
          <div className="feedtabs">
            <b>For you</b>
            <span>Following</span>
          </div>
        </>
      ) : (
        <div className="liheader">
          <Mark platform="linkedin" size={24} /> Home
        </div>
      )}
      {t.replyTo && <Reference t={t} draftId={draftId} live={state.live} connected />}
      {t.posts.map((p, i) => (
        <div className="feedpost" key={i}>
          <div className="profile">
            <Avatar a={a} size={38} />
            <div className="feedidentity">
              <b>{a.name}</b>
              {x ? (
                <span>{a.handle} · now</span>
              ) : (
                <span>
                  Now · <Globe size={11} />
                </span>
              )}
            </div>
            <MoreHorizontal size={17} />
          </div>
          <div className="postcopy">
            {i === 0 && !t.replyTo && <Reference t={t} />}
            <div className="copy">
              {p.text ||
                (!p.mediaIds.length && <span className="muted">Your post will appear here.</span>)}
            </div>
            <PostMedia post={p} state={state} />
            {t.paidPartnership && <small>Paid partnership</small>}
            {t.madeWithAi && <small>Made with AI</small>}
            <div className="socialicons">
              {(x
                ? [MessageCircle, Repeat2, Heart, ChartNoAxesColumn, Bookmark, Share]
                : [ThumbsUp, MessageCircle, Repeat2, Send]
              ).map((I, j) => (
                <I key={j} size={16} />
              ))}
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}
export function AutoText({ text, change, disabled, index }) {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    const resize = () => {
      el.style.height = 'auto'
      el.style.height = el.scrollHeight + 2 + 'px'
    }
    resize()
    let width = el.clientWidth
    const observer = new ResizeObserver(() => {
      if (width !== el.clientWidth) {
        width = el.clientWidth
        resize()
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [text])
  return (
    <textarea
      ref={ref}
      value={text}
      rows="1"
      aria-label={'Post ' + (index + 1)}
      placeholder={index ? 'Continue the thread…' : 'What’s on your mind?'}
      onChange={(e) => change(e.target.value)}
      readOnly={disabled}
    />
  )
}
