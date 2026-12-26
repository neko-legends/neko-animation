# Neko Animation

Animate any rigged 3D model in your browser or as a desktop app: a timeline, IK for hands and feet, and pins that hold a hand or foot exactly where you put it.

![Neko Animation with both feet pinned through a squat](assets/screenshot.png)

## What it does

- **Opens your character:** GLB, GLTF (single file), VRM and FBX. Drop the file on the window. There is also a built-in mannequin to start with.
- **Finds the arms and legs by itself** from the bone names used by Mixamo, Blender/Rigify, Unreal, VRoid, 3ds Max Biped and VRM.
- **IK you can switch on or off for each hand and foot.** Drag the hand and the arm follows. Drag the knee or elbow to swing it. Any other bone can become an IK limb too, for tails, wings and animal legs.
- **A pin for each hand and foot.** Pin a foot on one frame, move the body, and the foot does not slide. Pins are bars on the timeline: drag the ends to change when they hold. They can hold the angle too, and ease in or out.
- **Timeline:** drag, box-select, copy, paste and delete keys; four kinds of easing; loop; several animations per model; frame rate and length.
- **Posing tools:** auto-key, copy and paste pose, flip left and right, hand shapes, face shapes, ghosts of the previous and next key, and a motion trail.
- **Exports** the model with its animations. For GLB and VRM the animation is written into your original file, so materials, textures and VRM data stay exactly as they were. Pins and IK are baked into normal bone keys, so it plays anywhere: Unity, Unreal, Godot, Blender, the web.
- **Saves projects** as one `.nekoanim` file with the model inside, and remembers your last session.

Everything runs on your computer. No file is uploaded.

## Desktop app (Omarchy and other Linux)

Install it from [Neko Legends Control Center](https://github.com/neko-legends/neko-legends-control-center), or download the AppImage from Releases and run it. On Omarchy it follows your desktop theme.

## Web

`npm run build` makes a plain static site in `dist/` that works from any folder on any web host.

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
| Ctrl+Z, Ctrl+Shift+Z | Undo, redo |
| B G T | Bones, ghosts, trail |

Press **Help** in the app for the full list.

## Limits

- Exporting an FBX gives you a GLB. There is no FBX export.
- A `.gltf` that keeps its data in separate files has to be saved as `.glb` first.
- There is no curve editor: shape the motion with keys and easing.
- Copying an animation from one skeleton to a different one is not supported yet.
- Hair and cloth physics do not run in the editor.

## Development

```sh
npm install
npm run dev       # http://127.0.0.1:5188
npm test          # curves, IK, pins, rig detection, export
npm run build
npm run e2e       # real mouse and keyboard in Chromium; needs a build
npm run desktop   # the desktop window
npm run dist      # release/Neko-Animation_<version>_amd64.AppImage
```

`src/core` is the animation engine and has no user interface in it. `src/app` is the editor. `electron` is the desktop window.

`node test/e2e/models.mjs <out folder> <models…>` tries your own characters: it squats each one with pinned feet, exports it, opens the export and measures how far the feet slide.

## Licence

MIT. The mannequin is made in code and is covered by the same licence.
