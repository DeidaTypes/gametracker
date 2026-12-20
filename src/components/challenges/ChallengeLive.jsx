import React, { useMemo, useState } from 'react'
import { Check, Flag, Lock, Plus, RotateCcw, SlidersHorizontal, Trophy, Users } from 'lucide-react'
import Avatar from '../Avatar'
import { coverSizeForDisplay, coverUrl } from '../../services/igdbImage'
import { formatDate, kindLabel, ordinal } from '../../services/circleChallengeService'
import {
  byRank,
  clockFor,
  clubCredits,
  clubProgress,
  headlineFor,
  lanePct,
  personName,
  sublineFor,
} from './challengeStanding'
import { useTimeToBeat } from './useTimeToBeat'
import './ChallengeLive.css'

const KIND_ICON = {
  clear_out: Flag,
  game_club: Users,
  achievement_hunt: Trophy,
  house_rules: SlidersHorizontal,
}

const STATUS_LABEL = {
  want_to_play: 'Backlog',
  playing: 'Currently Playing',
  played: 'Played',
  dropped: 'Dropped',
}

function motionOff() {
  if (typeof window === 'undefined') return true
  try {
    if (document.body?.getAttribute('data-reduce-motion') === 'true') return true
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function KindLine({ kind }) {
  const Icon = KIND_ICON[kind] || Flag
  return (
    <p className="cl-kind">
      <Icon size={14} aria-hidden="true" />
      {kindLabel(kind)}
    </p>
  )
}

function Face({ user, size }) {
  const avatarSize = size === 'lane' ? 'sm' : size === 'md' ? 'sm' : 'xs'
  return (
    <span className={`cl-face cl-face--${size}`}>
      <Avatar user={user} size={avatarSize} ring={false} />
    </span>
  )
}

function artUrl(image) {
  return typeof image === 'string' && /^https?:/i.test(image) ? image : null
}

function ago(iso) {
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return ''
  const diff = Date.now() - t
  if (diff < 60000) return 'Just now'
  const m = Math.round(diff / 60000)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return h === 1 ? '1h ago' : `${h}h ago`
  const d = Math.round(h / 24)
  if (d === 1) return 'Yesterday'
  if (d < 7) return `${d}d ago`
  return formatDate(iso, { weekday: false })
}

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

function dayBucket(iso) {
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return 'Earlier'
  const today = startOfDay(new Date())
  const day = startOfDay(new Date(t))
  const diff = Math.round((today - day) / 86400000)
  if (diff <= 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  if (diff < 7) return 'This week'
  return 'Earlier'
}

function groupCounted(counted) {
  const order = ['Today', 'Yesterday', 'This week', 'Earlier']
  const map = new Map(order.map((key) => [key, []]))
  const rows = [...(counted || [])].sort((a, b) => {
    const at = new Date(a.at).getTime()
    const bt = new Date(b.at).getTime()
    return (Number.isFinite(bt) ? bt : 0) - (Number.isFinite(at) ? at : 0)
  })
  for (const entry of rows) {
    map.get(dayBucket(entry.at)).push(entry)
  }
  return order.filter((key) => map.get(key).length > 0).map((key) => [key, map.get(key)])
}

function countedCopy(item, entry, row) {
  const name = personName(row?.user, row?.isMe)
  const when = ago(entry.at)
  if ((item.kind === 'clear_out' || item.kind === 'game_club') && entry.title) {
    return { title: `${name} finished ${entry.title}`, sub: when }
  }
  if (item.kind === 'achievement_hunt' && entry.title) {
    return {
      title: `${name} unlocked ${entry.title}`,
      sub: [entry.gameTitle, when].filter(Boolean).join(' · '),
    }
  }
  if (item.kind === 'house_rules') {
    return { title: `${name} did it`, sub: when }
  }
  return { title: name, sub: when }
}

function Clock({ item }) {
  const clock = clockFor(item)
  const left = clock.left === 1 ? '1 day left' : `${clock.left} days left`
  return (
    <div className="cl-clock">
      <div className="cl-clock__bar">
        <i style={{ '--cl-p': String(clock.pct / 100) }} />
        <span style={{ left: `${clock.pct}%` }} />
      </div>
      <div className="cl-clock__t">
        <span>{`Day ${clock.day} of ${clock.days}`}</span>
        <b>{left}</b>
      </div>
    </div>
  )
}

function finePrint(item) {
  if (item.kind === 'clear_out') {
    return "A finish counts when the game was in that player's Backlog at any point during the challenge."
  }
  if (item.kind === 'game_club') {
    return `Ratings stay sealed until ${formatDate(item.endsAt, { weekday: false })}.`
  }
  if (item.kind === 'achievement_hunt') {
    return 'Counts achievements unlocked after the start.'
  }
  if (item.kind === 'house_rules') {
    return 'Every +1 shows in What counted with a time.'
  }
  return ''
}

function CountArt({ item, entry }) {
  const src = artUrl(entry.image)
  if (item.kind === 'house_rules') {
    return (
      <span className="cl-tile" aria-hidden="true">
        <Check size={18} />
      </span>
    )
  }
  if (item.kind === 'achievement_hunt') {
    if (src) {
      return (
        <span className="cl-tile cl-tile--img">
          <img src={src} alt="" />
        </span>
      )
    }
    return (
      <span className="cl-tile" aria-hidden="true">
        <Trophy size={18} />
      </span>
    )
  }
  if (src) {
    return (
      <span className="cl-cover">
        <img src={src} alt="" />
      </span>
    )
  }
  return <span className="cl-cover cl-cover--empty" />
}

function ChallengeLive({
  item,
  busy,
  onJoin,
  onDecline,
  onMark,
  onInvite,
  onOpenUser,
  onOpenGame,
}) {
  const [animate] = useState(() => !motionOff())
  const club = item.kind === 'game_club'
  const rows = byRank(item.standings)
  const lead = rows.reduce((max, row) => Math.max(max, Number(row.score) || 0), 0)
  const me = rows.find((row) => row.isMe)
  const invited = item.invited || []
  const counted = item.counted || []
  const groups = useMemo(() => groupCounted(counted), [counted])
  const showJoin = item.canJoin && item.myState !== 'joined'
  const showDecline = item.myState === 'invited'
  const showMark = item.kind === 'house_rules' && item.myState === 'joined'
  const showInvite = item.isCreator
  const showGhosts = item.myState === 'joined' || item.isCreator
  const solo = rows.length < 2
  const showNudge = item.isCreator && solo
  const credits = clubCredits(item)
  const beatSeconds = useTimeToBeat(club ? item.game?.igdbGameId : null)
  const head = headlineFor(item)
  const cover = item.game?.coverImageId
    ? coverUrl(item.game.coverImageId, coverSizeForDisplay(84))
    : null
  const users = new Map()
  for (const row of rows) {
    if (row.user?.id) users.set(row.user.id, row)
  }
  const target = Number(item.target)
  const hasTarget = Number.isFinite(target) && target > 0
  const raceHint = hasTarget ? `first to ${target}` : 'most wins'
  const ticks = hasTarget && target > 1 && target <= 20
    ? Array.from({ length: target - 1 }, (_, i) => ((i + 1) / target) * 100)
    : []
  const fine = finePrint(item)
  const invitedName = invited[0] ? (invited[0].username || invited[0].displayName || 'Someone') : null
  const endDate = formatDate(item.endsAt, { weekday: false })

  return (
    <div className={animate ? 'cl-root cl-in' : 'cl-root'}>
      {club ? (
        <header className="cl-clubhero">
          {cover ? (
            <span className="cl-clubhero__cover">
              <img src={cover} alt="" />
            </span>
          ) : (
            <span className="cl-clubhero__cover cl-clubhero__cover--empty" />
          )}
          <div className="cl-clubhero__text">
            <KindLine kind={item.kind} />
            {item.game?.title ? <h1 className="cl-big cl-big--club">{item.game.title}</h1> : null}
            <p className="cl-sub">
              {solo ? (
                credits.n > 0 ? 'You have seen the credits' : 'Nobody else has joined yet'
              ) : (
                <>
                  <b>{`${credits.n} of ${credits.m}`}</b>
                  {credits.n === 1 ? ' has seen the credits' : ' have seen the credits'}
                </>
              )}
            </p>
          </div>
        </header>
      ) : (
        <header className="cl-hero">
          <KindLine kind={item.kind} />
          <h1 className="cl-big">
            {head.strong ? <b>{head.strong}</b> : null}
            {head.rest ? ` ${head.rest}` : ''}
          </h1>
          {item.kind === 'house_rules' && item.rule ? (
            <p className="cl-quote">{`"${item.rule}"`}</p>
          ) : null}
          {sublineFor(item) ? <p className="cl-sub">{sublineFor(item)}</p> : null}
        </header>
      )}

      <Clock item={item} />

      {(showJoin || showDecline) && (
        <div className="cl-actions">
          {showJoin && (
            <button type="button" className="cl-btn" disabled={busy} onClick={() => onJoin(true)}>
              Join
            </button>
          )}
          {showDecline && (
            <button type="button" className="cl-btn cl-btn--quiet" disabled={busy} onClick={() => onDecline(false)}>
              Decline
            </button>
          )}
        </div>
      )}

      {showMark && (
        <div className="cl-plus">
          <button type="button" className="cl-btn cl-btn--go" onClick={() => onMark(1)}>
            <Plus size={22} aria-hidden="true" />
            I did it
          </button>
          <button
            type="button"
            className="cl-btn cl-btn--quiet cl-btn--undo"
            aria-label="Undo"
            disabled={!me || !(me.score > 0)}
            onClick={() => onMark(-1)}
          >
            <RotateCcw size={18} aria-hidden="true" />
          </button>
        </div>
      )}

      {!club && (
        <section className="cl-section">
          <h2 className="cl-h">
            The race
            <small>{raceHint}</small>
          </h2>
          <div className="cl-track">
            {rows.map((row, index) => {
              const pct = lanePct(item, row.score, lead)
              const score = Number.isFinite(Number(row.score)) ? row.score : 0
              const place = row.rank > 0 ? row.rank : index + 1
              const showPlace = rows.length > 1
              return (
                <button
                  key={row.user?.id || index}
                  type="button"
                  className={`cl-lane${row.isMe ? ' cl-lane--me' : ''}`}
                  onClick={() => onOpenUser(row.user)}
                >
                  <span className="cl-lane__t">
                    <span className="cl-lane__n">
                      {personName(row.user, row.isMe)}
                      {showPlace ? <span>{` · ${ordinal(place)}`}</span> : null}
                    </span>
                    <b className="cl-lane__s">
                      {score}
                      {hasTarget ? <span>{` / ${target}`}</span> : null}
                    </b>
                  </span>
                  <span className="cl-road">
                    <i style={{ '--cl-p': String(pct / 100) }} />
                    {ticks.map((left) => (
                      <u key={left} style={{ left: `${left}%` }} />
                    ))}
                    <span
                      className="cl-runner"
                      style={{ left: `${pct}%`, '--cl-from': `${Math.round(pct * 2.6)}px` }}
                    >
                      <Face user={row.user} size="lane" />
                    </span>
                    {hasTarget ? (
                      <span className="cl-flag" aria-hidden="true">
                        <Flag size={14} />
                      </span>
                    ) : null}
                  </span>
                </button>
              )
            })}

            {showGhosts && invited.map((person) => (
              <button
                key={person.id}
                type="button"
                className="cl-lane cl-lane--ghost"
                onClick={() => onOpenUser(person)}
              >
                <span className="cl-lane__t">
                  <span className="cl-lane__n">
                    {person.username || person.displayName || 'Player'}
                    <span> · invited</span>
                  </span>
                </span>
                <span className="cl-road">
                  <span className="cl-runner" style={{ left: '0%' }}>
                    <Face user={person} size="lane" />
                  </span>
                </span>
              </button>
            ))}

            {showInvite && (
              <button type="button" className="cl-invite" onClick={onInvite}>
                <span><Plus size={16} aria-hidden="true" /></span>
                Invite more
              </button>
            )}
          </div>
        </section>
      )}

      {club && (
        <section className="cl-section">
          <h2 className="cl-h">
            Where everyone is
            <small>ratings sealed</small>
          </h2>
          <div className="cl-track">
            {rows.map((row, index) => {
              const prog = clubProgress(row, beatSeconds)
              const status = prog.finished ? 'Finished' : (STATUS_LABEL[row.status] || "Hasn't started")
              const meta = prog.text ? `${status} · ${prog.text}` : status
              const finished = prog.finished
              return (
                <button
                  key={row.user?.id || index}
                  type="button"
                  className={`cl-state${row.isMe ? ' cl-state--me' : ''}${finished ? ' cl-state--fin' : ''}`}
                  onClick={() => onOpenUser(row.user)}
                >
                  <Face user={row.user} size="md" />
                  <span className="cl-state__t">
                    {personName(row.user, row.isMe)}
                    <span className="cl-sub">{meta}</span>
                    {/* Real progress only. The slot keeps its height when there is
                        nothing to measure, so rows never shift. */}
                    <span
                      className={`cl-prog${prog.percent == null ? ' cl-prog--none' : ''}`}
                      aria-hidden="true"
                    >
                      <i style={{ '--cl-p': String((prog.percent || 0) / 100) }} />
                    </span>
                  </span>
                  {row.hasRating ? (
                    <span className="cl-chip cl-chip--on">
                      <Lock size={12} aria-hidden="true" />
                      Rated
                    </span>
                  ) : finished && !row.isMe ? (
                    <span className="cl-chip">Not rated</span>
                  ) : null}
                </button>
              )
            })}
            {showInvite && (
              <button type="button" className="cl-invite" onClick={onInvite}>
                <span><Plus size={16} aria-hidden="true" /></span>
                Invite more
              </button>
            )}
          </div>
        </section>
      )}

      {showNudge && !club && (
        <div className="cl-nudge">
          <span className="cl-tile"><Users size={18} aria-hidden="true" /></span>
          <span>
            <b>It is a race once someone joins</b>
            <span className="cl-sub">
              {invitedName
                ? `${invitedName} has not answered yet. Invite more people to get it going.`
                : 'Invite people to get it going.'}
            </span>
          </span>
        </div>
      )}

      {club && (
        <div className="cl-nudge">
          <span className="cl-tile"><Lock size={18} aria-hidden="true" /></span>
          <span>
            <b>{endDate ? `Ratings open on ${endDate}` : 'Ratings open when this wraps up'}</b>
            <span className="cl-sub">Until then you only see who has rated, never the stars.</span>
          </span>
        </div>
      )}

      {counted.length > 0 && (
        <section className="cl-section">
          <h2 className="cl-h">What counted</h2>
          {groups.map(([label, entries]) => (
            <div key={label}>
              <p className="cl-day">{label}</p>
              <div className="cl-feed">
                {entries.map((entry, index) => {
                  const row = users.get(entry.userId)
                  const copy = countedCopy(item, entry, row)
                  const canOpen = (item.kind === 'clear_out' || item.kind === 'game_club') && entry.igdbGameId
                  const art = <CountArt item={item} entry={entry} />
                  return (
                    <div key={`${entry.userId || 'x'}-${entry.at || index}`} className="cl-item">
                      {canOpen ? (
                        <button
                          type="button"
                          className="cl-artbtn"
                          aria-label={entry.title || 'Open game'}
                          onClick={() => onOpenGame(entry.igdbGameId)}
                        >
                          {art}
                        </button>
                      ) : art}
                      <span className="cl-item__t">
                        <b>{copy.title}</b>
                        {copy.sub ? <span className="cl-sub">{copy.sub}</span> : null}
                      </span>
                      <Face user={row?.user} size="xs" />
                      <span className="cl-pt">+1</span>
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </section>
      )}

      {fine ? <p className="cl-fine">{fine}</p> : null}
    </div>
  )
}

export default ChallengeLive
