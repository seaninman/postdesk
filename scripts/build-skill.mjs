// Only package the reviewed, portable instructions. No local config or credentials.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { zipSync } from 'fflate'
const file = 'postdesk/SKILL.md'
const skill = readFileSync(new URL('../skills/' + file, import.meta.url))
const assets = new URL('../dist/assets/', import.meta.url)
mkdirSync(assets, { recursive: true })
writeFileSync(
  new URL('postdesk-skill.zip', assets),
  zipSync({ [file]: skill }, { mtime: new Date(2000, 0, 1) }),
)
