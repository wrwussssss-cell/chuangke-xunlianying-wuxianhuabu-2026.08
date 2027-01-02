"""Use the real UI project API, authentication, JS engine and archive writer without a listener."""
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient


class DramaMcpPersistenceTests(unittest.TestCase):
    def test_mcp_project_and_archive_round_trip_and_stale_write(self):
        root = Path(__file__).resolve().parents[1]
        sys.path.insert(0, str(root))
        self.addCleanup(sys.path.pop, 0)
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, INFINITE_CANVAS_RUNTIME_DIR=tmp, CANVAS_PASSWORD=secrets.token_urlsafe(),
            CANVAS_BASE_URL="http://127.0.0.1:43000"
        ):
            # Do not let the boot-time runtime installer edit this development checkout.
            is_dir = Path.is_dir
            with patch.object(Path, "is_dir", lambda p: p.name != "release-runtime" and is_dir(p)):
                import main
                import drama_integration as studio
                import mcp_drama_server as mcp

            base = Path(tmp)
            data = base / "data"
            output = base / "output"
            projects = data / "drama-projects"
            with patch.multiple(main, RUNTIME_DIR=tmp, DATA_DIR=str(data), OUTPUT_DIR=str(output)), \
                    patch.object(studio.projects, "DATA_DIR", str(projects)):
                # A fresh local identity, never the active canvas's credentials or cookies.
                salt, digest = main.password_hash(os.environ["CANVAS_PASSWORD"])
                main.save_auth_users({"temporary": {"salt": salt, "password_hash": digest}})
                canvas = mcp.Canvas()
                canvas.client.close()
                # Transport only. Keep the production middleware, routes and MCP login intact.
                canvas.client = TestClient(main.app, base_url=os.environ["CANVAS_BASE_URL"])
                self.addCleanup(canvas.client.close)
                self.assertEqual(canvas.client.get(mcp.PROJECTS).status_code, 401)
                calls = []
                canvas.client.event_hooks["response"].append(
                    lambda r: calls.append((r.request.method, r.request.url.path, r.status_code))
                )
                original = "林青走进客厅，轻轻关窗。"
                script = "1-1、客厅 日 内\n人物：林青\n△林青走进客厅，轻轻关上窗户。"
                added = mcp.call(canvas, "drama_append_episodes", {
                    "project_title": "隔离验收", "title": "关窗", "source": original, "kind": "小说",
                })
                self.assertNotIn("sync_warnings", added)
                pid = added["project_id"]
                eid = added["episodes"][0]["id"]
                self.assertEqual(added["rev"], 1)
                first = mcp.call(canvas, "drama_get_project_state", {"project_id": pid})
                self.assertEqual(first["episodes"][0]["id"], eid)
                stale = mcp.Context(canvas, {"project_id": pid, "rev": first["rev"]})
                edited = mcp.call(canvas, "drama_commit_episode_script", {
                    "project_id": pid, "episode_id": eid, "rev": first["rev"], "script": script,
                })
                self.assertEqual(edited["rev"], 2)
                self.assertNotIn("sync_warnings", edited)
                after = mcp.call(canvas, "drama_get_project_state", {"project_id": pid})
                self.assertEqual(after["rev"], 2)
                self.assertFalse(after["episodes"][0]["pendingPlan"])
                api_state = mcp.Context(canvas, {"project_id": pid}).project
                db_path, = projects.glob("*/prj_*.json")
                disk = json.loads(db_path.read_text(encoding="utf-8"))
                self.assertEqual(disk["studioState"], api_state)
                self.assertEqual(disk["studioRevision"], 2)
                self.assertEqual(disk["productionRevision"], 2)
                self.assertEqual(api_state["generatedOutline"][0]["originalSource"], original)
                self.assertEqual(api_state["generatedOutline"][0]["source"], script)
                self.assertEqual(api_state["episodes"][0]["adaptedScript"], script)
                archive = output / "短剧交付" / "隔离验收" / "项目档案与提示词"
                self.assertIsInstance(json.loads((archive / "bible.json").read_text(encoding="utf8")), dict)
                for path in ("人物总表.md", "场景总表.md", "关键物品表.md"):
                    self.assertTrue((archive / path).stat().st_size)
                self.assertTrue(list((archive / "提示词汇总").glob("*.md")))
                self.assertEqual(calls.count(("POST", "/api/auth/login", 200)), 1)
                self.assertEqual(calls.count(("POST", "/api/drama/workspace/sync-bible", 200)), 2)

                def snapshot():
                    return {p: p.read_bytes() for p in base.rglob("*") if p.is_file()}

                before = snapshot()
                # A second editor loaded revision 1 before the successful commit.
                stale.project["title"] = "过期编辑"
                with self.assertRaises(mcp.Failure) as conflict:
                    stale.save()
                self.assertEqual(conflict.exception.status, 409)
                self.assertEqual(calls[-1], ("PUT", mcp.PROJECTS + "/" + pid, 409))
                self.assertEqual(snapshot(), before)
                self.assertEqual(mcp.Context(canvas, {"project_id": pid}).project, api_state)


if __name__ == "__main__":
    unittest.main()
