// Run the exported game in a fresh Chromium context before moving the stable URL.
import { chromium } from 'playwright-core'
import fs from 'node:fs'
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- Runs directly in Node.
async function check() {
  const target = new URL(process.argv[2])
  const executablePath = [
    process.env.GDBOX_CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome'
  ].find((p) => p && fs.existsSync(p))
  const browser = await chromium.launch({
    executablePath,
    chromiumSandbox: true,
    headless: true,
    args: [
      '--enable-unsafe-swiftshader',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'
    ]
  })
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' })
    const ticket = process.argv.includes('--preview-ticket-stdin')
      ? fs.readFileSync(0, 'utf8').trim()
      : ''
    if (ticket) {
      if (target.protocol !== 'https:' || !/^play-[a-f0-9-]+[.]uebox[.]ai$/.test(target.hostname))
        throw Error('Invalid preview origin')
      await context.addCookies([
        {
          name: '__Host-gdbox_play',
          value: ticket,
          url: target.origin,
          secure: true,
          httpOnly: true,
          sameSite: 'Lax'
        }
      ])
    }
    const prefix = new URL('.', target).href
    await context.route('**/*', (route) =>
      route.request().method() === 'GET' && route.request().url().startsWith(prefix)
        ? route.continue()
        : route.abort()
    )
    await context.routeWebSocket('**/*', (socket) => socket.close())
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => {
      if (/^(SCRIPT ERROR|ERROR):/.test(msg.text())) errors.push(msg.text())
    })
    const remote = target.protocol === 'https:'
    await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: remote ? 60000 : 35000 })
    await page.waitForFunction(
      () => {
        const status = document.querySelector('#status')
        return (
          (!status && document.querySelector('canvas')?.width > 0) ||
          !!document.querySelector('#status-notice')?.textContent.trim()
        )
      },
      null,
      { timeout: remote ? 150000 : 25000 }
    )
    const notice = await page.locator('#status-notice').allTextContents()
    if (notice.some((line) => line.trim()))
      throw Error('Godot Web 启动失败：' + notice.join(' ').slice(0, 300))
    await page.waitForTimeout(500)
    if (errors.length) throw Error(errors[0])
  } finally {
    await browser.close()
  }
}
check().catch((err) => {
  console.error(err.message)
  process.exitCode = 1
})
