import {
  BOSTON_BOUNDS,
  CITY_OPTIONS,
  MAJOR_CITIES_BY_REGION,
  MAX_CUSTOM_CHUNK_LAT_SPAN,
  MAX_CUSTOM_CHUNK_LNG_SPAN,
  REGION_OPTIONS,
} from './config'
import { boundsCachePart, cachedRequest } from './apiCache'
import {
  boundsAreaDegSq,
  boundsContainPoint,
  boundsIntersect,
  centerForBounds,
  computePointsBbox,
  genericCityCheckpoints,
  limitBoundsAroundCenter,
  pointInLatLngRing,
  simplifyPolygonRingMeters,
} from './geo'
import type {
  AppLanguage,
  CityConfig,
  CountryCode,
  LatLng,
  MapBounds,
  PolygonArea,
  RegionOption,
  SearchSuggestion,
} from './types'

type NominatimPlace = {
  lat: string
  lon: string
  display_name: string
  addresstype?: string
  type?: string
  category?: string
  address?: Record<string, string | undefined>
  boundingbox?: [string, string, string, string]
  geojson?: {
    type?: string
    coordinates?: unknown
  }
}

const CITY_ALIASES: Record<string, string> = {
  boston: 'ma-boston',
  'boston, ma': 'ma-boston',
  'boston, massachusetts': 'ma-boston',
  бостон: 'ma-boston',
  cambridge: 'ma-cambridge',
  'cambridge, ma': 'ma-cambridge',
  'cambridge, massachusetts': 'ma-cambridge',
  кембридж: 'ma-cambridge',
  somerville: 'ma-somerville',
  'somerville, ma': 'ma-somerville',
  сомервилл: 'ma-somerville',
  сомервиль: 'ma-somerville',
  brookline: 'ma-brookline',
  'brookline, ma': 'ma-brookline',
  бруклайн: 'ma-brookline',
  moscow: 'ru-moscow',
  москва: 'ru-moscow',
  'saint petersburg': 'ru-saint-petersburg',
  'st petersburg': 'ru-saint-petersburg',
  'st. petersburg': 'ru-saint-petersburg',
  'санкт-петербург': 'ru-saint-petersburg',
  'санкт петербург': 'ru-saint-petersburg',
  петербург: 'ru-saint-petersburg',
  питер: 'ru-saint-petersburg',
  спб: 'ru-saint-petersburg',
  kazan: 'ru-kazan',
  казань: 'ru-kazan',
  yekaterinburg: 'ru-yekaterinburg',
  ekaterinburg: 'ru-yekaterinburg',
  екатеринбург: 'ru-yekaterinburg',
  сомервилль: 'ma-somerville',
}

const PRESET_LABELS_RU: Record<string, string> = {
  'ma-boston': 'Бостон',
  'ma-cambridge': 'Кембридж',
  'ma-somerville': 'Сомервилл',
  'ma-brookline': 'Бруклайн',
  'ru-moscow': 'Москва',
  'ru-saint-petersburg': 'Санкт-Петербург',
  'ru-kazan': 'Казань',
  'ru-yekaterinburg': 'Екатеринбург',
}

type GlobalCityEntry = {
  id: string
  enLabel: string
  ruLabel: string
  enSublabel: string
  ruSublabel: string
  query: string
  aliases: string[]
}

const GLOBAL_CITY_SUGGESTIONS: GlobalCityEntry[] = [
  {
    id: 'city-ny-new-york',
    enLabel: 'New York',
    ruLabel: 'Нью-Йорк',
    enSublabel: 'New York, USA',
    ruSublabel: 'Нью-Йорк, США',
    query: 'New York, NY',
    aliases: ['new york', 'nyc', 'manhattan', 'brooklyn', 'нью-йорк', 'нью йорк', 'манхэттен', 'бруклин'],
  },
  {
    id: 'city-ca-san-francisco',
    enLabel: 'San Francisco',
    ruLabel: 'Сан-Франциско',
    enSublabel: 'California, USA',
    ruSublabel: 'Калифорния, США',
    query: 'San Francisco, CA',
    aliases: ['san francisco', 'sf', 'сан-франциско', 'сан франциско'],
  },
  {
    id: 'city-il-chicago',
    enLabel: 'Chicago',
    ruLabel: 'Чикаго',
    enSublabel: 'Illinois, USA',
    ruSublabel: 'Иллинойс, США',
    query: 'Chicago, IL',
    aliases: ['chicago', 'чикаго'],
  },
  {
    id: 'city-gb-london',
    enLabel: 'London',
    ruLabel: 'Лондон',
    enSublabel: 'United Kingdom',
    ruSublabel: 'Великобритания',
    query: 'London, UK',
    aliases: ['london', 'лондон'],
  },
  {
    id: 'city-ca-los-angeles',
    enLabel: 'Los Angeles',
    ruLabel: 'Лос-Анджелес',
    enSublabel: 'California, USA',
    ruSublabel: 'Калифорния, США',
    query: 'Los Angeles, CA',
    aliases: ['los angeles', 'la', 'лос-анджелес', 'лос анджелес'],
  },
  {
    id: 'city-wa-seattle',
    enLabel: 'Seattle',
    ruLabel: 'Сиэтл',
    enSublabel: 'Washington, USA',
    ruSublabel: 'Вашингтон, США',
    query: 'Seattle, WA',
    aliases: ['seattle', 'сиэтл'],
  },
  {
    id: 'city-dc-washington',
    enLabel: 'Washington, DC',
    ruLabel: 'Вашингтон',
    enSublabel: 'District of Columbia, USA',
    ruSublabel: 'Округ Колумбия, США',
    query: 'Washington, DC',
    aliases: ['washington', 'washington dc', 'вашингтон'],
  },
  {
    id: 'city-fl-miami',
    enLabel: 'Miami',
    ruLabel: 'Майами',
    enSublabel: 'Florida, USA',
    ruSublabel: 'Флорида, США',
    query: 'Miami, FL',
    aliases: ['miami', 'майами'],
  },
  {
    id: 'city-tx-austin',
    enLabel: 'Austin',
    ruLabel: 'Остин',
    enSublabel: 'Texas, USA',
    ruSublabel: 'Техас, США',
    query: 'Austin, TX',
    aliases: ['austin', 'остин'],
  },
  {
    id: 'city-pa-philadelphia',
    enLabel: 'Philadelphia',
    ruLabel: 'Филадельфия',
    enSublabel: 'Pennsylvania, USA',
    ruSublabel: 'Пенсильвания, США',
    query: 'Philadelphia, PA',
    aliases: ['philadelphia', 'philly', 'филадельфия'],
  },
  {
    id: 'city-fr-paris',
    enLabel: 'Paris',
    ruLabel: 'Париж',
    enSublabel: 'France',
    ruSublabel: 'Франция',
    query: 'Paris, France',
    aliases: ['paris', 'париж'],
  },
  {
    id: 'city-de-berlin',
    enLabel: 'Berlin',
    ruLabel: 'Берлин',
    enSublabel: 'Germany',
    ruSublabel: 'Германия',
    query: 'Berlin, Germany',
    aliases: ['berlin', 'берлин'],
  },
  {
    id: 'city-ru-novosibirsk',
    enLabel: 'Novosibirsk',
    ruLabel: 'Новосибирск',
    enSublabel: 'Russia',
    ruSublabel: 'Россия',
    query: 'Novosibirsk',
    aliases: ['novosibirsk', 'новосибирск'],
  },
  {
    id: 'city-ru-nizhny-novgorod',
    enLabel: 'Nizhny Novgorod',
    ruLabel: 'Нижний Новгород',
    enSublabel: 'Russia',
    ruSublabel: 'Россия',
    query: 'Nizhny Novgorod',
    aliases: ['nizhny novgorod', 'нижний новгород'],
  },
]

const formatPresetLabel = (city: CityConfig, language: AppLanguage): string =>
  language === 'ru' ? (PRESET_LABELS_RU[city.id] ?? city.city) : city.city

const formatPresetSublabel = (city: CityConfig, language: AppLanguage): string => {
  if (language === 'ru') {
    return city.countryCode === 'us' ? `${city.state}, США` : 'Россия'
  }
  return city.countryCode === 'us' ? `${city.state}, USA` : 'Russia'
}

/** Well-known Greater Boston ZIP fallback metadata (used for suggestions & offline resilience). */
const KNOWN_METRO_ZIPS: Record<string, { city: string; state: string; lat: number; lng: number }> = {
  '02108': { city: 'Beacon Hill', state: 'MA', lat: 42.3578, lng: -71.0645 },
  '02109': { city: 'North End', state: 'MA', lat: 42.3629, lng: -71.0531 },
  '02110': { city: 'Downtown Boston', state: 'MA', lat: 42.3563, lng: -71.0518 },
  '02111': { city: 'Chinatown', state: 'MA', lat: 42.3511, lng: -71.0616 },
  '02113': { city: 'North End', state: 'MA', lat: 42.3651, lng: -71.0558 },
  '02114': { city: 'West End', state: 'MA', lat: 42.3621, lng: -71.0684 },
  '02115': { city: 'Fenway', state: 'MA', lat: 42.3429, lng: -71.0924 },
  '02116': { city: 'Back Bay', state: 'MA', lat: 42.3502, lng: -71.0764 },
  '02118': { city: 'South End', state: 'MA', lat: 42.3396, lng: -71.0722 },
  '02119': { city: 'Roxbury', state: 'MA', lat: 42.3237, lng: -71.0842 },
  '02120': { city: 'Mission Hill', state: 'MA', lat: 42.3333, lng: -71.1011 },
  '02122': { city: 'Dorchester', state: 'MA', lat: 42.2951, lng: -71.0535 },
  '02124': { city: 'Dorchester', state: 'MA', lat: 42.2856, lng: -71.0722 },
  '02125': { city: 'Dorchester', state: 'MA', lat: 42.3154, lng: -71.0596 },
  '02127': { city: 'South Boston', state: 'MA', lat: 42.3358, lng: -71.0413 },
  '02128': { city: 'East Boston', state: 'MA', lat: 42.3752, lng: -71.0352 },
  '02129': { city: 'Charlestown', state: 'MA', lat: 42.3792, lng: -71.0626 },
  '02130': { city: 'Jamaica Plain', state: 'MA', lat: 42.3112, lng: -71.1135 },
  '02131': { city: 'Roslindale', state: 'MA', lat: 42.2836, lng: -71.1268 },
  '02132': { city: 'West Roxbury', state: 'MA', lat: 42.2799, lng: -71.1604 },
  '02134': { city: 'Allston', state: 'MA', lat: 42.3552, lng: -71.1328 },
  '02135': { city: 'Brighton', state: 'MA', lat: 42.3501, lng: -71.1546 },
  '02138': { city: 'Cambridge', state: 'MA', lat: 42.3778, lng: -71.1286 },
  '02139': { city: 'Cambridge', state: 'MA', lat: 42.3641, lng: -71.1023 },
  '02140': { city: 'North Cambridge', state: 'MA', lat: 42.3935, lng: -71.1324 },
  '02141': { city: 'East Cambridge', state: 'MA', lat: 42.3705, lng: -71.0846 },
  '02142': { city: 'Kendall Square', state: 'MA', lat: 42.3627, lng: -71.0842 },
  '02143': { city: 'Somerville', state: 'MA', lat: 42.3821, lng: -71.0962 },
  '02144': { city: 'Somerville', state: 'MA', lat: 42.3987, lng: -71.1225 },
  '02145': { city: 'Somerville', state: 'MA', lat: 42.3924, lng: -71.0906 },
  '02210': { city: 'Seaport', state: 'MA', lat: 42.3489, lng: -71.0445 },
  '02215': { city: 'Fenway-Kenmore', state: 'MA', lat: 42.3474, lng: -71.1016 },
  '02445': { city: 'Brookline', state: 'MA', lat: 42.3266, lng: -71.1277 },
  '02446': { city: 'Brookline', state: 'MA', lat: 42.3422, lng: -71.1213 },
}

export const isUsZipCode = (value: string): boolean => /^\d{5}(?:-\d{4})?$/.test(value.trim())

export const titleCasePlaceName = (value: string): string =>
  value
    .trim()
    .split(/\s+/)
    .map((word) => {
      if (/^[A-Z]{2,}$/.test(word) || /^\d/.test(word)) {
        return word
      }
      return word
        .split('-')
        .map((part) => (part ? `${part[0].toUpperCase()}${part.slice(1).toLowerCase()}` : part))
        .join('-')
    })
    .join(' ')

export const slugifyFilePart = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '') || 'region'

export function findCityById(id: string): CityConfig | undefined {
  return CITY_OPTIONS.find((city) => city.id === id)
}

const regionByCode = new Map<string, RegionOption>(
  REGION_OPTIONS.map((region) => [region.code.toUpperCase(), region]),
)

const regionByLowerName = new Map<string, RegionOption>(
  REGION_OPTIONS.map((region) => [region.name.toLowerCase(), region]),
)

const resolveRegionFromAddress = (
  address?: Record<string, string | undefined>,
): { countryCode: CountryCode; state: string } => {
  const ccRaw = (address?.country_code ?? '').toLowerCase()
  const countryCode: CountryCode = ccRaw === 'us' ? 'us' : ccRaw === 'ru' ? 'ru' : 'global'

  if (countryCode === 'us') {
    const isoLvl4 = address?.['ISO3166-2-lvl4']
    if (isoLvl4 && isoLvl4.toUpperCase().startsWith('US-')) {
      const code = isoLvl4.slice(3).toUpperCase()
      if (regionByCode.has(code)) {
        return { countryCode: 'us', state: code }
      }
    }
    const stateName = (address?.state ?? '').toLowerCase()
    const matched = regionByLowerName.get(stateName)
    if (matched) {
      return { countryCode: 'us', state: matched.code }
    }
    return { countryCode: 'us', state: 'US' }
  }

  if (countryCode === 'ru') {
    return { countryCode: 'ru', state: 'RU' }
  }

  return {
    countryCode: 'global',
    state: (address?.country_code ?? 'GL').toUpperCase(),
  }
}

const normalizeRing = (points: LatLng[]): LatLng[] => {
  if (points.length > 1) {
    const first = points[0]
    const last = points[points.length - 1]
    if (Math.abs(first.lat - last.lat) < 1e-8 && Math.abs(first.lng - last.lng) < 1e-8) {
      return points.slice(0, -1)
    }
  }
  return points
}

const latLngFromGeoJsonPosition = (position: unknown): LatLng | null => {
  if (!Array.isArray(position) || position.length < 2) return null
  const lng = Number(position[0])
  const lat = Number(position[1])
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null
}

const latLngRingFromGeoJsonRing = (ring: unknown): LatLng[] => {
  if (!Array.isArray(ring)) return []
  const points = ring
    .map(latLngFromGeoJsonPosition)
    .filter((point): point is LatLng => Boolean(point))
  return normalizeRing(points)
}

const cityBoundaryAreasFromGeoJson = (
  geojson: NominatimPlace['geojson'],
  bounds: MapBounds,
): PolygonArea[] => {
  if (!geojson?.coordinates) return []

  const polygons =
    geojson.type === 'Polygon'
      ? [geojson.coordinates]
      : geojson.type === 'MultiPolygon' && Array.isArray(geojson.coordinates)
        ? geojson.coordinates
        : []

  return polygons
    .map((polygon): PolygonArea | null => {
      if (!Array.isArray(polygon)) return null
      const [outerRing, ...innerRings] = polygon
      const rawOuter = latLngRingFromGeoJsonRing(outerRing)
      if (rawOuter.length < 3) return null

      const simplifiedOuter = simplifyPolygonRingMeters(rawOuter, 35, bounds)
      if (simplifiedOuter.length < 3) return null

      const holes = innerRings
        .map(latLngRingFromGeoJsonRing)
        .filter((hole) => hole.length >= 3)
        .map((hole) => simplifyPolygonRingMeters(hole, 35, bounds))
        .filter((hole) => hole.length >= 3)

      return {
        points: simplifiedOuter,
        holes: holes.length > 0 ? holes : undefined,
      }
    })
    .filter((area): area is PolygonArea => Boolean(area))
}

const localityNameFromPlace = (place: NominatimPlace, fallback: string): string => {
  const addr = place.address ?? {}
  const locality =
    addr.city ||
    addr.town ||
    addr.village ||
    addr.municipality ||
    addr.borough ||
    addr.suburb ||
    addr.neighbourhood ||
    addr.county

  if (locality) {
    return locality
  }

  const firstSegment = place.display_name.split(',')[0]?.trim()
  return firstSegment || fallback
}

const isCityOrAreaPlace = (place: NominatimPlace): boolean => {
  const addr = place.address ?? {}
  if (
    addr.city ||
    addr.town ||
    addr.village ||
    addr.municipality ||
    addr.borough ||
    addr.township ||
    addr.hamlet ||
    addr.suburb ||
    addr.neighbourhood ||
    addr.postcode
  ) {
    return true
  }

  return [
    'city',
    'town',
    'village',
    'municipality',
    'borough',
    'township',
    'hamlet',
    'suburb',
    'neighbourhood',
    'quarter',
    'postcode',
    'administrative',
  ].includes(place.addresstype ?? place.type ?? '')
}

const clampZipBounds = (rawBounds: MapBounds | null, center: LatLng): MapBounds => {
  const minHalfLat = 0.014
  const minHalfLng = 0.019
  const maxHalfLat = 0.04
  const maxHalfLng = 0.052

  if (!rawBounds) {
    return {
      south: center.lat - 0.018,
      north: center.lat + 0.018,
      west: center.lng - 0.024,
      east: center.lng + 0.024,
    }
  }

  const halfLat = Math.min(
    maxHalfLat,
    Math.max(minHalfLat, (rawBounds.north - rawBounds.south) / 2),
  )
  const halfLng = Math.min(
    maxHalfLng,
    Math.max(minHalfLng, (rawBounds.east - rawBounds.west) / 2),
  )

  const candidate: MapBounds = {
    south: center.lat - halfLat,
    north: center.lat + halfLat,
    west: center.lng - halfLng,
    east: center.lng + halfLng,
  }

  // If the ZIP center lies inside Greater Boston, clamp cleanly within BOSTON_BOUNDS
  // so it hits the instant zero-network Boston v2 seed!
  if (boundsContainPoint(BOSTON_BOUNDS, center)) {
    return {
      south: Math.max(BOSTON_BOUNDS.south, candidate.south),
      north: Math.min(BOSTON_BOUNDS.north, candidate.north),
      west: Math.max(BOSTON_BOUNDS.west, candidate.west),
      east: Math.min(BOSTON_BOUNDS.east, candidate.east),
    }
  }

  return candidate
}

const pointInAnyArea = (point: LatLng, areas: PolygonArea[]): boolean => {
  for (let i = 0; i < areas.length; i += 1) {
    const area = areas[i]
    if (!pointInLatLngRing(point, area.points)) continue
    if (area.holes && area.holes.some((hole) => pointInLatLngRing(point, hole))) {
      continue
    }
    return true
  }
  return false
}

/**
 * When a mega-city's geocoder pin sits near its edge (e.g. NYC City Hall beside New Jersey,
 * Chicago along Lake Michigan, SF along the bay/ocean), nudge the capped bounding box gently
 * toward the city's in-polygon land mass so we frame urban neighborhoods instead of blank voids.
 */
const reframeMegaCityBounds = (
  limitedBounds: MapBounds,
  fullBounds: MapBounds | null,
  center: LatLng,
  areas: PolygonArea[],
): MapBounds => {
  if (areas.length === 0) return limitedBounds
  const latSpan = limitedBounds.north - limitedBounds.south
  const lngSpan = limitedBounds.east - limitedBounds.west
  if (latSpan <= 0 || lngSpan <= 0) return limitedBounds

  const gridN = 11
  let inCount = 0
  let sumLat = 0
  let sumLng = 0

  for (let r = 0; r < gridN; r += 1) {
    const lat = limitedBounds.south + ((r + 0.5) / gridN) * latSpan
    for (let c = 0; c < gridN; c += 1) {
      const lng = limitedBounds.west + ((c + 0.5) / gridN) * lngSpan
      if (pointInAnyArea({ lat, lng }, areas)) {
        inCount += 1
        sumLat += lat
        sumLng += lng
      }
    }
  }

  const inFraction = inCount / (gridN * gridN)
  if (inCount < 5 || inFraction >= 0.72) {
    return limitedBounds
  }

  const boxCenter = centerForBounds(limitedBounds)
  const rawOffsetLat = sumLat / inCount - boxCenter.lat
  const rawOffsetLng = sumLng / inCount - boxCenter.lng
  // Only shift an axis that is genuinely lopsided outside the municipality (> 10% of span),
  // preserving downtown framing on balanced axes (e.g. shift NYC east off NJ without dropping UES/UWS).
  let dLat = Math.abs(rawOffsetLat) > latSpan * 0.1 ? rawOffsetLat * 0.65 : 0
  let dLng = Math.abs(rawOffsetLng) > lngSpan * 0.1 ? rawOffsetLng * 0.65 : 0
  if (dLat === 0 && dLng === 0) {
    return limitedBounds
  }

  // Keep the geocoder center comfortably inside the central 68% of the framed bounds
  const maxShiftLat = latSpan * 0.34
  const maxShiftLng = lngSpan * 0.34
  const targetCenterLat = Math.max(
    center.lat - maxShiftLat,
    Math.min(center.lat + maxShiftLat, boxCenter.lat + dLat),
  )
  const targetCenterLng = Math.max(
    center.lng - maxShiftLng,
    Math.min(center.lng + maxShiftLng, boxCenter.lng + dLng),
  )
  dLat = targetCenterLat - boxCenter.lat
  dLng = targetCenterLng - boxCenter.lng

  let south = limitedBounds.south + dLat
  let north = limitedBounds.north + dLat
  let west = limitedBounds.west + dLng
  let east = limitedBounds.east + dLng

  if (fullBounds) {
    if (south < fullBounds.south) {
      const fix = fullBounds.south - south
      south += fix
      north += fix
    } else if (north > fullBounds.north) {
      const fix = north - fullBounds.north
      south -= fix
      north -= fix
    }
    if (west < fullBounds.west) {
      const fix = fullBounds.west - west
      west += fix
      east += fix
    } else if (east > fullBounds.east) {
      const fix = east - fullBounds.east
      west -= fix
      east -= fix
    }
  }

  // Final safety check: geocoder center must remain inside the shifted bounds
  const candidate: MapBounds = { south, west, north, east }
  return boundsContainPoint(candidate, center) ? candidate : limitedBounds
}

const cityConfigFromNominatimPlace = (
  place: NominatimPlace,
  fallbackLabel: string,
  idPrefix: string,
  isZip = false,
): CityConfig => {
  const lat = Number(place.lat)
  const lng = Number(place.lon)
  const center: LatLng = { lat, lng }
  const { countryCode, state } = resolveRegionFromAddress(place.address)
  const [southRaw, northRaw, westRaw, eastRaw] = place.boundingbox ?? []
  const parsedBounds: MapBounds = {
    south: Number(southRaw),
    north: Number(northRaw),
    west: Number(westRaw),
    east: Number(eastRaw),
  }
  const hasFiniteBounds =
    Object.values(parsedBounds).every(Number.isFinite) &&
    parsedBounds.north > parsedBounds.south &&
    parsedBounds.east > parsedBounds.west

  const fallbackBounds: MapBounds = {
    south: lat - 0.032,
    north: lat + 0.032,
    west: lng - 0.044,
    east: lng + 0.044,
  }

  let safeBounds: MapBounds
  let dataBounds: MapBounds | undefined
  let boundaryAreas: PolygonArea[] | undefined

  if (isZip) {
    safeBounds = clampZipBounds(hasFiniteBounds ? parsedBounds : null, center)
  } else {
    const limitedBounds = limitBoundsAroundCenter(
      hasFiniteBounds ? parsedBounds : fallbackBounds,
      center,
    )
    const rawAreas = cityBoundaryAreasFromGeoJson(place.geojson, limitedBounds)
    const latSpan = hasFiniteBounds ? parsedBounds.north - parsedBounds.south : 0
    const lngSpan = hasFiniteBounds ? parsedBounds.east - parsedBounds.west : 0
    const canUseBoundaryBounds =
      rawAreas.length > 0 && hasFiniteBounds && latSpan <= 0.45 && lngSpan <= 0.55

    const framedLimitedBounds =
      rawAreas.length > 0 && (!canUseBoundaryBounds || latSpan > 0.16 || lngSpan > 0.2)
        ? reframeMegaCityBounds(
            limitedBounds,
            hasFiniteBounds ? parsedBounds : null,
            center,
            rawAreas,
          )
        : limitedBounds

    safeBounds = canUseBoundaryBounds ? parsedBounds : framedLimitedBounds
    dataBounds =
      canUseBoundaryBounds && (latSpan > 0.16 || lngSpan > 0.2) ? framedLimitedBounds : undefined
    boundaryAreas = rawAreas.length > 0 ? rawAreas : undefined
  }

  const label = isZip ? fallbackLabel : localityNameFromPlace(place, fallbackLabel)

  return {
    id: `${idPrefix}-${state.toLowerCase()}-${slugifyFilePart(label)}`,
    countryCode,
    state,
    city: label,
    bounds: safeBounds,
    dataBounds,
    boundaryAreas,
    center,
    checkpoints: genericCityCheckpoints(label, safeBounds, center),
    isCustomSelection: false,
  }
}

export function getSearchSuggestions(
  query: string,
  language: AppLanguage = 'en',
): SearchSuggestion[] {
  const trimmed = query.trim()
  const lower = trimmed.toLowerCase()
  const usCountryLabel = language === 'ru' ? 'США' : 'USA'
  const ruCountryLabel = language === 'ru' ? 'Россия' : 'Russia'

  if (!trimmed) {
    return CITY_OPTIONS.map((city) => ({
      id: city.id,
      label: formatPresetLabel(city, language),
      sublabel: formatPresetSublabel(city, language),
      kind: 'preset',
      cityConfig: city,
      query: city.countryCode === 'us' ? `${city.city}, ${city.state}` : city.city,
    }))
  }

  const suggestions: SearchSuggestion[] = []
  const seenIds = new Set<string>()

  // 1. US ZIP code suggestion (3 to 5 digits)
  if (/^\d{3,5}(?:-\d{0,4})?$/.test(trimmed)) {
    const zip5 = trimmed.slice(0, 5)
    const knownZip = KNOWN_METRO_ZIPS[zip5]
    if (trimmed.length === 5 || /^\d{5}-\d{4}$/.test(trimmed)) {
      suggestions.push({
        id: `zip-${zip5}`,
        label: knownZip ? `${knownZip.city} (${zip5})` : `ZIP ${zip5}`,
        sublabel: knownZip
          ? `${knownZip.state}, ${usCountryLabel}`
          : language === 'ru'
            ? 'Почтовый индекс США'
            : 'US Postal Code',
        kind: 'zip',
        query: zip5,
      })
      seenIds.add(`zip-${zip5}`)
    }

    for (const [zip, info] of Object.entries(KNOWN_METRO_ZIPS)) {
      if (!zip.startsWith(trimmed) || seenIds.has(`zip-${zip}`)) continue
      suggestions.push({
        id: `zip-${zip}`,
        label: `${info.city} (${zip})`,
        sublabel: `${info.state}, ${usCountryLabel}`,
        kind: 'zip',
        query: zip,
      })
      seenIds.add(`zip-${zip}`)
      if (suggestions.length >= 6) break
    }

    return suggestions
  }

  // 2. Match alias directly to a preset
  const aliasId = CITY_ALIASES[lower]
  if (aliasId) {
    const preset = findCityById(aliasId)
    if (preset) {
      suggestions.push({
        id: preset.id,
        label: formatPresetLabel(preset, language),
        sublabel: formatPresetSublabel(preset, language),
        kind: 'preset',
        cityConfig: preset,
        query: preset.countryCode === 'us' ? `${preset.city}, ${preset.state}` : preset.city,
      })
      seenIds.add(preset.id)
    }
  }

  // 3. Preset cities matching prefix or substring (English + Russian + aliases)
  for (const city of CITY_OPTIONS) {
    if (seenIds.has(city.id)) continue
    const region = regionByCode.get(city.state.toUpperCase())
    const haystack = [
      city.city,
      PRESET_LABELS_RU[city.id] ?? '',
      `${city.city}, ${city.state}`,
      region?.name ?? '',
      ...Object.entries(CITY_ALIASES)
        .filter(([, id]) => id === city.id)
        .map(([alias]) => alias),
    ]
      .join(' ')
      .toLowerCase()

    if (haystack.includes(lower)) {
      suggestions.push({
        id: city.id,
        label: formatPresetLabel(city, language),
        sublabel: formatPresetSublabel(city, language),
        kind: 'preset',
        cityConfig: city,
        query: city.countryCode === 'us' ? `${city.city}, ${city.state}` : city.city,
      })
      seenIds.add(city.id)
    }
  }

  // 4. Major US & global cities with Russian + English aliases
  const startsWithMatches: SearchSuggestion[] = []
  const includesMatches: SearchSuggestion[] = []

  for (const entry of GLOBAL_CITY_SUGGESTIONS) {
    if (seenIds.has(entry.id)) continue
    const exactStart = entry.aliases.some((alias) => alias.startsWith(lower))
    const anyMatch = exactStart || entry.aliases.some((alias) => alias.includes(lower))
    if (!anyMatch) continue

    const item: SearchSuggestion = {
      id: entry.id,
      label: language === 'ru' ? entry.ruLabel : entry.enLabel,
      sublabel: language === 'ru' ? entry.ruSublabel : entry.enSublabel,
      kind: 'city',
      query: entry.query,
    }
    if (exactStart) {
      startsWithMatches.push(item)
    } else {
      includesMatches.push(item)
    }
    seenIds.add(entry.id)
  }

  // 5. Cross-state / cross-region major cities
  for (const [regionCode, cities] of Object.entries(MAJOR_CITIES_BY_REGION)) {
    const region = regionByCode.get(regionCode)
    if (!region) continue

    for (const cityName of cities) {
      const id = `city-${regionCode.toLowerCase()}-${slugifyFilePart(cityName)}`
      const matchingPreset = CITY_OPTIONS.find(
        (c) =>
          c.state.toUpperCase() === regionCode &&
          c.city.toLowerCase() === cityName.toLowerCase(),
      )
      if (matchingPreset && seenIds.has(matchingPreset.id)) continue
      if (seenIds.has(id)) continue

      const fullLabel = region.countryCode === 'us' ? `${cityName}, ${regionCode}` : cityName
      const candidateLower = `${cityName} ${regionCode} ${region.name}`.toLowerCase()

      if (cityName.toLowerCase().startsWith(lower) || fullLabel.toLowerCase().startsWith(lower)) {
        startsWithMatches.push({
          id,
          label: cityName,
          sublabel: region.countryCode === 'us' ? `${region.name}, ${usCountryLabel}` : ruCountryLabel,
          kind: 'city',
          query: fullLabel,
        })
        seenIds.add(id)
      } else if (candidateLower.includes(lower)) {
        includesMatches.push({
          id,
          label: cityName,
          sublabel: region.countryCode === 'us' ? `${region.name}, ${usCountryLabel}` : ruCountryLabel,
          kind: 'city',
          query: fullLabel,
        })
        seenIds.add(id)
      }
    }
  }

  return [...suggestions, ...startsWithMatches, ...includesMatches].slice(0, 8)
}

type PhotonFeature = {
  geometry?: { coordinates?: [number, number] }
  properties?: {
    name?: string
    city?: string
    town?: string
    state?: string
    countrycode?: string
    postcode?: string
    type?: string
    extent?: [number, number, number, number]
  }
}

const photonFeatureToNominatimPlace = (feature: PhotonFeature): NominatimPlace | null => {
  const coords = feature.geometry?.coordinates
  if (!coords || coords.length < 2) return null
  const [lng, lat] = coords
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  const props = feature.properties ?? {}
  const ext = props.extent
  const boundingbox: [string, string, string, string] | undefined =
    ext && ext.length === 4 && ext.every(Number.isFinite)
      ? [
          String(Math.min(ext[1], ext[3])),
          String(Math.max(ext[1], ext[3])),
          String(Math.min(ext[0], ext[2])),
          String(Math.max(ext[0], ext[2])),
        ]
      : undefined

  return {
    lat: String(lat),
    lon: String(lng),
    display_name: [props.name, props.city, props.state, props.countrycode]
      .filter(Boolean)
      .join(', '),
    addresstype: props.type,
    type: props.type,
    address: {
      city: props.city ?? (props.type === 'city' ? props.name : undefined),
      town: props.town,
      state: props.state,
      country_code: props.countrycode?.toLowerCase(),
      postcode: props.postcode,
    },
    boundingbox,
  }
}

const fetchPhotonFallback = async (
  query: string,
  signal?: AbortSignal,
): Promise<NominatimPlace[]> => {
  const params = new URLSearchParams({ q: query, limit: '5' })
  const response = await fetch(`https://photon.komoot.io/api/?${params.toString()}`, {
    headers: { Accept: 'application/json' },
    signal,
  })
  if (!response.ok) {
    return []
  }
  const data = (await response.json()) as { features?: PhotonFeature[] }
  return (data.features ?? [])
    .map(photonFeatureToNominatimPlace)
    .filter((place): place is NominatimPlace => Boolean(place))
}

const fetchNominatim = async (
  params: URLSearchParams,
  cacheKey: string,
  signal?: AbortSignal,
  fallbackQuery?: string,
): Promise<NominatimPlace[]> =>
  cachedRequest<NominatimPlace[]>(cacheKey, async () => {
    try {
      const response = await fetch(
        `https://nominatim.openstreetmap.org/search?${params.toString()}`,
        {
          headers: { Accept: 'application/json' },
          signal,
        },
      )

      if (response.ok) {
        const results = (await response.json()) as NominatimPlace[]
        if (results.length > 0) {
          return results
        }
      }
    } catch (error) {
      if (signal?.aborted) {
        throw error
      }
    }

    const q = fallbackQuery ?? params.get('q') ?? params.get('postalcode') ?? ''
    return q ? fetchPhotonFallback(q, signal) : []
  })

const searchUsZip = async (zipInput: string, signal?: AbortSignal): Promise<CityConfig | null> => {
  const zip5 = zipInput.trim().slice(0, 5)
  const params = new URLSearchParams({
    format: 'jsonv2',
    limit: '3',
    countrycodes: 'us',
    addressdetails: '1',
    postalcode: zip5,
  })

  try {
    let places = await fetchNominatim(params, `zip-v2:${zip5}`, signal)

    if (places.length === 0) {
      const fallbackParams = new URLSearchParams({
        format: 'jsonv2',
        limit: '3',
        countrycodes: 'us',
        addressdetails: '1',
        q: `${zip5}, United States`,
      })
      places = await fetchNominatim(fallbackParams, `zip-v2-q:${zip5}`, signal)
    }

    const place = places[0]
    if (place) {
      const locality =
        place.address?.city ||
        place.address?.town ||
        place.address?.village ||
        place.address?.suburb ||
        KNOWN_METRO_ZIPS[zip5]?.city
      const label = locality ? `${locality} (${zip5})` : `ZIP ${zip5}`
      return cityConfigFromNominatimPlace(place, label, 'zip', true)
    }
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
  }

  // Offline / rate-limit fallback for Greater Boston ZIP codes
  const known = KNOWN_METRO_ZIPS[zip5]
  if (known) {
    const center = { lat: known.lat, lng: known.lng }
    const bounds = clampZipBounds(null, center)
    const label = `${known.city} (${zip5})`
    return {
      id: `zip-ma-${zip5}`,
      countryCode: 'us',
      state: known.state,
      city: label,
      bounds,
      center,
      checkpoints: genericCityCheckpoints(known.city, bounds, center),
      isCustomSelection: false,
    }
  }

  return null
}

/**
 * Unified omnibox location search:
 * - Instant zero-network resolution for preset cities & EN/RU aliases
 * - Cross-state US 5-digit ZIP code resolution (e.g. "02139" -> Cambridge (02139), MA)
 * - Cross-state US & global city / neighborhood search via Nominatim
 */
export async function searchLocationQuery(
  query: string,
  signal?: AbortSignal,
): Promise<CityConfig | null> {
  const trimmed = query.trim()
  if (!trimmed) {
    return null
  }

  const normalized = trimmed.toLowerCase().replace(/\s+/g, ' ')

  // 1. Instant preset & alias match
  const aliasId = CITY_ALIASES[normalized]
  if (aliasId) {
    const preset = findCityById(aliasId)
    if (preset) return preset
  }

  const directPreset = CITY_OPTIONS.find(
    (city) =>
      city.city.toLowerCase() === normalized ||
      `${city.city.toLowerCase()}, ${city.state.toLowerCase()}` === normalized,
  )
  if (directPreset) {
    return directPreset
  }

  // 2. US ZIP code (e.g. "02139", "02139-1234", or "ZIP 02139")
  const zipMatch = trimmed.match(/^(?:zip\s*)?(\d{5})(?:-\d{4})?$/i)
  if (zipMatch) {
    return searchUsZip(zipMatch[1], signal)
  }

  // 3. Check if query contains a US state suffix ("Austin, TX" or "Seattle, Washington")
  let searchQ = trimmed
  let countrycodes: string | undefined
  const commaParts = trimmed.split(',').map((part) => part.trim()).filter(Boolean)

  if (commaParts.length === 2) {
    const secondUpper = commaParts[1].toUpperCase()
    const secondLower = commaParts[1].toLowerCase()
    const matchedRegion = regionByCode.get(secondUpper) ?? regionByLowerName.get(secondLower)
    if (matchedRegion) {
      countrycodes = matchedRegion.countryCode
      searchQ =
        matchedRegion.countryCode === 'us'
          ? `${commaParts[0]}, ${matchedRegion.name}, USA`
          : `${commaParts[0]}, ${matchedRegion.countryName}`
    }
  }

  const params = new URLSearchParams({
    format: 'jsonv2',
    limit: '5',
    addressdetails: '1',
    polygon_geojson: '1',
    q: searchQ,
  })
  if (countrycodes) {
    params.set('countrycodes', countrycodes)
  }

  const cacheKey = `geocode-v3:${countrycodes ?? 'any'}:${searchQ.toLowerCase()}`
  const places = await fetchNominatim(params, cacheKey, signal)
  if (signal?.aborted) {
    return null
  }

  const chosen = places.find(isCityOrAreaPlace) ?? places[0]
  if (!chosen) {
    return null
  }

  const fallbackLabel = titleCasePlaceName(commaParts[0] || trimmed)
  return cityConfigFromNominatimPlace(chosen, fallbackLabel, 'custom', false)
}

type NominatimReverseResponse = {
  display_name?: string
  addresstype?: string
  type?: string
  address?: Record<string, string | undefined>
  geojson?: {
    type?: string
    coordinates?: unknown
  }
}

export type ReverseGeocodeResult = {
  city: string
  state: string
  countryCode: CountryCode
  boundaryAreas?: PolygonArea[]
}

const intersectBoundsPair = (a: MapBounds, b: MapBounds): MapBounds | null => {
  const south = Math.max(a.south, b.south)
  const west = Math.max(a.west, b.west)
  const north = Math.min(a.north, b.north)
  const east = Math.min(a.east, b.east)
  return south < north && west < east ? { south, west, north, east } : null
}

const combinedPolygonBounds = (areas: PolygonArea[]): MapBounds | null => {
  let south = Number.POSITIVE_INFINITY
  let west = Number.POSITIVE_INFINITY
  let north = Number.NEGATIVE_INFINITY
  let east = Number.NEGATIVE_INFINITY

  for (const area of areas) {
    const bbox = area.bbox ?? computePointsBbox(area.points)
    if (!bbox) continue
    if (bbox.south < south) south = bbox.south
    if (bbox.north > north) north = bbox.north
    if (bbox.west < west) west = bbox.west
    if (bbox.east > east) east = bbox.east
  }

  return Number.isFinite(south) && Number.isFinite(west)
    ? { south, west, north, east }
    : null
}

/**
 * Validates that candidate OSM municipal/neighborhood boundary polygons match the drawn
 * region's scale (covers >= 25% of drawn bounds and is municipal/neighborhood scale, not
 * an entire state or vast rural county).
 */
const filterMatchingBoundaryAreas = (
  areas: PolygonArea[],
  drawnBounds: MapBounds,
): PolygonArea[] | undefined => {
  if (areas.length === 0) return undefined
  const polyBbox = combinedPolygonBounds(areas)
  if (!polyBbox) return undefined

  const latSpan = polyBbox.north - polyBbox.south
  const lngSpan = polyBbox.east - polyBbox.west
  if (latSpan <= 0 || lngSpan <= 0 || latSpan > 0.45 || lngSpan > 0.55) {
    return undefined
  }

  const inter = intersectBoundsPair(polyBbox, drawnBounds)
  if (!inter) return undefined

  const drawnArea = boundsAreaDegSq(drawnBounds)
  const interArea = boundsAreaDegSq(inter)
  if (drawnArea <= 0 || interArea / drawnArea < 0.25) {
    return undefined
  }

  return areas
}

const fetchMunicipalBoundaryAreas = async (
  city: string,
  state: string,
  countryCode: CountryCode,
  bounds: MapBounds,
  signal?: AbortSignal,
): Promise<PolygonArea[] | undefined> => {
  try {
    const query =
      countryCode === 'us' && state
        ? `${city}, ${state}, USA`
        : countryCode === 'ru'
          ? `${city}, Russia`
          : city
    const params = new URLSearchParams({
      format: 'jsonv2',
      limit: '3',
      addressdetails: '1',
      polygon_geojson: '1',
      q: query,
    })
    if (countryCode !== 'global') {
      params.set('countrycodes', countryCode)
    }

    const response = await fetch(
      `https://nominatim.openstreetmap.org/search?${params.toString()}`,
      {
        headers: { Accept: 'application/json' },
        signal,
      },
    )
    if (!response.ok) return undefined

    const places = (await response.json()) as NominatimPlace[]
    for (const place of places) {
      if (!place.geojson) continue
      const parsed = cityBoundaryAreasFromGeoJson(place.geojson, bounds)
      const valid = filterMatchingBoundaryAreas(parsed, bounds)
      if (valid) return valid
    }
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
  }

  return undefined
}

export async function reverseGeocodeBounds(
  bounds: MapBounds,
  signal?: AbortSignal,
  options: { includeBoundary?: boolean } = {},
): Promise<ReverseGeocodeResult | null> {
  const includeBoundary = options.includeBoundary ?? false
  const center = centerForBounds(bounds)
  const cacheKey = `revgeo-v3:${includeBoundary ? 'b' : 'l'}:${center.lat.toFixed(3)},${center.lng.toFixed(3)}:${(bounds.north - bounds.south).toFixed(2)}`

  return cachedRequest<ReverseGeocodeResult | null>(cacheKey, async () => {
    let resolved: ReverseGeocodeResult | null = null

    // 1. Primary: Nominatim reverse geocode (skip polygon_geojson for custom label-only lookups)
    try {
      const params = new URLSearchParams({
        format: 'jsonv2',
        lat: center.lat.toFixed(5),
        lon: center.lng.toFixed(5),
        zoom: '12',
        addressdetails: '1',
      })
      if (includeBoundary) {
        params.set('polygon_geojson', '1')
      }
      const response = await fetch(
        `https://nominatim.openstreetmap.org/reverse?${params.toString()}`,
        {
          headers: { Accept: 'application/json' },
          signal,
        },
      )

      if (response.ok) {
        const data = (await response.json()) as NominatimReverseResponse
        const addr = data.address
        if (addr) {
          const locality =
            addr.city ||
            addr.town ||
            addr.village ||
            addr.municipality ||
            addr.borough ||
            addr.suburb ||
            addr.county
          if (locality) {
            const { countryCode, state } = resolveRegionFromAddress(addr)
            const directAreas =
              includeBoundary && data.geojson
                ? filterMatchingBoundaryAreas(
                    cityBoundaryAreasFromGeoJson(data.geojson, bounds),
                    bounds,
                  )
                : undefined
            resolved = {
              city: locality,
              state,
              countryCode,
              ...(directAreas ? { boundaryAreas: directAreas } : {}),
            }
          }
        }
      }
    } catch (error) {
      if (signal?.aborted) {
        throw error
      }
    }

    // 2. Fallback: Photon reverse geocode
    if (!resolved) {
      try {
        const params = new URLSearchParams({
          lat: center.lat.toFixed(5),
          lon: center.lng.toFixed(5),
        })
        const response = await fetch(`https://photon.komoot.io/reverse?${params.toString()}`, {
          headers: { Accept: 'application/json' },
          signal,
        })

        if (response.ok) {
          const data = (await response.json()) as { features?: PhotonFeature[] }
          const props = data.features?.[0]?.properties
          if (props) {
            const locality = props.city || props.town || props.name
            if (locality) {
              const { countryCode, state } = resolveRegionFromAddress({
                state: props.state,
                country_code: props.countrycode?.toLowerCase(),
              })
              resolved = { city: locality, state, countryCode }
            }
          }
        }
      } catch (error) {
        if (signal?.aborted) {
          throw error
        }
      }
    }

    if (!resolved) {
      return null
    }

    // 3. Only resolve municipal boundary polygons when explicitly requested
    if (includeBoundary && !resolved.boundaryAreas) {
      const presetMatch = CITY_OPTIONS.find(
        (c) =>
          c.boundaryAreas &&
          c.boundaryAreas.length > 0 &&
          c.city.toLowerCase() === resolved!.city.toLowerCase() &&
          (!resolved!.state || c.state.toLowerCase() === resolved!.state.toLowerCase()),
      )
      const presetAreas = presetMatch?.boundaryAreas
        ? filterMatchingBoundaryAreas(presetMatch.boundaryAreas, bounds)
        : undefined
      const boundaryAreas =
        presetAreas ??
        (await fetchMunicipalBoundaryAreas(
          resolved.city,
          resolved.state,
          resolved.countryCode,
          bounds,
          signal,
        ))
      if (boundaryAreas) {
        resolved = { ...resolved, boundaryAreas }
      }
    }

    return resolved
  })
}

export function clampCustomRegionBounds(bounds: MapBounds): {
  bounds: MapBounds
  wasClamped: boolean
} {
  const latSpan = bounds.north - bounds.south
  const lngSpan = bounds.east - bounds.west
  if (latSpan <= MAX_CUSTOM_CHUNK_LAT_SPAN && lngSpan <= MAX_CUSTOM_CHUNK_LNG_SPAN) {
    return { bounds, wasClamped: false }
  }
  const center = centerForBounds(bounds)
  const halfLat = Math.min(latSpan, MAX_CUSTOM_CHUNK_LAT_SPAN) * 0.5
  const halfLng = Math.min(lngSpan, MAX_CUSTOM_CHUNK_LNG_SPAN) * 0.5
  return {
    bounds: {
      south: center.lat - halfLat,
      north: center.lat + halfLat,
      west: center.lng - halfLng,
      east: center.lng + halfLng,
    },
    wasClamped: true,
  }
}

export function buildCustomRegionCity(baseCity: CityConfig, rawBounds: MapBounds): CityConfig {
  const { bounds } = clampCustomRegionBounds(rawBounds)
  const center = centerForBounds(bounds)
  const overlapsBase = boundsIntersect(baseCity.bounds, bounds)

  if (!overlapsBase) {
    const latSpan = bounds.north - bounds.south
    const lngSpan = bounds.east - bounds.west
    return {
      id: `region-area-${boundsCachePart(bounds)}`,
      countryCode: 'global',
      state: '',
      city: 'Selected area',
      bounds,
      boundaryAreas: undefined,
      center,
      scoreCenter: center,
      checkpoints: [
        { name: 'Center', ...center },
        { name: 'North', lat: center.lat + latSpan * 0.22, lng: center.lng },
        { name: 'South', lat: center.lat - latSpan * 0.22, lng: center.lng },
        { name: 'East', lat: center.lat, lng: center.lng + lngSpan * 0.22 },
        { name: 'West', lat: center.lat, lng: center.lng - lngSpan * 0.22 },
      ],
      isCustomSelection: true,
    }
  }

  const baseLabel = baseCity.city
    .replace(/^Area\s+/i, '')
    .replace(/^Region\s+/i, '')
    .replace(/\s+area$/i, '')
    .trim()
  const cleanBase = baseLabel && baseLabel.toLowerCase() !== 'selected' ? titleCasePlaceName(baseLabel) : ''
  const label = cleanBase ? `${cleanBase} area` : 'Selected area'
  const baseScoreCenter = baseCity.scoreCenter ?? baseCity.center
  const keepBaseCenter = boundsContainPoint(baseCity.bounds, center)

  return {
    id: `region-${(baseCity.state || 'area').toLowerCase()}-${boundsCachePart(bounds)}`,
    countryCode: baseCity.countryCode,
    state: baseCity.state,
    city: label,
    bounds,
    boundaryAreas: undefined,
    center,
    scoreCenter: keepBaseCenter ? baseScoreCenter : center,
    checkpoints: cleanBase
      ? genericCityCheckpoints(cleanBase, bounds, center)
      : [
          { name: 'Center', ...center },
          { name: 'North', lat: center.lat + (bounds.north - bounds.south) * 0.22, lng: center.lng },
          { name: 'South', lat: center.lat - (bounds.north - bounds.south) * 0.22, lng: center.lng },
          { name: 'East', lat: center.lat, lng: center.lng + (bounds.east - bounds.west) * 0.22 },
          { name: 'West', lat: center.lat, lng: center.lng - (bounds.east - bounds.west) * 0.22 },
        ],
    isCustomSelection: true,
  }
}

export const buildRegionCityConfig = buildCustomRegionCity
