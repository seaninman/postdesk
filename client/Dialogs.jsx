import React, { useState, useEffect } from 'react'
import { DateTime } from 'luxon'
import { Plus, Check, Clock3, ChevronRight, Bot, Layers } from 'lucide-react'
import { api, acct, Avatar, Mark, fmt, Modal, PostImages, Reference, empty } from './kit'
import { DeliveryChoice } from './Handoff'
const titles = {
  scope: 'Switch account',
  accounts: 'Accounts',
  connect: 'Add account',
  agents: 'Agents',
  grant: 'New agent',
  revoke: 'Revoke access?',
  destinations: 'Choose destinations',
  media: 'Add image',
  review: 'Review post',
  schedule: 'Schedule post',
  tags: 'Edit tags',
  remove: 'Remove post?',
  reference: 'Post options',
  slots: 'Posting times',
  settings: 'Workspace settings',
  history: 'Draft activity',
  file: 'Agent key saved',
  choose: 'New draft',
}
function imageData(file) {
  if (!file || file.size > 5000000) throw new Error('Select a JPEG or PNG up to 5 MB.')
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('Could not read file'))
    reader.readAsDataURL(file)
  })
}
export function Dialogs({
  modal,
  state,
  d,
  tabIndex,
  open,
  close,
  change,
  update,
  scope,
  accountId,
  reload,
  newDraft,
  notify,
  selectDest,
  refetch,
}) {
  const { kind, value } = modal
  const t = d?.targets[tabIndex] || d?.targets[0]
  const a = acct(state, accountId) || state.accounts[0]
  const [ids, setIds] = useState(kind === 'destinations' ? d.targets.map((t) => t.accountId) : [])
  const [platform, network] = useState(value?.platform || 'x')
  const [xMethod, setXMethod] = useState('browser')
  const method = platform === 'x' ? xMethod : 'api'
  const usesApi = state.live && method === 'api'
  const mixed = ids.length > 1 && ids.some((id) => acct(state, id)?.method === 'browser')
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
  const [file, upload] = useState(null),
    [pic, setPic] = useState(null)
  const [type, setType] = useState(t?.replyTo ? 'replyTo' : t?.quoteId ? 'quoteId' : 'original')
  const [slotId, which] = useState(a?.id)
  const [when, setWhen] = useState(() => {
    const now = DateTime.now().setZone(state.zone),
      suggest = d?.planAt ? DateTime.fromISO(d.planAt, { zone: state.zone }) : null
    return (suggest && suggest > now ? suggest : now.plus({ hours: 1 }).startOf('hour')).toFormat(
      "yyyy-MM-dd'T'HH:mm",
    )
  })
  const [next, setNext] = useState(null)
  const [confirm, setConfirm] = useState(kind === 'review')
  const schedule = kind === 'schedule'
  const time = DateTime.fromISO(when, { zone: state.zone })
  const modify = (patch) => update({ targets: d.targets.map((v) => (v === t ? { ...t, ...patch } : v)) })
  const accounts = state.accounts
  useEffect(() => {
    if (schedule)
      api('/api/slot?ids=' + d.targets.map((t) => t.accountId).join(','))
        .then((r) => setNext(r.at))
        .catch((e) => fail(e.message))
  }, [])
  const run = async (fn) => {
    if (busy) return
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
  const action = (text, fn, disabled = false) => (
    <button
      type="button"
      className="btn primary full"
      disabled={disabled || busy}
      onClick={() => run(fn)}
    >
      {busy ? 'Working…' : text}
    </button>
  )
  const accountRow = (a, click, checked = false, showCheck = false) => (
    <button type="button" key={a.id} className={'accountrow ' + (checked ? 'blue' : '')} onClick={click}>
      <Avatar a={a} size={35} badge />
      <div className="grow">
        <strong>{a.name}</strong>
        <small>
          {a.platform === 'x' ? a.handle : 'LinkedIn'}
          {state.live ? (a.method === 'browser' ? ' · Browser' : ' · API') : ''} · ID {a.id}
        </small>
      </div>
      {checked ? (
        <Check size={17} />
      ) : showCheck ? (
        <span className="unchecked" />
      ) : (
        <ChevronRight size={17} />
      )}
    </button>
  )
  const restricted = d?.targets.some(
    (t) => state.live && ((t.quoteId && !state.quotes) || (t.replyTo && !state.replies)),
  )
  return (
    <Modal
      title={schedule && confirm ? 'Review schedule' : titles[kind]}
      close={() => !busy && close()}
      wide={confirm}
    >
      {['accounts', 'scope', 'choose'].includes(kind) && (
        <>
          {kind === 'scope' && (
            <button className="accountrow" onClick={() => scope(null)}>
              <Layers size={19} />
              All accounts
              <div className="grow" />
              {!accountId && <Check size={16} />}
            </button>
          )}
          {kind === 'accounts' && (
            <p>
              {state.live
                ? 'Browser profiles open X with your current login. API profiles use a separate provider authorization.'
                : 'These are local sample profiles. Add another to try out separate product accounts.'}
            </p>
          )}
          {kind === 'choose' && <p>Choose a profile for this draft. API profiles can also cross-post.</p>}
          {accounts.map((a) =>
            accountRow(
              a,
              () => (kind === 'choose' ? newDraft(value, a.id) : scope(a.id)),
              accountId === a.id,
            ),
          )}
          <button className="btn secondary full" onClick={() => open('connect')}>
            <Plus size={16} />
            Add account
          </button>
          {kind === 'accounts' && state.live && (
            <small>
              Use Add account to renew an existing profile. Remove provider access in the provider’s app
              settings.
            </small>
          )}
        </>
      )}
      {kind === 'connect' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const body = Object.fromEntries(new FormData(e.currentTarget))
            run(async () => {
              const result = await api('/api/connect', { ...body, platform, method })
              if (result.link) {
                location.assign(result.link)
                return
              }
              await reload()
              open('accounts')
              notify(state.live ? 'X profile added' : 'Demo account added')
            })
          }}
        >
          <div className="tabs big">
            {['x', 'linkedin'].map((p) => (
              <button
                type="button"
                key={p}
                className={platform === p ? 'selected' : ''}
                onClick={() => network(p)}
              >
                <Mark platform={p} />
                {p === 'x' ? 'X' : 'LinkedIn'}
              </button>
            ))}
          </div>
          {state.live && platform === 'x' && <DeliveryChoice method={xMethod} select={setXMethod} />}
          {usesApi ? (
            <>
              <p>
                {state.providers[platform].configured
                  ? 'Verify the account shown on the consent screen before authorizing.'
                  : 'Configure the provider credentials and restart Postdesk first.'}
              </p>
              <code>{state.providers[platform].callback}</code>
            </>
          ) : (
            <>
              {!state.live && <p>Demo mode only. This profile can’t post publicly.</p>}
              <label>
                Display name
                <input name="name" placeholder="Your product" required maxLength={60} />
              </label>
              {platform === 'x' && (
                <label>
                  X handle
                  <input name="handle" placeholder="@product" required maxLength={16} />
                </label>
              )}
            </>
          )}
          <button
            className="btn primary full"
            disabled={busy || (usesApi && !state.providers[platform].configured)}
          >
            {usesApi ? 'Continue to provider' : state.live ? 'Add X account' : 'Add demo profile'}
          </button>
        </form>
      )}
      {kind === 'agents' && (
        <>
          <p>
            Give each writer its own key and choose which accounts it can draft for. Scheduling and
            publishing require your approval.
          </p>
          {state.agents.map((agent) => (
            <div className="accountrow" key={agent.id}>
              <Bot size={20} />
              <div className="grow">
                <strong>{agent.name}</strong>
                <small>{agent.accountIds.map((id) => acct(state, id).handle).join(', ')}</small>
              </div>
              <button className="red" onClick={() => open('revoke', agent)}>
                Revoke
              </button>
            </div>
          ))}
          <button className="btn primary full" onClick={() => open('grant')} disabled={!accounts.length}>
            <Plus size={16} />
            New agent
          </button>
          <h3>REST endpoint</h3>
          <code>{location.origin}/v2/social-sets</code>
          <h3>MCP bridge</h3>
          <p>
            Use the bundled stdio bridge with the agent’s key file. The setup guide includes a client
            configuration and sample requests.
          </p>
          {!state.live && <div className="note">Demo keys work only in this local simulation.</div>}
        </>
      )}
      {kind === 'grant' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const name = new FormData(e.currentTarget).get('name')
            run(async () => {
              const result = await api('/api/grant', { name, accountIds: ids })
              await reload()
              open('file', result.file)
            })
          }}
        >
          <label>
            Agent name
            <input required maxLength={60} name="name" placeholder="Product writer" />
          </label>
          <p>
            Select the accounts this agent can draft for. The key grants access only to its own drafts.
          </p>
          {accounts.map((a) =>
            accountRow(
              a,
              () => setIds(ids.includes(a.id) ? ids.filter((id) => id !== a.id) : [...ids, a.id]),
              ids.includes(a.id),
              true,
            ),
          )}
          <button className="btn primary full" disabled={!ids.length || busy}>
            Create draft-only key
          </button>
        </form>
      )}
      {kind === 'file' && (
        <>
          <p>
            The key was saved on the server. Give only this file to the intended agent. Its path is shown
            once.
          </p>
          <code>{value}</code>
          <p>
            Set POSTDESK_TOKEN_FILE to the path visible to the agent. Keep the file out of your
            repository.
          </p>
          {action('Done', close)}
        </>
      )}
      {kind === 'revoke' && (
        <>
          <p>
            Stop new requests from {value.name}. Existing drafts and approved schedules will remain.
            Reconnecting requires a new key.
          </p>
          {action('Revoke access', async () => {
            await api('/api/revoke', { id: value.id })
            await reload()
            open('agents')
          })}
        </>
      )}
      {kind === 'destinations' && (
        <>
          <p>Choose a single X profile. Cross-posting to LinkedIn requires an API-connected X profile.</p>
          {accounts.map((a) =>
            accountRow(
              a,
              () =>
                setIds(
                  ids.includes(a.id)
                    ? ids.filter((id) => id !== a.id)
                    : [...ids.filter((id) => acct(state, id).platform !== a.platform), a.id],
                ),
              ids.includes(a.id),
              true,
            ),
          )}
          {mixed && (
            <div className="note warn">
              Use separate drafts for a browser profile and LinkedIn, or select an API-connected X
              profile.
            </div>
          )}
          {d.targets.some(
            (t) => !ids.some((id) => acct(state, id).platform === acct(state, t.accountId).platform),
          ) && <div className="note warn">Removing a network discards that version from this draft.</div>}
          {action(
            'Apply destinations',
            () => {
              const targets = ids
                .sort((l, r) => acct(state, r).platform.localeCompare(acct(state, l).platform))
                .map((id) => {
                  const old = d.targets.find(
                    (t) => acct(state, t.accountId).platform === acct(state, id).platform,
                  )
                  return old ? { ...old, accountId: id } : empty(id, d.targets[0].posts[0].text)
                })
              selectDest(targets)
              close()
            },
            !ids.length || mixed,
          )}
          <button className="btn full" onClick={() => open('connect')}>
            Add account
          </button>
        </>
      )}
      {kind === 'media' && (
        <>
          <label>
            JPEG or PNG up to 5 MB
            <input
              type="file"
              accept="image/png,image/jpeg"
              onChange={(e) => {
                const f = e.target.files[0]
                upload(null)
                setPic(null)
                run(async () => {
                  const src = await imageData(f)
                  setPic(src)
                  upload(f)
                })
              }}
            />
          </label>
          {pic && <img className="upload" src={pic} alt="Selected file" />}
          <label>
            Image description
            <textarea
              id="alternative"
              rows={3}
              maxLength={1000}
              placeholder="Describe the image for screen readers"
            />
          </label>
          {action(
            'Attach image',
            async () => {
              const result = await api('/api/media', {
                mime: file.type,
                base64: pic.split(',')[1],
                alt: document.querySelector('#alternative').value,
              })
              modify({
                posts: t.posts.map((p, i) =>
                  i === value ? { ...p, mediaIds: [...p.mediaIds, result.id] } : p,
                ),
              })
              refetch(result)
              close()
            },
            !file,
          )}
        </>
      )}
      {kind === 'reference' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const fields = new FormData(e.currentTarget)
            const patch = {
              replyTo: undefined,
              quoteId: undefined,
              madeWithAi: fields.has('ai'),
              paidPartnership: fields.has('paid'),
            }
            if (type !== 'original') {
              const match = String(fields.get('url'))
                .trim()
                .match(
                  /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/(?:\w+|i\/web)\/status\/([1-9]\d{0,19})\/?(?:\?[^#]*)?$/i,
                )
              if (!match) return fail('Enter the full X post URL.')
              patch[type] = match[1]
            }
            modify(patch)
            close()
          }}
        >
          <label>
            X post type
            <select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="original">Original post</option>
              <option value="replyTo">Reply</option>
              <option value="quoteId">Quote</option>
            </select>
          </label>
          {type !== 'original' && (
            <label>
              Original post URL
              <input
                type="url"
                name="url"
                required
                defaultValue={
                  t.replyTo || t.quoteId ? 'https://x.com/i/status/' + (t.replyTo || t.quoteId) : ''
                }
                placeholder="https://x.com/name/status/…"
              />
            </label>
          )}
          {type === 'quoteId' && <small>Live quote posts require X Enterprise access.</small>}
          {type === 'replyTo' && (
            <small>
              X restricts replies. Automated AI reply bots need prior written approval from X.
            </small>
          )}
          <label className="check">
            <input type="checkbox" name="ai" defaultChecked={t.madeWithAi} />
            Made with AI
          </label>
          <label className="check">
            <input type="checkbox" name="paid" defaultChecked={t.paidPartnership} />
            Paid partnership
          </label>
          <button className="btn primary full">Save options</button>
        </form>
      )}
      {kind === 'tags' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const tags = [
              ...new Set(
                new FormData(e.currentTarget)
                  .get('tags')
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean),
              ),
            ]
            if (tags.length > 10 || tags.some((t) => t.length > 40))
              return fail('Use up to 10 tags of 40 characters each.')
            update({ tags })
            close()
          }}
        >
          <label>
            Separate tags with commas
            <input name="tags" autoFocus defaultValue={d.tags.join(', ')} />
          </label>
          <button className="btn primary full">Save tags</button>
        </form>
      )}
      {kind === 'remove' && (
        <>
          <p>Remove post {value + 1} and its attachments from this thread?</p>
          {action('Remove post', () => {
            modify({ posts: t.posts.filter((_, i) => i !== value) })
            close()
          })}
        </>
      )}
      {schedule && !confirm && (
        <>
          <label>
            Publish time · {state.zone}
            <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
          </label>
          {next && (
            <button
              className="accountrow"
              onClick={() => setWhen(fmt(next, state.zone, "yyyy-MM-dd'T'HH:mm"))}
            >
              <Clock3 size={16} />
              Next free slot
              <div className="grow" />
              {fmt(next, state.zone)}
              <ChevronRight size={16} />
            </button>
          )}
          {action('Review schedule', () => {
            if (
              !(time > DateTime.now()) ||
              time.toFormat("yyyy-MM-dd'T'HH:mm") !== when ||
              time.getPossibleOffsets().length !== 1
            )
              throw new Error('Choose an unambiguous future time.')
            setConfirm(true)
          })}
        </>
      )}
      {confirm && (
        <>
          <div className="note">
            {state.live ? 'Public via API · ' : 'Simulation only · '}
            {schedule ? time.toFormat('ccc, LLL d, yyyy · h:mm a ZZZZ') : 'Publish now'}
          </div>
          {d.targets.map((tg) => {
            const ac = acct(state, tg.accountId)
            return (
              <div key={ac.id} className="reviewblock">
                <div className="row">
                  <Avatar a={ac} size={32} badge />
                  <strong>{ac.handle}</strong> · {ac.platform === 'x' ? 'X' : 'LinkedIn'}
                </div>
                <Reference t={tg} />
                {tg.posts.map((p, i) => (
                  <div key={i} className="reviewpost">
                    <small>
                      Post {i + 1}
                      {d.receipts.some((r) => r.accountId === ac.id && r.index === i)
                        ? ' · Already sent, will skip'
                        : ''}
                    </small>
                    <div className="copy">{p.text}</div>
                    <PostImages post={p} state={state} />
                    {p.mediaIds.map((id) => (
                      <small key={id}>
                        Alt text · {state.media.find((m) => m.id === id)?.alt || 'None'}
                      </small>
                    ))}
                  </div>
                ))}
                {tg.madeWithAi && <small>Made with AI</small>}
                {tg.paidPartnership && <small>Paid partnership</small>}
              </div>
            )
          })}
          {state.paused && (
            <div className="note warn">
              Delivery is paused. The operator must enable publishing before approval.
            </div>
          )}
          {restricted && (
            <div className="note warn">
              This X action is disabled. Check reply permissions or Enterprise quote access.
            </div>
          )}
          {state.live && d.targets.some((t) => acct(state, t.accountId).platform === 'x') && (
            <p>X API charges may apply. Each post in the thread is a separate request.</p>
          )}
          {!state.live && <small>This will only change the demo workspace.</small>}
          {action(
            (state.live ? 'Approve & ' : 'Simulate ') +
              (schedule ? 'schedule' : d.status === 'failed' ? 'retry' : 'publish'),
            () => change('approve', schedule ? time.toUTC().toISO() : 'now'),
            restricted || state.paused,
          )}
          {schedule && (
            <button className="btn full" onClick={() => setConfirm(false)}>
              Change time
            </button>
          )}
        </>
      )}
      {kind === 'slots' && accounts.length > 0 && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const slots = new FormData(e.currentTarget)
              .get('times')
              .split(',')
              .map((v) => v.trim())
            run(async () => {
              await api('/api/slots', { id: slotId, slots })
              await reload()
              close()
              notify('Daily slots saved')
            })
          }}
        >
          <label>
            Account
            <select value={slotId} onChange={(e) => which(Number(e.target.value))}>
              {accounts.map((a) => (
                <option value={a.id} key={a.id}>
                  {a.handle}
                </option>
              ))}
            </select>
          </label>
          <label>
            Daily times · {state.zone}
            <input name="times" key={slotId} defaultValue={acct(state, slotId).slots.join(', ')} />
          </label>
          <p>
            Enter up to 12 times in 24-hour format, separated by commas. These suggestions leave scheduled
            posts in place.
          </p>
          <button className="btn primary full">Save times</button>
        </form>
      )}
      {kind === 'slots' && !accounts.length && <p>Connect an account first.</p>}
      {kind === 'settings' && (
        <>
          <div className="note">
            {state.live
              ? state.paused
                ? 'Browser posting available · API delivery paused'
                : 'Browser posting available · API delivery enabled'
              : 'Demo mode · No external publishing'}
          </div>
          <p>Workspace time zone · {state.zone}</p>
          {['accounts', 'agents', 'slots'].map((k) => (
            <button key={k} className="accountrow" onClick={() => open(k)}>
              {titles[k]}
              <div className="grow" />
              <ChevronRight size={16} />
            </button>
          ))}
          {state.live ? (
            action('Sign out', async () => {
              await api('/api/logout', {})
              location.reload()
            })
          ) : (
            <p>
              Run the regular workspace to add browser profiles. Only automated delivery needs API
              credentials.
            </p>
          )}
        </>
      )}
      {kind === 'history' && (
        <>
          {state.events
            .filter((e) => e.draft === d.id)
            .map((e) => (
              <div className="accountrow" key={e.id}>
                <div className="grow">
                  {e.actor} · {e.action}
                  <small>Version {e.version}</small>
                </div>
                <small>{fmt(e.at, state.zone)}</small>
              </div>
            ))}
        </>
      )}
      {error && (
        <div className="red note" role="alert">
          {error}
        </div>
      )}
    </Modal>
  )
}
