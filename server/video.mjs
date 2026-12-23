import { execFile } from 'node:child_process'
import { readSync } from 'node:fs'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

function check(condition, message, status = 422) {
  if (!condition) throw Object.assign(new Error(message), { status })
}

const probe = promisify(execFile)
const maxBytes = 100_000_000
const invalid = 'Use a valid H.264 MP4 with optional AAC audio, 0.5 seconds to 20 minutes.'

// ffprobe can recover streams from truncated files. Reject incomplete top-level boxes first.
function checkContainer(fd, size) {
  const header = Buffer.alloc(16)
  let movie = false,
    data = false,
    count = 0
  for (let pos = 0; pos < size;) {
    const n = readSync(fd, header, 0, 16, pos)
    check(n >= 8 && ++count <= 8192, invalid)
    const type = header.toString('latin1', 4, 8)
    let length = header.readUInt32BE(0)
    const extended = length === 1
    if (extended) {
      check(n === 16, invalid)
      length = Number(header.readBigUInt64BE(8))
    } else if (!length) length = size - pos
    check(length >= (extended ? 16 : 8) && length <= size - pos, invalid)
    if (!pos) check(type === 'ftyp' && length >= 16, invalid)
    if (type === 'moov') movie = true
    if (type === 'mdat') data = true
    pos += length
  }
  check(movie && data, invalid)
}

async function checkTracks(file) {
  let metadata
  try {
    const { stdout, stderr } = await probe(
      'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-max_alloc',
        '33554432',
        '-f',
        'mov',
        '-enable_drefs',
        '0',
        '-use_absolute_path',
        '0',
        '-count_packets',
        '-show_entries',
        'format=duration:format_tags=major_brand:stream=codec_type,codec_name,codec_tag_string,width,height,duration,nb_read_packets',
        '-of',
        'json',
        file,
      ],
      { timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 65536, env: { PATH: process.env.PATH } },
    )
    if (!stderr.trim()) metadata = JSON.parse(stdout)
  } catch (err) {
    check(err.code !== 'ENOENT', 'Install FFmpeg with ffprobe on the Postdesk server to upload videos.')
  }
  const { streams = [], format } = metadata || {}
  const videos = streams.filter((s) => s.codec_type === 'video')
  const audio = streams.filter((s) => s.codec_type === 'audio')
  const v = videos[0]
  check(
    /^(?:iso[m2-9]|mp4[12]|avc1|M4V |dash|msdh|cmfc)$/.test(format?.tags?.major_brand) &&
      format.duration >= 0.5 &&
      format.duration <= 1200 &&
      videos.length === 1 &&
      v.codec_name === 'h264' &&
      ['avc1', 'avc3'].includes(v.codec_tag_string) &&
      v.width > 0 &&
      v.height > 0 &&
      v.duration >= 0.5 &&
      v.duration <= 1200 &&
      v.nb_read_packets > 0 &&
      audio.length <= 1 &&
      audio.every(
        (s) => s.codec_name === 'aac' && s.codec_tag_string === 'mp4a' && s.nb_read_packets > 0,
      ),
    invalid,
  )
}

// Do not buffer an entire upload or its base64 expansion. The seekable private
// file also lets ffprobe validate MP4s with a movie index after the payload.
export async function uploadVideo(req, folder, persist) {
  const length = req.headers['content-length']
  check(length == null || Number(length) <= maxBytes, 'Video exceeds 100 MB', 413)
  const dir = await mkdtemp(join(folder || tmpdir(), 'postdesk-upload-'))
  try {
    const path = join(dir, 'upload.mp4')
    const file = await open(path, 'wx+', 0o600)
    try {
      let size = 0
      for await (const part of req.iterator({ destroyOnReturn: false })) {
        size += part.length
        check(size <= maxBytes, 'Video exceeds 100 MB', 413)
        await file.writeFile(part)
      }
      checkContainer(file.fd, size)
      await checkTracks(path)
      return await persist(file.fd, size)
    } finally {
      await file.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
