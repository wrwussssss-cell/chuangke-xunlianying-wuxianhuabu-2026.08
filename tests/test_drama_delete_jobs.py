"""短剧项目清理，只使用临时任务目录和模拟回包。"""
import asyncio
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "一键下沉-智能体3工作区"))
import auto_core as core
import auto_runs
import drama_auto_router as router


class ProjectTasks(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for module, attr, value in ((core, "DATA_ROOT", self.root), (auto_runs, "DATA_ROOT", self.root),
                                    (router, "_ENGINES", {})):
            p = patch.object(module, attr, value)
            p.start()
            self.addCleanup(p.stop)
        self.owner = core.owner_key("owner")
        self.own = core.Store(self.owner)
        self.other = core.Store(core.owner_key("another"))
        for store in (self.own, self.other):
            for pid in ("project", "project2"):
                key = "j" + pid
                jobs = store.read("jobs", {})
                jobs[key] = {"jobId": key, "projectId": pid, "ownerKey": store.owner, "status": "succeeded",
                             "inputSnapshot": {"prompt": "词-" + pid + "-保存"},
                             "resultMedia": [{"url": "shared.mp4"}], "receipt": {"original": "full"}}
                store.write("jobs", jobs)
                runs = store.read("runs", {})
                rid = "r" + pid
                runs[rid] = {"runId": rid, "projectId": pid, "ownerKey": store.owner, "status": "paused",
                             "items": {"i": {"generationInput": {"prompt": "词-" + pid + "-保存"}}}}
                store.write("runs", runs)
        for name in ("b_aliases", "job_index"):
            self.own.write(name, {"alias": "jproject", "keep": "jproject2"})
        self.own.write("active_runs", {"project": "rproject", "project2": "rproject2"})
        self.own.write("preflights", {"p": {"preflightId": "p", "projectId": "project"},
                                      "p2": {"preflightId": "p2", "projectId": "project2"}})
        for name in ("routes", "scopes"):
            self.own.write(name, {"project": {}, "project2": {"keep": True}})
        self.gen = core.GenerationEngine(self.owner)
        self.runs = auto_runs.RunEngine(self.owner, self.gen)
        router._ENGINES[self.owner] = self.gen, self.runs

    def snapshot(self, directory=None):
        return {p: p.read_bytes() for p in (directory or self.root).rglob("*") if p.is_file()}

    @staticmethod
    def cleanup_scope():
        return router.project_task_cleanup("owner", "project")

    def check_blocked(self, code):
        before = self.snapshot()
        with self.assertRaises(core.ApiError) as ctx:
            with self.cleanup_scope():
                self.fail("unsafe task cleanup")
        self.assertEqual(ctx.exception.code, code)
        self.assertEqual(self.snapshot(), before)

    def test_full_data_shared_references_and_cached_state(self):
        other_before = self.snapshot(self.other.dir)
        original_other = self.gen.jobs["jproject2"]
        with self.cleanup_scope() as tasks:
            self.assertEqual(tasks.jobs, [self.gen.jobs["jproject"]])
            self.assertEqual(tasks.runs, [self.runs.runs["rproject"]])
            self.assertEqual([j["resultMedia"][0]["url"] for j in tasks.other_jobs], ["shared.mp4"] * 3)
            self.assertEqual(len(tasks.other_runs), 3)
            self.assertEqual(tasks.commit(), {"jobs": 1, "runs": 1})
        self.assertIs(self.gen.jobs["jproject2"], original_other)
        self.gen.save_jobs()
        self.gen.save_routes()
        self.runs.save()
        for name, keys in {"jobs": ["jproject2"], "runs": ["rproject2"], "b_aliases": ["keep"],
                           "job_index": ["keep"], "preflights": ["p2"], "scopes": ["project2"],
                           "routes": ["project2"], "active_runs": ["project2"]}.items():
            self.assertEqual(list(self.own.read(name, None)), keys)
        self.assertNotIn("词-project-保存", str([data.decode() for data in self.snapshot(self.own.dir).values()]))
        self.assertEqual(self.snapshot(self.other.dir), other_before)
        self.assertEqual(list(router._ENGINES), [self.owner])
        with self.cleanup_scope() as tasks:
            self.assertEqual(tasks.commit(), {"jobs": 0, "runs": 0})

    def test_cold_read_no_creation_inspection_and_no_implicit_commit(self):
        router._ENGINES.clear()
        before = self.snapshot()
        with router.project_task_cleanup("new", "project") as tasks:
            self.assertEqual(tasks.commit(), {"jobs": 0, "runs": 0})
        self.assertFalse((self.root / core.owner_key("new")).exists())
        with self.cleanup_scope() as tasks:
            self.assertEqual(len(tasks.jobs), 1)
        self.assertEqual(before, self.snapshot())
        with self.cleanup_scope() as tasks:
            self.assertEqual(tasks.commit(), {"jobs": 1, "runs": 1})
        self.assertNotIn("jproject", core.GenerationEngine(self.owner).jobs)
        self.assertFalse(router._ENGINES)

    def test_abort_after_commit_restores_original_files_and_objects(self):
        before = self.snapshot()
        jobs, history = self.gen.jobs, self.runs.runs
        with self.assertRaisesRegex(RuntimeError, "project save"):
            with self.cleanup_scope() as tasks:
                tasks.commit()
                raise RuntimeError("project save")
        self.assertEqual(before, self.snapshot())
        self.assertIs(self.gen.jobs, jobs)
        self.assertIs(self.runs.runs, history)

    def test_replace_failure_rolls_back_then_retry(self):
        before, replace = self.snapshot(), os.replace

        def fail_jobs(src, dst):
            if dst == self.own.path("jobs"):
                raise PermissionError("occupied")
            replace(src, dst)

        with patch.object(os, "replace", fail_jobs), self.assertRaises(core.ApiError) as ctx:
            with self.cleanup_scope() as tasks:
                tasks.commit()
        self.assertEqual(ctx.exception.code, "TASK_CLEANUP_FAILED")
        self.assertEqual(before, self.snapshot())
        with self.cleanup_scope() as tasks:
            self.assertEqual(tasks.commit(), {"jobs": 1, "runs": 1})

    def test_unsafe_storage_blocks_before_media_changes(self):
        for store, name, raw in ((self.own, "jobs", b"{"), (self.own, "b_aliases", b"[]"),
                                 (self.own, "routes", b"{}"), (self.other, "runs", b'{"r":{}}'),
                                 (self.other, "jobs", b'{"a":1,"a":2}')):
            path = store.path(name)
            good = path.read_bytes()
            path.write_bytes(raw)
            self.check_blocked("TASK_STORE_UNAVAILABLE")
            path.write_bytes(good)

    def test_in_progress_and_in_flight(self):
        job = self.gen.jobs["jproject"]
        for state in ("queued", "running"):
            job["status"] = state
            self.gen.save_jobs()
            self.check_blocked("PROJECT_BUSY")
        job.update(status="failed", dispatchState="dispatching")
        self.gen.save_jobs()
        self.check_blocked("PROJECT_BUSY")
        job.update(dispatchState="dispatch-failed")
        self.gen.save_jobs()
        for state in auto_runs.ACTIVE:
            self.runs.runs["rproject"]["status"] = state
            self.runs.save()
            self.check_blocked("PROJECT_BUSY")
        self.runs.runs["rproject"]["status"] = "paused"
        self.runs.save()
        pending = SimpleNamespace(done=lambda: False)
        for mapping, key in ((self.gen._real_poll_tasks, "jproject"), (self.runs.tasks, "rproject")):
            mapping[key] = pending
            self.check_blocked("PROJECT_BUSY")
            del mapping[key]

        async def fake_recover(*args):
            self.check_blocked("PROJECT_BUSY")
            raise asyncio.CancelledError()

        with patch.object(self.gen, "_real_recover", fake_recover), self.assertRaises(asyncio.CancelledError):
            asyncio.run(self.gen.real_recover("jproject"))
        with self.cleanup_scope() as tasks:
            self.assertEqual(tasks.commit()["jobs"], 1)

    def test_preflight_removed_while_creating_run(self):
        async def snapshot(project_id):
            with self.cleanup_scope() as tasks:
                tasks.commit()
            return {"episodes": []}

        with patch.object(self.runs, "snapshot", snapshot), self.assertRaises(core.ApiError) as ctx:
            asyncio.run(self.runs.create({"preflightId": "p"}))
        self.assertEqual(ctx.exception.code, "PREFLIGHT_SUPERSEDED")
        self.assertEqual(set(self.runs.runs), {"rproject2"})

    def test_standalone_mock_alias_submission(self):
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()), headers={"X-Account": "standalone"})
        payload = {"projectId": "other", "jobId": "alias", "purpose": "asset-image", "providerKind": "local",
                   "payload": {"prompt": "isolated"}, "mockStatus": "succeeded"}
        result = asyncio.run(router.b_submit_job(request, payload))
        self.assertEqual(result["jobId"], "alias")
        with router.project_task_cleanup("standalone", "other") as tasks:
            self.assertEqual(tasks.commit()["jobs"], 1)
        with self.assertRaises(core.ApiError) as ctx:
            router.b_get_job(request, "alias")
        self.assertEqual(ctx.exception.code, "JOB_NOT_FOUND")

    def test_mounted_stale_page_cannot_restore_routes_or_jobs(self):
        deleted = False

        def read(project_id, account):
            if deleted:
                raise core.ApiError("PROJECT_NOT_FOUND", "已删除", 404)
            raise core.ApiError("PRODUCTION_NOT_FOUND", "未同步制作", 409)

        state = SimpleNamespace(drama_read_project=read, drama_account=lambda: "owner")
        request = SimpleNamespace(app=SimpleNamespace(state=state), cookies={})
        token = core.CANVAS_REQUEST.set(None)
        self.addCleanup(core.CANVAS_REQUEST.reset, token)
        payload = {"projectId": "project"}
        self.assertTrue(router.put_generation_routes(request, payload)["ok"])
        with self.cleanup_scope() as tasks:
            tasks.commit()
            deleted = True
        before = self.snapshot()
        for operation in (lambda: router.put_generation_routes(request, payload),
                          lambda: asyncio.run(router.create_generation_job(request, payload)),
                          lambda: asyncio.run(router.b_submit_job(request, payload))):
            with self.assertRaises(core.ApiError) as ctx:
                operation()
            self.assertEqual(ctx.exception.code, "PROJECT_NOT_FOUND")
        self.assertEqual(self.snapshot(), before)


if __name__ == "__main__":
    unittest.main()
