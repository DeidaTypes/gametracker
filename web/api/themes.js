/*
 * Link-preview colors. Source: src/styles/themePreview.js.
 * mode, base, surface and primary are copied from that file. The website
 * does not import the app. text and muted are derived here.
 */

function theme(mode, base, surface, primary) {
  return Object.freeze({ mode, base, surface, primary })
}

export const THEMES = Object.freeze({
  navy: theme('dark', '#060b38', '#101062', '#3381fe'),
  black: theme('dark', '#000000', '#0f0f11', '#4b78fe'),
  forest: theme('dark', '#001910', '#032a1c', '#0db37d'),
  purple: theme('dark', '#190034', '#280252', '#7b4ffe'),
  ocean: theme('dark', '#021a1e', '#002b33', '#0eb5c8'),
  arcade: theme('dark', '#050421', '#100b44', '#fe4399'),
  volt: theme('dark', '#0a1104', '#191f01', '#c6ff2e'),
  cherry: theme('dark', '#220011', '#3a0120', '#ff5c8a'),
  light: theme('light', '#edf2fd', '#ffffff', '#135cfe'),
  sky: theme('light', '#c2dffe', '#d1e7fe', '#0061d7'),
  pink: theme('light', '#fec8da', '#fed6e3', '#d20660'),
  cream: theme('light', '#f5ecd7', '#f8f1e1', '#035a9e'),
  lavender: theme('light', '#e5dafd', '#ece3fe', '#701af7'),
  sage: theme('light', '#d1e7c4', '#dcedd3', '#0b6f3c'),
  lemonade: theme('light', '#feed5e', '#fef286', '#3c07d8'),
  paper: theme('light', '#f4f3f0', '#ffffff', '#1a1a1a'),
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
