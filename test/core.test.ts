import { AnimationClip, AnimationMixer, Bone, Box3, BoxGeometry, Float32BufferAttribute, Group, LoopOnce, Matrix4, Mesh, MeshBasicMaterial, Quaternion, QuaternionKeyframeTrack, Skeleton, SkinnedMesh, Vector3, VectorKeyframeTrack } from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { beforeEach, describe, expect, it } from 'vitest'
import { bakeForFile, bakeForThree, importClip } from '../src/core/bake'
import { addPin, copyKeys, deleteKeys, emptyClip, keyName, moveKeys, pasteKeys, pinAt, pinWeight, releasePin, setFps, setLength, writeKey } from '../src/core/clip'
import { reduceTrack, sampleTrack, setKey } from '../src/core/curve'
import { exportFbx } from '../src/core/fbx'
import { attachGlb, injectAnimations, readGlb, writeGlb } from '../src/core/glb'
import { aimHand, HAND_SHAPES, handPose, readHand } from '../src/core/hands'
import { bodyMarks, COLORS, fromJson, fromPixels, POINTS, projector, skeletonOf, solvePose, toJson, type Fit, type Point, type PointName } from '../src/core/openpose'
import { setWorldRot, solveTwoBone, turnInWorld, worldPos, worldRot } from '../src/core/ik'
import { makeMannequin } from '../src/core/mannequin'
import { mergeRepeatedBones } from '../src/core/merge'
import { mirrorPose } from '../src/core/mirror'
import { readName } from '../src/core/names'
import { anchorPin, applyPose, keyLimb, reach, resetPose, swivel } from '../src/core/pose'
import { makeSword, placeProp, seat, standUp, type Prop } from '../src/core/props'
import { checkState, packProject, unpackProject } from '../src/core/project'
import { buildRig, customLimb, keepTopMotion, type Limb, type Rig } from '../src/core/rig'
import { borrowRest, findRest, retarget } from '../src/core/retarget'
import { easeAt, inBetween, posesAround, setEaseAt } from '../src/core/tween'
import { trackId, type Clip, type Pin, type Track } from '../src/core/types'

const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z)
let rig: Rig
beforeEach(() => { rig = buildRig(makeMannequin()) })
const limb = (id: string): Limb => rig.limbs.find((l) => l.id === id)!
const end = (id: string): Vector3 => worldPos(rig.nodes[limb(id).end]!.object)
const node = (name: string): number => rig.byKey.get(name)!

const pinHere = (clip: Clip, id: string, start: number, stop: number | null, ease = 0): Clip => {
  applyPose(rig, clip, start)
  const o = rig.nodes[limb(id).end]!.object
  return addPin(clip, { limb: id, start, end: stop, pos: worldPos(o).toArray(), rot: worldRot(o).toArray() as unknown as Pin['rot'], lockRot: true, ease })
}
describe('tweens', () => {
  const arm = trackId('Spine', 'p')
  const still = trackId('Hips', 'p')
  const two = (): Clip => {
    let c = emptyClip('t', 30, 20)
    for (const f of [0, 10]) c = writeKey(writeKey(c, still, f, [1, 1, 1]), arm, f, [f / 10, 0, 0])
    return c
  }
  const x = (c: Clip, f: number): number => sampleTrack(c.tracks[arm]!, f, false)![0]!
  it('starts slow for a strike and fast for a landing, and always arrives', () => {
    const [strike, land] = [setEaseAt(two(), 5, 'in'), setEaseAt(two(), 5, 'out')]
    expect(x(strike, 5)).toBeCloseTo(0.125)
    expect(x(land, 5)).toBeCloseTo(0.875)
    for (const c of [strike, land]) expect([x(c, 0), x(c, 10)]).toEqual([0, 1])
    expect(easeAt(strike, 3)).toBe('in')
    expect(easeAt(strike, 10)).toBeUndefined()
  })
  it('puts a pose between two others, only for what moves, and can be changed again', () => {
    let c = setEaseAt(two(), 0, 'in')
    c = inBetween(c, 4, 0.8)
    expect(x(c, 4)).toBeCloseTo(0.8)
    expect(c.tracks[still]!.map((k) => k.f)).toEqual([0, 10])
    expect(easeAt(c, 4)).toBe('in')
    c = inBetween(c, 4, -0.1)
    expect(x(c, 4)).toBeCloseTo(-0.1)
    expect(c.tracks[arm]!.map((k) => k.f)).toEqual([0, 4, 10])
    expect(posesAround(c, 4)).toEqual([0, 10])
  })
  it('does nothing outside the key poses', () => {
    const c = two()
    expect(inBetween(c, 15, 0.5)).toBe(c)
  })
})
/** Squat and sway: hips drop, slide and twist. */
const moving = (): Clip => {
  let c = emptyClip('squat', 30, 60)
  const hips = trackId('Hips', 'p')
  c = writeKey(c, hips, 0, [0, 0.98, 0])
  c = writeKey(c, hips, 25, [0.12, 0.62, 0.05])
  c = writeKey(c, hips, 60, [-0.05, 0.93, 0])
  const twist = new Quaternion().setFromAxisAngle(v(0, 1, 0), 0.5)
  return writeKey(c, trackId('Hips', 'q'), 25, twist.toArray(), [0, 0, 0, 1])
}

describe('curves', () => {
  it('holds still between equal keys and never overshoots', () => {
    const t: Track = [0, 0, 1, 1, 0].map((x, i) => ({ f: i * 10, v: [x], e: 'auto' }))
    for (let f = 0; f <= 10; f += 0.5) expect(sampleTrack(t, f, false)[0]).toBeCloseTo(0, 9)
    for (let f = 0; f <= 40; f += 0.25) {
      const x = sampleTrack(t, f, false)[0]!
      expect(x).toBeGreaterThanOrEqual(-1e-9)
      expect(x).toBeLessThanOrEqual(1 + 1e-9)
    }
  })
  it('turns the short way round', () => {
    const q = new Quaternion().setFromAxisAngle(v(0, 1, 0), 0.4)
    const t = setKey(setKey(undefined, 0, [0, 0, 0, 1]), 10, [-q.x, -q.y, -q.z, -q.w])
    for (const e of ['auto', 'linear', 'smooth'] as const) {
      const mid = new Quaternion(...(sampleTrack([{ ...t[0]!, e }, t[1]!], 5, true) as [number, number, number, number]))
      expect(mid.angleTo(new Quaternion())).toBeCloseTo(0.2, 3)
    }
  })
  it('runs smoothly through the loop point', () => {
    const t: Track = [[0, 0], [10, 1], [20, 0], [30, -1], [40, 0]].map(([f, x]) => ({ f: f!, v: [x!], e: 'auto' }))
    const speed = (f: number): number => sampleTrack(t, f + 0.1, false, 40)[0]! - sampleTrack(t, f, false, 40)[0]!
    expect(speed(0)).toBeCloseTo(speed(39.9), 3)
    expect(speed(0)).toBeGreaterThan(0.005)
  })
  it('simplifies dense keys within tolerance', () => {
    const dense: Track = Array.from({ length: 121 }, (_, f) => ({ f, v: [Math.sin(f / 15)], e: 'linear' }))
    const lean = reduceTrack(dense, false, 0.01)
    expect(lean.length).toBeLessThan(25)
    for (const k of dense) expect(Math.abs(sampleTrack(lean, k.f, false)[0]! - k.v[0]!)).toBeLessThanOrEqual(0.0101)
  })
})

describe('two-bone IK', () => {
  it('puts the tip on any reachable target and keeps bone lengths', () => {
    const [a, b, c] = [v(0, 1, 0), v(0.02, 0.55, 0.03), v(0, 0.1, 0)]
    for (let i = 0; i < 500; i++) {
      const dir = v(Math.sin(i * 1.7), Math.cos(i * 2.3), Math.sin(i * 0.9 + 1)).normalize()
      const target = a.clone().addScaledVector(dir, 0.08 + 0.8 * ((i * 0.618) % 1))
      const s = solveTwoBone(a, b, c, target, v(0, 0, 1))
      const elbow = b.clone().sub(a).applyQuaternion(s.upper).add(a)
      const tip = c.clone().sub(b).applyQuaternion(s.upper).applyQuaternion(s.middle).add(elbow)
      expect(tip.distanceTo(target)).toBeLessThan(1e-4)
    }
  })
  it('stretches toward a target that is too far', () => {
    const s = solveTwoBone(v(0, 0, 0), v(1, 0, 0.01), v(2, 0, 0), v(0, 9, 0), v(0, 0, 1))
    expect(s.reached).toBe(false)
    const tip = v(1, 0, 0.01).applyQuaternion(s.upper).add(v(1, 0, -0.01).applyQuaternion(s.upper).applyQuaternion(s.middle))
    expect(tip.x).toBeCloseTo(0, 2)
    expect(tip.y).toBeCloseTo(2, 2)
  })
  it('bends a straight leg forward and a straight arm back, on both sides', () => {
    for (const side of ['left', 'right']) {
      resetPose(rig); rig.root.updateMatrixWorld(true)
      const foot = limb(`${side}-foot`)
      reach(rig, foot, end(foot.id).add(v(0, 0.3, 0)))
      expect(worldPos(rig.nodes[foot.middle]!.object).z).toBeGreaterThan(0.15)
      const hand = limb(`${side}-hand`)
      reach(rig, hand, end(hand.id).multiplyScalar(1).add(v(side === 'left' ? -0.2 : 0.2, 0, 0)))
      expect(worldPos(rig.nodes[hand.middle]!.object).z).toBeLessThan(-0.08)
    }
  })
  it('never flips the knee while the foot moves smoothly', () => {
    const foot = limb('left-foot')
    let before: Vector3 | undefined
    for (let i = 0; i <= 400; i++) {
      resetPose(rig); rig.root.updateMatrixWorld(true)
      // From fully stretched to deeply bent and round the body.
      const t = i / 400
      reach(rig, foot, v(0.09 + 0.2 * Math.sin(t * 6), 0.08 + 0.45 * t, 0.25 * Math.sin(t * 9)))
      const knee = worldPos(rig.nodes[foot.middle]!.object)
      if (before) expect(knee.distanceTo(before)).toBeLessThan(0.03)
      before = knee
    }
  })
  it('swivel moves the knee but not the foot', () => {
    applyPose(rig, emptyClip('x'), 0)
    const foot = limb('left-foot')
    reach(rig, foot, end('left-foot').add(v(0, 0.25, 0)))
    const [at, knee] = [end('left-foot'), worldPos(rig.nodes[foot.middle]!.object)]
    swivel(rig, foot, 0.6)
    expect(end('left-foot').distanceTo(at)).toBeLessThan(1e-6)
    expect(worldPos(rig.nodes[foot.middle]!.object).distanceTo(knee)).toBeGreaterThan(0.08)
  })
})

describe('pins', () => {
  it('holds a foot in place and angle through hip motion, between frames too', () => {
    const c = pinHere(pinHere(moving(), 'left-foot', 0, null), 'right-foot', 0, null)
    applyPose(rig, c, 0)
    const [at, angle] = [end('left-foot'), worldRot(rig.nodes[limb('left-foot').end]!.object)]
    for (let f = 0; f <= 60; f += 0.5) {
      expect(applyPose(rig, c, f)).toEqual([])
      expect(end('left-foot').distanceTo(at)).toBeLessThan(1e-4)
      expect(worldRot(rig.nodes[limb('left-foot').end]!.object).angleTo(angle)).toBeLessThan(1e-3)
    }
    // Without the pin that same foot really does slide.
    applyPose(rig, { ...c, pins: [] }, 25)
    expect(end('left-foot').distanceTo(at)).toBeGreaterThan(0.2)
  })
  it('holds a hand while the chest leans', () => {
    let c = emptyClip('lean')
    applyPose(rig, c, 0)
    reach(rig, limb('right-hand'), v(-0.35, 1.05, 0.3))
    c = keyLimb(rig, c, limb('right-hand'), 0)
    c = writeKey(c, trackId('Chest', 'q'), 30, new Quaternion().setFromAxisAngle(v(1, 0, 0), 0.4).toArray(), [0, 0, 0, 1])
    c = pinHere(c, 'right-hand', 0, null)
    for (let f = 0; f <= 60; f++) {
      applyPose(rig, c, f)
      expect(end('right-hand').distanceTo(v(-0.35, 1.05, 0.3))).toBeLessThan(1e-4)
    }
  })
  it('reports a pin that cannot be reached', () => {
    const c = pinHere(moving(), 'left-foot', 0, null)
    const high = writeKey(c, trackId('Hips', 'p'), 25, [0, 1.6, 0])
    expect(applyPose(rig, high, 25)).toEqual(['left-foot'])
  })
  it('lets go without a jump once anchored', () => {
    let c = pinHere(moving(), 'left-foot', 0, null)
    c = releasePin(c, c.pins[0]!.id, 40)
    const jump = (clip: Clip): number => {
      applyPose(rig, clip, 39.999)
      const a = end('left-foot')
      applyPose(rig, clip, 40)
      return a.distanceTo(end('left-foot'))
    }
    expect(jump(c)).toBeGreaterThan(0.05)
    expect(jump(anchorPin(rig, c, limb('left-foot'), c.pins[0]!, 40, rig.limbs))).toBeLessThan(1e-3)
  })
  it('eases in and out when asked', () => {
    const c = pinHere(moving(), 'left-foot', 20, 40, 5)
    const w = (f: number): number => pinWeight(c, c.pins[0]!, f)
    expect([w(14), w(20), w(39), w(46)]).toEqual([0, 1, 1, 0])
    expect(w(42)).toBeGreaterThan(w(43))
  })
  it('keeps one pin per limb at a time', () => {
    let c = pinHere(emptyClip('x', 30, 60), 'left-foot', 30, null)
    c = pinHere(c, 'left-foot', 10, null)
    c = pinHere(c, 'left-foot', 20, null)
    const spans = c.pins.map((p) => [p.start, p.end]).sort((a, b) => a[0]! - b[0]!)
    expect(spans).toEqual([[10, 20], [20, 30], [30, null]])
    expect(pinAt(c, 'left-foot', 5)).toBeUndefined()
    expect(releasePin(c, pinAt(c, 'left-foot', 10)!.id, 10).pins).toHaveLength(2)
  })
})

describe('rig detection', () => {
  const styles: Record<string, (side: 'L' | 'R') => string[]> = {
    Mixamo: (s) => { const S = s === 'L' ? 'Left' : 'Right'; return ['Arm', 'ForeArm', 'Hand', 'UpLeg', 'Leg', 'Foot'].map((p) => `mixamorig:${S}${p}`) },
    'Blender Rigify': (s) => ['upper_arm', 'forearm', 'hand', 'thigh', 'shin', 'foot'].map((p) => `DEF-${p}.${s}`),
    Unreal: (s) => ['upperarm', 'lowerarm', 'hand', 'thigh', 'calf', 'foot'].map((p) => `${p}_${s.toLowerCase()}`),
    VRoid: (s) => ['UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot'].map((p) => `J_Bip_${s}_${p}`),
    '3ds Max': (s) => ['UpperArm', 'Forearm', 'Hand', 'Thigh', 'Calf', 'Foot'].map((p) => `Bip01 ${s} ${p}`),
    'glued side': (s) => ['upper_arm', 'forearm', 'hand', 'thigh', 'shin', 'foot'].map((p) => `${p}${s}`),
    'joint names': (s) => { const S = s === 'L' ? 'left' : 'right'; return ['shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle'].map((p) => `${S}_${p}`) },
  }
  for (const [style, names] of Object.entries(styles)) {
    it(`finds both hands and feet: ${style}`, () => {
      const root = new Group()
      const make = (name: string, parent: Bone | Group, at: [number, number, number]): Bone => {
        const b = new Bone(); b.name = name; b.position.set(...at); parent.add(b); return b
      }
      const hips = make('Pelvis', root, [0, 1, 0])
      for (const side of ['L', 'R'] as const) {
        const s = side === 'L' ? 1 : -1
        const [ua, la, h, ul, ll, f] = names(side) as [string, string, string, string, string, string]
        const arm = make(ua, hips, [0.2 * s, 0.4, 0])
        make(`${ua}_twist_01`, arm, [0.1 * s, 0, 0])
        const hand = make(h, make(la, arm, [0.25 * s, 0, 0]), [0.25 * s, 0, 0])
        make(side === 'L' ? 'index_01_l' : 'index_01_r', hand, [0.08 * s, 0, 0])
        make(f, make(ll, make(ul, hips, [0.1 * s, -0.1, 0]), [0, -0.4, 0]), [0, -0.4, 0])
      }
      const r = buildRig(root)
      expect(r.limbs.map((l) => l.id).sort()).toEqual(['left-foot', 'left-hand', 'right-foot', 'right-hand'])
      expect(r.limbs.map((l) => [l.upper, l.middle, l.end].map((i) => r.nodes[i]!.label))).toContainEqual(names('L').slice(0, 3))
      expect(r.forward.z).toBeCloseTo(1, 5)
    })
  }
  it('does not mistake helper bones or fingers for hands', () => {
    expect(readName('ik_hand_l').part).toBeUndefined()
    expect(readName('mixamorig:LeftHandThumb1')).toMatchObject({ side: 'left', part: 'thumb', index: 1 })
    expect(readName('mixamorig:LeftHandMiddle2').part).toBe('middle')
    expect(readName('LeftForeArm').part).toBe('lowerArm')
  })
  it('maps the mannequin completely, including mirrored ears and fingers', () => {
    expect(rig.limbs).toHaveLength(4)
    expect([...rig.human.keys()].filter((k) => /thumb|index|middle|ring|little/.test(k))).toHaveLength(30)
    expect(rig.mirror[node('LeftEar')]).toBe(node('RightEar'))
    expect(rig.mirror[node('Head')]).toBe(node('Head'))
    expect(customLimb(rig, node('Tail3'))).toMatchObject({ upper: node('Tail1'), middle: node('Tail2') })
    expect(customLimb(rig, node('Hips'))).toBeUndefined()
  })
  it('refuses a file with nothing to animate, in plain words', () => {
    expect(() => buildRig(new Group().add(new Group()))).toThrow(/nothing to animate/)
  })
})

describe('FBX bone copies', () => {
  it('become one bone again without moving anything', () => {
    const root = new Group()
    const real = new Bone(); real.name = 'Hips'; real.position.set(0, 1, 0)
    const copies = [new Bone(), new Bone()]
    for (const c of copies) c.name = 'Hips'
    const spine = new Bone(); spine.name = 'Spine'; spine.position.set(0, 0.2, 0)
    root.add(real); real.add(copies[0]!); copies[0]!.add(copies[1]!); copies[1]!.add(spine)
    const mesh = new SkinnedMesh(); mesh.bind(new Skeleton([copies[1]!, spine], [new Matrix4(), new Matrix4()])); root.add(mesh)
    expect(mergeRepeatedBones(root)).toBe(2)
    expect(mesh.skeleton.bones).toEqual([real, spine])
    expect(real.children).toEqual([spine])
    expect(worldPos(spine).y).toBeCloseTo(1.2, 9)
  })
})

describe('poses', () => {
  it('mirrors a pose, and twice gives the original', () => {
    applyPose(rig, emptyClip('x'), 0)
    reach(rig, limb('left-hand'), v(0.3, 1.6, 0.3))
    turnInWorld(rig.nodes[node('Head')]!.object, new Quaternion().setFromAxisAngle(v(0, 1, 0), 0.5))
    const at = end('left-hand')
    mirrorPose(rig, 'swap')
    expect(end('right-hand').distanceTo(v(-at.x, at.y, at.z))).toBeLessThan(1e-4)
    mirrorPose(rig, 'swap')
    expect(end('left-hand').distanceTo(at)).toBeLessThan(1e-4)
    mirrorPose(rig, 'toRight')
    expect(end('left-hand').distanceTo(at)).toBeLessThan(1e-4)
    expect(end('right-hand').distanceTo(v(-at.x, at.y, at.z))).toBeLessThan(1e-4)
  })
  it('closes both fists toward the palm', () => {
    applyPose(rig, emptyClip('x'), 0)
    for (const side of ['left', 'right'] as const) {
      const pose = handPose(rig, side, HAND_SHAPES.Fist!)
      expect(pose.size).toBe(15)
      for (const [i, q] of pose) rig.nodes[i]!.object.quaternion.copy(q)
      rig.root.updateMatrixWorld(true)
      const S = side === 'left' ? 'Left' : 'Right'
      const tip = worldPos(rig.nodes[node(`${S}Middle3`)]!.object)
      expect(tip.y).toBeLessThan(1.375)
      expect(Math.abs(tip.x)).toBeLessThan(0.82)
    }
  })
})

describe('editing clips', () => {
  const q = trackId('Head', 'q')
  const turn = [0, 0.3, 0, Math.sqrt(1 - 0.09)]
  it('starts a later first key from the resting pose', () => {
    const c = writeKey(emptyClip('x'), q, 20, turn, [0, 0, 0, 1])
    expect(c.tracks[q]!.map((k) => k.f)).toEqual([0, 20])
  })
  it('moves, copies, pastes and deletes keys within the clip', () => {
    let c = writeKey(emptyClip('x', 30, 50), q, 20, turn, [0, 0, 0, 1])
    const moved = moveKeys(c, new Set([keyName(q, 20)]), 100)
    expect(moved.clip.tracks[q]!.map((k) => k.f)).toEqual([0, 50])
    const pasted = pasteKeys(c, copyKeys(c, new Set([keyName(q, 0), keyName(q, 20)])), 15)
    expect(pasted.clip.tracks[q]!.map((k) => k.f)).toEqual([0, 15, 20, 35])
    c = deleteKeys(c, new Set([keyName(q, 0), keyName(q, 20)]))
    expect(c.tracks[q]).toBeUndefined()
  })
  it('changes frame rate without changing timing', () => {
    const c = setFps(pinHere(writeKey(emptyClip('x', 30, 60), q, 30, turn), 'left-foot', 15, 45), 60)
    expect([c.length, c.tracks[q]![0]!.f, c.pins[0]!.start, c.pins[0]!.end]).toEqual([120, 60, 30, 90])
  })
  it('drops what no longer fits when shortened', () => {
    const c = setLength(pinHere(writeKey(emptyClip('x'), q, 50, turn, [0, 0, 0, 1]), 'left-foot', 10, 55), 30)
    expect(c.tracks[q]!.map((k) => k.f)).toEqual([0])
    expect(c.pins[0]!.end).toBeNull()
  })
})

describe('files', () => {
  // GLTFExporter uses a browser class that Node does not have.
  class Reader { result: unknown; onloadend?: () => void; async readAsArrayBuffer(b: Blob): Promise<void> { this.result = await b.arrayBuffer(); this.onloadend?.() } }
  ;(globalThis as Record<string, unknown>).FileReader ??= Reader
  const load = (data: ArrayBuffer) => new GLTFLoader().parseAsync(data, '')
  const save = async (animations: ReturnType<typeof bakeForThree>[] = []): Promise<ArrayBuffer> =>
    (await new GLTFExporter().parseAsync(rig.root, { binary: true, trs: true, animations })) as ArrayBuffer

  it('writes the animation into the original file and changes nothing else', async () => {
    const file = await save()
    const gltf = await load(file)
    rig = buildRig(gltf.scene)
    const c = pinHere(pinHere(moving(), 'left-foot', 0, null), 'right-foot', 0, null)
    const nodeOf = (o: Parameters<typeof gltf.parser.associations.get>[0]): number | undefined => gltf.parser.associations.get(o)?.nodes
    const out = injectAnimations(file, [bakeForFile(rig, c, rig.limbs, nodeOf)])
    const [a, b] = [readGlb(file), readGlb(out)]
    expect(b.json.nodes).toEqual(a.json.nodes)
    expect(Buffer.compare(Buffer.from(b.bin.slice(0, a.bin.length)), Buffer.from(a.bin))).toBe(0)

    // Play it back the way any other program would.
    const again = await load(out)
    const { AnimationMixer } = await import('three')
    const mixer = new AnimationMixer(again.scene)
    mixer.clipAction(again.animations[0]!).play()
    const foot = again.scene.getObjectByName('LeftFoot')!
    again.scene.updateMatrixWorld(true)
    const start = worldPos(foot)
    let low = 1
    for (let f = 0; f < 60; f++) {
      mixer.setTime(f / 30)
      again.scene.updateMatrixWorld(true)
      expect(worldPos(foot).distanceTo(start)).toBeLessThan(5e-4)
      low = Math.min(low, worldPos(again.scene.getObjectByName('Hips')!).y)
    }
    expect(low).toBeLessThan(0.63)
  })
  it('splits a matrix node before animating it', () => {
    const m = new Bone(); m.position.set(1, 2, 3); m.quaternion.setFromAxisAngle(v(0, 1, 0), 2.5); m.scale.set(2, 2, 2); m.updateMatrix()
    const file = writeGlb({ asset: { version: '2.0' }, nodes: [{ matrix: m.matrix.toArray() }] }, new Uint8Array(0))
    const n = readGlb(injectAnimations(file, [{ name: 'a', times: new Float32Array([0]), channels: [{ node: 0, path: 'rotation', values: new Float32Array([0, 0, 0, 1]) }] }])).json.nodes![0]!
    expect(n.matrix).toBeUndefined()
    expect(n.translation).toEqual([1, 2, 3])
    expect(new Quaternion(...(n.rotation as [number, number, number, number])).angleTo(m.quaternion)).toBeLessThan(1e-6)
  })
  it('brings an exported animation back in as an editable clip', async () => {
    const c = moving()
    const gltf = await load(await save([bakeForThree(rig, c, rig.limbs)]))
    rig = buildRig(gltf.scene, gltf.animations)
    const back = importClip(rig, gltf.animations[0]!)
    expect(back.length).toBe(60)
    applyPose(rig, back, 25)
    expect(worldPos(rig.nodes[node('Hips')]!.object).y).toBeCloseTo(0.62, 3)
  })
  it('keeps the frame rate of an animation that comes with a model', () => {
    const c = { ...moving(), fps: 60 }
    const back = importClip(rig, bakeForThree(rig, c, rig.limbs))
    expect([back.fps, back.length]).toEqual([60, c.length])
  })
  it('saves and opens a project with its model', () => {
    const c = pinHere(moving(), 'left-foot', 5, 30)
    const state = { clips: [c], active: c.id, ik: ['left-foot'], customTips: ['Tail3'], props: [] }
    const data = new Uint8Array([1, 2, 3, 4]).buffer
    const back = unpackProject(packProject(state, { name: 'cat.glb', data }))
    expect(back.state).toEqual(state)
    expect(new Uint8Array(back.model.data!)).toEqual(new Uint8Array([1, 2, 3, 4]))
    expect(() => unpackProject(new Uint8Array([9, 9]))).toThrow(/not a Neko Animation project/)
  })
  it('ignores damaged keys and pins instead of breaking', () => {
    const s = checkState({ clips: [{ length: 10, tracks: { 'A|q': [{ f: 1, v: [0, 0, 0] }, { f: 2, v: [0, 0, 0, 1], e: 'odd' }], 'A|zz': [{}] }, pins: [{ limb: 'x' }] }] })
    expect(s.clips[0]!.tracks).toEqual({ 'A|q': [{ f: 2, v: [0, 0, 0, 1], e: 'auto' }] })
    expect(s.clips[0]!.pins).toEqual([])
    expect(() => checkState({})).toThrow(/no animation/)
  })
})

describe('FBX export', () => {
  /** Reads the file back with a separate reader and gives a way to play it. */
  const read = (data: ArrayBuffer) => {
    const root = new FBXLoader().parse(data, '')
    const mixer = new AnimationMixer(root)
    const bone = (name: string) => root.getObjectByName(name)!
    const show = (take: number, seconds: number): void => {
      mixer.stopAllAction()
      const action = mixer.clipAction(root.animations[take]!)
      action.setLoop(LoopOnce, 1).clampWhenFinished = true
      action.play()
      mixer.setTime(seconds)
      root.updateMatrixWorld(true)
    }
    return { root, bone, show }
  }
  /** Where every point of the visible model is. */
  const surface = (root: import('three').Object3D): Vector3[] => {
    root.updateMatrixWorld(true)
    const out: Vector3[] = []
    root.traverse((o) => {
      const m = o as SkinnedMesh
      if (!m.isMesh) return
      m.skeleton?.update()
      for (let i = 0; i < m.geometry.getAttribute('position').count; i++) out.push(m.getVertexPosition(i, new Vector3()).applyMatrix4(m.matrixWorld))
    })
    return out
  }
  /** The largest gap from some 250 points of one surface to the nearest point of the other. */
  const farthest = (a: Vector3[], b: Vector3[]): number => {
    let worst = 0
    for (let i = 0; i < a.length; i += Math.ceil(a.length / 250)) {
      let near = Infinity
      for (const q of b) near = Math.min(near, a[i]!.distanceToSquared(q))
      worst = Math.max(worst, near)
    }
    return Math.sqrt(worst)
  }
  const model = { mesh: {} }

  it('keeps the shape, the size in centimetres, and the pinned feet', async () => {
    const clip = pinHere(pinHere(moving(), 'left-foot', 0, null), 'right-foot', 0, null)
    resetPose(rig)
    const rest = surface(rig.root).map((p) => p.multiplyScalar(100))
    const f = read(await exportFbx(rig, [clip], model))
    expect(farthest(rest, surface(f.root))).toBeLessThan(0.01)
    const feet = ['left-foot', 'right-foot'].map((id) => rig.nodes[limb(id).end]!.object.name)
    for (const frame of [0, 7, 25, 41, 60]) {
      applyPose(rig, clip, frame)
      rig.root.updateMatrixWorld(true)
      f.show(0, frame / 30)
      for (const name of [...feet, 'Hips']) expect(worldPos(f.bone(name)).distanceTo(worldPos(rig.root.getObjectByName(name)!).multiplyScalar(100))).toBeLessThan(0.01)
      expect(farthest(surface(rig.root).map((p) => p.multiplyScalar(100)), surface(f.root))).toBeLessThan(0.02)
    }
    // It compares every point of two models, which takes long on a busy computer.
  }, 30000)
  it('writes one take per animation, each with its own length', async () => {
    const f = read(await exportFbx(rig, [moving(), { ...emptyClip('squat', 24, 48) }], model))
    expect(f.root.animations.map((a) => a.name)).toEqual(['squat', 'squat_2'])
    expect(f.root.animations.map((a) => Math.round(a.duration * 1000))).toEqual([2000, 2000])
  })
  it('can leave the model out', async () => {
    const data = await exportFbx(rig, [moving()])
    const f = read(data)
    const kinds = { bones: 0, meshes: 0 }
    f.root.traverse((o) => { if ((o as Bone).isBone) kinds.bones++; if ((o as Mesh).isMesh) kinds.meshes++ })
    expect(kinds).toEqual({ bones: rig.nodes.length, meshes: 0 })
    f.show(0, 25 / 30)
    expect(worldPos(f.bone('Hips')).y).toBeCloseTo(62, 2)
    expect(data.byteLength).toBeLessThan((await exportFbx(rig, [moving()], model)).byteLength)
  })
  it('turns smoothly through a full circle', async () => {
    let clip = emptyClip('spin', 30, 40)
    for (let k = 0; k <= 8; k++) clip = writeKey(clip, trackId('Hips', 'q'), k * 5, new Quaternion().setFromAxisAngle(v(0.3, 1, 0.2).normalize(), (k * Math.PI) / 4).toArray(), [0, 0, 0, 1])
    const f = read(await exportFbx(rig, [clip]))
    for (let frame = 0; frame <= 40; frame++) {
      applyPose(rig, clip, frame)
      f.show(0, frame / 30)
      expect(worldRot(f.bone('Hips')).angleTo(worldRot(rig.nodes[node('Hips')]!.object))).toBeLessThan(1e-3)
    }
  })
  it('keeps face shapes, their animation, and a hat that hangs from a bone', async () => {
    const root = makeMannequin()
    let face: SkinnedMesh | undefined
    root.traverse((o) => { if ((o as SkinnedMesh).isSkinnedMesh) face ??= o as SkinnedMesh })
    const g = (face!.geometry = face!.geometry.clone())
    const n = g.getAttribute('position').count
    g.morphAttributes.position = [new Float32BufferAttribute(new Float32Array(n * 3).map((_, i) => (i < 30 && i % 3 === 1 ? 0.05 : 0)), 3)]
    g.morphTargetsRelative = true
    face!.updateMorphTargets()
    face!.morphTargetDictionary = { smile: 0 }
    const hat = new Mesh(new BoxGeometry(0.1, 0.1, 0.1))
    hat.name = 'Hat'
    // Two materials that happen to share a name have to stay two.
    hat.material = [new MeshBasicMaterial({ name: 'Cloth', color: 'red' }), new MeshBasicMaterial({ name: 'Cloth', color: 'blue' })]
    hat.position.y = 0.3
    root.getObjectByName('Head')!.add(hat)
    rig = buildRig(root)
    let clip = writeKey(moving(), trackId('smile', 'w'), 0, [0])
    clip = writeKey(clip, trackId('smile', 'w'), 30, [1])
    const f = read(await exportFbx(rig, [clip], model))
    f.show(0, 1)
    applyPose(rig, clip, 30)
    root.updateMatrixWorld(true)
    let got: number | undefined
    f.root.traverse((o) => { const at = (o as Mesh).morphTargetDictionary?.smile; if (at !== undefined) got = (o as Mesh).morphTargetInfluences![at] })
    expect(got).toBeCloseTo(1, 4)
    const cloth = (f.bone('Hat') as Mesh).material as MeshBasicMaterial[]
    expect(cloth.map((m) => [m.name, m.color.getHexString()])).toEqual([['Cloth', 'ff0000'], ['Cloth_2', '0000ff']])
    expect(worldPos(f.bone('Hat')).distanceTo(worldPos(hat).multiplyScalar(100))).toBeLessThan(0.01)
    expect(farthest(surface(root).map((p) => p.multiplyScalar(100)), surface(f.root))).toBeLessThan(0.02)
  })
})

/** The same body built by someone else: other names, other bone axes, 0.6 times the size in centimetres, facing sideways, arms down. */
function stranger(): Rig {
  const from = buildRig(makeMannequin())
  const down = (name: string, z: number): void => turnInWorld(from.nodes[from.byKey.get(name)!]!.object, new Quaternion().setFromAxisAngle(v(0, 0, 1), z))
  for (const side of ['left', 'right'] as const) down(from.nodes[from.human.get(`${side}:upperArm`)!]!.key, side === 'left' ? -0.8 : 0.8)
  from.root.updateMatrixWorld(true)
  const biped: Record<string, string> = { hips: 'Pelvis', neck: 'Neck', head: 'Head', shoulder: 'Clavicle', upperArm: 'UpperArm', lowerArm: 'Forearm', hand: 'Hand', upperLeg: 'Thigh', lowerLeg: 'Calf', foot: 'Foot', toes: 'Toe0' }
  const names = new Map([...from.human].map(([slot, i]) => {
    const [side, part] = slot.split(':') as [string, string]
    const finger = /^(thumb|index|middle|ring|little)(\d)$/.exec(part)
    const word = finger ? `Finger${['thumb', 'index', 'middle', 'ring', 'little'].indexOf(finger[1]!)}${finger[2] === '1' ? '' : Number(finger[2]) - 1}` : /^spine/.test(part) ? `Spine${part.slice(5) === '1' ? '' : part.slice(5)}` : biped[part]!
    return [i, `Bip001 ${side === 'center' ? '' : side === 'left' ? 'L ' : 'R '}${word}`]
  }))
  const yaw = new Quaternion().setFromAxisAngle(v(0, 1, 0), Math.PI / 2)
  const root = new Group()
  const bones = from.nodes.map((n, i) => {
    const b = new Bone()
    b.name = names.get(i) ?? n.label
    ;(n.parent < 0 ? root : made[n.parent]!).add(b)
    made.push(b)
    b.position.copy(b.parent!.worldToLocal(worldPos(n.object).applyQuaternion(yaw).multiplyScalar(60)))
    b.updateMatrixWorld(true)
    const own = new Quaternion().setFromAxisAngle(v(Math.sin(i), Math.cos(i * 2), 0.5).normalize(), i)
    b.quaternion.copy(b.parent!.getWorldQuaternion(new Quaternion()).invert().multiply(own))
    b.updateMatrixWorld(true)
    return b
  })
  expect(bones.length).toBe(from.nodes.length)
  return buildRig(root)
}
const made: Bone[] = []
beforeEach(() => { made.length = 0 })

describe('animations from other files', () => {
  /** Squat with held feet, one hand forward, fingers closed. */
  const busy = (): Clip => {
    let c = pinHere(pinHere(moving(), 'left-foot', 0, null), 'right-foot', 0, null)
    applyPose(rig, c, 25)
    reach(rig, limb('right-hand'), v(-0.2, 1.1, 0.45))
    c = keyLimb(rig, c, limb('right-hand'), 25)
    for (const [i, q] of handPose(rig, 'right', HAND_SHAPES.Fist!)) c = writeKey(c, trackId(rig.nodes[i]!.key, 'q'), 30, q.toArray(), rig.nodes[i]!.rest.q.toArray())
    return c
  }
  const joints = (r: Rig): Map<string, Vector3> => new Map([...r.human].map(([slot, i]) => [slot, worldPos(r.nodes[i]!.object)]))

  it('reads the numbered fingers of 3ds Max', () => {
    expect(['Bip001 L Finger0', 'Bip001_L_Finger01', 'Bip001 R Finger42', 'Bip001_R_Toe0'].map((n) => { const { side, part } = readName(n); return `${side} ${part}` })).toEqual(['left thumb', 'left thumb', 'right little', 'right toes'])
  })
  it('gives the same motion on the same skeleton', () => {
    const c = busy()
    const three = bakeForThree(rig, c, rig.limbs)
    const back = retarget(rig, three, buildRig(makeMannequin())).clip
    for (const f of [0, 13, 25, 44, 60]) {
      applyPose(rig, c, f)
      const want = joints(rig)
      applyPose(rig, back, f)
      for (const [slot, p] of joints(rig)) expect(p.distanceTo(want.get(slot)!), `${slot} at ${f}`).toBeLessThan(1e-3)
    }
  })
  it('gives the same motion on a skeleton with other names, axes, size, facing and resting arms', () => {
    const c = busy()
    const other = stranger()
    expect(other.human.size).toBe(rig.human.size)
    const rest = findRest(other, false)
    expect(rest.good).toBe(true)
    const { clip } = retarget(rig, bakeForThree(rig, c, rig.limbs), other, { toRest: rest.rest })
    const yaw = new Quaternion().setFromAxisAngle(v(0, 1, 0), Math.PI / 2)
    for (const f of [0, 13, 25, 44, 60]) {
      applyPose(rig, c, f)
      applyPose(other, clip, f)
      const now = joints(other)
      for (const [slot, p] of joints(rig)) expect(now.get(slot)!.divideScalar(60).distanceTo(p.applyQuaternion(yaw)), `${slot} at ${f}`).toBeLessThan(2e-3)
    }
    // And back again.
    const back = retarget(other, bakeForThree(other, clip, other.limbs), rig).clip
    applyPose(rig, c, 25)
    const want = joints(rig)
    applyPose(rig, back, 25)
    for (const [slot, p] of joints(rig)) expect(p.distanceTo(want.get(slot)!), slot).toBeLessThan(2e-3)
  })
  it('keeps standing feet standing when the legs are shorter', () => {
    const root = makeMannequin()
    for (const n of ['LeftLeg', 'RightLeg', 'LeftFoot', 'RightFoot']) root.getObjectByName(n)?.position.multiplyScalar(0.6)
    const short = buildRig(root)
    const { clip } = retarget(rig, bakeForThree(rig, busy(), rig.limbs), short)
    const foot = short.nodes[short.human.get('left:foot')!]!.object
    applyPose(short, clip, 0)
    const start = worldPos(foot)
    for (let f = 0; f <= 60; f += 5) {
      applyPose(short, clip, f)
      expect(worldPos(foot).distanceTo(start)).toBeLessThan(2e-3)
    }
  })
  it('knows a pose from a move, and borrows a resting pose from the same bones', () => {
    const c = busy()
    applyPose(rig, c, 25)
    const caught = buildRig(rig.root)
    expect(findRest(caught, false).good).toBe(false)
    // The skin still knows how the body was built.
    expect(findRest(caught, true).good).toBe(true)
    const own = buildRig(makeMannequin())
    const lent = borrowRest(caught, own, findRest(own, false).rest)!
    expect(lent.p[node('LeftHand')]!.distanceTo(own.nodes[node('LeftHand')]!.restWorldP)).toBeLessThan(1e-9)
    expect(borrowRest(caught, stranger(), findRest(own, false).rest)).toBeUndefined()
  })
  it('keeps the travel of a top node, also in files that were made with Z up', () => {
    for (const zUp of [false, true]) {
      // What the FBX loader hands over: the "root" node itself, turned upright when the file is Z-up.
      const body = makeMannequin()
      const top = new Group().add(body)
      top.name = 'root'
      if (zUp) { body.rotation.x = Math.PI / 2; top.rotation.set(-Math.PI / 2, 0, 0) }
      const go = zUp ? [0, -2, 0.5] : [0, 0.5, 2]
      const take = new AnimationClip('go', 1, [new VectorKeyframeTrack('root.position', [0, 1], [0, 0, 0, ...go]), new QuaternionKeyframeTrack('root.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])])
      const from = buildRig(keepTopMotion(top, [take]), [take])
      const { clip } = retarget(from, take, rig)
      const hips = rig.nodes[rig.human.get('center:hips')!]!.object
      applyPose(rig, clip, 0)
      const start = worldPos(hips)
      applyPose(rig, clip, 30)
      expect(worldPos(hips).sub(start).distanceTo(v(0, 0.5, 2)), `Z up: ${zUp}`).toBeLessThan(1e-3)
      expect(v(0, 1, 0).applyQuaternion(worldRot(hips)).y).toBeGreaterThan(0.99)
    }
    const still = makeMannequin()
    expect(keepTopMotion(still, [])).toBe(still)
  })
  it('says so when nothing matches', () => {
    const box = new Group(); const b = new Bone(); b.name = 'lid'; box.add(b)
    const other = buildRig(box)
    expect(() => retarget(other, bakeForThree(other, writeKey(emptyClip('a'), 'lid|q', 5, [0, 1, 0, 0]), []), rig)).toThrow(/match this character/)
  })
})

describe('props', () => {
  const sword = (bone: string): Prop => ({ id: 'p', name: 'Sword', bone, source: 'sword', at: [0, 0, 0], turn: [0, 0, 0], size: 1 })
  it('sits in the closed hand with the blade out past the thumb', () => {
    for (const side of ['left', 'right'] as const) {
      const hand = rig.human.get(`${side}:hand`)!
      const o = makeSword()
      placeProp(rig, sword(rig.nodes[hand]!.key), o, 1)
      const up = v(0, 1, 0).transformDirection(o.matrixWorld)
      const at = (part: string): Vector3 => rig.nodes[rig.human.get(`${side}:${part}` as 'left:index1')!]!.restWorldP
      expect(up.dot(at('index1').clone().sub(at('little1')).normalize())).toBeGreaterThan(0.95)
      expect(worldPos(o).distanceTo(at('middle1'))).toBeLessThan(0.06)
      expect(new Vector3().setFromMatrixScale(o.matrixWorld).x).toBeCloseTo(1, 6)
      expect(seat(rig, hand).hand).toBe(true)
      expect(seat(rig, hand).matrix.determinant()).toBeCloseTo(1, 6)
    }
  })
  it('keeps its real size on a model measured in centimetres', () => {
    const other = stranger()
    const o = makeSword()
    placeProp(other, sword(other.nodes[other.human.get('right:hand')!]!.key), o, 100)
    const long = new Box3().setFromObject(o, true).getSize(v(0, 0, 0)).length()
    expect(long).toBeGreaterThan(100)
    expect(long).toBeLessThan(115)
  })
  it('stands a model up by its blade, whichever way it was made', () => {
    const m = new Mesh(new BoxGeometry(1, 0.02, 0.08)); m.position.x = -0.35
    const box = new Box3().setFromObject(standUp(m), true)
    expect(box.max.y).toBeCloseTo(0.85, 5)
    expect(box.min.y).toBeCloseTo(-0.15, 5)
    expect(box.max.z - box.min.z).toBeCloseTo(0.08, 5)
  })
  it('goes into the model file without changing the rest of it', async () => {
    const save = async (o: Group | Mesh): Promise<ArrayBuffer> => (await new GLTFExporter().parseAsync(o, { binary: true, trs: true })) as ArrayBuffer
    const file = await save(makeMannequin())
    const before = readGlb(file)
    const hand = before.json.nodes!.findIndex((n) => (n as { name?: string }).name === 'RightHand')
    const out = attachGlb(file, await save(makeSword()), hand)
    const after = readGlb(out)
    expect(after.bin.subarray(0, before.bin.length)).toEqual(before.bin)
    expect(after.json.nodes!.length).toBeGreaterThan(before.json.nodes!.length)
    const { scene } = await new GLTFLoader().parseAsync(out, '')
    const blade = scene.getObjectByName('Blade') as Mesh
    expect(scene.getObjectByName('RightHand')!.getObjectByName('Sword')).toBeDefined()
    expect((blade.material as { name: string }).name).toBe('Sword steel')
    expect(blade.geometry.getAttribute('position').count).toBe((makeSword().getObjectByName('Blade') as Mesh).geometry.getAttribute('position').count)
  })
  it('is saved with the project, and only while it is used', () => {
    const c = emptyClip('a')
    const p = { ...sword('RightHand'), source: 'axe.glb', name: 'axe' }
    const files = new Map([['axe.glb', new Uint8Array([7, 8]).buffer], ['old.glb', new Uint8Array([1]).buffer]])
    const back = unpackProject(packProject({ clips: [c], active: c.id, ik: [], customTips: [], props: [p] }, { name: 'Mannequin' }, files))
    expect(back.state.props).toEqual([p])
    expect([...back.files.keys()]).toEqual(['axe.glb'])
    // A project from before there were props.
    expect(checkState({ clips: [c] }).props).toEqual([])
  })
})

describe('fingers', () => {
  it('reads back the shape a hand was given, on both sides', () => {
    for (const side of ['left', 'right'] as const) {
      const shape = { thumb: { bend: [0.2, 0.5, 0.3], spread: 0.4 }, index: { bend: [1, 0.4, 0.8], spread: -0.3 }, middle: { bend: [0, 0, 0], spread: 0.5 }, ring: { bend: [0.6, 1, 0], spread: 1 }, little: { bend: [-0.1, 0.2, 0.3], spread: -1 } }
      for (const [i, q] of handPose(rig, side, shape)) rig.nodes[i]!.object.quaternion.copy(q)
      const back = readHand(rig, side)
      for (const [f, p] of Object.entries(shape)) {
        const got = back[f as 'index']
        p.bend.forEach((v, k) => expect(got.bend[k]).toBeCloseTo(v, 2))
        expect(got.spread).toBeCloseTo(p.spread, 2)
      }
    }
  })
  it('spreads fingers apart and leaves the ones it was not told about alone', () => {
    const tip = (f: string): Vector3 => worldPos(rig.nodes[rig.human.get(`left:${f}3` as 'left:index3')!]!.object)
    const gap = (): number => tip('index').distanceTo(tip('little'))
    const before = gap()
    const pose = handPose(rig, 'left', HAND_SHAPES.Wide!)
    for (const [i, q] of pose) rig.nodes[i]!.object.quaternion.copy(q)
    rig.root.updateMatrixWorld(true)
    expect(gap()).toBeGreaterThan(before * 1.15)
    expect(handPose(rig, 'left', { index: 1 }).size).toBe(3)
  })
  it('turns a hand so its fingers point up and its palm faces inwards', () => {
    const i = rig.human.get('left:hand')!
    setWorldRot(rig.nodes[i]!.object, aimHand(rig, 'left', v(0, 1, 0), v(-1, 0, 0))!)
    const at = (n: string): Vector3 => worldPos(rig.nodes[rig.human.get(n as 'left:hand')!]!.object)
    expect(at('left:middle1').sub(at('left:hand')).normalize().y).toBeGreaterThan(0.97)
    // Closing the fist brings the fingertips to the palm's side.
    for (const [k, q] of handPose(rig, 'left', HAND_SHAPES.Fist!)) rig.nodes[k]!.object.quaternion.copy(q)
    rig.root.updateMatrixWorld(true)
    expect(at('left:middle3').x).toBeLessThan(at('left:middle1').x - 0.01)
  })
})

describe('poses from the coloured skeleton', () => {
  const front: Fit = { view: 0, scale: 700, x: 512, y: 1400 }
  /** Two feet on the ground, arms bent, head turned: something no resting pose looks like. */
  const strike = (): void => {
    const turn = (n: string, axis: Vector3, a: number): void => turnInWorld(rig.nodes[rig.human.get(n as 'center:head')!]!.object, new Quaternion().setFromAxisAngle(axis, a))
    turn('center:spine1', v(0, 0, 1), 0.15)
    turn('center:head', v(0, 1, 0), 0.5)
    reach(rig, limb('left-hand'), v(0.35, 1.45, 0.2))
    reach(rig, limb('right-hand'), v(-0.45, 0.95, 0.1))
    reach(rig, limb('left-foot'), v(0.32, 0.095, 0), worldRot(rig.nodes[limb('left-foot').end]!.object))
  }
  const seen = (fit: Fit): ReturnType<typeof skeletonOf> => skeletonOf(rig, projector(rig, fit))

  it('gets the pose back from its points, and hands that touch still touch', () => {
    strike()
    const [s, marks] = [seen(front), bodyMarks(rig)]
    resetPose(rig)
    rig.root.updateMatrixWorld(true)
    const r = solvePose(rig, s, { centre: 512 })
    for (const n of POINTS) expect(r.off[n]! / r.fit.scale, n).toBeLessThan(0.035)
    const now = bodyMarks(rig)
    for (const n of ['left_wrist', 'right_wrist', 'left_ankle', 'right_ankle'] as const) expect(now[n]!.distanceTo(marks[n]!), n).toBeLessThan(0.09)
    expect(now.nose!.x - now.neck!.x).toBeGreaterThan(0.03)
    expect(r.fit.scale / 700).toBeCloseTo(1, 1)
  })
  it('knows a side view and a back view', () => {
    for (const view of [90, 180]) {
      strike()
      const [s, hips] = [seen({ ...front, view }), worldRot(rig.nodes[rig.human.get('center:hips')!]!.object)]
      resetPose(rig)
      rig.root.updateMatrixWorld(true)
      solvePose(rig, s, { view, facing: 0, centre: 512 })
      expect(worldRot(rig.nodes[rig.human.get('center:hips')!]!.object).angleTo(hips)).toBeLessThan(0.2)
    }
    strike()
    // The same picture without being told: from behind, left is on the left.
    const r = solvePose(rig, seen({ ...front, view: 180 }), { centre: 512 })
    expect(Math.abs(r.facing)).toBeCloseTo(180, 0)
  })
  it('jumps when the floor is known, and says what is missing', () => {
    const body = Object.fromEntries(Object.entries(seen(front).body).map(([n, p]) => [n, [p[0], p[1] - 210] as Point]))
    solvePose(rig, { body, hands: {} }, { scale: 700, floor: 1400, centre: 512 })
    expect(end('left-foot').y).toBeCloseTo(0.095 + 0.3, 1)
    expect(() => solvePose(rig, { body: { nose: [1, 1] }, hands: {} })).toThrow(/shoulders/)
  })
  it('goes through JSON, with 18 or 25 points, in pixels or parts', () => {
    const [s, size] = [seen(front), { width: 1024, height: 1536 }]
    const back = fromJson(toJson(s, size)).skeleton
    for (const n of POINTS) expect(back.body[n]![1]).toBeCloseTo(s.body[n]![1], 1)
    expect(back.hands.left).toHaveLength(21)
    const raw = JSON.parse(toJson(s, size)) as { people: { pose_keypoints_2d: number[]; hand_left_keypoints_2d: number[]; hand_right_keypoints_2d: number[] }[] }
    const p = raw.people[0]!
    const parts = p.pose_keypoints_2d.map((x, k) => (k % 3 === 0 ? x / 1024 : k % 3 === 1 ? x / 1536 : x))
    const long = [...parts.slice(0, 24), 0.5, 0.5, 1, ...parts.slice(24), ...Array.from({ length: 18 }, () => 0)]
    const half = fromJson(JSON.stringify({ ...raw, people: [{ pose_keypoints_2d: long }] }), { width: 512, height: 768 }).skeleton
    expect(half.body.left_ankle![1]).toBeCloseTo(s.body.left_ankle![1] / 2, 1)
    expect(() => fromJson('{"people":[]}')).toThrow(/no person/)
  })
  it('finds the dots in a picture of a skeleton', () => {
    const size = { width: 300, height: 400 }
    const data = new Uint8ClampedArray(size.width * size.height * 4)
    COLORS.forEach((c, k) => {
      const [cx, cy] = [20 + (k % 6) * 45, 40 + Math.floor(k / 6) * 90]
      for (let y = -5; y <= 5; y++) for (let x = -5; x <= 5; x++) if (x * x + y * y <= 25) data.set([...c, 255], ((cy + y) * size.width + cx + x) * 4)
    })
    const { body } = fromPixels(data, size)
    expect(Object.keys(body)).toHaveLength(18)
    expect(body['left_ear' as PointName]).toEqual([245.5, 220.5])
    expect(() => fromPixels(new Uint8ClampedArray(400), { width: 10, height: 10 })).toThrow(/No coloured skeleton/)
  })
})
