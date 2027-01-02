// Works out how springs swing in an animation, and turns that into keys.
//
// Only the offset from the animated pose is kept. The pose moves at an even pace between two frames, so
// the offset gets one push at each frame and swings freely in between, which has an exact formula.
import { Matrix4, Quaternion, Vector3, type BufferGeometry, type Object3D } from 'three'
import { sampleTrack, reduceTrack } from './curve'
import { facingOf, turnInside, turnOutside } from './ik'
import { tolerance } from './moves'
import { applyPose, resetPose, restValue } from './pose'
import type { Limb, Rig } from './rig'
import { coast, damping, kick, turnBetween, type Q4, type V3 } from './spring-step'
import { activeSprings, fromTurn, type Motion, type Piece, type Spring } from './springs'
import { trackId, type Channel, type Clip, type Key } from './types'

/** Moves a part's own turn and place to the nearest ones allowed, and says whether they were outside. */
export type Hold = (q: Quaternion, p: Vector3) => boolean
/** What holds a part that swings in its angle or its place. Undefined when nothing does. */
export type Clamp = (node: number, kind: Spring['kind']) => Hold | undefined

/** Each piece of a tail is this much slower than the one before, so it bends in a curve. */
export const SLOWER = 0.94
/** A held joint is led to where its swing wants it in steps of this many radians. */
const STEP = 0.15
/** Keys that go this much too far, in radians, are no pose of a body any more. */
const FAR = 0.2

// ---------- where the weight of a part is ----------

interface Body { /** In the part's own space. */ readonly middle: Vector3; readonly spread: number }
const bodies = new WeakMap<Rig, readonly (Body | undefined)[]>()

/** The middle of everything that hangs from each part, itself included, weighed by how much surface it has. */
export function bodiesOf(rig: Rig): readonly (Body | undefined)[] {
  const known = bodies.get(rig)
  if (known) return known
  resetPose(rig)
  rig.root.updateMatrixWorld(true)
  // Weight, weight times place (3), weight times distance squared.
  const sum = rig.nodes.map(() => new Float64Array(5))
  const p = new Vector3()
  const add = (i: number, w: number): void => {
    const s = sum[i]!
    s[0]! += w; s[1]! += w * p.x; s[2]! += w * p.y; s[3]! += w * p.z; s[4]! += w * p.lengthSq()
  }
  for (const m of rig.meshes) {
    const [at, index, weight] = ['position', 'skinIndex', 'skinWeight'].map((n) => m.geometry.getAttribute(n))
    if (!at || !index || !weight) continue
    const area = surface(m.geometry)
    const places = m.skeleton.bones.map((b, k) => b.matrixWorld.clone().multiply(m.skeleton.boneInverses[k]!).multiply(m.bindMatrix))
    // What hangs on a helper belongs to the bone that it helps.
    const nodes = m.skeleton.bones.map((b) => { const i = rig.byObject.get(b) ?? -1; const f = rig.nodes[i]?.follows; return f?.swing ? f.node : i })
    for (let v = 0; v < at.count; v++) for (let k = 0; k < 4; k++) {
      const [w, b] = [weight.getComponent(v, k), index.getComponent(v, k)]
      if (w > 0 && (nodes[b] ?? -1) >= 0) add(nodes[b]!, (p.fromBufferAttribute(at, v).applyMatrix4(places[b]!), w * area[v]! * size(places[b]!)))
    }
  }
  for (const m of rig.solids) {
    let i = -1
    for (let o: Object3D | null = m; o && i < 0; o = o.parent) i = rig.byObject.get(o) ?? -1
    const at = m.geometry.getAttribute('position')
    if (i < 0 || !at) continue
    const area = surface(m.geometry)
    const k = size(m.matrixWorld)
    for (let v = 0; v < at.count; v++) { p.fromBufferAttribute(at, v).applyMatrix4(m.matrixWorld); add(i, area[v]! * k) }
  }
  for (let i = rig.nodes.length - 1; i >= 0; i--) {
    const up = rig.nodes[i]!.parent
    if (up >= 0) sum[i]!.forEach((x, k) => { sum[up]![k]! += x })
  }
  const out = rig.nodes.map((n, i): Body | undefined => {
    const [w, x, y, z, far] = sum[i]! as unknown as [number, number, number, number, number]
    if (!(w > 0)) return undefined
    const middle = new Vector3(x, y, z).divideScalar(w)
    // Something tiny, like an ear, counts as a tenth of the model: a short arm would be thrown right round.
    const spread = Math.max(rig.height * 0.1, Math.sqrt(Math.max(0, far / w - middle.lengthSq())))
    return { middle: middle.applyMatrix4(n.object.matrixWorld.clone().invert()), spread }
  })
  bodies.set(rig, out)
  return out
}
/** How much larger a surface is once it is in the scene. */
const size = (m: Matrix4): number => Math.abs(m.determinant()) ** (2 / 3)
/** The surface around each corner. */
function surface(g: BufferGeometry): Float64Array {
  const at = g.getAttribute('position')
  const out = new Float64Array(at.count)
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()]
  const total = g.index?.count ?? at.count
  for (let i = 0; i + 2 < total; i += 3) {
    const [x, y, z] = [0, 1, 2].map((k) => g.index?.getX(i + k) ?? i + k) as [number, number, number]
    a.fromBufferAttribute(at, x); b.fromBufferAttribute(at, y).sub(a); c.fromBufferAttribute(at, z).sub(a)
    const third = b.cross(c).length() / 6
    out[x]! += third; out[y]! += third; out[z]! += third
  }
  return out
}

// ---------- where parts are, frame by frame ----------

/**
 * One matrix for every frame, or a single one for something that never moves on its own. `q` is the turn a
 * part was given: a matrix does not tell which side of it is mirrored.
 */
interface Path { readonly m: Float64Array; readonly moves: boolean; readonly q?: Float64Array }

function times(a: Path, b: Path, frames: number): Path {
  const moves = a.moves || b.moves
  const out = new Float64Array(16 * (moves ? frames : 1))
  for (let f = 0; f * 16 < out.length; f++) {
    const [i, j, k] = [a.moves ? f * 16 : 0, b.moves ? f * 16 : 0, f * 16]
    for (let c = 0; c < 4; c++) {
      const [x, y, z, w] = [b.m[j + c * 4]!, b.m[j + c * 4 + 1]!, b.m[j + c * 4 + 2]!, b.m[j + c * 4 + 3]!]
      for (let r = 0; r < 4; r++) out[k + c * 4 + r] = a.m[i + r]! * x + a.m[i + 4 + r]! * y + a.m[i + 8 + r]! * z + a.m[i + 12 + r]! * w
    }
  }
  return { m: out, moves }
}

const [pos, rot, sca, mat] = [new Vector3(), new Quaternion(), new Vector3(), new Matrix4()]

/** Something that is hidden by making it nothing still faces somewhere, and goes on swinging. Tiny is as good. */
const shown = (x: number): number => x || 1e-9

/** How an object sits on the one above it, as the keys say. */
function localPath(rig: Rig, clip: Clip, o: Object3D, frames: number): Path {
  const i = rig.byObject.get(o)
  if (i === undefined) return { m: Float64Array.from(mat.compose(o.position, o.quaternion, sca.set(shown(o.scale.x), shown(o.scale.y), shown(o.scale.z))).elements), moves: false }
  const n = rig.nodes[i]!
  const [p, q, s] = (['p', 'q', 's'] as const).map((c) => clip.tracks[trackId(n.key, c)])
  const loop = clip.loop ? clip.length : undefined
  const moves = [p, q, s].some((t) => t && t.length > 1)
  const count = moves ? frames : 1
  const [m, turns] = [new Float64Array(16 * count), new Float64Array(4 * count)]
  pos.copy(n.rest.p); rot.copy(n.rest.q); sca.copy(n.rest.s)
  for (let f = 0; f < count; f++) {
    if (p?.length) pos.fromArray(sampleTrack(p, f, false, loop))
    // Keys of other programs are often rounded, and a turn has to be a clean one.
    if (q?.length) rot.fromArray(sampleTrack(q, f, true, loop)).normalize()
    if (s?.length) sca.fromArray(sampleTrack(s, f, false, loop))
    sca.set(shown(sca.x), shown(sca.y), shown(sca.z))
    m.set(mat.compose(pos, rot, sca).elements, f * 16)
    rot.toArray(turns, f * 4)
  }
  return { m, moves, q: turns }
}

/** The angle at each frame. */
function angles(path: Path, frames: number): Float64Array {
  const out = new Float64Array(4 * frames)
  for (let f = 0; f < frames; f++) {
    if (f && !path.moves) { out.copyWithin(f * 4, 0, 4); continue }
    facingOf(mat.fromArray(path.m, f * 16), rot).toArray(out, f * 4)
  }
  return out
}
const at4 = (v: Float64Array, f: number): Q4 => [v[f * 4]!, v[f * 4 + 1]!, v[f * 4 + 2]!, v[f * 4 + 3]!]

// ---------- the swing ----------

/** A piece in the making. What its stops did to its place and speed at each frame (3 + 3) is there for what hangs from it. */
interface Making extends Piece { readonly parent: Making | undefined; readonly v: Float64Array; stopped?: Float64Array }

/** A spring still counts as swinging above this: a third of a degree, or a twentieth of a percent of the model's size. */
const quiet = (rig: Rig, kind: Spring['kind']): number => (kind === 'turn' ? 0.3 * (Math.PI / 180) : rig.height * 0.0005)

/** Works out every spring of an animation. Undefined when nothing can swing. */
export function swing(rig: Rig, clip: Clip, springs: readonly Spring[], limbs: readonly Limb[] = rig.limbs, clamp?: Clamp): Motion | undefined {
  const active = activeSprings(rig, springs, clip.springsOff)
  if (!active.length) return undefined
  const frames = clip.length + 1
  const weights = bodiesOf(rig)
  const own = new Set(active.map((s) => `${s.node}|${s.kind}`))
  const groups = active
    .map((spring) => ({ spring, root: rig.byKey.get(spring.node)! }))
    // What hangs from something else comes after it, and a part is moved before it is turned.
    .sort((x, y) => x.root - y.root || (x.spring.kind === y.spring.kind ? 0 : x.spring.kind === 'move' ? -1 : 1))
  const pinned = limbs.filter((l) => clip.pins.some((p) => p.limb === l.id))

  const locals = new Map<Object3D, Path>()
  const local = (o: Object3D): Path => {
    let p = locals.get(o)
    if (!p) locals.set(o, (p = localPath(rig, clip, o, frames)))
    return p
  }
  const still: Path = { m: Float64Array.from(mat.identity().elements), moves: false }
  const pieces: Piece[] = []
  const inOrder = (): Piece[] => [...pieces].sort((x, y) => x.node - y.node || (x.spring.kind === y.spring.kind ? 0 : x.spring.kind === 'move' ? -1 : 1))

  /** What a finished piece adds to where the keys and everything above put it. */
  const swung = (path: Path, p: Piece): Path => {
    const out = new Float64Array(16 * frames)
    const [x, y, q, r] = [new Vector3(), new Vector3(), new Quaternion(), new Quaternion()]
    for (let f = 0; f < frames; f++) {
      const k = f * 16
      out.set(path.moves ? path.m.subarray(k, k + 16) : path.m, k)
      x.fromArray(p.x, f * 3)
      if (p.parent) y.fromArray(p.parent.x, f * 3); else y.set(0, 0, 0)
      if (p.spring.kind === 'move') { out[k + 12]! += x.x - y.x; out[k + 13]! += x.y - y.y; out[k + 14]! += x.z - y.z; continue }
      fromTurn(x, q).multiply(fromTurn(y, r).invert())
      for (let c = 0; c < 3; c++) y.fromArray(out, k + c * 4).applyQuaternion(q).toArray(out, k + c * 4)
    }
    return { m: out, moves: true }
  }
  const finals = new Map<Object3D, Path>()
  /** Where an object ends up, with the springs above it that are done. */
  const final = (o: Object3D | null): Path => {
    if (!o) return still
    const had = finals.get(o)
    if (had) return had
    let path = times(o === rig.root ? still : final(o.parent), local(o), frames)
    const i = rig.byObject.get(o)
    if (i !== undefined) for (const kind of ['move', 'turn'] as const) for (const p of pieces) if (p.node === i && p.spring.kind === kind) path = swung(path, p)
    finals.set(o, path)
    return path
  }
  /** The same for something that hangs from a pinned hand or foot: the pins decide, so the model itself is posed. */
  const posed = (o: Object3D | null): Path => {
    if (!o) return still
    const m = new Float64Array(16 * frames)
    const so_far: Motion = { pieces: inOrder(), length: clip.length }
    for (let f = 0; f < frames; f++) { applyPose(rig, clip, f, { limbs, springs: so_far }); m.set(o.matrixWorld.elements, f * 16) }
    return { m, moves: true }
  }

  for (const { spring, root } of groups) {
    const above = (i: number): Set<number> => { const s = new Set<number>(); for (let k = rig.nodes[i]!.parent; k >= 0; k = rig.nodes[k]!.parent) s.add(k); return s }
    const members = [root]
    if (spring.chain) {
      const inside = new Set(members)
      // A part with a spring of its own starts again from there.
      rig.nodes.forEach((n, i) => { if (inside.has(n.parent) && !n.follows && !own.has(`${n.key}|${spring.kind}`)) { inside.add(i); members.push(i) } })
    }
    const over = above(root)
    const held = pinned.some((l) => over.has(l.upper) && ![l.upper, l.middle, l.end].includes(root))
    const carrier = rig.nodes[root]!.object.parent
    let start = times(held ? posed(carrier) : rig.nodes[root]!.object === rig.root ? still : final(carrier), local(rig.nodes[root]!.object), frames)
    // A part that is moved by one spring and turned by another turns about the place it was moved to.
    for (const p of pieces) if (p.node === root) start = swung(start, p)

    // While an animation goes round, the whole body may have turned. The swing goes on from there.
    const lap = clip.loop ? turned(rig, clip, root, local, frames) : undefined
    const goals = new Map<number, Path>()
    const made = new Map<number, Making>()
    for (const i of members) {
      const n = rig.nodes[i]!
      let goal = start
      if (i !== root) {
        const between: Object3D[] = []
        for (let o: Object3D = n.object; o !== rig.nodes[n.parent]!.object; o = o.parent!) between.unshift(o)
        goal = between.reduce((path, o) => times(path, local(o), frames), goals.get(n.parent)!)
      }
      goals.set(i, goal)
      const parent = i === root ? undefined : made.get(n.parent)
      const depth = parent ? parent.depth + 1 : 0
      const piece: Making = { spring, node: i, parent, depth, above: above(i), x: new Float64Array(3 * frames), v: new Float64Array(3 * frames) }
      follow(rig, clip, piece, goal, local(n.object), start, weights[root], lap, clamp)
      made.set(i, piece)
    }
    pieces.push(...made.values())
    finals.clear()
  }
  return { pieces: inOrder(), length: clip.length }
}

/** How far the body has turned from the first frame to the last: the topmost part above this one that has keys. */
function turned(rig: Rig, clip: Clip, i: number, local: (o: Object3D) => Path, frames: number): Quaternion {
  let top = -1
  for (let k = i; k >= 0; k = rig.nodes[k]!.parent) if ((['q', 'p'] as const).some((c) => clip.tracks[trackId(rig.nodes[k]!.key, c)])) top = k
  if (top < 0) return new Quaternion()
  let path: Path | undefined
  for (let o: Object3D | null = rig.nodes[top]!.object; o; o = o === rig.root ? null : o.parent) path = path ? times(local(o), path, frames) : local(o)
  if (!path?.moves) return new Quaternion()
  const q = angles(path, frames)
  return fromTurn(new Vector3(...turnBetween(at4(q, 0), at4(q, frames - 1))))
}

/**
 * Lets one piece swing around its goal, and writes how far it is off at every frame. Being carried pushes a
 * chain as a whole, from where it is fixed (`first`): the pivot of a last short piece travels far, and by
 * itself it would be thrown round and round.
 */
function follow(rig: Rig, clip: Clip, piece: Making, goal: Path, own: Path, first: Path, body: Body | undefined, lap: Quaternion | undefined, clamp: Clamp | undefined): void {
  const { spring } = piece
  const n = clip.length
  if (!goal.moves && !first.moves) return
  const back = lap?.clone().invert()
  const q = angles(goal, n + 1)
  // A part that is moved goes by its own place.
  const by = spring.kind === 'move' ? goal : first
  const place = (f: number): V3 => { const k = by.moves ? f * 16 : 0; return [by.m[k + 12]!, by.m[k + 13]!, by.m[k + 14]!] }
  const w: V3[] = []
  const u: V3[] = []
  for (let f = 0; f < n; f++) {
    const [a, b] = [place(f), place(f + 1)]
    w.push(turnBetween(at4(q, f), at4(q, f + 1)).map((x) => x * clip.fps) as unknown as V3)
    u.push([(b[0] - a[0]) * clip.fps, (b[1] - a[1]) * clip.fps, (b[2] - a[2]) * clip.fps])
  }
  const round = (v: V3): V3 => new Vector3(...v).applyQuaternion(back!).toArray()
  // The push at each frame. A loop comes from its own last frame; anything else starts calm.
  const push = new Float64Array(3 * n)
  for (let f = 0; f < n; f++) {
    const [w0, u0] = f ? [w[f - 1]!, u[f - 1]!] : back ? [round(w[n - 1]!), round(u[n - 1]!)] : [w[0]!, u[0]!]
    const k = by.moves ? f * 16 : 0
    const [x, y, z] = body ? body.middle.toArray() : [0, 0, 0]
    const arm: V3 = [0, 1, 2].map((r) => by.m[k + r]! * x + by.m[k + 4 + r]! * y + by.m[k + 8 + r]! * z) as unknown as V3
    push.set(kick(spring.kind, [w[f]![0] - w0[0], w[f]![1] - w0[1], w[f]![2] - w0[2]], [u[f]![0] - u0[0], u[f]![1] - u0[1], u[f]![2] - u0[2]], arm, body?.spread), f * 3)
  }
  const speed = spring.speed * SLOWER ** piece.depth
  let { bounce } = spring
  let [a, b, c, d] = coast(speed, bounce, 1 / clip.fps)
  const s = new Float64Array(6)
  const hold = clamp?.(piece.node, spring.kind)
  const stop = hold && stopper(piece, goal, own, hold)
  const above = piece.parent?.stopped
  const mine = stop || above ? (piece.stopped = new Float64Array(6 * (n + 1))) : undefined
  const hardly = quiet(rig, spring.kind) * 0.01
  let touched = false
  /** Goes through the animation once. Going `again`, it ends as soon as it comes along like the time before, and says so. */
  const run = (again = false): boolean => {
    let same = 0
    for (let f = 0; f <= n; f++) {
      for (let k = 0; f > 0 && k < 3; k++) {
        const v = s[k + 3]! + push[(f - 1) * 3 + k]!
        const x = s[k]!
        s[k] = a * x + b * v
        s[k + 3] = c * x + d * v
      }
      if (mine) {
        // Whatever stops the part above stops this one along with it.
        for (let k = 0; k < 6; k++) s[k]! += mine[f * 6 + k] = above?.[f * 6 + k] ?? 0
        if (stop?.(f, s, mine)) touched = true
      }
      same = again && Math.hypot(s[0]! - piece.x[f * 3]!, s[1]! - piece.x[f * 3 + 1]!, s[2]! - piece.x[f * 3 + 2]!) < hardly ? same + 1 : 0
      piece.x.set(s.subarray(0, 3), f * 3)
      piece.v.set(s.subarray(3), f * 3)
      // In the same place twice in a row is at the same speed too, and then the rest is there already.
      if (same > 1) return true
    }
    return false
  }
  run()
  if (back) {
    // One lap turns a start into an end by a fixed rule, so the start that comes out where it began can be
    // solved for. Against a stop there is no such rule, and it goes round until it repeats.
    if (!touched) {
      s.set(settle(s, coast(speed, bounce, n / clip.fps), lap!))
      run()
    }
    for (let laps = 1; touched; laps++) {
      const last = piece.x.slice()
      for (const k of [0, 3]) new Vector3().fromArray(s, k).applyQuaternion(back).toArray(s, k)
      if (run(true)) break
      // By now every start is forgotten. What bounces off its stops differently each time gets a little less bounce.
      if (laps * n < Math.min(6000, 3 * n + (10 * clip.fps) / (damping(bounce) * 2 * Math.PI * speed))) continue
      if (bounce < 0.01) {
        // It never will. This lap began where the one before ended, so going over from this to that closes the seam.
        for (let f = 1; f <= n; f++) {
          const now = new Vector3().fromArray(piece.x, f * 3)
          const then = new Vector3().fromArray(last, f * 3)
          now.lerp(spring.kind === 'turn' ? counted(then, now) : then, f / n).toArray(piece.x, f * 3)
        }
        break
      }
      laps = 0
      bounce *= 0.8
      ;[a, b, c, d] = coast(speed, bounce, 1 / clip.fps)
    }
  }
  if (spring.amount !== 1) for (let k = 0; k < piece.x.length; k++) piece.x[k]! *= spring.amount
}

/** Finds the start (place and speed) that one lap brings back to itself, where `end` is what a calm start becomes. */
function settle(end: Float64Array, [a, b, c, d]: readonly [number, number, number, number], lap: Quaternion): number[] {
  const m = new Matrix4().makeRotationFromQuaternion(lap).elements
  const rows = Array.from({ length: 6 }, (_, r) => Array.from({ length: 7 }, (_, k) => {
    if (k === 6) return end[r]!
    const turn = Math.floor(r / 3) === Math.floor(k / 3) ? m[(k % 3) * 4 + (r % 3)]! : 0
    const swings = r % 3 === k % 3 ? [[a, b], [c, d]][Math.floor(r / 3)]![Math.floor(k / 3)]! : 0
    return turn - swings
  }))
  for (let k = 0; k < 6; k++) {
    let best = k
    for (let r = k + 1; r < 6; r++) if (Math.abs(rows[r]![k]!) > Math.abs(rows[best]![k]!)) best = r
    ;[rows[k], rows[best]] = [rows[best]!, rows[k]!]
    for (let r = 0; r < 6; r++) {
      if (r === k) continue
      const t = rows[r]![k]! / rows[k]![k]!
      for (let j = k; j < 7; j++) rows[r]![j]! -= t * rows[k]![j]!
    }
  }
  return rows.map((row, k) => row[6]! / row[k]!)
}

/** The same turn, counted so that it comes nearest to another one: 190 degrees one way are 170 the other way. */
function counted(turn: Vector3, to: Vector3): Vector3 {
  const size = turn.length()
  return size < 1e-6 ? turn.clone() : turn.clone().multiplyScalar(1 + (2 * Math.PI * Math.round((to.dot(turn) / size - size) / (2 * Math.PI))) / size)
}

/**
 * Keeps a piece inside what its joint allows, and takes away the speed that pushes further out. Only the
 * swing is held, never the keys: where they go too far themselves, it may go just as far, but not further.
 * What it did to place and speed is added to `did`.
 */
function stopper(piece: Making, goal: Path, own: Path, hold: Hold): (f: number, s: Float64Array, did: Float64Array) => boolean {
  const { amount, kind } = piece.spring
  const scale = Math.max(amount, 1e-6)
  const [up, inside, spun] = [new Matrix4(), new Matrix4(), new Matrix4()]
  const [p, x, before] = [new Vector3(), new Vector3(), new Vector3()]
  const [q, base, turn] = [new Quaternion(), new Quaternion(), new Quaternion()]
  const keyed = (f: number): void => { p.setFromMatrixPosition(inside.fromArray(own.m, f * 16)); q.fromArray(own.q!, f * 4); inside.invert() }
  if (!own.moves) keyed(0)
  /** How much of the way out is no further than the keys go in that direction. */
  const room = (out: Vector3, keys: Vector3): number => Math.min(1, Math.max(0, out.dot(keys)) / Math.max(out.lengthSq(), 1e-24))
  /** The joint's own turn on the frame before, and that of its keys. */
  const was = new Quaternion()
  const put = new Quaternion()
  let began = false
  /** It is on its way through a place where only its keys could go. */
  let through = false
  /** The same turn the other way round. */
  const round = (way: Vector3): Vector3 => way.clone().multiplyScalar(1 - (2 * Math.PI) / Math.max(way.length(), 1e-6))
  /** Whether the joint can turn away from its keys like this without leaving its range on the way. The last `spare` of it does not count. */
  const open = (way: Vector3, spare = 0): boolean => {
    const steps = Math.ceil(way.length() / STEP)
    for (let k = 1; k < steps * (1 - spare / way.length()); k++) {
      const wanted = fromTurn(way.clone().multiplyScalar(k / steps)).multiply(q)
      const allowed = wanted.clone()
      if (hold(allowed, p) && allowed.angleTo(wanted) > STEP / 3) return false
    }
    return true
  }
  /** Where the joint stops on its way to `free`, or nothing when it can go there. */
  const held = (f: number, free: Quaternion): Quaternion | undefined => {
    const kept = free.clone()
    if (!hold(kept, p)) { through = false; return undefined }
    const far = Math.max(was.angleTo(free), STEP)
    const flips = f > 0 && was.angleTo(kept) > far
    /** Keys that came back into the range may have left it outside. */
    const left = flips && hold(was.clone(), p)
    if (flips && !left) {
      // A fast swing went past the middle of the back, where the other side is nearer. It stays on the side it came from.
      kept.copy(was)
      for (let k = Math.ceil(far / STEP); k > 0; k--) {
        const next = kept.clone().rotateTowards(free, STEP)
        hold(next, p)
        if (next.angleTo(kept) > STEP * 2) break
        kept.copy(next)
      }
    }
    const keys = q.clone()
    const broken = hold(keys, p)
    const over = apart(keys, q)
    const [now, wanted] = [was.angleTo(q), free.angleTo(q)]
    const nearer = f > 0 && wanted < now
    if (broken) {
      const out = apart(kept, free)
      kept.premultiply(fromTurn(out.multiplyScalar(room(out, over))))
      // It may not be thrown from them into the range either: it would never come to rest.
      if (!nearer && wanted < free.angleTo(kept)) kept.copy(q)
    }
    // Keys may go where the joint cannot, and then a stop may keep the swing from coming back to them. It follows
    // them through when they are far out, when they went round through its blocked back, and when it still hangs
    // at a stop while they rest already. Once on its way it goes on until it is inside again.
    if (nearer) {
      const stuck = now - kept.angleTo(q) < (now - wanted) / 10
      const way = apart(q, was)
      const hangs = put.angleTo(q) < 1e-6 && was.angleTo(kept) < 1e-4
      const inside = was.clone()
      hold(inside, p)
      if (stuck && !open(way) && (hangs || open(round(way), inside.angleTo(was)))) through = true
      if (through || (stuck && over.length() > FAR)) return undefined
    }
    // From outside it is led in, no faster than it swings.
    if (f && (left || broken)) kept.copy(was.clone().rotateTowards(kept, far))
    return kept.angleTo(free) < 1e-6 ? undefined : kept
  }
  /** Whether the joint can turn from its keys to `at` the other way round, and on through as many `rounds`. */
  const goesRound = (at: Quaternion, rounds: number): boolean => {
    const short = apart(q, at)
    return open(round(short)) && (rounds < 2 || open(short))
  }
  return (f, s, did) => {
    if (own.moves) keyed(f)
    x.fromArray(s, 0).multiplyScalar(scale)
    // The part above, where the same spring has taken it.
    if (piece.parent) before.fromArray(piece.parent.x, f * 3)
    up.fromArray(goal.m, goal.moves ? f * 16 : 0).multiply(inside).setPosition(0, 0, 0)
    let near: Vector3
    let from = x
    if (kind === 'turn') {
      up.premultiply(spun.makeRotationFromQuaternion(fromTurn(before, base)))
      const free = turnInside(up, fromTurn(x, turn).multiply(base.clone().invert())).multiply(q).normalize()
      // A new lap starts where the last one ended, and there it was held already.
      const kept = !f && began && was.angleTo(free) < 1e-4 ? undefined : held(f, free)
      began = true
      was.copy(kept ?? free)
      put.copy(q)
      near = kept ? counted(apart(UNTURNED, turnOutside(up, kept.multiply(q.clone().invert())).multiply(base)), x) : x.clone()
      // Flung further than half round it goes on counting from where it was. Most joints cannot go round like
      // that, and would be pulled into their stop for ever: they come back the way they can.
      const short = counted(near, before)
      const rounds = Math.round(near.distanceTo(short) / (2 * Math.PI))
      if (rounds && !goesRound(was, rounds)) near = short
      else if (!kept) return false
      from = counted(x, near)
    } else {
      const free = p.clone().add(x.clone().sub(before).applyMatrix4(up.clone().invert()))
      const kept = free.clone()
      if (!hold(q, kept)) return false
      const keys = p.clone()
      const over = hold(q, keys) ? p.clone().sub(keys) : new Vector3()
      const out = free.clone().sub(kept)
      const k = room(out, over)
      if (k > 1 - 1e-9) return false
      near = kept.addScaledVector(out, k).sub(p).applyMatrix4(up).add(before)
    }
    const out = from.clone().sub(near)
    for (const [k, c] of out.toArray().entries()) did[f * 6 + k]! -= c / scale
    if (out.length() > 1e-9) {
      out.normalize()
      // The stop of a joint moves along with the part above.
      const along = piece.parent ? out.dot(before.fromArray(piece.parent.v, f * 3)) : 0
      const less = Math.max(0, x.fromArray(s, 3).dot(out) - along)
      for (const [k, c] of out.toArray().entries()) { s[k + 3]! -= less * c; did[f * 6 + 3 + k]! -= less * c }
    }
    near.divideScalar(scale).toArray(s, 0)
    return true
  }
}

const UNTURNED = new Quaternion()
const apart = (a: Quaternion, b: Quaternion): Vector3 => new Vector3(...turnBetween(a.toArray() as unknown as Q4, b.toArray() as unknown as Q4))

// ---------- what came out ----------

export interface Measured {
  /** Degrees, or the model's own units for a place. */
  readonly biggest: number
  readonly at: number
  /** From the last push of the animation until it is quiet. Undefined when it never is, like in a lively loop. */
  readonly calmAfter: number | undefined
  /** It has not come to rest on the last frame of an animation that ends there. */
  readonly swinging: boolean
  /** Frames to add so that it does. */
  readonly missing: number
  /** Something pushes it, but its joint has no room to swing in. */
  readonly held: boolean
}

/** How much one spring swings, and how long it takes to come to rest. */
export function measureSwing(rig: Rig, clip: Clip, springs: readonly Spring[], id: string, limbs: readonly Limb[] = rig.limbs, clamp?: Clamp): Measured {
  const none: Measured = { biggest: 0, at: 0, calmAfter: 0, swinging: false, missing: 0, held: false }
  /** The last frame that still swings is `loud`. After the end it takes `more` seconds until the last of it has faded. */
  const look = (c: Clip, free = false): { biggest: number; at: number; loud: number; more: number } | undefined => {
    const mine = swing(rig, c, springs, limbs, free ? undefined : clamp)?.pieces.filter((p) => p.spring.id === id)
    const spring = mine?.[0]?.spring
    if (!mine || !spring) return undefined
    const out = { biggest: 0, at: 0, loud: -1, more: 0 }
    const low = quiet(rig, spring.kind)
    for (const p of mine) {
      const fades = damping(spring.bounce) * 2 * Math.PI * spring.speed * SLOWER ** p.depth
      let left = 0
      for (let f = 0; f <= c.length; f++) {
        const x = Math.hypot(p.x[f * 3]!, p.x[f * 3 + 1]!, p.x[f * 3 + 2]!)
        if (x > out.biggest && f <= clip.length) { out.biggest = x; out.at = f }
        if (x > low) out.loud = Math.max(out.loud, f)
        left = Math.max(x, left * Math.exp(-fades / c.fps))
      }
      if (left > low) out.more = Math.max(out.more, Math.log(left / low) / fades)
    }
    return out
  }
  const now = look(clip)
  if (!now) return none
  const turns = springs.find((s) => s.id === id)?.kind === 'turn'
  const biggest = turns ? (now.biggest * 180) / Math.PI : now.biggest
  const held = clamp !== undefined && now.loud < 0 && (look(clip, true)?.loud ?? -1) >= 0
  // The last frame on which anything the keys move still moves.
  const moving = Object.entries(clip.tracks).reduce((last, [key, t]) => {
    if (key.endsWith('|w')) return last
    let k = t.length - 1
    while (k > 0 && t[k]!.v.every((x, c) => Math.abs(x - t[k - 1]!.v[c]!) < 1e-6)) k--
    return Math.max(last, t[k]?.f ?? 0)
  }, 0)
  if (clip.loop) return { biggest, at: now.at, calmAfter: now.loud >= clip.length ? undefined : Math.max(0, now.loud + 1 - moving) / clip.fps, swinging: false, missing: 0, held }
  // A spring may swing through zero just at the end, so look a little further than the last frame.
  for (const seconds of [4, 20]) {
    const end = clip.length + Math.ceil(seconds * clip.fps)
    const longer = look({ ...clip, length: end })!
    let { loud } = longer
    if (loud >= end - 1) {
      if (seconds < 20) continue
      // By now it only fades, and how fast is known. Longer than a minute and a half is the same as for ever.
      loud = clip.length + Math.ceil(Math.min(90, seconds + longer.more) * clip.fps)
    }
    const missing = Math.max(0, loud + 1 - clip.length)
    return { biggest, at: now.at, calmAfter: Math.max(0, loud + 1 - moving) / clip.fps, swinging: missing > 0, missing, held }
  }
  return none
}

/** Writes springs into keys, few enough to edit, and switches them off for this animation so nothing swings twice. */
export function bakeSprings(rig: Rig, clip: Clip, springs: readonly Spring[], ids: readonly string[], limbs: readonly Limb[] = rig.limbs, clamp?: Clamp): Clip {
  const motion = swing(rig, clip, springs, limbs, clamp)
  const tracks = { ...clip.tracks }
  const mine = (motion?.pieces ?? []).filter((p) => ids.includes(p.spring.id) && (p.x.some((x) => Math.abs(x) > 1e-6) || p.parent?.x.some((x) => Math.abs(x) > 1e-6)))
  if (motion && mine.length) {
    const keys = new Map(mine.map((p) => [p, [] as Key[]]))
    for (let f = 0; f <= clip.length; f++) {
      applyPose(rig, clip, f, {
        limbs, springs: motion,
        // Read as soon as it swings: a pin may bend the same part afterwards, and keeps doing so.
        onSwing: (p) => {
          const o = rig.nodes[p.node]!.object
          keys.get(p)?.push({ f, v: (p.spring.kind === 'turn' ? o.quaternion : o.position).toArray(), e: 'linear' })
        },
      })
    }
    for (const [p, dense] of keys) {
      const channel: Channel = p.spring.kind === 'turn' ? 'q' : 'p'
      const id = trackId(rig.nodes[p.node]!.key, channel)
      const rest = restValue(rig, p.node, channel)
      const track = reduceTrack(dense, channel === 'q', tolerance(rig, id), clip.loop ? clip.length : undefined)
      if (track.length > 1 || track[0]!.v.some((x, k) => Math.abs(x - rest[k]!) > 1e-6) || tracks[id]) tracks[id] = track
    }
  }
  return { ...clip, tracks, springsOff: [...new Set([...(clip.springsOff ?? []), ...ids])] }
}
