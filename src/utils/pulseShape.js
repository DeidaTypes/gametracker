/**
 * pulseShape — pure display shaping for Home's Pulse. No imports.
 *
 *   groupRuns(entries)            several starts, finishes or Backlog adds by
 *                                 one person fold into one entry
 *   pulseDayBuckets(entries, now) the day sections (Today / This week / Earlier)
 *
 * Neither function reorders anything, and neither mutates its input.
 */

const DAY_MS = 24 * 60 * 60 * 1000
const GROUP_WINDOW_MS = DAY_MS
const WEEK_MS = 7 * DAY_MS

/* ------------------------------------------------------------------ */
/* Runs                                                                */
/* ------------------------------------------------------------------ */

/** Which kind of run an entry can belong to, or null. Two types never share one. */
function runTypeOf(entry) {
  if (!entry) return null
  if (entry.kind === 'started') return 'started'
  // A rated finish keeps its own card: its stars are the thing to talk about.
  if ((entry.kind === 'finished' || entry.kind === 'own') && entry.item?.game && entry.item.rating == null) {
    return 'finished'
  }
  if (entry.kind === 'compact' && entry.item?.type === 'backlogged' && entry.item.game) return 'backlog'
  return null
}

const RUN_KIND = { started: 'startedRun', finished: 'finishedRun', backlog: 'backlogRun' }

/** A finish people are already talking about can lead a run, never disappear into one. */
function hasOwnTalk(type, item) {
  return type === 'finished' && Number(item?.commentCount) > 0
}

function itemMs(item) {
  const ms = new Date(item?.createdAt).getTime()
  return Number.isFinite(ms) ? ms : NaN
}

/**
 * Fold consecutive entries of one run type (same author, same pulsePage, each
 * within 24h of the previous, two or more) into one entry, newest first:
 *   'started'                         -> { kind: 'startedRun', items }
 *   'finished' / 'own', unrated         -> { kind: 'finishedRun', items }
 *   'compact' / item.type 'backlogged' -> { kind: 'backlogRun', items }
 * A lone entry is returned as it came in. Never throws.
 */
export function groupRuns(entries) {
  const list = entries || []
  const out = []
  let i = 0
  while (i < list.length) {
    const entry = list[i]
    const type = runTypeOf(entry)
    if (!type) {
      out.push(entry)
      i += 1
      continue
    }
    const first = entry.item
    const page = first.pulsePage || 'first'
    const authorId = first.author?.id
    const run = [first]
    let j = i + 1
    while (j < list.length) {
      const next = list[j]
      if (runTypeOf(next) !== type) break
      const item = next.item
      if ((item.pulsePage || 'first') !== page) break
      if (hasOwnTalk(type, item)) break
      if (!authorId || item.author?.id !== authorId) break
      const prevMs = itemMs(run[run.length - 1])
      const nextMs = itemMs(item)
      if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs)) break
      if (Math.abs(nextMs - prevMs) > GROUP_WINDOW_MS) break
      run.push(item)
      j += 1
    }
    if (run.length > 1) {
      run.sort((a, b) => itemMs(b) - itemMs(a))
      out.push({ kind: RUN_KIND[type], items: run })
    } else {
      out.push(entry)
    }
    i = j
  }
  return out
}

/* ------------------------------------------------------------------ */
/* Day buckets                                                         */
/* ------------------------------------------------------------------ */

const BUCKETS = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This week' },
  { key: 'earlier', label: 'Earlier' },
]

function entryMs(entry) {
  const raw = entry?.item?.createdAt ?? entry?.items?.[0]?.createdAt ?? entry?.members?.[0]?.createdAt
  if (typeof raw !== 'string' && typeof raw !== 'number') return NaN
  const ms = new Date(raw).getTime()
  return Number.isFinite(ms) ? ms : NaN
}

function sameLocalDay(a, b) {
  return (
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  )
}

/** 0 today, 1 this week, 2 earlier. A time ahead of `now` (clock skew) counts as today. */
function bucketRank(ms, now) {
  if (!Number.isFinite(ms)) return 2
  if (ms >= now.getTime() || sameLocalDay(new Date(ms), now)) return 0
  if (now.getTime() - ms <= WEEK_MS) return 1
  return 2
}

/**
 * Split an ordered list into day sections: [{ key, label, entries }], empty
 * ones left out. Forward only: once a later bucket has started, an entry that
 * would belong to an earlier one stays in the current one, so the order never
 * changes and no label repeats.
 */
export function pulseDayBuckets(entries, now = new Date()) {
  const clock = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date()
  const out = []
  let current = -1
  for (const entry of entries || []) {
    const rank = Math.max(bucketRank(entryMs(entry), clock), current)
    if (rank !== current) {
      current = rank
      out.push({ key: BUCKETS[rank].key, label: BUCKETS[rank].label, entries: [] })
    }
    out[out.length - 1].entries.push(entry)
  }
  return out
}
