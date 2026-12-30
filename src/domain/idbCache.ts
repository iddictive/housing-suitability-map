import { API_CACHE_STALE_TTL_MS, API_CACHE_TTL_MS, API_CACHE_VERSION } from './config'
import { boundsAreaDegSq, boundsContainBounds } from './geo'
import type { MapBounds } from './types'

const IDB_NAME = `housing-suitability-cache:${API_CACHE_VERSION}`
const IDB_VERSION = 2
const KV_STORE = 'kv'
const SNAPSHOT_STORE = 'snapshots'
const MAX_MEMORY_KV = 96
const MAX_MEMORY_SNAPSHOTS = 16
const MAX_IDB_SNAPSHOTS = 18

type KvEntry<T = unknown> = {
  key: string
  value: T
  storedAt: number
  expiresAt: number
  staleUntil: number
}

export type SnapshotKind = 'main' | 'buildings'

export type SnapshotCacheEntry<T = unknown> = {
  key: string
  kind: SnapshotKind
  cityId: string
  bounds: MapBounds
  area: number
  storedAt: number
  expiresAt: number
  staleUntil: number
  value: T
}

export type SnapshotLookupResult<T> = {
  value: T
  bounds: MapBounds
  cityId: string
  storedAt: number
  isExact: boolean
  isStale: boolean
}

const memoryKv = new Map<string, KvEntry>()
const memorySnapshots = new Map<string, SnapshotCacheEntry>()
let dbPromise: Promise<IDBDatabase | null> | null = null

const hasIndexedDb = (): boolean =>
  typeof globalThis !== 'undefined' &&
  typeof globalThis.indexedDB !== 'undefined' &&
  globalThis.indexedDB !== null

const openDb = (): Promise<IDBDatabase | null> => {
  if (!hasIndexedDb()) {
    return Promise.resolve(null)
  }

  if (dbPromise) {
    return dbPromise
  }

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = globalThis.indexedDB.open(IDB_NAME, IDB_VERSION)

      request.onupgradeneeded = (event) => {
        const db = request.result
        if (!db.objectStoreNames.contains(KV_STORE)) {
          db.createObjectStore(KV_STORE, { keyPath: 'key' })
        }
        if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
          const store = db.createObjectStore(SNAPSHOT_STORE, { keyPath: 'key' })
          store.createIndex('by_kind', 'kind', { unique: false })
        }
        // Evict stale pre-v2 cached responses/snapshots cleanly on schema bump
        if (event.oldVersion > 0 && event.oldVersion < IDB_VERSION && request.transaction) {
          if (db.objectStoreNames.contains(KV_STORE)) {
            request.transaction.objectStore(KV_STORE).clear()
          }
          if (db.objectStoreNames.contains(SNAPSHOT_STORE)) {
            request.transaction.objectStore(SNAPSHOT_STORE).clear()
          }
        }
      }

      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => {
          db.close()
          dbPromise = null
        }
        resolve(db)
      }

      request.onerror = () => {
        dbPromise = null
        resolve(null)
      }

      request.onblocked = () => {
        resolve(null)
      }
    } catch {
      dbPromise = null
      resolve(null)
    }
  })

  return dbPromise
}

const touchLru = <K, V>(map: Map<K, V>, key: K, value: V, maxSize: number) => {
  if (map.has(key)) {
    map.delete(key)
  }
  map.set(key, value)
  while (map.size > maxSize) {
    const oldestKey = map.keys().next().value
    if (oldestKey === undefined) break
    map.delete(oldestKey)
  }
}

const idbGet = async <T>(storeName: string, key: string): Promise<T | null> => {
  const db = await openDb()
  if (!db) return null

  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly')
      const req = tx.objectStore(storeName).get(key)
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

const idbPut = async <T>(storeName: string, entry: T): Promise<void> => {
  const db = await openDb()
  if (!db) return

  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite')
      tx.objectStore(storeName).put(entry)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

const idbGetSnapshotsByKind = async (kind: SnapshotKind): Promise<SnapshotCacheEntry[]> => {
  const db = await openDb()
  if (!db) return []

  return new Promise<SnapshotCacheEntry[]>((resolve) => {
    try {
      const tx = db.transaction(SNAPSHOT_STORE, 'readonly')
      const index = tx.objectStore(SNAPSHOT_STORE).index('by_kind')
      const req = index.getAll(kind)
      req.onsuccess = () => resolve((req.result as SnapshotCacheEntry[] | undefined) ?? [])
      req.onerror = () => resolve([])
    } catch {
      resolve([])
    }
  })
}

const pruneOldSnapshotsInIdb = async (): Promise<void> => {
  const db = await openDb()
  if (!db) return

  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(SNAPSHOT_STORE, 'readwrite')
      const store = tx.objectStore(SNAPSHOT_STORE)
      const req = store.getAll()

      req.onsuccess = () => {
        const entries = (req.result as SnapshotCacheEntry[] | undefined) ?? []
        const now = Date.now()
        const valid: SnapshotCacheEntry[] = []

        for (const entry of entries) {
          if (entry.staleUntil < now) {
            store.delete(entry.key)
          } else {
            valid.push(entry)
          }
        }

        if (valid.length > MAX_IDB_SNAPSHOTS) {
          valid.sort((a, b) => a.storedAt - b.storedAt)
          const excess = valid.length - MAX_IDB_SNAPSHOTS
          for (let i = 0; i < excess; i += 1) {
            store.delete(valid[i].key)
          }
        }
      }

      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

export const readKvCache = async <T>(
  key: string,
  options: { allowStale?: boolean } = {},
): Promise<{ value: T; isStale: boolean } | null> => {
  const now = Date.now()
  const mem = memoryKv.get(key)

  if (mem) {
    const isFresh = mem.expiresAt >= now
    const isWithinStale = mem.staleUntil >= now
    if (isFresh || (options.allowStale && isWithinStale)) {
      touchLru(memoryKv, key, mem, MAX_MEMORY_KV)
      return { value: mem.value as T, isStale: !isFresh }
    }
  }

  const stored = await idbGet<KvEntry<T>>(KV_STORE, key)
  if (!stored) {
    return null
  }

  const isFresh = stored.expiresAt >= now
  const isWithinStale = stored.staleUntil >= now

  if (!isFresh && !(options.allowStale && isWithinStale)) {
    return null
  }

  touchLru(memoryKv, key, stored, MAX_MEMORY_KV)
  return { value: stored.value, isStale: !isFresh }
}

export const writeKvCache = async <T>(
  key: string,
  value: T,
  ttlMs = API_CACHE_TTL_MS,
  staleTtlMs = API_CACHE_STALE_TTL_MS,
): Promise<void> => {
  const now = Date.now()
  const entry: KvEntry<T> = {
    key,
    value,
    storedAt: now,
    expiresAt: now + ttlMs,
    staleUntil: now + Math.max(ttlMs, staleTtlMs),
  }

  touchLru(memoryKv, key, entry, MAX_MEMORY_KV)
  await idbPut(KV_STORE, entry)
}

export const writeSnapshotCache = async <T>(
  key: string,
  kind: SnapshotKind,
  cityId: string,
  bounds: MapBounds,
  value: T,
  ttlMs = API_CACHE_TTL_MS,
  staleTtlMs = API_CACHE_STALE_TTL_MS,
): Promise<void> => {
  const now = Date.now()
  const entry: SnapshotCacheEntry<T> = {
    key,
    kind,
    cityId,
    bounds,
    area: boundsAreaDegSq(bounds),
    storedAt: now,
    expiresAt: now + ttlMs,
    staleUntil: now + Math.max(ttlMs, staleTtlMs),
    value,
  }

  touchLru(memorySnapshots, key, entry, MAX_MEMORY_SNAPSHOTS)
  await idbPut(SNAPSHOT_STORE, entry)
  void pruneOldSnapshotsInIdb()
}

/**
 * Looks up a cached snapshot either by exact key OR by superset-bounds containment
 * (any cached snapshot of the same kind whose bounds completely cover `targetBounds`).
 * Prefers exact fresh hits, then smallest-area containing fresh hits, and optionally stale hits.
 */
export const lookupSnapshotCache = async <T>(
  exactKey: string,
  kind: SnapshotKind,
  targetBounds: MapBounds,
  options: { allowStale?: boolean; boundsEpsilon?: number } = {},
): Promise<SnapshotLookupResult<T> | null> => {
  const now = Date.now()
  const allowStale = options.allowStale ?? false
  const epsilon = options.boundsEpsilon ?? 0.0005

  // 1. Check exact key in memory first
  const memExact = memorySnapshots.get(exactKey) as SnapshotCacheEntry<T> | undefined
  if (memExact) {
    if (memExact.expiresAt >= now) {
      touchLru(memorySnapshots, exactKey, memExact, MAX_MEMORY_SNAPSHOTS)
      return {
        value: memExact.value,
        bounds: memExact.bounds,
        cityId: memExact.cityId,
        storedAt: memExact.storedAt,
        isExact: true,
        isStale: false,
      }
    }
  }

  // 2. Check superset containment in memory (fresh only first)
  let bestMemSuperset: SnapshotCacheEntry<T> | null = null
  for (const entry of memorySnapshots.values()) {
    if (entry.kind !== kind || entry.expiresAt < now) continue
    if (!boundsContainBounds(entry.bounds, targetBounds, epsilon)) continue
    if (!bestMemSuperset || entry.area < bestMemSuperset.area) {
      bestMemSuperset = entry as SnapshotCacheEntry<T>
    }
  }

  if (bestMemSuperset) {
    return {
      value: bestMemSuperset.value,
      bounds: bestMemSuperset.bounds,
      cityId: bestMemSuperset.cityId,
      storedAt: bestMemSuperset.storedAt,
      isExact: bestMemSuperset.key === exactKey,
      isStale: false,
    }
  }

  // 3. Check exact key in IndexedDB
  const idbExact = await idbGet<SnapshotCacheEntry<T>>(SNAPSHOT_STORE, exactKey)
  if (idbExact && idbExact.expiresAt >= now) {
    touchLru(memorySnapshots, exactKey, idbExact, MAX_MEMORY_SNAPSHOTS)
    return {
      value: idbExact.value,
      bounds: idbExact.bounds,
      cityId: idbExact.cityId,
      storedAt: idbExact.storedAt,
      isExact: true,
      isStale: false,
    }
  }

  // 4. Scan IndexedDB snapshots of this kind for superset containment (and collect stale candidates)
  const allKindEntries = await idbGetSnapshotsByKind(kind)
  let bestFresh: SnapshotCacheEntry<T> | null = null
  let bestStale: SnapshotCacheEntry<T> | null =
    allowStale && memExact && memExact.staleUntil >= now
      ? memExact
      : allowStale && idbExact && idbExact.staleUntil >= now
        ? idbExact
        : null

  for (const entry of allKindEntries) {
    if (entry.staleUntil < now) continue
    const matchesExact = entry.key === exactKey
    const matchesBounds = matchesExact || boundsContainBounds(entry.bounds, targetBounds, epsilon)
    if (!matchesBounds) continue

    if (entry.expiresAt >= now) {
      if (!bestFresh || entry.area < bestFresh.area) {
        bestFresh = entry as SnapshotCacheEntry<T>
      }
    } else if (allowStale) {
      if (
        !bestStale ||
        (matchesExact && bestStale.key !== exactKey) ||
        entry.area < bestStale.area
      ) {
        bestStale = entry as SnapshotCacheEntry<T>
      }
    }
  }

  const chosen = bestFresh ?? bestStale
  if (!chosen) {
    return null
  }

  touchLru(memorySnapshots, chosen.key, chosen, MAX_MEMORY_SNAPSHOTS)
  return {
    value: chosen.value,
    bounds: chosen.bounds,
    cityId: chosen.cityId,
    storedAt: chosen.storedAt,
    isExact: chosen.key === exactKey,
    isStale: chosen.expiresAt < now,
  }
}

export const clearMemoryCaches = (): void => {
  memoryKv.clear()
  memorySnapshots.clear()
}
