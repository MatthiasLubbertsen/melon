/**
 * Finds links in plain text, such as feedback messages: web addresses, and
 * feedback threads, either as a bare id (fb_...) or as Melon's own link to
 * one (https://<this site>/admin/feedback/fb_...).
 */

export type TextPart = { kind: 'text'; text: string } | { kind: 'url'; href: string; text: string } | { kind: 'feedback'; id: string; text: string }

const feedbackId = 'fb_[a-z0-9]{12}'
// A URL ends before trailing punctuation, so "zie https://x.nl/a." links to /a.
const pattern = new RegExp(`(https?://[^\\s<>"]*[^\\s<>".,;:!?'")\\]}])|\\b(${feedbackId})\\b`, 'g')
const feedbackPath = new RegExp(`^/admin/feedback/(${feedbackId})/?$`)

/** The thread a URL points at, when it is a feedback link on this site. */
export function feedbackLinkId(href: string, origin = typeof window === 'undefined' ? '' : window.location.origin): string | null {
  try {
    const u = new URL(href)
    if (u.origin !== origin) return null
    return feedbackPath.exec(u.pathname)?.[1] ?? null
  } catch {
    return null
  }
}

export function linkify(text: string): TextPart[] {
  const out: TextPart[] = []
  let at = 0
  for (const m of text.matchAll(pattern)) {
    if (m.index > at) out.push({ kind: 'text', text: text.slice(at, m.index) })
    if (m[2]) {
      out.push({ kind: 'feedback', id: m[2], text: m[2] })
    } else {
      const id = feedbackLinkId(m[1])
      out.push(id ? { kind: 'feedback', id, text: m[1] } : { kind: 'url', href: m[1], text: m[1] })
    }
    at = m.index + m[0].length
  }
  if (at < text.length) out.push({ kind: 'text', text: text.slice(at) })
  return out
}

/** The address that opens a feedback thread in the admin dashboard. */
export const feedbackPermalink = (id: string) => `${window.location.origin}/admin/feedback/${id}`

/**
 * A short, readable label for a long web address, such as a Slack link:
 * the site and the start of the path. The link itself keeps the full address.
 */
export function shortLinkLabel(href: string, max = 40): string {
  let label = href
  try {
    const u = new URL(href)
    label = u.host.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname) + u.search + u.hash
  } catch {
    // Not a URL after all: shorten it as it is.
  }
  return label.length > max ? `${label.slice(0, max - 1)}…` : label
}

/** Messages closer together than this, from the same side, read as one group. */
export const GROUP_GAP_MS = 5 * 60_000
