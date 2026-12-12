/**
 * @fileoverview Builds the "game stub" GameDetail seeds its hero from on
 * first paint, so the title/cover/year/developer the caller already has
 * on screen isn't thrown away and re-fetched from IGDB before anything
 * can render.
 *
 * Perf fix for the "skeleton flash on every game tap" issue: GameDetail
 * used to gate its entire first paint on `getGameById`, even though the
 * grid/card/row the user just tapped almost always already has the
 * title, cover, year and developer on screen. See GameDetail.jsx for how
 * this stub seeds `game` state and getGameById is left to fill in
 * everything else (description, genres, screenshots, etc.) in the
 * background.
 *
 * Callers pass whatever shape they already have in hand — a full
 * normalizeGame() Game, a raw Supabase row with `game_title`/`game_image`
 * columns, or a hand-rolled `{ id, title, image }` object — and this
 * normalizes the handful of field-name variants seen across the app.
 * Whatever a caller doesn't have is simply omitted (undefined), never
 * fabricated; `id` is intentionally left out since GameDetail always
 * receives it via the `:gameId` route param in the same navigation.
 *
 * Year, the first developer, and a community rating (average + count)
 * are copied only when they are already on the object the caller passes.
 * A review row's `rating` is one person's score and is not the community
 * average, so those rows contribute title and cover only.
 */

function finiteNumber(value) {
  if (value == null || value === '') return undefined
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return undefined
  return n
}

/**
 * Community average already sitting on a game object (IGDB list/search
 * score, or a library row that stored it). Not a single user's review.
 */
function communityRating(source) {
  // Review / activity rows carry the author's own stars, not the crowd's.
  if (source.game_title != null || source.igdb_game_id != null || source.body != null) {
    return { ratingAverage: undefined, ratingCount: undefined }
  }
  if (source.title == null && source.name == null) {
    return { ratingAverage: undefined, ratingCount: undefined }
  }

  let average = finiteNumber(source.ratingAverage ?? source.rating)
  // A raw IGDB 0–100 score that never went through normalizeGame.
  if (average != null && average > 10) average = Math.round((average / 20) * 10) / 10
  if (average == null || average <= 0 || average > 5) average = undefined

  const count = finiteNumber(
    source.ratingCount ??
      source.rating_count ??
      source.total_rating_count ??
      source.popularity
  )

  return {
    ratingAverage: average,
    ratingCount: count != null && count > 0 ? Math.round(count) : undefined,
  }
}

/**
 * @param {object} [source] - Any game-shaped object (or activity/review row).
 * @returns {{
 *   coverImage?: string,
 *   title?: string,
 *   year?: (number|string),
 *   developer?: string,
 *   ratingAverage?: number,
 *   ratingCount?: number,
 * }}
 */
export function getGameNavStub(source) {
  if (!source || typeof source !== 'object') return {}

  const title =
    source.title || source.name || source.gameTitle || source.game_title || undefined

  const coverImage =
    source.coverImage ||
    source.image ||
    source.coverUrl ||
    source.cover_url ||
    source.game_image ||
    undefined

  const year = source.year || undefined

  // `developers` (array) is the richer, never-fabricated signal — an empty
  // array means genuinely unknown. The singular `developer` string
  // defaults to the sentinel 'Unknown' in normalizeGame(), so that value
  // is deliberately excluded rather than surfaced as a real developer.
  const developer =
    (Array.isArray(source.developers) && source.developers[0]) ||
    (source.developer && source.developer !== 'Unknown' ? source.developer : undefined)

  // Round-trip: GameDetail runs this on location.state, which is already
  // a stub. Keep an average/count that an earlier call already resolved.
  const carried = communityRating(source)
  const ratingAverage = source.ratingAverage ?? carried.ratingAverage
  const ratingCount = source.ratingCount ?? carried.ratingCount

  return { coverImage, title, year, developer, ratingAverage, ratingCount }
}
