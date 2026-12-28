import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { KEYBOARD_BEZIER, KEYBOARD_MS, keyboardEase } from './keyboardCurve.js'

const css = readFileSync(new URL('../styles/keyboard.css', import.meta.url), 'utf8')

test('the CSS and JS copies of the keyboard curve are the same', () => {
  const seconds = css.match(/--keyboard-anim-duration:\s*([\d.]+)s;/)[1]
  const bezier = css.match(/--keyboard-anim-ease:\s*cubic-bezier\(([^)]+)\);/)[1]
  assert.equal(Math.round(Number(seconds) * 1000), KEYBOARD_MS)
  assert.deepEqual(bezier.split(',').map(Number), KEYBOARD_BEZIER)
})

test('it follows the keyboard measured on the phone', () => {
  // Seconds from the start, share of the way up.
  const measured = [
    [0.046, 0.394],
    [0.079, 0.619],
    [0.113, 0.771],
    [0.146, 0.876],
    [0.196, 0.947],
    [0.246, 0.981],
  ]
  for (const [s, share] of measured) {
    assert.ok(Math.abs(keyboardEase((s * 1000) / KEYBOARD_MS) - share) < 0.03, `at ${s}s`)
  }
})
