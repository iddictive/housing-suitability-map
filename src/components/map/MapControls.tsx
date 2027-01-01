import { useEffect, useRef, useState, type CSSProperties, type SyntheticEvent } from 'react'
import {
  ChevronUp,
  Globe,
  Layers,
  LocateFixed,
  Map as MapIcon,
  Minus,
  Moon,
  Plus,
  SquareDashed,
  Sun,
  X,
} from 'lucide-react'
import { getLayerGradientCss } from '../../domain/colorScale'
import type { MapControlsProps } from '../../domain/types'

function stopMapEvent(event: SyntheticEvent): void {
  event.stopPropagation()
}

export function MapControls({
  mode,
  theme,
  basemap,
  language,
  showOverlay,
  isRegionSelectMode,
  hasCustomRegion,
  isMobile,
  legendLabels,
  tooltips,
  onZoomIn,
  onZoomOut,
  onRecenter,
  onToggleTheme,
  onToggleLanguage,
  onToggleBasemap,
  onToggleRegionSelect,
  onClearRegion,
}: MapControlsProps) {
  const isDark = theme === 'dark'
  const [isClearHovered, setIsClearHovered] = useState(false)
  const [authorMenuOpen, setAuthorMenuOpen] = useState(false)
  const authorMenuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!authorMenuOpen) return
    const handlePointerDown = (event: PointerEvent) => {
      if (authorMenuRef.current && !authorMenuRef.current.contains(event.target as Node)) {
        setAuthorMenuOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAuthorMenuOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [authorMenuOpen])

  const authorWebsiteRole = language === 'ru' ? 'Сайт ↗' : 'Website ↗'
  const authorGithubRole = language === 'ru' ? 'Код ↗' : 'Source ↗'

  const renderAuthorPopover = (direction: 'up' | 'left') =>
    authorMenuOpen ? (
      <div
        aria-label="Project and author links"
        className={`map-author-popover map-author-popover--${direction}`}
        role="menu"
      >
        <a
          className="map-author-popover-item"
          href="https://iddictive.us"
          onClick={() => window.setTimeout(() => setAuthorMenuOpen(false), 0)}
          rel="noopener noreferrer"
          role="menuitem"
          target="_blank"
        >
          <span className="map-author-popover-main">
            <Globe size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>iddictive.us</span>
          </span>
          <span className="map-author-popover-role">{authorWebsiteRole}</span>
        </a>
        <a
          className="map-author-popover-item"
          href="https://github.com/iddictive/housing-suitability-map"
          onClick={() => window.setTimeout(() => setAuthorMenuOpen(false), 0)}
          rel="noopener noreferrer"
          role="menuitem"
          target="_blank"
        >
          <span className="map-author-popover-main">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path
                fillRule="evenodd"
                d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"
              />
            </svg>
            <span>GitHub</span>
          </span>
          <span className="map-author-popover-role">{authorGithubRole}</span>
        </a>
      </div>
    ) : null

  const buttonSize = isMobile ? 44 : 34
  const iconSize = isMobile ? 17 : 15
  const iconStroke = isMobile ? 1.85 : 1.75

  const layerStyle: CSSProperties = {
    position: 'absolute',
    inset: 0,
    pointerEvents: 'none',
    zIndex: 470,
  }

  // Razor-slim compact floating legend capsule (~164x32px desktop, ~142x30px mobile)
  const legendStyle: CSSProperties = {
    position: 'absolute',
    left: isMobile ? '12px' : 'var(--edge-inset)',
    bottom: isMobile ? 'calc(var(--sheet-peek-offset) + 12px)' : 'var(--edge-inset)',
    width: isMobile ? '142px' : '164px',
    padding: isMobile ? '5px 9px' : '6px 10px',
    borderRadius: 'var(--radius-well)',
    backgroundColor: 'var(--surface-l2)',
    color: 'var(--ink-primary)',
    boxShadow: 'var(--shadow-float)',
    pointerEvents: 'auto',
    opacity: showOverlay ? 1 : 0.42,
    userSelect: 'none',
  }

  // Mobile stack clears the ~18px Leaflet attribution pinned at bottom: var(--sheet-peek-offset)
  const stackStyle: CSSProperties = {
    position: 'absolute',
    right: isMobile ? '12px' : 'var(--edge-inset)',
    bottom: isMobile ? 'calc(var(--sheet-peek-offset) + 26px)' : '24px',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: isMobile ? '5px' : '6px',
    pointerEvents: 'auto',
    userSelect: 'none',
  }

  const groupBaseStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: isMobile ? '1px' : '2px',
    padding: isMobile ? '2px' : '3px',
    borderRadius: 'var(--radius-well)',
    backgroundColor: 'var(--surface-l2)',
    boxShadow: 'var(--shadow-float)',
  }

  const verticalGroupStyle: CSSProperties = {
    ...groupBaseStyle,
    flexDirection: 'column',
  }

  const horizontalGroupStyle: CSSProperties = {
    ...groupBaseStyle,
    flexDirection: 'row',
  }

  const dockSeparatorStyle: CSSProperties = {
    width: '1px',
    height: '14px',
    backgroundColor: 'var(--ink-muted)',
    opacity: 0.22,
    margin: '0 2px',
    flexShrink: 0,
  }

  const railSeparatorStyle: CSSProperties = {
    width: '18px',
    height: '1px',
    backgroundColor: 'var(--ink-muted)',
    opacity: 0.22,
    margin: '2px 0',
    flexShrink: 0,
  }

  // Background, hover, active, focus-visible, and transitions are owned by App.css/index.css
  const baseButtonStyle: CSSProperties = {
    width: `${buttonSize}px`,
    height: `${buttonSize}px`,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: isMobile ? 'var(--radius-btn)' : '8px',
    color: 'var(--ink-primary)',
    transition:
      'background-color var(--dur-fast) ease, color var(--dur-fast) ease, opacity var(--dur-fast) ease',
  }

  const clearChipStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    minHeight: isMobile ? '44px' : '30px',
    padding: isMobile ? '0 13px' : '0 10px',
    borderRadius: 'var(--radius-pill)',
    backgroundColor: isClearHovered ? 'var(--surface-l3-hover)' : 'var(--surface-l2)',
    color: 'var(--ink-primary)',
    boxShadow: 'var(--shadow-float)',
    fontSize: isMobile ? '12.5px' : '11.5px',
    fontWeight: 500,
    lineHeight: 1,
    whiteSpace: 'nowrap',
    transition:
      'background-color var(--dur-fast) ease, color var(--dur-fast) ease, opacity var(--dur-fast) ease',
  }

  const gradientCss = getLayerGradientCss(mode, theme)
  const legendAriaLabel = `${legendLabels.title}: ${legendLabels.low} to ${legendLabels.high} (${legendLabels.mid})`

  return (
    <div
      className={`map-controls-layer ${isMobile ? 'map-controls-layer--mobile' : ''}`}
      style={layerStyle}
    >
      <section
        aria-label={legendAriaLabel}
        className={`map-legend ${showOverlay ? '' : 'map-legend--muted'} ${
          isMobile ? 'map-legend--mobile' : ''
        }`}
        data-layer-mode={mode}
        data-visible={showOverlay}
        onClick={stopMapEvent}
        onDoubleClick={stopMapEvent}
        onMouseDown={stopMapEvent}
        onPointerDown={stopMapEvent}
        style={legendStyle}
      >
        <div
          className="map-legend-header"
          style={{
            display: 'flex',
            alignItems: 'baseline',
            justifyContent: 'space-between',
            gap: '6px',
            marginBottom: '4px',
          }}
        >
          <span
            className="map-legend-title"
            style={{
              fontSize: '10.5px',
              fontWeight: 550,
              lineHeight: 1.1,
              letterSpacing: '-0.01em',
              color: 'var(--ink-secondary)',
            }}
          >
            {legendLabels.title}
          </span>
          <span
            className="map-legend-scale"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '3px',
              fontSize: '10px',
              fontWeight: 500,
              lineHeight: 1.1,
              fontVariantNumeric: 'tabular-nums',
              color: 'var(--ink-muted)',
            }}
          >
            <span>{legendLabels.low}</span>
            <span aria-hidden="true" style={{ opacity: 0.5 }}>
              –
            </span>
            <span>{legendLabels.high}</span>
          </span>
        </div>

        <div
          aria-hidden="true"
          className="map-legend-bar"
          style={{
            height: '4px',
            width: '100%',
            borderRadius: 'var(--radius-pill)',
            background: gradientCss,
          }}
        />
      </section>

      <div
        className={`map-utility-stack ${isMobile ? 'map-utility-stack--mobile' : ''}`}
        onClick={stopMapEvent}
        onDoubleClick={stopMapEvent}
        onMouseDown={stopMapEvent}
        onPointerDown={stopMapEvent}
        style={stackStyle}
      >
        {hasCustomRegion ? (
          <button
            aria-label={tooltips.clearArea}
            className="map-region-clear-btn"
            onClick={onClearRegion}
            onMouseEnter={() => setIsClearHovered(true)}
            onMouseLeave={() => setIsClearHovered(false)}
            style={clearChipStyle}
            title={tooltips.clearArea}
            type="button"
          >
            <X size={13} strokeWidth={2.1} />
            <span>{tooltips.clearArea}</span>
          </button>
        ) : null}

        {isMobile ? (
          <div className="map-util-group map-util-group--rail" style={verticalGroupStyle}>
            <button
              aria-label={tooltips.zoomIn}
              className="map-util-btn map-util-btn--zoom-in"
              onClick={onZoomIn}
              style={baseButtonStyle}
              title={tooltips.zoomIn}
              type="button"
            >
              <Plus size={iconSize} strokeWidth={1.95} />
            </button>
            <button
              aria-label={tooltips.zoomOut}
              className="map-util-btn map-util-btn--zoom-out"
              onClick={onZoomOut}
              style={baseButtonStyle}
              title={tooltips.zoomOut}
              type="button"
            >
              <Minus size={iconSize} strokeWidth={1.95} />
            </button>

            <span aria-hidden="true" className="map-util-sep" style={railSeparatorStyle} />

            <button
              aria-label={tooltips.recenter}
              className="map-util-btn map-util-btn--recenter"
              onClick={onRecenter}
              style={baseButtonStyle}
              title={tooltips.recenter}
              type="button"
            >
              <LocateFixed size={iconSize} strokeWidth={iconStroke} />
            </button>
            <button
              aria-label={tooltips.drawArea}
              aria-pressed={isRegionSelectMode}
              className={`map-util-btn map-util-btn--draw ${
                isRegionSelectMode ? 'is-active' : ''
              }`}
              onClick={onToggleRegionSelect}
              style={baseButtonStyle}
              title={tooltips.drawArea}
              type="button"
            >
              <SquareDashed size={iconSize} strokeWidth={iconStroke} />
            </button>

            <span aria-hidden="true" className="map-util-sep" style={railSeparatorStyle} />

            <div className="map-author-menu-anchor" ref={authorMenuRef}>
              <button
                aria-expanded={authorMenuOpen}
                aria-haspopup="menu"
                aria-label="Links: iddictive.us and GitHub"
                className={`map-util-btn map-util-btn--author ${authorMenuOpen ? 'is-active' : ''}`}
                onClick={() => setAuthorMenuOpen((prev) => !prev)}
                style={baseButtonStyle}
                title="iddictive.us & GitHub"
                type="button"
              >
                <Globe size={iconSize} strokeWidth={iconStroke} />
              </button>
              {renderAuthorPopover('left')}
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <div className="map-util-group map-util-group--dock" style={horizontalGroupStyle}>
            <button
              aria-label={tooltips.toggleBasemap}
              aria-pressed={basemap === 'osm'}
              className={`map-util-btn map-util-btn--basemap ${
                basemap === 'osm' ? 'is-active' : ''
              }`}
              onClick={onToggleBasemap}
              style={baseButtonStyle}
              title={tooltips.toggleBasemap}
              type="button"
            >
              {basemap === 'clean' ? (
                <Layers size={iconSize} strokeWidth={iconStroke} />
              ) : (
                <MapIcon size={iconSize} strokeWidth={iconStroke} />
              )}
            </button>
            <button
              aria-label={tooltips.toggleTheme}
              aria-pressed={isDark}
              className="map-util-btn map-util-btn--theme"
              onClick={onToggleTheme}
              style={baseButtonStyle}
              title={tooltips.toggleTheme}
              type="button"
            >
              {isDark ? (
                <Sun size={iconSize} strokeWidth={iconStroke} />
              ) : (
                <Moon size={iconSize} strokeWidth={iconStroke} />
              )}
            </button>
            <button
              aria-label={tooltips.toggleLanguage}
              className="map-util-btn map-util-btn--lang"
              onClick={onToggleLanguage}
              style={{
                ...baseButtonStyle,
                fontSize: '11px',
                fontWeight: 600,
                letterSpacing: '0.01em',
                fontVariantNumeric: 'tabular-nums',
              }}
              title={tooltips.toggleLanguage}
              type="button"
            >
              {language === 'ru' ? 'RU' : 'EN'}
            </button>

            <span aria-hidden="true" className="map-util-sep" style={dockSeparatorStyle} />

            <button
              aria-label={tooltips.drawArea}
              aria-pressed={isRegionSelectMode}
              className={`map-util-btn map-util-btn--draw ${
                isRegionSelectMode ? 'is-active' : ''
              }`}
              onClick={onToggleRegionSelect}
              style={baseButtonStyle}
              title={tooltips.drawArea}
              type="button"
            >
              <SquareDashed size={iconSize} strokeWidth={iconStroke} />
            </button>
            <button
              aria-label={tooltips.recenter}
              className="map-util-btn map-util-btn--recenter"
              onClick={onRecenter}
              style={baseButtonStyle}
              title={tooltips.recenter}
              type="button"
            >
              <LocateFixed size={iconSize} strokeWidth={iconStroke} />
            </button>

            <span aria-hidden="true" className="map-util-sep" style={dockSeparatorStyle} />

            <button
              aria-label={tooltips.zoomOut}
              className="map-util-btn map-util-btn--zoom-out"
              onClick={onZoomOut}
              style={baseButtonStyle}
              title={tooltips.zoomOut}
              type="button"
            >
              <Minus size={iconSize} strokeWidth={1.9} />
            </button>
            <button
              aria-label={tooltips.zoomIn}
              className="map-util-btn map-util-btn--zoom-in"
              onClick={onZoomIn}
              style={baseButtonStyle}
              title={tooltips.zoomIn}
              type="button"
            >
              <Plus size={iconSize} strokeWidth={1.9} />
            </button>
          </div>
          <div className="map-author-menu-anchor" ref={authorMenuRef}>
            <button
              aria-expanded={authorMenuOpen}
              aria-haspopup="menu"
              aria-label="Links: iddictive.us and GitHub"
              className={`map-util-group map-author-badge ${authorMenuOpen ? 'is-open' : ''}`}
              onClick={() => setAuthorMenuOpen((prev) => !prev)}
              title="iddictive.us & GitHub"
              type="button"
            >
              <Globe size={13.5} strokeWidth={1.8} aria-hidden="true" />
              <span>iddictive</span>
              <ChevronUp
                size={12}
                strokeWidth={1.9}
                aria-hidden="true"
                className="map-author-chev"
              />
            </button>
            {renderAuthorPopover('up')}
          </div>
          </div>
        )}
      </div>
    </div>
  )
}
