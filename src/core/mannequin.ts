import {
  Bone, BufferAttribute, BufferGeometry, CapsuleGeometry, Color, ConeGeometry, Float32BufferAttribute, Group, MeshStandardMaterial,
  Matrix4, Quaternion, Skeleton, SkinnedMesh, SphereGeometry, Uint16BufferAttribute, Vector3,
} from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

type V = [number, number, number]

/** Built in code, so the app has a character to start with and no model licence to worry about. */
export function makeMannequin(): Group {
  const bones: Bone[] = []
  const place = new Map<string, V>()
  const index = new Map<string, number>()
  const bone = (name: string, parent: string | undefined, at: V): void => {
    const b = new Bone()
    b.name = name
    const from = parent ? place.get(parent)! : ([0, 0, 0] as V)
    b.position.set(at[0] - from[0], at[1] - from[1], at[2] - from[2])
    if (parent) bones[index.get(parent)!]!.add(b)
    index.set(name, bones.length)
    place.set(name, at)
    bones.push(b)
  }
  const parts: BufferGeometry[] = []
  const add = (g: BufferGeometry, name: string, color: string): void => {
    const geo = g.index ? g.toNonIndexed() : g
    const n = geo.getAttribute('position').count
    const c = new Color(color)
    const i = index.get(name)!
    geo.setAttribute('color', new Float32BufferAttribute(Array.from({ length: n }, () => [c.r, c.g, c.b]).flat(), 3))
    geo.setAttribute('skinIndex', new Uint16BufferAttribute(Array.from({ length: n }, () => [i, 0, 0, 0]).flat(), 4))
    geo.setAttribute('skinWeight', new BufferAttribute(new Float32Array(n * 4).map((_, k) => (k % 4 ? 0 : 1)), 4))
    geo.deleteAttribute('uv')
    parts.push(geo)
  }
  const limb = (name: string, a: V, b: V, r: number, color: string, flat = 1): void => {
    const [va, vb] = [new Vector3(...a), new Vector3(...b)]
    const dir = vb.clone().sub(va)
    const g = new CapsuleGeometry(r, Math.max(0.001, dir.length() - r * 0.6), 6, 18)
    g.scale(1, 1, flat)
    g.applyMatrix4(new Matrix4().compose(va.add(vb).multiplyScalar(0.5), new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir.normalize()), new Vector3(1, 1, 1)))
    add(g, name, color)
  }
  const ball = (name: string, at: V, size: V, color: string): void => {
    add(new SphereGeometry(1, 28, 20).scale(...size).translate(...at), name, color)
  }

  const skin = '#e9d9cf'
  const joint = '#7c6cf0'
  const dark = '#3b3458'

  bone('Hips', undefined, [0, 0.98, 0])
  bone('Spine', 'Hips', [0, 1.08, 0])
  bone('Chest', 'Spine', [0, 1.23, 0])
  bone('Neck', 'Chest', [0, 1.46, 0])
  bone('Head', 'Neck', [0, 1.55, 0.01])
  ball('Hips', [0, 0.97, 0], [0.15, 0.1, 0.11], skin)
  ball('Spine', [0, 1.1, 0], [0.105, 0.09, 0.085], joint)
  ball('Chest', [0, 1.3, 0], [0.165, 0.165, 0.115], skin)
  limb('Neck', [0, 1.44, 0], [0, 1.54, 0.005], 0.042, joint)
  ball('Head', [0, 1.665, 0.012], [0.115, 0.135, 0.125], skin)
  // A face, so it is always clear which way it looks.
  ball('Head', [0.045, 1.67, 0.122], [0.017, 0.028, 0.014], dark)
  ball('Head', [-0.045, 1.67, 0.122], [0.017, 0.028, 0.014], dark)
  ball('Head', [0, 1.628, 0.138], [0.01, 0.007, 0.008], '#e58aa5')

  for (const [side, s] of [['Left', 1], ['Right', -1]] as const) {
    const x = (v: V): V => [v[0] * s, v[1], v[2]]
    bone(`${side}Ear`, 'Head', x([0.065, 1.765, 0]))
    const ear = new ConeGeometry(0.045, 0.115, 20).scale(1, 1, 0.5).rotateZ(-0.32 * s).translate(0.074 * s, 1.805, 0)
    add(ear, `${side}Ear`, joint)

    bone(`${side}Shoulder`, 'Chest', x([0.05, 1.41, 0]))
    bone(`${side}UpperArm`, `${side}Shoulder`, x([0.185, 1.4, 0]))
    bone(`${side}LowerArm`, `${side}UpperArm`, x([0.455, 1.4, -0.006]))
    bone(`${side}Hand`, `${side}LowerArm`, x([0.7, 1.4, 0]))
    ball(`${side}UpperArm`, x([0.185, 1.4, 0]), [0.057, 0.057, 0.057], joint)
    limb(`${side}UpperArm`, x([0.215, 1.4, 0]), x([0.43, 1.4, -0.005]), 0.042, skin)
    ball(`${side}LowerArm`, x([0.455, 1.4, -0.006]), [0.043, 0.043, 0.043], joint)
    limb(`${side}LowerArm`, x([0.485, 1.4, -0.006]), x([0.675, 1.4, 0]), 0.034, skin)
    ball(`${side}Hand`, x([0.7, 1.4, 0]), [0.03, 0.028, 0.03], joint)
    ball(`${side}Hand`, x([0.75, 1.4, 0.002]), [0.05, 0.02, 0.043], skin)
    const fingers: [string, V, V, number][] = [
      ['Thumb', [0.725, 1.392, 0.036], [0.022, -0.006, 0.026], 0.0115],
      ['Index', [0.793, 1.402, 0.031], [0.031, 0, 0.002], 0.0095],
      ['Middle', [0.798, 1.403, 0.01], [0.034, 0, 0], 0.0095],
      ['Ring', [0.794, 1.402, -0.011], [0.031, 0, -0.001], 0.009],
      ['Little', [0.786, 1.4, -0.031], [0.024, 0, -0.002], 0.008],
    ]
    for (const [finger, at, step, r] of fingers) {
      let p = at
      for (let k = 1; k <= 3; k++) {
        const n: V = [p[0] + step[0], p[1] + step[1], p[2] + step[2]]
        bone(`${side}${finger}${k}`, k === 1 ? `${side}Hand` : `${side}${finger}${k - 1}`, x(p))
        limb(`${side}${finger}${k}`, x(p), x(n), r, k === 1 ? joint : skin)
        p = n
      }
    }

    bone(`${side}UpperLeg`, 'Hips', x([0.085, 0.93, 0]))
    bone(`${side}LowerLeg`, `${side}UpperLeg`, x([0.088, 0.51, 0.01]))
    bone(`${side}Foot`, `${side}LowerLeg`, x([0.09, 0.095, -0.012]))
    bone(`${side}Toes`, `${side}Foot`, x([0.092, 0.03, 0.095]))
    ball(`${side}UpperLeg`, x([0.085, 0.92, 0]), [0.072, 0.072, 0.072], joint)
    limb(`${side}UpperLeg`, x([0.086, 0.885, 0]), x([0.088, 0.55, 0.008]), 0.062, skin)
    ball(`${side}LowerLeg`, x([0.088, 0.51, 0.01]), [0.053, 0.053, 0.053], joint)
    limb(`${side}LowerLeg`, x([0.088, 0.47, 0.008]), x([0.09, 0.135, -0.01]), 0.045, skin)
    ball(`${side}Foot`, x([0.09, 0.095, -0.012]), [0.037, 0.037, 0.037], joint)
    ball(`${side}Foot`, x([0.091, 0.042, 0.03]), [0.043, 0.04, 0.085], skin)
    ball(`${side}Toes`, x([0.092, 0.028, 0.12]), [0.041, 0.027, 0.048], joint)
  }
  const tail: V[] = [[0, 0.98, -0.09], [0, 0.95, -0.2], [0, 0.93, -0.31], [0, 0.96, -0.42], [0, 1.03, -0.51], [0, 1.12, -0.56]]
  for (let k = 0; k < 5; k++) {
    bone(`Tail${k + 1}`, k ? `Tail${k}` : 'Hips', tail[k]!)
    limb(`Tail${k + 1}`, tail[k]!, tail[k + 1]!, 0.028 - k * 0.002, k % 2 ? skin : joint)
  }

  const geometry = mergeGeometries(parts)
  const mesh = new SkinnedMesh(geometry, new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.02 }))
  mesh.name = 'Body'
  mesh.frustumCulled = false
  const group = new Group()
  group.name = 'Mannequin'
  group.add(bones[0]!, mesh)
  group.updateMatrixWorld(true)
  mesh.bind(new Skeleton(bones))
  return group
}
