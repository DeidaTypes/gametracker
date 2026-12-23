/*
 * Link-preview colors. Source: src/styles/themePreview.js.
 * mode, base, surface and primary are copied from that file. The website
 * does not import the app. text and muted are derived here.
 */

function theme(mode, base, surface, primary) {
  return Object.freeze({ mode, base, surface, primary })
}

export const THEMES = Object.freeze({
  navy: theme('dark', '#080f2e', '#131b4c', '#3172da'),
  black: theme('dark', '#040405', '#121214', '#456cdd'),
  forest: theme('dark', '#061811', '#11271d', '#32a87a'),
  purple: theme('dark', '#16072b', '#231240', '#7252e3'),
  ocean: theme('dark', '#09191c', '#11282d', '#35abbb'),
  arcade: theme('dark', '#05061a', '#101234', '#e94e91'),
  volt: theme('dark', '#0b1007', '#191d0a', '#afdf3a'),
  cherry: theme('dark', '#1d0410', '#300d1e', '#eb6185'),
  light: theme('light', '#e7ebf2', '#fafafa', '#2362ed'),
  sky: theme('light', '#c3d7ec', '#d2e1f0', '#1c64ca'),
  pink: theme('light', '#ebc7d3', '#f0d5de', '#c92b62'),
  cream: theme('light', '#ebe5d7', '#f1ece1', '#1a5b96'),
  lavender: theme('light', '#dcd5ed', '#e5dff2', '#6d34e6'),
  sage: theme('light', '#ceddc6', '#dae6d4', '#216d40'),
  lemonade: theme('light', '#f0e58e', '#f3eca6', '#3a26c8'),
  paper: theme('light', '#ececea', '#fafafa', '#212121'),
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
