import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Bookmark } from 'lucide-react'
import Pressable from '../Pressable'
import { addGameToBacklog, getGameStatus } from '../../services/libraryService'
import {
  getPulseSaveState,
  pulseSave,
  pulseSaveKey,
  setPulseSaveState,
  subscribePulseSaves,
} from '../../services/postService'
import { showToast } from '../Toast'
import { hapticImpact } from '../../utils/haptics'
import './BacklogPill.css'

/**
 * The Backlog button in a Pulse box's action row: a bookmark and the number
 * of people who added the game to their Backlog from this box. (The file
 * keeps its old "pill" name; it is a flat row button now.)
 *
 * Tap: the existing addGameToBacklog flow and toast, then pulse_save. The
 * icon fills and the count goes up by one at once; if the Backlog write
 * fails both are put back. If only pulse_save fails the game is in the
 * Backlog, so the icon stays filled and just the count is put back.
 *
 * Already in the library (when the box shows, or once any box adds it):
 * filled and not tappable. The caller leaves this out on your own posts.
 *
 * @param {{ game: object, saveTarget?: { type: string, id: string } | null, className?: string }} props
 *   `saveTarget` is what the count is kept under; without one the button
 *   works and shows no number.
 */
export default function BacklogPill({ game, saveTarget = null, className = '' }) {
  const gameId = game?.id
  const key = pulseSaveKey(saveTarget)
  const save = useSyncExternalStore(subscribePulseSaves, () => getPulseSaveState(key))
  const [inLibrary, setInLibrary] = useState(() => gameId != null && getGameStatus(gameId) != null)
  const [addedHere, setAddedHere] = useState(false)
  const busyRef = useRef(false)

  useEffect(() => {
    if (gameId == null) return undefined
    const sync = () => setInLibrary(getGameStatus(gameId) != null)
    sync()
    window.addEventListener('libraryUpdated', sync)
    return () => window.removeEventListener('libraryUpdated', sync)
  }, [gameId])

  if (gameId == null) return null

  const filled = inLibrary || addedHere

  const handleClick = async (e) => {
    e.stopPropagation()
    e.preventDefault()
    if (busyRef.current || filled) return
    busyRef.current = true
    hapticImpact('Light')

    const before = getPulseSaveState(key)
    setAddedHere(true)
    if (key && !before.saved) setPulseSaveState(key, { count: before.count + 1, saved: true })

    try {
      await addGameToBacklog({ id: gameId, title: game.title, image: game.image })
    } catch {
      // Judged by the library below.
    }

    if (getGameStatus(gameId) == null) {
      setAddedHere(false)
      if (key) setPulseSaveState(key, before)
      showToast("Couldn't add to Backlog", 'error', null, null, null, { sub: 'Try again' })
      busyRef.current = false
      return
    }

    if (saveTarget) {
      const result = await pulseSave(saveTarget.type, saveTarget.id, gameId)
      if (result.error) setPulseSaveState(key, before)
      else setPulseSaveState(key, result.data)
    }
    busyRef.current = false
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
      disabled={filled}
      aria-label={filled ? 'In Backlog' : 'Add to Backlog'}
    >
      <Bookmark size={18} strokeWidth={2} aria-hidden="true" />
      {save.count > 0 && <span className="home-review-card__fb-count">{save.count}</span>}
    </Pressable>
  )
}
