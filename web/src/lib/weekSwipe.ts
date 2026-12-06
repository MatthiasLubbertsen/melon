import { useEffect, useRef } from 'react'
import { flushSync } from 'react-dom'

/** Pixels a finger has to move before it counts as a sideways drag or a scroll. */
const SLOP = 10
/** How far a drag has to go to change the week, or a quicker flick. */
const DISTANCE = 56
const FLICK = { distance: 24, speed: 0.4 } // px, px per ms

type Gesture = { id: number; x: number; y: number; at: number; lock: 'x' | 'y' | null; dx: number }

/**
 * Swiping a strip sideways with a finger or pen: left goes forward (dir 1), right back (dir -1),
 * like turning a page. The strip follows the finger, slides out and the next week slides in
 * from the other side. Only sideways moves are taken: the strip has touch-action: pan-y, so the
 * browser keeps scrolling the page up and down. A mouse is left alone.
 *
 * `onIntent` fires as soon as a drag turns out to be sideways, so the week it heads for can load.
 */
export function useWeekSwipe<T extends HTMLElement>(go: (dir: 1 | -1) => void, onIntent?: (dir: 1 | -1) => void) {
  const ref = useRef<T>(null)
  const gesture = useRef<Gesture | null>(null)
  const swiped = useRef(false)
  /** Ends a slide that is still running at once, so a quick second swipe is never lost. */
  const settleNow = useRef<(() => void) | null>(null)
  const latest = useRef({ go, onIntent })
  useEffect(() => {
    latest.current = { go, onIntent }
  })

  const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const setOffset = (dx: number) => {
    const el = ref.current
    if (el) el.style.transform = dx ? `translateX(${dx}px)` : ''
  }
  const track = (a: Animation, finish: () => void) => {
    settleNow.current = finish
    const clear = () => {
      if (settleNow.current === finish) settleNow.current = null
    }
    a.finished.then(clear, clear)
  }

  const settle = () => {
    const el = ref.current
    const from = el?.style.transform
    setOffset(0)
    if (!el || !from || still()) return
    const back = el.animate([{ transform: from }, { transform: 'none' }], { duration: 160, easing: 'ease-out' })
    track(back, () => back.cancel())
  }

  const turn = (dir: 1 | -1, dx: number) => {
    const el = ref.current
    setOffset(0)
    if (!el || still()) return latest.current.go(dir)
    const far = el.offsetWidth * 0.35
    const out = el.animate(
      [
        { transform: `translateX(${dx}px)`, opacity: 1 },
        { transform: `translateX(${-dir * far}px)`, opacity: 0 },
      ],
      { duration: 110, easing: 'ease-in', fill: 'forwards' },
    )
    let into: Animation | null = null
    const enter = () => {
      if (into) return
      flushSync(() => latest.current.go(dir))
      out.cancel()
      into = el.animate(
        [
          { transform: `translateX(${dir * far}px)`, opacity: 0 },
          { transform: 'none', opacity: 1 },
        ],
        { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' },
      )
      const now = into
      track(now, () => now.cancel())
    }
    track(out, () => (enter(), into?.cancel()))
    out.finished.then(enter, enter)
  }

  const onPointerDown = (e: React.PointerEvent<T>) => {
    swiped.current = false
    if (e.pointerType === 'mouse' || !e.isPrimary) return
    settleNow.current?.()
    gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, lock: null, dx: 0 }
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
      latest.current.onIntent?.(dx < 0 ? 1 : -1)
    }
    g.dx = dx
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
    const speed = Math.abs(dx) / Math.max(1, e.timeStamp - g.at)
    if (Math.abs(dx) >= DISTANCE || (Math.abs(dx) >= FLICK.distance && speed >= FLICK.speed)) turn(dx < 0 ? 1 : -1, dx)
    else settle()
  }

  const onPointerCancel = (e: React.PointerEvent<T>) => {
    const g = gesture.current
    if (!g || g.id !== e.pointerId) return
    gesture.current = null
    if (g.lock === 'x') settle()
  }

  const onClickCapture = (e: React.MouseEvent<T>) => {
    if (!swiped.current) return
    swiped.current = false
    e.preventDefault()
    e.stopPropagation()
  }

  return { ref, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onClickCapture }
}
