"""Deletion plans for fixed-folder drama exports. Everything runs under a temporary runtime."""
import json
import os
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch


class DeleteDeliveryTests(unittest.TestCase):
    def setUp(self):
        runtime = tempfile.TemporaryDirectory()
        self.addCleanup(runtime.cleanup)
        root = self.root = Path(runtime.name)
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        self.addCleanup(sys.path.pop, 0)
        is_dir = Path.is_dir
        with patch.dict(os.environ, INFINITE_CANVAS_RUNTIME_DIR=str(root)), \
                patch.object(Path, "is_dir", lambda p: p.name != "release-runtime" and is_dir(p)):
            import main as app
        self.app = app
        self.out = root / "assets/output"
        self.out.mkdir(parents=True, exist_ok=True)
        self.video = self.out / "sample.mp4"
        self.video.write_bytes(b"sample-video")
        (self.out / "character.png").write_bytes(b"sample-image")
        dirs = patch.multiple(app, RUNTIME_DIR=str(root), DATA_DIR=str(root / "data"),
                              OUTPUT_DIR=str(root / "output"), ASSETS_DIR=str(root / "assets"),
                              OUTPUT_OUTPUT_DIR=str(self.out))
        dirs.start()
        self.addCleanup(dirs.stop)
        auth = app.AUTH_USER_CONTEXT.set("test-account")
        self.addCleanup(app.AUTH_USER_CONTEXT.reset, auth)
        guard = patch.object(app, "ensure_drama_not_deleted", create=True)
        self.guard = guard.start()
        self.addCleanup(guard.stop)
        self.project = {"id": str(uuid.uuid4()), "title": "重名项目",
                        "episodes": [{"title": "开端", "segments": [{"title": "出发", "source": "风吹过。", "prompt": "开门。"}]}],
                        "assets": [{"name": "小安", "kind": "character", "prompt": "小安设定图"}],
                        "bible": {"episodes": ["开端"], "updatedAt": "2026-12-01T12:00:00.000Z"}}
        self.delivery = root / "output" / "短剧交付"

    def params(self, project=None):
        project = project or self.project
        return dict(project_title=project["title"], project_id=project["id"])

    def prompts(self, project=None):
        app = self.app
        payload = app.PromptDeliveryRequest(**self.params(project), items=[
            dict(kind="character", name="小安", text="小安设定图"),
            dict(kind="video", name="第01集_开端_P01_出发", text="开门。"),
            dict(kind="script", name="第01集_开端", text="第01集_开端_P01_出发\n风吹过。"),
        ])
        return Path(app.export_drama_prompts(payload)["folder"])

    def media(self, project=None):
        app = self.app
        payload = app.DramaDeliveryExportRequest(**self.params(project), items=[
            dict(url="/assets/output/sample.mp4", subfolder="第01集_开端", name="P01_出发_版本1.mp4"),
            dict(url="/assets/output/character.png", subfolder="资产参考图", name="人物_小安.png"),
        ], manifest={"project": "重名项目"})
        return Path(app.export_drama_delivery_local_sync(payload)["project_folder"])

    def workspace(self, project=None):
        app = self.app
        payload = app.DramaWorkspaceSyncRequest(**self.params(project), files=[
            dict(path="bible.json", content=json.dumps(self.project["bible"], ensure_ascii=False, indent=2)),
            dict(path="人物总表.md", content="小安"),
            dict(path="提示词汇总/第01集.md", content="第1集"),
        ])
        return Path(app.sync_drama_workspace_bible_sync(payload)["folder"])

    def plan(self, **overrides):
        return self.app.plan_drama_delivery_cleanup({**self.project, **overrides}, {self.video})

    def test_owned_files_across_rename_and_other_account_are_isolated(self):
        folder = self.media()
        workspace = self.workspace()
        package = self.prompts()
        changed = next((package / "视频提示词").glob("*.txt"))
        changed.write_text("被编辑", encoding="utf-8")
        (folder / "我的笔记.md").write_text("私人文件", encoding="utf-8")
        other = self.media({**self.project, "id": str(uuid.uuid4())})
        self.assertNotEqual(folder, other)
        token = self.app.AUTH_USER_CONTEXT.set("other-account")
        try:
            self.assertFalse(self.plan()[0])
            third = self.media()
        finally:
            self.app.AUTH_USER_CONTEXT.reset(token)
        files, retained = self.plan(title="新名称")
        self.assertEqual(retained, 1)
        self.assertIn(workspace / "bible.json", files)
        self.assertIn(folder / "交付清单.json", files)
        self.assertIn(folder / "第01集_开端/P01_出发_版本1.mp4", files)
        self.assertIn(package / "提取清单.md", files)
        self.assertNotIn(changed, files)
        self.assertTrue(all(p.is_file() and p.is_relative_to(folder) for p in files))
        for path in files:
            path.unlink()
        self.app.forget_drama_delivery_files(files)
        self.assertTrue((folder / "资产参考图/人物_小安.png").exists())
        self.assertTrue((folder / "我的笔记.md").exists())
        self.assertTrue(changed.exists())
        self.assertTrue(self.video.exists())
        for path in (other, third):
            self.assertTrue((path / "第01集_开端/P01_出发_版本1.mp4").exists())
        self.assertFalse(self.plan()[0])

    def test_legacy_requires_matching_contents_and_unambiguous_title(self):
        old = {**self.project, "id": ""}
        folder = self.media(old)
        package = self.prompts(old)
        workspace = self.workspace(old)
        video = folder / "第01集_开端/P01_出发_版本1.mp4"
        files, retained = self.plan()
        self.assertIn(video, files)
        self.assertIn(workspace / "bible.json", files)
        self.assertNotIn(workspace / "人物总表.md", files)
        self.assertIn(package / "提取清单.md", files)
        self.assertEqual(len([p for p in files if package in p.parents]), 4)
        self.assertGreater(retained, 0)
        self.assertFalse(self.plan(_deliverySharedTitle=True)[0])
        video.write_bytes(b"changed-clip")
        (workspace / "bible.json").write_text("{}", encoding="utf-8")
        next((package / "视频提示词").glob("*.txt")).write_text("edited", encoding="utf-8")
        self.assertFalse(self.plan()[0])

    def test_corrupt_ledger_never_falls_back_to_name_or_content(self):
        self.media()
        ledger = self.root / "data/drama-delivery-index.json"
        content = json.loads(ledger.read_text(encoding="utf-8"))
        content["entries"]["../outside.txt"] = next(iter(content["entries"].values()))
        ledger.write_text(json.dumps(content), encoding="utf-8")
        files, retained = self.plan()
        self.assertFalse(files)
        self.assertGreater(retained, 0)
        with self.assertRaises(self.app.HTTPException):
            self.prompts()

    def test_legacy_workspace_only_exact_files_from_the_fixed_layout(self):
        folder = self.workspace({**self.project, "id": ""})
        name = "提示词汇总/第01集_开端_分段与视频提示词.md"
        (folder / name).write_bytes("分镜原文".encode())
        expected = {name: "分镜原文", "人物总表.md": "小安", "提示词汇总/第01集.md": "第1集",
                    "../笔记.md": "笔记", "我的笔记.md": "笔记"}
        (folder / "我的笔记.md").write_text("笔记", encoding="utf-8")
        (folder.parent / "笔记.md").write_text("笔记", encoding="utf-8")
        files, skipped = self.plan(_workspaceExpected=expected)
        self.assertEqual(files, {folder / name, folder / "人物总表.md", folder / "bible.json"})
        self.assertGreater(skipped, 0)
        (folder / name).write_bytes("用户修订".encode())
        self.assertNotIn(folder / name, self.plan(_workspaceExpected=expected)[0])
        self.assertFalse(self.plan(_workspaceExpected=expected, _deliverySharedTitle=True)[0])

    def test_hard_link_and_changed_video_preserved(self):
        folder = self.media()
        clip = folder / "第01集_开端/P01_出发_版本1.mp4"
        os.link(clip, self.root / "linked.mp4")
        self.assertNotIn(clip, self.plan()[0])
        (self.root / "linked.mp4").unlink()
        clip.write_bytes(b"changed-clip")
        self.assertNotIn(clip, self.plan()[0])

    def test_late_exports_are_rejected_before_writing(self):
        self.guard.side_effect = self.app.HTTPException(status_code=409, detail="已删除")
        for fn in (self.media, self.prompts, self.workspace):
            with self.assertRaises(self.app.HTTPException):
                fn()
        self.assertFalse(self.delivery.exists())


if __name__ == "__main__":
    unittest.main()
