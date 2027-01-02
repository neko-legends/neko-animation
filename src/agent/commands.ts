import { Quaternion, Vector3 } from 'three'
import * as C from '../core/clip'
import { fan, fingerOf, HAND_SHAPES, type FingerPose, type HandShape, type HandSide } from '../core/hands'
import { HELPER_PARTS, helperSays } from '../core/helpers'
import { FINGERS } from '../core/names'
import { POINTS, projector, skeletonOf, toJson, type Fit, type Point, type PointName, type Skeleton, type Solved } from '../core/openpose'
import { worldPos, worldRot } from '../core/ik'
import { bendAngle } from '../core/pose'
import { PARTS, partBones, SPINS, type BodyPart } from '../core/moves'
import type { Limb } from '../core/rig'
import { PRESETS, type Spring, type SpringShape } from '../core/springs'
import { byPart, WEIGHT_PARTS } from '../core/weights'
import { EASES, parseTrackId, type Clip, type ClipPicture, type Ease } from '../core/types'
import type { Editor, ExportFormat, WeightReport } from '../app/editor'
import type { Look, Viewport } from '../app/viewport'
import { dotSize, drawGrid, drawSkeleton, newCanvas, png, skeletonPng } from '../app/bones'
import { imageOf, readSkeleton } from '../app/pictures'
import type { Fault } from '../core/joints'
import { JOINT_KINDS, MAX_TIP, type Direction, type JointKind, type JointLimit, type Stop } from '../core/limits'
import { inspect } from './inspect'

/** What the host sends and gets back. Files travel as bytes; the host turns paths into bytes and back. */
export interface Reply { readonly result: unknown; readonly file?: { readonly name: string; readonly data: Uint8Array }; readonly picture?: Uint8Array }
export interface App {
  readonly ed: Editor
  readonly view: Viewport
  open(name: string, data: ArrayBuffer): Promise<void>
  baseName(): string
}

type Json = Record<string, unknown>
interface InFile { readonly name: string; readonly data: ArrayBuffer }
interface Schema { readonly type?: string; readonly description?: string; readonly enum?: readonly unknown[]; readonly items?: Schema; readonly properties?: Record<string, Schema>; readonly additionalProperties?: Schema | boolean; readonly required?: readonly string[]; readonly minItems?: number; readonly maxItems?: number }
interface Command {
  readonly about: string
  readonly args: Record<string, Schema>
  readonly required?: readonly string[]
  /** The host reads the files at `path` or `paths` into `files`, or writes the one at `path`. */
  readonly file?: 'in' | 'out'
  /** Not an edit, so it makes no undo step. */
  readonly quiet?: boolean
  run(app: App, args: any): unknown | Promise<unknown>
}

const num = (description: string): Schema => ({ type: 'number', description })
const int = (description: string): Schema => ({ type: 'integer', description })
const str = (description: string): Schema => ({ type: 'string', description })
const yes = (description: string): Schema => ({ type: 'boolean', description })
const one = (values: readonly string[], description: string): Schema => ({ type: 'string', enum: values, description })
const list = (items: Schema, description: string): Schema => ({ type: 'array', items, description })
const spot = (description: string): Schema => ({ type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: `${description} [left, up, forward] in metres, from the character's own point of view.` })
const TURN: Schema = {
  type: 'object', additionalProperties: false,
  description: 'Degrees away from the resting pose. pitch + bends forward, yaw + turns to the character\'s left, roll + tilts to its left.',
  properties: { pitch: num('+ forward'), yaw: num('+ to its left'), roll: num('+ tilts to its left') },
}
const FRAME = int('Frame to work on. Leave out for the current frame.')
const PATH = str('Full path on this computer.')
const LOOKS = ['front', 'back', 'left', 'right', 'top', 'three-quarter', 'keep'] as const

const VIEW = num('Side the picture shows, as degrees the viewer stands round to the character\'s left: 0 from the front (default), 90 from its left, 180 from behind, -90 from its right.')

const OVER = {
  over: { ...list({ type: 'integer' }, 'First and last frame this counts for, like [20, 34]. Use it to correct recorded motion, which has a key on every frame.'), minItems: 2, maxItems: 2 },
  fade: int('With over, or on its own around the frame: frames over which it wears off. Default 6.'),
  hold: yes('With over: exactly this pose all the way, instead of the same change added to the motion.'),
}
const STRETCH = { from: int('First frame. Default 0.'), to: int('Last frame. Default the end.') }
const PART = one(PARTS, 'Part of the body, with everything that hangs from it.')
const BONES = list({ type: 'string' }, 'Or these bones only.')

// ---------- finding things ----------

function another(ed: Editor, name: string): Clip {
  const c = ed.clips.find((x) => x.name === name)
  if (!c) throw new Error(`No animation called "${name}". There is: ${ed.clips.map((x) => x.name).join(', ')}.`)
  return c
}
function stretch(ed: Editor, a: { from?: number; to?: number }): [number, number] {
  const [from, to] = [a.from ?? 0, a.to ?? ed.clip.length]
  if (from < 0 || to > ed.clip.length || from >= to) throw new Error(`Frames ${from} to ${to} do not fit in this animation (0 to ${ed.clip.length}).`)
  return [from, to]
}
function some(ed: Editor, a: { part?: string; bones?: string[] }): number[] {
  if (!a.part === !a.bones) throw new Error('Give either "part" or "bones".')
  const found = a.bones ? a.bones.map((b) => free(ed, b)) : partBones(ed.rig, a.part as BodyPart)
  if (!found.length) throw new Error(`This model has no ${a.part}. Name the bones instead.`)
  return found
}
/** Lets a change count for more than one frame, only while it is made. */
function widely<T>(ed: Editor, a: { over?: number[]; fade?: number; hold?: boolean }, run: () => T): T {
  if (!a.over && a.fade === undefined) return run()
  const was = { reachOf: ed.reachOf, range: ed.range }
  if (a.over) stretch(ed, { from: Math.min(...a.over), to: Math.max(...a.over) })
  ed.reachOf = { mode: a.over ? (a.hold ? 'same' : 'range') : 'around', fade: Math.max(0, a.fade ?? 6) }
  if (a.over) ed.range = [Math.min(...a.over), Math.max(...a.over)]
  try { return run() } finally { Object.assign(ed, was) }
}
const short = (ed: Editor): Json => ({ animation: ed.clip.name, length: ed.clip.length, fps: ed.clip.fps, frame: ed.wholeFrame })

const plain = (s: string): string => s.toLowerCase().replace(/^mixamorig\d*:/, '').replace(/[^a-z0-9]/g, '')

function bone(ed: Editor, name: string): number {
  const { rig } = ed
  const exact = rig.byKey.get(name) ?? rig.nodes.findIndex((n) => n.label === name)
  if (exact >= 0) return exact
  const want = plain(name)
  for (const [slot, i] of rig.human) if (plain(slot.replace('center:', '')) === want) return i
  const same = rig.nodes.flatMap((n, i) => (plain(n.label) === want ? [i] : []))
  if (same.length === 1) return same[0]!
  const near = rig.nodes.filter((n) => plain(n.label).includes(want)).slice(0, 8).map((n) => n.label)
  throw new Error(`No bone called "${name}". ${near.length ? `Did you mean: ${near.join(', ')}?` : 'Use bones to list them.'}`)
}
/** A bone that can be posed. */
function free(ed: Editor, name: string): number {
  const i = bone(ed, name)
  if (!ed.byItself(i)) return i
  const { label, follows } = ed.rig.nodes[i]!
  throw new Error(`${label} is a helper bone and moves by itself. ${helperSays(ed.rig, i)} Use ${ed.rig.nodes[follows!.node]!.label} instead.`)
}
/** A bone, or a joint by the name people use: left knee, right wrist. */
function joint(ed: Editor, name: string): number {
  const named = ed.limits.nodes.find((i) => plain(ed.limits.nameOf(i)) === plain(name))
  return named ?? free(ed, name)
}
/** The directions a hinge turns about when it is named like the angles of turn. */
const HINGES: Readonly<Record<string, Direction>> = { pitch: [1, 0, 0], yaw: [0, 1, 0], roll: [0, 0, -1] }
const amount = (s: { by: number; unit: string }): string => `${Math.round(s.by * 10) / 10}${s.unit}`
const stopText = (s: Stop & { frame: number }): Json => ({ joint: s.joint, what: s.says, by: amount(s), limit: `${Math.round(s.limit)}${s.unit}`, frame: s.frame })
const faultText = (f: Fault) => ({ what: `${f.joint} ${f.says}. Repair it with joint {action: "fix"}, or free the joint if it is meant to`, where: f.joint, frames: [f.from, f.to] as const, amount: amount(f) })
function describeJoint(ed: Editor, i: number): Json {
  const own = ed.jointOf(i)
  return {
    joint: ed.limits.nameOf(i), bone: ed.rig.nodes[i]!.label, kind: own?.kind ?? (ed.limits.isNatural(i) ? 'natural' : 'free'), ...(own && 'axis' in own ? { direction: own.axis } : {}),
    ...(own?.kind === 'ball' ? { tip: own.tip, twist: own.twist } : {}),
    now: Object.fromEntries(ed.limits.read(i).map((r) => [r.name, `${Math.round(r.value * 10) / 10}${r.unit}, goes from ${Math.round(r.from * 10) / 10} to ${Math.round(r.to * 10) / 10}`])),
  }
}
function newJoint(ed: Editor, i: number, a: { kind?: JointKind; about?: string; direction?: number[]; from?: number; to?: number; from_pose?: string; tip?: number; twist?: number }): JointLimit {
  const was = ed.jointOf(i)
  const kind = a.kind ?? was?.kind
  if (!kind) throw new Error(`Give the "kind": ${JOINT_KINDS.join(', ')}.`)
  if (kind === 'free' || kind === 'fixed') return { kind }
  if (kind === 'ball') return { kind, tip: a.tip ?? (was?.kind === kind ? was.tip : 45), twist: a.twist ?? (was?.kind === kind ? was.twist : 45) }
  if (a.about && a.direction) throw new Error('Give either "about" or "direction".')
  if (kind === 'slider' && a.about) throw new Error('A slider goes along a "direction", like [0, 1, 0] for up.')
  const same = was?.kind === kind ? was : undefined
  const axis = (a.about ? HINGES[a.about]! : a.direction as Direction | undefined) ?? same?.axis
  if (!axis) throw new Error(kind === 'hinge' ? 'Give "about" (pitch, yaw or roll) or a "direction" to turn about.' : 'Give the "direction" it slides, like [0, 1, 0] for up.')
  const now = a.from_pose ? ed.jointNow(i, kind, axis) : 0
  const from = a.from ?? (a.from_pose === 'from' ? now : a.from_pose === 'both' ? Math.min(0, now) : same?.from)
  const to = a.to ?? (a.from_pose === 'to' ? now : a.from_pose === 'both' ? Math.max(0, now) : same?.to)
  if (from === undefined || to === undefined) throw new Error('Give "from" and "to", or take one from the pose with from_pose.')
  return { kind, axis, from, to }
}
function limb(ed: Editor, name: string): Limb {
  const want = plain(name)
  const found = ed.limbs.find((l) => l.id === name || plain(l.id) === want || plain(l.label) === want)
  if (!found) throw new Error(`No limb called "${name}". This model has: ${ed.limbs.map((l) => l.id).join(', ') || 'none; make one with ik_limb'}.`)
  return found
}

/** Metres along the character's left, up and forward, to and from the scene. */
const metres = (ed: Editor): number => ed.model.unit / 100
function toScene(ed: Editor, v: readonly number[]): Vector3 {
  return new Vector3(0, v[1]!, 0).addScaledVector(ed.rig.leftward, v[0]!).addScaledVector(ed.rig.forward, v[2]!).divideScalar(metres(ed))
}
export function fromScene(ed: Editor, p: Vector3): number[] {
  return [p.dot(ed.rig.leftward), p.y, p.dot(ed.rig.forward)].map((x) => Math.round(x * metres(ed) * 1e4) / 1e4)
}
/** A turn in the character's own directions, as a rotation of the scene. */
function turnOf(ed: Editor, t: { pitch?: number; yaw?: number; roll?: number }): Quaternion {
  const about = (axis: Vector3, degrees = 0): Quaternion => new Quaternion().setFromAxisAngle(axis, (degrees * Math.PI) / 180)
  return about(new Vector3(0, 1, 0), t.yaw).multiply(about(ed.rig.leftward, t.pitch)).multiply(about(ed.rig.forward.clone().negate(), t.roll))
}
function go(ed: Editor, frame: number | undefined): void {
  if (frame === undefined) return
  if (frame < 0 || frame > ed.clip.length) throw new Error(`Frame ${frame} is outside this animation (0 to ${ed.clip.length}). Change its length with animation first.`)
  ed.setFrame(frame)
}
function target(ed: Editor, i: number, a: { to?: number[]; by?: number[]; from?: string }): Vector3 {
  if (!a.to === !a.by) throw new Error('Give either "to" (a place) or "by" (a distance).')
  if (a.to) return toScene(ed, a.to)
  const start = a.from === 'rest' ? ed.rig.nodes[i]!.restWorldP.clone() : worldPos(ed.rig.nodes[i]!.object)
  return start.add(toScene(ed, a.by!))
}
/** Names of the keys in a stretch of frames, for all or some bones and face shapes. */
function keysIn(ed: Editor, a: { frames?: number[]; bones?: string[] }): Set<string> {
  const [from, to] = a.frames ? [Math.min(...a.frames), Math.max(...a.frames)] : [0, ed.clip.length]
  const only = a.bones && new Set(a.bones.map((b) => (ed.rig.morphs.some((m) => m.name === b) ? b : ed.rig.nodes[bone(ed, b)]!.key)))
  return new Set(Object.entries(ed.clip.tracks).flatMap(([id, t]) => (only && !only.has(parseTrackId(id).node) ? [] : t.filter((k) => k.f >= from && k.f <= to).map((k) => C.keyName(id, k.f)))))
}
const count = (ed: Editor): number => Object.values(ed.clip.tracks).reduce((n, t) => n + t.length, 0)
const mayReplace = (ed: Editor, discard: unknown): void => {
  if (ed.dirty && !discard) throw new Error('The open animation has changes that were never saved to a file. Use save first, or pass discard: true if the person agrees to lose them.')
}

function pictureFor(ed: Editor): ClipPicture {
  const p = ed.clip.pictures?.find((x) => x.f === ed.wholeFrame)
  if (!p) throw new Error(`There is no picture on frame ${ed.wholeFrame}. ${ed.clip.pictures?.length ? `There is one on: ${ed.clip.pictures.map((x) => x.f).join(', ')}.` : 'Add one with reference.'}`)
  return p
}
/** A camera that shows the whole character, standing in the lower part of the picture. */
function frameFit(ed: Editor, view: number, size: { width: number; height: number }): Fit {
  const marks = Object.values(skeletonOf(ed.rig, projector(ed.rig, { view, scale: 1, x: 0, y: 0 })).body)
  const [xs, ys] = [marks.map((m) => m[0]), marks.map((m) => m[1])]
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const scale = Math.min((size.width * 0.8) / Math.max(1e-6, x1 - x0), (size.height * 0.8) / Math.max(1e-6, y1 - y0))
  return { view, scale, x: size.width / 2 - ((x0 + x1) / 2) * scale, y: size.height / 2 - ((y0 + y1) / 2) * scale }
}
function reportFit(ed: Editor, s: Solved): Json {
  const cm = Object.entries(s.off).map(([n, px]) => [n, Math.round(((px / s.fit.scale) * metres(ed)) * 1000) / 10] as const).filter(([, v]) => v >= 2).sort((a, b) => b[1] - a[1])
  return {
    facing: Math.round(s.facing), pixelsForEachMetre: Math.round(s.fit.scale / metres(ed)), floorAtPixel: Math.round(s.fit.y),
    ...(cm.length ? { centimetresOff: Object.fromEntries(cm) } : { fits: 'every point is within 2 cm' }), ...(s.notes.length ? { notes: s.notes } : {}), ...(ed.missed.length ? { outOfReach: ed.missed } : {}),
  }
}

const springLabel = (ed: Editor, s: Spring): string => `${ed.rig.nodes[ed.rig.byKey.get(s.node)!]!.label} ${s.kind === 'turn' ? 'angle' : 'place'}`
const to2 = (x: number): number => Math.round(x * 100) / 100
/** A spring with what it does in the open animation. */
function reportSpring(ed: Editor, s: Spring): Json {
  const set = { bone: ed.rig.nodes[ed.rig.byKey.get(s.node)!]!.label, swings: s.kind === 'turn' ? 'angle' : 'place', speed: to2(s.speed), bounce: to2(s.bounce), amount: to2(s.amount), chain: s.chain }
  if (ed.springRests(s.id)) return { ...set, off: true }
  const m = ed.measureSpring(s.id)
  if (m.held) return { ...set, biggestSwing: 0, advice: 'Its joint holds it still. Give that more room with joint, action set.' }
  if (!m.biggest) return { ...set, biggestSwing: 0, advice: 'Nothing pushes it in this animation. Key a move of this part, or of something it hangs from.' }
  return {
    ...set, ...(s.kind === 'turn' ? { biggestSwingDegrees: to2(m.biggest) } : { biggestSwingCm: to2(m.biggest * 100) }), atFrame: m.at,
    ...(m.calmAfter === undefined ? { calm: 'never: the loop keeps pushing it' } : { secondsUntilCalm: to2(m.calmAfter) }), stillMovingAtTheEnd: m.swinging,
    ...(m.swinging ? { framesMissing: m.missing, advice: `It has not come to rest on the last frame. Use spring with action change and add_frames: true, or make the animation ${m.missing} frames longer.` } : {}),
  }
}

const to1 = (x: number): number => Math.round(x * 10) / 10
/** How far the skin is from a real body, in millimetres: by part, and for each pose. */
function reportWeights(ed: Editor, { file, now }: WeightReport): Json {
  const fixed = ed.skin.size > 0
  const pair = (a: { mean: number }, b: { mean: number }): Json | number => (fixed ? { file: to1(a.mean), now: to1(b.mean) } : to1(a.mean))
  const after = byPart(now)
  return {
    weights: fixed ? 'changed here' : 'as in the file', averageMillimetresOff: Object.fromEntries(byPart(file).map((f, k) => [f.part, pair(f, after[k]!)])),
    poses: Object.fromEntries(file.map((f, k) => [f.pose, pair(f, now[k]!)])), worstPlace: (() => { const w = now.reduce((a, b) => (b.worst > a.worst ? b : a)); return { pose: w.pose, millimetres: Math.round(w.worst) } })(),
    ...(ed.doll ? { note: 'This character is built like a doll, rounder than a person. Its shoulders may look worse than these numbers say: look at the test with picture, or fix part "legs" alone.' } : {}),
  }
}

const helperBones = (ed: Editor): Json[] => ed.rig.nodes.flatMap((n, i) => (n.follows ? [{ bone: n.label, does: helperSays(ed.rig, i) }] : []))

function status({ ed }: App): Json {
  const c = ed.clip
  return {
    model: ed.model.file.name, height: Math.round(ed.rig.height * metres(ed) * 1000) / 1000, ...(ed.rig.machine ? { parts: ed.rig.nodes.length } : { bones: ed.rig.nodes.length }), ...(helperBones(ed).length ? { helperBones: helperBones(ed).length } : {}), faceShapes: ed.rig.morphs.length,
    animation: { name: c.name, fps: c.fps, length: c.length, seconds: c.length / c.fps, loop: c.loop, keys: count(ed), keyFrames: C.keyFrames(c).length > 40 ? `${C.keyFrames(c).length} frames` : C.keyFrames(c) },
    animations: ed.clips.map((x) => x.name), props: ed.props.map((p) => p.name), ...(ed.springs.length ? { springs: ed.springs.map((s) => `${springLabel(ed, s)}${ed.springRests(s.id) ? ' (off here)' : ''}`) } : {}), ...(c.pictures?.length ? { pictures: c.pictures.map((p) => p.f) } : {}), frame: ed.wholeFrame, unsaved: ed.dirty, posedButNotKeyed: ed.unkeyed,
    limbs: ed.limbs.map((l) => ({ id: l.id, ik: ed.ikOn(l.id), at: fromScene(ed, worldPos(ed.rig.nodes[l.end]!.object)), pins: c.pins.filter((p) => p.limb === l.id).map((p) => ({ from: p.start, to: p.end ?? 'end', holdsAngle: p.lockRot, ease: p.ease })) })),
    outOfReach: ed.missed, undo: ed.canUndo ?? null, redo: ed.canRedo ?? null,
  }
}

// ---------- the commands ----------

export const COMMANDS: Record<string, Command> = {
  status: { about: 'What is open: the model, its animations, the current frame, where hands and feet are, and pins. Start here.', args: {}, quiet: true, run: status },
  bones: {
    about: 'Lists bones with their usual body names, or the names of the face shapes.', quiet: true,
    args: { find: str('Only names containing this.'), all: yes('Also hair, cloth and accessory bones.'), face: yes('List face shapes instead.') },
    run: ({ ed }, a) => {
      const hit = (s: string): boolean => !a.find || s.toLowerCase().includes(String(a.find).toLowerCase())
      if (a.face) return ed.rig.morphs.map((m) => m.name).filter(hit)
      const slots = new Map([...ed.rig.human].map(([slot, i]) => [i, slot.replace('center:', '').replace(':', ' ')]))
      const every = a.all || a.find || slots.size < 10
      return ed.rig.nodes.flatMap((n, i) => (((every || slots.has(i)) && (hit(n.label) || hit(slots.get(i) ?? ''))) ? [{ bone: n.label, ...(slots.has(i) ? { body: slots.get(i) } : {}), ...(n.follows ? { helper: helperSays(ed.rig, i) } : {}), parent: ed.rig.nodes[n.parent]?.label ?? null, at: fromScene(ed, worldPos(n.object)) }] : []))
    },
  },
  open: {
    about: 'Opens a model (GLB, GLTF, VRM, FBX) or a .nekoanim project. A model without bones opens as a machine: each named part works like a bone. With no path, opens a character that comes with the app.', file: 'in', quiet: true,
    args: { path: PATH, character: one(['mannequin', 'ninja', 'machine', 'pumpkin'], 'Without path. mannequin (default) is plain. ninja has a sword, fingers, a face and a few animations. machine is a four-legged walker with a turret, springs and two animations. pumpkin is a game item: a jack-o\'-lantern on a spring in a box, with Shake, Pop, Bounce and Hide.'), discard: yes('Throw away unsaved changes in the open animation.') },
    run: async (app, a) => {
      mayReplace(app.ed, a.discard)
      const [f] = (a.files ?? []) as InFile[]
      if (f && a.character) throw new Error('Give either "path" or "character".')
      if (f) await app.open(f.name, f.data)
      else if (a.character === 'ninja') await app.ed.useNinja(app.view.renderer)
      else if (a.character === 'pumpkin') await app.ed.usePumpkin(app.view.renderer)
      else if (a.character === 'machine') app.ed.useMachine()
      else app.ed.useMannequin()
      return status(app)
    },
  },
  import: {
    about: 'Adds animations from other files (FBX, GLB, VRM) to the open character. They may be made for a different skeleton: names, size and proportions are matched for you, and standing feet stay standing. Look at the result with picture.', file: 'in', required: ['paths'],
    args: { paths: { ...list({ type: 'string' }, 'Full paths. Files from one pack go together: if some have no resting pose, include the pack\'s T-pose file.'), minItems: 1, maxItems: 200 }, in_place: yes('Take out the travel along the floor, for a game that moves the character itself.') },
    run: async ({ ed, view }, a) => {
      if (!a.files) throw new Error('import cannot be used inside a batch.')
      const r = await ed.importAnimations(a.files, view.renderer)
      if (!r.names.length) throw new Error(r.failed.map((f) => `${f.file}: ${f.why}`).join(' '))
      if (a.in_place) {
        for (const c of ed.clips.filter((x) => r.names.includes(x.name))) { ed.openClip(c.id); ed.stayInPlace() }
        ed.openClip(ed.clips.find((x) => x.name === r.names[0])!.id)
      }
      return { added: r.names, open: ed.clip.name, length: ed.clip.length, fps: ed.clip.fps, ...(r.failed.length ? { failed: r.failed } : {}), ...(r.unsure.length ? { noRestingPose: r.unsure, advice: 'These have no resting pose, so the body may lean or bend wrong. Check with picture. If so, import them again together with a T-pose file from the same pack.' } : {}) }
    },
  },
  prop: {
    about: 'Puts something in a hand or on another bone: the built-in sword, or a GLB or FBX model without bones. It is exported with the character. In a hand, up is along the handle past the thumb and forward is where the knuckles point.', file: 'in', required: ['action'],
    args: {
      action: one(['add', 'change', 'remove', 'list', 'leave', 'always'], 'add without path gives the sword. leave puts it on another bone for some frames, or takes it away with bone "none": a sword in its scabbard until it is drawn (from 0 to the drawing frame, bone hips), a knife that is thrown (from the throw, bone none). It stays exactly where it is on the frame where it changes hands. always undoes that.'), path: PATH, name: str('Which prop, for change and remove.'), bone: str('Default right hand.'),
      at: spot('Shift from where it sits by itself. In a hand:'), turn: { ...TURN, description: 'Degrees: pitch + tips it forward past the knuckles, yaw + rolls it in the hand, roll + tilts it sideways.' }, size: num('1 is as made.'), grip: yes('Close the fingers around it for the whole of the open animation.'),
      from: int('leave: first frame. Default 0.'), to: int('leave: frame where it goes back. Leave out for the end.'), as_at: int('leave: take the place it has on this frame. Default: to if from is 0, otherwise from.'),
    },
    run: async ({ ed, view }, a) => {
      if (a.path && !a.files) throw new Error('A prop from a file cannot be added inside a batch. Use prop on its own.')
      const all = () => ed.props.map((p) => ({ name: p.name, bone: ed.rig.nodes[ed.rig.byKey.get(p.bone)!]!.label, at: p.at, turn: { pitch: p.turn[0], yaw: p.turn[1], roll: -p.turn[2] }, size: p.size }))
      if (a.action === 'list') return all()
      if (a.size !== undefined && a.size <= 0) throw new Error('size has to be more than 0.')
      const found = a.action === 'add' ? await ed.addProp(bone(ed, a.bone ?? 'right hand'), a.files?.[0], view.renderer) : ed.props.find((p) => p.name === a.name) ?? (a.name === undefined && ed.props.length === 1 ? ed.props[0] : undefined)
      if (!found) throw new Error(`No prop called "${a.name ?? ''}". There is: ${ed.props.map((p) => p.name).join(', ') || 'none'}.`)
      if (a.action === 'always') { ed.keepProp(found.id); return all() }
      if (a.action === 'leave') {
        if (!a.bone) throw new Error('Give the "bone" to leave it on, or "none".')
        const [from, to] = stretch(ed, a)
        if (a.as_at !== undefined && (a.as_at < 0 || a.as_at > ed.clip.length)) throw new Error('as_at is outside this animation.')
        ed.leaveProp(found.id, a.bone === 'none' ? null : bone(ed, a.bone), [from, a.to === undefined ? null : to], a.as_at)
        return { changesHands: ed.clip.holds?.map((x) => ({ prop: ed.props.find((p) => p.id === x.prop)?.name, from: x.f, on: x.bone === null ? 'none' : ed.rig.nodes[ed.rig.byKey.get(x.bone) ?? -1]?.label })) ?? [] }
      }
      if (a.action === 'remove') ed.removeProp(found.id)
      else ed.changeProp(found.id, {
        ...(a.at ? { at: a.at } : {}), ...(a.size !== undefined ? { size: a.size } : {}), ...(a.action === 'change' && a.bone ? { bone: ed.rig.nodes[bone(ed, a.bone)]!.key } : {}),
        ...(a.turn ? { turn: [a.turn.pitch ?? 0, a.turn.yaw ?? 0, -(a.turn.roll ?? 0)] as [number, number, number] } : {}),
      })
      if (a.grip && a.action !== 'remove' && !ed.gripProp(found.id)) throw new Error('It is not in a hand with finger bones, so there is nothing to close.')
      return all()
    },
  },
  save: {
    about: 'Saves everything as one .nekoanim project, with keys and pins still editable.', file: 'out', quiet: true, required: ['path'],
    args: { path: PATH, overwrite: yes('Replace the file if it exists.') },
    run: ({ ed, baseName }) => ({ file: { name: `${baseName()}.nekoanim`, data: ed.saveProject() }, result: { saved: true } }),
  },
  export: {
    about: 'Writes a finished file for a game engine or Blender, with pins and IK baked in.', file: 'out', quiet: true, required: ['path'],
    args: { path: PATH, format: one(['glb', 'fbx', 'fbx-motion'], 'glb keeps the original file and adds the animation (a VRM stays a VRM). fbx is the model and animation. fbx-motion is the skeleton and animation only.'), all: yes('All animations (default) or only the current one.'), springs: one(['baked', 'live'], 'baked (default) works the swing of springs into the motion, so it looks the same everywhere. live, glb only, leaves it out and writes the settings of each spring into the extras of its part (nekoSprings), for a game that swings it by itself.'), overwrite: yes('Replace the file if it exists.') },
    run: async ({ ed, baseName }, a) => {
      if (a.springs === 'live' && (a.format ?? 'glb') !== 'glb') throw new Error('springs: live works with format glb only. FBX has no place for the settings, so use baked.')
      if (a.springs === 'live' && !ed.springs.length) throw new Error('There is no spring to leave to the game. Add one with spring, or export without springs: live.')
      const r = await ed.exportModel(a.all !== false, (a.format ?? 'glb') as ExportFormat, a.springs === 'live')
      return { file: { name: `${baseName()}-animated.${r.ext}`, data: new Uint8Array(r.data) }, result: { animations: a.all === false ? [ed.clip.name] : ed.clips.map((c) => c.name), ...(r.skippedPictures ? { picturesLeftOut: r.skippedPictures } : {}) } }
    },
  },
  animation: {
    about: 'Makes, copies, opens or deletes an animation, or changes the current one\'s name, length, speed or looping.',
    args: { action: one(['new', 'copy', 'open', 'delete', 'change'], 'open and delete use name to find the animation. The others use it as the new name.'), name: str('Animation name.'), length: int('Last frame. 60 at 30 fps is two seconds.'), fps: int('Frames per second. Timing stays the same when this changes.'), loop: yes('Play round and round.') },
    required: ['action'],
    run: (app, a) => {
      const { ed } = app
      if (a.action === 'open' || (a.action === 'delete' && a.name)) {
        const c = ed.clips.find((x) => x.name === a.name) ?? ed.clips.find((x) => x.id === a.name)
        if (!c) throw new Error(`No animation called "${a.name}". There is: ${ed.clips.map((x) => x.name).join(', ')}.`)
        if (c.id !== ed.clip.id) ed.openClip(c.id)
      }
      if (a.action === 'delete') ed.deleteClip()
      if (a.action === 'new' || a.action === 'copy') ed.newClip(a.action === 'copy')
      let clip = ed.clip
      if (a.name && a.action !== 'open' && a.action !== 'delete') clip = { ...clip, name: String(a.name) }
      if (a.fps !== undefined) clip = C.setFps(clip, a.fps)
      if (a.length !== undefined) clip = C.setLength(clip, a.length)
      if (a.loop !== undefined) clip = { ...clip, loop: a.loop }
      ed.setClip(clip, 'Change animation')
      if (ed.frame > ed.clip.length) ed.setFrame(ed.clip.length)
      return status(app)
    },
  },
  frame: { about: 'Goes to a frame, or plays and stops in the open window.', args: { frame: FRAME, play: yes('true plays, false stops.') }, quiet: true, run: (app, a) => { go(app.ed, a.frame); if (a.play !== undefined) app.ed.setPlaying(a.play); return { frame: app.ed.wholeFrame, playing: app.ed.playing } } },
  turn: {
    about: 'Turns bones and keys them: spine, chest, neck, head, shoulders, tail, ears. Angles are measured from the resting pose, in the directions the character faces, whatever the bone\'s own axes are. For arms and legs use reach.',
    args: { frame: FRAME, bones: { type: 'object', description: 'Bone name to angles, like {"spine1": {"pitch": 15}, "head": {"yaw": -30}}.', additionalProperties: TURN }, add: yes('Add to the pose it has now instead of starting from the resting pose.'), ...OVER },
    required: ['bones'],
    run: ({ ed }, a) => {
      go(ed, a.frame)
      for (const [name, t] of Object.entries(a.bones as Record<string, object>)) {
        const i = free(ed, name)
        const n = ed.rig.nodes[i]!
        // As if everything above this bone were at rest, so each angle means the same in any pose.
        const above = n.restWorldQ.clone().multiply(n.rest.q.clone().invert())
        const local = above.clone().invert().multiply(turnOf(ed, t)).multiply(above).multiply(a.add ? new Quaternion().fromArray(ed.keyed(i, 'q')) : n.rest.q)
        widely(ed, a, () => ed.setLocal(i, 'q', local.normalize().toArray()))
      }
      return { frame: ed.wholeFrame, turned: Object.keys(a.bones) }
    },
  },
  reach: {
    about: 'Puts a hand or foot somewhere; the whole arm or leg follows, and it is keyed. On a pinned limb this moves the pin.',
    args: { frame: FRAME, limb: str('left-hand, right-hand, left-foot, right-foot, or one made with ik_limb.'), to: spot('A place.'), by: spot('A distance.'), from: one(['now', 'rest'], 'Where "by" starts. Default now.'), angle: { ...TURN, description: `Angle of the hand or foot itself. Left out, a hand follows its forearm and a foot keeps its angle. ${TURN.description}` }, bend: { ...spot(''), description: 'Direction the elbow or knee should point, as [left, up, forward]. [0, -1, 0] points it down.' }, ...OVER },
    required: ['limb'],
    run: ({ ed }, a) => {
      go(ed, a.frame)
      const l = limb(ed, a.limb)
      const o = ed.rig.nodes[l.end]!
      if (!a.to && !a.by && !a.bend) throw new Error('Give "to", "by" or "bend".')
      const at = a.to || a.by ? target(ed, l.end, a) : undefined
      const turned = a.angle ? turnOf(ed, a.angle).multiply(o.restWorldQ) : worldRot(o.object)
      if (at) {
        const pin = ed.pinOf(l.id)
        ed.keepAngle = a.angle !== undefined || l.kind !== 'arm'
        widely(ed, a, () => ed.moveTip(l, at, turned))
        if (pin && a.angle) ed.changePin(pin.id, { rot: turned.toArray() as [number, number, number, number] })
      }
      if (a.bend) widely(ed, a, () => ed.swivelLimb(l, bendAngle(ed.rig, l, toScene(ed, a.bend))))
      // A joint that held it back while the limb was bent the old way may have no reason to any more.
      if (at && a.bend && ed.stops.length && !ed.pinOf(l.id)) {
        ed.stops = []
        widely(ed, a, () => ed.moveTip(l, at, turned))
      }
      const off = at ? worldPos(o.object).distanceTo(at) * metres(ed) : 0
      return { frame: ed.wholeFrame, at: fromScene(ed, worldPos(o.object)), ...(off > 0.002 ? { tooFarBy: Math.round(off * 1000) / 1000, advice: 'Out of reach. Move the body closer or pick a nearer place.' } : {}) }
    },
  },
  move: {
    about: 'Moves the body (hips by default) and keys it. Pinned hands and feet stay where they are, so pin the feet before a squat or a sway.',
    args: { frame: FRAME, bone: str('hips by default.'), to: spot('A place.'), by: spot('A distance.'), from: one(['now', 'rest'], 'Where "by" starts. Default now.'), ...OVER },
    run: ({ ed }, a) => {
      go(ed, a.frame)
      const i = free(ed, a.bone ?? 'hips')
      if (ed.tipLimb(i)) throw new Error('Use reach for hands and feet.')
      if (!ed.movable(i)) throw new Error('On a body only the hips or a bone at the top of the skeleton can be moved. Use turn for this one.')
      const o = ed.rig.nodes[i]!.object
      const at = target(ed, i, a)
      widely(ed, a, () => ed.setLocal(i, 'p', (o.parent ? o.parent.worldToLocal(at) : at).toArray()))
      return { frame: ed.wholeFrame, at: fromScene(ed, worldPos(o)), outOfReach: ed.missed }
    },
  },
  joint: {
    about: 'How far joints go. A person\'s joints are natural by themselves: knees and elbows never fold backwards, necks and wrists never twist round. On a machine or anything else, choose the kind of joint for a bone. This only holds back changes you make and springs that swing; motion that is already there stays as it is until you use fix. When a change was held back, its result says so under stopped.', required: ['action'],
    args: {
      action: one(['list', 'set', 'clear', 'turn', 'natural', 'fix'], 'list: how far joints go and where they are now. set: the kind of joint. clear: natural again, or free on a machine. turn: set one number that list shows, like Bend of the left knee. natural: switch the limits on or off with "on". fix: repair the joints that check reports, on the chosen frames only.'),
      bone: str('Bone or joint, like left knee, right wrist or a bone name. For list, leave it out for all of them.'), frame: FRAME,
      kind: one(JOINT_KINDS, 'set: free (no limits), hinge (turns about one direction), ball (tips and twists), slider (moves along one direction), fixed.'),
      about: one(Object.keys(HINGES), 'hinge: pitch + goes forward, yaw + to its left, roll + tilts to its left. Or give direction.'), direction: { ...list({ type: 'number' }, 'What a hinge turns about, or the way a slider goes, as [left, up, forward] in the resting pose.'), minItems: 3, maxItems: 3 },
      from: num('hinge: degrees, slider: centimetres, both from the resting pose. fix: first frame.'), to: num('The other end. fix: last frame.'),
      from_pose: one(['from', 'to', 'both'], 'set: take this end from the pose on the frame instead of a number. both opens the range from the resting pose to it.'),
      tip: num(`ball: degrees it tips to any side, up to ${MAX_TIP}.`), twist: num('ball: degrees it twists to either side, up to 180.'),
      name: str('turn: which number, as list shows it: Bend, Side, Twist, Turn, Slide...'), value: num('turn: degrees, or centimetres for Slide.'), on: yes('natural: true or false.'),
    },
    run: ({ ed }, a) => {
      if (a.action === 'fix') {
        const r = ed.fixJoints(stretch(ed, a))
        const say = (f: Fault): Json => ({ joint: f.joint, what: f.says, by: amount(f), frames: [f.from, f.to] })
        return { fixed: r.fixed.map(say), ...(r.left.length ? { left: r.left.map(say), advice: 'What is left is held by a pin. Move the pin or the body.' } : {}), ...(r.fixed.length + r.left.length ? {} : { nothing: 'No joint is clearly too far on these frames.' }) }
      }
      go(ed, a.frame)
      ed.refresh()
      if (a.action === 'natural') {
        if (a.on === undefined) throw new Error('Give "on": true or false.')
        ed.setNatural(a.on)
        return { natural: ed.natural }
      }
      if (a.action === 'list' && a.bone === undefined) {
        const own = ed.limits.nodes.filter((i) => a.kind === undefined || ed.jointOf(i)?.kind === a.kind)
        return { natural: ed.natural, joints: own.filter((i) => !/ (thumb|index|middle|ring|little) /.test(ed.limits.nameOf(i)) || ed.jointOf(i)).map((i) => describeJoint(ed, i)), ...(own.length ? {} : { advice: 'No joint has limits yet. Use set to choose what kind of joint a bone is.' }) }
      }
      if (a.bone === undefined) throw new Error('Give the "bone".')
      const i = joint(ed, a.bone)
      if (a.action === 'clear') ed.setJoint(i, undefined)
      if (a.action === 'turn') {
        const names = ed.limits.read(i).filter((r) => r.typed).map((r) => r.name)
        const name = names.find((n) => n.toLowerCase() === String(a.name ?? names[0]).toLowerCase())
        if (!name) throw new Error(names.length ? `Give "name": ${names.join(', ')}.` : 'This joint has no numbers of its own. Use turn, or make it a hinge or slider first.')
        if (a.value === undefined) throw new Error('Give the "value".')
        ed.turnJoint(i, name, a.value)
      }
      if (a.action === 'set') ed.setJoint(i, newJoint(ed, i, a))
      return { frame: ed.wholeFrame, ...describeJoint(ed, i) }
    },
  },
  size: {
    about: 'Makes a bone bigger or smaller, with everything that hangs from it, and keys it: something that grows as it pops out of a box, a part that disappears.',
    args: { frame: FRAME, bone: str('Which bone.'), to: num('1 is as the model was made, 0.5 is half as big. More than 0.'), ...OVER },
    required: ['bone', 'to'],
    run: ({ ed }, a) => {
      go(ed, a.frame)
      const i = free(ed, a.bone)
      widely(ed, a, () => ed.setSize(i, a.to))
      return { frame: ed.wholeFrame, size: Math.round(ed.sizeOf(i) * 1e4) / 1e4 }
    },
  },
  hand: {
    about: 'Shapes the fingers one by one and keys them, and turns the whole hand: where the fingers point and which way the palm faces. Do this after reach, which moves the arm.',
    args: {
      frame: FRAME, side: one(['left', 'right', 'both'], 'Which hand.'), shape: one(Object.keys(HAND_SHAPES), 'A ready-made shape for all fingers.'),
      fingers: { type: 'object', description: 'Changes on top. Each finger is a number, 0 straight to 1 closed, or {"bend": [knuckle, middle, tip], "spread": -1 to 1}. Fingers left out stay as they are.', additionalProperties: false, properties: Object.fromEntries(FINGERS.map((f) => [f, { description: '0 to 1, or bend and spread' }])) },
      spread: num('Fans all fingers out (1) or presses them together (-1).'),
      point: { ...spot(''), description: 'Direction the fingers point, as [left, up, forward]. With side both, left means outward for each hand.' }, palm: { ...spot(''), description: 'Direction the palm faces, the same way. For palms pressed together: point [0, 1, 0], palm [-1, 0, 0].' }, ...OVER,
    },
    required: ['side'],
    run: ({ ed }, a) => {
      go(ed, a.frame)
      if (!a.shape && !a.fingers && a.spread === undefined && !a.point) throw new Error('Give "shape", "fingers", "spread" or "point".')
      if (!a.point !== !a.palm) throw new Error('Give "point" and "palm" together.')
      const sides = a.side === 'both' ? (['left', 'right'] as const) : [a.side as HandSide]
      const wanted = Object.fromEntries(Object.entries((a.fingers ?? {}) as Json).map(([f, v]) => {
        const p = (typeof v === 'number' ? { bend: [v, v, v] } : v) as { bend?: number | number[]; spread?: number }
        const bend = typeof p?.bend === 'number' ? [p.bend, p.bend, p.bend] : p?.bend
        if (!p || typeof p !== 'object' || (bend && (!Array.isArray(bend) || bend.length !== 3 || !bend.every(Number.isFinite))) || (p.spread !== undefined && !Number.isFinite(p.spread))) throw new Error(`${f} should be a number, or {"bend": [knuckle, middle, tip], "spread": 0}.`)
        return [f, { bend, spread: p.spread }]
      }))
      const out: Json = {}
      for (const s of sides) {
        if (!ed.rig.human.has(`${s}:index1`)) throw new Error(`This model has no finger bones on its ${s} hand.`)
        const now = ed.handNow(s)
        const base = (a.shape ? HAND_SHAPES[a.shape] : {}) as HandShape
        const shape = Object.fromEntries(FINGERS.flatMap((f): [string, FingerPose][] => {
          const change = wanted[f]
          if (!base[f] && base[f] !== 0 && !change && a.spread === undefined) return []
          const from = base[f] === undefined ? now[f] : fingerOf(base[f]!)
          return [[f, { bend: change?.bend ?? from.bend, spread: change?.spread ?? (a.spread === undefined ? from.spread : fan(f, a.spread)) }]]
        })) as HandShape
        if (Object.keys(shape).length) widely(ed, a, () => ed.hand(s, shape))
        if (a.point) {
          // Outward is the other way for the right hand.
          const own = (v: number[]): Vector3 => toScene(ed, a.side === 'both' && s === 'right' ? [-v[0]!, v[1]!, v[2]!] : v)
          if (!widely(ed, a, () => ed.aimHand(s, own(a.point), own(a.palm)))) throw new Error('"point" and "palm" have to be two different directions, not along one line.')
        }
        out[s] = Object.fromEntries(Object.entries(ed.handNow(s)).map(([f, p]) => [f, { bend: p.bend.map((v) => Math.round(v * 100) / 100), spread: Math.round(p.spread * 100) / 100 }]))
      }
      return { frame: ed.wholeFrame, ...out }
    },
  },
  reference: {
    about: 'Keeps pictures to pose from, each on its own frame: a before picture on the first frame and an after picture on the last, for example. add and look show you the picture under a grid with pixel numbers, so you can read off where the joints are and give them to pose_from.', file: 'in', required: ['action'],
    args: { action: one(['add', 'look', 'list', 'remove'], 'look, and remove, work on the picture for the frame.'), path: str('add: full path of a PNG, JPG or WebP.'), frame: FRAME, view: VIEW, grid: yes('Draw the grid. Default true.') },
    run: async ({ ed }, a) => {
      go(ed, a.frame)
      const all = () => ({ pictures: (ed.clip.pictures ?? []).map((p) => ({ frame: p.f, file: p.source.replace(/^picture:/, ''), width: p.width, height: p.height, view: p.view, posed: !!p.fit })) })
      if (a.action === 'list') return all()
      if (a.action === 'add') {
        const f = (a.files as InFile[] | undefined)?.[0]
        if (!f) throw new Error('add needs the "path" of a picture, and cannot be used inside a batch.')
        await ed.addPicture(f.name, f.data, a.view ?? 0)
      }
      const p = pictureFor(ed)
      if (a.action === 'remove') { ed.removePicture(p.id); return all() }
      const [canvas, ctx] = newCanvas(p)
      ctx.drawImage(await imageOf(ed, p), 0, 0)
      if (a.grid !== false) drawGrid(ctx, p)
      return { picture: await png(canvas), result: { ...all(), shown: p.f, next: 'Give the joints to pose_from in pixels. Left and right are the character\'s own, so from the front its left hand is on the right of the picture.' } }
    },
  },
  pose_from: {
    about: 'Poses the whole body from the 18 points of the coloured OpenPose skeleton: read them off a picture and give them here, or give a file (OpenPose JSON, or a PNG of the skeleton). Knees and hands are taken to come forward unless a point says otherwise. Then look with compare, and correct with pose_from again, reach, turn or hand.', file: 'in',
    args: {
      frame: FRAME,
      points: { type: 'object', additionalProperties: false, description: 'Places of the joints in pixels of the picture, [x, y], or [x, y, depth]: 1 is as far towards the viewer as the bone from the joint before it allows, 0 level with it, -1 away. Left and right are the character\'s own. Shoulders and hips are needed. Points given before for this picture are kept, so you can correct a few.', properties: Object.fromEntries(POINTS.map((n) => [n, { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 3 } as Schema])) },
      path: str('Or a file with the skeleton: .json or a picture of it.'), view: VIEW, facing: num('Degrees the body is turned to its own left. Worked out when left out.'),
      like: int('Same camera as the picture on this frame: keeps its size and floor, so a jump really leaves the ground.'), floor: num('Pixel height of the floor, under the soles. Otherwise the lower foot stands on it.'), top: num('Pixel height of the top of the head, for someone who stands up straight. With floor this gives the exact size, which is better than measuring limbs.'),
    },
    run: async ({ ed }, a) => {
      go(ed, a.frame)
      const p = ed.clip.pictures?.find((x) => x.f === ed.wholeFrame)
      const file = (a.files as InFile[] | undefined)?.[0]
      if (a.path && !file) throw new Error('A file cannot be used inside a batch.')
      if (!file === !a.points) throw new Error('Give either "points" or "path".')
      if (a.top !== undefined && !(a.floor > a.top)) throw new Error('"top" needs "floor" too, further down in the picture.')
      const read = file ? await readSkeleton(file, p) : undefined
      const skeleton: Skeleton = read?.skeleton ?? { body: { ...p?.points, ...a.points } as Partial<Record<PointName, Point>>, hands: {} }
      const other = a.like === undefined ? undefined : ed.clip.pictures?.find((x) => x.f === a.like)
      if (a.like !== undefined && !other?.fit) throw new Error(`The picture on frame ${a.like} was not posed yet.`)
      const centre = other?.fit?.x ?? (p ?? read?.size)?.width
      const o = {
        ...(a.view !== undefined ? { view: a.view } : p ? { view: p.view } : {}), ...(a.facing !== undefined ? { facing: a.facing } : {}),
        ...(other ? { scale: other.fit!.scale, floor: other.fit!.y } : {}), ...(a.floor !== undefined ? { floor: a.floor } : {}), ...(a.top !== undefined ? { scale: (a.floor - a.top) / ed.rig.height } : {}), ...(centre === undefined ? {} : { centre: other ? centre : centre / 2 }),
      }
      const solved = p ? ed.posePicture(p.id, skeleton, o) : ed.poseFrom(skeleton, o)
      return { frame: ed.wholeFrame, ...reportFit(ed, solved) }
    },
  },
  compare: {
    about: 'Shows the picture on a frame, the character through the same camera, and both on top of each other with the coloured skeleton. Use it to see what is still different.', quiet: true, file: 'out',
    args: { frame: FRAME, size: int('Height of each picture in pixels, 256 to 1536. Default 800.'), close: str('Only the part around this bone, like left hand or head.'), path: PATH, overwrite: yes('Replace the file if it exists.') },
    run: async ({ ed, view }, a) => {
      go(ed, a.frame)
      const p = pictureFor(ed)
      if (!p.fit) throw new Error('Pose this picture first with pose_from, so it is known how the two line up.')
      const image = await imageOf(ed, p)
      const { rig } = ed
      ed.refresh()
      const project = projector(rig, p.fit)
      // The part of the picture that is shown.
      let [x, y, w, ht] = [0, 0, p.width, p.height]
      if (a.close !== undefined) {
        const [cx, cy] = project(worldPos(rig.nodes[bone(ed, a.close)]!.object))
        w = ht = rig.height * p.fit.scale * 0.24
        ;[x, y] = [cx - w / 2, cy - ht / 2]
      }
      const tall = Math.max(256, Math.min(1536, a.size ?? 800))
      const k = tall / ht
      const size = { width: Math.round(w * k), height: tall }
      const seen = { ...p.fit, x: p.fit.x - x, y: p.fit.y - y }
      const mine = await view.steady(() => view.through(seen, { width: w, height: ht }, size))
      const bones = skeletonOf(rig, (v) => { const [px, py] = project(v); return [(px - x) * k, (py - y) * k] })
      const [canvas, ctx] = newCanvas({ width: size.width * 3, height: tall }, '#888')
      const photo = (at: number): void => {
        ctx.save()
        ctx.beginPath(); ctx.rect(at, 0, size.width, tall); ctx.clip()
        ctx.drawImage(image, at - x * k, -y * k, p.width * k, p.height * k)
        ctx.restore()
      }
      photo(0)
      ctx.drawImage(mine, size.width, 0)
      photo(size.width * 2)
      ctx.globalAlpha = 0.5
      ctx.drawImage(mine, size.width * 2, 0)
      ctx.globalAlpha = 0.9
      const [layer, on] = newCanvas(size)
      drawSkeleton(on, bones, dotSize(size) * 0.7)
      ctx.drawImage(layer, size.width * 2, 0)
      const data = await png(canvas)
      return { picture: data, ...(a.path ? { file: { name: 'compare.png', data } } : {}), result: { frame: ed.wholeFrame, layout: 'The picture, the character, both together with the skeleton of the character.' } }
    },
  },
  skeleton: {
    about: 'Saves the coloured OpenPose skeleton of a frame, fingers too, for image tools that take one: as a PNG on black, or as JSON when the path ends in .json. With a posed picture on the frame it lines up with that picture.', quiet: true, file: 'out',
    args: { frame: FRAME, path: PATH, view: VIEW, width: int('Default 768.'), height: int('Default 1024.'), hands: yes('With the fingers. Default true.'), overwrite: yes('Replace the file if it exists.') },
    run: async ({ ed }, a) => {
      go(ed, a.frame)
      ed.refresh()
      const p = ed.clip.pictures?.find((x) => x.f === ed.wholeFrame && x.fit)
      const own = p && a.view === undefined && a.width === undefined && a.height === undefined
      const size = own ? { width: p.width, height: p.height } : { width: Math.max(64, Math.min(4096, a.width ?? 768)), height: Math.max(64, Math.min(4096, a.height ?? 1024)) }
      const s0 = skeletonOf(ed.rig, projector(ed.rig, own ? p.fit! : frameFit(ed, a.view ?? 0, size)))
      const s: Skeleton = a.hands === false ? { body: s0.body, hands: {} } : s0
      const picture = await skeletonPng(s, size)
      const json = typeof a.path === 'string' && /\.json$/i.test(a.path)
      return { picture, ...(a.path ? { file: { name: json ? 'skeleton.json' : 'skeleton.png', data: json ? new TextEncoder().encode(toJson(s, size)) : picture } } : {}), result: { frame: ed.wholeFrame, ...size, points: Object.fromEntries(Object.entries(s.body).map(([n, v]) => [n, v.map((x) => Math.round(x))])) } }
    },
  },
  face: {
    about: 'Sets face shapes and keys them. List the names with bones {face: true}.', required: ['shapes'],
    args: { frame: FRAME, shapes: { type: 'object', description: 'Shape name to strength: 0 off, 1 full.', additionalProperties: { type: 'number' } } },
    run: ({ ed }, a) => {
      go(ed, a.frame)
      const names = Object.keys(a.shapes)
      const wrong = names.filter((n) => !ed.rig.morphs.some((m) => m.name === n))
      if (wrong.length) throw new Error(`No face shape called ${wrong.join(', ')}. ${ed.rig.morphs.length ? `Some that exist: ${ed.rig.morphs.slice(0, 30).map((m) => m.name).join(', ')}.` : 'This model has none.'}`)
      for (const n of names) ed.setMorph(n, a.shapes[n])
      return { frame: ed.wholeFrame, set: names }
    },
  },
  pin: {
    about: 'Holds a hand or foot exactly in place for a stretch of frames while the rest of the body moves.', required: ['limb'],
    args: { limb: str('Which limb.'), from: int('First frame. Default the current one.'), to: int('Frame where it lets go. Leave out to hold until the end.'), at: spot('Hold it here instead of where it is now.'), hold_angle: yes('Also hold its angle. Default true.'), ease: int('Frames to ease in and out.') },
    run: (app, a) => {
      const { ed } = app
      go(ed, a.from)
      const l = limb(ed, a.limb)
      const start = ed.wholeFrame
      if (a.to !== undefined && a.to <= start) throw new Error('"to" has to be after "from".')
      if (!ed.pinOf(l.id)) ed.togglePin(l)
      const pin = ed.pinOf(l.id)!
      if (pin.start !== start) throw new Error(`${l.id} is already pinned from frame ${pin.start}. Unpin it first.`)
      if (a.at) ed.moveTip(l, toScene(ed, a.at))
      ed.changePin(pin.id, { ...(a.hold_angle !== undefined ? { lockRot: a.hold_angle } : {}), ...(a.ease !== undefined ? { ease: Math.max(0, a.ease) } : {}), ...(a.to !== undefined && a.to <= ed.clip.length ? { end: a.to } : {}) })
      if (a.to !== undefined) ed.settlePin(pin.id)
      return { limb: l.id, from: start, to: a.to ?? 'end', at: fromScene(ed, new Vector3(...ed.clip.pins.find((p) => p.id === pin.id)!.pos)) }
    },
  },
  unpin: {
    about: 'Lets a hand or foot go from a frame on, or removes all its pins.', required: ['limb'],
    args: { limb: str('Which limb.'), frame: FRAME, all: yes('Remove every pin of this limb.') },
    run: ({ ed }, a) => {
      const l = limb(ed, a.limb)
      if (a.all) for (const p of ed.clip.pins.filter((x) => x.limb === l.id)) ed.deletePin(p.id)
      else {
        go(ed, a.frame)
        if (!ed.pinOf(l.id)) throw new Error(`${l.id} is not pinned on frame ${ed.wholeFrame}.`)
        ed.togglePin(l)
      }
      return { limb: l.id, pins: ed.clip.pins.filter((p) => p.limb === l.id).map((p) => [p.start, p.end ?? 'end']) }
    },
  },
  pose: {
    about: 'Works on the whole pose: copy it to other frames, flip it left to right, go back to the resting pose, or key it as it is.', required: ['action'],
    args: { action: one(['copy', 'copy-flipped', 'flip', 'left-to-right', 'right-to-left', 'rest', 'key'], 'copy and copy-flipped need "to".'), frame: FRAME, to: list({ type: 'integer' }, 'Frames to copy to. For a loop, copy frame 0 to the last frame.') },
    run: ({ ed }, a) => {
      go(ed, a.frame)
      if (a.action === 'copy' || a.action === 'copy-flipped') {
        if (!a.to?.length) throw new Error('Give the frames to copy to in "to".')
        ed.copyPose()
        for (const f of a.to) {
          go(ed, f)
          ed.pastePose()
          if (a.action === 'copy-flipped') ed.mirror('swap')
        }
      } else if (a.action === 'rest') ed.restPose()
      else if (a.action === 'key') ed.keyPose()
      else ed.mirror(a.action === 'flip' ? 'swap' : a.action === 'left-to-right' ? 'toRight' : 'toLeft')
      return { frame: ed.wholeFrame, keyFrames: C.keyFrames(ed.clip) }
    },
  },
  keys: {
    about: 'Lists, deletes, moves or copies keys, or changes how they ease.', required: ['action'],
    args: { action: one(['list', 'delete', 'move', 'copy', 'ease'], 'What to do.'), frames: { ...list({ type: 'integer' }, 'First and last frame, like [10, 30]. Default all.'), minItems: 1, maxItems: 2 }, bones: list({ type: 'string' }, 'Only these bones or face shapes.'), by: int('move: how many frames later (minus is earlier).'), to: int('copy: frame where the copy starts.'), ease: one(EASES, 'auto flows through, smooth starts and stops softly, in starts slow and ends fast (a strike), out starts fast and ends slow (a landing), linear is even, hold jumps at the next key.') },
    run: ({ ed }, a) => {
      const names = keysIn(ed, a)
      if (a.action === 'list') {
        const out: Record<string, string> = {}
        for (const n of names) {
          const { id, f } = C.parseKeyName(n)
          const { node, channel } = parseTrackId(id)
          const label = `${ed.rig.nodes[ed.rig.byKey.get(node) ?? -1]?.label ?? node} ${{ q: 'turn', p: 'move', s: 'size', w: 'face' }[channel]}`
          out[label] = out[label] ? `${out[label]} ${f}` : String(f)
        }
        return out
      }
      if (!names.size) throw new Error('There are no keys there.')
      ed.selectKeys(names)
      if (a.action === 'delete') ed.deleteSelectedKeys()
      else if (a.action === 'move') {
        if (!a.by) throw new Error('Give "by".')
        ed.moveSelectedKeys(a.by, ed.clip, names)
      } else if (a.action === 'ease') {
        if (!a.ease) throw new Error('Give "ease".')
        ed.easeSelectedKeys(a.ease as Ease)
      } else {
        if (a.to === undefined) throw new Error('Give "to".')
        ed.copySelectedKeys()
        go(ed, a.to)
        ed.pasteKeys()
      }
      ed.selectKeys(new Set())
      return { keys: names.size, keyFrames: C.keyFrames(ed.clip) }
    },
  },
  tween: {
    about: 'The way from one key pose to the next. You only make the key poses; the frames between are filled in. "ease" shapes the time between the poses around a frame. "between" adds a pose there: 0 like the one before, 1 like the one after.', required: ['frame'],
    args: { frame: int('A frame between two key poses.'), ease: one(EASES, 'in starts slow and ends fast (a strike), out starts fast and ends slow (a landing), smooth does both, auto flows through, linear is even, hold jumps.'), between: num('Below 0 winds up further back, above 1 goes past. From -0.5 to 1.5.') },
    run: ({ ed }, a) => {
      if (a.ease === undefined && a.between === undefined) throw new Error('Give "ease" or "between".')
      go(ed, a.frame)
      if (a.ease !== undefined) ed.easeHere(a.ease as Ease)
      if (a.between !== undefined) ed.inBetween(Math.max(-0.5, Math.min(1.5, a.between)))
      return { frame: ed.wholeFrame, keyFrames: C.keyFrames(ed.clip) }
    },
  },
  spin: {
    about: 'Turns the whole body round or over between two frames: a spinning cut, a backflip, a cartwheel. Arms and legs keep doing what they do, so start from a jump or a swing. With lean, a turn becomes a tilted circle that rises from the ground.', required: ['kind', 'from', 'to'],
    args: { kind: one(SPINS, 'turn goes round, + turns to the character\'s left. side-flip + goes to its left.'), ...STRETCH, turns: num('Default 1. Minus goes the other way. Only turn may be a part of a turn.'), lean: num('turn: degrees the circle tips.'), lean_to: num('turn: where the head goes, 0 ahead, 90 to its left, 180 back.'), softness: num('0 even speed to 1 soft start and stop. Default 0.5.'), hop: num('Metres higher at the middle.'), travel: spot('Where it ends up from where it would have been, as a distance.') },
    run: ({ ed }, a) => {
      const [from, to] = stretch(ed, a)
      ed.spin({ kind: a.kind, turns: a.turns ?? 1, ...(a.lean !== undefined ? { lean: a.lean } : {}), ...(a.lean_to !== undefined ? { leanTo: a.lean_to } : {}), ...(a.softness !== undefined ? { softness: a.softness } : {}), ...(a.hop !== undefined ? { hop: a.hop } : {}), ...(a.travel ? { travel: toScene(ed, a.travel).multiplyScalar(metres(ed)) } : {}) }, [from, to])
      const pace = Math.round((Math.abs(a.turns ?? 1) * 360) / (to - from))
      return { ...short(ed), degreesEachFrame: pace, ...(pace > 45 ? { advice: 'That is fast for this frame rate. Set fps to 60 first for a smoother file.' } : {}) }
    },
  },
  speed: {
    about: 'Plays some frames faster or slower, or stops on one frame for a moment when a hit lands. Give "speed" with from and to, or "pause" with frame. Everything after it moves along.',
    args: { ...STRETCH, speed: num('0.5 is half as fast, 2 is twice as fast.'), ramp: int('Frames at each end over which the speed changes. Default 0.'), pause: int('Frames to stop.'), frame: int('pause: where. Default the current frame.') },
    run: ({ ed }, a) => {
      if ((a.speed === undefined) === (a.pause === undefined)) throw new Error('Give either "speed" or "pause".')
      if (a.pause !== undefined) { if (a.pause < 1) throw new Error('pause has to be at least 1.'); go(ed, a.frame); ed.hitPause(a.pause) } else ed.changeSpeed(a.speed, Math.max(0, a.ramp ?? 0), stretch(ed, a))
      return short(ed)
    },
  },
  cut: { about: 'Keeps only these frames of the open animation.', args: STRETCH, run: ({ ed }, a) => { ed.cut(stretch(ed, a)); return short(ed) } },
  travel: { about: 'Makes the body cover more or less ground between two frames. What comes after moves along.', required: ['times'], args: { ...STRETCH, times: num('1 is as it is, 0 stays on the spot, 0.5 goes half as far.') }, run: ({ ed }, a) => { ed.scaleTravel(a.times, stretch(ed, a)); return short(ed) } },
  face_way: { about: 'Turns a whole animation to face another way, with the path it takes, about the spot where it starts.', required: ['degrees'], args: { degrees: num('+ turns to the character\'s left.') }, run: ({ ed }, a) => { ed.turnAll(a.degrees); return short(ed) } },
  borrow: {
    about: 'Part of the body does what it does in another animation, for a while: a throwing arm during a flip, for example.', required: ['animation'],
    args: { animation: str('The one to take it from.'), part: PART, bones: BONES, at: int('Frame here where it starts. Default the current one.'), from: int('Its first frame. Default 0.'), to: int('Its last frame. Default its end.'), blend: int('Frames to blend in and out. Default 6.'), strength: num('0 to 1. Default 1.') },
    run: ({ ed }, a) => {
      const c = another(ed, a.animation)
      const [from, to] = [a.from ?? 0, a.to ?? c.length]
      if (from < 0 || to > c.length || from >= to) throw new Error(`Frames ${from} to ${to} do not fit in "${c.name}" (0 to ${c.length}).`)
      go(ed, a.at)
      const at = ed.wholeFrame
      return { ...short(ed), from: at, to: ed.layer(c, { bones: some(ed, a), at, from, to, blend: Math.max(0, a.blend ?? 6), ...(a.strength !== undefined ? { strength: Math.max(0, Math.min(1, a.strength)) } : {}) }) }
    },
  },
  join: {
    about: 'Plays another animation after the open one, starting from the place where it ends. Copy the open one first if you want to keep it. Pins are worked into the keys.', required: ['animation'],
    args: { animation: str('The one that follows.'), blend: int('Frames in which one turns into the other. Default 6.'), turn: num('Degrees to turn the second one to its left.'), match_facing: yes('Turn the second one so its hips face where the first one ends. Leave it off for moves made to face the same way.') },
    run: ({ ed }, a) => { const at = ed.join(another(ed, a.animation), { blend: Math.max(1, a.blend ?? 6), ...(a.turn !== undefined ? { turn: a.turn } : {}), face: a.match_facing === true }); return { ...short(ed), startsAt: at } },
  },
  keep_still: {
    about: 'Part of the body waits while the rest goes on, then catches up: arms that hold a blade out while the body spins.', required: ['from', 'to'],
    args: { part: PART, bones: BONES, ...STRETCH, catch_up: int('Frames it takes to catch up after "to". Default 8.') },
    run: ({ ed }, a) => { const s = stretch(ed, a); if (s[1] >= ed.clip.length) throw new Error('Leave some frames after "to" to catch up.'); ed.keepStill(some(ed, a), a.catch_up ?? 8, s); return short(ed) },
  },
  spring: {
    about: 'Lets a part swing after every move and come to rest, without keys for it: a turret, an antenna, a tail, a body on its suspension. It belongs to the character, so it works in every animation, and it is in every picture and export. The answer says how far it swings, when it is calm, and whether it still moves at the end. Pinned hands and feet stay put. It stops where its joint stops (see joint).', required: ['action'],
    args: {
      action: one(['add', 'change', 'list', 'remove', 'bake'], 'bake turns the swing into keys of the open animation that can be edited, and switches the spring off there. Without bone, bake takes all springs.'),
      bone: str('The bone or part that swings.'), like: one(Object.keys(PRESETS), 'A ready-made start. Left out with add, the name of the part decides.'), swings: one(['angle', 'place'], 'Its angle, or its place. A part can have one spring for each.'),
      speed: num('Swings each second, 0.1 to 12. Heavy parts are slow.'), bounce: num('0 stops without going past, 1 swings on for long.'), amount: num('0 to 3. 1 is what the physics gives.'), chain: yes('Everything that hangs from it swings too, each piece a little later.'),
      off: yes('change: true switches it off in the open animation only, false switches it on again.'), add_frames: yes('add and change: make the open animation long enough for it to come to rest.'), copy: yes('bake: into a copy of the animation, so this one keeps its spring.'),
    },
    run: ({ ed }, a) => {
      if (a.action === 'list') return ed.springs.map((s) => reportSpring(ed, s))
      for (const [k, [low, high]] of Object.entries({ speed: [0.1, 12], bounce: [0, 1], amount: [0, 3] })) if (a[k] !== undefined && (a[k] < low! || a[k] > high!)) throw new Error(`${k} goes from ${low} to ${high}.`)
      const kind = a.swings === undefined ? undefined : a.swings === 'angle' ? 'turn' : 'move'
      const numbers: Partial<SpringShape> = Object.fromEntries((['speed', 'bounce', 'amount', 'chain'] as const).filter((k) => a[k] !== undefined).map((k) => [k, a[k]]))
      if (a.bone === undefined && a.action !== 'bake') throw new Error('Give the "bone" that swings.')
      const i = a.bone === undefined ? -1 : free(ed, a.bone)
      const settle = (id: string): Json => {
        const added = a.add_frames ? ed.addCalmFrames(id) : 0
        return { ...reportSpring(ed, ed.springs.find((s) => s.id === id)!), ...(added ? { addedFrames: added, length: ed.clip.length } : {}) }
      }
      if (a.action === 'add') return settle(ed.addSpring(i, a.like, { ...numbers, ...(kind ? { kind } : {}) }).id)
      const of = i < 0 ? ed.springs : ed.springsOf(i)
      const found = kind ? of.filter((s) => s.kind === kind) : of
      if (!found.length) throw new Error(`${i < 0 ? 'This character' : ed.rig.nodes[i]!.label} has no spring${kind ? ` for its ${a.swings}` : ''}. There is: ${ed.springs.map((s) => springLabel(ed, s)).join(', ') || 'none; make one with add'}.`)
      if (a.action === 'bake') {
        const live = found.filter((s) => !ed.springRests(s.id))
        const { keys } = ed.bakeSprings(live.map((s) => s.id), a.copy === true)
        return { animation: ed.clip.name, baked: live.map((s) => springLabel(ed, s)), keys, offHere: true }
      }
      if (a.action === 'remove') { for (const s of found) ed.removeSpring(s.id); return { removed: found.map((s) => springLabel(ed, s)), left: ed.springs.map((s) => springLabel(ed, s)) } }
      if (found.length > 1) throw new Error(`${ed.rig.nodes[i]!.label} has two springs. Say which one with "swings": "angle" or "place".`)
      const { id } = found[0]!
      const { kind: own, ...rest } = a.like ? PRESETS[a.like]! : ({} as Partial<SpringShape>)
      if (own && own !== found[0]!.kind) throw new Error(`${a.like} is for the ${own === 'turn' ? 'angle' : 'place'} of a part. Add a second spring for that.`)
      if (a.like || Object.keys(numbers).length) ed.changeSpring(id, { ...rest, ...numbers })
      if (a.off !== undefined) ed.restSpring(id, a.off)
      return settle(id)
    },
  },
  weights: {
    about: 'Which bones move each bit of skin and clothing. If hips, knees, a seat or shoulders fold or twist wrong, this is usually why. check puts the weights on a real human body in 15 poses whose shape is known, and says how many millimetres the skin is off there: lower is better, and 4 to 9 is normal for clothes. fix works the weights out anew from how real people bend. Hard parts stay stiff, skirts and long coats hang as before, fingers, hair and animations stay as they are. It always starts from the file, so try other settings as often as you like. test adds an animation that bends every big joint and says which frame shows which pose: look at those with picture before and after. file goes back to the weights of the file and takes off helper bones that were added. Exports and projects keep the new weights. If joints still get thin where they bend or twist, use helper_bones.', required: ['action'],
    args: {
      action: one(['check', 'fix', 'test', 'file'], 'What to do.'), part: one(WEIGHT_PARTS, 'fix: only this part of the body, the rest keeps what it has. Default all.'), meshes: list({ type: 'string' }, 'fix: only these meshes, by name. Default all.'),
      even: num('fix: centimetres over which weights are evened out, 0.5 to 6. Default 1.5. More is softer.'), hard: yes('fix: armour, buckles and soles stay stiff and hold the cloth under them. Default true.'),
    },
    run: async ({ ed }, a) => {
      if (a.action === 'file') { ed.resetWeights(); return { weights: 'as in the file' } }
      if (a.action === 'test') {
        const { clip, poses } = await ed.addWeightTest()
        return { animation: clip.name, length: clip.length, poses: Object.fromEntries(poses.map((p) => [p.name, p.frame])), next: 'Show these frames with picture, close to a hip, knee or shoulder.' }
      }
      if (a.action === 'check') return reportWeights(ed, await ed.checkWeights())
      if (a.even !== undefined && (a.even < 0.5 || a.even > 6)) throw new Error('even goes from 0.5 to 6 centimetres.')
      const names = ed.rig.meshes.map((m) => m.name)
      const meshes = (a.meshes as string[] | undefined)?.map((n) => { const k = names.indexOf(n); if (k < 0) throw new Error(`No mesh called "${n}". There is: ${names.join(', ')}.`); return k })
      return reportWeights(ed, await ed.fixWeights({ ...(a.part ? { part: a.part } : {}), ...(meshes ? { meshes } : {}), ...(a.even !== undefined ? { even: a.even } : {}), ...(a.hard !== undefined ? { hard: a.hard } : {}) }))
    },
  },
  helper_bones: {
    about: 'Keeps knees, hips, shoulders, elbows and wrists thick. With ordinary bones a knee or a hip folds like a hose when it bends, and a forearm or a shoulder gets thin like a wrung towel when it twists. add puts helper bones next to those joints, up to 14, that turn only a part of the way, and works out the skin weights anew so that they share the skin. They move by themselves in every animation, old and new: never key them. weights fix is not needed before or after, and doing it twice changes nothing more. Exports have the new bones with their motion in every animation, so they work in any engine. list says which there are, what each does and how many are missing. To take them off: weights with action "file", or undo. Look at it with picture before and after, for example with weights and action "test"; view with old_weights shows the old skin.', required: ['action'],
    args: {
      action: one(['add', 'list'], 'What to do.'), part: one(HELPER_PARTS, 'add: only these limbs. Default all.'),
      even: num('add: centimetres over which weights are evened out, 0.5 to 6. Default 1.5. More is softer.'), hard: yes('add: armour, buckles and soles stay stiff and hold the cloth under them. Default true.'),
    },
    run: async ({ ed }, a) => {
      const own = ed.ownTwists.length ? { ownTwistBones: ed.ownTwists, note: 'These came with the character and stay as they are. Nothing says how they turn, so those parts get no helper bones for twisting.' } : {}
      if (a.action === 'list') return { helperBones: helperBones(ed), canAdd: ed.missingHelpers.length, ...own }
      if (a.even !== undefined && (a.even < 0.5 || a.even > 6)) throw new Error('even goes from 0.5 to 6 centimetres.')
      const had = new Set(ed.helpers.map((h) => h.name))
      const r = await ed.addHelpers({ ...(a.part ? { part: a.part } : {}), ...(a.even !== undefined ? { even: a.even } : {}), ...(a.hard !== undefined ? { hard: a.hard } : {}) })
      const added = helperBones(ed).filter((b) => ed.helpers.some((h) => h.name === b.bone) && !had.has(b.bone as string))
      return { added, ...own, ...reportWeights(ed, r) }
    },
  },
  measure: {
    about: 'How fast a bone, or the far end of a prop, moves: the fastest frame, and the stretches where it really swings. That is where a hit, a throw or a pause belongs.', quiet: true,
    args: { bone: str('Which bone. Default right hand.'), prop: str('Or which prop, measured at its far end.') },
    run: ({ ed }, a) => {
      const p = a.prop === undefined ? undefined : ed.props.find((x) => x.name === a.prop)
      if (a.prop !== undefined && !p) throw new Error(`No prop called "${a.prop}". There is: ${ed.props.map((x) => x.name).join(', ') || 'none'}.`)
      const r = ed.measure(p ? { prop: p.id } : { bone: bone(ed, a.bone ?? 'right hand') })
      ed.emit('frame')
      return { fastestFrame: r.fastest, metresPerSecond: Math.round(r.peak * 100) / 100, fast: r.fast, highestFrame: r.highest, lowestFrame: r.lowest }
    },
  },
  tidy: {
    about: 'simplify removes keys that are not needed while keeping the motion, which makes an imported animation editable. close-loop makes the last frame match the first. in-place takes out the travel along the floor.', required: ['action'],
    args: { action: one(['simplify', 'close-loop', 'in-place'], 'What to do.') },
    run: ({ ed }, a) => { if (a.action === 'simplify') return ed.simplify(); if (a.action === 'in-place') return { changed: ed.stayInPlace() }; ed.closeLoop(); return { done: true } },
  },
  ik: { about: 'Turns IK on or off for a limb in the window. reach works either way.', args: { limb: str('Which limb.'), on: yes('On or off.') }, required: ['limb', 'on'], run: ({ ed }, a) => { const l = limb(ed, a.limb); if (ed.ikOn(l.id) !== a.on) ed.toggleIk(l.id); return { limb: l.id, on: ed.ikOn(l.id) } } },
  ik_limb: {
    about: 'Makes any bone the tip of its own limb, for tails, wings and animal legs. Then reach and pin work on it.', args: { bone: str('The tip.'), on: yes('false removes it again.') }, required: ['bone'],
    run: ({ ed }, a) => {
      const i = free(ed, a.bone)
      const id = `custom:${ed.rig.nodes[i]!.key}`
      if (ed.limbs.some((l) => l.id === id) !== (a.on !== false) && !ed.toggleCustomLimb(i)) throw new Error('That bone needs two bones above it.')
      return { limbs: ed.limbs.map((l) => l.id) }
    },
  },
  view: {
    about: 'Changes what the person sees in the window: camera, bones, ghosts, trail, the selected bone.', quiet: true,
    args: { look: one(LOOKS, 'Camera.'), bones: yes('Bones and handles.'), body: yes('The model.'), ghosts: yes('Poses before and after.'), trail: yes('Path of the selected bone.'), skeleton: yes('The coloured OpenPose skeleton, with dots the person can drag.'), hands: yes('The panel for fingers.'), picture_panel: yes('The panel for posing from pictures.'), follow: yes('Camera moves along with a character that travels.'), weights: yes('The skin in colours: how much the selected bone moves each part, or every bone in its own colour when none is selected.'), old_weights: yes('Show the weights of the file instead of the new ones, to compare. Nothing is changed.'), select: str('Select this bone; an empty text selects nothing.'), auto_key: yes('Key every change the person makes.'), keep_angle: yes('Hands and feet keep their angle while the person drags them.') },
    run: ({ ed, view }, a) => {
      if (a.look) view.look(a.look as Look)
      const { bones: b, body, ghosts, trail, follow, skeleton, hands } = a
      ed.setView(Object.fromEntries(Object.entries({ bones: b, mesh: body, ghosts, trail, follow, skeleton, hands, picture: a.picture_panel, weights: a.weights, oldWeights: a.old_weights }).filter(([, v]) => v !== undefined)))
      if (a.select !== undefined) ed.select(a.select ? bone(ed, a.select) : -1)
      if (a.auto_key !== undefined) ed.autoKey = a.auto_key
      if (a.keep_angle !== undefined) ed.keepAngle = a.keep_angle
      ed.emit('view')
      const v = ed.view
      return { bones: v.bones, body: v.mesh, ghosts: v.ghosts, trail: v.trail, skeleton: v.skeleton, hands: v.hands, picture_panel: v.picture, follow: v.follow, weights: v.weights, old_weights: v.oldWeights, auto_key: ed.autoKey, keep_angle: ed.keepAngle }
    },
  },
  picture: {
    about: 'Shows you the animation: one sheet with every frame you ask for, from every side you ask for, all with the same camera. Look before you call something finished.', quiet: true, file: 'out',
    args: { frames: list({ type: 'integer' }, 'Frames to show. Default six spread over the animation.'), from: list(one(LOOKS.slice(0, 6), ''), 'Sides. Default front and left. left is the character\'s own left.'), close: str('Zoom in on this bone, like head or left hand.'), weights_of: str('Show the skin in colours that say how much this bone moves each part: grey not at all, from dark to bright more and more.'), size: int('Width of each picture in pixels, 128 to 1024. Default 320.'), path: PATH, overwrite: yes('Replace the file if it exists.') },
    run: async ({ ed, view }, a) => {
      const n = ed.clip.length
      const frames: number[] = a.frames?.length ? a.frames : [...new Set([0, 1, 2, 3, 4, 5].map((k) => Math.round((k * n) / 5)))]
      const looks: Look[] = a.from?.length ? a.from : ['front', 'left']
      if (frames.length * looks.length > 48) throw new Error('That is more than 48 pictures. Ask for fewer frames or sides.')
      const wrong = frames.find((f) => f < 0 || f > n)
      if (wrong !== undefined) throw new Error(`Frame ${wrong} is outside this animation (0 to ${n}).`)
      const png = await view.sheet(frames, looks, Math.max(128, Math.min(1024, a.size ?? 320)), a.close === undefined ? undefined : bone(ed, a.close), a.weights_of === undefined ? undefined : bone(ed, a.weights_of))
      return { picture: png, ...(a.path ? { file: { name: 'picture.png', data: png } } : {}), result: { frames, from: looks, layout: frames.length === 1 ? 'Sides from left to right.' : 'One row for each side, frames from left to right.' } }
    },
  },
  check: {
    about: 'Measures the animation: feet that slide or sink into the floor, pins out of reach, sudden jumps, a loop that does not meet, and joints that bend further than a body can. Use it with picture.', quiet: true, args: {},
    run: ({ ed }) => {
      const out = inspect(ed.rig, ed.clip, ed.limbs, metres(ed), { springs: ed.springs, clamp: ed.clamp })
      const joints = ed.checkJoints().map(faultText)
      ed.emit('frame')
      return { ...out, ok: out.ok && !joints.length, findings: [...joints, ...out.findings].slice(0, 40) }
    },
  },
  undo: { about: 'Undoes the last changes. Every command is one step, and so is a batch.', args: { steps: int('How many. Default 1.') }, quiet: true, run: ({ ed }, a) => { for (let k = 0; k < (a.steps ?? 1); k++) ed.undo(); return { nextUndo: ed.canUndo ?? null, nextRedo: ed.canRedo ?? null } } },
  redo: { about: 'Does undone changes again.', args: { steps: int('How many. Default 1.') }, quiet: true, run: ({ ed }, a) => { for (let k = 0; k < (a.steps ?? 1); k++) ed.redo(); return { nextUndo: ed.canUndo ?? null, nextRedo: ed.canRedo ?? null } } },
  batch: {
    about: 'Runs several editing commands as one undo step. If one fails, none of them count. Best for posing many frames at once.', required: ['steps'],
    args: { steps: list({ type: 'object', required: ['do'], properties: { do: str('Command name.') }, additionalProperties: true }, 'Like [{"do": "move", "frame": 10, "by": [0, -0.2, 0]}, {"do": "turn", "frame": 10, "bones": {"head": {"pitch": 10}}}].') },
    run: async (app, a) => {
      const results: unknown[] = []
      for (const [k, step] of (a.steps as Json[]).entries()) {
        const { do: name, ...args } = step
        const c = COMMANDS[String(name)]
        if (!c || c.quiet || name === 'batch') throw new Error(`Step ${k + 1}: "${name}" cannot be used in a batch. Use: ${Object.keys(COMMANDS).filter((n) => !COMMANDS[n]!.quiet && n !== 'batch').join(', ')}.`)
        try {
          checkArgs(String(name), args)
          results.push(await within(app.ed, () => runOne(app, String(name), args)))
        } catch (e) {
          throw new Error(`Step ${k + 1} (${name}): ${e instanceof Error ? e.message : e} Nothing was changed.`)
        }
      }
      return { steps: results.length, results: results.length > 12 ? results.filter((r) => r && typeof r === 'object' && ('tooFarBy' in r || 'stopped' in r || (r as { outOfReach?: unknown[] }).outOfReach?.length)) : results }
    },
  },
}

// ---------- calling them ----------

function fits(s: Schema, v: unknown, where: string): void {
  const bad = (want: string): never => { throw new Error(`${where} should be ${want}.`) }
  if (s.enum && !s.enum.includes(v)) bad(`one of: ${s.enum.join(', ')}`)
  if (s.type === 'integer' && !Number.isInteger(v)) bad('a whole number')
  if (s.type === 'number' && !Number.isFinite(v)) bad('a number')
  if (s.type === 'string' && typeof v !== 'string') bad('text')
  if (s.type === 'boolean' && typeof v !== 'boolean') bad('true or false')
  if (s.type === 'array') {
    if (!Array.isArray(v)) return bad('a list')
    if (v.length < (s.minItems ?? 0) || v.length > (s.maxItems ?? Infinity)) bad(`a list of ${s.minItems === s.maxItems ? s.minItems : `${s.minItems ?? 0} to ${s.maxItems}`}`)
    v.forEach((x, k) => fits(s.items ?? {}, x, `${where}[${k}]`))
  }
  if (s.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return bad('an object')
    for (const r of s.required ?? []) if (!(r in v)) throw new Error(`${where} needs "${r}".`)
    for (const [k, x] of Object.entries(v)) {
      const inner = s.properties?.[k] ?? s.additionalProperties
      if (inner === false || inner === undefined) throw new Error(`${where} does not know "${k}". It knows: ${Object.keys(s.properties ?? {}).join(', ') || 'nothing'}.`)
      if (inner !== true) fits(inner, x, `${where}.${k}`)
    }
  }
}
const schemaOf = (c: Command): Schema => ({ type: 'object', properties: c.args, additionalProperties: false, ...(c.required ? { required: c.required } : {}) })
function checkArgs(name: string, args: Json): void { fits(schemaOf(COMMANDS[name]!), args, name) }

/** The list an AI gets, in the form MCP uses. */
export const tools = () => Object.entries(COMMANDS).map(([name, c]) => ({ name, description: c.about, inputSchema: schemaOf(c), file: c.file ?? null }))

/** These need what is seen. All others work on the keys, so for them every spring is at rest and places and angles are exact. */
const LIVELY = new Set(['spring', 'prop', 'pin', 'unpin', 'batch', 'animation', 'import'])
const runOne = async (app: App, name: string, args: Json): Promise<unknown> => (LIVELY.has(name) ? COMMANDS[name]!.run(app, args) : app.ed.withoutSprings(() => COMMANDS[name]!.run(app, args)))

/** Runs a command, and says which joints held it back. */
async function within(ed: Editor, run: () => unknown): Promise<unknown> {
  ed.stops = []
  const r = await run()
  // Only the most a joint was held back on a frame is worth telling.
  const most = [...ed.stops].filter((s) => s.by >= (s.unit === '°' ? 0.5 : 0.05)).sort((a, b) => b.by - a.by).filter((s, k, all) => all.findIndex((x) => x.node === s.node && x.frame === s.frame) === k)
  ed.stops = []
  return most.length && r && typeof r === 'object' && !Array.isArray(r) ? { ...r, stopped: most.slice(0, 12).map(stopText) } : r
}

let queue: Promise<unknown> = Promise.resolve()
/** Runs one command. Calls wait for each other, and each edit becomes one undo step. */
export function call(app: App, name: string, args: Json = {}): Promise<Reply> {
  const job = queue.then(async (): Promise<Reply> => {
    const c = COMMANDS[name]
    if (!c) throw new Error(`There is no command called "${name}". There is: ${Object.keys(COMMANDS).join(', ')}.`)
    const { files, ...plainArgs } = args
    checkArgs(name, plainArgs)
    const { ed } = app
    const wrap = (r: unknown): Reply => (r && typeof r === 'object' && ('file' in r || 'picture' in r) ? (r as Reply) : { result: r })
    if (c.quiet) return wrap(await c.run(app, args))
    const [autoKey, keepAngle] = [ed.autoKey, ed.keepAngle]
    // Someone may be in the middle of dragging something in the window.
    while (ed.dragging) await new Promise((done) => setTimeout(done, 50))
    ed.setPlaying(false)
    ed.autoKey = true
    ed.keepAngle = true
    ed.beginDrag(name === 'batch' ? `${(args.steps as unknown[]).length} changes by AI` : `${name[0]!.toUpperCase()}${name.slice(1).replace('_', ' ')} by AI`)
    try {
      const r = name === 'batch' ? await c.run(app, args) : await within(ed, () => runOne(app, name, args))
      ed.endDrag()
      return wrap(r)
    } catch (e) {
      ed.cancelDrag()
      throw e
    } finally {
      ed.autoKey = autoKey
      ed.keepAngle = keepAngle
    }
  })
  queue = job.catch(() => undefined)
  return job
}
