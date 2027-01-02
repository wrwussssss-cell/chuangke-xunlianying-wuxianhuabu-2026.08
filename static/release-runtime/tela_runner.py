"""Local Tela CLI runner for Infinite Canvas short-drama video generation.

Runs native `tela.exe` directly as a subprocess on the local GPU host (e.g. RTX 4080 16GB),
reading weights directly from the configured Tela model root without a ComfyUI server.
Supports both:
  - `tela-fl2va-turbo8`: Verified baseline FL2VA 8-step Turbo text-to-video + synchronized audio
  - `tela-ref2va-int8`: Experimental Ref2VA reference-image-to-video + synchronized audio (`--ref`)
"""
from __future__ import annotations

from functools import lru_cache
import hashlib
import json
import math
import os
import queue
import re
import shutil
import subprocess
import tempfile
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
from pathlib import Path
from typing import Any, Callable, ContextManager, Dict, List, Optional, Tuple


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

_TELA_INSTALL_LOCK = threading.Lock()
_TELA_LATEST = "https://api.github.com/repos/sfumato-ai/tela/releases/latest"
_TELA_RELEASES = "https://github.com/sfumato-ai/tela/releases"
_TELA_VERSION = r"(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})"
_TELA_MAX_BYTES = 2 * 1024**3


class TelaUpdateBusy(ValueError):
    pass


def _github_open(url: str, timeout: int):
    request = urllib.request.Request(url, headers={"User-Agent": "Infinite-Canvas-Tela"})
    try:
        response = urllib.request.urlopen(request, timeout=timeout)
    except urllib.error.HTTPError as exc:
        if exc.code in (403, 429):
            raise ValueError("GitHub 拒绝请求或触发访问限制，请稍后重试。") from exc
        raise ValueError(f"GitHub 返回 HTTP {exc.code}，请稍后重试。") from exc
    final = urllib.parse.urlsplit(response.geturl())
    if final.scheme != "https" or final.hostname not in {
        "github.com", "api.github.com", "release-assets.githubusercontent.com",
        "objects.githubusercontent.com", "github-releases.githubusercontent.com",
    }:
        response.close()
        raise ValueError("GitHub 下载地址异常，已取消。")
    return response


def _windows_variant() -> str:
    if sys.platform != "win32":
        raise ValueError("Tela 自动更新支持 Windows NVIDIA 电脑。")
    gpu = subprocess.run(["nvidia-smi"], capture_output=True, text=True, errors="replace",
                         timeout=8, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    reported = re.search(r"CUDA (?:UMD )?Version:\s*(\d+)\.(\d+)", gpu.stdout)
    if gpu.returncode or not reported or tuple(map(int, reported.groups())) < (12, 8):
        raise ValueError("需要 NVIDIA GPU 以及支持 CUDA 12.8 或更高版本的驱动。")
    return "cu134" if int(reported[1]) >= 13 else "cu128"


def _latest_windows_release() -> Dict[str, Any]:
    variant = _windows_variant()
    with _github_open(_TELA_LATEST, 15) as response:
        raw = response.read(2**20 + 1)
    if len(raw) > 2**20:
        raise ValueError("GitHub 版本信息过大。")
    try:
        release = json.loads(raw)
    except (ValueError, UnicodeError) as exc:
        raise ValueError("无法解析 GitHub 版本信息。") from exc
    if not isinstance(release, dict) or release.get("draft") is not False or release.get("prerelease") is not False:
        raise ValueError("未找到 Tela 正式版。")
    tag = str(release.get("tag_name", ""))
    if not re.fullmatch("v" + _TELA_VERSION, tag) or release.get("html_url") != f"{_TELA_RELEASES}/tag/{tag}":
        raise ValueError("Tela 正式版标签或来源无效。")
    name = f"tela-windows-x86_64-{variant}.zip"
    assets = release.get("assets")
    matches = [a for a in assets if isinstance(a, dict) and a.get("name") == name] if isinstance(assets, list) else []
    if len(matches) != 1 or matches[0].get("state") != "uploaded" or (
            matches[0].get("browser_download_url") != f"{_TELA_RELEASES}/download/{tag}/{name}"):
        raise ValueError(f"正式版没有可验证的 Windows {variant} 安装包。")
    size = matches[0].get("size")
    digest = str(matches[0].get("digest") or "")
    if type(size) is not int or not 0 < size <= _TELA_MAX_BYTES or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
        raise ValueError("GitHub 安装包大小或 SHA-256 信息无效，已取消。")
    return {"version": tag[1:], "variant": variant, "size": size, "sha256": digest[7:]}


def _installed_version(exe: Path) -> str:
    if not exe.is_file():
        return ""
    if exe.name.lower() != "tela.exe":
        raise ValueError("请先在路径设置中确认 Tela 可执行文件。")
    check = subprocess.run([str(exe.resolve()), "--version"], capture_output=True,
                           encoding="utf-8", errors="replace", timeout=15, check=True,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    found = re.search(r"\btela\s+v?(" + _TELA_VERSION + r")(?=$|[\s(])", check.stdout + check.stderr, re.I)
    if not found:
        raise ValueError("无法识别 Tela 版本，已保留原路径。")
    return found[1]


@lru_cache(maxsize=8)
def _supports_preview(exe: Path, modified: int) -> bool:
    # Recheck only when this executable changes, never start a second CLI per batch clip.
    version = _installed_version(exe)
    return bool(version) and tuple(map(int, version.split("."))) >= (0, 6, 4)


def _download_windows_release(release: Dict[str, Any], folder: Path, progress: Callable[[int], None]) -> Path:
    name = f"tela-windows-x86_64-{release['variant']}.zip"
    url = f"{_TELA_RELEASES}/download/v{release['version']}/{name}"
    archive = folder / name
    checksum = hashlib.sha256()
    received = 0
    with _github_open(url, 60) as response, archive.open("xb") as output:
        while chunk := response.read(1024 * 1024):
            received += len(chunk)
            if received > release["size"]:
                raise ValueError("Tela 安装包大小异常。")
            output.write(chunk)
            checksum.update(chunk)
            progress(received)
    if received != release["size"] or checksum.hexdigest() != release["sha256"]:
        raise ValueError("Tela 安装包大小或 SHA-256 校验失败。")
    extracted = folder / "release"
    with zipfile.ZipFile(archive) as zipped:
        total = sum(item.file_size for item in zipped.infolist())
        if total > min(8 * 1024**3, shutil.disk_usage(folder).free):
            raise ValueError("安装包解压大小异常或磁盘剩余空间不足。")
        for item in zipped.infolist():
            parts = item.filename.replace("\\", "/").rstrip("/").split("/")
            if (any(p in ("", ".", "..") or ":" in p or p.endswith((" ", ".")) for p in parts)
                    or item.filename.startswith(("/", "\\")) or item.external_attr >> 28 == 10):
                raise ValueError("Tela 安装包目录异常。")
        zipped.extractall(extracted)
    if not (extracted / "bin" / "tela.dll").is_file() or _installed_version(extracted / "bin" / "tela.exe") != release["version"]:
        raise ValueError("解压后的 Tela 程序与正式版不一致。")
    return extracted


_TELA_OWNED_DIR = re.compile(r"v" + _TELA_VERSION + r"-cu\d{3}(?:-[0-9a-f]{8})?")
_TELA_MANIFEST = ".canvas-tela-files.json"


def _package_files(folder: Path) -> Dict[str, str]:
    """Only regular files under the actual directory, never junctions or symlinks."""
    result = {}
    def fail(exc):
        raise exc

    for parent, dirs, files in os.walk(folder, onerror=fail):
        for name in dirs + files:
            item = Path(parent, name)
            if item.is_symlink() or getattr(item.lstat(), "st_file_attributes", 0) & 1024:
                raise ValueError("Tela 安装目录有链接，已跳过清理。")
        for name in files:
            item = Path(parent, name)
            key = item.relative_to(folder).as_posix()
            if key != _TELA_MANIFEST:
                digest = hashlib.sha256()
                with item.open("rb") as fp:
                    while buf := fp.read(1024 * 1024):
                        digest.update(buf)
                result[key] = digest.hexdigest()
    return result


def _mark_install(folder: Path) -> None:
    with (folder / _TELA_MANIFEST).open("x", encoding="utf8") as fp:
        json.dump(_package_files(folder), fp)


def _clean_previous(root: Path, old_exe: str, new_folder: Path) -> str:
    """Only the previous verified Canvas install. Failure cannot undo a working update."""
    if not old_exe:
        return ""
    try:
        old = Path(old_exe).absolute()
        folder = old.parent.parent
        if (not _TELA_OWNED_DIR.fullmatch(folder.name) or old != folder / "bin/tela.exe"
                or folder.parent != root.absolute() or folder == new_folder.absolute()
                or root.resolve() != root.absolute() or folder.resolve() != folder
                or new_folder.resolve().parent != root.resolve() or new_folder.resolve() == folder):
            return "旧路径不属于画布独立安装目录，未清理。"
        marker = folder / _TELA_MANIFEST
        if not marker.is_file() or marker.is_symlink():
            return "旧版缺少安装清单，已保留。"
        actual = _package_files(folder)
        if ("bin/tela.exe" not in actual or "bin/tela.dll" not in actual
                or actual != json.loads(marker.read_text("utf8"))):
            return "旧目录包含额外或改动过的文件，已保留。"
        # Unlink only the verified files. Never recursively remove an arbitrary directory.
        for name in actual:
            (folder / name).unlink()
        marker.unlink()
        for parent, _, _ in os.walk(folder, topdown=False):
            Path(parent).rmdir()
        return "旧版 " + folder.name + " 已清理。"
    except (OSError, ValueError):
        return "旧版清理未完成，请检查是否有文件被占用。"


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


def _auto_text_quant(values: Any = None) -> List[str]:
    """The selected encoder file controls the H3 text precision, including old saved presets."""
    if not isinstance(values, (list, tuple)) or not values:
        return ["dit=int8", "text=auto", "vae-video-dec=int8"]
    result = []
    for raw in values:
        part = str(raw or "").strip()
        if part.partition("=")[0].strip().lower() == "text":
            if "text=auto" not in result:
                result.append("text=auto")
        elif part:
            result.append(part)
    if "text=auto" not in result:
        result.append("text=auto")
    return result


def default_presets() -> Dict[str, Dict[str, Any]]:
    return {
        TELA_MODEL_FL2VA: {
            "id": TELA_MODEL_FL2VA,
            "name": TELA_MODEL_NAMES[TELA_MODEL_FL2VA],
            "mode": "fl2va",
            "checkpoint": "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
            "text_encoder": "qwen3vl_32b_minimax_h3_int4.safetensors",
            "quant": _auto_text_quant(),
            "lora": os.path.join("loras", "minimax_h3", "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors"),
            "lora_weight": "1.0",
            "lora_mode": "fold",
            "lora_stage": {"mode": "all"},
            "lora2": "",
            "lora2_weight": "0.4",
            "lora2_mode": "fold",
            "lora2_stage": {"mode": "all"},
            "sampler": "euler",
            "cfg": 1.0,
            "shift": "6/3",
            "knots": FL2VA_TURBO_KNOTS,
            "steps": None,
            "vram_budget": "14500mb",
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
            "quant": _auto_text_quant(),
            "lora": "",
            "lora_weight": "1.0",
            "lora_mode": "fold",
            "lora_stage": {"mode": "all"},
            "lora2": "",
            "lora2_weight": "0.4",
            "lora2_mode": "fold",
            "lora2_stage": {"mode": "all"},
            "sampler": "euler",
            "cfg": 1.0,
            "shift": "6/3",
            "knots": "",
            "steps": 12,
            "vram_budget": "14500mb",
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
    bundled_tela = os.path.join(rt, "tools", "tela", "bin", "tela.exe" if sys.platform.startswith("win") else "tela")
    if sys.platform == "win32" and not os.path.isfile(bundled_tela):
        root = Path(rt, "tools", "tela")
        installs = [p for p in root.glob("v*-cu*") if _TELA_OWNED_DIR.fullmatch(p.name)
                    and (p / _TELA_MANIFEST).is_file() and (p / "bin/tela.exe").is_file()]
        if installs:
            bundled_tela = str(max(installs, key=lambda p: (p / _TELA_MANIFEST).stat().st_mtime_ns) / "bin/tela.exe")
    bundled_ffmpeg_bin = os.path.join(rt, "tools", "ffmpeg", "bin")
    tela_from_path = shutil.which("tela") or shutil.which("tela.exe") or ""
    ffmpeg_from_path = shutil.which("ffmpeg") or shutil.which("ffmpeg.exe") or ""
    ffmpeg_dir_from_path = os.path.dirname(ffmpeg_from_path) if ffmpeg_from_path else ""
    return {
        "tela_exe": _detect_first_existing([bundled_tela, DEFAULT_TELA_EXE, tela_from_path], bundled_tela if os.path.isfile(bundled_tela) else DEFAULT_TELA_EXE),
        "models_dir": _detect_first_existing([DEFAULT_MODELS_DIR], DEFAULT_MODELS_DIR),
        "ffmpeg_bin": _detect_first_existing([bundled_ffmpeg_bin, DEFAULT_FFMPEG_BIN, ffmpeg_dir_from_path], DEFAULT_FFMPEG_BIN),
        "cache_dir": os.path.join(rt, "data", "tela-cache"),
        "output_dir": os.path.join(rt, "output", "tela-jobs"),
        "default_model": TELA_MODEL_FL2VA,
        "size_tier": "standard",
        "custom_size": "",
        "audio": "generate",
        "vram_budget": "14500mb",
        "spark": "on",
        "live_preview": True,
        "presets": default_presets(),
    }


def _merge_config(base: Dict[str, Any], saved: Dict[str, Any]) -> Dict[str, Any]:
    merged = json.loads(json.dumps(base))
    for key in ("tela_exe", "models_dir", "ffmpeg_bin", "cache_dir", "output_dir",
                "default_model", "size_tier", "custom_size", "audio", "vram_budget", "spark"):
        if key in saved and saved[key] is not None:
            merged[key] = str(saved[key]).strip() if isinstance(saved[key], str) else saved[key]
    if isinstance(saved.get("live_preview"), bool):
        merged["live_preview"] = saved["live_preview"]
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
    for preset in merged["presets"].values():
        preset["quant"] = _auto_text_quant(preset.get("quant"))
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
                    if "int4_convrot" in lower:
                        warning = "ComfyUI 的 ConvRot W4A4 格式，建议选择 Tela INT4 或 INT8 编码器"
                    elif "nvfp4" in lower:
                        warning = "无原生 FP4 支持时，Tela 会按 BF16 兼容计算"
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


def _lora_sigmas(preset: Dict[str, Any]) -> List[float]:
    """Return the video sigma at each H3 denoising step, not the terminal zero."""
    knots = str(preset.get("knots") or "").strip()
    if knots:
        try:
            values = [float(v) for v in knots.split(",")]
        except ValueError:
            values = []
        if (len(values) < 2 or values[-1] != 0 or values[0] > 1
                or not all(a > b for a, b in zip(values, values[1:]))):
            raise ValueError("分阶段 LoRA 需要从 1 以内严格递减到 0 的视频时间表。")
        return values[:-1]

    raw = str(preset.get("steps") or "")
    if not re.fullmatch(r"[1-9][0-9]{0,3}", raw):
        raise ValueError("分阶段 LoRA 需要明确的采样步数或时间表。")
    count = int(raw)
    parts = str(preset.get("shift") or "12/3").strip().split("/")
    try:
        video, audio = map(float, parts)
        if not all(math.isfinite(x) and x > 0 for x in (video, audio)):
            raise ValueError
    except ValueError:
        raise ValueError("Shift 请填写正数形式的视频/音频偏移，例如 12/6。") from None

    # Tela v0.6.4 H3 build_default_knots(). PIFlow halves its last raw interval.
    scale = 0.5 if preset.get("sampler") == "piflow" else 1.0
    total = count - 1 + scale
    return [video * (total - i) / (video * (total - i) + i) for i in range(count)]


def _lora_gate(preset: Dict[str, Any], key: str) -> str:
    """Keep step selections in presets. Derive a fresh gate even for per-job overrides."""
    stage = preset.get(key + "_stage", {"mode": "all"})
    mode = stage.get("mode") if isinstance(stage, dict) else None
    if mode == "all":
        return ""
    slot = "LoRA 1" if key == "lora" else "LoRA 2"
    sigmas = _lora_sigmas(preset)
    n = len(sigmas)
    if mode == "first50":
        start, end = 1, (n + 1) // 2
    elif mode in ("last50", "last30"):
        length = (n + 1) // 2 if mode == "last50" else (3 * n + 9) // 10
        start, end = n - length + 1, n
    elif mode == "custom":
        start, end = stage.get("start"), stage.get("end")
        if type(start) is not int or type(end) is not int or not 1 <= start <= end <= n:
            raise ValueError(f"{slot} 起止步数须在第 1～{n} 步内，且起步不晚于结束步。")
    else:
        raise ValueError(f"{slot} 生效阶段无效，请重新选择。")
    if start == 1 and end == n:
        return ""

    # Both endpoints are inclusive. Split between adjacent evaluations so rounding
    # cannot activate the wrong step. res_2s evaluates a geometric midpoint too.
    def split(i: int) -> str:
        previous, current = sigmas[i-1], sigmas[i]
        if preset.get("sampler") == "res_2s":
            previous = math.sqrt(previous * current)
        if previous - current < 2e-6:
            raise ValueError(f"{slot} 边界两侧的噪声值过于接近，请调整时间表。")
        return format((previous + current) / 2, ".9f").rstrip("0")

    lo = split(end) if end < n else "0"
    hi = split(start - 1) if start > 1 else "1"
    # H3 only. Token refiner and shadow-fold weights cannot be gated by sigma.
    return f":sigma={lo}..{hi}:blocks=0..49"


_PROFILE_FIELDS = (
    "model", "megapixels", "audio", "live_preview", "checkpoint", "text_encoder",
    "lora", "lora_weight", "lora_mode", "lora_stage",
    "lora2", "lora2_weight", "lora2_mode", "lora2_stage",
    "steps", "knots", "sampler", "cfg", "shift", "vram_budget", "spark", "ref_modifier",
)


def _profile_settings(raw: dict) -> dict:
    """Only retain the visible generation controls. Never copy machine locations."""
    if not isinstance(raw, dict) or any(k not in raw for k in _PROFILE_FIELDS):
        raise ValueError("预设缺少参数，请重新打开生成线路。")
    cfg = {k: raw[k] for k in _PROFILE_FIELDS}
    if cfg["model"] not in TELA_MODELS or not cfg["checkpoint"]:
        raise ValueError("请先选择 Tela 模式和主模型。")
    if cfg["audio"] not in ("generate", "none") or not isinstance(cfg["live_preview"], bool):
        raise ValueError("音频或采样预览设置无效。")
    for k in ("cfg", "megapixels"):
        if type(cfg[k]) not in (int, float) or not math.isfinite(cfg[k]):
            raise ValueError("请检查画面像素数和 CFG。")
    if not 0.5 <= cfg["megapixels"] <= 1.5:
        raise ValueError("画面像素数应为 0.5～1.5 MP。")
    steps = cfg["steps"]
    if not ((steps is None and cfg["knots"]) or (type(steps) is int and 1 <= steps <= 50)):
        raise ValueError("请选择 1～50 步或填写时间表。")
    for k, v in cfg.items():
        if k not in ("megapixels", "cfg", "steps", "live_preview", "lora_stage", "lora2_stage"):
            if not isinstance(v, str) or len(v) > 4096:
                raise ValueError("预设字段格式有误。")
    _lora_sigmas(cfg)
    for slot in ("lora", "lora2"):
        if cfg[slot + "_mode"] not in ("fold", "branch", "ref"):
            raise ValueError("请检查 LoRA 模式。")
        stage = cfg[slot + "_stage"]
        if not isinstance(stage, dict) or set(stage) - {"mode", "start", "end"}:
            raise ValueError("请检查 LoRA 生效阶段。")
        if _lora_gate(cfg, slot):
            cfg[slot + "_mode"] = "branch"
    return cfg


class ProfileConflict(ValueError):
    pass


_PROFILE_LOCK = threading.Lock()


def tela_profiles(runtime_dir: str, owner_key: str, change: Optional[dict] = None) -> dict:
    """Per-account named settings stay separate from the active route and engine updates."""
    if not re.fullmatch(r"[0-9a-f]{16}", owner_key):
        raise ValueError("画布账号无效。")
    path = Path(runtime_dir) / "data" / "tela-profiles" / f"{owner_key}.json"
    with _PROFILE_LOCK:
        library = {"revision": 0, "profiles": []}
        if path.exists():
            try:
                library = json.loads(path.read_text(encoding="utf-8-sig"))
                if not isinstance(library.get("profiles"), list) or type(library["revision"]) is not int:
                    raise ValueError
            except (ValueError, AttributeError, KeyError) as exc:
                raise ValueError("预设文件无法读取，已保留原文件。") from exc
        if change is None:
            return library
        if change.get("revision") != library["revision"]:
            raise ProfileConflict("其他窗口已修改预设，请重新打开生成线路后再保存。")
        action = change.get("action")
        profiles = library["profiles"]
        if action == "create":
            item = {"id": uuid.uuid4().hex}
            profiles.append(item)
        else:
            item = next((p for p in profiles if p["id"] == change.get("id")), None)
            if not item or action not in ("rename", "replace", "delete"):
                raise ValueError("请选择已保存的预设。")
        if action in ("create", "rename"):
            name = change.get("name")
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 60 or not name.strip().isprintable():
                raise ValueError("请输入 1～60 字的预设名称。")
            if any(p is not item and p["name"].casefold() == name.strip().casefold() for p in profiles):
                raise ValueError("已经有同名预设，请更换名称或使用覆盖保存。")
            item["name"] = name.strip()
        if action in ("create", "replace"):
            item["settings"] = _profile_settings(change.get("settings"))
        if action == "delete":
            profiles.remove(item)
        library["revision"] += 1
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(f".{uuid.uuid4().hex}.tmp")
        try:
            tmp.write_text(json.dumps(library, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)
        return {**library, "changed": item["id"]}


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
    for component in _auto_text_quant(preset.get("quant")):
        args.extend(["--quant", component])
    vram_budget = str(preset.get("vram_budget") or cfg.get("vram_budget") or "14500mb").strip()
    if vram_budget:
        args.extend(["--vram-budget", vram_budget])
    spark = str(preset.get("spark") or cfg.get("spark") or "on").strip()
    if spark:
        args.extend(["--spark", spark])

    lora_specs: List[str] = []
    for l_key, w_key, m_key in (("lora", "lora_weight", "lora_mode"), ("lora2", "lora2_weight", "lora2_mode")):
        lora_raw = str(preset.get(l_key) or "").strip()
        if lora_raw and lora_raw.lower() != "none":
            lora_path = _resolve_lora_path(models_dir, lora_raw)
            lora_weight = str(preset.get(w_key) or "1.0").strip()
            lora_mode = str(preset.get(m_key) or "fold").strip()
            gate = _lora_gate(preset, l_key)
            if gate:
                lora_mode = "branch"
            lora_specs.append(f"{lora_path}:{lora_weight}" + (f":{lora_mode}" if lora_mode else "") + gate)
    if lora_specs:
        for spec in lora_specs:
            args.extend(["--lora", spec])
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


def build_ffmpeg_export_args(
    ffmpeg_exe: str, raw_output: str, final_output: str, seconds: float,
    export_size: Optional[Tuple[int, int]] = None,
    *, native_frames: Optional[int] = None,
) -> List[str]:
    """Fit the entire native H3 clip into the requested duration at 24 fps."""
    duration = float(seconds)
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("Tela 导出时长必须为正数。")
    source = native_frames_for_seconds(duration) if native_frames is None else int(native_frames)
    target = round(duration * 24)
    if source < 2 or target < 2:
        raise ValueError("Tela 导出至少需要两帧。")

    # H3 rounds up to 17k + 5 frames. Map both endpoints exactly so the
    # frame-rate converter drops intermediate frames, never the last shot.
    video = [
        "settb=expr=1/24", f"setpts=round(N*{target - 1}/{source - 1})",
        "fps=24", f"trim=end_frame={target}",
    ]
    if export_size:
        video.extend([f"crop={export_size[0]}:{export_size[1]}:exact=1", "setsar=1"])
    # Audio spans whole frame intervals. Give atempo a short silent tail to
    # flush its last overlap window, then compensate for sample rounding.
    audio = ["asetpts=PTS-STARTPTS"]
    tempo = source / (24 * duration)
    if not math.isclose(tempo, 1.0):
        audio.extend(["apad=pad_dur=0.08", f"atempo={tempo:.12f}"])
    audio.extend(["volume=-3dB", f"apad=whole_dur={duration:.9f}", f"atrim=duration={duration:.9f}"])
    return [
        ffmpeg_exe,
        "-hide_banner",
        "-loglevel", "error",
        "-y",
        # Separate demux queues avoid an FFmpeg 8 stall with atempo + apad
        # when the retimed audio and video drain at different rates.
        "-i", raw_output,
        "-i", raw_output,
        "-map", "0:v:0",
        "-map", "1:a:0?",
        "-vf", ",".join(video),
        "-af", ",".join(audio),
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


def free_local_comfyui_memory(addresses: Optional[List[str]] = None, max_wait_sec: float = 8.0) -> Optional[Dict[str, Any]]:
    """Optional compatibility helper for callers explicitly releasing ComfyUI models."""
    raw_list = addresses or [s.strip() for s in os.getenv("COMFYUI_INSTANCES", "127.0.0.1:8188").split(",") if s.strip()]
    targets: List[str] = []
    for item in raw_list:
        s = re.sub(r"^https?://", "", str(item or "").strip()).rstrip("/")
        if s and ":" in s and s not in targets:
            targets.append(s)
    if not targets:
        targets = ["127.0.0.1:8188"]

    for addr in targets:
        try:
            with urllib.request.urlopen(f"http://{addr}/system_stats", timeout=1.5) as resp:
                before_stats = json.loads(resp.read().decode("utf-8"))
        except Exception:
            continue

        devs = before_stats.get("devices") or []
        dev0 = devs[0] if devs and isinstance(devs[0], dict) else {}
        sys0 = before_stats.get("system") or {}
        vram_before = round(float(dev0.get("vram_free") or 0) / (1024 ** 3), 2)
        vram_total = round(float(dev0.get("vram_total") or 0) / (1024 ** 3), 2)
        torch_vram_before = round(float(dev0.get("torch_vram_total") or 0) / (1024 ** 3), 2)
        ram_before = round(float(sys0.get("ram_free") or 0) / (1024 ** 3), 2)

        try:
            req = urllib.request.Request(
                f"http://{addr}/free",
                data=json.dumps({"unload_models": True, "free_memory": True}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=3.0):
                pass
        except Exception:
            continue

        vram_after = vram_before
        ram_after = ram_before
        already_free = vram_total > 0 and vram_before >= vram_total * 0.72
        # 兼容 ComfyUI comfy-aimdo 动态显存（torch_vram_total 常为 0.03GB 但 vram_free 仅 4GB）：
        # 必须等待 vram_free 真正回升且 vram/ram 同时连续稳定，才算卸载完成。
        if torch_vram_before > 0.3 or not already_free:
            deadline = time.time() + max(1.0, float(max_wait_sec or 8.0))
            t0 = time.time()
            last_v = vram_before
            last_r = ram_before
            stable = 0
            while time.time() < deadline:
                time.sleep(0.4)
                try:
                    with urllib.request.urlopen(f"http://{addr}/system_stats", timeout=1.5) as resp:
                        st = json.loads(resp.read().decode("utf-8"))
                    d = (st.get("devices") or [{}])[0]
                    s_info = st.get("system") or {}
                    vram_after = round(float(d.get("vram_free") or 0) / (1024 ** 3), 2)
                    ram_after = round(float(s_info.get("ram_free") or 0) / (1024 ** 3), 2)
                    released = (
                        vram_after >= vram_before + 0.5
                        or (vram_total > 0 and vram_after >= vram_total * 0.72)
                    )
                    if released and (time.time() - t0) >= 0.7 and abs(vram_after - last_v) <= 0.15 and abs(ram_after - last_r) <= 0.6:
                        stable += 1
                        if stable >= 2:
                            break
                    else:
                        stable = 0
                    last_v = vram_after
                    last_r = ram_after
                except Exception:
                    break

        return {
            "address": addr,
            "vram_before_gb": vram_before,
            "vram_after_gb": vram_after,
            "vram_total_gb": vram_total,
            "ram_before_gb": ram_before,
            "ram_after_gb": ram_after,
        }
    return None


def detect_gpu_free_vram_gb(device_index: int = 0) -> Optional[float]:
    """Query current free VRAM (GiB) via nvidia-smi so Tela preflight never fails on over-optimistic budgets."""
    try:
        res = subprocess.run(
            ["nvidia-smi", f"--id={int(device_index)}", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            first = res.stdout.strip().splitlines()[0].strip()
            mib = float(first)
            if mib > 0:
                return mib / 1024.0
    except Exception:
        pass
    return None


def _parse_budget_mb(raw: str) -> Optional[int]:
    s = str(raw or "").strip().lower()
    if s == "auto":
        return None
    m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(g|gb|gib|m|mb|mib)?", s)
    if not m:
        return None
    val = float(m.group(1))
    unit = m.group(2) or "gb"
    return int(round(val)) if unit.startswith("m") else int(round(val * 1024.0))


def clamp_vram_budget_args(
    render_args: List[str],
    free_vram_gb: Optional[float],
    headroom_mb: Optional[int] = None,
) -> Tuple[List[str], Optional[str]]:
    """Use a smaller reserve for explicit high budgets and cap them at measured free memory."""
    args = list(render_args or [])
    try:
        idx = args.index("--vram-budget")
    except ValueError:
        return args, None
    if idx + 1 >= len(args):
        return args, None
    orig = str(args[idx + 1] or "").strip()
    configured_mb = _parse_budget_mb(orig)
    if configured_mb is None:
        return args, None
    # 小数 GB（如 14.5gb）统一规范为整数 MiB，避免 CLI 参数解析失败
    normalized_mb = configured_mb
    changed_reason = ""
    if free_vram_gb is not None and free_vram_gb > 0:
        free_mb = int(round(float(free_vram_gb) * 1024.0))
        high_budget = configured_mb >= 16 * 1024 and headroom_mb is None
        reserve = (128 if high_budget else 384) if headroom_mb is None else headroom_mb
        safe_mb = max(1, free_mb - reserve)
        if not high_budget and safe_mb >= 64:
            safe_mb = (safe_mb // 64) * 64
        if configured_mb > safe_mb:
            normalized_mb = safe_mb
            changed_reason = (
                f"[canvas] 启动前 GPU 可用显存 {free_mb} MiB，"
                f"显存预算由 {orig} 调整为 {normalized_mb}mb（目标预留 {reserve} MiB）。"
            )
    if changed_reason:
        args[idx + 1] = f"{normalized_mb}mb"
        return args, changed_reason
    if re.search(r"\.", orig):
        args[idx + 1] = f"{normalized_mb}mb"
        return args, f"[canvas] 已将 --vram-budget {orig} 规范为 {normalized_mb}mb"
    return args, None


def retry_vram_budget_args(args: List[str], log_lines: List[str]) -> Optional[List[str]]:
    """Retry only an explicit Tela preflight OOM, before rendering starts."""
    if "--vram-budget" not in args or not any(
        "[preflight]" in line.lower() and re.search(r"out of memory|\boom\b", line, re.I)
        for line in log_lines if line.lstrip().lower().startswith("tela:")
    ):
        return None
    index = args.index("--vram-budget") + 1
    if index >= len(args):
        return None
    budget = _parse_budget_mb(args[index])
    if budget is None or budget <= 256:
        return None
    retry_args = args.copy()
    retry_args[index] = f"{budget - 256}mb"
    return clamp_vram_budget_args(retry_args, detect_gpu_free_vram_gb(0), headroom_mb=384)[0]


def format_tela_failure_summary(log_lines: List[str], rc: int) -> str:
    """Build a concise user-facing error summary that preserves `tela:` root-cause lines instead of process list tails."""
    lines = [str(x or "").strip() for x in (log_lines or []) if str(x or "").strip()]
    # Budget adjustments logged by Canvas describe prevention, not a CUDA failure.
    lines = [line for line in lines if not line.lower().startswith("[canvas]")]
    missing = next((line for line in reversed(lines) if "no tensor " in line.lower()), "")
    if missing:
        return f"Tela 渲染失败（退出码 {rc}）。模型缺少所需张量，请核对 Tela 版本与主模型是否匹配。{missing[-300:]}"
    is_oom = bool(re.search(r"out[ _]of[ _]memory|\boom\b|insufficient (?:gpu memory|vram)|lower --vram-budget", "\n".join(lines), re.I))
    hint = "显存不足，请关闭占用显卡的程序或调低分辨率。" if is_oom else ""
    key_lines = [
        line for line in lines
        if re.search(r"^tela:|out of memory|cuda|error|failed|fatal|preflight|lower --vram-budget", line, re.I)
    ]
    if key_lines:
        picked: List[str] = []
        for line in key_lines:
            if line not in picked:
                picked.append(line)
            if len(picked) >= 3:
                break
        detail = " | ".join(picked)
    else:
        detail = " | ".join(lines[-4:])
    return f"Tela 渲染失败（退出码 {rc}）。{hint} {detail[:300]}".strip()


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


def _own_tela_process(proc: subprocess.Popen):
    """Keep Windows from orphaning a multi-GB CUDA worker on a forced Canvas update."""
    if os.name != "nt":
        return None
    import ctypes as ct
    from ctypes import wintypes as w

    class Limits(ct.Structure):
        _fields_ = [("times", ct.c_longlong * 2), ("flags", w.DWORD),
                    ("working_set", ct.c_size_t * 2), ("active", w.DWORD),
                    ("affinity", ct.c_size_t), ("priority", w.DWORD), ("schedule", w.DWORD)]

    class Extended(ct.Structure):
        _fields_ = [("basic", Limits), ("io", ct.c_ulonglong * 6), ("memory", ct.c_size_t * 4)]

    kernel = ct.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = w.HANDLE
    handle = w.HANDLE(kernel.CreateJobObjectW(None, None))
    if not handle:
        raise ct.WinError(ct.get_last_error())
    info = Extended()
    info.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not (kernel.SetInformationJobObject(handle, 9, ct.byref(info), ct.sizeof(info))
            and kernel.AssignProcessToJobObject(handle, w.HANDLE(int(proc._handle)))):
        err = ct.get_last_error()
        kernel.CloseHandle(handle)
        raise ct.WinError(err)
    return lambda: kernel.CloseHandle(handle)


def _native_options(args: List[str], preview: bool = False):
    """Send engine defaults once. Preserve the order of repeated --lora and --quant."""
    options, refs, cfg = ["preload-codecs=on", "one-shot=off", "preview=on" if preview else "preview=off"], [], 1.0
    for k, v in zip(args[2::2], args[3::2]):
        if k == "--ref":
            refs.append(v)
        elif k == "--cfg":
            cfg = float(v)
        elif k not in ("--prompt", "--frames", "--size", "--seed", "-o"):
            options.append(k[2:] + "=" + v)
    return options, refs, cfg


class _NativeBatch:
    """Private helper process. The caller holds the runner's batch lock."""
    def __init__(self, key, args):
        self.key = key
        self.budget = args[args.index("--vram-budget") + 1]
        self.proc = None
        self.close_handle = None
        self.count = 0
        self.lines = queue.Queue()
        self.timer = None

    def start(self, job, env):
        worker = Path(__file__).with_name("tela_native_worker.py")
        self.proc = subprocess.Popen(
            [sys.executable, "-B", "-u", "-X", "utf8", str(worker)],
            cwd=job["job_dir"], env=env, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        self.close_handle = _own_tela_process(self.proc)
        threading.Thread(target=self._read, name="tela-output", daemon=True).start()

    def _read(self):
        try:
            with self.proc.stdout as pipe:
                for raw in pipe:
                    self.lines.put(raw.decode("utf-8", "replace").rstrip())
        finally:
            self.lines.put(None)

    def send(self, data):
        self.proc.stdin.write((json.dumps(data) + "\n").encode())
        self.proc.stdin.flush()

    def wait(self, expected, emit, timeout):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                line = self.lines.get(timeout=1)
            except queue.Empty:
                continue
            if line is None:
                raise RuntimeError(f"Tela 引擎提前退出（{self.proc.poll()}），请核对本段日志。")
            if not line.startswith("CANVAS_TELA "):
                emit(line)
                continue
            event = json.loads(line[len("CANVAS_TELA "):])
            if event["state"] == "error":
                raise RuntimeError("Tela 原生引擎：" + event["reason"])
            if event["state"] != expected:
                raise RuntimeError("Tela 返回状态异常，已停止提交。")
            return event
        raise RuntimeError("等待 Tela 引擎超时，已停止提交。")

    def close(self):
        if self.timer:
            self.timer.cancel()
        proc = self.proc
        if not proc:
            return
        try:
            if proc.poll() is None:
                # EOF lets the worker call tela_close before returning system RAM.
                try:
                    proc.stdin.close()
                    proc.wait(timeout=8)
                except (OSError, subprocess.TimeoutExpired):
                    _kill_process_tree(proc)
        finally:
            if self.close_handle:
                self.close_handle()
                self.close_handle = None
        proc.wait(timeout=10)
        if not proc.stdin.closed:
            proc.stdin.close()
        if proc.stdout and not proc.stdout.closed:
            proc.stdout.close()


class TelaRunner:
    """Single-GPU local Tela job manager with persistent config and FFprobe verification."""

    def __init__(self, runtime_dir: str, assets_output_dir: str, resolve_ref_path: Callable[[str], Optional[str]],
                 *, gpu_lock: Optional[ContextManager[Any]] = None):
        self.runtime_dir = os.path.abspath(runtime_dir)
        self.assets_output_dir = os.path.abspath(assets_output_dir)
        self.resolve_ref_path = resolve_ref_path
        self.config_path = os.path.join(self.runtime_dir, "data", "tela_config.json")
        self.jobs_path = os.path.join(self.runtime_dir, "data", "tela_jobs.json")
        self._lock = threading.RLock()
        self._gpu_lock = gpu_lock if gpu_lock is not None else threading.Lock()
        self._queue: "queue.Queue[str]" = queue.Queue()
        self._jobs: Dict[str, Dict[str, Any]] = {}
        self._idempotency: Dict[str, str] = {}
        self._active_procs: Dict[str, subprocess.Popen] = {}
        self._batch_lock = threading.RLock()
        self._batch: Optional[_NativeBatch] = None
        self._batch_idle_seconds = 90
        self._update_progress = None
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
                    merged = _merge_config(base, saved)
                    # 跨电脑/移动硬盘迁移自适应：若已保存的旧电脑绝对路径在当前机器不存在，自动回退到画布内置 tools/tela、tools/ffmpeg 与当前运行目录
                    if merged.get("tela_exe") and not os.path.isfile(merged["tela_exe"]) and base.get("tela_exe") and os.path.isfile(base["tela_exe"]):
                        merged["tela_exe"] = base["tela_exe"]
                    if merged.get("ffmpeg_bin") and not os.path.isdir(merged["ffmpeg_bin"]) and base.get("ffmpeg_bin") and os.path.isdir(base["ffmpeg_bin"]):
                        merged["ffmpeg_bin"] = base["ffmpeg_bin"]
                    for dir_key in ("cache_dir", "output_dir"):
                        val = str(merged.get(dir_key) or "").strip()
                        drive = os.path.splitdrive(val)[0] if val else ""
                        if not val or (drive and not os.path.exists(drive + os.sep)):
                            merged[dir_key] = base[dir_key]
                    return merged
        except Exception:
            pass
        return base

    def save_config(self, incoming: Dict[str, Any]) -> Dict[str, Any]:
        with self._lock:
            current = self.load_config()
            merged = _merge_config(current, incoming or {})
            # An already open settings tab can still carry the deleted executable.
            old = Path(merged.get("tela_exe") or "")
            if (not old.exists() and _TELA_OWNED_DIR.fullmatch(old.parent.parent.name)
                    and old.parent.parent.parent == Path(self.runtime_dir, "tools", "tela")
                    and Path(current["tela_exe"]).is_file()):
                merged["tela_exe"] = current["tela_exe"]
            for preset in merged["presets"].values():
                for slot in ("lora", "lora2"):
                    if str(preset.get(slot) or "").strip().lower() in ("", "none"):
                        preset[slot + "_stage"] = {"mode": "all"}
                    elif _lora_gate(preset, slot):
                        preset[slot + "_mode"] = "branch"
            self._write_config(merged)
            return merged

    def _write_config(self, config: Dict[str, Any]) -> None:
        os.makedirs(os.path.dirname(self.config_path), exist_ok=True)
        tmp = Path(f"{self.config_path}.{uuid.uuid4().hex}.tmp")
        try:
            tmp.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, self.config_path)
        finally:
            tmp.unlink(missing_ok=True)

    def update_progress(self) -> Dict[str, int]:
        return dict(self._update_progress or {})

    def _update_busy(self) -> bool:
        # No waiting on _batch_lock here: it can be held for the entire render.
        with self._lock:
            return bool(self._batch or self._active_procs or
                        any(job.get("status") in ("queued", "running") for job in self._jobs.values()))

    def check_windows_release(self) -> Dict[str, Any]:
        release = _latest_windows_release()
        path = self.load_config().get("tela_exe", "")
        current = _installed_version(Path(path))
        newer = not current or tuple(map(int, release["version"].split("."))) > tuple(map(int, current.split(".")))
        return {**release, "current": current, "tela_exe": path, "available": newer, "busy": self._update_busy()}

    def install_windows_release(self, expected: Dict[str, Any]) -> Dict[str, Any]:
        """Recheck the advertised release. No client URL, filename or checksum is trusted."""
        if not _TELA_INSTALL_LOCK.acquire(blocking=False):
            raise TelaUpdateBusy("另一个 Tela 更新正在进行。")
        try:
            if self._update_busy():
                raise TelaUpdateBusy("Tela 有待处理任务或分集批次，请等本批结束后再更新。")
            release = self.check_windows_release()
            if any(expected.get(k) != release[k] for k in ("version", "variant", "sha256", "current", "tela_exe")):
                raise ValueError("GitHub 版本或当前 Tela 设置已变化，请重新检查更新。")
            if not release["available"]:
                raise ValueError("当前 Tela 已是最新版本或版本更高，无需更新。")
            root = Path(self.runtime_dir, "tools", "tela")
            root.mkdir(parents=True, exist_ok=True)
            if shutil.disk_usage(root).free < 3 * 1024**3:
                raise ValueError("请为 Tela 下载和解压预留至少 3 GB 磁盘空间。")
            target = root / f"v{release['version']}-{release['variant']}"
            if target.exists():
                # Never run a pre-existing binary merely because its folder has the right name.
                target = target.with_name(target.name + "-" + uuid.uuid4().hex[:8])
            with tempfile.TemporaryDirectory(prefix="install-", dir=root) as temporary:
                def progress(received: int):
                    self._update_progress = {"received": received, "total": release["size"]}

                progress(0)
                extracted = _download_windows_release(release, Path(temporary), progress)
                _mark_install(extracted)
                with self._lock:
                    if self._update_busy():
                        raise TelaUpdateBusy("下载期间有新的 Tela 任务，已保留原版本，请稍后再试。")
                    if self.load_config().get("tela_exe", "") != release["tela_exe"]:
                        raise ValueError("下载期间已更换 Tela 路径，请重新检查更新。")
                    # Preserve presets and device-specific settings verbatim, even unknown keys.
                    config = Path(self.config_path)
                    saved = json.loads(config.read_text("utf-8-sig")) if config.is_file() else {}
                    if not isinstance(saved, dict):
                        raise ValueError("Tela 配置无法读取，未切换版本。")
                    extracted.rename(target)
                    exe = str(target / "bin" / "tela.exe")
                    if _installed_version(Path(exe)) != release["version"]:
                        raise ValueError("安装后版本校验失败，未切换旧版本。")
                    self._write_config({**saved, "tela_exe": exe})
                    cleanup = _clean_previous(root, release["tela_exe"], target)
            return {"version": release["version"], "tela_exe": exe, "previous_exe": release["tela_exe"], "cleanup": cleanup}
        finally:
            self._update_progress = None
            _TELA_INSTALL_LOCK.release()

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
            report["issues"].append(f"未找到 Tela 模型根目录：{models_dir or '未配置'}")
        missing_baseline = [c["label"] for c in report["models"]["baseline_checks"] if not c["ok"]]
        if missing_baseline:
            report["issues"].append("缺少基线权重：" + "、".join(missing_baseline))

        if report["tela_exists"]:
            try:
                ver = subprocess.run([tela_exe, "--version"], env=env, capture_output=True, encoding="utf-8", errors="replace", timeout=15)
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
                        env=env, capture_output=True, encoding="utf-8", errors="replace", timeout=30,
                    )
                    raw_out = (doc.stdout or "").strip()
                    if not raw_out and doc.returncode == 0:
                        report["doctor_error"] = "Tela doctor 没有返回诊断信息。"
                    if raw_out:
                        try:
                            report["doctor_json"] = json.loads(raw_out)
                        except json.JSONDecodeError:
                            report["doctor_error"] = raw_out[:300]
                    if doc.returncode != 0:
                        report["doctor_error"] = (doc.stderr or raw_out or f"exit {doc.returncode}")[:300]
                    if report["doctor_error"]:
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
        batch_id = str((options or {}).get("batch_id") or "")
        if batch_id and not re.fullmatch(r"[a-zA-Z0-9_-]{8,80}", batch_id):
            raise ValueError("Tela 分集批次号无效。")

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
            for k in ("checkpoint", "text_encoder", "lora", "lora_weight", "lora_mode",
                      "lora_stage", "lora2", "lora2_weight", "lora2_mode", "lora2_stage", "sampler",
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
            raise FileNotFoundError(f"未找到 Tela 模型根目录：{models_dir or '未配置'}。请在「生成线路 → 本机 Tela」配置模型根目录。")
        if not ffmpeg_exe or not os.path.isfile(ffmpeg_exe):
            raise FileNotFoundError(f"未找到 FFmpeg：{ffmpeg_exe or '未配置'}。请配置 FFmpeg bin 目录。")
        if not ffprobe_exe or not os.path.isfile(ffprobe_exe):
            raise FileNotFoundError(f"未找到 FFprobe：{ffprobe_exe or '未配置'}。请配置 FFmpeg bin 目录。")

        ref_paths: List[str] = []
        if preset.get("mode") == "ref2va" and images:
            if len(images) > 8:
                raise ValueError("Tela Ref2VA 最多支持 8 张参考图。")
            for idx, ref in enumerate(images, 1):
                url = ref.get("url", "") if isinstance(ref, dict) else str(ref or "")
                resolved = self.resolve_ref_path(url)
                if not resolved or not os.path.isfile(resolved):
                    raise FileNotFoundError(f"Tela Ref2VA 参考图 {idx} 本地文件不可用：{url}")
                ref_paths.append(os.path.abspath(resolved))

        sec = max(1.0, min(15.0, float(duration or 5.0)))
        size_tier = str((options or {}).get("size_tier") or cfg.get("size_tier") or preset.get("size_tier") or "standard")
        custom_size = str((options or {}).get("custom_size") or cfg.get("custom_size") or preset.get("custom_size") or "")
        width, height = resolve_size(aspect_ratio, size_tier, custom_size)
        export_size = None
        requested_size = (options or {}).get("export_size")
        if requested_size:
            match = re.fullmatch(r"(\d{3,4})x(\d{3,4})", str(requested_size))
            ratio = re.fullmatch(r"([1-9]\d*):([1-9]\d*)", aspect_ratio)
            if not match or not ratio:
                raise ValueError("Tela 成片尺寸或比例无效。")
            export_width, export_height = (int(dim) for dim in match.groups())
            rw, rh = (int(dim) for dim in ratio.groups())
            if (export_width % 2 or export_height % 2 or export_width * rh != export_height * rw
                    or not 0 <= width - export_width < 32 or not 0 <= height - export_height < 32):
                raise ValueError("Tela 成片尺寸须符合项目比例，且每边最多裁切 31 像素。")
            export_size = (export_width, export_height)
        frames = native_frames_for_seconds(sec)
        final_seed = int(seed) if seed is not None and str(seed).strip() else -1
        if final_seed == -1:
            final_seed = int(uuid.uuid4().hex[:8], 16) % 2147483647
        if not 0 <= final_seed < (1 << 64):
            raise ValueError("Tela 种子必须是非负 64 位整数或 -1。")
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
            "export_size": export_size,
            "seed": final_seed,
            "audio": audio_mode,
            "ref_count": len(ref_paths),
            "job_dir": job_dir,
            "prompt_file": prompt_file,
            "raw_output": raw_output,
            "final_output": final_output,
            "log_file": os.path.join(job_dir, "render.log"),
            "render_args": render_args,
            "preview": cfg.get("live_preview", True),
            "batch_id": batch_id,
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
            # Two overlapping recovery requests must not enqueue two native renders.
            previous = self._jobs.get(self._idempotency.get(idem)) if idem else None
            if previous and previous["status"] in ("queued", "running", "succeeded"):
                return self._public_job(previous)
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

    def _preview_path(self, job_id: str) -> Path:
        if not re.fullmatch(r"tela_[0-9a-f]{16}", job_id):
            raise ValueError("无效的 Tela 任务号")
        return Path(self.runtime_dir, "data", "tela-previews", job_id + ".mp4")

    def preview_bytes(self, job_id: str) -> Optional[bytes]:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job or job["status"] != "running" or not job.get("preview"):
                return None
        try:
            path = self._preview_path(job_id)
            if path.is_symlink() or path.resolve() != path:
                return None
            # Close promptly. Windows must allow the next step to replace this file.
            with path.open("rb") as stream:
                data = stream.read(16 * 1024**2 + 1)
            if 12 <= len(data) <= 16 * 1024**2 and data[4:8] == b"ftyp":
                return data
        except (ValueError, OSError):
            pass
        return None

    def _enable_preview(self, job: Dict[str, Any]) -> bool:
        if not job.get("preview"):
            return False
        try:
            exe = Path(job["render_args"][0])
            info = exe.stat()
            if not info.st_size or not _supports_preview(exe, info.st_mtime_ns):
                return False
            self._preview_path(job["task_id"]).parent.mkdir(parents=True, exist_ok=True)
            return True
        except (OSError, ValueError, subprocess.SubprocessError):
            return False

    def _public_job(self, job: Dict[str, Any]) -> Dict[str, Any]:
        started = job.get("started_at") or job.get("created_at") or now_ms()
        ended = job.get("finished_at") or now_ms()
        elapsed_sec = round(max(0.0, (ended - started) / 1000.0), 1)
        stage_labels = {
            "queued": "排队等待本地 GPU",
            "checking_vram": "检查 Tela 可用显存",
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
            "execution": job.get("execution", "render"),
            "reused": job.get("reused", False),
            "probe": job.get("probe"),
            "progress": {
                "stage": job.get("stage") or job["status"],
                "label": stage_labels.get(job.get("stage") or job["status"], job["status"]),
                "elapsedSec": elapsed_sec,
            },
        }
        if job["status"] == "running" and job.get("preview"):
            try:
                info = self._preview_path(job["task_id"]).stat()
                if 12 <= info.st_size <= 16 * 1024**2:
                    payload["progress"]["telaPreview"] = str(info.st_mtime_ns)
            except (OSError, ValueError):
                pass
        if job["status"] == "succeeded" and job.get("video_url"):
            payload["result"] = {"videos": [job["video_url"]]}
        return payload

    def _worker_loop(self) -> None:
        while True:
            job_id = self._queue.get()
            try:
                with self._gpu_lock:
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

    def release_batch(self, batch_id: Optional[str] = None) -> bool:
        """Never evict a different episode or interrupt a render, including export."""
        with self._batch_lock:
            batch = self._batch
            if not batch or (batch_id is not None and batch.key[0] != batch_id):
                return False
            batch.close()
            self._batch = None
            return True

    def _arm_batch_timeout(self):
        batch = self._batch
        if batch is None:
            return

        def expire():
            with self._batch_lock:
                if self._batch is batch and batch.timer is timer:
                    self.release_batch()

        timer = threading.Timer(self._batch_idle_seconds, expire)
        timer.daemon = True
        batch.timer = timer
        timer.start()

    def _prepare_batch(self, job):
        args = list(job["render_args"])
        dll = Path(args[0]).with_name("tela.dll")
        tokenizer = dll.parents[1] / "assets" / "qwen2-tokenizer"
        enabled = (job.get("batch_id") and os.name == "nt" and dll.is_file()
                   and tokenizer.is_dir() and Path(__file__).with_name("tela_native_worker.py").is_file())
        # Compare requested settings, not current free VRAM. A running engine
        # already owns its allocation. Subtracting that twice forces a reload.
        key = (job.get("batch_id"), args[0], tuple(_native_options(args, job.get("preview", False))[0])) if enabled else None
        batch = self._batch
        if batch and (batch.key != key or batch.proc.poll() is not None):
            self.release_batch()
            batch = None
        if batch:
            if batch.timer:
                batch.timer.cancel()
                batch.timer = None
            args[args.index("--vram-budget") + 1] = batch.budget
            return key, args, f"[canvas] 同集复用 Tela，固定显存预算 {batch.budget}。"
        args, note = clamp_vram_budget_args(args, detect_gpu_free_vram_gb(0))
        return key, args, note

    def _render_native(self, key, job, env, ffmpeg, logf):
        job_id = job["task_id"]
        args = job["render_args"]
        options, refs, cfg = _native_options(args, job.get("preview", False))
        dll = Path(args[0]).with_name("tela.dll")
        options.append("tokenizer=" + str(dll.parents[1] / "assets" / "qwen2-tokenizer"))

        def emit(line):
            logf.write(line + "\n")
            with self._lock:
                job["log_tail"] = job["log_tail"][-39:] + [line]
                job["stage"] = parse_stage_from_line(line, job["stage"])

        batch = self._batch
        if not batch:
            batch = self._batch = _NativeBatch(key, args)
            try:
                batch.start(job, env)
                with self._lock:
                    self._active_procs[job_id] = batch.proc
                if job_id in self._cancelled:
                    raise RuntimeError("任务已取消。")
                batch.send({"dll": str(dll), "options": options})
                batch.wait("ready", emit, 300)
            except Exception as exc:
                # Nothing has been submitted. The existing single-shot path is
                # safe only after confirming that the failed helper has exited.
                self.release_batch()
                with self._lock:
                    self._active_procs.pop(job_id, None)
                if job_id in self._cancelled:
                    raise
                emit(f"[canvas] Tela 常驻初始化失败，尚未提交，改用单段 render：{exc}")
                job["execution"] = "render-fallback"
                return False

        with self._lock:
            self._active_procs[job_id] = batch.proc
            job.update(execution="native-batch", reused=bool(batch.count), native_pid=batch.proc.pid)
        emit(f"[canvas] Tela native PID={batch.proc.pid} clip={batch.count + 1} budget={batch.budget}")
        self._save_jobs()
        if job_id in self._cancelled:
            raise RuntimeError("任务已取消。")
        clip = {k: job[k] for k in ("task_id", "prompt_file", "raw_output", "width", "height",
                                    "frames", "audio", "seed")}
        # No automatic resubmission after this point. The worker might already
        # have rendered the segment even if the return pipe was interrupted.
        if job.get("preview"):
            clip["preview_path"] = str(self._preview_path(job_id))
        batch.send(dict(clip, refs=refs, cfg=cfg, ffmpeg=ffmpeg))
        receipt = batch.wait("complete", emit, 7200)
        if receipt.get("task_id") != job_id or not os.path.isfile(job["raw_output"]):
            raise RuntimeError("Tela 原生视频回执与本段不符，已停止自动重试。")
        batch.count += 1
        with self._lock:
            self._active_procs.pop(job_id, None)
            job["native_metrics"] = receipt["metrics"]
        emit("[canvas] Tela native " + json.dumps(receipt["metrics"]))
        self._save_jobs()
        return True

    def _execute_job(self, job_id: str) -> None:
        with self._batch_lock:
            try:
                self._run_job(job_id)
            finally:
                with self._lock:
                    status = self._jobs.get(job_id, {}).get("status")
                try:
                    path = self._preview_path(job_id)
                    for temp in (path, path.with_suffix(".part.mp4")):
                        temp.unlink(missing_ok=True)
                except (OSError, ValueError):
                    pass
                if status == "succeeded":
                    self._arm_batch_timeout()
                else:
                    self.release_batch()

    def _run_job(self, job_id: str) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job or job["status"] != "queued" or job_id in self._cancelled:
                return
            job["status"] = "running"
            job["stage"] = "checking_vram"
            job["started_at"] = now_ms()
        self._save_jobs()

        job["preview"] = self._enable_preview(job)
        batch_key, effective_args, budget_note = self._prepare_batch(job)
        with self._lock:
            job = self._jobs.get(job_id)
            if job:
                job["render_args"] = effective_args
                if budget_note:
                    job["log_tail"] = (job.get("log_tail") or [])[-39:] + [budget_note]
                if job_id not in self._cancelled:
                    job["stage"] = "loading"
        self._save_jobs()

        cfg = self.load_config()
        cache_dir = os.path.abspath(str(cfg.get("cache_dir") or os.path.join(self.runtime_dir, "data", "tela-cache")))
        env = _subprocess_env(cfg, cache_dir)
        ffmpeg_exe = _resolve_ffmpeg_exe(cfg, "ffmpeg")
        ffprobe_exe = _resolve_ffmpeg_exe(cfg, "ffprobe")

        proc: Optional[subprocess.Popen] = None
        try:
            if job_id in self._cancelled:
                return self._mark_cancelled(job_id)
            with open(job["log_file"], "w", encoding="utf-8", buffering=1) as logf:
                for line in job.get("log_tail") or []:
                    logf.write(line + "\n")
                native_done = batch_key and self._render_native(batch_key, job, env, ffmpeg_exe, logf)
                rc = 0
                for attempt in range(0 if native_done else 2):
                    if job_id in self._cancelled:
                        return self._mark_cancelled(job_id)
                    cmd = list(job["render_args"])
                    if job.get("preview"):
                        cmd[2:2] = ["--preview", "off", "--preview-out", str(self._preview_path(job_id))]
                    proc = subprocess.Popen(
                        cmd, cwd=job["job_dir"], env=env,
                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                        text=True, encoding="utf-8", errors="replace",
                    )
                    with self._lock:
                        self._active_procs[job_id] = proc
                    if job_id in self._cancelled:
                        _kill_process_tree(proc)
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
                    if not rc or attempt or job_id in self._cancelled or os.path.isfile(job["raw_output"]):
                        break
                    retry_args = retry_vram_budget_args(job["render_args"], job["log_tail"])
                    if retry_args is None:
                        break
                    budget = retry_args[retry_args.index("--vram-budget") + 1]
                    note = f"[canvas] Tela 启动检查显存不足，预算降至 {budget} 后自动重试一次。"
                    logf.write(note + "\n")
                    with self._lock:
                        job["render_args"] = retry_args
                        job["log_tail"] = [note]
                        job["stage"] = "loading"
                    self._save_jobs()
            if job_id in self._cancelled:
                self._mark_cancelled(job_id)
                return
            if rc != 0 or not os.path.isfile(job["raw_output"]):
                raise RuntimeError(format_tela_failure_summary(job.get("log_tail") or [], rc))

            # Fit the full H3 sequence before H.264/AAC faststart export.
            with self._lock:
                job["stage"] = "exporting"
            ff_args = build_ffmpeg_export_args(ffmpeg_exe, job["raw_output"], job["final_output"],
                                               job["duration"], job.get("export_size"),
                                               native_frames=job.get("frames"))
            ff_proc = subprocess.Popen(
                ff_args, cwd=job["job_dir"], env=env,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding="utf-8", errors="replace",
            )
            with self._lock:
                self._active_procs[job_id] = ff_proc
            if job_id in self._cancelled:
                _kill_process_tree(ff_proc)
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
            probe_res = subprocess.run(probe_args, cwd=job["job_dir"], env=env, capture_output=True, encoding="utf-8", errors="replace", timeout=30)
            if job_id in self._cancelled:
                return self._mark_cancelled(job_id)
            if probe_res.returncode != 0:
                raise RuntimeError(f"FFprobe 校验失败：{(probe_res.stderr or '').strip()[:240]}")
            probe_data = json.loads(probe_res.stdout or "{}")
            streams = probe_data.get("streams") or []
            v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
            if not v_stream or not int(v_stream.get("width") or 0) or not int(v_stream.get("height") or 0):
                raise RuntimeError("FFprobe 未检测到有效视频轨，拒绝标记完成。")
            if job.get("export_size") and (v_stream["width"], v_stream["height"]) != tuple(job["export_size"]):
                raise RuntimeError("Tela 导出的成片尺寸与项目生成设置不一致。")
            if job.get("execution") == "native-batch":
                if (int(v_stream.get("nb_frames") or 0) != round(job["duration"] * 24)
                        or abs(float(v_stream.get("duration") or 0) - job["duration"]) > 1 / 24):
                    raise RuntimeError("Tela 成片帧数或时长不符，已保留原始视频。")
                if job["audio"] != "none":
                    audio = next((s for s in streams if s.get("codec_type") == "audio"), {})
                    if int(audio.get("channels", 0)) != 2 or abs(float(audio.get("duration") or 0) - job["duration"]) > .1:
                        raise RuntimeError("Tela 同步音轨缺失或时长不符，已保留原始视频。")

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
