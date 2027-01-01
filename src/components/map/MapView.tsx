import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import type { Map as LeafletMap, Point as LeafletPoint, ZoomAnimEvent } from 'leaflet'
import type {
  DataDrivenPropertyValueSpecification,
  ExpressionSpecification,
  Map as MapLibreMap,
  StyleSpecification,
} from 'maplibre-gl'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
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
import { cssColorForLayerValue, cssColorForScore } from '../../domain/colorScale'
import type {
  AppLanguage,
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
import { RegionScanOverlay } from './RegionScanOverlay'
import { SuitabilityCanvasOverlay } from './SuitabilityCanvasOverlay'

const OPENFREEMAP_ATTRIBUTION =
  '&copy; <a href="https://openfreemap.org">OpenFreeMap</a> &copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>'
const ESRI_ATTRIBUTION =
  '&copy; <a href="https://www.esri.com/">Esri</a> &copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>'
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'

const OPENFREEMAP_TILEJSON = 'https://tiles.openfreemap.org/planet'
const OPENFREEMAP_GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf'

/** Fallback Esri World Gray Canvas (used only if WebGL2/OpenFreeMap is unavailable). */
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

type VectorPalette = {
  land: string
  water: string
  park: string
  aeroway: string
  runway: string
  building: string
  buildingOutline: string
  path: string
  roadMinor: string
  roadMinorCasing: string
  roadMedium: string
  roadMediumCasing: string
  roadMajor: string
  roadMajorCasing: string
  motorway: string
  motorwayCasing: string
  rail: string
  boundary: string
  labelCity: string
  labelTown: string
  labelSuburb: string
  labelRoadMajor: string
  labelRoadMinor: string
  labelWater: string
  labelAirport: string
  halo: string
  haloStrong: string
}

const VECTOR_PALETTES: Record<ThemeMode, VectorPalette> = {
  dark: {
    land: '#14171d',
    water: '#0b0e14',
    park: '#16201c',
    aeroway: '#1a1e26',
    runway: '#272e3a',
    building: '#191e27',
    buildingOutline: '#222834',
    path: '#1f242f',
    roadMinor: '#262d39',
    roadMinorCasing: '#151921',
    roadMedium: '#303948',
    roadMediumCasing: '#151921',
    roadMajor: '#3a4457',
    roadMajorCasing: '#12151c',
    motorway: '#455068',
    motorwayCasing: '#101319',
    rail: '#28303e',
    boundary: 'rgba(148, 163, 184, 0.22)',
    labelCity: '#f4f6fa',
    labelTown: '#ebeff5',
    labelSuburb: '#e2e8f0',
    labelRoadMajor: '#dde4ee',
    labelRoadMinor: '#cbd5e1',
    labelWater: '#8ea5c4',
    labelAirport: '#a3b5cc',
    halo: 'rgba(10, 12, 16, 0.92)',
    haloStrong: 'rgba(10, 12, 16, 0.96)',
  },
  light: {
    land: '#f2f1ec',
    water: '#cdd8e2',
    park: '#e2eae0',
    aeroway: '#e7e5de',
    runway: '#d4d2c9',
    building: '#e8e6de',
    buildingOutline: '#dcd9d0',
    path: '#e2e0d8',
    roadMinor: '#ffffff',
    roadMinorCasing: '#dfddd5',
    roadMedium: '#ffffff',
    roadMediumCasing: '#d2cfc6',
    roadMajor: '#ffffff',
    roadMajorCasing: '#c4c1b7',
    motorway: '#faf8f2',
    motorwayCasing: '#bab6ab',
    rail: '#c7c4bb',
    boundary: 'rgba(71, 85, 105, 0.24)',
    labelCity: '#11141a',
    labelTown: '#191e28',
    labelSuburb: '#222936',
    labelRoadMajor: '#1f2937',
    labelRoadMinor: '#374151',
    labelWater: '#4a6888',
    labelAirport: '#4b5563',
    halo: 'rgba(251, 250, 247, 0.94)',
    haloStrong: 'rgba(252, 251, 248, 0.98)',
  },
}

type AnimatedLeafletMap = LeafletMap & {
  _animatingZoom?: boolean
  _latLngToNewLayerPoint?: (
    latlng: L.LatLngExpression,
    zoom: number,
    center: ZoomAnimEvent['center'],
  ) => LeafletPoint
}

type InternalMapLibreMap = MapLibreMap & {
  _render?: (paintStartTimeStamp: number) => void
  style?: unknown
}

function localizedNameExpression(language: AppLanguage): DataDrivenPropertyValueSpecification<string> {
  const expr: ExpressionSpecification =
    language === 'ru'
      ? ['coalesce', ['get', 'name:ru'], ['get', 'name']]
      : ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']]
  return expr
}

type RoadLayerDef = {
  id: string
  filter: ExpressionSpecification
  minzoom: number
  color: string
  width: ExpressionSpecification
}

type PlaceLabelDef = {
  id: string
  sourceLayer: string
  filter?: ExpressionSpecification
  minzoom: number
  font: string
  size: ExpressionSpecification
  spacing: number
  color: string
  halo: string
  haloWidth: number
  haloBlur?: number
  padding?: number
  maxWidth?: number
  linePlacement?: boolean
  symbolSpacing?: number
}

function makeRoadLayer(def: RoadLayerDef): StyleSpecification['layers'][number] {
  return {
    id: def.id,
    type: 'line',
    source: 'openmaptiles',
    'source-layer': 'transportation',
    filter: def.filter,
    minzoom: def.minzoom,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': def.color, 'line-width': def.width },
  }
}

function makeSymbolLayer(
  def: PlaceLabelDef,
  nameExpr: DataDrivenPropertyValueSpecification<string>,
): StyleSpecification['layers'][number] {
  return {
    id: def.id,
    type: 'symbol',
    source: 'openmaptiles',
    'source-layer': def.sourceLayer,
    ...(def.filter ? { filter: def.filter } : {}),
    minzoom: def.minzoom,
    layout: {
      ...(def.linePlacement
        ? {
            'symbol-placement': 'line' as const,
            'symbol-spacing': def.symbolSpacing ?? 340,
            'text-max-angle': 30,
          }
        : { 'text-max-width': def.maxWidth ?? 8 }),
      'text-field': nameExpr,
      'text-font': [def.font],
      'text-size': def.size,
      'text-letter-spacing': def.spacing,
      'text-padding': def.padding ?? 8,
    },
    paint: {
      'text-color': def.color,
      'text-halo-color': def.halo,
      'text-halo-width': def.haloWidth,
      'text-halo-blur': def.haloBlur ?? 0.5,
    },
  }
}

function buildEditorialVectorBaseStyle(theme: ThemeMode): StyleSpecification {
  const p = VECTOR_PALETTES[theme]
  const minorF: ExpressionSpecification = ['==', ['get', 'class'], 'minor']
  const medF: ExpressionSpecification = ['in', ['get', 'class'], ['literal', ['secondary', 'tertiary']]]
  const majF: ExpressionSpecification = ['in', ['get', 'class'], ['literal', ['primary', 'trunk']]]
  const mwF: ExpressionSpecification = ['==', ['get', 'class'], 'motorway']

  const roads: RoadLayerDef[] = [
    { id: 'road-path', filter: ['in', ['get', 'class'], ['literal', ['path', 'track', 'service']]], minzoom: 13.5, color: p.path, width: ['interpolate', ['linear'], ['zoom'], 13.5, 0.6, 16, 1.8] },
    { id: 'road-minor-casing', filter: minorF, minzoom: 12, color: p.roadMinorCasing, width: ['interpolate', ['exponential', 1.5], ['zoom'], 12, 1.1, 15, 4.5, 18, 12] },
    { id: 'road-minor', filter: minorF, minzoom: 11.5, color: p.roadMinor, width: ['interpolate', ['exponential', 1.5], ['zoom'], 11.5, 0.5, 15, 3.2, 18, 10] },
    { id: 'road-medium-casing', filter: medF, minzoom: 10, color: p.roadMediumCasing, width: ['interpolate', ['exponential', 1.5], ['zoom'], 10, 1.2, 14, 5.2, 18, 15] },
    { id: 'road-medium', filter: medF, minzoom: 9.5, color: p.roadMedium, width: ['interpolate', ['exponential', 1.5], ['zoom'], 9.5, 0.6, 14, 3.8, 18, 13] },
    { id: 'road-major-casing', filter: majF, minzoom: 8, color: p.roadMajorCasing, width: ['interpolate', ['exponential', 1.45], ['zoom'], 8, 1.2, 14, 6.8, 18, 18] },
    { id: 'road-major', filter: majF, minzoom: 8, color: p.roadMajor, width: ['interpolate', ['exponential', 1.45], ['zoom'], 8, 0.8, 14, 5.0, 18, 15] },
    { id: 'road-motorway-casing', filter: mwF, minzoom: 6, color: p.motorwayCasing, width: ['interpolate', ['exponential', 1.45], ['zoom'], 6, 1.2, 12, 4.4, 16, 13] },
    { id: 'road-motorway', filter: mwF, minzoom: 6, color: p.motorway, width: ['interpolate', ['exponential', 1.45], ['zoom'], 6, 0.7, 12, 3.0, 16, 10] },
  ]

  return {
    version: 8,
    sources: { openmaptiles: { type: 'vector', url: OPENFREEMAP_TILEJSON } },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': p.land } },
      { id: 'landcover-green', type: 'fill', source: 'openmaptiles', 'source-layer': 'landcover', filter: ['in', ['get', 'class'], ['literal', ['wood', 'grass', 'wetland']]], paint: { 'fill-color': p.park, 'fill-opacity': 0.72 } },
      { id: 'park', type: 'fill', source: 'openmaptiles', 'source-layer': 'park', paint: { 'fill-color': p.park, 'fill-opacity': 0.85 } },
      { id: 'aeroway-area', type: 'fill', source: 'openmaptiles', 'source-layer': 'aeroway', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': p.aeroway } },
      { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water', paint: { 'fill-color': p.water, 'fill-antialias': true } },
      { id: 'waterway', type: 'line', source: 'openmaptiles', 'source-layer': 'waterway', paint: { 'line-color': p.water, 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.6, 14, 2.2, 17, 4.5] } },
      { id: 'aeroway-runway', type: 'line', source: 'openmaptiles', 'source-layer': 'aeroway', filter: ['in', ['get', 'class'], ['literal', ['runway', 'taxiway']]], minzoom: 10, paint: { 'line-color': p.runway, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 10, 1.5, 14, 7, 17, 18] } },
      { id: 'building', type: 'fill', source: 'openmaptiles', 'source-layer': 'building', minzoom: 13, paint: { 'fill-color': p.building, 'fill-outline-color': p.buildingOutline, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0.25, 14.5, 0.85] } },
      ...roads.map(makeRoadLayer),
      { id: 'railway', type: 'line', source: 'openmaptiles', 'source-layer': 'transportation', filter: ['in', ['get', 'class'], ['literal', ['rail', 'transit']]], minzoom: 12.5, paint: { 'line-color': p.rail, 'line-width': ['interpolate', ['linear'], ['zoom'], 12.5, 0.7, 16, 1.6], 'line-dasharray': [3, 3] } },
      { id: 'boundary-admin', type: 'line', source: 'openmaptiles', 'source-layer': 'boundary', filter: ['all', ['<=', ['get', 'admin_level'], 6], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': p.boundary, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.6, 12, 1.1], 'line-dasharray': [3, 2] } },
    ],
  }
}

function buildEditorialVectorLabelsStyle(
  theme: ThemeMode,
  language: AppLanguage,
): StyleSpecification {
  const p = VECTOR_PALETTES[theme]
  const nameExpr = localizedNameExpression(language)

  const labels: PlaceLabelDef[] = [
    { id: 'waterway-label', sourceLayer: 'waterway', minzoom: 12, font: 'Noto Sans Italic', size: ['interpolate', ['linear'], ['zoom'], 12, 10.5, 16, 12.5], spacing: 0.06, color: p.labelWater, halo: p.halo, haloWidth: 1.4, linePlacement: true, symbolSpacing: 420 },
    { id: 'water-name-label', sourceLayer: 'water_name', minzoom: 9, font: 'Noto Sans Italic', size: ['interpolate', ['linear'], ['zoom'], 9, 11, 14, 13.5], spacing: 0.08, color: p.labelWater, halo: p.halo, haloWidth: 1.5, maxWidth: 7 },
    { id: 'road-label-minor', sourceLayer: 'transportation_name', filter: ['in', ['get', 'class'], ['literal', ['minor', 'service']]], minzoom: 13.5, font: 'Noto Sans Regular', size: ['interpolate', ['linear'], ['zoom'], 13.5, 10.5, 16, 12.5], spacing: 0.04, color: p.labelRoadMinor, halo: p.halo, haloWidth: 1.5, padding: 6, linePlacement: true, symbolSpacing: 320 },
    { id: 'road-label-major', sourceLayer: 'transportation_name', filter: ['in', ['get', 'class'], ['literal', ['primary', 'secondary', 'tertiary', 'trunk', 'motorway']]], minzoom: 11.5, font: 'Noto Sans Regular', size: ['interpolate', ['linear'], ['zoom'], 11.5, 10.5, 15, 13], spacing: 0.045, color: p.labelRoadMajor, halo: p.haloStrong, haloWidth: 1.6, linePlacement: true, symbolSpacing: 360 },
    { id: 'aerodrome-label', sourceLayer: 'aerodrome_label', minzoom: 10.5, font: 'Noto Sans Regular', size: ['interpolate', ['linear'], ['zoom'], 10.5, 10.5, 14, 12.5], spacing: 0.04, color: p.labelAirport, halo: p.halo, haloWidth: 1.5, maxWidth: 9 },
    { id: 'place-neighborhood', sourceLayer: 'place', filter: ['in', ['get', 'class'], ['literal', ['neighbourhood', 'suburb', 'quarter', 'hamlet']]], minzoom: 10, font: 'Noto Sans Regular', size: ['interpolate', ['linear'], ['zoom'], 10, 11, 13, 12.5, 16, 14], spacing: 0.04, color: p.labelSuburb, halo: p.haloStrong, haloWidth: 1.7, haloBlur: 0.55 },
    { id: 'place-town', sourceLayer: 'place', filter: ['in', ['get', 'class'], ['literal', ['town', 'village']]], minzoom: 8, font: 'Noto Sans Regular', size: ['interpolate', ['linear'], ['zoom'], 8, 11.5, 12, 13, 15, 14.5], spacing: 0.04, color: p.labelTown, halo: p.haloStrong, haloWidth: 1.7, haloBlur: 0.55 },
    { id: 'place-city', sourceLayer: 'place', filter: ['==', ['get', 'class'], 'city'], minzoom: 4, font: 'Noto Sans Bold', size: ['interpolate', ['linear'], ['zoom'], 6, 12.5, 11, 15, 14, 17], spacing: 0.035, color: p.labelCity, halo: p.haloStrong, haloWidth: 1.9, haloBlur: 0.6, padding: 10 },
  ]

  return {
    version: 8,
    glyphs: OPENFREEMAP_GLYPHS,
    sources: { openmaptiles: { type: 'vector', url: OPENFREEMAP_TILEJSON } },
    layers: labels.map((def) => makeSymbolLayer(def, nameExpr)),
  }
}

let cachedWebGl2Support: boolean | null = null
function isWebGl2Supported(): boolean {
  if (cachedWebGl2Support !== null) {
    return cachedWebGl2Support
  }
  if (typeof document === 'undefined') {
    cachedWebGl2Support = false
    return false
  }
  try {
    const testCanvas = document.createElement('canvas')
    const gl = testCanvas.getContext('webgl2')
    cachedWebGl2Support = Boolean(gl)
  } catch {
    cachedWebGl2Support = false
  }
  return cachedWebGl2Support
}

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

function createVectorPaneContainer(pane: HTMLElement, width: number, height: number): HTMLDivElement {
  const container = document.createElement('div')
  container.className = 'maplibre-gl-pane leaflet-zoom-animated'
  container.style.position = 'absolute'
  container.style.top = '0'
  container.style.left = '0'
  container.style.width = `${width}px`
  container.style.height = `${height}px`
  container.style.pointerEvents = 'none'
  container.style.transformOrigin = '0 0'
  pane.append(container)
  return container
}

function renderMapLibreSync(mlMap: InternalMapLibreMap | null): void {
  if (!mlMap || !mlMap.style || typeof mlMap._render !== 'function') {
    return
  }
  try {
    mlMap._render(performance.now())
  } catch {
    // Ignore transient render calls before WebGL style finishes initial setup
  }
}

function OpenFreeMapVectorLayers({
  theme,
  language,
  onFatalError,
}: {
  theme: ThemeMode
  language: AppLanguage
  onFatalError: () => void
}) {
  const map = useMap()
  const baseMapRef = useRef<InternalMapLibreMap | null>(null)
  const labelsMapRef = useRef<InternalMapLibreMap | null>(null)
  const themeRef = useRef(theme)
  const languageRef = useRef(language)
  const onFatalErrorRef = useRef(onFatalError)

  useEffect(() => {
    themeRef.current = theme
    languageRef.current = language
    onFatalErrorRef.current = onFatalError
  }, [language, onFatalError, theme])

  // Mount dual MapLibre GL canvases (base in tilePane z=200, top labels in labelsPane z=460)
  // Staggered after first paint so suitability canvas & point score land with zero contention
  useEffect(() => {
    const tilePane = map.getPanes().tilePane
    if (!tilePane) {
      return undefined
    }

    let labelsPane = map.getPane('labelsPane')
    if (!labelsPane) {
      labelsPane = map.createPane('labelsPane')
    }
    labelsPane.style.zIndex = '460'
    labelsPane.style.pointerEvents = 'none'

    const initSize = map.getSize()
    const baseContainer = createVectorPaneContainer(tilePane, initSize.x, initSize.y)
    const labelsContainer = createVectorPaneContainer(labelsPane, initSize.x, initSize.y)

    let disposed = false
    let drawnZoom = map.getZoom()
    let drawnTopLeftLatLng = map.layerPointToLatLng(map.containerPointToLayerPoint([0, 0]))
    let lastSyncKey = ''
    let baseMap: InternalMapLibreMap | null = null
    let labelsMap: InternalMapLibreMap | null = null
    let errorCount = 0
    let loadedAny = false
    let startFrameId = 0
    let startTimerId = 0
    let labelsFrameId = 0
    const animatedMap = map as AnimatedLeafletMap

    const syncAtRest = (force: boolean, flushSync: boolean) => {
      if (disposed || animatedMap._animatingZoom) {
        return
      }
      const topLeft = map.containerPointToLayerPoint([0, 0])
      const zoom = map.getZoom()
      const center = map.getCenter()
      const syncKey = `${zoom.toFixed(5)}:${center.lat.toFixed(7)}:${center.lng.toFixed(7)}:${topLeft.x}:${topLeft.y}`
      if (!force && syncKey === lastSyncKey) {
        return
      }
      lastSyncKey = syncKey
      drawnZoom = zoom
      drawnTopLeftLatLng = map.layerPointToLatLng(topLeft)

      L.DomUtil.setTransform(baseContainer, topLeft, 1)
      L.DomUtil.setTransform(labelsContainer, topLeft, 1)

      const mlZoom = Math.max(0, zoom - 1)
      const cam = { center: [center.lng, center.lat] as [number, number], zoom: mlZoom }
      baseMap?.jumpTo(cam)
      labelsMap?.jumpTo(cam)
      if (flushSync) {
        renderMapLibreSync(baseMap)
        renderMapLibreSync(labelsMap)
      }
    }

    // During flyTo zoom-in where the current canvas still covers 100% of the viewport,
    // use pure 0ms GPU CSS transform lockstep (zero WebGL stalls during animation!).
    // Otherwise (pan or zoom-out past edges), re-anchor & let MapLibre repaint cleanly on rAF.
    const handleMoveOrZoom = () => {
      if (disposed || animatedMap._animatingZoom) {
        return
      }
      const currentZoom = map.getZoom()
      const scale = map.getZoomScale(currentZoom, drawnZoom)

      if (scale > 1.001) {
        const size = map.getSize()
        const pos = map.project(drawnTopLeftLatLng, currentZoom).subtract(map.getPixelOrigin())
        const topLeftContainer = map.layerPointToContainerPoint(pos)
        const coversViewport =
          topLeftContainer.x <= 2 &&
          topLeftContainer.y <= 2 &&
          topLeftContainer.x + size.x * scale >= size.x - 2 &&
          topLeftContainer.y + size.y * scale >= size.y - 2

        if (coversViewport) {
          lastSyncKey = ''
          L.DomUtil.setTransform(baseContainer, pos, scale)
          L.DomUtil.setTransform(labelsContainer, pos, scale)
          return
        }
      }

      syncAtRest(false, false)
    }

    const handleZoomAnimation = (event: ZoomAnimEvent) => {
      if (
        !animatedMap._animatingZoom ||
        typeof animatedMap._latLngToNewLayerPoint !== 'function'
      ) {
        return
      }
      lastSyncKey = ''
      const scale = map.getZoomScale(event.zoom, drawnZoom)
      const pos = animatedMap._latLngToNewLayerPoint(drawnTopLeftLatLng, event.zoom, event.center)
      L.DomUtil.setTransform(baseContainer, pos, scale)
      L.DomUtil.setTransform(labelsContainer, pos, scale)
    }

    const handleSettled = () => {
      syncAtRest(true, true)
    }

    const handleResize = () => {
      const nextSize = map.getSize()
      baseContainer.style.width = `${nextSize.x}px`
      baseContainer.style.height = `${nextSize.y}px`
      labelsContainer.style.width = `${nextSize.x}px`
      labelsContainer.style.height = `${nextSize.y}px`
      baseMap?.resize()
      labelsMap?.resize()
      syncAtRest(true, true)
    }

    map.attributionControl?.addAttribution(OPENFREEMAP_ATTRIBUTION)
    map.on('move zoom', handleMoveOrZoom)
    map.on('zoomanim', handleZoomAnimation)
    map.on('moveend zoomend viewreset', handleSettled)
    map.on('resize', handleResize)

    const initVectorMaps = () => {
      void import('maplibre-gl')
        .then((ml) => {
          if (disposed) {
            return
          }
          const resolvedWorkerUrl = new URL(maplibreWorkerUrl, window.location.href).href
          ml.setWorkerUrl(resolvedWorkerUrl)
          ml.setWorkerCount(1)

          const makeSharedOptions = (maxTileCacheSize: number) => {
            const center = map.getCenter()
            const startZoom = Math.max(0, map.getZoom() - 1)
            return {
              center: [center.lng, center.lat] as [number, number],
              zoom: startZoom,
              interactive: false,
              attributionControl: false as const,
              trackResize: false,
              fadeDuration: 0,
              maxTileCacheSize,
              pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
              canvasContextAttributes: {
                antialias: false,
                preserveDrawingBuffer: false,
                alpha: true,
              },
            }
          }

          const handleVectorError = () => {
            errorCount += 1
            if (!loadedAny && errorCount >= 4) {
              onFatalErrorRef.current()
            }
          }

          baseMap = new ml.Map({
            ...makeSharedOptions(24),
            container: baseContainer,
            style: buildEditorialVectorBaseStyle(themeRef.current),
          }) as InternalMapLibreMap

          baseMap.on('load', () => {
            loadedAny = true
          })
          baseMap.on('error', handleVectorError)
          baseMapRef.current = baseMap
          syncAtRest(true, false)

          // Stagger labels WebGL2 context creation to the next frame to avoid dual-shader jank
          labelsFrameId = window.requestAnimationFrame(() => {
            labelsFrameId = 0
            if (disposed) {
              return
            }
            labelsMap = new ml.Map({
              ...makeSharedOptions(16),
              container: labelsContainer,
              style: buildEditorialVectorLabelsStyle(themeRef.current, languageRef.current),
            }) as InternalMapLibreMap

            labelsMap.on('error', handleVectorError)
            labelsMapRef.current = labelsMap
            syncAtRest(true, false)
          })
        })
        .catch(() => {
          if (!disposed) {
            onFatalErrorRef.current()
          }
        })
    }

    // Defer MapLibre boot past the first UI/heatmap paint frame so cold start stays snappy
    startFrameId = window.requestAnimationFrame(() => {
      startFrameId = 0
      startTimerId = window.setTimeout(() => {
        startTimerId = 0
        if (!disposed) {
          initVectorMaps()
        }
      }, 0)
    })

    return () => {
      disposed = true
      if (startFrameId) window.cancelAnimationFrame(startFrameId)
      if (startTimerId) window.clearTimeout(startTimerId)
      if (labelsFrameId) window.cancelAnimationFrame(labelsFrameId)
      map.off('move zoom', handleMoveOrZoom)
      map.off('zoomanim', handleZoomAnimation)
      map.off('moveend zoomend viewreset', handleSettled)
      map.off('resize', handleResize)
      map.attributionControl?.removeAttribution(OPENFREEMAP_ATTRIBUTION)
      baseMapRef.current = null
      labelsMapRef.current = null
      baseMap?.remove()
      labelsMap?.remove()
      baseContainer.remove()
      labelsContainer.remove()
    }
  }, [map])

  // Update base style ONLY when theme changes (not on EN/RU language toggle!)
  useEffect(() => {
    baseMapRef.current?.setStyle(buildEditorialVectorBaseStyle(theme))
  }, [theme])

  // Update labels style in-place on theme or language change (zero WebGL context churn)
  useEffect(() => {
    labelsMapRef.current?.setStyle(buildEditorialVectorLabelsStyle(theme, language))
  }, [language, theme])

  return null
}

function EsriFallbackLayers({
  theme,
  onFallbackToOsm,
}: {
  theme: ThemeMode
  onFallbackToOsm: () => void
}) {
  const errorCountRef = useRef(0)
  const loadedAnyRef = useRef(false)

  useEffect(() => {
    errorCountRef.current = 0
    loadedAnyRef.current = false
  }, [theme])

  const esri = ESRI_GRAY_URLS[theme]
  const handlers = useMemo(
    () => ({
      tileload: () => {
        loadedAnyRef.current = true
        errorCountRef.current = 0
      },
      tileerror: () => {
        errorCountRef.current += 1
        if (!loadedAnyRef.current && errorCountRef.current >= 4) {
          onFallbackToOsm()
        }
      },
    }),
    [onFallbackToOsm],
  )

  return (
    <>
      <TileLayer
        attribution={ESRI_ATTRIBUTION}
        eventHandlers={handlers}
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

function SplitBasemapLayers({
  basemap,
  theme,
  language,
}: {
  basemap: BasemapStyle
  theme: ThemeMode
  language: AppLanguage
}) {
  const [vectorFailed, setVectorFailed] = useState(() => !isWebGl2Supported())
  const [esriFailedKey, setEsriFailedKey] = useState<string | null>(null)
  const currentKey = `${basemap}:${theme}`

  const handleVectorError = useCallback(() => {
    setVectorFailed(true)
  }, [])

  const handleEsriFallback = useCallback(() => {
    setEsriFailedKey(currentKey)
  }, [currentKey])

  if (basemap === 'osm' || esriFailedKey === currentKey) {
    return (
      <TileLayer
        attribution={OSM_ATTRIBUTION}
        key={`osm-base-${theme}`}
        maxZoom={19}
        url={OSM_TILE_URL}
      />
    )
  }

  if (!vectorFailed) {
    return (
      <OpenFreeMapVectorLayers
        language={language}
        onFatalError={handleVectorError}
        theme={theme}
      />
    )
  }

  return <EsriFallbackLayers onFallbackToOsm={handleEsriFallback} theme={theme} />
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
  onCancelRegionSelect,
}: {
  isRegionSelectMode: boolean
  onSelectPoint: (point: LatLng) => void
  onDraftRegion: (bounds: MapBounds | null) => void
  onSelectRegion: (bounds: MapBounds) => void
  onCancelRegionSelect: () => void
}) {
  const map = useMap()
  const lastRegionEndRef = useRef(0)

  const onDraftRef = useRef(onDraftRegion)
  const onSelectRegionRef = useRef(onSelectRegion)
  const onCancelRegionSelectRef = useRef(onCancelRegionSelect)
  useEffect(() => {
    onDraftRef.current = onDraftRegion
    onSelectRegionRef.current = onSelectRegion
    onCancelRegionSelectRef.current = onCancelRegionSelect
  }, [onCancelRegionSelect, onDraftRegion, onSelectRegion])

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
      if (event.key !== 'Escape') {
        return
      }
      if (activePointerId !== null) {
        try {
          if (container.hasPointerCapture(activePointerId)) {
            container.releasePointerCapture(activePointerId)
          }
        } catch {
          // Ignore release errors
        }
        activePointerId = null
        startLatLng = null
        onDraftRef.current(null)
      }
      onCancelRegionSelectRef.current()
    }

    container.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('pointermove', handlePointerMove, { passive: false })
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerCancel)
    container.addEventListener('touchmove', handleTouchMove, { passive: false })
    window.addEventListener('keydown', handleKeyDown, true)

    return () => {
      container.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerCancel)
      container.removeEventListener('touchmove', handleTouchMove)
      window.removeEventListener('keydown', handleKeyDown, true)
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

const GENERIC_POI_NAMES = new Set(['park', 'store', 'venue', 'station', 'grocery', 'transit'])

function formatPoiDisplayName(poi: Poi, categoryLabels: Record<PoiCategory, string>): string {
  const trimmed = poi.name.trim()
  if (!trimmed || GENERIC_POI_NAMES.has(trimmed.toLowerCase())) {
    return categoryLabels[poi.category]
  }
  return trimmed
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
      {individualPois.map((poi) => {
        const displayName = formatPoiDisplayName(poi, categoryLabels)
        const categoryLabel = categoryLabels[poi.category]
        const showCategorySuffix = displayName.toLowerCase() !== categoryLabel.toLowerCase()

        return (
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
                <strong>{displayName}</strong>
                {showCategorySuffix ? `, ${categoryLabel}` : ''}
              </span>
            </Tooltip>
          </CircleMarker>
        )
      })}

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
  isDataUpdating = false,
  selectedBandLabel,
  layerMetricLabels,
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

  const selectedPinMetric = useMemo(() => {
    if (!selectedAnalysis) {
      return null
    }
    if (layerMode === 'risk') {
      const value = toScorePercent(selectedAnalysis.riskScore)
      return {
        value,
        color: cssColorForLayerValue('risk', value / 100),
        label: layerMetricLabels?.risk ?? 'Risk',
      }
    }
    if (layerMode === 'opportunity') {
      const value = toScorePercent(selectedAnalysis.opportunityScore)
      return {
        value,
        color: cssColorForLayerValue('opportunity', value / 100),
        label: layerMetricLabels?.opportunity ?? 'Potential',
      }
    }
    const value = toScorePercent(selectedAnalysis.score)
    return {
      value,
      color: cssColorForScore(value),
      label: selectedBandLabel ?? selectedAnalysis.label,
    }
  }, [layerMetricLabels, layerMode, selectedAnalysis, selectedBandLabel])

  const selectedPinColor =
    selectedPinMetric?.color ?? (theme === 'dark' ? '#f2f2f2' : '#161616')

  const selectedPinIcon = useMemo(
    () => createSelectedPinIcon(selectedPinColor, theme),
    [selectedPinColor, theme],
  )

  // Show a soft translucent drag preview ONLY while actively drawing; zero permanent box after release
  const hasCustomRegion = Boolean(selectedRegionBounds || city.isCustomSelection)
  const draftStrokeColor = theme === 'dark' ? '#e2e8f0' : '#1e293b'
  const draftFillColor = theme === 'dark' ? '#94a3b8' : '#334155'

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
        minZoom={4}
        scrollWheelZoom
        style={{ width: '100%', height: '100%' }}
        zoomControl={false}
        zoomSnap={0.25}
      >
        <SplitBasemapLayers basemap={basemap} language={language} theme={theme} />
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
          onCancelRegionSelect={onToggleRegionSelect}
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

        <RegionScanOverlay
          active={isDataUpdating}
          boundaryAreas={hasCustomRegion ? undefined : city.boundaryAreas}
          bounds={city.dataBounds ?? selectedRegionBounds ?? city.bounds}
          isCustomSelection={hasCustomRegion}
          theme={theme}
        />

        {draftRegionBounds ? (
          <Rectangle
            bounds={[
              [draftRegionBounds.south, draftRegionBounds.west],
              [draftRegionBounds.north, draftRegionBounds.east],
            ]}
            interactive={false}
            pathOptions={{
              color: draftStrokeColor,
              dashArray: '4 4',
              fillColor: draftFillColor,
              fillOpacity: 0.08,
              opacity: 0.65,
              weight: 1.5,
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
          {selectedPinMetric ? (
            <Tooltip className="map-pin-tooltip" direction="top" offset={[0, -16]}>
              <span>
                <strong>{selectedPinMetric.value}</strong> {selectedPinMetric.label}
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
