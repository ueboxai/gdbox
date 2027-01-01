import { ipcMain } from 'electron'
import { currentSky, skyStore } from './current'

export function registerSkyIPC(): void {
  ipcMain.on('sky:dispatched', (_event, id: number, ok: boolean, detail: string) => {
    currentSky()?.dispatched(Number(id), { ok: ok === true, detail: String(detail) })
  })
  const reply = async <T>(work: () => Promise<T>): Promise<unknown> => {
    try {
      return { success: true, data: await work() }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  ipcMain.handle('sky:memory', () =>
    reply(async () => ({
      memories: await skyStore().listMemory(),
      routines: await skyStore().listRoutines()
    }))
  )
  ipcMain.handle('sky:memory-edit', (_event, id: string, text: string) =>
    reply(async () => {
      await skyStore().editMemory(String(id), String(text))
      await currentSky()?.refreshMemory()
    })
  )
  ipcMain.handle('sky:memory-clear', () =>
    reply(async () => {
      await skyStore().clearMemory()
      await currentSky()?.refreshMemory()
    })
  )
  ipcMain.handle('sky:routine-forget', (_event, name: string, project?: string) =>
    reply(async () => {
      const removed = await skyStore().forgetRoutine(String(name), project)
      if (removed) await currentSky()?.refreshMemory()
      return removed
    })
  )
}
