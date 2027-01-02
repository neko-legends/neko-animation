// Helper bones in projects, in files and on characters of all kinds.
import fs from 'node:fs'
import * as THREE from 'three'
import { AnimationMixer, Bone, BufferAttribute, BufferGeometry, MathUtils, MeshBasicMaterial, Quaternion, Skeleton, SkinnedMesh, Vector3, type Object3D } from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { beforeAll, describe, expect, it } from 'vitest'
import { Editor } from '../src/app/editor'
import { injectBones, readGlb, writeGlb } from '../src/core/glb'
import { helperTurn } from '../src/core/helper-step'
import { findHelpers, ownTwists } from '../src/core/helpers'
import { worldPos, worldRot } from '../src/core/ik'
import { nowhere, Surface } from '../src/core/nearest'
import { follow } from '../src/core/pose'
import { findStand, fitBody } from '../src/core/reference'
import { buildRig } from '../src/core/rig'
import { readSkin } from '../src/core/skin'
import { trackId } from '../src/core/types'
import { autoWeights } from '../src/core/weights'
import { apart, at, body, grown, made, NINJA, open, person, same, skin, skinned } from './person'
import { noGraphics, withoutPictures } from './pumpkin'

beforeAll(() => {
  // The exporter of three.js reads its own Blob with this, and Node has none.
  class Reader {
    result: ArrayBuffer | undefined
    onloadend: (() => void) | undefined
    readAsArrayBuffer(b: Blob): void { void b.arrayBuffer().then((r) => { this.result = r; this.onloadend?.() }) }
  }
  Object.assign(globalThis, { FileReader: (globalThis as { FileReader?: unknown }).FileReader ?? Reader })
})

describe('helper bones in files', () => {
  const frames = [67, 139, 235, 307, 331]
  it('come back with a project', async () => {
    const ed = await made()
    const again = await open()
    await again.openProject(ed.saveProject(), noGraphics)
    expect(again.helpers).toEqual(ed.helpers)
    for (const [k, w] of ed.skin) expect(same(again.skin.get(k)!.joints, w.joints) && same(again.skin.get(k)!.amounts, w.amounts)).toBe(true)
    for (const f of frames) { ed.pose(f); again.pose(f); expect(apart(skin(again.rig.meshes), skin(ed.rig.meshes)), `frame ${f}`).toBeLessThan(1e-6) }
    expect(again.dirty).toBe(false)
  })
  it.each(['glb', 'fbx'] as const)('move the skin the same in a program that knows nothing of them: %s', async (format) => {
    const ed = await made()
    const { data, lossless } = await ed.exportModel(true, format)
    const file = format === 'glb' ? await new GLTFLoader().parseAsync(withoutPictures(new Uint8Array(data)), '').then((g) => ({ root: g.scene as Object3D, clips: g.animations })) : ((root) => ({ root: root as Object3D, clips: root.animations }))(new FBXLoader().parse(data, ''))
    if (format === 'glb') expect(lossless).toBe(true)
    const meshes = ed.rig.meshes.map((m) => skinned(file.root).find((x) => x.name === m.name && x.geometry.getAttribute('position').count === m.geometry.getAttribute('position').count) ?? skinned(file.root).find((x) => x.name === m.name)!)
    const mixer = new AnimationMixer(file.root)
    mixer.clipAction(file.clips.find((c) => c.name === ed.clip.name)!).play()
    for (const f of frames) {
      ed.pose(f)
      mixer.setTime(f / ed.clip.fps)
      file.root.updateMatrixWorld(true)
      // A GLB keeps its corners in order. An FBX does not, and is a hundred times as large, so there the bones are compared.
      if (format === 'glb') expect(apart(skin(meshes), skin(ed.rig.meshes)), `frame ${f}`).toBeLessThan(2e-4)
      for (const n of ed.rig.nodes) if (n.follows) {
        const there = file.root.getObjectByName(n.object.name)!
        expect(worldPos(there).divideScalar(format === 'fbx' ? 100 : 1).distanceTo(worldPos(n.object)), `${n.label} at ${f}`).toBeLessThan(2e-4)
        expect(MathUtils.radToDeg(worldRot(there).angleTo(worldRot(n.object))), `${n.label} at ${f}`).toBeLessThan(0.1)
      }
    }
  })
  it('say in a GLB how they move, so that a game can turn them live and the app knows them again', async () => {
    const ed = await made()
    const { data } = await ed.exportModel(true)
    const { json } = readGlb(data)
    const own = json.nodes!.filter((n) => n.extras?.follows)
    expect(own.length).toBe(14)
    expect(own.find((n) => n.name === 'mixamorig:LeftLeg_helper')!.extras).toEqual({ follows: 'mixamorig:LeftLeg', swing: 0.5, turn: 0.5, share: 0.5 })
    const twist = own.find((n) => n.name === 'mixamorig:LeftForeArm_twist2')!.extras as { follows: string; swing: number; turn: number; axis: number[] }
    expect([twist.follows, twist.swing, twist.turn.toFixed(3), Math.hypot(...twist.axis).toFixed(4)]).toEqual(['mixamorig:LeftHand', 0, '0.667', '1.0000'])
    // Nothing that was in the file has another number or another name.
    const was = readGlb(NINJA).json
    was.nodes!.forEach((n, i) => expect([json.nodes![i]!.name, json.nodes![i]!.translation, json.nodes![i]!.rotation]).toEqual([n.name, n.translation, n.rotation]))
    const back = new Editor()
    await back.openModel('ninja.glb', withoutPictures(new Uint8Array(data)), noGraphics)
    expect(back.rig.nodes.filter((n) => n.follows).length).toBe(14)
    expect([back.helpers.length, back.missingHelpers.length]).toEqual([0, 0])
    // Their baked keys are not taken in: they follow the bone again.
    for (const n of back.rig.nodes) if (n.follows) expect(back.clip.tracks[trackId(n.key, 'q')]).toBeUndefined()
    for (const f of frames) { ed.pose(f); back.pose(f); expect(apart(skin(back.rig.meshes), skin(ed.rig.meshes)), `frame ${f}`).toBeLessThan(5e-4) }
  })
  it('turn live in a game with the few lines from the README', async () => {
    const ed = await made()
    const { data } = await ed.exportModel(true)
    const model = (await new GLTFLoader().parseAsync(withoutPictures(new Uint8Array(data)), '')).scene
    const code = /```js\n(\/\/ Once, when the GLB has loaded[\s\S]*?)```/.exec(fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8'))![1]!
    const [once, each] = code.split(/^\/\/ Each frame.*$/m) as [string, string]
    const live = new Function('THREE', 'model', 'helperTurn', `${once}\nreturn () => {${each}}`)(THREE, model, helperTurn) as () => void
    for (const f of frames) {
      ed.pose(f)
      // The game moves only the bones it knows.
      for (const n of ed.rig.nodes) if (!n.follows) { const o = model.getObjectByName(n.object.name); if (o && n.parent >= 0) { o.position.copy(n.object.position); o.quaternion.copy(n.object.quaternion) } }
      live()
      model.updateMatrixWorld(true)
      for (const n of ed.rig.nodes) if (n.follows) {
        const [there, here] = [model.getObjectByName(n.object.name)!, n.object]
        expect(MathUtils.radToDeg(there.quaternion.angleTo(here.quaternion)), `${n.label} at ${f}`).toBeLessThan(0.01)
        expect(there.position.distanceTo(here.position)).toBeLessThan(1e-5)
      }
    }
  })
  it('are not added twice to an FBX that has them as plain bones', async () => {
    const ed = await open()
    await ed.addHelpers()
    const { data } = await ed.exportModel(true, 'fbx')
    const back = new Editor()
    await back.openModel('ninja.fbx', data, noGraphics)
    expect(back.rig.nodes.some((n) => /LeftLeg_helper$/.test(n.label))).toBe(true)
    expect(back.missingHelpers).toEqual([])
  })
  it('a file that shows another pose than its skin was bound in gets helpers that are at rest in that one', async () => {
    const { json, bin } = readGlb(NINJA)
    const bend = new Quaternion().setFromAxisAngle(new Vector3(0, 0.6, 0.8), 1)
    const nodes = json.nodes!.map((n) => (n.name === 'mixamorig:LeftForeArm' ? { ...n, rotation: new Quaternion().fromArray(n.rotation ?? [0, 0, 0, 1]).multiply(bend).toArray() } : n))
    const ed = await open(writeGlb({ ...json, nodes }, bin))
    const straight = skin((await open()).rig.meshes)
    await ed.addHelpers()
    const elbow = ed.rig.nodes[at(ed.rig, 'LeftForeArm_helper')]!
    expect(MathUtils.radToDeg(elbow.follows!.from!.angleTo(ed.rig.nodes[elbow.follows!.node]!.rest.q))).toBeCloseTo(MathUtils.radToDeg(1), 2)
    const show = (e: Editor): number[] => {
      const arm = e.rig.nodes[at(e.rig, 'LeftForeArm')]!
      arm.object.quaternion.copy(arm.rest.q).multiply(bend.clone().invert())
      follow(e.rig)
      e.rig.root.updateMatrixWorld(true)
      return skin(e.rig.meshes)
    }
    // Once the arm is straight again, every weight gives the same skin.
    expect(apart(show(ed), straight)).toBeLessThan(1e-5)
    const { data } = await ed.exportModel(true)
    const back = new Editor()
    await back.openModel('ninja.glb', withoutPictures(new Uint8Array(data)), noGraphics)
    expect(apart(show(back), straight)).toBeLessThan(1e-5)
  })
  it('files from before, with one share for bend and twist, still work', () => {
    const rig = person(false)
    const half = new Bone()
    half.name = 'KneeHalf'
    half.userData = { follows: 'LeftLeg', share: 0.5 }
    half.position.copy(rig.nodes[at(rig, 'LeftLeg')]!.rest.p)
    rig.nodes[at(rig, 'LeftUpLeg')]!.object.add(half)
    const again = buildRig(rig.root)
    expect(again.nodes[at(again, 'KneeHalf')]!.follows).toEqual({ node: at(again, 'LeftLeg'), swing: 0.5, turn: 0.5 })
    // That is the same as our helper for the knee, so it gets no second one there.
    expect(findHelpers(again).some((h) => h.name === 'LeftLeg_helper')).toBe(false)
    expect(findHelpers(again).length).toBe(13)
  })
  it('a bone is refused where the file has no such part, or another skeleton', () => {
    const bone = { name: 'x', parent: 999, place: [0, 0, 0], turn: [0, 0, 0, 1], size: [1, 1, 1], extras: {} }
    expect(() => injectBones(NINJA, [bone], [])).toThrow(/no node 999/)
    const mesh = readGlb(NINJA).json.nodes!.findIndex((n) => n.skin !== undefined)
    expect(() => injectBones(NINJA, [{ ...bone, parent: 0 }], [{ node: mesh, bones: [0], inverses: new Float32Array(16) }])).toThrow(/do not fit/)
    expect(injectBones(NINJA, [], []).file).toBe(NINJA)
  })
})

describe('characters of all kinds', () => {
  it('twist bones a character came with stay as they are, and those parts get none of ours', () => {
    const rig = person(false)
    const mesh = rig.meshes[0]!
    const twist = new Bone()
    twist.name = 'LeftForeArmTwist'
    twist.position.copy(rig.nodes[at(rig, 'LeftHand')]!.rest.p).multiplyScalar(0.5)
    rig.nodes[at(rig, 'LeftForeArm')]!.object.add(twist)
    rig.root.updateMatrixWorld(true)
    const bones = [...mesh.skeleton.bones, twist]
    mesh.bind(new Skeleton(bones), mesh.bindMatrix)
    const weight = mesh.geometry.getAttribute('skinWeight')
    const index = mesh.geometry.getAttribute('skinIndex')
    const arm = bones.findIndex((b) => b.name === 'LeftForeArm')
    for (let i = 0; i < index.count; i++) if (index.getX(i) === arm && weight.getX(i) > 0.9) index.setX(i, bones.length - 1)
    const again = buildRig(rig.root)
    expect([...ownTwists(again)]).toEqual([['left:lowerArm', 'LeftForeArmTwist']])
    const names = findHelpers(again).map((h) => h.name)
    expect(names.filter((n) => /ForeArm_twist/.test(n))).toEqual(['RightForeArm_twist1', 'RightForeArm_twist2'])
    expect(names.length).toBe(12)
  })
  it('names end like those of the other bones, so that a mirror finds the other side', () => {
    const rig = person(false)
    const other: Record<string, string> = { LeftLeg: 'lower_leg.L', RightLeg: 'lower_leg.R', LeftForeArm: 'forearm_l', RightForeArm: 'forearm_r', LeftArm: 'upper arm.L.001', RightArm: 'upper arm.R.001' }
    for (const n of rig.nodes) n.object.userData.name = other[n.label] ?? n.label
    const again = buildRig(rig.root)
    const names = findHelpers(again).map((h) => h.name)
    for (const n of ['lower_leg_helper.L', 'lower_leg_helper.R', 'forearm_twist1_l', 'forearm_helper_r', 'upper arm_twist.L.001']) expect(names).toContain(n)
    const all = grown(again)
    const [l, r] = ['lower_leg_helper.L', 'lower_leg_helper.R'].map((n) => at(all, n)) as [number, number]
    expect([all.mirror[l], all.mirror[r]]).toEqual([r, l])
  })
  it('a glove that hangs on the hand alone stands still at rest, with a helper in its skeleton', () => {
    const rig = person(false)
    const hand = rig.nodes[at(rig, 'LeftHand')]!.object as Bone
    const g = new BufferGeometry()
    const p = worldPos(hand)
    g.setAttribute('position', new BufferAttribute(Float32Array.from([p.x, p.y, p.z, p.x + 0.1, p.y, p.z, p.x, p.y + 0.1, p.z]), 3))
    g.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(12), 4))
    g.setAttribute('skinWeight', new BufferAttribute(Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), 4))
    const glove = new SkinnedMesh(g, new MeshBasicMaterial())
    glove.name = 'Glove'
    rig.root.add(glove)
    glove.bind(new Skeleton([hand]))
    const again = buildRig(rig.root)
    const all = grown(again)
    const own = all.meshes.find((m) => m.name === 'Glove')!
    expect(own.skeleton.bones.map((b) => b.name)).toEqual(['LeftHand', 'LeftForeArm_twist1', 'LeftForeArm_twist2'])
    const before = skin([own], 1)
    g.setAttribute('skinIndex', new BufferAttribute(Uint16Array.from([1, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0]), 4))
    expect(apart(skin([own], 1), before)).toBeLessThan(1e-6)
  })
  it('what hangs far from the body goes with the bones alone', () => {
    const rig = person(false)
    const leg = rig.meshes[0]!
    const [places, from] = [leg.geometry.getAttribute('position'), leg.geometry.index!]
    // The outer side of the legs once more, a hand's breadth farther out, like very wide trousers.
    const wide = leg.geometry.clone()
    const out = wide.getAttribute('position')
    leg.geometry.computeVertexNormals()
    const normal = leg.geometry.getAttribute('normal')
    for (let i = 0; i < places.count; i++) out.setXYZ(i, places.getX(i) + 0.11 * normal.getX(i), places.getY(i), places.getZ(i) + 0.11 * normal.getZ(i))
    wide.setIndex(Array.from({ length: from.count / 3 }, (_, f) => [0, 1, 2].map((c) => from.getX(f * 3 + c))).filter((t) => t.every((i) => places.getY(i) < 0.75 && places.getY(i) > 0.15 && Math.abs(places.getX(i)) > 0.1)).flat())
    const trousers = new SkinnedMesh(wide, new MeshBasicMaterial())
    trousers.name = 'Trousers'
    rig.root.add(trousers)
    trousers.bind(leg.skeleton, leg.bindMatrix)
    const all = grown(buildRig(rig.root))
    const w = autoWeights(all, body).get(all.meshes.indexOf(trousers))!
    // The body inside fills the clothes a little, so how far off they are has to be measured.
    const whole = readSkin(all)
    const inside = new Surface(fitBody(body, all, whole, findStand(body, all, whole)), body.faces)
    const near = nowhere()
    const held: [number, number][] = [...new Set(Array.from(wide.index!.array))].filter((i) => places.getY(i) > 0.4 && places.getY(i) < 0.6).map((i) => [
      inside.nearest(out.getX(i), out.getY(i), out.getZ(i), near).distance,
      [0, 1, 2, 3].reduce((s, c) => s + (/_helper|_twist/.test(trousers.skeleton.bones[w.joints[i * 4 + c]!]!.name) ? w.amounts[i * 4 + c]! : 0), 0),
    ])
    const middle = (l: [number, number][]): number => { expect(l.length).toBeGreaterThan(5); return l.reduce((s, [, x]) => s + x, 0) / l.length }
    expect(middle(held.filter(([d]) => d < 0.06))).toBeGreaterThan(0.15)
    expect(middle(held.filter(([d]) => d > 0.08))).toBeLessThan(0.02)
  })
})
