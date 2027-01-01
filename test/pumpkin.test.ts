import fs from 'node:fs'
import { AnimationMixer, Quaternion, Vector3, type AnimationClip, type Object3D } from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Editor } from '../src/app/editor'
import { readGlb } from '../src/core/glb'
import { Body, MODEL, openPumpkin } from './pumpkin'

const NAMES = ['Shake', 'Pop', 'Bounce', 'Hide']
let ed: Editor
let body: Body
beforeAll(async () => {
  ed = await openPumpkin()
  body = new Body(ed)
})
const clip = (name: string) => { const c = ed.clips.find((x) => x.name === name)!; ed.openClip(c.id); return c }

interface Spot { p: Vector3; q: Quaternion; s: Vector3 }
const spot = (o: Object3D): Spot => { const at: Spot = { p: new Vector3(), q: new Quaternion(), s: new Vector3() }; o.matrixWorld.decompose(at.p, at.q, at.s); return at }
const look = (f: number): Spot[] => { ed.pose(f); ed.rig.root.updateMatrixWorld(true); return ed.rig.nodes.map((n) => spot(n.object)) }
const most = (a: readonly Spot[], b: readonly Spot[], how: (x: Spot, y: Spot) => number): number => Math.max(...a.map((x, k) => how(x, b[k]!)))
const metres = (x: Spot, y: Spot): number => x.p.distanceTo(y.p)
const degrees = (x: Spot, y: Spot): number => (x.q.angleTo(y.q) * 180) / Math.PI

describe('the pumpkin that comes with the app', () => {
  it('1: is one mesh with one material and one set of textures, light enough for a game', () => {
    const { json } = readGlb(fs.readFileSync(MODEL).slice().buffer)
    const file = json as unknown as { meshes: { primitives: { indices: number; attributes: Record<string, number> }[] }[]; materials: unknown[]; skins: { joints: number[] }[]; accessors: { count: number }[]; images: unknown[] }
    expect([file.meshes.length, file.meshes[0]!.primitives.length, file.materials.length, file.skins.length]).toEqual([1, 1, 1, 1])
    expect(file.images.length).toBe(4)
    const p = file.meshes[0]!.primitives[0]!
    expect(file.accessors[p.indices]!.count / 3).toBeLessThanOrEqual(10000)
    expect(file.skins[0]!.joints.length).toBe(9)
    expect(p.attributes['JOINTS_1']).toBeUndefined()
    expect(ed.rig.nodes.map((n) => n.label)).toEqual(['Box', 'Lid', 'Crank', 'Sway', 'Pumpkin', 'Stem', 'Leaf', 'Left ear', 'Right ear'])
  })
  it('1: weights add up to 1, and every ring of the wire hangs on the spring as one piece', () => {
    const g = ed.rig.meshes[0]!.geometry
    // Straight from the file: three.js makes wrong weights right while it loads them, a game may not.
    const { json, bin } = readGlb(fs.readFileSync(MODEL).slice().buffer)
    const file = json as unknown as { meshes: { primitives: { attributes: Record<string, number> }[] }[]; accessors: { bufferView: number; byteOffset?: number; componentType: number; count: number }[]; bufferViews: { byteOffset?: number }[] }
    const a = file.accessors[file.meshes[0]!.primitives[0]!.attributes['WEIGHTS_0']!]!
    expect(a.componentType).toBe(5126)
    const from = bin.byteOffset + (file.bufferViews[a.bufferView]!.byteOffset ?? 0) + (a.byteOffset ?? 0)
    const w = new Float32Array(bin.buffer.slice(from, from + a.count * 16))
    for (let v = 0; v < a.count; v++) expect(Math.abs(w[v * 4]! + w[v * 4 + 1]! + w[v * 4 + 2]! + w[v * 4 + 3]! - 1), `corner ${v}`).toBeLessThan(1e-5)
    const at = g.getAttribute('position')
    const { rings } = body.parts
    expect(rings.length).toBeGreaterThan(150)
    expect([rings[0]!.weight, rings.at(-1)!.weight]).toEqual([0, 1])
    for (const { points, weight } of rings) {
      if (weight === 0 || weight === 1) continue
      // Eight corners around the wire, near each other. A corner with a weight of its own would be a ring of one.
      const places = new Map(points.map((v) => [[at.getX(v), at.getY(v), at.getZ(v)].map((x) => Math.round(x * 1e5)).join(), new Vector3().fromBufferAttribute(at, v)]))
      expect(places.size, `ring at ${weight}`).toBe(8)
      const all = [...places.values()]
      expect(Math.max(...all.map((a) => Math.max(...all.map((b) => a.distanceTo(b)))))).toBeLessThan(0.0175)
    }
  })

  for (const name of NAMES) it(`2: ${name}: nothing goes through the walls, the lid or the floor, and the wire stays as thick as it is`, () => {
    const c = clip(name)
    for (let f = 0; f <= c.length; f++) {
      body.pose(f)
      for (const [what, deep] of Object.entries(body.deepest())) expect(deep, `${what} on frame ${f}`).toBeLessThan(0.0005)
      expect(body.thinnest(), `wire on frame ${f}`).toBeGreaterThanOrEqual(0.9)
    }
  })

  it('3: Shake and Bounce go round without a jump in place or speed', () => {
    for (const name of ['Shake', 'Bounce']) {
      const n = clip(name).length
      const [a, b, y, z] = [look(0), look(1), look(n - 1), look(n)]
      expect(most(a, z, metres), name).toBeLessThan(1e-5)
      expect(most(a, z, degrees), name).toBeLessThan(0.01)
      const pace = (from: readonly Spot[], to: readonly Spot[]): Vector3[] => to.map((x, k) => x.p.clone().sub(from[k]!.p))
      const [before, after] = [pace(y, z), pace(a, b)]
      expect(Math.max(...before.map((v, k) => v.distanceTo(after[k]!))), `${name}, speed`).toBeLessThan(0.0015)
      const spin = (from: readonly Spot[], to: readonly Spot[]): Quaternion[] => to.map((x, k) => x.q.clone().multiply(from[k]!.q.clone().invert()))
      const [was, is] = [spin(y, z), spin(a, b)]
      expect(Math.max(...was.map((q, k) => (q.angleTo(is[k]!) * 180) / Math.PI)), `${name}, turning`).toBeLessThan(0.5)
    }
  })
  it('3: each animation starts where the one before it ended', () => {
    for (const [k, name] of NAMES.entries()) {
      const end = look(clip(name).length)
      const next = NAMES[(k + 1) % NAMES.length]!
      clip(next)
      const start = look(0)
      expect(most(end, start, metres), `${name} to ${next}`).toBeLessThan(0.001)
      expect(most(end, start, degrees), `${name} to ${next}`).toBeLessThan(0.5)
      expect(most(end, start, (x, y) => x.s.distanceTo(y.s)), `${name} to ${next}`).toBeLessThan(1e-3)
    }
  })

  it('5: the lid stops at the back of the box, however hard it bounces', async () => {
    const own = await openPumpkin()
    const shape = new Body(own)
    own.openClip(own.clips.find((c) => c.name === 'Pop')!.id)
    const lid = own.rig.nodes.find((n) => n.label === 'Lid')!
    const poses = (): number[][] => Array.from({ length: own.clip.length + 1 }, (_, f) => { own.pose(f); return lid.object.quaternion.toArray() })
    const deepest = (): number => Math.max(...Array.from({ length: 60 }, (_, f) => { shape.pose(f); return shape.deepest().lidInBox }))
    // As it comes it never gets that far, so the stop changes nothing.
    const calm = poses()
    own.setNatural(false)
    expect(poses()).toEqual(calm)
    own.changeSpring(own.springs.find((x) => x.node === lid.key)!.id, { bounce: 0.9, amount: 1.5 })
    expect(deepest()).toBeGreaterThan(0.005)
    own.setNatural(true)
    expect(deepest()).toBeLessThan(0.0005)
  })

  for (const format of ['glb', 'fbx'] as const) it(`4: the ${format} moves, swings and grows like the window on every frame`, async () => {
    const { data } = await ed.exportModel(true, format)
    let root: Object3D
    let clips: AnimationClip[]
    if (format === 'glb') { const g = await new GLTFLoader().parseAsync(data, ''); root = g.scene; clips = g.animations } else { root = new FBXLoader().parse(data, ''); clips = root.animations }
    expect(clips.map((c) => c.name).sort()).toEqual([...NAMES].sort())
    const unit = format === 'glb' ? 1 : 100
    const nodes = ed.rig.nodes.map((n) => root.getObjectByName(n.object.name)!)
    let grown = 0
    for (const name of NAMES) {
      const c = clip(name)
      const mixer = new AnimationMixer(root)
      mixer.clipAction(clips.find((x) => x.name === name)!).play()
      for (let f = 0; f <= c.length; f++) {
        const seen = look(f)
        mixer.setTime(Math.min(f / c.fps, clips.find((x) => x.name === name)!.duration - 1e-6))
        root.updateMatrixWorld(true)
        const file = nodes.map((o) => { const s = spot(o); s.p.divideScalar(unit); return s })
        // FBX may hold the metres to centimetres in the size of the top bone.
        const k = file[0]!.s.x / seen[0]!.s.x
        file.forEach((s) => s.s.divideScalar(k))
        expect(most(seen, file, metres), `${name} frame ${f}`).toBeLessThan(5e-4)
        expect(most(seen, file, degrees), `${name} frame ${f}`).toBeLessThan(0.15)
        expect(most(seen, file, (x, y) => x.s.distanceTo(y.s)), `${name} frame ${f}, size`).toBeLessThan(2e-3)
        grown = Math.max(grown, Math.abs(seen[4]!.s.x - look(0)[4]!.s.x))
      }
      mixer.stopAllAction()
    }
    expect(grown).toBeGreaterThan(0.3)
  }, 40000)
})
