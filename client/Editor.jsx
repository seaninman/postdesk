import { LinkedInTools } from './LinkedInTools'
import { Finisher, FormatPreview, hasFormats } from './FormatPreview'
import { PostFormats } from './PostFormats'
import React, { useState } from 'react'
import {
  ImagePlus,
  Video,
  Eye,
  EyeOff,
  Check,
  CloudCheck,
  Bot,
  CalendarClock,
  Copy,
  Plus,
  MoreHorizontal,
  MessageSquareReply,
  MessageCircle,
  Smartphone,
  Monitor,
  Tag,
  Archive,
  Trash2,
  ArrowUp,
  ArrowDown,
  Clock3,
  Lock,
  ExternalLink,
  X,
  ArrowRight,
  UserRound,
} from 'lucide-react'
import parseTweet from 'twitter-text/dist/esm/parseTweet'
import {
  canReply,
  acct,
  Avatar,
  Mark,
  AutoText,
  icon,
  hasVideo,
  PostMedia,
  Preview,
  Reference,
  fmt,
} from './kit'

export function Editor({
  state,
  d,
  update,
  open,
  change,
  saving,
  button,
  duplicate,
  tabIndex,
  setIndex,
  preview,
  setPreview,
  mobile,
  setMobile,
}) {
  const [menu, setMenu] = useState(false)
  const t = d.targets[tabIndex] || d.targets[0],
    a = acct(state, t.accountId),
    x = a.platform === 'x',
    draft = d.status === 'draft'
  const browser = state.live && x && d.targets.length === 1
  const browserOnly = browser && a.method === 'browser'
  const linkedLaunch = state.launches?.find((l) => l.root === d.id || l.child === d.id)
  const manualQuote = browser && t.quoteId && (browserOnly || !state.quotes)
  const canAddPost = x && !t.article && t.posts.length < (t.finisher ? 24 : 25)
  const pollAboveMedia = t.poll && t.posts[1]?.mediaIds.length > 0
  const manualReply = browser && t.replyTo && (browserOnly || !canReply(state, t))
  const apiProfile =
    browserOnly &&
    state.accounts.find(
      (row) =>
        row.platform === 'x' &&
        row.method === 'api' &&
        row.handle.toLowerCase() === a.handle.toLowerCase(),
    )
  const modTarget = (changes) =>
    update({ targets: d.targets.map((item) => (item === t ? { ...item, ...changes } : item)) })
  const modPost = (index, changes) =>
    modTarget({ posts: t.posts.map((p, i) => (i === index ? { ...p, ...changes } : p)) })
  const move = (n, offset) => {
    const posts = t.posts.slice()
    ;[posts[n], posts[n + offset]] = [posts[n + offset], posts[n]]
    modTarget({ posts })
  }
  const add = (i) => {
    const posts = t.posts.slice()
    posts.splice(i + 1, 0, { text: '', mediaIds: [] })
    modTarget({ posts })
    requestAnimationFrame(() => document.querySelectorAll('textarea')[i + 1]?.focus())
  }
  return (
    <>
      <section className="column">
        <div className="toolbar">
          {button}
          <span className={'saved ' + (saving === 'Save failed' ? 'red' : '')}>
            {draft ? (
              <>
                <CloudCheck size={16} />
                {saving}
              </>
            ) : (
              <>
                <Lock size={14} />
                {d.status === 'manual'
                  ? 'Pending'
                  : d.status === 'opened'
                    ? 'Unverified'
                    : d.status === 'posted' && !state.live
                      ? 'Simulated'
                      : d.status}
              </>
            )}
          </span>
          <div className="grow" />
          {draft && (
            <>
              {!browserOnly &&
                !manualQuote &&
                !d.targets.some(
                  (target) =>
                    state.live &&
                    ((target.replyTo && !canReply(state, target)) || (target.quoteId && !state.quotes)),
                ) && (
                  <button className="btn secondary" onClick={() => open('schedule')}>
                    <CalendarClock size={16} />
                    Schedule
                  </button>
                )}
              <button
                className="btn primary"
                onClick={() => open(browserOnly || manualReply || manualQuote ? 'handoff' : 'review')}
              >
                {manualQuote ? (
                  'Quote on X'
                ) : manualReply ? (
                  <>
                    Reply on X <MessageSquareReply size={15} />
                  </>
                ) : (
                  <>
                    <span>
                      Review<span className="reviewText"> &amp; publish</span>
                    </span>
                    <ArrowRight size={15} />
                  </>
                )}
              </button>
            </>
          )}
          {d.status === 'manual' && (
            <button className="btn primary" onClick={() => open('handoff')}>
              Confirm X post
            </button>
          )}
          {d.status === 'opened' && (
            <button className="btn secondary" onClick={() => change('resume')}>
              Move back to drafts
            </button>
          )}
          {d.status === 'scheduled' && !linkedLaunch && (
            <button className="btn secondary" onClick={() => change('cancel')}>
              Cancel schedule
            </button>
          )}
          {['archived', 'trashed'].includes(d.status) && (
            <button className="btn secondary" onClick={() => change('restore')}>
              Restore draft
            </button>
          )}
          {d.status === 'failed' && !linkedLaunch && (
            <>
              {!d.receipts.length && (
                <button className="btn secondary" onClick={() => change('edit')}>
                  Edit
                </button>
              )}
              <button className="btn primary" onClick={() => open('review')}>
                Review retry
              </button>
            </>
          )}
          {icon(preview ? Eye : EyeOff, 'Toggle preview', () => setPreview(!preview), {
            className: 'icon previewtoggle ' + (preview ? 'blue' : ''),
          })}
          <div className="relative">
            {icon(MoreHorizontal, 'Draft actions', () => setMenu(!menu))}
            {menu && (
              <>
                <div className="veil" onClick={() => setMenu(false)} />
                <div className="pop" onClick={() => setMenu(false)}>
                  {draft && browser && !browserOnly && !manualReply && !manualQuote && !hasFormats(t) && (
                    <button onClick={() => open('handoff')}>
                      <ExternalLink size={15} /> {t.replyTo ? 'Reply on X' : 'Finish in browser'}
                    </button>
                  )}
                  {d.status !== 'trashed' && (
                    <button onClick={duplicate}>
                      <Copy size={15} />
                      Duplicate draft
                    </button>
                  )}
                  <button onClick={() => open('history')}>
                    <Clock3 size={15} />
                    Activity
                  </button>
                  {draft && (
                    <button onClick={() => change('archive')}>
                      <Archive size={15} />
                      Archive draft
                    </button>
                  )}
                  {(draft || d.status === 'archived') && (
                    <button className="red" onClick={() => open('trash')}>
                      <Trash2 size={15} /> Move to Trash
                    </button>
                  )}
                  {d.status === 'trashed' && (
                    <button className="red" onClick={() => open('purge')}>
                      <Trash2 size={15} /> Delete permanently
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
        <div className="paper">
          <div className={t.replyTo ? 'manuscript replySheet' : 'manuscript'}>
            {d.status === 'trashed' && (
              <div className="note warn trashNotice">
                <span>Deletes {fmt(d.purgeAt, state.zone, 'MMM d, yyyy · h:mm a ZZZZ')}</span>
                <button className="red" onClick={() => open('purge')}>
                  Delete permanently
                </button>
              </div>
            )}
            <input
              aria-label="Draft title"
              className="titleInput"
              placeholder="Untitled draft"
              value={d.title}
              maxLength={160}
              readOnly={!draft}
              onChange={(e) => update({ title: e.target.value })}
            />
            <div className="detail">
              <span className="author">
                {d.author === 'You' ? <UserRound size={14} /> : <Bot size={16} />}
                {d.author}
              </span>
              <span className="sep">·</span>
              <button onClick={() => open('history')}>{fmt(d.updatedAt, state.zone)}</button>
              {d.tags.map((tag) => (
                <button className="tag" key={tag} onClick={() => draft && open('tags')}>
                  {tag}
                </button>
              ))}
              {draft && icon(Tag, 'Edit tags', () => open('tags'))}
              {d.status !== 'trashed' && (
                <button
                  className={state.conversations?.[d.id] ? 'blue' : ''}
                  onClick={() => open('comments')}
                >
                  <MessageCircle size={14} />
                  Comments {state.conversations?.[d.id] || ''}{' '}
                  {state.suggested?.includes(d.id) && <strong>Revision ready</strong>}
                </button>
              )}
            </div>
            {d.status === 'manual' && (
              <div className="note">
                Awaiting confirmation. Paste the X post link or return to editing.
              </div>
            )}
            {d.planAt && draft && (
              <div className="note">Suggested for {fmt(d.planAt, state.zone)} · Awaiting approval</div>
            )}
            {linkedLaunch && (
              <div className="note">
                {linkedLaunch.root === d.id
                  ? 'Launch original'
                  : (linkedLaunch.kind === 'post' ? 'Post' : 'Quote') +
                    ' · ' +
                    linkedLaunch.delay +
                    ' min after original delivery'}{' '}
                · Manage in Plan → Launch.
              </div>
            )}
            {d.status === 'scheduled' && (
              <div className="note">
                <CalendarClock size={16} /> Scheduled for {fmt(d.scheduledAt, state.zone)} · {state.zone}
              </div>
            )}
            {d.status === 'opened' && (
              <div className="note">
                Opened on X · {fmt(d.updatedAt, state.zone)}. Postdesk can’t verify whether you sent this
                reply. Check X before posting it again.
              </div>
            )}
            {d.status === 'posted' && (
              <div className="note">
                <Check size={15} />
                {d.receipts.some((r) => r.method === 'browser')
                  ? 'Confirmed by you'
                  : state.live
                    ? 'Published'
                    : 'Simulated locally'}{' '}
                on {fmt(d.postedAt, state.zone)}
              </div>
            )}
            {d.error && <div className="note warn">{d.error}</div>}
            {d.receipts
              .filter((r) => r.url)
              .map((r) => (
                <a key={r.id} className="reference" target="_blank" rel="noreferrer" href={r.url}>
                  {acct(state, r.accountId).handle} · Post {r.index + 1} <ExternalLink size={13} />
                </a>
              ))}
            <div className="targets">
              {d.targets.map((item, i) => {
                const account = acct(state, item.accountId)
                return (
                  <button
                    className={item === t ? 'target on' : 'target'}
                    key={item.accountId}
                    onClick={() => setIndex(i)}
                  >
                    <Mark platform={account.platform} size={16} />
                    <span className="clip">
                      {account.handle}
                      {state.live && account.platform === 'x'
                        ? account.method === 'browser'
                          ? ' · Browser'
                          : ' · API'
                        : ''}
                    </span>
                  </button>
                )
              })}
              {draft &&
                icon(Plus, 'Choose destinations', () => open('destinations'), {
                  className: 'icon choose',
                })}
            </div>
            {draft && browserOnly && (
              <button
                className="apiSwitch"
                onClick={() => (apiProfile ? open('destinations') : open('connect', { browserId: a.id }))}
              >
                {apiProfile
                  ? 'Switch this draft to the API profile'
                  : 'Connect ' + a.handle + ' to the X API'}
                <ArrowRight size={14} />
              </button>
            )}
            {t.replyTo && (
              <Reference
                t={t}
                draftId={d.id}
                state={state}
                edit={draft ? () => open('reference') : undefined}
                check={
                  draft && state.replyChecks && a.method === 'api' ? () => open('checkReply') : undefined
                }
              />
            )}
            {a.method !== 'browser' && !t.replyTo && (!manualQuote || hasFormats(t)) && (
              <PostFormats
                key={d.id + ':' + t.accountId}
                t={t}
                state={state}
                x={x}
                draft={draft}
                modify={modTarget}
              />
            )}
            {t.posts.map((p, i) => {
              const count = x && !t.article ? parseTweet(p.text).weightedLength : p.text.length,
                max = t.article ? 100000 : x ? 280 : 3000
              return (
                <article key={i} className={i !== t.posts.length - 1 ? 'chained' : ''}>
                  <div className="spine">
                    <Avatar a={a} size={40} />
                  </div>
                  <div className="postbody">
                    <div className="identity">
                      <strong>{a.name}</strong>
                      {x && <span>{a.handle}</span>}
                      <div className="grow" />
                      {t.posts.length > 1 && (
                        <span className="index">
                          {i + 1} / {t.posts.length}
                        </span>
                      )}
                    </div>
                    {i === 0 && !t.replyTo && <Reference t={t} />}
                    <AutoText
                      text={p.text}
                      index={i}
                      change={(text) => modPost(i, { text })}
                      disabled={!draft}
                    />
                    {i === 0 && <FormatPreview t={t} />}
                    <PostMedia
                      state={state}
                      post={p}
                      remove={
                        draft
                          ? (id) => modPost(i, { mediaIds: p.mediaIds.filter((n) => n !== id) })
                          : null
                      }
                    />
                    {draft && x && !t.article && p.mediaIds.length > 0 && canAddPost && (
                      <small>
                        For photos and video together,{' '}
                        <button className="blue" onClick={() => add(i)}>
                          add a separate thread post
                        </button>
                        .
                      </small>
                    )}
                    {draft && (
                      <div className="tools">
                        {!x && <LinkedInTools {...{ t, open, state }} />}
                        {state.mediaEnabled !== false &&
                          !t.repostUrn &&
                          !(i === 0 && t.poll) &&
                          !p.mediaIds.some(
                            (id) => state.media.find((m) => m.id === id)?.mime === 'application/pdf',
                          ) &&
                          p.mediaIds.length < (t.article ? 1 : 20) &&
                          !hasVideo(state, p) &&
                          icon(ImagePlus, 'Add image', () => open('media', i))}
                        {state.mediaEnabled !== false &&
                          !t.repostUrn &&
                          !t.article &&
                          !(i === 0 && t.poll) &&
                          !p.mediaIds.length &&
                          icon(Video, 'Add video', () => open('video', i))}
                        {x &&
                          i === 0 &&
                          !t.article &&
                          icon(MessageSquareReply, 'Reply, quote or add disclosures', () =>
                            open('reference'),
                          )}
                        {canAddPost && icon(Plus, 'Add post below', () => add(i))}
                        {x &&
                          i > 0 &&
                          !(i === 1 && pollAboveMedia) &&
                          icon(ArrowUp, 'Move post up', () => move(i, -1))}
                        {x &&
                          !(i === 0 && pollAboveMedia) &&
                          i < t.posts.length - 1 &&
                          icon(ArrowDown, 'Move post down', () => move(i, 1))}
                        {x &&
                          t.posts.length > 1 &&
                          !(i === 0 && pollAboveMedia) &&
                          icon(Trash2, 'Remove post', () => open('remove', i))}
                        <div className="grow" />
                        <span className={count > max ? 'red count' : 'count'}>
                          {count} / {max}
                        </span>
                        <span
                          className={'meter ' + (count > max ? 'over' : '')}
                          style={{ '--p': Math.min(100, (count / max) * 100) + '%' }}
                        />
                      </div>
                    )}
                    {i === 0 && (t.paidPartnership || t.madeWithAi) && (
                      <small>
                        {[t.madeWithAi && 'Made with AI', t.paidPartnership && 'Paid partnership']
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    )}
                  </div>
                </article>
              )
            })}
            <Finisher t={t} receipts={d.receipts} />
            {draft && canAddPost && (
              <button className="thread" onClick={() => add(t.posts.length - 1)}>
                <Plus size={17} />
                Add to thread
              </button>
            )}
          </div>
        </div>
      </section>
      {preview && (
        <aside className="preview">
          <div className="previewbar">
            <strong>Preview</strong>
            <div className="grow" />
            <div className="tabs">
              {icon(Smartphone, 'Mobile preview', () => setMobile(true), {
                className: mobile ? 'selected' : '',
              })}
              {icon(Monitor, 'Desktop preview', () => setMobile(false), {
                className: mobile ? '' : 'selected',
              })}
            </div>
            {icon(X, 'Close preview', () => setPreview(false))}
          </div>
          <div className="mock">
            <Preview state={state} t={t} mobile={mobile} draftId={d.id} />
          </div>
          <div className="previewnote">
            {browserOnly || manualReply || manualQuote || d.status === 'manual'
              ? 'Finish posting in X'
              : state.live
                ? state.paused
                  ? 'API delivery paused'
                  : 'Preview only'
                : 'Demo mode · Nothing posts publicly'}
          </div>
        </aside>
      )}
    </>
  )
}
