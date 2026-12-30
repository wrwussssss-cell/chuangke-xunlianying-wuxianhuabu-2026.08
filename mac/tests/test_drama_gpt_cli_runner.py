"""Exercise the same GPT Image 2 helper as Canvas, without any account or network calls."""
import asyncio
import os
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from PIL import Image


class DramaCliRunnerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        self.addCleanup(sys.path.pop, 0)
        import main
        self.app = main
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.provider = {"id": "codex", "name": "GPT CLI", "protocol": "codex",
                         "image_models": ["gpt-image-2"], "enabled": True}
        self.payload = main.OnlineImageRequest(
            codex_only=True, provider_id="codex", model="gpt-image-2", prompt="雾中的楼梯",
            size="720x1280", aspect_ratio="9:16", resolution="1k", quality="high")
        for stub in (
            patch.dict(os.environ, {"OPENAI_API_KEY": "invalid-for-testing"}),
            patch.object(main, "load_api_providers", return_value=[self.provider]),
            patch.object(main, "OUTPUT_OUTPUT_DIR", str(self.root)),
            patch.object(main, "gpt_image_2_skill_executable", return_value="mock-helper"),
            patch.object(main, "gpt_image_2_skill_auth_file", return_value="mock-auth.json"),
            patch.object(main, "gpt_image_2_skill_auth_json", return_value={"access_token": "stub"}),
            patch.object(main, "provider_env_key_value", side_effect=AssertionError("must not read API keys")),
            patch.object(main, "get_api_provider", side_effect=AssertionError("must not fallback to primary")),
            patch.object(main, "save_to_history"),
            patch.object(main, "codex_image_main_model", return_value="gpt-6.3-astra"),
            patch.object(main, "GLOBAL_LOOP", None),
        ):
            stub.start()
            self.addCleanup(stub.stop)

    @staticmethod
    def process(code=0, message=b"{}"):
        return SimpleNamespace(returncode=code, communicate=AsyncMock(return_value=(message, b"")))

    async def test_existing_helper_and_canvas_storage_with_and_without_reference(self):
        ref = self.root / "ref.png"
        Image.new("RGB", (11, 12), "green").save(ref)
        for editing in (False, True):
            self.payload.reference_images = [self.app.AIReference(
                url="/api/storage-files/generated/ref.png", kind="image")] if editing else []

            request_files = []
            async def helper(*cmd, **kwargs):
                self.assertEqual(cmd[0], "mock-helper")
                self.assertEqual(cmd[cmd.index("--provider")+1], "codex")
                self.assertEqual(cmd[cmd.index("--auth-file")+1], "mock-auth.json")
                self.assertNotIn("--api-key", cmd)
                self.assertEqual(cmd[cmd.index("request")+1], "create")
                self.assertIn("--expect-image", cmd)
                self.assertIn("--json-events", cmd)
                self.assertNotIn("OPENAI_API_KEY", kwargs["env"])
                self.assertNotIn(self.payload.prompt, cmd)
                f = Path(cmd[cmd.index("--body-file")+1])
                request_files.append(f)
                body = json.loads(f.read_text("utf8"))
                tool = body["tools"][0]
                self.assertEqual(body["model"], "gpt-6.3-astra")
                self.assertEqual(tool["model"], "gpt-image-2.6-sunburst")
                self.assertEqual(tool["action"], "edit" if editing else "generate")
                content = body["input"][0]["content"]
                self.assertEqual(len(content), 2 if editing else 1)
                if editing:
                    self.assertTrue(content[0]["image_url"].startswith("data:image/png;base64,"))
                self.assertIn("9:16", content[-1]["text"])
                self.assertNotIn("central 80%", content[-1]["text"])
                self.assertNotIn("Use size 720x1280", content[-1]["text"])
                self.assertEqual(tool["size"], "720x1280")
                self.assertEqual(tool["quality"], "high")
                self.assertEqual(tool["background"], "opaque")
                dest = Path(cmd[cmd.index("--out-image")+1])
                self.assertEqual(dest.parent, self.root)
                Image.new("RGB", (36, 64), "red").save(dest)
                return self.process(message=json.dumps({"path": str(ref)}).encode())

            with patch.object(asyncio, "create_subprocess_exec", side_effect=helper) as launch:
                result = await self.app.build_online_image_result(self.payload)
            launch.assert_awaited_once()
            self.assertFalse(request_files[0].exists())
            self.assertEqual(result["gpt_cli"]["model_status"], "requested")
            self.assertEqual(result["gpt_cli"]["source_size"], "36x64")
            self.assertEqual(result["gpt_cli"]["final_size"], "720x1280")
            self.assertEqual(result["gpt_cli"], result["image_items"][0]["gpt_cli"])
            self.assertEqual(result["gpt_cli"], self.app.save_to_history.call_args.args[0]["gpt_cli"])
            self.assertEqual(result["provider_id"], "codex")
            self.assertEqual(result["model"], "gpt-image-2")
            self.assertEqual(len(result["images"]), 1)
            with Image.open(self.app.output_file_from_url(result["images"][0])) as pic:
                self.assertEqual(pic.size, (720, 1280))
                self.assertEqual(pic.getpixel((100, 100)), (255, 0, 0))
        self.assertEqual(self.app.save_to_history.call_count, 2)

    async def test_overlapping_helpers_keep_their_own_body_and_output(self):
        paths = {}
        ready = asyncio.Event()
        release = asyncio.Event()

        async def helper(*cmd, **kwargs):
            source = Path(cmd[cmd.index("--body-file") + 1])
            dest = Path(cmd[cmd.index("--out-image") + 1])
            self.assertEqual(Path(kwargs["cwd"]), source.parent)
            body = json.loads(source.read_text("utf8"))
            color = body["input"][0]["content"][-1]["text"].splitlines()[0]
            paths[color] = (source, dest)
            if color == "red":
                ready.set()
                await release.wait()
                self.assertEqual(json.loads(source.read_text("utf8")), body)
            Image.new("RGB", (36, 64), color).save(dest)
            return self.process()

        async def render(color):
            return await self.app.build_online_image_result(self.payload.model_copy(update={"prompt": color}))

        with patch.object(asyncio, "create_subprocess_exec", side_effect=helper):
            first = asyncio.create_task(render("red"))
            try:
                await asyncio.wait_for(ready.wait(), timeout=3)
                second_result = await render("blue")
                self.assertTrue(paths["red"][0].exists())
                self.assertFalse(paths["blue"][0].exists())
            finally:
                release.set()
                first_result = await first

        self.assertNotEqual(paths["red"][0].parent, paths["blue"][0].parent)
        self.assertNotEqual(paths["red"][1], paths["blue"][1])
        self.assertFalse(paths["red"][0].exists())
        for result, pixel in ((first_result, (255, 0, 0)), (second_result, (0, 0, 255))):
            with Image.open(self.app.output_file_from_url(result["images"][0])) as pic:
                self.assertEqual(pic.getpixel((100, 100)), pixel)

    async def test_login_and_quota_errors_never_retry_with_an_api_key(self):
        for reason, expected in [(b"401 unauthorized", 401), (b"quota exceeded", 429), (b"error", 502)]:
            with patch.object(asyncio, "create_subprocess_exec",
                              return_value=self.process(1, reason + b" private-diagnostic")) as launch:
                with self.assertRaises(HTTPException) as failure:
                    await self.app.build_online_image_result(self.payload)
            self.assertEqual(failure.exception.status_code, expected)
            self.assertNotIn("private-diagnostic", failure.exception.detail)
            launch.assert_awaited_once()
        self.app.save_to_history.assert_not_called()

    async def test_no_login_no_helper_execution(self):
        with patch.object(self.app, "gpt_image_2_skill_auth_json", return_value={}), \
                patch.object(asyncio, "create_subprocess_exec") as launch:
            with self.assertRaises(HTTPException):
                await self.app.generate_codex_provider_image("fog", "720x1280", "gpt-image-2", codex_only=True)
        launch.assert_not_called()

    async def test_missing_assigned_output_never_uses_another_file(self):
        other = self.root / "other.png"
        Image.new("RGB", (10, 10)).save(other)
        with patch.object(asyncio, "create_subprocess_exec",
                          return_value=self.process(message=json.dumps({"path": str(other)}).encode())):
            with self.assertRaises(HTTPException) as failure:
                await self.app.build_online_image_result(self.payload)
        self.assertEqual(failure.exception.status_code, 502)
        self.app.save_to_history.assert_not_called()

    def test_all_nine_sizes_ignore_resolution_words_in_prompt(self):
        for ratio, sizes in self.app.DRAMA_GPT_CLI_SIZES.items():
            for size in sizes:
                body = self.app.codex_image_body("4K, 2K, 1K, 1024 landscape", size, "gpt-image-2", [])
                sent = body["tools"][0]["size"]
                w, h = self.app.parse_size_pair(sent)
                a, b = [int(x) for x in ratio.split(":")]
                self.assertEqual(w*b, h*a)
                self.assertEqual((w%16, h%16), (0, 0))
                self.assertLessEqual(w*h, self.app.GPT_IMAGE2_MAX_PIXELS)
                self.assertLessEqual(max(w, h), 3840)
                if size != "4096x4096":
                    self.assertEqual(sent, size)
                else:
                    self.assertGreater(w, 2048)

    def test_only_output_item_confirms_model(self):
        body = self.app.codex_image_body("test", "1152x2048", "gpt-image-2", [])
        response = {"model": "gpt-6.3-astra", "tools": [dict(body["tools"][0])]}
        item = {"type": "image_generation_call", "quality": "medium"}
        def receipt():
            event = {"kind": "sse", "type": "response.completed",
                     "data": {"response": dict(response, output=[item])}}
            return self.app.codex_image_metadata(json.dumps(event).encode(), body, "gpt-image-2.6-sunburst")
        self.assertEqual(receipt()["model_status"], "requested")
        response["tools"][0].update(model="gpt-image-2-codex", quality="auto")
        self.assertEqual(receipt()["model_status"], "auto")
        self.assertEqual(receipt()["tool_model"], "gpt-image-2-codex")
        self.assertEqual(receipt()["actual_model"], "")
        self.assertEqual(receipt()["source_quality"], "medium")
        item["model"] = "gpt-image-2.6-flare"
        self.assertEqual(receipt()["model_status"], "confirmed")
        self.assertEqual(receipt()["actual_model"], "gpt-image-2.6-flare")

    async def test_explicit_tool_model_rejection_only_retries_with_same_login(self):
        requests = []
        async def helper(*cmd, **kwargs):
            self.assertEqual(cmd[cmd.index("--provider")+1], "codex")
            self.assertNotIn("--api-key", cmd)
            body = json.loads(Path(cmd[cmd.index("--body-file")+1]).read_text("utf8"))
            requests.append(body)
            if len(requests) == 1:
                return self.process(1, json.dumps({"error": {"message":"HTTP 400",
                    "detail":"Unknown parameter: tools[0].model"}}).encode())
            dest = Path(cmd[cmd.index("--out-image")+1])
            Image.new("RGB", (720, 1280)).save(dest)
            return self.process()
        with patch.object(asyncio, "create_subprocess_exec", side_effect=helper):
            result = await self.app.build_online_image_result(self.payload)
        self.assertEqual(len(requests), 2)
        self.assertEqual(requests[0]["tools"][0].pop("model"), "gpt-image-2.6-sunburst")
        self.assertEqual(requests[0], requests[1])
        self.assertEqual(result["gpt_cli"]["model_status"], "auto")
        self.assertEqual(result["gpt_cli"]["actual_model"], "")

    async def test_normal_gpt_cli_platform_also_uses_login_only(self):
        self.payload.codex_only = False
        with patch.object(asyncio, "create_subprocess_exec", return_value=self.process(1, b"401 unauthorized")) as run:
            with self.assertRaises(HTTPException) as failure:
                await self.app.build_online_image_result(self.payload)
        self.assertEqual(failure.exception.status_code, 401)
        self.assertEqual(run.await_args.args[run.await_args.args.index("--provider")+1], "codex")
        self.assertNotIn("--api-key", run.await_args.args)
        run.assert_awaited_once()

    async def test_native_higher_res_same_ratio_is_preserved_and_rgba_flattened_for_opaque(self):
        payload_169 = self.app.OnlineImageRequest(
            codex_only=True, provider_id="codex", model="gpt-image-2", prompt="纯白色背景，3D次世代动漫渲染",
            size="1280x720", aspect_ratio="16:9", resolution="1k", quality="high")

        async def helper(*cmd, **kwargs):
            body = json.loads(Path(cmd[cmd.index("--body-file") + 1]).read_text("utf8"))
            self.assertEqual(body["tools"][0]["background"], "opaque")
            self.assertNotIn("central 80%", body["input"][0]["content"][-1]["text"])
            dest = Path(cmd[cmd.index("--out-image") + 1])
            # Simulate GPT CLI returning native 1672x941 RGBA with transparent corners
            img = Image.new("RGBA", (1672, 941), (0, 0, 0, 0))
            img.putpixel((800, 450), (120, 60, 40, 255))
            img.save(dest)
            return self.process()

        with patch.object(asyncio, "create_subprocess_exec", side_effect=helper):
            result = await self.app.build_online_image_result(payload_169)

        self.assertEqual(result["gpt_cli"]["source_size"], "1672x941")
        self.assertEqual(result["gpt_cli"]["final_size"], "1672x941")
        saved = self.app.output_file_from_url(result["images"][0])
        self.assertNotIn("_upscaled_", saved)
        with Image.open(saved) as pic:
            self.assertEqual(pic.size, (1672, 941))
            self.assertEqual(pic.mode, "RGB")
            self.assertEqual(pic.getpixel((5, 5)), (255, 255, 255))
            self.assertEqual(pic.getpixel((800, 450)), (120, 60, 40))

    def test_explicit_transparent_prompt_sets_transparent_background(self):
        body = self.app.codex_image_body("16:9横版透明PNG人物群像设定图，背景完全透明", "1280x720", "gpt-image-2", [])
        self.assertEqual(body["tools"][0]["background"], "transparent")
        self.assertIn('background="transparent"', body["instructions"])
