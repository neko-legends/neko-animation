import {
  BufferGeometry, Float32BufferAttribute, Group, MathUtils, Matrix4, Mesh, MeshStandardMaterial, Quaternion, SphereGeometry, TorusGeometry, Vector3, LatheGeometry, Vector2, type Material,
} from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { addPin, emptyClip, writeKey } from './clip'
import type { ProjectState } from './project'
import { customLimb, type Rig } from './rig'
import type { Spring } from './springs'
import { trackId, type Clip, type Ease } from './types'

/** Name of the built-in walker, which its project files keep instead of a model. */
export const MACHINE = 'Walker'

type V = readonly [number, number, number]
type Look = 'shell' | 'accent' | 'dark' | 'glow'
type Shape = (u: number, v: number) => Vector3

// ---------- shapes ----------

/** A smooth skin over a formula, with its normals taken from the formula too, so there is no seam. */
function skin(at: Shape, nu: number, nv: number): BufferGeometry {
  const [points, normals, index]: [number[], number[], number[]] = [[], [], []]
  const H = 1e-3
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const [u, v] = [i / nu, j / nv]
    // Beside the poles, where every point is the same one.
    const w = MathUtils.clamp(v, 2 * H, 1 - 2 * H)
    const n = at(u + H, w).sub(at(u - H, w)).cross(at(u, w + H).sub(at(u, w - H))).normalize()
    points.push(...at(u, v).toArray())
    normals.push(...n.toArray())
    if (i === nu || j === nv) continue
    const a = j * (nu + 1) + i
    index.push(a, a + 1, a + nu + 2, a, a + nu + 2, a + nu + 1)
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(points, 3))
  g.setAttribute('normal', new Float32BufferAttribute(normals, 3))
  g.setIndex(index)
  return g
}
const pow = (x: number, e: number): number => Math.sign(x) * Math.abs(x) ** e

/** Between a ball (1) and a box with round edges (0.4). `around` starts at the front and goes to its left. */
const pebble = (size: V, middle: V, up = 0.8, round = 0.8) => (around: number, high: number, out = 0): Vector3 => {
  const c = pow(Math.cos(high), up)
  const p = new Vector3(size[0] * c * pow(Math.sin(around), round), size[1] * pow(Math.sin(high), up), size[2] * c * pow(Math.cos(around), round))
  const n = new Vector3(p.x / size[0] ** 2, p.y / size[1] ** 2, p.z / size[2] ** 2).normalize()
  return p.addScaledVector(n, out).add(new Vector3(...middle))
}
type Pebble = ReturnType<typeof pebble>
const whole = (p: Pebble): BufferGeometry => skin((u, v) => p(u * Math.PI * 2, (v - 0.5) * Math.PI), 40, 22)
/** A panel that rises out of a pebble with soft edges. Angles in degrees. */
const panel = (p: Pebble, [a0, a1]: readonly [number, number], [h0, h1]: readonly [number, number], rise: number, square = 4): BufferGeometry => skin((u, v) => {
  const r = Math.max(Math.abs(u * 2 - 1), Math.abs(v * 2 - 1))
  // The grid is bent into a rounded shape.
  const [x, y] = [u * 2 - 1, v * 2 - 1]
  const k = r > 1e-9 ? r / (Math.abs(x) ** square + Math.abs(y) ** square) ** (1 / square) : 1
  const edge = 1 - r ** 6
  return p(MathUtils.lerp(a0, a1, (x * k + 1) / 2) * MathUtils.DEG2RAD, MathUtils.lerp(h0, h1, (y * k + 1) / 2) * MathUtils.DEG2RAD, rise * edge - 0.004)
}, 15, 15)

/** Turned on a lathe: pairs of radius and height, from the bottom up. */
const lathe = (profile: readonly (readonly [number, number])[], sides = 24): BufferGeometry => {
  // Corners get a small round edge, so they catch the light.
  const pts = profile.map(([r, y]) => new Vector2(r, y))
  const soft: Vector2[] = []
  pts.forEach((p, k) => {
    const [a, b] = [pts[k - 1], pts[k + 1]]
    if (!a || !b) return soft.push(p)
    const cut = Math.min(0.012, a.distanceTo(p) * 0.4, b.distanceTo(p) * 0.4)
    const [s, e] = [p.clone().add(a.clone().sub(p).setLength(cut)), p.clone().add(b.clone().sub(p).setLength(cut))]
    for (const t of [0, 0.5, 1]) soft.push(s.clone().multiplyScalar((1 - t) ** 2).addScaledVector(p, 2 * t * (1 - t)).addScaledVector(e, t * t))
    return 0
  })
  const g = new LatheGeometry(soft, sides)
  g.deleteAttribute('uv')
  return g
}
const ball = (r: number, at: V, size: V = [1, 1, 1]): BufferGeometry => new SphereGeometry(r, 20, 12).scale(...(size as [number, number, number])).translate(...(at as [number, number, number]))
/** Stands something made along Y between two points. */
const between = (g: BufferGeometry, a: V, b: V): BufferGeometry => {
  const [from, to] = [new Vector3(...a), new Vector3(...b)]
  return g.applyMatrix4(new Matrix4().compose(from, new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), to.sub(from).normalize()), new Vector3(1, 1, 1)))
}
/** A cat ear: a soft leaf with a hollow front. */
const ear = (hollow: boolean): BufferGeometry => skin((u, v) => {
  const a = u * Math.PI * 2
  const w = (1 - v) ** 0.8 * (1 + 0.5 * v) * (hollow ? 0.66 : 1)
  const y = (hollow ? 0.012 : 0) + v * (hollow ? 0.1 : 0.135)
  return new Vector3(0.062 * w * pow(Math.cos(a), 0.9), y, -0.024 * w * pow(Math.sin(a), 0.9) + (hollow ? 0.012 * (1 - v * 0.6) : 0) - 0.01 * v * v)
}, 20, 10)

// ---------- the walker ----------

const LEGS = [['Front left', 1, 1], ['Front right', -1, 1], ['Back left', 1, -1], ['Back right', -1, -1]] as const
const HIGH = 0.56

/** A small friendly walker with a turret, made in code like the mannequin, so it is free to use too. Metres. */
export function makeMachine(): Group {
  const looks: Record<Look, MeshStandardMaterial> = {
    shell: new MeshStandardMaterial({ name: 'Shell', color: '#f4ecdf', roughness: 0.42, metalness: 0.05 }),
    accent: new MeshStandardMaterial({ name: 'Coral', color: '#ff7f8e', roughness: 0.38, metalness: 0.05 }),
    dark: new MeshStandardMaterial({ name: 'Joints', color: '#3d4160', roughness: 0.5, metalness: 0.25 }),
    glow: new MeshStandardMaterial({ name: 'Glow', color: '#8ff4ff', emissive: '#39d5f0', emissiveIntensity: 0.9, roughness: 0.2 }),
  }
  const root = new Group()
  root.name = MACHINE
  const made = new Map<string, { mesh: Mesh; at: V }>()
  /** One part, with its pivot at `at` in the scene and its shapes measured from there. */
  const part = (name: string, on: string | undefined, at: V, shapes: Partial<Record<Look, BufferGeometry[]>>): void => {
    const used = (Object.keys(looks) as Look[]).filter((k) => shapes[k]?.length)
    const plain = used.map((k) => mergeGeometries(shapes[k]!.map((g) => { const x = g.index ? g : g; x.deleteAttribute('uv'); return x }))!)
    const material: Material | Material[] = used.length === 1 ? looks[used[0]!] : used.map((k) => looks[k])
    const mesh = new Mesh(used.length === 1 ? plain[0]! : mergeGeometries(plain, true)!, material)
    mesh.name = name
    const from = on ? made.get(on)!.at : [0, 0, 0]
    mesh.position.set(at[0] - from[0]!, at[1] - from[1]!, at[2] - from[2]!)
    ;(on ? made.get(on)!.mesh : root).add(mesh)
    made.set(name, { mesh, at })
  }

  // The body: a low pebble with a coral belt, a dark belly, a lamp in front and two exhausts behind.
  const hull = pebble([0.3, 0.125, 0.36], [0, 0, 0], 0.72, 0.8)
  const pipe = (x: number): BufferGeometry => between(lathe([[0, 0], [0.036, 0], [0.036, 0.085], [0.047, 0.09], [0.047, 0.12], [0.032, 0.12], [0.032, 0.07], [0, 0.07]], 24), [x, 0.035, -0.3], [x, 0.075, -0.42])
  part('Body', undefined, [0, HIGH, 0], {
    shell: [whole(hull)],
    accent: [
      panel(hull, [-32, 32], [14, 46], 0.02), panel(hull, [58, 122], [10, 40], 0.016), panel(hull, [-122, -58], [10, 40], 0.016),
      between(lathe([[0.05, 0], [0.052, 0.014], [0.036, 0.022]], 20), [0, -0.01, 0.35], [0, -0.012, 0.4]),
    ],
    dark: [
      whole(pebble([0.255, 0.1, 0.31], [0, -0.055, 0], 0.75, 0.8)), pipe(0.085), pipe(-0.085),
      lathe([[0.2, 0.06], [0.2, 0.128], [0.175, 0.142], [0, 0.142]], 36),
      ...LEGS.map(([, x, z]) => ball(0.075, [0.235 * x, -0.005, 0.235 * z])),
    ],
    glow: [ball(0.038, [0, -0.011, 0.36], [1, 1, 0.55])],
  })

  // The turret: a head with a visor and two friendly eyes, and the gun where a nose would be.
  const top = HIGH + 0.142
  const head = pebble([0.235, 0.15, 0.25], [0, 0.145, 0], 0.74, 0.86)
  const eye = (side: number): BufferGeometry => panel(head, side > 0 ? [17, 37] : [-37, -17], [6, 34], 0.03, 2.4)
  part('Turret', 'Body', [0, top, 0], {
    shell: [whole(head)],
    accent: [
      panel(head, [150, 210], [-8, 34], 0.02),
      between(lathe([[0.07, 0], [0.074, 0.02], [0.064, 0.052], [0.05, 0.058]], 26), [0, 0.075, 0.195], [0, 0.075, 0.3]),
      between(lathe([[0.034, 0], [0.034, 0.016], [0.02, 0.024], [0, 0.024]], 24), [0.236, 0.13, 0.01], [0.3, 0.13, 0.01]),
      between(lathe([[0.034, 0], [0.034, 0.016], [0.02, 0.024], [0, 0.024]], 24), [-0.236, 0.13, 0.01], [-0.3, 0.13, 0.01]),
    ],
    dark: [
      panel(head, [-58, 58], [-2, 46], 0.018, 3), lathe([[0.165, -0.004], [0.172, 0.01], [0.172, 0.034], [0.15, 0.05]], 36),
      between(lathe([[0.056, 0], [0.058, 0.02], [0.046, 0.026]], 22), [0.222, 0.13, 0.01], [0.3, 0.13, 0.01]),
      between(lathe([[0.056, 0], [0.058, 0.02], [0.046, 0.026]], 22), [-0.222, 0.13, 0.01], [-0.3, 0.13, 0.01]),
      lathe([[0.021, 0.2], [0.021, 0.262], [0.012, 0.272], [0, 0.272]], 20).translate(0.13, 0, -0.12),
    ],
    glow: [eye(1), eye(-1)],
  })
  // It slides straight back into the turret when it fires.
  part('Barrel', 'Turret', [0, top + 0.075, 0.24], {
    shell: [between(lathe([[0.041, 0], [0.041, 0.13], [0.035, 0.14]], 22), [0, 0, 0], [0, 0, 1])],
    dark: [between(lathe([[0, -0.1], [0.028, -0.1], [0.028, 0.235]], 20), [0, 0, 0], [0, 0, 1])],
    accent: [between(lathe([[0.028, 0.222], [0.043, 0.23], [0.047, 0.245], [0.047, 0.295], [0.04, 0.306], [0.027, 0.306], [0.025, 0.24], [0, 0.24]], 22), [0, 0, 0], [0, 0, 1])],
  })
  // It opens backwards, about the hinge at its far edge.
  part('Hatch', 'Turret', [-0.03, top + 0.286, -0.15], {
    accent: [lathe([[0.088, -0.012], [0.09, 0.008], [0.078, 0.02], [0, 0.024]], 28).translate(0, 0, 0.09)],
    dark: [
      new TorusGeometry(0.026, 0.0065, 10, 24, Math.PI).translate(0, 0.02, 0.1),
      between(lathe([[0, 0], [0.013, 0], [0.013, 0.08], [0, 0.08]], 16), [-0.04, 0.002, 0], [0.04, 0.002, 0]),
    ],
  })
  for (const [side, x] of [['Left', 1], ['Right', -1]] as const) {
    const lean = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -0.42 * x)
    const set = (g: BufferGeometry): BufferGeometry => g.applyQuaternion(lean)
    part(`${side} ear`, 'Turret', [0.142 * x, top + 0.252, 0.03], { shell: [set(ear(false))], accent: [set(ear(true))] })
  }
  const BIT = 0.088
  for (let k = 1; k <= 6; k++) {
    const r = 0.0085 - k * 0.0009
    const last = k === 6
    part(`Antenna ${k}`, k === 1 ? 'Turret' : `Antenna ${k - 1}`, [0.13, top + 0.268 + (k - 1) * BIT, -0.12], {
      [k % 2 ? 'dark' : 'shell']: [lathe([[0, -0.002], [r, 0], [r - 0.0009, BIT], [0, BIT + 0.002]], 14), ball(r * 1.35, [0, 0, 0])],
      ...(last ? { accent: [ball(0.017, [0, BIT + 0.008, 0])] } : {}),
    })
  }

  // Four legs that go out and up, then down to a round foot.
  for (const [name, x, z] of LEGS) {
    const hip: V = [0.25 * x, HIGH - 0.005, 0.25 * z]
    const knee: V = [0.45 * x, HIGH + 0.13, 0.42 * z]
    const foot: V = [0.53 * x, 0.062, 0.49 * z]
    const from = (a: V, b: V): V => [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const [up, down] = [from(hip, knee), from(knee, foot)]
    const [long, tall] = [Math.hypot(...up), Math.hypot(...down)]
    const O: V = [0, 0, 0]
    part(`${name} thigh`, 'Body', hip, {
      dark: [ball(0.058, O), between(lathe([[0.032, 0], [0.032, long]], 20), O, up)],
      shell: [between(lathe([[0.036, 0.055], [0.056, 0.08], [0.062, 0.14], [0.054, long - 0.055], [0.04, long - 0.045]], 22), O, up)],
    })
    part(`${name} shin`, `${name} thigh`, knee, {
      dark: [ball(0.052, O), between(lathe([[0.025, 0], [0.025, tall]], 20), O, down)],
      accent: [between(lathe([[0.058, -0.012], [0.062, 0.004], [0.06, 0.02], [0.042, 0.03]], 22), O, down), between(lathe([[0.044, 0.296], [0.0525, 0.302], [0.0515, 0.336], [0.042, 0.342]], 20), O, down)],
      shell: [between(lathe([[0.034, 0.05], [0.055, 0.075], [0.06, 0.14], [0.047, 0.3], [0.042, tall - 0.14], [0.032, tall - 0.125]], 22), O, down)],
    })
    part(`${name} foot`, `${name} shin`, foot, {
      dark: [ball(0.036, O), lathe([[0, -0.062], [0.082, -0.062], [0.086, -0.05], [0.08, -0.042]], 26)],
      shell: [lathe([[0.083, -0.046], [0.08, -0.03], [0.05, -0.004], [0.034, 0.002]], 26)],
    })
  }
  return root
}

/** What it comes with: springs on everything that should swing, and two animations made with a few keys. */
export function machineState(rig: Rig): ProjectState {
  const spring = (node: string, kind: Spring['kind'], speed: number, bounce: number, amount = 1, chain = false): Spring => ({ id: `walker-${node}-${kind}`.toLowerCase().replaceAll(' ', '-'), node, kind, speed, bounce, amount, chain })
  const springs = [
    spring('Body', 'move', 2.6, 0.45), spring('Body', 'turn', 2.2, 0.5), spring('Turret', 'turn', 2, 0.45, 0.55), spring('Hatch', 'turn', 5, 0.55),
    spring('Left ear', 'turn', 5, 0.6, 0.8), spring('Right ear', 'turn', 5.5, 0.6, 0.8), spring('Antenna 1', 'turn', 3.4, 0.62, 0.7, true),
  ]
  const tips = LEGS.map(([name]) => `${name} foot`)
  const [X, Y] = [new Vector3(1, 0, 0), new Vector3(0, 1, 0)]
  const turn = (axis: Vector3, degrees: number): number[] => new Quaternion().setFromAxisAngle(axis, degrees * MathUtils.DEG2RAD).toArray()
  const at = (name: string) => rig.nodes[rig.byKey.get(name)!]!
  const keys = (clip: Clip, id: string, list: readonly (readonly [number, readonly number[], Ease?])[]): Clip => {
    let next = clip
    for (const [f, v] of list) next = writeKey(next, id, f, v)
    return { ...next, tracks: { ...next.tracks, [id]: next.tracks[id]!.map((k) => ({ ...k, e: list.find(([f]) => f === k.f)?.[2] ?? k.e })) } }
  }
  const stand = (clip: Clip): Clip => tips.reduce((c, name) => {
    const i = rig.byKey.get(name)!
    const n = rig.nodes[i]!
    return addPin(c, { limb: customLimb(rig, i)!.id, start: 0, end: null, lockRot: true, ease: 0, pos: n.restWorldP.toArray(), rot: n.restWorldQ.toArray() })
  }, clip)
  const [body, barrel] = [at('Body').rest.p, at('Barrel').rest.p]

  let look = stand(emptyClip('Look around', 60, 240))
  look = keys(look, trackId('Turret', 'q'), [[0, turn(Y, 0), 'smooth'], [24, turn(Y, 0), 'smooth'], [42, turn(Y, 58), 'smooth'], [96, turn(Y, 58), 'smooth'], [120, turn(Y, -52), 'smooth'], [176, turn(Y, -52), 'smooth'], [194, turn(Y, 0), 'smooth'], [240, turn(Y, 0), 'smooth']])

  let fire = stand({ ...emptyClip('Fire', 60, 180), loop: false })
  fire = keys(fire, trackId('Barrel', 'p'), [[0, barrel.toArray(), 'hold'], [30, barrel.toArray(), 'linear'], [33, [barrel.x, barrel.y, barrel.z - 0.15], 'smooth'], [62, barrel.toArray(), 'auto']])
  fire = keys(fire, trackId('Body', 'p'), [[0, body.toArray(), 'hold'], [30, body.toArray(), 'out'], [36, [body.x, body.y - 0.02, body.z - 0.075], 'smooth'], [58, body.toArray(), 'auto']])
  fire = keys(fire, trackId('Body', 'q'), [[0, turn(X, 0), 'hold'], [30, turn(X, 0), 'out'], [36, turn(X, -7), 'smooth'], [56, turn(X, 0), 'auto']])
  // The hatch opens backwards and cannot swing into the turret, and the barrel stays on its track.
  const joints = { Hatch: { kind: 'hinge', axis: [1, 0, 0], from: -110, to: 0 }, Barrel: { kind: 'slider', axis: [0, 0, 1], from: -16, to: 0 } } as const
  return { clips: [look, fire], active: look.id, ik: tips.map((t) => `custom:${t}`), customTips: tips, props: [], springs, natural: true, joints }
}
