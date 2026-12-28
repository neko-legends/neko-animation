// Writes the built-in sword as a file of its own, public/characters/sword.glb, for use outside the app.
//   node scripts/sword.mjs
import fs from 'node:fs'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { createServer } from 'vite'

globalThis.FileReader ??= class { readAsArrayBuffer(b) { b.arrayBuffer().then((r) => { this.result = r; this.onloadend() }) } } // Node has none
const vite = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: 'custom', logLevel: 'error' })
const { makeSword } = await vite.ssrLoadModule('/src/core/props.ts')
const sword = makeSword()
sword.userData.copyright = 'Copyright (c) 2026 Neko Legends. MIT License.'
const data = await new GLTFExporter().parseAsync(sword, { binary: true })
fs.writeFileSync('public/characters/sword.glb', Buffer.from(data))
console.log('saved', data.byteLength, 'bytes')
await vite.close()
