import { Group, Quaternion, Vector3, type Mesh, type Object3D, type Texture, type WebGLRenderer } from 'three'
import { bakeForFile, bakeForThree, importClip } from '../core/bake'
import * as C from '../core/clip'
import { reduceTrack, sampleTrack } from '../core/curve'
import type { FbxImage } from '../core/fbx'
import { attachGlb, injectAnimations, injectBones, injectWeights, noteAnimations, readGlb } from '../core/glb'
import { aimHand, HAND_SHAPES, handPose, readHand, type HandPose, type HandShape, type HandSide } from '../core/hands'
import { findHelpers, helperNotes, ownTwists, posable, withHelpers, type Helper, type HelperPart } from '../core/helpers'
import { setWorldRot, turnInWorld, worldPos, worldRot } from '../core/ik'
import { MACHINE, machineState } from '../core/machine'
import { findFaults, mendJoints, type Fault } from '../core/joints'
import { checkJoint, Limits, type Direction, type JointLimit, type Reading, type Stop } from '../core/limits'
import { mirrorPose } from '../core/mirror'
import * as M from '../core/moves'
import { bodyMarks, solvePose, type PointName, type Skeleton, type SolveOptions, type Solved } from '../core/openpose'
import { anchorPin, applyPose, keyLimb, reach, readChannel, restValue } from '../core/pose'
import { checkState, packProject, PICTURE, unpackProject, type ModelFile, type ProjectState, type PropFiles } from '../core/project'
import { BUILT_IN, makeSword, placeProp, seat, showProp, standUp, stayOn, type Movers, type Prop } from '../core/props'
import { inBetween, posesAround, setEaseAt } from '../core/tween'
import { isDoll, missingJoints, readBody, type Body } from '../core/reference'
import { borrowRest, findRest, retarget } from '../core/retarget'
import { customLimb, type Limb } from '../core/rig'
import { showWeights, type MeshWeights, type SkinWeights } from '../core/skin'
import { inRange, presetFor, PRESETS, springNotes, withoutSpring, type Motion, type Spring, type SpringShape } from '../core/springs'
import { bakeSprings, bodiesOf, measureSwing, swing, type Clamp, type Measured } from '../core/swing'
import { newId, trackId, type Channel, type Clip, type ClipPicture, type Ease, type Hold, type Pin } from '../core/types'
import { autoWeights, checkWeights, type WeightOptions, type WeightReading } from '../core/weights'
import { weightTest, type WeightTest } from '../core/weight-test'
import { builtInModel, loadModel, loadProp, mannequinModel, type LoadedModel } from './load'
import { pictureOf } from './picture'

/** 'fbx-motion' is the skeleton and its animation without the model. */
export type ExportFormat = 'glb' | 'fbx' | 'fbx-motion'
export type Tool = 'move' | 'rotate'
export type EditorEvent = 'doc' | 'frame' | 'select' | 'model' | 'play' | 'view' | 'saved'

interface Doc {
  readonly clips: readonly Clip[]
  readonly active: string
  readonly ik: ReadonlySet<string>
  readonly customTips: readonly string[]
  readonly props: readonly Prop[]
  /** They belong to the character, so they count in every animation that does not switch them off. */
  readonly springs: readonly Spring[]
  readonly natural: boolean
  readonly joints: Readonly<Record<string, JointLimit>>
  /** Helper bones the file does not have. */
  readonly helpers: readonly Helper[]
  /** Skin weights that are not those of the file. */
  readonly skin: SkinWeights
}
/** How far the skin is from a real body: as the file has it, and as it is now. */
export interface WeightReport { readonly file: readonly WeightReading[]; readonly now: readonly WeightReading[] }
/** What came out of adding animations from other files. */
export interface Imported {
  readonly names: readonly string[]
  /** Files with no resting pose to compare with, so the body may lean or bend wrong. */
  readonly unsure: readonly string[]
  readonly failed: readonly { readonly file: string; readonly why: string }[]
}
interface Step { readonly doc: Doc; readonly label: string }

const HISTORY = 200
const AS_MADE: SkinWeights = new Map()
const NO_HELPERS: readonly Helper[] = []

/** Everything the app knows and every change it can make. The panels only call into this. */
export class Editor {
  /** What is open, with the helper bones that were added to it. */
  model: LoadedModel = mannequinModel()
  frame = 0
  playing = false
  selected = -1
  tool: Tool = 'rotate'
  autoKey = true
  keepAngle = true
  selectedKeys: ReadonlySet<string> = new Set()
  /** Frames chosen on the ruler, for the tools that work on a stretch. */
  range: readonly [number, number] | undefined
  /** What a change of pose counts for: only its own frame, frames around it, or the whole stretch. */
  reachOf: { mode: 'frame' | 'around' | 'range' | 'same'; fade: number } = { mode: 'frame', fade: 6 }
  view = { follow: true, bones: true, trail: false, ghosts: false, mesh: true, skeleton: false, hands: false, picture: false, weights: false, oldWeights: false }
  /** Limbs whose pin is out of reach right now. */
  missed: string[] = []
  /** Joints that held the last change back, and the limb that did not get where it was pulled. */
  stopped: readonly Stop[] = []
  short: string | undefined
  /** Everything that was held back since this was emptied, for an assistant. */
  stops: (Stop & { readonly frame: number })[] = []
  dirty = false

  private doc: Doc
  private past: Step[] = []
  private future: Step[] = []
  private drag: { doc: Doc; label: string } | undefined
  private pending = new Map<string, readonly number[]>()
  private limbCache: { tips: readonly string[]; model: LoadedModel; limbs: readonly Limb[] } | undefined
  /** How the springs swing in an animation, worked out once. */
  private swung: { clip: Clip; springs: readonly Spring[]; limbs: readonly Limb[]; clamp: Clamp | undefined; motion: Motion | undefined } | undefined
  /** The swing that is on the model right now, and the frame it is for. It has to come out again before anything is keyed. */
  private shown: { motion: Motion | undefined; f: number } = { motion: undefined, f: 0 }
  /** While an assistant edits, places and angles are those of the keys. */
  private calm = false
  private measured = new WeakMap<Clip, Map<string, { springs: readonly Spring[]; limbs: readonly Limb[]; clamp: Clamp | undefined; out: Measured }>>()
  private limitCache: { joints: Doc['joints']; natural: boolean; model: LoadedModel; limits: Limits } | undefined
  private copiedKeys: C.CopiedKeys | undefined
  private copiedPose: Map<string, readonly number[]> | undefined
  /** Files of the props, and what they look like. */
  private propFiles: PropFiles = new Map()
  private propModels = new Map<string, Object3D>([[BUILT_IN, makeSword()]])
  private held = new Map<string, { prop: Prop; object: Object3D }>()
  private listeners = new Set<(e: EditorEvent) => void>()
  /** The model as its file has it, and the helper bones it carries right now. */
  private bare: LoadedModel = this.model
  private grown: { readonly helpers: readonly Helper[]; readonly take?: () => void } = { helpers: NO_HELPERS }
  private openHelpers: { model: LoadedModel; list: readonly Helper[]; twists: readonly string[] } | undefined
  /** The weights the meshes wear right now. */
  private worn: SkinWeights = AS_MADE
  private body: Promise<Body> | undefined
  private readings = new WeakMap<LoadedModel, Map<SkinWeights, readonly WeightReading[]>>()
  /** Where the reference body comes from. */
  bodyFile: () => Promise<ArrayBuffer> = async () => {
    const r = await fetch('body/person.bin')
    if (!r.ok) throw new Error('The body to compare with could not be loaded. Check the connection and try again.')
    return r.arrayBuffer()
  }

  constructor() {
    const clip = demoClip(this.model)
    this.doc = { clips: [clip], active: clip.id, ik: new Set(this.model.rig.limbs.map((l) => l.id)), customTips: [], props: [], springs: [], natural: true, joints: {}, helpers: NO_HELPERS, skin: AS_MADE }
  }

  on(fn: (e: EditorEvent) => void): void { this.listeners.add(fn) }
  emit(e: EditorEvent): void {
    if (e === 'doc' || e === 'model') { this.grow(); this.hangProps() }
    if (e === 'doc' || e === 'model' || e === 'view') this.dress()
    for (const fn of this.listeners) fn(e)
  }

  get rig() { return this.model.rig }
  get clips(): readonly Clip[] { return this.doc.clips }
  get clip(): Clip { return this.doc.clips.find((c) => c.id === this.doc.active) ?? this.doc.clips[0]! }
  get limbs(): readonly Limb[] {
    const c = this.limbCache
    if (c && c.tips === this.doc.customTips && c.model === this.model) return c.limbs
    const extra = this.doc.customTips.flatMap((key) => {
      const i = this.rig.byKey.get(key)
      const l = i === undefined ? undefined : customLimb(this.rig, i)
      return l ? [l] : []
    })
    const limbs = [...this.rig.limbs, ...extra]
    this.limbCache = { tips: this.doc.customTips, model: this.model, limbs }
    return limbs
  }
  /** How far the joints of this character go. */
  get limits(): Limits {
    const { joints, natural } = this.doc
    const c = this.limitCache
    if (c && c.joints === joints && c.natural === natural && c.model === this.model) return c.limits
    const limits = new Limits(this.rig, { own: joints, on: natural, unit: this.model.unit, skinInScene: this.model.skinInScene === true })
    this.limitCache = { joints, natural, model: this.model, limits }
    return limits
  }
  /** The same, for what swings. */
  get clamp(): Clamp | undefined { return this.natural ? this.limits.swings : undefined }
  get wholeFrame(): number { return Math.round(this.frame) }
  get canUndo(): string | undefined { return this.past.at(-1)?.label }
  get canRedo(): string | undefined { return this.future.at(-1)?.label }
  get unkeyed(): number { return this.pending.size }

  // ---------- history ----------

  private commit(doc: Doc, label: string): void {
    if (doc === this.doc) return
    if (!this.drag) {
      this.past.push({ doc: this.doc, label })
      if (this.past.length > HISTORY) this.past.shift()
      this.future = []
    }
    this.doc = doc
    this.dirty = true
    this.emit('doc')
  }

  /** Everything until `endDrag` becomes one undo step. */
  beginDrag(label: string): void { this.drag ??= { doc: this.doc, label } }
  endDrag(): void {
    const d = this.drag
    this.drag = undefined
    if (!d || d.doc === this.doc) return
    this.past.push({ doc: d.doc, label: d.label })
    this.future = []
    this.emit('doc')
  }
  /** Puts everything back as it was at `beginDrag`. */
  cancelDrag(): void {
    const d = this.drag
    this.drag = undefined
    if (!d || d.doc === this.doc) return
    this.doc = d.doc
    this.frame = Math.min(this.frame, this.clip.length)
    this.emit('doc')
  }
  get dragging(): boolean { return this.drag !== undefined }
  undo(): void { this.step(this.past, this.future) }
  redo(): void { this.step(this.future, this.past) }
  private step(from: Step[], to: Step[]): void {
    if (this.drag) return
    const s = from.pop()
    if (!s) return
    to.push({ doc: this.doc, label: s.label })
    this.doc = s.doc
    this.pending.clear()
    this.forgetStops()
    this.selectedKeys = new Set()
    this.frame = Math.min(this.frame, this.clip.length)
    this.dirty = true
    this.emit('doc')
  }

  setClip(clip: Clip, label: string): void {
    if (clip === this.clip) return
    this.commit({ ...this.doc, clips: this.doc.clips.map((c) => (c.id === this.clip.id ? clip : c)) }, label)
  }

  // ---------- showing ----------

  /** How the springs swing in the open animation. While something is dragged the last swing stays, so nothing runs away from the pointer. */
  private get motion(): Motion | undefined {
    const { clip, limbs } = this
    const { springs } = this.doc
    if (this.calm || !springs.length) return undefined
    const { clamp } = this
    const had = this.swung
    if (had && had.springs === springs && had.limbs === limbs && had.clamp === clamp) {
      if (had.clip === clip) return had.motion
      const same = (['id', 'length', 'fps', 'loop', 'springsOff'] as const).every((k) => had.clip[k] === clip[k])
      if (this.drag && same) return had.motion
    }
    this.swung = { clip, springs, limbs, clamp, motion: swing(this.rig, clip, springs, limbs, clamp) }
    return this.swung.motion
  }
  /** Puts the model in the pose of the current frame. */
  refresh(): void { this.show(this.frame, this.motion, this.pending) }
  /** The current frame as the keys have it, without any spring. Everything that sets or saves a whole pose starts from here. */
  private poseKeys(): void { this.show(this.frame, undefined, this.pending) }
  private show(f: number, motion: Motion | undefined, pending?: ReadonlyMap<string, readonly number[]>): void {
    const missed = applyPose(this.rig, this.clip, f, { limbs: this.limbs, springs: motion, ...(pending ? { pending } : {}) })
    if (pending) this.missed = missed
    this.shown = { motion, f }
    this.showProps(this.clip, f)
  }
  /** Shows any frame, with everything in the right hands. */
  pose(f: number): void { this.show(f, this.motion) }
  /** A value of a part as a key would have it: what the model shows, without the spring. The only way from a shown pose to a key. */
  keyed(i: number, c: Channel): number[] { return withoutSpring(this.rig, this.shown.motion, i, c, this.shown.f) }
  /** The chosen stretch, or everything. */
  get stretch(): readonly [number, number] {
    const [a, b] = this.range ?? [0, this.clip.length]
    return [Math.min(a, this.clip.length), Math.min(b, this.clip.length)]
  }
  setRange(range: readonly [number, number] | undefined): void {
    const [a, b] = (range ?? [0, 0]).map((f) => Math.max(0, Math.min(this.clip.length, Math.round(f)))) as [number, number]
    this.range = range && a !== b ? [Math.min(a, b), Math.max(a, b)] : undefined
    this.emit('select')
  }
  setFrame(f: number, keepPlaying = false): void {
    const next = Math.max(0, Math.min(this.clip.length, keepPlaying ? f : Math.round(f)))
    if (!keepPlaying && this.playing) this.setPlaying(false)
    if (next === this.frame) return
    this.frame = next
    this.pending.clear()
    this.forgetStops()
    this.emit('frame')
  }
  setPlaying(on: boolean): void {
    if (on === this.playing) return
    this.playing = on
    if (on && !this.clip.loop && this.frame >= this.clip.length) this.frame = 0
    if (!on) this.frame = this.wholeFrame
    this.emit('play')
    this.emit('frame')
  }
  tick(dt: number): void {
    if (!this.playing) return
    let f = this.frame + dt * this.clip.fps
    if (f >= this.clip.length) {
      if (this.clip.loop) f %= this.clip.length
      else {
        this.frame = this.clip.length
        this.setPlaying(false)
        return
      }
    }
    this.setFrame(f, true)
  }
  jumpKey(dir: 1 | -1): void {
    const frames = [...new Set([...C.keyFrames(this.clip), 0, this.clip.length])].sort((a, b) => a - b)
    const next = dir > 0 ? frames.find((f) => f > this.frame) : frames.findLast((f) => f < this.frame)
    if (next !== undefined) this.setFrame(next)
  }

  select(i: number): void {
    if (i !== this.selected) this.forgetStops()
    this.selected = i
    // Every part of a machine can do both. Most of them turn.
    if (i >= 0) this.tool = this.movable(i) && ((!this.rig.machine && !this.loose(i)) || this.tipLimb(i) || this.jointOf(i)?.kind === 'slider' || (this.clip.tracks[trackId(this.rig.nodes[i]!.key, 'p')] && !this.clip.tracks[trackId(this.rig.nodes[i]!.key, 'q')])) ? 'move' : 'rotate'
    this.emit('select')
  }
  limbOf(i: number): Limb | undefined { return this.limbs.find((l) => l.end === i || l.middle === i || l.upper === i) }
  tipLimb(i: number): Limb | undefined { return this.limbs.find((l) => l.end === i) }
  /** A bone of something that is not a body, like a lid or a spring: it may leave its joint. */
  private loose(i: number): boolean { return this.rig.human.size < 10 && this.rig.nodes[i]!.parent >= 0 }
  /** A helper bone copies another bone and cannot be posed. */
  byItself(i: number): boolean { return this.rig.nodes[i]?.follows !== undefined }
  /** The bone to pose where this one moves the skin. */
  posable(i: number): number { return posable(this.rig, i) }
  /** Can this bone be dragged to a new place (body, a hand or foot with IK, or any part of a thing)? */
  movable(i: number): boolean {
    if (i < 0 || this.byItself(i)) return false
    const limb = this.tipLimb(i)
    if (limb) return this.ikOn(limb.id) || this.pinOf(limb.id) !== undefined
    if (this.doc.joints[this.rig.nodes[i]!.key]?.kind === 'slider') return true
    return this.rig.nodes[i]!.parent < 0 || this.rig.human.get('center:hips') === i || this.loose(i) || !(this.rig.nodes[i]!.object as { isBone?: boolean }).isBone
  }
  setTool(t: Tool): void { this.tool = t; this.emit('select') }
  setView(change: Partial<Editor['view']>): void { Object.assign(this.view, change); this.emit('view') }

  // ---------- posing ----------

  /** Remembers which joints held a change back, for the panel, the view and an assistant. */
  private heldBack(stops: readonly Stop[], short?: string): void {
    this.stopped = stops
    this.short = short
    for (const s of stops) this.stops.push({ ...s, frame: this.wholeFrame })
  }
  private forgetStops(): void { this.stopped = []; this.short = undefined }
  /** Saves a change of pose, after bringing its joints back to where they can go. */
  private writeWithin(changes: readonly [number, Channel][], label: string): void {
    this.heldBack(this.limits.settle([...new Set(changes.map(([i]) => i))]))
    this.write(changes, label, true)
  }
  /** `within` keeps the other frames a wide change counts for inside the limits too. */
  private write(all: readonly [number, Channel][], label: string, within = false): void {
    const changes = all.filter(([i]) => !this.byItself(i))
    if (!changes.length && all.length) { this.refresh(); return }
    const f = this.wholeFrame
    if (!within) this.forgetStops()
    this.rig.root.updateMatrixWorld(true)
    const values = this.asKeys(changes, within)
    // Only now: when it stops it shows the frame anew, without the change.
    if (this.playing) this.setPlaying(false)
    if (!this.autoKey) {
      for (const [i, c, value] of values) this.pending.set(trackId(this.rig.nodes[i]!.key, c), value)
      this.dirty = true
      this.emit('doc')
      return
    }
    let clip = this.clip
    const spread = this.spread(f)
    for (const [i, c, value] of values) {
      const id = trackId(this.rig.nodes[i]!.key, c)
      const rest = restValue(this.rig, i, c)
      if (!spread) { clip = C.writeKey(clip, id, f, value, rest); continue }
      const wide = M.spreadKey(this.rig, clip, id, f, value, rest, spread)
      clip = within && c === 'q' ? this.noWorse(clip, wide, i, id, rest) : wide
    }
    this.setClip(clip, label)
  }
  /** What changed parts are as keys. A joint that is fine while it swings has to be fine without its swing as well. */
  private asKeys(changes: readonly [number, Channel][], within: boolean): (readonly [number, Channel, readonly number[]])[] {
    const values = changes.map(([i, c]) => [i, c, this.keyed(i, c)] as const)
    if (!within || !this.natural || !this.shown.motion) return values
    this.poseKeys()
    for (const [i, c, value] of values) { const o = this.rig.nodes[i]!.object; (c === 'q' ? o.quaternion : c === 'p' ? o.position : o.scale).fromArray(value) }
    this.rig.root.updateMatrixWorld(true)
    const more = this.limits.settle([...new Set(changes.map(([i]) => i))])
    if (more.length) this.stopped = [...this.stopped, ...more]
    return changes.map(([i, c]) => [i, c, readChannel(this.rig, i, c)] as const)
  }
  private noWorse(before: Clip, after: Clip, i: number, id: string, rest: readonly number[]): Clip {
    const loop = after.loop ? after.length : undefined
    const was = before.tracks[id]
    return C.withTrack(after, id, after.tracks[id]!.map((k) => {
      const kept = this.limits.noWorse(i, new Quaternion().fromArray(was ? sampleTrack(was, k.f, true, loop) : [...rest]), new Quaternion().fromArray(k.v as number[]))
      return kept ? { ...k, v: kept.toArray() } : k
    }))
  }
  private spread(f: number): M.Spread | undefined {
    const { mode, fade } = this.reachOf
    if (mode === 'frame') return undefined
    if (mode === 'around') return { from: f, to: f, fade: Math.max(1, fade) }
    const [from, to] = this.stretch
    return { from, to, fade, same: mode === 'same' }
  }
  private limbBones = (l: Limb): [number, Channel][] => [[l.upper, 'q'], [l.middle, 'q'], [l.end, 'q']]

  /** Saves whatever rotation the gizmo gave a bone. On a pinned limb the held result is saved. */
  commitRotation(i: number): void {
    const tip = this.tipLimb(i)
    const pin = tip && this.pinOf(tip.id)
    if (tip && pin?.lockRot) {
      const rot = worldRot(this.rig.nodes[i]!.object).toArray() as unknown as Pin['rot']
      this.setClip(C.updatePin(this.clip, pin.id, { rot }), 'Turn pin')
      return
    }
    const limb = this.limbs.find((l) => l.upper === i || l.middle === i)
    const held = limb && this.natural ? this.pinOf(limb.id) : undefined
    if (limb && held) {
      // The pin pulls the limb back, so the rest of it has to follow in a natural way.
      this.heldBack(this.limits.settle([i]))
      this.limits.reach(limb, new Vector3(...held.pos), held.lockRot ? new Quaternion(...held.rot) : undefined)
      this.write(this.limbBones(limb), 'Rotate', true)
      return
    }
    this.writeWithin([[i, 'q']], 'Rotate')
  }
  commitMove(i: number): void { this.writeWithin([[i, 'p']], 'Move') }

  /** Drags a hand or foot. While pinned, this moves the pin itself. */
  moveTip(limb: Limb, at: Vector3, angle?: Quaternion): void {
    const pin = this.pinOf(limb.id)
    if (pin) {
      this.forgetStops()
      this.setClip(C.updatePin(this.clip, pin.id, { pos: at.toArray() }), 'Move pin')
      return
    }
    const keep = this.keepAngle ? angle : undefined
    if (this.natural) {
      const { reached, stops } = this.limits.reach(limb, at, keep)
      this.heldBack(stops, reached ? undefined : limb.id)
    } else {
      this.heldBack([], reach(this.rig, limb, at, keep) ? undefined : limb.id)
    }
    this.write(this.limbBones(limb), `Move ${limb.label.toLowerCase()}`, true)
  }
  swivelLimb(limb: Limb, angle: number): void {
    // A pin bends the limb after the spring, so what it shows says nothing about the keys.
    if (this.pinOf(limb.id)) this.poseKeys()
    this.heldBack(this.limits.swivel(limb, angle))
    this.write(this.limbBones(limb), 'Swing joint', true)
  }
  /** Gives a part exactly this value, as a key. A spring swings on top of it. */
  setLocal(i: number, channel: Channel, value: readonly number[]): void {
    this.poseKeys()
    const o = this.rig.nodes[i]!.object
    if (channel === 'q') o.quaternion.fromArray(value as number[])
    else (channel === 'p' ? o.position : o.scale).fromArray(value as number[])
    this.rig.root.updateMatrixWorld(true)
    if (channel === 'q') this.commitRotation(i)
    else this.writeWithin([[i, channel]], 'Edit value')
  }
  /** How big a bone is at this frame, with everything that hangs from it. 1 is as it was made. */
  sizeOf(i: number): number { return this.keyed(i, 's')[0]! / this.rig.nodes[i]!.rest.s.x }
  setSize(i: number, size: number): void {
    if (!(size > 0)) throw new Error('A size has to be more than 0. Use a small one, like 0.01, to make a part disappear.')
    this.setLocal(i, 's', this.rig.nodes[i]!.rest.s.toArray().map((v) => v * size))
  }
  resetBone(i: number): void {
    this.poseKeys()
    const n = this.rig.nodes[i]!
    n.object.quaternion.copy(n.rest.q)
    n.object.position.copy(n.rest.p)
    n.object.scale.copy(n.rest.s)
    this.write([[i, 'q'], ...(['p', 's'] as const).filter((c) => this.changes(i, c)).map((c): [number, Channel] => [i, c])], 'Reset bone')
  }
  /** Is there anything about this channel of a bone in this animation, keyed or not keyed yet? */
  private changes(i: number, c: Channel): boolean {
    const id = trackId(this.rig.nodes[i]!.key, c)
    return this.clip.tracks[id] !== undefined || this.pending.has(id)
  }
  setMorph(name: string, value: number): void {
    const id = trackId(name, 'w')
    if (!this.autoKey) {
      this.pending.set(id, [value])
      this.emit('doc')
      return
    }
    const rest = this.rig.morphs.find((m) => m.name === name)?.rest ?? 0
    const spread = this.spread(this.wholeFrame)
    this.setClip(spread ? M.spreadKey(this.rig, this.clip, id, this.wholeFrame, [value], [rest], spread) : C.writeKey(this.clip, id, this.wholeFrame, [value], [rest]), 'Change face')
  }
  morphValue(name: string): number {
    const m = this.rig.morphs.find((x) => x.name === name)
    return m ? (m.places[0]!.mesh.morphTargetInfluences![m.places[0]!.index] ?? 0) : 0
  }

  /** Bones that make up the pose: the whole body, or every bone on other rigs. */
  private bodyBones(): number[] {
    const human = [...new Set(this.rig.human.values())]
    const base = human.length >= 10 ? human : this.rig.nodes.map((_, i) => i)
    const used = this.rig.nodes.flatMap((n, i) => ((['q', 'p', 's'] as const).some((c) => this.clip.tracks[trackId(n.key, c)]) ? [i] : []))
    return [...new Set([...base, ...used])].filter((i) => !this.byItself(i))
  }
  private withMoves = (bones: readonly number[]): [number, Channel][] =>
    bones.flatMap((i): [number, Channel][] => {
      const n = this.rig.nodes[i]!
      const moves = this.rig.human.get('center:hips') === i || n.parent < 0 || this.changes(i, 'p')
      return [[i, 'q'], ...(moves ? [[i, 'p'] as [number, Channel]] : []), ...(this.changes(i, 's') ? [[i, 's'] as [number, Channel]] : [])]
    })

  /** Keys the pose you see, for the whole body or only the selected bone. */
  keyPose(onlySelected = false): void {
    if (onlySelected && (this.selected < 0 || this.byItself(this.selected))) return
    this.poseKeys()
    const f = this.wholeFrame
    let clip = this.clip
    for (const [i, c] of this.withMoves(onlySelected ? [this.selected] : this.bodyBones())) clip = C.writeKey(clip, trackId(this.rig.nodes[i]!.key, c), f, readChannel(this.rig, i, c), restValue(this.rig, i, c))
    for (const [id, v] of this.pending) if (id.endsWith('|w')) clip = C.writeKey(clip, id, f, v)
    this.pending.clear()
    this.setClip(clip, onlySelected ? 'Key bone' : 'Key pose')
  }
  copyPose(): void {
    this.poseKeys()
    this.copiedPose = new Map(this.withMoves(this.bodyBones()).map(([i, c]) => [trackId(this.rig.nodes[i]!.key, c), readChannel(this.rig, i, c)]))
    this.refresh()
  }
  get hasPose(): boolean { return this.copiedPose !== undefined }
  pastePose(): void {
    if (!this.copiedPose) return
    this.poseKeys()
    const changes: [number, Channel][] = []
    for (const [id, v] of this.copiedPose) {
      const channel = id.slice(-1) as Channel
      const i = this.rig.byKey.get(id.slice(0, -2))
      if (i === undefined) continue
      const o = this.rig.nodes[i]!.object
      if (channel === 'q') o.quaternion.fromArray(v as number[])
      else (channel === 'p' ? o.position : o.scale).fromArray(v as number[])
      changes.push([i, channel])
    }
    this.write(changes, 'Paste pose')
  }
  mirror(mode: 'swap' | 'toRight' | 'toLeft'): void {
    this.poseKeys()
    const changed = mirrorPose(this.rig, mode)
    const body = new Set(this.bodyBones())
    this.write(this.withMoves(changed.filter((i) => body.has(i) || this.rig.mirror[i] !== i)), 'Mirror pose')
  }
  restPose(): void {
    const bones = this.bodyBones()
    this.poseKeys()
    for (const i of bones) {
      const n = this.rig.nodes[i]!
      n.object.quaternion.copy(n.rest.q)
      n.object.position.copy(n.rest.p)
      n.object.scale.copy(n.rest.s)
    }
    this.write(this.withMoves(bones), 'Reset pose')
  }
  hand(side: 'left' | 'right', shape: HandShape): void {
    const pose = handPose(this.rig, side, shape)
    if (!pose.size) return
    this.poseKeys()
    for (const [i, q] of pose) this.rig.nodes[i]!.object.quaternion.copy(q)
    this.writeWithin([...pose.keys()].map((i) => [i, 'q']), 'Hand shape')
  }

  /** How the fingers are at this frame. */
  handNow(side: HandSide): HandPose {
    if (!this.shown.motion) return readHand(this.rig, side)
    const { f } = this.shown
    this.poseKeys()
    const pose = readHand(this.rig, side)
    this.pose(f)
    return pose
  }
  /** Turns a whole hand: where the fingers point and which way the palm faces, as directions in the scene. */
  aimHand(side: HandSide, points: Vector3, palm: Vector3): boolean {
    const turn = aimHand(this.rig, side, points, palm)
    const i = this.rig.human.get(`${side}:hand`)
    if (!turn || i === undefined) return false
    setWorldRot(this.rig.nodes[i]!.object, turn)
    this.commitRotation(i)
    return true
  }

  // ---------- poses from pictures ----------

  /** Pulls a point of the trunk or head to a place: the hips move, the spine bends, the head looks. */
  pullPoint(name: PointName, to: Vector3): void {
    const { rig } = this
    const at = bodyMarks(rig)[name]
    const hips = rig.human.get('center:hips')
    if (!at || hips === undefined) return
    if (name.endsWith('_hip')) {
      const o = rig.nodes[hips]!.object
      const place = worldPos(o).add(to).sub(at)
      o.position.copy(o.parent ? o.parent.worldToLocal(place) : place)
      o.updateMatrixWorld(true)
      this.commitMove(hips)
      return
    }
    const spine = [...rig.human].filter(([s]) => s.startsWith('center:spine')).map(([, i]) => i)
    const head = ['center:neck', 'center:head'].flatMap((s) => rig.human.get(s as 'center:neck') ?? [])
    const bones = (name === 'neck' || name.endsWith('_shoulder') ? spine : head).sort((a, b) => rig.nodes[a]!.depth - rig.nodes[b]!.depth)
    if (!bones.length) return
    // Every bone takes its share, and the last one brings the point there.
    bones.forEach((i, k) => {
      const o = rig.nodes[i]!.object
      const pivot = worldPos(o)
      const now = bodyMarks(rig)[name]!.sub(pivot)
      const wanted = to.clone().sub(pivot)
      if (now.length() < 1e-9 || wanted.length() < 1e-9) return
      turnInWorld(o, new Quaternion().slerp(new Quaternion().setFromUnitVectors(now.normalize(), wanted.normalize()), 1 / (bones.length - k)))
    })
    this.writeWithin(bones.map((i) => [i, 'q']), `Move ${name.replace('_', ' ')}`)
  }

  /** Poses the whole body from the points of a coloured skeleton, on the current frame. */
  poseFrom(skeleton: Skeleton, o: SolveOptions = {}): Solved {
    this.poseKeys()
    try {
      const solved = solvePose(this.rig, skeleton, { ...o, ...(this.natural ? { settle: () => this.heldBack(this.limits.settleBody(this.rig.limbs)) } : {}) })
      const fingers = new Set([...this.rig.human].filter(([s]) => /:(thumb|index|middle|ring|little)\d/.test(s) && !skeleton.hands[s.split(':')[0] as HandSide]).map(([, i]) => i))
      const hips = this.rig.human.get('center:hips')!
      this.write([...[...new Set(this.rig.human.values())].filter((i) => !fingers.has(i)).map((i): [number, Channel] => [i, 'q']), [hips, 'p']], 'Pose from points', true)
      return solved
    } catch (e) {
      this.refresh()
      throw e
    }
  }
  /** The picture for the current frame: the one on it, or the last one before it. */
  get picture(): ClipPicture | undefined { return C.pictureAt(this.clip, this.wholeFrame) }
  /** Puts a picture on the current frame, in place of one that is already there. */
  async addPicture(name: string, data: ArrayBuffer, view = 0): Promise<ClipPicture> {
    const image = await createImageBitmap(new Blob([data])).catch(() => { throw new Error(`${name} is not a picture that can be opened. Use PNG, JPG or WebP.`) })
    const { width, height } = image
    image.close()
    let source = `${PICTURE}${name.replace(/[/\\]/g, '_')}`
    for (let n = 2; this.propFiles.has(source); n++) source = `${PICTURE}${n}-${name.replace(/[/\\]/g, '_')}`
    this.propFiles = new Map([...this.propFiles, [source, data]])
    const picture: ClipPicture = { id: newId('picture'), f: this.wholeFrame, source, width, height, view }
    this.setClip(C.setPicture(this.clip, picture), 'Add picture')
    return picture
  }
  changePicture(id: string, change: Partial<Omit<ClipPicture, 'id' | 'source'>>, label = 'Change picture'): void {
    const p = this.clip.pictures?.find((x) => x.id === id)
    if (p) this.setClip(C.setPicture(this.clip, { ...p, ...change }), label)
  }
  removePicture(id: string): void { this.setClip(C.removePicture(this.clip, id), 'Remove picture') }
  /** Poses the character like the points in a picture, on the picture's own frame. */
  posePicture(id: string, skeleton: Skeleton, o: SolveOptions = {}): Solved {
    const p = this.clip.pictures?.find((x) => x.id === id)
    if (!p) throw new Error('That picture is not there any more.')
    this.setFrame(p.f)
    const own = !this.dragging
    if (own) this.beginDrag('Pose from picture')
    try {
      const solved = this.poseFrom(skeleton, { view: p.view, centre: p.width / 2, ...(p.facing !== undefined ? { facing: p.facing } : {}), ...o })
      this.changePicture(id, { view: solved.fit.view, fit: solved.fit, points: { ...skeleton.body } as Record<string, readonly number[]>, ...(o.facing !== undefined ? { facing: o.facing } : {}) })
      return solved
    } finally {
      if (own) this.endDrag()
    }
  }

  // ---------- joints ----------

  /** Do joints keep to how far they go? */
  get natural(): boolean { return this.doc.natural }
  setNatural(on: boolean): void {
    this.forgetStops()
    if (on !== this.natural) this.commit({ ...this.doc, natural: on }, on ? 'Keep joints natural' : 'Free all joints')
  }
  jointOf(i: number): JointLimit | undefined { return this.doc.joints[this.rig.nodes[i]!.key] }
  /** Chooses what kind of joint a bone is. Without one it is natural again, or free. Existing keys stay as they are. */
  setJoint(i: number, limit: JointLimit | undefined): void {
    if (this.byItself(i)) throw new Error(`${this.rig.nodes[i]!.label} is a helper bone and moves by itself.`)
    const { [this.rig.nodes[i]!.key]: _, ...others } = this.doc.joints
    const good = limit && checkJoint(limit)
    if (limit && !good) throw new Error('A hinge or slider needs a direction and two numbers, and a ball needs how far it tips and twists.')
    this.forgetStops()
    this.commit({ ...this.doc, joints: good ? { ...others, [this.rig.nodes[i]!.key]: good } : others }, 'Change joint')
    if (this.selected === i) this.select(i)
  }
  /** A joint in numbers, as its keys have it, so that a number you type is the one you see afterwards. */
  readJoint(i: number): Reading[] { return this.limits.read(i, new Quaternion().fromArray(this.keyed(i, 'q')), new Vector3().fromArray(this.keyed(i, 'p'))) }
  /** How far a bone is turned about a direction, or moved along it, in the pose on screen. */
  jointNow(i: number, kind: 'hinge' | 'slider', axis: Direction): number { return Math.round(this.limits.along(i, kind, axis) * 10) / 10 }
  /** Sets one of the numbers a joint is read in, like how far a knee is bent. */
  turnJoint(i: number, name: string, value: number): void {
    this.poseKeys()
    const { q, p } = this.limits.typed(i, name, value)
    const slides = this.jointOf(i)?.kind === 'slider'
    this.setLocal(i, slides ? 'p' : 'q', slides ? p.toArray() : q.toArray())
  }
  /** Joints that are clearly too far in this animation. With the switch off nothing is too far. */
  checkJoints([from, to]: readonly [number, number] = [0, this.clip.length]): Fault[] {
    if (!this.natural) return []
    try { return findFaults(this.rig, this.clip, this.limits, this.limbs, from, to) } finally { this.refresh() }
  }
  /** Brings those back to where they can go, on the chosen frames only. */
  fixJoints([from, to]: readonly [number, number] = this.stretch): { fixed: Fault[]; left: Fault[] } {
    if (!this.natural) throw new Error('Switch on “Keep joints natural” first. Without it no joint is wrong.')
    const { clip, fixed, left } = mendJoints(this.rig, this.clip, this.limits, this.limbs, from, to)
    this.rework(clip, 'Fix joints', this.range)
    this.refresh()
    return { fixed, left }
  }

  // ---------- IK and pins ----------

  ikOn(limb: string): boolean { return this.doc.ik.has(limb) }
  toggleIk(limb: string): void {
    const ik = new Set(this.doc.ik)
    if (!ik.delete(limb)) ik.add(limb)
    this.commit({ ...this.doc, ik }, ik.has(limb) ? 'IK on' : 'IK off')
    if (this.tipLimb(this.selected)?.id === limb) this.select(this.selected)
  }
  pinOf(limb: string): Pin | undefined { return C.pinAt(this.clip, limb, this.wholeFrame) }

  /** Pins a hand or foot where it is now, from this frame on; or lets it go from this frame on. */
  togglePin(limb: Limb): void {
    if (this.playing) this.setPlaying(false)
    const f = this.wholeFrame
    const pin = this.pinOf(limb.id)
    if (pin) {
      let clip = this.clip
      if (f > pin.start) clip = anchorPin(this.rig, clip, limb, pin, f, this.limbs)
      this.setClip(C.releasePin(clip, pin.id, f), `Unpin ${limb.label.toLowerCase()}`)
    } else {
      this.refresh()
      const o = this.rig.nodes[limb.end]!.object
      // It holds where you see it. The keys under it stay free of the spring that may have carried it there.
      const clip = C.addPin(this.clip, {
        limb: limb.id, start: f, end: null, lockRot: true, ease: 0,
        pos: worldPos(o).toArray(), rot: worldRot(o).toArray() as unknown as Pin['rot'],
      })
      this.poseKeys()
      this.setClip(keyLimb(this.rig, clip, limb, f), `Pin ${limb.label.toLowerCase()}`)
    }
    if (this.tipLimb(this.selected)?.id === limb.id) this.select(this.selected)
  }
  changePin(id: string, change: Partial<Pin>, label = 'Change pin'): void { this.setClip(C.updatePin(this.clip, id, change), label) }
  /** After an end of the pin was dragged: key the held pose there so nothing jumps. */
  settlePin(id: string): void {
    const pin = this.clip.pins.find((p) => p.id === id)
    const limb = pin && this.limbs.find((l) => l.id === pin.limb)
    if (!pin || !limb) return
    let clip = anchorPin(this.rig, this.clip, limb, pin, pin.start, this.limbs)
    if (pin.end !== null) clip = anchorPin(this.rig, clip, limb, pin, pin.end, this.limbs)
    this.setClip(clip, 'Change pin')
  }
  deletePin(id: string): void { this.setClip(C.removePin(this.clip, id), 'Remove pin') }

  /** Turns the selected bone into the tip of its own IK limb, or back. */
  toggleCustomLimb(i: number): boolean {
    const key = this.rig.nodes[i]!.key
    if (this.doc.customTips.includes(key)) {
      const id = `custom:${key}`
      const ik = new Set(this.doc.ik)
      ik.delete(id)
      const clips = this.doc.clips.map((c) => ({ ...c, pins: c.pins.filter((p) => p.limb !== id) }))
      this.commit({ ...this.doc, clips, ik, customTips: this.doc.customTips.filter((k) => k !== key) }, 'Remove IK limb')
    } else {
      const limb = this.byItself(i) ? undefined : customLimb(this.rig, i)
      if (!limb) return false
      this.commit({ ...this.doc, ik: new Set([...this.doc.ik, limb.id]), customTips: [...this.doc.customTips, key] }, 'Add IK limb')
    }
    this.select(i)
    return true
  }

  // ---------- keys ----------

  selectKeys(names: ReadonlySet<string>): void { this.selectedKeys = names; this.emit('select') }
  deleteSelectedKeys(): void {
    if (!this.selectedKeys.size) return
    const names = this.selectedKeys
    this.selectedKeys = new Set()
    this.setClip(C.deleteKeys(this.clip, names), 'Delete keys')
  }
  moveSelectedKeys(delta: number, from: Clip, names: ReadonlySet<string>): void {
    const r = C.moveKeys(from, names, delta)
    this.selectedKeys = r.names
    this.setClip(r.clip, 'Move keys')
  }
  easeSelectedKeys(e: Ease): void { this.setClip(C.setEase(this.clip, this.selectedKeys, e), 'Change easing') }
  /** Shapes the time between the poses around the current frame. */
  easeHere(e: Ease): void {
    if (!posesAround(this.clip, this.wholeFrame + 0.5)) throw new Error('This frame is not between two key poses.')
    this.setClip(setEaseAt(this.clip, this.wholeFrame, e), 'Change easing')
  }
  /** Keys a pose between the ones around the current frame: 0 like the one before, 1 like the one after. */
  inBetween(w: number): void {
    if (!posesAround(this.clip, this.wholeFrame)) throw new Error('This frame is not between two key poses.')
    this.pending.clear()
    this.setClip(inBetween(this.clip, this.wholeFrame, w), 'In-between')
  }
  copySelectedKeys(): boolean {
    if (!this.selectedKeys.size) return false
    this.copiedKeys = C.copyKeys(this.clip, this.selectedKeys)
    return true
  }
  pasteKeys(): boolean {
    if (!this.copiedKeys) return false
    const r = C.pasteKeys(this.clip, this.copiedKeys, this.wholeFrame)
    this.selectedKeys = r.names
    this.setClip(r.clip, 'Paste keys')
    return true
  }

  // ---------- clips ----------

  private switchTo(clips: readonly Clip[], active: string, label: string): void {
    this.pending.clear()
    this.selectedKeys = new Set()
    this.range = undefined
    this.frame = 0
    this.commit({ ...this.doc, clips, active }, label)
    this.emit('frame')
  }
  openClip(id: string): void { this.switchTo(this.doc.clips, id, 'Switch animation') }
  newClip(copy: boolean): void {
    const c = copy ? { ...this.clip, id: newId('clip'), name: `${this.clip.name} copy` } : C.emptyClip(`Animation ${this.clips.length + 1}`, this.clip.fps, 60)
    this.switchTo([...this.doc.clips, c], c.id, copy ? 'Duplicate animation' : 'New animation')
  }
  deleteClip(): void {
    const left = this.doc.clips.filter((c) => c.id !== this.clip.id)
    if (!left.length) left.push(C.emptyClip('Animation 1', this.clip.fps, 60))
    this.switchTo(left, left[0]!.id, 'Delete animation')
  }
  /** Makes the end meet the start, for a clean loop. */
  closeLoop(): void {
    let clip = this.clip
    for (const [id, t] of Object.entries(clip.tracks)) if (t.length > 1) clip = C.withTrack(clip, id, C.writeKey(clip, id, clip.length, t[0]!.f === 0 ? t[0]!.v : t.at(-1)!.v).tracks[id])
    this.setClip(clip, 'Match end to start')
  }
  /** Walks on the spot: takes out the steady travel along the floor and keeps the sway. */
  stayInPlace(): boolean {
    const moving = this.rig.human.get('center:hips') ?? this.rig.nodes.findIndex((n) => this.clip.tracks[trackId(n.key, 'p')])
    const node = this.rig.nodes[moving]
    const track = node && this.clip.tracks[trackId(node.key, 'p')]
    if (!node || !track) return false
    const at = (f: number): Vector3 => { applyPose(this.rig, this.clip, f, { limbs: this.limbs, ignorePins: true }); return worldPos(node.object) }
    const trip = at(this.clip.length).sub(at(0)).setY(0)
    const parent = node.object.parent
    // The same trip, measured the way this bone's own place is.
    const local = parent ? parent.worldToLocal(trip.clone()).sub(parent.worldToLocal(new Vector3())) : trip
    this.refresh()
    if (trip.length() < this.rig.height * 1e-4) return false
    const keys = track.map((k) => ({ ...k, v: [local.x, local.y, local.z].map((d, c) => k.v[c]! - (d * k.f) / this.clip.length) }))
    this.setClip(C.withTrack(this.clip, trackId(node.key, 'p'), keys), 'Stay in place')
    return true
  }
  /** Fewer keys, same motion: within about half a degree and a few millimetres. */
  simplify(): { before: number; after: number } {
    const count = (c: Clip): number => Object.values(c.tracks).reduce((n, t) => n + t.length, 0)
    const before = count(this.clip)
    const tracks = Object.fromEntries(
      Object.entries(this.clip.tracks).map(([id, t]) => {
        return [id, reduceTrack(t, id.endsWith('|q'), M.tolerance(this.rig, id))]
      }),
    )
    this.setClip({ ...this.clip, tracks }, 'Simplify keys')
    this.selectedKeys = new Set()
    return { before, after: count(this.clip) }
  }

  // ---------- action ----------

  /** For tools that change the clip in one go: the frame and the chosen stretch stay inside it. */
  private rework(clip: Clip, label: string, range?: readonly [number, number]): void {
    if (this.playing) this.setPlaying(false)
    this.pending.clear()
    this.selectedKeys = new Set()
    if (clip.length !== this.clip.length || range) this.range = range
    this.frame = Math.min(this.wholeFrame, clip.length)
    this.setClip(clip, label)
  }
  /** Turns the whole body round or over between two frames. Distances are in metres. */
  spin(o: Omit<M.Spin, 'from' | 'to'>, [from, to] = this.stretch): void {
    this.rework(M.spin(this.rig, this.clip, { ...o, from, to, hop: (o.hop ?? 0) * this.metre, ...(o.travel ? { travel: o.travel.clone().multiplyScalar(this.metre) } : {}) }), o.kind === 'turn' ? 'Spin' : 'Flip')
  }
  changeSpeed(speed: number, ramp: number, [from, to] = this.stretch): void { this.rework(M.changeSpeed(this.rig, this.clip, from, to, speed, ramp), 'Change speed') }
  hitPause(frames: number, frame = this.wholeFrame): void { this.rework(M.hitPause(this.rig, this.clip, frame, Math.max(1, Math.round(frames))), 'Pause on a hit') }
  cut([from, to] = this.stretch): void {
    const at = this.wholeFrame - from
    this.rework(M.cut(this.clip, from, to), 'Cut')
    this.setFrame(Math.max(0, Math.min(to - from, at)))
  }
  scaleTravel(times: number, [from, to] = this.stretch): void { this.rework(M.scaleTravel(this.rig, this.clip, from, to, times), 'Change travel') }
  turnAll(degrees: number): void { this.rework(M.turnAll(this.rig, this.clip, degrees), 'Face another way') }
  keepStill(bones: readonly number[], catchUp: number, [from, to] = this.stretch): void {
    const caught = Math.min(this.clip.length, to + Math.max(1, Math.round(catchUp)))
    this.rework(M.keepStill(this.rig, this.clip, bones, from, to, caught), 'Hold still')
  }
  /** Some bones follow another animation from a frame on. Returns the last frame it changes. */
  layer(source: Clip, o: M.Layer): number {
    const r = M.layer(this.rig, this.clip, source, o)
    this.rework(r.clip, `Add from ${source.name}`, [o.at, r.end])
    return r.end
  }
  /** Plays another animation after this one. Returns the frame where it starts. */
  join(next: Clip, o: M.Join): number {
    // What the first one left somewhere is back in its usual place, unless the second one says otherwise.
    const back = this.props.filter((p) => this.clip.holds?.some((h) => h.prop === p.id) && !C.holdAt(next, p.id, 0)).map((p) => ({ prop: p.id, f: 0, bone: p.bone, at: p.at, turn: p.turn }))
    // A spring that rests in only one of the two is worked into the keys of the other, or it would swing twice or not at all.
    const settled = (c: Clip, other: Clip): Clip => {
      const live = this.springs.filter((s) => other.springsOff?.includes(s.id) && !c.springsOff?.includes(s.id)).map((s) => s.id)
      return live.length ? bakeSprings(this.rig, c, this.springs, live, this.limbs, this.clamp) : c
    }
    const [first, second] = [settled(this.clip, next), settled(next, this.clip)]
    const r = M.join(this.rig, first, back.length ? { ...second, holds: [...back, ...(second.holds ?? [])] } : second, o, this.limbs)
    this.rework(r.clip, `Join ${next.name}`)
    return r.start
  }
  /** Speed of a bone, or of the far end of a prop, in metres per second. */
  measure(what: { bone: number } | { prop: string }): M.Speeds {
    const object = 'prop' in what ? this.held.get(what.prop)?.object : undefined
    const tip = object && farEnd(object)
    try {
      const r = M.speeds(this.clip, (f) => {
        this.pose(f)
        return object && tip ? object.localToWorld(tip.clone()) : worldPos(this.rig.nodes['bone' in what ? what.bone : 0]!.object)
      })
      return { ...r, peak: r.peak / this.metre }
    } finally {
      this.refresh()
    }
  }

  // ---------- springs ----------

  get springs(): readonly Spring[] { return this.doc.springs }
  springsOf(i: number): readonly Spring[] { return i < 0 ? [] : this.springs.filter((s) => s.node === this.rig.nodes[i]!.key) }
  /** The spring that makes this part swing, its own or the one of something it hangs from. */
  swingsWith(i: number): Spring | undefined {
    const own = this.springsOf(i)[0]
    if (own || i < 0) return own
    for (let k = this.rig.nodes[i]!.parent; k >= 0; k = this.rig.nodes[k]!.parent) {
      const s = this.springsOf(k).find((x) => x.chain)
      if (s) return s
    }
    return undefined
  }
  private setSprings(springs: readonly Spring[], label: string): void { this.commit({ ...this.doc, springs }, label) }
  private springOf(id: string): Spring {
    const s = this.springs.find((x) => x.id === id)
    if (!s) throw new Error('That spring is not there any more.')
    return s
  }
  /** Lets a part swing. Without a choice, one that suits its name. A part can swing its angle and its place, each once. */
  addSpring(i: number, preset?: string, change: Partial<SpringShape> = {}): Spring {
    const n = this.rig.nodes[i]
    if (!n) throw new Error('Select the part that should swing first.')
    if (n.follows) throw new Error(`${n.label} is a helper bone and swings with ${this.rig.nodes[n.follows.node]!.label}. Give that one the spring.`)
    const taken = this.springsOf(i).map((s) => s.kind)
    let shape = { ...PRESETS[preset ?? presetFor(n.label)]!, ...change }
    if (taken.includes(shape.kind) && change.kind === undefined && preset === undefined) shape = { ...PRESETS[shape.kind === 'turn' ? 'Suspension' : 'Turret']!, ...change }
    if (taken.includes(shape.kind)) throw new Error(`${n.label} has a spring for its ${shape.kind === 'turn' ? 'angle' : 'place'} already. Change that one.`)
    const s = inRange({ id: newId('spring'), node: n.key, ...shape })
    this.setSprings([...this.springs, s], `Add spring to ${n.label}`)
    return s
  }
  changeSpring(id: string, change: Partial<SpringShape>, label = 'Change spring'): void {
    const s = this.springOf(id)
    if (change.kind && this.springs.some((x) => x !== s && x.node === s.node && x.kind === change.kind)) throw new Error(`This part has a spring for its ${change.kind === 'turn' ? 'angle' : 'place'} already.`)
    this.setSprings(this.springs.map((x) => (x === s ? inRange({ ...s, ...change }) : x)), label)
  }
  removeSpring(id: string): void {
    this.commit({ ...this.doc, springs: this.springs.filter((s) => s.id !== id), clips: this.doc.clips.map((c) => (c.springsOff?.includes(id) ? { ...c, springsOff: c.springsOff.filter((x) => x !== id) } : c)) }, 'Remove spring')
  }
  springRests(id: string): boolean { return this.clip.springsOff?.includes(id) === true }
  /** Switches a spring off in the open animation only, for motion that swings by itself already. */
  restSpring(id: string, off: boolean): void {
    if (this.springRests(id) === off) return
    const rest = (this.clip.springsOff ?? []).filter((x) => x !== id)
    this.setClip({ ...this.clip, springsOff: off ? [...rest, id] : rest }, off ? 'Spring off in this animation' : 'Spring on in this animation')
  }
  /** How far a spring swings in the open animation, in degrees or metres, and when it is calm again. */
  measureSpring(id: string): Measured {
    const { clip, springs, limbs, clamp } = this
    const all = this.measured.get(clip) ?? new Map<string, { springs: readonly Spring[]; limbs: readonly Limb[]; clamp: Clamp | undefined; out: Measured }>()
    this.measured.set(clip, all)
    const had = all.get(id)
    if (had && had.springs === springs && had.limbs === limbs && had.clamp === clamp) return had.out
    const turns = this.springOf(id).kind === 'turn'
    const m = measureSwing(this.rig, clip, springs, id, limbs, clamp)
    this.refresh()
    const out = { ...m, biggest: turns ? m.biggest : m.biggest / this.metre }
    all.set(id, { springs, limbs, clamp, out })
    return out
  }
  /** Makes the open animation long enough for a spring to come to rest. Returns how many frames that took. */
  addCalmFrames(id: string): number {
    const { missing } = this.measureSpring(id)
    if (missing) this.setClip(C.setLength(this.clip, this.clip.length + missing), 'Let it come to rest')
    return missing
  }
  /** Writes springs into keys you can edit, in this animation or in a copy of it, and switches them off there. */
  bakeSprings(ids: readonly string[] = this.springs.map((s) => s.id), copy = false): { keys: number } {
    const live = ids.filter((id) => !this.springRests(id))
    if (!live.length) throw new Error('These springs are off in this animation, so there is nothing to bake.')
    const own = !this.dragging
    if (own) this.beginDrag(copy ? 'Bake springs into a copy' : 'Bake springs to keys')
    try {
      const f = this.wholeFrame
      if (copy) this.newClip(true)
      const before = this.clip.tracks
      this.rework(bakeSprings(this.rig, this.clip, this.springs, live, this.limbs, this.clamp), 'Bake springs to keys')
      this.setFrame(f)
      return { keys: Object.entries(this.clip.tracks).reduce((n, [id, t]) => n + (before[id] === t ? 0 : t.length), 0) }
    } finally {
      if (own) this.endDrag()
    }
  }
  /** Runs changes with every spring at rest, so that all places and angles are those of the keys. */
  async withoutSprings<T>(run: () => T | Promise<T>): Promise<T> {
    if (!this.springs.length) return run()
    this.calm = true
    this.refresh()
    try { return await run() } finally {
      this.calm = false
      this.refresh()
    }
  }

  // ---------- skin weights ----------

  /** Weights that were changed here. Empty while everything is as the file has it. */
  get skin(): SkinWeights { return this.doc.skin }
  /** The arms, legs and skin that are needed to work out weights. */
  get bodily(): boolean { return this.rig.meshes.length > 0 && !missingJoints(this.rig).length }
  /** Shoulders and hips of a doll are not shaped like those of a person, so its new weights need a closer look. */
  get doll(): boolean { return isDoll(this.rig) }
  /** What was measured before, if nothing has changed since. */
  get weightReport(): WeightReport | undefined {
    const known = this.readings.get(this.bare)
    const [file, now] = [known?.get(AS_MADE), known?.get(this.doc.skin.size ? this.doc.skin : AS_MADE)]
    return file && now ? { file, now } : undefined
  }
  /** Puts the weights on the meshes: those of the file while the person compares, otherwise those of the document. */
  private dress(skin = this.view.oldWeights ? AS_MADE : this.doc.skin): void {
    if (skin === this.worn) return
    for (const k of new Set([...this.worn.keys(), ...skin.keys()])) if (this.worn.get(k) !== skin.get(k)) showWeights(this.rig.meshes[k]!, skin.get(k))
    this.worn = skin
  }
  /** Runs something that needs the reference body and leaves the model in its resting pose. */
  private async withBody<T>(run: (body: Body) => T): Promise<T> {
    const { model } = this
    this.body ??= this.bodyFile().then(readBody)
    let body: Body
    try { body = await this.body } catch (e) { this.body = undefined; throw e }
    if (model !== this.model) throw new Error('Another model was opened in the meantime.')
    try { return run(body) } finally { this.refresh(); this.emit('frame') }
  }
  /** Measures how the skin behaves in poses whose real shape is known. */
  checkWeights(): Promise<WeightReport> {
    return this.withBody((body) => {
      const known = this.readings.get(this.bare) ?? new Map<SkinWeights, readonly WeightReading[]>()
      this.readings.set(this.bare, known)
      const open = [AS_MADE, ...(this.doc.skin.size ? [this.doc.skin] : [])].filter((s) => !known.has(s))
      if (open.length) checkWeights(this.rig, body, open.map((s) => (s === AS_MADE ? undefined : s))).forEach((r, k) => known.set(open[k]!, r))
      return this.weightReport!
    })
  }
  /** Works out anew which bones move the skin, from how real people bend. Always starts from what the file says, so pressing it twice changes nothing more. */
  async fixWeights(o: Omit<WeightOptions, 'onto'> = {}): Promise<WeightReport> {
    await this.withBody((body) => {
      const made = autoWeights(this.rig, body, { ...o, onto: this.doc.skin })
      this.commit({ ...this.doc, skin: new Map([...this.doc.skin, ...made]) }, 'Fix weights')
    })
    return this.checkWeights()
  }
  /** Back to the weights, and the bones, of the file. */
  resetWeights(): void { if (this.doc.skin.size || this.helpers.length) this.commit({ ...this.doc, helpers: NO_HELPERS, skin: AS_MADE }, 'Weights of the file') }

  /** Helper bones that were added here. */
  get helpers(): readonly Helper[] { return this.doc.helpers }
  /** Helper bones this character could still get. */
  get missingHelpers(): readonly Helper[] { return this.lookForHelpers().list }
  /** Twist bones the character came with. Nothing says how they turn, so those limbs get none of ours. */
  get ownTwists(): readonly string[] { return this.lookForHelpers().twists }
  private lookForHelpers(): NonNullable<Editor['openHelpers']> {
    if (this.openHelpers?.model === this.model) return this.openHelpers
    const { rig, bodily, model } = this
    this.openHelpers = { model, list: bodily ? findHelpers(rig) : [], twists: bodily ? [...new Set(ownTwists(rig).values())] : [] }
    // Looking for them puts the character in its resting pose.
    this.refresh()
    return this.openHelpers
  }
  /**
   * Adds bones that turn a part of the way with the next one, and lets them share the skin: joints then keep their thickness
   * when they bend or twist. They move by themselves in every animation. Starts from what the file says, like `fixWeights`.
   */
  async addHelpers({ part = 'all', ...o }: Omit<WeightOptions, 'onto' | 'part'> & { readonly part?: HelperPart } = {}): Promise<WeightReport> {
    await this.withBody((body) => {
      const before = this.doc
      const more = findHelpers(this.rig, part)
      try {
        // The new bones have to be there before any skin can hang on them.
        if (more.length) { this.doc = { ...before, helpers: [...before.helpers, ...more] }; this.grow() }
        const { doc } = this
        const made = autoWeights(this.rig, body, { ...o, part, onto: doc.skin })
        this.doc = before
        this.commit({ ...doc, skin: new Map([...doc.skin, ...made]) }, more.length ? 'Add helper bones' : 'Fix weights')
      } catch (e) {
        this.doc = before
        this.grow()
        throw e
      }
    })
    return this.checkWeights()
  }
  /** Puts the helper bones of the document on the model, and takes off those it no longer has. */
  private grow(): void {
    const { helpers } = this.doc
    if (helpers === this.grown.helpers) return
    this.grown.take?.()
    const made = helpers.length ? withHelpers(this.bare.rig, helpers) : undefined
    this.grown = { helpers, ...(made ? { take: made.take } : {}) }
    this.model = made ? { ...this.bare, rig: made.rig } : this.bare
    if (this.selected >= this.rig.nodes.length) this.selected = -1
  }
  /** Adds an animation that bends every big joint, to see how the skin behaves. */
  async addWeightTest(): Promise<WeightTest> {
    const made = await this.withBody((body) => weightTest(this.rig, body))
    const names = new Set(this.clips.map((c) => c.name))
    let { name } = made.clip
    for (let n = 2; names.has(name); n++) name = `${made.clip.name} ${n}`
    const clip = { ...made.clip, name }
    this.switchTo([...this.clips, clip], clip.id, 'Add weight test')
    return { ...made, clip }
  }

  // ---------- props ----------

  get props(): readonly Prop[] { return this.doc.props }
  private get metre(): number { return 100 / this.model.unit }

  /** Hangs something on a bone: the built-in sword, or a model from a file. */
  async addProp(bone: number, file: { name: string; data: ArrayBuffer } | undefined, renderer: WebGLRenderer): Promise<Prop> {
    let source = BUILT_IN
    if (file) {
      const look = await loadProp(file.name, file.data, renderer)
      const clean = file.name.replace(/[/\\]/g, '_')
      source = clean
      for (let n = 2; this.propModels.has(source); n++) source = `${n}-${clean}`
      this.propModels.set(source, look)
      this.propFiles = new Map([...this.propFiles, [source, file.data]])
    }
    const wanted = file ? file.name.replace(/\.[^.]+$/, '') : 'Sword'
    let name = wanted
    for (let n = 2; this.props.some((p) => p.name === name); n++) name = `${wanted} ${n}`
    const prop: Prop = { id: newId('prop'), name, bone: this.rig.nodes[bone]!.key, source, at: [0, 0, 0], turn: [0, 0, 0], size: 1 }
    this.commit({ ...this.doc, props: [...this.props, prop] }, `Add ${name}`)
    return prop
  }
  changeProp(id: string, change: Partial<Omit<Prop, 'id' | 'source'>>): void {
    const now = this.props.find((p) => p.id === id)
    if (now) this.commit({ ...this.doc, props: this.props.map((p) => (p === now ? { ...p, ...change } : p)) }, `Change ${now.name}`)
  }
  /** Closes the fingers around what the hand holds, for the whole animation. False when it is not in a hand. */
  gripProp(id: string): boolean {
    const p = this.props.find((x) => x.id === id)
    const i = p && this.rig.byKey.get(p.bone)
    const side = (['left', 'right'] as const).find((s) => i !== undefined && this.rig.human.get(`${s}:hand`) === i)
    const pose = side && handPose(this.rig, side, HAND_SHAPES.Grip!)
    if (!pose?.size) return false
    let clip = this.clip
    for (const [k, q] of pose) clip = C.withTrack(clip, trackId(this.rig.nodes[k]!.key, 'q'), [{ f: 0, v: q.toArray(), e: 'auto' }])
    this.setClip(clip, 'Close hand')
    return true
  }
  /**
   * Leaves a prop on another bone (or takes it away) for a stretch: a sword in its scabbard until it is
   * drawn. It stays exactly where it was on the frame where it changes hands: the end of a stretch that
   * starts at 0, otherwise the start.
   */
  leaveProp(id: string, bone: number | null, [from, to]: readonly [number, number | null] = this.stretch, as?: number): boolean {
    const p = this.props.find((x) => x.id === id)
    const object = this.held.get(id)?.object
    if (!p || !object) return false
    const until = to !== null && to >= this.clip.length ? null : to
    let place: Pick<Hold, 'at' | 'turn'> = { at: p.at, turn: p.turn }
    if (bone !== null && !(as === undefined && this.rig.nodes[bone]!.key === p.bone)) {
      const { calm } = this
      this.calm = false
      try { this.pose(as ?? (from === 0 && until !== null ? until : from)) } finally { this.calm = calm }
      place = stayOn(this.rig, bone, object, this.metre)
    }
    this.setClip(C.setHold(this.clip, { prop: id, f: from, bone: bone === null ? null : this.rig.nodes[bone]!.key, ...place }, until, { bone: p.bone, at: p.at, turn: p.turn }), `Move ${p.name}`)
    this.refresh()
    return true
  }
  keepProp(id: string): void { this.setClip(C.clearHolds(this.clip, id), 'Keep prop in place') }
  private showProps(clip: Clip | undefined, f: number): void {
    for (const { prop, object } of this.held.values()) showProp(this.rig, prop, object, this.metre, clip && C.holdAt(clip, prop.id, f))
  }
  /** Props that change hands in one of these clips need keys of their own in the file. */
  private movers(clips: readonly Clip[]): Movers | undefined {
    const objects = [...this.held.values()].filter(({ prop }) => clips.some((c) => c.holds?.some((h) => h.prop === prop.id))).map((h) => h.object)
    return objects.length ? { objects, show: (clip, f) => this.showProps(clip, f) } : undefined
  }
  get propObjects(): readonly Object3D[] { return [...this.held.values()].map((h) => h.object) }
  removeProp(id: string): void { this.commit({ ...this.doc, clips: this.doc.clips.map((c) => C.clearHolds(c, id)), props: this.props.filter((p) => p.id !== id) }, 'Remove prop') }

  /** Makes the scene match the list of props. */
  private hangProps(): void {
    for (const [id, h] of this.held) {
      const p = this.props.find((x) => x.id === id)
      if (p?.bone === h.prop.bone) continue
      h.object.removeFromParent()
      this.held.delete(id)
    }
    for (const prop of this.props) {
      const now = this.held.get(prop.id)
      if (now?.prop === prop) continue
      let object = now?.object
      const look = this.propModels.get(prop.source)
      const i = this.rig.byKey.get(prop.bone)
      if (!object) {
        if (!look || i === undefined) continue
        object = new Group()
        object.add(prop.source !== BUILT_IN && seat(this.rig, i).hand ? standUp(look.clone()) : look.clone())
        object.traverse((o) => { if ((o as Mesh).isMesh) Object.assign(o, { frustumCulled: false, castShadow: true, receiveShadow: true }) })
      }
      object.name = prop.name
      placeProp(this.rig, prop, object, this.metre)
      this.held.set(prop.id, { prop, object })
    }
  }
  /** The model's own file with the helper bones added to it. */
  private withBones(file: ArrayBuffer, nodeOf: NonNullable<LoadedModel['nodeOf']>): { file: ArrayBuffer; nodeOf: NonNullable<LoadedModel['nodeOf']> } {
    const { rig } = this
    const from = this.bare.rig.nodes.length
    const own = rig.nodes.slice(from)
    if (!own.length) return { file, nodeOf }
    const made = injectBones(file, own.map((n, k) => {
      const parent = nodeOf(n.object.parent!)
      if (parent === undefined) throw new Error(`The part that ${n.label} hangs from is not in the file.`)
      return { name: n.label, parent, place: n.rest.p.toArray(), turn: n.rest.q.toArray(), size: n.rest.s.toArray(), extras: helperNotes(rig, from + k) }
    }), rig.meshes.flatMap((m) => {
      const node = nodeOf(m)
      const bones = m.skeleton.bones.flatMap((b) => { const i = rig.byObject.get(b) ?? -1; return i >= from ? [i - from] : [] })
      return node === undefined ? [] : [{ node, bones, inverses: Float32Array.from(m.skeleton.boneInverses.flatMap((x) => x.elements)) }]
    }))
    const at = new Map(own.map((n, k) => [n.object, made.first + k]))
    return { file: made.file, nodeOf: (o) => at.get(o) ?? nodeOf(o) }
  }
  /** The model's own file with the props added to it. */
  private async withProps(file: ArrayBuffer, nodeOf: NonNullable<LoadedModel['nodeOf']>): Promise<{ file: ArrayBuffer; nodes: ReadonlyMap<Object3D, number> }> {
    const nodes = new Map<Object3D, number>()
    if (!this.held.size) return { file, nodes }
    const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js')
    let out = file
    for (const { object } of this.held.values()) {
      const node = nodeOf(object.parent!)
      if (node === undefined) continue
      const part = (await new GLTFExporter().parseAsync(object.clone(), { binary: true, trs: true })) as ArrayBuffer
      const [before, mine] = [readGlb(out).json, readGlb(part).json as { scene?: number; scenes?: { nodes?: number[] }[] }]
      nodes.set(object, (before.nodes?.length ?? 0) + (mine.scenes?.[mine.scene ?? 0]?.nodes?.[0] ?? 0))
      out = attachGlb(out, part, node)
    }
    return { file: out, nodes }
  }

  // ---------- animations from other files ----------

  /** Adds the animations of other files to this character, whatever skeleton they were made for. */
  async importAnimations(files: readonly { name: string; data: ArrayBuffer }[], renderer: WebGLRenderer): Promise<Imported> {
    const failed: { file: string; why: string }[] = []
    const opened: { name: string; model: LoadedModel; rest: ReturnType<typeof findRest> }[] = []
    for (const file of files) {
      try {
        const model = await loadModel(file, renderer)
        opened.push({ name: file.name, model, rest: findRest(model.rig, model.skinInScene === true) })
      } catch (e) {
        failed.push({ file: file.name, why: e instanceof Error ? e.message : String(e) })
      }
    }
    const to = findRest(this.rig, this.model.skinInScene === true)
    // A file that starts in the middle of a move can use the resting pose of another with the same bones.
    const helpers = [...opened.filter((o) => o.rest.good).map((o) => ({ rig: o.model.rig, rest: o.rest.rest })), ...(to.good ? [{ rig: this.rig, rest: to.rest }] : [])]
    const taken = new Set(this.clips.map((c) => c.name))
    const [added, unsure]: [Clip[], string[]] = [[], []]
    for (const { name, model, rest } of opened) {
      const base = name.replace(/\.[^.]+$/, '')
      const clips = model.clips.filter((c) => c.duration > 0)
      try {
        if (!clips.length) throw new Error(files.length > 1 ? 'There is no animation in it.' : `There is no animation in "${name}".`)
        const own = rest.good ? rest.rest : helpers.map((h) => borrowRest(model.rig, h.rig, h.rest)).find((r) => r !== undefined)
        for (const c of clips) {
          const r = retarget(model.rig, c, this.rig, { fromRest: own ?? rest.rest, toRest: to.rest })
          // One take per file is usually called "Take 001", which says nothing.
          const wanted = clips.length === 1 ? base : c.name || base
          let title = wanted
          for (let n = 2; taken.has(title); n++) title = `${wanted} ${n}`
          taken.add(title)
          added.push({ ...r.clip, name: title })
        }
        if (!own) unsure.push(name)
      } catch (e) {
        failed.push({ file: name, why: e instanceof Error ? e.message : String(e) })
      }
    }
    if (added.length) this.switchTo([...this.clips, ...added], added[0]!.id, added.length === 1 ? 'Import animation' : `Import ${added.length} animations`)
    else this.emit('frame')
    return { names: added.map((c) => c.name), unsure, failed }
  }

  // ---------- files ----------

  async openModel(name: string, data: ArrayBuffer, renderer: WebGLRenderer): Promise<void> {
    this.openLoaded(await loadModel({ name, data }, renderer))
  }
  openLoaded(model: LoadedModel): void { this.useModel(model) }
  useMannequin(): void { this.useModel(mannequinModel()) }
  /** The little walker that comes with the app, with its springs set and two animations. */
  useMachine(): void {
    const model = builtInModel(MACHINE)
    this.useModel(model, machineState(model.rig))
  }
  /** The ninja that comes with the app, with her sword and a few animations to start from. */
  useNinja(renderer: WebGLRenderer): Promise<void> { return this.useExample('ninja', renderer) }
  /** The jack-o'-lantern on a spring: a game item with few keys, where springs do the rest. */
  usePumpkin(renderer: WebGLRenderer): Promise<void> { return this.useExample('pumpkin', renderer) }
  private async useExample(name: 'ninja' | 'pumpkin', renderer: WebGLRenderer): Promise<void> {
    const [data, moves] = await Promise.all(['glb', 'json'].map(async (type) => {
      const r = await fetch(`characters/${name}.${type}`)
      if (!r.ok) throw new Error(`The ${name} could not be loaded. Check the connection and try again.`)
      return r.arrayBuffer()
    })) as [ArrayBuffer, ArrayBuffer]
    await this.restore({ name: `${name[0]!.toUpperCase()}${name.slice(1)}.glb`, data }, checkState(JSON.parse(new TextDecoder().decode(moves)) as Record<string, unknown>), new Map(), renderer)
  }
  private useModel(model: LoadedModel, state?: ProjectState, files: PropFiles = new Map()): void {
    this.playing = false
    this.held.clear()
    this.swung = undefined
    this.shown = { motion: undefined, f: 0 }
    this.propFiles = files
    this.grown.take?.()
    this.grown = { helpers: NO_HELPERS }
    this.model = this.bare = model
    const clips = state?.clips ?? model.clips.filter((c) => c.duration > 0).map((c) => {
      const clip = importClip(model.rig, c)
      // An animation that swings by itself says so in a file we wrote.
      const rests = (c as { userData?: { nekoSpringsOff?: unknown } }).userData?.nekoSpringsOff
      const off = Array.isArray(rests) ? (model.springs ?? []).filter((s) => rests.some((r: { part?: unknown; kind?: unknown }) => r?.kind === s.kind && r?.part === model.rig.nodes[model.rig.byKey.get(s.node)!]!.label)).map((s) => s.id) : []
      return off.length ? { ...clip, springsOff: off } : clip
    })
    const list = clips.length ? clips : [C.emptyClip('Animation 1')]
    this.doc = {
      clips: list,
      active: state?.active ?? list[0]!.id,
      ik: new Set(state?.ik ?? model.rig.limbs.map((l) => l.id)),
      customTips: state?.customTips ?? [],
      props: state?.props.filter((p) => model.rig.byKey.has(p.bone)) ?? [],
      springs: state?.springs?.filter((s) => model.rig.byKey.has(s.node)) ?? model.springs ?? [],
      natural: state?.natural ?? true,
      joints: state?.joints ?? {},
      helpers: state?.helpers?.length ? state.helpers.filter((h) => model.rig.byKey.has(h.follows)) : NO_HELPERS,
      skin: AS_MADE,
    }
    // Weights may hang on the helper bones, so those come first.
    this.grow()
    this.doc = { ...this.doc, skin: new Map([...(state?.skin ?? [])].filter(([k, w]) => fits(model.rig.meshes[k], w))) }
    this.worn = AS_MADE
    this.view.oldWeights = false
    this.past = []
    this.future = []
    this.pending.clear()
    this.selectedKeys = new Set()
    this.selected = -1
    this.forgetStops()
    this.range = undefined
    this.frame = 0
    this.dirty = false
    this.emit('model')
  }
  snapshot(): ProjectState { return { clips: this.doc.clips, active: this.doc.active, ik: [...this.doc.ik], customTips: this.doc.customTips, props: this.doc.props, springs: this.doc.springs, natural: this.doc.natural, joints: this.doc.joints, ...(this.helpers.length ? { helpers: this.helpers } : {}), skin: this.doc.skin } }
  get files(): PropFiles { return this.propFiles }
  saveProject(): Uint8Array { return packProject(this.snapshot(), this.model.file, this.propFiles) }
  markSaved(): void { this.dirty = false; this.emit('saved') }
  async openProject(data: Uint8Array, renderer: WebGLRenderer): Promise<void> {
    const { state, model, files } = unpackProject(data)
    await this.restore(model, state, files, renderer)
  }

  async restore(file: ModelFile, state: ProjectState, files: PropFiles, renderer: WebGLRenderer): Promise<void> {
    const model = await loadModel(file, renderer)
    const looks = await Promise.all([...files].filter(([name]) => !name.startsWith(PICTURE)).map(async ([name, bytes]) => [name, await loadProp(name, bytes, renderer)] as const))
    this.propModels = new Map([[BUILT_IN, this.propModels.get(BUILT_IN)!], ...looks])
    this.useModel(model, state, files)
  }

  /** The model with its animations, ready for a game engine or another program. */
  async exportModel(all: boolean, format: ExportFormat = 'glb', springsLive = false): Promise<{ data: ArrayBuffer; ext: string; lossless: boolean; skippedPictures: number }> {
    const clips = all ? this.clips : [this.clip]
    const { rig, model, limbs } = this
    const movers = this.movers(clips)
    const live = springsLive && format === 'glb' && this.springs.length > 0
    const extra = live ? {} : { springs: this.springs, clamp: this.clamp }
    // A game that swings them itself needs to know how, and in which animations not to.
    const notes = live ? springNotes(rig, this.springs, bodiesOf(rig)) : new Map<number, object[]>()
    const rests = clips.map((c) => (live ? this.springs.filter((s) => c.springsOff?.includes(s.id)).map((s) => ({ part: rig.nodes[rig.byKey.get(s.node)!]!.label, kind: s.kind })) : []))
    this.showProps(undefined, 0)
    // Whatever is being compared on the screen, the file gets the real ones.
    this.dress(this.doc.skin)
    try {
      if (format !== 'glb') {
        let skippedPictures = 0
        const image = async (t: Texture): Promise<FbxImage | undefined> => {
          const found = (await model.storedImage?.(t)) ?? (await pictureOf(t))
          if (!found) skippedPictures++
          return found
        }
        const { exportFbx } = await import('../core/fbx')
        const data = await exportFbx(rig, clips, { ...extra, limbs, unit: model.unit, ...(movers ? { movers } : {}), ...(format === 'fbx' ? { mesh: { image } } : {}) })
        return { data, ext: 'fbx', lossless: false, skippedPictures }
      }
      if (model.nodeOf && model.file.data) {
        const weights = [...this.doc.skin].flatMap(([k, w]) => { const at = model.partOf?.(rig.meshes[k]!); return at ? [{ ...at, ...w }] : [] })
        const bones = this.withBones(model.file.data, model.nodeOf)
        const { file, nodes } = await this.withProps(injectWeights(bones.file, weights), bones.nodeOf)
        const data = injectAnimations(file, clips.map((c, k) => ({ ...bakeForFile(rig, c, limbs, (o) => nodes.get(o) ?? bones.nodeOf(o), movers, extra), ...(rests[k]!.length ? { extras: { nekoSpringsOff: rests[k] } } : {}) })), new Map([...notes].flatMap(([i, x]) => { const node = model.nodeOf!(rig.nodes[i]!.object); return node === undefined ? [] : [[node, x] as const] })))
        return { data, ext: model.file.name.toLowerCase().endsWith('.vrm') ? 'vrm' : 'glb', lossless: true, skippedPictures: 0 }
      }
      const animations = clips.map((c) => bakeForThree(rig, c, limbs, movers, extra)).filter((c) => c.tracks.length)
      const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js')
      const parent = rig.root.parent
      parent?.remove(rig.root)
      // GLB is always in metres; an FBX model usually is not.
      const scale = rig.root.scale.clone()
      rig.root.scale.multiplyScalar(model.unit / 100)
      for (const [i, x] of notes) rig.nodes[i]!.object.userData.nekoSprings = x
      try {
        const made = (await new GLTFExporter().parseAsync(rig.root, { binary: true, trs: true, animations, onlyVisible: false })) as ArrayBuffer
        return { data: rests.some((x) => x.length) ? noteAnimations(made, new Map(clips.flatMap((c, k) => (rests[k]!.length ? [[c.name, { nekoSpringsOff: rests[k]! }] as const] : [])))) : made, ext: 'glb', lossless: false, skippedPictures: 0 }
      } finally {
        for (const i of notes.keys()) delete rig.nodes[i]!.object.userData.nekoSprings
        rig.root.scale.copy(scale)
        parent?.add(rig.root)
      }
    } finally {
      this.dress()
      // Baking poses the model many times, and the screen may have been drawn in between.
      this.emit('frame')
    }
  }
}

/** Weights from a project only go on a mesh they were made for. */
function fits(mesh: LoadedModel['rig']['meshes'][number] | undefined, w: MeshWeights): boolean {
  return mesh !== undefined && mesh.geometry.getAttribute('position').count * 4 === w.joints.length && w.joints.every((j) => j < mesh.skeleton.bones.length)
}

/** The end of a prop that is furthest from where it is held, like the point of a sword. */
function farEnd(object: Object3D): Vector3 {
  object.updateMatrixWorld(true)
  const toLocal = object.matrixWorld.clone().invert()
  const [far, v] = [new Vector3(), new Vector3()]
  object.traverse((o) => {
    const at = (o as Mesh).isMesh ? (o as Mesh).geometry.getAttribute('position') : undefined
    for (let k = 0; at && k < at.count; k++) if (v.fromBufferAttribute(at, k).applyMatrix4(o.matrixWorld).applyMatrix4(toLocal).lengthSq() > far.lengthSq()) far.copy(v)
  })
  return far
}

/** A short squat and wave with both feet pinned, so the timeline and pins make sense at first sight. */
export function demoClip(model: LoadedModel): Clip {
  const { rig } = model
  let clip = C.emptyClip('Squat and wave', 30, 90)
  const hips = rig.human.get('center:hips')
  const limb = (id: string): Limb | undefined => rig.limbs.find((l) => l.id === id)
  const [left, right, lh, rh] = ['left-foot', 'right-foot', 'left-hand', 'right-hand'].map(limb)
  if (hips === undefined || !left || !right || !lh || !rh) return clip
  const h = rig.nodes[hips]!
  const turn = (name: string, f: number, x: number, y: number, z: number): void => {
    const i = rig.byKey.get(name)
    if (i === undefined) return
    const n = rig.nodes[i]!
    const q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), x).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), y)).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), z))
    clip = C.writeKey(clip, trackId(n.key, 'q'), f, n.rest.q.clone().multiply(q).toArray(), n.rest.q.toArray())
  }
  const body = (f: number, x: number, y: number, z: number): void => {
    clip = C.writeKey(clip, trackId(h.key, 'p'), f, [h.rest.p.x + x, h.rest.p.y + y, h.rest.p.z + z])
  }
  const hand = (l: Limb, f: number, x: number, y: number, z: number, angle: Quaternion): void => {
    applyPose(rig, clip, f)
    reach(rig, l, new Vector3(x, y, z), angle)
    clip = keyLimb(rig, clip, l, f)
  }
  // Feet a little apart, then pinned for the whole clip.
  applyPose(rig, clip, 0)
  for (const [l, s] of [[left, 1], [right, -1]] as const) {
    const o = rig.nodes[l.end]!.object
    reach(rig, l, worldPos(o).add(new Vector3(0.07 * s, 0, 0.02)), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.25 * s))
    clip = keyLimb(rig, clip, l, 0)
    clip = C.addPin(clip, { limb: l.id, start: 0, end: null, lockRot: true, ease: 0, pos: worldPos(o).toArray(), rot: worldRot(o).toArray() as unknown as Pin['rot'] })
  }
  body(0, 0, -0.03, 0); body(28, 0, -0.33, -0.1); body(52, 0.03, -0.02, 0); body(90, 0, -0.03, 0)
  turn('Spine', 0, 0.02, 0, 0); turn('Spine', 28, 0.3, 0, 0); turn('Spine', 52, -0.03, 0, -0.05); turn('Spine', 90, 0.02, 0, 0)
  turn('Head', 0, 0, 0, 0); turn('Head', 28, -0.22, 0, 0); turn('Head', 52, 0, 0.12, 0.12); turn('Head', 74, 0, 0.12, 0.1); turn('Head', 90, 0, 0, 0)
  for (let k = 1; k <= 5; k++) for (const [f, a] of [[0, -0.18], [22, 0.18], [45, -0.18], [68, 0.18], [90, -0.18]] as const) turn(`Tail${k}`, Math.min(90, f), 0, a, 0)
  const down = (s: number): Quaternion => new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -1.35 * s)
  const front = (s: number): Quaternion => new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -1.35 * s)
  for (const [l, s] of [[lh, 1], [rh, -1]] as const) {
    hand(l, 0, 0.27 * s, 0.93, 0.05, down(s))
    hand(l, 28, 0.17 * s, 1.0, 0.33, front(s))
    hand(l, 90, 0.27 * s, 0.93, 0.05, down(s))
  }
  hand(lh, 52, 0.27, 0.93, 0.04, down(1))
  // Hand up, palm forward, swinging from side to side.
  const wave = (a: number): Quaternion => new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -Math.PI / 2 + a).multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2))
  for (const [f, x, a] of [[48, -0.43, 0], [54, -0.5, 0.35], [60, -0.38, -0.3], [66, -0.5, 0.35], [72, -0.38, -0.3]] as const) hand(rh, f, x, 1.66, 0.12, wave(a))
  for (const side of ['left', 'right'] as const) {
    for (const [i, q] of handPose(rig, side, HAND_SHAPES.Relaxed!)) clip = C.writeKey(clip, trackId(rig.nodes[i]!.key, 'q'), 0, q.toArray())
  }
  applyPose(rig, clip, 0)
  return clip
}


