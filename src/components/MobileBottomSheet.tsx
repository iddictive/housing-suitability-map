import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Pin, SlidersHorizontal, X } from 'lucide-react'
import { formatCoords, formatHeroBand, formatSnappedNote, getCopy } from '../domain/i18n'
import type { AppLanguage, LatLng, LayerMode, PointAnalysis } from '../domain/types'

function scoreTextToken(score: number): string {
  if (score >= 86) return 'var(--tone-top)'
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
  onToggleFilters: () => void
  pointContent: React.ReactNode
  filtersContent: React.ReactNode
}

type SheetMetrics = {
  fullH: number
  halfY: number
  peekY: number
  hiddenY: number
}

const DEFAULT_PEEK_HEIGHT = 84
const DRAG_THRESHOLD_PX = 6
const VELOCITY_PROJECTION_MS = 140
const RUBBER_BAND_FACTOR = 0.22
const MAX_OVERSCROLL_UP = 32

function rubberBandClamp(y: number, minY: number, maxY: number): number {
  if (y < minY) {
    return Math.max(minY - MAX_OVERSCROLL_UP, minY + (y - minY) * RUBBER_BAND_FACTOR)
  }
  if (y > maxY) {
    return Math.min(maxY + 48, maxY + (y - maxY) * RUBBER_BAND_FACTOR)
  }
  return y
}

function computeSheetMetrics(
  sheetHeight: number,
  peekHeight: number,
  viewportHeight: number,
): SheetMetrics {
  const fullH = Math.max(320, Math.round(sheetHeight || viewportHeight - 110))
  const safePeekH = Math.max(76, Math.min(fullH - 120, Math.round(peekHeight || DEFAULT_PEEK_HEIGHT)))
  const targetHalfVisible = Math.round(viewportHeight * 0.48)
  const clampedHalfVisible = Math.max(
    safePeekH + 140,
    Math.min(fullH - 72, targetHalfVisible),
  )
  return {
    fullH,
    halfY: Math.max(0, fullH - clampedHalfVisible),
    peekY: Math.max(0, fullH - safePeekH),
    hiddenY: fullH + 96,
  }
}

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
  onToggleFilters,
  pointContent,
  filtersContent,
}: MobileBottomSheetProps) {
  const copy = getCopy(language)
  const sheetRef = useRef<HTMLElement | null>(null)
  const headerRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)

  const [metrics, setMetrics] = useState<SheetMetrics>(() => {
    const vh = typeof window !== 'undefined' ? window.innerHeight : 844
    return computeSheetMetrics(vh - 110, DEFAULT_PEEK_HEIGHT, vh)
  })

  const metricsRef = useRef(metrics)
  const detentRef = useRef(detent)
  const onChangeDetentRef = useRef(onChangeDetent)

  useEffect(() => {
    metricsRef.current = metrics
  }, [metrics])

  useEffect(() => {
    detentRef.current = detent
  }, [detent])

  useEffect(() => {
    onChangeDetentRef.current = onChangeDetent
  }, [onChangeDetent])

  // Measure actual full sheet height & peek header height dynamically (zero magic heights)
  useLayoutEffect(() => {
    const sheetEl = sheetRef.current
    const headerEl = headerRef.current
    if (!sheetEl) return

    const measure = () => {
      const sheetH = sheetEl.getBoundingClientRect().height
      const headerH = headerEl ? headerEl.getBoundingClientRect().height : DEFAULT_PEEK_HEIGHT
      const vh = window.innerHeight
      const next = computeSheetMetrics(sheetH, headerH, vh)
      setMetrics((prev) =>
        prev.fullH === next.fullH && prev.halfY === next.halfY && prev.peekY === next.peekY
          ? prev
          : next,
      )
    }

    measure()
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    observer?.observe(sheetEl)
    if (headerEl) observer?.observe(headerEl)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])

  const yForDetent = useCallback((d: SheetDetent, m: SheetMetrics): number => {
    if (d === 'full') return 0
    if (d === 'half') return m.halfY
    return m.peekY
  }, [])

  const settledY = isHiddenForSearch ? metrics.hiddenY : yForDetent(detent, metrics)

  const dragStateRef = useRef<{
    pointerId: number
    source: 'header' | 'body'
    startX: number
    startY: number
    startOffsetY: number
    currentY: number
    lastY: number
    lastTime: number
    velocityY: number
    dragging: boolean
    startedOnButton: boolean
  } | null>(null)
  const suppressClickRef = useRef(false)
  const windowCleanupRef = useRef<(() => void) | null>(null)

  useLayoutEffect(() => {
    const sheetEl = sheetRef.current
    if (!sheetEl) return
    if (dragStateRef.current?.dragging) return
    sheetEl.style.transform = `translate3d(0, ${settledY}px, 0)`
  }, [settledY])

  const cycleDetent = useCallback(() => {
    const current = detentRef.current
    if (current === 'peek') onChangeDetentRef.current('half')
    else if (current === 'half') onChangeDetentRef.current('full')
    else onChangeDetentRef.current('peek')
  }, [])

  const detachWindowListeners = useCallback(() => {
    windowCleanupRef.current?.()
    windowCleanupRef.current = null
  }, [])

  useEffect(() => detachWindowListeners, [detachWindowListeners])

  const beginDragSession = (
    event: React.PointerEvent<HTMLElement>,
    source: 'header' | 'body',
  ) => {
    if (isHiddenForSearch) return
    if (event.button !== 0 && event.pointerType === 'mouse') return
    const target = event.target as HTMLElement

    // Never hijack range sliders or Pin/Filters action icon buttons
    if (target.closest('input[type="range"]')) return
    if (target.closest('.mobile-sheet-action-btn')) return

    if (source === 'body') {
      const bodyEl = bodyRef.current
      if (!bodyEl || bodyEl.scrollTop > 1 || detentRef.current === 'peek') {
        return
      }
    }

    detachWindowListeners()
    const startOffsetY = yForDetent(detentRef.current, metricsRef.current)
    dragStateRef.current = {
      pointerId: event.pointerId,
      source,
      startX: event.clientX,
      startY: event.clientY,
      startOffsetY,
      currentY: startOffsetY,
      lastY: event.clientY,
      lastTime: performance.now(),
      velocityY: 0,
      dragging: false,
      startedOnButton: Boolean(target.closest('button')),
    }
    suppressClickRef.current = false

    const handleWindowMove = (moveEvent: PointerEvent) => {
      const state = dragStateRef.current
      if (!state || state.pointerId !== moveEvent.pointerId) return

      const dx = moveEvent.clientX - state.startX
      const dy = moveEvent.clientY - state.startY

      if (!state.dragging) {
        if (state.source === 'body') {
          const bodyEl = bodyRef.current
          if (!bodyEl || bodyEl.scrollTop > 1 || dy < 0) {
            dragStateRef.current = null
            detachWindowListeners()
            return
          }
          if (dy <= DRAG_THRESHOLD_PX || Math.abs(dy) < Math.abs(dx) * 1.15) {
            return
          }
        } else {
          if (Math.abs(dy) <= DRAG_THRESHOLD_PX) return
          if (Math.abs(dx) > Math.abs(dy) * 1.5) {
            dragStateRef.current = null
            detachWindowListeners()
            return
          }
        }

        state.dragging = true
        sheetRef.current?.classList.add('is-dragging')
      }

      const now = performance.now()
      const dt = Math.max(8, now - state.lastTime)
      const instVel = (moveEvent.clientY - state.lastY) / dt
      state.velocityY = state.velocityY * 0.45 + instVel * 0.55
      state.lastY = moveEvent.clientY
      state.lastTime = now

      const m = metricsRef.current
      const clampedY = rubberBandClamp(state.startOffsetY + dy, 0, m.peekY)
      state.currentY = clampedY

      const sheetEl = sheetRef.current
      if (sheetEl) {
        sheetEl.style.transform = `translate3d(0, ${clampedY}px, 0)`
      }
    }

    const handleWindowEnd = (endEvent: PointerEvent) => {
      const state = dragStateRef.current
      if (!state || state.pointerId !== endEvent.pointerId) return
      dragStateRef.current = null
      detachWindowListeners()

      if (!state.dragging) {
        if (state.source === 'header' && !state.startedOnButton) {
          cycleDetent()
        }
        return
      }

      suppressClickRef.current = true
      const m = metricsRef.current
      const projectedY = state.currentY + state.velocityY * VELOCITY_PROJECTION_MS

      const candidates: Array<{ detent: SheetDetent; y: number }> = [
        { detent: 'full', y: 0 },
        { detent: 'half', y: m.halfY },
        { detent: 'peek', y: m.peekY },
      ]

      let best = candidates[0]
      let bestDist = Math.abs(projectedY - best.y)
      for (let i = 1; i < candidates.length; i += 1) {
        const dist = Math.abs(projectedY - candidates[i].y)
        if (dist < bestDist) {
          best = candidates[i]
          bestDist = dist
        }
      }

      const sheetEl = sheetRef.current
      if (sheetEl) {
        sheetEl.classList.remove('is-dragging')
        sheetEl.style.transform = `translate3d(0, ${best.y}px, 0)`
      }

      if (best.detent !== detentRef.current) {
        onChangeDetentRef.current(best.detent)
      }
    }

    window.addEventListener('pointermove', handleWindowMove)
    window.addEventListener('pointerup', handleWindowEnd)
    window.addEventListener('pointercancel', handleWindowEnd)
    windowCleanupRef.current = () => {
      window.removeEventListener('pointermove', handleWindowMove)
      window.removeEventListener('pointerup', handleWindowEnd)
      window.removeEventListener('pointercancel', handleWindowEnd)
    }
  }

  // Prevent native pull-to-refresh while dragging downward from scrolled-to-top sheet body
  useEffect(() => {
    const bodyEl = bodyRef.current
    if (!bodyEl) return

    const syncMask = () => {
      const { scrollTop, clientHeight, scrollHeight } = bodyEl
      const canScroll = scrollHeight > clientHeight + 2
      bodyEl.classList.toggle('has-scroll-top', canScroll && scrollTop > 2)
      bodyEl.classList.toggle(
        'has-scroll-bottom',
        canScroll && scrollTop + clientHeight < scrollHeight - 2,
      )
    }

    syncMask()
    bodyEl.addEventListener('scroll', syncMask, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncMask) : null
    ro?.observe(bodyEl)
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(syncMask) : null
    mo?.observe(bodyEl, { childList: true, subtree: true })

    let touchStartY = 0
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 1) {
        touchStartY = event.touches[0].clientY
      }
    }
    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) return
      const dy = event.touches[0].clientY - touchStartY
      if (bodyEl.scrollTop <= 0 && dy > 6 && dragStateRef.current?.dragging) {
        event.preventDefault()
      }
    }
    bodyEl.addEventListener('touchstart', onTouchStart, { passive: true })
    bodyEl.addEventListener('touchmove', onTouchMove, { passive: false })
    return () => {
      bodyEl.removeEventListener('scroll', syncMask)
      ro?.disconnect()
      mo?.disconnect()
      bodyEl.removeEventListener('touchstart', onTouchStart)
      bodyEl.removeEventListener('touchmove', onTouchMove)
    }
  }, [])

  const handleSummaryClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    cycleDetent()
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

  const isExpanded = detent !== 'peek'
  const bodyBottomPad = detent === 'half' ? metrics.halfY + 24 : 24

  return (
    <section
      ref={sheetRef}
      className={`mobile-sheet is-${detent}${isHiddenForSearch ? ' is-hidden' : ''}`}
      aria-label={activeTab === 'point' ? copy.inspector.title : copy.drawer.title}
      aria-hidden={isHiddenForSearch}
    >
      <div className="mobile-sheet-surface">
        {/* Draggable Peek Header (drag works anywhere on grabber or summary) */}
        <div
          ref={headerRef}
          className="mobile-sheet-drag-zone"
          onPointerDown={(event) => beginDragSession(event, 'header')}
        >
          <div className="mobile-sheet-grabber-strip" aria-hidden="true">
            <span className="mobile-sheet-grabber" />
          </div>

          <div className="mobile-sheet-peek-row">
            <button
              type="button"
              className="mobile-sheet-summary-btn"
              aria-label={
                detent === 'full' ? copy.mobile.collapseSheet : copy.mobile.expandSheet
              }
              onClick={handleSummaryClick}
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
                <span className="mobile-peek-sub tabular-num">{peekSubtitle}</span>
              </span>
            </button>

            <div className="mobile-peek-actions">
              <button
                type="button"
                className={`mobile-sheet-icon-btn mobile-sheet-action-btn${
                  isPinned ? ' is-active' : ''
                }`}
                aria-label={isPinned ? copy.inspector.unpin : copy.inspector.pin}
                aria-pressed={isPinned}
                disabled={!analysis}
                onClick={onTogglePin}
              >
                <Pin size={17} />
              </button>

              {isExpanded ? (
                <button
                  type="button"
                  className="mobile-sheet-icon-btn mobile-sheet-action-btn"
                  aria-label={copy.mobile.collapseSheet}
                  onClick={() => onChangeDetent('peek')}
                >
                  <X size={18} />
                </button>
              ) : (
                <button
                  type="button"
                  className="mobile-sheet-icon-btn mobile-sheet-action-btn"
                  aria-label={copy.search.filtersToggleShow}
                  aria-expanded={false}
                  onClick={onToggleFilters}
                >
                  <SlidersHorizontal size={17} />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Full-width [ Point | Filters ] segmented bar — always mounted, revealed smoothly on pull */}
        <div className="mobile-sheet-tabs-wrap">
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

        {/* Always-mounted single internal scroll owner with fade mask & pull-down collapse handoff */}
        <div
          ref={bodyRef}
          className={`mobile-sheet-body scroll-mask${detent === 'peek' ? ' is-scroll-locked' : ''}`}
          style={
            { '--sheet-body-bottom-pad': `${bodyBottomPad}px` } as React.CSSProperties
          }
          onPointerDown={(event) => beginDragSession(event, 'body')}
        >
          {activeTab === 'point' ? pointContent : filtersContent}
        </div>
      </div>
    </section>
  )
}
