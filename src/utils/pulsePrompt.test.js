import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { pulsePrompt, talkPreview } from './pulsePrompt.js'

const item = (extra = {}) => ({ id: '1', type: 'finished', isOwn: false, ...extra })

describe('pulsePrompt', () => {
  it('asks about the rating, with the right plural', () => {
    assert.equal(pulsePrompt({ kind: 'review', item: item({ rating: 4 }) }), 'Agree with 4 stars?')
    assert.equal(pulsePrompt({ kind: 'review', item: item({ rating: 4.5 }) }), 'Agree with 4.5 stars?')
    assert.equal(pulsePrompt({ kind: 'rated', item: item({ rating: 1 }) }), 'Agree with 1 star?')
  })
  it('never asks what to play next about finished games', () => {
    const seen = new Set()
    for (let i = 0; i < 60; i += 1) {
      const entry = { kind: 'finishedRun', items: [item({ id: `run-${i}` }), item()] }
      const text = pulsePrompt(entry)
      assert.equal(text, pulsePrompt(entry))
      assert.doesNotMatch(text, /first|next|should/i)
      seen.add(text)
    }
    assert.equal(seen.size, 3)
  })
  it('never prints a missing rating', () => {
    for (const rating of [null, undefined, 0, 'x']) {
      assert.equal(pulsePrompt({ kind: 'review', item: item({ rating }) }), 'What did you think of it?')
      assert.equal(pulsePrompt({ kind: 'finished', item: item({ rating }) }), 'Worth playing?')
    }
  })
  it('speaks to the author on their own posts', () => {
    const kinds = ['review', 'rated', 'own', 'started', 'list', 'post']
    for (const kind of kinds) {
      const mine = pulsePrompt({ kind, item: item({ isOwn: true, rating: 4 }) })
      const theirs = pulsePrompt({ kind, item: item({ rating: 4 }) })
      assert.notEqual(mine, theirs)
    }
  })
  it('reads grouped entries and never throws', () => {
    assert.equal(pulsePrompt(null), 'Say something')
    assert.equal(pulsePrompt({ kind: 'new-kind', item: item() }), 'Say something')
    assert.equal(pulsePrompt({ kind: 'list' }), 'Say something')
  })
})

describe('talkPreview', () => {
  it('takes spoilers out, closed or not', () => {
    assert.equal(talkPreview('Wow [spoiler]he dies[/spoiler] ok'), 'Wow (spoiler) ok')
    assert.equal(talkPreview('Wow [SPOILER]he dies'), 'Wow (spoiler)')
  })
  it('is one line, capped, and null when empty', () => {
    assert.equal(talkPreview('a\n\n b'), 'a b')
    assert.equal(talkPreview('  '), null)
    assert.ok(talkPreview('x'.repeat(500)).length <= 141)
  })
})
