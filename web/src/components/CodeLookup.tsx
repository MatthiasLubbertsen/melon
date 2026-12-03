import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Search } from 'lucide-react'
import { Avatar } from '@/components/bits'
import { ImportPeople } from '@/components/ImportPeople'
import { Button } from '@/components/ui/button'
import { api, type Person } from '@/lib/api'
import { useDebounced } from '@/lib/hooks'
import { useI18n } from '@/lib/i18n'

/**
 * For teacher accounts whose Zermelo token cannot list or search people:
 * type a user code (123456, abc, ...) to open that person's schedule, or a
 * name, which is looked up among the people who use Melon at the school (each
 * gave their own name for their own code). Zermelo only answers for people the
 * teacher may see; otherwise the schedule shows the refusal.
 */
export function CodeLookup({ accountId, onPick }: { accountId: string; onPick: (p: Person) => void }) {
  const { t } = useI18n()
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const code = text.trim().toLowerCase()
  const valid = /^[a-z0-9._-]{1,32}$/.test(code)
  const q = useDebounced(text.trim(), 180)
  const results = useQuery({
    queryKey: ['people', accountId, q],
    queryFn: () => api.people(accountId, q),
    enabled: q.length >= 2,
    staleTime: 5 * 60_000,
  })
  const show = open && text.trim().length >= 2 && !!results.data && results.data.length > 0

  const pick = (p: Person) => {
    onPick(p)
    setText('')
    setOpen(false)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!valid) return
    // A code typed in full opens that code, even if a name starts with it.
    pick({ code, name: code, type: /^\d+$/.test(code) ? 'student' : 'employee' })
  }

  return (
    <div className="grid gap-2">
    <form onSubmit={submit} className="relative flex gap-2" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <label className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl border border-input bg-card px-3 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
          placeholder={t('lookupCode')}
          aria-label={t('lookupCode')}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          maxLength={64}
          className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        />
      </label>
      <Button type="submit" size="icon" className="size-11 shrink-0" disabled={!valid} aria-label={t('lookupOpen')}>
        <ArrowRight className="size-5" />
      </Button>
      {show && (
        <ul role="listbox" className="absolute inset-x-0 top-full z-30 mt-1.5 max-h-80 overflow-y-auto rounded-xl border bg-popover p-1.5 shadow-lg">
          {results.data!.map((p) => (
            <li key={p.code} role="option" aria-selected="false">
              <button type="button" onClick={() => pick(p)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
                <Avatar name={p.name} />
                <span className="grid min-w-0 leading-tight">
                  <span className="truncate text-sm font-medium">{p.name}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {t(p.type)} · {p.code}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
    <ImportPeople send={(text) => api.importPeople(accountId, text)} />
    </div>
  )
}
