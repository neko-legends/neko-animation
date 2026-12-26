import { Quaternion, Vector3, type Texture, type WebGLRenderer } from 'three'
import { bakeForFile, bakeForThree, importClip } from '../core/bake'
import * as C from '../core/clip'
import { reduceTrack } from '../core/curve'
import type { FbxImage } from '../core/fbx'
import { injectAnimations } from '../core/glb'
import { HAND_SHAPES, handPose, type HandShape } from '../core/hands'
import { worldPos, worldRot } from '../core/ik'
import { mirrorPose } from '../core/mirror'
import { anchorPin, applyPose, keyLimb, reach, readChannel, restValue, swivel } from '../core/pose'
import { packProject, unpackProject, type ModelFile, type ProjectState } from '../core/project'
import { customLimb, type Limb } from '../core/rig'
import { newId, trackId, type Channel, type Clip, type Ease, type Pin } from '../core/types'
import { loadModel, mannequinModel, type LoadedModel } from './load'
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
}
interface Step { readonly doc: Doc; readonly label: string }

const HISTORY = 200

/** Everything the app knows and every change it can make. The panels only call into this. */
export class Editor {
  model: LoadedModel = mannequinModel()
  frame = 0
  playing = false
  selected = -1
  tool: Tool = 'rotate'
  autoKey = true
  keepAngle = true
  selectedKeys: ReadonlySet<string> = new Set()
  view = { bones: true, trail: false, ghosts: false, mesh: true }
  /** Limbs whose pin is out of reach right now. */
  missed: string[] = []
  dirty = false

  private doc: Doc
  private past: Step[] = []
  private future: Step[] = []
  private drag: { doc: Doc; label: string } | undefined
  private pending = new Map<string, readonly number[]>()
  private limbCache: { tips: readonly string[]; model: LoadedModel; limbs: readonly Limb[] } | undefined
  private copiedKeys: C.CopiedKeys | undefined
  private copiedPose: Map<string, readonly number[]> | undefined
  private listeners = new Set<(e: EditorEvent) => void>()

  constructor() {
    const clip = demoClip(this.model)
    this.doc = { clips: [clip], active: clip.id, ik: new Set(this.model.rig.limbs.map((l) => l.id)), customTips: [] }
  }

  on(fn: (e: EditorEvent) => void): void { this.listeners.add(fn) }
  emit(e: EditorEvent): void { for (const fn of this.listeners) fn(e) }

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

  /** Puts the model in the pose of the current frame. */
  refresh(): void {
    this.missed = applyPose(this.rig, this.clip, this.frame, { pending: this.pending, limbs: this.limbs })
  }
  setFrame(f: number, keepPlaying = false): void {
    const next = Math.max(0, Math.min(this.clip.length, keepPlaying ? f : Math.round(f)))
    if (!keepPlaying && this.playing) this.setPlaying(false)
    if (next === this.frame) return
    this.frame = next
    this.pending.clear()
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
    this.selected = i
    if (i >= 0) this.tool = this.movable(i) ? 'move' : 'rotate'
    this.emit('select')
  }
  limbOf(i: number): Limb | undefined { return this.limbs.find((l) => l.end === i || l.middle === i || l.upper === i) }
  tipLimb(i: number): Limb | undefined { return this.limbs.find((l) => l.end === i) }
  /** Can this bone be dragged to a new place (body, or a hand or foot with IK)? */
  movable(i: number): boolean {
    if (i < 0) return false
    const limb = this.tipLimb(i)
    if (limb) return this.ikOn(limb.id) || this.pinOf(limb.id) !== undefined
    return this.rig.nodes[i]!.parent < 0 || this.rig.human.get('center:hips') === i || !(this.rig.nodes[i]!.object as { isBone?: boolean }).isBone
  }
  setTool(t: Tool): void { this.tool = t; this.emit('select') }
  setView(change: Partial<Editor['view']>): void { Object.assign(this.view, change); this.emit('view') }

  // ---------- posing ----------

  private write(changes: readonly [number, Channel][], label: string): void {
    const f = this.wholeFrame
    if (this.playing) this.setPlaying(false)
    if (!this.autoKey) {
      for (const [i, c] of changes) this.pending.set(trackId(this.rig.nodes[i]!.key, c), readChannel(this.rig, i, c))
      this.dirty = true
      this.emit('doc')
      return
    }
    let clip = this.clip
    for (const [i, c] of changes) clip = C.writeKey(clip, trackId(this.rig.nodes[i]!.key, c), f, readChannel(this.rig, i, c), restValue(this.rig, i, c))
    this.setClip(clip, label)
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
    this.write([[i, 'q']], 'Rotate')
  }
  commitMove(i: number): void { this.write([[i, 'p']], 'Move') }

  /** Drags a hand or foot. While pinned, this moves the pin itself. */
  moveTip(limb: Limb, at: Vector3, angle?: Quaternion): void {
    const pin = this.pinOf(limb.id)
    if (pin) {
      this.setClip(C.updatePin(this.clip, pin.id, { pos: at.toArray() }), 'Move pin')
      return
    }
    const keep = this.keepAngle ? angle : undefined
    reach(this.rig, limb, at, keep)
    this.write(this.limbBones(limb), `Move ${limb.label.toLowerCase()}`)
  }
  swivelLimb(limb: Limb, angle: number): void {
    swivel(this.rig, limb, angle)
    this.write(this.limbBones(limb), 'Swing joint')
  }
  setLocal(i: number, channel: Channel, value: readonly number[]): void {
    const o = this.rig.nodes[i]!.object
    if (channel === 'q') o.quaternion.fromArray(value as number[])
    else (channel === 'p' ? o.position : o.scale).fromArray(value as number[])
    this.rig.root.updateMatrixWorld(true)
    if (channel === 'q') this.commitRotation(i)
    else this.write([[i, channel]], 'Edit value')
  }
  resetBone(i: number): void {
    const n = this.rig.nodes[i]!
    n.object.quaternion.copy(n.rest.q)
    n.object.position.copy(n.rest.p)
    const moved = this.clip.tracks[trackId(n.key, 'p')] !== undefined || this.pending.has(trackId(n.key, 'p'))
    this.write(moved ? [[i, 'q'], [i, 'p']] : [[i, 'q']], 'Reset bone')
  }
  setMorph(name: string, value: number): void {
    const id = trackId(name, 'w')
    if (!this.autoKey) {
      this.pending.set(id, [value])
      this.emit('doc')
      return
    }
    const rest = this.rig.morphs.find((m) => m.name === name)?.rest ?? 0
    this.setClip(C.writeKey(this.clip, id, this.wholeFrame, [value], [rest]), 'Change face')
  }
  morphValue(name: string): number {
    const m = this.rig.morphs.find((x) => x.name === name)
    return m ? (m.places[0]!.mesh.morphTargetInfluences![m.places[0]!.index] ?? 0) : 0
  }

  /** Bones that make up the pose: the whole body, or every bone on other rigs. */
  private bodyBones(): number[] {
    const human = [...new Set(this.rig.human.values())]
    const base = human.length >= 10 ? human : this.rig.nodes.map((_, i) => i)
    const used = this.rig.nodes.flatMap((n, i) => (this.clip.tracks[trackId(n.key, 'q')] || this.clip.tracks[trackId(n.key, 'p')] ? [i] : []))
    return [...new Set([...base, ...used])]
  }
  private withMoves = (bones: readonly number[]): [number, Channel][] =>
    bones.flatMap((i): [number, Channel][] => {
      const n = this.rig.nodes[i]!
      const moves = this.rig.human.get('center:hips') === i || n.parent < 0 || this.clip.tracks[trackId(n.key, 'p')]
      return moves ? [[i, 'q'], [i, 'p']] : [[i, 'q']]
    })

  /** Keys the pose you see, for the whole body or only the selected bone. */
  keyPose(onlySelected = false): void {
    if (onlySelected && this.selected < 0) return
    this.refresh()
    const f = this.wholeFrame
    let clip = this.clip
    for (const [i, c] of this.withMoves(onlySelected ? [this.selected] : this.bodyBones())) clip = C.writeKey(clip, trackId(this.rig.nodes[i]!.key, c), f, readChannel(this.rig, i, c), restValue(this.rig, i, c))
    for (const [id, v] of this.pending) if (id.endsWith('|w')) clip = C.writeKey(clip, id, f, v)
    this.pending.clear()
    this.setClip(clip, onlySelected ? 'Key bone' : 'Key pose')
  }
  copyPose(): void {
    this.refresh()
    this.copiedPose = new Map(this.withMoves(this.bodyBones()).map(([i, c]) => [trackId(this.rig.nodes[i]!.key, c), readChannel(this.rig, i, c)]))
  }
  get hasPose(): boolean { return this.copiedPose !== undefined }
  pastePose(): void {
    if (!this.copiedPose) return
    const changes: [number, Channel][] = []
    for (const [id, v] of this.copiedPose) {
      const channel = id.slice(-1) as Channel
      const i = this.rig.byKey.get(id.slice(0, -2))
      if (i === undefined) continue
      const o = this.rig.nodes[i]!.object
      if (channel === 'q') o.quaternion.fromArray(v as number[])
      else o.position.fromArray(v as number[])
      changes.push([i, channel])
    }
    this.write(changes, 'Paste pose')
  }
  mirror(mode: 'swap' | 'toRight' | 'toLeft'): void {
    this.refresh()
    const changed = mirrorPose(this.rig, mode)
    const body = new Set(this.bodyBones())
    this.write(this.withMoves(changed.filter((i) => body.has(i) || this.rig.mirror[i] !== i)), 'Mirror pose')
  }
  restPose(): void {
    const bones = this.bodyBones()
    for (const i of bones) {
      const n = this.rig.nodes[i]!
      n.object.quaternion.copy(n.rest.q)
      n.object.position.copy(n.rest.p)
    }
    this.write(this.withMoves(bones), 'Reset pose')
  }
  hand(side: 'left' | 'right', shape: HandShape): void {
    const pose = handPose(this.rig, side, shape)
    if (!pose.size) return
    for (const [i, q] of pose) this.rig.nodes[i]!.object.quaternion.copy(q)
    this.write([...pose.keys()].map((i) => [i, 'q']), 'Hand shape')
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
      const clip = C.addPin(this.clip, {
        limb: limb.id, start: f, end: null, lockRot: true, ease: 0,
        pos: worldPos(o).toArray(), rot: worldRot(o).toArray() as unknown as Pin['rot'],
      })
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
      const limb = customLimb(this.rig, i)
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
  /** Fewer keys, same motion: within about half a degree and a few millimetres. */
  simplify(): { before: number; after: number } {
    const count = (c: Clip): number => Object.values(c.tracks).reduce((n, t) => n + t.length, 0)
    const before = count(this.clip)
    const tracks = Object.fromEntries(
      Object.entries(this.clip.tracks).map(([id, t]) => {
        const node = this.rig.byKey.get(id.slice(0, -2))
        const scale = node === undefined ? 1 : worldScale(this.rig.nodes[node]!.object.parent)
        return [id, reduceTrack(t, id.endsWith('|q'), id.endsWith('|q') ? 0.009 : id.endsWith('|p') ? (this.rig.height * 0.0015) / scale : 0.01)]
      }),
    )
    this.setClip({ ...this.clip, tracks }, 'Simplify keys')
    this.selectedKeys = new Set()
    return { before, after: count(this.clip) }
  }

  // ---------- files ----------

  async openModel(name: string, data: ArrayBuffer, renderer: WebGLRenderer): Promise<void> {
    this.useModel(await loadModel({ name, data }, renderer))
  }
  useMannequin(): void { this.useModel(mannequinModel()) }
  private useModel(model: LoadedModel, state?: ProjectState): void {
    this.playing = false
    this.model = model
    const clips = state?.clips ?? model.clips.filter((c) => c.duration > 0).map((c) => importClip(model.rig, c))
    const list = clips.length ? clips : [C.emptyClip('Animation 1')]
    this.doc = {
      clips: list,
      active: state?.active ?? list[0]!.id,
      ik: new Set(state?.ik ?? model.rig.limbs.map((l) => l.id)),
      customTips: state?.customTips ?? [],
    }
    this.past = []
    this.future = []
    this.pending.clear()
    this.selectedKeys = new Set()
    this.selected = -1
    this.frame = 0
    this.dirty = false
    this.emit('model')
  }
  snapshot(): ProjectState { return { clips: this.doc.clips, active: this.doc.active, ik: [...this.doc.ik], customTips: this.doc.customTips } }
  saveProject(): Uint8Array { return packProject(this.snapshot(), this.model.file) }
  markSaved(): void { this.dirty = false; this.emit('saved') }
  async openProject(data: Uint8Array, renderer: WebGLRenderer): Promise<void> {
    const { state, model } = unpackProject(data)
    this.useModel(await loadModel(model, renderer), state)
  }

  async restore(file: ModelFile, state: ProjectState, renderer: WebGLRenderer): Promise<void> {
    this.useModel(await loadModel(file, renderer), state)
  }

  /** The model with its animations, ready for a game engine or another program. */
  async exportModel(all: boolean, format: ExportFormat = 'glb'): Promise<{ data: ArrayBuffer; ext: string; lossless: boolean; skippedPictures: number }> {
    const clips = all ? this.clips : [this.clip]
    const { rig, model, limbs } = this
    try {
      if (format !== 'glb') {
        let skippedPictures = 0
        const image = async (t: Texture): Promise<FbxImage | undefined> => {
          const found = (await model.storedImage?.(t)) ?? (await pictureOf(t))
          if (!found) skippedPictures++
          return found
        }
        const { exportFbx } = await import('../core/fbx')
        const data = await exportFbx(rig, clips, { limbs, unit: model.unit, ...(format === 'fbx' ? { mesh: { image } } : {}) })
        return { data, ext: 'fbx', lossless: false, skippedPictures }
      }
      if (model.nodeOf && model.file.data) {
        const data = injectAnimations(model.file.data, clips.map((c) => bakeForFile(rig, c, limbs, model.nodeOf!)))
        return { data, ext: model.file.name.toLowerCase().endsWith('.vrm') ? 'vrm' : 'glb', lossless: true, skippedPictures: 0 }
      }
      const animations = clips.map((c) => bakeForThree(rig, c, limbs)).filter((c) => c.tracks.length)
      const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js')
      const parent = rig.root.parent
      parent?.remove(rig.root)
      // GLB is always in metres; an FBX model usually is not.
      const scale = rig.root.scale.clone()
      rig.root.scale.multiplyScalar(model.unit / 100)
      try {
        return { data: (await new GLTFExporter().parseAsync(rig.root, { binary: true, trs: true, animations, onlyVisible: false })) as ArrayBuffer, ext: 'glb', lossless: false, skippedPictures: 0 }
      } finally {
        rig.root.scale.copy(scale)
        parent?.add(rig.root)
      }
    } finally {
      // Baking poses the model many times, and the screen may have been drawn in between.
      this.emit('frame')
    }
  }
}

function worldScale(o: { getWorldScale(v: Vector3): Vector3 } | null): number {
  return o ? Math.max(1e-9, o.getWorldScale(new Vector3()).x) : 1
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


