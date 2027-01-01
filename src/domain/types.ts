export type LatLng = {
  lat: number
  lng: number
}

export type MapBounds = {
  south: number
  west: number
  north: number
  east: number
}

export type PolygonArea = {
  points: LatLng[]
  holes?: LatLng[][]
  bbox?: MapBounds
}

export type BboxIndexedPolygon = {
  points: LatLng[]
  holes?: LatLng[][]
  bbox: MapBounds
}

export type BboxIndexedLine = {
  points: LatLng[]
  bufferMeters: number
  kind: 'road' | 'water'
  bbox: MapBounds
}

export type CountryCode = 'us' | 'ru' | 'global'

export type RegionOption = {
  code: string
  name: string
  countryCode: Exclude<CountryCode, 'global'>
  countryName: string
  supportsPostalCode: boolean
}

export type CityCheckpoint = LatLng & {
  name: string
}

export type CityConfig = {
  id: string
  countryCode: CountryCode
  state: string
  city: string
  bounds: MapBounds
  dataBounds?: MapBounds
  boundaryAreas?: PolygonArea[]
  center: LatLng
  scoreCenter?: LatLng
  checkpoints: CityCheckpoint[]
  /** True only when the user explicitly drew a custom rectangular box on the map. */
  isCustomSelection?: boolean
}

export type SearchSuggestion = {
  id: string
  label: string
  sublabel: string
  kind: 'preset' | 'city' | 'zip'
  cityConfig?: CityConfig
  query: string
}

export type PoiCategory = 'parks' | 'groceries' | 'noise' | 'transit'
export type CriterionId = PoiCategory | 'center' | 'crime' | 'registry'

export type Poi = LatLng & {
  id: string
  name: string
  category: PoiCategory
  shopKind?: string
  subKind?: string
  areaSqm?: number
  parkStrength?: number
  points?: LatLng[]
}

export type CrimeIncident = LatLng & {
  id: string
  description: string
  category: string
  severityWeight?: number
}

export type RegistryRiskLevel = 'unknown' | 'low' | 'moderate' | 'high'

export type RegistryRiskPoint = LatLng & {
  id: string
  riskLevel: RegistryRiskLevel
  weight: number
  source: string
}

export type NoiseSourceKind = 'road' | 'rail' | 'airport'

export type NoiseSegment = {
  id: string
  name: string
  kind: NoiseSourceKind
  roadClass?: string
  points: LatLng[]
}

export type LandPenaltyKind =
  | 'land'
  | 'residential'
  | 'water'
  | 'rail-yard'
  | 'airport'
  | 'industrial'
  | 'open-space'
  | 'parking'
  | 'road'
  | 'commercial'
  | 'civic'
  | 'cemetery'

export type LandPenaltyArea = {
  id: string
  name: string
  kind: LandPenaltyKind
  points: LatLng[]
  holes?: LatLng[][]
  maxScore: number
  isLinear?: boolean
  bufferMeters?: number
}

export type TrafficSegment = {
  id: string
  aadt: number
  year?: number
  points: LatLng[]
}

export type BuildingFootprint = LatLng & {
  id: string
  name: string
  use: 'residential' | 'nonResidential' | 'unknown'
  levels: number | null
  heightMeters: number | null
  points?: LatLng[]
}

/**
 * Compact precomputed residential-building bitmask grid shipped inside SeedBundleV2
 * so cold start has accurate residential eligibility without downloading 120k buildings.
 */
export type ResidentialSeedGrid = {
  cellSizeMeters: number
  cols: number
  rows: number
  bounds: MapBounds
  /** Bit-packed (LSB-first) Uint8Array encoded as base64 where bit=1 means residential building evidence. */
  maskBase64: string
}

export type DataMode = 'live' | 'sample'
export type CrimeDataMode = 'live' | 'empty'
export type RegistryDataMode = 'live' | 'empty'
export type BuildingDataMode = 'live' | 'empty' | 'loading' | 'partial'
export type DataOrigin = 'seed' | 'cache' | 'live' | 'fallback'

export type LoadStageId = 'osm' | 'crime' | 'registry' | 'noise' | 'traffic' | 'buildings'
export type LoadStageStatus = 'idle' | 'loading' | 'cached' | 'live' | 'empty' | 'partial' | 'error'

export type LoadStage = {
  label: string
  status: LoadStageStatus
  count?: number
  detail?: string
}

export type MainDataSnapshot = {
  pois: Poi[]
  crimeIncidents: CrimeIncident[]
  registryRiskPoints: RegistryRiskPoint[]
  noiseSegments: NoiseSegment[]
  noiseComplaints?: LatLng[]
  landPenaltyAreas: LandPenaltyArea[]
  trafficSegments: TrafficSegment[]
  dataMode: DataMode
  crimeDataMode: CrimeDataMode
  registryDataMode: RegistryDataMode
}

export type BuildingDataSnapshot = {
  buildingFootprints: BuildingFootprint[]
  residentialSeedGrid?: ResidentialSeedGrid | null
  buildingDataMode: Exclude<BuildingDataMode, 'loading'>
  buildingTotalCount: number
  buildingIsCapped: boolean
}

export type BuildingFetchResult = {
  buildings: BuildingFootprint[]
  total: number
  isCapped: boolean
}

export type SeedBundleV2 = {
  version: 2
  cityId: string
  bounds: MapBounds
  boundsKey: string
  generatedAt: string
  sources: Record<string, string>
  boundaryAreas?: PolygonArea[]
  main: MainDataSnapshot
  buildings: BuildingDataSnapshot
}

export type ZoneDataState = {
  pois: Poi[]
  crimeIncidents: CrimeIncident[]
  registryRiskPoints: RegistryRiskPoint[]
  noiseSegments: NoiseSegment[]
  noiseComplaints?: LatLng[]
  landPenaltyAreas: LandPenaltyArea[]
  trafficSegments: TrafficSegment[]
  buildingFootprints: BuildingFootprint[]
  residentialSeedGrid: ResidentialSeedGrid | null
  dataMode: DataMode
  crimeDataMode: CrimeDataMode
  registryDataMode: RegistryDataMode
  buildingDataMode: BuildingDataMode
  buildingTotalCount: number
  buildingIsCapped: boolean
  /** Actual bounds covered by the loaded dataset (equals targetBounds unless live Overpass clamped a wide uncached draw). */
  effectiveBounds: MapBounds | null
  dataOrigin: DataOrigin
  fetchedAt: string | null
  isLoading: boolean
  isRefreshing: boolean
  loadProgress: number
  loadStages: Record<LoadStageId, LoadStage>
  error: string | null
}

export type UseZoneDataResult = ZoneDataState & {
  refresh: () => void
  clearError: () => void
}

export type Criterion = {
  id: CriterionId
  label: string
  enabled: boolean
  weight: number
  thresholdKm: number
  mode: 'nearIsGood' | 'farIsGood' | 'belowAverageIsGood' | 'centerAccess'
  /** Capability-gated: hidden from active weights & excluded from totalWeight when backing dataset is empty. */
  optionalWhenEmpty?: boolean
}

export type EvaluationProfileId = 'balanced' | 'quiet' | 'carfree' | 'family'

export type EvaluationProfile = {
  id: EvaluationProfileId
  label: string
  weights: Partial<Record<CriterionId, number>>
}

export type LayerMode = 'suitability' | 'risk' | 'opportunity'
export type ScoreScaleMode = 'relative' | 'absolute'
export type AppLanguage = 'en' | 'ru'
export type ThemeMode = 'light' | 'dark'
export type BasemapStyle = 'clean' | 'osm'

export type ScoreBandId =
  | 'non-residential'
  | 'critical'
  | 'very-poor'
  | 'poor'
  | 'below-average'
  | 'average'
  | 'good'
  | 'very-good'
  | 'excellent'
  | 'top'

export type VerdictTone = 'strong' | 'balanced' | 'caution' | 'unsuitable'

export type FactorLevel =
  | 'low'
  | 'moderate'
  | 'high'
  | 'water'
  | 'road'
  | 'no-go'
  | 'excluded'
  | 'residential'
  | 'land'
  | 'unknown'

export type FactorMetrics = {
  nearestName?: string
  distanceMeters?: number | null
  secondaryDistanceMeters?: number | null
  nearbyCount?: number
  hasData: boolean
  level?: FactorLevel
}

export type FactorBreakdown = {
  id: CriterionId | 'land'
  label: string
  score: number
  detail: string
  summary?: string
  metrics: FactorMetrics
}

export type PointDataItemId =
  | 'land'
  | 'residential'
  | 'crime'
  | 'registry'
  | 'noise'
  | 'amenities'

export type PointDataItem = {
  id: PointDataItemId
  label: string
  value: string
  tone: 'good' | 'warn' | 'bad' | 'neutral'
  distanceMeters?: number | null
  counts?: [number, number, number]
  statusCode?: string
}

export type PointSnapReason = 'water' | 'road' | 'no-go' | 'non-residential'

export type PointSnapInfo = {
  originalPoint: LatLng
  distanceMeters: number
  reason: PointSnapReason
}

export type PointAnalysis = {
  point: LatLng
  score: number
  bandId: ScoreBandId
  label: string
  verdictTone: VerdictTone
  factors: FactorBreakdown[]
  dataCompleteness: PointDataItem[]
  /** Strongest active/scorable factor. */
  strongestFactor: FactorBreakdown
  /** Weakest active/scorable factor (never mislabeled as "Risk"). */
  weakestFactor: FactorBreakdown
  riskScore: number
  opportunityScore: number
  confidence: number
  isWater: boolean
  isExcluded: boolean
  thesis: string
  /** Set when a non-residential click automatically snapped to the nearest habitable residential spot. */
  snappedFrom?: PointSnapInfo
}

export type SavedSite = PointAnalysis & {
  id: string
  name: string
  /** Originating city snapshot so cross-city pins switch cleanly and persist across reloads. */
  city?: CityConfig
}

export type CheckpointScore = CityCheckpoint & {
  score: number
  riskScore: number
  opportunityScore: number
}

export type OverpassGeometryPoint = {
  lat: number
  lon: number
}

export type OverpassMember = {
  type: string
  ref: number
  role?: string
  geometry?: OverpassGeometryPoint[]
}

export type OverpassElement = {
  id: number
  type: string
  lat?: number
  lon?: number
  center?: {
    lat: number
    lon: number
  }
  tags?: Record<string, string>
  geometry?: OverpassGeometryPoint[]
  members?: OverpassMember[]
}

export type CrimeRecord = {
  _id: number
  INCIDENT_NUMBER?: string
  OFFENSE_DESCRIPTION?: string
  UCR_PART?: string
  Lat?: string | number | null
  Long?: string | number | null
}

export type TrafficRecord = {
  OBJECTID: number
  AADT?: number | null
  AADT_Year?: number | null
}

export type ArcGisPolylineFeature = {
  attributes?: TrafficRecord
  geometry?: {
    paths?: number[][][]
  }
}

export type SpatialFactorField = {
  cellSizeMeters: number
  cols: number
  rows: number
  west: number
  north: number
  east: number
  south: number
  metersPerDegreeLng: number
  factorScores: Record<CriterionId, Float32Array>
  landScoreCapByCell: Float32Array
  waterMaskByCell: Uint8Array
  roadMaskByCell: Uint8Array
  noGoMaskByCell: Uint8Array
  overlayInclusionMaskByCell: Uint8Array
  overlayExclusionMaskByCell: Uint8Array
  cityBoundaryMaskByCell: Uint8Array
  residentialCandidateMaskByCell: Uint8Array
  /** Continuous [0..1] smoothed eligibility & edge-feathered alpha mask (no hard square cutoff). */
  coverageMask: Float32Array
  overlayExclusionAreas: BboxIndexedPolygon[]
  overlayExclusionLines: BboxIndexedLine[]
  noGoOverlayAreas: BboxIndexedPolygon[]
  averageCrimeDensity: number
  averageRegistryDensity: number
  poiSignalCount: number
  noiseSegmentCount: number
  trafficSegmentCount: number
  landPenaltyAreaCount: number
  hasResidentialEvidence: boolean
  hasCrimeData: boolean
  hasRegistryData: boolean
}

export type MixedSuitabilityField = Omit<SpatialFactorField, 'factorScores' | 'landScoreCapByCell'> & {
  /** Normalization mode used to compute scores ('relative' percentile or 'absolute' raw rubric). */
  scaleMode: ScoreScaleMode
  /** City-wide normalized suitability scores [0..1]. */
  scores: Float32Array
  /** Pre-smoothed suitability scores [0..1] for fast canvas upload. */
  smoothedScores: Float32Array
  /** Pre-computed risk layer [0..1] (higher = higher risk). */
  riskScores: Float32Array
  /** Pre-computed opportunity/potential layer [0..1]. */
  opportunityScores: Float32Array
  minHabitableScore: number
  maxHabitableScore: number
  averageScore: number
  evaluatedCellCount: number
}

/** Alias kept for ergonomic imports. */
export type SuitabilityField = MixedSuitabilityField

export type ProjectedPoi = {
  x: number
  y: number
  shopKind?: string
  subKind?: string
  areaSqm: number
  parkStrength: number
}

export type BuildFieldPayload = {
  city: CityConfig
  cellSizeMeters: number
  criteria: Criterion[]
  poisByCategory: Record<PoiCategory, Poi[]>
  crimeIncidents: CrimeIncident[]
  registryRiskPoints: RegistryRiskPoint[]
  noiseSegments: NoiseSegment[]
  noiseComplaints?: LatLng[]
  landPenaltyAreas: LandPenaltyArea[]
  trafficSegments: TrafficSegment[]
  buildingFootprints: BuildingFootprint[]
  residentialSeedGrid: ResidentialSeedGrid | null
  buildingDataMode: BuildingDataMode
  dataCoverage: number
  scaleMode?: ScoreScaleMode
}

export type WorkerComputeRequest =
  | {
      type: 'BUILD_FIELD'
      jobId: number
      payload: BuildFieldPayload
    }
  | {
      type: 'MIX_FIELD'
      jobId: number
      payload: {
        criteria: Criterion[]
        checkpoints: CityCheckpoint[]
        scaleMode?: ScoreScaleMode
      }
    }
  | {
      type: 'ANALYZE_POINT'
      jobId: number
      payload: {
        point: LatLng
        criteria: Criterion[]
        dataCoverage: number
        scaleMode?: ScoreScaleMode
      }
    }

export type WorkerComputeResponse =
  | {
      type: 'FIELD_READY'
      jobId: number
      field: MixedSuitabilityField
      checkpointScores: CheckpointScore[]
      computeMs: number
      isMixOnly: boolean
    }
  | {
      type: 'POINT_ANALYZED'
      jobId: number
      analysis: PointAnalysis
    }
  | {
      type: 'ERROR'
      jobId: number
      message: string
    }

export type ScoringClientResult = {
  field: MixedSuitabilityField
  checkpointScores: CheckpointScore[]
  computeMs: number
}

export type UrlAppState = {
  cityId?: string
  query?: string
  lat?: number
  lng?: number
  zoom?: number
  pointLat?: number
  pointLng?: number
  layer?: LayerMode
  scale?: ScoreScaleMode
  profile?: string
  grid?: number
  lang?: AppLanguage
  theme?: ThemeMode
}

export type MapViewSnapshot = {
  bounds: MapBounds
  zoom: number
  center: LatLng
}

export type SuitabilityCanvasOverlayProps = {
  field: MixedSuitabilityField | null
  mode: LayerMode
  opacity: number
  visible: boolean
  theme: ThemeMode
}

export type MapControlsProps = {
  mode: LayerMode
  theme: ThemeMode
  basemap: BasemapStyle
  language: AppLanguage
  showOverlay: boolean
  isRegionSelectMode: boolean
  hasCustomRegion: boolean
  isMobile: boolean
  legendLabels: {
    title: string
    low: string
    mid: string
    high: string
  }
  tooltips: {
    zoomIn: string
    zoomOut: string
    recenter: string
    toggleTheme: string
    toggleLanguage: string
    toggleBasemap: string
    drawArea: string
    clearArea: string
  }
  onZoomIn: () => void
  onZoomOut: () => void
  onRecenter: () => void
  onToggleTheme: () => void
  onToggleLanguage: () => void
  onToggleBasemap: () => void
  onToggleRegionSelect: () => void
  onClearRegion: () => void
}

export type MapViewProps = {
  city: CityConfig
  field: MixedSuitabilityField | null
  layerMode: LayerMode
  overlayOpacity: number
  showOverlay: boolean
  showPois: boolean
  visiblePois: Poi[]
  selectedPoint: LatLng
  selectedAnalysis: PointAnalysis | null
  selectedBandLabel?: string
  layerMetricLabels?: Record<LayerMode, string>
  savedSites: SavedSite[]
  isRegionSelectMode: boolean
  isDataUpdating?: boolean
  draftRegionBounds: MapBounds | null
  selectedRegionBounds: MapBounds | null
  theme: ThemeMode
  basemap: BasemapStyle
  language: AppLanguage
  isMobile: boolean
  flyToTarget: { lat: number; lng: number; zoom?: number; seq: number } | null
  recenterSeq: number
  categoryLabels: Record<PoiCategory, string>
  controlsTooltips: MapControlsProps['tooltips']
  legendLabels: MapControlsProps['legendLabels']
  onSelectPoint: (point: LatLng) => void
  onViewChange: (snapshot: MapViewSnapshot) => void
  onDraftRegion: (bounds: MapBounds | null) => void
  onSelectRegion: (bounds: MapBounds) => void
  onClearRegion: () => void
  onToggleTheme: () => void
  onToggleLanguage: () => void
  onToggleBasemap: () => void
  onToggleRegionSelect: () => void
}
