import { supabase } from './supabase'
import { coverUrl, imageIdFromCoverUrl } from './igdbImage'
import { setPulseTalk, talkFromRow } from './pulseTalk'

/**
 * Posts and polls (supabase/migrations/20261203160000_posts_and_polls.sql).
 *
 * Reads and every post / poll / save write go through the RPCs, which apply
 * the blocklist, limits, report auto-hide and the 'posts' kill switch.
 * Likes and replies, and editing or deleting your own post, hit the tables
 * directly; RLS enforces the same rules there.
 *
 * Reads return camelCase objects (toPost) or throw an Error with `.code`.
 * Writes return { data } or { error: { code } } and never throw. Codes:
 *   content_blocked | account_suspended | limit_reached | flag_off |
 *   poll_closed | not_visible | invalid | not_allowed | offline | unknown
 *
 * 'postsUpdated' fires on window after a post is created, edited or deleted,
 * so open lists can refresh.
 */

export const POSTS_UPDATED_EVENT = 'postsUpdated'

export const POST_TITLE_MIN = 3
export const POST_TITLE_MAX = 100
export const POST_BODY_MAX = 5000
export const POLL_OPTION_MAX = 60
export const POLL_OPTIONS_MIN = 2
export const POLL_OPTIONS_MAX = 4
export const POLL_DAYS = [1, 3, 7]

function fail(code) {
  return { error: { code } }
}

function isOffline(error) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  const msg = `${error?.message || ''} ${error?.details || ''}`
  return /failed to fetch|network|load failed|offline|timeout/i.test(msg)
}

function toReadError(error) {
  const err = new Error(error?.message || 'Could not load posts')
  if (isOffline(error)) err.code = 'offline'
  else if (error?.code) err.code = error.code
  else err.code = 'unknown'
  return err
}

async function callRpc(fn, args) {
  try {
    const { data, error } = await supabase.rpc(fn, args)
    if (error) throw toReadError(error)
    return data
  } catch (err) {
    if (err?.code) throw err
    throw toReadError(err)
  }
}

/** The server's message names the rule; SQLSTATE is the fallback. */
function classifyError(error) {
  if (!error) return null
  if (isOffline(error)) return 'offline'
  const msg = `${error.message || ''} ${error.details || ''}`
  if (msg.includes('content_blocked')) return 'content_blocked'
  if (msg.includes('account_suspended')) return 'account_suspended'
  if (msg.includes('post_limit')) return 'limit_reached'
  if (msg.includes('posts_disabled')) return 'flag_off'
  if (msg.includes('poll_closed')) return 'poll_closed'
  if (error.code === 'P0002') return 'not_visible'
  if (error.code === '23514') return 'invalid'
  if (error.code === '42501' || error.code === '28000') return 'not_allowed'
  return 'unknown'
}

async function rpcWrite(fn, args) {
  try {
    const { data, error } = await supabase.rpc(fn, args)
    if (error) return fail(classifyError(error))
    return { data }
  } catch (err) {
    return fail(isOffline(err) ? 'offline' : 'unknown')
  }
}

async function requireUser() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return fail('offline')
  try {
    const { data, error } = await supabase.auth.getUser()
    if (error) return isOffline(error) ? fail('offline') : fail('not_allowed')
    if (!data?.user?.id) return fail('not_allowed')
    return { userId: data.user.id }
  } catch (err) {
    return isOffline(err) ? fail('offline') : fail('unknown')
  }
}

function announce() {
  try { window.dispatchEvent(new Event(POSTS_UPDATED_EVENT)) } catch {}
}

/* ============================================================
   Shape mapping — RPC jsonb (snake_case) → UI (camelCase)
   ============================================================ */

function toAuthor(row) {
  if (!row || !row.id) return null
  return {
    id: row.id,
    username: row.username ?? null,
    displayName: row.display_name ?? null,
    avatarUrl: row.avatar_url ?? null,
    level: row.level ?? null,
  }
}

export function toPoll(row) {
  if (!row || typeof row !== 'object') return null
  const options = Array.isArray(row.options) ? row.options : []
  return {
    closesAt: row.closes_at ?? null,
    closed: !!row.closed,
    totalVotes: Number(row.total_votes) || 0,
    myOptionId: row.my_option_id ?? null,
    showResults: !!row.show_results,
    options: options.map((option) => ({
      id: option.id,
      position: Number(option.position) || 0,
      label: option.label ?? '',
      votes: option.votes == null ? null : Number(option.votes) || 0,
    })),
  }
}

export function toPost(item) {
  if (!item || typeof item !== 'object' || !item.id) return null
  const coverImageId = item.game_cover_image_id ?? null
  return {
    id: item.id,
    igdbGameId: item.igdb_game_id == null ? null : Number(item.igdb_game_id),
    gameTitle:
      typeof item.game_title === 'string' && item.game_title.trim() ? item.game_title.trim() : null,
    gameCoverImageId: coverImageId,
    coverUrl: coverUrl(coverImageId, 'cover_big'),
    title: item.title ?? '',
    body: item.body ?? '',
    bodyLength: Number(item.body_length) || 0,
    readMinutes: Number(item.read_minutes) || 1,
    isSpoiler: !!item.is_spoiler,
    poll: toPoll(item.poll),
    likeCount: Number(item.like_count) || 0,
    liked: !!item.liked,
    replyCount: Number(item.reply_count) || 0,
    saveCount: Number(item.save_count) || 0,
    saved: !!item.saved,
    createdAt: item.created_at ?? null,
    editedAt: item.edited_at ?? null,
    removed: !!item.removed,
    isOwn: !!item.is_own,
    author: toAuthor(item.author),
  }
}

function toReply(row) {
  if (!row || !row.id) return null
  return {
    id: row.id,
    body: row.body ?? '',
    createdAt: row.created_at ?? null,
    editedAt: row.edited_at ?? null,
    isOwn: !!row.is_own,
    author: toAuthor(row.author),
    replyTo: toAuthor(row.reply_to),
  }
}

function toPostList(data) {
  return Array.isArray(data) ? data.map(toPost).filter(Boolean) : []
}

/** The igdb id / title / cover id a post copies from the game the caller already has. */
function snapshotGame(game) {
  if (!game || typeof game !== 'object') return null
  const igdbGameId = Number(game.igdb_game_id ?? game.igdbId ?? game.id)
  const gameTitle = String(game.game_title ?? game.title ?? game.name ?? '').trim()
  const rawCover =
    game.game_cover_image_id ??
    game.coverImageId ??
    game.cover?.image_id ??
    imageIdFromCoverUrl(game.coverUrl || game.image || game.game_image)
  if (!Number.isInteger(igdbGameId) || igdbGameId <= 0 || !gameTitle) return null
  return { igdbGameId, gameTitle, gameCoverImageId: rawCover ? String(rawCover) : null }
}

/* ============================================================
   Reads
   ============================================================ */

/** One post in full with its replies (oldest first), or null when not visible. */
export async function getPost(id) {
  const data = await callRpc('post_get', { p_id: id })
  if (!data?.post) return null
  return {
    post: toPost(data.post),
    replies: Array.isArray(data.replies) ? data.replies.map(toReply).filter(Boolean) : [],
  }
}

/**
 * The newest reply on each post that has any, put in pulseTalk before the
 * cards paint. Never throws: without it a card simply has no comment line.
 */
async function loadLatestReplies(posts) {
  const ids = posts.filter((post) => post.replyCount > 0).map((post) => post.id)
  const latest = new Map()
  if (ids.length) {
    const { data, error } = await supabase
      .from('post_replies')
      .select(
        'id, post_id, user_id, body, created_at,' +
          ' users!post_replies_user_id_fkey(id, username, display_name, avatar_url)'
      )
      .in('post_id', ids)
      .is('removed_at', null)
      .order('created_at', { ascending: false })
      .limit(200)
    if (error) console.error('[posts] loadLatestReplies failed:', error.message)
    for (const row of data || []) {
      if (latest.has(row.post_id)) continue
      const talk = talkFromRow(row)
      if (talk) latest.set(row.post_id, talk)
    }
  }
  setPulseTalk(
    posts.map((post) => [`post:${post.id}`, { count: post.replyCount, latest: latest.get(post.id) }])
  )
  return posts
}

export async function postsPulse({ limit = 10, before = null } = {}) {
  return loadLatestReplies(
    toPostList(await callRpc('posts_pulse', { p_limit: limit, p_before: before }))
  )
}

export async function postsForGame(igdbGameId, { limit = 20, before = null } = {}) {
  return loadLatestReplies(toPostList(await callRpc('posts_for_game', {
    p_igdb_game_id: Number(igdbGameId),
    p_limit: limit,
    p_before: before,
  })))
}

export async function postsForUser(userId, { limit = 20, before = null } = {}) {
  return loadLatestReplies(toPostList(await callRpc('posts_for_user', {
    p_user_id: userId,
    p_limit: limit,
    p_before: before,
  })))
}

export async function postsGameSummary(igdbGameId) {
  const data = await callRpc('posts_game_summary', { p_igdb_game_id: Number(igdbGameId) })
  return {
    count: Number(data?.count) || 0,
    openPolls: Number(data?.open_polls) || 0,
  }
}

/**
 * One post -> the Pulse item shape PulsePosts' post card renders (the same
 * shape useHomeFeed builds for the feed). Null for a post that cannot be shown.
 */
export function postToPulseItem(post) {
  if (!post?.id || post.removed || !post.createdAt) return null
  return {
    id: post.id,
    type: 'post',
    createdAt: post.createdAt,
    isOwn: post.isOwn,
    // A deleted author arrives as null; the card shows "[deleted user]".
    author: post.author,
    game:
      post.igdbGameId != null && post.gameTitle
        ? { id: post.igdbGameId, title: post.gameTitle, image: post.coverUrl }
        : null,
    post,
  }
}

const ownPostCache = new Map() // post id -> true when the signed-in user wrote it

/**
 * Which of these posts did the signed-in user write? Notifications use it to
 * tell "replied to your post" from "replied to you" (the notification carries
 * only the post id). Reads the posts table, which RLS already limits to posts
 * the caller may see. Resolves a Set of post ids, or null when it cannot be
 * read; never throws.
 */
export async function ownedPostIds(ids) {
  const wanted = [...new Set((ids || []).filter(Boolean).map(String))]
  const owned = new Set()
  const missing = []
  for (const id of wanted) {
    if (ownPostCache.get(id) === true) owned.add(id)
    else if (ownPostCache.get(id) === false) continue
    else missing.push(id)
  }
  if (!missing.length) return owned
  const who = await requireUser()
  if (who.error) return null
  try {
    const { data, error } = await supabase
      .from('posts')
      .select('id')
      .in('id', missing)
      .eq('user_id', who.userId)
    if (error) return null
    const found = new Set((data || []).map((row) => String(row.id)))
    for (const id of missing) {
      ownPostCache.set(id, found.has(id))
      if (found.has(id)) owned.add(id)
    }
    return owned
  } catch {
    return null
  }
}

/**
 * The first `count` posts of a list, read a page at a time (newest first).
 * `fetchPage({ limit, before })` is postsForGame / postsForUser with its
 * subject bound. Pages come back fresh from the server, so their votes and
 * hearts replace what the card state held. Resolves { posts, hasMore }.
 * Throws when the first page fails; a later page failing just ends the read.
 */
export async function readPostPages(fetchPage, count, pageSize = 20) {
  let posts = []
  let before = null
  let more = true
  while (more && posts.length < count) {
    let page
    try {
      page = await fetchPage({ limit: pageSize, before })
    } catch (err) {
      if (posts.length === 0) throw err
      break
    }
    seedPostStates(page)
    // A page can come back short when the server leaves out hidden posts, so
    // only an empty page means the end.
    more = page.length > 0
    posts = posts.concat(page)
    before = page.length ? page[page.length - 1].createdAt : before
  }
  return { posts, hasMore: more }
}

/**
 * Save counts for Pulse boxes. `targets` is [{ type, id }]; the result is
 * keyed "type:id" → { count, saved }. Targets nobody saved are left out.
 */
export async function pulseSaveCounts(targets) {
  const list = (Array.isArray(targets) ? targets : [])
    .filter((t) => t?.type && t?.id != null)
    .map((t) => ({ type: t.type, id: String(t.id) }))
  if (!list.length) return {}
  const data = await callRpc('pulse_save_counts', { p_targets: list })
  const out = {}
  for (const [key, value] of Object.entries(data || {})) {
    out[key] = { count: Number(value?.count) || 0, saved: !!value?.saved }
  }
  return out
}

/* ============================================================
   Backlog save counts — the number on a Pulse box's Backlog button
   ============================================================ */

const SAVE_COUNTS_MAX = 60
// Same lifetime as page 1 of the feed (useHomeFeed's FEED_TTL_MS), so a
// quick return to Home reuses what is on screen and makes no request.
const SAVE_COUNTS_TTL_MS = 60 * 1000
const NO_SAVE = Object.freeze({ count: 0, saved: false })
const QA_ITEM_TYPES = new Set(['qa_asked', 'qa_best'])
const REVIEW_ITEM_TYPES = new Set(['reviewed', 'rated'])

const saveStates = new Map() // "type:id" -> { count, saved }
const saveFetchedAt = new Map() // "type:id" -> ms of the last server read
const saveListeners = new Set()

export function pulseSaveKey(target) {
  return target ? `${target.type}:${target.id}` : null
}

/**
 * What a Pulse item is saved under: a review or rating by its review id,
 * a post by its post id, every other activity row by its activity event id.
 * Null when the item has nothing to save (own posts, Q&A rows, no game).
 */
export function pulseSaveTarget(item) {
  if (!item?.id || item.isOwn || item.game?.id == null) return null
  if (QA_ITEM_TYPES.has(item.type)) return null
  if (item.type === 'post') return { type: 'post', id: String(item.id) }
  return { type: REVIEW_ITEM_TYPES.has(item.type) ? 'review' : 'activity', id: String(item.id) }
}

/** A stable object per key: same reference until the key changes, so it suits useSyncExternalStore. */
export function getPulseSaveState(key) {
  return (key && saveStates.get(key)) || NO_SAVE
}

export function setPulseSaveState(key, state) {
  if (!key) return
  saveStates.set(key, { count: Math.max(0, Number(state?.count) || 0), saved: !!state?.saved })
  saveListeners.forEach((listener) => listener())
}

/** `saved` is per account, so a different signed-in user starts from nothing. */
export function clearPulseSaveStates() {
  saveStates.clear()
  saveFetchedAt.clear()
  saveListeners.forEach((listener) => listener())
}

export function subscribePulseSaves(listener) {
  saveListeners.add(listener)
  return () => saveListeners.delete(listener)
}

/**
 * One pulse_save_counts call for a page of Pulse items (at most 60 targets),
 * kept in the module Map above. Targets read within the last minute are not
 * asked for again; `force` (pull to refresh) asks for all of them. Never
 * throws: if the read fails the buttons simply show no count.
 */
export async function loadPulseSaveCounts(items, { force = false } = {}) {
  const now = Date.now()
  const targets = []
  const seen = new Set()
  for (const item of items || []) {
    const target = pulseSaveTarget(item)
    const key = pulseSaveKey(target)
    if (!key || seen.has(key)) continue
    seen.add(key)
    if (!force && now - (saveFetchedAt.get(key) || 0) < SAVE_COUNTS_TTL_MS) continue
    targets.push(target)
    if (targets.length === SAVE_COUNTS_MAX) break
  }
  if (!targets.length) return
  try {
    const counts = await pulseSaveCounts(targets)
    const readAt = Date.now()
    for (const target of targets) {
      const key = pulseSaveKey(target)
      saveFetchedAt.set(key, readAt)
      // Targets nobody saved are left out of the reply.
      const state = counts[`${target.type}:${target.id}`] || NO_SAVE
      saveStates.set(key, { count: state.count, saved: state.saved })
    }
    saveListeners.forEach((listener) => listener())
  } catch {
    // No counts this time; the Backlog buttons still work.
  }
}

/* ============================================================
   Live post state — what a post card shows for its poll, heart and
   reply count. Home's feed is cached and its cards unmount as they
   scroll away, so a vote or heart lives here, not in the card.
   ============================================================ */

const NO_POST_STATE = Object.freeze({})
const postStates = new Map() // post id -> { poll, liked, likeCount, replyCount }
const postStateListeners = new Set()

/** A stable object per id (same reference until it changes), so it suits useSyncExternalStore. */
export function getPostState(id) {
  return (id && postStates.get(id)) || NO_POST_STATE
}

/** Merge a change ({ poll } and / or { liked, likeCount } and / or { replyCount }) into one post's state. */
export function setPostState(id, patch) {
  if (!id || !patch) return
  postStates.set(id, { ...(postStates.get(id) || {}), ...patch })
  postStateListeners.forEach((listener) => listener())
}

/**
 * Replace the state of every post in a page that was just read from the
 * server. Call this with fresh reads only; a cached page would put an old
 * vote back.
 */
export function seedPostStates(posts) {
  let changed = false
  for (const post of posts || []) {
    if (!post?.id) continue
    postStates.set(post.id, {
      poll: post.poll,
      liked: post.liked,
      likeCount: post.likeCount,
      replyCount: post.replyCount,
    })
    changed = true
  }
  if (changed) postStateListeners.forEach((listener) => listener())
}

/** Votes and hearts belong to whoever is signed in. */
export function clearPostStates() {
  postStates.clear()
  ownPostCache.clear()
  postStateListeners.forEach((listener) => listener())
}

export function subscribePostStates(listener) {
  postStateListeners.add(listener)
  return () => postStateListeners.delete(listener)
}

/* ============================================================
   Writes — { data } or { error: { code } }. Never throw.
   ============================================================ */

/**
 * @param {{ game?: object|null, title: string, body?: string, isSpoiler?: boolean,
 *   pollOptions?: string[]|null, pollDays?: 1|3|7|null }} input
 * `game` omitted or null posts with no game. A game that cannot be snapshotted
 * is invalid (the pair check wants both id and title, or neither).
 * `pollOptions` null or empty means no poll. Resolves { data: toPost(item) }.
 */
export async function createPost({ game = null, title, body = '', isSpoiler = false, pollOptions = null, pollDays = null }) {
  const snap = game ? snapshotGame(game) : null
  if ((game && !snap) || !String(title || '').trim()) return fail('invalid')
  const options = Array.isArray(pollOptions)
    ? pollOptions.map((label) => String(label ?? '').trim()).filter(Boolean)
    : []
  const hasPoll = options.length > 0

  const result = await rpcWrite('post_create', {
    p_igdb_game_id: snap ? snap.igdbGameId : null,
    p_game_title: snap ? snap.gameTitle : null,
    p_game_cover_image_id: snap ? snap.gameCoverImageId : null,
    p_title: String(title).trim(),
    p_body: body ?? '',
    p_is_spoiler: !!isSpoiler,
    p_poll_options: hasPoll ? options : null,
    p_poll_days: hasPoll ? pollDays : null,
  })
  if (result.error) return result
  const post = toPost(result.data)
  if (!post) return fail('unknown')
  announce()
  return { data: post }
}

const POST_PATCH = { title: 'title', body: 'body', isSpoiler: 'is_spoiler' }

/** Edit your own post: any of { title, body, isSpoiler }. */
export async function editPost(id, patch = {}) {
  const who = await requireUser()
  if (who.error) return who
  if (!id) return fail('invalid')

  const next = {}
  for (const [key, column] of Object.entries(POST_PATCH)) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue
    next[column] = key === 'isSpoiler' ? !!patch[key] : String(patch[key] ?? '')
  }
  if (Object.keys(next).length === 0) return fail('invalid')

  const { data, error } = await supabase
    .from('posts')
    .update(next)
    .eq('id', id)
    .eq('user_id', who.userId)
    .select('id, title, body, is_spoiler, edited_at')
    .maybeSingle()

  if (error) return fail(classifyError(error))
  if (!data) return fail('not_allowed')
  announce()
  return {
    data: {
      id: data.id,
      title: data.title,
      body: data.body,
      isSpoiler: !!data.is_spoiler,
      editedAt: data.edited_at ?? null,
    },
  }
}

export async function deletePost(id) {
  const who = await requireUser()
  if (who.error) return who
  if (!id) return fail('invalid')

  const { data, error } = await supabase
    .from('posts')
    .delete()
    .eq('id', id)
    .eq('user_id', who.userId)
    .select('id')

  if (error) return fail(classifyError(error))
  if (!data?.length) return fail('not_allowed')
  announce()
  return { data: { id } }
}

/** Vote, change the vote, or (optionId null) take it back. Resolves { data: toPoll }. */
export async function votePoll(postId, optionId = null) {
  if (!postId) return fail('invalid')
  const result = await rpcWrite('post_vote', { p_post_id: postId, p_option_id: optionId || null })
  if (result.error) return result
  return { data: toPoll(result.data) }
}

/**
 * Heart or un-heart a post, optimistically. `onChange({ liked, likeCount })`
 * runs at once with the new state, and again with the old one if the write
 * fails. Resolves { data: { liked, likeCount } } or { error }.
 */
export async function setPostLiked(post, liked, onChange) {
  const prev = { liked: !!post?.liked, likeCount: Number(post?.likeCount) || 0 }
  const want = !!liked
  if (!post?.id) return fail('invalid')
  if (prev.liked === want) return { data: prev }

  const next = { liked: want, likeCount: Math.max(0, prev.likeCount + (want ? 1 : -1)) }
  onChange?.(next)

  const who = await requireUser()
  if (who.error) {
    onChange?.(prev)
    return who
  }

  const { error } = want
    ? await supabase.from('post_likes').insert({ post_id: post.id, user_id: who.userId })
    : await supabase.from('post_likes').delete().eq('post_id', post.id).eq('user_id', who.userId)

  // Already hearted (another tab, a retried tap): the row is there, so the
  // state we showed is the true one.
  if (error && !(want && error.code === '23505')) {
    onChange?.(prev)
    return fail(error.code === '42501' ? 'not_visible' : classifyError(error))
  }
  return { data: next }
}

async function postStillVisible(postId) {
  try {
    const data = await callRpc('post_get', { p_id: postId })
    return !!data?.post
  } catch (err) {
    return err?.code === 'offline' ? 'offline' : false
  }
}

/** Resolves { data: { id, postId } }. */
export async function addReply({ postId, body, replyToUserId = null }) {
  const who = await requireUser()
  if (who.error) return who
  if (!postId || !String(body || '').trim()) return fail('invalid')

  const { data, error } = await supabase
    .from('post_replies')
    .insert({
      post_id: postId,
      user_id: who.userId,
      body,
      reply_to_user_id: replyToUserId || null,
    })
    .select('id, post_id, created_at')
    .single()

  if (error) {
    // RLS: over the daily reply limit, or the post is gone / hidden / blocked.
    if (error.code === '42501' && !/content_blocked|account_suspended/.test(error.message || '')) {
      const visible = await postStillVisible(postId)
      if (visible === 'offline') return fail('offline')
      return fail(visible ? 'limit_reached' : 'not_visible')
    }
    return fail(classifyError(error))
  }
  return { data: { id: data.id, postId: data.post_id, createdAt: data.created_at } }
}

export async function editReply(id, body) {
  const who = await requireUser()
  if (who.error) return who
  if (!id || !String(body || '').trim()) return fail('invalid')

  const { data, error } = await supabase
    .from('post_replies')
    .update({ body })
    .eq('id', id)
    .eq('user_id', who.userId)
    .select('id, body, edited_at')
    .maybeSingle()

  if (error) return fail(classifyError(error))
  if (!data) return fail('not_allowed')
  return { data: { id: data.id, body: data.body, editedAt: data.edited_at ?? null } }
}

export async function deleteReply(id) {
  const who = await requireUser()
  if (who.error) return who
  if (!id) return fail('invalid')

  const { data, error } = await supabase
    .from('post_replies')
    .delete()
    .eq('id', id)
    .eq('user_id', who.userId)
    .select('id')

  if (error) return fail(classifyError(error))
  if (!data?.length) return fail('not_allowed')
  return { data: { id } }
}

/** "Added to Backlog from this Pulse box". Resolves { data: { count, saved } }. */
export async function pulseSave(type, id, igdbGameId) {
  if (!type || id == null) return fail('invalid')
  const result = await rpcWrite('pulse_save', {
    p_type: type,
    p_id: String(id),
    p_igdb_game_id: Number(igdbGameId),
  })
  if (result.error) return result
  return { data: { count: Number(result.data?.count) || 0, saved: true } }
}

export async function pulseUnsave(type, id) {
  if (!type || id == null) return fail('invalid')
  const result = await rpcWrite('pulse_unsave', { p_type: type, p_id: String(id) })
  if (result.error) return result
  return { data: { count: Number(result.data?.count) || 0, saved: false } }
}
