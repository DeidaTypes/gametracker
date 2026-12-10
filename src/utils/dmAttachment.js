/**
 * @fileoverview The one definition of a direct-message attachment.
 *
 * direct_messages.attachment is untyped jsonb, so nothing on the server
 * checks its shape. Everything that builds, stores, draws or previews one
 * goes through this file:
 *
 *   buildAttachment(kind, data)  a clean object, ready to send
 *   normalizeAttachment(raw)     any stored attachment, made safe to draw
 *   attachmentKindLabel(...)     "Trophy", "Badge", "Level up", ...
 *   attachmentPreviewLine(...)   the inbox line for a message with no text
 *
 * Shape. The original six fields keep their names so every message already
 * in the database still reads:
 *
 *   type       one of ATTACHMENT_KINDS (anything else draws as "Shared")
 *   id         string or number
 *   title      the main line (max 100)
 *   cover_url  https image URL (a cover, or a profile's avatar)
 *   subtitle   shown after the kind: "Trophy · <subtitle>" (max 120)
 *   url_path   in-app path, must start with "/"
 *
 * Optional fields added for the newer kinds. Each is a plain string or a
 * small number, and each is simply left out when it has no value:
 *
 *   detail     second line under the title (max 120)
 *   pill       short tag (max 40)
 *   provider   'psn', 'steam', ... (only 'psn' changes a label)
 *   visual     'cover' | 'medal' | 'badge' | 'ring' | 'avatar' | 'covers'
 *   covers     up to 2 https cover URLs, for the 'covers' visual
 *   percent    0-100, for the 'ring' visual
 *   number     a level, shown inside the ring
 *   tone       'app' | 'journal'
 *   ring       the profile's level, for the avatar ring
 *
 * Plain JavaScript with no imports, so it runs under `node --test`.
 */

/** Every kind a card can have. psnLabel replaces label when provider is psn. */
export const ATTACHMENT_KINDS = Object.freeze({
  game: { label: 'Game' },
  review: { label: 'Review' },
  list: { label: 'List' },
  // Sent by PostDetail's share menu before this file existed, so old
  // conversations already contain it.
  post: { label: 'Post' },
  achievement: { label: 'Achievement', psnLabel: 'Trophy' },
  progress: { label: 'Achievement progress', psnLabel: 'Trophy progress' },
  badge: { label: 'Badge' },
  collection: { label: 'Collection' },
  profile: { label: 'Profile' },
  question: { label: 'Question' },
  level: { label: 'Level up' },
})

/** What an unknown kind is called on a card. */
export const UNKNOWN_KIND_LABEL = 'Shared'

export const ATTACHMENT_VISUALS = Object.freeze([
  'cover',
  'medal',
  'badge',
  'ring',
  'avatar',
  'covers',
])
export const ATTACHMENT_TONES = Object.freeze(['app', 'journal'])

export const ATTACHMENT_LIMITS = Object.freeze({
  title: 100,
  subtitle: 120,
  detail: 120,
  pill: 40,
  id: 120,
  provider: 24,
  type: 40,
  covers: 2,
  number: 9999,
  ring: 999,
})

/** The picture each kind uses when the attachment does not name one. */
const DEFAULT_VISUAL = Object.freeze({
  game: 'cover',
  review: 'cover',
  list: 'cover',
  post: 'cover',
  question: 'cover',
  achievement: 'medal',
  progress: 'ring',
  badge: 'badge',
  collection: 'covers',
  profile: 'avatar',
  level: 'ring',
})

/* ── Small field cleaners ─────────────────────────────────────────── */

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function cleanText(value, max) {
  if (typeof value !== 'string') return null
  const text = value.trim().slice(0, max).trim()
  return text || null
}

function cleanId(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return cleanText(value, ATTACHMENT_LIMITS.id)
}

/** https only. A protocol-relative "//host/x" is upgraded; anything else is dropped. */
function cleanImageUrl(value) {
  if (typeof value !== 'string') return null
  let url = value.trim()
  if (url.startsWith('//')) url = `https:${url}`
  if (!/^https:\/\/[^\s/]+/i.test(url)) return null
  return /\s/.test(url) ? null : url
}

/** In-app path. "//host" would read as another site, so it is refused too. */
function cleanPath(value) {
  if (typeof value !== 'string') return null
  const path = value.trim()
  if (!path.startsWith('/') || path.startsWith('//') || /\s/.test(path)) return null
  return path
}

function cleanNumber(value, min, max, { integer = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const n = integer ? Math.round(value) : value
  return Math.min(max, Math.max(min, n))
}

function cleanCovers(value) {
  if (!Array.isArray(value)) return null
  const urls = []
  for (const item of value) {
    const url = cleanImageUrl(item)
    if (url) urls.push(url)
    if (urls.length >= ATTACHMENT_LIMITS.covers) break
  }
  return urls.length ? urls : null
}

/**
 * The shared cleaner. Returns only fields that have a valid value, so a
 * missing field stays missing. cover_url and subtitle are the exception:
 * the original attachments stored an explicit null there, and keeping it
 * means an old attachment comes back exactly as it went in.
 */
function cleanFields(source, type) {
  const out = { type }

  const id = cleanId(source.id)
  if (id != null) out.id = id

  const title = cleanText(source.title, ATTACHMENT_LIMITS.title)
  if (title) out.title = title

  const cover = cleanImageUrl(source.cover_url)
  if (cover) out.cover_url = cover
  else if (source.cover_url === null) out.cover_url = null

  const subtitle = cleanText(source.subtitle, ATTACHMENT_LIMITS.subtitle)
  if (subtitle) out.subtitle = subtitle
  else if (source.subtitle === null) out.subtitle = null

  const path = cleanPath(source.url_path)
  if (path) out.url_path = path

  const detail = cleanText(source.detail, ATTACHMENT_LIMITS.detail)
  if (detail) out.detail = detail

  const pill = cleanText(source.pill, ATTACHMENT_LIMITS.pill)
  if (pill) out.pill = pill

  const provider = cleanText(source.provider, ATTACHMENT_LIMITS.provider)
  if (provider) out.provider = provider

  if (ATTACHMENT_VISUALS.includes(source.visual)) out.visual = source.visual

  const covers = cleanCovers(source.covers)
  if (covers) out.covers = covers

  const percent = cleanNumber(source.percent, 0, 100)
  if (percent != null) out.percent = percent

  const number = cleanNumber(source.number, 0, ATTACHMENT_LIMITS.number, { integer: true })
  if (number != null) out.number = number

  if (ATTACHMENT_TONES.includes(source.tone)) out.tone = source.tone

  const ring = cleanNumber(source.ring, 1, ATTACHMENT_LIMITS.ring, { integer: true })
  if (ring != null) out.ring = ring

  return out
}

/* ── Public API ───────────────────────────────────────────────────── */

export function isKnownKind(kind) {
  return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(ATTACHMENT_KINDS, kind)
}

/**
 * Builds the object that gets sent. Returns null when the kind is unknown
 * or there is no title, because such a card would have nothing to say.
 */
export function buildAttachment(kind, data) {
  if (!isKnownKind(kind) || !isPlainObject(data)) return null
  const out = cleanFields(data, kind)
  return out.title ? out : null
}

/**
 * Makes any stored attachment safe to draw. Known kinds are cleaned like
 * buildAttachment does. An unknown kind keeps only its title and url_path
 * and draws as a plain "Shared" card. Junk returns null.
 */
export function normalizeAttachment(raw) {
  if (!isPlainObject(raw)) return null

  if (isKnownKind(raw.type)) {
    const out = cleanFields(raw, raw.type)
    return out.title ? out : null
  }

  const title = cleanText(raw.title, ATTACHMENT_LIMITS.title)
  if (!title) return null
  const out = {}
  const type = cleanText(raw.type, ATTACHMENT_LIMITS.type)
  if (type) out.type = type
  out.title = title
  const path = cleanPath(raw.url_path)
  if (path) out.url_path = path
  return out
}

/** "Trophy" for a PSN achievement, "Achievement" for the rest, "Shared" if unknown. */
export function attachmentKindLabel(type, provider) {
  if (!isKnownKind(type)) return UNKNOWN_KIND_LABEL
  const kind = ATTACHMENT_KINDS[type]
  const isPsn = typeof provider === 'string' && provider.trim().toLowerCase() === 'psn'
  return isPsn && kind.psnLabel ? kind.psnLabel : kind.label
}

/** The picture a card draws: the named one, else the kind's own. */
export function attachmentVisual(attachment) {
  if (!attachment) return null
  if (ATTACHMENT_VISUALS.includes(attachment.visual)) return attachment.visual
  return DEFAULT_VISUAL[attachment.type] || 'cover'
}

/**
 * The inbox line for a message that has no text: "Sent a game: Hades" or
 * "Sent an achievement: Lethal Mastery", with "You: " in front when you
 * sent it. Returns null when the message has no attachment at all. An
 * attachment that cannot be read still gets a neutral line, so the row is
 * never blank.
 */
export function attachmentPreviewLine(raw, { fromMe = false } = {}) {
  if (raw == null) return null
  const attachment = normalizeAttachment(raw)
  let line = 'Sent an attachment'
  if (attachment) {
    if (isKnownKind(attachment.type)) {
      const kind = attachmentKindLabel(attachment.type, attachment.provider).toLowerCase()
      const article = /^[aeiou]/.test(kind) ? 'an' : 'a'
      line = `Sent ${article} ${kind}: ${attachment.title}`
    } else {
      line = `Sent a shared item: ${attachment.title}`
    }
  }
  return fromMe ? `You: ${line}` : line
}
