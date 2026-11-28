// Pure text helpers for game search. Shared by the IGDB where-clause
// and the client ranker so punctuation, apostrophes and "7" / "vii"
// never disagree between the request and the order on screen.

const APOSTROPHES = /['\u2018\u2019\u02BC\u201B]/g
const BREAKS = /[:.,!?\u2013\u2014/]/g

const ROMAN = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x']

export function escapeIgdbString(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** trim; drop apostrophes; turn : , . ! ? - – — / into spaces; collapse spaces. */
export function cleanTerm(text) {
  return String(text ?? '')
    .trim()
    .replace(APOSTROPHES, '')
    .replace(BREAKS, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function addVariant(out, base, value, allowShort) {
  if (!value) return
  if (!allowShort && value.length === 1 && base.length > 1) return
  if (!out.includes(value)) out.push(value)
}

/**
 * The token, plus a trailing-s / trailing-es stem, and <-> &, and a
 * standalone 1–10 <-> its roman numeral. No empties, no 1-letter stem
 * of a longer token (the digit/roman pair is allowed: "ii" <-> "2").
 */
export function tokenVariants(token) {
  const base = String(token ?? '').toLowerCase()
  if (!base) return []
  const out = []
  addVariant(out, base, base, true)
  if (base.length >= 4 && base.endsWith('s')) addVariant(out, base, base.slice(0, -1), false)
  if (base.length >= 5 && base.endsWith('es')) addVariant(out, base, base.slice(0, -2), false)
  if (base === 'and') addVariant(out, base, '&', true)
  if (base === '&') addVariant(out, base, 'and', true)
  if (/^(?:[1-9]|10)$/.test(base)) addVariant(out, base, ROMAN[Number(base) - 1], true)
  const romanAt = ROMAN.indexOf(base)
  if (romanAt !== -1) addVariant(out, base, String(romanAt + 1), true)
  return out
}

/** Retry pass: each token of 5+ letters cut to its first max(4, length - 2) letters. */
export function looserTokens(tokens) {
  return (tokens || []).map((token) => {
    const t = String(token ?? '')
    if (t.length >= 5) return t.slice(0, Math.max(4, t.length - 2))
    return t
  }).filter(Boolean)
}

/** A variant begins a word. "&" is not a word character, so it matches as its own token. */
export function startsToken(haystack, word) {
  if (!word || !haystack) return false
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (/^\w/.test(word)) return new RegExp(`\\b${escaped}`).test(haystack)
  return new RegExp(`(?:^|\\s)${escaped}(?:\\s|$)`).test(haystack)
}

/** Every query token has a variant that starts a word in the title. */
export function tokensMatchTitle(query, title) {
  const words = cleanTerm(query).toLowerCase().split(/\s+/).filter(Boolean)
  const titleNorm = cleanTerm(title).toLowerCase()
  if (!words.length || !titleNorm) return false
  return words.every((word) => tokenVariants(word).some((v) => startsToken(titleNorm, v)))
}

/**
 * Same words, in order, once each token is allowed its variants.
 * "final fantasy 7" and "Final Fantasy VII" are the same title here.
 */
export function exactVariantTitle(query, title) {
  const qWords = cleanTerm(query).toLowerCase().split(/\s+/).filter(Boolean)
  const tWords = cleanTerm(title).toLowerCase().split(/\s+/).filter(Boolean)
  if (!qWords.length || qWords.length !== tWords.length) return false
  return qWords.every((word, i) => tokenVariants(word).includes(tWords[i]))
}

/**
 * Name-matching half of a search `where` clause.
 * Tokens are ANDed; each token's variants are ORed. The alternative-names
 * arm matches the cleaned phrase, and the raw phrase when it differs.
 */
export function buildNameMatchClause(term) {
  const raw = String(term ?? '').trim()
  const cleaned = cleanTerm(raw)
  const tokens = cleaned.toLowerCase().split(/\s+/).filter(Boolean)

  let nameClause
  if (!tokens.length) {
    nameClause = `name ~ *"${escapeIgdbString(raw)}"*`
  } else {
    const parts = tokens.map((token) => {
      const variants = tokenVariants(token).map(escapeIgdbString)
      if (variants.length === 1) return `name ~ *"${variants[0]}"*`
      return `(${variants.map((v) => `name ~ *"${v}"*`).join(' | ')})`
    })
    nameClause = parts.length > 1 ? `(${parts.join(' & ')})` : parts[0]
  }

  const alt = []
  if (cleaned) alt.push(`alternative_names.name ~ *"${escapeIgdbString(cleaned)}"*`)
  if (raw && raw.toLowerCase() !== cleaned.toLowerCase()) {
    alt.push(`alternative_names.name ~ *"${escapeIgdbString(raw)}"*`)
  }
  if (!alt.length) alt.push(`alternative_names.name ~ *"${escapeIgdbString(raw)}"*`)

  return `(${nameClause} | ${alt.join(' | ')})`
}
