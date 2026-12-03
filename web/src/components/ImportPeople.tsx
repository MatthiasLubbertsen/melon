import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Loader2, UserPlus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import type { ImportResult } from '@/lib/api'
import { useI18n } from '@/lib/i18n'

/**
 * Paste a list like "Name <12345@school.nl>, Other <abc@school.nl>" to add
 * those people to the school's names, so they can be found by name. The part
 * before the @ is their code. Staff add to their own school; admins pick one.
 */
export function ImportPeople({ send, label }: { send: (text: string) => Promise<ImportResult>; label?: string }) {
  const { t, error } = useI18n()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const run = useMutation({
    mutationFn: () => send(text),
    onSuccess: (r) => {
      toast.success(t('importDone', { added: r.added, known: r.known }))
      setText('')
      setOpen(false)
      qc.invalidateQueries({ queryKey: ['people'] })
    },
    onError: (e) => toast.error(error(e)),
  })
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button type="button" variant="outline" size="sm" className="h-9 self-start" />}>
        <UserPlus />
        {label ?? t('importPeople')}
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('importPeople')}</DialogTitle>
          <DialogDescription>{t('importPeopleText')}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            if (text.trim()) run.mutate()
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="import-people">{t('importPeopleList')}</Label>
            <textarea
              id="import-people"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t('importPeoplePlaceholder')}
              rows={6}
              spellCheck={false}
              className="min-h-32 w-full resize-y rounded-xl border border-input bg-card px-3 py-2 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          </div>
          <DialogFooter>
            <Button type="submit" className="h-11" disabled={!text.trim() || run.isPending}>
              {run.isPending && <Loader2 className="animate-spin" />}
              {t('importPeopleGo')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
