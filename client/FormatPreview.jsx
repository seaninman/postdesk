import React from 'react'
import { articleContent } from '../server/article-content.mjs'
import './formats.css'

export const audiences = {
  following: 'People you follow',
  mentionedUsers: 'Only accounts you mention',
  subscribers: 'Your subscribers',
  verified: 'Verified accounts',
}

export function hasFormats(t) {
  return Boolean(t.poll || t.replySettings || t.article || t.finisher)
}

// The editor and approval dialog use the same block parser as the publisher.
// Rely on React text escaping even when content came from a remote agent.
function Article({ t }) {
  const { blocks, entities } = articleContent(t.posts[0].text)
  let ordered = 0
  return (
    <div className="articleView">
      <strong>{t.article.title || 'Untitled X Article'}</strong>
      {blocks.map(({ type, text, entity_ranges }, i) => {
        ordered = type === 'ordered-list-item' ? ordered + 1 : 0
        if (type === 'atomic') {
          const id = entities[entity_ranges[0].key].value.data.post_id
          return (
            <a key={i} rel="noreferrer" target="_blank" href={'https://x.com/i/status/' + id}>
              Embedded X post {id}
            </a>
          )
        }
        return (
          <div className={type} key={i}>
            {ordered ? ordered + '. ' : type === 'unordered-list-item' ? '• ' : ''}
            {text}
          </div>
        )
      })}
    </div>
  )
}

export function FormatPreview({ t, showBody = false }) {
  const duration = t.poll?.durationMinutes
  const days = duration / 1440
  return (
    <>
      {showBody && t.article && <Article t={t} />}
      {t.poll && (
        <div className="ballotCard">
          {t.poll.question && <b>{t.poll.question}</b>}
          {t.poll.options.map((option, i) => (
            <div key={i}>{option}</div>
          ))}
          <small>
            Poll ·{' '}
            {Number.isInteger(days) ? days + (days === 1 ? ' day' : ' days') : duration + ' minutes'}
          </small>
        </div>
      )}
      {t.replySettings && <small>Who can reply · {audiences[t.replySettings]}</small>}
    </>
  )
}

export function Finisher({ t, receipts = [] }) {
  if (!t.finisher) return null
  const root = receipts.find((r) => r.accountId === t.accountId && r.index === 0)
  const done = receipts.some((r) => r.accountId === t.accountId && r.index === t.posts.length)
  return (
    <div className="finisherCard">
      <small>
        Post {t.posts.length + 1} · Thread finisher{done ? ' · Already sent' : ''}
      </small>
      <div className="copy">{t.finisher.trim()}</div>
      {root?.url ? (
        <a href={root.url} rel="noreferrer" target="_blank">
          {root.url}
        </a>
      ) : (
        <small>+ Link to the first post</small>
      )}
    </div>
  )
}
