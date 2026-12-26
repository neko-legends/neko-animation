// Quick screenshots while working: node test/e2e/look.mjs <out folder> [url]
import { launch } from './browser.mjs'
const { page, close, errors } = await launch({ url: process.argv[3] })
const out = process.argv[2]
await page.screenshot({ path: `${out}/a-start.png` })
await page.evaluate(() => window.nekoAnimation.ed.setFrame(28))
await page.waitForTimeout(150)
await page.screenshot({ path: `${out}/b-squat.png` })
await page.evaluate(() => { const { ed } = window.nekoAnimation; ed.setFrame(60); ed.select(ed.limbs[1].end); ed.setView({ ghosts: true, trail: true }) })
await page.waitForTimeout(150)
await page.screenshot({ path: `${out}/c-wave.png` })
console.log('errors:', errors)
await close()
