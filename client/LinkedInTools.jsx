import React, { useState } from 'react'
import { AtSign, Repeat2, FileText } from 'lucide-react'
import { icon, Modal, api, acct } from './kit'
import { mentionAt } from '../server/linkedin-posts.mjs'

export function LinkedInTools({ t, open, state }) {
  const empty = !t.posts[0].mediaIds.length && !t.poll
  return (
    <>
      {empty &&
        !t.repostUrn &&
        state.mediaEnabled !== false &&
        icon(FileText, 'Add PDF carousel', () => open('document', 0))}
      {icon(AtSign, 'Company mentions', () => open('mentions'))}
      {empty &&
        icon(Repeat2, t.repostUrn ? 'Edit LinkedIn repost' : 'Repost on LinkedIn', () => open('repost'))}
    </>
  )
}

function parsePost(value) {
  const url = URL.parse(value)
  if (url) {
    if (url.protocol === 'urn:') return value
    if (url.protocol !== 'https:' || !['www.linkedin.com', 'linkedin.com'].includes(url.hostname))
      return ''
    return decodeURIComponent(url.pathname.match(/^\/feed\/update\/([^/]+)\/?$/)?.[1] || '')
  }
  return value
}

function Mentions({ t, modify, close, state }) {
  const mentions = t.mentions || []
  const pages = state.accounts.filter((a) => a.page)
  const [name, setName] = useState('')
  const [org, setOrg] = useState('')
  const add = (e) => {
    e.preventDefault()
    const post = t.posts[0],
      label = name.trim(),
      tag = '@' + label
    const present = [...post.text.matchAll(/@/g)].some(
      ({ index }) =>
        mentionAt(post.text, index, label) &&
        !mentions.some((m) => m.name.length > label.length && mentionAt(post.text, index, m.name)),
    )
    const text = present ? post.text : [post.text, tag].filter(Boolean).join(' ')
    modify({ posts: [{ ...post, text }], mentions: [...mentions, { name: label, organizationId: org }] })
    close()
  }
  return (
    <>
      <p>
        LinkedIn matches the exact Page name. Postdesk links every matching @name in the post and adds it
        at the end if needed.
      </p>
      {mentions.map((m) => (
        <div className="row" key={m.name}>
          <a
            className="grow"
            href={'https://www.linkedin.com/company/' + m.organizationId + '/'}
            rel="noreferrer"
            target="_blank"
          >
            @{m.name} · {m.organizationId}
          </a>
          <button
            type="button"
            className="btn secondary"
            onClick={() => {
              const keep = mentions.filter((other) => other !== m)
              modify({ mentions: keep.length ? keep : undefined })
              close()
            }}
          >
            Unlink
          </button>
        </div>
      ))}
      {mentions.length < 20 && (
        <form onSubmit={add}>
          {!!pages.length && (
            <label>
              Use a connected Page
              <select
                defaultValue=""
                onChange={(e) => {
                  const page = pages.find((a) => a.organizationId === e.target.value)
                  setName(page?.name || '')
                  setOrg(page?.organizationId || '')
                }}
              >
                <option value="">Enter manually</option>
                {pages.map((a) => (
                  <option key={a.id} value={a.organizationId}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Company name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={200}
              placeholder="Example Company"
            />
          </label>
          <label>
            LinkedIn Page ID
            <input
              value={org}
              onChange={(e) => setOrg(e.target.value.trim())}
              required
              pattern="[1-9][0-9]{0,21}"
              inputMode="numeric"
              placeholder="123456"
            />
          </label>
          <small>
            Use the numeric company ID from LinkedIn. Check the linked Page before publishing.
          </small>
          <button
            className="btn primary full"
            disabled={!name.trim() || name.includes('@') || mentions.some((m) => m.name === name.trim())}
          >
            Add mention
          </button>
        </form>
      )}
    </>
  )
}

function Repost({ t, modify, close }) {
  const [error, fail] = useState('')
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          let repostUrn
          try {
            repostUrn = parsePost(new FormData(e.currentTarget).get('post').trim())
          } catch {}
          if (!/^urn:li:(share|ugcPost):[1-9]\d{0,21}$/.test(repostUrn))
            return fail(
              'Use a share or ugcPost URN. Activity IDs cannot identify the original share reliably.',
            )
          modify({ repostUrn })
          close()
        }}
      >
        <p>Add optional commentary in the editor. LinkedIn controls whether a post can be shared.</p>
        <label>
          LinkedIn share link or post URN
          <input required name="post" defaultValue={t.repostUrn} placeholder="urn:li:share:123456789" />
        </label>
        <small>Supports share and ugcPost URNs, including matching /feed/update/ links.</small>
        {error && (
          <div className="red note" role="alert">
            {error}
          </div>
        )}
        <button className="btn primary full">{t.repostUrn ? 'Update repost' : 'Add repost'}</button>
      </form>
      {t.repostUrn && (
        <button
          className="btn full"
          onClick={() => {
            modify({ repostUrn: undefined })
            close()
          }}
        >
          Remove repost
        </button>
      )}
    </>
  )
}

function Document({ attach, busy, run }) {
  const [title, setTitle] = useState('')
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const file = new FormData(e.currentTarget).get('document')
        run(async () => {
          if (!file.size || file.size > 5000000) throw new Error('Choose a PDF up to 5 MB.')
          const base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(reader.result.split(',')[1])
            reader.onerror = () => reject(new Error('Unable to read PDF.'))
            reader.readAsDataURL(file)
          })
          attach(await api('/api/media', { mime: 'application/pdf', base64, alt: title.trim() }))
        })
      }}
    >
      <p>
        LinkedIn displays your PDF as a swipeable document. Check every page and remove private metadata
        before uploading. The file will be shared as supplied.
      </p>
      <label>
        PDF up to 5 MB
        <input
          type="file"
          name="document"
          accept="application/pdf,.pdf"
          required
          disabled={busy}
          onChange={(e) => setTitle((e.target.files[0]?.name || '').replace(/\.pdf$/i, '').slice(0, 200))}
        />
      </label>
      <label>
        Document title
        <input value={title} maxLength={200} required onChange={(e) => setTitle(e.target.value)} />
      </label>
      <button className="btn primary full" disabled={busy || !title.trim()}>
        {busy ? 'Uploading…' : 'Attach PDF'}
      </button>
    </form>
  )
}

function Page({ value, busy, run, state }) {
  const page = acct(state, value?.reconnectId)
  return (
    <form
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        run(async () => {
          const { link } = await api('/api/linkedin-page', {
            organizationId: data.get('page').trim(),
            reconnectId: page?.id,
            clientId: data.get('clientId').trim(),
            clientSecret: data.get('clientSecret').trim(),
            confirm: data.has('confirm'),
          })
          location.assign(link)
        })
      }}
    >
      {value?.failed && (
        <div className="note warn" role="alert">
          LinkedIn could not confirm the Page. Check the app permissions, redirect URL, Page ID and your
          administrator role. For a renewal, reopen Accounts and click Reconnect.
        </div>
      )}
      <p>
        Use a{' '}
        <a href="https://www.linkedin.com/developers/apps" target="_blank" rel="noreferrer">
          LinkedIn developer app
        </a>{' '}
        approved for Community Management. Add this exact redirect URL under Auth.
      </p>
      <code>{location.origin + '/oauth/linkedin-page/callback'}</code>
      <label>
        LinkedIn Page ID
        <input
          name="page"
          readOnly={!!page}
          defaultValue={page?.organizationId}
          pattern="[1-9][0-9]{0,21}"
          inputMode="numeric"
          placeholder="123456"
          required
        />
      </label>
      <small>Use the number in the Page administrator URL after /company/.</small>
      <label>
        Page app client ID
        <input name="clientId" required autoComplete="off" />
      </label>
      <label>
        Page app client secret
        <input type="password" name="clientSecret" required autoComplete="new-password" />
      </label>
      <p>
        LinkedIn grants Page administration and publishing permissions. Postdesk checks your role and
        stores an encrypted grant for this destination. It does not change Page settings or grant agent
        access.
      </p>
      <label className="check">
        <input required type="checkbox" name="confirm" />I administer {page?.name || 'this Page'} and want
        to connect it for publishing.
      </label>
      <button className="btn primary full" disabled={busy}>
        {busy ? 'Connecting…' : 'Authorize LinkedIn Page'}
      </button>
    </form>
  )
}

const dialogs = {
  mentions: ['Company mentions', Mentions],
  repost: ['Repost on LinkedIn', Repost],
  document: ['Add PDF carousel', Document],
  linkedinPage: ['LinkedIn company Page', Page],
}
export function LinkedInDialog(props) {
  const [title, Form] = dialogs[props.kind]
  return (
    <Modal title={title} close={() => !props.busy && props.close()}>
      <Form {...props} />
      {props.error && (
        <div role="alert" className="note red">
          {props.error}
        </div>
      )}
    </Modal>
  )
}
