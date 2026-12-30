import { ScoringEngine } from '../domain/scoring'
import type {
  MixedSuitabilityField,
  WorkerComputeRequest,
  WorkerComputeResponse,
} from '../domain/types'

const engine = new ScoringEngine()

/**
 * Clones typed arrays for zero-copy Transferable handoff to the main thread
 * while keeping the worker's internal SpatialFactorField buffers intact for
 * instant subsequent MIX_FIELD and ANALYZE_POINT calls.
 */
const prepareTransferableField = (
  field: MixedSuitabilityField,
): { field: MixedSuitabilityField; transferables: Transferable[] } => {
  const scores = new Float32Array(field.scores)
  const smoothedScores = new Float32Array(field.smoothedScores)
  const riskScores = new Float32Array(field.riskScores)
  const opportunityScores = new Float32Array(field.opportunityScores)
  const waterMaskByCell = new Uint8Array(field.waterMaskByCell)
  const roadMaskByCell = new Uint8Array(field.roadMaskByCell)
  const noGoMaskByCell = new Uint8Array(field.noGoMaskByCell)
  const overlayInclusionMaskByCell = new Uint8Array(field.overlayInclusionMaskByCell)
  const overlayExclusionMaskByCell = new Uint8Array(field.overlayExclusionMaskByCell)
  const cityBoundaryMaskByCell = new Uint8Array(field.cityBoundaryMaskByCell)
  const residentialCandidateMaskByCell = new Uint8Array(field.residentialCandidateMaskByCell)
  const coverageMask = new Float32Array(field.coverageMask)

  const transferables: Transferable[] = [
    scores.buffer,
    smoothedScores.buffer,
    riskScores.buffer,
    opportunityScores.buffer,
    waterMaskByCell.buffer,
    roadMaskByCell.buffer,
    noGoMaskByCell.buffer,
    overlayInclusionMaskByCell.buffer,
    overlayExclusionMaskByCell.buffer,
    cityBoundaryMaskByCell.buffer,
    residentialCandidateMaskByCell.buffer,
    coverageMask.buffer,
  ]

  return {
    field: {
      ...field,
      scores,
      smoothedScores,
      riskScores,
      opportunityScores,
      waterMaskByCell,
      roadMaskByCell,
      noGoMaskByCell,
      overlayInclusionMaskByCell,
      overlayExclusionMaskByCell,
      cityBoundaryMaskByCell,
      residentialCandidateMaskByCell,
      coverageMask,
    },
    transferables,
  }
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerComputeRequest>) => void) | null
  postMessage: (message: WorkerComputeResponse, transfer?: Transferable[]) => void
}

workerScope.onmessage = (event: MessageEvent<WorkerComputeRequest>) => {
  const request = event.data

  try {
    if (request.type === 'BUILD_FIELD') {
      const result = engine.buildField(request.payload)
      const { field, transferables } = prepareTransferableField(result.field)
      workerScope.postMessage(
        {
          type: 'FIELD_READY',
          jobId: request.jobId,
          field,
          checkpointScores: result.checkpointScores,
          computeMs: result.computeMs,
          isMixOnly: false,
        },
        transferables,
      )
      return
    }

    if (request.type === 'MIX_FIELD') {
      const result = engine.mixField(
        request.payload.criteria,
        request.payload.checkpoints,
        request.payload.scaleMode,
      )
      const { field, transferables } = prepareTransferableField(result.field)
      workerScope.postMessage(
        {
          type: 'FIELD_READY',
          jobId: request.jobId,
          field,
          checkpointScores: result.checkpointScores,
          computeMs: result.computeMs,
          isMixOnly: true,
        },
        transferables,
      )
      return
    }

    if (request.type === 'ANALYZE_POINT') {
      const analysis = engine.analyzePoint(
        request.payload.point,
        request.payload.criteria,
        request.payload.dataCoverage,
        request.payload.scaleMode,
      )
      workerScope.postMessage({
        type: 'POINT_ANALYZED',
        jobId: request.jobId,
        analysis,
      })
    }
  } catch (error) {
    workerScope.postMessage({
      type: 'ERROR',
      jobId: request.jobId,
      message: error instanceof Error ? error.message : 'Worker scoring error',
    })
  }
}
