import { useEffect, useRef } from 'react'
import L from 'leaflet'
import type {
  LatLng as LeafletLatLng,
  Map as LeafletMap,
  Point as LeafletPoint,
  ZoomAnimEvent,
} from 'leaflet'
import { useMap } from 'react-leaflet'
import type { MapBounds, PolygonArea, ThemeMode } from '../../domain/types'

export type RegionScanOverlayProps = {
  active: boolean
  bounds: MapBounds
  boundaryAreas?: PolygonArea[]
  isCustomSelection?: boolean
  theme: ThemeMode
}

type AnimatedLeafletMap = LeafletMap & {
  _latLngToNewLayerPoint?: (
    latlng: L.LatLngExpression,
    zoom: number,
    center: ZoomAnimEvent['center'],
  ) => LeafletPoint
}

const DEG_TO_RAD = Math.PI / 180
const MASK_DIM = 192
const SCAN_CYCLE_MS = 2100
const BREATH_CYCLE_MS = 2600
const FADE_OUT_MS = 250
const GRID_SPACING_PX = 18

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function mercatorY(lat: number): number {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat))
  return Math.log(Math.tan(Math.PI / 4 + (clampedLat * DEG_TO_RAD) / 2))
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** Fast separable 1D box blur on alpha channel for soft feathered polygon edges. */
function blurAlphaChannel(data: Uint8ClampedArray, size: number, radius: number): void {
  const tmp = new Float32Array(size * size)
  const windowSize = radius * 2 + 1

  for (let y = 0; y < size; y += 1) {
    const row = y * size
    let sum = 0
    for (let dx = -radius; dx <= radius; dx += 1) {
      const sx = Math.max(0, Math.min(size - 1, dx))
      sum += data[(row + sx) * 4 + 3]
    }
    for (let x = 0; x < size; x += 1) {
      tmp[row + x] = sum / windowSize
      const removeX = Math.max(0, x - radius)
      const addX = Math.min(size - 1, x + radius + 1)
      sum += data[(row + addX) * 4 + 3] - data[(row + removeX) * 4 + 3]
    }
  }

  for (let x = 0; x < size; x += 1) {
    let sum = 0
    for (let dy = -radius; dy <= radius; dy += 1) {
      const sy = Math.max(0, Math.min(size - 1, dy))
      sum += tmp[sy * size + x]
    }
    for (let y = 0; y < size; y += 1) {
      data[(y * size + x) * 4 + 3] = Math.min(255, Math.round(sum / windowSize))
      const removeY = Math.max(0, y - radius)
      const addY = Math.min(size - 1, y + radius + 1)
      sum += tmp[addY * size + x] - tmp[removeY * size + x]
    }
  }
}

function makeOrganicFadeSampler(bounds: MapBounds): (x: number, y: number) => number {
  const seed1 = (bounds.south * 137.3 + bounds.west * 89.7) % (Math.PI * 2)
  const seed2 = (bounds.north * 193.1 + bounds.east * 53.9) % (Math.PI * 2)
  const seed3 = (bounds.south * 61.7 - bounds.east * 113.3) % (Math.PI * 2)
  const half = MASK_DIM * 0.5

  return (x: number, y: number): number => {
    const u = (x + 0.5 - half) / half
    const v = (y + 0.5 - half) / half
    const rSuper = Math.pow(Math.pow(Math.abs(u), 2.6) + Math.pow(Math.abs(v), 2.6), 1 / 2.6)
    const theta = Math.atan2(v, u)
    const wobble =
      0.03 * Math.sin(2 * theta + seed1) +
      0.02 * Math.cos(3 * theta + seed2) +
      0.012 * Math.sin(5 * theta + seed3)
    return 1 - smoothstep(0.68, 0.92, rSuper + wobble)
  }
}

/**
 * Pre-bakes a soft organic alpha mask onto an offscreen 192x192 canvas:
 * - When `boundaryAreas` are provided, rasterizes + feathers real municipal/neighborhood polygons
 *   (and multiplies by the curved superellipse contour when `isCustomSelection` is true so polygons
 *   extending past the drawn box dissolve organically with zero straight edges).
 * - Otherwise uses the exact deterministic multi-harmonic superellipse silhouette from `scoring.ts`
 *   so zero hard 90-degree rectangular borders ever appear.
 */
function buildOrganicMaskCanvas(
  bounds: MapBounds,
  boundaryAreas: readonly PolygonArea[] | undefined,
  isCustomSelection: boolean,
  targetCanvas: HTMLCanvasElement,
): void {
  targetCanvas.width = MASK_DIM
  targetCanvas.height = MASK_DIM
  const ctx = targetCanvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) {
    return
  }

  ctx.clearRect(0, 0, MASK_DIM, MASK_DIM)
  const organicFade = makeOrganicFadeSampler(bounds)

  if (boundaryAreas && boundaryAreas.length > 0) {
    const lngSpan = Math.max(1e-6, bounds.east - bounds.west)
    const mercNorth = mercatorY(bounds.north)
    const mercSouth = mercatorY(bounds.south)
    const mercSpan = Math.max(1e-6, mercNorth - mercSouth)

    const toX = (lng: number) => ((lng - bounds.west) / lngSpan) * MASK_DIM
    const toY = (lat: number) => ((mercNorth - mercatorY(lat)) / mercSpan) * MASK_DIM

    ctx.fillStyle = '#ffffff'
    for (let a = 0; a < boundaryAreas.length; a += 1) {
      const area = boundaryAreas[a]
      if (area.points.length < 3) {
        continue
      }
      ctx.beginPath()
      for (let i = 0; i < area.points.length; i += 1) {
        const pt = area.points[i]
        if (i === 0) ctx.moveTo(toX(pt.lng), toY(pt.lat))
        else ctx.lineTo(toX(pt.lng), toY(pt.lat))
      }
      ctx.closePath()
      if (area.holes) {
        for (let h = 0; h < area.holes.length; h += 1) {
          const hole = area.holes[h]
          if (hole.length < 3) continue
          for (let i = 0; i < hole.length; i += 1) {
            const pt = hole[i]
            if (i === 0) ctx.moveTo(toX(pt.lng), toY(pt.lat))
            else ctx.lineTo(toX(pt.lng), toY(pt.lat))
          }
          ctx.closePath()
        }
      }
      ctx.fill('evenodd')
    }

    const img = ctx.getImageData(0, 0, MASK_DIM, MASK_DIM)
    // Two gentle separable blur passes produce a smooth Gaussian feather along municipal edges
    blurAlphaChannel(img.data, MASK_DIM, 4)
    blurAlphaChannel(img.data, MASK_DIM, 3)

    // For custom selections, intersect with the curved superellipse contour (zero straight edges
    // when municipal polygons extend past the drawn bounds); presets keep their true perimeter.
    const edgeMargin = 6
    for (let y = 0; y < MASK_DIM; y += 1) {
      const fy = smoothstep(0, edgeMargin, Math.min(y, MASK_DIM - 1 - y))
      const row = y * MASK_DIM
      for (let x = 0; x < MASK_DIM; x += 1) {
        const px = (row + x) * 4
        if (img.data[px + 3] > 0) {
          const outerFade = isCustomSelection
            ? organicFade(x, y)
            : Math.min(smoothstep(0, edgeMargin, Math.min(x, MASK_DIM - 1 - x)), fy)
          img.data[px] = 255
          img.data[px + 1] = 255
          img.data[px + 2] = 255
          img.data[px + 3] = Math.round(img.data[px + 3] * outerFade)
        }
      }
    }
    ctx.putImageData(img, 0, 0)
    return
  }

  // Deterministic multi-harmonic curved superellipse matching scoring.ts `makeOrganicContourFade`
  const img = ctx.createImageData(MASK_DIM, MASK_DIM)
  const pixels = img.data

  for (let y = 0; y < MASK_DIM; y += 1) {
    const row = y * MASK_DIM
    for (let x = 0; x < MASK_DIM; x += 1) {
      const alpha = organicFade(x, y)
      const px = (row + x) * 4
      if (alpha > 0.002) {
        pixels[px] = 255
        pixels[px + 1] = 255
        pixels[px + 2] = 255
        pixels[px + 3] = Math.round(alpha * 255)
      }
    }
  }

  ctx.putImageData(img, 0, 0)
}

type ScanFrameParams = {
  context: CanvasRenderingContext2D
  maskCanvas: HTMLCanvasElement
  cssWidth: number
  cssHeight: number
  rx: number
  ry: number
  rw: number
  rh: number
  elapsedMs: number
  theme: ThemeMode
  reducedMotion: boolean
}

function drawMicroGridDots(
  context: CanvasRenderingContext2D,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  cssWidth: number,
  cssHeight: number,
  sweepPos: number,
  isDark: boolean,
): void {
  const minX = Math.max(0, Math.floor(rx / GRID_SPACING_PX) * GRID_SPACING_PX)
  const maxX = Math.min(cssWidth, rx + rw)
  const minY = Math.max(0, Math.floor(ry / GRID_SPACING_PX) * GRID_SPACING_PX)
  const maxY = Math.min(cssHeight, ry + rh)

  if (maxX <= minX || maxY <= minY) {
    return
  }

  // Batch illuminated micro-grid dots into 3 opacity buckets (3 fill calls total -> <0.15ms/frame)
  const buckets: [number[], number[], number[]] = [[], [], []]
  const invRw = 1 / Math.max(1, rw)
  const invRh = 1 / Math.max(1, rh)

  for (let gy = minY; gy <= maxY; gy += GRID_SPACING_PX) {
    const ny = (gy - ry) * invRh
    for (let gx = minX; gx <= maxX; gx += GRID_SPACING_PX) {
      const nx = (gx - rx) * invRw
      const diag = nx * 0.58 + ny * 0.42
      const delta = diag - sweepPos
      if (delta < -0.22 || delta > 0.1) {
        continue
      }
      const sigma = delta < 0 ? 0.068 : 0.032
      const glow = Math.exp(-(delta * delta) / (2 * sigma * sigma))
      if (glow < 0.08) {
        continue
      }
      const bucketIndex = glow > 0.65 ? 2 : glow > 0.32 ? 1 : 0
      buckets[bucketIndex].push(gx, gy)
    }
  }

  const dotRgb = isDark ? '146, 240, 200' : '16, 128, 92'
  const alphas = isDark ? [0.16, 0.36, 0.64] : [0.13, 0.28, 0.5]
  const radii = [0.95, 1.05, 1.25]

  for (let b = 0; b < 3; b += 1) {
    const coords = buckets[b]
    if (coords.length === 0) {
      continue
    }
    const r = radii[b]
    context.fillStyle = `rgba(${dotRgb}, ${alphas[b]})`
    context.beginPath()
    for (let i = 0; i < coords.length; i += 2) {
      const cx = coords[i]
      const cy = coords[i + 1]
      context.moveTo(cx + r, cy)
      context.arc(cx, cy, r, 0, Math.PI * 2)
    }
    context.fill()
  }
}

function paintScanFrame({
  context,
  maskCanvas,
  cssWidth,
  cssHeight,
  rx,
  ry,
  rw,
  rh,
  elapsedMs,
  theme,
  reducedMotion,
}: ScanFrameParams): void {
  context.clearRect(0, 0, cssWidth, cssHeight)

  if (rw <= 2 || rh <= 2) {
    return
  }
  if (rx + rw < 0 || ry + rh < 0 || rx > cssWidth || ry > cssHeight) {
    return
  }

  const isDark = theme === 'dark'
  const baseRgb = isDark ? '42, 184, 124' : '20, 154, 108'
  const crestRgb = isDark ? '138, 242, 202' : '14, 124, 88'

  context.globalCompositeOperation = 'source-over'

  // 1. Subtle breathing atmospheric wash inside the organic area
  const breath = reducedMotion
    ? 0.5
    : 0.5 - 0.5 * Math.cos((elapsedMs / BREATH_CYCLE_MS) * Math.PI * 2)
  const washAlpha = isDark ? 0.08 + 0.05 * breath : 0.07 + 0.04 * breath
  context.fillStyle = `rgba(${baseRgb}, ${washAlpha.toFixed(4)})`
  context.fillRect(rx, ry, rw, rh)

  if (!reducedMotion) {
    // 2. Silky diagonal Gaussian scan sweep band (~2.1s smooth cycle)
    const phase = (elapsedMs % SCAN_CYCLE_MS) / SCAN_CYCLE_MS
    const sweepPos = -0.26 + phase * 1.52

    const grad = context.createLinearGradient(rx, ry, rx + rw, ry + rh)
    const addStop = (offset: number, rgba: string) => {
      grad.addColorStop(clamp01(offset), rgba)
    }

    const trailAlpha = isDark ? 0.1 : 0.08
    const bodyAlpha = isDark ? 0.2 : 0.15
    const crestAlpha = isDark ? 0.3 : 0.23
    const leadAlpha = isDark ? 0.09 : 0.07

    addStop(sweepPos - 0.24, `rgba(${baseRgb}, 0)`)
    addStop(sweepPos - 0.11, `rgba(${baseRgb}, ${trailAlpha})`)
    addStop(sweepPos - 0.03, `rgba(${baseRgb}, ${bodyAlpha})`)
    addStop(sweepPos, `rgba(${crestRgb}, ${crestAlpha})`)
    addStop(sweepPos + 0.04, `rgba(${baseRgb}, ${leadAlpha})`)
    addStop(sweepPos + 0.1, `rgba(${baseRgb}, 0)`)

    context.fillStyle = grad
    context.fillRect(rx, ry, rw, rh)

    // 3. Delicate spatial micro-grid dots illuminated strictly inside the passing sweep wave
    drawMicroGridDots(context, rx, ry, rw, rh, cssWidth, cssHeight, sweepPos, isDark)
  }

  // 4. Feather everything strictly inside the organic municipal/superellipse mask
  context.globalCompositeOperation = 'destination-in'
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.drawImage(maskCanvas, rx, ry, rw, rh)
  context.globalCompositeOperation = 'source-over'
}

type ScanRuntime = {
  canvas: HTMLCanvasElement
  context: CanvasRenderingContext2D
  maskCanvas: HTMLCanvasElement
  rafId: number
  fadeInRafId: number
  fadeTimerId: number
  isFadingOut: boolean
  startTime: number
  isZoomAnimating: boolean
  drawnZoom: number
  drawnTopLeftLatLng: LeafletLatLng
  cssWidth: number
  cssHeight: number
  pixelWidth: number
  pixelHeight: number
  rx: number
  ry: number
  rw: number
  rh: number
  cleanupListeners: () => void
}

function updateProjectedRect(
  map: LeafletMap,
  bounds: MapBounds,
  runtime: ScanRuntime,
  topLeft: LeafletPoint,
  zoom: number,
): void {
  const pixelOrigin = map.getPixelOrigin()
  const nw = map.project([bounds.north, bounds.west], zoom)
  const se = map.project([bounds.south, bounds.east], zoom)
  runtime.rx = nw.x - (topLeft.x + pixelOrigin.x)
  runtime.ry = nw.y - (topLeft.y + pixelOrigin.y)
  runtime.rw = se.x - nw.x
  runtime.rh = se.y - nw.y
}

function teardownScanRuntime(runtime: ScanRuntime): void {
  if (runtime.rafId) {
    window.cancelAnimationFrame(runtime.rafId)
  }
  if (runtime.fadeInRafId) {
    window.cancelAnimationFrame(runtime.fadeInRafId)
  }
  if (runtime.fadeTimerId) {
    window.clearTimeout(runtime.fadeTimerId)
  }
  runtime.cleanupListeners()
  runtime.canvas.remove()
}

function mountScanRuntime(
  map: LeafletMap,
  propsRef: React.MutableRefObject<{
    bounds: MapBounds
    boundaryAreas?: PolygonArea[]
    isCustomSelection: boolean
    theme: ThemeMode
  }>,
  runtimeRef: React.MutableRefObject<ScanRuntime | null>,
): ScanRuntime | null {
  const pane = map.getPanes().overlayPane
  if (!pane) {
    return null
  }

  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) {
    return null
  }

  const maskCanvas = document.createElement('canvas')
  buildOrganicMaskCanvas(
    propsRef.current.bounds,
    propsRef.current.boundaryAreas,
    propsRef.current.isCustomSelection,
    maskCanvas,
  )

  canvas.className = 'region-scan-canvas leaflet-zoom-animated'
  canvas.style.position = 'absolute'
  canvas.style.top = '0'
  canvas.style.left = '0'
  canvas.style.pointerEvents = 'none'
  canvas.style.transformOrigin = '0 0'
  canvas.style.willChange = 'transform, opacity'
  canvas.style.opacity = '0'
  canvas.style.transition = `opacity ${FADE_OUT_MS}ms ease-out`
  pane.append(canvas)

  const reducedMotion = prefersReducedMotion()
  const initTopLeft = map.containerPointToLayerPoint([0, 0])

  const runtime: ScanRuntime = {
    canvas,
    context,
    maskCanvas,
    rafId: 0,
    fadeInRafId: 0,
    fadeTimerId: 0,
    isFadingOut: false,
    startTime: performance.now(),
    isZoomAnimating: false,
    drawnZoom: map.getZoom(),
    drawnTopLeftLatLng: map.layerPointToLatLng(initTopLeft),
    cssWidth: 0,
    cssHeight: 0,
    pixelWidth: 0,
    pixelHeight: 0,
    rx: 0,
    ry: 0,
    rw: 0,
    rh: 0,
    cleanupListeners: () => {},
  }

  const reanchorCanvas = () => {
    if (runtime.isZoomAnimating) {
      return
    }
    const size = map.getSize()
    if (size.x <= 0 || size.y <= 0) {
      return
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const nextPixelW = Math.round(size.x * dpr)
    const nextPixelH = Math.round(size.y * dpr)

    if (runtime.pixelWidth !== nextPixelW || runtime.pixelHeight !== nextPixelH) {
      runtime.pixelWidth = nextPixelW
      runtime.pixelHeight = nextPixelH
      canvas.width = nextPixelW
      canvas.height = nextPixelH
    }
    if (runtime.cssWidth !== size.x || runtime.cssHeight !== size.y) {
      runtime.cssWidth = size.x
      runtime.cssHeight = size.y
      canvas.style.width = `${size.x}px`
      canvas.style.height = `${size.y}px`
    }

    const topLeft = map.containerPointToLayerPoint([0, 0])
    const zoom = map.getZoom()
    runtime.drawnZoom = zoom
    runtime.drawnTopLeftLatLng = map.layerPointToLatLng(topLeft)
    L.DomUtil.setTransform(canvas, topLeft, 1)
    updateProjectedRect(map, propsRef.current.bounds, runtime, topLeft, zoom)

    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    paintScanFrame({
      context,
      maskCanvas,
      cssWidth: runtime.cssWidth,
      cssHeight: runtime.cssHeight,
      rx: runtime.rx,
      ry: runtime.ry,
      rw: runtime.rw,
      rh: runtime.rh,
      elapsedMs: performance.now() - runtime.startTime,
      theme: propsRef.current.theme,
      reducedMotion,
    })
  }

  const syncTransform = () => {
    if (runtime.isZoomAnimating) {
      return
    }
    const currentZoom = map.getZoom()
    const scale = map.getZoomScale(currentZoom, runtime.drawnZoom)
    const pos = map.project(runtime.drawnTopLeftLatLng, currentZoom).subtract(map.getPixelOrigin())
    L.DomUtil.setTransform(canvas, pos, scale)
  }

  const handleZoomAnim = (event: ZoomAnimEvent) => {
    const animatedMap = map as AnimatedLeafletMap
    if (typeof animatedMap._latLngToNewLayerPoint !== 'function') {
      return
    }
    runtime.isZoomAnimating = true
    const scale = map.getZoomScale(event.zoom, runtime.drawnZoom)
    const pos = animatedMap._latLngToNewLayerPoint(
      runtime.drawnTopLeftLatLng,
      event.zoom,
      event.center,
    )
    L.DomUtil.setTransform(canvas, pos, scale)
  }

  const handleSettled = () => {
    runtime.isZoomAnimating = false
    reanchorCanvas()
  }

  map.on('move zoom', syncTransform)
  map.on('zoomanim', handleZoomAnim)
  map.on('moveend zoomend viewreset resize', handleSettled)

  runtime.cleanupListeners = () => {
    map.off('move zoom', syncTransform)
    map.off('zoomanim', handleZoomAnim)
    map.off('moveend zoomend viewreset resize', handleSettled)
  }

  runtimeRef.current = runtime
  reanchorCanvas()

  runtime.fadeInRafId = window.requestAnimationFrame(() => {
    runtime.fadeInRafId = 0
    if (runtimeRef.current === runtime && !runtime.isFadingOut) {
      canvas.style.opacity = '1'
    }
  })

  if (!reducedMotion) {
    const tick = (now: number) => {
      if (runtimeRef.current !== runtime) {
        return
      }
      if (!runtime.isZoomAnimating) {
        paintScanFrame({
          context,
          maskCanvas,
          cssWidth: runtime.cssWidth,
          cssHeight: runtime.cssHeight,
          rx: runtime.rx,
          ry: runtime.ry,
          rw: runtime.rw,
          rh: runtime.rh,
          elapsedMs: now - runtime.startTime,
          theme: propsRef.current.theme,
          reducedMotion: false,
        })
      }
      runtime.rafId = window.requestAnimationFrame(tick)
    }
    runtime.rafId = window.requestAnimationFrame(tick)
  }

  return runtime
}

export function RegionScanOverlay({
  active,
  bounds,
  boundaryAreas,
  isCustomSelection = false,
  theme,
}: RegionScanOverlayProps) {
  const map = useMap()
  const runtimeRef = useRef<ScanRuntime | null>(null)
  const propsRef = useRef({ bounds, boundaryAreas, isCustomSelection, theme })

  useEffect(() => {
    propsRef.current = { bounds, boundaryAreas, isCustomSelection, theme }
    const runtime = runtimeRef.current
    if (!runtime) {
      return
    }
    buildOrganicMaskCanvas(bounds, boundaryAreas, isCustomSelection, runtime.maskCanvas)
    updateProjectedRect(
      map,
      bounds,
      runtime,
      map.containerPointToLayerPoint([0, 0]),
      map.getZoom(),
    )

    if (prefersReducedMotion()) {
      paintScanFrame({
        context: runtime.context,
        maskCanvas: runtime.maskCanvas,
        cssWidth: runtime.cssWidth,
        cssHeight: runtime.cssHeight,
        rx: runtime.rx,
        ry: runtime.ry,
        rw: runtime.rw,
        rh: runtime.rh,
        elapsedMs: 0,
        theme,
        reducedMotion: true,
      })
    }
  }, [boundaryAreas, bounds, isCustomSelection, map, theme])

  // Mount/unmount imperative canvas lifecycle so idle state has ZERO DOM & ZERO rAF overhead
  useEffect(() => {
    if (!active) {
      const rt = runtimeRef.current
      if (!rt) {
        return undefined
      }
      rt.isFadingOut = true
      rt.canvas.style.opacity = '0'
      if (rt.fadeTimerId) {
        window.clearTimeout(rt.fadeTimerId)
      }
      rt.fadeTimerId = window.setTimeout(() => {
        if (runtimeRef.current === rt) {
          teardownScanRuntime(rt)
          runtimeRef.current = null
        }
      }, FADE_OUT_MS + 20)
      return undefined
    }

    const existing = runtimeRef.current
    if (existing) {
      existing.isFadingOut = false
      if (existing.fadeTimerId) {
        window.clearTimeout(existing.fadeTimerId)
        existing.fadeTimerId = 0
      }
      existing.canvas.style.opacity = '1'
      return undefined
    }

    mountScanRuntime(map, propsRef, runtimeRef)
    return undefined
  }, [active, map])

  // Ensure complete teardown when MapView unmounts
  useEffect(() => {
    return () => {
      const rt = runtimeRef.current
      if (rt) {
        teardownScanRuntime(rt)
        runtimeRef.current = null
      }
    }
  }, [])

  return null
}
