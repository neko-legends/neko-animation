// Lets an AI assistant work in Neko Animation: over MCP, or one command at a time. If the app is open
// it works in that window, where you can watch. Otherwise it gets a hidden window of its own.
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'

const dir = process.env.XDG_RUNTIME_DIR || path.join(os.homedir(), '.cache')
const full = (p) => path.resolve(p.replace(/^~(?=\/)/, os.homedir()))
const SOCKET = path.join(dir, 'neko-animation.sock')

/** Runs commands in one window. Turns file paths into bytes on the way in and back on the way out. */
export function makeRunner(win, ipcMain) {
  const waiting = new Map()
  let count = 0
  const ready = new Promise((done, fail) => {
    const slow = setTimeout(() => fail(new Error('Neko Animation did not start. It needs WebGL 2.')), 40000)
    ipcMain.on('agent-ready', (e) => { if (e.sender === win.webContents) { clearTimeout(slow); done() } })
  })
  ready.catch(() => undefined)
  ipcMain.on('agent-reply', (e, id, reply) => {
    if (e.sender !== win.webContents) return
    waiting.get(id)?.(reply)
    waiting.delete(id)
  })
  win.on('closed', () => {
    for (const done of waiting.values()) done({ error: 'The window was closed.' })
    waiting.clear()
  })
  const send = async (name, args) => {
    await ready
    if (win.isDestroyed()) return { error: 'The window was closed.' }
    return new Promise((done) => {
      waiting.set(++count, done)
      win.webContents.send('agent', count, name, args)
    })
  }
  let tools
  return {
    async tools() { return (tools ??= (await send(' tools', {})).result) },
    hello: () => send(' hello', {}),
    async run(name, given = {}) {
      try {
        const kind = (await this.tools()).find((t) => t.name === name)?.file
        const args = { ...given }
        const file = kind && typeof args.path === 'string' ? full(args.path) : undefined
        delete args.files
        if (kind === 'in') {
          const from = file ? [file] : Array.isArray(args.paths) ? args.paths.filter((p) => typeof p === 'string').map(full) : []
          if (from.length) args.files = await Promise.all(from.map(async (f) => {
            const data = await fs.promises.readFile(f).catch((e) => { throw new Error(e.code === 'ENOENT' ? `There is no file at ${f}.` : `${f} could not be read (${e.code}).`) })
            return { name: path.basename(f), data: data.buffer.slice(data.byteOffset, data.byteOffset + data.length) }
          }))
        }
        if (file && kind === 'out') {
          if (fs.existsSync(file) && args.overwrite !== true) throw new Error(`${file} already exists. Pass overwrite: true to replace it.`)
          if (!fs.existsSync(path.dirname(file))) throw new Error(`There is no folder ${path.dirname(file)}.`)
        }
        const reply = await send(name, args)
        if (reply.error) return reply
        const out = { result: reply.result }
        if (reply.picture) out.picture = Buffer.from(reply.picture).toString('base64')
        if (reply.file && file) {
          const want = path.extname(reply.file.name)
          // A VRM stays a VRM even when asked for as .glb, so the name has to say what is inside.
          const to = path.extname(file).toLowerCase() === want ? file : `${file.slice(0, file.length - path.extname(file).length)}${want}`
          if (to !== file && fs.existsSync(to) && args.overwrite !== true) throw new Error(`${to} already exists. Pass overwrite: true to replace it.`)
          const half = `${to}.${process.pid}.part`
          await fs.promises.writeFile(half, reply.file.data)
          await fs.promises.rename(half, to)
          out.result = { ...out.result, path: to, bytes: reply.file.data.byteLength }
        }
        return out
      } catch (e) {
        return { error: e.message }
      }
    },
  }
}

/** Opens the door for assistants while the app is open. Only programs of the same user can use it. */
export function serve(runner) {
  const server = net.createServer((socket) => {
    socket.on('error', () => undefined)
    readline.createInterface({ input: socket }).on('line', async (line) => {
      let id
      try {
        const m = JSON.parse(line)
        id = m.id
        const reply = m.do === 'tools' ? { result: await runner.tools() } : m.do === 'hello' ? await runner.hello() : await runner.run(m.name, m.args)
        socket.write(`${JSON.stringify({ id, ...reply })}\n`)
      } catch (e) {
        socket.write(`${JSON.stringify({ id, error: e.message })}\n`)
      }
    })
  })
  server.on('error', (e) => console.error('AI assistants cannot connect:', e.message))
  // Left over from a crash; a running app holds the single-instance lock, so this one is ours to replace.
  fs.rmSync(SOCKET, { force: true })
  const mask = process.umask(0o177)
  server.listen(SOCKET)
  process.umask(mask)
  process.on('exit', () => fs.rmSync(SOCKET, { force: true }))
}

let open
/** The app window that is already open, or nothing. */
export async function connect() {
  if (open) return open
  const socket = net.connect(SOCKET)
  if (!(await new Promise((done) => socket.once('connect', () => done(true)).once('error', () => done(false))))) return undefined
  const waiting = new Map()
  let count = 0
  readline.createInterface({ input: socket }).on('line', (line) => {
    const { id, ...reply } = JSON.parse(line)
    waiting.get(id)?.(reply)
    waiting.delete(id)
  })
  socket.on('error', () => undefined).on('close', () => {
    open = undefined
    for (const done of waiting.values()) done({ error: 'The Neko Animation window was closed.' })
  })
  const send = (m) => new Promise((done) => {
    waiting.set(++count, done)
    socket.write(`${JSON.stringify({ id: count, ...m })}\n`)
  })
  open = { shared: true, tools: async () => (await send({ do: 'tools' })).result, run: (name, args) => send({ do: 'run', name, args: { ...args, ...(typeof args?.path === 'string' ? { path: full(args.path) } : {}), ...(Array.isArray(args?.paths) ? { paths: args.paths.map((p) => (typeof p === 'string' ? full(p) : p)) } : {}) } }) }
  await send({ do: 'hello' })
  return open
}

/** `--call picture '{"frames":[0,10]}'` */
export function readCall([name, json]) {
  if (!name) throw new Error('Say which command, like: --call status')
  if (!json) return [name, {}]
  try {
    return [name, JSON.parse(json)]
  } catch {
    throw new Error(`The part after ${name} has to be JSON, like '{"frame": 10}'.`)
  }
}

const HOW = `Neko Animation makes animations for rigged 3D characters. Start with status. A good order:
1. open the model, then animation {action: "new", name, length, fps}.
2. pin the feet that stay on the floor, using "at" for a wider stance, and only then lower or move the body.
3. Block the main poses with batch (move for the hips, turn for spine and head, reach for hands and feet with bend for elbows and knees, hand for fingers, face for expressions).
   Or pose from pictures: put each on its frame with reference, read the joints off the grid, give them to pose_from, look with compare, then set the hands with hand.
   Or import ready-made animations from other files onto the open character, and put a sword or other model in a hand with prop.
4. For a loop, copy frame 0 to the last frame with pose.
5. Look with picture, measure with check, fix, and look again. Do not call it finished before you have looked.
6. save the project so a person can keep editing it, and export the finished file.
Places are [left, up, forward] in metres from the character's own point of view. Angles are degrees from the resting pose.`

/** MCP over stdin and stdout, one JSON message on each line. */
export function speakMcp(target, version) {
  const say = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
  const input = readline.createInterface({ input: process.stdin })
  input.on('close', () => process.exit(0))
  input.on('line', async (line) => {
    if (!line.trim()) return
    let m
    try { m = JSON.parse(line) } catch { return say({ id: null, error: { code: -32700, message: 'Not JSON.' } }) }
    if (m.id === undefined) return
    const answer = (result) => say({ id: m.id, result })
    try {
      if (m.method === 'initialize') return answer({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'neko-animation', version }, instructions: HOW })
      if (m.method === 'ping') return answer({})
      if (m.method === 'tools/list') return answer({ tools: (await (await target()).tools()).map(({ file, ...t }) => t) })
      if (m.method === 'tools/call') {
        const t = await target()
        const reply = await t.run(m.params.name, m.params.arguments)
        if (reply.error) return answer({ isError: true, content: [{ type: 'text', text: reply.error }] })
        const result = m.params.name === 'status' ? { ...reply.result, window: t.shared ? 'the one the person has open' : 'a hidden one' } : reply.result
        return answer({ content: [{ type: 'text', text: JSON.stringify(result) }, ...(reply.picture ? [{ type: 'image', data: reply.picture, mimeType: 'image/png' }] : [])] })
      }
      say({ id: m.id, error: { code: -32601, message: `Unknown method ${m.method}.` } })
    } catch (e) {
      say({ id: m.id, error: { code: -32603, message: e.message } })
    }
  })
}
