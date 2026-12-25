"""Isolated tests for remote Colab Pro (Linux Tela · H3 Ref2VA) runner, routes, worker script, and notebook."""
import ast
import asyncio
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import FastAPI


FAKE_MP4 = b"FTYPMP4-COLAB-REF2VA-FAKE-VIDEO-DATA-" * 64  # > 1024 bytes


class _MockColabState:
    def __init__(self, expected_token: str):
        self.expected_token = expected_token
        self.received_jobs = {}
        self.cancelled_ids = []
        self.hold_event = threading.Event()
        self.hold_event.set()
        self.in_progress_event = threading.Event()


def _make_mock_handler(state: _MockColabState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def _check_auth(self):
            auth = self.headers.get("Authorization", "")
            if state.expected_token and auth != f"Bearer {state.expected_token}":
                self.send_response(401)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"detail": "Unauthorized"}).encode("utf-8"))
                return False
            return True

        def _send_json(self, code: int, obj: dict):
            raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            if not self._check_auth():
                return
            if self.path == "/health":
                self._send_json(200, {
                    "ok": True,
                    "ready": True,
                    "gpu": "NVIDIA A100-SXM4-40GB",
                    "vram_total_gb": 40.0,
                    "vram_free_gb": 39.2,
                    "driver_version": "550.54",
                    "tela_version": "tela 0.5.26",
                    "ffmpeg_ok": True,
                    "ffprobe_ok": True,
                    "models": {
                        "exists": True,
                        "diffusion_models": [{"value": "minimax_h3_ref2va_pruned_int8_convrot.safetensors", "size": 100}],
                        "text_encoders": [{"value": "qwen3vl_32b_minimax_h3_int4.safetensors", "size": 100}],
                        "vae": [],
                        "loras": [{"value": "minimax_h3_turbo_v4_step600_ema_pruned_comfyui.safetensors", "size": 100}],
                        "missing_required": [],
                    },
                    "missing_required": [],
                    "issues": [],
                })
                return
            if self.path.startswith("/jobs/") and self.path.endswith("/video"):
                jid = self.path[len("/jobs/"):-len("/video")]
                if jid not in state.received_jobs:
                    self._send_json(404, {"detail": "not found"})
                    return
                self.send_response(200)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Content-Length", str(len(FAKE_MP4)))
                self.end_headers()
                self.wfile.write(FAKE_MP4)
                return
            if self.path.startswith("/jobs/"):
                jid = self.path[len("/jobs/"):]
                rec = state.received_jobs.get(jid)
                if not rec:
                    self._send_json(404, {"detail": "not found"})
                    return
                if jid in state.cancelled_ids:
                    self._send_json(200, {"job_id": jid, "status": "cancelled", "stage": "cancelled", "log_tail": []})
                    return
                if not state.hold_event.is_set():
                    state.in_progress_event.set()
                    self._send_json(200, {"job_id": jid, "status": "running", "stage": "sampling", "log_tail": ["sampling step 2/8..."]})
                    return
                self._send_json(200, {
                    "job_id": jid,
                    "status": "succeeded",
                    "stage": "succeeded",
                    "probe": {"streams": [{"codec_type": "video", "width": 720, "height": 1280}]},
                    "log_tail": ["done"],
                    "video_ready": True,
                })
                return
            self._send_json(404, {"detail": "unknown"})

        def do_POST(self):
            if not self._check_auth():
                return
            if self.path.startswith("/jobs/") and self.path.endswith("/cancel"):
                jid = self.path[len("/jobs/"):-len("/cancel")]
                state.cancelled_ids.append(jid)
                self._send_json(200, {"job_id": jid, "status": "cancelled", "stage": "cancelled"})
                return
            if self.path == "/jobs":
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length)
                ref_count = body.count(b'name="refs"')
                has_payload = b'name="payload"' in body
                jid = f"rj_mock_{len(state.received_jobs) + 1}"
                state.received_jobs[jid] = {
                    "raw_len": len(body),
                    "ref_count": ref_count,
                    "has_payload": has_payload,
                    "raw": body,
                }
                self._send_json(200, {"job_id": jid, "status": "queued", "stage": "queued"})
                return
            self._send_json(404, {"detail": "unknown"})

    return Handler


class DramaColabTelaTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "测试 画布"
        self.assets_out = self.root / "assets" / "output"
        self.assets_out.mkdir(parents=True, exist_ok=True)
        (self.assets_out / "人物_测试1.png").write_bytes(b"PNG-REF-ONE")
        (self.assets_out / "场景_测试2.png").write_bytes(b"PNG-REF-TWO")

        self.token = "tok_secret_12345"
        self.mock_state = _MockColabState(self.token)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), _make_mock_handler(self.mock_state))
        self.server_url = f"http://127.0.0.1:{self.server.server_port}"
        self.server_thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.server_thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

        self.canvas_root = Path(__file__).resolve().parents[1]
        sys.path.insert(0, str(self.canvas_root))
        self.addCleanup(sys.path.pop, 0)
        with patch.dict(os.environ, INFINITE_CANVAS_RUNTIME_DIR=str(self.root)):
            import main as m
            import colab_tela_runner as ctr
        self.m = m
        self.ctr = ctr

        paths = patch.multiple(
            m,
            RUNTIME_DIR=str(self.root),
            OUTPUT_DIR=str(self.root / "output"),
            ASSETS_DIR=str(self.root / "assets"),
            OUTPUT_OUTPUT_DIR=str(self.assets_out),
            _COLAB_TELA_RUNNER=None,
        )
        paths.start()
        self.addCleanup(paths.stop)

        app = FastAPI()
        wanted = {
            "/api/colab-tela/config",
            "/api/colab-tela/test",
            "/api/colab-tela/preset/reset",
            "/api/colab-tela/notebook",
            "/api/canvas-video",
            "/api/canvas-video/colab-tela/{task_id}",
            "/api/canvas-video/colab-tela/{task_id}/cancel",
        }
        app.router.routes.extend(r for r in m.app.routes if getattr(r, "path", "") in wanted)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    async def test_config_token_masking_and_url_validation(self):
        r_bad = await self.client.put("/api/colab-tela/config", json={"server_url": "ftp://bad-url"})
        self.assertEqual(r_bad.status_code, 400)

        r_save = await self.client.put("/api/colab-tela/config", json={
            "server_url": self.server_url + "/",
            "auth_token": self.token,
            "steps": 8,
            "vram_budget": "auto",
        })
        self.assertEqual(r_save.status_code, 200)
        cfg = r_save.json()["config"]
        self.assertEqual(cfg["server_url"], self.server_url)
        self.assertEqual(cfg["auth_token"], "")
        self.assertTrue(cfg["has_auth_token"])

        # Saving without auth_token preserves existing saved token
        r_save2 = await self.client.put("/api/colab-tela/config", json={"steps": 10})
        self.assertEqual(r_save2.status_code, 200)
        self.assertTrue(r_save2.json()["config"]["has_auth_token"])
        self.assertEqual(self.m.get_colab_tela_runner().load_config()["auth_token"], self.token)

        # clear_auth_token explicitly removes it
        r_clear = await self.client.put("/api/colab-tela/config", json={"clear_auth_token": True})
        self.assertFalse(r_clear.json()["config"]["has_auth_token"])

    async def test_connection_auth_and_notebook_endpoint(self):
        r_401 = await self.client.post("/api/colab-tela/test", json={
            "server_url": self.server_url,
            "auth_token": "wrong_token",
        })
        self.assertEqual(r_401.status_code, 200)
        self.assertFalse(r_401.json()["ok"])
        self.assertIn("401", r_401.json()["error"])

        r_ok = await self.client.post("/api/colab-tela/test", json={
            "server_url": self.server_url,
            "auth_token": self.token,
        })
        self.assertEqual(r_ok.status_code, 200)
        body = r_ok.json()
        self.assertTrue(body["ok"])
        self.assertTrue(body["ready"])
        self.assertIn("A100", body["gpu"])

        r_nb = await self.client.get("/api/colab-tela/notebook")
        self.assertEqual(r_nb.status_code, 200)
        nb = json.loads(r_nb.text)
        self.assertEqual(nb["nbformat"], 4)
        worker_path = self.canvas_root / "tools" / "colab-tela" / "colab_tela_worker.py"
        expected_src = worker_path.read_text(encoding="utf-8")
        cell4_src = "".join(nb["cells"][4]["source"])
        self.assertTrue(cell4_src.startswith("%%writefile /content/colab_tela_worker.py\n"))
        embedded = cell4_src.split("\n", 1)[1]
        self.assertEqual(embedded, expected_src)
        ast.parse(embedded)

    async def test_submit_upload_refs_poll_download_without_local_gpu_lock(self):
        await self.client.put("/api/colab-tela/config", json={
            "server_url": self.server_url,
            "auth_token": self.token,
        })

        # Hold local GPU lock to prove remote Colab Pro NEVER waits on it!
        acquired = self.m.LOCAL_GPU_GENERATION_LOCK.acquire(blocking=False)
        self.assertTrue(acquired)
        try:
            r_sub = await self.client.post("/api/canvas-video", json={
                "provider_id": "colab-tela",
                "model": "tela-ref2va-int8",
                "prompt": "<Subject 1> walks in the rain.",
                "duration": 5,
                "aspect_ratio": "9:16",
                "async_task": True,
                "generate_audio": True,
                "idempotency_key": "idem_colab_001",
                "images": [
                    {"url": "/assets/output/人物_测试1.png", "name": "人物1", "role": "character"},
                    {"url": "/assets/output/场景_测试2.png", "name": "场景1", "role": "scene"},
                ],
                "tela_options": {
                    "megapixels": 0.9,
                    "size_tier": "custom",
                    "custom_size": "736x1280",
                    "export_size": "720x1280",
                    "steps": 8,
                    "ref_modifier": "match",
                },
            })
            self.assertEqual(r_sub.status_code, 200)
            task_id = r_sub.json()["task_id"]

            # Poll until succeeded
            final = None
            for _ in range(30):
                await asyncio.sleep(0.4)
                st = (await self.client.get(f"/api/canvas-video/colab-tela/{task_id}")).json()
                if st["status"] in ("succeeded", "failed", "cancelled"):
                    final = st
                    break
            self.assertIsNotNone(final)
            self.assertEqual(final["status"], "succeeded", final.get("error"))
            video_url = final["result"]["videos"][0]
            self.assertTrue(video_url.startswith("/assets/output/colab_tela_video_"))
            saved_mp4 = self.assets_out / Path(video_url).name
            self.assertEqual(saved_mp4.read_bytes(), FAKE_MP4)
        finally:
            self.m.LOCAL_GPU_GENERATION_LOCK.release()

        # Verify mock worker received payload + both uploaded reference images
        self.assertEqual(len(self.mock_state.received_jobs), 1)
        rec = next(iter(self.mock_state.received_jobs.values()))
        self.assertTrue(rec["has_payload"])
        self.assertEqual(rec["ref_count"], 2)
        self.assertIn(b"PNG-REF-ONE", rec["raw"])
        self.assertIn(b"PNG-REF-TWO", rec["raw"])

    async def test_cancel_forwards_to_remote_worker(self):
        await self.client.put("/api/colab-tela/config", json={
            "server_url": self.server_url,
            "auth_token": self.token,
        })
        self.mock_state.hold_event.clear()
        self.mock_state.in_progress_event.clear()
        try:
            r_sub = await self.client.post("/api/canvas-video", json={
                "provider_id": "colab-tela",
                "model": "tela-ref2va-int8",
                "prompt": "cancel me",
                "duration": 5,
                "aspect_ratio": "9:16",
                "async_task": True,
            })
            task_id = r_sub.json()["task_id"]
            # Wait briefly until remote job is submitted and running
            for _ in range(25):
                if self.mock_state.in_progress_event.is_set():
                    break
                await asyncio.sleep(0.25)
            r_cancel = await self.client.post(f"/api/canvas-video/colab-tela/{task_id}/cancel")
            self.assertEqual(r_cancel.status_code, 200)
            for _ in range(20):
                st = (await self.client.get(f"/api/canvas-video/colab-tela/{task_id}")).json()
                if st["status"] == "cancelled":
                    break
                await asyncio.sleep(0.25)
            self.assertEqual(st["status"], "cancelled")
            self.assertTrue(self.mock_state.cancelled_ids)
        finally:
            self.mock_state.hold_event.set()

    def test_auto_core_colab_tela_capabilities_and_preflight(self):
        ac_dir = str(self.canvas_root / "一键下沉-智能体3工作区")
        sys.path.insert(0, ac_dir)
        try:
            import auto_core
        finally:
            sys.path.pop(0)

        self.assertTrue(auto_core.is_colab_tela_video("video", {"providerKind": "api", "providerId": "colab-tela"}))
        self.assertTrue(auto_core.is_any_tela_video("video", {"providerKind": "colab-tela", "providerId": "colab-tela"}))
        self.assertFalse(auto_core.is_tela_video("video", {"providerKind": "api", "providerId": "colab-tela"}))

        engine = auto_core.GenerationEngine("test-owner")
        caps = engine.capabilities("video", "api", "colab-tela", "tela-ref2va-int8")
        self.assertEqual(caps["maxReferenceImages"], 8)
        self.assertTrue(caps["supportsAudio"])
        self.assertTrue(caps["credentialConfigured"])
        self.assertEqual(caps["costStatus"], "remote")

        pf = engine.preflight_items([{
            "purpose": "video",
            "prompt": "test shot",
            "route": {"providerKind": "api", "providerId": "colab-tela", "modelId": "tela-ref2va-int8"},
            "referenceImages": [{"order": 1, "versionId": "v1"}, {"order": 2, "versionId": "v1"}],
            "params": {"durationSec": 6, "audio": True},
        }])
        self.assertTrue(pf["items"][0]["ok"], pf)
        self.assertEqual(pf["blocked"], [], pf)

    def test_worker_helpers_vram_and_ref2va_args(self):
        w_dir = str(self.canvas_root / "tools" / "colab-tela")
        sys.path.insert(0, w_dir)
        try:
            import colab_tela_worker as w
        finally:
            sys.path.pop(0)

        self.assertEqual(w.resolve_vram_budget("auto", 24.0), "23347mb")
        self.assertEqual(w.resolve_vram_budget("auto", 40.0), "39731mb")
        self.assertEqual(w.resolve_vram_budget("80gb", 39.0), "39117mb")
        self.assertEqual(w.resolve_vram_budget("18000mb", 39.0), "18000mb")

        args = w.build_ref2va_render_args(
            tela_bin="/usr/local/bin/tela",
            models_dir="/content/models",
            prompt_file="/tmp/p.txt",
            raw_output="/tmp/out.mp4",
            width=736,
            height=1280,
            frames=124,
            seed=42,
            audio_mode="generate",
            ref_paths=["/tmp/r1.png", "/tmp/r2.png"],
            options={"steps": 8, "ref_modifier": "match", "lora": "turbo.safetensors", "lora_weight": "1.0", "lora_mode": "fold"},
            vram_budget="22000mb",
        )
        self.assertIn("--ref", args)
        self.assertIn("/tmp/r1.png:match", args)
        self.assertIn("/tmp/r2.png:match", args)
        self.assertNotIn("--fps", args)
        self.assertIn("--vram-budget", args)
        self.assertEqual(args[args.index("--vram-budget") + 1], "22000mb")
        self.assertEqual(args[args.index("--prompt") + 1], "@/tmp/p.txt")

    def test_release_runtime_mirrors_match(self):
        for rel in ("colab_tela_runner.py", os.path.join("一键下沉-智能体3工作区", "auto_core.py")):
            src = (self.canvas_root / rel).read_bytes()
            mirror = (self.canvas_root / "static" / "release-runtime" / rel).read_bytes()
            self.assertEqual(src, mirror, f"Mirror mismatch for {rel}")


if __name__ == "__main__":
    unittest.main()
