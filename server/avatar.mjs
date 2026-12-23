import sharp from 'sharp'

export async function avatar(bytes) {
  const picture = sharp(bytes, { limitInputPixels: 4_000_000, failOn: 'warning' })
  if (!['png', 'jpeg', 'webp', 'gif'].includes((await picture.metadata()).format)) return null
  return picture.resize(96, 96, { fit: 'cover', withoutEnlargement: true }).webp().toBuffer()
}

export async function transformImage(input, mime) {
  let bytes
  try {
    const pic = sharp(input, { limitInputPixels: 24_000_000, failOn: 'warning' })
    const meta = await pic.metadata()
    if ('image/' + meta.format !== mime || meta.pages > 1) throw new Error('Invalid image')
    bytes = await pic.rotate().toBuffer()
  } catch {
    throw Object.assign(new Error('Invalid or unsupported image'), { status: 422 })
  }
  if (bytes.length > 5_000_000)
    throw Object.assign(new Error('Image exceeds 5 MB after processing'), { status: 422 })
  return bytes
}
