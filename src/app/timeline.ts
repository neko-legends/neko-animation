import { keyName, parseKeyName, pinEnd } from '../core/clip'
import { easeTime, sameValue } from '../core/curve'
import { readName } from '../core/names'
import { parseTrackId, type Clip, type Ease, type Pin } from '../core/types'
import { css, fitCanvas, h } from './dom'
import type { Editor } from './editor'

const LABELS = 176
const RULER = 24
const ROW = 20

interface Row {
  readonly label: string
  readonly kind: 'all' | 'pins' | 'prop' | 'group' | 'track'
  readonly prop?: string
  readonly tracks: readonly string[]
  readonly limb?: string
  readonly group?: string
  readonly node?: number
}

type Drag =
  | { kind: 'scrub' }
  | { kind: 'range'; from: number }
  | { kind: 'keys'; from: Clip; names: ReadonlySet<string>; startX: number; moved: boolean }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; add: boolean }
  | { kind: 'pin'; pin: Pin; edge: 'start' | 'end' }
  | { kind: 'pan'; x: number; y: number }

export class Timeline {
  private readonly canvas = h('canvas', { class: 'timeline', tabIndex: 0 })
  private rows: Row[] = []
  private open = new Set<string>(['Parts'])
  private pxPerFrame = 8
  private scrollX = 0
  private scrollY = 0
  private drag: Drag | undefined
  private stale = true
  private fitted = false
  private shownClip = ''

  constructor(private readonly box: HTMLElement, private readonly ed: Editor) {
    box.append(this.canvas)
    this.canvas.addEventListener('pointerdown', (e) => this.down(e))
    this.canvas.addEventListener('pointermove', (e) => this.move(e))
    this.canvas.addEventListener('pointerup', (e) => this.up(e))
    this.canvas.addEventListener('pointercancel', (e) => this.up(e))
    this.canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false })
    new ResizeObserver(() => {
      if (!this.fitted) this.fit()
      this.stale = true
    }).observe(box)
    ed.on((e) => {
      if (e === 'model') { this.open = new Set(['Parts']); this.fit() }
      if (e === 'model' || e === 'doc') this.build()
      if (ed.clip.id !== this.shownClip) {
        this.shownClip = ed.clip.id
        this.fit()
      }
      if (e === 'frame' && ed.playing) this.follow()
      this.stale = true
    })
    this.build()
  }

  redraw(): void { this.stale = true }
  fit(): void {
    const w = this.box.clientWidth - LABELS - 28
    if (w <= 0) return
    this.fitted = true
    this.pxPerFrame = Math.min(40, Math.max(0.5, w / this.ed.clip.length))
    this.scrollX = 0
    this.stale = true
  }
  private follow(): void {
    const x = this.x(this.ed.frame)
    if (x > this.box.clientWidth - 20 || x < LABELS) this.scrollX = Math.max(0, this.ed.frame * this.pxPerFrame - 20)
  }

  private groupOf(node: number): string {
    const { rig } = this.ed
    if (rig.machine) return 'Parts'
    if (rig.human.get('center:hips') === node) return 'Body'
    // A bone we cannot name (a twist bone, a sleeve) belongs with the part it hangs from.
    for (let i = node; i >= 0; i = rig.nodes[i]!.parent) {
      const { side, part } = readName(rig.nodes[i]!.label)
      if (!part) continue
      const S = side === 'left' ? 'Left' : side === 'right' ? 'Right' : ''
      if (part === 'hips') return i === node ? 'Body' : 'Other'
      if (!S || part === 'spine' || part === 'chest' || part === 'neck' || part === 'head') return i === node ? 'Spine and head' : 'Other'
      if (part === 'shoulder' || part === 'upperArm' || part === 'lowerArm' || part === 'hand') return `${S} arm`
      if (part.endsWith('Leg') || part === 'foot' || part === 'toes') return `${S} leg`
      return `${S} fingers`
    }
    return 'Other'
  }

  private build(): void {
    const { ed } = this
    const ids = Object.keys(ed.clip.tracks)
    const rows: Row[] = [{ label: 'All keys', kind: 'all', tracks: ids }]
    for (const l of ed.limbs) rows.push({ label: `${l.label} pin`, kind: 'pins', tracks: [], limb: l.id, node: l.end })
    for (const p of ed.props) if (ed.clip.holds?.some((x) => x.prop === p.id)) rows.push({ label: `${p.name} is on`, kind: 'prop', tracks: [], prop: p.id })
    const groups = new Map<string, { id: string; node: number; label: string }[]>()
    for (const id of ids) {
      const { node, channel } = parseTrackId(id)
      const i = channel === 'w' ? -1 : (ed.rig.byKey.get(node) ?? -1)
      const g = channel === 'w' ? 'Face' : i < 0 ? 'Not on this model' : this.groupOf(i)
      const name = i < 0 ? node : ed.rig.nodes[i]!.label
      const label = channel === 'p' ? `${name} · move` : channel === 's' ? `${name} · size` : name
      groups.set(g, [...(groups.get(g) ?? []), { id, node: i, label }])
    }
    const order = ['Parts', 'Body', 'Spine and head', 'Left arm', 'Right arm', 'Left fingers', 'Right fingers', 'Left leg', 'Right leg', 'Face', 'Other', 'Not on this model']
    for (const g of order) {
      const list = groups.get(g)
      if (!list) continue
      list.sort((a, b) => a.node - b.node)
      rows.push({ label: g, kind: 'group', tracks: list.map((t) => t.id), group: g })
      if (this.open.has(g)) for (const t of list) rows.push({ label: t.label, kind: 'track', tracks: [t.id], node: t.node })
    }
    this.rows = rows
    this.clampScroll()
  }

  private x(f: number): number { return LABELS + 10 + f * this.pxPerFrame - this.scrollX }
  private frameAt(x: number): number { return (x - LABELS - 10 + this.scrollX) / this.pxPerFrame }
  private rowAt(y: number): number { return y < RULER ? -1 : Math.floor((y - RULER + this.scrollY) / ROW) }
  private clampScroll(): void {
    const roomY = Math.max(0, this.rows.length * ROW + 8 - (this.box.clientHeight - RULER))
    const roomX = Math.max(0, this.ed.clip.length * this.pxPerFrame + 60 - (this.box.clientWidth - LABELS))
    this.scrollY = Math.max(0, Math.min(roomY, this.scrollY))
    this.scrollX = Math.max(0, Math.min(roomX, this.scrollX))
  }

  /** Names of the keys under the pointer in a row (a group row holds several). */
  private keysAt(x: number, row: Row | undefined): string[] {
    if (!row || row.kind === 'pins') return []
    const { clip } = this.ed
    let best: number | undefined
    for (const id of row.tracks) for (const k of clip.tracks[id] ?? []) {
      const d = Math.abs(this.x(k.f) - x)
      if (d <= 7 && (best === undefined || d < Math.abs(this.x(best) - x))) best = k.f
    }
    if (best === undefined) return []
    return row.tracks.filter((id) => clip.tracks[id]?.some((k) => k.f === best)).map((id) => keyName(id, best))
  }
  private pinEdgeAt(x: number, row: Row | undefined): { pin: Pin; edge: 'start' | 'end' } | undefined {
    if (row?.kind !== 'pins') return undefined
    const { clip } = this.ed
    for (const pin of clip.pins) {
      if (pin.limb !== row.limb) continue
      if (Math.abs(this.x(Math.min(clip.length, pinEnd(clip, pin))) - x) < 6) return { pin, edge: 'end' }
      if (Math.abs(this.x(pin.start) - x) < 6) return { pin, edge: 'start' }
    }
    return undefined
  }

  private at(e: PointerEvent | WheelEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  private down(e: PointerEvent): void {
    const { ed } = this
    const { x, y } = this.at(e)
    this.canvas.setPointerCapture(e.pointerId)
    this.canvas.focus()
    if (e.button === 1) {
      e.preventDefault()
      this.drag = { kind: 'pan', x, y }
      return
    }
    if (e.button !== 0) return
    const row = this.rows[this.rowAt(y)]
    if (y < RULER && x >= LABELS) {
      if (e.shiftKey) {
        this.drag = { kind: 'range', from: this.frameAt(x) }
        ed.setRange(undefined)
        return
      }
      this.drag = { kind: 'scrub' }
      ed.setFrame(this.frameAt(x))
      return
    }
    if (x < LABELS) {
      if (!row) return
      if (row.group) {
        if (!this.open.delete(row.group)) this.open.add(row.group)
        this.build()
        this.stale = true
      } else if (row.node !== undefined && row.node >= 0) ed.select(row.node)
      return
    }
    const edge = this.pinEdgeAt(x, row)
    if (edge) {
      this.drag = { kind: 'pin', ...edge }
      ed.beginDrag('Change pin')
      return
    }
    if (row?.kind === 'pins') {
      ed.setFrame(this.frameAt(x))
      ed.select(row.node!)
      return
    }
    const keys = this.keysAt(x, row)
    if (keys.length) {
      const more = e.shiftKey || e.ctrlKey || e.metaKey
      const all = keys.every((k) => ed.selectedKeys.has(k))
      let names = ed.selectedKeys
      if (more) {
        const next = new Set(names)
        for (const k of keys) if (all) next.delete(k); else next.add(k)
        names = next
      } else if (!all) names = new Set(keys)
      ed.selectKeys(names)
      if (names.size) {
        this.drag = { kind: 'keys', from: ed.clip, names, startX: x, moved: false }
        ed.beginDrag('Move keys')
      }
      return
    }
    this.drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, add: e.shiftKey }
  }
  private move(e: PointerEvent): void {
    const { ed } = this
    const { x, y } = this.at(e)
    const d = this.drag
    if (!d) {
      const row = this.rows[this.rowAt(y)]
      this.canvas.style.cursor = x >= LABELS && this.pinEdgeAt(x, row) ? 'ew-resize' : x < LABELS || this.keysAt(x, row).length ? 'pointer' : y < RULER ? 'col-resize' : ''
      return
    }
    if (d.kind === 'scrub') ed.setFrame(this.frameAt(x))
    else if (d.kind === 'range') ed.setRange([d.from, this.frameAt(x)])
    else if (d.kind === 'keys') {
      if (!d.moved && Math.abs(x - d.startX) < 4) return
      d.moved = true
      ed.moveSelectedKeys((x - d.startX) / this.pxPerFrame, d.from, d.names)
    } else if (d.kind === 'pin') this.dragPin(d.pin, d.edge, Math.round(this.frameAt(x)))
    else if (d.kind === 'pan') {
      this.scrollX -= x - d.x
      this.scrollY -= y - d.y
      d.x = x
      d.y = y
      this.clampScroll()
    } else {
      d.x1 = x
      d.y1 = y
    }
    this.stale = true
  }
  private dragPin(pin: Pin, edge: 'start' | 'end', f: number): void {
    const { ed } = this
    const { clip } = ed
    const now = clip.pins.find((p) => p.id === pin.id)
    if (!now) return
    const same = clip.pins.filter((p) => p.limb === pin.limb && p.id !== pin.id)
    if (edge === 'start') {
      const floor = Math.max(0, ...same.filter((p) => p.start < now.start).map((p) => pinEnd(clip, p)))
      ed.changePin(pin.id, { start: Math.max(floor, Math.min(f, Math.min(clip.length, pinEnd(clip, now) - 1))) })
    } else {
      const ceiling = Math.min(clip.length + 1, ...same.filter((p) => p.start > now.start).map((p) => p.start))
      const end = Math.max(now.start + 1, Math.min(f, ceiling))
      ed.changePin(pin.id, { end: end >= clip.length && ceiling > clip.length ? null : end })
    }
  }
  private up(e: PointerEvent): void {
    const d = this.drag
    this.drag = undefined
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId)
    const { ed } = this
    if (d?.kind === 'pin') {
      ed.settlePin(d.pin.id)
      ed.endDrag()
    } else if (d?.kind === 'keys') {
      ed.endDrag()
      const only = new Set([...d.names].map((n) => parseKeyName(n).f))
      if (!d.moved && only.size === 1) ed.setFrame([...only][0]!)
    } else if (d?.kind === 'box') this.boxSelect(d)
    this.stale = true
  }
  private boxSelect(d: Extract<Drag, { kind: 'box' }>): void {
    const { ed } = this
    if (Math.hypot(d.x1 - d.x0, d.y1 - d.y0) < 4) {
      if (ed.selectedKeys.size) ed.selectKeys(new Set())
      else ed.setFrame(this.frameAt(d.x0))
      return
    }
    const [xa, xb] = [Math.min(d.x0, d.x1), Math.max(d.x0, d.x1)]
    const [ra, rb] = [this.rowAt(Math.max(RULER, Math.min(d.y0, d.y1))), this.rowAt(Math.max(d.y0, d.y1))]
    const names = new Set(d.add ? ed.selectedKeys : [])
    for (const row of this.rows.slice(Math.max(0, ra), rb + 1)) {
      for (const id of row.tracks) for (const k of ed.clip.tracks[id] ?? []) {
        const x = this.x(k.f)
        if (x >= xa && x <= xb) names.add(keyName(id, k.f))
      }
    }
    ed.selectKeys(names)
  }
  private wheel(e: WheelEvent): void {
    e.preventDefault()
    const { x } = this.at(e)
    const d = e.deltaMode === 1 ? 16 : 1
    if (e.ctrlKey || e.metaKey) {
      const f = this.frameAt(x)
      this.pxPerFrame = Math.min(60, Math.max(0.3, this.pxPerFrame * Math.exp(-e.deltaY * d * 0.0025)))
      this.scrollX = LABELS + 10 + f * this.pxPerFrame - x
    } else if (e.shiftKey) this.scrollX += (e.deltaY || e.deltaX) * d
    else {
      this.scrollY += e.deltaY * d
      this.scrollX += e.deltaX * d
    }
    this.clampScroll()
    this.stale = true
  }

  /** A bar with the shape of the easing between two keys, where something moves. */
  private drawTweens(ctx: CanvasRenderingContext2D, row: Row, mid: number, from: number, to: number, color: string): void {
    const spans = new Map<number, { end: number; e: Ease }>()
    for (const id of row.tracks) {
      const track = this.ed.clip.tracks[id] ?? []
      for (let k = 0; k + 1 < track.length; k++) {
        const [a, b] = [track[k]!, track[k + 1]!]
        if (b.f < from || a.f > to || (b.f - a.f) * this.pxPerFrame < 16 || sameValue(a.v, b.v, id.endsWith('|q'))) continue
        const now = spans.get(a.f)
        if (!now || b.f < now.end) spans.set(a.f, { end: b.f, e: a.e })
      }
    }
    ctx.fillStyle = ctx.strokeStyle = color
    ctx.lineWidth = 1.3
    let done = -1
    for (const [f, { end, e }] of [...spans].sort((a, b) => a[0] - b[0])) {
      if (f < done) continue
      done = end
      const [a, b] = [this.x(f), this.x(end)]
      ctx.globalAlpha = 0.17
      ctx.fillRect(a, mid - 6, b - a, 12)
      ctx.globalAlpha = 0.75
      ctx.beginPath()
      const [x0, wide] = [a + 7, b - a - 14]
      for (let n = 0; n <= 16; n++) ctx.lineTo(x0 + (wide * n) / 16, mid + 4 - 8 * easeTime(e, n / 16))
      if (wide > 6) ctx.stroke()
    }
    ctx.globalAlpha = 1
  }

  draw(): void {
    if (!this.stale) return
    this.stale = false
    const { ed } = this
    const { clip } = ed
    const [w, ht] = [this.box.clientWidth, this.box.clientHeight]
    if (!w || !ht) return
    const ctx = fitCanvas(this.canvas, w, ht)
    const c = { bg: css('--bg'), panel: css('--panel'), line: css('--line'), text: css('--text'), dim: css('--dim'), accent: css('--accent'), key: css('--key'), left: css('--left'), right: css('--right') }
    ctx.font = '12px system-ui, sans-serif'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = c.bg
    ctx.fillRect(0, 0, w, ht)

    ctx.save()
    ctx.beginPath()
    ctx.rect(LABELS, RULER, w - LABELS, ht - RULER)
    ctx.clip()
    const step = [1, 2, 5, 10, 15, 30, 60, 150, 300, 600, 1500, 3000, 6000].find((s) => s * this.pxPerFrame >= 46) ?? 12000
    const [from, to] = [Math.max(0, Math.floor(this.frameAt(LABELS))), Math.min(clip.length, Math.ceil(this.frameAt(w)))]
    ctx.fillStyle = c.panel
    ctx.fillRect(this.x(0), RULER, clip.length * this.pxPerFrame, ht)
    ctx.fillStyle = c.line
    for (let f = Math.ceil(from / step) * step; f <= to; f += step) ctx.fillRect(Math.round(this.x(f)), RULER, 1, ht)
    this.rows.forEach((row, r) => {
      const y = RULER + r * ROW - this.scrollY
      if (y + ROW < RULER || y > ht) return
      const mid = y + ROW / 2
      if (row.node !== undefined && row.node >= 0 && row.node === ed.selected) {
        ctx.fillStyle = `color-mix(in srgb, ${c.accent} 16%, transparent)`
        ctx.fillRect(LABELS, y, w, ROW)
      }
      ctx.fillStyle = c.line
      ctx.fillRect(LABELS, y + ROW - 1, w, 1)
      if (row.kind === 'prop') {
        const p = ed.props.find((q) => q.id === row.prop)
        const on = [{ f: 0, bone: p?.bone ?? null }, ...(clip.holds ?? []).filter((q) => q.prop === row.prop)]
        on.forEach((q, k) => {
          const end = on[k + 1]?.f ?? clip.length
          if (end <= q.f) return
          const [a, b] = [this.x(q.f), this.x(end)]
          ctx.fillStyle = q.bone === null ? c.dim : q.bone === p?.bone ? c.accent : c.text
          ctx.globalAlpha = 0.35
          ctx.beginPath()
          ctx.roundRect(a + 1, y + 3, Math.max(3, b - a - 2), ROW - 7, 4)
          ctx.fill()
          ctx.globalAlpha = 1
          ctx.fillStyle = c.text
          const label = q.bone === null ? 'gone' : (ed.rig.nodes[ed.rig.byKey.get(q.bone) ?? -1]?.label ?? q.bone).replace(/^mixamorig\d*:/, '')
          if (b - a > 34) ctx.fillText(short(ctx, label, b - a - 14), Math.max(a, LABELS) + 7, mid)
        })
        return
      }
      if (row.kind === 'pins') {
        const color = row.limb!.startsWith('right') ? c.right : row.limb!.startsWith('left') ? c.left : c.accent
        for (const pin of clip.pins) {
          if (pin.limb !== row.limb) continue
          const [a, b] = [this.x(pin.start), this.x(Math.min(clip.length, pinEnd(clip, pin)))]
          ctx.fillStyle = color
          ctx.globalAlpha = 0.3
          const [ea, eb] = [this.x(Math.max(0, pin.start - pin.ease)), this.x(Math.min(clip.length, pinEnd(clip, pin) + pin.ease))]
          ctx.fillRect(ea, y + 7, eb - ea, ROW - 14)
          ctx.globalAlpha = 0.85
          ctx.beginPath()
          ctx.roundRect(a, y + 3, Math.max(4, b - a), ROW - 7, 4)
          ctx.fill()
          ctx.globalAlpha = 1
          ctx.fillStyle = c.bg
          if (b - a > 60) ctx.fillText('pinned', Math.max(a, LABELS) + 8, mid)
          ctx.fillRect(a + 2, y + 6, 2, ROW - 13)
          ctx.fillRect(b - 4, y + 6, 2, ROW - 13)
        }
        return
      }
      this.drawTweens(ctx, row, mid, from, to, c.accent)
      const seen = new Map<number, { on: boolean; hold: boolean }>()
      for (const id of row.tracks) for (const k of clip.tracks[id] ?? []) {
        if (k.f < from - 1 || k.f > to + 1) continue
        const s = seen.get(k.f) ?? { on: false, hold: false }
        s.on ||= ed.selectedKeys.has(keyName(id, k.f))
        s.hold ||= k.e === 'hold'
        seen.set(k.f, s)
      }
      const size = row.kind === 'track' ? 4 : 5
      const tight = this.pxPerFrame < 5
      for (const [f, s] of seen) {
        const x = this.x(f)
        ctx.fillStyle = s.on ? c.accent : row.kind === 'track' ? c.key : c.text
        if (s.hold) ctx.fillRect(x - size + 1, mid - size + 1, size * 2 - 2, size * 2 - 2)
        else if (tight && seen.size > 60) ctx.fillRect(x - 0.7, mid - size, 1.4, size * 2)
        else {
          ctx.beginPath()
          ctx.moveTo(x, mid - size)
          ctx.lineTo(x + size, mid)
          ctx.lineTo(x, mid + size)
          ctx.lineTo(x - size, mid)
          ctx.fill()
        }
      }
    })
    const d = this.drag
    if (d?.kind === 'box') {
      ctx.strokeStyle = c.accent
      ctx.fillStyle = `color-mix(in srgb, ${c.accent} 15%, transparent)`
      ctx.fillRect(d.x0, d.y0, d.x1 - d.x0, d.y1 - d.y0)
      ctx.strokeRect(d.x0, d.y0, d.x1 - d.x0, d.y1 - d.y0)
    }
    ctx.restore()

    // Ruler and playhead.
    ctx.save()
    ctx.beginPath()
    ctx.rect(LABELS, 0, w - LABELS, ht)
    ctx.clip()
    if (ed.range) {
      const [a, b] = [this.x(ed.range[0]), this.x(ed.range[1])]
      ctx.fillStyle = `color-mix(in srgb, ${c.accent} 13%, transparent)`
      ctx.fillRect(a, RULER, b - a, ht)
      ctx.fillStyle = `color-mix(in srgb, ${c.accent} 42%, transparent)`
      ctx.fillRect(a, 2, b - a, RULER - 4)
    }
    // Frames with a picture to pose from.
    for (const p of ed.clip.pictures ?? []) {
      const x = this.x(p.f)
      ctx.strokeStyle = c.accent
      ctx.lineWidth = 1.2
      ctx.strokeRect(x - 5, RULER - 8, 10, 7)
      ctx.fillStyle = c.accent
      ctx.beginPath()
      ctx.moveTo(x - 4, RULER - 2); ctx.lineTo(x - 1, RULER - 6); ctx.lineTo(x + 1, RULER - 4); ctx.lineTo(x + 2.500, RULER - 5.500); ctx.lineTo(x + 4, RULER - 2)
      ctx.fill()
    }
    ctx.fillStyle = c.dim
    for (let f = Math.ceil(from / step) * step; f <= to; f += step) if (Math.abs(this.x(f) + 9 - this.x(ed.frame)) > 26) ctx.fillText(String(f), this.x(f) + 3, RULER / 2)
    const px = this.x(ed.frame)
    ctx.fillStyle = c.accent
    ctx.fillRect(px - 0.75, RULER - 4, 1.5, ht)
    const label = String(ed.wholeFrame)
    const lw = Math.max(22, ctx.measureText(label).width + 10)
    ctx.beginPath()
    ctx.roundRect(px - lw / 2, 3, lw, 18, 4)
    ctx.fill()
    ctx.fillStyle = c.bg
    ctx.textAlign = 'center'
    ctx.fillText(label, px, RULER / 2 + 0.5)
    ctx.textAlign = 'left'
    ctx.restore()

    // Names.
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, RULER, LABELS, ht)
    ctx.clip()
    this.rows.forEach((row, r) => {
      const y = RULER + r * ROW - this.scrollY
      if (y + ROW < RULER || y > ht) return
      const on = row.node !== undefined && row.node >= 0 && row.node === ed.selected
      ctx.fillStyle = on ? c.accent : row.kind === 'track' ? c.dim : c.text
      const indent = row.kind === 'track' ? 28 : row.kind === 'group' ? 22 : 10
      if (row.kind === 'group') ctx.fillText(this.open.has(row.group!) ? '▾' : '▸', 8, y + ROW / 2)
      ctx.fillText(short(ctx, row.label, LABELS - indent - 8), indent, y + ROW / 2)
    })
    ctx.restore()
    ctx.fillStyle = c.line
    ctx.fillRect(LABELS - 1, 0, 1, ht)
    ctx.fillRect(0, RULER - 1, w, 1)
  }
}

function short(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text
  let t = text
  while (t.length > 2 && ctx.measureText(`${t}…`).width > width) t = t.slice(0, -1)
  return `${t}…`
}
