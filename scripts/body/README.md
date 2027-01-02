# Where the body comes from

`public/body/person.bin` is the human body that **Fix weights** learns from. `make.py` writes it, byte for byte the same each time:

```sh
# From https://github.com/facebookresearch/MHR, release 1.2.2: the source code, and rig.npz and lod3.npz
# out of mhr-assets-v1-common.zip and mhr-assets-v1-lod3.zip, together in one folder.
python -m venv .venv && .venv/bin/pip install numpy scipy torch
.venv/bin/python make.py MHR-1.2.2 mhr-data ../../public/body/person.bin
```

It bends the Momentum Human Rig, a body made from scans of people, 400 times, and finds for each point of its skin the four joints, and how much of each, that come closest to where the point really goes. It does that for arms out and arms down, with and without helper joints that turn half as far. On poses it has not seen, the result is 4 mm off on average.

The file also holds 13 poses with their real shape. **Check** measures every character against those.

MHR is by Meta Platforms, Inc. and affiliates, under the Apache License 2.0: see [`LICENSE-MHR.txt`](../../public/body/LICENSE-MHR.txt) and [`NOTICE.txt`](../../public/body/NOTICE.txt) for what was changed.
