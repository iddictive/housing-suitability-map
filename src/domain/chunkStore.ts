import {
  METERS_PER_DEGREE_LAT,
  US_CHUNKS_BASE_URLS,
  US_CHUNK_GRID_LAT_DEG,
  US_CHUNK_GRID_LNG_DEG,
} from './config'
import {
  boundsIntersect,
  decodeBitmaskBase64,
  encodeBitmaskBase64,
  metersPerDegreeLngForBounds,
} from './geo'
import { sliceMainSnapshotToBounds } from './dataSources'
import type {
  BuildingDataSnapshot,
  CrimeIncident,
  LandPenaltyArea,
  LatLng,
  MainDataSnapshot,
  MapBounds,
  NoiseSegment,
  Poi,
  ResidentialSeedGrid,
  TrafficSegment,
} from './types'

/** Contiguous US + AK + HI envelope so non-US searches skip the US chunk manifest immediately. */
const US_ENVELOPE_BOUNDS: MapBounds[] = [
  { south: 24.0, west: -125.5, north: 49.8, east: -66.5 }, // Contiguous US
  { south: 51.0, west: -179.5, north: 72.0, east: -129.0 }, // Alaska
  { south: 18.5, west: -161.0, north: 22.8, east: -154.0 }, // Hawaii
]

export type UsChunkManifestTile = {
  file: string
  bytes: number
  buildings: number
  pois: number
  crime?: number
  states?: string[]
}

export type UsChunkManifest = {
  version: number
  gridLatDeg: number
  gridLngDeg: number
  updatedAt: string
  completedStates: string[]
  totalStates: number
  tiles: Record<string, UsChunkManifestTile>
}

export type UsChunkPayload = {
  v: number
  k: string
  b: MapBounds
  g: string
  pois: Poi[]
  noiseSegments: NoiseSegment[]
  landPenaltyAreas: LandPenaltyArea[]
  trafficSegments: TrafficSegment[]
  crimeIncidents: CrimeIncident[]
  noiseComplaints?: LatLng[]
  residentialSeedGrid: ResidentialSeedGrid | null
  buildingTotalCount: number
}

export type UsChunkLoadResult = {
  main: MainDataSnapshot
  buildings: BuildingDataSnapshot
  generatedAt: string
  loadedTileKeys: string[]
  coverageRatio: number
}

const MANIFEST_TTL_MS = 10 * 60 * 1000
const MAX_TILES_PER_LOAD = 20
const FETCH_TIMEOUT_MS = 12_000

let cachedManifest: { value: UsChunkManifest; fetchedAt: number; baseUrl: string } | null = null
let inflightManifest: Promise<{ value: UsChunkManifest; baseUrl: string } | null> | null = null
const tileMemoryCache = new Map<string, UsChunkPayload>()

export function isWithinUsEnvelope(bounds: MapBounds): boolean {
  return US_ENVELOPE_BOUNDS.some((env) => boundsIntersect(bounds, env))
}

export function tileKeysForBounds(
  bounds: MapBounds,
  gridLatDeg = US_CHUNK_GRID_LAT_DEG,
  gridLngDeg = US_CHUNK_GRID_LNG_DEG,
): Array<{ key: string; bounds: MapBounds }> {
  const minLatIdx = Math.floor(bounds.south / gridLatDeg)
  const maxLatIdx = Math.floor((bounds.north - 1e-9) / gridLatDeg)
  const minLngIdx = Math.floor(bounds.west / gridLngDeg)
  const maxLngIdx = Math.floor((bounds.east - 1e-9) / gridLngDeg)

  const out: Array<{ key: string; bounds: MapBounds }> = []
  for (let latIdx = minLatIdx; latIdx <= maxLatIdx; latIdx += 1) {
    for (let lngIdx = minLngIdx; lngIdx <= maxLngIdx; lngIdx += 1) {
      out.push({
        key: `${latIdx}_${lngIdx}`,
        bounds: {
          south: latIdx * gridLatDeg,
          north: (latIdx + 1) * gridLatDeg,
          west: lngIdx * gridLngDeg,
          east: (lngIdx + 1) * gridLngDeg,
        },
      })
    }
  }
  return out
}

async function fetchWithTimeout(
  url: string,
  signal?: AbortSignal,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs)
  if (signal?.aborted) {
    controller.abort()
  } else {
    signal?.addEventListener('abort', onAbort, { once: true })
  }
  try {
    return await fetch(url, { signal: controller.signal })
  } finally {
    globalThis.clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

async function gunzipJson<T>(response: Response): Promise<T> {
  const url = response.url || ''
  if (!url.endsWith('.gz')) {
    return (await response.json()) as T
  }
  const buffer = await response.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  // Check gzip magic header 0x1f 0x8b; some CDNs auto-decompress transparently
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream unavailable')
    }
    const ds = new DecompressionStream('gzip')
    const stream = new Blob([bytes]).stream().pipeThrough(ds)
    const text = await new Response(stream).text()
    return JSON.parse(text) as T
  }
  const text = new TextDecoder().decode(bytes)
  return JSON.parse(text) as T
}

export async function loadUsChunkManifest(
  signal?: AbortSignal,
): Promise<{ value: UsChunkManifest; baseUrl: string } | null> {
  if (signal?.aborted) return null
  if (cachedManifest && Date.now() - cachedManifest.fetchedAt < MANIFEST_TTL_MS) {
    return { value: cachedManifest.value, baseUrl: cachedManifest.baseUrl }
  }

  if (!inflightManifest) {
    inflightManifest = (async () => {
      for (const baseUrl of US_CHUNKS_BASE_URLS) {
        try {
          const res = await fetchWithTimeout(`${baseUrl}/manifest.json`, undefined, 8_000)
          if (!res.ok) continue
          const data = (await res.json()) as Partial<UsChunkManifest>
          if (data.version !== 1 || !data.tiles || typeof data.tiles !== 'object') {
            continue
          }
          const manifest = data as UsChunkManifest
          cachedManifest = { value: manifest, fetchedAt: Date.now(), baseUrl }
          return { value: manifest, baseUrl }
        } catch {
          // Try next CDN mirror
        }
      }
      return null
    })().finally(() => {
      inflightManifest = null
    })
  }

  const resolved = await inflightManifest
  if (signal?.aborted) return null
  return resolved
}

async function fetchSingleTile(
  key: string,
  file: string,
  preferredBaseUrl: string,
  signal?: AbortSignal,
): Promise<UsChunkPayload | null> {
  const memo = tileMemoryCache.get(key)
  if (memo) return memo

  const urls = [
    preferredBaseUrl,
    ...US_CHUNKS_BASE_URLS.filter((u) => u !== preferredBaseUrl),
  ]

  for (const baseUrl of urls) {
    if (signal?.aborted) return null
    try {
      const res = await fetchWithTimeout(`${baseUrl}/${file}`, signal, FETCH_TIMEOUT_MS)
      if (!res.ok) continue
      const tile = await gunzipJson<UsChunkPayload>(res)
      if (tile && tile.v === 1 && tile.b) {
        // Bound memory cache to 48 recent tiles (~12 MB decompressed peak)
        if (tileMemoryCache.size >= 48) {
          const firstKey = tileMemoryCache.keys().next().value
          if (firstKey) tileMemoryCache.delete(firstKey)
        }
        tileMemoryCache.set(key, tile)
        return tile
      }
    } catch {
      if (signal?.aborted) return null
    }
  }
  return null
}

/**
 * Composites bit-packed 75m ResidentialSeedGrids from multiple spatial tiles into one
 * seamless ResidentialSeedGrid covering `targetBounds` with zero seam artifacts.
 */
export function mergeResidentialSeedGrids(
  grids: Array<ResidentialSeedGrid | null | undefined>,
  targetBounds: MapBounds,
  cellSizeMeters = 75,
): ResidentialSeedGrid | null {
  const valid = grids.filter((g): g is ResidentialSeedGrid => Boolean(g && g.maskBase64))
  if (valid.length === 0) return null

  const mLng = metersPerDegreeLngForBounds(targetBounds)
  const widthMeters = Math.max(cellSizeMeters, (targetBounds.east - targetBounds.west) * mLng)
  const heightMeters = Math.max(
    cellSizeMeters,
    (targetBounds.north - targetBounds.south) * METERS_PER_DEGREE_LAT,
  )
  const cols = Math.max(1, Math.ceil(widthMeters / cellSizeMeters))
  const rows = Math.max(1, Math.ceil(heightMeters / cellSizeMeters))
  const composite = new Uint8Array(cols * rows)
  let anySet = false

  for (let gIdx = 0; gIdx < valid.length; gIdx += 1) {
    const grid = valid[gIdx]
    const srcBits = decodeBitmaskBase64(grid.maskBase64, grid.cols * grid.rows)
    const srcBounds = grid.bounds
    const srcLngSpan = Math.max(1e-9, srcBounds.east - srcBounds.west)
    const srcLatSpan = Math.max(1e-9, srcBounds.north - srcBounds.south)

    // Compute overlapping row/col range in composite grid
    const cStart = Math.max(0, Math.floor(((srcBounds.west - targetBounds.west) * mLng) / cellSizeMeters))
    const cEnd = Math.min(cols - 1, Math.ceil(((srcBounds.east - targetBounds.west) * mLng) / cellSizeMeters))
    const rStart = Math.max(0, Math.floor(((targetBounds.north - srcBounds.north) * METERS_PER_DEGREE_LAT) / cellSizeMeters))
    const rEnd = Math.min(rows - 1, Math.ceil(((targetBounds.north - srcBounds.south) * METERS_PER_DEGREE_LAT) / cellSizeMeters))

    for (let r = rStart; r <= rEnd; r += 1) {
      const lat = targetBounds.north - ((r + 0.5) * cellSizeMeters) / METERS_PER_DEGREE_LAT
      if (lat < srcBounds.south || lat > srcBounds.north) continue
      const sr = Math.min(
        grid.rows - 1,
        Math.max(0, Math.floor(((srcBounds.north - lat) / srcLatSpan) * grid.rows)),
      )
      const srcRowOff = sr * grid.cols
      const dstRowOff = r * cols

      for (let c = cStart; c <= cEnd; c += 1) {
        if (composite[dstRowOff + c]) continue
        const lng = targetBounds.west + ((c + 0.5) * cellSizeMeters) / mLng
        if (lng < srcBounds.west || lng > srcBounds.east) continue
        const sc = Math.min(
          grid.cols - 1,
          Math.max(0, Math.floor(((lng - srcBounds.west) / srcLngSpan) * grid.cols)),
        )
        if (srcBits[srcRowOff + sc]) {
          composite[dstRowOff + c] = 1
          anySet = true
        }
      }
    }
  }

  if (!anySet) return null

  return {
    cellSizeMeters,
    cols,
    rows,
    bounds: targetBounds,
    maskBase64: encodeBitmaskBase64(composite),
  }
}

/**
 * Clipped multi-tile geometries (water polygons, land-use areas, roads, rail, traffic) share the
 * same OSM relation/way `id` across adjacent tiles even though each tile holds a distinct spatial
 * slice clipped to that tile's bounds. Always preserve every tile's slice with a tile-scoped ID
 * so rivers, bays, and highways crossing a 0.25° tile border are never dropped.
 */
function mergeTileClippedGeometries<T extends { id: string }>(
  tiles: UsChunkPayload[],
  pick: (tile: UsChunkPayload) => T[] | undefined,
): T[] {
  const out: T[] = []
  for (let i = 0; i < tiles.length; i += 1) {
    const tile = tiles[i]
    const list = pick(tile)
    if (!list || list.length === 0) continue
    const prefix = `${tile.k}:`
    for (let j = 0; j < list.length; j += 1) {
      const item = list[j]
      out.push({ ...item, id: `${prefix}${item.id}` })
    }
  }
  return out
}

function dedupeById<T extends { id: string }>(lists: T[][]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (let i = 0; i < lists.length; i += 1) {
    const list = lists[i]
    for (let j = 0; j < list.length; j += 1) {
      const item = list[j]
      if (seen.has(item.id)) continue
      seen.add(item.id)
      out.push(item)
    }
  }
  return out
}

function overlapArea(a: MapBounds, b: MapBounds): number {
  const south = Math.max(a.south, b.south)
  const north = Math.min(a.north, b.north)
  const west = Math.max(a.west, b.west)
  const east = Math.min(a.east, b.east)
  return south < north && west < east ? (north - south) * (east - west) : 0
}

/**
 * Loads and merges all precomputed US chunks intersecting `bounds` from the `us-data` branch
 * of `iddictive/housing-suitability-map`. Returns `null` when chunks do not exist yet for
 * this region so callers transparently fall back to local Boston seed or live APIs.
 */
export async function loadUsChunksForBounds(
  bounds: MapBounds,
  signal?: AbortSignal,
): Promise<UsChunkLoadResult | null> {
  if (signal?.aborted || !isWithinUsEnvelope(bounds)) {
    return null
  }

  const manifestResult = await loadUsChunkManifest(signal)
  if (!manifestResult || signal?.aborted) {
    return null
  }

  const { value: manifest, baseUrl } = manifestResult
  const candidates = tileKeysForBounds(
    bounds,
    manifest.gridLatDeg || US_CHUNK_GRID_LAT_DEG,
    manifest.gridLngDeg || US_CHUNK_GRID_LNG_DEG,
  )

  if (candidates.length === 0 || candidates.length > MAX_TILES_PER_LOAD) {
    return null
  }

  const available = candidates
    .map((c) => ({ ...c, meta: manifest.tiles[c.key] }))
    .filter((c): c is { key: string; bounds: MapBounds; meta: UsChunkManifestTile } => Boolean(c.meta))

  if (available.length === 0) {
    return null
  }

  const totalTargetArea = Math.max(
    1e-9,
    (bounds.north - bounds.south) * (bounds.east - bounds.west),
  )
  let coveredArea = 0
  for (const item of available) {
    coveredArea += overlapArea(bounds, item.bounds)
  }
  const coverageRatio = Math.min(1, coveredArea / totalTargetArea)

  // Require meaningful coverage (>= 50% of drawn box, or all populated tiles when bordering ocean/state edge)
  if (coverageRatio < 0.45) {
    return null
  }

  const fetched = await Promise.all(
    available.map((item) => fetchSingleTile(item.key, item.meta.file, baseUrl, signal)),
  )
  if (signal?.aborted) {
    return null
  }

  const tiles = fetched.filter((t): t is UsChunkPayload => Boolean(t))
  if (tiles.length === 0) {
    return null
  }

  const rawMain: MainDataSnapshot = {
    pois: dedupeById(tiles.map((t) => t.pois ?? [])),
    crimeIncidents: dedupeById(tiles.map((t) => t.crimeIncidents ?? [])),
    registryRiskPoints: [],
    noiseSegments: mergeTileClippedGeometries(tiles, (t) => t.noiseSegments),
    noiseComplaints: tiles.flatMap((t) => t.noiseComplaints ?? []),
    landPenaltyAreas: mergeTileClippedGeometries(tiles, (t) => t.landPenaltyAreas),
    trafficSegments: mergeTileClippedGeometries(tiles, (t) => t.trafficSegments),
    dataMode: 'live',
    crimeDataMode: tiles.some((t) => (t.crimeIncidents?.length ?? 0) > 0) ? 'live' : 'empty',
    registryDataMode: 'empty',
  }

  const main = sliceMainSnapshotToBounds(rawMain, bounds)
  const mergedGrid = mergeResidentialSeedGrids(
    tiles.map((t) => t.residentialSeedGrid),
    bounds,
    75,
  )
  const totalBuildings = tiles.reduce((sum, t) => sum + (t.buildingTotalCount || 0), 0)

  const buildings: BuildingDataSnapshot = {
    buildingFootprints: [],
    residentialSeedGrid: mergedGrid,
    buildingDataMode: mergedGrid || totalBuildings > 0 ? 'live' : 'empty',
    buildingTotalCount: totalBuildings,
    buildingIsCapped: false,
  }

  const latestGenerated = tiles.reduce(
    (latest, t) => (t.g > latest ? t.g : latest),
    manifest.updatedAt,
  )

  return {
    main,
    buildings,
    generatedAt: latestGenerated,
    loadedTileKeys: tiles.map((t) => t.k),
    coverageRatio,
  }
}
