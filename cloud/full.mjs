import { DurableObject } from 'cloudflare:workers'
export { default, Workspace } from './worker.mjs'

// One private processor per workspace. Only the main object may address it.
// Probe the health endpoint before consuming a non-replayable upload stream.
export class MediaProcessor extends DurableObject {
  async fetch(request) {
    const container = this.ctx.container
    if (!container.running) {
      container.start({ image: container.images.processor, instance: 'basic', enableInternet: false })
    }
    await container.setInactivityTimeout(60000)
    const port = container.getTcpPort(8080)
    for (let i = 0; i < 40; i++) {
      const ready = await port.fetch('http://processor/', { signal: AbortSignal.timeout(1500) }).then(
        (r) => r.ok,
        () => false,
      )
      if (ready) return port.fetch(request)
      await new Promise((resolve) => setTimeout(resolve, Math.min(1000, 100 * (i + 1))))
    }
    return new Response(null, { status: 503 })
  }
}
