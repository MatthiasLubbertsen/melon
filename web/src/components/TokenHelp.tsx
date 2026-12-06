import { Fragment, type ReactNode } from 'react'
import { CircleHelp } from 'lucide-react'
import { Collapse } from '@/components/Collapse'
import { useI18n } from '@/lib/i18n'
// The steps live in these files, so text and screenshots can change without touching code.
// An image is a path under web/public, e.g. "/help/step-2.png".
import en from '@/content/token-help.en.json'
import nl from '@/content/token-help.nl.json'

type Help = { title: string; steps: { title: string; text: string; image: string | null }[] }

/** **bold** is the only markup the steps use. */
function rich(text: string): ReactNode {
  return text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i} className="font-semibold text-foreground">{part}</strong> : <Fragment key={i}>{part}</Fragment>))
}

/** A closed-by-default explainer on getting a Zermelo link code into Melon. */
export function TokenHelp() {
  const { lang } = useI18n()
  const help: Help = lang === 'en' ? en : nl
  return (
    <Collapse icon={<CircleHelp className="size-4 shrink-0 text-honeydew-ink" />} title={help.title}>
      <ol className="grid gap-3 px-3 pt-1 pb-2">
        {help.steps.map((s, i) => (
          <li key={i} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2 gap-y-1.5">
            <span aria-hidden="true" className="grid size-6 place-items-center rounded-full bg-honeydew-tint text-xs font-semibold text-honeydew-ink tabular-nums">
              {i + 1}
            </span>
            <div className="grid gap-0.5">
              <p className="font-medium">{s.title}</p>
              <p className="text-muted-foreground">{rich(s.text)}</p>
            </div>
            {s.image && <img src={s.image} alt={s.title} loading="lazy" className="col-start-2 w-full rounded-lg border" />}
          </li>
        ))}
      </ol>
    </Collapse>
  )
}
