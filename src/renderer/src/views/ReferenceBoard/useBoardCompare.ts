import { computed, onScopeDispose, ref, type ComputedRef, type Ref } from 'vue'
import type { ReferencePlayer } from '@core/shared/referencePlayback'

/** 两段视频最多差多少秒就拉回来 */
const DRIFT = 0.12

export interface CompareSide {
  id: string
  start: number
  /** 没设终点就是视频末尾 */
  end?: number
}

/** 两段视频从各自的起点一起放，较短的一段放完就一起停 */
export function useBoardCompare(
  sides: ComputedRef<CompareSide[]>,
  players: ReadonlyMap<string, ReferencePlayer>,
  durations: Readonly<Record<string, number>>
): {
  elapsed: Ref<number>
  playing: Ref<boolean>
  failed: Ref<boolean>
  span: ComputedRef<number>
  seek: (seconds: number) => void
  toggle: () => Promise<void>
  tick: (id: string) => void
  reset: () => void
} {
  const elapsed = ref(0)
  const playing = ref(false)
  const failed = ref(false)
  const span = computed(() => {
    const lengths = sides.value.map(({ id, start, end }) => {
      const duration = durations[id] ?? 0
      return Math.min(end ?? duration, duration) - start
    })
    return lengths.length ? Math.max(0, Math.min(...lengths)) : 0
  })
  let frame: number | undefined
  function pause(): void {
    playing.value = false
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    for (const { id } of sides.value) players.get(id)?.pause()
  }
  function seek(seconds: number): void {
    elapsed.value = Math.min(span.value, Math.max(0, seconds))
    for (const { id, start } of sides.value) {
      const player = players.get(id)
      if (player?.readyState) player.currentTime = start + elapsed.value
    }
  }
  function progress(): void {
    const [lead, other] = sides.value
    const player = lead && players.get(lead.id)
    if (!playing.value || !player) return
    elapsed.value = Math.max(0, player.currentTime - lead.start)
    if (elapsed.value >= span.value) {
      pause()
      seek(span.value)
      return
    }
    const follower = other && players.get(other.id)
    if (
      follower &&
      !follower.seeking &&
      follower.readyState >= 2 &&
      Math.abs(follower.currentTime - other.start - elapsed.value) > DRIFT
    )
      follower.currentTime = other.start + elapsed.value
  }
  function follow(): void {
    progress()
    frame = playing.value ? requestAnimationFrame(follow) : undefined
  }
  async function toggle(): Promise<void> {
    if (playing.value) {
      pause()
      return
    }
    const started = sides.value
    if (span.value <= 0 || !started.every(({ id }) => players.has(id))) return
    failed.value = false
    seek(elapsed.value >= span.value - 0.01 ? 0 : elapsed.value)
    playing.value = true
    try {
      await Promise.all(started.map(({ id }) => players.get(id)!.play()))
      if (playing.value && frame === undefined) follow()
    } catch {
      if (!playing.value) return
      pause()
      failed.value = true
    }
  }
  /** 播放器自己报进度时也对一次，后台窗口里动画帧会停 */
  function tick(id: string): void {
    if (sides.value[0]?.id === id) progress()
  }
  function reset(): void {
    pause()
    elapsed.value = 0
    failed.value = false
  }
  onScopeDispose(pause)
  return { elapsed, playing, failed, span, seek, toggle, tick, reset }
}
