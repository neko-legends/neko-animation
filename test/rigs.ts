import { Bone, Group, Quaternion, Vector3 } from 'three'
import { turnInWorld, worldPos } from '../src/core/ik'
import { makeMannequin } from '../src/core/mannequin'
import { buildRig, type Rig } from '../src/core/rig'

const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z)

/** The same body built by someone else: other names, other bone axes, 0.6 times the size in centimetres, facing sideways, arms down. */
export function stranger(): Rig {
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
  const made: Bone[] = []
  from.nodes.forEach((n, i) => {
    const b = new Bone()
    b.name = names.get(i) ?? n.label
    ;(n.parent < 0 ? root : made[n.parent]!).add(b)
    made.push(b)
    b.position.copy(b.parent!.worldToLocal(worldPos(n.object).applyQuaternion(yaw).multiplyScalar(60)))
    b.updateMatrixWorld(true)
    const own = new Quaternion().setFromAxisAngle(v(Math.sin(i), Math.cos(i * 2), 0.5).normalize(), i)
    b.quaternion.copy(b.parent!.getWorldQuaternion(new Quaternion()).invert().multiply(own))
    b.updateMatrixWorld(true)
  })
  return buildRig(root)
}
