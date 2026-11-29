import assert from 'node:assert/strict'
import test from 'node:test'
import { matrix, versionHistory } from './built-in-type-support.mjs'

const history = { package: 'airalogy', since: { Old: '1.0.0', Retired: '1.1.0' } }
const types = { New: { storage_kind: 'scalar', type: 'string', enum: ['A|B', '<X>'] }, Old: { storage_kind: 'scalar', type: 'string' } }

test('a feature renders pending types in both languages without guessing the release', () => {
  assert.match(matrix(types, history, 'en'), /A&#124;B.*&lt;X&gt;.*Unreleased/)
  assert.match(matrix(types, history, 'zh'), /未发布/)
  assert.doesNotMatch(matrix(types, history, 'en'), /Retired/)
})

test('only the first owning-package bump stamps a type, retaining the history of retired types', () => {
  assert.throws(() => versionHistory(history, '1.3.0', '1.3.0', Object.keys(types)), /changeset/)
  const next = versionHistory(history, '1.3.0', '1.4.0', Object.keys(types))
  assert.deepEqual(next.since, { New: '1.4.0', Old: '1.0.0', Retired: '1.1.0' })
  assert.deepEqual(versionHistory(next, '1.4.0', '1.4.0', ['Retired', 'Old', 'New']), next)
  assert.equal(versionHistory(next, '1.4.0', '1.4.1', ['Retired']).since.Retired, '1.1.0')
  assert.match(matrix(types, next, 'zh'), /pypi.org\/project\/airalogy\/1\.4\.0/)
})

test('an independent Python release needs no history edit when the registry has no additions', () => {
  assert.deepEqual(versionHistory(history, '1.4.0', '1.5.0', ['Old']), history)
})
