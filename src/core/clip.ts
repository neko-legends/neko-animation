import { setKey } from './curve'
import { newId, parseTrackId, type Clip, type Ease, type Pin, type Track } from './types'

export function emptyClip(name: string, fps = 30, length = 60): Clip {
  return { id: newId('clip'), name, fps, length, loop: true, tracks: {}, pins: [] }
}

export function withTrack(clip: Clip, id: string, track: Track | undefined): Clip {
  const tracks = { ...clip.tracks }
  if (track && track.length) tracks[id] = track
  else delete tracks[id]
  return { ...clip, tracks }
}

/**
 * Writes one key. A brand-new track keyed after frame 0 also gets its resting value at frame 0,
 * so the first pose you make later in the clip moves there instead of replacing the start.
 */
export function writeKey(clip: Clip, id: string, f: number, v: readonly number[], rest?: readonly number[]): Clip {
  let track = clip.tracks[id]
  if (!track && f > 0 && rest) track = setKey(undefined, 0, rest)
  return withTrack(clip, id, setKey(track, f, v))
}

/** A key is named by its track and frame. */
export const keyName = (id: string, f: number): string => `${id}@${f}`
export function parseKeyName(name: string): { id: string; f: number } {
  const at = name.lastIndexOf('@')
  return { id: name.slice(0, at), f: Number(name.slice(at + 1)) }
}

export function deleteKeys(clip: Clip, names: ReadonlySet<string>): Clip {
  const tracks: Record<string, Track> = {}
  for (const [id, track] of Object.entries(clip.tracks)) {
    const left = track.filter((k) => !names.has(keyName(id, k.f)))
    if (left.length) tracks[id] = left.length === track.length ? track : left
  }
  return { ...clip, tracks }
}

/** Moves keys by whole frames. A moved key replaces one already sitting where it lands. */
export function moveKeys(clip: Clip, names: ReadonlySet<string>, delta: number): { clip: Clip; names: Set<string> } {
  const frames = [...names].map((n) => parseKeyName(n).f)
  const d = Math.max(-Math.min(...frames), Math.min(clip.length - Math.max(...frames), Math.round(delta)))
  if (!names.size || !d) return { clip, names: new Set(names) }
  const moved = new Set<string>()
  const tracks: Record<string, Track> = {}
  for (const [id, track] of Object.entries(clip.tracks)) {
    const going = track.filter((k) => names.has(keyName(id, k.f)))
    if (!going.length) {
      tracks[id] = track
      continue
    }
    let next: Track = track.filter((k) => !names.has(keyName(id, k.f)))
    for (const k of going) {
      next = setKey(next, k.f + d, k.v, k.e)
      moved.add(keyName(id, k.f + d))
    }
    tracks[id] = next
  }
  return { clip: { ...clip, tracks }, names: moved }
}

export function setEase(clip: Clip, names: ReadonlySet<string>, e: Ease): Clip {
  const tracks: Record<string, Track> = {}
  for (const [id, track] of Object.entries(clip.tracks)) {
    tracks[id] = track.some((k) => names.has(keyName(id, k.f))) ? track.map((k) => (names.has(keyName(id, k.f)) ? { ...k, e } : k)) : track
  }
  return { ...clip, tracks }
}

export interface CopiedKeys {
  readonly items: readonly { id: string; f: number; v: readonly number[]; e: Ease }[]
}

export function copyKeys(clip: Clip, names: ReadonlySet<string>): CopiedKeys {
  const items = [...names].flatMap((n) => {
    const { id, f } = parseKeyName(n)
    const k = clip.tracks[id]?.find((x) => x.f === f)
    return k ? [{ id, f, v: k.v, e: k.e }] : []
  })
  const first = Math.min(...items.map((i) => i.f))
  return { items: items.map((i) => ({ ...i, f: i.f - first })) }
}

export function pasteKeys(clip: Clip, copied: CopiedKeys, at: number): { clip: Clip; names: Set<string> } {
  const names = new Set<string>()
  let next = clip
  for (const i of copied.items) {
    const f = at + i.f
    if (f > clip.length) continue
    next = withTrack(next, i.id, setKey(next.tracks[i.id], f, i.v, i.e))
    names.add(keyName(i.id, f))
  }
  return { clip: next, names }
}

export function keyFrames(clip: Clip): number[] {
  const all = new Set<number>()
  for (const t of Object.values(clip.tracks)) for (const k of t) all.add(k.f)
  return [...all].sort((a, b) => a - b)
}

/** Changes the last frame, dropping keys and pins that would fall outside. */
export function setLength(clip: Clip, length: number): Clip {
  const n = Math.max(1, Math.min(100000, Math.round(length)))
  const tracks: Record<string, Track> = {}
  for (const [id, t] of Object.entries(clip.tracks)) {
    const left = t.filter((k) => k.f <= n)
    if (left.length) tracks[id] = left.length === t.length ? t : left
  }
  const pins = clip.pins.filter((p) => p.start <= n).map((p) => (p.end !== null && p.end > n ? { ...p, end: null } : p))
  return { ...clip, length: n, tracks, pins }
}

/** Changes the frame rate and keeps the timing: a key at one second stays at one second. */
export function setFps(clip: Clip, fps: number): Clip {
  const to = Math.max(1, Math.min(240, Math.round(fps)))
  const s = to / clip.fps
  if (s === 1) return clip
  const tracks: Record<string, Track> = {}
  for (const [id, t] of Object.entries(clip.tracks)) {
    let next: Track = []
    for (const k of t) next = setKey(next, k.f * s, k.v, k.e)
    tracks[id] = next
  }
  const at = (f: number): number => Math.round(f * s)
  return {
    ...clip,
    fps: to,
    length: Math.max(1, at(clip.length)),
    tracks,
    pins: clip.pins.map((p) => ({ ...p, start: at(p.start), end: p.end === null ? null : Math.max(at(p.start) + 1, at(p.end)) })),
  }
}

// ---------- pins ----------

export const pinEnd = (clip: Clip, pin: Pin): number => pin.end ?? clip.length + 1

export const pinAt = (clip: Clip, limb: string, f: number): Pin | undefined =>
  clip.pins.find((p) => p.limb === limb && f >= p.start && f < pinEnd(clip, p))

/** Adds a pin and trims any other pin of the same limb that it runs into. */
export function addPin(clip: Clip, pin: Omit<Pin, 'id'>): Clip {
  const next = clip.pins.filter((p) => p.limb === pin.limb && p.start > pin.start).sort((a, b) => a.start - b.start)[0]
  const end = next && pinEnd(clip, { ...pin, id: '' }) > next.start ? next.start : pin.end
  const others = clip.pins
    .filter((p) => p.limb !== pin.limb || p.start !== pin.start)
    .map((p) => (p.limb === pin.limb && p.start < pin.start && pinEnd(clip, p) > pin.start ? { ...p, end: pin.start } : p))
  return { ...clip, pins: [...others, { ...pin, end, id: newId('pin') }] }
}

export const updatePin = (clip: Clip, id: string, change: Partial<Pin>): Clip => ({
  ...clip,
  pins: clip.pins.map((p) => (p.id === id ? { ...p, ...change, id } : p)),
})

export const removePin = (clip: Clip, id: string): Clip => ({ ...clip, pins: clip.pins.filter((p) => p.id !== id) })

/** Lets a pin go at frame `f`. Letting go where it starts removes it. */
export function releasePin(clip: Clip, id: string, f: number): Clip {
  const pin = clip.pins.find((p) => p.id === id)
  if (!pin) return clip
  return f <= pin.start ? removePin(clip, id) : updatePin(clip, id, { end: Math.round(f) })
}

/** 0 = the animation decides, 1 = fully held. */
export function pinWeight(clip: Clip, pin: Pin, f: number): number {
  const end = pinEnd(clip, pin)
  const ramp = (x: number): number => x * x * (3 - 2 * x)
  if (f >= pin.start && f < end) return 1
  if (pin.ease <= 0) return 0
  if (f < pin.start) return f > pin.start - pin.ease ? ramp(1 - (pin.start - f) / pin.ease) : 0
  return f < end + pin.ease ? ramp(1 - (f - end) / pin.ease) : 0
}

export const isRotation = (id: string): boolean => parseTrackId(id).channel === 'q'
