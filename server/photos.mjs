import sharp from 'sharp'

// Only X's image CDN can supply avatars. Authorizations are sent to the API
// separately and are never forwarded to the image host.
export async function xPhoto(url, fetchImpl = fetch) {
  if (
    typeof url !== 'string' ||
    !/^https:\/\/pbs\.twimg\.com\/(?:profile_images|sticky\/default_profile_images)\/[a-zA-Z0-9_/-]+\.(?:png|jpe?g|webp|gif)$/i.test(
      url,
    )
  )
    return null
  try {
    const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(8000) })
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > 2_000_000) {
      await response.body?.cancel()
      return null
    }
    let size = 0
    const chunks = []
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 2_000_000) return null
      chunks.push(chunk)
    }
    const picture = sharp(Buffer.concat(chunks), { limitInputPixels: 4_000_000, failOn: 'warning' })
    if (!['png', 'jpeg', 'webp', 'gif'].includes((await picture.metadata()).format)) return null
    return await picture.resize(96, 96, { fit: 'cover', withoutEnlargement: true }).webp().toBuffer()
  } catch {
    // Profile photo failure must never invalidate a successful OAuth grant.
    return null
  }
}
