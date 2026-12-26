import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../dist')
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.wasm': 'application/wasm' }

/** Serves the built app and opens it in the system's Chromium. */
export async function launch({ url, fresh = true, width = 1440, height = 900, webgl = true } = {}) {
  const server = http.createServer((req, res) => {
    const file = path.join(dist, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'))
    if (!file.startsWith(dist) || !fs.existsSync(file)) return void res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const executablePath = [process.env.CHROMIUM, '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p))
  const browser = await chromium.launch({ executablePath, args: webgl ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : ['--disable-gpu', '--disable-software-rasterizer', '--disable-3d-apis'] })
  const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true })
  context.setDefaultTimeout(6000)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.stack ?? String(e)))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  const base = url ?? `http://127.0.0.1:${server.address().port}/`
  await page.goto(base + (fresh ? '?fresh' : ''))
  await page.waitForSelector(webgl ? 'body.ready' : 'body.failed', { timeout: 8000 }).catch(async (e) => {
    await browser.close()
    server.close()
    throw new Error(`The app did not start. Page errors: ${errors.join(' | ') || 'none'}`, { cause: e })
  })
  await page.waitForTimeout(200)
  return { page, context, base, errors, close: async () => { await browser.close(); server.close() } }
}
