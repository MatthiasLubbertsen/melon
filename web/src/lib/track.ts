// Reports what the app shows, and a few choices only the browser sees, to
// Melon's own statistics (POST /api/app/track). Nothing leaves Melon, no
// cookie is set and nothing names the person: a visit is a random id kept in
// sessionStorage, which the browser forgets when the tab closes. The server
// ignores crawlers, Do Not Track and the admin dashboard.

export type Page = 'welcome' | 'schedule' | 'settings' | 'docs' | 'info' | 'consent'
export type ThemeChoice = 'dark' | 'light' | 'system'

/** A visit ends after this long without the page being in view. */
const IDLE_MS = 30 * 60 * 1000
const KEY = 'melon.visit'

type Visit = { id: string; last: number; ms: number }

let visit: Visit | null = null
let page: Page | null = null
/** When the page last came into view, or null while it is hidden. */
let shownAt: number | null = null
let started = false

function send(body: Record<string, unknown>) {
  try {
    void fetch('/api/app/track', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true }).catch(() => {})
  } catch {
    /* statistics are never worth an error */
  }
}

function load(): Visit | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Visit | null
    return v && typeof v.id === 'string' && Date.now() - v.last < IDLE_MS ? v : null
  } catch {
    return null
  }
}

function save() {
  try {
    if (visit) sessionStorage.setItem(KEY, JSON.stringify(visit))
  } catch {
    /* private mode */
  }
}

const id = () => (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`)

/** Seconds this visit has had its page in view. */
function seconds(): number {
  if (!visit) return 0
  return Math.round((visit.ms + (shownAt ? Date.now() - shownAt : 0)) / 1000)
}

/** Where the visit came from: a ?ref= or ?utm_source= in the address (a poster, a newsletter), else the referring site. */
/** Opened as an installed web app (a PWA on the home screen or desktop) and not in a browser tab. */
function installed(): boolean {
  try {
    if (['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'].some((m) => matchMedia(`(display-mode: ${m})`).matches)) return true
    // iOS Safari's home screen apps, and Android's trusted web activities.
    return (navigator as Navigator & { standalone?: boolean }).standalone === true || document.referrer.startsWith('android-app://')
  } catch {
    return false
  }
}

/** Set when a push notification's link opened Melon, until a visit has used it. */
let fromPush = false

/**
 * Counts a push notification's link (?push=kind) and takes the mark off the
 * address, so a refresh or a shared link does not count again. Runs before
 * the app starts, because opening a lesson tidies the address too.
 */
export function trackPush() {
  const url = new URL(location.href)
  const kind = url.searchParams.get('push')
  if (!kind) return
  url.searchParams.delete('push')
  history.replaceState(history.state, '', url)
  fromPush = true
  send({ type: 'event', event: 'push_open', detail: kind })
}

function referrer(): string {
  if (fromPush) {
    fromPush = false
    return 'ntfy'
  }
  const q = new URLSearchParams(location.search)
  return q.get('ref') || q.get('utm_source') || document.referrer || ''
}

function leave() {
  if (shownAt && visit) {
    visit.ms += Date.now() - shownAt
    visit.last = Date.now()
    shownAt = null
    save()
  }
  if (visit) send({ type: 'ping', visit: visit.id, secs: seconds() })
}

function listen() {
  if (started) return
  started = true
  shownAt = document.visibilityState === 'visible' ? Date.now() : null
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') return leave()
    // Back after a long time away is a new visit to the same page.
    const away = visit ? Date.now() - visit.last : 0
    shownAt = Date.now()
    if (visit && away > IDLE_MS && page) view(page, true)
  })
  window.addEventListener('pagehide', leave)
}

function view(p: Page, fresh = false) {
  const now = Date.now()
  const first = fresh || !visit || now - visit.last > IDLE_MS
  if (first) {
    visit = { id: id(), last: now, ms: 0 }
    if (document.visibilityState === 'visible') shownAt = now
  }
  const v = visit!
  v.last = now
  save()
  page = p
  send({ type: 'view', visit: v.id, page: p, secs: seconds(), ...(first ? { new: true, ref: referrer(), touch: navigator.maxTouchPoints > 1, app: installed() } : {}) })
}

/** A screen came into view. */
export function trackPage(p: Page) {
  visit ??= load()
  listen()
  if (p === page && visit && Date.now() - visit.last <= IDLE_MS) return
  view(p)
}

/** Something people did that only the browser knows about. Melon refuses names it does not count. */
export function trackEvent(event: 'theme', detail: ThemeChoice): void
export function trackEvent(event: 'language', detail: 'nl' | 'en'): void
export function trackEvent(event: 'search', detail: 'schedule' | 'people'): void
export function trackEvent(event: 'release', detail: ''): void
export function trackEvent(event: string, detail: string) {
  send({ type: 'event', event, detail })
}
