import { useMemo, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, BookOpen, Check, ChevronRight, Eye, GraduationCap, History, KeyRound, Loader2, LockOpen, LogOut, MessageSquare, Plus, RotateCcw, Search, ShieldCheck, Stethoscope, Trash2, TriangleAlert, Users, Wrench, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { ImportPeople } from '@/components/ImportPeople'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Avatar, Banner, Chip, ConfirmDialog, CopyField } from '@/components/bits'
import { KindChip, NewFeedbackForm, ThreadRow, ThreadView } from '@/components/Feedback'
import { PinInput } from '@/components/SignInForm'
import { api, type AdminAccount, type AdminOverview, type Planner, type AdminProfile, type AdminSubject, type FeedbackSummary, type FeedbackThread, type LogEntry, type Suggestion, type UsageChannel } from '@/lib/api'
import { useDebounced } from '@/lib/hooks'
import { useI18n, type Key } from '@/lib/i18n'
import { useSession } from '@/lib/session'
import { cn } from '@/lib/utils'

function Section({ title, text, action, children }: { title: string; text?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div className="grid gap-1">
          <CardTitle className="text-base">{title}</CardTitle>
          {text && <CardDescription>{text}</CardDescription>}
        </div>
        {action}
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-3">{children}</CardContent>
    </Card>
  )
}

function useFormat() {
  const { locale } = useI18n()
  return useMemo(() => {
    const num = new Intl.NumberFormat(locale)
    const day = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' })
    const dayLong = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short' })
    const when = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    const wd = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
    const longDay = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    return {
      n: (v: number) => num.format(v),
      day: (iso: string) => day.format(new Date(iso)),
      // "YYYY-MM-DD" is a calendar day, not an instant: read it at noon so no timezone moves it.
      dayOnly: (d: string) => dayLong.format(new Date(`${d}T12:00:00`)),
      when: (iso: string) => when.format(new Date(iso)),
      time: (iso: string) => time.format(new Date(iso)),
      longDay: (iso: string) => longDay.format(new Date(iso)),
      // 0 is Monday. 2024-01-01 was a Monday.
      weekday: (i: number) => wd.format(new Date(Date.UTC(2024, 0, 1 + i, 12))),
    }
  }, [locale])
}

// ---- Overview ----

/** A count with the right singular or plural, in the locale's number format. */
function useCount() {
  const { t } = useI18n()
  const f = useFormat()
  return (base: string, n: number) => t(`${base}_${n === 1 ? 'one' : 'other'}` as Key, { n: f.n(n) })
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="grid content-start gap-0.5 rounded-xl border bg-card p-3.5">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="text-2xl font-semibold tabular-nums">{value}</span>
      {sub && <span className="text-xs text-muted-foreground">{sub}</span>}
    </div>
  )
}

const CHANNELS: UsageChannel[] = ['session', 'api_key', 'oauth', 'calendar', 'admin']

function days(since: string, today: string): string[] {
  const out: string[] = []
  for (let d = new Date(`${since}T12:00:00Z`); d.toISOString().slice(0, 10) <= today; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10))
  return out
}

/** One series (lessons per day) as bars. Hovering or focusing a day shows its numbers in the readout above. */
function UsageChart({ data }: { data: AdminOverview }) {
  const { t } = useI18n()
  const f = useFormat()
  const count = useCount()
  const series = useMemo(() => {
    const by = new Map<string, { lessons: number; requests: number }>()
    for (const u of data.usage) {
      const v = by.get(u.day) ?? { lessons: 0, requests: 0 }
      v.lessons += u.lessons
      v.requests += u.requests
      by.set(u.day, v)
    }
    return days(data.since, data.today).map((day) => ({ day, ...(by.get(day) ?? { lessons: 0, requests: 0 }) }))
  }, [data])
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(1, ...series.map((s) => s.lessons))
  const shown = series[hover ?? series.length - 1]
  return (
    <Section title={t('usageTitle')} text={t('usageText')}>
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm" aria-live="polite">
        <span className="font-medium first-letter:uppercase">{f.dayOnly(shown.day)}</span>
        <span className="text-muted-foreground">
          {count('cntLessons', shown.lessons)} · {count('cntRequests', shown.requests)}
        </span>
      </p>
      <div className="relative" onMouseLeave={() => setHover(null)}>
        <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-border" />
        <span className="pointer-events-none absolute top-0 right-0 -translate-y-full pb-0.5 text-[11px] text-muted-foreground tabular-nums">{f.n(max)}</span>
        <div className="flex h-36 items-end gap-0.5 border-b border-border" aria-hidden="true">
          {series.map((s, i) => (
            <div key={s.day} className="flex h-full min-w-0 flex-1 items-end" onMouseEnter={() => setHover(i)}>
              <div
                className={cn('w-full rounded-t-[4px] bg-honeydew transition-opacity', hover !== null && hover !== i && 'opacity-50')}
                style={{ height: s.lessons ? `max(2px, ${(s.lessons / max) * 100}%)` : 0 }}
              />
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
          <span>{f.day(`${series[0].day}T12:00:00`)}</span>
          <span>{f.day(`${series[series.length - 1].day}T12:00:00`)}</span>
        </div>
      </div>
      <table className="sr-only">
        <caption>{t('usageTable')}</caption>
        <thead>
          <tr>
            <th>{t('colDay')}</th>
            <th>{t('colLessons')}</th>
            <th>{t('colRequests')}</th>
          </tr>
        </thead>
        <tbody>
          {series.map((s) => (
            <tr key={s.day}>
              <td>{s.day}</td>
              <td>{s.lessons}</td>
              <td>{s.requests}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  )
}

function Channels({ data }: { data: AdminOverview }) {
  const { t } = useI18n()
  const f = useFormat()
  const count = useCount()
  const totals = CHANNELS.map((c) => {
    const rows = data.usage.filter((u) => u.channel === c)
    return { c, lessons: rows.reduce((a, u) => a + u.lessons, 0), requests: rows.reduce((a, u) => a + u.requests, 0) }
  })
  return (
    <Section title={t('usageByChannel')}>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {totals.map(({ c, lessons, requests }) => (
          <div key={c} className="grid gap-0.5 rounded-xl border p-3">
            <dt className="text-sm text-muted-foreground">{t(`channel_${c}` as Key)}</dt>
            <dd className="text-lg font-semibold tabular-nums">{f.n(lessons)}</dd>
            <dd className="text-xs text-muted-foreground tabular-nums">{count('cntRequests', requests)}</dd>
          </div>
        ))}
      </dl>
    </Section>
  )
}

/** Profiles over time as a growing line, like star-history. Hovering a day shows the running total. */
function SignupsChart({ data }: { data: AdminOverview }) {
  const { t } = useI18n()
  const f = useFormat()
  const series = useMemo(() => {
    const out: { day: string; n: number; gone: number; total: number }[] = []
    for (const s of data.signups) out.push({ day: s.day, n: s.count, gone: s.deleted, total: (out[out.length - 1]?.total ?? 0) + s.count - s.deleted })
    return out
  }, [data.signups])
  const [hover, setHover] = useState<number | null>(null)
  if (series.length === 0) return null
  const max = Math.max(1, series[series.length - 1].total)
  const last = series.length - 1
  const x = (i: number) => (last === 0 ? 100 : (i / last) * 100)
  const y = (v: number) => 38 - (v / max) * 36
  // One day of history is a flat line, not a spike.
  const line = last === 0 ? `0,${y(series[0].total)} 100,${y(series[0].total)}` : series.map((s, i) => `${x(i)},${y(s.total)}`).join(' ')
  const at = hover ?? last
  const shown = series[at]
  return (
    <Section title={t('signupsTitle')} text={t('signupsText')}>
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm" aria-live="polite">
        <span className="font-medium first-letter:uppercase">{f.dayOnly(shown.day)}</span>
        <span className="text-muted-foreground">{t(shown.gone > 0 ? 'signupsTipGone' : 'signupsTip', { total: f.n(shown.total), n: f.n(shown.n), gone: f.n(shown.gone) })}</span>
      </p>
      <div className="relative" onMouseLeave={() => setHover(null)}>
        <span className="pointer-events-none absolute top-0 right-0 -translate-y-full pb-0.5 text-[11px] text-muted-foreground tabular-nums">{f.n(max)}</span>
        <div className="relative h-36 border-b border-l border-border">
          <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" aria-hidden="true">
            <polygon points={`0,40 ${line} 100,40`} className="fill-honeydew/25" />
            <polyline points={line} fill="none" className="stroke-honeydew-ink" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          </svg>
          {hover !== null && <div className="pointer-events-none absolute inset-y-0 border-l border-dashed border-foreground/40" style={{ left: `${x(at)}%` }} />}
          <div className="absolute inset-0 flex" aria-hidden="true">
            {series.map((s, i) => (
              <div key={s.day} className="h-full flex-1" onMouseEnter={() => setHover(i)} />
            ))}
          </div>
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
          <span>{f.day(`${series[0].day}T12:00:00`)}</span>
          <span>{f.day(`${series[last].day}T12:00:00`)}</span>
        </div>
      </div>
      <table className="sr-only">
        <caption>{t('signupsTable')}</caption>
        <thead>
          <tr>
            <th>{t('colDay')}</th>
            <th>{t('colNew')}</th>
            <th>{t('colDeleted')}</th>
            <th>{t('colTotal')}</th>
          </tr>
        </thead>
        <tbody>
          {series.map((s) => (
            <tr key={s.day}>
              <td>{s.day}</td>
              <td>{s.n}</td>
              <td>{s.gone}</td>
              <td>{s.total}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  )
}

/** Distinct profiles that opened Melon, per day. */
function ActiveChart({ data }: { data: AdminOverview }) {
  const { t } = useI18n()
  const f = useFormat()
  const series = data.activity.days
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(1, ...series.map((s) => s.users))
  const shown = series[hover ?? series.length - 1]
  return (
    <Section title={t('activeTitle')} text={t('activeText')}>
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm" aria-live="polite">
        <span className="font-medium first-letter:uppercase">{f.dayOnly(shown.day)}</span>
        <span className="text-muted-foreground">{t('activeTip', { n: f.n(shown.users) })}</span>
      </p>
      <div className="relative" onMouseLeave={() => setHover(null)}>
        <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-border" />
        <span className="pointer-events-none absolute top-0 right-0 -translate-y-full pb-0.5 text-[11px] text-muted-foreground tabular-nums">{f.n(max)}</span>
        <div className="flex h-28 items-end gap-0.5 border-b border-border" aria-hidden="true">
          {series.map((s, i) => (
            <div key={s.day} className="flex h-full min-w-0 flex-1 items-end" onMouseEnter={() => setHover(i)}>
              <div className={cn('w-full rounded-t-[4px] bg-honeydew transition-opacity', hover !== null && hover !== i && 'opacity-50')} style={{ height: s.users ? `max(2px, ${(s.users / max) * 100}%)` : 0 }} />
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
          <span>{f.day(`${series[0].day}T12:00:00`)}</span>
          <span>{f.day(`${series[series.length - 1].day}T12:00:00`)}</span>
        </div>
      </div>
    </Section>
  )
}

/** Weekday by hour: darker means Melon was opened more often. */
function OpenedHeatmap({ data }: { data: AdminOverview }) {
  const { t } = useI18n()
  const f = useFormat()
  const heat = data.activity.heat
  const weekdays = t('weekdaysShort').split(',')
  const [hover, setHover] = useState<[number, number] | null>(null)
  const max = Math.max(1, ...heat.flat())
  const hour = (h: number) => String(h).padStart(2, '0')
  return (
    <Section title={t('heatTitle')} text={t('heatText')}>
      <p className="min-h-5 text-sm text-muted-foreground" aria-live="polite">
        {hover ? t('heatTip', { day: weekdays[hover[0]], hour: hour(hover[1]), n: f.n(heat[hover[0]][hover[1]]) }) : ' '}
      </p>
      <div className="grid gap-0.5" onMouseLeave={() => setHover(null)}>
        {heat.map((row, d) => (
          <div key={d} className="grid grid-cols-[1.5rem_repeat(24,minmax(0,1fr))] items-center gap-0.5">
            <span className="text-[11px] text-muted-foreground">{weekdays[d]}</span>
            {row.map((n, h) => (
              <div
                key={h}
                role="img"
                aria-label={t('heatTip', { day: weekdays[d], hour: hour(h), n })}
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

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0)

/** Homework and detentions added per day, stacked. Hovering or focusing a day shows its numbers above. */
function PlannerChart({ planner }: { planner: Planner }) {
  const { t } = useI18n()
  const f = useFormat()
  const series = planner.days
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(1, ...series.map((s) => s.homework + s.detentions))
  const shown = series[hover ?? series.length - 1]
  return (
    <div className="grid gap-2">
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm" aria-live="polite">
        <span className="font-medium first-letter:uppercase">{f.dayOnly(shown.day)}</span>
        <span className="text-muted-foreground">{t('plannerTip', { homework: f.n(shown.homework), detentions: f.n(shown.detentions) })}</span>
      </p>
      <div className="relative" onMouseLeave={() => setHover(null)}>
        <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-border" />
        <span className="pointer-events-none absolute top-0 right-0 -translate-y-full pb-0.5 text-[11px] text-muted-foreground tabular-nums">{f.n(max)}</span>
        <div className="flex h-28 items-end gap-0.5 border-b border-border" aria-hidden="true">
          {series.map((s, i) => (
            <div key={s.day} className={cn('flex h-full min-w-0 flex-1 flex-col justify-end transition-opacity', hover !== null && hover !== i && 'opacity-50')} onMouseEnter={() => setHover(i)}>
              <div className="w-full rounded-t-[4px] bg-cantaloupe" style={{ height: s.detentions ? `max(2px, ${(s.detentions / max) * 100}%)` : 0 }} />
              <div className={cn('w-full bg-honeydew', !s.detentions && 'rounded-t-[4px]')} style={{ height: s.homework ? `max(2px, ${(s.homework / max) * 100}%)` : 0 }} />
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
          {t('plannerHomework')}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-cantaloupe" />
          {t('plannerDetentions')}
        </span>
      </div>
      <table className="sr-only">
        <caption>{t('plannerTable')}</caption>
        <thead>
          <tr>
            <th>{t('colDay')}</th>
            <th>{t('plannerHomework')}</th>
            <th>{t('plannerDetentions')}</th>
          </tr>
        </thead>
        <tbody>
          {series.map((s) => (
            <tr key={s.day}>
              <td>{s.day}</td>
              <td>{s.homework}</td>
              <td>{s.detentions}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** What people do with homework and detentions: totals, a chart, weekdays and subjects. */
function PlannerSection({ planner }: { planner: Planner }) {
  const { t } = useI18n()
  const f = useFormat()
  const count = useCount()
  const p = planner.stats
  const weekdays = [0, 1, 2, 3, 4, 5, 6].map((i) => f.weekday(i))
  const wdMax = Math.max(1, ...p.detentionsByWeekday)
  // Weekends only show when someone actually has detention then.
  const shownDays = p.detentionsByWeekday.map((n, i) => ({ n, i })).filter(({ n, i }) => i < 5 || n > 0)
  return (
    <Section title={t('plannerTitle')}>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label={t('plannerHomework')} value={f.n(p.homework)} sub={t('plannerHomeworkSub', { done: pct(p.homeworkDone, p.homework), overdue: f.n(p.homeworkOverdue) })} />
        <Stat label={t('plannerDetentions')} value={f.n(p.detentions)} sub={`${t('plannerUpcoming', { n: f.n(p.detentionsUpcoming) })} · ${count('cntHours', Math.round(p.detentionMinutes / 6) / 10)}`} />
        <Stat label={t('plannerNew')} value={f.n(p.homeworkNew7d + p.detentionsNew7d)} sub={t('plannerNewSub', { homework: f.n(p.homeworkNew7d), detentions: f.n(p.detentionsNew7d) })} />
        <Stat label={t('plannerPeople')} value={f.n(p.homeworkAccounts)} sub={`${t('plannerWithDetention', { n: f.n(p.detentionAccounts) })} · ${count('cntPlans', p.weekPlans)}`} />
      </div>
      <PlannerChart planner={planner} />
      <div className="grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="grid content-start gap-2">
          <h3 className="text-sm font-medium">{t('plannerWeekdays')}</h3>
          {p.detentions === 0 ? (
            <p className="text-sm text-muted-foreground">{t('plannerNoDetentions')}</p>
          ) : (
            <dl className="grid gap-1.5">
              {shownDays.map(({ n, i }) => (
                <div key={i} className="grid grid-cols-[2.5rem_minmax(0,1fr)_2rem] items-center gap-2 text-sm">
                  <dt className="text-muted-foreground first-letter:uppercase">{weekdays[i]}</dt>
                  <div className="h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                    <div className="h-full rounded-full bg-cantaloupe" style={{ width: `${(n / wdMax) * 100}%` }} />
                  </div>
                  <dd className="text-right tabular-nums">{f.n(n)}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        <div className="grid content-start gap-2">
          <h3 className="text-sm font-medium">{t('plannerSubjects')}</h3>
          {planner.subjects.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('plannerNoSubjects')}</p>
          ) : (
            <div className="-mx-1 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    <th className="px-1 py-1.5 font-medium">{t('plannerSubject')}</th>
                    <th className="px-1 py-1.5 text-right font-medium">{t('plannerHomework')}</th>
                    <th className="px-1 py-1.5 text-right font-medium">{t('plannerDone')}</th>
                    <th className="px-1 py-1.5 text-right font-medium">{t('plannerDetentions')}</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {planner.subjects.map((s) => (
                    <tr key={s.code || '-'} className="border-t">
                      <td className="max-w-40 truncate px-1 py-2 font-medium" title={s.code ? s.code.toUpperCase() : undefined}>
                        {s.code ? s.name : <span className="text-muted-foreground">{t('plannerNoSubject')}</span>}
                      </td>
                      <td className="px-1 py-2 text-right">{f.n(s.homework)}</td>
                      <td className="px-1 py-2 text-right">{s.homework ? `${pct(s.homeworkDone, s.homework)}%` : '–'}</td>
                      <td className="px-1 py-2 text-right">{f.n(s.detentions)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-muted-foreground">{t('plannerSubjectsNote')}</p>
        </div>
      </div>
    </Section>
  )
}

function OverviewTab() {
  const { t, lang } = useI18n()
  const f = useFormat()
  const count = useCount()
  const q = useQuery({ queryKey: ['admin', 'overview', lang], queryFn: () => api.admin.overview(lang), refetchInterval: 60_000 })
  if (!q.data) return <div className="grid grid-cols-2 gap-2 md:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
  const { stats: s, totals, schools } = q.data
  return (
    <>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label={t('statProfiles')} value={f.n(s.profiles)} sub={t('statProfilesSub', { n: f.n(s.profilesNew7d) })} />
        <Stat label={t('statActive')} value={f.n(s.active7d)} sub={t('statActiveSub', { day: f.n(s.active1d), month: f.n(s.active30d) })} />
        <Stat label={t('statLessons')} value={f.n(totals.lessons)} sub={count('statLessonsSub', totals.requests)} />
        <Stat label={t('statAccounts')} value={f.n(s.accounts)} sub={[count('cntStudents', s.students), count('cntStaff', s.staff), count('cntParents', s.parents)].join(' · ')} />
        <Stat label={t('statTeachers')} value={f.n(s.staffProfiles)} sub={count('cntAccounts', s.staff)} />
        <Stat label={t('statParents')} value={f.n(s.parentProfiles)} sub={count('cntAccounts', s.parents)} />
        <Stat label={t('statPins')} value={f.n(s.withPin)} sub={t('statPinsSub', { n: f.n(s.lockedPins) })} />
        <Stat label={t('statConnections')} value={f.n(s.apiKeys + s.oauthApps + s.calendars)} sub={[count('cntKeys', s.apiKeys), count('cntApps', s.oauthApps), count('cntCalendars', s.calendars)].join(' · ')} />
      </div>
      <SignupsChart data={q.data} />
      <ActiveChart data={q.data} />
      <OpenedHeatmap data={q.data} />
      <UsageChart data={q.data} />
      <Channels data={q.data} />
      <PlannerSection planner={q.data.planner} />
      <Section title={`${t('schoolsTitle')} (${f.n(s.schools)})`}>
        {schools.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('noSchools')}</p>
        ) : (
          <div className="-mx-1 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="px-1 py-1.5 font-medium">{t('school')}</th>
                  <th className="px-1 py-1.5 text-right font-medium">{t('colProfiles')}</th>
                  <th className="px-1 py-1.5 text-right font-medium">{t('colAccounts')}</th>
                  <th className="px-1 py-1.5 text-right font-medium max-sm:hidden">{t('colStudents')}</th>
                  <th className="px-1 py-1.5 text-right font-medium max-sm:hidden">{t('colStaff')}</th>
                  <th className="px-1 py-1.5 text-right font-medium max-md:hidden">{t('plannerHomework')}</th>
                  <th className="px-1 py-1.5 text-right font-medium max-md:hidden">{t('plannerDetentions')}</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {schools.map((sc) => (
                  <tr key={sc.school} className="border-t">
                    <td className="px-1 py-2 font-medium">{sc.school}</td>
                    <td className="px-1 py-2 text-right">{f.n(sc.profiles)}</td>
                    <td className="px-1 py-2 text-right">{f.n(sc.accounts)}</td>
                    <td className="px-1 py-2 text-right max-sm:hidden">{f.n(sc.students)}</td>
                    <td className="px-1 py-2 text-right max-sm:hidden">{f.n(sc.staff)}</td>
                    <td className="px-1 py-2 text-right max-md:hidden">{f.n(sc.homework)}</td>
                    <td className="px-1 py-2 text-right max-md:hidden">{f.n(sc.detentions)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  )
}

// ---- Users ----

/** Who the profile is: a parent by their own name, not their children's. */
function personName(a: AdminProfile['accounts'][number]) {
  return a.parentCode ? a.parentName || a.parentCode : a.name
}

/** Who sent it, and which child's schedule was open when that was someone else. */
function feedbackTitle(f: FeedbackSummary) {
  const who = f.profileName || f.profileId || '?'
  return f.accountName && f.accountName !== f.profileName ? `${who} · ${f.accountName}` : who
}

function profileName(p: AdminProfile, fallback: string) {
  return p.accounts[0] ? personName(p.accounts[0]) : fallback
}

function UsersTab() {
  const { t } = useI18n()
  const f = useFormat()
  const [query, setQuery] = useState('')
  const q = useDebounced(query, 250)
  const [pin, setPin] = useState<'yes' | 'no' | undefined>(undefined)
  const list = useQuery({ queryKey: ['admin', 'profiles', q, pin], queryFn: () => api.admin.profiles(q, pin), placeholderData: (prev) => prev })
  const [open, setOpen] = useState<string | null>(null)
  return (
    <>
      <label className="flex h-11 items-center gap-2 rounded-xl border border-input bg-card px-3 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('usersSearch')} aria-label={t('usersSearch')} className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground" />
      </label>
      <div role="group" aria-label={t('pinFilter')} className="flex flex-wrap gap-1.5">
        {([undefined, 'yes', 'no'] as const).map((v) => (
          <Button key={v ?? 'all'} variant={pin === v ? 'default' : 'outline'} className="h-9 rounded-full px-3.5" aria-pressed={pin === v} onClick={() => setPin(v)}>
            {t(v === 'yes' ? 'pinFilterYes' : v === 'no' ? 'pinFilterNo' : 'pinFilterAll')}
          </Button>
        ))}
      </div>
      {list.data?.length === 0 && <p className="px-1 text-sm text-muted-foreground">{t('noUsers')}</p>}
      <ul className={cn('grid gap-2', list.isPlaceholderData && 'opacity-60')}>
        {list.data?.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => setOpen(p.id)}
              className="grid w-full grid-cols-[auto_minmax(0,1fr)] items-center gap-3 rounded-xl border bg-card p-3 text-left transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <Avatar name={profileName(p, '?')} className="size-10 text-sm" />
              <span className="grid min-w-0 gap-0.5">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium">{[...new Set(p.accounts.map(personName))].join(', ') || t('noAccounts')}</span>
                  {p.admin && (
                    <Chip tone="honeydew">
                      <ShieldCheck />
                      {t('adminBadge')}
                    </Chip>
                  )}
                  {p.self && <Chip tone="cantaloupe">{t('youBadge')}</Chip>}
                  {p.accounts.some((a) => a.parentCode) && (
                    <Chip tone="honeydew">
                      <Users />
                      {t('parent')}
                    </Chip>
                  )}
                  {p.pin && (
                    <Chip tone="honeydew">
                      <KeyRound />
                      {t('pinBadge')}
                    </Chip>
                  )}
                </span>
                <span className="truncate text-sm text-muted-foreground">
                  {[...new Set(p.accounts.map((a) => a.school))].join(', ') || p.id}
                  {p.login ? ` · ${p.login.userId}` : ` · ${t('noPinShort')}`}
                  {' · '}
                  {p.lastSeenAt ? t('lastSeen', { date: f.day(p.lastSeenAt) }) : t('neverSeen')}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <ProfileDialog id={open} onClose={() => setOpen(null)} />
    </>
  )
}

function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border p-3', className)}>{children}</div>
}

function ProfileDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t, error, plural } = useI18n()
  const f = useFormat()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { swap } = useSession()
  const detail = useQuery({ queryKey: ['admin', 'profile', id], queryFn: () => api.admin.profile(id!), enabled: id !== null })
  const [confirm, setConfirm] = useState<'signout' | 'delete' | 'pin-remove' | null>(null)
  const [pinOpen, setPinOpen] = useState(false)

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['admin', 'profile', id] })
    qc.invalidateQueries({ queryKey: ['admin', 'profiles'] })
    qc.invalidateQueries({ queryKey: ['admin', 'overview'] })
    qc.invalidateQueries({ queryKey: ['admin', 'log'] })
  }
  const onError = (e: unknown) => toast.error(error(e))
  const after = (done?: string) => () => {
    setConfirm(null)
    refresh()
    if (done) toast.success(done)
  }
  const unlock = useMutation({ mutationFn: () => api.admin.unlock(id!), onSuccess: after(t('pinUnlocked')), onError })
  const clearPin = useMutation({ mutationFn: () => api.admin.clearPin(id!), onSuccess: after(), onError })
  const signOut = useMutation({ mutationFn: () => api.admin.signOut(id!), onSuccess: after(t('signedOutAll')), onError })
  const revoke = useMutation({ mutationFn: (keyId: string) => api.admin.deleteKey(keyId), onSuccess: after(), onError })
  const remove = useMutation({
    mutationFn: () => api.admin.deleteProfile(id!),
    onSuccess: () => {
      setConfirm(null)
      onClose()
      refresh()
    },
    onError,
  })
  const impersonate = useMutation({
    mutationFn: () => api.admin.impersonate(id!),
    onSuccess: async (session) => {
      await swap(session)
      navigate('/')
    },
    onError,
  })

  const d = detail.data
  const p = d?.profile
  const name = p ? profileName(p, p.id) : ''
  const accountName = (ids: string[]) => ids.map((x) => p?.accounts.find((a) => a.id === x)?.name).filter(Boolean).join(', ') || '–'

  return (
    <Dialog open={id !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        {!d || !p ? (
          <div className="grid gap-3 py-2">
            <DialogTitle className="sr-only">{t('tabUsers')}</DialogTitle>
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
        ) : (
          <div className="grid min-w-0 gap-4">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <span className="truncate">{name}</span>
                {p.admin && (
                  <Chip tone="honeydew">
                    <ShieldCheck />
                    {t('adminBadge')}
                  </Chip>
                )}
                {p.self && <Chip tone="cantaloupe">{t('youBadge')}</Chip>}
              </DialogTitle>
              <DialogDescription>
                <span className="font-mono text-xs">{p.id}</span>
                <br />
                {t('profileSince', { date: f.day(p.createdAt) })} · {p.lastSeenAt ? t('lastSeen', { date: f.day(p.lastSeenAt) }) : t('neverSeen')} · {plural('devices', d.sessions)}
              </DialogDescription>
            </DialogHeader>

            <section className="grid gap-2">
              <h3 className="text-sm font-medium">{t('accounts')}</h3>
              {p.accounts.length === 0 && <p className="text-sm text-muted-foreground">{t('noAccounts')}</p>}
              {p.accounts.map((a) => (
                <AccountRow key={a.id} account={a} />
              ))}
              <p className="text-xs text-muted-foreground">{t('namesCount', { subjects: d.names.subjects, teachers: d.names.teachers })}</p>
            </section>

            <section className="grid gap-2">
              <h3 className="text-sm font-medium">{t('loginTitle')}</h3>
              <Row>
                <KeyRound className="size-5 shrink-0 text-muted-foreground" />
                <span className="grid min-w-0 flex-1 gap-0.5 text-sm">
                  {p.login ? <span className="font-medium">{t('pinFor', { number: p.login.userId })}</span> : <span className="text-muted-foreground">{t('pinNone')}</span>}
                  {d.pinLock?.lockedUntil && <span className="text-watermelon-ink">{t('pinLockedUntil', { time: f.when(d.pinLock.lockedUntil) })}</span>}
                  {!!d.pinLock?.fails && !d.pinLock.lockedUntil && <span className="text-muted-foreground">{t('pinFails', { n: d.pinLock.fails })}</span>}
                </span>
              </Row>
              <div className="flex flex-wrap gap-2">
                {p.accounts.length > 0 && (
                  <Button variant="outline" className="h-10" onClick={() => setPinOpen(true)}>
                    <KeyRound />
                    {p.login ? t('pinChange') : t('pinSet')}
                  </Button>
                )}
                {!!d.pinLock?.fails && (
                  <Button variant="outline" className="h-10" disabled={unlock.isPending} onClick={() => unlock.mutate()}>
                    <LockOpen />
                    {t('pinUnlock')}
                  </Button>
                )}
                {p.login && (
                  <Button variant="ghost" className="h-10 text-muted-foreground" onClick={() => setConfirm('pin-remove')}>
                    {t('loginRemove')}
                  </Button>
                )}
              </div>
            </section>

            <section className="grid gap-2">
              <h3 className="text-sm font-medium">{t('keysTitle')}</h3>
              {d.keys.length === 0 && <p className="text-sm text-muted-foreground">{t('keysNone')}</p>}
              {d.keys.map((k) => (
                <Row key={k.id}>
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-medium">{k.name}</span>
                      {k.admin && <AdminToolsChip />}
                    </span>
                    <span className="truncate font-mono text-xs text-muted-foreground">{k.hint}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {accountName(k.accountIds)} · {k.lastUsedAt ? t('lastUsed', { date: f.day(k.lastUsedAt) }) : t('neverUsed')}
                    </span>
                  </span>
                  <Button variant="destructive" className="h-9 shrink-0" disabled={revoke.isPending} onClick={() => revoke.mutate(k.id)}>
                    {t('revoke')}
                  </Button>
                </Row>
              ))}
            </section>

            {d.grants.length > 0 && (
              <section className="grid gap-2">
                <h3 className="text-sm font-medium">{t('appsTitle')}</h3>
                {d.grants.map((g) => (
                  <Row key={g.id}>
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium">{g.app}</span>
                        {g.admin && <AdminToolsChip />}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">{accountName(g.accountIds)}</span>
                    </span>
                  </Row>
                ))}
              </section>
            )}

            {/* Not DialogFooter: its negative margins eat the bottom padding of a scrolling dialog. */}
            <div className="grid gap-2 border-t pt-4 sm:flex sm:flex-wrap">
              {/* Your own profile is the one you are already in: nothing to view as, and it is deleted from Settings. */}
              {p.self ? (
                <p className="text-sm text-muted-foreground sm:basis-full">{t('ownProfileNote')}</p>
              ) : (
                <Button className="h-11" disabled={impersonate.isPending || p.accounts.length === 0} onClick={() => impersonate.mutate()}>
                  {impersonate.isPending ? <Loader2 className="animate-spin" /> : <Eye />}
                  {t('impersonate')}
                </Button>
              )}
              <Button variant="outline" className="h-11" disabled={d.sessions === 0} onClick={() => setConfirm('signout')}>
                <LogOut />
                {t('signOutAll')}
              </Button>
              {!p.self && (
                <Button variant="destructive" className="h-11" onClick={() => setConfirm('delete')}>
                  <Trash2 />
                  {t('deleteProfile')}
                </Button>
              )}
            </div>

            <AdminPinDialog key={`${p.id}:${pinOpen}`} open={pinOpen} onOpenChange={setPinOpen} profile={p} onSaved={refresh} />
            <ConfirmDialog open={confirm === 'signout'} onOpenChange={(o) => !o && setConfirm(null)} title={t('signOutAll')} text={t('signOutAllText')} confirmLabel={t('signOutAll')} busy={signOut.isPending} onConfirm={() => signOut.mutate()} />
            <ConfirmDialog open={confirm === 'pin-remove'} onOpenChange={(o) => !o && setConfirm(null)} title={t('loginRemoveTitle')} text={t('loginRemoveText')} confirmLabel={t('loginRemove')} busy={clearPin.isPending} onConfirm={() => clearPin.mutate()} />
            <ConfirmDialog open={confirm === 'delete'} onOpenChange={(o) => !o && setConfirm(null)} title={`${t('deleteProfile')}: ${name}`} text={t('deleteProfileText')} confirmLabel={t('deleteProfile')} busy={remove.isPending} onConfirm={() => remove.mutate()} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function AdminToolsChip() {
  const { t } = useI18n()
  return (
    <Chip tone="cantaloupe">
      <Wrench />
      {t('adminToolsChip')}
    </Chip>
  )
}

/** One linked account: what it is, plus a live check with Zermelo and its token. */
function AccountRow({ account: a }: { account: AdminAccount }) {
  const { t, error, plural } = useI18n()
  const f = useFormat()
  const qc = useQueryClient()
  const [token, setToken] = useState<string | null>(null)
  const reveal = useMutation({
    mutationFn: () => api.admin.zermeloToken(a.id),
    onSuccess: (r) => {
      setToken(r.token)
      qc.invalidateQueries({ queryKey: ['admin', 'log'] })
    },
    onError: (e) => toast.error(error(e)),
  })
  const check = useMutation({ mutationFn: () => api.admin.checkAccount(a.id), onError: (e) => toast.error(error(e)) })
  const c = check.data
  return (
    <div className="grid gap-2.5 rounded-xl border p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Avatar name={a.name} />
        <span className="grid min-w-0 flex-1 leading-tight">
          <span className="truncate font-medium">{a.name}</span>
          <span className="truncate text-xs text-muted-foreground">
            {a.school} · {t(a.role)} · <span className="font-mono">{a.userCode}</span>
          </span>
        </span>
        {a.canViewOthers && <Chip tone="honeydew">{t('canViewOthers')}</Chip>}
        {a.calendar && <Chip tone="cantaloupe">{t('calendarOnShort')}</Chip>}
      </div>
      {a.tokenExpires && <p className="text-xs text-muted-foreground">{t('tokenExpires', { date: f.when(a.tokenExpires) })}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" className="h-9" disabled={check.isPending} onClick={() => check.mutate()}>
          {check.isPending ? <Loader2 className="animate-spin" /> : <Stethoscope />}
          {t('checkAccount')}
        </Button>
        {token === null && (
          <Button variant="outline" className="h-9" disabled={reveal.isPending} onClick={() => reveal.mutate()}>
            <Eye />
            {t('tokenReveal')}
          </Button>
        )}
      </div>
      {c && (
        <Banner tone={!c.tokenWorks ? 'watermelon' : c.sameUser ? 'honeydew' : 'cantaloupe'} icon={c.tokenWorks && c.sameUser ? <Check /> : <TriangleAlert />} title={c.tokenWorks ? t('checkOk', { code: c.zermeloUser ?? '' }) : (c.problem ?? '')}>
          {c.tokenWorks && (
            <>
              {c.zermeloName} · {plural('checkSees', Math.max(1, c.usersVisible))}
              {!c.sameUser && <p className="mt-1 font-medium">{t('checkOtherUser', { code: c.zermeloUser ?? '', stored: a.userCode })}</p>}
              {c.canListUsers !== c.storedAsWide && <p className="mt-1">{t('checkWideMismatch')}</p>}
            </>
          )}
        </Banner>
      )}
      {token !== null && (
        <>
          <CopyField value={token} />
          <p className="text-xs text-muted-foreground">{t('tokenNote')}</p>
        </>
      )}
    </div>
  )
}

function AdminPinDialog({ open, onOpenChange, profile, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; profile: AdminProfile; onSaved: () => void }) {
  const { t, error } = useI18n()
  const current = profile.login && profile.accounts.find((a) => a.userCode === profile.login!.userId && a.school === profile.login!.school)
  const [accountId, setAccountId] = useState((current || profile.accounts[0])?.id ?? '')
  const [pin, setPin] = useState('')
  const save = useMutation({
    mutationFn: () => api.admin.setPin(profile.id, accountId, pin),
    onSuccess: (l) => {
      onOpenChange(false)
      onSaved()
      toast.success(t('pinSaved', { number: l.userId }))
    },
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (pin.length === 4 && !save.isPending) save.mutate()
          }}
        >
          <DialogHeader>
            <DialogTitle>{profile.login ? t('pinChange') : t('pinSet')}</DialogTitle>
            <DialogDescription>{t('adminPinText')}</DialogDescription>
          </DialogHeader>
          {profile.accounts.length > 1 && (
            <fieldset className="grid gap-1">
              <legend className="mb-1.5 text-sm font-medium">{t('loginAccount')}</legend>
              {profile.accounts.map((a) => (
                <Label key={a.id} className={cn('flex min-h-11 items-center gap-3 rounded-lg border px-3 font-normal has-focus-visible:ring-3 has-focus-visible:ring-ring/50', a.id === accountId && 'border-honeydew-ink/40 bg-honeydew-tint font-medium text-honeydew-ink')}>
                  <input type="radio" name="admin-pin-account" className="sr-only" checked={a.id === accountId} onChange={() => setAccountId(a.id)} />
                  <span className="truncate">{a.name}</span>
                  <span className={cn('ml-auto shrink-0 font-mono text-sm', a.id !== accountId && 'text-muted-foreground')}>{a.userCode}</span>
                </Label>
              ))}
            </fieldset>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="admin-pin">{t('pin')}</Label>
            <PinInput id="admin-pin" value={pin} onChange={setPin} autoComplete="off" autoFocus aria-invalid={save.isError} />
            {save.isError && <p className="text-sm text-destructive">{error(save.error)}</p>}
          </div>
          <DialogFooter>
            <Button type="submit" className="h-11" disabled={pin.length !== 4 || save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" />}
              {t('save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ---- Names ----

function SuggestionsSection() {
  const { t, plural, error } = useI18n()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['admin', 'suggestions'], queryFn: api.admin.suggestions })
  const subjects = useQuery({ queryKey: ['admin', 'subjects'], queryFn: api.admin.subjects })
  const adopt = useMutation({
    mutationFn: (s: Suggestion & { kind: 'subject' | 'teacher' }) => {
      if (s.kind === 'teacher') return api.admin.setTeacher(s.school!, s.code, s.name)
      // Keep the English name the subject already has; users name things in Dutch.
      const cur = subjects.data?.find((x) => x.code === s.code)
      return api.admin.setSubject(s.code, s.name, cur?.global ? cur.en : '')
    },
    onSuccess: () => {
      toast.success(t('adopted'))
      qc.invalidateQueries({ queryKey: ['admin'] })
    },
    onError: (e) => toast.error(error(e)),
  })
  const all = [...(q.data?.teachers ?? []).map((s) => ({ ...s, kind: 'teacher' as const })), ...(q.data?.subjects ?? []).map((s) => ({ ...s, kind: 'subject' as const }))].sort((a, b) => b.profiles - a.profiles)
  return (
    <Section title={t('suggestionsTitle')} text={t('suggestionsText')}>
      {q.data && all.length === 0 && <p className="text-sm text-muted-foreground">{t('noSuggestions')}</p>}
      <ul className="grid gap-2">
        {all.slice(0, 50).map((s) => (
          <li key={`${s.kind}:${s.school ?? ''}:${s.code}:${s.name}`} className="flex items-center gap-3 rounded-xl border p-3">
            <span className="w-14 shrink-0 truncate rounded-md bg-muted px-2 py-1 text-center font-mono text-xs">{s.code}</span>
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate font-medium">{s.name}</span>
              <span className="truncate text-xs text-muted-foreground">
                {s.kind === 'teacher' ? `${t('teacher')} · ${s.school}` : t('subjectWord')} · {plural('suggestionBy', s.profiles)}
                {s.current && ` · ${t('suggestionNow', { name: s.current })}`}
              </span>
            </span>
            <Button variant="outline" className="h-9 shrink-0" disabled={adopt.isPending} onClick={() => adopt.mutate(s)}>
              <Check />
              <span className="max-sm:sr-only">{t('adopt')}</span>
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  )
}

function SubjectRow({ s }: { s: AdminSubject }) {
  const { t, error } = useI18n()
  const qc = useQueryClient()
  const [nl, setNl] = useState(s.nl)
  const [en, setEn] = useState(s.global ? s.en : '')
  const done = () => qc.invalidateQueries({ queryKey: ['admin'] })
  const save = useMutation({ mutationFn: () => api.admin.setSubject(s.code, nl.trim(), en.trim()), onSuccess: done, onError: (e) => toast.error(error(e)) })
  const reset = useMutation({ mutationFn: () => api.admin.resetSubject(s.code), onSuccess: done, onError: (e) => toast.error(error(e)) })
  const dirty = nl.trim() !== '' && (nl.trim() !== s.nl || en.trim() !== (s.global ? s.en : ''))
  return (
    <li>
      <form
        className="grid grid-cols-[3.5rem_minmax(0,1fr)_auto] items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (dirty) save.mutate()
        }}
      >
        <span className="truncate rounded-md bg-muted px-2 py-1 text-center font-mono text-xs">{s.code}</span>
        <div className="grid min-w-0 grid-cols-1 gap-1.5 sm:grid-cols-2">
          <Input value={nl} onChange={(e) => setNl(e.target.value)} aria-label={`${t('subjectNl')}: ${s.code}`} maxLength={80} className={cn('h-10 text-base', s.global && 'border-honeydew')} />
          <Input value={en} onChange={(e) => setEn(e.target.value)} placeholder={s.builtinEn || t('subjectEn')} aria-label={`${t('subjectEn')}: ${s.code}`} maxLength={80} className={cn('h-10 text-base', s.global && en && 'border-honeydew')} />
        </div>
        {dirty ? (
          <Button type="submit" className="h-10" disabled={save.isPending}>
            {t('save')}
          </Button>
        ) : s.global ? (
          <Button type="button" variant="outline" className="h-10" disabled={reset.isPending} onClick={() => reset.mutate()} aria-label={s.builtinNl ? t('builtin', { name: s.builtinNl }) : t('remove')} title={s.builtinNl ? t('builtin', { name: s.builtinNl }) : undefined}>
            {s.builtinNl ? <RotateCcw /> : <Trash2 />}
          </Button>
        ) : (
          <span className="w-10" />
        )}
      </form>
    </li>
  )
}

function GlobalSubjectsSection() {
  const { t, error } = useI18n()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['admin', 'subjects'], queryFn: api.admin.subjects })
  const [filter, setFilter] = useState('')
  const [code, setCode] = useState('')
  const [nl, setNl] = useState('')
  const add = useMutation({
    mutationFn: () => api.admin.setSubject(code.trim(), nl.trim(), ''),
    onSuccess: () => {
      setCode('')
      setNl('')
      qc.invalidateQueries({ queryKey: ['admin'] })
    },
    onError: (e) => toast.error(error(e)),
  })
  const shown = useMemo(() => {
    const fl = filter.trim().toLowerCase()
    const list = (q.data ?? []).filter((s) => !fl || s.code.includes(fl) || s.nl.toLowerCase().includes(fl) || s.en.toLowerCase().includes(fl))
    return [...list.filter((s) => s.global), ...list.filter((s) => !s.global)]
  }, [q.data, filter])
  return (
    <Section title={t('globalSubjectsTitle')} text={t('globalSubjectsText')}>
      <form
        className="flex items-end gap-2 rounded-xl border border-dashed p-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (code.trim() && nl.trim()) add.mutate()
        }}
      >
        <div className="grid w-24 shrink-0 gap-1.5">
          <Label htmlFor="global-code">{t('subjectCode')}</Label>
          <Input id="global-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="wi" maxLength={32} autoCapitalize="none" className="h-10 font-mono text-base" />
        </div>
        <div className="grid min-w-0 flex-1 gap-1.5">
          <Label htmlFor="global-nl">{t('subjectNl')}</Label>
          <Input id="global-nl" value={nl} onChange={(e) => setNl(e.target.value)} placeholder="Wiskunde" maxLength={80} className="h-10 text-base" />
        </div>
        <Button type="submit" className="h-10 shrink-0" disabled={!code.trim() || !nl.trim() || add.isPending} aria-label={t('subjectAdd')}>
          <Plus />
        </Button>
      </form>
      <label className="flex h-11 items-center gap-2 rounded-xl border border-input px-3 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('subjectsFilter')} aria-label={t('subjectsFilter')} className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground" />
      </label>
      <ul className="grid gap-2">
        {shown.map((s) => (
          <SubjectRow key={`${s.code}:${s.nl}:${s.en}:${s.global}`} s={s} />
        ))}
      </ul>
    </Section>
  )
}

function TeacherRow({ school, code, name }: { school: string; code: string; name: string }) {
  const { t, error } = useI18n()
  const qc = useQueryClient()
  const [value, setValue] = useState(name)
  const done = () => qc.invalidateQueries({ queryKey: ['admin'] })
  const save = useMutation({ mutationFn: () => api.admin.setTeacher(school, code, value.trim()), onSuccess: done, onError: (e) => toast.error(error(e)) })
  const reset = useMutation({ mutationFn: () => api.admin.resetTeacher(school, code), onSuccess: done, onError: (e) => toast.error(error(e)) })
  const dirty = value.trim() !== '' && value.trim() !== name
  return (
    <li>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (dirty) save.mutate()
        }}
      >
        <span className="w-14 shrink-0 truncate rounded-md bg-muted px-2 py-1 text-center font-mono text-xs">{code}</span>
        <Input value={value} onChange={(e) => setValue(e.target.value)} aria-label={`${t('teacherName')}: ${code}`} maxLength={80} className="h-10 min-w-0 flex-1 border-honeydew text-base" />
        {dirty ? (
          <Button type="submit" className="h-10 shrink-0" disabled={save.isPending}>
            {t('save')}
          </Button>
        ) : (
          <Button type="button" variant="outline" className="h-10 shrink-0" disabled={reset.isPending} onClick={() => reset.mutate()}>
            {t('remove')}
          </Button>
        )}
      </form>
    </li>
  )
}

function SchoolTeachersSection() {
  const { t, error } = useI18n()
  const qc = useQueryClient()
  const overview = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api.admin.overview() })
  const schools = overview.data?.schools.map((s) => s.school) ?? []
  const [picked, setPicked] = useState<string | null>(null)
  const school = picked ?? schools[0] ?? ''
  const q = useQuery({ queryKey: ['admin', 'teachers', school], queryFn: () => api.admin.teachers(school), enabled: school !== '' })
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const add = useMutation({
    mutationFn: () => api.admin.setTeacher(school, code.trim(), name.trim()),
    onSuccess: () => {
      setCode('')
      setName('')
      qc.invalidateQueries({ queryKey: ['admin'] })
    },
    onError: (e) => toast.error(error(e)),
  })
  return (
    <Section title={t('schoolTeachersTitle')} text={t('schoolTeachersText')}>
      {schools.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('noSchools')}</p>
      ) : (
        <>
          <div role="radiogroup" aria-label={t('school')} className="flex flex-wrap gap-1.5">
            {schools.map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={s === school}
                onClick={() => setPicked(s)}
                className={cn('h-9 rounded-full border px-3.5 text-sm font-medium transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', s === school ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted')}
              >
                {s}
              </button>
            ))}
          </div>
          <ImportPeople send={(text) => api.admin.importPeople(school, text)} />
          <form
            className="flex items-end gap-2 rounded-xl border border-dashed p-3"
            onSubmit={(e) => {
              e.preventDefault()
              if (code.trim() && name.trim()) add.mutate()
            }}
          >
            <div className="grid w-24 shrink-0 gap-1.5">
              <Label htmlFor="school-teacher-code">{t('subjectCode')}</Label>
              <Input id="school-teacher-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="dkr" maxLength={32} autoCapitalize="none" className="h-10 font-mono text-base" />
            </div>
            <div className="grid min-w-0 flex-1 gap-1.5">
              <Label htmlFor="school-teacher-name">{t('keyName')}</Label>
              <Input id="school-teacher-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('teacherNamePlaceholder')} maxLength={80} className="h-10 text-base" />
            </div>
            <Button type="submit" className="h-10 shrink-0" disabled={!code.trim() || !name.trim() || add.isPending} aria-label={t('save')}>
              <Plus />
            </Button>
          </form>
          {q.data?.length === 0 && <p className="text-sm text-muted-foreground">{t('noSchoolTeachers')}</p>}
          <ul className="grid gap-2">
            {q.data?.map((x) => (
              <TeacherRow key={`${school}:${x.code}:${x.name}`} school={school} code={x.code} name={x.name} />
            ))}
          </ul>
        </>
      )}
    </Section>
  )
}

// ---- Log ----

const LOG_ICONS: Record<string, LucideIcon> = {
  impersonate: Eye,
  reveal_token: KeyRound,
  check_account: Stethoscope,
  read_schedule: Stethoscope,
  set_pin: KeyRound,
  remove_pin: KeyRound,
  unlock_pin: LockOpen,
  sign_out: LogOut,
  delete_profile: Trash2,
  revoke_key: KeyRound,
  feedback_reply: MessageSquare,
  feedback_closed: Check,
  feedback_open: RotateCcw,
  set_subject: BookOpen,
  reset_subject: BookOpen,
  set_teacher: GraduationCap,
  reset_teacher: GraduationCap,
}

type LogFilter = 'all' | 'people' | 'feedback' | 'names'
const logFilter = (e: LogEntry): LogFilter => (e.targetKind === 'profile' ? 'people' : e.targetKind === 'feedback' ? 'feedback' : 'names')

/** "Name (school:code)" as the server writes details: just the name. */
const nameFromDetail = (d: string) => d.split(/ \(|, /)[0]

/** Who or what an entry is about, readable. */
function logName(e: LogEntry, t: (k: Key) => string) {
  switch (e.targetKind) {
    case 'subject':
      return e.target.toUpperCase()
    case 'teacher':
      return e.target.split(':').pop()!.toUpperCase()
    default:
      return e.targetName || (e.targetKind === 'profile' && e.detail ? nameFromDetail(e.detail) : '') || t('logSomeone')
  }
}

/** The line under an entry: the time, and what it changed when that helps. */
function logMeta(e: LogEntry, time: string, t: (k: Key) => string) {
  const parts = [time]
  if ((e.action === 'set_subject' || e.action === 'set_teacher') && e.detail) parts.push(`→ ${e.detail}`)
  if (e.detail.endsWith('via MCP')) parts.push(t('logViaMcp'))
  if (e.targetGone) parts.push(t('logGone'))
  return parts.join(' · ')
}

/**
 * What admins did, by day. Each entry reads as a sentence about a person or
 * a name, and opens what it is about: the profile, the feedback thread or
 * the names tab.
 */
function LogView({ onFeedback, onNames }: { onFeedback: (id: string) => void; onNames: () => void }) {
  const { t } = useI18n()
  const f = useFormat()
  const q = useQuery({ queryKey: ['admin', 'log'], queryFn: api.admin.log })
  const [filter, setFilter] = useState<LogFilter>('all')
  const [profile, setProfile] = useState<string | null>(null)
  const [now] = useState(() => Date.now())
  const entries = useMemo(() => (q.data ?? []).filter((e) => filter === 'all' || logFilter(e) === filter), [q.data, filter])
  // With one admin, naming them on every line is noise.
  const manyAdmins = new Set(q.data?.map((e) => e.admin)).size > 1
  const groups = useMemo(() => {
    const dayKey = (iso: string) => new Date(iso).toLocaleDateString('sv')
    const today = dayKey(new Date(now).toISOString())
    const yesterday = dayKey(new Date(now - 864e5).toISOString())
    const out: { key: string; label: string; items: LogEntry[] }[] = []
    for (const e of entries) {
      const key = dayKey(e.at)
      if (out.at(-1)?.key !== key) out.push({ key, label: key === today ? t('logToday') : key === yesterday ? t('logYesterday') : f.longDay(e.at), items: [] })
      out.at(-1)!.items.push(e)
    }
    return out
  }, [entries, f, t, now])
  const open = (e: LogEntry) => {
    if (e.targetGone) return undefined
    if (e.targetKind === 'profile') return () => setProfile(e.target)
    if (e.targetKind === 'feedback') return () => onFeedback(e.target)
    return onNames
  }
  return (
    <>
      <div className="flex items-center gap-2">
        <History className="size-5 text-muted-foreground" />
        <h2 className="text-lg font-semibold">{t('tabLog')}</h2>
      </div>
      <div role="group" aria-label={t('tabLog')} className="flex flex-wrap gap-1.5">
        {(['all', 'people', 'feedback', 'names'] as const).map((v) => (
          <Button key={v} variant={filter === v ? 'default' : 'outline'} className="h-9 rounded-full px-3.5" aria-pressed={filter === v} onClick={() => setFilter(v)}>
            {t(v === 'all' ? 'logAll' : v === 'people' ? 'logPeople' : v === 'feedback' ? 'logFeedback' : 'logNames')}
          </Button>
        ))}
      </div>
      {!q.data && <Skeleton className="h-40 rounded-xl" />}
      {q.data && entries.length === 0 && <p className="px-1 text-sm text-muted-foreground">{t('logEmpty')}</p>}
      {groups.map((g) => (
        <section key={g.key} className="grid gap-1.5">
          <h3 className="px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase first-letter:uppercase">{g.label}</h3>
          <ul className="grid divide-y overflow-hidden rounded-xl border bg-card">
            {g.items.map((e) => {
              const Icon = LOG_ICONS[e.action] ?? History
              const [before, after = ''] = t(`log_${e.action}` as Key, { name: '\u0000' }).split('\u0000')
              const onClick = open(e)
              const body = (
                <>
                  <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground [&_svg]:size-4">
                    <Icon />
                  </span>
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="min-w-0 text-sm break-words">
                      {manyAdmins && <span className="text-muted-foreground">{e.adminName || e.admin}: </span>}
                      {before}
                      <span className="font-semibold">{logName(e, t)}</span>
                      {after}
                    </span>
                    <span className="truncate text-xs text-muted-foreground tabular-nums">{logMeta(e, f.time(e.at), t)}</span>
                  </span>
                  {onClick && <ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
                </>
              )
              return (
                <li key={e.id}>
                  {onClick ? (
                    <button type="button" onClick={onClick} className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none">
                      {body}
                    </button>
                  ) : (
                    <div className="flex items-center gap-3 px-3 py-2.5">{body}</div>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
      <ProfileDialog id={profile} onClose={() => setProfile(null)} />
    </>
  )
}

// ---- Feedback ----

function FeedbackTab({ open, setOpen }: { open: string | null; setOpen: (id: string | null) => void }) {
  const { t, error } = useI18n()
  const qc = useQueryClient()
  const [status, setStatus] = useState<'open' | 'closed' | undefined>('open')
  const [writing, setWriting] = useState(false)
  const list = useQuery({ queryKey: ['admin', 'feedback', status], queryFn: () => api.admin.feedback(status), refetchInterval: 60_000, placeholderData: (prev) => prev })
  const thread = useQuery({ queryKey: ['admin', 'feedback', 'thread', open], queryFn: () => api.admin.feedbackThread(open!), enabled: open !== null })
  const done = (th: FeedbackThread) => {
    qc.setQueryData(['admin', 'feedback', 'thread', th.thread.id], th)
    qc.invalidateQueries({ queryKey: ['admin', 'feedback'] })
    qc.invalidateQueries({ queryKey: ['admin', 'overview'] })
  }
  const reply = useMutation({ mutationFn: (text: string) => api.admin.feedbackReply(open!, text), onSuccess: done, onError: (e) => toast.error(error(e)) })
  const setThreadStatus = useMutation({ mutationFn: (s: 'open' | 'closed') => api.admin.feedbackStatus(open!, s), onSuccess: done, onError: (e) => toast.error(error(e)) })
  // Reading a thread marks it read; the list and the tab badge follow.
  const th = thread.data
  return (
    <>
      <Button className="h-11" onClick={() => setWriting(true)}>
        {t('feedbackNew')}
      </Button>
      <Dialog open={writing} onOpenChange={setWriting}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('feedbackNew')}</DialogTitle>
            <DialogDescription>{t('feedbackAdminIntro')}</DialogDescription>
          </DialogHeader>
          <NewFeedbackForm
            onCreated={(th) => {
              setWriting(false)
              setStatus('open')
              setOpen(th.thread.id)
            }}
          />
        </DialogContent>
      </Dialog>
      <div role="group" aria-label={t('tabFeedback')} className="flex flex-wrap gap-1.5">
        {(['open', 'closed', undefined] as const).map((v) => (
          <Button key={v ?? 'all'} variant={status === v ? 'default' : 'outline'} className="h-9 rounded-full px-3.5" aria-pressed={status === v} onClick={() => setStatus(v)}>
            {t(v === 'open' ? 'feedbackOpen' : v === 'closed' ? 'feedbackClosed' : 'feedbackAll')}
          </Button>
        ))}
      </div>
      {list.data?.length === 0 && <p className="px-1 text-sm text-muted-foreground">{t('feedbackNone')}</p>}
      <div className={cn('grid gap-2', list.isPlaceholderData && 'opacity-60')}>
        {list.data?.map((f) => (
          <ThreadRow key={f.id} thread={f} title={feedbackTitle(f)} onOpen={() => setOpen(f.id)} />
        ))}
      </div>
      <Dialog
        open={open !== null}
        onOpenChange={(o) => {
          if (!o) {
            setOpen(null)
            qc.invalidateQueries({ queryKey: ['admin', 'feedback'] })
            qc.invalidateQueries({ queryKey: ['admin', 'overview'] })
          }
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          {!th ? (
            <Loader2 className="mx-auto my-6 animate-spin text-muted-foreground" />
          ) : (
            <div className="grid min-w-0 gap-3">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <KindChip kind={th.thread.kind} />
                  <span className="truncate">{t('feedbackFrom', { name: th.thread.profileName || th.thread.profileId || '?' })}</span>
                </DialogTitle>
                <DialogDescription>
                  <span className="font-mono text-xs">{th.thread.profileId}</span>
                  {th.thread.accountName && th.thread.profileName && th.thread.accountName !== th.thread.profileName && <> · {t('feedbackAbout', { name: th.thread.accountName })}</>}
                  {th.thread.page && <> · {t('feedbackPage', { page: th.thread.page })}</>}
                </DialogDescription>
              </DialogHeader>
              <ThreadView thread={th} side="admin" otherName={th.thread.profileName || '?'} onSend={(b) => reply.mutateAsync(b)} sending={reply.isPending} />
              <div className="flex justify-end border-t pt-3">
                <Button variant="outline" className="h-10" disabled={setThreadStatus.isPending} onClick={() => setThreadStatus.mutate(th.thread.status === 'open' ? 'closed' : 'open')}>
                  {th.thread.status === 'open' ? <Check /> : <RotateCcw />}
                  {t(th.thread.status === 'open' ? 'feedbackCloseAction' : 'feedbackReopen')}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

export default function Admin() {
  const { t } = useI18n()
  const { session } = useSession()
  const [params] = useSearchParams()
  const [tab, setTab] = useState(params.get('tab') === 'feedback' ? 'feedback' : 'overview')
  const [thread, setThread] = useState<string | null>(null)
  const overview = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api.admin.overview(), enabled: session.admin })
  const unread = overview.data?.unreadFeedback ?? 0
  if (!session.admin) return null
  return (
    // As wide as settings, so the back button stays put when going between the two.
    <div className="mx-auto min-h-dvh w-full max-w-3xl px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] md:px-6">
      <header className="flex h-14 items-center gap-1">
        <Button variant="ghost" size="icon" className="size-11" aria-label={t('back')} render={<Link to="/settings" />}>
          <ArrowLeft className="size-5" />
        </Button>
        <h1 className="flex-1 text-xl font-semibold">{t('admin')}</h1>
        {/* The log is for looking something up now and then, so it sits here instead of in the tabs. */}
        <Button variant={tab === 'log' ? 'secondary' : 'ghost'} size="icon" className="size-11" aria-label={t('logOpen')} title={t('tabLog')} aria-pressed={tab === 'log'} onClick={() => setTab(tab === 'log' ? 'overview' : 'log')}>
          <History className="size-5" />
        </Button>
      </header>
      <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="gap-4">
        <TabsList className="h-11 w-full">
          <TabsTrigger value="overview">{t('tabOverview')}</TabsTrigger>
          <TabsTrigger value="users">{t('tabUsers')}</TabsTrigger>
          <TabsTrigger value="names">{t('tabNames')}</TabsTrigger>
          <TabsTrigger value="feedback">
            {t('tabFeedback')}
            {unread > 0 && <span className="ml-1 grid h-5 min-w-5 place-items-center rounded-full bg-watermelon px-1 text-xs font-semibold text-white tabular-nums">{unread}</span>}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="grid gap-4">
          <OverviewTab />
        </TabsContent>
        <TabsContent value="users" className="grid gap-3">
          <UsersTab />
        </TabsContent>
        <TabsContent value="names" className="grid gap-4">
          <SuggestionsSection />
          <SchoolTeachersSection />
          <GlobalSubjectsSection />
        </TabsContent>
        <TabsContent value="feedback" className="grid gap-3">
          <FeedbackTab open={thread} setOpen={setThread} />
        </TabsContent>
        <TabsContent value="log" className="grid gap-3">
          <LogView onFeedback={(id) => (setTab('feedback'), setThread(id))} onNames={() => setTab('names')} />
        </TabsContent>
      </Tabs>
    </div>
  )
}
