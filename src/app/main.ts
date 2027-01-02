import '../style.css'
import { checkState } from '../core/project'
import { call, tools, type App } from '../agent/commands'
import { css, download, h, icon, toast } from './dom'
import { Editor, type ExportFormat } from './editor'
import { extension, loadModel, MODEL_TYPES } from './load'
import { handPanel } from './hands'
import { guessPoints, picturePanel } from './pictures'
import { leftPanel, rightPanel, transport } from './panels'
import { forget, keepModel, keepState, lastSession } from './store'
import { Timeline } from './timeline'
import { Viewport } from './viewport'

interface Desktop {
  theme(): Promise<Record<string, string> | null>
  onTheme(fn: () => void): void
  onAgent(fn: (name: string, args: Record<string, unknown>) => Promise<unknown>): void
}
const desktop = (window as unknown as { nekoDesktop?: Desktop }).nekoDesktop
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T

const ed = new Editor()
const view = start3d()
const timeline = new Timeline($('timeline'), ed)

function start3d(): Viewport {
  try {
    return new Viewport($('view'), ed)
  } catch (e) {
    $('view').replaceChildren(h('div', { class: 'no3d' }, h('h1', {}, 'The 3D view could not start'),
      h('p', {}, 'Neko Animator needs WebGL 2, which uses your graphics card. Check that graphics acceleration is on and the graphics driver is up to date, then open the app again.')))
    document.body.classList.add('failed')
    throw e
  }
}

// ---------- files ----------

function baseName(): string { return ed.model.file.name.replace(/\.[^.]+$/, '') }
const say = (e: unknown): void => toast(e instanceof Error ? e.message : String(e), true)
/** Opening something else replaces the work on screen, so ask first if it was never saved to a file. */
const mayReplace = (): boolean => !ed.dirty || window.confirm('Your animation has changes that are not saved to a file. Open something else anyway?')

async function openData(name: string, data: ArrayBuffer): Promise<void> {
  if (extension(name) === 'nekoanim') await ed.openProject(new Uint8Array(data), view.renderer)
  else await ed.openModel(name, data, view.renderer)
}
async function openFile(file: File): Promise<void> {
  if (!mayReplace()) return
  document.body.classList.add('busy')
  try {
    await openData(file.name, await file.arrayBuffer())
    const n = ed.limbs.length
    toast(ed.rig.machine ? `${file.name}: a machine of ${ed.rig.nodes.length} ${ed.rig.nodes.length === 1 ? 'part' : 'parts'}. Click a part to turn, move or spring it.` : `${file.name}: ${ed.rig.nodes.length} bones, ${n === 4 ? 'both hands and both feet found' : n ? `${n} hands and feet found` : 'no hands or feet found by name'}.`)
  } catch (e) {
    say(e)
  } finally {
    document.body.classList.remove('busy')
  }
}
/** Opens one of the characters that come with the app, and says what to try with it. */
async function openExample(open: () => void | Promise<void>, tip: () => string): Promise<void> {
  if (!mayReplace()) return
  document.body.classList.add('busy')
  try {
    await open()
    toast(tip())
  } catch (e) {
    say(e)
  } finally {
    document.body.classList.remove('busy')
  }
}
/** Adds the animations in these files to the character on screen. */
async function importFiles(files: readonly File[]): Promise<void> {
  document.body.classList.add('busy')
  try {
    const r = await ed.importAnimations(await Promise.all(files.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() }))), view.renderer)
    const [bad] = r.failed
    const added = r.names.length === 1 ? `Added “${r.names[0]}”` : `Added ${r.names.length} animations`
    if (bad) toast(`${r.names.length ? `${added}, but not ${r.failed.length} of the files. ` : ''}${bad.file}: ${bad.why}`, true)
    else if (r.unsure.length) toast(`${added}. ${r.unsure[0]} has no resting pose, so the body may lean or bend wrong. Import it together with a T-pose file from the same pack.`, true)
    else toast(`${added}.`)
  } catch (e) {
    say(e)
  } finally {
    document.body.classList.remove('busy')
  }
}
/** Asks what to do with a file that could be more than one thing. */
function choose(title: string, text: string, options: readonly (readonly [string, () => void])[]): void {
  const d = h('dialog', { id: 'choose' }, h('h1', {}, title), h('p', {}, text),
    h('div', { class: 'row' }, ...options.map(([label, fn], k) => h('button', { type: 'button', class: k ? '' : 'primary', onclick: () => { d.close(); fn() } }, label)), h('button', { type: 'button', onclick: () => d.close() }, 'Cancel')))
  d.addEventListener('close', () => d.remove())
  document.body.append(d)
  d.showModal()
}
/** Works out what a dropped file is for. */
async function dropped(files: readonly File[]): Promise<void> {
  const file = files[0]!
  if (files.length > 1) return importFiles(files)
  if (['png', 'jpg', 'jpeg', 'webp'].includes(extension(file.name))) {
    await ed.addPicture(file.name, await file.arrayBuffer()).then(() => ed.setView({ picture: true })).catch(say)
    return
  }
  if (!MODEL_TYPES.includes(extension(file.name))) return openFile(file)
  document.body.classList.add('busy')
  try {
    const data = await file.arrayBuffer()
    const model = await loadModel({ name: file.name, data }, view.renderer)
    const open = (): void => void openFile(file)
    const hand = ed.rig.human.get('right:hand') ?? Math.max(0, ed.selected)
    const n = model.rig.nodes.length
    if (model.rig.machine) choose(file.name, `This model has no bones. ${n === 1 ? 'It is one part.' : `It is made of ${n} parts, and each can move.`}`, [['Open it as a machine', open], [ed.rig.human.has('right:hand') ? 'Put it in the right hand' : `Hang it on ${ed.rig.nodes[hand]!.label}`, () => void ed.addProp(hand, { name: file.name, data }, view.renderer).catch(say)]])
    else if (!model.clips.some((c) => c.duration > 0)) open()
    else if (!model.rig.root.getObjectByProperty('isMesh', true)) await importFiles(files)
    else choose(file.name, 'This file has a character and an animation in it.', [[`Add the animation to ${baseName()}`, () => void importFiles(files)], ['Open the character', open]])
  } catch (e) {
    say(e)
  } finally {
    document.body.classList.remove('busy')
  }
}
function saveProject(): void {
  download(ed.saveProject() as Uint8Array<ArrayBuffer>, `${baseName()}.nekoanim`)
  ed.markSaved()
}
async function exportModel(all: boolean): Promise<void> {
  const chosen = $<HTMLSelectElement>('format').value
  const live = chosen === 'glb-live'
  if (live && !ed.springs.length) return toast('There is no spring to leave to the game. Add one, or choose GLB / VRM.', true)
  const format = (live ? 'glb' : chosen) as ExportFormat
  document.body.classList.add('busy')
  // Let the button and cursor redraw first: a big model takes a few seconds.
  await new Promise((done) => setTimeout(done, 30))
  try {
    const { data, ext, skippedPictures } = await ed.exportModel(all, format, live)
    download(data, `${baseName()}-${all ? (format === 'fbx-motion' ? 'animations' : 'animated') : ed.clip.name.replace(/[^\w-]+/g, '-').toLowerCase()}.${ext}`)
    const what = all && ed.clips.length > 1 ? `${ed.clips.length} animations` : 'the animation'
    toast(`Exported ${what} ${format === 'fbx-motion' ? 'with the skeleton only' : 'with the model'} as .${ext}${live ? ', with the springs left to the game' : ''}${skippedPictures ? `. ${skippedPictures} pictures could not be included` : ''}`)
  } catch (e) {
    say(e)
  } finally {
    document.body.classList.remove('busy')
  }
}

function topBar(): void {
  const pick = h('input', { type: 'file', id: 'file', hidden: true, accept: [...MODEL_TYPES, 'nekoanim'].map((x) => `.${x}`).join(','), onchange: () => {
    const f = pick.files?.[0]
    pick.value = ''
    if (f) void openFile(f)
  } })
  const more = h('input', { type: 'file', id: 'import', hidden: true, multiple: true, accept: MODEL_TYPES.map((x) => `.${x}`).join(','), onchange: () => {
    const files = [...(more.files ?? [])]
    more.value = ''
    if (files.length) void importFiles(files)
  } })
  const clips = h('select', { 'aria-label': 'Animation', title: 'Animation', onchange: () => ed.openClip(clips.value) })
  const name = h('input', { type: 'text', 'aria-label': 'Animation name', title: 'Rename this animation', onchange: () => ed.setClip({ ...ed.clip, name: name.value.trim() || 'Animation' }, 'Rename') })
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur() })
  const b = (label: string, title: string, fn: () => void, cls = ''): HTMLButtonElement => h('button', { type: 'button', title, class: cls, onclick: fn }, label)
  const undo = h('button', { type: 'button', onclick: () => ed.undo() }, icon('undo'))
  const redo = h('button', { type: 'button', onclick: () => ed.redo() }, icon('redo'))
  const format = h('select', { id: 'format', 'aria-label': 'Export as', title: 'What kind of file to export. Springs are worked into the motion, except in “GLB, live springs”: that leaves them out and writes their settings into the parts, for a game that swings them itself.', onchange: () => localStorage.setItem('export-format', format.value) },
    ...([['glb', 'GLB / VRM'], ['glb-live', 'GLB, live springs'], ['fbx', 'FBX'], ['fbx-motion', 'FBX, animation only']] as const).map(([v, t]) => h('option', { value: v }, t)))
  const last = localStorage.getItem('export-format')
  if (last && [...format.options].some((o) => o.value === last)) format.value = last
  const example = (label: string, about: string, open: () => void | Promise<void>, tip: () => string): HTMLButtonElement =>
    h('button', { type: 'button', role: 'menuitem', onclick: () => { list.hidePopover(); void openExample(open, tip) } }, h('b', {}, label), h('span', {}, about))
  const list = h('div', { id: 'examples', popover: 'auto', role: 'menu' },
    example('Mannequin', 'A plain body to start with', () => ed.useMannequin(), () => 'The mannequin. Click a joint and turn it.'),
    example('Ninja', 'With a sword and seven animations', () => ed.useNinja(view.renderer), () => `The ninja and ${ed.clips.length} animations. Choose one at the top, then press Space.`),
    example('Machine', 'A little walker on springs', () => ed.useMachine(), () => 'A walker that swings by itself. Press Space, then try “Fire” at the top.'),
    example('Pumpkin', 'A game item that pops out of its box', () => ed.usePumpkin(view.renderer), () => 'A jack-o’-lantern on a spring. Press Space, then click its head and change Speed and Bounce.'))
  const examples = h('button', { type: 'button', title: 'Start with something that comes with the app. All of it is free to use (MIT)' }, 'Examples')
  examples.popoverTargetElement = list
  list.addEventListener('beforetoggle', () => {
    const at = examples.getBoundingClientRect()
    Object.assign(list.style, { left: `${at.left}px`, top: `${at.bottom + 5}px` })
  })
  document.body.append(list)
  $('top').append(
    h('strong', { class: 'brand' }, 'Neko Animator'), pick, more,
    h('div', { class: 'group' }, b('Open', 'Open a model or a project (Ctrl+O). You can also drop a file anywhere.', () => pick.click()), b('Import', 'Add animations from FBX, GLB or VRM files to this character (Ctrl+I). The files can be made for a different skeleton.', () => more.click()), examples, b('Save', 'Save the animation and model as one project file (Ctrl+S)', saveProject)),
    h('div', { class: 'group' }, undo, redo),
    h('div', { class: 'group' }, clips, name, b('New', 'New empty animation', () => ed.newClip(false)), b('Duplicate', 'Copy this animation', () => ed.newClip(true)), b('Delete', 'Delete this animation', () => ed.deleteClip())),
    h('div', { class: 'space' }),
    b('Help', 'Shortcuts and tips (?)', () => ($('help') as HTMLDialogElement).showModal()),
    h('div', { class: 'group' }, format, b('Export', 'Export all animations in one file', () => void exportModel(true), 'primary'), b('This one only', 'Export only the animation you are looking at', () => void exportModel(false))),
  )
  const run = (): void => {
    if (document.activeElement !== name) name.value = ed.clip.name
    clips.replaceChildren(...ed.clips.map((c) => h('option', { value: c.id, selected: c.id === ed.clip.id }, c.name)))
    for (const [el, label, word] of [[undo, ed.canUndo, 'Undo'], [redo, ed.canRedo, 'Redo']] as const) {
      el.disabled = !label
      el.title = label ? `${word}: ${label}` : word
      el.setAttribute('aria-label', el.title)
    }
    document.title = `${ed.dirty ? '• ' : ''}${baseName()} – Neko Animator`
  }
  ed.on((e) => { if (e === 'doc' || e === 'model' || e === 'saved') run() })
  run()
}

function viewBar(): void {
  const bar = h('div', { class: 'viewbar' })
  const looks = [['Front', 'front', '1'], ['Side', 'left', '3'], ['Back', 'back', '4'], ['Top', 'top', '7'], ['Fit', 'keep', 'F']] as const
  for (const [label, from, key] of looks) bar.append(h('button', { type: 'button', title: `${label} (${key})`, onclick: () => view.look(from) }, label))
  bar.append(h('span', { class: 'gap' }))
  for (const [label, key, title] of [['Bones', 'bones', 'Show bones and handles (B)'], ['Body', 'mesh', 'Show the model itself'], ['Follow', 'follow', 'The camera moves along with a character that travels'], ['Ghosts', 'ghosts', 'See the previous key (pink) and next key (green) behind the pose (G)'], ['Trail', 'trail', 'Draw the path of the selected bone (T)'], ['Skeleton', 'skeleton', 'The coloured OpenPose skeleton. Drag its dots to pose (O)'], ['Weights', 'weights', 'Colours show how much the selected bone moves each part of the skin. With no bone selected, every bone has its own colour'], ['Hands', 'hands', 'Shape the fingers of each hand (H)'], ['Picture', 'picture', 'Pose from a picture (R)']] as const) {
    const el = h('button', { type: 'button', class: 'toggle', title, onclick: () => ed.setView({ [key]: !ed.view[key] }) }, label)
    const run = (): void => el.setAttribute('aria-pressed', String(ed.view[key]))
    ed.on(run)
    run()
    bar.append(el)
  }
  $('view').append(bar, handPanel(ed, (bone) => view.lookAt(bone)), picturePanel(ed))
}

function helpDialog(): void {
  const keys: [string, string][] = [
    ['Space', 'Play or pause'], ['← →', 'One frame back or forward (Shift: ten)'], [', .', 'Previous or next key'], ['Home End', 'First or last frame'],
    ['Ctrl+I', 'Import animations from other files'], ['K', 'Save the whole pose (Shift+K: only the selected bone)'], ['W E', 'Move or rotate'], ['I', 'IK on or off for the selected limb'], ['P', 'Pin or let go of the selected hand or foot'],
    ['Del', 'Delete the selected keys'], ['Ctrl+C Ctrl+V', 'Copy and paste keys, or the whole pose if no keys are selected'], ['Ctrl+Z Ctrl+Shift+Z', 'Undo and redo'],
    ['B G T', 'Bones, ghosts, trail'], ['H', 'Hands: shape the fingers'], ['O R', 'Coloured skeleton, pose from a picture'], ['1 3 4 7 F', 'Front, side, back, top, fit'], ['Ctrl+wheel', 'Zoom the timeline'], ['Shift+drag', 'On the ruler: choose frames for the Action tools (Esc: none)'],
  ]
  const d = h('dialog', { id: 'help' },
    h('header', {}, h('h1', {}, 'How it works'), h('button', { type: 'button', 'aria-label': 'Close', onclick: () => d.close() }, icon('close'))),
    h('ol', {},
      h('li', {}, 'Go to a frame on the timeline and pose the character. Each change is saved there as a key.'),
      h('li', {}, 'You only make the poses that matter: the app fills in the frames between. ', h('b', {}, 'Tween'), ' chooses how: “Start slow, end fast” for a strike, “Start fast, end slow” for a landing. Its slider adds a pose between two others.'),
      h('li', {}, 'Drag a square handle to move a hand or foot. With ', h('b', {}, 'IK'), ' on, the whole arm or leg follows. Drag a knee or elbow to swing it.'),
      h('li', {}, h('b', {}, 'Pin'), ' a foot and it stays exactly there while you move the body. Go to a later frame and press Pin again to let go. Drag the ends of the bar in the timeline to change when.'),
      h('li', {}, h('b', {}, 'Joints'), ' keeps knees, elbows, necks and wrists from bending further than they can. Click a joint to see how far it goes. On a machine, choose hinge, ball, slider or fixed for a bone. ', h('b', {}, 'Check'), ' finds broken joints in imported motion and ', h('b', {}, 'Fix joints'), ' repairs them.'),
      h('li', {}, h('b', {}, 'Hands'), ' opens a panel with both hands. Pull a fingertip down to close the finger and sideways to spread it.'),
      h('li', {}, h('b', {}, 'Picture'), ' poses the character like a picture: lay the coloured dots over the body in it. Put one picture on the first frame and one on the last, and the app makes the move between. ', h('b', {}, 'Skeleton'), ' shows the same dots on the character, and you can drag them there too.'),
      h('li', {}, h('b', {}, 'Import'), ' adds animations from other files to this character, even when they were made for a different skeleton. Under Props you can put a sword or your own model in a hand.'),
      h('li', {}, h('b', {}, 'Action'), ' is for fights and stunts: choose frames with Shift on the ruler, then spin, flip, speed up, pause on a hit, or build one move out of several. To correct recorded motion, change “This frame” beside Key pose to one of the wider choices first.'),
      h('li', {}, h('b', {}, 'Spring'), ' makes a turret, an antenna, a tail or a whole body swing after every move and come to rest. Your keys stay as they are. “Bake to keys” turns the swing into keys. A model without bones opens as a ', h('b', {}, 'machine'), ': click any part and animate it.'),
      h('li', {}, h('b', {}, 'Skin weights'), ' say which bones move each bit of skin and clothing. If hips, knees or shoulders fold or twist in a wrong way, press ', h('b', {}, 'Fix weights'), ': the app works them out anew from how real people bend. ', h('b', {}, 'Test moves'), ' adds an animation to look at the result, and “Show the old ones” lets you compare.'),
      h('li', {}, h('b', {}, 'Helper bones'), ' keep knees, hips, shoulders, elbows and wrists thick when they bend or twist. Press ', h('b', {}, 'Add helper bones'), ' once: they move by themselves in every animation and go into your exports.'),
      h('li', {}, 'Export gives you the model with its animations as GLB or FBX, for Unity, Unreal, Godot, Blender or the web. “FBX, animation only” leaves the model out, for a character your game already has.')),
    h('table', {}, ...keys.map(([k, t]) => h('tr', {}, h('th', {}, ...k.split(' ').flatMap((x) => [h('kbd', {}, x), ' '])), h('td', {}, t)))))
  d.addEventListener('click', (e) => { if (e.target === d) d.close() })
  document.body.append(d)
}

// ---------- drop and keyboard ----------

for (const type of ['dragover', 'drop'] as const) {
  window.addEventListener(type, (e) => {
    e.preventDefault()
    const files = [...(e.dataTransfer?.files ?? [])]
    if (type === 'drop' && files.length) void dropped(files)
  })
}

/** The list that was opened with the mouse last. Once it is shut again the keys are for the app, so Space plays. Whoever came with Tab stays on the list. */
let opened: Element | null = null
window.addEventListener('pointerdown', (e) => { opened = (e.target as Element).closest('select') })
window.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement
  if (e.key === 'Tab') opened = null
  // While a list is open the keyboard is on one of its entries.
  const list = t.closest('select')
  const typing = list ? list !== opened || list !== t : t.matches('input:not([type=range]):not([type=checkbox]), textarea')
  const cmd = e.ctrlKey || e.metaKey
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  if (($('help') as HTMLDialogElement).open) return
  if (cmd && key === 's') { e.preventDefault(); saveProject(); return }
  if (cmd && key === 'i') { e.preventDefault(); $('import').click(); return }
  if (cmd && key === 'o') { e.preventDefault(); $('file').click(); return }
  if (typing) return
  if (cmd) {
    if (key === 'z') { if (e.shiftKey) ed.redo(); else ed.undo() }
    else if (key === 'y') ed.redo()
    else if (key === 'c') {
      if (ed.copySelectedKeys()) toast('Keys copied')
      else { ed.copyPose(); toast('Pose copied'); lastCopy = 'pose'; return }
      lastCopy = 'keys'
    } else if (key === 'v') { if (lastCopy === 'keys') ed.pasteKeys(); else ed.pastePose() }
    else return
    e.preventDefault()
    return
  }
  if (e.altKey) return
  const limb = ed.selected >= 0 ? ed.limbOf(ed.selected) : undefined
  const actions: Record<string, () => void> = {
    ' ': () => ed.setPlaying(!ed.playing),
    ArrowLeft: () => ed.setFrame(ed.wholeFrame - (e.shiftKey ? 10 : 1)),
    ArrowRight: () => ed.setFrame(ed.wholeFrame + (e.shiftKey ? 10 : 1)),
    Home: () => ed.setFrame(0),
    End: () => ed.setFrame(ed.clip.length),
    ',': () => ed.jumpKey(-1), '.': () => ed.jumpKey(1),
    k: () => ed.keyPose(e.shiftKey),
    w: () => ed.setTool('move'), e: () => ed.setTool('rotate'),
    i: () => (limb ? ed.toggleIk(limb.id) : toast('Select a hand or foot first.')),
    p: () => (limb ? ed.togglePin(limb) : toast('Select a hand or foot first.')),
    b: () => ed.setView({ bones: !ed.view.bones }), g: () => ed.setView({ ghosts: !ed.view.ghosts }), t: () => ed.setView({ trail: !ed.view.trail }),
    h: () => ed.setView({ hands: !ed.view.hands }), o: () => ed.setView({ skeleton: !ed.view.skeleton }), r: () => ed.setView({ picture: !ed.view.picture }),
    f: () => view.look('keep'), 1: () => view.look('front'), 3: () => view.look('left'), 4: () => view.look('back'), 7: () => view.look('top'),
    Delete: () => ed.deleteSelectedKeys(), Backspace: () => ed.deleteSelectedKeys(),
    Escape: () => { ed.setRange(undefined); ed.selectKeys(new Set()); ed.select(-1) },
    '?': () => ($('help') as HTMLDialogElement).showModal(),
  }
  const run = actions[key]
  if (!run) return
  e.preventDefault()
  // A focused button or list would also react to Space.
  if (t.matches('button, select')) t.blur()
  run()
})
let lastCopy: 'keys' | 'pose' = 'pose'

// ---------- keeping the last session ----------

let saveTimer = 0
const fresh = new URLSearchParams(location.search).has('fresh')
ed.on((e) => {
  if (fresh || (e !== 'doc' && e !== 'model')) return
  clearTimeout(saveTimer)
  if (e === 'model') modelKept = keepModel(ed.model.file, ed.snapshot(), ed.files).catch(() => undefined)
  else saveTimer = window.setTimeout(() => { modelKept.then(() => keepState(ed.snapshot(), ed.files)).catch(() => undefined) }, 800)
})
/** The built-in character is only stored once there is something of yours to keep. */
let modelKept: Promise<unknown> = Promise.resolve()
async function restore(): Promise<void> {
  if (fresh) return
  const last = await lastSession().catch(() => undefined)
  if (!last) {
    modelKept = keepModel(ed.model.file, ed.snapshot(), ed.files)
    return
  }
  try {
    await ed.restore(last.model, checkState(last.state as Record<string, unknown>), last.files, view.renderer)
  } catch (e) {
    await forget().catch(() => undefined)
    say(e)
  }
}

// ---------- theme ----------

async function applyTheme(): Promise<void> {
  const t = await desktop?.theme().catch(() => null)
  const safe = (v: string | undefined): string | undefined => (v && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined)
  const [bg, fg, accent] = [safe(t?.background), safe(t?.foreground), safe(t?.accent)]
  const root = document.documentElement
  if (bg && fg) {
    const light = parseInt(bg.slice(1, 3), 16) + parseInt(bg.slice(3, 5), 16) + parseInt(bg.slice(5, 7), 16) > 382
    root.style.setProperty('--bg', bg)
    root.style.setProperty('--text', fg)
    root.style.colorScheme = light ? 'light' : 'dark'
    if (accent) root.style.setProperty('--accent', accent)
  }
  view.applyTheme()
  timeline.redraw()
}
desktop?.onTheme(() => void applyTheme())

leftPanel(ed, $('left'))
rightPanel(ed, $('right'), (bone, file) => ed.addProp(bone, file, view.renderer))
transport(ed, $('transport'), () => timeline.fit())
topBar()
viewBar()
helpDialog()

let last = performance.now()
function loop(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000)
  last = now
  ed.tick(dt)
  ed.model.update?.(dt)
  view.frame()
  timeline.draw()
  requestAnimationFrame(loop)
}

await Promise.all([restore(), applyTheme()])
timeline.fit()
requestAnimationFrame(loop)
document.body.classList.add('ready')
// ---------- AI assistants ----------

const agentApp: App = { ed, view, open: openData, baseName }
const ask = async (name: string, args?: Record<string, unknown>) => {
  const reply = await call(agentApp, name, args)
  if (name === 'save') ed.markSaved()
  return reply
}
;(window as unknown as Record<string, unknown>).nekoAnimation = { ed, view, css, tools: tools(), call: ask, guessPoints }
desktop?.onAgent(async (name, args) => {
  if (name === ' tools') return { result: tools() }
  if (name === ' hello') { toast('An AI assistant is connected. You can keep working, and Undo works on its changes too.'); return { result: true } }
  try {
    return await ask(name, args)
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
})
