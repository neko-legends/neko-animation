# How the pumpkin is made

`public/characters/pumpkin.glb` is written by these scripts, so it can be changed and made again:

```sh
python -m venv .venv && .venv/bin/pip install numpy scipy opencv-python-headless
.venv/bin/python paint.py pictures ../../public/characters/pumpkin.glb --blender blender
.venv/bin/python compare.py same-grid.png
```

- `shape.py`: every part as a clean shape in metres, with its bone, weights and texture islands.
- `paint.py`: colour, glow, relief, roughness and metal, taken from `pictures`. Blender works out the soft shadows (`ao.py`).
- `glb.py`: packs the texture and writes one skinned mesh with one material.
- `compare.py`: the model over the concept picture, through the same camera.

The pictures were generated for this project. The animations are in `scripts/pumpkin-moves.mjs`.
