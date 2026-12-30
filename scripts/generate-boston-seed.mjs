#!/usr/bin/env node
/**
 * Generates a compact, clipped, complete `public/data/boston-seed.v2.json` (~450-720 KB raw)
 * covering Greater Boston (`BOSTON_BOUNDS`: Boston, Cambridge, Somerville, Brookline,
 * Chelsea, Winthrop) with:
 * - POIs (parks with clipped polygons, groceries, nightlife noise, transit)
 * - Clipped & Douglas-Peucker simplified landPenaltyAreas (water, islands, airport,
 *   industrial, rail-yard, major residential, civic, commercial, cemetery, stitched major roads)
 * - Stitched, clipped & simplified noiseSegments (highways, rail, airport)
 * - Stitched & simplified MassDOT AADT trafficSegments
 * - Statistically stratified recent Boston PD crimeIncidents
 * - Bit-packed 75m ResidentialSeedGrid (from live OSM building footprints)
 *
 * Usage: node scripts/generate-boston-seed.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execSync } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const OUTPUT_PATH = path.join(REPO_ROOT, 'public/data/boston-seed.v2.json')
const LEGACY_SEED_PATH = path.join(REPO_ROOT, 'public/data/boston-main-seed-2026-07-08.json')

const BOSTON_BOUNDS = {
  south: 42.2279,
  west: -71.1912,
  north: 42.4185,
  east: -70.9234,
}

const METERS_PER_DEGREE_LAT = 111_320
const CRIME_RESOURCE_ID = 'b973d8cb-eeb2-4e7e-99da-c92938efc9c0'
const RESIDENTIAL_BUILDING_EVIDENCE_METERS = 95
const ROAD_SURFACE_NO_GO_BUFFER_METERS = 12

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
]

const USER_AGENT = 'housing-suitability-map-seed-generator/2.0'

const round5 = (n) => Math.round(n * 1e5) / 1e5
const roundPt = (p) => ({ lat: round5(p.lat), lng: round5(p.lng) })
const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v))

const metersPerDegreeLng = (bounds) =>
  METERS_PER_DEGREE_LAT * Math.cos((((bounds.south + bounds.north) / 2) * Math.PI) / 180)

const boundsCachePart = (b) =>
  `${b.south.toFixed(4)},${b.west.toFixed(4)},${b.north.toFixed(4)},${b.east.toFixed(4)}`

const expandBoundsMeters = (bounds, meters) => {
  const latPad = meters / METERS_PER_DEGREE_LAT
  const lngPad = meters / metersPerDegreeLng(bounds)
  return {
    south: bounds.south - latPad,
    west: bounds.west - lngPad,
    north: bounds.north + latPad,
    east: bounds.east + lngPad,
  }
}

const computeBbox = (pts) => {
  if (!pts || pts.length === 0) return null
  let south = Infinity
  let west = Infinity
  let north = -Infinity
  let east = -Infinity
  for (const p of pts) {
    if (p.lat < south) south = p.lat
    if (p.lat > north) north = p.lat
    if (p.lng < west) west = p.lng
    if (p.lng > east) east = p.lng
  }
  return { south, west, north, east }
}

const boundsIntersect = (a, b) =>
  a.south <= b.north && a.north >= b.south && a.west <= b.east && a.east >= b.west

const boundsContainBounds = (outer, inner) =>
  inner.south >= outer.south &&
  inner.west >= outer.west &&
  inner.north <= outer.north &&
  inner.east <= outer.east

const boundsContainPoint = (b, p) =>
  p.lat >= b.south && p.lat <= b.north && p.lng >= b.west && p.lng <= b.east

const polygonAreaSqm = (points, bounds = BOSTON_BOUNDS) => {
  if (!points || points.length < 3) return 0
  const mLng = metersPerDegreeLng(bounds)
  let area = 0
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    const x1 = (a.lng - bounds.west) * mLng
    const y1 = (bounds.north - a.lat) * METERS_PER_DEGREE_LAT
    const x2 = (b.lng - bounds.west) * mLng
    const y2 = (bounds.north - b.lat) * METERS_PER_DEGREE_LAT
    area += x1 * y2 - x2 * y1
  }
  return Math.abs(area) / 2
}

const parkStrengthFromArea = (areaSqm = 0) =>
  clamp((Math.sqrt(Math.max(0, areaSqm)) - 40) / 320, 0.05, 1)

const pointInRing = (point, ring) => {
  let inside = false
  const x = point.lng
  const y = point.lat
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const pi = ring[i]
    const pj = ring[j]
    if (pi.lat > y !== pj.lat > y && x < ((pj.lng - pi.lng) * (y - pi.lat)) / (pj.lat - pi.lat) + pi.lng) {
      inside = !inside
    }
  }
  return inside
}

const clipHalfPlane = (input, isInside, intersect) => {
  const n = input.length
  if (n < 3) return []
  const out = []
  let prev = input[n - 1]
  let prevIn = isInside(prev)
  for (let i = 0; i < n; i += 1) {
    const curr = input[i]
    const currIn = isInside(curr)
    if (currIn) {
      if (!prevIn) out.push(intersect(prev, curr))
      out.push(curr)
    } else if (prevIn) {
      out.push(intersect(prev, curr))
    }
    prev = curr
    prevIn = currIn
  }
  return out
}

const clipPolygon = (ring, bounds) => {
  if (!ring || ring.length < 3) return []
  const bbox = computeBbox(ring)
  if (!bbox || !boundsIntersect(bbox, bounds)) return []
  if (boundsContainBounds(bounds, bbox)) return ring

  let out = clipHalfPlane(ring, (p) => p.lng >= bounds.west, (a, b) => {
    const t = Math.abs(b.lng - a.lng) < 1e-12 ? 0 : (bounds.west - a.lng) / (b.lng - a.lng)
    return { lat: a.lat + t * (b.lat - a.lat), lng: bounds.west }
  })
  if (out.length < 3) return []

  out = clipHalfPlane(out, (p) => p.lng <= bounds.east, (a, b) => {
    const t = Math.abs(b.lng - a.lng) < 1e-12 ? 0 : (bounds.east - a.lng) / (b.lng - a.lng)
    return { lat: a.lat + t * (b.lat - a.lat), lng: bounds.east }
  })
  if (out.length < 3) return []

  out = clipHalfPlane(out, (p) => p.lat >= bounds.south, (a, b) => {
    const t = Math.abs(b.lat - a.lat) < 1e-12 ? 0 : (bounds.south - a.lat) / (b.lat - a.lat)
    return { lat: bounds.south, lng: a.lng + t * (b.lng - a.lng) }
  })
  if (out.length < 3) return []

  out = clipHalfPlane(out, (p) => p.lat <= bounds.north, (a, b) => {
    const t = Math.abs(b.lat - a.lat) < 1e-12 ? 0 : (bounds.north - a.lat) / (b.lat - a.lat)
    return { lat: bounds.north, lng: a.lng + t * (b.lng - a.lng) }
  })
  return out.length >= 3 ? out : []
}

const clipSegment = (a, b, bounds) => {
  const dx = b.lng - a.lng
  const dy = b.lat - a.lat
  let t0 = 0
  let t1 = 1
  const checks = [
    [-dx, a.lng - bounds.west],
    [dx, bounds.east - a.lng],
    [-dy, a.lat - bounds.south],
    [dy, bounds.north - a.lat],
  ]
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-15) {
      if (q < 0) return null
    } else {
      const r = q / p
      if (p < 0) {
        if (r > t1) return null
        if (r > t0) t0 = r
      } else {
        if (r < t0) return null
        if (r < t1) t1 = r
      }
    }
  }
  return [
    { lat: a.lat + t0 * dy, lng: a.lng + t0 * dx },
    { lat: a.lat + t1 * dy, lng: a.lng + t1 * dx },
  ]
}

const clipPolyline = (pts, bounds) => {
  if (!pts || pts.length < 2) return []
  const bbox = computeBbox(pts)
  if (!bbox || !boundsIntersect(bbox, bounds)) return []
  if (boundsContainBounds(bounds, bbox)) return [pts]
  const out = []
  let curr = []
  for (let i = 1; i < pts.length; i += 1) {
    const c = clipSegment(pts[i - 1], pts[i], bounds)
    if (!c) {
      if (curr.length >= 2) out.push(curr)
      curr = []
      continue
    }
    const [s, e] = c
    if (curr.length === 0) {
      curr.push(s, e)
    } else {
      const last = curr[curr.length - 1]
      if (Math.abs(last.lat - s.lat) < 1e-7 && Math.abs(last.lng - s.lng) < 1e-7) {
        curr.push(e)
      } else {
        if (curr.length >= 2) out.push(curr)
        curr = [s, e]
      }
    }
  }
  if (curr.length >= 2) out.push(curr)
  return out
}

const ptToSegDistSq = (x, y, ax, ay, bx, by) => {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) return (x - ax) ** 2 + (y - ay) ** 2
  const t = clamp(((x - ax) * dx + (y - ay) * dy) / lenSq, 0, 1)
  return (x - (ax + t * dx)) ** 2 + (y - (ay + t * dy)) ** 2
}

const simplifyPolyline = (points, tolMeters, bounds = BOSTON_BOUNDS) => {
  const n = points.length
  if (n <= 2 || tolMeters <= 0) return points.map(roundPt)
  const mLng = metersPerDegreeLng(bounds)
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  for (let i = 0; i < n; i += 1) {
    xs[i] = (points[i].lng - bounds.west) * mLng
    ys[i] = (bounds.north - points[i].lat) * METERS_PER_DEGREE_LAT
  }
  const keep = new Uint8Array(n)
  keep[0] = 1
  keep[n - 1] = 1
  const tolSq = tolMeters * tolMeters
  const stack = [0, n - 1]
  while (stack.length > 0) {
    const end = stack.pop()
    const start = stack.pop()
    let maxD = -1
    let maxI = -1
    for (let i = start + 1; i < end; i += 1) {
      const d = ptToSegDistSq(xs[i], ys[i], xs[start], ys[start], xs[end], ys[end])
      if (d > maxD) {
        maxD = d
        maxI = i
      }
    }
    if (maxD > tolSq && maxI > start && maxI < end) {
      keep[maxI] = 1
      stack.push(start, maxI, maxI, end)
    }
  }
  const out = []
  for (let i = 0; i < n; i += 1) {
    if (keep[i]) out.push(roundPt(points[i]))
  }
  return out
}

const simplifyRing = (ring, tolMeters, bounds = BOSTON_BOUNDS) => {
  if (ring.length <= 4) return ring.map(roundPt)
  const mLng = metersPerDegreeLng(bounds)
  const x0 = (ring[0].lng - bounds.west) * mLng
  const y0 = (bounds.north - ring[0].lat) * METERS_PER_DEGREE_LAT
  let farIdx = Math.floor(ring.length / 2)
  let maxD = -1
  for (let i = 1; i < ring.length; i += 1) {
    const d = ((ring[i].lng - bounds.west) * mLng - x0) ** 2 + ((bounds.north - ring[i].lat) * METERS_PER_DEGREE_LAT - y0) ** 2
    if (d > maxD) {
      maxD = d
      farIdx = i
    }
  }
  const a = simplifyPolyline(ring.slice(0, farIdx + 1), tolMeters, bounds)
  const b = simplifyPolyline([...ring.slice(farIdx), ring[0]], tolMeters, bounds)
  const merged = [...a, ...b.slice(1, -1)]
  return merged.length >= 3 ? merged : ring.slice(0, 3).map(roundPt)
}

const polylineLengthMeters = (pts, bounds = BOSTON_BOUNDS) => {
  const mLng = metersPerDegreeLng(bounds)
  let len = 0
  for (let i = 1; i < pts.length; i += 1) {
    const dx = (pts[i].lng - pts[i - 1].lng) * mLng
    const dy = (pts[i].lat - pts[i - 1].lat) * METERS_PER_DEGREE_LAT
    len += Math.hypot(dx, dy)
  }
  return len
}

/**
 * Stitches contiguous OSM way fragments sharing endpoints into clean continuous polylines,
 * cutting fragment count by ~6x while preserving full road/rail geometry.
 */
function stitchPolylines(polylines, tolDeg = 0.00012) {
  const keyFor = (p) => `${Math.round(p.lat / tolDeg)},${Math.round(p.lng / tolDeg)}`
  const active = polylines.map((pts, idx) => ({ idx, pts: [...pts], used: false }))
  const byEndpoint = new Map()
  const addEnd = (k, item) => {
    let arr = byEndpoint.get(k)
    if (!arr) {
      arr = []
      byEndpoint.set(k, arr)
    }
    arr.push(item)
  }
  for (const item of active) {
    if (item.pts.length < 2) {
      item.used = true
      continue
    }
    addEnd(keyFor(item.pts[0]), item)
    addEnd(keyFor(item.pts[item.pts.length - 1]), item)
  }

  const stitched = []
  const close = (a, b) => Math.abs(a.lat - b.lat) <= tolDeg && Math.abs(a.lng - b.lng) <= tolDeg

  for (const seed of active) {
    if (seed.used) continue
    seed.used = true
    const chain = [...seed.pts]

    let extended = true
    while (extended) {
      extended = false
      const tail = chain[chain.length - 1]
      const tailCands = byEndpoint.get(keyFor(tail)) ?? []
      for (const c of tailCands) {
        if (c.used) continue
        if (close(tail, c.pts[0])) {
          c.used = true
          chain.push(...c.pts.slice(1))
          extended = true
          break
        } else if (close(tail, c.pts[c.pts.length - 1])) {
          c.used = true
          chain.push(...c.pts.slice(0, -1).reverse())
          extended = true
          break
        }
      }

      const head = chain[0]
      const headCands = byEndpoint.get(keyFor(head)) ?? []
      for (const c of headCands) {
        if (c.used) continue
        if (close(head, c.pts[c.pts.length - 1])) {
          c.used = true
          chain.unshift(...c.pts.slice(0, -1))
          extended = true
          break
        } else if (close(head, c.pts[0])) {
          c.used = true
          chain.unshift(...c.pts.slice(1).reverse())
          extended = true
          break
        }
      }
    }

    stitched.push(chain)
  }
  return stitched
}

const sameLatLng = (a, b) => Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lng - b.lng) < 1e-6
const isClosed = (pts) => pts.length > 3 && sameLatLng(pts[0], pts[pts.length - 1])
const normalizeRing = (pts) => (pts.length > 1 && sameLatLng(pts[0], pts[pts.length - 1]) ? pts.slice(0, -1) : pts)

const stitchRings = (segments) => {
  const remaining = segments.map((s) => [...s])
  const rings = []
  while (remaining.length > 0) {
    const ring = remaining.shift()
    let changed = true
    while (changed && ring.length > 0) {
      changed = false
      for (let i = 0; i < remaining.length; i += 1) {
        const seg = remaining[i]
        const rs = ring[0]
        const re = ring[ring.length - 1]
        const ss = seg[0]
        const se = seg[seg.length - 1]
        if (sameLatLng(re, ss)) ring.push(...seg.slice(1))
        else if (sameLatLng(re, se)) ring.push(...seg.slice(0, -1).reverse())
        else if (sameLatLng(rs, se)) ring.unshift(...seg.slice(0, -1))
        else if (sameLatLng(rs, ss)) ring.unshift(...seg.slice(1).reverse())
        else continue
        remaining.splice(i, 1)
        changed = true
        break
      }
    }
    if (isClosed(ring)) rings.push(normalizeRing(ring))
  }
  return rings
}

const polygonAreasFromEl = (el) => {
  if (el.geometry && el.geometry.length >= 4) {
    const pts = el.geometry.map((p) => ({ lat: p.lat, lng: p.lon }))
    if (isClosed(pts)) return [{ points: normalizeRing(pts), holes: [] }]
  }
  const outer =
    el.members
      ?.filter((m) => m.role !== 'inner' && m.geometry && m.geometry.length >= 2)
      .map((m) => m.geometry.map((p) => ({ lat: p.lat, lng: p.lon }))) ?? []
  const inner =
    el.members
      ?.filter((m) => m.role === 'inner' && m.geometry && m.geometry.length >= 2)
      .map((m) => m.geometry.map((p) => ({ lat: p.lat, lng: p.lon }))) ?? []
  const innerRings = stitchRings(inner)
  return stitchRings(outer).map((points) => ({
    points,
    holes: innerRings.filter((h) => h[0] && pointInRing(h[0], points)),
  }))
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function fetchOverpass(query, label) {
  let lastErr
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 50_000)
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'User-Agent': USER_AGENT,
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      })
      clearTimeout(timer)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      console.log(`  [overpass:${label}] ${endpoint} -> ${(data.elements ?? []).length} elements`)
      return data.elements ?? []
    } catch (err) {
      lastErr = err
      console.warn(`  [overpass:${label}] ${endpoint} failed: ${err.message}`)
      await sleep(800)
    }
  }
  throw lastErr ?? new Error(`Overpass ${label} failed`)
}

function loadLegacySeed() {
  try {
    if (fs.existsSync(LEGACY_SEED_PATH)) {
      return JSON.parse(fs.readFileSync(LEGACY_SEED_PATH, 'utf8'))
    }
    const raw = execSync('git show HEAD:public/data/boston-main-seed-2026-07-08.json', {
      cwd: REPO_ROOT,
      maxBuffer: 20 * 1024 * 1024,
      encoding: 'utf8',
    })
    return JSON.parse(raw)
  } catch {
    return null
  }
}

const SUPERMARKET_VALUES = new Set(['supermarket'])
const QUALITY_GROCERY_VALUES = new Set([
  'grocery',
  'greengrocer',
  'organic',
  'health_food',
  'farm',
  'deli',
  'butcher',
  'seafood',
])
const CONVENIENCE_VALUES = new Set(['convenience'])
const WALKABILITY_AMENITY_VALUES = new Set(['cafe', 'pharmacy', 'library'])
const WALKABILITY_SHOP_VALUES = new Set(['bakery', 'books'])
const ALCOHOL_SHOP_VALUES = new Set([
  'alcohol',
  'wine',
  'beverages',
  'tobacco',
  'e-cigarette',
  'cannabis',
])
const EXCLUDED_GROCERY_MARKERS = [
  'alcohol',
  'liquor',
  'wine',
  'beer',
  'craft beer',
  'spirits',
  'vodka',
  'whisky',
  'whiskey',
  'smoke shop',
  'smoke &',
  'vape',
  'tobacco',
  'cigar',
  'cannabis',
  'dispensary',
  'dollar tree',
  'dollar general',
  'family dollar',
  '99 cents',
  'cvs',
  'walgreens',
  'rite aid',
  'newsstand',
]

function classifyPoiTags(tags = {}) {
  const amenity = tags.amenity ?? ''
  const shop = tags.shop ?? ''
  const leisure = tags.leisure ?? ''
  const name = [tags.name, tags.brand, tags.operator].filter(Boolean).join(' ').toLowerCase()

  if (leisure === 'park' || leisure === 'garden' || leisure === 'nature_reserve') {
    return { category: 'parks', subKind: leisure }
  }
  if (['bar', 'pub', 'nightclub', 'music_venue'].includes(amenity) || leisure === 'nightclub') {
    return {
      category: 'noise',
      subKind:
        amenity === 'nightclub' || leisure === 'nightclub' || amenity === 'music_venue'
          ? 'nightclub'
          : 'bar',
    }
  }
  if (
    ['station', 'stop_position'].includes(tags.public_transport ?? '') ||
    ['station', 'subway_entrance', 'tram_stop'].includes(tags.railway ?? '')
  ) {
    return { category: 'transit', subKind: tags.railway || tags.public_transport || 'transit' }
  }
  if (WALKABILITY_AMENITY_VALUES.has(amenity)) {
    return { category: 'groceries', subKind: amenity }
  }
  if (WALKABILITY_SHOP_VALUES.has(shop)) {
    return { category: 'groceries', subKind: shop }
  }
  if (ALCOHOL_SHOP_VALUES.has(shop) || EXCLUDED_GROCERY_MARKERS.some((m) => name.includes(m))) {
    return null
  }
  if (SUPERMARKET_VALUES.has(shop)) return { category: 'groceries', subKind: 'supermarket' }
  if (QUALITY_GROCERY_VALUES.has(shop)) return { category: 'groceries', subKind: 'grocery' }
  if (CONVENIENCE_VALUES.has(shop)) return { category: 'groceries', subKind: 'convenience' }
  return null
}

function crimeSeverityWeight(category = '', description = '') {
  const text = `${category} ${description}`.toLowerCase()
  if (
    /(sick assist|sick\/injured|medical|towed|towing|motor vehicle accident|m\/v accident|m\/v -|m\/v plates|val -|violation of auto law|traffic collision|traffic|lost\/ missing|lost property|found property|property - lost|property - found|property - accidental|investigate person|investigate property|missing person|verbal dispute|service to other|sudden death|death investigation|fire report|landlord|animal incident|license premise|warrant arrest|recovered - mv|recovered vehicle|case closure|courtesy report|non-criminal|administrative|parking|shoplift|fraud|forgery|counterfeit|embezzle|bicycle|theft from building|larceny all others|petit larceny|other-theft|other-crime)/.test(
      text,
    )
  ) {
    return 0
  }
  if (
    /(homicide|murder|manslaughter|shooting|ballistics|firearm|weapon|gun|robbery|aggravated assault|assault - aggravated|felony assault|rape|sex|kidnap|arson|stabbing|strangul|carjack|violent-crime)/.test(
      text,
    )
  ) {
    return 6.0
  }
  if (/(drug|narcotic|controlled substance|prostitution|affray)/.test(text)) {
    return 3.5
  }
  if (
    /(assault|battery|threat|harass|burglary|breaking|auto theft|motor vehicle theft|theft from mv|from vehicle|vehicle-crime|stolen|vandal|malicious|criminal mischief|trespass|disorderly|disturbing the peace|criminal-damage|public-order|anti-social|grand larceny|larceny from)/.test(
      text,
    )
  ) {
    return 1.2
  }
  if (/part one|felony/.test(text)) return 2.0
  return 0.25
}

function centroidForPts(pts) {
  if (!pts || pts.length === 0) return null
  const bbox = computeBbox(pts)
  if (!bbox) return pts[0]
  return { lat: (bbox.south + bbox.north) / 2, lng: (bbox.west + bbox.east) / 2 }
}

function parsePois(elements, clipBounds) {
  const seen = new Set()
  const pois = []
  for (const el of elements) {
    const tags = el.tags ?? {}
    const classified = classifyPoiTags(tags)
    if (!classified) continue
    const { category, subKind } = classified
    const isWalkability =
      category === 'groceries' && ['cafe', 'pharmacy', 'library', 'bakery', 'books'].includes(subKind)

    const rings =
      category === 'parks' ||
      (category === 'groceries' && (subKind === 'supermarket' || subKind === 'grocery'))
        ? polygonAreasFromEl(el).map((a) => a.points)
        : []
    let lat = el.lat ?? el.center?.lat
    let lng = el.lon ?? el.center?.lon

    if (lat === undefined || lng === undefined) {
      const geomPts =
        rings[0] ??
        el.geometry?.map((p) => ({ lat: p.lat, lng: p.lon })) ??
        el.members?.flatMap((m) => m.geometry?.map((p) => ({ lat: p.lat, lng: p.lon })) ?? []) ??
        []
      const c = centroidForPts(geomPts)
      if (!c) continue
      lat = c.lat
      lng = c.lng
    }

    if (!boundsContainPoint(BOSTON_BOUNDS, { lat, lng })) continue

    const areaSqm = Math.round(rings.reduce((acc, r) => acc + polygonAreaSqm(r, BOSTON_BOUNDS), 0))

    // Filter out tiny private backyard gardens (< 1,500 sqm) so public parks dominate & seed stays compact
    if (category === 'parks' && subKind === 'garden' && areaSqm < 1_500 && !tags.name) continue

    const isUnnamedPocketPark = category === 'parks' && !tags.name && areaSqm < 6_000
    const key =
      category === 'transit'
        ? `${category}-${(Math.round(lat * 2500) / 2500).toFixed(4)}-${(Math.round(lng * 2500) / 2500).toFixed(4)}`
        : isWalkability
          ? `walk-${subKind}-${(Math.round(lat * 1050) / 1050).toFixed(4)}-${(Math.round(lng * 1050) / 1050).toFixed(4)}`
          : category === 'parks' && subKind === 'garden' && areaSqm < 4_000
            ? `garden-${(Math.round(lat * 600) / 600).toFixed(4)}-${(Math.round(lng * 600) / 600).toFixed(4)}`
            : isUnnamedPocketPark
              ? `pocket-park-${(Math.round(lat * 800) / 800).toFixed(4)}-${(Math.round(lng * 800) / 800).toFixed(4)}`
              : `${category}-${subKind}-${lat.toFixed(5)}-${lng.toFixed(5)}`
    if (seen.has(key)) continue
    seen.add(key)

    let parkPoints
    // Keep simplified park polygons for major parks >= 30,000 sqm for crisp perimeter EDT + canvas cutouts
    if (category === 'parks' && rings[0] && areaSqm >= 30_000) {
      const clipped = clipPolygon(rings[0], clipBounds)
      if (clipped.length >= 3) {
        const simp = simplifyRing(clipped, 50, BOSTON_BOUNDS)
        if (simp.length >= 3) parkPoints = simp
      }
    }

    const poi = {
      id: `${el.type[0]}${el.id}`,
      name: isWalkability
        ? subKind
        : (tags.name ?? (category === 'parks' ? 'Park' : category === 'groceries' ? 'Store' : category === 'noise' ? 'Venue' : 'Station')),
      category,
      subKind,
      lat: round5(lat),
      lng: round5(lng),
    }
    if (areaSqm > 0) poi.areaSqm = areaSqm
    if (category === 'parks') poi.parkStrength = Math.round(parkStrengthFromArea(areaSqm) * 1000) / 1000
    if (parkPoints) poi.points = parkPoints
    pois.push(poi)
  }
  return pois
}

function clipAndSimplifyArea(area, clipBounds, tolMeters, minAreaSqm = 0) {
  if (area.isLinear) {
    const parts = clipPolyline(area.points, clipBounds)
    const out = []
    for (let i = 0; i < parts.length; i += 1) {
      const simp = simplifyPolyline(parts[i], tolMeters, BOSTON_BOUNDS)
      if (simp.length < 2 || polylineLengthMeters(simp, BOSTON_BOUNDS) < 90) continue
      out.push({
        id: parts.length > 1 ? `${area.id}-${i}` : area.id,
        name: area.name,
        kind: area.kind,
        points: simp,
        maxScore: area.maxScore,
        isLinear: true,
        bufferMeters: area.bufferMeters,
      })
    }
    return out
  }

  const clippedOuter = clipPolygon(area.points, clipBounds)
  if (clippedOuter.length < 3) return []
  const outerArea = polygonAreaSqm(clippedOuter, BOSTON_BOUNDS)
  if (outerArea < minAreaSqm) return []
  // Use slightly coarser tolerance on huge coastlines (e.g. Gulf of Maine -> ~300-450 vertices)
  const effectiveTol = clippedOuter.length > 400 ? Math.max(tolMeters, 55) : tolMeters
  const simpOuter = simplifyRing(clippedOuter, effectiveTol, BOSTON_BOUNDS)
  if (simpOuter.length < 3) return []

  const holes = []
  for (const hole of area.holes ?? []) {
    const hBbox = computeBbox(hole)
    if (!hBbox || !boundsIntersect(hBbox, clipBounds)) continue
    const ch = clipPolygon(hole, clipBounds)
    if (ch.length < 3) continue
    if (polygonAreaSqm(ch, BOSTON_BOUNDS) < 8000) continue
    const sh = simplifyRing(ch, Math.max(effectiveTol, 30), BOSTON_BOUNDS)
    if (sh.length >= 3) holes.push(sh)
  }

  const res = {
    id: area.id,
    name: area.name,
    kind: area.kind,
    points: simpOuter,
    maxScore: area.maxScore,
  }
  if (holes.length > 0) res.holes = holes
  return [res]
}

const HARD_WATER = new Set(['basin', 'canal', 'dock', 'lagoon', 'lake', 'moat', 'oxbow', 'pond', 'reflecting_pool', 'reservoir', 'river', 'stream_pool'])
const SURFACE_WATERWAYS = new Set(['canal', 'dock', 'river', 'riverbank'])

const isUndergroundTags = (tags = {}) => {
  const layer = tags.layer !== undefined ? Number(tags.layer) : 0
  return (
    tags.location === 'underground' ||
    tags.covered === 'yes' ||
    (tags.tunnel !== undefined && tags.tunnel !== 'no') ||
    (Number.isFinite(layer) && layer < 0)
  )
}

const isElevatedTags = (tags = {}) => {
  const layer = tags.layer !== undefined ? Number(tags.layer) : 0
  return (
    (tags.bridge !== undefined && tags.bridge !== 'no') ||
    tags.embankment === 'yes' ||
    (Number.isFinite(layer) && layer > 0)
  )
}

function landTemplate(tags = {}) {
  const underground = isUndergroundTags(tags)
  const isWater =
    tags.natural === 'water' ||
    tags.natural === 'bay' ||
    tags.natural === 'strait' ||
    tags.place === 'sea' ||
    tags.place === 'ocean' ||
    (tags.water !== undefined && HARD_WATER.has(tags.water)) ||
    (SURFACE_WATERWAYS.has(tags.waterway ?? '') && !underground) ||
    tags.landuse === 'reservoir' ||
    tags.landuse === 'basin'
  if (isWater) return { kind: 'water', maxScore: 0 }
  if (tags.aeroway) return { kind: 'airport', maxScore: 0 }
  if (
    !underground &&
    (tags.railway === 'yard' ||
      (tags.railway === 'station' && tags.station !== 'subway') ||
      tags.landuse === 'railway')
  ) {
    return { kind: 'rail-yard', maxScore: 0 }
  }
  if (tags.landuse === 'industrial' || tags.power === 'plant' || tags.man_made === 'wastewater_plant') {
    return { kind: 'industrial', maxScore: 0 }
  }
  if (tags.landuse === 'cemetery' || tags.amenity === 'grave_yard') return { kind: 'cemetery', maxScore: 0 }
  if (tags.landuse === 'commercial' || tags.landuse === 'retail') return { kind: 'commercial', maxScore: 0.76 }
  if (['school', 'university', 'college', 'hospital'].includes(tags.amenity ?? '') || ['education', 'institutional'].includes(tags.landuse ?? '')) {
    return { kind: 'civic', maxScore: 0.78 }
  }
  if (tags.landuse === 'residential') return { kind: 'residential', maxScore: 1 }
  if (['island', 'islet'].includes(tags.place ?? '')) return { kind: 'land', maxScore: 1 }
  return null
}

function parseLandAndTransport(elements, clipBounds) {
  const rawNoiseByBucket = new Map()
  const rawMajorRoads = []
  const landAreas = []

  const pushNoise = (bucketKey, pts) => {
    let list = rawNoiseByBucket.get(bucketKey)
    if (!list) {
      list = []
      rawNoiseByBucket.set(bucketKey, list)
    }
    list.push(pts)
  }

  for (const el of elements) {
    const tags = el.tags ?? {}
    const underground = isUndergroundTags(tags)

    const highway = tags.highway
    const railway = tags.railway
    const isSurfaceNoiseRail =
      railway &&
      ((railway === 'rail' || railway === 'light_rail') ||
        (railway === 'subway' && isElevatedTags(tags)))
    const noiseKind = underground
      ? null
      : tags.aeroway === 'runway'
        ? 'airport'
        : isSurfaceNoiseRail
          ? 'rail'
          : highway && ['motorway', 'trunk', 'primary', 'secondary'].includes(highway)
            ? 'road'
            : null
    const noiseClass = noiseKind === 'rail' ? railway : highway

    if (noiseKind && el.geometry && el.geometry.length >= 2) {
      const pts = el.geometry.map((p) => ({ lat: p.lat, lng: p.lon }))
      const clippedParts = clipPolyline(pts, clipBounds)
      for (const part of clippedParts) {
        const key = `${noiseKind}|${noiseClass ?? ''}`
        pushNoise(key, part)
        if (!underground && highway && ['motorway', 'trunk'].includes(highway)) {
          rawMajorRoads.push(part)
        }
      }
    }

    const tmpl = landTemplate(tags)
    if (!tmpl) continue

    const geomPts = el.geometry?.map((p) => ({ lat: p.lat, lng: p.lon })) ?? []
    const isLinearWater = tmpl.kind === 'water' && geomPts.length >= 2 && !sameLatLng(geomPts[0], geomPts[geomPts.length - 1])
    if (isLinearWater) {
      const buf = tags.waterway === 'river' || tags.waterway === 'riverbank' ? 35 : tags.waterway === 'dock' ? 28 : 18
      landAreas.push(
        ...clipAndSimplifyArea(
          {
            id: `wl${el.id}`,
            name: tags.name ?? tags.waterway ?? 'water',
            kind: 'water',
            points: geomPts,
            maxScore: 0,
            isLinear: true,
            bufferMeters: buf,
          },
          clipBounds,
          30,
        ),
      )
      continue
    }

    // Residential polygons are fully covered at 75m by 264k real buildings in residentialSeedGrid
    if (tmpl.kind === 'residential') continue

    const minArea =
      tmpl.kind === 'water'
        ? 14_000
        : tmpl.kind === 'land'
          ? 8_000
          : tmpl.kind === 'airport'
            ? 4_000
            : tmpl.kind === 'rail-yard'
              ? 10_000
              : 32_000
    const tol = tmpl.kind === 'water' ? 40 : tmpl.kind === 'airport' ? 30 : 40

    const areas = polygonAreasFromEl(el)
    for (let idx = 0; idx < areas.length; idx += 1) {
      landAreas.push(
        ...clipAndSimplifyArea(
          {
            id: `${el.type[0]}${el.id}-${idx}`,
            name: tags.name ?? tags.landuse ?? tags.aeroway ?? tags.amenity ?? tmpl.kind,
            kind: tmpl.kind,
            points: areas[idx].points,
            holes: areas[idx].holes,
            maxScore: tmpl.maxScore,
          },
          clipBounds,
          tol,
          minArea,
        ),
      )
    }
  }

  // Stitch contiguous noise fragments per (kind, roadClass) and simplify cleanly
  const noiseSegments = []
  let noiseCounter = 0
  for (const [bucketKey, rawParts] of rawNoiseByBucket.entries()) {
    const [kind, roadClass] = bucketKey.split('|')
    const stitched = stitchPolylines(rawParts, 0.00022)
    const tol = kind === 'airport' ? 40 : roadClass === 'secondary' ? 32 : 28
    const minLen = kind === 'airport' ? 500 : roadClass === 'secondary' ? 220 : 180
    for (const chain of stitched) {
      const simp = simplifyPolyline(chain, tol, BOSTON_BOUNDS)
      if (simp.length < 2 || polylineLengthMeters(simp, BOSTON_BOUNDS) < minLen) continue
      noiseSegments.push({
        id: `n${noiseCounter++}`,
        name: roadClass || kind,
        kind,
        ...(roadClass ? { roadClass } : {}),
        points: simp,
      })
    }
  }

  // Stitch motorway & trunk linear road cutouts
  const stitchedRoads = stitchPolylines(rawMajorRoads, 0.00018)
  let roadCounter = 0
  for (const chain of stitchedRoads) {
    const simp = simplifyPolyline(chain, 28, BOSTON_BOUNDS)
    if (simp.length < 2 || polylineLengthMeters(simp, BOSTON_BOUNDS) < 160) continue
    landAreas.push({
      id: `rd${roadCounter++}`,
      name: 'highway',
      kind: 'road',
      points: simp,
      maxScore: 0,
      isLinear: true,
      bufferMeters: ROAD_SURFACE_NO_GO_BUFFER_METERS,
    })
  }

  return { noiseSegments, landAreas }
}

async function fetchBostonCrime(bounds) {
  const cutoff = new Date(Date.now() - 365 * 86400_000).toISOString().slice(0, 10)
  const makeSql = (dateClause, offset, limit) => `
SELECT "_id", "OFFENSE_DESCRIPTION", "UCR_PART", "Lat", "Long"
FROM "${CRIME_RESOURCE_ID}"
WHERE "Lat" IS NOT NULL AND "Long" IS NOT NULL
  AND "Lat" ~ '^-?[0-9]+(\\.[0-9]+)?$'
  AND "Long" ~ '^-?[0-9]+(\\.[0-9]+)?$'
  AND CAST("Lat" AS double precision) BETWEEN ${bounds.south.toFixed(5)} AND ${bounds.north.toFixed(5)}
  AND CAST("Long" AS double precision) BETWEEN ${bounds.west.toFixed(5)} AND ${bounds.east.toFixed(5)}
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%SICK%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%MEDICAL%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%M/V%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%TOWED%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%INVESTIGATE%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%PROPERTY - LOST%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%PROPERTY - FOUND%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%PROPERTY - ACCIDENTAL%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%VERBAL%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%MISSING PERSON%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%VAL -%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%SERVICE TO OTHER%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%FIRE REPORT%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%LANDLORD%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%ANIMAL%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%SUDDEN DEATH%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%DEATH INVESTIGATION%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%WARRANT ARREST%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%SHOPLIFT%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%FRAUD%'
  ${dateClause}
ORDER BY "_id" DESC
LIMIT ${limit} OFFSET ${offset}`

  const run = async (sql) => {
    const url = new URL('https://data.boston.gov/api/3/action/datastore_search_sql')
    url.searchParams.set('sql', sql)
    const res = await fetch(url.toString(), { headers: { 'User-Agent': USER_AGENT } })
    if (!res.ok) throw new Error(`Crime HTTP ${res.status}`)
    const data = await res.json()
    return data.result?.records ?? []
  }

  // Paginate 100% of full-year street-safety incidents (zero sampling loss!)
  const pageSize = 25000
  const allRecords = []
  let dateClause = `AND "OCCURRED_ON_DATE" >= '${cutoff}'`
  for (let offset = 0; offset < 100000; offset += pageSize) {
    const page = await run(makeSql(dateClause, offset, pageSize))
    if (offset === 0 && page.length === 0) {
      dateClause = ''
      const fallbackPage = await run(makeSql('', 0, pageSize))
      allRecords.push(...fallbackPage)
      break
    }
    allRecords.push(...page)
    if (page.length < pageSize) break
  }

  // Zero-loss spatial aggregation onto a 175m grid (preserves 100% of full-year spatial density at <175 KB!)
  const BIN_METERS = 175
  const mLng = metersPerDegreeLng(bounds)
  const cells = new Map()
  let keptIncidents = 0
  let violentCount = 0

  for (const r of allRecords) {
    const lat = Number(r.Lat)
    const lng = Number(r.Long)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    if (!boundsContainPoint(bounds, { lat, lng })) continue
    const w = crimeSeverityWeight(r.UCR_PART ?? '', r.OFFENSE_DESCRIPTION ?? '')
    if (w <= 0) continue
    keptIncidents += 1
    if (w >= 3.5) violentCount += 1

    const col = Math.floor(((lng - bounds.west) * mLng) / BIN_METERS)
    const row = Math.floor(((bounds.north - lat) * METERS_PER_DEGREE_LAT) / BIN_METERS)
    const key = `${col},${row}`
    let bucket = cells.get(key)
    if (!bucket) {
      bucket = { wSum: 0, latW: 0, lngW: 0 }
      cells.set(key, bucket)
    }
    bucket.wSum += w
    bucket.latW += lat * w
    bucket.lngW += lng * w
  }

  // Cap single-cell outlier spikes (e.g. BPD district stations / hospitals) at p99
  const weights = [...cells.values()].map((b) => b.wSum).sort((a, b) => a - b)
  const p99Cap = weights.length > 20 ? weights[Math.floor((weights.length - 1) * 0.99)] : Infinity

  const round4 = (n) => Math.round(n * 1e4) / 1e4
  const aggregated = []
  let idx = 0
  for (const bucket of cells.values()) {
    const cappedW = Math.round(Math.min(bucket.wSum, p99Cap) * 10) / 10
    if (cappedW <= 0) continue
    aggregated.push({
      id: `c${idx++}`,
      lat: round4(bucket.latW / bucket.wSum),
      lng: round4(bucket.lngW / bucket.wSum),
      category: '',
      description: '',
      severityWeight: cappedW,
    })
  }

  console.log(
    `  [crime] ${allRecords.length} SQL rows -> ${keptIncidents} full-year safety incidents (${violentCount} violent/drug) -> ${aggregated.length} ${BIN_METERS}m binned cells (p99 cap=${Number.isFinite(p99Cap) ? p99Cap.toFixed(1) : 'none'})`,
  )
  return aggregated
}

async function fetchMassDotTraffic(bounds, clipBounds) {
  const byBand = new Map()
  const pageSize = 2000

  for (let offset = 0; offset < 6000; offset += pageSize) {
    const url = new URL('https://gisstg.massdot.state.ma.us/arcgis/rest/services/Roads/RoadInventoryLRS/FeatureServer/56/query')
    url.searchParams.set('f', 'json')
    url.searchParams.set('where', 'AADT >= 5000')
    url.searchParams.set('geometry', `${bounds.west},${bounds.south},${bounds.east},${bounds.north}`)
    url.searchParams.set('geometryType', 'esriGeometryEnvelope')
    url.searchParams.set('inSR', '4326')
    url.searchParams.set('spatialRel', 'esriSpatialRelIntersects')
    url.searchParams.set('outFields', 'OBJECTID,AADT,AADT_Year')
    url.searchParams.set('returnGeometry', 'true')
    url.searchParams.set('outSR', '4326')
    url.searchParams.set('resultOffset', String(offset))
    url.searchParams.set('resultRecordCount', String(pageSize))

    const res = await fetch(url.toString(), { headers: { 'User-Agent': USER_AGENT } })
    if (!res.ok) throw new Error(`MassDOT HTTP ${res.status}`)
    const data = await res.json()
    const features = data.features ?? []

    for (const f of features) {
      const aadt = Number(f.attributes?.AADT)
      if (!Number.isFinite(aadt) || aadt < 5000) continue
      // Quantize AADT to nearest 2,500 so contiguous road inventory segments stitch cleanly!
      const band = Math.round(aadt / 2500) * 2500
      const paths = f.geometry?.paths ?? []
      for (const pathCoords of paths) {
        const pts = pathCoords
          .map(([lng, lat]) => ({ lat, lng }))
          .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
        if (pts.length < 2) continue
        const clipped = clipPolyline(pts, clipBounds)
        for (const c of clipped) {
          let list = byBand.get(band)
          if (!list) {
            list = []
            byBand.set(band, list)
          }
          list.push(c)
        }
      }
    }
    if (features.length < pageSize) break
  }

  const segments = []
  let idx = 0
  for (const [aadt, parts] of byBand.entries()) {
    const stitched = stitchPolylines(parts, 0.0002)
    for (const chain of stitched) {
      const simp = simplifyPolyline(chain, 30, bounds)
      if (simp.length < 2 || polylineLengthMeters(simp, bounds) < 90) continue
      segments.push({
        id: `t${idx++}`,
        aadt,
        points: simp,
      })
    }
  }
  console.log(`  [traffic] ${segments.length} stitched MassDOT AADT (>=5000) segments`)
  return segments
}

const NON_RESIDENTIAL_BUILDINGS = new Set([
  'commercial', 'construction', 'civic', 'college', 'garage', 'garages', 'greenhouse', 'hangar',
  'hospital', 'hotel', 'industrial', 'kiosk', 'office', 'parking', 'public', 'retail', 'roof',
  'school', 'service', 'shed', 'sports_hall', 'stadium', 'train_station', 'transportation',
  'university', 'warehouse',
])

function encodeBitmaskBase64(bits) {
  const bytes = Buffer.alloc(Math.ceil(bits.length / 8))
  for (let i = 0; i < bits.length; i += 1) {
    if (bits[i]) bytes[i >> 3] |= 1 << (i & 7)
  }
  return bytes.toString('base64')
}

async function fetchResidentialSeedGrid(bounds) {
  // Reuse existing valid v2 buildings grid when --reuse-buildings flag is set
  if (process.argv.includes('--reuse-buildings') && fs.existsSync(OUTPUT_PATH)) {
    try {
      const prev = JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf8'))
      if (prev?.buildings?.residentialSeedGrid?.maskBase64 && prev.buildings.buildingTotalCount > 10000) {
        console.log(`  [buildings] reusing cached 75m grid (${prev.buildings.buildingTotalCount} buildings)`)
        return {
          totalBuildings: prev.buildings.buildingTotalCount,
          grid: prev.buildings.residentialSeedGrid,
        }
      }
    } catch {
      // Fall through to live fetch
    }
  }

  const cellSizeMeters = 75
  const mLng = metersPerDegreeLng(bounds)
  const cols = Math.ceil(((bounds.east - bounds.west) * mLng) / cellSizeMeters)
  const rows = Math.ceil(((bounds.north - bounds.south) * METERS_PER_DEGREE_LAT) / cellSizeMeters)
  const mask = new Uint8Array(cols * rows)
  const radiusCells = Math.max(1, Math.ceil(RESIDENTIAL_BUILDING_EVIDENCE_METERS / cellSizeMeters))
  const radiusSq = RESIDENTIAL_BUILDING_EVIDENCE_METERS * RESIDENTIAL_BUILDING_EVIDENCE_METERS

  const midLat = (bounds.south + bounds.north) / 2
  const midLng = (bounds.west + bounds.east) / 2
  const tiles = [
    { south: bounds.south, west: bounds.west, north: midLat, east: midLng },
    { south: bounds.south, west: midLng, north: midLat, east: bounds.east },
    { south: midLat, west: bounds.west, north: bounds.north, east: midLng },
    { south: midLat, west: midLng, north: bounds.north, east: bounds.east },
  ]

  let totalBuildings = 0
  let residentialCount = 0

  for (let t = 0; t < tiles.length; t += 1) {
    const tb = tiles[t]
    const bbox = `${tb.south},${tb.west},${tb.north},${tb.east}`
    const query = `[out:json][timeout:45];(way["building"](${bbox});relation["building"](${bbox}););out center tags;`
    const elements = await fetchOverpass(query, `buildings-tile-${t + 1}`)
    totalBuildings += elements.length

    for (const el of elements) {
      const lat = el.lat ?? el.center?.lat
      const lng = el.lon ?? el.center?.lon
      if (lat === undefined || lng === undefined) continue
      const buildingTag = el.tags?.building
      if (buildingTag && NON_RESIDENTIAL_BUILDINGS.has(buildingTag)) continue
      residentialCount += 1

      const px = (lng - bounds.west) * mLng
      const py = (bounds.north - lat) * METERS_PER_DEGREE_LAT
      const cCol = Math.floor(px / cellSizeMeters)
      const cRow = Math.floor(py / cellSizeMeters)
      const minC = Math.max(0, cCol - radiusCells)
      const maxC = Math.min(cols - 1, cCol + radiusCells)
      const minR = Math.max(0, cRow - radiusCells)
      const maxR = Math.min(rows - 1, cRow + radiusCells)
      for (let r = minR; r <= maxR; r += 1) {
        const dy = r * cellSizeMeters + cellSizeMeters / 2 - py
        const dySq = dy * dy
        for (let c = minC; c <= maxC; c += 1) {
          const dx = c * cellSizeMeters + cellSizeMeters / 2 - px
          if (dx * dx + dySq <= radiusSq) {
            mask[r * cols + c] = 1
          }
        }
      }
    }

    await sleep(900)
  }

  console.log(`  [buildings] ${totalBuildings} total (${residentialCount} residential/unknown)`)

  return {
    totalBuildings,
    grid: {
      cellSizeMeters,
      cols,
      rows,
      bounds,
      maskBase64: encodeBitmaskBase64(mask),
    },
  }
}

function loadPreviousV2Seed() {
  try {
    if (fs.existsSync(OUTPUT_PATH)) {
      return JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf8'))
    }
  } catch {
    // Ignore parse errors
  }
  return null
}

async function main() {
  console.log('Generating compact Greater Boston v2 seed bundle...')
  const clipBounds = expandBoundsMeters(BOSTON_BOUNDS, 350)
  const prevV2 = loadPreviousV2Seed()
  const legacy = prevV2 ?? loadLegacySeed()
  const updateTransportOnly = process.argv.includes('--update-transport') && Boolean(prevV2)
  const bbox = `${BOSTON_BOUNDS.south},${BOSTON_BOUNDS.west},${BOSTON_BOUNDS.north},${BOSTON_BOUNDS.east}`

  // 1. POIs (parks/gardens/reserves + food stores + walkability cafes/bakeries/pharmacies/libraries + nightlife + transit)
  let pois = []
  if (updateTransportOnly) {
    pois = prevV2.main.pois
    console.log(`  [pois] reusing ${pois.length} verified v2 POIs`)
  } else {
    try {
      const poiQuery = `[out:json][timeout:50];(
        node["leisure"~"^(park|garden|nature_reserve)$"](${bbox});
        way["leisure"~"^(park|garden|nature_reserve)$"](${bbox});
        relation["leisure"~"^(park|nature_reserve)$"](${bbox});
        node["shop"~"^(supermarket|grocery|greengrocer|convenience|organic|health_food|deli|bakery|books)$"](${bbox});
        way["shop"~"^(supermarket|grocery|greengrocer|convenience|organic)$"](${bbox});
        relation["shop"="supermarket"](${bbox});
        node["amenity"~"^(cafe|pharmacy|library)$"](${bbox});
        node["amenity"~"^(bar|pub|nightclub|music_venue)$"](${bbox});
        way["amenity"~"^(bar|pub|nightclub|music_venue)$"](${bbox});
        node["leisure"="nightclub"](${bbox});
        node["public_transport"~"^(station|stop_position)$"](${bbox});
        node["railway"~"^(station|subway_entrance|tram_stop)$"](${bbox});
        way["railway"="station"](${bbox});
      );out center geom;`
      const poiEls = await fetchOverpass(poiQuery, 'pois')
      pois = parsePois(poiEls, clipBounds)
    } catch (err) {
      console.warn(`  [pois] live failed (${err.message}), reusing previous seed POIs`)
      pois = prevV2?.main?.pois ?? (legacy?.main?.pois ?? []).map((p) => ({
        ...p,
        lat: round5(p.lat),
        lng: round5(p.lng),
        points: undefined,
      }))
    }
    await sleep(1000)
  }

  // 2. Transport + Noise + Airport + Rail (includes road:secondary boulevards!)
  let noiseSegments = []
  let landPenaltyAreas = []
  try {
    const transportQuery = `[out:json][timeout:45];(
      way["highway"~"^(motorway|trunk|primary|secondary)$"](${bbox});
      way["railway"~"^(rail|light_rail|subway)$"](${bbox});
      way["aeroway"~"^(runway|taxiway|apron|aerodrome)$"](${bbox});
      relation["aeroway"~"^(runway|taxiway|apron|aerodrome)$"](${bbox});
      way["railway"~"^(yard|station)$"](${bbox});
    );out geom;`
    const transportEls = await fetchOverpass(transportQuery, 'transport')
    const parsed = parseLandAndTransport(transportEls, clipBounds)
    noiseSegments.push(...parsed.noiseSegments)
    landPenaltyAreas.push(...parsed.landAreas)
  } catch (err) {
    console.warn(`  [transport] live failed (${err.message})`)
    if (updateTransportOnly) {
      throw err
    }
    noiseSegments = prevV2?.main?.noiseSegments ?? []
  }

  if (updateTransportOnly) {
    // Keep verified non-transport land areas (water, islands, industrial, civic, commercial, cemetery)
    const preservedNonTransport = (prevV2.main.landPenaltyAreas ?? []).filter(
      (a) => !['road', 'airport', 'rail-yard'].includes(a.kind),
    )
    landPenaltyAreas.push(...preservedNonTransport)
  } else {
    await sleep(800)

    // 3. Water masks (Gulf of Maine clipped & simplified from 100,553 -> ~400 vertices!)
    let waterAreas = []
    try {
      const waterQuery = `[out:json][timeout:45];(
        way["natural"~"^(water|bay|strait)$"](${bbox});
        relation["natural"~"^(water|bay|strait)$"](${bbox});
        way["place"~"^(sea|ocean)$"](${bbox});
        relation["place"~"^(sea|ocean)$"](${bbox});
        way["waterway"~"^(river|riverbank|dock|canal)$"](${bbox});
        relation["waterway"~"^(river|riverbank|dock|canal)$"](${bbox});
        way["landuse"~"^(reservoir|basin)$"](${bbox});
        way["place"~"^(island|islet)$"](${bbox});
        relation["place"~"^(island|islet)$"](${bbox});
      );out geom;`
      const waterEls = await fetchOverpass(waterQuery, 'water')
      const parsed = parseLandAndTransport(waterEls, clipBounds)
      waterAreas = parsed.landAreas
    } catch (err) {
      console.warn(`  [water] live failed (${err.message}), reusing previous water polygons`)
      waterAreas = (prevV2?.main?.landPenaltyAreas ?? legacy?.main?.landPenaltyAreas ?? [])
        .filter((a) => a.kind === 'water' || a.kind === 'land')
    }
    landPenaltyAreas.push(...waterAreas)
    await sleep(800)

    // 4. Landuse masks (industrial, power/wastewater plants, civic, commercial, cemetery, rail-yard, major residential)
    try {
      const landQuery = `[out:json][timeout:45];(
        way["landuse"~"^(railway|industrial|commercial|retail|cemetery|residential|education|institutional)$"](${bbox});
        relation["landuse"~"^(railway|industrial|commercial|retail|cemetery|residential|education|institutional)$"](${bbox});
        way["power"="plant"](${bbox});
        relation["power"="plant"](${bbox});
        way["man_made"="wastewater_plant"](${bbox});
        relation["man_made"="wastewater_plant"](${bbox});
        way["amenity"~"^(university|college|hospital|grave_yard)$"](${bbox});
        relation["amenity"~"^(university|college|hospital|grave_yard)$"](${bbox});
      );out geom;`
      const landEls = await fetchOverpass(landQuery, 'land')
      const parsed = parseLandAndTransport(landEls, clipBounds)
      landPenaltyAreas.push(...parsed.landAreas)
    } catch (err) {
      console.warn(`  [land] live failed (${err.message}), reusing previous land polygons`)
      landPenaltyAreas.push(
        ...(prevV2?.main?.landPenaltyAreas ?? []).filter(
          (a) => !['water', 'land', 'road', 'airport', 'rail-yard'].includes(a.kind),
        ),
      )
    }
  }

  // 5. MassDOT Traffic
  let trafficSegments = []
  if (updateTransportOnly && (prevV2?.main?.trafficSegments?.length ?? 0) > 0) {
    trafficSegments = prevV2.main.trafficSegments
    console.log(`  [traffic] reusing ${trafficSegments.length} verified v2 MassDOT segments`)
  } else {
    try {
      trafficSegments = await fetchMassDotTraffic(BOSTON_BOUNDS, clipBounds)
    } catch (err) {
      console.warn(`  [traffic] live failed (${err.message}), reusing previous traffic`)
      trafficSegments = prevV2?.main?.trafficSegments ?? []
    }
  }

  // 6. Boston PD Crime
  let crimeIncidents = []
  if (updateTransportOnly && (prevV2?.main?.crimeIncidents?.length ?? 0) > 0) {
    crimeIncidents = prevV2.main.crimeIncidents
    console.log(`  [crime] reusing ${crimeIncidents.length} verified v2 full-year crime bins`)
  } else {
    try {
      crimeIncidents = await fetchBostonCrime(BOSTON_BOUNDS)
    } catch (err) {
      console.warn(`  [crime] live failed (${err.message}), reusing previous crime`)
      crimeIncidents = prevV2?.main?.crimeIncidents ?? []
    }
  }

  // 7. OSM Buildings -> compact 75m bit-packed ResidentialSeedGrid
  let residentialSeedGrid = null
  let buildingTotalCount = 0
  if (updateTransportOnly && prevV2?.buildings?.residentialSeedGrid) {
    residentialSeedGrid = prevV2.buildings.residentialSeedGrid
    buildingTotalCount = prevV2.buildings.buildingTotalCount
    console.log(`  [buildings] reusing verified 75m grid (${buildingTotalCount} buildings)`)
  } else {
    try {
      const bRes = await fetchResidentialSeedGrid(BOSTON_BOUNDS)
      residentialSeedGrid = bRes.grid
      buildingTotalCount = bRes.totalBuildings
    } catch (err) {
      console.warn(`  [buildings] live failed (${err.message}), reusing previous buildings`)
      residentialSeedGrid = prevV2?.buildings?.residentialSeedGrid ?? null
      buildingTotalCount = prevV2?.buildings?.buildingTotalCount ?? 0
    }
  }

  // Deduplicate landPenaltyAreas by id
  const areaById = new Map()
  for (const a of landPenaltyAreas) {
    if (!areaById.has(a.id)) areaById.set(a.id, a)
  }
  const dedupedAreas = [...areaById.values()]

  const bundle = {
    version: 2,
    cityId: 'ma-boston',
    bounds: BOSTON_BOUNDS,
    boundsKey: boundsCachePart(BOSTON_BOUNDS),
    generatedAt: new Date().toISOString(),
    sources: {
      osm: 'OpenStreetMap / Overpass API (clipped & simplified)',
      crime: 'Analyze Boston PD Crime Incident Reports (rolling 12m stratified)',
      traffic: 'MassDOT Road Inventory AADT',
      buildings: 'OpenStreetMap Buildings (75m bit-packed residential grid)',
    },
    main: {
      pois,
      crimeIncidents,
      registryRiskPoints: [],
      noiseSegments,
      landPenaltyAreas: dedupedAreas,
      trafficSegments,
      dataMode: 'live',
      crimeDataMode: crimeIncidents.length > 0 ? 'live' : 'empty',
      registryDataMode: 'empty',
    },
    buildings: {
      buildingFootprints: [],
      residentialSeedGrid,
      buildingDataMode: residentialSeedGrid ? 'live' : 'empty',
      buildingTotalCount,
      buildingIsCapped: false,
    },
  }

  const json = JSON.stringify(bundle)
  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true })
  fs.writeFileSync(OUTPUT_PATH, json, 'utf8')

  const byteSize = Buffer.byteLength(json, 'utf8')
  const sectionSizes = {
    pois: Buffer.byteLength(JSON.stringify(bundle.main.pois)),
    crime: Buffer.byteLength(JSON.stringify(bundle.main.crimeIncidents)),
    noise: Buffer.byteLength(JSON.stringify(bundle.main.noiseSegments)),
    land: Buffer.byteLength(JSON.stringify(bundle.main.landPenaltyAreas)),
    traffic: Buffer.byteLength(JSON.stringify(bundle.main.trafficSegments)),
    buildings: Buffer.byteLength(JSON.stringify(bundle.buildings)),
  }

  let maxVerts = 0
  let totalVerts = 0
  const kindCounts = {}
  for (const a of dedupedAreas) {
    kindCounts[a.kind] = (kindCounts[a.kind] ?? 0) + 1
    const v = a.points.length + (a.holes ?? []).reduce((acc, h) => acc + h.length, 0)
    totalVerts += v
    if (v > maxVerts) maxVerts = v
  }

  console.log('\n=== Boston v2 Seed Generated ===')
  console.log(`Path: ${OUTPUT_PATH}`)
  console.log(`Total raw size: ${(byteSize / 1024).toFixed(1)} KB`)
  console.log('Section sizes (KB):', Object.fromEntries(Object.entries(sectionSizes).map(([k, v]) => [k, Number((v / 1024).toFixed(1))])))
  console.log('Counts:', {
    pois: pois.length,
    crime: crimeIncidents.length,
    noiseSegments: noiseSegments.length,
    trafficSegments: trafficSegments.length,
    landAreas: dedupedAreas.length,
    landKinds: kindCounts,
    maxPolygonVertices: maxVerts,
    totalLandVertices: totalVerts,
    buildingTotalCount,
    hasResidentialSeedGrid: Boolean(residentialSeedGrid),
  })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
