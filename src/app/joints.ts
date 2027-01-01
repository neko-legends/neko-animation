import type { Fault } from '../core/joints'
import { JOINT_KINDS, type Direction, type JointKind, type JointLimit, type Reading } from '../core/limits'
import { h, toast } from './dom'
import type { Editor } from './editor'

const HINGES: readonly (readonly [string, Direction])[] = [['Forward and back', [1, 0, 0]], ['Left and right', [0, 1, 0]], ['Tilt sideways', [0, 0, -1]]]
const SLIDES: readonly (readonly [string, Direction])[] = [['Up and down', [0, 1, 0]], ['Left and right', [1, 0, 0]], ['Forward and back', [0, 0, 1]]]
const KIND_NAMES: Readonly<Record<JointKind, string>> = { free: 'Free', hinge: 'Hinge', ball: 'Ball', slider: 'Slider', fixed: 'Fixed' }

const tidy = (x: number): number => Math.round(x * 10) / 10 + 0
const field = (label: string, title: string, step: number, change: (v: number) => void) => {
  const input = h('input', { type: 'number', step: String(step), 'aria-label': title, title })
  input.addEventListener('change', () => { if (input.value !== '' && Number.isFinite(Number(input.value))) change(Number(input.value)) })
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur() })
  return { el: h('label', { class: 'num', title }, h('span', {}, label), input), set: (v: number) => { if (document.activeElement !== input) input.value = String(tidy(v)) } }
}
const button = (label: string, title: string, fn: () => void): HTMLButtonElement => h('button', { type: 'button', title, onclick: fn }, label)

/** How far joints go: the switch, the selected joint, and finding and repairing broken ones. */
export function jointSection(ed: Editor): { el: HTMLElement; update: () => void } {
  const keep = h('input', { type: 'checkbox', onchange: () => ed.setNatural(keep.checked) })
  const kind = h('select', { 'aria-label': 'Kind of joint', title: 'Which way this bone can move', onchange: () => choose(kind.value) })
  const readings = h('div', { class: 'readings' })
  const setup = h('div', { class: 'joint-setup' })
  const held = h('p', { class: 'hint bad', role: 'status' })
  const chosen = h('div', {}, h('div', { class: 'fields' }, kind), readings, setup)
  const found = h('div', { class: 'faults' })
  const check = button('Check', 'Finds joints that bend further than they can in this animation', () => {
    const all = ed.checkJoints()
    list(all)
    toast(all.length ? `${all.length} ${all.length === 1 ? 'joint goes' : 'joints go'} too far.` : 'All joints are fine.')
  })
  const fix = button('Fix joints', 'Brings them back to where they can go, on the chosen frames only. Choose frames with Shift on the ruler.', () => {
    try {
      const { fixed, left } = ed.fixJoints()
      list(ed.checkJoints())
      toast(fixed.length ? `${fixed.length} ${fixed.length === 1 ? 'joint' : 'joints'} repaired.${left.length ? ` ${left.length} held by a pin.` : ''}` : left.length ? 'What is left is held by a pin. Move the pin or the body.' : 'There was nothing to repair on these frames.', !fixed.length && left.length > 0)
    } catch (e) { toast(e instanceof Error ? e.message : String(e), true) }
  })
  const list = (faults: readonly Fault[]): void => {
    found.replaceChildren(...faults.slice(0, 12).map((f) => button(`${f.joint} ${f.says} ${Math.round(f.by)}${f.unit}, frames ${f.from} to ${f.to}`, 'Go there', () => { ed.setFrame(f.worst); ed.select(f.node) })), ...(faults.length > 12 ? [h('p', { class: 'hint' }, `And ${faults.length - 12} more.`)] : []))
  }

  const change = (limit: JointLimit | undefined): void => {
    try { ed.setJoint(ed.selected, limit) } catch (e) { toast(e instanceof Error ? e.message : String(e), true) }
  }
  const choose = (k: string): void => {
    const i = ed.selected
    if (k === 'natural' || (k === 'free' && !ed.limits.isNatural(i))) change(undefined)
    else if (k === 'free' || k === 'fixed') change({ kind: k })
    else if (k === 'ball') change({ kind: 'ball', tip: 45, twist: 45 })
    else if (k === 'hinge') change(ed.limits.hingeLike(i))
    else {
      const now = ed.jointNow(i, 'slider', [0, 1, 0])
      change({ kind: 'slider', axis: [0, 1, 0], from: Math.min(0, now), to: Math.max(10, now) })
    }
  }

  let numbers: { set: (v: number) => void }[] = []
  let ranges: HTMLElement[] = []
  const showReadings = (all: readonly Reading[]): void => {
    numbers = []
    ranges = []
    readings.replaceChildren(...all.map((r) => {
      const f = field(r.name, `${r.name} of this joint`, 1, (v) => ed.turnJoint(ed.selected, r.name, v))
      if (!r.typed) f.el.querySelector('input')!.disabled = true
      numbers.push(f)
      const range = h('span', { class: 'dim' })
      ranges.push(range)
      return h('div', { class: 'reading' }, f.el, range)
    }))
  }
  let ends: { set: (v: number) => void }[] = []
  const showSetup = (own: JointLimit | undefined): void => {
    ends = []
    if (!own || own.kind === 'free' || own.kind === 'fixed') return setup.replaceChildren()
    const now = (): JointLimit => ed.jointOf(ed.selected) ?? own
    if (own.kind === 'ball') {
      const tip = field('Tips °', 'How far it tips to any side', 5, (v) => change({ ...(now() as typeof own), tip: Math.abs(v) }))
      const twist = field('Twists °', 'How far it twists to either side', 5, (v) => change({ ...(now() as typeof own), twist: Math.abs(v) }))
      ends = [tip, twist]
      return setup.replaceChildren(h('div', { class: 'fields' }, tip.el, twist.el))
    }
    const ways = own.kind === 'hinge' ? HINGES : SLIDES
    const known = ways.findIndex(([, v]) => v.every((x, k) => Math.abs(x - own.axis[k]!) < 1e-6))
    const way = h('select', { 'aria-label': 'Direction', title: 'As the character or machine stands in its resting pose', onchange: () => { const w = ways[Number(way.value)]; if (w) change({ ...(now() as typeof own), axis: w[1] }) } },
      ...ways.map(([t], k) => h('option', { value: String(k), selected: k === known }, t)), ...(known < 0 ? [h('option', { value: '-1', selected: true }, 'Its own direction')] : []))
    const unit = own.kind === 'hinge' ? '°' : 'cm'
    const end = (key: 'from' | 'to', label: string) => {
      const set = (v: number): void => change({ ...(now() as typeof own), [key]: v })
      const f = field(`${label} ${unit}`, `${label}, counted from the resting pose`, own.kind === 'hinge' ? 5 : 1, set)
      ends.push(f)
      return h('div', { class: 'fields' }, f.el, button('From pose', `Take the pose on screen as this end`, () => { const o = now() as typeof own; set(ed.jointNow(ed.selected, o.kind, o.axis)) }))
    }
    setup.replaceChildren(h('div', { class: 'fields' }, way), end('from', 'From'), end('to', 'To'))
  }

  let shown = ''
  let clip = ''
  return {
    el: h('section', { class: 'joints' }, h('h2', {}, 'Joints'),
      h('label', { class: 'check', title: 'Knees, elbows, necks and wrists only go as far as they really can, and so do joints you set yourself. Off: full freedom.' }, keep, 'Keep joints natural'),
      chosen, held, h('div', { class: 'row' }, check, fix), found),
    update: () => {
      keep.checked = ed.natural
      if (clip !== ed.clip.id) { clip = ed.clip.id; found.replaceChildren() }
      check.disabled = fix.disabled = !ed.natural || !ed.limits.nodes.length
      const i = ed.selected
      chosen.hidden = i < 0
      // Only the strongest one: the rest usually follows from it.
      const s = [...ed.stopped].filter((x) => x.by > (x.unit === '°' ? 0.5 : 0.05)).sort((a, b) => b.by - a.by)[0]
      held.hidden = !s
      if (s) held.textContent = `${s.joint} ${s.says}: stopped at ${Math.round(s.limit)}${s.unit}, ${Math.round(s.by)}${s.unit} short.`
      if (i < 0) { shown = ''; return }
      const own = ed.jointOf(i)
      const natural = ed.limits.isNatural(i)
      const all = ed.limits.read(i)
      const key = [i, ed.rig.nodes[i]!.key, natural, own?.kind, own && 'axis' in own ? own.axis.join() : '', all.map((r) => r.name).join()].join('|')
      if (key !== shown) {
        shown = key
        kind.replaceChildren(...(natural ? [h('option', { value: 'natural' }, 'Natural')] : []), ...JOINT_KINDS.map((k) => h('option', { value: k }, KIND_NAMES[k])))
        kind.value = own?.kind ?? (natural ? 'natural' : 'free')
        showReadings(all)
        showSetup(own)
      }
      all.forEach((r, k) => {
        numbers[k]!.set(r.value)
        ranges[k]!.textContent = ed.natural ? `${Math.round(r.from)} to ${Math.round(r.to)}${r.unit}` : 'free'
      })
      if (own?.kind === 'ball') [own.tip, own.twist].forEach((v, k) => ends[k]?.set(v))
      if (own && 'axis' in own) [own.from, own.to].forEach((v, k) => ends[k]?.set(v))
    },
  }
}
