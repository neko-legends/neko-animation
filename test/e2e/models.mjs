// Tries real characters: node test/e2e/models.mjs <out folder> <model files...>
// Opens each, squats with pinned feet, exports, opens the export and measures foot sliding.
import path from 'node:path'
import fs from 'node:fs'
import { launch } from './browser.mjs'
const [out, ...files] = process.argv.slice(2)
const run = async (file, n) => {
  const { page, close, errors } = await launch()
  page.setDefaultTimeout(25000)
  const row = { file: path.basename(file) }
  try {
    await page.setInputFiles('#file', file)
    await page.waitForFunction((x) => window.nekoAnimation.ed.model.file.name === x || document.querySelector('#toast.show.bad'), row.file, { timeout: 40000 })
    Object.assign(row, await page.evaluate(() => {
      const { ed } = window.nekoAnimation
      if (ed.model.file.name === 'Mannequin') return { error: document.querySelector('#toast').textContent }
      ed.newClip(false)
      ed.setFrame(0)
      const feet = ed.limbs.filter((l) => l.kind === 'leg')
      const hands = ed.limbs.filter((l) => l.kind === 'arm')
      for (const l of feet) ed.togglePin(l)
      ed.setFrame(30)
      const hips = ed.rig.human.get('center:hips') ?? 0
      const o = ed.rig.nodes[hips].object
      const V = o.position.constructor
      const at = o.getWorldPosition(new V())
      at.y -= ed.rig.height * 0.1
      o.position.copy(o.parent.worldToLocal(at))
      ed.commitMove(hips)
      for (const l of hands) {
        const e = ed.rig.nodes[l.end].object
        const p = e.getWorldPosition(new V()).addScaledVector(ed.rig.forward, ed.rig.height * 0.16).addScaledVector(ed.rig.leftward, (l.side === 'left' ? -1 : 1) * ed.rig.height * 0.1)
        ed.moveTip(l, p, e.getWorldQuaternion(new o.quaternion.constructor()))
        ed.hand(l.side, { thumb: 0.8, index: 1, middle: 1, ring: 1, little: 1 })
      }
      ed.select(-1)
      return { bones: ed.rig.nodes.length, limbs: ed.limbs.map((l) => l.id).join(' '), forward: ed.rig.forward.toArray().map((x) => Math.round(x)).join(','), fingers: [...ed.rig.human.keys()].filter((k) => /[a-z]\d$/.test(k) && !k.startsWith('center')).length, face: ed.rig.morphs.length, lossless: !!ed.model.nodeOf }
    }))
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${out}/model-${n}.png` })
    if (!row.error) {
      const [d] = await Promise.all([page.waitForEvent('download'), page.click('#top button:text-is("This one only")')])
      const to = `${out}/export-${n}${path.extname(d.suggestedFilename())}`
      await d.saveAs(to)
      row.size = `${(fs.statSync(file).size / 1e6).toFixed(1)} -> ${(fs.statSync(to).size / 1e6).toFixed(1)} MB`
      page.once('dialog', (x) => x.accept())
      await page.setInputFiles('#file', to)
      await page.waitForFunction((x) => window.nekoAnimation.ed.model.file.name === x, path.basename(to), { timeout: 40000 })
      Object.assign(row, await page.evaluate(() => {
        const { ed } = window.nekoAnimation
        const V = ed.rig.root.position.constructor
        const spot = (l) => ed.rig.nodes[l.end].object.getWorldPosition(new V())
        const feet = ed.limbs.filter((l) => l.kind === 'leg')
        const first = feet.map(spot)
        let slide = 0
        const hips = ed.rig.nodes[ed.rig.human.get('center:hips') ?? 0].object
        const top = hips.getWorldPosition(new V()).y
        for (let f = 0; f <= 60; f++) { ed.setFrame(f); feet.forEach((l, i) => { slide = Math.max(slide, spot(l).distanceTo(first[i])) }) }
        ed.setFrame(30)
        return { reopenedDrop: `${((100 * (top - hips.getWorldPosition(new V()).y)) / ed.rig.height).toFixed(1)}%`, slide: `${((100 * slide) / ed.rig.height).toFixed(4)}% of height` }
      }))
      await page.screenshot({ path: `${out}/model-${n}-reopened.png` })
      fs.rmSync(to)
    }
  } catch (e) { row.error = String(e).slice(0, 300) }
  if (errors.length) row.errors = errors.slice(0, 3)
  await close()
  return row
}
for (const r of await Promise.all(files.map(run))) console.log(JSON.stringify(r))
