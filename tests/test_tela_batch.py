"""Offline tests for per-episode Tela reuse. No server, GPU or media needed."""
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import tela_runner as tela


class NativeBatchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        (root / "bin").mkdir()
        (root / "assets/qwen2-tokenizer").mkdir(parents=True)
        for name in ("tela.dll", "tela.exe", "ffmpeg.exe", "ffprobe.exe"):
            (root / "bin" / name).touch()
        self.cfg = dict(tela_exe=str(root / "bin/tela.exe"), models_dir=tmp.name, ffmpeg_bin=str(root / "bin"))
        with patch.object(threading.Thread, "start"):
            self.runner = tela.TelaRunner(tmp.name, str(root / "out"), lambda _: None)
        self.runner.load_config = lambda: self.cfg
        self.addCleanup(self.runner.release_batch)

    def submit(self, scope="first-episode", **options):
        job = self.runner.submit_job(prompt="blue", model=tela.TELA_MODEL_REF2VA,
                                     options=dict(batch_id=scope, vram_budget="16gb", **options))
        return self.runner._jobs[job["task_id"]]

    def test_runtime_mirror(self):
        for name in ("tela_runner.py", "tela_native_worker.py"):
            self.assertEqual((ROOT / name).read_bytes(), (ROOT / "static/release-runtime" / name).read_bytes())

    def test_params_and_references_are_kept_in_order(self):
        args = ["tela", "render", "--lora", "l1", "--lora", "l2", "--steps", "12",
                "--shift", "12/3", "--sampler", "lcm", "--cfg", "1", "--ref", "b:match",
                "--ref", "a:match", "--prompt", "@file", "-o", "native.mp4"]
        opts, images, cfg = tela._native_options(args)
        self.assertEqual(images, ["b:match", "a:match"])
        self.assertEqual(cfg, 1.0)
        self.assertIn("preview=off", opts)
        self.assertEqual(opts[-5:], ["lora=l1", "lora=l2", "steps=12", "shift=12/3", "sampler=lcm"])

    def test_scoped_release_waits_for_render_and_ignores_other_episode(self):
        service = self.runner._batch = Mock(key=("first-episode",))
        self.assertFalse(self.runner.release_batch("old-episode"))
        with self.runner._batch_lock:
            t = threading.Thread(target=self.runner.release_batch, args=("first-episode",))
            t.start()
            service.close.assert_not_called()
        t.join(2)
        service.close.assert_called_once()
        self.assertFalse(self.runner.release_batch("first-episode"))

    def test_stale_timer_cannot_close_reused_engine(self):
        self.runner._batch = Mock()
        with patch.object(threading.Timer, "start"):
            self.runner._arm_batch_timeout()
            old = self.runner._batch.timer
            self.runner._arm_batch_timeout()
            old.function()
            self.assertIsNotNone(self.runner._batch)
            self.runner._batch.timer.function()
            self.assertIsNone(self.runner._batch)

    def test_ambiguous_render_error_never_resubmits(self):
        job = self.submit()
        batch = self.runner._batch = Mock()
        batch.count = 0
        batch.proc.pid = 1234
        batch.wait.side_effect = TimeoutError("lost reply")
        with patch.object(self.runner, "_prepare_batch", return_value=(("episode",), job["render_args"], None)), \
                patch.object(tela.subprocess, "Popen", side_effect=AssertionError("duplicate render")):
            self.runner._execute_job(job["task_id"])
        batch.send.assert_called_once()
        batch.close.assert_called_once()
        self.assertIn("lost reply", job["error"])
        self.assertEqual(job["status"], "failed")

    def test_safe_fallback_before_first_clip_only(self):
        job = self.submit()
        batch = Mock()
        batch.start.side_effect = OSError("ABI unavailable")
        with patch.object(tela, "_NativeBatch", return_value=batch):
            self.assertFalse(self.runner._render_native(("scope",), job, {}, "ffmpeg", Mock()))
        batch.send.assert_not_called()
        batch.close.assert_called_once()
        self.assertEqual(job["execution"], "render-fallback")

    @unittest.skipUnless(sys.platform == "win32", "Windows worker")
    def test_budget_frozen_until_settings_or_scope_change(self):
        with patch.object(tela, "detect_gpu_free_vram_gb", return_value=15.0) as probe:
            key, args, _ = self.runner._prepare_batch(self.submit())
            self.assertTrue(key)
            service = self.runner._batch = Mock(key=key, budget=args[args.index("--vram-budget") + 1])
            service.proc.poll.return_value = None
            self.assertEqual(self.runner._prepare_batch(self.submit())[0], key)
            probe.assert_called_once()
            self.assertNotEqual(self.runner._prepare_batch(self.submit(lora="other"))[0], key)
            service.close.assert_called_once()
            self.assertEqual(probe.call_count, 2)
            self.assertNotEqual(self.runner._prepare_batch(self.submit("second-episode"))[0], key)
            self.assertIsNone(self.runner._prepare_batch(self.submit(""))[0])

    def test_idempotency_and_batch_do_not_mutate_settings(self):
        key = "first-submit"
        first = self.runner.submit_job(prompt="blue", idempotency_key=key, options={"batch_id": "current-scope"})
        self.assertEqual(self.runner.submit_job(prompt="blue", idempotency_key=key)["task_id"], first["task_id"])
        self.assertEqual(self.runner._queue.qsize(), 1)
        self.assertNotIn("batch_id", json.dumps(self.cfg))
        with self.assertRaises(ValueError):
            self.submit("../other")


if __name__ == "__main__":
    unittest.main()
