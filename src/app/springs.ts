import { PRESETS, presetFor, SPRING_RANGE, type Spring, type SpringShape } from '../core/springs'
import { h, toast } from './dom'
import type { Editor } from './editor'

const button = (label: string, title: string, fn: () => void, cls = ''): HTMLButtonElement => h('button', { type: 'button', title, class: cls, onclick: () => {
  try { fn() } catch (e) { toast(e instanceof Error ? e.message : String(e), true) }
} }, label)
const round = (v: number, step: number): number => Math.round(v / step) * step

/** What a spring does in the open animation, in words. */
export function swingWords(ed: Editor, s: Spring): { text: string; missing: number } {
  if (ed.springRests(s.id)) return { text: 'Off in this animation.', missing: 0 }
  const m = ed.measureSpring(s.id)
  const far = s.kind === 'turn' ? `${m.biggest.toFixed(m.biggest < 10 ? 1 : 0)}°` : `${(m.biggest * 100).toFixed(1)} cm`
  if (m.held) return { text: 'Its joint holds it still. Give that more room, or switch off “Keep joints natural”.', missing: 0 }
  if (m.biggest < (s.kind === 'turn' ? 0.05 : 0.0005)) return { text: 'Nothing pushes it here. Key a move of this part, or of something it hangs from.', missing: 0 }
  const calm = m.calmAfter === undefined ? 'It never rests in this loop.' : `Calm ${m.calmAfter.toFixed(1)} s after the last move.`
  return { text: `Swings up to ${far} at frame ${m.at}. ${calm}`, missing: m.swinging ? m.missing : 0 }
}

/** Lets the selected part swing after every move, without a key for it. */
export function springSection(ed: Editor): { el: HTMLElement; update: () => void } {
  const body = h('div', { class: 'springs' })
  let rows: { update: () => void; measure: () => void }[] = []
  let built = ''
  let timer = 0

  const slider = (id: string, key: 'speed' | 'bounce' | 'amount', label: string, unit: string, title: string) => {
    const [low, high] = SPRING_RANGE[key]
    // Slow springs differ more from each other than fast ones do.
    const bent = key === 'speed'
    const to = (v: number): number => (bent ? Math.log(v / low) / Math.log(high / low) : (v - low) / (high - low))
    const from = (t: number): number => (bent ? round(low * (high / low) ** t, 0.05) : round(low + (high - low) * t, 0.01))
    const range = h('input', { type: 'range', min: '0', max: '1', step: 'any', 'aria-label': label })
    const field = h('input', { type: 'number', min: String(low), max: String(high), step: bent ? '0.1' : '0.05', 'aria-label': `${label}, exact` })
    const name = `${label} of spring`
    range.addEventListener('pointerdown', () => ed.beginDrag(name))
    range.addEventListener('input', () => ed.changeSpring(id, { [key]: from(Number(range.value)) }, name))
    range.addEventListener('change', () => ed.endDrag())
    field.addEventListener('change', () => { if (field.value !== '' && Number.isFinite(Number(field.value))) ed.changeSpring(id, { [key]: Number(field.value) }, name) })
    field.addEventListener('keydown', (e) => { if (e.key === 'Enter') field.blur() })
    return {
      el: h('div', { class: 'slider', title }, h('span', {}, label), range, h('label', { class: 'num' }, field, unit)),
      set: (v: number): void => {
        if (!range.matches(':active')) range.value = String(to(v))
        if (document.activeElement !== field) field.value = String(Math.round(v * 100) / 100)
      },
    }
  }

  const springRow = (id: string) => {
    const now = (): Spring | undefined => ed.springs.find((s) => s.id === id)
    const change = (c: Partial<SpringShape>, label?: string): void => {
      try { ed.changeSpring(id, c, label) } catch (e) { toast(e instanceof Error ? e.message : String(e), true); update() }
    }
    const kind = h('select', { 'aria-label': 'What swings', title: 'Its angle, like a turret or an antenna, or its place, like a body on its suspension', onchange: () => change({ kind: kind.value as Spring['kind'] }) }, h('option', { value: 'turn' }, 'Angle'), h('option', { value: 'move' }, 'Place'))
    const like = h('select', { 'aria-label': 'Swings like', title: 'Sets everything below at once', onchange: () => { const p = PRESETS[like.value]; if (p) change(p, `Spring like ${like.value}`) } }, ...Object.keys(PRESETS).map((p) => h('option', { value: p }, p)), h('option', { value: '', hidden: true }, 'My own'))
    const speed = slider(id, 'speed', 'Speed', '/s', 'Swings each second. Heavy parts are slow.')
    const bounce = slider(id, 'bounce', 'Bounce', '', '0 stops without going past. 1 swings on for a long time.')
    const amount = slider(id, 'amount', 'Amount', '×', '1 is what the physics gives. More is a cartoon, 0 is stiff.')
    const chain = h('input', { type: 'checkbox', onchange: () => change({ chain: chain.checked }) })
    const off = h('input', { type: 'checkbox', onchange: () => ed.restSpring(id, off.checked) })
    const said = h('p', { class: 'hint measured' })
    const add = button('', 'Makes this animation longer, so the swing can come to rest', () => { const n = ed.addCalmFrames(id); toast(`Added ${n} frames.`) })
    const late = h('div', { class: 'late' }, h('p', { class: 'hint' }), add)
    late.hidden = true
    const bake = (copy: boolean) => (): void => {
      const { keys } = ed.bakeSprings([id], copy)
      toast(`${copy ? `The swing is now ${keys} keys in “${ed.clip.name}”` : `The swing is now ${keys} keys`}. The spring is off in this animation.`)
    }
    const update = (): void => {
      const s = now()
      if (!s) return
      kind.value = s.kind
      like.value = Object.entries(PRESETS).find(([, p]) => (Object.keys(p) as (keyof SpringShape)[]).every((k) => p[k] === s[k]))?.[0] ?? ''
      speed.set(s.speed); bounce.set(s.bounce); amount.set(s.amount)
      chain.checked = s.chain
      off.checked = ed.springRests(id)
      el.classList.toggle('off', off.checked)
      for (const b of bakes) b.disabled = off.checked
    }
    const measure = (): void => {
      const s = now()
      if (!s) return
      const { text, missing } = swingWords(ed, s)
      said.textContent = text
      late.hidden = !missing
      late.firstElementChild!.textContent = 'Still swinging on the last frame.'
      add.textContent = `Add ${missing} frames`
    }
    const bakes = [button('Bake to keys', 'Turns the swing into keys you can edit, and switches the spring off in this animation', bake(false)), button('Bake into a copy', 'The same in a copy, so this animation keeps its spring', bake(true))]
    const el = h('div', { class: 'spring' },
      h('div', { class: 'fields' }, kind, like, button('Remove', 'Take this spring off, in every animation', () => ed.removeSpring(id))),
      speed.el, bounce.el, amount.el,
      h('label', { class: 'check', title: 'Good for tails, antennas and cables. Each piece swings a little later than the one before.' }, chain, 'With everything that hangs from it'),
      h('label', { class: 'check', title: 'The spring stays on in the other animations' }, off, 'Off in this animation'),
      said, late, h('div', { class: 'row' }, ...bakes))
    return { el, update, measure }
  }

  const build = (): void => {
    const i = ed.selected
    const n = ed.rig.nodes[i]
    const own = ed.springsOf(i)
    rows = []
    if (!n) {
      body.replaceChildren(h('p', { class: 'hint' }, ed.springs.length ? 'These parts swing by themselves:' : 'Select a turret, an antenna, a tail or a body, and let it swing after every move.'),
        h('div', { class: 'row wrap' }, ...[...new Set(ed.springs.map((s) => s.node))].map((key) => { const k = ed.rig.byKey.get(key)!; return button(ed.rig.nodes[k]!.label, 'Select', () => ed.select(k)) })))
      return
    }
    const made = own.map((s) => springRow(s.id))
    rows = made
    const parts: HTMLElement[] = made.map((r) => r.el)
    if (!own.length) {
      const like = h('select', { 'aria-label': 'Kind of spring' }, ...Object.keys(PRESETS).map((p) => h('option', { value: p, selected: p === presetFor(n.label) }, p)))
      const from = ed.swingsWith(i)
      const above = from && ed.rig.byKey.get(from.node)
      if (above !== undefined) parts.push(h('p', { class: 'hint' }, `Swings with ${ed.rig.nodes[above]!.label}.`), h('div', { class: 'row' }, button(`Select ${ed.rig.nodes[above]!.label}`, 'Go to the part with the spring', () => ed.select(above))))
      parts.push(h('div', { class: 'fields' }, like, button('Add spring', 'It swings after every move and comes to rest. Your keys stay as they are.', () => { ed.addSpring(i, like.value) }, 'primary')))
    } else if (own.length === 1) {
      const other = own[0]!.kind === 'turn' ? 'move' : 'turn'
      parts.push(h('div', { class: 'row' }, button(`Also swing its ${other === 'turn' ? 'angle' : 'place'}`, 'A part can swing both ways, each with its own spring', () => { ed.addSpring(i, other === 'turn' ? 'Turret' : 'Suspension') })))
    }
    body.replaceChildren(...parts)
  }
  const measure = (): void => {
    // Not while something is dragged: working it out again and again would make that jerky.
    if (ed.dragging) { timer = window.setTimeout(measure, 200); return }
    timer = 0
    for (const r of rows) r.measure()
  }
  return {
    el: h('section', {}, h('h2', {}, 'Spring'), body),
    update: () => {
      const key = `${ed.selected}|${ed.selected < 0 ? ed.springs.map((s) => s.node).join() : `${ed.springsOf(ed.selected).map((s) => s.id).join()}|${ed.swingsWith(ed.selected)?.id}`}`
      if (key !== built) { built = key; build() }
      for (const r of rows) r.update()
      clearTimeout(timer)
      timer = rows.length ? window.setTimeout(measure, 120) : 0
    },
  }
}
