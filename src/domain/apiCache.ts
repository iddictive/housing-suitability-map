import {
  API_CACHE_TTL_MS,
  API_CACHE_VERSION,
  OVERPASS_ENDPOINTS,
  ZONE_SNAPSHOT_TTL_MS,
} from './config'
import {
  lookupSnapshotCache,
  readKvCache,
  writeKvCache,
  writeSnapshotCache,
  type SnapshotKind,
  type SnapshotLookupResult,
} from './idbCache'
import type { CityConfig, MapBounds, OverpassElement } from './types'

const OVERPASS_TIMEOUT_MS = 55_000
const OVERPASS_CONCURRENCY = 2
const OVERPASS_START_DELAY_MS = 140
const ENDPOINT_COOLDOWN_MS = 60_000

let activeOverpassRequests = 0
const overpassRequestQueue: Array<() => void> = []
const endpointCooldownUntil = new Map<string, number>()
const inFlightRequests = new Map<string, Promise<unknown>>()

const apiCacheKey = (key: string) => `${API_CACHE_VERSION}:${key}`

export const boundsCachePart = (bounds: MapBounds): string =>
  `${bounds.south.toFixed(4)},${bounds.west.toFixed(4)},${bounds.north.toFixed(4)},${bounds.east.toFixed(4)}`

export const zoneSnapshotKey = (
  kind: SnapshotKind,
  city: Pick<CityConfig, 'id' | 'bounds' | 'dataBounds'>,
  bounds = city.dataBounds ?? city.bounds,
): string => `zone-snapshot-v2:${kind}:${city.id}:${boundsCachePart(bounds)}`

export const readZoneSnapshot = async <T>(
  kind: SnapshotKind,
  city: Pick<CityConfig, 'id' | 'bounds' | 'dataBounds'>,
  bounds = city.dataBounds ?? city.bounds,
  options: { allowStale?: boolean } = {},
): Promise<SnapshotLookupResult<T> | null> => {
  const key = zoneSnapshotKey(kind, city, bounds)
  return lookupSnapshotCache<T>(key, kind, bounds, options)
}

export const writeZoneSnapshot = async <T>(
  kind: SnapshotKind,
  city: Pick<CityConfig, 'id' | 'bounds' | 'dataBounds'>,
  value: T,
  bounds = city.dataBounds ?? city.bounds,
): Promise<void> => {
  const key = zoneSnapshotKey(kind, city, bounds)
  await writeSnapshotCache(key, kind, city.id, bounds, value, ZONE_SNAPSHOT_TTL_MS)
}

export const cachedRequest = async <T>(
  key: string,
  request: () => Promise<T>,
  options: { force?: boolean; ttlMs?: number } = {},
): Promise<T> => {
  const normalizedKey = apiCacheKey(key)

  if (!options.force) {
    const cached = await readKvCache<T>(normalizedKey, { allowStale: false })
    if (cached) {
      return cached.value
    }

    const existing = inFlightRequests.get(normalizedKey)
    if (existing) {
      return existing as Promise<T>
    }
  }

  const run = (async () => {
    try {
      const value = await request()
      await writeKvCache(normalizedKey, value, options.ttlMs ?? API_CACHE_TTL_MS)
      return value
    } catch (error) {
      const stale = await readKvCache<T>(normalizedKey, { allowStale: true })
      if (stale) {
        return stale.value
      }
      throw error
    } finally {
      inFlightRequests.delete(normalizedKey)
    }
  })()

  if (!options.force) {
    inFlightRequests.set(normalizedKey, run)
  }

  return run
}

const wait = (milliseconds: number, signal?: AbortSignal): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }

    const abort = () => {
      globalThis.clearTimeout(timeoutId)
      reject(new DOMException('Aborted', 'AbortError'))
    }

    const timeoutId = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, milliseconds)

    signal?.addEventListener('abort', abort, { once: true })
  })

const releaseOverpassSlot = () => {
  activeOverpassRequests = Math.max(0, activeOverpassRequests - 1)
  const next = overpassRequestQueue.shift()
  if (next) {
    queueMicrotask(next)
  }
}

const acquireOverpassSlot = (signal: AbortSignal): Promise<() => void> =>
  new Promise<() => void>((resolve, reject) => {
    let queueEntry: (() => void) | null = null
    const rejectAbort = () => reject(new DOMException('Aborted', 'AbortError'))

    const abortWhileQueued = () => {
      if (queueEntry) {
        const index = overpassRequestQueue.indexOf(queueEntry)
        if (index >= 0) {
          overpassRequestQueue.splice(index, 1)
        }
        queueEntry = null
      }
      rejectAbort()
    }

    const begin = () => {
      queueEntry = null
      signal.removeEventListener('abort', abortWhileQueued)

      if (signal.aborted) {
        rejectAbort()
        return
      }

      activeOverpassRequests += 1
      let released = false
      const release = () => {
        if (released) return
        released = true
        releaseOverpassSlot()
      }

      wait(OVERPASS_START_DELAY_MS, signal)
        .then(() => resolve(release))
        .catch((error) => {
          release()
          reject(error)
        })
    }

    if (signal.aborted) {
      rejectAbort()
      return
    }

    if (activeOverpassRequests < OVERPASS_CONCURRENCY) {
      begin()
      return
    }

    queueEntry = begin
    signal.addEventListener('abort', abortWhileQueued, { once: true })
    overpassRequestQueue.push(begin)
  })

const orderedOverpassEndpoints = (): string[] => {
  const now = Date.now()
  const healthy: string[] = []
  const cooledDown: string[] = []

  for (const endpoint of OVERPASS_ENDPOINTS) {
    const until = endpointCooldownUntil.get(endpoint) ?? 0
    if (until <= now) {
      healthy.push(endpoint)
    } else {
      cooledDown.push(endpoint)
    }
  }

  return [...healthy, ...cooledDown]
}

const fetchWithTimeout = async (
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<Response> => {
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timeout = globalThis.setTimeout(() => controller.abort(), timeoutMs)

  if (signal.aborted) {
    controller.abort()
  } else {
    signal.addEventListener('abort', abort, { once: true })
  }

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    })
  } finally {
    globalThis.clearTimeout(timeout)
    signal.removeEventListener('abort', abort)
  }
}

export const fetchOverpassJson = async (
  query: string,
  signal: AbortSignal,
  label: string,
): Promise<{ elements?: OverpassElement[] }> => {
  const release = await acquireOverpassSlot(signal)

  try {
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }

    const encodedBody = `data=${encodeURIComponent(query)}`
    let lastError: unknown = null
    let lastPayload: { elements?: OverpassElement[] } | null = null

    for (const endpoint of orderedOverpassEndpoints()) {
      try {
        const response = await fetchWithTimeout(
          endpoint,
          {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            },
            body: encodedBody,
          },
          signal,
          OVERPASS_TIMEOUT_MS,
        )

        if (!response.ok) {
          endpointCooldownUntil.set(endpoint, Date.now() + ENDPOINT_COOLDOWN_MS)
          throw new Error(`Overpass ${label} ${response.status}`)
        }

        const payload = (await response.json()) as { elements?: OverpassElement[] }
        endpointCooldownUntil.delete(endpoint)
        lastPayload = payload

        if ((payload.elements ?? []).length === 0) {
          await wait(250, signal)
          continue
        }

        return payload
      } catch (error) {
        if (signal.aborted) {
          throw error
        }
        endpointCooldownUntil.set(endpoint, Date.now() + ENDPOINT_COOLDOWN_MS)
        lastError = error
        await wait(250, signal)
      }
    }

    if (lastPayload) {
      return lastPayload
    }

    throw lastError instanceof Error ? lastError : new Error(`Overpass ${label} unavailable`)
  } finally {
    release()
  }
}
