"""Remote Google Colab Pro (Linux Tela · H3 Ref2VA) video generation runner.

Completely isolated from local GPU / ComfyUI / local Windows `tela.exe`:
  - NEVER acquires `LOCAL_GPU_GENERATION_LOCK`
  - NEVER calls `free_local_comfyui_memory()`
  - Persists config in `data/colab_tela_config.json` with atomic replace and token masking
  - Uploads 0–8 local reference images via HTTPS multipart/form-data to the Colab worker
  - Polls remote job progress and downloads finished MP4 into `assets/output/`
"""
from __future__ import annotations

import hashlib
import json
import mimetypes
import os
import queue
import re
import shutil
import threading
import time
import urllib.parse
import uuid
from typing import Any, Callable, Dict, List, Optional, Tuple

import httpx

import tela_runner as _tr


COLAB_TELA_MODEL_REF2VA = "tela-ref2va-int8"
COLAB_TELA_DEFAULT_CHECKPOINT = "minimax_h3_ref2va_pruned_int8_convrot.safetensors"
COLAB_TELA_DEFAULT_TEXT_ENCODER = "qwen3vl_32b_minimax_h3_int4.safetensors"
COLAB_TELA_DEFAULT_TURBO_LORA = "minimax_h3_turbo_v4_step600_ema_pruned_comfyui.safetensors"

_STAGE_LABELS: Dict[str, str] = {
    "queued": "排队等待远程 Colab GPU",
    "uploading": "上传参考图至 Colab Pro",
    "loading": "Colab 加载 Ref2VA 权重",
    "sampling": "Colab GPU 采样生成中",
    "decoding": "Colab VAE 解码中",
    "exporting": "Colab FFmpeg 封装中",
    "probing": "Colab 成片校验中",
    "downloading": "从 Colab 下载成片中",
    "succeeded": "已完成",
    "failed": "失败",
    "cancelled": "已取消",
}


def now_ms() -> int:
    return int(time.time() * 1000)


def normalize_server_url(raw: str) -> str:
    s = str(raw or "").strip().rstrip("/")
    if not s:
        return ""
    parsed = urllib.parse.urlparse(s)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("Colab Pro 隧道地址须为有效的 http:// 或 https:// 地址（例如 https://xxxx.trycloudflare.com）。")
    return s


def default_colab_tela_config(runtime_dir: str) -> Dict[str, Any]:
    rt = os.path.abspath(runtime_dir)
    return {
        "server_url": "",
        "auth_token": "",
        "model": COLAB_TELA_MODEL_REF2VA,
        "megapixels": 1.0,
        "audio": "generate",
        "vram_budget": "auto",
        "spark": "on",
        "checkpoint": COLAB_TELA_DEFAULT_CHECKPOINT,
        "text_encoder": COLAB_TELA_DEFAULT_TEXT_ENCODER,
        "lora": COLAB_TELA_DEFAULT_TURBO_LORA,
        "lora_weight": "1.0",
        "lora_mode": "fold",
        "lora2": "",
        "lora2_weight": "0.4",
        "lora2_mode": "fold",
        "sampler": "euler",
        "cfg": 1.0,
        "shift": "6/3",
        "steps": 8,
        "knots": "",
        "ref_modifier": "match",
        "output_dir": os.path.join(rt, "output", "colab-tela-jobs"),
    }


def _merge_colab_config(base: Dict[str, Any], incoming: Dict[str, Any]) -> Dict[str, Any]:
    merged = json.loads(json.dumps(base))
    if not isinstance(incoming, dict):
        return merged

    if "server_url" in incoming and incoming["server_url"] is not None:
        merged["server_url"] = normalize_server_url(str(incoming["server_url"]))

    if incoming.get("clear_auth_token"):
        merged["auth_token"] = ""
    elif "auth_token" in incoming and incoming["auth_token"] is not None:
        token_val = str(incoming["auth_token"]).strip()
        if token_val:
            merged["auth_token"] = token_val

    str_keys = (
        "audio", "vram_budget", "spark", "checkpoint", "text_encoder",
        "lora", "lora_weight", "lora_mode", "lora2", "lora2_weight", "lora2_mode",
        "sampler", "shift", "knots", "ref_modifier", "output_dir",
    )
    for k in str_keys:
        if k in incoming and incoming[k] is not None:
            merged[k] = str(incoming[k]).strip()

    if "megapixels" in incoming and incoming["megapixels"] not in (None, ""):
        try:
            mp = float(incoming["megapixels"])
            merged["megapixels"] = max(0.5, min(1.5, round(mp, 2)))
        except (TypeError, ValueError):
            pass

    if "cfg" in incoming and incoming["cfg"] not in (None, ""):
        try:
            merged["cfg"] = float(incoming["cfg"])
        except (TypeError, ValueError):
            pass

    if "steps" in incoming:
        raw_steps = incoming["steps"]
        if raw_steps in (None, ""):
            merged["steps"] = None
        else:
            try:
                merged["steps"] = max(1, min(60, int(raw_steps)))
            except (TypeError, ValueError):
                pass

    merged["model"] = COLAB_TELA_MODEL_REF2VA
    if merged["audio"] not in ("generate", "none"):
        merged["audio"] = "generate"
    if merged["spark"] not in ("on", "off"):
        merged["spark"] = "on"
    if merged["ref_modifier"] not in ("match", "max", "none"):
        merged["ref_modifier"] = "match"
    if not merged["vram_budget"]:
        merged["vram_budget"] = "auto"
    return merged


def mask_config_for_public(cfg: Dict[str, Any]) -> Dict[str, Any]:
    out = json.loads(json.dumps(cfg))
    has_token = bool(str(cfg.get("auth_token") or "").strip())
    out["auth_token"] = ""
    out["has_auth_token"] = has_token
    return out


def _auth_headers(token: str) -> Dict[str, str]:
    t = str(token or "").strip()
    return {"Authorization": f"Bearer {t}"} if t else {}


def _friendly_remote_error(exc_or_status: Any, server_url: str = "") -> str:
    if isinstance(exc_or_status, int):
        code = exc_or_status
        if code == 401:
            return "远程 Colab 鉴权失败（HTTP 401）：访问令牌 Token 不正确或未填写。"
        if code in (502, 503, 530):
            return f"远程 Colab 隧道暂不可达（HTTP {code}）：请确认 Colab 单元格 ⑤ 仍在运行，且隧道地址是最新的。"
        if code == 404:
            return "远程地址返回 HTTP 404：请确认填入的是 Colab Worker 根地址（不要带多余子路径）。"
        return f"远程 Colab 返回 HTTP {code}。"
    msg = str(exc_or_status or "")
    low = msg.lower()
    if "getaddrinfo" in low or "name or service not known" in low or "nodename" in low:
        return f"无法解析远程域名（{server_url}）：请检查 Cloudflare 隧道地址是否拼写正确或已过期。"
    if "timed out" in low or "timeout" in low:
        return "连接远程 Colab 超时：请确认 Colab 笔记本运行中，或稍后重试。"
    if "connection refused" in low or "connecterror" in low:
        return f"无法连接到远程 Colab（{server_url}）：请确认隧道正在运行且网络可达。"
    return f"远程 Colab 通信异常：{msg[:260]}"


class ColabTelaRunner:
    """Async remote Colab Pro Tela Ref2VA job manager (completely independent of local GPU)."""

    def __init__(
        self,
        runtime_dir: str,
        assets_output_dir: str,
        resolve_ref_path: Callable[[str], Optional[str]],
    ) -> None:
        self.runtime_dir = os.path.abspath(runtime_dir)
        self.assets_output_dir = os.path.abspath(assets_output_dir)
        self.resolve_ref_path = resolve_ref_path
        self.config_path = os.path.join(self.runtime_dir, "data", "colab_tela_config.json")
        self.jobs_path = os.path.join(self.runtime_dir, "data", "colab_tela_jobs.json")
        self._lock = threading.RLock()
        self._queue: "queue.Queue[str]" = queue.Queue()
        self._jobs: Dict[str, Dict[str, Any]] = {}
        self._idempotency: Dict[str, str] = {}
        self._cancelled: set[str] = set()
        self._load_jobs()
        self._worker = threading.Thread(target=self._worker_loop, name="colab-tela-client", daemon=True)
        self._worker.start()

    def load_config(self) -> Dict[str, Any]:
        base = default_colab_tela_config(self.runtime_dir)
        try:
            if os.path.isfile(self.config_path):
                with open(self.config_path, "r", encoding="utf-8") as f:
                    saved = json.load(f)
                if isinstance(saved, dict):
                    return _merge_colab_config(base, saved)
        except Exception:
            pass
        return base

    def public_config(self) -> Dict[str, Any]:
        return mask_config_for_public(self.load_config())

    def save_config(self, incoming: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        current = self.load_config()
        merged = _merge_colab_config(current, incoming or {})
        os.makedirs(os.path.dirname(self.config_path), exist_ok=True)
        tmp = f"{self.config_path}.{uuid.uuid4().hex[:6]}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(merged, f, ensure_ascii=False, indent=2)
        os.replace(tmp, self.config_path)
        return merged

    def reset_config_to_defaults(self) -> Dict[str, Any]:
        current = self.load_config()
        fresh = default_colab_tela_config(self.runtime_dir)
        fresh["server_url"] = current.get("server_url", "")
        fresh["auth_token"] = current.get("auth_token", "")
        return self.save_config(fresh)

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
                                job["stage"] = "failed"
                                job["error"] = "画布服务已重启，原未完成的远程 Colab 任务已停止，请重新生成。"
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

    def test_connection(self, override_cfg: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        try:
            cfg = _merge_colab_config(self.load_config(), override_cfg or {}) if override_cfg else self.load_config()
        except ValueError as exc:
            return {"ok": False, "ready": False, "error": str(exc), "issues": [str(exc)]}

        server_url = str(cfg.get("server_url") or "").strip()
        if not server_url:
            msg = "请先填写 Colab Pro 隧道地址（例如 https://xxxx.trycloudflare.com）。"
            return {"ok": False, "ready": False, "error": msg, "issues": [msg]}

        headers = _auth_headers(str(cfg.get("auth_token") or ""))
        t0 = time.monotonic()
        try:
            with httpx.Client(timeout=15.0, follow_redirects=True) as client:
                resp = client.get(f"{server_url}/health", headers=headers)
        except Exception as exc:
            err = _friendly_remote_error(exc, server_url)
            return {"ok": False, "ready": False, "server_url": server_url, "error": err, "issues": [err]}

        latency_ms = int(round((time.monotonic() - t0) * 1000))
        if resp.status_code != 200:
            err = _friendly_remote_error(resp.status_code, server_url)
            return {"ok": False, "ready": False, "server_url": server_url, "latency_ms": latency_ms, "error": err, "issues": [err]}

        try:
            data = resp.json()
        except Exception:
            err = "远程地址未返回有效的 JSON /health 响应，请检查是否为 Colab Tela Worker 地址。"
            return {"ok": False, "ready": False, "server_url": server_url, "latency_ms": latency_ms, "error": err, "issues": [err]}

        return {
            "ok": True,
            "ready": bool(data.get("ready")),
            "server_url": server_url,
            "latency_ms": latency_ms,
            "gpu": data.get("gpu") or "",
            "vram_total_gb": data.get("vram_total_gb") or 0,
            "vram_free_gb": data.get("vram_free_gb") or 0,
            "driver_version": data.get("driver_version") or "",
            "tela_version": data.get("tela_version") or "",
            "ffmpeg_ok": bool(data.get("ffmpeg_ok")),
            "ffprobe_ok": bool(data.get("ffprobe_ok")),
            "models": data.get("models") or {},
            "missing_required": data.get("missing_required") or [],
            "active_job_id": data.get("active_job_id") or "",
            "queue_size": int(data.get("queue_size") or 0),
            "issues": data.get("issues") or [],
            "error": "",
        }

    def submit_job(
        self,
        *,
        prompt: str,
        model: str = COLAB_TELA_MODEL_REF2VA,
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
            raise ValueError("远程 Colab Tela 生成需要视频提示词。")

        idem = str(idempotency_key or "").strip()
        with self._lock:
            if idem and idem in self._idempotency:
                existing = self._jobs.get(self._idempotency[idem])
                if existing and existing.get("status") in ("queued", "running", "succeeded"):
                    return self._public_job(existing)

        cfg = self.load_config()
        server_url = str(cfg.get("server_url") or "").strip()
        if not server_url:
            raise ValueError("尚未配置远程 Colab Pro 隧道地址。请在「生成线路 → 远程 Colab Pro」填写并保存。")

        effective_opts: Dict[str, Any] = {
            "checkpoint": cfg.get("checkpoint") or COLAB_TELA_DEFAULT_CHECKPOINT,
            "text_encoder": cfg.get("text_encoder") or COLAB_TELA_DEFAULT_TEXT_ENCODER,
            "lora": cfg.get("lora") or "",
            "lora_weight": cfg.get("lora_weight") or "1.0",
            "lora_mode": cfg.get("lora_mode") or "fold",
            "lora2": cfg.get("lora2") or "",
            "lora2_weight": cfg.get("lora2_weight") or "0.4",
            "lora2_mode": cfg.get("lora2_mode") or "fold",
            "sampler": cfg.get("sampler") or "euler",
            "cfg": cfg.get("cfg", 1.0),
            "shift": cfg.get("shift") or "6/3",
            "steps": cfg.get("steps"),
            "knots": cfg.get("knots") or "",
            "vram_budget": cfg.get("vram_budget") or "auto",
            "spark": cfg.get("spark") or "on",
            "ref_modifier": cfg.get("ref_modifier") or "match",
        }
        if isinstance(options, dict):
            for k in (
                "checkpoint", "text_encoder", "lora", "lora_weight", "lora_mode",
                "lora2", "lora2_weight", "lora2_mode", "sampler", "cfg", "shift",
                "knots", "steps", "vram_budget", "spark", "ref_modifier",
            ):
                if k in options and options[k] is not None and options[k] != "":
                    effective_opts[k] = options[k]
                elif k in ("lora", "lora2", "knots") and k in options and options[k] == "":
                    effective_opts[k] = ""

        ref_paths: List[str] = []
        if images:
            if len(images) > 8:
                raise ValueError("远程 Colab Tela Ref2VA 最多支持 8 张参考图。")
            for idx, ref in enumerate(images, 1):
                url = ref.get("url", "") if isinstance(ref, dict) else str(ref or "")
                resolved = self.resolve_ref_path(url)
                if not resolved or not os.path.isfile(resolved):
                    raise FileNotFoundError(f"参考图 {idx} 本地文件不可用：{url}")
                ref_paths.append(os.path.abspath(resolved))

        sec = max(1.0, min(15.0, float(duration or 5.0)))
        size_tier = str((options or {}).get("size_tier") or "standard")
        custom_size = str((options or {}).get("custom_size") or "")
        width, height = _tr.resolve_size(aspect_ratio, size_tier, custom_size)
        export_size = None
        requested_size = (options or {}).get("export_size")
        if requested_size:
            match = re.fullmatch(r"(\d{3,4})x(\d{3,4})", str(requested_size))
            ratio = re.fullmatch(r"([1-9]\d*):([1-9]\d*)", aspect_ratio)
            if not match or not ratio:
                raise ValueError("Colab Tela 成片尺寸或比例无效。")
            export_width, export_height = (int(dim) for dim in match.groups())
            rw, rh = (int(dim) for dim in ratio.groups())
            if (export_width % 2 or export_height % 2 or export_width * rh != export_height * rw
                    or not 0 <= width - export_width < 32 or not 0 <= height - export_height < 32):
                raise ValueError("Colab Tela 成片尺寸须符合项目比例，且每边最多裁切 31 像素。")
            export_size = [export_width, export_height]

        frames = _tr.native_frames_for_seconds(sec)
        final_seed = int(seed) if seed is not None and str(seed).strip() != "" else (int(uuid.uuid4().hex[:8], 16) % 2147483647)
        audio_pref = str((options or {}).get("audio") or cfg.get("audio") or "generate").lower()
        audio_mode = "none" if (not generate_audio or audio_pref == "none") else "generate"

        job_id = f"ctela_{uuid.uuid4().hex[:16]}"
        stamp = time.strftime("%Y%m%d-%H%M%S")
        output_root = os.path.abspath(str(cfg.get("output_dir") or os.path.join(self.runtime_dir, "output", "colab-tela-jobs")))
        job_dir = os.path.join(output_root, f"{stamp}_{job_id}")
        os.makedirs(job_dir, exist_ok=True)
        final_output = os.path.join(job_dir, f"final_{int(round(sec))}s.mp4")

        job = {
            "task_id": job_id,
            "remote_job_id": "",
            "server_url": server_url,
            "status": "queued",
            "stage": "queued",
            "model": COLAB_TELA_MODEL_REF2VA,
            "mode": "ref2va",
            "prompt": prompt_text,
            "duration": sec,
            "frames": frames,
            "width": width,
            "height": height,
            "aspect_ratio": aspect_ratio,
            "export_size": export_size,
            "seed": final_seed,
            "audio": audio_mode,
            "ref_count": len(ref_paths),
            "ref_paths": ref_paths,
            "options": effective_opts,
            "job_dir": job_dir,
            "final_output": final_output,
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
            json.dump({k: v for k, v in job.items() if k not in ("log_tail",)}, f, ensure_ascii=False, indent=2)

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
        remote_id = ""
        server_url = ""
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return None
            if job["status"] in ("succeeded", "failed", "cancelled"):
                return self._public_job(job)
            self._cancelled.add(job_id)
            remote_id = str(job.get("remote_job_id") or "")
            server_url = str(job.get("server_url") or "")
            if job["status"] == "queued":
                job["status"] = "cancelled"
                job["stage"] = "cancelled"
                job["error"] = "任务已手动取消。"
                job["finished_at"] = now_ms()
        if remote_id and server_url:
            try:
                headers = _auth_headers(str(self.load_config().get("auth_token") or ""))
                with httpx.Client(timeout=8.0, follow_redirects=True) as client:
                    client.post(f"{server_url}/jobs/{remote_id}/cancel", headers=headers)
            except Exception:
                pass
        self._save_jobs()
        return self.get_job(job_id)

    def _public_job(self, job: Dict[str, Any]) -> Dict[str, Any]:
        started = job.get("started_at") or job.get("created_at") or now_ms()
        ended = job.get("finished_at") or now_ms()
        elapsed_sec = round(max(0.0, (ended - started) / 1000.0), 1)
        stage = job.get("stage") or job["status"]
        payload: Dict[str, Any] = {
            "task_id": job["task_id"],
            "remote_job_id": job.get("remote_job_id") or "",
            "status": job["status"],
            "stage": stage,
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
                "stage": stage,
                "label": _STAGE_LABELS.get(stage, stage),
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
                        job["error"] = f"远程 Colab 任务异常：{exc}"
                        job["finished_at"] = now_ms()
                self._save_jobs()
            finally:
                self._queue.task_done()

    def _mark_cancelled(self, job_id: str) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job:
                job["status"] = "cancelled"
                job["stage"] = "cancelled"
                job["error"] = "任务已手动取消。"
                job["finished_at"] = now_ms()
        self._save_jobs()

    def _execute_job(self, job_id: str) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job or job["status"] != "queued" or job_id in self._cancelled:
                return
            job["status"] = "running"
            job["stage"] = "uploading"
            job["started_at"] = now_ms()
        self._save_jobs()

        cfg = self.load_config()
        server_url = str(job.get("server_url") or cfg.get("server_url") or "").strip()
        headers = _auth_headers(str(cfg.get("auth_token") or ""))

        remote_payload = {
            "prompt": job["prompt"],
            "duration": job["duration"],
            "width": job["width"],
            "height": job["height"],
            "frames": job["frames"],
            "seed": job["seed"],
            "audio": job["audio"],
            "export_size": job.get("export_size"),
            "options": job.get("options") or {},
        }

        open_files = []
        try:
            if job_id in self._cancelled:
                return self._mark_cancelled(job_id)

            files: List[Tuple[str, Tuple[str, Any, str]]] = []
            for idx, rpath in enumerate(job.get("ref_paths") or [], 1):
                ext = os.path.splitext(rpath)[1].lower() or ".png"
                mime = mimetypes.guess_type(rpath)[0] or "image/png"
                fh = open(rpath, "rb")
                open_files.append(fh)
                files.append(("refs", (f"ref_{idx:02d}{ext}", fh, mime)))

            with httpx.Client(timeout=httpx.Timeout(120.0, connect=20.0), follow_redirects=True) as client:
                resp = client.post(
                    f"{server_url}/jobs",
                    headers=headers,
                    data={"payload": json.dumps(remote_payload, ensure_ascii=False)},
                    files=files if files else None,
                )
            if resp.status_code != 200:
                detail = ""
                try:
                    detail = str((resp.json() or {}).get("detail") or "")
                except Exception:
                    detail = (resp.text or "")[:200]
                err = _friendly_remote_error(resp.status_code, server_url)
                if detail:
                    err = f"{err} {detail}"
                raise RuntimeError(err)
            submitted = resp.json()
            remote_job_id = str(submitted.get("job_id") or "")
            if not remote_job_id:
                raise RuntimeError("远程 Colab Worker 未返回有效的 job_id。")
        except Exception as exc:
            if job_id in self._cancelled:
                return self._mark_cancelled(job_id)
            raise RuntimeError(_friendly_remote_error(exc, server_url) if isinstance(exc, httpx.HTTPError) else str(exc)) from exc
        finally:
            for fh in open_files:
                try:
                    fh.close()
                except Exception:
                    pass

        with self._lock:
            job["remote_job_id"] = remote_job_id
            job["stage"] = str(submitted.get("stage") or "queued")
            job["log_tail"] = [f"[canvas] 已提交至 Colab Pro，远程任务 ID：{remote_job_id}"]
        self._save_jobs()

        # Poll remote job status until terminal
        consecutive_errors = 0
        remote_data: Dict[str, Any] = {}
        while True:
            if job_id in self._cancelled:
                try:
                    with httpx.Client(timeout=8.0, follow_redirects=True) as client:
                        client.post(f"{server_url}/jobs/{remote_job_id}/cancel", headers=headers)
                except Exception:
                    pass
                return self._mark_cancelled(job_id)

            time.sleep(2.5)
            try:
                with httpx.Client(timeout=20.0, follow_redirects=True) as client:
                    r = client.get(f"{server_url}/jobs/{remote_job_id}", headers=headers)
                if r.status_code == 404:
                    raise RuntimeError("远程 Colab 已找不到原任务记录（可能已重启或清理）。")
                if r.status_code != 200:
                    consecutive_errors += 1
                    if consecutive_errors >= 6:
                        raise RuntimeError(_friendly_remote_error(r.status_code, server_url))
                    continue
                remote_data = r.json()
                consecutive_errors = 0
            except RuntimeError:
                raise
            except Exception as exc:
                consecutive_errors += 1
                if consecutive_errors >= 6:
                    raise RuntimeError(_friendly_remote_error(exc, server_url)) from exc
                continue

            r_status = str(remote_data.get("status") or "")
            r_stage = str(remote_data.get("stage") or r_status)
            with self._lock:
                job["stage"] = r_stage if r_status not in ("succeeded", "failed", "cancelled") else r_status
                if isinstance(remote_data.get("log_tail"), list):
                    job["log_tail"] = remote_data["log_tail"][-16:]
                if remote_data.get("probe"):
                    job["probe"] = remote_data["probe"]
            if r_status == "succeeded":
                break
            if r_status == "cancelled":
                return self._mark_cancelled(job_id)
            if r_status == "failed":
                raise RuntimeError(str(remote_data.get("error") or "远程 Colab Tela 渲染失败。"))

        # Download MP4 from Colab Worker into local job dir & assets/output
        with self._lock:
            job["stage"] = "downloading"
        tmp_path = f"{job['final_output']}.tmp"
        try:
            with httpx.Client(timeout=httpx.Timeout(180.0, connect=20.0), follow_redirects=True) as client:
                with client.stream("GET", f"{server_url}/jobs/{remote_job_id}/video", headers=headers) as stream:
                    if stream.status_code != 200:
                        raise RuntimeError(_friendly_remote_error(stream.status_code, server_url))
                    total = 0
                    with open(tmp_path, "wb") as out_f:
                        for chunk in stream.iter_bytes(chunk_size=1024 * 256):
                            if job_id in self._cancelled:
                                raise InterruptedError("cancelled")
                            if chunk:
                                out_f.write(chunk)
                                total += len(chunk)
            if total <= 1024:
                raise RuntimeError(f"下载的远程成片文件异常过小（{total} 字节）。")
            os.replace(tmp_path, job["final_output"])
        except InterruptedError:
            try:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
            except Exception:
                pass
            return self._mark_cancelled(job_id)
        except Exception:
            try:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
            except Exception:
                pass
            raise

        os.makedirs(self.assets_output_dir, exist_ok=True)
        stable_hash = hashlib.sha256(job_id.encode("utf-8")).hexdigest()[:24]
        published_name = f"colab_tela_video_{stable_hash}.mp4"
        published_path = os.path.join(self.assets_output_dir, published_name)
        shutil.copy2(job["final_output"], published_path)
        video_url = f"/assets/output/{published_name}"

        with self._lock:
            job["status"] = "succeeded"
            job["stage"] = "succeeded"
            job["video_url"] = video_url
            job["probe"] = remote_data.get("probe") or job.get("probe")
            job["finished_at"] = now_ms()
        self._save_jobs()
