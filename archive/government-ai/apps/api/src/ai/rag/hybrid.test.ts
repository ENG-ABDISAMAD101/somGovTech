import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

function rrfMerge(lists: Array<Array<{ id: string }>>, limit: number, k = 60) {
  const scores = new Map<string, number>()
  for (const list of lists) {
    list.forEach((chunk, index) => {
      scores.set(chunk.id, (scores.get(chunk.id) || 0) + 1 / (k + index + 1))
    })
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]) => id)
}

describe('RRF hybrid merge', () => {
  it('boosts documents that appear in both lists', () => {
    const vector = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    const keyword = [{ id: 'c' }, { id: 'a' }, { id: 'd' }]
    const merged = rrfMerge([vector, keyword], 3)
    assert.equal(merged[0], 'a')
    assert.ok(merged.includes('c'))
  })
})
