import { useMemo } from 'react'
import { Download, Pin, X } from 'lucide-react'
import { cssColorForScore } from '../domain/colorScale'
import {
  formatCoords,
  formatCriterionLabel,
  formatFactorDetail,
  formatHeroBand,
  formatSnappedNote,
  getCopy,
} from '../domain/i18n'
import type {
  AppLanguage,
  CrimeDataMode,
  LatLng,
  LayerMode,
  PointAnalysis,
  RegistryDataMode,
  SavedSite,
} from '../domain/types'

export type PointInspectorBodyProps = {
  areaTitle: string
  selectedPoint: LatLng
  analysis: PointAnalysis | null
  layerMode: LayerMode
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

function riskTextToken(risk: number): string {
  if (risk >= 65) return 'var(--tone-unsuitable)'
  if (risk >= 45) return 'var(--tone-caution)'
  if (risk >= 25) return 'var(--tone-balanced)'
  return 'var(--tone-strong)'
}

function growthTextToken(value: number): string {
  if (value >= 65) return 'var(--tone-growth-high)'
  if (value >= 40) return 'var(--tone-growth-mid)'
  return 'var(--tone-growth-low)'
}

export function PointInspectorBody({
  areaTitle,
  selectedPoint,
  analysis,
  layerMode,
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

  const riskToneStyle =
    analysis && analysis.riskScore >= 65
      ? { color: 'var(--tone-unsuitable)' }
      : analysis && analysis.riskScore >= 45
        ? { color: 'var(--tone-caution)' }
        : undefined

  const heroValue = analysis
    ? layerMode === 'risk'
      ? Math.round(analysis.riskScore)
      : layerMode === 'opportunity'
        ? Math.round(analysis.opportunityScore)
        : Math.round(analysis.score)
    : null

  const heroColor =
    heroValue === null
      ? undefined
      : layerMode === 'risk'
        ? riskTextToken(heroValue)
        : layerMode === 'opportunity'
          ? growthTextToken(heroValue)
          : scoreTextToken(heroValue)

  const heroLabel = analysis
    ? layerMode === 'risk'
      ? copy.layers.risk
      : layerMode === 'opportunity'
        ? copy.layers.opportunity
        : formatHeroBand(analysis, language)
    : null

  return (
    <div className="inspector-body">
      {/* Unified Single-Row Hero Header (Desktop) */}
      {showHeader && !hideHeroSummary && (
        <div className="inspector-hero-wrap">
          <div className="inspector-hero-header">
            {analysis && heroValue !== null ? (
              <span
                className="inspector-hero-score tabular-num"
                style={{ color: heroColor }}
              >
                {heroValue}
              </span>
            ) : (
              <span className="skeleton-bone skeleton-score" aria-hidden="true" />
            )}

            <div className="inspector-hero-copy">
              <h2 className="inspector-area-title">{areaTitle}</h2>
              {analysis && heroLabel ? (
                <div className="inspector-meta-line tabular-num">
                  <span className="inspector-meta-band">{heroLabel}</span>
                  {layerMode === 'suitability' ? (
                    <span className="inspector-meta-risk" style={riskToneStyle}>
                      {copy.inspector.risk} {Math.round(analysis.riskScore)}
                    </span>
                  ) : (
                    <span className="inspector-meta-risk">
                      {copy.inspector.score} {Math.round(analysis.score)}
                    </span>
                  )}
                  <span className="inspector-meta-conf">{Math.round(analysis.confidence)}%</span>
                </div>
              ) : (
                <span className="skeleton-bone skeleton-line-md" aria-hidden="true" />
              )}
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
                <Pin size={14} />
              </button>
              {showCloseButton && onClose && (
                <button
                  type="button"
                  className="mini-icon-btn"
                  aria-label={copy.inspector.close}
                  title={copy.inspector.close}
                  onClick={onClose}
                >
                  <X size={15} />
                </button>
              )}
            </div>
          </div>

          {analysis?.snappedFrom && (
            <div className="inspector-snap-note tabular-num">
              {formatSnappedNote(analysis.snappedFrom.distanceMeters, language)}
            </div>
          )}
        </div>
      )}

      {/* Compact Meta Strip inside Mobile Expanded Sheet (avoids duplicating sticky peek hero) */}
      {hideHeroSummary && analysis && (
        <div className="inspector-meta-line inspector-meta-line--mobile tabular-num">
          {analysis.snappedFrom && heroLabel && (
            <span className="inspector-meta-band">{heroLabel}</span>
          )}
          {layerMode === 'suitability' ? (
            <span className="inspector-meta-risk" style={riskToneStyle}>
              {copy.inspector.risk} {Math.round(analysis.riskScore)}
            </span>
          ) : (
            <span className="inspector-meta-risk">
              {copy.inspector.score} {Math.round(analysis.score)}
            </span>
          )}
          <span className="inspector-meta-conf">
            {copy.inspector.confidence} {Math.round(analysis.confidence)}%
          </span>
        </div>
      )}

      {!analysis ? (
        <div className="inspector-skeleton" aria-hidden="true">
          <div className="skeleton-rows">
            <div className="skeleton-bone skeleton-row" />
            <div className="skeleton-bone skeleton-row" />
            <div className="skeleton-bone skeleton-row" />
            <div className="skeleton-bone skeleton-row" />
            <div className="skeleton-bone skeleton-row" />
          </div>
        </div>
      ) : (
        visibleFactors.length > 0 && (
          <div className="factor-list" aria-label={copy.inspector.factors}>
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
                  <div className="factor-detail tabular-num">{detailText}</div>
                </div>
              )
            })}
          </div>
        )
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

      {/* Quiet Micro Footer: Coordinates + Export JSON */}
      <footer className="inspector-footer">
        <span className="inspector-coords tabular-num">{formatCoords(selectedPoint)}</span>
        <button
          type="button"
          className="inspector-export-btn"
          disabled={!analysis}
          onClick={onExportJson}
        >
          <Download size={12.5} aria-hidden="true" />
          <span>{copy.inspector.exportJson}</span>
        </button>
      </footer>
    </div>
  )
}

export type PointInspectorProps = Omit<
  PointInspectorBodyProps,
  'showHeader' | 'showCloseButton' | 'hideHeroSummary'
> & {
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
          hideHeroSummary={false}
          onClose={onClose}
        />
      </div>
    </aside>
  )
}
