# Where the body comes from

`public/body/person.bin` is the human body that **Fix weights** and **Add helper bones** learn from. `make.py` writes it, byte for byte the same each time:

```sh
# From https://github.com/facebookresearch/MHR, release 1.2.2: the source code, and rig.npz and lod3.npz
# out of mhr-assets-v1-common.zip and mhr-assets-v1-lod3.zip, together in one folder.
python -m venv .venv && .venv/bin/pip install numpy scipy torch
.venv/bin/python make.py MHR-1.2.2 mhr-data ../../public/body/person.bin
```

It bends the Momentum Human Rig, a body made from scans of people, 400 times, and finds for each point of its skin the four joints, and how much of each, that come closest to where the point really goes. It does that for arms out and arms down, and each time for three skeletons: the bare joints, characters that come with joints that turn half as far, and the fourteen helper bones of the app. For the last one, arms, hands and legs also turn about themselves as far as they go. On poses it has not seen, which turn like that too, the result is 4.6 mm off on average with the bare joints and 3.6 mm with the helper bones.

Which helper bones there are, and how far each goes, was found the same way: from a long list of candidates, always the next one that brought the skin nearest to the real body, until another one gained less than a tenth of a millimetre. `HELPERS` in `make.py` and `PLANS` in `src/core/helpers.ts` have to say the same.

The file also holds 15 poses with their real shape. **Check** measures every character against those.

MHR is by Meta Platforms, Inc. and affiliates, under the Apache License 2.0: see [`LICENSE-MHR.txt`](../../public/body/LICENSE-MHR.txt) and [`NOTICE.txt`](../../public/body/NOTICE.txt) for what was changed.
