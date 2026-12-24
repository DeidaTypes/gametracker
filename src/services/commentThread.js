import { getReviewById } from './reviewService'
import { getActivityEventForCard } from './communityService'
import { commentsCacheKey, getCommentsForActivityEvent, getCommentsForReview } from './commentService'
import { getSWR } from './swrCache'

/** The comments page's data: the post at the top and every comment under it. */
export async function loadCommentThread(targetType, targetId) {
  const isReview = targetType === 'review'
  const [header, comments] = await Promise.all([
    isReview ? getReviewById(targetId) : getActivityEventForCard(targetId),
    isReview ? getCommentsForReview(targetId) : getCommentsForActivityEvent(targetId),
  ])
  return { header: header || null, comments: comments || [], missing: !header }
}

/** Same as the comments page's own revalidate window (useCachedResource's default). */
const TTL_MS = 30000

/**
 * Start reading a thread as the finger lands on a reply bar, so it is usually
 * there by the time the page has slid in. The page picks up the same request.
 * `key` is pulseTalkKey's "review:<id>" / "activity:<id>"; anything else is ignored.
 */
export function warmCommentThread(key) {
  const [type, id] = String(key || '').split(':')
  if (!id || (type !== 'review' && type !== 'activity')) return
  getSWR(commentsCacheKey(type, id), () => loadCommentThread(type, id), { ttlMs: TTL_MS }).catch(() => {})
}
