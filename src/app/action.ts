import { MathUtils, Vector3 } from 'three'
import { PARTS, partBones, SPINS, type BodyPart } from '../core/moves'
import { h, toast } from './dom'
import type { Editor } from './editor'

type Kind = 'spin' | 'speed' | 'pause' | 'cut' | 'travel' | 'face' | 'layer' | 'join' | 'still' | 'fastest'
const TOOLS: readonly (readonly [Kind, string, string])[] = [
  ['spin', 'Spin or flip', 'Turns the whole body over the chosen frames. Arms and legs keep doing what they do.'],
  ['speed', 'Speed', 'Plays the chosen frames faster or slower.'],
  ['pause', 'Pause on a hit', 'Everything stops on this frame for a moment, so a hit has weight.'],
  ['cut', 'Cut out', 'Keeps the chosen frames and drops the rest.'],
  ['travel', 'Travel', 'Makes the body cover more or less ground. 0 stays on the spot.'],
  ['face', 'Face another way', 'Turns the whole animation, with the path it takes, about the spot where it starts.'],
  ['layer', 'Borrow from another', 'Part of the body does what it does in another animation, starting at the current frame.'],
  ['join', 'Join another', 'Plays another animation after this one, from the place where this one ends.'],
  ['still', 'Hold still', 'Part of the body waits during the chosen frames and then catches up. Good for keeping a blade out in a spin.'],
  ['fastest', 'Find the fastest moment', 'Goes to the frame where the selected bone, or the prop in hand, moves fastest. That is where a hit or a throw belongs.'],
]
const PART_NAMES = PARTS.map((p) => [p, p[0]!.toUpperCase() + p.slice(1)] as const)

const num = (label: string, value: number, title: string, step = 1): { el: HTMLElement; get: () => number } => {
  const input = h('input', { type: 'number', step: String(step), value: String(value), 'aria-label': label, title })
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur() })
  return { el: h('label', { class: 'num', title }, h('span', {}, label), input), get: () => (input.value === '' || !Number.isFinite(Number(input.value)) ? value : Number(input.value)) }
}
const pick = (label: string, options: readonly (readonly [string, string])[], change?: () => void): HTMLSelectElement =>
  h('select', { 'aria-label': label, title: label, ...(change ? { onchange: change } : {}) }, ...options.map(([v, t]) => h('option', { value: v }, t)))

/** One place for the tools that work on a stretch of frames. */
export function actionSection(ed: Editor): { el: HTMLElement; update: () => void } {
  const tool = pick('Action tool', TOOLS.map(([v, t]) => [v, t]), () => show())
  const about = h('p', { class: 'hint' })
  const edge = (label: string, title: string) => {
    const input = h('input', { type: 'number', step: '1', 'aria-label': title })
    input.addEventListener('change', () => ed.setRange([Number(from.input.value), Number(to.input.value)]))
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur() })
    return { input, el: h('label', { class: 'num' }, h('span', {}, label), input) }
  }
  const [from, to] = [edge('Frames', 'First frame'), edge('to', 'Last frame')]
  const all = h('button', { type: 'button', title: 'Work on the whole animation', onclick: () => ed.setRange(undefined) }, 'All')
  const range = h('div', { class: 'fields', title: 'Or hold Shift and drag along the ruler of the timeline' }, from.el, to.el, all)

  const kind = pick('Kind of spin', [['turn', 'Turn round'], ['backflip', 'Backflip'], ['frontflip', 'Front flip'], ['side-flip', 'Side flip']], () => show())
  const turns = num('Turns', 1, 'Minus goes the other way', 0.5)
  const lean = num('Lean °', 0, 'Tips the whole circle, so a blade rises and falls as it goes round')
  const leanTo = num('Lean to °', 0, 'Which way the head goes: 0 ahead, 90 to its left, 180 back')
  const hop = num('Hop m', 0, 'How much higher the body goes halfway', 0.1)
  const go = num('Forward m', 0, 'Minus goes back', 0.1)
  const speed = num('Speed %', 50, '50 is half as fast, 200 is twice as fast', 10)
  const ramp = num('Ease', 4, 'Frames at each end over which the speed changes')
  const pause = num('Frames', 3, 'How long it stops')
  const travel = num('Travel %', 50, '100 is as it is', 10)
  const degrees = num('Degrees', 90, 'Plus turns to the character\'s left', 15)
  const other = h('select', { 'aria-label': 'Other animation' })
  const part = pick('Part of the body', PART_NAMES)
  const start = num('Its frame', 0, 'Frame of the other animation to begin with')
  const length = num('For', 20, 'How many frames of the other animation')
  const blend = num('Blend', 6, 'Frames in which one turns into the other')
  const face = h('input', { type: 'checkbox' })
  const caught = num('Catch up', 8, 'Frames it takes to catch up afterwards')
  const row = (...els: HTMLElement[]): HTMLElement => h('div', { class: 'fields' }, ...els)
  const leaning = row(lean.el, leanTo.el)
  const fields: Record<Kind, HTMLElement[]> = {
    spin: [range, row(kind, turns.el), leaning, row(hop.el, go.el)],
    speed: [range, row(speed.el, ramp.el)],
    pause: [row(pause.el)],
    cut: [range],
    travel: [range, row(travel.el)],
    face: [row(degrees.el)],
    layer: [row(other), row(part, start.el), row(length.el, blend.el)],
    join: [row(other), row(blend.el, h('label', { class: 'check', title: 'Turns the other one so the hips face the same way where they meet' }, face, 'Match facing'))],
    still: [range, row(part, caught.el)],
    fastest: [],
  }
  const chosen = () => {
    const c = ed.clips.find((x) => x.id === other.value)
    if (!c) throw new Error('There is no other animation yet. Import one, or press Duplicate.')
    return c
  }
  const bones = (): number[] => {
    const found = partBones(ed.rig, part.value as BodyPart)
    if (!found.length) throw new Error('That part was not found on this model.')
    return found
  }
  const run: Record<Kind, () => string | void> = {
    spin: () => {
      const forward = ed.rig.forward.clone().multiplyScalar(go.get())
      ed.spin({ kind: kind.value as (typeof SPINS)[number], turns: turns.get(), lean: lean.get(), leanTo: leanTo.get(), hop: hop.get(), ...(go.get() ? { travel: forward as Vector3 } : {}) })
    },
    speed: () => { ed.changeSpeed(speed.get() / 100, Math.max(0, ramp.get())); return `Now ${ed.clip.length} frames.` },
    pause: () => ed.hitPause(pause.get()),
    cut: () => { if (!ed.range) throw new Error('Choose the frames to keep: hold Shift and drag along the ruler.'); ed.cut() },
    travel: () => ed.scaleTravel(travel.get() / 100),
    face: () => ed.turnAll(degrees.get()),
    layer: () => { const c = chosen(); const a = MathUtils.clamp(Math.round(start.get()), 0, c.length - 1); ed.layer(c, { bones: bones(), at: ed.wholeFrame, from: a, to: Math.min(c.length, a + Math.max(1, Math.round(length.get()))), blend: Math.max(0, blend.get()) }) },
    join: () => { const at = ed.join(chosen(), { blend: Math.max(1, blend.get()), face: face.checked }); ed.setFrame(at); return `It starts at frame ${at}.` },
    still: () => { if (!ed.range) throw new Error('Choose the frames to wait: hold Shift and drag along the ruler.'); ed.keepStill(bones(), caught.get()) },
    fastest: () => {
      const hand = ed.rig.human.get('right:hand')
      const held = ed.props.find((p) => hand !== undefined && p.bone === ed.rig.nodes[hand]!.key)
      const bone = ed.selected >= 0 ? ed.selected : hand
      if (bone === undefined) throw new Error('Select a bone first.')
      const r = ed.measure(ed.selected < 0 && held ? { prop: held.id } : { bone })
      ed.setFrame(r.fastest)
      return `${ed.selected < 0 && held ? `The end of ${held.name}` : ed.rig.nodes[bone]!.label} moves fastest at frame ${r.fastest}: ${r.peak.toFixed(1)} m/s.`
    },
  }
  const apply = h('button', { type: 'button', class: 'primary', onclick: () => {
    try {
      const said = run[tool.value as Kind]()
      if (said) toast(said)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true)
    }
  } }, 'Apply')
  const body = h('div', { class: 'action' })
  const show = (): void => {
    const [k, , text] = TOOLS.find(([v]) => v === tool.value)!
    about.textContent = text
    leaning.hidden = kind.value !== 'turn'
    body.replaceChildren(...fields[k])
    apply.textContent = k === 'fastest' ? 'Go there' : 'Apply'
  }
  show()
  return {
    el: h('section', {}, h('h2', {}, 'Action'), h('div', { class: 'fields' }, tool), about, body, h('div', { class: 'row' }, apply)),
    update: () => {
      const [a, b] = ed.stretch
      for (const [{ input }, v] of [[from, a], [to, b]] as const) if (document.activeElement !== input) input.value = String(v)
      all.disabled = !ed.range
      const was = other.value
      const rest = ed.clips.filter((c) => c.id !== ed.clip.id)
      if (rest.map((c) => c.id + c.name).join() !== other.dataset.list) {
        other.dataset.list = rest.map((c) => c.id + c.name).join()
        other.replaceChildren(...(rest.length ? rest.map((c) => h('option', { value: c.id }, c.name)) : [h('option', { value: '' }, 'No other animation')]))
        if (rest.some((c) => c.id === was)) other.value = was
      }
    },
  }
}
