import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import type { Map as LeafletMap } from 'leaflet'
import {
  AttributionControl,
  CircleMarker,
  MapContainer,
  Marker,
  Pane,
  Rectangle,
  TileLayer,
  Tooltip,
  useMap,
  useMapEvents,
} from 'react-leaflet'
import { cssColorForScore } from '../../domain/colorScale'
import type {
  BasemapStyle,
  CityConfig,
  LatLng,
  MapBounds,
  MapViewProps,
  MapViewSnapshot,
  Poi,
  PoiCategory,
  SavedSite,
  ThemeMode,
} from '../../domain/types'
import { MapControls } from './MapControls'
import { SuitabilityCanvasOverlay } from './SuitabilityCanvasOverlay'

const ESRI_ATTRIBUTION =
  '&copy; <a href="https://www.esri.com/">Esri</a> &copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>'
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'

/** Keyless Esri World Gray Canvas (base + transparent reference labels above heatmap). */
const ESRI_GRAY_URLS: Record<ThemeMode, { base: string; labels: string }> = {
  light: {
    base: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    labels:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
  },
  dark: {
    base: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    labels:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
  },
}

const OSM_TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png'

/** Restrained cartographic category palette for POI dots. */
const POI_CATEGORY_COLORS: Record<PoiCategory, string> = {
  parks: '#2b8a5e',
  groceries: '#d97724',
  transit: '#2563eb',
  noise: '#b94a48',
}

const MIN_REGION_DRAG_PX = 12
const MIN_REGION_SPAN_DEG = 0.0012
const POI_INDIVIDUAL_MIN_ZOOM = 14
const POI_CLUSTER_CELL_PX = 48

function getFitBoundsTarget(city: CityConfig, isMobile: boolean): MapBounds {
  if (!isMobile || city.isCustomSelection || city.checkpoints.length < 3) {
    return city.bounds
  }

  let minLat = Number.POSITIVE_INFINITY
  let maxLat = Number.NEGATIVE_INFINITY
  let minLng = Number.POSITIVE_INFINITY
  let maxLng = Number.NEGATIVE_INFINITY

  for (let i = 0; i < city.checkpoints.length; i += 1) {
    const cp = city.checkpoints[i]
    if (cp.lat < minLat) minLat = cp.lat
    if (cp.lat > maxLat) maxLat = cp.lat
    if (cp.lng < minLng) minLng = cp.lng
    if (cp.lng > maxLng) maxLng = cp.lng
  }

  const spanLat = maxLat - minLat
  const spanLng = maxLng - minLng
  if (spanLat < 0.005 || spanLng < 0.005) {
    return city.bounds
  }

  // Frame the populated metro core tightly on narrow mobile screens (avoiding huge harbor/suburb voids)
  const padLat = spanLat * 0.28
  const padLng = spanLng * 0.28

  return {
    south: Math.max(city.bounds.south, minLat - padLat),
    north: Math.min(city.bounds.north, maxLat + padLat),
    west: Math.max(city.bounds.west, minLng - padLng),
    east: Math.min(city.bounds.east, maxLng + padLng),
  }
}

function getFitBoundsOptions(isMobile: boolean, animate: boolean): L.FitBoundsOptions {
  if (isMobile) {
    return {
      animate,
      duration: 0.55,
      paddingTopLeft: [12, 108],
      paddingBottomRight: [12, 122],
    }
  }

  return {
    animate,
    duration: 0.55,
    padding: [36, 36],
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function normalizeBounds(start: LatLng, end: LatLng): MapBounds {
  return {
    south: Math.min(start.lat, end.lat),
    west: Math.min(start.lng, end.lng),
    north: Math.max(start.lat, end.lat),
    east: Math.max(start.lng, end.lng),
  }
}

function plainBoundsFromLeaflet(bounds: L.LatLngBounds): MapBounds {
  return {
    south: bounds.getSouth(),
    west: bounds.getWest(),
    north: bounds.getNorth(),
    east: bounds.getEast(),
  }
}

function toScorePercent(score: number): number {
  if (!Number.isFinite(score)) {
    return 0
  }
  return Math.round(Math.min(100, Math.max(0, score)))
}

function createSelectedPinIcon(fillColor: string, theme: ThemeMode): L.DivIcon {
  const collarColor = theme === 'dark' ? '#f5f5f7' : '#ffffff'
  const outerRingStroke = theme === 'dark' ? 'rgba(11, 13, 17, 0.72)' : 'rgba(15, 23, 42, 0.22)'
  const shadowColor = theme === 'dark' ? 'rgba(0, 0, 0, 0.58)' : 'rgba(15, 23, 42, 0.26)'

  return L.divIcon({
    className: 'map-selected-pin',
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    html: `<svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" style="display:block;overflow:visible">
      <circle cx="14" cy="14" r="12" fill="${fillColor}" fill-opacity="0.22"/>
      <circle cx="14" cy="14" r="12" stroke="${fillColor}" stroke-opacity="0.5" stroke-width="1"/>
      <circle cx="14" cy="14" r="7.5" fill="${collarColor}" stroke="${outerRingStroke}" stroke-width="1" style="filter:drop-shadow(0 1px 3px ${shadowColor})"/>
      <circle cx="14" cy="14" r="5" fill="${fillColor}"/>
      <circle cx="14" cy="14" r="1.6" fill="#ffffff" fill-opacity="0.9"/>
    </svg>`,
  })
}

function createSavedSiteIcon(scorePercent: number): L.DivIcon {
  const dotColor = cssColorForScore(scorePercent)

  return L.divIcon({
    className: 'map-saved-pin',
    iconSize: [40, 22],
    iconAnchor: [20, 11],
    html: `<div style="display:inline-flex;align-items:center;justify-content:center;gap:5px;height:22px;min-width:38px;padding:0 7px;border-radius:var(--radius-pill);background:var(--surface-l2);color:var(--ink-primary);box-shadow:var(--shadow-float);font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1;white-space:nowrap;">
      <span style="width:6px;height:6px;border-radius:var(--radius-pill);background:${dotColor};flex-shrink:0;"></span>
      <span>${scorePercent}</span>
    </div>`,
  })
}

function createClusterIcon(count: number, accentColor: string): L.DivIcon {
  const size = count >= 50 ? 30 : count >= 12 ? 26 : 22

  return L.divIcon({
    className: 'map-poi-cluster',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    html: `<div style="width:${size}px;height:${size}px;border-radius:var(--radius-pill);display:flex;align-items:center;justify-content:center;background:var(--surface-l2);color:var(--ink-primary);box-shadow:var(--shadow-float), inset 0 0 0 1.5px ${accentColor};font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1;">${count}</div>`,
  })
}

function SplitBasemapLayers({ basemap, theme }: { basemap: BasemapStyle; theme: ThemeMode }) {
  const currentKey = `${basemap}:${theme}`
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const errorCountRef = useRef(0)
  const loadedAnyRef = useRef(false)

  useEffect(() => {
    errorCountRef.current = 0
    loadedAnyRef.current = false
  }, [currentKey])

  const useEsriGray = basemap === 'clean' && failedKey !== currentKey
  const esri = ESRI_GRAY_URLS[theme]

  const esriEventHandlers = useMemo(
    () => ({
      tileload: () => {
        loadedAnyRef.current = true
        errorCountRef.current = 0
      },
      tileerror: () => {
        errorCountRef.current += 1
        if (!loadedAnyRef.current && errorCountRef.current >= 4) {
          setFailedKey(currentKey)
        }
      },
    }),
    [currentKey],
  )

  if (!useEsriGray) {
    return (
      <TileLayer
        attribution={OSM_ATTRIBUTION}
        key={`osm-base-${theme}`}
        maxZoom={19}
        url={OSM_TILE_URL}
      />
    )
  }

  return (
    <>
      <TileLayer
        attribution={ESRI_ATTRIBUTION}
        eventHandlers={esriEventHandlers}
        key={`esri-base-${theme}`}
        maxNativeZoom={16}
        maxZoom={19}
        url={esri.base}
      />
      <Pane name="labelsPane" style={{ zIndex: 460, pointerEvents: 'none' }}>
        <TileLayer
          key={`esri-labels-${theme}`}
          maxNativeZoom={16}
          maxZoom={19}
          pane="labelsPane"
          url={esri.labels}
        />
      </Pane>
    </>
  )
}

function MapInstanceController({
  city,
  isMobile,
  flyToTarget,
  recenterSeq,
  mapRef,
  onViewChange,
  onInternalViewChange,
}: {
  city: CityConfig
  isMobile: boolean
  flyToTarget: MapViewProps['flyToTarget']
  recenterSeq: number
  mapRef: React.MutableRefObject<LeafletMap | null>
  onViewChange: (snapshot: MapViewSnapshot) => void
  onInternalViewChange: (snapshot: MapViewSnapshot) => void
}) {
  const map = useMap()
  const onViewChangeRef = useRef(onViewChange)
  const onInternalViewChangeRef = useRef(onInternalViewChange)
  const timeoutRef = useRef<number | null>(null)
  const lastCitySigRef = useRef<string | null>(null)
  const lastFlySeqRef = useRef<number | null>(null)
  const lastRecenterSeqRef = useRef<number>(recenterSeq)

  useEffect(() => {
    onViewChangeRef.current = onViewChange
    onInternalViewChangeRef.current = onInternalViewChange
  }, [onViewChange, onInternalViewChange])

  useEffect(() => {
    mapRef.current = map
    return () => {
      if (mapRef.current === map) {
        mapRef.current = null
      }
    }
  }, [map, mapRef])

  const emitSnapshot = useCallback(() => {
    const center = map.getCenter()
    const snapshot: MapViewSnapshot = {
      bounds: plainBoundsFromLeaflet(map.getBounds()),
      zoom: map.getZoom(),
      center: { lat: center.lat, lng: center.lng },
    }
    onInternalViewChangeRef.current(snapshot)
    onViewChangeRef.current(snapshot)
  }, [map])

  const scheduleSnapshot = useCallback(() => {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current)
    }
    timeoutRef.current = window.setTimeout(() => {
      timeoutRef.current = null
      emitSnapshot()
    }, 140)
  }, [emitSnapshot])

  useEffect(() => {
    const initFrame = window.requestAnimationFrame(() => {
      emitSnapshot()
    })
    return () => {
      window.cancelAnimationFrame(initFrame)
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current)
      }
    }
  }, [emitSnapshot])

  useMapEvents({
    moveend: scheduleSnapshot,
    zoomend: scheduleSnapshot,
  })

  // Fit bounds when active city or its bounds change
  useEffect(() => {
    const { bounds } = city
    const sig = `${city.id}:${bounds.south.toFixed(5)}:${bounds.west.toFixed(5)}:${bounds.north.toFixed(5)}:${bounds.east.toFixed(5)}:${isMobile ? 'm' : 'd'}`
    if (lastCitySigRef.current === sig) {
      return
    }
    const isInitialMount = lastCitySigRef.current === null
    lastCitySigRef.current = sig

    const target = getFitBoundsTarget(city, isMobile)
    map.fitBounds(
      [
        [target.south, target.west],
        [target.north, target.east],
      ],
      getFitBoundsOptions(isMobile, !isInitialMount && !prefersReducedMotion()),
    )
  }, [city, isMobile, map])

  // Animated flyTo (honors prefers-reduced-motion)
  useEffect(() => {
    if (!flyToTarget || flyToTarget.seq === lastFlySeqRef.current) {
      return
    }
    lastFlySeqRef.current = flyToTarget.seq
    const targetZoom = flyToTarget.zoom ?? Math.max(map.getZoom(), 14)

    if (prefersReducedMotion()) {
      map.setView([flyToTarget.lat, flyToTarget.lng], targetZoom, { animate: false })
    } else {
      map.flyTo([flyToTarget.lat, flyToTarget.lng], targetZoom, {
        duration: 0.72,
        easeLinearity: 0.25,
      })
    }
  }, [flyToTarget, map])

  // External recenter signal
  useEffect(() => {
    if (recenterSeq === lastRecenterSeqRef.current) {
      return
    }
    lastRecenterSeqRef.current = recenterSeq
    const target = getFitBoundsTarget(city, isMobile)
    map.fitBounds(
      [
        [target.south, target.west],
        [target.north, target.east],
      ],
      getFitBoundsOptions(isMobile, !prefersReducedMotion()),
    )
  }, [city, isMobile, map, recenterSeq])

  // ResizeObserver for crisp layout transitions (desktop drawer / mobile viewport)
  useEffect(() => {
    const container = map.getContainer()
    const observed = [container, container.parentElement].filter(
      (el): el is HTMLElement => Boolean(el),
    )

    let frameId = 0
    const invalidate = () => {
      if (frameId) {
        window.cancelAnimationFrame(frameId)
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = 0
        map.invalidateSize({ animate: false })
      })
    }

    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => invalidate())
    observed.forEach((el) => observer?.observe(el))
    window.addEventListener('resize', invalidate)

    return () => {
      if (frameId) {
        window.cancelAnimationFrame(frameId)
      }
      observer?.disconnect()
      window.removeEventListener('resize', invalidate)
    }
  }, [map])

  return null
}

function MapInteractionHandler({
  isRegionSelectMode,
  onSelectPoint,
  onDraftRegion,
  onSelectRegion,
}: {
  isRegionSelectMode: boolean
  onSelectPoint: (point: LatLng) => void
  onDraftRegion: (bounds: MapBounds | null) => void
  onSelectRegion: (bounds: MapBounds) => void
}) {
  const map = useMap()
  const lastRegionEndRef = useRef(0)

  const onDraftRef = useRef(onDraftRegion)
  const onSelectRegionRef = useRef(onSelectRegion)
  useEffect(() => {
    onDraftRef.current = onDraftRegion
    onSelectRegionRef.current = onSelectRegion
  }, [onDraftRegion, onSelectRegion])

  useMapEvents({
    click(event) {
      if (isRegionSelectMode) {
        return
      }
      // Guard against trailing click right after finishing a region drag
      if (performance.now() - lastRegionEndRef.current < 160) {
        return
      }
      onSelectPoint({
        lat: event.latlng.lat,
        lng: event.latlng.lng,
      })
    },
  })

  // Unified mouse + touch Pointer Events region-draw handler
  useEffect(() => {
    const container = map.getContainer()

    if (!isRegionSelectMode) {
      map.dragging.enable()
      map.touchZoom.enable()
      map.doubleClickZoom.enable()
      map.boxZoom.enable()
      container.classList.remove('region-selecting')
      return undefined
    }

    const prevTouchAction = container.style.touchAction
    map.dragging.disable()
    map.touchZoom.disable()
    map.doubleClickZoom.disable()
    map.boxZoom.disable()
    container.style.touchAction = 'none'
    container.classList.add('region-selecting')

    let activePointerId: number | null = null
    let startClientX = 0
    let startClientY = 0
    let startLatLng: LatLng | null = null

    const clientToLatLng = (clientX: number, clientY: number): LatLng => {
      const rect = container.getBoundingClientRect()
      const latLng = map.containerPointToLatLng([clientX - rect.left, clientY - rect.top])
      return { lat: latLng.lat, lng: latLng.lng }
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (!event.isPrimary) {
        return
      }
      if (event.pointerType === 'mouse' && event.button !== 0) {
        return
      }
      const target = event.target as HTMLElement | null
      if (target?.closest('.leaflet-control, .map-controls-layer')) {
        return
      }

      event.preventDefault()
      activePointerId = event.pointerId
      startClientX = event.clientX
      startClientY = event.clientY
      startLatLng = clientToLatLng(event.clientX, event.clientY)

      try {
        container.setPointerCapture(event.pointerId)
      } catch {
        // Synthetic pointer events in automated browsers may not support capture
      }

      onDraftRef.current(normalizeBounds(startLatLng, startLatLng))
    }

    const handlePointerMove = (event: PointerEvent) => {
      if (activePointerId === null || event.pointerId !== activePointerId || !startLatLng) {
        return
      }
      event.preventDefault()
      const current = clientToLatLng(event.clientX, event.clientY)
      onDraftRef.current(normalizeBounds(startLatLng, current))
    }

    const finishDrag = (event: PointerEvent, commit: boolean) => {
      if (activePointerId === null || event.pointerId !== activePointerId || !startLatLng) {
        return
      }

      const endLatLng = clientToLatLng(event.clientX, event.clientY)
      const pixelDistance = Math.hypot(event.clientX - startClientX, event.clientY - startClientY)
      const bounds = normalizeBounds(startLatLng, endLatLng)

      try {
        if (container.hasPointerCapture(event.pointerId)) {
          container.releasePointerCapture(event.pointerId)
        }
      } catch {
        // Ignore release errors
      }

      activePointerId = null
      startLatLng = null
      onDraftRef.current(null)

      if (
        commit &&
        pixelDistance >= MIN_REGION_DRAG_PX &&
        bounds.north - bounds.south >= MIN_REGION_SPAN_DEG &&
        bounds.east - bounds.west >= MIN_REGION_SPAN_DEG
      ) {
        lastRegionEndRef.current = performance.now()
        onSelectRegionRef.current(bounds)
      }
    }

    const handlePointerUp = (event: PointerEvent) => finishDrag(event, true)
    const handlePointerCancel = (event: PointerEvent) => finishDrag(event, false)

    const handleTouchMove = (event: TouchEvent) => {
      if (activePointerId !== null) {
        event.preventDefault()
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && activePointerId !== null) {
        activePointerId = null
        startLatLng = null
        onDraftRef.current(null)
      }
    }

    container.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('pointermove', handlePointerMove, { passive: false })
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerCancel)
    container.addEventListener('touchmove', handleTouchMove, { passive: false })
    window.addEventListener('keydown', handleKeyDown)

    return () => {
      container.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerCancel)
      container.removeEventListener('touchmove', handleTouchMove)
      window.removeEventListener('keydown', handleKeyDown)
      container.style.touchAction = prevTouchAction
      container.classList.remove('region-selecting')
      map.dragging.enable()
      map.touchZoom.enable()
      map.doubleClickZoom.enable()
      map.boxZoom.enable()
    }
  }, [isRegionSelectMode, map])

  return null
}

type PoiClusterBucket = {
  id: string
  lat: number
  lng: number
  count: number
  singlePoi: Poi | null
  dominantCategory: PoiCategory
  countsByCategory: Partial<Record<PoiCategory, number>>
}

function PoiMarkersLayer({
  pois,
  viewSnapshot,
  theme,
  categoryLabels,
}: {
  pois: Poi[]
  viewSnapshot: MapViewSnapshot | null
  theme: ThemeMode
  categoryLabels: Record<PoiCategory, string>
}) {
  const map = useMap()
  const ringColor = theme === 'dark' ? '#181818' : '#ffffff'

  const { individualPois, clusters } = useMemo(() => {
    if (!viewSnapshot || pois.length === 0) {
      return { individualPois: [] as Poi[], clusters: [] as PoiClusterBucket[] }
    }

    const { bounds, zoom, center } = viewSnapshot
    const latPad = (bounds.north - bounds.south) * 0.1
    const lngPad = (bounds.east - bounds.west) * 0.1
    const minLat = bounds.south - latPad
    const maxLat = bounds.north + latPad
    const minLng = bounds.west - lngPad
    const maxLng = bounds.east + lngPad

    const inView: Poi[] = []
    for (let i = 0; i < pois.length; i += 1) {
      const poi = pois[i]
      if (poi.lat >= minLat && poi.lat <= maxLat && poi.lng >= minLng && poi.lng <= maxLng) {
        inView.push(poi)
      }
    }

    if (inView.length === 0) {
      return { individualPois: [] as Poi[], clusters: [] as PoiClusterBucket[] }
    }

    // Zoomed in: clean individual 7-8px dots with tooltips (no 1,338-circle confetti)
    if (zoom >= POI_INDIVIDUAL_MIN_ZOOM && (zoom >= 15 || inView.length <= 180)) {
      return {
        individualPois: inView.slice(0, 280),
        clusters: [] as PoiClusterBucket[],
      }
    }

    // Lower zoom (or extremely dense z=14): fast O(N) screen-space grid clustering
    const cellPx = zoom >= POI_INDIVIDUAL_MIN_ZOOM ? 28 : POI_CLUSTER_CELL_PX
    const cosLat = Math.max(0.2, Math.cos((center.lat * Math.PI) / 180))
    const worldPx = 256 * Math.pow(2, zoom)
    const cellLng = (cellPx * 360) / worldPx
    const cellLat = cellLng * cosLat

    const bucketMap = new Map<
      string,
      {
        sumLat: number
        sumLng: number
        count: number
        firstPoi: Poi
        counts: Partial<Record<PoiCategory, number>>
      }
    >()

    for (let i = 0; i < inView.length; i += 1) {
      const poi = inView[i]
      const gx = Math.floor(poi.lng / cellLng)
      const gy = Math.floor(poi.lat / cellLat)
      const key = `${gx}:${gy}`
      const existing = bucketMap.get(key)

      if (!existing) {
        bucketMap.set(key, {
          sumLat: poi.lat,
          sumLng: poi.lng,
          count: 1,
          firstPoi: poi,
          counts: { [poi.category]: 1 },
        })
      } else {
        existing.sumLat += poi.lat
        existing.sumLng += poi.lng
        existing.count += 1
        existing.counts[poi.category] = (existing.counts[poi.category] ?? 0) + 1
      }
    }

    const singles: Poi[] = []
    const grouped: PoiClusterBucket[] = []

    bucketMap.forEach((bucket, key) => {
      if (bucket.count === 1) {
        singles.push(bucket.firstPoi)
        return
      }

      let dominantCategory: PoiCategory = bucket.firstPoi.category
      let maxCatCount = 0
      for (const cat of Object.keys(bucket.counts) as PoiCategory[]) {
        const c = bucket.counts[cat] ?? 0
        if (c > maxCatCount) {
          maxCatCount = c
          dominantCategory = cat
        }
      }

      grouped.push({
        id: key,
        lat: bucket.sumLat / bucket.count,
        lng: bucket.sumLng / bucket.count,
        count: bucket.count,
        singlePoi: null,
        dominantCategory,
        countsByCategory: bucket.counts,
      })
    })

    return { individualPois: singles, clusters: grouped }
  }, [pois, viewSnapshot])

  const clusterIcons = useMemo(() => {
    const icons = new Map<string, L.DivIcon>()
    for (let i = 0; i < clusters.length; i += 1) {
      const cluster = clusters[i]
      const color = POI_CATEGORY_COLORS[cluster.dominantCategory]
      const iconKey = `${cluster.count}:${color}`
      if (!icons.has(iconKey)) {
        icons.set(iconKey, createClusterIcon(cluster.count, color))
      }
    }
    return icons
  }, [clusters])

  const dotRadius = (viewSnapshot?.zoom ?? 13) >= POI_INDIVIDUAL_MIN_ZOOM ? 3.8 : 3.2

  return (
    <>
      {individualPois.map((poi) => (
        <CircleMarker
          center={[poi.lat, poi.lng]}
          key={poi.id}
          pathOptions={{
            color: ringColor,
            fillColor: POI_CATEGORY_COLORS[poi.category],
            fillOpacity: 0.92,
            opacity: 0.95,
            weight: 1.5,
          }}
          radius={dotRadius}
        >
          <Tooltip className="map-poi-tooltip" direction="top" offset={[0, -6]}>
            <span>
              <strong>{poi.name}</strong>, {categoryLabels[poi.category]}
            </span>
          </Tooltip>
        </CircleMarker>
      ))}

      {clusters.map((cluster) => {
        const color = POI_CATEGORY_COLORS[cluster.dominantCategory]
        const icon = clusterIcons.get(`${cluster.count}:${color}`)
        if (!icon) {
          return null
        }

        const summaryParts = (Object.keys(cluster.countsByCategory) as PoiCategory[])
          .sort((a, b) => (cluster.countsByCategory[b] ?? 0) - (cluster.countsByCategory[a] ?? 0))
          .map((cat) => `${cluster.countsByCategory[cat]} ${categoryLabels[cat]}`)
        const summaryLabel = summaryParts.join(', ')

        return (
          <Marker
            alt={summaryLabel}
            eventHandlers={{
              click: () => {
                const nextZoom = Math.min(16, (viewSnapshot?.zoom ?? 12) + 2)
                if (prefersReducedMotion()) {
                  map.setView([cluster.lat, cluster.lng], nextZoom, { animate: false })
                } else {
                  map.flyTo([cluster.lat, cluster.lng], nextZoom, { duration: 0.45 })
                }
              },
            }}
            icon={icon}
            key={`cluster-${cluster.id}`}
            position={[cluster.lat, cluster.lng]}
            title={summaryLabel}
            zIndexOffset={300}
          >
            <Tooltip className="map-poi-tooltip" direction="top" offset={[0, -14]}>
              <span>{summaryLabel}</span>
            </Tooltip>
          </Marker>
        )
      })}
    </>
  )
}

function SavedSiteMarkers({
  savedSites,
  selectedPoint,
  onSelectPoint,
}: {
  savedSites: SavedSite[]
  selectedPoint: LatLng
  onSelectPoint: (point: LatLng) => void
}) {
  const icons = useMemo(() => {
    const map = new Map<number, L.DivIcon>()
    for (let i = 0; i < savedSites.length; i += 1) {
      const site = savedSites[i]
      const scorePercent = toScorePercent(site.score)
      if (!map.has(scorePercent)) {
        map.set(scorePercent, createSavedSiteIcon(scorePercent))
      }
    }
    return map
  }, [savedSites])

  return (
    <>
      {savedSites.map((site) => {
        const isSameAsSelected =
          Math.abs(site.point.lat - selectedPoint.lat) < 0.00008 &&
          Math.abs(site.point.lng - selectedPoint.lng) < 0.00008
        if (isSameAsSelected) {
          return null
        }

        const scorePercent = toScorePercent(site.score)
        const icon = icons.get(scorePercent)
        if (!icon) {
          return null
        }

        const pinLabel = `${site.name} (${scorePercent})`

        return (
          <Marker
            alt={pinLabel}
            eventHandlers={{
              click: () => onSelectPoint(site.point),
            }}
            icon={icon}
            key={site.id}
            position={[site.point.lat, site.point.lng]}
            title={pinLabel}
            zIndexOffset={800}
          >
            <Tooltip className="map-pin-tooltip" direction="top" offset={[0, -14]}>
              <span>
                <strong>{site.name}</strong> {scorePercent}
              </span>
            </Tooltip>
          </Marker>
        )
      })}
    </>
  )
}

export function MapView({
  city,
  field,
  layerMode,
  overlayOpacity,
  showOverlay,
  showPois,
  visiblePois,
  selectedPoint,
  selectedAnalysis,
  savedSites,
  isRegionSelectMode,
  draftRegionBounds,
  selectedRegionBounds,
  theme,
  basemap,
  language,
  isMobile,
  flyToTarget,
  recenterSeq,
  categoryLabels,
  controlsTooltips,
  legendLabels,
  onSelectPoint,
  onViewChange,
  onDraftRegion,
  onSelectRegion,
  onClearRegion,
  onToggleTheme,
  onToggleLanguage,
  onToggleBasemap,
  onToggleRegionSelect,
}: MapViewProps) {
  const mapRef = useRef<LeafletMap | null>(null)
  const [viewSnapshot, setViewSnapshot] = useState<MapViewSnapshot | null>(null)

  const handleZoomIn = useCallback(() => {
    mapRef.current?.zoomIn(1, { animate: !prefersReducedMotion() })
  }, [])

  const handleZoomOut = useCallback(() => {
    mapRef.current?.zoomOut(1, { animate: !prefersReducedMotion() })
  }, [])

  const handleRecenter = useCallback(() => {
    const map = mapRef.current
    if (!map) {
      return
    }
    const target = getFitBoundsTarget(city, isMobile)
    map.fitBounds(
      [
        [target.south, target.west],
        [target.north, target.east],
      ],
      getFitBoundsOptions(isMobile, !prefersReducedMotion()),
    )
  }, [city, isMobile])

  const selectedScorePercent = selectedAnalysis ? toScorePercent(selectedAnalysis.score) : null
  const selectedPinColor =
    selectedScorePercent !== null
      ? cssColorForScore(selectedScorePercent)
      : theme === 'dark'
        ? '#f2f2f2'
        : '#161616'

  const selectedPinIcon = useMemo(
    () => createSelectedPinIcon(selectedPinColor, theme),
    [selectedPinColor, theme],
  )

  // Only frame custom drawn regions — never wrap preset cities in a rectangular box
  const activeRegionFrameBounds =
    draftRegionBounds ?? selectedRegionBounds ?? (city.isCustomSelection ? city.bounds : null)

  const hasCustomRegion = Boolean(selectedRegionBounds || city.isCustomSelection)
  const frameStrokeColor = theme === 'dark' ? '#f2f2f2' : '#161616'

  const initialTargetBounds = getFitBoundsTarget(city, isMobile)

  return (
    <div
      className={`map-view-root map-theme-${theme} map-basemap-${basemap} ${
        isRegionSelectMode ? 'is-region-selecting' : ''
      }`}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
      }}
    >
      <MapContainer
        attributionControl={false}
        bounds={[
          [initialTargetBounds.south, initialTargetBounds.west],
          [initialTargetBounds.north, initialTargetBounds.east],
        ]}
        className="housing-map"
        maxZoom={18}
        minZoom={10}
        scrollWheelZoom
        style={{ width: '100%', height: '100%' }}
        zoomControl={false}
        zoomSnap={0.25}
      >
        <SplitBasemapLayers basemap={basemap} theme={theme} />
        <AttributionControl position="bottomright" prefix={false} />

        <MapInstanceController
          city={city}
          flyToTarget={flyToTarget}
          isMobile={isMobile}
          mapRef={mapRef}
          onInternalViewChange={setViewSnapshot}
          onViewChange={onViewChange}
          recenterSeq={recenterSeq}
        />

        <MapInteractionHandler
          isRegionSelectMode={isRegionSelectMode}
          onDraftRegion={onDraftRegion}
          onSelectPoint={onSelectPoint}
          onSelectRegion={onSelectRegion}
        />

        <SuitabilityCanvasOverlay
          field={field}
          mode={layerMode}
          opacity={overlayOpacity}
          theme={theme}
          visible={showOverlay}
        />

        {activeRegionFrameBounds ? (
          <Rectangle
            bounds={[
              [activeRegionFrameBounds.south, activeRegionFrameBounds.west],
              [activeRegionFrameBounds.north, activeRegionFrameBounds.east],
            ]}
            interactive={false}
            pathOptions={{
              color: frameStrokeColor,
              dashArray: '6 5',
              fillColor: frameStrokeColor,
              fillOpacity: draftRegionBounds ? 0.08 : 0.025,
              opacity: 0.78,
              weight: 1.75,
            }}
          />
        ) : null}

        {showPois ? (
          <PoiMarkersLayer
            categoryLabels={categoryLabels}
            pois={visiblePois}
            theme={theme}
            viewSnapshot={viewSnapshot}
          />
        ) : null}

        {savedSites.length > 0 ? (
          <SavedSiteMarkers
            onSelectPoint={onSelectPoint}
            savedSites={savedSites}
            selectedPoint={selectedPoint}
          />
        ) : null}

        <Marker
          icon={selectedPinIcon}
          keyboard={false}
          position={[selectedPoint.lat, selectedPoint.lng]}
          zIndexOffset={1000}
        >
          {selectedAnalysis ? (
            <Tooltip className="map-pin-tooltip" direction="top" offset={[0, -16]}>
              <span>
                <strong>{selectedScorePercent}</strong> {selectedAnalysis.label}
              </span>
            </Tooltip>
          ) : null}
        </Marker>
      </MapContainer>

      <MapControls
        basemap={basemap}
        hasCustomRegion={hasCustomRegion}
        isMobile={isMobile}
        isRegionSelectMode={isRegionSelectMode}
        language={language}
        legendLabels={legendLabels}
        mode={layerMode}
        onClearRegion={onClearRegion}
        onRecenter={handleRecenter}
        onToggleBasemap={onToggleBasemap}
        onToggleLanguage={onToggleLanguage}
        onToggleRegionSelect={onToggleRegionSelect}
        onToggleTheme={onToggleTheme}
        onZoomIn={handleZoomIn}
        onZoomOut={handleZoomOut}
        showOverlay={showOverlay}
        theme={theme}
        tooltips={controlsTooltips}
      />
    </div>
  )
}
