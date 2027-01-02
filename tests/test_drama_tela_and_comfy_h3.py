"""Isolated tests for local Tela CLI runner (FL2VA + Ref2VA + doctor + cancel) and ComfyUI H3 8-ref upgrades."""
import asyncio
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import FastAPI


MOCK_TELA_SCRIPT = r'''
import json, os, sys, time
args = sys.argv[1:]
if args == ["--version"]:
    print("tela 0.5.20 (abi 5)")
    sys.exit(0)
if args[:1] == ["doctor"]:
    print(json.dumps({"version": "0.5.20", "abi_version": 5, "gpu": {"ok": True, "cc": 89, "name": "Mock GPU"}, "media": {"ffmpeg": True, "ffprobe": True}}))
    sys.exit(0)
if args[:1] == ["render"]:
    print("loading checkpoint and text encoder...", flush=True)
    record_path = os.environ.get("MOCK_TELA_RECORD")
    if record_path:
        with open(record_path, "w", encoding="utf-8") as f:
            json.dump({"args": args, "path": os.environ.get("PATH", "").split(os.pathsep)[0], "tela_cache": os.environ.get("TELA_CACHE", "")}, f, ensure_ascii=False)
    if "--prompt" in args:
        parg = args[args.index("--prompt") + 1]
        assert parg.startswith("@"), f"expected @file prompt, got {parg}"
        with open(parg[1:], "rb") as prompt:
            raw_bytes = prompt.read()
        assert not raw_bytes.startswith(b"\xef\xbb\xbf"), "prompt file must be UTF-8 without BOM"
    assert "--fps" not in args, "--fps must never be passed to Tela v0.5.20"
    if os.environ.get("MOCK_TELA_SLEEP"):
        print("sampling step 1/8...", flush=True)
        time.sleep(float(os.environ["MOCK_TELA_SLEEP"]))
    out_path = args[args.index("-o") + 1]
    print("sampling step 8/8...", flush=True)
    print("decoding vae...", flush=True)
    with open(out_path, "wb") as f:
        f.write(b"FAKE-RAW-MP4-DATA")
    sys.exit(0)
sys.exit(2)
'''

MOCK_FFMPEG_SCRIPT = r'''
import sys
args = sys.argv[1:]
out_path = args[-1]
inputs = [args[i+1] for i, flag in enumerate(args) if flag == "-i"]
maps = [args[i+1] for i, flag in enumerate(args) if flag == "-map"]
assert len(inputs) == 2 and inputs[0] == inputs[1], f"expected two demux queues for the same clip: {inputs}"
assert maps == ["0:v:0", "1:a:0?"], f"expected video and optional audio from separate queues: {maps}"
duration = 10 if out_path.endswith("final_10s.mp4") else 5
assert f"trim=end_frame={24*duration}" in args[args.index("-vf")+1]
assert f"atrim=duration={duration:.9f}" in args[args.index("-af")+1]
with open(out_path, "wb") as f:
    f.write(b"FAKE-FINAL-H264-MP4")
sys.exit(0)
'''

MOCK_FFPROBE_SCRIPT = r'''
import json, sys
silent = sys.argv[-1].endswith("final_10s.mp4")
seconds = 10 if silent else 5
width, height = (480, 832) if silent else (832, 480)
streams = [{"codec_type": "video", "codec_name": "h264", "width": width, "height": height,
            "avg_frame_rate": "24/1", "nb_frames": str(24 * seconds), "duration": str(seconds)}]
if not silent:
    streams.append({"codec_type": "audio", "codec_name": "aac", "channels": 2, "sample_rate": "32000", "duration": "5"})
print(json.dumps({"format": {"duration": str(seconds)}, "streams": streams}))
sys.exit(0)
'''


class MockTools:
    """Run only the three temporary Python tools, without a Windows command shell."""
    def __init__(self, *paths):
        self.paths = {str(path) for path in paths}
        self.children = {}

    def __getattr__(self, name):
        return getattr(subprocess, name)

    def command(self, args):
        if args[0] not in self.paths:
            raise AssertionError("Unexpected external tool: " + args[0])
        return [sys.executable, "-B", "-X", "utf8", *args]

    def Popen(self, args, **kwargs):
        proc = subprocess.Popen(self.command(args), **kwargs)
        self.children[proc.pid] = proc
        return proc

    def run(self, args, **kwargs):
        if args[:4] == ["taskkill", "/F", "/T", "/PID"]:
            # The mock render has no descendants. Only touch the exact owned process.
            child = self.children[int(args[4])]
            child.terminate()
            child.wait(timeout=kwargs["timeout"])
            return subprocess.CompletedProcess(args, 0)
        return subprocess.run(self.command(args), **kwargs)


class DramaTelaAndComfyH3Tests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        # Include Chinese characters and space in paths to match handover Section 7/8 requirements!
        self.root = Path(self.tmp.name) / "测试 目录"
        self.root.mkdir(parents=True, exist_ok=True)
        self.models_dir = self.root / "中文 模型"
        self.ffmpeg_bin = self.root / "ffmpeg bin"
        self.tela_bin = self.root / "tela bin"
        self.cache_dir = self.root / "tela cache"
        self.out_dir = self.root / "输出 目录"
        self.assets_out = self.root / "assets" / "output"
        for d in (self.models_dir, self.ffmpeg_bin, self.tela_bin, self.cache_dir, self.out_dir, self.assets_out):
            d.mkdir(parents=True, exist_ok=True)

        # Create dummy 5 baseline weights + ref2va + warning text encoders
        for rel in (
            "diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors",
            "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
            "text_encoders/qwen3vl_32b_minimax_h3_int4.safetensors",
            "text_encoders/qwen3vl_32b_minimax_h3_int4_convrot.safetensors",
            "text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
            "vae/minimax_h3_video_vae_int8_convrot.safetensors",
            "vae/minimax_h3_audio_vae_fp32.safetensors",
            "loras/minimax_h3/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",
        ):
            fp = self.models_dir / rel
            fp.parent.mkdir(parents=True, exist_ok=True)
            fp.write_bytes(b"weights")

        (self.assets_out / "ref1.png").write_bytes(b"png1")
        (self.assets_out / "ref2.png").write_bytes(b"png2")

        # Write mock CLI shims
        tela_py = self.tela_bin / "mock_tela.py"
        tela_py.write_text(MOCK_TELA_SCRIPT, encoding="utf-8")
        ff_py = self.ffmpeg_bin / "mock_ffmpeg.py"
        ff_py.write_text(MOCK_FFMPEG_SCRIPT, encoding="utf-8")
        fp_py = self.ffmpeg_bin / "mock_ffprobe.py"
        fp_py.write_text(MOCK_FFPROBE_SCRIPT, encoding="utf-8")

        self.tela_cmd, self.ffmpeg_cmd, self.ffprobe_cmd = tela_py, ff_py, fp_py
        self.tools = MockTools(tela_py, ff_py, fp_py)

        root = Path(__file__).resolve().parents[1]
        sys.path.insert(0, str(root))
        self.addCleanup(sys.path.remove, str(root))
        # Importing main normally installs bundled files into the running app.
        # These tests use the checked-out code and never update it.
        is_dir = Path.is_dir
        bundle = root / "static" / "release-runtime"
        with patch.dict(os.environ, INFINITE_CANVAS_RUNTIME_DIR=str(self.root)), \
                patch.object(Path, "is_dir", lambda p: p != bundle and is_dir(p)):
            import main as m
            import tela_runner as tr
        self.m = m
        # Isolate driver queries, automatic executable discovery and ComfyUI.
        gpu = patch.object(tr, "detect_gpu_free_vram_gb", return_value=16.0)
        self.free_vram = gpu.start()
        self.addCleanup(gpu.stop)
        for guard in (patch.object(tr, "subprocess", self.tools),
                      patch.object(tr.shutil, "which", return_value=None),
                      patch.object(tr, "free_local_comfyui_memory", side_effect=AssertionError("Unexpected ComfyUI access"))):
            guard.start()
            self.addCleanup(guard.stop)
        p_ff = patch.object(tr, "_resolve_ffmpeg_exe", side_effect=lambda cfg, tool: str(self.ffmpeg_cmd if tool == "ffmpeg" else self.ffprobe_cmd))
        p_ff.start()
        self.addCleanup(p_ff.stop)

        paths = patch.multiple(
            m,
            RUNTIME_DIR=str(self.root),
            OUTPUT_DIR=str(self.root / "output"),
            ASSETS_DIR=str(self.root / "assets"),
            OUTPUT_OUTPUT_DIR=str(self.assets_out),
            _TELA_RUNNER=None,
        )
        paths.start()
        self.addCleanup(paths.stop)
        self.addCleanup(self.finish_mock_jobs)

        app = FastAPI()
        wanted = {
            "/api/tela/config",
            "/api/tela/doctor",
            "/api/tela/preset/reset",
            "/api/canvas-video",
            "/api/canvas-video/tela/{task_id}",
            "/api/canvas-video/tela/{task_id}/cancel",
        }
        app.router.routes.extend(r for r in m.app.routes if getattr(r, "path", "") in wanted)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    def finish_mock_jobs(self):
        # The public status can settle just before the worker saves its final receipt.
        if self.m._TELA_RUNNER is not None:
            self.m._TELA_RUNNER._queue.join()
        for proc in self.tools.children.values():
            for stream in (proc.stdout, proc.stderr):
                if stream is not None:
                    stream.close()

    async def _save_mock_config(self):
        res = await self.client.put(
            "/api/tela/config",
            json={
                "tela_exe": str(self.tela_cmd),
                "models_dir": str(self.models_dir),
                "ffmpeg_bin": str(self.ffmpeg_bin),
                "cache_dir": str(self.cache_dir),
                "output_dir": str(self.out_dir),
            },
        )
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    async def test_tela_doctor_scan_fl2va_and_ref2va_with_chinese_paths(self):
        cfg_res = await self._save_mock_config()
        # Check model warnings on convrot / nvfp4 text encoders
        te_warnings = {item["name"]: item["warning"] for item in cfg_res["models"]["text_encoders"]}
        self.assertEqual(te_warnings["qwen3vl_32b_minimax_h3_int4.safetensors"], "")
        convrot = te_warnings["qwen3vl_32b_minimax_h3_int4_convrot.safetensors"]
        self.assertIn("ConvRot W4A4", convrot)
        self.assertIn("Tela INT4 或 INT8", convrot)
        self.assertRegex(te_warnings["qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"], "无原生 FP4.*BF16")

        # Doctor passes with all 5 baseline weights + ref2va detected
        doc = (await self.client.post("/api/tela/doctor", json={})).json()
        self.assertTrue(doc["ok"], doc)
        self.assertIn("0.5.20", doc["version"])
        self.assertTrue(all(c["ok"] for c in doc["models"]["baseline_checks"]))
        self.assertTrue(any(c["key"] == "ref2va_checkpoint" and c["ok"] for c in doc["models"]["optional_checks"]))

        # 1. FL2VA 8-step Turbo baseline render (5s, 16:9 -> 832x480, 124 frames, UTF-8 no BOM prompt)
        record_file = self.root / "record_fl2va.json"
        with patch.dict(os.environ, MOCK_TELA_RECORD=str(record_file)):
            sub = await self.client.post(
                "/api/canvas-video",
                json={
                    "provider_id": "tela",
                    "model": "tela-fl2va-turbo8",
                    "prompt": "雨后小巷里的橘猫，中文提示词测试。",
                    "duration": 5,
                    "aspect_ratio": "16:9",
                    "seed": 20261213,
                    "generate_audio": True,
                    "async_task": True,
                    "idempotency_key": "idem-fl2va-1",
                },
            )
            self.assertEqual(sub.status_code, 200, sub.text)
            task_id = sub.json()["task_id"]
            # Idempotency hit returns same task_id
            sub_dup = await self.client.post(
                "/api/canvas-video",
                json={
                    "provider_id": "tela",
                    "model": "tela-fl2va-turbo8",
                    "prompt": "雨后小巷里的橘猫，中文提示词测试。",
                    "duration": 5,
                    "aspect_ratio": "16:9",
                    "async_task": True,
                    "idempotency_key": "idem-fl2va-1",
                },
            )
            self.assertEqual(sub_dup.json()["task_id"], task_id)

            for _ in range(50):
                st = (await self.client.get(f"/api/canvas-video/tela/{task_id}")).json()
                if st["status"] in ("succeeded", "failed", "cancelled"):
                    break
                await asyncio.sleep(0.05)
            self.assertEqual(st["status"], "succeeded", st)
            video_url = st["result"]["videos"][0]
            self.assertTrue(video_url.startswith("/assets/output/tela_video_"))
            self.assertTrue((self.assets_out / Path(video_url).name).is_file())

        rec = json.loads(record_file.read_text(encoding="utf-8"))
        args = rec["args"]
        self.assertIn("minimax_h3_fl2va_pruned_int8_convrot.safetensors", args)
        self.assertIn("qwen3vl_32b_minimax_h3_int4.safetensors", args)
        self.assertIn("832x480", args)
        self.assertIn("124", args)
        self.assertEqual(args[args.index("--vram-budget")+1], "14500mb")
        self.assertEqual(args[args.index("--audio")+1], "generate")
        self.assertEqual([args[i+1] for i, arg in enumerate(args) if arg == "--quant"],
                         ["dit=int8", "text=auto", "vae-video-dec=int8"])
        self.assertEqual(rec["path"], str(self.ffmpeg_bin))
        self.assertEqual(Path(rec["tela_cache"]).resolve(), self.cache_dir.resolve())

        # 2. Ref2VA mode (10s, 9:16 -> 480x832, 243 frames, 2 reference images via --ref <path>:match)
        record_ref = self.root / "record_ref2va.json"
        self.free_vram.return_value = 12.0
        with patch.dict(os.environ, MOCK_TELA_RECORD=str(record_ref)):
            sub2 = await self.client.post(
                "/api/canvas-video",
                json={
                    "provider_id": "tela",
                    "model": "tela-ref2va-int8",
                    "prompt": "<Picture 1> 女主站在 <Picture 2> 场景中。",
                    "duration": 10,
                    "aspect_ratio": "9:16",
                    "images": [
                        {"url": "/assets/output/ref1.png", "name": "林昭"},
                        {"url": "/assets/output/ref2.png", "name": "天台"},
                    ],
                    "generate_audio": False,
                    "async_task": True,
                },
            )
            self.assertEqual(sub2.status_code, 200, sub2.text)
            tid2 = sub2.json()["task_id"]
            for _ in range(50):
                st2 = (await self.client.get(f"/api/canvas-video/tela/{tid2}")).json()
                if st2["status"] in ("succeeded", "failed", "cancelled"):
                    break
                await asyncio.sleep(0.05)
            self.assertEqual(st2["status"], "succeeded", st2)
        rec2 = json.loads(record_ref.read_text(encoding="utf-8"))
        args2 = rec2["args"]
        self.assertIn("minimax_h3_ref2va_pruned_int8_convrot.safetensors", args2)
        self.assertIn("480x832", args2)
        self.assertIn("243", args2)
        # 12 GiB available, 384 MiB reserved for a normal (<16 GiB) budget.
        self.assertEqual(args2[args2.index("--vram-budget")+1], "11904mb")
        self.assertEqual(args2[args2.index("--audio")+1], "none")
        self.assertEqual(args2[args2.index("--lora")+1], "none")
        ref_vals = [args2[i + 1] for i, tok in enumerate(args2) if tok == "--ref"]
        self.assertEqual(len(ref_vals), 2)
        self.assertTrue(ref_vals[0].endswith("ref1.png:match"))
        self.assertTrue(ref_vals[1].endswith("ref2.png:match"))

    async def test_tela_cancel_and_missing_exe_error(self):
        # Missing tela_exe returns clean 400
        await self.client.put("/api/tela/config", json={"tela_exe": str(self.root / "missing.exe")})
        bad = await self.client.post(
            "/api/canvas-video",
            json={"provider_id": "tela", "model": "tela-fl2va-turbo8", "prompt": "测试", "async_task": True},
        )
        self.assertEqual(bad.status_code, 400)

        # Cancel a running job cleanly
        await self._save_mock_config()
        with patch.dict(os.environ, MOCK_TELA_SLEEP="4.0"):
            sub = await self.client.post(
                "/api/canvas-video",
                json={"provider_id": "tela", "model": "tela-fl2va-turbo8", "prompt": "慢任务取消测试", "async_task": True},
            )
            tid = sub.json()["task_id"]
            for _ in range(30):
                active = (await self.client.get(f"/api/canvas-video/tela/{tid}")).json()
                if active["stage"] == "sampling":
                    break
                await asyncio.sleep(0.05)
            self.assertEqual(active["stage"], "sampling", active)
            self.assertEqual(len(self.tools.children), 1)
            child = next(iter(self.tools.children.values()))
            self.assertIsNone(child.poll())
            canc = await self.client.post(f"/api/canvas-video/tela/{tid}/cancel")
            self.assertEqual(canc.status_code, 200)
            for _ in range(30):
                st = (await self.client.get(f"/api/canvas-video/tela/{tid}")).json()
                if st["status"] == "cancelled":
                    break
                await asyncio.sleep(0.05)
            self.assertEqual(st["status"], "cancelled")
            self.assertIsNotNone(child.poll())
            self.assertNotEqual(child.returncode, 0)
            self.assertNotIn("result", st)

    async def test_auto_core_comfy_h3_8refs_ratio_frames_and_tela_capabilities(self):
        agent3 = str(Path(__file__).resolve().parents[1] / "一键下沉-智能体3工作区")
        sys.path.insert(0, agent3)
        self.addCleanup(sys.path.remove, agent3)
        import auto_core as ac

        with patch.object(ac, "DATA_ROOT", self.root / "jobs"):
            eng = ac.GenerationEngine("test-owner-tela")
        credentials = patch.object(ac.GenerationEngine, "_credential_configured", return_value=False)
        credentials.start()
        self.addCleanup(credentials.stop)
        comfy_caps = eng.capabilities("video", "comfyui")
        self.assertEqual(comfy_caps["maxReferenceImages"], 8)
        self.assertEqual(comfy_caps["durationSec"], {"min": 1, "max": 15})

        tela_fl = eng.capabilities("video", "api", "tela", "tela-fl2va-turbo8")
        self.assertTrue(tela_fl["credentialConfigured"])
        self.assertEqual(tela_fl["costStatus"], "local")
        self.assertEqual(tela_fl["maxReferenceImages"], 0)

        tela_ref = eng.capabilities("video", "api", "tela", "tela-ref2va-int8")
        self.assertTrue(tela_ref["credentialConfigured"])
        self.assertEqual(tela_ref["maxReferenceImages"], 8)

        # Verify _submit_comfy maps 8 refs + H3 ResolutionSelector ratio + H3 frames
        captured = {}

        class FakeResp:
            def __init__(self, data):
                self._data = data
                self.status_code = 200

            def raise_for_status(self):
                pass

            def json(self):
                return self._data

        class FakeClient:
            async def get(self, url):
                if url.endswith("/api/workflows"):
                    return FakeResp({"workflows": [{"name": "h3.json"}]})
                return FakeResp({
                    "workflow": {"136": {"class_type": "MiniMaxH3ReferenceToVideo"}},
                    "config": {
                        "fields": [
                            {"id": "f_prompt", "node": "138", "input": "value"},
                            {"id": "f_ratio", "node": "115", "input": "aspect_ratio", "default": "16:9 (Widescreen)"},
                            {"id": "f_frames", "node": "131", "input": "length"},
                            *[{"id": f"f_ref{i}", "node": str(285 + i), "input": "image"} for i in range(8)],
                        ]
                    },
                })

            async def post(self, url, json=None):
                if url.endswith("/upload-base64"):
                    return FakeResp({"name": f"up_{json['name']}.png"})
                captured["payload"] = json
                return FakeResp({"task_id": "comfy-h3-1"})

        with patch.object(ac.GenerationEngine, "_ref_data_url", return_value=("data:image/png;base64,AA==", "image/png")):
            job = {
                "projectId": "p1",
                "purpose": "video",
                "route": {"providerKind": "comfyui", "workflowBindingId": "h3.json"},
                "inputSnapshot": {
                    "prompt": "测试 H3 8 图",
                    "referenceImages": [{"url": f"/assets/output/r{i}.png", "order": i + 1} for i in range(8)],
                },
                "params": {
                    "durationSec": 10,
                    "aspectRatio": "9:16",
                    "fps": 24,
                    "workflowBindings": {
                        "prompt": "f_prompt",
                        "ratio": "f_ratio",
                        "frames": "f_frames",
                        **{f"ref{i}": f"f_ref{i}" for i in range(8)},
                    },
                },
            }
            tid, _ = await eng._submit_comfy(FakeClient(), job)
            self.assertEqual(tid, "comfy-h3-1")
            p = captured["payload"]["params"]
            self.assertEqual(p["115"]["aspect_ratio"], "9:16 (Portrait Widescreen)")
            self.assertEqual(p["131"]["length"], 243)
            for i in range(8):
                self.assertEqual(p[str(285 + i)]["image"], f"up_ref_{i + 1}.png")


if __name__ == "__main__":
    unittest.main()
