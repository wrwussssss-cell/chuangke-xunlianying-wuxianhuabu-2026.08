"""Offline Antigravity login, model routing and image-only permissions."""
import asyncio
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock, Mock, patch

from PIL import Image


class DramaAgyVisionTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        cls.addClassCleanup(sys.path.pop, 0)
        root = tempfile.TemporaryDirectory()
        cls.addClassCleanup(root.cleanup)
        if "main" not in sys.modules:
            cls.addClassCleanup(sys.modules.pop, "main", None)
        with patch.dict(os.environ, INFINITE_CANVAS_RUNTIME_DIR=root.name):
            import main
        cls.main = main

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.picture = self.root / "selected (A).png"
        Image.new("RGB", (2, 1), "blue").save(self.picture)
        (self.root / "private.txt").write_text("not for CLI", encoding="utf-8")
        self.launch = AsyncMock(side_effect=self.fake_exec)
        self.exe = str(self.root / "agy.exe")
        for override in [patch.object(self.main, "gemini_cli_executable", return_value=self.exe),
                         patch.object(asyncio, "create_subprocess_exec", self.launch)]:
            override.start()
            self.addCleanup(override.stop)
        self.response = '{"description":"图中的门朝向过道。","edits":[]}'
        self.stderr = ""
        self.status = "SUCCESS"
        self.exit_code = 0
        self.exception = None

    async def fake_exec(self, *args, **options):
        self.args = list(args)
        self.cwd = Path(options["cwd"])
        self.copies = {p.name: p.read_bytes() for p in self.cwd.iterdir()}
        self.proc = Mock(returncode=self.exit_code, wait=AsyncMock())

        async def communicate(input):
            self.stdin = input.decode("utf-8")
            if self.exception:
                raise self.exception
            raw = {"status": self.status, "response": self.response}
            return json.dumps(raw).encode(), self.stderr.encode("utf-8")

        self.proc.communicate = communicate
        return self.proc

    def chat(self, images=None, model="auto", structured=True):
        payload = self.main.CanvasLLMRequest(
            provider="gemini-cli", model=model, message="请核对这张参考图。",
            structured_plan=structured, images=[str(self.picture)] if images is None else images,
        )
        return self.main.gemini_cli_chat_text(payload)

    async def test_read_only_vision_has_only_selected_copies_and_cleans_up(self):
        other = self.root / "other.jpg"
        Image.new("RGB", (1, 2), "white").save(other)
        answer, _ = await self.chat([str(self.picture), str(other)])
        self.assertEqual(answer, self.response)
        self.assertEqual(self.copies, {"image-1.png": self.picture.read_bytes(), "image-2.jpg": other.read_bytes()})
        self.assertNotEqual(self.cwd, self.root)
        self.assertFalse(self.cwd.exists())
        self.assertNotIn(str(self.root), self.stdin)
        self.assertNotIn("不要调用工具", self.stdin)
        self.assertIn("read_file", self.stdin)
        self.assertIn("严禁", self.stdin)
        self.assertIn("只输出一个完整合法的 JSON 对象", self.stdin)
        self.assertNotIn("--dangerously-skip-permissions", self.args)
        self.assertIn("--disable-slash-commands", self.args)
        self.assertIn("--sandbox", self.args)
        settings = json.loads(self.args[self.args.index("--settings") + 1])
        self.assertEqual(settings["agentMode"], "")
        self.assertFalse(settings["allowNonWorkspaceAccess"])
        self.assertEqual(settings["toolPermission"], "request-review")
        rules = settings["permissions"]
        self.assertCountEqual(rules["allow"], [f"read_file({(self.cwd / name).resolve().as_posix()})"
                                                for name in self.copies])
        for name in self.copies:
            self.assertIn(name, self.stdin)
        for denied in ("write_file(*)", "command(*)", "mcp(*)", "read_url(*)", "execute_url(*)"):
            self.assertIn(denied, rules["deny"])

    async def test_refusal_on_success_exit_or_json_never_becomes_an_appearance(self):
        for code, status, stderr, text in [
            (0, "SUCCESS", "permission check failed for read_file: private.txt", self.response),
            (0, "SUCCESS", "", '{"description":"user denied permission for read_file private.txt","edits":[]}'),
            (1, "ERROR", "access denied: private.txt", ""),
            (0, "SUCCESS", "", "读取被拒"),
        ]:
            with self.subTest(code=code, text=text):
                self.exit_code, self.status, self.stderr, self.response = code, status, stderr, text
                with self.assertRaises(self.main.HTTPException) as caught:
                    await self.chat()
                self.assertEqual(caught.exception.status_code, 502)
                self.assertIn("读取被拒", caught.exception.detail)
                self.assertNotIn("private.txt", caught.exception.detail)
                self.assertFalse(self.cwd.exists())

    async def test_unavailable_vision_and_cli_errors_are_not_business_json(self):
        for status, text, detail in [
            ("SUCCESS", "AGY_IMAGE_READ_FAILED", "不支持受限识图"),
            ("SUCCESS", "This model does not support image input.", "不支持受限识图"),
            ("ERROR", "unknown flag: --settings", "不支持受限识图"),
            ("ERROR", "Eligibility check failed: loadCodeAssist EOF", "资格检查"),
            ("ERROR", "quota exceeded (429)", "额度不足"),
        ]:
            with self.subTest(text=text):
                self.status, self.response = status, text
                with self.assertRaises(self.main.HTTPException) as caught:
                    await self.chat()
                self.assertIn(detail, caught.exception.detail)
                self.assertFalse(self.cwd.exists())

    async def test_bad_input_cannot_pass_arbitrary_files_or_leave_partial_copies(self):
        for file in ("private.txt", "missing.png"):
            with self.subTest(file=file):
                with patch.object(tempfile, "tempdir", str(self.root)):
                    with self.assertRaises(self.main.HTTPException) as caught:
                        await self.chat([str(self.picture), str(self.root / file)])
                self.assertNotIn(str(self.root), caught.exception.detail)
                self.assertIn(caught.exception.status_code, (400, 404))
                self.assertFalse(list(self.root.glob("agy_isolated_*")))
        self.launch.assert_not_called()

    async def test_vision_cannot_run_with_tool_auto_approval(self):
        with self.assertRaises(self.main.HTTPException):
            await self.main.run_gemini_cli("核对图片", image_paths=[str(self.picture)], allow_tools=True)
        self.launch.assert_not_called()

    async def test_timeout_and_cancel_release_the_isolated_directory(self):
        for error, expected in [(asyncio.TimeoutError(), self.main.HTTPException),
                                (asyncio.CancelledError(), asyncio.CancelledError)]:
            with self.subTest(error=type(error)):
                self.exit_code, self.exception = None, error
                with self.assertRaises(expected):
                    await self.chat()
                self.proc.kill.assert_called_once()
                self.proc.wait.assert_awaited_once()
                self.assertFalse(self.cwd.exists())
                self.assertTrue(self.picture.exists())

    async def test_non_vision_models_and_effort_stay_unchanged(self):
        for model, effort in [("", "high"), ("auto", "high"), ("neon", "high"),
                              ("gemini-4-neon-xhigh", "xhigh"), ("gemini-4-neon-medium", "medium"),
                              ("gemini-4-neon-low", "low")]:
            with self.subTest(model=model):
                await self.chat([], model=model)
                self.assertEqual(self.args[self.args.index("--model") + 1], "gemini-4-neon-" + effort)
                self.assertEqual(self.args[self.args.index("--effort") + 1], effort)
                self.assertNotIn("--settings", self.args)
                self.assertIn("不要调用工具", self.stdin)
                self.assertFalse(self.cwd.exists())

    async def test_login_status_redacts_cli_output_and_never_initiates_login(self):
        for label, expected in [("Logged in", True), ("Not logged in", False), ("Token expired", False),
                                ("Unknown", None), ("已登录", True), ("未登录", False)]:
            with self.subTest(label=label):
                version = Mock(returncode=0, communicate=AsyncMock(return_value=(b"1.5.30", b"")))
                result = (label+" private@example.invalid").encode()
                login = Mock(returncode=0, communicate=AsyncMock(return_value=(result, b"")))
                self.launch.side_effect = [version, login]
                status = await self.main.gemini_cli_status()
                self.assertEqual(self.launch.call_args.args, (self.exe, "login", "--status"))
                self.assertIs(status["logged_in"], expected)
                self.assertEqual(status["default_model"], "gemini-4-neon-high")
                self.assertEqual(status["default_effort"], "high")
                self.assertEqual(status["version"], "1.5.30")
                self.assertEqual(status["path"], "agy.exe")
                self.assertNotIn("private@", json.dumps(status))


if __name__ == "__main__":
    unittest.main()
