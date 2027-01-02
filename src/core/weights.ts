import { Vector3 } from 'three'
import { nowhere, Surface } from './nearest'
import { findStand, fitBody, withTwins, type Body, type Stance, type Stand } from './reference'
import type { Rig } from './rig'
import { fileWeights, makeNet, readSkin, Rooms, type MeshWeights, type Net, type Skin, type SkinWeights } from './skin'

/** What can be worked on alone. */
export const WEIGHT_PARTS = ['all', 'legs', 'arms', 'trunk'] as const
export type WeightPart = (typeof WEIGHT_PARTS)[number]
export interface WeightOptions {
  readonly part?: WeightPart
  /** Pieces that ride on one bone, like a knee guard, stay hard and hold the cloth under them. On by default. */
  readonly hard?: boolean
  /** How far weights are evened out, in centimetres on a grown person. */
  readonly even?: number
  /** Numbers of the meshes to work on. All by default. */
  readonly meshes?: readonly number[]
  /** With a part: what the rest of the body wears now, and keeps. Otherwise that is what the file says. */
  readonly onto?: SkinWeights
}

const LIMBS = [/^left:(upper|lower)Arm|^left:hand/, /^right:(upper|lower)Arm|^right:hand/, /^left:(upper|lower)Leg|^left:(foot|toes)/, /^right:(upper|lower)Leg|^right:(foot|toes)/, /head/]
const limbOf = (slot: string): number => LIMBS.findIndex((l) => l.test(slot))
/** How near the cloth has to lie to say how the body below it moves, in centimetres. */
const NEAR = 6
/** How far past its edge a hard piece still holds the cloth, in centimetres. */
const HOLD = 6
/** Helper bones hold what lies up to so many centimetres from the body, and nothing that hangs farther away than the second. */
const [LIES, HANGS] = [4, 9]
const LEGS = /upperLeg|lowerLeg|foot|toes/
const ARMS = /shoulder|upperArm|lowerArm|hand/
const smooth = (from: number, to: number, x: number): number => { const t = Math.max(0, Math.min(1, (x - from) / (to - from))); return t * t * (3 - 2 * t) }

/** Weights of every point for every joint that has any, one row for each point. */
interface Table { readonly nodes: readonly number[]; readonly column: ReadonlyMap<number, number>; readonly rows: Float32Array }

function readTable(rig: Rig, skin: Skin, more: readonly number[], given?: SkinWeights): Table {
  const mine = skin.meshes.map((m) => given?.get(m.index) ?? fileWeights(m.mesh))
  const used = new Set(more)
  skin.meshes.forEach(({ mesh }, k) => {
    const nodes = mesh.skeleton.bones.map((b) => rig.byObject.get(b))
    mine[k]!.amounts.forEach((w, i) => { const n = w > 0 ? nodes[mine[k]!.joints[i]!] : undefined; if (n !== undefined) used.add(n) })
  })
  const nodes = [...used].sort((a, b) => a - b)
  const column = new Map(nodes.map((n, c) => [n, c]))
  const wide = nodes.length
  const rows = new Float32Array((skin.points.length / 3) * wide)
  skin.meshes.forEach(({ mesh, start, count }, k) => {
    const columns = mesh.skeleton.bones.map((b) => column.get(rig.byObject.get(b) ?? -1))
    const { joints, amounts } = mine[k]!
    for (let i = 0; i < count; i++) for (let q = 0; q < 4; q++) {
      const c = columns[joints[i * 4 + q]!]
      if (c !== undefined) rows[skin.pointOf[start + i]! * wide + c]! += amounts[i * 4 + q]!
    }
  })
  unit(rows, wide)
  return { nodes, column, rows }
}
/** Makes every row add up to one. */
function unit(rows: Float32Array, wide: number): void {
  for (let i = 0; i < rows.length; i += wide) {
    let all = 0
    for (let c = 0; c < wide; c++) all += rows[i + c]!
    if (all > 0) for (let c = 0; c < wide; c++) rows[i + c]! /= all
  }
}

/** The joint a piece rides on, when all of it rides on that one alone; otherwise -1. */
function hardPieces(skin: Skin, { rows, nodes }: Table): Int32Array {
  const wide = nodes.length
  const out = new Int32Array(skin.pieces).fill(-2)
  const size = new Float64Array(skin.pieces)
  let all = 0
  skin.piece.forEach((p, i) => {
    size[p]! += skin.area[i]!
    all += skin.area[i]!
    if (out[p] === -1) return
    let best = 0
    for (let c = 1; c < wide; c++) if (rows[i * wide + c]! > rows[i * wide + best]!) best = c
    if (rows[i * wide + best]! < 0.97 || (out[p]! >= 0 && out[p] !== best)) out[p] = -1
    else out[p] = best
  })
  // Most of a body that hangs on a single joint is not armour, it has no weights yet.
  return out.map((c, p) => (size[p]! > 0.4 * all ? -1 : Math.max(-1, c)))
}

/** Ornaments: pieces that moved as one although they hang on several joints. Those that lie together and moved alike are one. */
function ornaments(skin: Skin, { rows, nodes }: Table, hard: Int32Array, near: number): number[][] {
  const wide = nodes.length
  const of: number[][] = Array.from({ length: skin.pieces }, () => [])
  skin.piece.forEach((p, i) => { if (hard[p]! < 0) of[p]!.push(i) })
  const alike = (i: number, j: number): boolean => { let d = 0; for (let c = 0; c < wide; c++) d += Math.abs(rows[i * wide + c]! - rows[j * wide + c]!); return d < 0.04 }
  const stiff = of.filter((points) => points.length && points.every((i) => alike(i, points[0]!)))
  const rooms = new Rooms(skin.points, near)
  const group = new Map<number, number[]>()
  for (const points of stiff) {
    let mine = points.slice()
    for (const i of points) rooms.around(skin.points[i * 3]!, skin.points[i * 3 + 1]!, skin.points[i * 3 + 2]!, (j, d) => {
      const other = group.get(skin.piece[j]!)
      if (d < near && other && other !== mine && alike(i, j)) { other.push(...mine); mine = other }
    })
    for (const i of mine) group.set(skin.piece[i]!, mine)
  }
  return [...new Set(group.values())]
}

/** The part of the body each of its points belongs to most. */
const mainSlots = (w: { readonly joints: Uint8Array; readonly amounts: Uint8Array }): Uint8Array => Uint8Array.from({ length: w.joints.length / 4 }, (_, i) => { let best = 0; for (let k = 1; k < 4; k++) if (w.amounts[i * 4 + k]! > w.amounts[i * 4 + best]!) best = k; return w.joints[i * 4 + best]! })

/** Pieces that hang down over the legs and go round neither of them alone, like skirts, coats and long sweaters. */
function skirts(body: Body, rig: Rig, skin: Skin, stand: Stand, surface: Surface): Uint8Array {
  const main = mainSlots(body.weights[`${stand.hang > 0.5 ? 'A' : 'T'}plain`])
  const limbs = (['left', 'right'] as const).flatMap((side) => [['upperLeg', 'lowerLeg'], ['lowerLeg', 'foot']].map(([a, b]) => {
    const [i, j] = [body.slots.indexOf(`${side}:${a}` as (typeof body.slots)[number]), body.slots.indexOf(`${side}:${b}` as (typeof body.slots)[number])]
    const from = stand.at[i]!
    const along = stand.at[j]!.clone().sub(from)
    const length = along.length()
    along.divideScalar(length)
    const across = rig.leftward.clone().addScaledVector(along, -rig.leftward.dot(along)).normalize()
    return { slot: i, from, along, across, deep: across.clone().cross(along), length }
  }))
  const STEPS = 12
  const ALL = 12
  /** Which ways round each limb a piece is seen, at each height. */
  const round = new Map<string, number>()
  const has = new Float64Array(skin.pieces)
  const near = nowhere()
  const p = new Vector3()
  const top = Math.max(...limbs.map((l) => l.from.y)) + 0.1 * stand.size
  for (let i = 0; i < skin.area.length; i++) {
    if (skin.points[i * 3 + 1]! > top) continue
    surface.nearest(skin.points[i * 3]!, skin.points[i * 3 + 1]!, skin.points[i * 3 + 2]!, near, skin.normals[i * 3]!, skin.normals[i * 3 + 1]!, skin.normals[i * 3 + 2]!, 0.03 * stand.size)
    if (near.face < 0) continue
    const slot = main[body.faces[near.face * 3 + (near.a > near.b ? (near.a > near.c ? 0 : 2) : near.b > near.c ? 1 : 2)]!]!
    const k = limbs.findIndex((l) => l.slot === slot)
    if (k < 0) continue
    const l = limbs[k]!
    p.fromArray(skin.points, i * 3).sub(l.from)
    const t = p.dot(l.along) / l.length
    if (t < 0 || t >= 1) continue
    has[skin.piece[i]!]! += skin.area[i]!
    const key = `${skin.piece[i]}:${k}:${Math.floor(t * STEPS)}`
    const turn = Math.floor(((Math.atan2(p.dot(l.deep), p.dot(l.across)) / (2 * Math.PI) + 1) % 1) * ALL)
    round.set(key, (round.get(key) ?? 0) | (1 << turn))
  }
  const closed = new Uint8Array(skin.pieces)
  for (const [key, bits] of round) { let n = 0; for (let b = 0; b < ALL; b++) n += (bits >> b) & 1; if (n >= 0.75 * ALL) closed[Number(key.split(':')[0])] = 1 }
  return Uint8Array.from(has, (a, q) => (a > 0 && !closed[q] ? 1 : 0))
}

/** The learned weights of the body as rows for this character's joints. */
function bodyRows(body: Body, stand: Stand, column: ReadonlyMap<number, number>, wide: number): Float32Array {
  const rows = new Float32Array(body.count * wide)
  const go = stand.go.map((share) => share.map(([n, w]) => [column.get(n)!, w] as const))
  for (const [stance, part] of [['T', 1 - stand.hang], ['A', stand.hang]] as const) {
    if (part <= 0) continue
    const w = body.weights[`${stance}${stand.kind}`]
    for (let i = 0; i < body.count; i++) for (let k = 0; k < 4; k++) {
      const a = (part * w.amounts[i * 4 + k]!) / 255
      if (a) for (const [c, s] of go[w.joints[i * 4 + k]!]!) rows[i * wide + c]! += a * s
    }
  }
  return rows
}

/** Solves (keep + pull) x = keep * wanted for every column: near the wanted values where they are sure, as even as possible elsewhere. */
function evenOut(rows: Float32Array, wide: number, columns: readonly number[], keep: Float64Array, net: Net, free: Uint8Array): void {
  // Only the free points and what ties them together.
  const points: number[] = []
  const place = new Int32Array(free.length).fill(-1)
  free.forEach((f, i) => { if (f) { place[i] = points.length; points.push(i) } })
  const n = points.length
  const start = new Int32Array(n + 1)
  const ties: number[] = []
  const pulls: number[] = []
  const hold = Float64Array.from(points, (i) => keep[i]!)
  const total = hold.slice()
  points.forEach((i, p) => {
    for (let k = net.start[i]!; k < net.start[i + 1]!; k++) {
      const q = place[net.to[k]!]!
      if (q < 0) continue
      ties.push(q); pulls.push(net.weight[k]!); total[p]! += net.weight[k]!
    }
    start[p + 1] = ties.length
  })
  const [to, pull] = [Int32Array.from(ties), Float64Array.from(pulls)]
  const [x, r, z, p, ap] = [0, 1, 2, 3, 4].map(() => new Float64Array(n)) as [Float64Array, Float64Array, Float64Array, Float64Array, Float64Array]
  const times = (v: Float64Array, out: Float64Array): void => {
    for (let i = 0; i < n; i++) {
      let s = total[i]! * v[i]!
      for (let k = start[i]!, end = start[i + 1]!; k < end; k++) s -= pull[k]! * v[to[k]!]!
      out[i] = s
    }
  }
  for (const c of columns) {
    let goal = 0
    for (let i = 0; i < n; i++) { const w = rows[points[i]! * wide + c]!; x[i] = w; goal += (hold[i]! * w) ** 2 / total[i]! }
    if (!goal) continue
    times(x, ap)
    let rz = 0
    for (let i = 0; i < n; i++) { r[i] = hold[i]! * x[i]! - ap[i]!; z[i] = p[i] = r[i]! / total[i]!; rz += r[i]! * z[i]! }
    for (let round = 0; round < 400 && rz > 1e-7 * goal; round++) {
      times(p, ap)
      let pap = 0
      for (let i = 0; i < n; i++) pap += p[i]! * ap[i]!
      if (!(pap > 0)) break
      const step = rz / pap
      let next = 0
      for (let i = 0; i < n; i++) { x[i]! += step * p[i]!; const q = (r[i]! -= step * ap[i]!); next += (z[i] = q / total[i]!) * q }
      const turn = next / rz
      rz = next
      for (let i = 0; i < n; i++) p[i] = z[i]! + turn * p[i]!
    }
    for (let i = 0; i < n; i++) rows[points[i]! * wide + c] = Math.max(0, x[i]!)
  }
}
/** Gives the joints of a body what the others leave: those keep exactly what they hold. */
function fill(rows: Float32Array, wide: number, ours: Uint8Array): void {
  for (let i = 0; i < rows.length; i += wide) {
    let [mine, rest] = [0, 1]
    for (let c = 0; c < wide; c++) if (ours[c]) mine += rows[i + c]!; else rest -= rows[i + c]!
    if (mine > 0) for (let c = 0; c < wide; c++) if (ours[c]) rows[i + c]! *= Math.max(0, rest) / mine
  }
}

/** The joint of the body that moves like each part of this character. */
function likeBody(rig: Rig, stand: Stand, nodes: readonly number[]): number[] {
  return nodes.map((n) => {
    for (let i = n; i >= 0; i = rig.nodes[i]!.parent) {
      let best = -1
      let most = 0
      stand.go.forEach((share, j) => { for (const [m, w] of share) if (m === i && w > most) { most = w; best = j } })
      if (best >= 0) return best
    }
    return 0
  })
}

const MOST = 4
const LEAST = 0.004
/** How far the joints of a body usually turn, in degrees. */
const TURNS: readonly (readonly [RegExp, number])[] = [[/lowerLeg|lowerArm/, 110], [/upperLeg|upperArm/, 80], [/hand|toes/, 45], [/foot/, 35], [/hips|neck|head/, 30], [/spine|shoulder/, 20]]
/** How far those turn about the bone itself for which there are helpers. */
const TWISTS: readonly (readonly [RegExp, number])[] = [[/hand/, 80], [/upperArm/, 60], [/upperLeg/, 40]]
/**
 * Every corner of a model can only hang on four joints. Of those a point has, this finds the four, and how much of each, that
 * bring it closest to where all of them together would when every joint turns on its own. If the smallest were cut off
 * instead, neighbours that lose different ones would come apart.
 */
function fourJoints(body: Body, rig: Rig, skin: Skin, stand: Stand, { nodes }: Table, rows: Float32Array, free: Uint8Array, ours: Uint8Array): void {
  const wide = nodes.length
  // Besides the four that matter most on a piece, what has only a little to say all over it, like a shoulder on a belt, is left out.
  const crowded = new Uint8Array(skin.pieces)
  const most = new Float32Array(skin.pieces * wide)
  const sum = new Float32Array(skin.pieces * wide)
  for (let i = 0; i < free.length; i++) {
    if (!free[i]) continue
    const p = skin.piece[i]!
    let n = 0
    for (let c = 0; c < wide; c++) {
      const w = rows[i * wide + c]!
      if (w > LEAST) n++
      most[p * wide + c] = Math.max(most[p * wide + c]!, w)
      sum[p * wide + c]! += skin.area[i]! * w
    }
    if (n > MOST) crowded[p] = 1
  }
  if (!crowded.includes(1)) return
  const stays = new Uint8Array(skin.pieces * wide)
  for (let p = 0; p < skin.pieces; p++) {
    const fourth = [...sum.subarray(p * wide, (p + 1) * wide)].sort((a, b) => b - a)[MOST - 1] ?? 0
    for (let c = 0; c < wide; c++) if (most[p * wide + c]! > 0.2 || sum[p * wide + c]! > 0.999 * fourth) stays[p * wide + c] = 1
  }
  // What a turn of each joint does to a point that hangs on a column: it goes sideways and it comes nearer, both the more the farther away it is.
  const turning = new Map<number, number>()
  body.slots.forEach((slot, j) => { const main = stand.go[j]!.reduce((a, b) => (b[1] > a[1] ? b : a))[0]; if (!turning.has(main)) turning.set(main, ((TURNS.find(([t]) => t.test(slot))?.[1] ?? 20) * Math.PI) / 180) })
  const joints = [...turning].map(([n, angle]) => ({ n, angle, at: skin.at.get(n) ?? rig.nodes[n]!.restWorldP, along: undefined as Vector3 | undefined }))
  if (stand.kind === 'full') for (const t of stand.twins) {
    const n = stand.go[t.low]![0]![0]
    const angle = TWISTS.find(([x]) => x.test(body.slots[t.low]!))?.[1]
    if (t.swing !== t.turn && angle && !joints.some((j) => j.n === n && j.along)) joints.push({ n, angle: (angle * Math.PI) / 180, at: stand.at[t.from]!, along: stand.at[t.to]!.clone().sub(stand.at[t.from]!).normalize() })
  }
  const J = joints.length
  const does = nodes.map((n) => {
    const out = new Float64Array(J * 2)
    const add = (i: number, swing: number, turn: number): void => joints.forEach((j, k) => { if (j.n === i) { const a = (j.along ? turn : swing) * j.angle; out[k * 2] = Math.sin(a); out[k * 2 + 1] = 1 - Math.cos(a) } })
    const own = rig.nodes[n]!.follows
    if (own) add(own.node, own.swing, own.turn)
    for (let i = own ? rig.nodes[n]!.parent : n; i >= 0; i = rig.nodes[i]!.parent) add(i, 1, 1)
    return out
  })
  const rest = 1e-6 * stand.size ** 2
  const far = new Float64Array(J * 2)
  const middle = new Float64Array(J * 2)
  const G = new Float64Array(64)
  for (let i = 0; i < free.length; i++) {
    const p = skin.piece[i]!
    if (!free[i] || !crowded[p]) continue
    const row = i * wide
    const [x, y, z] = [skin.points[i * 3]!, skin.points[i * 3 + 1]!, skin.points[i * 3 + 2]!]
    let has: number[] = []
    let room = MOST
    let all = 0
    let leave = false
    for (let c = 0; c < wide; c++) {
      const w = rows[row + c]!
      if (!w) continue
      if (!ours[c]) { if (w > LEAST) room--; continue }
      all += w
      if (w > LEAST) { has.push(c); if (!stays[p * wide + c]) leave = true }
    }
    if (!has.length || room < 1 || (has.length <= room && !leave)) continue
    has = has.sort((a, b) => rows[row + b]! - rows[row + a]!).slice(0, 8)
    const n = has.length
    const want = has.map((c) => rows[row + c]! / all)
    joints.forEach(({ at: j, along }, k) => {
      const [dx, dy, dz] = [x - j.x, y - j.y, z - j.z]
      far[k * 2] = far[k * 2 + 1] = dx * dx + dy * dy + dz * dz - (along ? (dx * along.x + dy * along.y + dz * along.z) ** 2 : 0)
    })
    middle.fill(0)
    has.forEach((c, k) => { for (let d = 0; d < J * 2; d++) middle[d]! += want[k]! * does[c]![d]! })
    for (let a = 0; a < n; a++) for (let b = 0; b <= a; b++) { const [A, B] = [does[has[a]!]!, does[has[b]!]!]; let v = 0; for (let d = 0; d < J * 2; d++) v += far[d]! * (A[d]! - middle[d]!) * (B[d]! - middle[d]!); G[a * 8 + b] = G[b * 8 + a] = v }
    const open = has.map((c, k) => [c, k] as const).filter(([c]) => stays[p * wide + c]).map(([, k]) => k)
    const best = closest(G, want, open.length ? open : [0], Math.min(room, 4), rest)
    for (let c = 0; c < wide; c++) if (ours[c]) rows[row + c] = 0
    for (const [k, w] of best) rows[row + has[k]!] = all * w
  }
}
/** The shares of at most `room` of the given joints that come closest to the wanted mix. `G` says how far apart they move. */
function closest(G: Float64Array, want: readonly number[], open: readonly number[], room: number, rest: number): (readonly [number, number])[] {
  let least = Infinity
  let out: (readonly [number, number])[] = []
  const [L, u, v] = [new Float64Array(16), new Float64Array(4), new Float64Array(4)]
  const pick: number[] = []
  const look = (): void => {
    // Least squares with shares that add up to one, by a small Cholesky factor.
    const n = pick.length
    for (let a = 0; a < n; a++) for (let b = 0; b <= a; b++) {
      let x = G[pick[a]! * 8 + pick[b]!]! + (a === b ? rest : 0)
      for (let k = 0; k < b; k++) x -= L[a * 4 + k]! * L[b * 4 + k]!
      L[a * 4 + b] = a === b ? Math.sqrt(Math.max(x, 1e-18)) : x / L[b * 4 + b]!
    }
    for (let a = 0; a < n; a++) { let [x, y] = [rest * want[pick[a]!]!, 1]; for (let k = 0; k < a; k++) { x -= L[a * 4 + k]! * u[k]!; y -= L[a * 4 + k]! * v[k]! } u[a] = x / L[a * 4 + a]!; v[a] = y / L[a * 4 + a]! }
    for (let a = n - 1; a >= 0; a--) { let [x, y] = [u[a]!, v[a]!]; for (let k = a + 1; k < n; k++) { x -= L[k * 4 + a]! * u[k]!; y -= L[k * 4 + a]! * v[k]! } u[a] = x / L[a * 4 + a]!; v[a] = y / L[a * 4 + a]! }
    let [su, sv] = [0, 0]
    for (let a = 0; a < n; a++) { su += u[a]!; sv += v[a]! }
    const t = (1 - su) / sv
    let far = 0
    for (let a = 0; a < n; a++) { u[a]! += t * v[a]!; if (u[a]! < 0) return }
    for (let a = 0; a < n; a++) { far -= 2 * rest * want[pick[a]!]! * u[a]!; for (let b = 0; b < n; b++) far += u[a]! * u[b]! * (G[pick[a]! * 8 + pick[b]!]! + (a === b ? rest : 0)) }
    if (far < least) { least = far; out = pick.map((k, a) => [k, u[a]!] as const) }
  }
  const go = (from: number): void => { for (let q = from; q < open.length; q++) { pick.push(open[q]!); look(); if (pick.length < room) go(q + 1); pick.pop() } }
  go(0)
  return out
}

/**
 * Ties layers that lie on each other together, so that an undershirt does not come through a vest. `limbs` says how much each
 * point goes with each limb: two legs that touch are not layers of one another.
 */
function layered(skin: Skin, near: number, pull: Float64Array, free: Uint8Array, limbs: Float32Array): Net {
  const together = (i: number, j: number): number => {
    let apart = 0
    for (let a = 0; a < LIMBS.length; a++) for (let b = 0; b < LIMBS.length; b++) if (a !== b) apart += limbs[i * LIMBS.length + a]! * limbs[j * LIMBS.length + b]!
    return 1 - smooth(0.1, 0.35, apart)
  }
  const pairs: [number, number, number][] = []
  const { net } = skin
  for (let i = 0; i < skin.area.length; i++) for (let k = net.start[i]!; k < net.start[i + 1]!; k++) if (net.to[k]! > i) pairs.push([i, net.to[k]!, (net.weight[k]! * (pull[i]! + pull[net.to[k]!]!)) / 2])
  const rooms = new Rooms(skin.points, near)
  for (let i = 0; i < skin.area.length; i++) {
    if (!free[i]) continue
    const best = new Map<number, [number, number]>()
    rooms.around(skin.points[i * 3]!, skin.points[i * 3 + 1]!, skin.points[i * 3 + 2]!, (j, d) => {
      if (!free[j] || d >= near || j === i) return
      let p = skin.piece[j]!
      if (p === skin.piece[i]) {
        // The other side of the same cloth: right behind it and turned away. What lies in front of it, like the other leg, is not.
        let [behind, alike] = [0, 0]
        for (let c = 0; c < 3; c++) { behind += (skin.points[j * 3 + c]! - skin.points[i * 3 + c]!) * skin.normals[i * 3 + c]!; alike += skin.normals[i * 3 + c]! * skin.normals[j * 3 + c]! }
        if (alike > -0.5 || behind > -0.5 * d) return
        p = -1
      }
      if (d < (best.get(p)?.[1] ?? Infinity)) best.set(p, [j, d])
    })
    for (const [j, d] of best.values()) { const s = together(i, j); if (s) pairs.push([i, j, s * ((skin.area[i]! * (pull[i]! + pull[j]!)) / (2 * near * near)) * (1 - d / near)]) }
  }
  return makeNet(skin.area.length, pairs)
}

/** These joints, and every helper that copies one of them: it belongs to the body too. */
function withFollowers(rig: Rig, nodes: readonly number[]): number[] {
  const own = new Set(nodes)
  rig.nodes.forEach((n, i) => { if (n.follows && own.has(n.follows.node)) own.add(i) })
  return [...own]
}

/** The skin of a character, and where a body stands in it. */
function measure(rig: Rig, body: Body, meshes?: readonly number[]): { skin: Skin; stand: Stand } {
  const skin = readSkin(rig, meshes)
  const stand = findStand(body, rig, skin)
  if (!skin.faces.length) throw new Error('This character has no skin that bends with its bones, so there are no weights to work out.')
  return { skin, stand }
}

/** Works out new weights for a character from the body, by the shape of its clothes and the place of its joints. Leaves the rig in its resting pose. */
export function autoWeights(rig: Rig, body: Body, o: WeightOptions = {}): SkinWeights {
  const { skin, stand } = measure(rig, body, o.meshes)
  const known = withFollowers(rig, stand.go.flat().map(([n]) => n))
  const table = readTable(rig, skin, known)
  const { nodes, column, rows: old } = table
  const wide = nodes.length
  const cm = stand.size / 100
  const count = skin.area.length
  const fitted = fitBody(body, rig, skin, stand)
  const surface = new Surface(fitted, body.faces)
  const learned = bodyRows(body, stand, column, wide)
  // Helper bones keep what lies on a limb thick. Cloth that hangs away from it, like a skirt, goes with the bones alone.
  const hanging = stand.kind === 'full' ? bodyRows(body, { ...stand, kind: 'plain' }, column, wide) : learned
  const ours = new Uint8Array(wide)
  for (const n of known) ours[column.get(n)!] = 1

  const hard = o.hard === false ? new Int32Array(skin.pieces).fill(-1) : hardPieces(skin, table)
  const stiff = o.hard === false ? [] : ornaments(skin, table, hard, 1.5 * cm)
  const free = Uint8Array.from({ length: count }, (_, i) => {
    if (hard[skin.piece[i]!]! >= 0) return 0
    // What hangs on other bones alone, like hair or the end of a finger, stays as it is.
    for (let c = 0; c < wide; c++) if (ours[c] && old[i * wide + c]! > 0.004) return 1
    return 0
  })
  if (!free.includes(1)) throw new Error('Every piece here rides on a single bone, like armour, so there is nothing to work out. Switch off “Keep hard parts hard” (hard: false) to let it bend.')
  const rows = Float32Array.from(old)
  const sure = new Float64Array(count)
  const gap = new Float64Array(count)
  const firm = new Float64Array(count)
  const skirt = skirts(body, rig, skin, stand, surface)
  const limbs = ownLimbs(body, stand, skin, table)
  const main = mainSlots(body.weights[`${stand.hang > 0.5 ? 'A' : 'T'}plain`])
  /** The body without the limbs a piece does not belong to: the inside of a left sock faces the right leg. */
  const parts = new Map<number, { readonly surface: Surface; readonly faces: ArrayLike<number> }>([[31, { surface, faces: body.faces }]])
  const without = (bits: number): { readonly surface: Surface; readonly faces: ArrayLike<number> } => {
    let found = parts.get(bits)
    if (!found) {
      const faces: number[] = []
      for (let f = 0; f < body.faces.length; f += 3) { const k = limbOf(body.slots[main[body.faces[f]!]!]!); if (k < 0 || (bits >> k) & 1) faces.push(body.faces[f]!, body.faces[f + 1]!, body.faces[f + 2]!) }
      parts.set(bits, (found = { surface: new Surface(fitted, faces), faces }))
    }
    return found
  }
  const limb = limbColumns(body, stand, nodes)
  /** A point that hangs on one leg belongs to that one, also where the legs touch. The same for arms. */
  const sides = (i: number): number => {
    const own = [0, 0, 0, 0]
    for (let c = 0; c < wide; c++) if (limb[c]! >= 0 && limb[c]! < 4) own[limb[c]!]! += old[i * wide + c]!
    let bits = 31
    for (const [a, b] of [[0, 1], [1, 0], [2, 3], [3, 2]] as const) if (own[a]! > 0.1 && own[a]! > 4 * own[b]!) bits &= ~(1 << b)
    return bits
  }
  const leg = new Uint8Array(wide)
  body.slots.forEach((slot, j) => { if (LEGS.test(slot)) for (const [n] of stand.go[j]!) leg[column.get(n)!] = 1 })
  ownTwins(body, stand, (slot, share) => { if (LEGS.test(slot)) for (const [n] of share) leg[column.get(n)!] = 1 })
  const [place, close] = [nowhere(), nowhere()]
  for (let i = 0; i < count; i++) {
    if (!free[i]) continue
    const on = without(sides(i) & (limbs ? limbs[skin.piece[i]!]!.limbs : 31))
    const at = [skin.points[i * 3]!, skin.points[i * 3 + 1]!, skin.points[i * 3 + 2]!] as const
    on.surface.nearest(...at, place, skin.normals[i * 3]!, skin.normals[i * 3 + 1]!, skin.normals[i * 3 + 2]!, 3 * cm)
    if (place.face < 0) continue
    on.surface.nearest(...at, close)
    // Bones a body does not have, like fingers, tails and skirts, keep what they hold.
    let others = 0
    for (let c = 0; c < wide; c++) if (!ours[c]) others += old[i * wide + c]!
    const corners = [0, 1, 2].map((k) => on.faces[place.face * 3 + k]!) as [number, number, number]
    const loose = learned === hanging ? 0 : smooth(LIES * cm, HANGS * cm, place.distance)
    const says = (from: Float32Array, c: number): number => place.a * from[corners[0] * wide + c]! + place.b * from[corners[1] * wide + c]! + place.c * from[corners[2] * wide + c]!
    for (let c = 0; c < wide; c++) if (ours[c]) rows[i * wide + c] = (1 - others) * (loose ? (1 - loose) * says(learned, c) + loose * says(hanging, c) : says(learned, c))
    if (skirt[skin.piece[i]!]) {
      // A body does not say how a skirt or a long sweater hangs round both legs. There it keeps what it has.
      let legs = 0
      for (let c = 0; c < wide; c++) if (leg[c]) legs += rows[i * wide + c]!
      const s = smooth(0.05, 0.4, legs)
      for (let c = 0; c < wide; c++) rows[i * wide + c] = (1 - s) * rows[i * wide + c]! + s * old[i * wide + c]!
    }
    gap[i] = place.distance
    firm[i] = others
    // The inside of a sleeve faces the arm, and finds its like only on the far side: then the place is not sure.
    sure[i] = smooth(-0.1, 0.5, place.facing) * (1 - smooth(6 * cm, 14 * cm, place.distance)) * (1 - smooth(1.5 * cm, 4 * cm, place.distance - close.distance))
    // Where it is not sure, what is there counts.
    for (let c = 0; c < wide; c++) if (ours[c]) rows[i * wide + c] = sure[i]! * rows[i * wide + c]! + (1 - sure[i]!) * old[i * wide + c]!
    sure[i] = Math.max(others, sure[i]!)
  }

  holdUnder(skin, hard, free, rows, sure, firm, wide, cm)
  if (limbs) stayHome(rig, skin, table, rows, limbs)
  // The wider the clothes, the less they follow every change of the body below: tight ones over 1.5 cm, loose ones over more.
  const even = (o.even ?? 1.5) * cm
  const pull = Float64Array.from(gap, (d) => (even * (1 + 0.7 * Math.min(4, d / cm))) ** 2)
  const keep = Float64Array.from(sure, (s, i) => Math.max(0.1, s) * (1 + 80 * firm[i]! ** 2) * skin.area[i]!)
  const goes = new Float32Array(count * LIMBS.length)
  for (let i = 0; i < count; i++) for (let c = 0; c < wide; c++) if (limb[c]! >= 0) goes[i * LIMBS.length + limb[c]!]! += rows[i * wide + c]!
  evenOut(rows, wide, known.map((n) => column.get(n)!), keep, layered(skin, 1.2 * cm, pull, free, goes), free)
  fill(rows, wide, ours)
  mirrorRows(rig, skin, stand, table, rows, free, 0.25 * cm)
  fourJoints(body, rig, skin, stand, table, rows, free, ours)
  for (const points of stiff) {
    const mix = new Float64Array(wide)
    for (const i of points) for (let c = 0; c < wide; c++) mix[c]! += skin.area[i]! * rows[i * wide + c]!
    for (const i of points) for (let c = 0; c < wide; c++) rows[i * wide + c] = mix[c]!
  }
  unit(rows, wide)
  if (!o.part || o.part === 'all') return writeTable(rig, skin, nodes, rows, free)
  const changed = onlyPart(body, stand, nodes, o.onto ? readTable(rig, skin, nodes, o.onto).rows : old, rows, o.part)
  return writeTable(rig, skin, nodes, rows, free.map((f, i) => f & changed[i]!), o.onto)
}

/**
 * A hard piece holds the cloth under it: right below they move as one, and around it that wears off. It only adds to what the
 * body does there anyway: a knee guard holds the trousers, while the arm still moves freely under a shoulder plate.
 * `firm` says how much each point is held.
 */
function holdUnder(skin: Skin, hard: Int32Array, free: Uint8Array, rows: Float32Array, sure: Float64Array, firm: Float64Array, wide: number, cm: number): void {
  const box = Array.from({ length: skin.pieces }, () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity])
  skin.piece.forEach((p, i) => { for (let c = 0; c < 3; c++) { const x = skin.points[i * 3 + c]!; box[p]![c] = Math.min(box[p]![c]!, x); box[p]![c + 3] = Math.max(box[p]![c + 3]!, x) } })
  const size = box.map((b) => Math.hypot(b[3]! - b[0]!, b[4]! - b[1]!, b[5]! - b[2]!))
  const faces = new Map<number, number[]>()
  for (let f = 0; f < skin.faces.length; f += 3) {
    const p = skin.piece[skin.faces[f]!]!
    if (hard[p]! < 0 || size[p]! < 5 * cm) continue
    if (!faces.has(hard[p]!)) faces.set(hard[p]!, [])
    faces.get(hard[p]!)!.push(skin.faces[f]!, skin.faces[f + 1]!, skin.faces[f + 2]!)
  }
  const pieces = [...faces].map(([c, own]) => ({ c, own, surface: new Surface(skin.points, own) }))
  if (!pieces.length) return
  const near = nowhere()
  const reach = HOLD * cm
  for (let i = 0; i < free.length; i++) {
    if (!free[i]) continue
    const at = [skin.points[i * 3]!, skin.points[i * 3 + 1]!, skin.points[i * 3 + 2]!] as const
    const holds: [number, number][] = []
    for (const { c, own, surface } of pieces) {
      const agree = smooth(0.12, 0.36, rows[i * wide + c]!)
      if (!agree) continue
      surface.nearest(...at, near, 0, 0, 0, 0, 9 * cm)
      if (near.face < 0) continue
      const k = [0, 1, 2].map((q) => own[near.face * 3 + q]!) as [number, number, number]
      const e = [0, 1, 2].map((q) => near.a * skin.points[k[0] * 3 + q]! + near.b * skin.points[k[1] * 3 + q]! + near.c * skin.points[k[2] * 3 + q]! - at[q]!) as [number, number, number]
      const deep = e[0] * skin.normals[i * 3]! + e[1] * skin.normals[i * 3 + 1]! + e[2] * skin.normals[i * 3 + 2]!
      const aside = Math.sqrt(Math.max(0, e[0] ** 2 + e[1] ** 2 + e[2] ** 2 - deep * deep))
      // It lies on the outside of the cloth, or has sunk into it a little.
      const over = (1 - smooth(0.15 * reach, reach, aside)) * (1 - smooth(5 * cm, 8 * cm, deep)) * (1 - smooth(1 * cm, 3 * cm, -deep))
      // Where the two touch, as along the rim of a guard, they are as good as sewn together: a gap would show there.
      const touch = 1 - smooth(0.3 * cm, 1.2 * cm, Math.hypot(...e))
      if (over * agree > 0) holds.push([c, (0.85 + 0.15 * touch) * over * agree])
    }
    if (!holds.length) continue
    holds.sort((a, b) => b[1] - a[1])
    // Where pieces on different bones meet they share the cloth, and it is free to even that out.
    const s = holds[0]![1]
    const all = holds.reduce((sum, [, h]) => sum + h * h, 0)
    for (let c = 0; c < wide; c++) rows[i * wide + c]! *= 1 - s
    for (const [c, h] of holds) rows[i * wide + c]! += (s * h * h) / all
    sure[i] = Math.max(sure[i]!, s)
    firm[i] = Math.max(firm[i]!, s - (holds[1]?.[1] ?? 0))
  }
}

/**
 * Which columns each loose piece of clothing may use: a scarf that hangs on the chest does not start to follow an arm only
 * because it lies on a shoulder. Limbs are both arms, both legs and the head; the shoulders belong to the trunk.
 */
function ownLimbs(body: Body, stand: Stand, skin: Skin, { nodes, rows }: Table): { readonly columns: Uint8Array; readonly limbs: number }[] | undefined {
  if (skin.pieces < 2) return undefined
  const wide = nodes.length
  const limb = limbColumns(body, stand, nodes)
  const most = Array.from({ length: skin.pieces }, () => new Float64Array(LIMBS.length))
  skin.piece.forEach((p, i) => { for (let c = 0; c < wide; c++) if (limb[c]! >= 0) most[p]![limb[c]!] = Math.max(most[p]![limb[c]!]!, rows[i * wide + c]!) })
  return most.map((m) => ({ columns: Uint8Array.from(limb, (k) => (k < 0 || m[k]! > 0.02 ? 1 : 0)), limbs: m.reduce((bits, x, k) => bits | (x > 0.02 ? 1 << k : 0), 0) }))
}
/** The limb each joint belongs to, -1 for those of the trunk and those a body does not have. */
function limbColumns(body: Body, stand: Stand, nodes: readonly number[]): Int8Array {
  const limb = new Int8Array(nodes.length).fill(-1)
  const mark = (share: Stand['go'][number], k: number): void => { if (k >= 0) for (const [n] of share) { const c = nodes.indexOf(n); if (c >= 0) limb[c] = k } }
  body.slots.forEach((slot, j) => mark(stand.go[j]!, limbOf(slot)))
  ownTwins(body, stand, (slot, share) => mark(share, limbOf(slot)))
  return limb
}
/** The helpers this character has, with the joint of the body each copies. One it lacks stands for joints that count by themselves. */
function ownTwins(body: Body, stand: Stand, fn: (slot: string, share: Stand['go'][number]) => void): void {
  stand.twins.forEach(({ low }, h) => { const share = stand.go[body.slots.length + h]!; if (!stand.go.slice(0, body.slots.length).some((s) => s.some(([n]) => share.some(([m]) => m === n)))) fn(body.slots[low]!, share) })
}
/** What a piece may not use goes to the others it has there, or to the next bone up. */
function stayHome(rig: Rig, skin: Skin, { nodes, column }: Table, rows: Float32Array, may: readonly { readonly columns: Uint8Array }[]): void {
  const wide = nodes.length
  const up = nodes.map((n) => { for (let i = rig.nodes[n]!.parent; i >= 0; i = rig.nodes[i]!.parent) { const c = column.get(i); if (c !== undefined) return c } return -1 })
  skin.piece.forEach((p, i) => {
    const { columns } = may[p]!
    let [own, other] = [0, 0]
    for (let c = 0; c < wide; c++) if (columns[c]) own += rows[i * wide + c]!; else other += rows[i * wide + c]!
    if (!other) return
    for (let c = 0; c < wide; c++) {
      if (columns[c]) { if (own > 0.3) rows[i * wide + c]! *= (own + other) / own; continue }
      let to = up[c]!
      while (to >= 0 && !columns[to]) to = up[to]!
      if (own <= 0.3 && to >= 0) rows[i * wide + to]! += rows[i * wide + c]!
      rows[i * wide + c] = 0
    }
  })
}

/** Where the other side has the same shape, both sides get the same weights. */
function mirrorRows(rig: Rig, skin: Skin, stand: Stand, { nodes, column }: Table, rows: Float32Array, free: Uint8Array, near: number): void {
  const wide = nodes.length
  const other = nodes.map((n) => column.get(rig.mirror[n]!) ?? column.get(n)!)
  const hips = stand.at[0]!
  const left = rig.leftward
  const rooms = new Rooms(skin.points, near)
  const was = rows.slice()
  for (let i = 0; i < free.length; i++) {
    if (!free[i]) continue
    const [x, y, z] = [skin.points[i * 3]!, skin.points[i * 3 + 1]!, skin.points[i * 3 + 2]!]
    const d = 2 * ((x - hips.x) * left.x + (y - hips.y) * left.y + (z - hips.z) * left.z)
    const [nx, ny, nz] = [skin.normals[i * 3]!, skin.normals[i * 3 + 1]!, skin.normals[i * 3 + 2]!]
    const turn = 2 * (nx * left.x + ny * left.y + nz * left.z)
    let best = -1
    let least = near
    rooms.around(x - d * left.x, y - d * left.y, z - d * left.z, (j, far) => {
      if (!free[j] || far >= least) return
      const facing = (nx - turn * left.x) * skin.normals[j * 3]! + (ny - turn * left.y) * skin.normals[j * 3 + 1]! + (nz - turn * left.z) * skin.normals[j * 3 + 2]!
      if (facing > 0.5) { least = far; best = j }
    })
    if (best < 0) continue
    // A sock that reaches over the middle finds itself there. Its weights tell that this is not the other leg.
    let apart = 0
    for (let c = 0; c < wide; c++) apart += Math.abs(was[i * wide + c]! - was[best * wide + other[c]!]!) / 2
    const s = (1 - smooth(0.2, 0.6, apart)) / 2
    for (let c = 0; c < wide; c++) rows[i * wide + c] = (1 - s) * was[i * wide + c]! + s * was[best * wide + other[c]!]!
  }
  unit(rows, wide)
}

/** Keeps the weights from before outside the chosen part of the body. Says which points changed. */
function onlyPart(body: Body, stand: Stand, nodes: readonly number[], old: Float32Array, rows: Float32Array, part: WeightPart): Uint8Array {
  const wide = nodes.length
  const inPart = (slot: string): boolean => (part === 'legs' ? LEGS.test(slot) : part === 'arms' ? ARMS.test(slot) : /spine|neck/.test(slot))
  const wanted = new Set<number>()
  body.slots.forEach((s, k) => { if (inPart(s)) for (const [n] of stand.go[k]!) wanted.add(n) })
  // Without a helper of its own, half of a hip is shared by the hips and the leg, and the hips are not part of the legs.
  ownTwins(body, stand, (slot, share) => { if (inPart(slot)) for (const [n] of share) wanted.add(n) })
  const mine = nodes.map((n) => wanted.has(n))
  const changed = new Uint8Array(rows.length / wide)
  for (let i = 0; i < rows.length; i += wide) {
    let [now, was] = [0, 0]
    for (let c = 0; c < wide; c++) if (mine[c]) { now += rows[i + c]!; was += old[i + c]! }
    const s = smooth(0.01, 0.12, Math.max(now, was))
    for (let c = 0; c < wide; c++) rows[i + c] = s * rows[i + c]! + (1 - s) * old[i + c]!
    if (s) changed[i / wide] = 1
  }
  return changed
}

/** Back to four joints for every corner of every mesh. Points that are not free keep what they have: in the file, or in `onto`. */
function writeTable(rig: Rig, skin: Skin, nodes: readonly number[], rows: Float32Array, free: Uint8Array, onto?: SkinWeights): SkinWeights {
  const wide = nodes.length
  const out = new Map<number, MeshWeights>()
  for (const { mesh, index, start, count } of skin.meshes) {
    const own = new Map(mesh.skeleton.bones.map((b, k) => [rig.byObject.get(b), k]))
    // A mesh can only use the joints of its own skeleton. What it does not have goes to the one above.
    const to = nodes.map((n) => { for (let i = n; i >= 0; i = rig.nodes[i]!.parent) { const k = own.get(i); if (k !== undefined) return k } return 0 })
    const was = onto?.get(index) ?? fileWeights(mesh)
    const [joints, amounts] = [Uint16Array.from(was.joints), Float32Array.from(was.amounts)]
    for (let i = 0; i < count; i++) {
      const p = skin.pointOf[start + i]!
      if (!free[p]) continue
      const sum = new Map<number, number>()
      for (let c = 0; c < wide; c++) { const w = rows[p * wide + c]!; if (w > 0) sum.set(to[c]!, (sum.get(to[c]!) ?? 0) + w) }
      const best = [...sum].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 4).filter(([, w]) => w > 0.008)
      const all = best.reduce((s, [, w]) => s + w, 0)
      for (let k = 0; k < 4; k++) { joints[i * 4 + k] = best[k]?.[0] ?? 0; amounts[i * 4 + k] = (best[k]?.[1] ?? 0) / all }
    }
    out.set(index, { joints, amounts })
  }
  return out
}

// ---------- checking ----------

/** How far the skin is from a real body in one pose, in millimetres on a grown person. */
export interface WeightReading { readonly pose: string; readonly part: string; readonly mean: number; readonly most: number; readonly worst: number }
/** The same for each part of the body: the average over its poses, and the worst of them. */
export function byPart(all: readonly WeightReading[]): { part: string; mean: number; most: number; worst: number }[] {
  return [...new Set(all.map((r) => r.part))].map((part) => {
    const own = all.filter((r) => r.part === part)
    return { part, mean: own.reduce((s, r) => s + r.mean, 0) / own.length, most: Math.max(...own.map((r) => r.most)), worst: Math.max(...own.map((r) => r.worst)) }
  })
}

/**
 * Puts the weights of the character on a body whose real shape is known in several poses, and measures how
 * far off they are there. Without any given, these are the weights in the file. Leaves the rig in its resting pose.
 */
export function checkWeights(rig: Rig, body: Body, all: readonly (SkinWeights | undefined)[], o: Pick<WeightOptions, 'meshes'> = {}): WeightReading[][] {
  const { skin, stand } = measure(rig, body, o.meshes)
  const stance: Stance = stand.hang > 0.5 ? 'A' : 'T'
  const fitted = fitBody(body, rig, skin, stand)
  // A character that stands with its arms down was bound that way, so there every turn starts.
  const start = stance === 'A' ? body.toA.map((m) => m.clone().invert()) : undefined
  const rest = body.shape[stance]
  const look = new Surface(fitted, body.faces)
  const skirt = skirts(body, rig, skin, stand, look)
  // The way each point of the body faces.
  const normals = new Float64Array(fitted.length)
  for (let f = 0; f < body.faces.length; f += 3) for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) normals[body.faces[f + k]! * 3 + c]! += look.normals[f + c]!
  for (let i = 0; i < normals.length; i += 3) { const l = Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!) || 1; for (let c = 0; c < 3; c++) normals[i + c]! /= l }
  const known = new Set(withFollowers(rig, stand.go.flat().map(([n]) => n)))
  return all.map((given) => {
    const table = readTable(rig, skin, [], given)
    const { nodes, rows } = table
    const wide = nodes.length
    const hard = hardPieces(skin, table)
    const soft: number[] = []
    for (let f = 0; f < skin.faces.length; f += 3) if (hard[skin.piece[skin.faces[f]!]!]! < 0 && !skirt[skin.piece[skin.faces[f]!]!]) soft.push(skin.faces[f]!, skin.faces[f + 1]!, skin.faces[f + 2]!)
    // A puppet made of hard pieces alone is measured as it is.
    const shown: ArrayLike<number> = soft.length ? soft : skin.faces
    const surface = new Surface(skin.points, shown)
    const like = likeBody(rig, stand, nodes)
    const broad = stand.go.length
    const mix = new Float32Array(body.count * broad)
    const seen = new Uint8Array(body.count)
    const near = nowhere()
    const cm = stand.size / 100
    for (let i = 0; i < body.count; i++) {
      surface.nearest(fitted[i * 3]!, fitted[i * 3 + 1]!, fitted[i * 3 + 2]!, near, normals[i * 3]!, normals[i * 3 + 1]!, normals[i * 3 + 2]!, 3 * cm, NEAR * cm)
      if (near.face < 0 || near.facing < 0.2) continue
      // Skirts, hair and helpers with bones of their own do not move like a body.
      let strange = 0
      for (const [k, w] of [[0, near.a], [1, near.b], [2, near.c]] as const) { const p = shown[near.face * 3 + k]!; for (let c = 0; c < wide; c++) if (!known.has(nodes[c]!)) strange += w * rows[p * wide + c]! }
      if (strange > 0.3) continue
      seen[i] = 1
      for (const [k, w] of [[0, near.a], [1, near.b], [2, near.c]] as const) { const p = shown[near.face * 3 + k]!; for (let c = 0; c < wide; c++) { const x = w * rows[p * wide + c]!; if (x) mix[i * broad + like[c]!]! += x } }
    }
    return body.real.map((pose): WeightReading => {
      const moved = withTwins(start ? pose.moved.map((m, j) => m.clone().multiply(start[j]!)) : pose.moved, stand.twins, body.joints[stance])
      const w = body.weights[`${stance}plain`]
      const wrong: number[] = []
      for (let i = 0; i < body.count; i++) {
        if (!seen[i] || !counts(body, w, i, pose.part)) continue
        const at = [0, 0, 0]
        for (let j = 0; j < broad; j++) {
          const a = mix[i * broad + j]!
          if (!a) continue
          const e = moved[j]!.elements
          for (let c = 0; c < 3; c++) at[c]! += a * (e[c]! * rest[i * 3]! + e[c + 4]! * rest[i * 3 + 1]! + e[c + 8]! * rest[i * 3 + 2]! + e[c + 12]!)
        }
        wrong.push(Math.hypot(at[0]! - pose.shape[i * 3]!, at[1]! - pose.shape[i * 3 + 1]!, at[2]! - pose.shape[i * 3 + 2]!) * 1000)
      }
      wrong.sort((a, b) => a - b)
      const pick = (q: number): number => wrong[Math.min(wrong.length - 1, Math.floor(q * wrong.length))] ?? 0
      return { pose: pose.name, part: pose.part, mean: wrong.length ? wrong.reduce((s, x) => s + x, 0) / wrong.length : 0, most: pick(0.95), worst: pick(1) }
    })
  })
}
/** Does a point of the body belong to what a pose is about? Hands and the head hardly change shape. */
function counts(body: Body, w: { readonly joints: Uint8Array; readonly amounts: Uint8Array }, i: number, part: string): boolean {
  let all = 0
  for (let k = 0; k < 4; k++) {
    const slot = body.slots[w.joints[i * 4 + k]!] ?? ''
    const on = part === 'legs' ? /hips|upperLeg|lowerLeg/.test(slot) : part === 'feet' ? /foot|toes/.test(slot) : part === 'arms' ? /shoulder|upperArm|lowerArm|spine3/.test(slot) : part === 'forearms' ? /lowerArm/.test(slot) : /hips|spine|neck/.test(slot)
    if (on) all += w.amounts[i * 4 + k]!
  }
  return all > 128
}
