"""Real MCP stdio, real frozen JS, synthetic loopback canvas. No credentials on disk."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import threading
import unittest
from unittest import mock
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
import mcp_drama_server as mcp

PROJECTS = "/api/drama/studio-projects"
JOBS = "/api/drama/generation-jobs"
SCRIPT = "1-1、客厅 日 内\n人物：林青\n△林青走进客厅，关上窗户。"


class MockCanvas(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, body, status=200, cookie=False):
        video = isinstance(body, bytes)
        raw = body if video else json.dumps(body).encode()
        self.send_response(status)
        if cookie:
            self.send_header("Set-Cookie", "canvas_session=mock; HttpOnly; Path=/")
        self.send_header("Content-Type", "video/mp4" if video else "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def handle_request(self):
        path = urlsplit(self.path).path
        raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        body = json.loads(raw) if raw else {}
        srv = self.server
        if path == "/api/auth/login":
            srv.logins += 1
            ok = body == {"password": srv.passphrase}
            return self.send({"ok": ok, "detail": srv.canary}, 200 if ok else 401, ok)
        if self.headers.get("Cookie") != "canvas_session=mock" or srv.expired:
            srv.expired = False
            return self.send({"detail": srv.canary}, 401)
        if path == "/api/drama/studio-config":
            return self.send({"data": {"routes": srv.routes}})
        if path == "/api/tela/config":
            return self.send({"config": {"audio": "generate", "api_key": srv.canary}})
        if path == "/api/providers":
            return self.send({"providers": [dict(id="cli", protocol="codex", image_models=["gpt-image-2"],
                                                    enabled=True, api_key=srv.canary)]})
        if path == PROJECTS:
            rows = [dict(id=p["id"], rev=p["rev"], state=p) for p in srv.projects.values()]
            return self.send({"ok": True, "data": {"projects": rows}})
        if path.startswith(PROJECTS+"/") and self.command == "PUT":
            state = body["studioState"]
            old = srv.projects.get(state["id"], {})
            if srv.collide:
                old.update(title="网页修改", rev=old["rev"]+1)
                srv.collide = False
            if body["expectedStudioRevision"] != old.get("rev", 0):
                return self.send({"detail": srv.canary}, 409)
            if (path != PROJECTS+"/"+state["id"] or state["rev"] != old.get("rev", 0)+1
                    or state["rev"] != body["project"]["rev"] or body["sourceText"] != state["source"]
                    or "dramab.handoff.v1" not in raw.decode()):
                return self.send({}, 422)
            srv.writes += 1
            srv.projects[state["id"]] = state
            return self.send({"data": {"stateStored": True, "studioRevision": state["rev"],
                                       "projectId": "prj_"+state["id"].replace("-", ""), "revision": srv.writes}})
        if path == "/api/drama/workspace/sync-bible":
            if body["project_id"] in srv.projects and isinstance(body["files"], list):
                srv.archives += 1
            return self.send({"ok": True})
        if path == "/api/asset-library":
            return self.send({"library": {"libraries": [{"categories": [{"items": [
                {"id": "lib", "kind": "image", "url": "/assets/library.png"}]}]}]}})
        if path == "/api/canvas-image-tasks" and self.command == "POST":
            srv.images += 1
            return self.send({"id": "img-12345678", "status": "queued"})
        if path == "/api/canvas-image-tasks/img-12345678":
            return self.send({"id": "img-12345678", "status": "succeeded", "result": {"images": ["/assets/cast.png"]}})
        if path == JOBS and self.command == "GET":
            return self.send({"data": {"jobs": list(srv.jobs.values())}})
        if path == JOBS and self.command == "POST":
            srv.posts += 1
            job_id = "job_"+uuid4().hex
            job = dict(body, jobId=job_id, status="running")
            srv.jobs[job_id] = job
            return self.send({"data": job})
        if path.startswith(JOBS+"/") and path.split("/")[-1] in srv.jobs:
            job = srv.jobs[path.split("/")[-1]]
            job.update(status="succeeded", resultMedia=[{"url": "/assets/output/test.mp4", "mimeType": "video/mp4"}])
            return self.send({"data": job})
        if path == "/assets/output/test.mp4" and srv.video:
            return self.send(b"\0\0\0\x18ftypisom"+b"0"*128)
        self.send({}, 404)

    do_GET = do_POST = do_PUT = handle_request


class SafetyTests(unittest.TestCase):
    def test_probe(self):
        video = {"codec_type": "video", "duration": "8.0", "width": 1080, "height": 1920}
        streams = [video, {"codec_type": "audio"}]
        with mock.patch.object(mcp.subprocess, "run") as run:
            run.return_value.returncode = 0
            def check(seconds=8, width=1080):
                run.return_value.stdout = json.dumps({"streams": streams})
                return mcp.probe_file("probe", "clip", {"seconds": seconds},
                                      {"require_audio": True, "width": width, "height": 1920})
            self.assertTrue(check()["audio"])
            self.assertNotIn("CANVAS_PASSWORD", run.call_args.kwargs["env"])
            with self.assertRaises(mcp.Failure):
                check(seconds=15)
            with self.assertRaises(mcp.Failure):
                check(width=1920)
            streams.pop()
            with self.assertRaises(mcp.Failure):
                check()

    def test_short_secret(self):
        digit = str(secrets.randbelow(10))
        data = {"id": "abc"+digit+"xyz", "apiKey": "hidden", "reason": "password="+digit}
        out = mcp.clean(data, digit)
        self.assertEqual(out["id"], data["id"])
        self.assertNotIn("apiKey", out)
        self.assertNotIn(digit, out["reason"])

    def test_image_conflicts(self):
        c = mcp.Canvas()
        c.client.close()
        c.logged_in = True
        for detail, code in (("GPT CLI 未检测到登录，请先登录 Codex。", 422), ("回执损坏", 409)):
            transport = mcp.httpx.MockTransport(lambda req: mcp.httpx.Response(409, json={"detail": detail}))
            with mcp.httpx.Client(base_url="http://127.0.0.1", transport=transport) as c.client:
                with self.assertRaises(mcp.Failure) as err:
                    c.request("POST", "/api/canvas-image-tasks")
                self.assertEqual(err.exception.status, code)


class StdioTests(unittest.TestCase):
    def setUp(self):
        srv = self.srv = ThreadingHTTPServer(("127.0.0.1", 0), MockCanvas)
        srv.logins = srv.archives = srv.posts = srv.writes = srv.images = 0
        srv.expired = srv.collide = srv.video = False
        srv.projects, srv.jobs = {}, {}
        srv.passphrase, srv.canary = secrets.token_hex(16), secrets.token_hex(20)
        srv.routes = {"image": {"providerKind": "gpt-image", "providerId": "cli", "modelId": "gpt-image-2"},
                      "video": {"providerKind": "api", "providerId": "chenyu", "modelId": "h3"}}
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.seq, self.used = 0, set()

    def start(self, mode="normal"):
        env = dict(os.environ, CANVAS_BASE_URL="http://127.0.0.1:"+str(self.srv.server_port))
        env.pop("CANVAS_PASSWORD", None)
        if mode != "missing":
            env["CANVAS_PASSWORD"] = self.srv.passphrase if mode == "normal" else secrets.token_hex(16)
        # Mock output bytes have no video codec. Exercise probe validation separately.
        bootstrap = ("import sys; sys.path.insert(0,sys.argv[1]); import mcp_drama_server as app; "
                     "app.find_probe=lambda:None; sys.exit(app.main())")
        self.proc = subprocess.Popen([sys.executable, "-B", "-c", bootstrap, str(ROOT)],
                                     cwd=ROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.addCleanup(self.stop, self.proc)
        info = self.rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}})
        self.assertEqual(info["protocolVersion"], "2025-06-18")
        self.proc.stdin.write(b'{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
        self.tools = {item["name"] for item in self.rpc("tools/list", {})["tools"]}
        self.assertEqual(len(self.tools), 16)

    def safe(self, raw):
        if any(v.encode() in raw for v in (self.srv.passphrase, self.srv.canary, "canvas_session=mock")):
            self.fail("Unexpected disclosure")

    def stop(self, proc):
        proc.stdin.close()
        try:
            self.assertEqual(proc.wait(10), 0)
            self.safe(proc.stderr.read())
        finally:
            proc.stdout.close()
            proc.stderr.close()

    def rpc(self, method, params):
        self.seq += 1
        self.proc.stdin.write(json.dumps(dict(jsonrpc="2.0", id=self.seq, method=method, params=params)).encode()+b"\n")
        self.proc.stdin.flush()
        raw = self.proc.stdout.readline()
        self.safe(raw)
        self.assertTrue(raw, "MCP exited without response")
        obj = json.loads(raw)
        self.assertEqual(obj["id"], self.seq)
        return obj["result"]

    def call(self, action, error=False, **args):
        name = "drama_"+action
        self.used.add(name)
        reply = self.rpc("tools/call", {"name": name, "arguments": args})
        value = reply["structuredContent"]
        self.assertEqual(reply["isError"], error, str(value.get("error", ""))[:300])
        if not error and value.get("rev"):
            self.rev = value["rev"]
        return value

    def write(self, action, **args):
        return self.call(action, project_id=self.pid, rev=self.rev, **args)

    def test_credentials(self):
        self.start("missing")
        self.assertIn("CANVAS_PASSWORD", self.call("list_projects", error=True)["error"])
        self.assertEqual(self.srv.logins, 0)
        self.start("wrong")
        self.assertEqual(self.call("list_projects", error=True)["code"], 401)

    def test_revision_race(self):
        self.start()
        self.pid = self.call("append_episodes", source=SCRIPT)["project_id"]
        self.srv.collide = True
        response = self.write("append_episodes", source="第二集", require_previous_verified=False, error=True)
        self.assertEqual(response["code"], 409)
        self.assertEqual(self.srv.projects[self.pid]["title"], "网页修改")
        self.assertEqual(self.srv.writes, 1)
        self.assertEqual(self.srv.archives, 1)

    def test_full_batch(self):
        self.start()
        self.srv.expired = True
        self.assertEqual(self.call("list_projects")["projects"], [])
        self.assertEqual(self.srv.logins, 2)
        self.assertEqual(self.call("get_generation_routes")["tela"], {"audio": "generate"})
        state = self.call("append_episodes", project_title="离线验收", title="关窗", source=SCRIPT,
                          kind="剧本", style="真人写实")
        self.pid = state["project_id"]
        ep = state["episodes"][0]["id"]
        self.write("commit_episode_script", episode_id=ep, script=SCRIPT)
        ctx = self.call("get_step_context", project_id=self.pid, step="assets", episode_id=ep)
        self.assertTrue(ctx["system"])
        self.assertIn("registry", ctx)
        assets = [{"kind": "scene", "name": "客厅", "description": "浅灰沙发位于左侧"},
                  {"kind": "character", "name": "林青", "voice": "平静女声", "englishName": "Lin Qing", "description": "黑发"}]
        self.write("commit_assets", episode_id=ep, result={"assets": assets})
        registry = self.call("get_asset_registry", project_id=self.pid)
        scene, cast = registry["scenes"][0]["id"], registry["characters"][0]["id"]
        self.assertIn("existingAssetId", self.write("commit_assets", episode_id=ep, error=True,
                                                    result={"assets": assets})["error"])
        proposal = {"segments": [{"title": "关窗", "startLine": 1, "endLine": 3, "assetIds": ["A01", "A02"]}]}
        raw = self.call("get_step_context", step="bind", project_id=self.pid, episode_id=ep, segments=proposal)
        beat = json.loads(raw["user"])["segments"][0]["id"]
        bind = {"bindings": [{"segmentId": beat, "primarySceneId": scene, "sceneIds": [],
                               "characterIds": [cast], "propIds": []}]}
        seg = self.write("commit_segments", episode_id=ep, segments=proposal, bindings=bind)["segments"][0]["id"]
        base = dict(episode_id=ep, segment_id=seg)
        self.write("commit_asset_prompt", episode_id=ep, asset_id=cast,
                   result={"prompt": "林青，黑色长发，穿蓝色衬衫，长裤，白色运动鞋，左侧近景，右侧全身正面与背面。"})
        self.write("reuse_asset_image", asset_id=scene, library_item_id="lib")
        receipt = self.write("submit_asset_images", episode_id=ep)
        self.assertEqual(receipt["skipped_already_has_image"], [scene])
        self.assertEqual(len(receipt["submitted"]), 1, receipt)
        self.assertEqual(self.srv.images, 1)
        self.assertEqual(self.write("submit_asset_images", episode_id=ep)["skipped_in_flight"], [cast])
        self.write("poll_jobs")
        self.assertEqual(len(self.write("submit_asset_images", episode_id=ep)["skipped_already_has_image"]), 2)
        self.assertEqual(self.srv.images, 1)
        reg = self.call("get_asset_registry", project_id=self.pid)
        self.assertTrue(reg["characters"][0]["hasAdoptedImage"])
        self.assertEqual(reg["scenes"][0]["usedEpisodes"], [1])
        board = {"characterIds": [cast], "voiceOnlyCharacterIds": [], "propIds": [], "sceneId": scene,
                 "blocking": "林青站在客厅窗边。", "shots": [
                     {"action": "林青走进客厅。", "dialogue": [], "visibleCharacterIds": [cast]},
                     {"action": "林青关上窗户。", "dialogue": [], "visibleCharacterIds": [cast]}]}
        seen = self.call("get_step_context", project_id=self.pid, step="reboard", **base)
        looks = [{"asset_id": row["asset_id"], "version_id": row["version_id"],
                  "description": "近处有一张浅灰沙发，窗户在房间右侧，左侧门口敞开。沙发前面是木茶几，茶几上摆着一束鲜花。后方是墙面和悬挂式空调，沙发右端靠窗，窗外有树，地面铺着米黄色短绒地毯。"}
                 for row in seen.get("required_appearances", [])]
        result = self.write("commit_storyboard", **base, storyboard=board, appearances=looks)
        self.assertIn("Subject", result["prompt"])
        self.assertIn("Picture", result["submission_prompt"])
        self.assertFalse(result["camera_pending"])
        self.assertLessEqual(result["submission_bytes"], 10000)
        self.assertFalse(self.write("append_episodes", source="第二集", error=True)["can_append"])
        receipt = self.write("submit_episode_videos", episode_id=ep)
        self.assertEqual(len(receipt["submitted"]), 1, receipt)
        self.assertEqual(self.write("submit_episode_videos", episode_id=ep)["skipped_in_flight"], [seg])
        self.assertFalse(self.write("append_episodes", source="第二集", error=True)["can_append"])
        self.write("poll_jobs")
        self.assertEqual(self.srv.posts, 1)
        self.assertEqual(self.call("get_project_state", project_id=self.pid)["video_count"], 1)
        self.assertFalse(self.call("verify_episode_outputs", project_id=self.pid)["can_append"])
        self.srv.video = True
        self.assertTrue(self.call("verify_episode_outputs", project_id=self.pid, episode_id=ep)["can_append"])
        self.assertEqual(self.write("submit_episode_videos", episode_id=ep)["skipped_already_has_video"], [seg])
        self.write("append_episodes", episodes=[{"title": "第二集", "source": "第二集原稿"}])
        self.assertEqual(len(self.srv.projects[self.pid]["episodes"]), 2)
        self.assertEqual(self.srv.archives, self.srv.writes)
        self.assertEqual(self.used, self.tools)


if __name__ == "__main__":
    unittest.main()
