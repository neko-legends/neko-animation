# Neko Animator

Animate any rigged 3D model in your browser or as a desktop app: a timeline, IK for hands and feet, and pins that hold a hand or foot exactly where you put it.

![The free ninja in Neko Animator, both feet pinned in the middle of a sword slash](assets/screenshot.png)

## New: bodies that bend right

Click the picture to [watch the video on X](https://x.com/softpoo/status/2139292477869928908).

[![The free ninja's turning hand, elbow and knee: from the file, and with helper bones](assets/helper-bones.jpg)](https://x.com/softpoo/status/2139292477869928908)

Squat in a game and the hips cave in. Turn a hand and the forearm gets thin, like a wrung towel. One click puts that right, and there are two buttons to choose from:

| **Fix weights** | **Add helper bones** |
| --- | --- |
| Works out anew which bones move each bit of skin, from how a real body bends | Adds small bones beside the joints that turn only a part of the way, and works out the weights as well |
| Your bones stay as they are | Up to 14 more bones, and every export has them |
| Hips, legs and back bend better | Wrists and forearms keep their thickness too |
| The free ninja was 11.0 mm off a real body, and is 8.2 mm off now | She is 6.2 mm off now, and her forearms, with the hands turned over, went from 29 mm to 8 mm |

You need only one of them.

- **In the app:** open your character and press the button. A few seconds later it is done. Your animations stay as they are.
- **With an AI:** [connect it](#ai-assistants) and say what looks wrong: “Open my character. Her hips look wrong in a squat and her forearms get thin when the hands turn. Can you fix that?”

## Springs and natural joints

For you, or for your AI agent. Click a picture to watch both videos on X.

| [![A jack-o'-lantern on a spring](assets/video-springs.jpg)](https://x.com/softpoo/status/2138838229520372035) | [![A knee that stops where a knee stops](assets/video-joints.jpg)](https://x.com/softpoo/status/2138838229520372035) |
| --- | --- |
| **[Baked springs](https://x.com/softpoo/status/2138838229520372035)** | **[Humanoid constraints](https://x.com/softpoo/status/2138838229520372035)** |
| Add a spring to any part: antennas, tails, turrets, lids, whole bodies | On automatically: knees and elbows don't fold backwards |
| Adjust speed, bounce and amount, and see it right away | Necks and wrists don't twist all the way around |
| Your keyframes stay as they are, the spring moves on top | **Check** finds broken joints in imported animations, **Fix joints** repairs them |
| Bakes into GLB, VRM and FBX, so your game needs no physics for it | For machines, pick hinge, ball, slider or fixed |

Springs stop where the joint stops. The pumpkin is free too, see [Free pumpkin](#free-pumpkin-a-springy-game-item). More under [What it does](#what-it-does).

## See her in action

The same ninja in our own Three.js scenes. Click a picture to watch on X.

| [![Ninja on Roof](assets/video-roof.jpg)](https://x.com/softpoo/status/2136732801563009281) | [![Animation, timing and polish lessons](assets/video-dojo.jpg)](https://x.com/softpoo/status/2137116433578656116) | [![Ninja parkour](assets/video-parkour.jpg)](https://x.com/softpoo/status/2137716445484326929) |
| --- | --- | --- |
| **[Ninja on Roof](https://x.com/softpoo/status/2136732801563009281)**: the showcase, then how it was made step by step | **[Animation, timing and polish lessons](https://x.com/softpoo/status/2137116433578656116)**: a fight cut to music | **[Ninja parkour](https://x.com/softpoo/status/2137716445484326929)**: twelve moves in one flow |

In the parkour video her running is [Stride by jakey](https://patch.gg/jakey/stride) (MIT), an open source Three.js character controller that can also vault and climb.

Her long hair, the scenes, and the fight and parkour moves in these videos are not part of this repository. The ninja, her sword and seven animations are, see [Free ninja and sword](#free-ninja-and-sword).

### Fixing a pose with a grid

![The drawing, her crouch before and her crouch now, under the same blue grid](assets/pose-grid.jpg)

The drawing, before, and now. Under the same grid you can see that her bent thigh was only about half as deep as in the drawing. Her bones and skin weights were fine: a cloth correction in our scene, which is not part of this app, shrank the trousers when the knee bent. With that fixed and the knee moved, the thigh fills the same squares as the drawing.

If a bent arm or leg looks wrong on your character, compare it with a picture this way before you change the rig.

## What it does

- **Opens your character:** GLB, GLTF (single file), VRM and FBX. Drop the file on the window. There is also a plain mannequin to start with.
- **Comes with a free ninja.** Press **Examples**, then **Ninja**, and you have a finished character with fingers, a face, a sword and seven animations to play, change or learn from: Idle, Walk, Run, Slash, Backflip, Count to five and Greeting. She is yours to use too, see [Free ninja and sword](#free-ninja-and-sword).
- **Finds the arms and legs by itself** from the bone names used by Mixamo, Blender/Rigify, Unreal, VRoid, 3ds Max Biped and VRM.
- **IK you can switch on or off for each hand and foot.** Drag the hand and the arm follows. Drag the knee or elbow to swing it. Any other bone can become an IK limb too, for tails, wings and animal legs.
- **Joints that bend the right way.** Pull a hand or foot anywhere: knees and elbows never fold backwards, and necks and wrists do not twist round. Select a joint and an arc or cone in the view shows how far it goes; it turns red at the stop. Type 200 for a knee and it stops at 160, and the panel says so. A hand that cannot get somewhere stops as near as a real arm would. Want the impossible? Switch off **Keep joints natural**.
  - **Check** finds broken joints in imported or generated motion, with the frames (“Left knee bends backwards 23°, frames 30 to 34”), and **Fix joints** repairs them on the frames you choose, as one Undo.
  - **On machines and everything else you choose the joint:** hinge, ball, slider, fixed or free. Type how far it goes, or take both ends from the pose on screen.
- **A pin for each hand and foot.** Pin a foot on one frame, move the body, and the foot does not slide. Pins are bars on the timeline: drag the ends to change when they hold. They can hold the angle too, and ease in or out.
- **Key pose to key pose.** You make the poses that matter and the app fills in the frames between. Each stretch shows its easing on the timeline: start slow and end fast for a strike, start fast and end slow for a landing. The **Tween** slider adds a pose between two others, or winds up and overshoots past them.
- **Timeline:** drag, box-select, copy, paste and delete keys; six kinds of easing; loop; several animations per model; frame rate and length.
- **Posing tools:** auto-key, copy and paste pose, flip left and right, hand shapes, face shapes, ghosts of the previous and next key, and a motion trail.
- **Hands:** a panel with both hands drawn on it. Pull a fingertip down to close that finger, sideways to spread it, or use a dot to bend one joint. There are ready-made shapes, sliders for all fingers, and a button to copy one hand to the other.
- **Poses from pictures.** Put a picture on a frame and lay the coloured dots over the body in it: the character takes the pose. A before picture on the first frame and an after picture on the last give you the whole move, because the app fills in the frames between.
- **The coloured OpenPose skeleton.** Show it on the character and drag its dots to pose. Save it as PNG or JSON for image tools that use it (ControlNet and others), or open one, with 18 or 25 body points and with hands, to take its pose.
- **Imports animations from other files onto your character.** Press Import or drop FBX, GLB or VRM files on the window, many at once if you like. They can be made for a different skeleton: other bone names (Mixamo, 3ds Max Biped, Unreal, Rigify and more), other proportions, arms out or down when built. Standing feet stay standing, and hands that hold one handle stay together. Then edit them like your own.
- **Props:** put the built-in sword, or your own GLB or FBX model, in a hand or on any bone, and close the fingers around it. It is exported with the character.
- **Springs.** Select a turret, an antenna, a tail or a body and press **Add spring**: it swings after every move and comes to rest, in every animation, and your keys stay as they are. **Speed** is how many swings it makes each second, **Bounce** how long it swings on, **Amount** how far. A pinned foot holds still while the body above it bounces, and a springy knee, lid or barrel stops where its joint stops. The swing is part of every export, or **Bake to keys** turns it into keys you can edit.
- **Skin weights from a real body.** Hips that fold, a knee that goes thin, a seat that caves in: often that is not the pose, it is the weights, which say how much each bone moves each bit of skin. **Fix weights** works them out anew from how people really bend. It fits a human body inside your character and gives skin and clothes what lies under them there. Knee guards, soles and buckles stay hard and hold the cloth below them, skirts and long coats hang as before, and fingers, hair and your animations stay as they are.
  - **Check** says how good the weights are: it puts them on a body whose real shape is known in 15 poses, and measures how many millimetres the skin is off there.
  - **Test moves** adds an animation that bends every big joint. Switch **Show the old ones** on and off while it plays, or see in colours which bone moves what.
  - One Undo brings the old weights back. Projects, GLB, VRM and FBX keep the new ones.
- **Helper bones, so that joints stay thick.** With one bone above a knee and one below, the skin between them cuts the corner. **Add helper bones** gives knees, hips, shoulders, elbows and wrists up to fourteen small bones that turn only a half, a third or two thirds of the way, and works out the weights anew so that they share the skin. What each one does was measured on a real body, not guessed.
  - They move by themselves, in every animation you have or will make. There is nothing to key, and they show as pink diamonds.
  - Exports have them with their motion, so they work in any engine. A GLB or VRM also says how each one moves, for a game that turns them live: see [Helper bones in a game](#helper-bones-in-a-game).
  - **Take them off**, or Undo, and the file is as it was. A character that came with twist bones keeps those.
- **Machines without bones.** A GLB or FBX made of separate parts opens as a machine: click any part to turn it, move it, key it or give it a spring, and export into the same file. Press **Examples**, then **Machine**, for a little walker with a turret, its springs and two animations. It is made in code and free to use (MIT).
- **Things, not only bodies.** A chest, a trap or a toy with a few bones: move, turn and **size** any part of it, and key it. Press **Examples**, then **Pumpkin**, for a jack-o'-lantern that pops out of its box on a brass coil: a finished game item made with a few keys and seven springs. See [Free pumpkin](#free-pumpkin-a-springy-game-item).
- **Action tools for fights and stunts.** Hold Shift and drag along the ruler to choose frames, then use the Action panel:
  - **Spin or flip:** the whole body goes round or over, also on a tilted circle, while arms and legs keep doing what they do.
  - **Speed**, and **Pause on a hit**, so a hit has weight.
  - **Cut out**, **Travel** (cover more or less ground) and **Face another way**.
  - **Borrow from another:** one arm, the legs or the upper body from another animation, blended in.
  - **Join another:** one move after the other, from the place where the first one ends.
  - **Hold still:** the arms keep the blade out while the body turns, then catch up.
  - **Find the fastest moment** of a hand or a blade, where a hit or a throw belongs.
- **Corrects recorded motion.** Imported animation has a key on every frame. Beside Key pose, choose whether a change counts for this frame, for the frames around it, or for all the chosen frames, added on top or held exactly.
- **Props change hands.** A sword stays on the hips until it is drawn, a thrown knife is gone: choose the frames, then Leave here or Hide. The exported file does the same.
- **Exports GLB, VRM and FBX**, for Unity, Unreal, Godot, Blender, Maya or the web. Pins and IK are baked into normal bone keys, so the motion plays the same everywhere. Springs are too.
  - **GLB / VRM:** the animation is written into your original file, so materials, textures and VRM data stay exactly as they were.
  - **GLB, live springs:** the same file with the swing left out and the settings of each spring in the `extras` of its part, for a game that swings them by itself. See [Springs in a game](#springs-in-a-game).
  - **FBX:** the model with its skeleton, skin weights, face shapes and textures inside, and one take for each animation.
  - **FBX, animation only:** just the skeleton and its takes, for a character your game already has.
- **Saves projects** as one `.nekoanim` file with the model inside, and remembers your last session.

Everything runs on your computer. No file is uploaded.

## Desktop app (Omarchy and other Linux)

Install it from [Neko Legends Control Center](https://github.com/neko-legends/neko-legends-control-center), or download the AppImage from Releases and run it. On Omarchy it follows your desktop theme.

## Web

`npm run build` makes a plain static site in `dist/` that works from any folder on any web host.

## AI assistants

An AI can use the whole app, not only a part of it: open and export files, pose, IK, pins, hands, faces, keys, tweens and easing, several animations, undo. It can also **look** at its work (`picture` gives one sheet of the frames and sides it asks for) and **measure** it (`check` finds feet that slide or sink, pins out of reach, jumps, loops that do not meet, and joints that bend further than a body can). `import` and `prop` bring in ready-made motion and put things in hands. `spin`, `speed`, `cut`, `travel`, `face_way`, `borrow`, `join`, `keep_still` and `measure` build action moves; `turn`, `reach`, `move` and `hand` take `over`, `fade` and `hold` to correct recorded motion.

The joints of a character keep to what a body can do, for an AI too. When a knee, neck or wrist held a change back, the answer says so under `stopped`: which joint, where it stopped and how much was left. `joint` shows how far every joint goes, turns one by its own numbers (`{"action": "turn", "bone": "left knee", "name": "Bend", "value": 90}`), repairs what `check` found (`fix`), makes a bone of a machine a hinge, ball, slider or fixed, and switches it all off (`{"action": "natural", "on": false}`).

`spring` adds, changes, lists, removes and bakes springs, and answers with what it measured: how far the part swings, how many seconds until it is calm, and whether it still moves on the last frame. `open` with `character: "machine"` opens the walker.

`weights` checks how well the skin goes with the bones, works it out anew (`fix`, for the whole body or only `legs`, `arms` or `trunk`), and adds an animation that bends every big joint (`test`), to look at with `picture` before and after. `picture` with `weights_of` shows how much one bone moves each part.

`helper_bones` keeps knees, hips, shoulders, elbows and wrists thick: `add` puts the helper bones in, for the whole body or only `arms` or `legs`, and answers with what each one does and how many millimetres better the skin is. `list` says which there are. Tell the AI what you see and it does the rest: “The knees look like a hose when she sits. Fix that and show me before and after.”

It can also pose from pictures. `reference` puts a picture on a frame and shows it under a grid with pixel numbers, `pose_from` takes the places of the joints, and `compare` shows the picture, the character through the same camera, and both on top of each other. Generate a before and an after picture, let the AI pose the first and last frame, and the move between them is done. `skeleton` saves the coloured skeleton of any frame, to make more pictures from.

If Neko Animator is open, the AI works in that window. You watch, keep working, and every change it makes is one Undo. If it is closed, the AI gets a hidden window of its own.

Works with **any AI assistant or script** — over the open **MCP** standard (`Codex`, `Gemini`, `Cursor`, `Windsurf`, `Claude`, `VS Code`, local LLM hosts) or direct **`--call`** JSON commands:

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

A single `--call` with the app closed starts and ends with nothing open, so use it with the window open, or use MCP. Over SSH, `bin/neko-animation.mjs` works without a screen; with the AppImage, add `--ozone-platform=headless`.

Only programs running as you can connect. Files are never replaced unless the AI says `overwrite: true`, and unsaved work is never thrown away unless it says `discard: true`.

## Shortcuts

| Key | |
| --- | --- |
| Space | Play or pause |
| ← → | One frame (Shift: ten) |
| , . | Previous or next key |
| K | Save the whole pose (Shift+K: only the selected bone) |
| W E | Move or rotate |
| I, P | IK or pin for the selected limb |
| Ctrl+C, Ctrl+V | Copy and paste keys, or the pose |
| Ctrl+I | Import animations |
| Ctrl+Z, Ctrl+Shift+Z | Undo, redo |
| B G T | Bones, ghosts, trail |
| H | Hands |
| O R | Coloured skeleton, pose from a picture |
| Shift+drag on the ruler | Choose frames for the Action tools (Esc: none) |

Press **Help** in the app for the full list.

## Limits

- FBX stores simple materials: colour, colour texture and normal map. Toon shading, glow and see-through textures have to be set up again in the other program.
- Unity does not show vertex colours, or a colour tint on top of a texture, with the material it makes for an FBX. In Unity, use Extract Textures on the model to see its textures.
- Unity simplifies animation when it imports. For feet that hold perfectly still, set Anim. Compression to Off on the model's Animation tab.
- A `.gltf` that keeps its data in separate files has to be saved as `.glb` first.
- A picture has no depth. From the front, a hand or knee that comes forward is a good guess, not a measurement: look from the side, and scroll on a dot to bring it nearer or further. The app does not find the body in a picture by itself; you, or an AI that can see, place the dots.
- There is no curve editor: shape the motion with keys and easing.
- An animation file without a model needs a resting pose (standing, arms out or down) to be matched to another skeleton. Most have one. If the app says it is missing, import the file together with a T-pose file from the same pack.
- When two hands hold one handle, they stay the same distance apart as in the original. If your prop is a different size, adjust the second hand yourself.
- Animations you import stay under their own licence. Check it before you share an exported file.
- Springs swing parts and bones, also a row of them like a tail or a lock of hair. They do not collide with anything, and there is no cloth.
- Each part of a machine turns about its own origin. If a file has all origins in one place, set them in the program it was made in.
- Springs in exported files were checked with Three.js and Blender, not yet in Unity.
- “FBX, animation only” has no props in it, so a sword that changes hands needs GLB or the full FBX.
- How far joints go is the same for everyone: a flexible, trained person. Recorded stunts and sword work sometimes go further, so look before you press Fix joints. Joint limits only act on changes you make and on what swings; motion that is already there stays as it is.
- **Fix weights** is for characters with arms and legs. It uses the bones that are there, and each mesh can only use the bones its file gives it. A game has four joints for each point of the skin, and no four bend quite like a person: 12 mm off on average is as good as it gets in a deep squat, 2 to 8 mm in the other poses. A leg that turns about its own length can come out half a millimetre worse than before. **Add helper bones** gets nearer.
- Helper bones get their motion from the app. If your game plays an animation that did not come out of it, the skin on them stays behind: import that animation here once and export it with the character, or [turn them live](#helper-bones-in-a-game). They gain next to nothing for arms straight up, and do nothing for fingers.
- Dolls with large heads and short, thick arms are not shaped like the body the weights come from. Their legs get better, but look at the shoulders before you keep them, or choose **Legs** alone.
- Raise the frame rate to 60 before adding a fast spin or flip.

## Springs in a game

A baked swing looks the same everywhere. A live one also reacts to what the player does. Export **GLB, live springs** and swing the parts yourself with `stepSpring` from [`src/core/spring-step.ts`](src/core/spring-step.ts), a small file with no imports that you can copy. It stays steady whatever the frame time is.

```js
// Each frame, after the animation has posed the part. `spring` is one entry of part.userData.nekoSprings.
part.updateWorldMatrix(true, false)
const q = part.getWorldQuaternion(new Quaternion())
const p = part.getWorldPosition(new Vector3())
const arm = part.localToWorld(new Vector3(...spring.middle)).sub(p)
state = stepSpring(state, { q: q.toArray(), p: p.toArray(), arm: arm.toArray(), spread: spring.spread }, spring, dt)
// state.x is the swing in the scene: for kind "turn" an axis with its length in radians, for "move" a distance. Multiply it by spring.amount.
```

Start with `state = CALM`. With `chain`, step every piece that hangs from the part too: each with its own `q`, but with `p` and `arm` of the first piece, and its `speed` times 0.94 for each piece before it. Animations that swing by themselves already list their parts in `nekoSpringsOff`. Live springs do not know how far a joint goes, so stop them yourself where that matters, or export the baked swing.

## Helper bones in a game

Animations that come out of the app have the helper bones baked in, so there is nothing to do. Only bones that the game moves by itself, for example feet on stairs, a head that looks at something or a ragdoll, and animations from elsewhere need this. A GLB or VRM keeps with each helper what it does (`extras`: `follows`, `swing`, `turn`, `axis`), and `helperTurn` from [`src/core/helper-step.ts`](src/core/helper-step.ts), a small file with no imports that you can copy, says how it stands.

```js
// Once, when the GLB has loaded and nothing has moved yet.
const helpers = []
model.traverse((bone) => {
  const h = bone.userData
  if (!h.follows) return
  const lead = bone.parent.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(h.follows))
  helpers.push({ h, bone, lead, start: h.from ?? lead.quaternion.toArray(), rest: h.from ?? bone.quaternion.toArray() })
})
// Each frame, after everything else has moved the bones.
for (const { h, bone, lead, start, rest } of helpers) bone.quaternion.fromArray(helperTurn(lead.quaternion.toArray(), start, rest, h))
```

For another engine, write those few lines in its own language. They use nothing of Three.js but the rotations of the bones.

## Free ninja and sword

You may use them in anything, also in games you sell. Keep the copyright and licence text from [LICENSE](LICENSE) with your copy. You do not have to show our name on screen, but we are happy when you do.

| File | What it is |
| --- | --- |
| [`public/characters/ninja.glb`](public/characters/ninja.glb) | The character in a T-pose: 46,278 triangles, 77 bones with Mixamo-style names, fingers, 11 face shapes, 2K texture |
| [`public/characters/sword.glb`](public/characters/sword.glb) | The sword, in metres, held at its zero point with the blade up |
| [`public/characters/ninja.json`](public/characters/ninja.json) | Her seven animations as editable keys and pins |

For a file with the animations inside, press **Examples**, **Ninja** and then **Export**: GLB or FBX. Walk and Run stay on the spot, so your game moves her.

All animations are made with the app's own commands in `scripts/ninja-moves.mjs`, which is also a good example of how to build a move from a few poses.

## Free pumpkin, a springy game item

![The jack-o'-lantern out of its box, in a field at dusk](assets/pumpkin.jpg)

A cat-eared jack-o'-lantern on a spring, in a purple box with brass corners. Use it in anything, also in games you sell, on the same terms as the ninja (MIT).

| File | What it is |
| --- | --- |
| [`public/characters/pumpkin.glb`](public/characters/pumpkin.glb) | The model in metres: 8,622 triangles, 9 bones, one mesh with one material, one set of 2K textures (colour, glow, normal, roughness and metal) |
| [`public/characters/pumpkin.json`](public/characters/pumpkin.json) | Its animations as editable keys, its springs, and the hinge of its lid |

- **Shake** (loop): something in the closed box wants out.
- **Pop** (once): the lid flies open and the pumpkin shoots up, sways and comes to rest.
- **Bounce** (loop): it waits to be picked up.
- **Hide** (once): back into the box, and the lid falls shut.

Each one starts where the one before it ends, so a game can play them in that order without blending. For a file with the animations baked in, press **Examples**, **Pumpkin** and then **Export**: every instance then plays plain bone keys, with no springs to work out. An FBX stores simple materials only, so connect the glow and the roughness again in your engine.

### Make your own springy item

1. **Model it with a few bones.** One for each part that moves, with its zero point where it turns: a lid at its hinge, a coil at its foot, the thing on top at the end of the coil. Give every ring of a coil one weight, from 0 at the foot to 1 at the top, and it stretches without getting thinner. In an FBX for Blender, do not let a bone that moves start exactly at the tip of the one above it: Blender joins the two and the move is lost. A millimetre beside it is enough.
2. **Set a few keys.** Only where things are: shut, open, in, out. Use **Size** if something has to fit in a box and grow when it is out.
3. **Add springs.** Select the part on top and press **Add spring** for its place, and the foot of the coil for its angle. A straight push does not make anything sway, so key a small tilt at the start as well. Ears and leaves get small, quick springs.
4. **Tell it where a lid or a door stops.** Select it, choose **Hinge** under Joints, and take both ends from the pose on screen. However hard it bounces, it stops there.
5. **Look at it frame by frame.** The spring decides where a part is, not the key. If two parts would go through each other, switch the spring off in that animation and key it there. Leave time at the end for it to come to rest.
6. **Export.** The springs are baked into the keys of the file.

Everything in the pumpkin is made by scripts in this repository: [`scripts/pumpkin`](scripts/pumpkin) builds and paints the model, and `scripts/pumpkin-moves.mjs` makes the animations with the same commands an assistant has.

## Development

```sh
npm install
npm run dev       # http://127.0.0.1:5188
npm test          # curves, IK, pins, rig detection, export
npm run build
npm run e2e       # real mouse and keyboard in Chromium, then the desktop app over MCP; needs a build
npm run desktop   # the desktop window
npm run dist      # release/Neko-Animation_<version>_amd64.AppImage
```

`src/core` is the animation engine and has no user interface in it. `src/app` is the editor. `src/agent` is the list of commands an AI can use. `electron` is the desktop window.

`node test/e2e/models.mjs [--fbx] <out folder> <models…>` tries your own characters: it squats each one with pinned feet, exports it, opens the export and measures how far the feet slide. With `--fbx` it keeps the FBX and writes where every bone should be, for checking the file in Blender or Unity.

## Licence

MIT, and that covers everything in this repository: the app, the mannequin, the ninja, her animations, the sword, the walker and the pumpkin.

One file is the exception: the human body that **Fix weights** and **Add helper bones** learn from, [`public/body/person.bin`](public/body), is made from the [Momentum Human Rig](https://github.com/facebookresearch/MHR) by Meta Platforms, Inc. and affiliates, under the Apache License 2.0. If you copy it, keep the [licence](public/body/LICENSE-MHR.txt) and the [notice](public/body/NOTICE.txt) with it. How the file was made is in [`scripts/body`](scripts/body).

Helper bones are an old trick of game artists. A [post by KASGAMESTUDIO](https://x.com/KASGAMESTUDIO/status/2138607853392773198) gave us the idea to let the app do it.
