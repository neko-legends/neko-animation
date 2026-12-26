// Desktop window for Neko Animation. The app itself is the same web page; this gives it a native
// window, a safe local address, file dialogs for saving, and Omarchy's theme colours.
import { app, BrowserWindow, Menu, ipcMain, net, protocol, session, shell } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { connect, makeRunner, readCall, serve, speakMcp } from './agent.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, '..', 'dist')
// `--smoke` starts hidden, checks itself and quits; `--smoke=picture.png` also saves what it looks like.
const smokeArg = process.argv.find((a) => a === '--smoke' || a.startsWith('--smoke='))
const SMOKE = smokeArg !== undefined
const picture = smokeArg?.split('=')[1]
// `--mcp` talks to an AI assistant over stdin and stdout. `--call` runs commands and quits.
const MCP = process.argv.includes('--mcp')
const callAt = process.argv.indexOf('--call')
const AGENT = MCP || callAt > 0
const HIDDEN = SMOKE || AGENT
const HOME = 'neko://app/index.html'

if (process.platform === 'linux' && !app.commandLine.hasSwitch('ozone-platform')) app.commandLine.appendSwitch('ozone-platform-hint', 'auto') // native Wayland on Omarchy
// Without a screen there may be no graphics card either.
if (app.commandLine.getSwitchValue('ozone-platform') === 'headless') app.commandLine.appendSwitch('enable-unsafe-swiftshader')
if (HIDDEN) {
  // A hidden window never touches the session of the one you work in. Chromium still writes while it
  // closes, so each run also clears what finished runs left behind.
  const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }
  for (const name of fs.readdirSync(os.tmpdir())) {
    const pid = Number(name.match(/^neko-animation-hidden-(\d+)$/)?.[1])
    if (pid && !alive(pid)) fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true })
  }
  const own = path.join(os.tmpdir(), `neko-animation-hidden-${process.pid}`)
  fs.rmSync(own, { recursive: true, force: true })
  fs.mkdirSync(own, { mode: 0o700 })
  app.setPath('userData', own)
}
protocol.registerSchemesAsPrivileged([{ scheme: 'neko', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }])

// Tiling desktops such as Hyprland draw no title bar, and need none.
const themeFile = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state'), 'omarchy/current/theme/colors.toml')
function readTheme() {
  try {
    const out = {}
    for (const line of fs.readFileSync(themeFile, 'utf8').split('\n')) {
      const m = line.match(/^\s*(background|foreground|accent)\s*=\s*"(#[0-9a-fA-F]{6})"/)
      if (m) out[m[1]] = m[2]
    }
    return out.background ? out : null
  } catch {
    return null // not Omarchy
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 720, minHeight: 520, show: !HIDDEN,
    title: 'Neko Animation', backgroundColor: readTheme()?.background ?? '#17141f', autoHideMenuBar: true,
    icon: path.join(here, '..', 'assets', 'icon.png'),
    webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: !HIDDEN },
  })
  // The page never needs to go anywhere else.
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // Omarchy swaps the theme folder, so watch the time stamp rather than the file itself.
  fs.watchFile(themeFile, { interval: 2000 }, () => { if (!win.isDestroyed()) win.webContents.send('theme') })
  win.on('closed', () => fs.unwatchFile(themeFile))
  void win.loadURL(HIDDEN ? `${HOME}?fresh` : HOME)
  return win
}

async function smoke(win) {
  const fail = setTimeout(() => { console.error('smoke: timed out'); app.exit(1) }, 40000)
  win.webContents.on('console-message', (e) => { if (e.level === 'error') console.error('page:', e.message) })
  const result = await win.webContents.executeJavaScript(`new Promise((done) => {
    const wait = () => document.body.classList.contains('failed') ? done({ error: document.querySelector('#view').innerText }) : document.body.classList.contains('ready') ? go() : setTimeout(wait, 50)
    const go = async () => {
      const { ed, view } = window.nekoAnimation
      const out = await ed.exportModel(true)
      const gl = view.renderer.getContext()
      const info = gl.getExtension('WEBGL_debug_renderer_info')
      done({ bones: ed.rig.nodes.length, limbs: ed.limbs.length, exported: out.data.byteLength, theme: await window.nekoDesktop.theme(), gpu: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown' })
    }
    wait()
  })`)
  if (picture) {
    await new Promise((r) => setTimeout(r, 400))
    fs.writeFileSync(picture, (await win.webContents.capturePage()).toPNG())
  }
  clearTimeout(fail)
  console.log('smoke:', JSON.stringify(result))
  app.exit(result.limbs === 4 && result.exported > 100000 ? 0 : 1)
}

/** The window you have open if there is one, otherwise a hidden one of our own. */
async function agent() {
  let own
  const target = async () => (await connect()) ?? (own ??= makeRunner(createWindow(), ipcMain))
  if (MCP) return speakMcp(target, app.getVersion())
  try {
    const [name, args] = readCall(process.argv.slice(callAt + 1))
    const t = await target()
    const reply = await t.run(name, args)
    const text = `${JSON.stringify(reply.error ? { error: reply.error } : reply.result, null, 2)}\n`
    await new Promise((done) => process.stdout.write(text, done))
    app.exit(reply.error ? 1 : 0)
  } catch (e) {
    console.error(e.message)
    app.exit(1)
  }
}

const single = HIDDEN || app.requestSingleInstanceLock()
if (!single) app.quit()
else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    protocol.handle('neko', (req) => {
      const file = path.normalize(path.join(dist, decodeURIComponent(new URL(req.url).pathname)))
      if (!file.startsWith(dist + path.sep)) return new Response('Not allowed', { status: 403 })
      return net.fetch(pathToFileURL(file).href)
    })
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, answer) => answer(false))
    ipcMain.handle('theme', () => readTheme())
    if (AGENT) return agent()
    const win = createWindow()
    if (!SMOKE) serve(makeRunner(win, ipcMain))
    if (SMOKE) await smoke(win).catch((e) => { console.error('smoke:', e); app.exit(1) })
  })
  app.on('window-all-closed', () => { if (!AGENT) app.quit() })
}
