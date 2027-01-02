"""Canvas media orders. Generation happens exclusively behind Canvas HTTP APIs.

A revision-checked reservation is persisted *before* every billable POST. Lost
responses are looked up by that reservation's key; polling never resubmits.
"""
import re
import time
import uuid
from dataclasses import dataclass
from urllib.parse import quote, urlencode, unquote

import httpx

IMAGES = "/api/canvas-image-tasks"
JOBS = "/api/drama/generation-jobs"


def _live(items):
    return [i for i in items or [] if not (i.get("deletedAt") or i.get("archived"))]


def _ids(args, name):
    supplied = args.get(name)
    if supplied is None:
        return None
    if not isinstance(supplied, list) or not supplied or any(
            not isinstance(v, str) or not v.strip() for v in supplied):
        raise ValueError(name + " 须为非空编号数组。")
    return set(supplied)


def _order_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_:.-]{1,160}", value) or value in (".", ".."):
        raise ValueError("任务号格式不正确，请核对原单。")
    return value


def _local(url):
    if not isinstance(url, str) or not url.startswith(("/assets/", "/output/", "/api/storage-files/")):
        return False
    decoded = unquote(url)
    return not any(c in decoded for c in "\\?#\x00\r\n") and ".." not in decoded.split("/")


@dataclass(frozen=True)
class Target:
    image: bool
    episode: str
    ident: str

    def find(self, p):
        choices = p.get("assets") if self.image else next(
            (ep["segments"] for ep in _live(p.get("episodes")) if ep["id"] == self.episode), [])
        for item in _live(choices):
            if item["id"] == self.ident:
                return item
        raise ValueError("目标已变更，请重新读取项目。")

    def params(self):
        return {"kind": "image" if self.image else "video", "episode_id": self.episode,
                "target_id": self.ident}

    def summary(self, **extra):
        return {("asset_id" if self.image else "segment_id"): self.ident, "episode_id": self.episode, **extra}

    def ticket(self, p):
        row = self.find(p)
        if self.image:
            req = row.get("imageRequest") or {}
            task = row.get("imageTask") or {}
            key = req.get("key") or task.get("requestKey")
            gpt = task.get("node") == "gpt-image" or (req.get("mapping") or {}).get("providerKind") == "gpt-image"
        else:
            task = row.get("task") or {}
            key, gpt = row.get("requestKey"), False
        return key, task.get("id"), gpt


def _targets(p, args, kind=None):
    """Resolve once by immutable IDs. Bridge writes replace the in-memory state."""
    eid = args.get("episode_id")
    episodes = _live(p.get("episodes"))
    by_id = {ep["id"]: ep for ep in episodes}
    if eid is not None and eid not in by_id:
        raise ValueError("请指定项目内有效的分集。")
    if kind == "video" and not eid:
        raise ValueError("视频派单须指定 episode_id。")
    scopes = [by_id[eid]] if eid else episodes
    result = []
    if kind != "video":
        selected = _ids(args, "asset_ids") if kind else None
        if kind and not (selected or eid):
            raise ValueError("生图须指定 asset_ids 或 episode_id。")
        used = {}
        for ep in scopes:
            for seg in _live(ep.get("segments")):
                for aid in seg.get("assets") or []:
                    used.setdefault(aid, ep["id"])
            for aid in ep.get("assetIds") or []:
                used.setdefault(aid, ep["id"])
        for asset in _live(p.get("assets")):
            aid = asset["id"]
            if selected and aid not in selected:
                continue
            owner = used.get(aid)
            if not owner:
                owner = next((e["id"] for e in scopes if asset.get("episodeId") == e["id"] or
                              e["id"] in (asset.get("episodeIds") or [])), None)
            if eid and not owner and not selected:
                continue
            result.append(Target(True, owner or eid or (episodes[0]["id"] if episodes else ""), aid))
    if kind != "image":
        selected = _ids(args, "segment_ids") if kind else None
        for ep in scopes:
            result.extend(Target(False, ep["id"], s["id"]) for s in _live(ep.get("segments"))
                          if not selected or s["id"] in selected)
    if kind and (not result or selected and selected != {t.ident for t in result}):
        raise ValueError("未找到全部指定的资产或段落，请重读项目。")
    return result


def _prepare(ctx, target, force, batch):
    params = dict(target.params(), force_regenerate=force, batch_id=batch)
    out = ctx.bridge("media_prepare", params)
    if out.get("provider_id"):
        # Only the metadata used by the UI's model validation crosses into Node.
        providers = ctx.request("GET", "/api/providers").get("providers") or []
        provider = next((p for p in providers if p.get("id") == out["provider_id"]
                         and p.get("enabled") is not False), None)
        if not provider:
            return {"blocked": "请先在画布中启用所选图片线路。"}
        params["provider"] = {k: provider[k] for k in
                              ("id", "protocol", "image_models", "model_names", "has_key") if k in provider}
        # The built-in training route keeps its old ID. The studio recognizes
        # its T8 image models by origin. Never forward a user's configured URL.
        if provider.get("id") == "kie-training-camp":
            params["provider"]["base_url"] = "https://api.seedance.nz"
        out = ctx.bridge("media_prepare", params)
    elif out.get("workflow"):
        parts = out["workflow"].split("/")
        if any(not part or part in (".", "..") or "\\" in part for part in parts):
            raise ValueError("无效的工作流路径。")
        workflow = ctx.request("GET", "/api/workflows/" + "/".join(quote(p, safe="") for p in parts))
        fields = (workflow.get("config") or {}).get("fields") or []
        params["fps"] = next((v.get("default") for v in fields if v.get("id") == out["fps_field"]), 24) or 24
        out = ctx.bridge("media_prepare", params)
    return out


def _matches(ctx, target, job, key, job_id):
    # A delayed receipt may only complete the reservation that created it.
    if not isinstance(job, dict) or job.get("jobId") != job_id:
        return False
    if key and job.get("idempotencyKey") and job["idempotencyKey"] != key:
        return False
    pid = "prj_" + ctx.project["id"].replace("-", "").lower()
    return ((not job.get("projectId") or job["projectId"] == pid)
            and (target.image or not job.get("episodeId") or job["episodeId"] == target.episode)
            and (not job.get("target") or job["target"].get("targetId") == target.ident)
            and (not job.get("purpose") or job["purpose"] == ("asset-image" if target.image else "video")))


def _lookup(ctx, target, key, gpt):
    if gpt:
        job = ctx.request("GET", IMAGES + "/by-key/" + quote(_order_id(key), safe=""))
        return job if job.get("id") else None
    query = {"projectId": "prj_" + ctx.project["id"].replace("-", "").lower(), "targetId": target.ident,
             "purpose": "asset-image" if target.image else "video"}
    if not target.image:
        query["episodeId"] = target.episode
    data = ctx.request("GET", JOBS + "?" + urlencode(query))["data"]
    return next((j for j in data["jobs"] if j.get("idempotencyKey") == key and
                 _matches(ctx, target, j, key, j.get("jobId"))), None)


def _receipt(job, job_id):
    # Never relay the raw upstream receipt, provider errors or job input.
    result = {"jobId": job_id}
    if job.get("externalJobId"):
        result["externalJobId"] = _order_id(job["externalJobId"])
    if (job.get("route") or {}).get("providerId"):
        result["route"] = {"providerId": job["route"]["providerId"]}
    params = job.get("params") or {}
    result["params"] = {k: params[k] for k in ("durationSec", "aspectRatio", "seed") if k in params}
    return result


def _accept(ctx, target, key, job, gpt):
    job_id = (job.get("id") or job.get("task_id")) if gpt else job.get("jobId")
    if not job_id or (not gpt and not _matches(ctx, target, job, key, job_id)):
        return None
    ctx.bridge("media_accept", dict(target.params(), key=key, job=_receipt(job, _order_id(job_id))))
    ctx.save()
    return job_id


def _failed(ctx, target, key, job_id):
    row = target.find(ctx.project)
    if target.ticket(ctx.project)[:2] != (key, job_id):
        raise ValueError("任务已变化，未写入旧回执。")
    receipt = {"id": job_id, "key": key, "status": "failed"}
    error = "原单失败，请核对画布任务记录后再决定是否重新生成。"
    if target.image:
        row.update(imageRequest=None, imageTask=None, imageError=error, lastImageJob=receipt)
    else:
        row.update(requestKey=None, requestRefs=None, requestSnapshot=None, task=None,
                   lastError=error, lastVideoJob=receipt)
    ctx.save()


def _submit(ctx, args, kind):
    targets = _targets(ctx.project, args, kind)
    batch = str(uuid.uuid4())
    force = args.get("force_regenerate") is True
    out = {"submitted": [], "blocked": [], "skipped_in_flight": [], "skipped_text": [],
           "skipped_already_has_image": [], "skipped_already_has_video": []}
    for target in targets:
        row = target.find(ctx.project)
        key, job_id, _ = target.ticket(ctx.project)
        if key or job_id:
            out["skipped_in_flight"].append(target.ident)
            continue
        if not force and row.get("imageError" if target.image else "lastError"):
            out["blocked"].append(target.summary(reason="请核对失败原单，确认后才可显式重新生成。"))
            continue
        plan = _prepare(ctx, target, force, batch)
        if plan.get("skip"):
            out["skipped_" + plan["skip"]].append(target.ident)
            continue
        if plan.get("blocked"):
            out["blocked"].append(target.summary(reason=plan["blocked"]))
            continue
        path, body = plan["endpoint"], plan["body"]
        key, _, gpt = target.ticket(ctx.project)
        if not key or path != (IMAGES if gpt else JOBS) or body.get(
                "idempotency_key" if gpt else "idempotencyKey") != key:
            raise ValueError("派单信息与预留记录不一致。")
        ctx.save()  # Never catch a 409 here. This is the charge boundary.
        if not gpt:
            body.update(projectId=ctx.production["projectId"], inputRevision=ctx.production["revision"])
        try:
            response = ctx.request("POST", path, json=body)
            job = response if gpt else response.get("data")
        except (ValueError, httpx.RequestError) as exc:
            if getattr(exc, "status", None) in (401, 409):
                raise
            if getattr(exc, "status", None) in (400, 403, 404, 422):
                _failed(ctx, target, key, None)
                out["blocked"].append(target.summary(reason="画布未受理，请检查生成线路及任务输入。"))
                continue
            job = None  # Timeout or lost acceptance. Never resend.
        if not job:
            try:
                job = _lookup(ctx, target, key, gpt)
            except (ValueError, httpx.RequestError):
                job = None
        accepted = _accept(ctx, target, key, job, gpt) if job else None
        if accepted:
            out["submitted"].append(target.summary(job_id=accepted, key=key))
        else:
            out["blocked"].append(target.summary(key=key, reason="原单回执不明，请用 drama_poll_jobs 查回。"))
    return out


def _read_job(ctx, target, key, job_id, gpt):
    url = (IMAGES if gpt else JOBS) + "/" + quote(_order_id(job_id), safe="")
    payload = ctx.request("GET", url)
    if gpt:
        if payload.get("id") not in (None, job_id):
            raise ValueError("图片回执编号不一致。")
        return payload
    job = payload["data"]
    if not _matches(ctx, target, job, key, job_id):
        raise ValueError("回执与原单信息不一致。")
    original = (target.find(ctx.project).get("task" if not target.image else "imageTask") or {}).get("externalJobId")
    if original and job.get("externalJobId") and original != job["externalJobId"]:
        raise ValueError("上游回执与原单不一致。")
    return job


def _recover(ctx, target, key, job_id, job):
    """Retrieve only. Never invoke retry/submit-real, even on a stale task."""
    status = job.get("status")
    receipt = job.get("receipt") or {}
    ext = job.get("externalJobId") or receipt.get("externalJobId")
    if not ext:
        return job
    if status in ("queued", "running"):
        # Match the 1309-G safety checks. A preview or an unrelated native
        # order is not authority to mark a job successful.
        if target.image or (job.get("route") or {}).get("providerId") != "tela":
            return job
        stamp = receipt.get("receivedAt") or job.get("updatedAt")
        if stamp and time.time() * 1000 - float(stamp) < 36000:
            return job
        task = target.find(ctx.project).get("task") or {}
        if not (re.fullmatch(r"tela_[0-9a-f]+", ext) and task.get("externalJobId") in (None, ext)
                and (receipt.get("raw") or {}).get("task_id") == ext):
            return job
        native = ctx.request("GET", "/api/canvas-video/tela/" + ext)
        videos = (native.get("result") or {}).get("videos") or []
        duration = float(native.get("duration") or 0)
        if (native.get("task_id") != ext or native.get("status") != "succeeded" or not videos
                or not _local(videos[0]) or duration <= 0
                or duration != float((job.get("params") or {}).get("durationSec") or 0)):
            return job
        fresh = _read_job(ctx, target, key, job_id, False)
        if fresh.get("status") not in ("queued", "running"):
            return fresh
        if (fresh.get("externalJobId") != ext or (fresh.get("route") or {}).get("providerId") != "tela"
                or ((fresh.get("receipt") or {}).get("raw") or {}).get("task_id") != ext):
            return job
    elif status not in ("restorable", "needs-check"):
        return job
    path = JOBS + "/" + quote(job_id, safe="") + "/recover"
    fetched = ctx.request("POST", path, json={"mode": "retrieve"})["data"]
    if not _matches(ctx, target, fetched, key, job_id) or fetched.get("externalJobId") not in (None, ext):
        raise ValueError("原单回执编号不一致。")
    return {**job, **fetched}


def _result_url(job, gpt, image):
    if gpt:
        urls = (job.get("result") or {}).get("images") or []
    else:
        mime = "image/" if image else "video/"
        urls = (m.get("url") for m in job.get("resultMedia") or []
                if str(m.get("mimeType")).startswith(mime) and m.get("accessible") is not False)
    return next((url for url in urls if _local(url)), None)


def _batch(row):
    snapshot = row.get("requestSnapshot") or (row.get("task") or {}).get("snapshot") or {}
    return snapshot.get("mcpTelaBatch")


def _probe(fn, *params):
    """A lost query leaves the order pending. Never suppress project PUT errors."""
    try:
        return fn(*params)
    except (ValueError, httpx.RequestError) as exc:
        if getattr(exc, "status", None) in (401, 403, 409):
            raise
        return None


def _poll_one(ctx, target, attempted):
    key, job_id, gpt = target.ticket(ctx.project)
    if not job_id:
        found = _probe(_lookup, ctx, target, key, gpt)
        if found:
            job_id = _accept(ctx, target, key, found, gpt)
        if not job_id:
            return "pending", target.summary(key=key, status="needs-check")
    job = _probe(_read_job, ctx, target, key, job_id, gpt)
    if not job:
        return "pending", target.summary(job_id=job_id, key=key, status="needs-check")
    if not gpt and job_id not in attempted and job.get("status") not in ("failed", "succeeded"):
        if job.get("externalJobId") or (job.get("receipt") or {}).get("externalJobId"):
            attempted.add(job_id)
            job = _probe(_recover, ctx, target, key, job_id, job) or job
    status = job.get("status")
    if status == "failed":
        _failed(ctx, target, key, job_id)
        return "failed", target.summary(job_id=job_id, status="failed")
    if status == "succeeded":
        url = _result_url(job, gpt, target.image)
        if not url:
            return "pending", target.summary(job_id=job_id, status="awaiting-local-media")
        elapsed = ((job.get("receipt") or {}).get("raw") or {}).get("elapsed_sec")
        duration_ms = round(float(elapsed or 0) * 1000) or (job.get("updatedAt") or 0) - (job.get("createdAt") or 0)
        payload = dict(target.params(), key=key, job=_receipt(job, job_id), url=url, elapsed_ms=max(0, duration_ms))
        if gpt:
            record = (job.get("result") or {}).get("gpt_cli") or {}
            fields = ("requested_model", "actual_model", "model_status", "tool_model", "main_model",
                      "source_quality", "requested_size", "sent_size", "source_size", "final_size")
            short = {k: record[k][:120] for k in fields if isinstance(record.get(k), str)}
            if short:
                payload["cli_record"] = short
        result = ctx.bridge("media_finish", payload)
        ctx.save()
        return "completed", target.summary(job_id=job_id, **result)
    if status not in ("queued", "running", "restorable", "needs-check", "unknown"):
        status = "needs-check"
    return "pending", target.summary(job_id=job_id, status=status)


def _poll(ctx, args):
    selected = _ids(args, "job_ids")
    seconds = args.get("wait_seconds", 0)
    if type(seconds) is not int or not 0 <= seconds <= 30:
        raise ValueError("wait_seconds 须为 0–30 秒的整数。")
    deadline = time.monotonic() + seconds
    targets = []
    batches = set()
    for target in _targets(ctx.project, args):
        key, job_id, _ = target.ticket(ctx.project)
        if not (key or job_id) or selected and not (key in selected or job_id in selected):
            continue
        if not target.image:
            batch = _batch(target.find(ctx.project))
            if batch:
                batches.add(batch)
        targets.append(target)
    out = {"completed": [], "pending": [], "failed": [], "tela_batches": []}
    attempted = set()
    while targets:
        pending, out["pending"] = [], []
        for target in targets:
            group, item = _poll_one(ctx, target, attempted)
            out[group].append(item)
            if group == "pending":
                pending.append(target)
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not pending:
            break
        time.sleep(min(2, remaining))
        targets = pending
    if args.get("release_tela") is True:
        active = {_batch(s) for ep in ctx.project["episodes"] for s in ep.get("segments", [])
                  if s.get("task") or s.get("requestKey")}
        for batch in sorted(batches - active):
            try:
                result = ctx.request("POST", "/api/tela/release-batch", json={"batch_id": _order_id(batch)})
                status = "released" if result.get("released") is True else "not-resident"
            except (ValueError, httpx.RequestError):
                status = "unconfirmed"
            out["tela_batches"].append({"batch_id": batch, "status": status})
    return out


def handle(ctx, action, args):
    if action == "poll_jobs":
        return _poll(ctx, args)
    if action == "submit_asset_images":
        return _submit(ctx, args, "image")
    if action == "submit_episode_videos":
        return _submit(ctx, args, "video")
    raise ValueError("未知的媒体操作。")
