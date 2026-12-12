# -*- coding: utf-8 -*-
"""智能体 1 · 项目与分集底座（X01–X05 / P01 / P03 / P04 / S01 / S02）

独立工作区模块：提供 FastAPI APIRouter，可直接被无限画布 main.py include_router，
也可用 run_server.py 独立启动（默认 3010 端口）供 A/B/C 三方并行联调。

数据落盘：data/drama/<ownerKey>/<projectId>.json（一项目一文件，天然隔离）
迁移索引：data/drama/<ownerKey>/index.json（migrationKey -> projectId，保证幂等）
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import threading
import time
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Header, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

HERE = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(HERE, "data", "drama")
MOCK_DIR = os.path.join(HERE, "mock")
SCHEMA_VERSION = 1
LOCK = threading.RLock()

# 正式入口（main.py 挂载）只认画布登录态；独立工作区联调时由 run_server.py 打开测试头开关。
_STANDALONE_AUTH = False


def enable_standalone_auth():
    """仅在独立工作区联调服务调用；正式入口不要调用。"""
    global _STANDALONE_AUTH
    _STANDALONE_AUTH = True


router = APIRouter(prefix="/api/drama")


# ---------------------------------------------------------------------------
# 错误与工具
# ---------------------------------------------------------------------------
class DramaError(Exception):
    def __init__(self, status: int, code: str, message: str, details: Optional[dict] = None):
        self.status = status
        self.code = code
        self.message = message
        self.details = details or {}


def register_error_handler(app):
    """主应用挂载路由时一并注册，保证错误体形状一致。"""
    @app.exception_handler(DramaError)
    async def _handler(request: Request, exc: DramaError):
        return JSONResponse(
            status_code=exc.status,
            content={"ok": False, "error": {"code": exc.code, "message": exc.message, "details": exc.details}},
        )


def ok(data: Any) -> dict:
    return {"ok": True, "data": data}


def now_ms() -> int:
    return int(time.time() * 1000)


def owner_key(username: Optional[str]) -> str:
    name = (username or "local-owner").strip() or "local-owner"
    return hashlib.sha256(name.encode("utf-8")).hexdigest()[:16]


def owner_dir(username: Optional[str]) -> str:
    path = os.path.join(DATA_DIR, owner_key(username))
    os.makedirs(path, exist_ok=True)
    return path


def new_project_id() -> str:
    return "prj_" + secrets.token_hex(16)


def new_id(prefix: str) -> str:
    return prefix + "_" + secrets.token_hex(12)


def atomic_write(path: str, payload: dict):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def project_path(base: str, project_id: str) -> str:
    # 只接受本模块生成的 ID 形状，避免路径穿越
    if not re.fullmatch(r"prj_[0-9a-f]{32}", project_id or ""):
        raise DramaError(404, "PROJECT_NOT_FOUND", "项目不存在")
    return os.path.join(base, project_id + ".json")


def index_path(base: str) -> str:
    return os.path.join(base, "index.json")


def load_index(base: str) -> dict:
    path = index_path(base)
    if not os.path.exists(path):
        return {"migrationKeys": {}, "projectIds": []}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {"migrationKeys": {}, "projectIds": []}
    data.setdefault("migrationKeys", {})
    data.setdefault("projectIds", [])
    return data


def save_index(base: str, index: dict):
    atomic_write(index_path(base), index)


def load_project(base: str, project_id: str) -> dict:
    path = project_path(base, project_id)
    if not os.path.exists(path):
        raise DramaError(404, "PROJECT_NOT_FOUND", "项目不存在或不属于当前账号")
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        raise DramaError(500, "STORAGE_CORRUPTED", "项目数据读取失败")


def save_project(base: str, project: dict):
    atomic_write(project_path(base, project["projectId"]), project)


def list_project_files(base: str) -> List[str]:
    if not os.path.isdir(base):
        return []
    return [os.path.join(base, n) for n in sorted(os.listdir(base))
            if re.fullmatch(r"prj_[0-9a-f]{32}\.json", n)]


def current_user(request: Request, x_account: Optional[str] = None) -> Optional[str]:
    """正式入口只认画布登录态；X-Account 仅在独立工作区联调时可用。

    正式版中间件已把用户名写入 main.AUTH_USER_CONTEXT，这里优先复用；
    否则用画布 Cookie（infinite_canvas_auth）经 auth_user_from_token 解析。
    两者都拿不到即视为未登录，用户在独立工作区联调时回退 local-owner。
    """
    account_reader = getattr(request.app.state, "drama_account", None)
    if account_reader is not None:
        user = account_reader()
        if user:
            return user
        raise DramaError(401, "AUTH_REQUIRED", "请先登录画布账号")
    # 独立工作区可继续按原方式识别账号。
    try:
        import main as canvas_main  # type: ignore
        context_var = getattr(canvas_main, "AUTH_USER_CONTEXT", None)
        if context_var is not None:
            username = context_var.get()
            if username:
                return username
    except Exception:
        pass
    # 2) 正式入口：画布 Cookie 验签
    cookie = request.cookies.get("infinite_canvas_auth", "")
    if cookie:
        try:
            import main as canvas_main  # type: ignore
            parse = getattr(canvas_main, "auth_user_from_token", None)
            if parse is not None:
                username = parse(cookie)
                if username:
                    return username
        except Exception:
            pass
        # 未通过画布验签的 Cookie 绝不接受（防止伪造账号隔离）
        if not _STANDALONE_AUTH:
            raise DramaError(401, "AUTH_REQUIRED", "请先登录画布账号")
    # 3) 独立工作区联调：允许 X-Account 头或本机默认账号
    if _STANDALONE_AUTH:
        if x_account:
            return x_account
        return "local-owner"
    raise DramaError(401, "AUTH_REQUIRED", "请先登录画布账号")


def check_revision(expected: Optional[int], actual: int, content: Any):
    if expected is None:
        return
    try:
        expected = int(expected)
    except (TypeError, ValueError):
        raise DramaError(400, "INVALID_PAYLOAD", "expectedRevision 必须是整数")
    if expected != actual:
        raise DramaError(409, "REVISION_CONFLICT", "内容已被其他窗口更新，请载入最新或保留草稿", {
            "currentRevision": actual,
            "current": content,
        })


# ---------------------------------------------------------------------------
# 原稿集号识别（S02）
# ---------------------------------------------------------------------------
MARKER_PATTERNS = [
    re.compile(r"第\s*(\d+)\s*集"),
    re.compile(r"EP(?:ISODE)?\.?\s*0*(\d+)", re.IGNORECASE),
]


def detect_markers(source_text: str) -> List[dict]:
    hits: List[tuple] = []
    for pattern in MARKER_PATTERNS:
        for m in pattern.finditer(source_text or ""):
            hits.append((m.start(), m.end(), int(m.group(1)), m.group(0).strip()))
    hits.sort(key=lambda x: (x[0], x[1]))
    result = []
    for start, end, number, label in hits:
        if any(item["index"] == number for item in result):
            continue
        result.append({
            "index": number,
            "label": label,
            "sourceStart": start,
            "sourceEnd": end,
            "bodyStart": min(end + 1, len(source_text or "")),
        })
    for i, item in enumerate(result):
        item["bodyEnd"] = result[i + 1]["sourceStart"] if i + 1 < len(result) else len(source_text or "")
    return result


def normalize_markers(markers: List[dict]) -> List[dict]:
    """保留集号标记位置与对应正文范围，供覆盖/顺序/重叠校验使用。"""
    return [{
        "index": int(m["index"]),
        "label": m.get("label", ""),
        "sourceStart": int(m.get("sourceStart", 0)),
        "sourceEnd": int(m.get("sourceEnd", 0)),
        "bodyStart": int(m.get("bodyStart", m.get("sourceStart", 0))),
        "bodyEnd": int(m.get("bodyEnd", m.get("sourceEnd", 0))),
    } for m in markers]


def episodes_from_markers(markers: List[dict], source_text: str, source_revision: int,
                          username: Optional[str]) -> List[dict]:
    """按原稿集号直接建立可编辑分集：标题用集号标记，正文取该集正文范围。"""
    result = []
    text = source_text or ""
    for i, marker in enumerate(markers):
        body_start = int(marker.get("bodyStart", marker.get("sourceStart", 0)))
        body_end = int(marker.get("bodyEnd", 0))
        if not body_end or body_end <= body_start:
            body_end = len(text)
        body_end = min(body_end, len(text))
        result.append({
            "episodeId": new_id("ep"),
            "order": i + 1,
            "title": marker.get("label") or f"第 {marker.get('index', i + 1)} 集",
            "script": text[body_start:body_end],
            "sourceStart": int(marker.get("sourceStart", 0)),
            "sourceEnd": int(marker.get("sourceEnd", 0)),
            "bodyStart": body_start,
            "bodyEnd": body_end,
            "sourceRevision": source_revision,
            "scriptRevision": 1,
            "confirmedRevision": None,
            "deleted": False,
            "updatedAt": now_ms(),
        })
    return result


# ---------------------------------------------------------------------------
# 请求模型
# ---------------------------------------------------------------------------
class ProjectCreate(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    kind: str = "剧本"
    strategy: str = "existing-markers"
    sourceText: str = ""
    sourceId: Optional[str] = None
    sourceRevision: int = 1
    plannedEpisodes: int = Field(default=0, ge=0, le=1000)
    coverMediaId: Optional[str] = None


class ProjectPatch(BaseModel):
    expectedRevision: int
    title: Optional[str] = Field(default=None, max_length=120)
    kind: Optional[str] = None
    strategy: Optional[str] = None
    plannedEpisodes: Optional[int] = Field(default=None, ge=0, le=1000)
    coverMediaId: Optional[str] = None


class SourceSave(BaseModel):
    sourceText: str
    expectedRevision: int
    kind: Optional[str] = None
    strategy: Optional[str] = None


class EpisodeCreate(BaseModel):
    title: str = ""
    script: str = ""
    expectedRevision: int
    sourceStart: Optional[int] = None
    sourceEnd: Optional[int] = None


class EpisodePatch(BaseModel):
    script: Optional[str] = None
    title: Optional[str] = None
    expectedScriptRevision: int
    confirmedRevision: Optional[int] = None


class BoundaryLock(BaseModel):
    expectedRevision: int
    markers: Optional[List[dict]] = None


class CandidateEpisode(BaseModel):
    title: str = ""
    script: str = ""
    sourceStart: Optional[int] = None
    sourceEnd: Optional[int] = None


class BoundaryCheck(BaseModel):
    boundaryRevision: int
    apply: bool = False
    candidate: dict


class ConfirmRequest(BaseModel):
    episodeId: str
    expectedScriptRevision: int


class MigrateRequest(BaseModel):
    legacyId: str = Field(min_length=1)
    legacySource: str = "localStorage"
    title: Optional[str] = None
    kind: str = "剧本"
    strategy: str = "existing-markers"
    sourceText: str = ""
    plannedEpisodes: int = 0
    episodes: List[dict] = Field(default_factory=list)
    coverMediaId: Optional[str] = None


class SeedRequest(BaseModel):
    force: bool = False


class TextJobRequest(BaseModel):
    kind: str = "plan"
    targetIds: List[str] = Field(default_factory=list)
    inputRevision: int = 1
    providerId: Optional[str] = None
    result: Optional[dict] = None


# ---------------------------------------------------------------------------
# 项目：新建 / 列表 / 详情 / 修改
# ---------------------------------------------------------------------------
def build_project(payload: ProjectCreate, username: Optional[str]) -> dict:
    ts = now_ms()
    return {
        "schemaVersion": SCHEMA_VERSION,
        "projectId": new_project_id(),
        "ownerKey": owner_key(username),
        "title": payload.title.strip(),
        "kind": payload.kind or "剧本",
        "strategy": payload.strategy or "existing-markers",
        "sourceText": payload.sourceText or "",
        "sourceId": payload.sourceId or new_id("src"),
        "sourceRevision": max(1, int(payload.sourceRevision or 1)),
        "plannedEpisodes": int(payload.plannedEpisodes or 0),
        "coverMediaId": payload.coverMediaId,
        "revision": 1,
        "status": {"script": "draft", "assets": "none", "segments": "none"},
        "migration": None,
        "boundary": {"revision": 0, "expectedCount": 0, "markers": []},
        "episodes": [],
        "createdAt": ts,
        "updatedAt": ts,
    }


def project_summary(project: dict) -> dict:
    return {
        "projectId": project["projectId"],
        "title": project.get("title", ""),
        "kind": project.get("kind", ""),
        "episodeCount": sum(1 for e in project.get("episodes", []) if not e.get("deleted")),
        "sourceRevision": project.get("sourceRevision", 1),
        "plannedEpisodes": project.get("plannedEpisodes", 0),
        "coverMediaId": project.get("coverMediaId"),
        "revision": project.get("revision", 1),
        "migration": project.get("migration"),
        "createdAt": project.get("createdAt", 0),
        "updatedAt": project.get("updatedAt", 0),
    }


@router.post("/projects")
def create_project(payload: ProjectCreate, request: Request, x_account: Optional[str] = Header(default=None)):
    user = current_user(request, x_account)
    base = owner_dir(user)
    project = build_project(payload, user)
    # 有明确集号的剧本：新建即建立可编辑分集并锁定边界
    markers = detect_markers(project.get("sourceText", "")) if project["kind"] == "剧本" else []
    markers = normalize_markers(markers)
    if markers:
        project["detectedMarkers"] = markers
        project["boundary"] = {"revision": 1, "expectedCount": len(markers), "markers": markers}
        project["episodes"] = episodes_from_markers(markers, project["sourceText"],
                                                    project["sourceRevision"], user)
        if not project.get("plannedEpisodes"):
            project["plannedEpisodes"] = len(markers)
    with LOCK:
        save_project(base, project)
        index = load_index(base)
        if project["projectId"] not in index["projectIds"]:
            index["projectIds"].append(project["projectId"])
        save_index(base, index)
    return ok({
        "projectId": project["projectId"], "revision": project["revision"],
        "sourceRevision": project["sourceRevision"], "plannedEpisodes": project["plannedEpisodes"],
        "title": project["title"], "createdAt": project["createdAt"],
        "episodeCount": len(project["episodes"]),
        "boundaryRevision": project["boundary"].get("revision", 0),
        "autoEpisodes": bool(markers),
    })


@router.get("/projects")
def list_projects(request: Request, q: str = "", sort: str = "updatedAt", order: str = "desc",
                  x_account: Optional[str] = Header(default=None)):
    base = owner_dir(current_user(request, x_account))
    projects = []
    with LOCK:
        for path in list_project_files(base):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    projects.append(project_summary(json.load(f)))
            except (OSError, ValueError):
                continue
    if q:
        projects = [p for p in projects if q.lower() in (p.get("title") or "").lower()]
    reverse = (order or "desc").lower() != "asc"
    key = sort if sort in ("updatedAt", "title", "createdAt", "episodeCount") else "updatedAt"
    projects.sort(key=lambda p: str(p.get(key, "")), reverse=reverse)
    return ok({"projects": projects})


@router.get("/projects/{project_id}")
def get_project(project_id: str, request: Request, x_account: Optional[str] = Header(default=None)):
    base = owner_dir(current_user(request, x_account))
    with LOCK:
        return ok(load_project(base, project_id))


@router.patch("/projects/{project_id}")
def patch_project(project_id: str, payload: ProjectPatch, request: Request,
                  x_account: Optional[str] = Header(default=None)):
    base = owner_dir(current_user(request, x_account))
    with LOCK:
        project = load_project(base, project_id)
        check_revision(payload.expectedRevision, project["revision"], project_summary(project))
        for field in ("title", "kind", "strategy", "plannedEpisodes", "coverMediaId"):
            value = getattr(payload, field)
            if value is not None:
                project[field] = value.strip() if field == "title" and isinstance(value, str) else value
        project["revision"] += 1
        project["updatedAt"] = now_ms()
        save_project(base, project)
    return ok({"projectId": project_id, "revision": project["revision"]})


@router.delete("/projects/{project_id}")
def delete_project(project_id: str, request: Request, x_account: Optional[str] = Header(default=None)):
    base = owner_dir(current_user(request, x_account))
    with LOCK:
        project = load_project(base, project_id)
        project["deleted"] = True
        project["revision"] += 1
        project["updatedAt"] = now_ms()
        save_project(base, project)
    return ok({"projectId": project_id, "deleted": True, "revision": project["revision"]})


# ---------------------------------------------------------------------------
# 原稿与边界
# ---------------------------------------------------------------------------
@router.post("/projects/{project_id}/source")
def save_source(project_id: str, payload: SourceSave, request: Request,
                x_account: Optional[str] = Header(default=None)):
    base = owner_dir(current_user(request, x_account))
    with LOCK:
        project = load_project(base, project_id)
        check_revision(payload.expectedRevision, project["revision"], {"revision": project["revision"]})
        markers = detect_markers(payload.sourceText)
        project["sourceText"] = payload.sourceText
        project["sourceId"] = new_id("src")
        project["sourceRevision"] = int(project.get("sourceRevision", 1)) + 1
        if payload.kind is not None:
            project["kind"] = payload.kind
        if payload.strategy is not None:
            project["strategy"] = payload.strategy
        project["revision"] += 1
        project["updatedAt"] = now_ms()
        # 原稿更新后，用最新集号重新锁定边界（边界 revision 递增，分集不强制重建）
        detected = normalize_markers(markers)
        project["detectedMarkers"] = detected
        project["boundary"] = {
            "revision": int(project.get("boundary", {}).get("revision", 0)) + 1,
            "expectedCount": len(detected),
            "markers": detected,
            "sourceRevision": project["sourceRevision"],
        }
        # 已存在的分集同步到新原稿版本，避免旧 sourceRevision 造成误判
        for episode in project.get("episodes", []):
            if not episode.get("deleted"):
                episode["sourceRevision"] = project["sourceRevision"]
        save_project(base, project)
        boundary = dict(project["boundary"])
    return ok({
        "sourceId": project["sourceId"],
        "sourceRevision": project["sourceRevision"],
        "revision": project["revision"],
        "detectedMarkers": detected,
        "detectedCount": len(detected),
        "boundary": boundary,
        "boundaryRelocked": True,
    })


@router.post("/projects/{project_id}/boundaries")
def lock_boundaries(project_id: str, payload: BoundaryLock, request: Request,
                    x_account: Optional[str] = Header(default=None)):
    base = owner_dir(current_user(request, x_account))
    with LOCK:
        project = load_project(base, project_id)
        check_revision(payload.expectedRevision, project["revision"], {"revision": project["revision"]})
        markers = normalize_markers(payload.markers) if payload.markers is not None \
            else project.get("detectedMarkers", detect_markers(project.get("sourceText", "")))
        if not markers:
            markers = detect_markers(project.get("sourceText", ""))
        project["boundary"] = {
            "revision": int(project.get("boundary", {}).get("revision", 0)) + 1,
            "expectedCount": len(markers),
            "markers": normalize_markers(markers),
        }
        project["revision"] += 1
        project["updatedAt"] = now_ms()
        save_project(base, project)
        boundary = dict(project["boundary"])
    return ok({"boundary": boundary, "warnings": []})


def validate_candidate_ranges(markers: List[dict], candidates: List[dict]) -> List[dict]:
    """候选分集写入前的范围校验：覆盖、顺序、重叠三类。

    每个 marker 用 [bodyStart, bodyEnd) 表示本集正文范围；候选用
    sourceStart/sourceEnd（缺省回退 bodyStart/bodyEnd）表示它覆盖的范围。
    """
    findings: List[dict] = []
    ranges = []
    for i, cand in enumerate(candidates):
        cand = cand or {}
        start = cand.get("sourceStart")
        end = cand.get("sourceEnd")
        marker = markers[i] if i < len(markers) else {}
        if start is None:
            start = marker.get("bodyStart", marker.get("sourceStart", 0))
        if end is None:
            end = marker.get("bodyEnd", marker.get("sourceEnd", 0))
        try:
            start, end = int(start), int(end)
        except (TypeError, ValueError):
            findings.append({"type": "invalid_range", "index": i + 1,
                             "message": "分集范围必须是整数"})
            start, end = 0, 0
        if end < start:
            findings.append({"type": "invalid_range", "index": i + 1,
                             "message": "sourceEnd 小于 sourceStart",
                             "sourceStart": start, "sourceEnd": end})
        ranges.append((start, end))

    # 覆盖：每个 marker 的正文范围必须被候选完整覆盖
    for i, marker in enumerate(markers):
        want_start = int(marker.get("bodyStart", marker.get("sourceStart", 0)))
        want_end = int(marker.get("bodyEnd", marker.get("sourceEnd", 0)))
        if want_end <= want_start:
            continue
        covered = any(s <= want_start and e >= want_end for s, e in ranges)
        if not covered:
            findings.append({
                "type": "coverage_gap",
                "index": int(marker.get("index", i + 1)),
                "label": marker.get("label", ""),
                "expectedBodyStart": want_start,
                "expectedBodyEnd": want_end,
                "message": "原稿正文范围未被任何候选分集完整覆盖",
            })

    # 顺序：候选按 sourceStart 排序后，集号必须单调且位置与 marker 对应
    last_start = -1
    for i, (start, end) in enumerate(ranges):
        if start < last_start:
            findings.append({
                "type": "order_mismatch",
                "index": i + 1,
                "sourceStart": start,
                "previousSourceStart": last_start,
                "message": "候选分集顺序与原稿集号顺序不一致",
            })
        last_start = start

    # 重叠：任意两个候选范围不得相交（空范围不参与）
    for i in range(len(ranges)):
        for j in range(i + 1, len(ranges)):
            s1, e1 = ranges[i]
            s2, e2 = ranges[j]
            if s1 >= e1 or s2 >= e2:
                continue
            if s1 < e2 and s2 < e1:
                findings.append({
                    "type": "overlap",
                    "indexA": i + 1,
                    "indexB": j + 1,
                    "rangeA": [s1, e1],
                    "rangeB": [s2, e2],
                    "message": "候选分集范围与原稿分集边界重叠",
                })
    return findings


@router.post("/projects/{project_id}/boundary-check")
def boundary_check(project_id: str, payload: BoundaryCheck, request: Request,
                   x_account: Optional[str] = Header(default=None)):
    base = owner_dir(current_user(request, x_account))
    boundary_snapshot = None
    with LOCK:
        project = load_project(base, project_id)
        boundary = project.get("boundary", {})
        if int(payload.boundaryRevision) != int(boundary.get("revision", 0)):
            raise DramaError(409, "REVISION_CONFLICT", "分集边界版本不匹配，请重新读取边界", {
                "currentBoundaryRevision": boundary.get("revision", 0),
                "currentBoundary": boundary,
            })
        expected = int(boundary.get("expectedCount", 0))
        markers = boundary.get("markers", [])
        candidates = (payload.candidate or {}).get("episodes") or []
        actual = len(candidates)
        findings = []
        if actual != expected:
            findings.append({
                "type": "episode_count_mismatch",
                "expectedCount": expected,
                "actualCount": actual,
            })
        for i, marker in enumerate(markers):
            cand = candidates[i] if i < len(candidates) else {}
            cand = cand or {}
            cand_title = str(cand.get("title", ""))
            expected_index = int(marker.get("index", i + 1))
            marker_digits = re.findall(r"\d+", str(marker.get("label", "")))
            label_index = int(marker_digits[-1]) if marker_digits else expected_index
            if i >= actual:
                findings.append({
                    "type": "missing_episode",
                    "index": expected_index,
                    "label": marker.get("label", ""),
                    "sourceStart": marker.get("sourceStart", 0),
                    "sourceEnd": marker.get("sourceEnd", 0),
                })
            elif cand_title and not re.search(rf"(?<!\d)0*{label_index}(?!\d)", cand_title):
                findings.append({
                    "type": "episode_marker_mismatch",
                    "index": expected_index,
                    "expectedLabel": marker.get("label", ""),
                    "actualTitle": cand_title,
                })
        findings.extend(validate_candidate_ranges(markers, candidates))
        current_episodes = [{
            "episodeId": e.get("episodeId"),
            "order": e.get("order"),
            "title": e.get("title"),
            "scriptRevision": e.get("scriptRevision"),
        } for e in project.get("episodes", []) if not e.get("deleted")]
        if findings:
            raise DramaError(422, "BOUNDARY_COVERAGE_FAILED",
                             f"分集边界校验失败：覆盖 {expected} 集、收到 {actual} 集；原分集未改动。", {
                                 "expectedCount": expected,
                                 "actualCount": actual,
                                 "findings": findings,
                                 "applied": False,
                                 "currentEpisodes": current_episodes,
                             })
        boundary_snapshot = boundary
        if payload.apply:
            # 三类校验全部通过才落盘：按 order 复用稳定 episodeId
            old = [e for e in project.get("episodes", []) if not e.get("deleted")]
            new_episodes = []
            for i, cand in enumerate(candidates):
                cand = cand or {}
                base_ep = old[i] if i < len(old) else {}
                marker = markers[i] if i < len(markers) else {}
                episode_id = base_ep.get("episodeId") or new_id("ep")
                new_episodes.append({
                    "episodeId": episode_id,
                    "order": i + 1,
                    "title": cand.get("title") or base_ep.get("title") or f"第 {i + 1} 集",
                    "script": cand.get("script", ""),
                    "sourceStart": cand.get("sourceStart", marker.get("sourceStart", 0)),
                    "sourceEnd": cand.get("sourceEnd", marker.get("sourceEnd", 0)),
                    "bodyStart": marker.get("bodyStart", cand.get("sourceStart", 0)),
                    "bodyEnd": marker.get("bodyEnd", cand.get("sourceEnd", 0)),
                    "sourceRevision": project.get("sourceRevision", 1),
                    "scriptRevision": int(base_ep.get("scriptRevision", 0)) + 1,
                    "confirmedRevision": None,
                    "deleted": False,
                    "updatedAt": now_ms(),
                })
            project["episodes"] = new_episodes
            project["revision"] += 1
            project["updatedAt"] = now_ms()
            save_project(base, project)
            result_episodes = [{
                "episodeId": e["episodeId"], "order": e["order"], "title": e["title"],
                "scriptRevision": e["scriptRevision"], "confirmedRevision": e["confirmedRevision"],
            } for e in new_episodes]
        else:
            result_episodes = current_episodes
    return ok({
        "applied": bool(payload.apply),
        "expectedCount": expected,
        "actualCount": actual,
        "boundaryRevision": int(boundary_snapshot.get("revision", 0)),
        "episodes": result_episodes,
        "checks": ["coverage", "order", "overlap"],
        "revision": load_project(base, project_id)["revision"],
    })


# ---------------------------------------------------------------------------
# 分集：列表 / 新增 / 逐集编辑 / 确认
# ---------------------------------------------------------------------------
def episode_public(e: dict, include_script: bool = True) -> dict:
    data = {
        "episodeId": e.get("episodeId"),
        "order": e.get("order"),
        "title": e.get("title", ""),
        "sourceStart": e.get("sourceStart", 0),
        "sourceEnd": e.get("sourceEnd", 0),
        "sourceRevision": e.get("sourceRevision", 1),
        "scriptRevision": e.get("scriptRevision", 1),
        "confirmedRevision": e.get("confirmedRevision"),
        "deleted": bool(e.get("deleted", False)),
        "updatedAt": e.get("updatedAt", 0),
    }
    if include_script:
        data["script"] = e.get("script", "")
    return data


@router.get("/projects/{project_id}/episodes")
def list_episodes(project_id: str, request: Request, includeDeleted: bool = False,
                  x_account: Optional[str] = Header(default=None)):
    base = owner_dir(current_user(request, x_account))
    with LOCK:
        project = load_project(base, project_id)
        episodes = [episode_public(e) for e in project.get("episodes", [])
                    if includeDeleted or not e.get("deleted")]
    episodes.sort(key=lambda e: (e.get("order") or 0, e.get("episodeId") or ""))
    return ok({
        "episodes": episodes,
        "sourceRevision": project.get("sourceRevision", 1),
        "boundaryRevision": project.get("boundary", {}).get("revision", 0),
        "projectRevision": project.get("revision", 1),
    })


@router.post("/projects/{project_id}/episodes")
def create_episode(project_id: str, payload: EpisodeCreate, request: Request,
                   x_account: Optional[str] = Header(default=None)):
    base = owner_dir(current_user(request, x_account))
    with LOCK:
        project = load_project(base, project_id)
        check_revision(payload.expectedRevision, project["revision"], {"revision": project["revision"]})
        live = [e for e in project.get("episodes", []) if not e.get("deleted")]
        order = max([int(e.get("order", 0)) for e in live], default=0) + 1
        episode = {
            "episodeId": new_id("ep"),
            "order": order,
            "title": payload.title or f"第 {order} 集",
            "script": payload.script or "",
            "sourceStart": payload.sourceStart,
            "sourceEnd": payload.sourceEnd,
            "sourceRevision": project.get("sourceRevision", 1),
            "scriptRevision": 1,
            "confirmedRevision": None,
            "deleted": False,
            "updatedAt": now_ms(),
        }
        project.setdefault("episodes", []).append(episode)
        project["revision"] += 1
        project["updatedAt"] = now_ms()
        save_project(base, project)
    return ok({"episodeId": episode["episodeId"], "order": order,
               "scriptRevision": 1, "revision": project["revision"]})


def find_episode(project: dict, episode_id: str) -> dict:
    for e in project.get("episodes", []):
        if e.get("episodeId") == episode_id and not e.get("deleted"):
            return e
    raise DramaError(404, "EPISODE_NOT_FOUND", "分集不存在或已删除")


@router.patch("/episodes/{episode_id}")
def patch_episode(episode_id: str, payload: EpisodePatch, request: Request,
                  x_account: Optional[str] = Header(default=None)):
    base = owner_dir(current_user(request, x_account))
    with LOCK:
        target_project = None
        for path in list_project_files(base):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    candidate = json.load(f)
            except (OSError, ValueError):
                continue
            if any(e.get("episodeId") == episode_id for e in candidate.get("episodes", [])):
                target_project = candidate
                break
        if target_project is None:
            raise DramaError(404, "EPISODE_NOT_FOUND", "分集不存在或不属于当前账号")
        episode = find_episode(target_project, episode_id)
        check_revision(payload.expectedScriptRevision, episode.get("scriptRevision", 1),
                       episode_public(episode))
        if payload.script is not None:
            episode["script"] = payload.script
        if payload.title is not None:
            episode["title"] = payload.title
        if payload.confirmedRevision is not None:
            if int(payload.confirmedRevision) != int(episode.get("scriptRevision", 1)):
                raise DramaError(409, "REVISION_CONFLICT", "确认版本与当前正文版本不一致", {
                    "currentScriptRevision": episode.get("scriptRevision", 1),
                })
            episode["confirmedRevision"] = int(payload.confirmedRevision)
        episode["scriptRevision"] = int(episode.get("scriptRevision", 1)) + 1
        episode["updatedAt"] = now_ms()
        if payload.confirmedRevision is not None:
            episode["confirmedRevision"] = int(payload.confirmedRevision)
        target_project["updatedAt"] = now_ms()
        save_project(base, target_project)
        result = episode_public(episode)
    return ok(result)


@router.delete("/episodes/{episode_id}")
def delete_episode(episode_id: str, request: Request, x_account: Optional[str] = Header(default=None)):
    base = owner_dir(current_user(request, x_account))
    with LOCK:
        for path in list_project_files(base):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    project = json.load(f)
            except (OSError, ValueError):
                continue
            episode = next((e for e in project.get("episodes", []) if e.get("episodeId") == episode_id), None)
            if episode:
                episode["deleted"] = True
                episode["scriptRevision"] = int(episode.get("scriptRevision", 1)) + 1
                project["updatedAt"] = now_ms()
                save_project(base, project)
                return ok({"episodeId": episode_id, "deleted": True,
                           "scriptRevision": episode["scriptRevision"]})
    raise DramaError(404, "EPISODE_NOT_FOUND", "分集不存在或不属于当前账号")


@router.post("/projects/{project_id}/confirm")
def confirm_episode(project_id: str, payload: ConfirmRequest, request: Request,
                    x_account: Optional[str] = Header(default=None)):
    base = owner_dir(current_user(request, x_account))
    with LOCK:
        project = load_project(base, project_id)
        episode = find_episode(project, payload.episodeId)
        if int(episode.get("scriptRevision", 1)) != int(payload.expectedScriptRevision):
            raise DramaError(409, "REVISION_CONFLICT", "正文已更新，请重新读取后确认", {
                "currentScriptRevision": episode.get("scriptRevision", 1),
                "current": episode_public(episode),
            })
        episode["confirmedRevision"] = int(payload.expectedScriptRevision)
        project["updatedAt"] = now_ms()
        save_project(base, project)
    return ok({"episodeId": payload.episodeId, "confirmedRevision": episode["confirmedRevision"]})


# ---------------------------------------------------------------------------
# 迁移（幂等）
# ---------------------------------------------------------------------------
@router.post("/migrate")
def migrate(payload: MigrateRequest, request: Request, x_account: Optional[str] = Header(default=None)):
    user = current_user(request, x_account)
    base = owner_dir(user)
    migration_key = f"legacy:{payload.legacySource}:{payload.legacyId}"
    with LOCK:
        index = load_index(base)
        existing_id = index.get("migrationKeys", {}).get(migration_key)
        if existing_id and os.path.exists(project_path(base, existing_id)):
            project = load_project(base, existing_id)
            return ok({
                "projectId": existing_id,
                "migrationKey": migration_key,
                "created": False,
                "episodeCount": sum(1 for e in project.get("episodes", []) if not e.get("deleted")),
                "revision": project.get("revision", 1),
                "message": "该项目已迁移，复用原项目。",
            })
        source_text = payload.sourceText or "\n".join(
            f"第 {i} 集\n{e.get('script', '')}" for i, e in enumerate(payload.episodes, 1))
        create_payload = ProjectCreate(
            title=payload.title or payload.legacyId,
            kind=payload.kind,
            strategy=payload.strategy,
            sourceText=source_text,
            plannedEpisodes=payload.plannedEpisodes or len(payload.episodes),
            coverMediaId=payload.coverMediaId,
        )
        project = build_project(create_payload, user)
        project["migration"] = {"migrated": True, "legacyId": payload.legacyId,
                                "legacySource": payload.legacySource, "migratedAt": now_ms()}
        project["detectedMarkers"] = detect_markers(source_text)
        project["boundary"] = {
            "revision": 1,
            "expectedCount": max(len(payload.episodes), len(project["detectedMarkers"])),
            "markers": normalize_markers(project["detectedMarkers"]),
        }
        for i, old in enumerate(payload.episodes):
            project["episodes"].append({
                "episodeId": new_id("ep"),
                "legacyEpisodeId": old.get("legacyEpisodeId"),
                "order": i + 1,
                "title": old.get("title") or f"第 {i + 1} 集",
                "script": old.get("script", ""),
                "sourceStart": old.get("sourceStart"),
                "sourceEnd": old.get("sourceEnd"),
                "sourceRevision": project["sourceRevision"],
                "scriptRevision": 1,
                "confirmedRevision": None,
                "deleted": False,
                "updatedAt": now_ms(),
            })
        save_project(base, project)
        index.setdefault("migrationKeys", {})[migration_key] = project["projectId"]
        if project["projectId"] not in index.setdefault("projectIds", []):
            index["projectIds"].append(project["projectId"])
        save_index(base, index)
    return ok({
        "projectId": project["projectId"],
        "migrationKey": migration_key,
        "created": True,
        "episodeCount": len(project["episodes"]),
        "revision": project["revision"],
    })


# ---------------------------------------------------------------------------
# 模拟数据 & J03 桩
# ---------------------------------------------------------------------------
@router.post("/seed")
def seed(payload: SeedRequest, request: Request, x_account: Optional[str] = Header(default=None)):
    user = current_user(request, x_account)
    base = owner_dir(user)
    result = []
    with LOCK:
        for fixture_name in ("A-20集", "B-30集"):
            source = os.path.join(MOCK_DIR, fixture_name + ".json")
            if not os.path.exists(source):
                continue
            with open(source, "r", encoding="utf-8") as f:
                fixture = json.load(f)
            project_id = fixture.get("projectId") or new_project_id()
            if not re.fullmatch(r"prj_[0-9a-f]{32}", project_id):
                project_id = new_project_id()
            if not payload.force and os.path.exists(project_path(base, project_id)):
                project = load_project(base, project_id)
            else:
                project = {
                    "schemaVersion": SCHEMA_VERSION,
                    "projectId": project_id,
                    "ownerKey": owner_key(user),
                    "title": fixture.get("title", fixture_name),
                    "kind": fixture.get("kind", "剧本"),
                    "strategy": fixture.get("strategy", "existing-markers"),
                    "sourceText": "\n".join(
                        f"第 {e.get('order', i + 1)} 集\n{e.get('script', '')}"
                        for i, e in enumerate(fixture.get("episodes", []))),
                    "sourceId": new_id("src"),
                    "sourceRevision": 1,
                    "plannedEpisodes": fixture.get("plannedEpisodes", len(fixture.get("episodes", []))),
                    "coverMediaId": None,
                    "revision": 1,
                    "status": {"script": "draft", "assets": "none", "segments": "none"},
                    "migration": None,
                    "boundary": {"revision": 1,
                                 "expectedCount": len(fixture.get("episodes", [])),
                                 "markers": normalize_markers(detect_markers("\n".join(
                                     f"第 {e.get('order', i + 1)} 集" for i, e in
                                     enumerate(fixture.get("episodes", [])))))},
                    "episodes": [],
                    "createdAt": now_ms(),
                    "updatedAt": now_ms(),
                }
                for i, e in enumerate(fixture.get("episodes", [])):
                    project["episodes"].append({
                        "episodeId": new_id("ep"),
                        "order": int(e.get("order", i + 1)),
                        "title": e.get("title") or f"第 {i + 1} 集",
                        "script": e.get("script", ""),
                        "sourceStart": e.get("sourceStart"),
                        "sourceEnd": e.get("sourceEnd"),
                        "sourceRevision": 1,
                        "scriptRevision": int(e.get("scriptRevision", 1)),
                        "confirmedRevision": None,
                        "deleted": False,
                        "updatedAt": now_ms(),
                    })
                save_project(base, project)
                index = load_index(base)
                if project_id not in index.setdefault("projectIds", []):
                    index["projectIds"].append(project_id)
                save_index(base, index)
            result.append({
                "projectId": project["projectId"],
                "title": project["title"],
                "episodeCount": sum(1 for e in project["episodes"] if not e.get("deleted")),
                "plannedEpisodes": project.get("plannedEpisodes"),
            })
    return ok({"projects": result})


_JOBS: Dict[str, dict] = {}


@router.post("/text-jobs")
def create_text_job(payload: TextJobRequest, request: Request,
                    x_account: Optional[str] = Header(default=None)):
    # 任务同样归属登录用户，避免跨账号查到别人的任务结果
    user = current_user(request, x_account)
    job_id = new_id("job")
    record = {
        "jobId": job_id,
        "ownerKey": owner_key(user),
        "kind": payload.kind,
        "status": "succeeded",
        "targetIds": payload.targetIds,
        "inputRevision": payload.inputRevision,
        "providerId": payload.providerId,
        "result": payload.result or {"episodes": []},
        "findings": [],
        "createdAt": now_ms(),
    }
    with LOCK:
        _JOBS[job_id] = record
    return ok(record)


def _job_for_user(job_id: str, user: Optional[str]) -> dict:
    record = _JOBS.get(job_id)
    if not record:
        raise DramaError(404, "JOB_NOT_FOUND", "文本任务不存在")
    if record.get("ownerKey") and record["ownerKey"] != owner_key(user):
        raise DramaError(404, "JOB_NOT_FOUND", "文本任务不存在")
    return record


@router.get("/text-jobs/{job_id}")
def get_text_job(job_id: str, request: Request,
                 x_account: Optional[str] = Header(default=None)):
    """J03 查询路由：GET /api/drama/text-jobs/{jobId}"""
    return ok(_job_for_user(job_id, current_user(request, x_account)))


def get_text_job_legacy(job_id: str, request: Request,
                        x_account: Optional[str] = Header(default=None)):
    """兼容旧联调地址，B/C 切到 /text-jobs/{jobId} 后可移除。"""
    return ok(_job_for_user(job_id, current_user(request, x_account)))
