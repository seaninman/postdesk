import { Buffer } from 'node:buffer'
import { timingSafeEqual } from 'node:crypto'
import { check, digest, random } from '../server/core.mjs'
import { createRouter } from '../server/router.mjs'

// Cloud deployments never offer first-visitor setup. A rotated password
// invalidates existing sessions, including those surviving object eviction.
export function createCloudApp({ store, env, origin, ...options }) {
  const password = env.OWNER_PASSWORD
  check(store.live, 'The cloud workspace requires live mode.')
  check(typeof password === 'string' && password.trim().length >= 20, 'Configure OWNER_PASSWORD.')
  const url = new URL(origin)
  check(url.origin === origin && url.protocol === 'https:', 'Configure an HTTPS origin.')
  const revision = digest(password)
  const {
    route,
    nextWebhook,
    syncWebhooks,
    tick,
    isPaused,
    cleanup,
    nextBalance,
    syncBalance,
    nextAnalytics,
    syncAnalytics,
  } = createRouter({
    ...options,
    store,
    env,
    origin,
    immediate: false,
    owner: {
      required: () => false,
      revision,
      verify: (value) => timingSafeEqual(Buffer.from(digest(value)), Buffer.from(revision)),
    },
    saveGrant({ name, accountIds }) {
      const token = random()
      store.grant(name, accountIds, token)
      return { token }
    },
  })
  return {
    fetch(request) {
      return route({
        method: request.method,
        url: request.url,
        headers: { ...Object.fromEntries(request.headers), host: new URL(request.url).host },
        raw: request,
        body: request.body || [],
      })
    },
    tick,
    nextWebhook,
    syncWebhooks,
    nextAnalytics,
    syncAnalytics,
    nextBalance,
    syncBalance,
    isPaused,
    cleanup,
  }
}
