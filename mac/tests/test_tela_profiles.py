"""Profile saves are local, account-scoped, and independent of the active job."""
from pathlib import Path
import tempfile
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import tela_runner as tr


class ProfileTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = tmp.name
        self.key = 'a' * 16
        self.settings = dict(tr.default_presets()[tr.TELA_MODEL_REF2VA],
                             model=tr.TELA_MODEL_REF2VA, megapixels=0.9, live_preview=True,
                             steps=8, knots='', shift='12/6', sampler='lcm',
                             lora='accelerator.safetensors', lora2='style.safetensors',
                             lora2_mode='branch', lora2_stage={'mode':'last50'})

    def change(self, action, revision, **kw):
        return tr.tela_profiles(self.root, self.key, dict(action=action,revision=revision,**kw))

    def create(self):
        return self.change('create',0,name='示例',settings=self.settings)['changed']

    def test_owner_isolation_and_whitelist(self):
        self.settings.update(models_dir='do-not-copy', output_dir='out', ratio='1:1')
        self.create()
        one = tr.tela_profiles(self.root,self.key)['profiles'][0]['settings']
        self.assertEqual(one, {k:self.settings[k] for k in tr._PROFILE_FIELDS})
        self.assertFalse((Path(self.root)/'data/tela_config.json').exists())
        self.assertEqual(tr.tela_profiles(self.root,'b'*16)['profiles'],[])
        with self.assertRaises(ValueError):
            tr.tela_profiles(self.root,'../../')

    def test_presets_do_not_change_each_other(self):
        first = self.create()
        other = self.change('create',1,name='另一套',settings=dict(self.settings,sampler='euler'))
        self.change('rename',2,id=first,name='改名')
        self.change('replace',3,id=first,settings=dict(self.settings,steps=12))
        saved = tr.tela_profiles(self.root,self.key)['profiles']
        self.assertEqual((saved[0]['name'],saved[0]['settings']['steps']),('改名',12))
        self.assertEqual(saved[1]['settings']['steps'],8)
        self.assertEqual(self.change('delete',4,id=first)['profiles'][0]['id'],other['changed'])

    def test_stale_and_invalid_writes_preserve_file(self):
        pid = self.create()
        with self.assertRaises(tr.ProfileConflict):
            self.change('delete',0,id=pid)
        with self.assertRaises(ValueError):
            self.change('create',1,name=' 示例 ',settings=self.settings)
        for change in ({'megapixels':2}, {'steps':0}, {'knots':'1,.4,.8,0'},
                       {'lora2_stage':{'mode':'custom','start':1,'end':9}}):
            with self.assertRaises(ValueError):
                self.change('replace',1,id=pid,settings=dict(self.settings,**change))
        self.assertEqual(tr.tela_profiles(self.root,self.key)['revision'],1)

    def test_saved_eight_steps_reach_cli_and_batch(self):
        self.create()
        settings = tr.tela_profiles(self.root,self.key)['profiles'][0]['settings']
        args = tr.build_render_args({},settings,prompt_file='input',raw_output='output',
            width=320,height=512,frames=39,seed=5,audio_mode='generate',ref_paths=[])
        self.assertNotIn('--knots',args)
        for flag, value in [('--steps','8'),('--sampler','lcm'),('--shift','12/6')]:
            self.assertEqual(args[args.index(flag)+1],value)
        self.assertTrue(any(':branch:sigma=0..0.937728938' in arg for arg in tr._native_options(args)[0]))

    def test_profile_parser_in_release_mirror(self):
        self.assertEqual((ROOT/'tela_runner.py').read_bytes(),
                         (ROOT/'static/release-runtime/tela_runner.py').read_bytes())
