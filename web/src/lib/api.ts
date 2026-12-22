// Thin client for Melon's own API. The web app uses the same public REST API
// as everyone else (with its session cookie), plus /api/app for management.
import { reasonFor, setUnreachable } from './offline'

export type Account = {
  id: string
  school: string
  name: string
  role: 'student' | 'employee' | 'parent' | 'other'
  userCode: string
  canViewOthers: boolean
  /** The name the user gave this account; empty when they did not. */
  nickname: string
  /** The name Zermelo has for the account's person. */
  zermeloName: string
  /** On a child's account linked through a parent: the parent's own code. */
  parentCode?: string
  /** That parent's own name, when Melon knows it. */
  parentName?: string
}

export type ImportResult = { added: number; known: number; skipped: number }

export type Person = { code: string; name: string; type: 'student' | 'employee' }

export type Homework = {
  id: string
  /** Markdown. */
  text: string
  done: boolean
  createdAt: string
  updatedAt: string
  /** The lesson as Melon last saw it; only in the homework list. */
  lesson?: {
    instance: string
    date: string
    start: string
    end: string
    title: string
    subjects: string[]
    /** 'gone' when the lesson disappeared from the schedule. */
    status: 'scheduled' | 'changed' | 'cancelled' | 'gone'
  }
}

export type Lesson = {
  id: string
  /** Stays the same when Zermelo moves the lesson; homework hangs on it. */
  instance: string
  date: string
  start: string
  end: string
  period: { from: number; to: number } | null
  type: string
  title: string
  subjects: { code: string; name: string }[]
  teachers: { code: string; name: string }[]
  locations: string[]
  /** By the name the account gave them, else Zermelo's code. */
  groups: string[]
  /** Zermelo's codes for `groups`, in the same order. */
  groupCodes: string[]
  status: 'scheduled' | 'changed' | 'cancelled'
  changes: ('teacher' | 'location' | 'group' | 'time')[]
  changeNote: string
  /** What a changed lesson was before, per change, e.g. { location: '112' }. */
  previous: Partial<Record<'teacher' | 'location' | 'group' | 'time', string>>
  /** The part of changeNote that the chips with their old values do not say. */
  changeRest: string
  note: string
  /** What kind of appointment a detention is (Nakomen, SO, ...). */
  label?: string
  online: boolean
  onlineUrl?: string
  optional: boolean
  /** Only on the account's own schedule. */
  homework: Homework[]
  /** The link saved for this subject this week (an itslearning plan, say), or ''. */
  weekPlan: string
  /** Only on an open choice slot: the lessons to choose from. Choosing happens in Zermelo. */
  options?: ChoiceOption[]
}

/** One lesson an open choice slot lets the student pick. */
export type ChoiceOption = {
  id: string
  title: string
  start: string
  end: string
  subjects: { code: string; name: string }[]
  teachers: { code: string; name: string }[]
  locations: string[]
  /** Zermelo says no places are left. */
  full: boolean
  /** Whether Zermelo lets the student pick it right now; null when it does not say. */
  canEnroll: boolean | null
}

export type Schedule = {
  person: Person
  from: string
  to: string
  lessons: Lesson[]
  /** Days with shorter lessons than usual, such as when classes have meetings. */
  shortDays: string[]
  summary: { lessons: number; changed: number; cancelled: number }
}

/** An hour the account added itself, such as detention. Times are school-local "15:30". */
export type Detention = { id: string; date: string; start: string; end: string; period: { from: number; to: number } | null; subject: string; title: string; location: string; label: string }
export type DetentionInput = Omit<Detention, 'id'>

export type Announcement = { id: string; title: string; text: string; start: string; end: string }
export type SubjectEntry = { code: string; name: string; defaultName: string; custom: boolean }
export type TeacherEntry = { code: string; name: string; custom: boolean }
export type GroupEntry = { code: string; name: string }
export type ApiKey = { id: string; name: string; hint: string; accountIds: string[]; createdAt: string; lastUsedAt: string | null; admin: boolean; key?: string }
export type Grant = { id: string; app: string; accountIds: string[]; createdAt: string; lastUsedAt: string | null; admin: boolean }
export type Calendar = { enabled: boolean; url?: string }
export type NotifyKind = 'cancelled' | 'changed' | 'next' | 'break' | 'announcements' | 'feedback'
/** Push notifications through ntfy. The topic is a secret: whoever knows it reads along. */
export type Notifications = { available: boolean; enabled: boolean; accounts: string[]; server: string; topic?: string; kinds: NotifyKind[]; allKinds: NotifyKind[] }
/** How this profile signs in on other devices: a Zermelo user number, plus a PIN the server keeps. */
export type Login = { userId: string; school: string }
export type Session = {
  demo: boolean
  version: string
  defaultSchool: string
  accounts: Account[]
  login: Login | null
  /** This profile may open /admin. */
  admin: boolean
  /** An admin is looking at Melon as this profile. */
  impersonating: boolean
  /** The last release note this profile was shown: null if it never recorded one, '' if it has nothing to catch up on. */
  releasesSeen: string | null
  /** Client side only: set when this is the copy saved on this device because Melon could not be reached (ms it was saved). */
  cachedAt?: number
}

// ---- admin ----

export type AdminStats = {
  profiles: number
  profilesNew7d: number
  withPin: number
  lockedPins: number
  accounts: number
  students: number
  staffProfiles: number
  parentProfiles: number
  staff: number
  parents: number
  schools: number
  active1d: number
  active7d: number
  active30d: number
  sessions: number
  apiKeys: number
  oauthApps: number
  calendars: number
  subjectNames: number
  teacherNames: number
}
export type UsageChannel = 'session' | 'api_key' | 'oauth' | 'calendar' | 'admin'
export type Usage = { day: string; channel: UsageChannel; requests: number; lessons: number }
export type SchoolStat = { school: string; profiles: number; accounts: number; students: number; staff: number; teacherNames: number; homework: number; detentions: number }
export type PlannerStats = {
  homework: number
  homeworkDone: number
  homeworkOverdue: number
  homeworkGone: number
  homeworkChecklists: number
  homeworkNew7d: number
  homeworkAccounts: number
  weekPlans: number
  detentions: number
  detentionsUpcoming: number
  detentionsNew7d: number
  detentionAccounts: number
  detentionMinutes: number
  /** Monday first. */
  detentionsByWeekday: number[]
}
export type Planner = {
  stats: PlannerStats
  subjects: { code: string; name: string; homework: number; homeworkDone: number; detentions: number }[]
  days: { day: string; homework: number; detentions: number }[]
}
export type AdminOverview = {
  signups: { day: string; count: number; deleted: number }[]
  activity: { days: { day: string; users: number }[]; heat: number[][] }
  stats: AdminStats
  totals: { requests: number; lessons: number }
  since: string
  today: string
  usage: Usage[]
  schools: SchoolStat[]
  unreadFeedback: number
  planner: Planner
}
export type SchoolPlace = { id: string; name: string; municipality: string; province: string; lat: number; lon: number }
export type Labelled = { key: string; n: number }
export type AdminAnalytics = {
  since: string
  today: string
  totals: { views: number; visits: number; pages: number; avgSecs: number; medianSecs: number }
  series: { day: string; views: number; visits: number }[]
  /** Profiles that opened Melon, per day. Reaches back further than visits. */
  profileDays: { day: string; users: number }[]
  pages: Labelled[]
  /** "" is direct, "~" is everything that did not make the list. */
  referrers: Labelled[]
  devices: Labelled[]
  /** "app" is an installed web app, "browser" a tab, "" a visit from before this was counted. */
  displays: Labelled[]
  browsers: Labelled[]
  systems: Labelled[]
  /** Visits per length bar, shortest first. */
  lengths: number[]
  events: { name: string; total: number; details: Labelled[]; days: number[] }[]
  /** Push notifications. Demo accounts are left out of `use` and `kinds`. */
  notify: {
    available: boolean
    use: { profiles: number; profilesOn: number; active: number; activeOn: number; accounts: number; accountsOn: number }
    /** Profiles with notifications on that want each kind. */
    kinds: Labelled[]
    /** Last 30 days, as are failed, sentKinds and days. */
    sent: number
    failed: number
    sentKinds: Labelled[]
    days: { day: string; sent: number; failed: number; opened: number }[]
    /** Times someone came to Melon through a notification's link, last 30 days. */
    opened: number
    openedKinds: Labelled[]
    /** Everything sent since counting began, on this day ('' for never). */
    total: number
    since: string
  }
  /** Weekday (Monday first) by hour, last 4 weeks. */
  heat: { profiles: number[][]; visits: number[][]; views: number[][] }
  /** Per school: its profiles, those that opened Melon in the last 30 days, and where it is. */
  schools: { school: string; profiles: number; active: number; places: SchoolPlace[] }[]
  /** Unix seconds of the first counted view, 0 when there is none. */
  countingSince: number
  retentionDays: number
}
export type FeedbackKind = 'idea' | 'bug'
export type FeedbackSummary = {
  id: string
  kind: FeedbackKind
  status: 'open' | 'closed'
  page: string
  createdAt: string
  updatedAt: string
  preview: string
  unread: boolean
  messages: number
  /** Admin views only. */
  profileId?: string
  profileName?: string
  /** The linked account that was open when it was sent. */
  accountName?: string
}
export type FeedbackMessage = {
  id: number
  fromAdmin: boolean
  body: string
  at: string
  /** When the text was last changed; absent when never. */
  editedAt?: string
  /** Written by the one asking, who may edit it. */
  mine: boolean
}
/** How far one side has read: the last message it saw, and when it last opened the thread. */
export type ReadReceipt = { lastMessage: number; at: string | null }
export type FeedbackThread = { thread: FeedbackSummary; messages: FeedbackMessage[]; read: { user: ReadReceipt; admin: ReadReceipt } }
/** What deleting a message answers: the rest of the thread, or deleted when it was the first message and took the thread with it. */
export type FeedbackAfterDelete = FeedbackThread | { deleted: true }
export type AdminAccount = Account & { calendar: boolean; createdAt: string; tokenExpires: string | null }
export type AdminProfile = { id: string; createdAt: string; lastSeenAt: string | null; login: Login | null; accounts: AdminAccount[]; keys: number; admin: boolean; self: boolean; pin: boolean }
export type AdminProfileDetail = {
  profile: AdminProfile
  pinLock: { fails: number; lockedUntil: string | null } | null
  sessions: number
  keys: ApiKey[]
  grants: Grant[]
  names: { subjects: number; teachers: number }
}
export type AdminSubject = { code: string; nl: string; en: string; builtinNl: string; builtinEn: string; global: boolean }
export type Suggestion = { school?: string; code: string; name: string; profiles: number; schools?: string[]; current: string }
export type AccountCheck = {
  account: Account
  profileId: string
  tokenWorks: boolean
  problem?: string
  tokenExpires: string | null
  zermeloUser?: string
  zermeloName?: string
  sameUser: boolean
  canListUsers: boolean
  usersVisible: number
  storedAsWide: boolean
  checkedAt: string
}
export type LogEntry = {
  id: number
  at: string
  admin: string
  adminName: string
  action: string
  target: string
  detail: string
  /** What target is, so the dashboard can link to it. */
  targetKind: 'profile' | 'feedback' | 'subject' | 'teacher'
  /** The person, or who sent the feedback; empty when unknown. */
  targetName: string
  /** The profile or feedback no longer exists. */
  targetGone: boolean
}
export type Meta = {
  fetchedAt?: string
  stale?: boolean
  /** Set when the service worker answered with its last saved copy because the server was unreachable: when it saved it (ms). */
  cachedAt?: number
}

export class ApiError extends Error {
  code: string
  status: number
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<{ data: T; meta: Meta }> {
  let res: Response
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    setUnreachable('internet')
    throw new ApiError(0, 'offline', 'offline')
  }
  if (res.status === 204) {
    setUnreachable(null)
    return { data: undefined as T, meta: {} }
  }
  const json = await res.json().catch(() => null)
  const cachedAt = Number(res.headers.get('X-Melon-Cached-At'))
  const outage = res.headers.get('X-Melon-Outage')
  setUnreachable(outage || cachedAt > 0 ? reasonFor(outage) : null)
  if (!res.ok || !json) {
    throw new ApiError(res.status, json?.error?.code ?? 'internal_error', json?.error?.message ?? res.statusText)
  }
  return { data: json.data as T, meta: { ...json.meta, ...(cachedAt > 0 && { cachedAt }) } }
}

const data = <T,>(p: Promise<{ data: T }>) => p.then((r) => r.data)
const qs = (params: Record<string, string | boolean | undefined>) => {
  const u = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '' && v !== false) u.set(k, String(v))
  const s = u.toString()
  return s ? `?${s}` : ''
}

export const api = {
  session: () => request<Session>('GET', '/api/app/session').then((r) => (r.meta.cachedAt ? { ...r.data, cachedAt: r.meta.cachedAt } : r.data)),
  forget: () => data(request<void>('DELETE', '/api/app/session')),
  signIn: (userId: string, pin: string) => data(request<Session>('POST', '/api/app/login', { userId, pin })),
  signOut: () => data(request<void>('POST', '/api/app/logout', {})),
  setPin: (accountId: string, pin: string) => data(request<Login>('PUT', '/api/app/pin', { accountId, pin })),
  clearPin: () => data(request<void>('DELETE', '/api/app/pin')),
  releasesSeen: (id: string) => data(request<void>('PUT', '/api/app/releases/seen', { id })),
  link: (body: { school: string; code?: string; token?: string }) => data(request<Account>('POST', '/api/app/accounts', body)),
  demo: () => data(request<Account[]>('POST', '/api/app/demo', {})),
  unlink: (id: string) => data(request<void>('DELETE', `/api/app/accounts/${id}`)),
  setNickname: (id: string, nickname: string) => data(request<Account>('PUT', `/api/app/accounts/${id}/nickname`, { nickname })),

  schedule: (account: string, p: { week: string; person?: string; lang: string; fresh?: boolean }) =>
    request<Schedule>('GET', `/api/v1/accounts/${account}/schedule${qs(p)}`),
  people: (account: string, q: string) => data(request<Person[]>('GET', `/api/v1/accounts/${account}/people${qs({ q })}`)),
  announcements: (account: string) => data(request<Announcement[]>('GET', `/api/v1/accounts/${account}/announcements`)),
  subjects: (account: string, lang: string) => data(request<SubjectEntry[]>('GET', `/api/v1/accounts/${account}/subjects${qs({ lang })}`)),
  setSubject: (account: string, code: string, name: string) =>
    data(request<SubjectEntry>('PUT', `/api/v1/accounts/${account}/subjects/${encodeURIComponent(code)}`, { name })),
  resetSubject: (account: string, code: string) =>
    data(request<void>('DELETE', `/api/v1/accounts/${account}/subjects/${encodeURIComponent(code)}`)),

  importPeople: (account: string, text: string) =>
    data(request<ImportResult>('POST', `/api/v1/accounts/${account}/people/import`, { text })),
  teachers: (account: string) => data(request<TeacherEntry[]>('GET', `/api/v1/accounts/${account}/teachers`)),
  setTeacher: (account: string, code: string, name: string) =>
    data(request<TeacherEntry>('PUT', `/api/v1/accounts/${account}/teachers/${encodeURIComponent(code)}`, { name })),
  resetTeacher: (account: string, code: string) =>
    data(request<void>('DELETE', `/api/v1/accounts/${account}/teachers/${encodeURIComponent(code)}`)),
  groups: (account: string) => data(request<GroupEntry[]>('GET', `/api/v1/accounts/${account}/groups`)),
  setGroup: (account: string, code: string, name: string) =>
    data(request<GroupEntry>('PUT', `/api/v1/accounts/${account}/groups/${encodeURIComponent(code)}`, { name })),
  resetGroup: (account: string, code: string) => data(request<void>('DELETE', `/api/v1/accounts/${account}/groups/${encodeURIComponent(code)}`)),

  detentions: (account: string, p: { from: string; to: string }) => data(request<Detention[]>('GET', `/api/v1/accounts/${account}/detentions${qs(p)}`)),
  updateDetention: (account: string, id: string, body: DetentionInput) =>
    data(request<Detention>('PUT', `/api/v1/accounts/${account}/detentions/${encodeURIComponent(id)}`, body)),
  addDetention: (account: string, body: DetentionInput) => data(request<Detention>('POST', `/api/v1/accounts/${account}/detentions`, body)),
  deleteDetention: (account: string, id: string) => data(request<void>('DELETE', `/api/v1/accounts/${account}/detentions/${encodeURIComponent(id)}`)),
  homework: {
    list: (account: string) => data(request<Homework[]>('GET', `/api/v1/accounts/${account}/homework`)),
    add: (account: string, lesson: Lesson, text: string) => data(request<Homework>('POST', `/api/v1/accounts/${account}/homework`, { lesson: lesson.id, date: lesson.date, text })),
    update: (account: string, id: string, change: { text?: string; done?: boolean; moveTo?: string; date?: string }) =>
      data(request<Homework>('PATCH', `/api/v1/accounts/${account}/homework/${id}`, change)),
    remove: (account: string, id: string) => data(request<void>('DELETE', `/api/v1/accounts/${account}/homework/${id}`)),
  },

  setWeekPlan: (account: string, subject: string, week: string, url: string) =>
    data(request<{ subject: string; week: string; url: string }>('PUT', `/api/v1/accounts/${account}/plans/${encodeURIComponent(subject)}/${week}`, { url })),
  deleteWeekPlan: (account: string, subject: string, week: string) => data(request<void>('DELETE', `/api/v1/accounts/${account}/plans/${encodeURIComponent(subject)}/${week}`)),

  calendar: (account: string) => data(request<Calendar>('GET', `/api/app/accounts/${account}/calendar`)),
  enableCalendar: (account: string) => data(request<Calendar>('POST', `/api/app/accounts/${account}/calendar`, {})),
  disableCalendar: (account: string) => data(request<Calendar>('DELETE', `/api/app/accounts/${account}/calendar`)),

  notifications: () => data(request<Notifications>('GET', '/api/app/notifications')),
  enableNotifications: (account: string, lang: string) => data(request<Notifications>('POST', `/api/app/accounts/${account}/notifications`, { lang })),
  disableNotifications: (account: string) => data(request<Notifications>('DELETE', `/api/app/accounts/${account}/notifications`)),
  /** Changes the kinds, for every account that has notifications on. */
  setNotifyKinds: (kinds: NotifyKind[], lang: string) => data(request<Notifications>('PUT', '/api/app/notifications', { kinds, lang })),
  newNotifyTopic: () => data(request<Notifications>('POST', '/api/app/notifications/topic', {})),
  testNotification: () => data(request<void>('POST', '/api/app/notifications/test', {})),

  keys: () => data(request<ApiKey[]>('GET', '/api/app/keys')),
  createKey: (name: string, accountIds: string[], admin = false) => data(request<ApiKey>('POST', '/api/app/keys', { name, accountIds, admin })),
  deleteKey: (id: string) => data(request<void>('DELETE', `/api/app/keys/${id}`)),

  grants: () => data(request<Grant[]>('GET', '/api/app/grants')),
  deleteGrant: (id: string) => data(request<void>('DELETE', `/api/app/grants/${id}`)),

  feedback: {
    list: () => data(request<FeedbackSummary[]>('GET', '/api/app/feedback')),
    get: (id: string) => data(request<FeedbackThread>('GET', `/api/app/feedback/${id}`)),
    create: (kind: FeedbackKind, text: string, page: string, account?: string) => data(request<FeedbackThread>('POST', '/api/app/feedback', { kind, text, page, account })),
    reply: (id: string, text: string) => data(request<FeedbackThread>('POST', `/api/app/feedback/${id}/messages`, { text })),
    edit: (id: string, msg: number, text: string) => data(request<FeedbackThread>('PATCH', `/api/app/feedback/${id}/messages/${msg}`, { text })),
    remove: (id: string, msg: number) => data(request<FeedbackAfterDelete>('DELETE', `/api/app/feedback/${id}/messages/${msg}`)),
  },

  admin: {
    analytics: () => data(request<AdminAnalytics>('GET', '/api/app/admin/analytics')),
    places: (q: string) => data(request<SchoolPlace[]>('GET', `/api/app/admin/places${qs({ q })}`)),
    setSchoolPlaces: (school: string, places: string[]) => data(request<SchoolPlace[]>('PUT', `/api/app/admin/schools/${encodeURIComponent(school)}/places`, { places })),
    overview: (lang?: string) => data(request<AdminOverview>('GET', `/api/app/admin/overview${qs({ lang })}`)),
    feedback: (status?: 'open' | 'closed') => data(request<FeedbackSummary[]>('GET', `/api/app/admin/feedback${qs({ status })}`)),
    feedbackThread: (id: string) => data(request<FeedbackThread>('GET', `/api/app/admin/feedback/${id}`)),
    feedbackReply: (id: string, text: string) => data(request<FeedbackThread>('POST', `/api/app/admin/feedback/${id}/messages`, { text })),
    feedbackEdit: (id: string, msg: number, text: string) => data(request<FeedbackThread>('PATCH', `/api/app/admin/feedback/${id}/messages/${msg}`, { text })),
    feedbackRemove: (id: string, msg: number) => data(request<FeedbackAfterDelete>('DELETE', `/api/app/admin/feedback/${id}/messages/${msg}`)),
    feedbackStatus: (id: string, status: 'open' | 'closed') => data(request<FeedbackThread>('PUT', `/api/app/admin/feedback/${id}`, { status })),
    profiles: (q: string, pin?: 'yes' | 'no') => data(request<AdminProfile[]>('GET', `/api/app/admin/profiles${qs({ q, pin })}`)),
    profile: (id: string) => data(request<AdminProfileDetail>('GET', `/api/app/admin/profiles/${id}`)),
    deleteProfile: (id: string) => data(request<void>('DELETE', `/api/app/admin/profiles/${id}`)),
    impersonate: (id: string) => data(request<Session>('POST', `/api/app/admin/profiles/${id}/impersonate`, {})),
    stop: () => data(request<Session>('POST', '/api/app/admin/stop', {})),
    setPin: (id: string, accountId: string, pin: string) => data(request<Login>('PUT', `/api/app/admin/profiles/${id}/pin`, { accountId, pin })),
    clearPin: (id: string) => data(request<void>('DELETE', `/api/app/admin/profiles/${id}/pin`)),
    unlock: (id: string) => data(request<void>('POST', `/api/app/admin/profiles/${id}/unlock`, {})),
    signOut: (id: string) => data(request<void>('DELETE', `/api/app/admin/profiles/${id}/sessions`)),
    zermeloToken: (accountId: string) => data(request<{ token: string; school: string; expiresAt: string | null }>('GET', `/api/app/admin/accounts/${accountId}/token`)),
    checkAccount: (accountId: string) => data(request<AccountCheck>('POST', `/api/app/admin/accounts/${accountId}/check`, {})),
    deleteKey: (id: string) => data(request<void>('DELETE', `/api/app/admin/keys/${id}`)),
    subjects: () => data(request<AdminSubject[]>('GET', '/api/app/admin/subjects')),
    setSubject: (code: string, nl: string, en: string) => data(request<unknown>('PUT', `/api/app/admin/subjects/${encodeURIComponent(code)}`, { nl, en })),
    resetSubject: (code: string) => data(request<void>('DELETE', `/api/app/admin/subjects/${encodeURIComponent(code)}`)),
    importPeople: (school: string, text: string) => data(request<ImportResult>('POST', '/api/app/admin/people/import', { school, text })),
    teachers: (school: string) => data(request<{ code: string; name: string }[]>('GET', `/api/app/admin/teachers${qs({ school })}`)),
    setTeacher: (school: string, code: string, name: string) =>
      data(request<unknown>('PUT', `/api/app/admin/teachers/${encodeURIComponent(school)}/${encodeURIComponent(code)}`, { name })),
    resetTeacher: (school: string, code: string) => data(request<void>('DELETE', `/api/app/admin/teachers/${encodeURIComponent(school)}/${encodeURIComponent(code)}`)),
    suggestions: () => data(request<{ subjects: Suggestion[]; teachers: Suggestion[] }>('GET', '/api/app/admin/suggestions')),
    log: () => data(request<LogEntry[]>('GET', '/api/app/admin/log')),
  },

  oauthRequest: (clientId: string, redirectUri: string) =>
    data(request<{ app: string; returnsTo: string }>('GET', `/api/app/oauth/request${qs({ client_id: clientId, redirect_uri: redirectUri })}`)),
  oauthApprove: (body: Record<string, unknown>) => data(request<{ redirect: string }>('POST', '/api/app/oauth/approve', body)),
}
