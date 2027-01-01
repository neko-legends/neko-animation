import { BoxGeometry, Group, Matrix4, Mesh, MeshStandardMaterial, Quaternion, Vector3 } from 'three'
import { beforeEach, describe, expect, it } from 'vitest'
import { addPin, emptyClip, writeKey } from '../src/core/clip'
import { worldPos, worldRot } from '../src/core/ik'
import { makeMannequin } from '../src/core/mannequin'
import { applyPose } from '../src/core/pose'
import { buildRig, type Rig } from '../src/core/rig'
import { CALM, damping, stepSpring, type SpringState } from '../src/core/spring-step'
import { fromTurn, type Motion, type Spring } from '../src/core/springs'
import { bakeSprings, bodiesOf, measureSwing, swing } from '../src/core/swing'
import { type Clip, type Ease, type Pin } from '../src/core/types'

const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z)
const DEG = Math.PI / 180
const about = (axis: Vector3, degrees: number): number[] => new Quaternion().setFromAxisAngle(axis, degrees * DEG).toArray()
const Y = v(0, 1, 0)
const spring = (node: string, o: Partial<Spring> = {}): Spring => ({ id: `${node}-${o.kind ?? 'turn'}`, node, kind: 'turn', speed: 2, bounce: 0.5, amount: 1, chain: false, ...o })

/** A body, a turret that turns about its own middle, and a rod that stands up on the body. */
const tank = (): Rig => {
  const box = (name: string, w: number, h: number, d: number, up = 0): Mesh => {
    const m = new Mesh(new BoxGeometry(w, h, d).translate(0, up, 0), new MeshStandardMaterial({ name }))
    m.name = name
    return m
  }
  const [body, turret, rod] = [box('Body', 1, 0.3, 1), box('Turret', 0.6, 0.3, 0.6), box('Rod', 0.02, 0.5, 0.02, 0.25)]
  body.position.y = 0.5
  turret.position.y = 0.3
  rod.position.set(0.4, 0.15, -0.4)
  body.add(turret, rod)
  return buildRig(new Group().add(body))
}
/** Ten pieces in a row. */
const tail = (): Rig => {
  const root = new Group()
  let on: Group | Mesh = root
  for (let k = 0; k < 10; k++) {
    const m = new Mesh(new BoxGeometry(0.03, 0.1, 0.03).translate(0, 0.05, 0))
    m.name = `T${k}`
    if (k) m.position.y = 0.1
    on.add(m)
    on = m
  }
  return buildRig(root)
}
const clipOf = (fps: number, seconds: number, tracks: Record<string, (t: number) => number[]>, loop = false): Clip => {
  const length = Math.round(fps * seconds)
  return { ...emptyClip('c', fps, length), loop, tracks: Object.fromEntries(Object.entries(tracks).map(([id, at]) => [id, Array.from({ length: length + 1 }, (_, f) => ({ f, v: at(f / fps), e: 'linear' as Ease }))])) }
}
const off = (m: Motion | undefined, rig: Rig, name: string, f: number): Vector3 => new Vector3().fromArray(m!.pieces.find((p) => p.node === rig.byKey.get(name))!.x, f * 3)
const smooth = (t: number): number => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u) }
const shown = (rig: Rig, name: string): Quaternion => rig.nodes[rig.byKey.get(name)!]!.object.quaternion.clone()

describe('springs', () => {
  it('1: after a jump of 30° it swings with the time and fading of a damped spring, then rests exactly on its key', () => {
    const rig = tank()
    const [fps, speed, bounce] = [240, 2, 0.6]
    const clip = clipOf(fps, 14, { 'Turret|q': (t) => about(Y, t < 0.1 ? 0 : 30) })
    const m = swing(rig, clip, [spring('Turret', { speed, bounce })])
    const x = Array.from({ length: clip.length + 1 }, (_, f) => off(m, rig, 'Turret', f).y / DEG)
    expect(Math.min(...x)).toBeGreaterThan(-30.01)
    expect(Math.min(...x)).toBeLessThan(-29.5)
    // Where it crosses its key, and the top of each swing in between.
    const crossed: number[] = []
    for (let f = 30; f < 700; f++) if (x[f]! * x[f + 1]! < 0) crossed.push(f + x[f]! / (x[f]! - x[f + 1]!))
    const z = damping(bounce)
    const time = 1 / (speed * Math.sqrt(1 - z * z))
    for (let k = 0; k < 4; k++) expect(Math.abs((crossed[k + 2]! - crossed[k]!) / fps / time - 1)).toBeLessThan(0.01)
    const top = (k: number): number => Math.max(...x.slice(Math.ceil(crossed[k]!), Math.floor(crossed[k + 1]!)).map(Math.abs))
    const fades = Math.exp((-Math.PI * z) / Math.sqrt(1 - z * z))
    for (let k = 0; k < 3; k++) expect(Math.abs(top(k + 1) / top(k) / fades - 1)).toBeLessThan(0.01)
    applyPose(rig, clip, clip.length, { springs: m })
    expect(shown(rig, 'Turret').angleTo(new Quaternion().fromArray(about(Y, 30)))).toBeLessThan(1e-6)
  })

  it('2: 30, 60 and 120 fps swing the same, and the wildest spring at 24 fps stays finite', () => {
    const rig = tank()
    const turn = (t: number): number[] => about(Y, 40 * smooth((t - 0.3) / 0.4))
    const at = (fps: number): number[] => {
      const m = swing(rig, clipOf(fps, 2, { 'Turret|q': turn }), [spring('Turret')])
      return Array.from({ length: 61 }, (_, k) => off(m, rig, 'Turret', (k * fps) / 30).y / DEG)
    }
    const [a, b, c] = [at(30), at(60), at(120)]
    const biggest = Math.max(...c.map(Math.abs))
    expect(biggest).toBeGreaterThan(5)
    for (const other of [a, b]) expect(Math.max(...c.map((x, k) => Math.abs(x - other[k]!)))).toBeLessThan(biggest * 0.03)
    const wild = swing(rig, clipOf(24, 60, { 'Turret|q': (t) => about(Y, 170 * Math.sin(t * 75)) }), [spring('Turret', { speed: 12, bounce: 1, amount: 3 })])
    expect(off(wild, rig, 'Turret', 1440).length()).toBeLessThan(500)
    expect(wild!.pieces[0]!.x.every(Number.isFinite)).toBe(true)
  })

  it('3: steady travel leaves it upright, starting leans it back, braking forward, and a turret lags and overshoots', () => {
    const rig = tank()
    const steady = swing(rig, clipOf(30, 2, { 'Body|p': (t) => [0, 0.5, 3 * t] }), [spring('Rod')])
    expect(Math.max(...steady!.pieces[0]!.x.map(Math.abs))).toBeLessThan(1e-9)
    // Still for half a second, 2 m/s for a second, still again.
    const drive = swing(rig, clipOf(60, 3, { 'Body|p': (t) => [0, 0.5, 2 * Math.min(1, Math.max(0, t - 0.5))] }), [spring('Rod', { bounce: 0 })])
    const tip = (f: number): number => v(0, 1, 0).applyQuaternion(fromTurn(off(drive, rig, 'Rod', f))).z
    expect(tip(35)).toBeLessThan(-0.05)
    expect(tip(95)).toBeGreaterThan(0.05)
    expect(Math.abs(tip(29))).toBeLessThan(1e-9)
    // The turret's weight sits right on its pivot, so nothing but its own turning can make it lag.
    expect(bodiesOf(rig)[rig.byKey.get('Turret')!]!.middle.length()).toBeLessThan(1e-9)
    const m = swing(rig, clipOf(60, 2, { 'Turret|q': (t) => about(Y, 60 * smooth((t - 0.2) / 0.3)) }), [spring('Turret')])
    const lag = Array.from({ length: 121 }, (_, f) => off(m, rig, 'Turret', f).y / DEG)
    expect(Math.min(...lag)).toBeLessThan(-10)
    expect(Math.max(...lag)).toBeGreaterThan(5)
    expect(lag.indexOf(Math.min(...lag))).toBeLessThan(lag.indexOf(Math.max(...lag)))
  })

  it('4: a tail of ten pieces, shaken at its own speed, stays bounded and bends in a curve', () => {
    const rig = tail()
    const m = swing(rig, clipOf(60, 8, { 'T0|q': (t) => about(v(1, 0, 0), 10 * Math.sin(Math.PI * 4 * t)) }), [spring('T0', { bounce: 0.68, chain: true })])!
    expect(m.pieces.length).toBe(10)
    const most = m.pieces.map((p) => Math.max(...Array.from({ length: 481 }, (_, f) => new Vector3().fromArray(p.x, f * 3).length())) / DEG)
    expect(Math.max(...most)).toBeGreaterThan(12)
    expect(Math.max(...most)).toBeLessThan(45)
    // Later pieces are slower, so they are not all at the same angle.
    const end = m.pieces.map((p) => p.x[400 * 3]!)
    expect(Math.abs(end[9]! - end[0]!)).toBeGreaterThan(5 * DEG)
  })

  it('a chain that swings by its place: each piece is off by its own distance, not by all of those before it too', () => {
    const rig = tail()
    const clip = clipOf(60, 2, { 'T0|p': (t) => [0.3 * smooth((t - 0.2) / 0.2), 0, 0] })
    const m = swing(rig, clip, [spring('T0', { kind: 'move', chain: true })])!
    const all = (springs?: Motion): Vector3[] => { applyPose(rig, clip, 20, { springs }); return rig.nodes.map((n) => worldPos(n.object)) }
    const [keys, seen] = [all(), all(m)]
    expect(off(m, rig, 'T9', 20).length()).toBeGreaterThan(0.01)
    for (let k = 0; k < 10; k++) expect(seen[k]!.distanceTo(keys[k]!.clone().add(off(m, rig, `T${k}`, 20)))).toBeLessThan(1e-9)
  })

  it('5: a loop meets in angle and speed, also when the body travels and turns on the way', () => {
    const rig = tank()
    const lap = 1.2
    const nod = (t: number): number[] => about(v(1, 0, 0), 12 * Math.sin((2 * Math.PI * t) / lap + 1))
    const speeds = (m: Motion, name: string, f: number): Vector3 => off(m, rig, name, f + 1).sub(off(m, rig, name, f))
    const same = clipOf(60, lap, { 'Turret|q': nod, 'Rod|q': nod }, true)
    const m = swing(rig, same, [spring('Turret'), spring('Rod', { bounce: 0.9 })])!
    for (const name of ['Turret', 'Rod']) {
      expect(off(m, rig, name, 0).length()).toBeGreaterThan(0.4 * DEG)
      expect(off(m, rig, name, 0).distanceTo(off(m, rig, name, 72))).toBeLessThan(1e-9)
      // The change of speed over the seam is no bigger than anywhere else.
      const bend = (f: number): number => speeds(m, name, f % 72).sub(speeds(m, name, (f + 71) % 72)).length()
      expect(bend(0)).toBeLessThan(Math.max(...Array.from({ length: 60 }, (_, k) => bend(k + 5))) * 1.05)
    }
    // Walking round a quarter circle in each lap, at an even pace: nothing at all changes from lap to lap.
    const round = clipOf(60, lap, {
      'Body|p': (t) => { const a = (t / lap) * 90 * DEG; return [4 - 4 * Math.cos(a), 0.5, 4 * Math.sin(a)] },
      'Body|q': (t) => about(Y, (t / lap) * 90),
    }, true)
    const r = swing(rig, round, [spring('Rod', { bounce: 0.9 })])!
    const inside = (f: number): Vector3 => off(r, rig, 'Rod', f).applyAxisAngle(Y, -(f / 72) * 90 * DEG)
    expect(inside(0).length()).toBeGreaterThan(0.5 * DEG)
    for (let f = 0; f <= 72; f++) expect(inside(f).distanceTo(inside(0))).toBeLessThan(1e-6)
  })

  describe('on a character', () => {
    let rig: Rig
    beforeEach(() => { rig = buildRig(makeMannequin()) })
    const end = (id: string): Vector3 => worldPos(rig.nodes[rig.limbs.find((l) => l.id === id)!.end]!.object)
    const pinned = (clip: Clip, ...ids: string[]): Clip => ids.reduce((c, id) => {
      applyPose(rig, c, 0)
      const o = rig.nodes[rig.limbs.find((l) => l.id === id)!.end]!.object
      return addPin(c, { limb: id, start: 0, end: null, pos: worldPos(o).toArray(), rot: worldRot(o).toArray() as unknown as Pin['rot'], lockRot: true, ease: 0 })
    }, clip)
    const hop = (): Clip => {
      let c = { ...emptyClip('hop', 60, 120), loop: false }
      for (const [f, y] of [[0, 0.88], [20, 0.88], [28, 0.74], [36, 0.86], [120, 0.86]] as const) c = writeKey(c, 'Hips|p', f, [0, y, 0])
      return writeKey(writeKey(c, 'Hips|q', 20, [0, 0, 0, 1]), 'Hips|q', 28, about(Y, 25))
    }

    it('6: pinned feet stay put to a millionth while the body swings', () => {
      let clip = pinned(hop(), 'left-foot', 'right-foot')
      clip = { ...clip, pins: clip.pins.map((p) => ({ ...p, pos: rig.nodes[rig.limbs.find((l) => l.id === p.limb)!.end]!.restWorldP.toArray() })) }
      const m = swing(rig, clip, [spring('Hips', { kind: 'move', bounce: 0.7 }), spring('Hips')])
      applyPose(rig, clip, 0, { springs: m })
      const [l, r] = [end('left-foot'), end('right-foot')]
      let swung = 0
      for (let f = 0; f <= 120; f += 0.5) {
        expect(applyPose(rig, clip, f, { springs: m })).toEqual([])
        swung = Math.max(swung, off(m, rig, 'Hips', Math.floor(f)).length())
        expect(end('left-foot').distanceTo(l)).toBeLessThan(1e-6)
        expect(end('right-foot').distanceTo(r)).toBeLessThan(1e-6)
      }
      expect(swung).toBeGreaterThan(0.02)
    })

    it('what hangs from a pinned hand follows the hand, and swings only as much as the hand moves', () => {
      let clip = pinned(hop(), 'left-hand')
      clip = { ...clip, pins: clip.pins.map((p) => ({ ...p, pos: [0.4, 1.2, 0.2] as const })) }
      const m = swing(rig, clip, [spring('LeftIndex1', { chain: true })])!
      // The hand is held still, so a finger on it has no reason to swing, although the body under it hops.
      expect(Math.max(...m.pieces.flatMap((p) => [...p.x].map(Math.abs)))).toBeLessThan(1e-3)
      clip = { ...clip, pins: [] }
      expect(Math.max(...swing(rig, clip, [spring('LeftIndex1', { chain: true })])!.pieces.flatMap((p) => [...p.x].map(Math.abs)))).toBeGreaterThan(0.1)
    })

    it('a finger swings away from where the pinned hand has it, not from where the keys alone would', () => {
      let clip = pinned(hop(), 'left-hand')
      // Eased in, so the hand travels and the finger has something to swing after.
      clip = { ...clip, pins: clip.pins.map((p) => ({ ...p, start: 30, ease: 14, pos: [0.35, 1.25, 0.25] as const })) }
      const m = swing(rig, clip, [spring('LeftIndex1')])
      const finger = rig.nodes[rig.byKey.get('LeftIndex1')!]!.object
      let most = 0
      for (let f = 16; f < 60; f++) {
        applyPose(rig, clip, f)
        const goal = worldRot(finger)
        applyPose(rig, clip, f, { springs: m })
        const x = off(m, rig, 'LeftIndex1', f)
        most = Math.max(most, x.length())
        expect(worldRot(finger).angleTo(fromTurn(x).multiply(goal)), `frame ${f}`).toBeLessThan(1e-6)
      }
      expect(most).toBeGreaterThan(0.1)
    })

    it('9: baked keys equal the live spring, are few, and do not swing twice', () => {
      for (const loop of [false, true]) {
        const clip = pinned({ ...hop(), loop }, 'left-foot')
        const springs = [spring('Tail1', { chain: true, bounce: 0.6 }), spring('Hips', { kind: 'move' }), spring('Head')]
        const live = swing(rig, clip, springs)
        const baked = bakeSprings(rig, clip, springs, springs.map((s) => s.id))
        expect(swing(rig, baked, springs)).toBeUndefined()
        const poses = (c: Clip, m?: Motion): { q: Quaternion; p: Vector3 }[][] => Array.from({ length: 121 }, (_, f) => { applyPose(rig, c, f, { springs: m }); return rig.nodes.map((n) => ({ q: n.object.quaternion.clone(), p: n.object.position.clone() })) })
        const [a, b] = [poses(clip, live), poses(baked)]
        a.forEach((pose, f) => pose.forEach((n, i) => {
          if (/Leg|Foot/.test(rig.nodes[i]!.key)) return
          expect(n.q.angleTo(b[f]![i]!.q)).toBeLessThan(0.0095)
          expect(n.p.distanceTo(b[f]![i]!.p)).toBeLessThan(rig.height * 0.0016)
        }))
        for (const id of ['Tail1|q', 'Hips|p']) expect(baked.tracks[id]!.length).toBeLessThan(45)
        // Baking one leaves the others swinging as they did.
        const one = bakeSprings(rig, clip, springs, ['Hips-move'])
        const rest = poses(one, swing(rig, one, springs))
        const tip = rig.byKey.get('Tail5')!
        rest.forEach((pose, f) => expect(pose[tip]!.q.angleTo(a[f]![tip]!.q)).toBeLessThan(0.02))
      }
    })

    it('says how far it swings, how long until it is calm, and which frames are missing', () => {
      const springs = [spring('Head', { bounce: 0.6 })]
      const short = { ...hop(), length: 40, tracks: Object.fromEntries(Object.entries(hop().tracks).map(([id, t]) => [id, t.filter((k) => k.f <= 40)])) }
      const m = measureSwing(rig, short, springs, 'Head-turn')
      expect(m.biggest).toBeGreaterThan(5)
      expect(m.swinging).toBe(true)
      const longer = measureSwing(rig, { ...short, length: 40 + m.missing }, springs, 'Head-turn')
      expect([longer.swinging, longer.missing]).toEqual([false, 0])
      expect(longer.calmAfter).toBeCloseTo((40 + m.missing - 36) / 60, 1)
      // One that rings for most of a minute is worked out, not played to its end. That may be a swing too long, never too short.
      const rings = [spring('Head', { speed: 0.7, bounce: 1 })]
      const long = measureSwing(rig, short, rings, 'Head-turn')
      const played = swing(rig, { ...short, length: 40 + 90 * 60 }, rings)!.pieces.find((p) => p.node === rig.byKey.get('Head'))!.x
      const loud = Array.from({ length: played.length / 3 }, (_, f) => f).filter((f) => Math.hypot(played[f * 3]!, played[f * 3 + 1]!, played[f * 3 + 2]!) > 0.3 * DEG).at(-1)!
      expect(loud).toBeGreaterThan(25 * 60)
      expect(40 + long.missing).toBeGreaterThanOrEqual(loud + 1)
      expect(40 + long.missing).toBeLessThan(loud + 60)
    })

    it('is quick: ten seconds at 60 fps with three springs in under 100 ms', () => {
      let clip = { ...emptyClip('long', 60, 600), loop: true }
      for (const n of rig.nodes) for (let f = 0; f <= 600; f += 3) clip = { ...clip, tracks: { ...clip.tracks, [`${n.key}|q`]: [...(clip.tracks[`${n.key}|q`] ?? []), { f, v: about(v(1, 0, 0), 5 * Math.sin(f / 30)), e: 'auto' }] } }
      const springs = [spring('Tail1', { chain: true }), spring('Head'), spring('Hips', { kind: 'move' })]
      swing(rig, clip, springs)
      const times = Array.from({ length: 5 }, () => { const t = performance.now(); swing(rig, clip, springs); return performance.now() - t })
      expect(Math.min(...times)).toBeLessThan(100)
    })
  })

  it('live, one step at a time and with uneven frames, moves nearly like the baked one', () => {
    const rig = tank()
    const s = spring('Rod', { bounce: 0.7 })
    const tracks = { 'Body|p': (t: number) => [0, 0.5, 2 * smooth((t - 0.3) / 0.5)], 'Body|q': (t: number) => about(Y, 50 * smooth((t - 0.4) / 0.6)) }
    const clip = clipOf(120, 3, tracks)
    const m = swing(rig, clip, [s])
    const i = rig.byKey.get('Rod')!
    const body = bodiesOf(rig)[i]!
    let state: SpringState = CALM
    let [t, k, worst, most] = [0, 0, 0, 0]
    for (let dt = 0; t <= 3; dt = 1 / (45 + 90 * ((k++ * 0.618) % 1)), t += dt) {
      if (t > 3) break
      applyPose(rig, clip, t * 120)
      const o = rig.nodes[i]!.object
      const arm = body.middle.clone().applyMatrix4(new Matrix4().copy(o.matrixWorld).setPosition(0, 0, 0))
      state = stepSpring(state, { q: worldRot(o).toArray(), p: worldPos(o).toArray(), arm: arm.toArray(), spread: body.spread }, s, dt)
      const there = off(m, rig, 'Rod', 0).set(...(() => { const f = t * 120, a = Math.min(359, Math.floor(f)), w = f - a; const [x, y] = [off(m, rig, 'Rod', a), off(m, rig, 'Rod', a + 1)]; return x.lerp(y, w).toArray() })())
      worst = Math.max(worst, there.distanceTo(new Vector3(...state.x)))
      most = Math.max(most, there.length())
    }
    expect(most).toBeGreaterThan(10 * DEG)
    expect(worst).toBeLessThan(most * 0.06)
  })

  it('a stop holds it, and takes away the speed that pushes into it', () => {
    const rig = tank()
    const clip = clipOf(60, 3, { 'Turret|q': (t) => about(Y, 60 * smooth((t - 0.2) / 0.2)) })
    const i = rig.byKey.get('Turret')!
    const clamp = (node: number) => (node !== i ? undefined : (q: Quaternion): boolean => {
      const a = 2 * Math.atan2(q.y, q.w)
      if (a <= 65 * DEG) return false
      q.setFromAxisAngle(Y, 65 * DEG)
      return true
    })
    const free = swing(rig, clip, [spring('Turret', { bounce: 0.8 })])
    const held = swing(rig, clip, [spring('Turret', { bounce: 0.8 })], [], clamp)
    const top = (m: Motion | undefined): number => Math.max(...Array.from({ length: 181 }, (_, f) => off(m, rig, 'Turret', f).y)) / DEG
    expect(top(free)).toBeGreaterThan(20)
    expect(top(held)).toBeLessThan(5.001)
    expect(top(held)).toBeGreaterThan(4.9)
    // It comes off the stop again at once.
    const y = Array.from({ length: 181 }, (_, f) => off(held, rig, 'Turret', f).y / DEG)
    const at = y.findIndex((x) => x > 4.99)
    expect(y.slice(at, at + 20).filter((x) => x > 4.99).length).toBeLessThan(12)
  })

  it('comes to an end even against a stop that is somewhere else every time', () => {
    const rig = buildRig(makeMannequin())
    const hips = rig.nodes[rig.human.get('center:hips')!]!
    const at = (y: number): number[] => hips.rest.p.clone().add(new Vector3(0, y, 0)).toArray()
    const clip: Clip = { ...emptyClip('Hop', 60, 60), loop: true, tracks: { [`${hips.key}|p`]: [0, 20, 60].map((f) => ({ f, v: at(f === 20 ? 0.2 : 0), e: 'auto' as const })) } }
    let [seed, asked] = [5, 0]
    const anywhere = () => (_: Quaternion, p: Vector3): boolean => { asked++; seed = (seed * 16807) % 2147483647; p.fromArray(at(seed / 2147483647)); return true }
    const motion = swing(rig, clip, [{ id: 'a', node: hips.key, kind: 'move', speed: 3, bounce: 1, amount: 1, chain: false }], [], anywhere)!
    expect([...motion.pieces[0]!.x].every(Number.isFinite)).toBe(true)
    expect(asked).toBeLessThan(100000)
  }, 20000)

  it('goes the short way from frame to frame, also for a part that was flung right round', () => {
    const root = new Group()
    const part = new Group()
    part.name = 'Part'
    root.add(part)
    part.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()))
    const rig = buildRig(root)
    const node = rig.byKey.get('Part')!
    // 170 degrees, then the same as -170 and as 550.
    const x = new Float64Array([170, 0, 0, -170, 0, 0, 550, 0, 0].map((d) => (d * Math.PI) / 180))
    const motion: Motion = { length: 2, pieces: [{ spring: { id: 'a', node: 'Part', kind: 'turn', speed: 2, bounce: 0.5, amount: 1, chain: false }, node, parent: undefined, depth: 0, above: new Set(), x }] }
    const clip: Clip = { ...emptyClip('Round', 30, 2), loop: false }
    const angle = (f: number): number => { applyPose(rig, clip, f, { springs: motion }); return (rig.nodes[node]!.object.quaternion.angleTo(new Quaternion()) * 180) / Math.PI }
    expect([0, 0.5, 1, 1.5, 2].map((f) => Math.round(angle(f)))).toEqual([170, 180, 170, 170, 170])
  })

  it('comes back calm when it was hidden by making it nothing', () => {
    for (const size of [0, 0.001]) for (const loop of [false, true]) {
      const rig = tank()
      const clip = clipOf(30, 4, { 'Body|q': () => about(Y, 70), 'Body|s': (t) => [1, 1, 1].map((x) => (t >= 1 && t <= 2 ? x * size : x)) }, loop)
      const m = swing(rig, clip, [spring('Turret')])
      const seen = Array.from({ length: 121 }, (_, f) => f).filter((f) => f < 30 || f > 60)
      for (const f of seen) expect(off(m, rig, 'Turret', f).length() / DEG, `frame ${f}, made ${size}`).toBeLessThan(0.1)
    }
  })

  it('turns evenly inside a part that is stretched, and its swing never jerks there', () => {
    const rig = tank()
    const body = rig.nodes[rig.byKey.get('Body')!]!
    for (const k of [body.object.scale, body.rest.s]) k.set(1, 2, 0.5)
    const tilted = v(0.3, 1, 0.2).normalize()
    const clip = clipOf(60, 3, { 'Turret|q': (t) => about(tilted, 300 * t) })
    const turret = rig.nodes[rig.byKey.get('Turret')!]!.object
    const faces = Array.from({ length: 181 }, (_, f) => { applyPose(rig, clip, f); return worldRot(turret) })
    for (const [f, q] of faces.entries()) {
      expect(q.length()).toBeCloseTo(1, 9)
      if (f) expect(q.angleTo(faces[f - 1]!) / DEG, `frame ${f}`).toBeLessThan(15)
    }
    const x = Array.from({ length: 181 }, (_, f) => off(swing(rig, clip, [spring('Turret')]), rig, 'Turret', f))
    for (let f = 1; f < 181; f++) expect(x[f]!.distanceTo(x[f - 1]!) / DEG, `frame ${f}`).toBeLessThan(15)
  })

  it('swings the right way in a part that is mirrored', () => {
    const plain = tank()
    const flipped = tank()
    const body = flipped.nodes[flipped.byKey.get('Body')!]!
    body.object.scale.x = -1
    body.rest.s.x = -1
    const clip = clipOf(60, 1, { 'Body|p': (t) => [0, 0.5, 2 * smooth((t - 0.2) / 0.2)] })
    for (const rig of [plain, flipped]) {
      const m = swing(rig, clip, [spring('Rod')])
      applyPose(rig, clip, 16, { springs: m })
      const o = rig.nodes[rig.byKey.get('Rod')!]!.object
      expect(v(0, 0.5, 0).applyMatrix4(o.matrixWorld).sub(worldPos(o)).z).toBeLessThan(-0.05)
    }
  })
})
