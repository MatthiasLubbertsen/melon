import { lazy, Suspense, useEffect } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigationType } from 'react-router-dom'
import { ThemeProvider } from 'next-themes'
import { Toaster } from '@/components/ui/sonner'
import { FeedbackButton } from '@/components/Feedback'
import { ImpersonationBar } from '@/components/ImpersonationBar'
import { Logo } from '@/components/Logo'
import { ReleaseNotes } from '@/components/ReleaseNotes'
import { UpdateNotice } from '@/components/UpdateNotice'
import { I18nProvider } from '@/lib/i18n'
import { SessionProvider, useSession } from '@/lib/session'
import { trackPage, type Page } from '@/lib/track'
import { Consent } from '@/pages/Consent'
import { NotFound } from '@/pages/NotFound'
import { Schedule } from '@/pages/Schedule'
import { Settings } from '@/pages/Settings'
import { Welcome } from '@/pages/Welcome'

const Docs = lazy(() => import('@/pages/Docs'))
const Admin = lazy(() => import('@/pages/Admin'))
const Info = lazy(() => import('@/pages/Info'))

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1 } } })

function Splash() {
  return (
    <div className="grid min-h-dvh place-items-center">
      <Logo className="animate-pulse text-6xl" />
    </div>
  )
}

/**
 * A new page starts at the top. The browser keeps the scroll position across
 * client-side navigation, so settings opened from far down the schedule would
 * open at its bottom. Back and forward (POP) keep what the browser restores.
 */
function ScrollToTop() {
  const { pathname } = useLocation()
  const type = useNavigationType()
  useEffect(() => {
    if (type !== 'POP') window.scrollTo(0, 0)
  }, [pathname, type])
  return null
}

/** Tells Melon's own statistics which screen is showing. The admin dashboard is left out. */
function PageTracker() {
  const { pathname } = useLocation()
  const { active } = useSession()
  const page: Page | null = { '/': active ? 'schedule' : 'welcome', '/settings': 'settings', '/docs': 'docs', '/info': 'info', '/oauth/authorize': 'consent' }[pathname] as Page | undefined ?? null
  useEffect(() => {
    if (page) trackPage(page)
  }, [page])
  return null
}

function Home() {
  const { active, accounts, setActive } = useSession()
  // A link from the calendar feed names the account the lesson belongs to.
  const wanted = new URLSearchParams(useLocation().search).get('account')
  useEffect(() => {
    if (wanted && wanted !== active?.id && accounts.some((a) => a.id === wanted)) setActive(wanted)
  }, [wanted, active, accounts, setActive])
  return active ? <Schedule key={active.id} /> : <Welcome />
}

function NeedsAccount({ children }: { children: React.ReactNode }) {
  const { active } = useSession()
  return active ? <>{children}</> : <Navigate to="/" replace />
}

function NeedsAdmin({ children }: { children: React.ReactNode }) {
  const { session } = useSession()
  return session.admin ? <>{children}</> : <NotFound />
}

export default function App() {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={queryClient}>
        <I18nProvider>
          <UpdateNotice />
          <BrowserRouter>
            <ScrollToTop />
            <SessionProvider fallback={<Splash />}>
              <Suspense fallback={<Splash />}>
                <Routes>
                  <Route path="/" element={<Home />} />
                  <Route path="/settings" element={<NeedsAccount><Settings /></NeedsAccount>} />
                  <Route path="/oauth/authorize" element={<Consent />} />
                  <Route path="/docs" element={<Docs />} />
                  <Route path="/info" element={<Info />} />
                  {/* /admin/feedback/<id> opens that feedback thread. */}
                  <Route path="/admin/*" element={<NeedsAdmin><Admin /></NeedsAdmin>} />
                  <Route path="*" element={<NotFound />} />
                </Routes>
              </Suspense>
              <PageTracker />
              <ImpersonationBar />
              <FeedbackButton />
              <ReleaseNotes />
            </SessionProvider>
          </BrowserRouter>
          <Toaster position="top-center" />
        </I18nProvider>
      </QueryClientProvider>
    </ThemeProvider>
  )
}
