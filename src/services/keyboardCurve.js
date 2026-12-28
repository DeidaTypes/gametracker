/**
 * The keyboard's motion, for the few things that have to be moved from JS
 * (scrolling). Same numbers as --keyboard-anim-duration and --keyboard-anim-ease
 * in styles/keyboard.css; keyboardCurve.test.js keeps them equal.
 */
export const KEYBOARD_MS = 370
export const KEYBOARD_BEZIER = [0.29, 0.99, 0.39, 0.985]

export function keyboardEase(x) {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const [x1, y1, x2, y2] = KEYBOARD_BEZIER
  const at = (t, a, b) => 3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3
  let lo = 0
  let hi = 1
  let t = x
  for (let i = 0; i < 18; i += 1) {
    if (at(t, x1, x2) < x) lo = t
    else hi = t
    t = (lo + hi) / 2
  }
  return at(t, y1, y2)
}
