import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { SearchGlyph } from '../SearchField'
import {
  Check,
  ChevronRight,
  Flag,
  Gamepad2,
  PenLine,
  Search,
  SlidersHorizontal,
  Trophy,
  Users,
  X,
} from 'lucide-react'
import CenteredModal from '../CenteredModal'
import GamePickerSheet from '../GamePickerSheet'
import Avatar from '../Avatar'
import { useAuth } from '../../contexts/AuthContext'
import { searchUsers } from '../../services/userService'
import { getFollowing } from '../../services/followService'
import { addGameToBacklog, getGameStatus, getGamesFromList } from '../../services/libraryService'
import {
  challengeErrorText,
  createChallenge,
  endIsAllowed,
  endsAtFor,
  formatDate,
  inviteToChallenge,
  kindLabel,
  unitMax,
} from '../../services/circleChallengeService'
import { showToast } from '../Toast'
import { hapticLight, hapticSuccess } from '../../utils/haptics'
import { hideKeyboard } from '../../services/keyboardInset'
import './ChallengeStartFlow.css'

const KINDS = [
  {
    id: 'clear_out',
    Icon: Flag,
    name: 'Clear-Out',
    line: 'First to finish a set number of Backlog games',
  },
  {
    id: 'game_club',
    Icon: Users,
    name: 'Game Club',
    line: 'Everyone plays one pick, ratings revealed at the end',
  },
  {
    id: 'achievement_hunt',
    Icon: Trophy,
    name: 'Achievement Hunt',
    line: 'Most achievements unlocked before the deadline',
  },
  {
    id: 'house_rules',
    Icon: SlidersHorizontal,
    name: 'House Rules',
    line: 'Your own rule. Everyone logs their own count.',
  },
]

const KIND_DEFAULTS = {
  clear_out: { targetText: '5', runText: '4', runUnit: 'weeks' },
  game_club: { targetText: '5', runText: '4', runUnit: 'weeks' },
  achievement_hunt: { targetText: '5', runText: '2', runUnit: 'weeks' },
  house_rules: { targetText: '3', runText: '4', runUnit: 'weeks' },
}

function freshDraft(preset) {
  if (!preset) {
    return {
      phase: 'kinds',
      kind: 'clear_out',
      targetText: '5',
      rule: '',
      game: null,
      scope: 'any',
      people: [],
      runText: '4',
      runUnit: 'weeks',
    }
  }
  const defaults = KIND_DEFAULTS[preset.kind] || KIND_DEFAULTS.clear_out
  return {
    phase: 'setup',
    kind: preset.kind,
    targetText: preset.target != null ? String(preset.target) : defaults.targetText,
    rule: preset.rule || '',
    game: preset.game || null,
    scope: preset.scope || (preset.kind === 'achievement_hunt' && preset.game ? 'one' : 'any'),
    people: Array.isArray(preset.people) ? preset.people.filter((p) => p?.id) : [],
    runText: preset.runCount != null ? String(preset.runCount) : defaults.runText,
    runUnit: preset.runUnit || defaults.runUnit,
  }
}

function parseInRange(text, min, max) {
  if (!/^\d+$/.test(String(text || ''))) return null
  const n = parseInt(text, 10)
  if (!Number.isFinite(n) || n < min || n > max) return null
  return n
}

function clampText(text, min, max) {
  const n = parseInt(text, 10)
  if (!Number.isFinite(n)) return String(min)
  return String(Math.min(max, Math.max(min, n)))
}

function needsGame(draft) {
  if (draft.kind === 'game_club') return true
  return draft.kind === 'achievement_hunt' && draft.scope === 'one'
}

function draftReady(draft) {
  const run = parseInRange(draft.runText, 1, unitMax(draft.runUnit))
  if (run == null || !endIsAllowed(endsAtFor(run, draft.runUnit))) return false
  if (draft.kind === 'clear_out' || draft.kind === 'house_rules') {
    if (parseInRange(draft.targetText, 1, 999) == null) return false
  }
  if (draft.kind === 'house_rules') {
    const rule = draft.rule.trim()
    if (rule.length < 3 || rule.length > 80) return false
  }
  if (needsGame(draft) && !(draft.game?.id && draft.game?.title)) return false
  return true
}

function holdFocus(e) {
  e.preventDefault()
}

function personLabel(person) {
  return person?.username || person?.display_name || person?.displayName || 'Player'
}

/**
 * − number +. The number is plain text, never a field, so this box never
 * raises the keyboard. Hold a button to run the number up or down.
 */
function Stepper({ label, value, max, onChange }) {
  const valueRef = useRef(value)
  valueRef.current = value
  const timer = useRef(null)
  const held = useRef(false)
  const lastTick = useRef(0)

  const bump = (delta) => {
    const n = parseInt(valueRef.current, 10)
    const base = Number.isFinite(n) ? n : 1
    const next = String(Math.min(max, Math.max(1, base + delta)))
    if (next === String(valueRef.current)) return
    // One tick per step; a held button runs faster than ticks should.
    const now = Date.now()
    if (now - lastTick.current > 70) {
      lastTick.current = now
      void hapticLight()
    }
    valueRef.current = next
    onChange(next)
  }
  const stop = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }
  const hold = (delta) => () => {
    stop()
    held.current = false
    let wait = 420
    const tick = () => {
      held.current = true
      bump(delta)
      wait = Math.max(50, wait * 0.8)
      timer.current = setTimeout(tick, wait)
    }
    timer.current = setTimeout(tick, wait)
  }
  const tap = (delta) => () => {
    if (held.current) {
      held.current = false
      return
    }
    bump(delta)
  }
  useEffect(() => stop, [])

  const side = (delta, name, glyph) => (
    <button
      type="button"
      className="ccf-step__b"
      aria-label={`${name} ${label}`}
      onPointerDown={hold(delta)}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
      onClick={tap(delta)}
    >
      {glyph}
    </button>
  )
  return (
    <span className="ccf-step" role="group" aria-label={label}>
      {side(-1, 'Less', '−')}
      <span className="ccf-step__n" aria-live="polite">{value}</span>
      {side(1, 'More', '+')}
    </span>
  )
}

function UnitSwitch({ unit, onChange }) {
  return (
    <div className="ccf-seg" role="group" aria-label="Length">
      {['days', 'weeks', 'months'].map((id) => (
        <button
          key={id}
          type="button"
          className="ccf-seg__b"
          aria-pressed={unit === id}
          data-kb-keep=""
          onMouseDown={holdFocus}
          onClick={() => {
            if (id === unit) return
            void hapticLight()
            onChange(id)
          }}
        >
          {id.charAt(0).toUpperCase() + id.slice(1)}
        </button>
      ))}
    </div>
  )
}

/**
 * Picking people, as faces. Your circle is laid out as a grid you tap to
 * bring someone in; a tap turns a face on or off in place, so nothing in
 * the box moves under the finger. Typing searches everyone. People added
 * from a search stay at the front of the grid once the search is cleared.
 */
export function ChallengePeopleField({ people, onChange, inputRef }) {
  const { user } = useAuth()
  const selfId = user?.id || null
  const [query, setQuery] = useState('')
  const follows = useFollows(true)
  const [found, setFound] = useState([])
  const [settled, setSettled] = useState('')
  const [searching, setSearching] = useState(false)
  const tapGuard = useTapGuard()

  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setFound([])
      setSearching(false)
      setSettled('')
      return undefined
    }
    setSearching(true)
    let alive = true
    const timer = setTimeout(async () => {
      const rows = await searchUsers(q, 20)
      if (!alive) return
      setFound(rows || [])
      setSettled(q)
      setSearching(false)
    }, 250)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [query])

  const addedIds = new Set(people.map((p) => p.id))
  const typed = query.trim()
  const circle = follows.filter((p) => p?.id && p.id !== selfId).slice(0, 8)
  const circleIds = new Set(circle.map((p) => p.id))
  const cells = typed
    ? found.filter((p) => p?.id && p.id !== selfId).slice(0, 20)
    : [...people.filter((p) => !circleIds.has(p.id)), ...circle]
  const showMiss = typed && !searching && settled === typed && cells.length === 0
  const showEmpty = !typed && cells.length === 0

  const toggle = (person) => {
    if (!person?.id) return
    if (addedIds.has(person.id)) {
      onChange(people.filter((p) => p.id !== person.id))
      return
    }
    void hapticLight()
    onChange([...people, person])
    // Back to the circle, where the new face now sits first.
    if (typed) setQuery('')
  }

  return (
    <div className="ccf-people ccf-pick">
      <label className="ccf-find">
        <SearchGlyph busy={Boolean(query.trim()) && searching} />
        <input
          ref={inputRef}
          className="ccf-find__in"
          type="text"
          value={query}
          placeholder="Search by name"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          aria-label="Search people"
          onChange={(e) => setQuery(e.target.value)}
        />
        {query ? (
          <button
            type="button"
            className="ccf-find__clear"
            data-kb-keep=""
            aria-label="Clear search"
            onMouseDown={holdFocus}
            onClick={() => setQuery('')}
          >
            <X size={14} aria-hidden="true" />
          </button>
        ) : null}
      </label>
      <p className="ccf-pick__h">
        <span className="text-label">{typed ? 'Results' : 'Your circle'}</span>
        <span className={`ccf-pick__n${people.length > 0 ? ' ccf-pick__n--on' : ''}`}>
          {people.length > 0 ? `${people.length} coming` : (cells.length > 0 ? 'Tap a face to bring them in' : '')}
        </span>
      </p>
      <div
        className="ccf-pick__grid"
        onPointerDown={tapGuard.down}
        onPointerMove={tapGuard.move}
        onPointerCancel={tapGuard.cancel}
        onClickCapture={tapGuard.click}
      >
        {cells.map((person) => {
          const on = addedIds.has(person.id)
          return (
            <button
              key={person.id}
              type="button"
              className={`ccf-face${on ? ' ccf-face--on' : ''}`}
              data-kb-keep=""
              aria-pressed={on}
              aria-label={`${on ? 'Remove' : 'Add'} ${personLabel(person)}`}
              onMouseDown={holdFocus}
              onClick={() => toggle(person)}
            >
              <span className="ccf-face__ring">
                <span className="ccf-face__img">
                  <Avatar user={person} size="md" ring={false} />
                </span>
                <span className="ccf-face__tick" aria-hidden="true">
                  <Check size={12} strokeWidth={3} />
                </span>
              </span>
              <span className="ccf-face__name">{personLabel(person)}</span>
            </button>
          )
        })}
      </div>
      {showMiss && (
        <p className="text-caption ccf-pick__note">No one found for “{typed}”</p>
      )}
      {showEmpty && (
        <p className="text-caption ccf-pick__note">
          Search for anyone by name to bring them in.
        </p>
      )}
    </div>
  )
}

// The people you follow, read once and kept, so the setup box paints whole
// on its first frame instead of growing when the list lands.
let followsCache = null
let followsFor = null

function useFollows(active) {
  const { user } = useAuth()
  const selfId = user?.id || null
  const [rows, setRows] = useState(() => (followsFor === selfId && followsCache) || [])

  useEffect(() => {
    if (!active || !selfId) return undefined
    if (followsFor === selfId && followsCache) setRows(followsCache)
    let alive = true
    getFollowing(selfId, 8).then((res) => {
      const next = (res || []).map((row) => row.followee).filter((p) => p?.id)
      followsCache = next
      followsFor = selfId
      if (alive) setRows(next)
    })
    return () => { alive = false }
  }, [active, selfId])

  return rows
}

// A finger that slides across the box and lifts is not a tap. iOS can still
// send the click, so anything that moved more than a few points is dropped.
function useTapGuard() {
  const from = useRef(null)
  const moved = useRef(false)
  return {
    down: (e) => {
      from.current = { x: e.clientX, y: e.clientY }
      moved.current = false
    },
    move: (e) => {
      const start = from.current
      if (!start || moved.current) return
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) moved.current = true
    },
    cancel: () => { moved.current = true },
    click: (e) => {
      const slid = moved.current
      moved.current = false
      from.current = null
      if (slid) {
        e.preventDefault()
        e.stopPropagation()
      }
    },
  }
}

/**
 * Invite, inside the setup box. One fixed list: three people you follow plus
 * anyone added from search. Tapping a row turns it on or off in place, so the
 * box never changes size under the finger. The last row opens the search box.
 */
function SetupPeople({ people, follows, onChange, onSearch }) {
  const { user } = useAuth()
  const selfId = user?.id || null
  const addedIds = new Set(people.map((p) => p.id))
  const base = follows.filter((p) => p.id !== selfId).slice(0, 3)
  const baseIds = new Set(base.map((p) => p.id))
  const rows = [...base, ...people.filter((p) => !baseIds.has(p.id))]

  const toggle = (person) => {
    if (addedIds.has(person.id)) onChange(people.filter((p) => p.id !== person.id))
    else {
      void hapticLight()
      onChange([...people, person])
    }
  }

  return (
    <div className="ccf-people">
      <p className="text-label ccf-people__label">
        Invite{people.length > 0 ? ` · ${people.length} added` : ''}
      </p>
      <div className="ccf-group ccf-group--flush">
        {rows.map((person) => {
          const on = addedIds.has(person.id)
          return (
            <button
              key={person.id}
              type="button"
              className="ccf-row ccf-row--person"
              aria-pressed={on}
              onClick={() => toggle(person)}
            >
              <Avatar user={person} size="sm" />
              <span className="ccf-row__text">
                <span className="ccf-row__label">{personLabel(person)}</span>
              </span>
              <span className={`ccf-add${on ? ' ccf-add--on' : ''}`} aria-hidden="true">
                {on ? <Check size={16} /> : 'Add'}
              </span>
            </button>
          )
        })}
        <button type="button" className="ccf-row ccf-row--btn" onClick={onSearch}>
          <span className="ccf-cover ccf-cover--empty ccf-cover--round" aria-hidden="true">
            <Search size={16} />
          </span>
          <span className="ccf-row__text">
            <span className="ccf-row__label">Search for anyone</span>
          </span>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}

function RuleRow({ rule, onEdit }) {
  const text = rule.trim()
  return (
    <button type="button" className="ccf-row ccf-row--btn" onClick={onEdit}>
      <span className="ccf-cover ccf-cover--empty ccf-cover--round" aria-hidden="true">
        <PenLine size={16} />
      </span>
      <span className="ccf-row__text">
        <span className="ccf-row__label ccf-row__label--wrap">{text || 'Write your rule'}</span>
        {!text && <span className="text-caption">Required to start</span>}
      </span>
      {text ? <span className="ccf-change">Edit</span> : <ChevronRight size={18} aria-hidden="true" />}
    </button>
  )
}

function GameRow({ game, optional, onPick }) {
  return (
    <button type="button" className="ccf-row ccf-row--btn" onClick={onPick}>
      {game?.image ? (
        <img className="ccf-cover" src={game.image} alt="" />
      ) : (
        <span className="ccf-cover ccf-cover--empty" aria-hidden="true">
          <Gamepad2 size={18} />
        </span>
      )}
      <span className="ccf-row__text">
        <span className="ccf-row__label">{game ? game.title : (optional ? 'Add a game' : 'Choose a game')}</span>
        {!game && (
          <span className="text-caption">{optional ? 'Optional' : 'Required to start'}</span>
        )}
      </span>
      {game ? <span className="ccf-change">Change</span> : <ChevronRight size={18} aria-hidden="true" />}
    </button>
  )
}

function RunsFor({ draft, onRun, onUnit }) {
  const max = unitMax(draft.runUnit)
  const run = parseInRange(draft.runText, 1, max)
  const ends = run != null ? endsAtFor(run, draft.runUnit) : null
  const setUnit = (unit) => {
    const nextMax = unitMax(unit)
    onUnit(unit, clampText(draft.runText, 1, nextMax))
  }
  return (
    <>
      <div className="ccf-row">
        <span className="ccf-row__text">
          <span className="ccf-row__label">Runs for</span>
          {ends && <span className="text-caption">Ends {formatDate(ends)}</span>}
        </span>
        <Stepper label="Length" value={draft.runText} max={max} onChange={onRun} />
      </div>
      <div className="ccf-row ccf-row--seg">
        <UnitSwitch unit={draft.runUnit} onChange={setUnit} />
      </div>
    </>
  )
}

function SetupBody({ draft, setDraft, follows, onPickGame, onEditRule, onSearchPeople }) {
  const patch = (partial) => setDraft((d) => ({ ...d, ...partial }))
  const backlogCount = draft.kind === 'clear_out' ? getGamesFromList('want-to-play').length : 0
  let fine = ''
  if (draft.kind === 'clear_out') {
    const games = backlogCount === 1 ? '1 game' : `${backlogCount} games`
    fine = `No game to pick. You have ${games} in your Backlog. A finish counts when the game was in that player's Backlog at any point during the challenge.`
  } else if (draft.kind === 'game_club') {
    fine = "One game for everyone. Joining adds it to a player's Backlog if they don't have it. Ratings stay sealed until the end date."
  } else if (draft.kind === 'achievement_hunt') {
    fine = 'Counts achievements unlocked after the start, from linked Steam, Xbox and PlayStation accounts. Players with none linked are asked to link one to join.'
  } else {
    fine = 'Every +1 shows in What counted with a time, so the group can see it.'
  }

  return (
    <>
      <div className="ccf-group">
        {draft.kind === 'clear_out' && (
          <div className="ccf-row">
            <span className="ccf-row__text">
              <span className="ccf-row__label">Games to finish</span>
              <span className="text-caption">From each player's own Backlog</span>
            </span>
            <Stepper
              label="Games to finish"
              value={draft.targetText}
              max={999}
              onChange={(targetText) => patch({ targetText })}
            />
          </div>
        )}

        {draft.kind === 'game_club' && (
          <GameRow game={draft.game} onPick={onPickGame} />
        )}

        {draft.kind === 'achievement_hunt' && (
          <div className="ccf-row">
            <span className="ccf-row__label">Count from</span>
            <div className="ccf-seg ccf-seg--inline" role="group" aria-label="Count from">
              {[['any', 'Any game'], ['one', 'One game']].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className="ccf-seg__b"
                  aria-pressed={draft.scope === id}
                  data-kb-keep=""
                  onMouseDown={holdFocus}
                  onClick={() => {
                    if (id === draft.scope) return
                    void hapticLight()
                    patch({ scope: id })
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
        {draft.kind === 'achievement_hunt' && (
          draft.scope === 'one'
            ? <GameRow game={draft.game} onPick={onPickGame} />
            : (
              <div className="ccf-row ccf-row--quiet">
                <span className="ccf-cover ccf-cover--empty" aria-hidden="true">
                  <Gamepad2 size={18} />
                </span>
                <span className="ccf-row__text">
                  <span className="ccf-row__label">Every game</span>
                  <span className="text-caption">Any unlock counts</span>
                </span>
              </div>
            )
        )}

        {draft.kind === 'house_rules' && (
          <RuleRow rule={draft.rule} onEdit={onEditRule} />
        )}
        {draft.kind === 'house_rules' && (
          <div className="ccf-row">
            <span className="ccf-row__text">
              <span className="ccf-row__label">First to</span>
              <span className="text-caption">Each player taps +1 when they do it</span>
            </span>
            <Stepper
              label="First to"
              value={draft.targetText}
              max={999}
              onChange={(targetText) => patch({ targetText })}
            />
          </div>
        )}
        {draft.kind === 'house_rules' && (
          <GameRow game={draft.game} optional onPick={onPickGame} />
        )}

        <RunsFor
          draft={draft}
          onRun={(runText) => patch({ runText })}
          onUnit={(runUnit, runText) => patch({ runUnit, runText })}
        />
      </div>

      <SetupPeople
        people={draft.people}
        follows={follows}
        onChange={(people) => patch({ people })}
        onSearch={onSearchPeople}
      />
      <p className="text-caption ccf-fine">{fine}</p>
    </>
  )
}

/**
 * New challenge, then its setup, in one centered box. Choosing a game
 * swaps to GamePickerSheet and back. Nothing here is a route.
 */
function ChallengeStartFlow({ isOpen, onClose, onStarted, preset = null }) {
  const [openSnap, setOpenSnap] = useState(isOpen)
  const [draft, setDraft] = useState(() => freshDraft(preset))
  // Which helper box is up instead of the setup box: 'game' | 'people' | 'rule'.
  const [picking, setPicking] = useState(false)
  const [pending, setPending] = useState(false)
  const startedId = useRef(null)
  const pendingRef = useRef(false)
  const draftRef = useRef(draft)
  draftRef.current = draft

  if (isOpen !== openSnap) {
    setOpenSnap(isOpen)
    if (isOpen) {
      setDraft(freshDraft(preset))
      setPicking(false)
      setPending(false)
      pendingRef.current = false
      startedId.current = null
    }
  }

  const boxOpen = isOpen && !picking
  const follows = useFollows(isOpen)
  const tapGuard = useTapGuard()
  const chooseKind = (kind) => {
    const defaults = KIND_DEFAULTS[kind]
    setDraft((d) => ({
      ...d,
      phase: 'setup',
      kind,
      game: kind === 'clear_out' ? null : d.game,
      scope: kind === 'achievement_hunt' ? d.scope : 'any',
      targetText: defaults.targetText,
      runText: defaults.runText,
      runUnit: defaults.runUnit,
    }))
  }

  const handleExited = () => {
    const id = startedId.current
    if (!id) return
    startedId.current = null
    onStarted?.(id)
  }

  const start = async () => {
    const d = draftRef.current
    if (pendingRef.current || !draftReady(d)) return
    pendingRef.current = true
    setPending(true)
    const run = parseInRange(d.runText, 1, unitMax(d.runUnit))
    const endsAt = endsAtFor(run, d.runUnit)
    let sendGame = null
    if (d.kind === 'game_club' || d.kind === 'house_rules') sendGame = d.game
    else if (d.kind === 'achievement_hunt' && d.scope === 'one') sendGame = d.game
    if (d.kind === 'game_club' && sendGame?.id && !getGameStatus(sendGame.id)) {
      await addGameToBacklog({
        id: sendGame.id,
        title: sendGame.title,
        image: sendGame.image || null,
      })
    }
    const res = await createChallenge({
      kind: d.kind,
      endsAt,
      target: d.kind === 'clear_out' || d.kind === 'house_rules'
        ? parseInRange(d.targetText, 1, 999)
        : null,
      game: d.kind === 'clear_out' ? null : sendGame,
      rule: d.kind === 'house_rules' ? d.rule.trim() : null,
      invitees: d.people.map((p) => p.id),
    })
    if (res.error || !res.data?.id) {
      pendingRef.current = false
      setPending(false)
      showToast(challengeErrorText(res.error) || "Couldn't start the challenge", 'error')
      return
    }
    hapticSuccess()
    showToast('Challenge started', 'success')
    startedId.current = res.data.id
    onClose?.()
  }

  const ready = draftReady(draft)

  return (
    <>
      {/* Two boxes, not one box that changes size: picking a kind fades this
          box out and the setup box in over the same dim, so nothing snaps. */}
      <CenteredModal
        isOpen={boxOpen && draft.phase === 'kinds'}
        onClose={onClose}
        ariaLabel="New challenge"
        maxWidth={400}
        grab={false}
        calm
        className="ccf-card"
      >
            <div className="ccf-bar">
              <span className="ccf-bar__slot" />
              <h2 className="ccf-bar__title">New challenge</h2>
              <button
                type="button"
                className="ccf-bar__slot"
                aria-label="Close"
                data-kb-keep=""
                onClick={onClose}
              >
                <X size={20} />
              </button>
            </div>
            <div className="cm-scroll ccf-body">
              <p className="text-caption ccf-lede">Scored from play you already track.</p>
              {KINDS.map(({ id, Icon, name, line }) => (
                <button
                  key={id}
                  type="button"
                  className="ccf-kind"
                  data-kb-keep=""
                  onClick={() => chooseKind(id)}
                >
                  <span className="ccf-disc" aria-hidden="true"><Icon size={18} /></span>
                  <span className="ccf-kind__text">
                    <span className="ccf-kind__name">{name}</span>
                    <span className="text-caption">{line}</span>
                  </span>
                  <ChevronRight size={18} aria-hidden="true" />
                </button>
              ))}
            </div>
      </CenteredModal>

      <CenteredModal
        isOpen={boxOpen && draft.phase === 'setup'}
        onClose={onClose}
        onExited={handleExited}
        ariaLabel={kindLabel(draft.kind)}
        maxWidth={400}
        grab={false}
        calm
        className="ccf-card"
      >
            <div className="ccf-bar">
              <button
                type="button"
                className="ccf-bar__btn"
                data-kb-keep=""
                onClick={() => {
                  void hideKeyboard()
                  setDraft((d) => ({ ...d, phase: 'kinds' }))
                }}
              >
                Back
              </button>
              <h2 className="ccf-bar__title">{kindLabel(draft.kind)}</h2>
              <button
                type="button"
                className="ccf-bar__btn ccf-bar__btn--go"
                data-kb-keep=""
                disabled={!ready || pending}
                onClick={start}
              >
                Start
              </button>
            </div>
            <div
              className="cm-scroll ccf-body"
              onPointerDownCapture={tapGuard.down}
              onPointerMoveCapture={tapGuard.move}
              onPointerCancelCapture={tapGuard.cancel}
              onClickCapture={tapGuard.click}
            >
              <SetupBody
                draft={draft}
                setDraft={setDraft}
                follows={follows}
                onPickGame={() => setPicking('game')}
                onEditRule={() => setPicking('rule')}
                onSearchPeople={() => setPicking('people')}
              />
            </div>
      </CenteredModal>

      <GamePickerSheet
        isOpen={isOpen && picking === 'game'}
        title="Choose a game"
        onSelect={(game) => {
          setDraft((d) => ({ ...d, game }))
          setPicking(false)
        }}
        onCancel={() => setPicking(false)}
      />
      <ChallengePeopleBox
        isOpen={isOpen && picking === 'people'}
        people={draft.people}
        onChange={(people) => setDraft((d) => ({ ...d, people }))}
        onClose={() => setPicking(false)}
      />
      <ChallengeRuleBox
        isOpen={isOpen && picking === 'rule'}
        rule={draft.rule}
        onDone={(rule) => {
          setDraft((d) => ({ ...d, rule }))
          setPicking(false)
        }}
        onClose={() => setPicking(false)}
      />
    </>
  )
}

/** Search for anyone and add them. Opens with the keyboard, like New list. */
function ChallengePeopleBox({ isOpen, people, onChange, onClose }) {
  const inputRef = useRef(null)
  useLayoutEffect(() => {
    if (!isOpen) return
    inputRef.current?.focus()
  }, [isOpen])

  return (
    <CenteredModal
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="Add people"
      maxWidth={400}
      steady="fill"
      keyboardOnOpen
      className="ccf-card"
    >
      <div className="ccf-bar">
        <span className="ccf-bar__slot" />
        <h2 className="ccf-bar__title">Add people</h2>
        <button type="button" className="ccf-bar__btn ccf-bar__btn--go" data-kb-keep="" onClick={onClose}>
          Done
        </button>
      </div>
      <div className="cm-scroll ccf-body ccf-body--search">
        <ChallengePeopleField people={people} onChange={onChange} inputRef={inputRef} />
      </div>
    </CenteredModal>
  )
}

/** The House Rules rule, typed in its own box. Opens with the keyboard. */
function ChallengeRuleBox({ isOpen, rule, onDone, onClose }) {
  const [openSnap, setOpenSnap] = useState(isOpen)
  const [text, setText] = useState(rule)
  const inputRef = useRef(null)

  if (isOpen !== openSnap) {
    setOpenSnap(isOpen)
    if (isOpen) setText(rule)
  }

  useLayoutEffect(() => {
    if (!isOpen) return
    inputRef.current?.focus()
  }, [isOpen])

  const clean = text.trim()
  const ok = clean.length >= 3 && clean.length <= 80
  const done = () => {
    if (ok) onDone(clean)
  }

  return (
    <CenteredModal
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="Your rule"
      maxWidth={400}
      steady
      keyboardOnOpen
      className="ccf-card"
    >
      <div className="ccf-bar">
        <button type="button" className="ccf-bar__btn" data-kb-keep="" onClick={onClose}>
          Cancel
        </button>
        <h2 className="ccf-bar__title">Your rule</h2>
        <button
          type="button"
          className="ccf-bar__btn ccf-bar__btn--go"
          data-kb-keep=""
          disabled={!ok}
          onClick={done}
        >
          Done
        </button>
      </div>
      <div className="ccf-body ccf-rulebox">
        <input
          ref={inputRef}
          className="ccf-rule"
          type="text"
          value={text}
          maxLength={80}
          placeholder="Beat a boss without healing"
          aria-label="The rule"
          autoComplete="off"
          enterKeyHint="done"
          onChange={(e) => setText(e.target.value.slice(0, 80))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              done()
            }
          }}
        />
        <p className="text-caption ccf-rulebox__hint">
          Each player taps +1 when they do it. {text.length}/80
        </p>
      </div>
    </CenteredModal>
  )
}

/** The same invite field, in its own centered box, for "Invite more". */
export function ChallengeInviteBox({ isOpen, onClose, challengeId, onInvited }) {
  const [openSnap, setOpenSnap] = useState(isOpen)
  const [people, setPeople] = useState([])
  const [pending, setPending] = useState(false)
  const inputRef = useRef(null)
  // Read while the page is up, so the box opens with its list already there.
  useFollows(true)

  if (isOpen !== openSnap) {
    setOpenSnap(isOpen)
    if (isOpen) {
      setPeople([])
      setPending(false)
    }
  }

  // No focus on open: the circle is right there to tap. The keyboard comes
  // up only when the search field is tapped, and then just slides the box.

  const send = async () => {
    if (pending || people.length === 0) return
    setPending(true)
    const res = await inviteToChallenge(challengeId, people.map((p) => p.id))
    setPending(false)
    if (res.error || !res.data?.id) {
      showToast(challengeErrorText(res.error) || "Couldn't send those invites", 'error')
      return
    }
    showToast('Invites sent', 'success')
    onInvited?.(res.data)
    onClose?.()
  }

  return (
    <CenteredModal
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="Invite more"
      maxWidth={400}
      steady="fill"
      className="ccf-card"
    >
      <div className="ccf-bar">
        <button type="button" className="ccf-bar__btn" data-kb-keep="" onClick={onClose}>
          Cancel
        </button>
        <h2 className="ccf-bar__title">Invite more</h2>
        <button
          type="button"
          className="ccf-bar__btn ccf-bar__btn--go"
          data-kb-keep=""
          disabled={people.length === 0 || pending}
          onClick={send}
        >
          Invite
        </button>
      </div>
      <div className="cm-scroll ccf-body">
        <ChallengePeopleField people={people} onChange={setPeople} inputRef={inputRef} />
      </div>
    </CenteredModal>
  )
}

export default ChallengeStartFlow
