/**
 * Colors for an offscreen share picture.
 *
 * The card is rasterised outside the page, so it cannot read :root.
 * shareThemeVars() is applied as inline custom properties on the card.
 * Theme roles come from themePreview. The two inks below are the only
 * color literals in this path: dark pictures use the light ink, light
 * pictures use the dark ink. Muted and line are that ink at 66% and 12%.
 */

import { THEMES } from '../styles/themePreview'
import { getThemeSettings, resolveThemeId } from '../services/themeService'

const INK_DARK = '#f0f3fa'
const INK_LIGHT = '#1b1f2a'

function inkAt(ink, percent) {
  return `color-mix(in srgb, ${ink} ${percent}%, transparent)`
}

/**
 * CSS variables for the card root. An unknown id is Navy.
 * @param {string} themeId
 * @returns {Record<string, string>}
 */
export function shareThemeVars(themeId) {
  const theme = THEMES[themeId] || THEMES.navy
  const ink = theme.mode === 'light' ? INK_LIGHT : INK_DARK
  return {
    '--share-bg': theme.base,
    '--share-surface': theme.surface,
    '--share-primary': theme.primary,
    '--share-review': theme.review,
    '--share-journal': theme.journal,
    '--share-text': ink,
    '--share-muted': inkAt(ink, 66),
    '--share-line': inkAt(ink, 12),
  }
}

/**
 * The theme id actually on screen. Match iPhone resolves to the light or
 * dark pick (the attribute applyTheme writes), never the word "system".
 * Anything unknown is Navy.
 */
export function currentShareTheme() {
  try {
    const painted = document.documentElement?.getAttribute('data-app-theme')
    if (painted && THEMES[painted]) return painted
  } catch {
    // No document. Fall through to the saved settings.
  }
  let prefersDark = true
  try {
    prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  } catch {
    prefersDark = true
  }
  try {
    const id = resolveThemeId(getThemeSettings(), prefersDark)
    return THEMES[id] ? id : 'navy'
  } catch {
    return 'navy'
  }
}
