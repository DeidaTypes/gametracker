import assert from 'node:assert/strict'
import test from 'node:test'
import { THEMES as preview } from '../../src/styles/themePreview.js'
import { THEMES, themeColors } from './themes.js'

const TEXT = { dark: '#f0f3fa', light: '#1b1f2a' }

function muted(text) {
  const n = Number.parseInt(text.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, 0.66)`
}

test('every theme id and color equals src/styles/themePreview.js', () => {
  const ids = Object.keys(preview)
  assert.equal(ids.length, 16)
  assert.deepEqual(Object.keys(THEMES), ids)
  assert.equal(Object.isFrozen(THEMES), true)

  for (const id of ids) {
    const source = preview[id]
    const copy = THEMES[id]
    assert.equal(Object.isFrozen(copy), true, id)
    assert.deepEqual(Object.keys(copy).sort(), ['base', 'mode', 'primary', 'surface'])
    assert.equal(copy.mode, source.mode, id)
    assert.equal(copy.base, source.base, id)
    assert.equal(copy.surface, source.surface, id)
    assert.equal(copy.primary, source.primary, id)

    const colors = themeColors(id)
    assert.equal(colors.base, source.base, id)
    assert.equal(colors.surface, source.surface, id)
    assert.equal(colors.primary, source.primary, id)
    const text = TEXT[source.mode]
    assert.equal(colors.text, text, id)
    assert.equal(colors.muted, muted(text), id)
  }
})

test('unknown theme id gives navy', () => {
  const navy = themeColors('navy')
  for (const id of ['nope', 'nonsense', '', 'PINK', 'constructor', undefined, null]) {
    assert.deepEqual(themeColors(id), navy, String(id))
  }
  assert.equal(navy.base, preview.navy.base)
  assert.equal(navy.surface, preview.navy.surface)
  assert.equal(navy.primary, preview.navy.primary)
  assert.equal(navy.text, '#f0f3fa')
  assert.equal(navy.muted, 'rgba(240, 243, 250, 0.66)')
})
