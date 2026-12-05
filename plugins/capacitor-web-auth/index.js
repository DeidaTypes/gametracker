import { registerPlugin } from '@capacitor/core'

/**
 * WebAuth.start({ url, callbackScheme = 'checkpoint' })
 *   -> { url }            the callback URL the sign-in page redirected to
 *   -> { cancelled: true } the person closed the sheet
 * Rejects on any other error. iOS only; on web every call rejects.
 */
export const WebAuth = registerPlugin('WebAuth')
