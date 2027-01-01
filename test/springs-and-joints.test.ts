// Springs and joint limits together: what swings stops where its joint stops, and the keys stay as they are.
import { AnimationMixer, Quaternion, Vector3, type AnimationClip, type Object3D, type WebGLRenderer } from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { beforeAll, describe, expect, it } from 'vitest'
import { Editor } from '../src/app/editor'
import { emptyClip } from '../src/core/clip'
import { turnInWorld, worldPos, worldRot } from '../src/core/ik'
import { Limits } from '../src/core/limits'
import { makeMachine, machineState } from '../src/core/machine'
import { makeMannequin } from '../src/core/mannequin'
import { applyPose, resetPose } from '../src/core/pose'
import { buildRig, type Rig } from '../src/core/rig'
import { PRESETS, type Motion, type Spring } from '../src/core/springs'
import { swing, type Clamp } from '../src/core/swing'
import type { Clip } from '../src/core/types'
import { stranger } from './rigs'

beforeAll(() => {
  // The exporter of three.js reads its own Blob with this, and Node has none.
  class Reader {
    result: ArrayBuffer | undefined
    onloadend: (() => void) | undefined
    readAsArrayBuffer(b: Blob): void { void b.arrayBuffer().then((r) => { this.result = r; this.onloadend?.() }) }
  }
  Object.assign(globalThis, { FileReader: (globalThis as { FileReader?: unknown }).FileReader ?? Reader })
})

const DEG = Math.PI / 180
const smooth = (t: number): number => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u) }
const lively = (node: string, o: Partial<Spring> = {}): Spring => ({ id: node, node, kind: 'turn', speed: 3, bounce: 0.9, amount: 1, chain: false, ...o })
const key = (rig: Rig, slot: 'left:lowerLeg' | 'center:spine1' | 'center:spine2'): string => rig.nodes[rig.human.get(slot)!]!.key

/** A knee that is bent by this many degrees more than it was built, whatever the axes of its bone. Minus is backwards. */
function kick(rig: Rig, seconds: number, bend: (t: number) => number, loop = false): Clip {
  const o = rig.nodes[rig.human.get('left:lowerLeg')!]!.object
  const [fps, length] = [60, Math.round(seconds * 60)]
  const track = Array.from({ length: length + 1 }, (_, f) => {
    resetPose(rig)
    rig.root.updateMatrixWorld(true)
    turnInWorld(o, new Quaternion().setFromAxisAngle(rig.leftward, bend(f / fps) * DEG))
    return { f, v: o.quaternion.toArray(), e: 'linear' as const }
  })
  return { ...emptyClip('Kick', fps, length), loop, tracks: { [`${key(rig, 'left:lowerLeg')}|q`]: track } }
}
/** How far the left knee is bent, worked out from where the joints are. */
function knee(rig: Rig): number {
  const at = (slot: 'left:upperLeg' | 'left:lowerLeg' | 'left:foot'): Vector3 => worldPos(rig.nodes[rig.human.get(slot)!]!.object)
  const thigh = at('left:lowerLeg').sub(at('left:upperLeg')).normalize()
  const shin = at('left:foot').sub(at('left:lowerLeg')).normalize()
  return Math.atan2(-shin.dot(rig.forward), shin.dot(thigh)) / DEG
}
const bends = (rig: Rig, clip: Clip, motion: Motion | undefined): number[] => Array.from({ length: clip.length + 1 }, (_, f) => { applyPose(rig, clip, f, { springs: motion }); return knee(rig) })
const limits = (rig: Rig): Clamp => new Limits(rig).swings
const WILD = { kind: 'turn', speed: 3, bounce: 0.9, amount: 2, chain: true } as const
/** Random numbers that are always the same for the same start. */
function dice(n: number): () => number {
  let seed = n * 7919 + 1
  const roll = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  for (let k = 0; k < 5; k++) roll()
  return roll
}
const pick = <T>(random: () => number, from: readonly T[]): T => from[Math.floor(random() * from.length)]!
/** A joint turned anywhere, up to so many degrees from rest, and into its range when there is one given. */
function anyPose(rig: Rig, i: number, random: () => number, most: number, clamp?: Clamp): number[] {
  const { q, p } = rig.nodes[i]!.rest
  const out = q.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize(), random() * most * DEG))
  clamp?.(i, 'turn')?.(out, p.clone())
  return out.toArray()
}
/** How far each joint of a swing turns from one frame to the next. Without a swing it is the keys alone. */
function turns(rig: Rig, clip: Clip, nodes: readonly number[], springs?: Motion): number[][] {
  const was: Quaternion[] = []
  const out = nodes.map((): number[] => [])
  for (let f = 0; f <= clip.length; f++) {
    applyPose(rig, clip, f, { springs })
    nodes.forEach((i, k) => { const q = rig.nodes[i]!.object.quaternion.clone(); if (f) out[k]!.push(q.angleTo(was[k]!) / DEG); was[k] = q })
  }
  return out
}
/** The frames on which a joint turns clearly faster than its keys and its free swing ever do around then. */
function tooFast(rig: Rig, clip: Clip, held: Motion, free: Motion): string[] {
  const nodes = held.pieces.map((p) => p.node)
  const [h, u, k] = [turns(rig, clip, nodes, held), turns(rig, clip, nodes, free), turns(rig, clip, nodes)]
  return h.flatMap((row, j) => row.flatMap((x, f) => {
    const most = Math.max(...[u, k].flatMap((t) => t[j]!.slice(Math.max(0, f - 2), f + 3)))
    return x > most * 1.2 + 10 ? [`${rig.nodes[nodes[j]!]!.label} turns ${x.toFixed(0)} on frame ${f + 1}, at most ${most.toFixed(0)} without limits`] : []
  }))
}
/** How much further outside its range a joint is shown than its keys have been so far, in degrees. */
function outside(rig: Rig, clip: Clip, motion: Motion, clamp: Clamp): number {
  let most = 0
  for (const p of motion.pieces) {
    const o = rig.nodes[p.node]!.object
    const now = (springs?: Motion): number => (applyPose(rig, clip, f, { springs }), ((q) => (clamp(p.node, 'turn')?.(q, o.position.clone()) ? q.angleTo(o.quaternion) / DEG : 0))(o.quaternion.clone()))
    let [f, keys] = [0, 0]
    for (; f <= clip.length; f++) { keys = Math.max(keys, now()); most = Math.max(most, now(motion) - keys) }
  }
  return most
}
/** What counts as straight is a little different for every rig, because thigh and shin are not built in one line. */
const STRAIGHT = -2

describe('springs and joint limits together', () => {
  it('a springy knee never bends backwards, and still rests exactly on its key', () => {
    for (const make of [() => buildRig(makeMannequin()), stranger]) {
      const rig = make()
      const clip = kick(rig, 8, (t) => 100 - 95 * smooth((t - 0.2) / 0.1))
      const springs = [lively(key(rig, 'left:lowerLeg'))]
      const [keys, free, held] = [undefined, swing(rig, clip, springs), swing(rig, clip, springs, [], limits(rig))].map((m) => bends(rig, clip, m))
      expect(Math.min(...free!)).toBeLessThan(-40)
      expect(Math.min(...held!)).toBeGreaterThan(STRAIGHT)
      // It swings all the same, comes off the stop again, and ends where it was put.
      expect(Math.max(...held!.slice(20).map((x, f) => x - keys![f + 20]!))).toBeGreaterThan(3)
      expect(Math.abs(held!.at(-1)! - keys!.at(-1)!)).toBeLessThan(0.1)
    }
  })

  it('never corrects the keys: a knee that is broken on purpose rests where it was put, and swings no further out', () => {
    const rig = buildRig(makeMannequin())
    const clip = kick(rig, 6, (t) => 60 - 85 * smooth((t - 0.2) / 0.1))
    const springs = [lively(key(rig, 'left:lowerLeg'))]
    const [keys, free, held] = [undefined, swing(rig, clip, springs), swing(rig, clip, springs, [], limits(rig))].map((m) => bends(rig, clip, m))
    const put = keys!.at(-1)!
    expect(put).toBeLessThan(-20)
    expect(Math.min(...free!)).toBeLessThan(put - 35)
    expect(Math.min(...held!)).toBeGreaterThan(put - 0.1)
    expect(held!.at(-1)!).toBeCloseTo(put, 3)
    // Nothing stops it at the edge on its first way there.
    const there = free!.findIndex((x) => x < put)
    expect(free![there - 1]!).toBeGreaterThan(put)
    for (let f = 0; f < there; f++) expect(held![f]!).toBeCloseTo(free![f]!, 6)
    // On the way out it goes from the one rule to the other without a jump.
    const jump = (x: readonly number[]): number => Math.max(...x.slice(1).map((b, f) => Math.abs(b - x[f]!)))
    expect(jump(held!)).toBeLessThan(jump(free!) + 0.5)
  })

  it('a loop that runs into its stop on every lap still meets at the seam', () => {
    const rig = buildRig(makeMannequin())
    // The last two bounce off it differently on every lap, for ever.
    for (const [size, o] of [[28, { speed: 1.5 }], [38, { speed: 0.9 }], [38, { speed: 1.2, bounce: 1 }]] as const) {
      const clip = kick(rig, 1, (t) => size + 2 - size * Math.cos(2 * Math.PI * t), true)
      const springs = [lively(key(rig, 'left:lowerLeg'), o)]
      const x = bends(rig, clip, swing(rig, clip, springs, [], limits(rig)))
      expect(Math.min(...bends(rig, clip, swing(rig, clip, springs)))).toBeLessThan(-10)
      expect(Math.min(...x)).toBeGreaterThan(STRAIGHT)
      expect(x.at(-1)!).toBeCloseTo(x[0]!, 2)
      const pace = x.slice(1).map((b, f) => b - x[f]!)
      const change = Math.max(...pace.slice(1).map((b, f) => Math.abs(b - pace[f]!)))
      expect(Math.abs(pace[0]! - pace.at(-1)!)).toBeLessThan(Math.max(0.5, change * 0.6))
    }
  })

  it('an arm that hits its stop takes the hand along, and no joint ever jumps', () => {
    const rig = buildRig(makeMannequin())
    const clamp = limits(rig)
    const arm = rig.nodes[rig.human.get('left:upperArm')!]!
    const fling = (axis: Vector3, angle: number): Clip => {
      const track = Array.from({ length: 91 }, (_, f) => {
        resetPose(rig)
        rig.root.updateMatrixWorld(true)
        turnInWorld(arm.object, new Quaternion().setFromAxisAngle(axis, angle * DEG * smooth((f / 60 - 0.2) / 0.15)))
        return { f, v: arm.object.quaternion.toArray(), e: 'linear' as const }
      })
      return { ...emptyClip('Fling', 60, 90), loop: false, tracks: { [`${arm.key}|q`]: track } }
    }
    let further = 0
    for (const [slot, axis, angle, shape] of [
      ['upperArm', rig.forward, 150, PRESETS.Antenna!], ['upperArm', rig.forward, -150, PRESETS.Tail!], ['upperArm', rig.leftward, 150, PRESETS.Tail!],
      ['lowerArm', rig.forward, 150, PRESETS.Tail!], ['lowerArm', rig.forward, -90, PRESETS.Antenna!], ['upperArm', rig.forward, 90, WILD], ['upperArm', rig.leftward, 150, WILD],
    ] as const) {
      const clip = fling(axis, angle)
      const springs = [{ id: 'a', node: rig.nodes[rig.human.get(`left:${slot}`)!]!.key, ...shape }]
      const [free, held] = [swing(rig, clip, springs)!, swing(rig, clip, springs, [], clamp)!]
      expect(tooFast(rig, clip, held, free), `${slot} flung ${angle}, ${JSON.stringify(shape)}`).toEqual([])
      // Turned more than half round, it goes on counting: 190 degrees do not become -170.
      for (const { x } of held.pieces) for (let f = 3; f < x.length; f += 3) expect(Math.hypot(x[f]! - x[f - 3]!, x[f + 1]! - x[f - 2]!, x[f + 2]! - x[f - 1]!)).toBeLessThan(Math.PI)
      further += held.pieces.filter((p) => p.x.some((_, k) => k % 3 === 0 && Math.hypot(p.x[k]!, p.x[k + 1]!, p.x[k + 2]!) > Math.PI)).length
    }
    expect(further).toBeGreaterThan(0)
  })

  it('always comes back to its key, also to one that no joint can reach', () => {
    const rig = buildRig(makeMannequin())
    const clamp = limits(rig)
    const slots = ['center:spine1', 'center:spine2', 'center:neck', 'center:head', 'left:shoulder', 'left:upperArm', 'left:lowerArm', 'left:hand', 'left:upperLeg', 'left:lowerLeg', 'left:foot', 'left:toes', 'left:thumb2'] as const
    // One joint is thrown from one pose to another. The last two could be thrown to and fro between key and range for ever.
    for (const n of [...Array.from({ length: 36 }, (_, k) => k), 361, 551]) {
      const possible = n % 2 === 0
      const random = dice(n)
      const shape = pick(random, [PRESETS.Turret!, PRESETS.Soft!, PRESETS.Tail!, { ...WILD, amount: 1, chain: false }, WILD])
      const i = rig.human.get(pick(random, slots))!
      const poses = [0, 0].map(() => anyPose(rig, i, random, possible ? 120 : 180, possible ? clamp : undefined))
      const { key: node, label } = rig.nodes[i]!
      const clip: Clip = { ...emptyClip('Throw', 60, 480), loop: false, tracks: { [`${node}|q`]: [0, 12, 22].map((f) => ({ f, v: poses[f === 22 ? 1 : 0]!, e: 'linear' as const })) } }
      const springs = [{ id: 'a', node, ...shape }]
      const [free, held] = [swing(rig, clip, springs)!, swing(rig, clip, springs, [], clamp)!]
      const name = `${n}: ${label}, ${possible ? 'possible' : 'impossible'} keys, ${JSON.stringify(shape)}`
      // What the wildest spring still swings after eight seconds, it swings without limits too.
      const end = (m: Motion): number => Math.max(...m.pieces.map((p) => Math.hypot(...p.x.slice(-3)))) / DEG
      expect(end(held), name).toBeLessThan(end(free) + 0.5)
      expect(tooFast(rig, { ...clip, length: 90 }, held, free), name).toEqual([])
      if (possible) expect(outside(rig, { ...clip, length: 90 }, held, clamp), name).toBeLessThan(0.01)
    }
  }, 40000)

  it('no joint leaves its range in a wild fight, and what bends at its stop goes along with the part above', () => {
    const rig = buildRig(makeMannequin())
    const clamp = limits(rig)
    const moved = (['center:spine1', 'center:spine2', 'left:shoulder', 'left:upperArm', 'left:lowerArm', 'left:hand', 'left:upperLeg', 'left:lowerLeg'] as const).map((slot) => rig.human.get(slot)!)
    for (const n of [0, 20, 29, 31, 64, 94, 150]) {
      const random = dice(n)
      // Eight joints go to another pose five times a second.
      const tracks = Object.fromEntries(moved.map((i) => [`${rig.nodes[i]!.key}|q`, Array.from({ length: 8 }, (_, k) => ({ f: k * 12, v: anyPose(rig, i, random, 60, clamp), e: 'linear' as const }))]))
      const clip: Clip = { ...emptyClip('Fight', 60, 90), loop: false, tracks }
      const springs = [{ id: 'a', node: rig.nodes[pick(random, moved.slice(0, 7))]!.key, ...pick(random, [PRESETS.Tail!, PRESETS.Antenna!, WILD]) }]
      const held = swing(rig, clip, springs, [], clamp)!
      expect(outside(rig, clip, held, clamp), `fight ${n}`).toBeLessThan(0.01)
      expect(tooFast(rig, clip, held, swing(rig, clip, springs)!), `fight ${n}`).toEqual([])
    }
  }, 40000)

  it('gives the same swing however the model stands while it is worked out', () => {
    const rig = buildRig(makeMannequin())
    const spine = [key(rig, 'center:spine1'), key(rig, 'center:spine2')]
    const o = rig.nodes[rig.byKey.get(spine[0]!)!]!.object
    const turned = (degrees: number): number[] => o.quaternion.clone().copy(rig.nodes[rig.byKey.get(spine[0]!)!]!.rest.q).premultiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), degrees * DEG)).toArray()
    const clip: Clip = { ...emptyClip('Bow', 60, 90), loop: false, tracks: Object.fromEntries(spine.map((k) => [`${k}|q`, [0, 10, 16].map((f) => ({ f, v: turned(f === 16 ? 55 : 0), e: 'linear' as const }))])) }
    const clamp = limits(rig)
    const worked = [0, 70].map((degrees) => {
      resetPose(rig)
      o.quaternion.fromArray(turned(degrees))
      rig.root.updateMatrixWorld(true)
      return swing(rig, clip, [lively(spine[0]!, { chain: true })], [], clamp)!.pieces.map((p) => [...p.x])
    })
    expect(worked[0]).toEqual(worked[1])
    const free = swing(rig, clip, [lively(spine[0]!, { chain: true })])!.pieces.map((p) => [...p.x])
    expect(worked[0]).not.toEqual(free)
  })

  it('the hatch of the walker never swings into its turret', () => {
    const rig = buildRig(makeMachine())
    const state = machineState(rig)
    const i = rig.byKey.get('Hatch')!
    // Minus is open.
    const open = (q: Quaternion): number => (2 * Math.atan2(q.x, q.w)) / DEG
    for (const clip of state.clips) {
      const all = (clamp?: Clamp): number[] => {
        const motion = swing(rig, clip, state.springs!, rig.limbs, clamp)
        return Array.from({ length: clip.length + 1 }, (_, f) => { applyPose(rig, clip, f, { springs: motion }); return open(rig.nodes[i]!.object.quaternion) })
      }
      const held = all(new Limits(rig, { own: state.joints }).swings)
      expect(Math.max(...held)).toBeLessThan(0.01)
      if (clip.name !== 'Fire') continue
      expect(Math.max(...all())).toBeGreaterThan(1)
      expect(Math.min(...held)).toBeLessThan(-1)
    }
  })
})

const at = (ed: Editor, name: string): number => { const i = ed.rig.byKey.get(name); if (i === undefined) throw new Error(`no ${name}`); return i }
/** The mannequin with a leg that is flung straight, and a spring in its knee. */
function kicker(): { ed: Editor; i: number } {
  const ed = new Editor()
  ed.on((e) => { if (e === 'model' || e === 'doc' || e === 'frame') ed.refresh() })
  ed.useMannequin()
  ed.newClip(false)
  const i = ed.rig.human.get('left:lowerLeg')!
  ed.setClip({ ...kick(ed.rig, 1.5, (t) => 100 - 95 * smooth((t - 0.1) / 0.1)), id: ed.clip.id }, 'x')
  ed.addSpring(i, 'Turret', { speed: 3, bounce: 0.9 })
  return { ed, i }
}
const lowest = (ed: Editor): number => Math.min(...Array.from({ length: ed.clip.length + 1 }, (_, f) => { ed.pose(f); return knee(ed.rig) }))

describe('the editor with both', () => {
  it('holds the swing while “Keep joints natural” is on, and lets it go when it is off', () => {
    const { ed, i } = kicker()
    expect(lowest(ed)).toBeGreaterThan(STRAIGHT)
    const held = ed.measureSpring(ed.springsOf(i)[0]!.id).biggest
    ed.setNatural(false)
    expect(lowest(ed)).toBeLessThan(-40)
    ed.setNatural(true)
    expect(lowest(ed)).toBeGreaterThan(STRAIGHT)
    ed.setJoint(i, { kind: 'hinge', axis: [1, 0, 0], from: 30, to: 120 })
    // The keys go further than that, and there they stay.
    const keyed = lowest(ed)
    expect(keyed).toBeGreaterThan(5)
    expect(keyed).toBeLessThan(10)
    ed.setJoint(i, { kind: 'free' })
    expect(lowest(ed)).toBeLessThan(-40)
    expect(held).toBeGreaterThan(3)
  })

  it('a key set while a knee swings is natural without the swing too', () => {
    const { ed, i } = kicker()
    // Where the swing takes the most off, a knee that looks fine can hide a key that is too far.
    const swung = Array.from({ length: 60 }, (_, f) => { ed.setFrame(f); ed.refresh(); const shown = knee(ed.rig); const q = ed.keyed(i, 'q'); ed.rig.nodes[i]!.object.quaternion.fromArray(q); ed.rig.root.updateMatrixWorld(true); return shown - knee(ed.rig) })
    const f = swung.indexOf(Math.max(...swung.slice(1)))
    const less = swung.map((x, k) => [x, k] as const).sort((a, b) => a[0] - b[0])[0]!
    for (const frame of [less[1], f]) for (const natural of [true, false]) {
      ed.setNatural(natural)
      ed.setFrame(frame)
      ed.refresh()
      const o = ed.rig.nodes[i]!.object
      turnInWorld(o, new Quaternion().setFromAxisAngle(ed.rig.leftward, (158 - knee(ed.rig)) * DEG))
      ed.commitRotation(i)
      const bent = ed.limits.read(i, new Quaternion().fromArray(ed.clip.tracks[`${ed.rig.nodes[i]!.key}|q`]!.find((k) => k.f === frame)!.v as number[]))[0]!.value
      if (natural) expect(bent, `frame ${frame}`).toBeLessThan(160.01)
      else if (frame === less[1]) expect(bent).toBeGreaterThan(163)
      ed.undo()
    }
  })

  it('a number typed for a joint that swings is the number of its key, and the others stay', () => {
    const { ed, i } = kicker()
    ed.setFrame(14)
    ed.refresh()
    ed.turnJoint(i, 'Twist', 12)
    ed.refresh()
    const before = ed.readJoint(i).map((r) => r.value)
    ed.turnJoint(i, 'Bend', 47)
    ed.refresh()
    const now = ed.readJoint(i).map((r) => r.value)
    expect(now[0]).toBeCloseTo(47, 3)
    expect(now[1]).toBeCloseTo(before[1]!, 3)
    expect(now[2]).toBeCloseTo(12, 3)
    expect(Math.abs(knee(ed.rig) - 47)).toBeGreaterThan(1)
  })

  for (const format of ['glb', 'fbx'] as const) it(`${format} holds the same knee as the window`, async () => {
    const { ed } = kicker()
    const { data } = await ed.exportModel(false, format)
    const root: Object3D = format === 'glb' ? await new GLTFLoader().parseAsync(data, '').then((g) => Object.assign(g.scene, { animations: g.animations })) : new FBXLoader().parse(data, '')
    const clip = root.animations[0] as AnimationClip
    const mixer = new AnimationMixer(root)
    mixer.clipAction(clip).play()
    const names = ['LeftLowerLeg', 'LeftFoot']
    for (let f = 0; f <= ed.clip.length; f++) {
      ed.pose(f)
      mixer.setTime(Math.min(f / ed.clip.fps, clip.duration - 1e-6))
      root.updateMatrixWorld(true)
      for (const name of names) expect(worldRot(root.getObjectByName(name)!).angleTo(worldRot(ed.rig.nodes[at(ed, name)]!.object)) / DEG, `${name} on frame ${f}`).toBeLessThan(0.3)
    }
  }, 40000)

  it('a number typed while it plays is the number of its key', () => {
    const { ed, i } = kicker()
    for (const spring of [true, false]) {
      if (!spring) ed.removeSpring(ed.springsOf(i)[0]!.id)
      ed.setFrame(20)
      ed.setPlaying(true)
      ed.tick(0.123)
      ed.turnJoint(i, 'Bend', 47)
      expect(ed.playing).toBe(false)
      expect(ed.frame % 1).toBe(0)
      expect(ed.clip.tracks[`${ed.rig.nodes[i]!.key}|q`]!.some((k) => k.f === ed.frame)).toBe(true)
      expect(ed.readJoint(i)[0]!.value).toBeCloseTo(47, 3)
      ed.undo()
    }
  })

  it('baked keys keep the knee natural, and the file remembers springs and joints', async () => {
    const { ed, i } = kicker()
    ed.setJoint(i, { kind: 'hinge', axis: [1, 0, 0], from: 2, to: 120 })
    const live = lowest(ed)
    expect(live).toBeGreaterThan(1.5)
    const back = new Editor()
    await back.openProject(ed.saveProject(), undefined as unknown as WebGLRenderer)
    expect([back.springs, back.jointOf(i), back.natural]).toEqual([ed.springs, ed.jointOf(i), true])
    expect(lowest(back)).toBeCloseTo(live, 4)
    ed.bakeSprings()
    expect(lowest(ed)).toBeGreaterThan(live - 0.5)
  })
})
