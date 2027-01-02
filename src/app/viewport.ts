import {
  AmbientLight, Box3, Color, DirectionalLight, GridHelper, HemisphereLight, Mesh, MeshBasicMaterial, Object3D, OrthographicCamera, PCFShadowMap, PerspectiveCamera, Plane,
  PlaneGeometry, Quaternion, Raycaster, Scene, ShadowMaterial, SkinnedMesh, Vector2, Vector3, WebGLRenderer, type Bone, type Material,
} from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { clone as cloneRig } from 'three/examples/jsm/utils/SkeletonUtils.js'
import { keyFrames } from '../core/clip'
import { helperSpot } from '../core/helpers'
import { setWorldRot, worldPos, worldRot } from '../core/ik'
import { bodyMarks, POINTS, skeletonOf, viewAxes, type Fit, type PointName, type Size, type Skeleton } from '../core/openpose'
import type { Limb, Rig } from '../core/rig'
import { colorOf, drawSkeleton, newCanvas } from './bones'
import { css, fitCanvas, h } from './dom'
import type { Editor } from './editor'
import { Paint, RAMP } from './paint'

export type Look = 'front' | 'back' | 'left' | 'right' | 'top' | 'three-quarter' | 'keep'

const HANDLE = 13
const JOINT = 9

type Grab =
  | { kind: 'tip'; limb: Limb; plane: Plane; offset: Vector3; angle: Quaternion }
  | { kind: 'swivel'; limb: Limb }
  /** A coloured dot that is not a hand, foot, knee or elbow. */
  | { kind: 'point'; name: PointName; plane: Plane; offset: Vector3 }

/** A joint on the screen. `helps` is where the joint is that a helper bone belongs to. */
interface Joint { readonly i: number; readonly x: number; readonly y: number; readonly small: boolean; readonly tip?: Limb; readonly helps?: { readonly x: number; readonly y: number } }

export class Viewport {
  readonly renderer: WebGLRenderer
  private readonly scene = new Scene()
  private readonly camera = new PerspectiveCamera(35, 1, 0.01, 100)
  private readonly orbit: OrbitControls
  private readonly gizmo: TransformControls
  private readonly proxy = new Object3D()
  /** The skin in the colours of its weights. */
  private readonly paint = new Paint()
  private readonly sun = new DirectionalLight(0xffffff, 2.2)
  private readonly floor = new Mesh(new PlaneGeometry(1, 1), new ShadowMaterial({ opacity: 0.28 }))
  private grid = new GridHelper(1, 1)
  private readonly overlay = h('canvas', { class: 'overlay' })
  private readonly canvas = h('canvas', { class: 'view3d' })
  private readonly ray = new Raycaster()
  private shown: Object3D | undefined
  private ghosts: { root: Object3D; nodes: Object3D[]; frame: number }[] = []
  private trail: Vector3[] = []
  private hover = -1
  private hoverPoint: PointName | undefined
  private press: { x: number; y: number; grab?: Grab; moved: boolean } | undefined
  private stale = true
  /** Where the character stood when the camera last looked. */
  private stood = new Vector3()
  private stoodWhen = ''
  private ghostProps: Editor['props'] | undefined
  private ghostRig: Editor['rig'] | undefined
  private gizmoBusy = false
  private bodyOf: Rig | undefined
  private leadOf: Rig | undefined
  private lead = 0
  private body = new Set<number>()

  constructor(private readonly box: HTMLElement, private readonly ed: Editor) {
    this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, preserveDrawingBuffer: true })
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = PCFShadowMap
    this.canvas.addEventListener('webglcontextrestored', () => this.redraw())
    box.append(this.canvas, this.overlay)
    this.scene.add(new HemisphereLight(0xffffff, 0x8f88a8, 1.5), new AmbientLight(0xffffff, 0.35), this.sun, this.sun.target, this.floor, this.proxy, this.paint.root)
    this.sun.castShadow = true
    this.sun.shadow.mapSize.set(2048, 2048)
    this.sun.shadow.radius = 4
    this.floor.rotation.x = -Math.PI / 2
    this.floor.receiveShadow = true
    this.orbit = new OrbitControls(this.camera, this.canvas)
    this.orbit.addEventListener('change', () => { this.stale = true })
    this.gizmo = new TransformControls(this.camera, this.canvas)
    this.gizmo.size = 0.75
    this.scene.add(this.gizmo.getHelper())
    this.gizmo.addEventListener('change', () => { this.stale = true })
    this.gizmo.addEventListener('dragging-changed', (e) => {
      this.gizmoBusy = e.value === true
      this.orbit.enabled = !this.gizmoBusy
      if (this.gizmoBusy) {
        ed.setPlaying(false)
        ed.beginDrag(ed.tool === 'move' ? 'Move' : 'Rotate')
      } else {
        ed.endDrag()
        this.syncGizmo()
      }
    })
    this.gizmo.addEventListener('objectChange', () => this.fromGizmo())
    this.canvas.addEventListener('pointerdown', (e) => this.down(e), { capture: true })
    this.canvas.addEventListener('pointermove', (e) => this.move(e))
    this.canvas.addEventListener('pointerup', (e) => this.up(e))
    this.canvas.addEventListener('pointercancel', (e) => this.up(e))
    this.canvas.addEventListener('pointerleave', () => { this.hover = -1; this.stale = true })
    new ResizeObserver(() => this.resize()).observe(box)
    ed.on((e) => {
      if (e === 'model') this.showModel()
      if (e === 'model' || e === 'doc' || e === 'frame') ed.refresh()
      if (e === 'model' || e === 'doc' || e === 'view' || e === 'select') { this.updateTrail(); if (ed.view.weights) this.paint.show(ed.rig, ed.selected) }
      if (!ed.playing || e === 'view') this.updateGhosts()
      this.syncGizmo()
      this.stale = true
    })
    this.applyTheme()
    this.showModel()
    ed.refresh()
    this.resize()
  }

  applyTheme(): void {
    this.scene.background = new Color(css('--view') || '#1b1824')
    this.makeGrid()
    this.stale = true
  }
  private makeGrid(): void {
    this.scene.remove(this.grid)
    this.grid.geometry.dispose()
    ;(this.grid.material as Material).dispose()
    // Squares of 10 cm, 1 m, 10 m… whichever suits the model's own units.
    const unit = 10 ** Math.round(Math.log10(this.ed.rig.height / 6))
    this.grid = new GridHelper(unit * 40, 40, new Color(css('--grid-strong') || '#4a4460'), new Color(css('--grid') || '#2c2838'))
    this.scene.add(this.grid)
  }

  private showModel(): void {
    const { rig } = this.ed
    if (this.shown) this.scene.remove(this.shown)
    this.shown = rig.root
    this.scene.add(rig.root)
    rig.root.traverse((o) => {
      const m = o as Mesh
      if (!m.isMesh) return
      m.frustumCulled = false
      m.castShadow = true
      m.receiveShadow = true
    })
    this.clearGhosts()
    const s = rig.height
    this.floor.scale.setScalar(s * 12)
    this.sun.position.set(s * 0.9, s * 1.9, s * 1.3)
    this.sun.target.position.set(0, s * 0.4, 0)
    const c = this.sun.shadow.camera
    Object.assign(c, { left: -s * 1.4, right: s * 1.4, top: s * 1.4, bottom: -s * 1.4, near: s * 0.1, far: s * 6 })
    c.updateProjectionMatrix()
    this.sun.shadow.normalBias = s * 0.006
    this.makeGrid()
    this.stood.copy(this.spot())
    this.look('three-quarter')
  }

  /** The room the character takes up in this pose. A machine is more than its pivots, so its parts count too. */
  private bounds(): Box3 {
    const { rig } = this.ed
    const box = new Box3()
    for (const n of rig.nodes) box.expandByPoint(worldPos(n.object))
    if (rig.machine) for (const m of rig.solids) {
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox()
      box.union(m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld))
    }
    // The bones of a thing say little about how big it is: a lid is one bone at its hinge.
    if (this.thing) for (const m of rig.meshes) {
      m.computeBoundingBox()
      box.union(m.boundingBox!.clone().applyMatrix4(m.matrixWorld))
    }
    return box
  }
  /** Something with bones that is no body, like a box with a spring in it. */
  private get thing(): boolean { return !this.ed.rig.machine && this.ed.rig.human.size < 10 }
  /** The room a thing takes up in its whole animation, so that what pops out of it stays in view. */
  private roomFor(): Box3 {
    const { ed } = this
    const now = this.bounds()
    if (!this.thing) return now
    const all = now.clone()
    const step = Math.max(1, Math.round(ed.clip.length / 24))
    for (let f = 0; f <= ed.clip.length; f += step) { ed.pose(f); all.union(this.bounds()) }
    ed.refresh()
    // One that travels would look tiny.
    return all.getSize(new Vector3()).length() < 3 * Math.max(ed.rig.height, now.getSize(new Vector3()).length()) ? all : now
  }
  /** Shows or hides the model itself. Hard parts go to another layer, because hiding them would hide what hangs from them. */
  private showBody(on: boolean, weights = false): void {
    const { rig } = this.ed
    for (const m of rig.meshes) m.visible = on && !weights
    this.paint.root.visible = on && weights
    for (const m of rig.solids) m.layers.set(on ? 0 : 1)
  }
  look(from: Look): void {
    const { rig } = this.ed
    const box = this.roomFor()
    this.aimAt(box.getCenter(new Vector3()), Math.max(rig.height, box.getSize(new Vector3()).length() * (rig.machine ? 0.85 : this.thing ? 1 : 0.7)), from)
    // This already looks at where the character is now, so following starts from here.
    this.keepUp(false)
  }
  /** Brings the camera close to one bone, from where it already looks. */
  lookAt(bone: number): void {
    const size = this.ed.rig.height * 0.18
    const at = worldPos(this.ed.rig.nodes[bone]!.object)
    // The panel for hands covers the right of the view.
    if (this.ed.view.hands) at.addScaledVector(new Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0), size * 0.3 * this.camera.aspect)
    this.aimAt(at, size, 'keep')
    this.keepUp(false)
  }
  private aimAt(center: Vector3, size: number, from: Look): void {
    const { rig } = this.ed
    const [f, l, u] = [rig.forward, rig.leftward, new Vector3(0, 1, 0)]
    const dir =
      from === 'keep' ? this.camera.position.clone().sub(this.orbit.target)
      : from === 'front' ? f.clone() : from === 'back' ? f.clone().negate()
      : from === 'left' ? l.clone() : from === 'right' ? l.clone().negate()
      : from === 'top' ? u.clone().addScaledVector(f, 0.001)
      : f.clone().addScaledVector(l, 0.55).addScaledVector(u, 0.25)
    this.camera.near = size / 200
    this.camera.far = size * 60
    this.orbit.minDistance = size * 0.05
    this.orbit.maxDistance = size * 20
    this.orbit.target.copy(center)
    this.camera.position.copy(center).addScaledVector(dir.normalize(), size * 2.05)
    this.camera.updateProjectionMatrix()
    this.orbit.update()
    // Clicks and dots are worked out from this at once, not only after the next picture.
    this.camera.updateMatrixWorld()
    this.stale = true
  }

  /** The place on the floor under the character. */
  private spot(): Vector3 {
    const { rig } = this.ed
    const i = rig.human.get('center:hips')
    if (i !== undefined) return worldPos(rig.nodes[i]!.object).setY(0)
    if (!rig.machine) return new Vector3()
    // A machine is where its feet are: its body may rock or kick back without going anywhere.
    const feet = this.ed.limbs.map((l) => rig.nodes[l.end]!)
    if (feet.length) return feet.reduce((sum, n) => sum.add(worldPos(n.object)).sub(n.restWorldP), new Vector3()).divideScalar(feet.length).setY(0)
    // Without feet it goes where the part goes that carries the most others.
    if (this.leadOf !== rig) {
      this.leadOf = rig
      const carried = rig.nodes.map(() => 0)
      rig.nodes.forEach((n) => { for (let p = n.parent; p >= 0; p = rig.nodes[p]!.parent) carried[p]!++ })
      const top = rig.nodes.flatMap((n, k) => (n.parent < 0 ? [k] : []))
      this.lead = top.reduce((a, b) => (carried[b]! > carried[a]! ? b : a))
    }
    const n = rig.nodes[this.lead]!
    return worldPos(n.object).sub(n.restWorldP).setY(0)
  }
  /** Moves the floor, the light and, when following, the camera along with a character that travels. */
  private keepUp(move: boolean): void {
    const at = this.spot()
    // Only when time moves on: while you drag the body itself, the camera has to stay put.
    const when = `${this.ed.clip.id}|${this.ed.frame}`
    if (move && when !== this.stoodWhen) {
      const step = at.clone().sub(this.stood)
      this.camera.position.add(step)
      this.orbit.target.add(step)
    }
    this.stood.copy(at)
    this.stoodWhen = when
    const { height } = this.ed.rig
    const unit = 10 ** Math.round(Math.log10(height / 6)) * 10
    // In whole squares, so the lines seem to stand still.
    this.grid.position.set(Math.round(at.x / unit) * unit, 0, Math.round(at.z / unit) * unit)
    this.floor.position.set(at.x, 0, at.z)
    this.sun.position.set(at.x + height * 0.9, height * 1.9, at.z + height * 1.3)
    this.sun.target.position.set(at.x, height * 0.4, at.z)
  }

  /** Frames side by side with one steady camera, one row for each side. The window itself does not change. */
  async sheet(frames: readonly number[], looks: readonly Look[], size: number, close?: number, weightsOf?: number): Promise<Uint8Array> {
    const out = await this.steady(() => this.drawSheet(frames, looks, size, close, weightsOf))
    const blob = await new Promise<Blob | null>((done) => out.toBlob(done, 'image/png'))
    if (!blob) throw new Error('The picture could not be made.')
    return new Uint8Array(await blob.arrayBuffer())
  }

  /** The graphics driver may drop out for a moment, often right after the start. What was drawn then is blank, so draw it again. */
  async steady<T>(draw: () => T): Promise<T> {
    const gl = this.renderer.getContext()
    for (let k = 0; k < 4; k++) {
      for (let wait = 0; gl.isContextLost() && wait < 100; wait++) await new Promise((r) => setTimeout(r, 50))
      const made = draw()
      if (!gl.isContextLost()) return made
    }
    throw new Error('The graphics driver stopped answering, so there is no picture. Try again.')
  }

  /** The middle of one part in its own space, and how much room a picture of it needs on these frames. */
  private closeUp(i: number, frames: readonly number[]): { middle: Vector3; size: number } {
    const { ed } = this
    const { rig } = ed
    const near = { middle: new Vector3(), size: rig.height * 0.2 }
    // A head or a hand is always about as big on a body. A turret or a lid can be half of the whole thing.
    if (!rig.machine && !this.thing) return near
    ed.pose(frames[0]!)
    const { object } = rig.nodes[i]!
    const own = object.matrixWorld.clone().invert()
    const box = new Box3()
    for (const m of rig.solids) {
      let o: Object3D | null = m
      while (o && !rig.byObject.has(o)) o = o.parent
      if (o !== object) continue
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox()
      box.union(m.geometry.boundingBox!.clone().applyMatrix4(own.clone().multiply(m.matrixWorld)))
    }
    const p = new Vector3()
    for (const m of rig.meshes) {
      const [index, weight, bone] = [m.geometry.getAttribute('skinIndex'), m.geometry.getAttribute('skinWeight'), m.skeleton.bones.indexOf(object as Bone)]
      if (bone < 0 || !index || !weight) continue
      for (let v = 0; v < index.count; v++) {
        let most = 0
        for (let k = 0; k < 4; k++) if (index.getComponent(v, k) === bone) most += weight.getComponent(v, k)
        if (most > 0.5) box.expandByPoint(m.getVertexPosition(v, p).applyMatrix4(m.matrixWorld).applyMatrix4(own))
      }
    }
    if (box.isEmpty()) return near
    const grown = Math.max(...frames.map((f) => { ed.pose(f); return object.matrixWorld.getMaxScaleOnAxis() }))
    return { middle: box.getCenter(new Vector3()), size: Math.max(near.size, box.getSize(p).length() * grown * 0.7) }
  }

  private drawSheet(frames: readonly number[], looks: readonly Look[], size: number, close?: number, weightsOf?: number): HTMLCanvasElement {
    const { ed } = this
    const { rig } = ed
    const pose = (f: number): void => ed.pose(f)
    const box = new Box3()
    // One steady camera, unless the character travels so far that it would look tiny.
    const spots = frames.map((f) => { pose(f); return this.spot() })
    const travels = spots.some((p) => p.distanceTo(spots[0]!) > rig.height * 0.8)
    const middle = (k: number): Vector3 => (travels ? spots[k]! : new Vector3())
    if (close === undefined) frames.forEach((f, k) => {
      pose(f)
      const one = this.bounds()
      for (const o of ed.propObjects) one.expandByObject(o)
      box.union(one.translate(middle(k).clone().negate()))
    })
    const part = close === undefined ? undefined : this.closeUp(close, frames)
    const wide = close !== undefined
    const ht = Math.round(size * (wide ? 1 : 1.25))
    const out = document.createElement('canvas')
    // One frame from several sides reads best side by side.
    const across = frames.length === 1
    out.width = size * (across ? looks.length : frames.length)
    out.height = ht * (across ? 1 : looks.length)
    const ctx = out.getContext('2d')!
    const gl = this.renderer.getContext()
    const pixels = new Uint8Array(size * ht * 4)
    const row4 = size * 4
    const saved = { at: this.camera.position.clone(), target: this.orbit.target.clone(), near: this.camera.near, far: this.camera.far, min: this.orbit.minDistance, max: this.orbit.maxDistance }
    const extras = [this.gizmo.getHelper(), ...this.ghosts.map((g) => g.root)]
    const seen = extras.map((o) => o.visible)
    try {
      for (const o of extras) o.visible = false
      if (weightsOf !== undefined) this.paint.show(rig, weightsOf)
      this.showBody(true, weightsOf !== undefined)
      this.renderer.setPixelRatio(1)
      this.renderer.setSize(size, ht, false)
      this.camera.aspect = size / ht
      looks.forEach((from, side) => frames.forEach((f, n) => {
        const [k, row] = across ? [side, 0] : [n, side]
        pose(f)
        this.keepUp(false)
        const span = box.getSize(new Vector3())
        // The view is taller than wide, so width counts for more.
        if (!part) this.aimAt(box.getCenter(new Vector3()).add(middle(n)), Math.max(span.y * 1.12, Math.hypot(span.x, span.z) * 1.15, rig.height * 0.9) * 0.86, from)
        else this.aimAt(rig.nodes[close!]!.object.localToWorld(part.middle.clone()), part.size, from)
        this.renderer.render(this.scene, this.camera)
        // Read straight from the renderer: a hidden window never shows its canvas.
        gl.readPixels(0, 0, size, ht, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
        const image = ctx.createImageData(size, ht)
        for (let y = 0; y < ht; y++) image.data.set(pixels.subarray((ht - 1 - y) * row4, (ht - y) * row4), y * row4)
        ctx.putImageData(image, k * size, row * ht)
        ctx.font = '600 13px system-ui, sans-serif'
        ctx.fillStyle = css('--text') || '#fff'
        ctx.fillText(`${f}  ${from}`, k * size + 8, row * ht + 18)
      }))
    } finally {
      extras.forEach((o, k) => { o.visible = seen[k]! })
      if (weightsOf !== undefined && ed.view.weights) this.paint.show(rig, ed.selected)
      this.camera.position.copy(saved.at)
      Object.assign(this.camera, { near: saved.near, far: saved.far })
      Object.assign(this.orbit, { minDistance: saved.min, maxDistance: saved.max })
      this.orbit.target.copy(saved.target)
      this.orbit.update()
      ed.refresh()
      this.keepUp(false)
      this.resize()
    }
    return out
  }

  /** The character through the eyes of a picture: the same side, size and place. Nothing in the window changes. */
  through(fit: Fit, { width, height }: Size, size: Size): HTMLCanvasElement {
    const { rig } = this.ed
    const { near } = viewAxes(rig, fit.view)
    const far = rig.height * 20
    const camera = new OrthographicCamera(-fit.x / fit.scale, (width - fit.x) / fit.scale, fit.y / fit.scale, (fit.y - height) / fit.scale, rig.height * 0.01, far * 2)
    camera.position.copy(near).multiplyScalar(far)
    camera.lookAt(0, 0, 0)
    const extras = [this.gizmo.getHelper(), this.grid, ...this.ghosts.map((g) => g.root)]
    const seen = extras.map((o) => o.visible)
    const [canvas, ctx] = newCanvas(size)
    const [w, ht] = [canvas.width, canvas.height]
    const gl = this.renderer.getContext()
    const pixels = new Uint8Array(w * ht * 4)
    try {
      for (const o of extras) o.visible = false
      this.showBody(true)
      this.renderer.setPixelRatio(1)
      this.renderer.setSize(w, ht, false)
      this.renderer.render(this.scene, camera)
      gl.readPixels(0, 0, w, ht, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    } finally {
      extras.forEach((o, k) => { o.visible = seen[k]! })
      this.resize()
    }
    const image = ctx.createImageData(w, ht)
    for (let y = 0; y < ht; y++) image.data.set(pixels.subarray((ht - 1 - y) * w * 4, (ht - y) * w * 4), y * w * 4)
    ctx.putImageData(image, 0, 0)
    return canvas
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: ht } = this.box
    if (!w || !ht) return
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    this.renderer.setSize(w, ht)
    this.camera.aspect = w / ht
    this.camera.updateProjectionMatrix()
    this.stale = true
    this.frame()
  }

  /** Draws only when something changed, so an idle editor does not keep the GPU busy. */
  frame(): void {
    if (!this.stale) return
    this.stale = false
    this.keepUp(this.ed.view.follow)
    this.showBody(this.ed.view.mesh, this.ed.view.weights)
    this.renderer.render(this.scene, this.camera)
    this.drawOverlay()
  }
  redraw(): void { this.stale = true }

  // ---------- gizmo ----------

  private syncGizmo(): void {
    const { ed } = this
    if (this.gizmoBusy) return
    if (ed.selected < 0 || ed.playing || !ed.view.bones || ed.byItself(ed.selected)) {
      this.gizmo.detach()
      return
    }
    const o = ed.rig.nodes[ed.selected]!.object
    const mode = ed.tool === 'move' && ed.movable(ed.selected) ? 'translate' : 'rotate'
    this.proxy.position.copy(worldPos(o))
    this.proxy.quaternion.copy(worldRot(o))
    this.proxy.updateMatrixWorld(true)
    this.gizmo.setMode(mode)
    this.gizmo.setSpace(mode === 'translate' ? 'world' : 'local')
    this.gizmo.attach(this.proxy)
  }
  private fromGizmo(): void {
    const { ed } = this
    if (!this.gizmoBusy || ed.selected < 0) return
    const o = ed.rig.nodes[ed.selected]!.object
    if (this.gizmo.mode === 'rotate') {
      setWorldRot(o, this.proxy.quaternion)
      ed.commitRotation(ed.selected)
      return
    }
    const limb = ed.tipLimb(ed.selected)
    if (limb) {
      ed.moveTip(limb, this.proxy.position.clone(), worldRot(o))
      return
    }
    o.position.copy(o.parent ? o.parent.worldToLocal(this.proxy.position.clone()) : this.proxy.position)
    o.updateMatrixWorld(true)
    ed.commitMove(ed.selected)
  }

  // ---------- pointer ----------

  private toScreen(p: Vector3): { x: number; y: number; front: boolean } {
    const q = p.clone().project(this.camera)
    return { x: ((q.x + 1) / 2) * this.box.clientWidth, y: ((1 - q.y) / 2) * this.box.clientHeight, front: q.z < 1 }
  }
  private joints(): Joint[] {
    const { ed } = this
    const at = ed.rig.nodes.map((n) => this.toScreen(worldPos(n.object)))
    return at.flatMap((p, i): Joint[] => {
      if (!p.front) return []
      if (ed.byItself(i)) {
        const { x, y } = this.toScreen(helperSpot(ed.rig, i))
        const up = at[ed.rig.nodes[i]!.parent]
        return [{ i, x, y, small: Math.hypot(x - p.x, y - p.y) < 7 && (!up || Math.hypot(x - up.x, y - up.y) < 7), helps: p }]
      }
      const tip = ed.tipLimb(i)
      const parent = at[ed.rig.nodes[i]!.parent]
      // Fingers crowd together when seen from afar; they appear as you zoom in.
      const small = !tip && parent !== undefined && Math.hypot(p.x - parent.x, p.y - parent.y) < 9
      return [{ i, x: p.x, y: p.y, small, ...(tip ? { tip } : {}) }]
    })
  }
  /** Hair, cloth and accessory bones of a character whose body bones are known. */
  private minor(i: number): boolean {
    const { rig } = this.ed
    if (this.bodyOf !== rig) {
      this.bodyOf = rig
      this.body = new Set(rig.human.values())
    }
    return this.body.size >= 10 && !this.body.has(i)
  }
  /** The coloured skeleton as it stands on the screen. */
  private skeleton(): Skeleton {
    return skeletonOf(this.ed.rig, (p) => { const q = this.toScreen(p); return q.front ? [q.x, q.y] : undefined })
  }
  /** The coloured dot under the pointer. */
  private hitPoint(x: number, y: number): PointName | undefined {
    if (!this.ed.view.skeleton) return undefined
    const { body } = this.skeleton()
    let best: PointName | undefined
    let near = HANDLE
    for (const name of POINTS) {
      const p = body[name]
      const d = p ? Math.hypot(p[0] - x, p[1] - y) : Infinity
      if (d < near) [near, best] = [d, name]
    }
    return best
  }
  private hit(x: number, y: number): number {
    if (!this.ed.view.bones || this.ed.view.skeleton) return -1
    let best = -1
    let near = Infinity
    for (const j of this.joints()) {
      if (j.small) continue
      const d = Math.hypot(j.x - x, j.y - y)
      const reachPx = j.tip ? HANDLE : JOINT
      // Hands and feet win over other joints, and body joints over hair and cloth.
      const cost = d - (j.tip ? 6 : 0) + (j.helps ? 6 : this.minor(j.i) ? 4 : 0)
      if (d <= reachPx && cost < near) {
        near = cost
        best = j.i
      }
    }
    return best
  }
  private aim(e: PointerEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect()
    const [x, y] = [e.clientX - r.left, e.clientY - r.top]
    this.ray.setFromCamera(new Vector2((x / r.width) * 2 - 1, 1 - (y / r.height) * 2), this.camera)
    return { x, y }
  }

  private down(e: PointerEvent): void {
    if (e.button !== 0) return
    const { ed } = this
    const { x, y } = this.aim(e)
    this.press = { x, y, moved: false }
    if (this.gizmo.dragging || this.gizmo.axis) {
      delete this.press
      return
    }
    const point = this.hitPoint(x, y)
    const [side, joint] = point?.split('_') ?? []
    const joined = point && ed.rig.limbs.find((l) => l.side === side && (joint === 'wrist' || joint === 'elbow' ? l.kind === 'arm' : (joint === 'ankle' || joint === 'knee') && l.kind === 'leg'))
    const i = joined ? (joint === 'wrist' || joint === 'ankle' ? joined.end : joined.middle) : point ? -1 : this.hit(x, y)
    if (point && !joined) {
      const at = bodyMarks(ed.rig)[point]!
      const plane = new Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new Vector3()), at)
      this.press.grab = { kind: 'point', name: point, plane, offset: at.clone().sub(this.ray.ray.intersectPlane(plane, new Vector3()) ?? at) }
    }
    if (i < 0 && !this.press.grab) return
    const limb = joint === 'elbow' || joint === 'knee' ? undefined : ed.tipLimb(i)
    if (this.press.grab) { /* a dot of the trunk or head */ } else if (limb && (joined || ed.movable(i))) {
      const at = worldPos(ed.rig.nodes[i]!.object)
      const plane = new Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new Vector3()), at)
      const hit = this.ray.ray.intersectPlane(plane, new Vector3()) ?? at
      this.press.grab = { kind: 'tip', limb, plane, offset: at.sub(hit), angle: worldRot(ed.rig.nodes[i]!.object) }
    } else {
      const bent = ed.limbs.find((l) => l.middle === i && (joined || ed.ikOn(l.id) || ed.pinOf(l.id)))
      if (bent) this.press.grab = { kind: 'swivel', limb: bent }
    }
    if (this.press.grab) {
      // Taken by the handle: neither the camera nor the gizmo should also react.
      this.orbit.enabled = false
      this.canvas.setPointerCapture(e.pointerId)
      e.stopImmediatePropagation()
    }
  }
  private move(e: PointerEvent): void {
    const { x, y } = this.aim(e)
    const p = this.press
    if (!p) {
      const point = this.gizmo.axis ? undefined : this.hitPoint(x, y)
      const i = this.gizmo.axis || point || e.buttons ? -1 : this.ed.rig.machine ? this.under(x, y) : this.hit(x, y)
      if (i !== this.hover || point !== this.hoverPoint) {
        this.hover = i
        this.hoverPoint = point
        this.canvas.style.cursor = i >= 0 || point ? 'pointer' : ''
        this.stale = true
      }
      return
    }
    if (!p.moved && Math.hypot(x - p.x, y - p.y) < 4) return
    const { ed } = this
    if (!p.moved) {
      p.moved = true
      if (p.grab) {
        ed.select(p.grab.kind === 'point' ? -1 : p.grab.kind === 'tip' ? p.grab.limb.end : p.grab.limb.middle)
        ed.setPlaying(false)
        ed.beginDrag(p.grab.kind === 'point' ? `Move ${p.grab.name.replace('_', ' ')}` : p.grab.kind === 'tip' ? `Move ${p.grab.limb.label.toLowerCase()}` : 'Swing joint')
      }
    }
    if (p.grab?.kind === 'tip') {
      const hit = this.ray.ray.intersectPlane(p.grab.plane, new Vector3())
      if (hit) ed.moveTip(p.grab.limb, hit.add(p.grab.offset), p.grab.angle)
    } else if (p.grab?.kind === 'point') {
      const hit = this.ray.ray.intersectPlane(p.grab.plane, new Vector3())
      if (hit) ed.pullPoint(p.grab.name, hit.add(p.grab.offset))
    } else if (p.grab) this.dragSwivel(p.grab.limb, x, y)
  }
  /** Finds the nearby swing angle that brings the knee or elbow closest to the pointer. */
  private dragSwivel(limb: Limb, x: number, y: number): void {
    const { ed } = this
    const a = worldPos(ed.rig.nodes[limb.upper]!.object)
    const axis = worldPos(ed.rig.nodes[limb.end]!.object).sub(a)
    if (axis.length() < 1e-9) return
    axis.normalize()
    const arm = worldPos(ed.rig.nodes[limb.middle]!.object).sub(a)
    let best = 0
    let near = Infinity
    for (let d = -20; d <= 20; d++) {
      const t = (d * Math.PI) / 180
      const s = this.toScreen(arm.clone().applyAxisAngle(axis, t).add(a))
      const cost = Math.hypot(s.x - x, s.y - y) + Math.abs(d) * 0.02
      if (cost < near) {
        near = cost
        best = t
      }
    }
    if (best) ed.swivelLimb(limb, best)
  }
  private up(e: PointerEvent): void {
    const p = this.press
    this.press = undefined
    if (!this.gizmoBusy) this.orbit.enabled = true
    if (p?.grab && this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId)
    if (!p) return
    if (p.moved) {
      if (p.grab) this.ed.endDrag()
      return
    }
    if (e.type === 'pointercancel') return
    const { x, y } = this.aim(e)
    this.ed.select(this.under(x, y))
  }
  /** What a click here selects. On a machine that is the part you see, not a pivot somewhere behind it. */
  private under(x: number, y: number): number {
    const i = this.hit(x, y)
    if (i >= 0 && (!this.ed.rig.machine || this.ed.tipLimb(i))) return i
    const part = this.pickMesh()
    return part >= 0 ? part : i
  }
  /** Clicking the body selects the bone that moves that spot the most. */
  private pickMesh(): number {
    const { rig } = this.ed
    if (!this.ed.view.mesh || !this.ed.view.bones) return -1
    for (const m of rig.meshes) m.boundingSphere = null
    const hit = this.ray.intersectObjects([...rig.meshes, ...rig.solids], false)[0]
    if (!hit?.face) return -1
    if (!(hit.object as SkinnedMesh).isSkinnedMesh) {
      for (let o: Object3D | null = hit.object; o; o = o.parent) if (rig.byObject.has(o)) return rig.byObject.get(o)!
      return -1
    }
    const mesh = hit.object as SkinnedMesh
    const [index, weight] = [mesh.geometry.getAttribute('skinIndex'), mesh.geometry.getAttribute('skinWeight')]
    if (!index || !weight) return -1
    const total = new Map<number, number>()
    for (const v of [hit.face.a, hit.face.b, hit.face.c]) for (let k = 0; k < 4; k++) {
      const i = this.ed.posable(rig.byObject.get(mesh.skeleton.bones[index.getComponent(v, k)]!) ?? -1)
      total.set(i, (total.get(i) ?? 0) + weight.getComponent(v, k))
    }
    return [...total].sort((a, b) => b[1] - a[1])[0]![0]
  }

  // ---------- ghosts and trail ----------

  private clearGhosts(): void {
    for (const g of this.ghosts) this.scene.remove(g.root)
    this.ghosts = []
  }
  private updateGhosts(): void {
    const { ed } = this
    if (this.ghostProps !== ed.props || this.ghostRig !== ed.rig) {
      this.ghostProps = ed.props
      this.ghostRig = ed.rig
      this.clearGhosts()
    }
    if (!ed.view.ghosts || ed.playing) {
      for (const g of this.ghosts) g.root.visible = false
      return
    }
    if (!this.ghosts.length) {
      for (const color of ['#ff7a9c', '#4fd1c5']) {
        const root = cloneRig(ed.rig.root)
        const material = new MeshBasicMaterial({ color, transparent: true, opacity: 0.22, depthWrite: false, polygonOffset: true, polygonOffsetFactor: 6, polygonOffsetUnits: 6 })
        const [from, to]: [Object3D[], Object3D[]] = [[], []]
        ed.rig.root.traverse((o) => from.push(o))
        root.traverse((o) => {
          to.push(o)
          const m = o as Mesh
          if (!m.isMesh) return
          m.material = material
          m.castShadow = false
          m.receiveShadow = false
        })
        this.ghosts.push({ root, frame: -1, nodes: [...ed.rig.nodes.map((n) => n.object), ...ed.propObjects].map((o) => to[from.indexOf(o)]!) })
        this.scene.add(root)
      }
    }
    const frames = keyFrames(ed.clip)
    const f = ed.wholeFrame
    const targets = [frames.findLast((k) => k <= f - 3), frames.find((k) => k >= f + 3)]
    this.ghosts.forEach((g, k) => {
      const t = targets[k]
      g.root.visible = t !== undefined
      if (t === undefined) return
      ed.pose(t)
      ;[...ed.rig.nodes.map((n) => n.object), ...ed.propObjects].forEach((o, i) => {
        g.nodes[i]!.position.copy(o.position)
        g.nodes[i]!.quaternion.copy(o.quaternion)
        g.nodes[i]!.scale.copy(o.scale)
      })
      g.root.updateMatrixWorld(true)
    })
    ed.refresh()
  }
  private updateTrail(): void {
    const { ed } = this
    this.trail = []
    const i = ed.selected >= 0 ? ed.selected : (ed.rig.human.get('center:hips') ?? -1)
    if (!ed.view.trail || i < 0 || ed.playing) return
    const step = Math.max(1, Math.ceil(ed.clip.length / 400))
    for (let f = 0; f <= ed.clip.length; f += step) {
      ed.pose(f)
      this.trail.push(worldPos(ed.rig.nodes[i]!.object))
    }
    ed.refresh()
  }

  // ---------- overlay ----------

  /** What the colours of the weights mean. */
  private drawRamp(ctx: CanvasRenderingContext2D): void {
    const [x, y, w] = [12, this.box.clientHeight - 30, 150]
    const fill = ctx.createLinearGradient(x, 0, x + w, 0)
    RAMP.forEach((c, k) => fill.addColorStop(k / (RAMP.length - 1), c))
    ctx.fillStyle = fill
    ctx.fillRect(x, y, w, 8)
    ctx.font = '12px system-ui, sans-serif'
    ctx.fillStyle = css('--text') || '#fff'
    ctx.fillText('0 %', x, y + 21)
    ctx.textAlign = 'right'
    ctx.fillText('100 %', x + w, y + 21)
    ctx.textAlign = 'left'
    ctx.fillText(`Moved by ${this.ed.rig.nodes[this.ed.selected]!.label}`, x, y - 6)
  }

  private drawOverlay(): void {
    const { ed } = this
    const ctx = fitCanvas(this.overlay, this.box.clientWidth, this.box.clientHeight)
    const colors = { left: css('--left'), right: css('--right'), center: css('--bone'), accent: css('--accent'), bad: css('--bad'), dark: css('--bg') }
    if (ed.view.weights && ed.view.mesh && ed.selected >= 0) this.drawRamp(ctx)
    if (this.trail.length > 1) {
      ctx.strokeStyle = colors.accent
      ctx.lineWidth = 1.5
      ctx.globalAlpha = 0.8
      ctx.beginPath()
      const pts = this.trail.map((p) => this.toScreen(p))
      pts.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
      ctx.stroke()
      ctx.fillStyle = colors.accent
      for (const p of pts) ctx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3)
      ctx.globalAlpha = 1
    }
    if (ed.view.skeleton) {
      const s = this.skeleton()
      ctx.globalAlpha = 0.9
      drawSkeleton(ctx, s, 5)
      ctx.globalAlpha = 1
      const at = this.hoverPoint && s.body[this.hoverPoint]
      if (at) {
        ctx.lineWidth = 2
        ctx.strokeStyle = '#fff'
        ctx.fillStyle = colorOf(POINTS.indexOf(this.hoverPoint!))
        ctx.beginPath()
        ctx.arc(at[0], at[1], 8, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
        this.drawLabel(ctx, at[0], at[1], this.hoverPoint!.replace('_', ' '))
      }
      // One skeleton at a time: the plain bones would only hide this one.
      return
    }
    if (!ed.view.bones) return
    const joints = this.joints()
    const byIndex = new Map(joints.map((j) => [j.i, j]))
    this.drawJoints(ctx, colors)
    ctx.lineCap = 'round'
    const quiet = ed.playing ? 0.35 : 0.75
    for (const j of joints) {
      const parent = byIndex.get(ed.rig.nodes[j.i]!.parent)
      if (!parent || j.helps) continue
      ctx.globalAlpha = quiet * (this.minor(j.i) ? 0.25 : 0.6)
      ctx.strokeStyle = ed.selected === parent.i ? colors.accent : colors.center
      ctx.lineWidth = ed.selected === parent.i ? 3 : 1.5
      ctx.beginPath()
      ctx.moveTo(parent.x, parent.y)
      ctx.lineTo(j.x, j.y)
      ctx.stroke()
    }
    // Helper bones, as small diamonds: where they point shows how far they go.
    for (const j of joints) {
      if (j.small || !j.helps) continue
      const s = j.i === ed.selected || j.i === this.hover ? 6 : 4
      ctx.globalAlpha = ed.playing ? 0.6 : 0.95
      ctx.strokeStyle = ctx.fillStyle = colors.accent
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.moveTo(j.helps.x, j.helps.y)
      ctx.lineTo(j.x, j.y)
      ctx.stroke()
      ctx.beginPath()
      for (const [dx, dy] of [[0, -s], [s, 0], [0, s], [-s, 0]] as const) ctx.lineTo(j.x + dx, j.y + dy)
      ctx.closePath()
      ctx.fill()
      ctx.lineWidth = 1
      ctx.strokeStyle = colors.dark
      ctx.stroke()
    }
    for (const j of joints) {
      if (j.small || j.tip || j.helps) continue
      const minor = this.minor(j.i)
      ctx.globalAlpha = minor && j.i !== ed.selected && j.i !== this.hover ? quiet * 0.55 : quiet
      ctx.beginPath()
      ctx.arc(j.x, j.y, j.i === ed.selected || j.i === this.hover ? 5 : minor ? 1.8 : 3.2, 0, Math.PI * 2)
      ctx.fillStyle = j.i === ed.selected ? colors.accent : colors.center
      ctx.fill()
      ctx.lineWidth = 1
      ctx.strokeStyle = colors.dark
      ctx.stroke()
    }
    for (const j of joints) {
      if (!j.tip) continue
      const pinned = ed.pinOf(j.tip.id) !== undefined
      const ik = ed.ikOn(j.tip.id)
      const color = ed.missed.includes(j.tip.id) || ed.short === j.tip.id ? colors.bad : j.tip.side === 'right' ? colors.right : j.tip.side === 'left' ? colors.left : colors.accent
      const s = j.i === ed.selected || j.i === this.hover ? 9 : 7.5
      ctx.globalAlpha = ed.playing ? 0.6 : 1
      ctx.lineWidth = j.i === ed.selected ? 3 : 2
      ctx.strokeStyle = j.i === ed.selected ? colors.accent : color
      ctx.fillStyle = pinned ? color : `color-mix(in srgb, ${colors.dark} 65%, transparent)`
      ctx.beginPath()
      if (ik || pinned) ctx.roundRect(j.x - s, j.y - s, s * 2, s * 2, 4)
      else ctx.arc(j.x, j.y, 5, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
      if (pinned) {
        ctx.fillStyle = colors.dark
        ctx.save()
        ctx.translate(j.x - 6, j.y - 6)
        ctx.scale(0.5, 0.5)
        ctx.fill(PIN)
        ctx.restore()
      }
    }
    ctx.globalAlpha = 1
    const h = byIndex.get(this.hover)
    if (h) this.drawLabel(ctx, h.x, h.y, h.tip?.label ?? ed.rig.nodes[h.i]!.label)
  }
  /** How far the selected joint goes, and any joint that just held a change back. */
  private drawJoints(ctx: CanvasRenderingContext2D, colors: { accent: string; bad: string }): void {
    const { ed } = this
    const { rig, limits } = ed
    if (ed.playing || !limits.on) return
    for (const i of new Set([ed.selected, ...ed.stopped.map((s) => s.node)])) {
      if (i < 0 || !limits.has(i)) continue
      const at = worldPos(rig.nodes[i]!.object)
      const next = Math.max(0, ...rig.nodes.filter((n) => n.parent === i).map((n) => worldPos(n.object).distanceTo(at)))
      const o = limits.outline(i, Math.min(rig.height * 0.13, Math.max(rig.height * 0.02, next * 0.55)))
      if (!o) continue
      const stopped = o.stopped || ed.stopped.some((s) => s.node === i)
      const [centre, now, points] = [this.toScreen(at), this.toScreen(o.now), o.points.map((p) => this.toScreen(p))]
      if (!centre.front) continue
      ctx.strokeStyle = ctx.fillStyle = stopped ? colors.bad : colors.accent
      ctx.lineWidth = 2
      ctx.beginPath()
      if (o.kind === 'arc') ctx.moveTo(centre.x, centre.y)
      points.forEach((p, k) => (k || o.kind === 'arc' ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
      if (o.kind !== 'line') {
        ctx.globalAlpha = 0.2
        ctx.fill()
      }
      ctx.globalAlpha = 0.9
      ctx.stroke()
      if (o.kind !== 'line') {
        ctx.beginPath()
        ctx.moveTo(centre.x, centre.y)
        ctx.lineTo(now.x, now.y)
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.arc(now.x, now.y, 4, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }
  private drawLabel(ctx: CanvasRenderingContext2D, x: number, y: number, text: string): void {
    ctx.font = '12px system-ui, sans-serif'
    const w = ctx.measureText(text).width + 12
    ctx.fillStyle = css('--panel')
    ctx.beginPath()
    ctx.roundRect(x + 14, y - 11, w, 22, 5)
    ctx.fill()
    ctx.fillStyle = css('--text')
    ctx.textBaseline = 'middle'
    ctx.fillText(text, x + 20, y + 0.5)
  }
}

const PIN = new Path2D('M8 3h8v2l-1 1v5l3 3v2h-5v5l-1 1-1-1v-5H6v-2l3-3V6L8 5z')

