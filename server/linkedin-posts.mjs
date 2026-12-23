// Validate both at draft save and immediately before provider dispatch. Keep text
// in the editor literal. Only explicitly listed companies can create mentions.
function requireValue(valid, message) {
  if (!valid) throw Object.assign(new Error(message), { status: 422, uncertain: false })
}

const repostPattern = /^urn:li:(share|ugcPost):[1-9]\d{0,21}$/
const organizationPattern = /^[1-9]\d{0,21}$/
const escapeText = (s) => s.replace(/[|{}@\[\]()<>#\\*_~]/g, '\\$&')

export function mentionAt(text, pos, name) {
  return (
    !/[\p{L}\p{N}_@]$/u.test(text.slice(Math.max(0, pos - 2), pos)) &&
    text.startsWith(name, pos + 1) &&
    !/^[\p{L}\p{N}_]/u.test(text.slice(pos + 1 + name.length, pos + 3 + name.length))
  )
}

function compose(text, mentions) {
  if (!mentions.length) return escapeText(text)
  const items = [...mentions].sort((a, b) => b.name.length - a.name.length)
  const seen = new Set()
  let result = '',
    start = 0
  // Require word boundaries so words, email addresses and longer company
  // names do not accidentally become mentions.
  for (let pos = text.indexOf('@'); pos >= 0; pos = text.indexOf('@', pos + 1)) {
    const company = items.find(({ name }) => mentionAt(text, pos, name))
    if (!company) continue
    seen.add(company.name)
    result +=
      escapeText(text.slice(start, pos)) +
      '@[' +
      escapeText(company.name) +
      '](urn:li:organization:' +
      company.organizationId +
      ')'
    pos += company.name.length
    start = pos + 1
  }
  requireValue(
    seen.size === mentions.length,
    'Restore each @Company name in the post or remove its mention.',
  )
  return result + escapeText(text.slice(start))
}

export function validateLinkedIn(t, a, delivery) {
  if (t.repostUrn != null) {
    requireValue(
      a.platform === 'linkedin' && typeof t.repostUrn === 'string' && repostPattern.test(t.repostUrn),
      'Use a LinkedIn share or ugcPost URN to repost.',
    )
    requireValue(
      !t.poll && !t.posts.some((p) => p.mediaIds?.length),
      'Repost without a poll or attachments.',
    )
  }
  if (t.mentions != null) {
    requireValue(
      a.platform === 'linkedin' && Array.isArray(t.mentions) && t.mentions.length <= 20,
      'Use up to 20 LinkedIn company mentions.',
    )
    const seen = new Set()
    for (const mention of t.mentions) {
      requireValue(
        typeof mention?.name === 'string' &&
          mention.name.trim() &&
          mention.name.trim() === mention.name &&
          mention.name.length <= 200 &&
          !/[@\x00-\x1f\x7f]/.test(mention.name) &&
          typeof mention.organizationId === 'string' &&
          organizationPattern.test(mention.organizationId) &&
          Object.keys(mention).every((key) => ['name', 'organizationId'].includes(key)),
        'Enter the exact company name and its numeric LinkedIn Page ID.',
      )
      requireValue(!seen.has(mention.name), 'Only link a company name once.')
      seen.add(mention.name)
    }
  }
  if (delivery && a.platform === 'linkedin') return compose(t.posts[0].text, t.mentions || [])
}

function destination(value, kind) {
  const url = URL.parse(value)
  requireValue(
    url &&
      !url.username &&
      !url.password &&
      !url.hash &&
      ((url.origin === 'https://www.linkedin.com' && url.pathname.startsWith('/dms-uploads/')) ||
        (url.origin === 'https://api.linkedin.com' && url.pathname.startsWith('/mediaUpload/'))),
    'LinkedIn returned an unexpected ' + kind + ' destination.',
  )
  return url.href
}

export async function uploadLinkedIn(item, owner, headers, request, wait) {
  const kind =
    item.mime === 'application/pdf' ? 'document' : item.mime === 'video/mp4' ? 'video' : 'image'
  const base = 'https://api.linkedin.com/rest/' + kind + 's'
  const post = (body) => ({ method: 'POST', headers, body: JSON.stringify(body) })
  const size = item.bytes?.length ?? item.size
  const initializeUploadRequest = { owner }
  if (kind === 'video')
    Object.assign(initializeUploadRequest, {
      fileSizeBytes: size,
      uploadCaptions: false,
      uploadThumbnail: false,
    })
  const init = await request(
    'LinkedIn ' + kind + ' registration',
    base + '?action=initializeUpload',
    post({ initializeUploadRequest }),
  )
  const value = init?.value
  const id = value?.[kind]
  requireValue(
    typeof id === 'string' && new RegExp('^urn:li:' + kind + ':[\\w-]+$').test(id),
    'LinkedIn returned an unexpected ' + kind + ' destination.',
  )
  if (kind !== 'video') {
    await request(
      'LinkedIn ' + kind + ' upload',
      destination(value.uploadUrl, kind),
      {
        method: 'PUT',
        headers: { Authorization: headers.Authorization, 'Content-Type': item.mime },
        body: item.bytes,
      },
      { json: false },
    )
    if (kind === 'image') return { id, ...(item.alt ? { altText: item.alt } : {}) }
  } else {
    const { uploadToken, uploadInstructions } = value
    requireValue(
      typeof uploadToken === 'string' &&
        Array.isArray(uploadInstructions) &&
        uploadInstructions.length > 0 &&
        uploadInstructions.length <= 32,
      'Invalid LinkedIn video upload instructions.',
    )
    let offset = 0
    const parts = uploadInstructions.map((part) => {
      const { firstByte, lastByte, uploadUrl } = part || {}
      // LinkedIn can round the final part up to a full 4 MiB.
      const length = Math.min(size, lastByte + 1) - firstByte
      requireValue(
        Number.isSafeInteger(lastByte) && firstByte === offset && length > 0 && length <= 4194304,
        'Invalid LinkedIn video range.',
      )
      offset += length
      return { firstByte, length, url: destination(uploadUrl, kind) }
    })
    requireValue(offset === size, 'Incomplete LinkedIn video ranges.')
    const uploadedPartIds = []
    for (const part of parts) {
      let bytes
      try {
        bytes = item.bytes
          ? item.bytes.subarray(part.firstByte, part.firstByte + part.length)
          : await item.readRange(part.firstByte, part.length)
      } catch {}
      requireValue(
        bytes instanceof Uint8Array && bytes.length === part.length,
        'Unable to read LinkedIn video.',
      )
      const receipt = await request(
        'LinkedIn video upload',
        part.url,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: bytes,
        },
        { json: false },
      )
      const tag = receipt.get('etag')?.replace(/^"(.+)"$/, '$1')
      requireValue(tag && tag.length <= 4096, 'LinkedIn did not confirm a video part.')
      uploadedPartIds.push(tag)
    }
    await request(
      'LinkedIn video finalization',
      base + '?action=finalizeUpload',
      post({ finalizeUploadRequest: { video: id, uploadToken, uploadedPartIds } }),
      { json: false },
    )
  }
  for (let attempt = 0; attempt < 8; attempt++) {
    if (attempt) await wait(Math.min(attempt * 2000, 10000))
    const status = await request(
      'LinkedIn ' + kind + ' processing',
      base + '/' + encodeURIComponent(id),
      { headers },
    )
    requireValue(status?.id === id, 'LinkedIn returned a different media item.')
    if (status.status === 'AVAILABLE') return { id, ...(kind === 'document' ? { title: item.alt } : {}) }
    requireValue(
      ['WAITING_UPLOAD', 'PROCESSING'].includes(status.status),
      'LinkedIn could not process this ' + kind + '.',
    )
  }
  requireValue(false, 'LinkedIn is still processing the ' + kind + '. Try again later.')
}
