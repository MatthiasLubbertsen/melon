// Melon's service worker. vite.config.ts copies this to dist/sw.js at build
// time and fills in BUILD (a hash of everything that ships) and PRECACHE (the
// files the app needs to start). Because BUILD changes with every deploy, the
// browser sees a new sw.js, installs it, and the new version replaces the old
// one at once (skipWaiting + claim). Nothing here outlives a deploy except the
// data cache, which is only ever a fallback.
//
// What is cached, and why:
//   app files      precached per build, served when the server is down
//   /assets/*      content-hashed, so cache first is always right
//   schedule etc.  network first; the last good copy is the fallback when the
//                  server is unreachable, and says how old it is
// What is never touched: /api/app (except the session, see below), /admin's
// data, /calendar, /mcp, /oauth, /.well-known, the API spec, and every request
// that is not a GET.

const BUILD = '__BUILD__'
const PRECACHE = /* __PRECACHE__ */ ['/']

const APP = `melon-app-${BUILD}`
const DATA = 'melon-data'
const APP_URL = '/'
const PRECACHED = new Set(PRECACHE)

// Reads that are worth showing when the server is gone. Everything else fails
// the normal way. The account id is in the URL, so linked accounts never mix.
const SESSION = '/api/app/session'
const ACCOUNT_DATA = /^\/api\/v1\/accounts\/([^/]+)\/(schedule|homework|detentions|announcements)$/
// Not pages of the app: the browser should get whatever the server says.
// Files (anything with an extension) are not pages either.
const NOT_APP = /^\/(api|calendar|mcp|\.well-known)(\/|$)|^\/oauth\/(register|token|revoke)$|\.[a-z0-9]+$/i
// Requests after which the cached copies belong to someone else (or no one).
const IDENTITY_CHANGE = /^\/api\/app\/(login|logout|session|admin\/stop|admin\/profiles\/[^/]+\/impersonate|accounts\/[^/]+)$/

const NAVIGATE_TIMEOUT = 5000
const DATA_TIMEOUT = 8000
const MAX_DATA_ENTRIES = 80
const CACHED_AT = 'X-Melon-Cached-At'
const OUTAGE = 'X-Melon-Outage' // 'down' (the host answered, Melon did not) or 'network' (no answer)

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(APP)
      // 'reload' skips the HTTP cache, so a build is never assembled from old files.
      // One failed file fails the install, and the previous version keeps running.
      await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })))
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('melon-app-') && name !== APP) await caches.delete(name)
      }
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  const path = url.pathname

  if (req.method !== 'GET') {
    if (IDENTITY_CHANGE.test(path)) event.respondWith(changeIdentity(event, req))
    return
  }
  if (req.mode === 'navigate') {
    if (!NOT_APP.test(path)) event.respondWith(openApp(req))
    return
  }
  if (path.startsWith('/assets/') || PRECACHED.has(path)) {
    event.respondWith(fromShell(req))
  } else if (path === SESSION || ACCOUNT_DATA.test(path)) {
    event.respondWith(readData(event, req, url))
  }
})

// A page the browser opens: always ask the server first, so a deploy shows up
// at once. If it is down (or too slow, or answers 5xx) the saved app files open
// instead and the app finds its data on its own.
async function openApp(req) {
  const res = await withTimeout(fetch(req), NAVIGATE_TIMEOUT)
  // Melon's pages are HTML. A 5xx, or anything else (a host's plain "Bad Gateway", even with status 200), is not Melon.
  if (res && res.status < 500 && /html/.test(res.headers.get('Content-Type') || '')) return res
  const app = await (await caches.open(APP)).match(APP_URL)
  return app || res || offlinePage()
}

async function fromShell(req) {
  const cache = await caches.open(APP)
  const hit = await cache.match(req)
  if (hit) return hit
  const res = await fetch(req)
  // Chunks the precache did not list (the admin page, say) are kept for next time.
  if (res.ok && req.url.includes('/assets/')) await cache.put(req, res.clone())
  return res
}

// Network first. Melon's own answers, errors included, always pass through:
// the app knows what to do with "Zermelo is unreachable". Melon answers these
// requests in JSON, so only a server that cannot be reached, or anything that
// is not JSON (the host's bare 502 page, empty or not, with whatever status),
// counts as down.
async function readData(event, req, url) {
  const res = await withTimeout(fetch(req), DATA_TIMEOUT)
  if (res && !isOutage(res)) {
    if (res.ok) {
      if (url.pathname === SESSION) await rememberSession(res)
      else event.waitUntil(rememberData(url, res.clone())) // cloned now: the page is about to read res
    }
    return res
  }
  // Why the server is not there: it answered with something that is not Melon
  // (its host is up, Melon is down), or it could not be reached at all.
  const outage = res ? 'down' : 'network'
  const cache = await caches.open(DATA)
  const hit = await cache.match(key(url))
  if (hit) return withHeader(hit, OUTAGE, outage)
  return new Response(JSON.stringify({ error: { code: 'offline', message: 'offline' } }), {
    status: 503,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', [OUTAGE]: outage },
  })
}

function withHeader(res, name, value) {
  const headers = new Headers(res.headers)
  headers.set(name, value)
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

// Signing out, switching profile, erasing or unlinking: whatever was kept for
// the old identity goes, once the server has agreed.
async function changeIdentity(event, req) {
  const res = await fetch(req)
  if (res.ok) event.waitUntil(clearData())
  return res
}

async function rememberSession(res) {
  let session
  try {
    session = (await res.clone().json()).data
  } catch {
    return
  }
  // Nobody signed in, or an admin looking at someone else's Melon: keep nothing.
  if (!session || session.impersonating || !session.accounts || session.accounts.length === 0) return clearData()
  const ids = new Set(session.accounts.map((a) => a.id))
  const cache = await caches.open(DATA)
  // Accounts that are gone (unlinked elsewhere, another profile): drop their data.
  for (const r of await cache.keys()) {
    const m = ACCOUNT_DATA.exec(new URL(r.url).pathname)
    if (m && !ids.has(m[1])) await cache.delete(r)
  }
  await store(cache, key(new URL(res.url)), res)
}

async function rememberData(url, res) {
  const cache = await caches.open(DATA)
  // Only for accounts the cached session lists: no session (signed out, or an
  // admin viewing as someone) means nothing is kept.
  const session = await cache.match(SESSION)
  if (!session) return
  const m = ACCOUNT_DATA.exec(url.pathname)
  try {
    const accounts = (await session.json()).data.accounts
    if (!m || !accounts.some((a) => a.id === m[1])) return
  } catch {
    return
  }
  await store(cache, key(url), res)
  const keys = await cache.keys()
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_DATA_ENTRIES))) {
    if (new URL(old.url).pathname !== SESSION) await cache.delete(old)
  }
}

// Stored with the time it was saved, which the app shows when it is used.
async function store(cache, request, res) {
  const headers = new Headers(res.headers)
  headers.set(CACHED_AT, String(Date.now()))
  await cache.put(request, new Response(await res.clone().arrayBuffer(), { status: res.status, statusText: res.statusText, headers }))
}

async function clearData() {
  await caches.delete(DATA)
}

const key = (url) => new Request(url.pathname + url.search)

function isOutage(res) {
  return !/json/.test(res.headers.get('Content-Type') || '')
}

// Resolves to null on a network error or when it takes too long.
function withTimeout(promise, ms) {
  return Promise.race([promise.catch(() => null), new Promise((resolve) => setTimeout(resolve, ms, null))])
}

// Only reached if the saved app files are somehow missing.
function offlinePage() {
  const nl = (self.navigator.language || '').startsWith('nl')
  const title = nl ? 'Melon is even offline' : 'Melon is offline for a moment'
  const text = nl ? 'Probeer het over een paar minuten opnieuw.' : 'Try again in a few minutes.'
  const retry = nl ? 'Opnieuw proberen' : 'Try again'
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Melon</title><body style="font:16px system-ui;display:grid;min-height:100dvh;place-items:center;text-align:center;margin:0;padding:1rem"><div><h1>${title}</h1><p>${text}</p><button onclick="location.reload()" style="font:inherit;padding:.6rem 1.2rem">${retry}</button></div>`
  return new Response(html, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
}
