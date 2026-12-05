import { useState } from 'react'
import { WORLD, WORLD_VIEWBOX } from '@/content/worldmap'
import { cn } from '@/lib/utils'

/**
 * A world map with the countries that have visits filled in, darker for more.
 * The scale is a square root, so one big country does not wash out the rest.
 * Countries without visits stay grey; hovering or tabbing to one that has some
 * shows its name and number in the line above the map.
 */
export default function WorldMap({
  counts,
  tip,
  hint,
  less,
  more,
}: {
  /** Visits per ISO 3166-1 alpha-2 code. */
  counts: Record<string, number>
  tip: (code: string, n: number) => string
  hint: string
  less: string
  more: string
}) {
  const [hover, setHover] = useState<string | null>(null)
  const max = Math.max(1, ...Object.values(counts))
  const shown = WORLD.filter((c) => (counts[c.code] ?? 0) > 0)
  const fill = (n: number) => `color-mix(in oklab, var(--color-honeydew) ${Math.round(25 + 75 * Math.sqrt(n / max))}%, transparent)`
  return (
    <div className="grid gap-2" onMouseLeave={() => setHover(null)}>
      <p className="min-h-5 text-sm" aria-live="polite">
        {hover ? <span className="font-medium">{tip(hover, counts[hover] ?? 0)}</span> : <span className="text-muted-foreground">{hint}</span>}
      </p>
      <svg viewBox={WORLD_VIEWBOX} role="group" aria-label={hint} className="w-full">
        {WORLD.map((c) => (
          <path key={`${c.code}-${c.d.length}-${c.name}`} d={c.d} className="fill-muted stroke-background" strokeWidth="0.5" strokeLinejoin="round" />
        ))}
        {/* The countries with visits go on top, so a neighbour's border never hides them. */}
        {shown.map((c) => (
          <path
            key={`${c.code}-${c.d.length}-${c.name}`}
            d={c.d}
            role="img"
            aria-label={tip(c.code, counts[c.code])}
            tabIndex={0}
            onMouseEnter={() => setHover(c.code)}
            onFocus={() => setHover(c.code)}
            onBlur={() => setHover(null)}
            style={{ fill: fill(counts[c.code]) }}
            strokeWidth={hover === c.code ? 1.5 : 0.5}
            strokeLinejoin="round"
            className={cn('outline-none', hover === c.code ? 'stroke-foreground' : 'stroke-background')}
          />
        ))}
      </svg>
      <div className="flex items-center justify-end gap-2 text-[11px] text-muted-foreground" aria-hidden="true">
        <span>{less}</span>
        <span className="h-2 w-24 rounded-full" style={{ background: 'linear-gradient(to right, color-mix(in oklab, var(--color-honeydew) 25%, transparent), var(--color-honeydew))' }} />
        <span>{more}</span>
      </div>
    </div>
  )
}
