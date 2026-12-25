import { randomBytes, createHash, createCipheriv, createDecipheriv } from 'node:crypto'
import { replyPreview } from './reply-preview.mjs'
import { permissions, stopPublishing } from './auto-publish.mjs'
import { formatFields, validateFormats, publicationPosts } from './post-formats.mjs'
import { validateLinkedIn } from './linkedin-posts.mjs'
import { scheduleTables, schedulePermissions, clearSchedule } from './agent-schedule.mjs'
import { suggestionTables } from './suggestions.mjs'
import { saveVersion, eraseReview, reviewTables } from './review.mjs'
import { z } from 'zod'
import twitter from 'twitter-text'
import { DateTime } from 'luxon'
import { launch, releaseLaunch } from './launches.mjs'
import { readSlots, writeSlots, postingTimes, reservations } from './calendar.mjs'

export const digest = (value) => createHash('sha256').update(value).digest('hex')
export const random = () => randomBytes(32).toString('base64url')
export function check(value, message, status = 422) {
  if (!value) throw Object.assign(new Error(message), { status })
}
const retention = 30 * 24 * 60 * 60 * 1000
const retryHash = (agent, key) => digest(JSON.stringify([agent, key]))
const now = () => new Date().toISOString()
const id = z.number().int().positive()
const target = z.strictObject({
  accountId: id,
  ...formatFields,
  repostUrn: z
    .string()
    .regex(/^urn:li:(share|ugcPost):[1-9]\d{0,21}$/)
    .optional(),
  mentions: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(200),
        organizationId: z.string().regex(/^[1-9]\d{0,21}$/),
      }),
    )
    .max(20)
    .optional(),
  posts: z
    .array(z.strictObject({ text: z.string().max(100000), mediaIds: z.array(id).max(20).default([]) }))
    .min(1)
    .max(25),
  replyPreview: replyPreview.optional(),
  replyTo: z
    .string()
    .regex(/^[1-9]\d{0,19}$/)
    .optional(),
  quoteId: z
    .string()
    .regex(/^[1-9]\d{0,19}$/)
    .optional(),
  madeWithAi: z.boolean().optional(),
  paidPartnership: z.boolean().optional(),
})
const schema = z.strictObject({
  title: z.string().max(160).default(''),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  planAt: z.iso.datetime({ offset: true }).nullish().default(null),
  targets: z.array(target).min(1).max(2),
})
const clean = (t) => t.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
export function seal(key, data, context) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(context))
  const encrypted = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(data))), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted])
}
export function unseal(key, raw, context) {
  const data = Buffer.from(raw),
    cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
  cipher.setAAD(Buffer.from(context))
  cipher.setAuthTag(data.subarray(12, 28))
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString())
}
export class WorkspaceStore {
  constructor({
    db,
    key = randomBytes(32),
    live = false,
    quotes = false,
    replies = false,
    zone = 'America/Chicago',
  } = {}) {
    this.live = live
    this.key = key
    this.quotes = quotes
    this.replies = replies
    this.refreshes = new Map()
    this.zone = zone
    check(DateTime.now().setZone(zone).isValid, 'Invalid time zone')
    this.db = db
    const fresh = !this.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='config'")
    this.db.exec(`
   CREATE TABLE IF NOT EXISTS replyChecks(account INTEGER,post TEXT,expires INTEGER,eligible INTEGER,preview BLOB,PRIMARY KEY(account,post));
   CREATE TABLE IF NOT EXISTS config(name TEXT PRIMARY KEY,value TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY,platform TEXT,remote TEXT,name TEXT,handle TEXT,secret BLOB,slots TEXT DEFAULT '["09:00","15:00"]',UNIQUE(platform,remote));
   CREATE TABLE IF NOT EXISTS accountPhotos(account INTEGER PRIMARY KEY REFERENCES accounts(id),revision TEXT NOT NULL,bytes BLOB NOT NULL);
   CREATE TABLE IF NOT EXISTS removedBrowsers(account INTEGER PRIMARY KEY REFERENCES accounts(id));
   CREATE TABLE IF NOT EXISTS agents(id INTEGER PRIMARY KEY,name TEXT,digest TEXT UNIQUE,accountIds TEXT,revoked INTEGER DEFAULT 0);
   CREATE TABLE IF NOT EXISTS agentPublishing(agent INTEGER,account INTEGER,cap INTEGER NOT NULL,PRIMARY KEY(agent,account));
   CREATE TABLE IF NOT EXISTS agentPosts(draft INTEGER PRIMARY KEY,version INTEGER,agent INTEGER,account INTEGER,accepted INTEGER);
   CREATE INDEX IF NOT EXISTS agentPostWindow ON agentPosts(agent,account,accepted);
   CREATE TABLE IF NOT EXISTS media(id INTEGER PRIMARY KEY,agent INTEGER,mime TEXT,alt TEXT,bytes BLOB);
   CREATE TABLE IF NOT EXISTS videoChunks(media INTEGER REFERENCES media(id) ON DELETE CASCADE,part INTEGER,bytes BLOB NOT NULL,PRIMARY KEY(media,part)) WITHOUT ROWID;
   CREATE TABLE IF NOT EXISTS drafts(id INTEGER PRIMARY KEY,version INTEGER DEFAULT 1,author TEXT,agent INTEGER,idem TEXT,signature TEXT,data TEXT,status TEXT DEFAULT 'draft',createdAt TEXT,updatedAt TEXT,scheduledAt TEXT,postedAt TEXT,receipts TEXT DEFAULT '[]',error TEXT, UNIQUE(agent,idem));
   CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,draft INTEGER,version INTEGER,action TEXT,actor TEXT,at TEXT);
   CREATE TABLE IF NOT EXISTS retiredKeys(hash TEXT PRIMARY KEY);
   CREATE INDEX IF NOT EXISTS trashAge ON drafts(updatedAt) WHERE status='trashed';
   CREATE TABLE IF NOT EXISTS launchLinks(root INTEGER NOT NULL, child INTEGER PRIMARY KEY, delay INTEGER NOT NULL, kind TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS launchRoot ON launchLinks(root);
   CREATE INDEX IF NOT EXISTS due ON drafts(status,scheduledAt);`)
    this.db.exec(reviewTables)
    this.db.exec(suggestionTables)
    this.db.exec(scheduleTables)
    const fingerprint = digest(Buffer.concat([key, Buffer.from(live ? 'live' : 'demo')]))
    if (fresh) {
      this.tx(() => {
        this.run("INSERT INTO config VALUES('mode',?)", fingerprint)
        if (live) this.run("INSERT INTO config VALUES('owner','pending')")
      })
    }
    check(
      this.get("SELECT value FROM config WHERE name='mode'")?.value === fingerprint,
      'Wrong database mode or encryption key',
    )
    // Existing live profiles all came from OAuth. Browser profiles never receive credentials.
    if (!this.all('PRAGMA table_info(accounts)').some((column) => column.name === 'method'))
      this.db.exec(
        "ALTER TABLE accounts ADD COLUMN method TEXT NOT NULL DEFAULT 'api' CHECK(method IN ('api','browser'))",
      )
    this.run(
      "UPDATE drafts SET status='uncertain',error='Interrupted during delivery. Check each destination before continuing.' WHERE status='sending'",
    )
  }
  accounts(removed = false) {
    return this.all(
      `SELECT a.id,a.platform,a.name,a.handle,a.slots,a.method,p.revision,a.remote
      FROM accounts a LEFT JOIN accountPhotos p ON p.account=a.id
      LEFT JOIN removedBrowsers b ON b.account=a.id
      WHERE b.account IS ${removed ? 'NOT NULL' : 'NULL'} ORDER BY a.id`,
    ).map(({ revision, remote, ...a }) => ({
      ...(a.platform === 'linkedin' &&
        /^organization:[1-9]\d{0,21}$/.test(remote) && { page: true, organizationId: remote.slice(13) }),
      ...a,
      ...(revision && { photo: '/api/photos/' + a.id + '?v=' + revision }),
      method: this.live ? a.method : 'demo',
      ...readSlots(a.slots),
    }))
  }
  savePhoto(id, photo) {
    check(Buffer.isBuffer(photo) && photo.length && photo.length < 100000, 'Invalid photo')
    this.run(
      'INSERT OR REPLACE INTO accountPhotos(account,revision,bytes) VALUES(?,?,?)',
      id,
      digest(photo).slice(0, 16),
      photo,
    )
  }
  removeBrowser(id, destination, reviewed) {
    return this.tx(() => {
      const profile = this.account(id)
      check(this.live && profile.method === 'browser', 'Only browser profiles can be removed here.', 409)
      check(
        !this.agents().some((a) => a.accountIds.includes(id)),
        'Revoke active agent grants for this browser profile first.',
        409,
      )
      const items = this.drafts().filter(
        (d) => d.status !== 'posted' && d.targets.some((t) => t.accountId === id),
      )
      check(
        items.every((d) => d.status === 'draft' && d.targets.length === 1 && !d.receipts.length),
        'Resolve pending handoffs and restore drafts from Archive or Trash first.',
        409,
      )
      check(
        Array.isArray(reviewed) &&
          reviewed.length === items.length &&
          items.every((d) => reviewed.some((r) => r?.id === d.id && r.version === d.version)),
        'Drafts changed. Reopen Accounts and review the move.',
        409,
      )
      if (items.length) {
        const api = this.account(destination)
        check(
          api.method === 'api' &&
            api.platform === 'x' &&
            api.handle.toLowerCase() === profile.handle.toLowerCase(),
          'Select the matching X API account.',
          409,
        )
        for (const d of items) {
          const { title, tags, planAt, targets } = d
          const moved = this.update(
            d.id,
            { title, tags, planAt, targets: [{ ...targets[0], accountId: api.id }] },
            d.version,
          )
          this.event(moved, 'moved from browser profile to X API')
        }
      }
      // Retain the old ID and published history. Re-adding the handle restores the local profile.
      this.run('INSERT INTO removedBrowsers(account) VALUES(?)', id)
      return { moved: items.length }
    })
  }
  account(id) {
    const a = this.accounts().find((x) => x.id === id)
    check(a, 'Account not found', 404)
    return a
  }
  addBrowser(name, handle) {
    check(this.live, 'Browser profiles require a private workspace')
    check(typeof name === 'string' && name.trim() && name.trim().length <= 60, 'Enter a display name')
    check(
      typeof handle === 'string' && /^@?[A-Za-z0-9_]{1,15}$/.test(handle.trim()),
      'Use a valid X handle',
    )
    handle = '@' + handle.trim().replace(/^@/, '')
    // An OAuth grant is a separate identity even when the same handle is authorized later.
    // A manually entered handle must never become a token-bearing grant automatically.
    const removed = this.accounts(true).find((a) => a.handle.toLowerCase() === handle.toLowerCase())
    if (removed)
      return this.tx(() => {
        this.run('UPDATE accounts SET name=?,handle=? WHERE id=?', name.trim(), handle, removed.id)
        this.run('DELETE FROM removedBrowsers WHERE account=?', removed.id)
        return removed.id
      })
    const result = this.run(
      "INSERT INTO accounts(platform,remote,name,handle,method) VALUES('x',?,?,?,'browser') ON CONFLICT(platform,remote) DO NOTHING",
      'browser:' + handle.toLowerCase(),
      name.trim(),
      handle,
    )
    check(result.changes, 'A browser profile already exists for this handle', 409)
    return result.lastInsertRowid
  }
  connect(platform, identity, tokens) {
    check(
      ['x', 'linkedin'].includes(platform) && identity.id && identity.name && identity.handle,
      'Missing account identity',
    )
    check(!this.live || tokens?.accessToken, 'Missing provider authorization')
    check(!(platform === 'x' && String(identity.id).startsWith('browser:')), 'Invalid provider identity')
    const secret = seal(this.key, tokens || {}, platform + ':' + identity.id)
    const id = this.get(
      `INSERT INTO accounts(platform,remote,name,handle,secret) VALUES(?,?,?,?,?)
  ON CONFLICT(platform,remote) DO UPDATE SET name=excluded.name,handle=excluded.handle,secret=excluded.secret RETURNING id`,
      platform,
      String(identity.id),
      identity.name,
      identity.handle,
      secret,
    ).id
    if (identity.photo) this.savePhoto(id, identity.photo)
    return id
  }
  slots(id, slots, weeklySlots) {
    this.account(id)
    this.run('UPDATE accounts SET slots=? WHERE id=?', writeSlots(slots, weeklySlots), id)
  }
  agents() {
    return this.all('SELECT id,name,accountIds FROM agents WHERE revoked=0').map((a) => ({
      ...a,
      accountIds: JSON.parse(a.accountIds),
      autoPublish: permissions(this, a.id),
      ...schedulePermissions(this, a.id),
    }))
  }
  linkedInDraftAccess({ id, accountId, enabled, confirm }) {
    return this.tx(() => {
      const agent = this.agents().find((a) => a.id === id)
      check(agent, 'Agent not found', 404)
      const account = this.account(accountId)
      check(
        account.platform === 'linkedin' && account.method === 'api',
        'Connect a LinkedIn member first.',
        403,
      )
      check(typeof enabled === 'boolean' && confirm === true, 'Confirm the LinkedIn draft access change.')
      check(
        agent.accountIds.includes(accountId) !== enabled,
        'Access already changed. Refresh your settings.',
        409,
      )
      const ids = enabled
        ? [...agent.accountIds, accountId]
        : agent.accountIds.filter((i) => i !== accountId)
      check(ids.length, 'Revoke the agent key to remove its last account.', 409)
      this.run('UPDATE agents SET accountIds=? WHERE id=? AND revoked=0', JSON.stringify(ids), id)
      if (!enabled) clearSchedule(this, id, accountId)
      return { accountIds: ids }
    })
  }
  grant(name, accountIds, token) {
    check(
      typeof name === 'string' &&
        name.trim() &&
        name.length <= 60 &&
        Array.isArray(accountIds) &&
        accountIds.length > 0,
      'Name and account access are required',
    )
    accountIds.forEach((i) => this.account(i))
    return this.run(
      'INSERT INTO agents(name,accountIds,digest) VALUES(?,?,?)',
      name.trim(),
      JSON.stringify([...new Set(accountIds)]),
      digest(token),
    ).lastInsertRowid
  }
  revoke(id) {
    return this.tx(() => {
      check(
        this.run('UPDATE agents SET revoked=1 WHERE id=? AND revoked=0', id).changes,
        'Agent not found',
        404,
      )
      clearSchedule(this, id)
      stopPublishing(this, id, null)
    })
  }
  agent(token) {
    const row = this.get(
      'SELECT id,name,accountIds FROM agents WHERE digest=? AND revoked=0',
      digest(token),
    )
    check(row, 'Invalid agent key', 401)
    return {
      ...row,
      accountIds: JSON.parse(row.accountIds),
      autoPublish: permissions(this, row.id),
      ...schedulePermissions(this, row.id),
    }
  }
  // SQLite can reuse its highest row ID after deletion. A stale tab or
  // old attachment reference must never resolve to new content.
  nextId(table) {
    const live = this.get(
      table === 'drafts' ? 'SELECT MAX(id) AS id FROM drafts' : 'SELECT MAX(id) AS id FROM media',
    ).id
    const retired = this.get('SELECT value FROM config WHERE name=?', 'last-' + table)?.value
    return Math.max(live ?? 0, Number(retired ?? 0)) + 1
  }
  retireId(table, id) {
    this.run(
      `INSERT INTO config(name,value) VALUES(?,?)
      ON CONFLICT(name) DO UPDATE SET value=MAX(CAST(config.value AS INTEGER),CAST(excluded.value AS INTEGER))`,
      'last-' + table,
      id,
    )
  }
  checkVideoGrant(agent) {
    check(
      !agent ||
        this.accounts().some(
          (a) => ['x', 'linkedin'].includes(a.platform) && agent.accountIds.includes(a.id),
        ),
      'Video uploads require access to an X or LinkedIn account',
      403,
    )
  }
  checkDocumentGrant(agent) {
    check(
      !agent || this.accounts().some((a) => a.platform === 'linkedin' && agent.accountIds.includes(a.id)),
      'PDF uploads require access to a LinkedIn account',
      403,
    )
  }
  hydrate({ data, receipts, agent, idem, signature, ...fields }) {
    const purgeAt =
      fields.status === 'trashed'
        ? new Date(Date.parse(fields.updatedAt) + retention).toISOString()
        : undefined
    return {
      ...fields,
      ...JSON.parse(data),
      ...(purgeAt && { purgeAt }),
      agentId: agent,
      receipts: JSON.parse(receipts),
    }
  }
  drafts(agent) {
    const rows = agent
      ? this.all(
          "SELECT * FROM drafts WHERE agent=? AND status!='trashed' ORDER BY updatedAt DESC,id DESC",
          agent.id,
        )
      : this.all('SELECT * FROM drafts ORDER BY updatedAt DESC,id DESC')
    return rows
      .map((r) => this.hydrate(r))
      .filter((d) => !agent || d.targets.every((t) => agent.accountIds.includes(t.accountId)))
  }
  draft(id, agent) {
    const row = this.get('SELECT * FROM drafts WHERE id=?', id)
    check(row && (!agent || (row.agent === agent.id && row.status !== 'trashed')), 'Draft not found', 404)
    const d = this.hydrate(row)
    check(
      !agent || d.targets.every((t) => agent.accountIds.includes(t.accountId)),
      'Draft not found',
      404,
    )
    return d
  }
  // Publishing and a simultaneous owner lookup share one rotating refresh token.
  async tokensFor(a, providers, buffer = 120000) {
    const context = a.platform + ':' + a.remote
    const current = this.get('SELECT secret FROM accounts WHERE id=?', a.id)
    const tokens = unseal(this.key, current.secret, context)
    if (!this.live || !(tokens.expiresAt < Date.now() + buffer)) return tokens
    if (this.refreshes.has(a.id)) return this.refreshes.get(a.id)
    const refresh = async () => {
      const fresh = await providers.refresh({ platform: a.platform, tokens })
      check(
        this.run(
          'UPDATE accounts SET secret=? WHERE id=? AND secret=?',
          seal(this.key, fresh, context),
          a.id,
          current.secret,
        ).changes,
        'Account changed. Review before resuming.',
        409,
      )
      return fresh
    }
    const task = refresh().finally(() => this.refreshes.delete(a.id))
    this.refreshes.set(a.id, task)
    return task
  }
  replyCheck(account, id) {
    if (!this.checksEnabled) return null
    const row = this.get(
      'SELECT * FROM replyChecks WHERE account=? AND post=? AND expires>?',
      account,
      id,
      Date.now(),
    )
    return (
      row && {
        eligible: Boolean(row.eligible),
        expires: row.expires,
        preview: unseal(this.key, row.preview, 'check:' + account + ':' + id),
      }
    )
  }
  cacheReply(account, id, { eligible, preview }) {
    this.run(
      'INSERT OR REPLACE INTO replyChecks VALUES(?,?,?,?,?)',
      account,
      id,
      Date.now() + 86400000,
      Number(eligible),
      seal(this.key, preview, 'check:' + account + ':' + id),
    )
  }
  validate(data, agent, delivery = null) {
    const result = schema.safeParse(data)
    check(result.success, 'Check the draft title, destinations, posts, attachments and tags')
    const d = result.data,
      seen = new Set()
    if (d.planAt) d.planAt = new Date(d.planAt).toISOString()
    for (const t of d.targets) {
      check(!agent || agent.accountIds.includes(t.accountId), 'Account outside agent scope', 403)
      const a = this.account(t.accountId)
      if (a.method === 'browser') {
        check(d.targets.length === 1, 'Create a separate LinkedIn draft for browser posts.')
        check(delivery !== 'api', 'Browser profiles require manual posting on X.', 409)
      }
      check(!seen.has(a.platform), 'Choose one account per network')
      seen.add(a.platform)
      validateFormats(t, a, delivery)
      validateLinkedIn(t, a, delivery)
      check(
        a.platform === 'linkedin' || !(t.repostUrn || t.mentions),
        'Company mentions and reposts require LinkedIn.',
      )
      check(
        !t.repostUrn || (!t.poll && !t.posts[0].mediaIds.length),
        'A LinkedIn repost cannot include a poll or attachment.',
      )
      check(!(t.replyTo && t.quoteId), 'Choose a reply or a quote')
      check(
        !t.replyPreview || t.replyPreview.id === t.replyTo,
        'The preview must match the reply post ID.',
      )
      if (a.platform === 'linkedin')
        check(
          t.posts.length === 1 && !t.replyTo && !t.quoteId && !t.madeWithAi && !t.paidPartnership,
          'LinkedIn accepts one standalone post',
        )
      if (delivery === 'api' && this.live) {
        check(
          !t.replyTo || this.replies || this.replyCheck(t.accountId, t.replyTo)?.eligible,
          'Replies are disabled. Check X eligibility and approval first.',
        )
        check(!t.quoteId || this.quotes, 'Quote posts require X Enterprise access.')
      }
      for (const p of t.posts) {
        check(new Set(p.mediaIds).size === p.mediaIds.length, 'Duplicate attachment')
        for (const mid of p.mediaIds) {
          const m = this.get('SELECT agent,mime FROM media WHERE id=?', mid)
          check(m && (!agent || m.agent === agent.id), 'Attachment unavailable', 403)
          if (m.mime === 'video/mp4')
            check(
              !t.article && p.mediaIds.length === 1,
              'Use one video without other attachments. Article covers must be images.',
            )
          if (m.mime === 'application/pdf')
            check(
              a.platform === 'linkedin' && p.mediaIds.length === 1,
              'Use one PDF on LinkedIn with no other attachments.',
            )
          if (t.article)
            check(['image/png', 'image/jpeg'].includes(m.mime), 'Use a JPEG or PNG article cover.')
        }
        if (delivery) {
          check(
            p.text.trim() || p.mediaIds.length || t.repostUrn || t.poll?.question,
            'Remove empty posts first',
          )
          if (a.platform === 'x')
            check(
              t.article || !p.text || twitter.parseTweet(p.text).valid,
              'Check the X post length or invalid characters',
            )
          else check(p.text.length <= 3000, 'LinkedIn post exceeds 3,000 characters')
        }
      }
    }
    return d
  }
  event(d, action, actor = 'Owner') {
    this.run(
      'INSERT INTO events(draft,version,action,actor,at) VALUES(?,?,?,?,?)',
      d.id,
      d.version,
      action,
      actor,
      now(),
    )
    this.webhooks?.event(d, action)
    return d
  }
  create(data, agent, key, auto = false) {
    const d = this.validate(data, agent),
      timestamp = now(),
      signature = digest(JSON.stringify(auto ? ['publish-now', d] : d))
    if (key) {
      check(agent && typeof key === 'string' && key.length <= 180, 'Invalid idempotency key')
      check(
        !this.get('SELECT 1 FROM retiredKeys WHERE hash=?', retryHash(agent.id, key)),
        'This draft was deleted. Use a new key for a new draft.',
        409,
      )
      const prev = this.get(
        'SELECT id,signature,status FROM drafts WHERE agent=? AND idem=?',
        agent.id,
        key,
      )
      if (prev) {
        check(prev.status !== 'trashed', 'Draft is in Trash.', 409)
        check(prev.signature === signature, 'Key used for a different draft', 409)
        return this.draft(prev.id, agent)
      }
    }
    const id = this.run(
      'INSERT INTO drafts(id,author,agent,idem,signature,data,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?)',
      this.nextId('drafts'),
      agent?.name || 'You',
      agent?.id ?? null,
      key || null,
      signature,
      JSON.stringify(d),
      timestamp,
      timestamp,
    ).lastInsertRowid
    return this.event(this.draft(id), 'created', agent?.name)
  }
  current(id, version, states, agent) {
    const d = this.draft(id, agent)
    check(
      d.version === version && states.includes(d.status),
      'Draft changed. Reload to review the latest version.',
      409,
    )
    return d
  }
  update(id, data, version, agent) {
    const apply = () => {
      const previous = this.current(id, version, ['draft'], agent)
      if (agent)
        check(
          !this.get('SELECT 1 FROM draftSuggestions WHERE draft=? AND version=?', id, version),
          'Send a revision suggestion for this review request.',
          409,
        )
      const d = this.validate(data, agent)
      saveVersion(this, previous, d)
      check(
        this.run(
          "UPDATE drafts SET data=?,updatedAt=?,version=version+1 WHERE id=? AND version=? AND status='draft'",
          JSON.stringify(d),
          now(),
          id,
          version,
        ).changes,
        'Draft changed',
        409,
      )
      return this.event(this.draft(id), 'edited', agent?.name)
    }
    return this.db.isTransaction ? apply() : this.tx(apply)
  }
  handoff(id, version) {
    return this.tx(() => {
      const d = this.current(id, version, ['draft', 'manual'])
      check(
        this.live && d.targets.length === 1 && this.account(d.targets[0].accountId).platform === 'x',
        'Choose a single X profile to open a post in the browser.',
      )
      this.validate({ targets: d.targets }, null, 'browser')
      // Reopening a pending review must still match the version in the other tabs.
      if (d.status === 'manual') return d
      this.run("UPDATE drafts SET status='manual',updatedAt=?,version=version+1 WHERE id=?", now(), id)
      return this.event(this.draft(id), 'prepared for manual posting')
    })
  }
  // A single transaction covers both halves of a swap, including validations and
  // audit events. An undo receipt carries only times, statuses and post-change
  // versions. It cannot approve a different revision or cross an owner session.
  calendar(body, session, paused) {
    return this.tx(() => {
      if (['launch', 'cancelLaunch', 'moveLaunch'].includes(body.action))
        return launch(this, body, paused, (id, version, action, at) =>
          this.#transition(id, version, action, at, undefined, true),
        )
      const context = 'calendar:undo:' + session
      const future = (time) => typeof time === 'string' && Date.parse(time) > Date.now()
      const get = (id, version) => {
        check(Number.isSafeInteger(id) && id > 0, 'Select a calendar post.')
        const d = this.current(id, version, ['draft', 'scheduled'])
        check(!d.postedAt && !d.receipts.length, 'Partially delivered posts cannot move.', 409)
        return d
      }
      const timeOf = (d) => (d.status === 'scheduled' ? d.scheduledAt : d.planAt)
      const set = (d, status, at, undo = false) => {
        if (status === 'scheduled') {
          check(!paused, 'Publishing paused by the operator', 409)
          check(future(at), 'Choose a future publishing time.', 409)
          return this.#transition(
            d.id,
            d.version,
            d.status === 'scheduled' ? 'reschedule' : 'approve',
            at,
          )
        }
        if (d.status === 'scheduled') return this.#transition(d.id, d.version, 'cancel')
        check(undo || at === null || future(at), 'Choose a future time.')
        const { title, tags, targets } = d
        return this.update(d.id, { title, tags, targets, planAt: at }, d.version)
      }
      const remember = (changes) => ({
        undo: seal(this.key, { expires: Date.now() + 60000, changes }, context).toString('base64url'),
      })
      if (body.action === 'undo') {
        const expired = 'Undo is unavailable. Refresh the calendar.'
        let receipt
        try {
          if (typeof body.undo === 'string' && body.undo.length <= 2048)
            receipt = unseal(this.key, Buffer.from(body.undo, 'base64url'), context)
        } catch {
          /* Invalid or from another session. */
        }
        check(receipt?.expires > Date.now(), expired, 409)
        for (const { id, version, status, at } of receipt.changes) {
          const d = get(id, version)
          const restored = set(d, status, at, true)
          this.event(restored, 'undid calendar change')
        }
        return { ok: true }
      }
      if (body.action === 'create') {
        check(future(body.data?.planAt), 'Choose a future time.')
        const { id, version } = this.create(body.data)
        return remember([{ id, version, status: 'draft', at: null }])
      }
      check(['swap', 'move'].includes(body.action), 'Choose a calendar action.')
      const first = get(body.id, body.version)
      const move = (d, at) => {
        const result = set(d, at === null ? 'draft' : d.status, at)
        if (body.action === 'swap') this.event(result, 'swapped calendar times')
        return { id: d.id, version: result.version, status: d.status, at: timeOf(d) }
      }
      if (body.action === 'move') return remember([move(first, body.at)])
      check(body.id !== body.otherId, 'Choose two different posts.')
      const second = get(body.otherId, body.otherVersion)
      const a = timeOf(first),
        b = timeOf(second)
      check(
        future(a) && future(b) && Date.parse(a) !== Date.parse(b),
        'Choose two different future times.',
        409,
      )
      return remember([move(first, b), move(second, a)])
    })
  }
  change(id, version, action, at, autoAgent) {
    const apply = () => this.#transition(id, version, action, at, autoAgent)
    // Automatic approval already runs inside the creation and quota transaction.
    return autoAgent ? apply() : this.tx(apply)
  }
  validateSchedule(d, at) {
    check(
      !this.live ||
        this.replies ||
        at === 'now' ||
        d.targets.every(
          (t) => !t.replyTo || this.replyCheck(t.accountId, t.replyTo)?.expires > Date.parse(at) + 300000,
        ),
      'Schedule at least five minutes before the reply check expires or check again after expiry.',
    )
    this.validate({ title: d.title, tags: d.tags, targets: d.targets, planAt: d.planAt }, null, 'api')
  }
  #transition(id, version, action, at, autoAgent, managingLaunch = false) {
    const from = {
      approve: ['draft', 'failed'],
      cancel: ['scheduled'],
      reschedule: ['scheduled'],
      archive: ['draft'],
      trash: ['draft', 'archived'],
      restore: ['archived', 'trashed'],
      edit: ['failed'],
      resume: ['manual', 'opened'],
      opened: ['manual'],
      confirm: ['manual'],
    }
    check(Object.hasOwn(from, action), 'Unknown action')
    const d = this.current(id, version, from[action])
    if (!managingLaunch && ['scheduled', 'failed'].includes(d.status))
      check(
        !this.get('SELECT 1 FROM launchLinks WHERE root=?', id),
        'Manage this launch in Plan before changing the original.',
        409,
      )
    if (d.status === 'trashed')
      check(Date.parse(d.purgeAt) > Date.now(), 'The 30-day restore window has ended.', 409)
    if (action === 'trash' || d.status === 'trashed')
      check(
        !d.receipts.length && !d.postedAt && !d.scheduledAt,
        'Only unpublished drafts can go in Trash.',
        409,
      )
    let status = 'draft',
      scheduled = null
    // Opening X is a filing decision, never a delivery receipt.
    if (action === 'opened') {
      check(
        this.live &&
          d.targets.length === 1 &&
          d.targets[0].replyTo &&
          this.account(d.targets[0].accountId).platform === 'x' &&
          !d.receipts.length &&
          !d.postedAt,
        'Only a pending X reply can move to Posted without a link.',
      )
      status = 'opened'
    }
    if (action === 'confirm') {
      const account = this.account(d.targets[0].accountId)
      const permalink =
        typeof at === 'string' &&
        at
          .trim()
          .match(
            /^https:\/\/(?:www\.)?x\.com\/([A-Za-z0-9_]{1,15})\/status\/([1-9]\d{0,19})\/?(?:[?#][^\s]*)?$/i,
          )
      check(
        permalink && '@' + permalink[1].toLowerCase() === account.handle.toLowerCase(),
        'Paste the X post URL for ' + account.handle + '.',
      )
      const postId = permalink[2]
      check(postId !== d.targets[0].quoteId, 'Paste the link to your new quote, not the original post.')
      check(postId !== d.targets[0].replyTo, 'Paste the link to your new reply, not the original post.')
      check(
        !this.get(
          "SELECT 1 FROM drafts, json_each(drafts.receipts) AS r WHERE json_extract(r.value,'$.id')=? LIMIT 1",
          postId,
        ),
        'This post is already recorded.',
        409,
      )
      // This is an owner's attestation, not a provider-verified receipt.
      const timestamp = now()
      const receipt = {
        method: 'browser',
        accountId: account.id,
        index: 0,
        id: postId,
        url: 'https://x.com/' + permalink[1] + '/status/' + postId,
        at: timestamp,
      }
      this.run(
        "UPDATE drafts SET status='posted',postedAt=?,updatedAt=?,receipts=?,version=version+1 WHERE id=?",
        timestamp,
        timestamp,
        JSON.stringify([receipt]),
        id,
      )
      return this.event(this.draft(id), 'manually confirmed on X')
    }
    if (action === 'approve' || action === 'reschedule') {
      if (action === 'reschedule') {
        check(
          !d.receipts.length && Date.parse(d.scheduledAt) > Date.now(),
          'Only upcoming, undelivered posts can be moved.',
          409,
        )
        check(at !== 'now', 'Choose a future time')
      }
      this.validateSchedule(d, at)
      check(
        at === 'now' ||
          (typeof at === 'string' &&
            Date.parse(at) > Date.now() &&
            z.iso.datetime({ offset: true }).safeParse(at).success),
        'Choose a future time',
      )
      scheduled = at === 'now' ? now() : new Date(at).toISOString()
      status = 'scheduled'
      const x = d.targets.find((t) => this.account(t.accountId).platform === 'x')
      if (x && this.live) {
        const texts = new Set(x.posts.map((p) => clean(p.text)).filter(Boolean))
        for (const other of this.drafts()) {
          if (
            other.id === id ||
            ['draft', 'archived', 'trashed'].includes(other.status) ||
            (other.status === 'failed' && !other.receipts.length)
          )
            continue
          for (const t of other.targets)
            if (
              this.get('SELECT platform FROM accounts WHERE id=?', t.accountId)?.platform === 'x' &&
              t.posts.some((p) => texts.has(clean(p.text)))
            )
              check(false, 'Duplicate X content. Write a distinct post for this account.', 409)
        }
      }
    } else if (action === 'archive') status = 'archived'
    else if (action === 'trash') status = 'trashed'
    else if (action === 'cancel' && d.receipts.length) status = 'failed'
    else if (d.receipts.length)
      check(false, 'Partially delivered posts cannot be edited. Retry only remaining posts.')
    this.run(
      'UPDATE drafts SET status=?,scheduledAt=?,updatedAt=?,version=version+1,error=NULL WHERE id=?',
      status,
      scheduled,
      now(),
      id,
    )
    return this.event(
      this.draft(id),
      autoAgent
        ? 'auto-publish queued'
        : action === 'opened'
          ? 'moved X reply to Posted (unverified)'
          : action,
      autoAgent?.name,
    )
  }
  purgeDraft(id, version) {
    return this.tx(() => {
      const d = this.current(id, version, ['trashed'])
      check(
        !d.receipts.length && !d.postedAt && !d.scheduledAt,
        'Only unpublished drafts can be deleted.',
        409,
      )
      const { agent, idem } = this.get('SELECT agent,idem FROM drafts WHERE id=?', id)
      if (agent && idem) this.run('INSERT INTO retiredKeys(hash) VALUES(?)', retryHash(agent, idem))
      this.retireId('drafts', id)
      const historic = eraseReview(this, id)
      this.run('DELETE FROM events WHERE draft=?', id)
      this.run('DELETE FROM drafts WHERE id=?', id)
      // Duplicating a draft shares the original media IDs, even across networks.
      const media = new Set(d.targets.flatMap((t) => t.posts.flatMap((p) => p.mediaIds)))
      for (const mid of historic) media.add(mid)
      if (media.size) {
        for (const row of this.all(
          'SELECT DISTINCT m.value AS id FROM draftVersions v, json_each(v.media) m',
        ))
          media.delete(row.id)
        for (const row of this.all(`SELECT DISTINCT m.value AS id FROM drafts d,
          json_each(d.data,'$.targets') t, json_each(t.value,'$.posts') p, json_each(p.value,'$.mediaIds') m`))
          media.delete(row.id)
        for (const mid of media) {
          this.retireId('media', mid)
          this.deleteMedia(mid)
        }
      }
      return { deleted: id }
    })
  }
  deleteMedia(id) {
    this.run('DELETE FROM media WHERE id=?', id)
  }
  purgeExpired(time = Date.now()) {
    const expired = this.all(
      "SELECT id,version FROM drafts WHERE status='trashed' AND updatedAt<=? AND receipts='[]' AND scheduledAt IS NULL AND postedAt IS NULL",
      new Date(time - retention).toISOString(),
    )
    for (const { id, version } of expired) this.purgeDraft(id, version)
    return expired.length
  }
  nextSlot(ids) {
    const first = this.account(ids[0]),
      start = DateTime.now().setZone(this.zone)
    const reserved = reservations(this.drafts(), ids)
    for (const dt of postingTimes(first.weeklySlots, start, 90))
      if (!reserved(dt)) return dt.toUTC().toISO()
    return null
  }
}

// Run a single worker per store. Record each successful post before taking the next one.
export function worker(store, providers, isPaused = () => false) {
  let busy = false
  async function deliver(d) {
    const receipts = d.receipts
    let awaitingPost = false
    try {
      store.validate({ targets: d.targets }, null, 'api')
      for (const t of d.targets) {
        const a = store.get('SELECT * FROM accounts WHERE id=?', t.accountId)
        const platform = a.platform,
          identity = { id: a.remote, name: a.name, handle: a.handle }
        let replyTo = t.replyTo
        for (let index = 0; index < t.posts.length + Number(t.finisher !== undefined); index++) {
          const post = publicationPosts(
            t,
            receipts.find((r) => r.accountId === a.id && r.index === 0)?.id,
          )[index]
          const existing = receipts.find((r) => r.accountId === a.id && r.index === index)
          if (existing) {
            replyTo = existing.id
            continue
          }
          const video =
            post.mediaIds.length === 1 &&
            store.get('SELECT mime FROM media WHERE id=?', post.mediaIds[0]).mime === 'video/mp4'
          const tokens = await store.tokensFor(a, providers, video ? 600000 : 120000)
          const images = !store.live
            ? []
            : post.mediaIds.length > 4
              ? post.mediaIds.map((id) => ({ load: () => store.image(id) }))
              : await Promise.all(post.mediaIds.map((id) => store.image(id)))
          awaitingPost = true
          const result = store.live
            ? await providers.publish({
                platform,
                identity,
                tokens,
                images,
                text: post.text,
                ...(index === 0 && t.poll && { poll: t.poll }),
                ...(t.article && { article: t.article }),
                ...(index === 0 && t.replySettings && { replySettings: t.replySettings }),
                ...(t.repostUrn && { repostUrn: t.repostUrn }),
                ...(t.mentions && { mentions: t.mentions }),
                replyTo,
                quoteId: index === 0 ? t.quoteId : undefined,
                madeWithAi: t.madeWithAi,
                paidPartnership: t.paidPartnership,
              })
            : { id: 'sim-' + d.id + '-' + a.id + '-' + index, url: null }
          check(result?.id, 'No receipt from provider')
          receipts.push({ accountId: a.id, index, id: String(result.id), url: result.url, at: now() })
          store.run('UPDATE drafts SET receipts=? WHERE id=?', JSON.stringify(receipts), d.id)
          awaitingPost = false
          replyTo = result.id
        }
      }
      const posted = () => {
        store.run(
          "UPDATE drafts SET status='posted',version=version+1,postedAt=?,updatedAt=? WHERE id=?",
          now(),
          now(),
          d.id,
        )
        return store.event(store.draft(d.id), store.live ? 'posted' : 'simulated', 'Worker')
      }
      try {
        store.tx(() => releaseLaunch(store, posted()))
      } catch {
        // Keep the receipt final even when a follow-up cannot be prepared.
        // All children remain locked for the owner to release from Plan.
        store.event(posted(), 'launch held for review', 'Worker')
      }
    } catch (err) {
      const uncertain = err.uncertain === true || (awaitingPost && err.uncertain !== false)
      const message =
        typeof err.uncertain === 'boolean'
          ? err.message
          : uncertain
            ? 'Delivery unconfirmed. Check the destination manually.'
            : 'Delivery stopped. Check account authorization and access.'
      const status = uncertain ? 'uncertain' : 'failed'
      store.run(
        'UPDATE drafts SET status=?,version=version+1,error=?,updatedAt=? WHERE id=?',
        status,
        message,
        now(),
        d.id,
      )
      store.event(store.draft(d.id), status, 'Worker')
    }
  }
  return async function tick() {
    if (busy) return
    busy = true
    try {
      while (!isPaused()) {
        const row = store.get(
          "UPDATE drafts SET status='sending',version=version+1 WHERE id=(SELECT id FROM drafts WHERE status='scheduled' AND scheduledAt<=? ORDER BY scheduledAt,id LIMIT 1) RETURNING *",
          now(),
        )
        if (!row) break
        const d = store.hydrate(row)
        if (store.live && Date.now() - Date.parse(d.scheduledAt) > 15 * 60000) {
          store.run(
            "UPDATE drafts SET status='failed',error='Missed by more than 15 minutes. Review before rescheduling.' WHERE id=?",
            d.id,
          )
          store.event(d, 'missed', 'Worker')
          continue
        }
        await deliver(d)
      }
    } finally {
      busy = false
    }
  }
}
