import { useState, type CSSProperties, type SyntheticEvent } from 'react'
import {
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

  const buttonSize = isMobile ? 44 : 40
  const iconSize = isMobile ? 18 : 17

  const layerStyle: CSSProperties = {
    position: 'absolute',
    inset: 0,
    pointerEvents: 'none',
    zIndex: 470,
  }

  const legendStyle: CSSProperties = {
    position: 'absolute',
    left: isMobile ? '12px' : 'var(--edge-inset)',
    bottom: isMobile ? 'calc(var(--sheet-peek-offset) + 12px)' : 'var(--edge-inset)',
    width: isMobile ? '152px' : '204px',
    padding: isMobile ? '7px 10px' : '8px 11px',
    borderRadius: 'var(--radius-well)',
    backgroundColor: 'var(--surface-l3)',
    color: 'var(--ink-primary)',
    boxShadow: 'var(--shadow-float)',
    pointerEvents: 'auto',
    opacity: showOverlay ? 1 : 0.45,
    userSelect: 'none',
  }

  // Mobile stack clears the ~18px Leaflet attribution pinned at bottom: var(--sheet-peek-offset)
  const stackStyle: CSSProperties = {
    position: 'absolute',
    right: isMobile ? '12px' : 'var(--edge-inset)',
    bottom: isMobile ? 'calc(var(--sheet-peek-offset) + 28px)' : '28px',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: isMobile ? '6px' : '8px',
    pointerEvents: 'auto',
    userSelect: 'none',
  }

  const desktopRowStyle: CSSProperties = {
    display: 'flex',
    flexDirection: isMobile ? 'column' : 'row',
    alignItems: 'flex-end',
    gap: isMobile ? '6px' : '8px',
  }

  const groupBaseStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: '2px',
    padding: '3px',
    borderRadius: 'var(--radius-well)',
    backgroundColor: 'var(--surface-l3)',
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

  // Background, hover, active, focus-visible, and transitions are owned by App.css/index.css
  const baseButtonStyle: CSSProperties = {
    width: `${buttonSize}px`,
    height: `${buttonSize}px`,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 'var(--radius-btn)',
    color: 'var(--ink-primary)',
    transition: 'background-color var(--dur-fast) ease, color var(--dur-fast) ease, opacity var(--dur-fast) ease',
  }

  const clearChipStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    minHeight: isMobile ? '44px' : '36px',
    padding: isMobile ? '0 14px' : '0 12px',
    borderRadius: 'var(--radius-pill)',
    backgroundColor: isClearHovered ? 'var(--surface-l3-hover)' : 'var(--surface-l3)',
    color: 'var(--ink-primary)',
    boxShadow: 'var(--shadow-float)',
    fontSize: '12.5px',
    fontWeight: 500,
    lineHeight: 1,
    whiteSpace: 'nowrap',
    transition: 'background-color var(--dur-fast) ease, color var(--dur-fast) ease, opacity var(--dur-fast) ease',
  }

  const gradientCss = getLayerGradientCss(mode, theme)

  return (
    <div
      className={`map-controls-layer ${isMobile ? 'map-controls-layer--mobile' : ''}`}
      style={layerStyle}
    >
      <section
        aria-label={legendLabels.title}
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
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '4px',
          }}
        >
          <span
            className="map-legend-title"
            style={{
              fontSize: '11.5px',
              fontWeight: 600,
              lineHeight: 1.2,
              letterSpacing: '-0.01em',
              color: 'var(--ink-primary)',
            }}
          >
            {legendLabels.title}
          </span>
        </div>

        <div
          aria-hidden="true"
          className="map-legend-bar"
          style={{
            height: '6px',
            width: '100%',
            borderRadius: 'var(--radius-pill)',
            background: gradientCss,
          }}
        />

        <div
          className="map-legend-scale"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginTop: '4px',
            fontSize: '10.5px',
            fontWeight: 500,
            lineHeight: 1.15,
            fontVariantNumeric: 'tabular-nums',
            color: 'var(--ink-secondary)',
          }}
        >
          <span>{legendLabels.low}</span>
          <span>{legendLabels.mid}</span>
          <span>{legendLabels.high}</span>
        </div>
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
            <X size={14} strokeWidth={2.2} />
            <span>{tooltips.clearArea}</span>
          </button>
        ) : null}

        <div className="map-utility-groups" style={desktopRowStyle}>
          {isMobile ? (
            <>
              <div className="map-util-group map-util-group--zoom" style={verticalGroupStyle}>
                <button
                  aria-label={tooltips.zoomIn}
                  className="map-util-btn map-util-btn--zoom-in"
                  onClick={onZoomIn}
                  style={baseButtonStyle}
                  title={tooltips.zoomIn}
                  type="button"
                >
                  <Plus size={iconSize} strokeWidth={2} />
                </button>
                <button
                  aria-label={tooltips.zoomOut}
                  className="map-util-btn map-util-btn--zoom-out"
                  onClick={onZoomOut}
                  style={baseButtonStyle}
                  title={tooltips.zoomOut}
                  type="button"
                >
                  <Minus size={iconSize} strokeWidth={2} />
                </button>
              </div>

              <div className="map-util-group map-util-group--nav" style={verticalGroupStyle}>
                <button
                  aria-label={tooltips.recenter}
                  className="map-util-btn map-util-btn--recenter"
                  onClick={onRecenter}
                  style={baseButtonStyle}
                  title={tooltips.recenter}
                  type="button"
                >
                  <LocateFixed size={iconSize} strokeWidth={1.9} />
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
                  <SquareDashed size={iconSize} strokeWidth={1.9} />
                </button>
              </div>

              <div className="map-util-group map-util-group--prefs" style={horizontalGroupStyle}>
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
                    <Layers size={iconSize} strokeWidth={1.9} />
                  ) : (
                    <MapIcon size={iconSize} strokeWidth={1.9} />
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
                    <Sun size={iconSize} strokeWidth={1.9} />
                  ) : (
                    <Moon size={iconSize} strokeWidth={1.9} />
                  )}
                </button>
                <button
                  aria-label={tooltips.toggleLanguage}
                  className="map-util-btn map-util-btn--lang"
                  onClick={onToggleLanguage}
                  style={{
                    ...baseButtonStyle,
                    fontSize: '12px',
                    fontWeight: 600,
                    letterSpacing: '0.01em',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                  title={tooltips.toggleLanguage}
                  type="button"
                >
                  {language === 'ru' ? 'RU' : 'EN'}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="map-util-group map-util-group--prefs" style={horizontalGroupStyle}>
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
                    <Layers size={iconSize} strokeWidth={1.9} />
                  ) : (
                    <MapIcon size={iconSize} strokeWidth={1.9} />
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
                    <Sun size={iconSize} strokeWidth={1.9} />
                  ) : (
                    <Moon size={iconSize} strokeWidth={1.9} />
                  )}
                </button>
                <button
                  aria-label={tooltips.toggleLanguage}
                  className="map-util-btn map-util-btn--lang"
                  onClick={onToggleLanguage}
                  style={{
                    ...baseButtonStyle,
                    fontSize: '12px',
                    fontWeight: 600,
                    letterSpacing: '0.01em',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                  title={tooltips.toggleLanguage}
                  type="button"
                >
                  {language === 'ru' ? 'RU' : 'EN'}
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
                  <SquareDashed size={iconSize} strokeWidth={1.9} />
                </button>
                <button
                  aria-label={tooltips.recenter}
                  className="map-util-btn map-util-btn--recenter"
                  onClick={onRecenter}
                  style={baseButtonStyle}
                  title={tooltips.recenter}
                  type="button"
                >
                  <LocateFixed size={iconSize} strokeWidth={1.9} />
                </button>
              </div>

              <div className="map-util-group map-util-group--zoom" style={verticalGroupStyle}>
                <button
                  aria-label={tooltips.zoomIn}
                  className="map-util-btn map-util-btn--zoom-in"
                  onClick={onZoomIn}
                  style={baseButtonStyle}
                  title={tooltips.zoomIn}
                  type="button"
                >
                  <Plus size={iconSize} strokeWidth={2} />
                </button>
                <button
                  aria-label={tooltips.zoomOut}
                  className="map-util-btn map-util-btn--zoom-out"
                  onClick={onZoomOut}
                  style={baseButtonStyle}
                  title={tooltips.zoomOut}
                  type="button"
                >
                  <Minus size={iconSize} strokeWidth={2} />
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
