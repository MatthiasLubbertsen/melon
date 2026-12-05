// Generates web/src/content/nlmap.ts: a compact, pre-projected map of the
// Netherlands (provinces and municipalities, incl. the Wadden islands) from
// the PDOK / CBS gebiedsindelingen OGC API (https://api.pdok.nl/cbs/gebiedsindelingen/ogc/v1/api).
// It uses the current year's borders, or last year's while the new year's are
// not published yet. No arguments, needs network.
//
// Run from the repo root:
//   node web/scripts/gen-nlmap.cjs
const fs = require('fs')
const path = require('path')

const API = 'https://api.pdok.nl/cbs/gebiedsindelingen/ogc/v1'
const OUT = path.join(__dirname, '../src/content/nlmap.ts')

const COS_LAT = Math.cos((52.1 * Math.PI) / 180)
const HEIGHT = 690 // map height in the viewBox, before padding
const PAD = 5
const TOLERANCE = 0.4 // Douglas-Peucker tolerance in viewBox units
const MIN_AREA = 2 // drop rings smaller than this (square viewBox units)

/** Every feature of a layer for one year, following the API's "next" links page by page. */
async function year(name, jaarcode) {
  const features = []
  let url = `${API}/collections/${name}/items?f=json&jaarcode=${jaarcode}&limit=1000`
  while (url) {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`${name} ${jaarcode}: HTTP ${res.status}`)
    const page = await res.json()
    features.push(...page.features)
    url = page.links?.find((l) => l.rel === 'next')?.href
  }
  return features
}

let usedYear = 0

/** The current year's borders. Early in January the new year is not there yet: use the year before. */
async function layer(name) {
  const now = new Date().getUTCFullYear()
  for (const jaarcode of [now, now - 1]) {
    const features = await year(name, jaarcode)
    if (features.length) {
      console.log(`${name}: ${features.length} features, ${jaarcode}`)
      usedYear = Math.max(usedYear, jaarcode)
      return features
    }
  }
  throw new Error(`${name}: no features for ${now} or ${now - 1}`)
}

const polys = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates)

function dp(pts, tol) {
  if (pts.length < 3) return pts
  const keep = new Uint8Array(pts.length)
  keep[0] = keep[pts.length - 1] = 1
  const stack = [[0, pts.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()
    const [ax, ay] = pts[a], [bx, by] = pts[b]
    const dx = bx - ax, dy = by - ay
    const len = Math.hypot(dx, dy)
    let max = 0, idx = -1
    for (let i = a + 1; i < b; i++) {
      const d = len === 0
        ? Math.hypot(pts[i][0] - ax, pts[i][1] - ay)
        : Math.abs(dy * (pts[i][0] - ax) - dx * (pts[i][1] - ay)) / len
      if (d > max) { max = d; idx = i }
    }
    if (max > tol) { keep[idx] = 1; stack.push([a, idx], [idx, b]) }
  }
  return pts.filter((_, i) => keep[i])
}

const area = (r) => {
  let a = 0
  for (let i = 0, n = r.length; i < n; i++) {
    const p = r[i], q = r[(i + 1) % n]
    a += p[0] * q[1] - q[0] * p[1]
  }
  return a / 2
}

// Numbers are tenths of a unit. Relative path: one M, then implicit l pairs.
const fmt = (t) => String(t / 10).replace(/^(-?)0\./, '$1.')
function ringPath(pts) {
  let s = 'M' + fmt(pts[0][0]) + ' ' + fmt(pts[0][1]) + 'l'
  let prev = ''
  for (let i = 1; i < pts.length; i++) {
    for (const v of [pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]]) {
      const t = fmt(v)
      s += prev && !t.startsWith('-') ? ' ' + t : t
      prev = t
    }
  }
  return s + 'z'
}

async function main() {
  const [prov, gem] = await Promise.all([layer('provincie_gegeneraliseerd'), layer('gemeente_gegeneraliseerd')])

  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity
  for (const f of prov) for (const p of polys(f.geometry)) for (const [lon, lat] of p[0]) {
    minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon)
    minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat)
  }
  const k = Math.round((HEIGHT / (maxLat - minLat)) * 100) / 100
  const lon0 = Math.round((minLon - PAD / (COS_LAT * k)) * 1e4) / 1e4
  const lat0 = Math.round((maxLat + PAD / k) * 1e4) / 1e4
  const width = Math.ceil((maxLon - lon0) * COS_LAT * k + PAD)
  const height = Math.ceil((lat0 - minLat) * k + PAD)
  const proj = (lon, lat) => [(lon - lon0) * COS_LAT * k, -(lat - lat0) * k]

  function shape(geom) {
    const out = []
    for (const poly of polys(geom)) {
      for (const r of poly) {
        const pts = r.map(([lon, lat]) => proj(lon, lat))
        if (Math.abs(area(pts)) < MIN_AREA) continue
        const q = []
        for (const [x, y] of dp(pts, TOLERANCE)) {
          const p = [Math.round(x * 10), Math.round(y * 10)]
          const l = q[q.length - 1]
          if (!l || l[0] !== p[0] || l[1] !== p[1]) q.push(p)
        }
        if (q.length > 1 && q[0][0] === q[q.length - 1][0] && q[0][1] === q[q.length - 1][1]) q.pop()
        if (q.length >= 3) out.push(ringPath(q))
      }
    }
    return out.join('')
  }

  const items = (feats) => feats
    .map((f) => ({ name: f.properties.statnaam, d: shape(f.geometry) }))
    .filter((x) => x.d)
    .sort((a, b) => a.name.localeCompare(b.name, 'nl'))
  const nm = (n) => "'" + n.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"
  const row = (x) => `  { name: ${nm(x.name)}, d: '${x.d}' },`

  const src = `// Generated by web/scripts/gen-nlmap.cjs from PDOK / CBS gebiedsindelingen ${usedYear}. Do not edit by hand.
export const NL_VIEWBOX = '0 0 ${width} ${height}'

// Equirectangular, scaled for latitude: x = (lon - lon0) * cosLat * k, y = -(lat - lat0) * k.
export const NL_PROJECTION = { lon0: ${lon0}, lat0: ${lat0}, k: ${k}, cosLat: ${COS_LAT} }

export function projectNL(lon: number, lat: number): [number, number] {
  const { lon0, lat0, k, cosLat } = NL_PROJECTION
  return [(lon - lon0) * cosLat * k, -(lat - lat0) * k]
}

export const NL_PROVINCES: { name: string; d: string }[] = [
${items(prov).map(row).join('\n')}
]

export const NL_MUNICIPALITIES: { name: string; d: string }[] = [
${items(gem).map(row).join('\n')}
]
`
  fs.writeFileSync(OUT, src)
  console.log(`wrote ${OUT}: ${(src.length / 1024).toFixed(1)} KB, ${prov.length} provinces, ${gem.length} municipalities`)
}

main().catch((e) => { console.error(e); process.exit(1) })
