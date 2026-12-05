import { lazy, Suspense, useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MapPin, Pencil, X } from 'lucide-react'
import { toast } from 'sonner'
import { Section } from '@/components/adminBits'
import { Collapse } from '@/components/Collapse'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { useCount, useFormat } from '@/lib/adminFormat'
import { api, type AdminAnalytics, type SchoolPlace } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'

// The outlines are 130 KB: loaded when this tab opens, not with the dashboard.
const NlMap = lazy(() => import('@/components/NlMap'))

type Metric = 'active' | 'profiles'
const METRICS: Metric[] = ['active', 'profiles']

/** Where Melon is used: the profiles of each school, drawn where the school is. */
export function PlacesSection({ data }: { data: AdminAnalytics }) {
  const { t } = useI18n()
  const f = useFormat()
  const count = useCount()
  const [metric, setMetric] = useState<Metric>('active')
  const [editing, setEditing] = useState<string | null>(null)

  // A school in two places splits its profiles between them.
  const byPlace = new Map<string, { place: SchoolPlace; value: number; schools: string[] }>()
  for (const s of data.schools) {
    for (const p of s.places) {
      const row = byPlace.get(p.id) ?? { place: p, value: 0, schools: [] }
      row.value += s[metric] / s.places.length
      row.schools.push(s.school)
      byPlace.set(p.id, row)
    }
  }
  const points = [...byPlace.values()].map((r) => ({
    id: r.place.id,
    lat: r.place.lat,
    lon: r.place.lon,
    value: r.value,
    label: t('placesTip', { place: r.place.name, n: count(metric === 'active' ? 'cntActive' : 'cntProfiles', Math.round(r.value)), schools: r.schools.join(', ') }),
  }))
  const unplaced = data.schools.filter((s) => s.places.length === 0)
  const placed = data.schools.filter((s) => s.places.length > 0)
  const shownProfiles = data.schools.reduce((a, s) => a + s[metric], 0)
  const placedProfiles = data.schools.filter((s) => s.places.length > 0).reduce((a, s) => a + s[metric], 0)

  return (
    <Section title={t('placesTitle')} text={t('placesText')}>
      <div role="group" aria-label={t('placesMetric')} className="flex flex-wrap gap-1.5">
        {METRICS.map((m) => (
          <Button key={m} variant={metric === m ? 'default' : 'outline'} className="h-9 rounded-full px-3.5" aria-pressed={metric === m} onClick={() => setMetric(m)}>
            {t(m === 'active' ? 'placesActive' : 'placesAll')}
          </Button>
        ))}
      </div>
      {points.length > 0 ? (
        <Suspense fallback={<Skeleton className="mx-auto aspect-[595/701] w-full max-w-md rounded-xl" />}>
          <NlMap points={points} hint={t('placesHint')} />
        </Suspense>
      ) : (
        <p className="text-sm text-muted-foreground">{t('placesNone')}</p>
      )}
      {points.length > 0 && shownProfiles > placedProfiles && <p className="text-xs text-muted-foreground">{t('placesMissing', { n: f.n(shownProfiles - placedProfiles) })}</p>}
      {unplaced.length > 0 && <SchoolList schools={unplaced} editing={editing} setEditing={setEditing} />}
      {unplaced.length > 0 && <p className="text-xs text-muted-foreground">{t('placesUnplaced', { n: f.n(unplaced.length) })}</p>}
      {placed.length > 0 && (
        <Collapse icon={<MapPin className="size-4 shrink-0 text-honeydew-ink" />} title={t('placesPlacedList', { n: f.n(placed.length) })}>
          <div className="px-3 pt-1 pb-2">
            <SchoolList schools={placed} editing={editing} setEditing={setEditing} />
          </div>
        </Collapse>
      )}
    </Section>
  )
}

type School = AdminAnalytics['schools'][number]

/** The schools with their town, and the editor under the one being changed. */
function SchoolList({ schools, editing, setEditing }: { schools: School[]; editing: string | null; setEditing: (school: string | null) => void }) {
  const { t } = useI18n()
  const count = useCount()
  return (
    <ul className="grid gap-2">
      {schools.map((s) => (
        <li key={s.school} className={cn('grid gap-2 rounded-xl border p-3', s.places.length === 0 && 'border-dashed')}>
          <div className="flex items-center justify-between gap-3">
            <div className="grid min-w-0 gap-0.5">
              <span className="truncate font-medium">{s.school}</span>
              <span className="text-xs text-muted-foreground">{t('placesSchoolStat', { active: count('cntActive', s.active), all: count('cntProfiles', s.profiles) })}</span>
            </div>
            <Button variant={s.places.length ? 'ghost' : 'outline'} className="h-10 shrink-0" onClick={() => setEditing(editing === s.school ? null : s.school)} aria-expanded={editing === s.school}>
              {s.places.length ? <Pencil className="size-4" /> : <MapPin className="size-4" />}
              {s.places.length ? t('placesEdit') : t('placesSet')}
            </Button>
          </div>
          {s.places.length > 0 && editing !== s.school && (
            <p className="flex flex-wrap gap-1.5">
              {s.places.map((p) => (
                <span key={p.id} className="rounded-full bg-muted px-2.5 py-1 text-xs">
                  {p.name}
                  {p.municipality && p.municipality !== p.name ? <span className="text-muted-foreground"> · {p.municipality}</span> : null}
                </span>
              ))}
            </p>
          )}
          {editing === s.school && <PlaceEditor school={s.school} current={s.places} onDone={() => setEditing(null)} />}
        </li>
      ))}
    </ul>
  )
}

/** Search a town (PDOK) and attach it to the school; a school can be in several. */
function PlaceEditor({ school, current, onDone }: { school: string; current: SchoolPlace[]; onDone: () => void }) {
  const { t, error } = useI18n()
  const qc = useQueryClient()
  const [chosen, setChosen] = useState<SchoolPlace[]>(current)
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  useEffect(() => {
    const id = setTimeout(() => setQuery(text.trim()), 250)
    return () => clearTimeout(id)
  }, [text])
  const found = useQuery({ queryKey: ['admin', 'places', query], queryFn: () => api.admin.places(query), enabled: query.length >= 2, staleTime: 5 * 60_000 })
  const save = useMutation({
    mutationFn: () => api.admin.setSchoolPlaces(school, chosen.map((p) => p.id)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'analytics'] })
      qc.invalidateQueries({ queryKey: ['admin', 'log'] })
      toast.success(t('placesSaved'))
      onDone()
    },
    onError: (e) => toast.error(error(e)),
  })
  const options = (found.data ?? []).filter((p) => !chosen.some((c) => c.id === p.id))
  return (
    <div className="grid gap-2">
      {chosen.length > 0 && (
        <p className="flex flex-wrap gap-1.5">
          {chosen.map((p) => (
            <button key={p.id} type="button" className="flex items-center gap-1 rounded-full bg-muted py-1 pr-1.5 pl-2.5 text-xs hover:bg-muted/70" onClick={() => setChosen(chosen.filter((c) => c.id !== p.id))} aria-label={t('placesRemove', { place: p.name })}>
              {p.name}
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ))}
        </p>
      )}
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={t('placesSearch')} aria-label={t('placesSearch')} autoComplete="off" maxLength={60} className="h-10 text-base" />
      {found.isError && <p className="text-xs text-destructive">{t('placesSearchFailed')}</p>}
      {options.length > 0 && (
        <ul className="grid overflow-hidden rounded-lg border">
          {options.map((p) => (
            <li key={p.id} className="border-b last:border-b-0">
              <button type="button" className="flex w-full items-baseline justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => (setChosen([...chosen, p]), setText(''))}>
                <span>{p.name}</span>
                <span className="truncate text-xs text-muted-foreground">{[p.municipality !== p.name ? p.municipality : '', p.province].filter(Boolean).join(' · ')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {query.length >= 2 && found.data && options.length === 0 && found.data.length === 0 && <p className="text-xs text-muted-foreground">{t('placesNoMatch')}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" className="h-10" onClick={onDone}>
          {t('cancel')}
        </Button>
        <Button className="h-10" disabled={save.isPending} onClick={() => save.mutate()}>
          {t('save')}
        </Button>
      </div>
    </div>
  )
}
