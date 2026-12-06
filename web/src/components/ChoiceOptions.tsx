import { ExternalLink, ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/bits'
import type { Lesson } from '@/lib/api'
import { formatTime } from '@/lib/dates'
import { isOpenChoice } from '@/lib/choice'
import { useI18n } from '@/lib/i18n'
import { useSession } from '@/lib/session'
import { cn } from '@/lib/utils'

/**
 * The lessons an open choice slot offers, read-only. Choosing happens in
 * Zermelo, so the list ends with a pointer (and a link) there.
 */
export function ChoiceOptions({ lesson, accountId }: { lesson: Lesson; accountId: string }) {
  const { t, locale } = useI18n()
  const { accounts } = useSession()
  const options = lesson.options ?? []
  if (!isOpenChoice(lesson) && options.length === 0) return null
  const school = accounts.find((a) => a.id === accountId)?.school
  // The demo school has no real portal to send anyone to.
  const portal = school && school !== 'demo' ? `https://${school}.zportal.nl` : ''
  const slotTime = `${lesson.start}|${lesson.end}`
  return (
    <section className="mt-4 grid gap-2 border-t pt-4" data-choice-options>
      {options.length > 0 && (
        <>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <ListChecks aria-hidden="true" className="size-4 text-muted-foreground" />
            {t('choiceOptions')}
          </h3>
          <ul className="grid gap-1.5">
            {options.map((o) => {
              const closed = o.full || o.canEnroll === false
              const who = o.teachers.map((x) => x.name).join(', ')
              const time = `${o.start}|${o.end}` === slotTime ? '' : `${formatTime(o.start, locale)} – ${formatTime(o.end, locale)}`
              return (
                <li key={o.id} className={cn('flex items-center gap-2 rounded-lg border px-3 py-2', closed && 'bg-muted/50')}>
                  <span className="grid min-w-0 flex-1">
                    <span className={cn('truncate text-sm font-medium', closed && 'text-muted-foreground')}>{o.title}</span>
                    {(o.locations.length > 0 || who || time) && <span className="truncate text-xs text-muted-foreground">{[o.locations.join(', '), who, time].filter(Boolean).join(' · ')}</span>}
                  </span>
                  {o.full ? <Chip tone="watermelon">{t('choiceFull')}</Chip> : o.canEnroll === false && <Chip tone="cantaloupe">{t('choiceClosed')}</Chip>}
                </li>
              )
            })}
          </ul>
        </>
      )}
      <p className="text-sm text-muted-foreground">{t('choiceInZermelo')}</p>
      {portal && (
        <Button variant="outline" className="h-11 w-full" render={<a href={portal} target="_blank" rel="noreferrer" />}>
          <ExternalLink />
          {t('choiceOpenZermelo')}
        </Button>
      )}
    </section>
  )
}
