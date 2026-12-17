# Depth Anything 3 Demo

Depth Anything 3 is used here as a spatially consistent relative-geometry backend. The default local model is `depth-anything/DA3-SMALL`, which is the practical first target for an M4 / 16GB machine.

## Start Backend

```bash
cd "/Users/intdgy/Documents/New project 2"
bash demos/depth-anything-3/scripts/start_da3_backend.sh
```

The backend listens on:

```text
http://127.0.0.1:7864/predict
```

It returns relative `depth`, optional `confidence`, `intrinsics`, `extrinsics`, and sampled `points_xyz`. This path does not claim metric meters.
