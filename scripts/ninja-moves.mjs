// Makes the animations of the ninja that comes with the app (public/characters/ninja.json), only with
// commands an assistant has too. Every pose here is our own. Run it after `npm run build`:
//   node scripts/ninja-moves.mjs [folder for pictures] [names of moves to picture]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { strFromU8, unzipSync } from 'fflate'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ninja-moves-'))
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

// Places are [left, up, forward] in metres, as she sees them.
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const unit = (a) => a.map((x) => x / Math.hypot(...a))
/** Turns the right hand so that the blade points one way and its edge another. */
const blade = (frame, way, edge) => ({ do: 'hand', frame, side: 'right', shape: 'Grip', point: cross(cross(unit(way), edge), unit(way)), palm: cross(unit(way), edge) })
const SOLE = 0.095
/** How high the ankle is when the foot tips and the toes or the heel still touch the floor. */
const ankle = (pitch) => { const a = (Math.abs(pitch) * Math.PI) / 180; return SOLE * Math.cos(a) + (pitch > 0 ? 0.135 : 0.07) * Math.sin(a) }

/** One key pose. Angles are degrees; whatever is left out goes to its resting angle. */
function pose(frame, p) {
  const steps = [
    { do: 'move', frame, to: p.hips },
    { do: 'turn', frame, bones: { hips: p.turn ?? {}, spine1: p.waist ?? {}, spine3: p.chest ?? {}, neck: {}, head: p.head ?? {} } },
  ]
  for (const side of ['left', 'right']) {
    const [foot, hand] = [p[`${side}Foot`], p[`${side}Hand`]]
    const out = side === 'left' ? 1 : -1
    steps.push({ do: 'reach', frame, limb: `${side}-foot`, to: foot.at, angle: { pitch: foot.pitch ?? 0, yaw: foot.yaw ?? 0 }, bend: foot.bend ?? [out * 0.15, 0, 1] })
    steps.push({ do: 'reach', frame, limb: `${side}-hand`, to: hand.at, bend: hand.bend ?? [out * 0.6, -0.5, -0.7] })
    if (hand.blade) steps.push(blade(frame, hand.blade, hand.edge))
    else steps.push({ do: 'hand', frame, side, shape: hand.shape ?? 'Relaxed', ...(hand.point ? { point: hand.point, palm: hand.palm } : {}) })
  }
  return steps
}
const change = (p, by) => ({ ...p, ...by })

const LOW = { at: [-0.34, 0.94, 0.1], blade: [0.12, -0.3, 1], edge: [0, -1, -0.3], bend: [-0.8, 0.2, -0.58] }
const READY = {
  hips: [0, 0.87, 0], turn: { yaw: -14 }, waist: { pitch: 6 }, chest: { pitch: 4, yaw: -6 }, head: { pitch: 2, yaw: 2 },
  leftFoot: { at: [0.13, SOLE, 0.2], yaw: 6 }, rightFoot: { at: [-0.15, SOLE, -0.2], yaw: -32, bend: [-0.45, 0, 1] },
  leftHand: { at: [0.17, 1.14, 0.34], point: [-0.25, 0.8, 0.55], palm: [-0.9, -0.1, -0.2], bend: [-0.08, -0.85, -0.53] }, rightHand: LOW,
}
const STAND = {
  hips: [0, 0.94, 0], leftFoot: { at: [0.1, SOLE, 0], yaw: 6 }, rightFoot: { at: [-0.1, SOLE, 0], yaw: -6 },
  leftHand: { at: [0.27, 0.87, 0.04], point: [0.06, -1, 0.12], palm: [-1, 0, -0.1] }, rightHand: { at: [-0.27, 0.87, 0.04], point: [-0.06, -1, 0.12], palm: [1, 0, -0.1] },
}
const up = (p, [x, y, z]) => ({ ...p, at: [p.at[0] + x, p.at[1] + y, p.at[2] + z] })

const moves = {
  Idle: { length: 80, loop: true, steps: () => [
    ...pose(0, READY),
    ...pose(40, change(READY, { hips: [0.006, 0.855, 0.004], chest: { pitch: 7, yaw: -5 }, head: { pitch: 0, yaw: 2 }, leftHand: up(READY.leftHand, [0, -0.02, 0.005]), rightHand: up(LOW, [0, -0.022, 0.004]) })),
    { do: 'pose', action: 'copy', frame: 0, to: [80] },
    ...[54, 60].map((frame) => ({ do: 'face', frame, shapes: { blink: 0 } })), { do: 'face', frame: 57, shapes: { blink: 1 } },
  ], pins: [['left-foot', 0], ['right-foot', 0]] },
  Walk: { length: 32, loop: true, steps: () => gait({ length: 32, step: 0.3, height: 0.925, bob: 0.018, lift: 0.1, lean: 3, sway: 0.022, arm: 0.17, hand: 0.93 }) },
  Run: { length: 18, loop: true, steps: () => run(18) },
  Slash: { length: 50, loop: false, steps: () => {
    // 1. Coiled wind-up: deep load, blade raised high over right shoulder, left open tegatana guard centered in front.
    const wind = {
      hips: [-0.04, 0.78, -0.14], turn: { yaw: -42, pitch: 8 }, waist: { yaw: -12, pitch: 6 }, chest: { yaw: -16, pitch: 4 }, head: { yaw: 42, pitch: -8 },
      leftFoot: { at: [0.13, SOLE, 0.2], yaw: 6 }, rightFoot: { at: [-0.15, SOLE, -0.2], yaw: -32, bend: [-0.45, 0, 1] },
      leftHand: { at: [0.14, 1.12, 0.36], shape: 'Open', point: [-0.25, 0.45, 0.86], palm: [-0.85, -0.25, -0.45], bend: [0.35, -0.82, -0.45] },
      rightHand: { at: [-0.32, 1.48, -0.16], blade: [0.24, 0.68, -0.69], edge: [0.14, 0.72, 0.68], bend: [-0.95, 0.15, -0.26] },
    }
    // 2. Explosive mid-cut: driving forward into the diagonal slash as the off-hand snaps back toward the hip.
    const cut = {
      hips: [0.02, 0.74, 0.24], turn: { yaw: 12, pitch: 12 }, waist: { pitch: 10, yaw: 8 }, chest: { pitch: 8, yaw: 10 }, head: { yaw: -12, pitch: -10 },
      leftFoot: { at: [0.13, SOLE, 0.2], yaw: 6 }, rightFoot: { at: [-0.14, SOLE + 0.1, 0.56], yaw: -8, pitch: -6 },
      leftHand: { at: [0.28, 0.94, 0.16], shape: 'Fist', point: [-0.15, -0.1, 0.98], palm: [-0.2, 0.96, 0.12], bend: [0.4, -0.35, -0.85] },
      rightHand: { at: [-0.04, 1.22, 0.74], blade: [0.08, 0.74, 0.67], edge: [0.55, -0.52, 0.65], bend: [-0.78, -0.58, 0.22] },
    }
    // 3. Sharp zanshin follow-through: deep forward lunge, blade swept wide & low across, left fist tight at the red sash.
    const end = {
      hips: [0.03, 0.69, 0.39], turn: { yaw: 38, pitch: 14 }, waist: { pitch: 12, yaw: 12 }, chest: { pitch: 10, yaw: 14 }, head: { pitch: -14, yaw: -38 },
      leftFoot: READY.leftFoot, rightFoot: { at: [-0.13, SOLE, 0.78], yaw: -6 },
      leftHand: { at: [0.26, 0.78, 0.24], shape: 'Fist', point: [-0.3, -0.18, 0.94], palm: [-0.15, 0.97, 0.16], bend: [0.42, -0.55, -0.72] },
      rightHand: { at: [0.34, 0.77, 0.72], blade: [0.92, -0.18, 0.35], edge: [0.22, -0.54, -0.81], bend: [-0.62, -0.32, 0.71] },
    }
    return [
      ...pose(0, READY),
      ...pose(10, wind),
      ...pose(14, cut),
      ...pose(17, end),
      ...pose(28, change(end, { hips: [0.03, 0.682, 0.395], rightHand: up(end.rightHand, [0.015, -0.01, 0.01]) })),
      ...pose(36, change(READY, {
        hips: [0.01, 0.82, 0.18],
        rightFoot: { at: [-0.16, SOLE + 0.09, 0.26], yaw: -20, pitch: 6 },
        leftHand: { at: [0.2, 1.06, 0.32], shape: 'Relaxed', point: [-0.2, 0.65, 0.73], palm: [-0.88, -0.15, -0.25], bend: [0.05, -0.85, -0.52] },
        rightHand: { at: [-0.28, 0.95, 0.22], blade: [0.02, -0.21, 0.98], edge: [0, -1, -0.21], bend: [-0.55, -0.65, -0.52] },
      })),
      { do: 'pose', action: 'copy', frame: 0, to: [43, 50] },
      // Lift the stepping foot cleanly before moving so it never slides on the floor.
      ...[[11, 0.07, -0.14], [16, 0.04, 0.76], [29, 0.06, 0.76], [42, 0.04, -0.17]].map(([frame, y, z]) => ({ do: 'reach', frame, limb: 'right-foot', to: [-0.14, SOLE + y, z] })),
      { do: 'tween', frame: 5, ease: 'out' }, { do: 'tween', frame: 12, ease: 'in' }, { do: 'tween', frame: 15, ease: 'out' }, { do: 'tween', frame: 22, ease: 'smooth' },
    ]
  }, pins: [['left-foot', 0], ['right-foot', 0, 10], ['right-foot', 17, 28], ['right-foot', 43]] },
  Backflip: { length: 48, loop: false, steps: () => {
    const crouch = change(READY, { hips: [0, 0.57, -0.12], waist: { pitch: 27 }, chest: { pitch: 16 }, head: { pitch: -14 }, leftHand: { at: [0.38, 0.66, -0.36], point: [0.64, -0.73, -0.25], palm: [-0.76, -0.59, -0.26], bend: [0.84, 0.53, 0.1] }, rightHand: { at: [-0.44, 0.74, -0.32], blade: [-0.25, 0.17, -0.95], edge: [-0.89, 0.35, 0.3], bend: [0.68, -0.73, 0] } })
    const launch = { hips: [0, 0.99, -0.02], waist: { pitch: -6 }, chest: { pitch: -8 }, head: { pitch: -12 }, leftFoot: { at: [0.12, 0.17, 0], pitch: 40 }, rightFoot: { at: [-0.13, 0.15, -0.06], pitch: 40 },
      leftHand: { at: [0.3, 1.72, 0.12], bend: [1, 0, -0.2] }, rightHand: { at: [-0.34, 1.68, 0.1], blade: [0, 1, -0.05], edge: [0, 0.05, 1], bend: [-0.86, -0.43, -0.25] } }
    const tuck = { hips: [0, 0.98, 0], turn: { pitch: 4 }, waist: { pitch: 26 }, chest: { pitch: 22 }, head: { pitch: 26 }, leftFoot: { at: [0.12, 0.66, 0.14], pitch: 45 }, rightFoot: { at: [-0.12, 0.62, 0.1], pitch: 45 },
      leftHand: { at: [0.25, 0.8, 0.42] }, rightHand: { at: [-0.5, 1.02, 0.16], blade: [-1, 0.1, -0.25], edge: [0, -1, 0], bend: [0, -0.3, -0.95] } }
    const land = change(READY, { hips: [0, 0.51, -0.16], waist: { pitch: 34 }, chest: { pitch: 18 }, head: { pitch: -24 }, leftHand: { at: [0.3, 0.42, 0.42], point: [0, -0.4, 1], palm: [0, -1, -0.4] }, rightHand: { at: [-0.52, 0.92, -0.26], blade: [-0.98, -0.18, 0.06], edge: [-0.17, 0.7, -0.68], bend: [0.16, 0.98, -0.05] } })
    return [...pose(0, READY), ...pose(8, crouch), ...pose(12, launch), ...pose(20, tuck), ...pose(30, land), ...pose(35, change(land, { hips: [0, 0.53, -0.15] })), { do: 'pose', action: 'copy', frame: 0, to: [48] },
      { do: 'tween', frame: 10, ease: 'in' }, { do: 'spin', kind: 'backflip', from: 12, to: 30, hop: 0.75, softness: 0.25, travel: [0, 0, -1.1] }]
  }, pins: [['left-foot', 30], ['right-foot', 30], ['left-foot', 0, 11], ['right-foot', 0, 11]] },
  'Count to five': { length: 80, loop: false, noSword: true, steps: () => {
    const show = change(STAND, { head: { yaw: 10 }, leftHand: { at: [0.27, 1.4, 0.26], shape: 'Fist', point: [0, 1, 0.05], palm: [0, 0, 1], bend: [0.8, -1, -0.1] } })
    const fingers = ['index', 'middle', 'ring', 'little', 'thumb']
    return [...pose(0, STAND), ...pose(10, show), ...fingers.flatMap((f, k) => [
      { do: 'pose', action: 'copy', frame: 10 + k * 10, to: [16 + k * 10, 20 + k * 10] },
      { do: 'hand', frame: 20 + k * 10, side: 'left', fingers: Object.fromEntries(fingers.slice(0, k + 1).map((x) => [x, 0])), ...(k === 4 ? { spread: 0.9 } : {}) }]),
      { do: 'face', frame: 50, shapes: { smile: 0 } }, { do: 'face', frame: 60, shapes: { smile: 0.8 } }, { do: 'pose', action: 'copy', frame: 60, to: [68] }, { do: 'pose', action: 'copy', frame: 0, to: [80] }]
  }, pins: [['left-foot', 0], ['right-foot', 0]] },
  Greeting: { length: 80, loop: false, noSword: true, steps: () => {
    const palms = (y, z, tip = 0.15) => ({ leftHand: { at: [0.022, y, z], shape: 'Open', point: [0, 1, tip], palm: [-1, 0, 0], bend: [1, -0.6, 0] }, rightHand: { at: [-0.022, y, z], shape: 'Open', point: [0, 1, tip], palm: [1, 0, 0], bend: [-1, -0.6, 0] } })
    const together = change(STAND, palms(1.23, 0.27))
    const bow = change(STAND, { hips: [0, 0.93, -0.09], turn: { pitch: 20 }, waist: { pitch: 10 }, chest: { pitch: 6 }, head: { pitch: 14 }, ...palms(1.15, 0.42, 0.4) })
    return [...pose(0, STAND), ...pose(18, together), ...pose(26, together), ...pose(42, bow), ...pose(50, bow), ...pose(64, together), { do: 'pose', action: 'copy', frame: 0, to: [80] },
      ...[[26, 0], [40, 1], [52, 1], [62, 0]].map(([frame, blink]) => ({ do: 'face', frame, shapes: { blink } }))]
  }, pins: [['left-foot', 0], ['right-foot', 0]] },
}

/** Walking on the spot: the floor moves under her, so a foot that stands goes evenly back. */
function gait({ length, step, height, bob, lift, lean, sway, arm, hand }) {
  const out = []
  const stands = 0.6 // part of the round that one foot is on the ground
  const foot = (u, side) => {
    const w = ((u % 1) + 1) % 1
    const x = side * 0.08
    if (w < stands) {
      const k = w / stands
      const roll = Math.max(0, (k - 0.6) / 0.4)
      const pitch = k < 0.18 ? -18 * (1 - k / 0.18) : 42 * roll ** 1.5
      return { at: [x, ankle(pitch), step - 2 * step * k], pitch }
    }
    const k = (w - stands) / (1 - stands)
    const soft = k * k * (3 - 2 * k)
    const pitch = 42 * (1 - k) - 18 * k
    return { at: [x, ankle(pitch) + lift * Math.sin(Math.PI * k) * 0.8, -step + 2 * step * soft], pitch }
  }
  for (let f = 0; f < length; f += 2) {
    const u = f / length
    const swing = Math.cos(2 * Math.PI * u) // 1 when the left foot lands in front
    const out1 = { hips: [sway * Math.sin(2 * Math.PI * (u + 0.02)), height - bob * Math.cos(4 * Math.PI * (u - 0.03)), 0], turn: { yaw: -7 * swing, pitch: lean * 0.4 }, waist: { pitch: lean * 0.3, yaw: 5 * swing }, chest: { pitch: lean * 0.3, yaw: 8 * swing }, head: { pitch: -lean * 0.7, yaw: -5 * swing },
      leftFoot: foot(u, 1), rightFoot: foot(u + 0.5, -1),
      leftHand: { at: [0.27, hand - 0.03 * swing, 0.06 - arm * swing], shape: 'Relaxed', bend: [0.35, -0.3, -1] },
      rightHand: { at: [-0.3, hand - 0.02 + 0.02 * swing, 0.02 + arm * 0.6 * swing], blade: [-0.05, -0.45, 1], edge: [0, -1, -0.45], bend: [-0.87, 0.17, -0.47] } }
    out.push(...pose(f, out1))
  }
  return [...out, { do: 'pose', action: 'copy', frame: 0, to: [length] }]
}

/** A ninja's run, on the spot: low, a forearm before the face, the sword trailing. One round of a foot, from landing to landing: [part of the round, height, forward, tilt]. */
function run(length) {
  const OFF = 0.32 // the foot leaves the ground here; both feet are in the air until the other lands at 0.5
  const [LAND, PUSH] = [0.21, -0.4]
  const path = [
    [0, SOLE, LAND, 0], [OFF, ankle(48), PUSH, 48],
    [0.43, 0.41, -0.54, 84], // the heel snaps up behind
    [0.56, 0.52, -0.26, 72], // and passes under the seat
    [0.7, 0.47, 0.15, 30], // the knee drives up
    [0.84, 0.33, 0.38, 2], // the shin swings out
    [0.94, 0.17, 0.33, -4], // and the foot comes back to meet the ground
    [1, SOLE, LAND, 0],
  ]
  const slope = (i, c) => {
    if (i <= 1 || i === path.length - 1) return c === 2 ? (PUSH - LAND) / OFF : i === 1 ? [0, 2.4, 0, 330][c] : 0
    return (path[i + 1][c] - path[i - 1][c]) / (path[i + 1][0] - path[i - 1][0])
  }
  const foot = (u, side) => {
    const w = ((u % 1) + 1) % 1
    if (w < OFF) { // on the ground: evenly back, then up on the toes
      const pitch = 48 * Math.max(0, (w / OFF - 0.45) / 0.55) ** 1.6
      return { at: [side * 0.06, ankle(pitch), LAND + ((PUSH - LAND) * w) / OFF], pitch }
    }
    const i = path.findLastIndex((p) => p[0] <= w)
    const [a, b] = [path[i], path[i + 1]]
    const [d, t] = [b[0] - a[0], (w - a[0]) / (b[0] - a[0])]
    const [y, z, pitch] = [1, 2, 3].map((c) => (2 * t ** 3 - 3 * t ** 2 + 1) * a[c] + (t ** 3 - 2 * t ** 2 + t) * d * slope(i, c) + (3 * t ** 2 - 2 * t ** 3) * b[c] + (t ** 3 - t ** 2) * d * slope(i + 1, c))
    return { at: [side * 0.06, y, z], pitch }
  }
  const out = []
  for (let f = 0; f < length; f++) {
    const u = f / length
    const s = Math.cos(2 * Math.PI * (u + 0.1)) // 1: left leg in front
    const bounce = (late) => Math.cos(4 * Math.PI * (u - 0.14 - late))
    out.push(...pose(f, {
      // Lowest over the standing foot, highest between two steps.
      hips: [0.012 * Math.sin(2 * Math.PI * (u + 0.07)), 0.835 - 0.03 * bounce(0), -0.06],
      // Bent far forward, eyes ahead. The shoulders stay quiet, only the hips work.
      turn: { pitch: 24, yaw: -9 * s }, waist: { pitch: 17, yaw: 6 * s }, chest: { pitch: 15 - 2 * bounce(0.04), yaw: 7 * s - 6 }, head: { pitch: -38, yaw: -4 * s + 6 },
      leftFoot: foot(u, 1), rightFoot: foot(u + 0.5, -1),
      // One forearm guards the chin, eyes free.
      leftHand: { at: [0.03 + 0.01 * s, 1.145 - 0.022 * bounce(0.05), 0.6], shape: 'Relaxed', point: [-1, 0.12, 0.05], palm: [0.1, -0.35, -1], bend: [1, -0.1, 0.35] },
      // The sword arm hangs loose behind and follows a little late.
      rightHand: { at: [-0.42 - 0.02 * s, 0.975 - 0.035 * bounce(0.1), -0.2 + 0.03 * s], blade: [-0.88 - 0.04 * s, 0.18 + 0.05 * bounce(0.16), -0.42], edge: [0.2, -0.72, -0.66], bend: [0.3, 0.72, -0.62] },
    }))
  }
  return [...out, { do: 'pose', action: 'copy', frame: 0, to: [length] }]
}

try {
  await use('open', { path: path.join(root, 'public/characters/ninja.glb') })
  await use('prop', { action: 'add' })
  let first = true
  for (const [name, m] of Object.entries(moves)) {
    await use('animation', { action: first ? 'change' : 'new', name, length: m.length, fps: 30, loop: m.loop })
    first = false
    const steps = m.steps()
    for (let k = 0; k < steps.length; k += 60) await use('batch', { steps: steps.slice(k, k + 60) })
    for (const [limb, from, to] of m.pins ?? []) await use('pin', { limb, from, ...(to ? { to } : {}) })
    if (m.noSword) await use('prop', { action: 'leave', bone: 'none' })
    const c = await use('check')
    console.log(name, c.ok ? 'ok' : JSON.stringify(c.findings))
    if (pictures && (!only.length || only.includes(name))) {
      const N = process.env.SHOTS ? Number(process.env.SHOTS) : 10
      await use('picture', { frames: Array.from({ length: N }, (_, k) => Math.round((k * m.length) / (N - 1))), from: ['front', 'left', 'three-quarter'], size: 260, path: path.resolve(pictures, `${name.replace(/ /g, '-')}.png`), overwrite: true })
    }
  }
  await use('animation', { action: 'open', name: 'Idle' })
  const project = path.join(tmp, 'ninja.nekoanim')
  await use('save', { path: project })
  const { format, version, model, ...state } = JSON.parse(strFromU8(unzipSync(fs.readFileSync(project))['project.json']))
  const short = (_, v) => (typeof v === 'number' ? Math.round(v * 1e5) / 1e5 : v)
  fs.writeFileSync(path.join(root, 'public/characters/ninja.json'), `${JSON.stringify(state, short)}\n`)
  console.log('saved', fs.statSync(path.join(root, 'public/characters/ninja.json')).size, 'bytes')
} finally {
  app.stdin.end()
}
