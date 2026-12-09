import { supabase } from './supabase'

const BUCKET = 'list-covers'
const MAX_BYTES = 5 * 1024 * 1024 // 5 MB
const MAX_PX = 1200

/**
 * Resize an image file to at most MAX_PX × MAX_PX using the Canvas API.
 * Drawing through a 2D canvas context also strips EXIF metadata, which
 * satisfies the privacy requirement without a third-party library.
 *
 * Always outputs JPEG (quality 0.88) to keep file sizes predictable.
 */
async function resizeImage(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()

    img.onload = () => {
      let { width, height } = img

      if (width > MAX_PX || height > MAX_PX) {
        if (width >= height) {
          height = Math.round((height * MAX_PX) / width)
          width = MAX_PX
        } else {
          width = Math.round((width * MAX_PX) / height)
          height = MAX_PX
        }
      }

      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0, width, height)

      URL.revokeObjectURL(objectUrl)

      canvas.toBlob(
        (blob) => {
          if (!blob) return reject(new Error('Image processing failed.'))
          resolve(new File([blob], 'cover.jpg', { type: 'image/jpeg' }))
        },
        'image/jpeg',
        0.88
      )
    }

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('Could not read image file.'))
    }

    img.src = objectUrl
  })
}

/**
 * Storage object path inside list-covers for a URL that points at this
 * user's folder. Strips any query or hash. Returns null when the URL is
 * not one of ours, so a caller can leave it alone.
 */
function coverObjectPath(url, uid) {
  if (typeof url !== 'string' || !uid) return null
  const marker = `/${BUCKET}/`
  const at = url.indexOf(marker)
  if (at < 0) return null
  let path = url.slice(at + marker.length)
  const cut = path.search(/[?#]/)
  if (cut >= 0) path = path.slice(0, cut)
  try {
    path = decodeURIComponent(path)
  } catch {
    // Keep the raw path when it isn't valid percent-encoding.
  }
  if (!path.startsWith(`${uid}/`) || path.includes('..')) return null
  return path
}

/**
 * Upload a custom cover image for a list.
 *
 * Flow:
 *   1. Validate file size client-side (≤ 5 MB)
 *   2. Resize to max 1200 × 1200 (strips EXIF as a side-effect)
 *   3. Read the current cover_image_url
 *   4. Upload a new object at list-covers/{userId}/{listId}-{timestamp}.jpg
 *   5. PATCH lists.cover_image_url with that exact public URL
 *   6. Remove the previous object when it lived in this user's folder
 *
 * A new object name is required: WKWebView and the storage CDN keep
 * serving the previous bytes at a reused URL.
 *
 * @param {string} listId - UUID of the list
 * @param {File}   file   - Image file selected by the user
 * @returns {string} The public URL stored on the list
 */
export async function uploadListCover(listId, file) {
  if (!file) throw new Error('No file selected.')

  if (file.size > MAX_BYTES) {
    const sizeMB = (file.size / 1024 / 1024).toFixed(1)
    throw new Error(
      `Image is too large (${sizeMB} MB). Maximum size is 5 MB.`
    )
  }

  const {
    data: { user },
    error: userErr,
  } = await supabase.auth.getUser()
  if (userErr || !user) throw new Error('You must be signed in to upload a cover.')

  const { data: existingRow } = await supabase
    .from('lists')
    .select('cover_image_url')
    .eq('id', listId)
    .maybeSingle()
  const previousUrl = existingRow?.cover_image_url || null

  const resized = await resizeImage(file)
  const path = `${user.id}/${listId}-${Date.now()}.jpg`

  const { error: uploadErr } = await supabase.storage
    .from(BUCKET)
    .upload(path, resized, { contentType: 'image/jpeg' })

  if (uploadErr) {
    if (uploadErr.message?.toLowerCase().includes('bucket not found')) {
      throw new Error(
        'Storage bucket not configured. Run the list_cover_image.sql migration in the Supabase dashboard.'
      )
    }
    throw new Error(`Upload failed: ${uploadErr.message}`)
  }

  const { data: urlData } = supabase.storage.from(BUCKET).getPublicUrl(path)
  const publicUrl = urlData?.publicUrl
  if (!publicUrl) throw new Error('Upload failed: no public URL returned.')

  const { error: patchErr } = await supabase
    .from('lists')
    .update({ cover_image_url: publicUrl, updated_at: new Date().toISOString() })
    .eq('id', listId)

  if (patchErr) {
    throw new Error(`Failed to save cover URL: ${patchErr.message}`)
  }

  const previousPath = coverObjectPath(previousUrl, user.id)
  if (previousPath && previousPath !== path) {
    try {
      await supabase.storage.from(BUCKET).remove([previousPath])
    } catch {
      // The new cover is already saved. A leftover object is not a failure.
    }
  }

  return publicUrl
}

/**
 * Remove the custom cover for a list.
 *
 * Deletes the object named by the list's current cover_image_url. Older
 * covers that still live at {userId}/{listId}.jpg fall back to that name.
 * Missing-file errors are swallowed — the file may have been deleted
 * manually — then cover_image_url is cleared.
 *
 * @param {string} listId - UUID of the list
 * @param {string} userId - UUID of the current user (used for the storage path)
 */
export async function removeListCover(listId, userId) {
  let uid = userId
  if (!uid) {
    const {
      data: { user },
      error: userErr,
    } = await supabase.auth.getUser()
    if (userErr || !user) throw new Error('You must be signed in.')
    uid = user.id
  }

  const { data: existingRow } = await supabase
    .from('lists')
    .select('cover_image_url')
    .eq('id', listId)
    .maybeSingle()

  const path =
    coverObjectPath(existingRow?.cover_image_url, uid) || `${uid}/${listId}.jpg`

  try {
    await supabase.storage.from(BUCKET).remove([path])
  } catch {
    // Missing file, or it was already removed. The row clear still proceeds.
  }

  const { error: patchErr } = await supabase
    .from('lists')
    .update({ cover_image_url: null, updated_at: new Date().toISOString() })
    .eq('id', listId)

  if (patchErr) {
    throw new Error(`Failed to remove cover: ${patchErr.message}`)
  }
}
