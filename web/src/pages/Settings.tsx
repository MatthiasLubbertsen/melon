import { useMemo, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { useTheme } from 'next-themes'
import { ArrowLeft, Bell, BellRing, BookOpen, CircleHelp, ShieldCheck, Wrench, CalendarPlus, Eye, Info, KeyRound, Loader2, LogOut, Monitor, Moon, Pencil, Plus, RotateCcw, Search, Sun, Trash2, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Avatar, Chip, ConfirmDialog, CopyField } from '@/components/bits'
import { Collapse } from '@/components/Collapse'
import { ImportPeople } from '@/components/ImportPeople'
import { LinkDialog } from '@/components/LinkForm'
import { PinForm } from '@/components/PinForm'
import { api, type Account, type ApiKey, type Grant, type Notifications, type NotifyKind } from '@/lib/api'
import { useI18n, type Key, type Lang } from '@/lib/i18n'
import { useSession } from '@/lib/session'
import { trackEvent } from '@/lib/track'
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

/** A segmented choice: every option visible, the current one filled. */
function Choice<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; icon?: ReactNode }[]; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-muted p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'flex h-10 items-center justify-center gap-2 rounded-lg text-sm font-medium transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none [&>svg]:size-4',
            o.value === value ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  )
}

function AccountPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { accounts } = useSession()
  const { t } = useI18n()
  if (accounts.length < 2) return null
  return <Choice label={t('accounts')} value={value} onChange={onChange} options={accounts.map((a) => ({ value: a.id, label: a.name.split(' ')[0] }))} />
}

const accountNames = (ids: string[], accounts: Account[]) => ids.map((id) => accounts.find((a) => a.id === id)?.name).filter(Boolean).join(', ')

// ---- Accounts ----

/** Gives an account a name of your own, e.g. to tell a parent's children apart. */
function NicknameDialog({ account, onClose, onSaved }: { account: Account | null; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const { t, error } = useI18n()
  const [value, setValue] = useState(account?.nickname ?? '')
  const save = useMutation({
    mutationFn: () => api.setNickname(account!.id, value.trim()),
    onSuccess: async () => {
      await onSaved()
      toast.success(t('saved'))
      onClose()
    },
    onError: (e) => toast.error(error(e)),
  })
  return (
    <Dialog open={account !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('nicknameTitle')}</DialogTitle>
          <DialogDescription>{t('nicknameHint', { name: account?.zermeloName ?? '' })}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate()
          }}
        >
          <Label htmlFor="nickname" className="sr-only">
            {t('nicknameLabel')}
          </Label>
          <Input id="nickname" value={value} onChange={(e) => setValue(e.target.value)} maxLength={40} placeholder={account?.zermeloName} autoFocus className="h-11 text-base" />
          <Button type="submit" className="h-11" disabled={save.isPending || value.trim() === (account?.nickname ?? '')}>
            {save.isPending && <Loader2 className="animate-spin" />}
            {t('save')}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function AccountsTab() {
  const { t } = useI18n()
  const { session, accounts, reload, swap } = useSession()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [linking, setLinking] = useState(false)
  const [unlinking, setUnlinking] = useState<Account | null>(null)
  const [naming, setNaming] = useState<Account | null>(null)
  const [forgetting, setForgetting] = useState(false)
  const unlink = useMutation({
    mutationFn: (a: Account) => api.unlink(a.id),
    onSuccess: async () => {
      setUnlinking(null)
      qc.invalidateQueries({ queryKey: ['keys'] })
      qc.invalidateQueries({ queryKey: ['grants'] })
      await reload()
    },
  })
  const forget = useMutation({
    mutationFn: api.forget,
    onSuccess: async () => {
      await swap()
      navigate('/')
    },
  })
  return (
    <>
      <Section title={t('accounts')}>
        <ul className="grid grid-cols-1 gap-2">
          {accounts.map((a) => (
            <li key={a.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 rounded-xl border p-3">
              <Avatar name={a.name} className="size-10 text-sm" />
              <div className="grid min-w-0 gap-0.5">
                <span className="truncate font-medium">{a.name}</span>
                {/* What tells accounts apart comes first, so it survives truncation on a phone. */}
                <span className="truncate text-sm text-muted-foreground">
                  {[a.nickname && a.zermeloName, a.parentCode ? t('viaParent') : t(a.role), `${a.school}.zportal.nl`].filter(Boolean).join(' · ')}
                </span>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" size="icon" className="size-10" aria-label={t('nickname')} title={t('nickname')} onClick={() => setNaming(a)}>
                  <Pencil />
                </Button>
                <Button variant="destructive" className="h-10 max-sm:w-10 max-sm:px-0" onClick={() => setUnlinking(a)}>
                  <Unplug />
                  <span className="max-sm:sr-only">{t('unlink')}</span>
                </Button>
              </div>
              {/* Own row: next to the button it does not fit on a phone. */}
              {a.canViewOthers && (
                <Chip tone="honeydew" className="col-span-2 col-start-2 w-fit max-w-full shrink">
                  <Eye className="shrink-0" />
                  <span className="truncate">{t('canViewOthers')}</span>
                </Chip>
              )}
            </li>
          ))}
        </ul>
        <Button variant="outline" className="h-11" onClick={() => setLinking(true)}>
          <Plus />
          {t('linkAnother')}
        </Button>
      </Section>

      <LoginSection />

      {!session.admin && (
        <Section title={t('forgetTitle')} text={t('forgetText')}>
          <Button variant="destructive" className="h-11 w-fit" onClick={() => setForgetting(true)}>
            <Trash2 />
            {t('forgetTitle')}
          </Button>
        </Section>
      )}

      <LinkDialog open={linking} onOpenChange={setLinking} />
      <NicknameDialog key={naming?.id ?? ''} account={naming} onClose={() => setNaming(null)} onSaved={reload} />
      <ConfirmDialog
        open={unlinking !== null}
        onOpenChange={(o) => !o && setUnlinking(null)}
        title={t('unlinkTitle', { name: unlinking?.name ?? '' })}
        text={t('unlinkText')}
        confirmLabel={t('unlink')}
        busy={unlink.isPending}
        onConfirm={() => unlinking && unlink.mutate(unlinking)}
      />
      <ConfirmDialog open={forgetting} onOpenChange={setForgetting} title={t('forgetConfirmTitle')} text={t('forgetText')} confirmLabel={t('forgetConfirm')} busy={forget.isPending} onConfirm={() => forget.mutate()} />
    </>
  )
}

/** Number + PIN: what turns this browser's profile into an account you can open anywhere. */
function LoginSection() {
  const { t } = useI18n()
  const { session, reload, swap } = useSession()
  const navigate = useNavigate()
  const login = session.login
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [leaving, setLeaving] = useState(false)

  const remove = useMutation({
    mutationFn: api.clearPin,
    onSuccess: async () => {
      setRemoving(false)
      await reload()
    },
  })
  const signOut = useMutation({
    mutationFn: api.signOut,
    onSuccess: async () => {
      await swap()
      navigate('/')
    },
  })

  return (
    <Section title={t('loginTitle')} text={login ? undefined : t('loginOff')}>
      {login && (
        <p className="flex items-center gap-3 rounded-xl border p-3 text-sm">
          <KeyRound className="size-5 shrink-0 text-honeydew-ink" />
          <span>{t('loginOn', { number: login.userId })}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant={login ? 'outline' : 'default'} className="h-11" onClick={() => setEditing(true)}>
          <KeyRound />
          {login ? t('pinChange') : t('pinSet')}
        </Button>
        {login && (
          <>
            <Button variant="outline" className="h-11" onClick={() => setLeaving(true)}>
              <LogOut />
              {t('signOut')}
            </Button>
            <Button variant="ghost" className="h-11 text-muted-foreground" onClick={() => setRemoving(true)}>
              {t('loginRemove')}
            </Button>
          </>
        )}
      </div>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="sm:max-w-md">
          <PinForm onSaved={() => setEditing(false)}>
            <DialogHeader>
              <DialogTitle>{login ? t('pinChange') : t('pinSet')}</DialogTitle>
              <DialogDescription>{login ? t('pinChangeNote') : t('loginOff')}</DialogDescription>
            </DialogHeader>
          </PinForm>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={removing} onOpenChange={setRemoving} title={t('loginRemoveTitle')} text={t('loginRemoveText')} confirmLabel={t('loginRemove')} busy={remove.isPending} onConfirm={() => remove.mutate()} />
      <ConfirmDialog open={leaving} onOpenChange={setLeaving} title={t('signOutTitle')} text={t('signOutText', { number: login?.userId ?? '' })} confirmLabel={t('signOut')} busy={signOut.isPending} onConfirm={() => signOut.mutate()} />
    </Section>
  )
}

// ---- Display ----

function LookTab() {
  const { t, lang, setLang } = useI18n()
  const { theme, setTheme } = useTheme()
  return (
    <>
      <Section title={t('language')}>
        <Choice<Lang> label={t('language')} value={lang} onChange={(l) => (setLang(l), trackEvent('language', l))} options={[{ value: 'nl', label: 'Nederlands' }, { value: 'en', label: 'English' }]} />
      </Section>
      <Section title={t('theme')}>
        <Choice
          label={t('theme')}
          value={theme ?? 'system'}
          onChange={(v) => (setTheme(v), trackEvent('theme', v === 'dark' || v === 'light' ? v : 'system'))}
          options={[
            { value: 'system', label: t('themeSystem'), icon: <Monitor /> },
            { value: 'light', label: t('themeLight'), icon: <Sun /> },
            { value: 'dark', label: t('themeDark'), icon: <Moon /> },
          ]}
        />
      </Section>
    </>
  )
}

// ---- Connections: notifications, calendar, API keys, MCP, connected apps ----

const NTFY_APPS = [
  { label: 'Google Play', href: 'https://play.google.com/store/apps/details?id=io.heckel.ntfy' },
  { label: 'App Store', href: 'https://apps.apple.com/app/ntfy/id1625396347' },
  { label: 'F-Droid', href: 'https://f-droid.org/packages/io.heckel.ntfy/' },
]

/** The link that opens the subscription in the ntfy app. */
function ntfyLink(server: string, topic: string) {
  const insecure = server.startsWith('http://')
  return `ntfy://${server.replace(/^https?:\/\//, '')}/${topic}${insecure ? '?secure=false' : ''}`
}

function NotificationsSection() {
  const { t, lang, error } = useI18n()
  const { active, accounts } = useSession()
  const qc = useQueryClient()
  const [accountId, setAccountId] = useState(active!.id)
  const q = useQuery({ queryKey: ['notifications'], queryFn: api.notifications })
  const put = (d: Notifications) => qc.setQueryData(['notifications'], d)
  const onError = (e: unknown) => toast.error(error(e))
  const toggle = useMutation({ mutationFn: (on: boolean) => (on ? api.enableNotifications(accountId, lang) : api.disableNotifications(accountId)), onSuccess: put, onError })
  const kinds = useMutation({ mutationFn: (k: NotifyKind[]) => api.setNotifyKinds(k, lang), onSuccess: put, onError })
  const topic = useMutation({ mutationFn: api.newNotifyTopic, onSuccess: (d) => (put(d), toast.success(t('notifyNewDone'))), onError })
  const test = useMutation({ mutationFn: api.testNotification, onSuccess: () => toast.success(t('notifyTestDone')), onError })
  const n = q.data
  if (!n?.available) return null
  const on = n.accounts.includes(accountId)
  const busy = toggle.isPending || kinds.isPending || topic.isPending
  const setKind = (k: NotifyKind, on: boolean) => kinds.mutate(n.allKinds.filter((x) => (x === k ? on : n.kinds.includes(x))))
  return (
    <Section title={t('notifyTitle')} text={t('notifyText')}>
      <AccountPicker value={accountId} onChange={setAccountId} />
      <Label className="-mt-1 flex min-h-8 items-center justify-between gap-3 text-sm font-normal">
        {t('notifyOn')}
        <Switch checked={on} disabled={busy} onCheckedChange={(on) => toggle.mutate(on)} />
      </Label>
      {on && n.topic && (
        <>
          <div className="grid gap-2">
            <p className="text-sm font-medium">{t('notifyStep1')}</p>
            <div className="flex flex-wrap gap-2">
              {NTFY_APPS.map((a) => (
                <Button key={a.label} variant="outline" className="h-11" render={<a href={a.href} target="_blank" rel="noreferrer" />}>
                  {a.label}
                </Button>
              ))}
            </div>
          </div>
          <div className="grid gap-2">
            <p className="text-sm font-medium">{t('notifyStep2')}</p>
            <div>
              <Button className="h-11" render={<a href={ntfyLink(n.server, n.topic)} />}>
                <Bell />
                {t('notifySubscribe')}
              </Button>
            </div>
            <Collapse icon={<CircleHelp className="size-4 shrink-0 text-muted-foreground" />} title={t('notifyManualTitle')}>
              <div className="grid gap-2 px-3 pt-1 pb-2">
                <p className="text-muted-foreground">{t('notifyManual')}</p>
                <Label className="text-xs text-muted-foreground">{t('notifyServer')}</Label>
                <CopyField value={n.server} />
                <Label className="text-xs text-muted-foreground">{t('notifyTopic')}</Label>
                <CopyField value={n.topic} />
                <p className="text-xs text-muted-foreground">{t('notifySecret')}</p>
              </div>
            </Collapse>
          </div>
          <div className="grid">
            <p className="mb-1 text-sm font-medium">{t('notifyKinds')}</p>
            {accounts.length > 1 && <p className="mb-1 text-xs text-muted-foreground">{t('notifyKindsShared')}</p>}
            {n.allKinds.map((k) => (
              <Label key={k} className="flex items-center justify-between gap-3 py-1.5 text-sm font-normal">
                <span className="grid gap-0.5">
                  <span>{t(`notifyKind_${k}` as Key)}</span>
                  {t(`notifyKindText_${k}` as Key) && <span className="text-xs text-muted-foreground">{t(`notifyKindText_${k}` as Key)}</span>}
                </span>
                <Switch checked={n.kinds.includes(k)} disabled={busy} onCheckedChange={(on) => setKind(k, on)} />
              </Label>
            ))}
            <p className="mt-1 text-xs text-muted-foreground">{t('notifyNight')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button className="h-11" disabled={test.isPending} onClick={() => test.mutate()}>
              {test.isPending ? <Loader2 className="animate-spin" /> : <BellRing />}
              {t('notifyTest')}
            </Button>
            <Button variant="outline" className="h-11" disabled={busy} onClick={() => topic.mutate()}>
              <RotateCcw />
              {t('notifyNew')}
            </Button>
          </div>
        </>
      )}
    </Section>
  )
}

function CalendarSection() {
  const { t } = useI18n()
  const { active } = useSession()
  const qc = useQueryClient()
  const [accountId, setAccountId] = useState(active!.id)
  const cal = useQuery({ queryKey: ['calendar', accountId], queryFn: () => api.calendar(accountId) })
  const set = useMutation({
    mutationFn: (on: boolean) => (on ? api.enableCalendar(accountId) : api.disableCalendar(accountId)),
    onSuccess: (data) => qc.setQueryData(['calendar', accountId], data),
  })
  const enabled = cal.data?.enabled ?? false
  return (
    <Section title={t('calendarTitle')} text={t('calendarText')}>
      <AccountPicker value={accountId} onChange={setAccountId} />
      <Label className="flex min-h-11 items-center justify-between gap-3 text-sm font-normal">
        {t('calendarOn')}
        <Switch checked={enabled} disabled={cal.isPending || set.isPending} onCheckedChange={(on) => set.mutate(on)} />
      </Label>
      {enabled && cal.data?.url && (
        <>
          <CopyField value={cal.data.url} />
          <p className="text-sm text-muted-foreground">{t('calendarSecret')}</p>
          <div className="flex flex-wrap gap-2">
            <Button className="h-11" render={<a href={cal.data.url.replace(/^https?:/, 'webcal:')} />}>
              <CalendarPlus />
              {t('calendarOpen')}
            </Button>
            <Button variant="outline" className="h-11" disabled={set.isPending} onClick={() => set.mutate(true, { onSuccess: () => toast.success(t('calendarNewDone')) })}>
              <RotateCcw />
              {t('calendarNew')}
            </Button>
          </div>
        </>
      )}
    </Section>
  )
}

function KeysSection() {
  const { t, locale } = useI18n()
  const { accounts, session } = useSession()
  const qc = useQueryClient()
  const keys = useQuery({ queryKey: ['keys'], queryFn: api.keys })
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [adminTools, setAdminTools] = useState(false)
  const [created, setCreated] = useState<ApiKey | null>(null)
  const [revoking, setRevoking] = useState<ApiKey | null>(null)

  const open = () => {
    setName('')
    setPicked(accounts.length === 1 ? [accounts[0].id] : [])
    setAdminTools(false)
    setCreated(null)
    setCreating(true)
  }
  const create = useMutation({
    mutationFn: () => api.createKey(name, picked, adminTools),
    onSuccess: (key) => {
      setCreated(key)
      qc.invalidateQueries({ queryKey: ['keys'] })
    },
  })
  const revoke = useMutation({
    mutationFn: (k: ApiKey) => api.deleteKey(k.id),
    onSuccess: () => {
      setRevoking(null)
      qc.invalidateQueries({ queryKey: ['keys'] })
    },
  })
  const date = (iso: string) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(new Date(iso))

  return (
    <Section
      title={t('keysTitle')}
      text={t('keysText')}
      action={
        <Button variant="ghost" className="-mt-1 h-9 shrink-0" render={<Link to="/docs" />}>
          <BookOpen />
          <span className="hidden sm:inline">{t('keysDocs')}</span>
          <span className="sm:hidden">Docs</span>
        </Button>
      }
    >
      {keys.data?.length === 0 && <p className="text-sm text-muted-foreground">{t('noKeys')}</p>}
      <ul className="grid gap-2">
        {keys.data?.map((k) => (
          <li key={k.id} className="flex items-center gap-3 rounded-xl border p-3">
            <KeyRound className="size-5 shrink-0 text-muted-foreground" />
            <div className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate font-medium">{k.name}</span>
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate font-mono text-xs text-muted-foreground">{k.hint}</span>
                {k.admin && (
                  <Chip tone="cantaloupe">
                    <Wrench />
                    {t('adminToolsChip')}
                  </Chip>
                )}
              </span>
              <span className="truncate text-sm text-muted-foreground">
                {accountNames(k.accountIds, accounts) || '–'} · {k.lastUsedAt ? t('lastUsed', { date: date(k.lastUsedAt) }) : t('neverUsed')}
              </span>
            </div>
            <Button variant="destructive" className="h-10 shrink-0" onClick={() => setRevoking(k)}>
              {t('revoke')}
            </Button>
          </li>
        ))}
      </ul>
      <Button variant="outline" className="h-11" onClick={open}>
        <Plus />
        {t('keyNew')}
      </Button>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="sm:max-w-md">
          {created ? (
            <>
              <DialogHeader>
                <DialogTitle>{t('keyCreatedTitle')}</DialogTitle>
                <DialogDescription>{t('keyCreatedText')}</DialogDescription>
              </DialogHeader>
              <CopyField value={created.key ?? ''} />
              <DialogFooter>
                <Button className="h-11" onClick={() => setCreating(false)}>
                  {t('done')}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <form
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault()
                create.mutate()
              }}
            >
              <DialogHeader>
                <DialogTitle>{t('keyNew')}</DialogTitle>
              </DialogHeader>
              <div className="grid gap-1.5">
                <Label htmlFor="key-name">{t('keyName')}</Label>
                <Input id="key-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('keyNamePlaceholder')} maxLength={60} className="h-11 text-base" autoComplete="off" />
              </div>
              <fieldset className="grid gap-1">
                <legend className="mb-1.5 text-sm font-medium">{t('keyAccounts')}</legend>
                {accounts.map((a) => (
                  <Label key={a.id} className="flex min-h-11 items-center gap-3 rounded-lg border px-3 font-normal">
                    <Checkbox checked={picked.includes(a.id)} onCheckedChange={(on) => setPicked((p) => (on ? [...p, a.id] : p.filter((id) => id !== a.id)))} />
                    <span className="truncate">{a.name}</span>
                    <span className="ml-auto truncate text-xs text-muted-foreground">{a.school}</span>
                  </Label>
                ))}
              </fieldset>
              {session.admin && (
                <Label className="flex items-start gap-3 rounded-lg border px-3 py-3 font-normal has-data-checked:border-cantaloupe has-data-checked:bg-cantaloupe-tint/40">
                  <Checkbox className="mt-0.5" checked={adminTools} onCheckedChange={(on) => setAdminTools(on === true)} />
                  <span className="grid gap-0.5 leading-snug">
                    <span className="font-medium">{t('keyAdmin')}</span>
                    <span className="text-sm text-muted-foreground">{t('keyAdminHint')}</span>
                  </span>
                </Label>
              )}
              <DialogFooter>
                <Button type="submit" className="h-11" disabled={!name.trim() || picked.length === 0 || create.isPending}>
                  {create.isPending && <Loader2 className="animate-spin" />}
                  {t('keyCreate')}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={t('revokeKeyTitle', { name: revoking?.name ?? '' })}
        text={t('revokeKeyText')}
        confirmLabel={t('revoke')}
        busy={revoke.isPending}
        onConfirm={() => revoking && revoke.mutate(revoking)}
      />
    </Section>
  )
}

function AppsSection() {
  const { t } = useI18n()
  const { accounts } = useSession()
  const qc = useQueryClient()
  const grants = useQuery({ queryKey: ['grants'], queryFn: api.grants })
  const [revoking, setRevoking] = useState<Grant | null>(null)
  const revoke = useMutation({
    mutationFn: (g: Grant) => api.deleteGrant(g.id),
    onSuccess: () => {
      setRevoking(null)
      qc.invalidateQueries({ queryKey: ['grants'] })
    },
  })
  return (
    <Section title={t('mcpTitle')} text={t('mcpText')}>
      <CopyField value={`${location.origin}/mcp`} />
      <h3 className="mt-2 text-sm font-medium">{t('appsTitle')}</h3>
      {grants.data?.length === 0 && <p className="text-sm text-muted-foreground">{t('noApps')}</p>}
      <ul className="grid gap-2">
        {grants.data?.map((g) => (
          <li key={g.id} className="flex items-center gap-3 rounded-xl border p-3">
            <div className="grid min-w-0 flex-1 gap-0.5">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium">{g.app}</span>
                {g.admin && (
                  <Chip tone="cantaloupe">
                    <Wrench />
                    {t('adminToolsChip')}
                  </Chip>
                )}
              </span>
              <span className="truncate text-sm text-muted-foreground">{accountNames(g.accountIds, accounts) || '–'}</span>
            </div>
            <Button variant="destructive" className="h-10 shrink-0" onClick={() => setRevoking(g)}>
              {t('revoke')}
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={t('revokeAppTitle', { name: revoking?.app ?? '' })}
        text={t('revokeAppText')}
        confirmLabel={t('revoke')}
        busy={revoke.isPending}
        onConfirm={() => revoking && revoke.mutate(revoking)}
      />
    </Section>
  )
}

// ---- Subjects ----

const nameApi = {
  subject: { list: 'subjects', label: 'subjectName', set: api.setSubject, reset: api.resetSubject },
  teacher: { list: 'teachers', label: 'teacherName', set: api.setTeacher, reset: api.resetTeacher },
  group: { list: 'groups', label: 'groupName', set: api.setGroup, reset: api.resetGroup },
} as const

function NameRow({ accountId, kind, code, name, custom }: { accountId: string; kind: keyof typeof nameApi; code: string; name: string; custom: boolean }) {
  const { t } = useI18n()
  const qc = useQueryClient()
  const [value, setValue] = useState(name)
  const k = nameApi[kind]
  const refresh = () => {
    qc.invalidateQueries({ queryKey: [k.list, accountId] })
    qc.invalidateQueries({ queryKey: ['schedule', accountId] })
  }
  const save = useMutation({ mutationFn: () => k.set(accountId, code, value), onSuccess: refresh })
  const reset = useMutation({ mutationFn: () => k.reset(accountId, code), onSuccess: refresh })
  const dirty = value.trim() !== name && value.trim() !== ''
  return (
    <li>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (dirty) save.mutate()
        }}
      >
        <span className={cn('shrink-0 truncate rounded-md bg-muted px-2 py-1 text-center font-mono text-xs', kind === 'group' ? 'w-28' : 'w-14')} title={code}>
          {code}
        </span>
        <Input value={value} onChange={(e) => setValue(e.target.value)} aria-label={`${t(k.label)}: ${code}`} maxLength={kind === 'group' ? 40 : 80} className={cn('h-10 min-w-0 flex-1 text-base', custom && 'border-honeydew')} />
        {dirty ? (
          <Button type="submit" className="h-10 shrink-0" disabled={save.isPending}>
            {t('save')}
          </Button>
        ) : (
          custom && (
            <Button type="button" variant="outline" className="h-10 shrink-0" disabled={reset.isPending} onClick={() => reset.mutate()}>
              {t(kind === 'subject' ? 'reset' : 'remove')}
            </Button>
          )
        )}
      </form>
    </li>
  )
}

function SubjectsSection({ accountId }: { accountId: string }) {
  const { t, lang } = useI18n()
  const qc = useQueryClient()
  const [filter, setFilter] = useState('')
  const [newCode, setNewCode] = useState('')
  const [newName, setNewName] = useState('')
  const subjects = useQuery({ queryKey: ['subjects', accountId, lang], queryFn: () => api.subjects(accountId, lang) })
  const add = useMutation({
    mutationFn: () => api.setSubject(accountId, newCode.trim(), newName.trim()),
    onSuccess: () => {
      setNewCode('')
      setNewName('')
      qc.invalidateQueries({ queryKey: ['subjects', accountId] })
      qc.invalidateQueries({ queryKey: ['schedule', accountId] })
    },
  })
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase()
    const list = (subjects.data ?? []).filter((s) => !f || s.code.includes(f) || s.name.toLowerCase().includes(f))
    // The user's own names first.
    return [...list.filter((s) => s.custom), ...list.filter((s) => !s.custom)]
  }, [subjects.data, filter])
  return (
    <Section title={t('tabSubjects')} text={t('subjectsText')}>
      <form
        className="flex items-end gap-2 rounded-xl border border-dashed p-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (newCode.trim() && newName.trim()) add.mutate()
        }}
      >
        <div className="grid w-24 shrink-0 gap-1.5">
          <Label htmlFor="new-code">{t('subjectCode')}</Label>
          <Input id="new-code" value={newCode} onChange={(e) => setNewCode(e.target.value)} placeholder="wi" maxLength={32} autoCapitalize="none" className="h-10 font-mono text-base" />
        </div>
        <div className="grid min-w-0 flex-1 gap-1.5">
          <Label htmlFor="new-name">{t('keyName')}</Label>
          <Input id="new-name" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Wiskunde" maxLength={80} className="h-10 text-base" />
        </div>
        <Button type="submit" className="h-10 shrink-0" disabled={!newCode.trim() || !newName.trim() || add.isPending} aria-label={t('subjectAdd')}>
          <Plus />
        </Button>
      </form>
      <label className="flex h-11 items-center gap-2 rounded-xl border border-input px-3 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('subjectsFilter')} aria-label={t('subjectsFilter')} className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground" />
      </label>
      <ul className="grid gap-2">
        {shown.map((s) => (
          <NameRow key={`${accountId}:${s.code}:${s.name}`} accountId={accountId} kind="subject" code={s.code} name={s.name} custom={s.custom} />
        ))}
      </ul>
    </Section>
  )
}

function TeachersSection({ accountId }: { accountId: string }) {
  const { t } = useI18n()
  const qc = useQueryClient()
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const teachers = useQuery({ queryKey: ['teachers', accountId], queryFn: () => api.teachers(accountId) })
  const add = useMutation({
    mutationFn: () => api.setTeacher(accountId, code.trim(), name.trim()),
    onSuccess: () => {
      setCode('')
      setName('')
      qc.invalidateQueries({ queryKey: ['teachers', accountId] })
      qc.invalidateQueries({ queryKey: ['schedule', accountId] })
    },
  })
  const shown = useMemo(() => {
    const list = teachers.data ?? []
    return [...list.filter((x) => x.custom), ...list.filter((x) => !x.custom)]
  }, [teachers.data])
  return (
    <Section title={t('teachersTitle')} text={t('teachersText')}>
      <form
        className="flex items-end gap-2 rounded-xl border border-dashed p-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (code.trim() && name.trim()) add.mutate()
        }}
      >
        <div className="grid w-24 shrink-0 gap-1.5">
          <Label htmlFor="teacher-code">{t('subjectCode')}</Label>
          <Input id="teacher-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="dkr" maxLength={32} autoCapitalize="none" className="h-10 font-mono text-base" />
        </div>
        <div className="grid min-w-0 flex-1 gap-1.5">
          <Label htmlFor="teacher-name">{t('keyName')}</Label>
          <Input id="teacher-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('teacherNamePlaceholder')} maxLength={80} className="h-10 text-base" />
        </div>
        <Button type="submit" className="h-10 shrink-0" disabled={!code.trim() || !name.trim() || add.isPending} aria-label={t('save')}>
          <Plus />
        </Button>
      </form>
      {teachers.data?.length === 0 && <p className="text-sm text-muted-foreground">{t('noTeachers')}</p>}
      <ul className="grid gap-2">
        {shown.map((x) => (
          <NameRow key={`${accountId}:${x.code}:${x.name}`} accountId={accountId} kind="teacher" code={x.code} name={x.name} custom={x.custom} />
        ))}
      </ul>
    </Section>
  )
}

function GroupsSection({ accountId }: { accountId: string }) {
  const { t } = useI18n()
  const qc = useQueryClient()
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const groups = useQuery({ queryKey: ['groups', accountId], queryFn: () => api.groups(accountId) })
  const add = useMutation({
    mutationFn: () => api.setGroup(accountId, code.trim(), name.trim()),
    onSuccess: () => {
      setCode('')
      setName('')
      qc.invalidateQueries({ queryKey: ['groups', accountId] })
      qc.invalidateQueries({ queryKey: ['schedule', accountId] })
    },
  })
  return (
    <Section title={t('groupsTitle')} text={t('groupsText')}>
      <form
        className="flex items-end gap-2 rounded-xl border border-dashed p-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (code.trim() && name.trim()) add.mutate()
        }}
      >
        <div className="grid w-36 shrink-0 gap-1.5">
          <Label htmlFor="group-code">{t('subjectCode')}</Label>
          <Input id="group-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="a3.en2.2627" maxLength={64} autoCapitalize="none" className="h-10 font-mono text-base" />
        </div>
        <div className="grid min-w-0 flex-1 gap-1.5">
          <Label htmlFor="group-name">{t('keyName')}</Label>
          <Input id="group-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="TA3B" maxLength={40} className="h-10 text-base" />
        </div>
        <Button type="submit" className="h-10 shrink-0" disabled={!code.trim() || !name.trim() || add.isPending} aria-label={t('save')}>
          <Plus />
        </Button>
      </form>
      {groups.data?.length === 0 && <p className="text-sm text-muted-foreground">{t('noTeachers')}</p>}
      <ul className="grid gap-2">
        {(groups.data ?? []).map((g) => (
          <NameRow key={`${accountId}:${g.code}:${g.name}`} accountId={accountId} kind="group" code={g.code} name={g.name} custom />
        ))}
      </ul>
    </Section>
  )
}

/** Things everyone at a school can add to for everyone else. */
function TogetherTab() {
  const { t } = useI18n()
  const { active } = useSession()
  const [accountId, setAccountId] = useState(active!.id)
  return (
    <>
      <AccountPicker value={accountId} onChange={setAccountId} />
      <Section title={t('shareNamesTitle')} text={t('shareNamesText')}>
        <ImportPeople key={accountId} send={(text) => api.importPeople(accountId, text)} />
      </Section>
    </>
  )
}

function NamesTab() {
  const { active, accounts } = useSession()
  const [accountId, setAccountId] = useState(active!.id)
  // Classes only show on a teacher's schedule, so only teachers name them.
  const teacher = accounts.find((a) => a.id === accountId)?.role === 'employee'
  return (
    <>
      <AccountPicker value={accountId} onChange={setAccountId} />
      {teacher && <GroupsSection key={`g-${accountId}`} accountId={accountId} />}
      <TeachersSection key={`t-${accountId}`} accountId={accountId} />
      <SubjectsSection key={`s-${accountId}`} accountId={accountId} />
    </>
  )
}

export function Settings() {
  const { t } = useI18n()
  const { session } = useSession()
  const [tab, setTab] = useState('accounts')
  return (
    // As wide as the admin dashboard, so the back button stays put when going between the two.
    <div className="mx-auto min-h-dvh w-full max-w-3xl px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] md:px-6">
      <header className="flex h-14 items-center gap-1">
        <Button variant="ghost" size="icon" className="size-11" aria-label={t('back')} render={<Link to="/" />}>
          <ArrowLeft className="size-5" />
        </Button>
        <h1 className="flex-1 text-xl font-semibold">{t('settings')}</h1>
        <Button variant="ghost" size="icon" className="size-11" aria-label={t('about')} title={t('about')} render={<Link to="/info" />}>
          <Info className="size-5" />
        </Button>
        {session.admin && (
          <Button variant="outline" className="h-10" render={<Link to="/admin" />}>
            <ShieldCheck />
            {t('admin')}
          </Button>
        )}
      </header>
      <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="gap-4">
        <TabsList className="h-11 w-full">
          <TabsTrigger value="accounts">{t('tabAccounts')}</TabsTrigger>
          <TabsTrigger value="subjects">{t('tabNames')}</TabsTrigger>
          <TabsTrigger value="together">{t('tabTogether')}</TabsTrigger>
          <TabsTrigger value="connect">{t('tabConnect')}</TabsTrigger>
          <TabsTrigger value="look">{t('tabLook')}</TabsTrigger>
        </TabsList>
        <TabsContent value="accounts" className="grid gap-4">
          <AccountsTab />
        </TabsContent>
        <TabsContent value="subjects" className="grid gap-4">
          <NamesTab />
        </TabsContent>
        <TabsContent value="together" className="grid gap-4">
          <TogetherTab />
        </TabsContent>
        <TabsContent value="connect" className="grid gap-4">
          <NotificationsSection />
          <CalendarSection />
          <KeysSection />
          <AppsSection />
        </TabsContent>
        <TabsContent value="look" className="grid gap-4">
          <LookTab />
        </TabsContent>
      </Tabs>
    </div>
  )
}
