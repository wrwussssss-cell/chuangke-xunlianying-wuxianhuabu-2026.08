"""Local settings only. No account or upstream network is required."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock, Mock, patch


class LocalCliTests(unittest.TestCase):
    def setUp(self):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        self.addCleanup(sys.path.pop, 0)
        import main
        self.app = main
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name)
        env = patch.dict(os.environ, {"CODEX_HOME": str(self.home)})
        env.start()
        self.addCleanup(env.stop)

    def test_relocated_home_respects_explicit_override_and_never_copies_credentials(self):
        with patch.object(self.app, 'codex_env_value', return_value=''):
            self.assertEqual(self.app.gpt_image_2_skill_auth_file(), str(self.home / 'auth.json'))
        with patch.object(self.app, 'codex_env_value', return_value='custom.json'):
            self.assertEqual(self.app.gpt_image_2_skill_auth_file(), 'custom.json')
        self.assertFalse(list(self.home.iterdir()))

    def test_local_model_list_excludes_internal_entries_and_refreshes_on_change(self):
        cache = self.home / 'models_cache.json'
        m = self.app
        self.assertEqual(m.codex_model_for_exec(m.codex_chat_choices()[0]), '')
        custom = ['gpt-special']
        cache.write_text('{"models":', encoding='utf-8')
        self.assertEqual(m.codex_chat_choices(custom), custom)
        self.assertEqual(m.codex_chat_choices(['gpt-5.5']), ['gpt-5.5'])
        def populate(slug):
            values = [{"slug": slug, "visibility": "list"}] * 2
            for item in ({"slug": "gpt-99", "visibility": "hide"}, None,
                         {"slug": "--help", "visibility": "list"}, {"slug": "gpt-image-2", "visibility": "list"}):
                values.append(item)
            cache.write_text(json.dumps({"models": values}), encoding='utf-8')
        populate("gpt-6.1-test")
        self.assertEqual(m.codex_models_payload()['chat_models'], ['gpt-6.1-test'])
        self.assertEqual(m.codex_chat_choices(['gpt-5.5']), ['gpt-6.1-test'])
        self.assertEqual(m.codex_image_main_model(), 'gpt-6.1-test')
        self.assertEqual(m.codex_chat_choices(custom), custom)
        populate("gpt-5.5")
        self.assertEqual(m.codex_chat_choices(), ['gpt-5.5'])
        self.assertEqual(m.codex_models_payload()['image_models'], ['gpt-image-2'])


class WireTests(unittest.IsolatedAsyncioTestCase):
    async def test_deepseek_sends_one_user_message_with_text_and_optional_images(self):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        self.addCleanup(sys.path.pop, 0)
        import main as m
        response = Mock(content=b'{}')
        response.json.return_value = {'choices': [{'message': {'content': 'ok'}}]}
        post = AsyncMock(return_value=response)
        with (patch.object(m, 'get_api_provider', return_value={'protocol':'openai'}),
              patch.object(m, 'resolve_chat_provider', return_value=('https://api.deepseek.com', {}, 'deepseek-flash')),
              patch.object(m, 'media_reference_to_url', return_value='data:image/png;base64,AA=='),
              patch.object(m.httpx.AsyncClient, 'post', post)):
            for images in [[], ['data:image/png;base64,AA==']]:
                payload = m.CanvasLLMRequest(provider='deepseek', message='规则\n\n正文', messages=[],
                                             images=images, system_prompt='', structured_plan=True, allow_thinking=True)
                await m.canvas_llm(payload)
                body = post.await_args.kwargs['json']
                self.assertEqual(body['thinking'], {'type': 'enabled'})
                self.assertEqual(body['reasoning_effort'], 'high')
                self.assertEqual([msg['role'] for msg in body['messages']], ['user'])
                content = body['messages'][0]['content']
                if images:
                    self.assertEqual(content[1]['type'], 'image_url')
                    content = content[0]['text']
                self.assertEqual(content, payload.message)


if __name__ == '__main__':
    unittest.main()
