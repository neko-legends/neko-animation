import { COLORS, HAND_LINES, LINES, POINTS, type HandPoints, type Skeleton, type Size } from '../core/openpose'

const rgb = (c: readonly number[], times = 1): string => `rgb(${c.map((v) => Math.round(v * times)).join(' ')})`
export const colorOf = (point: number): string => rgb(COLORS[point]!)

/** Draws the coloured skeleton the way image tools expect it: darker lines with bright dots on top. */
export function drawSkeleton(ctx: CanvasRenderingContext2D, { body, hands }: Skeleton, unit: number, only?: 'body', line = unit): void {
  // Fingers first, so the dots of the wrists stay whole and can be found again.
  if (!only) for (const points of [hands.left, hands.right]) if (points) drawHand(ctx, points, unit)
  const at = POINTS.map((n) => body[n])
  LINES.forEach(([a, b], k) => {
    const [p, q] = [at[a], at[b]]
    if (!p || !q) return
    const long = Math.hypot(q[0] - p[0], q[1] - p[1])
    ctx.fillStyle = rgb(COLORS[k]!, 0.6)
    ctx.beginPath()
    ctx.ellipse((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, long / 2, line, Math.atan2(q[1] - p[1], q[0] - p[0]), 0, Math.PI * 2)
    ctx.fill()
  })
  at.forEach((p, k) => { if (p) dot(ctx, p, unit, colorOf(k)) })
}
function dot(ctx: CanvasRenderingContext2D, p: readonly number[], r: number, color: string): void {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(p[0]!, p[1]!, r, 0, Math.PI * 2)
  ctx.fill()
}
function drawHand(ctx: CanvasRenderingContext2D, points: HandPoints, unit: number): void {
  ctx.lineWidth = Math.max(1, unit * 0.45)
  HAND_LINES.forEach(([a, b], k) => {
    const [p, q] = [points[a], points[b]]
    if (!p || !q) return
    ctx.strokeStyle = `hsl(${(k / HAND_LINES.length) * 360} 100% 50%)`
    ctx.beginPath()
    ctx.moveTo(p[0], p[1])
    ctx.lineTo(q[0], q[1])
    ctx.stroke()
  })
  for (const p of points) if (p) dot(ctx, p, Math.max(1, unit * 0.5), '#0000ff')
}
/** Size of the dots for a picture. */
export const dotSize = (s: Size): number => Math.max(3, Math.min(s.width, s.height) / 128)

export async function png(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))
  if (!blob) throw new Error('The picture could not be made.')
  return new Uint8Array(await blob.arrayBuffer())
}
export function newCanvas({ width, height }: Size, fill?: string): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  Object.assign(c, { width: Math.round(width), height: Math.round(height) })
  const ctx = c.getContext('2d')!
  if (fill) { ctx.fillStyle = fill; ctx.fillRect(0, 0, c.width, c.height) }
  return [c, ctx]
}
/** The skeleton on black, ready for an image tool. */
export async function skeletonPng(s: Skeleton, size: Size): Promise<Uint8Array> {
  const [c, ctx] = newCanvas(size, '#000')
  drawSkeleton(ctx, s, dotSize(size))
  return png(c)
}
/** Lines with their pixel numbers over a picture, so places in it can be read off. */
export function drawGrid(ctx: CanvasRenderingContext2D, size: Size): void {
  const step = [10, 20, 25, 50, 100, 200, 250, 500].find((s) => Math.max(size.width, size.height) / s <= 24) ?? 1000
  ctx.font = `600 ${Math.max(10, Math.round(step * 0.24))}px system-ui, sans-serif`
  ctx.textBaseline = 'top'
  const line = (x: number, y: number, x2: number, y2: number, strong: boolean): void => {
    for (const [w, c] of [[3, 'rgb(0 0 0 / 35%)'], [1, strong ? 'rgb(255 255 0 / 90%)' : 'rgb(255 255 255 / 60%)']] as const) {
      ctx.lineWidth = w
      ctx.strokeStyle = c
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x2, y2); ctx.stroke()
    }
  }
  const text = (t: string, x: number, y: number): void => {
    ctx.lineWidth = 3
    ctx.strokeStyle = '#000'
    ctx.strokeText(t, x, y)
    ctx.fillStyle = '#ff0'
    ctx.fillText(t, x, y)
  }
  for (let x = step; x < size.width; x += step) line(x, 0, x, size.height, x % (step * 5) === 0)
  for (let y = step; y < size.height; y += step) line(0, y, size.width, y, y % (step * 5) === 0)
  for (let x = step; x < size.width; x += step) text(String(x), x + 3, 3)
  for (let y = step; y < size.height; y += step) text(String(y), 3, y + 3)
}
