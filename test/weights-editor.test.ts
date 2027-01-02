// What becomes of new skin weights in the editor, in projects and in files.
import { beforeAll, describe, expect, it } from 'vitest'
import { Editor } from '../src/app/editor'
import { injectWeights, readGlb, writeGlb, type GltfJson } from '../src/core/glb'
import { isDoll } from '../src/core/reference'
import type { SkinWeights } from '../src/core/skin'
import { NINJA, open, PERSON, same, shown } from './person'
import { noGraphics, withoutPictures } from './pumpkin'

beforeAll(() => {
  // The exporter of three.js reads its own Blob with this, and Node has none.
  class Reader {
    result: ArrayBuffer | undefined
    onloadend: (() => void) | undefined
    readAsArrayBuffer(b: Blob): void { void b.arrayBuffer().then((r) => { this.result = r; this.onloadend?.() }) }
  }
  Object.assign(globalThis, { FileReader: (globalThis as { FileReader?: unknown }).FileReader ?? Reader })
})

describe('new weights in the editor', () => {
  it('a doll is told from a person by its legs', async () => {
    const ed = await open()
    expect(ed.doll).toBe(false)
    expect(isDoll({ ...ed.rig, height: 1.5 * ed.rig.height })).toBe(true)
    ed.useMachine()
    expect(ed.doll).toBe(false)
  })
  it('are one step of Undo, can be compared, and go back to exactly what the file says', async () => {
    const ed = await open()
    const k = ed.rig.meshes.findIndex((m) => m.name === 'Body')
    const mesh = ed.rig.meshes[k]!
    const was = shown(mesh)
    const attribute = mesh.geometry.getAttribute('skinWeight')
    await ed.fixWeights()
    const made = shown(mesh)
    expect(ed.canUndo).toBe('Fix weights')
    expect(same(made.amounts, was.amounts)).toBe(false)
    expect(ed.weightReport!.now).not.toBe(ed.weightReport!.file)
    ed.setView({ oldWeights: true })
    expect(same(shown(mesh).amounts, was.amounts)).toBe(true)
    // A file always gets the real ones, whatever is being compared.
    const out = await ed.exportModel(true)
    expect(same(shown(mesh).amounts, was.amounts)).toBe(true)
    ed.setView({ oldWeights: false })
    expect(same(shown(mesh).amounts, made.amounts)).toBe(true)
    const again = await open(withoutPictures(new Uint8Array(out.data)))
    const back = shown(again.rig.meshes[k]!)
    expect(same(back.joints, made.joints)).toBe(true)
    // The loader makes them add up to one once more, so the last digit may differ.
    expect(back.amounts.every((x, i) => Math.abs(x - made.amounts[i]!) < 1e-6)).toBe(true)
    ed.undo()
    expect(mesh.geometry.getAttribute('skinWeight')).toBe(attribute)
    expect(ed.weightReport!.now).toBe(ed.weightReport!.file)
    ed.redo()
    expect(same(shown(mesh).amounts, made.amounts)).toBe(true)
    ed.resetWeights()
    expect(mesh.geometry.getAttribute('skinWeight')).toBe(attribute)
    expect(ed.canUndo).toBe('Weights of the file')
  })
  it('are saved with the project, and only go on a model they fit', async () => {
    const ed = await open()
    await ed.fixWeights({ part: 'legs' })
    const file = ed.saveProject()
    const again = await open()
    await again.openProject(file, noGraphics)
    expect([...again.skin.keys()]).toEqual([...ed.skin.keys()])
    for (const [k, w] of ed.skin) { expect(same(again.skin.get(k)!.joints, w.joints) && same(again.skin.get(k)!.amounts, w.amounts)).toBe(true); expect(same(shown(again.rig.meshes[k]!).amounts, shown(ed.rig.meshes[k]!).amounts)).toBe(true) }
    const wrong: SkinWeights = new Map([[0, { joints: new Uint16Array(8), amounts: new Float32Array(8) }], [99, { joints: new Uint16Array(4), amounts: new Float32Array(4) }]])
    expect((await open(NINJA, { skin: wrong })).skin.size).toBe(0)
  })
  it('are in the FBX too', async () => {
    const ed = await open()
    await ed.fixWeights()
    const { data } = await ed.exportModel(true, 'fbx')
    const back = new Editor()
    back.bodyFile = async () => PERSON
    await back.openModel('ninja.fbx', data, noGraphics)
    const [r, mine] = [await back.checkWeights(), ed.weightReport!.now]
    r.file.forEach((x, k) => expect(Math.abs(x.mean - mine[k]!.mean), x.pose).toBeLessThan(0.3))
  })
})

describe('weights in a GLB', () => {
  type Mesh = { primitives: { attributes: Record<string, number>; extensions?: Record<string, { attributes: Record<string, number> }> }[] }
  const views = (json: GltfJson) => json.bufferViews as { byteOffset?: number; byteLength: number }[]
  const numbers = (file: ArrayBuffer, accessor: number): number[] => {
    const { json, bin } = readGlb(file)
    const a = json.accessors![accessor] as { bufferView: number; byteOffset?: number; componentType: number; count: number }
    const from = bin.byteOffset + (views(json)[a.bufferView]!.byteOffset ?? 0) + (a.byteOffset ?? 0)
    const Kind = a.componentType === 5126 ? Float32Array : a.componentType === 5123 ? Uint16Array : Uint8Array
    return Array.from(new Kind(bin.slice().buffer, from - bin.byteOffset, a.count * 4))
  }
  it('are written over the old ones where those fit, and nothing else changes', async () => {
    const ed = await open()
    await ed.fixWeights()
    const list = [...ed.skin].map(([k, w]) => ({ ...ed.model.partOf!(ed.rig.meshes[k]!)!, ...w }))
    const out = injectWeights(NINJA, list)
    expect(out.byteLength).toBe(NINJA.byteLength)
    const [a, b] = [readGlb(NINJA), readGlb(out)]
    expect(b.json).toEqual(a.json)
    const mine = new Set((a.json as unknown as { meshes: Mesh[] }).meshes.flatMap((m, k) => m.primitives.flatMap((p, q) => (list.some((x) => x.mesh === k && x.primitive === q) ? [p.attributes.JOINTS_0!, p.attributes.WEIGHTS_0!] : []))).map((k) => (a.json.accessors![k] as { bufferView: number }).bufferView))
    views(a.json).forEach((v, k) => { if (!mine.has(k)) expect(Buffer.compare(a.bin.slice(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength), b.bin.slice(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength)), `view ${k}`).toBe(0) })
  })
  it('go behind everything else where the old ones are coarse, shared or squeezed', () => {
    // Two parts of a mesh that share rough weights, more than four joints for each corner, and a squeezed copy.
    const bin = new Uint8Array(4 * 4 * 3 + 12)
    bin.set([1, 2, 3, 4], 48)
    const part = (k: number) => ({ attributes: { POSITION: 3, JOINTS_0: 0, WEIGHTS_0: 1, JOINTS_1: 0, WEIGHTS_1: 1 }, material: k, ...(k ? { extensions: { KHR_draco_mesh_compression: { bufferView: 1, attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } } } } : {}) })
    const json = { asset: { version: '2.0' }, buffers: [{ byteLength: bin.length }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 48 }, { buffer: 0, byteOffset: 48, byteLength: 12 }], accessors: [
      { bufferView: 0, componentType: 5121, count: 2, type: 'VEC4' }, { bufferView: 0, byteOffset: 8, componentType: 5121, normalized: true, count: 2, type: 'VEC4' }, { bufferView: 1, componentType: 5121, count: 3, type: 'SCALAR' }, { bufferView: 1, componentType: 5126, count: 2, type: 'VEC3' },
    ], meshes: [{ primitives: [part(0), part(1)] }] } as unknown as GltfJson
    const file = writeGlb(json, bin)
    const w = { joints: Uint16Array.from([0, 300, 0, 0, 5, 0, 0, 0]), amounts: Float32Array.from([0.25, 0.75, 0, 0, 1, 0, 0, 0]) }
    const out = injectWeights(file, [{ mesh: 0, primitive: 0, ...w }, { mesh: 0, primitive: 1, ...w }])
    const made = readGlb(out)
    const [p, q] = (made.json as unknown as { meshes: Mesh[] }).meshes[0]!.primitives
    expect(Object.keys(p!.attributes)).toEqual(['POSITION', 'JOINTS_0', 'WEIGHTS_0'])
    expect(q!.attributes).toEqual(p!.attributes)
    expect(q!.extensions!.KHR_draco_mesh_compression!.attributes).toEqual({ POSITION: 0 })
    expect(numbers(out, p!.attributes.JOINTS_0!)).toEqual([...w.joints])
    expect(numbers(out, p!.attributes.WEIGHTS_0!)).toEqual([...w.amounts])
    expect(made.json.accessors!.slice(0, 4)).toEqual(json.accessors)
    expect([...made.bin.slice(0, bin.length)]).toEqual([...bin])
    expect(made.json.buffers![0]!.byteLength).toBe(made.bin.length)
    expect(() => injectWeights(file, [{ mesh: 0, primitive: 0, joints: new Uint16Array(4), amounts: new Float32Array(4) }])).toThrow(/do not fit/)
  })
})
