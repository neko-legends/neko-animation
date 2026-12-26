import type { Texture } from 'three'
import type { FbxImage } from '../core/fbx'

/** Draws a texture's picture and saves it as PNG, for pictures stored in a form FBX readers cannot open. */
export async function pictureOf(t: Texture): Promise<FbxImage | undefined> {
  const image = t.image as (CanvasImageSource & { width: number; height: number }) | undefined
  if (!image?.width || !image.height) return undefined
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  try {
    canvas.getContext('2d')!.drawImage(image, 0, 0)
  } catch {
    return undefined // pictures that only exist on the graphics card
  }
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))
  return blob ? { data: new Uint8Array(await blob.arrayBuffer()), ext: 'png' } : undefined
}
