import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Building2,
  Check,
  ChevronDown,
  Info,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShoppingBasket,
  SquareDashedMousePointer,
  TrainFront,
  TreePine,
  UserRoundSearch,
  Volume2,
  X,
} from 'lucide-react'
import { EVALUATION_PROFILES, RESOLUTION_OPTIONS } from '../domain/config'
import {
  formatCriterionLabel,
  formatDataOrigin,
  formatDirectionalCheckpointName,
  formatGridMeters,
  formatProfileLabel,
  formatShortTimestamp,
  formatStageStatus,
  getCopy,
} from '../domain/i18n'
import type {
  AppLanguage,
  BasemapStyle,
  CheckpointScore,
  CrimeDataMode,
  Criterion,
  CriterionId,
  DataOrigin,
  EvaluationProfileId,
  LoadStage,
  LoadStageId,
  RegistryDataMode,
  ScoreScaleMode,
  ThemeMode,
} from '../domain/types'

export type SettingsContentProps = {
  criteria: Criterion[]
  activeProfileId: EvaluationProfileId | null
  scaleMode: ScoreScaleMode
  checkpointScores: CheckpointScore[]
  cellSizeMeters: number
  overlayOpacity: number
  showOverlay: boolean
  showPois: boolean
  isRegionSelectMode: boolean
  hasCustomRegion: boolean
  crimeDataMode: CrimeDataMode
  registryDataMode: RegistryDataMode
  dataOrigin: DataOrigin
  fetchedAt: string | null
  loadStages: Record<LoadStageId, LoadStage>
  isRefreshing: boolean
  language: AppLanguage
  theme: ThemeMode
  basemap: BasemapStyle
  isMobile: boolean
  onSelectProfile: (id: EvaluationProfileId) => void
  onResetProfile: () => void
  onChangeScaleMode: (mode: ScoreScaleMode) => void
  onUpdateCriterionWeight: (id: CriterionId, weight: number) => void
  onToggleCriterion: (id: CriterionId) => void
  onJumpToCheckpoint: (checkpoint: CheckpointScore) => void
  onChangeGridSize: (meters: number) => void
  onToggleOverlay: () => void
  onChangeOpacity: (opacity: number) => void
  onTogglePois: () => void
  onToggleRegionSelect: () => void
  onClearRegion: () => void
  onRefreshData: () => void
  onChangeTheme: (theme: ThemeMode) => void
  onChangeLanguage: (lang: AppLanguage) => void
  onChangeBasemap: (basemap: BasemapStyle) => void
}

const CRITERION_ICONS: Record<CriterionId, typeof TreePine> = {
  parks: TreePine,
  groceries: ShoppingBasket,
  noise: Volume2,
  transit: TrainFront,
  center: Building2,
  crime: ShieldAlert,
  registry: UserRoundSearch,
}

const STAGE_ORDER: readonly LoadStageId[] = ['osm', 'crime', 'noise', 'traffic', 'buildings', 'registry']

function scoreTextToken(score: number): string {
  if (score >= 70) return 'var(--tone-strong)'
  if (score >= 52) return 'var(--tone-balanced)'
  if (score >= 36) return 'var(--tone-caution)'
  return 'var(--tone-unsuitable)'
}

function growthTextToken(value: number): string {
  if (value >= 65) return 'var(--tone-growth-high)'
  if (value >= 40) return 'var(--tone-growth-mid)'
  return 'var(--tone-growth-low)'
}

export function SettingsContent({
  criteria,
  activeProfileId,
  scaleMode,
  checkpointScores,
  cellSizeMeters,
  overlayOpacity,
  showOverlay,
  showPois,
  isRegionSelectMode,
  hasCustomRegion,
  crimeDataMode,
  registryDataMode,
  dataOrigin,
  fetchedAt,
  loadStages,
  isRefreshing,
  language,
  theme,
  basemap,
  isMobile,
  onSelectProfile,
  onResetProfile,
  onChangeScaleMode,
  onUpdateCriterionWeight,
  onToggleCriterion,
  onJumpToCheckpoint,
  onChangeGridSize,
  onToggleOverlay,
  onChangeOpacity,
  onTogglePois,
  onToggleRegionSelect,
  onClearRegion,
  onRefreshData,
  onChangeTheme,
  onChangeLanguage,
  onChangeBasemap,
}: SettingsContentProps) {
  const copy = getCopy(language)
  const [areaTab, setAreaTab] = useState<'strong' | 'growth'>('strong')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const sourcesWellRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!sourcesOpen || !sourcesWellRef.current) return
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    sourcesWellRef.current.scrollIntoView({
      block: 'nearest',
      behavior: reduced ? 'auto' : 'smooth',
    })
  }, [sourcesOpen])

  // Capability-gate optional criteria whose backing datasets are empty.
  const visibleCriteria = useMemo(
    () =>
      criteria.filter((item) => {
        if (!item.optionalWhenEmpty) return true
        if (item.id === 'registry') return registryDataMode === 'live'
        if (item.id === 'crime') return crimeDataMode === 'live'
        return true
      }),
    [criteria, crimeDataMode, registryDataMode],
  )

  const enabledVisibleCount = useMemo(
    () => visibleCriteria.reduce((acc, c) => acc + (c.enabled ? 1 : 0), 0),
    [visibleCriteria],
  )

  const rankedAreas = useMemo(() => {
    const sorted = [...checkpointScores].sort((a, b) =>
      areaTab === 'strong' ? b.score - a.score : b.opportunityScore - a.opportunityScore,
    )
    return sorted.slice(0, 5)
  }, [checkpointScores, areaTab])

  const opacityPct = Math.round(overlayOpacity * 100)
  const timestampLabel = useMemo(() => formatShortTimestamp(fetchedAt, language), [fetchedAt, language])

  const visibleStages = useMemo(
    () =>
      STAGE_ORDER.filter((stageId) => {
        if (stageId === 'registry' && registryDataMode === 'empty') return false
        return true
      }),
    [registryDataMode],
  )

  return (
    <div className="settings-stack">
      {/* Profiles — clean 2x2 grid */}
      <section className="drawer-section" aria-label={copy.drawer.profile}>
        <div className="drawer-section-head">
          <h2 className="drawer-section-title">{copy.drawer.profile}</h2>
          {activeProfileId === null && (
            <button type="button" className="quiet-text-btn" onClick={onResetProfile}>
              <RotateCcw size={12} />
              <span>{copy.drawer.reset}</span>
            </button>
          )}
        </div>

        <div className="profile-grid" role="radiogroup" aria-label={copy.drawer.profile}>
          {EVALUATION_PROFILES.map((profile) => {
            const isActive = activeProfileId === profile.id
            return (
              <button
                key={profile.id}
                type="button"
                role="radio"
                aria-checked={isActive}
                className={`profile-btn${isActive ? ' is-active' : ''}`}
                onClick={() => onSelectProfile(profile.id)}
              >
                {formatProfileLabel(profile.id, language)}
              </button>
            )
          })}
        </div>

        {/* Score scale mode: Relative (robust p5-p95 spread) | Absolute (universal rubric) */}
        <div className="drawer-section-head scale-mode-row">
          <span className="drawer-section-title">{copy.drawer.scale}</span>
          <div className="compact-segmented" role="radiogroup" aria-label={copy.drawer.scale}>
            <button
              type="button"
              role="radio"
              aria-checked={scaleMode === 'relative'}
              className={`compact-segment-btn${scaleMode === 'relative' ? ' is-active' : ''}`}
              onClick={() => onChangeScaleMode('relative')}
            >
              {copy.drawer.scaleRelative}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={scaleMode === 'absolute'}
              className={`compact-segment-btn${scaleMode === 'absolute' ? ' is-active' : ''}`}
              onClick={() => onChangeScaleMode('absolute')}
            >
              {copy.drawer.scaleAbsolute}
            </button>
          </div>
        </div>
      </section>

      {/* Criteria Weights */}
      <section className="drawer-section" aria-label={copy.drawer.criteria}>
        <div className="drawer-section-head">
          <h2 className="drawer-section-title">{copy.drawer.criteria}</h2>
        </div>

        <div className="criteria-list">
          {visibleCriteria.map((criterion) => {
            const Icon = CRITERION_ICONS[criterion.id]
            const label = formatCriterionLabel(criterion.id, language)
            const weight = Math.max(0, Math.min(100, Math.round(criterion.weight)))
            const isLastEnabled = criterion.enabled && enabledVisibleCount <= 1
            return (
              <div
                key={criterion.id}
                className={`criterion-row${criterion.enabled ? '' : ' is-disabled'}`}
              >
                <div className="criterion-top">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={criterion.enabled}
                    aria-label={label}
                    disabled={isLastEnabled}
                    className={`criterion-toggle-btn${criterion.enabled ? ' is-on' : ''}`}
                    onClick={() => onToggleCriterion(criterion.id)}
                  >
                    <span className="criterion-check-indicator" aria-hidden="true">
                      {criterion.enabled && <Check size={10} strokeWidth={2.6} />}
                    </span>
                    <Icon size={13.5} className="criterion-icon" aria-hidden="true" />
                    <span className="criterion-label">{label}</span>
                  </button>
                  <span className="criterion-weight tabular-num">{weight}</span>
                </div>

                <div className="slider-wrap">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={2}
                    value={weight}
                    disabled={!criterion.enabled}
                    aria-label={`${label} ${weight}`}
                    className="neutral-slider"
                    style={{ '--range-pct': `${weight}%` } as React.CSSProperties}
                    onChange={(event) =>
                      onUpdateCriterionWeight(criterion.id, Number(event.target.value))
                    }
                  />
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* Top Areas — Strong | Growth */}
      <section className="drawer-section" aria-label={copy.drawer.topAreas}>
        <div className="drawer-section-head">
          <h2 className="drawer-section-title">{copy.drawer.topAreas}</h2>
          <div className="compact-segmented" role="tablist" aria-label={copy.drawer.topAreas}>
            <button
              type="button"
              role="tab"
              aria-selected={areaTab === 'strong'}
              className={`compact-segment-btn${areaTab === 'strong' ? ' is-active' : ''}`}
              onClick={() => setAreaTab('strong')}
            >
              {copy.drawer.strong}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={areaTab === 'growth'}
              className={`compact-segment-btn${areaTab === 'growth' ? ' is-active' : ''}`}
              onClick={() => setAreaTab('growth')}
            >
              {copy.drawer.growth}
            </button>
          </div>
        </div>

        {rankedAreas.length === 0 ? (
          <div className="drawer-empty-note">{copy.drawer.noAreas}</div>
        ) : (
          <div className="areas-list">
            {rankedAreas.map((cp) => {
              const displayValue = Math.round(
                areaTab === 'strong' ? cp.score : cp.opportunityScore,
              )
              const valueColor =
                areaTab === 'strong'
                  ? scoreTextToken(displayValue)
                  : growthTextToken(displayValue)
              return (
                <button
                  key={`${cp.name}-${cp.lat.toFixed(4)}-${cp.lng.toFixed(4)}`}
                  type="button"
                  className="area-row"
                  onClick={() => onJumpToCheckpoint(cp)}
                >
                  <span className="area-row-name">
                    {formatDirectionalCheckpointName(cp.name, language)}
                  </span>
                  <span className="area-row-score tabular-num" style={{ color: valueColor }}>
                    {displayValue}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </section>

      {/* Collapsible Advanced: Grid, Opacity, POIs, Custom Area, Sources */}
      <section className="drawer-section" aria-label={copy.drawer.advanced}>
        <button
          type="button"
          className="disclosure-trigger"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
        >
          <span className="drawer-section-title">{copy.drawer.advanced}</span>
          <ChevronDown
            size={16}
            className={`disclosure-chevron${advancedOpen ? ' is-open' : ''}`}
            aria-hidden="true"
          />
        </button>

        {advancedOpen && (
          <div className="advanced-body">
            {/* Grid resolution — immediate apply */}
            <div className="advanced-block">
              <div className="advanced-label-row">
                <span className="advanced-label">{copy.drawer.gridResolution}</span>
              </div>
              <div
                className="grid-segmented"
                role="radiogroup"
                aria-label={copy.drawer.gridResolution}
              >
                {RESOLUTION_OPTIONS.map((size) => {
                  const isActive = cellSizeMeters === size
                  return (
                    <button
                      key={size}
                      type="button"
                      role="radio"
                      aria-checked={isActive}
                      className={`grid-segment-btn tabular-num${isActive ? ' is-active' : ''}`}
                      onClick={() => onChangeGridSize(size)}
                    >
                      {formatGridMeters(size, language)}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Overlay visibility + opacity */}
            <div className="advanced-block">
              <div className="switch-row">
                <span className="advanced-label">{copy.drawer.heatmapOverlay}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showOverlay}
                  aria-label={copy.drawer.heatmapOverlay}
                  className={`toggle-switch${showOverlay ? ' is-on' : ''}`}
                  onClick={onToggleOverlay}
                >
                  <span className="toggle-switch-track">
                    <span className="toggle-switch-knob" />
                  </span>
                </button>
              </div>

              <div className={`opacity-control${showOverlay ? '' : ' is-disabled'}`}>
                <div className="advanced-label-row">
                  <span className="advanced-sublabel">{copy.drawer.opacity}</span>
                  <span className="advanced-value tabular-num">{opacityPct}%</span>
                </div>
                <div className="slider-wrap">
                  <input
                    type="range"
                    min={15}
                    max={85}
                    step={1}
                    value={opacityPct}
                    disabled={!showOverlay}
                    aria-label={`${copy.drawer.opacity} ${opacityPct}%`}
                    className="neutral-slider"
                    style={
                      { '--range-pct': `${((opacityPct - 15) / 70) * 100}%` } as React.CSSProperties
                    }
                    onChange={(event) => onChangeOpacity(Number(event.target.value) / 100)}
                  />
                </div>
              </div>
            </div>

            {/* Show POIs */}
            <div className="switch-row">
              <span className="advanced-label">{copy.drawer.showPois}</span>
              <button
                type="button"
                role="switch"
                aria-checked={showPois}
                aria-label={copy.drawer.showPois}
                className={`toggle-switch${showPois ? ' is-on' : ''}`}
                onClick={onTogglePois}
              >
                <span className="toggle-switch-track">
                  <span className="toggle-switch-knob" />
                </span>
              </button>
            </div>

            {/* Mobile-accessible Display Preferences (removed from mobile map corner to declutter) */}
            {isMobile && (
              <div className="advanced-block">
                <div className="switch-row">
                  <span className="advanced-label">{copy.drawer.theme}</span>
                  <div className="compact-segmented" role="radiogroup" aria-label={copy.drawer.theme}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={theme === 'dark'}
                      className={`compact-segment-btn${theme === 'dark' ? ' is-active' : ''}`}
                      onClick={() => onChangeTheme('dark')}
                    >
                      {copy.drawer.themeDark}
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={theme === 'light'}
                      className={`compact-segment-btn${theme === 'light' ? ' is-active' : ''}`}
                      onClick={() => onChangeTheme('light')}
                    >
                      {copy.drawer.themeLight}
                    </button>
                  </div>
                </div>

                <div className="switch-row">
                  <span className="advanced-label">{copy.drawer.language}</span>
                  <div className="compact-segmented" role="radiogroup" aria-label={copy.drawer.language}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={language === 'en'}
                      className={`compact-segment-btn${language === 'en' ? ' is-active' : ''}`}
                      onClick={() => onChangeLanguage('en')}
                    >
                      EN
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={language === 'ru'}
                      className={`compact-segment-btn${language === 'ru' ? ' is-active' : ''}`}
                      onClick={() => onChangeLanguage('ru')}
                    >
                      RU
                    </button>
                  </div>
                </div>

                <div className="switch-row">
                  <span className="advanced-label">{copy.drawer.basemap}</span>
                  <div className="compact-segmented" role="radiogroup" aria-label={copy.drawer.basemap}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={basemap === 'clean'}
                      className={`compact-segment-btn${basemap === 'clean' ? ' is-active' : ''}`}
                      onClick={() => onChangeBasemap('clean')}
                    >
                      {copy.drawer.basemapClean}
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={basemap === 'osm'}
                      className={`compact-segment-btn${basemap === 'osm' ? ' is-active' : ''}`}
                      onClick={() => onChangeBasemap('osm')}
                    >
                      {copy.drawer.basemapOsm}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Draw custom area / Clear */}
            <div className="advanced-actions-row">
              <button
                type="button"
                className={`tonal-action-btn${isRegionSelectMode ? ' is-active' : ''}`}
                onClick={onToggleRegionSelect}
              >
                <SquareDashedMousePointer size={15} />
                <span>{isRegionSelectMode ? copy.drawer.cancelDraw : copy.drawer.drawArea}</span>
              </button>

              {hasCustomRegion && (
                <button type="button" className="tonal-action-btn" onClick={onClearRegion}>
                  <X size={15} />
                  <span>{copy.drawer.clearArea}</span>
                </button>
              )}
            </div>

            {/* Data sources & freshness popover/disclosure */}
            <div className="sources-footer">
              <div className="sources-summary-row">
                <div className="sources-meta">
                  <span className="sources-origin">{formatDataOrigin(dataOrigin, language)}</span>
                  {timestampLabel && (
                    <span className="sources-time tabular-num">{timestampLabel}</span>
                  )}
                </div>
                <button
                  type="button"
                  className={`mini-icon-btn${sourcesOpen ? ' is-active' : ''}`}
                  aria-label={copy.drawer.sourcesInfo}
                  aria-expanded={sourcesOpen}
                  title={copy.drawer.sourcesInfo}
                  onClick={() => setSourcesOpen((prev) => !prev)}
                >
                  <Info size={15} />
                </button>
              </div>

              {sourcesOpen && (
                <div
                  ref={sourcesWellRef}
                  className="sources-detail-well"
                  role="region"
                  aria-label={copy.drawer.dataSources}
                >
                  {visibleStages.map((stageId) => {
                    const stage = loadStages[stageId]
                    return (
                      <div key={stageId} className="source-detail-row">
                        <span className="source-detail-name">{copy.stageNames[stageId]}</span>
                        <span className="source-detail-status">
                          {formatStageStatus(stage.status, language)}
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}

              <button
                type="button"
                className="tonal-action-btn refresh-data-btn"
                disabled={isRefreshing}
                onClick={onRefreshData}
              >
                <RefreshCw size={14} className={isRefreshing ? 'spin-icon' : undefined} />
                <span>{isRefreshing ? copy.drawer.refreshing : copy.drawer.refreshData}</span>
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

export type SettingsDrawerProps = SettingsContentProps & {
  isOpen: boolean
}

export function SettingsDrawer({ isOpen, ...contentProps }: SettingsDrawerProps) {
  const copy = getCopy(contentProps.language)
  if (!isOpen) return null

  return (
    <aside className="floating-drawer" aria-label={copy.drawer.title}>
      <div className="floating-panel-scroll">
        <SettingsContent {...contentProps} />
      </div>
    </aside>
  )
}
