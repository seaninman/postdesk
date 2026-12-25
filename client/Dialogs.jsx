import { LinkedInDialog } from './LinkedInTools'
import { Finisher, FormatPreview, hasFormats } from './FormatPreview'
import React, { useState, useEffect, useRef } from 'react'
import { DateTime } from 'luxon'
import { localMinute } from '../server/calendar.mjs'
import { DraftReview } from './DraftReview'
import { SettingsNav, GeneralSettings, settingsSection } from './Settings'
import { WorkspaceBudget } from './Analytics'
import { AgentSetup, AgentGuide, guideTitle, WriterIcon } from './AgentSetup'
import { AgentPublishing } from './AgentPublishing'
import { Plus, Check, Clock3, ChevronRight, Layers, RefreshCw } from 'lucide-react'
import {
  canReply,
  api,
  acct,
  Avatar,
  Mark,
  fmt,
  label,
  Modal,
  hasVideo,
  PostMedia,
  Reference,
  empty,
} from './kit'
import { PostingTimes, useSuggestions, recommended } from './PostingTimes'
import { DeliveryChoice } from './Handoff'
// Consumer keys commonly have this shape. X may change formats, so allow
// an explicit override and never treat a length check as proof of validity.
const resemblesConsumerKey = (v) => /^[A-Za-z0-9]{25}$/.test(v || '')
const titles = {
  agentPublishing: 'Agent publishing',
  scope: 'Switch account',
  trash: 'Move draft to Trash?',
  purge: 'Delete draft permanently?',
  removeBrowser: 'Remove browser profile?',
  accounts: 'Accounts',
  connect: 'Add account',
  xapp: 'X API setup',
  linkedinApp: 'LinkedIn setup',
  delivery: 'API delivery',
  agents: 'Agents & integrations',
  budget: 'X analytics',
  grant: 'New agent',
  revoke: 'Revoke access?',
  destinations: 'Choose destinations',
  media: 'Add image',
  review: 'Review post',
  schedule: 'Schedule post',
  tags: 'Edit tags',
  remove: 'Remove post?',
  reference: 'Post options',
  checkReply: 'Check this reply on X?',
  slots: 'Posting times',
  settings: 'General',
  history: 'Draft activity',
  comments: 'Draft comments',
  file: 'Agent key saved',
  token: 'Save the agent key',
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
function MediaUsage({ state }) {
  if (!state.mediaLimits || state.mediaUsed == null) return null
  return (
    <>
      <br />
      Workspace storage · {(state.mediaUsed / 1_000_000).toFixed(1)} of{' '}
      {state.mediaLimits.storageBytes / 1_000_000} MB used
    </>
  )
}
function VideoDialog({ close, attach, videoBytes, state, linkedin }) {
  const minimum = linkedin ? 3 : 0.5
  const limitMB = videoBytes / 1_000_000
  const [selection, select] = useState(null)
  const [duration, setDuration] = useState(null)
  const [error, fail] = useState('')
  const [progress, report] = useState(null)
  const request = useRef(null)
  const busy = progress !== null
  const invalidDuration =
    duration !== null && (!Number.isFinite(duration) || duration < minimum || duration > 1200)
  useEffect(
    () => () => {
      if (selection) URL.revokeObjectURL(selection.url)
    },
    [selection],
  )
  useEffect(() => () => request.current?.abort(), [])

  function choose(file) {
    fail('')
    setDuration(null)
    select(null)
    if (!file) return
    if (linkedin && file.size < 75000) return fail('LinkedIn videos require at least 75 KB.')
    if (
      !file.size ||
      file.size > videoBytes ||
      (file.type !== 'video/mp4' && !/\.mp4$/i.test(file.name))
    ) {
      fail('Choose an MP4 video up to ' + limitMB + ' MB.')
      return
    }
    select({ file, url: URL.createObjectURL(file) })
  }
  function submit() {
    if (busy || !selection || invalidDuration) return
    fail('')
    report(0)
    // Send the file directly. Converting large videos to base64 would duplicate them in memory.
    const xhr = new XMLHttpRequest()
    request.current = xhr
    xhr.open('POST', '/api/media')
    xhr.setRequestHeader('x-postdesk', 'owner')
    xhr.setRequestHeader('Content-Type', 'video/mp4')
    xhr.responseType = 'json'
    xhr.timeout = 300000
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) report(Math.floor((event.loaded / event.total) * 100))
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response?.mime === 'video/mp4') {
        attach(xhr.response)
      } else {
        fail(xhr.response?.error || 'Upload failed. Check your MP4 settings and try again.')
        report(null)
      }
    }
    xhr.onerror = xhr.ontimeout = () => {
      fail('Upload interrupted. Check your connection and try again.')
      report(null)
    }
    xhr.send(selection.file)
  }
  return (
    <Modal title="Add video" close={close}>
      <label>
        MP4 video for {linkedin ? 'LinkedIn' : 'X'}
        <input
          type="file"
          accept="video/mp4,.mp4"
          disabled={busy}
          onChange={(e) => choose(e.target.files[0])}
        />
      </label>
      <small className="videolimits">
        Up to {limitMB} MB · {minimum} seconds to 20 minutes
        <br />
        H.264 video with optional AAC audio
        {state.mediaLimits && (
          <>
            <br />
            Basic file checks only. Check orientation and playback before uploading. Postdesk does not
            rotate or re-encode the video.
            <MediaUsage state={state} />
          </>
        )}
      </small>
      {selection && (
        <video
          className="upload"
          key={selection.url}
          aria-label="Video preview"
          controls
          playsInline
          preload="metadata"
          src={selection.url}
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
          onError={() => fail('Preview unavailable. Check that your video uses H.264 in an MP4 file.')}
        />
      )}
      {(invalidDuration || error) && (
        <div className="red note" role="alert">
          {invalidDuration
            ? 'Choose a video between ' + minimum + ' seconds and 20 minutes long.'
            : error}
        </div>
      )}
      {busy && (
        <div className="row uploadprogress" role="status">
          <progress aria-label="Upload progress" className="grow" value={progress} max={100} />
          {progress === 100 ? 'Checking video…' : progress + '%'}
        </div>
      )}
      <button
        type="button"
        className="btn primary full"
        disabled={!selection || busy || invalidDuration || (linkedin && (duration === null || !!error))}
        onClick={submit}
      >
        {busy ? 'Uploading…' : 'Attach video'}
      </button>
      {busy && (
        <button type="button" className="btn full" onClick={close}>
          Cancel upload
        </button>
      )}
    </Modal>
  )
}

export function Dialogs({
  modal,
  onboarding,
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
  budgetChanged,
}) {
  const { kind, value } = modal
  const section = settingsSection(kind)
  const t = d?.targets[tabIndex] || d?.targets[0]
  const a = acct(state, accountId) || state.accounts[0]
  const [ids, setIds] = useState(kind === 'destinations' ? d.targets.map((t) => t.accountId) : [])
  const [platform, network] = useState(value?.platform || 'x')
  const [xMethod, setXMethod] = useState(value?.method === 'browser' ? 'browser' : 'api')
  const [keyWarning, setKeyWarning] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const browserProfile = acct(state, value?.browserId)
  const member = acct(state, value?.reconnectId)
  const method = platform === 'x' ? xMethod : 'api'
  const usesApi = state.live && method === 'api'
  const mixed = ids.length > 1 && ids.some((id) => acct(state, id)?.method === 'browser')
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
  const [file, upload] = useState(null),
    [pic, setPic] = useState(null)
  const [type, setType] = useState(t?.replyTo ? 'replyTo' : t?.quoteId ? 'quoteId' : 'original')
  const [slotId, which] = useState(kind === 'slots' && value ? value : a?.id)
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
  const suggestions = useSuggestions(schedule || kind === 'slots')
  const best =
    schedule &&
    recommended(
      suggestions[d.targets[0].accountId],
      state,
      d.targets.map((t) => t.accountId),
    )
  const time = localMinute(when, state.zone)
  function validateTime() {
    if (!time || !(time > DateTime.now())) throw new Error('Choose an unambiguous future time.')
  }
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
  const attach = (result) => {
    modify({
      posts: t.posts.map((p, i) => (i === value ? { ...p, mediaIds: [...p.mediaIds, result.id] } : p)),
    })
    refetch(result)
    close()
  }
  const accountRow = (a, click, checked = false, showCheck = false) => (
    <button type="button" key={a.id} className={'accountrow ' + (checked ? 'blue' : '')} onClick={click}>
      <Avatar a={a} size={35} badge />
      <div className="grow">
        <strong>{a.name}</strong>
        <small>
          {a.platform === 'x' ? a.handle : a.page ? 'LinkedIn Page' : 'LinkedIn'}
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
  const removing = kind === 'removeBrowser' ? acct(state, value) : null
  const affected = removing
    ? state.drafts.filter(
        (d) => d.status !== 'posted' && d.targets.some((t) => t.accountId === removing.id),
      )
    : []
  const destination =
    removing &&
    accounts.find(
      (a) =>
        a.platform === 'x' &&
        a.method === 'api' &&
        a.handle.toLowerCase() === removing.handle.toLowerCase(),
    )
  const removalBlock =
    removing &&
    (state.agents.some((agent) => agent.accountIds.includes(removing.id))
      ? 'Revoke active agent grants for this browser profile first. No access transfers to the API profile.'
      : affected.some((d) => d.status !== 'draft')
        ? 'Finish pending handoffs and restore drafts from Archive or Trash for this profile first.'
        : affected.length && !destination
          ? 'Move these drafts to another destination or connect the matching X API account first.'
          : null)
  const credentialWarning = keyWarning && (
    <div role="alert">
      <div className="note warn">
        This looks like an X API Key. Under User authentication settings, enable OAuth 2.0 for a Web App.
        Copy the Client ID and Client Secret from the OAuth 2.0 section of Keys and Tokens.
      </div>
      <label className="check">
        <input type="checkbox" name="verifiedOAuth" />I verified these are OAuth 2.0 credentials.
      </label>
    </div>
  )
  const restricted = d?.targets.some(
    (t) => state.live && ((t.quoteId && !state.quotes) || (t.replyTo && !canReply(state, t))),
  )
  if (['mentions', 'document', 'repost', 'linkedinPage'].includes(kind))
    return <LinkedInDialog {...{ kind, t, modify, close, attach, state, busy, run, error, value }} />
  if (kind === 'video')
    return (
      <VideoDialog
        linkedin={acct(state, t.accountId)?.platform === 'linkedin'}
        close={close}
        attach={attach}
        state={state}
        videoBytes={state.mediaLimits?.videoBytes ?? 100_000_000}
      />
    )
  return (
    <Modal
      title={
        kind === 'agentGuide' ? guideTitle(value) : schedule && confirm ? 'Review schedule' : titles[kind]
      }
      sidebar={section && <SettingsNav {...{ state, section, open, busy }} />}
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
                ? 'API profiles publish as the authorized account, regardless of which account is active in Chrome. Browser profiles require a final click on X.'
                : 'These are local sample profiles. Add another to try out separate product accounts.'}
            </p>
          )}
          {kind === 'choose' && <p>Choose a profile for this draft. API profiles can also cross-post.</p>}
          {accounts.map((a) => (
            <div key={a.id} className="managedAccount">
              {accountRow(
                a,
                () => (kind === 'choose' ? newDraft(value, a.id) : scope(a.id)),
                accountId === a.id,
              )}
              {state.live && kind === 'accounts' && a.page && (
                <button
                  className="blue"
                  disabled={busy}
                  onClick={() => open('linkedinPage', { reconnectId: a.id })}
                  aria-label={'Reconnect LinkedIn Page for ' + a.name}
                >
                  Reconnect
                </button>
              )}
              {state.live && kind === 'accounts' && a.platform === 'linkedin' && !a.page && (
                <>
                  <button
                    className="blue"
                    disabled={busy}
                    title="Refresh LinkedIn photo"
                    aria-label={'Refresh LinkedIn photo for ' + a.name}
                    onClick={() =>
                      run(async () => {
                        await api('/api/linkedin-photo', { id: a.id })
                        await reload()
                        notify('LinkedIn photo refreshed')
                      })
                    }
                  >
                    <RefreshCw size={16} />
                  </button>
                  <button
                    className="blue"
                    disabled={busy}
                    onClick={() => open('connect', { platform: 'linkedin', reconnectId: a.id })}
                    aria-label={'Reconnect LinkedIn for ' + a.name}
                  >
                    Reconnect
                  </button>
                </>
              )}
              {state.live && kind === 'accounts' && a.method === 'browser' && (
                <button
                  className="removeBrowser"
                  onClick={() => open('removeBrowser', a.id)}
                  aria-label={'Remove browser profile ' + a.handle}
                >
                  Remove
                </button>
              )}
            </div>
          ))}
          <button className="btn secondary full" onClick={() => open('connect')}>
            <Plus size={16} />
            Add account
          </button>
          {kind === 'accounts' && onboarding && accounts.length > 0 && (
            <button className="btn primary full" onClick={close}>
              Continue setup
            </button>
          )}
          {kind === 'accounts' &&
            state.live &&
            state.paused &&
            accounts.some((a) => a.method === 'api') && (
              <button className="btn secondary full" onClick={() => open('delivery')}>
                Review API delivery
              </button>
            )}
          {kind === 'accounts' && state.live && (
            <small>
              Use Add account to renew an existing profile. Remove provider access in the provider’s app
              settings.
            </small>
          )}
        </>
      )}
      {removing && (
        <>
          <div className="row">
            <Avatar a={removing} badge />
            <strong>{removing.handle} · Browser</strong>
          </div>
          <p>
            This removes the local profile from the account list. Your X account, API connection and
            published history stay intact.
          </p>
          {removalBlock ? (
            <div className="note warn">{removalBlock}</div>
          ) : (
            <>
              {affected.length > 0 && (
                <div className="note">
                  Move {affected.length} {affected.length === 1 ? 'draft' : 'drafts'} to{' '}
                  {destination.handle} · API (ID {destination.id}). Nothing will be scheduled or
                  published.
                </div>
              )}
              <p>
                To restore the browser profile, add its handle again. Moved drafts stay with the API
                profile.
              </p>
              {action(affected.length ? 'Move drafts and remove' : 'Remove browser profile', async () => {
                await api('/api/remove-browser', {
                  id: removing.id,
                  destination: destination?.id,
                  reviewed: affected.map(({ id, version }) => ({ id, version })),
                })
                await reload()
                close()
                notify('Browser profile removed')
              })}
            </>
          )}
          <button className="btn secondary full" disabled={busy} onClick={() => open('accounts')}>
            Cancel
          </button>
        </>
      )}
      {(kind === 'trash' || kind === 'purge') && d && (
        <>
          <div className="trashSubject">
            <strong>{label(d)}</strong>
            <small>{d.targets.map((t) => acct(state, t.accountId).handle).join(' · ')}</small>
          </div>
          {kind === 'trash' ? (
            <p>
              You can restore this draft from Trash for 30 days. After that, Postdesk deletes it
              permanently.
            </p>
          ) : (
            <p>
              This permanently deletes the draft, its activity history and attachments unused by other
              drafts or posts. You can’t undo this.
            </p>
          )}
          <div className="trashActions">
            <button type="button" className="btn secondary" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              className={kind === 'purge' ? 'btn destructive' : 'btn primary'}
              disabled={busy}
              onClick={() => run(() => change(kind))}
            >
              {busy ? 'Working…' : kind === 'purge' ? 'Delete permanently' : 'Move to Trash'}
            </button>
          </div>
        </>
      )}
      {kind === 'connect' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const form = new FormData(e.currentTarget)
            const verified = form.has('verifiedOAuth')
            form.delete('verifiedOAuth')
            const body = Object.fromEntries(form)
            run(async () => {
              const result = await api('/api/connect', {
                ...body,
                platform,
                method,
                reconnectId: platform === 'linkedin' ? member?.id : undefined,
                browserId: platform === 'x' && usesApi ? browserProfile?.id : undefined,
              })
              if (result.link) {
                if (
                  platform === 'x' &&
                  !verified &&
                  resemblesConsumerKey(new URL(result.link).searchParams.get('client_id'))
                ) {
                  setKeyWarning(true)
                  return
                }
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
                aria-label={p === 'linkedin' ? 'LinkedIn' : 'X'}
                aria-pressed={platform === p}
                className={platform === p ? 'selected' : ''}
                onClick={() => {
                  setKeyWarning(false)
                  network(p)
                }}
              >
                <Mark platform={p} />
                {p === 'x' ? 'X' : 'LinkedIn'}
              </button>
            ))}
          </div>
          {state.live && platform === 'x' && (
            <DeliveryChoice
              method={xMethod}
              select={(next) => {
                setKeyWarning(false)
                setXMethod(next)
              }}
            />
          )}
          {usesApi ? (
            <>
              {platform === 'x' && browserProfile && (
                <div className="note">
                  Authorize {browserProfile.handle}. This creates a separate API profile. Your browser
                  drafts and agent permissions stay unchanged.
                </div>
              )}
              {platform === 'linkedin' ? (
                <>
                  {value?.issue === 'linkedin-setup' && (
                    <div className="note warn" role="alert">
                      LinkedIn could not complete sign-in. Check the two products, exact redirect URL and
                      app credentials, then try again.
                    </div>
                  )}
                  {value?.issue === 'linkedin-mismatch' && (
                    <div className="note warn" role="alert">
                      A different LinkedIn member signed in. No profile was added or changed. Reconnect
                      from Accounts to try again.
                    </div>
                  )}
                  <p>
                    {member
                      ? 'Sign in as ' + member.name + ' to renew this connection.'
                      : state.providers.linkedin.configured
                        ? 'Sign in with your personal LinkedIn profile. LinkedIn will request access to your profile and permission to share posts.'
                        : 'Set up one LinkedIn developer app to connect personal profiles.'}{' '}
                    Connecting does not publish anything or give agents access.
                  </p>
                  <button
                    type="button"
                    className="btn secondary full"
                    onClick={() => open('linkedinApp', { platform: 'linkedin', reconnectId: member?.id })}
                  >
                    {state.providers.linkedin.configured ? 'LinkedIn app settings' : 'Set up LinkedIn'}
                  </button>
                  {!member && (
                    <button
                      type="button"
                      className="btn secondary full"
                      onClick={() => open('linkedinPage')}
                    >
                      Connect a company Page
                    </button>
                  )}
                </>
              ) : state.providers[platform].configured ? (
                <p>
                  Verify the handle on the consent screen. Connecting an account can incur API lookup
                  charges.
                </p>
              ) : platform === 'x' && state.canSetX ? (
                <button type="button" className="btn secondary full" onClick={() => open('xapp', value)}>
                  Set up X API
                </button>
              ) : (
                <p>Configure the provider credentials on the server and restart Postdesk.</p>
              )}
              {platform === 'x' && credentialWarning}
              {platform === 'x' && state.providers.x.configured && state.canSetX && (
                <button type="button" className="btn secondary full" onClick={() => open('xapp', value)}>
                  Edit X API credentials
                </button>
              )}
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
            {usesApi
              ? platform === 'linkedin'
                ? 'Continue to LinkedIn'
                : 'Continue to provider'
              : state.live
                ? 'Add X account'
                : 'Add demo profile'}
          </button>
        </form>
      )}
      {kind === 'linkedinApp' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const input = new FormData(e.currentTarget)
            run(async () => {
              await api('/api/linkedin-app', {
                clientId: input.get('id').trim(),
                clientSecret: input.get('secret').trim(),
              })
              await reload()
              open('connect', { platform: 'linkedin', reconnectId: value?.reconnectId })
              notify('App saved. Continue to LinkedIn to authorize your profile.')
            })
          }}
        >
          <p>
            Open your app in the{' '}
            <a href="https://www.linkedin.com/developers/apps" target="_blank" rel="noreferrer">
              LinkedIn Developer Portal
            </a>
            . Under <strong>Products</strong>, request both{' '}
            <strong>Sign In with LinkedIn using OpenID Connect</strong> and{' '}
            <strong>Share on LinkedIn</strong>.
          </p>
          <p>
            Under <strong>Auth</strong>, add this exact redirect URL and save it.
          </p>
          <code>{state.providers.linkedin.callback}</code>
          <button
            type="button"
            className="blue"
            onClick={() =>
              run(async () => {
                await navigator.clipboard.writeText(state.providers.linkedin.callback)
                notify('Redirect URL copied')
              })
            }
          >
            Copy redirect URL
          </button>
          {state.canSetLinkedIn ? (
            <>
              <label>
                Client ID
                <input name="id" required maxLength={2048} autoComplete="off" spellCheck="false" />
              </label>
              <label>
                Client secret
                <input
                  type="password"
                  name="secret"
                  required
                  maxLength={2048}
                  autoComplete="new-password"
                />
              </label>
              <p>
                Postdesk encrypts these app credentials in this workspace.{' '}
                {state.providers.linkedin.configured
                  ? 'Credentials are already saved. Enter both fields only to replace them.'
                  : 'Save both values from Auth, then authorize your personal profile.'}
              </p>
              <button disabled={busy} className="btn primary full">
                {state.providers.linkedin.configured ? 'Update LinkedIn app' : 'Save LinkedIn app'}
              </button>
            </>
          ) : (
            <p>
              This server manages LinkedIn credentials. Ask the operator to check the LinkedIn
              configuration.
            </p>
          )}
          <button
            className="btn secondary full"
            type="button"
            disabled={busy}
            onClick={() => open('connect', { platform: 'linkedin', reconnectId: value?.reconnectId })}
          >
            Back to LinkedIn
          </button>
        </form>
      )}
      {kind === 'xapp' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            const clientId = data.get('id').trim(),
              clientSecret = data.get('secret').trim()
            if (resemblesConsumerKey(clientId) && !data.has('verifiedOAuth')) {
              setKeyWarning(true)
              return
            }
            run(async () => {
              await api('/api/x-app', { clientId, clientSecret })
              await reload()
              open('connect', value)
              notify('X app saved. Authorize each profile separately.')
            })
          }}
        >
          <p>
            Use one OAuth 2.0 Web App with read and write access for all your X profiles. Register this
            exact callback in the{' '}
            <a className="blue" href="https://console.x.com/" target="_blank" rel="noreferrer">
              X Developer Console
            </a>
            .
          </p>
          <code>{state.providers.x.callback}</code>
          {state.canSetX ? (
            <>
              <p>
                Use the <strong>OAuth 2.0</strong> pair under Keys and Tokens. The API Key, API Key Secret
                and Bearer Token are separate credentials.
              </p>
              <label>
                Client ID
                <input
                  onChange={() => setKeyWarning(false)}
                  name="id"
                  required
                  maxLength={2048}
                  autoComplete="off"
                  spellCheck="false"
                />
              </label>
              <label>
                Client secret
                <input
                  type="password"
                  name="secret"
                  onChange={() => setKeyWarning(false)}
                  required
                  maxLength={2048}
                  autoComplete="new-password"
                />
              </label>
              <p>
                Postdesk encrypts these credentials locally. Saving them makes no requests to X. Set a
                spending limit in X before connecting.
              </p>
              {credentialWarning}
              <button disabled={busy} className="btn primary full">
                Save X app
              </button>
            </>
          ) : (
            <p>Your server manages the X app credentials. Change them in the server environment.</p>
          )}
        </form>
      )}
      {kind === 'delivery' && (
        <>
          <div className="note">
            {state.paused ? 'API delivery is paused' : 'API delivery is enabled'}
          </div>
          {state.deliveryLocked ? (
            <p>
              The server controls delivery through POSTDESK_PAUSED. Remove that override and restart to
              use this setting.
            </p>
          ) : state.paused ? (
            <>
              <p>
                Enable direct publishing and scheduling for connected profiles in this workspace. Agents
                with auto-publish permissions can send posts without review. X charges for API use.
              </p>
              <p>
                Check your provider spending limits first. You can pause future delivery here at any time.
              </p>
              {action('Enable API delivery', async () => {
                await api('/api/delivery', { enabled: true })
                await reload()
                close()
                notify('API delivery enabled')
              })}
            </>
          ) : (
            <>
              <p>
                Pause new API sends across all profiles. A delivery in progress can finish. Cancel pending
                schedules before re-enabling delivery.
              </p>
              {action('Pause API delivery', async () => {
                await api('/api/delivery', { enabled: false })
                await reload()
                close()
                notify('API delivery paused')
              })}
            </>
          )}
        </>
      )}
      {kind === 'agentPublishing' && (
        <AgentPublishing agent={value} {...{ state, action, busy, run, reload, open, notify }} />
      )}
      {kind === 'agentGuide' && <AgentGuide key={value} id={value} {...{ state, open }} />}
      {kind === 'agents' && (
        <>
          <AgentSetup open={open} />
          <div className="writerHeading">
            <h3>Agent keys</h3>
            <button className="btn primary" onClick={() => open('grant')} disabled={!accounts.length}>
              <Plus size={16} /> New agent
            </button>
          </div>
          <small>
            {!accounts.length
              ? 'Connect a social account to create your first key.'
              : !state.agents.length
                ? 'Create a separate draft-only key for each agent.'
                : state.live
                  ? 'Manage profile access, automatic posting and posting times under Publishing.'
                  : 'Demo keys work only in this local simulation.'}
          </small>
          {state.agents.map((agent) => (
            <div className="accountrow writerRow" key={agent.id}>
              <WriterIcon name={agent.name} />
              <div className="grow">
                <strong>{agent.name}</strong>
                <small>{agent.accountIds.map((id) => acct(state, id).handle).join(', ')}</small>
                {Object.keys(agent.autoPublish || {}).length > 0 && (
                  <small className="blue">
                    Auto-publish ·{' '}
                    {Object.keys(agent.autoPublish)
                      .map((id) => acct(state, Number(id)).handle)
                      .join(', ')}
                  </small>
                )}
              </div>
              {state.live && (
                <button className="btn" onClick={() => open('agentPublishing', agent)}>
                  Publishing
                </button>
              )}
              <button className="red" onClick={() => open('revoke', agent)}>
                Revoke
              </button>
            </div>
          ))}
        </>
      )}
      {kind === 'grant' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const name = new FormData(e.currentTarget).get('name')
            run(async () => {
              const result = await api('/api/grant', { name, accountIds: ids })
              open(result.token ? 'token' : 'file', { secret: result.token || result.file, guide: value })
              await reload()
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
      {kind === 'token' && (
        <>
          <p>
            Save this key in a secret manager now. Postdesk can’t show it again. Share it only with this
            agent, through a private credential field or key file.
          </p>
          <label>
            Draft-only key
            <input
              readOnly
              autoComplete="off"
              spellCheck={false}
              type={showKey ? 'text' : 'password'}
              value={value.secret}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
          <div className="row">
            <button type="button" className="btn" onClick={() => setShowKey(!showKey)}>
              {showKey ? 'Hide key' : 'Show key'}
            </button>
            <button
              type="button"
              className="btn secondary"
              onClick={() =>
                run(async () => {
                  try {
                    await navigator.clipboard.writeText(value.secret)
                    notify('Key copied')
                  } catch {
                    fail('Show the key and copy it manually.')
                  }
                })
              }
            >
              Copy key
            </button>
          </div>
          <p>
            Keep the key out of chat and version control. The local bridge reads its file path from
            POSTDESK_TOKEN_FILE.
          </p>
          {value.guide
            ? action('Continue setup', () => open('agentGuide', value.guide))
            : action('Done', close)}
        </>
      )}
      {kind === 'file' && (
        <>
          <p>
            The key was saved on the server. Give only this file to the intended agent. Its path is shown
            once.
          </p>
          <code>{value.secret}</code>
          <p>
            Set POSTDESK_TOKEN_FILE to the path visible to the agent. Keep the file out of your
            repository.
          </p>
          {value.guide
            ? action('Continue setup', () => open('agentGuide', value.guide))
            : action('Done', close)}
        </>
      )}
      {kind === 'revoke' && (
        <>
          <p>
            Stop new requests from {value.name}. Pending automatic posts will return to Drafts.
            Owner-approved schedules remain. A send in progress can finish. Reconnecting requires a new
            key.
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
                  return old
                    ? { ...old, accountId: id }
                    : empty(id, d.targets[0].article ? '' : d.targets[0].posts[0].text)
                })
              if (targets.some((tg) => hasFormats(tg) && acct(state, tg.accountId).method === 'browser'))
                return fail('Remove post options before switching to a browser profile.')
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
          {state.mediaLimits && (
            <small>
              Up to 24 megapixels. Basic file checks only. Export in the correct orientation. Postdesk
              strips orientation metadata without rotating or re-encoding images.
              <MediaUsage state={state} />
            </small>
          )}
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
              attach(result)
            },
            !file,
          )}
        </>
      )}
      {kind === 'checkReply' && t?.replyTo && (
        <>
          <p>
            Look up the original post, author and attachments for{' '}
            <strong>{acct(state, t.accountId).handle}</strong>. Postdesk can offer direct publishing if X
            shows a mention or quote of this account. X makes the final decision.
          </p>
          <p>
            One paid X API request costs about $0.015 for the post and author, plus referenced posts and
            any other billed resources. Results are cached for 24 hours. This sends no reply.
          </p>
          {action('Use X credits and check', async () => {
            const result = await api('/api/check-reply', {
              id: t.replyTo,
              draftId: d.id,
              accountId: t.accountId,
              version: d.version,
              confirmPaid: true,
            })
            await reload()
            close()
            notify(
              result.eligible
                ? 'Mention or quote found. Review before publishing.'
                : 'No verified mention or quote. Reply on X instead.',
            )
          })}
        </>
      )}
      {kind === 'reference' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const fields = new FormData(e.currentTarget)
            const patch = {
              replyTo: undefined,
              replyPreview: undefined,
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
              if (type === 'replyTo' && match[1] === t.replyTo) patch.replyPreview = t.replyPreview
            }
            modify(patch)
            close()
          }}
        >
          <label>
            X post type
            <select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="original">Original post</option>
              <option value="replyTo" disabled={hasFormats(t)}>
                Reply
              </option>
              <option
                value="quoteId"
                disabled={!!(t.article || t.poll || (state.live && !state.quotes && hasFormats(t)))}
              >
                Quote
              </option>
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
              X limits self-service API replies to mentions or quotes of your account. You can also finish
              a reply on X.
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
          {t.finisher && t.posts.length === 2 && <p>This will also remove the thread finisher.</p>}
          {action('Remove post', () => {
            modify({
              posts: t.posts.filter((_, i) => i !== value),
              ...(t.posts.length === 2 && { finisher: undefined }),
            })
            close()
          })}
        </>
      )}
      {schedule && !confirm && (
        <>
          <label>
            Publish time · {state.zone}
            {state.live &&
              !state.replies &&
              d.targets
                .filter((t) => t.replyTo && state.replyExpiry?.[t.accountId + ':' + t.replyTo])
                .map((t) => (
                  <small key={t.accountId}>
                    Schedule by{' '}
                    {fmt(
                      new Date(state.replyExpiry[t.accountId + ':' + t.replyTo] - 300000).toISOString(),
                      state.zone,
                    )}
                    . If the check expires before delivery, Postdesk will stop without a paid lookup.
                  </small>
                ))}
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
          {best && (
            <button className="accountrow" onClick={() => setWhen(best.toFormat("yyyy-MM-dd'T'HH:mm"))}>
              <Clock3 size={16} />
              Suggested time
              <div className="grow" />
              {best.toFormat('LLL d, h:mm a')}
              <ChevronRight size={16} />
            </button>
          )}
          {d.status === 'draft' && (
            <button
              className="btn secondary full"
              onClick={() =>
                run(() => {
                  validateTime()
                  update({ planAt: time.toUTC().toISO() })
                  close()
                })
              }
            >
              Save as planned draft
            </button>
          )}
          {action('Review schedule', () => {
            validateTime()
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
                <Reference t={tg} draftId={d.id} state={state} />
                {tg.posts.map((p, i) => (
                  <div key={i} className="reviewpost">
                    <small>
                      Post {i + 1}
                      {d.receipts.some((r) => r.accountId === ac.id && r.index === i)
                        ? ' · Already sent, will skip'
                        : ''}
                    </small>
                    {!tg.article && <div className="copy">{p.text}</div>}
                    {i === 0 && <FormatPreview t={tg} showBody />}
                    <PostMedia post={p} state={state} />
                    {hasVideo(state, p) ? (
                      <small>MP4 video</small>
                    ) : (
                      p.mediaIds
                        .filter((id) => state.media.find((m) => m.id === id)?.mime !== 'application/pdf')
                        .map((id) => (
                          <small key={id}>
                            Alt text · {state.media.find((m) => m.id === id)?.alt || 'None'}
                          </small>
                        ))
                    )}
                  </div>
                ))}
                <Finisher t={tg} receipts={d.receipts} />
                {state.live && tg.article && (
                  <small>
                    X will create a draft and publish it. Both requests may use credits. If publication
                    fails, an unpublished draft may remain on X.
                  </small>
                )}
                {state.live && tg.finisher && (
                  <small>The finisher is an extra reply with a link and may use X credits.</small>
                )}
                {tg.madeWithAi && <small>Made with AI</small>}
                {tg.paidPartnership && <small>Paid partnership</small>}
              </div>
            )
          })}
          {state.paused && (
            <div className="note warn">
              Delivery is paused. Open Workspace settings → API delivery before approval.
            </div>
          )}
          {restricted && (
            <div className="note warn">
              This action is disabled for API delivery.{' '}
              {d.targets.some((t) => t.replyTo)
                ? 'For a browser reply, keep only the X destination on this draft.'
                : 'Check X Enterprise quote access.'}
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
        <>
          <label>
            Account
            <select disabled={busy} value={slotId} onChange={(e) => which(Number(e.target.value))}>
              {accounts.map((a) => (
                <option value={a.id} key={a.id}>
                  {a.handle} · {a.platform === 'x' ? 'X' : 'LinkedIn'}
                </option>
              ))}
            </select>
          </label>
          <PostingTimes
            key={slotId}
            account={acct(state, slotId)}
            suggestions={suggestions[slotId]}
            {...{ state, busy, run, reload, close, notify }}
          />
        </>
      )}
      {kind === 'slots' && !accounts.length && <p>Connect an account first.</p>}
      {kind === 'settings' && <GeneralSettings {...{ state, open, busy, run }} />}
      {kind === 'budget' && (
        <WorkspaceBudget
          {...{ state, open, wait }}
          complete={(msg) => {
            budgetChanged()
            close()
            notify(msg)
          }}
        />
      )}
      {['history', 'comments'].includes(kind) && d.status !== 'trashed' && (
        <DraftReview key={d.id} {...{ state, d, kind, reload, close, notify }} />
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
