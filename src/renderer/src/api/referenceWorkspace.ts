import type { WorkspaceRequest, WorkspaceResult } from '@core/shared/referenceBoard'
import { unwrapResult } from '@renderer/common/utils'

export const referenceWorkspaceAPI = {
  onProgress(
    listener: (progress: import('@core/shared/referenceGeneration').GenerationProgress) => void
  ): () => void {
    return window.api.agentV3.onReferenceProgress(listener)
  },
  async run(request: WorkspaceRequest): Promise<WorkspaceResult> {
    const result = await window.api.agentV3.referenceWorkspace(request)
    return unwrapResult({ ...result, data: result.success ? result.data : {} })
  },
  paths(files: File[]): string[] {
    return files.map((file) => window.api.getPathForFile(file)).filter(Boolean)
  }
}
