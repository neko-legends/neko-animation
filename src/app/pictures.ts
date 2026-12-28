import { fromJson, fromPixels, POINTS, projector, skeletonOf, toJson, type BodyPoints, type Point, type PointName, type Skeleton } from '../core/openpose'
import type { ClipPicture } from '../core/types'
import { drawSkeleton, newCanvas, skeletonPng } from './bones'
import { download, fitCanvas, h, icon, toast } from './dom'
import type { Editor } from './editor'

/** Opens stored pictures once and keeps them. */
const opened = new WeakMap<ArrayBuffer, Promise<ImageBitmap>>()
export function imageOf(ed: Editor, p: ClipPicture): Promise<ImageBitmap> {
  const data = ed.files.get(p.source)
  if (!data) return Promise.reject(new Error('The file of this picture is missing.'))
  let image = opened.get(data)
  if (!image) opened.set(data, (image = createImageBitmap(new Blob([data]))))
  return image
}

/** The character's own skeleton where a picture would show it, before anyone placed the points. */
export function guessPoints(ed: Editor, p: ClipPicture): BodyPoints {
  const scale = (p.height * 0.8) / ed.rig.height
  return skeletonOf(ed.rig, projector(ed.rig, p.fit ?? { view: p.view, scale, x: p.width / 2, y: p.height * 0.92 })).body
}
export const pointsOf = (p: ClipPicture): BodyPoints | undefined => p.points as BodyPoints | undefined

/** Reads a coloured skeleton from a file: the usual JSON, or a picture of one. */
export async function readSkeleton(file: { name: string; data: ArrayBuffer }, size?: { width: number; height: number }): Promise<{ skeleton: Skeleton; size: { width: number; height: number } | undefined }> {
  if (/\.json$/i.test(file.name)) return fromJson(new TextDecoder().decode(file.data), size)
  const image = await createImageBitmap(new Blob([file.data])).catch(() => { throw new Error(`${file.name} is not a picture or JSON file that can be opened.`) })
  const [, ctx] = newCanvas(image)
  ctx.drawImage(image, 0, 0)
  const s = fromPixels(ctx.getImageData(0, 0, image.width, image.height).data, image)
  if (!size) return { skeleton: s, size: { width: image.width, height: image.height } }
  const [x, y] = [size.width / image.width, size.height / image.height]
  return { skeleton: { body: Object.fromEntries(Object.entries(s.body).map(([n, p]) => [n, [p[0] * x, p[1] * y]])), hands: {} }, size }
}

const VIEWS = [[0, 'From the front'], [90, 'From its left'], [180, 'From behind'], [-90, 'From its right']] as const

/** The panel where you lay the coloured skeleton over a picture, and the character takes that pose. */
export function picturePanel(ed: Editor): HTMLElement {
  const canvas = h('canvas', { tabindex: 0, 'aria-label': 'Picture with the coloured skeleton' })
  const title = h('h2', {})
  const empty = h('p', { class: 'hint' }, 'Add a picture of a pose to this frame, then drag the coloured dots onto the body in it. The character takes the pose. Add the pose it should end in on a later frame, and the app fills in the frames between.')
  const hint = h('p', { class: 'hint' }, 'Drag a dot onto its place. Scroll on it to bring it nearer or further.')
  const say = (e: unknown): void => toast(e instanceof Error ? e.message : String(e), true)
  const picker = (accept: string, label: string, use: (f: { name: string; data: ArrayBuffer }) => Promise<void>): HTMLInputElement => {
    const el = h('input', { type: 'file', hidden: true, accept, 'aria-label': label, onchange: () => {
      const f = el.files?.[0]
      el.value = ''
      if (f) void f.arrayBuffer().then((data) => use({ name: f.name, data })).catch(say)
    } })
    return el
  }
  const add = picker('.png,.jpg,.jpeg,.webp', 'Picture of a pose', async (f) => { await ed.addPicture(f.name, f.data) })
  const load = picker('.json,.png,.jpg,.webp', 'Skeleton file', async (f) => {
    const p = ed.picture
    const { skeleton } = await readSkeleton(f, p)
    if (p) ed.posePicture(p.id, skeleton)
    else ed.poseFrom(skeleton)
  })
  const button = (label: string, tip: string, fn: () => void, cls = ''): HTMLButtonElement => h('button', { type: 'button', title: tip, class: cls, onclick: fn }, label)
  const view = h('select', { 'aria-label': 'Side the picture shows', onchange: () => {
    const p = ed.picture
    if (!p) return
    // Points placed for another side would turn the body the wrong way.
    ed.changePicture(p.id, { view: Number(view.value) })
    const points = pointsOf(p)
    if (points) pose(p.id, { ...points })
  } }, ...VIEWS.map(([v, t]) => h('option', { value: String(v) }, t)))
  const skeleton = (): { s: Skeleton; size: { width: number; height: number } } | undefined => {
    const p = ed.picture
    const size = p ?? { width: 768, height: 1024 }
    const fit = p?.fit ?? { view: p?.view ?? 0, scale: (size.height * 0.8) / ed.rig.height, x: size.width / 2, y: size.height * 0.92 }
    return { s: skeletonOf(ed.rig, projector(ed.rig, fit)), size: { width: size.width, height: size.height } }
  }
  const save = (kind: 'png' | 'json'): void => {
    const { s, size } = skeleton()!
    const name = `skeleton-${ed.wholeFrame}.${kind}`
    if (kind === 'json') download(toJson(s, size), name)
    else void skeletonPng(s, size).then((d) => download(d as Uint8Array<ArrayBuffer>, name)).catch(say)
  }
  const reset = button('Start over', 'Put the dots back where the character stands now', () => { const p = ed.picture; if (p) { const { points: _, fit: __, ...rest } = p; ed.setClip({ ...ed.clip, pictures: ed.clip.pictures!.map((x) => (x.id === p.id ? rest : x)) }, 'Reset points') } })
  const remove = button('Remove', 'Take this picture away. The pose stays.', () => { if (ed.picture) ed.removePicture(ed.picture.id) })
  const body = h('div', { class: 'picture-body' }, canvas, hint, h('div', { class: 'row' }, view, reset, remove))
  const panel = h('div', { class: 'float picture-panel', role: 'dialog', 'aria-label': 'Pose from a picture' },
    h('header', {}, title, h('button', { type: 'button', 'aria-label': 'Close picture', onclick: () => ed.setView({ picture: false }) }, icon('close', 13))),
    empty, body, add, load,
    h('div', { class: 'row' }, button('Add picture', 'Put a picture of a pose on this frame', () => add.click(), 'primary'), button('Open skeleton', 'Take the pose from a coloured skeleton: OpenPose JSON, or a picture of one', () => load.click())),
    h('div', { class: 'row' }, button('Save as PNG', 'The coloured skeleton of this frame on black, for image tools such as ControlNet', () => save('png')), button('Save as JSON', 'The same skeleton as OpenPose JSON', () => save('json'))))

  let drag: { name: PointName; points: Record<string, Point>; id: string } | undefined
  let over: PointName | undefined
  let scale = 1
  const pose = (id: string, points: Record<string, Point>): void => {
    try { ed.posePicture(id, { body: points, hands: {} }) } catch (e) { say(e) }
  }
  const spot = (e: MouseEvent): [number, number] => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) / scale, (e.clientY - r.top) / scale] }
  const nearest = (e: MouseEvent): { name: PointName; points: Record<string, Point>; id: string } | undefined => {
    const p = ed.picture
    if (!p) return undefined
    const points = { ...(pointsOf(p) ?? guessPoints(ed, p)) } as Record<string, Point>
    const [x, y] = spot(e)
    let best: PointName | undefined
    let near = 14 / scale
    for (const name of POINTS) {
      const q = points[name]
      const d = q ? Math.hypot(q[0] - x, q[1] - y) : Infinity
      if (d < near) [near, best] = [d, name]
    }
    return best && { name: best, points, id: p.id }
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    drag = nearest(e)
    if (!drag) return
    canvas.setPointerCapture(e.pointerId)
    const p = ed.picture!
    // The solver works on the picture's own frame.
    ed.setFrame(p.f)
    ed.beginDrag('Pose from picture')
  })
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) {
      const now = nearest(e)?.name
      canvas.style.cursor = now ? 'grab' : ''
      if (now !== over) { over = now; void draw() }
      return
    }
    const [x, y] = spot(e)
    const z = drag.points[drag.name]?.[2]
    drag.points[drag.name] = z === undefined ? [x, y] : [x, y, z]
    if (drag.name.endsWith('_shoulder')) {
      const [a, b] = [drag.points.left_shoulder, drag.points.right_shoulder]
      if (a && b) drag.points.neck = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    }
    pose(drag.id, drag.points)
  })
  const end = (): void => { if (drag) { drag = undefined; ed.endDrag() } }
  canvas.addEventListener('pointerup', end)
  canvas.addEventListener('pointercancel', end)
  canvas.addEventListener('wheel', (e) => {
    const n = nearest(e)
    if (!n) return
    e.preventDefault()
    const p = n.points[n.name]!
    const z = Math.max(-1, Math.min(1, Math.round(((p[2] ?? 0) - Math.sign(e.deltaY) * 0.25) * 4) / 4))
    n.points[n.name] = [p[0], p[1], z]
    pose(n.id, n.points)
    hint.textContent = `${n.name.replace('_', ' ')}: ${z ? `${Math.abs(z * 100)}% ${z > 0 ? 'nearer' : 'further away'}` : 'level with the joint before it'}`
  }, { passive: false })

  const draw = async (): Promise<void> => {
    const p = ed.picture
    if (!p || panel.hidden) return
    const image = await imageOf(ed, p).catch(() => undefined)
    if (ed.picture !== p) return
    const [maxW, maxH] = [292, Math.max(160, (panel.parentElement?.clientHeight ?? 600) - 250)]
    scale = Math.min(maxW / p.width, maxH / p.height)
    const [w, ht] = [p.width * scale, p.height * scale]
    Object.assign(canvas.style, { width: `${w}px`, height: `${ht}px` })
    const ctx = fitCanvas(canvas, w, ht)
    ctx.save()
    ctx.scale(scale, scale)
    if (image) ctx.drawImage(image, 0, 0)
    ctx.globalAlpha = pointsOf(p) ? 0.85 : 0.5
    const points = pointsOf(p) ?? guessPoints(ed, p)
    // Thin lines, so the body in the picture stays visible.
    drawSkeleton(ctx, { body: points, hands: {} }, 3.5 / scale, 'body', 1.3 / scale)
    ctx.globalAlpha = 1
    const on = (drag?.name ?? over) && points[(drag?.name ?? over)!]
    if (on) {
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 2 / scale
      ctx.beginPath()
      ctx.arc(on[0], on[1], 8 / scale, 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.restore()
  }
  const run = (): void => {
    panel.hidden = !ed.view.picture
    if (panel.hidden) return
    const p = ed.picture
    title.textContent = p ? `Picture on frame ${p.f}` : 'Pose from a picture'
    empty.hidden = !!p
    body.hidden = !p
    if (!p) return
    view.value = String(VIEWS.find(([v]) => v === p.view)?.[0] ?? '')
    reset.disabled = !p.points
    void draw()
  }
  ed.on(() => { if (!ed.playing) run() })
  run()
  return panel
}
