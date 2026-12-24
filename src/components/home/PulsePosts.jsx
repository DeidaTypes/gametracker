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
import { pulsePrompt } from '../../utils/pulsePrompt'
import { getPulseTalk, pulseTalkKey, subscribePulseTalk } from '../../services/pulseTalk'
import { warmCommentThread } from '../../services/commentThread'
import { isMutuallyBlocked } from '../../services/blockService'
import PulseReply from './PulseReply'
import { sendPulseComment } from '../../services/pulseReplyService'
import { tapJustDismissedKeyboard } from '../../services/keyboardInset'
import './PulsePosts.css'

const LAZY_IMG = { loading: 'lazy', decoding: 'async' }

/**
 * Set only by PulsePost's `static` prop (the comments page). Null everywhere
 * in the feed, so a card there still navigates exactly as before. When set,
 * the body tap is omitted, the comment control calls `onComment`, and the
 * card keeps its plain action row: that page has its own comment bar.
 */
const PulseQuiet = React.createContext(null)

function usePulseQuiet() {
  return useContext(PulseQuiet)
}

/**
 * Opens a post's comments. `carry` goes along as route state ({ prompt, item },
 * plus the whole `run` for a run), so that page paints this card and this question on its
 * first frame instead of a skeleton.
 */
function useCommentOpener(navigate, path, carry) {
  const quiet = usePulseQuiet()
  // `posted`: what sendPulseComment hands over once a comment written on the card
  // is saved, so that page opens on it.
  const onComments = (e, posted) => {
    e?.stopPropagation?.()
    if (quiet) {
      quiet.onComment?.()
      return
    }
    navigate(path, carry ? { state: { ...carry, ...posted } } : undefined)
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

/* ------------------------------------------------------------------ */
/* The foot: latest comment, then the reply bar                        */
/* ------------------------------------------------------------------ */

function usePulseTalk(item) {
  const key = pulseTalkKey(item)
  return useSyncExternalStore(subscribePulseTalk, () => getPulseTalk(key))
}

/**
 * The newest comment on one line. On a card that already has one it is part of
 * the first paint. On a card that gets its first one later (you commented, or
 * the feed refreshed) the row opens instead of snapping in; that is decided
 * once, so nothing replays on a re-render.
 */
function TalkLine({ latest, count, onOpen, onWarm }) {
  const lateRef = useRef(null)
  if (lateRef.current === null && !latest) lateRef.current = true
  if (!latest) return null
  return (
    <div className="pulse-talk" data-late={lateRef.current || undefined}>
      <div className="pulse-talk__clip">
        <button type="button" className="pulse-talk__line" onPointerDown={onWarm} onClick={onOpen}>
          <Avatar
            name={latest.name}
            avatarUrl={latest.avatarUrl || ''}
            seed={latest.userId || latest.name}
            userId={latest.userId}
            size="xs"
          />
          <span className="pulse-talk__text">
            <b>{latest.name}</b> {latest.text}
          </span>
          {count > 1 && <span className="pulse-talk__all">All {count}</span>}
        </button>
      </div>
    </div>
  )
}

/**
 * The card's foot. `spoiler`: the post is marked as a spoiler, so its comments
 * may be one too and the line is left out (the count shows on the bar instead).
 * `inline` false: a post answered on its own page (a question, a list), so the
 * bar opens that instead of taking the text here.
 */
function PulseFoot({ item, prompt, count, spoiler = false, inline = true, onOpen, ...actions }) {
  const talk = usePulseTalk(item)
  const shown = talk?.latest && !spoiler && !isMutuallyBlocked(talk.latest.userId) ? talk.latest : null
  const onWarm = () => warmCommentThread(pulseTalkKey(item))
  const onSend = async (text, { beforeOpen }) => {
    const result = await sendPulseComment(item, text)
    if (result.error) return result
    await beforeOpen()
    onOpen(null, result.posted)
    return null
  }
  const total = count ?? talk?.count ?? item.commentCount ?? 0
  return (
    <div className="pulse-card__foot">
      <TalkLine latest={shown} count={total} onOpen={onOpen} onWarm={onWarm} />
      <ActionRow
        layout="talk"
        lead={
          <PulseReply
            id={pulseTalkKey(item) || item.id}
            prompt={prompt}
            count={total}
            showCount={!shown}
            onOpen={onOpen}
            onWarm={onWarm}
            onSend={inline ? onSend : undefined}
          />
        }
        {...actions}
      />
    </div>
  )
}

function PulseActions({
  item,
  prompt,
  isReviewType,
  onComments,
  heartReadOnly = false,
  showBacklog = false,
  spoiler = false,
  inline = true,
}) {
  const quiet = usePulseQuiet()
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

  // Backlog is for other people's posts only.
  const backlog = showBacklog && !item.isOwn && item.game ? item.game : null

  const actions = {
    likeActive: active,
    likeInteractive: !heartReadOnly,
    likeCount: count,
    onLike: onHeart,
    backlogGame: backlog,
    backlogSaveTarget: backlog ? pulseSaveTarget(item) : null,
  }

  if (quiet) {
    return (
      <ActionRow layout="pulse" commentCount={item.commentCount ?? 0} onComment={onComments} {...actions} />
    )
  }
  return <PulseFoot item={item} prompt={prompt} spoiler={spoiler} inline={inline} onOpen={onComments} {...actions} />
}

/* ------------------------------------------------------------------ */
/* The card (checkpoint_home_pulse_options.html, option B)             */
/* ------------------------------------------------------------------ */

/**
 * One raised, solid surface. Layers, bottom to top: the content, the body
 * button (.pulse-card__tap, stretched over the whole card), then
 * the controls that sit above it (profile, action row, poll, rail, links).
 * A control is never inside the body button, so its tap cannot open the
 * card or start the press scale.
 */
function PulseCard({ finished = false, children }) {
  return <article className={`pulse-card${finished ? ' pulse-card--finished' : ''}`}>{children}</article>
}

/** All the open space on a card. It opens the comments. */
function CardTap({ label = 'Open comments', onClick, onWarm }) {
  return (
    <button
      type="button"
      className="pulse-card__tap"
      aria-label={label}
      onPointerDown={onWarm}
      onClick={(e) => {
        // That tap was "stop typing", not "open this".
        if (tapJustDismissedKeyboard()) return
        onClick(e)
      }}
    />
  )
}

/** Art, a title or an excerpt that opens its own page, above the card's open space. */
function CardLink({ className, label, onClick, children }) {
  if (!onClick) return children
  return (
    <button
      type="button"
      className={`pulse-card__link ${className || ''}`}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation()
        onClick(e)
      }}
    >
      {children}
    </button>
  )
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

/** One layout for every post: cover left, text column right, the foot across the bottom. */
function CoverCard({
  finished = false,
  tap,
  onThing,
  thingLabel,
  onExcerpt,
  art,
  meta,
  title,
  detail,
  excerpt,
  belowDetail,
  actions,
}) {
  const quiet = usePulseQuiet()
  return (
    <PulseCard finished={finished}>
      {tap}
      {art && (
        <CardLink className="pulse-card__link--art" label={thingLabel} onClick={onThing}>
          {art}
        </CardLink>
      )}
      <div className="pulse-card__text">
        {meta}
        {title && (
          <CardLink className="pulse-card__link--title" onClick={onThing}>
            <p className="pulse-card__title">{title}</p>
          </CardLink>
        )}
        {detail}
        {belowDetail}
        {excerpt && (
          <CardLink className="pulse-card__link--exc" onClick={onExcerpt}>
            {excerpt}
          </CardLink>
        )}
        {quiet && actions}
      </div>
      {!quiet && actions}
    </PulseCard>
  )
}

function DetailLine({ children, late = false }) {
  if (children == null || children === '') return null
  return <p className={late ? 'pulse-card__detail pulse-card__late' : 'pulse-card__detail'}>{children}</p>
}

function CardStars({ rating }) {
  if (rating == null) return null
  return (
    <span className="pulse-card__detail pulse-card__stars">
      <StarRatingDisplay rating={rating} size={14} />
    </span>
  )
}

/** The card's taps: open space to the comments, art and title to the game. Neither on the comments page. */
function gameTaps({ quiet, navigate, item, game, onComments }) {
  const onThing = game && !quiet ? (e) => goGame(navigate, game, e) : undefined
  return {
    tap: quiet ? null : (
      <CardTap onClick={onComments} onWarm={() => warmCommentThread(pulseTalkKey(item))} />
    ),
    onThing,
    thingLabel: game ? `Open ${game.title || 'game'}` : undefined,
  }
}

/* ------------------------------------------------------------------ */
/* Big: finished, own finished, rated, cluster                         */
/* ------------------------------------------------------------------ */

function FinishedPost({ entry, coverPriority, navigate }) {
  const { item } = entry
  const prompt = pulsePrompt(entry)
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const { quiet, onComments } = useCommentOpener(navigate, `/activity/${item.id}/comments`, { prompt, item })
  return (
    <CoverCard
      finished
      {...gameTaps({ quiet, navigate, item, game: item.game, onComments })}
      art={<CardCover game={item.game} foil coverPriority={coverPriority} />}
      meta={
        <MetaLine navigate={navigate} author={item.author} name={actorLabel(item)} verb="finished" when={when} />
      }
      title={item.game?.title}
      detail={<CardStars rating={item.rating} />}
      actions={
        item.isOwn ? (
          <PulseActions item={item} prompt={prompt} onComments={onComments} heartReadOnly />
        ) : (
          <PulseActions item={item} prompt={prompt} onComments={onComments} showBacklog />
        )
      }
    />
  )
}

function RatedPost({ entry, coverPriority, navigate }) {
  const { item } = entry
  const prompt = pulsePrompt(entry)
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const { quiet, onComments } = useCommentOpener(navigate, `/reviews/${item.id}/comments`, { prompt, item })
  return (
    <CoverCard
      {...gameTaps({ quiet, navigate, item, game: item.game, onComments })}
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
      actions={<PulseActions item={item} prompt={prompt} isReviewType onComments={onComments} showBacklog />}
    />
  )
}

function ClusterPost({ entry, coverPriority, navigate }) {
  const prompt = pulsePrompt(entry)
  const { members, item: lead } = entry
  const others = members.length - 1
  const when = formatActivityDate(lead.createdAt, { pulse: true })
  const { quiet, onComments } = useCommentOpener(navigate, `/activity/${lead.id}/comments`, { prompt, item: lead })
  return (
    <CoverCard
      {...gameTaps({ quiet, navigate, item: lead, game: lead.game, onComments })}
      art={<CardCover game={lead.game} coverPriority={coverPriority} />}
      meta={
        <MetaLine
          navigate={navigate}
          author={lead.author}
          name={actorLabel(lead)}
          extra={`+${others}`}
          verb="finished"
          when={when}
        />
      }
      title={lead.game?.title}
      detail={<DetailLine>{joinNames(members)}</DetailLine>}
      actions={<PulseActions item={lead} prompt={prompt} onComments={onComments} showBacklog />}
    />
  )
}

/* ------------------------------------------------------------------ */
/* Slim: started, compact, sessions, list made                         */
/* ------------------------------------------------------------------ */

function StartedPost({ entry, coverPriority, navigate }) {
  const { item } = entry
  const prompt = pulsePrompt(entry)
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const { quiet, onComments } = useCommentOpener(navigate, `/activity/${item.id}/comments`, { prompt, item })
  return (
    <CoverCard
      {...gameTaps({ quiet, navigate, item, game: item.game, onComments })}
      art={<CardCover game={item.game} coverPriority={coverPriority} />}
      meta={<MetaLine navigate={navigate} author={item.author} name={actorLabel(item)} verb="started" when={when} />}
      title={item.game?.title}
      detail={<DetailLine>Started playing</DetailLine>}
      actions={<PulseActions item={item} prompt={prompt} onComments={onComments} showBacklog />}
    />
  )
}

function SessionsPost({ entry, coverPriority, navigate }) {
  const prompt = pulsePrompt(entry)
  const items = entry.items
  const item = items[0]
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const { quiet, onComments } = useCommentOpener(navigate, `/activity/${item.id}/comments`, { prompt, item })
  return (
    <CoverCard
      {...gameTaps({ quiet, navigate, item, game: item.game, onComments })}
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
      actions={<PulseActions item={item} prompt={prompt} onComments={onComments} showBacklog />}
    />
  )
}

function CompactPost({ entry, coverPriority, navigate }) {
  const { item } = entry
  const prompt = pulsePrompt(entry)
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const isListed = item.type === 'listed'
  const commentPath = isListed && item.listId ? `/list/${item.listId}` : `/activity/${item.id}/comments`
  const { quiet, onComments } = useCommentOpener(
    navigate,
    commentPath,
    commentPath.startsWith('/activity/') ? { prompt, item } : null
  )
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

  const taps = gameTaps({ quiet, navigate, item, game: item.game, onComments })

  return (
    <CoverCard
      {...taps}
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
        <PulseActions item={item} prompt={prompt} onComments={onComments} showBacklog={Boolean(item.game) && !isListed} spoiler={isListed} inline={!isListed} />
      }
    />
  )
}

function PulseListGate({ entry, coverPriority, navigate }) {
  const { item } = entry
  const preview = useListPreview(item.listId)
  const gameCount = item.listGameCount ?? preview?.gameCount ?? null
  if (gameCount === 0) return null
  return (
    <ListPost
      entry={entry}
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
function ListCover({ list, coverPriority, late }) {
  return (
    <span className="pulse-card__fan">
      {list ? (
        <span className={late ? 'pulse-card__late' : undefined}>
          <ListArt list={list} size={PULSE_COVER_W} eager={coverPriority?.loading === 'eager'} />
        </span>
      ) : null}
    </span>
  )
}

function ListPost({ entry, preview, gameCount, coverPriority, navigate }) {
  const { item } = entry
  const prompt = pulsePrompt(entry)
  const listName = item.listName || preview?.name || null
  const art = preview ? resolveCover(preview) : null
  // Not there on the first frame (it is on a remount: the preview is cached).
  const late = useRef(!preview).current
  const showStack = preview == null || (art && !art.empty)

  const when = formatActivityDate(item.createdAt, { pulse: true })
  const { quiet, onComments } = useCommentOpener(navigate, `/activity/${item.id}/comments`, { prompt, item })

  return (
    <CoverCard
      tap={
        quiet ? null : (
          <CardTap onClick={onComments} onWarm={() => warmCommentThread(pulseTalkKey(item))} />
        )
      }
      onThing={item.listId && !quiet ? () => navigate(`/list/${item.listId}`) : undefined}
      thingLabel={`Open ${listName || 'list'}`}
      art={showStack ? <ListCover list={preview} coverPriority={coverPriority} late={late} /> : null}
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
      detail={<DetailLine late={late}>{listDetailLine(gameCount, preview)}</DetailLine>}
      actions={<PulseActions item={item} prompt={prompt} onComments={onComments} />}
    />
  )
}

/* ------------------------------------------------------------------ */
/* Runs, question, review, post                                        */
/* ------------------------------------------------------------------ */

const RUN_COVERS = 5
const RUN_VERB = {
  startedRun: (n) => `started ${n} games`,
  finishedRun: (n) => `finished ${n} games`,
  backlogRun: (n) => `added ${n} to Backlog`,
}

/** The run's games as one row of covers. Each opens its game; past five, the last says how many more. */
function RunCovers({ items, coverPriority, navigate, onMore }) {
  const games = items.map((it) => it.game).filter(Boolean)
  const shown = games.slice(0, RUN_COVERS)
  const extra = games.length - RUN_COVERS
  return (
    <div className="pulse-card__run">
      {shown.map((game, i) => {
        const more = extra > 0 && i === RUN_COVERS - 1 ? extra + 1 : 0
        return (
          <button
            key={`${game.id}-${i}`}
            type="button"
            className="pulse-card__run-cover"
            onClick={(e) => (more ? onMore(e) : goGame(navigate, game, e))}
            aria-label={more ? `See ${more} more` : `Open ${game.title || 'game'}`}
          >
            <img
              src={game.image ? getSizedImageUrl(game.image, PULSE_COVER_W) : COVER_FALLBACK}
              alt=""
              width={PULSE_COVER_W}
              height={PULSE_COVER_H}
              onError={handleImgError}
              {...(coverPriority || LAZY_IMG)}
            />
            {more > 0 && <span className="pulse-card__run-more">+{more}</span>}
          </button>
        )
      })}
    </div>
  )
}

/** startedRun / finishedRun / backlogRun: several games by one person, as one post. */
function RunPost({ entry, coverPriority, navigate }) {
  const items = entry.items
  const item = items[0]
  const prompt = pulsePrompt(entry)
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const name = actorLabel(item)
  // The whole run goes along: "Which one should I play first?" needs its covers.
  const { quiet, onComments } = useCommentOpener(navigate, `/activity/${item.id}/comments`, { prompt, item, run: entry })
  const openActivity = (e) => {
    e.stopPropagation()
    goUserActivity(navigate, item.author)
  }

  return (
    <CoverCard
      tap={gameTaps({ quiet, navigate, item, onComments }).tap}
      meta={
        <MetaLine
          navigate={navigate}
          author={item.author}
          name={name}
          verb={RUN_VERB[entry.kind](items.length)}
          when={when}
          onVerbClick={openActivity}
          verbLabel={`See ${name}'s activity`}
        />
      }
      belowDetail={
        <RunCovers items={items} coverPriority={coverPriority} navigate={navigate} onMore={openActivity} />
      }
      actions={<PulseActions item={item} prompt={prompt} onComments={onComments} heartReadOnly={entry.kind === 'finishedRun' && item.isOwn} />}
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

function QaPost({ entry, coverPriority, navigate }) {
  const { item } = entry
  const prompt = pulsePrompt(entry)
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
      actions={<PulseActions item={item} prompt={prompt} onComments={onComments} showBacklog={Boolean(item.game)} inline={false} />}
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

function ReviewPost({ entry, coverPriority, navigate }) {
  const { item } = entry
  const prompt = pulsePrompt(entry)
  const body = (item.body || '').trim()
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const isSpoiler = Boolean(item.hasSpoilers) && !item.isOwn
  const blurred = isSpoiler && body.length > 0
  const { quiet, onComments } = useCommentOpener(navigate, `/reviews/${item.id}/comments`, { prompt, item })

  return (
    <CoverCard
      {...gameTaps({ quiet, navigate, item, game: item.game, onComments })}
      onExcerpt={blurred || quiet ? undefined : () => navigate(`/review/${item.id}`)}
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
      actions={
        <PulseActions
          item={item}
          prompt={prompt}
          isReviewType
          onComments={onComments}
          showBacklog
          spoiler={isSpoiler}
        />
      }
    />
  )
}

function PostActions({ item, prompt, live, spoiler, onHeart, onReplies }) {
  const quiet = usePulseQuiet()
  const backlogGame = !item.isOwn && item.post?.gameTitle ? item.game : null
  const actions = {
    likeActive: live.liked,
    likeInteractive: true,
    likeCount: live.likeCount,
    onLike: onHeart,
    backlogGame,
    backlogSaveTarget: backlogGame ? pulseSaveTarget(item) : null,
  }
  if (quiet) {
    return <ActionRow layout="pulse" commentCount={live.replyCount} onComment={onReplies} {...actions} />
  }
  return (
    <PulseFoot
      item={item}
      prompt={prompt}
      count={live.replyCount}
      spoiler={spoiler}
      onOpen={onReplies}
      {...actions}
    />
  )
}

function PostPost({ entry, coverPriority, navigate }) {
  const { item } = entry
  const prompt = pulsePrompt(entry)
  const { post } = item
  const quiet = usePulseQuiet()
  const live = usePostLive(item)
  const { poll } = live
  const hasText = post.body.trim().length > 0
  const when = formatActivityDate(item.createdAt, { pulse: true })
  const name = item.author ? actorLabel(item) : '[deleted user]'
  const verb = poll && !hasText ? 'started a poll' : 'posted'
  const blurred = post.isSpoiler && !item.isOwn && hasText

  const openPost = (posted) => {
    if (quiet) return
    navigate(`/post/${item.id}`, { state: { prompt, post, ...posted } })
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

  const onReplies = (e, posted) => {
    e?.stopPropagation?.()
    if (quiet) {
      quiet.onComment?.()
      return
    }
    openPost(posted)
  }

  const gameStub = post.gameTitle
    ? item.game || { id: post.igdbGameId, title: post.gameTitle, image: post.coverUrl || null }
    : null

  return (
    <CoverCard
      tap={quiet ? null : <CardTap label={`Open post: ${post.title}`} onClick={() => openPost()} />}
      art={gameStub ? <CardCover game={gameStub} coverPriority={coverPriority} /> : null}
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
      detail={gameStub ? <DetailLine>{gameStub.title}</DetailLine> : null}
      excerpt={hasText ? <PostExcerpt post={post} hidden={blurred} /> : null}
      belowDetail={poll ? <PostPoll postId={item.id} poll={poll} isOwn={item.isOwn} /> : null}
      actions={
        <PostActions
          item={item}
          prompt={prompt}
          live={live}
          spoiler={post.isSpoiler && !item.isOwn}
          onHeart={onHeart}
          onReplies={onReplies}
        />
      }
    />
  )
}

/**
 * PulsePost — one shaped pulse entry from shapePulseFeedEntries (plus the
 * 'post' kind HomePulseFeed adds; the runs come from
 * pulseShape.groupRuns).
 */
function PulsePostBody({ entry, coverPriority, navigate }) {
  switch (entry.kind) {
    case 'finished':
    case 'own':
      return <FinishedPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'rated':
      return <RatedPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'cluster':
      return <ClusterPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'qa':
      return <QaPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'review':
      return <ReviewPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'post':
      return <PostPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'sessions':
      return <SessionsPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'list':
      return <PulseListGate entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'started':
      return <StartedPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'startedRun':
    case 'finishedRun':
    case 'backlogRun':
      return <RunPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
    case 'compact':
      return <CompactPost entry={entry} coverPriority={coverPriority} navigate={navigate} />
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
