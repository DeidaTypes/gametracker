import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { groupRuns, pulseDayBuckets } from './pulseShape.js'

// Synthetic fixtures: only the fields the shaper reads (kind, item.type,
// item.id, item.createdAt, item.author.id, item.pulsePage, item.game).

const HOUR = 60 * 60 * 1000
const NOW = new Date(2026, 11, 4, 15, 0, 0) // Dec 4 2026, 3pm local

const at = (hoursAgo) => new Date(NOW.getTime() - hoursAgo * HOUR).toISOString()

let seq = 0
function started(author, hoursAgo, extra = {}) {
  seq += 1
  return {
    kind: 'started',
    item: { id: `s${seq}`, type: 'started', author: { id: author }, createdAt: at(hoursAgo), game: { id: seq }, ...extra },
  }
}
function backlog(author, hoursAgo, extra = {}) {
  seq += 1
  return {
    kind: 'compact',
    item: { id: `b${seq}`, type: 'backlogged', author: { id: author }, createdAt: at(hoursAgo), game: { id: seq }, ...extra },
  }
}
function review(hoursAgo) {
  seq += 1
  return { kind: 'review', item: { id: `r${seq}`, type: 'reviewed', author: { id: 'x' }, createdAt: at(hoursAgo) } }
}

const RUNS = [
  { name: 'startedRun', make: started, runKind: 'startedRun', lone: 'started' },
  { name: 'backlogRun', make: backlog, runKind: 'backlogRun', lone: 'compact' },
]

for (const { name, make, runKind, lone } of RUNS) {
  describe(`groupRuns: ${name}`, () => {
    it('folds two in a row by one author, newest first', () => {
      const a = make('A', 1)
      const b = make('A', 2)
      const out = groupRuns([a, b])
      assert.equal(out.length, 1)
      assert.equal(out[0].kind, runKind)
      assert.deepEqual(out[0].items.map((it) => it.id), [a.item.id, b.item.id])
    })

    it('does not fold different authors', () => {
      const out = groupRuns([make('A', 1), make('B', 2)])
      assert.deepEqual(out.map((e) => e.kind), [lone, lone])
    })

    it('does not fold when the gap is over 24h', () => {
      const out = groupRuns([make('A', 1), make('A', 26)])
      assert.deepEqual(out.map((e) => e.kind), [lone, lone])
    })

    it('does not fold across pulsePage', () => {
      const out = groupRuns([make('A', 1, { pulsePage: 'first' }), make('A', 2, { pulsePage: '2026-12-01T00:00:00.000Z' })])
      assert.deepEqual(out.map((e) => e.kind), [lone, lone])
    })
  })
}

describe('groupRuns: mixing', () => {
  it('a start and a Backlog add stay separate', () => {
    const out = groupRuns([started('A', 1), backlog('A', 2)])
    assert.deepEqual(out.map((e) => e.kind), ['started', 'compact'])
  })

  it('runs of each type fold on their own, and other entries pass through in place', () => {
    const out = groupRuns([backlog('A', 1), backlog('A', 2), review(3), started('A', 4), started('A', 5)])
    assert.deepEqual(out.map((e) => e.kind), ['backlogRun', 'review', 'startedRun'])
  })

  it('a lone entry comes back as the same object', () => {
    const lone = backlog('A', 1)
    assert.equal(groupRuns([lone])[0], lone)
  })

  it('a Backlog add with no game is never folded', () => {
    const out = groupRuns([backlog('A', 1, { game: null }), backlog('A', 2)])
    assert.deepEqual(out.map((e) => e.kind), ['compact', 'compact'])
  })

  it('handles null and empty input', () => {
    assert.deepEqual(groupRuns(null), [])
    assert.deepEqual(groupRuns([]), [])
  })
})

describe('pulseDayBuckets', () => {
  it('one of each, in order, with labels', () => {
    const today = review(1)
    const week = review(24 * 3)
    const earlier = review(24 * 20)
    const out = pulseDayBuckets([today, week, earlier], NOW)
    assert.deepEqual(out.map((b) => [b.key, b.label, b.entries.length]), [
      ['today', 'Today', 1],
      ['week', 'This week', 1],
      ['earlier', 'Earlier', 1],
    ])
  })

  it('leaves empty buckets out', () => {
    const out = pulseDayBuckets([review(1), review(24 * 20)], NOW)
    assert.deepEqual(out.map((b) => b.key), ['today', 'earlier'])
    assert.deepEqual(pulseDayBuckets([], NOW), [])
  })

  it('today is the same local calendar day, not the last 24 hours', () => {
    // 3pm now: 16h ago is 11pm yesterday.
    const out = pulseDayBuckets([review(2), review(16)], NOW)
    assert.deepEqual(out.map((b) => b.key), ['today', 'week'])
  })

  it('reads the time from items[0] (runs) and members[0] (clusters)', () => {
    const run = { kind: 'startedRun', items: [{ id: 'a', createdAt: at(1) }] }
    const cluster = { kind: 'cluster', members: [{ id: 'm', createdAt: at(24 * 3) }], item: undefined }
    const out = pulseDayBuckets([run, cluster], NOW)
    assert.deepEqual(out.map((b) => b.key), ['today', 'week'])
  })

  it('an out-of-order newer entry stays in the current bucket', () => {
    const first = review(24 * 3)
    const newer = review(1)
    const out = pulseDayBuckets([first, newer], NOW)
    assert.equal(out.length, 1)
    assert.equal(out[0].key, 'week')
    assert.deepEqual(out[0].entries, [first, newer])
  })

  it('never repeats a label', () => {
    const list = [review(1), review(24 * 3), review(2), review(24 * 20), review(24 * 4), review(24 * 30)]
    const keys = pulseDayBuckets(list, NOW).map((b) => b.key)
    assert.deepEqual(keys, ['today', 'week', 'earlier'])
  })

  it('an invalid or missing date goes to Earlier', () => {
    const bad = { kind: 'compact', item: { id: 'x', createdAt: 'not a date' } }
    const none = { kind: 'compact', item: { id: 'y' } }
    assert.deepEqual(pulseDayBuckets([bad], NOW).map((b) => b.key), ['earlier'])
    assert.deepEqual(pulseDayBuckets([none], NOW).map((b) => b.key), ['earlier'])
  })

  it('a time slightly ahead of now (clock skew) counts as today', () => {
    const skewed = { kind: 'compact', item: { id: 'z', createdAt: new Date(NOW.getTime() + 5000).toISOString() } }
    assert.deepEqual(pulseDayBuckets([skewed, review(1)], NOW).map((b) => b.key), ['today'])
  })
})

describe('groupRuns: finishedRun', () => {
  const finished = (author, hoursAgo, extra = {}, kind = 'finished') => ({
    ...started(author, hoursAgo, { type: 'finished', ...extra }),
    kind,
  })

  it('folds unrated finishes, yours included', () => {
    const out = groupRuns([finished('A', 1), finished('A', 2), finished('me', 3, {}, 'own'), finished('me', 4, {}, 'own')])
    assert.deepEqual(out.map((e) => [e.kind, e.items.length]), [['finishedRun', 2], ['finishedRun', 2]])
  })

  it('leaves a rated finish on its own card', () => {
    const out = groupRuns([finished('A', 1), finished('A', 2, { rating: 4 }), finished('A', 3)])
    assert.deepEqual(out.map((e) => e.kind), ['finished', 'finished', 'finished'])
  })

  it('never hides a finish people commented on, but lets it lead', () => {
    const lead = groupRuns([finished('A', 1, { commentCount: 2 }), finished('A', 2)])
    assert.equal(lead.length, 1)
    const joiner = groupRuns([finished('A', 1), finished('A', 2, { commentCount: 2 }), finished('A', 3)])
    assert.deepEqual(joiner.map((e) => e.kind), ['finished', 'finishedRun'])
  })

  it('does not mix with starts', () => {
    const out = groupRuns([finished('A', 1), started('A', 2)])
    assert.deepEqual(out.map((e) => e.kind), ['finished', 'started'])
  })
})
