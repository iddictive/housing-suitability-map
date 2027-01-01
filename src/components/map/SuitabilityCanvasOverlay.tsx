import { useEffect, useRef } from 'react'
import L from 'leaflet'
import type {
  LatLng as LeafletLatLng,
  LatLngBounds as LeafletLatLngBounds,
  Point as LeafletPoint,
  ZoomAnimEvent,
} from 'leaflet'
import { useMap } from 'react-leaflet'
import { colorForLayerValue } from '../../domain/colorScale'
import { METERS_PER_DEGREE_LAT } from '../../domain/config'
import type {
  BboxIndexedLine,
  BboxIndexedPolygon,
  LayerMode,
  MapBounds,
  MixedSuitabilityField,
  SuitabilityCanvasOverlayProps,
  ThemeMode,
} from '../../domain/types'

type ZoomAnimationMap = ReturnType<typeof useMap> & {
  _animatingZoom?: boolean
  _latLngToNewLayerPoint?: (
    latlng: L.LatLngExpression,
    zoom: number,
    center: ZoomAnimEvent['center'],
  ) => LeafletPoint
}

function isMapZoomAnimating(map: ZoomAnimationMap): boolean {
  return Boolean(map._animatingZoom)
}

const DEG_TO_RAD = Math.PI / 180
const MAX_SMOOTH_DIM = 1024
const AREA_CUTOUT_MIN_ZOOM = 10
const ROAD_CUTOUT_MIN_ZOOM = 13
const CANVAS_PAD_RATIO = 0.25

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function mercatorY(lat: number): number {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat))
  return Math.log(Math.tan(Math.PI / 4 + (clampedLat * DEG_TO_RAD) / 2))
}

function boundsIntersect(a: MapBounds, b: MapBounds): boolean {
  return a.west <= b.east && a.east >= b.west && a.south <= b.north && a.north >= b.south
}

/**
 * Separable premultiplied smoothing on the 2x upsampled offscreen canvas:
 * - Uses full [0.25, 0.5, 0.25] feathering on alpha so organic coverage edges stay silky smooth.
 * - Uses a tight [0.10, 0.80, 0.10] kernel on premultiplied RGB so narrow boulevard noise corridors
 *   stay crisp next to quiet blue/emerald residential side streets without re-smearing contrast.
 */
function smoothPremultipliedImageData(data: Uint8ClampedArray, width: number, height: number): void {
  const pixelCount = width * height
  const tmpRgb = new Float32Array(pixelCount * 4)
  const tmpAlpha = new Float32Array(pixelCount)

  // Horizontal pass
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width
    for (let x = 0; x < width; x += 1) {
      const xL = x > 0 ? x - 1 : x
      const xR = x < width - 1 ? x + 1 : x

      const iL = (rowOffset + xL) * 4
      const iC = (rowOffset + x) * 4
      const iR = (rowOffset + xR) * 4

      const aL = data[iL + 3]
      const aC = data[iC + 3]
      const aR = data[iR + 3]

      const outIdx = rowOffset + x
      const out = outIdx * 4
      const alphaSmooth = 0.25 * aL + 0.5 * aC + 0.25 * aR
      tmpAlpha[outIdx] = alphaSmooth

      const rgbWeight = 0.1 * aL + 0.8 * aC + 0.1 * aR
      if (rgbWeight <= 0.001) {
        tmpRgb[out] = 0
        tmpRgb[out + 1] = 0
        tmpRgb[out + 2] = 0
        tmpRgb[out + 3] = 0
        continue
      }

      tmpRgb[out] = 0.1 * data[iL] * aL + 0.8 * data[iC] * aC + 0.1 * data[iR] * aR
      tmpRgb[out + 1] = 0.1 * data[iL + 1] * aL + 0.8 * data[iC + 1] * aC + 0.1 * data[iR + 1] * aR
      tmpRgb[out + 2] = 0.1 * data[iL + 2] * aL + 0.8 * data[iC + 2] * aC + 0.1 * data[iR + 2] * aR
      tmpRgb[out + 3] = rgbWeight
    }
  }

  // Vertical pass back to unpremultiplied Uint8ClampedArray
  for (let y = 0; y < height; y += 1) {
    const yT = y > 0 ? y - 1 : y
    const yB = y < height - 1 ? y + 1 : y
    const rowT = yT * width
    const rowC = y * width
    const rowB = yB * width

    for (let x = 0; x < width; x += 1) {
      const idxT = rowT + x
      const idxC = rowC + x
      const idxB = rowB + x
      const iT = idxT * 4
      const iC = idxC * 4
      const iB = idxB * 4

      const aFinal = 0.25 * tmpAlpha[idxT] + 0.5 * tmpAlpha[idxC] + 0.25 * tmpAlpha[idxB]
      const out = iC

      if (aFinal <= 0.25) {
        data[out + 3] = 0
        continue
      }

      const rgbWeight = 0.1 * tmpRgb[iT + 3] + 0.8 * tmpRgb[iC + 3] + 0.1 * tmpRgb[iB + 3]
      if (rgbWeight > 0.001) {
        const invW = 1 / rgbWeight
        data[out] = Math.round((0.1 * tmpRgb[iT] + 0.8 * tmpRgb[iC] + 0.1 * tmpRgb[iB]) * invW)
        data[out + 1] = Math.round(
          (0.1 * tmpRgb[iT + 1] + 0.8 * tmpRgb[iC + 1] + 0.1 * tmpRgb[iB + 1]) * invW,
        )
        data[out + 2] = Math.round(
          (0.1 * tmpRgb[iT + 2] + 0.8 * tmpRgb[iC + 2] + 0.1 * tmpRgb[iB + 2]) * invW,
        )
      }
      data[out + 3] = Math.min(255, Math.round(aFinal))
    }
  }
}

/**
 * Rasterizes the field into an offscreen 2x smoothed RGBA canvas with continuous
 * coverageMask alpha and edge-bleeding so boundaries dissolve organically with zero
 * boxy cliffs or dark bilinear fringes.
 */
function rasterizeFieldToOffscreen(
  field: MixedSuitabilityField,
  mode: LayerMode,
  theme: ThemeMode,
  rawCanvas: HTMLCanvasElement,
  smoothCanvas: HTMLCanvasElement,
): boolean {
  const { cols, rows } = field
  if (cols <= 0 || rows <= 0) {
    smoothCanvas.width = 0
    smoothCanvas.height = 0
    return false
  }

  rawCanvas.width = cols
  rawCanvas.height = rows
  const rawCtx = rawCanvas.getContext('2d', { willReadFrequently: true })
  if (!rawCtx) {
    return false
  }

  const sourceValues =
    mode === 'risk'
      ? field.riskScores
      : mode === 'opportunity'
        ? field.opportunityScores
        : field.smoothedScores.length === cols * rows
          ? field.smoothedScores
          : field.scores

  const {
    coverageMask,
    waterMaskByCell,
    noGoMaskByCell,
    overlayExclusionMaskByCell,
    cityBoundaryMaskByCell,
  } = field

  const image = rawCtx.createImageData(cols, rows)
  const pixels = image.data
  const cellCount = cols * rows
  const hasWaterMask = waterMaskByCell.length === cellCount
  const hasNoGoMask = noGoMaskByCell.length === cellCount
  const hasExclusionMask = overlayExclusionMaskByCell.length === cellCount
  const hasBoundaryMask = cityBoundaryMaskByCell.length === cellCount

  const isMaskedCell = (idx: number): boolean =>
    (hasWaterMask && waterMaskByCell[idx] === 1) ||
    (hasNoGoMask && noGoMaskByCell[idx] === 1) ||
    (hasExclusionMask && overlayExclusionMaskByCell[idx] === 1) ||
    (hasBoundaryMask && cityBoundaryMaskByCell[idx] === 0)

  const lowAlphaFloor =
    mode === 'suitability'
      ? 1
      : mode === 'risk'
        ? theme === 'dark'
          ? 0.28
          : 0.5
        : theme === 'dark'
          ? 0.28
          : 0.48

  for (let row = 0; row < rows; row += 1) {
    const rowStart = row * cols
    for (let col = 0; col < cols; col += 1) {
      const idx = rowStart + col
      const coverage = clamp01(coverageMask[idx] ?? 0)
      const px = idx * 4

      if (coverage <= 0.002) {
        pixels[px + 3] = 0
        continue
      }

      let val = clamp01(sourceValues[idx] ?? 0)

      // Feathered halo cells outside solid residential area borrow neighbor neighborhood score
      // so edges dissolve smoothly in the neighborhood's true color rather than bleeding red/zero.
      if (isMaskedCell(idx)) {
        let weightedVal = 0
        let totalWeight = 0
        const rMin = row > 0 ? row - 1 : row
        const rMax = row < rows - 1 ? row + 1 : row
        const cMin = col > 0 ? col - 1 : col
        const cMax = col < cols - 1 ? col + 1 : col

        for (let nr = rMin; nr <= rMax; nr += 1) {
          const nRowStart = nr * cols
          for (let nc = cMin; nc <= cMax; nc += 1) {
            const nIdx = nRowStart + nc
            if (isMaskedCell(nIdx)) {
              continue
            }
            const nCov = coverageMask[nIdx] ?? 0
            if (nCov > 0.12) {
              weightedVal += clamp01(sourceValues[nIdx] ?? 0) * nCov
              totalWeight += nCov
            }
          }
        }

        if (totalWeight > 0) {
          val = weightedVal / totalWeight
        }
      }

      const [r, g, b] = colorForLayerValue(mode, val)
      const modeAlphaScale =
        mode === 'suitability'
          ? 1
          : lowAlphaFloor + (1 - lowAlphaFloor) * smoothstep(0.03, 0.36, val)

      pixels[px] = r
      pixels[px + 1] = g
      pixels[px + 2] = b
      pixels[px + 3] = Math.min(255, Math.round(coverage * modeAlphaScale * 255))
    }
  }

  // Dilate RGB into immediately adjacent transparent pixels (keeping alpha = 0)
  // so bilinear GPU texture sampling never blends black (0,0,0) into transparent borders.
  for (let row = 0; row < rows; row += 1) {
    const rowStart = row * cols
    for (let col = 0; col < cols; col += 1) {
      const idx = rowStart + col
      const px = idx * 4
      if (pixels[px + 3] > 0) {
        continue
      }

      let rSum = 0
      let gSum = 0
      let bSum = 0
      let count = 0

      if (col > 0 && pixels[px - 1] > 0) {
        rSum += pixels[px - 4]
        gSum += pixels[px - 3]
        bSum += pixels[px - 2]
        count += 1
      }
      if (col < cols - 1 && pixels[px + 7] > 0) {
        rSum += pixels[px + 4]
        gSum += pixels[px + 5]
        bSum += pixels[px + 6]
        count += 1
      }
      if (row > 0) {
        const up = px - cols * 4
        if (pixels[up + 3] > 0) {
          rSum += pixels[up]
          gSum += pixels[up + 1]
          bSum += pixels[up + 2]
          count += 1
        }
      }
      if (row < rows - 1) {
        const dn = px + cols * 4
        if (pixels[dn + 3] > 0) {
          rSum += pixels[dn]
          gSum += pixels[dn + 1]
          bSum += pixels[dn + 2]
          count += 1
        }
      }

      if (count > 0) {
        pixels[px] = Math.round(rSum / count)
        pixels[px + 1] = Math.round(gSum / count)
        pixels[px + 2] = Math.round(bSum / count)
      }
    }
  }

  rawCtx.putImageData(image, 0, 0)

  const scale = cols * 2 <= MAX_SMOOTH_DIM && rows * 2 <= MAX_SMOOTH_DIM ? 2 : 1
  const targetW = cols * scale
  const targetH = rows * scale
  smoothCanvas.width = targetW
  smoothCanvas.height = targetH

  const smoothCtx = smoothCanvas.getContext('2d', { willReadFrequently: true })
  if (!smoothCtx) {
    return false
  }

  smoothCtx.clearRect(0, 0, targetW, targetH)
  smoothCtx.imageSmoothingEnabled = true
  smoothCtx.imageSmoothingQuality = 'high'
  smoothCtx.drawImage(rawCanvas, 0, 0, targetW, targetH)

  if (scale === 2) {
    const upsampled = smoothCtx.getImageData(0, 0, targetW, targetH)
    smoothPremultipliedImageData(upsampled.data, targetW, targetH)
    smoothCtx.putImageData(upsampled, 0, 0)
  }

  return true
}

type ViewportProjection = {
  scaleX: number
  approxPxPerDegLat: number
  pxPerMeter: number
  viewBounds: MapBounds
  minFeaturePx: number
  toX: (lng: number) => number
  toY: (lat: number) => number
}

function traceRing(
  context: CanvasRenderingContext2D,
  ring: ReadonlyArray<{ lat: number; lng: number }>,
  toX: (lng: number) => number,
  toY: (lat: number) => number,
): void {
  for (let i = 0; i < ring.length; i += 1) {
    const pt = ring[i]
    const x = toX(pt.lng)
    const y = toY(pt.lat)
    if (i === 0) {
      context.moveTo(x, y)
    } else {
      context.lineTo(x, y)
    }
  }
  context.closePath()
}

/**
 * Traces a closed polygon with gentle deterministic edge undulation on long straight sides
 * and C1-smooth midpoint quadratic splines so non-residential cutouts dissolve organically
 * instead of looking like hard scissor-cut rectangles.
 */
function traceOrganicRing(
  context: CanvasRenderingContext2D,
  ring: ReadonlyArray<{ lat: number; lng: number }>,
  toX: (lng: number) => number,
  toY: (lat: number) => number,
  seed: number,
  waveScalePx: number,
): void {
  const n = ring.length
  if (n < 3) {
    return
  }

  const ptsX: number[] = []
  const ptsY: number[] = []

  for (let i = 0; i < n; i += 1) {
    const a = ring[i]
    const b = ring[(i + 1) % n]
    const ax = toX(a.lng)
    const ay = toY(a.lat)
    const bx = toX(b.lng)
    const by = toY(b.lat)

    ptsX.push(ax)
    ptsY.push(ay)

    const dx = bx - ax
    const dy = by - ay
    const segLen = Math.hypot(dx, dy)
    if (waveScalePx > 0.5 && segLen > 24) {
      const steps = Math.min(4, Math.max(1, Math.floor(segLen / 38)))
      const nx = -dy / segLen
      const ny = dx / segLen
      const amp = Math.min(waveScalePx, segLen * 0.14)
      for (let s = 1; s <= steps; s += 1) {
        const t = s / (steps + 1)
        const envelope = Math.sin(t * Math.PI)
        const phase = seed * 1.7 + i * 2.31 + s * 1.97
        const wave = (Math.sin(phase) * 0.65 + Math.cos(phase * 1.73 + seed) * 0.35) * amp * envelope
        ptsX.push(ax + dx * t + nx * wave)
        ptsY.push(ay + dy * t + ny * wave)
      }
    }
  }

  const m = ptsX.length
  if (m < 3) {
    return
  }

  const startMidX = (ptsX[m - 1] + ptsX[0]) * 0.5
  const startMidY = (ptsY[m - 1] + ptsY[0]) * 0.5
  context.moveTo(startMidX, startMidY)

  for (let i = 0; i < m; i += 1) {
    const next = (i + 1) % m
    const midX = (ptsX[i] + ptsX[next]) * 0.5
    const midY = (ptsY[i] + ptsY[next]) * 0.5
    context.quadraticCurveTo(ptsX[i], ptsY[i], midX, midY)
  }

  context.closePath()
}

function traceBboxPolygon(
  context: CanvasRenderingContext2D,
  area: BboxIndexedPolygon,
  toX: (lng: number) => number,
  toY: (lat: number) => number,
  organicWavePx = 0,
): void {
  if (area.points.length < 3) {
    return
  }

  context.beginPath()
  if (organicWavePx > 0) {
    const seed = (area.bbox.south * 131.7 + area.bbox.west * 97.3) % (Math.PI * 2)
    traceOrganicRing(context, area.points, toX, toY, seed, organicWavePx)
    const holes = area.holes
    if (holes && holes.length > 0) {
      for (let h = 0; h < holes.length; h += 1) {
        if (holes[h].length >= 3) {
          traceOrganicRing(context, holes[h], toX, toY, seed + h * 1.13, organicWavePx * 0.6)
        }
      }
    }
  } else {
    traceRing(context, area.points, toX, toY)
    const holes = area.holes
    if (holes && holes.length > 0) {
      for (let h = 0; h < holes.length; h += 1) {
        if (holes[h].length >= 3) {
          traceRing(context, holes[h], toX, toY)
        }
      }
    }
  }

  context.fill('evenodd')
}

function erasePolygonList(
  context: CanvasRenderingContext2D,
  areas: readonly BboxIndexedPolygon[],
  proj: ViewportProjection,
  organicWavePx = 0,
): void {
  for (let i = 0; i < areas.length; i += 1) {
    const area = areas[i]
    if (!boundsIntersect(area.bbox, proj.viewBounds)) {
      continue
    }
    const wPx = (area.bbox.east - area.bbox.west) * proj.scaleX
    const hPx = (area.bbox.north - area.bbox.south) * proj.approxPxPerDegLat
    if (wPx < proj.minFeaturePx && hPx < proj.minFeaturePx) {
      continue
    }
    traceBboxPolygon(context, area, proj.toX, proj.toY, organicWavePx)
  }
}

function eraseExclusionLines(
  context: CanvasRenderingContext2D,
  lines: readonly BboxIndexedLine[],
  kind: BboxIndexedLine['kind'],
  proj: ViewportProjection,
): void {
  if (lines.length === 0) {
    return
  }

  context.save()
  context.globalCompositeOperation = 'destination-out'
  context.strokeStyle = '#000000'
  context.lineCap = 'round'
  context.lineJoin = 'round'

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.kind !== kind || line.points.length < 2) {
      continue
    }
    if (!boundsIntersect(line.bbox, proj.viewBounds)) {
      continue
    }

    const strokeWidth = Math.max(1.2, line.bufferMeters * 2 * proj.pxPerMeter)
    if (strokeWidth < 0.8) {
      continue
    }

    context.lineWidth = strokeWidth
    context.beginPath()
    for (let p = 0; p < line.points.length; p += 1) {
      const pt = line.points[p]
      const x = proj.toX(pt.lng)
      const y = proj.toY(pt.lat)
      if (p === 0) {
        context.moveTo(x, y)
      } else {
        context.lineTo(x, y)
      }
    }
    context.stroke()
  }

  context.restore()
}

function drawVectorCutouts(
  context: CanvasRenderingContext2D,
  field: MixedSuitabilityField,
  paddedViewBounds: LeafletLatLngBounds,
  drawX: number,
  drawY: number,
  drawWidth: number,
  drawHeight: number,
  zoom: number,
  isInteracting: boolean,
): void {
  if (zoom < AREA_CUTOUT_MIN_ZOOM) {
    return
  }

  // Exact zero-allocation Web Mercator projection anchored to field bounds
  const lngSpan = field.east - field.west
  const mercNorth = mercatorY(field.north)
  const mercSouth = mercatorY(field.south)
  const mercSpan = mercNorth - mercSouth
  if (lngSpan <= 0 || mercSpan <= 0) {
    return
  }

  const scaleX = drawWidth / lngSpan
  const scaleY = drawHeight / mercSpan
  const padLat = (paddedViewBounds.getNorth() - paddedViewBounds.getSouth()) * 0.04
  const padLng = (paddedViewBounds.getEast() - paddedViewBounds.getWest()) * 0.04
  const latSpanDeg = field.north - field.south
  const approxPxPerDegLat = latSpanDeg > 0 ? drawHeight / latSpanDeg : 0

  const proj: ViewportProjection = {
    scaleX,
    approxPxPerDegLat,
    pxPerMeter: approxPxPerDegLat / METERS_PER_DEGREE_LAT,
    minFeaturePx: isInteracting ? 2.4 : 1.1,
    viewBounds: {
      south: paddedViewBounds.getSouth() - padLat,
      west: paddedViewBounds.getWest() - padLng,
      north: paddedViewBounds.getNorth() + padLat,
      east: paddedViewBounds.getEast() + padLng,
    },
    toX: (lng: number) => drawX + (lng - field.west) * scaleX,
    toY: (lat: number) => drawY + (mercNorth - mercatorY(lat)) * scaleY,
  }

  // 1a. Water & coastline cutouts: faithful shoreline with subtle smooth spline + 3px softness
  if (field.overlayExclusionAreas.length > 0) {
    context.save()
    context.globalCompositeOperation = 'destination-out'
    context.fillStyle = '#000000'
    if (!isInteracting) {
      context.shadowColor = 'rgba(0, 0, 0, 0.92)'
      context.shadowBlur = 3
    }
    erasePolygonList(context, field.overlayExclusionAreas, proj, 1.2)
    context.restore()
  }

  // 1b. Non-residential land zones (industrial, rail yards, airports, cemeteries, large parks):
  //     organic midpoint-spline curves + subtle edge undulation + velvety feathered dissolve
  //     so non-residential boundaries never look like sharp scissor-cut polygons.
  if (field.noGoOverlayAreas.length > 0) {
    context.save()
    context.globalCompositeOperation = 'destination-out'
    context.fillStyle = 'rgba(0, 0, 0, 0.92)'
    if (!isInteracting) {
      const featherPx = Math.min(14, Math.max(7, (zoom - 8.5) * 1.8))
      context.shadowColor = 'rgba(0, 0, 0, 0.92)'
      context.shadowBlur = featherPx
    }
    const wavePx = Math.min(8, Math.max(3.5, (zoom - 9.5) * 1.35))
    erasePolygonList(context, field.noGoOverlayAreas, proj, wavePx)
    context.restore()
  }

  // 2. Vector water line cutouts
  eraseExclusionLines(context, field.overlayExclusionLines, 'water', proj)

  // 3. Softly feathered expressway cutouts when zoomed into street detail
  if (!isInteracting && zoom >= ROAD_CUTOUT_MIN_ZOOM) {
    context.save()
    context.globalAlpha = 0.8
    context.shadowColor = 'rgba(0, 0, 0, 0.85)'
    context.shadowBlur = 4
    eraseExclusionLines(context, field.overlayExclusionLines, 'road', proj)
    context.restore()
  }
}

type CanvasRenderState = {
  pixelWidth: number
  pixelHeight: number
  cssWidth: number
  cssHeight: number
  drawnTopLeftLatLng: LeafletLatLng | null
  drawnZoom: number | null
  lastSettledKey: string
}

function renderPaddedOverlayCanvas(
  map: ReturnType<typeof useMap>,
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
  state: CanvasRenderState,
  activeField: MixedSuitabilityField | null,
  smoothOffscreen: HTMLCanvasElement | null,
  hasOffscreen: boolean,
  rasterVersion: number,
  isInteracting: boolean,
): void {
  const size = map.getSize()
  if (size.x <= 0 || size.y <= 0) {
    return
  }

  const zoom = map.getZoom()
  const center = map.getCenter()
  const settledKey = isInteracting
    ? ''
    : `${zoom.toFixed(4)}:${center.lat.toFixed(6)}:${center.lng.toFixed(6)}:${size.x}x${size.y}:${rasterVersion}`

  if (!isInteracting && settledKey === state.lastSettledKey && state.drawnZoom === zoom) {
    return
  }

  const padX = Math.round(size.x * CANVAS_PAD_RATIO)
  const padY = Math.round(size.y * CANVAS_PAD_RATIO)
  const cssWidth = size.x + padX * 2
  const cssHeight = size.y + padY * 2
  const deviceScale = Math.min(window.devicePixelRatio || 1, 2)
  const nextPixelWidth = Math.round(cssWidth * deviceScale)
  const nextPixelHeight = Math.round(cssHeight * deviceScale)

  if (state.pixelWidth !== nextPixelWidth || state.pixelHeight !== nextPixelHeight) {
    state.pixelWidth = nextPixelWidth
    state.pixelHeight = nextPixelHeight
    canvas.width = nextPixelWidth
    canvas.height = nextPixelHeight
  }

  if (state.cssWidth !== cssWidth || state.cssHeight !== cssHeight) {
    state.cssWidth = cssWidth
    state.cssHeight = cssHeight
    canvas.style.width = `${cssWidth}px`
    canvas.style.height = `${cssHeight}px`
  }

  const topLeftLayerPt = map.containerPointToLayerPoint([-padX, -padY])
  const topLeftLatLng = map.layerPointToLatLng(topLeftLayerPt)
  const pixelOrigin = map.getPixelOrigin()
  const topLeftWorldX = topLeftLayerPt.x + pixelOrigin.x
  const topLeftWorldY = topLeftLayerPt.y + pixelOrigin.y

  state.drawnTopLeftLatLng = topLeftLatLng
  state.drawnZoom = zoom
  state.lastSettledKey = settledKey

  // Anchor canvas in layer space at scale = 1 (sub-pixel lockstep via DomUtil.setTransform)
  L.DomUtil.setTransform(canvas, topLeftLayerPt, 1)

  context.setTransform(deviceScale, 0, 0, deviceScale, 0, 0)
  context.clearRect(0, 0, cssWidth, cssHeight)

  if (!activeField || !hasOffscreen || !smoothOffscreen || smoothOffscreen.width === 0) {
    return
  }

  const nwWorld = map.project([activeField.north, activeField.west], zoom)
  const seWorld = map.project([activeField.south, activeField.east], zoom)
  const drawX = nwWorld.x - topLeftWorldX
  const drawY = nwWorld.y - topLeftWorldY
  const drawWidth = seWorld.x - nwWorld.x
  const drawHeight = seWorld.y - nwWorld.y

  if (drawWidth <= 0 || drawHeight <= 0) {
    return
  }

  // Skip drawing if field lies completely outside the padded canvas buffer
  if (drawX + drawWidth < 0 || drawY + drawHeight < 0 || drawX > cssWidth || drawY > cssHeight) {
    return
  }

  context.globalCompositeOperation = 'source-over'
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = isInteracting ? 'low' : 'high'
  context.drawImage(smoothOffscreen, drawX, drawY, drawWidth, drawHeight)

  const paddedBounds = map.getBounds().pad(CANVAS_PAD_RATIO + 0.05)
  drawVectorCutouts(
    context,
    activeField,
    paddedBounds,
    drawX,
    drawY,
    drawWidth,
    drawHeight,
    zoom,
    isInteracting,
  )
}

export function SuitabilityCanvasOverlay({
  field,
  mode,
  opacity,
  visible,
  theme,
}: SuitabilityCanvasOverlayProps) {
  const map = useMap()

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rawOffscreenRef = useRef<HTMLCanvasElement | null>(null)
  const smoothOffscreenRef = useRef<HTMLCanvasElement | null>(null)
  const hasOffscreenRef = useRef(false)
  const rasterVersionRef = useRef(0)

  const fieldRef = useRef<MixedSuitabilityField | null>(field)
  const visibleRef = useRef<boolean>(visible)
  const drawSchedulerRef = useRef<(() => void) | null>(null)

  // Mount persistent canvas and Leaflet event listeners ONCE per map instance
  useEffect(() => {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    const pane = map.getPanes().overlayPane

    if (!context || !pane) {
      return undefined
    }

    canvas.className = 'suitability-canvas leaflet-zoom-animated'
    canvas.style.position = 'absolute'
    canvas.style.top = '0'
    canvas.style.left = '0'
    canvas.style.pointerEvents = 'none'
    canvas.style.transformOrigin = '0 0'
    canvas.style.willChange = 'transform'
    pane.append(canvas)

    canvasRef.current = canvas
    rawOffscreenRef.current = document.createElement('canvas')
    smoothOffscreenRef.current = document.createElement('canvas')

    const renderState: CanvasRenderState = {
      pixelWidth: 0,
      pixelHeight: 0,
      cssWidth: 0,
      cssHeight: 0,
      drawnTopLeftLatLng: null,
      drawnZoom: null,
      lastSettledKey: '',
    }

    let frameId = 0
    let isInteracting = false
    const animatedMap = map as ZoomAnimationMap

    const cancelPendingFrame = () => {
      if (frameId) {
        window.cancelAnimationFrame(frameId)
        frameId = 0
      }
    }

    const drawNow = (interactiveMode: boolean) => {
      if (isMapZoomAnimating(animatedMap) || !visibleRef.current) {
        return
      }
      renderPaddedOverlayCanvas(
        map,
        canvas,
        context,
        renderState,
        fieldRef.current,
        smoothOffscreenRef.current,
        hasOffscreenRef.current,
        rasterVersionRef.current,
        interactiveMode,
      )
    }

    const scheduleDraw = () => {
      if (frameId) {
        return
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = 0
        drawNow(isInteracting)
      })
    }

    drawSchedulerRef.current = scheduleDraw

    // Synchronous 0ms GPU transform sync on EVERY zoom/move frame (100% lockstep with flyTo & pan)
    const syncTransform = () => {
      if (isMapZoomAnimating(animatedMap) || !visibleRef.current) {
        return
      }
      const { drawnTopLeftLatLng, drawnZoom, cssWidth, cssHeight } = renderState
      if (!drawnTopLeftLatLng || drawnZoom === null) {
        return
      }

      const currentZoom = map.getZoom()
      const scale = map.getZoomScale(currentZoom, drawnZoom)
      const pos = map.project(drawnTopLeftLatLng, currentZoom).subtract(map.getPixelOrigin())
      L.DomUtil.setTransform(canvas, pos, scale)

      // If a huge pan or cross-city zoom-out arc moves past our 25% buffer while field is in view,
      // re-anchor synchronously in the same frame so edges stay covered with zero lag
      const activeField = fieldRef.current
      if (!activeField || !hasOffscreenRef.current) {
        return
      }
      const size = map.getSize()
      const topLeftContainer = map.layerPointToContainerPoint(pos)
      const uncovered =
        topLeftContainer.x > 4 ||
        topLeftContainer.y > 4 ||
        topLeftContainer.x + cssWidth * scale < size.x - 4 ||
        topLeftContainer.y + cssHeight * scale < size.y - 4

      if (uncovered) {
        const viewBounds = map.getBounds()
        const fieldVisible =
          activeField.west <= viewBounds.getEast() &&
          activeField.east >= viewBounds.getWest() &&
          activeField.south <= viewBounds.getNorth() &&
          activeField.north >= viewBounds.getSouth()
        if (fieldVisible) {
          cancelPendingFrame()
          drawNow(true)
        }
      }
    }

    const handleMoveStart = () => {
      isInteracting = true
    }

    // CSS wheel/button zoom animation lockstep via _latLngToNewLayerPoint
    // Guard with map._animatingZoom because Leaflet can synchronously finish zoomend inside an earlier zoomanim listener
    const handleZoomAnimation = (event: ZoomAnimEvent) => {
      const { drawnTopLeftLatLng, drawnZoom } = renderState
      if (
        !isMapZoomAnimating(animatedMap) ||
        !drawnTopLeftLatLng ||
        drawnZoom === null ||
        typeof animatedMap._latLngToNewLayerPoint !== 'function'
      ) {
        return
      }
      isInteracting = true
      cancelPendingFrame()
      const scale = map.getZoomScale(event.zoom, drawnZoom)
      const pos = animatedMap._latLngToNewLayerPoint(drawnTopLeftLatLng, event.zoom, event.center)
      L.DomUtil.setTransform(canvas, pos, scale)
    }

    // Settled full-resolution synchronous redraw (resets scale = 1 & anchor with zero 1-frame flash)
    const handleViewSettled = () => {
      isInteracting = false
      cancelPendingFrame()
      drawNow(false)
    }

    const handleViewResetOrResize = () => {
      isInteracting = false
      renderState.lastSettledKey = ''
      cancelPendingFrame()
      drawNow(false)
    }

    map.on('movestart', handleMoveStart)
    map.on('zoom', syncTransform)
    map.on('move', syncTransform)
    map.on('zoomanim', handleZoomAnimation)
    map.on('moveend zoomend', handleViewSettled)
    map.on('viewreset resize', handleViewResetOrResize)

    // Initial draw if offscreen raster was already prepared
    scheduleDraw()

    return () => {
      cancelPendingFrame()
      drawSchedulerRef.current = null
      map.off('movestart', handleMoveStart)
      map.off('zoom', syncTransform)
      map.off('move', syncTransform)
      map.off('zoomanim', handleZoomAnimation)
      map.off('moveend zoomend', handleViewSettled)
      map.off('viewreset resize', handleViewResetOrResize)
      canvas.remove()
      canvasRef.current = null
      rawOffscreenRef.current = null
      smoothOffscreenRef.current = null
      hasOffscreenRef.current = false
    }
  }, [map])

  // Rebuild offscreen raster ONLY when field, mode, or theme changes (never on opacity drag!)
  useEffect(() => {
    fieldRef.current = field
    rasterVersionRef.current += 1

    const rawOffscreen = rawOffscreenRef.current
    const smoothOffscreen = smoothOffscreenRef.current

    if (!field || !rawOffscreen || !smoothOffscreen) {
      hasOffscreenRef.current = false
      drawSchedulerRef.current?.()
      return
    }

    hasOffscreenRef.current = rasterizeFieldToOffscreen(
      field,
      mode,
      theme,
      rawOffscreen,
      smoothOffscreen,
    )
    drawSchedulerRef.current?.()
  }, [field, mode, theme])

  // 0ms compositor-only opacity update (never re-rasterizes or recreates canvas)
  // Dark basemap gets a subtle +8% perceived-luminance compensation (0.52 -> ~0.56 feel)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) {
      return
    }
    const clampedOpacity = clamp01(Number.isFinite(opacity) ? opacity : 0)
    const effectiveOpacity =
      theme === 'dark' ? Math.min(0.88, clampedOpacity * 1.08) : clampedOpacity
    canvas.style.opacity = visible ? String(effectiveOpacity) : '0'
    canvas.style.visibility = visible && clampedOpacity > 0 ? 'visible' : 'hidden'
  }, [opacity, theme, visible])

  // Trigger a single draw when visibility turns back on (in case map moved while hidden)
  useEffect(() => {
    const wasVisible = visibleRef.current
    visibleRef.current = visible
    if (visible && !wasVisible) {
      drawSchedulerRef.current?.()
    }
  }, [visible])

  return null
}
