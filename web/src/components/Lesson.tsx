import { createContext, Fragment, useContext, useEffect, useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRightLeft, Ban, CalendarPlus, ClipboardCheck, Clock, Link2, DoorOpen, FileText, GraduationCap, Hourglass, Info, MapPin, NotebookPen, Pencil, Trash2, User, Users, Video } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from '@/components/ui/drawer'
import { Chip } from '@/components/bits'
import { ChoiceOptions } from '@/components/ChoiceOptions'
import { LessonHomework } from '@/components/Homework'
import { WeekPlan } from '@/components/WeekPlan'
import { api, type Lesson } from '@/lib/api'
import { formatDay, formatTime } from '@/lib/dates'
import { lessonTitle } from '@/lib/choice'
import { hyphenate } from '@/lib/hyphenate'
import { isSO, minuteOfDay } from '@/lib/layoutWeek'
import { useI18n, type Key } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const changeIcons = { teacher: User, location: DoorOpen, group: Users, time: ArrowRightLeft }

function typeLabel(type: string): Key | null {
  return type === 'lesson' || type === 'detention' ? null : ((['exam', 'activity', 'choice', 'talk'].includes(type) ? `type_${type}` : 'type_other') as Key)
}

/**
 * Zermelo's note on a cancelled lesson is usually just "Les vervalt" or "Deze
 * les vervalt.", which the Vervalt chip already says. Only a note that adds
 * something (a reason, a replacement) is worth showing next to it.
 */
function onlySaysCancelled(note: string): boolean {
  return /^(de(ze)?\s+)?(les|activiteit|afspraak)\s+(vervalt|is vervallen)\.?$/i.test(note.trim())
}

/** The text Zermelo adds to a lesson that its icons and coloured fields do not say. */
function changeText(l: Lesson): string {
  const note = l.status === 'changed' ? l.changeRest : l.changeNote
  return !note || (l.status === 'cancelled' && onlySaysCancelled(note)) ? '' : note
}

/** Whether a lesson has more to read than its card shows: Zermelo's explanation or the scheduler's remark. */
const hasRemark = (l: Lesson) => !!changeText(l) || (!!l.note && l.note !== l.title)

/** Words this long are set a little smaller on the week grid, so they fit a narrow column whole. */
const LONG_WORD = 11

/** The title as a card shows it. Only long words get soft hyphens, so "Toets wiskunde" wraps at the space and never inside "wiskunde". */
function cardTitle(title: string, lang: string): string {
  return title.replace(/[\p{L}]+/gu, (w) => (w.length >= LONG_WORD ? hyphenate(w, lang) : w))
}

/** Status chips: what changed is spelled out, never just a colour. */
function Chips({ lesson, isNow, homework }: { lesson: Lesson; isNow?: boolean; homework?: boolean }) {
  const { t, plural } = useI18n()
  const label = typeLabel(lesson.type)
  const hw = homework ? lesson.homework : []
  const hwDone = hw.length > 0 && hw.every((h) => h.done)
  return (
    <>
      {isNow && <Chip tone="honeydew">{t('now')}</Chip>}
      {lesson.type === 'detention' && (
        <Chip tone="cantaloupe">
          <Hourglass />
          {lesson.label || t('detention')}
        </Chip>
      )}
      {lesson.status === 'cancelled' && (
        <Chip tone="watermelon">
          <Ban />
          {t('cancelled')}
        </Chip>
      )}
      {lesson.status === 'changed' &&
        lesson.changes.map((c) => {
          const Icon = changeIcons[c]
          return (
            <Chip key={c} tone="cantaloupe" className="max-w-full">
              <Icon />
              {t(`change_${c}` as Key)}
              {lesson.previous?.[c] && <span className="min-w-0 truncate font-normal">{t('wasValue', { value: lesson.previous[c] })}</span>}
            </Chip>
          )
        })}
      {label && (
        <Chip tone="honeydew">
          {lesson.type === 'exam' && <GraduationCap />}
          {t(label)}
        </Chip>
      )}
      {lesson.online && (
        <Chip tone="honeydew">
          <Video />
          {t('online')}
        </Chip>
      )}
      {hw.length > 0 && (
        <Chip tone={lesson.status === 'cancelled' && !hwDone ? 'watermelon' : 'honeydew'} className={cn(hwDone && 'bg-muted text-muted-foreground')}>
          <NotebookPen />
          {hwDone ? t('homeworkDone') : plural('homeworkCount', hw.length)}
        </Chip>
      )}
    </>
  )
}

/**
 * True while the schedule shown is a teacher's: their own as an employee, or
 * one found through search. A teacher wants to see which class comes, not
 * their own name, so the cards then show the groups instead.
 */
export const TeacherView = createContext(false)
/** The usual times of each period. On the week view, period and times sit in a column left of the grid and a card only shows times that differ from it. */
export const UsualTimes = createContext<Map<number, { start: number; end: number }> | null>(null)

/** The period label of lessons that run on into each other: 7e–8e. */
function usePeriodLabel() {
  const { t } = useI18n()
  return (from: number, to: number) => (from === to ? t('periodNumber', { n: from }) : t('periodRange', { from, to }))
}

/** What a lesson changed, in the colour of the warning it used to be a pill for. */
const changedInk = 'font-medium text-cantaloupe-ink'

/**
 * The line above the meta line: status icons first, then the title, then small
 * icons for homework and online lessons, and an i when there is more to read
 * in the drawer. One line on a phone, so a card
 * never grows because of what is going on with the lesson.
 */
function TitleLine({ lesson, so, size = 'text-base' }: { lesson: Lesson; /** A short test entered for this lesson, shown as an icon. */ so?: Lesson[]; size?: string }) {
  const { t, lang } = useI18n()
  const cancelled = lesson.status === 'cancelled'
  const shown = lessonTitle(lesson, t)
  // A very long name may take a third line on the week grid, where the card has the room.
  const veryLong = shown.length >= 24
  const icon = 'mt-[0.2em] size-[1em] shrink-0'
  const quiz = isSO(lesson) ? lesson : so?.[0]
  // A phone's week has five narrow columns: there a lesson goes by its subject's code (ne, gs), like Zermelo,
  // so names are not broken in the middle. Anything that is not just a subject keeps its title.
  const code = lesson.subjects.length === 1 && shown === lesson.subjects[0].name && lesson.subjects[0].code.length <= 6 ? lesson.subjects[0].code : ''
  // The word next to the icon, unless the title already starts with it ("Toets wiskunde").
  const words = [lesson.type === 'exam' ? t('type_exam') : '', quiz ? quiz.label || t('detention') : ''].filter((w) => w && !shown.toLowerCase().startsWith(w.toLowerCase()))
  return (
    // The i sits in the corner of the card (see InfoMark), so the line keeps room for it. When an icon's word
    // (TOETS) leaves too little room for the title, the title moves to the line below instead of breaking.
    <span className={cn('flex min-w-0 items-start gap-x-1.5 leading-snug font-medium', words.length > 0 && 'flex-wrap', hasRemark(lesson) && 'pr-5 wk:max-md:pr-0', size, 'wk:max-md:text-xs wk:max-md:leading-tight')}>
      <span className="flex shrink-0 items-start gap-1.5 empty:hidden">
        {lesson.type === 'detention' && !quiz && <Hourglass role="img" aria-label={lesson.label || t('detention')} className={cn(icon, 'text-cantaloupe-ink')} />}
        {cancelled && <Ban role="img" aria-label={t('cancelled')} className={cn(icon, 'text-watermelon-ink')} />}
        {lesson.type === 'exam' && <GraduationCap role="img" aria-label={t('type_exam')} className={cn(icon, 'text-honeydew-ink')} />}
        {quiz && <ClipboardCheck role="img" aria-label={quiz.label || t('detention')} className={cn(icon, 'text-honeydew-ink')} />}
        {words.length > 0 && <span className="mt-[0.2rem] text-xs leading-snug font-semibold tracking-wide text-honeydew-ink uppercase wk:max-md:hidden">{words.join(' · ')}</span>}
        {lesson.online && <Video role="img" aria-label={t('online')} className={cn(icon, 'text-honeydew-ink')} />}
      </span>
      <span className={cn('min-w-0 flex-1 basis-24 truncate [overflow-wrap:anywhere] wk:whitespace-normal', veryLong ? 'wk:line-clamp-3' : 'wk:line-clamp-2', cancelled && 'text-muted-foreground line-through decoration-watermelon decoration-2')}>{code ? (
          <>
            <span className="wk:max-md:sr-only">{cardTitle(shown, lang)}</span>
            <span aria-hidden="true" className="hidden wk:max-md:inline">{code}</span>
          </>
        ) : (
          cardTitle(shown, lang)
        )}
      </span>
    </span>
  )
}

/** The i for "there is more to read in the drawer": in the top right corner, the same distance from the top and from the right. */
function InfoMark({ lesson }: { lesson: Lesson }) {
  const { t } = useI18n()
  if (!hasRemark(lesson)) return null
  return <Info role="img" aria-label={t('moreInfo')} className="pointer-events-none absolute top-2 right-2 size-4 text-honeydew-ink wk:max-md:hidden" />
}

/** Homework on a card: a badge at its right edge, big enough to see at a glance. */
function HomeworkBadge({ lessons, lowered }: { lessons: Lesson[]; /** The i is in the corner above it. */ lowered?: boolean }) {
  const { t, plural } = useI18n()
  const hw = lessons.flatMap((l) => l.homework)
  if (hw.length === 0) return null
  const done = hw.every((h) => h.done)
  const lost = !done && lessons.every((l) => l.status === 'cancelled')
  return (
    <span
      role="img"
      aria-label={done ? t('homeworkDone') : plural('homeworkCount', hw.length)}
      // On a phone's week the columns are narrow: the badge shrinks into the card's corner, where the i would be.
      className={cn('grid size-9 shrink-0 place-items-center self-center rounded-full wk:max-md:absolute wk:max-md:top-1 wk:max-md:right-1 wk:max-md:size-4', lowered && 'translate-y-2 wk:max-md:translate-y-0', done ? 'bg-muted text-muted-foreground' : lost ? 'bg-watermelon-tint text-watermelon-ink' : 'bg-honeydew-tint text-honeydew-ink')}
    >
      <NotebookPen aria-hidden="true" className="size-5 wk:max-md:size-2.5" />
    </span>
  )
}

/**
 * Room and teacher (or class and room for a teacher), as one line. What
 * changed is coloured in place: the room reads "206 (was 216)", a new teacher
 * is just coloured. The line is always there, so cards have one height.
 */
function MetaLine({ lesson, size = 'text-sm' }: { lesson: Lesson; size?: string }) {
  const { t } = useI18n()
  const teacherView = useContext(TeacherView)
  const changed = (c: 'teacher' | 'location' | 'group' | 'time') => lesson.status === 'changed' && lesson.changes.includes(c)
  const was = (c: 'teacher' | 'location' | 'group' | 'time') => (lesson.previous?.[c] ? ` ${t('wasValue', { value: lesson.previous[c] })}` : '')
  type Part = { text: string; change?: 'teacher' | 'location' | 'group' }
  // A test or SO has its icon; the word would only take room from the room and teacher.
  const label = lesson.type === 'exam' ? null : typeLabel(lesson.type)
  const groups = lesson.groups.join(', ')
  const parts: Part[] = [
    ...(label ? [{ text: t(label) }] : []),
    ...(lesson.type === 'detention' && !isSO(lesson) && lesson.label && lesson.label !== lesson.title ? [{ text: lesson.label }] : []),
  ]
  const room: Part = { text: lesson.locations.join(', ') + (changed('location') ? was('location') : ''), change: changed('location') ? 'location' : undefined }
  const teacher: Part = { text: lesson.teachers.map((x) => x.name).join(', '), change: changed('teacher') ? 'teacher' : undefined }
  const group: Part = { text: groups + (changed('group') ? was('group') : ''), change: changed('group') ? 'group' : undefined }
  // A teacher wants to see which class comes; a student only sees the class when it changed.
  parts.push(...(teacherView ? [group, room] : [room, teacher, ...(changed('group') ? [group] : [])]))
  const shown = parts.filter((p) => p.text)
  return (
    <span className={cn('block min-h-5 min-w-0 truncate leading-5 text-muted-foreground', lesson.status === 'cancelled' && 'line-through', size, 'wk:max-md:min-h-4 wk:max-md:text-[0.65rem] wk:max-md:leading-4')}>
      {shown.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && ' · '}
          {p.change ? (
            <span className={changedInk}>
              {p.text}
              <span className="sr-only"> ({t(`change_${p.change}` as Key)})</span>
            </span>
          ) : (
            p.text
          )}
        </Fragment>
      ))}
    </span>
  )
}

/** Whether a lesson keeps the usual times of its periods (then the week's time column already says it). */
function usesUsualTimes(lesson: Lesson, last: Lesson, usual: Map<number, { start: number; end: number }> | null) {
  const a = lesson.period && usual?.get(lesson.period.from)
  const z = last.period && usual?.get(last.period.to)
  return !!a && !!z && Math.abs(a.start - minuteOfDay(lesson.start)) < 2 && Math.abs(z.end - minuteOfDay(last.end)) < 2
}

/**
 * On the week view the time column on the left shows the usual times. A lesson at other times (a short day,
 * or moved) shows its own, on a line under the room and teacher, so it never runs into them.
 */
function OwnTimes({ lesson, to }: { lesson: Lesson; to?: Lesson }) {
  const { locale } = useI18n()
  const usual = useContext(UsualTimes)
  const last = to ?? lesson
  if (!usual || usesUsualTimes(lesson, last, usual)) return null
  const moved = lesson.status === 'changed' && lesson.changes.includes('time')
  return (
    <span className={cn('lesson-time hidden text-xs leading-4 font-semibold whitespace-nowrap tabular-nums wk:block wk:basis-full wk:max-md:text-[0.6rem] wk:max-md:leading-3 wk:max-md:whitespace-normal', moved ? 'text-cantaloupe-ink' : 'text-foreground/70')}>
      {formatTime(lesson.start, locale)}–{formatTime(last.end, locale)}
    </span>
  )
}

/** Period and times on the left of a card; moved times are coloured, like any changed field. */
function TimeColumn({ lesson, to }: { lesson: Lesson; to?: Lesson }) {
  const { t, locale } = useI18n()
  const label = usePeriodLabel()
  const last = to ?? lesson
  const range = lesson.period && last.period && last.period.to !== lesson.period.from
  const moved = lesson.status === 'changed' && lesson.changes.includes('time')
  const usual = useContext(UsualTimes)
  return (
    <span className={cn('flex shrink-0 flex-col items-center justify-center text-center', usual && 'wk:hidden', range ? 'w-14 wk:w-12' : 'w-11 wk:w-10')}>
      {lesson.period && (
        <span className={cn('leading-none', lesson.status === 'cancelled' && 'text-muted-foreground')} aria-label={t('period', { n: lesson.period.from })}>
          <span className={cn('font-semibold whitespace-nowrap tabular-nums', range ? 'text-base wk:text-sm' : 'text-xl')}>{label(lesson.period.from, last.period?.to ?? lesson.period.to)}</span>
        </span>
      )}
      <span className={cn('lesson-time text-[0.7rem] leading-tight tabular-nums', lesson.period && 'mt-1.5', moved ? changedInk : 'text-muted-foreground')}>
        {formatTime(lesson.start, locale)}
        {moved && <span className="sr-only"> ({t('change_time')})</span>}
        <br />
        {formatTime(last.end, locale)}
      </span>
    </span>
  )
}

/**
 * One lesson as a card: period and times, a title line and one meta line.
 * `merged` is a run of identical lessons that follow each other (the same
 * subject cancelled in two periods in a row), shown as one block.
 */
export function LessonCard({ lesson, merged, so, isNow, onOpen }: { lesson: Lesson; merged?: Lesson[]; /** Short tests entered for this lesson; they show as an icon on it. */ so?: Lesson[]; isNow: boolean; onOpen: () => void }) {
  const cancelled = lesson.status === 'cancelled'
  // A detention looks like a change: it is something extra you must not miss.
  const changed = lesson.status === 'changed' || lesson.type === 'detention'
  const last = merged?.[merged.length - 1]
  return (
    <button
      type="button"
      onClick={onOpen}
      data-lesson={lesson.id}
      data-lessons={merged || so ? [...(merged ?? [lesson]), ...(so ?? [])].map((l) => l.id).join(' ') : undefined}
      data-so={so ? '' : undefined}
      data-status={lesson.type === 'detention' ? 'detention' : lesson.status}
      className={cn(
        'relative flex w-full items-stretch gap-3 overflow-hidden rounded-xl border bg-card py-2.5 pr-3 pl-4 text-left transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none wk:h-full wk:gap-2.5 wk:py-2 wk:pr-2.5 wk:pl-[17.5px] wk:max-md:gap-1 wk:max-md:rounded-lg wk:max-md:py-1 wk:max-md:pr-1 wk:max-md:pl-2.5',
        cancelled && 'border-watermelon/50',
        changed && 'border-cantaloupe/60',
        isNow && !cancelled && 'border-honeydew ring-2 ring-honeydew/40',
      )}
    >
      {/* The coloured edge makes changes visible while scrolling. */}
      <span aria-hidden="true" className={cn('absolute inset-y-0 left-0 w-1.5 wk:max-md:w-1', cancelled ? 'bg-watermelon' : changed ? 'bg-cantaloupe' : isNow ? 'bg-honeydew' : 'bg-transparent')} />
      <TimeColumn lesson={lesson} to={last} />
      <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] content-center gap-1">
        <TitleLine lesson={lesson} so={so} />
        <span className="wk:flex wk:flex-wrap wk:items-baseline wk:gap-x-2">
          <MetaLine lesson={lesson} />
          <OwnTimes lesson={lesson} to={last} />
        </span>
      </span>
      <HomeworkBadge lessons={merged ?? [lesson]} lowered={hasRemark(lesson)} />
      <InfoMark lesson={lesson} />
    </button>
  )
}

/**
 * An appointment that sits where a lesson was cancelled. The appointment is
 * what you go to, so it is the card; the cancelled lesson is one tap away
 * behind the red i.
 */
export function ReplacedCard({ appointment, cancelled, isNow, onOpen }: { appointment: Lesson; cancelled: Lesson; isNow: boolean; onOpen: (l: Lesson) => void }) {
  const { t } = useI18n()
  const info = t('replacedInfo', { title: cancelled.title })
  return (
    <div className="relative wk:h-full">
      <LessonCard lesson={appointment} isNow={isNow} onOpen={() => onOpen(appointment)} />
      <button
        type="button"
        onClick={() => onOpen(cancelled)}
        aria-label={info}
        title={info}
        data-lesson={cancelled.id}
        data-status="cancelled"
        className="absolute top-1.5 right-1.5 grid size-7 place-items-center rounded-full bg-watermelon-tint text-watermelon-ink transition-colors hover:bg-watermelon/30 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <Info aria-hidden="true" className="size-4" />
      </button>
    </div>
  )
}

/**
 * Lessons that overlap in time, shown as one card like Zermelo does. It stays
 * one card of one height; tapping it opens the drawer, which lists every lesson.
 */
export function LessonGroup({ lessons, isNow, onOpen }: { lessons: Lesson[]; isNow: (l: Lesson) => boolean; onOpen: (l: Lesson[]) => void }) {
  const usual = useContext(UsualTimes)
  const { t, locale } = useI18n()
  const label = usePeriodLabel()
  const periods = lessons.flatMap((l) => (l.period ? [l.period.from, l.period.to] : []))
  const from = Math.min(...periods)
  const to = Math.max(...periods)
  const start = Math.min(...lessons.map((l) => new Date(l.start).getTime()))
  const end = Math.max(...lessons.map((l) => new Date(l.end).getTime()))
  const changed = lessons.some((l) => l.status === 'changed')
  const cancelled = lessons.every((l) => l.status === 'cancelled')
  const names = lessons.map((l) => l.title).join(', ')
  return (
    <button
      type="button"
      onClick={() => onOpen(lessons)}
      aria-haspopup="dialog"
      data-lessons={lessons.map((l) => l.id).join(' ')}
      className={cn(
        'relative flex min-h-[4.625rem] w-full items-stretch gap-3 overflow-hidden rounded-xl border bg-card py-2.5 pr-3 pl-4 text-left transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none wk:py-2 wk:pl-[17.5px] wk:max-md:min-h-0 wk:max-md:gap-1 wk:max-md:rounded-lg wk:max-md:py-1 wk:max-md:pr-1 wk:max-md:pl-2.5',
        changed && 'border-cantaloupe/60',
        lessons.some(isNow) && !cancelled && 'border-honeydew ring-2 ring-honeydew/40',
      )}
    >
      <span aria-hidden="true" className={cn('absolute inset-y-0 left-0 w-1.5 wk:max-md:w-1', changed ? 'bg-cantaloupe' : lessons.some(isNow) ? 'bg-honeydew' : 'bg-transparent')} />
      {/* The same column as any lesson, period included, so this card is as tall as the others. */}
      <span className={cn('flex shrink-0 flex-col items-center justify-center text-center', usual && 'wk:hidden', periods.length && from !== to ? 'w-14 wk:w-12' : 'w-11 wk:w-10')}>
        {periods.length > 0 && (
          <span className="leading-none" aria-label={t('period', { n: from })}>
            <span className={cn('font-semibold whitespace-nowrap tabular-nums', from !== to ? 'text-base wk:text-sm' : 'text-xl')}>{label(from, to)}</span>
          </span>
        )}
        <span className={cn('lesson-time text-[0.7rem] leading-tight text-muted-foreground tabular-nums', periods.length > 0 && 'mt-1.5')}>
          {formatTime(new Date(start).toISOString(), locale)}
          <br />
          {formatTime(new Date(end).toISOString(), locale)}
        </span>
      </span>
      <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] content-center gap-1">
        <span className="truncate text-base leading-snug font-medium wk:max-md:text-xs wk:max-md:whitespace-normal">{t('multiLessons', { n: lessons.length })}</span>
        <span className="block min-h-5 truncate text-sm leading-5 text-muted-foreground wk:max-md:min-h-4 wk:max-md:text-[0.65rem] wk:max-md:leading-4">{names}</span>
      </span>
    </button>
  )
}

/**
 * A lesson with a detention in the same period: the period and time stay on
 * the left, and the card splits in two, the lesson on top and the detention
 * below. Each half opens its own details.
 */
export function SplitCard({ lesson, detentions, isNow, onOpen }: { lesson: Lesson; detentions: Lesson[]; isNow: boolean; onOpen: (l: Lesson) => void }) {
  const usual = useContext(UsualTimes)
  const { t, lang, locale } = useI18n()
  const cancelled = lesson.status === 'cancelled'
  const half = 'relative grid min-w-0 content-center gap-0.5 px-3 py-2 text-left transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset wk:py-1.5 wk:pr-2.5 wk:pl-[17.5px] wk:max-md:py-1 wk:max-md:pr-1 wk:max-md:pl-2.5'
  return (
    <div
      className={cn(
        'relative flex w-full items-stretch overflow-hidden rounded-xl border border-cantaloupe/60 bg-card wk:h-full wk:max-md:rounded-lg',
        isNow && !cancelled && 'ring-2 ring-honeydew/40',
      )}
    >
      <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1.5 wk:max-md:w-1 bg-cantaloupe" />
      <span className={cn('box-content flex shrink-0 py-2.5 pl-4 wk:pl-3.5', usual && 'wk:hidden')}>
        <TimeColumn lesson={lesson} />
      </span>
      <span className="grid min-w-0 flex-1 auto-rows-fr">
        <button type="button" onClick={() => onOpen(lesson)} data-lesson={lesson.id} data-status={lesson.status} className={cn(half, 'hover:bg-muted/50')}>
          <TitleLine lesson={lesson} size="text-[0.95rem]" />
          <MetaLine lesson={lesson} size="text-xs" />
          <InfoMark lesson={lesson} />
        </button>
        {detentions.map((d) => {
          const sameTime = d.start === lesson.start && d.end === lesson.end
          return (
            <button key={d.id} type="button" onClick={() => onOpen(d)} data-lesson={d.id} data-status="detention" className={cn(half, 'border-t border-dashed border-cantaloupe/60 bg-cantaloupe-tint/50 hover:bg-cantaloupe-tint')}>
              <span className="flex min-w-0 items-center gap-1.5">
                <Hourglass aria-hidden="true" className="size-3.5 shrink-0 text-cantaloupe-ink" />
                <span className="truncate text-[0.95rem] leading-snug font-medium wk:max-md:text-xs">{hyphenate(d.title, lang)}</span>
              </span>
              <span className="truncate text-xs text-cantaloupe-ink wk:max-md:text-[0.65rem]">
                {[d.title !== (d.label || t('detention')) && (d.label || t('detention')), d.locations.join(', '), !sameTime && `${formatTime(d.start, locale)} – ${formatTime(d.end, locale)}`].filter(Boolean).join(' · ')}
              </span>
            </button>
          )
        })}
      </span>
    </div>
  )
}

function Row({ icon: Icon, label, value }: { icon: typeof Clock; label: string; value: string }) {
  if (!value) return null
  return (
    <div className="flex items-start gap-3 py-2.5">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="grid min-w-0">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="text-sm break-words">{value}</span>
      </div>
    </div>
  )
}

/** Naming a subject or teacher happens right where you see it. */
// How each kind of name is read, saved and removed.
const nameKinds = {
  subject: { list: 'subjects', label: 'subjectName', placeholder: undefined, get: (a: string, lang: string) => api.subjects(a, lang), set: api.setSubject, reset: api.resetSubject },
  teacher: { list: 'teachers', label: 'teacherName', placeholder: 'teacherNamePlaceholder', get: (a: string, _lang: string) => api.teachers(a), set: api.setTeacher, reset: api.resetTeacher },
  group: {
    list: 'groups',
    label: 'groupName',
    placeholder: 'groupNamePlaceholder',
    // Every group an account named is its own; there is no school list behind it.
    get: (a: string, _lang: string) => api.groups(a).then((l) => l.map((e) => ({ ...e, custom: true }))),
    set: api.setGroup,
    reset: api.resetGroup,
  },
} as const

function NameEdit({ accountId, kind, code, name }: { accountId: string; kind: keyof typeof nameKinds; code: string; name: string }) {
  const { t, lang } = useI18n()
  const qc = useQueryClient()
  const k = nameKinds[kind]
  // A teacher or class nobody named yet shows as its code; start that field empty.
  const current = kind !== 'subject' && name === code ? '' : name
  const [value, setValue] = useState(current)
  useEffect(() => setValue(current), [current])
  const list = k.list
  const known = useQuery<{ code: string; custom: boolean }[]>({
    queryKey: kind === 'subject' ? ['subjects', accountId, lang] : [list, accountId],
    queryFn: () => k.get(accountId, lang),
    staleTime: 60_000,
  })
  const custom = known.data?.find((e) => e.code === code.toLowerCase())?.custom
  const done = () => {
    qc.invalidateQueries({ queryKey: ['schedule', accountId] })
    qc.invalidateQueries({ queryKey: [list, accountId] })
    toast.success(t('saved'))
  }
  const save = useMutation({ mutationFn: () => k.set(accountId, code, value), onSuccess: done })
  const reset = useMutation({ mutationFn: () => k.reset(accountId, code), onSuccess: done })
  const uid = useId()
  const id = `${uid}-${kind}-${code}`
  return (
    <form
      className="grid gap-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        if (value.trim()) save.mutate()
      }}
    >
      <Label htmlFor={id}>{t(k.label)}</Label>
      <div className="flex gap-2">
        <Input id={id} value={value} onChange={(e) => setValue(e.target.value)} maxLength={kind === 'group' ? 40 : 80} placeholder={k.placeholder ? t(k.placeholder) : undefined} className="h-11 text-base" />
        <Button type="submit" className="h-11" disabled={!value.trim() || value.trim() === current || save.isPending}>
          {t('save')}
        </Button>
        {custom && (
          <Button type="button" variant="outline" className="h-11" onClick={() => reset.mutate()} disabled={reset.isPending}>
            {t(kind === 'subject' ? 'reset' : 'remove')}
          </Button>
        )}
      </div>
      <p className="text-sm text-muted-foreground">{t('subjectNameHint', { code })}</p>
    </form>
  )
}

/** Everything the drawer says about one lesson, from its status chips to the name editors. */
function LessonDetails({
  l,
  accountId,
  own,
  homework,
  heading,
  seen,
  onEditDetention,
  onAddToLesson,
  onClose,
}: {
  l: Lesson
  accountId: string
  own: boolean
  homework: boolean
  /** The lesson's own title and time, for when the drawer holds several lessons. */
  heading?: boolean
  /** Names already editable higher up in the drawer; they are not offered twice. */
  seen: Set<string>
  onEditDetention?: (lesson: Lesson) => void
  onAddToLesson?: (lesson: Lesson) => void
  onClose: () => void
}) {
  const { t, locale } = useI18n()
  const qc = useQueryClient()
  // Only a teacher's schedule shows classes on the cards, so only there can they be named.
  const teacherView = useContext(TeacherView)
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteDetention(accountId, id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['schedule', accountId] })
      toast.success(t('detentionRemoved'))
      onClose()
    },
  })
  // The same link the calendar feed puts on every event: it opens this lesson in Melon.
  const copyLink = async (x: Lesson) => {
    const q = new URLSearchParams({ account: accountId, day: x.date, lesson: x.instance || x.id })
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/?${q.toString()}`)
      toast.success(t('linkCopied'))
    } catch {
      toast.error(t('linkCopyFailed'))
    }
  }
  const subjects = l.subjects.filter((x) => !seen.has(`s-${x.code}`))
  const teachers = l.teachers.filter((x) => !seen.has(`t-${x.code}`))
  const groups = teacherView ? l.groupCodes.map((code, i) => ({ code, name: l.groups[i] ?? code })).filter((g) => !seen.has(`g-${g.code}`)) : []
  const note = changeText(l)
  return (
    <>
      {heading && (
        <div className="mb-2">
          <h3 className="text-lg leading-snug font-medium">{lessonTitle(l, t)}</h3>
          <p className="text-sm text-muted-foreground">
            {l.period ? `${t('period', { n: l.period.from })} · ` : ''}
            {formatTime(l.start, locale)} – {formatTime(l.end, locale)}
          </p>
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-1.5 empty:hidden">
        <Chips lesson={l} />
      </div>
      {note && <p className={cn('mt-3 rounded-lg px-3 py-2 text-sm', l.status === 'cancelled' ? 'bg-watermelon-tint text-watermelon-ink' : 'bg-cantaloupe-tint text-cantaloupe-ink')}>{note}</p>}
      <div className="mt-2 divide-y">
        <Row icon={Clock} label={t('time')} value={`${formatTime(l.start, locale)} – ${formatTime(l.end, locale)}`} />
        <Row icon={MapPin} label={t('location')} value={l.locations.join(', ')} />
        <Row icon={User} label={t('teacher')} value={l.teachers.map((x) => (x.name === x.code ? x.code : `${x.name} (${x.code})`)).join(', ')} />
        <Row icon={Users} label={t('group')} value={l.groups.join(', ')} />
        <Row icon={FileText} label={t('note')} value={l.note} />
      </div>
      <ChoiceOptions lesson={l} accountId={accountId} />
      {l.onlineUrl && (
        <Button className="mt-2 h-11 w-full" render={<a href={l.onlineUrl} target="_blank" rel="noreferrer" />}>
          <Video />
          {t('online')}
        </Button>
      )}
      {own && (
        <Button variant="outline" className="mt-2 h-11 w-full" onClick={() => copyLink(l)}>
          <Link2 />
          {t('copyLink')}
        </Button>
      )}
      {l.type === 'detention' && (
        <div className="mt-4 grid grid-cols-2 gap-2">
          <Button variant="outline" className="h-11" disabled={!onEditDetention} onClick={() => onEditDetention?.(l)}>
            <Pencil />
            {t('detentionEdit')}
          </Button>
          <Button variant="outline" className="h-11 text-watermelon-ink" disabled={remove.isPending} onClick={() => remove.mutate(l.id)}>
            <Trash2 />
            {t('detentionRemoveShort')}
          </Button>
        </div>
      )}
      {own && l.type !== 'detention' && l.subjects.length > 0 && <WeekPlan key={`plan-${l.id}`} lesson={l} accountId={accountId} />}
      {own && homework && l.type !== 'detention' && <LessonHomework key={l.id} lesson={l} accountId={accountId} />}
      {own && onAddToLesson && l.type !== 'detention' && (
        <Button variant="outline" className={cn('h-11 w-full', homework ? 'mt-3' : 'mt-4')} onClick={() => onAddToLesson(l)}>
          <CalendarPlus />
          {t('addToLesson')}
        </Button>
      )}
      {l.type !== 'detention' && subjects.length + teachers.length + groups.length > 0 && (
        <div className="mt-4 grid gap-4 border-t pt-4">
          {subjects.map((s) => (
            <NameEdit key={`s-${s.code}`} accountId={accountId} kind="subject" code={s.code} name={s.name} />
          ))}
          {teachers.map((x) => (
            <NameEdit key={`t-${x.code}`} accountId={accountId} kind="teacher" code={x.code} name={x.name} />
          ))}
          {groups.map((g) => (
            <NameEdit key={`g-${g.code}`} accountId={accountId} kind="group" code={g.code} name={g.name} />
          ))}
        </div>
      )}
    </>
  )
}

/**
 * The sheet that opens from a card. One lesson shows all of its details; a
 * "Meerdere afspraken" card or a merged block opens it with every lesson in
 * it, one after the other, each with the same details.
 */
export function LessonDrawer({
  lessons,
  accountId,
  onClose,
  own,
  homework = true,
  onEditDetention,
  onAddToLesson,
}: {
  lessons: Lesson[] | null
  accountId: string
  onClose: () => void
  /** The account's own schedule, where homework can go. */
  own: boolean
  /** Whether this account keeps homework at all: a parent does not. */
  homework?: boolean
  /** Opens the detention form to change this detention. */
  onEditDetention?: (lesson: Lesson) => void
  /** Opens the add form (the same one as the + in the header), filled in from this lesson. */
  onAddToLesson?: (lesson: Lesson) => void
}) {
  const { t, locale } = useI18n()
  const label = usePeriodLabel()
  // Keep the last lessons around so the sheet can animate out with content.
  const [shown, setShown] = useState(lessons)
  useEffect(() => {
    if (lessons) setShown(lessons)
  }, [lessons])
  const ls = lessons ?? shown
  const first = ls?.[0]
  const many = !!ls && ls.length > 1
  // Each name can be edited once, in the first lesson that has it.
  const taken = new Set<string>()
  const skips = (ls ?? []).map((x) => {
    const skip = new Set(taken)
    for (const k of [...x.subjects.map((y) => `s-${y.code}`), ...x.teachers.map((y) => `t-${y.code}`), ...x.groupCodes.map((c) => `g-${c}`)]) taken.add(k)
    return skip
  })
  const periods = ls?.flatMap((x) => (x.period ? [x.period.from, x.period.to] : [])) ?? []
  const from = Math.min(...periods)
  const to = Math.max(...periods)
  const sameTitle = !!ls && ls.every((x) => lessonTitle(x, t) === lessonTitle(ls[0], t))
  return (
    <Drawer open={lessons !== null} onOpenChange={(o) => !o && onClose()} showSwipeHandle>
      <DrawerContent className="mx-auto max-w-lg">
        {ls && first && (
          <div className="overflow-y-auto px-5 pt-2 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
            <DrawerHeader className="items-start px-0 text-left">
              <DrawerTitle className={cn('text-xl', !many && first.status === 'cancelled' && 'line-through decoration-watermelon decoration-2')}>
                {many ? (sameTitle ? lessonTitle(first, t) : t('multiLessons', { n: ls.length })) : lessonTitle(first, t)}
              </DrawerTitle>
              <DrawerDescription>
                {formatDay(first.date, locale, { weekday: 'long', day: 'numeric', month: 'long' })}
                {periods.length ? ` · ${many ? label(from, to) : t('period', { n: first.period!.from })}` : ''}
              </DrawerDescription>
            </DrawerHeader>
            {ls.map((l, i) => (
              <section key={l.id} data-lesson-section={l.id} className={cn(many && i > 0 && 'mt-5 border-t pt-5')}>
                <LessonDetails l={l} accountId={accountId} own={own} homework={homework} heading={many} seen={skips[i]} onEditDetention={onEditDetention} onAddToLesson={onAddToLesson} onClose={onClose} />
              </section>
            ))}
          </div>
        )}
      </DrawerContent>
    </Drawer>
  )
}
