"""Exercise the pre-delete archive using only an isolated studio and asset library."""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


class DeleteArchiveTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        self.addCleanup(sys.path.pop, 0)
        is_dir = Path.is_dir
        with patch.dict(os.environ, INFINITE_CANVAS_RUNTIME_DIR=str(root)), \
                patch.object(Path, "is_dir", lambda p: p.name != "release-runtime" and is_dir(p)):
            import main as m
        self.m = m
        self.index = root / "data/asset_library.json"
        self.library = root / "assets/library"
        paths = patch.multiple(m, ASSET_LIBRARY_PATH=str(self.index), ASSET_LIBRARY_DIR=str(self.library),
                               ASSETS_DIR=str(root / "assets"), OUTPUT_DIR=str(root / "output"),
                               OUTPUT_OUTPUT_DIR=str(root / "assets/output"), OUTPUT_INPUT_DIR=str(root / "assets/input"),
                               LOCAL_UPLOAD_DIR=str(root / "assets/uploads"), GLOBAL_LOOP=None)
        paths.start()
        self.addCleanup(paths.stop)
        self.index.parent.mkdir(parents=True, exist_ok=True)
        self.library.mkdir(parents=True, exist_ok=True)
        self.state = dict(id="a", title="同名剧", assets=[], episodes=[])

    def image(self, name, color="blue", folder="output"):
        path = self.library.parent / folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        self.m.Image.new("RGB", (16, 9), color).save(path)
        return "/assets/" + folder + "/" + name

    def items(self):
        return [item for lib in json.loads(self.index.read_bytes())["libraries"]
                for category in lib["categories"] for item in category["items"]]

    def auto(self, project="a", color="red"):
        self.m.store_drama_character(self.m.DramaCharacterArchiveRequest(
            project_id=project, asset_id="actor", version_id="v1", generation_id="g1", version=1,
            episode="第1集", name="角色", asset_role="character", url=self.image(project + ".png", color),
            drama_meta={"source_project": self.state["title"], "prompt": project + "-prompt", "voice": "轻声"}))

    def test_versions_boards_old_references_no_video_or_prompt_and_retry(self):
        actor = self.image("actor.png")
        self.state["assets"] = [
            dict(id="char", kind="character", name="女主", prompt="未采用提示词",
                 versions=[dict(id="1", url=actor, sourceKind="generated"),
                           dict(id="2", url=self.image("演员.png", "red", "input"), sourceKind="upload")]),
            dict(id="scene", kind="scene", name="山", versions=[dict(url=self.image("scene.png", "green"))]),
            dict(id="prop", kind="prop", name="表", versions=[dict(url=self.image("prop.png", "yellow"))])]
        old = dict(url=self.image("old.png", "pink"), asset="old", version="oldV", role="prop")
        self.state["episodes"] = [dict(segments=[
            dict(id="s", title="画面", storyboard=self.image("board.png", "gray"), prompt="视频提示词",
                 promptPictures=[dict(url="/api/storage-files/generated/actor.png")],
                 outputs=[dict(url="/output/video.mp4", snapshot=dict(references=[old]), refs=[old])]),
            dict(id="t", storyboard="/output/absent.png", requestRefs=[dict(url=actor + "?width=20")])])]
        self.assertEqual(self.m.archive_deleted_drama_images(self.state),
                         dict(archivedImages=6, keptImages=0, missingImages=1))
        initial = self.index.read_bytes()
        self.assertNotIn("提示词", initial.decode())
        self.assertNotIn("video.mp4", initial.decode())
        items = self.items()
        self.assertCountEqual([item["asset_role"] for item in items],
                              ["character", "character", "scene", "prop", "prop", "general"])
        for item in items:
            self.assertTrue(Path(self.m.output_file_from_url(item["url"])).is_relative_to(self.library))
        self.assertEqual(self.m.archive_deleted_drama_images(self.state),
                         dict(archivedImages=0, keptImages=6, missingImages=1))
        self.assertEqual(initial, self.index.read_bytes())

    def test_scrub_only_this_projects_auto_archive_keep_independent_material(self):
        self.auto()
        self.auto("b", "green")
        data = self.m.load_asset_library(strict=True)
        group = next(cat for cat in data["categories"] if cat.get("drama_project_id") == "a")
        _, manual = self.m.make_asset_library_item(self.m.output_file_from_url(self.image("manual.png")))
        manual["drama_meta"] = {"prompt": "手动收藏", "source_project": self.state["title"]}
        group["items"].append(manual)
        self.m.save_asset_library(data)
        before = {item["id"]: item for item in self.items()}
        # The automatic archive may be the only extant copy.
        (self.library.parent / "output/a.png").unlink()
        self.state["assets"] = [dict(id="actor", versions=[dict(id="v1", url="/output/a.png"),
            dict(id="v2", url=manual["url"]), dict(id="v3", url="/output/manual.png")])]
        self.assertEqual(self.m.archive_deleted_drama_images(self.state),
                         dict(archivedImages=0, keptImages=2, missingImages=0))
        self.assertNotIn(b"a-prompt", self.index.read_bytes())
        for item in self.items():
            if item.get("drama_archive", {}).get("project_id") == "a":
                self.assertEqual(item["drama_meta"]["voice"], "轻声")
                self.assertNotIn("prompt", item["drama_meta"])
                self.assertNotIn("prompt", item["drama_archive"])
            else:
                self.assertEqual(item, before[item["id"]])

    def test_successful_job_only_images_local_safe_and_scoped(self):
        actor = self.image("actor.png")
        board = self.image("storyboard.png", "yellow")
        self.state["assets"] = [dict(id="hero", kind="character", name="主角", versions=[])]
        job = dict(projectId="prj_a", status="succeeded", purpose="asset-image",
                   target={"targetId": "hero"}, inputSnapshot={"prompt": "任务提示词"},
                   resultMedia=[dict(url=actor), dict(url=actor + "?another=1"),
                                dict(url="/assets/%2e%2e/output/forbidden.png"), dict(url="https://example.invalid/x.png"),
                                dict(url="/output/audio.wav", mimeType="audio/wav")])
        jobs = [job, dict(job, purpose="storyboard-image", resultMedia=[dict(url=board)]),
                dict(job, purpose="storyboard", resultMedia=[dict(url=board)]),
                dict(job, purpose="video", resultMedia=[dict(url="/output/wrong-purpose.png")]),
                dict(job, projectId="prj_b", resultMedia=[dict(url="/output/other.png")]),
                dict(job, status="failed", resultMedia=[dict(url="/output/failed.png")])]
        self.assertEqual(self.m.archive_deleted_drama_images(self.state, jobs),
                         dict(archivedImages=2, keptImages=0, missingImages=0))
        self.assertCountEqual([item["asset_role"] for item in self.items()], ["character", "general"])
        self.assertNotIn("任务提示词", self.index.read_text(encoding="utf-8"))
        self.assertEqual(self.m.archive_deleted_drama_images(self.state, jobs)["keptImages"], 2)

    def test_conflicting_edit_kept_and_same_name_project_gets_own_folder(self):
        self.state["assets"] = [dict(kind="scene", versions=[dict(url=self.image("room.png"))])]
        self.m.archive_deleted_drama_images(self.state)
        self.state.update(id="b", assets=[dict(kind="prop", versions=[dict(url=self.image("card.png", "green"))])])
        concurrent = dict(json.loads(self.index.read_bytes()), updated_at=123)
        copy = self.m.shutil.copyfileobj

        def changed(source, target):
            copy(source, target)
            self.index.write_text(json.dumps(concurrent), encoding="utf-8")

        with patch.object(self.m.shutil, "copyfileobj", changed), self.assertRaises(self.m.HTTPException) as failure:
            self.m.archive_deleted_drama_images(self.state)
        self.assertEqual(failure.exception.status_code, 409)
        self.assertEqual(json.loads(self.index.read_bytes()), concurrent)
        self.assertEqual(len(list(self.library.rglob("*.png"))), 1)
        self.m.archive_deleted_drama_images(self.state)
        groups = [cat for cat in json.loads(self.index.read_bytes())["categories"] if cat.get("drama_project_id")]
        self.assertEqual({cat["drama_project_id"] for cat in groups}, {"a", "b"})
        self.assertEqual(len({cat["name"] for cat in groups}), 2)

    def test_broken_index_or_state_blocks_archive_without_overwrite(self):
        self.state["assets"] = [dict(versions=[dict(url=self.image("a.png"))])]
        for invalid in (b"{broken", b'{"libraries":[{"categories":null}]}', b'{"libraries":[]}'):
            self.index.write_bytes(invalid)
            with self.assertRaises(self.m.HTTPException):
                self.m.archive_deleted_drama_images(self.state)
            self.assertEqual(self.index.read_bytes(), invalid)
        self.index.unlink()
        with self.assertRaises(self.m.HTTPException):
            self.m.archive_deleted_drama_images(dict(self.state, episodes="bad"))
        self.assertFalse(self.index.exists())
        self.assertFalse(list(self.library.rglob("*.png")))

    def test_failed_copy_and_index_write_keep_all_original_files_and_prompts(self):
        self.auto()
        data = self.index.read_bytes()
        prior = list(self.library.rglob("*.png"))
        self.state["assets"] = [dict(versions=[dict(url=self.image("a2.png"))])]

        def incomplete(source, target):
            target.write(source.read(8))
            raise OSError("disk full")

        for failure in (patch.object(self.m.shutil, "copyfileobj", incomplete),
                        patch.object(self.m, "write_library_json", side_effect=PermissionError())):
            with failure, self.assertRaises(self.m.HTTPException):
                self.m.archive_deleted_drama_images(self.state)
            self.assertEqual(list(self.library.rglob("*.png")), prior)
            self.assertEqual(self.index.read_bytes(), data)
            self.assertTrue((self.library.parent / "output/a2.png").is_file())

    def test_commit_failure_restores_exact_index_prompts_and_files(self):
        self.auto()
        self.state["assets"] = [dict(versions=[dict(url=self.image("new.png"))])]
        # Different encoding/layout from the normal serializer to verify byte-for-byte restoration.
        original = json.dumps(json.loads(self.index.read_bytes()), ensure_ascii=True).encode("ascii")
        self.index.write_bytes(original)
        prior = set(self.library.rglob("*.png"))

        def fail_commit(result):
            self.assertEqual(result, dict(archivedImages=1, keptImages=1, missingImages=0))
            self.assertNotIn(b"a-prompt", self.index.read_bytes())
            self.assertEqual(len(self.items()), 2)
            self.assertEqual(len(list(self.library.rglob("*.png"))), 2)
            raise RuntimeError("project commit failed")

        with self.assertRaisesRegex(RuntimeError, "project commit failed"):
            self.m.archive_deleted_drama_images(self.state, before_finish=fail_commit)
        self.assertEqual(set(self.library.rglob("*.png")), prior)
        self.assertEqual(self.index.read_bytes(), original)
        self.assertEqual(set(self.index.parent.iterdir()), {self.index})

        committed = []
        result = self.m.archive_deleted_drama_images(self.state, before_finish=committed.append)
        self.assertEqual(committed, [result])
        self.assertEqual(len(self.items()), 2)
        self.assertNotIn(b"a-prompt", self.index.read_bytes())
        self.assertEqual(set(self.index.parent.iterdir()), {self.index})

    def test_failed_commit_with_no_previous_library_and_noop_callback(self):
        commits = []
        result = self.m.archive_deleted_drama_images(self.state, before_finish=commits.append)
        self.assertEqual(commits, [result])
        self.assertFalse(self.index.exists())
        self.state["assets"] = [dict(versions=[dict(url=self.image("first.png"))])]

        def fail_commit(result):
            self.assertEqual(result["archivedImages"], 1)
            self.assertTrue(self.index.is_file())
            raise OSError("task commit failed")

        with self.assertRaisesRegex(OSError, "task commit failed"):
            self.m.archive_deleted_drama_images(self.state, before_finish=fail_commit)
        self.assertFalse(self.index.exists())
        self.assertFalse(list(self.library.rglob("*.png")))
        self.assertTrue((self.library.parent / "output/first.png").is_file())


if __name__ == "__main__":
    unittest.main()
