import React, {
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react'
import { HiDotsVertical } from 'react-icons/hi'
import { LuChevronLeft, LuMessageCircle } from 'react-icons/lu'
import Skeleton from './Skeleton'
import Avatar from './Avatar'
import PlusBadge from './PlusBadge'
import LevelRing from './level/LevelRing'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { useProfileHeaderScroll } from '../hooks/useProfileHeaderScroll'
import { EASE_CSS, MOTION } from '../motion/xMotion'
import './ProfilePlayerCard.css'

function levelAriaSuffix(level, progress) {
  if (level == null) return ''
  if (level >= 50) return `, Level ${level}`
  if (!progress || progress.isMax) return `, Level ${level}`
  const next = level + 1
  return `, Level ${level}, ${progress.intoLevel} of ${progress.levelCost} XP to Level ${next}`
}

const COMPACT_AVATAR_QUERY = '(max-width: 359px)'

function subscribeCompactAvatar(onChange) {
  const mq = window.matchMedia(COMPACT_AVATAR_QUERY)
  mq.addEventListener('change', onChange)
  return () => mq.removeEventListener('change', onChange)
}

function useCompactAvatarLayout() {
  return useSyncExternalStore(
    subscribeCompactAvatar,
    () => window.matchMedia(COMPACT_AVATAR_QUERY).matches,
    () => false,
  )
}

function ringOuterDiameter(photoSize) {
  let stroke
  let gap
  if (photoSize >= 64) {
    stroke = 3
    gap = 3
  } else if (photoSize >= 56) {
    stroke = 2.5
    gap = 2.5
  } else if (photoSize >= 40) {
    stroke = 2
    gap = 2
  } else if (photoSize >= 32) {
    stroke = 2
    gap = 1.5
  } else {
    stroke = 1.5
    gap = 1
  }
  const edgeExtra = photoSize < 40 ? 1 : 1.5
  const edgeStroke = stroke + edgeExtra
  const r = photoSize / 2 + gap + stroke / 2
  const rawSize = 2 * (r + edgeStroke / 2)
  const ceiled = Math.ceil(rawSize)
  return ceiled % 2 === 0 ? ceiled : ceiled + 1
}

function formatCompactCount(n) {
  const num = Number(n) || 0
  if (num >= 10000) return `${Math.round(num / 1000)}k`
  if (num >= 1000) {
    const k = num / 1000
    return `${k >= 10 ? Math.round(k) : k.toFixed(1)}k`
  }
  return String(Math.round(num))
}

function handlesDiffer(displayName, username) {
  const handle = (username || '').trim()
  if (!handle) return false
  const name = (displayName || '').trim()
  return handle.toLowerCase() !== name.toLowerCase()
}

/**
 * Opacity-only arrival into a box that is already the final size.
 * Present on the first paint: no animation. Arrives later: fade with
 * --motion-arrive. Reduce Motion (OS or in-app): no animation.
 */
function FadeIn({ ready, placeholder = null, children, className }) {
  const { reduced } = useMotionPreference()
  const waited = useRef(!ready)
  if (!ready) waited.current = true
  if (!ready) return placeholder
  const fade = waited.current && !reduced
  const classes = [className, fade ? 'ppc__reveal' : ''].filter(Boolean).join(' ')
  return <span className={classes || undefined}>{children}</span>
}

function countLabel(kind, count) {
  if (kind === 'games') return count === 1 ? 'game' : 'games'
  if (kind === 'hours') return count === 1 ? 'hour' : 'hours'
  if (kind === 'bestAnswers') return count === 1 ? 'best answer' : 'best answers'
  return ''
}

function NumCell({ value, label, loading, onClick, ariaLabel, disabled }) {
  const inner = (
    <>
      <span className="ppc__num-value">
        <FadeIn
          ready={!loading}
          placeholder={<Skeleton variant="text" className="ppc__num-skeleton" />}
        >
          {value}
        </FadeIn>
      </span>
      <span className="ppc__num-label">{label}</span>
    </>
  )

  if (onClick) {
    return (
      <button
        type="button"
        className="ppc__num ppc__num--tappable"
        onClick={onClick}
        disabled={disabled}
        aria-label={ariaLabel}
      >
        {inner}
      </button>
    )
  }

  return <div className="ppc__num">{inner}</div>
}

function AvgRatingNumCell({ avgRating, loading, onClick, disabled }) {
  const value =
    avgRating == null ? (
      '—'
    ) : (
      <>
        {avgRating.toFixed(1)}
        <span className="ppc__num-star" aria-hidden="true">
          ★
        </span>
      </>
    )

  const inner = (
    <>
      <span className="ppc__num-value ppc__num-value--rating">
        <FadeIn
          ready={!loading}
          placeholder={
            <Skeleton variant="text" className="ppc__num-skeleton ppc__num-skeleton--rating" />
          }
        >
          {value}
        </FadeIn>
      </span>
      <span className="ppc__num-label">avg rating</span>
    </>
  )

  if (onClick) {
    return (
      <button
        type="button"
        className="ppc__num ppc__num--tappable"
        onClick={onClick}
        disabled={disabled}
        aria-label={
          avgRating == null
            ? 'Average rating, not available'
            : `Average rating ${avgRating.toFixed(1)}, open ratings chart`
        }
      >
        {inner}
      </button>
    )
  }

  return <div className="ppc__num">{inner}</div>
}

/**
 * ProfilePlayerCard — sticky bar + flat profile summary (avatar, stats, bio slot).
 */
export default function ProfilePlayerCard({
  displayName,
  username,
  avatarUrl,
  avatarSeed,
  isOwnProfile,
  plusActive = false,
  followersCount,
  followingCount,
  followLoading,
  gamesCount,
  hoursPlayed,
  statsLoading,
  avgRating,
  bestAnswersCount,
  joinedYear,
  careerLoading,
  hasUnreadMessages,
  onBack,
  onOverflow,
  onMessages,
  onAvatarClick,
  avatarPending = false,
  onFollowersClick,
  onFollowingClick,
  onGamesClick,
  onHoursClick,
  onRatingClick,
  onBestAnswersClick,
  onLevelClick,
  level,
  progress,
  actions,
  tasteMatch,
  children,
}) {
  const levelSuffix = levelAriaSuffix(level, progress)
  const compactAvatar = useCompactAvatarLayout()
  const { reduced } = useMotionPreference()
  const rootRef = useRef(null)
  const barRef = useRef(null)
  const frostRef = useRef(null)
  const nameRef = useRef(null)
  const avatarWasPending = useRef(false)
  const fade = useRef(null)

  useLayoutEffect(() => {
    const img = rootRef.current?.querySelector('.ppc__avatar .avatar--img')
    if (avatarPending) {
      fade.current?.cancel()
      fade.current = null
    } else if (avatarWasPending.current && !reduced && img && img.complete) {
      fade.current?.cancel()
      fade.current = img.animate(
        [{ opacity: 0.6 }, { opacity: 1 }],
        { duration: MOTION.image, easing: EASE_CSS.fade, fill: 'backwards' },
      )
    }
    avatarWasPending.current = avatarPending
  }, [avatarPending, reduced])

  const avatarSize = compactAvatar ? 'lg' : 'xl'
  const avatarPhotoSize = compactAvatar ? 56 : 64
  const ringOuter = ringOuterDiameter(avatarPhotoSize)

  const { solid, named } = useProfileHeaderScroll({
    barRef,
    frostRef,
    nameRef,
    nameUnderSafeArea: isOwnProfile,
  })

  const nameText = displayName || 'You'
  const nameIsLong = Array.from(nameText).length > 24
  const showHandle = handlesDiffer(displayName, username)

  const hoursValue =
    hoursPlayed == null ? '—' : formatCompactCount(hoursPlayed)

  const barClass = [
    'ppc__bar',
    solid ? 'ppc__bar--solid' : '',
    named ? 'ppc__bar--named' : '',
  ].filter(Boolean).join(' ')

  const sectionClass = [
    'ppc',
    isOwnProfile ? 'ppc--own' : 'ppc--visitor',
  ].join(' ')

  const avatarInner = (
    <Avatar
      avatarUrl={avatarUrl}
      name={displayName || 'User'}
      seed={avatarSeed}
      size={avatarSize}
      alt={`${displayName || 'User'} profile photo`}
      ring={false}
    />
  )

  const avatarBlock = isOwnProfile ? (
    <button
      type="button"
      className={`ppc__avatar${avatarPending ? ' ppc__avatar--pending' : ''} ppc__avatar--editable`}
      onClick={onAvatarClick}
      aria-label={`Change profile photo${levelSuffix}`}
    >
      {avatarInner}
    </button>
  ) : (
    <div
      className="ppc__avatar"
      aria-label={`${displayName || 'User'} profile photo${levelSuffix}`}
    >
      {avatarInner}
    </div>
  )

  const followerWord = followersCount === 1 ? 'follower' : 'followers'

  return (
    <>
      <header ref={barRef} className={barClass}>
        <div ref={frostRef} className="ppc__bar-frost" aria-hidden="true" />
        <div className="ppc__bar-side ppc__bar-side--left">
          {!isOwnProfile && (
            <button
              type="button"
              className="ppc__icon-btn ppc__icon-btn--back"
              onClick={onBack}
              aria-label="Go back"
            >
              <LuChevronLeft size={22} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="ppc__bar-titles">
          <p className="ppc__bar-name">{nameText}</p>
        </div>
        <div className="ppc__bar-side ppc__bar-side--right">
          {!isOwnProfile && (
            <button
              type="button"
              className="ppc__icon-btn ppc__icon-btn--overflow"
              onClick={onOverflow}
              aria-label="More options"
            >
              <HiDotsVertical size={18} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      <section ref={rootRef} className={sectionClass} aria-label="Profile summary">
        <div className="ppc__identity">
          <div
            className="ppc__avatar-wrap"
            style={{
              '--ppc-ring-outer': `${ringOuter}px`,
              '--ppc-avatar-photo': `${avatarPhotoSize}px`,
            }}
          >
            <div className="ppc__avatar-ringed">
              {avatarBlock}
              {level != null && progress != null && (
                <LevelRing
                  level={level}
                  progress={progress.fraction}
                  photoSize={avatarPhotoSize}
                  glint
                />
              )}
            </div>
            {level != null && (
              <button
                type="button"
                className="ppc__level"
                onClick={onLevelClick}
                aria-label={`Level ${level}, open level`}
              >
                <span className="ppc__level-pill">{level}</span>
              </button>
            )}
          </div>

          <div className="ppc__who">
            <h1
              ref={nameRef}
              className={`ppc__name${nameIsLong ? ' ppc__name--long' : ''}`}
            >
              <span className="ppc__name-text">{nameText}</span>
              <PlusBadge active={plusActive} inline />
            </h1>

            {showHandle && (
              <p className="ppc__handle">@{(username || '').trim()}</p>
            )}

            <div className="ppc__social">
              <FadeIn
                ready={!followLoading}
                className="ppc__social-row"
                placeholder={
                  <span className="ppc__social-row" aria-hidden="true">
                    <button type="button" className="ppc__social-ghost" tabIndex={-1} disabled />
                    <button type="button" className="ppc__social-ghost" tabIndex={-1} disabled />
                  </span>
                }
              >
                <button
                  type="button"
                  onClick={onFollowersClick}
                  aria-label={`${followersCount} ${followerWord}, view list`}
                >
                  <b>{formatCompactCount(followersCount ?? 0)}</b> {followerWord}
                </button>
                <button
                  type="button"
                  onClick={onFollowingClick}
                  aria-label={`${followingCount} following, view list`}
                >
                  <b>{formatCompactCount(followingCount ?? 0)}</b> following
                </button>
              </FadeIn>
            </div>

            {isOwnProfile ? (
              (joinedYear != null || tasteMatch) && (
                <p className="ppc__meta">
                  {joinedYear != null && (
                    <span className="ppc__since">Since {joinedYear}</span>
                  )}
                  {joinedYear != null && tasteMatch && (
                    <span className="ppc__meta-sep" aria-hidden="true">
                      {' · '}
                    </span>
                  )}
                  {tasteMatch && <span className="ppc__match">{tasteMatch}</span>}
                </p>
              )
            ) : (
              <p className="ppc__meta ppc__meta--slot">
                <FadeIn ready={joinedYear != null}>
                  <span className="ppc__since">Since {joinedYear}</span>
                </FadeIn>
                {joinedYear != null && tasteMatch && (
                  <span className="ppc__meta-sep" aria-hidden="true">
                    {' · '}
                  </span>
                )}
                {tasteMatch}
              </p>
            )}
          </div>
        </div>

        <div className="ppc__acts">
          {actions}
          {isOwnProfile && (
            <>
              <button
                type="button"
                className="profile-ig-btn profile-ig-btn--secondary profile-ig-btn--icon"
                onClick={onMessages}
                aria-label={hasUnreadMessages ? 'Messages, unread' : 'Messages'}
              >
                <LuMessageCircle size={19} aria-hidden="true" />
                {hasUnreadMessages && (
                  <span className="ppc__messages-dot" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                className="profile-ig-btn profile-ig-btn--secondary profile-ig-btn--icon"
                onClick={onOverflow}
                aria-label="More options"
              >
                <HiDotsVertical size={18} aria-hidden="true" />
              </button>
            </>
          )}
        </div>

        <div className="ppc__more">{children}</div>

        <div className="ppc__numbers" role="group" aria-label="Profile stats">
          <NumCell
            value={formatCompactCount(gamesCount ?? 0)}
            label={countLabel('games', gamesCount ?? 0)}
            loading={statsLoading || gamesCount == null}
            onClick={onGamesClick}
            disabled={statsLoading || gamesCount == null}
            ariaLabel={
              isOwnProfile
                ? `${gamesCount ?? 0} games, open your library`
                : `${gamesCount ?? 0} games, open ${displayName || 'this player'}'s library`
            }
          />
          <NumCell
            value={hoursValue}
            label={countLabel('hours', hoursPlayed ?? 0)}
            loading={statsLoading}
            onClick={onHoursClick}
            disabled={statsLoading || hoursPlayed == null}
            ariaLabel={
              hoursPlayed == null
                ? 'Hours played, not available'
                : `${hoursPlayed} hours played, open diary`
            }
          />
          <AvgRatingNumCell
            avgRating={avgRating}
            loading={careerLoading}
            onClick={onRatingClick}
            disabled={careerLoading || avgRating == null}
          />
          <NumCell
            value={formatCompactCount(bestAnswersCount ?? 0)}
            label={countLabel('bestAnswers', bestAnswersCount ?? 0)}
            loading={careerLoading || bestAnswersCount == null}
            onClick={onBestAnswersClick}
            disabled={careerLoading || bestAnswersCount == null}
            ariaLabel={`${bestAnswersCount ?? 0} ${countLabel('bestAnswers', bestAnswersCount ?? 0)}, open list`}
          />
        </div>
      </section>
    </>
  )
}