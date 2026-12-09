import React, { useState, useEffect, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { motion, AnimatePresence, useDragControls } from 'motion/react'
import { LuX } from 'react-icons/lu'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { sheetDim, sheetDragEnd, sheetSlide } from '../motion/xMotion'
import {
  getAllLists,
  addGameToList,
  removeGameFromList,
  isGameInList,
  getListInfo,
  getGameStatus,
  setGameStatus,
} from '../services/libraryService'
import { COVER_FALLBACK } from '../utils/coverFallback'
import { hapticImpact, hapticSuccess } from '../utils/haptics'
import { shareContent } from '../utils/share'
import { siteLink } from '../config/site'
import StatusChip, { STATUS_META } from './StatusChip'
import './AddToListButton.css'

export const STATUS_TILES = [
  {
    key: 'want',
    listId: 'want-to-play',
    label: STATUS_META.want.label,
    icon: (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
      </svg>
    ),
  },
  {
    key: 'currently',
    listId: 'currently-playing',
    label: STATUS_META.currently.label,
    icon: (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="6" width="20" height="12" rx="2" />
        <circle cx="8" cy="12" r="2" />
        <path d="M15 10h2" />
        <path d="M17 12h2" />
        <path d="M15 14h2" />
      </svg>
    ),
  },
  {
    key: 'played',
    listId: 'played',
    label: STATUS_META.played.label,
    icon: (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
        <polyline points="22 4 12 14.01 9 11.01" />
      </svg>
    ),
  },
  {
    key: 'dropped',
    listId: 'dropped',
    label: STATUS_META.dropped.label,
    icon: (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <line x1="15" y1="9" x2="9" y2="15" />
        <line x1="9" y1="9" x2="15" y2="15" />
      </svg>
    ),
  },
]

function AddToListButton({ game, variant, fabStyle, forceOpen, onForceClose, onLogPlay, onRequestPlayed }) {
  const { reduced } = useMotionPreference()
  const dragControls = useDragControls()
  const [isOpen, setIsOpen] = useState(false)
  const [lists, setLists] = useState({})
  const [gameInLists, setGameInLists] = useState({})
  const [currentStatus, setCurrentStatus] = useState(null)

  // Sheet is visible when internally opened OR externally forced open.
  const sheetVisible = isOpen || !!forceOpen

  const refresh = useCallback(() => {
    setLists(getAllLists())
    const allLists = getAllLists()
    const inLists = {}
    Object.keys(allLists).forEach((listId) => {
      inLists[listId] = isGameInList(listId, game?.id)
    })
    setGameInLists(inLists)
    setCurrentStatus(getGameStatus(game?.id))
  }, [game?.id])

  useEffect(() => {
    if (game) refresh()
  }, [game, refresh])

  useEffect(() => {
    if (sheetVisible) {
      document.body.style.overflow = 'hidden'
      refresh()
    } else {
      document.body.style.overflow = ''
    }
    return () => { document.body.style.overflow = '' }
  }, [isOpen, forceOpen, refresh]) // eslint-disable-line react-hooks/exhaustive-deps

  const dismiss = useCallback(() => {
    setIsOpen(false)
    onForceClose?.()
  }, [onForceClose])

  useEffect(() => {
    if (!sheetVisible) return
    const onKey = (e) => { if (e.key === 'Escape') dismiss() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen, forceOpen, dismiss]) // eslint-disable-line react-hooks/exhaustive-deps

  // Swipe-down-to-dismiss. Drag is initiated only from the grab handle
  // (dragListener={false}) so the body's own scroll still works.
  const handleDragEnd = sheetDragEnd(dismiss)

  const handleStatusTap = (statusKey) => {
    if (!game) return
    if (currentStatus === statusKey) return
    // Light haptic comes from StatusChip on the tap itself.
    // 'played' is intercepted by the caller (GameDetail) so it can open
    // RatingSheet FIRST — the completion write happens when that sheet
    // resolves, not here. Every other status keeps writing directly.
    if (statusKey === 'played' && onRequestPlayed) {
      dismiss()
      onRequestPlayed(game)
      return
    }
    setGameStatus(game.id, statusKey, game)
    if (statusKey === 'played') hapticSuccess()
    refresh()
    window.dispatchEvent(new Event('libraryUpdated'))
  }

  const handleListToggle = (listId) => {
    if (!game) return
    if (gameInLists[listId]) {
      hapticImpact('Medium')
      removeGameFromList(listId, game.id)
    } else {
      hapticImpact('Light')
      addGameToList(listId, game)
    }
    refresh()
    window.dispatchEvent(new Event('libraryUpdated'))
  }

  // Same public game link as the game page's Share menu.
  const handleShare = async () => {
    if (!game) return
    await shareContent({
      title: game.title,
      text: game.title,
      url: siteLink('game', game?.id, {
        title: game.title,
        subtitle: [game.year, game.developers?.[0]].filter(Boolean).join(' \u00b7 '),
        covers: [game.image],
      }),
    })
  }

  if (!game) return null

  const isIcon = variant === 'icon'

  const statusLabel = currentStatus
    ? STATUS_TILES.find((t) => t.key === currentStatus)?.label || 'In Library'
    : null

  const customListIds = Object.keys(lists).filter((id) => id.startsWith('custom-'))

  const isHidden = variant === 'hidden'

  return (
    <div className={`add-to-list-container${isIcon ? ' add-to-list-container--icon' : ''}`}>
      {!isHidden && (
        <button
          onClick={() => setIsOpen(true)}
          className={isIcon ? 'gd-action-circle' : 'add-to-list-button'}
          style={isIcon && fabStyle ? fabStyle : undefined}
          aria-label="Add to list"
        >
          {isIcon ? (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          ) : (
            'Add to List'
          )}
        </button>
      )}

      {createPortal(
        <AnimatePresence>
          {sheetVisible && (
            <div key="add-to-list-sheet" className="bs-overlay">
              <motion.div
                className="bs-backdrop"
                aria-hidden="true"
                onClick={dismiss}
                {...sheetDim(reduced)}
              />
              <motion.div className="bs-slide" {...sheetSlide(reduced)}>
                <motion.div
                  className="bs-sheet"
                  role="dialog"
                  aria-modal="true"
                  aria-label="Set game status"
                  onClick={(e) => e.stopPropagation()}
                  drag={reduced ? false : 'y'}
                  dragControls={dragControls}
                  dragListener={false}
                  dragConstraints={{ top: 0, bottom: 0 }}
                  dragElastic={{ top: 0, bottom: 0.6 }}
                  onDragEnd={handleDragEnd}
                >
                  <div
                    className="bs-drag-zone"
                    onPointerDown={(e) => !reduced && dragControls.start(e)}
                  >
                    <div className="bs-handle" />
                  </div>

                  <div className="bs-header">
                    <div className="bs-header-cover">
                      <img
                        src={game.image || COVER_FALLBACK}
                        alt={game.title}
                        onError={(e) => {
                          e.target.src = COVER_FALLBACK
                        }}
                      />
                    </div>
                    <div className="bs-header-info">
                      <span className="bs-header-title">{game.title}</span>
                      <span className="bs-header-status">
                        {statusLabel || 'Not in Library'}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="bs-header-close"
                      onClick={dismiss}
                      aria-label="Close"
                    >
                      <LuX size={20} aria-hidden="true" />
                    </button>
                  </div>

                  <div className="bs-body">
                    <div className="bs-status-list" role="group" aria-label="Status">
                      {STATUS_TILES.map((tile) => {
                        const active = currentStatus === tile.key
                        return (
                          <StatusChip
                            key={tile.key}
                            as="button"
                            variant="row"
                            status={tile.key}
                            icon={tile.icon}
                            label={tile.label}
                            active={active}
                            onClick={() => handleStatusTap(tile.key)}
                            aria-pressed={active}
                            trailing={active ? (
                              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <polyline points="20 6 9 17 4 12" />
                              </svg>
                            ) : null}
                          />
                        )
                      })}
                      {/* Log play — action row, not a status; no check state */}
                      <button
                        className="bs-status-row"
                        onClick={() => { dismiss(); onLogPlay?.() }}
                      >
                        <span className="bs-status-row-icon">
                          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <circle cx="12" cy="12" r="10" />
                            <polyline points="12 6 12 12 16 14" />
                          </svg>
                        </span>
                        <span className="bs-status-row-label">Log play</span>
                      </button>
                    </div>

                    {customListIds.length > 0 && (
                      <div className="bs-lists-section">
                        <h4 className="bs-lists-heading">MY LISTS</h4>
                        <div className="bs-status-list">
                          {customListIds.map((listId) => {
                            const info = getListInfo(listId)
                            if (!info) return null
                            const inList = gameInLists[listId]
                            return (
                              <button
                                key={listId}
                                className={`bs-status-row${inList ? ' bs-status-row--active' : ''}`}
                                onClick={() => handleListToggle(listId)}
                                aria-pressed={inList}
                              >
                                <span className="bs-status-row-label">{info.name}</span>
                                {inList && (
                                  <svg className="bs-status-row-check" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <polyline points="20 6 9 17 4 12" />
                                  </svg>
                                )}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </motion.div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </div>
  )
}

export default AddToListButton
