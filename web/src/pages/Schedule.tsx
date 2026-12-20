import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowDown, Calendar1, CalendarCheck, CalendarDays, ChevronLeft, ChevronRight, CloudOff, Megaphone, Plus, RefreshCw, Settings, TriangleAlert, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { AccountMenu } from '@/components/AccountMenu'
import { Banner } from '@/components/bits'
import { savedWeeks, useUnreachable } from '@/lib/offline'
import { CodeLookup } from '@/components/CodeLookup'
import { DetentionDialog, type PickedPeriods } from '@/components/DetentionForm'
import { HomeworkMenu } from '@/components/Homework'
import { LessonCard, LessonDrawer, LessonGroup, ReplacedCard, SplitCard, TeacherView, UsualTimes } from '@/components/Lesson'
import { detentionSlots, isDetention, isSO, layoutWeek, type Cell } from '@/lib/layoutWeek'
import { LinkDialog } from '@/components/LinkForm'
import { Logo } from '@/components/Logo'
import { PeopleSearch } from '@/components/PeopleSearch'
import { ScheduleSearch, type SearchAction } from '@/components/ScheduleSearch'
import { api, type Detention, type DetentionInput, type Lesson, type Person } from '@/lib/api'
import { addDays, defaultDay, formatDay, formatSaved, formatTime, isoWeek, monday, today, weekNumber, weekStart } from '@/lib/dates'
import { PinPrompt } from '@/components/PinPrompt'
import { useNow, usePullToRefresh } from '@/lib/hooks'
import { useWeekSwipe } from '@/lib/weekSwipe'
import { useI18n } from '@/lib/i18n'
import { useSession } from '@/lib/session'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'

/** Puts a cell on the week grid at the column and lines its CSS variables name. */
const place = 'wk:[grid-column:var(--c)] wk:[grid-row:var(--r)/span_var(--s)] wk:pb-3 wk:max-md:pb-1.5'
/** The week's columns: the usual times, then a column per day. Narrower on a phone, where five days share the screen. */
const weekCols = 'wk:grid-cols-[2rem_repeat(var(--cols),minmax(0,1fr))] wk:md:grid-cols-[3.25rem_repeat(var(--cols),minmax(0,1fr))]'

type View = 'day' | 'week'
const VIEW_KEY = 'melon.view'
const WIDE = '(min-width: 768px)'

/**
 * Week grid or one day at a time. Until someone picks one with the toggle, a
 * wide screen shows the week and a phone the day, following the window as it
 * resizes. The pick is kept on this device, like the language.
 */
function useView() {
  const [chosen, setChosen] = useState<View | null>(() => {
    try {
      const v = localStorage.getItem(VIEW_KEY)
      return v === 'day' || v === 'week' ? v : null
    } catch {
      return null
    }
  })
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches)
  useEffect(() => {
    const mq = window.matchMedia(WIDE)
    const on = () => setWide(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  const choose = useCallback((v: View) => {
    setChosen(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {
      /* private mode */
    }
  }, [])
  return [chosen ?? (wide ? 'week' : 'day'), choose] as const
}

// The day being looked at outlives this page: switching to another child
// remounts it, and so does a trip to the admin dashboard or settings. It is
// kept for the browser tab, and only for the calendar day it was picked on,
// so tomorrow starts at today again.
/** Minutes one grid line on the week stands for. */
const UNIT = 5

/** Minutes since midnight as 13:05. */
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

const DAY_KEY = 'melon.day'

function readDay(): string {
  try {
    const saved = JSON.parse(sessionStorage.getItem(DAY_KEY) ?? 'null') as { day?: string; on?: string } | null
    if (saved?.on === today() && typeof saved.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(saved.day)) return saved.day
  } catch {
    /* storage blocked or garbage */
  }
  return defaultDay()
}

/**
 * A link that opens one lesson (the calendar feed has one on every event):
 * /?account=acc_…&day=2026-11-25&lesson=<instance>. Only for the account it
 * names, which Home switches to first.
 */
function readLessonLink(accountId: string): { day: string; lesson: string } | null {
  const q = new URLSearchParams(window.location.search)
  const day = q.get('day') ?? ''
  if (q.get('account') !== accountId || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  return { day, lesson: q.get('lesson') ?? '' }
}

function useRememberedDay(initial?: string) {
  const [day, setDay] = useState(() => initial ?? readDay())
  useEffect(() => {
    try {
      sessionStorage.setItem(DAY_KEY, JSON.stringify({ day, on: today() }))
    } catch {
      /* private mode */
    }
  }, [day])
  return [day, setDay] as const
}

export function Schedule() {
  const { t, lang, locale, plural, error } = useI18n()
  const { active, reload } = useSession()
  const account = active!
  const qc = useQueryClient()

  const [link, setLink] = useState(() => readLessonLink(account.id))
  const navigate = useNavigate()
  const [day, setDay] = useRememberedDay(link?.day)
  const [view, setView] = useView()
  const weekView = view === 'week'
  const [person, setPerson] = useState<Person | null>(null)
  // What the drawer shows: one lesson, or the lessons of a "Meerdere afspraken" card or a merged block.
  const [openLessons, setOpenLessons] = useState<Lesson[] | null>(null)
  const setOpenLesson = useCallback((l: Lesson | null) => setOpenLessons(l && [l]), [])
  const [relinking, setRelinking] = useState(false)
  const [manual, setManual] = useState(false)
  // Adding a detention: the dialog, or the dialog stepped aside to pick periods on the schedule.
  const [adding, setAdding] = useState<'no' | 'form' | 'picking'>('no')
  const [detentionSession, setDetentionSession] = useState(0)
  const [picked, setPicked] = useState<PickedPeriods | null>(null)
  const [draft, setDraft] = useState<PickedPeriods | null>(null)
  // The detention being changed, with its lesson for the subject name; null when adding.
  const [editing, setEditing] = useState<{ detention: Detention; lesson: Lesson } | null>(null)
  // The lesson a new detention is added to, from its sheet; null for the + in the header.
  const [addingTo, setAddingTo] = useState<Lesson | null>(null)
  const picking = adding === 'picking'
  const now = useNow(15_000)

  // Someone else's schedule belongs to the account it was found with.
  useEffect(() => setPerson(null), [account.id])

  const week = isoWeek(day)
  const key = useMemo(() => ['schedule', account.id, week, person?.code ?? '', lang], [account.id, week, person, lang])
  const query = useQuery({
    queryKey: key,
    queryFn: () => api.schedule(account.id, { week, person: person?.code, lang }),
    // Fresh beats fast: always refetch on focus and keep polling while open.
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
    retry: (count, err) => count < 2 && [0, 502, 503].includes((err as { status?: number }).status ?? -1),
  })
  const announcements = useQuery({
    queryKey: ['announcements', account.id],
    queryFn: () => api.announcements(account.id),
    staleTime: 2 * 60_000,
    enabled: !person,
  })

  // A manual refresh asks the server to skip its short cache.
  const refresh = useCallback(async () => {
    setManual(true)
    try {
      const fresh = await api.schedule(account.id, { week, person: person?.code, lang, fresh: true })
      qc.setQueryData(key, fresh)
    } catch {
      await query.refetch()
    } finally {
      setManual(false)
    }
  }, [account.id, week, person, lang, key, qc, query])
  const ptr = usePullToRefresh(refresh)

  const mon = monday(day)
  const todayStr = today()
  const lessons = useMemo(() => query.data?.data.lessons ?? [], [query.data])
  const byDay = useMemo(() => {
    const map = new Map<string, Lesson[]>()
    for (const l of lessons) map.set(l.date, [...(map.get(l.date) ?? []), l])
    return map
  }, [lessons])
  // Monday to Friday, plus weekend days only when something is on them.
  const days = useMemo(() => [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(mon, i)).filter((d, i) => i < 5 || byDay.has(d) || d === day), [mon, byDay, day])
  const loadedWeek = query.data ? isoWeek(query.data.data.from) === week : false
  const loading = query.isPending || (query.isPlaceholderData && !loadedWeek)

  // Open the lesson a link points at once its week is in, then tidy the URL.
  useEffect(() => {
    if (!link || !loadedWeek || query.isFetching) return
    const l = lessons.find((x) => x.instance === link.lesson || x.id === link.lesson)
    if (l) setOpenLesson(l)
    setLink(null)
    navigate('/', { replace: true })
  }, [link, loadedWeek, query.isFetching, lessons, navigate, setOpenLesson])

  // The open lessons follow the schedule, so homework added in the drawer shows up in it.
  const openNow = useMemo(() => openLessons && openLessons.map((o) => lessons.find((l) => l.id === o.id) ?? o), [openLessons, lessons])
  const dayLessons = byDay.get(day) ?? []
  const dayChanges = dayLessons.filter((l) => l.status !== 'scheduled')
  const fetchedAt = query.data?.meta.fetchedAt
  const stale = query.data?.meta.stale
  // The server is down and this is the copy saved on this device.
  const savedAt = query.data?.meta.cachedAt
  const net = useUnreachable() === 'internet'
  const expired = (query.error as { code?: string } | null)?.code === 'account_link_expired'
  // Melon cannot be reached and this week was never saved: point to one that was.
  const offlineMiss = (query.error as { code?: string } | null)?.code === 'offline'
  const [otherWeek, setOtherWeek] = useState<string>()
  useEffect(() => {
    if (!offlineMiss || person) return setOtherWeek(undefined)
    void savedWeeks(account.id, lang).then((weeks) => setOtherWeek(weeks.find((w) => w !== week)))
  }, [offlineMiss, person, account.id, lang, week])

  const age = fetchedAt ? Math.max(0, Math.round((now - new Date(fetchedAt).getTime()) / 1000)) : null
  const ago = age === null ? '' : age < 10 ? t('justNow') : age < 60 ? t('secondsAgo', { n: Math.floor(age / 10) * 10 }) : age < 3600 ? t('minutesAgo', { n: Math.floor(age / 60) }) : t('atTime', { time: formatTime(fetchedAt!, locale) })

  // Left and right arrow keys go to the previous and next week, unless the keys are meant for something else.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="slider"], [role="tab"], [role="menu"], [role="listbox"], [role="combobox"]')) return
      if (document.querySelector('[role="dialog"]:not([data-closed]), [role="alertdialog"]:not([data-closed])')) return
      setDay((d) => addDays(d, e.key === 'ArrowLeft' ? -7 : 7))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setDay])

  // Swipe left/right to change day (or week, on the week view) on touch screens.
  const swipe = useRef<{ x: number; y: number } | null>(null)
  const onTouchStart = (e: React.TouchEvent) => (swipe.current = { x: e.touches[0].clientX, y: e.touches[0].clientY })
  const onTouchEnd = (e: React.TouchEvent) => {
    const s = swipe.current
    swipe.current = null
    if (!s || held.current) return
    const dx = e.changedTouches[0].clientX - s.x
    const dy = e.changedTouches[0].clientY - s.y
    if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 2) return
    if (weekView) return setDay(addDays(day, dx < 0 ? 7 : -7))
    const i = days.indexOf(day)
    if (dx < 0) setDay(i < days.length - 1 ? days[i + 1] : addDays(mon, 7))
    else setDay(i > 0 ? days[i - 1] : addDays(mon, -3))
  }

  // Swiping the row of days goes to the next or previous week, on the same weekday (like Magister).
  // The weeks on either side sit next to the row, so a swipe drags them in and nothing is ever empty.
  // Their lessons come from the cache (for the change dots) and start loading when a finger touches the row.
  const keyFor = useCallback((w: string) => ['schedule', account.id, w, person?.code ?? '', lang], [account.id, person, lang])
  const fetchWeek = useCallback((w: string) => () => api.schedule(account.id, { week: w, person: person?.code, lang }), [account.id, person, lang])
  const prevWeek = isoWeek(addDays(day, -7))
  const nextWeek = isoWeek(addDays(day, 7))
  const prevQuery = useQuery({ queryKey: keyFor(prevWeek), queryFn: fetchWeek(prevWeek), enabled: false })
  const nextQuery = useQuery({ queryKey: keyFor(nextWeek), queryFn: fetchWeek(nextWeek), enabled: false })
  const { ref: weekRef, ...weekSwipe } = useWeekSwipe<HTMLDivElement>(
    (dir) => setDay((d) => addDays(d, 7 * dir)),
    () => {
      for (const w of [prevWeek, nextWeek]) void qc.prefetchQuery({ queryKey: keyFor(w), queryFn: fetchWeek(w), staleTime: 30_000 })
    },
  )

  /** The days of the week around `selected`, as buttons when `live`; the weeks beside it are only pictures. */
  const dayRow = (selected: string, weekLessons: Lesson[] | undefined, live = false) => {
    const m = monday(selected)
    const lessonsOn = new Map<string, Lesson[]>()
    for (const l of weekLessons ?? []) lessonsOn.set(l.date, [...(lessonsOn.get(l.date) ?? []), l])
    const shown = live ? days : [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(m, i)).filter((d, i) => i < 5 || lessonsOn.has(d) || d === selected)
    return (
      <div className="flex gap-1 pt-1 pb-2">
        {shown.map((d) => {
          const ls = lessonsOn.get(d) ?? []
          const cancelled = ls.some((l) => l.status === 'cancelled')
          const changed = ls.some((l) => l.status === 'changed' || isDetention(l))
          const isSelected = d === selected
          const Day = live ? 'button' : 'div'
          return (
            <Day
              key={d}
              {...(live && { type: 'button' as const, onClick: () => setDay(d), 'aria-current': isSelected ? ('date' as const) : undefined, 'data-day': d })}
              className={cn(
                'relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center rounded-xl text-sm transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
                isSelected ? 'bg-primary font-semibold text-primary-foreground' : 'hover:bg-muted',
                d === todayStr && !isSelected && 'ring-1 ring-honeydew ring-inset',
              )}
            >
              <span className={cn('text-xs', !isSelected && 'text-muted-foreground')}>{formatDay(d, locale, { weekday: 'short' })}</span>
              <span className="text-base leading-tight tabular-nums">{formatDay(d, locale, { day: 'numeric' })}</span>
              {(cancelled || changed) && (
                <span className="absolute top-1.5 right-1.5 flex gap-0.5">
                  {changed && <span className="size-2 rounded-full bg-cantaloupe ring-2 ring-background" />}
                  {cancelled && <span className="size-2 rounded-full bg-watermelon ring-2 ring-background" />}
                  {live && <span className="sr-only">{plural('changesDay', ls.filter((l) => l.status !== 'scheduled').length)}</span>}
                </span>
              )}
            </Day>
          )
        })}
      </div>
    )
  }

  const isNow = (l: Lesson) => new Date(l.start).getTime() <= now && now < new Date(l.end).getTime()
  const shortDays = useMemo(() => query.data?.data.shortDays ?? [], [query.data])
  const layout = useMemo(() => layoutWeek(byDay, days, shortDays), [byDay, days, shortDays])
  // Subjects a detention can be linked to: the ones on this week's schedule.
  const weekSubjects = useMemo(() => {
    const seen = new Map<string, string>()
    for (const l of lessons) if (!isDetention(l)) for (const s of l.subjects) if (!seen.has(s.code.toLowerCase())) seen.set(s.code.toLowerCase(), s.name)
    return [...seen].map(([code, name]) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name, locale))
  }, [lessons, locale])
  // Changing a detention: load it as stored (the lesson only shows what it turned into), then open the form.
  const editDetention = useCallback(
    async (l: Lesson) => {
      try {
        const list = await api.detentions(account.id, { from: l.date, to: l.date })
        const d = list.find((x) => x.id === l.id)
        if (!d) throw new Error('missing')
        setEditing({ detention: d, lesson: l })
        setAddingTo(null)
        setOpenLesson(null)
        setPicked(null)
        setDetentionSession((n) => n + 1)
        setAdding('form')
      } catch {
        toast.error(t('detentionLoadFailed'))
      }
    },
    [account.id, t, setOpenLesson],
  )
  // Adding to a lesson from its sheet: the same form as the + in the header, filled in from the lesson.
  const addToLesson = useCallback(
    (l: Lesson) => {
      setEditing(null)
      setAddingTo(l)
      setOpenLesson(null)
      setPicked(null)
      setDetentionSession((n) => n + 1)
      setAdding('form')
    },
    [setOpenLesson],
  )
  const prefill = useMemo<DetentionInput | null>(
    () =>
      addingTo && {
        date: addingTo.date,
        // Lesson times carry the school's own clock, as in 2026-12-07T08:30:00+01:00.
        start: addingTo.start.slice(11, 16),
        end: addingTo.end.slice(11, 16),
        period: addingTo.period ? { from: addingTo.period.from, to: addingTo.period.to } : null,
        subject: addingTo.subjects[0]?.code.toLowerCase() ?? '',
        title: '',
        location: addingTo.locations.join(', ').slice(0, 40),
        label: '',
      },
    [addingTo],
  )
  // A detention's own subject, or the lesson's it is added to, stays pickable even when it is not on this week's schedule.
  const editSubjects = useMemo(() => {
    const own = (editing?.lesson ?? addingTo)?.subjects[0]
    if (!own || weekSubjects.some((s) => s.code === own.code.toLowerCase())) return weekSubjects
    return [...weekSubjects, { code: own.code.toLowerCase(), name: own.name }]
  }, [editing, addingTo, weekSubjects])
  // Picking a detention's periods, within one day. With a mouse: press and drag. On a touch screen the
  // page has to keep scrolling and swiping to other days, so a tap picks a period (a second tap stretches
  // it to there) and a long press starts a drag, like moving an event in a calendar app.
  const slots = useMemo(() => detentionSlots(layout.times), [layout.times])
  // The week is a time axis, like Zermelo: a line per 5 minutes, and every card starts and ends
  // where its lesson does. A day with shorter lessons moves up and shows its own breaks.
  const grid = useMemo(() => {
    let lo = Infinity
    let hi = -Infinity
    const see = (a: number, b: number) => {
      lo = Math.min(lo, a)
      hi = Math.max(hi, b)
    }
    for (const dl of layout.days.values())
      for (const c of dl.cells) {
        const t = c.kind === 'lessons' ? { start: c.start, end: c.end } : slots.get(c.period)
        if (t) see(t.start, t.end)
      }
    // While picking, the periods after the last lesson show too.
    if (picking) for (const [p, t] of slots) if (p >= layout.first) see(t.start, t.end)
    if (lo === Infinity) {
      lo = 8 * 60 + 15
      hi = lo + 250
    }
    lo = Math.floor(lo / UNIT) * UNIT
    return { lo, rows: Math.max(50, Math.ceil((hi - lo) / UNIT)) }
  }, [layout, slots, picking])
  /** The grid line (below the day headers) a time starts on. */
  const lineAt = (m: number) => Math.round((m - grid.lo) / UNIT) + 1
  const spanBetween = (a: number, b: number) => Math.max(1, lineAt(b) - lineAt(a))
  const anchor = useRef<PickedPeriods | null>(null)
  /** A long press is dragging: the page holds still and a sideways move is no swipe. */
  const held = useRef(false)
  const mainRef = useRef<HTMLElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  // Week view: let the grid size itself once, then give every line the height of the tallest one, so all cards in the week are equally tall (up to a limit).
  useLayoutEffect(() => {
    const el = gridRef.current
    if (!el) return
    const fit = () => {
      el.style.removeProperty('--rows')
      if (!weekView) return
      const rows = getComputedStyle(el).gridTemplateRows.split(' ').map(parseFloat).slice(1)
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      const tallest = Math.min(Math.max(...rows, 0), rem * 1.1)
      if (rows.length === 0 || !(tallest > 0)) return
      el.style.setProperty('--rows', `auto repeat(${rows.length}, ${tallest}px)`)
    }
    fit()
    let width = el.clientWidth
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      fit()
    })
    ro.observe(el)
    return () => ro.disconnect()
  })
  const periodsAt = (x: number, y: number): PickedPeriods | null => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-pick-day]')
    return el ? { date: el.dataset.pickDay!, from: Number(el.dataset.pickFrom), to: Number(el.dataset.pickTo) } : null
  }
  const stretch = (x: number, y: number) => {
    const a = anchor.current
    const at = a && periodsAt(x, y)
    if (!a || !at || at.date !== a.date) return
    setDraft({ date: a.date, from: Math.min(a.from, at.from), to: Math.max(a.to, at.to) })
  }
  useEffect(() => {
    const stop = () => (anchor.current = null)
    window.addEventListener('pointerup', stop)
    return () => window.removeEventListener('pointerup', stop)
  }, [])
  useEffect(() => {
    const main = mainRef.current
    if (!picking || !main) return
    let timer = 0
    let start: { x: number; y: number; at: PickedPeriods } | null = null
    const down = (e: TouchEvent) => {
      const t = e.touches[0]
      const at = e.touches.length === 1 ? periodsAt(t.clientX, t.clientY) : null
      if (!at) return
      start = { x: t.clientX, y: t.clientY, at }
      timer = window.setTimeout(() => {
        held.current = true
        anchor.current = at
        setDraft(at)
        navigator.vibrate?.(10)
      }, 350)
    }
    const move = (e: TouchEvent) => {
      if (!start) return
      const t = e.touches[0]
      if (held.current) {
        e.preventDefault()
        stretch(t.clientX, t.clientY)
      } else if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > 8) {
        // Scrolling or swiping, not picking.
        window.clearTimeout(timer)
        start = null
      }
    }
    const up = (e: TouchEvent) => {
      window.clearTimeout(timer)
      if (start && !held.current && e.type === 'touchend') {
        const at = start.at
        setDraft((d) => (!d || d.date !== at.date || (at.from >= d.from && at.to <= d.to) ? at : { date: at.date, from: Math.min(d.from, at.from), to: Math.max(d.to, at.to) }))
      }
      start = null
      anchor.current = null
      // After the swipe handler has seen it.
      window.setTimeout(() => (held.current = false))
    }
    const menu = (e: Event) => e.preventDefault()
    main.addEventListener('touchstart', down, { passive: true })
    main.addEventListener('touchmove', move, { passive: false })
    main.addEventListener('touchend', up)
    main.addEventListener('touchcancel', up)
    main.addEventListener('contextmenu', menu)
    return () => {
      window.clearTimeout(timer)
      main.removeEventListener('touchstart', down)
      main.removeEventListener('touchmove', move)
      main.removeEventListener('touchend', up)
      main.removeEventListener('touchcancel', up)
      main.removeEventListener('contextmenu', menu)
    }
  }, [picking]) // eslint-disable-line react-hooks/exhaustive-deps
  const onPickDown = (e: React.PointerEvent) => {
    const at = picking && e.pointerType !== 'touch' && periodsAt(e.clientX, e.clientY)
    if (!at) return
    e.preventDefault()
    anchor.current = at
    setDraft(at)
  }
  const onPickMove = (e: React.PointerEvent) => {
    if (e.pointerType !== 'touch') stretch(e.clientX, e.clientY)
  }
  /** What makes a cell of the schedule pickable while picking, and shows it when it is picked. */
  const pickable = (date: string, from: number, to: number) =>
    picking
      ? {
          'data-pick-day': date,
          'data-pick-from': from,
          'data-pick-to': to,
          className: cn('relative cursor-pointer select-none [-webkit-touch-callout:none] [&_*]:pointer-events-none', draft && draft.date === date && from <= draft.to && to >= draft.from && 'after:absolute after:inset-0 after:rounded-xl after:bg-cantaloupe/25 after:ring-2 after:ring-cantaloupe wk:after:bottom-3 wk:max-md:after:bottom-1.5'),
        }
      : { className: '' }
  const lessonGroup = (g: Lesson[]) =>
    g.length === 1 ? <LessonCard key={g[0].id} lesson={g[0]} isNow={isNow(g[0])} onOpen={() => setOpenLesson(g[0])} /> : <LessonGroup key={g[0].id} lessons={g} isNow={isNow} onOpen={setOpenLessons} />
  // Search: jump to a lesson and make it light up, open it, or go to a day.
  const [flash, setFlash] = useState<{ lesson?: string; day?: string; n: number } | null>(null)
  const onSearch = useCallback(
    (a: SearchAction) => {
      switch (a.type) {
        case 'focus':
          setDay(a.lesson.date)
          setFlash((f) => ({ lesson: a.lesson.id, n: (f?.n ?? 0) + 1 }))
          break
        case 'open':
          setDay(a.lesson.date)
          setOpenLesson(a.lesson)
          break
        case 'openRef':
          setDay(a.date)
          setLink({ day: a.date, lesson: a.instance })
          break
        case 'day':
          setDay(a.date)
          setFlash((f) => ({ day: a.date, n: (f?.n ?? 0) + 1 }))
          break
      }
    },
    [setDay, setOpenLesson],
  )
  useEffect(() => {
    if (!flash || loading) return
    const frame = requestAnimationFrame(() => {
      const shown = (el: Element | null): el is HTMLElement => el instanceof HTMLElement && el.getClientRects().length > 0 && el.getBoundingClientRect().height > 4
      let el: HTMLElement | null = null
      if (flash.lesson) {
        const id = CSS.escape(flash.lesson)
        el = [...document.querySelectorAll(`[data-lesson="${id}"]`)].find(shown) ?? [...document.querySelectorAll(`[data-lessons~="${id}"]`)].find(shown) ?? null
      } else if (flash.day) {
        el = [...document.querySelectorAll(`nav [data-day="${flash.day}"]`)].find(shown) ?? null
      }
      setFlash(null)
      if (!el) return
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      if (flash.lesson) el.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' })
      el.animate(
        still
          ? [{ outline: '3px solid var(--honeydew)', outlineOffset: '2px' }, { outline: '3px solid transparent', outlineOffset: '2px' }]
          : [
              { boxShadow: '0 0 0 0 color-mix(in oklab, var(--honeydew) 85%, transparent)', transform: 'scale(1)' },
              { boxShadow: '0 0 0 5px color-mix(in oklab, var(--honeydew) 70%, transparent)', transform: 'scale(1.025)', offset: 0.3 },
              { boxShadow: '0 0 0 12px transparent', transform: 'scale(1)' },
            ],
        { duration: 850, iterations: still ? 1 : 2, easing: 'ease-out' },
      )
    })
    return () => cancelAnimationFrame(frame)
  }, [flash, loading, day])
  const busy = manual || ptr.refreshing || (query.isFetching && !query.isPending)

  return (
    <TeacherView.Provider value={person ? person.type === 'employee' : account.role === 'employee'}>
      {/* One day at a time keeps the phone layout on a wide screen too, centred. */}
      <div data-view={view} className={cn('mx-auto min-h-dvh w-full', weekView ? 'max-w-6xl 2xl:max-w-[96rem]' : 'max-w-2xl')}>
        {/* Pull-to-refresh indicator */}
        <div
          aria-hidden={ptr.pull === 0 && !ptr.refreshing}
          className="pointer-events-none fixed inset-x-0 top-0 z-40 flex justify-center"
          style={{ transform: `translateY(${ptr.refreshing ? 16 : Math.min(ptr.pull, 1.2) * ptr.threshold - 48}px)`, transition: ptr.pull ? 'none' : 'transform .2s' }}
        >
          <span className="flex items-center gap-2 rounded-full border bg-popover px-3.5 py-2 text-sm shadow-md">
            {ptr.refreshing ? <RefreshCw className="size-4 animate-spin" /> : <ArrowDown className={cn('size-4 transition-transform', ptr.pull >= 1 && 'rotate-180')} />}
            {ptr.refreshing ? t('refreshing') : ptr.pull >= 1 ? t('releaseToRefresh') : t('pullToRefresh')}
          </span>
        </div>

        <header className="sticky top-0 z-20 border-b bg-background/90 px-3 pt-[max(0.5rem,env(safe-area-inset-top))] backdrop-blur md:px-6">
          <div className="relative flex items-center gap-1">
            <Logo className="mr-1 hidden text-2xl sm:inline-flex" withName />
            <div className="min-w-0 shrink sm:ml-3">
              <AccountMenu />
            </div>
            <button type="button" onClick={refresh} disabled={busy} className="flex min-h-9 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs text-muted-foreground hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label={t('refresh')}>
              <span aria-live="polite" className="max-w-[9rem] truncate sm:max-w-none">{busy ? t('refreshing') : fetchedAt && !savedAt ? t('updated', { ago }) : ''}</span>
              <RefreshCw className={cn('size-3.5', busy && 'animate-spin')} />
            </button>
            <span className="flex-1" />
            <ScheduleSearch accountId={account.id} person={person?.code ?? ''} homework={account.role !== 'parent'} onAction={onSearch} />
            {/* Parents have no homework of their own. */}
            {!person && account.role !== 'parent' && <HomeworkMenu accountId={account.id} onPick={setDay} />}
            <Button variant="ghost" size="icon" className="size-11 shrink-0" aria-label={t('settings')} render={<Link to="/settings" />}>
              <Settings className="size-5" />
            </Button>
          </div>

          {/* Week navigation and day picker */}
          <div className="mt-1 flex items-center gap-1">
            <Button variant="ghost" size="icon" className="size-10" aria-label={t('previousWeek')} onClick={() => setDay(addDays(day, -7))}>
              <ChevronLeft className="size-5" />
            </Button>
            <span className="min-w-20 text-center text-sm font-medium tabular-nums">{t('week', { n: weekNumber(day) })}</span>
            <Button variant="ghost" size="icon" className="size-10" aria-label={t('nextWeek')} onClick={() => setDay(addDays(day, 7))}>
              <ChevronRight className="size-5" />
            </Button>
            {/* Right next to the arrows, so the way back is where you were clicking. */}
            {/* On the week view only another week is somewhere else; any day of this week is already in sight. */}
            {(weekView ? isoWeek(day) !== isoWeek(defaultDay()) : day !== defaultDay()) && (
              <Button variant="outline" className="ml-1 h-9 rounded-full border-honeydew px-3.5" onClick={() => setDay(defaultDay())}>
                <CalendarCheck />
                {t('today')}
              </Button>
            )}
            {/* Day or week. A phone has room for one button that switches; a wider screen shows both, with words. */}
            <Button variant="outline" size="icon" className="ml-auto size-9 rounded-full sm:hidden" aria-label={t(weekView ? 'showDay' : 'showWeek')} title={t(weekView ? 'showDay' : 'showWeek')} onClick={() => setView(weekView ? 'day' : 'week')}>
              {weekView ? <Calendar1 /> : <CalendarDays />}
            </Button>
            <div role="group" aria-label={t('viewLabel')} className="ml-auto hidden h-9 shrink-0 items-center gap-0.5 rounded-full border p-0.5 sm:flex">
              {(['day', 'week'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  onClick={() => setView(v)}
                  className={cn(
                    'flex h-full items-center gap-1.5 rounded-full px-3 text-sm transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none [&_svg]:size-4',
                    view === v ? 'bg-primary font-medium text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  {v === 'day' ? <Calendar1 aria-hidden="true" /> : <CalendarDays aria-hidden="true" />}
                  {t(v === 'day' ? 'viewDay' : 'viewWeek')}
                </button>
              ))}
            </div>
            {/* Detentions belong to your own schedule, not to someone you look up. */}
            {!person && (
              <Button variant="outline" size="icon" className="size-9 rounded-full" aria-label={t('addDetention')} title={t('addDetention')} onClick={() => (setEditing(null), setAddingTo(null), setDetentionSession((n) => n + 1), setPicked(null), setAdding('form'))}>
                <Plus />
              </Button>
            )}
          </div>
          {/* The row of days with the weeks before and after it on either side, clipped sideways so only
              this week shows and the page never gets wider. A swipe moves all three. */}
          <div className="-mx-3 overflow-x-clip px-3 wk:hidden">
            <div ref={weekRef} {...weekSwipe} className="relative -mx-1 touch-pan-y select-none">
              <div data-week-pane="-1" aria-hidden="true" className="absolute inset-y-0 right-[calc(100%+0.75rem)] w-full">
                {dayRow(addDays(day, -7), prevQuery.data?.data.lessons)}
              </div>
              <nav aria-label={t('week', { n: weekNumber(day) })}>{dayRow(day, lessons, true)}</nav>
              <div data-week-pane="1" aria-hidden="true" className="absolute inset-y-0 left-[calc(100%+0.75rem)] w-full">
                {dayRow(addDays(day, 7), nextQuery.data?.data.lessons)}
              </div>
            </div>
          </div>
          {/* The week's day headers live in the sticky header, so the days stay visible while scrolling the week. Each opens its day on the day view. */}
          <div style={{ '--cols': days.length } as CSSProperties} className={cn('hidden gap-3 pt-1 pb-2 wk:grid wk:max-md:gap-1', weekCols)}>
            <span />
            {days.map((d) => {
              const long = formatDay(d, locale, { weekday: 'long', day: 'numeric', month: 'long' })
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => (setDay(d), setView('day'))}
                  aria-label={t('openDay', { day: long })}
                  title={t('openDay', { day: long })}
                  className={cn(
                    'flex min-w-0 items-baseline gap-1.5 rounded-lg px-2 py-1 text-left text-sm font-medium transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-md:flex-col max-md:items-center max-md:gap-0 max-md:px-0 max-md:text-center',
                    d === todayStr ? 'bg-primary text-primary-foreground' : 'hover:bg-muted',
                  )}
                >
                  <span className="first-letter:uppercase max-md:text-xs">{formatDay(d, locale, { weekday: 'short' })}</span>
                  <span className={cn('truncate', d !== todayStr && 'text-muted-foreground')}>
                    <span className="md:hidden">{formatDay(d, locale, { day: 'numeric' })}</span>
                    <span className="max-md:hidden">{formatDay(d, locale, { day: 'numeric', month: 'short' })}</span>
                  </span>
                  {shortDays.includes(d) && (
                    <span title={t('shortDay')} className="ml-auto shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground max-md:hidden">
                      {t('shortDayShort')}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </header>

        <UsualTimes.Provider value={layout.times}>
        <main ref={mainRef} className={cn('grid gap-3 px-3 pt-3 pb-[max(2rem,env(safe-area-inset-bottom))] md:px-6', picking && 'pb-28')} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} onPointerDown={onPickDown} onPointerMove={onPickMove}>
          {account.canViewOthers && <PeopleSearch accountId={account.id} onPick={setPerson} />}
          {!account.canViewOthers && account.role === 'employee' && <CodeLookup accountId={account.id} onPick={setPerson} />}

          {person && (
            <Banner
              tone="honeydew"
              title={t('viewing', { name: person.name })}
              action={
                <Button variant="ghost" size="icon" className="-my-1.5 -mr-1.5 size-9 hover:bg-honeydew/30" aria-label={t('backToMine')} onClick={() => setPerson(null)}>
                  <X />
                </Button>
              }
            />
          )}

          {expired && (
            <Banner tone="watermelon" icon={<TriangleAlert />} title={t('relinkTitle')} action={<Button variant="destructive" className="h-9" onClick={() => setRelinking(true)}>{t('relink')}</Button>}>
              {t('relinkText')}
            </Banner>
          )}
          {query.isError && !expired && offlineMiss && (
            <Banner
              tone="cantaloupe"
              icon={<CloudOff />}
              title={t(net ? 'offlineTitleNet' : 'offlineTitle')}
              action={otherWeek && <Button className="h-9" onClick={() => setDay(weekStart(otherWeek))}>{t('offlineGoToWeek', { n: Number(otherWeek.slice(-2)) })}</Button>}
            >
              {t(net ? 'offlineNotSavedNet' : 'offlineNotSaved')}
              {otherWeek && <> {t('offlineSavedWeek', { n: Number(otherWeek.slice(-2)) })}</>}
            </Banner>
          )}
          {query.isError && !expired && !offlineMiss && (
            <Banner tone="watermelon" icon={<CloudOff />} title={error(query.error)} action={<Button variant="destructive" className="h-9" onClick={() => { void reload(); void query.refetch() }}>{t('retry')}</Button>} />
          )}
          {savedAt && (
            <Banner tone="cantaloupe" icon={<CloudOff />} title={t(net ? 'offlineTitleNet' : 'offlineTitle')}>
              {t(net ? 'offlineTextNet' : 'offlineText', { time: formatSaved(savedAt, locale) })}
            </Banner>
          )}
          {stale && fetchedAt && !savedAt && (
            <Banner tone="cantaloupe" icon={<CloudOff />} title={t('staleTitle')}>
              {t('staleText', { time: formatTime(fetchedAt, locale) })}
            </Banner>
          )}

          {/* Changes can't be missed: they are counted here, dotted in the day picker and edged on each card. */}
          {!loading && dayChanges.length > 0 && (
            <div className="wk:hidden">
              <Banner
                tone={dayChanges.some((l) => l.status === 'cancelled') ? 'watermelon' : 'cantaloupe'}
                icon={<TriangleAlert />}
                title={plural(day === todayStr ? 'changesToday' : 'changesDay', dayChanges.length)}
                below={
                  <ul className="grid gap-0.5">
                    {dayChanges.map((l) => (
                      <li key={l.id} className="truncate">
                        {l.period && <span className="font-medium">{t('period', { n: l.period.from })} </span>}
                        {l.title}: {l.status === 'cancelled' ? t('cancelled').toLowerCase() : l.changes.map((c) => t(`change_${c}`).toLowerCase()).join(', ')}
                      </li>
                    ))}
                  </ul>
                }
              />
            </div>
          )}

          {!person && announcements.data && announcements.data.length > 0 && (
            <div className="grid gap-2">
              {announcements.data.map((a) => (
                <Banner key={a.id} tone="honeydew" icon={<Megaphone />} title={a.title || t('announcements')}>
                  {a.text}
                </Banner>
              ))}
            </div>
          )}

          <h1 className="px-1 text-sm font-medium first-letter:uppercase wk:hidden">
            {formatDay(day, locale, { weekday: 'long', day: 'numeric', month: 'long' })}
            {shortDays.includes(day) && <span className="ml-2 font-normal text-muted-foreground normal-case">· {t('shortDay')}</span>}
          </h1>

          {/* One grid for the week view: a column per day and a line per 5 minutes, so every card sits at its own time. A card that needs more room stretches the lines it spans. */}
          <div
            ref={gridRef}
            style={{ '--cols': days.length, '--rows-base': ['auto', ...Array.from({ length: grid.rows }, () => 'minmax(0.5rem,auto)')].join(' ') } as CSSProperties}
            className={cn('grid gap-4 wk:grid-rows-[var(--rows,var(--rows-base))] wk:gap-x-3 wk:gap-y-0 wk:max-md:gap-x-1', weekCols, query.isPlaceholderData && 'opacity-60')}
          >
            {!loading &&
              [...layout.times].map(([p, tm]) => (
                <div key={`usual-${p}`} aria-hidden="true" style={{ '--c': 1, '--r': lineAt(tm.start) + 1, '--s': spanBetween(tm.start, tm.end) } as CSSProperties} className="hidden min-w-0 flex-col items-center justify-center text-center wk:flex wk:[grid-column:1] wk:[grid-row:var(--r)/span_var(--s)] wk:pb-3 wk:max-md:pb-1.5">
                  <span className="text-xl leading-none font-semibold tabular-nums max-md:text-sm">{t('periodNumber', { n: p })}</span>
                  <span className="lesson-time mt-1.5 text-[0.7rem] leading-tight text-muted-foreground tabular-nums max-md:mt-1 max-md:text-[0.55rem]">
                    {hhmm(tm.start)}
                    <br />
                    {hhmm(tm.end)}
                  </span>
                </div>
              ))}
            {days.map((d, i) => {
              const ls = byDay.get(d) ?? []
              const dl = layout.days.get(d)!
              // Line 1 holds the day headers; period rows start below them.
              const at = (line: number, span = 1) => ({ '--c': i + 2, '--r': line + 1, '--s': span }) as CSSProperties
              return (
                <section key={d} aria-label={formatDay(d, locale, { weekday: 'long', day: 'numeric', month: 'long' })} className={cn('min-w-0 gap-2 wk:contents', d === day ? 'grid' : 'hidden', shortDays.includes(d) && '[&_.lesson-time]:font-semibold')}>
                  {loading ? (
                    [0, 1, 2, 3, 4].map((k) => (
                      <div key={k} style={at(k * 10 + 1, 9)} className={place}>
                        <Skeleton className="h-[4.75rem] rounded-xl" />
                      </div>
                    ))
                  ) : ls.length === 0 && !picking ? (
                    !query.isError && (
                      <div style={at(1, grid.rows)} className={place}>
                        <div className="grid place-items-center gap-1 rounded-xl border border-dashed px-4 py-10 text-center wk:py-6 wk:max-md:px-1 wk:max-md:text-xs">
                          <Logo className="text-3xl opacity-80 wk:max-md:text-xl" />
                          <p className="mt-2 font-medium wk:max-md:[overflow-wrap:anywhere]">{t('noLessons')}</p>
                          <p className="text-sm text-muted-foreground wk:hidden">{t('noLessonsHint')}</p>
                        </div>
                      </div>
                    )
                  ) : (
                    <>
                      {dl.cells.map((c, ci) => {
                        const last = c.kind === 'free' ? c.period : c.to
                        const pause = dl.breaks.find((b) => b.after === last)
                        // Where a cell sits on the time axis: lessons at their own times, a free period at the usual ones.
                        const timeOf = (x: Cell | undefined) => (x ? (x.kind === 'lessons' ? { start: x.start, end: x.end } : slots.get(x.period)) : undefined)
                        const mine = timeOf(c)
                        const nextStart = timeOf(dl.cells[ci + 1])?.start
                        const on = mine ? at(lineAt(mine.start), spanBetween(mine.start, mine.end)) : at(1)
                        return (
                          <Fragment key={c.kind === 'free' ? `free-${c.period}` : `${c.from}-${(c.groups[0]?.[0] ?? c.detentions[0]).id}`}>
                            {c.kind === 'free' ? (
                              <div style={on} {...pickable(d, c.period, c.period)} className={cn(place, pickable(d, c.period, c.period).className)}>
                                <div className="flex h-full min-h-11 items-center justify-center gap-2 rounded-xl border border-dashed border-muted-foreground/30 px-4 py-2 text-center text-sm text-muted-foreground wk:max-md:min-h-0 wk:max-md:flex-col wk:max-md:gap-0 wk:max-md:rounded-lg wk:max-md:px-0.5 wk:max-md:py-1 wk:max-md:text-[0.65rem]">
                                  <span className="font-medium tabular-nums">{t('period', { n: c.period })}</span>
                                  <span>{t('free')}</span>
                                </div>
                              </div>
                            ) : (
                              <div style={on} {...pickable(d, c.from, c.to)} className={cn(place, pickable(d, c.from, c.to).className, 'grid gap-2', c.groups.length + c.detentions.length > 1 && !(c.groups.length === 1 && c.groups[0].length === 1) && 'content-start')}>
                                {c.detentions.length > 0 && c.groups.length === 1 && c.groups[0].length === 1 && c.groups[0][0].status === 'cancelled' ? (
                                  // The lesson is cancelled and an appointment took its place: show the appointment, with the lesson behind an i.
                                  c.detentions.map((d) => <ReplacedCard key={d.id} appointment={d} cancelled={c.groups[0][0]} isNow={isNow(d)} onOpen={setOpenLesson} />)
                                ) : c.detentions.length > 0 && c.detentions.every(isSO) && c.groups.length === 1 && c.groups[0].length === 1 ? (
                                  // A short test (SO) on one lesson: one card, with the test as an icon. Tapping it opens both.
                                  <LessonCard lesson={c.groups[0][0]} so={c.detentions} isNow={isNow(c.groups[0][0])} onOpen={() => setOpenLessons([c.groups[0][0], ...c.detentions])} />
                                ) : c.detentions.length > 0 && c.groups.length === 1 && c.groups[0].length === 1 ? (
                                  // One lesson with a detention on top of it: split the card, keep the period and time.
                                  <SplitCard lesson={c.groups[0][0]} detentions={c.detentions} isNow={isNow(c.groups[0][0])} onOpen={setOpenLesson} />
                                ) : (
                                  <>
                                    {c.merged ? <LessonCard key={c.merged[0].id} lesson={c.merged[0]} merged={c.merged} isNow={c.merged.some(isNow)} onOpen={() => setOpenLessons(c.merged!)} /> : c.groups.map((g) => lessonGroup(g))}
                                    {c.detentions.map((d) => (
                                      <LessonCard key={d.id} lesson={d} isNow={isNow(d)} onOpen={() => setOpenLesson(d)} />
                                    ))}
                                  </>
                                )}
                              </div>
                            )}
                            {/* A break sits on the grid line between two periods. */}
                            {pause && mine && nextStart !== undefined && (
                              <div style={{ ...at(lineAt(mine.end), spanBetween(mine.end, nextStart)), '--bh': `${pause.minutes * 0.08}rem` } as CSSProperties} className={cn(place, 'flex items-center gap-2 px-1 text-xs leading-none text-muted-foreground dv:min-h-[var(--bh)] wk:max-md:gap-0.5 wk:max-md:px-0 wk:max-md:text-[0.55rem]')}>
                                <span aria-hidden="true" className="h-px flex-1 bg-border" />
                                {/* Too narrow for words on a phone's week: the line says it. */}
                                <span className="wk:max-md:hidden">{t('breakFor', { n: pause.minutes })}</span>
                                <span aria-hidden="true" className="h-px flex-1 bg-border" />
                              </div>
                            )}
                          </Fragment>
                        )
                      })}
                      {/* While picking, the periods after the day's last one, so detention after school can be picked too. */}
                      {picking &&
                        [...slots.keys()]
                          .filter((p) => p >= layout.first && p > Math.max(layout.first - 1, ...dl.cells.map((c) => (c.kind === 'free' ? c.period : c.to))))
                          .sort((a, b) => a - b)
                          .map((p) => (
                            <div key={`pick-${p}`} style={at(lineAt(slots.get(p)!.start), spanBetween(slots.get(p)!.start, slots.get(p)!.end))} {...pickable(d, p, p)} className={cn(place, pickable(d, p, p).className)}>
                              <div className="flex h-full min-h-11 items-center justify-center gap-2 rounded-xl border border-dashed border-muted-foreground/30 px-4 py-2 text-center text-sm text-muted-foreground wk:max-md:min-h-0 wk:max-md:flex-col wk:max-md:gap-0 wk:max-md:rounded-lg wk:max-md:px-0.5 wk:max-md:py-1 wk:max-md:text-[0.65rem]">
                                <span className="font-medium tabular-nums">{t('period', { n: p })}</span>
                                <span className="tabular-nums">
                                  {hhmm(slots.get(p)!.start)} – {hhmm(slots.get(p)!.end)}
                                </span>
                              </div>
                            </div>
                          ))}
                      {dl.unplaced.map((g, k) => (
                        <div key={g[0].id} style={at(grid.rows + 1 + k)} className={place}>
                          {lessonGroup(g)}
                        </div>
                      ))}
                    </>
                  )}
                </section>
              )
            })}
          </div>
        </main>
        </UsualTimes.Provider>

        {/* The open lesson follows the schedule, so homework added in the drawer shows up in it. */}
        <LessonDrawer lessons={openNow} accountId={account.id} own={!person} homework={account.role !== 'parent'} onClose={() => setOpenLesson(null)} onEditDetention={editDetention} onAddToLesson={addToLesson} />
        <DetentionDialog
          open={adding === 'form'}
          onOpenChange={(o) => setAdding(o ? 'form' : 'no')}
          accountId={account.id}
          day={day}
          times={layout.times}
          subjects={editSubjects}
          onAdded={setDay}
          session={detentionSession}
          picked={picked}
          onPick={() => (setDraft(null), setAdding('picking'))}
          editing={editing?.detention ?? null}
          prefill={prefill}
        />
        {picking && (
          <div role="region" aria-label={t('addDetention')} className="fixed inset-x-0 bottom-0 z-40 border-t bg-card/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-lg backdrop-blur animate-in fade-in-0 slide-in-from-bottom-2 motion-reduce:animate-none">
            <div className="mx-auto flex max-w-lg items-center gap-2">
              <p className="flex-1 text-sm" aria-live="polite">
                {draft ? (
                  <>
                    <span className="font-medium first-letter:uppercase">{formatDay(draft.date, locale, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                    {' · '}
                    {draft.from === draft.to ? t('period', { n: draft.from }) : `${t('period', { n: draft.from })} – ${t('period', { n: draft.to })}`}
                  </>
                ) : (
                  t('detentionPickBar')
                )}
              </p>
              <Button variant="ghost" className="h-10" onClick={() => setAdding('form')}>
                {t('cancel')}
              </Button>
              <Button className="h-10" disabled={!draft} onClick={() => (setPicked(draft), setAdding('form'))}>
                {t('detentionPickDone')}
              </Button>
            </div>
          </div>
        )}
        <LinkDialog open={relinking} onOpenChange={setRelinking} initialSchool={account.school} />
        {/* Not over a lesson opened from a link; it asks once that is closed. */}
        <PinPrompt ready={!!query.data && !openLessons} />
      </div>
    </TeacherView.Provider>
  )
}
