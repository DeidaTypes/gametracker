import { postComment } from './commentService'
import { loadCommentThread } from './commentThread'
import { addReply, getPost, setPostState } from './postService'
import { CONTENT_BLOCKED_MESSAGE, accountSuspendedMessage, ugcErrorMessage } from './moderationService'
import { pulseTalkKey } from './pulseTalk'
import { getSWR, peekSWR } from './swrCache'
import { bumpCommentsCount } from '../hooks/useUserStats'
import { toastPostWriteError } from '../components/posts/PostPoll'
import { showToast } from '../components/Toast'

/**
 * Save a comment written on a Pulse card, and have the page it opens ready.
 *
 * Resolves { posted } (route state for that page) or { error }: a message to
 * show under the box, or true when a toast has already said it.
 */

/** Longest the card waits for the page's data after the comment is saved. */
const READY_MS = 1500

const within = (promise, ms) =>
  Promise.race([promise.catch(() => null), new Promise((resolve) => setTimeout(() => resolve(null), ms))])

async function sendReply(postId, text) {
  const result = await addReply({ postId, body: text })
  if (result.error) {
    const { code } = result.error
    if (code === 'content_blocked') return { error: CONTENT_BLOCKED_MESSAGE }
    if (code === 'account_suspended') return { error: accountSuspendedMessage() }
    if (code === 'limit_reached') {
      showToast("You've reached today's reply limit", 'error', null, null, null, {
        sub: 'You can reply again tomorrow',
      })
    } else {
      toastPostWriteError(code, ["Couldn't send your reply", 'Try again'])
    }
    return { error: true }
  }
  const fresh = await within(getPost(postId), READY_MS)
  const posted = { postedId: result.data.id }
  if (fresh?.post && !fresh.post.removed) {
    posted.post = fresh.post
    posted.replies = fresh.replies
    setPostState(postId, { replyCount: fresh.replies.length })
  }
  return { posted }
}

async function sendComment(type, id, text) {
  let created
  try {
    created = await postComment({
      reviewId: type === 'review' ? id : null,
      activityEventId: type === 'activity' ? id : null,
      body: text,
    })
  } catch (err) {
    const blocked = ugcErrorMessage(err)
    if (blocked) return { error: blocked }
    showToast("Couldn't post your comment", 'error', null, null, null, { sub: err?.message || 'Try again' })
    return { error: true }
  }
  bumpCommentsCount(1)
  // postComment adds itself to the thread when that is already here (it was
  // asked for as the finger touched the bar). If it is not, read it now.
  const key = `comments:${type}:${id}`
  if (!peekSWR(key)?.comments?.some((c) => c.id === created?.id)) {
    await within(getSWR(key, () => loadCommentThread(type, id), { ttlMs: 30000, force: true }), READY_MS)
  }
  return { posted: { postedId: created?.id ?? null } }
}

export function sendPulseComment(item, text) {
  const [type, id] = String(pulseTalkKey(item) || '').split(':')
  if (type === 'post') return sendReply(id, text)
  if (type === 'review' || type === 'activity') return sendComment(type, id, text)
  return Promise.resolve({ error: true })
}
