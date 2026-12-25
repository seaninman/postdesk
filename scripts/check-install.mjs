// Smoke-test the public, text-only deployment through Wrangler's local HTTP server.
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'postdesk-install-'))
const hostname = 'postdesk-install.workers.dev'
const password = randomBytes(32).toString('base64')
let cookie = ''
let endpoint

async function runWorker(check) {
  // No remote bindings, existing login, .env files or default Wrangler state.
  const worker = fork(
    resolve('node_modules/wrangler/bin/wrangler.js'),
    [
      'dev',
      '--local',
      '--config',
      'wrangler.jsonc',
      '--ip',
      '127.0.0.1',
      '--port',
      '0',
      '--inspector-port',
      '0',
      '--local-upstream',
      hostname,
      '--upstream-protocol',
      'https',
      '--persist-to',
      join(root, 'state'),
    ],
    {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: root, CI: 'true', WRANGLER_SEND_METRICS: 'false' },
      execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  )
  const exited = once(worker, 'exit')
  try {
    const [message] = await Promise.race([
      once(worker, 'message', { signal: AbortSignal.timeout(30000) }),
      exited.then(([code]) => {
        throw new Error('Wrangler exited before startup, code ' + code)
      }),
    ])
    const { event, ip, port } = JSON.parse(message)
    assert.equal(event, 'DEV_SERVER_READY')
    assert.equal(ip, '127.0.0.1')
    endpoint = 'http://127.0.0.1:' + port
    await check()
  } finally {
    worker.kill()
    await exited
  }
}

async function request(path, { data, token, status = 200 } = {}) {
  const headers = token
    ? { authorization: 'Bearer ' + token }
    : { origin: 'https://' + hostname, 'x-postdesk': 'owner', cookie }
  if (data) headers['content-type'] = 'application/json'
  const res = await fetch(endpoint + path, {
    method: data ? 'POST' : 'GET',
    headers,
    body: JSON.stringify(data),
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  })
  assert.equal(res.status, status, path + ' returned ' + res.status + ', expected ' + status)
  if (path === '/api/login' && res.ok) {
    const session = res.headers.get('set-cookie')
    assert.ok(
      session?.startsWith('pd_session=') && session.includes('HttpOnly') && session.includes('Secure'),
    )
    cookie = session.split(';')[0]
  }
  return res.json()
}

try {
  for (const item of ['wrangler.jsonc', 'package.json', 'cloud', 'server', 'dist'])
    cpSync(item, join(root, item), { recursive: true })
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'junction')
  writeFileSync(
    join(root, '.dev.vars'),
    'OWNER_PASSWORD=' + password + '\nWORKSPACE_KEY=' + randomBytes(32).toString('base64') + '\n',
    { mode: 0o600 },
  )
  const text = 'A local installation check'
  let draftId
  await runWorker(async () => {
    const html = readFileSync('dist/index.html', 'utf8')
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1])
    assert.ok(assets.some((p) => p.endsWith('.js')) && assets.some((p) => p.endsWith('.css')))
    for (const path of ['/', '/icon.svg', ...assets, '/assets/postdesk-skill.zip']) {
      const response = await fetch(endpoint + path, {
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      })
      assert.equal(response.status, 200, path)
      const bytes = Buffer.from(await response.arrayBuffer())
      assert.ok(bytes.equals(readFileSync(path === '/' ? 'dist/index.html' : 'dist' + path)), path)
    }
    console.log('Verified HTML, JavaScript, CSS, icon and agent skill against the build.')
    assert.equal((await request('/api/setup')).required, false)
    await request('/api/state', { status: 401 })
    await request('/v2/social-sets', { status: 401 })
    await request('/api/login', { data: { password } })
    const state = await request('/api/state')
    assert.ok(state.live && state.paused && !state.mediaEnabled)
    assert.equal(state.accounts.length + state.agents.length + state.drafts.length, 0)
    console.log('Verified anonymous denial, owner login and an empty, paused text workspace.')

    for (const handle of ['@sample_one', '@sample_two'])
      await request('/api/connect', {
        data: { platform: 'x', method: 'browser', name: 'Sample', handle },
      })
    const { token } = await request('/api/grant', { data: { accountIds: [1], name: 'Sample writer' } })
    assert.ok(token)
    await request('/api/state', { token, status: 403 })
    const data = { platforms: { x: { posts: [{ text }] } } }
    await request('/v2/social-sets/2/drafts', { data, token, status: 403 })
    const draft = await request('/v2/social-sets/1/drafts', { data, token })
    assert.equal(draft.status, 'draft')
    draftId = draft.id
    console.log('Verified draft creation and denial of owner and out-of-scope writer requests.')
  })
  await runWorker(async () => {
    const state = await request('/api/state')
    assert.equal(state.drafts.length, 1)
    const [draft] = state.drafts
    assert.equal(draft.id, draftId)
    assert.equal(draft.status, 'draft')
    assert.equal(draft.targets[0].posts[0].text, text)
    assert.ok(state.paused)
    await request('/api/logout', { data: {} })
    await request('/api/state', { status: 401 })
    console.log('Verified owner review after Wrangler restart and session invalidation on logout.')
  })
} finally {
  rmSync(root, { recursive: true, force: true })
}
