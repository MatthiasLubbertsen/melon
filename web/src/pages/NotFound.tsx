import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Logo } from '@/components/Logo'
import { LanguageToggle } from '@/components/LanguageToggle'
import { useI18n } from '@/lib/i18n'

/** Any address Melon does not know, and /admin for people who are not admins. */
export function NotFound() {
  const { t } = useI18n()
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-8 px-5 py-10">
      <header className="grid gap-3">
        <Logo className="text-5xl" />
        <p className="text-sm font-medium text-muted-foreground">404</p>
        <h1 className="text-3xl font-semibold tracking-tight">{t('notFoundTitle')}</h1>
        <p className="text-lg text-muted-foreground">{t('notFoundText')}</p>
      </header>
      <Button render={<Link to="/" />} className="h-12 text-base">
        {t('notFoundBack')}
      </Button>
      <LanguageToggle />
    </main>
  )
}
