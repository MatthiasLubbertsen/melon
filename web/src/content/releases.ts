import { ArrowUpToLine, BellRing, CalendarClock, CalendarDays, CalendarPlus, CheckCheck, ClockAlert, LayoutGrid, CalendarRange, CalendarX, Coffee, GraduationCap, Hourglass, Info, Layers, ListChecks, MessageSquareHeart, MoveHorizontal, NotebookPen, Rows3, Pencil, Search, Users, WifiOff, type LucideIcon } from 'lucide-react'

export type Release = {
  /** Stable and unique: what a browser remembers as the last note it showed. */
  id: string
  /** "YYYY-MM-DD", the day it went live. */
  date: string
  icon: LucideIcon
  /** One short sentence, from the user's point of view. */
  nl: string
  en: string
}

/**
 * What changed in Melon, newest first. Add a line at the top when a change
 * is worth telling people about; it shows once, after they next open Melon.
 */
export const releases: Release[] = [
  {
    id: 'week-day-toggle',
    date: '2026-12-08',
    icon: CalendarDays,
    nl: 'Wissel tussen een week en een dag, op je telefoon en op je computer.',
    en: 'Switch between the week and a single day, on your phone and your computer.',
  },
  {
    id: 'ntfy-notifications',
    date: '2026-12-08',
    icon: BellRing,
    nl: 'Krijg een melding op je telefoon bij uitval, wijzigingen of je volgende lokaal.',
    en: 'Get a notification on your phone for cancellations, changes or your next room.',
  },
  {
    id: 'compact-lesson-cards',
    date: '2026-12-06',
    icon: Rows3,
    nl: 'Je rooster ziet er gelijker uit en wijzigingen zie je direct op het lesblokje.',
    en: 'Your timetable looks more even, and changes show right on the lesson card.',
  },
  {
    id: 'swipe-week-strip',
    date: '2026-12-06',
    icon: MoveHorizontal,
    nl: 'Veeg over de rij met dagen om naar de volgende of vorige week te gaan.',
    en: 'Swipe the row of days to go to the next or previous week.',
  },
  {
    id: 'choice-slot-options',
    date: '2026-12-06',
    icon: ListChecks,
    nl: 'Bij een keuze-uur zie je nu uit welke lessen je kunt kiezen.',
    en: 'An elective slot now shows which lessons you can choose from.',
  },
  {
    id: 'add-to-lesson',
    date: '2026-12-06',
    icon: CalendarPlus,
    nl: 'Voeg een SO of afspraak toe vanuit een les, met dag, uur en vak al ingevuld.',
    en: 'Add a quiz or appointment straight from a lesson, with day, period and subject filled in.',
  },
  {
    id: 'feedback-read-edit',
    date: '2026-12-06',
    icon: CheckCheck,
    nl: 'In je feedback zie je nu wanneer we je bericht lazen, en kun je berichten bewerken.',
    en: 'Your feedback now shows when we read your message, and you can edit messages.',
  },
  {
    id: 'works-offline',
    date: '2026-12-05',
    icon: WifiOff,
    nl: 'Melon opent nu ook als er even geen verbinding is, met je laatst geladen rooster.',
    en: 'Melon now opens even without a connection, with the last schedule you loaded.',
  },
  {
    id: 'teacher-classes',
    date: '2026-12-04',
    icon: Users,
    nl: 'Docenten zien nu welke klas er komt, en kunnen klassen een eigen naam geven.',
    en: 'Teachers now see which class is coming, and can give classes their own name.',
  },
  {
    id: 'appointments-with-label',
    date: '2026-12-03',
    icon: CalendarClock,
    nl: 'Met de plus voeg je nu een eigen afspraak toe met een label, zoals SO, herkansing of nakomen.',
    en: 'The plus button now adds your own appointment with a label, like quiz, resit or detention.',
  },
  {
    id: 'homework-overdue-and-done',
    date: '2026-11-30',
    icon: ClockAlert,
    nl: 'In je huiswerklijst zie je nu ook wat te laat is en wat je al af hebt.',
    en: 'Your homework list now also shows what is overdue and what you already finished.',
  },
  {
    id: 'pages-open-at-top',
    date: '2026-11-30',
    icon: ArrowUpToLine,
    nl: 'Instellingen openen weer bovenaan, ook als je ver in je rooster had gescrold.',
    en: 'Settings open at the top again, even when you had scrolled far down your schedule.',
  },
  {
    id: 'week-grid-row-heights',
    date: '2026-11-30',
    icon: LayoutGrid,
    nl: 'Je weekrooster is compacter: één volle les maakt niet meer elk uur hoog.',
    en: 'Your week is more compact: one busy lesson no longer makes every hour tall.',
  },
  {
    id: 'search-tests',
    date: '2026-11-26',
    icon: GraduationCap,
    nl: 'Zoek je volgende toets: typ "volgende toets wiskunde".',
    en: 'Find your next test: type "next maths test".',
  },
  {
    id: 'schedule-search',
    date: '2026-11-26',
    icon: Search,
    nl: 'Zoek in je rooster: typ "volgende les economie" of "huiswerk wiskunde morgen".',
    en: 'Search your schedule: type "next economics lesson" or "maths homework tomorrow".',
  },
  {
    id: 'detention-edit',
    date: '2026-11-23',
    icon: Pencil,
    nl: 'Nakomen aanpassen kan nu: tik erop in je rooster en kies Aanpassen.',
    en: 'You can now edit detention: tap it on your schedule and choose Edit.',
  },
  {
    id: 'homework-checklists',
    date: '2026-11-23',
    icon: ListChecks,
    nl: 'Huiswerk met een afvinklijstje heeft geen dubbele vinkjes meer.',
    en: 'Homework with its own checklist no longer shows a second checkbox.',
  },
  {
    id: 'detentions',
    date: '2026-11-23',
    icon: Hourglass,
    nl: 'Moet je nakomen? Zet het in je rooster met de plusknop.',
    en: 'Got detention? Add it to your schedule with the plus button.',
  },
  {
    id: 'homework',
    date: '2026-11-23',
    icon: NotebookPen,
    nl: 'Zet huiswerk en je weekplanning bij je lessen. Verschuift of vervalt een les, dan gaat huiswerk mee.',
    en: 'Add homework and week plans to your lessons. If a lesson moves or drops out, homework comes along.',
  },
  {
    id: 'keep-day',
    date: '2026-11-19',
    icon: CalendarClock,
    nl: 'Wissel je van kind of account, dan blijf je op dezelfde dag staan.',
    en: 'Switching child or account now keeps you on the same day.',
  },
  {
    id: 'dropped-lesson-named',
    date: '2026-11-20',
    icon: CalendarX,
    nl: 'Valt een les uit waarvoor je was ingeschreven, dan zie je nu welk vak het was.',
    en: 'When a lesson you signed up for is cancelled, you now see which subject it was.',
  },
  {
    id: 'week-grid-tighter',
    date: '2026-11-19',
    icon: CalendarRange,
    nl: 'De weekweergave is compacter, zodat je hele week in één keer op je scherm past.',
    en: 'The week view is more compact, so your whole week fits on your screen at once.',
  },
  {
    id: 'parents',
    date: '2026-11-19',
    icon: Users,
    nl: 'Ouders zien nu het rooster van elk kind, met een eigen account per kind.',
    en: 'Parents now see each child’s schedule, with an account per child.',
  },
  {
    id: 'feedback',
    date: '2026-11-19',
    icon: MessageSquareHeart,
    nl: 'Mis je iets of werkt iets niet? Laat het weten met de knop rechtsonder.',
    en: 'Missing something or found a bug? Tell us with the button at the bottom right.',
  },
  {
    id: 'breaks',
    date: '2026-11-18',
    icon: Coffee,
    nl: 'Pauzes en tussenuren staan nu gewoon in je rooster.',
    en: 'Breaks and free periods now show up in your schedule.',
  },
  {
    id: 'about-page',
    date: '2026-11-18',
    icon: Info,
    nl: 'Op de pagina Over Melon lees je hoe Melon werkt en wat het met je gegevens doet.',
    en: 'The About Melon page explains how Melon works and what it does with your data.',
  },
  {
    id: 'overlap-cards',
    date: '2026-11-15',
    icon: Layers,
    nl: 'Lessen die tegelijk vallen staan samen in één kaart.',
    en: 'Lessons at the same time are grouped into one card.',
  },
]
