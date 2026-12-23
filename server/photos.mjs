import { Buffer } from 'node:buffer'
import { avatar } from '#avatar'

// Only X's image CDN can supply avatars. Authorizations are sent to the API
// separately and are never forwarded to the image host.
export async function xPhoto(url, fetchImpl = fetch, transform = avatar) {
  if (
    typeof url !== 'string' ||
    !/^https:\/\/pbs\.twimg\.com\/(?:profile_images|sticky\/default_profile_images)\/[a-zA-Z0-9_/-]+\.(?:png|jpe?g|webp|gif)$/i.test(
      url,
    )
  )
    return null
  return download(url, fetchImpl, transform)
}

export async function linkedInPhoto(url, fetchImpl = fetch, transform = avatar) {
  if (typeof url !== 'string' || url.length > 4096) return null
  try {
    const src = new URL(url)
    if (
      !['https://media.licdn.com', 'https://media.licdn-ei.com'].includes(src.origin) ||
      src.username ||
      src.password ||
      src.hash ||
      !src.pathname.startsWith('/dms/image/') ||
      !src.pathname.includes('/profile-displayphoto-')
    )
      return null
    return download(src.href, fetchImpl, (bytes) => transform(bytes, 'linkedin'), {
      Accept: 'image/jpeg, image/png',
    })
  } catch {
    return null
  }
}

async function download(url, fetchImpl, transform, headers) {
  try {
    const response = await fetchImpl(url, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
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
    const photo = await transform(Buffer.concat(chunks))
    return Buffer.isBuffer(photo) && photo.length && photo.length < 100000 ? photo : null
  } catch {
    // Profile photo failure must never invalidate a successful OAuth grant.
    return null
  }
}
