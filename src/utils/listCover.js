/**
 * List covers: the one contract shared by the renderer (ListArt), the list
 * service and the cover editor.
 *
 * public.lists.cover (jsonb, null = automatic), version 1, nothing else
 * allowed in it:
 *   { v: 1,
 *     layout: 'stack' | 'spot' | 'shelf' | 'grid' | 'wall' | 'photo',
 *     games:  [igdb game id, ...]   ordered, first = lead
 *     text:   { style: 'none' | 'corner' | 'big' | 'stacked' | 'echo' | 'outline',
 *               pos: 'top' | 'mid' | 'bot' },
 *     bg:     { kind: 'art' } | { kind: 'color', a } | { kind: 'grad', a, b },
 *     effect: 'none' | 'glow' | 'mono' | 'grain' }
 *
 * A color is a palette id ('swatch:1'..'swatch:12', the --cover-swatch-*
 * tokens in theme.css) or '#rrggbb' sampled from the lead game's cover
 * (getGameSwatches). The words themselves live in cover_text (40 max) and
 * cover_subtext (24 max), not in the json.
 */

export const COVER_VERSION = 1
export const COVER_TEXT_MAX = 40
export const COVER_SUBTEXT_MAX = 24

export const COVER_LAYOUTS = ['stack', 'spot', 'shelf', 'grid', 'wall', 'photo']
export const COVER_TEXT_STYLES = ['none', 'corner', 'big', 'stacked', 'echo', 'outline']
export const COVER_TEXT_POSITIONS = ['top', 'mid', 'bot']
export const COVER_BG_KINDS = ['art', 'color', 'grad']
export const COVER_EFFECTS = ['none', 'glow', 'mono', 'grain']

/** Games each layout draws. Shelf takes 3 to 5; Stack draws what it has, up to 3. */
export const LAYOUT_GAMES = {
  stack: { min: 1, max: 3 },
  spot: { min: 1, max: 1 },
  shelf: { min: 3, max: 5 },
  grid: { min: 4, max: 4 },
  wall: { min: 6, max: 6 },
  photo: { min: 0, max: 0 },
}

const MAX_COVER_GAMES = 6

export const PALETTE_IDS = Array.from({ length: 12 }, (_, i) => `swatch:${i + 1}`)

/**
 * Relative luminance of each palette swatch (same weighting as
 * hexLuminance), so ink can be picked without the hex living here.
 * Only 11 and 12 are over LIGHT_LUMINANCE.
 */
const SWATCH_LUMINANCE = {
  'swatch:1': 0.365,
  'swatch:2': 0.313,
  'swatch:3': 0.3,
  'swatch:4': 0.25,
  'swatch:5': 0.328,
  'swatch:6': 0.555,
  'swatch:7': 0.51,
  'swatch:8': 0.397,
  'swatch:9': 0.199,
  'swatch:10': 0.059,
  'swatch:11': 0.891,
  'swatch:12': 0.766,
}

const LIGHT_LUMINANCE = 0.62
const HEX_COLOR = /^#[0-9a-f]{6}$/i

const isPlainObject = (value) =>
  value != null && typeof value === 'object' && !Array.isArray(value)

const hasExactKeys = (obj, keys) => {
  const own = Object.keys(obj)
  return own.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(obj, k))
}

const isSwatch = (value) =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(SWATCH_LUMINANCE, value)

export function isCoverColor(value) {
  return isSwatch(value) || (typeof value === 'string' && HEX_COLOR.test(value))
}

function normalizeColor(value) {
  return HEX_COLOR.test(value) ? value.toLowerCase() : value
}

/** CSS value for a cover color: a swatch token, or the sampled hex as stored. */
export function coverColorCss(color) {
  if (isSwatch(color)) return `var(--cover-${color.replace(':', '-')})`
  return typeof color === 'string' && HEX_COLOR.test(color) ? color : null
}

function hexLuminance(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255
  const g = parseInt(hex.slice(3, 5), 16) / 255
  const b = parseInt(hex.slice(5, 7), 16) / 255
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function colorLuminance(color) {
  if (isSwatch(color)) return SWATCH_LUMINANCE[color]
  return typeof color === 'string' && HEX_COLOR.test(color) ? hexLuminance(color) : 0
}

/** 'light' ink (--cover-ink-light) unless the background itself is light. */
export function inkFor(bg) {
  if (!bg || bg.kind === 'art') return 'light'
  if (bg.kind === 'color') return colorLuminance(bg.a) > LIGHT_LUMINANCE ? 'dark' : 'light'
  if (bg.kind === 'grad') {
    return (colorLuminance(bg.a) + colorLuminance(bg.b)) / 2 > LIGHT_LUMINANCE ? 'dark' : 'light'
  }
  return 'light'
}

function sanitizeGames(games) {
  if (!Array.isArray(games) || games.length > MAX_COVER_GAMES) return null
  const out = []
  for (const raw of games) {
    const id = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw
    if (!Number.isSafeInteger(id) || id <= 0) return null
    if (!out.includes(id)) out.push(id)
  }
  return out
}

function sanitizeText(text) {
  if (!isPlainObject(text) || !hasExactKeys(text, ['style', 'pos'])) return null
  if (!COVER_TEXT_STYLES.includes(text.style) || !COVER_TEXT_POSITIONS.includes(text.pos)) return null
  return { style: text.style, pos: text.pos }
}

function sanitizeBg(bg) {
  if (!isPlainObject(bg)) return null
  if (bg.kind === 'art' && hasExactKeys(bg, ['kind'])) return { kind: 'art' }
  if (bg.kind === 'color' && hasExactKeys(bg, ['kind', 'a']) && isCoverColor(bg.a)) {
    return { kind: 'color', a: normalizeColor(bg.a) }
  }
  if (bg.kind === 'grad' && hasExactKeys(bg, ['kind', 'a', 'b']) && isCoverColor(bg.a) && isCoverColor(bg.b)) {
    return { kind: 'grad', a: normalizeColor(bg.a), b: normalizeColor(bg.b) }
  }
  return null
}

/** Whitelists a v1 cover object. Anything unknown or malformed -> null (automatic). */
function sanitizeCover(cover) {
  if (!isPlainObject(cover)) return null
  if (!hasExactKeys(cover, ['v', 'layout', 'games', 'text', 'bg', 'effect'])) return null
  if (cover.v !== COVER_VERSION) return null
  if (!COVER_LAYOUTS.includes(cover.layout)) return null
  if (!COVER_EFFECTS.includes(cover.effect)) return null
  const games = sanitizeGames(cover.games)
  const text = sanitizeText(cover.text)
  const bg = sanitizeBg(cover.bg)
  if (!games || !text || !bg) return null
  return { v: COVER_VERSION, layout: cover.layout, games, text, bg, effect: cover.effect }
}

/** The cover stored on a lists row, validated. Null means the automatic cover. */
export function parseCover(row) {
  let raw = row?.cover
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return null
    }
  }
  return sanitizeCover(raw)
}

/** The cover fields every normalized list carries (cover null = automatic). */
export function rowToCoverFields(row) {
  return {
    cover: parseCover(row),
    coverText: row?.cover_text || '',
    coverSubtext: row?.cover_subtext || '',
  }
}

/** The json to write to lists.cover for an editor draft (null = automatic). */
export function serializeCover(draft) {
  if (!draft) return null
  return sanitizeCover({ ...draft, v: COVER_VERSION })
}

function listGames(list) {
  const games = Array.isArray(list?.games) ? list.games : list?.previewGames || []
  const seen = new Set()
  const out = []
  for (const game of games) {
    const id = Number(game?.id)
    if (!Number.isSafeInteger(id) || seen.has(id) || !game?.image) continue
    seen.add(id)
    out.push({ id, image: game.image, title: game.title || '' })
  }
  return out
}

/** Automatic cover: Stack, first three games in list order, game light, no words, no effect. */
export function autoCover(list) {
  return {
    v: COVER_VERSION,
    layout: 'stack',
    games: listGames(list).slice(0, LAYOUT_GAMES.stack.max).map((g) => g.id),
    text: { style: 'none', pos: 'bot' },
    bg: { kind: 'art' },
    effect: 'none',
  }
}

function fillFromList(picked, available, target) {
  const out = picked.slice(0, target)
  for (const game of available) {
    if (out.length >= target) break
    if (!out.includes(game)) out.push(game)
  }
  return out
}

/**
 * What to draw for a list. Drops games no longer in the list, fills from
 * list order, and falls back to Stack when the list has too few games for
 * the layout (or Photo has no picture). Never repeats or invents a cover.
 *
 * @returns {{
 *   layout: string, games: Array<{ id, image, title }>, lead: object|null,
 *   photoUrl: string|null, bg: object, effect: string, ink: 'light'|'dark',
 *   text: { style, pos, value, sub }|null, empty: boolean, auto: boolean,
 * }}
 */
export function resolveCover(list) {
  const stored = list?.cover ? sanitizeCover(list.cover) : null
  const cover = stored || autoCover(list)
  const available = listGames(list)
  const byId = new Map(available.map((g) => [g.id, g]))
  const picked = cover.games.map((id) => byId.get(id)).filter(Boolean)

  let layout = cover.layout
  let games = []
  const photoUrl = layout === 'photo' ? list?.coverImageUrl || null : null

  if (layout === 'photo' && !photoUrl) layout = 'stack'

  if (layout !== 'photo') {
    const { min, max } = LAYOUT_GAMES[layout]
    const target = layout === 'shelf' ? Math.min(max, Math.max(min, cover.games.length)) : max
    games = fillFromList(picked, available, target)
    if (games.length < min) {
      layout = 'stack'
      games = fillFromList(picked, available, LAYOUT_GAMES.stack.max)
    }
  }

  const value = (list?.coverText || '').trim()
  const sub = (list?.coverSubtext || '').trim()
  const text =
    cover.text.style !== 'none' && value
      ? { style: cover.text.style, pos: cover.text.pos, value, sub }
      : null

  return {
    layout,
    games,
    lead: games[0] || null,
    photoUrl: layout === 'photo' ? photoUrl : null,
    bg: cover.bg,
    effect: cover.effect,
    ink: inkFor(cover.bg),
    text,
    empty: layout !== 'photo' && games.length === 0,
    auto: !stored,
  }
}
