import { Quaternion, Vector3 } from 'three'
import { FINGERS, type Finger } from './names'
import type { HumanSlot, Rig } from './rig'

export type HandShape = Readonly<Record<Finger, number>>

/** 0 = as modelled, 1 = fully closed. */
export const HAND_SHAPES: Readonly<Record<string, HandShape>> = {
  Open: { thumb: 0, index: 0, middle: 0, ring: 0, little: 0 },
  Relaxed: { thumb: 0.15, index: 0.2, middle: 0.27, ring: 0.33, little: 0.38 },
  Fist: { thumb: 0.8, index: 1, middle: 1, ring: 1, little: 1 },
  Grip: { thumb: 0.75, index: 0.72, middle: 0.78, ring: 0.82, little: 0.86 },
  Point: { thumb: 0.7, index: 0, middle: 1, ring: 1, little: 1 },
  Peace: { thumb: 0.8, index: 0, middle: 0, ring: 1, little: 1 },
  'Thumb up': { thumb: 0, index: 1, middle: 1, ring: 1, little: 1 },
}

const BEND = [72, 92, 62]
const THUMB_BEND = [22, 35, 48]

/** Local rotations that give a hand this shape. Works out each finger's hinge from the model itself. */
export function handPose(rig: Rig, side: 'left' | 'right', shape: HandShape): Map<number, Quaternion> {
  const out = new Map<number, Quaternion>()
  const joint = (finger: Finger, k: number): number | undefined => rig.human.get(`${side}:${finger}${k}` as HumanSlot)
  const at = (i: number): Vector3 => rig.nodes[i]!.restWorldP
  const hand = rig.human.get(`${side}:hand`)
  const index = joint('index', 1)
  const outer = joint('little', 1) ?? joint('ring', 1) ?? joint('middle', 1)
  if (hand === undefined || index === undefined || outer === undefined) return out
  const across = at(index).clone().sub(at(outer)).normalize()
  const along = at(joint('middle', 1) ?? index).clone().sub(at(hand)).normalize()
  const palm = new Vector3().crossVectors(along, across).multiplyScalar(side === 'left' ? 1 : -1).normalize()

  for (const finger of FINGERS) {
    const joints = [1, 2, 3].map((k) => joint(finger, k)).filter((i): i is number => i !== undefined)
    joints.forEach((i, k) => {
      const next = joints[k + 1]
      const before = joints[k - 1]
      const dir = next !== undefined ? at(next).clone().sub(at(i)) : before !== undefined ? at(i).clone().sub(at(before)) : along.clone()
      const toward = finger === 'thumb' ? palm.clone().multiplyScalar(0.6).addScaledVector(across, -1) : palm
      const axis = new Vector3().crossVectors(dir, toward)
      if (axis.length() < 1e-9) return
      const node = rig.nodes[i]!
      axis.normalize().applyQuaternion(node.restWorldQ.clone().invert())
      const degrees = (finger === 'thumb' ? THUMB_BEND : BEND)[k] ?? 40
      out.set(i, node.rest.q.clone().multiply(new Quaternion().setFromAxisAngle(axis, (degrees * shape[finger] * Math.PI) / 180)))
    })
  }
  return out
}
