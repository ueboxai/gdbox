import { unwrapResult } from '@renderer/common/utils'
import type {
  IndexAction,
  DiscoveryStatus,
  AssetFacts,
  SearchReference,
  DiscoveryResults as Results
} from '@core/shared/assetDiscovery'
import type { VisualPackAction, VisualPackStatus } from '@core/shared/visualPack'
const search = (): typeof window.api.database.assetSearch => window.api.database.assetSearch
export const discoveryAPI = {
  async status(vault: string, action: IndexAction = 'status'): Promise<DiscoveryStatus> {
    return unwrapResult<DiscoveryStatus>(
      await search().discoveryIndex(vault, action),
      'indexFailed'
    )
  },
  async facts(vault: string, key: string): Promise<AssetFacts> {
    return unwrapResult<AssetFacts>(
      await search().discoveryIndex(vault, 'status', key),
      'indexFailed'
    )
  },
  async visualInstalled(): Promise<boolean> {
    return unwrapResult<boolean>(await search().visualInstalled(), 'indexFailed')
  },
  async visualPack(vault: string, action: VisualPackAction = 'status'): Promise<VisualPackStatus> {
    return unwrapResult<VisualPackStatus>(await search().visualPack(vault, action), 'indexFailed')
  },
  onVisualPackChanged(handler: (status: VisualPackStatus) => void): () => void {
    return search().onVisualPackChanged(handler)
  },
  async find(criteria: object, reference?: SearchReference): Promise<Results> {
    const result = await search().discover(criteria, reference ? { ...reference } : undefined)
    if (result.cancelled) throw Object.assign(new Error('cancelled'), { cancelled: true })
    return unwrapResult<Results>(result, 'searchFailed')
  }
}

export function discoveryError(error: unknown): string {
  const key = error instanceof Error ? error.message : String(error)
  return (
    'assetDiscovery.' +
    ([
      'enableVisual',
      'modelFailed',
      'modelLoading',
      'invalidImage',
      'modelMissing',
      'missingPreview',
      'indexing',
      'vectorUnavailable',
      'textUnavailable',
      'readFailed',
      'queryTooLong'
    ].includes(key)
      ? key
      : 'searchFailed')
  )
}
