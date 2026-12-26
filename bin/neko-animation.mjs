#!/usr/bin/env node
// Starts Neko Animation from this folder: the window, or --mcp / --call for AI assistants.
// Works without a screen too, such as over SSH.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const npm = (...args) => { if (spawnSync('npm', args, { cwd: root, stdio: ['ignore', 2, 2] }).status !== 0) process.exit(1) }
if (!fs.existsSync(path.join(root, 'node_modules/electron'))) npm('ci')
const newest = (dir) => Math.max(...fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => fs.statSync(path.join(f.parentPath, f.name)).mtimeMs))
const built = path.join(root, 'dist/index.html')
if (!fs.existsSync(built) || fs.statSync(built).mtimeMs < newest(path.join(root, 'src'))) npm('run', 'build')
const { default: electron } = await import('electron')
const blind = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
const app = spawn(electron, [...(blind ? ['--ozone-platform=headless'] : []), root, ...process.argv.slice(2)], { stdio: ['inherit', 'inherit', process.env.NEKO_DEBUG ? 'inherit' : process.argv.includes('--call') ? 'pipe' : 'ignore'] })
// Chromium is chatty; keep only what the app itself says.
app.stderr?.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim() && !/^\[\d+:|^\s*$|^ERR: |libva|dbus|GLib/i.test(line)) console.error(line) })
app.on('exit', (code) => process.exit(code ?? 1))
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => app.kill(s))
