import { DEFAULT_CELL_SIZE_METERS, RESOLUTION_OPTIONS } from './config'
import type { AppLanguage, LayerMode, ScoreScaleMode, ThemeMode, UrlAppState } from './types'

const VALID_LAYERS = new Set<LayerMode>(['suitability', 'risk', 'opportunity'])
const VALID_PROFILES = new Set<string>(['balanced', 'quiet', 'carfree', 'family', 'custom'])
const VALID_GRIDS = new Set<number>(RESOLUTION_OPTIONS)

function parseFiniteNumber(raw: string | null, min: number, max: number): number | undefined {
  if (raw === null || raw.trim() === '') return undefined
  const num = Number(raw)
  if (!Number.isFinite(num) || num < min || num > max) return undefined
  return num
}

export function parseUrlState(search?: string): UrlAppState {
  if (typeof window === 'undefined' && search === undefined) {
    return {}
  }
  const params = new URLSearchParams(search ?? window.location.search)
  const state: UrlAppState = {}

  const city = params.get('city')?.trim()
  if (city) state.cityId = city

  const query = params.get('q')?.trim()
  if (query) state.query = query

  const lat = parseFiniteNumber(params.get('lat'), -90, 90)
  const lng = parseFiniteNumber(params.get('lng'), -180, 180)
  if (lat !== undefined && lng !== undefined) {
    state.lat = lat
    state.lng = lng
  }

  const zoom = parseFiniteNumber(params.get('z'), 2, 20)
  if (zoom !== undefined) state.zoom = zoom

  const plat = parseFiniteNumber(params.get('plat'), -90, 90)
  const plng = parseFiniteNumber(params.get('plng'), -180, 180)
  if (plat !== undefined && plng !== undefined) {
    state.pointLat = plat
    state.pointLng = plng
  }

  const layer = params.get('layer')
  if (layer && VALID_LAYERS.has(layer as LayerMode)) {
    state.layer = layer as LayerMode
  }

  const profile = params.get('profile')
  if (profile && VALID_PROFILES.has(profile)) {
    state.profile = profile
  }

  const gridRaw = parseFiniteNumber(params.get('grid'), 25, 500)
  if (gridRaw !== undefined && VALID_GRIDS.has(gridRaw)) {
    state.grid = gridRaw
  }

  const lang = params.get('lang')
  if (lang === 'en' || lang === 'ru') {
    state.lang = lang as AppLanguage
  }

  const theme = params.get('theme')
  if (theme === 'light' || theme === 'dark') {
    state.theme = theme as ThemeMode
  }

  const scale = params.get('scale')
  if (scale === 'relative' || scale === 'absolute') {
    state.scale = scale as ScoreScaleMode
  }

  return state
}

export function serializeUrlState(state: UrlAppState): string {
  const params = new URLSearchParams()

  if (state.cityId) {
    params.set('city', state.cityId)
  } else if (state.query) {
    params.set('q', state.query)
  }

  if (typeof state.lat === 'number' && typeof state.lng === 'number') {
    params.set('lat', state.lat.toFixed(4))
    params.set('lng', state.lng.toFixed(4))
  }

  if (typeof state.zoom === 'number') {
    params.set('z', String(Math.round(state.zoom * 10) / 10))
  }

  if (typeof state.pointLat === 'number' && typeof state.pointLng === 'number') {
    params.set('plat', state.pointLat.toFixed(4))
    params.set('plng', state.pointLng.toFixed(4))
  }

  if (state.layer && state.layer !== 'suitability') {
    params.set('layer', state.layer)
  }

  if (state.profile && state.profile !== 'balanced') {
    params.set('profile', state.profile)
  }

  if (typeof state.grid === 'number' && state.grid !== DEFAULT_CELL_SIZE_METERS) {
    params.set('grid', String(state.grid))
  }

  if (state.lang && state.lang !== 'en') {
    params.set('lang', state.lang)
  }

  if (state.theme && state.theme !== 'dark') {
    params.set('theme', state.theme)
  }

  if (state.scale && state.scale !== 'relative') {
    params.set('scale', state.scale)
  }

  const str = params.toString()
  return str ? `?${str}` : ''
}

export function syncUrlState(state: UrlAppState): void {
  if (typeof window === 'undefined') return
  const nextSearch = serializeUrlState(state)
  if (window.location.search === nextSearch) return

  const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`
  try {
    window.history.replaceState(null, '', nextUrl)
  } catch {
    // Ignore history API restrictions in opaque origins
  }
}
