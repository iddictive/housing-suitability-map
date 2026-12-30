import { useMemo } from 'react'
import { Download, Pin, X } from 'lucide-react'
import { cssColorForScore } from '../domain/colorScale'
import {
  formatBandLabel,
  formatCoords,
  formatCriterionLabel,
  formatFactorDetail,
  formatSnappedNote,
  formatVerdict,
  getCopy,
} from '../domain/i18n'
import type {
  AppLanguage,
  CrimeDataMode,
  LatLng,
  PointAnalysis,
  RegistryDataMode,
  SavedSite,
} from '../domain/types'

export type PointInspectorBodyProps = {
  areaTitle: string
  selectedPoint: LatLng
  analysis: PointAnalysis | null
  isPinned: boolean
  savedSites: SavedSite[]
  registryDataMode: RegistryDataMode
  crimeDataMode: CrimeDataMode
  language: AppLanguage
  showHeader?: boolean
  showCloseButton?: boolean
  hideHeroSummary?: boolean
  onTogglePin: () => void
  onExportJson: () => void
  onClose?: () => void
  onSelectSavedSite: (site: SavedSite) => void
  onRemoveSavedSite: (id: string) => void
}

function scoreTextToken(score: number): string {
  if (score >= 70) return 'var(--tone-strong)'
  if (score >= 52) return 'var(--tone-balanced)'
  if (score >= 36) return 'var(--tone-caution)'
  return 'var(--tone-unsuitable)'
}

export function PointInspectorBody({
  areaTitle,
  selectedPoint,
  analysis,
  isPinned,
  savedSites,
  registryDataMode,
  crimeDataMode,
  language,
  showHeader = true,
  showCloseButton = false,
  hideHeroSummary = false,
  onTogglePin,
  onExportJson,
  onClose,
  onSelectSavedSite,
  onRemoveSavedSite,
}: PointInspectorBodyProps) {
  const copy = getCopy(language)

  const visibleFactors = useMemo(() => {
    if (!analysis) return []
    return analysis.factors.filter((factor) => {
      if (factor.id === 'registry' && registryDataMode === 'empty') return false
      if (factor.id === 'crime' && crimeDataMode === 'empty' && !factor.metrics.hasData) return false
      return true
    })
  }, [analysis, crimeDataMode, registryDataMode])

  const showDrivers =
    analysis !== null &&
    !analysis.isWater &&
    !analysis.isExcluded &&
    analysis.strongestFactor.id !== analysis.weakestFactor.id

  return (
    <div className="inspector-body">
      {showHeader && (
        <div className="inspector-header">
          <div className="inspector-title-group">
            <h2 className="inspector-area-title">{areaTitle}</h2>
            <div className="inspector-coords tabular-num">{formatCoords(selectedPoint)}</div>
          </div>

          <div className="inspector-header-actions">
            <button
              type="button"
              className={`mini-icon-btn${isPinned ? ' is-active' : ''}`}
              aria-label={isPinned ? copy.inspector.unpin : copy.inspector.pin}
              aria-pressed={isPinned}
              title={isPinned ? copy.inspector.unpin : copy.inspector.pin}
              disabled={!analysis}
              onClick={onTogglePin}
            >
              <Pin size={15} />
            </button>
            <button
              type="button"
              className="mini-icon-btn"
              aria-label={copy.inspector.exportJson}
              title={copy.inspector.exportJson}
              disabled={!analysis}
              onClick={onExportJson}
            >
              <Download size={15} />
            </button>
            {showCloseButton && onClose && (
              <button
                type="button"
                className="mini-icon-btn"
                aria-label={copy.inspector.close}
                title={copy.inspector.close}
                onClick={onClose}
              >
                <X size={16} />
              </button>
            )}
          </div>
        </div>
      )}

      {!analysis ? (
        <div className="inspector-skeleton" aria-hidden="true">
          {!hideHeroSummary && (
            <div className="skeleton-hero">
              <div className="skeleton-bone skeleton-score" />
              <div className="skeleton-hero-lines">
                <div className="skeleton-bone skeleton-line-md" />
                <div className="skeleton-bone skeleton-line-lg" />
              </div>
            </div>
          )}
          <div className="skeleton-pair">
            <div className="skeleton-bone skeleton-tile" />
            <div className="skeleton-bone skeleton-tile" />
          </div>
          <div className="skeleton-rows">
            <div className="skeleton-bone skeleton-row" />
            <div className="skeleton-bone skeleton-row" />
            <div className="skeleton-bone skeleton-row" />
            <div className="skeleton-bone skeleton-row" />
          </div>
        </div>
      ) : (
        <>
          {/* Hero 2-Line Score Block (summary hidden inside mobile sheet where sticky peek owns score + verdict) */}
          <div className="inspector-hero">
            {!hideHeroSummary && (
              <div className="inspector-hero-main">
                <span
                  className="inspector-hero-score tabular-num"
                  style={{ color: scoreTextToken(analysis.score) }}
                >
                  {Math.round(analysis.score)}
                </span>
                <div className="inspector-hero-verdict-group">
                  <div className="inspector-band-label">
                    {formatBandLabel(analysis.bandId, language)}
                  </div>
                  <div className="inspector-verdict">{formatVerdict(analysis, language)}</div>
                </div>
              </div>
            )}

            {!hideHeroSummary && analysis.snappedFrom && (
              <div className="inspector-snap-note tabular-num">
                {formatSnappedNote(analysis.snappedFrom.distanceMeters, language)}
              </div>
            )}

            <div className="inspector-metric-strip">
              <div className="metric-pair">
                <span
                  className="metric-pair-value tabular-num"
                  style={
                    analysis.riskScore >= 60
                      ? { color: 'var(--tone-unsuitable)' }
                      : analysis.riskScore >= 40
                        ? { color: 'var(--tone-caution)' }
                        : undefined
                  }
                >
                  {Math.round(analysis.riskScore)}
                </span>
                <span className="metric-pair-label">{copy.inspector.risk}</span>
              </div>
              <div className="metric-pair">
                <span className="metric-pair-value tabular-num">
                  {Math.round(analysis.confidence)}%
                </span>
                <span className="metric-pair-label">{copy.inspector.confidence}</span>
              </div>
            </div>
          </div>

          {/* Strongest & Weakest Drivers */}
          {showDrivers && (
            <div className="drivers-grid">
              <div className="driver-cell">
                <span className="driver-label">{copy.inspector.strongest}</span>
                <div className="driver-value-row">
                  <span className="driver-name">
                    {formatCriterionLabel(analysis.strongestFactor.id, language)}
                  </span>
                  <span
                    className="driver-score tabular-num"
                    style={{ color: scoreTextToken(analysis.strongestFactor.score) }}
                  >
                    {Math.round(analysis.strongestFactor.score)}
                  </span>
                </div>
              </div>

              <div className="driver-cell">
                <span className="driver-label">{copy.inspector.weakest}</span>
                <div className="driver-value-row">
                  <span className="driver-name">
                    {formatCriterionLabel(analysis.weakestFactor.id, language)}
                  </span>
                  <span
                    className="driver-score tabular-num"
                    style={{ color: scoreTextToken(analysis.weakestFactor.score) }}
                  >
                    {Math.round(analysis.weakestFactor.score)}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Factor Breakdown */}
          {visibleFactors.length > 0 && (
            <section className="inspector-section" aria-label={copy.inspector.factors}>
              <h3 className="inspector-section-title">{copy.inspector.factors}</h3>
              <div className="factor-list">
                {visibleFactors.map((factor) => {
                  const rounded = Math.max(0, Math.min(100, Math.round(factor.score)))
                  const barColor = cssColorForScore(rounded)
                  const detailText = formatFactorDetail(factor, language)
                  return (
                    <div key={factor.id} className="factor-row">
                      <div className="factor-row-head">
                        <span className="factor-name">
                          {formatCriterionLabel(factor.id, language)}
                        </span>
                        <span className="factor-detail-inline tabular-num" title={detailText}>
                          {detailText}
                        </span>
                        <span className="factor-score tabular-num">{rounded}</span>
                      </div>
                      <div className="factor-bar-track" aria-hidden="true">
                        <div
                          className="factor-bar-fill"
                          style={{
                            width: `${rounded}%`,
                            backgroundColor: barColor,
                          }}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          )}
        </>
      )}

      {/* Pinned Sites — rendered only when >= 1 pin exists */}
      {savedSites.length > 0 && (
        <section className="inspector-section" aria-label={copy.inspector.pinnedSites}>
          <div className="inspector-section-head">
            <h3 className="inspector-section-title">{copy.inspector.pinnedSites}</h3>
            <span className="inspector-count tabular-num">{savedSites.length}</span>
          </div>

          <div className="pinned-list">
            {savedSites.map((site) => (
              <div key={site.id} className="pinned-row">
                <button
                  type="button"
                  className="pinned-row-main"
                  onClick={() => onSelectSavedSite(site)}
                >
                  <span className="pinned-row-info">
                    <span className="pinned-row-name">{site.name}</span>
                    <span className="pinned-row-coords tabular-num">
                      {formatCoords(site.point)}
                    </span>
                  </span>
                  <span
                    className="pinned-row-score tabular-num"
                    style={{ color: scoreTextToken(site.score) }}
                  >
                    {Math.round(site.score)}
                  </span>
                </button>
                <button
                  type="button"
                  className="pinned-remove-btn"
                  aria-label={`${copy.inspector.removePin} ${site.name}`}
                  onClick={() => onRemoveSavedSite(site.id)}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

export type PointInspectorProps = Omit<PointInspectorBodyProps, 'showHeader' | 'showCloseButton'> & {
  isOpen: boolean
  onClose: () => void
}

export function PointInspector({ isOpen, onClose, ...bodyProps }: PointInspectorProps) {
  const copy = getCopy(bodyProps.language)
  if (!isOpen) return null

  return (
    <aside className="floating-inspector" aria-label={copy.inspector.title}>
      <div className="floating-panel-scroll">
        <PointInspectorBody
          {...bodyProps}
          showHeader
          showCloseButton
          onClose={onClose}
        />
      </div>
    </aside>
  )
}
