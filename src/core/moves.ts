// Tools for action: whole-body spins and flips, speed, and building one move out of others.
// Each takes a clip and gives back a new one. Frames are the clip's own.
import { MathUtils, Quaternion, Vector3 } from 'three'
import { mapHolds, setFps } from './clip'
import { reduceTrack, sampleTrack, setKey } from './curve'
import { worldPos, worldRot } from './ik'
import { applyPose, readChannel, restValue } from './pose'
import type { HumanSlot, Limb, Rig } from './rig'
import { newId, parseTrackId, trackId, type Channel, type Clip, type Ease, type Key, type Pin, type Track } from './types'

const UP = new Vector3(0, 1, 0)
const soft = MathUtils.smoothstep
const isTurn = (id: string): boolean => id.endsWith('|q')

// ---------- parts of the body ----------

export const PARTS = ['upper body', 'legs', 'left arm', 'right arm', 'left leg', 'right leg', 'head'] as const
export type BodyPart = (typeof PARTS)[number]

/** Every bone of a part, with fingers, sleeves and whatever else hangs from it. */
export function partBones(rig: Rig, part: BodyPart): number[] {
  const slot = (...names: HumanSlot[]): number | undefined => names.map((n) => rig.human.get(n)).find((i) => i !== undefined)
  const under = (tops: readonly (number | undefined)[]): number[] => {
    const hit = new Set(tops.filter((i): i is number => i !== undefined))
    // Parents always come before their children.
    rig.nodes.forEach((n, i) => { if (hit.has(n.parent)) hit.add(i) })
    return [...hit].sort((a, b) => a - b)
  }
  const arm = (s: 'left' | 'right'): number | undefined => slot(`${s}:shoulder`, `${s}:upperArm`)
  const leg = (s: 'left' | 'right'): number | undefined => slot(`${s}:upperLeg`)
  if (part === 'left arm' || part === 'right arm') return under([arm(part === 'left arm' ? 'left' : 'right')])
  if (part === 'left leg' || part === 'right leg') return under([leg(part === 'left leg' ? 'left' : 'right')])
  if (part === 'legs') return under([leg('left'), leg('right')])
  if (part === 'head') return under([slot('center:neck', 'center:head')])
  const hips = slot('center:hips')
  if (hips === undefined) return []
  const legs = new Set(under([leg('left'), leg('right')]))
  return under([hips]).filter((i) => i !== hips && !legs.has(i))
}

/** The node that carries the whole body: the hips, or whatever is moved instead. */
export function bodyNode(rig: Rig, clip: Clip): number {
  const moved = rig.nodes.findIndex((n) => clip.tracks[trackId(n.key, 'p')])
  return rig.human.get('center:hips') ?? Math.max(0, moved)
}

// ---------- rewriting tracks ----------

/** How far a track may drift when keys are thinned out: about half a degree, or a few millimetres. */
export function tolerance(rig: Rig, id: string): number {
  const { node, channel } = parseTrackId(id)
  if (channel === 'q') return 0.009
  if (channel !== 'p') return 0.01
  const parent = rig.nodes[rig.byKey.get(node) ?? -1]?.object.parent
  return (rig.height * 0.0015) / (parent ? Math.max(1e-9, parent.getWorldScale(new Vector3()).x) : 1)
}

/** Recorded motion has a key on nearly every frame. Hand-made motion has a few, and should keep only a few. */
const recorded = (t: Track): boolean => t.length > 8 && t.length > (t.at(-1)!.f - t[0]!.f) * 0.5

/** Gives the frames from `a` to `b` new values and leaves the rest of the track alone. */
function rewrite(rig: Rig, clip: Clip, id: string, a: number, b: number, value: (f: number, now: number[]) => readonly number[], rest: readonly number[]): Clip {
  const quat = isTurn(id)
  const was: Track = clip.tracks[id] ?? [{ f: 0, v: rest, e: 'auto' }]
  const loop = clip.loop ? clip.length : undefined
  let [from, to] = [Math.max(0, Math.round(a)), Math.min(clip.length, Math.round(b))]
  const [first, last] = [from, to]
  const few = !recorded(was)
  // Curves between two keys far apart would bend when one is added, so the whole stretch is redone.
  if (few) {
    from = was.findLast((k) => k.f <= from)?.f ?? from
    to = was.find((k) => k.f >= to)?.f ?? to
  }
  const keys: Key[] = []
  for (let f = from; f <= to; f++) {
    const now = sampleTrack(was, f, quat, loop)
    keys.push({ f, v: f >= first && f <= last ? value(f, now) : now, e: 'linear' })
  }
  const before = was.filter((k) => k.f < from)
  const after = was.filter((k) => k.f > to)
  let mid: Track = few ? reduceTrack(keys, quat, tolerance(rig, id) * 0.5) : keys
  if (mid.length === 1 && keys.length > 1 && (before.length || after.length)) mid = [keys[0]!, keys.at(-1)!].map((k) => ({ ...k, e: 'auto' as Ease }))
  return { ...clip, tracks: { ...clip.tracks, [id]: [...before, ...mid, ...after] } }
}

/** Shows an older frame at each new one. `only` limits it to some tracks, which needs the length to stay. */
function retimeTracks(rig: Rig, clip: Clip, length: number, old: (f: number) => number, only?: ReadonlySet<string>): Record<string, Track> {
  const loop = clip.loop ? clip.length : undefined
  return Object.fromEntries(Object.entries(clip.tracks).map(([id, t]): [string, Track] => {
    if (only && !only.has(id)) return [id, t]
    if (t.length === 1) return [id, [{ ...t[0]!, f: 0 }]]
    const keys = Array.from({ length: length + 1 }, (_, f): Key => ({ f, v: sampleTrack(t, Math.min(clip.length, Math.max(0, old(f))), isTurn(id), loop), e: 'linear' }))
    return [id, recorded(t) ? keys : reduceTrack(keys, isTurn(id), tolerance(rig, id) * 0.5)]
  }))
}

const weightOf = (f: number, from: number, to: number, fade: number): number =>
  (fade <= 0 ? (f >= from && f <= to ? 1 : 0) : soft(f, from - fade, from) * (1 - soft(f, to, to + fade)))

export interface Spread {
  readonly from: number
  readonly to: number
  /** Frames before and after over which it wears off. */
  readonly fade: number
  /** Hold exactly this value, instead of adding the same change to whatever is there. */
  readonly same?: boolean
}

/** Makes a change on one frame count for the frames around it too, on top of the motion that is there. */
export function spreadKey(rig: Rig, clip: Clip, id: string, frame: number, value: readonly number[], rest: readonly number[], o: Spread): Clip {
  const quat = isTurn(id)
  const [to, by] = [new Quaternion(), new Quaternion()]
  const here = clip.tracks[id] ? sampleTrack(clip.tracks[id]!, frame, quat, clip.loop ? clip.length : undefined) : [...rest]
  if (quat) by.fromArray(here).invert().multiply(to.fromArray(value as number[]))
  return rewrite(rig, clip, id, o.from - o.fade, o.to + o.fade, (f, now) => {
    const w = weightOf(f, o.from, o.to, o.fade)
    if (!quat) return now.map((x, k) => x + (o.same ? value[k]! - x : value[k]! - here[k]!) * w)
    const q = new Quaternion().fromArray(now)
    return q.slerp(o.same ? to : q.clone().multiply(by), w).toArray()
  }, rest)
}

// ---------- moving the whole body ----------

interface Spot { readonly p: Vector3; readonly q: Quaternion }

/** Moves the body in the scene, frame by frame. `change` gets where it is and says where it should be. */
function moveBody(rig: Rig, clip: Clip, a: number, b: number, change: (f: number, now: Spot) => Spot, turns = true): Clip {
  const i = bodyNode(rig, clip)
  const n = rig.nodes[i]!
  const [from, to] = [Math.max(0, Math.floor(a)), Math.min(clip.length, Math.ceil(b))]
  const spots = new Map<number, { p: number[]; q: number[] }>()
  for (let f = from; f <= to; f++) {
    applyPose(rig, clip, f, { ignorePins: true })
    const o = n.object
    const next = change(f, { p: worldPos(o), q: worldRot(o) })
    const up = o.parent
    spots.set(f, { p: (up ? up.worldToLocal(next.p.clone()) : next.p).toArray(), q: (up ? worldRot(up).invert().multiply(next.q) : next.q).toArray() })
  }
  let next = rewrite(rig, clip, trackId(n.key, 'p'), from, to, (f) => spots.get(f)!.p, restValue(rig, i, 'p'))
  if (turns) next = rewrite(rig, next, trackId(n.key, 'q'), from, to, (f) => spots.get(f)!.q, restValue(rig, i, 'q'))
  return next
}

export const SPINS = ['turn', 'backflip', 'frontflip', 'side-flip'] as const
export interface Spin {
  readonly from: number
  readonly to: number
  readonly kind: (typeof SPINS)[number]
  /** Whole turns. Minus goes the other way. Only `turn` may end part of the way round. */
  readonly turns: number
  /** turn: degrees the body tips over while it goes round, and which way the head goes (0 ahead, 90 to its left). */
  readonly lean?: number
  readonly leanTo?: number
  /** 0 is the same speed throughout, 1 starts and stops softly. */
  readonly softness?: number
  /** How much higher the body goes halfway, in the model's units. */
  readonly hop?: number
  /** Where it ends up, as a distance in the scene. */
  readonly travel?: Vector3
}

/** Turns the whole body over or round, on top of whatever the arms, legs and hips already do. */
export function spin(rig: Rig, clip: Clip, o: Spin): Clip {
  const span = o.to - o.from
  if (span < 1) throw new Error('A spin needs at least two frames.')
  const part = Math.abs(o.turns - Math.round(o.turns)) > 1e-6
  if (part && o.kind !== 'turn') throw new Error('A flip has to go all the way round, or it ends upside down. Use a whole number of turns.')
  if ((Math.abs(o.turns) * 360) / span > 120) throw new Error(`That is ${Math.round((Math.abs(o.turns) * 360) / span)} degrees every frame, too fast to see which way it goes. Use more frames, or raise the frame rate.`)
  if (clip.pins.some((p) => p.start < o.to && (p.end ?? clip.length + 1) > o.from)) throw new Error('A hand or foot is pinned during this spin and would be left behind. Unpin it there first.')
  const about = { turn: UP, backflip: rig.leftward.clone().negate(), frontflip: rig.leftward, 'side-flip': rig.forward.clone().negate() }[o.kind]
  const head = rig.forward.clone().applyAxisAngle(UP, MathUtils.degToRad(o.leanTo ?? 0))
  const tilt = new Vector3().crossVectors(UP, head)
  const lean = o.kind === 'turn' ? MathUtils.degToRad(o.lean ?? 0) : 0
  // The body leans in a little before the turn and comes upright a little after it.
  const ramp = Math.min(clip.fps * 0.1, span * 0.25)
  const k = MathUtils.clamp(o.softness ?? 0.5, 0, 1) / (Math.PI * 2)
  const travel = o.travel ?? new Vector3()
  applyPose(rig, clip, o.to, { ignorePins: true })
  const pivot = worldPos(rig.nodes[bodyNode(rig, clip)]!.object)
  const rest = part || travel.lengthSq() > 0
  const back = part ? new Quaternion().setFromAxisAngle(UP, Math.PI * 2 * o.turns) : new Quaternion()
  return moveBody(rig, clip, lean ? o.from - ramp * 0.6 : o.from, rest ? clip.length : lean ? o.to + ramp : o.to, (f, now) => {
    const u = MathUtils.clamp((f - o.from) / span, 0, 1)
    const angle = Math.PI * 2 * o.turns * (u - Math.sin(u * Math.PI * 2) * k)
    const q = now.q.clone().premultiply(u < 1 ? new Quaternion().setFromAxisAngle(about, angle) : back)
    if (lean) q.premultiply(new Quaternion().setFromAxisAngle(tilt, lean * soft(f, o.from - ramp * 0.6, o.from + ramp) * (1 - soft(f, o.to - ramp, o.to + ramp))))
    const p = u < 1 ? now.p.clone() : now.p.clone().sub(pivot).applyQuaternion(back).add(pivot)
    p.addScaledVector(travel, u).y += (o.hop ?? 0) * 4 * u * (1 - u)
    return { p, q }
  })
}

/** Makes the body cover more or less ground between two frames. What comes after moves along. */
export function scaleTravel(rig: Rig, clip: Clip, from: number, to: number, times: number): Clip {
  const node = rig.nodes[bodyNode(rig, clip)]!
  const at = (f: number): Vector3 => { applyPose(rig, clip, f, { ignorePins: true }); return worldPos(node.object).setY(0) }
  const start = at(from)
  const more = at(to).sub(start).multiplyScalar(times - 1)
  return moveBody(rig, clip, from, clip.length, (f, { p, q }) => ({ q, p: p.add(f >= to ? more : p.clone().setY(0).sub(start).multiplyScalar(times - 1)) }), false)
}

/** Turns a whole animation to face another way, path and all, about the spot where it starts. */
export function turnAll(rig: Rig, clip: Clip, degrees: number): Clip {
  applyPose(rig, clip, 0, { ignorePins: true })
  const start = worldPos(rig.nodes[bodyNode(rig, clip)]!.object)
  const turn = new Quaternion().setFromAxisAngle(UP, MathUtils.degToRad(degrees))
  const move = (p: Vector3): Vector3 => p.sub(start).applyQuaternion(turn).add(start)
  const pins = clip.pins.map((p) => ({ ...p, pos: move(new Vector3(...p.pos)).toArray(), rot: new Quaternion(...p.rot).premultiply(turn).toArray() as Pin['rot'] }))
  return { ...moveBody(rig, clip, 0, clip.length, (_, { p, q }) => ({ p: move(p), q: q.clone().premultiply(turn) })), pins }
}

// ---------- time ----------

/** Keeps only the frames from `from` to `to`. */
export function cut(clip: Clip, from: number, to: number): Clip {
  const length = to - from
  if (length < 1) throw new Error('Keep at least two frames.')
  const loop = clip.loop ? clip.length : undefined
  const tracks = Object.fromEntries(Object.entries(clip.tracks).map(([id, t]): [string, Track] => {
    let next: Track = t.filter((k) => k.f >= from && k.f <= to).map((k) => ({ ...k, f: k.f - from }))
    // Where a curve is cut through, every frame gets a key, so it keeps its shape.
    const fill = (a: number, b: number): void => { for (let f = Math.max(a, from); f <= Math.min(b, to); f++) if (!next.some((k) => k.f === f - from)) next = setKey(next, f - from, sampleTrack(t, f, isTurn(id), loop), 'linear') }
    if (t.length > 1) {
      if (!t.some((k) => k.f === from)) fill(from, t.find((k) => k.f > from)?.f ?? from)
      if (!t.some((k) => k.f === to)) fill(t.findLast((k) => k.f < to)?.f ?? to, to)
    }
    return [id, next.length ? next : [{ ...t[0]!, f: 0 }]]
  }))
  const pins = clip.pins
    .filter((p) => p.start <= to && (p.end ?? Infinity) > from)
    .map((p) => ({ ...p, start: Math.max(0, p.start - from), end: p.end === null || p.end > to ? null : p.end - from }))
  // Whatever was in hand at the first frame that is kept still is.
  return { ...clip, length, loop: false, tracks, pins, ...mapHolds(clip, (f) => (f > to ? undefined : Math.max(0, f - from))) }
}

/** The same motion on a new clock: `old` says which frame to show, `now` where an old one went. */
function reclock(rig: Rig, clip: Clip, length: number, old: (f: number) => number, now: (f: number) => number): Clip {
  const at = (f: number): number => Math.min(length, Math.round(now(f)))
  return {
    ...clip, length, tracks: retimeTracks(rig, clip, length, old),
    pins: clip.pins.map((p) => ({ ...p, start: at(p.start), end: p.end === null ? null : Math.max(at(p.start) + 1, at(p.end)) })),
    ...mapHolds(clip, at),
  }
}

/** Plays a stretch faster or slower. Over `ramp` frames at each end the speed changes gradually. */
export function changeSpeed(rig: Rig, clip: Clip, from: number, to: number, speed: number, ramp = 0): Clip {
  if (!(speed >= 0.05 && speed <= 20)) throw new Error('The speed has to be between 0.05 and 20.')
  if (to - from < 1) throw new Error('Choose at least two frames.')
  const edge = Math.min(ramp, (to - from) / 2)
  const at = (f: number): number => (f < from || f > to ? 1 : edge > 0 ? speed ** (soft(f, from, from + edge) * (1 - soft(f, to - edge, to))) : speed)
  const FINE = 32
  const clock = [0]
  for (let k = 0; k < clip.length * FINE; k++) clock.push(clock[k]! + 1 / FINE / at((k + 0.5) / FINE))
  const length = Math.max(1, Math.round(clock.at(-1)!))
  const fit = clock.at(-1)! / length
  const now = (f: number): number => clock[Math.round(f * FINE)]! / fit
  const old = (f: number): number => {
    const want = f * fit
    let [lo, hi] = [0, clock.length - 1]
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (clock[mid]! <= want) lo = mid; else hi = mid }
    return (lo + MathUtils.clamp((want - clock[lo]!) / Math.max(1e-9, clock[hi]! - clock[lo]!), 0, 1)) / FINE
  }
  return reclock(rig, clip, length, old, now)
}

/** Stops everything on one frame for a moment, the way games do when a hit lands. */
export function hitPause(rig: Rig, clip: Clip, frame: number, frames: number): Clip {
  return reclock(rig, clip, clip.length + frames, (f) => (f <= frame ? f : Math.max(frame, f - frames)), (f) => (f <= frame ? f : f + frames))
}

/** Some bones keep their pose from `from` to `to` while the rest goes on, and have caught up again at `caught`. */
export function keepStill(rig: Rig, clip: Clip, bones: readonly number[], from: number, to: number, caught: number): Clip {
  if (to <= from || caught <= to) throw new Error('The end has to come after the start, and catching up after that.')
  // Still, but not frozen: it drifts on a little.
  const drift = from + (to - from) * 0.08
  const old = (f: number): number => (f <= from || f >= caught ? f : f < to ? MathUtils.lerp(from, drift, (f - from) / (to - from)) : MathUtils.lerp(drift, caught, soft(f, to, caught)))
  const only = new Set(bones.flatMap((i) => (['q', 'p', 's'] as const).map((c) => trackId(rig.nodes[i]!.key, c))))
  return { ...clip, tracks: retimeTracks(rig, clip, clip.length, old, only) }
}

// ---------- building a move out of others ----------

export interface Layer {
  readonly bones: readonly number[]
  /** Frame of this clip where it starts. */
  readonly at: number
  /** Which frames of the other clip. */
  readonly from: number
  readonly to: number
  /** Frames to blend in and out. */
  readonly blend: number
  /** 1 is entirely the other motion. */
  readonly strength?: number
}

/** Some bones do what they do in another animation, for a while. Returns the last frame it touches as well. */
export function layer(rig: Rig, clip: Clip, source: Clip, o: Layer): { clip: Clip; end: number } {
  const pace = source.fps / clip.fps
  const end = Math.min(clip.length, o.at + Math.round((o.to - o.from) / pace))
  if (end - o.at < 1) throw new Error('There is no room for it there.')
  const blend = Math.min(o.blend, (end - o.at) / 2)
  const loop = source.loop ? source.length : undefined
  let next = clip
  for (const i of o.bones) {
    const id = trackId(rig.nodes[i]!.key, 'q')
    const other = source.tracks[id]
    if (!other && !clip.tracks[id]) continue
    const rest = restValue(rig, i, 'q')
    next = rewrite(rig, next, id, o.at, end, (f, now) => {
      const w = (o.strength ?? 1) * (blend > 0 ? soft(f, o.at, o.at + blend) * (1 - soft(f, end - blend, end)) : 1)
      const q = other ? sampleTrack(other, Math.min(o.to, o.from + (f - o.at) * pace), true, loop) : rest
      return new Quaternion().fromArray(now).slerp(new Quaternion().fromArray(q), w).toArray()
    }, rest)
  }
  return { clip: next, end }
}

/** The clip with its pins worked into the keys. */
export function withoutPins(rig: Rig, clip: Clip, limbs: readonly Limb[]): Clip {
  if (!clip.pins.length) return clip
  const pinned = limbs.filter((l) => clip.pins.some((p) => p.limb === l.id)).flatMap((l) => [l.upper, l.middle, l.end])
  const values = new Map(pinned.map((i) => [i, [] as number[][]]))
  for (let f = 0; f <= clip.length; f++) {
    applyPose(rig, clip, f, { limbs })
    for (const [i, v] of values) v.push(readChannel(rig, i, 'q'))
  }
  const tracks = Object.fromEntries([...values].map(([i, v]) => [trackId(rig.nodes[i]!.key, 'q'), v.map((q, f): Key => ({ f, v: q, e: 'linear' }))]))
  return { ...clip, pins: [], tracks: { ...clip.tracks, ...tracks } }
}

/** Which way the body faces, as a turn about the vertical from how the model was made. */
function heading(rig: Rig, i: number): number {
  const q = worldRot(rig.nodes[i]!.object).multiply(rig.nodes[i]!.restWorldQ.clone().invert())
  return 2 * Math.atan2(q.y, q.w)
}

export interface Join {
  /** Frames in which one turns into the other. They overlap, so the result is this much shorter. */
  readonly blend: number
  /** Degrees to turn the second one to its left. */
  readonly turn?: number
  /** Turn the second one so its hips start facing where the first one ends. */
  readonly face?: boolean
}

/** Plays `b` after `a`, from the place where `a` ends. Returns the frame where `b` starts as well. */
export function join(rig: Rig, first: Clip, second: Clip, o: Join, limbs: readonly Limb[] = rig.limbs): { clip: Clip; start: number } {
  const fps = Math.max(first.fps, second.fps)
  const [a, b] = [first, second].map((c) => ({ ...setFps(withoutPins(rig, c, limbs), fps), loop: false })) as [Clip, Clip]
  const blend = Math.max(1, Math.min(Math.round((o.blend * fps) / first.fps), a.length - 1, b.length - 1))
  const start = a.length - blend
  const i = bodyNode(rig, a)
  const body = rig.nodes[i]!
  const stand = (c: Clip, f: number): { p: Vector3; yaw: number } => { applyPose(rig, c, f); return { p: worldPos(body.object), yaw: heading(rig, i) } }
  const [end, begin] = [stand(a, start), stand(b, 0)]
  const turn = new Quaternion().setFromAxisAngle(UP, MathUtils.degToRad(o.turn ?? 0) + (o.face ? end.yaw - begin.yaw : 0))
  const there = moveBody(rig, b, 0, b.length, (_, { p, q }) => {
    const moved = p.clone().sub(begin.p).applyQuaternion(turn)
    return { p: new Vector3(end.p.x + moved.x, p.y, end.p.z + moved.z), q: q.clone().premultiply(turn) }
  })
  const length = start + b.length
  const tracks: Record<string, Track> = {}
  for (const id of new Set([...Object.keys(a.tracks), ...Object.keys(there.tracks)])) {
    const { node, channel } = parseTrackId(id)
    const n = rig.byKey.get(node)
    const rest = n === undefined ? [rig.morphs.find((m) => m.name === node)?.rest ?? 0] : restValue(rig, n, channel as Exclude<Channel, 'w'>)
    if (n === undefined && channel !== 'w') continue
    const [x, y] = [a.tracks[id], there.tracks[id]]
    const quat = isTurn(id)
    const show = (t: Track | undefined, f: number): number[] => (t ? sampleTrack(t, f, quat) : [...rest])
    const keys = Array.from({ length: length + 1 }, (_, f): Key => {
      const w = soft(f, start, a.length)
      const [p, q] = [w < 1 ? show(x, f) : [], w > 0 ? show(y, f - start) : []]
      const v = w <= 0 ? p : w >= 1 ? q : quat ? new Quaternion().fromArray(p).slerp(new Quaternion().fromArray(q), w).toArray() : p.map((s, k) => s + (q[k]! - s) * w)
      return { f, v, e: 'linear' }
    })
    tracks[id] = (x && recorded(x)) || (y && recorded(y)) ? keys : reduceTrack(keys, quat, tolerance(rig, id) * 0.5)
  }
  const swap = Math.round((start + a.length) / 2)
  const holds = [...(a.holds ?? []).filter((h) => h.f < swap), ...(b.holds ?? []).map((h) => ({ ...h, f: h.f === 0 ? swap : Math.max(swap, h.f + start) }))]
  return { clip: { ...first, fps, length, loop: false, tracks, pins: [], ...mapHolds({ ...first, holds }, (f) => f) }, start }
}

/** A new clip with its own name, so an experiment never costs the original. */
export const copyAs = (clip: Clip, name: string): Clip => ({ ...clip, id: newId('clip'), name })

// ---------- measuring ----------

export interface Speeds {
  readonly fastest: number
  /** In the model's units per second. */
  readonly peak: number
  /** Stretches at 45% of that or more: where a swing really is a swing. */
  readonly fast: readonly (readonly [number, number])[]
  readonly highest: number
  readonly lowest: number
}

/** How fast a point moves through the scene. `point` reads it once the model is posed. */
export function speeds(clip: Clip, point: (f: number) => Vector3): Speeds {
  const path = Array.from({ length: clip.length + 1 }, (_, f) => point(f).clone())
  const v = path.map((_, f) => {
    const [a, b] = [Math.max(0, f - 1), Math.min(clip.length, f + 1)]
    return (path[b]!.distanceTo(path[a]!) / (b - a)) * clip.fps
  })
  const top = (score: (f: number) => number): number => path.reduce((best, _, f) => (score(f) > score(best) ? f : best), 0)
  const fastest = top((f) => v[f]!)
  const fast: [number, number][] = []
  v.forEach((s, f) => {
    if (s < v[fastest]! * 0.45 || v[fastest]! === 0) return
    const last = fast.at(-1)
    if (last && f - last[1] === 1) last[1] = f
    else fast.push([f, f])
  })
  return { fastest, peak: v[fastest]!, fast, highest: top((f) => path[f]!.y), lowest: top((f) => -path[f]!.y) }
}
