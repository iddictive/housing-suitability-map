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
  boundsContainBounds,
  boundsContainPoint,
  boundsIntersect,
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

const GROCERY_SHOP_VALUES = new Set(['supermarket', 'grocery', 'greengrocer', 'convenience'])
const ALCOHOL_SHOP_VALUES = new Set(['alcohol', 'wine', 'beverages'])
const ALCOHOL_NAME_MARKERS = [
  'alcohol',
  'liquor',
  'wine',
  'beer',
  'craft beer',
  'spirits',
  'vodka',
  'whisky',
  'whiskey',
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

/** Geographic bounding box of Massachusetts (used to gate MassDOT queries strictly by bounds). */
const MASSACHUSETTS_BOUNDS: MapBounds = {
  south: 41.23,
  west: -73.51,
  north: 42.89,
  east: -69.92,
}

export const canServeFromBostonSeed = (bounds: MapBounds): boolean =>
  boundsContainBounds(BOSTON_BOUNDS, bounds, 0.0025)

export const supportsBostonCrimeData = (_city: CityConfig, bounds: MapBounds): boolean =>
  boundsIntersect(bounds, BOSTON_BOUNDS)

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

/**
 * Clips and Douglas-Peucker simplifies a LandPenaltyArea to the expanded target bounds,
 * eliminating multi-megabyte unclipped coastline polygons (e.g. 100k-vertex ocean rings).
 */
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
  const padMeters = segment.kind === 'airport' ? 4300 : segment.kind === 'rail' ? 500 : 400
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
  const poiBounds = expandBoundsMeters(bounds, 1600)
  const crimeBounds = expandBoundsMeters(bounds, 400)
  const areaBounds = expandBoundsMeters(bounds, 350)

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

const isGroceryShop = (tags: Record<string, string> = {}) => {
  const shop = tags.shop ?? ''
  const name = [tags.name, tags.brand, tags.operator].filter(Boolean).join(' ').toLowerCase()

  if (
    ALCOHOL_SHOP_VALUES.has(shop) ||
    ALCOHOL_NAME_MARKERS.some((marker) => name.includes(marker))
  ) {
    return false
  }

  return GROCERY_SHOP_VALUES.has(shop)
}

const categoryFromTags = (tags: Record<string, string> = {}): PoiCategory | null => {
  if (tags.leisure === 'park') return 'parks'
  if (isGroceryShop(tags)) return 'groceries'
  if (
    ['bar', 'pub', 'nightclub', 'music_venue'].includes(tags.amenity ?? '') ||
    tags.leisure === 'nightclub'
  ) {
    return 'noise'
  }
  if (
    ['station', 'stop_position'].includes(tags.public_transport ?? '') ||
    ['station', 'subway_entrance', 'tram_stop'].includes(tags.railway ?? '')
  ) {
    return 'transit'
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
  const category = categoryFromTags(element.tags)
  if (!category) {
    return null
  }

  const polygonRings =
    category === 'parks' || category === 'groceries'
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
      simplifiedParkRing = simplifyPolygonRingMeters(clipped, 10, bounds)
    }
  }

  return {
    id: `${element.type}-${element.id}`,
    category,
    shopKind: element.tags?.shop,
    lat,
    lng,
    name: element.tags?.name ?? CATEGORY_DEFAULT_LABELS[category],
    areaSqm,
    parkStrength: category === 'parks' ? parkStrengthFromArea(areaSqm) : 1,
    points: simplifiedParkRing,
  }
}

const elementToNoiseSegment = (element: OverpassElement): NoiseSegment | null => {
  const highway = element.tags?.highway
  const kind: NoiseSourceKind | null = element.tags?.aeroway
    ? 'airport'
    : element.tags?.railway
      ? 'rail'
      : highway && ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].includes(highway)
        ? 'road'
        : null

  if (!kind || !element.geometry || element.geometry.length < 2) {
    return null
  }

  return {
    id: `${element.type}-${element.id}`,
    name:
      element.tags?.name ??
      element.tags?.aeroway ??
      element.tags?.railway ??
      element.tags?.highway ??
      kind,
    kind,
    roadClass: highway,
    points: element.geometry.map(overpassPointToLatLng),
  }
}

const isCoveredOrUnderground = (tags: Record<string, string>) =>
  tags.location === 'underground' ||
  tags.covered === 'yes' ||
  (tags.tunnel !== undefined && tags.tunnel !== 'no')

const landPenaltyTemplateFromTags = (
  tags: Record<string, string>,
): Pick<LandPenaltyArea, 'kind' | 'maxScore'> | null => {
  const isWater =
    tags.natural === 'water' ||
    tags.natural === 'bay' ||
    tags.natural === 'strait' ||
    tags.place === 'sea' ||
    tags.place === 'ocean' ||
    (tags.water !== undefined && HARD_WATER_VALUES.has(tags.water)) ||
    (SURFACE_WATERWAYS.has(tags.waterway ?? '') && !isCoveredOrUnderground(tags)) ||
    tags.landuse === 'reservoir' ||
    tags.landuse === 'basin'

  if (isWater) return { kind: 'water', maxScore: 0 }
  if (tags.aeroway) return { kind: 'airport', maxScore: 0 }
  if (tags.railway === 'yard' || tags.railway === 'station' || tags.landuse === 'railway') {
    return { kind: 'rail-yard', maxScore: 0 }
  }
  if (tags.landuse === 'industrial') return { kind: 'industrial', maxScore: 0 }
  if (tags.amenity === 'parking') return { kind: 'parking', maxScore: 0 }
  if (tags.highway) return { kind: 'road', maxScore: 0 }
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
  node["leisure"="park"](${bbox});
  way["leisure"="park"](${bbox});
  relation["leisure"="park"](${bbox});
  node["shop"~"^(supermarket|grocery|greengrocer|convenience)$"](${bbox});
  way["shop"~"^(supermarket|grocery|greengrocer|convenience)$"](${bbox});
  relation["shop"~"^(supermarket|grocery|greengrocer|convenience)$"](${bbox});
  node["amenity"~"^(bar|pub|nightclub|music_venue)$"](${bbox});
  way["amenity"~"^(bar|pub|nightclub|music_venue)$"](${bbox});
  node["leisure"="nightclub"](${bbox});
  way["leisure"="nightclub"](${bbox});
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
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary)$"](${bbox});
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
  way["place"~"^(sea|ocean)$"](${bbox});
  relation["place"~"^(sea|ocean)$"](${bbox});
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
  return `[out:json][timeout:45];
(
  way["landuse"~"^(railway|industrial|commercial|retail|cemetery)$"](${bbox});
  relation["landuse"~"^(railway|industrial|commercial|retail|cemetery)$"](${bbox});
  way["landuse"~"^(residential|allotments|education|institutional|recreation_ground|village_green)$"](${bbox});
  relation["landuse"~"^(residential|allotments|education|institutional|recreation_ground|village_green)$"](${bbox});
  way["landuse"~"^(grass|forest|meadow|greenfield)$"](${bbox});
  relation["landuse"~"^(grass|forest|meadow|greenfield)$"](${bbox});
  way["leisure"~"^(park|garden|recreation_ground|nature_reserve|playground|sports_centre|pitch)$"](${bbox});
  relation["leisure"~"^(park|garden|recreation_ground|nature_reserve|playground|sports_centre|pitch)$"](${bbox});
  way["natural"~"^(wood|scrub|grassland|heath|wetland)$"](${bbox});
  relation["natural"~"^(wood|scrub|grassland|heath|wetland)$"](${bbox});
  way["place"~"^(island|islet)$"](${bbox});
  relation["place"~"^(island|islet)$"](${bbox});
  way["amenity"="parking"](${bbox});
  relation["amenity"="parking"](${bbox});
  way["amenity"~"^(school|university|college|hospital|grave_yard)$"](${bbox});
  relation["amenity"~"^(school|university|college|hospital|grave_yard)$"](${bbox});
);
out geom;`
}

const buildBuildingLevelsQuery = (bounds: MapBounds): string => {
  const bbox = `${bounds.south},${bounds.west},${bounds.north},${bounds.east}`
  return `[out:json][timeout:35];
(
  way["building"](${bbox});
  relation["building"](${bbox});
);
out center tags;`
}

export const inferredAadtFromRoadClass = (roadClass?: string): number => {
  if (roadClass === 'motorway') return 82_000
  if (roadClass === 'trunk') return 58_000
  if (roadClass === 'primary') return 36_000
  if (roadClass === 'secondary') return 18_000
  return 9_000
}

export const trafficSegmentsFromOsmRoads = (segments: NoiseSegment[]): TrafficSegment[] =>
  segments
    .filter((segment) => segment.kind === 'road' && segment.points.length >= 2)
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
    const key = `${poi.category}-${poi.lat.toFixed(5)}-${poi.lng.toFixed(5)}`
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
      `masks-water:${boundsKey}`,
      () => fetchOverpassJson(buildWaterMaskQuery(bounds), signal, 'water masks'),
      { force },
    ),
    cachedRequest<{ elements?: OverpassElement[] }>(
      `masks-land:${boundsKey}`,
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

/**
 * Compacts building footprints into a bit-packed ResidentialSeedGrid so IndexedDB
 * snapshots stay small and cold starts don't re-stamp 120k buildings.
 */
export const buildResidentialSeedGrid = (
  buildings: BuildingFootprint[],
  bounds: MapBounds,
  cellSizeMeters = 75,
): ResidentialSeedGrid | null => {
  const eligible = buildings.filter((b) => b.use !== 'nonResidential')
  if (eligible.length === 0) {
    return null
  }

  const mLng = metersPerDegreeLngForBounds(bounds)
  const widthMeters = Math.max(cellSizeMeters, (bounds.east - bounds.west) * mLng)
  const heightMeters = Math.max(cellSizeMeters, (bounds.north - bounds.south) * METERS_PER_DEGREE_LAT)
  const cols = Math.max(1, Math.ceil(widthMeters / cellSizeMeters))
  const rows = Math.max(1, Math.ceil(heightMeters / cellSizeMeters))
  const mask = new Uint8Array(cols * rows)
  const radiusCells = Math.max(1, Math.ceil(RESIDENTIAL_BUILDING_EVIDENCE_METERS / cellSizeMeters))
  const radiusSq = RESIDENTIAL_BUILDING_EVIDENCE_METERS * RESIDENTIAL_BUILDING_EVIDENCE_METERS

  for (let i = 0; i < eligible.length; i += 1) {
    const b = eligible[i]
    const px = (b.lng - bounds.west) * mLng
    const py = (bounds.north - b.lat) * METERS_PER_DEGREE_LAT
    const centerCol = Math.floor(px / cellSizeMeters)
    const centerRow = Math.floor(py / cellSizeMeters)
    const minCol = Math.max(0, centerCol - radiusCells)
    const maxCol = Math.min(cols - 1, centerCol + radiusCells)
    const minRow = Math.max(0, centerRow - radiusCells)
    const maxRow = Math.min(rows - 1, centerRow + radiusCells)

    for (let row = minRow; row <= maxRow; row += 1) {
      const dy = row * cellSizeMeters + cellSizeMeters / 2 - py
      const dySq = dy * dy
      for (let col = minCol; col <= maxCol; col += 1) {
        const dx = col * cellSizeMeters + cellSizeMeters / 2 - px
        if (dx * dx + dySq <= radiusSq) {
          mask[row * cols + col] = 1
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
    `building-levels:${boundsCachePart(bounds)}`,
    () => fetchOverpassJson(buildBuildingLevelsQuery(bounds), signal, 'buildings'),
    { force },
  )
  const buildings = (payload.elements ?? [])
    .map(elementToBuildingFootprint)
    .filter((building): building is BuildingFootprint => Boolean(building))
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
    residentialSeedGrid: buildResidentialSeedGrid(stored, bounds, 75),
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
  ${dateClause}
ORDER BY "OCCURRED_ON_DATE" DESC
LIMIT 25000`
}

const runBostonCrimeQuery = async (
  sql: string,
  signal: AbortSignal,
): Promise<CrimeRecord[]> => {
  const url = new URL('https://data.boston.gov/api/3/action/datastore_search_sql')
  url.searchParams.set('sql', sql)

  const response = await fetch(url.toString(), { signal })
  if (!response.ok) {
    throw new Error(`Boston crime ${response.status}`)
  }

  const payload = (await response.json()) as {
    success?: boolean
    result?: { records?: CrimeRecord[] }
  }

  if (!payload.success) {
    throw new Error('Boston crime dataset unavailable')
  }

  return payload.result?.records ?? []
}

/**
 * Fetches rolling 12-month Boston PD crime incidents directly via CORS GET with
 * SQL bounding-box filtering (auto-falls back to most recent records if clock drifts).
 */
export const fetchCrimeIncidents = async (
  signal: AbortSignal,
  bounds: MapBounds,
  force = false,
): Promise<CrimeIncident[]> => {
  const rollingCutoff = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10)

  const records = await cachedRequest<CrimeRecord[]>(
    `crime:${boundsCachePart(bounds)}`,
    async () => {
      const recent = await runBostonCrimeQuery(buildBostonCrimeSql(bounds, rollingCutoff), signal)
      if (recent.length > 0) {
        return recent
      }
      // Fallback if system clock is ahead of dataset's latest date
      return runBostonCrimeQuery(buildBostonCrimeSql(bounds, null), signal)
    },
    { force },
  )

  return records
    .map((record): CrimeIncident | null => {
      const lat = Number(record.Lat)
      const lng = Number(record.Long)

      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        !boundsContainPoint(bounds, { lat, lng })
      ) {
        return null
      }

      return {
        id: record.INCIDENT_NUMBER ?? String(record._id),
        lat,
        lng,
        category: record.UCR_PART ?? 'Incident',
        description: record.OFFENSE_DESCRIPTION ?? 'Incident',
      }
    })
    .filter((incident): incident is CrimeIncident => Boolean(incident))
}

/**
 * Fetches MassDOT AADT traffic segments directly via CORS GET (no hanging HEAD probe)
 * and simplifies polylines on ingest.
 */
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
