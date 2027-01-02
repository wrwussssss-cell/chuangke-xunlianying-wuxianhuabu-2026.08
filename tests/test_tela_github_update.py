"""Offline tests for GitHub release checks, staging and switching. Never generate a video."""
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import tela_runner as tr


def archive(extra=None):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("bin/tela.exe", b"stub")
        z.writestr("bin/tela.dll", b"stub")
        if extra:
            z.writestr(extra, b"illegal")
    return buf.getvalue()


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.runner = tr.TelaRunner(tmp.name, tmp.name, lambda url: None)
        self.old = self.root / "old" / "tela.exe"
        self.old.parent.mkdir()
        self.old.write_bytes(b"prior")
        self.config = Path(self.runner.config_path)
        self.config.parent.mkdir(exist_ok=True)
        self.config.write_text(json.dumps({"tela_exe": str(self.old), "custom": 23, "presets": {"saved": True}}))
        self.before = self.config.read_bytes()
        self.file = archive()
        name = "tela-windows-x86_64-cu134.zip"
        self.asset = {"name": name, "size": len(self.file), "state": "uploaded",
                      "digest": "sha256:" + hashlib.sha256(self.file).hexdigest(),
                      "browser_download_url": tr._TELA_RELEASES + "/download/v0.6.4/" + name}
        self.meta = {"tag_name": "v0.6.4", "html_url": tr._TELA_RELEASES + "/tag/v0.6.4",
                     "prerelease": False, "draft": False, "assets": [self.asset]}
        self.current = "0.6.1"
        self.downloads = 0
        self.enterContextCompat(patch.object(tr, "_windows_variant", return_value="cu134"))
        self.enterContextCompat(patch.object(tr, "_github_open", side_effect=self.fetch))
        self.enterContextCompat(patch.object(tr, "_installed_version",
                                           side_effect=lambda p: self.current if p == self.old else "0.6.4"))

    def enterContextCompat(self, mock):
        mock.start()
        self.addCleanup(mock.stop)

    def fetch(self, url, timeout):
        if url == tr._TELA_LATEST:
            return io.BytesIO(json.dumps(self.meta).encode())
        self.assertEqual(url, self.asset["browser_download_url"])
        self.downloads += 1
        return io.BytesIO(self.file)

    def test_switch_preserves_old_program_and_all_config(self):
        offer = self.runner.check_windows_release()
        self.assertTrue(offer["available"])
        self.assertEqual(self.downloads, 0)
        result = self.runner.install_windows_release(offer)
        self.assertEqual(self.old.read_bytes(), b"prior")
        self.assertEqual(Path(result["tela_exe"]).read_bytes(), b"stub")
        self.assertEqual(json.loads(self.config.read_bytes()), {**json.loads(self.before), "tela_exe": result["tela_exe"]})
        self.assertEqual(self.runner.update_progress(), {})
        self.assertFalse(self.runner.check_windows_release()["available"])

    def test_do_not_downgrade_or_reinstall(self):
        for self.current in ["0.6.4", "0.6.11", "1.0.0"]:
            offer = self.runner.check_windows_release()
            self.assertFalse(offer["available"])
            with self.assertRaises(ValueError):
                self.runner.install_windows_release(offer)
        self.assertEqual(self.downloads, 0)

    def test_reject_bad_release_or_unverified_asset(self):
        for obj, field, value in [(self.meta, "draft", True), (self.meta, "prerelease", True),
                                  (self.meta, "tag_name", "v0.6.4/other"),
                                  (self.asset, "digest", None), (self.asset, "size", -1),
                                  (self.asset, "browser_download_url", "https://example.invalid/not-github")]:
            with patch.dict(obj, {field: value}), self.assertRaises(ValueError):
                self.runner.check_windows_release()
        self.assertEqual(self.downloads, 0)

    def test_recheck_before_download(self):
        offer = self.runner.check_windows_release()
        self.asset["digest"] = "sha256:" + "0" * 64
        with self.assertRaises(ValueError):
            self.runner.install_windows_release(offer)
        self.assertEqual(self.downloads, 0)

    def test_parallel_update_and_queued_work(self):
        offer = self.runner.check_windows_release()
        with tr._TELA_INSTALL_LOCK, self.assertRaises(tr.TelaUpdateBusy):
            self.runner.install_windows_release(offer)
        for state in ["running", "queued"]:
            self.runner._jobs["clip"] = {"status": state}
            self.assertTrue(self.runner.check_windows_release()["busy"])
            with self.assertRaises(tr.TelaUpdateBusy):
                self.runner.install_windows_release(offer)
        self.runner._jobs.clear()
        self.runner._batch = object()
        with self.assertRaises(tr.TelaUpdateBusy):
            self.runner.install_windows_release(offer)
        self.assertEqual(self.downloads, 0)

    def test_job_arrives_during_download(self):
        offer = self.runner.check_windows_release()
        def during(release, folder, progress):
            progress(10)
            self.assertEqual(self.runner.update_progress()["received"], 10)
            self.runner._jobs["clip"] = {"status": "running"}
            return folder
        with patch.object(tr, "_download_windows_release", side_effect=during), self.assertRaises(tr.TelaUpdateBusy):
            self.runner.install_windows_release(offer)
        self.assertEqual(self.config.read_bytes(), self.before)
        self.assertEqual(self.runner.update_progress(), {})

    def test_download_and_archive_failures_preserve_settings(self):
        good = self.file
        for self.file in [good[:-1], b"X" + good[1:], good + b"X", archive("../outside"), archive("C:/escape")]:
            if len(self.file) > len(good) + 1:
                self.asset.update(size=len(self.file), digest="sha256:" + hashlib.sha256(self.file).hexdigest())
            with self.assertRaises(ValueError):
                self.runner.install_windows_release(self.runner.check_windows_release())
            self.assertEqual(self.config.read_bytes(), self.before)
            self.assertFalse(list((self.root / "tools/tela").iterdir()))

    def test_network_failure_does_not_change_program(self):
        offer = self.runner.check_windows_release()
        with patch.object(tr, "_download_windows_release", side_effect=TimeoutError), self.assertRaises(TimeoutError):
            self.runner.install_windows_release(offer)
        self.assertEqual(self.config.read_bytes(), self.before)
        self.assertFalse(tr._TELA_INSTALL_LOCK.locked())

    def test_windows_detection(self):
        with patch.object(tr.subprocess, "run", return_value=Mock(stdout="sfumato tela 0.6.4 (abi v5)", stderr="", returncode=0)):
            self.assertEqual(_read_version(self.old), "0.6.4")
        for raw, variant in [("CUDA Version: 12.8", "cu128"), ("CUDA UMD Version: 13.3", "cu134")]:
            with patch.object(sys, "platform", "win32"), patch.object(tr.subprocess, "run", return_value=Mock(stdout=raw, returncode=0)):
                self.assertEqual(_select_variant(), variant)


_read_version = tr._installed_version
_select_variant = tr._windows_variant
