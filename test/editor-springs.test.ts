// Springs through the editor itself: what gets into keys, what gets into files, and what comes back.
import { AnimationMixer, Quaternion, Vector3, type AnimationClip, type Object3D, type WebGLRenderer } from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { beforeAll, describe, expect, it } from 'vitest'
import { Editor } from '../src/app/editor'
import { worldPos, worldRot } from '../src/core/ik'
import * as M from '../src/core/moves'

beforeAll(() => {
  // The exporter of three.js reads its own Blob with this, and Node has none.
  class Reader {
    result: ArrayBuffer | undefined
    onloadend: (() => void) | undefined
    readAsArrayBuffer(b: Blob): void { void b.arrayBuffer().then((r) => { this.result = r; this.onloadend?.() }) }
  }
  Object.assign(globalThis, { FileReader: (globalThis as { FileReader?: unknown }).FileReader ?? Reader })
})
const none = undefined as unknown as WebGLRenderer
const at = (ed: Editor, name: string): number => { const i = ed.rig.byKey.get(name); if (i === undefined) throw new Error(`no ${name}`); return i }
/** The window poses the model again after every change, so the editor works on a pose that swings. */
const open = (): Editor => {
  const ed = new Editor()
  ed.on((e) => { if (e === 'model' || e === 'doc' || e === 'frame') ed.refresh() })
  return ed
}
const machine = (clip = 'Fire'): Editor => {
  const ed = open()
  ed.useMachine()
  ed.openClip(ed.clips.find((c) => c.name === clip)!.id)
  return ed
}
/** The mannequin with a bent back that stops hard, and springs on its spine and one arm. */
const person = (springs = true): Editor => {
  const ed = open()
  ed.useMannequin()
  ed.newClip(false)
  ed.setClip({ ...ed.clip, name: 'Bow', length: 40, loop: false }, 'x')
  const turn = (f: number, name: string, x: number): void => { ed.setFrame(f); ed.setLocal(at(ed, name), 'q', new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), x).toArray()) }
  for (const name of ['Spine', 'LeftUpperArm']) { turn(0, name, 0); turn(8, name, 0.7) }
  if (springs) {
    ed.addSpring(at(ed, 'Spine'), 'Turret', { bounce: 0.8 })
    ed.addSpring(at(ed, 'LeftUpperArm'), 'Tail')
  }
  return ed
}
interface Spot { p: Vector3; q: Quaternion }
const spots = (ed: Editor): Spot[] => ed.rig.nodes.map((n) => ({ p: worldPos(n.object), q: worldRot(n.object) }))
const apart = (a: readonly Spot[], b: readonly Spot[], size = 1): [number, number] => [Math.max(...a.map((x, i) => x.p.distanceTo(b[i]!.p.clone().divideScalar(size)))), Math.max(...a.map((x, i) => (x.q.angleTo(b[i]!.q) * 180) / Math.PI))]

describe('springs in the editor', () => {
  it('7: whatever is keyed while something swings holds nothing of the spring', () => {
    const work = (ed: Editor): Editor => {
      const [spine, arm] = [at(ed, 'Spine'), at(ed, 'LeftUpperArm')]
      ed.setFrame(12)
      ed.keyPose()
      ed.copyPose()
      ed.setFrame(20)
      ed.pastePose()
      ed.setFrame(25)
      ed.mirror('swap')
      ed.setFrame(28)
      ed.mirror('toRight')
      ed.setFrame(31)
      ed.select(arm)
      ed.keyPose(true)
      ed.setFrame(33)
      ed.setLocal(spine, 'q', ed.keyed(spine, 'q'))
      ed.setFrame(36)
      ed.hand('left', { index: 1 })
      return ed
    }
    const [bouncy, stiff] = [person(), person(false)]
    bouncy.setFrame(12)
    const swung = worldRot(bouncy.rig.nodes[at(bouncy, 'Spine')]!.object)
    stiff.setFrame(12)
    stiff.refresh()
    bouncy.refresh()
    expect(worldRot(bouncy.rig.nodes[at(bouncy, 'Spine')]!.object).angleTo(worldRot(stiff.rig.nodes[at(stiff, 'Spine')]!.object))).toBeGreaterThan(0.1)
    expect(swung).toBeDefined()
    const [a, b] = [work(bouncy).clip.tracks, work(stiff).clip.tracks]
    expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort())
    for (const id of Object.keys(b)) {
      expect(a[id]!.map((k) => k.f)).toEqual(b[id]!.map((k) => k.f))
      a[id]!.forEach((k, n) => k.v.forEach((x, c) => expect(Math.abs(x - b[id]![n]!.v[c]!), `${id} at ${k.f}`).toBeLessThan(1e-6)))
    }
  })
  it('7: a drag starts without a jump, and the part goes exactly where it is put', () => {
    const ed = person()
    const spine = at(ed, 'Spine')
    ed.setFrame(12)
    ed.refresh()
    const before = spots(ed)
    ed.beginDrag('Rotate')
    ed.select(spine)
    ed.commitRotation(spine)
    ed.refresh()
    const [far, turned] = apart(before, spots(ed))
    expect(far).toBeLessThan(1e-6)
    expect(turned).toBeLessThan(1e-4)
    ed.endDrag()
  })

  const played = (root: Object3D, clip: AnimationClip, names: readonly string[]) => {
    const mixer = new AnimationMixer(root)
    mixer.clipAction(clip).play()
    const nodes = names.map((n) => { const o = root.getObjectByName(n); if (!o) throw new Error(`${n} is not in the file`); return o })
    return (t: number): Spot[] => {
      // The very last moment would start the next lap.
      mixer.setTime(Math.min(t, clip.duration - 1e-6))
      root.updateMatrixWorld(true)
      return nodes.map((o) => ({ p: worldPos(o), q: worldRot(o) }))
    }
  }
  for (const [what, make] of [['a machine of plain parts', () => machine()], ['a person with a skin', () => person()]] as const) for (const format of ['glb', 'fbx', 'fbx-motion'] as const) it(`8: ${format} of ${what} looks like the window on every frame of every animation`, async () => {
    const ed = make()
    const { data } = await ed.exportModel(true, format)
    const file = format === 'glb' ? await new GLTFLoader().parseAsync(data, '').then((g) => ({ root: g.scene as Object3D, clips: g.animations })) : (() => { const root = new FBXLoader().parse(data, ''); return { root: root as Object3D, clips: root.animations } })()
    expect(file.clips.map((c) => c.name)).toEqual(ed.clips.map((c) => c.name))
    // three.js takes spaces out of names.
    const names = ed.rig.nodes.map((n) => n.object.name.replace(/\s/g, '_'))
    let swings = 0
    for (const [k, c] of ed.clips.entries()) {
      ed.openClip(c.id)
      const show = played(file.root, file.clips[k]!, names)
      for (let f = 0; f <= c.length; f++) {
        ed.pose(f)
        const seen = spots(ed)
        const [far, turned] = apart(seen, show(f / c.fps), format === 'glb' ? 1 : 100)
        expect(far, `${c.name} frame ${f}`).toBeLessThan(2e-4)
        expect(turned, `${c.name} frame ${f}`).toBeLessThan(0.1)
      }
      if (ed.springs.length) swings = Math.max(swings, ...ed.springs.filter((s) => s.kind === 'turn').map((s) => ed.measureSpring(s.id).biggest))
    }
    expect(swings).toBeGreaterThan(3)
  }, 40000)

  it('9: baked keys show what the spring showed, one undo takes them back, and a copy leaves the first alone', () => {
    const ed = machine()
    const look = (): Spot[][] => Array.from({ length: ed.clip.length + 1 }, (_, f) => { ed.pose(f); return spots(ed) })
    const [live, before] = [look(), ed.clip]
    const turret = ed.springs.find((s) => s.node.startsWith('Turret'))!
    const { keys } = ed.bakeSprings([turret.id])
    expect(keys).toBeGreaterThan(5)
    expect(keys).toBeLessThan(ed.clip.length / 2)
    expect(ed.clip.springsOff).toEqual([turret.id])
    const i = at(ed, 'Turret')
    const limit = (M.tolerance(ed.rig, `${turret.node}|q`) * 180) / Math.PI + 1e-3
    look().forEach((s, f) => expect((s[i]!.q.angleTo(live[f]![i]!.q) * 180) / Math.PI, `frame ${f}`).toBeLessThan(limit))
    ed.undo()
    expect(ed.clip).toBe(before)
    const n = ed.clips.length
    ed.bakeSprings(undefined, true)
    expect(ed.clips.length).toBe(n + 1)
    expect(ed.clips.find((c) => c.id === before.id)).toBe(before)
    expect(ed.clip.springsOff?.length).toBe(ed.springs.length)
    ed.undo()
    expect([ed.clips.length, ed.clip]).toEqual([n, before])
  })
  it('9: save and open keeps every spring, what is off, and the machine', async () => {
    const ed = machine()
    ed.changeSpring(ed.springs[2]!.id, { speed: 3.3, bounce: 0.12, amount: 2, chain: true })
    ed.restSpring(ed.springs[0]!.id, true)
    ed.setFrame(44)
    ed.refresh()
    const seen = spots(ed)
    const back = open()
    await back.openProject(ed.saveProject(), none)
    expect(back.springs).toEqual(ed.springs)
    expect(back.clip.springsOff).toEqual(ed.clip.springsOff)
    back.setFrame(44)
    back.refresh()
    expect(Math.max(...apart(seen, spots(back)))).toBeLessThan(1e-4)
  })
  it('leaves the springs to a game on request, and reads them again from that file', async () => {
    const ed = machine()
    ed.restSpring(ed.springs[2]!.id, true)
    const { data } = await ed.exportModel(true, 'glb', true)
    const g = await new GLTFLoader().parseAsync(data, '')
    const notes = g.scene.getObjectByName('Turret')!.userData.nekoSprings as { speed: number }[]
    expect(notes[0]!.speed).toBe(ed.springs[2]!.speed)
    expect(g.animations.find((c) => c.name === 'Fire')!.userData.nekoSpringsOff).toEqual([{ part: 'Turret', kind: 'turn' }])
    // The keys alone: nothing moves the antenna.
    expect(g.animations.flatMap((c) => c.tracks).some((t) => t.name.startsWith('Antenna'))).toBe(false)
    const back = open()
    await back.openModel('walker.glb', data, { capabilities: {}, extensions: { has: () => false } } as unknown as WebGLRenderer)
    expect(back.rig.machine).toBe(true)
    expect(back.springs.map((s) => [s.kind, s.speed, s.bounce, s.amount, s.chain])).toEqual(expect.arrayContaining(ed.springs.map((s) => [s.kind, s.speed, s.bounce, s.amount, s.chain])))
    expect(back.clips.find((c) => c.name === 'Fire')!.springsOff?.length).toBe(1)
  })
})
