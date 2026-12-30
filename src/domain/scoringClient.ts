import { ScoringEngine } from './scoring'
import type {
  BuildFieldPayload,
  CityCheckpoint,
  Criterion,
  LatLng,
  PointAnalysis,
  ScoreScaleMode,
  ScoringClientResult,
  WorkerComputeRequest,
  WorkerComputeResponse,
} from './types'

type PendingResolver<T> = {
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

type QueuedFieldJob =
  | {
      kind: 'BUILD_FIELD'
      payload: BuildFieldPayload
      resolvers: Array<PendingResolver<ScoringClientResult>>
    }
  | {
      kind: 'MIX_FIELD'
      criteria: Criterion[]
      checkpoints: CityCheckpoint[]
      scaleMode?: ScoreScaleMode
      resolvers: Array<PendingResolver<ScoringClientResult>>
    }

type QueuedPointJob = {
  point: LatLng
  criteria: Criterion[]
  dataCoverage: number
  scaleMode?: ScoreScaleMode
  resolvers: Array<PendingResolver<PointAnalysis>>
}

/**
 * Off-thread Web Worker client with automatic job coalescing, jobId tracking,
 * and seamless main-thread fallback if Worker instantiation fails or is unavailable.
 */
export class ScoringClient {
  private worker: Worker | null = null
  private fallbackEngine: ScoringEngine | null = null
  private disposed = false
  private nextJobId = 1
  private hasBuiltField = false

  private activeFieldJobId: number | null = null
  private activeFieldResolvers: Array<PendingResolver<ScoringClientResult>> = []
  private queuedFieldJob: QueuedFieldJob | null = null

  private activePointJobId: number | null = null
  private activePointResolvers: Array<PendingResolver<PointAnalysis>> = []
  private queuedPointJob: QueuedPointJob | null = null

  constructor() {
    this.initWorker()
  }

  private initWorker(): void {
    if (typeof Worker === 'undefined') {
      this.fallbackEngine = new ScoringEngine()
      return
    }

    try {
      const worker = new Worker(new URL('../workers/scoring.worker.ts', import.meta.url), {
        type: 'module',
      })

      worker.onmessage = (event: MessageEvent<WorkerComputeResponse>) => {
        this.handleWorkerMessage(event.data)
      }

      worker.onerror = () => {
        // Gracefully degrade to main-thread engine if worker script fails to load
        this.switchToFallback()
      }

      this.worker = worker
    } catch {
      this.fallbackEngine = new ScoringEngine()
    }
  }

  private switchToFallback(): void {
    if (this.worker) {
      try {
        this.worker.terminate()
      } catch {
        // Ignore termination errors
      }
      this.worker = null
    }

    if (!this.fallbackEngine) {
      this.fallbackEngine = new ScoringEngine()
    }

    // Drain any active/queued jobs on fallback engine
    const pendingField = this.queuedFieldJob
    this.queuedFieldJob = null
    this.activeFieldJobId = null
    if (pendingField) {
      this.runFallbackFieldJob(pendingField)
    }
  }

  private handleWorkerMessage(message: WorkerComputeResponse): void {
    if (this.disposed) return

    if (message.type === 'FIELD_READY') {
      if (message.jobId === this.activeFieldJobId) {
        this.hasBuiltField = true
        const resolvers = this.activeFieldResolvers
        this.activeFieldJobId = null
        this.activeFieldResolvers = []

        const result: ScoringClientResult = {
          field: message.field,
          checkpointScores: message.checkpointScores,
          computeMs: message.computeMs,
        }
        for (let i = 0; i < resolvers.length; i += 1) {
          resolvers[i].resolve(result)
        }
        this.flushQueuedFieldJob()
        this.flushQueuedPointJob()
      }
      return
    }

    if (message.type === 'POINT_ANALYZED') {
      if (message.jobId === this.activePointJobId) {
        const resolvers = this.activePointResolvers
        this.activePointJobId = null
        this.activePointResolvers = []

        for (let i = 0; i < resolvers.length; i += 1) {
          resolvers[i].resolve(message.analysis)
        }
        this.flushQueuedPointJob()
      }
      return
    }

    if (message.type === 'ERROR') {
      const error = new Error(message.message)
      if (message.jobId === this.activeFieldJobId) {
        const resolvers = this.activeFieldResolvers
        this.activeFieldJobId = null
        this.activeFieldResolvers = []
        for (let i = 0; i < resolvers.length; i += 1) {
          resolvers[i].reject(error)
        }
        this.flushQueuedFieldJob()
      } else if (message.jobId === this.activePointJobId) {
        const resolvers = this.activePointResolvers
        this.activePointJobId = null
        this.activePointResolvers = []
        for (let i = 0; i < resolvers.length; i += 1) {
          resolvers[i].reject(error)
        }
        this.flushQueuedPointJob()
      }
    }
  }

  private flushQueuedFieldJob(): void {
    if (this.disposed || this.activeFieldJobId !== null || !this.queuedFieldJob) {
      return
    }

    const job = this.queuedFieldJob
    this.queuedFieldJob = null

    if (!this.worker) {
      this.runFallbackFieldJob(job)
      return
    }

    const jobId = this.nextJobId++
    this.activeFieldJobId = jobId
    this.activeFieldResolvers = job.resolvers

    const request: WorkerComputeRequest =
      job.kind === 'BUILD_FIELD'
        ? { type: 'BUILD_FIELD', jobId, payload: job.payload }
        : {
            type: 'MIX_FIELD',
            jobId,
            payload: {
              criteria: job.criteria,
              checkpoints: job.checkpoints,
              scaleMode: job.scaleMode,
            },
          }

    this.worker.postMessage(request)
  }

  private flushQueuedPointJob(): void {
    if (
      this.disposed ||
      this.activePointJobId !== null ||
      !this.queuedPointJob ||
      !this.hasBuiltField
    ) {
      return
    }

    const job = this.queuedPointJob
    this.queuedPointJob = null

    if (!this.worker) {
      this.runFallbackPointJob(job)
      return
    }

    const jobId = this.nextJobId++
    this.activePointJobId = jobId
    this.activePointResolvers = job.resolvers

    this.worker.postMessage({
      type: 'ANALYZE_POINT',
      jobId,
      payload: {
        point: job.point,
        criteria: job.criteria,
        dataCoverage: job.dataCoverage,
        scaleMode: job.scaleMode,
      },
    } satisfies WorkerComputeRequest)
  }

  private runFallbackFieldJob(job: QueuedFieldJob): void {
    const engine = this.fallbackEngine ?? (this.fallbackEngine = new ScoringEngine())
    queueMicrotask(() => {
      if (this.disposed) return
      try {
        const result =
          job.kind === 'BUILD_FIELD'
            ? engine.buildField(job.payload)
            : engine.mixField(job.criteria, job.checkpoints, job.scaleMode)
        this.hasBuiltField = true
        for (let i = 0; i < job.resolvers.length; i += 1) {
          job.resolvers[i].resolve(result)
        }
        this.flushQueuedPointJob()
      } catch (error) {
        for (let i = 0; i < job.resolvers.length; i += 1) {
          job.resolvers[i].reject(error)
        }
      }
    })
  }

  private runFallbackPointJob(job: QueuedPointJob): void {
    const engine = this.fallbackEngine ?? (this.fallbackEngine = new ScoringEngine())
    queueMicrotask(() => {
      if (this.disposed) return
      try {
        const analysis = engine.analyzePoint(
          job.point,
          job.criteria,
          job.dataCoverage,
          job.scaleMode,
        )
        for (let i = 0; i < job.resolvers.length; i += 1) {
          job.resolvers[i].resolve(analysis)
        }
      } catch (error) {
        for (let i = 0; i < job.resolvers.length; i += 1) {
          job.resolvers[i].reject(error)
        }
      }
    })
  }

  buildField(payload: BuildFieldPayload): Promise<ScoringClientResult> {
    if (this.disposed) {
      return Promise.reject(new Error('ScoringClient disposed'))
    }

    return new Promise<ScoringClientResult>((resolve, reject) => {
      const resolver: PendingResolver<ScoringClientResult> = { resolve, reject }

      // Coalesce with any already-queued field job so rapid changes don't pile up
      const previousResolvers = this.queuedFieldJob ? this.queuedFieldJob.resolvers : []
      this.queuedFieldJob = {
        kind: 'BUILD_FIELD',
        payload,
        resolvers: [...previousResolvers, resolver],
      }

      if (this.activeFieldJobId === null) {
        this.flushQueuedFieldJob()
      }
    })
  }

  mixField(
    criteria: Criterion[],
    checkpoints: CityCheckpoint[],
    scaleMode?: ScoreScaleMode,
  ): Promise<ScoringClientResult> {
    if (this.disposed) {
      return Promise.reject(new Error('ScoringClient disposed'))
    }

    return new Promise<ScoringClientResult>((resolve, reject) => {
      const resolver: PendingResolver<ScoringClientResult> = { resolve, reject }

      if (this.queuedFieldJob?.kind === 'BUILD_FIELD') {
        // Keep the pending BUILD_FIELD (with updated criteria/scaleMode) instead of downgrading it to MIX_FIELD
        this.queuedFieldJob = {
          kind: 'BUILD_FIELD',
          payload: {
            ...this.queuedFieldJob.payload,
            criteria,
            ...(scaleMode ? { scaleMode } : {}),
          },
          resolvers: [...this.queuedFieldJob.resolvers, resolver],
        }
      } else {
        const previousResolvers = this.queuedFieldJob ? this.queuedFieldJob.resolvers : []
        this.queuedFieldJob = {
          kind: 'MIX_FIELD',
          criteria,
          checkpoints,
          scaleMode,
          resolvers: [...previousResolvers, resolver],
        }
      }

      if (this.activeFieldJobId === null) {
        this.flushQueuedFieldJob()
      }
    })
  }

  analyzePoint(
    point: LatLng,
    criteria: Criterion[],
    dataCoverage: number,
    scaleMode?: ScoreScaleMode,
  ): Promise<PointAnalysis> {
    if (this.disposed) {
      return Promise.reject(new Error('ScoringClient disposed'))
    }

    return new Promise<PointAnalysis>((resolve, reject) => {
      const resolver: PendingResolver<PointAnalysis> = { resolve, reject }
      const previousResolvers = this.queuedPointJob ? this.queuedPointJob.resolvers : []
      this.queuedPointJob = {
        point,
        criteria,
        dataCoverage,
        scaleMode,
        resolvers: [...previousResolvers, resolver],
      }

      if (this.activePointJobId === null && this.hasBuiltField) {
        this.flushQueuedPointJob()
      }
    })
  }

  dispose(): void {
    this.disposed = true
    this.activeFieldJobId = null
    this.activePointJobId = null
    this.activeFieldResolvers = []
    this.activePointResolvers = []
    this.queuedFieldJob = null
    this.queuedPointJob = null

    if (this.worker) {
      try {
        this.worker.terminate()
      } catch {
        // Ignore termination errors
      }
      this.worker = null
    }

    this.fallbackEngine = null
  }
}

export function createScoringClient(): ScoringClient {
  return new ScoringClient()
}
