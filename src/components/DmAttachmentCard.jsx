import React from 'react'
import { useNavigate } from 'react-router-dom'
import { Gem, Trophy } from 'lucide-react'
import {
  attachmentKindLabel,
  attachmentVisual,
  normalizeAttachment,
} from '../utils/dmAttachment'
import { getGameNavStub } from '../utils/gameNavStub'
import { BADGES, getRepresentativeBadge } from '../data/badges'
import Avatar from './Avatar'
import LevelRing from './level/LevelRing'
import BadgeMedallion from './BadgeMedallion'
import { LevelProgressRing } from './level/ProfileLevelRow'
import './DmAttachmentCard.css'

/**
 * DmAttachmentCard — the one shape every shared item takes inside a
 * conversation: a picture at the left, then a kind line, the title, an
 * optional detail line and an optional pill. Which picture is drawn comes
 * from the attachment (see src/utils/dmAttachment.js); a picture whose data
 * is missing is simply left out.
 *
 * Props:
 *   attachment   the stored attachment, in any shape (it is normalized here)
 *   interactive  true (default) renders the whole card as one button that
 *                opens url_path. false renders a plain card, for previews.
 */

const PICTURE_SIZE = 46

/** The app's badge catalogue entry for an attachment id, or null. */
function resolveBadge(id) {
  if (id == null) return null
  const key = String(id)
  return BADGES.find((b) => b.id === key) || getRepresentativeBadge(key) || null
}

function Medal({ tone }) {
  const journal = tone === 'journal'
  const Icon = journal ? Gem : Trophy
  return (
    <span
      className={`dm-att__medal${journal ? ' dm-att__medal--journal' : ''}`}
      aria-hidden="true"
    >
      <Icon size={22} strokeWidth={1.9} />
    </span>
  )
}

function Picture({ attachment, visual }) {
  switch (visual) {
    case 'cover':
      return attachment.cover_url ? (
        <img
          src={attachment.cover_url}
          alt=""
          className="dm-att__cover"
          loading="lazy"
        />
      ) : null

    case 'medal':
      return <Medal tone={attachment.tone} />

    case 'badge': {
      const badge = resolveBadge(attachment.id)
      return badge ? (
        <span className="dm-att__badge">
          <BadgeMedallion badge={badge} earned size={PICTURE_SIZE} />
        </span>
      ) : (
        <Medal tone={attachment.tone} />
      )
    }

    case 'ring': {
      // A level uses the same ring the profile shows, with the level inside.
      if (attachment.type === 'level' && attachment.number != null) {
        const fraction = attachment.percent != null ? attachment.percent / 100 : 1
        return (
          <LevelProgressRing
            size={PICTURE_SIZE}
            stroke={4}
            level={attachment.number}
            fraction={fraction}
            className="dm-att__level-ring"
          />
        )
      }
      if (attachment.percent == null) return null
      return (
        <span
          className="dm-att__ring"
          style={{ '--dm-att-pct': `${attachment.percent}%` }}
          aria-hidden="true"
        >
          <i>{Math.round(attachment.percent)}%</i>
        </span>
      )
    }

    case 'avatar':
      return (
        <span className="avatar-ringed dm-att__avatar" aria-hidden="true">
          <Avatar
            avatarUrl={attachment.cover_url || null}
            name={attachment.title}
            seed={attachment.id != null ? String(attachment.id) : undefined}
            ring={false}
            className="dm-att__avatar-img"
          />
          {attachment.ring != null && (
            <LevelRing level={attachment.ring} photoSize={PICTURE_SIZE} progress={null} />
          )}
        </span>
      )

    case 'covers': {
      const covers = attachment.covers || []
      if (!covers.length) return null
      return (
        <span className="dm-att__fan" aria-hidden="true">
          {covers.map((url, i) => (
            <img key={`${url}-${i}`} src={url} alt="" className="dm-att__fan-cover" loading="lazy" />
          ))}
        </span>
      )
    }

    default:
      return null
  }
}

export default function DmAttachmentCard({ attachment: raw, interactive = true }) {
  const navigate = useNavigate()
  const attachment = normalizeAttachment(raw)
  if (!attachment) return null

  const label = attachmentKindLabel(attachment.type, attachment.provider)
  const kindLine = attachment.subtitle ? `${label} \u00b7 ${attachment.subtitle}` : label
  const visual = attachmentVisual(attachment)

  const handleTap = () => {
    if (!attachment.url_path) return
    // A shared game opens with the cover and title the card is showing.
    navigate(
      attachment.url_path,
      attachment.type === 'game'
        ? { state: getGameNavStub({ title: attachment.title, image: attachment.cover_url }) }
        : undefined,
    )
  }

  const body = (
    <>
      <Picture attachment={attachment} visual={visual} />
      <span className="dm-att__body">
        <span className="dm-att__kind">{kindLine}</span>
        <span className="dm-att__title">{attachment.title}</span>
        {attachment.detail && <span className="dm-att__detail">{attachment.detail}</span>}
        {attachment.pill && <span className="dm-att__pill">{attachment.pill}</span>}
      </span>
    </>
  )

  if (!interactive) {
    return <div className="dm-att dm-att--static">{body}</div>
  }

  return (
    <button
      type="button"
      className="dm-att"
      onClick={handleTap}
      disabled={!attachment.url_path}
      aria-label={`${label}: ${attachment.title}`}
    >
      {body}
    </button>
  )
}
