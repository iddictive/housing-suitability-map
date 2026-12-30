import {
  BOSTON_BOUNDS,
  MAX_CITY_LAT_SPAN,
  MAX_CITY_LNG_SPAN,
  METERS_PER_DEGREE_LAT,
} from './config'
import type {
  BboxIndexedLine,
  BboxIndexedPolygon,
  CityCheckpoint,
  LatLng,
  MapBounds,
  PolygonArea,
  SuitabilityField,
} from './types'

export type ProjectedPoint = {
  x: number
  y: number
}

export const clamp = (value: number, min = 0, max = 1): number =>
  Math.min(max, Math.max(min, value))

export const smoothstep = (edge0: number, edge1: number, x: number): number => {
  if (edge1 <= edge0) {
    return x >= edge1 ? 1 : 0
  }

  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

export const metersPerDegreeLngForBounds = (bounds: MapBounds): number => {
  const referenceLat = (bounds.south + bounds.north) / 2
  return METERS_PER_DEGREE_LAT * Math.cos((referenceLat * Math.PI) / 180)
}

export const latLngToMeters = (
  point: LatLng,
  bounds = BOSTON_BOUNDS,
  metersPerDegreeLng = metersPerDegreeLngForBounds(bounds),
): ProjectedPoint => ({
  x: (point.lng - bounds.west) * metersPerDegreeLng,
  y: (bounds.north - point.lat) * METERS_PER_DEGREE_LAT,
})

export const fieldBounds = (
  field: Pick<SuitabilityField, 'south' | 'west' | 'north' | 'east'>,
): MapBounds => ({
  south: field.south,
  west: field.west,
  north: field.north,
  east: field.east,
})

export const boundsContainPoint = (bounds: MapBounds, point: LatLng): boolean =>
  point.lat >= bounds.south &&
  point.lat <= bounds.north &&
  point.lng >= bounds.west &&
  point.lng <= bounds.east

export const boundsContainBounds = (
  outer: MapBounds,
  inner: MapBounds,
  epsilon = 0,
): boolean =>
  inner.south >= outer.south - epsilon &&
  inner.west >= outer.west - epsilon &&
  inner.north <= outer.north + epsilon &&
  inner.east <= outer.east + epsilon

export const boundsIntersect = (a: MapBounds, b: MapBounds): boolean =>
  a.south <= b.north && a.north >= b.south && a.west <= b.east && a.east >= b.west

export const boundsAreaDegSq = (bounds: MapBounds): number =>
  Math.max(0, bounds.north - bounds.south) * Math.max(0, bounds.east - bounds.west)

export const expandBounds = (
  bounds: MapBounds,
  latPadDeg: number,
  lngPadDeg: number,
): MapBounds => ({
  south: bounds.south - latPadDeg,
  west: bounds.west - lngPadDeg,
  north: bounds.north + latPadDeg,
  east: bounds.east + lngPadDeg,
})

export const expandBoundsMeters = (bounds: MapBounds, padMeters: number): MapBounds => {
  const latPad = padMeters / METERS_PER_DEGREE_LAT
  const lngPad = padMeters / Math.max(1, metersPerDegreeLngForBounds(bounds))
  return expandBounds(bounds, latPad, lngPad)
}

export const computePointsBbox = (points: LatLng[]): MapBounds | null => {
  if (points.length === 0) {
    return null
  }

  let south = Number.POSITIVE_INFINITY
  let west = Number.POSITIVE_INFINITY
  let north = Number.NEGATIVE_INFINITY
  let east = Number.NEGATIVE_INFINITY

  for (let i = 0; i < points.length; i += 1) {
    const p = points[i]
    if (p.lat < south) south = p.lat
    if (p.lat > north) north = p.lat
    if (p.lng < west) west = p.lng
    if (p.lng > east) east = p.lng
  }

  if (!Number.isFinite(south) || !Number.isFinite(west)) {
    return null
  }

  return { south, west, north, east }
}

export const approximatePolygonAreaSqm = (points: LatLng[], bounds = BOSTON_BOUNDS): number => {
  if (points.length < 3) {
    return 0
  }

  const metersPerDegreeLng = metersPerDegreeLngForBounds(bounds)
  let area = 0

  for (let i = 0; i < points.length; i += 1) {
    const current = points[i]
    const next = points[(i + 1) % points.length]
    const x1 = (current.lng - bounds.west) * metersPerDegreeLng
    const y1 = (bounds.north - current.lat) * METERS_PER_DEGREE_LAT
    const x2 = (next.lng - bounds.west) * metersPerDegreeLng
    const y2 = (bounds.north - next.lat) * METERS_PER_DEGREE_LAT
    area += x1 * y2 - x2 * y1
  }

  return Math.abs(area) / 2
}

export const boundsToBbox = (bounds: MapBounds): string =>
  `${bounds.south},${bounds.west},${bounds.north},${bounds.east}`

export const limitBoundsAroundCenter = (bounds: MapBounds, center: LatLng): MapBounds => {
  const latSpan = Math.min(bounds.north - bounds.south, MAX_CITY_LAT_SPAN)
  const lngSpan = Math.min(bounds.east - bounds.west, MAX_CITY_LNG_SPAN)

  return {
    south: center.lat - latSpan / 2,
    north: center.lat + latSpan / 2,
    west: center.lng - lngSpan / 2,
    east: center.lng + lngSpan / 2,
  }
}

export const genericCityCheckpoints = (
  city: string,
  bounds: MapBounds,
  center: LatLng,
): CityCheckpoint[] => {
  const latSpan = bounds.north - bounds.south
  const lngSpan = bounds.east - bounds.west

  return [
    { name: `${city} center`, ...center },
    { name: `${city} north`, lat: center.lat + latSpan * 0.22, lng: center.lng },
    { name: `${city} south`, lat: center.lat - latSpan * 0.22, lng: center.lng },
    { name: `${city} east`, lat: center.lat, lng: center.lng + lngSpan * 0.22 },
    { name: `${city} west`, lat: center.lat, lng: center.lng - lngSpan * 0.22 },
  ]
}

export const normalizeBounds = (start: LatLng, end: LatLng): MapBounds => ({
  south: Math.min(start.lat, end.lat),
  west: Math.min(start.lng, end.lng),
  north: Math.max(start.lat, end.lat),
  east: Math.max(start.lng, end.lng),
})

export const centerForBounds = (bounds: MapBounds): LatLng => ({
  lat: (bounds.south + bounds.north) / 2,
  lng: (bounds.west + bounds.east) / 2,
})

export const nearestMeters = (x: number, y: number, points: ProjectedPoint[]): number => {
  if (points.length === 0) {
    return Number.POSITIVE_INFINITY
  }

  let nearestSquared = Number.POSITIVE_INFINITY

  for (let i = 0; i < points.length; i += 1) {
    const dx = x - points[i].x
    const dy = y - points[i].y
    const squared = dx * dx + dy * dy
    if (squared < nearestSquared) {
      nearestSquared = squared
    }
  }

  return Math.sqrt(nearestSquared)
}

export const pointToSegmentDistanceSquared = (
  x: number,
  y: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number => {
  const dx = bx - ax
  const dy = by - ay
  const lengthSquared = dx * dx + dy * dy

  if (lengthSquared === 0) {
    const ex = x - ax
    const ey = y - ay
    return ex * ex + ey * ey
  }

  let progress = ((x - ax) * dx + (y - ay) * dy) / lengthSquared
  if (progress < 0) progress = 0
  else if (progress > 1) progress = 1

  const px = ax + progress * dx
  const py = ay + progress * dy
  const ex = x - px
  const ey = y - py
  return ex * ex + ey * ey
}

export const pointToSegmentDistanceMeters = (
  x: number,
  y: number,
  start: ProjectedPoint,
  end: ProjectedPoint,
): number =>
  Math.sqrt(pointToSegmentDistanceSquared(x, y, start.x, start.y, end.x, end.y))

export const pointInPolygon = (x: number, y: number, polygon: ProjectedPoint[]): boolean => {
  let inside = false

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const pi = polygon[i]
    const pj = polygon[j]
    const intersects =
      pi.y > y !== pj.y > y &&
      x < ((pj.x - pi.x) * (y - pi.y)) / (pj.y - pi.y) + pi.x

    if (intersects) {
      inside = !inside
    }
  }

  return inside
}

export const pointInLatLngRing = (point: LatLng, ring: LatLng[]): boolean => {
  let inside = false
  const x = point.lng
  const y = point.lat

  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const pi = ring[i]
    const pj = ring[j]
    const intersects =
      pi.lat > y !== pj.lat > y &&
      x < ((pj.lng - pi.lng) * (y - pi.lat)) / (pj.lat - pi.lat) + pi.lng

    if (intersects) {
      inside = !inside
    }
  }

  return inside
}

/**
 * Finds a point strictly inside a simple polygon ring (handles concave islands/peninsulas
 * like Manhattan or Roosevelt Island where the bbox center may fall in water).
 */
export const polygonInteriorPoint = (ring: LatLng[]): LatLng | null => {
  if (ring.length < 3) return null
  const bbox = computePointsBbox(ring)
  if (!bbox) return null

  const center: LatLng = {
    lat: (bbox.south + bbox.north) * 0.5,
    lng: (bbox.west + bbox.east) * 0.5,
  }
  if (pointInLatLngRing(center, ring)) {
    return center
  }

  const latSpan = bbox.north - bbox.south
  const lngSpan = bbox.east - bbox.west
  if (latSpan > 1e-8 && lngSpan > 1e-8) {
    const steps = 7
    for (let r = 0; r < steps; r += 1) {
      const lat = bbox.south + ((r + 0.5) / steps) * latSpan
      for (let c = 0; c < steps; c += 1) {
        const lng = bbox.west + ((c + 0.5) / steps) * lngSpan
        const probe = { lat, lng }
        if (pointInLatLngRing(probe, ring)) {
          return probe
        }
      }
    }
  }

  // Fallback for ultra-thin rings: check midpoints of short chords
  const n = ring.length
  const step = Math.max(1, Math.floor(n / 16))
  for (let i = 0; i < n; i += step) {
    const a = ring[i]
    const b = ring[(i + 2) % n]
    const mid = { lat: (a.lat + b.lat) * 0.5, lng: (a.lng + b.lng) * 0.5 }
    if (pointInLatLngRing(mid, ring)) {
      return mid
    }
  }

  return null
}

/**
 * Verifies that `innerRing` is genuinely contained inside `outerRing` without protruding
 * outside `outerRing`. Critical for Canvas2D `fill('evenodd')` cutouts: any hole that
 * extends outside its parent outer polygon has odd winding parity (0 + 1 = 1) and would
 * erase land outside the outer polygon (e.g. a tiny river polygon erasing Manhattan Island).
 */
export const ringContainedInPolygon = (
  innerRing: LatLng[],
  outerRing: LatLng[],
  outerBbox: MapBounds,
  boundsRef?: MapBounds,
): boolean => {
  if (innerRing.length < 3 || outerRing.length < 3) return false
  const innerBbox = computePointsBbox(innerRing)
  if (!innerBbox || !boundsContainBounds(outerBbox, innerBbox, 1e-4)) {
    return false
  }

  const ref = boundsRef ?? outerBbox
  const innerArea = approximatePolygonAreaSqm(innerRing, ref)
  const outerArea = approximatePolygonAreaSqm(outerRing, ref)
  if (innerArea <= 1 || outerArea <= 1 || innerArea >= outerArea * 0.995) {
    return false
  }

  const interior = polygonInteriorPoint(innerRing)
  if (!interior || !pointInLatLngRing(interior, outerRing)) {
    return false
  }

  // Sample vertices around innerRing nudged slightly inward toward its interior point
  // so shared clipped bbox edges don't trigger boundary ambiguity, while any genuine
  // protrusion outside outerRing is immediately rejected.
  const n = innerRing.length
  const sampleStep = Math.max(1, Math.floor(n / 32))
  for (let i = 0; i < n; i += sampleStep) {
    const v = innerRing[i]
    const nudged: LatLng = {
      lat: v.lat + (interior.lat - v.lat) * 0.02,
      lng: v.lng + (interior.lng - v.lng) * 0.02,
    }
    if (!pointInLatLngRing(nudged, outerRing)) {
      return false
    }
  }

  return true
}

/**
 * Filters and deduplicates polygon holes so every returned hole is strictly contained
 * inside `outerRing` and no two holes overlap (preventing even-odd parity inversions
 * where 1 outer + 2 overlapping holes = 3 (odd) re-erases an island).
 */
export const sanitizePolygonHoles = (
  outerRing: LatLng[],
  candidateHoles: LatLng[][],
  boundsRef?: MapBounds,
): LatLng[][] => {
  if (outerRing.length < 3 || candidateHoles.length === 0) {
    return []
  }
  const outerBbox = computePointsBbox(outerRing)
  if (!outerBbox) {
    return []
  }

  const accepted: Array<{ ring: LatLng[]; bbox: MapBounds; interior: LatLng }> = []

  for (let i = 0; i < candidateHoles.length; i += 1) {
    const hole = candidateHoles[i]
    if (!ringContainedInPolygon(hole, outerRing, outerBbox, boundsRef)) {
      continue
    }
    const bbox = computePointsBbox(hole)
    const interior = polygonInteriorPoint(hole)
    if (!bbox || !interior) {
      continue
    }

    let overlapsExisting = false
    for (let j = 0; j < accepted.length; j += 1) {
      const prev = accepted[j]
      if (!boundsIntersect(prev.bbox, bbox)) continue
      if (
        pointInLatLngRing(interior, prev.ring) ||
        pointInLatLngRing(prev.interior, hole)
      ) {
        overlapsExisting = true
        break
      }
    }
    if (overlapsExisting) {
      continue
    }

    accepted.push({ ring: hole, bbox, interior })
  }

  return accepted.map((entry) => entry.ring)
}

/**
 * Sutherland-Hodgman polygon ring clipping against an axis-aligned MapBounds rectangle.
 * Drops polygons entirely outside bounds in O(1) after bbox check and clips huge
 * coastlines (e.g. 100k-vertex ocean polygons) down to a few hundred vertices.
 */
export const clipPolygonToBounds = (ring: LatLng[], bounds: MapBounds): LatLng[] => {
  if (ring.length < 3) {
    return []
  }

  const bbox = computePointsBbox(ring)
  if (!bbox || !boundsIntersect(bbox, bounds)) {
    return []
  }

  if (boundsContainBounds(bounds, bbox)) {
    return ring
  }

  let output: LatLng[] = ring

  // Clip against west (lng >= bounds.west)
  output = clipRingHalfPlane(
    output,
    (p) => p.lng >= bounds.west,
    (a, b) => {
      const denom = b.lng - a.lng
      const t = Math.abs(denom) < 1e-12 ? 0 : (bounds.west - a.lng) / denom
      return { lat: a.lat + t * (b.lat - a.lat), lng: bounds.west }
    },
  )
  if (output.length < 3) return []

  // Clip against east (lng <= bounds.east)
  output = clipRingHalfPlane(
    output,
    (p) => p.lng <= bounds.east,
    (a, b) => {
      const denom = b.lng - a.lng
      const t = Math.abs(denom) < 1e-12 ? 0 : (bounds.east - a.lng) / denom
      return { lat: a.lat + t * (b.lat - a.lat), lng: bounds.east }
    },
  )
  if (output.length < 3) return []

  // Clip against south (lat >= bounds.south)
  output = clipRingHalfPlane(
    output,
    (p) => p.lat >= bounds.south,
    (a, b) => {
      const denom = b.lat - a.lat
      const t = Math.abs(denom) < 1e-12 ? 0 : (bounds.south - a.lat) / denom
      return { lat: bounds.south, lng: a.lng + t * (b.lng - a.lng) }
    },
  )
  if (output.length < 3) return []

  // Clip against north (lat <= bounds.north)
  output = clipRingHalfPlane(
    output,
    (p) => p.lat <= bounds.north,
    (a, b) => {
      const denom = b.lat - a.lat
      const t = Math.abs(denom) < 1e-12 ? 0 : (bounds.north - a.lat) / denom
      return { lat: bounds.north, lng: a.lng + t * (b.lng - a.lng) }
    },
  )

  return output.length >= 3 ? output : []
}

const clipRingHalfPlane = (
  input: LatLng[],
  isInside: (point: LatLng) => boolean,
  intersect: (a: LatLng, b: LatLng) => LatLng,
): LatLng[] => {
  const n = input.length
  if (n < 3) return []

  const result: LatLng[] = []
  let prev = input[n - 1]
  let prevInside = isInside(prev)

  for (let i = 0; i < n; i += 1) {
    const curr = input[i]
    const currInside = isInside(curr)

    if (currInside) {
      if (!prevInside) {
        result.push(intersect(prev, curr))
      }
      result.push(curr)
    } else if (prevInside) {
      result.push(intersect(prev, curr))
    }

    prev = curr
    prevInside = currInside
  }

  return result
}

/**
 * Liang-Barsky clipping of a polyline against an axis-aligned MapBounds rectangle.
 * Returns one or more clipped sub-polylines strictly inside the rectangle.
 */
export const clipPolylineToBounds = (points: LatLng[], bounds: MapBounds): LatLng[][] => {
  if (points.length < 2) {
    return []
  }

  const bbox = computePointsBbox(points)
  if (!bbox || !boundsIntersect(bbox, bounds)) {
    return []
  }

  if (boundsContainBounds(bounds, bbox)) {
    return [points]
  }

  const segments: LatLng[][] = []
  let current: LatLng[] = []

  for (let i = 1; i < points.length; i += 1) {
    const clipped = clipSegmentLiangBarsky(points[i - 1], points[i], bounds)

    if (!clipped) {
      if (current.length >= 2) {
        segments.push(current)
      }
      current = []
      continue
    }

    const [start, end] = clipped

    if (current.length === 0) {
      current.push(start, end)
    } else {
      const last = current[current.length - 1]
      if (
        Math.abs(last.lat - start.lat) < 1e-7 &&
        Math.abs(last.lng - start.lng) < 1e-7
      ) {
        current.push(end)
      } else {
        if (current.length >= 2) {
          segments.push(current)
        }
        current = [start, end]
      }
    }
  }

  if (current.length >= 2) {
    segments.push(current)
  }

  return segments
}

const clipSegmentLiangBarsky = (
  a: LatLng,
  b: LatLng,
  bounds: MapBounds,
): [LatLng, LatLng] | null => {
  const dx = b.lng - a.lng
  const dy = b.lat - a.lat
  let t0 = 0
  let t1 = 1

  const checks: Array<[number, number]> = [
    [-dx, a.lng - bounds.west],
    [dx, bounds.east - a.lng],
    [-dy, a.lat - bounds.south],
    [dy, bounds.north - a.lat],
  ]

  for (let i = 0; i < 4; i += 1) {
    const [p, q] = checks[i]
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

/**
 * Iterative Douglas-Peucker simplification in isotropic meter coordinates.
 * Safe for rings with 50k+ points (no recursion stack overflow).
 */
export const simplifyPolylineMeters = (
  points: LatLng[],
  toleranceMeters: number,
  bounds = BOSTON_BOUNDS,
): LatLng[] => {
  const n = points.length
  if (n <= 2 || toleranceMeters <= 0) {
    return points
  }

  const mLng = metersPerDegreeLngForBounds(bounds)
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)

  for (let i = 0; i < n; i += 1) {
    xs[i] = (points[i].lng - bounds.west) * mLng
    ys[i] = (bounds.north - points[i].lat) * METERS_PER_DEGREE_LAT
  }

  const keep = new Uint8Array(n)
  keep[0] = 1
  keep[n - 1] = 1

  const tolSq = toleranceMeters * toleranceMeters
  const stack: number[] = [0, n - 1]

  while (stack.length > 0) {
    const end = stack.pop()!
    const start = stack.pop()!

    const ax = xs[start]
    const ay = ys[start]
    const bx = xs[end]
    const by = ys[end]

    let maxDistSq = -1
    let maxIdx = -1

    for (let i = start + 1; i < end; i += 1) {
      const distSq = pointToSegmentDistanceSquared(xs[i], ys[i], ax, ay, bx, by)
      if (distSq > maxDistSq) {
        maxDistSq = distSq
        maxIdx = i
      }
    }

    if (maxDistSq > tolSq && maxIdx > start && maxIdx < end) {
      keep[maxIdx] = 1
      stack.push(start, maxIdx, maxIdx, end)
    }
  }

  const result: LatLng[] = []
  for (let i = 0; i < n; i += 1) {
    if (keep[i]) {
      result.push(points[i])
    }
  }

  return result
}

export const simplifyPolygonRingMeters = (
  ring: LatLng[],
  toleranceMeters: number,
  bounds = BOSTON_BOUNDS,
): LatLng[] => {
  if (ring.length <= 4 || toleranceMeters <= 0) {
    return ring
  }

  // Split closed ring at vertex farthest from vertex 0 so DP simplifies cleanly around the loop
  const mLng = metersPerDegreeLngForBounds(bounds)
  const x0 = (ring[0].lng - bounds.west) * mLng
  const y0 = (bounds.north - ring[0].lat) * METERS_PER_DEGREE_LAT
  let farIdx = Math.floor(ring.length / 2)
  let maxDistSq = -1

  for (let i = 1; i < ring.length; i += 1) {
    const dx = (ring[i].lng - bounds.west) * mLng - x0
    const dy = (bounds.north - ring[i].lat) * METERS_PER_DEGREE_LAT - y0
    const distSq = dx * dx + dy * dy
    if (distSq > maxDistSq) {
      maxDistSq = distSq
      farIdx = i
    }
  }

  const firstHalf = simplifyPolylineMeters(ring.slice(0, farIdx + 1), toleranceMeters, bounds)
  const secondHalf = simplifyPolylineMeters(
    [...ring.slice(farIdx), ring[0]],
    toleranceMeters,
    bounds,
  )

  const merged = [...firstHalf, ...secondHalf.slice(1, -1)]
  return merged.length >= 3 ? merged : ring.slice(0, 3)
}

export const roundLatLng = (point: LatLng, decimals = 5): LatLng => {
  const factor = 10 ** decimals
  return {
    lat: Math.round(point.lat * factor) / factor,
    lng: Math.round(point.lng * factor) / factor,
  }
}

export const toBboxIndexedPolygon = (area: PolygonArea): BboxIndexedPolygon | null => {
  if (area.points.length < 3) {
    return null
  }

  const bbox = area.bbox ?? computePointsBbox(area.points)
  if (!bbox) {
    return null
  }

  return {
    points: area.points,
    holes: area.holes && area.holes.length > 0 ? area.holes : undefined,
    bbox,
  }
}

export const toBboxIndexedLine = (
  points: LatLng[],
  bufferMeters: number,
  kind: 'road' | 'water',
): BboxIndexedLine | null => {
  if (points.length < 2) {
    return null
  }

  const rawBbox = computePointsBbox(points)
  if (!rawBbox) {
    return null
  }

  return {
    points,
    bufferMeters,
    kind,
    bbox: expandBoundsMeters(rawBbox, bufferMeters),
  }
}

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

export const encodeBitmaskBase64 = (bits: Uint8Array): string => {
  const byteLength = Math.ceil(bits.length / 8)
  const bytes = new Uint8Array(byteLength)

  for (let i = 0; i < bits.length; i += 1) {
    if (bits[i]) {
      bytes[i >> 3] |= 1 << (i & 7)
    }
  }

  let output = ''
  for (let i = 0; i < byteLength; i += 3) {
    const b0 = bytes[i]
    const b1 = i + 1 < byteLength ? bytes[i + 1] : 0
    const b2 = i + 2 < byteLength ? bytes[i + 2] : 0
    const triplet = (b0 << 16) | (b1 << 8) | b2

    output += BASE64_ALPHABET[(triplet >> 18) & 63]
    output += BASE64_ALPHABET[(triplet >> 12) & 63]
    output += i + 1 < byteLength ? BASE64_ALPHABET[(triplet >> 6) & 63] : '='
    output += i + 2 < byteLength ? BASE64_ALPHABET[triplet & 63] : '='
  }

  return output
}

const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1)
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i
  }
  return table
})()

export const decodeBitmaskBase64 = (base64: string, expectedCells: number): Uint8Array => {
  const bits = new Uint8Array(expectedCells)
  const clean = base64.replace(/[\r\n\s]/g, '')
  if (clean.length === 0) {
    return bits
  }

  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0
  const byteLength = Math.floor((clean.length * 3) / 4) - padding
  const bytes = new Uint8Array(byteLength)
  let byteIdx = 0

  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_LOOKUP[clean.charCodeAt(i)] ?? 0
    const c1 = BASE64_LOOKUP[clean.charCodeAt(i + 1)] ?? 0
    const c2 = i + 2 < clean.length && clean[i + 2] !== '=' ? (BASE64_LOOKUP[clean.charCodeAt(i + 2)] ?? 0) : 0
    const c3 = i + 3 < clean.length && clean[i + 3] !== '=' ? (BASE64_LOOKUP[clean.charCodeAt(i + 3)] ?? 0) : 0
    const triplet = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3

    if (byteIdx < byteLength) bytes[byteIdx++] = (triplet >> 16) & 255
    if (byteIdx < byteLength) bytes[byteIdx++] = (triplet >> 8) & 255
    if (byteIdx < byteLength) bytes[byteIdx++] = triplet & 255
  }

  const totalBits = Math.min(expectedCells, bytes.length * 8)
  for (let i = 0; i < totalBits; i += 1) {
    bits[i] = (bytes[i >> 3] >> (i & 7)) & 1
  }

  return bits
}

export const renderedCellSizeForBounds = (
  bounds: MapBounds,
  requestedCellSizeMeters: number,
  maxCells = 220_000,
): number => {
  const widthMeters = Math.max(
    1,
    (bounds.east - bounds.west) * metersPerDegreeLngForBounds(bounds),
  )
  const heightMeters = Math.max(1, (bounds.north - bounds.south) * METERS_PER_DEGREE_LAT)
  const minCellSize = Math.sqrt((widthMeters * heightMeters) / maxCells)
  const step = 25

  return Math.max(requestedCellSizeMeters, Math.ceil(minCellSize / step) * step)
}
