import type {
  AppLanguage,
  BasemapStyle,
  CityConfig,
  CriterionId,
  DataOrigin,
  EvaluationProfileId,
  FactorBreakdown,
  FactorLevel,
  LatLng,
  LayerMode,
  LoadStageId,
  LoadStageStatus,
  MapControlsProps,
  PoiCategory,
  PointAnalysis,
  ScoreBandId,
  ThemeMode,
} from './types'

export type AppCopy = {
  appTitle: string
  search: {
    placeholder: string
    ariaLabel: string
    clear: string
    searching: string
    presetsHeading: string
    suggestionsHeading: string
    zipHint: string
    notFound: string
    searchError: string
    filtersToggleShow: string
    filtersToggleHide: string
    customProfile: string
  }
  layers: Record<LayerMode, string>
  layersAriaLabel: string
  drawer: {
    title: string
    profile: string
    reset: string
    scale: string
    scaleRelative: string
    scaleAbsolute: string
    criteria: string
    topAreas: string
    strong: string
    growth: string
    noAreas: string
    advanced: string
    gridResolution: string
    heatmapOverlay: string
    opacity: string
    showPois: string
    drawArea: string
    cancelDraw: string
    clearArea: string
    dataSources: string
    sourcesInfo: string
    refreshData: string
    refreshing: string
    updatedAt: string
    customAreaActive: string
    theme: string
    themeDark: string
    themeLight: string
    language: string
    basemap: string
    basemapClean: string
    basemapOsm: string
  }
  inspector: {
    title: string
    pin: string
    unpin: string
    exportJson: string
    close: string
    score: string
    risk: string
    confidence: string
    strongest: string
    weakest: string
    factors: string
    pinnedSites: string
    removePin: string
    selectPointPrompt: string
    waterVerdict: string
    excludedVerdict: string
    verdicts: {
      strong: string
      balanced: string
      caution: string
      unsuitable: string
    }
    exportedToast: string
  }
  mobile: {
    tabPoint: string
    tabFilters: string
    dragHandle: string
    expandSheet: string
    collapseSheet: string
  }
  status: {
    updatingLive: string
    calculating: string
    fallbackNotice: string
    liveUnavailable: string
    drawHint: string
    retry: string
    dismiss: string
  }
  criteria: Record<CriterionId | 'land', string>
  profiles: Record<EvaluationProfileId, string>
  categories: Record<PoiCategory, string>
  scoreBands: Record<ScoreBandId, string>
  dataOrigins: Record<DataOrigin, string>
  stageNames: Record<LoadStageId, string>
  stageStatuses: Record<LoadStageStatus, string>
  factorLevels: Record<FactorLevel, string>
  genericSources: {
    traffic: string
    road: string
    rail: string
    airport: string
    nightlife: string
    center: string
  }
  genericPlaces: {
    park: string
    store: string
    venue: string
    station: string
    supermarket: string
    cafe: string
    bakery: string
    pharmacy: string
    library: string
    school: string
    selectedArea: string
  }
  directions: {
    center: string
    north: string
    south: string
    east: string
    west: string
  }
  units: {
    meters: string
    kilometers: string
    noData: string
    nearby: string
  }
  legend: {
    titles: Record<LayerMode, string>
    low: string
    mid: string
    high: string
  }
  mapTooltips: {
    zoomIn: string
    zoomOut: string
    recenter: string
    darkTheme: string
    lightTheme: string
    switchLanguage: string
    osmBasemap: string
    cleanBasemap: string
    drawArea: string
    clearArea: string
  }
}

const COPY: Record<AppLanguage, AppCopy> = {
  en: {
    appTitle: 'Housing Suitability Map',
    search: {
      placeholder: 'City, area, or ZIP',
      ariaLabel: 'Search city, neighborhood, or ZIP code',
      clear: 'Clear search',
      searching: 'Searching location',
      presetsHeading: 'Featured cities',
      suggestionsHeading: 'Suggestions',
      zipHint: 'US ZIP code',
      notFound: 'Location not found',
      searchError: 'Search service unavailable',
      filtersToggleShow: 'Open settings',
      filtersToggleHide: 'Close settings',
      customProfile: 'Custom',
    },
    layers: {
      suitability: 'Score',
      risk: 'Risk',
      opportunity: 'Potential',
    },
    layersAriaLabel: 'Map overlay layer',
    drawer: {
      title: 'Map settings',
      profile: 'Profile',
      reset: 'Reset',
      scale: 'Scale',
      scaleRelative: 'Relative',
      scaleAbsolute: 'Absolute',
      criteria: 'Criteria',
      topAreas: 'Top areas',
      strong: 'Strong',
      growth: 'Growth',
      noAreas: 'No ranked areas yet',
      advanced: 'Map & advanced',
      gridResolution: 'Grid resolution',
      heatmapOverlay: 'Suitability overlay',
      opacity: 'Opacity',
      showPois: 'Show places',
      drawArea: 'Draw area',
      cancelDraw: 'Cancel draw',
      clearArea: 'Clear area',
      dataSources: 'Data sources',
      sourcesInfo: 'Source details',
      refreshData: 'Refresh live data',
      refreshing: 'Refreshing...',
      updatedAt: 'Updated',
      customAreaActive: 'Custom area',
      theme: 'Theme',
      themeDark: 'Dark',
      themeLight: 'Light',
      language: 'Language',
      basemap: 'Basemap',
      basemapClean: 'Clean',
      basemapOsm: 'OSM',
    },
    inspector: {
      title: 'Point inspector',
      pin: 'Pin location',
      unpin: 'Remove pin',
      exportJson: 'Export JSON',
      close: 'Close inspector',
      score: 'Score',
      risk: 'Risk',
      confidence: 'Confidence',
      strongest: 'Strongest',
      weakest: 'Weakest',
      factors: 'Factors',
      pinnedSites: 'Pinned places',
      removePin: 'Remove pin',
      selectPointPrompt: 'Select any point on the map to inspect',
      waterVerdict: 'Water area',
      excludedVerdict: 'Non-residential zone',
      verdicts: {
        strong: 'Strong residential fit',
        balanced: 'Balanced trade-offs',
        caution: 'Elevated noise or risk',
        unsuitable: 'Poor residential fit',
      },
      exportedToast: 'Point report exported',
    },
    mobile: {
      tabPoint: 'Point',
      tabFilters: 'Filters',
      dragHandle: 'Resize panel',
      expandSheet: 'Expand details',
      collapseSheet: 'Collapse details',
    },
    status: {
      updatingLive: 'Updating live data',
      calculating: 'Computing map',
      fallbackNotice: 'Live layer unavailable, showing cached data',
      liveUnavailable: 'Some live sources could not be reached',
      drawHint: 'Drag on the map to select a custom area',
      retry: 'Retry',
      dismiss: 'Dismiss',
    },
    criteria: {
      parks: 'Parks',
      groceries: 'Groceries',
      noise: 'Noise',
      transit: 'Transit',
      center: 'Center',
      crime: 'Crime',
      registry: 'Registry',
      land: 'Land use',
    },
    profiles: {
      balanced: 'Balanced',
      quiet: 'Quiet',
      carfree: 'Car-free',
      family: 'Family',
    },
    categories: {
      parks: 'Parks',
      groceries: 'Groceries',
      noise: 'Noise',
      transit: 'Transit',
    },
    scoreBands: {
      'non-residential': 'Non-residential',
      critical: 'Critical',
      'very-poor': 'Very poor',
      poor: 'Poor',
      'below-average': 'Below average',
      average: 'Average',
      good: 'Good',
      'very-good': 'Very good',
      excellent: 'Excellent',
      top: 'Top',
    },
    dataOrigins: {
      seed: 'Built-in metro seed',
      cache: 'Local cache',
      live: 'Live sources',
      fallback: 'Fallback baseline',
    },
    stageNames: {
      osm: 'OpenStreetMap',
      crime: 'Crime incidents',
      registry: 'Registry records',
      noise: 'Noise corridors',
      traffic: 'Traffic volume',
      buildings: 'Building footprints',
    },
    stageStatuses: {
      idle: 'Standby',
      loading: 'Updating',
      cached: 'Cached',
      live: 'Live',
      empty: 'Unavailable',
      partial: 'Partial',
      error: 'Unavailable',
    },
    factorLevels: {
      low: 'Below average',
      moderate: 'Near average',
      high: 'Above average',
      water: 'Water',
      road: 'Roadway',
      'no-go': 'Non-residential',
      excluded: 'Excluded',
      residential: 'Residential',
      land: 'Open land',
      unknown: 'No data',
    },
    genericSources: {
      traffic: 'Traffic',
      road: 'Major road',
      rail: 'Rail line',
      airport: 'Airport',
      nightlife: 'Nightlife',
      center: 'to center',
    },
    genericPlaces: {
      park: 'Park',
      store: 'Store',
      venue: 'Venue',
      station: 'Station',
      supermarket: 'Supermarket',
      cafe: 'Cafe',
      bakery: 'Bakery',
      pharmacy: 'Pharmacy',
      library: 'Library',
      school: 'School',
      selectedArea: 'Selected area',
    },
    directions: {
      center: 'Center',
      north: 'North',
      south: 'South',
      east: 'East',
      west: 'West',
    },
    units: {
      meters: 'm',
      kilometers: 'km',
      noData: 'No data',
      nearby: 'nearby',
    },
    legend: {
      titles: {
        suitability: 'Suitability',
        risk: 'Risk',
        opportunity: 'Potential',
      },
      low: '0',
      mid: '50',
      high: '100',
    },
    mapTooltips: {
      zoomIn: 'Zoom in',
      zoomOut: 'Zoom out',
      recenter: 'Recenter map',
      darkTheme: 'Switch to dark theme',
      lightTheme: 'Switch to light theme',
      switchLanguage: 'Switch to Russian',
      osmBasemap: 'Switch to OpenStreetMap tiles',
      cleanBasemap: 'Switch to clean basemap',
      drawArea: 'Draw custom area',
      clearArea: 'Clear custom area',
    },
  },
  ru: {
    appTitle: 'Карта пригодности жилья',
    search: {
      placeholder: 'Город, район или индекс',
      ariaLabel: 'Поиск города, района или индекса',
      clear: 'Очистить поиск',
      searching: 'Поиск локации',
      presetsHeading: 'Города',
      suggestionsHeading: 'Варианты',
      zipHint: 'Индекс США',
      notFound: 'Локация не найдена',
      searchError: 'Сервис поиска недоступен',
      filtersToggleShow: 'Открыть настройки',
      filtersToggleHide: 'Закрыть настройки',
      customProfile: 'Свой',
    },
    layers: {
      suitability: 'Оценка',
      risk: 'Риск',
      opportunity: 'Потенциал',
    },
    layersAriaLabel: 'Слой карты',
    drawer: {
      title: 'Настройки карты',
      profile: 'Профиль',
      reset: 'Сброс',
      scale: 'Шкала',
      scaleRelative: 'Относит.',
      scaleAbsolute: 'Абсолют.',
      criteria: 'Критерии',
      topAreas: 'Лучшие районы',
      strong: 'Сильные',
      growth: 'Рост',
      noAreas: 'Районы еще не рассчитаны',
      advanced: 'Карта и сетка',
      gridResolution: 'Шаг сетки',
      heatmapOverlay: 'Тепловой слой',
      opacity: 'Прозрачность',
      showPois: 'Показать объекты',
      drawArea: 'Выбрать область',
      cancelDraw: 'Отмена',
      clearArea: 'Сбросить область',
      dataSources: 'Источники данных',
      sourcesInfo: 'О данных',
      refreshData: 'Обновить live-данные',
      refreshing: 'Обновление...',
      updatedAt: 'Обновлено',
      customAreaActive: 'Своя область',
      theme: 'Тема',
      themeDark: 'Темная',
      themeLight: 'Светлая',
      language: 'Язык',
      basemap: 'Карта',
      basemapClean: 'Чистая',
      basemapOsm: 'OSM',
    },
    inspector: {
      title: 'Инспектор точки',
      pin: 'Закрепить место',
      unpin: 'Убрать из закрепленных',
      exportJson: 'Экспорт JSON',
      close: 'Закрыть инспектор',
      score: 'Оценка',
      risk: 'Риск',
      confidence: 'Точность',
      strongest: 'Сильная сторона',
      weakest: 'Слабая сторона',
      factors: 'Факторы',
      pinnedSites: 'Закрепленные места',
      removePin: 'Убрать место',
      selectPointPrompt: 'Нажмите на любую точку карты для оценки',
      waterVerdict: 'Водная поверхность',
      excludedVerdict: 'Нежилая зона',
      verdicts: {
        strong: 'Сильный жилой вариант',
        balanced: 'Сбалансированный вариант',
        caution: 'Повышенный шум или риск',
        unsuitable: 'Низкая пригодность',
      },
      exportedToast: 'Отчет по точке сохранен',
    },
    mobile: {
      tabPoint: 'Точка',
      tabFilters: 'Фильтры',
      dragHandle: 'Изменить высоту панели',
      expandSheet: 'Развернуть детали',
      collapseSheet: 'Свернуть детали',
    },
    status: {
      updatingLive: 'Обновление данных',
      calculating: 'Расчёт карты',
      fallbackNotice: 'Live-слой недоступен, показан кэш',
      liveUnavailable: 'Часть источников недоступна',
      drawHint: 'Проведите по карте, чтобы выделить область',
      retry: 'Повторить',
      dismiss: 'Закрыть',
    },
    criteria: {
      parks: 'Парки',
      groceries: 'Продукты',
      noise: 'Шум',
      transit: 'Транспорт',
      center: 'Центр',
      crime: 'Криминал',
      registry: 'Реестр',
      land: 'Тип земли',
    },
    profiles: {
      balanced: 'Баланс',
      quiet: 'Тихий',
      carfree: 'Без машины',
      family: 'Семья',
    },
    categories: {
      parks: 'Парки',
      groceries: 'Продукты',
      noise: 'Шум',
      transit: 'Транспорт',
    },
    scoreBands: {
      'non-residential': 'Нежилое',
      critical: 'Критично',
      'very-poor': 'Очень плохо',
      poor: 'Плохо',
      'below-average': 'Ниже среднего',
      average: 'Средне',
      good: 'Хорошо',
      'very-good': 'Очень хорошо',
      excellent: 'Отлично',
      top: 'Топ',
    },
    dataOrigins: {
      seed: 'Встроенная база',
      cache: 'Локальный кэш',
      live: 'Актуальные данные',
      fallback: 'Резервный слой',
    },
    stageNames: {
      osm: 'OpenStreetMap',
      crime: 'Инциденты',
      registry: 'Реестр риска',
      noise: 'Источники шума',
      traffic: 'Трафик дорог',
      buildings: 'Контуры зданий',
    },
    stageStatuses: {
      idle: 'Ожидание',
      loading: 'Загрузка',
      cached: 'Кэш',
      live: 'Онлайн',
      empty: 'Нет данных',
      partial: 'Частично',
      error: 'Недоступно',
    },
    factorLevels: {
      low: 'Ниже среднего',
      moderate: 'Около среднего',
      high: 'Выше среднего',
      water: 'Вода',
      road: 'Дорога',
      'no-go': 'Нежилая зона',
      excluded: 'Исключено',
      residential: 'Жилая зона',
      land: 'Земля',
      unknown: 'Нет данных',
    },
    genericSources: {
      traffic: 'Трафик',
      road: 'Магистраль',
      rail: 'Ж/д линия',
      airport: 'Аэропорт',
      nightlife: 'Ночная зона',
      center: 'до центра',
    },
    genericPlaces: {
      park: 'Парк',
      store: 'Магазин',
      venue: 'Заведение',
      station: 'Станция',
      supermarket: 'Супермаркет',
      cafe: 'Кафе',
      bakery: 'Пекарня',
      pharmacy: 'Аптека',
      library: 'Библиотека',
      school: 'Школа',
      selectedArea: 'Выбранная область',
    },
    directions: {
      center: 'центр',
      north: 'север',
      south: 'юг',
      east: 'восток',
      west: 'запад',
    },
    units: {
      meters: 'м',
      kilometers: 'км',
      noData: 'Нет данных',
      nearby: 'рядом',
    },
    legend: {
      titles: {
        suitability: 'Пригодность',
        risk: 'Риск',
        opportunity: 'Потенциал',
      },
      low: '0',
      mid: '50',
      high: '100',
    },
    mapTooltips: {
      zoomIn: 'Приблизить',
      zoomOut: 'Отдалить',
      recenter: 'Центрировать карту',
      darkTheme: 'Темная тема',
      lightTheme: 'Светлая тема',
      switchLanguage: 'Switch to English',
      osmBasemap: 'Карта OpenStreetMap',
      cleanBasemap: 'Чистая подложка',
      drawArea: 'Выбрать область',
      clearArea: 'Сбросить область',
    },
  },
}

export function getCopy(lang: AppLanguage): AppCopy {
  return COPY[lang]
}

export function formatDistance(meters: number, lang: AppLanguage): string {
  const safeMeters = Math.max(0, meters)
  const units = COPY[lang].units
  if (safeMeters < 1000) {
    return `${Math.round(safeMeters)}\u00A0${units.meters}`
  }
  const km = safeMeters / 1000
  const formatted = km >= 10 ? km.toFixed(0) : km.toFixed(1)
  return `${formatted}\u00A0${units.kilometers}`
}

export function formatGridMeters(meters: number, lang: AppLanguage): string {
  return lang === 'ru' ? `${meters} м` : `${meters}m`
}

export function formatCoords(point: LatLng): string {
  return `${point.lat.toFixed(4)}, ${point.lng.toFixed(4)}`
}

export function formatSnappedNote(distanceMeters: number, lang: AppLanguage): string {
  const dist = formatDistance(distanceMeters, lang)
  return lang === 'ru' ? `Ближайшее жильё, ${dist}` : `Nearest residential, ${dist}`
}

export function formatBandLabel(bandId: ScoreBandId, lang: AppLanguage): string {
  return COPY[lang].scoreBands[bandId]
}

export function formatVerdict(analysis: PointAnalysis, lang: AppLanguage): string {
  const copy = COPY[lang].inspector
  if (analysis.isWater) {
    return copy.waterVerdict
  }
  if (analysis.isExcluded) {
    return copy.excludedVerdict
  }
  return copy.verdicts[analysis.verdictTone]
}

export function formatHeroBand(analysis: PointAnalysis, lang: AppLanguage): string {
  const copy = COPY[lang].inspector
  if (analysis.isWater) {
    return copy.waterVerdict
  }
  if (analysis.isExcluded) {
    return copy.excludedVerdict
  }
  return COPY[lang].scoreBands[analysis.bandId]
}

export function formatCriterionLabel(id: CriterionId | 'land', lang: AppLanguage): string {
  return COPY[lang].criteria[id]
}

export function formatProfileLabel(id: EvaluationProfileId, lang: AppLanguage): string {
  return COPY[lang].profiles[id]
}

export function formatDataOrigin(origin: DataOrigin, lang: AppLanguage): string {
  return COPY[lang].dataOrigins[origin]
}

export function formatStageStatus(status: LoadStageStatus, lang: AppLanguage): string {
  return COPY[lang].stageStatuses[status]
}

const RU_CITY_DISPLAY: Record<string, string> = {
  'ma-boston': 'Бостон, MA',
  'ma-cambridge': 'Кембридж, MA',
  'ma-somerville': 'Сомервилл, MA',
  'ma-brookline': 'Бруклайн, MA',
  'ru-moscow': 'Москва',
  'ru-saint-petersburg': 'Санкт-Петербург',
  'ru-kazan': 'Казань',
  'ru-yekaterinburg': 'Екатеринбург',
}

export function formatCityDisplay(city: CityConfig, lang: AppLanguage = 'en'): string {
  if (city.city.trim().toLowerCase() === 'selected area') {
    return COPY[lang].genericPlaces.selectedArea
  }
  if (lang === 'ru' && RU_CITY_DISPLAY[city.id]) {
    return RU_CITY_DISPLAY[city.id]
  }
  if (city.countryCode === 'us' && city.state) {
    return `${city.city}, ${city.state}`
  }
  return city.city
}

const DIRECTION_EXACT_RE = /^(center|north|south|east|west)$/i
const DIRECTION_SUFFIX_RE = /^(.+?)\s+(center|north|south|east|west)$/i

export function formatDirectionalCheckpointName(name: string, lang: AppLanguage): string {
  const trimmed = name.trim()
  if (lang !== 'ru') return trimmed
  const dirs = COPY.ru.directions
  const exact = trimmed.match(DIRECTION_EXACT_RE)
  if (exact) {
    const key = exact[1].toLowerCase() as keyof typeof dirs
    const word = dirs[key]
    return word.charAt(0).toUpperCase() + word.slice(1)
  }
  const suffixed = trimmed.match(DIRECTION_SUFFIX_RE)
  if (suffixed) {
    const prefix = suffixed[1].trim()
    const key = suffixed[2].toLowerCase() as keyof typeof dirs
    return `${prefix}, ${dirs[key]}`
  }
  return trimmed
}

export function getLayerMetricLabels(lang: AppLanguage): Record<LayerMode, string> {
  return COPY[lang].layers
}

export function unicodeSlugify(value: string): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'point'
}

function localizeGenericPlaceName(name: string, lang: AppLanguage): string {
  const normalized = name.trim().toLowerCase()
  const places = COPY[lang].genericPlaces
  if (normalized === 'park' || normalized === 'park area') return places.park
  if (normalized === 'store' || normalized === 'shop' || normalized === 'convenience') return places.store
  if (normalized === 'supermarket') return places.supermarket
  if (normalized === 'venue' || normalized === 'bar' || normalized === 'pub') return places.venue
  if (normalized === 'station' || normalized === 'stop' || normalized === 'transit') return places.station
  if (normalized === 'cafe') return places.cafe
  if (normalized === 'bakery') return places.bakery
  if (normalized === 'pharmacy') return places.pharmacy
  if (normalized === 'library') return places.library
  if (normalized === 'school') return places.school
  return name.trim()
}

function localizeGenericSourceName(name: string, lang: AppLanguage): string {
  const normalized = name.trim().toLowerCase()
  const sources = COPY[lang].genericSources
  if (normalized === 'traffic' || normalized === 'heavy traffic') return sources.traffic
  if (normalized === 'road' || normalized === 'major road') return sources.road
  if (normalized === 'rail' || normalized === 'railway') return sources.rail
  if (normalized === 'airport') return sources.airport
  if (normalized === 'nightlife') return sources.nightlife
  return localizeGenericPlaceName(name, lang)
}

/**
 * Formats factor metrics strictly from structured `FactorBreakdown.metrics`
 * so EN always renders `m`/`km` and RU always renders `м`/`км` cleanly.
 */
export function formatFactorDetail(factor: FactorBreakdown, lang: AppLanguage): string {
  const copy = COPY[lang]
  const { metrics, id } = factor

  if (!metrics.hasData) {
    return copy.units.noData
  }

  if (id === 'land') {
    const level = metrics.level ?? 'unknown'
    return copy.factorLevels[level]
  }

  if (id === 'crime' || id === 'registry') {
    const levelText = metrics.level ? copy.factorLevels[metrics.level] : null
    const count = metrics.nearbyCount
    if (levelText && typeof count === 'number') {
      return `${levelText}, ${count}`
    }
    if (levelText) {
      return levelText
    }
    if (typeof count === 'number') {
      return `${count} ${copy.units.nearby}`
    }
    return copy.units.noData
  }

  if (id === 'center') {
    if (typeof metrics.distanceMeters === 'number') {
      return `${formatDistance(metrics.distanceMeters, lang)} ${copy.genericSources.center}`
    }
    return copy.units.noData
  }

  if (id === 'noise') {
    const primaryDist =
      typeof metrics.distanceMeters === 'number' ? formatDistance(metrics.distanceMeters, lang) : null
    const secondaryDist =
      typeof metrics.secondaryDistanceMeters === 'number'
        ? formatDistance(metrics.secondaryDistanceMeters, lang)
        : null
    const sourceName = metrics.nearestName
      ? localizeGenericSourceName(metrics.nearestName, lang)
      : null

    if (sourceName && primaryDist) {
      return `${sourceName}, ${primaryDist}`
    }
    if (primaryDist) {
      return `${copy.genericSources.traffic}, ${primaryDist}`
    }
    if (secondaryDist) {
      return `${copy.genericSources.nightlife}, ${secondaryDist}`
    }
    if (metrics.level) {
      return copy.factorLevels[metrics.level]
    }
    return copy.units.noData
  }

  // Amenities: parks, groceries, transit
  const distText =
    typeof metrics.distanceMeters === 'number' ? formatDistance(metrics.distanceMeters, lang) : null
  const placeName = metrics.nearestName?.trim()
    ? localizeGenericPlaceName(metrics.nearestName, lang)
    : null

  if (placeName && distText) {
    return `${placeName}, ${distText}`
  }
  if (distText) {
    return distText
  }
  if (typeof metrics.nearbyCount === 'number') {
    return `${metrics.nearbyCount} ${copy.units.nearby}`
  }
  return copy.units.noData
}

export function getCategoryLabels(lang: AppLanguage): Record<PoiCategory, string> {
  return COPY[lang].categories
}

export function getLegendLabels(
  mode: LayerMode,
  lang: AppLanguage,
): MapControlsProps['legendLabels'] {
  const legend = COPY[lang].legend
  return {
    title: legend.titles[mode],
    low: legend.low,
    mid: legend.mid,
    high: legend.high,
  }
}

export function getMapControlTooltips(
  lang: AppLanguage,
  theme: ThemeMode,
  basemap: BasemapStyle,
): MapControlsProps['tooltips'] {
  const t = COPY[lang].mapTooltips
  return {
    zoomIn: t.zoomIn,
    zoomOut: t.zoomOut,
    recenter: t.recenter,
    toggleTheme: theme === 'light' ? t.darkTheme : t.lightTheme,
    toggleLanguage: t.switchLanguage,
    toggleBasemap: basemap === 'clean' ? t.osmBasemap : t.cleanBasemap,
    drawArea: t.drawArea,
    clearArea: t.clearArea,
  }
}

export function formatShortTimestamp(iso: string | null, lang: AppLanguage): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  try {
    return new Intl.DateTimeFormat(lang === 'ru' ? 'ru-RU' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  } catch {
    return null
  }
}
