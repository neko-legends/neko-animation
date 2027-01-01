# Working on Neko Animation

**To animate something, do not write keys by hand.** Run `bin/neko-animation.mjs --mcp` (or `--call`), start with `status`, and read the README section "AI assistants". Use `picture` and `check` before you call it finished.

- Keep `src/core` free of DOM code so it can be tested in Node.
- Tracks and clips are never changed in place; undo shares them.
- Only rotation, position, scale and face weights are saved. IK is a way of dragging, and pins are applied on top of the keys in `applyPose`. Export bakes both.
- Every feature needs both a control in the window and a command in `src/agent/commands.ts`, and both call the same `Editor` method. Commands speak metres, degrees and body directions, never raw bone axes. Errors say what to do instead. Add a check to `test/e2e/agent.mjs`.
- FBX: `src/core/fbx-file.ts` is the container, `src/core/fbx.ts` the content. Always centimetres, Y up. Names of nodes and materials must be unique, because Unity merges materials that share a name. After changing it, check a real character in Blender and in Unity, not only in our own reader.
- Import: `src/core/retarget.ts` compares how far each bone turned from its resting pose, so a good resting pose decides everything (`findRest`: the FBX skin first, then the loaded pose, then one borrowed from a file with the same bones). After changing it, look at a real clip on a tall and on a chibi character with `picture`.
- Joint limits (`src/core/limits.ts`) act on edits in `Editor`, never in `applyPose` or export, and a pin always wins. They are measured in body directions from the resting pose. After changing a number, the ninja must still pass `check` without a joint in it, and recorded motion should not report more than before.
- Action tools live in `src/core/moves.ts` and work in the scene, not in bone axes. They rewrite only the frames they need and keep hand-made tracks at a few keys. To build a fighting move: raise to 60 fps, `spin` a jump, `keep_still` the upper body in a spin, `borrow` a throwing arm, `measure` the blade and `speed` with `pause` just after its fastest frame, `prop leave` for drawing and throwing, then `join`. Speed changes come last, because they move every frame number after them.
- `Clip.holds` says where a prop is from a frame on. The object stays a child of its usual bone and is moved there, so exporters need `Movers`.
- Everything here must be ours or freely licensed. Do not add code, art, models or motion from commercial assets, and do not trace poses from them. The ninja's animations are written in `scripts/ninja-moves.mjs`: change them there, `npm run build`, run it, and look at the pictures it makes. `scripts/sword.mjs` writes `sword.glb` from `makeSword`.
- Before pushing: `npm test`, `npm run build`, `npm run e2e`.
- Release: raise `version` in `package.json` (`YY.M.D`), `npm run dist`, check with `./release/*.AppImage --smoke`, tag `v<version>` and attach the AppImage. The Control Center finds it from the release.
