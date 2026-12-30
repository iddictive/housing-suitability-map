import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Building2,
  Check,
  Download,
  Home,
  Pin,
  ShieldAlert,
  ShoppingBasket,
  TrainFront,
  TreePine,
  UserRoundSearch,
  Volume2,
  X,
} from 'lucide-react'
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
  CriterionId,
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

const FACTOR_ICONS: Record<CriterionId | 'land', typeof TreePine> = {
  parks: TreePine,
  groceries: ShoppingBasket,
  noise: Volume2,
  transit: TrainFront,
  center: Building2,
  crime: ShieldAlert,
  registry: UserRoundSearch,
  land: Home,
}

function scoreTextToken(score: number): string {
  if (score >= 86) return 'var(--tone-top)'
  if (score >= 70) return 'var(--tone-strong)'
  if (score >= 52) return 'var(--tone-balanced)'
  if (score >= 36) return 'var(--tone-caution)'
  return 'var(--tone-unsuitable)'
}

function scoreFillToken(score: number): string {
  if (score >= 86) return 'var(--tone-top-fill)'
  if (score >= 70) return 'var(--tone-strong-fill)'
  if (score >= 52) return 'var(--tone-balanced-fill)'
  if (score >= 36) return 'var(--tone-caution-fill)'
  return 'var(--tone-unsuitable-fill)'
}

function scoreWashToken(score: number): string {
  if (score >= 86) return 'var(--tone-top-wash)'
  if (score >= 70) return 'var(--tone-strong-wash)'
  if (score >= 52) return 'var(--tone-balanced-wash)'
  if (score >= 36) return 'var(--tone-caution-wash)'
  return 'var(--tone-unsuitable-wash)'
}

function riskTextToken(risk: number): string {
  if (risk >= 65) return 'var(--tone-unsuitable)'
  if (risk >= 45) return 'var(--tone-caution)'
  if (risk >= 25) return 'var(--tone-balanced)'
  return 'var(--tone-strong)'
}

function riskWashToken(risk: number): string {
  if (risk >= 65) return 'var(--tone-unsuitable-wash)'
  if (risk >= 45) return 'var(--tone-caution-wash)'
  if (risk >= 25) return 'var(--tone-balanced-wash)'
  return 'var(--tone-strong-wash)'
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
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const [copiedCoords, setCopiedCoords] = useState(false)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const visibleFactors = useMemo(() => {
    if (!analysis) return []
    return analysis.factors.filter((factor) => {
      if (factor.id === 'registry' && registryDataMode === 'empty') return false
      if (factor.id === 'crime' && crimeDataMode === 'empty' && !factor.metrics.hasData) return false
      return true
    })
  }, [analysis, crimeDataMode, registryDataMode])

  // Dynamic top/bottom scroll alpha mask for desktop inspector scroll container
  useEffect(() => {
    if (hideHeroSummary) return
    const el = scrollRef.current
    if (!el) return

    const syncMask = () => {
      const { scrollTop, clientHeight, scrollHeight } = el
      const canScroll = scrollHeight > clientHeight + 2
      el.classList.toggle('has-scroll-top', canScroll && scrollTop > 2)
      el.classList.toggle(
        'has-scroll-bottom',
        canScroll && scrollTop + clientHeight < scrollHeight - 2,
      )
    }

    syncMask()
    el.addEventListener('scroll', syncMask, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncMask) : null
    ro?.observe(el)
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(syncMask) : null
    mo?.observe(el, { childList: true, subtree: true })

    return () => {
      el.removeEventListener('scroll', syncMask)
      ro?.disconnect()
      mo?.disconnect()
    }
  }, [hideHeroSummary])

  const coordsText = formatCoords(selectedPoint)

  const handleCopyCoords = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(coordsText).catch(() => {
        // Ignore clipboard permission errors
      })
    }
    setCopiedCoords(true)
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedCoords(false)
      copyTimerRef.current = null
    }, 1500)
  }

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

  const heroWash =
    heroValue === null
      ? undefined
      : layerMode === 'risk'
        ? riskWashToken(heroValue)
        : layerMode === 'opportunity'
          ? 'var(--tone-growth-wash)'
          : scoreWashToken(heroValue)

  const heroLabel = analysis
    ? layerMode === 'risk'
      ? copy.layers.risk
      : layerMode === 'opportunity'
        ? copy.layers.opportunity
        : formatHeroBand(analysis, language)
    : null

  const factorsAndPins = (
    <>
      {!analysis ? (
        <div className="inspector-skeleton" aria-hidden="true">
          <div className="skeleton-rows">
            <div className="skeleton-bone skeleton-tile-row" />
            <div className="skeleton-bone skeleton-tile-row" />
            <div className="skeleton-bone skeleton-tile-row" />
            <div className="skeleton-bone skeleton-tile-row" />
            <div className="skeleton-bone skeleton-tile-row" />
          </div>
        </div>
      ) : (
        visibleFactors.length > 0 && (
          <div className="factor-list" aria-label={copy.inspector.factors}>
            {visibleFactors.map((factor) => {
              const Icon = FACTOR_ICONS[factor.id]
              const rounded = Math.max(0, Math.min(100, Math.round(factor.score)))
              const detailText = formatFactorDetail(factor, language)
              return (
                <div key={factor.id} className="factor-meter-tile">
                  <div
                    className="factor-meter-fill"
                    aria-hidden="true"
                    style={{
                      width: `${rounded}%`,
                      backgroundColor: scoreFillToken(rounded),
                    }}
                  />
                  <div className="factor-tile-content">
                    <div className="factor-tile-head">
                      <span className="factor-tile-title-wrap">
                        <Icon size={14} className="factor-tile-icon" aria-hidden="true" />
                        <span className="factor-name">
                          {formatCriterionLabel(factor.id, language)}
                        </span>
                      </span>
                      <span
                        className="factor-score tabular-num"
                        style={{ color: scoreTextToken(rounded) }}
                      >
                        {rounded}
                      </span>
                    </div>
                    <span className="factor-detail tabular-num" title={detailText}>
                      {detailText}
                    </span>
                  </div>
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
                    style={{ color: scoreTextToken(Math.round(site.score)) }}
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
    </>
  )

  // Inside MobileBottomSheet (single scroll owner is .mobile-sheet-body)
  if (hideHeroSummary) {
    return (
      <div className="inspector-body inspector-body--mobile">
        {analysis && (
          <div className="mobile-point-summary-bar">
            <div className="mobile-point-stats tabular-num">
              {layerMode === 'suitability' ? (
                <span className="summary-stat">
                  <span className="summary-stat-label">{copy.inspector.risk}</span>
                  <span className="summary-stat-val">{Math.round(analysis.riskScore)}</span>
                </span>
              ) : (
                <span className="summary-stat">
                  <span className="summary-stat-label">{copy.inspector.score}</span>
                  <span className="summary-stat-val">{Math.round(analysis.score)}</span>
                </span>
              )}
              <span className="summary-stat">
                <span className="summary-stat-label">{copy.inspector.confidence}</span>
                <span className="summary-stat-val">{Math.round(analysis.confidence)}</span>
              </span>
            </div>

            <button
              type="button"
              className="mini-icon-btn"
              aria-label={copy.inspector.exportJson}
              title={copy.inspector.exportJson}
              onClick={onExportJson}
            >
              <Download size={16} />
            </button>
          </div>
        )}
        {factorsAndPins}
      </div>
    )
  }

  // Desktop floating Place Card: clean place header + recessed hero strip + tactile filled-meter tiles
  return (
    <div className="inspector-shell">
      {showHeader && (
        <div className="inspector-top">
          <div className="inspector-place-head">
            <div className="inspector-place-copy">
              <h2 className="inspector-area-title">{areaTitle}</h2>
              {analysis?.snappedFrom ? (
                <div className="inspector-place-sub tabular-num" title={coordsText}>
                  {formatSnappedNote(analysis.snappedFrom.distanceMeters, language)}
                </div>
              ) : (
                <button
                  type="button"
                  className="inspector-coords-btn tabular-num"
                  title={coordsText}
                  onClick={handleCopyCoords}
                >
                  <span>{coordsText}</span>
                  {copiedCoords && <Check size={11} className="coords-check-icon" aria-hidden="true" />}
                </button>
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
              <button
                type="button"
                className="mini-icon-btn"
                aria-label={copy.inspector.exportJson}
                title={copy.inspector.exportJson}
                disabled={!analysis}
                onClick={onExportJson}
              >
                <Download size={14} />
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

          {/* Recessed L-1 Balanced Hero Score Strip with soft ambient score tint */}
          <div
            className="inspector-hero-strip"
            style={heroWash ? ({ '--hero-wash': heroWash } as React.CSSProperties) : undefined}
          >
            {analysis && heroValue !== null && heroLabel ? (
              <>
                <div className="inspector-hero-left">
                  <span
                    className="inspector-hero-score tabular-num"
                    style={{ color: heroColor }}
                  >
                    {heroValue}
                  </span>
                  <span className="inspector-hero-verdict">{heroLabel}</span>
                </div>

                <div className="inspector-hero-stats tabular-num">
                  <div className="hero-stat-row">
                    <span className="summary-stat-label">
                      {layerMode === 'suitability' ? copy.inspector.risk : copy.inspector.score}
                    </span>
                    <span className="summary-stat-val">
                      {layerMode === 'suitability'
                        ? Math.round(analysis.riskScore)
                        : Math.round(analysis.score)}
                    </span>
                  </div>
                  <div className="hero-stat-row">
                    <span className="summary-stat-label">{copy.inspector.confidence}</span>
                    <span className="summary-stat-val">{Math.round(analysis.confidence)}</span>
                  </div>
                </div>
              </>
            ) : (
              <div className="inspector-hero-skeleton" aria-hidden="true">
                <span className="skeleton-bone skeleton-score" />
                <span className="skeleton-bone skeleton-line-md" />
              </div>
            )}
          </div>
        </div>
      )}

      <div ref={scrollRef} className="inspector-scroll scroll-mask">
        {factorsAndPins}
      </div>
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
      <PointInspectorBody
        {...bodyProps}
        showHeader
        showCloseButton
        hideHeroSummary={false}
        onClose={onClose}
      />
    </aside>
  )
}
