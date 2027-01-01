import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, RotateCw, X } from 'lucide-react'
import { MapView } from './components/map/MapView'
import { MobileBottomSheet, type MobileSheetTab, type SheetDetent } from './components/MobileBottomSheet'
import { PointInspector, PointInspectorBody } from './components/PointInspector'
import { SettingsContent, SettingsDrawer } from './components/SettingsDrawer'
import { TopSearchBar } from './components/TopSearchBar'
import {
  CITY_OPTIONS,
  DEFAULT_CELL_SIZE_METERS,
  DEFAULT_OVERLAY_OPACITY,
  EVALUATION_PROFILES,
  INITIAL_CRITERIA,
  METERS_PER_DEGREE_LAT,
} from './domain/config'
import {
  formatBandLabel,
  formatCityDisplay,
  formatDirectionalCheckpointName,
  formatHeroBand,
  formatVerdict,
  getCategoryLabels,
  getCopy,
  getLayerMetricLabels,
  getLegendLabels,
  getMapControlTooltips,
  unicodeSlugify,
} from './domain/i18n'
import {
  buildCustomRegionCity,
  clampCustomRegionBounds,
  findCityById,
  reverseGeocodeBounds,
  searchLocationQuery,
} from './domain/location'
import { createScoringClient, type ScoringClient } from './domain/scoringClient'
import type {
  AppLanguage,
  BasemapStyle,
  CheckpointScore,
  CityConfig,
  CountryCode,
  Criterion,
  CriterionId,
  EvaluationProfileId,
  LatLng,
  LayerMode,
  MapBounds,
  MapViewSnapshot,
  MixedSuitabilityField,
  Poi,
  PoiCategory,
  PointAnalysis,
  PolygonArea,
  SavedSite,
  ScoreScaleMode,
  ThemeMode,
} from './domain/types'
import { parseUrlState, syncUrlState } from './domain/urlState'
import { useZoneData } from './hooks/useZoneData'
import 'leaflet/dist/leaflet.css'
import './App.css'

const MOBILE_BREAKPOINT_QUERY = '(max-width: 959px)'
const THEME_STORAGE_KEY = 'hsm-theme'
const SAVED_SITES_STORAGE_KEY = 'hsm-saved-sites-v1'

type ToastNotice = {
  id: number
  message: string
  tone: 'neutral' | 'error'
}

type ResolvedRegionMeta = {
  boundsKey: string
  city: string
  state: string
  countryCode: CountryCode
  boundaryAreas?: PolygonArea[]
}

const DIRECTIONAL_SUFFIX_RE = /\b(Center|North|South|East|West)$/i

function regionBoundsKey(bounds: MapBounds): string {
  return `${bounds.south.toFixed(4)},${bounds.west.toFixed(4)},${bounds.north.toFixed(4)},${bounds.east.toFixed(4)}`
}

function renameCustomCheckpoint(name: string, placeName: string): string {
  const trimmed = name.trim()
  const match = trimmed.match(DIRECTIONAL_SUFFIX_RE)
  if (match) {
    return `${placeName} ${match[1]}`
  }
  return trimmed
}

function buildCriteriaForProfile(profileId: EvaluationProfileId): Criterion[] {
  const profile = EVALUATION_PROFILES.find((p) => p.id === profileId)
  if (!profile) return INITIAL_CRITERIA.map((c) => ({ ...c }))
  return INITIAL_CRITERIA.map((criterion) => {
    const profileWeight = profile.weights[criterion.id]
    const nextWeight =
      typeof profileWeight === 'number' ? Math.max(0, Math.min(100, profileWeight)) : criterion.weight
    return {
      ...criterion,
      weight: nextWeight,
      enabled: criterion.id === 'registry' ? nextWeight > 0 : true,
    }
  })
}

function approxDistanceMeters(a: LatLng, b: LatLng): number {
  const dLat = (a.lat - b.lat) * METERS_PER_DEGREE_LAT
  const cosLat = Math.cos(((a.lat + b.lat) * 0.5 * Math.PI) / 180)
  const dLng = (a.lng - b.lng) * METERS_PER_DEGREE_LAT * Math.max(0.1, cosLat)
  return Math.hypot(dLat, dLng)
}

function resolveAreaTitle(point: LatLng, city: CityConfig, lang: AppLanguage): string {
  let nearestName: string | null = null
  let nearestDist = Number.POSITIVE_INFINITY
  for (const cp of city.checkpoints) {
    const dist = approxDistanceMeters(point, cp)
    if (dist < nearestDist) {
      nearestDist = dist
      nearestName = cp.name
    }
  }
  if (nearestName && nearestDist <= 1500) {
    return formatDirectionalCheckpointName(nearestName, lang)
  }
  return formatCityDisplay(city, lang)
}

function readInitialSavedSites(): SavedSite[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(SAVED_SITES_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is SavedSite =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as SavedSite).id === 'string' &&
        typeof (item as SavedSite).name === 'string' &&
        typeof (item as SavedSite).score === 'number' &&
        typeof (item as SavedSite).point?.lat === 'number' &&
        typeof (item as SavedSite).point?.lng === 'number',
    )
  } catch {
    return []
  }
}

function sampleFieldAtPoint(
  field: MixedSuitabilityField,
  point: LatLng,
): { score: number; riskScore: number; opportunityScore: number } | null {
  if (
    point.lat < field.south ||
    point.lat > field.north ||
    point.lng < field.west ||
    point.lng > field.east
  ) {
    return null
  }
  const latSpan = field.north - field.south
  const lngSpan = field.east - field.west
  if (latSpan <= 0 || lngSpan <= 0) return null
  const col = Math.max(
    0,
    Math.min(field.cols - 1, Math.round(((point.lng - field.west) / lngSpan) * (field.cols - 1))),
  )
  const row = Math.max(
    0,
    Math.min(field.rows - 1, Math.round(((field.north - point.lat) / latSpan) * (field.rows - 1))),
  )
  const idx = row * field.cols + col
  if (idx < 0 || idx >= field.scores.length) return null
  return {
    score: Math.round(field.scores[idx] * 100),
    riskScore: Math.round(field.riskScores[idx] * 100),
    opportunityScore: Math.round(field.opportunityScores[idx] * 100),
  }
}

function readInitialTheme(urlTheme?: ThemeMode): ThemeMode {
  if (urlTheme === 'light' || urlTheme === 'dark') return urlTheme
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
      if (saved === 'light' || saved === 'dark') return saved
    } catch {
      // Ignore storage access errors
    }
  }
  return 'dark'
}

function readInitialMobile(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false
  return window.matchMedia(MOBILE_BREAKPOINT_QUERY).matches
}

export default function App() {
  const initialUrl = useMemo(() => parseUrlState(), [])

  const initialPresetCity = useMemo(() => {
    if (initialUrl.cityId) {
      const found = findCityById(initialUrl.cityId)
      if (found) return found
    }
    return CITY_OPTIONS[0]
  }, [initialUrl.cityId])

  const initialProfileId: EvaluationProfileId | null = useMemo(() => {
    if (initialUrl.profile === 'custom') return null
    if (
      initialUrl.profile === 'balanced' ||
      initialUrl.profile === 'quiet' ||
      initialUrl.profile === 'carfree' ||
      initialUrl.profile === 'family'
    ) {
      return initialUrl.profile
    }
    return 'balanced'
  }, [initialUrl.profile])

  // Core location & map view state
  const [baseCity, setBaseCity] = useState<CityConfig>(initialPresetCity)
  const [selectedRegionBounds, setSelectedRegionBounds] = useState<MapBounds | null>(null)
  const [resolvedRegionMeta, setResolvedRegionMeta] = useState<ResolvedRegionMeta | null>(null)
  const [draftRegionBounds, setDraftRegionBounds] = useState<MapBounds | null>(null)
  const [isRegionSelectMode, setIsRegionSelectMode] = useState(false)
  const [selectedPoint, setSelectedPoint] = useState<LatLng>(() =>
    typeof initialUrl.pointLat === 'number' && typeof initialUrl.pointLng === 'number'
      ? { lat: initialUrl.pointLat, lng: initialUrl.pointLng }
      : initialPresetCity.center,
  )
  const [mapSnapshot, setMapSnapshot] = useState<MapViewSnapshot | null>(() =>
    typeof initialUrl.lat === 'number' && typeof initialUrl.lng === 'number'
      ? {
          center: { lat: initialUrl.lat, lng: initialUrl.lng },
          zoom: initialUrl.zoom ?? 12,
          bounds: initialPresetCity.bounds,
        }
      : null,
  )
  const [flyToTarget, setFlyToTarget] = useState<{
    lat: number
    lng: number
    zoom?: number
    seq: number
  } | null>(() =>
    typeof initialUrl.lat === 'number' && typeof initialUrl.lng === 'number'
      ? { lat: initialUrl.lat, lng: initialUrl.lng, zoom: initialUrl.zoom, seq: 1 }
      : null,
  )
  const [recenterSeq, setRecenterSeq] = useState(0)

  // Scoring, layer & display state
  const [layerMode, setLayerMode] = useState<LayerMode>(initialUrl.layer ?? 'suitability')
  const [scaleMode, setScaleMode] = useState<ScoreScaleMode>(initialUrl.scale ?? 'relative')
  const [activeProfileId, setActiveProfileId] = useState<EvaluationProfileId | null>(
    initialProfileId,
  )
  const [criteria, setCriteria] = useState<Criterion[]>(() =>
    buildCriteriaForProfile(initialProfileId ?? 'balanced'),
  )
  const [cellSizeMeters, setCellSizeMeters] = useState<number>(
    initialUrl.grid ?? DEFAULT_CELL_SIZE_METERS,
  )
  const [overlayOpacity, setOverlayOpacity] = useState<number>(DEFAULT_OVERLAY_OPACITY)
  const [showOverlay, setShowOverlay] = useState(true)
  const [showPois, setShowPois] = useState(false)
  const [language, setLanguage] = useState<AppLanguage>(initialUrl.lang ?? 'en')
  const [theme, setTheme] = useState<ThemeMode>(() => readInitialTheme(initialUrl.theme))
  const [basemap, setBasemap] = useState<BasemapStyle>('clean')

  // Chrome & mobile state (map-first: desktop left drawer starts closed so >84% of map is open)
  const [isMobile, setIsMobile] = useState<boolean>(readInitialMobile)
  const [isDrawerOpen, setIsDrawerOpen] = useState(false)
  const [isInspectorOpen, setIsInspectorOpen] = useState(true)
  const [sheetDetent, setSheetDetent] = useState<SheetDetent>('peek')
  const [mobileSheetTab, setMobileSheetTab] = useState<MobileSheetTab>('point')
  const [isSearchFocused, setIsSearchFocused] = useState(false)
  const [isSearching, setIsSearching] = useState(() =>
    Boolean(initialUrl.query && !initialUrl.cityId),
  )
  const [savedSites, setSavedSites] = useState<SavedSite[]>(readInitialSavedSites)
  const [toast, setToast] = useState<ToastNotice | null>(null)

  // Worker scoring output state
  const [field, setField] = useState<MixedSuitabilityField | null>(null)
  const [fieldCityId, setFieldCityId] = useState<string | null>(null)
  const [checkpointScores, setCheckpointScores] = useState<CheckpointScore[]>([])
  const [selectedAnalysis, setSelectedAnalysis] = useState<PointAnalysis | null>(null)
  const [settledBuildKey, setSettledBuildKey] = useState<string | null>(null)

  // Refs for lifecycle, cancellation & non-retriggering reads
  const scoringClientRef = useRef<ScoringClient | null>(null)
  const hasBuiltFieldRef = useRef(false)
  const buildSeqRef = useRef(0)
  const mixSeqRef = useRef(0)
  const analyzeSeqRef = useRef(0)
  const suppressedAnalyzePointRef = useRef<LatLng | null>(null)
  const flySeqRef = useRef(initialUrl.lat !== undefined ? 1 : 0)
  const searchAbortRef = useRef<AbortController | null>(null)
  const revGeoAbortRef = useRef<AbortController | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const preSearchDetentRef = useRef<SheetDetent>('peek')
  const urlSyncTimerRef = useRef<number | null>(null)

  const activeRegionKey = selectedRegionBounds ? regionBoundsKey(selectedRegionBounds) : null

  // Custom drawn regions own their exact drawn bounds (softly feathered by the organic contour)
  // and MUST NOT clip to a single reverse-geocoded municipal polygon.
  const activeCity = useMemo(() => {
    if (!selectedRegionBounds) return baseCity
    return buildCustomRegionCity(baseCity, selectedRegionBounds)
  }, [baseCity, selectedRegionBounds])

  const copy = useMemo(() => getCopy(language), [language])
  const zoneData = useZoneData(activeCity)

  // Effective city aligns scoring & scanner bounds with live-clamped fetch bounds when outside US chunks
  const scoringCity = useMemo(() => {
    const eb = zoneData.effectiveBounds
    if (!eb || !activeCity.isCustomSelection) return activeCity
    const same =
      Math.abs(eb.south - activeCity.bounds.south) < 1e-4 &&
      Math.abs(eb.north - activeCity.bounds.north) < 1e-4 &&
      Math.abs(eb.west - activeCity.bounds.west) < 1e-4 &&
      Math.abs(eb.east - activeCity.bounds.east) < 1e-4
    return same ? activeCity : { ...activeCity, dataBounds: eb }
  }, [activeCity, zoneData.effectiveBounds])

  // Display-enriched city for TopSearchBar / Inspector / Top Areas / MapView without re-triggering data fetch
  const displayCity = useMemo(() => {
    if (
      !selectedRegionBounds ||
      !resolvedRegionMeta ||
      resolvedRegionMeta.boundsKey !== activeRegionKey
    ) {
      return scoringCity
    }
    return {
      ...scoringCity,
      city: resolvedRegionMeta.city,
      state: resolvedRegionMeta.state,
      countryCode: resolvedRegionMeta.countryCode,
      checkpoints: scoringCity.checkpoints.map((cp) => ({
        ...cp,
        name: renameCustomCheckpoint(cp.name, resolvedRegionMeta.city),
      })),
    }
  }, [scoringCity, activeRegionKey, resolvedRegionMeta, selectedRegionBounds])

  // Capability-gated criteria: hide & exclude empty optional datasets (e.g. empty registry)
  const effectiveCriteria = useMemo(
    () =>
      criteria.map((item) => {
        if (!item.optionalWhenEmpty) return item
        if (item.id === 'registry' && zoneData.registryDataMode === 'empty') {
          return { ...item, enabled: false, weight: 0 }
        }
        if (item.id === 'crime' && zoneData.crimeDataMode === 'empty') {
          return { ...item, enabled: false, weight: 0 }
        }
        return item
      }),
    [criteria, zoneData.crimeDataMode, zoneData.registryDataMode],
  )

  const effectiveCriteriaRef = useRef(effectiveCriteria)
  const selectedPointRef = useRef(selectedPoint)
  const scaleModeRef = useRef(scaleMode)

  const dataCoverage = useMemo(() => {
    let score = 0.25
    if (zoneData.pois.length > 0) score += 0.3
    if (zoneData.landPenaltyAreas.length > 0 || zoneData.noiseSegments.length > 0) score += 0.2
    if (zoneData.buildingFootprints.length > 0 || zoneData.residentialSeedGrid !== null) score += 0.1
    if (zoneData.crimeDataMode === 'live') score += 0.08
    if (zoneData.trafficSegments.length > 0) score += 0.07
    return Math.min(1, score)
  }, [
    zoneData.buildingFootprints.length,
    zoneData.crimeDataMode,
    zoneData.landPenaltyAreas.length,
    zoneData.noiseSegments.length,
    zoneData.pois.length,
    zoneData.residentialSeedGrid,
    zoneData.trafficSegments.length,
  ])

  const dataCoverageRef = useRef(dataCoverage)

  useEffect(() => {
    effectiveCriteriaRef.current = effectiveCriteria
    selectedPointRef.current = selectedPoint
    dataCoverageRef.current = dataCoverage
    scaleModeRef.current = scaleMode
  }, [dataCoverage, effectiveCriteria, scaleMode, selectedPoint])

  const getOrCreateScoringClient = useCallback((): ScoringClient => {
    if (!scoringClientRef.current) {
      scoringClientRef.current = createScoringClient()
    }
    return scoringClientRef.current
  }, [])

  const showToast = useCallback((message: string, tone: 'neutral' | 'error' = 'neutral', durationMs = 4200) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
    const id = Date.now()
    setToast({ id, message, tone })
    if (durationMs > 0) {
      toastTimerRef.current = window.setTimeout(() => {
        setToast((prev) => (prev?.id === id ? null : prev))
        toastTimerRef.current = null
      }, durationMs)
    }
  }, [])

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
    setToast(null)
  }, [])

  // Persist saved pins in localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(SAVED_SITES_STORAGE_KEY, JSON.stringify(savedSites))
    } catch {
      // Ignore storage quota/privacy errors
    }
  }, [savedSites])

  // Global Escape exits Draw Area mode cleanly and dismisses the hint banner
  useEffect(() => {
    if (!isRegionSelectMode) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setIsRegionSelectMode(false)
        setDraftRegionBounds(null)
        dismissToast()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [dismissToast, isRegionSelectMode])

  // Sync theme, document language, and title
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch {
      // Ignore storage errors
    }
  }, [theme])

  useEffect(() => {
    document.documentElement.lang = language
    document.title = copy.appTitle
  }, [language, copy.appTitle])

  // Responsive viewport listener
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia(MOBILE_BREAKPOINT_QUERY)
    const onChange = (event: MediaQueryListEvent) => setIsMobile(event.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  // Shared runtime mobile virtual-keyboard inset owner (`--keyboard-inset`)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const vv = window.visualViewport
    if (!vv) return

    const updateKeyboardInset = () => {
      const inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))
      document.documentElement.style.setProperty('--keyboard-inset', `${inset}px`)
    }

    updateKeyboardInset()
    vv.addEventListener('resize', updateKeyboardInset)
    vv.addEventListener('scroll', updateKeyboardInset)
    return () => {
      vv.removeEventListener('resize', updateKeyboardInset)
      vv.removeEventListener('scroll', updateKeyboardInset)
      document.documentElement.style.setProperty('--keyboard-inset', '0px')
    }
  }, [])

  // Hydrate `?q=` custom search query on initial mount when not matching a preset city
  useEffect(() => {
    if (!initialUrl.query || initialUrl.cityId) return
    const controller = new AbortController()
    searchLocationQuery(initialUrl.query, controller.signal)
      .then((found) => {
        if (controller.signal.aborted || !found) return
        setBaseCity(found)
        setSelectedRegionBounds(null)
        if (initialUrl.pointLat === undefined || initialUrl.pointLng === undefined) {
          setSelectedPoint(found.center)
        }
      })
      .catch(() => {
        // Ignore initial hydration errors cleanly
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsSearching(false)
      })
    return () => controller.abort()
  }, [initialUrl.cityId, initialUrl.pointLat, initialUrl.pointLng, initialUrl.query])

  // Dispose Web Worker ScoringClient cleanly on unmount / React StrictMode cleanup
  useEffect(() => {
    return () => {
      scoringClientRef.current?.dispose()
      scoringClientRef.current = null
      hasBuiltFieldRef.current = false
    }
  }, [])

  // Cleanup active timers & search aborts on unmount
  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort()
      revGeoAbortRef.current?.abort()
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
      if (urlSyncTimerRef.current !== null) window.clearTimeout(urlSyncTimerRef.current)
    }
  }, [])

  // Group POIs by category for worker payload & map display
  const poisByCategory = useMemo(() => {
    const grouped: Record<PoiCategory, Poi[]> = {
      parks: [],
      groceries: [],
      noise: [],
      transit: [],
    }
    for (const poi of zoneData.pois) {
      grouped[poi.category].push(poi)
    }
    return grouped
  }, [zoneData.pois])

  const analyzeSelectedPointNow = useCallback(
    (point: LatLng, criteriaToUse: Criterion[], coverage: number, scale: ScoreScaleMode) => {
      const client = scoringClientRef.current
      if (!client || !hasBuiltFieldRef.current) return
      const seq = ++analyzeSeqRef.current
      client
        .analyzePoint(point, criteriaToUse, coverage, scale)
        .then((analysis) => {
          if (analyzeSeqRef.current !== seq) return
          setSelectedAnalysis(analysis)
          if (
            analysis.snappedFrom &&
            approxDistanceMeters(selectedPointRef.current, analysis.point) > 1
          ) {
            suppressedAnalyzePointRef.current = analysis.point
            setSelectedPoint(analysis.point)
          }
        })
        .catch(() => {
          // Superseded job cancelled by worker
        })
    },
    [],
  )

  const hasSpatialSignals =
    zoneData.pois.length > 0 ||
    zoneData.landPenaltyAreas.length > 0 ||
    zoneData.noiseSegments.length > 0 ||
    zoneData.buildingFootprints.length > 0 ||
    zoneData.residentialSeedGrid !== null

  const spatialBuildKey = `${scoringCity.id}|${scoringCity.dataBounds ? regionBoundsKey(scoringCity.dataBounds) : ''}|${scoringCity.boundaryAreas?.length ?? 0}|${cellSizeMeters}|${zoneData.dataOrigin}|${zoneData.fetchedAt ?? ''}|${zoneData.pois.length}|${zoneData.crimeIncidents.length}|${zoneData.registryRiskPoints.length}|${zoneData.landPenaltyAreas.length}|${zoneData.noiseSegments.length}|${zoneData.noiseComplaints?.length ?? 0}|${zoneData.trafficSegments.length}|${zoneData.buildingFootprints.length}|${zoneData.residentialSeedGrid ? 1 : 0}|${zoneData.buildingDataMode}`

  const isComputingField = hasSpatialSignals && settledBuildKey !== spatialBuildKey

  // 1. Rebuild spatial factor field off-thread ONLY when spatial data, city, or grid size changes
  useEffect(() => {
    if (!hasSpatialSignals && zoneData.isLoading) {
      // Invalidate any stale in-flight build from a previous region while fresh live data loads
      buildSeqRef.current += 1
      return
    }

    const client = getOrCreateScoringClient()
    const seq = ++buildSeqRef.current

    client
      .buildField({
        city: scoringCity,
        cellSizeMeters,
        criteria: effectiveCriteriaRef.current,
        poisByCategory,
        crimeIncidents: zoneData.crimeIncidents,
        registryRiskPoints: zoneData.registryRiskPoints,
        noiseSegments: zoneData.noiseSegments,
        noiseComplaints: zoneData.noiseComplaints,
        landPenaltyAreas: zoneData.landPenaltyAreas,
        trafficSegments: zoneData.trafficSegments,
        buildingFootprints: zoneData.buildingFootprints,
        residentialSeedGrid: zoneData.residentialSeedGrid,
        buildingDataMode: zoneData.buildingDataMode,
        dataCoverage: dataCoverageRef.current,
        scaleMode: scaleModeRef.current,
      })
      .then((result) => {
        if (buildSeqRef.current !== seq) return
        hasBuiltFieldRef.current = true
        setField(result.field)
        setFieldCityId(scoringCity.id)
        setCheckpointScores(result.checkpointScores)
        setSettledBuildKey(spatialBuildKey)
        analyzeSelectedPointNow(
          selectedPointRef.current,
          effectiveCriteriaRef.current,
          dataCoverageRef.current,
          scaleModeRef.current,
        )
      })
      .catch(() => {
        if (buildSeqRef.current === seq) {
          setSettledBuildKey(spatialBuildKey)
        }
      })
  }, [
    scoringCity,
    analyzeSelectedPointNow,
    cellSizeMeters,
    getOrCreateScoringClient,
    hasSpatialSignals,
    poisByCategory,
    spatialBuildKey,
    zoneData.buildingDataMode,
    zoneData.buildingFootprints,
    zoneData.crimeIncidents,
    zoneData.isLoading,
    zoneData.landPenaltyAreas,
    zoneData.noiseComplaints,
    zoneData.noiseSegments,
    zoneData.registryRiskPoints,
    zoneData.residentialSeedGrid,
    zoneData.trafficSegments,
  ])

  // 2. Fast off-thread mixField when criteria weights/toggles or scaleMode change (<5ms, zero spatial rebuild!)
  useEffect(() => {
    const client = scoringClientRef.current
    if (!client || !hasBuiltFieldRef.current) return

    const seq = ++mixSeqRef.current
    client
      .mixField(effectiveCriteria, activeCity.checkpoints, scaleMode)
      .then((result) => {
        if (mixSeqRef.current !== seq) return
        setField(result.field)
        setCheckpointScores(result.checkpointScores)
        analyzeSelectedPointNow(
          selectedPointRef.current,
          effectiveCriteria,
          dataCoverageRef.current,
          scaleMode,
        )
      })
      .catch(() => {
        // Superseded by newer slider tick
      })
  }, [activeCity.checkpoints, analyzeSelectedPointNow, effectiveCriteria, scaleMode])

  // 3. Re-analyze selected point when coordinates change (skip loop when synced from residential snap)
  useEffect(() => {
    if (!hasBuiltFieldRef.current) return
    const suppressed = suppressedAnalyzePointRef.current
    if (
      suppressed &&
      suppressed.lat === selectedPoint.lat &&
      suppressed.lng === selectedPoint.lng
    ) {
      suppressedAnalyzePointRef.current = null
      return
    }
    suppressedAnalyzePointRef.current = null
    analyzeSelectedPointNow(
      selectedPoint,
      effectiveCriteriaRef.current,
      dataCoverageRef.current,
      scaleModeRef.current,
    )
  }, [analyzeSelectedPointNow, selectedPoint])

  // Sync URL query params cleanly (debounced for map pan/zoom)
  useEffect(() => {
    if (urlSyncTimerRef.current !== null) {
      window.clearTimeout(urlSyncTimerRef.current)
    }
    urlSyncTimerRef.current = window.setTimeout(() => {
      const isPreset = Boolean(findCityById(baseCity.id))
      syncUrlState({
        cityId: isPreset ? baseCity.id : undefined,
        query: isPreset ? undefined : formatCityDisplay(baseCity),
        lat: mapSnapshot?.center.lat,
        lng: mapSnapshot?.center.lng,
        zoom: mapSnapshot?.zoom,
        pointLat: selectedPoint.lat,
        pointLng: selectedPoint.lng,
        layer: layerMode,
        profile: activeProfileId ?? 'custom',
        grid: cellSizeMeters,
        lang: language,
        theme,
        scale: scaleMode,
      })
    }, 260)

    return () => {
      if (urlSyncTimerRef.current !== null) {
        window.clearTimeout(urlSyncTimerRef.current)
        urlSyncTimerRef.current = null
      }
    }
  }, [
    activeProfileId,
    baseCity,
    cellSizeMeters,
    language,
    layerMode,
    mapSnapshot,
    scaleMode,
    selectedPoint,
    theme,
  ])

  const triggerFlyTo = useCallback((lat: number, lng: number, zoom?: number) => {
    flySeqRef.current += 1
    setFlyToTarget({ lat, lng, zoom, seq: flySeqRef.current })
  }, [])

  // Location switching & unified search
  const applyNewCity = useCallback(
    (nextCity: CityConfig) => {
      revGeoAbortRef.current?.abort()
      setResolvedRegionMeta(null)
      setBaseCity(nextCity)
      setSelectedRegionBounds(null)
      setDraftRegionBounds(null)
      setIsRegionSelectMode(false)
      setSelectedPoint(nextCity.center)
      setSelectedAnalysis(null)
      setRecenterSeq((seq) => seq + 1)
      if (!isMobile) {
        setIsInspectorOpen(true)
      } else {
        setMobileSheetTab('point')
        setSheetDetent('peek')
      }
    },
    [isMobile],
  )

  const handleSearchSubmit = useCallback(
    (query: string) => {
      const trimmed = query.trim()
      if (!trimmed) return

      searchAbortRef.current?.abort()
      const controller = new AbortController()
      searchAbortRef.current = controller
      setIsSearching(true)

      searchLocationQuery(trimmed, controller.signal)
        .then((found) => {
          if (controller.signal.aborted) return
          if (!found) {
            showToast(copy.search.notFound, 'error', 4200)
            return
          }
          dismissToast()
          applyNewCity(found)
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return
          if (err instanceof Error && err.name === 'AbortError') return
          showToast(copy.search.searchError, 'error', 4200)
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setIsSearching(false)
          }
        })
    },
    [applyNewCity, copy.search.notFound, copy.search.searchError, dismissToast, showToast],
  )

  // Profile & criterion actions
  const handleSelectProfile = useCallback((id: EvaluationProfileId) => {
    setActiveProfileId(id)
    setCriteria(buildCriteriaForProfile(id))
  }, [])

  const handleResetProfile = useCallback(() => {
    setActiveProfileId('balanced')
    setCriteria(buildCriteriaForProfile('balanced'))
  }, [])

  const handleUpdateCriterionWeight = useCallback((id: CriterionId, weight: number) => {
    setActiveProfileId(null)
    setCriteria((prev) =>
      prev.map((c) => (c.id === id ? { ...c, weight: Math.max(0, Math.min(100, weight)) } : c)),
    )
  }, [])

  const handleToggleCriterion = useCallback(
    (id: CriterionId) => {
      setCriteria((prev) => {
        const target = prev.find((c) => c.id === id)
        if (!target) return prev
        // Prevent unchecking the very last active visible criterion
        if (target.enabled) {
          const enabledVisible = prev.filter((c) => {
            if (!c.enabled) return false
            if (c.optionalWhenEmpty && c.id === 'registry' && zoneData.registryDataMode !== 'live')
              return false
            if (c.optionalWhenEmpty && c.id === 'crime' && zoneData.crimeDataMode !== 'live')
              return false
            return true
          })
          if (enabledVisible.length <= 1) return prev
        }
        setActiveProfileId(null)
        return prev.map((c) => (c.id === id ? { ...c, enabled: !c.enabled } : c))
      })
    },
    [zoneData.crimeDataMode, zoneData.registryDataMode],
  )

  // Interactive Top Areas & Map Point selection
  const handleSelectPoint = useCallback(
    (point: LatLng) => {
      setSelectedPoint(point)
      if (!isMobile) {
        setIsInspectorOpen(true)
      } else {
        setMobileSheetTab('point')
      }
    },
    [isMobile],
  )

  const handleJumpToCheckpoint = useCallback(
    (cp: CheckpointScore) => {
      setSelectedPoint({ lat: cp.lat, lng: cp.lng })
      triggerFlyTo(cp.lat, cp.lng, 14)
      if (!isMobile) {
        setIsInspectorOpen(true)
      } else {
        setMobileSheetTab('point')
        setSheetDetent('peek')
      }
    },
    [isMobile, triggerFlyTo],
  )

  // Custom region drawing
  const handleToggleRegionSelect = useCallback(() => {
    setIsRegionSelectMode((prev) => {
      const next = !prev
      if (next) {
        showToast(copy.status.drawHint, 'neutral', 4500)
        if (isMobile) setSheetDetent('peek')
      } else {
        setDraftRegionBounds(null)
        dismissToast()
      }
      return next
    })
  }, [copy.status.drawHint, dismissToast, isMobile, showToast])

  const handleSelectRegion = useCallback(
    (rawBounds: MapBounds) => {
      revGeoAbortRef.current?.abort()
      dismissToast()
      const { bounds, wasClamped } = clampCustomRegionBounds(rawBounds)
      const boundsKey = regionBoundsKey(bounds)
      setResolvedRegionMeta(null)
      setSelectedRegionBounds(bounds)
      setDraftRegionBounds(null)
      setIsRegionSelectMode(false)
      setSelectedAnalysis(null)
      setSelectedPoint({
        lat: (bounds.south + bounds.north) / 2,
        lng: (bounds.west + bounds.east) / 2,
      })

      if (wasClamped) {
        showToast(
          language === 'ru'
            ? 'Область ограничена максимальным размером (~80 км) для стабильной загрузки'
            : 'Selection capped to max scan size (~80 km) for reliable loading',
          'neutral',
          3800,
        )
      }

      // Resolve display place name asynchronously (label-only; never clips custom bounds to one town)
      const controller = new AbortController()
      revGeoAbortRef.current = controller
      reverseGeocodeBounds(bounds, controller.signal, { includeBoundary: false })
        .then((place) => {
          if (controller.signal.aborted || !place) return
          setResolvedRegionMeta({
            boundsKey,
            city: place.city,
            state: place.state,
            countryCode: place.countryCode,
          })
        })
        .catch(() => {
          // Keep clean neutral fallback label if reverse geocoder unavailable
        })
    },
    [dismissToast, language, showToast],
  )

  const handleClearRegion = useCallback(() => {
    revGeoAbortRef.current?.abort()
    dismissToast()
    setResolvedRegionMeta(null)
    setSelectedRegionBounds(null)
    setDraftRegionBounds(null)
    setIsRegionSelectMode(false)
    setSelectedPoint(baseCity.center)
    setRecenterSeq((seq) => seq + 1)
  }, [baseCity.center, dismissToast])

  // Display checkpoints with reverse-geocoded place prefix when available
  const displayedCheckpointScores = useMemo(() => {
    if (
      !selectedRegionBounds ||
      !resolvedRegionMeta ||
      resolvedRegionMeta.boundsKey !== activeRegionKey
    ) {
      return checkpointScores
    }
    return checkpointScores.map((cp) => ({
      ...cp,
      name: renameCustomCheckpoint(cp.name, resolvedRegionMeta.city),
    }))
  }, [activeRegionKey, checkpointScores, resolvedRegionMeta, selectedRegionBounds])

  // Pinned sites management
  const areaTitle = useMemo(
    () => resolveAreaTitle(selectedPoint, displayCity, language),
    [displayCity, language, selectedPoint],
  )

  const matchingPin = useMemo(
    () => savedSites.find((site) => approxDistanceMeters(site.point, selectedPoint) < 25) ?? null,
    [savedSites, selectedPoint],
  )

  const handleTogglePin = useCallback(() => {
    if (matchingPin) {
      setSavedSites((prev) => prev.filter((site) => site.id !== matchingPin.id))
      return
    }
    if (!selectedAnalysis) return
    const nextPin: SavedSite = {
      ...selectedAnalysis,
      id: `${selectedPoint.lat.toFixed(5)}:${selectedPoint.lng.toFixed(5)}`,
      name: areaTitle,
      city: displayCity,
    }
    setSavedSites((prev) => [nextPin, ...prev])
  }, [areaTitle, displayCity, matchingPin, selectedAnalysis, selectedPoint.lat, selectedPoint.lng])

  const handleSelectSavedSite = useCallback(
    (site: SavedSite) => {
      const pointInsideActive =
        site.point.lat >= activeCity.bounds.south &&
        site.point.lat <= activeCity.bounds.north &&
        site.point.lng >= activeCity.bounds.west &&
        site.point.lng <= activeCity.bounds.east

      // Switch active city cleanly when clicking a pin from another city
      if (!pointInsideActive && site.city) {
        revGeoAbortRef.current?.abort()
        dismissToast()
        setResolvedRegionMeta(null)
        setSelectedRegionBounds(site.city.isCustomSelection ? site.city.bounds : null)
        setDraftRegionBounds(null)
        setIsRegionSelectMode(false)
        setBaseCity(site.city)
        setSelectedAnalysis(null)
      }

      setSelectedPoint(site.point)
      triggerFlyTo(site.point.lat, site.point.lng, 14)
      if (!isMobile) {
        setIsInspectorOpen(true)
      } else {
        setMobileSheetTab('point')
        setSheetDetent('half')
      }
    },
    [activeCity.bounds, dismissToast, isMobile, triggerFlyTo],
  )

  const handleRemoveSavedSite = useCallback((id: string) => {
    setSavedSites((prev) => prev.filter((site) => site.id !== id))
  }, [])

  const handleExportJson = useCallback(() => {
    if (!selectedAnalysis) return
    const payload = {
      exportedAt: new Date().toISOString(),
      city: formatCityDisplay(displayCity),
      area: areaTitle,
      coordinates: selectedPoint,
      score: Math.round(selectedAnalysis.score),
      scaleMode,
      band: formatBandLabel(selectedAnalysis.bandId, language),
      verdict: formatVerdict(selectedAnalysis, language),
      riskScore: Math.round(selectedAnalysis.riskScore),
      opportunityScore: Math.round(selectedAnalysis.opportunityScore),
      confidence: Math.round(selectedAnalysis.confidence),
      dataOrigin: zoneData.dataOrigin,
      criteria: effectiveCriteria.map((c) => ({
        id: c.id,
        enabled: c.enabled,
        weight: c.weight,
      })),
      factors: selectedAnalysis.factors.map((f) => ({
        id: f.id,
        score: Math.round(f.score),
        metrics: f.metrics,
      })),
    }

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const slug = unicodeSlugify(`${formatCityDisplay(displayCity, language)}-${areaTitle}`)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `suitability-${slug}.json`
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    URL.revokeObjectURL(url)
    showToast(copy.inspector.exportedToast, 'neutral', 2600)
  }, [
    areaTitle,
    copy.inspector.exportedToast,
    displayCity,
    effectiveCriteria,
    language,
    scaleMode,
    selectedAnalysis,
    selectedPoint,
    showToast,
    zoneData.dataOrigin,
  ])

  // Mobile search focus coordination with Bottom Sheet
  const handleSearchFocusChange = useCallback(
    (focused: boolean) => {
      if (!isMobile) return
      if (focused) {
        preSearchDetentRef.current = sheetDetent
        setIsSearchFocused(true)
      } else {
        setIsSearchFocused(false)
        setSheetDetent(preSearchDetentRef.current)
      }
    },
    [isMobile, sheetDetent],
  )

  const handleToggleMobileFilters = useCallback(() => {
    if (mobileSheetTab === 'filters' && sheetDetent !== 'peek') {
      setSheetDetent('peek')
      setMobileSheetTab('point')
    } else {
      setMobileSheetTab('filters')
      setSheetDetent('half')
    }
  }, [mobileSheetTab, sheetDetent])

  // Map utility toggles
  const handleToggleTheme = useCallback(
    () => setTheme((prev) => (prev === 'light' ? 'dark' : 'light')),
    [],
  )
  const handleToggleLanguage = useCallback(
    () => setLanguage((prev) => (prev === 'en' ? 'ru' : 'en')),
    [],
  )
  const handleToggleBasemap = useCallback(
    () => setBasemap((prev) => (prev === 'clean' ? 'osm' : 'clean')),
    [],
  )

  const categoryLabels = useMemo(() => getCategoryLabels(language), [language])
  const legendLabels = useMemo(() => getLegendLabels(layerMode, language), [layerMode, language])
  const layerMetricLabels = useMemo(() => getLayerMetricLabels(language), [language])
  const controlsTooltips = useMemo(
    () => getMapControlTooltips(language, theme, basemap),
    [basemap, language, theme],
  )

  const isWorking = zoneData.isLoading || zoneData.isRefreshing || isComputingField
  const isFetchingLive = zoneData.isLoading || zoneData.isRefreshing
  const workingLabel = isFetchingLive ? copy.status.updatingLive : copy.status.calculating
  const workProgressPct = isFetchingLive
    ? Math.max(8, Math.min(88, Math.round(8 + Math.max(0, Math.min(100, zoneData.loadProgress)) * 0.8)))
    : 92

  // Hide stale previous-city heatmap/analysis while a brand-new uncached region loads,
  // while keeping existing heatmap visible underneath the scan sweep on explicit refresh.
  const isLoadingFreshRegion =
    zoneData.isLoading && (!hasSpatialSignals || fieldCityId !== activeCity.id)
  const displayField = isLoadingFreshRegion ? null : field
  const displayAnalysis = isLoadingFreshRegion ? null : selectedAnalysis

  // Live-sync active-city saved pin scores whenever criteria/scale/field updates
  const displaySavedSites = useMemo(
    () =>
      savedSites.map((site) => {
        if (displayAnalysis && approxDistanceMeters(site.point, selectedPoint) < 25) {
          return {
            ...site,
            score: displayAnalysis.score,
            riskScore: displayAnalysis.riskScore,
            opportunityScore: displayAnalysis.opportunityScore,
            bandId: displayAnalysis.bandId,
            label: displayAnalysis.label,
          }
        }
        if (displayField) {
          const sampled = sampleFieldAtPoint(displayField, site.point)
          if (sampled) {
            return {
              ...site,
              score: sampled.score,
              riskScore: sampled.riskScore,
              opportunityScore: sampled.opportunityScore,
            }
          }
        }
        return site
      }),
    [displayAnalysis, displayField, savedSites, selectedPoint],
  )

  const selectedBandLabel = displayAnalysis
    ? formatHeroBand(displayAnalysis, language)
    : undefined

  const hasCustomRegion = selectedRegionBounds !== null

  const settingsProps = {
    criteria,
    activeProfileId,
    scaleMode,
    checkpointScores: displayedCheckpointScores,
    cellSizeMeters,
    overlayOpacity,
    showOverlay,
    showPois,
    isRegionSelectMode,
    hasCustomRegion,
    crimeDataMode: zoneData.crimeDataMode,
    registryDataMode: zoneData.registryDataMode,
    dataOrigin: zoneData.dataOrigin,
    fetchedAt: zoneData.fetchedAt,
    loadStages: zoneData.loadStages,
    isRefreshing: zoneData.isRefreshing || zoneData.isLoading,
    language,
    theme,
    basemap,
    isMobile,
    onSelectProfile: handleSelectProfile,
    onResetProfile: handleResetProfile,
    onChangeScaleMode: setScaleMode,
    onUpdateCriterionWeight: handleUpdateCriterionWeight,
    onToggleCriterion: handleToggleCriterion,
    onJumpToCheckpoint: handleJumpToCheckpoint,
    onChangeGridSize: setCellSizeMeters,
    onToggleOverlay: () => setShowOverlay((prev) => !prev),
    onChangeOpacity: setOverlayOpacity,
    onTogglePois: () => setShowPois((prev) => !prev),
    onToggleRegionSelect: handleToggleRegionSelect,
    onClearRegion: handleClearRegion,
    onRefreshData: zoneData.refresh,
    onChangeTheme: setTheme,
    onChangeLanguage: setLanguage,
    onChangeBasemap: setBasemap,
  }

  const inspectorProps = {
    areaTitle,
    selectedPoint,
    analysis: displayAnalysis,
    layerMode,
    isPinned: Boolean(matchingPin),
    savedSites: displaySavedSites,
    registryDataMode: zoneData.registryDataMode,
    crimeDataMode: zoneData.crimeDataMode,
    language,
    onTogglePin: handleTogglePin,
    onExportJson: handleExportJson,
    onSelectSavedSite: handleSelectSavedSite,
    onRemoveSavedSite: handleRemoveSavedSite,
  }

  // Dynamic sheet peek offset CSS variables so MapControls never collide with sleek 84px mobile peek
  const sheetPeekOffset = isMobile
    ? isSearchFocused
      ? '12px'
      : 'calc(84px + env(safe-area-inset-bottom))'
    : '0px'
  const mobileBottomFloor = isMobile
    ? isSearchFocused
      ? '12px'
      : 'calc(84px + env(safe-area-inset-bottom))'
    : '0px'

  // Single non-shifting toast slot (user feedback OR data fallback/error)
  const activeErrorMessage = zoneData.error
    ? zoneData.dataOrigin === 'fallback' ||
      zoneData.dataOrigin === 'cache' ||
      zoneData.dataOrigin === 'seed'
      ? copy.status.fallbackNotice
      : copy.status.liveUnavailable
    : null

  return (
    <div
      className={`app-shell${isMobile ? ' is-mobile' : ' is-desktop'}${
        isRegionSelectMode ? ' is-region-select' : ''
      }${isWorking ? ' is-working' : ''}`}
      style={
        {
          '--sheet-peek-offset': sheetPeekOffset,
          '--map-mobile-bottom-floor': mobileBottomFloor,
        } as React.CSSProperties
      }
    >
      {/* Full-bleed interactive map stage (100vw x 100svh) */}
      <main className="map-stage" aria-label={copy.appTitle}>
        <MapView
          city={activeCity}
          field={displayField}
          layerMode={layerMode}
          overlayOpacity={overlayOpacity}
          showOverlay={showOverlay}
          showPois={showPois}
          visiblePois={zoneData.pois}
          selectedPoint={selectedPoint}
          selectedAnalysis={displayAnalysis}
          selectedBandLabel={selectedBandLabel}
          layerMetricLabels={layerMetricLabels}
          savedSites={displaySavedSites}
          isRegionSelectMode={isRegionSelectMode}
          isDataUpdating={isWorking}
          draftRegionBounds={draftRegionBounds}
          selectedRegionBounds={selectedRegionBounds}
          theme={theme}
          basemap={basemap}
          language={language}
          isMobile={isMobile}
          flyToTarget={flyToTarget}
          recenterSeq={recenterSeq}
          categoryLabels={categoryLabels}
          controlsTooltips={controlsTooltips}
          legendLabels={legendLabels}
          onSelectPoint={handleSelectPoint}
          onViewChange={setMapSnapshot}
          onDraftRegion={setDraftRegionBounds}
          onSelectRegion={handleSelectRegion}
          onClearRegion={handleClearRegion}
          onToggleTheme={handleToggleTheme}
          onToggleLanguage={handleToggleLanguage}
          onToggleBasemap={handleToggleBasemap}
          onToggleRegionSelect={handleToggleRegionSelect}
        />
      </main>

      {/* Quiet non-shifting active work bar + chip (ONLY visible while actively fetching/computing) */}
      <div
        className={`work-progress-track${isWorking ? ' is-active' : ''}`}
        aria-hidden={!isWorking}
      >
        <div
          className="work-progress-bar"
          style={
            zoneData.isLoading && zoneData.loadProgress > 0 && zoneData.loadProgress < 100
              ? { width: `${Math.max(12, zoneData.loadProgress)}%` }
              : undefined
          }
        />
      </div>

      {isWorking && (
        <div
          className="work-status-chip"
          role="status"
          aria-live="polite"
          aria-label={`${workingLabel} ${workProgressPct}%`}
        >
          <Loader2 size={13.5} className="spin-icon" aria-hidden="true" />
          <span className="work-status-label">{workingLabel}</span>
          <span className="work-status-pct tabular-num">{workProgressPct}%</span>
          <span className="work-status-meter" aria-hidden="true">
            <span
              className="work-status-meter-fill"
              style={{ transform: `scaleX(${workProgressPct / 100})` }}
            />
          </span>
        </div>
      )}

      {/* Floating Top Command Bar (Desktop 3 independent pills / Mobile single-row capsule) */}
      <TopSearchBar
        city={displayCity}
        layerMode={layerMode}
        activeProfileId={activeProfileId}
        language={language}
        isMobile={isMobile}
        isDrawerOpen={isMobile ? mobileSheetTab === 'filters' && sheetDetent !== 'peek' : isDrawerOpen}
        isSearching={isSearching}
        onToggleDrawer={
          isMobile ? handleToggleMobileFilters : () => setIsDrawerOpen((prev) => !prev)
        }
        onSelectPresetCity={applyNewCity}
        onSearchSubmit={handleSearchSubmit}
        onChangeLayerMode={setLayerMode}
        onSearchFocusChange={handleSearchFocusChange}
      />

      {/* Desktop floating Left Studio Drawer & Right Point Inspector */}
      {!isMobile && (
        <>
          <SettingsDrawer {...settingsProps} isOpen={isDrawerOpen} />
          <PointInspector
            {...inspectorProps}
            isOpen={isInspectorOpen}
            onClose={() => setIsInspectorOpen(false)}
          />
        </>
      )}

      {/* Mobile 3-Detent Draggable Bottom Sheet */}
      {isMobile && (
        <MobileBottomSheet
          detent={sheetDetent}
          activeTab={mobileSheetTab}
          isHiddenForSearch={isSearchFocused}
          areaTitle={areaTitle}
          selectedPoint={selectedPoint}
          analysis={displayAnalysis}
          layerMode={layerMode}
          isPinned={Boolean(matchingPin)}
          language={language}
          onChangeDetent={setSheetDetent}
          onChangeTab={setMobileSheetTab}
          onTogglePin={handleTogglePin}
          onToggleFilters={handleToggleMobileFilters}
          pointContent={
            <PointInspectorBody {...inspectorProps} showHeader={false} hideHeroSummary />
          }
          filtersContent={<SettingsContent {...settingsProps} />}
        />
      )}

      {/* Single non-shifting L3 overlay toast for search misses, hints, or live fallback errors */}
      {(toast !== null || activeErrorMessage !== null) && (
        <div className="toast-overlay" role="status" aria-live="polite">
          {toast !== null ? (
            <div className={`toast-card${toast.tone === 'error' ? ' is-error' : ''}`}>
              <span className="toast-message">{toast.message}</span>
              <button
                type="button"
                className="toast-dismiss-btn"
                aria-label={copy.status.dismiss}
                onClick={dismissToast}
              >
                <X size={15} />
              </button>
            </div>
          ) : (
            <div className="toast-card is-error">
              <span className="toast-message">{activeErrorMessage}</span>
              <button
                type="button"
                className="toast-retry-btn"
                onClick={() => {
                  zoneData.clearError()
                  zoneData.refresh()
                }}
              >
                <RotateCw size={13} />
                <span>{copy.status.retry}</span>
              </button>
              <button
                type="button"
                className="toast-dismiss-btn"
                aria-label={copy.status.dismiss}
                onClick={zoneData.clearError}
              >
                <X size={15} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
