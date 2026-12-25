#!/usr/bin/env python3
"""Remote FastAPI worker for Google Colab Pro (Linux GPU — L4 / A100) running Linux `tela` (H3 Ref2VA ONLY).

Designed to run standalone inside Google Colab Pro behind a Cloudflare Quick Tunnel
(`cloudflared tunnel --url http://127.0.0.1:7860`).

Environment variables:
  TELA_BIN         Path to Linux `tela` binary (auto-detected from PATH / ~/.local/bin / /usr/local/bin)
  TELA_MODELS_DIR  Models root containing diffusion_models/, text_encoders/, vae/, loras/ (default: /content/tela_models)
  TELA_CACHE_DIR   TELA_CACHE directory (default: /content/tela_cache)
  TELA_JOBS_DIR    Working directory for uploaded refs and rendered outputs (default: /content/tela_jobs)
  WORKER_TOKEN     Optional Bearer token; when set, all endpoints require `Authorization: Bearer <token>`
  MAX_KEEP_JOBS    Maximum completed/failed/cancelled job directories to keep on disk (default: 20)
"""
from __future__ import annotations

import hmac
import json
import math
import os
import queue
import re
import shutil
import signal
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse


DEFAULT_REF2VA_CHECKPOINT = "minimax_h3_ref2va_pruned_int8_convrot.safetensors"
DEFAULT_TEXT_ENCODER = "qwen3vl_32b_minimax_h3_int4.safetensors"
DEFAULT_VIDEO_VAE = "minimax_h3_video_vae_int8_convrot.safetensors"
DEFAULT_AUDIO_VAE = "minimax_h3_audio_vae_fp32.safetensors"

REQUIRED_REF2VA_SPECS: List[Tuple[str, str, str, str]] = [
    ("ref2va_checkpoint", "Ref2VA 主模型", "diffusion_models", "minimax_h3_ref2va"),
    ("text_encoder", "Qwen3-VL 32B 文本编码器", "text_encoders", "qwen3vl_32b_minimax_h3"),
    ("video_vae", "视频 VAE", "vae", "minimax_h3_video_vae"),
    ("audio_vae", "音频 VAE", "vae", "minimax_h3_audio_vae"),
]

ALLOWED_WEIGHT_EXTS = (".safetensors", ".gguf", ".pt", ".ckpt")
ALLOWED_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}


def now_ms() -> int:
    return int(time.time() * 1000)


def resolve_tela_bin() -> str:
    env_bin = str(os.getenv("TELA_BIN") or "").strip()
    candidates = [
        env_bin,
        shutil.which("tela") or "",
        str(Path.home() / ".local" / "bin" / "tela"),
        "/usr/local/bin/tela",
        "/content/tela/bin/tela",
    ]
    for cand in candidates:
        if cand and os.path.isfile(cand):
            return os.path.abspath(cand)
    return env_bin or "tela"


def resolve_tool_bin(name: str) -> str:
    found = shutil.which(name)
    return found or ""


def native_frames_for_seconds(seconds: float) -> int:
    """MiniMax H3 native frame count at 24 fps: 17 * ceil((24 * s - 5) / 17) + 5."""
    sec = max(1.0, min(20.0, float(seconds or 5.0)))
    raw = max(1, math.ceil(24.0 * sec - 5.0))
    return 17 * math.ceil(raw / 17.0) + 5


def round_multiple_32(value: int, minimum: int = 256, maximum: int = 1920) -> int:
    clamped = max(minimum, min(maximum, int(value)))
    return max(minimum, (clamped // 32) * 32)


def parse_size_pair(raw: str) -> Optional[Tuple[int, int]]:
    s = str(raw or "").strip().lower().replace("*", "x")
    m = re.fullmatch(r"(\d{3,4})\s*x\s*(\d{3,4})", s)
    if not m:
        return None
    return int(m.group(1)), int(m.group(2))


def parse_budget_mb(raw: str) -> Optional[int]:
    s = str(raw or "").strip().lower()
    if not s or s == "auto":
        return None
    m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(g|gb|gib|m|mb|mib)?", s)
    if not m:
        return None
    val = float(m.group(1))
    unit = m.group(2) or "gb"
    return int(round(val)) if unit.startswith("m") else int(round(val * 1024.0))


def detect_gpu_info() -> Dict[str, Any]:
    info: Dict[str, Any] = {
        "ok": False,
        "name": "",
        "vram_total_gb": 0.0,
        "vram_free_gb": 0.0,
        "driver_version": "",
    }
    try:
        res = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total,memory.free,driver_version",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            line = res.stdout.strip().splitlines()[0]
            parts = [p.strip() for p in line.split(",")]
            if len(parts) >= 4:
                total_mb = float(parts[1])
                free_mb = float(parts[2])
                info.update(
                    ok=True,
                    name=parts[0],
                    vram_total_gb=round(total_mb / 1024.0, 2),
                    vram_free_gb=round(free_mb / 1024.0, 2),
                    driver_version=parts[3],
                )
    except Exception:
        pass
    return info


def resolve_vram_budget(requested: str, free_gb: Optional[float]) -> str:
    """Resolve an optimal Tela `--vram-budget` string for L4 (24GB) / A100 (40GB / 80GB)."""
    req = str(requested or "auto").strip().lower()
    explicit_mb = parse_budget_mb(req)
    if explicit_mb is None:
        if free_gb is not None and free_gb > 0:
            # Leave ~1.2 GB headroom on Colab L4/A100 for CUDA context & VAE decoding
            budget_mb = max(8000, int(round((free_gb - 1.2) * 1024.0)))
            return f"{budget_mb}mb"
        return "20000mb"
    if free_gb is not None and free_gb > 0:
        safe_mb = max(4096, int(round((free_gb - 0.8) * 1024.0)))
        if explicit_mb > safe_mb:
            return f"{safe_mb}mb"
    return f"{explicit_mb}mb"


def retry_vram_budget_args(args: List[str], log_lines: List[str]) -> Optional[List[str]]:
    """Retry once with a slightly lower VRAM budget if Tela preflight reports OOM."""
    if "--vram-budget" not in args or not any(
        "[preflight]" in line.lower() and re.search(r"out of memory|\boom\b", line, re.I)
        for line in log_lines
        if line.lstrip().lower().startswith("tela:")
    ):
        return None
    idx = args.index("--vram-budget") + 1
    if idx >= len(args):
        return None
    budget_mb = parse_budget_mb(args[idx])
    if budget_mb is None or budget_mb <= 4096:
        return None
    retry_args = list(args)
    retry_args[idx] = f"{max(4096, budget_mb - 1024)}mb"
    return retry_args


def scan_ref2va_models(models_dir: str) -> Dict[str, Any]:
    root = str(models_dir or "").strip()
    result: Dict[str, Any] = {
        "models_dir": root,
        "exists": bool(root and os.path.isdir(root)),
        "diffusion_models": [],
        "text_encoders": [],
        "vae": [],
        "loras": [],
        "required_checks": [],
        "missing_required": [],
    }

    def collect(subdir: str, recursive: bool = False) -> List[Dict[str, Any]]:
        base = os.path.join(root, subdir)
        if not os.path.isdir(base):
            return []
        items: List[Dict[str, Any]] = []
        if recursive:
            for dirpath, _, filenames in os.walk(base):
                for fname in sorted(filenames):
                    if not fname.lower().endswith(ALLOWED_WEIGHT_EXTS):
                        continue
                    full = os.path.join(dirpath, fname)
                    rel = os.path.relpath(full, base).replace("\\", "/")
                    items.append({"value": rel, "name": fname, "size": os.path.getsize(full)})
        else:
            for fname in sorted(os.listdir(base)):
                if not fname.lower().endswith(ALLOWED_WEIGHT_EXTS):
                    continue
                full = os.path.join(base, fname)
                if os.path.isfile(full):
                    items.append({"value": fname, "name": fname, "size": os.path.getsize(full)})
        items.sort(key=lambda x: x["value"].lower())
        return items

    if result["exists"]:
        result["diffusion_models"] = collect("diffusion_models", recursive=False)
        result["text_encoders"] = collect("text_encoders", recursive=False)
        result["vae"] = collect("vae", recursive=False)
        result["loras"] = collect("loras", recursive=True)

    for key, label, subdir, prefix in REQUIRED_REF2VA_SPECS:
        pool = result.get(subdir) or []
        matched = next((item for item in pool if prefix in item["value"].lower()), None)
        ok = matched is not None
        result["required_checks"].append({
            "key": key,
            "label": label,
            "subdir": subdir,
            "expected_prefix": prefix,
            "ok": ok,
            "matched": matched["value"] if matched else "",
            "size": matched["size"] if matched else 0,
        })
        if not ok:
            result["missing_required"].append(f"{label}（{subdir}/{prefix}*.safetensors）")

    return result


def resolve_lora_path(models_dir: str, lora_value: str) -> str:
    raw = str(lora_value or "").strip()
    if not raw or raw.lower() == "none":
        return ""
    if os.path.isabs(raw):
        return raw
    cand_sub = os.path.join(models_dir, "loras", raw)
    if os.path.isfile(cand_sub):
        return cand_sub
    cand_root = os.path.join(models_dir, raw)
    if os.path.isfile(cand_root):
        return cand_root
    return cand_sub


def build_ref2va_render_args(
    *,
    tela_bin: str,
    models_dir: str,
    prompt_file: str,
    raw_output: str,
    width: int,
    height: int,
    frames: int,
    seed: int,
    audio_mode: str,
    ref_paths: List[str],
    options: Dict[str, Any],
    vram_budget: str,
) -> List[str]:
    checkpoint = str(options.get("checkpoint") or DEFAULT_REF2VA_CHECKPOINT).strip()
    text_encoder = str(options.get("text_encoder") or DEFAULT_TEXT_ENCODER).strip()
    spark = str(options.get("spark") or "on").strip().lower()
    if spark not in ("on", "off"):
        spark = "on"

    args: List[str] = [
        tela_bin,
        "render",
        "--models", models_dir,
        "--checkpoint", checkpoint,
    ]
    if text_encoder:
        args.extend(["--text-encoder", text_encoder])
    args.extend([
        "--quant", "dit=int8",
        "--vram-budget", vram_budget,
        "--spark", spark,
    ])

    lora_specs: List[str] = []
    for l_key, w_key, m_key in (("lora", "lora_weight", "lora_mode"), ("lora2", "lora2_weight", "lora2_mode")):
        lora_raw = str(options.get(l_key) or "").strip()
        if lora_raw and lora_raw.lower() != "none":
            lora_path = resolve_lora_path(models_dir, lora_raw)
            weight = str(options.get(w_key) or "1.0").strip()
            mode = str(options.get(m_key) or "fold").strip()
            lora_specs.append(f"{lora_path}:{weight}" + (f":{mode}" if mode else ""))
    if lora_specs:
        for spec in lora_specs:
            args.extend(["--lora", spec])
    else:
        args.extend(["--lora", "none"])

    sampler = str(options.get("sampler") or "euler").strip()
    if sampler:
        args.extend(["--sampler", sampler])
    if options.get("cfg") is not None and str(options.get("cfg")).strip() != "":
        args.extend(["--cfg", str(options.get("cfg"))])
    shift = str(options.get("shift") or "6/3").strip()
    if shift:
        args.extend(["--shift", shift])

    knots = str(options.get("knots") or "").strip()
    if knots:
        args.extend(["--knots", knots])
    else:
        steps = options.get("steps")
        try:
            step_int = int(steps) if steps not in (None, "") else 8
        except (TypeError, ValueError):
            step_int = 8
        args.extend(["--steps", str(max(1, min(60, step_int)))])

    ref_mod = str(options.get("ref_modifier") or "match").strip()
    for path in ref_paths[:8]:
        spec = f"{path}:{ref_mod}" if ref_mod and ref_mod.lower() != "none" else path
        args.extend(["--ref", spec])

    args.extend([
        "--size", f"{int(width)}x{int(height)}",
        "--frames", str(int(frames)),
        "--audio", "none" if str(audio_mode).lower() == "none" else "generate",
        "--seed", str(int(seed)),
        "--prompt", f"@{prompt_file}",
        "-o", raw_output,
    ])
    return args


def build_ffmpeg_export_args(
    ffmpeg_exe: str,
    raw_output: str,
    final_output: str,
    seconds: float,
    export_size: Optional[Tuple[int, int]] = None,
) -> List[str]:
    return [
        ffmpeg_exe,
        "-hide_banner",
        "-loglevel", "error",
        "-y",
        "-i", raw_output,
        "-t", f"{float(seconds):.3f}".rstrip("0").rstrip("."),
        "-map", "0:v:0",
        "-map", "0:a:0?",
        *(["-vf", f"crop={export_size[0]}:{export_size[1]}:exact=1,setsar=1"] if export_size else []),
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


def format_failure_summary(log_lines: List[str], rc: int) -> str:
    lines = [str(x or "").strip() for x in (log_lines or []) if str(x or "").strip()]
    lines = [line for line in lines if not line.lower().startswith("[worker]")]
    missing = next((line for line in reversed(lines) if "no tensor " in line.lower()), "")
    if missing:
        return f"Colab Tela 渲染失败（退出码 {rc}）：模型缺少所需张量。{missing[-280:]}"
    is_oom = bool(re.search(r"out[ _]of[ _]memory|\boom\b|insufficient (?:gpu memory|vram)|lower --vram-budget", "\n".join(lines), re.I))
    hint = "远程 GPU 显存不足，请降低 MP 分辨率或调整显存预算。" if is_oom else ""
    key_lines = [
        line for line in lines
        if re.search(r"^tela:|out of memory|cuda|error|failed|fatal|preflight|lower --vram-budget", line, re.I)
    ]
    detail = " | ".join(dict.fromkeys(key_lines[:3])) if key_lines else " | ".join(lines[-4:])
    return f"Colab Tela 渲染失败（退出码 {rc}）。{hint} {detail[:320]}".strip()


def _kill_process_group(proc: Optional[subprocess.Popen]) -> None:
    if not proc or proc.poll() is not None:
        return
    try:
        if os.name == "posix":
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            try:
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        else:
            proc.terminate()
            try:
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                proc.kill()
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


class ColabWorkerState:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._queue: "queue.Queue[str]" = queue.Queue()
        self._jobs: Dict[str, Dict[str, Any]] = {}
        self._active_procs: Dict[str, subprocess.Popen] = {}
        self._cancelled: set[str] = set()
        self._active_job_id: str = ""
        self._worker = threading.Thread(target=self._worker_loop, name="colab-tela-worker", daemon=True)
        self._worker.start()

    @property
    def models_dir(self) -> str:
        return os.path.abspath(str(os.getenv("TELA_MODELS_DIR") or "/content/tela_models"))

    @property
    def cache_dir(self) -> str:
        return os.path.abspath(str(os.getenv("TELA_CACHE_DIR") or "/content/tela_cache"))

    @property
    def jobs_dir(self) -> str:
        return os.path.abspath(str(os.getenv("TELA_JOBS_DIR") or "/content/tela_jobs"))

    @property
    def max_keep_jobs(self) -> int:
        try:
            return max(3, int(os.getenv("MAX_KEEP_JOBS") or "20"))
        except ValueError:
            return 20

    def health(self) -> Dict[str, Any]:
        tela_bin = resolve_tela_bin()
        ffmpeg_exe = resolve_tool_bin("ffmpeg")
        ffprobe_exe = resolve_tool_bin("ffprobe")
        gpu = detect_gpu_info()
        models = scan_ref2va_models(self.models_dir)
        tela_version = ""
        tela_ok = False
        issues: List[str] = []

        if tela_bin and os.path.isfile(tela_bin):
            try:
                ver = subprocess.run([tela_bin, "--version"], capture_output=True, text=True, errors="replace", timeout=10)
                if ver.returncode == 0:
                    tela_version = (ver.stdout or ver.stderr or "").strip().splitlines()[0]
                    tela_ok = True
                else:
                    issues.append(f"tela --version 退出码 {ver.returncode}")
            except Exception as exc:
                issues.append(f"无法执行 tela：{exc}")
        else:
            issues.append(f"未找到 Linux tela 二进制文件：{tela_bin}")

        if not gpu["ok"]:
            issues.append("未检测到 NVIDIA GPU（nvidia-smi 失败）")
        if not ffmpeg_exe:
            issues.append("未找到 ffmpeg")
        if not ffprobe_exe:
            issues.append("未找到 ffprobe")
        if not models["exists"]:
            issues.append(f"模型目录不存在：{self.models_dir}")
        elif models["missing_required"]:
            issues.append("缺少 H3 Ref2VA 必需权重：" + "、".join(models["missing_required"]))

        with self._lock:
            active = self._active_job_id
            qsize = self._queue.qsize()

        ready = tela_ok and bool(ffmpeg_exe) and bool(ffprobe_exe) and models["exists"] and not models["missing_required"]
        return {
            "ok": True,
            "ready": ready,
            "gpu": gpu["name"] or ("未检测到 GPU" if not gpu["ok"] else "NVIDIA GPU"),
            "vram_total_gb": gpu["vram_total_gb"],
            "vram_free_gb": gpu["vram_free_gb"],
            "driver_version": gpu["driver_version"],
            "tela_bin": tela_bin,
            "tela_version": tela_version,
            "ffmpeg_ok": bool(ffmpeg_exe),
            "ffprobe_ok": bool(ffprobe_exe),
            "models": models,
            "missing_required": models["missing_required"],
            "active_job_id": active,
            "queue_size": qsize,
            "issues": issues,
        }

    def enqueue_job(self, job: Dict[str, Any]) -> Dict[str, Any]:
        self._prune_old_jobs()
        with self._lock:
            self._jobs[job["job_id"]] = job
        self._queue.put(job["job_id"])
        return self.public_job(job)

    def get_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            job = self._jobs.get(job_id)
            return self.public_job(job) if job else None

    def get_job_video_path(self, job_id: str) -> Optional[str]:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job or job.get("status") != "succeeded":
                return None
            path = str(job.get("final_output") or "")
            return path if path and os.path.isfile(path) else None

    def cancel_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return None
            if job["status"] in ("succeeded", "failed", "cancelled"):
                return self.public_job(job)
            self._cancelled.add(job_id)
            proc = self._active_procs.get(job_id)
            if job["status"] == "queued":
                job["status"] = "cancelled"
                job["stage"] = "cancelled"
                job["error"] = "任务已取消。"
                job["finished_at"] = now_ms()
        if proc:
            _kill_process_group(proc)
        return self.get_job(job_id)

    def public_job(self, job: Dict[str, Any]) -> Dict[str, Any]:
        started = job.get("started_at") or job.get("created_at") or now_ms()
        ended = job.get("finished_at") or now_ms()
        elapsed = round(max(0.0, (ended - started) / 1000.0), 1)
        final_out = str(job.get("final_output") or "")
        return {
            "job_id": job["job_id"],
            "status": job["status"],
            "stage": job.get("stage") or job["status"],
            "elapsed_sec": elapsed,
            "width": job.get("width"),
            "height": job.get("height"),
            "duration": job.get("duration"),
            "frames": job.get("frames"),
            "seed": job.get("seed"),
            "ref_count": job.get("ref_count", 0),
            "probe": job.get("probe"),
            "error": job.get("error") or "",
            "log_tail": list(job.get("log_tail") or [])[-16:],
            "video_ready": bool(job["status"] == "succeeded" and final_out and os.path.isfile(final_out)),
        }

    def _prune_old_jobs(self) -> None:
        with self._lock:
            terminal = [
                j for j in self._jobs.values()
                if j.get("status") in ("succeeded", "failed", "cancelled")
            ]
            terminal.sort(key=lambda j: j.get("finished_at") or j.get("created_at") or 0)
            excess = len(terminal) - self.max_keep_jobs
            if excess <= 0:
                return
            for old in terminal[:excess]:
                jid = old["job_id"]
                job_dir = old.get("job_dir")
                if job_dir and os.path.isdir(job_dir):
                    shutil.rmtree(job_dir, ignore_errors=True)
                self._jobs.pop(jid, None)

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
                        job["error"] = f"Worker 异常：{exc}"
                        job["finished_at"] = now_ms()
            finally:
                with self._lock:
                    if self._active_job_id == job_id:
                        self._active_job_id = ""
                self._queue.task_done()

    def _mark_cancelled(self, job_id: str) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job:
                job["status"] = "cancelled"
                job["stage"] = "cancelled"
                job["error"] = "任务已取消。"
                job["finished_at"] = now_ms()

    def _execute_job(self, job_id: str) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job or job["status"] != "queued" or job_id in self._cancelled:
                return
            job["status"] = "running"
            job["stage"] = "loading"
            job["started_at"] = now_ms()
            self._active_job_id = job_id

        tela_bin = resolve_tela_bin()
        ffmpeg_exe = resolve_tool_bin("ffmpeg")
        ffprobe_exe = resolve_tool_bin("ffprobe")
        if not tela_bin or not os.path.isfile(tela_bin):
            raise RuntimeError(f"未找到 Linux tela 可执行文件：{tela_bin}")
        if not ffmpeg_exe or not ffprobe_exe:
            raise RuntimeError("Colab 环境缺少 ffmpeg 或 ffprobe，请重新运行安装单元格。")

        gpu = detect_gpu_info()
        vram_budget = resolve_vram_budget(
            str(job["options"].get("vram_budget") or "auto"),
            gpu["vram_free_gb"] if gpu["ok"] else None,
        )
        render_args = build_ref2va_render_args(
            tela_bin=tela_bin,
            models_dir=self.models_dir,
            prompt_file=job["prompt_file"],
            raw_output=job["raw_output"],
            width=job["width"],
            height=job["height"],
            frames=job["frames"],
            seed=job["seed"],
            audio_mode=job["audio"],
            ref_paths=job["ref_paths"],
            options=job["options"],
            vram_budget=vram_budget,
        )
        with self._lock:
            job["log_tail"] = [
                f"[worker] GPU={gpu.get('name') or 'unknown'} "
                f"free={gpu.get('vram_free_gb')}GB/{gpu.get('vram_total_gb')}GB "
                f"vram_budget={vram_budget} refs={len(job['ref_paths'])}"
            ]

        os.makedirs(self.cache_dir, exist_ok=True)
        env = os.environ.copy()
        env["TELA_CACHE"] = self.cache_dir

        popen_kwargs: Dict[str, Any] = {
            "cwd": job["job_dir"],
            "env": env,
            "stdout": subprocess.PIPE,
            "stderr": subprocess.STDOUT,
            "text": True,
            "encoding": "utf-8",
            "errors": "replace",
        }
        if os.name == "posix":
            popen_kwargs["start_new_session"] = True

        rc = -1
        with open(job["log_file"], "w", encoding="utf-8", buffering=1) as logf:
            for line in job["log_tail"]:
                logf.write(line + "\n")
            for attempt in range(2):
                if job_id in self._cancelled:
                    return self._mark_cancelled(job_id)
                proc = subprocess.Popen(render_args, **popen_kwargs)
                with self._lock:
                    self._active_procs[job_id] = proc
                if job_id in self._cancelled:
                    _kill_process_group(proc)
                assert proc.stdout is not None
                for raw_line in proc.stdout:
                    line = raw_line.rstrip("\r\n")
                    logf.write(line + "\n")
                    with self._lock:
                        job["log_tail"] = (job.get("log_tail") or [])[-39:] + [line]
                        job["stage"] = parse_stage_from_line(line, job.get("stage") or "loading")
                rc = proc.wait()
                with self._lock:
                    self._active_procs.pop(job_id, None)
                if rc == 0 or attempt or job_id in self._cancelled or os.path.isfile(job["raw_output"]):
                    break
                retry_args = retry_vram_budget_args(render_args, job.get("log_tail") or [])
                if retry_args is None:
                    break
                render_args = retry_args
                note = f"[worker] Tela preflight 显存不足，自动降预算至 {render_args[render_args.index('--vram-budget') + 1]} 重试一次。"
                logf.write(note + "\n")
                with self._lock:
                    job["log_tail"] = [note]
                    job["stage"] = "loading"

        if job_id in self._cancelled:
            return self._mark_cancelled(job_id)
        if rc != 0 or not os.path.isfile(job["raw_output"]):
            raise RuntimeError(format_failure_summary(job.get("log_tail") or [], rc))

        # FFmpeg trim & H.264/AAC faststart export
        with self._lock:
            job["stage"] = "exporting"
        export_size = tuple(job["export_size"]) if job.get("export_size") else None
        ff_args = build_ffmpeg_export_args(ffmpeg_exe, job["raw_output"], job["final_output"], job["duration"], export_size)
        ff_kwargs = {
            "cwd": job["job_dir"],
            "env": env,
            "stdout": subprocess.PIPE,
            "stderr": subprocess.PIPE,
            "text": True,
            "encoding": "utf-8",
            "errors": "replace",
        }
        if os.name == "posix":
            ff_kwargs["start_new_session"] = True
        ff_proc = subprocess.Popen(ff_args, **ff_kwargs)
        with self._lock:
            self._active_procs[job_id] = ff_proc
        if job_id in self._cancelled:
            _kill_process_group(ff_proc)
        _, ff_err = ff_proc.communicate()
        with self._lock:
            self._active_procs.pop(job_id, None)
        if job_id in self._cancelled:
            return self._mark_cancelled(job_id)
        if ff_proc.returncode != 0 or not os.path.isfile(job["final_output"]):
            raise RuntimeError(f"FFmpeg 导出失败（退出码 {ff_proc.returncode}）：{(ff_err or '').strip()[:240]}")

        # FFprobe verification
        with self._lock:
            job["stage"] = "probing"
        probe_res = subprocess.run(
            [
                ffprobe_exe, "-v", "error",
                "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,nb_frames,duration,channels,sample_rate",
                "-of", "json", job["final_output"],
            ],
            cwd=job["job_dir"],
            env=env,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=30,
        )
        if job_id in self._cancelled:
            return self._mark_cancelled(job_id)
        if probe_res.returncode != 0:
            raise RuntimeError(f"FFprobe 校验失败：{(probe_res.stderr or '').strip()[:240]}")
        probe_data = json.loads(probe_res.stdout or "{}")
        streams = probe_data.get("streams") or []
        v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
        if not v_stream or not int(v_stream.get("width") or 0) or not int(v_stream.get("height") or 0):
            raise RuntimeError("FFprobe 未检测到有效视频轨。")

        with self._lock:
            job["status"] = "succeeded"
            job["stage"] = "succeeded"
            job["probe"] = probe_data
            job["finished_at"] = now_ms()


STATE = ColabWorkerState()
app = FastAPI(title="Colab Pro Tela Ref2VA Worker", version="1.0.0")


def require_auth(authorization: Optional[str] = Header(default=None)) -> None:
    expected = str(os.getenv("WORKER_TOKEN") or "").strip()
    if not expected:
        return
    supplied = ""
    if authorization and authorization.lower().startswith("bearer "):
        supplied = authorization[7:].strip()
    if not supplied or not hmac.compare_digest(supplied, expected):
        raise HTTPException(status_code=401, detail="访问令牌 Token 不正确或缺失。")


@app.get("/health", dependencies=[Depends(require_auth)])
def health() -> Dict[str, Any]:
    return STATE.health()


@app.post("/jobs", dependencies=[Depends(require_auth)])
async def create_job(
    payload: str = Form(...),
    refs: Optional[List[UploadFile]] = File(default=None),
) -> Dict[str, Any]:
    try:
        data = json.loads(payload)
        if not isinstance(data, dict):
            raise ValueError("payload must be a JSON object")
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"任务参数 JSON 无效：{exc}") from exc

    prompt = str(data.get("prompt") or "").strip()
    if not prompt:
        raise HTTPException(status_code=400, detail="视频提示词不能为空。")

    uploaded_refs = list(refs or [])
    if len(uploaded_refs) > 8:
        raise HTTPException(status_code=400, detail="Tela H3 Ref2VA 最多支持 8 张参考图。")

    duration = max(1.0, min(15.0, float(data.get("duration") or 5.0)))
    width = round_multiple_32(int(data.get("width") or 720), minimum=256, maximum=1920)
    height = round_multiple_32(int(data.get("height") or 1280), minimum=256, maximum=1920)
    frames = int(data.get("frames") or native_frames_for_seconds(duration))
    raw_seed = data.get("seed")
    seed = int(raw_seed) if raw_seed not in (None, "") else (int(uuid.uuid4().hex[:8], 16) % 2147483647)
    audio_mode = "none" if str(data.get("audio") or "generate").lower() == "none" else "generate"

    export_size = None
    raw_export = data.get("export_size")
    if isinstance(raw_export, (list, tuple)) and len(raw_export) == 2:
        export_size = [int(raw_export[0]), int(raw_export[1])]
    elif isinstance(raw_export, str):
        parsed = parse_size_pair(raw_export)
        if parsed:
            export_size = [parsed[0], parsed[1]]

    options = data.get("options") if isinstance(data.get("options"), dict) else {}

    job_id = f"rj_{uuid.uuid4().hex[:14]}"
    job_dir = os.path.join(STATE.jobs_dir, f"{time.strftime('%Y%m%d-%H%M%S')}_{job_id}")
    refs_dir = os.path.join(job_dir, "refs")
    os.makedirs(refs_dir, exist_ok=True)

    ref_paths: List[str] = []
    for idx, upload in enumerate(uploaded_refs, 1):
        ext = os.path.splitext(str(upload.filename or "ref.png"))[1].lower()
        if ext not in ALLOWED_IMAGE_EXTS:
            ext = ".png"
        dst = os.path.join(refs_dir, f"ref_{idx:02d}{ext}")
        content = await upload.read()
        if not content:
            raise HTTPException(status_code=400, detail=f"参考图 {idx} 内容为空。")
        with open(dst, "wb") as f:
            f.write(content)
        ref_paths.append(dst)

    prompt_file = os.path.join(job_dir, "prompt.txt")
    with open(prompt_file, "w", encoding="utf-8", newline="\n") as f:
        f.write(prompt)

    raw_output = os.path.join(job_dir, "native.mp4")
    final_output = os.path.join(job_dir, f"final_{int(round(duration))}s.mp4")

    job = {
        "job_id": job_id,
        "status": "queued",
        "stage": "queued",
        "duration": duration,
        "width": width,
        "height": height,
        "frames": frames,
        "seed": seed,
        "audio": audio_mode,
        "export_size": export_size,
        "options": options,
        "ref_count": len(ref_paths),
        "ref_paths": ref_paths,
        "job_dir": job_dir,
        "prompt_file": prompt_file,
        "raw_output": raw_output,
        "final_output": final_output,
        "log_file": os.path.join(job_dir, "render.log"),
        "created_at": now_ms(),
        "started_at": 0,
        "finished_at": 0,
        "probe": None,
        "error": "",
        "log_tail": [],
    }
    return STATE.enqueue_job(job)


@app.get("/jobs/{job_id}", dependencies=[Depends(require_auth)])
def get_job(job_id: str) -> Dict[str, Any]:
    job = STATE.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="找不到对应的 Colab Tela 任务。")
    return job


@app.get("/jobs/{job_id}/video", dependencies=[Depends(require_auth)])
def download_job_video(job_id: str):
    path = STATE.get_job_video_path(job_id)
    if not path:
        raise HTTPException(status_code=404, detail="成片尚未就绪或已清理。")
    return FileResponse(path, media_type="video/mp4", filename=os.path.basename(path))


@app.post("/jobs/{job_id}/cancel", dependencies=[Depends(require_auth)])
def cancel_job(job_id: str) -> Dict[str, Any]:
    job = STATE.cancel_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="找不到对应的 Colab Tela 任务。")
    return job
