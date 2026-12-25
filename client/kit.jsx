import { Finisher, FormatPreview } from './FormatPreview'
import React, { useRef, useEffect } from 'react'
import {
  X,
  Send,
  Sun,
  MessageCircle,
  Settings2,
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
  ({
    draft: 'Drafts',
    manual: 'Drafts',
    opened: 'Posted',
    archived: 'Archive',
    trashed: 'Trash',
    posted: 'Posted',
  })[d.status] || 'Queue'
export const timing = (d) =>
  ['trashed', 'opened'].includes(d.status)
    ? d.updatedAt
    : d.postedAt || d.scheduledAt || d.planAt || d.updatedAt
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
export function Modal({ title, close, children, wide = false, sidebar }) {
  const ref = useRef(null)
  useEffect(() => {
    const node = ref.current
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={sidebar ? 'settingsWindow' : wide ? 'wide' : ''}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      {sidebar}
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
    <div className={'gallery grid' + post.mediaIds.length + (post.mediaIds.length > 4 ? ' many' : '')}>
      {post.mediaIds.map((id, i) => {
        const m = state.media.find((m) => m.id === id)
        if (m?.mime === 'application/pdf')
          return (
            <div key={id}>
              <a className="documentCard" href={'/api/media/' + id} download="postdesk.pdf">
                <strong>{m.alt}</strong>
                <small>PDF carousel · Download to review</small>
              </a>
              {remove && icon(X, 'Remove PDF', () => remove(id))}
            </div>
          )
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
function requestOriginal(draftId, id, accountId, checked) {
  const key = [draftId, id, accountId, checked].join(':')
  if (!pendingReplies.has(key)) {
    const task = api('/api/reply-preview', { draftId, id, accountId })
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

function shortTime(time) {
  const seconds = Math.max(0, (Date.now() - Date.parse(time)) / 1000)
  if (seconds < 60) return 'now'
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm'
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h'
  if (seconds < 604800) return Math.floor(seconds / 86400) + 'd'
  return new Date(time).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(seconds > 31536000 && { year: 'numeric' }),
  })
}
function OriginalMedia({ item }) {
  const [failed, fail] = React.useState(false)
  if (failed) return null
  return (
    <div className="originalAttachment">
      <img
        src={item.url}
        alt={item.alt || 'Original post attachment'}
        referrerPolicy="no-referrer"
        onError={() => fail(true)}
      />
      {item.video && <span>Video on X</span>}
    </div>
  )
}
export const replyStatus = (state, t) => state?.replyChecks?.[t.accountId + ':' + t.replyTo]
export const canReply = (state, t) => state.replies || replyStatus(state, t) === true

function Original({ t, draftId, state, edit, check }) {
  const id = t.replyTo
  const live = state.live
  const checked = replyStatus(state, t) !== undefined
  const supplied = t.replyPreview?.id === id ? t.replyPreview : null
  const [result, setResult] = React.useState(undefined)
  const [attempt, retry] = React.useState(0)
  const lookup = live && (checked || !supplied || attempt > 0)
  useEffect(() => {
    if (!lookup) return
    let current = true
    setResult(undefined)
    const timer = setTimeout(
      () =>
        requestOriginal(draftId, id, t.accountId, checked).then((value) => {
          if (current) setResult(value)
        }),
      checked ? 0 : 650,
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [id, draftId, t.accountId, lookup, attempt, checked])
  const p = result || supplied
  const time = postTime(id, p?.created_at)
  const loading = lookup && result === undefined
  const avatar = p && { id: 0, name: p.name || p.handle.slice(1), handle: '', photo: p.profile_image_url }
  const href = 'https://x.com/i/status/' + id
  return (
    <section aria-label="Original X post" className="original" tabIndex={0}>
      <div className="originalBar">
        <span>
          <MessageCircle size={14} /> Replying to:
        </span>
        {check && !checked && (
          <button
            type="button"
            onClick={check}
            title="Check direct reply access and load media using X credits"
          >
            Check reply
          </button>
        )}
        {edit && (
          <button type="button" onClick={edit}>
            <Settings2 size={13} /> Edit link
          </button>
        )}
      </div>
      <div className="originalRow">
        {avatar ? (
          <Avatar a={avatar} size={48} />
        ) : (
          <span className="originalMark">
            <Mark size={17} />
          </span>
        )}
        <div className="originalBody">
          <a
            className="originalMeta"
            href={href}
            target="_blank"
            rel="noreferrer"
            aria-label="View on X"
            title="View on X"
          >
            <strong dir="auto">{p?.name || p?.handle || 'View on X'}</strong>
            {p?.name && <span>{p.handle}</span>}
            {time && (
              <time dateTime={time} title={new Date(time).toLocaleString()}>
                · {shortTime(time)}
              </time>
            )}
            <ArrowUpRight size={13} />
          </a>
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
          {p && (
            <div className="originalText" dir="auto">
              {p.text}
            </div>
          )}
          {!!p?.media?.length && (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="originalMedia"
              aria-label="View attachments on X"
            >
              {p.media.map((item, i) => (
                <OriginalMedia key={item.url + i} item={item} />
              ))}
            </a>
          )}
        </div>
      </div>
    </section>
  )
}
export function Reference({ t, draftId, state, edit, check }) {
  if (t.replyTo)
    return (
      <Original
        key={[draftId, t.accountId, t.replyTo, replyStatus(state, t)].join(':')}
        {...{ t, draftId, state, edit, check }}
      />
    )
  if (t.repostUrn || t.mentions?.length)
    return (
      <div className="linkedReferences">
        {t.repostUrn && (
          <a
            href={'https://www.linkedin.com/feed/update/' + t.repostUrn + '/'}
            rel="noreferrer"
            target="_blank"
          >
            Repost · {t.repostUrn} <ArrowUpRight size={13} />
          </a>
        )}
        {t.mentions?.map((m) => (
          <a
            key={m.name}
            href={'https://www.linkedin.com/company/' + m.organizationId + '/'}
            rel="noreferrer"
            target="_blank"
          >
            @{m.name} · {m.organizationId} <ArrowUpRight size={13} />
          </a>
        ))}
      </div>
    )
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
      {t.replyTo && <Reference t={t} draftId={draftId} state={state} />}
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
            {!t.article && (
              <div className="copy">
                {p.text ||
                  (!p.mediaIds.length && !t.poll && !t.repostUrn && (
                    <span className="muted">Your post will appear here.</span>
                  ))}
              </div>
            )}
            <PostMedia post={p} state={state} />
            {i === 0 && <FormatPreview t={t} showBody />}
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
      <Finisher t={t} />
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
