/**
 * The "@name " a reply starts with.
 *
 * Every row in a thread can be replied to, so the name changes as the person
 * taps from one to the next. Names can hold spaces: take off exactly the name
 * that was put there, not just its first word.
 */
export function dropMention(text, name) {
  const mention = name ? `@${name} ` : ''
  if (mention && text.startsWith(mention)) return text.slice(mention.length)
  return text.replace(/^@\S+\s*/, '')
}

export function swapMention(text, fromName, toName) {
  const mention = `@${toName} `
  return text.startsWith(mention) ? text : mention + dropMention(text, fromName)
}

/** Threads are one level deep: a reply to a reply hangs off the same comment. */
export function threadParentId(target) {
  return target?.parent_comment_id || target?.id || null
}
