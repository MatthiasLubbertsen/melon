import { useSyncExternalStore } from 'react'

/** Why Melon cannot be reached: this device has no internet, or Melon itself is down. */
export type Unreachable = 'internet' | 'down'

// Set when the last answer from Melon's server came from this device's saved
// copy, or could not come at all.
let unreachable: Unreachable | null = null
const listeners = new Set<() => void>()

export function setUnreachable(value: Unreachable | null) {
  if (value === unreachable) return
  unreachable = value
  listeners.forEach((l) => l())
}

/** Why Melon cannot be reached, or null; clears itself at the next answer from the server. */
export function useUnreachable(): Unreachable | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => unreachable,
  )
}

/** What the service worker said about an outage ('network' or 'down'), as the reason to show. */
export function reasonFor(outage: string | null): Unreachable {
  return outage === 'down' && navigator.onLine !== false ? 'down' : 'internet'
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
