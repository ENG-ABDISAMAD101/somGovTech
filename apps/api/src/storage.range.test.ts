import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseBytesRange } from './storage'

describe('parseBytesRange', () => {
  it('parses open-ended and closed ranges', () => {
    assert.deepEqual(parseBytesRange('bytes=0-1023', 5000), { start: 0, end: 1023 })
    assert.deepEqual(parseBytesRange('bytes=100-', 5000), { start: 100, end: 4999 })
    assert.deepEqual(parseBytesRange('bytes=-500', 5000), { start: 4500, end: 4999 })
  })

  it('rejects invalid ranges', () => {
    assert.equal(parseBytesRange('bytes=9000-9010', 5000), null)
    assert.equal(parseBytesRange('bytes=abc', 5000), null)
    assert.equal(parseBytesRange(undefined, 5000), null)
  })
})
