import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LuCamera, LuCircleSlash, LuImage, LuRotateCcw, LuShuffle } from 'react-icons/lu'
import ActionSheet from './ActionSheet'
import { discardConfirm, useConfirmSheet } from './ConfirmSheet'
import IOSSwitch from './IOSSwitch'
import KeyboardAwareView from './KeyboardAwareView'
import ListArt, { artCoverSrc } from './ListArt'
import { showToast } from './Toast'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { getGameSwatches } from '../services/colorExtract'
import { updateListCover } from '../services/listService'
import { uploadListCover } from '../services/listCoverService'
import { mutateSWR, mutateSWRByPrefix } from '../services/swrCache'
import { ugcErrorKind, ugcErrorMessage } from '../services/moderationService'
import compressImage from '../utils/compressImage'
import { hapticImpact } from '../utils/haptics'
import {
  COVER_SUBTEXT_MAX,
  COVER_TEXT_MAX,
  COVER_TEXT_POSITIONS,
  COVER_TEXT_STYLES,
  COVER_VERSION,
  LAYOUT_GAMES,
  PALETTE_IDS,
  autoCover,
  resolveCover,
} from '../utils/listCover'
import './CoverEditor.css'

/** Fired once the editor has finished closing after a save: { listId }. */
export const LIST_COVER_SAVED_EVENT = 'gt:list-cover-saved'

const EXIT_MS = 220
const PHOTO_MENU_TITLE = 'Cover photo'
const FALLBACK_SWATCH = 'swatch:10'
const SWATCH_WAIT_MS = 400

const TABS = [
  ['layout', 'Layout'],
  ['games', 'Games'],
  ['text', 'Text'],
  ['color', 'Color'],
  ['fx', 'Effect'],
]

const LAYOUTS = [
  ['stack', 'Stack'],
  ['spot', 'Spotlight'],
  ['shelf', 'Shelf'],
  ['grid', 'Grid'],
  ['wall', 'Wall'],
  ['photo', 'Photo'],
]

const LAYOUT_CAPTIONS = {
  stack: 'Your lead game in front, two behind it.',
  spot: 'One game, framed in its own light.',
  shelf: 'Up to five covers in a row, room for words above.',
  grid: 'Four covers, tidy.',
  wall: 'Six covers on a tilted wall. Needs 6 games.',
  photo: 'Your own picture fills the cover.',
}

const STYLE_LABELS = {
  none: 'None',
  corner: 'Corner',
  big: 'Big',
  stacked: 'Stacked',
  echo: 'Echo',
  outline: 'Outline',
}

const POS_LABELS = { top: 'Top', mid: 'Middle', bot: 'Bottom' }

const EFFECTS = [
  ['none', 'None'],
  ['glow', 'Glow'],
  ['mono', 'Mono'],
  ['grain', 'Grain'],
]

const SHUFFLE_LAYOUTS = ['stack', 'spot', 'shelf', 'grid', 'wall']
/** None twice as likely as each other effect. */
const SHUFFLE_EFFECTS = ['none', 'none', 'glow', 'mono', 'grain']
const SHUFFLE_BG_KINDS = ['art', 'game', 'palette', 'two-tone']

const pick = (items) => items[Math.floor(Math.random() * items.length)]

function shuffled(items) {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** The list's games the renderer can draw: unique, in list order, with a cover. */
function editorGames(list) {
  const source = Array.isArray(list?.games) ? list.games : list?.previewGames || []
  const seen = new Set()
  const out = []
  for (const game of source) {
    const id = Number(game?.id)
    if (!Number.isSafeInteger(id) || seen.has(id) || !game?.image) continue
    seen.add(id)
    out.push({ id, image: game.image, title: game.title || '' })
  }
  return out
}

/** Keep the picks that are still in the list, cut to the layout, fill from list order. */
function fitGames(layout, picks, ids) {
  const max = LAYOUT_GAMES[layout]?.max || 0
  const out = picks.filter((id, i) => ids.includes(id) && picks.indexOf(id) === i).slice(0, max)
  for (const id of ids) {
    if (out.length >= max) break
    if (!out.includes(id)) out.push(id)
  }
  return out
}

const hexOf = (n) => n.toString(16).padStart(2, '0')
const rgbToHex = ({ r, g, b }) => `#${hexOf(r)}${hexOf(g)}${hexOf(b)}`

/** Up to the three distinct colors getGameSwatches returns, as '#rrggbb'. */
function swatchesToHex(swatches) {
  if (!swatches) return []
  const out = []
  for (const rgb of [swatches.vibrant, swatches.vibrantDark, swatches.muted]) {
    if (!rgb) continue
    const hex = rgbToHex(rgb)
    if (!out.includes(hex)) out.push(hex)
  }
  return out
}

function toCover(draft) {
  return {
    v: COVER_VERSION,
    layout: draft.layout,
    games: draft.games,
    text: { style: draft.textStyle, pos: draft.textPos },
    bg: draft.bg,
    effect: draft.effect,
  }
}

/** The draft the cover looks like right now (what the renderer resolves). */
function initialDraft(list, games) {
  const ids = games.map((g) => g.id)
  const stored = list?.cover || null
  const base = stored || autoCover(list)
  const art = resolveCover(list)
  const layout = art.layout
  const picked = layout === 'photo' ? base.games.filter((id) => ids.includes(id)) : art.games.map((g) => g.id)
  return {
    layout,
    games: picked,
    textStyle: base.text.style,
    textPos: base.text.pos,
    bg: art.bg,
    effect: art.effect,
  }
}

function isAutomatic(draft, ids) {
  return (
    draft.layout === 'stack' &&
    draft.textStyle === 'none' &&
    draft.bg.kind === 'art' &&
    draft.effect === 'none' &&
    JSON.stringify(draft.games) === JSON.stringify(ids.slice(0, LAYOUT_GAMES.stack.max))
  )
}

function snapshot(draft, words, sub, photoUrl) {
  return JSON.stringify([
    draft.layout,
    draft.games,
    draft.textStyle,
    draft.textPos,
    draft.bg,
    draft.effect,
    words,
    sub,
    draft.layout === 'photo' ? photoUrl : null,
  ])
}

function openPicker(input, capture) {
  if (!input) return
  if (capture) input.setAttribute('capture', capture)
  else input.removeAttribute('capture')
  input.click()
}

/** Patch every cache that holds this list so no screen shows the old cover. */
function patchCaches(listId, patch) {
  mutateSWR(`list:${listId}`, (current) => (current ? { ...current, ...patch } : current))
  mutateSWRByPrefix('library:lists:', (current) => {
    if (!current?.lists?.some((l) => l.id === listId)) return current
    return {
      ...current,
      lists: current.lists.map((l) => (l.id === listId ? { ...l, ...patch } : l)),
    }
  })
}

function TextSample({ style }) {
  if (style === 'none') return <LuCircleSlash size={22} aria-hidden="true" />
  if (style === 'stacked') {
    return (
      <span className="cover-editor__aa cover-editor__aa--stacked">
        AA
        <br />
        AA
      </span>
    )
  }
  if (style === 'echo') {
    return (
      <span className="cover-editor__aa cover-editor__aa--echo">
        <span>AA</span>
        <br />
        AA
      </span>
    )
  }
  return <span className={`cover-editor__aa cover-editor__aa--${style}`}>{style === 'outline' ? 'AA' : 'Aa'}</span>
}

/**
 * CoverEditor — the owner designs a list's cover: layout, games, words,
 * color and effect, with a live preview, Shuffle and Automatic.
 *
 * A full-screen layer over the current page, in-page state only: no
 * navigate(), no URL change, so the page underneath never remounts and
 * keeps its scroll spot. Mounted by the caller while it is open; it fades
 * in at center, and calls onClose(saved) after its own fade-out.
 *
 * Every option edits a local draft and the preview redraws at once.
 * Nothing is written until Save. A picked photo is only held in memory
 * (an object URL) and uploads on Save, and only when Photo is the layout.
 *
 * Props:
 *   list      normalized list (id, name, games, cover, coverText, coverSubtext, coverImageUrl)
 *   onClose   (saved: boolean) => void
 *   onSaved   (list) => void — the saved list, for the caller's local state
 */
export default function CoverEditor({ list, onClose, onSaved }) {
  const { reduced } = useMotionPreference()
  const [confirm, confirmSheet] = useConfirmSheet()

  const games = useMemo(() => editorGames(list), [list])
  const ids = useMemo(() => games.map((g) => g.id), [games])
  const gameById = useMemo(() => new Map(games.map((g) => [g.id, g])), [games])
  const listName = (list?.name || '').slice(0, COVER_TEXT_MAX)

  const initial = useMemo(() => {
    const draft = initialDraft(list, games)
    const words = (list?.coverText || list?.name || '').slice(0, COVER_TEXT_MAX)
    const sub = (list?.coverSubtext || '').slice(0, COVER_SUBTEXT_MAX)
    return { draft, words, sub, key: snapshot(draft, words, sub, null) }
    // The draft starts from the list as it was when the editor opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const [draft, setDraft] = useState(initial.draft)
  const [words, setWords] = useState(initial.words)
  const [sub, setSub] = useState(initial.sub)
  const [photo, setPhoto] = useState(null) // { file, url } picked this session, uploads on Save
  const [tab, setTab] = useState('layout')
  const [phase, setPhase] = useState('enter')
  const [saving, setSaving] = useState(false)
  const [photoMenu, setPhotoMenu] = useState(false)
  const [leadSwatches, setLeadSwatches] = useState([])

  const closingRef = useRef(false)
  const shuffleToken = useRef(0)
  const fileRef = useRef(null)

  const photoUrl = photo?.url || list?.coverImageUrl || null
  const leadId = draft.games[0] ?? ids[0] ?? null
  const lead = leadId != null ? gameById.get(leadId) || null : null
  const dirty = snapshot(draft, words, sub, photo?.url || null) !== initial.key

  // Fade in at center.
  useEffect(() => {
    const id = requestAnimationFrame(() => setPhase('in'))
    return () => cancelAnimationFrame(id)
  }, [])

  // Pending photo previews from an object URL; release it when replaced or closed.
  useEffect(() => {
    const url = photo?.url
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [photo])

  // The lead game's swatches, for the Color tab and Shuffle.
  const swatchesFor = useCallback(async (game) => {
    if (!game) return []
    try {
      return swatchesToHex(await getGameSwatches(game.image, game.id))
    } catch {
      return []
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setLeadSwatches([])
    swatchesFor(gameById.get(leadId)).then((hexes) => {
      if (!cancelled) setLeadSwatches(hexes)
    })
    return () => {
      cancelled = true
    }
    // Keyed on the lead's id: a refreshed list must not blink the swatches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadId, swatchesFor])

  const partnerOf = useCallback(
    (a, swatches = leadSwatches) => {
      const paletteIndex = PALETTE_IDS.indexOf(a)
      if (paletteIndex >= 0) return PALETTE_IDS[(paletteIndex + 2) % PALETTE_IDS.length]
      const at = swatches.indexOf(a)
      if (at >= 0 && swatches.length > 1) return swatches[(at + 1) % swatches.length]
      return swatches.find((hex) => hex !== a) || FALLBACK_SWATCH
    },
    [leadSwatches]
  )

  const layoutEnabled = useCallback(
    (layout) => layout === 'photo' || ids.length >= LAYOUT_GAMES[layout].min,
    [ids]
  )

  // ── The preview and the option previews: ListArt of the draft ───────────

  const previewBase = useMemo(
    () => ({ id: list?.id, name: list?.name || '', games, coverImageUrl: photoUrl }),
    [list, games, photoUrl]
  )

  const previewList = useMemo(
    () => ({ ...previewBase, cover: toCover(draft), coverText: words, coverSubtext: sub }),
    [previewBase, draft, words, sub]
  )

  const previewArt = useMemo(() => resolveCover(previewList), [previewList])
  const bloomSrc = previewArt.lead ? artCoverSrc(previewArt.lead.image, 236) : previewArt.photoUrl

  // ── Closing ──────────────────────────────────────────────────────────────

  const finish = useCallback(
    (saved) => {
      if (closingRef.current) return
      closingRef.current = true
      setPhase('out')
      window.setTimeout(
        () => {
          onClose?.(saved)
          if (saved) window.dispatchEvent(new CustomEvent(LIST_COVER_SAVED_EVENT, { detail: { listId: list?.id } }))
        },
        reduced ? 150 : EXIT_MS
      )
    },
    [list, onClose, reduced]
  )

  const handleCancel = useCallback(async () => {
    if (closingRef.current || saving) return
    if (dirty && !(await confirm(discardConfirm('cover', { editing: true })))) return
    finish(false)
  }, [confirm, dirty, finish, saving])

  // ── Draft edits ──────────────────────────────────────────────────────────

  const patch = useCallback((next) => setDraft((d) => ({ ...d, ...next })), [])

  const chooseLayout = (layout) => {
    if (saving) return
    if (layout === 'photo') {
      hapticImpact('Light')
      if (photoUrl && draft.layout !== 'photo') patch({ layout: 'photo' })
      else setPhotoMenu(true)
      return
    }
    if (!layoutEnabled(layout) || draft.layout === layout) return
    hapticImpact('Light')
    setDraft((d) => ({ ...d, layout, games: fitGames(layout, d.games, ids) }))
  }

  const toggleGame = (id) => {
    if (draft.layout === 'photo') return
    const max = LAYOUT_GAMES[draft.layout].max
    hapticImpact('Light')
    setDraft((d) => {
      const at = d.games.indexOf(id)
      if (at >= 0) return d.games.length > 1 ? { ...d, games: d.games.filter((g) => g !== id) } : d
      const kept = d.games.length >= max ? d.games.slice(0, max - 1) : d.games
      return { ...d, games: [...kept, id] }
    })
  }

  const chooseStyle = (style) => {
    if (draft.textStyle === style) return
    hapticImpact('Light')
    patch({ textStyle: style })
    if (style !== 'none' && !words.trim()) setWords(listName)
  }

  const changeWords = (value) => {
    setWords(value.slice(0, COVER_TEXT_MAX))
    if (draft.textStyle === 'none' && value.trim()) patch({ textStyle: 'big' })
  }

  const choosePos = (pos) => {
    if (draft.textPos === pos) return
    hapticImpact('Light')
    patch({ textPos: pos })
  }

  const chooseGameLight = () => {
    if (draft.bg.kind === 'art') return
    hapticImpact('Light')
    patch({ bg: { kind: 'art' } })
  }

  const chooseColor = (a) => {
    hapticImpact('Light')
    patch({ bg: draft.bg.kind === 'grad' ? { kind: 'grad', a, b: partnerOf(a) } : { kind: 'color', a } })
  }

  const toggleTwoTone = () => {
    if (draft.bg.kind === 'art') return
    // The switch fires its own Light haptic through this row's tap.
    hapticImpact('Light')
    patch({
      bg:
        draft.bg.kind === 'grad'
          ? { kind: 'color', a: draft.bg.a }
          : { kind: 'grad', a: draft.bg.a, b: partnerOf(draft.bg.a) },
    })
  }

  const chooseEffect = (effect) => {
    if (draft.effect === effect) return
    hapticImpact('Light')
    patch({ effect })
  }

  const useAutomatic = () => {
    if (saving) return
    hapticImpact('Light')
    shuffleToken.current += 1
    const auto = autoCover({ ...list, games })
    setDraft({
      layout: 'stack',
      games: auto.games,
      textStyle: 'none',
      textPos: auto.text.pos,
      bg: { kind: 'art' },
      effect: 'none',
    })
    setWords(listName)
    setSub('')
  }

  const shuffle = async () => {
    if (saving) return
    const layouts = SHUFFLE_LAYOUTS.filter(layoutEnabled)
    if (layouts.length === 0) return
    hapticImpact('Light')
    const token = (shuffleToken.current += 1)

    const layout = pick(layouts)
    const picked = shuffled(ids).slice(0, LAYOUT_GAMES[layout].max)
    const textStyle = pick(COVER_TEXT_STYLES)
    const next = {
      layout,
      games: picked,
      textStyle,
      textPos: pick(COVER_TEXT_POSITIONS),
      effect: pick(SHUFFLE_EFFECTS),
    }
    if (textStyle !== 'none' && !words.trim()) setWords(listName)

    const kind = pick(SHUFFLE_BG_KINDS)
    if (kind === 'game') {
      // A swatch sampled from the new lead. The rest of the shuffle waits for it
      // (cached after the first look at a game), but never longer than SWATCH_WAIT_MS:
      // a slow sample falls back to game light rather than stalling the preview.
      const hexes = await Promise.race([
        swatchesFor(gameById.get(picked[0])),
        new Promise((resolve) => window.setTimeout(() => resolve([]), SWATCH_WAIT_MS)),
      ])
      if (token !== shuffleToken.current) return
      const bg = hexes.length > 0 ? { kind: 'color', a: pick(hexes) } : { kind: 'art' }
      setDraft((d) => ({ ...d, ...next, bg }))
      return
    }
    let bg = { kind: 'art' }
    if (kind === 'palette') bg = { kind: 'color', a: pick(PALETTE_IDS) }
    if (kind === 'two-tone') {
      const a = pick(PALETTE_IDS)
      bg = { kind: 'grad', a, b: partnerOf(a) }
    }
    setDraft((d) => ({ ...d, ...next, bg }))
  }

  // ── Photo ────────────────────────────────────────────────────────────────

  const handlePhotoFile = async (file) => {
    if (!file) return
    let compressed
    try {
      compressed = await compressImage(file)
    } catch (err) {
      if (err?.code === 'IMAGE_UNREADABLE') {
        showToast("Couldn't read that photo", 'error', null, null, null, { sub: 'Try a different one' })
      } else {
        showToast("Couldn't use that photo", 'error', null, null, null, { sub: 'Try again' })
      }
      return
    }
    if (closingRef.current) return
    setPhoto({ file: compressed, url: URL.createObjectURL(compressed) })
    patch({ layout: 'photo' })
  }

  // ── Save ─────────────────────────────────────────────────────────────────

  const handleSave = async () => {
    if (saving || closingRef.current) return
    if (!dirty) {
      finish(false)
      return
    }
    hapticImpact('Medium')
    setSaving(true)

    const automatic = isAutomatic(draft, ids)
    const cover = automatic ? null : toCover(draft)
    const hideDefaultWords = draft.textStyle === 'none' && words.trim() === listName.trim()
    const coverText = cover && !hideDefaultWords ? words : ''
    const coverSubtext = cover ? sub : ''

    let saved
    try {
      saved = await updateListCover(list.id, { cover, coverText, coverSubtext })
    } catch (err) {
      setSaving(false)
      if (ugcErrorKind(err) === 'content_blocked') {
        showToast('Edit the words and try again', 'error')
      } else if (ugcErrorMessage(err)) {
        showToast(ugcErrorMessage(err), 'error')
      } else {
        showToast("Couldn't save the cover", 'error', null, null, null, { sub: 'Try again' })
      }
      return
    }

    let coverImageUrl = saved.coverImageUrl
    if (cover?.layout === 'photo' && photo?.file) {
      try {
        coverImageUrl = await uploadListCover(list.id, photo.file)
      } catch {
        setSaving(false)
        showToast("Couldn't upload your photo", 'error', null, null, null, { sub: 'Try again' })
        return
      }
    }

    const result = { ...saved, coverImageUrl }
    patchCaches(list.id, {
      cover: result.cover,
      coverText: result.coverText,
      coverSubtext: result.coverSubtext,
      coverImageUrl: result.coverImageUrl,
      updatedAt: result.updatedAt,
    })
    onSaved?.(result)
    finish(true)
  }

  // ── Render ───────────────────────────────────────────────────────────────

  const layoutPreview = (layout) => {
    if (layout === 'photo' && !photoUrl) {
      return (
        <span className="cover-editor__photo-tile" aria-hidden="true">
          <LuImage size={24} />
        </span>
      )
    }
    const cover = toCover({
      ...draft,
      layout,
      games: layout === 'photo' ? draft.games : fitGames(layout, draft.games, ids),
      textStyle: 'none',
    })
    return <ListArt list={{ ...previewBase, cover, coverText: '', coverSubtext: '' }} size={72} showWords={false} />
  }

  const effectPreview = (effect) => {
    const cover = toCover({ ...draft, effect, textStyle: 'none' })
    return <ListArt list={{ ...previewBase, cover, coverText: '', coverSubtext: '' }} size={72} showWords={false} />
  }

  const gamesMax = LAYOUT_GAMES[draft.layout]?.max || 0
  const bgColorA = draft.bg.kind === 'art' ? null : draft.bg.a

  const renderPanel = () => {
    if (tab === 'layout') {
      return (
        <>
          <div className="cover-editor__strip">
            {LAYOUTS.map(([id, label]) => {
              const enabled = layoutEnabled(id)
              return (
                <button
                  key={id}
                  type="button"
                  className="cover-editor__opt"
                  aria-pressed={draft.layout === id}
                  disabled={!enabled}
                  onClick={() => chooseLayout(id)}
                >
                  <span className="cover-editor__ring">{layoutPreview(id)}</span>
                  <span className="cover-editor__opt-label">{label}</span>
                </button>
              )
            })}
          </div>
          {draft.layout === 'photo' && photoUrl ? (
            <div className="cover-editor__cap-row">
              <p className="cover-editor__cap">{LAYOUT_CAPTIONS.photo}</p>
              <button
                type="button"
                className="cover-editor__change-photo"
                disabled={saving}
                onClick={() => {
                  if (saving) return
                  hapticImpact('Light')
                  setPhotoMenu(true)
                }}
              >
                Change photo
              </button>
            </div>
          ) : (
            <p className="cover-editor__cap">{LAYOUT_CAPTIONS[draft.layout]}</p>
          )}
        </>
      )
    }

    if (tab === 'games') {
      const isPhoto = draft.layout === 'photo'
      return (
        <>
          <div className="cover-editor__sub">
            <span>Games on the cover</span>
            {isPhoto ? null : <em>{`${draft.games.length} of ${gamesMax}`}</em>}
          </div>
          <div className={`cover-editor__games${isPhoto ? ' cover-editor__games--off' : ''}`}>
            {games.map((game) => {
              const at = draft.games.indexOf(game.id)
              const on = !isPhoto && at >= 0
              return (
                <button
                  key={game.id}
                  type="button"
                  className="cover-editor__game"
                  aria-pressed={on}
                  aria-label={game.title || 'Game'}
                  disabled={isPhoto}
                  onClick={() => toggleGame(game.id)}
                >
                  <img src={artCoverSrc(game.image, 120)} alt="" loading="lazy" decoding="async" draggable={false} />
                  {on ? <b className="cover-editor__badge">{at + 1}</b> : null}
                </button>
              )
            })}
          </div>
          <p className="cover-editor__cap">
            {isPhoto
              ? 'Your picture fills this cover. Pick another layout to choose games.'
              : 'Tap games in the order you want them. The first one leads: it sits in front and lights the cover.'}
          </p>
        </>
      )
    }

    if (tab === 'text') {
      return (
        <>
          <div className="cover-editor__sub">Style</div>
          <div className="cover-editor__strip">
            {COVER_TEXT_STYLES.map((style) => (
              <div key={style} className="cover-editor__tcol">
                <button
                  type="button"
                  className="cover-editor__tstyle"
                  aria-pressed={draft.textStyle === style}
                  aria-label={STYLE_LABELS[style]}
                  onClick={() => chooseStyle(style)}
                >
                  <TextSample style={style} />
                </button>
                <span className="cover-editor__tlabel">{STYLE_LABELS[style]}</span>
              </div>
            ))}
          </div>
          <div className="cover-editor__sub">Words</div>
          <label className="cover-editor__field">
            <input
              type="text"
              value={words}
              maxLength={COVER_TEXT_MAX}
              placeholder="Cover text"
              aria-label="Words on the cover"
              autoComplete="off"
              onChange={(e) => changeWords(e.target.value)}
            />
            <span className="cover-editor__count">{`${words.length}/${COVER_TEXT_MAX}`}</span>
          </label>
          <label className="cover-editor__field cover-editor__field--gap">
            <input
              type="text"
              value={sub}
              maxLength={COVER_SUBTEXT_MAX}
              placeholder="Small line, like 2025 or Vol. 2"
              aria-label="Small line"
              autoComplete="off"
              onChange={(e) => setSub(e.target.value.slice(0, COVER_SUBTEXT_MAX))}
            />
          </label>
          <div className="cover-editor__sub">Position</div>
          <div className="cover-editor__segm" role="group" aria-label="Position">
            {COVER_TEXT_POSITIONS.map((pos) => (
              <button
                key={pos}
                type="button"
                className="cover-editor__segm-btn"
                aria-pressed={draft.textPos === pos}
                onClick={() => choosePos(pos)}
              >
                <span className="cover-editor__face">{POS_LABELS[pos]}</span>
              </button>
            ))}
          </div>
        </>
      )
    }

    if (tab === 'color') {
      const twoTone = draft.bg.kind === 'grad'
      return (
        <>
          <div className="cover-editor__sub">From the lead game</div>
          <div className="cover-editor__swatches">
            <button
              type="button"
              className="cover-editor__sw"
              aria-pressed={draft.bg.kind === 'art'}
              aria-label="Game light"
              onClick={chooseGameLight}
            >
              <span className="cover-editor__dot cover-editor__dot--game">
                {lead ? <img src={artCoverSrc(lead.image, 80)} alt="" decoding="async" draggable={false} /> : null}
              </span>
            </button>
            {leadSwatches.map((hex, i) => (
              <button
                key={hex}
                type="button"
                className="cover-editor__sw"
                aria-pressed={bgColorA === hex}
                aria-label={`Game color ${i + 1}`}
                onClick={() => chooseColor(hex)}
              >
                <span className="cover-editor__dot" style={{ background: hex }} />
              </button>
            ))}
          </div>
          <div className="cover-editor__sub">Colors</div>
          <div className="cover-editor__swatches">
            {PALETTE_IDS.map((id, i) => (
              <button
                key={id}
                type="button"
                className="cover-editor__sw"
                aria-pressed={bgColorA === id}
                aria-label={`Color ${i + 1}`}
                onClick={() => chooseColor(id)}
              >
                <span className={`cover-editor__dot cover-editor__dot--${id.replace(':', '-')}`} />
              </button>
            ))}
          </div>
          <button
            type="button"
            className="cover-editor__tog"
            role="switch"
            aria-checked={twoTone}
            disabled={draft.bg.kind === 'art'}
            onClick={toggleTwoTone}
          >
            <span>Two-tone</span>
            <IOSSwitch checked={twoTone} presentational />
          </button>
        </>
      )
    }

    return (
      <>
        <div className="cover-editor__strip">
          {EFFECTS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="cover-editor__opt"
              aria-pressed={draft.effect === id}
              onClick={() => chooseEffect(id)}
            >
              <span className="cover-editor__ring">{effectPreview(id)}</span>
              <span className="cover-editor__opt-label">{label}</span>
            </button>
          ))}
        </div>
        <p className="cover-editor__cap">Mono turns the covers black and white so your color carries the cover.</p>
      </>
    )
  }

  return (
    <>
      {createPortal(
        <div
          className="cover-editor"
          data-phase={phase}
          data-reduced={reduced ? 'true' : undefined}
          role="dialog"
          aria-modal="true"
          aria-label="Edit cover"
        >
          <div className="cover-editor__bar">
            <button type="button" className="cover-editor__cancel" onClick={handleCancel}>
              Cancel
            </button>
            <h2 className="cover-editor__title">Cover</h2>
            <button
              type="button"
              className="cover-editor__save"
              onClick={handleSave}
              disabled={saving}
              aria-busy={saving || undefined}
            >
              Save
            </button>
          </div>

          <div className="cover-editor__stage">
            {bloomSrc ? (
              <span className="cover-editor__bloom" aria-hidden="true">
                <img src={bloomSrc} alt="" decoding="async" draggable={false} />
              </span>
            ) : null}
            <div className="cover-editor__preview">
              <ListArt list={previewList} size={236} eager />
            </div>
            <div className="cover-editor__tools">
              <button type="button" className="cover-editor__tool" onClick={shuffle} disabled={saving}>
                <span className="cover-editor__pill">
                  <LuShuffle size={16} aria-hidden="true" />
                  Shuffle
                </span>
              </button>
              <button type="button" className="cover-editor__tool" onClick={useAutomatic} disabled={saving}>
                <span className="cover-editor__pill">
                  <LuRotateCcw size={16} aria-hidden="true" />
                  Automatic
                </span>
              </button>
            </div>
          </div>

          <div className="cover-editor__tabs" role="tablist" aria-label="Cover options">
            {TABS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                className="cover-editor__tab"
                aria-selected={tab === id}
                onClick={() => {
                  if (tab === id) return
                  hapticImpact('Light')
                  setTab(id)
                }}
              >
                <span className="cover-editor__face">{label}</span>
              </button>
            ))}
          </div>

          <KeyboardAwareView mode="scroll" className="cover-editor__panel">
            <div key={tab} className="cover-editor__pane" role="tabpanel">
              {renderPanel()}
            </div>
          </KeyboardAwareView>

          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void handlePhotoFile(file)
            }}
          />
        </div>,
        document.body
      )}

      <ActionSheet
        isOpen={photoMenu}
        onClose={() => setPhotoMenu(false)}
        title={PHOTO_MENU_TITLE}
        layer="top"
        items={[
          {
            label: 'Take Photo',
            icon: <LuCamera size={18} aria-hidden="true" />,
            onClick: () => openPicker(fileRef.current, 'environment'),
          },
          {
            label: 'Photo Library',
            icon: <LuImage size={18} aria-hidden="true" />,
            onClick: () => openPicker(fileRef.current, null),
          },
        ]}
      />
      {confirmSheet}
    </>
  )
}
