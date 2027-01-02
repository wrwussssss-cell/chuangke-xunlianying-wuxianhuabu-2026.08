"""Dedicated Tela ABI v5 process. One engine per compatible batch, one clip at a time.

v0.6.1's HTTP reference loader can fail before sampling on Windows (#562).
Use the same native H3 engine directly. No listener, network requests or user
settings. The parent alone owns the queue, output paths and cancellation.
"""
import ctypes as c
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import threading

from PIL import Image


INT, FLOAT, DBL, PTR = c.c_int, c.c_float, c.c_double, c.c_void_p
STR, U64, SIZE = c.c_char_p, c.c_uint64, c.c_size_t


class Picture(c.Structure):
    _fields_ = [("rgb", STR), ("width", INT), ("height", INT), ("megapixels", DBL), ("window_mask", U64)]


class Inputs(c.Structure):
    _fields_ = [
        ("guide", PTR), ("guide_frames", INT), ("guide_width", INT), ("guide_height", INT), ("guide_fps", FLOAT),
        ("sheet", PTR), ("sheet_width", INT), ("sheet_height", INT), ("prompt", STR), ("audio", PTR),
        ("audio_samples", INT), ("audio_rate", INT), ("audio_channels", INT),
        ("width", INT), ("height", INT), ("frames", INT), ("seed", U64), ("request", STR),
        ("sheets", c.POINTER(Picture)), ("sheet_count", INT), ("prompt_neg", STR), ("cfg_scale", FLOAT),
        ("guides", PTR), ("guide_count", INT), ("audio_refs", PTR), ("audio_ref_count", INT),
    ]


class Outputs(c.Structure):
    _fields_ = [
        ("frames", PTR), ("frame_count", INT), ("width", INT), ("height", INT),
        ("audio", PTR), ("audio_samples", INT), ("audio_rate", INT), ("latent", PTR), ("latent_floats", SIZE),
        ("is_cache_hit", INT), ("encode_ms", DBL), ("pack_ms", DBL), ("sample_ms", DBL),
        ("decode_ms", DBL), ("restore_ms", DBL), ("step_ms", PTR), ("steps", INT), ("peak_bytes", SIZE),
    ]


class Spec(c.Structure):
    _fields_ = [("fps", FLOAT), ("latent_shape", INT * 4), ("family", STR)]


class Progress(c.Structure):
    # Only read the ABI v5 event prefix supplied by the engine.
    _fields_ = [("stage", INT), ("step", INT), ("steps", INT), ("block", INT)]


@c.CFUNCTYPE(None, PTR, c.POINTER(Progress))
def progress(_, event):
    info = event.contents
    if info.stage == 2:
        print(f"sampling started, steps={info.steps}", flush=True)
    elif info.stage == 3 and info.block == 1:
        print(f"sampling step {info.step + 1}/{info.steps}", flush=True)
    elif info.stage == 5:
        print("decoding video", flush=True)


def load_engine(path):
    # Match the bundled include/tela/engine.h. Never guess a future ABI layout.
    with os.add_dll_directory(str(Path(path).parent)):
        lib = c.CDLL(path)
    if lib.tela_abi_version() != 5:
        raise RuntimeError("需要 Tela ABI 5")
    for name, struct in (("inputs", Inputs), ("outputs", Outputs), ("picture", Picture), ("output_spec", Spec)):
        size = getattr(lib, "tela_" + name + "_bytes")
        size.restype = SIZE
        if size() != c.sizeof(struct):
            raise RuntimeError("Tela ABI 结构不匹配 " + name)
    lib.tela_open.argtypes, lib.tela_open.restype = [c.POINTER(STR), INT], PTR
    lib.tela_error.argtypes, lib.tela_error.restype = [PTR], STR
    lib.tela_render.argtypes = [PTR, c.POINTER(Inputs), c.POINTER(Outputs)]
    lib.tela_set_progress.argtypes, lib.tela_set_progress.restype = [PTR, type(progress), PTR], None
    lib.tela_get_output_spec.argtypes = [PTR, c.POINTER(Spec)]
    lib.tela_close.argtypes, lib.tela_close.restype = [PTR], None
    return lib


def pictures(refs):
    # Match render_spec.cpp: image :match -> 0, :max caps the short edge.
    result = (Picture * len(refs))()
    for i, ref in enumerate(refs):
        path, sep, mod = ref.rpartition(":")
        if not sep or len(path) <= 1:
            path, mod = ref, "match"  # Includes a bare Windows drive path.
        with Image.open(path) as img:
            width, height = img.size
            if mod == "match":
                mp = 0.0
            elif mod == "max":
                mp = width * height * min(1.0, 2048 / min(width, height)) ** 2 / 1048576
            elif mod.endswith("mp"):
                mp = float(mod[:-2])
            else:
                raise ValueError("不支持的 Tela 参考图修饰 " + mod)
            # ctypes retains the bytes (including embedded zeros) with the array.
            result[i] = Picture(img.convert("RGB").tobytes(), width, height, mp, 0)
    return result


def mux(job, output, fps):
    # Stream engine-owned RGB24 into FFmpeg before the next render. Avoid a
    # second ~1 GiB frame buffer or a raw uncompressed video file.
    raw = Path(job["raw_output"])
    tmp = raw.with_suffix(".part.mp4")
    audio = raw.with_suffix(".f32le")
    args = [job["ffmpeg"], "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
            "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{output.width}x{output.height}",
            "-framerate", str(fps), "-i", "pipe:0"]
    try:
        if job["audio"] != "none":
            if not output.audio or output.audio_samples <= 0 or output.audio_rate <= 0:
                raise RuntimeError("Tela 未返回同步音频")
            audio.write_bytes(c.string_at(output.audio, output.audio_samples * 2 * c.sizeof(FLOAT)))
            args.extend(["-f", "f32le", "-ar", str(output.audio_rate), "-ac", "2", "-i", str(audio),
                         "-c:a", "aac", "-b:a", "192k"])
        args.extend(["-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", str(tmp)])
        count = output.frame_count * output.width * output.height * 3
        pixels = (c.c_ubyte * count).from_address(output.frames)
        subprocess.run(args, input=memoryview(pixels).cast("B"), timeout=360, check=True)
        os.replace(tmp, raw)
    finally:
        audio.unlink(missing_ok=True)
        tmp.unlink(missing_ok=True)


class StepPreview:
    """Copy engine-owned RGB while valid. A slow encoder skips a step, never the render."""
    def __init__(self, lib, engine, job):
        self.job = job
        self.engine = engine
        self.writer = None
        self.get_frames = getattr(lib, "tela_get_preview_frames", None)
        if self.get_frames is not None:
            self.get_frames.argtypes = [PTR, c.POINTER(PTR), c.POINTER(INT), c.POINTER(INT),
                                        c.POINTER(INT), c.POINTER(FLOAT)]
            self.get_frames.restype = INT

    def capture(self, step):
        if not self.get_frames or (self.writer and self.writer.is_alive()):
            return
        pixels, frames, width, height, fps = PTR(), INT(), INT(), INT(), FLOAT()
        self.get_frames(self.engine, c.byref(pixels), c.byref(frames), c.byref(width),
                        c.byref(height), c.byref(fps))
        w, h, n = width.value, height.value, frames.value
        if not pixels.value or not (1 <= n <= 4096 and 1 <= w <= 8192 and 1 <= h <= 8192):
            return
        stride = w * h * 3
        count = min(n, 48, (48 * 1024**2) // stride)
        if not count:
            return
        indices = [round(i * (n - 1) / max(1, count - 1)) for i in range(count)]
        rgb = [c.string_at(pixels.value + i * stride, stride) for i in indices]
        self.writer = threading.Thread(target=self.encode, args=(rgb, w, h, step), daemon=True)
        self.writer.start()

    def encode(self, rgb, w, h, step):
        out = Path(self.job["preview_path"])
        tmp = out.with_suffix(".part.mp4")
        try:
            fps = max(1, min(24, len(rgb) * 24 / self.job["frames"]))
            args = [self.job["ffmpeg"], "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                    "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-framerate", str(fps),
                    "-i", "pipe:0", "-vf", "scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2",
                    "-an", "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-crf", "25",
                    "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(tmp)]
            subprocess.run(args, input=b"".join(rgb), check=True, timeout=12,
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            os.replace(tmp, out)
            print(f"[canvas] Tela preview step {step}", flush=True)
        except Exception as exc:
            print(f"[canvas] preview skipped ({type(exc).__name__})", flush=True)
        finally:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass

    def on_event(self, ctx, event):
        progress(ctx, event)
        if event.contents.stage == 4:  # TELA_STAGE_STEP_X0
            try:
                self.capture(event.contents.step + 1)
            except Exception as exc:
                print(f"[canvas] preview skipped ({type(exc).__name__})", flush=True)



def render(lib, engine, job):
    refs = pictures(job["refs"])
    inp = Inputs(width=job["width"], height=job["height"], frames=job["frames"],
                 seed=job["seed"], prompt=Path(job["prompt_file"]).read_bytes(), cfg_scale=job["cfg"])
    if refs:
        inp.sheets, inp.sheet_count = refs, len(refs)
        inp.sheet = c.cast(c.byref(refs[0]), c.POINTER(PTR))[0]
        inp.sheet_width, inp.sheet_height = refs[0].width, refs[0].height
    out, spec = Outputs(), Spec()
    preview = StepPreview(lib, engine, job) if job.get("preview_path") else None
    callback = type(progress)(preview.on_event) if preview else progress
    lib.tela_set_progress(engine, callback, None)
    try:
        if lib.tela_render(engine, c.byref(inp), c.byref(out)):
            raise RuntimeError(lib.tela_error(engine).decode("utf8", "replace"))
    finally:
        lib.tela_set_progress(engine, progress, None)
        if preview and preview.writer and preview.writer.is_alive():
            preview.writer.join(timeout=14)
    lib.tela_get_output_spec(engine, c.byref(spec))
    if (not out.frames or (out.width, out.height, out.frame_count) != (inp.width, inp.height, inp.frames)
            or not math.isclose(spec.fps, 24, abs_tol=.01)):
        raise RuntimeError(f"Tela H3 返回规格异常 {out.width}x{out.height} / {out.frame_count} / {spec.fps}")
    mux(job, out, spec.fps)
    return dict(steps=out.steps, peak_bytes=out.peak_bytes, cache_hit=out.is_cache_hit,
                encode_ms=out.encode_ms, sample_ms=out.sample_ms, decode_ms=out.decode_ms,
                restore_ms=out.restore_ms)


def notify(state, **fields):
    print("CANVAS_TELA " + json.dumps(dict(state=state, **fields)), flush=True)


def main():
    setup = json.loads(sys.stdin.buffer.readline())
    lib = load_engine(setup["dll"])
    options = [s.encode() for s in setup["options"]]
    engine = lib.tela_open((STR * len(options))(*options), len(options))
    if not engine:
        raise RuntimeError(lib.tela_error(None).decode("utf8", "replace"))
    try:
        lib.tela_set_progress(engine, progress, None)
        notify("ready")
        for line in sys.stdin.buffer:
            job = json.loads(line)
            if job is None:
                break
            notify("complete", task_id=job["task_id"], metrics=render(lib, engine, job))
    finally:
        lib.tela_close(engine)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        notify("error", reason=str(exc)[:900])
        sys.exit(1)
