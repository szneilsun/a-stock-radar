import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import installer


class DesktopUpdate(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.app = self.folder / "资金 雷达.exe"
        self.app.write_bytes(b"old")
        for name, value in (("target", self.app), ("updates.releases", {"newer": True, "latest": "v2.0.0"}),
                            ("updates.download", None), ("_handoff", None)):
            mock = patch("installer." + name, return_value=value)
            setattr(self, name.split(".")[-1], mock.start())
            self.addCleanup(mock.stop)

    def test_only_latest_desktop_release(self):
        with self.assertRaisesRegex(ValueError, "最新"):
            installer.install("1.0.0", "v1.0.1", 8765)
        self.releases.return_value["newer"] = False
        with self.assertRaisesRegex(ValueError, "最新"):
            installer.install("2.0.0", "v2.0.0", 8765)
        self.target.return_value = None
        with self.assertRaisesRegex(ValueError, "可写"):
            installer.install("1.0.0", "v2.0.0", 8765)
        self.download.assert_not_called()
        self._handoff.assert_not_called()

    def test_bad_download_does_not_stop_old_app(self):
        self.download.side_effect = ValueError("SHA-256")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            installer.install("1.0.0", "v2.0.0", 8765)
        self._handoff.assert_not_called()
        self.assertEqual(list(self.folder.iterdir()), [self.app])
        self.assertEqual(self.app.read_bytes(), b"old")

    @patch.object(sys, "platform", "win32")
    def test_handoff_uses_current_location(self):
        self.download.side_effect = lambda tag, folder: {"path": str(folder / "new.exe")}
        result = installer.install("1.0.0", "v2.0.0", 8765)
        app, staged, version, port = self._handoff.call_args.args
        self.assertEqual((app, staged.parent.parent, version, port), (self.app, self.folder, "2.0.0", 8765))
        self.assertEqual(result, dict(version="2.0.0", restarting=True))

    @unittest.skipUnless(sys.platform == "win32", "Windows helper")
    def test_windows_swap_and_rollback(self):
        shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        for success in (True, False):
            with self.subTest(success=success):
                stage = self.folder / (".radar-update-" + str(success))
                stage.mkdir()
                staged = stage / "new.exe"
                staged.write_bytes(b"new")
                self.app.write_bytes(b"old")
                # Use ordinary test files, not live executables. Keep File.Replace real.
                script = installer._WINDOWS.replace("$old.WaitForExit()", "")
                script = script.replace("Start-Process -FilePath $target -ArgumentList '--updated' -PassThru",
                                        "[pscustomobject]@{HasExited=$false}" if success else "$null")
                script = script.replace("Start-Process -FilePath $target", "exit 1")
                script = script.replace("Invoke-RestMethod -Uri $env:RADAR_HEALTH -TimeoutSec 1",
                                        "[pscustomobject]@{name='radar'; version='2.0.0'}")
                if not success:
                    script = script.replace("$child = $null", "$child = $null; throw 'test launch failure'")
                env = dict(os.environ, RADAR_STAGE=str(stage), RADAR_PID=str(os.getpid()),
                           RADAR_TARGET=str(self.app), RADAR_NEW=str(staged), RADAR_VERSION="2.0.0")
                result = subprocess.run([str(shell), "-NoProfile", "-NonInteractive", "-Command", script],
                                        env=env, capture_output=True, timeout=15)
                self.assertEqual(result.returncode == 0, success, result.stderr)
                self.assertEqual(self.app.read_bytes(), b"new" if success else b"old")
                self.assertEqual(stage.exists(), not success)
                if not success:
                    self.assertEqual((stage / "failed.exe").read_bytes(), b"new")

    @unittest.skipUnless(sys.platform == "darwin", "macOS helper")
    def test_mac_swap_and_rollback(self):
        for success in (True, False):
            with self.subTest(success=success):
                stage = self.folder / (".radar-update-" + str(success))
                new = stage / "AStockRadar.app"
                exe = new / "Contents/MacOS/AStockRadar"
                exe.parent.mkdir(parents=True)
                exe.symlink_to("/usr/bin/true" if success else "/usr/bin/false")
                app = self.folder / ("资金 雷达 " + str(success) + ".app")
                app.mkdir()
                (app / "original").touch()
                # Stub only the health check and relaunch; run the real filesystem operations.
                script = installer._MAC.replace('/usr/bin/open -n "$RADAR_TARGET"', ':')
                script = script.replace('/usr/bin/curl -fsS --noproxy \'*\' --max-time 1 "$RADAR_HEALTH"',
                                        "echo ok" if success else "echo failed")
                env = dict(os.environ, RADAR_STAGE=str(stage), RADAR_PID="9999999",
                           RADAR_TARGET=str(app), RADAR_NEW=str(new), RADAR_EXPECT="ok")
                result = subprocess.run(["/bin/bash", "-c", script], env=env, timeout=10)
                self.assertEqual(result.returncode, 0)
                self.assertEqual((app / "original").exists(), not success)
                self.assertEqual((app / "Contents/MacOS/AStockRadar").exists(), success)
