<div align="center">
  <img src="assets/icon.png" alt="Neko Animator icon" width="76" />
  <h1>Neko Animator</h1>
  <p><strong>Animate, skin, and rig any 3D character — by hand or with any AI.</strong><br/>
  Free, open source, local-only desktop &amp; web animator for GLB, VRM and FBX.</p>
  <p>
    <a href="https://github.com/neko-legends/neko-animator/releases/latest"><strong>Download</strong></a> ·
    <a href="#features">Features</a> ·
    <a href="#quick-start--any-ai">Any AI (MCP &amp; CLI)</a> ·
    <a href="#deep-dive">Docs &amp; Runtime Code</a> ·
    <a href="#license--credits">MIT License</a>
  </p>
</div>

![The free ninja in Neko Animator, both feet pinned in the middle of a sword slash](assets/screenshot.png)

---

## Features

### 1-Click Skin Weights & 14 Auto Helper Bones
Click the preview to [watch the launch video on X](https://x.com/softpoo/status/2139292477869928908) — fix collapsing hips, knees and candy-wrapper wrists in one click.

[![The free ninja's turning hand, elbow and knee: from the file, and with helper bones](assets/helper-bones.jpg)](https://x.com/softpoo/status/2139292477869928908)

| Button | What it does | Free ninja vs. real human body |
| --- | --- | --- |
| **Fix weights** | Fits Meta's measured human body (MHR) inside your rig and transfers clean skin weights. Zero bone changes. | `11.0 mm → 8.2 mm` average error |
| **Add helper bones** | Adds up to **14 automatic twist & bend bones** (wrists, elbows, shoulders, hips, knees) + matching weights. Zero keyframing. | `11.0 mm → 6.2 mm` overall · `29 mm → 8 mm` on twisted forearms |

### Springs & Natural Joints
For humans or AI agents — click either thumbnail to watch on X.

| [![A jack-o'-lantern on a spring](assets/video-springs.jpg)](https://x.com/softpoo/status/2138838229520372035) | [![A knee that stops where a knee stops](assets/video-joints.jpg)](https://x.com/softpoo/status/2138838229520372035) |
| --- | --- |
| **[Baked & Live Springs](https://x.com/softpoo/status/2138838229520372035)**<br/>Add secondary swing to antennas, tails, hair, turrets & props. Bakes into GLB, VRM & FBX — or exports live metadata. | **[Natural Joint Constraints](https://x.com/softpoo/status/2138838229520372035)**<br/>Anatomical limits on by default, 1-click **Check** & **Fix joints** for imported motion, plus hinge/ball/slider stops for machines. |

### Made with Neko Animator
The included MIT ninja in our own Three.js scenes — click any thumbnail to watch on X.

| [![Ninja on Roof](assets/video-roof.jpg)](https://x.com/softpoo/status/2136732801563009281) | [![Animation, timing and polish lessons](assets/video-dojo.jpg)](https://x.com/softpoo/status/2137116433578656116) | [![Ninja parkour](assets/video-parkour.jpg)](https://x.com/softpoo/status/2137716445484326929) |
| --- | --- | --- |
| **[Ninja on Roof](https://x.com/softpoo/status/2136732801563009281)**<br/>Showcase + step-by-step build | **[Dojo Fight Timing](https://x.com/softpoo/status/2137116433578656116)**<br/>Fight choreography cut to music | **[Ninja Parkour](https://x.com/softpoo/status/2137716445484326929)**<br/>12 moves in one flow ([Stride](https://patch.gg/jakey/stride)) |

<sub>Scenes, long hair, and fight/parkour clips above are not part of this repo. The ninja, sword, 7 animations, walker and pumpkin are included under MIT.</sub>

---

## Quick Start & Any AI

Everything runs locally on your machine — no files are uploaded.

- **Linux desktop (Omarchy & others):** install via [Neko Legends Control Center](https://github.com/neko-legends/neko-legends-control-center), or grab the latest AppImage from [Releases](https://github.com/neko-legends/neko-animator/releases/latest).
- **Web (any OS / browser):** `npm install && npm run build` produces a static site in `dist/`.

### Connect Any AI Assistant (`--mcp` or `--call`)
Model-agnostic by design: works with **Codex, Gemini, Cursor, Windsurf, Claude, VS Code, local LLMs, or any shell script**. If Neko Animator is open, the AI works live in your window (every change is one Undo); if closed, it runs headlessly.

```json
// Standard MCP config (any MCP client — AppImage or bin/neko-animation.mjs from a clone)
{
  "mcpServers": {
    "neko-animation": {
      "command": "/path/to/Neko-Animation.AppImage",
      "args": ["--mcp"]
    }
  }
}
```

```sh
# Or call any tool directly from any LLM, script, or terminal (no MCP required)
bin/neko-animation.mjs --call status
bin/neko-animation.mjs --call helper_bones '{"action": "add"}'
bin/neko-animation.mjs --call turn '{"frame": 10, "bones": {"head": {"yaw": 30}}}'
```

<sub>Just tell your AI what looks wrong — e.g. <em>“Open my character. Her hips cave in during a squat and her wrists pinch when hands turn. Fix it and show me before and after.”</em></sub>

---

## Deep Dive

<details>
<summary><strong>Skin Weights &amp; Helper Bones — how it works + Three.js runtime snippet</strong></summary>

- **Fix weights:** fits a measured human body inside your character and transfers clean skin weights from real human bends. Knee guards, soles and buckles stay rigid; skirts, hair, fingers and existing animations stay untouched. Use **Check** (15 reference poses in mm), **Test moves**, **Show the old ones**, and **Show as colours** to compare live. One Undo restores original weights.
- **Add helper bones:** adds up to 14 small twist/bend bones (wrists, elbows, shoulders, hips, knees) that follow their parent automatically in every animation — nothing to key, shown as pink diamonds, removable with **Take them off** or Undo. Existing twist bones are preserved.
- **Live game runtime (`helper-step.ts`):** animations exported from Neko Animator already bake helper bones in. For procedural/external motion or ragdolls in a game, copy [`src/core/helper-step.ts`](src/core/helper-step.ts) (zero imports):

```js
// Once, when the GLB/VRM loads at rest:
const helpers = []
model.traverse((bone) => {
  const h = bone.userData
  if (!h.follows) return
  const lead = bone.parent.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(h.follows))
  helpers.push({ h, bone, lead, start: h.from ?? lead.quaternion.toArray(), rest: h.from ?? bone.quaternion.toArray() })
})
// Each frame, after posing the character:
for (const { h, bone, lead, start, rest } of helpers) {
  bone.quaternion.fromArray(helperTurn(lead.quaternion.toArray(), start, rest, h))
}
```

</details>

<details>
<summary><strong>Baked &amp; Live Springs + Joint Constraints — controls + Three.js runtime snippet</strong></summary>

- **Springs:** select any bone or part (antenna, tail, hair lock, turret, prop) and press **Add spring**. Tune **Speed**, **Bounce**, and **Amount** live while animations play; pinned feet stay planted while bodies bounce, and springs respect joint stops. Exports baked into GLB/VRM/FBX, **Bake to keys** for manual editing, or **GLB, live springs** for interactive gameplay.
- **Natural joint constraints:** knees/elbows never hyperextend and necks/wrists stay anatomical; arcs/cones visualize range and turn red at stops. **Check** pinpoints broken frames in imported motion and **Fix joints** repairs them as one Undo. On machines, pick **hinge, ball, slider, fixed, or free**.
- **Live game runtime (`spring-step.ts`):** copy [`src/core/spring-step.ts`](src/core/spring-step.ts) (zero imports):

```js
// Each frame, after posing the part (`spring` is an entry of part.userData.nekoSprings):
part.updateWorldMatrix(true, false)
const q = part.getWorldQuaternion(new Quaternion())
const p = part.getWorldPosition(new Vector3())
const arm = part.localToWorld(new Vector3(...spring.middle)).sub(p)
state = stepSpring(state, { q: q.toArray(), p: p.toArray(), arm: arm.toArray(), spread: spring.spread }, spring, dt)
// state.x is the world-space swing (axis*radians for "turn", metres for "move"). Multiply by spring.amount.
```

Start with `state = CALM`. For a `chain`, step each child with its own `q`, the first piece's `p` and `arm`, and `speed * 0.94` per link. Animations that animate the part themselves list it in `nekoSpringsOff`.

</details>

<details>
<summary><strong>Pose from Reference Pictures &amp; Grid Comparison</strong></summary>

![The drawing, her crouch before and her crouch now, under the same blue grid](assets/pose-grid.jpg)

Drop a reference image onto any frame, place colored landmark dots (or let a vision-capable AI run `reference` + `pose_from` + `compare`), and inspect side-by-side under a pixel grid. Put a before picture on frame 0 and an after picture on the last frame and the app interpolates the motion between them. Also supports **OpenPose** 18/25-point + hand skeleton import/export (PNG & JSON).

</details>

<details>
<summary><strong>Full Editor Features (IK, Pins, Timeline, Hands, Action Tools, Retargeting, Export)</strong></summary>

- **Formats:** opens GLB, single-file GLTF, VRM, and FBX (plus machines made of separate parts without bones). Saves single-file `.nekoanim` projects and remembers your last session.
- **Auto-rigging & IK:** detects arms and legs across Mixamo, Rigify/Blender, Unreal, VRoid, 3ds Max Biped, and VRM. Toggle IK per limb, drag elbows/knees as poles, or turn any bone chain (tails, wings, animal legs) into IK.
- **Pins:** pin hands or feet across timeline ranges (with optional angle lock & ease in/out) so feet never slide.
- **Timeline & Posing:** keyframe drag/box-select/copy/paste, 6 easing curves, **Tween** overshoot/breakdown slider, auto-key, pose mirror/flip, face shapes, ghosts, motion trail, and visual **Hands** panel with per-finger drag & presets.
- **Retargeting & Motion Cleanup:** drag-and-drop FBX/GLB/VRM animations from different skeletons (different names, proportions, T-pose or A-pose) while keeping standing feet planted and two-handed grips together. Edit dense mocap with *This frame / Around / Range* additive or override layers.
- **Action Tools (Shift+drag ruler):** **Spin or flip**, **Speed** & **Pause on hit**, **Cut out**, **Travel**, **Face another way**, **Borrow** limb motion, **Join** clips, **Hold still**, and **Find fastest moment**.
- **Props:** attach the built-in sword or any GLB/FBX prop to any bone, switch hands, **Leave here**, or **Hide** mid-clip.
- **Exports:**
  - **GLB / VRM** (preserves original materials, textures, and VRM metadata) & **GLB, live springs**
  - **FBX** (full model, skin weights, face shapes, textures & takes) & **FBX, animation only**

</details>

<details>
<summary><strong>AI Tools Reference (every command available over MCP &amp; CLI)</strong></summary>

An AI can drive the entire app — open/export files, pose, IK, pins, hands, faces, keys, easing, clips, and undo — plus **see** (`picture`) and **measure** (`check`) its own work:

- **Skinning & Rigs:** `weights` (`check`, `fix`, `test`), `helper_bones` (`add`, `list`, `remove`), `picture` (`weights_of`, `frames`, `from`, `close`)
- **Physics & Constraints:** `spring` (`add`, `change`, `list`, `remove`, `bake`), `joint` (`turn`, `fix`, `natural`, machine joint types)
- **Action & Motion Editing:** `import`, `prop`, `spin`, `speed`, `cut`, `travel`, `face_way`, `borrow`, `join`, `keep_still`, `measure`; `turn`, `reach`, `move`, `hand` support `over`, `fade`, and `hold`
- **Reference Posing:** `reference`, `pose_from`, `compare`, `skeleton`
- **Safety & Headless:** only local processes running as your user can connect. Files are never overwritten without `overwrite: true` and unsaved edits require `discard: true`. Over SSH, `bin/neko-animation.mjs` auto-detects headless mode; with the AppImage, pass `--ozone-platform=headless`. A single `--call` needs an open window (or use `--mcp` for a persistent headless session).

</details>

<details>
<summary><strong>Free MIT Assets Included (Ninja, Sword, Pumpkin &amp; Walker)</strong></summary>

All built-in examples (**Examples** menu) are **MIT licensed** — free for personal and commercial games (keep [LICENSE](LICENSE) with your copy).

#### Ninja & Sword
| File | Details |
| --- | --- |
| [`public/characters/ninja.glb`](public/characters/ninja.glb) | T-pose, 46,278 tris, 77 Mixamo-style bones, fingers, 11 face shapes, 2K texture |
| [`public/characters/sword.glb`](public/characters/sword.glb) | Katana in metres, origin at hilt, blade up |
| [`public/characters/ninja.json`](public/characters/ninja.json) | 7 animations (Idle, Walk, Run, Slash, Backflip, Count to five, Greeting), built via [`scripts/ninja-moves.mjs`](scripts/ninja-moves.mjs) |

#### Springy Pumpkin (Game Item)
![The jack-o'-lantern out of its box, in a field at dusk](assets/pumpkin.jpg)

| File | Details |
| --- | --- |
| [`public/characters/pumpkin.glb`](public/characters/pumpkin.glb) | 8,622 tris, 9 bones, 1 mesh/material, 2K PBR maps (albedo, emissive, normal, roughness, metal) |
| [`public/characters/pumpkin.json`](public/characters/pumpkin.json) | 4 seamless clips (`Shake` → `Pop` → `Bounce` → `Hide`) with 7 springs & lid hinge, built via [`scripts/pumpkin`](scripts/pumpkin) & [`scripts/pumpkin-moves.mjs`](scripts/pumpkin-moves.mjs) |

Also includes the procedural **Machine** walker (`open {"character": "machine"}`) with turret springs and 2 clips.

</details>

<details>
<summary><strong>Shortcuts, Known Limits &amp; Development</strong></summary>

#### Shortcuts *(press **Help** in-app for the full list)*
| Key | Action |
| --- | --- |
| `Space` · `← →` · `, .` | Play/pause · Step 1 frame (`Shift`: 10) · Prev/next key |
| `K` · `W E` · `I P` | Save pose (`Shift+K`: selected bone) · Move/rotate · IK / Pin |
| `Ctrl+C / V / Z / I` | Copy/paste keys or pose · Undo (`Shift`: redo) · Import |
| `B G T H O R` | Bones · Ghosts · Trail · Hands · OpenPose skeleton · Reference |
| `Shift+drag` on ruler | Select frame range for Action tools (`Esc` clears) |

#### Known Limits
- **FBX materials:** stores albedo, color map, and normal map; re-hook toon/glow/transparency in your target engine. In Unity, use *Extract Textures* and set *Anim. Compression → Off* for locked feet.
- **GLTF:** pack separate `.gltf` + `.bin` assets into `.glb` first.
- **Reference posing:** 2D images have no depth — check side views and scroll landmarks in depth.
- **Retargeting:** animation-only files without a rest pose can be imported alongside a T-pose file from the same pack; imported animations keep their original license.
- **Springs & Constraints:** springs do not collide and are not cloth sims; machine parts rotate around their own origins; springs were tested in Three.js & Blender (not yet Unity). Joint limits apply to edits and springs (not pre-existing raw keys).
- **Skin weights & Helper bones:** designed for humanoids (`~2–12 mm` typical 4-bone skin error; chibi proportions may work best with **Legs** only). Helper bones are baked on export; external animations need one pass through the app or `helper-step.ts`. Minimal effect on arms straight overhead or fingers.
- **Action tools:** use 60 FPS before fast spins/flips; *FBX, animation only* omits prop hand-switches (use GLB or full FBX).

#### Development
```sh
npm install
npm run dev       # http://127.0.0.1:5188
npm test          # unit tests (curves, IK, pins, weights, helper bones, springs, limits, export)
npm run build     # typecheck + static web build (dist/)
npm run e2e       # Playwright browser checks + desktop MCP agent checks (requires build)
npm run desktop   # launch Electron window
npm run dist      # build release/Neko-Animation_<version>_amd64.AppImage
```

`src/core` (pure animation engine, zero DOM) · `src/app` (editor UI) · `src/agent` (MCP/CLI tools) · `electron` (desktop shell).
Test custom models with `node test/e2e/models.mjs [--fbx] <out> <models…>`.

</details>

---

## License & Credits

**MIT** for the entire repository (app, mannequin, ninja, sword, animations, walker, and pumpkin) — see [LICENSE](LICENSE).

- **Measured human body (`public/body/person.bin`):** derived from Meta's [Momentum Human Rig (MHR)](https://github.com/facebookresearch/MHR) under the **Apache License 2.0** (keep [`LICENSE-MHR.txt`](public/body/LICENSE-MHR.txt) and [`NOTICE.txt`](public/body/NOTICE.txt) when redistributing; generation scripts in [`scripts/body`](scripts/body)).
- **Twin helper-bone concept:** inspired by [KASGAMESTUDIO](https://x.com/KASGAMESTUDIO/status/2138607853392773198).
