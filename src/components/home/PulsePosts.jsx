import React, { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../Avatar'
import SpoilerOverlay from '../SpoilerOverlay'
import StarRatingDisplay from '../StarRatingDisplay'
import { COVER_FALLBACK } from '../../utils/coverFallback'
import { getGameNavStub } from '../../utils/gameNavStub'
import { getSizedImageUrl } from '../../services/imageUtils'
import { useReactions } from '../../hooks/useReactions'
import { useLikeState, publishLikeState } from '../../hooks/useLikeState'
import { likeReview, unlikeReview } from '../../services/likeService'
import { ActionRow, EVENT_REACTION_EMOJI } from './HomeReviewCard'
import {
  getPostState,
  pulseSaveTarget,
  setPostLiked,
  setPostState,
  subscribePostStates,
} from '../../services/postService'
import PostPoll, { toastPostWriteError } from '../posts/PostPoll'
import { formatActivityDate } from '../../utils/formatActivityDate'
import { useListPreview } from '../../hooks/useListPreview'
import ListArt from '../ListArt'
import { resolveCover } from '../../utils/listCover'
import { warmQaQuestion } from '../../pages/qa/qaCache'
import { showToast } from '../Toast'
import { hapticImpact } from '../../utils/haptics'
import './PulsePosts.css'

const LAZY_IMG = { loading: 'lazy', decoding: 'async' }

/**
 * Set only by PulsePost's `static` prop (the comments page). Null everywhere
 * in the feed, so a card there still navigates exactly as before. When set,
 * the body tap is omitted and the comment control calls `onComment`.
 */
const PulseQuiet = React.createContext(null)

function usePulseQuiet() {
  return useContext(PulseQuiet)
}

function useCommentOpener(navigate, path) {
  const quiet = usePulseQuiet()
  const onComments = (e) => {
    e?.stopPropagation?.()
    if (quiet) {
      quiet.onComment?.()
      return
    }
    navigate(path)
  }
  return { quiet, onComments }
}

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
  const { reactions, toggle } = useReactions('activity', item.reactionTargetId)
  const reaction = reactions.find((r) => r.emoji === EVENT_REACTION_EMOJI)

  // The heart's burst lives in ActionRow (HomeReviewCard.jsx), the one place
  // that animates a heart. This hook only reports the state.
  return {
    active: reaction?.reacted || false,
    count: reaction?.count || 0,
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
      layout="pulse"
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
function PulseCard({ finished = false, children }) {
  return <article className={`pulse-card${finished ? ' pulse-card--finished' : ''}`}>{children}</article>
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

const PULSE_COVER_W = 64
const PULSE_COVER_H = 85

function CardCover({ game, foil = false, coverPriority }) {
  if (!game) return null
  return (
    <span className="pulse-card__art">
      <img
        className="pulse-card__cover"
        src={game.image ? getSizedImageUrl(game.image, PULSE_COVER_W) : COVER_FALLBACK}
        alt=""
        width={PULSE_COVER_W}
        height={PULSE_COVER_H}
        onError={handleImgError}
        {...(coverPriority || LAZY_IMG)}
      />
      {foil && <span className="pulse-card__foil" aria-hidden="true" />}
    </span>
  )
}

function CardCoverFallback({ coverPriority }) {
  return (
    <span className="pulse-card__art">
      <img
        className="pulse-card__cover"
        src={COVER_FALLBACK}
        alt=""
        width={PULSE_COVER_W}
        height={PULSE_COVER_H}
        {...(coverPriority || LAZY_IMG)}
      />
    </span>
  )
}

/** One layout for every post: cover left, text column right. */
function CoverCard({
  finished = false,
  lightImage,
  tap,
  art,
  meta,
  title,
  detail,
  excerpt,
  belowDetail,
  actions,
}) {
  return (
    <PulseCard finished={finished}>
      <CoverLight image={lightImage} />
      {tap}
      {art}
      <div className="pulse-card__text">
        {meta}
        {title && <p className="pulse-card__title">{title}</p>}
        {detail}
        {belowDetail}
        {excerpt}
        {actions}
      </div>
    </PulseCard>
  )
}

function DetailLine({ children }) {
  if (children == null || children === '') return null
  return <p className="pulse-card__detail">{children}</p>
}

function CardStars({ rating }) {
  if (rating == null) return null
  return (
    <span className="pulse-card__detail pulse-card__stars">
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
  const { quiet, onComments } = useCommentOpener(navigate, `/activity/${item.id}/comments`)
  return (
    <CoverCard
      finished
      lightImage={item.game?.image}
      tap={quiet ? null : gameTap(navigate, item.game)}
      art={<CardCover game={item.game} foil coverPriority={coverPriority} />}
      meta={
        <MetaLine navigate={navigate} author={item.author} name={actorLabel(item)} verb="finished" when={when} />
      }
      title={item.game?.title}
      detail={<CardStars rating={item.rating} />}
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
  const { quiet, onComments } = useCommentOpener(navigate, `/reviews/${item.id}/comments`)
  return (
    <CoverCard
      lightImage={item.game?.image}
      tap={quiet ? null : gameTap(navigate, item.game)}
      art={<CardCover game={item.game} coverPriority={coverPriority} />}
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
      detail={<CardStars rating={item.rating} />}
      actions={<PulseActions item={item} isReviewType onComments={onComments} showBacklog />}
    />
  )
}

function ClusterPost({ entry, coverPriority, navigate }) {
  const { members, item: lead } = entry
  const others = members.length - 1
  const othersLabel = others === 1 ? 'and 1 other' : `and ${others} others`
  const { quiet, onComments } = useCommentOpener(navigate, `/activity/${lead.id}/comments`)
  return (
    <CoverCard
      lightImage={lead.game?.image}
      tap={quiet ? null : gameTap(navigate, lead.game)}
      art={<CardCover game={lead.game} coverPriority={coverPriority} />}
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
      detail={<DetailLine>{joinNames(members)}</DetailLine>}
      actions={<PulseActions item={lead} onComments={onComments} showBacklog />}
    />
  )
}

/* ------------------------------------------------------------------ */
/* Slim: started, compact, sessions, list made                         */
/* ------------------------------------------------------------------ */

function StartedPost({ item, coverPriority, navigate }) {
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const { quiet, onComments } = useCommentOpener(navigate, `/activity/${item.id}/comments`)
  return (
    <CoverCard
      lightImage={item.game?.image}
      tap={quiet ? null : gameTap(navigate, item.game)}
      art={<CardCover game={item.game} coverPriority={coverPriority} />}
      meta={<MetaLine navigate={navigate} author={item.author} name={actorLabel(item)} verb="started" when={when} />}
      title={item.game?.title}
      detail={<DetailLine>Started playing</DetailLine>}
      actions={<PulseActions item={item} onComments={onComments} showBacklog />}
    />
  )
}

function SessionsPost({ entry, coverPriority, navigate }) {
  const items = entry.items
  const item = items[0]
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const { quiet, onComments } = useCommentOpener(navigate, `/activity/${item.id}/comments`)
  return (
    <CoverCard
      lightImage={item.game?.image}
      tap={quiet ? null : gameTap(navigate, item.game)}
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
      detail={<DetailLine>{sessionsSubline(items)}</DetailLine>}
      actions={<PulseActions item={item} onComments={onComments} showBacklog />}
    />
  )
}

function CompactPost({ item, coverPriority, navigate }) {
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const isListed = item.type === 'listed'
  const commentPath = isListed && item.listId ? `/list/${item.listId}` : `/activity/${item.id}/comments`
  const { quiet, onComments } = useCommentOpener(navigate, commentPath)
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
  if (!quiet && isListed && item.listId) {
    tap = (
      <CardTap
        label={`Open ${item.listName || 'list'}`}
        onClick={(e) => {
          e.stopPropagation()
          navigate(`/list/${item.listId}`)
        }}
      />
    )
  } else if (!quiet) {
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
      detail={subline ? <DetailLine>{subline}</DetailLine> : null}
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

function listDetailLine(gameCount, preview) {
  if (gameCount == null) return null
  const count = `${gameCount} game${gameCount === 1 ? '' : 's'}`
  const titles = (preview?.games || [])
    .map((g) => g?.title)
    .filter(Boolean)
    .slice(0, 2)
    .join(', ')
  if (titles) return `${count} · ${titles}`
  return count
}

/** List fan scaled to the shared 64×85 cover box. */
function ListCover({ list, coverPriority }) {
  return (
    <span className="pulse-card__fan">
      {list ? <ListArt list={list} size={PULSE_COVER_W} eager={coverPriority?.loading === 'eager'} /> : null}
    </span>
  )
}

function ListPost({ item, preview, gameCount, coverPriority, navigate }) {
  const listName = item.listName || preview?.name || null
  const art = preview ? resolveCover(preview) : null
  const showStack = preview == null || (art && !art.empty)

  const when = formatActivityDate(item.createdAt, { pulse: true })
  const { quiet, onComments } = useCommentOpener(navigate, `/activity/${item.id}/comments`)

  return (
    <CoverCard
      lightImage={art?.lead?.image || art?.photoUrl || null}
      tap={
        !quiet && item.listId ? (
          <CardTap
            label={`Open ${listName || 'list'}`}
            onClick={(e) => {
              e.stopPropagation()
              navigate(`/list/${item.listId}`)
            }}
          />
        ) : null
      }
      art={showStack ? <ListCover list={preview} coverPriority={coverPriority} /> : null}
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
      detail={<DetailLine>{listDetailLine(gameCount, preview)}</DetailLine>}
      actions={<PulseActions item={item} onComments={onComments} />}
    />
  )
}

/* ------------------------------------------------------------------ */
/* Runs, question, review, post                                        */
/* ------------------------------------------------------------------ */

function runDetailLine(items) {
  const titles = items.map((it) => it.game?.title).filter(Boolean)
  if (titles.length < 2) return null
  const n = titles.length
  return `${n} games · ${titles.join(', ')}`
}

/** startedRun / backlogRun: several games by one person — one cover, names in the detail line. */
function RunPost({ entry, coverPriority, navigate }) {
  const items = entry.items
  const item = items[0]
  const n = items.length
  const isStarted = entry.kind === 'startedRun'
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const name = actorLabel(item)
  const { quiet, onComments } = useCommentOpener(navigate, `/activity/${item.id}/comments`)

  return (
    <CoverCard
      lightImage={item.game?.image}
      art={<CardCover game={item.game} coverPriority={coverPriority} />}
      meta={
        <MetaLine
          navigate={navigate}
          author={item.author}
          name={name}
          verb={isStarted ? `started ${n} games` : `added ${n} to Backlog`}
          when={when}
          onVerbClick={
            !quiet && isStarted
              ? (e) => {
                  e.stopPropagation()
                  goUserActivity(navigate, item.author)
                }
              : undefined
          }
          verbLabel={isStarted ? `See ${name}'s activity` : undefined}
        />
      }
      title={item.game?.title}
      detail={<DetailLine>{runDetailLine(items)}</DetailLine>}
      actions={<PulseActions item={item} onComments={onComments} showBacklog={Boolean(item.game)} />}
    />
  )
}

function qaDetailLine(item) {
  const gameTitle = item.qa?.gameTitle
  const raw = item.qa?.answerCount ?? item.answerCount
  const n = raw != null && Number.isFinite(Number(raw)) ? Number(raw) : null
  if (gameTitle && n != null) {
    return `${gameTitle} · ${n} answer${n === 1 ? '' : 's'}`
  }
  return gameTitle || null
}

function QaPost({ item, coverPriority, navigate }) {
  const { questionId, title, igdbGameId, gameTitle, gameCoverImageId } = item.qa
  const isBest = item.type === 'qa_best'
  const name = item.author?.displayName || 'Player'
  const actor = isBest ? `${name}\u2019s` : name
  const verbText = isBest ? 'answer was picked as best on' : 'asked about'
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const quiet = usePulseQuiet()

  const openQuestion = (e) => {
    e?.stopPropagation?.()
    if (quiet) return
    warmQaQuestion({
      id: questionId,
      title,
      igdb_game_id: igdbGameId,
      game_title: gameTitle,
      game_cover_image_id: gameCoverImageId,
    })
    navigate(`/qa/q/${questionId}`)
  }

  const onComments = (e) => {
    e?.stopPropagation?.()
    if (quiet) {
      quiet.onComment?.()
      return
    }
    openQuestion(e)
  }

  return (
    <CoverCard
      lightImage={item.game?.image}
      tap={quiet ? null : <CardTap label={`Open question: ${title}`} onClick={openQuestion} />}
      art={
        item.game ? (
          <CardCover game={item.game} coverPriority={coverPriority} />
        ) : (
          <CardCoverFallback coverPriority={coverPriority} />
        )
      }
      meta={<MetaLine navigate={navigate} author={item.author} name={actor} verb={verbText} tone="journal" when={when} />}
      title={title}
      detail={<DetailLine>{qaDetailLine(item)}</DetailLine>}
      actions={<PulseActions item={item} onComments={onComments} showBacklog={Boolean(item.game)} />}
    />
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
function ReviewExcerpt({ body, hidden }) {
  const ref = useRef(null)
  const [clipped, setClipped] = useState(false)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setClipped(el.scrollHeight > el.clientHeight + 1)
  }, [body])

  const text = <p ref={ref} className="pulse-card__exc">{body}</p>
  return (
    <>
      {hidden ? <SpoilerOverlay label={'Spoilers \u00b7 tap to show'}>{text}</SpoilerOverlay> : text}
      {clipped && <span className="pulse-card__more">Read more</span>}
    </>
  )
}

function ReviewPost({ item, coverPriority, navigate }) {
  const body = (item.body || '').trim()
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const blurred = item.isSpoiler && !item.isOwn && body.length > 0
  const { quiet, onComments } = useCommentOpener(navigate, `/reviews/${item.id}/comments`)

  return (
    <CoverCard
      lightImage={item.game?.image}
      tap={
        quiet ? null : (
          <CardTap
            label={`Open review: ${item.game?.title || 'game'}`}
            onClick={(e) => {
              e?.stopPropagation?.()
              navigate(`/review/${item.id}`)
            }}
          />
        )
      }
      art={
        item.game ? (
          <CardCover game={item.game} coverPriority={coverPriority} />
        ) : (
          <CardCoverFallback coverPriority={coverPriority} />
        )
      }
      meta={
        <MetaLine
          navigate={navigate}
          author={item.author}
          name={actorLabel(item)}
          verb="reviewed"
          tone="opinion"
          when={when}
        />
      }
      title={item.game?.title}
      detail={<CardStars rating={item.rating} />}
      excerpt={body ? <ReviewExcerpt body={body} hidden={blurred} /> : null}
      actions={<PulseActions item={item} isReviewType onComments={onComments} showBacklog />}
    />
  )
}

function PostActions({ item, live, onHeart, onReplies }) {
  return (
    <ActionRow
      layout="pulse"
      likeActive={live.liked}
      likeInteractive
      likeCount={live.likeCount}
      commentCount={live.replyCount}
      onLike={onHeart}
      onComment={onReplies}
      backlogGame={!item.isOwn ? item.game : null}
      backlogSaveTarget={!item.isOwn ? pulseSaveTarget(item) : null}
    />
  )
}

function PostPost({ item, coverPriority, navigate }) {
  const { post } = item
  const quiet = usePulseQuiet()
  const live = usePostLive(item)
  const { poll } = live
  const hasText = post.body.trim().length > 0
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const name = item.author ? actorLabel(item) : '[deleted user]'
  const verb = poll && !hasText ? 'started a poll' : 'posted'
  const blurred = post.isSpoiler && !item.isOwn && hasText

  const openPost = () => {
    if (quiet) return
    navigate(`/post/${item.id}`)
  }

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
    if (quiet) {
      quiet.onComment?.()
      return
    }
    openPost()
  }

  const gameStub = item.game || (post.gameTitle ? { title: post.gameTitle, image: item.game?.image } : null)

  return (
    <CoverCard
      lightImage={item.game?.image}
      tap={quiet ? null : <CardTap label={`Open post: ${post.title}`} onClick={openPost} />}
      art={
        gameStub ? (
          <CardCover game={gameStub} coverPriority={coverPriority} />
        ) : (
          <CardCoverFallback coverPriority={coverPriority} />
        )
      }
      meta={
        <MetaLine
          className="pulse-post__head"
          navigate={navigate}
          author={item.author}
          name={name}
          verb={verb}
          tone="journal"
          when={when}
        />
      }
      title={post.title}
      detail={post.gameTitle ? <DetailLine>{post.gameTitle}</DetailLine> : null}
      excerpt={hasText ? <PostExcerpt post={post} hidden={blurred} /> : null}
      belowDetail={poll ? <PostPoll postId={item.id} poll={poll} isOwn={item.isOwn} /> : null}
      actions={<PostActions item={item} live={live} onHeart={onHeart} onReplies={onReplies} />}
    />
  )
}

/**
 * PulsePost — one shaped pulse entry from shapePulseFeedEntries (plus the
 * 'post' kind HomePulseFeed adds; 'startedRun' and 'backlogRun' come from
 * pulseShape.groupRuns).
 */
function PulsePostBody({ entry, coverPriority, navigate }) {
  switch (entry.kind) {
    case 'finished':
    case 'own':
      return <FinishedPost item={entry.item} coverPriority={coverPriority} navigate={navigate} />
    case 'rated':
      return <RatedPost item={entry.item} coverPriority={coverPriority} navigate={navigate} />
    case 'cluster':
      return <ClusterPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'qa':
      return <QaPost item={entry.item} coverPriority={coverPriority} navigate={navigate} />
    case 'review':
      return <ReviewPost item={entry.item} coverPriority={coverPriority} navigate={navigate} />
    case 'post':
      return <PostPost item={entry.item} coverPriority={coverPriority} navigate={navigate} />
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

export default function PulsePost({ entry, coverPriority, static: isStatic = false, onComment }) {
  const navigate = useNavigate()
  const card = <PulsePostBody entry={entry} coverPriority={coverPriority} navigate={navigate} />
  if (!isStatic) return card
  return <PulseQuiet.Provider value={{ onComment }}>{card}</PulseQuiet.Provider>
}
