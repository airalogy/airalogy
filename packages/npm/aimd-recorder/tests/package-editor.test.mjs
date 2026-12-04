import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

test('built Recorder consumes the installed visual editor and its shared Milkdown plugins', () => {
  const dist = new URL('../dist/', import.meta.url)
  const imports = new Set()
  for (const file of readdirSync(dist).filter(name => name.endsWith('.js'))) {
    const source = readFileSync(new URL(file, dist), 'utf8')
    for (const match of source.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)) imports.add(match[1])
  }
  for (const entry of ['@airalogy/aimd-editor/vue', '@airalogy/aimd-editor/authoring', '@milkdown/kit/utils']) {
    assert.ok(imports.has(entry), `Recorder must load ${entry} from the installed dependency`)
  }
})
