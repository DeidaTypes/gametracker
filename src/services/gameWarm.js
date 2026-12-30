/**
 * gameWarm — the game page is read ahead while its cover is on screen.
 *
 * A game page opened cold drew a stub, then filled in after it landed: year
 * and studio, screenshots, the colour behind the hero. The page already paints
 * all of that on its first frame when the session cache has it, so the cache
 * is filled before the tap.
 *
 * Every cover in the app is a <SharedCover>, which calls noteCover(). Reading
 * ahead must never cost the person anything, so it is deliberately modest:
 *
 *   - one request for up to ten games, once covers have stopped arriving
 *   - only while no other IGDB request is running, and never more often than
 *     every few seconds (the proxy's rate limit is shared by every user)
 *   - each game is tried once. A game the batch did not bring back is left
 *     for its page to fetch in the ordinary way
 *   - nothing waits on it: a page opened while a batch is in the air fetches
 *     its own game as before
 *   - what it reads is kept here, a few dozen games at most, and not in the
 *     session cache. That cache holds 200 entries and drops the least
 *     recently used; filling it with games nobody opened pushed out the
 *     lists, feeds and profiles that make the rest of the app open at once.
 *     A game moves into the session cache when its page is opened.
 */
import { hasSWR } from './swrCache'
import { getGameDetailsByIds, isIgdbIdle } from './igdb'
import { getDominantColor } from './colorExtract'

export const GAME_TTL_MS = 5 * 60 * 1000

export function gameKey(gameId) {
  return `game:${gameId}`
}

const SETTLE_MS = 600
const BATCH = 10
const BETWEEN_MS = 3000
const BUSY_RETRY_MS = 700
const BUSY_RETRIES = 4

const KEEP = 40

const queue = new Set()
const tried = new Set()
// id → game record, oldest first.
const ready = new Map()
let timer = 0
let lastBatchAt = 0

function cached(id) {
  return ready.has(id) || hasSWR(gameKey(id))
}

/** A game read ahead, if there is one. The game page starts from it. */
export function peekWarmGame(gameId) {
  return ready.get(Number(gameId))
}

/** A cover has been drawn. Cheap enough to call on every render. */
export function noteCover(gameId) {
  const id = Number(gameId)
  if (!Number.isInteger(id) || id <= 0 || tried.has(id) || queue.has(id) || cached(id)) return
  queue.add(id)
  clearTimeout(timer)
  timer = setTimeout(() => flush(BUSY_RETRIES), SETTLE_MS)
}

function flush(retriesLeft) {
  const wait = lastBatchAt + BETWEEN_MS - Date.now()
  if (wait > 0 || !isIgdbIdle()) {
    // Something the person asked for is loading, or a batch has just gone.
    if (retriesLeft > 0) {
      timer = setTimeout(() => flush(retriesLeft - 1), Math.max(wait, BUSY_RETRY_MS))
    } else {
      queue.clear()
    }
    return
  }

  // Newest first: the covers drawn last are the ones on screen now.
  const ids = [...queue].filter((id) => !cached(id)).slice(-BATCH)
  queue.clear()
  if (!ids.length) return
  ids.forEach((id) => tried.add(id))
  lastBatchAt = Date.now()

  getGameDetailsByIds(ids)
    .then((games) => {
      games.forEach((game, id) => {
        if (cached(id)) return
        ready.set(id, game)
        if (ready.size > KEEP) ready.delete(ready.keys().next().value)
        // The colour behind the hero comes from the cover: have it ready too.
        if (game.image) getDominantColor(game.image).catch(() => {})
      })
    })
    .catch(() => {})
}
