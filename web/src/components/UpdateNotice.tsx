import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { useI18n } from '@/lib/i18n'

const CHECK_EVERY = 30 * 60_000

/**
 * Registers the service worker (see sw/sw.js) and makes sure a new deploy
 * reaches people: it looks for one when Melon comes back to the foreground and
 * every half hour, and when a new version has taken over it reloads as soon as
 * nobody is looking, or offers a button while they are.
 */
export function UpdateNotice() {
  const { t } = useI18n()
  const text = useRef(t)
  useEffect(() => {
    text.current = t
  })

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    const sw = navigator.serviceWorker
    // The first install also fires controllerchange; only a replacement is an update.
    let updating = !!sw.controller
    let reloading = false
    const reload = () => {
      if (reloading) return
      reloading = true
      location.reload()
    }
    const onChange = () => {
      if (!updating) {
        updating = true
        return
      }
      if (document.hidden) return reload()
      toast(text.current('updateTitle'), { id: 'update', duration: Infinity, action: { label: text.current('updateReload'), onClick: reload } })
      document.addEventListener('visibilitychange', () => document.hidden && reload())
    }
    sw.addEventListener('controllerchange', onChange)

    let registration: ServiceWorkerRegistration | undefined
    const check = () => void registration?.update().catch(() => undefined)
    const onVisible = () => !document.hidden && check()
    document.addEventListener('visibilitychange', onVisible)
    const timer = setInterval(check, CHECK_EVERY)
    sw.register('/sw.js', { scope: '/', updateViaCache: 'none' }).then(
      (r) => (registration = r),
      () => undefined, // no service worker, no offline; Melon works as before
    )
    return () => {
      sw.removeEventListener('controllerchange', onChange)
      document.removeEventListener('visibilitychange', onVisible)
      clearInterval(timer)
    }
  }, [])

  return null
}
