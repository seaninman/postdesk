import React, { useState } from 'react'
import {
  Search,
  SquarePen,
  CalendarDays,
  ChartNoAxesColumn,
  ChevronsUpDown,
  SlidersHorizontal,
  Plus,
  Bot,
  Settings2,
  Check,
  PanelLeftClose,
  Layers,
  Trash2,
  X,
  UsersRound,
  ArrowLeft,
} from 'lucide-react'
import { acct, Avatar, icon, Mark, tabOf, timing, label, fmt } from './kit'
import { UsageButton } from './Usage'
import { DateTime } from 'luxon'

export function Sidebar({
  state,
  active,
  tab,
  view,
  setTab,
  navigate,
  select,
  accountId,
  scope,
  open,
  newDraft,
  visible,
  toggle,
  query,
  setQuery,
}) {
  const [filter, filterBy] = useState('All'),
    [search, showSearch] = useState(false),
    [menu, toggleMenu] = useState(false)
  const account = acct(state, accountId)
  const filtered = state.drafts.filter(
    (d) =>
      (!account || d.targets.some((t) => t.accountId === account.id)) &&
      tabOf(d) === tab &&
      (!query ||
        [
          d.title,
          d.author,
          ...d.tags,
          ...d.targets.flatMap((t) => [acct(state, t.accountId).handle, ...t.posts.map((p) => p.text)]),
        ]
          .join(' ')
          .toLowerCase()
          .includes(query.toLowerCase())) &&
      (filter === 'All' ||
        (filter === 'Agents'
          ? d.author !== 'You'
          : filter === 'Mine'
            ? d.author === 'You'
            : d.targets.some((t) => acct(state, t.accountId).platform === filter))),
  )
  filtered.sort((a, b) =>
    tab === 'Queue'
      ? timing(a).localeCompare(timing(b))
      : tab === 'Posted'
        ? timing(b).localeCompare(timing(a))
        : b.updatedAt.localeCompare(a.updatedAt),
  )
  const current = DateTime.now().setZone(state.zone)
  let previous = ''
  function group(d) {
    const dt = DateTime.fromISO(tab === 'Drafts' ? d.updatedAt : timing(d), { zone: state.zone })
    const day = dt.hasSame(current, 'day')
      ? 'Today'
      : dt.hasSame(current.minus({ days: 1 }), 'day')
        ? 'Yesterday'
        : dt.toFormat('ccc, MMM d')
    const display = day !== previous
    previous = day
    return display ? <div className="day">{day}</div> : null
  }
  return (
    <aside className={visible ? 'sidebar show' : 'sidebar'}>
      <div className="brand">
        <img src="/icon.svg" width="28" alt="" />
        Postdesk
        <div className="grow" />
        {icon(Search, 'Search drafts', () => {
          showSearch(!search)
          setQuery('')
        })}
        {icon(PanelLeftClose, 'Hide sidebar', toggle)}
      </div>
      <nav>
        {[
          [SquarePen, 'Write'],
          [CalendarDays, 'Plan'],
          [ChartNoAxesColumn, 'Analyze'],
        ].map(([I, name]) => (
          <button key={name} className={view === name ? 'current' : ''} onClick={() => navigate(name)}>
            <I size={16} />
            {name}
          </button>
        ))}
      </nav>
      <button
        aria-label={account?.handle || 'All accounts'}
        className="switcher"
        onClick={() => open('scope')}
      >
        {account ? (
          <Avatar a={account} size={25} badge />
        ) : (
          <span className="stack" aria-hidden="true">
            {[...state.accounts]
              .sort((a, b) => Number(!!b.photo) - Number(!!a.photo))
              .slice(0, 3)
              .map((a) => (
                <Avatar key={a.id} a={a} size={24} />
              ))}
            {!state.accounts.length && <Layers size={17} />}
          </span>
        )}
        {account?.handle || 'All accounts'}
        <ChevronsUpDown size={15} />
      </button>
      <div className="tabsrow">
        {tab === 'Archive' || tab === 'Trash' ? (
          <button aria-label="Back to drafts" onClick={() => setTab('Drafts')}>
            <ArrowLeft size={16} /> {tab}
          </button>
        ) : (
          <div className="tabs">
            {['Drafts', 'Queue', 'Posted'].map((t) => (
              <button
                key={t}
                className={tab === t ? 'selected' : ''}
                onClick={() => {
                  setTab(t)
                  filterBy('All')
                  setQuery('')
                }}
              >
                {t}
              </button>
            ))}
          </div>
        )}
        {icon(SlidersHorizontal, 'Filter drafts', () => toggleMenu(!menu), {
          className: 'icon outline ' + (filter !== 'All' ? 'blue' : ''),
        })}
        {menu && (
          <>
            <div className="veil" onClick={() => toggleMenu(false)} />
            <div className="pop">
              {['All', 'Agents', 'Mine', 'x', 'linkedin', 'Archive', 'Trash'].map((item, i) => (
                <button
                  key={item}
                  onClick={() => {
                    toggleMenu(false)
                    if (item === 'Archive' || item === 'Trash') {
                      setTab(item)
                      setQuery('')
                      filterBy('All')
                    } else filterBy(item)
                  }}
                >
                  {['All drafts', 'From agents', 'Written by me', 'X', 'LinkedIn', 'Archive', 'Trash'][i]}
                  {filter === item && <Check size={15} />}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      {search && (
        <div className="search">
          <Search size={16} />
          <input
            aria-label="Search drafts"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search this list…"
          />
          {icon(X, 'Close search', () => {
            setQuery('')
            showSearch(false)
          })}
        </div>
      )}
      {tab === 'Trash' ? (
        <div className="trashInfo">
          <Trash2 size={15} />
          Drafts are deleted after 30 days.
        </div>
      ) : (
        <button
          className="new"
          onClick={() => {
            filterBy('All')
            setQuery('')
            newDraft()
          }}
        >
          <Plus size={17} />
          New draft<kbd>⌥ N</kbd>
        </button>
      )}
      <div className="draftlist">
        {filtered.map((d) => {
          const t = d.targets[0],
            account = acct(state, t.accountId)
          return (
            <React.Fragment key={d.id}>
              {group(d)}
              <button
                className={'snippet ' + (active === d.id && view === 'Write' ? 'chosen' : '')}
                onClick={() => select(d)}
              >
                <div className="row">
                  <span className="clip title">{label(d)}</span>
                  <span className="time">
                    {fmt(tab === 'Drafts' ? d.updatedAt : timing(d), state.zone, 'h:mm a').toLowerCase()}
                  </span>
                </div>
                <div className="excerpt">{t.posts[0].text || 'Empty draft'}</div>
                <div className="meta">
                  {d.targets.map((target) => (
                    <Mark
                      key={target.accountId}
                      platform={acct(state, target.accountId).platform}
                      size={12}
                    />
                  ))}
                  <span className="clip">{account.handle}</span>
                  <div className="grow" />
                  {d.status === 'trashed' ? (
                    <span>Deletes {fmt(d.purgeAt, state.zone, 'MMM d')}</span>
                  ) : d.status === 'manual' ? (
                    <span className="blue">Confirm post</span>
                  ) : d.status === 'opened' ? (
                    <span>Unverified</span>
                  ) : d.error ? (
                    <span className="red">Check post</span>
                  ) : t.replyTo ? (
                    'Reply'
                  ) : t.quoteId ? (
                    'Quote'
                  ) : d.planAt && d.status === 'draft' ? (
                    'Planned'
                  ) : d.author !== 'You' ? (
                    <span className="by">
                      <Bot size={13} />
                      {d.author}
                    </span>
                  ) : null}
                </div>
              </button>
            </React.Fragment>
          )
        })}
        {!filtered.length && (
          <div className="emptylist">
            {filter !== 'All' || query
              ? 'No matches'
              : tab === 'Trash'
                ? 'Trash is empty'
                : tab === 'Archive'
                  ? 'No archived drafts'
                  : tab === 'Queue'
                    ? 'Your queue is empty'
                    : tab === 'Posted'
                      ? 'No posts yet'
                      : 'No drafts yet'}
          </div>
        )}
      </div>
      <footer>
        <button onClick={() => open('agents')}>
          <Bot size={17} />
          Agents
        </button>
        <button onClick={() => open('accounts')}>
          <UsersRound size={16} />
          Accounts
        </button>
      </footer>
      <div className="session">
        <span className={'dot ' + (state.live ? 'live' : '')} />
        {state.live ? (state.paused ? 'API paused' : 'API enabled') : 'Demo workspace'}
        <div className="grow" />
        <UsageButton usage={state.usage} current={view === 'Usage'} navigate={navigate} />
        {icon(
          Trash2,
          'Trash',
          () => {
            filterBy('All')
            setQuery('')
            setTab('Trash')
          },
          { className: tab === 'Trash' ? 'icon blue' : 'icon' },
        )}
        {icon(Settings2, 'Workspace settings', () => open('settings'))}
      </div>
    </aside>
  )
}
