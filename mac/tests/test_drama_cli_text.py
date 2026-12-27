"""Verify drama-only Codex selection and its subprocess contract without a login or network."""
import asyncio
import base64
import json
from io import BytesIO
from pathlib import Path
import sys
import unittest
from unittest.mock import AsyncMock, Mock, patch


class DramaCliText(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        self.addCleanup(sys.path.pop, 0)
        import main
        self.m = main
        self.providers = [{"id": "primary", "protocol": "openai", "enabled": True}]
        self.cli = {"id": "media", "protocol": "codex", "chat_models": ["gpt-a"]}
        self.process = Mock(returncode=0, wait=AsyncMock())
        self.stdin = []
        self.answer = '{"title":"窗台"}'

        async def launch(*args, **kwargs):
            self.args = args
            self.cwd = Path(kwargs["cwd"])
            if "--image" in args:
                image = Path(args[args.index("--image")+1])
                self.assertEqual(image.parent, self.cwd)
                with main.Image.open(image) as im:
                    self.assertEqual(im.size, (4, 5))
            if self.answer:
                Path(args[args.index("--output-last-message")+1]).write_text(self.answer, "utf-8")
            return self.process

        async def communicate(input):
            self.stdin.append(input.decode("utf-8"))
            return b"diagnostics", b"private script data"

        self.process.communicate = AsyncMock(side_effect=communicate)
        self.launch = AsyncMock(side_effect=launch)
        for ctx in (
            patch.object(main, "codex_cli_executable", return_value="fake-codex"),
            patch.object(main, "codex_listed_models", return_value=("gpt-b",)),
            patch.object(main, "load_api_providers", return_value=self.providers),
            patch.object(main, "public_api_providers", return_value=self.providers),
            patch.object(main, "provider_revision", return_value="unchanged"),
            patch.object(main, "get_api_provider", side_effect=AssertionError("unexpected fallback")),
            patch.object(main.asyncio, "create_subprocess_exec", self.launch),
        ):
            ctx.start()
            self.addCleanup(ctx.stop)

    async def run_text(self, provider="codex", model="codex-default", message="本段", **kwargs):
        return await self.m.canvas_llm(self.m.CanvasLLMRequest(
            provider=provider, model=model, message=message, structured_plan=True, drama_codex=True, **kwargs))

    async def test_fresh_install_exposes_optional_cli_but_does_not_insert_a_platform(self):
        response = json.loads((await self.m.api_providers()).body)
        self.assertTrue(response["drama_codex_available"])
        self.assertEqual(response["drama_codex_models"], ["gpt-b"])
        self.assertEqual([p["id"] for p in response["providers"]], ["primary"])
        self.assertEqual(response["revision"], "unchanged")
        self.launch.assert_not_called()

    async def test_long_structured_prompt_and_picture_use_stdin_and_private_workdir(self):
        picture = BytesIO()
        self.m.Image.new("RGB", (4, 5)).save(picture, "PNG")
        url = "data:image/png;base64," + base64.b64encode(picture.getvalue()).decode("ascii")
        body = "剧本" * 24000
        result = await self.run_text(message=body, system_prompt="任务要求",
                                     messages=[{"role": "user", "content": "前置资料"}], images=[url])
        self.assertEqual(result, {"text": self.answer, "model": "codex-default", "raw_usage": None})
        self.assertNotIn("--model", self.args)
        self.assertIn("--image", self.args)
        self.assertEqual(self.args[-1], "-")
        self.assertEqual(self.args[self.args.index("--sandbox")+1], "read-only")
        self.assertEqual(self.args[self.args.index("--cd")+1], str(self.cwd))
        self.assertFalse(self.cwd.exists())
        self.assertNotEqual(self.cwd, Path(self.m.BASE_DIR))
        for flag in ("--ephemeral", "--ignore-user-config", "features.shell_tool=false",
                     "features.apps=false", "features.plugins=false", "web_search=disabled"):
            self.assertIn(flag, self.args)
        self.assertNotIn(body, "".join(self.args))
        prompt, = self.stdin
        self.assertLess(prompt.index("任务要求"), prompt.index("前置资料"))
        self.assertLess(prompt.index("前置资料"), prompt.index(body))
        self.assertEqual(prompt.count(body), 1)
        self.assertIn("JSON", prompt)
        self.assertNotIn("输出纯文本", prompt)

    async def test_configured_id_honours_explicit_and_listed_models(self):
        self.providers.append(self.cli)
        for model in ("gpt-a", "gpt-b"):
            result = await self.run_text("media", model)
            self.assertEqual(result["model"], model)
            self.assertEqual(self.args[self.args.index("--model")+1], model)

    async def test_no_bypass_when_disabled_and_no_fallback_on_missing_or_wrong_provider(self):
        self.providers.append({**self.cli, "enabled": False})
        response = json.loads((await self.m.api_providers()).body)
        self.assertFalse(response["drama_codex_available"])
        self.assertEqual(response["drama_codex_models"], [])
        for provider in ("media", "codex", "unknown", "primary"):
            with self.assertRaises(self.m.HTTPException):
                await self.run_text(provider)
        self.providers[-1] = {"id": "codex", "protocol": "openai"}
        with self.assertRaises(self.m.HTTPException):
            await self.run_text()
        self.launch.assert_not_called()

    async def test_reject_invalid_model_and_unregistered_local_files_before_dispatch(self):
        for options in ({"model":"gpt-unknown"}, {"model":"gpt-image-2"},
                        {"images":[__file__]}, {"images":["https://example.invalid/ref.png"]},
                        {"images":["data:image/png;base64,***"]}, {"videos":["/output/test.mp4"]}):
            with self.assertRaises(self.m.HTTPException):
                await self.run_text(**options)
        self.launch.assert_not_called()

    async def test_empty_or_failed_exec_never_returns_diagnostics_or_the_raw_script(self):
        self.answer = ""
        for status in (0, 1):
            self.process.returncode = status
            with self.assertRaises(self.m.HTTPException) as exc:
                await self.run_text()
            self.assertNotIn("private script", exc.exception.detail)
            self.assertFalse(self.cwd.exists())

    async def test_timeout_kills_child_and_removes_temporary_files(self):
        self.process.returncode = None
        self.process.communicate.side_effect = asyncio.TimeoutError
        with self.assertRaises(self.m.HTTPException) as exc:
            await self.run_text()
        self.assertEqual(exc.exception.status_code, 504)
        self.process.kill.assert_called_once()
        self.process.wait.assert_awaited_once()
        self.assertFalse(self.cwd.exists())


if __name__ == "__main__":
    unittest.main()
