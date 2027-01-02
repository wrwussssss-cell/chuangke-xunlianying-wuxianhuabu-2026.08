# -*- coding: utf-8 -*-
"""智能体 3 · 统一生成任务内核。

职责：任务字典持久化、幂等、五种状态、双线路适配器、能力预检、原任务取回。
不依赖 main.py，可在独立工作区 3012 运行；正式版把 router 挂到画布 3000 即可。
"""
from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import logging
import os
import re
import threading
import time
import uuid
from pathlib import Path
from contextvars import ContextVar
from typing import Any, Dict, List, Optional, Tuple

HERE = Path(__file__).resolve().parent
DATA_ROOT = HERE / "data" / "drama-c"
CANVAS_BASE_URL = os.getenv("CANVAS_BASE_URL", f"http://127.0.0.1:{os.getenv('PORT', '3000')}").rstrip("/")
BASE_A_URL = os.getenv("DRAMA_BASE_A_URL", "http://127.0.0.1:3010").rstrip("/")
BASE_B_URL = os.getenv("DRAMA_BASE_B_URL", "http://127.0.0.1:3011").rstrip("/")
LOG = logging.getLogger(__name__)
LOCK = threading.RLock()
CANVAS_REQUEST = ContextVar("drama_canvas_request", default=None)


def canvas_client(timeout):
    import httpx
    active = CANVAS_REQUEST.get()
    if active is None:
        return httpx.AsyncClient(timeout=timeout)
    app, cookie = active
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        cookies={getattr(app.state, "canvas_auth_cookie", "infinite_canvas_auth"): cookie},
        timeout=timeout,
    )

def is_chenyu_video(purpose, route):
    return purpose == "video" and route.get("providerKind") == "api" and route.get("providerId") == "chenyu"

def is_tela_video(purpose, route):
    return purpose == "video" and route.get("providerKind") in ("api", "tela") and route.get("providerId") == "tela"

def is_colab_tela_video(purpose, route):
    return purpose == "video" and route.get("providerKind") in ("api", "colab-tela") and route.get("providerId") == "colab-tela"

def is_any_tela_video(purpose, route):
    return is_tela_video(purpose, route) or is_colab_tela_video(purpose, route)

COMFY_H3_RATIOS = {
    "1:1": "1:1 (Square)",
    "2:3": "2:3 (Portrait Photo)",
    "3:2": "3:2 (Photo)",
    "3:4": "3:4 (Portrait Standard)",
    "4:3": "4:3 (Standard)",
    "9:16": "9:16 (Portrait Widescreen)",
    "16:9": "16:9 (Widescreen)",
    "21:9": "21:9 (Ultrawide)",
}

def comfy_h3_frames(seconds: float) -> int:
    import math
    sec = max(1.0, min(20.0, float(seconds or 5.0)))
    raw = max(1, math.ceil(24.0 * sec - 5.0))
    return 17 * math.ceil(raw / 17.0) + 5


PURPOSES = ("asset-image", "storyboard-image", "video")
STATUS_LABELS = {
    "queued": "排队中",
    "running": "生成中",
    "succeeded": "已生成",
    "failed": "生成失败",
    "restorable": "已生成待取回",
    "needs-check": "待核对·无回执",
}
TERMINAL = {"succeeded", "failed"}

# 线路能力：真机接入时由 /api/workflows 与 /api/providers 覆盖这些默认值
DEFAULT_CAPABILITIES: Dict[str, Dict[str, Dict[str, Any]]] = {
    "comfyui": {
        "asset-image": {"maxReferenceImages": 5, "allowedAspectRatios": ["1:1", "3:4", "4:3", "9:16", "16:9"], "durationSec": None, "supportsAudio": False, "supportsVideoInput": False},
        "storyboard-image": {"maxReferenceImages": 5, "allowedAspectRatios": ["1:1", "3:4", "4:3", "9:16", "16:9"], "durationSec": None, "supportsAudio": False, "supportsVideoInput": False},
        "video": {"maxReferenceImages": 8, "allowedAspectRatios": ["16:9", "9:16", "1:1"], "durationSec": {"min": 1, "max": 15}, "supportsAudio": True, "supportsVideoInput": False},
    },
    "api": {
        "asset-image": {"maxReferenceImages": 3, "allowedAspectRatios": ["1:1", "3:4", "4:3", "9:16", "16:9"], "durationSec": None, "supportsAudio": False, "supportsVideoInput": False},
        "storyboard-image": {"maxReferenceImages": 3, "allowedAspectRatios": ["1:1", "3:4", "4:3", "9:16", "16:9"], "durationSec": None, "supportsAudio": False, "supportsVideoInput": False},
        "video": {"maxReferenceImages": 2, "allowedAspectRatios": ["16:9", "9:16"], "durationSec": {"min": 5, "max": 10}, "supportsAudio": True, "supportsVideoInput": True},
    },
}


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:20]}"


def owner_key(account: Optional[str]) -> str:
    return hashlib.sha256((account or "local-owner").encode("utf-8")).hexdigest()[:16]


def now_ms() -> int:
    return int(time.time() * 1000)


def deep(obj: Any) -> Any:
    return copy.deepcopy(obj)


class ApiError(Exception):
    def __init__(self, code: str, message: str, status: int = 400, details: Any = None):
        super().__init__(message)
        self.code, self.message, self.status, self.details = code, message, status, details


class Store:
    """按账号分目录的原子 JSON 存储。"""

    def __init__(self, owner: str):
        self.owner = owner
        self.dir = DATA_ROOT / owner
        self.dir.mkdir(parents=True, exist_ok=True)

    def path(self, name: str) -> Path:
        return self.dir / f"{name}.json"

    def read(self, name: str, default: Any) -> Any:
        p = self.path(name)
        if not p.exists():
            return deep(default)
        try:
            with LOCK:
                return json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            return deep(default)

    def write(self, name: str, obj: Any) -> None:
        p, tmp = self.path(name), self.path(name + ".tmp")
        with LOCK:
            tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")
            # Windows 上短暂打开目标文件的读取者可能阻止原子替换。
            # 只重试同一个完整临时文件，计划等待共 55 ms，禁止回退到原地覆盖。
            for delay in (0.005, 0.01, 0.015, 0.025, None):
                try:
                    os.replace(tmp, p)
                    return
                except OSError as exc:
                    if delay is None or getattr(exc, "winerror", None) not in (5, 32, 33):
                        raise
                    time.sleep(delay)


def redact(obj: Any) -> Any:
    """回执只留脱敏信息，任何 api_key / token 字段都不得落盘或回显。"""
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            if re.search(r"(api[_-]?key|token|secret|password|authorization)", str(k), re.I):
                out[k] = "***"
            else:
                out[k] = redact(v)
        return out
    if isinstance(obj, list):
        return [redact(x) for x in obj]
    return obj


class GenerationEngine:
    """统一生成任务：提交 / 查询 / 取回 / 预检 / 双线路真实提交。"""

    def __init__(self, owner: str):
        self.owner = owner
        self.store = Store(owner)
        self.jobs: Dict[str, Dict[str, Any]] = self.store.read("jobs", {})
        self.index: Dict[str, str] = self.store.read("job_index", {})
        self.routes: Dict[str, Dict[str, Any]] = self.store.read("routes", {})
        self._mock_tasks: set = set()
        self._real_poll_tasks: Dict[str, asyncio.Task] = {}
        self._requests: Dict[str, int] = {}
        # 仅表示内存比磁盘新，不能随 jobs.json 一起持久化。
        self._unsaved_receipts = set()

    def job_in_flight(self, job_id: str) -> bool:
        poll = self._real_poll_tasks.get(job_id)
        return job_id in self._requests or bool(poll and not poll.done())

    async def _track_request(self, job_id, operation, *args):
        # 取回期间磁盘可能仍显示已失败或待取回。只标记在途请求，不持锁等待网络。
        with LOCK:
            if job_id not in self.jobs:
                raise ApiError("JOB_NOT_FOUND", "任务不存在", 404)
            self._requests[job_id] = self._requests.get(job_id, 0) + 1
        try:
            return await operation(job_id, *args)
        finally:
            with LOCK:
                self._requests[job_id] -= 1
                if not self._requests[job_id]:
                    del self._requests[job_id]

    # ---------- 持久化 ----------
    def save_jobs(self) -> None:
        with LOCK:
            self.store.write("jobs", self.jobs)
            self.store.write("job_index", self.index)
            # 两份都已保存。其他任务的完整写入也会带上此前待写的回执。
            self._unsaved_receipts.clear()

    def _persistence_notice(self, job_id: str) -> Dict[str, Any]:
        if job_id in self._unsaved_receipts:
            return {"persistencePending": True,
                    "persistenceNote": "回执尚未完整保存。请检查磁盘并按原任务取回，请勿重新派单。"}
        return {}

    def _save_receipt(self, job_id: str) -> bool:
        # 仅在持有 LOCK 且已有上游响应时使用。派单前的占位写入仍须成功。
        try:
            self.save_jobs()
            return True
        except OSError as exc:
            self._unsaved_receipts.add(job_id)
            LOG.warning("任务 %s 的回执尚未完整保存，保留原任务。%s", job_id, exc)
            return False

    async def _flush_receipt(self, job_id: str) -> None:
        # 仅在写入失败后由原协程补写，锁外等待共 3.75 秒，无常驻任务或跨循环引用。
        for delay in (0.25, 0.5, 1.0, 2.0):
            await asyncio.sleep(delay)
            with LOCK:
                if job_id not in self._unsaved_receipts:
                    return
                if self._save_receipt(job_id):
                    LOG.info("任务 %s 的回执已补写", job_id)
                    return
        # 已受理的订单不得降级到派发失败。后续保存或按原回执取回均能恢复。
        LOG.error("任务 %s 的回执仍未完整保存。请检查磁盘并按原任务取回，禁止重新派单。", job_id)

    def save_routes(self) -> None:
        self.store.write("routes", self.routes)

    def recover_on_boot(self) -> None:
        """重启恢复：有回执的按原线路待取回；无回执的运行中任务待人工核对。"""
        changed = False
        for job in self.jobs.values():
            if job.get("status") not in ("queued", "running"):
                continue
            if job.get("dispatchState") == "dispatching":
                # 派发中进程退出：不能假定上游未收到，按原回执核查，禁止自动重提。
                job["dispatchState"] = "dispatch-failed"
            is_local_comfy = str((job.get("route") or {}).get("providerKind") or "").lower() == "comfyui"
            if is_local_comfy:
                # 本地 ComfyUI 任务的 canvas_comfy_* 仅存于内存，服务重启后必然 404 且无云端计费风险；
                # 直接标为 COMFY_TASK_EXPIRED 失败，前端全自动/重试可自动清理旧占位并重新提交，杜绝死循环卡住。
                job["status"] = "failed"
                job["error"] = {"code": "COMFY_TASK_EXPIRED", "message": "画布服务已重启，原本地 ComfyUI 任务占位已自动清理，可重新生成。"}
                job["recoveryNote"] = "服务重启：本地 ComfyUI 内存任务已失效，已自动清理旧占位。"
            elif job.get("externalJobId") or job.get("receipt"):
                job["status"] = "restorable"
                job["recoveryNote"] = "服务重启：原任务有回执，按原线路查询取回，不重新提交。"
            else:
                job["status"] = "needs-check"
                job["recoveryNote"] = "服务重启：无提交回执，需人工核对后再决定是否新提交。"
            job["statusLabel"] = STATUS_LABELS[job["status"]]
            job.setdefault("timeline", []).append({"at": now_ms(), "status": job["status"], "note": "服务重启恢复"})
            job["updatedAt"] = now_ms()
            changed = True
        if changed:
            self.save_jobs()

    # ---------- 线路配置 ----------
    def get_routes(self, project_id: str) -> Dict[str, Any]:
        cfg = deep(self.routes.get(project_id) or {})
        for purpose in PURPOSES:
            cfg.setdefault(purpose, {"providerKind": None, "providerId": None, "modelId": None,
                                     "workflowBindingId": None, "routeRevision": 0, "enabled": False})
        cfg["projectId"] = project_id
        return cfg

    def set_routes(self, project_id: str, routes: Dict[str, Any]) -> Dict[str, Any]:
        with LOCK:
            current = self.routes.setdefault(project_id, {})
            for purpose in PURPOSES:
                if purpose not in routes:
                    continue
                incoming = routes[purpose]
                old = current.get(purpose) or {}
                new = {
                    "providerKind": incoming.get("providerKind") or old.get("providerKind"),
                    "providerId": incoming.get("providerId") or old.get("providerId"),
                    "modelId": incoming.get("modelId") or old.get("modelId"),
                    "workflowBindingId": incoming.get("workflowBindingId") or old.get("workflowBindingId"),
                    "enabled": bool(incoming.get("enabled", True)),
                    "routeRevision": int(old.get("routeRevision") or 0) + 1,
                    "updatedAt": now_ms(),
                }
                current[purpose] = new
            self.save_routes()
        return self.get_routes(project_id)

    def capabilities(self, purpose: str, provider_kind: str, provider_id: Optional[str] = None,
                     model_id: Optional[str] = None) -> Dict[str, Any]:
        if purpose not in PURPOSES:
            raise ApiError("INVALID_PAYLOAD", f"未知用途 {purpose}")
        if provider_kind not in ("comfyui", "api"):
            raise ApiError("INVALID_PAYLOAD", "providerKind 只能是 comfyui 或 api")
        caps = deep(DEFAULT_CAPABILITIES[provider_kind][purpose])
        caps.update({"purpose": purpose, "providerKind": provider_kind,
                     "providerId": provider_id, "modelId": model_id,
                     "credentialConfigured": True if provider_kind == "comfyui" else self._credential_configured(provider_id),
                     "costStatus": "local" if provider_kind == "comfyui" else "unknown"})
        if is_chenyu_video(purpose, caps):
            caps.update(minReferenceImages=0, maxReferenceImages=8, durationSec=None, supportsAudio=False)
        if is_tela_video(purpose, caps):
            is_fl2va = str(model_id or "") == "tela-fl2va-turbo8"
            caps.update(
                minReferenceImages=0,
                maxReferenceImages=0 if is_fl2va else 8,
                durationSec={"min": 1, "max": 15},
                supportsAudio=True,
                credentialConfigured=True,
                costStatus="local",
            )
        elif is_colab_tela_video(purpose, caps):
            caps.update(
                minReferenceImages=0,
                maxReferenceImages=8,
                durationSec={"min": 1, "max": 15},
                supportsAudio=True,
                credentialConfigured=True,
                costStatus="remote",
            )
        # 参考版工作包：双参考图模型不支持时必须在预检阶段就能拦住
        if provider_kind == "api" and model_id and re.search(r"(single|one[-_]?ref|no[-_]?ref)", model_id, re.I):
            caps["maxReferenceImages"] = 0
        return caps

    @staticmethod
    def _credential_configured(provider_id: Optional[str]) -> bool:
        active = CANVAS_REQUEST.get()
        if active is not None:
            return bool(provider_id and active[0].state.drama_credential_check(provider_id))
        if not provider_id:
            return False
        try:
            data = json.loads((HERE.parent / "data" / "api_providers.json").read_text(encoding="utf-8"))
            providers = data.get("providers", data) if isinstance(data, dict) else data
            for p in providers or []:
                if p.get("id") == provider_id:
                    return bool(p.get("api_key") or os.getenv(f"API_KEY_{str(provider_id).upper()}", ""))
            return bool(os.getenv(f"API_KEY_{str(provider_id).upper()}", ""))
        except Exception:
            return bool(os.getenv(f"API_KEY_{str(provider_id).upper()}", ""))

    # ---------- 预检 ----------
    def preflight_items(self, items: List[Dict[str, Any]], mock: bool = False) -> Dict[str, Any]:
        results, blocked = [], []
        for i, item in enumerate(items):
            code, message = None, None
            purpose = item.get("purpose")
            route = item.get("route") or {}
            refs = item.get("referenceImages") or []
            params = item.get("params") or {}
            orders = [r.get("order") for r in refs]
            if purpose not in PURPOSES:
                code, message = "INVALID_PAYLOAD", f"未知用途 {purpose}"
            elif not route.get("providerKind"):
                code, message = "ROUTE_NOT_CONFIGURED", "该用途尚未选择生成线路"
            elif len(set(orders)) != len(orders) or sorted(orders) != list(range(1, len(orders) + 1)):
                code, message = "REFERENCE_NOT_READY", "参考图顺序必须从 1 连续且不重复"
            else:
                caps = self.capabilities(purpose, route["providerKind"], route.get("providerId"), route.get("modelId"))
                if not mock and not caps.get("credentialConfigured") and route["providerKind"] == "api":
                    code, message = "CREDENTIAL_MISSING", "外部平台未配置 API Key，请在 API 设置中填写"
                elif len(refs) < caps.get("minReferenceImages", 0):
                    code, message = "REFERENCE_NOT_READY", f"该线路需要至少 {caps['minReferenceImages']} 张参考图"
                elif len(refs) > (sum(key in params["workflowBindings"] for key in (f"ref{i}" for i in range(8))) if route["providerKind"] == "comfyui" and params.get("workflowBindings") else caps["maxReferenceImages"]):
                    code, message = "MODEL_CAPABILITY_UNSUPPORTED", f"该线路最多支持 {caps['maxReferenceImages']} 张参考图，本次 {len(refs)} 张"
                elif (is_chenyu_video(purpose, route) or is_any_tela_video(purpose, route)) and not str(item.get("prompt") or "").strip():
                    code, message = "INVALID_PAYLOAD", "视频生成需要视频提示词"
                elif any(r.get("versionId") is None for r in refs):
                    code, message = "REFERENCE_NOT_READY", "参考素材缺少确定的版本，无法锁定生成快照"
                elif caps.get("durationSec") and params.get("durationSec") and not (
                    route["providerKind"] == "comfyui" and params.get("workflowBindings")
                ):
                    d = params["durationSec"]
                    rng = caps["durationSec"]
                    if d < rng["min"] or d > rng["max"]:
                        code, message = "MODEL_CAPABILITY_UNSUPPORTED", f"该线路时长支持 {rng['min']}–{rng['max']} 秒，本次 {d} 秒"
                elif params.get("audio") and not caps.get("supportsAudio"):
                    code, message = "MODEL_CAPABILITY_UNSUPPORTED", "所选线路不支持音频输入"
            entry = {"index": i, "target": item.get("target"), "purpose": purpose,
                     "ok": code is None, "code": code, "message": message}
            results.append(entry)
            if code:
                blocked.append(entry)
        return {"items": results, "blocked": blocked,
                "estimated": {"jobs": len(items) - len(blocked), "blocked": len(blocked), "costStatus": "unknown"}}

    # ---------- 提交 ----------
    def submit(self, payload: Dict[str, Any], mock_status: Optional[str] = None) -> Tuple[Dict[str, Any], bool]:
        required = ["projectId", "target", "purpose", "prompt", "route", "idempotencyKey", "inputRevision"]
        if is_chenyu_video(payload.get("purpose"), payload.get("route") or {}):
            # Existing video orders can be recovered with their original idempotency key.
            # Preflight requires a prompt for every new Chenyu submission.
            required.remove("prompt")
        if payload.get("purpose") != "asset-image":
            required.append("episodeId")
        missing = [k for k in required if payload.get(k) in (None, "", {})]
        if missing:
            raise ApiError("INVALID_PAYLOAD", f"缺少必填字段：{', '.join(missing)}", details={"missing": missing})
        key = str(payload["idempotencyKey"])
        with LOCK:
            old_id = self.index.get(key)
            if old_id and old_id in self.jobs:
                # 幂等命中：不推进状态、不派发上游，直接返回原任务回执。
                return self.get(old_id), True
            pre = self.preflight_items([payload], mock=bool(mock_status))
            if pre["blocked"]:
                b = pre["blocked"][0]
                raise ApiError(b["code"], b["message"], details={"target": b.get("target")})
            job_id = new_id("job")
            snapshot = {
                "prompt": payload.get("prompt") or "",
                "referenceImages": redact(deep(payload.get("referenceImages") or [])),
                "params": deep(payload.get("params") or {}),
                "inputRevision": payload["inputRevision"],
                "route": redact(deep(payload["route"])),
                "promptRevision": payload.get("promptRevision"),
                "assetVersionIds": [r.get("versionId") for r in (payload.get("referenceImages") or [])],
            }
            status = mock_status if mock_status in STATUS_LABELS else "queued"
            record = {
                "jobId": job_id,
                "ownerKey": self.owner,
                "projectId": payload["projectId"],
                "episodeId": payload.get("episodeId") or None,
                "target": deep(payload["target"]),
                "purpose": payload["purpose"],
                "route": redact(deep(payload["route"])),
                "params": deep(payload.get("params") or {}),
                "idempotencyKey": key,
                "inputSnapshotId": "snap_" + hashlib.sha256(key.encode()).hexdigest()[:12],
                "inputSnapshot": snapshot,
                "submittedBy": payload.get("submittedBy") or "manual",
                "clientContract": deep(payload.get("clientContract")) if payload.get("clientContract") else None,
                "scopeRevision": payload.get("scopeRevision"),
                "confirmedScope": deep(payload.get("confirmedScope")) if payload.get("confirmedScope") else None,
                "dispatchState": "mock" if mock_status else "not-dispatched",
                "upstreamCalls": 0,
                "status": status,
                "statusLabel": STATUS_LABELS[status],
                "externalJobId": None,
                "resultMedia": [],
                "error": None,
                "receipt": None,
                "timeline": [{"at": now_ms(), "status": status, "note": "提交"}],
                "mock": bool(mock_status),
                "createdAt": now_ms(),
                "updatedAt": now_ms(),
                "queuedAhead": 0,
            }
            if status == "restorable":
                ext = f"remote_{uuid.uuid4().hex[:8]}"
                record["externalJobId"] = ext
                record["receipt"] = {"kind": payload["route"]["providerKind"], "externalJobId": ext,
                                     "receivedAt": now_ms(), "raw": redact({"code": 0, "state": "completed"})}
                record["recovery"] = {"canRetrieve": True,
                                      "originalRoute": deep(payload["route"]),
                                      "message": "远端任务已完成，按原线路取回，不会重新生成。"}
            if status == "failed":
                record["error"] = {"code": payload.get("mockErrorCode") or "UPSTREAM_FAILED",
                                   "message": payload.get("mockErrorMessage") or "上游生成失败；未自动更换平台重试。"}
            self.jobs[job_id] = record
            self.index[key] = job_id
            self.save_jobs()
        if record["mock"]:
            asyncio.create_task(self._advance(job_id, status))
        return deep(record), False

    async def _advance(self, job_id: str, status: str) -> None:
        """模拟状态推进：queued → running → succeeded。"""
        delays = {"queued": (0.7, 1.4), "running": (1.4,)}
        for step, delay in enumerate(delays.get(status, ())):
            await asyncio.sleep(delay)
            with LOCK:
                job = self.jobs.get(job_id)
                if not job or job["status"] in TERMINAL or job["status"] == "restorable":
                    return
                job["status"] = "running" if step == 0 and status == "queued" else "succeeded"
                job["statusLabel"] = STATUS_LABELS[job["status"]]
                if job["status"] == "succeeded":
                    job["resultMedia"] = self._mock_media(job)
                    job["externalJobId"] = job.get("externalJobId") or f"local_{uuid.uuid4().hex[:8]}"
                    if not job.get("receipt"):
                        job["receipt"] = {"kind": job["route"]["providerKind"],
                                          "externalJobId": job["externalJobId"], "receivedAt": now_ms()}
                job.setdefault("timeline", []).append({"at": now_ms(), "status": job["status"]})
                job["updatedAt"] = now_ms()
                self.save_jobs()

    @staticmethod
    def _mock_media(job: Dict[str, Any]) -> List[Dict[str, Any]]:
        purpose = job["purpose"]
        tid = re.sub(r"[^A-Za-z0-9_-]", "", str(job["target"].get("targetId") or "item"))[:24]
        ver = f"ver_{uuid.uuid4().hex[:6]}"
        if purpose == "video":
            return [{"mediaId": f"med_{tid}_{ver}", "versionId": ver, "mimeType": "video/mp4",
                     "url": f"/output/drama/{tid}_{ver}.mp4",
                     "durationSec": job.get("params", {}).get("durationSec", 5),
                     "aspectRatio": job.get("params", {}).get("aspectRatio", "9:16")}]
        return [{"mediaId": f"med_{tid}_{ver}", "versionId": ver, "mimeType": "image/png",
                 "url": f"/output/drama/{tid}_{ver}.png", "version": ver}]

    # ---------- 查询 ----------
    def get(self, job_id: str, mock_override: Optional[str] = None) -> Dict[str, Any]:
        with LOCK:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("JOB_NOT_FOUND", "任务不存在或不属于当前账号", 404)
            result = deep(job)
            result.update(self._persistence_notice(job_id))
        if mock_override in STATUS_LABELS:
            result["status"] = mock_override
            result["statusLabel"] = STATUS_LABELS[mock_override]
            if mock_override == "succeeded" and not result["resultMedia"]:
                result["resultMedia"] = self._mock_media(result)
            if mock_override == "restorable":
                ext = result.get("externalJobId") or f"remote_{uuid.uuid4().hex[:8]}"
                result["externalJobId"] = ext
                result["receipt"] = {"kind": result["route"]["providerKind"], "externalJobId": ext, "receivedAt": now_ms()}
                result["recovery"] = {"canRetrieve": True, "originalRoute": deep(result["route"]),
                                      "message": "远端任务已完成，按原线路取回，不会重新生成。"}
            if mock_override == "failed" and not result["error"]:
                result["error"] = {"code": "MODEL_CAPABILITY_UNSUPPORTED", "message": "该线路不支持本次参考输入"}
        return result

    def list_jobs(self, filters: Dict[str, Any]) -> List[Dict[str, Any]]:
        out = []
        with LOCK:
            for job_id, job in self.jobs.items():
                if any(job.get(k) != v for k, v in filters.items() if v):
                    continue
                out.append({**deep(job), **self._persistence_notice(job_id)})
        return sorted(out, key=lambda j: j.get("createdAt", 0), reverse=True)

    # ---------- 取回 / 核对 / 重试 ----------
    def recover(self, job_id: str, mode: str) -> Dict[str, Any]:
        with LOCK:
            return self._recover(job_id, mode)

    def _recover(self, job_id: str, mode: str) -> Dict[str, Any]:
        if mode not in ("retrieve", "check", "retry"):
            raise ApiError("INVALID_PAYLOAD", "mode 只能是 retrieve / check / retry")
        with LOCK:
            job = self.jobs.get(job_id)
            if not job:
                raise ApiError("JOB_NOT_FOUND", "任务不存在", 404)
            job = deep(job)
        if mode == "retrieve":
            if job["status"] == "succeeded" and job.get("retrieved"):
                return {"jobId": job_id, "status": "succeeded", "retrieved": True,
                        "resultMedia": job["resultMedia"], "message": "已取回过，返回同一版本，不重复入库。"}
            if job["status"] not in ("restorable", "needs-check") or not (job.get("externalJobId") or job.get("receipt")):
                raise ApiError("RECOVER_NOT_ALLOWED", "只有带回执的「已生成待取回」任务可以取回", 409)
            with LOCK:
                live = self.jobs[job_id]
                live["status"] = "succeeded"
                live["statusLabel"] = STATUS_LABELS["succeeded"]
                live["resultMedia"] = live.get("resultMedia") or self._mock_media(live)
                live["retrieved"] = True
                live.setdefault("timeline", []).append({"at": now_ms(), "status": "succeeded", "note": "按原线路取回"})
                live["updatedAt"] = now_ms()
                self.save_jobs()
                return {"jobId": job_id, "status": "succeeded", "retrieved": True,
                        "resultMedia": deep(live["resultMedia"]),
                        "originalRoute": deep(live["route"]),
                        "message": "已按原线路取回，未重新提交。"}
        if mode == "check":
            with LOCK:
                live = self.jobs[job_id]
                if live.get("externalJobId") and live["status"] not in TERMINAL:
                    live["status"] = "restorable"
                    live["statusLabel"] = STATUS_LABELS["restorable"]
                    live.setdefault("timeline", []).append({"at": now_ms(), "status": "restorable", "note": "按原任务 ID 查询"})
                    live["updatedAt"] = now_ms()
                    self.save_jobs()
                return {"jobId": job_id, "status": live["status"], "externalJobId": live.get("externalJobId"),
                        "message": "已按原线路查询，未提交新任务。"}
        # retry：仅明确失败可重试，沿用输入快照，换新的幂等键
        if job["status"] != "failed":
            raise ApiError("RECOVER_NOT_ALLOWED", "只有明确失败的任务可以重试", 409)
        payload = {
            "projectId": job["projectId"], "episodeId": job["episodeId"], "target": job["target"],
            "purpose": job["purpose"], "prompt": job["inputSnapshot"]["prompt"],
            "referenceImages": job["inputSnapshot"]["referenceImages"],
            "route": job["route"], "params": job["params"],
            "idempotencyKey": job["idempotencyKey"] + f":retry:{uuid.uuid4().hex[:6]}",
            "inputRevision": job["inputSnapshot"]["inputRevision"],
            "submittedBy": job.get("submittedBy", "manual"),
        }
        new_job, _ = self.submit(payload)
        return {"jobId": new_job["jobId"], "status": new_job["status"], "retriedFrom": job_id,
                "message": "明确失败，按原输入快照新建任务。"}

    # ---------- 真实线路提交（复用画布已有接口） ----------
    async def real_submit(self, job_id: str, force: bool = False) -> Dict[str, Any]:
        return await self._track_request(job_id, self._real_submit, force)

    async def _real_submit(self, job_id: str, force: bool) -> Dict[str, Any]:
        """真机模式：沿任务记录的线路提交并轮询；写回原回执。
        同一个任务只允许派发一次上游；重复请求命中原回执直接返回。
        显式 force=True 仅用于人工确认后的重新派发（例如上游明确失败）。"""
        import httpx
        with LOCK:
            live = self.jobs.get(job_id)
            if not live:
                raise ApiError("JOB_NOT_FOUND", "任务不存在", 404)
            state = live.get("dispatchState")
            if live.get("mock") and not force:
                return self.get(job_id)
            if state in ("dispatching", "dispatched") and not force:
                return self.get(job_id)
            if state == "dispatch-failed" and not force:
                raise ApiError("UPSTREAM_ALREADY_CALLED",
                               "本次请求的上游已调用过且失败；未自动重复派发。确认需要重试请显式 force。", 409)
            # 先占住派发槽位，再发网络请求；并发的第二个请求会看到 dispatching 直接返回。
            live["dispatchState"] = "dispatching"
            live["upstreamCalls"] = int(live.get("upstreamCalls") or 0) + 1
            live["updatedAt"] = now_ms()
            self.save_jobs()
            job = deep(live)
        route, purpose = job["route"], job["purpose"]
        kind = route["providerKind"]
        try:
            async with canvas_client(timeout=120) as client:
                if kind == "comfyui":
                    task_id, receipt = await self._submit_comfy(client, job)
                    poll_url = f"{CANVAS_BASE_URL}/api/canvas-comfy-tasks/{task_id}"
                else:
                    task_id, receipt = await self._submit_api(client, job)
                    if is_chenyu_video(purpose, route):
                        poll_url = f"{CANVAS_BASE_URL}/api/canvas-video/chenyu/{task_id}"
                    elif is_tela_video(purpose, route):
                        poll_url = f"{CANVAS_BASE_URL}/api/canvas-video/tela/{task_id}"
                    elif is_colab_tela_video(purpose, route):
                        poll_url = f"{CANVAS_BASE_URL}/api/canvas-video/colab-tela/{task_id}"
                    else:
                        poll_url = f"{CANVAS_BASE_URL}/api/canvas-image-tasks/{task_id}" if purpose != "video" else None
            with LOCK:
                live = self.jobs[job_id]
                live["externalJobId"] = task_id
                live["receipt"] = receipt
                live["dispatchState"] = "dispatched"
                live["status"] = "running"
                live["statusLabel"] = STATUS_LABELS["running"]
                live["timeline"].append({"at": now_ms(), "status": "running", "note": "已提交原线路"})
                live["updatedAt"] = now_ms()
                saved = self._save_receipt(job_id)
            if poll_url:
                self._start_real_poll(job_id, poll_url)
            else:
                # 视频接口同步返回，直接按回执落盘
                result = receipt.get("result") or {}
                media = self._media_for_job(result, job)
                with LOCK:
                    live = self.jobs[job_id]
                    if media:
                        live["resultMedia"] = media
                        live["status"] = "succeeded"
                    else:
                        live["status"] = "restorable"
                        live["recovery"] = {"canRetrieve": True, "originalRoute": deep(route),
                                            "message": "外部视频任务已受理，按原任务 ID 取回。"}
                    live["statusLabel"] = STATUS_LABELS[live["status"]]
                    saved = self._save_receipt(job_id)
            if not saved:
                await self._flush_receipt(job_id)
            return self.get(job_id)
        except Exception as exc:
            with LOCK:
                live = self.jobs[job_id]
                live["dispatchState"] = "dispatch-failed"
                live["status"] = "failed"
                live["statusLabel"] = STATUS_LABELS["failed"]
                live["error"] = {"code": "UPSTREAM_FAILED", "message": str(exc)[:400]}
                live["updatedAt"] = now_ms()
                self.save_jobs()
            raise ApiError("UPSTREAM_FAILED", str(exc)[:400], 502)

    # ---------- 正式画布契约辅助 ----------
    @staticmethod
    def _ai_reference(ref: Dict[str, Any], order: int) -> Dict[str, Any]:
        """正式画布 AIReference：/api/canvas-image-tasks 与 /api/canvas-video 都要求对象数组。"""
        url = str(ref.get("url") or "")
        mime = ref.get("mimeType") or "image/png"
        kind = ref.get("kind") or ("video" if str(mime).startswith("video") else "image")
        return {
            "url": url,
            "name": ref.get("name") or ref.get("mediaId") or f"ref_{order}",
            "role": ref.get("role") or "reference_image",
            "kind": kind,
            "mime": mime,
            "original_url": ref.get("originalUrl") or url,
            "source_url": ref.get("sourceUrl") or url,
            "originalLocalUrl": ref.get("originalLocalUrl") or (url if url.startswith(("/", "data:")) else ""),
        }

    @staticmethod
    def _size_for_ratio(ratio: str, params: Dict[str, Any]) -> str:
        mapping = {"9:16": "1024x1792", "16:9": "1792x1024", "1:1": "1024x1024",
                   "3:4": "1024x1365", "4:3": "1365x1024"}
        if params.get("size"):
            return str(params["size"])
        if params.get("width") and params.get("height"):
            return f"{int(params['width'])}x{int(params['height'])}"
        return mapping.get(str(ratio), "1024x1024")

    async def _resolve_workflow_name(self, client: Any, binding: Optional[str]) -> str:
        """返回 /api/workflows 中的规范工作流名（含 .json），与 drama-studio.js 的 mapping.name 一致。"""
        raw = str(binding or "").strip()
        if not raw:
            raise ApiError("WORKFLOW_NOT_CONFIGURED", "线路未绑定 ComfyUI 工作流")
        stem = raw.removeprefix("wf_")
        stem = stem[:-5] if stem.lower().endswith(".json") else stem
        try:
            r = await client.get(f"{CANVAS_BASE_URL}/api/workflows")
            items = (r.json().get("workflows") or []) if r.status_code == 200 else []
            # 先精确匹配规范名/title，再按词干包含匹配。
            for item in items:
                name = str(item.get("name") or "")
                title = str(item.get("title") or "")
                if raw == name or raw == title or stem == name.replace(".json", ""):
                    return name
            for item in items:
                name = str(item.get("name") or "")
                title = str(item.get("title") or "")
                if stem and (stem in name or stem in title or name.replace(".json", "").endswith(stem)):
                    return name
        except Exception:
            pass
        # 列表不可用时，退回按候选名直接探测（保持对老画布的兼容）。
        candidates = [raw] if raw.endswith(".json") else [raw, raw + ".json"]
        for name in candidates:
            try:
                r = await client.get(f"{CANVAS_BASE_URL}/api/workflows/{name}")
                if r.status_code == 200:
                    return name
            except Exception:
                continue
        raise ApiError("WORKFLOW_NOT_FOUND", f"找不到 ComfyUI 工作流 {raw}，请先在画布「ComfyUI 接线」中配置。", 404)

    @staticmethod
    async def _ref_data_url(client: Any, ref: Dict[str, Any]) -> Tuple[str, str]:
        url = str(ref.get("url") or "")
        if url.startswith("data:"):
            mime = url[5:].split(";", 1)[0].split(",", 1)[0] or "image/png"
            return url, mime
        if url.startswith("/"):
            target = f"{CANVAS_BASE_URL}{url}"
        elif url.startswith("http://") or url.startswith("https://"):
            target = url
        else:
            raise ApiError("REFERENCE_NOT_READY", f"参考图地址无法读取：{url[:120]}")
        r = await client.get(target)
        r.raise_for_status()
        mime = str(r.headers.get("content-type") or "image/png").split(";")[0].strip() or "image/png"
        import base64
        return f"data:{mime};base64,{base64.b64encode(r.content).decode('ascii')}", mime

    @staticmethod
    def _comfy_field_value(fid: str, label: str, inputs: Dict[str, Any], default: Any) -> Any:
        """按画布 drama-studio.js 的逻辑键映射工作流字段（返回 node/input 覆盖值）。"""
        key = f"{fid} {label}".lower()
        m = re.fullmatch(r"ref(\d+)", fid, re.I)
        if m or "参考图" in label:
            # 正式画布 drama-studio.js：逻辑键 ref0..ref5，ref0 = 第 1 张参考图（0-based）。
            idx = int(m.group(1)) if m else 0
            return inputs.get("refs", {}).get(idx, "")
        if "prompt" in key or "提示词" in label or "正向" in label:
            return inputs.get("prompt", "")
        if "negative" in key or "负向" in label:
            return inputs.get("negative", "")
        # 必须先判帧率再判帧数：f_duration_frames 也含 "frame"。
        if "rate" in key or "帧率" in label:
            return inputs.get("fps", 24)
        if "frame" in key or "帧数" in label:
            return inputs.get("frames", 120)
        if "second" in key or "duration" in key or "时长" in label:
            return inputs.get("seconds", 5)
        if "width" in key or "宽度" in label:
            return inputs.get("width", 720)
        if "height" in key or "高度" in label:
            return inputs.get("height", 1280)
        if "ratio" in key or "画幅" in label:
            return inputs.get("ratio", "9:16")
        if "seed" in key or "种子" in label:
            return inputs.get("seed", 0)
        return default

    async def media_accessible(self, client: Any, url: str) -> Tuple[bool, str]:
        """媒体必须真实可访问才允许标成功；本地 /output 走画布，远程地址直接探测。"""
        u = str(url or "").strip()
        if not u:
            return False, "地址为空"
        if u.startswith("data:"):
            return True, "data URI"
        target = f"{CANVAS_BASE_URL}{u}" if u.startswith("/") else (
            u if u.startswith("http://") or u.startswith("https://") else f"{CANVAS_BASE_URL}/output/{u.lstrip('/')}")
        try:
            r = await client.head(target, timeout=12, follow_redirects=True)
            if r.status_code in (200, 206):
                return True, f"HEAD {r.status_code}"
        except Exception:
            pass
        try:
            r = await client.get(target, timeout=12, headers={"Range": "bytes=0-1023"}, follow_redirects=True)
            if r.status_code in (200, 206) and len(r.content) > 0:
                return True, f"GET {r.status_code} · {len(r.content)} bytes"
            return False, f"HTTP {r.status_code}"
        except Exception as exc:
            return False, f"{type(exc).__name__}: {str(exc)[:100]}"

    # ---------- 按原回执取回真实状态 ----------
    async def real_recover(self, job_id: str, mode: str = "retrieve") -> Dict[str, Any]:
        return await self._track_request(job_id, self._real_recover, mode)

    async def _real_recover(self, job_id: str, mode: str) -> Dict[str, Any]:
        import httpx
        with LOCK:
            job = deep(self.jobs.get(job_id) or {})
        if not job:
            raise ApiError("JOB_NOT_FOUND", "任务不存在", 404)
        receipt = job.get("receipt") or {}
        ext = job.get("externalJobId") or receipt.get("externalJobId")
        if not ext:
            raise ApiError("RECOVER_NOT_ALLOWED", "任务没有原任务回执，无法按原线路查询；请人工核对。", 409)
        original_route = receipt.get("originalRoute") or (job.get("recovery") or {}).get("originalRoute") or job["route"]
        kind = original_route.get("providerKind") or job["route"]["providerKind"]
        purpose = job["purpose"]
        provider_id = str(original_route.get("providerId") or "")
        chenyu = is_chenyu_video(purpose, original_route)
        tela = is_tela_video(purpose, original_route)
        colab_tela = is_colab_tela_video(purpose, original_route)
        jimeng = re.search(r"jimeng|即梦|dreamina", provider_id, re.I) is not None
        async with canvas_client(timeout=25) as client:
            body: Dict[str, Any] = {}
            if kind == "comfyui":
                r = await client.get(f"{CANVAS_BASE_URL}/api/canvas-comfy-tasks/{ext}")
                if r.status_code == 404:
                    with LOCK:
                        live = self.jobs[job_id]
                        live["status"] = "failed"
                        live["statusLabel"] = STATUS_LABELS["failed"]
                        live["error"] = {"code": "COMFY_TASK_EXPIRED", "message": "本地 ComfyUI 任务已随画布重启失效，已自动清理旧占位，可自动重提交。"}
                        live["recoveryNote"] = "本地 ComfyUI 原任务已失效，已自动清理旧占位。"
                        live["updatedAt"] = now_ms()
                        live.setdefault("timeline", []).append({"at": now_ms(), "status": "failed", "note": "本地 ComfyUI 任务已失效，自动清理"})
                        saved = self._save_receipt(job_id)
                    if not saved:
                        await self._flush_receipt(job_id)
                    return {"jobId": job_id, "status": "failed", "progress": deep(live.get("progress")),
                            "error": deep(live.get("error")), "resultMedia": [],
                            "originalRoute": deep(original_route), "externalJobId": ext, "queryResult": "expired",
                            "mediaChecks": [], "message": live["error"]["message"], **self._persistence_notice(job_id)}
                body = self._json_or_empty(r)
                state = str(body.get("status") or "")
                result = body.get("result") or {}
            elif chenyu:
                r = await client.get(f"{CANVAS_BASE_URL}/api/canvas-video/chenyu/{ext}")
                body = self._json_or_empty(r)
                if r.status_code >= 400:
                    raise ApiError("UPSTREAM_UNAVAILABLE", str(body.get("detail") or "晨羽订单暂时无法查询。"), 502)
                state = str(body.get("status") or "")
                result = body.get("result") or {}
            elif tela:
                r = await client.get(f"{CANVAS_BASE_URL}/api/canvas-video/tela/{ext}")
                body = self._json_or_empty(r)
                if r.status_code == 404:
                    raise ApiError("UPSTREAM_TASK_NOT_FOUND", "找不到原 Tela 任务记录，请重新生成。", 404)
                if r.status_code >= 400:
                    raise ApiError("UPSTREAM_UNAVAILABLE", str(body.get("detail") or "Tela 任务暂时无法查询。"), 502)
                state = str(body.get("status") or "")
                result = body.get("result") or {}
            elif colab_tela:
                r = await client.get(f"{CANVAS_BASE_URL}/api/canvas-video/colab-tela/{ext}")
                body = self._json_or_empty(r)
                if r.status_code == 404:
                    raise ApiError("UPSTREAM_TASK_NOT_FOUND", "找不到原远程 Colab Tela 任务记录，请重新生成。", 404)
                if r.status_code >= 400:
                    raise ApiError("UPSTREAM_UNAVAILABLE", str(body.get("detail") or "远程 Colab Tela 任务暂时无法查询。"), 502)
                state = str(body.get("status") or "")
                result = body.get("result") or {}
            elif purpose == "video" and jimeng:
                r = await client.post(f"{CANVAS_BASE_URL}/api/jimeng/query-media",
                                      json={"submit_id": ext, "kind": "video"})
                body = self._json_or_empty(r)
                state = {"succeeded": "succeeded", "failed": "failed"}.get(str(body.get("status") or ""), "running")
                result = {"urls": body.get("urls") or []}
            elif kind == "api" and purpose != "video":
                r = await client.get(f"{CANVAS_BASE_URL}/api/canvas-image-tasks/{ext}")
                if r.status_code == 404:
                    raise ApiError("UPSTREAM_TASK_NOT_FOUND", "画布上已找不到原图片任务，请人工核对回执。", 404)
                body = self._json_or_empty(r)
                state = str(body.get("status") or "")
                if state == "jimeng_pending" and body.get("submit_id"):
                    q = await client.post(f"{CANVAS_BASE_URL}/api/jimeng/query-media",
                                          json={"submit_id": body["submit_id"], "kind": "image"})
                    body = self._json_or_empty(q)
                    state = {"succeeded": "succeeded", "failed": "failed"}.get(str(body.get("status") or ""), "running")
                    result = {"urls": body.get("urls") or []}
                else:
                    result = body.get("result") or {}
            else:
                raise ApiError("RECOVER_NOT_ALLOWED",
                               "该线路没有可按任务 ID 续查的接口（外部视频为同步返回），请按原回执人工核对。", 409)
            media = self._media_for_job(result, job)
            checks = []
            for m in media:
                accessible, note = await self.media_accessible(client, m["url"])
                m["accessible"] = accessible
                m["mediaCheckNote"] = note
                checks.append({"url": m["url"], "accessible": accessible, "note": note})
            accessible_media = [m for m in media if m.get("accessible")]
        with LOCK:
            live = self.jobs[job_id]
            if (chenyu or tela or colab_tela) and state in ("queued", "running") and live["status"] in TERMINAL:
                return self.get(job_id)
            self._record_progress(live, body)
            if state in ("failed", "error", "cancelled"):
                live["status"] = "failed"
                live["error"] = {"code": "UPSTREAM_FAILED",
                                 "message": str(body.get("error") or body.get("detail") or "原任务失败")[:400]}
            elif state == "succeeded" and accessible_media:
                # 同一 URL 复用已有 versionId，重复取回不产生新版本。
                old = {m["url"]: m for m in (live.get("resultMedia") or [])}
                for m in accessible_media:
                    if m["url"] in old:
                        m["mediaId"], m["versionId"] = old[m["url"]]["mediaId"], old[m["url"]]["versionId"]
                live["status"] = "succeeded"
                live["resultMedia"] = accessible_media
                live["retrieved"] = True
                live["error"] = None
            elif (chenyu or tela or colab_tela or kind == "comfyui") and state in ("queued", "running"):
                live["status"] = "running"
                live["recoveryNote"] = "原任务仍在生成，已恢复进度查询。"
            elif kind == "comfyui" and state == "succeeded" and not accessible_media:
                live["status"] = "failed"
                live["error"] = {"code": "COMFY_EMPTY_OUTPUT", "message": "本地 ComfyUI 任务已结束但未产出有效媒体，已自动清理旧占位，可重新生成。"}
                live["recoveryNote"] = live["error"]["message"]
            else:
                live["status"] = "restorable"
                live["recoveryNote"] = ("原任务已完成，但媒体地址不可访问，暂不标成功。" if state == "succeeded"
                                        else f"原任务状态 {state or '未知'}，继续按原线路等待取回。")
            live["statusLabel"] = STATUS_LABELS[live["status"]]
            live["receipt"] = redact({**receipt, "kind": kind, "externalJobId": ext,
                                      "raw": body, "receivedAt": now_ms()})
            live["recovery"] = {**(live.get("recovery") or {}), "lastCheckedAt": now_ms(), "mode": mode,
                                "originalRoute": deep(original_route), "queryResult": state,
                                "mediaChecks": checks}
            live["updatedAt"] = now_ms()
            live.setdefault("timeline", []).append({"at": now_ms(), "status": live["status"],
                                                    "note": "按原线路与回执查询真实状态"})
            saved = self._save_receipt(job_id)
            if chenyu and state in ("queued", "running"):
                self._start_real_poll(job_id, f"{CANVAS_BASE_URL}/api/canvas-video/chenyu/{ext}")
            elif tela and state in ("queued", "running"):
                self._start_real_poll(job_id, f"{CANVAS_BASE_URL}/api/canvas-video/tela/{ext}")
            elif colab_tela and state in ("queued", "running"):
                self._start_real_poll(job_id, f"{CANVAS_BASE_URL}/api/canvas-video/colab-tela/{ext}")
            elif kind == "comfyui" and state in ("queued", "running"):
                self._start_real_poll(job_id, f"{CANVAS_BASE_URL}/api/canvas-comfy-tasks/{ext}")
        if not saved:
            await self._flush_receipt(job_id)
        message = ("已按原线路取回，媒体可访问。" if live["status"] == "succeeded" else
                   live.get("recoveryNote") or "原任务尚未完成，未提交新任务。")
        return {"jobId": job_id, "status": live["status"], "progress": deep(live.get("progress")),
                "error": deep(live.get("error")), "resultMedia": deep(live.get("resultMedia") or []),
                "originalRoute": deep(original_route), "externalJobId": ext, "queryResult": state,
                "mediaChecks": checks, "message": message, **self._persistence_notice(job_id)}

    @staticmethod
    def _json_or_empty(response: Any) -> Dict[str, Any]:
        try:
            body = response.json()
            return body if isinstance(body, dict) else {}
        except Exception:
            return {}

    async def _submit_comfy(self, client: Any, job: Dict[str, Any]) -> Tuple[str, Dict[str, Any]]:
        name = await self._resolve_workflow_name(client, job["route"].get("workflowBindingId"))
        resp = await client.get(f"{CANVAS_BASE_URL}/api/workflows/{name}")
        resp.raise_for_status()
        detail = resp.json()
        config = detail.get("config") or {}
        fields = config.get("fields") or []
        refs = job["inputSnapshot"]["referenceImages"] or []
        ref_names = []
        for i, ref in enumerate(refs):
            data_url, mime = await self._ref_data_url(client, ref)
            up = await client.post(f"{CANVAS_BASE_URL}/api/comfyui/upload-base64",
                                   json={"data": data_url, "content_type": mime, "name": f"ref_{i + 1}"})
            if up.status_code >= 400:
                err_body = self._json_or_empty(up)
                detail = str(err_body.get("detail") or err_body.get("message") or f"上传参考图到 ComfyUI 失败（HTTP {up.status_code}），请检查 ComfyUI 服务是否已启动或切换视频线路。")
                raise ApiError("COMFYUI_UNREACHABLE", detail, status=up.status_code)
            parsed_up = up.json()
            up_body = parsed_up if isinstance(parsed_up, dict) else {}
            ref_names.append(str(up_body.get("name") or up_body.get("filename") or ""))
        p = job.get("params") or {}
        workflow_raw = json.dumps(detail.get("workflow") or detail.get("prompt") or {}, ensure_ascii=False)
        is_h3_workflow = bool(re.search(r"MiniMaxH3|minimax_h3|H3ReferenceToVideo", workflow_raw, re.I))
        sec_val = float(p.get("durationSec") or 5)
        fps_val = int(p.get("fps") or 24)
        inputs = {
            "prompt": job["inputSnapshot"]["prompt"], "negative": p.get("negativePrompt") or "",
            "seconds": sec_val,
            "frames": comfy_h3_frames(sec_val) if is_h3_workflow else int(round(sec_val * fps_val)),
            "fps": fps_val, "width": p.get("width", 720), "height": p.get("height", 1280),
            "ratio": p.get("aspectRatio", "9:16"), "seed": p.get("seed") or 0,
            # 0-based，与正式画布 ref0/ref1... 逻辑键对齐（支持最多 8 张参考图）。
            "refs": {i: n for i, n in enumerate(ref_names)},
        }
        # 正式画布 GenerateRequest.params 是 {节点ID: {输入名: 值}}，不是扁平字段 ID。
        params: Dict[str, Dict[str, Any]] = {}
        bound = []
        mapping = p.get("workflowBindings") or {}
        binding_keys = {field_id: key for key, field_id in mapping.items()}
        if mapping:
            available = {f.get("id") for f in fields if f.get("node") and f.get("input")}
            if not set(binding_keys) <= available or "prompt" not in mapping:
                raise ApiError("WORKFLOW_BINDING_CHANGED", "工作流字段已变动，请重新接线。")
            ref_keys = sorted(key for key in mapping if re.fullmatch(r"ref[0-7]", key))
            for key, filename in zip(ref_keys, ref_names):
                inputs[key] = filename
        for f in fields:
            fid = f.get("id") or f.get("name")
            node, inp = f.get("node"), f.get("input")
            if not fid or not node or not inp:
                continue
            if mapping and fid not in binding_keys:
                continue
            logical_key = binding_keys[fid] if mapping else None
            value = inputs.get(logical_key) if mapping else self._comfy_field_value(fid, f.get("name") or "", inputs, f.get("default"))
            if value is None or value == "":
                continue
            if logical_key == "ratio" or (not mapping and str(inp).lower() in ("aspect_ratio", "ratio")):
                default_str = str(f.get("default") or "")
                options = f.get("options") or []
                wants_verbose_ratio = "(" in default_str or any("(" in str(opt) for opt in options) or (is_h3_workflow and str(inp).lower() == "aspect_ratio")
                if wants_verbose_ratio and str(value) in COMFY_H3_RATIOS:
                    value = COMFY_H3_RATIOS[str(value)]
            params.setdefault(node, {})[inp] = value
            bound.append(fid)
        comfy_overrides = p.get("comfyOverrides")
        if isinstance(comfy_overrides, dict):
            for ov_node, ov_inputs in comfy_overrides.items():
                if not isinstance(ov_inputs, dict):
                    continue
                nid = str(ov_node).strip()
                if not nid:
                    continue
                for ov_k, ov_v in ov_inputs.items():
                    if ov_v is not None and ov_v != "":
                        params.setdefault(nid, {})[str(ov_k)] = ov_v
        payload = {
            "prompt": job["inputSnapshot"]["prompt"], "width": inputs["width"], "height": inputs["height"],
            "workflow_json": name, "params": params, "type": "drama-" + job["purpose"],
            "client_id": job["projectId"], "convert_to_jpg": False,
        }
        r = await client.post(f"{CANVAS_BASE_URL}/api/canvas-comfy-tasks", json=payload)
        r.raise_for_status()
        task_id = r.json().get("task_id")
        if not task_id:
            raise ApiError("UPSTREAM_FAILED", "ComfyUI 没有返回任务编号")
        return task_id, redact({"kind": "comfyui", "externalJobId": task_id, "workflow": name,
                                "workflowVersion": detail.get("version") or config.get("version"),
                                "workflowFields": bound, "uploadedRefs": ref_names,
                                "request": payload, "receivedAt": now_ms()})

    async def _submit_api(self, client: Any, job: Dict[str, Any]) -> Tuple[str, Dict[str, Any]]:
        route = job["route"]
        p = job.get("params") or {}
        refs = [self._ai_reference(r, i + 1)
                for i, r in enumerate(job["inputSnapshot"]["referenceImages"] or [])]
        if job["purpose"] == "video":
            payload: Dict[str, Any] = {
                "prompt": job["inputSnapshot"]["prompt"], "provider_id": route.get("providerId"),
                "model": route.get("modelId") or "", "duration": p.get("durationSec", 5),
                "aspect_ratio": p.get("aspectRatio", "9:16"), "resolution": p.get("resolution", "720p"),
                "size": p.get("size", ""), "images": refs, "videos": [], "audios": [],
                "generate_audio": bool(p.get("audio")),
            }
            if is_chenyu_video(job["purpose"], route) or is_any_tela_video(job["purpose"], route):
                payload.update(idempotency_key=job["idempotencyKey"], async_task=True)
            if is_any_tela_video(job["purpose"], route) and isinstance(p.get("telaOptions"), dict):
                payload["tela_options"] = p["telaOptions"]
            if p.get("seed") is not None:
                payload["seed"] = int(p["seed"])
            r = await client.post(f"{CANVAS_BASE_URL}/api/canvas-video", json=payload)
        else:
            ratio = p.get("aspectRatio", "9:16")
            payload = {
                "prompt": job["inputSnapshot"]["prompt"], "provider_id": route.get("providerId"),
                "model": route.get("modelId") or "", "size": self._size_for_ratio(ratio, p),
                "aspect_ratio": ratio, "resolution": p.get("resolution") or "1k",
                "quality": p.get("quality") or "auto", "n": 1, "reference_images": refs,
            }
            r = await client.post(f"{CANVAS_BASE_URL}/api/canvas-image-tasks", json=payload)
        if (is_chenyu_video(job["purpose"], route) or is_any_tela_video(job["purpose"], route)) and r.status_code >= 400:
            label = "远程 Colab Tela" if is_colab_tela_video(job["purpose"], route) else ("Tela" if is_tela_video(job["purpose"], route) else "晨羽")
            raise ApiError("UPSTREAM_FAILED", str(self._json_or_empty(r).get("detail") or f"{label}任务提交失败。"))
        r.raise_for_status()
        body = r.json()
        task_id = body.get("task_id") or body.get("submit_id") or body.get("id") or f"remote_{uuid.uuid4().hex[:8]}"
        return task_id, redact({"kind": "api", "externalJobId": task_id, "providerId": route.get("providerId"),
                                "modelId": route.get("modelId"), "receivedAt": now_ms(),
                                "request": payload, "result": body})

    @staticmethod
    def _record_progress(job, body):
        progress = body.get("progress")
        if isinstance(progress, dict) and progress:
            job["progress"] = {**(job.get("progress") or {}), **progress}

    def _start_real_poll(self, job_id: str, url: str) -> None:
        current = self._real_poll_tasks.get(job_id)
        if current and not current.done():
            return
        task = asyncio.create_task(self._poll_real(job_id, url))
        self._real_poll_tasks[job_id] = task

        def clear(finished):
            if self._real_poll_tasks.get(job_id) is finished:
                self._real_poll_tasks.pop(job_id, None)
            if not finished.cancelled() and (error := finished.exception()) is not None:
                LOG.error("任务 %s 的原线路轮询异常结束", job_id, exc_info=error)

        task.add_done_callback(clear)

    async def _poll_real(self, job_id: str, url: str) -> None:
        remaining_polls = 450
        while remaining_polls:
            remaining_polls -= 1
            await asyncio.sleep(2)
            try:
                async with canvas_client(timeout=20) as client:
                    r = await client.get(url)
                    status_code = r.status_code
                    body = self._json_or_empty(r)
                    state = str(body.get("status") or "")
                    media = self._media_for_job(body.get("result") or body, self.jobs.get(job_id) or {})
                    checks = []
                    if state == "succeeded":
                        for m in media:
                            ok, note = await self.media_accessible(client, m["url"])
                            m["accessible"] = ok
                            checks.append({"url": m["url"], "accessible": ok, "note": note})
                        media = [m for m in media if m.get("accessible")]
            except Exception:
                continue
            with LOCK:
                live = self.jobs.get(job_id)
                if not live or live["status"] in TERMINAL:
                    return
                route = live.get("route") or {}
                is_comfy = str(route.get("providerKind") or "").lower() == "comfyui"
                if status_code == 200 and state in ("queued", "running") and (
                    is_comfy or is_any_tela_video(live["purpose"], route)
                ):
                    # Verified local tasks can legitimately wait for the shared GPU slot.
                    remaining_polls = 450
                self._record_progress(live, body)
                if status_code == 404 and is_comfy:
                    live["status"] = "failed"
                    live["error"] = {"code": "COMFY_TASK_EXPIRED", "message": "本地 ComfyUI 任务已随画布重启失效，已自动清理旧占位，可自动重提交。"}
                elif state == "succeeded":
                    if media:
                        live["resultMedia"] = media
                        live["status"] = "succeeded"
                    elif is_comfy:
                        live["status"] = "failed"
                        live["error"] = {"code": "COMFY_EMPTY_OUTPUT", "message": "本地 ComfyUI 任务已结束但未产出有效媒体，已自动清理旧占位，可重新生成。"}
                    else:
                        live["status"] = "restorable"
                        live["recoveryNote"] = "原任务已完成，但媒体地址不可访问，暂不标成功。"
                elif state in ("failed", "error", "cancelled"):
                    live["status"] = "failed"
                    live["error"] = {"code": "UPSTREAM_FAILED", "message": str(body.get("error"))[:400]}
                elif state in ("jimeng_pending", "queued", "running"):
                    live["status"] = "running" if state == "running" else live["status"]
                    if body.get("submit_id"):
                        live["externalJobId"] = body["submit_id"]
                live["statusLabel"] = STATUS_LABELS[live["status"]]
                live["receipt"] = redact({**(live.get("receipt") or {}),
                                          "kind": live["route"]["providerKind"],
                                          "externalJobId": live.get("externalJobId"), "raw": body,
                                          "receivedAt": now_ms()})
                if checks:
                    live.setdefault("mediaChecks", []).extend(checks)
                live["updatedAt"] = now_ms()
                saved = self._save_receipt(job_id)
                done = live["status"] in TERMINAL or state == "succeeded"
            # 进度写入失败不影响下一次原任务查询。完成、失败或待取回时仅做有界补写。
            if done:
                if not saved:
                    await self._flush_receipt(job_id)
                return
        saved = True
        with LOCK:
            live = self.jobs.get(job_id)
            if live and live["status"] not in TERMINAL and (is_chenyu_video(live["purpose"], live["route"]) or is_any_tela_video(live["purpose"], live["route"])):
                live.update(status="restorable", statusLabel=STATUS_LABELS["restorable"], updatedAt=now_ms())
                saved = self._save_receipt(job_id)
        if not saved:
            await self._flush_receipt(job_id)

    def _media_for_job(self, result: Any, job: Dict[str, Any]) -> List[Dict[str, Any]]:
        node = (job.get("params") or {}).get("outputNode")
        if node and isinstance(result, dict):
            result = {"items": [item for item in result.get("items") or []
                                if isinstance(item, dict) and str(item.get("node_id")) == str(node)]}
        media = self._extract_media(result)
        if not job.get("purpose"):
            return media
        prefix = "video/" if job["purpose"] == "video" else "image/"
        return [item for item in media if item["mimeType"].startswith(prefix)]

    @staticmethod
    def _extract_media(result: Any) -> List[Dict[str, Any]]:
        if not isinstance(result, dict):
            return []
        urls: List[str] = []
        for key in ("images", "videos", "outputs", "items", "urls"):
            candidates = result.get(key) or []
            if isinstance(candidates, list):
                for c in candidates:
                    if isinstance(c, str):
                        urls.append(c)
                    elif isinstance(c, dict):
                        urls.append(c.get("url") or c.get("image_url") or c.get("video_url") or "")
        for key in ("url", "video_url", "image_url", "output", "file_url"):
            if result.get(key):
                urls.append(str(result[key]))
        seen, out = set(), []
        for u in urls:
            u = str(u or "").strip()
            if not u or u in seen:
                continue
            seen.add(u)
            mime = "video/mp4" if any(x in u for x in (".mp4", "video")) else "image/png"
            out.append({"mediaId": new_id("med"), "versionId": new_id("ver"),
                        "mimeType": mime, "url": u, "source": "canvas-generation"})
        return out[:4]
