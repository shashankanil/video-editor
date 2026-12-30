---
name: cuda
description: Generate video on an NVIDIA graphics card with CuPy or CUDA C++, for simulations, particles and heavy image work. Use before saving a scene with the cuda engine.
---

# CUDA scenes

Read the `scenes` guide first: the steps are the same. It needs an NVIDIA card, so it runs on Linux or on a linked computer. Check with `list_environments`.

The code is Python that defines `frame(t, width, height)`. Return an array of shape `(height, width, 3)`: fractions from 0 to 1, or whole numbers from 0 to 255. `cp` (CuPy, which works like NumPy on the card), `np` and `wp` are already there.

```python
def frame(t, width, height):
    y, x = cp.mgrid[0:height, 0:width].astype(cp.float32)
    x, y = (x - width / 2) / height, (y - height / 2) / height
    r = cp.sqrt(x * x + y * y)
    ring = cp.exp(-((r - .25 - .05 * cp.sin(6 * cp.arctan2(y, x) + t * 2)) / .012) ** 2)
    return ring[..., None] * cp.array([1, .23, .36], cp.float32)
```

For full control, compile CUDA C++ once, outside `frame`:

```python
draw = wp.kernel('''
extern "C" __global__ void draw(float* out, int w, int h, float t) {
  int x = blockIdx.x * blockDim.x + threadIdx.x, y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= w || y >= h) return;
  float v = 0.5f + 0.5f * sinf(x * 0.01f + t * 3.0f) * cosf(y * 0.01f);
  float* p = out + 3 * (y * w + x);
  p[0] = v; p[1] = 0.1f; p[2] = 1.0f - v;
}''', "draw")

def frame(t, width, height):
    out = cp.zeros((height, width, 3), cp.float32)
    draw(wp.grid((16, 16)), (16, 16), (out, cp.int32(width), cp.int32(height), cp.float32(t)))
    return out
```

- `wp.footage("clip")` once, then `clip(t)` in `frame`, gives a video's frame as `(height, width, 3)`, 0 to 255.
- `wp.picture("logo", width, height)` gives `(height, width, 4)`.
- **Simulations** may keep their state between frames when they step it forward by themselves, because a render goes in order from 0. A preview skips moments, so step from the last time to `t` in fixed steps of 1/60 second.
- Arguments to a kernel need exact types: `cp.int32(...)`, `cp.float32(...)`.
- Cards may have only 4 GB. Reuse arrays instead of making new ones for each frame.
- It has no internet and sees no files except the ones in `files`.
