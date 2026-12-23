// Cloudflare forwards only the media body. No workspace secrets or R2 credentials
// are needed by this private, network-isolated container.
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { avatar, transformImage } from '../../server/avatar.mjs'
import { uploadVideo } from '../../server/video.mjs'

async function readBody(req, limit) {
  let size = 0
  const chunks = []
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += part.length
    if (size > limit) throw Object.assign(new Error('Too large'), { status: 413 })
    chunks.push(part)
  }
  return Buffer.concat(chunks)
}

export function processor() {
  return createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/') return res.writeHead(200).end()
      if (req.method !== 'POST') return res.writeHead(405).end()
      const mime = req.headers['content-type']
      if (req.url === '/video' && mime === 'video/mp4') {
        return await uploadVideo(req, undefined, async (fd, size) => {
          res.writeHead(200, { 'Content-Type': mime, 'Content-Length': size, 'X-Media-Size': size })
          await pipeline(createReadStream(null, { fd, start: 0, autoClose: false }), res)
        })
      }
      let bytes, type
      if (req.url === '/avatar') {
        bytes = await avatar(await readBody(req, 2_000_000))
        type = 'image/webp'
      } else if (req.url === '/image' && ['image/png', 'image/jpeg'].includes(mime)) {
        bytes = await transformImage(await readBody(req, 5_000_000), mime)
        type = mime
      } else return res.writeHead(404).end()
      if (!bytes) return res.writeHead(422).end()
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': bytes.length })
      res.end(bytes)
    } catch (error) {
      if (res.headersSent) return res.destroy()
      res.writeHead([413, 422].includes(error.status) ? error.status : 500).end()
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  processor().listen(8080, '0.0.0.0')
