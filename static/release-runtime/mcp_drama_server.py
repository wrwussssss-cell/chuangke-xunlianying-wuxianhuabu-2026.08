"""Local drama MCP server. One JSON-RPC message per line, no diagnostics on stdout."""
from __future__ import annotations

import contextlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import unquote, urlsplit
from uuid import UUID, uuid4

import httpx

ROOT = Path(__file__).resolve().parent
# The Windows embedded Python uses an isolated ._pth file.
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
import drama_mcp_jobs
PROJECTS = "/api/drama/studio-projects"
PROTOCOLS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
STEPS = ("plan_episodes", "adapt", "normalize", "tighten", "assets", "rescan",
         "repair_segment", "segments", "bind", "asset_prompt", "camera_plan", "reboard", "camera_review")
SECRET = re.compile(r"(?i)(?:api[-_ ]?key|password|passwd|token$|secret|cookie|authorization|credential|private[-_ ]?key|密码|密钥)")
SENSITIVE_TEXT = re.compile(
    r"(?i)\b(?:sk-|gh[pousr]_|github_pat_|AIza)[a-z0-9._-]{6,}|"
    r"\b(?:bearer\s+|basic\s+)[a-z0-9_./+=-]{8,}|"
    r"""(?:api[-_ ]?key|password|authorization|token|secret|密码|密钥)["']?\s*[:=：]\s*["']?[^"',\s}]+""")
ID = {"type": "string", "minLength": 1, "maxLength": 200}
IDS = {"type": "array", "items": ID, "uniqueItems": True}
FLAG = {"type": "boolean"}
OBJ = {"type": "object"}
FIELDS = dict(project_id=ID, episode_id=ID, asset_id=ID, segment_id=ID,
              rev={"type": "integer", "minimum": 0, "description": "刚刚读取的项目 rev，冲突须重读"},
              result=OBJ, step={"type": "string", "enum": list(STEPS)},
              source={"type": "string", "minLength": 1}, title=ID, project_title=ID, style=ID, kind=ID,
              episode={"type": "integer", "minimum": 1}, episodes={"type": "array", "minItems": 1,
              "items": {"type": "object", "properties": {"title": ID, "source": {"type": "string", "minLength": 1}},
                        "required": ["source"], "additionalProperties": False}},
              appearances={"type":"array","items":{"type":"object","required":["asset_id","version_id","description"],
                           "properties":{"asset_id":ID,"version_id":ID,"description":{"type":"string","minLength":1}},
                           "additionalProperties":False}}, previous_results={"type":"array","items":OBJ}, ratio=ID, genreMode=ID,
              script={"type": "string", "minLength": 1}, require_previous_verified={**FLAG, "default": True},
              allow_variant=FLAG, repair_segment_id=ID, camera_plan=OBJ, camera_review=OBJ, storyboard=OBJ,
              segments=OBJ, bindings=OBJ, source_asset_id=ID, version_id=ID, library_item_id=ID,
              force_regenerate=FLAG, asset_ids=IDS, segment_ids=IDS, job_ids=IDS, release_tela=FLAG,
              wait_seconds={"type": "integer", "minimum": 0, "maximum": 30},
              require_audio=FLAG, width={"type": "integer", "minimum": 1},
              height={"type": "integer", "minimum": 1})
TOOLS = {}


def register(name, description, required="", extra="", write=False):
    req = required.split()
    props = {key: FIELDS[key] for key in req + extra.split()}
    TOOLS["drama_" + name] = {
        "name": "drama_" + name, "description": description,
        "inputSchema": {"type": "object", "properties": props, "required": req, "additionalProperties": False},
        "annotations": {"readOnlyHint": not write, "openWorldHint": name.startswith(("submit_", "poll_"))},
    }


register("list_projects", "读取当前账号的短剧项目和修订号。")
register("get_project_state", "查看各集、段落、待办、在途及失败任务。", "project_id")
register("get_asset_registry", "读取全剧或单集资产图片总表，按 character/scene/prop 筛选。", "project_id", "kind episode_id episode")
register("append_episodes", "新建项目可省略 project_id 和 rev。已有项目须传二者。传 source 或 episodes 数组。默认逐集验收旧批，只有用户明确授权才可关闭。",
         "", "project_id rev project_title source title episodes style kind ratio genreMode require_previous_verified", True)
register("get_step_context", "获取冻结引擎规则、用户资料及资产总表。bind 传 segments，reboard 可传 camera_plan。",
         "step", "project_id episode_id segment_id asset_id segments camera_plan repair_segment_id appearances source project_title kind style previous_results")
EDIT = "project_id rev "
register("commit_episode_script", "提交标准场次剧本 script 或原步骤 JSON result。", EDIT+"episode_id", "script step result", True)
register("commit_assets", "提交提资结果。重复候选用 existingAssetId，确认是独立变体才允许 allow_variant。",
         EDIT+"episode_id result", "step repair_segment_id segment_id allow_variant", True)
register("commit_segments", "传 segments 与 bindings 两个原始响应对象，由画布估时、合段和绑定。",
         EDIT+"episode_id segments bindings", "", True)
register("commit_asset_prompt", "提交单资产生图词的原始 JSON，使用当前画布风格和线路。", EDIT+"asset_id result", "episode_id", True)
register("commit_storyboard", "提交逐段分镜或复核 JSON，按原编译器验证。", EDIT+"episode_id segment_id",
         "step result storyboard camera_plan camera_review appearances", True)
register("reuse_asset_image", "从同项目 source_asset_id 或素材库 library_item_id 复用本地图片。", EDIT+"asset_id",
         "source_asset_id version_id library_item_id", True)
register("submit_asset_images", "调用画布派图，指定 episode_id 或 asset_ids。已采用图片及在途任务默认跳过。可能产生费用。",
         EDIT.strip(), "episode_id asset_ids force_regenerate", True)
register("get_generation_routes", "读取当前账号保存的生图、视频、分镜线路与 Tela 非敏感参数。")
register("submit_episode_videos", "按所选线路生成整集或指定段。跳过成片和在途任务。可能产生费用。",
         EDIT+"episode_id", "segment_ids force_regenerate", True)
register("poll_jobs", "只查原任务并回填写入，支持短等待和释放已完成的 Tela 批次。", EDIT.strip(),
         "episode_id job_ids wait_seconds release_tela", True)
register("verify_episode_outputs", "核对成片落盘和在途任务。可指定 width、height、require_audio，省略集号验证全剧并决定能否追加。",
         "project_id", "episode_id require_audio width height")


class Failure(ValueError):
    def __init__(self, message, status=422):
        self.status = status
        super().__init__(message)


def conflict():
    raise Failure("409 项目已在别处变更。请重读 drama_get_project_state 和资产总表，核对原单后再继续。", 409)


def clean(value, password=""):
    """Scrub at the serialization boundary, including text embedded in engine messages."""
    if isinstance(value, dict):
        return {clean(k, password): clean(v, password) for k, v in value.items() if not SECRET.search(k)}
    if isinstance(value, list):
        return [clean(v, password) for v in value]
    if isinstance(value, str):
        text = value
        if password and password in text:
            # A single digit or letter can also occur in every UUID and JSON field.
            if len(password) < 6:
                text = re.sub(r"(?<![A-Za-z0-9_])" + re.escape(password) + r"(?![A-Za-z0-9_])", "[已隐藏]", text)
            else:
                text = text.replace(password, "[已隐藏]")
        return SENSITIVE_TEXT.sub("[已隐藏]", text)
    return value


def validate(value, schema):
    kind = schema["type"]
    if kind == "object" and isinstance(value, dict):
        if not set(schema.get("required", ())) <= value.keys():
            raise Failure("缺少参数 " + ", ".join(sorted(set(schema["required"]) - value.keys())))
        if schema.get("additionalProperties") is False and value.keys() - schema["properties"].keys():
            raise Failure("参数不在工具定义中，请重新查看 tools/list。")
        for key, subschema in schema.get("properties", {}).items():
            if key in value:
                validate(value[key], subschema)
        return
    if kind == "array" and isinstance(value, list) and len(value) >= schema.get("minItems", 0):
        for item in value:
            validate(item, schema["items"])
        if schema.get("uniqueItems") and len(set(value)) != len(value):
            raise Failure("请求中有重复编号。")
        return
    if kind == "integer" and type(value) is int and schema.get("minimum", 0) <= value <= schema.get("maximum", sys.maxsize):
        return
    if kind == "boolean" and type(value) is bool:
        return
    if (kind == "string" and isinstance(value, str) and value.strip() and len(value) <= schema.get("maxLength", sys.maxsize)
            and ("enum" not in schema or value in schema["enum"])):
        return
    raise Failure("工具参数类型、取值或长度有误，请查看 tools/list。")


def data(body):
    return body.get("data", body)


class Canvas:
    def __init__(self):
        url = os.getenv("CANVAS_BASE_URL", "http://127.0.0.1:43000").rstrip("/")
        parsed = urlsplit(url)
        if (parsed.scheme not in ("http", "https") or parsed.hostname not in ("localhost", "127.0.0.1", "::1")
                or parsed.username is not None or parsed.password is not None or parsed.path or parsed.query or parsed.fragment):
            raise Failure("CANVAS_BASE_URL 须为本机画布地址，不得带路径或凭据。")
        self.password = os.environ.get("CANVAS_PASSWORD", "")
        self.client = httpx.Client(base_url=url, timeout=45, trust_env=False, follow_redirects=False,
                                   headers={"Origin": url, "Accept": "application/json"})
        self.logged_in = False

    def login(self):
        if not self.password:
            raise Failure("请在 MCP 客户端进程环境中设置 CANVAS_PASSWORD，并重启此 MCP 服务。", 401)
        self.logged_in = False
        self.client.cookies.clear()
        r = self.client.post("/api/auth/login", json={"password": self.password})
        if not r.is_success or not self.client.cookies or r.json().get("ok") is not True:
            raise Failure("画布登录失败。请核对本机地址和 CANVAS_PASSWORD，首次使用须在网页设密。", 401)
        self.logged_in = True

    @contextlib.contextmanager
    def open(self, method, path, **kwargs):
        if not path.startswith("/") or path.startswith("//") or "\\" in path:
            raise Failure("只允许请求本机画布。")
        for retry in range(2):
            if not self.logged_in:
                self.login()
            with self.client.stream(method, path, **kwargs) as r:
                if r.status_code == 401:
                    self.logged_in = False
                    if not retry:
                        continue
                    raise Failure("重新登录后认证仍失效，请检查画布登录状态。", 401)
                if r.status_code == 409:
                    if method == "POST" and path == "/api/canvas-image-tasks":
                        r.read()
                        # Only these two errors occur before the image order is registered.
                        try:
                            reason = r.json().get("detail")
                        except (AttributeError, ValueError):
                            reason = None
                        if reason in ("请先安装画布 GPT CLI 配套的 GPT Image 2 生图组件。", "GPT CLI 未检测到登录，请先登录 Codex。"):
                            raise Failure("画布未接单，请先确认生图组件已安装并登录。", 422)
                    conflict()
                if not r.is_success:
                    raise Failure(f"画布请求失败 HTTP {r.status_code}。请检查服务及原单，勿直接重投。", r.status_code)
                yield r
                return

    def request(self, method, path, json=None, **kwargs):
        with self.open(method, path, json=json, **kwargs) as r:
            r.read()
            payload = r.json()
        if not isinstance(payload, dict) or payload.get("ok") is False or payload.get("success") is False:
            raise Failure("画布拒绝请求，请核对原单与当前项目。")
        return payload

    def records(self):
        raw = data(self.request("GET", PROJECTS))
        if not isinstance(raw.get("projects"), list):
            raise Failure("画布项目列表不完整，请检查服务。")
        return raw

    def generation_routes(self):
        routes = data(self.request("GET", "/api/drama/studio-config")).get("routes")
        if not isinstance(routes, dict):
            raise Failure("请先升级画布并在工作台保存生成线路。")
        return routes


def child_environment():
    return {k: v for k, v in os.environ.items() if k.upper() in
            ("PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG", "LC_ALL")}


def run_bridge(action, project, args, routes):
    node = shutil.which("node")
    if not node:
        raise Failure("需要 Node.js，请安装并将 node 加入 PATH。")
    # No password, API credentials, proxy or Node injection options in the child.
    env = child_environment()
    message = {"action": action, "project": project, "args": args, "routes": routes}
    child = subprocess.run([node, str(ROOT/"drama_mcp_bridge.mjs")], cwd=ROOT, env=env, timeout=90,
                           input=json.dumps(message, ensure_ascii=False, allow_nan=False).encode(),
                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if child.returncode:
        raise Failure("画布引擎加载失败，请核对 Node.js 版本和工作台文件。")
    out = json.loads(child.stdout)
    if not out.get("ok"):
        raise Failure(str(out.get("error") or "引擎校验失败。")[:1800])
    return out


def live(rows):
    return [r for r in rows if not r.get("archived") and not r.get("deletedAt")]


def adopted(row, key):
    versions = live(row.get(key, []))
    chosen = row.get("adopted")
    value = next((v for v in versions if v.get("id") == chosen and not v.get("removed")), None)
    if not chosen and key == "outputs" and versions:
        value = versions[-1]
    return value if value and value.get("url") else None


def pending(row):
    return any(row.get(field) for field in ("task", "requestKey", "imageTask", "imageRequest"))


def progress(p, detail=False):
    assets = live(p["assets"])
    eps = live(p["episodes"])
    segs = [s for e in eps for s in live(e.get("segments", []))]
    ready = lambda a: a.get("referenceMode") != "text" and adopted(a, "versions")
    result = {"project_id": p["id"], "id": p["id"], "title": p["title"], "rev": p["rev"],
              "episode_count": len(eps), "asset_count": len(assets),
              "image_count": sum(bool(ready(a)) for a in assets),
              "video_count": sum(bool(adopted(s, "outputs")) for s in segs)}
    if detail:
        result.update(
            episodes=[dict(id=e["id"], title=e.get("title"), confirmed=bool(e.get("confirmed")),
                           pendingPlan=bool(e.get("pendingPlan")), assetsConfirmed=bool(e.get("assetsConfirmed")),
                           segment_count=len(live(e.get("segments", []))),
                           segments=[dict(id=s["id"], title=s.get("title"), duration=s.get("seconds") or s.get("duration"),
                                          assetIds=s.get("assets", []), missingAssets=s.get("missingAssets"),
                                          has_prompt=bool(s.get("prompt")), camera_review=bool(s.get("cameraReviewPending")),
                                          has_video=bool(adopted(s, "outputs")))
                                     for s in live(e.get("segments", []))]) for e in eps],
            needs_image=[a["id"] for a in assets if not ready(a) and a.get("referenceMode") != "text" and not pending(a)],
            needs_asset_prompt=[a["id"] for a in assets if not ready(a) and not a.get("prompt") and a.get("referenceMode") != "text"],
            needs_prompt=[s["id"] for s in segs if not s.get("prompt") or s.get("cameraReviewPending")],
            needs_video=[s["id"] for s in segs if not adopted(s, "outputs") and not pending(s)],
            pending=[dict(target_id=x["id"], job_id=(x.get("imageTask") or x.get("task") or {}).get("id"))
                     for x in assets+segs if pending(x)],
            failed=[x["id"] for x in assets+segs if x.get("imageError") or x.get("lastError")])
    return result


class Context:
    def __init__(self, canvas, args):
        self.canvas = canvas
        self.request = canvas.request
        self.production = {}
        self._routes = None
        self.rev = 0
        self.project = None
        self.warnings = []
        pid = args.get("project_id")
        if pid:
            record = next((r for r in canvas.records()["projects"] if r["id"] == pid), None)
            if not record or record.get("deleted") or not record.get("state"):
                raise Failure("找不到项目或已删除，请重读项目库。", 404)
            self.project, self.rev = record["state"], record["rev"]
            if self.project.get("id") != pid or self.project.get("rev") != self.rev:
                conflict()
        if args.get("rev", self.rev) != self.rev:
            conflict()

    @property
    def routes(self):
        if self._routes is None:
            self._routes = self.canvas.generation_routes()
        return self._routes

    def bridge(self, action, args):
        out = run_bridge(action, self.project, args, self.routes)
        if "project" in out:
            self.project = out["project"]["studioState"]
            self.project["rev"] = self.rev
        return out.get("result", {})

    def save(self):
        # The UI may produce several edits per operation. Persist one revision
        # with its handoff, and only then sync the derived workspace documents.
        p = self.project
        out = run_bridge("project", {**p, "rev": self.rev}, {}, self.routes)
        body = out["project"]
        if body["expectedStudioRevision"] != self.rev or body["studioState"]["rev"] != self.rev + 1:
            conflict()
        path = PROJECTS + "/" + str(UUID(p["id"]))
        saved = data(self.request("PUT", path, json=body))
        if not saved.get("stateStored") or saved.get("studioRevision") != self.rev+1:
            raise Failure("未取得项目保存确认。请重读项目及原单，禁止直接重投。", 409)
        self.production = saved
        self.rev = saved["studioRevision"]
        p.update(rev=self.rev, updated=body["studioState"]["updated"])
        try:
            self.request("POST", "/api/drama/workspace/sync-bible",
                         json={"project_id": p["id"], "project_title": p["title"], "files": out["files"]})
        except (httpx.HTTPError, ValueError):
            self.warnings.append(f"项目第 {self.rev} 版已保存，档案同步失败。下次保存将重建，请勿重复派单。")
        return saved

    def library_image(self, item_id):
        payload = data(self.request("GET", "/api/asset-library"))
        for library in payload.get("library", payload).get("libraries", []):
            for category in library.get("categories", []):
                if category.get("type", "image") != "image":
                    continue
                for item in category.get("items", []):
                    if item.get("id") == item_id and item.get("kind") == "image":
                        return media_path(item.get("url"))
        raise Failure("素材库中找不到该图片。", 404)


def media_path(url):
    if not isinstance(url, str):
        raise Failure("缺少本地媒体地址。")
    path = unquote(urlsplit(url).path)
    if (not url.startswith(("/assets/", "/output/", "/api/storage-files/"))
            or any(part in (".", "..") for part in path.split("/"))
            or any(c in path for c in ("\\", "\0", "%2e", "%2f", "%5c"))):
        raise Failure("媒体必须来自画布的本地素材目录。")
    return urlsplit(url).path


def probe_file(exe, path, segment, args):
    proc = subprocess.run([exe, "-v", "error", "-protocol_whitelist", "file", "-format_whitelist",
                           "mov,matroska,webm,avi,mpegts,flv,mpeg,ogg", "-show_entries",
                           "stream=codec_type,width,height,duration:format=duration", "-of", "json", str(path)],
                          capture_output=True, timeout=25, stdin=subprocess.DEVNULL, env=child_environment(),
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if proc.returncode:
        raise Failure("ffprobe 无法解析成片。")
    info = json.loads(proc.stdout)
    streams = info.get("streams", [])
    video = next((s for s in streams if s["codec_type"] == "video"), {})
    seconds = float(video.get("duration") or info.get("format", {}).get("duration") or 0)
    expected = float(segment.get("seconds") or segment.get("duration") or 0)
    if not math.isfinite(seconds) or seconds <= 0 or (expected and abs(seconds-expected) > max(1, expected*.1)):
        raise Failure("成片时长异常或与段落时长不符。")
    for key in ("width", "height"):
        if not video.get(key) or (args.get(key) and args[key] != video[key]):
            raise Failure("成片分辨率不符合要求。")
    audio = any(s["codec_type"] == "audio" for s in streams)
    if args.get("require_audio") and not audio:
        raise Failure("成片缺少所需音轨。")
    return {"ffprobe": True, "width": video["width"], "height": video["height"], "duration": seconds, "audio": audio}


def verify_file(canvas, url, segment, args, probe):
    # Read through the same authenticated origin as the browser. Do not pass
    # project URLs, arbitrary paths, cookies or signed query strings to ffprobe.
    path = media_path(url)
    with canvas.open("GET", path, headers={"Accept": "video/*", "Accept-Encoding": "identity"}) as r:
        content = r.headers.get("content-type", "").split(";")[0]
        if not (content.startswith("video/") or content == "application/octet-stream"):
            raise Failure("画布没有返回视频文件。")
        if not probe:
            if args.get("require_audio") or args.get("width") or args.get("height"):
                raise Failure("未找到 ffprobe，无法执行指定的音轨或尺寸要求。")
            if not next(r.iter_bytes(1024), b""):
                raise Failure("成片文件为空。")
            return {"ffprobe": False, "check": "已确认画布可读取非空视频，未探测编码、时长或音轨。"}
        with tempfile.TemporaryDirectory(prefix="canvas-verify-") as tmp:
            file = Path(tmp)/"output.video"
            with file.open("wb") as f:
                for chunk in r.iter_bytes(262144):
                    f.write(chunk)
            return probe_file(probe, file, segment, args)


def find_probe():
    return next((str(q) for name in ("ffprobe.exe", "ffprobe")
                 for folder in (ROOT, ROOT/"ffmpeg"/"bin", ROOT/"ffmpeg", ROOT/"bin", ROOT/"python"/"Scripts")
                 if (q := folder/name).is_file()), None) or shutil.which("ffprobe")


def verify(ctx, args):
    p = ctx.project
    episodes = live(p["episodes"])
    requested = args.get("episode_id")
    if requested and not any(ep["id"] == requested for ep in episodes):
        raise Failure("未找到指定分集。")
    probe = find_probe()
    pid = "prj_" + UUID(p["id"]).hex
    jobs = data(ctx.request("GET", "/api/drama/generation-jobs?projectId="+pid)).get("jobs")
    if not isinstance(jobs, list):
        raise Failure("无法确认在途任务，请重查原单。")
    outstanding = [j.get("jobId") or j.get("id") or "unknown" for j in jobs
                   if j.get("status") not in ("succeeded", "failed", "cancelled", "canceled")]
    changed = set(ctx.bridge("output_status", {})["changed"])
    asset_issues = [a["id"] for a in live(p["assets"]) if pending(a) or a.get("imageError")]
    reports = []
    for ep in episodes:
        errors, files = [], []
        segments = live(ep.get("segments", []))
        if not segments or ep.get("pendingPlan"):
            errors.append({"reason": "本集尚未完成编排。"})
        for seg in segments:
            item = adopted(seg, "outputs")
            try:
                if pending(seg) or seg.get("lastError"):
                    raise Failure("任务仍在途或失败，先查原单。")
                if seg["id"] in changed or seg.get("cameraReviewPending"):
                    raise Failure("内容已变更或待复核，旧成片不能放行。")
                if not item:
                    raise Failure("尚无采用成片。")
                details = verify_file(ctx.canvas, item["url"], seg, args, probe)
                files.append({"segment_id": seg["id"], "version_id": item.get("id"), **details})
            except Failure as exc:
                if exc.status in (401, 409):
                    raise
                errors.append({"segment_id": seg["id"], "reason": str(exc)})
            except (ValueError, OSError, subprocess.TimeoutExpired, httpx.HTTPError):
                errors.append({"segment_id": seg["id"], "reason": "无法核验视频，请检查文件及探测工具。"})
        reports.append({"episode_id": ep["id"], "passed": not errors, "errors": errors, "files": files})
    ready = bool(reports) and not outstanding and not asset_issues and all(item["passed"] for item in reports)
    return {"can_append": ready, "episodes": reports, "outstanding_jobs": outstanding, "asset_issues": asset_issues,
            "ffprobe_available": bool(probe), "verified_episode_id": requested,
            "passed": ready if not requested else not outstanding and not asset_issues and
            next(r["passed"] for r in reports if r["episode_id"] == requested)}


def call(canvas, name, args):
    tool = TOOLS.get(name)
    if not tool:
        raise Failure("未注册的短剧工具。")
    validate(args, tool["inputSchema"])
    action = name.removeprefix("drama_")
    if action == "list_projects":
        rows = canvas.records()
        return {"projects": [progress(r["state"]) for r in rows["projects"] if not r.get("deleted") and r.get("state")],
                "unreadable": rows.get("unreadable", 0)}
    if action == "get_generation_routes":
        routes = canvas.generation_routes()
        cfg = data(canvas.request("GET", "/api/tela/config")).get("config", {})
        keys = ("enabled", "default_model", "audio", "megapixels", "vram_budget", "spark", "quantization", "steps")
        return {"routes": routes, "tela": {k: cfg[k] for k in keys if k in cfg}}
    ctx = Context(canvas, args)
    if action == "get_project_state":
        return progress(ctx.project, True)
    if action == "get_asset_registry":
        result = ctx.bridge("build_asset_registry", args)
    elif action == "get_step_context":
        if not ctx.project and (args["step"] != "plan_episodes" or not args.get("source")):
            raise Failure("请指定 project_id，首次规划分集可提供 source。")
        result = ctx.bridge(action, args)
    elif action == "verify_episode_outputs":
        result = verify(ctx, args)
    elif action in ("submit_asset_images", "submit_episode_videos", "poll_jobs"):
        result = drama_mcp_jobs.handle(ctx, action, args)
    else:
        if action == "append_episodes":
            if bool(args.get("episodes")) == bool(args.get("source")):
                raise Failure("请提供 source 或 episodes，二选一。")
            if ctx.project and "rev" not in args:
                raise Failure("追加到已有项目需传入当前 rev。")
            if ctx.project and ctx.project["episodes"] and args.get("require_previous_verified", True):
                report = verify(ctx, {})
                if not report["can_append"]:
                    return {"error": "上一批尚未验收通过，未追加剧本。", "code": "previous_batch_incomplete",
                            "project_id": ctx.project["id"], "rev": ctx.rev, **report}
        if action == "reuse_asset_image":
            if bool(args.get("source_asset_id")) == bool(args.get("library_item_id")):
                raise Failure("请指定一个来源资产或素材库图片编号。")
            if args.get("library_item_id"):
                args = {**args, "_library_url": ctx.library_image(args["library_item_id"])}
        if action == "commit_assets" and args.get("repair_segment_id"):
            args = {**args, "step": "repair_segment", "segment_id": args["repair_segment_id"]}
        result = ctx.bridge(action, args)
        ctx.save()
    return {**result, "project_id": ctx.project["id"] if ctx.project else None, "rev": ctx.rev,
            **({"sync_warnings": ctx.warnings} if ctx.warnings else {})}


def response(canvas, request):
    rid = request.get("id") if isinstance(request, dict) else None

    def error(code, message):
        return {"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": message}}

    if (not isinstance(request, dict) or request.get("jsonrpc") != "2.0"
            or not isinstance(request.get("method"), str) or type(rid) not in (int, str, type(None))):
        return error(-32600, "Invalid Request")
    if "id" not in request:
        return None
    method, params = request["method"], request.get("params", {})
    if not isinstance(params, dict):
        return error(-32602, "Invalid params")
    if method == "initialize":
        version = params.get("protocolVersion")
        result = {"protocolVersion": version if version in PROTOCOLS else PROTOCOLS[0],
                  "capabilities": {"tools": {"listChanged": False}},
                  "serverInfo": {"name": "drama-canvas-mcp", "version": "1.0.0"},
                  "instructions": "先查看项目和资产总表。写操作传最新 rev。先查原单，整批验收通过再上传下一批。"}
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": list(TOOLS.values())}
    elif method == "tools/call":
        args = params.get("arguments", {})
        name = params.get("name")
        if not isinstance(name, str) or name not in TOOLS or not isinstance(args, dict):
            return error(-32602, "Invalid tool or arguments")
        try:
            if not canvas.logged_in:
                canvas.login()
            value = call(canvas, name, args)
        except (httpx.HTTPError, OSError, subprocess.TimeoutExpired):
            value = {"error": "本机画布或引擎未响应。请检查 CANVAS_BASE_URL 和服务状态，先重读项目和原单。", "code": 503}
        except (json.JSONDecodeError, UnicodeError):
            value = {"error": "画布或引擎没有返回有效 JSON，请检查版本。", "code": 502}
        except ValueError as exc:
            value = {"error": str(exc)[:1800], "code": getattr(exc, "status", 422)}
        except Exception:
            value = {"error": "无法处理项目结构，请重新读取项目并核对画布版本。", "code": 500}
        value = clean(value, canvas.password)
        result = {"content": [{"type": "text", "text": json.dumps(value, ensure_ascii=False, allow_nan=False)}],
                  "structuredContent": value, "isError": bool(value.get("error"))}
    else:
        return error(-32601, "Method not found")
    return {"jsonrpc": "2.0", "id": rid, "result": result}


def main():
    try:
        canvas = Canvas()
    except (ValueError, httpx.InvalidURL):
        print("CANVAS_BASE_URL 配置不正确，请填写本机画布地址。", file=sys.stderr)
        return 2
    with canvas.client:
        for raw in sys.stdin.buffer:
            try:
                reply = response(canvas, json.loads(raw, parse_constant=lambda x: None))
                if reply is None:
                    continue
                line = json.dumps(reply, ensure_ascii=True, allow_nan=False)
            except (ValueError, RecursionError, UnicodeError):
                line = '{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}'
            sys.stdout.buffer.write(line.encode("utf-8")+b"\n")
            sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
