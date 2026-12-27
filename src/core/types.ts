/** How a key travels to the next one. */
export type Ease = 'auto' | 'linear' | 'smooth' | 'in' | 'out' | 'hold'
export const EASES: readonly Ease[] = ['auto', 'smooth', 'in', 'out', 'linear', 'hold']

export interface Key {
  /** Frame number (whole). */
  readonly f: number
  readonly v: readonly number[]
  readonly e: Ease
}

export type Track = readonly Key[]

/** Which value of a node a track drives: rotation, position, scale, or a face shape's weight. */
export type Channel = 'q' | 'p' | 's' | 'w'

/** A hand or foot held at one spot in the scene, from `start` up to (not including) `end`. */
export interface Pin {
  readonly id: string
  readonly limb: string
  readonly start: number
  /** null = until the clip ends. */
  readonly end: number | null
  readonly pos: readonly [number, number, number]
  readonly rot: readonly [number, number, number, number]
  /** Also hold the angle of the hand or foot, not only its place. */
  readonly lockRot: boolean
  /** Frames to ease into and out of the pin. */
  readonly ease: number
}

/** From frame `f` on, a prop is somewhere else than its usual place: on another bone, or gone (null). */
export interface Hold {
  readonly prop: string
  readonly f: number
  readonly bone: string | null
  readonly at: readonly [number, number, number]
  readonly turn: readonly [number, number, number]
}

export interface Clip {
  readonly id: string
  readonly name: string
  readonly fps: number
  /** Last frame. A clip of length 30 at 30 fps lasts one second. */
  readonly length: number
  readonly loop: boolean
  /** Keyed by `trackId()`. Tracks are never changed in place, so undo can share them. */
  readonly tracks: Readonly<Record<string, Track>>
  readonly pins: readonly Pin[]
  /** Changes of hands for props, in order of time. Before the first one a prop is where it usually hangs. */
  readonly holds?: readonly Hold[]
}

export const trackId = (node: string, channel: Channel): string => `${node}|${channel}`

export function parseTrackId(id: string): { node: string; channel: Channel } {
  const at = id.lastIndexOf('|')
  return { node: id.slice(0, at), channel: id.slice(at + 1) as Channel }
}

let counter = 0
export const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`
