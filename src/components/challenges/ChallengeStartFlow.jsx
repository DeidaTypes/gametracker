import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ChevronRight,
  Flag,
  Gamepad2,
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
import { hapticSuccess } from '../../utils/haptics'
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

function Stepper({ label, value, max, onChange }) {
  const bump = (delta) => {
    const n = parseInt(value, 10)
    const base = Number.isFinite(n) ? n : 1
    onChange(String(Math.min(max, Math.max(1, base + delta))))
  }
  return (
    <span className="ccf-step">
      <button
        type="button"
        className="ccf-step__b"
        aria-label={`Less ${label}`}
        data-kb-keep=""
        onMouseDown={holdFocus}
        onClick={() => bump(-1)}
      >
        −
      </button>
      <input
        className="ccf-step__n"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={value}
        aria-label={label}
        data-kb-keep=""
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 3))}
        onBlur={() => onChange(clampText(value, 1, max))}
      />
      <button
        type="button"
        className="ccf-step__b"
        aria-label={`More ${label}`}
        data-kb-keep=""
        onMouseDown={holdFocus}
        onClick={() => bump(1)}
      >
        +
      </button>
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
          onClick={() => onChange(id)}
        >
          {id.charAt(0).toUpperCase() + id.slice(1)}
        </button>
      ))}
    </div>
  )
}

/**
 * One field: chips of people already added, then the text input.
 * Empty input lists up to 3 people you follow. Typing searches everyone.
 */
export function ChallengePeopleField({ people, onChange, inputRef }) {
  const { user } = useAuth()
  const selfId = user?.id || null
  const [query, setQuery] = useState('')
  const [follows, setFollows] = useState([])
  const [found, setFound] = useState([])
  const [settled, setSettled] = useState('')
  const [searching, setSearching] = useState(false)

  useEffect(() => {
    if (!selfId) return undefined
    let alive = true
    getFollowing(selfId, 8).then((rows) => {
      if (!alive) return
      setFollows((rows || []).map((row) => row.followee).filter((p) => p?.id))
    })
    return () => { alive = false }
  }, [selfId])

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

  const taken = new Set([selfId, ...people.map((p) => p.id)].filter(Boolean))
  const typed = query.trim()
  const pool = typed ? found : follows
  const shown = pool.filter((p) => p?.id && !taken.has(p.id)).slice(0, typed ? 20 : 3)
  const showMiss = typed && !searching && settled === typed && shown.length === 0

  const add = (person) => {
    if (!person?.id || taken.has(person.id)) return
    onChange([...people, person])
    setQuery('')
  }

  return (
    <div className="ccf-people">
      <p className="text-label ccf-people__label">Invite</p>
      <label className="ccf-token">
        <span className="ccf-token__chips">
          {people.map((person) => (
            <button
              key={person.id}
              type="button"
              className="ccf-chip"
              data-kb-keep=""
              aria-label={`Remove ${personLabel(person)}`}
              onMouseDown={holdFocus}
              onClick={() => onChange(people.filter((p) => p.id !== person.id))}
            >
              <Avatar user={person} size="xs" />
              <span className="ccf-chip__name">{personLabel(person)}</span>
              <span aria-hidden="true">×</span>
            </button>
          ))}
        </span>
        <input
          ref={inputRef}
          className="ccf-token__in"
          type="text"
          value={query}
          placeholder="Add anyone by name"
          autoComplete="off"
          aria-label="Search people"
          data-kb-keep=""
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {shown.length > 0 && (
        <div className="ccf-suggest">
          {!typed && <p className="text-label ccf-suggest__h">Suggested</p>}
          {shown.map((person) => (
            <button
              key={person.id}
              type="button"
              className="ccf-suggest__row"
              data-kb-keep=""
              onMouseDown={holdFocus}
              onClick={() => add(person)}
            >
              <Avatar user={person} size="sm" />
              <span className="ccf-suggest__text">
                <span className="ccf-suggest__name">{personLabel(person)}</span>
                {person.display_name && person.username && person.display_name !== person.username && (
                  <span className="text-caption">{person.display_name}</span>
                )}
              </span>
              <span className="ccf-suggest__add" aria-hidden="true">+</span>
            </button>
          ))}
        </div>
      )}
      {showMiss && (
        <p className="text-caption ccf-suggest__miss">No one found for “{typed}”</p>
      )}
    </div>
  )
}

function GameRow({ game, optional, onPick }) {
  return (
    <button type="button" className="ccf-row ccf-row--btn" data-kb-keep="" onClick={onPick}>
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

function SetupBody({ draft, setDraft, peopleRef, ruleRef, onPickGame }) {
  const patch = (partial) => setDraft((d) => ({ ...d, ...partial }))
  const backlogCount = draft.kind === 'clear_out' ? getGamesFromList('want-to-play').length : 0
  let fine = ''
  if (draft.kind === 'clear_out') {
    const games = backlogCount === 1 ? '1 game' : `${backlogCount} games`
    fine = `No game to pick. You have ${games} in your Backlog. A finish counts when the game was in that player's Backlog on the start date.`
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
                  onClick={() => patch({ scope: id })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
        {draft.kind === 'achievement_hunt' && draft.scope === 'one' && (
          <GameRow game={draft.game} onPick={onPickGame} />
        )}

        {draft.kind === 'house_rules' && (
          <div className="ccf-row">
            <input
              ref={ruleRef}
              className="ccf-rule"
              type="text"
              value={draft.rule}
              maxLength={80}
              placeholder="Your rule"
              aria-label="The rule"
              autoComplete="off"
              data-kb-keep=""
              onChange={(e) => patch({ rule: e.target.value.slice(0, 80) })}
            />
          </div>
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

      <ChallengePeopleField
        people={draft.people}
        onChange={(people) => patch({ people })}
        inputRef={peopleRef}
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
  const [picking, setPicking] = useState(false)
  const [pending, setPending] = useState(false)
  const peopleRef = useRef(null)
  const ruleRef = useRef(null)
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
  const setupLive = boxOpen && draft.phase === 'setup'

  useLayoutEffect(() => {
    if (!setupLive) return
    const d = draftRef.current
    const ruleOk = d.kind !== 'house_rules' || d.rule.trim().length >= 3
    const el = ruleOk ? peopleRef.current : ruleRef.current
    el?.focus()
  }, [setupLive])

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
      <CenteredModal
        isOpen={boxOpen}
        onClose={onClose}
        onExited={handleExited}
        ariaLabel={draft.phase === 'kinds' ? 'New challenge' : kindLabel(draft.kind)}
        maxWidth={400}
        steady
        keyboardOnOpen={draft.phase === 'setup'}
        className="ccf-card"
      >
        {draft.phase === 'kinds' ? (
          <>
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
            <div className="cm-scroll ccf-body ccf-fade" key="kinds">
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
          </>
        ) : (
          <>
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
            <div className="cm-scroll ccf-body ccf-fade" key="setup">
              <SetupBody
                draft={draft}
                setDraft={setDraft}
                peopleRef={peopleRef}
                ruleRef={ruleRef}
                onPickGame={() => setPicking(true)}
              />
            </div>
          </>
        )}
      </CenteredModal>

      <GamePickerSheet
        isOpen={isOpen && picking}
        title="Choose a game"
        onSelect={(game) => {
          setDraft((d) => ({ ...d, game }))
          setPicking(false)
        }}
        onCancel={() => setPicking(false)}
      />
    </>
  )
}

/** The same invite field, in its own centered box, for "Invite more". */
export function ChallengeInviteBox({ isOpen, onClose, challengeId, onInvited }) {
  const [openSnap, setOpenSnap] = useState(isOpen)
  const [people, setPeople] = useState([])
  const [pending, setPending] = useState(false)
  const inputRef = useRef(null)

  if (isOpen !== openSnap) {
    setOpenSnap(isOpen)
    if (isOpen) {
      setPeople([])
      setPending(false)
    }
  }

  useLayoutEffect(() => {
    if (!isOpen) return
    inputRef.current?.focus()
  }, [isOpen])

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
      steady
      keyboardOnOpen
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
