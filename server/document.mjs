import { Buffer } from 'node:buffer'
import { check } from './core.mjs'

// A file signature and a few exclusions are not a PDF parser or a malware
// scan. Serve as attachment only and never render the bytes under our origin.
export function documentUpload({ mime, base64, alt }) {
  check(
    mime === 'application/pdf' && typeof base64 === 'string' && base64.length <= 6666668,
    'Use a PDF up to 5 MB.',
  )
  check(
    typeof alt === 'string' && alt.trim() && alt.length <= 200 && !/[\x00-\x1F\x7F]/.test(alt),
    'Give the document a title of 1 to 200 characters.',
  )
  const bytes = Buffer.from(base64, 'base64')
  check(bytes.length <= 5000000 && bytes.toString('base64') === base64, 'Invalid PDF encoding or size.')
  const content = bytes.toString('latin1')
  const xref = /\bstartxref\s+(\d+)\s+%%EOF\s*$/.exec(content.slice(-1024))
  const offset = Number(xref?.[1])
  check(
    /^%PDF-(1\.[0-7]|2\.0)[\n\r]/.test(content) &&
      offset > 0 &&
      offset < bytes.length &&
      /^(?:xref\b|\d+\s+\d+\s+obj\b)/.test(content.slice(offset, offset + 128)),
    'Invalid or incomplete PDF.',
  )
  check(
    !/\/(Encrypt|JavaScript|JS|Launch|EmbeddedFile|RichMedia|XFA)\b/.test(content),
    'Use a PDF without encryption, scripts or embedded files.',
  )
  return { mime, alt: alt.trim(), bytes }
}
