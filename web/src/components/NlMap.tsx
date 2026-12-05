import { useState } from 'react'
import { NL_MUNICIPALITIES, NL_PROVINCES, NL_VIEWBOX, projectNL } from '@/content/nlmap'

const [FULL_W, FULL_H] = NL_VIEWBOX.split(' ').slice(2).map(Number)
/** Never zoom in closer than this many map units across, so a lone dot still has its surroundings. */
const MIN_W = 190
import { cn } from '@/lib/utils'

export type MapPoint = { id: string; lat: number; lon: number; value: number; label: string }

/**
 * The Netherlands with a dot per place, bigger for more. The area of a dot
 * follows the value, so one big school does not hide the small ones.
 * Hovering or tabbing to a dot names it in the line above the map.
 */
export default function NlMap({ points, hint }: { points: MapPoint[]; hint: string }) {
  const [hover, setHover] = useState<string | null>(null)
  const max = Math.max(1, ...points.map((p) => p.value))
  // Zoom to where the dots are: a few schools in one region fill the map instead of sitting in a corner.
  const xy = points.map((p) => projectNL(p.lon, p.lat))
  const xs = xy.map((c) => c[0])
  const ys = xy.map((c) => c[1])
  const spanW = Math.max(...xs) - Math.min(...xs)
  const spanH = Math.max(...ys) - Math.min(...ys)
  const w = Math.min(FULL_W, Math.max(MIN_W, spanW + 110, ((spanH + 110) * FULL_W) / FULL_H))
  const h = (w * FULL_H) / FULL_W
  const x0 = Math.min(Math.max(0, (Math.min(...xs) + Math.max(...xs)) / 2 - w / 2), FULL_W - w)
  const y0 = Math.min(Math.max(0, (Math.min(...ys) + Math.max(...ys)) / 2 - h / 2), FULL_H - h)
  const zoom = w / FULL_W
  // Dots shrink with the zoom, but not so far that a school with nobody active disappears.
  const dotScale = Math.max(zoom, 0.45)
  const shown = points.find((p) => p.id === hover)
  // Big dots first, so a small one next to it stays reachable.
  const ordered = [...points].sort((a, b) => b.value - a.value)
  return (
    <div className="grid gap-2" onMouseLeave={() => setHover(null)}>
      <p className="min-h-5 text-sm" aria-live="polite">
        {shown ? <span className="font-medium">{shown.label}</span> : <span className="text-muted-foreground">{hint}</span>}
      </p>
      <svg viewBox={`${x0} ${y0} ${w} ${h}`} role="group" aria-label={hint} className="mx-auto max-h-[34rem] w-full max-w-md overflow-hidden rounded-xl">
        {NL_MUNICIPALITIES.map((m) => (
          <path key={m.name} d={m.d} className="fill-muted stroke-background" strokeWidth={0.4 * zoom} strokeLinejoin="round" />
        ))}
        {NL_PROVINCES.map((p) => (
          <path key={p.name} d={p.d} className="fill-none stroke-border" strokeWidth={0.8 * zoom} strokeLinejoin="round" />
        ))}
        {ordered.map((p) => {
          const [x, y] = projectNL(p.lon, p.lat)
          return (
            <circle
              key={p.id}
              cx={x}
              cy={y}
              r={(6 + 12 * Math.sqrt(p.value / max)) * dotScale}
              role="img"
              aria-label={p.label}
              tabIndex={0}
              onMouseEnter={() => setHover(p.id)}
              onFocus={() => setHover(p.id)}
              onBlur={() => setHover(null)}
              className={cn('fill-honeydew/80 outline-none', hover === p.id ? 'stroke-foreground' : 'stroke-background')}
              strokeWidth={(hover === p.id ? 2 : 1.5) * zoom}
            />
          )
        })}
      </svg>
    </div>
  )
}
