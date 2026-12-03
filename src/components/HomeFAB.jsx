import React, { useState, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { motion, AnimatePresence } from 'motion/react'
import {
  LuPlus,
  LuPencilLine,
  LuListPlus,
  LuClock,
  LuMessageCircle,
  LuFileText,
} from 'react-icons/lu'
import CreateListModal from './CreateListModal'
import GamePickerSheet from './GamePickerSheet'
import LogSheet from './home/LogSheet'
import Pressable from './Pressable'
import { createList, addGameToList } from '../services/listService'
import { logSession } from '../services/sessionService'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { showToast } from './Toast'
import { openReviewComposer as openReviewBox, openPostComposer } from './composer/ComposerHost'
import { hapticImpact, hapticSuccess } from '../utils/haptics'
import './HomeFAB.css'

// ── Radial item positions (from FAB center) ────────────────────────────────
// Quarter-circle arc: 0° (straight up) → 90° (straight left), radius 136px.
// tx = -r·sin(θ),  ty = -r·cos(θ)  where θ=0 is straight up, increasing CCW.
// Five items 22.5° apart, so chord ≈ 53px > 44px button — no overlap.
// The icon CENTER lands at (tx, ty). Icon-only — no visible label pill; each
// button still carries a descriptive aria-label for screen readers.
const RADIAL_ITEMS = [
  {
    id: 'log',
    Icon: LuClock,
    tx: 0,
    ty: -136,
    ariaLabel: 'Log a session',
  },
  {
    id: 'review',
    Icon: LuPencilLine,
    tx: -52,
    ty: -126,
    ariaLabel: 'Write a review',
  },
  {
    id: 'post',
    Icon: LuFileText,
    tx: -96,
    ty: -96,
    ariaLabel: 'Write a post',
  },
  {
    id: 'list',
    Icon: LuListPlus,
    tx: -126,
    ty: -52,
    ariaLabel: 'Create a list',
  },
  {
    id: 'message',
    Icon: LuMessageCircle,
    tx: -136,
    ty: 0,
    ariaLabel: 'Open messages',
  },
]

// ── Motion variants ────────────────────────────────────────────────────────

// Stagger: 25ms × 4 intervals = 100ms offset for last item.
// Spring stiffness:500, damping:36 settles visually in ~165ms.
// Total perceived open time: 100 + 165 ≈ 265ms.
const containerVariants = {
  open: { transition: { staggerChildren: 0.025, delayChildren: 0 } },
  closed: { transition: { staggerChildren: 0.02, staggerDirection: -1 } },
}

function makeItemVariants(reduced) {
  return {
    open: (custom) => ({
      x: custom.tx,
      y: custom.ty,
      scale: 1,
      opacity: 1,
      transition: reduced
        ? { duration: 0 }
        : { type: 'spring', stiffness: 500, damping: 36, mass: 0.8 },
    }),
    closed: {
      x: 0,
      y: 0,
      scale: 0.3,
      opacity: 0,
      transition: reduced ? { duration: 0 } : { duration: 0.1, ease: 'easeIn' },
    },
  }
}

// ─────────────────────────────────────────────────────────────────────────────

function HomeFAB() {
  const [isOpen, setIsOpen] = useState(false)
  const [logSheetOpen, setLogSheetOpen] = useState(false)
  const [logSheetGame, setLogSheetGame] = useState(null)
  const [logGamePickerOpen, setLogGamePickerOpen] = useState(false)
  const [createListOpen, setCreateListOpen] = useState(false)
  const [gamePickerOpen, setGamePickerOpen] = useState(false)
  const [postPickerOpen, setPostPickerOpen] = useState(false)
  const fabRef = useRef(null)
  const navigate = useNavigate()
  const { reduced } = useMotionPreference()
  const itemVariants = makeItemVariants(reduced)

  // Close radial when Escape pressed
  useEffect(() => {
    if (!isOpen) return
    const handler = (e) => { if (e.key === 'Escape') closeRadial() }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [isOpen]) // eslint-disable-line react-hooks/exhaustive-deps

  const openRadial = () => {
    hapticImpact('Light')
    setIsOpen(true)
  }

  const closeRadial = (returnFocus = true) => {
    setIsOpen(false)
    if (returnFocus) {
      // Small delay so the closing animation can start before focus shifts
      setTimeout(() => fabRef.current?.focus(), 60)
    }
  }

  // ── Item handlers ────────────────────────────────────────────────────────

  // Global FAB → "Log a session" must NEVER assume a game. The user hasn't
  // indicated one yet, so this always opens the search step (GamePickerSheet)
  // regardless of any active session or "currently playing" state — those are
  // ambient/persisted signals, not an explicit choice, and pre-attaching from
  // them is what caused the FAB to skip search on devices with that state
  // (e.g. a lingering active session or a locally-cached "currently playing"
  // game) while the browser — with no such local state — showed search as
  // expected. Contrast with Home's Now Playing hero and Game Detail's own
  // "Log a session", which pre-attach because the user tapped a control tied
  // to a specific, visible game.
  const handleLog = () => {
    closeRadial(false)
    setLogSheetGame(null)
    setLogGamePickerOpen(true)
  }

  const handleLogGamePicked = (picked) => {
    setLogGamePickerOpen(false)
    setLogSheetGame(picked)
    setLogSheetOpen(true)
  }

  // ── LogSheet write — same fire-and-forget / toast-with-retry shape
  // as Home's submitLoggedSession. ─────────────────────────────────────────
  function submitLoggedSession({ game, hours, notes, mood }) {
    logSession({
      gameId: game.id,
      hours,
      notes,
      mood,
      gameTitle: game.title,
      gameImage: game.image,
    }).then((result) => {
      if (result) {
        hapticSuccess()
        showToast(`Logged ${hours}h`, 'success', null, null, null, {
          image: game.image || null,
          sub: game.title,
          tone: 'saved',
          xp: [
            { source: 'session', ref: String(result.sessionRow.id) },
            ...(result.journalEntry?.id
              ? [{ source: 'journal', ref: String(result.journalEntry.id) }]
              : []),
          ],
        })
      } else {
        showToast("Couldn't log your session", 'error', 5000, {
          label: 'Retry',
          onClick: () => submitLoggedSession({ game, hours, notes, mood }),
        }, null, { sub: game.title })
      }
    })
  }

  const handleReview = () => {
    closeRadial(false)
    setGamePickerOpen(true)
  }

  const handlePost = () => {
    closeRadial(false)
    setPostPickerOpen(true)
  }

  const handleList = () => {
    closeRadial(false)
    setCreateListOpen(true)
  }

  const handleMessage = () => {
    closeRadial(false)
    navigate('/messages')
  }

  const ITEM_HANDLERS = {
    log: handleLog,
    review: handleReview,
    post: handlePost,
    list: handleList,
    message: handleMessage,
  }

  // ── List creation ────────────────────────────────────────────────────────

  const handleCreateList = async (listName, description, initialGames, isPublic = true) => {
    const listId = await createList({ name: listName, description, isPublic })
    for (let i = 0; i < initialGames.length; i++) {
      const g = initialGames[i]
      await addGameToList(listId, g.id, i, { title: g.title, image: g.image })
    }
    showToast('List created', 'success', null, null, null, {
      sub: listName,
      tone: 'list',
      xp: [{ source: 'list', ref: String(listId) }],
    })
    navigate(`/list/${listId}`)
  }

  // ── Game picker (for Write Review) ──────────────────────────────────────

  const handleGamePicked = (game) => {
    setGamePickerOpen(false)
    openReviewBox({ game })
  }

  // ── Game picker (for Write a post) ──────────────────────────────────────

  const handlePostGamePicked = (game) => {
    setPostPickerOpen(false)
    openPostComposer({ game })
  }

  // ── Render ───────────────────────────────────────────────────────────────

  return createPortal(
    <>
      {/* ── Radial root — fixed at FAB position ── */}
      <div className="home-fab-root">

        {/* Backdrop: full-screen tap-to-close */}
        <AnimatePresence>
          {isOpen && (
            <motion.div
              className="home-fab-backdrop"
              onClick={() => closeRadial()}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={reduced ? { duration: 0 } : { duration: 0.18 }}
              aria-hidden="true"
            />
          )}
        </AnimatePresence>

        {/* Radial items */}
        <motion.div
          className="home-fab-radial"
          animate={isOpen ? 'open' : 'closed'}
          variants={containerVariants}
          aria-hidden={!isOpen}
        >
          {RADIAL_ITEMS.map(({ id, Icon, tx, ty, ariaLabel }) => (
            <motion.div
              key={id}
              className="home-fab-item"
              variants={itemVariants}
              custom={{ tx, ty }}
            >
              {/* Icon button */}
              <button
                type="button"
                className={`home-fab-item__btn home-fab-item__btn--${id}`}
                onClick={ITEM_HANDLERS[id]}
                aria-label={ariaLabel}
                tabIndex={isOpen ? 0 : -1}
              >
                <Icon size={20} aria-hidden="true" />
              </button>
            </motion.div>
          ))}
        </motion.div>

        {/* Main FAB button */}
        <Pressable
          ref={fabRef}
          className="home-fab"
          aria-label={isOpen ? 'Close quick actions' : 'Quick actions'}
          aria-expanded={isOpen}
          onClick={isOpen ? () => closeRadial() : openRadial}
        >
          <motion.span
            className="home-fab__icon-wrap"
            animate={{ rotate: isOpen ? 45 : 0 }}
            transition={reduced ? { duration: 0 } : { type: 'spring', stiffness: 350, damping: 28 }}
            aria-hidden="true"
          >
            <LuPlus size={24} strokeWidth={2.5} />
          </motion.span>
        </Pressable>
      </div>

      {/* ── Sheets & Modals (outside radial root so z-index is independent) ── */}

      <LogSheet
        isOpen={logSheetOpen}
        onClose={() => {
          setLogSheetOpen(false)
          setLogSheetGame(null)
          setTimeout(() => fabRef.current?.focus(), 60)
        }}
        game={logSheetGame}
        onLogIt={submitLoggedSession}
      />

      <GamePickerSheet
        isOpen={logGamePickerOpen}
        onSelect={handleLogGamePicked}
        onCancel={() => {
          setLogGamePickerOpen(false)
          fabRef.current?.focus()
        }}
      />

      <CreateListModal
        isOpen={createListOpen}
        onClose={() => {
          setCreateListOpen(false)
          setTimeout(() => fabRef.current?.focus(), 60)
        }}
        onCreate={handleCreateList}
      />

      <GamePickerSheet
        isOpen={gamePickerOpen}
        onSelect={handleGamePicked}
        onCancel={() => {
          setGamePickerOpen(false)
          fabRef.current?.focus()
        }}
      />

      <GamePickerSheet
        isOpen={postPickerOpen}
        onSelect={handlePostGamePicked}
        onCancel={() => {
          setPostPickerOpen(false)
          fabRef.current?.focus()
        }}
      />
    </>,
    document.body,
  )
}

export default HomeFAB
