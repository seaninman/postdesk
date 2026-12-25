import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/index.css'
import './style.css'
import { PanelLeftOpen, NotebookPen, Plus } from 'lucide-react'
import { api, parts, tabOf, empty, icon } from './kit'
import { Sidebar } from './Sidebar'
import { SetupGuide, useSetupGuide } from './SetupGuide'
import { Editor } from './Editor'
import { Handoff } from './Handoff'
import { Dialogs } from './Dialogs'
import { Usage, UsageAlert, UsageSettings } from './Usage'
import { Analytics } from './Analytics'
import Calendar from './Calendar'

const narrow = () => innerWidth <= 780
function App() {
  const [state, setState] = useState(null),
    [active, setActive] = useState(null),
    [index, setIndex] = useState(0)
  const guide = useSetupGuide(state)
  const [budgetVersion, setBudgetVersion] = useState(0)
  const [setup, setSetup] = useState(false)
  const [analyticsReturn] = useState(() => {
    const params = new URLSearchParams(location.search)
    return params.get('connection') === 'insights' ? params.get('member') : null
  })
  const [login, requireLogin] = useState(false),
    [view, setView] = useState('Analyze'),
    [tab, showTab] = useState('Drafts'),
    [accountId, setScope] = useState(null)
  const [visible, showSide] = useState(!narrow()),
    [preview, showPreview] = useState(innerWidth >= 1090),
    [mobile, setMobile] = useState(true),
    [query, setQuery] = useState('')
  const [modal, dialog] = useState(null),
    [message, info] = useState(''),
    [saving, setSaving] = useState('Saved'),
    [problem, setProblem] = useState('')
  const timer = useRef(),
    toast = useRef(),
    pending = useRef(null),
    flight = useRef(null),
    generation = useRef(0)
  const notify = (msg) => {
    info(msg)
    clearTimeout(toast.current)
    toast.current = setTimeout(() => info(''), 3400)
  }
  const warn = (error) => {
    if (error.status === 401) requireLogin(true)
    setProblem(error.message)
  }
  const safe =
    (fn) =>
    (...args) =>
      Promise.resolve()
        .then(() => fn(...args))
        .catch(warn)
  const first = (data, t, scope) =>
    data.drafts.find((d) => tabOf(d) === t && (!scope || d.targets.some((x) => x.accountId === scope)))
      ?.id || null
  const d = state?.drafts.find((d) => d.id === active)
  const reload = async (initial = false) => {
    const seq = ++generation.current
    const next = await api('/api/state')
    if (seq !== generation.current || pending.current || flight.current) return
    setState(next)
    setScope((id) => (id && !next.accounts.some((a) => a.id === id) ? null : id))
    if (initial) {
      setActive(first(next, 'Drafts', null))
      if (!next.accounts.length) setView('Write')
      requireLogin(false)
      setProblem('')
    }
  }
  useEffect(() => {
    safe(async () => {
      const { required } = await api('/api/setup')
      if (required) {
        setSetup(true)
        requireLogin(true)
        return
      }
      try {
        await reload(true)
      } catch (e) {
        if (e.status === 401) requireLogin(true)
        else throw e
      }
    })()
    const connection = new URLSearchParams(location.search).get('connection')
    if (connection) {
      history.replaceState({}, '', '/')
      if (connection !== 'insights') setView('Write')
      if (connection === 'insights') {
        notify(
          analyticsReturn === 'failed'
            ? 'Analytics authorization failed. Check LinkedIn approval, both member analytics scopes and the redirect URL.'
            : 'LinkedIn analytics authorized',
        )
      } else if (connection === 'linkedin-page') {
        dialog({ kind: 'linkedinPage', value: { failed: true } })
      } else if (['linkedin-setup', 'linkedin-mismatch'].includes(connection)) {
        dialog({ kind: 'connect', value: { platform: 'linkedin', issue: connection } })
      } else
        notify(
          connection === 'success'
            ? 'Account connected'
            : connection === 'mismatch'
              ? 'Wrong X account. No profile added. Check the handle and reconnect.'
              : 'Connection ' + connection,
        )
      if (connection === 'success') dialog({ kind: 'accounts' })
    }
    const before = (e) => {
      if (pending.current || flight.current) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('beforeunload', before)
    return () => window.removeEventListener('beforeunload', before)
  }, [])
  useEffect(() => {
    if (!state || modal || login || problem) return
    const timer = setInterval(() => {
      if (!pending.current && !flight.current && !document.hidden) safe(reload)()
    }, 6000)
    return () => clearInterval(timer)
  }, [state, modal, login, problem])
  const replace = (d) =>
    setState((prev) => ({ ...prev, drafts: [d, ...prev.drafts.filter((row) => row.id !== d.id)] }))
  function update(patch) {
    const next = { ...(pending.current || d), ...patch }
    generation.current++
    pending.current = next
    replace(next)
    setSaving('Saving…')
    clearTimeout(timer.current)
    timer.current = setTimeout(safe(flush), 500)
  }
  async function flush() {
    clearTimeout(timer.current)
    if (flight.current) await flight.current
    if (!pending.current) return
    const item = pending.current
    flight.current = api('/api/save', { id: item.id, version: item.version, data: parts(item) })
      .then((saved) => {
        if (item === pending.current) {
          pending.current = null
          replace(saved)
          setSaving('Saved')
        } else {
          pending.current = { ...pending.current, version: saved.version }
          replace(pending.current)
        }
      })
      .catch((err) => {
        setSaving('Save failed')
        throw err
      })
      .finally(() => {
        flight.current = null
      })
    await flight.current
    if (pending.current) return flush()
  }
  const close = () => dialog(null)
  const open = (kind, value) => {
    generation.current++
    dialog({ kind, value })
  }
  function focus(d) {
    generation.current++
    setActive(d?.id || null)
    setIndex(0)
    setView('Write')
    close()
    if (d) showTab(tabOf(d))
    if (narrow()) {
      showSide(false)
      showPreview(false)
    }
  }
  const select = safe(async (d) => {
    await flush()
    focus(d)
  })
  const navigate = safe(async (v) => {
    await flush()
    setView(v)
    if (narrow()) showSide(false)
  })
  const setTab = safe(async (t) => {
    await flush()
    showTab(t)
    setIndex(0)
    setActive(first(state, t, accountId))
    setView('Write')
  })
  const scope = safe(async (id) => {
    await flush()
    setScope(id)
    setQuery('')
    setIndex(0)
    showTab('Drafts')
    setActive(first(state, 'Drafts', id))
    close()
    if (narrow()) showSide(false)
  })
  const create = async (data) => {
    await flush()
    const next = await api('/api/create', { data })
    replace(next)
    if (accountId && !next.targets.some((t) => t.accountId === accountId)) setScope(null)
    setQuery('')
    focus(next)
    // Let the user choose between the title and body without stealing focus.
  }
  const newDraft = safe(async (planAt, id) => {
    await flush()
    if (!state.accounts.length) return open('connect')
    const target = id || accountId || (state.accounts.length === 1 ? state.accounts[0].id : null)
    if (!target) return open('choose', planAt)
    await create({ title: '', tags: [], planAt: planAt || null, targets: [empty(target)] })
  })
  useEffect(() => {
    const press = (e) => {
      if (!state || modal || login) return
      if (e.key === 'Escape' && narrow()) {
        showSide(false)
        showPreview(false)
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault()
        safe(flush)()
      }
      if (e.altKey && e.code === 'KeyN') {
        e.preventDefault()
        newDraft()
      }
    }
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  })
  async function change(action, at) {
    await flush()
    // The review dialog freezes the displayed text. Never fetch a newer version to approve it.
    const latest = await api('/api/state')
    const current = latest.drafts.find((row) => row.id === d.id)
    if (
      !current ||
      current.version !== d.version ||
      JSON.stringify(parts(current)) !== JSON.stringify(parts(d)) ||
      current.status !== d.status
    )
      throw new Error('This draft changed. Close and review the latest version.')
    const next = await api('/api/change', { id: d.id, version: d.version, action, at })
    generation.current++
    if (action === 'purge') {
      setState((prev) => ({ ...prev, drafts: prev.drafts.filter((row) => row.id !== d.id) }))
    } else replace(next)
    close()
    if (['archive', 'trash', 'purge'].includes(action)) {
      setIndex(0)
      setActive(
        state.drafts.find(
          (row) =>
            row.id !== d.id &&
            tabOf(row) === tab &&
            (!accountId || row.targets.some((t) => t.accountId === accountId)),
        )?.id || null,
      )
    } else focus(next)
    const messages = {
      trash: 'Moved to Trash · Recover within 30 days',
      purge: 'Draft deleted permanently',
      restore: 'Draft restored',
      confirm: 'Recorded your X link',
      resume: 'Returned to drafts',
      archive: 'Moved to archive',
    }
    if (action === 'approve') {
      if (next.status === 'posted') notify(state.live ? 'Published' : 'Simulated locally')
      else notify(next.status === 'scheduled' ? 'Scheduled' : 'Check delivery status')
    } else notify(messages[action] ?? 'Draft updated')
    await reload()
  }
  const guardedOpen = safe(async (kind, value) => {
    await flush()
    open(kind, value)
  })
  const button = !visible ? icon(PanelLeftOpen, 'Show sidebar', () => showSide(true)) : null
  const error = problem && (
    <div className="error" role="alert">
      {problem}
      <button onClick={() => location.reload()}>Reload</button>
      <button onClick={() => setProblem('')}>Dismiss</button>
    </div>
  )
  if (login)
    return (
      <main className="signin">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const form = new FormData(e.currentTarget)
            const password = form.get('password')
            if (setup && password !== form.get('confirm')) return setProblem('Passwords do not match.')
            safe(async () => {
              await api(setup ? '/api/setup' : '/api/login', { password })
              setSetup(false)
              if (pending.current) await flush()
              await reload(true)
            })()
          }}
        >
          <img src="/icon.svg" width={40} />
          <div className="intro">
            <h2>{setup ? 'Set up Postdesk' : 'Sign in to Postdesk'}</h2>
            {!setup && location.protocol === 'https:' && (
              <p>
                On Cloudflare, use the owner password you set when deploying Postdesk. Cloudflare Access
                is a separate sign-in.
              </p>
            )}
            {setup && (
              <p>
                Choose a private password with at least 20 characters. You’ll connect each account
                separately.
              </p>
            )}
          </div>
          <label>
            Owner password
            <input
              required
              type="password"
              name="password"
              minLength={setup ? 20 : undefined}
              autoComplete={setup ? 'new-password' : 'current-password'}
            />
          </label>
          {setup && (
            <label>
              Confirm password
              <input required type="password" name="confirm" autoComplete="new-password" minLength={20} />
            </label>
          )}
          <button className="btn primary full">{setup ? 'Create workspace' : 'Sign in'}</button>
          {error}
        </form>
      </main>
    )
  if (!state) return <main className="signin">{error || 'Opening Postdesk…'}</main>
  const onboarding = guide.visible && view === 'Write' && tab === 'Drafts'
  const side = {
    state,
    active,
    accountId,
    scope,
    view,
    tab,
    setTab,
    select,
    navigate,
    open: guardedOpen,
    newDraft,
    visible,
    toggle: () => showSide(false),
    query,
    setQuery,
  }
  return (
    <main
      className={
        'app ' +
        (visible ? 'open ' : '') +
        (preview && view === 'Write' && d ? 'with-preview ' : '') +
        (!mobile ? 'desktop' : '')
      }
    >
      {error}
      {message && (
        <div className="toast" role="status">
          {message}
        </div>
      )}
      {visible && (
        <>
          <div className="backdrop" onClick={() => showSide(false)} />
          <Sidebar {...side} />
        </>
      )}
      <UsageAlert usage={state.usage} navigate={navigate} hidden={view === 'Usage' || !!modal} />
      {view === 'Usage' ? (
        <Usage {...{ state, button, warn, open }} />
      ) : view === 'Analyze' ? (
        <Analytics
          {...{ state, select, button, accountId, notify, reload, analyticsReturn, budgetVersion }}
        />
      ) : view === 'Plan' ? (
        <Calendar {...{ state, view, select, button, accountId, open, newDraft, reload, notify }} />
      ) : d ? (
        <Editor
          key={d.id}
          {...{
            state,
            d,
            update,
            open: guardedOpen,
            change: safe(change),
            saving,
            button,
            duplicate: safe(() =>
              create({ ...parts(d), planAt: null, title: ('Copy of ' + d.title).slice(0, 160) }),
            ),
            tabIndex: index,
            setIndex,
            preview,
            setPreview: showPreview,
            mobile,
            setMobile,
          }}
        />
      ) : onboarding ? (
        <section className="column" inert={!!modal}>
          <div className="toolbar">
            {button}
            <h2 className="grow">Getting started</h2>
            <button className="btn" onClick={() => guide.change('skip')}>
              Skip setup
            </button>
          </div>
          <SetupGuide {...{ guide, state, open: guardedOpen, newDraft, accountId }} />
        </section>
      ) : (
        <section className="column">
          <div className="toolbar">
            {button}
            <h2>{tab}</h2>
          </div>
          <div className="blank">
            <NotebookPen size={32} />
            <h2>
              {!state.accounts.length
                ? 'Add your first profile'
                : tab === 'Queue'
                  ? 'Your queue is empty'
                  : tab === 'Posted'
                    ? 'No posts yet'
                    : tab === 'Trash'
                      ? 'Trash is empty'
                      : tab === 'Archive'
                        ? 'No archived drafts'
                        : 'Start a new draft'}
            </h2>
            {!state.accounts.length && (
              <p>Connect an X or LinkedIn account to write, review and schedule posts.</p>
            )}
            <button className="btn primary" onClick={() => newDraft()}>
              <Plus size={16} />
              {state.accounts.length ? 'New draft' : 'Add account'}
            </button>
            {guide.available && tab === 'Drafts' && (
              <button className="blue" onClick={() => guide.change('start')}>
                Show setup guide
              </button>
            )}
          </div>
        </section>
      )}
      {modal?.kind === 'usage' ? (
        <UsageSettings {...{ state, close, reload, notify }} action={modal.value} />
      ) : modal?.kind === 'handoff' && d ? (
        <Handoff
          state={state}
          d={d}
          close={close}
          change={change}
          onHandoff={(next) => {
            generation.current++
            replace(next)
            if (next.status === 'opened') {
              const nextDraft = state.drafts.find(
                (row) =>
                  row.id !== next.id &&
                  row.status === 'draft' &&
                  (!accountId || row.targets.some((t) => t.accountId === accountId)),
              )
              focus(nextDraft || next)
              notify('Moved to Posted · Finish your reply on X')
            }
          }}
        />
      ) : (
        modal && (
          <Dialogs
            budgetChanged={() => setBudgetVersion((v) => v + 1)}
            key={modal.kind}
            {...{
              modal,
              onboarding,
              state,
              d,
              tabIndex: index,
              open,
              close,
              change,
              update,
              scope,
              accountId,
              reload,
              newDraft,
              notify,
              selectDest: (targets) => {
                update({ targets })
                setIndex(0)
                if (accountId && !targets.some((t) => t.accountId === accountId)) setScope(null)
              },
              refetch: (result) => setState((s) => ({ ...s, media: [...s.media, result] })),
            }}
          />
        )
      )}
    </main>
  )
}
createRoot(document.querySelector('#root')).render(<App />)
