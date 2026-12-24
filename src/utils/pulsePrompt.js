/**
 * pulsePrompt — the question on a Pulse post's reply bar. No imports.
 *
 *   pulsePrompt(entry)   one shaped Pulse entry -> a short question that fits it
 *   talkPreview(body)    a comment's text as one safe line for the card
 *
 * The same question becomes the placeholder on the page the bar opens, so the
 * words do not change under the reader's finger.
 */

const DEFAULT_PROMPT = 'Say something'

// Finished games: asked of someone who has already played them. Several, because
// these posts often sit one after another.
const FINISHED_RUN = [
  'Which one was your favorite?',
  'Which one would you play again?',
  'Which one surprised you?',
]

/** The same post always gets the same question. */
function pick(list, seed) {
  let n = 0
  for (const ch of String(seed ?? '')) n = (n * 31 + ch.charCodeAt(0)) >>> 0
  return list[n % list.length]
}

function starsLabel(rating) {
  const n = Number(rating)
  if (!Number.isFinite(n) || n <= 0) return null
  return `${n} star${n === 1 ? '' : 's'}`
}

function opinionPrompt(item) {
  if (item.isOwn) return 'Say more about it'
  const stars = starsLabel(item.rating)
  return stars ? `Agree with ${stars}?` : 'What did you think of it?'
}

function finishedPrompt(item) {
  if (item.isOwn) return 'Say how it went'
  const stars = starsLabel(item.rating)
  return stars ? `Agree with ${stars}?` : 'Worth playing?'
}

export function pulsePrompt(entry) {
  if (!entry) return DEFAULT_PROMPT
  const item = entry.item || entry.items?.[0] || entry.members?.[0]
  if (!item) return DEFAULT_PROMPT
  const own = !!item.isOwn

  switch (entry.kind) {
    case 'review':
    case 'rated':
      return opinionPrompt(item)
    case 'finished':
    case 'own':
      return finishedPrompt(item)
    case 'cluster':
      return 'Worth playing?'
    case 'finishedRun':
      return own ? 'Say which one stood out' : pick(FINISHED_RUN, item.id)
    case 'started':
      return own ? 'Say how it’s going' : 'Got a tip for the start?'
    case 'sessions':
      return own ? 'Say how it’s going' : 'How’s it going so far?'
    case 'startedRun':
      return own ? 'Ask which one is worth it' : 'Which one is worth sticking with?'
    case 'backlogRun':
      return own ? 'Ask which one to play first' : 'Which one should they play first?'
    case 'list':
      return own ? 'Ask what’s missing' : 'What’s missing from this list?'
    case 'qa':
      return item.type === 'qa_best' ? 'Got a better answer?' : 'Know the answer?'
    case 'post':
      if (own) return 'Add a reply'
      return item.post?.poll ? 'Say why you’d pick it' : 'What do you think?'
    case 'compact':
      if (item.type === 'played') return own ? 'Say how it’s going' : 'How’s it going so far?'
      if (item.type === 'backlogged') return own ? 'Ask if it’s worth it' : 'Should they play it next?'
      if (item.type === 'listed') return 'Good pick?'
      return DEFAULT_PROMPT
    default:
      return DEFAULT_PROMPT
  }
}

const PREVIEW_MAX = 140

/** One line, with anything a commenter marked as a spoiler taken out. Null when nothing is left. */
export function talkPreview(body) {
  const text = String(body || '')
    .replace(/\[spoiler\][\s\S]*?(\[\/spoiler\]|$)/gi, ' (spoiler) ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return null
  return text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX).trimEnd()}…` : text
}
