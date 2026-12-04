import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check } from 'lucide-react'
import Avatar from '../Avatar'
import SpoilerOverlay from '../SpoilerOverlay'
import StarRatingDisplay from '../StarRatingDisplay'
import { COVER_FALLBACK } from '../../utils/coverFallback'
import { getGameNavStub } from '../../utils/gameNavStub'
import { getSizedImageUrl } from '../../services/imageUtils'
import { useReactions } from '../../hooks/useReactions'
import { useLikeState, publishLikeState } from '../../hooks/useLikeState'
import { likeReview, unlikeReview } from '../../services/likeService'
import { ActionRow, EVENT_REACTION_EMOJI, ViewerStatusLine } from './HomeReviewCard'
import {
  getPostState,
  pulseSaveTarget,
  setPostLiked,
  setPostState,
  subscribePostStates,
} from '../../services/postService'
import PostPoll, { toastPostWriteError } from '../posts/PostPoll'
import { formatActivityDate } from '../../utils/formatActivityDate'
import { useMotionPreference } from '../../hooks/useMotionPreference'
import { useListPreview } from '../../hooks/useListPreview'
import { useViewerGameStatus } from '../../hooks/useViewerGameStatus'
import { warmQaQuestion } from '../../pages/qa/qaCache'
import { showToast } from '../Toast'
import { hapticImpact } from '../../utils/haptics'
import './PulsePosts.css'

const LAZY_IMG = { loading: 'lazy', decoding: 'async' }

function formatDuration(seconds) {
  const s = Number(seconds)
  if (!Number.isFinite(s) || s < 60) return null
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h === 0) return `${m}m`
  if (m === 0) return `${h}h`
  return `${h}h ${m}m`
}

/** "2 sessions · 3h". One session is already said by the verb, so only its length. */
function sessionsSubline(items) {
  const total = items.reduce((sum, it) => {
    const s = Number(it.durationSeconds)
    return Number.isFinite(s) && s > 0 ? sum + s : sum
  }, 0)
  const duration = formatDuration(total)
  if (items.length === 1) return duration
  return duration ? `${items.length} sessions \u00b7 ${duration}` : `${items.length} sessions`
}

function actorLabel(item) {
  return item.isOwn ? 'You' : item.author?.displayName || 'Player'
}

function handleImgError(e) {
  e.target.src = COVER_FALLBACK
}

function goProfile(navigate, author) {
  if (!author) return
  if (author.username) navigate(`/user/${encodeURIComponent(author.username)}`)
  else if (author.id) navigate(`/user/id/${encodeURIComponent(author.id)}`)
}

function goUserActivity(navigate, author) {
  if (!author) return
  if (author.username) navigate(`/user/${encodeURIComponent(author.username)}/activity`)
  else if (author.id) navigate(`/user/id/${encodeURIComponent(author.id)}/activity`)
}

function goGame(navigate, game, e) {
  e?.stopPropagation?.()
  if (!game) return
  navigate(`/game/${game.id}`, { state: getGameNavStub(game) })
}

function joinNames(members) {
  const names = members.map((m) => actorLabel(m))
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

function useActivityHeart(item) {
  const { reduced } = useMotionPreference()
  const { reactions, toggle } = useReactions('activity', item.reactionTargetId)
  const reaction = reactions.find((r) => r.emoji === EVENT_REACTION_EMOJI)
  const active = reaction?.reacted || false
  const count = reaction?.count || 0
  const [heartPop, setHeartPop] = useState(false)
  const prevActiveRef = useRef(active)

  useEffect(() => {
    if (active && !prevActiveRef.current && !item.isOwn && !reduced) {
      setHeartPop(true)
      const t = window.setTimeout(() => setHeartPop(false), 180)
      prevActiveRef.current = active
      return () => window.clearTimeout(t)
    }
    prevActiveRef.current = active
  }, [active, item.isOwn, reduced])

  return {
    active,
    count,
    heartPop,
    toggle: () => toggle(EVENT_REACTION_EMOJI),
  }
}

function useReviewHeart(item) {
  const likeState = useLikeState(item.id)
  const likeInFlightRef = useRef(false)

  const toggle = async (e) => {
    e.stopPropagation()
    if (item.isOwn || likeInFlightRef.current) return
    likeInFlightRef.current = true
    const prev = likeState
    const wasLiked = prev.liked
    if (!wasLiked) hapticImpact('Light')
    publishLikeState(item.id, {
      liked: !wasLiked,
      count: wasLiked ? Math.max(0, prev.count - 1) : prev.count + 1,
    })
    try {
      if (wasLiked) await unlikeReview(item.id)
      else await likeReview(item.id)
    } catch (err) {
      publishLikeState(item.id, prev)
      showToast(wasLiked ? "Couldn't unreact" : "Couldn't react", 'error', null, null, null, {
        sub: err?.message || 'Try again',
      })
    } finally {
      likeInFlightRef.current = false
    }
  }

  return { active: likeState.liked, count: likeState.count || item.likeCount || 0, toggle }
}

function PulseActions({
  item,
  isReviewType,
  onComments,
  showHeart = true,
  heartReadOnly = false,
  showBacklog = false,
}) {
  const activity = useActivityHeart(item)
  const review = useReviewHeart(item)
  const active = isReviewType ? review.active : activity.active
  const count = isReviewType ? review.count : activity.count

  const onHeart = (e) => {
    if (heartReadOnly) return
    if (isReviewType) review.toggle(e)
    else {
      e.stopPropagation()
      activity.toggle()
    }
  }

  if (!showHeart) return null

  // Backlog is for other people's posts only.
  const backlog = showBacklog && !item.isOwn && item.game ? item.game : null

  return (
    <ActionRow
      likeActive={active}
      likeInteractive={!heartReadOnly}
      likeCount={count}
      commentCount={item.commentCount ?? 0}
      onLike={onHeart}
      onComment={onComments}
      backlogGame={backlog}
      backlogSaveTarget={backlog ? pulseSaveTarget(item) : null}
    />
  )
}

/* ------------------------------------------------------------------ */
/* The card (checkpoint_pulse.html, "Proposed")                        */
/* ------------------------------------------------------------------ */

/**
 * One flat surface. Layers, bottom to top: the cover light, the content,
 * the body button (.pulse-card__tap, stretched over the whole card), then
 * the controls that sit above it (profile, action row, poll, rail, links).
 * A control is never inside the body button, so its tap cannot open the
 * card or start the press scale.
 */
function PulseCard({ size, finished = false, children }) {
  const className = `pulse-card pulse-card--${size}${finished ? ' pulse-card--finished' : ''}`
  return <article className={className}>{children}</article>
}

function CoverLight({ image }) {
  if (!image) return null
  return (
    <span
      className="pulse-card__light"
      style={{ backgroundImage: `url("${getSizedImageUrl(image, 45)}")` }}
      aria-hidden="true"
    />
  )
}

function CardTap({ label, onClick }) {
  return <button type="button" className="pulse-card__tap" aria-label={label} onClick={onClick} />
}

function MetaLine({
  navigate,
  author,
  name,
  extra,
  verb,
  tone = 'status',
  when,
  onVerbClick,
  verbLabel,
  className,
}) {
  const verbClass = `pulse-card__verb pulse-post__verb pulse-post__verb--${tone}`
  return (
    <p className={className ? `pulse-card__meta ${className}` : 'pulse-card__meta'}>
      <button
        type="button"
        className="pulse-card__who"
        onClick={(e) => {
          e.stopPropagation()
          goProfile(navigate, author)
        }}
        aria-label={author?.displayName ? `View ${author.displayName}'s profile` : 'View profile'}
      >
        <Avatar user={author} size="xs" />
        <span className="pulse-card__name">{name}</span>
      </button>
      {extra && <span className="pulse-card__extra">{extra}</span>}
      {onVerbClick ? (
        <button
          type="button"
          className={`${verbClass} pulse-card__verb-btn`}
          onClick={onVerbClick}
          aria-label={verbLabel}
        >
          {verb}
        </button>
      ) : (
        <span className={verbClass}>{verb}</span>
      )}
      {when && <span className="pulse-card__time">{when}</span>}
    </p>
  )
}

function CardCover({ game, big = false, foil = false, coverPriority }) {
  if (!game) return null
  const w = big ? 72 : 46
  const h = big ? 96 : 61
  return (
    <span className="pulse-card__art">
      <img
        className="pulse-card__cover"
        src={game.image ? getSizedImageUrl(game.image, w) : COVER_FALLBACK}
        alt=""
        width={w}
        height={h}
        onError={handleImgError}
        {...(coverPriority || LAZY_IMG)}
      />
      {foil && <span className="pulse-card__foil" aria-hidden="true" />}
    </span>
  )
}

/** Slim and big cards: cover on the left, a text column on the right. */
function CoverCard({
  big = false,
  finished = false,
  lightImage,
  tap,
  art,
  meta,
  title,
  stars,
  subline,
  viewerStatus,
  actions,
}) {
  return (
    <PulseCard size={big ? 'big' : 'slim'} finished={finished}>
      <CoverLight image={lightImage} />
      {tap}
      {art}
      <div className="pulse-card__text">
        {meta}
        {title && <p className="pulse-card__title">{title}</p>}
        {stars}
        {subline && <p className="pulse-card__sub">{subline}</p>}
        {viewerStatus}
        {actions}
      </div>
    </PulseCard>
  )
}

function CardStars({ rating }) {
  if (rating == null) return null
  return (
    <span className="pulse-card__stars">
      <StarRatingDisplay rating={rating} size={14} />
    </span>
  )
}

function gameTap(navigate, game) {
  if (!game) return null
  return <CardTap label={`Open ${game.title || 'game'}`} onClick={(e) => goGame(navigate, game, e)} />
}

/* ------------------------------------------------------------------ */
/* Big: finished, own finished, rated, cluster                         */
/* ------------------------------------------------------------------ */

function FinishedPost({ item, coverPriority, navigate }) {
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const onComments = (e) => {
    e?.stopPropagation?.()
    navigate(`/activity/${item.id}/comments`)
  }
  return (
    <CoverCard
      big
      finished
      lightImage={item.game?.image}
      tap={gameTap(navigate, item.game)}
      art={<CardCover game={item.game} big foil coverPriority={coverPriority} />}
      meta={
        <MetaLine navigate={navigate} author={item.author} name={actorLabel(item)} verb="finished" when={when} />
      }
      title={item.game?.title}
      stars={<CardStars rating={item.rating} />}
      viewerStatus={<ViewerStatusLine gameId={item.game?.id} isOwn={item.isOwn} />}
      actions={
        item.isOwn ? (
          <PulseActions item={item} onComments={onComments} heartReadOnly />
        ) : (
          <PulseActions item={item} onComments={onComments} showBacklog />
        )
      }
    />
  )
}

function RatedPost({ item, coverPriority, navigate }) {
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const onComments = (e) => {
    e?.stopPropagation?.()
    navigate(`/reviews/${item.id}/comments`)
  }
  return (
    <CoverCard
      big
      lightImage={item.game?.image}
      tap={gameTap(navigate, item.game)}
      art={<CardCover game={item.game} big coverPriority={coverPriority} />}
      meta={
        <MetaLine
          navigate={navigate}
          author={item.author}
          name={actorLabel(item)}
          verb="rated"
          tone="opinion"
          when={when}
        />
      }
      title={item.game?.title}
      stars={<CardStars rating={item.rating} />}
      viewerStatus={<ViewerStatusLine gameId={item.game?.id} isOwn={item.isOwn} />}
      actions={<PulseActions item={item} isReviewType onComments={onComments} />}
    />
  )
}

function ClusterPost({ entry, coverPriority, navigate }) {
  const { members, item: lead } = entry
  const others = members.length - 1
  const othersLabel = others === 1 ? 'and 1 other' : `and ${others} others`
  const onComments = (e) => {
    e?.stopPropagation?.()
    navigate(`/activity/${lead.id}/comments`)
  }
  return (
    <CoverCard
      big
      lightImage={lead.game?.image}
      tap={gameTap(navigate, lead.game)}
      art={<CardCover game={lead.game} big coverPriority={coverPriority} />}
      meta={
        <MetaLine
          navigate={navigate}
          author={lead.author}
          name={actorLabel(lead)}
          extra={othersLabel}
          verb="finished"
          when="this week"
        />
      }
      title={lead.game?.title}
      subline={joinNames(members)}
      viewerStatus={<ViewerStatusLine gameId={lead.game?.id} isOwn={lead.isOwn} />}
      actions={<PulseActions item={lead} onComments={onComments} showBacklog />}
    />
  )
}

/* ------------------------------------------------------------------ */
/* Slim: started, compact, sessions, list made                         */
/* ------------------------------------------------------------------ */

function StartedPost({ item, coverPriority, navigate }) {
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const onComments = (e) => {
    e?.stopPropagation?.()
    navigate(`/activity/${item.id}/comments`)
  }
  return (
    <CoverCard
      lightImage={item.game?.image}
      tap={gameTap(navigate, item.game)}
      art={<CardCover game={item.game} coverPriority={coverPriority} />}
      meta={<MetaLine navigate={navigate} author={item.author} name={actorLabel(item)} verb="started" when={when} />}
      title={item.game?.title}
      actions={<PulseActions item={item} onComments={onComments} showBacklog />}
    />
  )
}

function SessionsPost({ entry, coverPriority, navigate }) {
  const items = entry.items
  const item = items[0]
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const onComments = (e) => {
    e?.stopPropagation?.()
    navigate(`/activity/${item.id}/comments`)
  }
  return (
    <CoverCard
      lightImage={item.game?.image}
      tap={gameTap(navigate, item.game)}
      art={<CardCover game={item.game} coverPriority={coverPriority} />}
      meta={
        <MetaLine
          navigate={navigate}
          author={item.author}
          name={actorLabel(item)}
          verb={entry.started ? 'started and played' : 'played'}
          when={when}
        />
      }
      title={item.game?.title}
      subline={sessionsSubline(items)}
      actions={<PulseActions item={item} onComments={onComments} showBacklog />}
    />
  )
}

function CompactPost({ item, coverPriority, navigate }) {
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const isListed = item.type === 'listed'
  const onComments = (e) => {
    e?.stopPropagation?.()
    if (isListed && item.listId) navigate(`/list/${item.listId}`)
    else navigate(`/activity/${item.id}/comments`)
  }
  const verb = isListed
    ? item.listKind === 'created'
      ? 'made a list'
      : 'added to a list'
    : item.type === 'played'
      ? 'played'
      : item.type === 'backlogged'
        ? 'wants to play'
        : item.type || 'updated'

  const title = item.game?.title || (isListed ? item.listName : '') || ''
  let subline = null
  if (isListed && item.listKind === 'added' && item.game && item.listName) subline = item.listName
  else if (item.type === 'played') subline = formatDuration(item.durationSeconds)

  let tap = null
  if (isListed && item.listId) {
    tap = (
      <CardTap
        label={`Open ${item.listName || 'list'}`}
        onClick={(e) => {
          e.stopPropagation()
          navigate(`/list/${item.listId}`)
        }}
      />
    )
  } else {
    tap = gameTap(navigate, item.game)
  }

  return (
    <CoverCard
      lightImage={item.game?.image}
      tap={title ? tap : null}
      art={<CardCover game={item.game} coverPriority={coverPriority} />}
      meta={
        <MetaLine
          navigate={navigate}
          author={item.author}
          name={actorLabel(item)}
          verb={verb}
          tone={isListed ? 'journal' : 'status'}
          when={when}
        />
      }
      title={title}
      subline={subline}
      actions={
        <PulseActions item={item} onComments={onComments} showBacklog={Boolean(item.game) && !isListed} />
      }
    />
  )
}

function PulseListGate({ item, coverPriority, navigate }) {
  const preview = useListPreview(item.listId)
  const gameCount = item.listGameCount ?? preview?.gameCount ?? null
  if (gameCount === 0) return null
  return (
    <ListPost
      item={item}
      preview={preview}
      gameCount={gameCount}
      coverPriority={coverPriority}
      navigate={navigate}
    />
  )
}

const STACK_SLOTS = ['front', 'mid', 'back']

/** Up to three of the list's covers, front one on top. Space is held while the list loads. */
function ListStack({ images, coverPriority }) {
  return (
    <span className="pulse-card__stack">
      {images
        .map((src, i) => ({ src, slot: STACK_SLOTS[i] }))
        .reverse()
        .map(({ src, slot }) => (
          <img
            key={slot}
            className={`pulse-card__stack-cover pulse-card__stack-cover--${slot}`}
            src={getSizedImageUrl(src, 46)}
            alt=""
            onError={handleImgError}
            {...(slot === 'front' && coverPriority ? coverPriority : LAZY_IMG)}
          />
        ))}
    </span>
  )
}

function ListPost({ item, preview, gameCount, coverPriority, navigate }) {
  const listName = item.listName || preview?.name || null
  const images = (preview?.previewGames || []).map((g) => g?.image).filter(Boolean)
  if (images.length === 0 && preview?.coverImageUrl) images.push(preview.coverImageUrl)
  const stackImages = images.slice(0, 3)
  const showStack = preview == null || stackImages.length > 0

  const when = formatActivityDate(item.createdAt, { pulse: true })
  const onComments = (e) => {
    e?.stopPropagation?.()
    navigate(`/activity/${item.id}/comments`)
  }

  return (
    <CoverCard
      lightImage={stackImages[0]}
      tap={
        item.listId ? (
          <CardTap
            label={`Open ${listName || 'list'}`}
            onClick={(e) => {
              e.stopPropagation()
              navigate(`/list/${item.listId}`)
            }}
          />
        ) : null
      }
      art={showStack ? <ListStack images={stackImages} coverPriority={coverPriority} /> : null}
      meta={
        <MetaLine
          navigate={navigate}
          author={item.author}
          name={actorLabel(item)}
          verb="made a list"
          tone="journal"
          when={when}
        />
      }
      title={listName || 'Untitled list'}
      subline={gameCount != null ? `${gameCount} game${gameCount === 1 ? '' : 's'}` : null}
      actions={<PulseActions item={item} onComments={onComments} />}
    />
  )
}

/* ------------------------------------------------------------------ */
/* Page: runs, question, post                                          */
/* ------------------------------------------------------------------ */

function RailCover({ game, isOwn, navigate, coverPriority }) {
  const status = useViewerGameStatus(isOwn ? null : game?.id)
  if (!game) return null
  const yours = status != null && status !== 'dropped'
  return (
    <button
      type="button"
      className="pulse-card__rail-item"
      onClick={(e) => goGame(navigate, game, e)}
      aria-label={yours ? `${game.title}, in your library` : game.title}
    >
      <span className="pulse-card__rail-art">
        <img
          className="pulse-card__rail-cover"
          src={game.image ? getSizedImageUrl(game.image, 76) : COVER_FALLBACK}
          alt=""
          width={76}
          height={101}
          onError={handleImgError}
          {...(coverPriority || LAZY_IMG)}
        />
        {yours && (
          <span className="pulse-card__yours" aria-hidden="true">
            <Check size={12} strokeWidth={2.6} />
          </span>
        )}
      </span>
      <span className="pulse-card__rail-caption">{game.title}</span>
    </button>
  )
}

/** startedRun / backlogRun: several games by one person, as a rail of covers. */
function RunPost({ entry, coverPriority, navigate }) {
  const items = entry.items
  const item = items[0]
  const n = items.length
  const isStarted = entry.kind === 'startedRun'
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const name = actorLabel(item)
  const onComments = (e) => {
    e?.stopPropagation?.()
    navigate(`/activity/${item.id}/comments`)
  }

  return (
    <PulseCard size="page">
      <CoverLight image={item.game?.image} />
      <MetaLine
        navigate={navigate}
        author={item.author}
        name={name}
        verb={isStarted ? `started ${n} games` : `added ${n} to Backlog`}
        when={when}
        onVerbClick={
          isStarted
            ? (e) => {
                e.stopPropagation()
                goUserActivity(navigate, item.author)
              }
            : undefined
        }
        verbLabel={isStarted ? `See ${name}'s activity` : undefined}
      />
      <div className="pulse-card__rail">
        {items.map((it, i) => (
          <RailCover
            key={it.id}
            game={it.game}
            isOwn={item.isOwn}
            navigate={navigate}
            coverPriority={i === 0 ? coverPriority : undefined}
          />
        ))}
      </div>
      <PulseActions item={item} onComments={onComments} />
    </PulseCard>
  )
}

function ChipCover({ image }) {
  if (!image) return null
  return (
    <img
      className="pulse-card__chip-cover"
      src={getSizedImageUrl(image, 18)}
      alt=""
      width={18}
      height={24}
      onError={handleImgError}
      {...LAZY_IMG}
    />
  )
}

const QA_STATUS_HINT = {
  played: "You've played this",
  currently: "You're playing this",
}

function QaPost({ item, navigate }) {
  const { questionId, title, igdbGameId, gameTitle, gameCoverImageId } = item.qa
  const isBest = item.type === 'qa_best'
  const name = item.author?.displayName || 'Player'
  const actor = isBest ? `${name}\u2019s` : name
  const verbText = isBest ? 'answer was picked as best on' : 'asked about'
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const status = useViewerGameStatus(igdbGameId ?? null)
  const statusHint = QA_STATUS_HINT[status] || null

  const openQuestion = (e) => {
    e?.stopPropagation?.()
    warmQaQuestion({
      id: questionId,
      title,
      igdb_game_id: igdbGameId,
      game_title: gameTitle,
      game_cover_image_id: gameCoverImageId,
    })
    navigate(`/qa/q/${questionId}`)
  }

  const chipInner = (
    <>
      <ChipCover image={item.game?.image} />
      <span className="pulse-card__chip-name">{gameTitle}</span>
    </>
  )

  return (
    <PulseCard size="page">
      <CoverLight image={item.game?.image} />
      <CardTap label={`Open question: ${title}`} onClick={openQuestion} />
      <MetaLine navigate={navigate} author={item.author} name={actor} verb={verbText} tone="journal" when={when} />
      {gameTitle &&
        (isBest ? (
          <span className="pulse-card__chip">{chipInner}</span>
        ) : (
          <button
            type="button"
            className="pulse-card__chip pulse-card__chip--link"
            onClick={(e) => {
              e.stopPropagation()
              if (igdbGameId != null) {
                navigate(`/game/${igdbGameId}`, {
                  state: getGameNavStub({ id: igdbGameId, title: gameTitle, image: item.game?.image }),
                })
              }
            }}
          >
            {chipInner}
          </button>
        ))}
      <p className="pulse-card__title">{title}</p>
      {!isBest && statusHint && (
        <div className="pulse-card__qa-foot">
          <span className="pulse-card__qa-hint">
            <Check aria-hidden="true" />
            {statusHint}
          </span>
          <button type="button" className="pulse-card__ans" onClick={openQuestion}>
            <span className="pulse-card__ans-pill">Answer</span>
          </button>
        </div>
      )}
    </PulseCard>
  )
}

// One heart at a time per post, even if the card remounts mid-write.
const likingNow = new Set()

/** The post's poll, heart and reply count: live state when there is any, else what the feed row carried. */
function usePostLive(item) {
  const live = useSyncExternalStore(subscribePostStates, () => getPostState(item.id))
  const { post } = item
  return {
    poll: 'poll' in live ? live.poll : post.poll,
    liked: 'liked' in live ? live.liked : post.liked,
    likeCount: 'likeCount' in live ? live.likeCount : post.likeCount,
    replyCount: 'replyCount' in live ? live.replyCount : post.replyCount,
  }
}

function PostExcerpt({ post, hidden }) {
  const ref = useRef(null)
  const [clipped, setClipped] = useState(false)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setClipped(el.scrollHeight > el.clientHeight + 1)
  }, [post.body])

  const text = <p ref={ref} className="pulse-card__exc">{post.body}</p>
  const more = post.bodyLength > post.body.length || clipped

  return (
    <>
      {hidden ? <SpoilerOverlay label={'Spoilers \u00b7 tap to show'}>{text}</SpoilerOverlay> : text}
      {more && <span className="pulse-card__more">Read more {'\u00b7'} {post.readMinutes} min</span>}
    </>
  )
}

/**
 * The post card, also rendered by Profile's posts tab and GamePosts. Those
 * pages hide the meta line (.pulse-post__head) and the game chip
 * (.pulse-post__grow) through those class names.
 */
function PostPost({ item, navigate }) {
  const { post } = item
  const live = usePostLive(item)
  const { poll } = live
  const hasText = post.body.trim().length > 0
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const name = item.author ? actorLabel(item) : '[deleted user]'
  const verb = poll && !hasText ? 'started a poll' : 'posted'
  // Same rule as a review: the author is not asked to click through their own spoiler.
  const blurred = post.isSpoiler && !item.isOwn && hasText

  const openPost = () => navigate(`/post/${item.id}`)

  const onHeart = async (e) => {
    e.stopPropagation()
    if (likingNow.has(item.id)) return
    likingNow.add(item.id)
    if (!live.liked) hapticImpact('Light')
    const result = await setPostLiked(
      { id: item.id, liked: live.liked, likeCount: live.likeCount },
      !live.liked,
      (next) => setPostState(item.id, next)
    )
    likingNow.delete(item.id)
    if (result.error) {
      toastPostWriteError(result.error.code, [live.liked ? "Couldn't unreact" : "Couldn't react", 'Try again'])
    }
  }

  const onReplies = (e) => {
    e?.stopPropagation?.()
    openPost()
  }

  return (
    <PulseCard size="page">
      <CoverLight image={item.game?.image} />
      <CardTap label={`Open post: ${post.title}`} onClick={openPost} />
      <MetaLine
        className="pulse-post__head"
        navigate={navigate}
        author={item.author}
        name={name}
        verb={verb}
        tone="journal"
        when={when}
      />
      <span className="pulse-card__chip pulse-post__grow">
        <ChipCover image={item.game?.image} />
        <span className="pulse-card__chip-name">{post.gameTitle}</span>
      </span>
      <p className="pulse-card__title">{post.title}</p>
      {hasText && <PostExcerpt post={post} hidden={blurred} />}
      {poll && <PostPoll postId={item.id} poll={poll} isOwn={item.isOwn} />}
      <ActionRow
        likeActive={live.liked}
        likeInteractive
        likeCount={live.likeCount}
        commentCount={live.replyCount}
        onLike={onHeart}
        onComment={onReplies}
        backlogGame={!item.isOwn ? item.game : null}
        backlogSaveTarget={!item.isOwn ? pulseSaveTarget(item) : null}
      />
    </PulseCard>
  )
}

/**
 * PulsePost — one shaped pulse entry from shapePulseFeedEntries (plus the
 * 'post' and 'backlogRun' kinds HomePulseFeed adds).
 */
export default function PulsePost({ entry, coverPriority }) {
  const navigate = useNavigate()
  switch (entry.kind) {
    case 'finished':
    case 'own':
      return <FinishedPost item={entry.item} coverPriority={coverPriority} navigate={navigate} />
    case 'rated':
      return <RatedPost item={entry.item} coverPriority={coverPriority} navigate={navigate} />
    case 'cluster':
      return <ClusterPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'qa':
      return <QaPost item={entry.item} navigate={navigate} />
    case 'post':
      return <PostPost item={entry.item} navigate={navigate} />
    case 'sessions':
      return <SessionsPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'list':
      return <PulseListGate item={entry.item} coverPriority={coverPriority} navigate={navigate} />
    case 'started':
      return <StartedPost item={entry.item} coverPriority={coverPriority} navigate={navigate} />
    case 'startedRun':
    case 'backlogRun':
      return <RunPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'compact':
      return <CompactPost item={entry.item} coverPriority={coverPriority} navigate={navigate} />
    default:
      return null
  }
}
