import React, { useState, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useLocation } from 'react-router-dom'
import {
  LuPlus,
  LuPencilLine,
  LuListPlus,
  LuClock,
  LuMessageCircle,
  LuFileText,
} from 'react-icons/lu'
import { Flag } from 'lucide-react'
import CreateListModal from './CreateListModal'
import ChallengeStartFlow from './challenges/ChallengeStartFlow'
import GamePickerSheet from './GamePickerSheet'
import LogSheet from './home/LogSheet'
import Pressable from './Pressable'
import { carryDim, dropCarriedDim } from './CenteredModal'
import { createList, addGameToList } from '../services/listService'
import { logSession } from '../services/sessionService'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { showToast } from './Toast'
import { openReviewComposer as openReviewBox, openPostComposer } from './composer/ComposerHost'
import { hapticImpact, hapticSuccess } from '../utils/haptics'
import './HomeFAB.css'

/** The menu has faded out and can go back to its small resting pose. */
const HANDOFF_MS = 400

const MENU_ITEMS = [
  {
    id: 'log',
    Icon: LuClock,
    name: 'Log a session',
    sub: 'Track time on a game',
    rowClass: 'home-fab-menu__row--log',
  },
  {
    id: 'review',
    Icon: LuPencilLine,
    name: 'Write a review',
    sub: 'Rate and review a game',
    rowClass: 'home-fab-menu__row--review',
  },
  {
    id: 'post',
    Icon: LuFileText,
    name: 'Post',
    sub: 'Start a discussion or a poll',
    rowClass: 'home-fab-menu__row--social',
  },
  {
    id: 'list',
    Icon: LuListPlus,
    name: 'Create a list',
    sub: 'Collect games around an idea',
    rowClass: 'home-fab-menu__row--social',
  },
  {
    id: 'challenge',
    Icon: Flag,
    name: 'Start a challenge',
    sub: 'Race your circle',
    rowClass: 'home-fab-menu__row--social',
  },
  {
    id: 'message',
    Icon: LuMessageCircle,
    name: 'Message',
    sub: 'Send a message to someone',
    rowClass: 'home-fab-menu__row--social',
  },
]

function HomeFAB() {
  const [isOpen, setIsOpen] = useState(false)
  const [instantClose, setInstantClose] = useState(false)
  const [logSheetOpen, setLogSheetOpen] = useState(false)
  const [logSheetGame, setLogSheetGame] = useState(null)
  const [logGamePickerOpen, setLogGamePickerOpen] = useState(false)
  const [createListOpen, setCreateListOpen] = useState(false)
  const [challengeOpen, setChallengeOpen] = useState(false)
  const [handoff, setHandoff] = useState(false)
  const [gamePickerOpen, setGamePickerOpen] = useState(false)
  const fabRef = useRef(null)
  const backdropRef = useRef(null)
  const firstMenuItemRef = useRef(null)
  const pathRef = useRef(null)
  const navigate = useNavigate()
  const location = useLocation()
  const { reduced } = useMotionPreference()

  if (pathRef.current === null) {
    pathRef.current = location.pathname
  }

  useEffect(() => {
    if (pathRef.current !== location.pathname) {
      pathRef.current = location.pathname
      // Already closing (the Message row): let it finish its fade, or the dim
      // drops in one frame and the page flashes as it starts to slide.
      if (!isOpen) return
      setInstantClose(true)
      setIsOpen(false)
    }
  }, [location.pathname, isOpen])

  useEffect(() => {
    if (!handoff) return undefined
    const id = setTimeout(() => setHandoff(false), HANDOFF_MS)
    return () => clearTimeout(id)
  }, [handoff])

  useEffect(() => {
    if (!instantClose) return undefined
    const id = requestAnimationFrame(() => setInstantClose(false))
    return () => cancelAnimationFrame(id)
  }, [instantClose])

  useEffect(() => {
    if (!isOpen) return
    const handler = (e) => { if (e.key === 'Escape') closeMenu() }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [isOpen]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (isOpen) {
      firstMenuItemRef.current?.focus()
    }
  }, [isOpen])

  const openMenu = () => {
    hapticImpact('Light')
    setInstantClose(false)
    setHandoff(false)
    dropCarriedDim()
    setIsOpen(true)
  }

  const closeMenu = (returnFocus = true) => {
    setIsOpen(false)
    if (returnFocus) {
      setTimeout(() => fabRef.current?.focus(), 60)
    }
  }

  // A row that opens a box: the card fades where it stands, and the dim is
  // handed to the box (carryDim), so the page behind never changes. ×, the
  // dim, and Escape stay on closeMenu and shrink back into the +.
  const closeMenuForCover = () => {
    carryDim(backdropRef.current, reduced)
    setHandoff(true)
    setIsOpen(false)
  }

  const handleLog = () => {
    closeMenuForCover()
    setLogSheetGame(null)
    setLogGamePickerOpen(true)
  }

  const handleLogGamePicked = (picked) => {
    setLogGamePickerOpen(false)
    setLogSheetGame(picked)
    setLogSheetOpen(true)
  }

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
    closeMenuForCover()
    setGamePickerOpen(true)
  }

  const handlePost = () => {
    closeMenuForCover()
    openPostComposer()
  }

  const handleList = () => {
    closeMenuForCover()
    setCreateListOpen(true)
  }

  const handleChallenge = () => {
    closeMenuForCover()
    setChallengeOpen(true)
  }

  const handleMessage = () => {
    setHandoff(true)
    closeMenu(false)
    navigate('/messages')
  }

  const ITEM_HANDLERS = {
    log: handleLog,
    review: handleReview,
    post: handlePost,
    list: handleList,
    challenge: handleChallenge,
    message: handleMessage,
  }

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

  const handleGamePicked = (game) => {
    setGamePickerOpen(false)
    openReviewBox({ game })
  }

  const rootClass = [
    'home-fab-root',
    isOpen && 'home-fab-root--open',
    instantClose && 'home-fab-root--instant',
    handoff && 'home-fab-root--handoff',
  ].filter(Boolean).join(' ')

  return createPortal(
    <>
      <div
        className={rootClass}
        data-reduced-motion={reduced ? 'true' : undefined}
      >
        <div
          ref={backdropRef}
          className="home-fab-backdrop"
          onClick={() => closeMenu()}
          aria-hidden="true"
        />

        <div
          className="home-fab-menu"
          role="menu"
          aria-label="Create"
          aria-hidden={!isOpen}
        >
          {MENU_ITEMS.map(({ id, Icon, name, sub, rowClass }, index) => (
            <button
              key={id}
              ref={index === 0 ? firstMenuItemRef : undefined}
              type="button"
              role="menuitem"
              className={`home-fab-menu__row ${rowClass}`}
              onClick={ITEM_HANDLERS[id]}
              tabIndex={isOpen ? 0 : -1}
            >
              <span className="home-fab-menu__icon" aria-hidden="true">
                <Icon size={18} />
              </span>
              <span className="home-fab-menu__text">
                <span className="home-fab-menu__label">{name}</span>
                <span className="home-fab-menu__sub">{sub}</span>
              </span>
            </button>
          ))}
        </div>

        <Pressable
          ref={fabRef}
          className="home-fab"
          aria-label={isOpen ? 'Close' : 'Create'}
          aria-expanded={isOpen}
          onClick={isOpen ? () => closeMenu() : openMenu}
        >
          <span className="home-fab__icon-wrap" aria-hidden="true">
            <LuPlus size={24} strokeWidth={2.5} />
          </span>
        </Pressable>
      </div>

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

      <ChallengeStartFlow
        isOpen={challengeOpen}
        onClose={() => {
          setChallengeOpen(false)
          setTimeout(() => fabRef.current?.focus(), 60)
        }}
        onStarted={(id) => navigate(`/challenge/${id}`)}
      />

      <GamePickerSheet
        isOpen={gamePickerOpen}
        onSelect={handleGamePicked}
        onCancel={() => {
          setGamePickerOpen(false)
          fabRef.current?.focus()
        }}
      />
    </>,
    document.body,
  )
}

export default HomeFAB