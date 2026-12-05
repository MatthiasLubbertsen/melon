import { useMemo } from 'react'
import { useI18n, type Key } from '@/lib/i18n'

// Number and date formats the admin dashboard's tabs share.

export function useFormat() {
  const { locale } = useI18n()
  return useMemo(() => {
    const num = new Intl.NumberFormat(locale)
    const day = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' })
    const dayLong = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short' })
    const when = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    const wd = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
    const longDay = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    return {
      n: (v: number) => num.format(v),
      day: (iso: string) => day.format(new Date(iso)),
      // "YYYY-MM-DD" is a calendar day, not an instant: read it at noon so no timezone moves it.
      dayOnly: (d: string) => dayLong.format(new Date(`${d}T12:00:00`)),
      when: (iso: string) => when.format(new Date(iso)),
      time: (iso: string) => time.format(new Date(iso)),
      longDay: (iso: string) => longDay.format(new Date(iso)),
      // 0 is Monday. 2024-01-01 was a Monday.
      weekday: (i: number) => wd.format(new Date(Date.UTC(2024, 0, 1 + i, 12))),
    }
  }, [locale])
}

/** A count with the right singular or plural, in the locale's number format. */
export function useCount() {
  const { t } = useI18n()
  const f = useFormat()
  return (base: string, n: number) => t(`${base}_${n === 1 ? 'one' : 'other'}` as Key, { n: f.n(n) })
}
