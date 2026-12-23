import React, { useState, useEffect } from 'react'
import { api, fmt, acct } from './kit'

function Snapshot({ data, state }) {
  return (
    <div className="revisionBody">
      <strong>{data.title || 'Untitled draft'}</strong>
      {data.tags.length > 0 && <small>{data.tags.join(' · ')}</small>}
      {data.targets.map((t) => (
        <div key={t.accountId}>
          <small>
            {acct(state, t.accountId)?.handle || 'Account ' + t.accountId}{' '}
            {t.replyTo && ' · Reply to ' + t.replyTo}
            {t.quoteId && ' · Quote ' + t.quoteId} {t.replySettings && ' · ' + t.replySettings}
          </small>
          {t.article && <strong>{t.article.title}</strong>}
          {t.repostUrn && <p>{t.repostUrn}</p>}
          {t.posts.map((p, i) => (
            <div key={i}>
              <p>{p.text}</p>
              {p.mediaIds.map((mid) => (
                <small key={mid}>
                  Attachment {mid} · {state.media.find((m) => m.id === mid)?.alt || 'No description'}
                </small>
              ))}
            </div>
          ))}
          {t.mentions?.map((m) => (
            <small key={m.name}>
              @{m.name} · {m.organizationId}
            </small>
          ))}
          {t.poll && (
            <p>
              {t.poll.question} · {t.poll.options.join(' / ')} · {t.poll.durationMinutes} min
            </p>
          )}
          {t.finisher && <p>Finisher · {t.finisher}</p>}
          {t.madeWithAi && <small>Made with AI</small>}
          {t.paidPartnership && <small>Paid partnership</small>}
        </div>
      ))}
    </div>
  )
}

export function DraftReview({ state, d, kind, reload, close, notify }) {
  const path = '/api/review?id=' + d.id
  const [data, setData] = useState(),
    [text, write] = useState(''),
    [parent, reply] = useState(),
    [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [selected, show] = useState()
  useEffect(() => {
    let live = true
    api(path)
      .then((result) => {
        if (live) setData(result)
      })
      .catch((e) => {
        if (live) fail(e.message)
      })
    return () => {
      live = false
    }
  }, [path])
  const editable = d.status === 'draft' && d.version === data?.version
  async function run(fn) {
    wait(true)
    fail('')
    try {
      await fn()
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  async function post(change) {
    const result = await api(path, { version: d.version, ...change })
    if (change.restore) {
      close()
      notify('Revision restored as a draft')
    } else {
      setData(result)
      if (change.text) write('')
      if (change.text || parent === change.comment_id) reply(undefined)
    }
    await reload()
  }
  function comment(c) {
    return (
      <div className="commentLine" key={c.id}>
        <small>
          {c.from_agent ? 'Agent · ' : ''}
          {c.actor} · {fmt(c.at, state.zone)} · v{c.version}
        </small>
        <p>{c.text}</p>
      </div>
    )
  }
  return (
    <section className="draftReview">
      {error && (
        <p className="red" role="alert">
          {error}
        </p>
      )}
      {!data && !error && <p>Loading…</p>}
      {data && data.version !== d.version && (
        <p>Draft changed. Close and reload to see the current version.</p>
      )}
      {data &&
        (kind === 'comments' ? (
          <>
            {d.agentId && (
              <p className="note">
                The agent that created this draft can read and reply while it has access. Comments never
                publish.
              </p>
            )}
            {!data.comments.length && <p>No comments yet.</p>}
            {data.comments
              .filter((c) => !c.parent_id)
              .map((root) => (
                <article key={root.id} className="conversation">
                  {comment(root)}
                  {data.comments.filter((c) => c.parent_id === root.id).map(comment)}
                  {root.resolved && <small>Resolved</small>}
                  {editable && (
                    <div>
                      {!root.resolved && (
                        <button disabled={busy} onClick={() => reply(root.id)}>
                          Reply
                        </button>
                      )}
                      <button
                        className="blue"
                        disabled={busy}
                        onClick={() => run(() => post({ comment_id: root.id, resolved: !root.resolved }))}
                      >
                        {root.resolved ? 'Reopen' : 'Resolve'}
                      </button>
                    </div>
                  )}
                </article>
              ))}
            {editable && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  run(() => post({ text, parent_id: parent }))
                }}
              >
                <label>
                  {parent
                    ? 'Reply to ' + data.comments.find((c) => c.id === parent)?.actor
                    : 'New comment'}
                  <textarea
                    required
                    maxLength={2000}
                    value={text}
                    onChange={(e) => write(e.target.value)}
                    rows={3}
                    disabled={busy}
                  />
                </label>
                {parent && (
                  <button type="button" disabled={busy} onClick={() => reply(undefined)}>
                    Cancel reply
                  </button>
                )}
                <button className="btn primary" disabled={busy || !text.trim()}>
                  {parent ? 'Add reply' : 'Add comment'}
                </button>
              </form>
            )}
          </>
        ) : (
          <>
            <strong>Saved revisions</strong>
            <small>
              Last 20 content edits. Restoring keeps your current planned time and requires a new review.
            </small>
            {!data.revisions.length && <p>No earlier versions saved.</p>}
            {data.revisions.map((r) => (
              <React.Fragment key={r.version}>
                <button
                  className="accountrow"
                  disabled={busy}
                  aria-expanded={selected?.version === r.version}
                  onClick={() =>
                    run(async () =>
                      show(
                        selected?.version === r.version
                          ? null
                          : { version: r.version, data: await api(path + '&revision=' + r.version) },
                      ),
                    )
                  }
                >
                  Version {r.version} · {r.actor}
                  <small>{fmt(r.at, state.zone)}</small>
                </button>
                {selected?.version === r.version && (
                  <>
                    <Snapshot data={selected.data} state={state} />
                    <details>
                      <summary>Compare with current draft</summary>
                      <Snapshot data={d} state={state} />
                    </details>
                    {editable && (
                      <button
                        className="btn primary"
                        disabled={busy}
                        onClick={() => run(() => post({ restore: r.version }))}
                      >
                        Restore version {r.version} as draft
                      </button>
                    )}
                  </>
                )}
              </React.Fragment>
            ))}
            <strong>Activity</strong>
          </>
        ))}
    </section>
  )
}
