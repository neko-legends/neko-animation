import { FINGERS, type Finger } from '../core/names'
import { fan, HAND_SHAPES, type FingerPose, type HandPose, type HandSide } from '../core/hands'
import { h, icon } from './dom'
import type { Editor } from './editor'

const NS = 'http://www.w3.org/2000/svg'
const s = (tag: string, attrs: Record<string, string | number>, ...children: Element[]): SVGElement => {
  const el = document.createElementNS(NS, tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
  el.append(...children)
  return el
}
const RAD = Math.PI / 180

/** Your own left hand with the palm towards you, in a box of 200 by 226. The right hand is its mirror image. */
const DRAWN: Readonly<Record<Finger, { x: number; y: number; angle: number; long: readonly number[]; fat: number }>> = {
  thumb: { x: 62, y: 176, angle: -50, long: [36, 30, 22], fat: 23 },
  index: { x: 66, y: 116, angle: -5, long: [41, 27, 20], fat: 20 },
  middle: { x: 92, y: 107, angle: 0, long: [46, 30, 21], fat: 20 },
  ring: { x: 118, y: 112, angle: 5, long: [41, 28, 20], fat: 20 },
  little: { x: 141, y: 126, angle: 12, long: [30, 21, 17], fat: 18 },
}
const BENDS = [72, 92, 62]
const LEANS: Readonly<Record<Finger, number>> = { thumb: -24, index: -16, middle: -13, ring: 13, little: 20 }

/** Where the joints of a finger are drawn: a closing finger gets shorter and folds over the palm. */
function drawn(finger: Finger, p: FingerPose): [number, number][] {
  const d = DRAWN[finger]
  const out: [number, number][] = [[d.x, d.y]]
  let [x, y, closed] = [d.x, d.y, 0]
  const lean = d.angle + p.spread * LEANS[finger]
  d.long.forEach((long, k) => {
    closed += (p.bend[k] ?? 0) * (finger === 'thumb' ? 38 : BENDS[k]!)
    const way = (finger === 'thumb' ? lean + closed * 0.9 : lean) * RAD
    const seen = long * (finger === 'thumb' ? Math.cos(closed * 0.3 * RAD) : Math.cos(closed * RAD))
    x += Math.sin(way) * seen
    y -= Math.cos(way) * seen
    out.push([x, y])
  })
  return out
}

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v))
const percent = (p: FingerPose): number => Math.round((p.bend.reduce((t, v) => t + v, 0) / p.bend.length) * 100)

/** The panel with two hands you can pull into shape. */
export function handPanel(ed: Editor, look: (bone: number) => void): HTMLElement {
  const hands = h('div', { class: 'hands' })
  const hint = h('p', { class: 'hint' })
  const HINT = 'Pull a fingertip down to close the finger, sideways to spread it. The dots bend one joint.'
  hint.textContent = HINT
  const panel = h('div', { class: 'float hand-panel', role: 'dialog', 'aria-label': 'Hands' },
    h('header', {}, h('h2', {}, 'Hands'), h('button', { type: 'button', 'aria-label': 'Close hands', onclick: () => ed.setView({ hands: false }) }, icon('close', 13))), hands, hint)
  let updates: (() => void)[] = []

  const oneHand = (side: HandSide): HTMLElement => {
    const flip = side === 'right' ? -1 : 1
    const paint = s('g', side === 'right' ? { transform: 'translate(184 0) scale(-1 1)' } : {})
    const svg = s('svg', { viewBox: '-16 0 216 226', class: side }, paint)
    const palm = s('path', { class: 'palm', d: 'M58 118 Q62 108 74 109 L92 101 Q106 98 120 106 L144 120 Q153 127 151 142 L142 190 Q138 214 122 222 L84 222 Q70 214 60 196 L52 176 Q48 164 52 150 Z' })
    paint.append(palm)
    let pose: HandPose = ed.handNow(side)
    const set = (finger: Finger, p: FingerPose): void => ed.hand(side, { [finger]: { bend: p.bend.map((v) => clamp(v, -0.2, 1.1)), spread: clamp(p.spread, -1, 1) } })
    const say = (finger: Finger): void => { const p = pose[finger]; hint.textContent = `${side === 'left' ? 'Left' : 'Right'} ${finger}: ${percent(p)}% closed, ${p.spread ? `${Math.round(Math.abs(p.spread) * 100)}% ${p.spread > 0 ? 'out' : 'in'}` : 'straight ahead'}` }

    const fingers = FINGERS.map((finger) => {
      const { fat } = DRAWN[finger]
      const [edge, skin] = [s('path', { class: 'edge', 'stroke-width': fat + 3 }), s('path', { class: 'skin', 'stroke-width': fat })]
      const joints = [0, 1, 2].map((k) => s('circle', { class: 'joint', r: 5, 'data-joint': `${side}-${finger}-${k + 1}` }))
      const tip = s('circle', { class: 'tip', r: 8.5, tabindex: 0, role: 'slider', 'aria-label': `${side} ${finger}`, 'aria-valuemin': 0, 'aria-valuemax': 100, 'data-joint': `${side}-${finger}-tip` })
      const group = s('g', { class: 'finger' }, edge, skin, ...joints, tip)
      const grab = (el: SVGElement, joint?: number): void => {
        el.addEventListener('pointerdown', (e0) => {
          const e = e0 as PointerEvent
          if (e.button !== 0) return
          e.preventDefault()
          el.setPointerCapture(e.pointerId)
          const start = pose[finger]
          const unit = svg.getBoundingClientRect().width / 216
          ed.setPlaying(false)
          ed.beginDrag(`Bend ${side} ${finger}`)
          const move = (e1: Event): void => {
            const m = e1 as PointerEvent
            const [dx, dy] = [((m.clientX - e.clientX) / unit) * flip, (m.clientY - e.clientY) / unit]
            const [close, out] = finger === 'thumb' ? [dx / 75, dy / 45] : [dy / 95, (dx * Math.sign(LEANS[finger])) / 34]
            // A few pixels sideways while closing a finger should not lean it.
            const free = Math.sign(out) * Math.max(0, Math.abs(out) - 0.15)
            set(finger, { bend: start.bend.map((v, k) => (joint === undefined || joint === k ? v + close * (joint === undefined ? 1 : 1.4) : v)), spread: start.spread + (joint ? 0 : free) })
            say(finger)
          }
          const end = (): void => {
            el.removeEventListener('pointermove', move)
            el.removeEventListener('pointerup', end)
            el.removeEventListener('pointercancel', end)
            ed.endDrag()
          }
          el.addEventListener('pointermove', move)
          el.addEventListener('pointerup', end)
          el.addEventListener('pointercancel', end)
        })
        el.addEventListener('pointerenter', () => say(finger))
      }
      joints.forEach((j, k) => grab(j, k))
      grab(tip)
      tip.addEventListener('keydown', (e0) => {
        const e = e0 as KeyboardEvent
        const step = { ArrowDown: [0.05, 0], ArrowUp: [-0.05, 0], ArrowLeft: [0, -0.1 * flip * Math.sign(LEANS[finger])], ArrowRight: [0, 0.1 * flip * Math.sign(LEANS[finger])] }[e.key]
        if (!step) return
        e.preventDefault()
        e.stopPropagation()
        const p = pose[finger]
        set(finger, { bend: p.bend.map((v) => v + step[0]!), spread: p.spread + step[1]! })
        say(finger)
      })
      paint.append(group)
      return { finger, edge, skin, joints, tip, group }
    })
    const all = (name: string, label: string, change: (v: number) => void): HTMLInputElement => {
      const el = h('input', { type: 'range', min: name === 'close' ? '0' : '-100', max: '100', 'aria-label': `${side} ${label}` })
      el.addEventListener('pointerdown', () => ed.beginDrag('Hand shape'))
      el.addEventListener('input', () => change(Number(el.value) / 100))
      el.addEventListener('change', () => ed.endDrag())
      return el
    }
    const each = (make: (f: Finger) => FingerPose): void => ed.hand(side, Object.fromEntries(FINGERS.map((f) => [f, make(f)])))
    const close = all('close', 'fingers closed', (v) => each((f) => ({ bend: [1, 1, 1].map((x) => x * (f === 'thumb' ? v * 0.8 : v)), spread: pose[f].spread * (1 - v) })))
    const spread = all('spread', 'fingers spread', (v) => each((f) => ({ bend: pose[f].bend, spread: fan(f, v) })))
    updates.push(() => {
      pose = ed.handNow(side)
      for (const f of fingers) {
        const at = drawn(f.finger, pose[f.finger])
        const d = `M${at.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}`
        f.edge.setAttribute('d', d)
        f.skin.setAttribute('d', d)
        ;[...f.joints, f.tip].forEach((c, k) => { c.setAttribute('cx', at[k]![0].toFixed(1)); c.setAttribute('cy', at[k]![1].toFixed(1)) })
        f.tip.setAttribute('aria-valuenow', String(percent(pose[f.finger])))
      }
      // The most closed finger lies on top. Moving an element would lose the pointer that drags it.
      if (!ed.dragging) for (const f of [...fingers].sort((a, b) => percent(pose[a.finger]) - percent(pose[b.finger]))) if (!f.group.contains(document.activeElement)) paint.append(f.group)
      if (document.activeElement !== close) close.value = String(percent(pose.middle))
      if (document.activeElement !== spread) spread.value = String(Math.round(pose.index.spread * 100))
    })
    const bone = ed.rig.human.get(`${side}:hand`)!
    const other = side === 'left' ? 'right' : 'left'
    const button = (label: string, title: string, fn: () => void): HTMLButtonElement => h('button', { type: 'button', title, onclick: fn }, label)
    return h('div', { class: 'one-hand' },
      h('div', { class: 'row hand-head' }, h('strong', { class: side }, side === 'left' ? 'Left' : 'Right'),
        button('Look', `Bring the camera to the ${side} hand (F goes back)`, () => look(bone)),
        ...(ed.rig.human.has(`${other}:index1`) ? [button(side === 'left' ? 'Copy →' : '← Copy', `Give the ${other} hand the same shape`, () => ed.hand(other, ed.handNow(side)))] : [])),
      svg as unknown as HTMLElement,
      h('label', { class: 'morph' }, h('span', {}, 'Close'), close), h('label', { class: 'morph' }, h('span', {}, 'Spread'), spread),
      h('div', { class: 'shapes' }, ...Object.entries(HAND_SHAPES).map(([name, shape]) => button(name, `${name} on the ${side} hand`, () => ed.hand(side, shape)))))
  }

  const build = (): void => {
    updates = []
    const sides = (['left', 'right'] as const).filter((x) => ed.rig.human.has(`${x}:index1`))
    hands.replaceChildren(...sides.map(oneHand), ...(sides.length ? [] : [h('p', { class: 'hint' }, 'This model has no finger bones.')]))
    hint.hidden = !sides.length
  }
  let stale = true
  const run = (): void => {
    panel.hidden = !ed.view.hands
    if (panel.hidden) return
    if (stale) build()
    stale = false
    for (const u of updates) u()
  }
  panel.addEventListener('pointerleave', () => { if (!ed.dragging) hint.textContent = HINT })
  ed.on((e) => { if (e === 'model') stale = true; if (!ed.playing || e === 'view' || e === 'play') run() })
  run()
  return panel
}
