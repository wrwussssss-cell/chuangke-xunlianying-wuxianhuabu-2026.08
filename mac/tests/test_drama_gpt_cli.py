"""Offline checks for the Codex-only mode of the canvas image task API."""
import asyncio
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import httpx
from fastapi import FastAPI, HTTPException


class DramaGptCliTests(unittest.IsolatedAsyncioTestCase):
    submit = "/api/canvas-image-tasks"
    status = "/api/codex/status"
    tasks = "/api/canvas-image-tasks/"
    origin = "http://localhost:43000"

    def setUp(self):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        self.addCleanup(sys.path.pop, 0)
        import main

        self.main = main
        self.owner = main.AUTH_USER_CONTEXT
        self.body = {
            "provider_id": "codex", "model": "gpt-image-2", "codex_only": True,
            "prompt": "清晨的街道", "size": "1280x720", "aspect_ratio": "16:9",
            "resolution": "1k", "n": 1, "reference_images": [],
        }
        self.provider = {"id": "codex", "name": "OpenAI CLI", "protocol": "codex",
                         "enabled": True, "image_models": ["gpt-image-2"]}
        self.providers = Mock(return_value=[self.provider])
        self.helper = Mock(return_value="mock-gpt-image-2")
        self.login = Mock(return_value="test-session-only")
        self.build = main.build_online_image_result
        self.generate = AsyncMock(return_value={"images": ["/api/storage-files/generated/street.png"]})
        for name, value in (("CANVAS_TASKS", {}),
                            ("load_api_providers", self.providers),
                            ("codex_cli_executable", Mock(return_value="mock-codex")),
                            ("gpt_image_2_skill_executable", self.helper),
                            ("gpt_image_2_skill_auth_file", Mock(return_value="mock-auth.json")),
                            ("gpt_image_2_skill_auth_json", Mock(return_value={})),
                            ("gpt_image_2_skill_access_token", self.login),
                            ("build_online_image_result", self.generate)):
            override = patch.object(main, name, value)
            override.start()
            self.addCleanup(override.stop)
        version = SimpleNamespace(returncode=0, communicate=AsyncMock(return_value=(b"codex mock", b"")))
        binary = patch.object(asyncio, "create_subprocess_exec", new=AsyncMock(return_value=version))
        binary.start()
        self.addCleanup(binary.stop)
        # The requested provider must not fall back to a default API platform or key.
        for name in ("get_api_provider", "provider_env_key_value", "generate_codex_provider_image", "save_to_history"):
            guard = patch.object(main, name, side_effect=AssertionError("unexpected call to " + name))
            forbidden = guard.start()
            self.addCleanup(guard.stop)
            self.addCleanup(forbidden.assert_not_called)

        self.app = FastAPI()
        paths = {self.submit, self.status, self.tasks + "{task_id}", "/api/online-image"}
        self.app.router.routes.extend(r for r in main.app.routes if r.path in paths)
        self.client = self.make_client()

    def make_client(self, host="127.0.0.1"):
        transport = httpx.ASGITransport(app=self.app, client=(host, 19000))
        client = httpx.AsyncClient(transport=transport, base_url=self.origin)
        self.addAsyncCleanup(client.aclose)
        return client

    async def enqueue(self, **changes):
        response = await self.client.post(self.submit, headers={"Origin": self.origin},
                                          json={**self.body, **changes})
        self.assertIn(response.status_code, (200, 202), response.text)
        return response.json()["task_id"]

    async def finished(self, task_id):
        for _ in range(100):
            response = await self.client.get(self.tasks + task_id)
            self.assertEqual(response.status_code, 200, response.text)
            task = response.json()
            if task["status"] in ("succeeded", "failed"):
                return task
            await asyncio.sleep(0.005)
        self.fail("mocked CLI task did not finish")

    async def test_status_and_local_image_task(self):
        response = await self.client.get(self.status)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIs(response.json()["image_login_available"], True)
        self.assertNotIn(self.login.return_value, response.text)
        task = await self.finished(await self.enqueue())
        self.assertEqual(task["status"], "succeeded", task.get("error"))
        self.assertEqual(task["result"]["images"], self.generate.return_value["images"])
        self.generate.assert_awaited_once()
        payload = self.generate.await_args.args[0]
        for key in ("prompt", "size", "provider_id", "model", "aspect_ratio", "codex_only"):
            self.assertEqual(getattr(payload, key), self.body[key])

    async def test_only_local_same_origin_can_submit(self):
        for origin in ("", "http://localhost:3001", "https://example.com"):
            with self.subTest(origin=origin):
                headers = {"Origin": origin} if origin else {}
                res = await self.client.post(self.submit, headers=headers, json=self.body)
                self.assertEqual(res.status_code, 403)
        other = "http://example.com:43000"
        res = await self.client.post(other + self.submit, headers={"Origin": other}, json=self.body)
        self.assertEqual(res.status_code, 403)
        remote = self.make_client("192.0.2.1")
        res = await remote.post(self.submit, headers={"Origin": self.origin}, json=self.body)
        self.assertEqual(res.status_code, 403)
        self.generate.assert_not_called()

    async def test_loopback_address_with_matching_origin(self):
        origin = "http://127.0.0.1:43000"
        res = await self.client.post(origin + self.submit, headers={"Origin": origin}, json=self.body)
        self.assertIn(res.status_code, (200, 202), res.text)
        self.assertEqual((await self.finished(res.json()["task_id"]))["status"], "succeeded")

    async def test_cli_uses_configured_provider_id_not_a_hardcoded_alias(self):
        self.provider["id"] = "my-openai-cli"
        task = await self.finished(await self.enqueue(provider_id=self.provider["id"]))
        self.assertEqual(task["status"], "succeeded")
        self.assertEqual(self.generate.await_args.args[0].provider_id, self.provider["id"])

    async def test_ordinary_image_api_does_not_require_cli_login(self):
        self.helper.return_value = self.login.return_value = ""
        payload = {"provider_id": "normal-api", "model": "gpt-image-2", "prompt": "街道"}
        res = await self.client.post(self.submit, json=payload)
        self.assertIn(res.status_code, (200, 202), res.text)
        task = await self.finished(res.json()["task_id"])
        self.assertEqual(task["status"], "succeeded")
        self.assertFalse(self.generate.await_args.args[0].codex_only)
        self.helper.assert_not_called()

    async def test_only_submitter_can_read_cli_task(self):
        original = self.owner.set("test-owner")
        try:
            task_id = await self.enqueue()
            task = await self.finished(task_id)
            self.assertNotIn("_owner", task)
            self.owner.set("other-user")
            self.assertEqual((await self.client.get(self.tasks + task_id)).status_code, 404)
        finally:
            self.owner.reset(original)

    async def test_provider_must_be_present_enabled_and_support_codex_and_model(self):
        for change in ({"enabled": False}, {"protocol": "openai"}, {"image_models": ["unrelated"]}):
            with self.subTest(change=change), patch.dict(self.provider, change):
                res = await self.client.post(self.submit, json=self.body, headers={"Origin": self.origin})
                self.assertTrue(400 <= res.status_code < 500, res.text)
                self.assertNotIn("task_id", res.json())
        self.generate.assert_not_called()

    async def test_rechecks_provider_before_generation_when_settings_change(self):
        payload = self.main.OnlineImageRequest(**self.body)
        self.providers.return_value = []
        with self.assertRaises(HTTPException) as error:
            await self.build(payload)
        self.assertTrue(400 <= error.exception.status_code < 500)

    async def test_only_the_canvas_queue_accepts_codex_only_requests(self):
        res = await self.client.post("/api/online-image", json=self.body, headers={"Origin": self.origin})
        self.assertEqual(res.status_code, 422)
        self.generate.assert_not_called()

    async def test_builder_keeps_login_only_flag_and_existing_local_image_url(self):
        url = "/api/storage-files/generated/test-cli.png"
        payload = self.main.OnlineImageRequest(**self.body)
        render = AsyncMock(return_value=({"type": "url", "value": url}, {}))
        with patch.object(self.main, "GLOBAL_LOOP", None), \
                patch.object(self.main, "generate_codex_provider_image", render), \
                patch.object(self.main, "image_output_meta", return_value={"url": url}), \
                patch.object(self.main, "save_to_history", new=Mock()) as history:
            result = await self.build(payload)
        render.assert_awaited_once_with(payload.prompt, payload.size, payload.model, [], self.provider,
                                        codex_only=True)
        self.assertEqual(result["images"], [url])
        self.assertEqual(result["provider_id"], self.provider["id"])
        history.assert_called_once_with(result)

    async def test_invalid_route_parameters_and_non_canvas_references(self):
        bad = [{"n": 0}, {"n": 2}, {"model": "other"}, {"provider_id": "other"},
               {"size": "65536x65536"}, {"size": "not-a-size"}, {"resolution": "2k"},
               {"aspect_ratio": "9:16"}, {"operation": "upscale"}, {"prompt": " "}]
        for url in (r"C:\private\ref.png", "file:///private/ref.png", "https://example.com/ref.png"):
            bad.append({"reference_images": [{"url": url, "kind": "image"}]})
        for changes in bad:
            with self.subTest(changes=changes):
                res = await self.client.post(self.submit, headers={"Origin": self.origin},
                                             json={**self.body, **changes})
                self.assertTrue(400 <= res.status_code < 500, res.text)
                self.assertNotIn("task_id", res.json())
        self.generate.assert_not_called()

    async def test_missing_helper_or_signed_out_cli_is_not_submitted(self):
        for helper, login in (("", "test-session-only"), ("mock-gpt-image-2", "")):
            with self.subTest(helper=bool(helper), logged_in=bool(login)):
                self.helper.return_value = helper
                self.login.return_value = login
                res = await self.client.post(self.submit, headers={"Origin": self.origin}, json=self.body)
                self.assertTrue(400 <= res.status_code < 500, res.text)
                self.assertNotIn("task_id", res.json())
        self.assertFalse((await self.client.get(self.status)).json()["image_login_available"])
        self.generate.assert_not_called()

    async def test_five_cli_slots_queue_sixth_and_release_on_quota_error(self):
        started = [asyncio.Event() for _ in range(6)]
        release = [asyncio.Event() for _ in range(6)]

        async def generate(payload):
            if not payload.codex_only:
                return {"images": ["/assets/output/api.png"]}
            index = int(payload.prompt)
            started[index].set()
            await release[index].wait()
            if index == 4:
                raise HTTPException(429, "模拟限流")
            return {"images": [f"/assets/output/{index}.png"]}

        self.generate.side_effect = generate
        tasks = [await self.enqueue(prompt=str(i)) for i in range(6)]
        try:
            await asyncio.wait_for(asyncio.gather(*(event.wait() for event in started[:5])), timeout=2)
            self.assertEqual(len(set(tasks)), 6)
            self.assertEqual(self.generate.await_count, 5)
            for i, task_id in enumerate(tasks):
                state = (await self.client.get(self.tasks + task_id)).json()
                self.assertEqual(state["status"], "running" if i < 5 else "queued")
            api = await self.finished(await self.enqueue(codex_only=False, provider_id="normal-api"))
            self.assertEqual(api["result"]["images"], ["/assets/output/api.png"])
            self.assertFalse(started[5].is_set())

            release[4].set()
            failed = await self.finished(tasks[4])
            self.assertEqual((failed["status"], failed["status_code"]), ("failed", 429))
            await asyncio.wait_for(started[5].wait(), timeout=2)
            for i in (5, 3, 2, 1, 0):
                release[i].set()
                result = await self.finished(tasks[i])
                self.assertEqual(result["id"], tasks[i])
                self.assertEqual(result["status"], "succeeded")
                self.assertEqual(result["result"]["images"], [f"/assets/output/{i}.png"])
            self.assertEqual(self.generate.await_count, 7)  # six CLI jobs, one API, no retry
        finally:
            for event in release:
                event.set()
