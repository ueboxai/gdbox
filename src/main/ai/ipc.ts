import { ipcMain, shell } from 'electron'
import { registerCreatorPlanIPC } from './creatorPlan/ipc'
import {
  applyProviderLink,
  dismissProviderLink,
  hasProviderLink,
  previewProviderLink
} from './providerLink'
import { startCreatorPlanRefresh } from './creatorPlan/refresh'
import { refreshCodexModels, startCodexModelRefresh } from './codexModels'
import { isPlanProvider } from '../../shared/creatorPlan'
import { registerSpeechIPC } from '../ipc/speech'
import { findCatalogEntry, PROVIDER_CATALOG } from './catalog'
import {
  deleteLiteralKey,
  hasApiKey,
  isEncryptionAvailable,
  parseApiKeyInput,
  saveLiteralKey,
  saveOAuthTokens,
  EncryptionUnavailableError,
  withTrialKeys
} from './credentials'
import { OAuthCancelledError, runOAuthLogin, yieldsPermanentKey } from './oauth'
import { listRemoteModels, testProvider } from './probe'
import { ensureModelCheckup, listModelCheckups } from './modelCheckup'
import { localServiceStatus } from './localService'
import { connectRelay } from './relaySetup'
import { countRunsUsingProvider } from './providerUsage'
import { invalidateSettingsCache, readSettings, settingsPath, updateSettings } from './store'
import {
  deleteDisabledProvider,
  disableProvider,
  enableProvider,
  readDisabledProviders,
  updateDisabledProvider
} from './disabledProviders'
import { isLocalModelConfigured } from './resolveModel'
import type { AiProviderSettings, ApiKeyRef, ProviderConfig } from './types'
import {
  applyRolePatch,
  disallowedRoles,
  sanitizeRolePatch,
  unsavedRoles,
  type ProbeFailure,
  type ProviderDraft,
  type ProviderView,
  type SettingsView
} from '../../shared/aiProvider'

/**
 * Provider 配置 IPC。
 *
 * 关键约束：**明文密钥只单向流动**。渲染层可以写一个新密钥进来，但读不回去 ——
 * 返回给界面的 provider 一律把 apiKey 换成 `hasKey: boolean`。
 *
 * 线格式定义在 `src/shared/aiProvider.ts`，渲染层与这里共用同一份，
 * 免得两边各写一份 interface 之后悄悄漂移。
 */

async function toView(settings: AiProviderSettings): Promise<SettingsView> {
  const [providers, disabledProviders] = await Promise.all([
    Promise.all(settings.providers.map(providerView)),
    readDisabledProviders().then((list) => Promise.all(list.map(providerView)))
  ])

  return {
    providers,
    disabledProviders,
    roles: settings.roles,
    path: settingsPath(),
    encryptionAvailable: isEncryptionAvailable(),
    configured: await isLocalModelConfigured()
  }
}

async function providerView(provider: ProviderConfig): Promise<ProviderView> {
  const { apiKey, ...rest } = provider
  if (apiKey.kind === 'none') return { ...rest, apiKey: { kind: 'none' } }
  const present = await hasApiKey(apiKey)
  // env / shell 带着值回显：它们是「怎么取密钥」而不是密钥，界面要把它
  // 填回那个单一输入框。literal 只回 hasKey。
  if (apiKey.kind === 'env') {
    return { ...rest, apiKey: { kind: 'env', name: apiKey.name, hasKey: present } }
  }
  if (apiKey.kind === 'shell') {
    return { ...rest, apiKey: { kind: 'shell', command: apiKey.command, hasKey: present } }
  }
  if (apiKey.kind === 'oauth') {
    return {
      ...rest,
      apiKey: { kind: 'oauth', provider: apiKey.provider, hasKey: present }
    }
  }
  return { ...rest, apiKey: { kind: 'literal', hasKey: present } }
}

/** 启用中的在 models.json，停用的在旁边那个文件；编辑、测试时两边都要找 */
async function findProvider(providerId: string): Promise<ProviderConfig | undefined> {
  return (
    (await readSettings()).providers.find((item) => item.id === providerId) ??
    (await readDisabledProviders()).find((item) => item.id === providerId)
  )
}

/**
 * 把草稿落成可存盘的 ProviderConfig，必要时写入密钥库。
 *
 * 密钥输入框留空时的含义**取决于原来是哪一档**，见 ProviderDraft.apiKeyInput 的注释。
 *
 * 换掉的旧密文不在这里删，只回它的 id（`staleKeyId`）：保存要等配置真的落了盘再删 ——
 * 先删的话写盘一失败，来源还指着一份已经没了的密文。
 *
 * 测试连接、拉模型列表也走这里，但它们只是试一试（见 withTrialProvider），`saveKey` 换成
 * 不落盘的：直接存的话，新密钥没测通，原来能用的那把也已经被盖掉了。
 */
async function materialize(
  draft: ProviderDraft,
  previous: ProviderConfig | undefined,
  saveKey: (id: string, apiKey: string) => ApiKeyRef | Promise<ApiKeyRef> = saveLiteralKey
): Promise<{ provider: ProviderConfig; staleKeyId: string | null }> {
  const { apiKeyInput, ...rest } = draft
  const parsed = parseApiKeyInput(apiKeyInput || '')

  let apiKey: ProviderConfig['apiKey']
  if (!parsed) {
    // 留空：原来是 literal 就沿用（明文读不回界面，用户不是"看着它删掉的"），
    // 同一个账号已经在别的来源登录过就共用那份登录，其余情况按真的不要密钥处理。
    apiKey =
      previous?.apiKey.kind === 'literal' || previous?.apiKey.kind === 'oauth'
        ? previous.apiKey
        : ((await sharedOAuthKey(draft)) ?? { kind: 'none' })
  } else if (parsed.kind === 'env') {
    apiKey = { kind: 'env', name: parsed.name }
  } else if (parsed.kind === 'shell') {
    apiKey = { kind: 'shell', command: parsed.command }
  } else {
    // 密钥 id 跟着 provider id 走，改 provider 名不换 id，避免留下孤儿密文。
    const id = previous?.apiKey.kind === 'literal' ? previous.apiKey.id : `provider:${draft.id}`
    apiKey = await saveKey(id, parsed.value)
  }

  // 从 literal / oauth 换成别的来源时，原来那份密文成了孤儿，由保存方在落盘后删掉。
  // 新旧同一个 id（明文和登录令牌都按 provider:<id> 存）时新的已经覆盖了它，不能删
  const previousId =
    previous?.apiKey.kind === 'literal' || previous?.apiKey.kind === 'oauth'
      ? previous.apiKey.id
      : null
  const currentId = apiKey.kind === 'literal' || apiKey.kind === 'oauth' ? apiKey.id : null
  const staleKeyId =
    previousId && apiKey.kind !== previous?.apiKey.kind && previousId !== currentId
      ? previousId
      : null

  // 从目录添加的，用途跟着目录走：界面上那一栏已经锁了，这里再拦一道过期界面和手改的请求
  const kind = findCatalogEntry(draft.catalogId ?? '')?.kind ?? rest.kind
  return { provider: { ...rest, kind, apiKey }, staleKeyId }
}

/** 拿草稿试一次（测试连接、拉模型列表），草稿里的密钥用完就忘 */
async function withTrialProvider<T>(
  draft: ProviderDraft,
  run: (provider: ProviderConfig) => Promise<T>
): Promise<T> {
  const previous = await findProvider(draft.id)
  return withTrialKeys(async (hold) => {
    const { provider } = await materialize(draft, previous, (_id, apiKey) => hold(apiKey))
    return run(provider)
  })
}

/**
 * 同一个账号在别的来源已经登录过时，那份登录。
 *
 * 「Codex 生图」和「Codex」对话是同一个 ChatGPT 账号：已经登录过的用户添加生图来源时
 * 不该再授权一遍。共用的是同一条令牌记录，续期写回的也是它，两边一直是同一份；
 * 删来源不删登录令牌（见 delete-provider），所以删掉其中一个不会让另一个掉线。
 */
async function sharedOAuthKey(draft: ProviderDraft): Promise<ProviderConfig['apiKey'] | null> {
  const entry = findCatalogEntry(draft.catalogId ?? '')
  if (!entry?.supportsOAuth) return null
  const account = entry.oauthProvider ?? entry.id
  for (const provider of (await readSettings()).providers) {
    const key = provider.apiKey
    if (provider.id === draft.id || key.kind !== 'oauth' || key.provider !== account) continue
    if (await hasApiKey(key)) return key
  }
  return null
}

/** 落盘之后删掉换下来的旧密文；别的来源还在用同一份（Box Plan 的几个来源共用一把 Key）就留着 */
async function dropStaleKey(keyId: string | null, providerId: string): Promise<void> {
  if (keyId && !(await keyUsedElsewhere(keyId, providerId))) await deleteLiteralKey(keyId)
}

/** 除了 `exceptProviderId`，还有没有别的来源引用这份密文 */
async function keyUsedElsewhere(keyId: string, exceptProviderId: string): Promise<boolean> {
  const providers = [...(await readSettings()).providers, ...(await readDisabledProviders())]
  return providers.some(
    (provider) =>
      provider.id !== exceptProviderId &&
      (provider.apiKey.kind === 'literal' || provider.apiKey.kind === 'oauth') &&
      provider.apiKey.id === keyId
  )
}

/**
 * Box Plan 的来源只读：它的地址、模型、Key 都由套餐卡片管，
 * 在这里改了或删了，卡片和配置就对不上了。界面上已经不给编辑入口，
 * 主进程再拦一道，防止绕过界面直接调 IPC。
 */
const PLAN_READ_ONLY = {
  ok: false,
  error: '这个来源由 Box Plan 管理，请在「Box Plan」卡片上操作。'
} as const

/** 换上（或加上）一个来源 */
function withProvider(providers: ProviderConfig[], provider: ProviderConfig): ProviderConfig[] {
  return providers.some((item) => item.id === provider.id)
    ? providers.map((item) => (item.id === provider.id ? provider : item))
    : [...providers, provider]
}

function fail(error: unknown): { ok: false; error: string } {
  if (error instanceof EncryptionUnavailableError) return { ok: false, error: error.message }
  return { ok: false, error: error instanceof Error ? error.message : String(error) }
}

/**
 * 探测那两条路专用的失败信封。
 *
 * `test` / `list-models` 回的是 `ProbeFailure`（码 + 可选原文），而不是字符串 ——
 * 上面那个通用 `fail()` 回的是字符串，形状对不上。
 *
 * 这条路真会走到：`readSettings()` / `materialize()` 会抛（典型是系统没有安全存储，
 * `EncryptionUnavailableError`）。形状对不上时渲染层拿到的是 `[object Object]`
 * 或者一片空白 —— 恰恰是这次改动要消灭的那类症状。
 *
 * 归到 `unknown` 并把原文放进 `raw`：渲染层对这个码的处理就是「显示原文」，
 * 和改动之前完全一致。
 */
function failProbe(error: unknown): { ok: false; error: ProbeFailure } {
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, error: { code: 'unknown', raw: message } }
}

/** 正在进行的那次账号登录；取消、窗口销毁、新登录都靠它把后台轮询停掉 */
let pendingOAuth: AbortController | null = null

export function registerAiProviderIPC(): void {
  registerSpeechIPC()
  registerCreatorPlanIPC()
  // 没连接时每一轮都只读本机配置，不发请求
  startCreatorPlanRefresh()
  // 同上：没有 Codex 来源时不发请求
  startCodexModelRefresh()
  ipcMain.handle('ai-provider:catalog', () => PROVIDER_CATALOG)
  ipcMain.handle('ai-provider:has-link', () => hasProviderLink())
  ipcMain.handle('ai-provider:link-preview', () => previewProviderLink())
  ipcMain.handle('ai-provider:link-dismiss', () => dismissProviderLink())
  ipcMain.handle('ai-provider:link-apply', async () => {
    try {
      return { ok: true, data: await applyProviderLink() }
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('ai-provider:get-settings', async () => {
    invalidateSettingsCache()
    return toView(await readSettings())
  })

  ipcMain.handle('ai-provider:save-provider', async (_event, draft: ProviderDraft) => {
    if (isPlanProvider(String(draft?.id ?? ''))) return PLAN_READ_ONLY
    try {
      const previous = await findProvider(draft.id)
      const { provider, staleKeyId } = await materialize(draft, previous)
      // 停用中的改完还是停用着
      const disabled = await updateDisabledProvider(provider)
      // 落盘这一步排进队里、在最新的配置上改：materialize 要等密钥库，这期间后台对账可能写过
      const saved = disabled
        ? await readSettings()
        : await updateSettings((settings) => ({
            ...settings,
            providers: withProvider(settings.providers, provider)
          }))
      await dropStaleKey(staleKeyId, provider.id)
      return { ok: true, data: await toView(saved) }
    } catch (error) {
      return fail(error)
    }
  })

  /** 删之前问：有几个正在跑的对话用着它。确认框据此提醒「它们会在下一次调模型时出错」 */
  ipcMain.handle('ai-provider:usage', (_event, providerId: string) =>
    countRunsUsingProvider(String(providerId ?? ''))
  )

  ipcMain.handle('ai-provider:delete-provider', async (_event, providerId: string) => {
    if (isPlanProvider(String(providerId ?? ''))) return PLAN_READ_ONLY
    try {
      // 两边都删：停用文件里残留着同 id 的旧份时，只删启用的那份，旧的会以「停用」冒出来
      const disabled = await deleteDisabledProvider(providerId)
      const target =
        (await readSettings()).providers.find((item) => item.id === providerId) ?? disabled
      // 指向它的角色绑定由 normalizeSettings 自动丢弃，这里不用手动清。
      const saved = await updateSettings((current) => ({
        ...current,
        providers: current.providers.filter((item) => item.id !== providerId)
      }))
      // 配置落了盘再删密文：先删的话写盘一失败，来源还在、Key 却没了
      if (target?.apiKey.kind === 'literal') await dropStaleKey(target.apiKey.id, providerId)
      return { ok: true, data: await toView(saved) }
    } catch (error) {
      return fail(error)
    }
  })

  /** 停用 / 启用一个来源，见 disabledProviders.ts */
  ipcMain.handle(
    'ai-provider:set-enabled',
    async (_event, providerId: string, enabled: boolean) => {
      const id = String(providerId ?? '')
      if (isPlanProvider(id)) return PLAN_READ_ONLY
      try {
        await (enabled ? enableProvider(id) : disableProvider(id))
        return { ok: true, data: await toView(await readSettings()) }
      } catch (error) {
        return fail(error)
      }
    }
  )

  /**
   * 只收改了的那几个角色（null = 清空），在队里、在最新的配置上合并。
   * 收整张表的话，渲染层手里那份旧表会把后台刚写的（套餐清单对账）或上一次还没回来的改动盖掉
   */
  ipcMain.handle('ai-provider:set-roles', async (_event, raw: unknown) => {
    try {
      const patch = sanitizeRolePatch(raw)
      let refused: string[] = []
      const saved = await updateSettings((settings) => {
        // 模型只开放给部分角色的（套餐可选模型，见 ModelConfig.allowedRoles），绑到别的角色网关会拒：不存
        refused = disallowedRoles(settings, patch)
        const allowed = Object.fromEntries(
          Object.entries(patch).filter(([role]) => !refused.includes(role))
        ) as typeof patch
        return { ...settings, roles: applyRolePatch(settings.roles, allowed) }
      })
      if (refused.length > 0) {
        return { ok: false, error: `保存失败（${refused.join('、')}）：所选模型不能用于该角色。` }
      }
      const lost = unsavedRoles(saved.roles, patch)
      if (lost.length > 0) {
        return {
          ok: false,
          error: `保存失败（${lost.join('、')}）：所选来源或模型已不存在，请重新打开设置页并重新选择。`
        }
      }
      return { ok: true, data: await toView(saved) }
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('ai-provider:test', async (_event, draft: ProviderDraft, modelId: string) => {
    try {
      return await withTrialProvider(draft, (provider) => testProvider(provider, modelId))
    } catch (error) {
      return failProbe(error)
    }
  })

  ipcMain.handle('ai-provider:list-models', async (_event, draft: ProviderDraft) => {
    try {
      return await withTrialProvider(draft, (provider) => listRemoteModels(provider))
    } catch (error) {
      return failProbe(error)
    }
  })

  /** 精简配置：按地址和密钥连一个中转站，拆来源、自动给空着的角色挑模型（见 relaySetup.ts） */
  ipcMain.handle(
    'ai-provider:relay-connect',
    async (_event, input: { baseUrl: string; apiKey: string; modelId?: string }) => {
      try {
        const result = await connectRelay(input ?? { baseUrl: '', apiKey: '' })
        if (!result.ok) return result
        return {
          ok: true,
          data: {
            view: await toView(result.settings),
            providerIds: result.providerIds,
            bound: result.bound,
            tried: result.tried
          }
        }
      } catch (error) {
        return failProbe(error)
      }
    }
  )

  /** 用到才测：换主模型前测一下选中的那个。结果和团队招人共用一份缓存 */
  ipcMain.handle(
    'ai-provider:checkup',
    async (_event, providerId: string, modelId: string, force?: boolean) => {
      try {
        const provider = await findProvider(String(providerId ?? ''))
        if (!provider) return { ok: false, error: { code: 'noDraft' } satisfies ProbeFailure }
        return {
          ok: true,
          data: await ensureModelCheckup(provider, String(modelId ?? ''), force === true)
        }
      } catch (error) {
        return failProbe(error)
      }
    }
  )

  ipcMain.handle('ai-provider:checkups', async () => {
    try {
      return await listModelCheckups()
    } catch {
      return []
    }
  })

  /** 本机服务起没起来，按服务商 id 回。读不到配置就当没有本机服务 */
  ipcMain.handle('ai-provider:local-status', async () => {
    try {
      return await localServiceStatus((await readSettings()).providers)
    } catch {
      return {}
    }
  })

  ipcMain.handle('ai-provider:reveal-config', async () => {
    shell.showItemInFolder(settingsPath())
  })

  /**
   * 账号登录。
   *
   * 两条出口，取决于对方给的是什么：
   * - **永久 API Key**（OpenRouter）：回给渲染层填进输入框，用户再点保存，
   *   和手输密钥完全同一条路径
   * - **会过期的令牌**（ChatGPT、Kimi）：令牌不能进渲染层，所以这里**直接落盘**，
   *   把整个 provider 一并存好。登录即生效，用户不用再点保存
   */
  ipcMain.handle(
    'ai-provider:oauth-login',
    async (event, oauthProvider: string, draft: ProviderDraft) => {
      if (isPlanProvider(String(draft?.id ?? ''))) return PLAN_READ_ONLY
      // 同一时间只跑一次登录：新的一次把上一次顶掉（上一次可能是窗口关了没人管的那个）
      pendingOAuth?.abort()
      const controller = new AbortController()
      pendingOAuth = controller
      const onGone = (): void => controller.abort()
      event.sender.once('destroyed', onGone)
      try {
        const tokens = await runOAuthLogin(
          oauthProvider,
          (prompt) => {
            // 设备码流程要把这串码显示给用户，只能靠事件推出去
            if (!event.sender.isDestroyed()) {
              event.sender.send('ai-provider:oauth-device-code', prompt)
            }
          },
          controller.signal
        )

        if (yieldsPermanentKey(oauthProvider)) {
          return { ok: true, data: { key: tokens.accessToken } }
        }

        const previous = await findProvider(draft.id)
        // 密钥 id 跟着 provider id 走，与 literal 那条路保持一致
        const tokenId = `provider:${draft.id}`
        const apiKey = await saveOAuthTokens(tokenId, oauthProvider, tokens)

        const { apiKeyInput: _ignored, ...rest } = draft
        void _ignored
        const provider: ProviderConfig = { ...rest, apiKey }
        const saved = (await updateDisabledProvider(provider))
          ? await readSettings()
          : await updateSettings((current) => ({
              ...current,
              providers: withProvider(current.providers, provider)
            }))
        // 换成 oauth 之前如果存过明文密钥，落盘后把那份删掉，不留孤儿。
        // 明文默认也存在 provider:<id> 下 —— 和刚存的令牌是同一个 id，那就已经被覆盖了，不能删
        if (previous?.apiKey.kind === 'literal' && previous.apiKey.id !== tokenId) {
          await dropStaleKey(previous.apiKey.id, draft.id)
        }
        // Codex 登录完立刻换上官方当前的模型清单，不等后台那一轮。拉不到就留内置的那份
        if (provider.protocol === 'openai-codex-responses') {
          await refreshCodexModels(fetch, provider.id)
          return { ok: true, data: { settings: await toView(await readSettings()) } }
        }
        return { ok: true, data: { settings: await toView(saved) } }
      } catch (error) {
        if (error instanceof OAuthCancelledError) return { ok: false, error: error.message }
        return fail(error)
      } finally {
        if (pendingOAuth === controller) pendingOAuth = null
        if (!event.sender.isDestroyed()) event.sender.off('destroyed', onGone)
      }
    }
  )

  /** 用户关掉设备码弹窗 / 点了取消：别让主进程在后台继续轮询到超时 */
  ipcMain.handle('ai-provider:oauth-cancel', () => {
    pendingOAuth?.abort()
    pendingOAuth = null
  })

  console.log('[AI Provider IPC] 处理器已注册')
}
