import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

/**
 * A closed-by-default box that opens and closes with a click, the same one as
 * "where do I find my link code" on the sign-in page.
 */
export function Collapse({ icon, title, children }: { icon?: ReactNode; title: string; children: ReactNode }) {
  return (
    <details className="group rounded-xl border bg-card text-sm open:pb-1">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 font-medium select-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        {icon}
        <span className="flex-1">{title}</span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      {children}
    </details>
  )
}
