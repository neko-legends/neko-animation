import { HELPER_PARTS, type HelperPart } from '../core/helpers'
import { byPart, WEIGHT_PARTS, type WeightPart } from '../core/weights'
import { h, toast } from './dom'
import type { Editor, WeightReport } from './editor'

const PART_NAMES: Readonly<Record<WeightPart, string>> = { all: 'Whole body', legs: 'Legs', arms: 'Arms', trunk: 'Back and belly' }
const READ_NAMES: Readonly<Record<string, string>> = { legs: 'Legs', feet: 'Feet', arms: 'Arms', forearms: 'Forearms', trunk: 'Back' }
const LIMB_NAMES: Readonly<Record<HelperPart, string>> = { all: 'Arms and legs', arms: 'Arms', legs: 'Legs' }
const mm = (x: number): string => x.toFixed(1)

/** Adds helper bones, works out which bones move the skin, shows how good that is, and lets you look at both. */
export function weightSection(ed: Editor): { els: readonly HTMLElement[]; update: () => void } {
  const part = h('select', { 'aria-label': 'Part of the body', title: 'Which part of the body to change. The rest keeps the weights it has' }, ...WEIGHT_PARTS.map((p) => h('option', { value: p }, PART_NAMES[p])))
  const mesh = h('select', { 'aria-label': 'Mesh', title: 'Which mesh to change' })
  const even = h('input', { type: 'number', min: '0.5', max: '6', step: '0.5', value: '1.5', 'aria-label': 'Even out over, in centimetres', title: 'How far weights are evened out. More is softer, less keeps to the joints' })
  const hard = h('input', { type: 'checkbox', checked: true })
  const old = h('input', { type: 'checkbox', onchange: () => ed.setView({ oldWeights: old.checked }) })
  const colours = h('input', { type: 'checkbox', onchange: () => ed.setView({ weights: colours.checked }) })
  const table = h('div', { class: 'weights-table', role: 'table', 'aria-label': 'How far the skin is from a real body' })

  /** Lets the button and the cursor redraw first: a big model takes a few seconds. */
  const busy = async (run: () => Promise<void>): Promise<void> => {
    document.body.classList.add('busy')
    for (const b of buttons) b.disabled = true
    await new Promise((done) => setTimeout(done, 30))
    try { await run() } catch (e) { toast(e instanceof Error ? e.message : String(e), true) } finally {
      document.body.classList.remove('busy')
      update()
    }
  }
  const button = (label: string, title: string, run: () => Promise<void>, cls = ''): HTMLButtonElement => h('button', { type: 'button', title, class: cls, onclick: () => void busy(run) }, label)
  const better = ({ file, now }: WeightReport): string => {
    const all = (r: WeightReport['now']): number => r.reduce((s, x) => s + x.mean, 0) / r.length
    return `${mm(all(file))} mm from a real body before, ${mm(all(now))} mm now.`
  }
  const fix = button('Fix weights', 'Works out which bones move each bit of skin and clothing, from how real people bend. Your animations stay as they are', async () => {
    ed.setView({ oldWeights: false })
    const r = await ed.fixWeights({ part: part.value as WeightPart, hard: hard.checked, even: Math.max(0.5, Math.min(6, Number(even.value) || 1.5)), ...(mesh.value ? { meshes: [Number(mesh.value)] } : {}) })
    toast(`Done. ${better(r)}`)
  }, 'primary')
  const check = button('Check', 'Puts these weights on a real body in 15 poses and measures how far its skin is from where it should be', async () => { await ed.checkWeights() })
  const test = button('Test moves', 'Adds an animation that bends every big joint, to look at how the skin behaves', async () => {
    await ed.addWeightTest()
    toast('Press Space to play it, and switch “Show the old ones” to compare.')
  })
  const reset = h('button', { type: 'button', title: 'Takes the weights that came with the model', onclick: () => ed.resetWeights() }, 'Back to the file')

  const limbs = h('select', { 'aria-label': 'Limbs that get helper bones', title: 'Which limbs get helper bones' }, ...HELPER_PARTS.map((p) => h('option', { value: p }, LIMB_NAMES[p])))
  const add = button('Add helper bones', 'Adds bones that turn a part of the way by themselves, and lets them share the skin. Your animations stay as they are', async () => {
    ed.setView({ oldWeights: false })
    const had = ed.helpers.length
    const r = await ed.addHelpers({ part: limbs.value as HelperPart })
    toast(`${ed.helpers.length - had} helper bones added. ${better(r)}`)
  }, 'primary')
  const remove = h('button', { type: 'button', title: 'Back to the bones and the skin weights that came with the model', onclick: () => ed.resetWeights() }, 'Take them off')
  const state = h('p', { class: 'hint' })
  const buttons = [fix, check, test, reset, add, remove]

  let model: unknown
  const show = (r: WeightReport | undefined): void => {
    table.hidden = !r
    if (!r) return
    const now = new Map(byPart(r.now).map((x) => [x.part, x]))
    const row = (head: string, ...cells: string[]): HTMLElement => h('div', { role: 'row' }, h('span', { role: 'rowheader' }, head), ...cells.map((c) => h('span', { role: 'cell' }, c)))
    const fixed = ed.skin.size > 0
    table.replaceChildren(row('mm off', ...(fixed ? ['File', 'Now'] : ['File'])), ...byPart(r.file).map((f) => {
      const el = row(READ_NAMES[f.part] ?? f.part, mm(f.mean), ...(fixed ? [mm(now.get(f.part)!.mean)] : []))
      el.title = r.file.map((x, k) => [x, r.now[k]!] as const).filter(([x]) => x.part === f.part).map(([x, y]) => `${x.pose}: ${mm(x.mean)}${fixed ? ` → ${mm(y.mean)}` : ''}`).join('\n')
      return el
    }))
  }
  const update = (): void => {
    const can = ed.bodily
    if (model !== ed.model) {
      model = ed.model
      // Only meshes with skin that bends are worth choosing.
      mesh.replaceChildren(h('option', { value: '' }, 'All meshes'), ...ed.rig.meshes.map((m, k) => h('option', { value: String(k) }, m.name || `Mesh ${k + 1}`)))
      mesh.parentElement!.hidden = ed.rig.meshes.length < 2
    }
    el.hidden = helperEl.hidden = !can
    if (!can) return
    doll.hidden = !ed.doll
    for (const b of [fix, check, test]) b.disabled = false
    const [all, missing, own] = [ed.rig.nodes.filter((n) => n.follows).length, ed.missingHelpers.length, ed.ownTwists]
    add.disabled = !missing
    remove.disabled = !ed.helpers.length
    state.textContent = [
      all ? `${all} helper bones move by themselves in every animation, and go into your exports.` : '',
      own.length ? `The twist bones it came with (${own.join(', ')}) stay as they are.` : '',
      !all && !missing && !own.length ? 'This model has no arms or legs that could use them.' : '',
    ].filter(Boolean).join(' ')
    state.hidden = !state.textContent
    reset.disabled = !ed.skin.size && !ed.helpers.length
    old.disabled = !ed.skin.size
    old.checked = ed.view.oldWeights
    colours.checked = ed.view.weights
    show(ed.weightReport)
  }
  const doll = h('p', { class: 'hint' }, 'This one is built like a doll, rounder than a person. Look at the shoulders in the test moves, or choose Legs and leave the rest as it is.')
  const el = h('section', { class: 'weights' }, h('h2', {}, 'Skin weights'),
    h('p', { class: 'hint' }, 'If hips, knees or shoulders fold or twist in a wrong way, let the app work out anew which bones move the skin.'), doll,
    h('div', { class: 'fields' }, part), h('div', { class: 'fields' }, mesh),
    h('label', { class: 'num', title: even.title }, h('span', {}, 'Even out cm'), even),
    h('label', { class: 'check', title: 'Armour, buckles and soles stay stiff and hold the cloth under them' }, hard, 'Keep hard parts hard'),
    h('div', { class: 'row' }, fix, check), h('div', { class: 'row' }, test, reset),
    table,
    h('label', { class: 'check', title: 'Shows the weights of the file for as long as this is on. Nothing is changed' }, old, 'Show the old ones'),
    h('label', { class: 'check', title: 'Colours show how much the selected bone moves each part. With no bone selected, every bone has its own colour' }, colours, 'Show as colours'))
  const helperEl = h('section', { class: 'helpers' }, h('h2', {}, 'Helper bones'),
    h('p', { class: 'hint' }, 'Knees, hips, shoulders, elbows and wrists get thin when they bend or twist. Helper bones turn only a part of the way there and keep them thick.'),
    h('div', { class: 'fields' }, limbs), h('div', { class: 'row' }, add, remove), state)
  return { els: [helperEl, el], update }
}
