import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Bookmark } from 'lucide-react'
import Pressable from '../Pressable'
import { addGameToBacklog, clearGameStatus, getGameStatus } from '../../services/libraryService'
import {
  getPulseSaveState,
  pulseSave,
  pulseSaveKey,
  pulseUnsave,
  setPulseSaveState,
  subscribePulseSaves,
} from '../../services/postService'
import { showToast } from '../Toast'
import { hapticImpact } from '../../utils/haptics'
import { useMotionPreference } from '../../hooks/useMotionPreference'
import './BacklogPill.css'

/** How long after a tap on this row a count change counts as the tap's own. */
export const TAP_WINDOW_MS = 600

/**
 * A row count that rolls when YOUR tap changes it: the new number slides in
 * from 9px below when it went up, 9px above when it went down, fading in
 * (BacklogPill.css). Zero shows nothing, as before.
 *
 * `tapAt` is performance.now() of the last tap on the button this count
 * belongs to (0 = never). A change only rolls when it lands within
 * TAP_WINDOW_MS of that tap. So nothing rolls on first render, on a remount
 * by WindowedListItem, on pull to refresh, or when someone else's like
 * arrives: those change the number with no tap of yours just before.
 *
 * The span is keyed by the value so each roll restarts cleanly; the
 * direction is kept per value (not recomputed every render) so an unrelated
 * re-render mid-roll cannot cut it short.
 */
export function RollingCount({ value, tapAt = 0, className }) {
  const last = useRef({ value, dir: null })
  if (last.current.value !== value) {
    const tapped = tapAt > 0 && performance.now() - tapAt <= TAP_WINDOW_MS
    last.current = { value, dir: tapped ? (value > last.current.value ? 'up' : 'down') : null }
  }
  if (!(value > 0)) return null
  const { dir } = last.current
  return (
    <span
      key={value}
      className={dir ? `${className} home-review-card__count--roll-${dir}` : className}
    >
      {value}
    </span>
  )
}

/**
 * The Backlog button in a Pulse box's action row: a bookmark and the number
 * of people who added the game to their Backlog from this box. (The file
 * keeps its old "pill" name; it is a flat row button now.)
 *
 * It follows your status for the game:
 * - none: outline. Tap runs the existing addGameToBacklog flow and toast,
 *   then pulse_save. The icon fills and the count goes up by one at once;
 *   if the Backlog write fails both are put back. If only pulse_save fails
 *   the game is in the Backlog, so the icon stays filled and just the count
 *   is put back.
 * - Backlog: filled. Tap takes it out of the Backlog (clearGameStatus, only
 *   if it is still Backlog at that moment), and pulse_unsave when this box's
 *   save is yours, with an Undo toast that runs the add again.
 * - Currently Playing / Played / Dropped: nothing is rendered.
 *
 * One write at a time: a tap while one is in flight does nothing. The
 * caller leaves this out on your own posts.
 *
 * @param {{ game: object, saveTarget?: { type: string, id: string } | null, className?: string }} props
 *   `saveTarget` is what the count is kept under; without one the button
 *   works and shows no number.
 */
export default function BacklogPill({ game, saveTarget = null, className = '' }) {
  const gameId = game?.id
  const key = pulseSaveKey(saveTarget)
  const save = useSyncExternalStore(subscribePulseSaves, () => getPulseSaveState(key))
  const [status, setStatus] = useState(() => (gameId != null ? getGameStatus(gameId) : null))
  const busyRef = useRef(false)
  // The write in flight, so an Undo tapped mid-write runs after it, not never.
  const writeRef = useRef(null)
  const { reduced } = useMotionPreference()
  const tapAtRef = useRef(0)
  // Drives the drop-in. Only a tap sets it (never the first render, never a
  // library event), so a button that renders already filled never plays it.
  const [drop, setDrop] = useState(false)

  useEffect(() => {
    if (!drop) return undefined
    const t = window.setTimeout(() => setDrop(false), 500)
    return () => window.clearTimeout(t)
  }, [drop])

  useEffect(() => {
    if (gameId == null) return undefined
    const sync = () => setStatus(getGameStatus(gameId))
    sync()
    window.addEventListener('libraryUpdated', sync)
    return () => window.removeEventListener('libraryUpdated', sync)
  }, [gameId])

  if (gameId == null) return null
  if (status != null && status !== 'want') return null

  const filled = status === 'want'

  /** Takes busyRef, runs `write`, gives it back. Callers check busyRef first. */
  const exclusive = (write) => {
    busyRef.current = true
    const run = (async () => {
      try {
        await write()
      } finally {
        busyRef.current = false
        writeRef.current = null
      }
    })()
    writeRef.current = run
    return run
  }

  /**
   * The add. A tap adds the haptic and the drop; Undo has neither, and only
   * saves again (`resave`) when the save it took back was yours.
   */
  const add = async ({ fromTap, resave }) => {
    if (fromTap) hapticImpact('Light')

    tapAtRef.current = performance.now()
    const before = getPulseSaveState(key)
    setStatus('want')
    // The drop plays as the bookmark fills, with the optimistic add. If the
    // write fails below, it is taken away again together with the fill.
    if (fromTap && !reduced) setDrop(true)
    if (key && resave && !before.saved) setPulseSaveState(key, { count: before.count + 1, saved: true })

    try {
      await addGameToBacklog({ id: gameId, title: game.title, image: game.image })
    } catch {
      // Judged by the library below.
    }

    if (getGameStatus(gameId) == null) {
      setStatus(null)
      setDrop(false)
      if (key) setPulseSaveState(key, before)
      showToast("Couldn't add to Backlog", 'error', null, null, null, { sub: 'Try again' })
      return
    }

    if (saveTarget && resave) {
      const result = await pulseSave(saveTarget.type, saveTarget.id, gameId)
      if (result.error) setPulseSaveState(key, before)
      else setPulseSaveState(key, result.data)
    }
  }

  const undoRemove = async (wasMine) => {
    while (busyRef.current) await writeRef.current
    // Only put it back if nothing else gave the game a status meanwhile.
    if (getGameStatus(gameId) != null) return
    await exclusive(() => add({ fromTap: false, resave: wasMine }))
  }

  const remove = async () => {
    // Re-read: the button may be a frame behind the library.
    if (getGameStatus(gameId) !== 'want') {
      setStatus(getGameStatus(gameId))
      return
    }
    if (!clearGameStatus(gameId)) {
      showToast("Couldn't remove from Backlog", 'error', null, null, null, { sub: 'Try again' })
      return
    }
    setStatus(null)
    setDrop(false)
    hapticImpact('Medium')

    const before = getPulseSaveState(key)
    const wasMine = !!(key && saveTarget && before.saved)
    showToast(
      'Removed from Backlog',
      'success',
      4000,
      { label: 'Undo', onClick: () => undoRemove(wasMine) },
      'bookmark',
      { sub: game.title }
    )

    if (!wasMine) return
    tapAtRef.current = performance.now()
    setPulseSaveState(key, { count: before.count - 1, saved: false })
    const result = await pulseUnsave(saveTarget.type, saveTarget.id)
    if (result.error) setPulseSaveState(key, before)
    else setPulseSaveState(key, result.data)
  }

  const handleClick = (e) => {
    e.stopPropagation()
    e.preventDefault()
    if (busyRef.current) return
    const current = getGameStatus(gameId)
    if (current == null) exclusive(() => add({ fromTap: true, resave: true }))
    else if (current === 'want') exclusive(remove)
    else setStatus(current)
  }

  const rootClass = [
    'home-review-card__fb',
    'home-review-card__fb--backlog',
    filled ? 'home-review-card__fb--saved' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <Pressable
      className={rootClass}
      onClick={handleClick}
      aria-pressed={filled}
      aria-label={filled ? 'Remove from Backlog' : 'Add to Backlog'}
    >
      <Bookmark
        className={drop ? 'home-review-card__bookmark--drop' : undefined}
        size={18}
        strokeWidth={2}
        aria-hidden="true"
      />
      <RollingCount value={save.count} tapAt={tapAtRef.current} className="home-review-card__fb-count" />
    </Pressable>
  )
}
