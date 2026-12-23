// Shared by the editor, approval dialog and X API. Only recognize the block
// syntax documented in the editor. No raw HTML or network calls during preview.
const blockTypes = {
  '#': 'header-one',
  '##': 'header-two',
  '>': 'blockquote',
  '-': 'unordered-list-item',
}

export function articleContent(body) {
  const entities = []
  const blocks = body.split(/\r\n?|\n/).map((line) => {
    const marker = /^(#{1,2}|>|-|\d+\.) /.exec(line)
    if (marker)
      return {
        type: blockTypes[marker[1]] || 'ordered-list-item',
        text: line.slice(marker[0].length),
      }
    const embed =
      /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/(?:i\/web|\w{1,15})\/status\/(\d{1,19})\/?$/.exec(line)
    if (!embed) return { type: 'unstyled', text: line }
    const key = entities.length
    entities.push({
      key: String(key),
      value: { type: 'post', mutability: 'immutable', data: { post_id: embed[1] } },
    })
    return { type: 'atomic', text: ' ', entity_ranges: [{ offset: 0, length: 1, key }] }
  })
  return { blocks, entities }
}
