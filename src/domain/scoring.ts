import {
  AIRPORT_HARD_NOISE_METERS,
  AIRPORT_SOFT_NOISE_METERS,
  CRIME_RADIUS_METERS,
  INITIAL_CRITERIA,
  METERS_PER_DEGREE_LAT,
  REGISTRY_RISK_RADIUS_METERS,
  RESIDENTIAL_BUILDING_EVIDENCE_METERS,
  SCORE_BANDS,
  TRAFFIC_MAX_AADT,
} from './config'
import {
  boundsContainBounds,
  boundsContainPoint,
  boundsIntersect,
  centerForBounds,
  clamp,
  clipPolygonToBounds,
  clipPolylineToBounds,
  computePointsBbox,
  decodeBitmaskBase64,
  expandBoundsMeters,
  latLngToMeters,
  metersPerDegreeLngForBounds,
  pointInPolygon,
  pointToSegmentDistanceSquared,
  renderedCellSizeForBounds,
  sanitizePolygonHoles,
  simplifyPolygonRingMeters,
  simplifyPolylineMeters,
  smoothstep,
  toBboxIndexedLine,
  toBboxIndexedPolygon,
  type ProjectedPoint,
} from './geo'
import { crimeSeverityWeight, parkStrengthFromArea } from './dataSources'
import { REGISTRY_KDE_SIGMA_METERS } from './registryRisk'
import type {
  BboxIndexedLine,
  BboxIndexedPolygon,
  BuildFieldPayload,
  BuildingFootprint,
  CheckpointScore,
  CityCheckpoint,
  CityConfig,
  Criterion,
  CriterionId,
  FactorBreakdown,
  LandPenaltyArea,
  LatLng,
  MapBounds,
  MixedSuitabilityField,
  NoiseSourceKind,
  Poi,
  PoiCategory,
  PointAnalysis,
  PointDataItem,
  PointSnapInfo,
  PointSnapReason,
  ProjectedPoi,
  ResidentialSeedGrid,
  ScoreBandId,
  ScoreScaleMode,
  ScoringClientResult,
  SpatialFactorField,
  VerdictTone,
} from './types'

export const CRIME_KDE_SIGMA_METERS = 160
const CRIME_LOCAL_RADIUS_METERS = 380
const CRIME_NBHD_SIGMA_METERS = 380
const CRIME_NBHD_RADIUS_METERS = 860

const CRIME_COVERAGE_RADIUS_METERS = 650
const INDUSTRIAL_HAZARD_RADIUS_METERS = 540
const INDUSTRIAL_HAZARD_MIN_AREA_SQM = 20_000
const NOISE_COMPLAINT_SIGMA_METERS = 110
const NOISE_COMPLAINT_RADIUS_METERS = 240
const NIGHTLIFE_SIGMA_METERS = 110
const NIGHTLIFE_RADIUS_METERS = 260
const LOCAL_HUB_SIGMA_METERS = 450
const LOCAL_HUB_RADIUS_METERS = 1000
const FOOD_QUALITY_SIGMA_METERS = 520
const FOOD_QUALITY_RADIUS_METERS = 1400
const CONVENIENCE_SIGMA_METERS = 340
const CONVENIENCE_RADIUS_METERS = 900
const WALKABILITY_SIGMA_METERS = 400
const WALKABILITY_RADIUS_METERS = 1000
const WATERFRONT_BONUS_MAX = 0.24
const WATERFRONT_BONUS_NEAR_METERS = 70
const WATERFRONT_BONUS_FAR_METERS = 380

type ProjectedBbox = {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

type ProjectedPolygonArea = {
  points: ProjectedPoint[]
  holes: ProjectedPoint[][]
  bbox: ProjectedBbox
}

type IndexedLandArea = ProjectedPolygonArea & {
  kind: LandPenaltyArea['kind']
  maxScore: number
  isLinear: boolean
  bufferMeters: number
}

type IndexedExclusionArea = ProjectedPolygonArea

type IndexedExclusionLine = {
  points: ProjectedPoint[]
  bufferMeters: number
  kind: 'road' | 'water'
  bbox: ProjectedBbox
}

type IndexedParkPolygon = {
  poi: Poi
  points: ProjectedPoint[]
  bbox: ProjectedBbox
}

type IndexedNoiseSubSegment = {
  ax: number
  ay: number
  bx: number
  by: number
  kind: NoiseSourceKind
  hard: number
  soft: number
  floorScore: number
}

type IndexedTrafficSubSegment = {
  ax: number
  ay: number
  bx: number
  by: number
  aadt: number
  hard: number
  soft: number
  floorScore: number
}

type IndexedPoiItem = ProjectedPoi & {
  poi: Poi
}

const projectedPolygonAreaSqm = (points: ProjectedPoint[]): number => {
  const n = points.length
  if (n < 3) return 0
  let area = 0
  for (let i = 0; i < n; i += 1) {
    const a = points[i]
    const b = points[(i + 1) % n]
    area += a.x * b.y - b.x * a.y
  }
  return Math.abs(area) * 0.5
}

const sampleFieldBilinear = (
  grid: Float32Array,
  cols: number,
  rows: number,
  cellSizeMeters: number,
  x: number,
  y: number,
): number => {
  const fx = clamp(x / cellSizeMeters - 0.5, 0, cols - 1)
  const fy = clamp(y / cellSizeMeters - 0.5, 0, rows - 1)
  const c0 = Math.floor(fx)
  const r0 = Math.floor(fy)
  const c1 = Math.min(cols - 1, c0 + 1)
  const r1 = Math.min(rows - 1, r0 + 1)
  const tx = fx - c0
  const ty = fy - r0
  const v00 = grid[r0 * cols + c0]
  const v10 = grid[r0 * cols + c1]
  const v01 = grid[r1 * cols + c0]
  const v11 = grid[r1 * cols + c1]
  const top = v00 + (v10 - v00) * tx
  const bot = v01 + (v11 - v01) * tx
  return top + (bot - top) * ty
}

const projectedBbox = (points: ProjectedPoint[], pad = 0): ProjectedBbox => {
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (let i = 0; i < points.length; i += 1) {
    const p = points[i]
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }

  return {
    minX: minX - pad,
    maxX: maxX + pad,
    minY: minY - pad,
    maxY: maxY + pad,
  }
}

class SpatialPointGrid<T extends { x: number; y: number }> {
  private readonly cellSize: number
  private readonly cols: number
  private readonly rows: number
  private readonly buckets: Array<T[] | undefined>
  readonly items: T[]

  constructor(items: T[], widthMeters: number, heightMeters: number, cellSize = 500) {
    this.items = items
    this.cellSize = cellSize
    this.cols = Math.max(1, Math.ceil(widthMeters / cellSize))
    this.rows = Math.max(1, Math.ceil(heightMeters / cellSize))
    this.buckets = new Array<T[] | undefined>(this.cols * this.rows)

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      const col = clamp(Math.floor(item.x / cellSize), 0, this.cols - 1)
      const row = clamp(Math.floor(item.y / cellSize), 0, this.rows - 1)
      const idx = row * this.cols + col
      let bucket = this.buckets[idx]
      if (!bucket) {
        bucket = []
        this.buckets[idx] = bucket
      }
      bucket.push(item)
    }
  }

  forEachWithin(x: number, y: number, radiusMeters: number, callback: (item: T) => void): void {
    if (this.items.length === 0) return
    const minCol = Math.max(0, Math.floor((x - radiusMeters) / this.cellSize))
    const maxCol = Math.min(this.cols - 1, Math.floor((x + radiusMeters) / this.cellSize))
    const minRow = Math.max(0, Math.floor((y - radiusMeters) / this.cellSize))
    const maxRow = Math.min(this.rows - 1, Math.floor((y + radiusMeters) / this.cellSize))

    for (let row = minRow; row <= maxRow; row += 1) {
      const rowOffset = row * this.cols
      for (let col = minCol; col <= maxCol; col += 1) {
        const bucket = this.buckets[rowOffset + col]
        if (!bucket) continue
        for (let i = 0; i < bucket.length; i += 1) {
          callback(bucket[i])
        }
      }
    }
  }

  nearestDistanceWithin(x: number, y: number, maxRadiusMeters: number): number {
    if (this.items.length === 0) return Number.POSITIVE_INFINITY
    const maxDistSq = maxRadiusMeters * maxRadiusMeters
    let bestSq = maxDistSq
    const minCol = Math.max(0, Math.floor((x - maxRadiusMeters) / this.cellSize))
    const maxCol = Math.min(this.cols - 1, Math.floor((x + maxRadiusMeters) / this.cellSize))
    const minRow = Math.max(0, Math.floor((y - maxRadiusMeters) / this.cellSize))
    const maxRow = Math.min(this.rows - 1, Math.floor((y + maxRadiusMeters) / this.cellSize))

    for (let row = minRow; row <= maxRow; row += 1) {
      const rowOffset = row * this.cols
      for (let col = minCol; col <= maxCol; col += 1) {
        const bucket = this.buckets[rowOffset + col]
        if (!bucket) continue
        for (let i = 0; i < bucket.length; i += 1) {
          const item = bucket[i]
          const dx = x - item.x
          const dy = y - item.y
          const dSq = dx * dx + dy * dy
          if (dSq < bestSq) {
            bestSq = dSq
          }
        }
      }
    }

    return bestSq < maxDistSq ? Math.sqrt(bestSq) : Number.POSITIVE_INFINITY
  }

  findNearest(x: number, y: number): { item: T | null; distance: number } {
    if (this.items.length === 0) {
      return { item: null, distance: Number.POSITIVE_INFINITY }
    }

    let bestItem: T | null = null
    let bestSq = Number.POSITIVE_INFINITY

    // Expanding ring search up to 3 rings first (covers 99% of urban queries in O(1))
    const centerCol = clamp(Math.floor(x / this.cellSize), 0, this.cols - 1)
    const centerRow = clamp(Math.floor(y / this.cellSize), 0, this.rows - 1)
    const maxRing = 3

    for (let ring = 0; ring <= maxRing; ring += 1) {
      const minCol = Math.max(0, centerCol - ring)
      const maxCol = Math.min(this.cols - 1, centerCol + ring)
      const minRow = Math.max(0, centerRow - ring)
      const maxRow = Math.min(this.rows - 1, centerRow + ring)

      for (let row = minRow; row <= maxRow; row += 1) {
        const rowOffset = row * this.cols
        for (let col = minCol; col <= maxCol; col += 1) {
          if (ring > 0 && row > minRow && row < maxRow && col > minCol && col < maxCol) {
            continue
          }
          const bucket = this.buckets[rowOffset + col]
          if (!bucket) continue
          for (let i = 0; i < bucket.length; i += 1) {
            const item = bucket[i]
            const dx = x - item.x
            const dy = y - item.y
            const dSq = dx * dx + dy * dy
            if (dSq < bestSq) {
              bestSq = dSq
              bestItem = item
            }
          }
        }
      }

      if (bestItem !== null) {
        const safeBound = ring * this.cellSize
        if (bestSq <= safeBound * safeBound) {
          return { item: bestItem, distance: Math.sqrt(bestSq) }
        }
      }
    }

    // Fallback full scan if nearest item is > 1.5 km away (runs only for single-point queries)
    for (let i = 0; i < this.items.length; i += 1) {
      const item = this.items[i]
      const dx = x - item.x
      const dy = y - item.y
      const dSq = dx * dx + dy * dy
      if (dSq < bestSq) {
        bestSq = dSq
        bestItem = item
      }
    }

    return { item: bestItem, distance: Math.sqrt(bestSq) }
  }
}

class SpatialBboxGrid<T extends { bbox: ProjectedBbox }> {
  private readonly cellSize: number
  private readonly cols: number
  private readonly rows: number
  private readonly buckets: Array<T[] | undefined>

  constructor(items: T[], widthMeters: number, heightMeters: number, cellSize = 600) {
    this.cellSize = cellSize
    this.cols = Math.max(1, Math.ceil(widthMeters / cellSize))
    this.rows = Math.max(1, Math.ceil(heightMeters / cellSize))
    this.buckets = new Array<T[] | undefined>(this.cols * this.rows)

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      const { minX, maxX, minY, maxY } = item.bbox
      const minCol = Math.max(0, Math.floor(minX / cellSize))
      const maxCol = Math.min(this.cols - 1, Math.floor(maxX / cellSize))
      const minRow = Math.max(0, Math.floor(minY / cellSize))
      const maxRow = Math.min(this.rows - 1, Math.floor(maxY / cellSize))

      if (minCol > maxCol || minRow > maxRow) continue

      for (let row = minRow; row <= maxRow; row += 1) {
        const rowOffset = row * this.cols
        for (let col = minCol; col <= maxCol; col += 1) {
          const idx = rowOffset + col
          let bucket = this.buckets[idx]
          if (!bucket) {
            bucket = []
            this.buckets[idx] = bucket
          }
          bucket.push(item)
        }
      }
    }
  }

  candidatesAt(x: number, y: number): T[] {
    const col = Math.floor(x / this.cellSize)
    const row = Math.floor(y / this.cellSize)
    if (col < 0 || col >= this.cols || row < 0 || row >= this.rows) {
      return []
    }
    return this.buckets[row * this.cols + col] ?? []
  }
}

/**
 * Scanline polygon rasterizer with full hole support (even-odd winding rule).
 * O(edges + filled cells) — 100x-1000x faster than per-cell pointInPolygon loops.
 */
const rasterizePolygonScanline = (
  outer: ProjectedPoint[],
  holes: ProjectedPoint[][],
  cols: number,
  rows: number,
  cellSize: number,
  onSpan: (rowOffset: number, startCol: number, endCol: number) => void,
): void => {
  if (outer.length < 3) return

  const rings: ProjectedPoint[][] = holes.length > 0 ? [outer, ...holes] : [outer]
  let totalEdges = 0
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (let r = 0; r < rings.length; r += 1) {
    const ring = rings[r]
    if (ring.length < 3) continue
    totalEdges += ring.length
    for (let i = 0; i < ring.length; i += 1) {
      const y = ring[i].y
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }

  if (totalEdges === 0 || !Number.isFinite(minY)) return

  const minRow = Math.max(0, Math.floor(minY / cellSize))
  const maxRow = Math.min(rows - 1, Math.floor(maxY / cellSize))
  if (minRow > maxRow) return

  const eX1 = new Float64Array(totalEdges)
  const eY1 = new Float64Array(totalEdges)
  const eX2 = new Float64Array(totalEdges)
  const eY2 = new Float64Array(totalEdges)
  const eSlope = new Float64Array(totalEdges)
  let edgeCount = 0

  for (let r = 0; r < rings.length; r += 1) {
    const ring = rings[r]
    const len = ring.length
    if (len < 3) continue
    for (let i = 0, j = len - 1; i < len; j = i, i += 1) {
      const a = ring[j]
      const b = ring[i]
      if (a.y === b.y) continue
      if (a.y < b.y) {
        eX1[edgeCount] = a.x
        eY1[edgeCount] = a.y
        eX2[edgeCount] = b.x
        eY2[edgeCount] = b.y
        eSlope[edgeCount] = (b.x - a.x) / (b.y - a.y)
      } else {
        eX1[edgeCount] = b.x
        eY1[edgeCount] = b.y
        eX2[edgeCount] = a.x
        eY2[edgeCount] = a.y
        eSlope[edgeCount] = (a.x - b.x) / (a.y - b.y)
      }
      edgeCount += 1
    }
  }

  if (edgeCount === 0) return

  const halfCell = cellSize * 0.5
  const xs: number[] = []

  for (let row = minRow; row <= maxRow; row += 1) {
    const y = row * cellSize + halfCell
    xs.length = 0

    for (let e = 0; e < edgeCount; e += 1) {
      const y1 = eY1[e]
      const y2 = eY2[e]
      if (y1 <= y && y < y2) {
        xs.push(eX1[e] + (y - y1) * eSlope[e])
      }
    }

    const hitCount = xs.length
    if (hitCount < 2) continue

    // Fast insertion sort (typically 2-8 crossings per scanline)
    for (let i = 1; i < hitCount; i += 1) {
      const key = xs[i]
      let j = i - 1
      while (j >= 0 && xs[j] > key) {
        xs[j + 1] = xs[j]
        j -= 1
      }
      xs[j + 1] = key
    }

    const rowOffset = row * cols
    for (let i = 0; i + 1 < hitCount; i += 2) {
      const startCol = Math.max(0, Math.ceil((xs[i] - halfCell) / cellSize))
      const endCol = Math.min(cols - 1, Math.floor((xs[i + 1] - halfCell) / cellSize))
      if (startCol <= endCol) {
        onSpan(rowOffset, startCol, endCol)
      }
    }
  }
}

/**
 * 1D squared Euclidean distance transform (Felzenszwalb & Huttenlocher, 2012).
 */
const edt1d = (
  f: Float32Array,
  d: Float32Array,
  v: Int32Array,
  z: Float32Array,
  n: number,
): void => {
  const INF = 1e18
  let k = 0
  v[0] = 0
  z[0] = -INF
  z[1] = INF

  for (let q = 1; q < n; q += 1) {
    const fq = f[q]
    let s = ((fq + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * (q - v[k]))
    while (s <= z[k]) {
      k -= 1
      s = ((fq + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * (q - v[k]))
    }
    k += 1
    v[k] = q
    z[k] = s
    z[k + 1] = INF
  }

  k = 0
  for (let q = 0; q < n; q += 1) {
    while (z[k + 1] < q) {
      k += 1
    }
    const diff = q - v[k]
    d[q] = diff * diff + f[v[k]]
  }
}

/**
 * 2-pass linear-time exact squared Euclidean distance transform in grid cells.
 * Seed cells (`seedMask[i] !== 0`) have distance 0; all other cells get exact squared cell distance.
 */
const computeSquaredDistanceTransform = (
  seedMask: Uint8Array,
  cols: number,
  rows: number,
): Float32Array => {
  const INF = 1e12
  const cellCount = cols * rows
  const out = new Float32Array(cellCount)
  let anySeed = false

  for (let i = 0; i < cellCount; i += 1) {
    if (seedMask[i]) {
      out[i] = 0
      anySeed = true
    } else {
      out[i] = INF
    }
  }

  if (!anySeed) {
    return out
  }

  const maxDim = Math.max(cols, rows)
  const f = new Float32Array(maxDim)
  const d = new Float32Array(maxDim)
  const v = new Int32Array(maxDim)
  const z = new Float32Array(maxDim + 1)

  // Pass 1: along columns
  for (let col = 0; col < cols; col += 1) {
    for (let row = 0; row < rows; row += 1) {
      f[row] = out[row * cols + col]
    }
    edt1d(f, d, v, z, rows)
    for (let row = 0; row < rows; row += 1) {
      out[row * cols + col] = d[row]
    }
  }

  // Pass 2: along rows
  for (let row = 0; row < rows; row += 1) {
    const rowOffset = row * cols
    for (let col = 0; col < cols; col += 1) {
      f[col] = out[rowOffset + col]
    }
    edt1d(f, d, v, z, cols)
    for (let col = 0; col < cols; col += 1) {
      out[rowOffset + col] = d[col]
    }
  }

  return out
}

/**
 * Separable 1D Gaussian KDE convolution (exact match to isotropic 2D Gaussian with peak 1.0).
 */
const convolveSeparableGaussian = (
  input: Float32Array,
  cols: number,
  rows: number,
  cellSizeMeters: number,
  sigmaMeters: number,
  radiusMeters: number,
): Float32Array => {
  const radiusCells = Math.max(1, Math.ceil(radiusMeters / cellSizeMeters))
  const kernelSize = radiusCells * 2 + 1
  const kernel = new Float32Array(kernelSize)
  const twoSigmaSq = 2 * sigmaMeters * sigmaMeters

  for (let d = -radiusCells; d <= radiusCells; d += 1) {
    const distMeters = d * cellSizeMeters
    kernel[d + radiusCells] = Math.exp(-(distMeters * distMeters) / twoSigmaSq)
  }

  const temp = new Float32Array(cols * rows)
  const output = new Float32Array(cols * rows)

  // Horizontal pass
  for (let row = 0; row < rows; row += 1) {
    const rowOffset = row * cols
    for (let col = 0; col < cols; col += 1) {
      const value = input[rowOffset + col]
      if (value === 0) continue
      const minC = Math.max(0, col - radiusCells)
      const maxC = Math.min(cols - 1, col + radiusCells)
      for (let c = minC; c <= maxC; c += 1) {
        temp[rowOffset + c] += value * kernel[c - col + radiusCells]
      }
    }
  }

  // Vertical pass
  for (let row = 0; row < rows; row += 1) {
    const rowOffset = row * cols
    for (let col = 0; col < cols; col += 1) {
      const value = temp[rowOffset + col]
      if (value === 0) continue
      const minR = Math.max(0, row - radiusCells)
      const maxR = Math.min(rows - 1, row + radiusCells)
      for (let r = minR; r <= maxR; r += 1) {
        output[r * cols + col] += value * kernel[r - row + radiusCells]
      }
    }
  }

  return output
}

/**
 * Separable normalized Gaussian blur for smooth continuous fields (coverageMask & smoothedScores).
 */
const separableGaussianBlur = (
  input: Float32Array,
  cols: number,
  rows: number,
  radiusCells: number,
  sigmaCells: number,
): Float32Array => {
  const kernel = new Float32Array(radiusCells * 2 + 1)
  const twoSigmaSq = 2 * sigmaCells * sigmaCells
  for (let d = -radiusCells; d <= radiusCells; d += 1) {
    kernel[d + radiusCells] = Math.exp(-(d * d) / twoSigmaSq)
  }

  const temp = new Float32Array(cols * rows)
  const output = new Float32Array(cols * rows)

  for (let row = 0; row < rows; row += 1) {
    const rowOffset = row * cols
    for (let col = 0; col < cols; col += 1) {
      let sum = 0
      let wSum = 0
      const minC = Math.max(0, col - radiusCells)
      const maxC = Math.min(cols - 1, col + radiusCells)
      for (let c = minC; c <= maxC; c += 1) {
        const w = kernel[c - col + radiusCells]
        sum += input[rowOffset + c] * w
        wSum += w
      }
      temp[rowOffset + col] = wSum > 0 ? sum / wSum : input[rowOffset + col]
    }
  }

  for (let row = 0; row < rows; row += 1) {
    const rowOffset = row * cols
    for (let col = 0; col < cols; col += 1) {
      let sum = 0
      let wSum = 0
      const minR = Math.max(0, row - radiusCells)
      const maxR = Math.min(rows - 1, row + radiusCells)
      for (let r = minR; r <= maxR; r += 1) {
        const w = kernel[r - row + radiusCells]
        sum += temp[r * cols + col] * w
        wSum += w
      }
      output[rowOffset + col] = wSum > 0 ? sum / wSum : temp[rowOffset + col]
    }
  }

  return output
}

/**
 * Masked separable normalized Gaussian blur so water/excluded 0-value cells never bleed
 * low scores into adjacent habitable residential land.
 */
const maskedSeparableGaussianBlur = (
  values: Float32Array,
  sourceMask: Uint8Array,
  cols: number,
  rows: number,
  radiusCells: number,
  sigmaCells: number,
): Float32Array => {
  const cellCount = cols * rows
  const weighted = new Float32Array(cellCount)
  const weights = new Float32Array(cellCount)

  for (let i = 0; i < cellCount; i += 1) {
    if (sourceMask[i]) {
      weighted[i] = values[i]
      weights[i] = 1
    }
  }

  const kernel = new Float32Array(radiusCells * 2 + 1)
  const twoSigmaSq = 2 * sigmaCells * sigmaCells
  for (let d = -radiusCells; d <= radiusCells; d += 1) {
    kernel[d + radiusCells] = Math.exp(-(d * d) / twoSigmaSq)
  }

  const tempVal = new Float32Array(cellCount)
  const tempW = new Float32Array(cellCount)

  for (let row = 0; row < rows; row += 1) {
    const rowOffset = row * cols
    for (let col = 0; col < cols; col += 1) {
      let vSum = 0
      let wSum = 0
      const minC = Math.max(0, col - radiusCells)
      const maxC = Math.min(cols - 1, col + radiusCells)
      for (let c = minC; c <= maxC; c += 1) {
        const k = kernel[c - col + radiusCells]
        const idx = rowOffset + c
        vSum += weighted[idx] * k
        wSum += weights[idx] * k
      }
      tempVal[rowOffset + col] = vSum
      tempW[rowOffset + col] = wSum
    }
  }

  const out = new Float32Array(cellCount)
  for (let row = 0; row < rows; row += 1) {
    const rowOffset = row * cols
    for (let col = 0; col < cols; col += 1) {
      let vSum = 0
      let wSum = 0
      const minR = Math.max(0, row - radiusCells)
      const maxR = Math.min(rows - 1, row + radiusCells)
      for (let r = minR; r <= maxR; r += 1) {
        const k = kernel[r - row + radiusCells]
        const idx = r * cols + col
        vSum += tempVal[idx] * k
        wSum += tempW[idx] * k
      }
      out[rowOffset + col] = wSum > 1e-6 ? vSum / wSum : values[rowOffset + col]
    }
  }

  return out
}

export const getActiveCriteria = (
  criteria: Criterion[],
  hasCrimeData: boolean,
  hasRegistryData: boolean,
): Criterion[] =>
  criteria.filter((criterion) => {
    if (!criterion.enabled || criterion.weight <= 0) {
      return false
    }
    if (criterion.optionalWhenEmpty) {
      if (criterion.id === 'crime' && !hasCrimeData) return false
      if (criterion.id === 'registry' && !hasRegistryData) return false
    }
    return true
  })

const scoreByDistance = (distanceKm: number, criterion: Criterion): number => {
  if (!Number.isFinite(distanceKm)) {
    return criterion.mode === 'farIsGood' ? 1 : 0.5
  }

  if (criterion.mode === 'centerAccess') {
    if (distanceKm <= 1.5) return 1
    if (distanceKm <= 3) return 1 - ((distanceKm - 1.5) / 1.5) * 0.28
    if (distanceKm <= 6) return 0.72 - ((distanceKm - 3) / 3) * 0.42
    if (distanceKm <= criterion.thresholdKm) {
      return 0.3 - ((distanceKm - 6) / Math.max(1, criterion.thresholdKm - 6)) * 0.2
    }
    return Math.max(0, 0.1 * (1 - (distanceKm - criterion.thresholdKm) / 8))
  }

  const normalized = clamp(distanceKm / criterion.thresholdKm)
  return criterion.mode === 'nearIsGood' ? 1 - normalized : normalized
}

type GroceryTier = 'supermarket' | 'grocery' | 'convenience' | 'walkability'

const classifyGroceryTier = (
  item: Pick<ProjectedPoi, 'subKind' | 'shopKind'>,
): GroceryTier => {
  const sk = item.subKind
  if (sk === 'supermarket') return 'supermarket'
  if (sk === 'grocery') return 'grocery'
  if (sk === 'convenience') return 'convenience'
  if (
    sk === 'cafe' ||
    sk === 'bakery' ||
    sk === 'pharmacy' ||
    sk === 'library' ||
    sk === 'books'
  ) {
    return 'walkability'
  }
  const shop = item.shopKind
  if (shop === 'supermarket') return 'supermarket'
  if (shop === 'convenience') return 'convenience'
  if (shop === 'bakery' || shop === 'books') return 'walkability'
  return 'grocery'
}

const qualityFoodWeight = (item: Pick<ProjectedPoi, 'areaSqm' | 'shopKind' | 'subKind'>): number => {
  const tier = classifyGroceryTier(item)
  if (tier === 'supermarket') {
    if (item.areaSqm >= 2200) return 5.0
    if (item.areaSqm >= 1000) return 4.4
    return 3.8
  }
  if (tier === 'grocery') {
    return item.areaSqm >= 450 ? 2.4 : 2.0
  }
  return 0
}

const walkabilityWeight = (subKind?: string): number => {
  if (subKind === 'library' || subKind === 'books') return 1.15
  if (subKind === 'bakery') return 0.95
  return 0.75
}

const nightlifeVenueWeight = (subKind?: string): number =>
  subKind === 'nightclub' || subKind === 'music_venue' ? 2.6 : 0.65

const nightlifeDensityToScore = (density: number): number => {
  if (density <= 0) return 1
  return clamp(0.44 + 0.56 * Math.exp(-density / 5.5))
}

const transitDistanceToScore = (distanceMeters: number): number => {
  if (!Number.isFinite(distanceMeters)) return 0.5
  return clamp(1 / (1 + Math.pow(distanceMeters / 650, 1.9)))
}

const densityToSafetyScore = (
  localDensity: number,
  activeMeanDensity: number,
  divisor = 2.5,
): number => {
  if (localDensity <= 0 || activeMeanDensity <= 0) {
    return 1
  }
  return clamp(Math.exp(-localDensity / (activeMeanDensity * divisor)))
}

const noiseSegmentParams = (
  kind: NoiseSourceKind,
  roadClass?: string,
): { hard: number; soft: number; floorScore: number } | null => {
  if (kind === 'airport') {
    return {
      hard: AIRPORT_HARD_NOISE_METERS,
      soft: AIRPORT_SOFT_NOISE_METERS,
      floorScore: 0.06,
    }
  }
  if (kind === 'rail') {
    if (roadClass === 'light_rail' || roadClass === 'tram') {
      return { hard: 16, soft: 85, floorScore: 0.68 }
    }
    return { hard: 40, soft: 240, floorScore: 0.3 }
  }
  if (roadClass === 'motorway') {
    return { hard: 60, soft: 560, floorScore: 0.05 }
  }
  if (roadClass === 'trunk') {
    return { hard: 42, soft: 320, floorScore: 0.12 }
  }
  if (roadClass === 'primary' || !roadClass) {
    return { hard: 30, soft: 210, floorScore: 0.24 }
  }
  if (roadClass === 'secondary') {
    return { hard: 22, soft: 125, floorScore: 0.44 }
  }
  // Ignore residential/tertiary roads so quiet urban streets never get false noise penalties
  return null
}

const transportNoiseScoreWithParams = (
  distanceMeters: number,
  hard: number,
  soft: number,
  floorScore: number,
): number => {
  if (!Number.isFinite(distanceMeters) || distanceMeters >= soft) return 1
  if (distanceMeters <= hard) return floorScore
  const recovery = (distanceMeters - hard) / (soft - hard)
  // Concave acoustic-shielding recovery (0.65): harsh 1st-line penalty right on the boulevard,
  // crisp recovery behind the first row of residential buildings 1 block inward.
  return clamp(floorScore + Math.pow(recovery, 0.65) * (1 - floorScore))
}

const trafficNoiseParams = (aadt: number) => {
  if (aadt < 8_000) {
    return { hard: 12, soft: 65, floorScore: 0.8 }
  }
  const t = clamp((aadt - 8_000) / Math.max(1, TRAFFIC_MAX_AADT - 8_000))
  const mega = aadt > TRAFFIC_MAX_AADT ? clamp((aadt - TRAFFIC_MAX_AADT) / 115_000) : 0
  const hard = 20 + t * 34 + mega * 14
  const soft = 110 + t * 370 + mega * 120
  const floorScore = clamp(0.56 - Math.pow(t, 0.72) * 0.48 - mega * 0.04, 0.05, 0.56)
  return { hard, soft, floorScore }
}

const trafficNoiseScoreWithParams = (
  distanceMeters: number,
  hard: number,
  soft: number,
  floorScore: number,
): number => {
  if (distanceMeters <= hard) return floorScore
  if (distanceMeters >= soft) return 1
  const recovery = (distanceMeters - hard) / (soft - hard)
  return clamp(floorScore + Math.pow(recovery, 0.65) * (1 - floorScore))
}

/**
 * Non-compensatory hazard penalty multiplier shared between mixField and analyzePoint:
 * high transit/center access cannot wash out severe violent crime, highway/boulevard roar, or heavy industry.
 */
const computeHazardMultiplier = (
  noiseScore: number,
  crimeScore: number,
  hasCrimeAtCell: boolean,
  industrialMult: number,
): number => {
  const crimeMult =
    hasCrimeAtCell && crimeScore < 0.4
      ? 0.46 + 0.54 * smoothstep(0.05, 0.4, crimeScore)
      : 1
  const noiseMult =
    noiseScore < 0.52
      ? 0.66 + 0.34 * smoothstep(0.05, 0.52, noiseScore)
      : 1
  return Math.max(0.24, crimeMult * noiseMult * industrialMult)
}

/**
 * Unified composite risk score (0..1, higher = higher risk) shared between
 * mixSuitabilityField and analyzePoint so map Risk layer and Point Inspector agree 100%.
 */
const computeCompositeRisk = (
  noiseScore: number,
  crimeScore: number,
  registryScore: number,
  landCap: number,
  industrialMult: number,
  isUnscorable: boolean,
  hasCrimeData: boolean,
  hasRegistryData: boolean,
): number => {
  if (isUnscorable) {
    return 1
  }

  const risks: number[] = [clamp(1 - noiseScore)]
  if (hasCrimeData) {
    risks.push(clamp(1 - crimeScore))
  }
  if (hasRegistryData) {
    risks.push(clamp(1 - registryScore))
  }

  let sum = 0
  let maxRisk = 0
  for (let i = 0; i < risks.length; i += 1) {
    const r = risks[i]
    sum += r
    if (r > maxRisk) maxRisk = r
  }

  const avgRisk = sum / risks.length
  const landPenalty = landCap < 1 ? (1 - landCap) * 0.35 : 0
  const industrialPenalty = industrialMult < 1 ? (1 - industrialMult) * 0.65 : 0
  return clamp(avgRisk * 0.55 + maxRisk * 0.45 + landPenalty + industrialPenalty)
}

const computeOpportunity = (
  suitabilityScore: number,
  transitScore: number,
  groceryScore: number,
  riskScore: number,
  isUnscorable: boolean,
): number => {
  if (isUnscorable) return 0
  return clamp(
    suitabilityScore * 0.68 + transitScore * 0.16 + groceryScore * 0.16 - riskScore * 0.15,
  )
}

const MAX_SNAP_RADIUS_METERS = 1_500
const MIN_SNAP_COVERAGE = 0.32
const MIN_HABITABLE_RELATIVE_SCORE = 0.04
const MIN_HABITABLE_ABSOLUTE_SCORE = 0.02

const CIVIC_SOFT_CAP = 0.78
const COMMERCIAL_SOFT_CAP = 0.76
const PARKING_SOFT_CAP = 0.72

/**
 * Normalizes land penalty caps defensively so even older cached snapshots never
 * turn urban civic campuses / hospitals, commercial avenues, or courtyard parking lots into hard no-go holes.
 */
const effectiveLandMaxScore = (kind: LandPenaltyArea['kind'], rawMaxScore: number): number => {
  if (kind === 'civic') return Math.max(rawMaxScore, CIVIC_SOFT_CAP)
  if (kind === 'commercial') return Math.max(rawMaxScore, COMMERCIAL_SOFT_CAP)
  if (kind === 'parking') return Math.max(rawMaxScore, PARKING_SOFT_CAP)
  return rawMaxScore
}

/** True physical uninhabitable polygon kinds that must stay hard cutouts even near buildings. */
const isStrictPhysicalNoGoKind = (kind: LandPenaltyArea['kind']): boolean =>
  kind === 'airport' || kind === 'rail-yard' || kind === 'cemetery'

const isHardNoGoPolygonKind = (kind: LandPenaltyArea['kind']): boolean =>
  isStrictPhysicalNoGoKind(kind) || kind === 'industrial'

const toScore100 = (value: number): number => Math.round(clamp(value) * 100)

const bandForScore = (score01: number): { id: ScoreBandId; label: string } => {
  const rounded = toScore100(score01)
  const found = SCORE_BANDS.find((band) => rounded >= band.min && rounded <= band.max)
  const band = found ?? SCORE_BANDS[SCORE_BANDS.length - 1]
  return { id: band.id, label: band.label }
}

const formatMetersEn = (meters: number): string => {
  if (!Number.isFinite(meters)) return 'no data'
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`
}

const finiteOrNull = (value: number): number | null =>
  Number.isFinite(value) ? Math.round(value) : null

const clipAndPrepareLandAreas = (
  areas: LandPenaltyArea[],
  bounds: MapBounds,
): LandPenaltyArea[] => {
  const clipBounds = expandBoundsMeters(bounds, 400)
  const out: LandPenaltyArea[] = []

  for (let i = 0; i < areas.length; i += 1) {
    const area = areas[i]
    const bbox = computePointsBbox(area.points)
    if (!bbox || !boundsIntersect(bbox, clipBounds)) continue

    if (area.isLinear) {
      if (boundsContainBounds(clipBounds, bbox) && area.points.length <= 240) {
        out.push(area)
      } else {
        const parts = clipPolylineToBounds(area.points, clipBounds)
        for (let p = 0; p < parts.length; p += 1) {
          const simp = simplifyPolylineMeters(parts[p], 10, bounds)
          if (simp.length >= 2) {
            out.push({ ...area, points: simp, holes: undefined })
          }
        }
      }
      continue
    }

    if (
      boundsContainBounds(clipBounds, bbox) &&
      area.points.length <= 360 &&
      (!area.holes || area.holes.length === 0)
    ) {
      out.push(area)
      continue
    }

    const clippedOuter =
      boundsContainBounds(clipBounds, bbox) && area.points.length <= 360
        ? area.points
        : clipPolygonToBounds(area.points, clipBounds)
    if (clippedOuter.length < 3) continue
    const simpOuter =
      clippedOuter === area.points
        ? clippedOuter
        : simplifyPolygonRingMeters(clippedOuter, 10, bounds)
    if (simpOuter.length < 3) continue

    const rawHoles: LatLng[][] = []
    if (area.holes) {
      for (let h = 0; h < area.holes.length; h += 1) {
        const hole = area.holes[h]
        const hBbox = computePointsBbox(hole)
        if (!hBbox || !boundsIntersect(hBbox, clipBounds)) continue
        const clippedHole = clipPolygonToBounds(hole, clipBounds)
        if (clippedHole.length < 3) continue
        const simpHole = simplifyPolygonRingMeters(clippedHole, 10, bounds)
        if (simpHole.length >= 3) rawHoles.push(simpHole)
      }
    }

    const safeHoles =
      rawHoles.length > 0 ? sanitizePolygonHoles(simpOuter, rawHoles, bounds) : []

    out.push({
      ...area,
      points: simpOuter,
      holes: safeHoles.length > 0 ? safeHoles : undefined,
    })
  }

  return out
}

const sampleResidentialSeedGrid = (
  seedGrid: ResidentialSeedGrid,
  targetBounds: MapBounds,
  cols: number,
  rows: number,
  cellSizeMeters: number,
  mLng: number,
  cityBoundaryMaskByCell: Uint8Array,
  residentialCandidateMaskByCell: Uint8Array,
  overlayInclusionMaskByCell: Uint8Array,
): void => {
  const seedBits = decodeBitmaskBase64(seedGrid.maskBase64, seedGrid.cols * seedGrid.rows)
  const seedMLng = metersPerDegreeLngForBounds(seedGrid.bounds)
  const halfCell = cellSizeMeters * 0.5

  for (let row = 0; row < rows; row += 1) {
    const lat = targetBounds.north - (row * cellSizeMeters + halfCell) / METERS_PER_DEGREE_LAT
    const seedY = (seedGrid.bounds.north - lat) * METERS_PER_DEGREE_LAT
    const seedRow = Math.floor(seedY / seedGrid.cellSizeMeters)
    if (seedRow < 0 || seedRow >= seedGrid.rows) continue

    const rowOffset = row * cols
    const seedRowOffset = seedRow * seedGrid.cols

    for (let col = 0; col < cols; col += 1) {
      const idx = rowOffset + col
      if (!cityBoundaryMaskByCell[idx]) continue

      const lng = targetBounds.west + (col * cellSizeMeters + halfCell) / mLng
      const seedX = (lng - seedGrid.bounds.west) * seedMLng
      const seedCol = Math.floor(seedX / seedGrid.cellSizeMeters)
      if (seedCol < 0 || seedCol >= seedGrid.cols) continue

      if (seedBits[seedRowOffset + seedCol]) {
        residentialCandidateMaskByCell[idx] = 1
        overlayInclusionMaskByCell[idx] = 1
      }
    }
  }
}

const stampBuildingsWithEdt = (
  buildings: BuildingFootprint[],
  bounds: MapBounds,
  cols: number,
  rows: number,
  cellSizeMeters: number,
  mLng: number,
  cityBoundaryMaskByCell: Uint8Array,
  residentialCandidateMaskByCell: Uint8Array,
  overlayInclusionMaskByCell: Uint8Array,
): void => {
  const cellCount = cols * rows
  const seedMask = new Uint8Array(cellCount)
  let stampedAny = false

  for (let i = 0; i < buildings.length; i += 1) {
    const b = buildings[i]
    if (b.use === 'nonResidential') continue
    const x = (b.lng - bounds.west) * mLng
    const y = (bounds.north - b.lat) * METERS_PER_DEGREE_LAT
    const col = Math.floor(x / cellSizeMeters)
    const row = Math.floor(y / cellSizeMeters)
    if (col >= 0 && col < cols && row >= 0 && row < rows) {
      seedMask[row * cols + col] = 1
      stampedAny = true
    }
  }

  if (!stampedAny) return

  const distSqCells = computeSquaredDistanceTransform(seedMask, cols, rows)
  const radiusCells = RESIDENTIAL_BUILDING_EVIDENCE_METERS / cellSizeMeters
  const maxDistSq = radiusCells * radiusCells

  for (let i = 0; i < cellCount; i += 1) {
    if (distSqCells[i] <= maxDistSq && cityBoundaryMaskByCell[i]) {
      residentialCandidateMaskByCell[i] = 1
      overlayInclusionMaskByCell[i] = 1
    }
  }
}

/**
 * Deterministic multi-harmonic curved contour fade (seeded solely from `bounds`,
 * zero Math.random). Guarantees alpha === 0 on 100% of straight box edges and corners
 * while keeping the urban core vivid with a generous 16-18% curved smoothstep dissolve.
 */
const makeOrganicContourFade = (bounds: MapBounds, widthMeters: number, heightMeters: number) => {
  const halfW = Math.max(1, widthMeters * 0.5)
  const halfH = Math.max(1, heightMeters * 0.5)
  const seed1 = ((bounds.south * 137.3 + bounds.west * 89.7) % (Math.PI * 2))
  const seed2 = ((bounds.north * 193.1 + bounds.east * 53.9) % (Math.PI * 2))
  const seed3 = ((bounds.south * 61.7 - bounds.east * 113.3) % (Math.PI * 2))

  return (x: number, y: number): number => {
    const u = (x - halfW) / halfW
    const v = (y - halfH) / halfH
    const au = Math.abs(u)
    const av = Math.abs(v)
    // Smooth rounded superellipse (p = 2.6) eliminates 90-degree rectangular corners
    const rSuper = Math.pow(Math.pow(au, 2.6) + Math.pow(av, 2.6), 1 / 2.6)
    const theta = Math.atan2(v, u)
    // Gentle deterministic topographic curvature (max amplitude 0.062)
    const wobble =
      0.03 * Math.sin(2 * theta + seed1) +
      0.02 * Math.cos(3 * theta + seed2) +
      0.012 * Math.sin(5 * theta + seed3)
    const rOrganic = rSuper + wobble
    // Vanishes strictly by rOrganic >= 0.92 (guaranteeing 0.0 on all 4 box edges since rSuper=1 -> rOrganic>=0.938)
    return 1 - smoothstep(0.68, 0.92, rOrganic)
  }
}

const computeCoverageMask = (
  city: CityConfig,
  bounds: MapBounds,
  cols: number,
  rows: number,
  cellSizeMeters: number,
  widthMeters: number,
  heightMeters: number,
  hasBoundaryAreas: boolean,
  hasLandEvidence: boolean,
  hasResidentialEvidence: boolean,
  hasBuildingFootprintEvidence: boolean,
  waterMaskByCell: Uint8Array,
  roadMaskByCell: Uint8Array,
  noGoMaskByCell: Uint8Array,
  overlayInclusionMaskByCell: Uint8Array,
  overlayExclusionMaskByCell: Uint8Array,
  cityBoundaryMaskByCell: Uint8Array,
  residentialCandidateMaskByCell: Uint8Array,
): Float32Array => {
  const cellCount = cols * rows
  const shouldRequireLandInclusion = hasLandEvidence || hasResidentialEvidence
  const rawEligible = new Float32Array(cellCount)

  for (let i = 0; i < cellCount; i += 1) {
    const included =
      !shouldRequireLandInclusion ||
      (city.isCustomSelection && hasBuildingFootprintEvidence && hasResidentialEvidence
        ? Boolean(residentialCandidateMaskByCell[i])
        : Boolean(overlayInclusionMaskByCell[i]) ||
          (hasResidentialEvidence && Boolean(residentialCandidateMaskByCell[i])))
    if (
      cityBoundaryMaskByCell[i] &&
      included &&
      !waterMaskByCell[i] &&
      !roadMaskByCell[i] &&
      !noGoMaskByCell[i] &&
      !overlayExclusionMaskByCell[i]
    ) {
      rawEligible[i] = 1
    }
  }

  // Gentle spatial feathering of habitable eligibility so 100m cell edges dissolve smoothly,
  // plus soft organic EDT fade around ALL non-water non-residential zones (industrial, parks,
  // airports, rail yards, cemeteries) so their raster perimeter dissolves softly into curved cutouts.
  const smoothedElig = separableGaussianBlur(rawEligible, cols, rows, 2, 1.15)
  const nonWaterExclusionSeed = new Uint8Array(cellCount)
  for (let i = 0; i < cellCount; i += 1) {
    if (noGoMaskByCell[i] || (overlayExclusionMaskByCell[i] && !waterMaskByCell[i])) {
      nonWaterExclusionSeed[i] = 1
    }
  }
  const distSqNoGo = computeSquaredDistanceTransform(nonWaterExclusionSeed, cols, rows)
  const noGoFeatherMeters = Math.max(130, cellSizeMeters * 1.45)
  const ngs1 = (bounds.south * 91.3 + bounds.west * 157.1) % (Math.PI * 2)
  const ngs2 = (bounds.north * 67.9 - bounds.east * 119.7) % (Math.PI * 2)
  const noGoOrganicFade = (idx: number, x: number, y: number): number => {
    const dist = Math.sqrt(distSqNoGo[idx]) * cellSizeMeters
    if (dist >= noGoFeatherMeters + 35) return 1
    const wobble =
      22 * Math.sin(x * 0.0085 + y * 0.006 + ngs1) +
      14 * Math.cos(x * 0.0052 - y * 0.0092 + ngs2)
    return smoothstep(0, noGoFeatherMeters, dist + wobble)
  }
  const coverageMask = new Float32Array(cellCount)
  const halfCell = cellSizeMeters * 0.5
  const minSpan = Math.min(widthMeters, heightMeters)
  const organicFadeAt = makeOrganicContourFade(bounds, widthMeters, heightMeters)

  if (hasBoundaryAreas) {
    // Detect which of the 4 bbox sides truncate actual municipal land (common for mega-cities
    // like NYC, Paris, London, Tokyo whose municipal polygon exceeds the capped fetch bounds).
    let northLandEdge = 0
    let southLandEdge = 0
    let westLandEdge = 0
    let eastLandEdge = 0
    const edgeBand = Math.min(2, Math.floor(Math.min(rows, cols) / 4))

    for (let col = 0; col < cols; col += 1) {
      let hitN = false
      let hitS = false
      for (let d = 0; d < edgeBand; d += 1) {
        const idxN = d * cols + col
        if (cityBoundaryMaskByCell[idxN] && !waterMaskByCell[idxN]) hitN = true
        const idxS = (rows - 1 - d) * cols + col
        if (cityBoundaryMaskByCell[idxS] && !waterMaskByCell[idxS]) hitS = true
      }
      if (hitN) northLandEdge += 1
      if (hitS) southLandEdge += 1
    }

    for (let row = 0; row < rows; row += 1) {
      let hitW = false
      let hitE = false
      for (let d = 0; d < edgeBand; d += 1) {
        const idxW = row * cols + d
        if (cityBoundaryMaskByCell[idxW] && !waterMaskByCell[idxW]) hitW = true
        const idxE = row * cols + (cols - 1 - d)
        if (cityBoundaryMaskByCell[idxE] && !waterMaskByCell[idxE]) hitE = true
      }
      if (hitW) westLandEdge += 1
      if (hitE) eastLandEdge += 1
    }

    const horizThreshold = Math.max(4, Math.floor(cols * 0.06))
    const vertThreshold = Math.max(4, Math.floor(rows * 0.06))
    const truncNorth = northLandEdge >= horizThreshold
    const truncSouth = southLandEdge >= horizThreshold
    const truncWest = westLandEdge >= vertThreshold
    const truncEast = eastLandEdge >= vertThreshold
    const hasTruncatedSide = truncNorth || truncSouth || truncWest || truncEast

    // Feather non-water municipal boundaries smoothly while keeping waterfront coastlines crisp.
    // On truncated mega-city sides, omit hard box-border EDT seeding so our curved organic contour
    // dissolve handles the transition without creating straight vertical/horizontal cut lines.
    const outsideLandMask = new Uint8Array(cellCount)
    for (let row = 0; row < rows; row += 1) {
      const rowOffset = row * cols
      for (let col = 0; col < cols; col += 1) {
        const i = rowOffset + col
        if (!cityBoundaryMaskByCell[i] && !waterMaskByCell[i]) {
          outsideLandMask[i] = 1
        } else if (
          !hasTruncatedSide &&
          (row === 0 || row === rows - 1 || col === 0 || col === cols - 1) &&
          !waterMaskByCell[i]
        ) {
          outsideLandMask[i] = 1
        }
      }
    }

    const distSqOutsideLand = computeSquaredDistanceTransform(outsideLandMask, cols, rows)
    const boundaryFeatherMeters = clamp(minSpan * (city.isCustomSelection ? 0.065 : 0.04), 220, 560)
    const bboxFeatherMeters = clamp(minSpan * 0.045, 240, 560)

    // Deterministic harmonic seeds for organic curved fade on truncated mega-city sides
    const s1 = (bounds.south * 137.3 + bounds.west * 89.7) % (Math.PI * 2)
    const s2 = (bounds.north * 193.1 + bounds.east * 53.9) % (Math.PI * 2)
    const s3 = (bounds.south * 61.7 - bounds.east * 113.3) % (Math.PI * 2)

    const sideOrganicProgress = (dNorm: number, tAlong: number, phaseOffset: number): number => {
      const wave =
        0.030 * Math.sin(tAlong * Math.PI * 2.2 + s1 + phaseOffset) +
        0.018 * Math.cos(tAlong * Math.PI * 3.8 + s2 - phaseOffset * 0.7) +
        0.010 * Math.sin(tAlong * Math.PI * 6.4 + s3 + phaseOffset * 1.3)
      // Guarantees zeroEdge >= 0.008 so 100% of truncated border cells vanish strictly before the box edge
      // while keeping inner neighborhoods (UES/UWS/Astoria/Park Slope) rich and vivid.
      const zeroEdge = 0.034 + wave * 0.44
      const fullEdge = zeroEdge + 0.105
      if (dNorm >= fullEdge) return 0
      if (dNorm <= zeroEdge) return 1.25
      return (fullEdge - dNorm) / (fullEdge - zeroEdge)
    }

    const invWidth = 1 / Math.max(1, widthMeters)
    const invHeight = 1 / Math.max(1, heightMeters)

    for (let row = 0; row < rows; row += 1) {
      const y = row * cellSizeMeters + halfCell
      const distY = Math.min(y, heightMeters - y)
      const ny = y * invHeight
      const rowOffset = row * cols

      for (let col = 0; col < cols; col += 1) {
        const i = rowOffset + col
        if (
          !cityBoundaryMaskByCell[i] ||
          waterMaskByCell[i] ||
          roadMaskByCell[i] ||
          noGoMaskByCell[i] ||
          overlayExclusionMaskByCell[i]
        ) {
          coverageMask[i] = 0
          continue
        }

        const x = col * cellSizeMeters + halfCell
        const distOutsideLand = Math.sqrt(distSqOutsideLand[i]) * cellSizeMeters
        const boundaryFade = smoothstep(0, boundaryFeatherMeters, distOutsideLand)

        let outerFade: number
        if (city.isCustomSelection) {
          outerFade = organicFadeAt(x, y)
        } else if (hasTruncatedSide) {
          const nx = x * invWidth
          // Combine truncated sides via L^2.2 norm so adjacent truncated edges (e.g. NYC SE Brooklyn)
          // curve into a smooth organic rounded contour with zero 90-degree corners or straight lines.
          let rPowSum = 0
          if (truncNorth) {
            const r = sideOrganicProgress(ny, nx, 0.4)
            if (r > 0) rPowSum += Math.pow(r, 2.2)
          }
          if (truncSouth) {
            const r = sideOrganicProgress(1 - ny, nx, 1.9)
            if (r > 0) rPowSum += Math.pow(r, 2.2)
          }
          if (truncWest) {
            const r = sideOrganicProgress(nx, ny, 3.1)
            if (r > 0) rPowSum += Math.pow(r, 2.2)
          }
          if (truncEast) {
            const r = sideOrganicProgress(1 - nx, ny, 4.7)
            if (r > 0) rPowSum += Math.pow(r, 2.2)
          }
          const rCombined = rPowSum > 0 ? Math.pow(rPowSum, 1 / 2.2) : 0
          outerFade = 1 - smoothstep(0, 1, rCombined)

          // Safety micro-fade on any untruncated edge only if a stray land tip touches the border
          const nonTruncEdgeDist = Math.min(
            truncWest ? Number.POSITIVE_INFINITY : x,
            truncEast ? Number.POSITIVE_INFINITY : widthMeters - x,
            truncNorth ? Number.POSITIVE_INFINITY : y,
            truncSouth ? Number.POSITIVE_INFINITY : heightMeters - y,
          )
          if (Number.isFinite(nonTruncEdgeDist) && nonTruncEdgeDist < 160) {
            outerFade = Math.min(outerFade, smoothstep(0, 160, nonTruncEdgeDist))
          }
        } else {
          outerFade = smoothstep(0, bboxFeatherMeters, Math.min(Math.min(x, widthMeters - x), distY))
        }

        const edgeFade = Math.min(boundaryFade, outerFade) * noGoOrganicFade(i, x, y)
        const baseAlpha =
          rawEligible[i] > 0
            ? clamp(smoothedElig[i] * 1.18, 0.25, 1)
            : clamp(smoothedElig[i] * 0.6, 0, 0.5)
        coverageMask[i] = clamp(baseAlpha * edgeFade, 0, 1)
      }
    }

    return coverageMask
  }

  // Custom drawn areas without municipal boundaries & preset cities without polygons:
  // Curved organic superellipse + multi-harmonic contour dissolve (zero straight box edges)
  for (let row = 0; row < rows; row += 1) {
    const y = row * cellSizeMeters + halfCell
    const rowOffset = row * cols

    for (let col = 0; col < cols; col += 1) {
      const i = rowOffset + col
      if (
        waterMaskByCell[i] ||
        roadMaskByCell[i] ||
        noGoMaskByCell[i] ||
        overlayExclusionMaskByCell[i]
      ) {
        coverageMask[i] = 0
        continue
      }

      const x = col * cellSizeMeters + halfCell
      const edgeFade = organicFadeAt(x, y) * noGoOrganicFade(i, x, y)
      const baseAlpha =
        rawEligible[i] > 0
          ? clamp(smoothedElig[i] * 1.18, 0.25, 1)
          : clamp(smoothedElig[i] * 0.55, 0, 0.48)
      coverageMask[i] = clamp(baseAlpha * edgeFade, 0, 1)
    }
  }

  return coverageMask
}

/**
 * Derives a local downtown anchor from the weighted density peak of loaded amenities
 * inside `bounds` (used for custom drawn regions or cities without an in-bounds preset center).
 */
const deriveAmenityDensityCenter = (
  poisByCategory: Record<PoiCategory, Poi[]>,
  bounds: MapBounds,
  metersPerDegreeLng: number,
  fallbackCenter: LatLng,
): LatLng => {
  type WeightedPoi = { x: number; y: number; weight: number; lat: number; lng: number }
  const weighted: WeightedPoi[] = []
  const weights: Record<PoiCategory, number> = {
    transit: 2.4,
    groceries: 2.2,
    noise: 1.4,
    parks: 0.6,
  }

  const categories: PoiCategory[] = ['groceries', 'transit', 'noise', 'parks']
  for (let c = 0; c < categories.length; c += 1) {
    const cat = categories[c]
    const list = poisByCategory[cat]
    const w = weights[cat]
    for (let i = 0; i < list.length; i += 1) {
      const poi = list[i]
      if (!boundsContainPoint(bounds, poi)) continue
      weighted.push({
        x: (poi.lng - bounds.west) * metersPerDegreeLng,
        y: (bounds.north - poi.lat) * METERS_PER_DEGREE_LAT,
        weight: w,
        lat: poi.lat,
        lng: poi.lng,
      })
    }
  }

  if (weighted.length < 3) {
    return fallbackCenter
  }

  // Cap candidate count cleanly for huge metros if ever called there
  const step = Math.max(1, Math.floor(weighted.length / 260))
  const radius = 550
  const twoSigmaSq = 2 * 320 * 320
  let bestScore = -1
  let bestIdx = 0

  for (let i = 0; i < weighted.length; i += step) {
    const a = weighted[i]
    let density = 0
    for (let j = 0; j < weighted.length; j += 1) {
      const b = weighted[j]
      const dx = a.x - b.x
      const dy = a.y - b.y
      const dSq = dx * dx + dy * dy
      if (dSq <= radius * radius) {
        density += b.weight * Math.exp(-dSq / twoSigmaSq)
      }
    }
    if (density > bestScore) {
      bestScore = density
      bestIdx = i
    }
  }

  const peak = weighted[bestIdx]
  // Local weighted centroid around the density peak for smooth stability
  let sumW = 0
  let sumLat = 0
  let sumLng = 0
  for (let j = 0; j < weighted.length; j += 1) {
    const b = weighted[j]
    const dx = peak.x - b.x
    const dy = peak.y - b.y
    const dSq = dx * dx + dy * dy
    if (dSq <= radius * radius) {
      const w = b.weight * Math.exp(-dSq / twoSigmaSq)
      sumW += w
      sumLat += b.lat * w
      sumLng += b.lng * w
    }
  }

  return sumW > 0 ? { lat: sumLat / sumW, lng: sumLng / sumW } : fallbackCenter
}

/**
 * Stateful scoring engine (instantiated inside Web Worker and main-thread fallback).
 * Separates spatial factor field construction (~60-120ms) from weight mixing (~2-5ms)
 * and sub-millisecond single-point analysis sharing one exact mathematical source of truth.
 */
export class ScoringEngine {
  private city: CityConfig | null = null
  private spatialField: SpatialFactorField | null = null
  private bounds: MapBounds | null = null
  private scoringCenterMeters: ProjectedPoint = { x: 0, y: 0 }

  private poisByCategory: Record<PoiCategory, Poi[]> = {
    parks: [],
    groceries: [],
    noise: [],
    transit: [],
  }
  private poiGrids: Record<PoiCategory, SpatialPointGrid<IndexedPoiItem>> | null = null
  private foodStoreGrid: SpatialPointGrid<IndexedPoiItem> | null = null
  private parkPolygonsGrid: SpatialBboxGrid<IndexedParkPolygon> | null = null
  private noiseSegmentGrid: SpatialBboxGrid<IndexedNoiseSubSegment & { bbox: ProjectedBbox }> | null = null
  private trafficSegmentGrid: SpatialBboxGrid<IndexedTrafficSubSegment & { bbox: ProjectedBbox }> | null = null
  private landAreaGrid: SpatialBboxGrid<IndexedLandArea> | null = null
  private exclusionAreaGrid: SpatialBboxGrid<IndexedExclusionArea> | null = null
  private exclusionLineGrid: SpatialBboxGrid<IndexedExclusionLine> | null = null
  private boundaryAreasProjected: ProjectedPolygonArea[] = []

  private crimeCoveredMaskByCell: Uint8Array | null = null
  private industrialMultiplierByCell: Float32Array | null = null
  private localHubScoreByCell: Float32Array | null = null
  private hasLocalHubEvidence = false
  private noiseComplaintCount = 0

  private noiseSegmentCount = 0
  private trafficSegmentCount = 0
  private hasHabitableLandInclusion = false

  private lastMinScore = 0
  private lastMaxScore = 1
  private lastScaleMode: ScoreScaleMode = 'relative'
  private lastHasMeaningfulEvidence = false
  private lastCriteria: Criterion[] = INITIAL_CRITERIA
  private lastScores: Float32Array | null = null
  private lastRiskScores: Float32Array | null = null
  private lastOpportunityScores: Float32Array | null = null

  hasField(): boolean {
    return this.spatialField !== null && this.city !== null
  }

  buildField(payload: BuildFieldPayload): ScoringClientResult {
    const startMs = performance.now()
    const {
      city,
      criteria,
      poisByCategory,
      crimeIncidents,
      registryRiskPoints,
      noiseSegments,
      trafficSegments,
      buildingFootprints,
      residentialSeedGrid,
    } = payload
    const noiseComplaints = payload.noiseComplaints ?? []

    const bounds = city.dataBounds ?? city.bounds
    const cellSizeMeters = renderedCellSizeForBounds(bounds, payload.cellSizeMeters)
    const metersPerDegreeLng = metersPerDegreeLngForBounds(bounds)
    const widthMeters = Math.max(cellSizeMeters, (bounds.east - bounds.west) * metersPerDegreeLng)
    const heightMeters = Math.max(
      cellSizeMeters,
      (bounds.north - bounds.south) * METERS_PER_DEGREE_LAT,
    )
    const cols = Math.max(1, Math.ceil(widthMeters / cellSizeMeters))
    const rows = Math.max(1, Math.ceil(heightMeters / cellSizeMeters))
    const cellCount = cols * rows
    const halfCell = cellSizeMeters * 0.5

    const project = (point: LatLng): ProjectedPoint => ({
      x: (point.lng - bounds.west) * metersPerDegreeLng,
      y: (bounds.north - point.lat) * METERS_PER_DEGREE_LAT,
    })

    const landPenaltyAreas = clipAndPrepareLandAreas(payload.landPenaltyAreas, bounds)
    const presetCenter = city.scoreCenter ?? city.center
    const shouldDeriveLocalCenter =
      Boolean(city.isCustomSelection) || !boundsContainPoint(bounds, presetCenter)
    const scoringCenter = shouldDeriveLocalCenter
      ? deriveAmenityDensityCenter(
          poisByCategory,
          bounds,
          metersPerDegreeLng,
          centerForBounds(bounds),
        )
      : presetCenter
    this.scoringCenterMeters = project(scoringCenter)
    this.city = city
    this.bounds = bounds
    this.poisByCategory = poisByCategory
    this.noiseSegmentCount = noiseSegments.length
    this.trafficSegmentCount = trafficSegments.length
    this.noiseComplaintCount = noiseComplaints.length

    // Masks & buffers
    const transportNoiseByCell = new Float32Array(cellCount)
    transportNoiseByCell.fill(1)
    const landScoreCapByCell = new Float32Array(cellCount)
    landScoreCapByCell.fill(1)
    const waterMaskByCell = new Uint8Array(cellCount)
    const roadMaskByCell = new Uint8Array(cellCount)
    const noGoMaskByCell = new Uint8Array(cellCount)
    const strictPhysicalNoGoMaskByCell = new Uint8Array(cellCount)
    const industrialHazardMaskByCell = new Uint8Array(cellCount)
    const overlayInclusionMaskByCell = new Uint8Array(cellCount)
    const overlayExclusionMaskByCell = new Uint8Array(cellCount)
    const cityBoundaryMaskByCell = new Uint8Array(cellCount)
    const landProxySeedMaskByCell = new Uint8Array(cellCount)
    const residentialCandidateMaskByCell = new Uint8Array(cellCount)

    const factorScores: Record<CriterionId, Float32Array> = {
      parks: new Float32Array(cellCount),
      groceries: new Float32Array(cellCount),
      noise: new Float32Array(cellCount),
      transit: new Float32Array(cellCount),
      center: new Float32Array(cellCount),
      crime: new Float32Array(cellCount),
      registry: new Float32Array(cellCount),
    }

    // 1. Municipal / neighborhood boundary areas (applied to both presets and reverse-geocoded custom areas)
    const activeBoundaryAreas = city.boundaryAreas ?? []
    this.boundaryAreasProjected = activeBoundaryAreas
      .filter((area) => area.points.length >= 3)
      .map((area) => {
        const pts = area.points.map(project)
        const holes = area.holes?.map((h) => h.map(project)) ?? []
        return { points: pts, holes, bbox: projectedBbox(pts) }
      })

    if (this.boundaryAreasProjected.length > 0) {
      cityBoundaryMaskByCell.fill(0)
      let boundaryCellCount = 0
      for (let i = 0; i < this.boundaryAreasProjected.length; i += 1) {
        const area = this.boundaryAreasProjected[i]
        rasterizePolygonScanline(area.points, area.holes, cols, rows, cellSizeMeters, (rowOffset, s, e) => {
          for (let c = s; c <= e; c += 1) {
            if (!cityBoundaryMaskByCell[rowOffset + c]) {
              cityBoundaryMaskByCell[rowOffset + c] = 1
              boundaryCellCount += 1
            }
          }
        })
      }

      // Guard: if an attached custom boundary covers < 12% of drawn bounds, fall back to organic contour
      if (city.isCustomSelection && boundaryCellCount < Math.floor(cellCount * 0.12)) {
        this.boundaryAreasProjected = []
        cityBoundaryMaskByCell.fill(1)
      } else {
        for (let i = 0; i < cellCount; i += 1) {
          if (!cityBoundaryMaskByCell[i]) {
            overlayExclusionMaskByCell[i] = 1
            landScoreCapByCell[i] = 0
          }
        }
      }
    } else {
      cityBoundaryMaskByCell.fill(1)
    }

    // 2. Build POI spatial hash grids (carrying subKind for grocery/walkability/nightlife tiers)
    const buildPoiGrid = (category: PoiCategory): SpatialPointGrid<IndexedPoiItem> => {
      const list = poisByCategory[category]
      const projected: IndexedPoiItem[] = new Array(list.length)
      for (let i = 0; i < list.length; i += 1) {
        const poi = list[i]
        projected[i] = {
          ...project(poi),
          shopKind: poi.shopKind,
          subKind: poi.subKind,
          areaSqm: poi.areaSqm ?? 0,
          parkStrength: poi.parkStrength ?? parkStrengthFromArea(poi.areaSqm),
          poi,
        }
      }
      return new SpatialPointGrid(projected, widthMeters, heightMeters, 500)
    }

    this.poiGrids = {
      parks: buildPoiGrid('parks'),
      groceries: buildPoiGrid('groceries'),
      noise: buildPoiGrid('noise'),
      transit: buildPoiGrid('transit'),
    }

    const foodStoreItems = this.poiGrids.groceries.items.filter(
      (item) => classifyGroceryTier(item) !== 'walkability',
    )
    this.foodStoreGrid = new SpatialPointGrid(
      foodStoreItems.length > 0 ? foodStoreItems : this.poiGrids.groceries.items,
      widthMeters,
      heightMeters,
      500,
    )

    // 3. Severity-weighted dual-band Crime (street 160m + neighborhood 380m), Registry & 311 Noise KDEs
    const crimeBins = new Float32Array(cellCount)
    const crimeSeedMask = new Uint8Array(cellCount)
    let positiveCrimeCount = 0
    for (let i = 0; i < crimeIncidents.length; i += 1) {
      const inc = crimeIncidents[i]
      const weight =
        typeof inc.severityWeight === 'number' && Number.isFinite(inc.severityWeight)
          ? inc.severityWeight
          : crimeSeverityWeight(inc.category, inc.description)
      if (weight <= 0) continue
      const p = project(inc)
      const col = Math.floor(p.x / cellSizeMeters)
      const row = Math.floor(p.y / cellSizeMeters)
      if (col >= 0 && col < cols && row >= 0 && row < rows) {
        const idx = row * cols + col
        crimeBins[idx] += weight
        crimeSeedMask[idx] = 1
        positiveCrimeCount += 1
      }
    }

    const crimeLocalDensity =
      positiveCrimeCount > 0
        ? convolveSeparableGaussian(
            crimeBins,
            cols,
            rows,
            cellSizeMeters,
            CRIME_KDE_SIGMA_METERS,
            CRIME_LOCAL_RADIUS_METERS,
          )
        : new Float32Array(cellCount)

    const crimeNbhdDensity =
      positiveCrimeCount > 0
        ? convolveSeparableGaussian(
            crimeBins,
            cols,
            rows,
            cellSizeMeters,
            CRIME_NBHD_SIGMA_METERS,
            CRIME_NBHD_RADIUS_METERS,
          )
        : new Float32Array(cellCount)

    const registryBins = new Float32Array(cellCount)
    for (let i = 0; i < registryRiskPoints.length; i += 1) {
      const rp = registryRiskPoints[i]
      const p = project(rp)
      const col = Math.floor(p.x / cellSizeMeters)
      const row = Math.floor(p.y / cellSizeMeters)
      if (col >= 0 && col < cols && row >= 0 && row < rows) {
        registryBins[row * cols + col] += rp.weight
      }
    }

    const registryDensity =
      registryRiskPoints.length > 0
        ? convolveSeparableGaussian(
            registryBins,
            cols,
            rows,
            cellSizeMeters,
            REGISTRY_KDE_SIGMA_METERS,
            REGISTRY_RISK_RADIUS_METERS,
          )
        : new Float32Array(cellCount)

    const noiseComplaintBins = new Float32Array(cellCount)
    for (let i = 0; i < noiseComplaints.length; i += 1) {
      const p = project(noiseComplaints[i])
      const col = Math.floor(p.x / cellSizeMeters)
      const row = Math.floor(p.y / cellSizeMeters)
      if (col >= 0 && col < cols && row >= 0 && row < rows) {
        noiseComplaintBins[row * cols + col] += 1
      }
    }

    const noiseComplaintDensity =
      noiseComplaints.length > 0
        ? convolveSeparableGaussian(
            noiseComplaintBins,
            cols,
            rows,
            cellSizeMeters,
            NOISE_COMPLAINT_SIGMA_METERS,
            NOISE_COMPLAINT_RADIUS_METERS,
          )
        : new Float32Array(cellCount)

    // 4. Noise segments (differentiated by roadClass; ignore short heliport/apron stubs < 500m)
    const noiseSubSegments: Array<IndexedNoiseSubSegment & { bbox: ProjectedBbox }> = []
    for (let s = 0; s < noiseSegments.length; s += 1) {
      const segment = noiseSegments[s]
      if (segment.points.length < 2) continue
      const params = noiseSegmentParams(segment.kind, segment.roadClass)
      if (!params) continue
      const pts = segment.points.map(project)
      if (segment.kind === 'airport') {
        // Real commercial runways are >= 500m; short heliports/taxiways must not cast a 4.2km jet cone
        let segLen = 0
        for (let i = 1; i < pts.length; i += 1) {
          segLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
        }
        if (segLen < 500) continue
      }
      const softSq = params.soft * params.soft

      for (let i = 1; i < pts.length; i += 1) {
        const a = pts[i - 1]
        const b = pts[i]
        const bbox: ProjectedBbox = {
          minX: Math.min(a.x, b.x) - params.soft,
          maxX: Math.max(a.x, b.x) + params.soft,
          minY: Math.min(a.y, b.y) - params.soft,
          maxY: Math.max(a.y, b.y) + params.soft,
        }
        noiseSubSegments.push({
          ax: a.x,
          ay: a.y,
          bx: b.x,
          by: b.y,
          kind: segment.kind,
          hard: params.hard,
          soft: params.soft,
          floorScore: params.floorScore,
          bbox,
        })

        const minCol = Math.max(0, Math.floor(bbox.minX / cellSizeMeters))
        const maxCol = Math.min(cols - 1, Math.floor(bbox.maxX / cellSizeMeters))
        const minRow = Math.max(0, Math.floor(bbox.minY / cellSizeMeters))
        const maxRow = Math.min(rows - 1, Math.floor(bbox.maxY / cellSizeMeters))
        if (minCol > maxCol || minRow > maxRow) continue

        for (let row = minRow; row <= maxRow; row += 1) {
          const y = row * cellSizeMeters + halfCell
          const rowOffset = row * cols
          for (let col = minCol; col <= maxCol; col += 1) {
            const x = col * cellSizeMeters + halfCell
            const dSq = pointToSegmentDistanceSquared(x, y, a.x, a.y, b.x, b.y)
            if (dSq > softSq) continue
            const dist = Math.sqrt(dSq)
            const score = transportNoiseScoreWithParams(
              dist,
              params.hard,
              params.soft,
              params.floorScore,
            )
            const idx = rowOffset + col
            if (score < transportNoiseByCell[idx]) {
              transportNoiseByCell[idx] = score
            }
            if (segment.kind === 'road' && dist <= 90) {
              landProxySeedMaskByCell[idx] = 1
            }
          }
        }
      }
    }
    this.noiseSegmentGrid = new SpatialBboxGrid(noiseSubSegments, widthMeters, heightMeters, 600)

    const trafficSubSegments: Array<IndexedTrafficSubSegment & { bbox: ProjectedBbox }> = []
    for (let s = 0; s < trafficSegments.length; s += 1) {
      const segment = trafficSegments[s]
      if (segment.points.length < 2) continue
      const params = trafficNoiseParams(segment.aadt)
      const softSq = params.soft * params.soft
      const pts = segment.points.map(project)

      for (let i = 1; i < pts.length; i += 1) {
        const a = pts[i - 1]
        const b = pts[i]
        const bbox: ProjectedBbox = {
          minX: Math.min(a.x, b.x) - params.soft,
          maxX: Math.max(a.x, b.x) + params.soft,
          minY: Math.min(a.y, b.y) - params.soft,
          maxY: Math.max(a.y, b.y) + params.soft,
        }
        trafficSubSegments.push({
          ax: a.x,
          ay: a.y,
          bx: b.x,
          by: b.y,
          aadt: segment.aadt,
          hard: params.hard,
          soft: params.soft,
          floorScore: params.floorScore,
          bbox,
        })

        const minCol = Math.max(0, Math.floor(bbox.minX / cellSizeMeters))
        const maxCol = Math.min(cols - 1, Math.floor(bbox.maxX / cellSizeMeters))
        const minRow = Math.max(0, Math.floor(bbox.minY / cellSizeMeters))
        const maxRow = Math.min(rows - 1, Math.floor(bbox.maxY / cellSizeMeters))
        if (minCol > maxCol || minRow > maxRow) continue

        for (let row = minRow; row <= maxRow; row += 1) {
          const y = row * cellSizeMeters + halfCell
          const rowOffset = row * cols
          for (let col = minCol; col <= maxCol; col += 1) {
            const x = col * cellSizeMeters + halfCell
            const dSq = pointToSegmentDistanceSquared(x, y, a.x, a.y, b.x, b.y)
            if (dSq > softSq) continue
            const dist = Math.sqrt(dSq)
            const score = trafficNoiseScoreWithParams(
              dist,
              params.hard,
              params.soft,
              params.floorScore,
            )
            const idx = rowOffset + col
            if (score < transportNoiseByCell[idx]) {
              transportNoiseByCell[idx] = score
            }
            if (dist <= 120) {
              landProxySeedMaskByCell[idx] = 1
            }
          }
        }
      }
    }
    this.trafficSegmentGrid = new SpatialBboxGrid(
      trafficSubSegments,
      widthMeters,
      heightMeters,
      600,
    )

    // 5. Rasterize landPenaltyAreas using O(edges + spans) scanline rasterizer
    // Process water first, then land/islands so islands cleanly punch out water, then other caps.
    const orderedAreas = [...landPenaltyAreas].sort((a, b) => {
      const rank = (kind: LandPenaltyArea['kind']) =>
        kind === 'water' ? 0 : kind === 'land' ? 1 : kind === 'residential' ? 2 : 3
      return rank(a.kind) - rank(b.kind)
    })

    const indexedLandAreas: IndexedLandArea[] = []
    const islandLandAreas = landPenaltyAreas.filter(
      (area) => area.kind === 'land' && !area.isLinear && area.points.length >= 3,
    )

    for (let i = 0; i < orderedAreas.length; i += 1) {
      const area = orderedAreas[i]
      const areaMaxScore = effectiveLandMaxScore(area.kind, area.maxScore)
      const pts = area.points.map(project)
      const holes = area.holes?.map((h) => h.map(project)) ?? []
      const buffer = area.isLinear ? (area.bufferMeters ?? 0) : 0
      const bbox = projectedBbox(pts, buffer)

      indexedLandAreas.push({
        kind: area.kind,
        maxScore: areaMaxScore,
        isLinear: Boolean(area.isLinear),
        bufferMeters: buffer,
        points: pts,
        holes,
        bbox,
      })

      if (area.isLinear) {
        const bufSq = buffer * buffer
        for (let p = 1; p < pts.length; p += 1) {
          const a = pts[p - 1]
          const b = pts[p]
          const minCol = Math.max(0, Math.floor((Math.min(a.x, b.x) - buffer) / cellSizeMeters))
          const maxCol = Math.min(
            cols - 1,
            Math.floor((Math.max(a.x, b.x) + buffer) / cellSizeMeters),
          )
          const minRow = Math.max(0, Math.floor((Math.min(a.y, b.y) - buffer) / cellSizeMeters))
          const maxRow = Math.min(
            rows - 1,
            Math.floor((Math.max(a.y, b.y) + buffer) / cellSizeMeters),
          )

          for (let row = minRow; row <= maxRow; row += 1) {
            const y = row * cellSizeMeters + halfCell
            const rowOffset = row * cols
            for (let col = minCol; col <= maxCol; col += 1) {
              const x = col * cellSizeMeters + halfCell
              if (pointToSegmentDistanceSquared(x, y, a.x, a.y, b.x, b.y) > bufSq) continue
              const idx = rowOffset + col
              if (area.kind === 'water') {
                waterMaskByCell[idx] = 1
                overlayExclusionMaskByCell[idx] = 1
                landScoreCapByCell[idx] = 0
              } else if (area.kind === 'road') {
                roadMaskByCell[idx] = 1
                overlayExclusionMaskByCell[idx] = 1
                landProxySeedMaskByCell[idx] = 1
              }
            }
          }
        }
        continue
      }

      const hardNoGo = isHardNoGoPolygonKind(area.kind) && areaMaxScore <= 0
      const strictPhysicalNoGo = isStrictPhysicalNoGoKind(area.kind)
      const isHeavyIndustrialHazard =
        area.kind === 'airport' ||
        area.kind === 'rail-yard' ||
        (area.kind === 'industrial' && projectedPolygonAreaSqm(pts) >= INDUSTRIAL_HAZARD_MIN_AREA_SQM)

      rasterizePolygonScanline(pts, holes, cols, rows, cellSizeMeters, (rowOffset, startCol, endCol) => {
        for (let col = startCol; col <= endCol; col += 1) {
          const idx = rowOffset + col
          if (isHeavyIndustrialHazard) {
            industrialHazardMaskByCell[idx] = 1
          }
          if (area.kind === 'water') {
            waterMaskByCell[idx] = 1
            overlayExclusionMaskByCell[idx] = 1
            landScoreCapByCell[idx] = 0
          } else if (area.kind === 'road') {
            roadMaskByCell[idx] = 1
            overlayExclusionMaskByCell[idx] = 1
            landProxySeedMaskByCell[idx] = 1
          } else if (area.kind === 'open-space') {
            landProxySeedMaskByCell[idx] = 1
            if (areaMaxScore < landScoreCapByCell[idx]) {
              landScoreCapByCell[idx] = areaMaxScore
            }
          } else {
            if (area.kind === 'land' && waterMaskByCell[idx]) {
              waterMaskByCell[idx] = 0
              if (!roadMaskByCell[idx] && !noGoMaskByCell[idx] && cityBoundaryMaskByCell[idx]) {
                overlayExclusionMaskByCell[idx] = 0
                landScoreCapByCell[idx] = Math.max(landScoreCapByCell[idx], areaMaxScore)
              }
            }

            if (cityBoundaryMaskByCell[idx]) {
              overlayInclusionMaskByCell[idx] = 1
              landProxySeedMaskByCell[idx] = 1
              if (area.kind === 'residential') {
                residentialCandidateMaskByCell[idx] = 1
              }
              if (hardNoGo) {
                noGoMaskByCell[idx] = 1
                if (strictPhysicalNoGo) {
                  strictPhysicalNoGoMaskByCell[idx] = 1
                }
              }
            }

            if (areaMaxScore < landScoreCapByCell[idx]) {
              landScoreCapByCell[idx] = areaMaxScore
            }
          }
        }
      })
    }
    this.landAreaGrid = new SpatialBboxGrid(indexedLandAreas, widthMeters, heightMeters, 600)

    // 6. Park polygons (>= 6,000 sqm) -> exclude from residential heatmap overlay
    for (let i = 0; i < poisByCategory.parks.length; i += 1) {
      const park = poisByCategory.parks[i]
      if (!park.points || park.points.length < 3 || (park.areaSqm ?? 0) < 6_000) continue
      const pts = park.points.map(project)
      rasterizePolygonScanline(pts, [], cols, rows, cellSizeMeters, (rowOffset, startCol, endCol) => {
        for (let col = startCol; col <= endCol; col += 1) {
          const idx = rowOffset + col
          overlayInclusionMaskByCell[idx] = 1
          overlayExclusionMaskByCell[idx] = 1
        }
      })
    }

    // 7. Build BboxIndexed vector overlays for fast O(1)-culled Canvas cutouts
    const overlayExclusionAreas: BboxIndexedPolygon[] = []
    const projectedExclusionAreas: IndexedExclusionArea[] = []

    for (let i = 0; i < landPenaltyAreas.length; i += 1) {
      const area = landPenaltyAreas[i]
      if (area.isLinear || area.kind !== 'water' || area.points.length < 3) continue
      const areaBbox = computePointsBbox(area.points)
      // Strictly validate island holes: only attach an island as a hole if it lies completely
      // inside this water polygon (prevents tiny rivers from attaching Manhattan Island as an
      // extruding hole that inverts Canvas fill('evenodd') and erases the entire island, and
      // prevents duplicate inner rings that invert parity 1 + 2 = 3 (odd)).
      const candidateIslandHoles = areaBbox
        ? islandLandAreas
            .filter((island) => {
              const iBbox = computePointsBbox(island.points)
              return Boolean(iBbox && boundsContainBounds(areaBbox, iBbox, 1e-4))
            })
            .map((island) => island.points)
        : []
      const safeHoles = sanitizePolygonHoles(
        area.points,
        [...(area.holes ?? []), ...candidateIslandHoles],
        bounds,
      )

      const indexed = toBboxIndexedPolygon({
        points: area.points,
        holes: safeHoles.length > 0 ? safeHoles : undefined,
        bbox: areaBbox ?? undefined,
      })
      if (indexed) {
        overlayExclusionAreas.push(indexed)
        const pPts = indexed.points.map(project)
        projectedExclusionAreas.push({
          points: pPts,
          holes: indexed.holes?.map((h) => h.map(project)) ?? [],
          bbox: projectedBbox(pPts),
        })
      }
    }

    const parkVectorCutouts: BboxIndexedPolygon[] = []
    for (let i = 0; i < poisByCategory.parks.length; i += 1) {
      const park = poisByCategory.parks[i]
      if (!park.points || park.points.length < 3 || (park.areaSqm ?? 0) < 6_000) continue
      const indexed = toBboxIndexedPolygon({ points: park.points })
      if (indexed) {
        parkVectorCutouts.push(indexed)
        const pPts = indexed.points.map(project)
        projectedExclusionAreas.push({
          points: pPts,
          holes: [],
          bbox: projectedBbox(pPts),
        })
      }
    }

    const overlayExclusionLines: BboxIndexedLine[] = []
    const projectedExclusionLines: IndexedExclusionLine[] = []
    for (let i = 0; i < landPenaltyAreas.length; i += 1) {
      const area = landPenaltyAreas[i]
      if (
        !area.isLinear ||
        (area.kind !== 'road' && area.kind !== 'water') ||
        !area.bufferMeters ||
        area.points.length < 2
      ) {
        continue
      }
      const indexed = toBboxIndexedLine(area.points, area.bufferMeters, area.kind)
      if (indexed) {
        overlayExclusionLines.push(indexed)
        const pPts = indexed.points.map(project)
        projectedExclusionLines.push({
          points: pPts,
          bufferMeters: indexed.bufferMeters,
          kind: indexed.kind,
          bbox: projectedBbox(pPts, indexed.bufferMeters),
        })
      }
    }

    this.exclusionAreaGrid = new SpatialBboxGrid(
      projectedExclusionAreas,
      widthMeters,
      heightMeters,
      600,
    )
    this.exclusionLineGrid = new SpatialBboxGrid(
      projectedExclusionLines,
      widthMeters,
      heightMeters,
      500,
    )

    // 8. Residential evidence from bit-packed seed grid AND/OR live building footprints (2-pass EDT)
    if (residentialSeedGrid) {
      sampleResidentialSeedGrid(
        residentialSeedGrid,
        bounds,
        cols,
        rows,
        cellSizeMeters,
        metersPerDegreeLng,
        cityBoundaryMaskByCell,
        residentialCandidateMaskByCell,
        overlayInclusionMaskByCell,
      )
    }

    if (buildingFootprints.length > 0) {
      stampBuildingsWithEdt(
        buildingFootprints,
        bounds,
        cols,
        rows,
        cellSizeMeters,
        metersPerDegreeLng,
        cityBoundaryMaskByCell,
        residentialCandidateMaskByCell,
        overlayInclusionMaskByCell,
      )
    }

    // Real residential buildings override soft industrial/parking tags (never override water/road/airport/rail-yard/cemetery)
    for (let i = 0; i < cellCount; i += 1) {
      if (
        residentialCandidateMaskByCell[i] &&
        noGoMaskByCell[i] &&
        !strictPhysicalNoGoMaskByCell[i] &&
        !waterMaskByCell[i] &&
        !roadMaskByCell[i] &&
        !overlayExclusionMaskByCell[i]
      ) {
        noGoMaskByCell[i] = 0
        if (landScoreCapByCell[i] <= 0) {
          landScoreCapByCell[i] = 0.72
        }
      }
    }

    // Only erase strict physical uninhabitable polygons (airport/rail-yard/cemetery) + non-residential industrial/parking
    const noGoOverlayAreas: BboxIndexedPolygon[] = [...parkVectorCutouts]
    for (let i = 0; i < landPenaltyAreas.length; i += 1) {
      const area = landPenaltyAreas[i]
      const effMax = effectiveLandMaxScore(area.kind, area.maxScore)
      if (
        area.isLinear ||
        !isHardNoGoPolygonKind(area.kind) ||
        effMax > 0 ||
        area.points.length < 3
      ) {
        continue
      }
      if (!isStrictPhysicalNoGoKind(area.kind)) {
        const areaBbox = computePointsBbox(area.points)
        if (areaBbox) {
          const midPt = latLngToMeters(centerForBounds(areaBbox), bounds, metersPerDegreeLng)
          const mc = clamp(Math.floor(midPt.x / cellSizeMeters), 0, cols - 1)
          const mr = clamp(Math.floor(midPt.y / cellSizeMeters), 0, rows - 1)
          if (residentialCandidateMaskByCell[mr * cols + mc]) {
            continue
          }
        }
      }
      const safeNoGoHoles =
        area.holes && area.holes.length > 0
          ? sanitizePolygonHoles(area.points, area.holes, bounds)
          : undefined
      const indexed = toBboxIndexedPolygon({
        points: area.points,
        holes: safeNoGoHoles && safeNoGoHoles.length > 0 ? safeNoGoHoles : undefined,
      })
      if (indexed) {
        noGoOverlayAreas.push(indexed)
      }
    }

    // Stamp urban POIs (groceries, transit, nightlife, point parks) as organic land-proxy seeds
    // so partial Overpass failures (missing roads/buildings) still illuminate real town cores.
    const proxyPoiCategories: PoiCategory[] = ['groceries', 'transit', 'noise', 'parks']
    for (let c = 0; c < proxyPoiCategories.length; c += 1) {
      const cat = proxyPoiCategories[c]
      const list = poisByCategory[cat]
      for (let i = 0; i < list.length; i += 1) {
        const poi = list[i]
        if (cat === 'parks' && poi.points && poi.points.length >= 3) continue
        const pt = project(poi)
        const pCol = Math.floor(pt.x / cellSizeMeters)
        const pRow = Math.floor(pt.y / cellSizeMeters)
        if (pCol >= 0 && pCol < cols && pRow >= 0 && pRow < rows) {
          landProxySeedMaskByCell[pRow * cols + pCol] = 1
        }
      }
    }

    let residentialCandidateCellCount = 0
    let nonExcludedIncludedCount = 0
    for (let i = 0; i < cellCount; i += 1) {
      if (residentialCandidateMaskByCell[i]) residentialCandidateCellCount += 1
      if (
        overlayInclusionMaskByCell[i] &&
        cityBoundaryMaskByCell[i] &&
        !waterMaskByCell[i] &&
        !roadMaskByCell[i] &&
        !noGoMaskByCell[i] &&
        !overlayExclusionMaskByCell[i] &&
        landScoreCapByCell[i] > 0
      ) {
        nonExcludedIncludedCount += 1
      }
    }

    const residentialEvidenceThreshold = Math.max(20, Math.floor(cellCount * 0.005))
    const hasResidentialEvidence = residentialCandidateCellCount >= residentialEvidenceThreshold
    const minHabitableInclusionCells = Math.max(20, Math.floor(cellCount * 0.02))

    // 2-pass EDT urban-fabric land proxy dilation: always illuminate dense walkable cores
    // around active roads & urban POIs so partial landuse/building fetches in one borough
    // can never leave a populated urban center blank.
    const proxyDistSq = computeSquaredDistanceTransform(landProxySeedMaskByCell, cols, rows)
    const proxyMeters =
      !hasResidentialEvidence && nonExcludedIncludedCount < minHabitableInclusionCells
        ? 380
        : nonExcludedIncludedCount < Math.floor(cellCount * 0.35)
          ? 220
          : 180
    const proxyRadiusCells = proxyMeters / cellSizeMeters
    const proxyMaxSq = proxyRadiusCells * proxyRadiusCells

    for (let i = 0; i < cellCount; i += 1) {
      if (
        !overlayInclusionMaskByCell[i] &&
        proxyDistSq[i] <= proxyMaxSq &&
        cityBoundaryMaskByCell[i] &&
        landScoreCapByCell[i] > 0 &&
        !waterMaskByCell[i] &&
        !roadMaskByCell[i] &&
        !overlayExclusionMaskByCell[i] &&
        !noGoMaskByCell[i]
      ) {
        overlayInclusionMaskByCell[i] = 1
        nonExcludedIncludedCount += 1
      }
    }

    const hasLandInclusionEvidence = nonExcludedIncludedCount >= minHabitableInclusionCells
    this.hasHabitableLandInclusion = hasLandInclusionEvidence

    // 9. Crime jurisdiction coverage mask (2-pass EDT <= 650m from actual reported safety incidents)
    const crimeCoveredMaskByCell = new Uint8Array(cellCount)
    if (positiveCrimeCount > 0) {
      const crimeSeedDistSq = computeSquaredDistanceTransform(crimeSeedMask, cols, rows)
      const covRadiusCells = CRIME_COVERAGE_RADIUS_METERS / cellSizeMeters
      const covMaxSq = covRadiusCells * covRadiusCells
      for (let i = 0; i < cellCount; i += 1) {
        if (crimeSeedDistSq[i] <= covMaxSq) {
          crimeCoveredMaskByCell[i] = 1
        }
      }
    }
    this.crimeCoveredMaskByCell = crimeCoveredMaskByCell

    // 9b. Compute registry, 311 noise baselines and hazard/water presence flags
    let registryActiveCount = 0
    let registrySum = 0
    let complaintActiveCount = 0
    let complaintSum = 0
    let hasIndustrialHazard = false
    let hasWaterCells = false

    for (let i = 0; i < cellCount; i += 1) {
      if (industrialHazardMaskByCell[i]) hasIndustrialHazard = true
      if (waterMaskByCell[i]) hasWaterCells = true
      if (cityBoundaryMaskByCell[i] && !waterMaskByCell[i]) {
        if (registryDensity[i] > 1e-4) {
          registryActiveCount += 1
          registrySum += registryDensity[i]
        }
        if (noiseComplaintDensity[i] > 1e-4) {
          complaintActiveCount += 1
          complaintSum += noiseComplaintDensity[i]
        }
      }
    }
    const averageRegistryDensity = registryActiveCount > 0 ? registrySum / registryActiveCount : 0
    const averageNoiseComplaintDensity =
      complaintActiveCount > 0 ? complaintSum / complaintActiveCount : 0
    const hasRegistryData = registryRiskPoints.length > 0 && averageRegistryDensity > 0
    const hasNoiseComplaints = noiseComplaints.length > 0 && averageNoiseComplaintDensity > 0

    // 9c. Industrial / rail-yard / airport proximity multiplier (2-pass EDT: 0..540m -> 0.64..1.0)
    const industrialMultiplierByCell = new Float32Array(cellCount)
    industrialMultiplierByCell.fill(1)
    if (hasIndustrialHazard) {
      const indDistSq = computeSquaredDistanceTransform(industrialHazardMaskByCell, cols, rows)
      for (let i = 0; i < cellCount; i += 1) {
        const distMeters = Math.sqrt(indDistSq[i]) * cellSizeMeters
        if (distMeters < INDUSTRIAL_HAZARD_RADIUS_METERS) {
          industrialMultiplierByCell[i] =
            0.64 + 0.36 * smoothstep(0, INDUSTRIAL_HAZARD_RADIUS_METERS, distMeters)
        }
      }
    }
    this.industrialMultiplierByCell = industrialMultiplierByCell

    // 10a. Tiered Park Perimeter 2-pass EDT + Scenic Non-Industrial Waterfront Bonus
    const sigParkSeedMask = new Uint8Array(cellCount)
    const nbhdParkSeedMask = new Uint8Array(cellCount)
    const pocketParkSeedMask = new Uint8Array(cellCount)
    let hasSigParks = false
    let hasNbhdParks = false
    let hasPocketParks = false
    const indexedParkPolygons: IndexedParkPolygon[] = []

    const stampDisk = (mask: Uint8Array, cx: number, cy: number, radiusMeters: number) => {
      const rCells = Math.max(1, Math.ceil(radiusMeters / cellSizeMeters))
      const rSq = radiusMeters * radiusMeters
      const c0 = Math.floor(cx / cellSizeMeters)
      const r0 = Math.floor(cy / cellSizeMeters)
      const minC = Math.max(0, c0 - rCells)
      const maxC = Math.min(cols - 1, c0 + rCells)
      const minR = Math.max(0, r0 - rCells)
      const maxR = Math.min(rows - 1, r0 + rCells)
      for (let r = minR; r <= maxR; r += 1) {
        const dy = r * cellSizeMeters + halfCell - cy
        const dySq = dy * dy
        const rowOff = r * cols
        for (let c = minC; c <= maxC; c += 1) {
          const dx = c * cellSizeMeters + halfCell - cx
          if (dx * dx + dySq <= rSq) {
            mask[rowOff + c] = 1
          }
        }
      }
    }

    for (let i = 0; i < poisByCategory.parks.length; i += 1) {
      const park = poisByCategory.parks[i]
      const areaSqm = park.areaSqm ?? 0
      const hasPoly = Boolean(park.points && park.points.length >= 3)
      const isSig = areaSqm >= 50_000
      const isNbhd =
        isSig ||
        areaSqm >= 6_000 ||
        hasPoly ||
        park.subKind === 'nature_reserve' ||
        park.subKind === 'garden'

      if (hasPoly && park.points) {
        const pts = park.points.map(project)
        indexedParkPolygons.push({
          poi: park,
          points: pts,
          bbox: projectedBbox(pts, 450),
        })
        rasterizePolygonScanline(pts, [], cols, rows, cellSizeMeters, (rowOffset, s, e) => {
          for (let c = s; c <= e; c += 1) {
            const idx = rowOffset + c
            pocketParkSeedMask[idx] = 1
            if (isNbhd) nbhdParkSeedMask[idx] = 1
            if (isSig) sigParkSeedMask[idx] = 1
          }
        })
        // Also stamp centroid in case a narrow linear park sits between scanlines
        const cp = project(park)
        const pc = Math.floor(cp.x / cellSizeMeters)
        const pr = Math.floor(cp.y / cellSizeMeters)
        if (pc >= 0 && pc < cols && pr >= 0 && pr < rows) {
          const idx = pr * cols + pc
          pocketParkSeedMask[idx] = 1
          if (isNbhd) nbhdParkSeedMask[idx] = 1
          if (isSig) sigParkSeedMask[idx] = 1
        }
        hasPocketParks = true
        if (isNbhd) hasNbhdParks = true
        if (isSig) hasSigParks = true
      } else {
        const cp = project(park)
        const pc = Math.floor(cp.x / cellSizeMeters)
        const pr = Math.floor(cp.y / cellSizeMeters)
        if (pc >= 0 && pc < cols && pr >= 0 && pr < rows) {
          const idx = pr * cols + pc
          pocketParkSeedMask[idx] = 1
          hasPocketParks = true
          if (isNbhd) {
            nbhdParkSeedMask[idx] = 1
            hasNbhdParks = true
          }
          if (isSig) {
            const eqRad = Math.min(220, Math.sqrt(areaSqm / Math.PI) * 0.6)
            stampDisk(sigParkSeedMask, cp.x, cp.y, eqRad)
            hasSigParks = true
          }
        }
      }
    }
    this.parkPolygonsGrid = new SpatialBboxGrid(indexedParkPolygons, widthMeters, heightMeters, 600)

    const sigParkDistSq = hasSigParks
      ? computeSquaredDistanceTransform(sigParkSeedMask, cols, rows)
      : null
    const nbhdParkDistSq = hasNbhdParks
      ? computeSquaredDistanceTransform(nbhdParkSeedMask, cols, rows)
      : null
    const pocketParkDistSq = hasPocketParks
      ? computeSquaredDistanceTransform(pocketParkSeedMask, cols, rows)
      : null
    const waterDistSq = hasWaterCells
      ? computeSquaredDistanceTransform(waterMaskByCell, cols, rows)
      : null

    // 10b. Smooth Sigmoidal Transit (2-pass EDT — O(N), zero 900m cliff)
    const transitSeedMask = new Uint8Array(cellCount)
    let hasTransitStations = false
    for (let i = 0; i < poisByCategory.transit.length; i += 1) {
      const p = project(poisByCategory.transit[i])
      const col = Math.floor(p.x / cellSizeMeters)
      const row = Math.floor(p.y / cellSizeMeters)
      if (col >= 0 && col < cols && row >= 0 && row < rows) {
        transitSeedMask[row * cols + col] = 1
        hasTransitStations = true
      }
    }
    const transitDistSq = hasTransitStations
      ? computeSquaredDistanceTransform(transitSeedMask, cols, rows)
      : null

    // 10c. Nightlife Venue Density (separable 1D Gaussian KDE — distinguishes 1 pub vs 15 clubs)
    const nightlifeBins = new Float32Array(cellCount)
    let hasNightlifeVenues = false
    for (let i = 0; i < poisByCategory.noise.length; i += 1) {
      const poi = poisByCategory.noise[i]
      const p = project(poi)
      const col = Math.floor(p.x / cellSizeMeters)
      const row = Math.floor(p.y / cellSizeMeters)
      if (col >= 0 && col < cols && row >= 0 && row < rows) {
        nightlifeBins[row * cols + col] += nightlifeVenueWeight(poi.subKind)
        hasNightlifeVenues = true
      }
    }
    const nightlifeDensity = hasNightlifeVenues
      ? convolveSeparableGaussian(
          nightlifeBins,
          cols,
          rows,
          cellSizeMeters,
          NIGHTLIFE_SIGMA_METERS,
          NIGHTLIFE_RADIUS_METERS,
        )
      : null

    // 10d. Quality Groceries + Capped Convenience + Everyday Walkability + Polycentric Local Hub KDEs
    const qualityFoodBins = new Float32Array(cellCount)
    const convenienceBins = new Float32Array(cellCount)
    const walkabilityBins = new Float32Array(cellCount)
    const localHubBins = new Float32Array(cellCount)
    let hasQualityFood = false
    let hasConvenience = false
    let hasWalkabilityPois = false
    let hasLocalHubSeeds = false

    for (let i = 0; i < poisByCategory.groceries.length; i += 1) {
      const poi = poisByCategory.groceries[i]
      const p = project(poi)
      const col = Math.floor(p.x / cellSizeMeters)
      const row = Math.floor(p.y / cellSizeMeters)
      if (col < 0 || col >= cols || row < 0 || row >= rows) continue
      const idx = row * cols + col
      const tier = classifyGroceryTier(poi)

      if (tier === 'supermarket' || tier === 'grocery') {
        const w = qualityFoodWeight({
          areaSqm: poi.areaSqm ?? 0,
          shopKind: poi.shopKind,
          subKind: poi.subKind,
        })
        qualityFoodBins[idx] += w
        hasQualityFood = true
        localHubBins[idx] += tier === 'supermarket' ? 2.2 : 1.4
        hasLocalHubSeeds = true
      } else if (tier === 'convenience') {
        convenienceBins[idx] += 0.45
        hasConvenience = true
        localHubBins[idx] += 0.3
        hasLocalHubSeeds = true
      } else {
        walkabilityBins[idx] += walkabilityWeight(poi.subKind)
        hasWalkabilityPois = true
        localHubBins[idx] += poi.subKind === 'pharmacy' ? 0.4 : 0.9
        hasLocalHubSeeds = true
      }
    }

    for (let i = 0; i < poisByCategory.transit.length; i += 1) {
      const p = project(poisByCategory.transit[i])
      const col = Math.floor(p.x / cellSizeMeters)
      const row = Math.floor(p.y / cellSizeMeters)
      if (col >= 0 && col < cols && row >= 0 && row < rows) {
        localHubBins[row * cols + col] += 1.5
        hasLocalHubSeeds = true
      }
    }

    for (let i = 0; i < poisByCategory.parks.length; i += 1) {
      const park = poisByCategory.parks[i]
      const p = project(park)
      const col = Math.floor(p.x / cellSizeMeters)
      const row = Math.floor(p.y / cellSizeMeters)
      if (col >= 0 && col < cols && row >= 0 && row < rows) {
        localHubBins[row * cols + col] += (park.areaSqm ?? 0) >= 25_000 ? 0.8 : 0.25
        hasLocalHubSeeds = true
      }
    }

    const qualityFoodDensity = hasQualityFood
      ? convolveSeparableGaussian(
          qualityFoodBins,
          cols,
          rows,
          cellSizeMeters,
          FOOD_QUALITY_SIGMA_METERS,
          FOOD_QUALITY_RADIUS_METERS,
        )
      : null
    const convenienceDensity = hasConvenience
      ? convolveSeparableGaussian(
          convenienceBins,
          cols,
          rows,
          cellSizeMeters,
          CONVENIENCE_SIGMA_METERS,
          CONVENIENCE_RADIUS_METERS,
        )
      : null
    const walkabilityDensity = hasWalkabilityPois
      ? convolveSeparableGaussian(
          walkabilityBins,
          cols,
          rows,
          cellSizeMeters,
          WALKABILITY_SIGMA_METERS,
          WALKABILITY_RADIUS_METERS,
        )
      : null
    const localHubDensity = hasLocalHubSeeds
      ? convolveSeparableGaussian(
          localHubBins,
          cols,
          rows,
          cellSizeMeters,
          LOCAL_HUB_SIGMA_METERS,
          LOCAL_HUB_RADIUS_METERS,
        )
      : null

    // Compute p50 (for ambient-activity crime exposure) and p95 (for polycentric Center) of localHubDensity
    const localHubScoreByCell = new Float32Array(cellCount)
    const ambientExposureByCell = new Float32Array(cellCount)
    ambientExposureByCell.fill(1)
    let hasLocalHubEvidence = false
    if (localHubDensity) {
      const positiveHubs: number[] = []
      for (let i = 0; i < cellCount; i += 1) {
        if (cityBoundaryMaskByCell[i] && !waterMaskByCell[i] && localHubDensity[i] > 1e-4) {
          positiveHubs.push(localHubDensity[i])
        }
      }
      if (positiveHubs.length > 5) {
        positiveHubs.sort((a, b) => a - b)
        const hubP50 = Math.max(1e-4, positiveHubs[Math.floor((positiveHubs.length - 1) * 0.5)])
        const hubP95 = positiveHubs[Math.floor((positiveHubs.length - 1) * 0.95)]
        if (hubP95 > 1e-4) {
          hasLocalHubEvidence = true
          for (let i = 0; i < cellCount; i += 1) {
            localHubScoreByCell[i] = clamp(localHubDensity[i] / hubP95)
            // Ambient pedestrian/resident density proxy (capped at 4.5x so extreme downtown hotspots still drop red)
            const relHub = localHubDensity[i] / hubP50
            ambientExposureByCell[i] = Math.min(4.5, Math.pow(1 + 0.65 * relHub, 0.75))
          }
        }
      }
    }
    this.localHubScoreByCell = localHubScoreByCell
    this.hasLocalHubEvidence = hasLocalHubEvidence

    // 10d2. Exposure-normalized dual-band Crime baseline (per-activity-density so dense safe urban
    // cores aren't penalized against low-density suburbs, while violent corridors still drop sharply)
    const crimeLocalActive: number[] = []
    const crimeNbhdActive: number[] = []
    let crimeLocalSum = 0
    let crimeNbhdSum = 0
    if (positiveCrimeCount > 0) {
      for (let i = 0; i < cellCount; i += 1) {
        if (cityBoundaryMaskByCell[i] && !waterMaskByCell[i] && crimeCoveredMaskByCell[i]) {
          const exposure = ambientExposureByCell[i]
          const adjLocal = crimeLocalDensity[i] / exposure
          const adjNbhd = crimeNbhdDensity[i] / exposure
          if (adjLocal > 1e-4) {
            crimeLocalActive.push(adjLocal)
            crimeLocalSum += adjLocal
          }
          if (adjNbhd > 1e-4) {
            crimeNbhdActive.push(adjNbhd)
            crimeNbhdSum += adjNbhd
          }
        }
      }
    }

    let crimeLocalBaseline = 0
    let crimeNbhdBaseline = 0
    if (crimeLocalActive.length > 0) {
      crimeLocalActive.sort((a, b) => a - b)
      const localP60 = crimeLocalActive[Math.floor((crimeLocalActive.length - 1) * 0.6)]
      const localMean = crimeLocalSum / crimeLocalActive.length
      crimeLocalBaseline = Math.max(localP60, localMean * 0.55)
    }
    if (crimeNbhdActive.length > 0) {
      crimeNbhdActive.sort((a, b) => a - b)
      const nbhdP60 = crimeNbhdActive[Math.floor((crimeNbhdActive.length - 1) * 0.6)]
      const nbhdMean = crimeNbhdSum / crimeNbhdActive.length
      crimeNbhdBaseline = Math.max(nbhdP60, nbhdMean * 0.55)
    }
    const averageCrimeDensity = crimeLocalBaseline
    const hasCrimeData =
      positiveCrimeCount > 0 && crimeLocalBaseline > 0 && crimeNbhdBaseline > 0

    // 10e. Assemble all 7 factor scores per cell in O(cellCount)
    const centerCrit =
      INITIAL_CRITERIA.find((c) => c.id === 'center') ?? INITIAL_CRITERIA[4]
    const cx = this.scoringCenterMeters.x
    const cy = this.scoringCenterMeters.y
    const logFoodMax = Math.log1p(18)
    const logWalkMax = Math.log1p(18)

    for (let row = 0; row < rows; row += 1) {
      const y = row * cellSizeMeters + halfCell
      const rowOffset = row * cols

      for (let col = 0; col < cols; col += 1) {
        const idx = rowOffset + col
        const x = col * cellSizeMeters + halfCell

        // Polycentric Center access (50% CBD + 50% local walkable amenity hub)
        const centerDistKm = Math.hypot(x - cx, y - cy) / 1000
        const cbdScore = scoreByDistance(centerDistKm, centerCrit)
        factorScores.center[idx] = hasLocalHubEvidence
          ? clamp(0.5 * cbdScore + 0.5 * localHubScoreByCell[idx])
          : cbdScore

        // Exposure-normalized dual-band street (160m, 55%) + neighborhood (380m, 45%) safety KDE
        if (hasCrimeData) {
          const exposure = ambientExposureByCell[idx]
          const localRatio = crimeLocalDensity[idx] / exposure / crimeLocalBaseline
          const nbhdRatio = crimeNbhdDensity[idx] / exposure / crimeNbhdBaseline
          const combinedRatio = 0.55 * localRatio + 0.45 * nbhdRatio
          factorScores.crime[idx] = clamp(Math.exp(-combinedRatio / 2.45))
        } else {
          factorScores.crime[idx] = 0.5
        }
        factorScores.registry[idx] = hasRegistryData
          ? densityToSafetyScore(registryDensity[idx], averageRegistryDensity)
          : 0.5

        // Nightlife density + road-class transport + calibrated traffic + NYC 311 complaints
        const nightlifeScore = nightlifeDensity
          ? nightlifeDensityToScore(nightlifeDensity[idx])
          : 1
        const complaintScore = hasNoiseComplaints
          ? densityToSafetyScore(noiseComplaintDensity[idx], averageNoiseComplaintDensity, 2.2)
          : 1
        factorScores.noise[idx] = Math.min(nightlifeScore, transportNoiseByCell[idx], complaintScore)

        // Smooth sigmoidal Transit
        factorScores.transit[idx] = transitDistSq
          ? transitDistanceToScore(Math.sqrt(transitDistSq[idx]) * cellSizeMeters)
          : 0.5

        // Tiered Park Perimeter + Scenic Non-Industrial Waterfront Bonus
        const tierA = sigParkDistSq
          ? Math.exp(-Math.pow((Math.sqrt(sigParkDistSq[idx]) * cellSizeMeters) / 680, 1.45))
          : 0
        const tierB = nbhdParkDistSq
          ? 0.8 * Math.exp(-Math.pow((Math.sqrt(nbhdParkDistSq[idx]) * cellSizeMeters) / 430, 1.45))
          : 0
        const tierC = pocketParkDistSq
          ? 0.5 * Math.exp(-Math.pow((Math.sqrt(pocketParkDistSq[idx]) * cellSizeMeters) / 260, 1.45))
          : 0
        let parkScore = Math.max(tierA, tierB, tierC)

        if (waterDistSq && industrialMultiplierByCell[idx] > 0.88) {
          const distWater = Math.sqrt(waterDistSq[idx]) * cellSizeMeters
          if (distWater <= WATERFRONT_BONUS_FAR_METERS) {
            const waterBonus =
              WATERFRONT_BONUS_MAX *
              (1 - smoothstep(WATERFRONT_BONUS_NEAR_METERS, WATERFRONT_BONUS_FAR_METERS, distWater))
            parkScore = clamp(parkScore + waterBonus)
          }
        }
        factorScores.parks[idx] = parkScore

        // Quality Groceries (capped convenience) + Everyday Walkability (log-saturated)
        const qFood = qualityFoodDensity ? qualityFoodDensity[idx] : 0
        const cFood = convenienceDensity ? Math.min(2.0, convenienceDensity[idx]) : 0
        const foodScore = clamp(Math.log1p(qFood + cFood) / logFoodMax)
        if (walkabilityDensity) {
          const walkScore = clamp(Math.log1p(walkabilityDensity[idx]) / logWalkMax)
          factorScores.groceries[idx] = clamp(0.74 * foodScore + 0.26 * walkScore)
        } else {
          factorScores.groceries[idx] = foodScore
        }
      }
    }

    // 11. Continuous smooth coverageMask (eliminates square cutoff)
    const coverageMask = computeCoverageMask(
      city,
      bounds,
      cols,
      rows,
      cellSizeMeters,
      widthMeters,
      heightMeters,
      this.boundaryAreasProjected.length > 0,
      hasLandInclusionEvidence,
      hasResidentialEvidence,
      buildingFootprints.length > 0 || residentialSeedGrid !== null,
      waterMaskByCell,
      roadMaskByCell,
      noGoMaskByCell,
      overlayInclusionMaskByCell,
      overlayExclusionMaskByCell,
      cityBoundaryMaskByCell,
      residentialCandidateMaskByCell,
    )

    const poiSignalCount =
      poisByCategory.parks.length +
      poisByCategory.groceries.length +
      poisByCategory.noise.length +
      poisByCategory.transit.length

    this.spatialField = {
      cellSizeMeters,
      cols,
      rows,
      west: bounds.west,
      north: bounds.north,
      east: bounds.east,
      south: bounds.south,
      metersPerDegreeLng,
      factorScores,
      landScoreCapByCell,
      waterMaskByCell,
      roadMaskByCell,
      noGoMaskByCell,
      overlayInclusionMaskByCell,
      overlayExclusionMaskByCell,
      cityBoundaryMaskByCell,
      residentialCandidateMaskByCell,
      coverageMask,
      overlayExclusionAreas,
      overlayExclusionLines,
      noGoOverlayAreas,
      averageCrimeDensity,
      averageRegistryDensity,
      poiSignalCount,
      noiseSegmentCount: noiseSegments.length,
      trafficSegmentCount: trafficSegments.length,
      landPenaltyAreaCount: landPenaltyAreas.length,
      hasResidentialEvidence,
      hasCrimeData,
      hasRegistryData,
    }

    const mixed = this.mixField(criteria, city.checkpoints, payload.scaleMode ?? 'relative')
    return {
      ...mixed,
      computeMs: Math.round((performance.now() - startMs) * 10) / 10,
    }
  }

  mixField(
    criteria: Criterion[],
    checkpoints: CityCheckpoint[],
    scaleMode: ScoreScaleMode = this.lastScaleMode,
  ): ScoringClientResult {
    const startMs = performance.now()
    const sf = this.spatialField
    if (!sf) {
      throw new Error('Spatial field not initialized')
    }

    const cellCount = sf.cols * sf.rows
    const rawScores = new Float32Array(cellCount)
    const scores = new Float32Array(cellCount)
    const riskScores = new Float32Array(cellCount)
    const opportunityScores = new Float32Array(cellCount)
    const eligibleMask = new Uint8Array(cellCount)

    const activeCriteria = getActiveCriteria(criteria, sf.hasCrimeData, sf.hasRegistryData)
    const totalWeight = activeCriteria.reduce((acc, c) => acc + c.weight, 0)
    const hasLandEvidence = this.hasHabitableLandInclusion
    const hasMeaningfulEvidence =
      hasLandEvidence ||
      sf.landPenaltyAreaCount > 0 ||
      sf.poiSignalCount > 0 ||
      sf.noiseSegmentCount > 0 ||
      sf.trafficSegmentCount > 0 ||
      sf.hasCrimeData ||
      sf.hasRegistryData
    const shouldRequireLandInclusion = hasLandEvidence || sf.hasResidentialEvidence

    let minHabitable = Number.POSITIVE_INFINITY
    let maxHabitable = Number.NEGATIVE_INFINITY
    let habitableCellCount = 0

    const activeArrays = activeCriteria.map((c) => sf.factorScores[c.id])
    const activeWeights = activeCriteria.map((c) => c.weight)
    const activeIds = activeCriteria.map((c) => c.id)
    const activeLen = activeCriteria.length
    const crimeCoveredMask = this.crimeCoveredMaskByCell
    const industrialMultArr = this.industrialMultiplierByCell
    const noiseFactorArr = sf.factorScores.noise
    const crimeFactorArr = sf.factorScores.crime

    for (let i = 0; i < cellCount; i += 1) {
      const hasCrimeAtCell =
        sf.hasCrimeData && (crimeCoveredMask ? crimeCoveredMask[i] === 1 : true)
      let capped: number
      if (totalWeight <= 0) {
        // When all criteria are unchecked or weighted 0, return flat neutral 0.5 on habitable cells
        // instead of stretching leftover hazard/land residue across 0..100.
        capped = sf.landScoreCapByCell[i] > 0 ? 0.5 : 0
      } else {
        let weighted = 0
        let cellWeight = 0
        for (let k = 0; k < activeLen; k += 1) {
          if (activeIds[k] === 'crime' && !hasCrimeAtCell) {
            continue
          }
          const w = activeWeights[k]
          weighted += activeArrays[k][i] * w
          cellWeight += w
        }
        const score = cellWeight > 0 ? weighted / cellWeight : 0.5
        const indMult = industrialMultArr ? industrialMultArr[i] : 1
        const hazardMult = computeHazardMultiplier(
          noiseFactorArr[i],
          crimeFactorArr[i],
          hasCrimeAtCell,
          indMult,
        )
        capped = Math.min(score * hazardMult, sf.landScoreCapByCell[i])
      }
      rawScores[i] = capped

      const hasLandInc =
        !shouldRequireLandInclusion ||
        Boolean(sf.overlayInclusionMaskByCell[i]) ||
        (sf.hasResidentialEvidence && Boolean(sf.residentialCandidateMaskByCell[i]))
      const isEligible =
        sf.cityBoundaryMaskByCell[i] === 1 &&
        sf.landScoreCapByCell[i] > 0 &&
        hasLandInc &&
        !sf.overlayExclusionMaskByCell[i] &&
        !sf.noGoMaskByCell[i] &&
        !sf.waterMaskByCell[i] &&
        !sf.roadMaskByCell[i]

      if (isEligible) {
        eligibleMask[i] = 1
        if (capped < minHabitable) minHabitable = capped
        if (capped > maxHabitable) maxHabitable = capped
        habitableCellCount += 1
      }
    }

    // Robust percentile normalization (p5..p98.5) for 'relative' mode: reserves the elite
    // blue 88..100 tier for truly top quiet/safe/walkable residential blocks while preventing
    // single outliers from squashing smaller towns; raw rubric for 'absolute' mode.
    let normLow = minHabitable
    let normHigh = maxHabitable
    if (habitableCellCount > 10) {
      const habitableVals = new Float32Array(habitableCellCount)
      let cursor = 0
      for (let i = 0; i < cellCount; i += 1) {
        if (eligibleMask[i] === 1) {
          habitableVals[cursor++] = rawScores[i]
        }
      }
      habitableVals.sort()
      const p5 = habitableVals[Math.floor((habitableCellCount - 1) * 0.05)]
      const p985 = habitableVals[Math.floor((habitableCellCount - 1) * 0.985)]
      if (p985 - p5 >= 0.02) {
        normLow = p5
        normHigh = p985
      }
    }

    const range = normHigh - normLow
    const canNormalize =
      totalWeight > 0 &&
      hasMeaningfulEvidence &&
      Number.isFinite(range) &&
      range > 0.001 &&
      habitableCellCount > 0
    const useRelative = scaleMode === 'relative' && canNormalize
    let scoreTotal = 0

    const noiseArr = sf.factorScores.noise
    const crimeArr = sf.factorScores.crime
    const registryArr = sf.factorScores.registry
    const transitArr = sf.factorScores.transit
    const groceryArr = sf.factorScores.groceries

    for (let i = 0; i < cellCount; i += 1) {
      const isHabitable = eligibleMask[i] === 1
      const hasCrimeAtCell =
        sf.hasCrimeData && (crimeCoveredMask ? crimeCoveredMask[i] === 1 : true)
      const finalScore = isHabitable
        ? useRelative
          ? clamp(
              MIN_HABITABLE_RELATIVE_SCORE +
                clamp((rawScores[i] - normLow) / range) * (1 - MIN_HABITABLE_RELATIVE_SCORE),
              MIN_HABITABLE_RELATIVE_SCORE,
              1,
            )
          : Math.max(MIN_HABITABLE_ABSOLUTE_SCORE, clamp(rawScores[i]))
        : 0
      scores[i] = finalScore

      if (isHabitable) {
        scoreTotal += finalScore
      }

      const indMult = industrialMultArr ? industrialMultArr[i] : 1
      const risk = computeCompositeRisk(
        noiseArr[i],
        crimeArr[i],
        registryArr[i],
        sf.landScoreCapByCell[i],
        indMult,
        !isHabitable,
        hasCrimeAtCell,
        sf.hasRegistryData,
      )
      riskScores[i] = risk
      opportunityScores[i] = computeOpportunity(
        finalScore,
        transitArr[i],
        groceryArr[i],
        risk,
        !isHabitable,
      )
    }

    // Crisp local masked Gaussian smoothing (radius=1, sigma=0.72) preserves street-level
    // boulevard noise corridors next to quiet 1-block-in residential streets.
    const smoothedScores = maskedSeparableGaussianBlur(scores, eligibleMask, sf.cols, sf.rows, 1, 0.72)

    this.lastMinScore = canNormalize ? normLow : 0
    this.lastMaxScore = canNormalize ? normHigh : 1
    this.lastScaleMode = scaleMode
    this.lastHasMeaningfulEvidence = canNormalize
    this.lastCriteria = criteria
    this.lastScores = scores
    this.lastRiskScores = riskScores
    this.lastOpportunityScores = opportunityScores

    const field: MixedSuitabilityField = {
      scaleMode,
      cellSizeMeters: sf.cellSizeMeters,
      cols: sf.cols,
      rows: sf.rows,
      west: sf.west,
      north: sf.north,
      east: sf.east,
      south: sf.south,
      metersPerDegreeLng: sf.metersPerDegreeLng,
      waterMaskByCell: sf.waterMaskByCell,
      roadMaskByCell: sf.roadMaskByCell,
      noGoMaskByCell: sf.noGoMaskByCell,
      overlayInclusionMaskByCell: sf.overlayInclusionMaskByCell,
      overlayExclusionMaskByCell: sf.overlayExclusionMaskByCell,
      cityBoundaryMaskByCell: sf.cityBoundaryMaskByCell,
      residentialCandidateMaskByCell: sf.residentialCandidateMaskByCell,
      coverageMask: sf.coverageMask,
      overlayExclusionAreas: sf.overlayExclusionAreas,
      overlayExclusionLines: sf.overlayExclusionLines,
      noGoOverlayAreas: sf.noGoOverlayAreas,
      averageCrimeDensity: sf.averageCrimeDensity,
      averageRegistryDensity: sf.averageRegistryDensity,
      poiSignalCount: sf.poiSignalCount,
      noiseSegmentCount: sf.noiseSegmentCount,
      trafficSegmentCount: sf.trafficSegmentCount,
      landPenaltyAreaCount: sf.landPenaltyAreaCount,
      hasResidentialEvidence: sf.hasResidentialEvidence,
      hasCrimeData: sf.hasCrimeData,
      hasRegistryData: sf.hasRegistryData,
      scores,
      smoothedScores,
      riskScores,
      opportunityScores,
      minHabitableScore: this.lastMinScore,
      maxHabitableScore: this.lastMaxScore,
      averageScore: scoreTotal / Math.max(1, habitableCellCount),
      evaluatedCellCount: habitableCellCount,
    }

    const checkpointScores = this.scoreCheckpoints(checkpoints, criteria, scaleMode)

    return {
      field,
      checkpointScores,
      computeMs: Math.round((performance.now() - startMs) * 10) / 10,
    }
  }

  private vectorExclusionAtProjected(x: number, y: number): 'area' | 'road' | 'water' | null {
    if (this.exclusionAreaGrid) {
      const candidates = this.exclusionAreaGrid.candidatesAt(x, y)
      for (let i = 0; i < candidates.length; i += 1) {
        const area = candidates[i]
        if (
          x < area.bbox.minX ||
          x > area.bbox.maxX ||
          y < area.bbox.minY ||
          y > area.bbox.maxY
        ) {
          continue
        }
        if (
          pointInPolygon(x, y, area.points) &&
          !area.holes.some((hole) => pointInPolygon(x, y, hole))
        ) {
          return 'area'
        }
      }
    }

    if (this.exclusionLineGrid) {
      const candidates = this.exclusionLineGrid.candidatesAt(x, y)
      for (let i = 0; i < candidates.length; i += 1) {
        const line = candidates[i]
        if (
          x < line.bbox.minX ||
          x > line.bbox.maxX ||
          y < line.bbox.minY ||
          y > line.bbox.maxY
        ) {
          continue
        }
        const bufSq = line.bufferMeters * line.bufferMeters
        for (let p = 1; p < line.points.length; p += 1) {
          const a = line.points[p - 1]
          const b = line.points[p]
          if (pointToSegmentDistanceSquared(x, y, a.x, a.y, b.x, b.y) <= bufSq) {
            return line.kind
          }
        }
      }
    }

    return null
  }

  private landCapAtProjected(
    x: number,
    y: number,
  ): { cap: number; isWater: boolean; isStrictPhysicalNoGo: boolean } {
    let cap = 1
    let waterCapApplied = false
    let isStrictPhysicalNoGo = false

    if (!this.landAreaGrid) {
      return { cap, isWater: false, isStrictPhysicalNoGo: false }
    }

    const candidates = this.landAreaGrid.candidatesAt(x, y)
    for (let i = 0; i < candidates.length; i += 1) {
      const area = candidates[i]
      if (
        area.isLinear ||
        x < area.bbox.minX ||
        x > area.bbox.maxX ||
        y < area.bbox.minY ||
        y > area.bbox.maxY
      ) {
        continue
      }

      if (
        !pointInPolygon(x, y, area.points) ||
        area.holes.some((hole) => pointInPolygon(x, y, hole))
      ) {
        continue
      }

      if (isStrictPhysicalNoGoKind(area.kind)) {
        isStrictPhysicalNoGo = true
      }

      if (area.kind === 'land' && waterCapApplied) {
        cap = Math.max(cap, area.maxScore)
        waterCapApplied = false
        continue
      }

      if (waterCapApplied && area.kind !== 'water') {
        cap = area.maxScore
        waterCapApplied = false
        continue
      }

      if (area.maxScore < cap) {
        cap = area.maxScore
        waterCapApplied = area.kind === 'water'
      }
    }

    return { cap, isWater: waterCapApplied, isStrictPhysicalNoGo }
  }

  private transportNoiseAtProjected(x: number, y: number): {
    score: number
    nearestMeters: number
  } {
    let bestScore = 1
    let nearestDist = Number.POSITIVE_INFINITY

    if (this.noiseSegmentGrid) {
      const candidates = this.noiseSegmentGrid.candidatesAt(x, y)
      for (let i = 0; i < candidates.length; i += 1) {
        const seg = candidates[i]
        const dSq = pointToSegmentDistanceSquared(x, y, seg.ax, seg.ay, seg.bx, seg.by)
        const dist = Math.sqrt(dSq)
        if (dist < nearestDist) nearestDist = dist
        if (dist <= seg.soft) {
          const score = transportNoiseScoreWithParams(dist, seg.hard, seg.soft, seg.floorScore)
          if (score < bestScore) bestScore = score
        }
      }
    }

    if (this.trafficSegmentGrid) {
      const candidates = this.trafficSegmentGrid.candidatesAt(x, y)
      for (let i = 0; i < candidates.length; i += 1) {
        const seg = candidates[i]
        const dSq = pointToSegmentDistanceSquared(x, y, seg.ax, seg.ay, seg.bx, seg.by)
        const dist = Math.sqrt(dSq)
        if (dist < nearestDist) nearestDist = dist
        if (dist <= seg.soft) {
          const score = trafficNoiseScoreWithParams(dist, seg.hard, seg.soft, seg.floorScore)
          if (score < bestScore) bestScore = score
        }
      }
    }

    return { score: bestScore, nearestMeters: nearestDist }
  }

  private findNearestParkWithPerimeter(
    x: number,
    y: number,
  ): { poi: Poi | null; distance: number } {
    const nearestCentroid = this.poiGrids?.parks.findNearest(x, y)
    let bestPoi: Poi | null = nearestCentroid?.item?.poi ?? null
    let bestDist = nearestCentroid?.distance ?? Number.POSITIVE_INFINITY

    if (this.parkPolygonsGrid) {
      const candidates = this.parkPolygonsGrid.candidatesAt(x, y)
      for (let i = 0; i < candidates.length; i += 1) {
        const poly = candidates[i]
        if (
          x < poly.bbox.minX ||
          x > poly.bbox.maxX ||
          y < poly.bbox.minY ||
          y > poly.bbox.maxY
        ) {
          continue
        }
        if (pointInPolygon(x, y, poly.points)) {
          return { poi: poly.poi, distance: 0 }
        }
        const pts = poly.points
        let minEdgeSq = bestDist * bestDist
        for (let k = 0, j = pts.length - 1; k < pts.length; j = k, k += 1) {
          const dSq = pointToSegmentDistanceSquared(x, y, pts[j].x, pts[j].y, pts[k].x, pts[k].y)
          if (dSq < minEdgeSq) {
            minEdgeSq = dSq
          }
        }
        const edgeDist = Math.sqrt(minEdgeSq)
        if (edgeDist < bestDist) {
          bestDist = edgeDist
          bestPoi = poly.poi
        }
      }
    }

    return { poi: bestPoi, distance: bestDist }
  }

  /**
   * Evaluates city checkpoints using the exact same `analyzePoint` codepath as clicking
   * them in the UI so Top Areas rows and Point Inspector always match 100% (0-pt delta).
   */
  private scoreCheckpoints(
    checkpoints: CityCheckpoint[],
    criteria: Criterion[],
    scaleMode: ScoreScaleMode,
  ): CheckpointScore[] {
    return checkpoints.map((checkpoint) => {
      const analysis = this.analyzePoint(checkpoint, criteria, 0.9, scaleMode)
      return {
        ...checkpoint,
        score: analysis.score,
        riskScore: analysis.riskScore,
        opportunityScore: analysis.opportunityScore,
      }
    })
  }

  private isHabitableProjectedPoint(x: number, y: number): boolean {
    const sf = this.spatialField
    if (!sf) return false
    const col = Math.floor(x / sf.cellSizeMeters)
    const row = Math.floor(y / sf.cellSizeMeters)
    if (col < 0 || col >= sf.cols || row < 0 || row >= sf.rows) {
      return false
    }

    const idx = row * sf.cols + col
    if (
      sf.cityBoundaryMaskByCell[idx] !== 1 ||
      sf.waterMaskByCell[idx] === 1 ||
      sf.roadMaskByCell[idx] === 1 ||
      sf.noGoMaskByCell[idx] === 1 ||
      sf.overlayExclusionMaskByCell[idx] === 1 ||
      sf.landScoreCapByCell[idx] <= 0
    ) {
      return false
    }

    if (sf.hasResidentialEvidence && sf.residentialCandidateMaskByCell[idx] !== 1) {
      return false
    }

    if (this.boundaryAreasProjected.length > 0) {
      const inside = this.boundaryAreasProjected.some(
        (area) =>
          pointInPolygon(x, y, area.points) &&
          !area.holes.some((h) => pointInPolygon(x, y, h)),
      )
      if (!inside) return false
    }

    if (this.vectorExclusionAtProjected(x, y) !== null) {
      return false
    }

    const landInfo = this.landCapAtProjected(x, y)
    if (landInfo.isWater || landInfo.isStrictPhysicalNoGo) {
      return false
    }
    return landInfo.cap > 0 || sf.residentialCandidateMaskByCell[idx] === 1
  }

  /**
   * Finds the nearest genuinely habitable, visibly shaded (`coverageMask >= 0.12`, `score > 0`)
   * residential point in the active field. Runs an O(1) expanding-ring search up to 1,500m first,
   * and falls back to a sub-millisecond full-field scan when clicking farther outside the city
   * silhouette (e.g. Newton, Quincy, Harbor) so no click ever drops a dead `0 / Non-residential` pin.
   */
  private findNearestHabitablePoint(
    origX: number,
    origY: number,
    fastRingRadiusMeters = MAX_SNAP_RADIUS_METERS,
  ): { point: LatLng; distanceMeters: number } | null {
    const sf = this.spatialField
    const bounds = this.bounds
    if (!sf || !bounds) return null

    const cs = sf.cellSizeMeters
    const halfCell = cs * 0.5
    const fieldWidth = sf.cols * cs
    const fieldHeight = sf.rows * cs
    const lastScores = this.lastScores

    const isCellSnapEligible = (idx: number, requireVisibleCoverage: boolean): boolean => {
      if (
        sf.cityBoundaryMaskByCell[idx] !== 1 ||
        sf.waterMaskByCell[idx] === 1 ||
        sf.roadMaskByCell[idx] === 1 ||
        sf.noGoMaskByCell[idx] === 1 ||
        sf.overlayExclusionMaskByCell[idx] === 1 ||
        sf.landScoreCapByCell[idx] <= 0
      ) {
        return false
      }
      if (sf.hasResidentialEvidence && sf.residentialCandidateMaskByCell[idx] !== 1) {
        return false
      }
      if (requireVisibleCoverage && (sf.coverageMask[idx] < MIN_SNAP_COVERAGE || sf.landScoreCapByCell[idx] < 0.6)) {
        return false
      }
      if (lastScores && lastScores[idx] <= 0) {
        return false
      }
      return true
    }

    const subOffsets: ReadonlyArray<readonly [number, number]> = [
      [0, 0],
      [-0.25 * cs, -0.25 * cs],
      [0.25 * cs, -0.25 * cs],
      [-0.25 * cs, 0.25 * cs],
      [0.25 * cs, 0.25 * cs],
    ]

    let bestDistSq = Number.POSITIVE_INFINITY
    let bestX = 0
    let bestY = 0
    let found = false

    const tryCellSubPoints = (col: number, row: number, maxDistSq: number) => {
      const cx = col * cs + halfCell
      const cy = row * cs + halfCell
      const minDx = Math.max(0, Math.abs(cx - origX) - halfCell)
      const minDy = Math.max(0, Math.abs(cy - origY) - halfCell)
      if (minDx * minDx + minDy * minDy >= bestDistSq) return

      for (let o = 0; o < subOffsets.length; o += 1) {
        const sx = cx + subOffsets[o][0]
        const sy = cy + subOffsets[o][1]
        const dx = sx - origX
        const dy = sy - origY
        const dSq = dx * dx + dy * dy
        if (dSq >= bestDistSq || dSq > maxDistSq) continue
        if (this.isHabitableProjectedPoint(sx, sy)) {
          bestDistSq = dSq
          bestX = sx
          bestY = sy
          found = true
          return
        }
      }
    }

    // Pass 1: Fast expanding-ring search within 1,500m when click is near the field bbox
    const dxBox = origX < 0 ? -origX : origX > fieldWidth ? origX - fieldWidth : 0
    const dyBox = origY < 0 ? -origY : origY > fieldHeight ? origY - fieldHeight : 0
    const fastMaxDistSq = fastRingRadiusMeters * fastRingRadiusMeters
    if (dxBox * dxBox + dyBox * dyBox <= fastMaxDistSq) {
      const startCol = Math.floor(origX / cs)
      const startRow = Math.floor(origY / cs)
      const maxRing = Math.ceil(fastRingRadiusMeters / cs) + 1
      bestDistSq = fastMaxDistSq + 1

      const inspectRingCell = (col: number, row: number) => {
        if (col < 0 || col >= sf.cols || row < 0 || row >= sf.rows) return
        if (!isCellSnapEligible(row * sf.cols + col, true)) return
        tryCellSubPoints(col, row, fastMaxDistSq)
      }

      for (let ring = 0; ring <= maxRing; ring += 1) {
        if (found) {
          const ringMinDist = Math.max(0, (ring - 1) * cs)
          if (ringMinDist * ringMinDist >= bestDistSq) {
            break
          }
        }
        if (ring === 0) {
          inspectRingCell(startCol, startRow)
          continue
        }
        const minC = startCol - ring
        const maxC = startCol + ring
        const minR = startRow - ring
        const maxR = startRow + ring
        for (let c = minC; c <= maxC; c += 1) {
          inspectRingCell(c, minR)
          inspectRingCell(c, maxR)
        }
        for (let r = minR + 1; r < maxR; r += 1) {
          inspectRingCell(minC, r)
          inspectRingCell(maxC, r)
        }
      }
    }

    // Pass 2: Unlimited full-field scan fallback (<1ms) for clicks >1.5km outside city bounds
    if (!found) {
      bestDistSq = Number.POSITIVE_INFINITY
      const runFullScan = (requireVisibleCoverage: boolean) => {
        for (let row = 0; row < sf.rows; row += 1) {
          const cy = row * cs + halfCell
          const dy = cy - origY
          const dySq = dy * dy
          if (dySq >= bestDistSq) continue
          const rowOffset = row * sf.cols
          for (let col = 0; col < sf.cols; col += 1) {
            const idx = rowOffset + col
            if (!isCellSnapEligible(idx, requireVisibleCoverage)) continue
            const cx = col * cs + halfCell
            const dx = cx - origX
            const dSq = dx * dx + dySq
            if (dSq >= bestDistSq) continue
            if (this.isHabitableProjectedPoint(cx, cy)) {
              bestDistSq = dSq
              bestX = cx
              bestY = cy
              found = true
            }
          }
        }
      }
      runFullScan(true)
      if (!found) {
        runFullScan(false)
      }
    }

    if (!found) {
      return null
    }

    return {
      point: {
        lat: bounds.north - bestY / METERS_PER_DEGREE_LAT,
        lng: bounds.west + bestX / sf.metersPerDegreeLng,
      },
      distanceMeters: Math.round(Math.sqrt(bestDistSq)),
    }
  }

  analyzePoint(
    point: LatLng,
    criteria: Criterion[],
    dataCoverage: number,
    scaleMode: ScoreScaleMode = this.lastScaleMode,
  ): PointAnalysis {
    const sf = this.spatialField
    const bounds = this.bounds
    if (!sf || !bounds || !this.poiGrids) {
      throw new Error('Spatial field not initialized')
    }

    const orig = latLngToMeters(point, bounds, sf.metersPerDegreeLng)
    const rawCol = Math.floor(orig.x / sf.cellSizeMeters)
    const rawRow = Math.floor(orig.y / sf.cellSizeMeters)
    const inFieldBounds = rawCol >= 0 && rawCol < sf.cols && rawRow >= 0 && rawRow < sf.rows
    const col = clamp(rawCol, 0, sf.cols - 1)
    const row = clamp(rawRow, 0, sf.rows - 1)
    const cellIndex = row * sf.cols + col

    // Check if the clicked point is non-residential / water / road / no-go / outside bounds
    const origLandInfo = this.landCapAtProjected(orig.x, orig.y)
    const origVectorExcl = this.vectorExclusionAtProjected(orig.x, orig.y)
    const origInsideBoundary =
      this.boundaryAreasProjected.length === 0 ||
      this.boundaryAreasProjected.some(
        (area) =>
          pointInPolygon(orig.x, orig.y, area.points) &&
          !area.holes.some((h) => pointInPolygon(orig.x, orig.y, h)),
      )
    const origIsWater =
      origLandInfo.isWater ||
      (inFieldBounds && Boolean(sf.waterMaskByCell[cellIndex])) ||
      origVectorExcl === 'water'
    const origIsRoad =
      origVectorExcl === 'road' || (inFieldBounds && Boolean(sf.roadMaskByCell[cellIndex]))
    const origHasRes = inFieldBounds && Boolean(sf.residentialCandidateMaskByCell[cellIndex])
    const origIsNoGo =
      (inFieldBounds && Boolean(sf.noGoMaskByCell[cellIndex])) ||
      origLandInfo.isStrictPhysicalNoGo ||
      (!origLandInfo.isWater && origLandInfo.cap === 0 && !origHasRes)
    const origHasOverlayInc = inFieldBounds && Boolean(sf.overlayInclusionMaskByCell[cellIndex])
    const origHasOverlayExcl = inFieldBounds && Boolean(sf.overlayExclusionMaskByCell[cellIndex])
    const origExcluded =
      !inFieldBounds ||
      !origInsideBoundary ||
      origIsWater ||
      origIsRoad ||
      origIsNoGo ||
      origVectorExcl === 'area' ||
      origHasOverlayExcl ||
      (this.hasHabitableLandInclusion && !origHasOverlayInc && !origHasRes)

    const snapReason: PointSnapReason = origIsWater
      ? 'water'
      : origIsRoad
        ? 'road'
        : origIsNoGo
          ? 'no-go'
          : 'non-residential'

    if (origExcluded) {
      const snapped = this.findNearestHabitablePoint(orig.x, orig.y, MAX_SNAP_RADIUS_METERS)
      if (snapped) {
        return this.analyzePointExact(
          snapped.point,
          criteria,
          dataCoverage,
          scaleMode,
          {
            originalPoint: point,
            distanceMeters: snapped.distanceMeters,
            reason: snapReason,
          },
        )
      }
    }

    const result = this.analyzePointExact(point, criteria, dataCoverage, scaleMode)
    // Safety net: never leave a click stranded on a dead 0 / Non-residential pin if any habitable cell exists
    if (result.isExcluded || result.score <= 0) {
      const snapped = this.findNearestHabitablePoint(orig.x, orig.y, MAX_SNAP_RADIUS_METERS)
      if (snapped) {
        return this.analyzePointExact(
          snapped.point,
          criteria,
          dataCoverage,
          scaleMode,
          {
            originalPoint: point,
            distanceMeters: snapped.distanceMeters,
            reason: snapReason,
          },
        )
      }
    }
    return result
  }

  private analyzePointExact(
    point: LatLng,
    criteria: Criterion[],
    dataCoverage: number,
    scaleMode: ScoreScaleMode,
    snappedFrom?: PointSnapInfo,
  ): PointAnalysis {
    const sf = this.spatialField
    const bounds = this.bounds
    if (!sf || !bounds || !this.poiGrids) {
      throw new Error('Spatial field not initialized')
    }

    const p = latLngToMeters(point, bounds, sf.metersPerDegreeLng)
    const rawCol = Math.floor(p.x / sf.cellSizeMeters)
    const rawRow = Math.floor(p.y / sf.cellSizeMeters)
    const inFieldBounds = rawCol >= 0 && rawCol < sf.cols && rawRow >= 0 && rawRow < sf.rows
    const col = clamp(rawCol, 0, sf.cols - 1)
    const row = clamp(rawRow, 0, sf.rows - 1)
    const cellIndex = row * sf.cols + col

    const criteriaById = Object.fromEntries(
      criteria.map((c) => [c.id, c]),
    ) as Record<CriterionId, Criterion>
    const groceriesCrit = criteriaById.groceries ?? INITIAL_CRITERIA[1]
    const centerCrit = criteriaById.center ?? INITIAL_CRITERIA[4]

    // Parks (exact parity with buildField's tiered perimeter EDT + scenic waterfront bonus)
    const nearestPark = this.findNearestParkWithPerimeter(p.x, p.y)
    const parkScore = clamp(
      sampleFieldBilinear(sf.factorScores.parks, sf.cols, sf.rows, sf.cellSizeMeters, p.x, p.y),
    )

    // Groceries & everyday walkability (exact parity with buildField's log-saturated KDEs)
    const foodGrid = this.foodStoreGrid ?? this.poiGrids.groceries
    const nearestGrocery = foodGrid.findNearest(p.x, p.y)
    const groceriesReach = groceriesCrit.thresholdKm * 1000
    let nearbyGroceries = 0
    foodGrid.forEachWithin(p.x, p.y, groceriesReach, (grocery) => {
      const dist = Math.hypot(p.x - grocery.x, p.y - grocery.y)
      if (dist <= groceriesReach) {
        nearbyGroceries += 1
      }
    })
    const groceryScore = clamp(
      sampleFieldBilinear(sf.factorScores.groceries, sf.cols, sf.rows, sf.cellSizeMeters, p.x, p.y),
    )

    // Noise (bilinear field sample guarantees <= 2pt map-vs-inspector parity; exact distances for detail)
    const nearestNightlife = this.poiGrids.noise.findNearest(p.x, p.y)
    const transportNoise = this.transportNoiseAtProjected(p.x, p.y)
    const noiseScore = clamp(
      sampleFieldBilinear(sf.factorScores.noise, sf.cols, sf.rows, sf.cellSizeMeters, p.x, p.y),
    )

    // Smooth sigmoidal Transit
    const nearestTransit = this.poiGrids.transit.findNearest(p.x, p.y)
    const transitScore =
      this.poisByCategory.transit.length > 0
        ? transitDistanceToScore(nearestTransit.distance)
        : 0.5

    // Polycentric Center access (50% CBD + 50% local walkable amenity hub)
    const centerDistMeters = Math.hypot(
      p.x - this.scoringCenterMeters.x,
      p.y - this.scoringCenterMeters.y,
    )
    const cbdScore = scoreByDistance(centerDistMeters / 1000, centerCrit)
    const centerScore =
      this.hasLocalHubEvidence && this.localHubScoreByCell
        ? clamp(
            0.5 * cbdScore +
              0.5 *
                sampleFieldBilinear(
                  this.localHubScoreByCell,
                  sf.cols,
                  sf.rows,
                  sf.cellSizeMeters,
                  p.x,
                  p.y,
                ),
          )
        : cbdScore

    // Severity-weighted Crime gated by jurisdiction coverage mask (bilinear field sample -> 100% map parity)
    const isCrimeCoveredAtPoint =
      sf.hasCrimeData &&
      (this.crimeCoveredMaskByCell ? this.crimeCoveredMaskByCell[cellIndex] === 1 : true)
    const crimeScore = isCrimeCoveredAtPoint
      ? clamp(
          sampleFieldBilinear(sf.factorScores.crime, sf.cols, sf.rows, sf.cellSizeMeters, p.x, p.y),
        )
      : 0.5

    // Registry (bilinear field sample -> 100% map parity)
    const registryScore = sf.hasRegistryData
      ? clamp(
          sampleFieldBilinear(
            sf.factorScores.registry,
            sf.cols,
            sf.rows,
            sf.cellSizeMeters,
            p.x,
            p.y,
          ),
        )
      : 0.5

    // Land & exclusion status (exact vector checks for hard exclusions; cell cap for scorable land so map & inspector agree)
    const landInfo = this.landCapAtProjected(p.x, p.y)
    const cellLandCap = sf.landScoreCapByCell[cellIndex]
    const vectorExclusion = this.vectorExclusionAtProjected(p.x, p.y)
    const isInsideBoundary =
      this.boundaryAreasProjected.length === 0 ||
      this.boundaryAreasProjected.some(
        (area) =>
          pointInPolygon(p.x, p.y, area.points) &&
          !area.holes.some((h) => pointInPolygon(p.x, p.y, h)),
      )
    const hasOverlayInclusion = Boolean(sf.overlayInclusionMaskByCell[cellIndex])
    const hasOverlayExclusion = Boolean(sf.overlayExclusionMaskByCell[cellIndex])
    const hasResidentialSignal = Boolean(sf.residentialCandidateMaskByCell[cellIndex])
    const isNoGo =
      Boolean(sf.noGoMaskByCell[cellIndex]) ||
      landInfo.isStrictPhysicalNoGo ||
      (!landInfo.isWater && landInfo.cap === 0 && !hasResidentialSignal)
    const isWater =
      landInfo.isWater ||
      Boolean(sf.waterMaskByCell[cellIndex]) ||
      vectorExclusion === 'water'
    const isRoad = vectorExclusion === 'road' || Boolean(sf.roadMaskByCell[cellIndex])
    const isAreaExcluded = vectorExclusion === 'area'
    const hasLandEvidence = this.hasHabitableLandInclusion
    const isOutsideCity = !inFieldBounds || !isInsideBoundary
    const isExcluded =
      isOutsideCity ||
      isWater ||
      isRoad ||
      isNoGo ||
      isAreaExcluded ||
      hasOverlayExclusion ||
      (hasLandEvidence && !hasOverlayInclusion && !hasResidentialSignal)
    const landCap = isExcluded ? 0 : cellLandCap

    // Compute exact normalized score consistent with the map field (including jurisdiction-gated crime + hazard multiplier)
    const activeCriteria = getActiveCriteria(criteria, isCrimeCoveredAtPoint, sf.hasRegistryData)
    const factorValueMap: Record<CriterionId, number> = {
      parks: parkScore,
      groceries: groceryScore,
      noise: noiseScore,
      transit: transitScore,
      center: centerScore,
      crime: crimeScore,
      registry: registryScore,
    }

    let cappedPointScore = landCap > 0 ? 0.5 : 0
    const totalWeight = activeCriteria.reduce((acc, c) => acc + c.weight, 0)
    const industrialMult = this.industrialMultiplierByCell
      ? clamp(
          sampleFieldBilinear(
            this.industrialMultiplierByCell,
            sf.cols,
            sf.rows,
            sf.cellSizeMeters,
            p.x,
            p.y,
          ),
          0.64,
          1,
        )
      : 1
    if (totalWeight > 0) {
      let weighted = 0
      for (let i = 0; i < activeCriteria.length; i += 1) {
        const c = activeCriteria[i]
        weighted += factorValueMap[c.id] * c.weight
      }
      const rawPointScore = weighted / totalWeight
      const hazardMult = computeHazardMultiplier(
        noiseScore,
        crimeScore,
        isCrimeCoveredAtPoint,
        industrialMult,
      )
      cappedPointScore = Math.min(rawPointScore * hazardMult, landCap)
    }
    const scoreRange = this.lastMaxScore - this.lastMinScore
    let score = 0
    if (!isExcluded) {
      if (
        totalWeight > 0 &&
        scaleMode === 'relative' &&
        this.lastHasMeaningfulEvidence &&
        scoreRange > 0.001
      ) {
        score = clamp(
          MIN_HABITABLE_RELATIVE_SCORE +
            clamp((cappedPointScore - this.lastMinScore) / scoreRange) *
              (1 - MIN_HABITABLE_RELATIVE_SCORE),
          MIN_HABITABLE_RELATIVE_SCORE,
          1,
        )
      } else {
        score = Math.max(MIN_HABITABLE_ABSOLUTE_SCORE, clamp(cappedPointScore))
      }
    }

    const landFactorScore = isExcluded
      ? 0
      : hasResidentialSignal
        ? landCap < 1
          ? Math.min(landCap, industrialMult)
          : clamp(0.88 * industrialMult)
        : hasLandEvidence
          ? Math.min(landCap, 0.5 * industrialMult)
          : clamp(0.65 * industrialMult)

    const landLevel = isWater
      ? 'water'
      : isRoad
        ? 'road'
        : isNoGo
          ? 'no-go'
          : isAreaExcluded || hasOverlayExclusion || isOutsideCity
            ? 'excluded'
            : hasResidentialSignal
              ? 'residential'
              : hasLandEvidence
                ? 'land'
                : 'unknown'

    const landSummaryText = isWater
      ? 'Water'
      : isRoad
        ? 'Roadway'
        : isNoGo
          ? 'Non-residential zone'
          : isOutsideCity
            ? 'Outside city bounds'
            : isAreaExcluded || hasOverlayExclusion
              ? 'Park or excluded zone'
              : hasResidentialSignal
                ? 'Residential signal'
                : hasLandEvidence
                  ? 'Land without residential signal'
                  : 'Land data unavailable'

    const noiseLevel = noiseScore >= 0.7 ? 'low' : noiseScore >= 0.45 ? 'moderate' : 'high'
    const crimeLevel = !isCrimeCoveredAtPoint
      ? 'unknown'
      : crimeScore >= 0.65
        ? 'low'
        : crimeScore >= 0.4
          ? 'moderate'
          : 'high'
    const registryLevel = !sf.hasRegistryData
      ? 'unknown'
      : registryScore >= 0.65
        ? 'low'
        : registryScore >= 0.4
          ? 'moderate'
          : 'high'

    const factors: FactorBreakdown[] = [
      {
        id: 'parks',
        label: 'Parks',
        score: toScore100(parkScore),
        detail: nearestPark.poi
          ? `${nearestPark.poi.name}, ${formatMetersEn(nearestPark.distance)}`
          : 'No parks mapped',
        summary: formatMetersEn(nearestPark.distance),
        metrics: {
          nearestName: nearestPark.poi?.name,
          distanceMeters: finiteOrNull(nearestPark.distance),
          hasData: this.poisByCategory.parks.length > 0,
        },
      },
      {
        id: 'groceries',
        label: 'Groceries',
        score: toScore100(groceryScore),
        detail: nearestGrocery.item
          ? `${nearestGrocery.item.poi.name}, ${formatMetersEn(nearestGrocery.distance)} (${nearbyGroceries} nearby)`
          : 'No stores mapped',
        summary:
          nearbyGroceries >= 5
            ? `${nearbyGroceries} stores nearby`
            : `${nearbyGroceries} nearby, ${formatMetersEn(nearestGrocery.distance)}`,
        metrics: {
          nearestName: nearestGrocery.item?.poi.name,
          distanceMeters: finiteOrNull(nearestGrocery.distance),
          nearbyCount: nearbyGroceries,
          hasData: this.poisByCategory.groceries.length > 0,
        },
      },
      {
        id: 'noise',
        label: 'Noise',
        score: toScore100(noiseScore),
        detail: `Traffic ${formatMetersEn(transportNoise.nearestMeters)}, nightlife ${formatMetersEn(nearestNightlife.distance)}`,
        summary: `Traffic ${formatMetersEn(transportNoise.nearestMeters)}`,
        metrics: {
          distanceMeters: finiteOrNull(transportNoise.nearestMeters),
          secondaryDistanceMeters: finiteOrNull(nearestNightlife.distance),
          hasData:
            this.noiseSegmentCount > 0 ||
            this.trafficSegmentCount > 0 ||
            this.noiseComplaintCount > 0 ||
            this.poisByCategory.noise.length > 0,
          level: noiseLevel,
        },
      },
      {
        id: 'transit',
        label: 'Transit',
        score: toScore100(transitScore),
        detail: nearestTransit.item
          ? `${nearestTransit.item.poi.name}, ${formatMetersEn(nearestTransit.distance)}`
          : 'No transit mapped',
        summary: formatMetersEn(nearestTransit.distance),
        metrics: {
          nearestName: nearestTransit.item?.poi.name,
          distanceMeters: finiteOrNull(nearestTransit.distance),
          hasData: this.poisByCategory.transit.length > 0,
        },
      },
      {
        id: 'center',
        label: 'Center',
        score: toScore100(centerScore),
        detail: formatMetersEn(centerDistMeters),
        summary: formatMetersEn(centerDistMeters),
        metrics: {
          distanceMeters: finiteOrNull(centerDistMeters),
          hasData: true,
        },
      },
      {
        id: 'crime',
        label: 'Crime',
        score: toScore100(crimeScore),
        detail: !sf.hasCrimeData
          ? 'No live crime data'
          : !isCrimeCoveredAtPoint
            ? 'Outside crime data coverage'
            : crimeLevel === 'low'
              ? 'Below city baseline'
              : crimeLevel === 'moderate'
                ? 'Near city baseline'
                : 'Above city baseline',
        metrics: {
          hasData: isCrimeCoveredAtPoint,
          distanceMeters: isCrimeCoveredAtPoint ? CRIME_RADIUS_METERS : null,
          level: crimeLevel,
        },
      },
      {
        id: 'registry',
        label: 'Registry',
        score: toScore100(registryScore),
        detail: !sf.hasRegistryData
          ? 'No local registry data'
          : registryLevel === 'low'
            ? 'Low risk baseline'
            : registryLevel === 'moderate'
              ? 'Moderate risk baseline'
              : 'Elevated risk baseline',
        metrics: {
          hasData: sf.hasRegistryData,
          distanceMeters: sf.hasRegistryData ? REGISTRY_RISK_RADIUS_METERS : null,
          level: registryLevel,
        },
      },
      {
        id: 'land',
        label: 'Land',
        score: toScore100(landFactorScore),
        detail: landSummaryText,
        summary: landSummaryText,
        metrics: {
          hasData: hasLandEvidence || hasResidentialSignal,
          level: landLevel,
        },
      },
    ]

    // Pick strongest & weakest ONLY from active data-backed criterion factors
    const activeIds = new Set(activeCriteria.map((c) => c.id))
    const scorableFactors = factors.filter(
      (f) => f.id !== 'land' && activeIds.has(f.id) && f.metrics.hasData,
    )
    const fallbackPool =
      scorableFactors.length > 0
        ? scorableFactors
        : factors.filter((f) => f.id !== 'land' && f.metrics.hasData)
    const sortedDrivers = [...(fallbackPool.length > 0 ? fallbackPool : factors)].sort(
      (a, b) => b.score - a.score,
    )
    const strongestFactor = sortedDrivers[0]
    const weakestFactor = sortedDrivers[sortedDrivers.length - 1]

    const riskScore = computeCompositeRisk(
      noiseScore,
      crimeScore,
      registryScore,
      landCap,
      industrialMult,
      isExcluded,
      isCrimeCoveredAtPoint,
      sf.hasRegistryData,
    )
    const opportunityScore = computeOpportunity(
      score,
      transitScore,
      groceryScore,
      riskScore,
      isExcluded,
    )

    const baseConfidence = clamp(
      dataCoverage * 0.72 +
        (landCap < 1 ? 0.1 : 0.18) +
        (isCrimeCoveredAtPoint ? 0.07 : 0) +
        (sf.hasRegistryData ? 0.03 : 0),
    )
    const landConfidence = isExcluded
      ? 0.9
      : hasResidentialSignal
        ? 1
        : hasLandEvidence
          ? 0.65
          : 0.45
    const confidence = clamp(Math.min(baseConfidence, 0.45 + landConfidence * 0.55))

    // Truthful verdict & tone (never falsely says "Needs caution" on a 90+ score neighborhood)
    let verdictTone: VerdictTone
    let thesis: string
    if (isWater) {
      verdictTone = 'unsuitable'
      thesis = 'Water body: not suitable for housing.'
    } else if (isExcluded) {
      verdictTone = 'unsuitable'
      thesis = 'Non-residential or excluded zone: not suitable for housing.'
    } else if (score >= 0.72 && riskScore < 0.48) {
      verdictTone = 'strong'
      thesis = 'Strong residential candidate with balanced amenities and manageable risk.'
    } else if (score >= 0.72) {
      verdictTone = 'balanced'
      thesis = 'Strong amenities and access; verify street-level noise or safety context.'
    } else if (score >= 0.55 && riskScore < 0.58) {
      verdictTone = 'balanced'
      thesis = 'Balanced neighborhood: compare exact street context against your priorities.'
    } else if (riskScore >= 0.65 || score < 0.38) {
      verdictTone = 'caution'
      thesis = 'Needs caution: elevated noise, risk, or limited daily amenities.'
    } else {
      verdictTone = 'balanced'
      thesis = 'Mixed suitability: check nearby streets and daily amenities in person.'
    }

    const { id: bandId, label } = bandForScore(score)

    const dataCompleteness: PointDataItem[] = [
      {
        id: 'land',
        label: 'Land',
        value: landSummaryText,
        tone: isExcluded ? 'bad' : hasResidentialSignal ? 'good' : 'warn',
        statusCode: landLevel,
      },
      {
        id: 'residential',
        label: 'Residential signal',
        value: hasResidentialSignal ? 'Present' : 'Not detected',
        tone: hasResidentialSignal ? 'good' : 'warn',
        statusCode: hasResidentialSignal ? 'present' : 'missing',
      },
      {
        id: 'crime',
        label: 'Crime',
        value: isCrimeCoveredAtPoint
          ? `Radius ${CRIME_RADIUS_METERS} m`
          : sf.hasCrimeData
            ? 'Outside coverage'
            : 'Not available',
        tone: isCrimeCoveredAtPoint ? 'good' : 'neutral',
        distanceMeters: isCrimeCoveredAtPoint ? CRIME_RADIUS_METERS : null,
        statusCode: isCrimeCoveredAtPoint ? 'live' : 'empty',
      },
      {
        id: 'registry',
        label: 'Registry',
        value: sf.hasRegistryData ? `Radius ${REGISTRY_RISK_RADIUS_METERS} m` : 'Not configured',
        tone: sf.hasRegistryData ? 'good' : 'neutral',
        distanceMeters: sf.hasRegistryData ? REGISTRY_RISK_RADIUS_METERS : null,
        statusCode: sf.hasRegistryData ? 'live' : 'empty',
      },
      {
        id: 'noise',
        label: 'Noise',
        value:
          this.noiseSegmentCount > 0 ||
          this.trafficSegmentCount > 0 ||
          this.poisByCategory.noise.length > 0
            ? `Traffic ${formatMetersEn(transportNoise.nearestMeters)}`
            : 'No sources',
        tone:
          this.noiseSegmentCount > 0 ||
          this.trafficSegmentCount > 0 ||
          this.poisByCategory.noise.length > 0
            ? 'good'
            : 'warn',
        distanceMeters: finiteOrNull(transportNoise.nearestMeters),
        statusCode:
          this.noiseSegmentCount > 0 || this.trafficSegmentCount > 0 ? 'live' : 'empty',
      },
      {
        id: 'amenities',
        label: 'Amenities',
        value: `${this.poisByCategory.parks.length}/${this.poisByCategory.groceries.length}/${this.poisByCategory.transit.length}`,
        tone:
          this.poisByCategory.parks.length > 0 &&
          this.poisByCategory.groceries.length > 0 &&
          this.poisByCategory.transit.length > 0
            ? 'good'
            : 'warn',
        counts: [
          this.poisByCategory.parks.length,
          this.poisByCategory.groceries.length,
          this.poisByCategory.transit.length,
        ],
        statusCode:
          this.poisByCategory.parks.length > 0 &&
          this.poisByCategory.groceries.length > 0 &&
          this.poisByCategory.transit.length > 0
            ? 'live'
            : 'partial',
      },
    ]

    return {
      point,
      score: toScore100(score),
      bandId,
      label,
      verdictTone,
      factors,
      dataCompleteness,
      strongestFactor,
      weakestFactor,
      riskScore: toScore100(riskScore),
      opportunityScore: toScore100(opportunityScore),
      confidence: toScore100(confidence),
      isWater,
      isExcluded,
      thesis,
      ...(snappedFrom ? { snappedFrom } : {}),
    }
  }

  getLastCriteria(): Criterion[] {
    return this.lastCriteria
  }

  getLastScores(): {
    scores: Float32Array | null
    riskScores: Float32Array | null
    opportunityScores: Float32Array | null
  } {
    return {
      scores: this.lastScores,
      riskScores: this.lastRiskScores,
      opportunityScores: this.lastOpportunityScores,
    }
  }
}
