import { test } from 'node:test'
import assert from 'node:assert/strict'
import { publicReplies } from '../server/reply-preview.mjs'

const sample = {
  url: 'https://x.com/author/status/1234',
  author_name: 'Author',
  html: '<blockquote><p lang="en">One &amp; two<br><a href="https://example.org">three</a> &#x26; &#39; &lt;b&gt;</p>footer</blockquote><script>bad()</script>',
  cache_age: '3600',
}
test('public previews send only the ID, parse as plain text and expire within 15 minutes', async (t) => {
  let calls = 0
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const read = publicReplies(async (url, opts) => {
    calls++
    assert.equal(url.origin + url.pathname, 'https://publish.x.com/oembed')
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      url: 'https://x.com/i/status/1234',
      omit_script: 'true',
      hide_thread: 'true',
      dnt: 'true',
    })
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.credentials, 'omit')
    assert.ok(!opts.headers && !opts.body)
    return Response.json(sample)
  })
  const expected = { id: '1234', handle: '@author', name: 'Author', text: "One & two\nthree & ' <b>" }
  assert.deepEqual(await read('1234'), expected)
  assert.deepEqual(await read('1234'), expected)
  assert.equal(calls, 1)
  t.mock.timers.tick(900001)
  assert.deepEqual(await read('1234'), expected)
  assert.equal(calls, 2)
})
test('unavailable, malformed and mismatched originals do not leak content or block retry', async () => {
  const responses = [
    new Response(null, { status: 404 }),
    new Response('oops'),
    Response.json({ ...sample, url: 'https://x.com/author/status/1235' }),
    Response.json({ ...sample, html: '<script>bad()</script>' }),
    Response.json({ ...sample, html: '<p>' + 'x'.repeat(130000) + '</p>' }),
    Response.json(sample),
  ]
  const read = publicReplies(async () => responses.shift())
  assert.equal(await read('https://example.org'), null)
  for (let i = 0; i < 5; i++) assert.equal(await read('1234'), null)
  assert.equal((await read('1234')).handle, '@author')
})
