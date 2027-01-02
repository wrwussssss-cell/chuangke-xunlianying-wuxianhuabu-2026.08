"""Real workbench compilation, in-memory Canvas HTTP boundary. No paid calls."""
import sys
import unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import httpx

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
import mcp_drama_server as server
from drama_mcp_jobs import IMAGES, JOBS, handle


class CanvasDouble:
    def __init__(self):
        self.routes = {
            "image": dict(providerKind="gpt-image", providerId="cli", codexOnly=True, modelId="gpt-image-2"),
            "video": dict(providerKind="tela", modelId="tela-ref2va-int8", telaOptions={"megapixels": .7}),
        }
        asset = dict(id="a", kind="scene", name="老街", referenceMode="image", prompt="老街夜景", versions=[])
        seg = dict(id="s", title="街边", source="灯火阑珊。", assets=["a"], versions={}, seconds=5, outputs=[],
                   prompt="<Subject1>是老街场景。\n人物站位：灯火。\n[Shot 1]\n空镜头。",
                   promptBindingVersion=1, dialogue=[])
        ep = dict(id="e", title="第一集", confirmed=True, segments=[seg])
        self.p = dict(id=str(uuid4()), title="离线", kind="剧本", style="真人写实", ratio="9:16",
                      source="第一集 灯火阑珊。", rev=1, episodes=[ep], assets=[asset])
        self.posts = []
        self.jobs = {}
        self.retrieved = []
        self.released = []
        self.lose = self.race = self.offline = False
        self.native_duration = 5

    def records(self):
        return dict(projects=[dict(id=self.p["id"], rev=self.p["rev"], state=deepcopy(self.p))])

    def generation_routes(self):
        return self.routes

    def request(self, method, path, json=None):
        if method == "PUT":
            if json["expectedStudioRevision"] != self.p["rev"]:
                server.conflict()
            self.p = deepcopy(json["studioState"])
            return dict(data=dict(studioRevision=self.p["rev"], revision=self.p["rev"]+20,
                                  projectId="prj_"+self.p["id"].replace("-", ""), stateStored=True))
        if path == "/api/drama/workspace/sync-bible":
            return {"ok": True}
        if path == "/api/providers":
            return dict(providers=[
                dict(id="cli", protocol="codex", image_models=["gpt-image-2"]),
                dict(id="kie-training-camp", image_models=["zhenzhen-image-g-v2.5-lowprice"],
                     model_names={"zhenzhen-image-g-v2.5-lowprice": "G2.5 Image Lowprice"},
                     base_url="https://api.seedance.nz", has_key=True, read_only=True),
            ])
        if path == "/api/workflows/motion.json":
            return dict(config=dict(fields=[dict(id="frameRate", default=25)]))
        if method == "POST" and path in (IMAGES, JOBS):
            self.posts.append(json)
            if path == IMAGES:
                assert self.p["assets"][0]["imageRequest"]["key"] == json["idempotency_key"]
                self.gpt = {"id": "canvas_img_a", "status": "running"}
                accepted = {"task_id": self.gpt["id"]}
            else:
                assert json["inputRevision"] == self.p["rev"] + 20
                idx = len(self.posts)
                jid, ext = "job_"+str(idx), "tela_0"+str(idx)
                job = dict(json, jobId=jid, status="running", externalJobId=ext, receipt=dict(raw=dict(task_id=ext)))
                self.jobs[jid] = job
                accepted = {"data": job}
            if self.race:
                self.p.update(title="网页已编辑", rev=self.p["rev"] + 1)
            if self.lose:
                raise httpx.ReadTimeout("lost acceptance")
            return accepted
        if path.startswith(IMAGES+"/by-key/"):
            assert path.endswith("/"+self.posts[0]["idempotency_key"])
            if self.offline:
                raise server.Failure("test", 404)
            return self.gpt
        if path == IMAGES+"/canvas_img_a":
            return self.gpt
        if path.startswith(JOBS+"?"):
            return {"data": {"jobs": list(self.jobs.values())}}
        if path.startswith("/api/canvas-video/tela/"):
            return dict(task_id=path.rsplit("/", 1)[-1], status="succeeded", duration=self.native_duration,
                        result=dict(videos=["/output/test.mp4"]))
        if path == "/api/tela/release-batch":
            self.released.append(json["batch_id"])
            return {"ok": True, "released": True}
        if path.startswith(JOBS+"/"):
            job = self.jobs[path[len(JOBS)+1:].split("/")[0]]
            if path.endswith("/recover"):
                assert json == {"mode": "retrieve"}
                self.retrieved.append(job["jobId"])
                media = (dict(mimeType="video/mp4", url="/output/test.mp4") if job["purpose"] == "video" else
                         dict(mimeType="image/png", url="/assets/retrieved.png"))
                job.update(status="succeeded", resultMedia=[media])
            return {"data": deepcopy(job)}
        raise AssertionError((method, path))


class MediaOrders(unittest.TestCase):
    def setUp(self):
        self.canvas = CanvasDouble()

    @property
    def asset(self):
        return self.canvas.p["assets"][0]

    @property
    def segments(self):
        return self.canvas.p["episodes"][0]["segments"]

    def with_scene(self):
        self.asset.update(adopted="v1", versions=[dict(id="v1", url="/assets/scene.png",
                                                       sourceKind="generated", style="真人写实")])

    def ctx(self):
        return server.Context(self.canvas, {"project_id": self.canvas.p["id"]})

    def dispatch(self, action="submit_asset_images", **opts):
        return handle(self.ctx(), action, dict(episode_id="e", **opts))

    def test_training_alias_uses_canvas_t8_image_model_and_keeps_reserved_key(self):
        self.canvas.routes["image"] = dict(providerKind="gpt-image", providerId="kie-training-camp",
                                           modelId="zhenzhen-image-g-v2.5-lowprice", quality="high")
        order = self.dispatch()
        self.assertTrue(order["submitted"], order)
        body, = self.canvas.posts
        self.assertEqual(body["provider_id"], "kie-training-camp")
        self.assertEqual(body["quality"], "auto")
        self.assertEqual(body["idempotency_key"], order["submitted"][0]["key"])
        self.assertNotIn("base_url", body)
        self.assertNotIn("codex_only", body)

    def test_gpt_timeout_look_up_by_key_after_restart_without_reposting(self):
        self.canvas.lose = self.canvas.offline = True
        result = self.dispatch()
        self.assertTrue(result["blocked"])
        self.assertTrue(self.canvas.posts[0]["codex_only"])
        self.assertEqual(self.canvas.posts[0]["size"], "1280x720")
        self.assertEqual(self.dispatch(force_regenerate=True)["skipped_in_flight"], ["a"])
        self.canvas.offline = False
        self.canvas.gpt["status"] = "unknown"
        self.assertEqual(self.dispatch("poll_jobs")["pending"][0]["status"], "unknown")
        self.canvas.gpt.update(status="succeeded", result=dict(images=["/assets/test.png"]))
        self.assertTrue(self.dispatch("poll_jobs")["completed"][0]["adopted"])
        self.assertEqual(self.dispatch("poll_jobs")["completed"], [])
        self.assertEqual(self.dispatch()["skipped_already_has_image"], ["a"])
        self.assertEqual(self.asset["versions"][0]["sourceKind"], "generated")
        self.assertEqual(len(self.canvas.posts), 1)

    def test_two_clients_and_late_receipt_do_not_overwrite_browser(self):
        stale = self.ctx()
        self.canvas.race = True
        with self.assertRaisesRegex(server.Failure, "409"):
            self.dispatch()
        with self.assertRaisesRegex(server.Failure, "409"):
            handle(stale, "submit_asset_images", {"asset_ids": ["a"]})
        self.assertEqual(len(self.canvas.posts), 1)
        self.assertTrue(self.asset["imageRequest"]["key"])
        self.canvas.gpt.update(status="succeeded", result=dict(images=["/assets/late.png"]))
        self.assertEqual(self.dispatch("poll_jobs")["completed"][0]["asset_id"], "a")
        self.assertEqual(self.canvas.p["title"], "网页已编辑")

    def test_tela_batch_retrieve_matches_native_id_duration_and_waits_for_other_segments(self):
        self.with_scene()
        self.segments.append(dict(self.segments[0], id="s2"))
        self.canvas.lose = True
        self.assertEqual(len(self.dispatch("submit_episode_videos")["submitted"]), 2)
        batches = {body["params"]["telaOptions"]["batch_id"] for body in self.canvas.posts}
        self.assertEqual(len(batches), 1)
        self.assertEqual(len(self.dispatch("submit_episode_videos", force_regenerate=True)["skipped_in_flight"]), 2)
        self.canvas.native_duration = 3
        self.assertEqual(len(self.dispatch("poll_jobs")["pending"]), 2)
        self.assertFalse(self.canvas.retrieved)
        self.canvas.native_duration = 5
        self.canvas.jobs["job_2"]["receipt"]["raw"]["task_id"] = "tela_bad"
        report = self.dispatch("poll_jobs", release_tela=True)
        self.assertEqual(len(report["completed"]), 1)
        self.assertEqual(self.canvas.retrieved, ["job_1"])
        self.assertFalse(self.canvas.released)
        self.canvas.jobs["job_2"]["receipt"]["raw"]["task_id"] = "tela_02"
        self.dispatch("poll_jobs", release_tela=True)
        self.assertEqual(self.canvas.released, list(batches))
        self.assertEqual(self.dispatch("submit_episode_videos")["skipped_already_has_video"], ["s", "s2"])
        self.assertEqual(len(self.canvas.posts), 2)
        self.assertTrue(all(len(seg["outputs"]) == 1 for seg in self.segments))

    def test_failed_and_restorable_unified_image(self):
        self.canvas.routes["image"] = dict(providerKind="api", providerId="demo", modelId="x")
        self.assertTrue(self.dispatch()["submitted"])
        self.canvas.jobs["job_1"].update(status="failed")
        self.assertEqual(len(self.dispatch("poll_jobs")["failed"]), 1)
        self.assertTrue(self.dispatch()["blocked"])
        self.assertEqual(len(self.canvas.posts), 1)
        self.assertTrue(self.dispatch(force_regenerate=True)["submitted"])
        self.canvas.jobs["job_2"].update(status="restorable")
        self.assertTrue(self.dispatch("poll_jobs")["completed"][0]["adopted"])
        self.assertEqual(self.canvas.retrieved, ["job_2"])

    def test_unconfirmed_write_after_recovery_never_releases_tela(self):
        self.with_scene()
        self.dispatch("submit_episode_videos")
        ctx = self.ctx()
        with patch.object(ctx, "save", side_effect=server.Failure("save unavailable", 503)):
            with self.assertRaises(server.Failure):
                handle(ctx, "poll_jobs", {"release_tela": True})
        self.assertFalse(self.canvas.released)
        self.assertTrue(self.segments[0]["task"])
        self.assertEqual(len(self.dispatch("poll_jobs", release_tela=True)["completed"]), 1)
        self.assertEqual(len(self.canvas.released), 1)
        self.assertEqual(self.canvas.retrieved, ["job_1"])
        self.assertEqual(len(self.canvas.posts), 1)

    def test_late_video_preserves_new_browser_choice_and_rejects_unrelated_receipt(self):
        self.with_scene()
        self.dispatch("submit_episode_videos")
        self.segments[0].update(adopted="manual", outputs=[dict(id="manual", url="/output/manual.mp4")])
        self.canvas.p["rev"] += 1
        job = self.canvas.jobs["job_1"]
        job.update(status="succeeded", externalJobId="tela_02",
                   resultMedia=[dict(mimeType="video/mp4", url="/output/late.mp4")])
        self.assertTrue(self.dispatch("poll_jobs")["pending"])
        job["externalJobId"] = "tela_01"
        self.assertFalse(self.dispatch("poll_jobs")["completed"][0]["adopted"])
        self.assertEqual(self.segments[0]["adopted"], "manual")
        self.assertEqual(len(self.segments[0]["outputs"]), 2)

    def test_preflight_blocks_unready_or_stale_prompt_before_any_post(self):
        self.assertTrue(self.dispatch("submit_episode_videos")["blocked"])
        self.with_scene()
        self.segments[0]["promptStyle"] = "3D 漫剧"
        self.assertTrue(self.dispatch("submit_episode_videos")["blocked"])
        self.assertEqual(self.canvas.posts, [])

    def test_same_submission_compiler_for_comfy_colab_chenyu_api(self):
        for provider in ("comfyui", "colab-tela", "chenyu", "cloud"):
            with self.subTest(provider=provider):
                self.canvas = CanvasDouble()
                self.with_scene()
                if provider == "comfyui":
                    route = dict(providerKind="comfyui", name="motion.json",
                                 bind=dict(ref0="img", seconds="sec", prompt="txt", fps="frameRate"))
                else:
                    route = dict(providerKind="api", providerId=provider, modelId="H3")
                self.canvas.routes["video"] = route
                order = self.dispatch("submit_episode_videos")
                self.assertEqual(len(order["submitted"]), 1, order)
                body = self.canvas.posts[0]
                self.assertIn("<Picture 1>", body["prompt"])
                self.assertEqual(body["referenceImages"][0]["versionId"], "v1")
                if provider == "comfyui":
                    self.assertEqual(body["params"]["fps"], 25)
                    self.assertEqual(body["params"]["workflowBindings"], route["bind"])
                else:
                    self.assertEqual(body["route"]["providerId"], provider)
                    if provider == "colab-tela":
                        self.assertNotIn("batch_id", body["params"]["telaOptions"])


if __name__ == "__main__":
    unittest.main()
