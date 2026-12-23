// Pure helpers for linking a gaming platform. No supabase import, so node:test
// can load this file directly.

export const PLATFORM_PROVIDERS = ['steam', 'xbox', 'psn', 'nintendo']

// The console half of linking PlayStation, shown once a code exists. One copy,
// used by the popup in Connected accounts and by the onboarding step. It says
// "PlayStation", not a model, so PS4 and PS5 players read the same thing.
export const PSN_LINK_STEPS = Object.freeze([
  'On your PlayStation, select your profile picture, then Profile.',
  'Choose Edit profile, then About me. Type the code and save.',
  "Come back and tap Check. You can remove the code once you're linked.",
])

// Codes the return page can send back (web/api/link.js). Anything else is
// treated as a plain 'error' so a tampered URL never surfaces odd text.
const RESULT_CODES = new Set(['ok', 'invalid', 'expired', 'already_linked', 'error'])

// An Xbox sign-in code: 1-2048 characters, no whitespace, no control characters.
const XBOX_CODE = /^[^\s\p{Cc}]{1,2048}$/u

/**
 * Parse the callback of the sign-in sheet: checkpoint://link/<provider>?result=<code>.
 *
 * Returns null when the URL is not a link callback (wrong scheme, not the
 * link/ path, or an unknown provider). Otherwise:
 *   { provider, result, ok: true }                  result === 'ok'
 *   { provider, result: <code>, ok: false, error }  any other result
 * A missing or unrecognised result counts as the error code 'error'.
 *
 * Xbox returns a one-time sign-in code instead of a result:
 * checkpoint://link/xbox?code=<code>. A valid code (1-2048 characters, no
 * whitespace or control characters) gives { provider: 'xbox', ok: true, code };
 * anything else falls through to the result logic above.
 *
 * @param {string} url
 * @returns {{ provider: string, result?: string, ok: boolean, error?: string, code?: string } | null}
 */
export function parseLinkCallback(url) {
  if (typeof url !== 'string' || !url) return null
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'checkpoint:') return null

  // checkpoint://link/steam puts "link" in the host and "/steam" in the
  // pathname; some URL parsers fold both into the pathname instead.
  const parts = `${parsed.host || ''}/${parsed.pathname || ''}`.split('/').filter(Boolean)
  if (parts[0] !== 'link') return null
  const provider = (parts[1] || '').toLowerCase()
  if (!PLATFORM_PROVIDERS.includes(provider)) return null

  if (provider === 'xbox') {
    const code = parsed.searchParams.get('code')
    if (typeof code === 'string' && XBOX_CODE.test(code)) return { provider, ok: true, code }
  }

  const raw = parsed.searchParams.get('result')
  const result = raw && RESULT_CODES.has(raw) ? raw : 'error'
  if (result === 'ok') return { provider, result, ok: true }
  return { provider, result, ok: false, error: result }
}

/**
 * Normalise a Nintendo friend code to SW-0000-0000-0000.
 *
 * Only the digits are kept, so "SW-1234 5678 9012" and "123456789012" both
 * work. An empty input returns '' (the caller removes the code). Anything that
 * is not exactly 12 digits returns null.
 *
 * @param {string} input
 * @returns {string | null}
 */
export function normalizeFriendCode(input) {
  const digits = String(input ?? '').replace(/\D/g, '')
  if (digits === '') return ''
  if (digits.length !== 12) return null
  return `SW-${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8, 12)}`
}

// Same rule as the server (supabase/functions/_shared/psn.js ONLINE_ID).
const ONLINE_ID = /^[A-Za-z][A-Za-z0-9_-]{2,15}$/

/**
 * PSN online ID: 3-16 letters, digits, - and _, starting with a letter.
 * No trimming here, same as the server; callers trim what a person typed.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function validOnlineId(value) {
  return typeof value === 'string' && ONLINE_ID.test(value)
}
