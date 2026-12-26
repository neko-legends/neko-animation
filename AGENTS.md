# Working on Neko Animation

- Keep `src/core` free of DOM code so it can be tested in Node.
- Tracks and clips are never changed in place; undo shares them.
- Only rotation, position, scale and face weights are saved. IK is a way of dragging, and pins are applied on top of the keys in `applyPose`. Export bakes both.
- Everything here must be ours or freely licensed. Do not add code, art or models from commercial assets.
- Before pushing: `npm test`, `npm run build`, `npm run e2e`.
- Release: raise `version` in `package.json` (`YY.M.D`), `npm run dist`, check with `./release/*.AppImage --smoke`, tag `v<version>` and attach the AppImage. The Control Center finds it from the release.
