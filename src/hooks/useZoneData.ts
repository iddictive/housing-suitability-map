import { useCallback, useEffect, useRef, useState } from 'react'
import {
  FALLBACK_POIS,
  INITIAL_LOAD_STAGES,
  MAX_CUSTOM_LIVE_LAT_SPAN,
  MAX_CUSTOM_LIVE_LNG_SPAN,
} from '../domain/config'
import { boundsCachePart, readZoneSnapshot, writeZoneSnapshot } from '../domain/apiCache'
import { loadUsChunksForBounds } from '../domain/chunkStore'
import { centerForBounds } from '../domain/geo'
import {
  canServeFromBostonSeed,
  fetchBuildingFootprints,
  fetchCrimeIncidents,
  fetchNoiseAndLandMasks,
  fetchNoiseComplaints,
  fetchPois,
  fetchTrafficSegments,
  loadBostonSeedV2,
  sliceBuildingSnapshotToBounds,
  sliceMainSnapshotToBounds,
  supportsBostonCrimeData,
  supportsLocalRegistryRiskData,
  supportsMassDotTrafficData,
  supportsNoiseComplaintsData,
} from '../domain/dataSources'
import { fetchRegistryRiskPoints } from '../domain/registryRisk'
import type {
  BuildingDataSnapshot,
  CityConfig,
  DataOrigin,
  LoadStage,
  LoadStageId,
  MainDataSnapshot,
  MapBounds,
  UseZoneDataResult,
  ZoneDataState,
} from '../domain/types'

const createEmptyStages = (): Record<LoadStageId, LoadStage> => ({
  osm: { ...INITIAL_LOAD_STAGES.osm },
  crime: { ...INITIAL_LOAD_STAGES.crime },
  registry: { ...INITIAL_LOAD_STAGES.registry },
  noise: { ...INITIAL_LOAD_STAGES.noise },
  traffic: { ...INITIAL_LOAD_STAGES.traffic },
  buildings: { ...INITIAL_LOAD_STAGES.buildings },
})

const createInitialState = (): ZoneDataState => ({
  pois: [],
  crimeIncidents: [],
  registryRiskPoints: [],
  noiseSegments: [],
  noiseComplaints: [],
  landPenaltyAreas: [],
  trafficSegments: [],
  buildingFootprints: [],
  residentialSeedGrid: null,
  dataMode: 'live',
  crimeDataMode: 'empty',
  registryDataMode: 'empty',
  buildingDataMode: 'loading',
  buildingTotalCount: 0,
  buildingIsCapped: false,
  effectiveBounds: null,
  dataOrigin: 'seed',
  fetchedAt: null,
  isLoading: true,
  isRefreshing: false,
  loadProgress: 0,
  loadStages: createEmptyStages(),
  error: null,
})

const stagesFromSnapshots = (
  main: MainDataSnapshot,
  buildings: BuildingDataSnapshot | null,
  origin: 'cached' | 'live',
): Record<LoadStageId, LoadStage> => ({
  osm: {
    label: 'OSM',
    status: main.pois.length > 0 ? origin : 'empty',
    count: main.pois.length,
  },
  crime: {
    label: 'Crime',
    status: main.crimeIncidents.length > 0 ? origin : 'empty',
    count: main.crimeIncidents.length,
  },
  registry: {
    label: 'Registry',
    status: main.registryRiskPoints.length > 0 ? origin : 'empty',
    count: main.registryRiskPoints.length,
  },
  noise: {
    label: 'Noise',
    status: main.noiseSegments.length > 0 || main.landPenaltyAreas.length > 0 ? origin : 'empty',
    count: main.noiseSegments.length,
  },
  traffic: {
    label: 'Traffic',
    status: main.trafficSegments.length > 0 ? origin : 'empty',
    count: main.trafficSegments.length,
  },
  buildings: buildings
    ? {
        label: 'Buildings',
        status:
          buildings.buildingDataMode === 'live'
            ? origin
            : buildings.buildingDataMode === 'partial'
              ? 'partial'
              : 'empty',
        count: buildings.buildingTotalCount,
      }
    : { label: 'Buildings', status: 'loading' },
})

const isAbortError = (error: unknown): boolean =>
  error instanceof DOMException && error.name === 'AbortError'

/**
 * Loads and caches all spatial datasets for `city`:
 * - Instant zero-network cold start for Boston / Cambridge / Somerville / Brookline / Greater Boston
 *   sub-regions via precomputed `boston-seed.v2.json`.
 * - Instant superset-bounds cache hits from IndexedDB for any previously loaded city or region.
 * - Live upstream fetches execute ONLY on explicit `refresh()` or when exploring an uncached area.
 * - Never wipes working seed/cached layers if a live refresh partially fails.
 */
export function useZoneData(city: CityConfig): UseZoneDataResult {
  const [state, setState] = useState<ZoneDataState>(createInitialState)
  const [refreshSeq, setRefreshSeq] = useState(0)
  const lastHandledRefreshSeqRef = useRef<number>(0)
  const latestStateRef = useRef<ZoneDataState>(state)
  const targetBounds = city.dataBounds ?? city.bounds
  const cityKey = `${city.id}:${boundsCachePart(targetBounds)}`
  const cityRef = useRef<CityConfig>(city)
  const boundsRef = useRef(targetBounds)

  useEffect(() => {
    latestStateRef.current = state
  }, [state])

  useEffect(() => {
    cityRef.current = city
    boundsRef.current = targetBounds
  }, [city, targetBounds])

  const refresh = useCallback(() => {
    setRefreshSeq((seq) => seq + 1)
  }, [])

  const clearError = useCallback(() => {
    setState((prev) => (prev.error ? { ...prev, error: null } : prev))
  }, [])

  useEffect(() => {
    const activeCity = cityRef.current
    const activeBounds = boundsRef.current
    const controller = new AbortController()
    const { signal } = controller
    const isExplicitRefresh = refreshSeq !== lastHandledRefreshSeqRef.current
    lastHandledRefreshSeqRef.current = refreshSeq

    const applySnapshotState = (
      main: MainDataSnapshot,
      buildings: BuildingDataSnapshot | null,
      origin: DataOrigin,
      fetchedAt: string | null,
      options: { isRefreshing?: boolean; error?: string | null; effectiveBounds?: MapBounds } = {},
    ) => {
      if (signal.aborted) return
      const stageStatus = origin === 'live' ? 'live' : 'cached'
      setState({
        pois: main.pois,
        crimeIncidents: main.crimeIncidents,
        registryRiskPoints: main.registryRiskPoints,
        noiseSegments: main.noiseSegments,
        noiseComplaints: main.noiseComplaints ?? [],
        landPenaltyAreas: main.landPenaltyAreas,
        trafficSegments: main.trafficSegments,
        buildingFootprints: buildings?.buildingFootprints ?? [],
        residentialSeedGrid: buildings?.residentialSeedGrid ?? null,
        dataMode: main.dataMode,
        crimeDataMode: main.crimeIncidents.length > 0 ? 'live' : 'empty',
        registryDataMode: main.registryRiskPoints.length > 0 ? 'live' : 'empty',
        buildingDataMode: buildings ? buildings.buildingDataMode : 'loading',
        buildingTotalCount: buildings?.buildingTotalCount ?? 0,
        buildingIsCapped: buildings?.buildingIsCapped ?? false,
        effectiveBounds: options.effectiveBounds ?? activeBounds,
        dataOrigin: origin,
        fetchedAt,
        isLoading: false,
        isRefreshing: options.isRefreshing ?? false,
        loadProgress: buildings ? 100 : 88,
        loadStages: stagesFromSnapshots(main, buildings, stageStatus),
        error: options.error ?? null,
      })
    }

    const clampBoundsForLiveOverpass = (b: typeof activeBounds) => {
      const latSpan = b.north - b.south
      const lngSpan = b.east - b.west
      if (latSpan <= MAX_CUSTOM_LIVE_LAT_SPAN && lngSpan <= MAX_CUSTOM_LIVE_LNG_SPAN) {
        return b
      }
      const center = centerForBounds(b)
      const halfLat = Math.min(latSpan, MAX_CUSTOM_LIVE_LAT_SPAN) * 0.5
      const halfLng = Math.min(lngSpan, MAX_CUSTOM_LIVE_LNG_SPAN) * 0.5
      return {
        south: center.lat - halfLat,
        north: center.lat + halfLat,
        west: center.lng - halfLng,
        east: center.lng + halfLng,
      }
    }

    const fetchBuildingsOnly = async (force: boolean, queryBounds = activeBounds) => {
      try {
        const result = await fetchBuildingFootprints(signal, queryBounds, force)
        if (signal.aborted) return

        const snapshot: BuildingDataSnapshot = {
          buildingFootprints: result.buildings,
          residentialSeedGrid: result.residentialSeedGrid,
          buildingDataMode:
            result.total > 0 ? (result.isCapped ? 'partial' : 'live') : 'empty',
          buildingTotalCount: result.total,
          buildingIsCapped: result.isCapped,
        }

        await writeZoneSnapshot('buildings', activeCity, snapshot, queryBounds)
        if (signal.aborted) return

        setState((prev) => ({
          ...prev,
          buildingFootprints: snapshot.buildingFootprints,
          residentialSeedGrid: snapshot.residentialSeedGrid ?? prev.residentialSeedGrid,
          buildingDataMode: snapshot.buildingDataMode,
          buildingTotalCount: snapshot.buildingTotalCount,
          buildingIsCapped: snapshot.buildingIsCapped,
          loadProgress: 100,
          loadStages: {
            ...prev.loadStages,
            buildings: {
              label: 'Buildings',
              status:
                snapshot.buildingDataMode === 'live'
                  ? 'live'
                  : snapshot.buildingDataMode === 'partial'
                    ? 'partial'
                    : 'empty',
              count: snapshot.buildingTotalCount,
            },
          },
        }))
      } catch (error) {
        if (signal.aborted || isAbortError(error)) return
        setState((prev) => ({
          ...prev,
          buildingDataMode: prev.residentialSeedGrid ? prev.buildingDataMode : 'empty',
          loadProgress: 100,
          loadStages: {
            ...prev.loadStages,
            buildings: { label: 'Buildings', status: 'error' },
          },
        }))
      }
    }

    const runLiveFetch = async (
      force: boolean,
      preserveExisting: boolean,
      fallbackMain: MainDataSnapshot | null,
      fallbackBuildings: BuildingDataSnapshot | null,
    ) => {
      const liveBounds = clampBoundsForLiveOverpass(activeBounds)
      const wasLiveClamped = boundsCachePart(liveBounds) !== boundsCachePart(activeBounds)
      const wantCrime = supportsBostonCrimeData(activeCity, liveBounds)
      const wantNoiseComplaints = supportsNoiseComplaintsData(liveBounds)
      const wantTraffic = supportsMassDotTrafficData(activeCity, liveBounds)
      const wantRegistry = supportsLocalRegistryRiskData(activeCity, liveBounds)

      const initialStages: Record<LoadStageId, LoadStage> = {
        osm: { label: 'OSM', status: 'loading' },
        crime: { label: 'Crime', status: wantCrime ? 'loading' : 'empty' },
        registry: { label: 'Registry', status: wantRegistry ? 'loading' : 'empty' },
        noise: { label: 'Noise', status: 'loading' },
        traffic: { label: 'Traffic', status: 'loading' },
        buildings: { label: 'Buildings', status: 'loading' },
      }

      if (!preserveExisting) {
        setState({
          pois: [],
          crimeIncidents: [],
          registryRiskPoints: [],
          noiseSegments: [],
          noiseComplaints: [],
          landPenaltyAreas: [],
          trafficSegments: [],
          buildingFootprints: [],
          residentialSeedGrid: null,
          dataMode: 'live',
          crimeDataMode: 'empty',
          registryDataMode: 'empty',
          buildingDataMode: 'loading',
          buildingTotalCount: 0,
          buildingIsCapped: false,
          effectiveBounds: liveBounds,
          dataOrigin: 'live',
          fetchedAt: null,
          isLoading: true,
          isRefreshing: false,
          loadProgress: 10,
          loadStages: initialStages,
          error: null,
        })
      } else {
        setState((prev) => ({
          ...prev,
          isRefreshing: true,
          error: null,
        }))
      }

      let settledSteps = 0
      const totalSteps = 5
      const markProgress = (stageId: LoadStageId, stage: LoadStage) => {
        if (signal.aborted) return
        settledSteps += 1
        const pct = Math.min(92, Math.round(12 + (settledSteps / totalSteps) * 76))
        setState((prev) => ({
          ...prev,
          loadProgress: Math.max(prev.loadProgress, pct),
          loadStages: {
            ...prev.loadStages,
            [stageId]: stage,
          },
        }))
      }

      const poisPromise = fetchPois(signal, liveBounds, force).then(
        (pois) => {
          markProgress('osm', {
            label: 'OSM',
            status: pois.length > 0 ? 'live' : 'empty',
            count: pois.length,
          })
          return pois
        },
        (err) => {
          markProgress('osm', { label: 'OSM', status: 'error' })
          throw err
        },
      )

      const masksPromise = fetchNoiseAndLandMasks(signal, liveBounds, force).then(
        (masks) => {
          markProgress('noise', {
            label: 'Noise',
            status:
              masks.noiseSegments.length > 0 || masks.landPenaltyAreas.length > 0
                ? 'live'
                : 'empty',
            count: masks.noiseSegments.length,
          })
          return masks
        },
        (err) => {
          markProgress('noise', { label: 'Noise', status: 'error' })
          throw err
        },
      )

      const crimePromise = wantCrime
        ? fetchCrimeIncidents(signal, liveBounds, force).then(
            (incidents) => {
              markProgress('crime', {
                label: 'Crime',
                status: incidents.length > 0 ? 'live' : 'empty',
                count: incidents.length,
              })
              return incidents
            },
            (err) => {
              markProgress('crime', { label: 'Crime', status: 'error' })
              throw err
            },
          )
        : Promise.resolve([]).then((empty) => {
            markProgress('crime', { label: 'Crime', status: 'empty', count: 0 })
            return empty
          })

      const registryPromise = wantRegistry
        ? fetchRegistryRiskPoints(signal, liveBounds, force).then(
            (points) => {
              markProgress('registry', {
                label: 'Registry',
                status: points.length > 0 ? 'live' : 'empty',
                count: points.length,
              })
              return points
            },
            (err) => {
              markProgress('registry', { label: 'Registry', status: 'error' })
              throw err
            },
          )
        : Promise.resolve([]).then((empty) => {
            markProgress('registry', { label: 'Registry', status: 'empty', count: 0 })
            return empty
          })

      const trafficPromise = wantTraffic
        ? fetchTrafficSegments(signal, liveBounds, force).then(
            (segments) => {
              markProgress('traffic', {
                label: 'Traffic',
                status: segments.length > 0 ? 'live' : 'empty',
                count: segments.length,
              })
              return segments
            },
            (err) => {
              markProgress('traffic', { label: 'Traffic', status: 'error' })
              throw err
            },
          )
        : masksPromise.then(
            (masks) => {
              markProgress('traffic', {
                label: 'Traffic',
                status: masks.osmTrafficSegments.length > 0 ? 'live' : 'empty',
                count: masks.osmTrafficSegments.length,
              })
              return masks.osmTrafficSegments
            },
            (err) => {
              markProgress('traffic', { label: 'Traffic', status: 'error' })
              throw err
            },
          )

      const noiseComplaintsPromise = wantNoiseComplaints
        ? fetchNoiseComplaints(signal, liveBounds, force).catch(() => [])
        : Promise.resolve([])

      const [poisRes, masksRes, crimeRes, registryRes, trafficRes, noiseComplaintsRes] =
        await Promise.allSettled([
          poisPromise,
          masksPromise,
          crimePromise,
          registryPromise,
          trafficPromise,
          noiseComplaintsPromise,
        ])

      if (signal.aborted) return

      const prev = latestStateRef.current
      const baseMain: MainDataSnapshot | null =
        fallbackMain ??
        (preserveExisting
          ? {
              pois: prev.pois,
              crimeIncidents: prev.crimeIncidents,
              registryRiskPoints: prev.registryRiskPoints,
              noiseSegments: prev.noiseSegments,
              noiseComplaints: prev.noiseComplaints ?? [],
              landPenaltyAreas: prev.landPenaltyAreas,
              trafficSegments: prev.trafficSegments,
              dataMode: prev.dataMode,
              crimeDataMode: prev.crimeDataMode,
              registryDataMode: prev.registryDataMode,
            }
          : null)

      const anyCriticalFailed =
        poisRes.status === 'rejected' || masksRes.status === 'rejected'
      const allLiveFailed =
        poisRes.status === 'rejected' &&
        masksRes.status === 'rejected' &&
        (wantCrime ? crimeRes.status === 'rejected' : true)

      const pois =
        poisRes.status === 'fulfilled'
          ? poisRes.value
          : baseMain?.pois ?? (canServeFromBostonSeed(activeBounds) ? FALLBACK_POIS : [])

      const noiseSegments =
        masksRes.status === 'fulfilled'
          ? masksRes.value.noiseSegments
          : baseMain?.noiseSegments ?? []

      const landPenaltyAreas =
        masksRes.status === 'fulfilled'
          ? masksRes.value.landPenaltyAreas
          : baseMain?.landPenaltyAreas ?? []

      const crimeIncidents =
        crimeRes.status === 'fulfilled'
          ? crimeRes.value
          : baseMain?.crimeIncidents ?? []

      const registryRiskPoints =
        registryRes.status === 'fulfilled'
          ? registryRes.value
          : baseMain?.registryRiskPoints ?? []

      const trafficSegments =
        trafficRes.status === 'fulfilled'
          ? trafficRes.value
          : masksRes.status === 'fulfilled' && masksRes.value.osmTrafficSegments.length > 0
            ? masksRes.value.osmTrafficSegments
            : baseMain?.trafficSegments ?? []

      const noiseComplaints =
        noiseComplaintsRes.status === 'fulfilled'
          ? noiseComplaintsRes.value
          : baseMain?.noiseComplaints ?? []

      const mainSnapshot: MainDataSnapshot = {
        pois,
        crimeIncidents,
        registryRiskPoints,
        noiseSegments,
        noiseComplaints,
        landPenaltyAreas,
        trafficSegments,
        dataMode: allLiveFailed && !baseMain ? 'sample' : 'live',
        crimeDataMode: crimeIncidents.length > 0 ? 'live' : 'empty',
        registryDataMode: registryRiskPoints.length > 0 ? 'live' : 'empty',
      }

      const nowIso = new Date().toISOString()

      if (!allLiveFailed) {
        await writeZoneSnapshot('main', activeCity, mainSnapshot, liveBounds)
      }

      if (signal.aborted) return

      const origin: DataOrigin =
        allLiveFailed && !baseMain
          ? 'fallback'
          : anyCriticalFailed && baseMain
            ? 'cache'
            : 'live'

      const errorMessage = allLiveFailed
        ? baseMain
          ? 'Live refresh unavailable — showing cached data.'
          : 'Live map data is temporarily unavailable.'
        : anyCriticalFailed
          ? 'Some live layers were unavailable — showing available data.'
          : wasLiveClamped
            ? 'Wide uncached area: loaded central live window (~26 km). Precomputed US chunks load wider regions.'
            : null

      applySnapshotState(mainSnapshot, fallbackBuildings, origin, nowIso, {
        isRefreshing: false,
        error: errorMessage,
        effectiveBounds: liveBounds,
      })

      // Fetch buildings asynchronously after main layers settle (keeps Overpass responsive)
      await fetchBuildingsOnly(force, liveBounds)
    }

    const execute = async () => {
      // 1. Explicit Refresh: keep current map visible and re-fetch live sources
      if (isExplicitRefresh) {
        const current = latestStateRef.current
        const currentBuildings: BuildingDataSnapshot | null =
          current.buildingFootprints.length > 0 || current.residentialSeedGrid
            ? {
                buildingFootprints: current.buildingFootprints,
                residentialSeedGrid: current.residentialSeedGrid,
                buildingDataMode:
                  current.buildingDataMode === 'loading' ? 'live' : current.buildingDataMode,
                buildingTotalCount: current.buildingTotalCount,
                buildingIsCapped: current.buildingIsCapped,
              }
            : null
        await runLiveFetch(true, true, null, currentBuildings)
        return
      }

      // 2. Check fresh IndexedDB / in-memory snapshot (exact OR superset bounds hit!)
      const [cachedMain, cachedBuildings] = await Promise.all([
        readZoneSnapshot<MainDataSnapshot>('main', activeCity, activeBounds, { allowStale: false }),
        readZoneSnapshot<BuildingDataSnapshot>('buildings', activeCity, activeBounds, {
          allowStale: false,
        }),
      ])

      if (signal.aborted) return

      if (cachedMain && !cachedMain.isStale) {
        const slicedMain = cachedMain.isExact
          ? cachedMain.value
          : sliceMainSnapshotToBounds(cachedMain.value, activeBounds)
        const slicedBuildings = cachedBuildings
          ? cachedBuildings.isExact
            ? cachedBuildings.value
            : sliceBuildingSnapshotToBounds(cachedBuildings.value, activeBounds)
          : null

        applySnapshotState(
          slicedMain,
          slicedBuildings,
          'cache',
          new Date(cachedMain.storedAt).toISOString(),
        )

        // ZERO network calls when both main + buildings/residentialSeedGrid are cached!
        if (slicedBuildings) {
          return
        }

        // Only fetch missing buildings layer quietly
        await fetchBuildingsOnly(false)
        return
      }

      // 3. Instant zero-Overpass load from local Boston v2 seed (when strictly inside Greater Boston)
      if (canServeFromBostonSeed(activeBounds)) {
        const seed = await loadBostonSeedV2(signal)
        if (signal.aborted) return

        if (seed) {
          const isExactBoston =
            boundsCachePart(activeBounds) === boundsCachePart(seed.bounds)
          const main = isExactBoston
            ? seed.main
            : sliceMainSnapshotToBounds(seed.main, activeBounds)
          const buildings = isExactBoston
            ? seed.buildings
            : sliceBuildingSnapshotToBounds(seed.buildings, activeBounds)

          applySnapshotState(main, buildings, 'seed', seed.generatedAt)
          return
        }
      }

      // 3b. Instant zero-Overpass multi-tile load from GitHub US chunks (`us-data` branch)
      // Covers wide selections across Greater Boston suburbs, NYC, CA, DC, and all built US states!
      const usChunks = await loadUsChunksForBounds(activeBounds, signal)
      if (signal.aborted) return
      if (usChunks) {
        applySnapshotState(usChunks.main, usChunks.buildings, 'seed', usChunks.generatedAt)
        return
      }

      // 4. Uncached city: check stale IDB snapshot so user sees data immediately while refreshing
      const [staleMain, staleBuildings] = await Promise.all([
        readZoneSnapshot<MainDataSnapshot>('main', activeCity, activeBounds, { allowStale: true }),
        readZoneSnapshot<BuildingDataSnapshot>('buildings', activeCity, activeBounds, {
          allowStale: true,
        }),
      ])

      if (signal.aborted) return

      if (staleMain) {
        const slicedMain = staleMain.isExact
          ? staleMain.value
          : sliceMainSnapshotToBounds(staleMain.value, activeBounds)
        const slicedBuildings = staleBuildings
          ? staleBuildings.isExact
            ? staleBuildings.value
            : sliceBuildingSnapshotToBounds(staleBuildings.value, activeBounds)
          : null

        applySnapshotState(
          slicedMain,
          slicedBuildings,
          'cache',
          new Date(staleMain.storedAt).toISOString(),
          { isRefreshing: true },
        )
        await runLiveFetch(false, true, slicedMain, slicedBuildings)
        return
      }

      // 5. Brand new uncached city outside seeded bounds -> run live fetch
      await runLiveFetch(false, false, null, null)
    }

    void execute()

    return () => {
      controller.abort()
    }
  }, [cityKey, refreshSeq])

  return {
    ...state,
    refresh,
    clearError,
  }
}
