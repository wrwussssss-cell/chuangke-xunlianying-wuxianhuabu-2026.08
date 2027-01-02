"""Offline ASGI tests. All sessions, receipts, generated responses and routes are temporary."""
import asyncio
import json
import os
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx


class StudioConfigTests(unittest.IsolatedAsyncioTestCase):
    config_path = "/api/drama/studio-config"
    task_path = "/api/canvas-image-tasks"
    origin = "http://localhost:43000"

    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        self.addCleanup(sys.path.pop, 0)
        with patch.dict(os.environ, INFINITE_CANVAS_RUNTIME_DIR=temp.name):
            import main
            import drama_integration
        self.main = main
        self.projects = drama_integration.projects
        self.data = Path(temp.name) / "data"
        self.image = "/api/storage-files/generated/a.png"
        self.private = uuid.uuid4().hex
        self.generate = AsyncMock(return_value={"images": [self.image], "internal": self.private})
        for cm in (patch.multiple(main, DATA_DIR=str(self.data), CANVAS_TASKS={},
                                  build_online_image_result=self.generate, GLOBAL_LOOP=None),
                   patch.object(main, "_drama_cli_provider", return_value={}),
                   patch.object(self.projects, "DATA_DIR", str(self.data / "drama-projects"))):
            cm.start()
            self.addCleanup(cm.stop)
        self.sessions = [httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url=self.origin)
                         for _ in range(3)]
        for client in self.sessions:
            self.addAsyncCleanup(client.aclose)
        self.a, self.b, self.guest = self.sessions
        users = {}
        for identity, client in (("alpha", self.a), ("beta", self.b)):
            generated = uuid.uuid4().hex
            salt, digest = main.password_hash(generated)
            users[identity] = {"salt": salt, "password_hash": digest}
            main.save_auth_users(users)
            response = await client.post("/api/auth/login", json={"password": generated})
            self.assertEqual(response.status_code, 200)
        self.image_route = {"providerKind": "gpt-image", "providerId": "codex", "modelId": "gpt-image-2",
                            "codexOnly": True, "quality": "high", "resolution": "1k"}
        self.video_route = {"providerKind": "api", "providerId": "chenyu", "modelId": "wf_example"}
        self.path = self.data / "drama-projects" / self.projects.owner_key("alpha") / "studio_config.json"
        self.key = uuid.uuid4().hex
        self.body = {"idempotency_key": self.key, "provider_id": "codex", "model": "gpt-image-2",
                     "prompt": self.private, "codex_only": True}

    async def test_real_password_sessions_are_isolated_and_routes_are_not_projects(self):
        payload = {"routes": {"image": self.image_route, "gptCliConcurrency": 3}}
        for method in ("GET", "PUT"):
            response = await self.guest.request(method, self.config_path, json=payload,
                                                headers={"X-Account": "alpha"})
            self.assertEqual(response.status_code, 401)
        self.assertFalse(self.path.exists())
        created = await self.a.put(self.config_path, json={**payload, "ifEmpty": True})
        self.assertTrue(created.json()["data"]["saved"])
        self.assertEqual(json.loads(self.path.read_text(encoding="utf8")), payload)
        stale = await self.b.put(self.config_path, json={**payload, "expectedOwner": "alpha"})
        self.assertEqual(stale.status_code, 409)
        self.assertEqual((await self.b.get(self.config_path)).json()["data"]["routes"], {})
        second = {"routes": {"video": self.video_route}}
        self.assertFalse((await self.a.put(self.config_path, json={**second, "ifEmpty": True})).json()["data"]["saved"])
        await asyncio.gather(self.a.put(self.config_path, json=second),
                             self.a.put(self.config_path, json={"routes": {"storyboard": self.image_route}}))
        expected = {**payload["routes"], "video": self.video_route, "storyboard": self.image_route}
        stale = {"routes": {"image": self.image_route, "video": {**self.video_route, "modelId": "old"}},
                 "changedKind": "image"}
        self.assertEqual((await self.a.put(self.config_path, json=stale)).json()["data"]["routes"], expected)
        self.assertEqual((await self.a.get(self.config_path)).json()["data"]["routes"], expected)
        self.assertEqual((await self.a.get("/api/drama/studio-projects")).json()["data"]["projects"], [])
        self.assertEqual(self.projects.list_project_files(str(self.path.parent)), [])

    async def test_only_route_fields_persist_and_atomic_writes_fail_closed(self):
        sub = {"providerKind": "comfyui", "name": "角色/定妆.json",
               "bind": {"prompt": "f_prompt", "password": self.private}, "outputNode": "45",
               "turnaroundSingleStage": True, "headers": {"Authorization": self.private}}
        image = {"providerKind": "comfyui", "name": "__drama_auto_3way__", "mode": "drama-auto-3way",
                 "routes": dict.fromkeys(("sceneProp", "characterLive", "character3d"), sub)}
        options = {"megapixels": 0.8, "audio": "generate", "steps": 12, "lora": "demo.safetensors"}
        video = {"providerKind": "colab-tela", "providerId": "colab-tela", "modelId": "tela-ref2va-int8",
                 "telaOptions": {**options, "auth_token": self.private, "server_url": self.private,
                                 "sampler": "https://invalid.test/?token=" + self.private}}
        packet = {"routes": {"image": image, "video": video, "api_key": self.private,
                             "storyboard": {**self.image_route, "apiKey": self.private}}}
        written = await self.a.put(self.config_path, json=packet)
        self.assertEqual(written.status_code, 200)
        self.assertNotIn(self.private, written.text)
        stored = self.path.read_bytes()
        self.assertNotIn(self.private.encode(), stored)
        routes = written.json()["data"]["routes"]
        self.assertEqual(routes["video"]["telaOptions"], options)
        self.assertEqual(routes["image"]["routes"]["characterLive"]["bind"], {"prompt": "f_prompt"})
        self.assertEqual((await self.a.get(self.config_path)).json()["data"]["routes"], routes)
        for bad in ({}, {"video": {}}, {"image": {"providerKind": "api", "providerId": "x", "modelId": "sk-" + self.private}}):
            response = await self.a.put(self.config_path, json={"routes": bad})
            self.assertEqual(response.status_code, 422)
            self.assertNotIn(self.private, response.text)
        with patch.object(self.projects.os, "replace", side_effect=OSError("disk")):
            response = await self.a.put(self.config_path, json={"routes": {"video": self.video_route}})
            self.assertEqual(response.status_code, 500)
        self.assertEqual(self.path.read_bytes(), stored)
        self.assertFalse(list(self.path.parent.glob("*.tmp")))
        self.path.write_bytes(b"{")
        self.assertEqual((await self.a.put(self.config_path, json=packet)).status_code, 500)
        self.assertEqual(self.path.read_bytes(), b"{")

    async def test_password_and_origin_still_required(self):
        self.assertEqual((await self.guest.post(self.task_path, json=self.body)).status_code, 401)
        self.assertEqual((await self.a.post(self.task_path, json=self.body)).status_code, 403)
        self.generate.assert_not_called()

    async def submit(self, client, **changes):
        response = await client.post(self.task_path, json={**self.body, **changes},
                                     headers={"Origin": self.origin})
        self.assertNotIn(self.private, response.text)
        return response

    async def test_task_key_prevents_double_dispatch_in_flight_and_after_restart(self):
        wait = asyncio.Event()
        async def stalled(payload):
            await wait.wait()
            return {"images": [self.image], "raw": self.private}
        self.generate.side_effect = stalled
        responses = await asyncio.gather(*(self.submit(self.a) for _ in range(4)))
        ids = {r.json()["task_id"] for r in responses}
        self.assertEqual(len(ids), 1)
        self.assertEqual(sum(bool(r.json().get("replayed")) for r in responses), 3)
        task_id = ids.pop()
        by_key = self.task_path + "/by-key/" + self.key
        by_id = self.task_path + "/" + task_id
        self.assertEqual((await self.a.get(by_key)).json()["id"], task_id)
        self.assertEqual((await self.b.get(by_id)).status_code, 404)
        self.assertEqual((await self.b.get(by_key)).status_code, 404)
        self.assertEqual((await self.b.get("/api/canvas-comfy-tasks/" + task_id)).status_code, 404)
        with patch.object(self.main, "CANVAS_TASKS", {}):
            recovered = (await self.a.get(by_id)).json()
            self.assertTrue(recovered["needs_recovery"])
            self.assertEqual((await self.submit(self.a)).json()["status"], "unknown")
        wait.set()
        for _ in range(40):
            result = await self.a.get(by_key)
            if result.json()["status"] == "succeeded":
                break
            await asyncio.sleep(.005)
        self.assertEqual(result.json()["result"]["images"], [self.image])
        self.assertNotIn(self.private, result.text)
        receipts = list((self.data / "canvas-image-receipts").rglob("*.json"))
        self.assertEqual(len(receipts), 1)
        self.assertNotIn(self.private, receipts[0].read_text(encoding="utf8"))
        self.main.CANVAS_TASKS.clear()
        self.assertEqual((await self.a.get(by_id)).json(), result.json())
        self.assertEqual((await self.a.get(by_key)).json(), result.json())
        self.assertEqual((await self.b.get(by_id)).status_code, 404)
        self.assertEqual((await self.submit(self.a)).json()["task_id"], task_id)
        receipts[0].write_bytes(b"{")
        self.assertEqual((await self.submit(self.a)).status_code, 409)
        self.assertEqual(self.generate.await_count, 1)
        self.assertNotEqual((await self.submit(self.b)).json()["task_id"], task_id)
        self.assertEqual(self.generate.await_count, 2)

    async def test_failed_dispatch_is_not_replayed_or_exposed(self):
        self.generate.side_effect = RuntimeError(self.private)
        response = await self.submit(self.a)
        by_id = self.task_path + "/" + response.json()["task_id"]
        for _ in range(40):
            result = await self.a.get(by_id)
            if result.json()["status"] == "failed":
                break
            await asyncio.sleep(.005)
        self.assertEqual(result.json()["status"], "failed")
        self.assertNotIn(self.private, result.text)
        self.main.CANVAS_TASKS.clear()
        self.assertEqual((await self.a.get(by_id)).json(), result.json())
        self.assertTrue((await self.submit(self.a)).json()["replayed"])
        self.assertEqual(self.generate.await_count, 1)


if __name__ == "__main__":
    unittest.main()
