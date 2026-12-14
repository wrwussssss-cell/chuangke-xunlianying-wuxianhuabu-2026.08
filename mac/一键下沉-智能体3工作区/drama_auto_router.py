# -*- coding: utf-8 -*-
"""智能体 3 · FastAPI 路由：统一生成任务 + 线路能力 + 全自动运行。

正式版接入：在 main.py 里
    from drama_auto_router import router as drama_auto_router, register_auto_error_handler
    register_auto_error_handler(app)
    app.include_router(drama_auto_router)
路由前缀 /api/drama，与智能体 1 的 /api/drama 共用前缀（按路径合并即可）。
"""
from __future__ import annotations

import asyncio
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, Request
from fastapi.responses import JSONResponse

from auto_core import ApiError, CANVAS_REQUEST, GenerationEngine, owner_key
from auto_runs import RunEngine

router = APIRouter(prefix="/api/drama", tags=["drama-auto-agent3"])
# 同一账号必须共用同一组引擎实例：后台调度循环与 HTTP 命令若持有不同副本，
# 命令写入会被循环的旧内存状态覆盖（暂停/停止失效）。
_ENGINES: Dict[str, tuple] = {}


def ok(data: Any) -> Dict[str, Any]:
    return {"ok": True, "data": data}


def engines(request: Request):
    read_project = getattr(request.app.state, "drama_read_project", None)
    if read_project is None:
        account = request.headers.get("X-Account") or "local-owner"
    else:
        account = request.app.state.drama_account()
        if not account:
            raise ApiError("AUTH_REQUIRED", "请先登录画布。", 401)
        CANVAS_REQUEST.set((request.app, request.cookies.get(getattr(request.app.state, "canvas_auth_cookie", "infinite_canvas_auth"), "")))
    owner = owner_key(account)
    if owner not in _ENGINES:
        gen = GenerationEngine(owner)
        runs = RunEngine(owner, gen, account=account, read_project=read_project)
        gen.recover_on_boot()
        runs.recover_on_boot()
        _ENGINES[owner] = (gen, runs)
    return _ENGINES[owner]


def validate_project_task(request, payload, mock_status):
    reader = getattr(request.app.state, "drama_read_project", None)
    if reader is None:
        return
    if mock_status:
        raise ApiError("MOCK_NOT_AVAILABLE", "正式工作台使用已配置的生成线路。")
    project = reader(str(payload.get("projectId") or ""), request.app.state.drama_account())
    eid = payload.get("episodeId")
    if eid and not any(e["episodeId"] == eid and not e.get("deleted") for e in project["episodes"]):
        raise ApiError("EPISODE_NOT_FOUND", "该分集不属于此项目。", 404)
    target = (payload.get("target") or {}).get("targetId")
    kind = payload.get("purpose")
    production = project["production"]
    if kind == "asset-image":
        exists = any(asset["id"] == target for asset in production["assets"])
    else:
        exists = any(segment["id"] == target and segment["episodeId"] == eid for segment in production["segments"])
    if not exists:
        raise ApiError("TARGET_NOT_FOUND", "请先同步本项目的资产或段落，再发起生成。", 409)


async def dispatch_background(engine, job_id):
    try:
        await engine.real_submit(job_id)
    except ApiError:
        # The engine writes the error into this job so the caller can poll it.
        return


def register_auto_error_handler(app) -> None:
    @app.exception_handler(ApiError)
    async def handle_api_error(request: Request, exc: ApiError):
        return JSONResponse(status_code=exc.status,
                            content={"ok": False, "error": {"code": exc.code, "message": exc.message,
                                                            "details": exc.details}})


# ---------- B 现有 task-client.js 的字段兼容入口 ----------
# B 使用 /api/drama/jobs、purpose=storyboard|segment-video|asset-image、
# providerKind=local|external、status=retrieve-pending、outputs[]。
# 这里做薄转换，B 无需改页面即可切到真实接口。
_B_PURPOSE = {"storyboard": "storyboard-image", "segment-video": "video", "asset-image": "asset-image"}
_B_KIND = {"local": "comfyui", "external": "api"}
_B_STATUS = {"restorable": "retrieve-pending", "needs-check": "failed"}


def _b_shape(job: Dict[str, Any]) -> Dict[str, Any]:
    contract = job.get("clientContract") or {}
    status = job["status"]
    err = job.get("error") or {}
    outputs = []
    for m in job.get("resultMedia") or []:
        outputs.append({"mediaId": m.get("mediaId"), "url": m.get("url"), "mimeType": m.get("mimeType"),
                        "kind": "video" if str(m.get("mimeType", "")).startswith("video") else "image",
                        "versionId": m.get("versionId")})
    return {
        "jobId": contract.get("clientJobId") or job["jobId"],
        "purpose": contract.get("purpose") or job["purpose"],
        "status": _B_STATUS.get(status, status),
        "progress": 100 if status == "succeeded" else (job.get("progress") or {}).get("percent",
            30 if job.get("mock") and status == "running" else None),
        "externalJobId": job.get("externalJobId"),
        "providerKind": contract.get("providerKind") or ("local" if job["route"]["providerKind"] == "comfyui" else "external"),
        "providerId": job["route"].get("providerId"),
        "modelIdOrWorkflow": contract.get("modelIdOrWorkflow") or job["route"].get("modelId") or job["route"].get("workflowBindingId"),
        "routeRevision": job["route"].get("routeRevision"),
        "inputSnapshot": job.get("inputSnapshot") or contract.get("inputSnapshot"),
        "outputs": outputs,
        "errorCode": err.get("code") or ("E_NEEDS_CHECK" if status == "needs-check" else ""),
        "errorMessage": err.get("message") or ("无提交回执，需人工核对原任务" if status == "needs-check" else ""),
        "createdAt": job.get("createdAt"), "updatedAt": job.get("updatedAt"),
    }


@router.post("/jobs")
async def b_submit_job(request: Request, payload: Dict[str, Any] = Body(...)):
    gen, _ = engines(request)
    body = payload.get("payload") or {}
    kind = _B_KIND.get(payload.get("providerKind"), payload.get("providerKind") or "comfyui")
    route = {"providerKind": kind, "providerId": payload.get("providerId"),
             "modelId": payload.get("modelIdOrWorkflow") if kind == "api" else None,
             "workflowBindingId": payload.get("modelIdOrWorkflow") if kind == "comfyui" else None,
             "routeRevision": payload.get("routeRevision") or 1}
    refs = [{"mediaId": r.get("assetId") or r.get("mediaId"), "versionId": r.get("versionId"),
             "order": r.get("order", i + 1), "role": r.get("pinMode") or "asset", "url": r.get("url")}
            for i, r in enumerate(body.get("refs") or [])]
    translated = {
        "projectId": payload.get("projectId"), "episodeId": payload.get("episodeId"),
        "target": {"kind": "segment" if payload.get("segmentId") else "asset",
                   "targetId": payload.get("segmentId") or (payload.get("inputSnapshot") or {}).get("assetId") or payload.get("jobId"),
                   "label": payload.get("segmentId") or "B 提交"},
        "purpose": _B_PURPOSE.get(payload.get("purpose"), payload.get("purpose")),
        "prompt": body.get("prompt") or "", "referenceImages": refs, "route": route,
        "params": {"durationSec": body.get("seconds") or 5, "aspectRatio": body.get("ratio") or "9:16",
                   "width": body.get("width"), "height": body.get("height"), "seed": body.get("seed")},
        "idempotencyKey": payload.get("jobId"), "inputRevision": payload.get("inputRevision") or 1,
        "submittedBy": "agent-b", "mockStatus": payload.get("mockStatus"),
        "clientContract": {"purpose": payload.get("purpose"), "providerKind": payload.get("providerKind"),
                           "modelIdOrWorkflow": payload.get("modelIdOrWorkflow"),
                           "clientJobId": payload.get("jobId"),
                           "inputSnapshot": payload.get("inputSnapshot")},
    }
    validate_project_task(request, translated, payload.get("mockStatus"))
    job, replay = gen.submit(translated, mock_status=payload.get("mockStatus"))
    aliases = gen.store.read("b_aliases", {})
    aliases[payload.get("jobId")] = job["jobId"]
    gen.store.write("b_aliases", aliases)
    if not replay and not payload.get("mockStatus") and not job.get("mock"):
        await gen.real_submit(job["jobId"])
        job = gen.get(job["jobId"])
    return _b_shape(job)


@router.get("/jobs/{job_id}")
def b_get_job(request: Request, job_id: str):
    gen, _ = engines(request)
    real_id = gen.store.read("b_aliases", {}).get(job_id, job_id)
    return _b_shape(gen.get(real_id))


@router.post("/jobs/{job_id}/retrieve")
async def b_retrieve_job(request: Request, job_id: str, payload: Dict[str, Any] = Body(default={})):
    gen, _ = engines(request)
    real_id = gen.store.read("b_aliases", {}).get(job_id, job_id)
    mode = payload.get("mode") or "retrieve"
    job = gen.get(real_id)
    if job.get("mock"):
        gen.recover(real_id, mode)
    else:
        await gen.real_recover(real_id, mode)
    return _b_shape(gen.get(real_id))


@router.get("/generation-routes")
def get_generation_routes(request: Request, projectId: str):
    gen, _ = engines(request)
    return ok(gen.get_routes(projectId))


@router.put("/generation-routes")
def put_generation_routes(request: Request, payload: Dict[str, Any] = Body(...)):
    gen, _ = engines(request)
    project_id = payload.get("projectId")
    routes = payload.get("routes") or {}
    if not project_id:
        raise ApiError("INVALID_PAYLOAD", "缺少 projectId")
    return ok(gen.set_routes(project_id, routes))


@router.get("/capabilities")
def get_capabilities(request: Request, purpose: str, providerKind: str,
                     providerId: Optional[str] = None, modelId: Optional[str] = None):
    gen, _ = engines(request)
    return ok(gen.capabilities(purpose, providerKind, providerId, modelId))


@router.post("/generation-preflight")
def generation_preflight(request: Request, payload: Dict[str, Any] = Body(...)):
    gen, _ = engines(request)
    return ok(gen.preflight_items(payload.get("items") or []))


@router.post("/generation-jobs")
async def create_generation_job(request: Request, payload: Dict[str, Any] = Body(...), mock: Optional[str] = None):
    gen, _ = engines(request)
    mock_status = payload.pop("mockStatus", None) or mock
    validate_project_task(request, payload, mock_status)
    job, replay = gen.submit(payload, mock_status=mock_status)
    if not replay and not mock_status and not job.get("mock"):
        if getattr(request.app.state, "drama_read_project", None) is not None:
            asyncio.create_task(dispatch_background(gen, job["jobId"]))
        else:
            await gen.real_submit(job["jobId"])
            job = gen.get(job["jobId"])
    return ok(job)


@router.get("/generation-jobs")
def list_generation_jobs(request: Request, projectId: Optional[str] = None, episodeId: Optional[str] = None,
                         purpose: Optional[str] = None, status: Optional[str] = None, targetId: Optional[str] = None):
    gen, _ = engines(request)
    filters = {"projectId": projectId, "episodeId": episodeId, "purpose": purpose, "status": status}
    jobs = gen.list_jobs(filters)
    if targetId:
        jobs = [j for j in jobs if (j.get("target") or {}).get("targetId") == targetId]
    return ok({"jobs": jobs, "total": len(jobs)})


@router.get("/generation-jobs/{job_id}")
def get_generation_job(request: Request, job_id: str, mock: Optional[str] = None):
    gen, _ = engines(request)
    return ok(gen.get(job_id, mock_override=mock))


@router.post("/generation-jobs/{job_id}/recover")
async def recover_generation_job(request: Request, job_id: str, payload: Dict[str, Any] = Body(default={})):
    gen, _ = engines(request)
    mode = payload.get("mode") or "retrieve"
    job = gen.get(job_id)
    if job.get("mock"):
        return ok(gen.recover(job_id, mode))
    return ok(await gen.real_recover(job_id, mode))


@router.post("/generation-jobs/{job_id}/submit-real")
async def submit_real(request: Request, job_id: str, force: bool = False):
    gen, _ = engines(request)
    if force and getattr(request.app.state, "drama_read_project", None) is not None:
        raise ApiError("RETRY_REQUIRES_NEW_JOB", "请先核对原回执，再以新任务重试。", 409)
    return ok(await gen.real_submit(job_id, force=force))


@router.post("/runs/preflight")
async def run_preflight(request: Request, payload: Dict[str, Any] = Body(...)):
    _, runs = engines(request)
    return ok(await runs.preflight(payload))


@router.post("/runs")
async def create_run(request: Request, payload: Dict[str, Any] = Body(...), entry: str = "total-page"):
    _, runs = engines(request)
    return ok(await runs.create(payload, entry=payload.get("entry") or entry))


@router.get("/runs")
def list_runs(request: Request, q: Optional[str] = None, status: Optional[str] = None,
              projectId: Optional[str] = None, view: str = "all"):
    _, runs = engines(request)
    return ok({"runs": runs.list_runs({"q": q, "status": status, "projectId": projectId, "view": view})})


@router.get("/runs/{run_id}")
def get_run(request: Request, run_id: str):
    _, runs = engines(request)
    return ok(runs.get(run_id))


@router.get("/runs/{run_id}/events")
def get_run_events(request: Request, run_id: str, since: int = 0):
    _, runs = engines(request)
    detail = runs.get(run_id, tail=400)
    return ok({"events": [e for e in detail["events"] if e.get("seq", 0) > since]})


@router.post("/runs/{run_id}/switch-routes")
def switch_run_routes(request: Request, run_id: str, payload: Dict[str, Any] = Body(...)):
    _, runs = engines(request)
    return ok(runs.switch_routes(run_id, payload.get("generationRoutes") or {}))


@router.post("/runs/{run_id}/commands")
async def run_command(request: Request, run_id: str, payload: Dict[str, Any] = Body(...)):
    _, runs = engines(request)
    return ok(runs.command(run_id, payload.get("command") or "", payload.get("ids")))


@router.get("/demo/seed")
def demo_seed():
    return ok(RunEngine.load_seed())
