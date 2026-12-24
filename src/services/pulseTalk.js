import { talkPreview } from '../utils/pulsePrompt'

/**
 * Live talk state — how many comments a Pulse post has and the latest one.
 *
 * Home's feed is cached and its cards unmount as they scroll away, so this
 * lives here, like the likes and the Backlog counts. The feed seeds it with
 * every page it reads, before the cards paint. The comments page and the post
 * page write what they show, so a card is already right when you come back.
 */

const REVIEW_TYPES = new Set(['reviewed', 'rated'])
const QA_TYPES = new Set(['qa_asked', 'qa_best'])

const states = new Map() // "type:id" -> { count, latest }
const listeners = new Set()

const notify = () => listeners.forEach((listener) => listener())

/** What a Pulse item's comments are kept under. Null for Q&A rows, which have answers instead. */
export function pulseTalkKey(item) {
  if (!item?.id || QA_TYPES.has(item.type)) return null
  if (item.type === 'post') return `post:${item.id}`
  return `${REVIEW_TYPES.has(item.type) ? 'review' : 'activity'}:${item.id}`
}

/** A stable object per key until it changes, so it suits useSyncExternalStore. */
export function getPulseTalk(key) {
  return key ? states.get(key) : undefined
}

export function subscribePulseTalk(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function same(a, b) {
  return (
    !!a &&
    a.count === b.count &&
    a.latest?.id === b.latest?.id &&
    a.latest?.text === b.latest?.text &&
    a.latest?.name === b.latest?.name &&
    a.latest?.avatarUrl === b.latest?.avatarUrl
  )
}

/** `entries`: [[key, { count, latest }]]. One notification, and none when nothing changed. */
export function setPulseTalk(entries) {
  let changed = false
  for (const [key, state] of entries || []) {
    if (!key) continue
    const next = { count: Math.max(0, Number(state?.count) || 0), latest: state?.latest || null }
    if (same(states.get(key), next)) continue
    states.set(key, next)
    changed = true
  }
  if (changed) notify()
}

export function clearPulseTalk() {
  if (!states.size) return
  states.clear()
  notify()
}

/** A review_comments or post_replies row joined with its author -> the card's latest comment. */
export function talkFromRow(row) {
  const user = row?.users
  const text = talkPreview(row?.body)
  // No author row is a deleted account: nothing to show.
  if (!row?.id || !user || !text) return null
  return {
    id: row.id,
    userId: row.user_id || user.id || null,
    name: user.display_name || user.username || 'Player',
    avatarUrl: user.avatar_url || null,
    text,
  }
}

/** The newest usable comment out of a thread, whatever order it came in. */
export function latestTalk(rows) {
  let best = null
  let bestAt = -Infinity
  for (const row of rows || []) {
    const at = new Date(row?.created_at).getTime()
    if (!(at > bestAt)) continue
    const talk = talkFromRow(row)
    if (!talk) continue
    best = talk
    bestAt = at
  }
  return best
}
