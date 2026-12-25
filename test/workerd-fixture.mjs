import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { build } from 'esbuild'

export const origin = 'https://workspace.example'
const cfg = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'))
const bundled = await build({
  entryPoints: [cfg.main],
  write: false,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['workerd', 'worker', 'browser'],
  external: ['cloudflare:*', 'node:*', 'punycode'],
})
const script = bundled.outputFiles[0].text
export const random = () => randomBytes(32).toString('base64')

export function fixture(t, outboundService = () => new Response(null, { status: 403 })) {
  const folder = mkdtempSync(join(tmpdir(), 'postdesk-workerd-'))
  const bindings = { OWNER_PASSWORD: random(), WORKSPACE_KEY: random(), PUBLIC_ORIGIN: origin }
  let runtime,
    cookie = ''
  async function start(overrides = {}, r2Buckets = ['MEDIA'], serviceBindings = {}) {
    await runtime?.dispose()
    runtime = new Miniflare(
      convertV4MiniflareOptions({
        resourcePersistencePath: folder,
        workers: [
          {
            name: 'app',
            compatibilityDate: cfg.compatibility_date,
            compatibilityFlags: cfg.compatibility_flags,
            modules: true,
            script,
            bindings: { ...bindings, ...overrides },
            r2Buckets,
            durableObjects: { WORKSPACE: { className: 'Workspace', useSQLite: true } },
            serviceBindings,
            outboundService,
          },
        ],
      }),
    )
  }
  t.after(async () => {
    await runtime?.dispose()
    rmSync(folder, { force: true, recursive: true })
  })
  async function request(path, data, status = 200, agent, key) {
    const headers = agent
      ? { authorization: 'Bearer ' + agent }
      : { cookie, origin, 'x-postdesk': 'owner' }
    headers.host = new URL(origin).host
    if (key) headers['Idempotency-Key'] = key
    if (data) headers['Content-Type'] = 'application/json'
    const res = await runtime.dispatchFetch(origin + path, {
      headers,
      redirect: 'manual',
      method: data ? 'POST' : 'GET',
      body: data ? JSON.stringify(data) : undefined,
    })
    if (res.headers.has('Set-Cookie')) cookie = res.headers.get('Set-Cookie').split(';')[0]
    assert.equal(res.status, status, path + ' returned ' + res.status)
    if (status === 303) return res.headers.get('Location')
    return res.json()
  }
  const login = () => request('/api/login', { password: bindings.OWNER_PASSWORD })
  return {
    start,
    request,
    login,
    bindings,
    folder,
    dispatch: (...args) => runtime.dispatchFetch(...args),
    read: (path, headers, method = 'GET') =>
      runtime.dispatchFetch(origin + path, { method, headers: { cookie, ...headers } }),
    upload: (body, agent) =>
      runtime.dispatchFetch(origin + (agent ? '/v2/media' : '/api/media'), {
        method: 'POST',
        headers: {
          'content-type': 'video/mp4',
          ...(agent ? { authorization: 'Bearer ' + agent } : { cookie, origin, 'x-postdesk': 'owner' }),
        },
        body,
      }),
  }
}
