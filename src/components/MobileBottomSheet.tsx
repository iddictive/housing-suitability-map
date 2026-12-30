import { useRef, useState } from 'react'
import { Pin } from 'lucide-react'
import { formatCoords, formatHeroBand, formatSnappedNote, getCopy } from '../domain/i18n'
import type { AppLanguage, LatLng, LayerMode, PointAnalysis } from '../domain/types'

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

export type SheetDetent = 'peek' | 'half' | 'full'
export type MobileSheetTab = 'point' | 'filters'

export type MobileBottomSheetProps = {
  detent: SheetDetent
  activeTab: MobileSheetTab
  isHiddenForSearch: boolean
  areaTitle: string
  selectedPoint: LatLng
  analysis: PointAnalysis | null
  layerMode: LayerMode
  isPinned: boolean
  language: AppLanguage
  onChangeDetent: (detent: SheetDetent) => void
  onChangeTab: (tab: MobileSheetTab) => void
  onTogglePin: () => void
  pointContent: React.ReactNode
  filtersContent: React.ReactNode
}

const DETENT_ORDER: readonly SheetDetent[] = ['peek', 'half', 'full']

export function MobileBottomSheet({
  detent,
  activeTab,
  isHiddenForSearch,
  areaTitle,
  selectedPoint,
  analysis,
  layerMode,
  isPinned,
  language,
  onChangeDetent,
  onChangeTab,
  onTogglePin,
  pointContent,
  filtersContent,
}: MobileBottomSheetProps) {
  const copy = getCopy(language)
  const [dragOffsetY, setDragOffsetY] = useState(0)
  const [isDragging, setIsDragging] = useState(false)

  const dragRef = useRef<{
    pointerId: number
    startY: number
    startTime: number
    moved: boolean
    captured: boolean
  } | null>(null)
  const suppressClickRef = useRef(false)

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    // Let buttons inside the peek row (Pin, Point/Filters tabs, summary) handle taps cleanly.
    if (target.closest('.mobile-sheet-peek-row button')) {
      return
    }
    // Defer setPointerCapture until real vertical drag (>6px) so tap clicks on grabber fire natively.
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startTime: performance.now(),
      moved: false,
      captured: false,
    }
    suppressClickRef.current = false
    setDragOffsetY(0)
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = dragRef.current
    if (!state || state.pointerId !== event.pointerId) return
    const delta = event.clientY - state.startY
    if (!state.moved && Math.abs(delta) > 6) {
      state.moved = true
      setIsDragging(true)
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
        state.captured = true
      } catch {
        // Ignore if pointer cannot be captured
      }
    }
    if (!state.moved) return
    // Clamp upward drag when already full, downward drag when already peek
    const clamped =
      detent === 'full'
        ? Math.max(-24, delta)
        : detent === 'peek'
          ? Math.min(24, delta)
          : delta
    setDragOffsetY(clamped)
  }

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = dragRef.current
    if (!state || state.pointerId !== event.pointerId) return
    dragRef.current = null

    if (state.captured) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch {
        // Ignore already-released pointer
      }
    }

    const deltaY = event.clientY - state.startY
    const elapsedMs = Math.max(16, performance.now() - state.startTime)
    const velocity = deltaY / elapsedMs // positive = downward, negative = upward

    setIsDragging(false)
    setDragOffsetY(0)

    if (!state.moved) {
      return
    }

    suppressClickRef.current = true
    const currentIdx = DETENT_ORDER.indexOf(detent)
    if (deltaY < -44 || velocity < -0.35) {
      const nextIdx = Math.min(DETENT_ORDER.length - 1, currentIdx + 1)
      onChangeDetent(DETENT_ORDER[nextIdx])
    } else if (deltaY > 44 || velocity > 0.35) {
      const nextIdx = Math.max(0, currentIdx - 1)
      onChangeDetent(DETENT_ORDER[nextIdx])
    }
  }

  const handleCycleDetent = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    if (detent === 'peek') onChangeDetent('half')
    else if (detent === 'half') onChangeDetent('full')
    else onChangeDetent('peek')
  }

  const handleSelectTab = (tab: MobileSheetTab) => {
    onChangeTab(tab)
    if (detent === 'peek') {
      onChangeDetent('half')
    }
  }

  const peekMetricValue = analysis
    ? layerMode === 'risk'
      ? Math.round(analysis.riskScore)
      : layerMode === 'opportunity'
        ? Math.round(analysis.opportunityScore)
        : Math.round(analysis.score)
    : null

  const peekMetricColor =
    peekMetricValue === null
      ? undefined
      : layerMode === 'risk'
        ? riskTextToken(peekMetricValue)
        : layerMode === 'opportunity'
          ? growthTextToken(peekMetricValue)
          : scoreTextToken(peekMetricValue)

  const peekSubtitle = analysis
    ? analysis.snappedFrom
      ? formatSnappedNote(analysis.snappedFrom.distanceMeters, language)
      : layerMode === 'risk'
        ? copy.layers.risk
        : layerMode === 'opportunity'
          ? copy.layers.opportunity
          : formatHeroBand(analysis, language)
    : formatCoords(selectedPoint)

  return (
    <section
      className={`mobile-sheet is-${detent}${isDragging ? ' is-dragging' : ''}${
        isHiddenForSearch ? ' is-hidden' : ''
      }`}
      aria-label={activeTab === 'point' ? copy.inspector.title : copy.drawer.title}
      aria-hidden={isHiddenForSearch}
      style={
        isDragging
          ? ({ '--sheet-drag-y': `${dragOffsetY}px` } as React.CSSProperties)
          : undefined
      }
    >
      {/* Drag handle + tap equivalent */}
      <div
        className="mobile-sheet-drag-zone"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
      >
        <button
          type="button"
          className="mobile-sheet-grabber-btn"
          aria-label={detent === 'full' ? copy.mobile.collapseSheet : copy.mobile.expandSheet}
          onClick={handleCycleDetent}
        >
          <span className="mobile-sheet-grabber" aria-hidden="true" />
        </button>

        {/* Always-accessible Peek bar */}
        <div className="mobile-sheet-peek-row">
          <button
            type="button"
            className="mobile-sheet-summary-btn"
            onClick={() => {
              onChangeTab('point')
              onChangeDetent(detent === 'peek' ? 'half' : 'peek')
            }}
          >
            {analysis && peekMetricValue !== null ? (
              <span
                className="mobile-peek-score tabular-num"
                style={{ color: peekMetricColor }}
              >
                {peekMetricValue}
              </span>
            ) : (
              <span className="mobile-peek-score-skeleton" aria-hidden="true" />
            )}
            <span className="mobile-peek-text">
              <span className="mobile-peek-title">{areaTitle}</span>
              <span className="mobile-peek-sub">{peekSubtitle}</span>
            </span>
          </button>

          <div className="mobile-peek-actions">
            <button
              type="button"
              className={`mobile-sheet-icon-btn${isPinned ? ' is-active' : ''}`}
              aria-label={isPinned ? copy.inspector.unpin : copy.inspector.pin}
              aria-pressed={isPinned}
              disabled={!analysis}
              onClick={onTogglePin}
            >
              <Pin size={17} />
            </button>

            <div className="mobile-sheet-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'point'}
                className={`mobile-sheet-tab-btn${activeTab === 'point' ? ' is-active' : ''}`}
                onClick={() => handleSelectTab('point')}
              >
                {copy.mobile.tabPoint}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'filters'}
                className={`mobile-sheet-tab-btn${activeTab === 'filters' ? ' is-active' : ''}`}
                onClick={() => handleSelectTab('filters')}
              >
                {copy.mobile.tabFilters}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Single internal scroll owner for Half & Full detents */}
      {detent !== 'peek' && (
        <div className="mobile-sheet-body">
          {activeTab === 'point' ? pointContent : filtersContent}
        </div>
      )}
    </section>
  )
}
