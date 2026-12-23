import { DatabaseSync } from 'node:sqlite'
import { readSync } from 'node:fs'
import { randomBytes, createHash, createCipheriv, createDecipheriv } from 'node:crypto'
import { z } from 'zod'
import twitter from 'twitter-text'
import sharp from 'sharp'
import { DateTime } from 'luxon'

export const digest = (value) => createHash('sha256').update(value).digest('hex')
export const random = () => randomBytes(32).toString('base64url')
export function check(value, message, status = 422) {
  if (!value) throw Object.assign(new Error(message), { status })
}
const retention = 30 * 24 * 60 * 60 * 1000
const retryHash = (agent, key) => digest(JSON.stringify([agent, key]))
const chunkSize = 512 * 1024
const now = () => new Date().toISOString()
const id = z.number().int().positive()
const target = z.strictObject({
  accountId: id,
  posts: z
    .array(z.strictObject({ text: z.string().max(10000), mediaIds: z.array(id).max(4).default([]) }))
    .min(1)
    .max(25),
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
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted])
}
export function unseal(key, raw, context) {
  const data = Buffer.from(raw),
    cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
  cipher.setAAD(Buffer.from(context))
  cipher.setAuthTag(data.subarray(12, 28))
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString())
}
export class Store {
  constructor({
    path = ':memory:',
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
    this.zone = zone
    check(DateTime.now().setZone(zone).isValid, 'Invalid time zone')
    this.db = new DatabaseSync(path)
    const fresh = !this.get("SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1")
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON;
   CREATE TABLE IF NOT EXISTS config(name TEXT PRIMARY KEY,value TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY,platform TEXT,remote TEXT,name TEXT,handle TEXT,secret BLOB,slots TEXT DEFAULT '["09:00","15:00"]',UNIQUE(platform,remote));
   CREATE TABLE IF NOT EXISTS accountPhotos(account INTEGER PRIMARY KEY REFERENCES accounts(id),revision TEXT NOT NULL,bytes BLOB NOT NULL);
   CREATE TABLE IF NOT EXISTS removedBrowsers(account INTEGER PRIMARY KEY REFERENCES accounts(id));
   CREATE TABLE IF NOT EXISTS agents(id INTEGER PRIMARY KEY,name TEXT,digest TEXT UNIQUE,accountIds TEXT,revoked INTEGER DEFAULT 0);
   CREATE TABLE IF NOT EXISTS media(id INTEGER PRIMARY KEY,agent INTEGER,mime TEXT,alt TEXT,bytes BLOB);
   CREATE TABLE IF NOT EXISTS videoChunks(media INTEGER REFERENCES media(id) ON DELETE CASCADE,part INTEGER,bytes BLOB NOT NULL,PRIMARY KEY(media,part)) WITHOUT ROWID;
   CREATE TABLE IF NOT EXISTS drafts(id INTEGER PRIMARY KEY,version INTEGER DEFAULT 1,author TEXT,agent INTEGER,idem TEXT,signature TEXT,data TEXT,status TEXT DEFAULT 'draft',createdAt TEXT,updatedAt TEXT,scheduledAt TEXT,postedAt TEXT,receipts TEXT DEFAULT '[]',error TEXT, UNIQUE(agent,idem));
   CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,draft INTEGER,version INTEGER,action TEXT,actor TEXT,at TEXT);
   CREATE TABLE IF NOT EXISTS retiredKeys(hash TEXT PRIMARY KEY);
   CREATE INDEX IF NOT EXISTS trashAge ON drafts(updatedAt) WHERE status='trashed';
   CREATE INDEX IF NOT EXISTS due ON drafts(status,scheduledAt);`)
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
  get(q, ...args) {
    return this.db.prepare(q).get(...args)
  }
  all(q, ...args) {
    return this.db.prepare(q).all(...args)
  }
  run(q, ...args) {
    return this.db.prepare(q).run(...args)
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  accounts(removed = false) {
    return this.all(
      `SELECT a.id,a.platform,a.name,a.handle,a.slots,a.method,p.revision
      FROM accounts a LEFT JOIN accountPhotos p ON p.account=a.id
      LEFT JOIN removedBrowsers b ON b.account=a.id
      WHERE b.account IS ${removed ? 'NOT NULL' : 'NULL'} ORDER BY a.id`,
    ).map(({ revision, ...a }) => ({
      ...a,
      ...(revision && { photo: '/api/photos/' + a.id + '?v=' + revision }),
      method: this.live ? a.method : 'demo',
      slots: JSON.parse(a.slots),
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
    if (platform === 'x' && identity.photo) this.savePhoto(id, identity.photo)
    return id
  }
  slots(id, slots) {
    this.account(id)
    check(
      Array.isArray(slots) &&
        slots.length > 0 &&
        slots.length <= 12 &&
        slots.every((t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t)),
      'Choose 1 to 12 times',
    )
    this.run('UPDATE accounts SET slots=? WHERE id=?', JSON.stringify([...new Set(slots)].sort()), id)
  }
  agents() {
    return this.all('SELECT id,name,accountIds FROM agents WHERE revoked=0').map((a) => ({
      ...a,
      accountIds: JSON.parse(a.accountIds),
    }))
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
    check(
      this.run('UPDATE agents SET revoked=1 WHERE id=? AND revoked=0', id).changes,
      'Agent not found',
      404,
    )
  }
  agent(token) {
    const row = this.get(
      'SELECT id,name,accountIds FROM agents WHERE digest=? AND revoked=0',
      digest(token),
    )
    check(row, 'Invalid agent key', 401)
    return { ...row, accountIds: JSON.parse(row.accountIds) }
  }
  async media({ base64, mime, alt = '' }, agent) {
    check(
      typeof base64 === 'string' &&
        base64.length <= 6666668 &&
        ['image/jpeg', 'image/png'].includes(mime) &&
        typeof alt === 'string' &&
        alt.length <= 1000,
      'Use JPEG or PNG up to 5 MB with alt text up to 1,000 characters',
    )
    const input = Buffer.from(base64, 'base64')
    check(input.length <= 5e6, 'File too large')
    check(
      mime === 'image/jpeg'
        ? input.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
        : input.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
      'Invalid image signature',
    )
    let bytes
    try {
      const pic = sharp(input, { limitInputPixels: 24000000, failOn: 'warning' })
      const meta = await pic.metadata()
      check('image/' + meta.format === mime && !(meta.pages > 1), 'Invalid image')
      bytes = await pic.rotate().toBuffer()
    } catch {
      check(false, 'Invalid or unsupported image')
    }
    check(bytes.length <= 5e6, 'Image exceeds 5 MB after processing')
    return this.insertImage(bytes, mime, alt, agent?.id ?? null)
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
  insertImage(bytes, mime, alt, owner = null) {
    const id = this.run(
      'INSERT INTO media(id,agent,mime,alt,bytes) VALUES(?,?,?,?,?)',
      this.nextId('media'),
      owner,
      mime,
      alt,
      bytes,
    ).lastInsertRowid
    return { id, mime, alt }
  }
  checkVideoGrant(agent) {
    check(
      !agent || this.accounts().some((a) => a.platform === 'x' && agent.accountIds.includes(a.id)),
      'Video uploads require access to an X account',
      403,
    )
  }
  // Store bounded rows in the workspace database. A range request should never
  // have to load the entire video and existing SQLite backup procedures still work.
  insertVideo(fd, size, agent) {
    this.checkVideoGrant(agent)
    return this.tx(() => {
      const id = this.run(
        "INSERT INTO media(id,agent,mime,alt) VALUES(?,?,'video/mp4','')",
        this.nextId('media'),
        agent?.id ?? null,
      ).lastInsertRowid
      const add = this.db.prepare('INSERT INTO videoChunks VALUES(?,?,?)')
      const buffer = Buffer.allocUnsafe(chunkSize)
      for (let pos = 0; pos < size; pos += chunkSize) {
        const n = Math.min(chunkSize, size - pos)
        check(readSync(fd, buffer, 0, n, pos) === n, 'Unable to read video')
        add.run(id, pos / chunkSize, buffer.subarray(0, n))
      }
      return { id, mime: 'video/mp4', alt: '' }
    })
  }
  mediaInfo(id) {
    const row = this.get(
      'SELECT mime,alt,COALESCE(length(bytes), (SELECT SUM(length(bytes)) FROM videoChunks WHERE media=?)) AS size FROM media WHERE id=?',
      id,
      id,
    )
    check(row?.size, 'Media not found', 404)
    return row
  }
  *mediaRange(id, mime, start, end) {
    if (mime !== 'video/mp4') {
      yield this.get('SELECT bytes FROM media WHERE id=?', id).bytes.subarray(start, end + 1)
      return
    }
    const part = this.db.prepare('SELECT bytes FROM videoChunks WHERE media=? AND part=?')
    for (let pos = start; pos <= end; pos += chunkSize - (pos % chunkSize)) {
      const { bytes } = part.get(id, Math.floor(pos / chunkSize))
      const offset = pos % chunkSize
      yield bytes.subarray(offset, offset + end - pos + 1)
    }
  }
  image(id) {
    const { mime, alt, size } = this.mediaInfo(id)
    const bytes = Buffer.allocUnsafe(size)
    let offset = 0
    for (const chunk of this.mediaRange(id, mime, 0, size - 1)) {
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    check(offset === size, 'Incomplete media file')
    return { mime, alt, bytes }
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
      check(!(t.replyTo && t.quoteId), 'Choose a reply or a quote')
      if (a.platform === 'linkedin')
        check(
          t.posts.length === 1 && !t.replyTo && !t.quoteId && !t.madeWithAi && !t.paidPartnership,
          'LinkedIn accepts one standalone post',
        )
      if (delivery === 'api' && this.live) {
        check(!t.replyTo || this.replies, 'Replies are disabled. Check X eligibility and approval first.')
        check(!t.quoteId || this.quotes, 'Quote posts require X Enterprise access.')
      }
      for (const p of t.posts) {
        check(new Set(p.mediaIds).size === p.mediaIds.length, 'Duplicate attachment')
        for (const mid of p.mediaIds) {
          const m = this.get('SELECT agent,mime FROM media WHERE id=?', mid)
          check(m && (!agent || m.agent === agent.id), 'Attachment unavailable', 403)
          if (m.mime === 'video/mp4') {
            check(a.platform === 'x', 'Videos are supported on X only')
            check(p.mediaIds.length === 1, 'Use one video or up to four images per X post')
          }
        }
        if (delivery) {
          check(p.text.trim() || p.mediaIds.length, 'Remove empty posts first')
          if (a.platform === 'x')
            check(
              !p.text || twitter.parseTweet(p.text).valid,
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
    return d
  }
  create(data, agent, key) {
    const d = this.validate(data, agent),
      timestamp = now(),
      signature = digest(JSON.stringify(d))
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
    this.current(id, version, ['draft'], agent)
    const d = this.validate(data, agent)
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
  change(id, version, action, at) {
    return this.tx(() => {
      const from = {
        approve: ['draft', 'failed'],
        cancel: ['scheduled'],
        archive: ['draft'],
        trash: ['draft', 'archived'],
        restore: ['archived', 'trashed'],
        edit: ['failed'],
        resume: ['manual'],
        confirm: ['manual'],
      }
      check(Object.hasOwn(from, action), 'Unknown action')
      const d = this.current(id, version, from[action])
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
      if (action === 'approve') {
        this.validate({ title: d.title, tags: d.tags, targets: d.targets, planAt: d.planAt }, null, 'api')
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
      return this.event(this.draft(id), action)
    })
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
      this.run('DELETE FROM events WHERE draft=?', id)
      this.run('DELETE FROM drafts WHERE id=?', id)
      // Duplicating a draft shares the original media IDs, even across networks.
      const media = new Set(d.targets.flatMap((t) => t.posts.flatMap((p) => p.mediaIds)))
      if (media.size) {
        for (const row of this.all(`SELECT DISTINCT m.value AS id FROM drafts d,
          json_each(d.data,'$.targets') t, json_each(t.value,'$.posts') p, json_each(p.value,'$.mediaIds') m`))
          media.delete(row.id)
        for (const mid of media) {
          this.retireId('media', mid)
          this.run('DELETE FROM media WHERE id=?', mid)
        }
      }
      return { deleted: id }
    })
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
    const scheduled = this.drafts()
      .filter((d) => d.status === 'scheduled' && d.targets.some((t) => ids.includes(t.accountId)))
      .map((d) => d.scheduledAt)
    for (let i = 0; i < 90; i++)
      for (const time of first.slots) {
        const dt = DateTime.fromISO(start.plus({ days: i }).toISODate() + 'T' + time, { zone: this.zone })
        if (
          dt > start &&
          dt.toFormat('HH:mm') === time &&
          !scheduled.some((s) => Math.abs(Date.parse(s) - dt.toMillis()) < 60000)
        )
          return dt.toUTC().toISO()
      }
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
        const context = platform + ':' + a.remote
        let tokens = unseal(store.key, a.secret, context),
          replyTo = t.replyTo
        for (const [index, post] of t.posts.entries()) {
          const existing = receipts.find((r) => r.accountId === a.id && r.index === index)
          if (existing) {
            replyTo = existing.id
            continue
          }
          const video =
            post.mediaIds.length === 1 &&
            store.get('SELECT mime FROM media WHERE id=?', post.mediaIds[0]).mime === 'video/mp4'
          if (store.live && tokens.expiresAt < Date.now() + (video ? 600000 : 120000)) {
            tokens = await providers.refresh({ platform, tokens })
            check(
              store.run(
                'UPDATE accounts SET secret=? WHERE id=? AND secret=?',
                seal(store.key, tokens, context),
                a.id,
                a.secret,
              ).changes,
              'Account changed. Review before resuming.',
              409,
            )
            a.secret = store.get('SELECT secret FROM accounts WHERE id=?', a.id).secret
          }
          const images = store.live ? post.mediaIds.map((id) => store.image(id)) : []
          awaitingPost = true
          const result = store.live
            ? await providers.publish({
                platform,
                identity,
                tokens,
                images,
                text: post.text,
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
      store.run(
        "UPDATE drafts SET status='posted',version=version+1,postedAt=?,updatedAt=? WHERE id=?",
        now(),
        now(),
        d.id,
      )
      store.event(store.draft(d.id), store.live ? 'posted' : 'simulated', 'Worker')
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
