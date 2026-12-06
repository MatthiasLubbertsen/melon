import { useEffect, useRef } from 'react'
import { flushSync } from 'react-dom'

/** Pixels a finger has to move before it counts as a sideways drag or a scroll. */
const SLOP = 10
/** How far a drag has to go to change the week, or a quicker flick. */
const DISTANCE = 56
const FLICK = { distance: 24, speed: 0.4 } // px, px per ms

type Gesture = { id: number; x: number; y: number; at: number; lock: 'x' | 'y' | null; lastX: number; lastAt: number; speed: number }

/**
 * Swiping a row of weeks sideways with a finger or pen, like a carousel: left goes forward (dir 1),
 * right back (dir -1). The element holds the current week in its normal flow, with the week before
 * and after positioned beside it as `[data-week-pane="-1"]` and `[data-week-pane="1"]`. A drag moves
 * all three; letting go slides the next week fully into place and only then calls `go`, which swaps
 * the content back to the middle, so nothing is ever empty. Only sideways moves are taken: the
 * element has touch-action: pan-y, so the browser keeps scrolling the page up and down. A mouse is
 * left alone.
 *
 * `onTouch` fires when a finger lands, so the weeks beside it can start loading.
 */
export function useWeekSwipe<T extends HTMLElement>(go: (dir: 1 | -1) => void, onTouch?: () => void) {
  const ref = useRef<T>(null)
  const gesture = useRef<Gesture | null>(null)
  const swiped = useRef(false)
  /** Ends a slide that is still running at once, so a quick second swipe is never lost. */
  const settleNow = useRef<(() => void) | null>(null)
  const latest = useRef({ go, onTouch })
  useEffect(() => {
    latest.current = { go, onTouch }
  })

  const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const setOffset = (dx: number) => {
    const el = ref.current
    if (el) el.style.transform = dx ? `translateX(${dx}px)` : ''
  }
  /** How far the track moves to put the week in direction `dir` where this week is. */
  const span = (el: HTMLElement, dir: 1 | -1) => {
    const pane = el.querySelector<HTMLElement>(`[data-week-pane="${dir}"]`)
    return pane ? Math.abs(pane.offsetLeft) : el.offsetWidth
  }
  /** Time to cover what is left of the way, a little faster than the finger was going. */
  const duration = (left: number, speed: number) => Math.round(Math.min(240, Math.max(120, Math.abs(left) / Math.max(1.2, speed * 1.5))))

  const slide = (from: number, to: number, ms: number, done: () => void) => {
    const el = ref.current!
    const a = el.animate([{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }], { duration: ms, easing: 'cubic-bezier(.25,.8,.3,1)', fill: 'forwards' })
    setOffset(0)
    let ended = false
    const end = () => {
      if (ended) return
      ended = true
      if (settleNow.current === end) settleNow.current = null
      done()
      a.cancel()
    }
    settleNow.current = end
    a.finished.then(end, () => {})
  }

  const onPointerDown = (e: React.PointerEvent<T>) => {
    swiped.current = false
    if (e.pointerType === 'mouse' || !e.isPrimary) return
    settleNow.current?.()
    gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, lock: null, lastX: e.clientX, lastAt: e.timeStamp, speed: 0 }
    latest.current.onTouch?.()
  }

  const onPointerMove = (e: React.PointerEvent<T>) => {
    const g = gesture.current
    if (!g || g.id !== e.pointerId || g.lock === 'y') return
    const dx = e.clientX - g.x
    const dy = e.clientY - g.y
    if (!g.lock) {
      if (Math.abs(dy) > SLOP && Math.abs(dy) >= Math.abs(dx)) {
        g.lock = 'y'
        return
      }
      if (Math.abs(dx) <= SLOP || Math.abs(dx) < Math.abs(dy) * 1.2) return
      g.lock = 'x'
      ref.current?.setPointerCapture(e.pointerId)
    }
    const dt = e.timeStamp - g.lastAt
    if (dt > 0) g.speed = 0.7 * (Math.abs(e.clientX - g.lastX) / dt) + 0.3 * g.speed
    g.lastX = e.clientX
    g.lastAt = e.timeStamp
    if (!still()) setOffset(dx)
  }

  const onPointerUp = (e: React.PointerEvent<T>) => {
    const g = gesture.current
    if (!g || g.id !== e.pointerId) return
    gesture.current = null
    if (g.lock !== 'x') return
    // A sideways drag is never also a tap on a day.
    swiped.current = true
    const dx = e.clientX - g.x
    const speed = Math.max(g.speed, Math.abs(dx) / Math.max(1, e.timeStamp - g.at))
    const el = ref.current
    const turn = Math.abs(dx) >= DISTANCE || (Math.abs(dx) >= FLICK.distance && speed >= FLICK.speed)
    if (!turn) {
      if (!el || still() || !dx) return setOffset(0)
      return slide(dx, 0, 160, () => {})
    }
    const dir: 1 | -1 = dx < 0 ? 1 : -1
    if (!el || still()) {
      setOffset(0)
      return latest.current.go(dir)
    }
    const to = -dir * span(el, dir)
    slide(dx, to, duration(to - dx, speed), () => flushSync(() => latest.current.go(dir)))
  }

  const onPointerCancel = (e: React.PointerEvent<T>) => {
    const g = gesture.current
    if (!g || g.id !== e.pointerId) return
    gesture.current = null
    const dx = Number.parseFloat(ref.current?.style.transform.slice(11) ?? '') || 0
    if (g.lock === 'x' && dx && !still()) slide(dx, 0, 160, () => {})
    else setOffset(0)
  }

  const onClickCapture = (e: React.MouseEvent<T>) => {
    if (!swiped.current) return
    swiped.current = false
    e.preventDefault()
    e.stopPropagation()
  }

  return { ref, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onClickCapture }
}
