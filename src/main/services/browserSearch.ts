import { app, BrowserWindow, session } from 'electron'

import { registerNonAppWindow, unregisterNonAppWindow } from '../appWindows'
import type { WebSearchItem } from './webSearch'

/**
 * 用真浏览器跑搜索页。
 *
 * ## 为什么要这么绕
 *
 * 直接用主进程 `fetch` 去请求搜索引擎，今天基本走不通了 —— 实测：
 *
 *   - DuckDuckGo：间隔 2 秒连发，**第 3 次**就是 HTTP 202 挑战页，等两分钟都不恢复；
 *   - Mojeek / Startpage / 公共 searx 实例：直接返回 JS 挑战页；
 *   - Bing：HTTP 200，但返回的是**和查询无关**的内容（查 UE 的 C++ API 回来银行官网）。
 *
 * 原因是同一个：那些请求不像浏览器发出来的。而这个应用里**本来就有一个真
 * Chromium**。用它去打开搜索页，上面三条全都不成立了 —— 同样的机器、同样的
 * 出口 IP，**连发 20 次一次没掉**，最难的那几条查询也都命中。
 *
 * 判据和 `web_read` 是同一条：**读不改变世界**。窗口不显示、只读、不点不填
 * 不下载，所以不弹审批。
 *
 * ## 为什么单开一个干净分区
 *
 * `agentBrowser` 那个 `persist:` 分区里带着用户在 Agent 浏览器里登过的账号。
 * 复用它等于**把用户的身份带进每一次搜索** —— 搜索引擎能认出这是谁。
 * 这里另开一个分区，搜索引擎看到的始终是一个匿名浏览器。
 *
 * ## 不做的事
 *
 * 撞上人机验证一律**如实报错**，绝不尝试去解那道题。挑战页只等它自己跑完
 * （那是浏览器自己的事），等不到就换下一家，还不行就说失败。
 */

/**
 * 和 Agent 浏览器**分开**的会话分区。
 *
 * 不带 `persist:`：进程退出就没了，等于每次都是全新的匿名浏览器。
 * 搜索不需要任何登录态，留着 cookie 只会让搜索引擎把多次搜索串成一个人。
 */
const PARTITION = 'unreal-box-search'

/** 页面加载后最多等多久出结果。搜索页是 SPA，DOM 到位有先后 */
const RESULT_TIMEOUT_MS = 8_000

/** 轮询间隔。固定 sleep 会在慢的时候拿到空页面 —— spike 里踩过 */
const POLL_INTERVAL_MS = 250

/** 导航本身的上限 */
const NAV_TIMEOUT_MS = 20_000

/** 闲置多久就把窗口关掉。一直留着等于白占一个 Chromium 渲染进程 */
const IDLE_CLOSE_MS = 5 * 60_000

const CHALLENGE_RE =
  /anomaly|captcha|challenge|just a moment|unusual traffic|verify you are|请输入验证码|安全验证|异常流量|JavaScript is required/i

/**
 * 去哪儿搜，按优先级排。
 *
 * DuckDuckGo 在前是因为它给的是**干净的目标地址**；Bing 的结果链接包在
 * `bing.com/ck/a?...` 跳转壳里，`cite` 里的显示地址还被省略号截断，
 * 拿到手还得再解一层。两家质量实测相当（6 个用例各命中 5 个）。
 *
 * Mojeek 和 Startpage 试过了：前者的 altcha 挑战真浏览器也没跑完，
 * 后者过了挑战但取不到结果。不收。
 */
const ENGINES = [
  {
    id: 'duckduckgo',
    url: (query: string) => `https://duckduckgo.com/?q=${encodeURIComponent(query)}`,
    // 在页面里跑，只能用页面自己的 API。`data-testid` 比 class 稳 ——
    // class 是构建产物，改版就变
    extract: `(() => {
      const out = []
      for (const node of document.querySelectorAll('a[data-testid="result-title-a"], a.result__a')) {
        const url = node.href || ''
        if (!/^https?:/.test(url) || /duckduckgo\\.com/.test(url)) continue
        const article = node.closest('article, .result')
        const snippet = article ? article.querySelector('[data-result="snippet"], .result__snippet') : null
        out.push({
          title: (node.innerText || '').trim(),
          url,
          snippet: snippet ? (snippet.innerText || '').trim() : ''
        })
        if (out.length >= 20) break
      }
      return out
    })()`
  },
  {
    id: 'bing',
    url: (query: string) => `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
    /*
     * Bing 把目标地址包在 `bing.com/ck/a?...&u=a1<base64url>` 跳转壳里。
     * 原样交给模型等于给了一串没法读、没法引用的追踪链接，所以在页面里就解开。
     * 解不开就整条丢掉 —— 宁可少一条，也不给一个打不开的地址。
     *
     * 这段字符串里**别写反斜杠**：它是模板字面量，`\.` 会在编译期被吃成 `.`，
     * `/bing\.com\/ck\//` 编译出来是 `/bing.com/ck//` —— 语法错误，整段脚本
     * 直接抛异常。踩过一次了，所以下面一律用 includes / 字符类。
     */
    extract: `(() => {
      const unwrap = (href) => {
        const m = /[?&]u=a1([A-Za-z0-9_-]+)/.exec(href || '')
        if (!m) return href
        try {
          const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/')
          const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4)
          const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0))
          const decoded = new TextDecoder().decode(bytes)
          return decoded.startsWith('http') ? decoded : ''
        } catch (error) {
          return ''
        }
      }
      const out = []
      for (const li of document.querySelectorAll('li.b_algo')) {
        const link = li.querySelector('h2 a')
        if (!link) continue
        const title = (link.innerText || '').trim()
        // 标题还没填进来的先不算数，让上层继续轮询
        if (!title) continue
        const url = unwrap(link.href || '')
        if (!url.startsWith('http') || url.includes('/ck/')) continue
        const caption = li.querySelector('.b_caption p, .b_lineclamp2')
        out.push({ title, url, snippet: caption ? (caption.innerText || '').trim() : '' })
        if (out.length >= 20) break
      }
      return out
    })()`
  }
] as const

/** 必应图片正常 1 秒左右出图。第一次等不到就重开，不必把整段等待用完 */
const FIRST_IMAGE_TIMEOUT_MS = 4_000

/**
 * 找参考图时，除了全网再单独搜一遍这几个作品站。
 *
 * 不直接打开它们：ArtStation、花瓣会弹人机验证，Pinterest 要登录。搜索站收录了它们的图，
 * 用 `site:` 限定就能拿到，站点也能打开原作。怎么搜见 `searchSite`。
 * 按参考价值排：合并时 ArtStation 占两份。站内标题多是英文的用英文词搜，中文词能出的少得多。
 */
const ART_SITES = [
  { site: 'artstation.com', english: true },
  { site: 'huaban.com', english: false },
  { site: 'pinterest.com', english: true },
  { site: 'zcool.com.cn', english: false }
]
/** 限定站点时，每个搜索站最多等多久出结果。没有就换下一个，不在一家上耗着 */
const SITE_TIMEOUT_MS = 2_500
/** 限定站点时打开搜索站的上限。有的网络打不开 DuckDuckGo 和 Google，不能让人等满 20 秒 */
const SITE_NAV_TIMEOUT_MS = 6_000

interface BrowserSearchOptions {
  resultTimeoutMs?: number
  preferEngine?: string
  media?: 'image' | 'video'
  /** 只在这一个站里找图 */
  site?: string
  /** 一起搜作品站。给英文的说法，翻不出来就用原词 */
  artSites?: { english: Promise<string | undefined> }
}

// Only the visual search tool opts in. Use the same anonymous window, serialization, timeout
// and challenge handling as text search. Never interpolate the query into page JavaScript.
const VISUAL_ENGINES = {
  image: {
    id: 'bing-images',
    url: (query: string) =>
      `https://www.bing.com/images/search?q=${encodeURIComponent(query)}&safesearch=Strict&first=1`,
    extract: `(() => {
      const out = []
      for (const link of document.querySelectorAll('a.iusc[m]')) {
        try {
          const data = JSON.parse(link.getAttribute('m'))
          if (!data.purl || !data.murl) continue
          out.push({ url: data.purl, title: data.t || link.querySelector('img')?.alt || '',
            snippet: data.desc || '', previews: [data.murl, data.turl].filter(Boolean) })
        } catch { continue }
        if (out.length >= 40) break
      }
      return out
    })()`
  },
  video: {
    id: 'bilibili',
    url: (query: string) =>
      `https://search.bilibili.com/video?keyword=${encodeURIComponent(query)}`,
    extract: `(() => {
      const out = new Map()
      for (const link of document.querySelectorAll('a[href*="/video/BV"]')) {
        const source = new URL(link.href)
        if (source.hostname !== 'www.bilibili.com') continue
        const card = link.closest('.bili-video-card, .video-item') || link
        const name = card.querySelector('h3, .title')
        const title = (name?.title || name?.textContent || link.title || link.innerText || '').trim()
        if (!title) continue
        const img = card.querySelector('img')
        const cover = img?.getAttribute('data-src') || img?.currentSrc || img?.src
        const url = source.origin + source.pathname
        out.set(url, { url, title, snippet: '', previews: cover ? [new URL(cover, location.href).href] : [] })
        if (out.size >= 20) break
      }
      return [...out.values()]
    })()`
  }
}

/**
 * 只在一个站里找图时依次用哪几家。
 *
 * 必应哪里都打得开，所以排第一，但它有时会**不理会 `site:`**，回来的和没限定一样
 * （2027-01-02 实测，换写法、换国内版都没用）。DuckDuckGo 和 Google 限定得准，只是有的网络打不开。
 */
const SITE_ENGINES = [
  VISUAL_ENGINES.image,
  {
    id: 'duckduckgo-images',
    url: (query: string) =>
      `https://duckduckgo.com/?q=${encodeURIComponent(query)}&iax=images&ia=images&kp=1`,
    // 页面上只有小图，原图地址在它自己用的接口里。轮询会反复进来，只请求一次
    extract: String.raw`(() => {
      const token = /vqd=["']?([\d-]+)/.exec(document.documentElement.innerHTML)
      if (!token) return []
      const query = new URLSearchParams(location.search).get('q')
      return (window.__ueboxFound ??= fetch(
        '/i.js?l=wt-wt&o=json&p=1&f=,,,&q=' + encodeURIComponent(query) + '&vqd=' + token[1],
        { signal: AbortSignal.timeout(5000) }
      )
        .then((reply) => reply.json())
        .then(({ results }) =>
          // 接口答了没有就是没有，不用再等
          results.length
            ? results.slice(0, 40).map((item) => ({
                url: item.url,
                title: item.title || '',
                snippet: '',
                previews: [item.image, item.thumbnail].filter(Boolean)
              }))
            : null
        )
        .catch(() => []))
    })()`
  },
  {
    id: 'google-images',
    url: (query: string) =>
      `https://www.google.com/search?udm=2&safe=active&q=${encodeURIComponent(query)}`,
    // 作品页写在格子上，原图地址在页面脚本的数据里，两边用同一个编号对上
    extract: String.raw`(() => {
      const page = document.documentElement.innerHTML
      const out = []
      for (const cell of document.querySelectorAll('[data-lpage][data-docid]')) {
        const at = page.indexOf('"' + cell.dataset.docid + '",["http')
        const data = at < 0 ? '' : page.slice(at, at + 4000)
        const found = /^"[^"]+",\[("[^"]+"),\d+,\d+\],\[("[^"]+"),\d+,\d+\]/.exec(data)
        if (!found) continue
        out.push({
          url: cell.dataset.lpage,
          title: cell.querySelector('img')?.alt || '',
          snippet: '',
          previews: [JSON.parse(found[2]), JSON.parse(found[1])]
        })
        if (out.length >= 40) break
      }
      return out
    })()`
  }
]
/** 打不开、要验证的先不用，记到什么时候为止。窗口闲置关掉后也重新试 */
const unfit = new Map<string, number>()
/** 打不开多半是一时的，过一会儿再试 */
const UNREACHABLE_MS = 2 * 60_000
/** 不理会 `site:` 的、刚超时的必应，放到最后 */
const loose = new Set<string>()
/** 每个站上次哪家给得最多，下次先用它。有的站只有一家收得全 */
const best = new Map<string, string>()
/** 一个站搜到这么多就不再问下一家 */
const SITE_ENOUGH = 12
/** 探一次要等多久。两家一起探，打不开的不用各等一遍超时 */
const REACH_TIMEOUT_MS = 3_000
const reached = new Map<string, Promise<unknown>>()
/** 这个窗口里必应图片出过结果了。全新的窗口第一次打开经常回「没有结果」 */
let warm = false

export interface BrowserSearchResult {
  success: boolean
  items?: WebSearchItem[]
  /** 实际是哪家给的结果。要让模型知道 */
  engine?: string
  error?: string
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 隐藏窗口是**复用**的。
 *
 * 冷启动（建窗 + 首次导航）实测 5～11 秒，之后每次 3～4 秒 —— 差的那一截全是
 * Chromium 起进程。一次搜索通常跟着好几次，每次重建等于把最贵的一步重复付。
 */
let sharedWindow: BrowserWindow | null = null
let idleTimer: NodeJS.Timeout | null = null

/** UA 里留着 `Electron/` 和应用名，等于自报家门是自动化客户端 */
function realisticUserAgent(): string {
  return app.userAgentFallback
    .replace(/\s?Electron\/[\d.]+/, '')
    .replace(new RegExp(`\\s?${app.getName()}/[\\d.]+`, 'i'), '')
}

function scheduleIdleClose(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    closeSearchBrowser()
  }, IDLE_CLOSE_MS)
}

/**
 * 关掉常驻的隐藏窗口。退出流程和测试都要用。
 *
 * 没开过就是空操作 —— 这条路径要保持社区版的零网络承诺，不能因为「收尾」
 * 反而把窗口和 session 创建出来。
 */
export function closeSearchBrowser(): void {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
  if (sharedWindow && !sharedWindow.isDestroyed()) {
    unregisterNonAppWindow(sharedWindow.webContents.id)
    sharedWindow.destroy()
  }
  sharedWindow = null
  unfit.clear()
  loose.clear()
  best.clear()
  reached.clear()
  warm = false
}

function ensureWindow(): BrowserWindow {
  if (sharedWindow && !sharedWindow.isDestroyed()) return sharedWindow

  sharedWindow = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      session: session.fromPartition(PARTITION),
      // 远程页面不给 preload，也不给 Node —— 它拿到的应该和普通浏览器一样多
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      // 窗口本来就不显示，被后台节流的话页面会停在半路
      backgroundThrottling: false
    }
  })
  sharedWindow.webContents.setUserAgent(realisticUserAgent())
  // 搜索页会想开新窗口（点结果、点广告）。一个都不给
  sharedWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // 登记成「不是盒子界面的窗口」。不登记的话，按「非置顶且足够大」找主窗口的
  // 那几处（深链接、二次实例激活、IPC 广播）会挑中这个装着远程页面的窗口
  registerNonAppWindow(sharedWindow.webContents.id)

  return sharedWindow
}

/**
 * 等结果节点出现，而不是死等固定时长。
 *
 * spike 里用固定 2.5 秒，同一条 `site:` 查询一次拿到 0 条、复核却是 10 条 ——
 * 搜索页是 SPA，慢一点就抓了个空壳。
 */
async function waitForResults(
  window: BrowserWindow,
  extract: string,
  timeoutMs: number
): Promise<{ items: WebSearchItem[]; challenged: boolean }> {
  const deadline = Date.now() + timeoutMs

  for (;;) {
    const items = (await window.webContents.executeJavaScript(extract)) as WebSearchItem[] | null
    if (!items) return { items: [], challenged: false }
    if (items.length > 0) return { items, challenged: false }

    if (Date.now() >= deadline) {
      // 一条都没有：是被挡住了，还是真的没结果？这两件事要分开报
      const text = (await window.webContents.executeJavaScript(
        'document.body.innerText.slice(0, 3000)'
      )) as string
      return { items: [], challenged: CHALLENGE_RE.test(text) }
    }

    await sleep(POLL_INTERVAL_MS)
  }
}

async function searchOnEngine(
  window: BrowserWindow,
  engine: { id: string; url: (query: string) => string; extract: string },
  query: string,
  timeoutMs: number,
  navTimeoutMs = NAV_TIMEOUT_MS
): Promise<{ items: WebSearchItem[]; challenged: boolean }> {
  await Promise.race([
    window.webContents.loadURL(engine.url(query)).catch((error: unknown) => {
      // Bing Images may replace its initial navigation to add viewport dimensions. Only keep
      // polling when Chromium actually committed the same search, never a previous query.
      if (engine.id === 'bing-images' && (error as { code?: string }).code === 'ERR_ABORTED') {
        const current = new URL(window.webContents.getURL())
        if (
          current.hostname === 'www.bing.com' &&
          current.pathname === '/images/search' &&
          current.searchParams.get('q') === query
        )
          return
      }
      throw error
    }),
    sleep(navTimeoutMs).then(() => Promise.reject(new Error(`打开 ${engine.id} 超时`)))
  ]).catch((error: unknown) => {
    // 没打开的页面要停掉，不然它一直在加载，换一家也读不到东西
    window.webContents.stop()
    throw error
  })
  const outcome = await waitForResults(window, engine.extract, timeoutMs)
  if (engine.id === VISUAL_ENGINES.image.id && outcome.items.length) warm = true
  return outcome
}

function fromSite(item: WebSearchItem, site: string): boolean {
  try {
    const host = new URL(item.url).hostname
    return host === site || host.endsWith('.' + site)
  } catch {
    return false
  }
}

/** 这家先不用。到时间了就重新探一次 */
function isUnfit(id: string): boolean {
  const until = unfit.get(id)
  if (until === undefined) return false
  if (Date.now() < until) return true
  unfit.delete(id)
  reached.delete(id)
  return false
}

/** 必应以外的几家打不打得开。必应够用时不会走到这里，也就不会去连它们 */
function checkReach(): Promise<unknown> {
  return Promise.all(
    SITE_ENGINES.filter((engine) => engine !== VISUAL_ENGINES.image).map(({ id, url }) => {
      if (isUnfit(id)) return undefined
      const known = reached.get(id)
      if (known) return known
      const probe: Promise<unknown> = session
        .fromPartition(PARTITION)
        .fetch(new URL(url('')).origin, {
          method: 'HEAD',
          signal: AbortSignal.timeout(REACH_TIMEOUT_MS)
        })
        .catch(() => {
          // 窗口已经关掉重来的，不算数
          if (reached.get(id) === probe) unfit.set(id, Date.now() + UNREACHABLE_MS)
        })
      reached.set(id, probe)
      return probe
    })
  )
}

/** 只在一个站里找图，结果里只有这个站的 */
async function searchSite(
  window: BrowserWindow,
  query: string,
  site: string,
  timeoutMs: number
): Promise<{ engine: string; items: WebSearchItem[]; failures: string[] }> {
  const failures: string[] = []
  const found: { engine: string; items: WebSearchItem[] }[] = []
  const rank = (id: string): number => (best.get(site) === id ? -1 : +loose.has(id))
  for (const engine of [...SITE_ENGINES].sort((a, b) => rank(a.id) - rank(b.id))) {
    const bing = engine === VISUAL_ENGINES.image
    if (!bing) await checkReach()
    if (isUnfit(engine.id)) {
      failures.push(`${engine.id}：打不开或要求人机验证`)
      continue
    }
    try {
      const ask = (): ReturnType<typeof searchOnEngine> =>
        searchOnEngine(
          window,
          engine,
          `${query} site:${site}`,
          Math.min(timeoutMs, SITE_TIMEOUT_MS),
          SITE_NAV_TIMEOUT_MS
        )
      let reply = await ask()
      if (bing && !warm && !reply.items.length && !reply.challenged) {
        warm = true
        reply = await ask()
      }
      const { items, challenged } = reply
      const own = items.filter((item) => fromSite(item, site))
      if (own.length) found.push({ engine: engine.id, items: own })
      if (challenged) unfit.set(engine.id, Date.now() + IDLE_CLOSE_MS)
      // 混进了别的站，说明没按站点找，以后放到最后再问
      else if (own.length < items.length) loose.add(engine.id)
      else if (own.length >= SITE_ENOUGH) break
      if (own.length && own.length === items.length) continue
      failures.push(
        `${engine.id}：${challenged ? '被人机验证挡住' : items.length ? '没有按站点筛选' : '没有结果'}`
      )
    } catch (error) {
      // 必应哪里都打得开，超时只是一时慢。停用它，别家又连不上的话就什么都搜不到了
      if (bing) loose.add(engine.id)
      else unfit.set(engine.id, Date.now() + UNREACHABLE_MS)
      failures.push(`${engine.id}：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  found.sort((a, b) => b.items.length - a.items.length)
  if (found.length) best.set(site, found[0].engine)
  return {
    engine: found[0]?.engine ?? '',
    items: interleave(found.map(({ items }) => items)),
    failures
  }
}

async function withArtSites(
  window: BrowserWindow,
  query: string,
  general: WebSearchItem[],
  english: Promise<string | undefined>,
  timeoutMs: number
): Promise<WebSearchItem[]> {
  const found: WebSearchItem[][] = []
  // 中文的先搜，翻译正好在这段时间里做完
  for (const { site, english: translated } of [...ART_SITES].sort(
    (a, b) => Number(a.english) - Number(b.english)
  )) {
    const words = (translated && (await english.catch(() => undefined))) || query
    const { items } = await searchSite(window, words, site, timeoutMs)
    found[ART_SITES.findIndex((entry) => entry.site === site)] = items
  }
  const [artstation, huaban, pinterest, zcool] = ART_SITES.map((_, index) => found[index] ?? [])
  return interleave([artstation, general, huaban, artstation, pinterest, zcool])
}

/** 轮流各取一张，同一张图只留先出现的。同一个来源列两次就是占两份 */
function interleave(sources: WebSearchItem[][]): WebSearchItem[] {
  const queues = new Map(sources.map((items) => [items, [...items]]))
  const seen = new Set<string>()
  const merged: WebSearchItem[] = []
  while ([...queues.values()].some((items) => items.length)) {
    for (const source of sources) {
      const item = queues.get(source)!.shift()
      const key = item && (item.previews?.[0] ?? item.url)
      if (!item || !key || seen.has(key)) continue
      seen.add(key)
      merged.push(item)
    }
  }
  return merged
}

/**
 * 排队。**同一时刻只允许一次搜索在跑。**
 *
 * 隐藏窗口只有一个（上面那条复用是有意的），而搜索的两步——导航、读结果——
 * 中间隔着好几秒的轮询。两次搜索同时进来时，后一次的 `loadURL` 会把前一次
 * 正在等的页面**顶掉**，于是前一次读到的是别人那次的搜索结果页，
 * 而它自己毫不知情，照样 `success: true` 返回。
 *
 * 这正是这套检索最不能出的那种错：**一个看起来成功的错误答案**。
 * 谁会同时搜两次？`task` 派出去的并行子 agent 现在就会，以后一次研究要连搜
 * 好几轮更会。所以不是「以后再说」，是现在就得排队。
 *
 * 代价是排队的那次要多等一次搜索的时间（每次 3～4 秒）。这笔代价顺带买到一件
 * 好事：连发的搜索天然被拉开了间隔，而密集请求正是搜索站甩挑战页的诱因
 * 。
 *
 * 队尾**必须**吞掉失败：一次拒绝挂在链上，后面每一次搜索都会跟着一起挂。
 */
let queue: Promise<unknown> = Promise.resolve()

export async function searchViaBrowser(
  query: string,
  limit: number,
  options: BrowserSearchOptions = {}
): Promise<BrowserSearchResult> {
  const run = queue.then(() => runSearch(query, limit, options))
  queue = run.catch(() => undefined)
  return await run
}

/**
 * 用真浏览器搜一次。
 *
 * 按 `ENGINES` 的顺序试，第一家给出结果就返回。**全部失败时要说清楚每一家
 * 分别是为什么挂的** —— 糊成一句「搜索失败」，下次排查等于从头再来。
 *
 * 只允许从 `searchViaBrowser` 进来 —— 它负责排队，见上面那段。
 */
async function runSearch(
  query: string,
  limit: number,
  options: BrowserSearchOptions
): Promise<BrowserSearchResult> {
  const timeoutMs = options.resultTimeoutMs ?? RESULT_TIMEOUT_MS
  const window = ensureWindow()
  const failures: string[] = []

  // 用户在设置里挑了哪个搜索站就先试哪个，另一个仍然当兜底 ——
  // 「我选了 Bing」不该变成「Bing 挂了就什么都搜不到」
  const ordered = options.preferEngine
    ? [...ENGINES].sort((a, b) =>
        a.id === options.preferEngine ? -1 : b.id === options.preferEngine ? 1 : 0
      )
    : ENGINES

  const media = options.media && !/site:/i.test(query) ? options.media : undefined
  const engines = media ? [VISUAL_ENGINES[media], ...ordered] : ordered
  // 搜索词里自己写了站点的，也按站点找图；没找到再照原词搜网页
  const named = options.media === 'image' ? /(?:^|\s)site:([\w.-]+)(?=\s|$)/i.exec(query) : null
  try {
    if (named) {
      const words = query.replace(named[0], ' ').trim()
      const found = await searchSite(window, words, named[1].toLowerCase(), timeoutMs)
      if (found.items.length)
        return { success: true, engine: found.engine, items: found.items.slice(0, limit) }
      failures.push(...found.failures)
    }
    // 限定了站点就只要那里的图，没有就是没有
    if (media === 'image' && options.site) {
      const found = await searchSite(window, query, options.site, timeoutMs)
      if (found.items.length)
        return { success: true, engine: found.engine, items: found.items.slice(0, limit) }
      return {
        success: false,
        error: `没有在 ${options.site} 找到图片（${found.failures.join('；')}）。`
      }
    }
    for (const engine of engines) {
      let outcome: { items: WebSearchItem[]; challenged: boolean }
      try {
        const term = media === 'video' && engine.id !== 'bilibili' ? query + ' video' : query
        // 必应图片在全新的窗口里，第一次打开经常回「没有结果」，同一个词再开一次就有了
        const image = engine.id === VISUAL_ENGINES.image.id
        const firstTry = image ? Math.min(timeoutMs, FIRST_IMAGE_TIMEOUT_MS) : timeoutMs
        outcome = await searchOnEngine(window, engine, term, firstTry)
        if (image && !outcome.items.length && !outcome.challenged) {
          outcome = await searchOnEngine(window, engine, term, timeoutMs)
        }
      } catch (error) {
        failures.push(`${engine.id}：${error instanceof Error ? error.message : String(error)}`)
        continue
      }

      if (engine.id === VISUAL_ENGINES.image.id && options.artSites && !outcome.challenged) {
        outcome.items = await withArtSites(
          window,
          query,
          outcome.items,
          options.artSites.english,
          timeoutMs
        )
      }

      if (outcome.items.length > 0) {
        return { success: true, engine: engine.id, items: outcome.items.slice(0, limit) }
      }
      // 挑战页和「真的没结果」是两回事，别混成一句
      failures.push(`${engine.id}：${outcome.challenged ? '被人机验证挡住' : '没有结果'}`)
    }

    return {
      success: false,
      error: `${engines.length} 个搜索站都没拿到结果（${failures.join('；')}）。`
    }
  } finally {
    scheduleIdleClose()
  }
}
