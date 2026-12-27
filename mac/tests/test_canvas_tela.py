"""CPU-only checks for the local video provider. No model or user configuration needed."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import tela_runner as tela


class TelaTests(unittest.TestCase):
    def test_windows_restart_keeps_the_same_runner(self):
        self.assertEqual((ROOT / 'tela_runner.py').read_bytes(),
                         (ROOT / 'static/release-runtime/tela_runner.py').read_bytes())

    def test_native_segment_uses_gpu_probe_and_no_comfyui(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            for tool in ('tela.exe', 'ffmpeg.exe', 'ffprobe.exe'):
                (root / tool).touch()
            with patch.object(tela.threading.Thread, 'start'):
                runner = tela.TelaRunner(tmp, str(root / 'output'), lambda _: None)
            config = {'tela_exe': str(root / 'tela.exe'), 'models_dir': tmp, 'ffmpeg_bin': tmp}
            commands = []

            def run(args, **kwargs):
                commands.append(Path(args[0]).name)
                if args[0] == 'nvidia-smi':
                    return Mock(returncode=0, stdout='15370\n')
                return Mock(returncode=0, stdout='{"streams":[{"codec_type":"video","width":480,"height":832}]}')

            def spawn(args, **kwargs):
                commands.append(Path(args[0]).name)
                Path(args[-1]).touch()  # Simulate each tool's output inside the temporary job directory.
                return Mock(stdout=[], wait=Mock(return_value=0), communicate=Mock(return_value=('', '')), returncode=0)

            with (patch.object(runner, 'load_config', return_value=config),
                  patch.object(tela, 'free_local_comfyui_memory') as free,
                  patch.object(tela.urllib.request, 'urlopen', side_effect=AssertionError('unexpected HTTP request')) as http,
                  patch.object(tela.subprocess, 'run', side_effect=run),
                  patch.object(tela.subprocess, 'Popen', side_effect=spawn) as popen):
                job = runner.submit_job(prompt='test', model=tela.TELA_MODEL_REF2VA, options={'vram_budget': '16gb'})
                runner._execute_job(job['task_id'])
                result = runner.get_job(job['task_id'])
                self.assertEqual(result['status'], 'succeeded', result.get('error'))
                free.assert_not_called()
                http.assert_not_called()
                self.assertEqual(commands, ['nvidia-smi', 'tela.exe', 'ffmpeg.exe', 'ffprobe.exe'])
                render = popen.call_args_list[0].args[0]
                self.assertEqual(render[:4], [config['tela_exe'], 'render', '--models', tmp])
                self.assertEqual(render[render.index('--vram-budget') + 1], '15242mb')

    def test_tensor_error_takes_priority_over_budget_note(self):
        error = tela.format_tela_failure_summary([
            '[canvas] 已调整 --vram-budget 避免 preflight OOM',
            'tela: checkpoint: no tensor model.diffusion_model.blocks.0.attn.qkv_proj.weight',
        ], 1)
        self.assertNotIn('显存不足', error)
        self.assertIn('qkv_proj.weight', error)
        self.assertIn('版本', error)

    def test_budget_note_does_not_trigger_oom(self):
        self.assertNotIn('显存不足', tela.format_tela_failure_summary([
            '[canvas] 避免 preflight OOM', 'tela: invalid --vram-budget'
        ], 1))
        self.assertIn('显存不足', tela.format_tela_failure_summary(['CUDA_ERROR_OUT_OF_MEMORY'], 1))

    def test_size_selection(self):
        self.assertEqual(tela.resolve_size('9:16','standard','1344x768'), (480,832))
        self.assertEqual(tela.resolve_size('9:16','custom','768x1344'), (768,1344))
        self.assertEqual(tela.resolve_size('16:9','hd'), (1216,672))

    def test_full_budget_uses_measured_mib_with_small_reserve(self):
        args = ['tela.exe', 'render', '--vram-budget', '16gb']
        precise, note = tela.clamp_vram_budget_args(args, 15370 / 1024)
        self.assertEqual(precise[-1], '15242mb')
        self.assertIn('128 MiB', note)
        self.assertEqual(args[-1], '16gb')
        low, _ = tela.clamp_vram_budget_args(args, 4)
        self.assertEqual(low[-1], '3968mb')

    def test_preflight_oom_fallback_uses_fresh_budget(self):
        args = ['tela.exe', 'render', '--vram-budget', '15242mb']
        actual = 'tela: GPU 0 (RTX 4080) out of memory: 14.65 / 16.0 GiB free [preflight]'
        with patch.object(tela, 'detect_gpu_free_vram_gb', return_value=15000/1024):
            self.assertEqual(tela.retry_vram_budget_args(args,[actual])[-1], '14592mb')
        self.assertIsNone(tela.retry_vram_budget_args(args,['[canvas] avoid OOM [preflight]']))
        self.assertIsNone(tela.retry_vram_budget_args(args,['tela: CUDA_ERROR_OUT_OF_MEMORY in sampler']))


if __name__ == '__main__':
    unittest.main()
