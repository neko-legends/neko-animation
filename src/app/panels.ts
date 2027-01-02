import { Euler, MathUtils, Quaternion } from 'three'
import { setFps, setLength } from '../core/clip'
import { HAND_SHAPES } from '../core/hands'
import { helperSays } from '../core/helpers'
import type { Prop } from '../core/props'
import type { Limb } from '../core/rig'
import { easeAt, posesAround } from '../core/tween'
import { trackId, type Ease } from '../core/types'
import { actionSection } from './action'
import { h, icon, toast } from './dom'
import type { Editor } from './editor'
import { jointSection } from './joints'
import { springSection } from './springs'
import { weightSection } from './weights'

type Update = () => void

const section = (title: string, ...body: (Node | string)[]): HTMLElement => h('section', {}, h('h2', {}, title), ...body)
const button = (label: string, title: string, fn: () => void, cls = ''): HTMLButtonElement => h('button', { type: 'button', title, class: cls, onclick: fn }, label)

/** A number you can type. Tells the editor once per finished change. */
function numberField(label: string, step: number, onChange: (v: number) => void): { el: HTMLElement; set: (v: number) => void; input: HTMLInputElement } {
  const input = h('input', { type: 'number', step: String(step), 'aria-label': label })
  input.addEventListener('change', () => {
    const v = Number(input.value)
    if (Number.isFinite(v) && input.value !== '') onChange(v)
  })
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur() })
  return {
    input,
    el: h('label', { class: 'num' }, h('span', {}, label), input),
    set: (v) => { if (document.activeElement !== input) input.value = String(Math.round(v * 1000) / 1000) },
  }
}

export function leftPanel(ed: Editor, root: HTMLElement): void {
  let updates: Update[] = []
  let filter = ''
  const build = (): void => {
    updates = []
    root.replaceChildren(limbSection(), treeSection())
    run()
  }
  const run = (): void => { for (const u of updates) u() }

  const limbSection = (): HTMLElement => {
    const list = h('div', { class: 'limbs' })
    for (const limb of ed.limbs) list.append(limbRow(limb))
    if (!ed.limbs.length) list.append(h('p', { class: 'hint' }, 'No arms or legs found by name. Select the last bone of a limb and press “Make IK limb” on the right.'))
    const keep = h('input', { type: 'checkbox', checked: ed.keepAngle, onchange: () => { ed.keepAngle = keep.checked } })
    return section('Hands and feet', list, h('label', { class: 'check', title: 'While you drag a hand or foot with IK, it keeps facing the same way' }, keep, 'Keep angle while dragging'))
  }
  const limbRow = (limb: Limb): HTMLElement => {
    const name = h('button', { type: 'button', class: `limb ${limb.side}`, title: 'Select', onclick: () => ed.select(limb.end) }, limb.label)
    const ik = h('button', { type: 'button', class: 'toggle', title: 'IK: drag the hand or foot and the whole limb follows (I)', onclick: () => ed.toggleIk(limb.id) }, 'IK')
    const pin = h('button', { type: 'button', class: 'toggle pin', title: 'Pin: hold it exactly here from this frame on (P). Press again on a later frame to let go.', onclick: () => ed.togglePin(limb) }, icon('pin', 13), h('span', {}, 'Pin'))
    const more = h('div', { class: 'pin-options' })
    let shown = ''
    updates.push(() => {
      const p = ed.pinOf(limb.id)
      name.classList.toggle('on', ed.selected === limb.end)
      ik.setAttribute('aria-pressed', String(ed.ikOn(limb.id)))
      pin.setAttribute('aria-pressed', String(p !== undefined))
      pin.classList.toggle('missed', ed.missed.includes(limb.id))
      pin.lastElementChild!.textContent = p ? 'Pinned' : 'Pin'
      const key = p && ed.selected === limb.end ? `${p.id}|${p.lockRot}|${p.ease}|${ed.missed.includes(limb.id)}` : ''
      if (key === shown) return
      shown = key
      if (!key || !p) return more.replaceChildren()
      const lock = h('input', { type: 'checkbox', checked: p.lockRot, onchange: () => ed.changePin(p.id, { lockRot: lock.checked }, 'Lock angle') })
      const ease = numberField('Ease frames', 1, (v) => ed.changePin(p.id, { ease: Math.max(0, Math.min(60, Math.round(v))) }, 'Pin easing'))
      ease.set(p.ease)
      more.replaceChildren(
        h('label', { class: 'check', title: 'Also hold which way it faces' }, lock, 'Hold angle too'),
        ease.el,
        button('Remove', 'Remove this pin completely', () => ed.deletePin(p.id)),
        ...(ed.missed.includes(limb.id) ? [h('p', { class: 'hint bad' }, 'Too far to reach on this frame. Move the body closer.')] : []),
      )
    })
    return h('div', { class: 'limb-row' }, name, ik, pin, more)
  }

  const treeSection = (): HTMLElement => {
    const list = h('div', { class: 'tree', role: 'tree' })
    const search = h('input', { type: 'search', placeholder: ed.rig.machine ? 'Find a part' : 'Find a bone', value: filter, 'aria-label': 'Find a bone' })
    const rows = ed.rig.nodes.map((n, i) => {
      const el = h('button', { type: 'button', role: 'treeitem', onclick: () => ed.select(i) }, n.label)
      el.style.paddingLeft = `${8 + Math.min(12, n.depth) * 9}px`
      return el
    })
    list.append(...rows)
    const show = (): void => {
      filter = search.value.trim().toLowerCase()
      rows.forEach((r, i) => { r.hidden = filter !== '' && !ed.rig.nodes[i]!.label.toLowerCase().includes(filter) })
    }
    search.addEventListener('input', show)
    let last = -1
    updates.push(() => {
      const springs = new Set(ed.springs.map((s) => s.node))
      rows.forEach((r, i) => {
        r.classList.toggle('on', i === ed.selected)
        r.classList.toggle('springy', springs.has(ed.rig.nodes[i]!.key))
        r.classList.toggle('helper', ed.byItself(i))
        r.title = springs.has(ed.rig.nodes[i]!.key) ? 'Swings by itself' : ed.byItself(i) ? helperSays(ed.rig, i) : ''
        const key = ed.rig.nodes[i]!.key
        r.classList.toggle('keyed', ed.clip.tracks[trackId(key, 'q')] !== undefined || ed.clip.tracks[trackId(key, 'p')] !== undefined)
      })
      if (ed.selected !== last) rows[ed.selected]?.scrollIntoView({ block: 'nearest' })
      last = ed.selected
    })
    const s = section(ed.rig.machine ? `Parts (${ed.rig.nodes.length})` : `Skeleton (${ed.rig.nodes.length} bones)`, search, list)
    s.classList.add('grow')
    show()
    return s
  }

  let [limbs, rig] = [ed.limbs, ed.rig]
  ed.on((e) => {
    if (e === 'model' || limbs !== ed.limbs || rig !== ed.rig) {
      if (e === 'model') filter = ''
      ;[limbs, rig] = [ed.limbs, ed.rig]
      build()
    } else if (!ed.playing || (e !== 'frame' && e !== 'play')) run()
  })
  build()
}

export function rightPanel(ed: Editor, root: HTMLElement, addProp: (bone: number, file?: { name: string; data: ArrayBuffer }) => Promise<Prop>): void {
  let updates: Update[] = []
  const run = (): void => { for (const u of updates) u() }
  const build = (): void => {
    updates = []
    const action = actionSection(ed)
    const joints = jointSection(ed)
    const spring = springSection(ed)
    const weights = weightSection(ed)
    // A helper bone has no joint and no spring of its own.
    updates.push(joints.update, spring.update, () => { joints.el.hidden = spring.el.hidden = ed.byItself(ed.selected) }, action.update, weights.update)
    root.replaceChildren(boneSection(), joints.el, spring.el, poseSection(), action.el, ...handSection(), propSection(), ...weights.els, ...faceSection())
    run()
  }

  const boneSection = (): HTMLElement => {
    const name = h('h2', {})
    const euler = new Euler()
    /** What a key would hold, so without the swing of a spring. */
    const now = (c: 'q'): Quaternion => new Quaternion().fromArray(ed.keyed(ed.selected, c))
    const rot = (['x', 'y', 'z'] as const).map((axis) =>
      numberField(axis.toUpperCase(), 1, (v) => {
        const n = ed.rig.nodes[ed.selected]
        if (!n) return
        read(n.rest.q, now('q'))
        euler[axis] = MathUtils.degToRad(v)
        ed.setLocal(ed.selected, 'q', n.rest.q.clone().multiply(new Quaternion().setFromEuler(euler)).toArray())
      }),
    )
    const pos = (['x', 'y', 'z'] as const).map((axis) =>
      numberField(axis.toUpperCase(), 0.01, (v) => {
        const n = ed.rig.nodes[ed.selected]
        if (!n) return
        const p = ed.keyed(ed.selected, 'p')
        p['xyz'.indexOf(axis)] = v
        ed.setLocal(ed.selected, 'p', p)
      }),
    )
    const size = numberField('×', 0.05, (v) => {
      try { if (ed.selected >= 0) ed.setSize(ed.selected, v) } catch (e) { toast(e instanceof Error ? e.message : String(e), true); size.set(ed.sizeOf(ed.selected)) }
    })
    size.input.setAttribute('aria-label', 'Size')
    const read = (rest: Quaternion, q: Quaternion): Euler => euler.setFromQuaternion(rest.clone().invert().multiply(q))
    const move = button('Move', 'Move (W)', () => ed.setTool('move'), 'toggle')
    const turn = button('Rotate', 'Rotate (E)', () => ed.setTool('rotate'), 'toggle')
    const custom = button('', 'Lets you drag this bone and have the two bones above it follow. Good for tails, wings and animal legs.', () => {
      if (!ed.toggleCustomLimb(ed.selected)) toast('An IK limb needs two bones above the one you picked.', true)
    })
    const posRow = h('div', { class: 'xyz' }, h('span', {}, 'Place'), ...pos.map((p) => p.el))
    const body = h('div', {},
      h('div', { class: 'row' }, move, turn, button('Reset', 'Back to how the model was made', () => ed.resetBone(ed.selected)), button('Key', 'Save only this bone at this frame (Shift+K)', () => ed.keyPose(true))),
      h('div', { class: 'xyz' }, h('span', {}, 'Turn'), ...rot.map((r) => r.el)), posRow,
      h('div', { class: 'xyz', title: '1 is as the model was made. Everything that hangs from it grows along.' }, h('span', {}, 'Size'), size.el), h('div', { class: 'row' }, custom))
    const empty = h('p', { class: 'hint' }, 'Click a joint, or the body itself, to select a bone or part. Drag the square handles to move hands and feet.')
    const says = h('p', { class: 'hint' })
    const lead = button('', 'Go to the bone that it goes along with', () => { const f = ed.rig.nodes[ed.selected]?.follows; if (f) ed.select(f.node) })
    const helper = h('div', { class: 'helpers' }, says, h('div', { class: 'row' }, lead))
    updates.push(() => {
      const n = ed.rig.nodes[ed.selected]
      name.textContent = n ? n.label : 'Nothing selected'
      body.hidden = !n || !!n.follows
      helper.hidden = !n?.follows
      empty.hidden = !!n
      if (n?.follows) {
        says.textContent = `A helper bone moves by itself. ${helperSays(ed.rig, ed.selected)}`
        lead.textContent = `Select ${ed.rig.nodes[n.follows.node]!.label}`
      }
      if (!n || n.follows) return
      const e = read(n.rest.q, now('q'))
      ;[e.x, e.y, e.z].forEach((v, i) => rot[i]!.set(Math.round(MathUtils.radToDeg(v) * 10) / 10))
      ed.keyed(ed.selected, 'p').forEach((v, i) => pos[i]!.set(v))
      size.set(ed.sizeOf(ed.selected))
      const movable = ed.movable(ed.selected)
      const isTip = ed.tipLimb(ed.selected) !== undefined
      posRow.hidden = !movable || isTip
      move.disabled = !movable
      move.setAttribute('aria-pressed', String(movable && ed.tool === 'move'))
      turn.setAttribute('aria-pressed', String(!movable || ed.tool === 'rotate'))
      custom.hidden = ed.rig.limbs.some((l) => l.end === ed.selected)
      custom.textContent = isTip ? 'Remove IK limb' : 'Make IK limb'
    })
    return h('section', {}, name, empty, body, helper)
  }

  const poseSection = (): HTMLElement => {
    const paste = button('Paste', 'Paste the copied pose here', () => ed.pastePose())
    updates.push(() => { paste.disabled = !ed.hasPose })
    return section('Pose',
      h('div', { class: 'row' }, button('Copy', 'Copy the whole pose', () => { ed.copyPose(); paste.disabled = false; toast('Pose copied') }), paste, button('Rest', 'Back to the pose the model was made in', () => ed.restPose())),
      h('div', { class: 'row' }, button('Flip', 'Swap left and right', () => ed.mirror('swap')), button('Left → right', 'Copy the left side onto the right', () => ed.mirror('toRight')), button('Right → left', 'Copy the right side onto the left', () => ed.mirror('toLeft'))))
  }

  const handSection = (): HTMLElement[] => {
    const sides = (['left', 'right'] as const).filter((s) => ed.rig.human.has(`${s}:index1`))
    if (!sides.length) return []
    return [section('Hand shape', h('div', { class: 'row' }, button('Shape the fingers', 'Open both hands and pull each finger into shape (H)', () => ed.setView({ hands: true }))), ...sides.map((side) => {
      const pick = h('select', { 'aria-label': `${side} hand shape`, onchange: () => {
        const shape = HAND_SHAPES[pick.value]
        if (shape) ed.hand(side, shape)
        pick.value = ''
      } }, h('option', { value: '' }, 'Choose…'), ...Object.keys(HAND_SHAPES).map((n) => h('option', { value: n }, n)))
      const curl = h('input', { type: 'range', min: '0', max: '100', value: '0', 'aria-label': `${side} fingers closed` })
      curl.addEventListener('pointerdown', () => ed.beginDrag('Hand shape'))
      curl.addEventListener('input', () => {
        const c = Number(curl.value) / 100
        ed.hand(side, { thumb: c * 0.8, index: c, middle: c, ring: c, little: c })
      })
      curl.addEventListener('change', () => ed.endDrag())
      return h('div', { class: 'hand' }, h('span', { class: side }, side === 'left' ? 'Left' : 'Right'), pick, curl)
    }))]
  }

  const propSection = (): HTMLElement => {
    const pick = h('input', { type: 'file', hidden: true, accept: '.glb,.gltf,.fbx', 'aria-label': 'Model to hold', onchange: () => {
      const f = pick.files?.[0]
      pick.value = ''
      if (f) void f.arrayBuffer().then((data) => add({ name: f.name, data }))
    } })
    const add = async (file?: { name: string; data: ArrayBuffer }): Promise<void> => {
      const bone = ed.selected >= 0 ? ed.selected : (ed.rig.human.get('right:hand') ?? 0)
      try {
        const p = await addProp(bone, file)
        toast(`${p.name} is on ${ed.rig.nodes[bone]!.label}.`)
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), true)
      }
    }
    const list = h('div', {})
    let shown = ''
    updates.push(() => {
      // Typing in a field must not rebuild it, so only a different set of props does.
      const key = ed.props.map((p) => `${p.id}@${p.bone}`).join()
      if (key !== shown) {
        shown = key
        rows = ed.props.map((p) => propRow(p.id))
        list.replaceChildren(...rows.map((r) => r.el))
      }
      for (const r of rows) r.update()
    })
    let rows: { el: HTMLElement; update: Update }[] = []
    return section('Props', list, pick, h('div', { class: 'row' },
      button('Add sword', 'Put a sword in the right hand, or on the bone you selected', () => void add()),
      button('Add model…', 'Hold a GLB or FBX of your own in the right hand, or on the bone you selected', () => pick.click())))
  }
  const propRow = (id: string): { el: HTMLElement; update: Update } => {
    const now = () => ed.props.find((p) => p.id === id)
    const three = (key: 'at' | 'turn', step: number) => (['X', 'Y', 'Z'] as const).map((label, k) => numberField(label, step, (v) => {
      const p = now()
      if (p) ed.changeProp(id, { [key]: p[key].map((x, c) => (c === k ? v : x)) as [number, number, number] })
    }))
    const [at, turn] = [three('at', 0.01), three('turn', 5)]
    const size = numberField('Size', 0.1, (v) => { if (v > 0) ed.changeProp(id, { size: v }) })
    const title = h('strong', {})
    const leave = (bone: number | null): void => {
      if (!ed.range) return toast('Choose the frames first: hold Shift and drag along the ruler.', true)
      if (bone !== null && bone < 0) return toast('Select the bone it should be on first, like the hips.', true)
      ed.leaveProp(id, bone)
    }
    const always = button('Always', 'In its usual place for this whole animation again', () => ed.keepProp(id))
    const el = h('div', { class: 'prop' }, title,
      h('div', { class: 'xyz', title: 'In a hand: X sideways, Y along the handle, Z towards the knuckles. In metres.' }, h('span', {}, 'Place'), ...at.map((f) => f.el)),
      h('div', { class: 'xyz', title: 'In degrees. Y rolls it in the hand.' }, h('span', {}, 'Turn'), ...turn.map((f) => f.el)),
      h('div', { class: 'row' }, size.el, button('Close hand', 'Close the fingers around it for this whole animation', () => { if (!ed.gripProp(id)) toast('It is not in a hand with fingers.', true) })),
      h('div', { class: 'row' }, button('Move here', 'Hang it on the bone you selected', () => { if (ed.selected >= 0) ed.changeProp(id, { bone: ed.rig.nodes[ed.selected]!.key }); else toast('Select a bone first.') }), button('Remove', 'Take it off', () => ed.removeProp(id))),
      h('div', { class: 'row' },
        button('Leave here', 'For the chosen frames, leave it on the selected bone, like a sword in its scabbard until it is drawn. Choose frames with Shift on the ruler.', () => leave(ed.selected)),
        button('Hide', 'For the chosen frames it is gone, like a knife that was thrown', () => leave(null)), always))
    return { el, update: () => {
      const p = now()
      if (!p) return
      title.textContent = `${p.name} on ${ed.rig.nodes[ed.rig.byKey.get(p.bone) ?? -1]?.label ?? p.bone}`
      at.forEach((f, k) => f.set(p.at[k]!))
      turn.forEach((f, k) => f.set(p.turn[k]!))
      size.set(p.size)
      always.disabled = !ed.clip.holds?.some((x) => x.prop === id)
    } }
  }

  const faceSection = (): HTMLElement[] => {
    if (!ed.rig.morphs.length) return []
    const search = h('input', { type: 'search', placeholder: 'Find a face shape', 'aria-label': 'Find a face shape' })
    const rows = ed.rig.morphs.map((m) => {
      const range = h('input', { type: 'range', min: '0', max: '1', step: '0.01', 'aria-label': m.name })
      range.addEventListener('pointerdown', () => ed.beginDrag('Change face'))
      range.addEventListener('input', () => ed.setMorph(m.name, Number(range.value)))
      range.addEventListener('change', () => ed.endDrag())
      updates.push(() => { if (document.activeElement !== range || ed.playing) range.value = String(ed.morphValue(m.name)) })
      return { name: m.name.toLowerCase(), el: h('label', { class: 'morph', title: m.name }, h('span', {}, m.name), range) }
    })
    search.addEventListener('input', () => { for (const r of rows) r.el.hidden = !r.name.includes(search.value.trim().toLowerCase()) })
    return [section(`Face (${rows.length})`, search, h('div', { class: 'morphs' }, ...rows.map((r) => r.el)))]
  }

  ed.on((e) => {
    if (e === 'model') build()
    // While it plays, only what you do changes the panel, not every frame.
    else if (!ed.playing || (e !== 'frame' && e !== 'play')) run()
  })
  build()
}

export function transport(ed: Editor, root: HTMLElement, fit: () => void): void {
  const ib = (name: string, title: string, fn: () => void): HTMLButtonElement => h('button', { type: 'button', title, 'aria-label': title, onclick: fn }, icon(name))
  const play = ib('play', 'Play (Space)', () => ed.setPlaying(!ed.playing))
  play.classList.add('play')
  const loop = ib('loop', 'Loop', () => ed.setClip({ ...ed.clip, loop: !ed.clip.loop }, 'Loop'))
  loop.classList.add('toggle')
  const auto = h('button', { type: 'button', class: 'toggle auto', title: 'Auto-key: every change is saved at the current frame. Off: change freely, then press K to keep it.', onclick: () => {
    ed.autoKey = !ed.autoKey
    ed.emit('view')
  } }, 'Auto-key')
  const reach = h('select', { 'aria-label': 'What a change counts for', title: 'What a change of pose counts for. Recorded motion has a key on every frame, so use one of the wider choices to correct it.', onchange: () => { ed.reachOf = { ...ed.reachOf, mode: reach.value as Editor['reachOf']['mode'] }; ed.emit('view') } },
    ...([['frame', 'This frame'], ['around', 'Around it, fading'], ['range', 'Chosen frames, added'], ['same', 'Chosen frames, held']] as const).map(([v, t]) => h('option', { value: v }, t)))
  const fade = numberField('Fade', 1, (v) => { ed.reachOf = { ...ed.reachOf, fade: Math.max(0, Math.min(120, Math.round(v))) }; ed.emit('view') })
  const keyIt = h('button', { type: 'button', title: 'Save the whole pose at this frame (K)', onclick: () => ed.keyPose() }, icon('key', 13), 'Key pose')
  const length = numberField('Frames', 1, (v) => { ed.setClip(setLength(ed.clip, v), 'Change length'); fit() })
  const fps = numberField('FPS', 1, (v) => ed.setClip(setFps(ed.clip, v), 'Change frame rate'))
  const time = h('span', { class: 'time' })
  const ease = h('select', { class: 'ease', 'aria-label': 'Easing', onchange: () => {
    const e = ease.value as Ease
    if (ed.selectedKeys.size) ed.easeSelectedKeys(e)
    else ed.easeHere(e)
  } },
    ...([['auto', 'Auto curve'], ['smooth', 'Ease in and out'], ['in', 'Start slow, end fast'], ['out', 'Start fast, end slow'], ['linear', 'Even speed'], ['hold', 'Hold, then jump']] as const).map(([v, t]) => h('option', { value: v }, t)), h('option', { value: '', hidden: true }, 'Mixed'))
  const between = h('input', { type: 'range', min: '-20', max: '120', value: '50', 'aria-label': 'In-between' })
  between.addEventListener('pointerdown', () => ed.beginDrag('In-between'))
  between.addEventListener('input', () => ed.inBetween(Number(between.value) / 100))
  between.addEventListener('change', () => ed.endDrag())
  const tween = h('div', { class: 'group tween' }, h('span', { class: 'dim' }, 'Tween'), ease, between)
  let stood = -1
  const keysInfo = h('span', { class: 'dim' })
  const selection = h('div', { class: 'group' }, keysInfo, button('Delete', 'Delete the selected keys (Del)', () => ed.deleteSelectedKeys()))
  const tools = h('select', { class: 'menu', 'aria-label': 'Animation tools', onchange: () => {
    const v = tools.value
    tools.value = ''
    if (v === 'loop') ed.closeLoop()
    if (v === 'simplify') {
      const r = ed.simplify()
      toast(`${r.before} keys became ${r.after}.`)
    }
    if (v === 'place' && !ed.stayInPlace()) toast('This animation does not travel.')
    if (v === 'fit') fit()
  } }, h('option', { value: '' }, 'Tools…'), h('option', { value: 'loop' }, 'Make the end match the start'), h('option', { value: 'place' }, 'Stay in place'), h('option', { value: 'simplify' }, 'Simplify keys'), h('option', { value: 'fit' }, 'Fit timeline to window'))
  root.append(
    h('div', { class: 'group' }, ib('first', 'First frame (Home)', () => ed.setFrame(0)), ib('prev', 'Previous key (,)', () => ed.jumpKey(-1)), play, ib('next', 'Next key (.)', () => ed.jumpKey(1)), ib('last', 'Last frame (End)', () => ed.setFrame(ed.clip.length)), loop),
    time,
    h('div', { class: 'group' }, auto, keyIt, reach, fade.el),
    tween,
    selection,
    h('div', { class: 'space' }),
    h('div', { class: 'group' }, tools, length.el, fps.el),
  )
  const run = (): void => {
    play.replaceChildren(icon(ed.playing ? 'pause' : 'play'))
    loop.setAttribute('aria-pressed', String(ed.clip.loop))
    auto.setAttribute('aria-pressed', String(ed.autoKey))
    keyIt.classList.toggle('wanted', ed.unkeyed > 0)
    reach.value = ed.reachOf.mode
    reach.classList.toggle('wide', ed.reachOf.mode !== 'frame')
    fade.el.hidden = ed.reachOf.mode === 'frame'
    fade.set(ed.reachOf.fade)
    length.set(ed.clip.length)
    fps.set(ed.clip.fps)
    time.textContent = `${(ed.frame / ed.clip.fps).toFixed(2)} s`
    selection.hidden = ed.selectedKeys.size === 0
    if (ed.playing) return
    const around = posesAround(ed.clip, ed.wholeFrame)
    between.disabled = !around
    between.title = around ? `In-between: adds a pose here, from the one on frame ${around[0]} to the one on frame ${around[1]}. Past the ends it winds up or overshoots.` : 'In-between: go to a frame between two key poses first'
    if (stood !== ed.frame && !ed.dragging) between.value = '50'
    stood = ed.frame
    ease.disabled = selection.hidden && !posesAround(ed.clip, ed.wholeFrame + 0.5)
    ease.title = selection.hidden ? 'How the motion here travels from one key pose to the next' : 'How the selected keys travel to the next key'
    if (selection.hidden) {
      ease.value = ease.disabled ? 'auto' : (easeAt(ed.clip, ed.wholeFrame) ?? '')
      return
    }
    keysInfo.textContent = `${ed.selectedKeys.size} ${ed.selectedKeys.size === 1 ? 'key' : 'keys'}`
    const first = [...ed.selectedKeys][0]!
    const at = first.lastIndexOf('@')
    const k = ed.clip.tracks[first.slice(0, at)]?.find((x) => x.f === Number(first.slice(at + 1)))
    if (k) ease.value = k.e
  }
  ed.on(run)
  run()
}
