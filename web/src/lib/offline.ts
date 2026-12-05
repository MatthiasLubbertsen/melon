import { useSyncExternalStore } from 'react'

// Whether the last answer from Melon's server came from this device's saved
// copy, or could not come at all (no internet, or Melon is down).
let unreachable = false
const listeners = new Set<() => void>()

export function setUnreachable(value: boolean) {
  if (value === unreachable) return
  unreachable = value
  listeners.forEach((l) => l())
}

/** True while Melon cannot be reached; clears itself at the next answer from the server. */
export function useUnreachable(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => unreachable,
  )
}

/** The weeks of this account's own schedule saved on this device, newest first ("2026-W50"). */
export async function savedWeeks(accountId: string, lang: string): Promise<string[]> {
  if (!('caches' in window)) return []
  try {
    const cache = await caches.open('melon-data')
    const found: { week: string; at: number }[] = []
    for (const req of await cache.keys()) {
      const url = new URL(req.url)
      const week = url.searchParams.get('week')
      if (url.pathname !== `/api/v1/accounts/${accountId}/schedule` || !week || url.searchParams.has('person') || url.searchParams.get('lang') !== lang) continue
      const at = Number((await cache.match(req))?.headers.get('X-Melon-Cached-At'))
      found.push({ week, at })
    }
    return found.sort((a, b) => b.at - a.at).map((f) => f.week)
  } catch {
    return []
  }
}
