import { LuFileText } from 'react-icons/lu'
import { ChevronRight } from 'lucide-react'

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`
}

function buildSubline(summary) {
  if (!summary || typeof summary !== 'object') return null
  const count = Number(summary.count) || 0
  const openPolls = Number(summary.openPolls) || 0
  if (count === 0) return { empty: true, count: 0, openPolls: 0 }
  return { empty: false, count, openPolls }
}

function sublineAria(sub) {
  if (!sub) return 'Loading post counts'
  if (sub.empty) return 'Start the conversation'
  const parts = [plural(sub.count, 'post', 'posts')]
  if (sub.openPolls > 0) parts.push(plural(sub.openPolls, 'open poll', 'open polls'))
  return parts.join(', ')
}

/**
 * Game Detail entry point into /game/:id/posts (checkpoint_posts_and_polls,
 * screen 4). Sits under the Questions row and shares its row styling
 * (.gd-questions-row* in GameDetail.css). The caller reserves layout height;
 * the line fades in once `ready`.
 *
 * summary: { count, openPolls } from posts_game_summary.
 */
export default function GameDetailPostsRow({ summary, ready, onOpen }) {
  const sub = ready ? buildSubline(summary) : null
  const aria = sublineAria(sub)

  return (
    <button
      type="button"
      className="gd-questions-row"
      onClick={onOpen}
      aria-label={`Posts, ${aria}`}
    >
      <span className="gd-questions-row__icon" aria-hidden="true">
        <LuFileText size={20} strokeWidth={1.9} />
      </span>
      <span className="gd-questions-row__text">
        <span className="gd-questions-row__title">Posts</span>
        {sub ? (
          <span className="gd-questions-row__subline text-caption gd-questions-row__subline--visible">
            {sub.empty ? (
              'Start the conversation'
            ) : (
              <>
                {plural(sub.count, 'post', 'posts')}
                {sub.openPolls > 0 ? (
                  <>
                    {' \u00b7 '}
                    <span className="gd-questions-row__open">
                      {plural(sub.openPolls, 'open poll', 'open polls')}
                    </span>
                  </>
                ) : null}
              </>
            )}
          </span>
        ) : (
          <span className="gd-questions-row__subline text-caption" aria-hidden="true">
            {'\u00a0'}
          </span>
        )}
      </span>
      <ChevronRight
        className="gd-questions-row__chevron"
        size={16}
        strokeWidth={2.2}
        aria-hidden="true"
      />
    </button>
  )
}
