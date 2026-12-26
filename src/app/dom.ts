type Child = Node | string | null | undefined | false
type Props = Record<string, unknown>

/** Small element builder. Text always goes in as text, so names from model files cannot inject HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener)
    else if (k === 'class') el.className = String(v)
    else if (k in el && k !== 'list') (el as unknown as Props)[k] = v
    else el.setAttribute(k, String(v))
  }
  for (const c of children) if (c) el.append(c)
  return el
}

const PATHS: Record<string, string> = {
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M6 5h4v14H6zM14 5h4v14h-4z',
  first: 'M6 5h2v14H6zM19 5v14L9 12z',
  last: 'M16 5h2v14h-2zM5 5v14l10-7z',
  prev: 'M12 4l-8 8 8 8 1.8-1.8L7.6 12l6.200-6.200z',
  next: 'M12 4l8 8-8 8-1.800-1.800L16.400 12l-6.200-6.200z',
  pin: 'M8 3h8v2l-1 1v5l3 3v2h-5v5l-1 1-1-1v-5H6v-2l3-3V6L8 5z',
  key: 'M12 3l7 9-7 9-7-9z',
  loop: 'M7 7h9V4l5 4.500-5 4.500v-3H9v3H7zM17 17H8v3l-5-4.500 5-4.500v3h7v-3h2z',
  undo: 'M9 5v4h5a5.500 5.500 0 010 11H8v-2.500h6a3 3 0 000-6H9v4L3 10z',
  redo: 'M15 5v4h-5a5.500 5.500 0 000 11h6v-2.500h-6a3 3 0 010-6h5v4l6-5.500z',
  close: 'M6.400 5L12 10.600 17.600 5 19 6.400 13.400 12 19 17.600 17.600 19 12 13.400 6.400 19 5 17.600 10.600 12 5 6.400z',
}
export function icon(name: string, size = 16): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(NS, 'path')
  path.setAttribute('d', PATHS[name] ?? '')
  path.setAttribute('fill', 'currentColor')
  svg.append(path)
  return svg
}

let toastTimer = 0
export function toast(text: string, bad = false): void {
  const el = document.getElementById('toast')!
  el.textContent = text
  el.className = bad ? 'show bad' : 'show'
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => { el.className = '' }, bad ? 7000 : 3200)
}

export const css = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

export function download(data: BlobPart, name: string): void {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }))
  h('a', { href: url, download: name }).click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

/** Fits a canvas to its box at the screen's real pixel density. */
export function fitCanvas(c: HTMLCanvasElement, w: number, ht: number): CanvasRenderingContext2D {
  const r = window.devicePixelRatio || 1
  const [pw, ph] = [Math.max(1, Math.round(w * r)), Math.max(1, Math.round(ht * r))]
  if (c.width !== pw || c.height !== ph) {
    c.width = pw
    c.height = ph
  }
  const ctx = c.getContext('2d')!
  ctx.setTransform(r, 0, 0, r, 0, 0)
  ctx.clearRect(0, 0, w, ht)
  return ctx
}
