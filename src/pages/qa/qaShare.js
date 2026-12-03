import { showToast } from '../../components/Toast'
import { SHARE_LINKS_ENABLED, siteLink } from '../../config/site'
import { shareContent } from '../../utils/share'

/**
 * Public link to a question: https://<site>/q/<id>. '' when the site is not
 * configured — callers share the question text without a link, and hide
 * "Copy link" (see QA_LINKS_AVAILABLE).
 *
 * @param {{ id: string, title?: string, game_title?: string, game_cover_image_id?: string }} question
 */
export function qaQuestionUrl(question) {
  return siteLink('question', question?.id, {
    title: question?.title,
    subtitle: question?.game_title ? `Question about ${question.game_title}` : '',
    covers: [question?.game_cover_image_id],
  })
}

/** Whether "Copy link" can do anything. False until VITE_SITE_URL is set. */
export const QA_LINKS_AVAILABLE = SHARE_LINKS_ENABLED

export async function shareQaQuestion(question) {
  if (!question?.id) return
  const title = question.title || 'Question'
  const result = await shareContent({
    title,
    text: title,
    url: qaQuestionUrl(question),
    dialogTitle: 'Share',
  })
  if (result?.method === 'clipboard') {
    showToast(result.copied === 'link' ? 'Link copied' : 'Copied', 'success', null, null, result.copied === 'link' ? 'link' : 'copy')
  } else if (result?.method === 'failed') {
    showToast("Couldn't share that", 'error', null, null, null, { sub: 'Try again' })
  }
}

export async function copyQaLink(id, title) {
  const url = qaQuestionUrl({ id, title })
  if (!url) return
  try {
    await navigator.clipboard.writeText(url)
    showToast('Link copied', 'success', null, null, 'link')
  } catch {
    showToast("Couldn't copy the link", 'error', null, null, null, { sub: 'Try again' })
  }
}
