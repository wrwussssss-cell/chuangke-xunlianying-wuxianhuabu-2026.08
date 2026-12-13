"""Local Tela CLI v0.5.20 runner for Infinite Canvas short-drama video generation.

Runs native `tela.exe` directly as a subprocess on the local GPU host (e.g. RTX 4080 16GB),
reading weights in-place from an existing ComfyUI `models` directory with ComfyUI closed or open.
Supports both:
  - `tela-fl2va-turbo8`: Verified baseline FL2VA 8-step Turbo text-to-video + synchronized audio
  - `tela-ref2va-int8`: Experimental Ref2VA reference-image-to-video + synchronized audio (`--ref`)
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple


TELA_MODEL_FL2VA = "tela-fl2va-turbo8"
TELA_MODEL_REF2VA = "tela-ref2va-int8"
TELA_MODELS = [TELA_MODEL_FL2VA, TELA_MODEL_REF2VA]
TELA_MODEL_NAMES = {
    TELA_MODEL_FL2VA: "Tela FL2VA 8步 Turbo（已验证基线 · 文生视频+音频）",
    TELA_MODEL_REF2VA: "Tela Ref2VA 参考图模式（实验 · 支持段落参考图+音频）",
}

DEFAULT_TELA_EXE = ""
DEFAULT_MODELS_DIR = ""
DEFAULT_FFMPEG_BIN = ""

BASELINE_WEIGHTS: List[Tuple[str, str, str]] = [
    ("fl2va_checkpoint", "FL2VA 主模型", os.path.join("diffusion_models", "minimax_h3_fl2va_pruned_int8_convrot.safetensors")),
    ("text_encoder", "Qwen3-VL 32B 文本编码器 (W4A8)", os.path.join("text_encoders", "qwen3vl_32b_minimax_h3_int4.safetensors")),
    ("video_vae", "视频 VAE", os.path.join("vae", "minimax_h3_video_vae_int8_convrot.safetensors")),
    ("audio_vae", "音频 VAE", os.path.join("vae", "minimax_h3_audio_vae_fp32.safetensors")),
    ("fl2va_lora", "FL2VA Turbo 8 步 LoRA", os.path.join("loras", "minimax_h3", "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors")),
]

OPTIONAL_WEIGHTS: List[Tuple[str, str, str]] = [
    ("ref2va_checkpoint", "Ref2VA 主模型（参考图模式）", os.path.join("diffusion_models", "minimax_h3_ref2va_pruned_int8_convrot.safetensors")),
    ("latent_upscaler", "Latent 放大模型（可选）", os.path.join("latent_upscale_models", "minimax_h3_latent_upscaler_3d_fp16.safetensors")),
]

FL2VA_TURBO_KNOTS = "1.0,0.976744,0.947368,0.909091,0.857143,0.782609,0.666667,0.461538,0.0"

SIZE_TIERS: Dict[str, Dict[str, Tuple[int, int]]] = {
    "standard": {
        "16:9": (832, 480),
        "9:16": (480, 832),
        "1:1": (640, 640),
        "4:3": (768, 576),
        "3:4": (576, 768),
    },
    "hd": {
        "16:9": (1216, 672),
        "9:16": (672, 1216),
        "1:1": (896, 896),
        "4:3": (1024, 768),
        "3:4": (768, 1024),
    },
}


def now_ms() -> int:
    return int(time.time() * 1000)


def native_frames_for_seconds(seconds: float) -> int:
    """MiniMax H3 native frame count at 24 fps: 17 * ceil((24 * s - 5) / 17) + 5."""
    sec = max(1.0, min(20.0, float(seconds or 5.0)))
    raw = max(1, math.ceil(24.0 * sec - 5.0))
    return 17 * math.ceil(raw / 17.0) + 5


def round_multiple_32(value: int, minimum: int = 256, maximum: int = 1920) -> int:
    clamped = max(minimum, min(maximum, int(value)))
    return max(minimum, (clamped // 32) * 32)


def resolve_size(aspect_ratio: str = "9:16", size_tier: str = "standard", custom_size: str = "") -> Tuple[int, int]:
    custom = str(custom_size or "").strip().lower().replace("*", "x")
    m = re.fullmatch(r"(\d{3,4})\s*x\s*(\d{3,4})", custom)
    if size_tier == "custom" and m:
        return round_multiple_32(int(m.group(1))), round_multiple_32(int(m.group(2)))
    tier = SIZE_TIERS.get(str(size_tier or "standard").lower(), SIZE_TIERS["standard"])
    ratio = str(aspect_ratio or "9:16").strip()
    return tier.get(ratio, tier["9:16"])


def default_presets() -> Dict[str, Dict[str, Any]]:
    return {
        TELA_MODEL_FL2VA: {
            "id": TELA_MODEL_FL2VA,
            "name": TELA_MODEL_NAMES[TELA_MODEL_FL2VA],
            "mode": "fl2va",
            "checkpoint": "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
            "text_encoder": "qwen3vl_32b_minimax_h3_int4.safetensors",
            "quant": ["dit=int8", "text=w4a8", "vae-video-dec=int8"],
            "lora": os.path.join("loras", "minimax_h3", "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors"),
            "lora_weight": "1.0",
            "lora_mode": "fold",
            "sampler": "euler",
            "cfg": 1.0,
            "shift": "6/3",
            "knots": FL2VA_TURBO_KNOTS,
            "steps": None,
            "vram_budget": "13gb",
            "spark": "on",
            "audio": "generate",
            "size_tier": "standard",
            "custom_size": "",
            "ref_modifier": "match",
            "max_refs": 0,
        },
        TELA_MODEL_REF2VA: {
            "id": TELA_MODEL_REF2VA,
            "name": TELA_MODEL_NAMES[TELA_MODEL_REF2VA],
            "mode": "ref2va",
            "checkpoint": "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
            "text_encoder": "qwen3vl_32b_minimax_h3_int4.safetensors",
            "quant": ["dit=int8", "text=w4a8", "vae-video-dec=int8"],
            "lora": "",
            "lora_weight": "1.0",
            "lora_mode": "fold",
            "sampler": "euler",
            "cfg": 1.0,
            "shift": "6/3",
            "knots": "",
            "steps": 12,
            "vram_budget": "13gb",
            "spark": "on",
            "audio": "generate",
            "size_tier": "standard",
            "custom_size": "",
            "ref_modifier": "match",
            "max_refs": 8,
        },
    }


def _detect_first_existing(candidates: List[str], fallback: str) -> str:
    for item in candidates:
        if item and os.path.exists(item):
            return item
    return fallback


def default_config(runtime_dir: str) -> Dict[str, Any]:
    rt = os.path.abspath(runtime_dir)
    tela_from_path = shutil.which("tela") or shutil.which("tela.exe") or ""
    ffmpeg_from_path = shutil.which("ffmpeg") or shutil.which("ffmpeg.exe") or ""
    ffmpeg_dir_from_path = os.path.dirname(ffmpeg_from_path) if ffmpeg_from_path else ""
    return {
        "tela_exe": _detect_first_existing([DEFAULT_TELA_EXE, tela_from_path], DEFAULT_TELA_EXE),
        "models_dir": _detect_first_existing([DEFAULT_MODELS_DIR], DEFAULT_MODELS_DIR),
        "ffmpeg_bin": _detect_first_existing([DEFAULT_FFMPEG_BIN, ffmpeg_dir_from_path], DEFAULT_FFMPEG_BIN),
        "cache_dir": os.path.join(rt, "data", "tela-cache"),
        "output_dir": os.path.join(rt, "output", "tela-jobs"),
        "default_model": TELA_MODEL_FL2VA,
        "size_tier": "standard",
        "custom_size": "",
        "audio": "generate",
        "vram_budget": "13gb",
        "spark": "on",
        "presets": default_presets(),
    }


def _merge_config(base: Dict[str, Any], saved: Dict[str, Any]) -> Dict[str, Any]:
    merged = json.loads(json.dumps(base))
    for key in ("tela_exe", "models_dir", "ffmpeg_bin", "cache_dir", "output_dir",
                "default_model", "size_tier", "custom_size", "audio", "vram_budget", "spark"):
        if key in saved and saved[key] is not None:
            merged[key] = str(saved[key]).strip() if isinstance(saved[key], str) else saved[key]
    if merged["default_model"] not in TELA_MODELS:
        merged["default_model"] = TELA_MODEL_FL2VA
    if merged["size_tier"] not in {"standard", "hd", "custom"}:
        merged["size_tier"] = "standard"
    if merged["audio"] not in {"generate", "none"}:
        merged["audio"] = "generate"
    if isinstance(saved.get("presets"), dict):
        for pid, pdefault in merged["presets"].items():
            ov = saved["presets"].get(pid)
            if isinstance(ov, dict):
                for k, v in ov.items():
                    if k in pdefault and v is not None:
                        pdefault[k] = v
    return merged


def scan_models(models_dir: str) -> Dict[str, Any]:
    root = str(models_dir or "").strip()
    result: Dict[str, Any] = {
        "models_dir": root,
        "exists": bool(root and os.path.isdir(root)),
        "diffusion_models": [],
        "text_encoders": [],
        "vaes": [],
        "loras": [],
        "latent_upscale_models": [],
        "baseline_checks": [],
        "optional_checks": [],
        "warnings": [],
    }
    if not result["exists"]:
        for key, label, rel in BASELINE_WEIGHTS:
            result["baseline_checks"].append({"key": key, "label": label, "rel": rel, "path": os.path.join(root, rel) if root else rel, "ok": False, "size": 0})
        for key, label, rel in OPTIONAL_WEIGHTS:
            result["optional_checks"].append({"key": key, "label": label, "rel": rel, "path": os.path.join(root, rel) if root else rel, "ok": False, "size": 0})
        return result

    def collect(subdir: str, keep_subdir_prefix: bool = False) -> List[Dict[str, Any]]:
        base = os.path.join(root, subdir)
        if not os.path.isdir(base):
            return []
        found = []
        for dirpath, _, filenames in os.walk(base):
            for fname in sorted(filenames):
                if not fname.lower().endswith((".safetensors", ".gguf", ".pt", ".ckpt")):
                    continue
                full = os.path.join(dirpath, fname)
                rel_from_sub = os.path.relpath(full, base)
                rel_from_root = os.path.relpath(full, root)
                lower = fname.lower()
                warning = ""
                if subdir == "text_encoders":
                    if "convrot" in lower:
                        warning = "此文件为 ComfyUI convrot_w4a4 格式，RTX 4080 基线请用 qwen3vl_32b_minimax_h3_int4.safetensors"
                    elif "nvfp4" in lower:
                        warning = "此文件在 Tela 中需要 Blackwell 显卡，RTX 4080 请用 qwen3vl_32b_minimax_h3_int4.safetensors"
                found.append({
                    "name": fname,
                    "value": rel_from_root if keep_subdir_prefix else rel_from_sub,
                    "rel": rel_from_root,
                    "path": full,
                    "size": os.path.getsize(full),
                    "warning": warning,
                })
        found.sort(key=lambda x: x["value"].lower())
        return found

    result["diffusion_models"] = collect("diffusion_models", keep_subdir_prefix=False)
    result["text_encoders"] = collect("text_encoders", keep_subdir_prefix=False)
    result["vaes"] = collect("vae", keep_subdir_prefix=False)
    result["loras"] = collect("loras", keep_subdir_prefix=True)
    result["latent_upscale_models"] = collect("latent_upscale_models", keep_subdir_prefix=False)

    for key, label, rel in BASELINE_WEIGHTS:
        full = os.path.join(root, rel)
        ok = os.path.isfile(full)
        result["baseline_checks"].append({"key": key, "label": label, "rel": rel, "path": full, "ok": ok, "size": os.path.getsize(full) if ok else 0})
    for key, label, rel in OPTIONAL_WEIGHTS:
        full = os.path.join(root, rel)
        ok = os.path.isfile(full)
        result["optional_checks"].append({"key": key, "label": label, "rel": rel, "path": full, "ok": ok, "size": os.path.getsize(full) if ok else 0})
    return result


def _subprocess_env(cfg: Dict[str, Any], cache_dir: str) -> Dict[str, str]:
    env = os.environ.copy()
    ffmpeg_bin = str(cfg.get("ffmpeg_bin") or "").strip()
    if ffmpeg_bin:
        env["PATH"] = ffmpeg_bin + os.pathsep + env.get("PATH", "")
    if cache_dir:
        os.makedirs(cache_dir, exist_ok=True)
        env["TELA_CACHE"] = cache_dir
    return env


def _resolve_ffmpeg_exe(cfg: Dict[str, Any], tool: str) -> str:
    ffmpeg_bin = str(cfg.get("ffmpeg_bin") or "").strip()
    names = [f"{tool}.exe", tool] if sys.platform.startswith("win") else [tool, f"{tool}.exe"]
    if ffmpeg_bin:
        for name in names:
            cand = os.path.join(ffmpeg_bin, name)
            if os.path.isfile(cand):
                return cand
    found = shutil.which(tool) or shutil.which(f"{tool}.exe")
    if found:
        return found
    return os.path.join(ffmpeg_bin, names[0]) if ffmpeg_bin else names[0]


def _resolve_lora_path(models_dir: str, lora_value: str) -> str:
    raw = str(lora_value or "").strip()
    if not raw or raw.lower() == "none":
        return ""
    if os.path.isabs(raw):
        return raw
    cand = os.path.join(models_dir, raw)
    if os.path.isfile(cand):
        return cand
    cand2 = os.path.join(models_dir, "loras", raw)
    if os.path.isfile(cand2):
        return cand2
    return cand


def build_render_args(
    cfg: Dict[str, Any],
    preset: Dict[str, Any],
    *,
    prompt_file: str,
    raw_output: str,
    width: int,
    height: int,
    frames: int,
    seed: int,
    audio_mode: str,
    ref_paths: List[str],
) -> List[str]:
    tela_exe = str(cfg.get("tela_exe") or "").strip()
    models_dir = str(cfg.get("models_dir") or "").strip()
    checkpoint = str(preset.get("checkpoint") or "").strip()
    if not checkpoint:
        raise ValueError("必须显式指定 Tela 主模型（--checkpoint），不可留空。")
    text_encoder = str(preset.get("text_encoder") or "qwen3vl_32b_minimax_h3_int4.safetensors").strip()
    args: List[str] = [
        tela_exe,
        "render",
        "--models", models_dir,
        "--checkpoint", checkpoint,
    ]
    if text_encoder:
        args.extend(["--text-encoder", text_encoder])
    for q in preset.get("quant") or ["dit=int8", "text=w4a8", "vae-video-dec=int8"]:
        q_str = str(q or "").strip()
        if q_str:
            args.extend(["--quant", q_str])
    vram_budget = str(preset.get("vram_budget") or cfg.get("vram_budget") or "13gb").strip()
    if vram_budget:
        args.extend(["--vram-budget", vram_budget])
    spark = str(preset.get("spark") or cfg.get("spark") or "on").strip()
    if spark:
        args.extend(["--spark", spark])

    lora_raw = str(preset.get("lora") or "").strip()
    if lora_raw and lora_raw.lower() != "none":
        lora_path = _resolve_lora_path(models_dir, lora_raw)
        lora_weight = str(preset.get("lora_weight") or "1.0").strip()
        lora_mode = str(preset.get("lora_mode") or "fold").strip()
        lora_spec = f"{lora_path}:{lora_weight}" + (f":{lora_mode}" if lora_mode else "")
        args.extend(["--lora", lora_spec])
    else:
        args.extend(["--lora", "none"])

    sampler = str(preset.get("sampler") or "euler").strip()
    if sampler:
        args.extend(["--sampler", sampler])
    if preset.get("cfg") is not None and str(preset.get("cfg")).strip() != "":
        args.extend(["--cfg", str(preset.get("cfg"))])
    shift = str(preset.get("shift") or "").strip()
    if shift:
        args.extend(["--shift", shift])
    knots = str(preset.get("knots") or "").strip()
    if knots:
        args.extend(["--knots", knots])
    elif preset.get("steps"):
        args.extend(["--steps", str(int(preset["steps"]))])

    if preset.get("mode") == "ref2va" and ref_paths:
        ref_mod = str(preset.get("ref_modifier") or "match").strip()
        for path in ref_paths[:8]:
            spec = f"{path}:{ref_mod}" if ref_mod and ref_mod.lower() != "none" else path
            args.extend(["--ref", spec])

    args.extend([
        "--size", f"{width}x{height}",
        "--frames", str(int(frames)),
        "--audio", "none" if str(audio_mode).lower() == "none" else "generate",
        "--seed", str(int(seed)),
        "--prompt", f"@{prompt_file}",
        "-o", raw_output,
    ])
    return args


def build_ffmpeg_export_args(ffmpeg_exe: str, raw_output: str, final_output: str, seconds: float) -> List[str]:
    return [
        ffmpeg_exe,
        "-hide_banner",
        "-loglevel", "error",
        "-y",
        "-i", raw_output,
        "-t", f"{float(seconds):.3f}".rstrip("0").rstrip("."),
        "-map", "0:v:0",
        "-map", "0:a:0?",
        "-c:v", "libx264",
        "-preset", "fast",
        "-crf", "14",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-b:a", "192k",
        "-movflags", "+faststart",
        final_output,
    ]


def parse_stage_from_line(line: str, current: str) -> str:
    low = line.lower()
    if any(k in low for k in ("loading", "checkpoint", "text encoder", "text_encoder", "load ", "compiling", "initializing")):
        return "loading"
    if any(k in low for k in ("step ", "sampling", "denois", "it/s", "s/it", "dit")):
        return "sampling"
    if any(k in low for k in ("decod", "vae", "audio decode")):
        return "decoding"
    if any(k in low for k in ("mux", "encod", "writing", "ffmpeg")):
        return "exporting"
    return current


def _kill_process_tree(proc: Optional[subprocess.Popen]) -> None:
    if not proc or proc.poll() is not None:
        return
    try:
        if sys.platform.startswith("win"):
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=10,
                check=False,
            )
        else:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


class TelaRunner:
    """Single-GPU local Tela job manager with persistent config and FFprobe verification."""

    def __init__(self, runtime_dir: str, assets_output_dir: str, resolve_ref_path: Callable[[str], Optional[str]]):
        self.runtime_dir = os.path.abspath(runtime_dir)
        self.assets_output_dir = os.path.abspath(assets_output_dir)
        self.resolve_ref_path = resolve_ref_path
        self.config_path = os.path.join(self.runtime_dir, "data", "tela_config.json")
        self.jobs_path = os.path.join(self.runtime_dir, "data", "tela_jobs.json")
        self._lock = threading.RLock()
        self._queue: "queue.Queue[str]" = queue.Queue()
        self._jobs: Dict[str, Dict[str, Any]] = {}
        self._idempotency: Dict[str, str] = {}
        self._active_procs: Dict[str, subprocess.Popen] = {}
        self._cancelled: set[str] = set()
        self._load_jobs()
        self._worker = threading.Thread(target=self._worker_loop, name="tela-gpu-worker", daemon=True)
        self._worker.start()

    def load_config(self) -> Dict[str, Any]:
        base = default_config(self.runtime_dir)
        try:
            if os.path.isfile(self.config_path):
                with open(self.config_path, "r", encoding="utf-8") as f:
                    saved = json.load(f)
                if isinstance(saved, dict):
                    return _merge_config(base, saved)
        except Exception:
            pass
        return base

    def save_config(self, incoming: Dict[str, Any]) -> Dict[str, Any]:
        current = self.load_config()
        merged = _merge_config(current, incoming or {})
        os.makedirs(os.path.dirname(self.config_path), exist_ok=True)
        tmp = f"{self.config_path}.{uuid.uuid4().hex[:6]}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(merged, f, ensure_ascii=False, indent=2)
        os.replace(tmp, self.config_path)
        return merged

    def reset_config_to_baseline(self) -> Dict[str, Any]:
        cfg = self.load_config()
        cfg["presets"] = default_presets()
        cfg["default_model"] = TELA_MODEL_FL2VA
        cfg["size_tier"] = "standard"
        cfg["custom_size"] = ""
        cfg["audio"] = "generate"
        cfg["vram_budget"] = "13gb"
        cfg["spark"] = "on"
        return self.save_config(cfg)

    def _load_jobs(self) -> None:
        try:
            if os.path.isfile(self.jobs_path):
                with open(self.jobs_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict):
                    for jid, job in data.items():
                        if isinstance(job, dict):
                            if job.get("status") in ("queued", "running"):
                                job["status"] = "failed"
                                job["error"] = "画布服务已重启，原未完成的 Tela 任务已停止，请重新生成。"
                            self._jobs[jid] = job
                            key = str(job.get("idempotency_key") or "").strip()
                            if key:
                                self._idempotency[key] = jid
        except Exception:
            pass

    def _save_jobs(self) -> None:
        with self._lock:
            os.makedirs(os.path.dirname(self.jobs_path), exist_ok=True)
            trimmed = dict(list(self._jobs.items())[-120:])
            tmp = f"{self.jobs_path}.{uuid.uuid4().hex[:6]}.tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(trimmed, f, ensure_ascii=False, indent=2)
            os.replace(tmp, self.jobs_path)

    def doctor(self, override_cfg: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        cfg = _merge_config(self.load_config(), override_cfg or {}) if override_cfg else self.load_config()
        tela_exe = str(cfg.get("tela_exe") or "").strip()
        models_dir = str(cfg.get("models_dir") or "").strip()
        ffmpeg_exe = _resolve_ffmpeg_exe(cfg, "ffmpeg")
        ffprobe_exe = _resolve_ffmpeg_exe(cfg, "ffprobe")
        env = _subprocess_env(cfg, str(cfg.get("cache_dir") or ""))

        report: Dict[str, Any] = {
            "ok": False,
            "tela_exe": tela_exe,
            "tela_exists": bool(tela_exe and os.path.isfile(tela_exe)),
            "version": "",
            "doctor_json": None,
            "doctor_error": "",
            "ffmpeg_ok": bool(ffmpeg_exe and os.path.isfile(ffmpeg_exe)),
            "ffmpeg_path": ffmpeg_exe,
            "ffprobe_ok": bool(ffprobe_exe and os.path.isfile(ffprobe_exe)),
            "ffprobe_path": ffprobe_exe,
            "models": scan_models(models_dir),
            "issues": [],
        }
        if not report["tela_exists"]:
            report["issues"].append(f"未找到 Tela 可执行文件：{tela_exe or '未配置'}")
        if not report["ffmpeg_ok"]:
            report["issues"].append(f"未找到 ffmpeg：{ffmpeg_exe or '未配置'}")
        if not report["ffprobe_ok"]:
            report["issues"].append(f"未找到 ffprobe：{ffprobe_exe or '未配置'}")
        if not report["models"]["exists"]:
            report["issues"].append(f"未找到 ComfyUI 模型目录：{models_dir or '未配置'}")
        missing_baseline = [c["label"] for c in report["models"]["baseline_checks"] if not c["ok"]]
        if missing_baseline:
            report["issues"].append("缺少基线权重：" + "、".join(missing_baseline))

        if report["tela_exists"]:
            try:
                ver = subprocess.run([tela_exe, "--version"], env=env, capture_output=True, text=True, timeout=15)
                if ver.returncode == 0:
                    report["version"] = (ver.stdout or ver.stderr or "").strip()
                else:
                    report["issues"].append(f"tela --version 退出码 {ver.returncode}：{(ver.stderr or ver.stdout or '').strip()[:200]}")
            except Exception as exc:
                report["issues"].append(f"无法启动 tela --version：{exc}")

            if report["models"]["exists"]:
                try:
                    doc = subprocess.run(
                        [tela_exe, "doctor", "--json", "--models", models_dir],
                        env=env, capture_output=True, text=True, timeout=30,
                    )
                    raw_out = (doc.stdout or "").strip()
                    if raw_out:
                        try:
                            report["doctor_json"] = json.loads(raw_out)
                        except json.JSONDecodeError:
                            report["doctor_error"] = raw_out[:300]
                    if doc.returncode != 0:
                        report["doctor_error"] = (doc.stderr or raw_out or f"exit {doc.returncode}")[:300]
                        report["issues"].append(f"tela doctor 检查未通过：{report['doctor_error']}")
                except Exception as exc:
                    report["doctor_error"] = str(exc)
                    report["issues"].append(f"tela doctor 执行失败：{exc}")

        report["ok"] = (
            report["tela_exists"]
            and bool(report["version"])
            and report["ffmpeg_ok"]
            and report["ffprobe_ok"]
            and report["models"]["exists"]
            and not missing_baseline
            and not report["doctor_error"]
        )
        return report

    def submit_job(
        self,
        *,
        prompt: str,
        model: str = TELA_MODEL_FL2VA,
        duration: float = 5.0,
        aspect_ratio: str = "9:16",
        images: Optional[List[Dict[str, Any]]] = None,
        seed: Optional[int] = None,
        generate_audio: bool = True,
        idempotency_key: str = "",
        options: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        prompt_text = str(prompt or "").strip()
        if not prompt_text:
            raise ValueError("Tela 生成需要视频提示词。")

        idem = str(idempotency_key or "").strip()
        with self._lock:
            if idem and idem in self._idempotency:
                existing = self._jobs.get(self._idempotency[idem])
                if existing and existing.get("status") in ("queued", "running", "succeeded"):
                    return self._public_job(existing)

        cfg = self.load_config()
        model_id = model if model in TELA_MODELS else (cfg.get("default_model") or TELA_MODEL_FL2VA)
        preset = json.loads(json.dumps((cfg.get("presets") or default_presets()).get(model_id) or default_presets()[TELA_MODEL_FL2VA]))
        if isinstance(options, dict):
            for k in ("checkpoint", "text_encoder", "lora", "lora_weight", "lora_mode", "sampler",
                      "cfg", "shift", "knots", "steps", "vram_budget", "spark", "size_tier", "custom_size", "ref_modifier"):
                if options.get(k) not in (None, ""):
                    preset[k] = options[k]

        tela_exe = str(cfg.get("tela_exe") or "").strip()
        models_dir = str(cfg.get("models_dir") or "").strip()
        ffmpeg_exe = _resolve_ffmpeg_exe(cfg, "ffmpeg")
        ffprobe_exe = _resolve_ffmpeg_exe(cfg, "ffprobe")
        if not tela_exe or not os.path.isfile(tela_exe):
            raise FileNotFoundError(f"未找到本机 Tela 程序：{tela_exe or '未配置'}。请在「生成线路 → 本机 Tela」配置正确路径并诊断。")
        if not models_dir or not os.path.isdir(models_dir):
            raise FileNotFoundError(f"未找到 ComfyUI 模型目录：{models_dir or '未配置'}。请在「生成线路 → 本机 Tela」配置模型根目录。")
        if not ffmpeg_exe or not os.path.isfile(ffmpeg_exe):
            raise FileNotFoundError(f"未找到 FFmpeg：{ffmpeg_exe or '未配置'}。请配置 FFmpeg bin 目录。")
        if not ffprobe_exe or not os.path.isfile(ffprobe_exe):
            raise FileNotFoundError(f"未找到 FFprobe：{ffprobe_exe or '未配置'}。请配置 FFmpeg bin 目录。")

        ref_paths: List[str] = []
        if preset.get("mode") == "ref2va" and images:
            for idx, ref in enumerate(images[:8], 1):
                url = ref.get("url", "") if isinstance(ref, dict) else str(ref or "")
                resolved = self.resolve_ref_path(url)
                if not resolved or not os.path.isfile(resolved):
                    raise FileNotFoundError(f"Tela Ref2VA 参考图 {idx} 本地文件不可用：{url}")
                ref_paths.append(os.path.abspath(resolved))

        sec = max(1.0, min(15.0, float(duration or 5.0)))
        size_tier = str((options or {}).get("size_tier") or cfg.get("size_tier") or preset.get("size_tier") or "standard")
        custom_size = str((options or {}).get("custom_size") or cfg.get("custom_size") or preset.get("custom_size") or "")
        width, height = resolve_size(aspect_ratio, size_tier, custom_size)
        frames = native_frames_for_seconds(sec)
        final_seed = int(seed) if seed is not None and str(seed).strip() != "" else (int(uuid.uuid4().hex[:8], 16) % 2147483647)
        audio_pref = str((options or {}).get("audio") or cfg.get("audio") or "generate").lower()
        audio_mode = "none" if (not generate_audio or audio_pref == "none") else "generate"

        job_id = f"tela_{uuid.uuid4().hex[:16]}"
        stamp = time.strftime("%Y%m%d-%H%M%S")
        output_root = os.path.abspath(str(cfg.get("output_dir") or os.path.join(self.runtime_dir, "output", "tela-jobs")))
        job_dir = os.path.join(output_root, f"{stamp}_{job_id}")
        os.makedirs(job_dir, exist_ok=True)
        prompt_file = os.path.join(job_dir, "prompt.txt")
        with open(prompt_file, "w", encoding="utf-8", newline="\n") as f:
            f.write(prompt_text)

        raw_output = os.path.join(job_dir, "native.mp4")
        final_output = os.path.join(job_dir, f"final_{int(round(sec))}s.mp4")
        render_args = build_render_args(
            cfg, preset,
            prompt_file=prompt_file,
            raw_output=raw_output,
            width=width,
            height=height,
            frames=frames,
            seed=final_seed,
            audio_mode=audio_mode,
            ref_paths=ref_paths,
        )

        job = {
            "task_id": job_id,
            "status": "queued",
            "stage": "queued",
            "model": model_id,
            "mode": preset.get("mode", "fl2va"),
            "duration": sec,
            "frames": frames,
            "width": width,
            "height": height,
            "aspect_ratio": aspect_ratio,
            "seed": final_seed,
            "audio": audio_mode,
            "ref_count": len(ref_paths),
            "job_dir": job_dir,
            "prompt_file": prompt_file,
            "raw_output": raw_output,
            "final_output": final_output,
            "log_file": os.path.join(job_dir, "render.log"),
            "render_args": render_args,
            "idempotency_key": idem,
            "created_at": now_ms(),
            "started_at": 0,
            "finished_at": 0,
            "video_url": "",
            "probe": None,
            "error": "",
            "log_tail": [],
        }
        with open(os.path.join(job_dir, "params.json"), "w", encoding="utf-8") as f:
            json.dump({k: v for k, v in job.items() if k != "log_tail"}, f, ensure_ascii=False, indent=2)

        with self._lock:
            self._jobs[job_id] = job
            if idem:
                self._idempotency[idem] = job_id
        self._save_jobs()
        self._queue.put(job_id)
        return self._public_job(job)

    def get_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            job = self._jobs.get(job_id)
            return self._public_job(job) if job else None

    def cancel_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return None
            if job["status"] in ("succeeded", "failed", "cancelled"):
                return self._public_job(job)
            self._cancelled.add(job_id)
            proc = self._active_procs.get(job_id)
            if job["status"] == "queued":
                job["status"] = "cancelled"
                job["stage"] = "cancelled"
                job["error"] = "任务已手动取消。"
                job["finished_at"] = now_ms()
        if proc:
            _kill_process_tree(proc)
        self._save_jobs()
        return self.get_job(job_id)

    def _public_job(self, job: Dict[str, Any]) -> Dict[str, Any]:
        started = job.get("started_at") or job.get("created_at") or now_ms()
        ended = job.get("finished_at") or now_ms()
        elapsed_sec = round(max(0.0, (ended - started) / 1000.0), 1)
        stage_labels = {
            "queued": "排队等待本地 GPU",
            "loading": "加载模型权重",
            "sampling": "Tela 采样生成中",
            "decoding": "视频/音频 VAE 解码",
            "exporting": "FFmpeg 裁切与封装",
            "probing": "FFprobe 成片校验",
            "succeeded": "已完成",
            "failed": "失败",
            "cancelled": "已取消",
        }
        payload: Dict[str, Any] = {
            "task_id": job["task_id"],
            "status": job["status"],
            "stage": job.get("stage") or job["status"],
            "model": job.get("model"),
            "mode": job.get("mode"),
            "width": job.get("width"),
            "height": job.get("height"),
            "duration": job.get("duration"),
            "frames": job.get("frames"),
            "elapsed_sec": elapsed_sec,
            "job_dir": job.get("job_dir"),
            "error": job.get("error") or "",
            "log_tail": list(job.get("log_tail") or [])[-12:],
            "probe": job.get("probe"),
            "progress": {
                "stage": job.get("stage") or job["status"],
                "label": stage_labels.get(job.get("stage") or job["status"], job["status"]),
                "elapsedSec": elapsed_sec,
            },
        }
        if job["status"] == "succeeded" and job.get("video_url"):
            payload["result"] = {"videos": [job["video_url"]]}
        return payload

    def _worker_loop(self) -> None:
        while True:
            job_id = self._queue.get()
            try:
                self._execute_job(job_id)
            except Exception as exc:
                with self._lock:
                    job = self._jobs.get(job_id)
                    if job and job["status"] not in ("succeeded", "cancelled"):
                        job["status"] = "failed"
                        job["stage"] = "failed"
                        job["error"] = f"Tela 任务异常：{exc}"
                        job["finished_at"] = now_ms()
                self._save_jobs()
            finally:
                self._queue.task_done()

    def _execute_job(self, job_id: str) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job or job["status"] != "queued" or job_id in self._cancelled:
                return
            job["status"] = "running"
            job["stage"] = "loading"
            job["started_at"] = now_ms()
        self._save_jobs()

        cfg = self.load_config()
        cache_dir = os.path.abspath(str(cfg.get("cache_dir") or os.path.join(self.runtime_dir, "data", "tela-cache")))
        env = _subprocess_env(cfg, cache_dir)
        ffmpeg_exe = _resolve_ffmpeg_exe(cfg, "ffmpeg")
        ffprobe_exe = _resolve_ffmpeg_exe(cfg, "ffprobe")

        proc: Optional[subprocess.Popen] = None
        try:
            with open(job["log_file"], "w", encoding="utf-8") as logf:
                proc = subprocess.Popen(
                    job["render_args"],
                    cwd=job["job_dir"],
                    env=env,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                )
                with self._lock:
                    self._active_procs[job_id] = proc
                assert proc.stdout is not None
                for raw_line in proc.stdout:
                    line = raw_line.rstrip("\r\n")
                    logf.write(line + "\n")
                    logf.flush()
                    with self._lock:
                        job["log_tail"] = (job.get("log_tail") or [])[-39:] + [line]
                        job["stage"] = parse_stage_from_line(line, job.get("stage") or "loading")
                rc = proc.wait()
            with self._lock:
                self._active_procs.pop(job_id, None)
            if job_id in self._cancelled:
                self._mark_cancelled(job_id)
                return
            if rc != 0 or not os.path.isfile(job["raw_output"]):
                tail = " | ".join((job.get("log_tail") or [])[-5:])
                hint = "显存不足（可调低分辨率或显存预算）" if re.search(r"out of memory|cuda.*oom|oom", tail, re.I) else ""
                raise RuntimeError(f"Tela 渲染失败（退出码 {rc}）。{hint} {tail[:260]}".strip())

            # FFmpeg trim & H.264/AAC faststart export
            with self._lock:
                job["stage"] = "exporting"
            ff_args = build_ffmpeg_export_args(ffmpeg_exe, job["raw_output"], job["final_output"], job["duration"])
            ff_proc = subprocess.Popen(
                ff_args, cwd=job["job_dir"], env=env,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding="utf-8", errors="replace",
            )
            with self._lock:
                self._active_procs[job_id] = ff_proc
            _, ff_err = ff_proc.communicate()
            with self._lock:
                self._active_procs.pop(job_id, None)
            if job_id in self._cancelled:
                self._mark_cancelled(job_id)
                return
            if ff_proc.returncode != 0 or not os.path.isfile(job["final_output"]):
                raise RuntimeError(f"FFmpeg 导出失败（退出码 {ff_proc.returncode}）：{(ff_err or '').strip()[:240]}")

            # FFprobe verification
            with self._lock:
                job["stage"] = "probing"
            probe_args = [
                ffprobe_exe, "-v", "error",
                "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,nb_frames,duration,channels,sample_rate",
                "-of", "json", job["final_output"],
            ]
            probe_res = subprocess.run(probe_args, cwd=job["job_dir"], env=env, capture_output=True, text=True, timeout=30)
            if probe_res.returncode != 0:
                raise RuntimeError(f"FFprobe 校验失败：{(probe_res.stderr or '').strip()[:240]}")
            probe_data = json.loads(probe_res.stdout or "{}")
            streams = probe_data.get("streams") or []
            v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
            if not v_stream or not int(v_stream.get("width") or 0) or not int(v_stream.get("height") or 0):
                raise RuntimeError("FFprobe 未检测到有效视频轨，拒绝标记完成。")

            # Copy verified MP4 into Canvas assets/output for static serving & delivery
            os.makedirs(self.assets_output_dir, exist_ok=True)
            stable_hash = hashlib.sha256(job_id.encode("utf-8")).hexdigest()[:24]
            published_name = f"tela_video_{stable_hash}.mp4"
            published_path = os.path.join(self.assets_output_dir, published_name)
            shutil.copy2(job["final_output"], published_path)
            video_url = f"/assets/output/{published_name}"

            with self._lock:
                job["status"] = "succeeded"
                job["stage"] = "succeeded"
                job["video_url"] = video_url
                job["probe"] = probe_data
                job["finished_at"] = now_ms()
            self._save_jobs()
        except Exception as exc:
            with self._lock:
                self._active_procs.pop(job_id, None)
            if job_id in self._cancelled:
                self._mark_cancelled(job_id)
                return
            with self._lock:
                job["status"] = "failed"
                job["stage"] = "failed"
                job["error"] = str(exc)
                job["finished_at"] = now_ms()
            self._save_jobs()

    def _mark_cancelled(self, job_id: str) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job:
                job["status"] = "cancelled"
                job["stage"] = "cancelled"
                job["error"] = "任务已手动取消。"
                job["finished_at"] = now_ms()
        self._save_jobs()
