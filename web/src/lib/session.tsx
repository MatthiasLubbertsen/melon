import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Logo } from '@/components/Logo'
import { api, type Account, type Session } from './api'
import { useI18n } from './i18n'
import { useUnreachable } from './offline'

type SessionState = {
  session: Session
  accounts: Account[]
  /** The account being looked at; undefined only when nothing is linked. */
  active: Account | undefined
  setActive: (id: string) => void
  reload: () => Promise<unknown>
  /** Switch to another profile (after signing in or out): take its session and drop everything cached for the old one. */
  swap: (next?: Session) => Promise<void>
}

const Ctx = createContext<SessionState | null>(null)
const STORAGE = 'melon.account'

export function SessionProvider({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: ['session'],
    queryFn: api.session,
    staleTime: 60_000,
    // While the server cannot be reached, keep knocking.
    refetchInterval: (query) => (query.state.status === 'error' ? 15_000 : false),
  })
  const [activeId, setActiveId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(STORAGE)
    } catch {
      return null
    }
  })
  const setActive = useCallback((id: string) => {
    setActiveId(id)
    try {
      localStorage.setItem(STORAGE, id)
    } catch {
      /* private mode */
    }
  }, [])
  const reload = useCallback(() => qc.invalidateQueries({ queryKey: ['session'] }), [qc])

  const swap = useCallback(
    async (next?: Session) => {
      qc.setQueryData(['session'], next ?? (await api.session()))
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== 'session' })
    },
    [qc],
  )

  const value = useMemo<SessionState | null>(() => {
    if (!q.data) return null
    const accounts = q.data.accounts
    return { session: q.data, accounts, active: accounts.find((a) => a.id === activeId) ?? accounts[0], setActive, reload, swap }
  }, [q.data, activeId, setActive, reload, swap])

  // Melon could not be reached at the start: say so first. With a saved copy of the
  // schedule there is a way on; once Melon answers for real, the gate drops by itself.
  const [live, setLive] = useState(false)
  const [viewSaved, setViewSaved] = useState(false)
  const fromSaved = !!q.data?.cachedAt
  useEffect(() => {
    if (q.data && !q.data.cachedAt) setLive(true)
  }, [q.data])

  if (!value) return q.isError ? <Unreachable retry={() => void q.refetch()} busy={q.isFetching} /> : <>{fallback}</>
  if (fromSaved && !live && !viewSaved) return <Unreachable retry={() => void q.refetch()} busy={q.isFetching} saved={() => setViewSaved(true)} />
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useSession(): SessionState {
  const v = useContext(Ctx)
  if (!v) throw new Error('useSession outside provider')
  return v
}

/** Melon cannot start because the server cannot be reached and nothing is saved to show instead. */
function Unreachable({ retry, busy, saved }: { retry: () => void; busy: boolean; saved?: () => void }) {
  const { t } = useI18n()
  const net = useUnreachable() === 'internet'
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-8 px-5 py-10">
      <header className="grid gap-3">
        <Logo className="text-5xl" />
        <h1 className="text-3xl font-semibold tracking-tight">{t(net ? 'offlineTitleNet' : 'offlineTitle')}</h1>
        <p className="text-lg text-muted-foreground">{t(net ? 'offlineScreenTextNet' : 'offlineScreenText')}</p>
      </header>
      <div className="grid gap-3">
        {saved && (
          <Button className="h-12 text-base" onClick={saved}>
            {t('offlineViewSaved')}
          </Button>
        )}
        <Button variant={saved ? 'outline' : 'default'} className="h-12 text-base" disabled={busy} onClick={retry}>
          {busy && <Loader2 className="animate-spin" />}
          {t('retry')}
        </Button>
      </div>
    </main>
  )
}
