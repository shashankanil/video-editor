#{"name":"Swarm","engine":"cuda","description":"Millions of glowing points carried by an invisible wind, on an NVIDIA card.","duration":8,"files":[],"fields":[{"key":"slow","label":"Slow points","kind":"color","default":"#3a2bff"},{"key":"fast","label":"Fast points","kind":"color","default":"#ff3b5c"},{"key":"millions","label":"Millions of points","kind":"number","default":"2","min":0.2,"max":8},{"key":"swirl","label":"Swirl","kind":"number","default":"1","min":0.2,"max":3}]}
from cupyx.scipy.ndimage import gaussian_filter, zoom

v = wp.values
N = int(v["millions"] * 1_000_000)

step = wp.kernel('''
__device__ float3 field(float3 p, float t) {
  // No part depends on its own direction, so it swirls and never bunches up.
  float3 v = make_float3(0, 0, 0);
  float f = 1.1f, a = 1.0f;
  for (int i = 0; i < 4; i++) {
    float3 q = make_float3(p.x * f + t * .21f + i, p.y * f - t * .17f + i * 2.1f, p.z * f + t * .13f + i * 4.7f);
    v.x += a * (cosf(q.y) * sinf(q.z) - sinf(q.y * 1.3f + q.z) * .5f);
    v.y += a * (cosf(q.z) * sinf(q.x) - sinf(q.z * 1.3f + q.x) * .5f);
    v.z += a * (cosf(q.x) * sinf(q.y) - sinf(q.x * 1.3f + q.y) * .5f);
    f *= 1.9f; a *= .55f;
  }
  return v;
}
extern "C" __global__ void step(float4* p, int n, float t, float dt, float swirl) {
  int i = blockIdx.x * blockDim.x + threadIdx.x;
  if (i >= n) return;
  float3 q = make_float3(p[i].x, p[i].y, p[i].z);
  float3 v = field(q, t);
  float r = sqrtf(q.x * q.x + q.y * q.y + q.z * q.z) + 1e-5f;
  float pull = r > 1.35f ? (1.35f - r) * 1.4f / r : 0.f;
  v.x = v.x * swirl * .42f + q.x * pull - q.z * .35f; v.y = v.y * swirl * .42f + q.y * pull; v.z = v.z * swirl * .42f + q.z * pull + q.x * .35f;
  p[i] = make_float4(q.x + v.x * dt, q.y + v.y * dt, q.z + v.z * dt, sqrtf(v.x * v.x + v.y * v.y + v.z * v.z));
}''', "step")

draw = wp.kernel('''
extern "C" __global__ void draw(float4* p, int n, unsigned int* out, int w, int h, float turn, float3 a, float3 b) {
  int i = blockIdx.x * blockDim.x + threadIdx.x;
  if (i >= n) return;
  float s = sinf(turn), c = cosf(turn);
  float x = p[i].x * c + p[i].z * s, z = p[i].z * c - p[i].x * s + 4.2f;
  if (z < .2f) return;
  int px = w * .5f + x / z * h * 1.25f, py = h * .5f - p[i].y / z * h * 1.25f;
  if (px < 0 || py < 0 || px >= w || py >= h) return;
  float k = fminf(1.f, fmaxf(0.f, (p[i].w - .15f) * .85f)), light = 5200.f / (z * z);
  unsigned int* o = out + 3 * (py * w + px);
  atomicAdd(o, (unsigned int)(light * (a.x + (b.x - a.x) * k)));
  atomicAdd(o + 1, (unsigned int)(light * (a.y + (b.y - a.y) * k)));
  atomicAdd(o + 2, (unsigned int)(light * (a.z + (b.z - a.z) * k)));
}''', "draw")

way = cp.random.standard_normal((N, 3), dtype=cp.float32)
way /= cp.linalg.norm(way, axis=1, keepdims=True)
points = cp.zeros((N, 4), cp.float32)
points[:, :3] = way * (1.0 + .35 * cp.random.random((N, 1), dtype=cp.float32))
del way
DT, now = 1 / 60, 0.0
blocks = ((N + 255) // 256,)
color = lambda c: np.array(c, np.float32)

def soften(image, reach):
    # Light spreading in the lens: a blur of a small copy, made large again.
    h, w = image.shape[0] // reach, image.shape[1] // reach
    small = image[:h * reach, :w * reach].reshape(h, reach, w, reach, 3).mean((1, 3))
    small = gaussian_filter(small, (2, 2, 0)) * .7 + gaussian_filter(small, (9, 9, 0)) * .6
    big = zoom(small, (reach, reach, 1), order=1)
    return cp.pad(big, ((0, image.shape[0] - big.shape[0]), (0, image.shape[1] - big.shape[1]), (0, 0)), mode="edge")

def frame(t, width, height):
    global now
    while now < t + 1e-6 or now == 0:
        step(blocks, (256,), (points, cp.int32(N), cp.float32(now), cp.float32(DT), cp.float32(v["swirl"])))
        now += DT
    out = cp.zeros((height, width, 3), cp.uint32)
    draw(blocks, (256,), (points, cp.int32(N), out, cp.int32(width), cp.int32(height), cp.float32(t * .22), color(v["slow"]).view([("x", "f4"), ("y", "f4"), ("z", "f4")]), color(v["fast"]).view([("x", "f4"), ("y", "f4"), ("z", "f4")])))
    light = out.astype(cp.float32) / 1000 * (2e6 / N) * (width / 1920) ** 2 * .55
    light = light + soften(light, 8) * .9
    return 1 - cp.exp(-light)
