"""Local H3 step ranges. No GPU, CLI, user files or network required."""
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import tela_runner as tr


def specs(p):
    args = tr.build_render_args({}, p, prompt_file="sample.txt", raw_output="out.mp4",
                                width=320, height=512, frames=39, seed=11, audio_mode="generate", ref_paths=[])
    cli = [args[i + 1] for i, val in enumerate(args) if val == "--lora"]
    native = [val[5:] for val in tr._native_options(args)[0] if val.startswith("lora=")]
    assert cli == native
    return cli


def active(p, values):
    gate = tr._lora_gate(p, "lora2")
    lo, hi = (map(float, gate.split("=")[1].split(":")[0].split("..")) if gate else (0, 1))
    return [i+1 for i, v in enumerate(values) if lo <= v <= hi]


class StageTests(unittest.TestCase):
    def setUp(self):
        self.p = dict(tr.default_presets()[tr.TELA_MODEL_REF2VA], lora="fast.safetensors",
                      lora2="detail.safetensors", lora2_weight="0.5", steps=8, shift="12/6",
                      lora2_stage={"mode": "last50"})

    def test_both_entrypoints_default_and_modes(self):
        p = self.p
        first, second = specs(p)
        self.assertTrue(first.endswith(":1.0:fold"))
        self.assertIn(":0.5:branch:sigma=0..", second)
        self.assertTrue(second.endswith(":blocks=0..49"))
        self.assertEqual(active(p, [1, .9882, .9730, .9524, .9231, .878, .8, .6316]), [5, 6, 7, 8])
        p.update(lora_stage={"mode": "first50"}, lora2_mode="branch", lora2_stage={"mode": "all"})
        first, second = specs(p)
        self.assertIn(":branch:sigma=", first)
        self.assertTrue(second.endswith(":0.5:branch"))
        p.pop("lora_stage")
        p.update(lora2="")
        self.assertEqual(specs(p), [first.split(":branch")[0]+":fold"])

    def test_recalculate_shift_steps_and_knots(self):
        p = self.p
        previous = specs(p)
        p.update(shift="12/3")
        self.assertEqual(previous, specs(p))
        p.update(shift="8/4")
        self.assertNotEqual(previous, specs(p))
        self.assertEqual(active(p, [1, .9825, .96, .9302, .8889, .8276, .7273, .5333]), [5, 6, 7, 8])
        p.update(steps=12)
        self.assertEqual(active(p, tr._lora_sigmas(p)), list(range(7, 13)))
        p.update(knots="1,0.97,0.92,0.8,0.57,0.33,0", sampler="lcm")
        self.assertEqual(active(p, [1, .97, .92, .8, .57, .33]), [4, 5, 6])
        p.update(lora2_stage={"mode":"last30"})
        self.assertEqual(active(p, tr._lora_sigmas(p)), [5, 6])

    def test_substep_and_custom_boundaries(self):
        p = dict(self.p, knots="1,0.81,0.49,0.25,0", sampler="res_2s",
                 lora2_stage={"mode":"custom", "start":2, "end":3})
        self.assertEqual(active(p, [1, .9, .81, .63, .49, .35, .25]), [3, 4, 5, 6])
        p.update(sampler="piflow", steps=4, knots="")
        self.assertAlmostEqual(tr._lora_sigmas(p)[-1], 2/3)
        p.update(sampler="euler", steps=5, lora2_stage={"mode":"first50"})
        self.assertEqual(active(p, tr._lora_sigmas(p)), [1, 2, 3])

    def test_save_reload_and_reject_invalid_before_write(self):
        with tempfile.TemporaryDirectory() as root:
            r = tr.TelaRunner(root, root, lambda _: None)
            key = tr.TELA_MODEL_REF2VA
            r.save_config({"presets": {key: self.p}})
            saved = r.load_config()["presets"][key]
            self.assertEqual(saved["lora2_mode"], "branch")
            self.assertEqual(saved["lora2_stage"], {"mode": "last50"})
            for bad in ({"knots":"1,.5,.7,0"}, {"knots":"1,NaN,0"}, {"shift":"0/3"},
                        {"steps":0}, {"lora2_stage":{"mode":"custom","start":5,"end":9}},
                        {"lora2_stage":{"mode":"other"}}):
                with self.assertRaises(ValueError):
                    r.save_config({"presets": {key: bad}})
                self.assertEqual(saved, r.load_config()["presets"][key])
            r.save_config({"presets": {key: {"lora2":""}}})
            self.assertEqual(r.load_config()["presets"][key]["lora2_stage"], {"mode":"all"})

    def test_release_mirror(self):
        self.assertEqual((ROOT/"tela_runner.py").read_bytes(),
                         (ROOT/"static/release-runtime/tela_runner.py").read_bytes())
