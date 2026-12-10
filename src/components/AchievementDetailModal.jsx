import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { LuChevronRight, LuTrophy } from 'react-icons/lu'
import { Layers, MessageCircleQuestion, Pencil, Pin, Share, Target } from 'lucide-react'
import CenteredModal from './CenteredModal'
import AchievementNoteModal from './AchievementNoteModal'
import AchievementCollectPickerModal, { useCollectionMembership } from './AchievementCollectPickerModal'
import { AchTextAction, AchTile } from './AchUi'
import ShareMenu from './ShareMenu'
import { showToast } from './Toast'
import { runAfterSlide } from '../motion/xMotion'
import { useAuth } from '../contexts/AuthContext'
import { useCachedResource } from '../hooks/useCachedResource'
import { shareAchievement } from './AchievementShareCard'
import { openQaAsk } from '../pages/qa/qaComposer'
import { isQaQuestionHidden } from '../pages/qa/qaHides'
import { qaSearch, qaSearchKey } from '../services/qaService'
import { getProfile } from '../services/profileService'
import { buildAttachment } from '../utils/dmAttachment'
import {
  getCoversByIgdbIdsCached,
  peekPlatformCover,
  getPlatformNotesCached,
  getPlatformShowcaseCached,
  getPlatformTrackedCached,
  peekPlatformNotes,
  peekPlatformShowcase,
  peekPlatformTracked,
  savePlatformNote,
  setPlatformShowcase,
  trackAchievement,
  untrackAchievement,
} from '../services/platformService'
import { hapticImpact } from '../utils/haptics'
import {
  PLATFORM_NAMES,
  RARITY_LABEL,
  askTitle,
  formatPercent,
  itemKey,
  rarityTier,
  showcaseFor,
} from '../utils/platformDisplay'
import '../pages/qa/qaComposerModal.css'
import './AchievementDetailModal.css'

/** The rarity class for a percent ('' when the percent is unknown). */
export function rarityClass(percent) {
  const tier = rarityTier(percent)
  return tier ? `ach-rarity--${tier}` : ''
}

function capitalize(word) {
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : ''
}

/**
 * An achievement's icon: the image when there is one, else a trophy in a
 * well. `size` is the box in px, `radius` the image corner in px.
 */
export function AchievementIcon({ iconUrl, size = 28, radius = 8, trophySize = 16 }) {
  const [failed, setFailed] = useState(false)
  const box = { width: size, height: size }

  if (iconUrl && !failed) {
    return (
      <img
        className="ach-icon ach-icon--img"
        src={iconUrl}
        alt=""
        loading="lazy"
        decoding="async"
        style={{ ...box, borderRadius: radius }}
        onError={() => setFailed(true)}
      />
    )
  }
  return (
    <span className="ach-icon ach-icon--well" style={{ ...box, borderRadius: radius }} aria-hidden="true">
      <LuTrophy size={trophySize} />
    </span>
  )
}

function formatUnlocked(iso) {
  if (!iso) return null
  const when = new Date(iso)
  if (Number.isNaN(when.getTime())) return null
  return when.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

// ── The owner's marks: notes, tracking and Showcase picks ───────────────────
// The popup's action tiles and the lists that mark a note read these. Every
// read starts from its peek (a remount paints at once) and is then refreshed
// by the cached reader; every write is optimistic and rolled back on failure.

const SAVE_ERROR = "Couldn't save. Try again."
const SHOWCASE_MAX = 3
// The order the server hands pins back in: by provider, then slot.
const SERVER_ORDER = ['psn', 'steam', 'xbox']
const EMPTY_MARKS = { userId: null, notes: undefined, tracked: undefined }
const EMPTY_SHOWCASE = { userId: null, picks: undefined }
const noop = () => {}

/** The three fields that name one achievement, as the services take them. */
function itemRef({ provider, gameId, achievementId }) {
  return { provider, gameId, achievementId }
}

/** True when two read results hold the same data (a Map compares by entries). */
function sameValue(a, b) {
  if (a === b) return true
  const plain = (v) => (v instanceof Map ? [...v] : v)
  try {
    return JSON.stringify(plain(a)) === JSON.stringify(plain(b))
  } catch {
    return false
  }
}

/**
 * The signed-in player's notes (Map of itemKey -> text) and tracked locked
 * achievements (newest first), plus the writers the popup uses. `enabled` is
 * true only on the player's own screens; otherwise nothing is read and
 * `notes` and `tracked` stay undefined.
 *
 * @returns {{ notes: Map<string,string>|undefined, tracked: Array|undefined,
 *   saveNote: (item, text: string) => Promise<string>,
 *   setTracked: (item, on: boolean) => Promise<boolean> }}
 */
export function useAchievementMarks(userId, enabled) {
  const on = Boolean(userId) && enabled
  const [data, setData] = useState(() =>
    on
      ? { userId, notes: peekPlatformNotes(userId), tracked: peekPlatformTracked(userId) }
      : EMPTY_MARKS,
  )
  // Saves in flight per field: a read that lands during one is not applied.
  const writes = useRef({ notes: 0, tracked: 0 })
  const busy = useRef(new Set())
  const current = on && data.userId === userId ? data : EMPTY_MARKS
  const trackedRef = useRef(current.tracked)
  trackedRef.current = current.tracked

  const patch = useCallback(
    (fields) => {
      setData((prev) => {
        const base = prev.userId === userId ? prev : { ...EMPTY_MARKS, userId }
        if (base === prev && Object.keys(fields).every((k) => sameValue(prev[k], fields[k]))) return prev
        return { ...base, ...fields }
      })
    },
    [userId],
  )

  useEffect(() => {
    if (!on) return undefined
    let alive = true
    const read = (cached, field, painted) =>
      cached(userId)
        .then((value) => {
          if (!alive || writes.current[field] > 0) return
          runAfterSlide(
            () => {
              if (!alive || writes.current[field] > 0) return
              patch({ [field]: value })
            },
            { placeholder: !painted },
          )
        })
        .catch((err) => console.error(`[achievements] ${field} failed:`, err))
    read(getPlatformNotesCached, 'notes', peekPlatformNotes(userId) !== undefined)
    read(getPlatformTrackedCached, 'tracked', peekPlatformTracked(userId) !== undefined)
    return () => {
      alive = false
    }
  }, [on, userId, patch])

  // After a save the cached read is refreshed so a later Back paints it.
  const refresh = useCallback(
    (cached, field) => {
      cached(userId, { force: true })
        .then((value) => {
          if (writes.current[field] === 0) patch({ [field]: value })
        })
        .catch(noop)
    },
    [userId, patch],
  )

  const saveNote = useCallback(
    async (item, text) => {
      const key = itemKey(item)
      writes.current.notes += 1
      try {
        const saved = await savePlatformNote(itemRef(item), text)
        setData((prev) => {
          const base = prev.userId === userId ? prev : { ...EMPTY_MARKS, userId }
          const notes = new Map(base.notes || [])
          if (saved) notes.set(key, saved)
          else notes.delete(key)
          return { ...base, notes }
        })
        return saved
      } finally {
        writes.current.notes -= 1
        refresh(getPlatformNotesCached, 'notes')
      }
    },
    [userId, refresh],
  )

  const setTracked = useCallback(
    async (item, next) => {
      const key = itemKey(item)
      if (busy.current.has(key)) return false
      busy.current.add(key)
      const list = trackedRef.current || []
      const at = list.findIndex((entry) => itemKey(entry) === key)
      const existing = at >= 0 ? list[at] : null
      const entry = {
        ...item,
        unlocked: false,
        unlockedAt: null,
        createdAt: new Date().toISOString(),
      }
      const without = (arr) => (arr || []).filter((e) => itemKey(e) !== key)
      patch({ tracked: next ? [entry, ...without(list)] : without(list) })
      writes.current.tracked += 1
      let ok = true
      try {
        if (next) await trackAchievement(itemRef(item))
        else await untrackAchievement(itemRef(item))
      } catch (err) {
        ok = false
        console.error('[achievements] track failed:', err)
        // Only this item goes back to what it was.
        const now = trackedRef.current || []
        if (next) patch({ tracked: without(now) })
        else if (existing) {
          const rest = without(now)
          rest.splice(Math.min(at, rest.length), 0, existing)
          patch({ tracked: rest })
        }
        showToast(err?.message === 'tracked_full' ? 'You can track 50 at a time' : SAVE_ERROR, 'error')
      } finally {
        writes.current.tracked -= 1
        busy.current.delete(key)
        refresh(getPlatformTrackedCached, 'tracked')
      }
      return ok
    },
    [patch, refresh],
  )

  return useMemo(
    () => ({ notes: current.notes, tracked: current.tracked, saveNote, setTracked }),
    [current.notes, current.tracked, saveNote, setTracked],
  )
}

/**
 * The owner's Showcase picks (every platform's), for a screen that has no
 * Showcase state of its own (the game screen). Same shape the popup's
 * `showcase` prop takes, without onEdit. `onSaved({ picks })` has the
 * signature of the Achievements page's handleSaved.
 */
export function useShowcaseState(userId, enabled) {
  const on = Boolean(userId) && enabled
  const [data, setData] = useState(() =>
    on ? { userId, picks: peekPlatformShowcase(userId) } : EMPTY_SHOWCASE,
  )
  const current = on && data.userId === userId ? data : EMPTY_SHOWCASE

  useEffect(() => {
    if (!on) return undefined
    let alive = true
    const painted = peekPlatformShowcase(userId) !== undefined
    getPlatformShowcaseCached(userId)
      .then((value) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setData((prev) => {
              const base = prev.userId === userId ? prev : { ...EMPTY_SHOWCASE, userId }
              return base === prev && sameValue(base.picks, value) ? prev : { ...base, picks: value }
            })
          },
          { placeholder: !painted },
        )
      })
      .catch((err) => console.error('[achievements] picks failed:', err))
    return () => {
      alive = false
    }
  }, [on, userId])

  const onSaved = useCallback(
    ({ picks }) => {
      if (!picks) return
      setData((prev) => {
        const base = prev.userId === userId ? prev : { ...EMPTY_SHOWCASE, userId }
        return { ...base, picks }
      })
      getPlatformShowcaseCached(userId, { force: true }).catch(noop)
    },
    [userId],
  )

  return useMemo(
    () => ({
      ready: current.picks !== undefined,
      picks: current.picks || [],
      onSaved,
    }),
    [current.picks, onSaved],
  )
}

/**
 * One achievement, in a popup. `item` is a row from getPlatformUnlocks or one
 * game's list. The title is "Trophy" for PlayStation, else "Achievement". A
 * locked item (item.unlocked === false) has no Unlocked row. Done closes it.
 * `gamePath` (optional): when set, the Game row closes the popup and goes
 * there (that game's achievements); without it the Game row is plain text.
 *
 * `canAct` is true only when the viewer is looking at their own achievements.
 * Then `marks` (useAchievementMarks) and `showcase` drive the action tiles and
 * the note block:
 *   showcase  { ready, picks, onSaved({ picks }), onEdit(provider) }  - every
 *               platform's pins, and how to open that platform's Showcase popup.
 */
function AchievementDetailModal({ item, isOpen, onClose, gamePath, canAct = false, marks, showcase }) {
  const navigate = useNavigate()
  // Keep the last item so the popup keeps its content while it fades out.
  const lastItem = useRef(null)
  const lastPath = useRef(undefined)
  if (item) {
    lastItem.current = item
    lastPath.current = gamePath
  }
  const shown = item || lastItem.current
  const path = item ? gamePath : lastPath.current

  const [noteOpen, setNoteOpen] = useState(false)
  const [collectOpen, setCollectOpen] = useState(false)
  // Share menu, and the friend picker it opens (ShareMenu reports that one).
  const [shareOpen, setShareOpen] = useState(false)
  const [sendOpen, setSendOpen] = useState(false)
  // The Note, Add to collection and Share popups sit over this one: Escape
  // closes only the top one.
  const overRef = useRef(false)
  overRef.current = noteOpen || collectOpen || shareOpen || sendOpen
  const closeDetail = useCallback(() => {
    if (!overRef.current) onClose()
  }, [onClose])
  // A pin or unpin in flight: the tile shows the result at once.
  const [pending, setPending] = useState(null)
  const pinBusy = useRef(false)

  const percent = shown?.percent ?? null
  const tier = rarityTier(percent)
  const unlocked = shown ? formatUnlocked(shown.unlockedAt) : null
  const platformName = shown ? PLATFORM_NAMES[shown.provider] || shown.provider : ''
  const platformValue =
    shown?.provider === 'psn' && shown.grade
      ? `${platformName} · ${capitalize(shown.grade)}`
      : platformName

  const title = shown?.provider === 'psn' ? 'Trophy' : 'Achievement'
  const locked = shown?.unlocked === false

  const openGame = () => {
    onClose()
    navigate(path)
  }

  // ── Owner only: the action tiles and the note ──
  const acts = canAct && Boolean(shown) && Boolean(marks)
  const { user: authUser } = useAuth()
  const route = useParams()
  // Which collections hold this achievement (read only while the popup is up).
  const collect = useCollectionMembership(authUser?.id || null, shown, acts && isOpen)
  const key = shown ? itemKey(shown) : ''
  const note = acts ? marks.notes?.get(key) || '' : ''
  const tracking = acts && Boolean(marks.tracked?.some((entry) => itemKey(entry) === key))
  const picks = pending ? pending.picks : showcase?.picks || []
  const pinned = acts && picks.some((pick) => itemKey(pick) === key)

  // ── Share (unlocked) ──
  // The card renders offscreen for a moment; the tile is off until it is done.
  const [sharing, setSharing] = useState(false)
  const shareCard = async () => {
    if (sharing || !shown) return
    hapticImpact('Light')
    setSharing(true)
    try {
      const id = shown.igdbGameId
      let cover = id ? peekPlatformCover(id) : undefined
      if (id && cover === undefined) cover = (await getCoversByIgdbIdsCached([id])).get(String(id))
      let username = null
      try {
        username = getProfile()?.username || null
      } catch {
        username = null
      }
      await shareAchievement(shown, { coverUrl: cover || null, username })
    } catch (err) {
      console.error('[achievements] share failed:', err)
      showToast("Couldn't share. Try again.", 'error')
    } finally {
      setSharing(false)
    }
  }

  // ── Send in Checkpoint ──
  // The card carries what this popup shows: the name, the game, the rarity
  // line. Opening it goes to that game's page on the OWNER's profile (the
  // page the route is about), where private achievements are already hidden.
  // On Compare two players' items mix, so no owner can be named and nothing
  // is offered there.
  const ownerBase = route.otherUserId
    ? null
    : route.userId
      ? `/user/id/${encodeURIComponent(route.userId)}`
      : route.username
        ? `/user/${encodeURIComponent(route.username)}`
        : authUser?.id
          ? `/user/id/${encodeURIComponent(authUser.id)}`
          : null
  let shareAttachment = null
  if (shown && ownerBase) {
    shareAttachment = buildAttachment('achievement', {
      id: key,
      title: shown.name,
      subtitle: shown.gameTitle || undefined,
      pill: tier ? `${RARITY_LABEL[tier]} \u00b7 ${formatPercent(percent)}` : undefined,
      visual: 'medal',
      tone: tier === 'very' || tier === 'ultra' ? 'journal' : 'app',
      provider: shown.provider || undefined,
      url_path:
        shown.provider && shown.gameId
          ? `${ownerBase}/achievements/${encodeURIComponent(shown.provider)}/${encodeURIComponent(shown.gameId)}`
          : `${ownerBase}/achievements`,
    })
  }
  // The picture card stays as "Share…" for the owner's unlocked achievements.
  const canPicture = acts && !locked
  const openShare = () => {
    hapticImpact('Light')
    setShareOpen(true)
  }

  // ── Ask for help (locked) ──
  // Needs the game: its IGDB id and title name it for the Q&A composer.
  const askGameId = Number(shown?.igdbGameId)
  const canAsk =
    locked && Number.isInteger(askGameId) && askGameId > 0 && Boolean(shown?.gameTitle) && Boolean(shown?.name)
  const askQuery = canAsk ? shown.name.trim() : ''
  // Questions that already match this achievement, scoped to its game. Same
  // key and fetch as the Q&A search page, so that page opens on a warm cache.
  const stuckEnabled = isOpen && Boolean(authUser) && Boolean(askQuery)
  const { data: stuckData } = useCachedResource(
    stuckEnabled ? qaSearchKey(askGameId, askQuery) : null,
    () => qaSearch(askQuery, askGameId),
    { enabled: stuckEnabled },
  )
  const stuckCount = Array.isArray(stuckData)
    ? stuckData.filter((entry) => entry?.id && !isQaQuestionHidden(entry.id)).length
    : 0

  // Opens the Ask composer the way QaGame does (game preset), with the
  // question filled in. Opened inside the tap (it raises the keyboard in the
  // same gesture), then this popup closes.
  const askForHelp = () => {
    hapticImpact('Light')
    const cover = peekPlatformCover(askGameId)
    openQaAsk({
      title: askTitle(shown.name),
      game: {
        igdbId: askGameId,
        title: shown.gameTitle,
        coverUrl: typeof cover === 'string' ? cover : null,
      },
    })
    onClose()
  }

  const openStuck = () => {
    onClose()
    navigate('/qa/search', {
      state: { query: askQuery, igdbGameId: askGameId, gameTitle: shown.gameTitle },
    })
  }

  const toggleTrack = () => {
    hapticImpact('Light')
    marks.setTracked(shown, !tracking)
  }

  // Adds the achievement to ITS platform's Showcase (up to three), or takes it
  // off. The tile changes at once; a failed save puts the picks back and says
  // so. A platform that already has three is not saved and says it is full.
  const togglePin = async () => {
    if (!showcase?.ready || pinBusy.current) return
    const provider = shown.provider
    const platform = PLATFORM_NAMES[provider] || provider
    const before = showcase.picks
    const own = showcaseFor(before, provider)
    if (!pinned && own.length >= SHOWCASE_MAX) {
      showToast(`${platform} showcase is full`, 'info', null, {
        label: 'Edit',
        onClick: () => {
          onClose()
          showcase.onEdit?.(provider)
        },
      })
      return
    }
    hapticImpact('Light')
    pinBusy.current = true
    const nextOwn = pinned ? own.filter((pick) => itemKey(pick) !== key) : [...own, shown]
    const nextPicks = showcaseFor(
      [...before.filter((pick) => pick.provider !== provider), ...nextOwn],
      'all',
      SERVER_ORDER,
    )
    setPending({ picks: nextPicks })
    try {
      await setPlatformShowcase(provider, nextOwn.map(itemRef))
      showcase.onSaved({ picks: nextPicks })
    } catch (err) {
      console.error('[achievements] pin failed:', err)
      showToast(SAVE_ERROR, 'error')
    } finally {
      pinBusy.current = false
      setPending(null)
    }
  }

  return (
    <>
      <CenteredModal isOpen={isOpen} onClose={closeDetail} ariaLabel={title} maxWidth={360} grab={false}>
        <div className="qa-cmp-topbar">
          {shareAttachment && !canPicture ? (
            <span className="ach-detail__slot">
              <AchTextAction onClick={openShare}>Share</AchTextAction>
            </span>
          ) : (
            <span className="ach-detail__slot" aria-hidden="true" />
          )}
          <span className="qa-cmp-topbar-title">{title}</span>
          <span className="ach-detail__slot ach-detail__slot--end">
            <AchTextAction onClick={onClose}>Done</AchTextAction>
          </span>
        </div>

        {shown && (
          <div className="cm-scroll ach-detail">
            <div className="ach-detail__hero">
              <AchievementIcon iconUrl={shown.iconUrl} size={64} radius={14} trophySize={28} />
              <h2 className="ach-detail__name">{shown.name}</h2>
              {shown.description ? <p className="ach-detail__desc">{shown.description}</p> : null}
              {tier ? (
                <div className={`ach-detail__rarity ${rarityClass(percent)}`}>
                  <p className="ach-detail__rarity-line">
                    {RARITY_LABEL[tier]} · {formatPercent(percent)} of players
                  </p>
                  <span className="ach-detail__bar" aria-hidden="true">
                    <span
                      className="ach-detail__bar-fill"
                      style={{ width: `${Math.max(2, Math.min(100, Number(percent)))}%` }}
                    />
                  </span>
                </div>
              ) : null}
            </div>

            {note ? (
              <div className="ach-detail__note">
                <span className="ach-detail__note-label">Your note</span>
                <p className="ach-detail__note-text">{note}</p>
              </div>
            ) : null}

            <div className="ach-detail__rows">
              {shown.gameTitle ? (
                path ? (
                  <button type="button" className="ach-detail__row ach-detail__row--tap" onClick={openGame}>
                    <span className="ach-detail__label">Game</span>
                    <span className="ach-detail__value">{shown.gameTitle}</span>
                    <LuChevronRight className="ach-detail__chevron" size={16} aria-hidden="true" />
                  </button>
                ) : (
                  <div className="ach-detail__row">
                    <span className="ach-detail__label">Game</span>
                    <span className="ach-detail__value">{shown.gameTitle}</span>
                  </div>
                )
              ) : null}
              <div className="ach-detail__row">
                <span className="ach-detail__label">Platform</span>
                <span className="ach-detail__value">{platformValue}</span>
              </div>
              {unlocked && !locked ? (
                <div className="ach-detail__row">
                  <span className="ach-detail__label">Unlocked</span>
                  <span className="ach-detail__value">{unlocked}</span>
                </div>
              ) : null}
              {canAsk && stuckCount > 0 ? (
                <button type="button" className="ach-detail__row ach-detail__row--tap" onClick={openStuck}>
                  <span className="ach-detail__label">Stuck? Ask</span>
                  <span className="ach-detail__value ach-detail__value--journal">
                    {stuckCount} {stuckCount === 1 ? 'result' : 'results'}
                  </span>
                  <LuChevronRight className="ach-detail__chevron" size={16} aria-hidden="true" />
                </button>
              ) : null}
            </div>

            {acts ? (
              <div className="ach-detail__tiles">
                {locked ? (
                  <>
                    <AchTile
                      icon={<Target />}
                      label={tracking ? 'Tracking' : 'Track'}
                      active={tracking}
                      onClick={toggleTrack}
                    />
                    {canAsk ? <AchTile icon={<MessageCircleQuestion />} label="Ask" onClick={askForHelp} /> : null}
                  </>
                ) : (
                  <>
                    <AchTile
                      icon={<Share />}
                      label="Share"
                      disabled={sharing}
                      onClick={shareAttachment ? openShare : shareCard}
                    />
                    <AchTile
                      icon={<Pin />}
                      label={pinned ? 'Pinned' : 'Pin'}
                      active={pinned}
                      disabled={!showcase?.ready}
                      onClick={togglePin}
                    />
                  </>
                )}
                <AchTile
                  icon={<Layers />}
                  label="Collect"
                  active={collect.inAny}
                  onClick={() => setCollectOpen(true)}
                />
                <AchTile
                  icon={<Pencil />}
                  label="Note"
                  active={Boolean(note)}
                  onClick={() => setNoteOpen(true)}
                />
              </div>
            ) : null}
          </div>
        )}
      </CenteredModal>
      {shareAttachment ? (
        <ShareMenu
          isOpen={shareOpen}
          onClose={() => setShareOpen(false)}
          layer="top"
          menuTitle={title === 'Trophy' ? 'Share trophy' : 'Share achievement'}
          attachment={shareAttachment}
          onShare={canPicture ? shareCard : undefined}
          onSendOpenChange={setSendOpen}
        />
      ) : null}
      {acts ? (
        <AchievementNoteModal
          isOpen={noteOpen}
          onClose={() => setNoteOpen(false)}
          note={note}
          onSave={(text) => marks.saveNote(shown, text)}
        />
      ) : null}
      {acts ? (
        <AchievementCollectPickerModal
          isOpen={collectOpen}
          onClose={() => setCollectOpen(false)}
          collect={collect}
        />
      ) : null}
    </>
  )
}

export default AchievementDetailModal
