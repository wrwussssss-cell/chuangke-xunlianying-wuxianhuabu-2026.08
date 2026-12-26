"""Shared short-drama project state for the Canvas workbench and generation API."""
from pathlib import Path
import copy
import json
import os
import re
import sys
from uuid import UUID

from fastapi import APIRouter, Body, Request

ROOT = Path(__file__).resolve().parent
for directory in ("一键下沉-智能体1工作区", "一键下沉-智能体3工作区"):
    location = str(ROOT / directory)
    if location not in sys.path:
        sys.path.insert(0, location)

import drama_base as projects
import drama_auto_router as generation
import auto_core
import auto_runs
from auto_core import ApiError

router = APIRouter(prefix="/api/drama")


def account(request):
    return projects.current_user(request)


def checked_list(value, label):
    if not isinstance(value, list) or any(not isinstance(item, dict) for item in value):
        raise projects.DramaError(422, "INVALID_PRODUCTION", f"{label}格式不正确。")
    return value


def record_id(value, label):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", value):
        raise projects.DramaError(422, "INVALID_PRODUCTION", f"{label}缺少有效编号。")
    return value


def production_view(project, data):
    """Use the B handoff format and validate every episode against A's project."""
    if data.get("schema") != "dramab.handoff.v1":
        raise projects.DramaError(422, "INVALID_PRODUCTION", "制作数据格式不正确。")
    active_ids = {ep["episodeId"] for ep in project["episodes"] if not ep.get("deleted")}
    supplied = set()
    segment_ids = set()
    assets = []
    for raw in checked_list(data.get("assets"), "资产"):
        asset = copy.deepcopy(raw)
        record_id(asset.get("id"), "资产")
        assets.append(asset)
    if len({a["id"] for a in assets}) != len(assets):
        raise projects.DramaError(422, "INVALID_PRODUCTION", "项目存在重复的资产编号。")
    asset_ids = {a["id"] for a in assets}
    segments = []
    for episode in checked_list(data.get("episodes"), "分集"):
        eid = record_id(episode.get("id"), "分集")
        if eid not in active_ids or eid in supplied:
            raise projects.DramaError(422, "INVALID_PRODUCTION", "制作数据的分集与项目不匹配。")
        supplied.add(eid)
        for raw in checked_list(episode.get("segments"), "段落"):
            segment = copy.deepcopy(raw)
            sid = record_id(segment.get("id"), "段落")
            if sid in segment_ids:
                raise projects.DramaError(422, "INVALID_PRODUCTION", "项目存在重复的段落编号。")
            segment_ids.add(sid)
            for ref in checked_list(segment.get("refs"), "段落参考"):
                if ref.get("assetId") not in asset_ids:
                    raise projects.DramaError(422, "INVALID_PRODUCTION", "段落引用了项目以外的资产。")
            segment["episodeId"] = eid
            segments.append(segment)
    return {"projectId": project["projectId"], "title": project["title"],
            "ratio": (data.get("project") or {}).get("ratio", "9:16"),
            "assets": assets, "segments": segments}


def store_production(base, project, view):
    version = project.get("productionRevision", 0) + 1
    project["productionRevision"] = version
    project["production"] = view
    project["updatedAt"] = projects.now_ms()
    projects.save_project(base, project)
    return version


@router.get("/projects/{project_id}/production")
def get_production(project_id: str, request: Request):
    project = projects.load_project(projects.owner_dir(account(request)), project_id)
    if project.get("deleted") or "production" not in project:
        raise projects.DramaError(404, "PRODUCTION_NOT_FOUND", "这个项目还没有保存制作数据。")
    return projects.ok({"revision": project["productionRevision"], "production": project["production"]})


@router.put("/projects/{project_id}/production")
def put_production(project_id: str, request: Request, body: dict = Body(...)):
    base = projects.owner_dir(account(request))
    with projects.LOCK:
        project = projects.load_project(base, project_id)
        if project.get("deleted"):
            raise projects.DramaError(404, "PROJECT_NOT_FOUND", "项目不存在。")
        if (body.get("project") or {}).get("id") != project_id:
            raise projects.DramaError(422, "INVALID_PRODUCTION", "制作数据不属于此项目。")
        projects.check_revision(body.get("expectedProductionRevision"), project.get("productionRevision", 0), {})
        view = production_view(project, body)
        return projects.ok({"revision": store_production(base, project, view), "production": view})


@router.put("/studio-projects/{client_id}")
def sync_studio(client_id: str, request: Request, body: dict = Body(...)):
    return save_studio(client_id, account(request), body)


@router.get("/studio-projects")
def list_studio(request: Request):
    username = account(request)
    base = projects.owner_dir(username)
    records = []
    unreadable = 0
    with projects.LOCK:
        unreadable += apply_studio_recovery(base, username)
        for path in projects.list_project_files(base):
            try:
                with open(path, encoding="utf-8") as stream:
                    item = json.load(stream)
                if not isinstance(item, dict):
                    raise ValueError("Invalid project document")
            except (OSError, ValueError):
                unreadable += 1
                continue
            if not item.get("studioClientId"):
                continue
            records.append({"id": item["studioClientId"], "rev": item.get("studioRevision", 0),
                            "deleted": bool(item.get("deleted")), "purged": bool(item.get("purged")),
                            "state": None if item.get("deleted") else item.get("studioState")})
    return projects.ok({"projects": records, "unreadable": unreadable})


def apply_studio_recovery(base, username):
    """Import an owner-scoped local recovery batch under the normal project lock."""
    pending = Path(base) / "studio-recovery-pending.json"
    if not pending.is_file():
        return 0
    try:
        batch = checked_list(json.loads(pending.read_text(encoding="utf-8")), "待恢复项目")
    except (OSError, ValueError, projects.DramaError):
        return 1
    conflicts = 0
    for body in batch:
        try:
            client_id = record_id((body.get("project") or {}).get("id"), "待恢复项目")
            save_studio(client_id, username, body)
        except projects.DramaError:
            conflicts += 1
    if not conflicts:
        pending.rename(pending.with_name(projects.new_id("studio-recovery-applied") + ".json"))
    return conflicts


def studio_result(project):
    return projects.ok({"projectId": project["projectId"], "revision": project["productionRevision"],
                        "studioRevision": project["studioRevision"], "stateStored": "studioState" in project,
                        "supportsPurge": True})


def save_studio(client_id, username, body):
    """Atomically save the complete editor state together with its production handoff."""
    try:
        project_id = "prj_" + UUID(client_id).hex
    except ValueError:
        raise projects.DramaError(422, "INVALID_PRODUCTION", "剧本项目编号不正确。")
    info = body.get("project") or {}
    revision = info.get("rev")
    if info.get("id") != client_id or type(revision) is not int or revision < 1:
        raise projects.DramaError(422, "INVALID_PRODUCTION", "项目或修订编号不正确。")
    state = body.get("studioState")
    if state is not None:
        if not isinstance(state, dict) or state.get("id") != client_id or state.get("rev") != revision or \
                not isinstance(state.get("source"), str) or state["source"] != (body.get("sourceText") or "") or \
                not isinstance(state.get("title"), str) or not state["title"].strip():
            raise projects.DramaError(422, "INVALID_PRODUCTION", "项目原稿或完整工作台数据不匹配。")
        checked_list(state.get("episodes"), "剧本分集")
        checked_list(state.get("assets"), "剧本资产")
        expected = body.get("expectedStudioRevision")
        if type(expected) is not int or expected < 0:
            raise projects.DramaError(422, "INVALID_PRODUCTION", "缺少同步基准版本。")
    base = projects.owner_dir(username)
    with projects.LOCK:
        try:
            project = projects.load_project(base, project_id)
            if project.get("deleted") or project.get("studioClientId") != client_id:
                raise projects.DramaError(409, "PROJECT_NOT_AVAILABLE", "正式工作台项目已删除或编号已占用。")
            saved = project.get("studioRevision", 0)
            prior_state = project.get("studioState")
            if revision < saved:
                raise projects.DramaError(409, "REVISION_CONFLICT", "制作数据已有更新，请重开项目。")
            if revision == saved:
                if state is not None and prior_state is None:
                    project["studioState"] = state
                    projects.save_project(base, project)
                elif state is not None and state != prior_state:
                    raise projects.DramaError(409, "REVISION_CONFLICT", "同一版本在另一窗口已有更新，本地草稿已保留。")
                return studio_result(project)
            if prior_state is not None and (state is None or expected != saved):
                raise projects.DramaError(409, "REVISION_CONFLICT", "另一窗口已保存更新，请从项目库打开最新版本。")
        except projects.DramaError as exc:
            if exc.status != 404:
                raise
            project = projects.build_project(projects.ProjectCreate(title=str(info.get("title") or "剧本")), username)
            project["projectId"] = project_id
            project["studioClientId"] = client_id

        original = body.get("sourceText") or ""
        old = {ep["episodeId"]: ep for ep in project["episodes"]}
        project["sourceRevision"] += original != project["sourceText"]
        project["sourceText"] = original
        project["title"] = str(info.get("title") or project["title"])[:120]
        snapshot_episodes = []
        for order, item in enumerate(checked_list(body.get("episodes"), "分集"), 1):
            eid = record_id(item.get("id"), "分集")
            prior = old.get(eid, {})
            script = str(item.get("source") or "")
            script_revision = prior.get("scriptRevision", 0) + (script != prior.get("script") or not prior)
            snapshot_episodes.append({
                "episodeId": eid, "order": order, "title": str(item.get("title") or f"第 {order} 集"),
                "script": script, "scriptRevision": script_revision, "sourceRevision": project["sourceRevision"],
                "confirmedRevision": script_revision if item.get("confirmed") else None, "deleted": False,
                "updatedAt": projects.now_ms(),
            })
        project["episodes"] = snapshot_episodes
        project["studioRevision"] = revision
        if state is not None:
            project["studioState"] = state
        project["revision"] += 1
        view = production_view(project, body)
        store_production(base, project, view)
        return studio_result(project)


def studio_was_deleted(client_id, username):
    """Check late archive writes without acquiring a second lock."""
    try:
        project_id = "prj_" + UUID(str(client_id)).hex
    except ValueError:
        return False
    try:
        return bool(projects.load_project(projects.owner_dir(username), project_id).get("deleted"))
    except projects.DramaError as exc:
        if exc.status != 404:
            raise
        return False


@router.delete("/studio-projects/{client_id}")
def delete_studio(client_id: str, request: Request, expected: int | None = None, purge: bool = False,
                  evidence: dict | None = Body(default=None)):
    try:
        project_id = "prj_" + UUID(client_id).hex
    except ValueError:
        raise projects.DramaError(422, "INVALID_PRODUCTION", "剧本项目编号不正确。")
    username = account(request)
    base = projects.owner_dir(username)
    with projects.LOCK:
        project = projects.load_project(base, project_id)
        if project.get("studioClientId") != client_id or project.get("projectId") != project_id:
            raise projects.DramaError(409, "PROJECT_NOT_AVAILABLE", "项目编号与工作台不匹配。")
        if project.get("deleted") and project.get("purged"):
            return projects.ok(project["cleanup"])
        if not purge or project.get("deleted"):
            raise projects.DramaError(409, "DELETE_CONFIRMATION", "请刷新画布后从项目库重新确认删除。")
        state = project.get("studioState")
        if (not state or state.get("id") != client_id or expected is None
                or expected != project.get("studioRevision") or expected != state.get("rev")):
            raise projects.DramaError(409, "REVISION_CONFLICT", "项目在另一窗口更新过，请核对最新版本后再删除。")
        cleanup = getattr(request.app.state, "drama_purge", None)
        if not cleanup:
            raise projects.DramaError(503, "PURGE_UNAVAILABLE", "请重启画布服务后再删除。")

        def commit(result):
            # Keep the revision fence for stale clients, never scripts, prompts or media snapshots.
            tombstone = {k: project[k] for k in ("schemaVersion", "ownerKey", "projectId", "createdAt",
                         "studioClientId", "studioRevision") if k in project}
            tombstone.update(title="已删除项目", episodes=[], revision=project["revision"] + 1,
                             deleted=True, purged=True, cleanup=dict(result), updatedAt=projects.now_ms())
            projects.save_project(base, tombstone)

        try:
            with generation.project_task_cleanup(username, project_id) as tasks:
                return projects.ok(cleanup(request, project, tasks, commit, (evidence or {}).get("workspace", [])))
        except (OSError, ValueError) as exc:
            raise projects.DramaError(503, "PURGE_FAILED", "清理失败，请检查文件占用、目录权限和存储状态后重试。") from exc


def read_snapshot(project_id, username):
    try:
        project = projects.load_project(projects.owner_dir(username), project_id)
        if project.get("deleted"):
            raise projects.DramaError(404, "PROJECT_NOT_FOUND", "项目不存在。")
    except projects.DramaError as exc:
        raise ApiError(exc.code, exc.message, exc.status) from exc
    if "production" not in project:
        raise ApiError("PRODUCTION_NOT_FOUND", "请先从剧本工作台保存制作数据。", 409)
    return project


def mount(app, auth_context, credential_check):
    runtime = Path(os.getenv("INFINITE_CANVAS_RUNTIME_DIR", str(ROOT))) / "data"
    projects.DATA_DIR = str(runtime / "drama-projects")
    auto_core.DATA_ROOT = runtime / "drama-jobs"
    auto_runs.DATA_ROOT = auto_core.DATA_ROOT
    app.state.drama_account = auth_context.get
    app.state.drama_credential_check = credential_check
    app.state.drama_read_project = read_snapshot
    projects.register_error_handler(app)
    generation.register_auto_error_handler(app)
    app.include_router(projects.router)
    app.include_router(router)
    app.include_router(generation.router)
