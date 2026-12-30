import { REGISTRY_RISK_RADIUS_METERS } from './config'
import { boundsCachePart, cachedRequest } from './apiCache'
import { boundsContainPoint, clamp, latLngToMeters, metersPerDegreeLngForBounds } from './geo'
import type { LatLng, MapBounds, RegistryRiskLevel, RegistryRiskPoint } from './types'

type RegistryRiskPayload = {
  points?: Array<{
    id?: string | number
    lat?: string | number
    lng?: string | number
    lon?: string | number
    riskLevel?: string
    level?: string | number
    source?: string
  }>
}

const riskWeightByLevel: Record<RegistryRiskLevel, number> = {
  unknown: 0.5,
  low: 0.35,
  moderate: 0.7,
  high: 1,
}

export const REGISTRY_KDE_SIGMA_METERS = REGISTRY_RISK_RADIUS_METERS * 0.45

const normalizeRiskLevel = (value: unknown): RegistryRiskLevel => {
  const normalized = String(value ?? '').trim().toLowerCase()

  if (['3', 'high', 'level 3', 'tier 3'].includes(normalized)) {
    return 'high'
  }

  if (['2', 'moderate', 'medium', 'level 2', 'tier 2'].includes(normalized)) {
    return 'moderate'
  }

  if (['1', 'low', 'level 1', 'tier 1'].includes(normalized)) {
    return 'low'
  }

  return 'unknown'
}

const parseRegistryRiskPayload = (
  payload: RegistryRiskPayload,
  bounds: MapBounds,
): RegistryRiskPoint[] =>
  (payload.points ?? [])
    .map((item, index): RegistryRiskPoint | null => {
      const lat = Number(item.lat)
      const lng = Number(item.lng ?? item.lon)
      const riskLevel = normalizeRiskLevel(item.riskLevel ?? item.level)

      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        return null
      }

      const point: RegistryRiskPoint = {
        id: String(item.id ?? `registry-${index}`),
        lat,
        lng,
        riskLevel,
        weight: riskWeightByLevel[riskLevel],
        source: item.source ?? 'local dataset',
      }

      return boundsContainPoint(bounds, point) ? point : null
    })
    .filter((point): point is RegistryRiskPoint => Boolean(point))

const getBaseUrl = (): string => {
  try {
    return import.meta.env?.BASE_URL ?? '/'
  } catch {
    return '/'
  }
}

export const fetchRegistryRiskPoints = async (
  signal: AbortSignal,
  bounds: MapBounds,
  force = false,
): Promise<RegistryRiskPoint[]> =>
  cachedRequest<RegistryRiskPoint[]>(
    `registry-risk:${boundsCachePart(bounds)}`,
    async () => {
      const response = await fetch(`${getBaseUrl()}registry-risk.json`, { signal })

      if (response.status === 404) {
        return []
      }

      if (!response.ok) {
        throw new Error(`Registry risk ${response.status}`)
      }

      const payload = (await response.json()) as RegistryRiskPayload
      return parseRegistryRiskPayload(payload, bounds)
    },
    { force },
  )

/**
 * Computes registry risk score at a single point using the exact same meter-based
 * Gaussian kernel as the spatial KDE field so point inspector and map agree 100%.
 */
export const registryRiskScoreAtPoint = (
  point: LatLng,
  registryRiskPoints: RegistryRiskPoint[],
  averageRegistryDensity: number,
  bounds: MapBounds,
  metersPerDegreeLng = metersPerDegreeLngForBounds(bounds),
): number => {
  if (registryRiskPoints.length === 0) {
    return 0.5
  }

  const center = latLngToMeters(point, bounds, metersPerDegreeLng)
  const twoSigmaSq = 2 * REGISTRY_KDE_SIGMA_METERS * REGISTRY_KDE_SIGMA_METERS
  const maxDistSq = REGISTRY_RISK_RADIUS_METERS * REGISTRY_RISK_RADIUS_METERS
  let localWeightedDensity = 0

  for (let i = 0; i < registryRiskPoints.length; i += 1) {
    const rp = registryRiskPoints[i]
    const rx = (rp.lng - bounds.west) * metersPerDegreeLng
    const ry = (bounds.north - rp.lat) * 111_320
    const dx = center.x - rx
    const dy = center.y - ry
    const distSq = dx * dx + dy * dy

    if (distSq <= maxDistSq) {
      localWeightedDensity += rp.weight * Math.exp(-distSq / twoSigmaSq)
    }
  }

  if (localWeightedDensity <= 0 || averageRegistryDensity <= 0) {
    return 1
  }

  return clamp(Math.exp(-localWeightedDensity / (averageRegistryDensity * 2.5)))
}
