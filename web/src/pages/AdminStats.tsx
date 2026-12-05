import { lazy, Suspense, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Section, Stat } from '@/components/adminBits'
import { useCount, useFormat } from '@/lib/adminFormat'
import { Banner } from '@/components/bits'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { api, type AdminAnalytics, type Labelled } from '@/lib/api'
import { useI18n, type Key } from '@/lib/i18n'
import { cn } from '@/lib/utils'

// The world map is a 70 KB set of outlines: loaded when this tab opens, not with the dashboard.
const WorldMap = lazy(() => import('@/components/WorldMap'))

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0)

/** "1 min 5 sec", or "42 sec" under a minute. */
function useDuration() {
  const { t } = useI18n()
  const f = useFormat()
  return (secs: number) => (secs < 60 ? t('durSec', { n: f.n(secs) }) : t('durMin', { m: f.n(Math.floor(secs / 60)), s: f.n(secs % 60) }))
}

type Row = { key: string; label: string; n: number }

/**
 * Counts as horizontal bars with their share, in the caller's order. Compact
 * puts the bar under the label, for narrow cards where a bar beside it would
 * shrink to nothing.
 */
function BarList({ rows, color = 'bg-honeydew', compact = false }: { rows: Row[]; color?: string; compact?: boolean }) {
  const f = useFormat()
  const total = rows.reduce((a, r) => a + r.n, 0)
  const max = Math.max(1, ...rows.map((r) => r.n))
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">–</p>
  const bar = (n: number) => (
    <div className={cn('overflow-hidden rounded-full bg-muted', compact ? 'h-2' : 'h-2.5')} aria-hidden="true">
      <div className={cn('h-full rounded-full', color)} style={{ width: `${(n / max) * 100}%` }} />
    </div>
  )
  const count = (n: number) => (
    <>
      {f.n(n)} <span className="text-xs text-muted-foreground">{pct(n, total)}%</span>
    </>
  )
  return (
    <dl className={cn('grid', compact ? 'gap-2.5' : 'gap-1.5')}>
      {rows.map((r) =>
        compact ? (
          <div key={r.key || '-'} className="grid gap-1 text-sm">
            <div className="flex items-baseline justify-between gap-2">
              <dt className="min-w-0 truncate" title={r.label}>
                {r.label}
              </dt>
              <dd className="shrink-0 text-right tabular-nums">{count(r.n)}</dd>
            </div>
            {bar(r.n)}
          </div>
        ) : (
          <div key={r.key || '-'} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] items-center gap-2 text-sm">
            <dt className="truncate" title={r.label}>
              {r.label}
            </dt>
            {bar(r.n)}
            <dd className="min-w-14 text-right tabular-nums">{count(r.n)}</dd>
          </div>
        ),
      )}
    </dl>
  )
}

/** Visits in front of page views, per day. Hovering or focusing a day shows its numbers above. */
function VisitsChart({ data }: { data: AdminAnalytics }) {
  const { t } = useI18n()
  const f = useFormat()
  const count = useCount()
  const series = data.series
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(1, ...series.map((s) => s.views))
  const shown = series[hover ?? series.length - 1]
  return (
    <Section title={t('statsDaysTitle')} text={t('statsDaysText')}>
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm" aria-live="polite">
        <span className="font-medium first-letter:uppercase">{f.dayOnly(shown.day)}</span>
        <span className="text-muted-foreground">{t('statsDayTip', { visits: count('cntVisits', shown.visits), views: count('cntViews', shown.views) })}</span>
      </p>
      <div className="relative" onMouseLeave={() => setHover(null)}>
        <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-border" />
        <span className="pointer-events-none absolute top-0 right-0 -translate-y-full pb-0.5 text-[11px] text-muted-foreground tabular-nums">{f.n(max)}</span>
        <div className="flex h-36 items-end gap-0.5 border-b border-border" aria-hidden="true">
          {series.map((s, i) => (
            <div key={s.day} className={cn('relative flex h-full min-w-0 flex-1 items-end transition-opacity', hover !== null && hover !== i && 'opacity-50')} onMouseEnter={() => setHover(i)}>
              <div className="absolute inset-x-0 bottom-0 rounded-t-[4px] bg-honeydew/35" style={{ height: s.views ? `max(2px, ${(s.views / max) * 100}%)` : 0 }} />
              <div className="absolute inset-x-0 bottom-0 rounded-t-[4px] bg-honeydew" style={{ height: s.visits ? `max(2px, ${(s.visits / max) * 100}%)` : 0 }} />
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
          <span>{f.day(`${series[0].day}T12:00:00`)}</span>
          <span>{f.day(`${series[series.length - 1].day}T12:00:00`)}</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-hidden="true">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-honeydew" />
          {t('statsLegendVisits')}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-honeydew/35" />
          {t('statsLegendViews')}
        </span>
      </div>
      <table className="sr-only">
        <caption>{t('statsDaysTable')}</caption>
        <thead>
          <tr>
            <th>{t('colDay')}</th>
            <th>{t('statsLegendVisits')}</th>
            <th>{t('statsLegendViews')}</th>
          </tr>
        </thead>
        <tbody>
          {series.map((s) => (
            <tr key={s.day}>
              <td>{s.day}</td>
              <td>{s.visits}</td>
              <td>{s.views}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  )
}

const HEAT_MODES = ['profiles', 'visits', 'views'] as const
type HeatMode = (typeof HEAT_MODES)[number]
const heatModeKey: Record<HeatMode, Key> = { profiles: 'heatModeProfiles', visits: 'heatModeVisits', views: 'heatModeViews' }
const heatTipKey: Record<HeatMode, Key> = { profiles: 'heatTip', visits: 'heatTipVisits', views: 'heatTipViews' }

/** Weekday by hour: darker means busier. Switch between profiles that opened Melon, visits and page views. */
function Heatmap({ data }: { data: AdminAnalytics }) {
  const { t } = useI18n()
  const f = useFormat()
  const [mode, setMode] = useState<HeatMode>('profiles')
  const heat = data.heat[mode]
  const weekdays = t('weekdaysShort').split(',')
  const [hover, setHover] = useState<[number, number] | null>(null)
  const max = Math.max(1, ...heat.flat())
  const hour = (h: number) => String(h).padStart(2, '0')
  return (
    <Section title={t('heatTitle')} text={t('heatText')}>
      <div role="group" aria-label={t('heatModeLabel')} className="flex flex-wrap gap-1.5">
        {HEAT_MODES.map((m) => (
          <Button key={m} variant={mode === m ? 'default' : 'outline'} className="h-9 rounded-full px-3.5" aria-pressed={mode === m} onClick={() => setMode(m)}>
            {t(heatModeKey[m])}
          </Button>
        ))}
      </div>
      <p className="min-h-5 text-sm text-muted-foreground" aria-live="polite">
        {hover ? t(heatTipKey[mode], { day: weekdays[hover[0]], hour: hour(hover[1]), n: f.n(heat[hover[0]][hover[1]]) }) : ' '}
      </p>
      <div className="grid gap-0.5" onMouseLeave={() => setHover(null)}>
        {heat.map((row, d) => (
          <div key={d} className="grid grid-cols-[1.5rem_repeat(24,minmax(0,1fr))] items-center gap-0.5">
            <span className="text-[11px] text-muted-foreground">{weekdays[d]}</span>
            {row.map((n, h) => (
              <div
                key={h}
                role="img"
                aria-label={t(heatTipKey[mode], { day: weekdays[d], hour: hour(h), n })}
                onMouseEnter={() => setHover([d, h])}
                className="aspect-square rounded-[3px] bg-muted"
                style={n ? { background: `color-mix(in oklab, var(--color-honeydew) ${Math.max(20, (n / max) * 100)}%, transparent)` } : undefined}
              />
            ))}
          </div>
        ))}
        <div className="grid grid-cols-[1.5rem_repeat(24,minmax(0,1fr))] gap-0.5 text-[10px] text-muted-foreground">
          <span />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="text-center">
              {h % 6 === 0 ? h : ''}
            </span>
          ))}
        </div>
      </div>
    </Section>
  )
}

/** Country names in the app's language, from the browser. */
function useRegionNames() {
  const { locale } = useI18n()
  try {
    const names = new Intl.DisplayNames(locale, { type: 'region' })
    return (code: string) => names.of(code) ?? code
  } catch {
    return (code: string) => code
  }
}

function Countries({ data }: { data: AdminAnalytics }) {
  const { t } = useI18n()
  const count = useCount()
  const region = useRegionNames()
  const known = data.countries.filter((c) => c.key && c.key !== '~')
  const unknown = data.countries.find((c) => c.key === '')
  const counts = Object.fromEntries(known.map((c) => [c.key, c.n]))
  const rows: Row[] = [...known.slice(0, 8).map((c) => ({ key: c.key, label: region(c.key), n: c.n }))]
  const rest = known.slice(8).reduce((a, c) => a + c.n, 0) + (data.countries.find((c) => c.key === '~')?.n ?? 0)
  if (rest) rows.push({ key: '~', label: t('statsOther'), n: rest })
  if (unknown) rows.push({ key: '', label: t('statsUnknown'), n: unknown.n })
  return (
    <Section title={t('statsCountriesTitle')} text={t('statsCountriesText')}>
      {known.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('statsNoCountries')}</p>
      ) : (
        <Suspense fallback={<Skeleton className="aspect-[1000/440] w-full rounded-xl" />}>
          <WorldMap counts={counts} tip={(code, n) => t('statsCountryTip', { country: region(code), visits: count('cntVisits', n) })} hint={t('statsMapHint')} less={t('heatLess')} more={t('heatMore')} />
        </Suspense>
      )}
      <BarList rows={rows} />
    </Section>
  )
}

/** Browser, system and referrer names read well as they are; only the folded rest and "unknown" need words. */
function useLabelled() {
  const { t } = useI18n()
  return (rows: Labelled[], label?: (key: string) => string): Row[] => rows.map((r) => ({ key: r.key, n: r.n, label: r.key === '~' ? t('statsOther') : r.key === '' ? t('statsDirect') : label ? label(r.key) : r.key }))
}

function Visitors({ data }: { data: AdminAnalytics }) {
  const { t } = useI18n()
  const rows = useLabelled()
  return (
    <Section title={t('statsDevicesTitle')} text={t('statsDevicesText')}>
      <div className="grid gap-5 md:grid-cols-3">
        <div className="grid content-start gap-2">
          <h3 className="text-sm font-medium">{t('statsDevices')}</h3>
          <BarList compact rows={rows(data.devices, (k) => t(`device_${k}` as Key))} />
        </div>
        <div className="grid content-start gap-2">
          <h3 className="text-sm font-medium">{t('statsBrowsers')}</h3>
          <BarList compact rows={rows(data.browsers)} />
        </div>
        <div className="grid content-start gap-2">
          <h3 className="text-sm font-medium">{t('statsSystems')}</h3>
          <BarList compact rows={rows(data.systems)} />
        </div>
      </div>
    </Section>
  )
}

function Lengths({ data }: { data: AdminAnalytics }) {
  const { t } = useI18n()
  const dur = useDuration()
  const f = useFormat()
  const rows: Row[] = data.lengths.map((n, i) => ({ key: String(i), label: t(`lengthBar${i}` as Key), n }))
  return (
    <Section title={t('statsLengthTitle')} text={t('statsLengthText', { avg: dur(data.totals.avgSecs), median: dur(data.totals.medianSecs) })}>
      <BarList rows={rows} />
      <table className="sr-only">
        <caption>{t('statsLengthTable')}</caption>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{r.label}</td>
              <td>{f.n(r.n)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  )
}

/** A month of one event as tiny bars. Not for reading values off: the total is next to it. */
function Spark({ days }: { days: number[] }) {
  const max = Math.max(1, ...days)
  return (
    <div className="flex h-6 w-24 items-end gap-px max-sm:w-16" aria-hidden="true">
      {days.map((n, i) => (
        <div key={i} className={cn('min-w-0 flex-1 rounded-t-[2px]', n ? 'bg-honeydew' : 'bg-muted')} style={{ height: n ? `max(2px, ${(n / max) * 100}%)` : '1px' }} />
      ))}
    </div>
  )
}

function Events({ data }: { data: AdminAnalytics }) {
  const { t } = useI18n()
  const f = useFormat()
  return (
    <Section title={t('eventsTitle')} text={t('eventsText')}>
      <ul className="grid gap-2">
        {data.events.map((e) => (
          <li key={e.name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-xl border p-3">
            <div className="grid min-w-0 gap-0.5">
              <span className="truncate font-medium">{t(`ev_${e.name}` as Key)}</span>
              {e.details.length > 0 && <span className="truncate text-xs text-muted-foreground">{e.details.map((d) => `${t(`evd_${d.key}` as Key)} ${f.n(d.n)}`).join(' · ')}</span>}
            </div>
            <div className="flex items-center gap-3">
              <Spark days={e.days} />
              <span className="w-10 text-right text-lg font-semibold tabular-nums">{f.n(e.total)}</span>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  )
}

export function StatsTab() {
  const { t, lang, locale } = useI18n()
  const f = useFormat()
  const dur = useDuration()
  const rows = useLabelled()
  const q = useQuery({ queryKey: ['admin', 'analytics', lang], queryFn: () => api.admin.analytics(), refetchInterval: 60_000 })
  if (!q.data) return <div className="grid grid-cols-2 gap-2 md:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
  const d = q.data
  const perVisit = d.totals.visits ? Math.round((d.totals.pages / d.totals.visits) * 10) / 10 : 0
  const since = d.countingSince ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(d.countingSince * 1000)) : ''
  return (
    <>
      {d.totals.views === 0 && <Banner tone="honeydew" title={t('statsEmpty')} />}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label={t('statsVisits')} value={f.n(d.totals.visits)} sub={t('statsLast30')} />
        <Stat label={t('statsViews')} value={f.n(d.totals.views)} sub={t('statsLast30')} />
        <Stat label={t('statsLength')} value={dur(d.totals.avgSecs)} sub={t('statsLengthSub', { time: dur(d.totals.medianSecs) })} />
        <Stat label={t('statsPerVisit')} value={f.n(perVisit)} sub={t('statsLast30')} />
      </div>
      <VisitsChart data={d} />
      <Heatmap data={d} />
      <Countries data={d} />
      <div className="grid gap-4 md:grid-cols-2">
        <Section title={t('statsPagesTitle')} text={t('statsPagesText')}>
          <BarList compact rows={d.pages.map((p) => ({ key: p.key, label: t(`page_${p.key}` as Key), n: p.n }))} />
        </Section>
        <Section title={t('statsFromTitle')} text={t('statsFromText')}>
          <BarList compact rows={rows(d.referrers)} />
        </Section>
      </div>
      <Visitors data={d} />
      <Lengths data={d} />
      <Events data={d} />
      <p className="px-1 text-xs text-muted-foreground">
        {t('statsPrivacy', { days: d.retentionDays })} {since && t('statsSince', { date: since })}
      </p>
    </>
  )
}
