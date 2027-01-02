import asyncio
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

source = Path(__file__).resolve().parents[1] / "一键下沉-智能体3工作区" / "auto_core.py"
spec = importlib.util.spec_from_file_location("poll_test_core", source)
core = importlib.util.module_from_spec(spec)
spec.loader.exec_module(core)


class PollPersistence(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        core.DATA_ROOT = Path(directory.name)
        self.engine = core.GenerationEngine("offline")
        self.engine.jobs["a"] = {
            "jobId": "a", "idempotencyKey": "key", "purpose": "video",
            "route": {"providerKind": "api", "providerId": "tela"},
            "status": "running", "dispatchState": "dispatched",
            "externalJobId": "remote-a", "upstreamCalls": 1, "timeline": [],
        }
        self.engine.index["key"] = "a"
        self.engine.save_jobs()
        self.client = AsyncMock()
        self.client.__aenter__.return_value = self.client
        self.engine.media_accessible = AsyncMock(return_value=(True, "ok"))
        self.engine._submit_api = AsyncMock(side_effect=AssertionError("unexpected dispatch"))
        self.engine._submit_comfy = AsyncMock(side_effect=AssertionError("unexpected dispatch"))
        self.start(patch.object(core, "canvas_client", return_value=self.client))
        self.sleep = self.start(patch.object(core.asyncio, "sleep", new_callable=AsyncMock))

    def start(self, target):
        self.addCleanup(target.stop)
        return target.start()

    def responses(self, *states):
        self.client.get.side_effect = [
            Mock(status_code=200, json=Mock(return_value={
                "status": state, "progress": {"step": i},
                "result": {"video_url": "/output/test.mp4"} if state == "succeeded" else {},
            })) for i, state in enumerate(states)
        ]

    def flaky_replace(self, failures, target="jobs.json", error=32):
        replace = os.replace

        def transient(src, dst):
            nonlocal failures
            if Path(dst).name == target and failures:
                failures -= 1
                exc = PermissionError("simulated lock")
                exc.winerror = error
                raise exc
            return replace(src, dst)

        return self.start(patch.object(core.os, "replace", side_effect=transient))

    def disk(self):
        return json.loads(self.engine.store.path("jobs").read_text(encoding="utf-8"))["a"]

    def test_windows_replace_bounded(self):
        with patch.object(core.time, "sleep") as wait:
            attempts = self.flaky_replace(4, error=5)
            self.engine.store.write("jobs", {"a": {"status": "running"}})
            self.assertEqual(attempts.call_count, 5)
            self.assertEqual(wait.call_count, 4)
            self.assertLessEqual(sum(c.args[0] for c in wait.call_args_list), 0.056)
            self.assertFalse(self.engine.store.path("jobs.tmp").exists())

    def test_windows_lock_exhausted_keeps_previous_file(self):
        with patch.object(core.time, "sleep"):
            attempts = self.flaky_replace(9, error=33)
            with self.assertRaises(PermissionError):
                self.engine.store.write("jobs", {"a": {"status": "pending"}})
            self.assertEqual(attempts.call_count, 5)
            self.assertEqual(self.disk()["status"], "running")

    def test_unrelated_io_error_does_not_spin(self):
        with patch.object(core.os, "replace", side_effect=OSError("unavailable")) as attempts:
            with self.assertRaises(OSError):
                self.engine.save_jobs()
            self.assertEqual(attempts.call_count, 1)

    async def test_running_and_final_lock_do_not_lose_original_job(self):
        self.responses("running", "succeeded")
        with self.assertLogs(core.LOG, level="WARNING") as records, patch.object(core.time, "sleep"):
            self.flaky_replace(16)
            await self.engine._poll_real("a", "/receipt/remote-a")
        self.assertEqual(len(records.records), 3)
        self.assertEqual(self.client.get.await_count, 2)
        self.client.post.assert_not_awaited()
        self.assertEqual(self.disk()["status"], "succeeded")
        self.assertEqual(self.disk()["upstreamCalls"], 1)
        self.assertEqual(len(self.disk()["mediaChecks"]), 1)
        self.assertEqual(self.disk()["resultMedia"], self.engine.jobs["a"]["resultMedia"])
        self.assertEqual(self.disk()["externalJobId"], "remote-a")
        self.assertFalse(self.engine.store.path("jobs.tmp").exists())

    async def test_final_index_write_retries_latest_data_without_requery(self):
        self.responses("succeeded")
        async def on_sleep(delay):
            if delay == 0.25:
                self.engine.index["new"] = "b"
                self.engine.jobs["b"] = {"status": "queued"}
        self.sleep.side_effect = on_sleep
        with self.assertLogs(core.LOG), patch.object(core.time, "sleep"):
            self.flaky_replace(5, target="job_index.json")
            await self.engine._poll_real("a", "/receipt/remote-a")
        self.assertEqual(self.client.get.await_count, 1)
        self.assertEqual(self.engine.store.read("job_index", {}), {"key": "a", "new": "b"})
        self.assertEqual(self.engine.store.read("jobs", {})["b"]["status"], "queued")

    async def test_failure_result_is_also_durable(self):
        self.responses("failed")
        with self.assertLogs(core.LOG), patch.object(core.time, "sleep"):
            self.flaky_replace(5)
            await self.engine._poll_real("a", "/receipt/remote-a")
        self.assertEqual(self.disk()["status"], "failed")
        self.assertEqual(self.client.get.await_count, 1)
        self.client.post.assert_not_awaited()

    async def test_expired_poll_preserves_retrieval(self):
        self.client.get.side_effect = TimeoutError("offline")
        with self.assertLogs(core.LOG), patch.object(core.time, "sleep"):
            self.flaky_replace(5)
            await self.engine._poll_real("a", "/receipt/remote-a")
        self.assertEqual(self.disk()["status"], "restorable")
        self.assertEqual(self.disk()["externalJobId"], "remote-a")
        self.client.post.assert_not_awaited()

    async def test_confirmed_order_never_reissued_when_receipt_locked(self):
        self.engine.jobs["a"].update(dispatchState="not-dispatched", externalJobId=None, upstreamCalls=0)
        async def accept(*args):
            self.flaky_replace(6)
            return "remote-a", {"externalJobId": "remote-a"}
        self.engine._submit_api.side_effect = accept
        self.responses("succeeded")
        with self.assertLogs(core.LOG), patch.object(core.time, "sleep"):
            await self.engine.real_submit("a")
            await self.engine.real_submit("a")
            await self.engine._real_poll_tasks["a"]
        self.engine._submit_api.assert_awaited_once()
        self.assertEqual(self.client.get.await_count, 1)
        self.assertEqual(self.disk()["status"], "succeeded")
        self.assertEqual(self.disk()["dispatchState"], "dispatched")
        self.assertEqual(self.disk()["upstreamCalls"], 1)

    async def test_reservation_failure_still_blocks_dispatch(self):
        self.engine.jobs["a"].update(dispatchState="not-dispatched", externalJobId=None, upstreamCalls=0)
        with patch.object(core.time, "sleep"):
            self.flaky_replace(5)
            with self.assertRaises(OSError):
                await self.engine.real_submit("a")
        self.engine._submit_api.assert_not_awaited()

    async def test_retrieve_keeps_upstream_receipt(self):
        self.responses("succeeded")
        with self.assertLogs(core.LOG), patch.object(core.time, "sleep"):
            self.flaky_replace(5)
            await self.engine.real_recover("a")
        self.assertTrue(self.disk()["retrieved"])
        self.assertEqual(self.disk()["status"], "succeeded")
        self.assertEqual(self.client.get.await_count, 1)
        self.client.post.assert_not_awaited()

    @unittest.skipUnless(os.name == "nt", "Windows sharing violation")
    async def test_real_windows_reader_releases_file_after_success(self):
        self.responses("succeeded")
        with self.engine.store.path("jobs").open("rb") as reader:
            async def release(delay):
                if delay == 0.25:
                    self.assertEqual(json.loads(reader.read())["a"]["status"], "running")
                    reader.close()
                elif delay != 2:
                    self.fail("receipt still blocked after releasing reader")
            self.sleep.side_effect = release
            with self.assertLogs(core.LOG, level="WARNING"):
                await self.engine._poll_real("a", "/receipt/remote-a")
        self.assertEqual(self.disk()["status"], "succeeded")
        self.assertEqual(self.client.get.await_count, 1)
        self.client.post.assert_not_awaited()

    async def test_persistent_io_failure_can_be_cancelled(self):
        self.responses("succeeded")
        async def interrupt(delay):
            if delay == 0.5:
                raise asyncio.CancelledError
        self.sleep.side_effect = interrupt
        with self.assertLogs(core.LOG), self.assertRaises(asyncio.CancelledError), \
                patch.object(self.engine, "save_jobs", side_effect=OSError("disk offline")):
            await self.engine._poll_real("a", "/receipt/remote-a")
        self.assertEqual(self.engine.jobs["a"]["status"], "succeeded")
        self.assertEqual(self.disk()["status"], "running")
        self.assertEqual(self.client.get.await_count, 1)
        self.client.post.assert_not_awaited()

    async def test_terminal_disk_outage_is_bounded_and_does_not_start_background_tasks(self):
        self.responses("succeeded")
        with self.assertLogs(core.LOG, level="ERROR"), \
                patch.object(self.engine, "save_jobs", side_effect=OSError("disk full")) as save, \
                patch.object(core.asyncio, "create_task", side_effect=AssertionError("extra task")):
            await self.engine._poll_real("a", "/receipt/remote-a")
        self.assertEqual(save.call_count, 5)
        self.assertEqual([c.args[0] for c in self.sleep.await_args_list], [2, 0.25, 0.5, 1.0, 2.0])
        self.assertEqual(self.engine.get("a")["status"], "succeeded")
        self.assertTrue(self.engine.get("a")["persistencePending"])
        self.assertTrue(self.engine.list_jobs({})[0]["persistencePending"])
        self.assertEqual(self.disk()["status"], "running")
        self.assertEqual(self.client.get.await_count, 1)
        self.client.post.assert_not_awaited()
        self.engine.save_jobs()
        self.assertEqual(self.disk()["status"], "succeeded")
        self.assertNotIn("persistencePending", self.disk())
        self.assertNotIn("persistencePending", self.engine.get("a"))

    async def test_accepted_order_on_persistent_lock_is_not_dispatch_failed_or_reissued(self):
        self.engine.jobs["a"].update(dispatchState="not-dispatched", externalJobId=None, upstreamCalls=0)
        async def accept(*args):
            self.flaky_replace(1000, error=5)
            return "remote-a", {"externalJobId": "remote-a"}
        self.engine._submit_api.side_effect = accept
        with self.assertLogs(core.LOG, level="ERROR"), patch.object(core.time, "sleep"), \
                patch.object(self.engine, "_start_real_poll") as poll:
            result = await self.engine.real_submit("a")
            again = await self.engine.real_submit("a")
        for job in (result, again):
            self.assertEqual(job["externalJobId"], "remote-a")
            self.assertEqual(job["dispatchState"], "dispatched")
            self.assertEqual(job["status"], "running")
            self.assertTrue(job["persistencePending"])
        self.assertEqual(self.sleep.await_count, 4)
        self.assertFalse(self.engine.job_in_flight("a"))
        self.engine._submit_api.assert_awaited_once()
        poll.assert_called_once()

    async def test_retrieval_returns_original_media_during_outage_and_reuses_version(self):
        self.responses("succeeded", "succeeded")
        with self.assertLogs(core.LOG, level="ERROR"), \
                patch.object(self.engine, "save_jobs", side_effect=OSError("disk offline")):
            first = await self.engine.real_recover("a")
        self.assertTrue(first["persistencePending"])
        self.assertEqual(first["status"], "succeeded")
        self.assertFalse(self.engine.job_in_flight("a"))
        self.assertEqual(self.sleep.await_count, 4)
        second = await self.engine.real_recover("a")
        self.assertNotIn("persistencePending", second)
        self.assertEqual(first["resultMedia"], second["resultMedia"])
        self.assertEqual(self.disk()["resultMedia"], first["resultMedia"])
        self.assertEqual(self.client.get.await_count, 2)
        self.client.post.assert_not_awaited()

    async def test_full_snapshot_flushes_other_receipts_and_stops_waiters(self):
        self.engine.jobs["b"] = {"jobId": "b", "status": "succeeded"}
        with self.assertLogs(core.LOG), patch.object(self.engine, "save_jobs", side_effect=OSError("locked")):
            with core.LOCK:
                self.assertFalse(self.engine._save_receipt("a"))
                self.assertFalse(self.engine._save_receipt("b"))
        self.assertTrue(self.engine.get("b")["persistencePending"])
        async def competing_writer(delay):
            with core.LOCK:
                self.engine.save_jobs()
        self.sleep.side_effect = competing_writer
        with patch.object(self.engine, "save_jobs", wraps=self.engine.save_jobs) as save:
            await self.engine._flush_receipt("a")
        self.assertEqual(save.call_count, 1)
        self.assertNotIn("persistencePending", self.engine.get("a"))
        self.assertNotIn("persistencePending", self.engine.get("b"))

    async def test_poll_success_does_not_wait_for_unneeded_retries(self):
        self.responses("succeeded")
        await self.engine._poll_real("a", "/receipt/remote-a")
        self.sleep.assert_awaited_once_with(2)
        self.assertNotIn("persistencePending", self.engine.get("a"))

    def test_engine_is_not_bound_to_a_previous_event_loop(self):
        async def outage():
            with core.LOCK:
                self.assertFalse(self.engine._save_receipt("a"))
            await self.engine._flush_receipt("a")
        with self.assertLogs(core.LOG, level="ERROR"), \
                patch.object(self.engine, "save_jobs", side_effect=OSError("disk offline")):
            asyncio.run(outage())
        self.assertTrue(self.engine.get("a")["persistencePending"])
        asyncio.run(self.engine._flush_receipt("a"))
        self.assertNotIn("persistencePending", self.engine.get("a"))
        self.assertEqual(self.disk()["externalJobId"], "remote-a")

    async def test_unexpected_poll_exception_is_logged(self):
        self.engine._poll_real = AsyncMock(side_effect=RuntimeError("bad data"))
        self.engine._start_real_poll("a", "/receipt/remote-a")
        task = self.engine._real_poll_tasks["a"]
        with self.assertLogs(core.LOG, level="ERROR"), self.assertRaises(RuntimeError):
            await task
        self.assertFalse(self.engine.job_in_flight("a"))


if __name__ == "__main__":
    unittest.main()
