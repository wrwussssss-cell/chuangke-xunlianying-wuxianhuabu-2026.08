"""Regression tests for Antigravity CLI (agy) structured JSON parsing and stdin invocation."""
import asyncio
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch


class AntigravityCliJsonTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[1]
        sys.path.insert(0, str(root))
        self.addCleanup(sys.path.pop, 0)
        with patch.dict(os.environ, INFINITE_CANVAS_RUNTIME_DIR=str(root)):
            import main as m
        self.m = m

    def test_parse_stdout_preserves_raw_model_json_and_unwraps_cli_envelope(self):
        model_json = '{"episodes":[{"title":"第1集","summary":"白月光重逢"}],"count":1}'
        raw, text = self.m.gemini_cli_parse_stdout(model_json)
        self.assertEqual(json.loads(text), {"episodes": [{"title": "第1集", "summary": "白月光重逢"}], "count": 1})
        self.assertIn("raw_json", raw)

        envelope = json.dumps({
            "conversation_id": "conv-123",
            "status": "SUCCESS",
            "response": model_json + "\n",
            "duration_seconds": 3.2,
            "num_turns": 1,
        })
        env_raw, env_text = self.m.gemini_cli_parse_stdout(envelope)
        self.assertEqual(env_raw["status"], "SUCCESS")
        self.assertEqual(json.loads(env_text), {"episodes": [{"title": "第1集", "summary": "白月光重逢"}], "count": 1})

    async def test_run_gemini_cli_uses_stdin_isolated_cwd_and_json_suffix(self):
        captured = {}

        class FakeProc:
            returncode = 0

            async def communicate(self, input=None):
                captured["stdin"] = input.decode("utf-8") if input else ""
                out = json.dumps({
                    "conversation_id": "conv-1",
                    "status": "SUCCESS",
                    "response": '{"ok":true,"segments":[{"title":"第一段"}]}',
                }).encode("utf-8")
                return out, b""

        async def fake_exec(*args, **kwargs):
            captured["args"] = list(args)
            captured["cwd"] = kwargs.get("cwd")
            return FakeProc()

        with patch.object(self.m, "gemini_cli_executable", return_value=r"C:\fake\agy.exe"), \
             patch.object(asyncio, "create_subprocess_exec", side_effect=fake_exec):
            payload = self.m.CanvasLLMRequest(
                provider="gemini-cli",
                model="auto",
                structured_plan=True,
                system_prompt="你是短剧策划。只返回 JSON。",
                message="一段很长的剧本正文",
            )
            text, _ = await self.m.gemini_cli_chat_text(payload, [])

        self.assertEqual(json.loads(text), {"ok": True, "segments": [{"title": "第一段"}]})
        self.assertNotIn("-p", captured["args"], "大提示词应走 stdin，不可走 -p 命令行参数")
        self.assertIn("--disable-slash-commands", captured["args"])
        self.assertIn("--output-format", captured["args"])
        self.assertIn("--effort", captured["args"])
        effort_idx = captured["args"].index("--effort")
        self.assertEqual(captured["args"][effort_idx + 1], "high")
        self.assertNotEqual(os.path.abspath(captured["cwd"]), os.path.abspath(self.m.BASE_DIR))
        self.assertIn("只输出一个完整合法的 JSON 对象", captured["stdin"])
        self.assertNotIn("输出纯文本", captured["stdin"])

    async def test_run_gemini_cli_plain_chat_also_uses_high_effort(self):
        captured = {}

        class FakeProc:
            returncode = 0

            async def communicate(self, input=None):
                out = json.dumps({
                    "conversation_id": "conv-2",
                    "status": "SUCCESS",
                    "response": "你好，已完成分析。",
                }).encode("utf-8")
                return out, b""

        async def fake_exec(*args, **kwargs):
            captured["args"] = list(args)
            return FakeProc()

        with patch.object(self.m, "gemini_cli_executable", return_value=r"C:\fake\agy.exe"), \
             patch.object(asyncio, "create_subprocess_exec", side_effect=fake_exec):
            payload = self.m.CanvasLLMRequest(
                provider="gemini-cli",
                model="auto",
                structured_plan=False,
                system_prompt="你是助手。",
                message="总结一下。",
            )
            text, _ = await self.m.gemini_cli_chat_text(payload, [])

        self.assertEqual(text, "你好，已完成分析。")
        self.assertIn("--effort", captured["args"])
        effort_idx = captured["args"].index("--effort")
        self.assertEqual(captured["args"][effort_idx + 1], "high")


if __name__ == "__main__":
    unittest.main()
