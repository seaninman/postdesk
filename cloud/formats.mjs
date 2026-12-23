// Conservative container checks for the opt-in SQLite path. No codec runs on
// user data here. Deploy the processor for full image decoding and ffprobe.
import { Buffer } from 'node:buffer'
import { crc32 } from 'node:zlib'
import { check } from '../server/core.mjs'

function image(valid) {
  check(valid, 'Use a valid, still JPEG or PNG up to 24 megapixels')
}

function dimensions(width, height) {
  image(width > 0 && height > 0 && width * height <= 24_000_000)
}

function png(bytes) {
  image(bytes.toString('hex', 0, 8) === '89504e470d0a1a0a')
  const keep = [bytes.subarray(0, 8)]
  let color,
    depth,
    palette,
    transparency,
    data = 0,
    idatEnded = false,
    count = 0
  const header = Buffer.alloc(2)
  for (let p = 8; p + 12 <= bytes.length;) {
    const n = bytes.readUInt32BE(p)
    const type = bytes.toString('latin1', p + 4, p + 8)
    const end = p + 12 + n
    image(++count <= 8192 && end <= bytes.length && /^[A-Za-z]{4}$/.test(type))
    image(crc32(bytes.subarray(p + 4, end - 4)) === bytes.readUInt32BE(end - 4))
    if (data && type !== 'IDAT') idatEnded = true
    if (p === 8) {
      image(type === 'IHDR' && n === 13)
      dimensions(bytes.readUInt32BE(p + 8), bytes.readUInt32BE(p + 12))
      depth = bytes[p + 16]
      color = bytes[p + 17]
      image(
        ([0, 2, 3, 4, 6].includes(color) && [8, 16].includes(depth) && !(color === 3 && depth === 16)) ||
          ([0, 3].includes(color) && [1, 2, 4].includes(depth)),
      )
      image(!bytes[p + 18] && !bytes[p + 19] && bytes[p + 20] <= 1)
    } else if (type === 'PLTE') {
      image(!palette && !data && color !== 0 && color !== 4 && n > 0 && n % 3 === 0 && n <= 768)
      palette = n / 3
      image(color !== 3 || palette <= 2 ** depth)
    } else if (type === 'tRNS') {
      image(
        !transparency &&
          !data &&
          ((color === 0 && n === 2) ||
            (color === 2 && n === 6) ||
            (color === 3 && n > 0 && n <= palette)),
      )
      transparency = true
    } else if (type === 'IDAT') {
      image(!idatEnded && (color !== 3 || palette))
      if (data < 2) bytes.copy(header, data, p + 8, p + 8 + Math.min(n, 2 - data))
      data += n
    } else if (type === 'IEND') {
      image(n === 0 && end === bytes.length && data >= 8)
      image(
        (header[0] & 15) === 8 &&
          header[0] <= 120 &&
          !(header[1] & 32) &&
          header.readUInt16BE() % 31 === 0,
      )
      keep.push(bytes.subarray(p, end))
      return Buffer.concat(keep)
    } else {
      image(/^[a-z]/.test(type) && !['acTL', 'fcTL', 'fdAT'].includes(type))
      p = end
      continue
    }
    keep.push(bytes.subarray(p, end))
    p = end
  }
  image(false)
}

function jpeg(bytes) {
  image(bytes[0] === 255 && bytes[1] === 216)
  const keep = [bytes.subarray(0, 2)]
  let frame = false,
    quant = false,
    huffman = false,
    scan = false,
    count = 0
  for (let p = 2; p < bytes.length;) {
    const start = p
    image(++count <= 8192 && bytes[p++] === 255)
    while (bytes[p] === 255) p++
    const marker = bytes[p++]
    if (marker === 0xd9) {
      image(scan && p === bytes.length)
      keep.push(bytes.subarray(start, p))
      return Buffer.concat(keep)
    }
    image(p + 2 <= bytes.length)
    const n = bytes.readUInt16BE(p)
    const end = p + n
    image(n >= 2 && end <= bytes.length)
    // Remove EXIF (including GPS), XMP, ICC and comments, also between scans.
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      p = end
      continue
    }
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      image(
        !frame &&
          n >= 11 &&
          bytes[p + 2] === 8 &&
          [1, 3].includes(bytes[p + 7]) &&
          n === 8 + 3 * bytes[p + 7],
      )
      dimensions(bytes.readUInt16BE(p + 5), bytes.readUInt16BE(p + 3))
      frame = true
    } else if (marker === 0xdb) {
      image(n >= 67)
      quant = true
    } else if (marker === 0xc4) {
      image(n >= 20)
      huffman = true
    } else if (marker === 0xda) {
      image(frame && quant && huffman && n >= 8 && n === 6 + 2 * bytes[p + 2])
      scan = true
      p = end
      while (
        p < bytes.length &&
        (bytes[p] !== 255 || bytes[p + 1] === 0 || (bytes[p + 1] >= 0xd0 && bytes[p + 1] <= 0xd7))
      )
        p += bytes[p] === 255 ? 2 : 1
      image(p > end)
      keep.push(bytes.subarray(start, p))
      continue
    } else image(marker === 0xdd && n === 4)
    keep.push(bytes.subarray(start, end))
    p = end
  }
  image(false)
}

export function sanitizeImage(bytes, mime) {
  return mime === 'image/png' ? png(bytes) : jpeg(bytes)
}

function video(valid) {
  check(valid, 'Use a self-contained H.264 MP4 with optional AAC audio, 0.5 seconds to 20 minutes.')
}

function duration(header) {
  video(header.length >= 20 && header[0] <= 1)
  const v1 = header[0] === 1
  video(!v1 || header.length >= 32)
  const scale = header.readUInt32BE(v1 ? 20 : 12)
  const ticks = v1 ? Number(header.readBigUInt64BE(24)) : header.readUInt32BE(16)
  return ticks / scale
}

// AAC must be signalled in its MPEG-4 decoder descriptor. mp4a alone
// also covers other audio formats such as MP3.
function aac(esds) {
  let cursor = 4
  function descriptor(tag) {
    video(esds[cursor++] === tag)
    let size = 0,
      byte,
      n = 0
    do {
      video(++n <= 4 && cursor < esds.length)
      byte = esds[cursor++]
      size = size * 128 + (byte & 127)
    } while (byte & 128)
    video(size && cursor + size <= esds.length)
  }
  descriptor(3)
  video(esds[cursor + 2] < 32)
  cursor += 3
  descriptor(4)
  video(esds[cursor] === 0x40 && esds[cursor + 1] >> 2 === 5)
  cursor += 13
  descriptor(5)
  video([1, 2, 3, 4, 5, 29].includes(esds[cursor] >> 3))
}

function one(list, name) {
  const matches = list.filter((box) => box.type === name)
  video(matches.length === 1)
  return matches[0].data
}

// H.264 samples use length-prefixed NAL units. Validate the actual sample
// boundaries, not just the codec tag. Limit work on dense or malformed inputs.
function h264Samples(config, bytes) {
  video(config.length >= 7 && config[0] === 1 && (config[4] & 3) !== 2)
  const width = (config[4] & 3) + 1
  let count = 0
  return (start, end) => {
    for (let pos = start; pos < end;) {
      video(++count <= 1_000_000 && pos + width < end)
      const length = bytes.readUIntBE(pos, width)
      pos += width
      video(length > 0 && pos + length <= end && bytes[pos] < 128 && (bytes[pos] & 31) > 0)
      pos += length
    }
  }
}

function sampleTables(list, mdat, inspect) {
  const sizes = one(list, 'stsz')
  const map = one(list, 'stsc')
  const offsets = list.filter((box) => ['stco', 'co64'].includes(box.type))
  video(offsets.length === 1 && sizes.length >= 12 && map.length >= 20 && offsets[0].data.length >= 8)
  const { data, type } = offsets[0]
  const stride = type === 'stco' ? 4 : 8
  const chunks = data.readUInt32BE(4)
  const fixed = sizes.readUInt32BE(4)
  const samples = sizes.readUInt32BE(8)
  const entries = map.readUInt32BE(4)
  video(samples > 0 && samples <= 250000 && sizes.length === 12 + (fixed ? 0 : samples * 4))
  video(chunks > 0 && chunks <= samples && data.length === 8 + stride * chunks)
  video(entries > 0 && entries <= chunks && map.length === 8 + entries * 12)
  let entry = 8,
    sample = 0,
    next = 0,
    per = 0,
    end = 0
  for (let i = 0; i < chunks; i++) {
    if (i === next) {
      video(map.readUInt32BE(entry) === i + 1 && map.readUInt32BE(entry + 8) === 1)
      per = map.readUInt32BE(entry + 4)
      entry += 12
      next = entry === map.length ? chunks : map.readUInt32BE(entry) - 1
      video(next > i && next <= chunks && per > 0)
    }
    const index = i * stride + 8
    const offset = stride === 4 ? data.readUInt32BE(index) : Number(data.readBigUInt64BE(index))
    video(offset >= mdat.start && offset >= end && sample + per <= samples)
    end = offset
    for (let j = 0; j < per; j++) {
      const length = fixed || sizes.readUInt32BE(12 + sample * 4)
      video(length > 0 && end + length <= mdat.start + mdat.data.length)
      inspect?.(end, end + length)
      end += length
      sample++
    }
  }
  video(sample === samples && entry === map.length)
}

export function sanitizeMp4(bytes) {
  let count = 0
  function boxes(buffer, start = 0) {
    const list = []
    for (let p = start; p < buffer.length;) {
      video(++count <= 8192 && p + 8 <= buffer.length)
      let length = buffer.readUInt32BE(p)
      const type = buffer.toString('latin1', p + 4, p + 8)
      const header = length === 1 ? 16 : 8
      if (header === 16) {
        video(p + 16 <= buffer.length)
        length = Number(buffer.readBigUInt64BE(p + 8))
      } else if (!length) length = buffer.length - p
      video(length >= header && length <= buffer.length - p)
      const data = buffer.subarray(p + header, p + length)
      if (['udta', 'meta', 'uuid', 'free', 'skip'].includes(type)) {
        // Keep byte offsets intact while removing common tags, location data,
        // thumbnail previews and padding, including track-level metadata.
        buffer.write('free', p + 4, 4, 'latin1')
        data.fill(0)
      } else list.push({ type, data, start: p + header })
      p += length
    }
    return list
  }

  const top = boxes(bytes)
  video(
    top.length === 3 &&
      top[0].start === 8 &&
      top[0].type === 'ftyp' &&
      top[0].data.length >= 8 &&
      /^(iso[m2-9]|mp4[12]|avc1|M4V )$/.test(top[0].data.toString('latin1', 0, 4)),
  )
  const mdat = top.find((box) => box.type === 'mdat')
  video(mdat?.data.length > 0)
  const movie = boxes(one(top, 'moov'))
  const seconds = duration(one(movie, 'mvhd'))
  video(seconds >= 0.5 && seconds <= 1200 && !movie.some((box) => box.type === 'mvex'))
  const tracks = movie.filter((box) => box.type === 'trak')
  video(tracks.length >= 1 && tracks.length <= 2)
  let videos = 0
  for (const track of tracks) {
    const media = boxes(one(boxes(track.data), 'mdia'))
    const handler = one(media, 'hdlr').toString('latin1', 8, 12)
    const seconds = duration(one(media, 'mdhd'))
    const info = boxes(one(media, 'minf'))
    const refs = one(boxes(one(info, 'dinf')), 'dref')
    video(refs.length >= 8 && refs.readUInt32BE(4) === 1)
    const urls = boxes(refs, 8)
    video(
      urls.length === 1 &&
        urls[0].type === 'url ' &&
        urls[0].data.length === 4 &&
        urls[0].data.readUInt32BE() === 1,
    )
    const table = boxes(one(info, 'stbl'))
    const desc = one(table, 'stsd')
    video(desc.length >= 8 && desc.readUInt32BE(4) === 1)
    const entries = boxes(desc, 8)
    video(entries.length === 1 && entries[0].data.length >= 8 && entries[0].data.readUInt16BE(6) === 1)
    const { type, data } = entries[0]
    if (handler === 'vide') {
      videos++
      video(
        seconds >= 0.5 &&
          seconds <= 1200 &&
          ['avc1', 'avc3'].includes(type) &&
          data.length >= 78 &&
          data.readUInt16BE(24) &&
          data.readUInt16BE(26),
      )
      const config = one(boxes(data, 78), 'avcC')
      sampleTables(table, mdat, h264Samples(config, bytes))
    } else {
      video(handler === 'soun' && type === 'mp4a' && data.length >= 28 && seconds > 0)
      aac(one(boxes(data, 28), 'esds'))
      sampleTables(table, mdat)
    }
  }
  video(videos === 1)
}
