// Makes the animations of the jack-o'-lantern that comes with the app (public/characters/pumpkin.json), only with
// commands an assistant has too: a few keys, and springs that do the rest. Run it after `npm run build`:
//   node scripts/pumpkin-moves.mjs [folder for pictures] [names of moves to picture]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { strFromU8, unzipSync } from 'fflate'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pumpkin-moves-'))
const [pictures, ...only] = process.argv.slice(2)
const app = spawn(path.join(root, 'node_modules/.bin/electron'), ['--ozone-platform=headless', root, '--mcp'], { env: { ...process.env, XDG_RUNTIME_DIR: tmp, DISPLAY: '', WAYLAND_DISPLAY: '' }, stdio: ['pipe', 'pipe', 'ignore'] })
const waiting = new Map()
let n = 0
readline.createInterface({ input: app.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m) })
const use = async (name, args = {}) => {
  const m = await new Promise((r) => { waiting.set(++n, r); app.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method: 'tools/call', params: { name, arguments: args } })}\n`) })
  if (!m.result || m.result.isError) throw new Error(`${name}: ${m.result?.content[0].text ?? JSON.stringify(m.error)}`)
  return JSON.parse(m.result.content[0].text)
}

// ---------- the springs, the same in every animation ----------

const springs = [
  { bone: 'Pumpkin', swings: 'place', speed: 2.3, bounce: 0.5 },
  { bone: 'Sway', swings: 'angle', speed: 1.8, bounce: 0.5 },
  { bone: 'Lid', swings: 'angle', speed: 2.8, bounce: 0.34, amount: 0.55 },
  { bone: 'Left ear', swings: 'angle', speed: 3.6, bounce: 0.5, amount: 1.5 },
  { bone: 'Right ear', swings: 'angle', speed: 3.3, bounce: 0.5, amount: 1.5 },
  { bone: 'Stem', swings: 'angle', speed: 5, bounce: 0.5, amount: 1.5 },
  { bone: 'Leaf', swings: 'angle', speed: 2.9, bounce: 0.5, amount: 0.35 },
]

// ---------- few keys ----------

/** Height of the pumpkin above the foot of its coil: squeezed in the box, and resting on the coil. */
const [IN, OUT] = [0.054, 0.442]
const SMALL = 0.68
/** As high as it comes when it only lifts the lid. */
const PEEP = 0.222
/** The model is made with its lid open. This much further forward it is shut, and this far back it would touch the box. */
const [SHUT, BACK] = [139, -44]

const ease = (frame, bone, kind) => ({ do: 'keys', action: 'ease', frames: [frame, frame], bones: [bone], ease: kind })
/** Where the pumpkin is, how big, and how the key before it leads there. */
const head = (frame, y, how) => [{ do: 'move', frame, bone: 'Pumpkin', from: 'rest', by: [0, y - OUT, 0] }, ...(how ? [ease(frame, 'Pumpkin', how)] : [])]
const grow = (frame, to) => ({ do: 'size', frame, bone: 'Pumpkin', to })
const lid = (frame, open, how) => [{ do: 'turn', frame, bones: { Lid: { pitch: SHUT - open } } }, ...(how ? [ease(frame, 'Lid', how)] : [])]
const turn = (frame, bone, angle) => ({ do: 'turn', frame, bones: { [bone]: angle } })
/** The box tips over an edge, so it has to come up by as much as its corners would go into the ground. */
const box = (frame, { roll = 0, pitch = 0, hop = 0 } = {}) => [
  { do: 'move', frame, bone: 'Box', to: [0, hop + 0.166 * (Math.sin((Math.abs(roll) * Math.PI) / 180) + Math.sin((Math.abs(pitch) * Math.PI) / 180)), 0] },
  turn(frame, 'Box', { roll, pitch }),
]
const shut = (frame) => [...head(frame, IN), grow(frame, SMALL), ...lid(frame, 0)]

/** A key for everything that moves in any of them, so that a game never keeps something from the animation before. */
const STILL = [...head(0, OUT), grow(0, 1), ...lid(0, SHUT), ...box(0), ...['Crank', 'Sway', 'Pumpkin', 'Stem', 'Leaf', 'Left ear', 'Right ear'].map((bone) => turn(0, bone, {}))]

const moves = {
  // Everything is in keys here: a spring would push the pumpkin through the lid.
  Shake: { length: 172, loop: true, off: ['Pumpkin', 'Sway', 'Lid'], steps: () => [
    ...shut(0), ...[0, 172].flatMap((f) => [...box(f), turn(f, 'Crank', {}), turn(f, 'Pumpkin', {})]),
    // It trembles, and the lid rattles along.
    ...[[6, 1.4], [10, -1.6], [14, 1.8], [18, -1.8], [22, 1.2], [26, 0]].flatMap(([f, roll]) => box(f, { roll })),
    ...[[6, 0], [9, 3.5], [12, 0], [15, 5], [18, 0], [21, 3], [24, 0]].flatMap(([f, open]) => lid(f, open)),
    turn(8, 'Crank', {}), turn(12, 'Crank', { pitch: 32 }), turn(20, 'Crank', { pitch: -6 }), turn(26, 'Crank', {}),
    // Two little hops.
    ...box(36), ...box(41, { hop: 0.022, roll: -2.5 }), ...box(46), ...box(51, { hop: 0.03, roll: 3 }), ...box(57), ...box(60, { roll: -1 }), ...box(63),
    ...lid(40, 0), ...lid(44, 7), ...lid(47, 0), ...lid(50, 0), ...lid(54, 9), ...lid(58, 0), ...lid(61, 2.5), ...lid(64, 0),
    turn(44, 'Crank', {}), turn(51, 'Crank', { pitch: 75 }), turn(60, 'Crank', { pitch: -10 }), turn(66, 'Crank', {}),
    // Then it lifts the lid and has a look around.
    ...head(74, IN), ...head(78, IN - 0.008), ...head(87, PEEP), ...head(112, PEEP), ...head(119, IN - 0.008), ...head(125, IN), ...head(172, IN),
    ...lid(77, 0), ...lid(87, 60), ...lid(112, 59), ...lid(120, 0, 'in'), ...lid(124, 8), ...lid(128, 0), ...lid(172, 0),
    turn(85, 'Pumpkin', {}), turn(93, 'Pumpkin', { yaw: 16 }), turn(99, 'Pumpkin', { yaw: 16 }), turn(106, 'Pumpkin', { yaw: -16 }), turn(111, 'Pumpkin', { yaw: -16 }), turn(117, 'Pumpkin', {}),
    ...box(117), ...box(122, { pitch: -1.5 }), ...box(127), grow(172, SMALL),
  ] },
  Pop: { length: 185, loop: false, steps: () => [
    ...shut(0),
    // A short duck, then the lid goes first and the pumpkin comes after it.
    ...head(9, IN - 0.012), ...lid(9, 0, 'linear'), ...lid(13, SHUT),
    ...head(13, IN - 0.012, 'linear'), ...head(18, OUT),
    // It grows once it is through the opening, and before its coil shows.
    grow(17, SMALL), grow(19, 1),
    // A straight push would not make it sway.
    turn(16, 'Sway', {}), turn(21, 'Sway', { roll: 9, pitch: 4 }), turn(28, 'Sway', {}),
    ...box(13), ...box(19, { hop: 0.016 }), ...box(25),
  ] },
  Bounce: { length: 168, loop: true, steps: () => [
    ...[0, 168].flatMap((f) => [...head(f, OUT), turn(f, 'Sway', {}), ...box(f)]),
    ...[[0, 1], [50, -1]].flatMap(([f, side]) => [
      ...head(f, OUT), ...head(f + 9, OUT - 0.055), ...head(f + 15, OUT + 0.035), ...head(f + 22, OUT),
      turn(f, 'Sway', {}), turn(f + 9, 'Sway', { roll: -3 * side }), turn(f + 17, 'Sway', { roll: 4 * side }), turn(f + 26, 'Sway', {}),
      ...box(f + 11), ...box(f + 17, { hop: 0.01 }), ...box(f + 23),
    ]),
  ] },
  // The pumpkin and the lid would swing through each other, so these two are in keys as well.
  Hide: { length: 105, loop: false, off: ['Pumpkin', 'Sway', 'Lid'], steps: () => [
    ...head(0, OUT), grow(0, 1), ...lid(0, SHUT),
    ...head(11, OUT + 0.035), ...head(14, OUT + 0.035, 'in'), ...head(24, IN - 0.01), ...head(30, IN + 0.004), ...head(36, IN),
    grow(22, 1), grow(23, 0.77), grow(24, SMALL),
    ...lid(22, SHUT, 'in'), ...lid(40, 0), ...lid(46, 11), ...lid(52, 0), ...lid(55, 2.5), ...lid(58, 0),
  ] },
}

try {
  await use('open', { path: path.join(root, 'public/characters/pumpkin.glb'), discard: true })
  for (const s of springs) await use('spring', { action: 'add', ...s })
  await use('joint', { action: 'set', bone: 'Lid', kind: 'hinge', about: 'pitch', from: BACK, to: SHUT })
  let first = true
  for (const [name, m] of Object.entries(moves)) {
    await use('animation', { action: first ? 'change' : 'new', name, length: m.length, fps: 60, loop: m.loop })
    first = false
    await use('batch', { steps: [...STILL, ...m.steps()] })
    for (const bone of m.off ?? []) await use('spring', { action: 'change', bone, off: true })
  }
  await use('animation', { action: 'open', name: 'Pop' })

  const project = path.join(tmp, 'pumpkin.nekoanim')
  await use('save', { path: project, overwrite: true })
  const { model, ...state } = JSON.parse(strFromU8(unzipSync(fs.readFileSync(project))['project.json']))
  fs.writeFileSync(path.join(root, 'public/characters/pumpkin.json'), `${JSON.stringify(state)}\n`)

  if (pictures) {
    fs.mkdirSync(pictures, { recursive: true })
    for (const name of only.length ? only : Object.keys(moves)) {
      await use('animation', { action: 'open', name })
      for (let from = 0, k = 0; from < moves[name].length; from += 24, k++) {
        const frames = [0, 4, 8, 12, 16, 20].map((f) => Math.min(from + f, moves[name].length))
        await use('picture', { frames: [...new Set(frames)], path: path.join(pictures, `${name}-${k}.png`), overwrite: true })
      }
    }
  }
} finally {
  app.kill()
  fs.rmSync(tmp, { recursive: true, force: true })
}
