/**
 * gameWarm — the game page is read ahead while its cover is on screen.
 *
 * A game page opened cold drew a stub, then filled in piece by piece after it
 * landed: year and studio, time to beat, screenshots, the colour behind the
 * hero. The page already paints all of that on its first frame when the
 * session cache has it, so the cache is filled before the tap.
 *
 * Every cover in the app is a <SharedCover>, which calls noteCover(). Once
 * covers have stopped arriving for a moment, the games not yet cached are
 * fetched together: one IGDB request for the game records and one for time to
 * beat, however many covers are on screen. The proxy's rate limit is shared by
 * every user, so this is capped per batch and per screen.
 */
import { getSWR, peekSWR, peekSWRInFlight } from './swrCache'
import { getGameById, getGameDetailsByIds } from './igdb'
import { warmTimeToBeat } from './timeToBeatService'
import { getDominantColor } from './colorExtract'

export const GAME_TTL_MS = 5 * 60 * 1000

export function gameKey(gameId) {
  return `game:${gameId}`
}

const SETTLE_MS = 500
const BATCH = 10
const MAX_BATCHES = 3
const BETWEEN_MS = 1200

const queue = new Set()
let timer = 0

function known(id) {
  const key = gameKey(id)
  return peekSWR(key) !== undefined || !!peekSWRInFlight(key)
}

/** A cover has been drawn. Cheap enough to call on every render. */
export function noteCover(gameId) {
  const id = Number(gameId)
  if (!Number.isInteger(id) || id <= 0 || queue.has(id) || known(id)) return
  queue.add(id)
  clearTimeout(timer)
  timer = setTimeout(() => flush(MAX_BATCHES), SETTLE_MS)
}

function flush(batchesLeft) {
  // Newest first: the covers drawn last are the ones on screen now.
  const ids = [...queue].filter((id) => !known(id)).slice(-BATCH)
  ids.forEach((id) => queue.delete(id))
  if (!ids.length || batchesLeft <= 0) {
    queue.clear()
    return
  }

  const batch = getGameDetailsByIds(ids).catch(() => new Map())
  ids.forEach((id) => {
    getSWR(gameKey(id), async () => (await batch).get(id) ?? getGameById(id), { ttlMs: GAME_TTL_MS })
      // The colour behind the hero comes from the cover: have it ready too.
      .then((game) => game?.image && getDominantColor(game.image))
      .catch(() => {})
  })
  warmTimeToBeat(ids)

  if (queue.size) timer = setTimeout(() => flush(batchesLeft - 1), BETWEEN_MS)
}
