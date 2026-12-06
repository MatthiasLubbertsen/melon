import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router-dom'
import { ArrowLeft, Bug, Check, CheckCheck, Lightbulb, Loader2, MessageSquareHeart, MoreHorizontal, Pencil, Send, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Chip } from '@/components/bits'
import { api, type FeedbackAfterDelete, type FeedbackKind, type FeedbackThread, type FeedbackSummary } from '@/lib/api'
import { formatTime } from '@/lib/dates'
import { GROUP_GAP_MS, linkify, shortLinkLabel } from '@/lib/linkify'
import { useI18n } from '@/lib/i18n'
import { useSession } from '@/lib/session'
import { cn } from '@/lib/utils'

const textareaClass =
  'min-h-28 w-full resize-y rounded-lg border border-input bg-transparent px-3 py-2 text-base outline-none placeholder:text-muted-foreground/60 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30'

export function KindChip({ kind }: { kind: FeedbackKind }) {
  const { t } = useI18n()
  return (
    <Chip tone={kind === 'bug' ? 'watermelon' : 'honeydew'}>
      {kind === 'bug' ? <Bug /> : <Lightbulb />}
      {t(kind === 'bug' ? 'feedbackBug' : 'feedbackIdea')}
    </Chip>
  )
}

/** One summary row in a list of threads. */
export function ThreadRow({ thread: f, title, onOpen }: { thread: FeedbackSummary; title?: string; onOpen: () => void }) {
  const { t, locale, plural } = useI18n()
  return (
    <button
      type="button"
      onClick={onOpen}
      className="grid w-full gap-1 rounded-xl border bg-card p-3 text-left transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      <span className="flex min-w-0 items-center gap-2">
        <KindChip kind={f.kind} />
        {title && <span className="truncate text-sm font-medium">{title}</span>}
        <span className="flex-1" />
        {f.unread && (
          <span className="flex items-center gap-1 text-xs font-medium text-honeydew-ink">
            <span className="size-2 rounded-full bg-honeydew" />
            {t('feedbackUnread')}
          </span>
        )}
        {f.status === 'closed' && <span className="text-xs text-muted-foreground">{t('feedbackClosed')}</span>}
      </span>
      <span className="line-clamp-2 text-sm [overflow-wrap:anywhere]">{f.preview}</span>
      <span className="text-xs text-muted-foreground">
        {new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(new Date(f.updatedAt))} · {formatTime(f.updatedAt, locale)} · {plural('feedbackCount', f.messages)}
      </span>
    </button>
  )
}

/**
 * How a link to another feedback thread opens: admins go to its own address,
 * a user opens it in the dialog.
 */
export type OpenThread = { href: (id: string) => string } | { onOpen: (id: string) => void }

/** A message's text with its web addresses and feedback links made clickable. */
function MessageBody({ body, openThread }: { body: string; openThread?: OpenThread }) {
  const linkClass = 'font-medium underline underline-offset-2 hover:opacity-80'
  return (
    <>
      {linkify(body).map((part, i) => {
        if (part.kind === 'text') return part.text
        if (part.kind === 'url') {
          return (
            <a key={i} href={part.href} target="_blank" rel="noreferrer" title={part.href} className={linkClass}>
              {shortLinkLabel(part.text)}
            </a>
          )
        }
        if (openThread && 'href' in openThread) {
          return (
            <Link key={i} to={openThread.href(part.id)} className={linkClass}>
              {part.id}
            </Link>
          )
        }
        if (openThread) {
          return (
            <button key={i} type="button" onClick={() => openThread.onOpen(part.id)} className={linkClass}>
              {part.id}
            </button>
          )
        }
        return part.kind === 'feedback' && part.text !== part.id ? shortLinkLabel(part.text) : part.text
      })}
    </>
  )
}

/** Editing a message, or asking before deleting one. */
type Changing = { kind: 'edit'; id: number; text: string } | { kind: 'delete'; id: number; first: boolean } | null

/**
 * A thread as a chat: your own messages on the right, the other side's on the
 * left, and a box to answer. Used by the user and by the admins. Your own
 * messages can be edited and deleted; admins can delete any message.
 */
export function ThreadView({
  thread,
  side,
  otherName,
  onSend,
  sending,
  onEdit,
  onDelete,
  openThread,
}: {
  thread: FeedbackThread
  side: 'user' | 'admin'
  otherName: string
  onSend: (text: string) => Promise<unknown>
  sending: boolean
  onEdit: (msg: number, text: string) => Promise<unknown>
  onDelete: (msg: number) => Promise<unknown>
  openThread?: OpenThread
}) {
  const { t, locale } = useI18n()
  const [text, setText] = useState('')
  const [changing, setChanging] = useState<Changing>(null)
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await fn()
      setChanging(null)
    } catch {
      // The mutation already said what went wrong.
    } finally {
      setBusy(false)
    }
  }
  const firstId = thread.messages[0]?.id
  // Read receipts on what you sent: one tick when it arrived, two highlighted
  // ones once the other side opened the thread after it.
  const theirs = side === 'user' ? thread.read.admin : thread.read.user
  const readTitle = theirs.at ? t('feedbackReadAt', { time: `${new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(new Date(theirs.at))} ${formatTime(theirs.at, locale)}` }) : t('feedbackRead')
  return (
    <div className="grid min-w-0 gap-3">
      <ol className="grid gap-1">
        {thread.messages.map((m, i) => {
          const mine = (side === 'admin') === m.fromAdmin
          // A run of messages from the same sender within a few minutes shows
          // the name and time once, on the first.
          const prev = thread.messages[i - 1]
          const groupStart = !prev || prev.fromAdmin !== m.fromAdmin || prev.mine !== m.mine || new Date(m.at).getTime() - new Date(prev.at).getTime() > GROUP_GAP_MS
          const when = `${new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(new Date(m.at))} ${formatTime(m.at, locale)}`
          const canEdit = m.mine
          const canDelete = m.mine || side === 'admin'
          const editing = changing?.kind === 'edit' && changing.id === m.id ? changing : null
          return (
            <li key={m.id} className={cn('group/msg grid max-w-[85%] min-w-0 gap-0.5', mine ? 'justify-self-end' : 'justify-self-start', groupStart && i > 0 && 'mt-2')}>
              {groupStart && (
                <span className={cn('px-1 text-xs text-muted-foreground', mine && 'text-right')}>
                  {mine ? t('feedbackYou') : otherName} · {when}
                </span>
              )}
              {editing ? (
                <form
                  className="grid w-[min(28rem,75vw)] gap-2"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const body = editing.text.trim()
                    if (body && body !== m.body) run(() => onEdit(m.id, body))
                    else setChanging(null)
                  }}
                >
                  <textarea
                    value={editing.text}
                    onChange={(e) => setChanging({ ...editing, text: e.target.value })}
                    onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setChanging(null))}
                    maxLength={4000}
                    autoFocus
                    aria-label={t('feedbackEdit')}
                    className={cn(textareaClass, 'min-h-20')}
                  />
                  <span className="flex justify-end gap-2">
                    <Button type="button" variant="ghost" className="h-9" onClick={() => setChanging(null)}>
                      {t('cancel')}
                    </Button>
                    <Button type="submit" className="h-9" disabled={!editing.text.trim() || busy}>
                      {busy && <Loader2 className="animate-spin" />}
                      {t('save')}
                    </Button>
                  </span>
                </form>
              ) : (
                <div className={cn('flex items-center gap-1', mine && 'flex-row-reverse')}>
                  <p title={groupStart ? undefined : when} className={cn('min-w-0 rounded-2xl px-3.5 py-2 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]', mine ? 'rounded-br-md bg-honeydew-tint text-honeydew-ink' : 'rounded-bl-md bg-muted')}>
                    <MessageBody body={m.body} openThread={openThread} />
                    {m.editedAt && (
                      <span className="ml-1.5 text-xs whitespace-nowrap opacity-70" title={`${new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(new Date(m.editedAt))} ${formatTime(m.editedAt, locale)}`}>
                        {t('feedbackEdited')}
                      </span>
                    )}
                    {mine &&
                      (theirs.lastMessage >= m.id ? (
                        <span role="img" className="ml-1.5 inline-flex align-[-0.2em] text-honeydew-ink" aria-label={readTitle} title={readTitle}>
                          <CheckCheck className="size-4" strokeWidth={2.75} />
                        </span>
                      ) : (
                        <span role="img" className="ml-1.5 inline-flex align-[-0.2em] opacity-45" aria-label={t('feedbackDelivered')} title={t('feedbackDelivered')}>
                          <Check className="size-3.5" />
                        </span>
                      ))}
                  </p>
                  {(canEdit || canDelete) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground opacity-0 group-hover/msg:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100" aria-label={t('feedbackMessageActions')} />
                        }
                      >
                        <MoreHorizontal />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align={mine ? 'end' : 'start'}>
                        {canEdit && (
                          <DropdownMenuItem onClick={() => setChanging({ kind: 'edit', id: m.id, text: m.body })}>
                            <Pencil />
                            {t('feedbackEdit')}
                          </DropdownMenuItem>
                        )}
                        {canDelete && (
                          <DropdownMenuItem variant="destructive" onClick={() => setChanging({ kind: 'delete', id: m.id, first: m.id === firstId })}>
                            <Trash2 />
                            {t('feedbackDelete')}
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ol>
      <Dialog open={changing?.kind === 'delete'} onOpenChange={(o) => !o && setChanging(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t(changing?.kind === 'delete' && changing.first ? 'feedbackDeleteThreadTitle' : 'feedbackDeleteTitle')}</DialogTitle>
            <DialogDescription>{t(changing?.kind === 'delete' && changing.first ? 'feedbackDeleteThreadText' : 'feedbackDeleteText')}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" className="h-10" onClick={() => setChanging(null)}>
              {t('cancel')}
            </Button>
            <Button variant="destructive" className="h-10" disabled={busy} onClick={() => changing?.kind === 'delete' && run(() => onDelete(changing.id))}>
              {busy ? <Loader2 className="animate-spin" /> : <Trash2 />}
              {t(changing?.kind === 'delete' && changing.first ? 'feedbackDeleteThread' : 'feedbackDelete')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <form
        className="grid gap-2"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!text.trim()) return
          await onSend(text.trim())
          setText('')
        }}
      >
        <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} placeholder={t('feedbackReplyPlaceholder')} aria-label={t('feedbackReply')} className={cn(textareaClass, 'min-h-20')} />
        <Button type="submit" className="h-11 justify-self-end" disabled={!text.trim() || sending}>
          {sending ? <Loader2 className="animate-spin" /> : <Send />}
          {t('feedbackSend')}
        </Button>
      </form>
    </div>
  )
}

/** Pick idea or bug, write it, send it. Used by the dialog and by the admin dashboard. */
export function NewFeedbackForm({ onCreated }: { onCreated: (th: FeedbackThread) => void }) {
  const { t, error } = useI18n()
  const { active } = useSession()
  const { pathname } = useLocation()
  const qc = useQueryClient()
  const [kind, setKind] = useState<FeedbackKind>('idea')
  const [text, setText] = useState('')
  const create = useMutation({
    mutationFn: () => api.feedback.create(kind, text.trim(), pathname, active?.id),
    onSuccess: (th) => {
      setText('')
      toast.success(t('feedbackSent'))
      qc.invalidateQueries({ queryKey: ['feedback'] })
      qc.invalidateQueries({ queryKey: ['admin', 'feedback'] })
      onCreated(th)
    },
    onError: (e) => toast.error(error(e)),
  })
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (text.trim()) create.mutate()
      }}
    >
      <div role="radiogroup" aria-label={t('feedbackKind')} className="grid grid-cols-2 gap-2">
        {(['idea', 'bug'] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={kind === k}
            onClick={() => setKind(k)}
            className={cn(
              'flex h-11 items-center justify-center gap-2 rounded-xl border text-sm font-medium transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none [&>svg]:size-4',
              kind === k ? (k === 'bug' ? 'border-watermelon bg-watermelon-tint text-watermelon-ink' : 'border-honeydew bg-honeydew-tint text-honeydew-ink') : 'hover:bg-muted',
            )}
          >
            {k === 'bug' ? <Bug /> : <Lightbulb />}
            {t(k === 'bug' ? 'feedbackBug' : 'feedbackIdea')}
          </button>
        ))}
      </div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} autoFocus placeholder={t(kind === 'bug' ? 'feedbackPlaceholderBug' : 'feedbackPlaceholderIdea')} aria-label={t('feedbackNew')} className={textareaClass} />
      <Button type="submit" className="h-11" disabled={!text.trim() || create.isPending}>
        {create.isPending ? <Loader2 className="animate-spin" /> : <Send />}
        {t('feedbackSend')}
      </Button>
    </form>
  )
}

type View = { kind: 'list' } | { kind: 'new' } | { kind: 'thread'; id: string }

/** The round button at the bottom right, and the dialog it opens. */
export function FeedbackButton() {
  const { t, error } = useI18n()
  const { session, active } = useSession()
  const { pathname } = useLocation()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<View>({ kind: 'list' })

  // Only inside the app proper, never while an admin looks at Melon as someone else.
  const shown = !!active && !session.impersonating && (pathname === '/' || pathname === '/settings')
  // Admins answer from the dashboard: the button goes there, and the dot
  // shows what nobody has read yet.
  const admin = session.admin
  const mine = useQuery({ queryKey: ['feedback'], queryFn: api.feedback.list, enabled: shown && !admin, refetchInterval: 2 * 60_000, refetchOnWindowFocus: true })
  const adminList = useQuery({ queryKey: ['admin', 'feedback', 'open'], queryFn: () => api.admin.feedback('open'), enabled: shown && admin, refetchInterval: 60_000, refetchOnWindowFocus: true })
  const thread = useQuery({ queryKey: ['feedback', view.kind === 'thread' ? view.id : ''], queryFn: () => api.feedback.get((view as { id: string }).id), enabled: open && view.kind === 'thread', refetchInterval: 30_000 })
  const refresh = () => qc.invalidateQueries({ queryKey: ['feedback'] })

  const reply = useMutation({
    mutationFn: (body: string) => api.feedback.reply((view as { id: string }).id, body),
    onSuccess: (th) => {
      qc.setQueryData(['feedback', th.thread.id], th)
      refresh()
    },
    onError: (e) => toast.error(error(e)),
  })

  const edit = useMutation({
    mutationFn: ({ msg, text }: { msg: number; text: string }) => api.feedback.edit((view as { id: string }).id, msg, text),
    onSuccess: (th) => qc.setQueryData(['feedback', th.thread.id], th),
    onError: (e) => toast.error(error(e)),
  })
  const remove = useMutation({
    mutationFn: (msg: number) => api.feedback.remove((view as { id: string }).id, msg),
    onSuccess: (res: FeedbackAfterDelete) => {
      if ('deleted' in res) {
        toast.success(t('feedbackThreadDeleted'))
        setView({ kind: 'list' })
      } else qc.setQueryData(['feedback', res.thread.id], res)
      refresh()
    },
    onError: (e) => toast.error(error(e)),
  })

  if (!shown) return null
  const unread = (admin ? adminList.data : mine.data)?.some((f) => f.unread) ?? false
  const openDialog = () => {
    setView(mine.data && mine.data.length > 0 ? { kind: 'list' } : { kind: 'new' })
    setOpen(true)
  }

  const label = unread ? `${t('feedbackTitle')} · ${t('feedbackUnread')}` : t('feedbackTitle')
  const icon = (
    <>
      <MessageSquareHeart className="size-5" />
      {unread && <span className="absolute top-0.5 right-0.5 size-3 rounded-full bg-watermelon ring-2 ring-background" />}
    </>
  )

  return (
    <>
      {admin ? (
        <Link to="/admin?tab=feedback" aria-label={label} className="fixed right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-30 grid size-12 place-items-center rounded-full border bg-primary text-primary-foreground shadow-lg transition-transform hover:scale-105 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none active:scale-95 motion-reduce:transition-none md:right-6 md:bottom-6">
          {icon}
        </Link>
      ) : (
        <button type="button" onClick={openDialog} aria-label={label} className="fixed right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-30 grid size-12 place-items-center rounded-full border bg-primary text-primary-foreground shadow-lg transition-transform hover:scale-105 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none active:scale-95 motion-reduce:transition-none md:right-6 md:bottom-6">
          {icon}
        </button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {view.kind !== 'list' && mine.data && mine.data.length > 0 && (
                <Button variant="ghost" size="icon" className="-ml-2 size-9" aria-label={t('back')} onClick={() => setView({ kind: 'list' })}>
                  <ArrowLeft />
                </Button>
              )}
              {t('feedbackTitle')}
            </DialogTitle>
            <DialogDescription>{t('feedbackIntro')}</DialogDescription>
          </DialogHeader>

          {view.kind === 'list' && (
            <div className="grid gap-2">
              <Button className="h-11" onClick={() => setView({ kind: 'new' })}>
                {t('feedbackNew')}
              </Button>
              {mine.data?.map((f) => <ThreadRow key={f.id} thread={f} onOpen={() => setView({ kind: 'thread', id: f.id })} />)}
            </div>
          )}

          {view.kind === 'new' && (
            <NewFeedbackForm
              onCreated={(th) => {
                qc.setQueryData(['feedback', th.thread.id], th)
                setView({ kind: 'thread', id: th.thread.id })
              }}
            />
          )}

          {view.kind === 'thread' &&
            (thread.data ? (
              <div className="grid gap-3">
                <div className="flex items-center gap-2">
                  <KindChip kind={thread.data.thread.kind} />
                  {thread.data.thread.status === 'closed' && <span className="text-xs text-muted-foreground">{t('feedbackClosedHint')}</span>}
                </div>
                <ThreadView thread={thread.data} side="user" otherName="Melon" onSend={(b) => reply.mutateAsync(b)} sending={reply.isPending}
                  onEdit={(msg, text) => edit.mutateAsync({ msg, text })}
                  onDelete={(msg) => remove.mutateAsync(msg)}
                  openThread={{ onOpen: (id) => setView({ kind: 'thread', id }) }}
                />
              </div>
            ) : thread.isError ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{error(thread.error)}</p>
            ) : (
              <Loader2 className="mx-auto my-6 animate-spin text-muted-foreground" />
            ))}
        </DialogContent>
      </Dialog>
    </>
  )
}
