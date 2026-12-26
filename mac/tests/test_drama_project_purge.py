"""Exercise actual studio HTTP routes against a fresh temporary data and media tree."""
import json
import os
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

import httpx
from PIL import Image


class ProjectPurge(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = self.root = Path(temp.name)
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        self.addCleanup(sys.path.pop, 0)
        is_dir = Path.is_dir
        with patch.dict(os.environ, INFINITE_CANVAS_RUNTIME_DIR=str(root)), \
                patch.object(Path, "is_dir", lambda p: p.name != "release-runtime" and is_dir(p)):
            import main
            import drama_integration as studio
        self.app, self.studio = main, studio
        self.owner = "test-owner"
        self.out = root / "assets/output"
        self.out.mkdir(exist_ok=True, parents=True)
        self.history = root / "history.json"
        self.index = root / "data/asset_library.json"
        task_root = root / "data/drama-jobs"
        for context in (
            patch.multiple(main, RUNTIME_DIR=str(root), DATA_DIR=str(root / "data"),
                           OUTPUT_DIR=str(root / "output"), ASSETS_DIR=str(root / "assets"),
                           OUTPUT_OUTPUT_DIR=str(self.out), LOCAL_UPLOAD_DIR=str(root / "assets/uploads"),
                           OUTPUT_INPUT_DIR=str(root / "assets/input"), ASSET_LIBRARY_PATH=str(self.index),
                           ASSET_LIBRARY_DIR=str(root / "assets/library"), HISTORY_FILE=str(self.history),
                           CANVAS_DIR=str(root / "data/canvases"), GLOBAL_LOOP=None,
                           auth_user_from_token=lambda token: self.owner),
            patch.object(studio.projects, "DATA_DIR", str(root / "data/drama-projects")),
            patch.object(studio.auto_core, "DATA_ROOT", task_root),
            patch.object(studio.auto_runs, "DATA_ROOT", task_root),
            patch.object(studio.generation, "_ENGINES", {}),
        ):
            context.start()
            self.addCleanup(context.stop)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app),
                                        base_url="http://testserver", headers={"origin": "http://testserver"})
        self.addAsyncCleanup(self.client.aclose)
        self.cid, self.second = str(uuid.uuid4()), str(uuid.uuid4())
        self.base = "/api/drama/studio-projects/"
        self.url = self.base + self.cid
        self.action = self.url + "?purge=true&expected=1"
        self.videos = ["first.mp4", "version2.mp4", "shared.mp4", "canvas.mp4", "unverified.mp4"]
        for filename in self.videos:
            (self.out / filename).write_bytes(filename.encode())
        Image.new("RGB", (4, 3), "red").save(self.out / "scene.png")
        self.body = self.snapshot(self.cid, self.videos)
        saved = await self.client.put(self.url, json=self.body)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertTrue(saved.json()["data"]["supportsPurge"])
        self.pid = saved.json()["data"]["projectId"]
        self.project = Path(studio.projects.owner_dir(self.owner)) / (self.pid + ".json")
        self.store = studio.auto_core.Store(studio.auto_core.owner_key(self.owner))
        self.jobs = {str(i): {"projectId": self.pid, "jobId": str(i), "purpose": "video",
                              "status": "succeeded", "ownerKey": self.store.owner,
                              "inputSnapshot": {"prompt": "test-only-prompt"},
                              "resultMedia": [{"url": "/assets/output/" + name}]}
                     for i, name in enumerate(self.videos[:-1])}
        self.store.write("jobs", self.jobs)

    def snapshot(self, cid, names):
        assets = [dict(id="a", name="客厅", kind="scene", prompt="scene-prompt",
                       versions=[dict(id="v", url="/assets/output/scene.png", sourceKind="generated")])]
        segments = [dict(id="s", prompt="test-only-prompt", refs=[],
                         outputs=[dict(url="/assets/output/" + n) for n in names])]
        episodes = [dict(id="ep", title="开场", segments=segments)]
        info = dict(id=cid, title="同名项目", rev=1)
        return {"schema": "dramab.handoff.v1", "project": info, "sourceText": "原文",
                "episodes": episodes, "assets": assets, "expectedStudioRevision": 0,
                "studioState": dict(**info, source="原文", assets=assets, episodes=episodes)}

    async def test_delete_all_versions_protect_shared_and_block_resurrection(self):
        other = self.snapshot(self.second, ["shared.mp4"])
        res = await self.client.put(self.base + self.second, json=other)
        self.assertEqual(res.status_code, 200, res.text)
        canvas = Path(self.app.CANVAS_DIR) / "normal.json"
        canvas.parent.mkdir(exist_ok=True, parents=True)
        canvas.write_text('{"video":"/output/canvas.mp4"}')
        recovery = self.project.with_name("studio-recovery-applied-01.json")
        recovery.write_text(json.dumps([self.body, other]))
        self.history.write_text(json.dumps([{"prompt": "private", "videos": ["/assets/output/first.mp4"]},
                                            {"prompt": "keep", "images": ["/assets/output/other.png"]}]))
        prompt = dict(project_id=self.cid, project_title="同名项目",
                      items=[dict(kind="video", name="片段", text="test-only-prompt")])
        delivery = await self.client.post("/api/drama/delivery/prompts", json=prompt)
        self.assertEqual(delivery.status_code, 200, delivery.text)
        package = Path(delivery.json()["folder"])
        files = [f for f in package.rglob("*") if f.is_file()]
        self.assertGreaterEqual(len(files), 2)
        res = await self.client.delete(self.action)
        self.assertEqual(res.status_code, 200, res.text)
        result = res.json()["data"]
        self.assertTrue(result["purged"])
        self.assertEqual(result["deletedVideos"], 2)
        self.assertEqual(result["archivedImages"], 1)
        self.assertEqual(result["keptVideos"], 3)
        self.assertTrue(all(not f.exists() for f in files))
        self.assertEqual({f.name for f in self.out.glob("*.mp4")}, set(self.videos[2:]))
        self.assertTrue((self.out / "scene.png").exists())
        self.assertEqual(len(list((self.root / "assets/library").rglob("*.png"))), 1)
        self.assertEqual(json.loads(recovery.read_text("utf8")), [other])
        self.assertEqual([r["prompt"] for r in json.loads(self.history.read_text("utf8"))], ["keep"])
        self.assertNotIn("prompt", self.project.read_text("utf8"))
        self.assertFalse(self.store.read("jobs", {}))
        self.assertEqual((await self.client.delete(self.action)).json(), res.json())
        self.assertEqual((await self.client.put(self.url, json=self.body)).status_code, 409)
        self.assertEqual((await self.client.post("/api/drama/delivery/prompts", json=prompt)).status_code, 409)
        rows = (await self.client.get(self.base.rstrip("/"))).json()["data"]["projects"]
        rows = {r["id"]: r for r in rows}
        self.assertTrue(rows[self.cid]["purged"])
        self.assertIsNone(rows[self.cid]["state"])
        self.assertEqual(rows[self.second]["state"], other["studioState"])

    async def test_legacy_generated_image_history_only(self):
        uploaded = self.out / "upload.png"
        Image.new("RGB", (8, 8), "blue").save(uploaded)
        state = self.body["studioState"]
        state["rev"] = self.body["project"]["rev"] = 2
        self.body["expectedStudioRevision"] = 1
        state["assets"][0]["versions"].append(dict(id="v2", url="/assets/output/upload.png", sourceKind="upload"))
        res = await self.client.put(self.url, json=self.body)
        self.assertEqual(res.status_code, 200, res.text)
        keep = dict(images=["/assets/output/upload.png"], prompt="unrelated-upload")
        self.history.write_text(json.dumps([dict(images=["/assets/output/scene.png"], prompt="old-image"), keep]))
        self.store.write("jobs", {})
        res = await self.client.delete(self.url + "?purge=true&expected=2")
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(json.loads(self.history.read_text("utf8")), [keep])
        self.assertTrue(uploaded.exists())
        self.assertTrue((self.out / "scene.png").exists())
        self.assertEqual(res.json()["data"]["archivedImages"], 2)
        self.assertEqual(res.json()["data"]["deletedVideos"], 0)
        self.assertEqual(len(list(self.out.glob("*.mp4"))), len(self.videos))

    async def test_no_delete_for_untrusted_paths_and_shared_image(self):
        upload = self.root / "assets/uploads/home.mp4"
        upload.parent.mkdir(parents=True, exist_ok=True)
        upload.write_bytes(b"private")
        linked = self.out / "linked.mp4"
        os.link(upload, linked)
        self.jobs["0"]["resultMedia"] = [
            dict(url="/assets/uploads/home.mp4"), dict(url="/assets/output/linked.mp4"),
            dict(url="/assets/output/%2e%2e/uploads/home.mp4"), dict(url="https://example.invalid/x.mp4")]
        self.store.write("jobs", self.jobs)
        row = dict(images=["/assets/output/scene.png"], prompt="shared-image")
        self.history.write_text(json.dumps([row]))
        res = await self.client.put(self.base + self.second, json=self.snapshot(self.second, []))
        self.assertEqual(res.status_code, 200, res.text)
        res = await self.client.delete(self.action)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(json.loads(self.history.read_text("utf8")), [row])
        self.assertTrue(upload.exists() and linked.exists() and (self.out / "first.mp4").exists())

    async def test_conflict_busy_and_failed_writes(self):
        self.assertEqual((await self.client.delete(self.url)).status_code, 409)
        self.assertEqual((await self.client.delete(self.url + "?purge=true&expected=9")).status_code, 409)
        self.assertEqual((await self.client.delete(self.action, headers={"origin": "https://other.invalid"})).status_code, 403)
        self.jobs["0"]["status"] = "running"
        self.store.write("jobs", self.jobs)
        res = await self.client.delete(self.action)
        self.assertEqual(res.status_code, 409, res.text)
        self.jobs["0"]["status"] = "succeeded"
        self.store.write("jobs", self.jobs)
        before = self.project.read_bytes()
        index = self.index.read_bytes() if self.index.exists() else None
        for target, name in [(self.app, "archive_deleted_drama_images"), (self.studio.projects, "save_project")]:
            with patch.object(target, name, side_effect=OSError("simulated disk failure")):
                res = await self.client.delete(self.action)
            self.assertEqual(res.status_code, 503, res.text)
            self.assertEqual(before, self.project.read_bytes())
            self.assertEqual(self.store.read("jobs", {}), self.jobs)
            self.assertEqual(self.index.read_bytes() if self.index.exists() else None, index)
            self.assertFalse(list((self.root / "assets/library").rglob("*.png")))
            self.assertTrue(all((self.out / n).exists() for n in self.videos))
            self.assertFalse(list(self.root.rglob(".purge-*")))


if __name__ == "__main__":
    unittest.main()
