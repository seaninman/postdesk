import React, { useState } from 'react'
import { createPortal } from 'react-dom'
import { SlidersHorizontal, Minus, Plus, Download } from 'lucide-react'
import parseTweet from 'twitter-text/dist/esm/parseTweet'
import { icon, Modal } from './kit'
import { audiences, hasFormats } from './FormatPreview'

function exportArticle(t) {
  const file = new Blob(['# ' + t.article.title + '\n\n' + t.posts[0].text + '\n'], {
    type: 'text/markdown;charset=utf-8',
  })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = 'postdesk-article.md'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

function PostOptions({ t, x, close, apply, coverAllowed }) {
  const [kind, setKind] = useState(t.article ? 'article' : t.poll ? 'poll' : 'post')
  const [options, setOptions] = useState(t.poll?.options || ['', ''])
  const [minutes, setMinutes] = useState(t.poll?.durationMinutes ?? 1440)
  const [question, setQuestion] = useState(t.poll?.question || '')
  const [audience, setAudience] = useState(t.replySettings || '')
  const [title, setTitle] = useState(t.article?.title || '')
  const [finish, setFinish] = useState(Boolean(t.finisher))
  const [message, setMessage] = useState(
    t.finisher || 'If you enjoyed this thread, share the first post.',
  )
  const isPoll = kind === 'poll',
    isArticle = kind === 'article'
  const pollAvailable = !t.quoteId && !t.repostUrn && !t.posts[0].mediaIds.length
  const articleAvailable =
    !t.quoteId && !t.madeWithAi && !t.paidPartnership && t.posts.length === 1 && coverAllowed
  const max = x ? 25 : 30
  const canFinish = x && t.posts.length >= 2 && t.posts.length < 25
  const last = parseTweet(message.trim() + '\n\nhttps://x.com/i/status/1')
  let error = ''
  if (!isArticle && t.posts[0].text.length > 10000)
    error = 'Shorten the body to 10,000 characters before leaving article mode.'
  else if (isPoll && (options.some((o) => !o.trim()) || (!x && !question.trim())))
    error = 'Fill in the poll question and options.'
  else if (isPoll && new Set(options.map((o) => o.trim().toLowerCase())).size !== options.length)
    error = 'Use different poll options.'
  else if (finish && (!message.trim() || !last.valid))
    error = 'Shorten the finisher to fit the first post link or enter a message.'
  return (
    <Modal title="Post options" close={close}>
      <form
        className="formatForm"
        onSubmit={(e) => {
          e.preventDefault()
          if (error) return
          apply({
            poll: isPoll
              ? {
                  options: options.map((o) => o.trim()),
                  durationMinutes: Number(minutes),
                  ...(!x && { question: question.trim() }),
                }
              : undefined,
            article: isArticle ? { title: title.trim() } : undefined,
            replySettings: (!isArticle && audience) || undefined,
            finisher: canFinish && finish ? message.trim() : undefined,
          })
          close()
        }}
      >
        <label>
          Format
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="post">{x && t.posts.length > 1 ? 'Thread' : 'Post'}</option>
            <option value="poll" disabled={!pollAvailable}>
              Poll
            </option>
            {x && (
              <option value="article" disabled={!articleAvailable}>
                X Article
              </option>
            )}
          </select>
        </label>
        {!pollAvailable && (
          <small>To add a poll, remove any media, repost or quote from the first post.</small>
        )}
        {x && !articleAvailable && (
          <small>Articles need one original post, no disclosures and at most one cover image.</small>
        )}
        {isPoll && (
          <>
            {x ? (
              <small>Use your first post as the question.</small>
            ) : (
              <label>
                Question
                <input
                  required
                  maxLength={140}
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                />
              </label>
            )}
            {options.map((option, i) => (
              <div key={i} className="formatChoice">
                <label>
                  Option {i + 1}
                  <input
                    required
                    maxLength={max}
                    value={option}
                    onChange={(e) => setOptions(options.map((v, j) => (i === j ? e.target.value : v)))}
                  />
                </label>
                {options.length > 2 &&
                  icon(
                    Minus,
                    'Remove option ' + (i + 1),
                    () => setOptions(options.filter((_, j) => j !== i)),
                    { type: 'button' },
                  )}
              </div>
            ))}
            {options.length < 4 && (
              <button type="button" className="btn" onClick={() => setOptions([...options, ''])}>
                <Plus size={15} />
                Add option
              </button>
            )}
            {x ? (
              <label>
                Duration in minutes (5 to 10,080)
                <input
                  type="number"
                  value={minutes}
                  required
                  min="5"
                  max="10080"
                  onChange={(e) => setMinutes(e.target.value)}
                />
              </label>
            ) : (
              <label>
                Duration
                <select value={minutes} onChange={(e) => setMinutes(e.target.value)}>
                  {[1, 3, 7, 14].map((n) => (
                    <option key={n} value={n * 1440}>
                      {n} {n === 1 ? 'day' : 'days'}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        {isArticle && (
          <>
            <label>
              Article title
              <input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <small>
              The current post becomes the body. An attached image becomes the cover. X requires an
              eligible subscription and API access. Account restrictions may prevent publishing.
            </small>
            {(t.replySettings || t.poll) && (
              <small>Applying this format removes the poll or reply audience.</small>
            )}
          </>
        )}
        {x && !isArticle && (
          <label>
            Who can reply to the first post
            <select value={audience} onChange={(e) => setAudience(e.target.value)}>
              <option value="">Everyone</option>
              {Object.entries(audiences).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        {x && !isArticle && (
          <>
            <label className="check">
              <input
                type="checkbox"
                disabled={!canFinish}
                checked={finish}
                onChange={(e) => setFinish(e.target.checked)}
              />
              Add a thread finisher
            </label>
            {!canFinish && <small>Available on threads with 2 to 24 posts.</small>}
            {finish && (
              <>
                <label>
                  Closing message
                  <textarea
                    rows={3}
                    value={message}
                    maxLength={1000}
                    onChange={(e) => setMessage(e.target.value)}
                  />
                </label>
                <small>
                  {last.weightedLength} / 280 including the link to the first post. X can charge for an
                  extra reply with a link.
                </small>
              </>
            )}
          </>
        )}
        {error && (
          <div className="note warn" role="alert">
            {error}
          </div>
        )}
        <button className="btn primary full" disabled={!!error}>
          Apply options
        </button>
      </form>
    </Modal>
  )
}

export function PostFormats({ t, x, draft, modify, state }) {
  const [open, setOpen] = useState(false)
  const ids = t.posts[0].mediaIds
  const coverAllowed =
    !ids.length ||
    (ids.length === 1 &&
      ['image/png', 'image/jpeg'].includes(state.media.find((m) => m.id === ids[0])?.mime))
  if ((!draft && !t.article) || (!x && !t.poll && (ids.length || t.repostUrn))) return null
  return (
    <div className="formatBar">
      {draft && (
        <button
          className={'btn ' + (hasFormats(t) ? 'blue' : '')}
          title={
            x ? 'Poll, X Article, reply audience and thread finisher' : 'Add or edit a LinkedIn poll'
          }
          onClick={() => setOpen(true)}
        >
          <SlidersHorizontal size={15} />
          Post options
        </button>
      )}
      {t.article && (
        <>
          <button className="btn" onClick={() => exportArticle(t)}>
            <Download size={15} />
            Export Markdown
          </button>
          <small>
            X Article · Use # or ## for headings, &gt; for quotes, - or 1. for lists, and a full X post
            link on its own line to embed it. Attach one image for the cover.
          </small>
          <input
            className="articleTitle"
            aria-label="Article title"
            value={t.article.title}
            readOnly={!draft}
            placeholder="Article title"
            maxLength={100}
            onChange={(e) => modify({ article: { title: e.target.value } })}
          />
        </>
      )}
      {open &&
        draft &&
        createPortal(
          <PostOptions
            t={t}
            x={x}
            close={() => setOpen(false)}
            apply={modify}
            coverAllowed={coverAllowed}
          />,
          document.body,
        )}
    </div>
  )
}
