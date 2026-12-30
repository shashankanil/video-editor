# Runs a scene's `frame(t, width, height)` on the graphics card and keeps its pictures.
import json, subprocess, sys, traceback, types
import cupy as cp, numpy as np

job = json.load(open("job.json"))
W, H = job["width"], job["height"]
cp.random.seed(1); np.random.seed(1)
wp = types.ModuleType("wp")
wp.width, wp.height, wp.duration, wp.fps = W, H, job["duration"], job["fps"]

def _values():
    made = {}
    for f in job["fields"]:
        value = job["values"].get(f["key"], f["default"])
        if f["kind"] == "number": value = float(value)
        if f["kind"] == "color":
            # Red, green and blue from 0 to 1.
            value = tuple(c for c in (int(value[i:i + 2], 16) / 255 for i in (1, 3, 5)))
        made[f["key"]] = value
    return made
wp.values = _values()

def info(key):
    if key not in job["files"]: raise KeyError(f"the scene has no file named {key!r}; it has: {', '.join(job['files']) or 'none'}")
    return job["files"][key]

def read(process, count):
    data = process.stdout.read(count)
    return data if len(data) == count else None

def picture(key, width=None, height=None):
    """A picture as an array of shape (height, width, 4), 0 to 255."""
    w, h = width or W, height or H
    data = subprocess.run([job["ffmpeg"], "-v", "error", "-i", info(key)["path"], "-vf", f"scale={w}:{h}", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"], capture_output=True, check=True).stdout
    return cp.frombuffer(data, dtype=cp.uint8).reshape(h, w, 4)

class Footage:
    """A playing video: footage(t) is the frame at t seconds, of shape (height, width, 3)."""
    def __init__(self, key, width=None, height=None, start=0.0):
        self.path, self.w, self.h, self.start, self.process = info(key)["path"], width or W, height or H, start, None
        self.next = self.last = None
    def __call__(self, t):
        n = max(0, round((t + self.start) * wp.fps))
        if self.last is not None and n == self.next - 1: return self.last
        if self.process is None or n < self.next or n > self.next + 60:
            if self.process: self.process.kill()
            self.process = subprocess.Popen([job["ffmpeg"], "-v", "error", "-ss", str(n / wp.fps), "-i", self.path, "-vf", f"scale={self.w}:{self.h}", "-r", str(wp.fps), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
            self.next = n
        while self.next <= n:
            data = read(self.process, self.w * self.h * 3)
            self.next += 1
            # Hold the last frame when the video is over.
            if data: self.last = cp.frombuffer(data, dtype=cp.uint8).reshape(self.h, self.w, 3)
        if self.last is None: raise ValueError(f"there is no frame at {t:.2f} s")
        return self.last

def kernel(source, name):
    """Compile CUDA C++. Call the result with (grid, block, (arguments))."""
    return cp.RawModule(code=source, options=("-std=c++17",)).get_function(name)

def grid(block=(16, 16)):
    """How many blocks cover the picture."""
    return ((W + block[0] - 1) // block[0], (H + block[1] - 1) // block[1])

wp.picture, wp.footage, wp.kernel, wp.grid = picture, Footage, kernel, grid
sys.modules["wp"] = wp
try:
    space = {"__name__": "__main__", "wp": wp, "cp": cp, "np": np}
    exec(compile(open("scene.py").read(), "scene.py", "exec"), space)
    if not callable(space.get("frame")): raise ValueError("the code must define frame(t, width, height)")
    out = subprocess.Popen([job["ffmpeg"], "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", "30", "-i", "-", "-start_number", "0", "-q:v", "1", "-qmin", "1", "-pix_fmt", "yuvj444p", "%05d.jpg"], stdin=subprocess.PIPE)
    for n, t in enumerate(job["times"]):
        image = cp.asarray(space["frame"](t, W, H))
        if image.shape != (H, W, 3): raise ValueError(f"frame() must return an array of shape ({H}, {W}, 3), not {image.shape}")
        # Fractions are colours from 0 to 1.
        if image.dtype.kind == "f": image = cp.clip(cp.nan_to_num(image) * 255 + 0.5, 0, 255)
        out.stdin.write(cp.asnumpy(image.astype(cp.uint8)).tobytes())
        print(f"wp:{n + 1}", flush=True)
    out.stdin.close()
    if out.wait(): raise RuntimeError("the pictures could not be saved")
except BaseException:
    print("wp:error\n" + traceback.format_exc(), flush=True)
    sys.exit(3)
