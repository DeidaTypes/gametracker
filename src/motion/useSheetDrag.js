import { animate, useDragControls, useMotionValue } from 'motion/react'
import { MOTION, SHEET_DISMISS_V, SHEET_DISMISS_Y, sheetDim, sheetSlide } from './xMotion'

/**
 * Shared sheet motion: the sheet rises in MOTION.sheetIn on the move curve and
 * leaves in MOTION.sheetOut on the leave curve; the dim fades with it both
 * ways. Swipe-down dismiss starts only from the handle (`startDrag`) so a
 * scrolling body still scrolls.
 *
 * The slide (`slide`, a transform string, compositor) and the drag (`y`, main
 * thread) are on two nested elements so the slide never waits on the main
 * thread. Contract: `dim` and `slide` go on two SIBLING branches inside a plain
 * (non-animated) root, never parent and child, and `dragProps` goes on the
 * panel INSIDE the slide wrapper:
 *
 *   <div className="…-root">
 *     <motion.div className="…-backdrop" onClick={close} {...dim} />
 *     <motion.div className="…-slide" {...slide}>
 *       <motion.div className="…-sheet" {...dragProps}>…</motion.div>
 *     </motion.div>
 *   </div>
 *
 * The backdrop is the only element whose opacity animates. If the panel sat
 * inside the faded element it would inherit the fade and be see-through while
 * it rises. The panel is fully opaque from its first frame. The root must not
 * animate and the panel needs `position: relative` so it paints over the
 * absolutely positioned backdrop.
 */
/**
 * Letting go past the dismiss point.
 *
 * Motion's drag ends by springing the panel back inside its constraints, i.e.
 * back UP to 0. The close then started the slide wrapper's exit, which eases
 * in from a standstill. So for the first frames after release the panel was
 * pulled up while the wrapper had barely begun to move down: the sheet stopped
 * dead under the finger, ticked upward, then crawled away (measured: 352, 352,
 * 350.5, 359, 369 … px on a finger that had been moving ~10px a frame).
 *
 * Instead the panel keeps going down from where the finger left it, at the
 * finger's speed, and the wrapper's exit adds to that. Starting a new
 * animation on the same motion value replaces the spring-back. A drag that
 * does not dismiss still springs back exactly as before.
 */
function throwOut(y, velocityY) {
  const from = y.get()
  const distance = Math.max(0, (typeof window === 'undefined' ? 900 : window.innerHeight) - from)
  // Gone within the sheet's own exit time (the wrapper unmounts then), on a
  // curve whose first frame moves at the finger's speed and speeds up from
  // there, so there is no jump in speed at the moment of release either.
  const seconds = MOTION.sheetOut / 1000
  const startSlope = distance > 0
    ? Math.min(1, Math.max(0.15, (Math.max(0, velocityY) * seconds) / distance))
    : 1
  animate(y, from + distance, {
    type: 'tween',
    duration: seconds,
    ease: [0.3, 0.3 * startSlope, 0.75, 1],
  })
  // The hook outlives the panel (the sheet component stays mounted while it
  // is closed), so the value must be back at rest before the next open, or
  // the sheet would come back already thrown off-screen. By now the slide
  // wrapper has finished its exit and the panel is gone or fully off-screen.
  window.setTimeout(() => {
    y.stop()
    y.set(0)
  }, MOTION.sheetOut + 60)
}

export function useSheetDrag(reduced, onClose) {
  const dragControls = useDragControls()
  const y = useMotionValue(0)
  const dragProps = reduced
    ? {}
    : {
        drag: 'y',
        dragControls,
        dragListener: false,
        dragConstraints: { top: 0, bottom: 0 },
        dragElastic: { top: 0, bottom: 0.6 },
        style: { y },
        onDragEnd: (_e, info) => {
          if (!onClose) return
          if (info.offset.y > SHEET_DISMISS_Y || info.velocity.y > SHEET_DISMISS_V) {
            throwOut(y, info.velocity.y)
            onClose()
          }
        },
      }
  const startDrag = (e) => {
    if (reduced) return
    dragControls.start(e)
  }
  return { slide: sheetSlide(reduced), dim: sheetDim(reduced), dragProps, startDrag }
}
