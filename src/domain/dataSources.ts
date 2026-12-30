import {
  BOSTON_BOUNDS,
  BOSTON_SEED_V2_PATH,
  BUILDING_STORE_LIMIT,
  CRIME_RESOURCE_ID,
  METERS_PER_DEGREE_LAT,
  RESIDENTIAL_BUILDING_EVIDENCE_METERS,
  ROAD_SURFACE_NO_GO_BUFFER_METERS,
} from './config'
import { boundsCachePart, cachedRequest, fetchOverpassJson } from './apiCache'
import {
  approximatePolygonAreaSqm,
  boundsAreaDegSq,
  boundsContainBounds,
  boundsContainPoint,
  boundsIntersect,
  centerForBounds,
  clamp,
  clipPolygonToBounds,
  clipPolylineToBounds,
  computePointsBbox,
  encodeBitmaskBase64,
  expandBoundsMeters,
  metersPerDegreeLngForBounds,
  pointInLatLngRing,
  simplifyPolygonRingMeters,
  simplifyPolylineMeters,
} from './geo'
import type {
  ArcGisPolylineFeature,
  BuildingDataSnapshot,
  BuildingFetchResult,
  BuildingFootprint,
  CityConfig,
  CrimeIncident,
  CrimeRecord,
  LandPenaltyArea,
  LatLng,
  MainDataSnapshot,
  MapBounds,
  NoiseSegment,
  NoiseSourceKind,
  OverpassElement,
  OverpassGeometryPoint,
  Poi,
  PoiCategory,
  ResidentialSeedGrid,
  SeedBundleV2,
  TrafficSegment,
} from './types'

const CATEGORY_DEFAULT_LABELS: Record<PoiCategory, string> = {
  parks: 'Park',
  groceries: 'Store',
  noise: 'Venue',
  transit: 'Station',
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

const ALCOHOL_SHOP_VALUES = new Set(['alcohol', 'wine', 'beverages', 'tobacco', 'e-cigarette', 'cannabis'])
const EXCLUDED_GROCERY_NAME_MARKERS = [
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
  'красное&белое',
  'красное & белое',
  'красное и белое',
  'винлаб',
  'winelab',
  'бристоль',
  'ароматный мир',
  'алко',
  'алкомаркет',
  'алкоголь',
  'вино',
  'винный',
  'пиво',
  'пивной',
  'пивная',
  'разливное',
  'табак',
  'вейп',
]

const HARD_WATER_VALUES = new Set([
  'basin',
  'canal',
  'dock',
  'lagoon',
  'lake',
  'moat',
  'oxbow',
  'pond',
  'reflecting_pool',
  'reservoir',
  'river',
  'stream_pool',
])

const SURFACE_WATERWAYS = new Set(['canal', 'dock', 'river', 'riverbank'])

const RESIDENTIAL_BUILDING_TYPES = new Set([
  'apartments',
  'bungalow',
  'cabin',
  'detached',
  'dormitory',
  'duplex',
  'farm',
  'ger',
  'house',
  'houseboat',
  'residential',
  'semidetached_house',
  'static_caravan',
  'terrace',
])

const NON_RESIDENTIAL_BUILDING_TYPES = new Set([
  'commercial',
  'construction',
  'civic',
  'college',
  'garage',
  'garages',
  'greenhouse',
  'hangar',
  'hospital',
  'hotel',
  'industrial',
  'kiosk',
  'office',
  'parking',
  'public',
  'retail',
  'roof',
  'school',
  'service',
  'shed',
  'sports_hall',
  'stadium',
  'train_station',
  'transportation',
  'university',
  'warehouse',
])

/** Geographic coverage boxes for keyless public open-data crime & noise APIs. */
const MASSACHUSETTS_BOUNDS: MapBounds = {
  south: 41.23,
  west: -73.51,
  north: 42.89,
  east: -69.92,
}
const NYC_BOUNDS: MapBounds = { south: 40.49, west: -74.26, north: 40.92, east: -73.7 }
const SF_BOUNDS: MapBounds = { south: 37.7, west: -122.52, north: 37.84, east: -122.35 }
const CHICAGO_BOUNDS: MapBounds = { south: 41.64, west: -87.94, north: 42.03, east: -87.52 }
const LA_BOUNDS: MapBounds = { south: 33.7, west: -118.67, north: 34.34, east: -118.15 }
const SEATTLE_BOUNDS: MapBounds = { south: 47.49, west: -122.44, north: 47.74, east: -122.23 }
const DC_BOUNDS: MapBounds = { south: 38.79, west: -77.12, north: 39.0, east: -76.9 }
const UK_POLICE_BOUNDS: MapBounds = { south: 49.9, west: -6.4, north: 55.8, east: 1.8 }

const OPEN_DATA_TIMEOUT_MS = 12_000
/** Metro bounding-box threshold (~12km x 12km) above which Overpass queries switch to lean mega-city mode. */
const MEGA_METRO_AREA_DEG_SQ = 0.014
const NON_RESIDENTIAL_BUILDING_REGEX =
  '^(commercial|construction|civic|college|garage|garages|greenhouse|hangar|hospital|hotel|industrial|kiosk|office|parking|public|retail|roof|school|service|shed|sports_hall|stadium|train_station|transportation|university|warehouse)$'

let memoizedBostonSeedPromise: Promise<SeedBundleV2 | null> | null = null

const getBaseUrl = (): string => {
  try {
    return import.meta.env?.BASE_URL ?? '/'
  } catch {
    return '/'
  }
}

export const parkStrengthFromArea = (areaSqm = 0): number => {
  const edgeEquivalent = Math.sqrt(Math.max(0, areaSqm))
  return clamp((edgeEquivalent - 40) / 320, 0.05, 1)
}

/**
 * Classifies street-safety crime severity so violent, firearm, robbery, and open-air
 * drug offenses drive residential safety while non-safety police logs (sick assists,
 * medical calls, towed cars, fender-benders, lost property, retail shoplifting, fraud)
 * return 0 and are excluded from residential safety scoring.
 */
export const crimeSeverityWeight = (category = '', description = ''): number => {
  const text = `${category} ${description}`.toLowerCase()

  // 0.0 -> Exclude non-safety administrative/medical/traffic/retail-loss logs completely
  if (
    /(sick assist|sick\/injured|medical|towed|towing|motor vehicle accident|m\/v accident|m\/v -|m\/v plates|val -|violation of auto law|traffic collision|traffic|lost\/ missing|lost property|found property|property - lost|property - found|property - accidental|investigate person|investigate property|missing person|verbal dispute|service to other|sudden death|death investigation|fire report|landlord|animal incident|license premise|warrant arrest|recovered - mv|recovered vehicle|case closure|courtesy report|non-criminal|administrative|parking|shoplift|fraud|forgery|counterfeit|embezzle|bicycle|theft from building|larceny all others|petit larceny|other-theft|other-crime)/.test(
      text,
    )
  ) {
    return 0
  }

  // 6.0 -> Severe felony violent / firearm / shooting / robbery / sex offense / arson
  if (
    /(homicide|murder|manslaughter|shooting|ballistics|firearm|weapon|gun|robbery|aggravated assault|assault - aggravated|felony assault|rape|sex|kidnap|arson|stabbing|strangul|carjack|violent-crime)/.test(
      text,
    )
  ) {
    return 6.0
  }

  // 3.5 -> Open-air drug markets / narcotics / prostitution / affray
  if (/(drug|narcotic|controlled substance|prostitution|affray)/.test(text)) {
    return 3.5
  }

  // 1.2 -> Street safety / simple assault / threats / burglary / auto theft / car break-in / vandalism
  if (
    /(assault|battery|threat|harass|burglary|breaking|auto theft|motor vehicle theft|theft from mv|from vehicle|vehicle-crime|stolen|vandal|malicious|criminal mischief|trespass|disorderly|disturbing the peace|criminal-damage|public-order|anti-social|grand larceny|larceny from)/.test(
      text,
    )
  ) {
    return 1.2
  }

  if (/part one|felony/.test(text)) {
    return 2.0
  }

  return 0.25
}

export const canServeFromBostonSeed = (bounds: MapBounds): boolean =>
  boundsContainBounds(BOSTON_BOUNDS, bounds, 0.0025)

export const supportsBostonCrimeData = (_city: CityConfig, bounds: MapBounds): boolean =>
  boundsIntersect(bounds, BOSTON_BOUNDS) ||
  boundsIntersect(bounds, NYC_BOUNDS) ||
  boundsIntersect(bounds, SF_BOUNDS) ||
  boundsIntersect(bounds, CHICAGO_BOUNDS) ||
  boundsIntersect(bounds, LA_BOUNDS) ||
  boundsIntersect(bounds, SEATTLE_BOUNDS) ||
  boundsIntersect(bounds, DC_BOUNDS) ||
  boundsIntersect(bounds, UK_POLICE_BOUNDS)

export const supportsCrimeData = supportsBostonCrimeData

export const supportsNoiseComplaintsData = (bounds: MapBounds): boolean =>
  boundsIntersect(bounds, NYC_BOUNDS)

export const supportsMassDotTrafficData = (
  city: CityConfig,
  bounds: MapBounds = city.dataBounds ?? city.bounds,
): boolean => boundsIntersect(bounds, MASSACHUSETTS_BOUNDS)

export const supportsLocalRegistryRiskData = (
  city: CityConfig,
  bounds: MapBounds = city.dataBounds ?? city.bounds,
): boolean => city.countryCode === 'us' || boundsIntersect(bounds, MASSACHUSETTS_BOUNDS)

export const loadBostonSeedV2 = async (signal?: AbortSignal): Promise<SeedBundleV2 | null> => {
  if (signal?.aborted) {
    return null
  }

  if (!memoizedBostonSeedPromise) {
    const url = `${getBaseUrl()}${BOSTON_SEED_V2_PATH}`
    memoizedBostonSeedPromise = fetch(url)
      .then(async (response) => {
        if (!response.ok) {
          return null
        }

        const payload = (await response.json()) as Partial<SeedBundleV2>
        if (payload.version !== 2 || !payload.main || !payload.buildings || !payload.bounds) {
          return null
        }

        return payload as SeedBundleV2
      })
      .catch(() => null)
      .then((result) => {
        if (!result) {
          memoizedBostonSeedPromise = null
        }
        return result
      })
  }

  const seed = await memoizedBostonSeedPromise
  if (signal?.aborted) {
    return null
  }

  return seed
}

const sameLatLng = (a: LatLng, b: LatLng) =>
  Math.abs(a.lat - b.lat) < 0.000001 && Math.abs(a.lng - b.lng) < 0.000001

const overpassPointToLatLng = (point: OverpassGeometryPoint): LatLng => ({
  lat: point.lat,
  lng: point.lon,
})

const normalizeRing = (points: LatLng[]): LatLng[] => {
  if (points.length > 1 && sameLatLng(points[0], points[points.length - 1])) {
    return points.slice(0, -1)
  }
  return points
}

const isClosedRing = (points: LatLng[]): boolean =>
  points.length > 3 && sameLatLng(points[0], points[points.length - 1])

const stitchRings = (segments: LatLng[][]): LatLng[][] => {
  const remaining = segments.map((segment) => [...segment])
  const rings: LatLng[][] = []

  while (remaining.length > 0) {
    const ring = remaining.shift() ?? []
    let changed = true

    while (changed && ring.length > 0) {
      changed = false

      for (let i = 0; i < remaining.length; i += 1) {
        const segment = remaining[i]
        const ringStart = ring[0]
        const ringEnd = ring[ring.length - 1]
        const segStart = segment[0]
        const segEnd = segment[segment.length - 1]

        if (sameLatLng(ringEnd, segStart)) {
          ring.push(...segment.slice(1))
        } else if (sameLatLng(ringEnd, segEnd)) {
          ring.push(...segment.slice(0, -1).reverse())
        } else if (sameLatLng(ringStart, segEnd)) {
          ring.unshift(...segment.slice(0, -1))
        } else if (sameLatLng(ringStart, segStart)) {
          ring.unshift(...segment.slice(1).reverse())
        } else {
          continue
        }

        remaining.splice(i, 1)
        changed = true
        break
      }
    }

    if (isClosedRing(ring)) {
      rings.push(normalizeRing(ring))
    }
  }

  return rings
}

const polygonAreasFromOverpassElement = (element: OverpassElement) => {
  if (element.geometry && element.geometry.length >= 4) {
    const mapped = element.geometry.map(overpassPointToLatLng)
    if (isClosedRing(mapped)) {
      return [{ points: normalizeRing(mapped), holes: [] as LatLng[][] }]
    }
  }

  const outerSegments =
    element.members
      ?.filter((member) => member.role !== 'inner' && member.geometry && member.geometry.length >= 2)
      .map((member) => member.geometry?.map(overpassPointToLatLng) ?? []) ?? []
  const innerSegments =
    element.members
      ?.filter((member) => member.role === 'inner' && member.geometry && member.geometry.length >= 2)
      .map((member) => member.geometry?.map(overpassPointToLatLng) ?? []) ?? []
  const innerRings = stitchRings(innerSegments)

  return stitchRings(outerSegments).map((points) => ({
    points,
    holes: innerRings.filter((hole) => hole[0] && pointInLatLngRing(hole[0], points)),
  }))
}

export const normalizeLandPenaltyArea = (
  area: LandPenaltyArea,
  bounds: MapBounds,
  toleranceMeters = 10,
): LandPenaltyArea[] => {
  const clipBounds = expandBoundsMeters(bounds, area.isLinear ? 350 : 400)

  if (area.isLinear) {
    const clippedSegments = clipPolylineToBounds(area.points, clipBounds)
    const results: LandPenaltyArea[] = []

    for (let i = 0; i < clippedSegments.length; i += 1) {
      const simplified = simplifyPolylineMeters(clippedSegments[i], toleranceMeters, bounds)
      if (simplified.length < 2) continue
      results.push({
        ...area,
        id: clippedSegments.length > 1 ? `${area.id}-c${i}` : area.id,
        points: simplified,
        holes: undefined,
      })
    }

    return results
  }

  const clippedOuter = clipPolygonToBounds(area.points, clipBounds)
  if (clippedOuter.length < 3) {
    return []
  }

  const simplifiedOuter = simplifyPolygonRingMeters(clippedOuter, toleranceMeters, bounds)
  if (simplifiedOuter.length < 3) {
    return []
  }

  const simplifiedHoles: LatLng[][] = []
  if (area.holes && area.holes.length > 0) {
    for (let i = 0; i < area.holes.length; i += 1) {
      const hole = area.holes[i]
      const holeBbox = computePointsBbox(hole)
      if (!holeBbox || !boundsIntersect(holeBbox, clipBounds)) {
        continue
      }
      const clippedHole = clipPolygonToBounds(hole, clipBounds)
      if (clippedHole.length < 3) continue
      const simpHole = simplifyPolygonRingMeters(clippedHole, toleranceMeters, bounds)
      if (simpHole.length >= 3) {
        simplifiedHoles.push(simpHole)
      }
    }
  }

  return [
    {
      ...area,
      points: simplifiedOuter,
      holes: simplifiedHoles.length > 0 ? simplifiedHoles : undefined,
    },
  ]
}

export const normalizeNoiseSegment = (
  segment: NoiseSegment,
  bounds: MapBounds,
  toleranceMeters = 12,
): NoiseSegment[] => {
  const padMeters = segment.kind === 'airport' ? 4300 : segment.kind === 'rail' ? 500 : 480
  const clipBounds = expandBoundsMeters(bounds, padMeters)
  const clippedSegments = clipPolylineToBounds(segment.points, clipBounds)
  const results: NoiseSegment[] = []

  for (let i = 0; i < clippedSegments.length; i += 1) {
    const simplified = simplifyPolylineMeters(clippedSegments[i], toleranceMeters, bounds)
    if (simplified.length < 2) continue
    results.push({
      ...segment,
      id: clippedSegments.length > 1 ? `${segment.id}-c${i}` : segment.id,
      points: simplified,
    })
  }

  return results
}

export const normalizeTrafficSegment = (
  segment: TrafficSegment,
  bounds: MapBounds,
  toleranceMeters = 12,
): TrafficSegment[] => {
  const clipBounds = expandBoundsMeters(bounds, 500)
  const clippedSegments = clipPolylineToBounds(segment.points, clipBounds)
  const results: TrafficSegment[] = []

  for (let i = 0; i < clippedSegments.length; i += 1) {
    const simplified = simplifyPolylineMeters(clippedSegments[i], toleranceMeters, bounds)
    if (simplified.length < 2) continue
    results.push({
      ...segment,
      id: clippedSegments.length > 1 ? `${segment.id}-c${i}` : segment.id,
      points: simplified,
    })
  }

  return results
}

export const sliceMainSnapshotToBounds = (
  snapshot: MainDataSnapshot,
  bounds: MapBounds,
): MainDataSnapshot => {
  const poiBounds = expandBoundsMeters(bounds, 1800)
  const crimeBounds = expandBoundsMeters(bounds, 750)
  const areaBounds = expandBoundsMeters(bounds, 450)

  const pois: Poi[] = []
  for (let i = 0; i < snapshot.pois.length; i += 1) {
    const poi = snapshot.pois[i]
    if (!boundsContainPoint(poiBounds, poi)) continue
    if (poi.points && poi.points.length >= 3) {
      const clipped = clipPolygonToBounds(poi.points, areaBounds)
      pois.push({
        ...poi,
        points: clipped.length >= 3 ? clipped : undefined,
      })
    } else {
      pois.push(poi)
    }
  }

  const crimeIncidents = snapshot.crimeIncidents.filter((inc) =>
    boundsContainPoint(crimeBounds, inc),
  )

  const registryRiskPoints = snapshot.registryRiskPoints.filter((rp) =>
    boundsContainPoint(crimeBounds, rp),
  )

  const noiseComplaints = (snapshot.noiseComplaints ?? []).filter((pt) =>
    boundsContainPoint(crimeBounds, pt),
  )

  const noiseSegments: NoiseSegment[] = []
  for (let i = 0; i < snapshot.noiseSegments.length; i += 1) {
    const seg = snapshot.noiseSegments[i]
    const bbox = computePointsBbox(seg.points)
    if (!bbox) continue
    const checkBounds = seg.kind === 'airport' ? expandBoundsMeters(bounds, 4300) : poiBounds
    if (boundsIntersect(bbox, checkBounds)) {
      noiseSegments.push(seg)
    }
  }

  const trafficSegments: TrafficSegment[] = []
  for (let i = 0; i < snapshot.trafficSegments.length; i += 1) {
    const seg = snapshot.trafficSegments[i]
    const bbox = computePointsBbox(seg.points)
    if (bbox && boundsIntersect(bbox, poiBounds)) {
      trafficSegments.push(seg)
    }
  }

  const landPenaltyAreas: LandPenaltyArea[] = []
  for (let i = 0; i < snapshot.landPenaltyAreas.length; i += 1) {
    const area = snapshot.landPenaltyAreas[i]
    const bbox = computePointsBbox(area.points)
    if (!bbox || !boundsIntersect(bbox, areaBounds)) continue
    landPenaltyAreas.push(area)
  }

  return {
    pois,
    crimeIncidents,
    registryRiskPoints,
    noiseSegments,
    noiseComplaints,
    landPenaltyAreas,
    trafficSegments,
    dataMode: snapshot.dataMode,
    crimeDataMode: crimeIncidents.length > 0 ? 'live' : 'empty',
    registryDataMode: registryRiskPoints.length > 0 ? 'live' : 'empty',
  }
}

export const sliceBuildingSnapshotToBounds = (
  snapshot: BuildingDataSnapshot,
  bounds: MapBounds,
): BuildingDataSnapshot => {
  const expanded = expandBoundsMeters(bounds, 250)
  const buildingFootprints = snapshot.buildingFootprints.filter((b) =>
    boundsContainPoint(expanded, b),
  )

  return {
    buildingFootprints,
    residentialSeedGrid: snapshot.residentialSeedGrid ?? null,
    buildingDataMode: snapshot.buildingDataMode,
    buildingTotalCount: snapshot.buildingTotalCount,
    buildingIsCapped: snapshot.buildingIsCapped,
  }
}

const classifyPoiFromTags = (
  tags: Record<string, string> = {},
): { category: PoiCategory; subKind?: string } | null => {
  const amenity = tags.amenity ?? ''
  const shop = tags.shop ?? ''
  const leisure = tags.leisure ?? ''
  const name = [tags.name, tags.brand, tags.operator].filter(Boolean).join(' ').toLowerCase()

  if (leisure === 'park' || leisure === 'garden' || leisure === 'nature_reserve') {
    return { category: 'parks', subKind: leisure }
  }

  if (
    ['bar', 'pub', 'nightclub', 'music_venue'].includes(amenity) ||
    leisure === 'nightclub'
  ) {
    return {
      category: 'noise',
      subKind: amenity === 'nightclub' || leisure === 'nightclub' || amenity === 'music_venue' ? 'nightclub' : 'bar',
    }
  }

  if (
    ['station', 'stop_position'].includes(tags.public_transport ?? '') ||
    ['station', 'subway_entrance', 'tram_stop'].includes(tags.railway ?? '')
  ) {
    return { category: 'transit', subKind: tags.railway || tags.public_transport || 'transit' }
  }

  // Everyday walkability POIs (distinguished via subKind from food stores)
  if (WALKABILITY_AMENITY_VALUES.has(amenity)) {
    return { category: 'groceries', subKind: amenity }
  }
  if (WALKABILITY_SHOP_VALUES.has(shop)) {
    return { category: 'groceries', subKind: shop }
  }

  // Food & grocery stores (strictly excluding alcohol/smoke/vape/dollar/pharmacy chains)
  if (
    ALCOHOL_SHOP_VALUES.has(shop) ||
    EXCLUDED_GROCERY_NAME_MARKERS.some((marker) => name.includes(marker))
  ) {
    return null
  }

  if (SUPERMARKET_VALUES.has(shop)) {
    return { category: 'groceries', subKind: 'supermarket' }
  }
  if (QUALITY_GROCERY_VALUES.has(shop)) {
    return { category: 'groceries', subKind: 'grocery' }
  }
  if (CONVENIENCE_VALUES.has(shop)) {
    return { category: 'groceries', subKind: 'convenience' }
  }

  return null
}

const centroidForLatLngs = (points: LatLng[]): LatLng | null => {
  if (points.length === 0) return null
  const bbox = computePointsBbox(points)
  if (!bbox) return points[0]
  return {
    lat: (bbox.south + bbox.north) / 2,
    lng: (bbox.west + bbox.east) / 2,
  }
}

const elementToPoi = (element: OverpassElement, bounds: MapBounds): Poi | null => {
  const classified = classifyPoiFromTags(element.tags)
  if (!classified) {
    return null
  }
  const { category, subKind } = classified

  const polygonRings =
    category === 'parks' || (category === 'groceries' && (subKind === 'supermarket' || subKind === 'grocery'))
      ? polygonAreasFromOverpassElement(element).map((area) => area.points)
      : []

  let lat = element.lat ?? element.center?.lat
  let lng = element.lon ?? element.center?.lon

  if (lat === undefined || lng === undefined) {
    const geomPoints =
      polygonRings[0] ??
      element.geometry?.map(overpassPointToLatLng) ??
      element.members?.flatMap((m) => m.geometry?.map(overpassPointToLatLng) ?? []) ??
      []
    const centroid = centroidForLatLngs(geomPoints)
    if (!centroid) {
      return null
    }
    lat = centroid.lat
    lng = centroid.lng
  }

  const areaSqm =
    category === 'parks' || category === 'groceries'
      ? polygonRings.reduce((total, ring) => total + approximatePolygonAreaSqm(ring, bounds), 0)
      : 0

  let simplifiedParkRing: LatLng[] | undefined
  if (category === 'parks' && polygonRings[0] && polygonRings[0].length >= 3) {
    const clipped = clipPolygonToBounds(polygonRings[0], expandBoundsMeters(bounds, 300))
    if (clipped.length >= 3) {
      simplifiedParkRing = simplifyPolygonRingMeters(clipped, 14, bounds)
    }
  }

  return {
    id: `${element.type}-${element.id}`,
    category,
    shopKind: element.tags?.shop,
    subKind,
    lat,
    lng,
    name: element.tags?.name ?? CATEGORY_DEFAULT_LABELS[category],
    areaSqm,
    parkStrength: category === 'parks' ? parkStrengthFromArea(areaSqm) : 1,
    points: simplifiedParkRing,
  }
}

const isCoveredOrUnderground = (tags: Record<string, string> = {}) => {
  const layer = tags.layer !== undefined ? Number(tags.layer) : 0
  return (
    tags.location === 'underground' ||
    tags.covered === 'yes' ||
    (tags.tunnel !== undefined && tags.tunnel !== 'no') ||
    (Number.isFinite(layer) && layer < 0)
  )
}

const isElevatedWay = (tags: Record<string, string> = {}) => {
  const layer = tags.layer !== undefined ? Number(tags.layer) : 0
  return (
    (tags.bridge !== undefined && tags.bridge !== 'no') ||
    tags.embankment === 'yes' ||
    (Number.isFinite(layer) && layer > 0)
  )
}

const elementToNoiseSegment = (element: OverpassElement): NoiseSegment | null => {
  const tags = element.tags ?? {}
  if (!element.geometry || element.geometry.length < 2) {
    return null
  }

  // Underground tunnels (highway tunnels like the Big Dig, deep subways) do not radiate surface noise
  if (isCoveredOrUnderground(tags)) {
    return null
  }

  const highway = tags.highway
  const railway = tags.railway

  // Subways are predominantly underground even when OSM omits tunnel=yes; count only elevated sections
  if (railway === 'subway' && !isElevatedWay(tags)) {
    return null
  }

  const kind: NoiseSourceKind | null =
    tags.aeroway === 'runway'
      ? 'airport'
      : railway && ['rail', 'light_rail', 'subway'].includes(railway)
        ? 'rail'
        : highway && ['motorway', 'trunk', 'primary', 'secondary'].includes(highway)
          ? 'road'
          : null

  if (!kind) {
    return null
  }

  return {
    id: `${element.type}-${element.id}`,
    name: tags.name ?? tags.aeroway ?? railway ?? highway ?? kind,
    kind,
    roadClass: kind === 'rail' ? railway : highway,
    points: element.geometry.map(overpassPointToLatLng),
  }
}

const landPenaltyTemplateFromTags = (
  tags: Record<string, string>,
): Pick<LandPenaltyArea, 'kind' | 'maxScore'> | null => {
  const underground = isCoveredOrUnderground(tags)
  const isWater =
    tags.natural === 'water' ||
    tags.natural === 'bay' ||
    tags.natural === 'strait' ||
    tags.place === 'sea' ||
    tags.place === 'ocean' ||
    (tags.water !== undefined && HARD_WATER_VALUES.has(tags.water)) ||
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
  if (
    tags.landuse === 'industrial' ||
    tags.power === 'plant' ||
    tags.man_made === 'wastewater_plant'
  ) {
    return { kind: 'industrial', maxScore: 0 }
  }
  if (tags.amenity === 'parking') return { kind: 'parking', maxScore: 0.72 }
  // Restrict hard roadway cutouts strictly to surface expressways (motorway|trunk)
  if (!underground && (tags.highway === 'motorway' || tags.highway === 'trunk')) {
    return { kind: 'road', maxScore: 0 }
  }
  if (tags.landuse === 'commercial' || tags.landuse === 'retail') {
    return { kind: 'commercial', maxScore: 0.76 }
  }
  if (
    ['school', 'university', 'college', 'hospital'].includes(tags.amenity ?? '') ||
    ['education', 'institutional'].includes(tags.landuse ?? '')
  ) {
    return { kind: 'civic', maxScore: 0.78 }
  }
  if (tags.landuse === 'cemetery' || tags.amenity === 'grave_yard') {
    return { kind: 'cemetery', maxScore: 0 }
  }
  if (tags.landuse === 'residential') return { kind: 'residential', maxScore: 1 }
  if (['island', 'islet'].includes(tags.place ?? '')) return { kind: 'land', maxScore: 1 }

  if (
    [
      'allotments',
      'grass',
      'forest',
      'meadow',
      'greenfield',
      'recreation_ground',
      'village_green',
    ].includes(tags.landuse ?? '') ||
    [
      'park',
      'garden',
      'recreation_ground',
      'nature_reserve',
      'playground',
      'sports_centre',
      'pitch',
    ].includes(tags.leisure ?? '') ||
    ['wood', 'scrub', 'grassland', 'heath', 'wetland'].includes(tags.natural ?? '')
  ) {
    return { kind: 'open-space', maxScore: 0.48 }
  }

  return null
}

const elementToLandPenaltyAreas = (
  element: OverpassElement,
  bounds: MapBounds,
): LandPenaltyArea[] => {
  const tags = element.tags ?? {}
  const template = landPenaltyTemplateFromTags(tags)
  if (!template) return []

  const geometryPoints = element.geometry?.map(overpassPointToLatLng) ?? []
  const isLinearRoad =
    template.kind === 'road' &&
    geometryPoints.length >= 2 &&
    !sameLatLng(geometryPoints[0], geometryPoints[geometryPoints.length - 1])
  const isLinearWater =
    template.kind === 'water' &&
    geometryPoints.length >= 2 &&
    !sameLatLng(geometryPoints[0], geometryPoints[geometryPoints.length - 1])

  if (isLinearRoad) {
    return normalizeLandPenaltyArea(
      {
        id: `${element.type}-${element.id}-road-surface`,
        name: tags.name ?? tags.highway ?? 'road',
        kind: 'road',
        points: geometryPoints,
        maxScore: 0,
        isLinear: true,
        bufferMeters: ROAD_SURFACE_NO_GO_BUFFER_METERS,
      },
      bounds,
    )
  }

  if (isLinearWater) {
    const bufferMeters =
      tags.waterway === 'river' || tags.waterway === 'riverbank'
        ? 35
        : tags.waterway === 'dock'
          ? 28
          : 18

    return normalizeLandPenaltyArea(
      {
        id: `${element.type}-${element.id}-water-line`,
        name: tags.name ?? tags.waterway ?? 'water',
        kind: 'water',
        points: geometryPoints,
        maxScore: 0,
        isLinear: true,
        bufferMeters,
      },
      bounds,
    )
  }

  return polygonAreasFromOverpassElement(element).flatMap((area, index) =>
    normalizeLandPenaltyArea(
      {
        id: `${element.type}-${element.id}-${index}`,
        name:
          tags.name ??
          tags.aeroway ??
          tags.railway ??
          tags.landuse ??
          tags.amenity ??
          tags.natural ??
          template.kind,
        kind: template.kind,
        points: area.points,
        holes: area.holes,
        maxScore: template.maxScore,
      },
      bounds,
    ),
  )
}

const parseNumericTag = (value: string | undefined): number | null => {
  if (!value) return null
  const parsed = Number(value.replace(/[^\d.]/g, ''))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

const classifyBuildingUse = (tags: Record<string, string> = {}): BuildingFootprint['use'] => {
  const building = tags.building
  if (building && RESIDENTIAL_BUILDING_TYPES.has(building)) return 'residential'
  if (building && NON_RESIDENTIAL_BUILDING_TYPES.has(building)) return 'nonResidential'
  if (tags['addr:unit'] || tags['addr:flats']) return 'residential'
  return 'unknown'
}

const elementToBuildingFootprint = (element: OverpassElement): BuildingFootprint | null => {
  const lat = element.lat ?? element.center?.lat
  const lng = element.lon ?? element.center?.lon
  if (lat === undefined || lng === undefined) return null

  const levels = parseNumericTag(element.tags?.['building:levels'])
  const heightMeters = parseNumericTag(element.tags?.height)
  const inferredLevels =
    levels ?? (heightMeters ? Math.max(1, Math.round(heightMeters / 3.1)) : null)

  return {
    id: `${element.type}-${element.id}`,
    name: element.tags?.name ?? 'Building',
    use: classifyBuildingUse(element.tags),
    lat,
    lng,
    levels: inferredLevels,
    heightMeters,
  }
}

const buildOverpassPoiQuery = (bounds: MapBounds): string => {
  const bbox = `${bounds.south},${bounds.west},${bounds.north},${bounds.east}`
  return `[out:json][timeout:45];
(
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
);
out center geom;`
}

const buildTransportMaskQuery = (bounds: MapBounds): string => {
  const bbox = `${bounds.south},${bounds.west},${bounds.north},${bounds.east}`
  return `[out:json][timeout:45];
(
  way["highway"~"^(motorway|trunk|primary|secondary)$"](${bbox});
  way["railway"~"^(rail|light_rail|subway)$"](${bbox});
  way["aeroway"~"^(runway|taxiway|apron|aerodrome)$"](${bbox});
  relation["aeroway"~"^(runway|taxiway|apron|aerodrome)$"](${bbox});
  way["railway"~"^(yard|station)$"](${bbox});
  relation["railway"~"^(yard|station)$"](${bbox});
);
out geom;`
}

const buildWaterMaskQuery = (bounds: MapBounds): string => {
  const bbox = `${bounds.south},${bounds.west},${bounds.north},${bounds.east}`
  return `[out:json][timeout:35];
(
  way["natural"~"^(water|bay|strait)$"](${bbox});
  relation["natural"~"^(water|bay|strait)$"](${bbox});
  way["place"~"^(sea|ocean|island|islet)$"](${bbox});
  relation["place"~"^(sea|ocean|island|islet)$"](${bbox});
  way["water"](${bbox});
  relation["water"](${bbox});
  way["waterway"~"^(river|riverbank|dock|canal)$"](${bbox});
  relation["waterway"~"^(river|riverbank|dock|canal)$"](${bbox});
  way["landuse"~"^(reservoir|basin)$"](${bbox});
  relation["landuse"~"^(reservoir|basin)$"](${bbox});
);
out geom;`
}

const buildLandMaskQuery = (bounds: MapBounds): string => {
  const bbox = `${bounds.south},${bounds.west},${bounds.north},${bounds.east}`
  const isMegaMetro = boundsAreaDegSq(bounds) > MEGA_METRO_AREA_DEG_SQ

  if (isMegaMetro) {
    // Lean mega-city query: keeps all high-value residential/civic/hazard land-use polygons while
    // omitting tens of thousands of micro grass/pitch/playground/parking slivers (parks come from POIs).
    return `[out:json][timeout:35];
(
  way["landuse"~"^(railway|industrial|commercial|retail|cemetery|residential|education|institutional)$"](${bbox});
  relation["landuse"~"^(railway|industrial|commercial|retail|cemetery|residential|education|institutional)$"](${bbox});
  way["power"="plant"](${bbox});
  relation["power"="plant"](${bbox});
  way["man_made"="wastewater_plant"](${bbox});
  relation["man_made"="wastewater_plant"](${bbox});
  way["amenity"~"^(school|university|college|hospital|grave_yard)$"](${bbox});
  relation["amenity"~"^(school|university|college|hospital|grave_yard)$"](${bbox});
);
out geom;`
  }

  return `[out:json][timeout:45];
(
  way["landuse"~"^(railway|industrial|commercial|retail|cemetery)$"](${bbox});
  relation["landuse"~"^(railway|industrial|commercial|retail|cemetery)$"](${bbox});
  way["power"="plant"](${bbox});
  relation["power"="plant"](${bbox});
  way["man_made"="wastewater_plant"](${bbox});
  relation["man_made"="wastewater_plant"](${bbox});
  way["landuse"~"^(residential|allotments|education|institutional|recreation_ground|village_green)$"](${bbox});
  relation["landuse"~"^(residential|allotments|education|institutional|recreation_ground|village_green)$"](${bbox});
  way["landuse"~"^(grass|forest|meadow|greenfield)$"](${bbox});
  relation["landuse"~"^(grass|forest|meadow|greenfield)$"](${bbox});
  way["leisure"~"^(park|garden|recreation_ground|nature_reserve|playground|sports_centre|pitch)$"](${bbox});
  relation["leisure"~"^(park|garden|recreation_ground|nature_reserve|playground|sports_centre|pitch)$"](${bbox});
  way["natural"~"^(wood|scrub|grassland|heath|wetland)$"](${bbox});
  relation["natural"~"^(wood|scrub|grassland|heath|wetland)$"](${bbox});
  way["amenity"="parking"](${bbox});
  relation["amenity"="parking"](${bbox});
  way["amenity"~"^(school|university|college|hospital|grave_yard)$"](${bbox});
  relation["amenity"~"^(school|university|college|hospital|grave_yard)$"](${bbox});
);
out geom;`
}

const buildBuildingLevelsQuery = (bounds: MapBounds): string => {
  const bbox = `${bounds.south},${bounds.west},${bounds.north},${bounds.east}`
  if (boundsAreaDegSq(bounds) > MEGA_METRO_AREA_DEG_SQ) {
    // Server-side exclude non-residential buildings and omit verbose address/BIN tags (`out qt center;`)
    // so 250k+ mega-city footprints transfer 4-5x faster with zero borough bias.
    return `[out:json][timeout:30];
way["building"]["building"!~"${NON_RESIDENTIAL_BUILDING_REGEX}"](${bbox});
out qt center;`
  }

  return `[out:json][timeout:35];
(
  way["building"](${bbox});
  relation["building"](${bbox});
);
out center tags;`
}

export const inferredAadtFromRoadClass = (roadClass?: string): number => {
  if (roadClass === 'motorway') return 85_000
  if (roadClass === 'trunk') return 55_000
  if (roadClass === 'primary') return 26_000
  if (roadClass === 'secondary') return 11_000
  return 0
}

export const trafficSegmentsFromOsmRoads = (segments: NoiseSegment[]): TrafficSegment[] =>
  segments
    .filter(
      (segment) =>
        segment.kind === 'road' &&
        segment.points.length >= 2 &&
        inferredAadtFromRoadClass(segment.roadClass) >= 11_000,
    )
    .map((segment) => ({
      id: `osm-${segment.id}`,
      aadt: inferredAadtFromRoadClass(segment.roadClass),
      points: segment.points,
    }))

export const fetchPois = async (
  signal: AbortSignal,
  bounds: MapBounds,
  force = false,
): Promise<Poi[]> => {
  const payload = await cachedRequest<{ elements?: OverpassElement[] }>(
    `pois:${boundsCachePart(bounds)}`,
    () => fetchOverpassJson(buildOverpassPoiQuery(bounds), signal, 'pois'),
    { force },
  )
  const seen = new Set<string>()
  const result: Poi[] = []

  for (const element of payload.elements ?? []) {
    const poi = elementToPoi(element, bounds)
    if (!poi) continue
    const key =
      poi.category === 'transit'
        ? `${poi.category}-${(Math.round(poi.lat * 2500) / 2500).toFixed(4)}-${(Math.round(poi.lng * 2500) / 2500).toFixed(4)}`
        : `${poi.category}-${poi.subKind ?? ''}-${poi.lat.toFixed(5)}-${poi.lng.toFixed(5)}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(poi)
  }

  return result
}

export const fetchNoiseAndLandMasks = async (
  signal: AbortSignal,
  bounds: MapBounds,
  force = false,
): Promise<{
  noiseSegments: NoiseSegment[]
  landPenaltyAreas: LandPenaltyArea[]
  osmTrafficSegments: TrafficSegment[]
}> => {
  const boundsKey = boundsCachePart(bounds)
  const results = await Promise.allSettled([
    cachedRequest<{ elements?: OverpassElement[] }>(
      `masks-transport:${boundsKey}`,
      () => fetchOverpassJson(buildTransportMaskQuery(bounds), signal, 'transport masks'),
      { force },
    ),
    cachedRequest<{ elements?: OverpassElement[] }>(
      `masks-water-v2:${boundsKey}`,
      () => fetchOverpassJson(buildWaterMaskQuery(bounds), signal, 'water masks'),
      { force },
    ),
    cachedRequest<{ elements?: OverpassElement[] }>(
      `masks-land-v2:${boundsKey}`,
      () => fetchOverpassJson(buildLandMaskQuery(bounds), signal, 'land masks'),
      { force },
    ),
  ])

  const elements = results.flatMap((result) =>
    result.status === 'fulfilled' ? (result.value.elements ?? []) : [],
  )

  if (elements.length === 0 && results.every((result) => result.status === 'rejected')) {
    throw new Error('OSM masks unavailable')
  }

  const noiseSegments = elements
    .map(elementToNoiseSegment)
    .filter((segment): segment is NoiseSegment => Boolean(segment))
    .flatMap((segment) => normalizeNoiseSegment(segment, bounds))

  const landPenaltyAreas = elements.flatMap((element) =>
    elementToLandPenaltyAreas(element, bounds),
  )

  return {
    noiseSegments,
    landPenaltyAreas,
    osmTrafficSegments: trafficSegmentsFromOsmRoads(noiseSegments),
  }
}

const buildingPriority = (building: BuildingFootprint) => {
  if (building.use === 'residential') return 0
  if (building.levels !== null || building.heightMeters !== null) return 1
  if (building.use === 'nonResidential') return 2
  return 3
}

export const buildResidentialSeedGrid = (
  buildings: BuildingFootprint[],
  bounds: MapBounds,
  cellSizeMeters = 75,
): ResidentialSeedGrid | null => {
  const mLng = metersPerDegreeLngForBounds(bounds)
  const widthMeters = Math.max(cellSizeMeters, (bounds.east - bounds.west) * mLng)
  const heightMeters = Math.max(cellSizeMeters, (bounds.north - bounds.south) * METERS_PER_DEGREE_LAT)
  const cols = Math.max(1, Math.ceil(widthMeters / cellSizeMeters))
  const rows = Math.max(1, Math.ceil(heightMeters / cellSizeMeters))
  const seedCells = new Uint8Array(cols * rows)
  let stampedAny = false

  // O(buildings.length) pass: stamp unique occupied cells across 100% of eligible buildings
  for (let i = 0; i < buildings.length; i += 1) {
    const b = buildings[i]
    if (b.use === 'nonResidential') continue
    const col = Math.floor(((b.lng - bounds.west) * mLng) / cellSizeMeters)
    const row = Math.floor(((bounds.north - b.lat) * METERS_PER_DEGREE_LAT) / cellSizeMeters)
    if (col >= 0 && col < cols && row >= 0 && row < rows) {
      seedCells[row * cols + col] = 1
      stampedAny = true
    }
  }

  if (!stampedAny) {
    return null
  }

  // O(gridCells * diskKernel) dilation (~2ms for 300k buildings)
  const mask = new Uint8Array(cols * rows)
  const radiusCells = Math.max(1, Math.ceil(RESIDENTIAL_BUILDING_EVIDENCE_METERS / cellSizeMeters))
  const maxDistCellsSq =
    Math.pow(RESIDENTIAL_BUILDING_EVIDENCE_METERS / cellSizeMeters + 0.35, 2)
  const offsets: Array<[number, number]> = []

  for (let dr = -radiusCells; dr <= radiusCells; dr += 1) {
    for (let dc = -radiusCells; dc <= radiusCells; dc += 1) {
      if (dr * dr + dc * dc <= maxDistCellsSq) {
        offsets.push([dr, dc])
      }
    }
  }

  for (let row = 0; row < rows; row += 1) {
    const rowOffset = row * cols
    for (let col = 0; col < cols; col += 1) {
      if (!seedCells[rowOffset + col]) continue
      for (let k = 0; k < offsets.length; k += 1) {
        const nr = row + offsets[k][0]
        const nc = col + offsets[k][1]
        if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
          mask[nr * cols + nc] = 1
        }
      }
    }
  }

  return {
    cellSizeMeters,
    cols,
    rows,
    bounds,
    maskBase64: encodeBitmaskBase64(mask),
  }
}

export const fetchBuildingFootprints = async (
  signal: AbortSignal,
  bounds: MapBounds,
  force = false,
): Promise<BuildingFetchResult & { residentialSeedGrid: ResidentialSeedGrid | null }> => {
  const payload = await cachedRequest<{ elements?: OverpassElement[] }>(
    `building-levels-v2:${boundsCachePart(bounds)}`,
    () => fetchOverpassJson(buildBuildingLevelsQuery(bounds), signal, 'buildings'),
    { force },
  )
  const buildings = (payload.elements ?? [])
    .map(elementToBuildingFootprint)
    .filter((building): building is BuildingFootprint => Boolean(building))

  // Build the compact bit-packed residentialSeedGrid from 100% of ALL buildings BEFORE any
  // storage cap so mega-cities never starve entire boroughs (e.g. Manhattan vs Brooklyn).
  const residentialSeedGrid = buildResidentialSeedGrid(buildings, bounds, 75)

  // When the bit-packed seed grid already encodes all buildings, avoid storing 120k raw JSON
  // objects in IndexedDB/worker messages (keeps memory & worker transfer instantaneous).
  if (residentialSeedGrid && buildings.length > 8_000) {
    return {
      buildings: [],
      total: buildings.length,
      isCapped: false,
      residentialSeedGrid,
    }
  }

  const isCapped = buildings.length > BUILDING_STORE_LIMIT
  const stored = isCapped
    ? [...buildings]
        .sort((first, second) => buildingPriority(first) - buildingPriority(second))
        .slice(0, BUILDING_STORE_LIMIT)
    : buildings

  return {
    buildings: stored,
    total: buildings.length,
    isCapped,
    residentialSeedGrid,
  }
}

const fetchJsonWithTimeout = async <T>(
  url: string,
  signal: AbortSignal,
  timeoutMs = OPEN_DATA_TIMEOUT_MS,
): Promise<T> => {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs)
  if (signal.aborted) {
    controller.abort()
  } else {
    signal.addEventListener('abort', onAbort, { once: true })
  }
  try {
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    return (await response.json()) as T
  } finally {
    globalThis.clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

const buildBostonCrimeSql = (bounds: MapBounds, cutoffIsoDate: string | null): string => {
  const dateClause = cutoffIsoDate ? `AND "OCCURRED_ON_DATE" >= '${cutoffIsoDate}'` : ''
  return `SELECT "_id", "INCIDENT_NUMBER", "OFFENSE_DESCRIPTION", "UCR_PART", "Lat", "Long"
FROM "${CRIME_RESOURCE_ID}"
WHERE "Lat" IS NOT NULL
  AND "Long" IS NOT NULL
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
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%SHOPLIFT%'
  AND "OFFENSE_DESCRIPTION" NOT ILIKE '%FRAUD%'
  ${dateClause}
ORDER BY "OCCURRED_ON_DATE" DESC
LIMIT 25000`
}

const fetchBostonPdCrime = async (
  signal: AbortSignal,
  bounds: MapBounds,
): Promise<CrimeIncident[]> => {
  const rollingCutoff = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10)

  const run = async (sql: string): Promise<CrimeRecord[]> => {
    const url = new URL('https://data.boston.gov/api/3/action/datastore_search_sql')
    url.searchParams.set('sql', sql)
    const payload = await fetchJsonWithTimeout<{
      success?: boolean
      result?: { records?: CrimeRecord[] }
    }>(url.toString(), signal)
    if (!payload.success) throw new Error('Boston crime dataset unavailable')
    return payload.result?.records ?? []
  }

  let records = await run(buildBostonCrimeSql(bounds, rollingCutoff))
  if (records.length === 0) {
    records = await run(buildBostonCrimeSql(bounds, null))
  }

  const out: CrimeIncident[] = []
  for (const record of records) {
    const lat = Number(record.Lat)
    const lng = Number(record.Long)
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !boundsContainPoint(bounds, { lat, lng })) {
      continue
    }
    const category = record.UCR_PART ?? ''
    const description = record.OFFENSE_DESCRIPTION ?? ''
    const severityWeight = crimeSeverityWeight(category, description)
    if (severityWeight <= 0) continue
    out.push({
      id: record.INCIDENT_NUMBER ?? String(record._id),
      lat,
      lng,
      category,
      description,
      severityWeight,
    })
  }
  return out
}

const fetchSocrataCrime = async (
  endpoint: string,
  select: string,
  where: string,
  order: string | null,
  limit: number,
  signal: AbortSignal,
  bounds: MapBounds,
  parseRow: (row: Record<string, unknown>, index: number) => CrimeIncident | null,
): Promise<CrimeIncident[]> => {
  const url = new URL(endpoint)
  url.searchParams.set('$select', select)
  url.searchParams.set('$where', where)
  if (order) url.searchParams.set('$order', order)
  url.searchParams.set('$limit', String(limit))

  const rows = await fetchJsonWithTimeout<Array<Record<string, unknown>>>(url.toString(), signal)
  const out: CrimeIncident[] = []
  for (let i = 0; i < rows.length; i += 1) {
    const incident = parseRow(rows[i], i)
    if (
      incident &&
      (incident.severityWeight ?? 0) > 0 &&
      boundsContainPoint(bounds, incident)
    ) {
      out.push(incident)
    }
  }
  return out
}

const fetchNycCrime = async (signal: AbortSignal, bounds: MapBounds): Promise<CrimeIncident[]> =>
  fetchSocrataCrime(
    'https://data.cityofnewyork.us/resource/5uac-w243.json',
    'cmplnt_num,ofns_desc,law_cat_cd,latitude,longitude',
    `latitude between ${bounds.south.toFixed(5)} and ${bounds.north.toFixed(5)} AND longitude between ${bounds.west.toFixed(5)} and ${bounds.east.toFixed(5)} AND ofns_desc != 'PETIT LARCENY' AND ofns_desc != 'VEHICLE AND TRAFFIC LAWS'`,
    'cmplnt_fr_dt DESC',
    6000,
    signal,
    bounds,
    (row, idx) => {
      const lat = Number(row.latitude)
      const lng = Number(row.longitude)
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
      const category = String(row.law_cat_cd ?? '')
      const description = String(row.ofns_desc ?? '')
      const severityWeight = crimeSeverityWeight(category, description)
      if (severityWeight <= 0) return null
      return {
        id: String(row.cmplnt_num ?? `nyc-${idx}`),
        lat,
        lng,
        category,
        description,
        severityWeight,
      }
    },
  )

const fetchSfCrime = async (signal: AbortSignal, bounds: MapBounds): Promise<CrimeIncident[]> => {
  const cutoff = new Date(Date.now() - 300 * 24 * 60 * 60 * 1000).toISOString().slice(0, 19)
  return fetchSocrataCrime(
    'https://data.sfgov.org/resource/wg3w-h783.json',
    'incident_id,incident_category,incident_subcategory,latitude,longitude',
    `incident_datetime >= '${cutoff}' AND latitude between ${bounds.south.toFixed(5)} and ${bounds.north.toFixed(5)} AND longitude between ${bounds.west.toFixed(5)} and ${bounds.east.toFixed(5)} AND incident_category NOT IN ('Non-Criminal','Lost Property','Missing Person','Traffic Collision','Recovered Vehicle','Warrant','Case Closure','Courtesy Report','Fraud','Forgery And Counterfeiting','Other Miscellaneous')`,
    'incident_datetime DESC',
    6000,
    signal,
    bounds,
    (row, idx) => {
      const lat = Number(row.latitude)
      const lng = Number(row.longitude)
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
      const category = String(row.incident_category ?? '')
      const description = String(row.incident_subcategory ?? '')
      const severityWeight = crimeSeverityWeight(category, description)
      if (severityWeight <= 0) return null
      return {
        id: String(row.incident_id ?? `sf-${idx}`),
        lat,
        lng,
        category,
        description,
        severityWeight,
      }
    },
  )
}

const fetchChicagoCrime = async (signal: AbortSignal, bounds: MapBounds): Promise<CrimeIncident[]> => {
  const minYear = Math.max(2024, new Date().getFullYear() - 1)
  return fetchSocrataCrime(
    'https://data.cityofchicago.org/resource/ijzp-q8t2.json',
    'id,primary_type,description,latitude,longitude',
    `year >= ${minYear} AND latitude between ${bounds.south.toFixed(5)} and ${bounds.north.toFixed(5)} AND longitude between ${bounds.west.toFixed(5)} and ${bounds.east.toFixed(5)}`,
    'date DESC',
    5500,
    signal,
    bounds,
    (row, idx) => {
      const lat = Number(row.latitude)
      const lng = Number(row.longitude)
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
      const category = String(row.primary_type ?? 'Incident')
      const description = String(row.description ?? '')
      return {
        id: String(row.id ?? `chi-${idx}`),
        lat,
        lng,
        category,
        description,
        severityWeight: crimeSeverityWeight(category, description),
      }
    },
  )
}

const fetchLaCrime = async (signal: AbortSignal, bounds: MapBounds): Promise<CrimeIncident[]> =>
  fetchSocrataCrime(
    'https://data.lacity.org/resource/2nrs-mtv8.json',
    'dr_no,crm_cd_desc,lat,lon',
    `lat between ${bounds.south.toFixed(5)} and ${bounds.north.toFixed(5)} AND lon between ${bounds.west.toFixed(5)} and ${bounds.east.toFixed(5)}`,
    'date_occ DESC',
    5000,
    signal,
    bounds,
    (row, idx) => {
      const lat = Number(row.lat)
      const lng = Number(row.lon)
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
      const description = String(row.crm_cd_desc ?? '')
      return {
        id: String(row.dr_no ?? `la-${idx}`),
        lat,
        lng,
        category: 'LAPD',
        description,
        severityWeight: crimeSeverityWeight('LAPD', description),
      }
    },
  )

const fetchSeattleCrime = async (signal: AbortSignal, bounds: MapBounds): Promise<CrimeIncident[]> =>
  fetchSocrataCrime(
    'https://data.seattle.gov/resource/tazs-3rd5.json',
    'report_number,offense,offense_sub_category,latitude,longitude',
    `latitude between ${bounds.south.toFixed(5)} and ${bounds.north.toFixed(5)} AND longitude between ${bounds.west.toFixed(5)} and ${bounds.east.toFixed(5)}`,
    'offense_date DESC',
    4500,
    signal,
    bounds,
    (row, idx) => {
      const lat = Number(row.latitude)
      const lng = Number(row.longitude)
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
      const category = String(row.offense ?? 'Incident')
      const description = String(row.offense_sub_category ?? '')
      return {
        id: String(row.report_number ?? `sea-${idx}`),
        lat,
        lng,
        category,
        description,
        severityWeight: crimeSeverityWeight(category, description),
      }
    },
  )

const fetchDcCrime = async (signal: AbortSignal, bounds: MapBounds): Promise<CrimeIncident[]> => {
  const url = new URL(
    'https://maps2.dcgis.dc.gov/dcgis/rest/services/FEEDS/MPD/MapServer/8/query',
  )
  url.searchParams.set('f', 'json')
  url.searchParams.set('where', '1=1')
  url.searchParams.set('geometry', `${bounds.west},${bounds.south},${bounds.east},${bounds.north}`)
  url.searchParams.set('geometryType', 'esriGeometryEnvelope')
  url.searchParams.set('inSR', '4326')
  url.searchParams.set('spatialRel', 'esriSpatialRelIntersects')
  url.searchParams.set('outFields', 'CCN,OFFENSE,LATITUDE,LONGITUDE')
  url.searchParams.set('returnGeometry', 'false')
  url.searchParams.set('resultRecordCount', '4000')

  const payload = await fetchJsonWithTimeout<{
    features?: Array<{ attributes?: Record<string, unknown> }>
  }>(url.toString(), signal)
  const out: CrimeIncident[] = []
  for (const [idx, feature] of (payload.features ?? []).entries()) {
    const attr = feature.attributes ?? {}
    const lat = Number(attr.LATITUDE)
    const lng = Number(attr.LONGITUDE)
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !boundsContainPoint(bounds, { lat, lng })) {
      continue
    }
    const offense = String(attr.OFFENSE ?? 'Incident')
    const severityWeight = crimeSeverityWeight(offense, offense)
    if (severityWeight <= 0) continue
    out.push({
      id: String(attr.CCN ?? `dc-${idx}`),
      lat,
      lng,
      category: offense,
      description: offense,
      severityWeight,
    })
  }
  return out
}

const fetchUkPoliceCrime = async (signal: AbortSignal, bounds: MapBounds): Promise<CrimeIncident[]> => {
  const center = centerForBounds(bounds)
  const url = `https://data.police.uk/api/crimes-street/all-crime?lat=${center.lat.toFixed(5)}&lng=${center.lng.toFixed(5)}`
  const rows = await fetchJsonWithTimeout<
    Array<{
      id?: number
      category?: string
      location?: { latitude?: string; longitude?: string }
    }>
  >(url, signal)
  const out: CrimeIncident[] = []
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    const lat = Number(row.location?.latitude)
    const lng = Number(row.location?.longitude)
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !boundsContainPoint(bounds, { lat, lng })) {
      continue
    }
    const category = row.category ?? 'crime'
    const severityWeight = crimeSeverityWeight(category, category)
    if (severityWeight <= 0) continue
    out.push({
      id: String(row.id ?? `uk-${i}`),
      lat,
      lng,
      category,
      description: category,
      severityWeight,
    })
  }
  return out
}

/**
 * Bbox-routed multi-city keyless public crime fetcher:
 * Boston PD, NYC NYPD, SF SFPD, Chicago CPD, LA LAPD, Seattle SPD, DC MPD, and UK Police.
 */
export const fetchCrimeIncidents = async (
  signal: AbortSignal,
  bounds: MapBounds,
  force = false,
): Promise<CrimeIncident[]> =>
  cachedRequest<CrimeIncident[]>(
    `crime-v3:${boundsCachePart(bounds)}`,
    async () => {
      if (boundsIntersect(bounds, BOSTON_BOUNDS)) {
        return fetchBostonPdCrime(signal, bounds)
      }
      if (boundsIntersect(bounds, NYC_BOUNDS)) {
        return fetchNycCrime(signal, bounds)
      }
      if (boundsIntersect(bounds, SF_BOUNDS)) {
        return fetchSfCrime(signal, bounds)
      }
      if (boundsIntersect(bounds, CHICAGO_BOUNDS)) {
        return fetchChicagoCrime(signal, bounds)
      }
      if (boundsIntersect(bounds, LA_BOUNDS)) {
        return fetchLaCrime(signal, bounds)
      }
      if (boundsIntersect(bounds, SEATTLE_BOUNDS)) {
        return fetchSeattleCrime(signal, bounds)
      }
      if (boundsIntersect(bounds, DC_BOUNDS)) {
        return fetchDcCrime(signal, bounds)
      }
      if (boundsIntersect(bounds, UK_POLICE_BOUNDS)) {
        return fetchUkPoliceCrime(signal, bounds)
      }
      return []
    },
    { force },
  )

/**
 * Fetches NYC 311 residential noise complaints (keyless Socrata CORS `*`) when bounds intersect NYC.
 */
export const fetchNoiseComplaints = async (
  signal: AbortSignal,
  bounds: MapBounds,
  force = false,
): Promise<LatLng[]> => {
  if (!supportsNoiseComplaintsData(bounds)) {
    return []
  }

  return cachedRequest<LatLng[]>(
    `noise-311:${boundsCachePart(bounds)}`,
    async () => {
      const url = new URL('https://data.cityofnewyork.us/resource/erm2-nwe9.json')
      url.searchParams.set('$select', 'latitude,longitude')
      url.searchParams.set(
        '$where',
        `complaint_type like 'Noise%' AND latitude between ${bounds.south.toFixed(5)} and ${bounds.north.toFixed(5)} AND longitude between ${bounds.west.toFixed(5)} and ${bounds.east.toFixed(5)}`,
      )
      url.searchParams.set('$order', 'created_date DESC')
      url.searchParams.set('$limit', '3500')

      const rows = await fetchJsonWithTimeout<Array<{ latitude?: string; longitude?: string }>>(
        url.toString(),
        signal,
      )
      const points: LatLng[] = []
      for (const row of rows) {
        const lat = Number(row.latitude)
        const lng = Number(row.longitude)
        if (Number.isFinite(lat) && Number.isFinite(lng) && boundsContainPoint(bounds, { lat, lng })) {
          points.push({ lat, lng })
        }
      }
      return points
    },
    { force },
  )
}

export const fetchTrafficSegments = async (
  signal: AbortSignal,
  bounds: MapBounds,
  force = false,
): Promise<TrafficSegment[]> => {
  const segments: TrafficSegment[] = []
  const pageSize = 2000

  for (let offset = 0; offset < 8000; offset += pageSize) {
    const url = new URL(
      'https://gisstg.massdot.state.ma.us/arcgis/rest/services/Roads/RoadInventoryLRS/FeatureServer/56/query',
    )
    url.searchParams.set('f', 'json')
    url.searchParams.set('where', 'AADT > 0')
    url.searchParams.set(
      'geometry',
      `${bounds.west},${bounds.south},${bounds.east},${bounds.north}`,
    )
    url.searchParams.set('geometryType', 'esriGeometryEnvelope')
    url.searchParams.set('inSR', '4326')
    url.searchParams.set('spatialRel', 'esriSpatialRelIntersects')
    url.searchParams.set('outFields', 'OBJECTID,AADT,AADT_Year')
    url.searchParams.set('returnGeometry', 'true')
    url.searchParams.set('outSR', '4326')
    url.searchParams.set('resultOffset', String(offset))
    url.searchParams.set('resultRecordCount', String(pageSize))

    const payload = await cachedRequest<{
      features?: ArcGisPolylineFeature[]
      error?: unknown
    }>(
      `traffic:${boundsCachePart(bounds)}:${offset}`,
      async () => {
        const response = await fetch(url.toString(), { signal })
        if (!response.ok) {
          throw new Error(`MassDOT traffic ${response.status}`)
        }
        return (await response.json()) as {
          features?: ArcGisPolylineFeature[]
          error?: unknown
        }
      },
      { force },
    )

    if (payload.error) {
      throw new Error('MassDOT traffic dataset unavailable')
    }

    const features = payload.features ?? []

    for (const feature of features) {
      const attributes = feature.attributes
      const aadt = Number(attributes?.AADT)
      if (!attributes || !Number.isFinite(aadt) || aadt <= 0) continue

      const paths = feature.geometry?.paths ?? []
      for (let pathIdx = 0; pathIdx < paths.length; pathIdx += 1) {
        const rawPoints: LatLng[] = []
        for (const coord of paths[pathIdx]) {
          const lng = coord[0]
          const lat = coord[1]
          if (Number.isFinite(lat) && Number.isFinite(lng)) {
            rawPoints.push({ lat, lng })
          }
        }

        if (rawPoints.length < 2) continue

        const normalized = normalizeTrafficSegment(
          {
            id: paths.length > 1 ? `${attributes.OBJECTID}-${pathIdx}` : String(attributes.OBJECTID),
            aadt,
            year: attributes.AADT_Year ?? undefined,
            points: rawPoints,
          },
          bounds,
          14,
        )
        segments.push(...normalized)
      }
    }

    if (features.length < pageSize) {
      break
    }
  }

  return segments
}
