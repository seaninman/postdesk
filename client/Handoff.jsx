import React, { useState } from 'react'
import {
  ArrowUpRight,
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  KeyRound,
  LockKeyhole,
} from 'lucide-react'
import { acct, Avatar, Mark, Modal, Reference, PostMedia, api } from './kit'

// X selects the signed-in account. "via" only appends an attribution to the text.
export function intent(target) {
  if (target.quoteId) return 'https://x.com/i/status/' + target.quoteId
  const url = new URL('https://x.com/intent/tweet')
  url.searchParams.set('text', target.posts[0].text)
  if (target.replyTo) url.searchParams.set('in_reply_to', target.replyTo)
  return url.href
}

export function DeliveryChoice({ method, select }) {
  return (
    <div className="choices" role="group" aria-label="X publishing method">
      {[
        [
          'api',
          KeyRound,
          'X API',
          'Connect with OAuth to schedule or publish directly. X charges may apply.',
        ],
        [
          'browser',
          Globe,
          'Browser',
          'Finish in X with your signed-in account. No API key or posting fee.',
        ],
      ].map(([key, I, name, description]) => (
        <button type="button" key={key} aria-pressed={method === key} onClick={() => select(key)}>
          <I size={17} />
          <span className="grow">
            <strong>{name}</strong>
            {key === 'api' && <span className="pill">Default</span>}
            <small>{description}</small>
          </span>
          <span className="radio" />
        </button>
      ))}
    </div>
  )
}

function Clip({ text, caption }) {
  const [copied, success] = useState(false),
    [error, failed] = useState(false)
  return (
    <>
      <button
        type="button"
        className="copytext"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text)
            success(true)
            failed(false)
            setTimeout(() => success(false), 1800)
          } catch {
            failed(true)
          }
        }}
      >
        {copied ? <Check size={13} /> : <Copy size={13} />}
        {copied ? 'Copied' : caption}
      </button>
      {error && <small role="alert">Select the text and copy it manually.</small>}
    </>
  )
}

export function Handoff({ state, d, close, change, onHandoff }) {
  const t = d.targets[0],
    a = acct(state, t.accountId),
    frozen = d.status === 'manual'
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
  const url = intent(t),
    thread = t.posts.length > 1,
    media = t.posts.some((p) => p.mediaIds.length)
  async function transfer() {
    if (busy) return
    fail('')
    wait(true)
    // Reserve the tab inside the user gesture. No draft leaves the app before the version check.
    let tab
    try {
      tab = window.open('about:blank', '_blank')
      if (!tab) throw new Error('Allow pop-ups for Postdesk, then try again.')
      tab.opener = null
      const current = await api('/api/handoff', { id: d.id, version: d.version })
      onHandoff(current)
      if (tab.closed) throw new Error('X was closed. Use Open X again when ready.')
      tab.location.replace(url)
      // Once navigation starts, never close X or reopen the composer on a save error.
      tab = null
      if (t.replyTo) {
        try {
          onHandoff(
            await api('/api/change', { id: current.id, version: current.version, action: 'opened' }),
          )
        } catch {
          fail('X opened. Reload Postdesk to check the reply status before trying again.')
        }
      }
    } catch (e) {
      tab?.close()
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  async function finish(action, at) {
    if (busy) return
    wait(true)
    fail('')
    try {
      await change(action, at)
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title={frozen ? 'Confirm your X post' : t.replyTo ? 'Review reply' : 'Review for X'}
      close={() => !busy && close()}
      wide
    >
      <div className="handoff">
        <div className="recipient">
          <Avatar a={a} badge size={40} />
          <div className="grow">
            <strong>{a.name}</strong>
            <small>{a.handle}</small>
          </div>
          <span className="pill">
            <Globe size={13} />
            Browser
          </span>
        </div>
        <div className="advice">
          {frozen ? (
            <>
              <b>Waiting for your confirmation</b>
              <p>
                Finish posting as <strong>{a.handle}</strong> on X. Postdesk can’t see whether you posted.
                Check the profile before trying again.
              </p>
            </>
          ) : (
            <>
              <b>Check the active account on X</b>
              <p>
                X uses your current login. Switch to <strong>{a.handle}</strong> if needed.{' '}
                {t.replyTo
                  ? 'Verify the original post before sending your reply on X. If the reply target is missing, copy your text and reply from the original post.'
                  : 'Click Post on X to finish.'}{' '}
                Postdesk won’t submit it for you.
              </p>
            </>
          )}
        </div>
        {frozen && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              finish('confirm', new FormData(e.currentTarget).get('url').trim())
            }}
          >
            <label>
              Published post URL
              <input
                required
                type="url"
                name="url"
                autoComplete="off"
                placeholder={'https://x.com/' + a.handle.slice(1) + '/status/…'}
              />
            </label>
            <small>
              {thread ? 'Paste the first post’s link after publishing the whole thread. ' : ' '}This
              records your confirmation without querying X.
            </small>
            <button className="btn primary full" disabled={busy}>
              Confirm posted
            </button>
          </form>
        )}
        {(t.quoteId || thread || media || t.paidPartnership || t.madeWithAi) && (
          <div className="transfernotes">
            {t.quoteId && <p>Open the original post, choose Quote on X and paste your text manually.</p>}
            {thread && (
              <p>
                Only the first post can be prefilled. Copy the rest into the thread on X before posting.
              </p>
            )}
            {media && <p>Download and attach each file on X. Copy any image descriptions separately.</p>}
            {t.paidPartnership && <p>Set the paid partnership disclosure on X.</p>}
            {t.madeWithAi && <p>Set the AI disclosure on X.</p>}
          </div>
        )}
        <Reference t={t} draftId={d.id} state={state} />
        {t.posts.map((post, i) => (
          <div key={i} className="manualpost">
            <div className="row">
              <b>
                {thread
                  ? 'Post ' + (i + 1) + ' of ' + t.posts.length
                  : t.replyTo
                    ? 'Your reply'
                    : 'Post text'}
              </b>
              <div className="grow" />
              {post.text && <Clip text={post.text} caption="Copy text" />}
            </div>
            <div className="copy">{post.text}</div>
            <PostMedia state={state} post={post} />
            {post.mediaIds.map((id, j) => {
              const m = state.media.find((m) => m.id === id)
              const video = m?.mime === 'video/mp4'
              const filename = video
                ? 'video.mp4'
                : 'image-' + (j + 1) + (m?.mime === 'image/png' ? '.png' : '.jpg')
              return (
                <div key={id} className="assetline">
                  <div className="row">
                    <a download={'post-' + (i + 1) + '-' + filename} href={'/api/media/' + id}>
                      <Download size={13} /> {video ? 'Download video' : 'Image ' + (j + 1)}
                    </a>
                    <div className="grow" />
                    {m?.alt && <Clip text={m.alt} caption="Copy alt text" />}
                  </div>
                  {!video && <small>{m?.alt || 'No alt text'}</small>}
                </div>
              )
            })}
          </div>
        ))}
        {error && (
          <div className="red note" role="alert">
            {error}
          </div>
        )}
        {frozen ? (
          <div className="row manualactions">
            <button
              className="btn secondary"
              type="button"
              onClick={() => finish('resume')}
              disabled={busy}
            >
              Return to draft
            </button>
            <button type="button" className="btn secondary" onClick={transfer} disabled={busy}>
              Open X again <ExternalLink size={14} />
            </button>
          </div>
        ) : (
          <>
            <p className="fineprint">
              <LockKeyhole size={14} />{' '}
              {t.quoteId
                ? 'Opening the original locks this draft until you confirm or return.'
                : 'The first post’s text travels in the X link and may appear in browser history.'}
            </p>
            {t.replyTo && (
              <p>
                Opening X moves this reply to Posted as unverified. If you cancel, choose Move back to
                drafts in Postdesk.
              </p>
            )}
            <button
              className="btn primary full"
              onClick={transfer}
              disabled={busy || t.posts.some((p) => !p.text.trim() && !p.mediaIds.length)}
            >
              {busy
                ? 'Checking draft…'
                : t.quoteId
                  ? 'Open original on X'
                  : t.replyTo
                    ? 'Reply on X'
                    : 'Publish to X'}
              <ArrowUpRight size={16} />
            </button>
            {t.posts.some((p) => !p.text.trim() && !p.mediaIds.length) && (
              <small>Remove empty posts before continuing.</small>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
