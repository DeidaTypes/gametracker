/*
 * Link-preview colors. Source: src/styles/themePreview.js.
 * mode, base, surface and primary are copied from that file. The website
 * does not import the app. text and muted are derived here.
 */

function theme(mode, base, surface, primary) {
  return Object.freeze({ mode, base, surface, primary })
}

export const THEMES = Object.freeze({
  navy: theme('dark', '#0a0f1f', '#131a35', '#3b82f6'),
  black: theme('dark', '#000000', '#0f0f11', '#4a78ff'),
  forest: theme('dark', '#08140f', '#0f2119', '#22b07d'),
  purple: theme('dark', '#110a1d', '#1c1230', '#7a55f5'),
  ocean: theme('dark', '#061619', '#0c2328', '#1fb5c7'),
  arcade: theme('dark', '#05060f', '#0e1022', '#ff2d95'),
  volt: theme('dark', '#0b0c0a', '#15170f', '#c6ff2e'),
  cherry: theme('dark', '#15070d', '#231018', '#ff5c8a'),
  light: theme('light', '#f4f6fa', '#ffffff', '#2563eb'),
  sky: theme('light', '#cfe2f6', '#eaf3fd', '#1a64cc'),
  pink: theme('light', '#f5d3de', '#fcecf1', '#c92a62'),
  cream: theme('light', '#e8dcc2', '#f7efdf', '#2c5b8a'),
  lavender: theme('light', '#e7e1f5', '#f6f3fc', '#6a45d1'),
  sage: theme('light', '#dde6d8', '#f1f6ee', '#2f6b45'),
  lemonade: theme('light', '#faf1a2', '#fffae0', '#3a33b8'),
  paper: theme('light', '#f3f1ec', '#ffffff', '#1a1a1a'),
})

const TEXT = { dark: '#f0f3fa', light: '#1b1f2a' }

function muted(text) {
  const n = Number.parseInt(text.slice(1), 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return `rgba(${r}, ${g}, ${b}, 0.66)`
}

/** @returns {{ base: string, surface: string, primary: string, text: string, muted: string }} */
export function themeColors(id) {
  const known = id && Object.prototype.hasOwnProperty.call(THEMES, id) ? THEMES[id] : THEMES.navy
  const text = known.mode === 'light' ? TEXT.light : TEXT.dark
  return {
    base: known.base,
    surface: known.surface,
    primary: known.primary,
    text,
    muted: muted(text),
  }
}
