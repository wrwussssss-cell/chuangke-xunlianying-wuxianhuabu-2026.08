# -*- coding: utf-8 -*-
"""智能体 3 · 全自动运行编排内核（J08 / J11）。

状态：running → pausing/paused → stopping/stopped → done(frozen)
阶段：剧本处理 → 资产提取 → 生图 → 拆段 → 分镜 → 提示词 → 视频
"""
from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import os
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from auto_core import (ApiError, BASE_A_URL, BASE_B_URL, DATA_ROOT, LOCK, PURPOSES, Store,
                       GenerationEngine, new_id, now_ms)

HERE = Path(__file__).resolve().parent
STAGES = ["script", "assets", "asset-images", "segments", "storyboards", "prompts", "videos"]
STAGE_LABELS = {
    "script": "剧本处理", "assets": "资产提取", "asset-images": "生图", "segments": "拆段",
    "storyboards": "分镜", "prompts": "提示词", "videos": "视频",
}
STATUS_LABELS = {
    "running": "运行中", "pausing": "写完这一项后暂停", "paused": "已暂停",
    "limit": "超出预计", "stopping": "正在停止", "stopped": "已停止", "done": "已完成",
}
ACTIVE = {"running", "pausing", "stopping", "limit"}
ITEM_TERMINAL = {"succeeded", "failed", "skipped"}
TEXT_STAGES = {"script", "assets", "segments", "storyboards", "prompts"}
IMAGE_STAGES = {"asset-images", "storyboards"}
DEFAULT_LIMITS = {"text": 1, "images": 2, "videos": 1}


class RunEngine:
    def __init__(self, owner: str, gen: GenerationEngine, account: Optional[str] = None, read_project=None):
        self.owner, self.gen, self.account = owner, gen, account
        self.store = gen.store
        self.runs: Dict[str, Dict[str, Any]] = self.store.read("runs", {})
        self.preflights: Dict[str, Dict[str, Any]] = self.store.read("preflights", {})
        self.scopes: Dict[str, Dict[str, Any]] = self.store.read("scopes", {})
        self.active: Dict[str, str] = self.store.read("active_runs", {})
        self.tasks: Dict[str, asyncio.Task] = {}
        self.extra_tasks: Dict[str, Set[asyncio.Task]] = {}
        self.read_project = read_project
        self.mock = read_project is None and os.getenv("DRAMA_AUTO_MOCK", "1") != "0"

    def run_in_flight(self, run_id: str) -> bool:
        task = self.tasks.get(run_id)
        return bool(task and not task.done()) or any(not t.done() for t in tuple(self.extra_tasks.get(run_id, ())))

    # ---------- 持久化 ----------
    def save(self) -> None:
        self.store.write("runs", self.runs)
        self.store.write("preflights", self.preflights)
        self.store.write("scopes", self.scopes)
        self.store.write("active_runs", self.active)

    def recover_on_boot(self) -> None:
        changed = False
        for run in self.runs.values():
            if run.get("status") in ("running", "pausing", "stopping"):
                run["status"] = "paused"
                run["pauseReason"] = "restart"
                run["statusLabel"] = "已暂停（重启）"
                run["eventSeq"] = run.get("eventSeq", 0) + 1
                run.setdefault("events", []).append(self._event(run, "restart", "应用重启：运行已停在可恢复状态，未提交的任务不会重复提交。"))
                run["updatedAt"] = now_ms()
                changed = True
        # 清理已不活跃运行遗留的文本队列占用，否则新项目会一直显示「等另一个项目写完」
        slot = DATA_ROOT / "text_slot.json"
        try:
            holder = json.loads(slot.read_text(encoding="utf-8")).get("runId") if slot.exists() else None
            active_anywhere = False
            if holder:
                for runs_file in DATA_ROOT.glob("*/runs.json"):
                    all_runs = json.loads(runs_file.read_text(encoding="utf-8"))
                    if any(r["runId"] == holder and r["status"] in ACTIVE for r in all_runs.values()):
                        active_anywhere = True
                        break
            if holder and not active_anywhere:
                slot.write_text("{}", encoding="utf-8")
        except Exception:
            pass
        if changed:
            self.save()

    @staticmethod
    def _event(run: Dict[str, Any], kind: str, text: str, **extra: Any) -> Dict[str, Any]:
        run["eventSeq"] = int(run.get("eventSeq") or 0) + 1
        return {"seq": run["eventSeq"], "at": now_ms(), "kind": kind, "text": text, **extra}

    def _push(self, run: Dict[str, Any], kind: str, text: str, **extra: Any) -> None:
        run.setdefault("events", []).append(self._event(run, kind, text, **extra))
        if len(run["events"]) > 400:
            run["events"] = run["events"][-400:]

    # ---------- 项目快照（优先 A/B 服务，失败回落样例） ----------
    @staticmethod
    def load_seed() -> Dict[str, Any]:
        p = HERE / "mock" / "two-episodes.json"
        return json.loads(p.read_text(encoding="utf-8"))

    async def snapshot(self, project_id: str) -> Dict[str, Any]:
        """演示模式读样例；正式模式必须读 A/B 真实数据，失败明确报错，绝不静默回落。"""
        if self.read_project is not None:
            project = self.read_project(project_id, self.account)
            production = project["production"]
            episodes = [{
                "episodeId": ep["episodeId"], "title": ep["title"],
                "script": ep["script"], "confirmedRevision": ep.get("confirmedRevision"),
                "assets": [], "segments": [],
                "preDone": ["script"] if ep.get("confirmedRevision") else [],
            } for ep in project["episodes"] if not ep.get("deleted")]
            self._merge_production(episodes, production)
            assets = {asset["id"]: asset for asset in production["assets"]}
            for ep in episodes:
                ep["ratio"] = production["ratio"]
                for segment in ep["segments"]:
                    segment["referenceImages"] = []
                    for order, ref in enumerate(segment["refs"], 1):
                        aid = ref["assetId"]
                        asset = assets.get(aid, {})
                        version_id = ref.get("versionId")
                        version = next((v for v in asset.get("versions") or [] if v.get("id") == version_id), {})
                        segment["referenceImages"].append({
                            "assetId": aid, "mediaId": aid, "versionId": version_id,
                            "order": order, "role": asset.get("kind"), "url": version.get("url"),
                        })
            return {
                "projectId": project_id, "title": project["title"], "episodes": episodes,
                "revisions": {"projectRevision": project["revision"],
                              "productionRevision": project["productionRevision"]},
            }
        if self.mock:
            seed = self.load_seed()
            if project_id != seed["projectId"]:
                seed = copy.deepcopy(seed)
                seed["projectId"] = project_id
            seed["source"] = "mock"
            return seed
        return await self._snapshot_real(project_id)

    async def _snapshot_real(self, project_id: str) -> Dict[str, Any]:
        import httpx
        headers = {"X-Account": self.account} if self.account else {}
        a_url = f"{BASE_A_URL}/api/drama/projects/{project_id}/episodes"
        try:
            async with httpx.AsyncClient(timeout=10) as client:
                r = await client.get(a_url, headers=headers)
                body = self._json_body(r)
                if r.status_code != 200 or not body.get("ok", True):
                    raise ApiError("PROJECT_READ_FAILED",
                                   f"正式模式读取项目失败：A 服务 {a_url} 返回 {r.status_code}，{self._error_text(body)}",
                                   502, {"service": "A", "url": a_url, "status": r.status_code})
                data = body.get("data") or {}
                raw_eps = data.get("episodes") or []
                if not isinstance(raw_eps, list) or not raw_eps:
                    raise ApiError("PROJECT_READ_FAILED",
                                   f"正式模式读取项目失败：A 服务未返回 {project_id} 的分集，请先在 A 建立项目与分集。",
                                   502, {"service": "A", "url": a_url, "projectId": project_id})
                episodes = []
                for e in raw_eps:
                    if not isinstance(e, dict):
                        continue
                    eid = e.get("episodeId") or e.get("episode_id")
                    if not eid or e.get("deleted"):
                        continue
                    pre_done = []
                    if e.get("confirmedRevision") and e.get("scriptRevision"):
                        pre_done.append("script")
                    episodes.append({
                        "episodeId": eid,
                        "title": e.get("title") or eid,
                        "order": e.get("order") or len(episodes) + 1,
                        "script": e.get("script") or "",
                        "confirmedRevision": e.get("confirmedRevision"),
                        "scriptRevision": e.get("scriptRevision"),
                        "preDone": pre_done,
                        "assets": [], "segments": [],
                    })
        except ApiError:
            raise
        except Exception as exc:
            raise ApiError("PROJECT_READ_FAILED",
                           f"正式模式读取项目失败：无法连接 A 服务 {a_url}（{type(exc).__name__}: {str(exc)[:160]}）",
                           502, {"service": "A", "url": a_url})

        b_url = f"{BASE_B_URL}/api/drama/projects/{project_id}/production"
        try:
            async with httpx.AsyncClient(timeout=10) as client:
                r = await client.get(b_url, headers=headers)
                body = self._json_body(r)
                if r.status_code != 200 or not body.get("ok", True):
                    raise ApiError("PRODUCTION_READ_FAILED",
                                   f"正式模式读取制作数据失败：B 服务 {b_url} 返回 {r.status_code}，{self._error_text(body)}",
                                   502, {"service": "B", "url": b_url, "status": r.status_code})
                payload = body.get("data") or {}
                production = payload.get("production") if isinstance(payload.get("production"), dict) else payload
                self._merge_production(episodes, production or {})
        except ApiError:
            raise
        except Exception as exc:
            raise ApiError("PRODUCTION_READ_FAILED",
                           f"正式模式读取制作数据失败：无法连接 B 服务 {b_url}（{type(exc).__name__}: {str(exc)[:160]}）",
                           502, {"service": "B", "url": b_url})

        expected = sum(len(e.get("segments") or []) for e in episodes)
        return {
            "projectId": project_id,
            "title": data.get("title") or project_id,
            "episodes": episodes,
            "expectedVideos": expected,
            "source": "a+b",
            "revisions": {"projectRevision": data.get("projectRevision"),
                          "sourceRevision": data.get("sourceRevision"),
                          "boundaryRevision": data.get("boundaryRevision"),
                          "productionRevision": (payload.get("revision") or payload.get("projectRev"))},
        }

    @staticmethod
    def _json_body(response: Any) -> Dict[str, Any]:
        try:
            body = response.json()
            return body if isinstance(body, dict) else {}
        except Exception:
            return {}

    @staticmethod
    def _error_text(body: Dict[str, Any]) -> str:
        err = body.get("error") or {}
        if isinstance(err, dict):
            return str(err.get("message") or err.get("detail") or "")[:200]
        return str(err or body.get("detail") or "")[:200]

    @staticmethod
    def _merge_production(episodes: List[Dict[str, Any]], production: Dict[str, Any]) -> None:
        """把 B 的资产/段落/版本按 episodeId 合并到 A 的分集快照；字段缺失视为该集无制作数据。"""
        by_id = {e["episodeId"]: e for e in episodes}
        def eid_of(obj: Dict[str, Any]) -> Optional[str]:
            source = obj.get("source")
            source_ep = source.get("episode") if isinstance(source, dict) else None
            return obj.get("episodeId") or obj.get("episode_id") or source_ep

        for raw in production.get("assets") or []:
            if not isinstance(raw, dict):
                continue
            eid = eid_of(raw)
            if eid not in by_id:
                continue
            adopted = raw.get("adopted") or raw.get("adoptedVersion") or raw.get("adoptedVersionId")
            versions = raw.get("versions") or []
            version_id = None
            url = None
            for v in versions or []:
                if isinstance(v, dict) and (not adopted or v.get("id") == adopted or v.get("versionId") == adopted):
                    version_id = v.get("id") or v.get("versionId")
                    url = v.get("url")
                    break
            by_id[eid]["assets"].append({
                "assetId": raw.get("assetId") or raw.get("id"),
                "name": raw.get("name") or raw.get("assetId") or raw.get("id"),
                "kind": raw.get("kind"),
                "prompt": raw.get("prompt") or "",
                "versionId": version_id,
                "url": url,
            })
        for raw in production.get("segments") or []:
            if not isinstance(raw, dict):
                continue
            eid = eid_of(raw)
            if eid not in by_id:
                continue
            refs = raw.get("assetRefs") or raw.get("refs") or []
            by_id[eid]["segments"].append({
                "segmentId": raw.get("segmentId") or raw.get("id"),
                "label": raw.get("label") or raw.get("title"),
                "spanStart": raw.get("spanStart"), "spanEnd": raw.get("spanEnd"),
                "assetRefs": [r.get("assetId") or r.get("id") if isinstance(r, dict) else r for r in refs],
                "storyboardReady": bool(raw.get("storyboardReady") or raw.get("storyboard")),
                "promptReady": bool(raw.get("promptReady") or raw.get("prompt")),
                "videoReady": bool(raw.get("videoReady") or raw.get("video") or raw.get("outputs")),
                "prompt": raw.get("prompt") or "", "seconds": raw.get("seconds"),
                "refs": [ref for ref in refs if isinstance(ref, dict)],
            })

    # ---------- 预检 ----------
    async def preflight(self, body: Dict[str, Any]) -> Dict[str, Any]:
        project_id = body.get("projectId")
        if not project_id:
            raise ApiError("INVALID_PAYLOAD", "缺少 projectId")
        snap = await self.snapshot(project_id)
        eps = [e for e in snap["episodes"] if e["episodeId"] in (body.get("episodeIds") or [])]
        if not eps:
            raise ApiError("INVALID_PAYLOAD", "没有选中任何集")
        mode = body.get("mode") or "continue"
        if mode not in ("continue", "restart", "custom"):
            raise ApiError("INVALID_PAYLOAD", "mode 只能是 continue / restart / custom")
        if self.read_project is not None:
            if mode != "continue":
                raise ApiError("WORKBENCH_REQUIRED", "请在剧本工作台完成重拆或改词，再提交选中集。", 409)
            for ep in eps:
                if not ep.get("confirmedRevision") or not ep["segments"]:
                    raise ApiError("PRODUCTION_NOT_READY", f"请先确认「{ep['title']}」并完成拆段。", 409)
                for seg in ep["segments"]:
                    if not seg["videoReady"] and (not seg["prompt"] or not seg["seconds"] or
                       len(seg["referenceImages"]) != len(seg["assetRefs"]) or
                       any(not ref["versionId"] or not ref["url"] for ref in seg["referenceImages"])):
                        raise ApiError("PRODUCTION_NOT_READY", f"请先补齐「{ep['title']} · {seg['label']}」的提示词、时长和参考图。", 409)
        routes = self.gen.get_routes(project_id)
        if body.get("generationRoutes"):
            for purpose, route in body["generationRoutes"].items():
                if purpose in routes:
                    routes[purpose].update(route)
        cap_checks = []
        for purpose in ("asset-image", "storyboard-image", "video"):
            r = routes[purpose]
            if not r.get("providerKind"):
                cap_checks.append({"purpose": purpose, "ok": False, "message": f"{purpose} 未配置线路"})
                continue
            caps = self.gen.capabilities(purpose, r["providerKind"], r.get("providerId"), r.get("modelId"))
            cap_checks.append({"purpose": purpose, "ok": caps["credentialConfigured"],
                               "message": "能力可用" if caps["credentialConfigured"] else "外部线路未配置凭据",
                               "capabilities": caps})
        episodes = []
        for e in eps:
            segs = e.get("segments") or []
            assets = e.get("assets") or []
            done = set(e.get("preDone") or [])
            episodes.append({
                "episodeId": e["episodeId"], "title": e["title"],
                "script": "done" if e.get("confirmedRevision") or "script" in done else "missing",
                "assets": len(assets), "segments": len(segs),
                "promptsDone": 0 if mode == "restart" or "prompts" not in done else len(segs),
                "videosDone": 0 if mode == "restart" else (len(segs) if "videos" in done else 0),
                "routePreview": {p: (routes[p].get("providerKind") or "未配置") for p in ("asset-image", "storyboard-image", "video")},
            })
        total_assets = sum(len(e.get("assets") or []) for e in eps)
        total_segs = sum(len(e.get("segments") or []) for e in eps)
        expected_videos = int(body.get("expectedVideos") or snap.get("expectedVideos") or total_segs)
        notes = ["剧本不改。", "开始后会确认剧本。"]
        if mode == "restart":
            notes.append("旧段落连同视频归档，可在段落页「历史划分」找回。")
            notes.append("资产和段落的提示词按现在的写法全部重写，资产图全部重新生成。")
        elif mode == "custom":
            notes.append("自定义：仅执行勾选的步骤，未选步骤保持原样。")
        else:
            notes.append("接着做：已做好的都保留，只补还没做的。")
        if any(not c["ok"] for c in cap_checks):
            notes.append("部分线路未配置凭据，相关用途不会提交。")
        selected_ids = [e["episodeId"] for e in eps]
        policy = body.get("policy") or {}
        scope_key = hashlib.sha256(json.dumps(
            {"episodeIds": sorted(selected_ids), "mode": mode, "policy": policy},
            ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()[:16]
        pf_id = new_id("pf")
        stamp = now_ms()
        pre = {
            "preflightId": pf_id, "projectId": project_id, "mode": mode,
            "episodeIds": selected_ids, "policy": policy,
            "scopeKey": scope_key,
            "generationRoutes": deep_copy(routes), "expectedRevision": body.get("expectedRevision"),
            "projectRevisions": snap.get("revisions"),
            "expectedVideos": expected_videos,
            "estimated": {"textJobs": 5 * len(eps), "assetImages": total_assets,
                          "videos": total_segs, "segments": total_segs,
                          "costStatus": "unknown", "costHint": "外部线路费用以平台账单为准"},
            "episodes": episodes, "capabilities": cap_checks, "startNotes": notes,
            "limits": dict(DEFAULT_LIMITS), "createdAt": now_ms(),
        }
        with LOCK:
            # 预检期间项目可能已删除。挂载模式下由本地读口再次核对项目仍存在。
            if self.read_project is not None:
                self.read_project(project_id, self.account)
            # 选集 / 模式 / 策略一变，同项目此前的预检一律作废；提交只认最新确认范围。
            scope = self.scopes.setdefault(project_id, {"scopeRevision": 0, "episodeIds": [], "scopeKey": None})
            changed = scope.get("scopeKey") != scope_key
            if changed:
                scope["scopeRevision"] = int(scope.get("scopeRevision") or 0) + 1
                scope.update({"episodeIds": selected_ids, "scopeKey": scope_key,
                              "updatedAt": stamp, "preflightId": pf_id})
            for old_id, old in self.preflights.items():
                if old.get("projectId") != project_id or old.get("invalidatedAt"):
                    continue
                old["invalidatedAt"] = stamp
                old["invalidatedBy"] = pf_id
                old["invalidatedReason"] = ("选集或确认范围已变更" if changed else "已重新预检，以最新确认范围为准")
            scope.setdefault("episodeIds", selected_ids)
            scope.setdefault("scopeRevision", 1)
            scope["latestPreflightId"] = pf_id
            pre["scopeRevision"] = int(scope["scopeRevision"])
            self.preflights[pf_id] = pre
            self.save()
        return deep_copy(pre)

    # ---------- 建运行 ----------
    async def create(self, body: Dict[str, Any], entry: str = "total-page") -> Dict[str, Any]:
        pf_id = body.get("preflightId")
        pre = self.preflights.get(pf_id)
        if not pre:
            raise ApiError("PREFLIGHT_NOT_FOUND", "预检不存在，请按最新选集重新预检后再启动", 404)
        project_id = pre["projectId"]
        latest_id = (self.scopes.get(project_id) or {}).get("latestPreflightId")
        if pre.get("invalidatedAt") or (latest_id and latest_id != pf_id):
            raise ApiError("PREFLIGHT_SUPERSEDED",
                           "选集或确认范围已变更，旧预检已失效；请按最新确认范围重新预检后启动。", 409,
                           {"preflightId": pf_id, "latestPreflightId": latest_id,
                            "reason": pre.get("invalidatedReason") or "已有更新的预检"})
        if body.get("expectedScopeRevision") and int(body["expectedScopeRevision"]) != int(pre.get("scopeRevision") or 0):
            raise ApiError("SCOPE_REVISION_CONFLICT",
                           "确认范围版本已变化，请重新预检后再启动。", 409,
                           {"expected": body["expectedScopeRevision"], "latest": pre.get("scopeRevision")})
        snap = await self.snapshot(project_id)
        with LOCK:
            if self.preflights.get(pf_id) is not pre or pre.get("invalidatedAt"):
                raise ApiError("PREFLIGHT_SUPERSEDED", "项目或预检范围已变化，请重新预检。", 409)
            active_id = self.active.get(project_id)
            if active_id and active_id in self.runs and self.runs[active_id]["status"] in ACTIVE:
                raise ApiError("RUN_ALREADY_ACTIVE", "该项目已有运行中的全自动，两个入口查看的是同一次运行。", 409,
                               {"runId": active_id})
            if self.read_project is not None and snap.get("revisions") != pre.get("projectRevisions"):
                raise ApiError("PREFLIGHT_SUPERSEDED", "项目或制作数据已变化，请重新预检。", 409)
            run_id = new_id("run")
            mode = pre["mode"]
            policy = dict(pre.get("policy") or {})
            items: Dict[str, Dict[str, Any]] = {}
            ep_progress = []
            for ep in snap["episodes"]:
                if ep["episodeId"] not in pre["episodeIds"]:
                    continue
                aid = ep["episodeId"]
                pre_done = set(ep.get("preDone") or [])
                ep_items: Dict[str, List[str]] = {s: [] for s in STAGES}

                def add(stage: str, target_id: str, label: str, deps: List[str], refs: List[str] = None) -> str:
                    iid = f"it_{aid}_{target_id}_{stage}"
                    status = "succeeded" if (mode == "continue" and stage in pre_done) else "pending"
                    if mode == "custom" and policy.get("stages") and stage not in policy["stages"]:
                        status = "skipped"
                    if mode == "restart" and stage == "script":
                        status = "succeeded"  # 剧本不改，直接沿用确认版本
                    items[iid] = {"itemId": iid, "episodeId": aid, "stage": stage,
                                  "targetId": target_id, "label": label, "status": status,
                                  "deps": deps, "requiredRefs": refs or [], "jobId": None,
                                  "attempt": 0, "reason": None, "startedAt": None, "finishedAt": None}
                    ep_items[stage].append(iid)
                    return iid

                if self.read_project is not None:
                    for segment in ep["segments"]:
                        sid = segment["segmentId"]
                        label = f"{ep['title']}·{segment.get('label') or sid}"
                        iid = add("videos", sid, label, [])
                        item = items[iid]
                        item["status"] = "succeeded" if segment["videoReady"] else "pending"
                        item["generationInput"] = {"prompt": segment["prompt"], "seconds": segment["seconds"],
                                                   "ratio": ep["ratio"], "refs": segment["referenceImages"]}
                    ep_progress.append({"episodeId": aid, "title": ep["title"], "items": ep_items,
                                        "status": "pending", "done": 0, "total": len(ep_items["videos"])})
                    continue

                script = add("script", aid, f"{ep['title']}·剧本", [])
                assets = add("assets", aid, f"{ep['title']}·资产提取", [script])
                asset_ids = []
                for asset in ep.get("assets") or []:
                    ast = asset["assetId"]
                    asset_ids.append(add("asset-images", ast, asset.get("name") or ast, [assets]))
                segments = add("segments", aid, f"{ep['title']}·拆段", [assets])
                for seg in ep.get("segments") or []:
                    sid = seg["segmentId"]
                    label = f"{ep['title']}·{seg.get('label') or sid}"
                    story = add("storyboards", sid, label + "·分镜", [segments], seg.get("assetRefs") or [])
                    prompt = add("prompts", sid, label + "·视频词", [segments], seg.get("assetRefs") or [])
                    add("videos", sid, label + "·视频", [story, prompt], seg.get("assetRefs") or [])
                ep_progress.append({"episodeId": aid, "title": ep["title"], "items": ep_items,
                                    "status": "pending", "done": 0, "total": sum(len(v) for v in ep_items.values())})

            run = {
                "runId": run_id, "ownerKey": self.owner, "projectId": project_id,
                "title": snap.get("title") or project_id, "status": "running", "statusLabel": STATUS_LABELS["running"],
                "phase": STAGES[0], "pauseReason": None, "mode": mode, "entry": entry,
                "episodeIds": pre["episodeIds"], "policy": policy,
                "generationRoutes": deep_copy(pre["generationRoutes"]),
                "expectedRevision": pre.get("expectedRevision"), "preflightId": pf_id,
                "projectRevisions": pre.get("projectRevisions"),
                "confirmedScope": {"episodeIds": deep_copy(pre["episodeIds"]), "mode": mode,
                                   "policy": deep_copy(policy), "scopeKey": pre.get("scopeKey"),
                                   "scopeRevision": pre.get("scopeRevision"), "confirmedAt": now_ms()},
                "expectedVideos": pre["expectedVideos"], "startNotes": pre["startNotes"],
                "limits": {k: {"limit": v, "used": 0} for k, v in DEFAULT_LIMITS.items()},
                "counts": {"text": 0, "images": 0, "videos": 0},
                "dispatched": {"videos": 0},
                "items": items, "episodes": ep_progress, "problems": [], "events": [], "eventSeq": 0,
                "waitingForText": False, "limitHit": None, "frozen": False, "historySnapshot": None,
                "startedAt": now_ms(), "updatedAt": now_ms(), "closedAt": None,
                "mock": self.mock,
            }
            self._push(run, "start", f"全自动已启动：{pre['mode']}，共 {len(pre['episodeIds'])} 集；入口 {entry}。")
            self.runs[run_id] = run
            self.active[project_id] = run_id
            self.save()
        self.tasks[run_id] = asyncio.create_task(self._loop(run_id))
        return deep_copy(run)

    # ---------- 查询 ----------
    def list_runs(self, filters: Dict[str, Any]) -> List[Dict[str, Any]]:
        q = str(filters.get("q") or "").strip().lower()
        view = filters.get("view") or "all"
        out = []
        for run in self.runs.values():
            if filters.get("projectId") and run["projectId"] != filters["projectId"]:
                continue
            if filters.get("status") and run["status"] != filters["status"]:
                continue
            active = run["status"] in ACTIVE and not run.get("frozen")
            if view == "active" and not active:
                continue
            if view == "history" and active:
                continue
            if q and q not in (run.get("title") or "").lower() and q not in run["runId"].lower():
                continue
            out.append(self.summary(run))
        return sorted(out, key=lambda r: r.get("updatedAt", 0), reverse=True)

    @staticmethod
    def summary(run: Dict[str, Any]) -> Dict[str, Any]:
        total = sum(e["total"] for e in run["episodes"])
        done = sum(e["done"] for e in run["episodes"])
        return {"runId": run["runId"], "projectId": run["projectId"], "title": run["title"],
                "status": run["status"], "statusLabel": run["statusLabel"], "phase": run["phase"],
                "phaseLabel": STAGE_LABELS.get(run["phase"], run["phase"]),
                "pauseReason": run.get("pauseReason"), "problems": len(run["problems"]),
                "problemCount": len(run["problems"]), "frozen": run.get("frozen"),
                "progress": round(done / total, 3) if total else 0, "done": done, "total": total,
                "counts": deep_copy(run["counts"]), "selectedEpisodes": run["episodeIds"],
                "entry": run.get("entry"), "startedAt": run["startedAt"], "updatedAt": run["updatedAt"],
                "closedAt": run.get("closedAt"), "waitingForText": run.get("waitingForText")}

    def get(self, run_id: str, tail: int = 120) -> Dict[str, Any]:
        run = self.runs.get(run_id)
        if not run:
            raise ApiError("RUN_NOT_FOUND", "运行不存在或不属于当前账号", 404)
        result = deep_copy(run)
        result["events"] = (run.get("events") or [])[-tail:]
        result["summary"] = self.summary(run)
        result["jobRefs"] = {i["jobId"]: {"target": i["label"], "stage": i["stage"]}
                             for i in run["items"].values() if i.get("jobId")}
        return result

    # ---------- 换线路 ----------
    def switch_routes(self, run_id: str, new_routes: Dict[str, Any]) -> Dict[str, Any]:
        """换线路只影响尚未提交的任务；已提交任务保留原线路与原回执。"""
        with LOCK:
            run = self.runs.get(run_id)
            if not run:
                raise ApiError("RUN_NOT_FOUND", "运行不存在", 404)
            if run.get("frozen"):
                raise ApiError("RUN_FROZEN", "已结束的运行不能换线路", 409)
            old = deep_copy(run["generationRoutes"])
            submitted = []
            for item in run["items"].values():
                if item.get("jobId") or item["status"] in ("running", "waiting-retrieve", "needs-check"):
                    job = self.gen.jobs.get(item.get("jobId") or "")
                    submitted.append({"itemId": item["itemId"], "label": item["label"],
                                      "jobId": item.get("jobId"),
                                      "originalRoute": deep_copy(job["route"]) if job else None})
                    continue
                if item["status"] == "pending":
                    item["needsRepreflight"] = True  # 派发前按新线路重新预检
            for purpose, route in (new_routes or {}).items():
                if purpose in PURPOSES and isinstance(route, dict) and isinstance(run["generationRoutes"].get(purpose), dict):
                    run["generationRoutes"][purpose].update(deep_copy(route))
            run["routeSwitch"] = {"at": now_ms(), "from": old, "to": deep_copy(run["generationRoutes"]),
                                  "submittedCount": len(submitted)}
            self._push(run, "route-switch",
                       f"已更换线路：{len(submitted)} 个已提交任务仍按原线路与原回执核对，未提交任务按新线路重新预检。")
            run["updatedAt"] = now_ms()
            self.save()
        return {"runId": run_id, "generationRoutes": deep_copy(run["generationRoutes"]),
                "submittedJobs": submitted, "routeSwitch": deep_copy(run["routeSwitch"])}

    # ---------- 控制 ----------
    def command(self, run_id: str, command: str, ids: Optional[List[str]] = None) -> Dict[str, Any]:
        valid = {"pause", "resume", "stop", "end", "continue", "confirm-limit", "retry-failed", "dismiss"}
        with LOCK:
            run = self.runs.get(run_id)
            if not run:
                raise ApiError("RUN_NOT_FOUND", "运行不存在", 404)
            if command not in valid:
                raise ApiError("INVALID_PAYLOAD", f"未知命令 {command}")
            if command == "pause" and run["status"] == "running":
                run["status"] = "pausing"
                run["statusLabel"] = STATUS_LABELS["pausing"]
                self._push(run, "control", "暂停：写完当前项后停住，不再派发新任务。")
            elif command == "resume" and run["status"] in ("paused", "pausing"):
                run["status"], run["pauseReason"] = "running", None
                run["statusLabel"] = STATUS_LABELS["running"]
                self._push(run, "control", "继续：从检查点接着推进，已完成项不重做。")
                self._restart(run_id)
            elif command == "stop" and run["status"] in ("running", "paused", "pausing", "limit"):
                run["status"] = "stopping"
                run["statusLabel"] = STATUS_LABELS["stopping"]
                self._push(run, "control", "停止：当前项结束后停止派发，可稍后接着做。")
            elif command == "continue" and run["status"] == "stopped":
                run["status"], run["pauseReason"] = "running", None
                run["statusLabel"] = STATUS_LABELS["running"]
                self._push(run, "control", "接着做：只补未完成项。")
                self._restart(run_id)
            elif command == "end" and not run.get("frozen"):
                run["status"], run["frozen"] = "done", True
                run["statusLabel"], run["closedAt"] = STATUS_LABELS["done"], now_ms()
                run["historySnapshot"] = {"selectedEpisodes": run["episodeIds"], "policy": deep_copy(run["policy"]),
                                          "generationRoutes": deep_copy(run["generationRoutes"]),
                                          "counts": deep_copy(run["counts"]),
                                          "problems": deep_copy(run["problems"])[:100]}
                self._push(run, "control", "结束：本次运行已归档冻结，不能再接着做，历史记录仍可查看。")
                self.active.pop(run["projectId"], None)
                self._release_text_slot(run_id)
                self._cancel(run_id)
            elif command == "confirm-limit" and run["status"] == "limit":
                hit = run.get("limitHit") or {}
                run["expectedVideos"] = int(hit.get("asked") or run["expectedVideos"])
                run["limits"][hit.get("kind", "videos")]["limit"] = run["expectedVideos"]
                run["status"], run["limitHit"] = "running", None
                run["statusLabel"] = STATUS_LABELS["running"]
                self._push(run, "control", "确认追加并继续：仅影响未派发项，已提交任务保持原线路。")
                self._restart(run_id)
            elif command == "retry-failed":
                picked = set(ids or [])
                n = 0
                for item in run["items"].values():
                    if item["status"] != "failed":
                        continue
                    if picked and item["itemId"] not in picked:
                        continue
                    item["status"], item["reason"] = "pending", None
                    n += 1
                self._push(run, "control", f"重试失败项：{n} 项。")
                if run["status"] in ("paused", "stopped") and n:
                    run["status"], run["pauseReason"] = "running", None
                    run["statusLabel"] = STATUS_LABELS["running"]
                    self._restart(run_id)
            elif command == "dismiss":
                run["problems"] = []
            else:
                raise ApiError("COMMAND_NOT_ALLOWED", f"当前状态 {run['statusLabel']} 不允许「{command}」", 409)
            run["updatedAt"] = now_ms()
            self.save()
        return self.get(run_id, tail=20)

    def _restart(self, run_id: str) -> None:
        self._cancel(run_id)
        self.tasks[run_id] = asyncio.create_task(self._loop(run_id))

    def _cancel(self, run_id: str) -> None:
        task = self.tasks.pop(run_id, None)
        if task and not task.done():
            task.cancel()
        for t in self.extra_tasks.pop(run_id, set()):
            if not t.done():
                t.cancel()

    def _text_slot(self) -> str:
        path = DATA_ROOT / "text_slot.json"
        try:
            return json.loads(path.read_text(encoding="utf-8")).get("runId", "")
        except Exception:
            return ""

    def _take_text_slot(self, run_id: str) -> bool:
        path = DATA_ROOT / "text_slot.json"
        with LOCK:
            try:
                slot = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
            except Exception:
                slot = {}
            holder, at = slot.get("runId"), int(slot.get("at") or 0)
            # 占用超过 15 秒视为失效（进程退出 / 运行停滞），避免新运行永久显示「等另一个项目写完」
            if holder and holder != run_id and now_ms() - at < 15000:
                return False
            path.write_text(json.dumps({"runId": run_id, "at": now_ms()}), encoding="utf-8")
            return True

    def _release_text_slot(self, run_id: str) -> None:
        path = DATA_ROOT / "text_slot.json"
        with LOCK:
            if self._text_slot() == run_id:
                path.write_text("{}", encoding="utf-8")

    # ---------- 调度主循环 ----------
    async def _loop(self, run_id: str) -> None:
        try:
            while True:
                run = self.runs.get(run_id)
                if not run or run["status"] not in ACTIVE and run["status"] != "pausing":
                    return
                if run["status"] == "limit":
                    return
                dirty = False
                with LOCK:
                    # 1) 回收已提交的生成任务
                    for item in run["items"].values():
                        if item["status"] != "running" or not item.get("jobId"):
                            continue
                        job = self.gen.jobs.get(item["jobId"])
                        if not job or job["status"] not in ("succeeded", "failed", "restorable", "needs-check"):
                            continue
                        item["finishedAt"] = now_ms()
                        lane = "images" if item["stage"] in IMAGE_STAGES else "videos"
                        run["limits"][lane]["used"] = max(0, run["limits"][lane]["used"] - 1)
                        if job["status"] == "succeeded":
                            item["status"] = "succeeded"
                            run["counts"][lane] = run["counts"].get(lane, 0) + 1
                            self._push(run, "job-ok", f"{item['label']}：生成完成。", itemId=item["itemId"], jobId=item["jobId"])
                        elif job["status"] == "failed":
                            item["status"], item["reason"] = "failed", (job.get("error") or {}).get("message")
                            self._problem(run, "failed", f"{item['label']}：{item['reason']}", itemId=item["itemId"], jobId=item["jobId"])
                        elif job["status"] == "restorable":
                            item["status"], item["reason"] = "waiting-retrieve", "已生成待取回"
                            self._problem(run, "retrieve", f"{item['label']}：已生成待取回，按原线路取回；依赖它的段落会等图。",
                                          itemId=item["itemId"], jobId=item["jobId"])
                        else:
                            item["status"], item["reason"] = "needs-check", "无回执，待人工核对"
                            self._problem(run, "needs-check", f"{item['label']}：无提交回执，需核对后处理。",
                                          itemId=item["itemId"], jobId=item["jobId"])
                        # 待取回 / 待核对必须保留原任务 ID，参考图就绪后沿原线路自动接回
                        if item["status"] in ("succeeded", "failed"):
                            item["jobId"] = None
                        dirty = True

                    # 2) 等图项：参考图版本就绪后自动回到待办（不重复提交）
                    for item in run["items"].values():
                        if item["status"] not in ("waiting-image", "waiting-retrieve"):
                            continue
                        if self._refs_ready(run, item):
                            item["status"], item["reason"] = "pending", None
                            self._push(run, "unblock", f"{item['label']}：参考图已就绪，自动接回。", itemId=item["itemId"])
                            dirty = True

                    # 3) 暂停 / 停止：当前项结束后切换状态，不再派发
                    inflight = any(i["status"] == "running" for i in run["items"].values())
                    if run["status"] == "pausing" and not inflight:
                        run["status"], run["pauseReason"] = "paused", "manual"
                        run["statusLabel"] = STATUS_LABELS["paused"]
                        self._push(run, "control", "已暂停：已完成项保留，可继续或接着做。")
                        self.save()
                        return
                    if run["status"] == "stopping" and not inflight:
                        run["status"] = "stopped"
                        run["statusLabel"] = STATUS_LABELS["stopped"]
                        self._push(run, "control", "已停止：可直接接着做，已完成的不重做。")
                        self.active.pop(run["projectId"], None)
                        self._release_text_slot(run_id)
                        self.save()
                        return

                    # 4) 派发
                    if run["status"] == "running":
                        for item in run["items"].values():
                            if item["status"] != "pending":
                                continue
                            if any(run["items"][d]["status"] not in ITEM_TERMINAL for d in item["deps"]):
                                continue
                            if item["stage"] in TEXT_STAGES:
                                if not self._take_text_slot(run_id):
                                    if not run.get("waitingForText"):
                                        run["waitingForText"] = True
                                        self._push(run, "queue", "等另一个项目写完（文本写作共用队列）。")
                                        dirty = True
                                    break
                                run["waitingForText"] = False
                                self._start_text(run_id, item)
                            else:
                                if item["stage"] in IMAGE_STAGES and not self._refs_ready(run, item):
                                    item["status"], item["reason"] = "waiting-image", "依赖的参考图尚未就绪"
                                    self._problem(run, "waiting-image", f"{item['label']}：依赖这些图片的段落会等图，其他就绪项继续。",
                                                  itemId=item["itemId"])
                                    dirty = True
                                    continue
                                if item["stage"] in IMAGE_STAGES and \
                                        run["limits"]["images"]["used"] >= run["limits"]["images"]["limit"]:
                                    continue  # 图片并发上限，等在途任务回收后再派发
                                if item["stage"] == "videos":
                                    dispatched = run["dispatched"]["videos"]
                                    if dispatched >= run["expectedVideos"]:
                                        run["status"] = "limit"
                                        run["statusLabel"] = STATUS_LABELS["limit"]
                                        asked = dispatched + sum(
                                            1 for i in run["items"].values() if i["status"] == "pending" and i["stage"] == "videos")
                                        run["limitHit"] = {"kind": "videos", "used": dispatched,
                                                           "limit": run["expectedVideos"], "asked": asked}
                                        self._push(run, "limit", f"超出预计：已交视频 {dispatched} 段，下一批 {asked - dispatched} 段；确认追加后才会继续。")
                                        self.save()
                                        return
                                self._start_generation(run_id, item)
                            dirty = True

                    # 5) 阶段与完成判定
                    alive = [s for s in STAGES if any(i["stage"] == s and i["status"] not in ITEM_TERMINAL
                                                       and i["status"] not in ("waiting-image", "waiting-retrieve", "needs-check")
                                                       for i in run["items"].values())]
                    if alive and alive[0] != run["phase"]:
                        run["phase"] = alive[0]
                        dirty = True
                    for ep in run["episodes"]:
                        ids = ep["items"]
                        ep["done"] = sum(1 for group in ids.values() for iid in group
                                         if run["items"][iid]["status"] in ITEM_TERMINAL)
                        ep["status"] = "done" if ep["done"] >= ep["total"] else "running"
                    if all(i["status"] in ITEM_TERMINAL or i["status"].startswith("waiting") or i["status"] == "needs-check"
                           for i in run["items"].values()):
                        run["status"] = "done"
                        run["statusLabel"] = STATUS_LABELS["done"]
                        run["closedAt"] = now_ms()
                        self._push(run, "done", f"全自动已完成：{len(run['problems'])} 项需处理。")
                        self.active.pop(run["projectId"], None)
                        self._release_text_slot(run_id)
                        self.save()
                        return
                    if dirty:
                        self.save()
                await asyncio.sleep(0.25)
        except asyncio.CancelledError:
            return
        except Exception as exc:  # 不因为单个异常让运行永久卡住
            with LOCK:
                run = self.runs.get(run_id)
                if run:
                    self._problem(run, "engine", f"调度异常：{str(exc)[:300]}")
                    self.save()

    def _problem(self, run: Dict[str, Any], kind: str, text: str, **extra: Any) -> None:
        entry = {"key": new_id("prob"), "kind": kind, "text": text, "at": now_ms(), **extra}
        run.setdefault("problems", []).append(entry)
        self._push(run, "problem", text, **extra)

    def _refs_ready(self, run: Dict[str, Any], item: Dict[str, Any]) -> bool:
        for ref in item.get("requiredRefs") or []:
            ready = False
            for other in run["items"].values():
                if other["stage"] != "asset-images" or other["episodeId"] != item["episodeId"] or other["targetId"] != ref:
                    continue
                if other["status"] == "succeeded":
                    ready = True
                    break
                if other.get("jobId") and (self.gen.jobs.get(other["jobId"]) or {}).get("status") == "succeeded":
                    ready = True
                    break
                if other["status"] == "succeeded":
                    ready = True
            if not ready:
                return False
        return True

    def _start_text(self, run_id: str, item: Dict[str, Any]) -> None:
        run = self.runs[run_id]
        item["status"], item["startedAt"] = "running", now_ms()
        run["counts"]["text"] += 1
        run["limits"]["text"]["used"] += 1
        self._push(run, "dispatch", f"开始 {STAGE_LABELS[item['stage']]}：{item['label']}", itemId=item["itemId"])

        async def work() -> None:
            await asyncio.sleep(0.4)
            with LOCK:
                r = self.runs.get(run_id)
                if not r:
                    return
                it = r["items"].get(item["itemId"])
                if not it or it["status"] != "running":
                    return
                it["status"], it["finishedAt"] = "succeeded", now_ms()
                r["limits"]["text"]["used"] = max(0, r["limits"]["text"]["used"] - 1)
                note = "已确认剧本（授权内）。" if it["stage"] == "script" else f"{STAGE_LABELS[it['stage']]}完成。"
                self._push(r, "job-ok", f"{it['label']}：{note}", itemId=it["itemId"])
                r["updatedAt"] = now_ms()
                self.save()

        t = asyncio.create_task(work())
        self.extra_tasks.setdefault(run_id, set()).add(t)
        t.add_done_callback(lambda _: self.extra_tasks.get(run_id, set()).discard(t))

    def _start_generation(self, run_id: str, item: Dict[str, Any]) -> None:
        run = self.runs[run_id]
        stage = item["stage"]
        purpose = "asset-image" if stage in ("asset-images",) else ("storyboard-image" if stage == "storyboards" else "video")
        route_cfg = run["generationRoutes"].get(purpose) or {}
        if not route_cfg.get("providerKind"):
            item["status"], item["reason"] = "failed", "该用途未配置线路"
            self._problem(run, "failed", f"{item['label']}：{item['reason']}", itemId=item["itemId"])
            return
        refs = [{"mediaId": f"med_{ref}", "versionId": f"ver_{ref}", "order": i + 1,
                 "role": "asset" if stage != "storyboards" else "storyboard",
                 "url": f"/output/drama/{ref}.png"}
                for i, ref in enumerate(item.get("requiredRefs") or [])]
        # 演示：ast_03 缺参考图、ast_05 已生成待取回，用来驱动等图与取回
        mock_status = None
        if self.mock:
            if item["targetId"] == "ast_03":
                mock_status = "failed"
            elif item["targetId"] == "ast_05":
                mock_status = "restorable"
            elif stage == "videos" and item["targetId"] == "seg_02_02":
                mock_status = "running"
        if self.mock:
            # 模拟运行下所有工作项都走模拟响应，避免未配置凭据挡住演示
            mock_status = mock_status or "queued"
        payload = {
            "projectId": run["projectId"], "episodeId": item["episodeId"],
            "target": {"kind": "asset" if stage == "asset-images" else ("storyboard" if stage == "storyboards" else "segment"),
                       "targetId": item["targetId"], "label": item["label"]},
            "purpose": purpose, "prompt": f"{item['label']}｜按全自动确认范围生成。",
            "referenceImages": refs, "route": deep_copy(route_cfg),
            "params": {"durationSec": 5, "aspectRatio": "9:16", "resolution": "720p", "fps": 24, "audio": purpose == "video"},
            "idempotencyKey": f"{run['runId']}|{item['itemId']}|{route_cfg.get('routeRevision')}|"\
                              f"{(run.get('confirmedScope') or {}).get('scopeRevision') or 0}",
            "scopeRevision": (run.get("confirmedScope") or {}).get("scopeRevision"),
            "confirmedScope": deep_copy(run.get("confirmedScope")),
            "inputRevision": run.get("expectedRevision") or 1,
            "submittedBy": f"auto-run:{run_id}",
            "mockStatus": mock_status,
            "mockErrorCode": "REFERENCE_NOT_READY",
            "mockErrorMessage": "这张资产图缺参考素材，相关段落等待补图。",
        }
        if self.read_project is not None:
            actual = item["generationInput"]
            payload.update(prompt=actual["prompt"], referenceImages=deep_copy(actual["refs"]))
            payload["params"].update(durationSec=actual["seconds"], aspectRatio=actual["ratio"], audio=False)
            payload["inputRevision"] = (run.get("projectRevisions") or {}).get("productionRevision") or 1
        with LOCK:
            needs_pre = bool(item.pop("needsRepreflight", False))
        if needs_pre:
            pre = self.gen.preflight_items([payload], mock=self.mock)
            if pre["blocked"]:
                b = pre["blocked"][0]
                item["status"], item["reason"] = "failed", b["message"]
                self._problem(run, "failed", f"{item['label']}：换线路后预检未通过——{b['message']}", itemId=item["itemId"])
                return
            self._push(run, "repreflight", f"{item['label']}：按新线路重新预检通过。", itemId=item["itemId"])
        try:
            job, replay = self.gen.submit(payload, mock_status=mock_status)
            if replay and item.get("jobId") == job["jobId"] and item["status"] == "running":
                self._push(run, "idempotent", f"{item['label']}：幂等命中原任务，不重复派发。", itemId=item["itemId"], jobId=job["jobId"])
                self.save()
                return
        except ApiError as exc:
            item["status"], item["reason"] = "failed", exc.message
            self._problem(run, "failed", f"{item['label']}：{exc.message}", itemId=item["itemId"])
            return
        item["status"], item["jobId"], item["startedAt"] = "running", job["jobId"], now_ms()
        run["limits"]["images" if stage in IMAGE_STAGES else "videos"]["used"] += 1
        if stage == "videos":
            run["dispatched"]["videos"] += 1
        if not self.mock and not job.get("mock"):
            real_task = asyncio.create_task(self.gen.real_submit(job["jobId"]))
            self.extra_tasks.setdefault(run_id, set()).add(real_task)
            real_task.add_done_callback(lambda _: self.extra_tasks.get(run_id, set()).discard(real_task))
        self._push(run, "submit", f"提交 {STAGE_LABELS[stage]}：{item['label']}（{route_cfg.get('providerKind')}，工作项 {job['jobId']}）",
                   itemId=item["itemId"], jobId=job["jobId"], replay=replay)


def deep_copy(obj: Any) -> Any:
    return copy.deepcopy(obj)
