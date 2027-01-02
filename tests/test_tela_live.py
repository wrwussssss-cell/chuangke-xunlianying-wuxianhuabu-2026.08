"""Canvas Tela local auto quantization, private previews, managed-version cleanup."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import tela_runner as tr


class TelaLiveTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.runner = tr.TelaRunner(str(self.root), str(self.root), lambda url: None)

    def test_presets_saved_and_native_quant_auto(self):
        for filename in ["int4", "int8_convrot", "nvfp4_awq"]:
            for model in tr.default_presets():
                self.assertIn("text=auto", tr.default_presets()[model]["quant"])
                file = "qwen3vl_32b_minimax_h3_" + filename + ".safetensors"
                saved = {"text_encoder": file, "quant": ["dit=int8", "text=w4a8", "text=int8", "vae-video-dec=int8"]}
                self.runner.save_config({"presets": {model: saved}})
                cfg = self.runner.load_config()
                preset = cfg["presets"][model]
                self.assertEqual(preset["quant"], ["dit=int8", "text=auto", "vae-video-dec=int8"])
                args = tr.build_render_args(cfg, preset, prompt_file="x", raw_output="out.mp4",
                                            width=320, height=512, frames=39, seed=1, audio_mode="none", ref_paths=[])
                opts = tr._native_options(args, True)[0]
                self.assertEqual([v for v in opts if v.startswith("quant=text=")], ["quant=text=auto"])
                self.assertIn("text-encoder=" + file, opts)
                self.assertIn("preview=on", opts)
                self.assertIn("preview=off", tr._native_options(args, False)[0])
        self.assertEqual(tr._auto_text_quant(["dit=int8"]), ["dit=int8", "text=auto"])

    def test_scan_and_toggle(self):
        folder = self.root / "text_encoders"
        folder.mkdir()
        (folder / "qwen3vl_32b_minimax_h3_int8_convrot.safetensors").touch()
        self.assertFalse(tr.scan_models(str(self.root))["text_encoders"][0]["warning"])
        self.assertTrue(self.runner.load_config()["live_preview"])
        self.runner.save_config({"live_preview": False})
        self.assertFalse(self.runner.load_config()["live_preview"])
        self.assertFalse(self.runner._enable_preview({"preview": False}))

    def test_preview_is_private_ephemeral_and_task_scoped(self):
        tid = "tela_0123456789abcdef"
        r = self.runner
        exe = self.root / "tela.exe"
        exe.write_bytes(b"fixture")
        job = dict(task_id=tid, preview=True, status="running", render_args=[str(exe)])
        r._jobs[tid] = job
        with patch.object(tr, "_installed_version", return_value="0.6.1"):
            self.assertFalse(r._enable_preview(job))
        tr._supports_preview.cache_clear()
        with patch.object(tr, "_installed_version", return_value="0.6.4"):
            self.assertTrue(r._enable_preview(job))
        self.assertIsNone(r.preview_bytes("../elsewhere"))
        self.assertNotIn("telaPreview", r.get_job(tid)["progress"])
        path = r._preview_path(tid)
        path.write_bytes(b"0000ftypisom")
        self.assertIsNone(r.preview_bytes("tela_0000000000000000"))
        self.assertEqual(r.preview_bytes(tid), path.read_bytes())
        self.assertIn("telaPreview", r.get_job(tid)["progress"])
        self.assertNotIn("result", r.get_job(tid))
        job["status"] = "succeeded"
        self.assertIsNone(r.preview_bytes(tid))
        with patch.object(r, "_run_job"):
            r._execute_job(tid)
        self.assertFalse(path.exists())

    def test_only_unchanged_owned_install_is_pruned(self):
        root = self.root / "tools/tela"
        old, new = root / "v0.6.4-cu134", root / "v0.6.5-cu134"
        for folder in (old, new):
            (folder / "bin").mkdir(parents=True)
            for file in ["tela.exe", "tela.dll"]:
                (folder / "bin" / file).write_bytes(b"fake")
            tr._mark_install(folder)
        exe = old / "bin/tela.exe"
        tr._clean_previous(root, str(exe), old)
        self.assertTrue(exe.is_file())
        extra = old / "personal.txt"
        extra.write_text("keep")
        tr._clean_previous(root, str(exe), new)
        self.assertTrue(extra.exists())
        extra.unlink()
        tr._clean_previous(root, str(exe), new)
        self.assertFalse(old.exists())
        self.assertTrue((new / "bin/tela.exe").exists())
        self.runner.save_config({"tela_exe": str(new / "bin/tela.exe")})
        cfg = self.runner.save_config({"tela_exe": str(exe)})
        self.assertEqual(cfg["tela_exe"], str(new / "bin/tela.exe"))
