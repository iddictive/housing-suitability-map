import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Hash, Loader2, MapPin, Search, SlidersHorizontal, X } from 'lucide-react'
import { formatCityDisplay, formatProfileLabel, getCopy } from '../domain/i18n'
import { getSearchSuggestions } from '../domain/location'
import type {
  AppLanguage,
  CityConfig,
  EvaluationProfileId,
  LayerMode,
  SearchSuggestion,
} from '../domain/types'

export type TopSearchBarProps = {
  city: CityConfig
  layerMode: LayerMode
  activeProfileId: EvaluationProfileId | null
  language: AppLanguage
  isMobile: boolean
  isDrawerOpen: boolean
  isSearching: boolean
  onToggleDrawer: () => void
  onSelectPresetCity: (city: CityConfig) => void
  onSearchSubmit: (query: string) => void
  onChangeLayerMode: (mode: LayerMode) => void
  onSearchFocusChange?: (focused: boolean) => void
}

const LAYER_ORDER: readonly LayerMode[] = ['suitability', 'risk', 'opportunity']

export function TopSearchBar({
  city,
  layerMode,
  activeProfileId,
  language,
  isMobile,
  isDrawerOpen,
  isSearching,
  onToggleDrawer,
  onSelectPresetCity,
  onSearchSubmit,
  onChangeLayerMode,
  onSearchFocusChange,
}: TopSearchBarProps) {
  const copy = getCopy(language)
  const listboxId = useId()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const cityDisplay = useMemo(() => formatCityDisplay(city, language), [city, language])
  const [draftQuery, setDraftQuery] = useState<string | null>(null)
  const [isDropdownOpen, setIsDropdownOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(-1)

  const queryText = draftQuery ?? cityDisplay
  const hasTypedSinceFocus = draftQuery !== null

  // Close suggestions when tapping outside the search cluster.
  useEffect(() => {
    if (!isDropdownOpen) return
    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsDropdownOpen(false)
        setHighlightedIndex(-1)
        setDraftQuery(null)
        onSearchFocusChange?.(false)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [isDropdownOpen, onSearchFocusChange])

  const effectiveSuggestionQuery = hasTypedSinceFocus ? queryText : ''
  const suggestions = useMemo(
    () => getSearchSuggestions(effectiveSuggestionQuery, language),
    [effectiveSuggestionQuery, language],
  )

  const closeDropdown = (shouldBlur = false) => {
    setIsDropdownOpen(false)
    setHighlightedIndex(-1)
    setDraftQuery(null)
    onSearchFocusChange?.(false)
    if (shouldBlur) {
      inputRef.current?.blur()
    }
  }

  const handlePickSuggestion = (item: SearchSuggestion) => {
    closeDropdown(true)
    if (item.cityConfig) {
      onSelectPresetCity(item.cityConfig)
      return
    }
    onSearchSubmit(item.query)
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (highlightedIndex >= 0 && suggestions[highlightedIndex]) {
      handlePickSuggestion(suggestions[highlightedIndex])
      return
    }
    const trimmed = queryText.trim()
    if (!trimmed) return
    closeDropdown(true)
    onSearchSubmit(trimmed)
  }

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!isDropdownOpen) setIsDropdownOpen(true)
      setHighlightedIndex((prev) => (suggestions.length === 0 ? -1 : (prev + 1) % suggestions.length))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (!isDropdownOpen) setIsDropdownOpen(true)
      setHighlightedIndex((prev) =>
        suggestions.length === 0 ? -1 : prev <= 0 ? suggestions.length - 1 : prev - 1,
      )
    } else if (event.key === 'Escape') {
      event.preventDefault()
      closeDropdown(true)
    }
  }

  const handleFocus = () => {
    setIsDropdownOpen(true)
    setDraftQuery(null)
    setHighlightedIndex(-1)
    onSearchFocusChange?.(true)
  }

  const handleClear = () => {
    setDraftQuery('')
    setHighlightedIndex(-1)
    setIsDropdownOpen(true)
    inputRef.current?.focus()
  }

  const searchOmnibox = (
    <div className="search-omnibox-wrap">
      <form className="search-omnibox" onSubmit={handleSubmit} role="search">
        <span className="search-omnibox-icon" aria-hidden="true">
          {isSearching ? (
            <Loader2 size={16} className="spin-icon" />
          ) : (
            <Search size={16} />
          )}
        </span>
        <input
          ref={inputRef}
          type="search"
          className="search-omnibox-input"
          value={queryText}
          placeholder={copy.search.placeholder}
          aria-label={copy.search.ariaLabel}
          role="combobox"
          aria-expanded={isDropdownOpen && suggestions.length > 0}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            highlightedIndex >= 0 && suggestions[highlightedIndex]
              ? `${listboxId}-opt-${highlightedIndex}`
              : undefined
          }
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          onFocus={handleFocus}
          onChange={(event) => {
            setDraftQuery(event.target.value)
            setIsDropdownOpen(true)
            setHighlightedIndex(-1)
          }}
          onKeyDown={handleInputKeyDown}
        />
        {queryText.length > 0 && (
          <button
            type="button"
            className="search-clear-btn"
            aria-label={copy.search.clear}
            onMouseDown={(event) => event.preventDefault()}
            onClick={handleClear}
          >
            <X size={15} />
          </button>
        )}
      </form>

      {isDropdownOpen && suggestions.length > 0 && (
        <div
          id={listboxId}
          role="listbox"
          className="search-suggestions"
          aria-label={
            hasTypedSinceFocus ? copy.search.suggestionsHeading : copy.search.presetsHeading
          }
        >
          <div className="search-suggestions-title">
            {hasTypedSinceFocus ? copy.search.suggestionsHeading : copy.search.presetsHeading}
          </div>
          {suggestions.map((item, idx) => {
            const isHighlighted = idx === highlightedIndex
            const isCurrent = item.cityConfig?.id === city.id
            return (
              <button
                key={item.id}
                id={`${listboxId}-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={isHighlighted || isCurrent}
                className={`search-suggestion-item${isHighlighted ? ' is-highlighted' : ''}${
                  isCurrent ? ' is-current' : ''
                }`}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setHighlightedIndex(idx)}
                onClick={() => handlePickSuggestion(item)}
              >
                <span className="search-suggestion-icon" aria-hidden="true">
                  {item.kind === 'zip' ? <Hash size={14} /> : <MapPin size={14} />}
                </span>
                <span className="search-suggestion-text">
                  <span className="search-suggestion-label">{item.label}</span>
                  {item.sublabel && (
                    <span className="search-suggestion-sub">{item.sublabel}</span>
                  )}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )

  const layerSegmented = (
    <div
      className="layer-segmented"
      role="radiogroup"
      aria-label={copy.layersAriaLabel}
    >
      {LAYER_ORDER.map((mode) => {
        const isActive = layerMode === mode
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={isActive}
            className={`layer-segment-btn${isActive ? ' is-active' : ''}`}
            onClick={() => onChangeLayerMode(mode)}
          >
            {copy.layers[mode]}
          </button>
        )
      })}
    </div>
  )

  if (isMobile) {
    return (
      <header ref={containerRef} className="top-command-mobile">
        <div className="top-mobile-bar">
          {searchOmnibox}
          <button
            type="button"
            className={`icon-toggle-btn mobile-filters-btn${isDrawerOpen ? ' is-active' : ''}`}
            aria-label={
              isDrawerOpen ? copy.search.filtersToggleHide : copy.search.filtersToggleShow
            }
            aria-expanded={isDrawerOpen}
            onClick={onToggleDrawer}
          >
            <SlidersHorizontal size={18} />
          </button>
        </div>

        {!isDropdownOpen && (
          <div className="top-mobile-pill-strip">
            <div className="mobile-layer-pill">{layerSegmented}</div>
          </div>
        )}
      </header>
    )
  }

  const profileButtonLabel = activeProfileId
    ? formatProfileLabel(activeProfileId, language)
    : copy.search.customProfile

  return (
    <header ref={containerRef} className="top-command-desktop">
      {searchOmnibox}

      {layerSegmented}

      <button
        type="button"
        className={`drawer-pill-btn${isDrawerOpen ? ' is-active' : ''}`}
        aria-label={isDrawerOpen ? copy.search.filtersToggleHide : copy.search.filtersToggleShow}
        aria-expanded={isDrawerOpen}
        title={isDrawerOpen ? copy.search.filtersToggleHide : copy.search.filtersToggleShow}
        onClick={onToggleDrawer}
      >
        <SlidersHorizontal size={14} aria-hidden="true" />
        <span>{profileButtonLabel}</span>
      </button>
    </header>
  )
}
