"""Stage an official desktop release beside the running app before handing off."""

import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import updates


def target():
    if not getattr(sys, "frozen", False) or "--no-browser" in sys.argv:
        return None
    exe = Path(sys.executable).resolve()
    if sys.platform == "darwin":
        app = exe.parents[2]
        if (app.suffix != ".app" or exe != app / "Contents/MacOS/AStockRadar"
                or "AppTranslocation" in app.parts or app.parts[1] == "Volumes"):
            return None
    elif sys.platform == "win32" and exe.suffix.lower() == ".exe":
        app = exe
    else:
        return None
    return app if os.access(app.parent, os.W_OK) and os.access(app, os.W_OK) else None


def _mac_stage(image, folder, version):
    mount = folder / "volume"
    mount.mkdir()
    staged = folder / "AStockRadar.app"

    def run(*args):
        subprocess.run(args, check=True, timeout=90, capture_output=True)

    try:
        run("/usr/bin/hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, image)
        try:
            run("/usr/bin/ditto", mount / "AStockRadar.app", staged)
        finally:
            run("/usr/bin/hdiutil", "detach", mount)
        run("/usr/bin/codesign", "--verify", "--deep", "--strict", staged)
        with (staged / "Contents/Info.plist").open("rb") as f:
            info = plistlib.load(f)
        if (info.get("CFBundleIdentifier") != "com.szneilsun.astockradar"
                or info.get("CFBundleShortVersionString") != version
                or not os.access(staged / "Contents/MacOS/AStockRadar", os.X_OK)):
            raise ValueError("应用标识或版本不匹配，未替换当前应用")
    except (subprocess.SubprocessError, plistlib.InvalidFileException) as exc:
        raise ValueError("磁盘映像或应用校验失败，未替换当前应用") from exc
    image.unlink()
    return staged


# Paths come from the running executable and our private staging directory,
# never from the browser. The helpers survive shutdown and keep a rollback copy.
_MAC = r'''
set -eu
cd "$RADAR_STAGE"
touch ready
while kill -0 "$RADAR_PID" 2>/dev/null; do sleep 1; done
if ! mv "$RADAR_TARGET" previous.app; then
    /usr/bin/open -n "$RADAR_TARGET"
    exit 1
fi
if mv "$RADAR_NEW" "$RADAR_TARGET"; then
    (cd / && exec "$RADAR_TARGET/Contents/MacOS/AStockRadar" --updated) &
    child=$!
    for i in {1..60}; do
        if /usr/bin/curl -fsS --noproxy '*' --max-time 1 "$RADAR_HEALTH" | grep -Fq "$RADAR_EXPECT"; then
            cd /
            rm -rf "$RADAR_STAGE"
            exit 0
        fi
        kill -0 "$child" 2>/dev/null || break
        sleep 1
    done
    kill "$child" 2>/dev/null || true
    wait "$child" || true
    mv "$RADAR_TARGET" failed.app
fi
mv previous.app "$RADAR_TARGET"
/usr/bin/open -n "$RADAR_TARGET"
'''

_WINDOWS = r'''
$ErrorActionPreference = 'Stop'
$target = $env:RADAR_TARGET
$backup = Join-Path $env:RADAR_STAGE 'previous.exe'
$old = Get-Process -Id $env:RADAR_PID
[IO.File]::WriteAllText((Join-Path $env:RADAR_STAGE 'ready'), 'ready')
$old.WaitForExit()
for ($i=0; $i -lt 60; $i++) {
    try {
        [IO.File]::Replace($env:RADAR_NEW, $target, $backup)
        break
    } catch {
        if ($i -eq 59) { Start-Process -FilePath $target; exit 1 }
        Start-Sleep -Milliseconds 500
    }
}
$ok = $false
try {
    $child = Start-Process -FilePath $target -ArgumentList '--updated' -PassThru
    for ($i=0; $i -lt 60 -and !$child.HasExited; $i++) {
        try {
            $info = Invoke-RestMethod -Uri $env:RADAR_HEALTH -TimeoutSec 1
            if ($info.name -eq 'radar' -and $info.version -eq $env:RADAR_VERSION) {
                $ok = $true
                break
            }
        } catch {}
        Start-Sleep -Seconds 1
    }
} finally {
    if (!$ok) {
        if ($child -and !$child.HasExited) {
            & "$env:SystemRoot\System32\taskkill.exe" /PID $child.Id /T /F
            $child.WaitForExit()
        }
        [IO.File]::Replace($backup, $target, (Join-Path $env:RADAR_STAGE 'failed.exe'))
        Start-Process -FilePath $target
    } else {
        Remove-Item -LiteralPath $env:RADAR_STAGE -Recurse -Force
    }
}
'''


def _handoff(app, staged, version, port):
    folder = staged.parent
    env = dict(os.environ, RADAR_STAGE=str(folder), RADAR_TARGET=str(app), RADAR_NEW=str(staged),
               RADAR_PID=str(os.getpid()), RADAR_VERSION=version, PYINSTALLER_RESET_ENVIRONMENT="1",
               RADAR_HEALTH=f"http://127.0.0.1:{port}/api/version",
               RADAR_EXPECT=f'"name":"radar","version":"{version}"')
    if sys.platform == "win32":
        shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        cmd = [str(shell), "-NoProfile", "-NonInteractive", "-Command", _WINDOWS]
        options = dict(creationflags=subprocess.CREATE_NO_WINDOW)
    else:
        cmd = ["/bin/bash", "-c", _MAC]
        options = dict(start_new_session=True)
    helper = subprocess.Popen(cmd, env=env, cwd=app.parent, stdin=subprocess.DEVNULL,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **options)
    for _ in range(150):
        if helper.poll() is not None:
            break
        if (folder / "ready").is_file():
            return
        time.sleep(0.1)
    if helper.poll() is None:
        helper.terminate()
        helper.wait()
    raise ValueError("更新助手未能启动，当前程序保持运行，请手动下载")


def install(current, tag, port):
    app = target()
    if not app:
        raise ValueError("请将桌面版安装到可写目录后再更新")
    release = updates.releases(current)
    if not release["newer"] or tag != release["latest"]:
        raise ValueError("仅可安装最新正式版，请重新检查更新")
    folder = Path(tempfile.mkdtemp(prefix=".radar-update-", dir=app.parent))
    try:
        staged = Path(updates.download(tag, folder)["path"])
        if sys.platform == "darwin":
            staged = _mac_stage(staged, folder, tag[1:])
        _handoff(app, staged, tag[1:], port)
    except Exception:
        if not os.path.ismount(folder / "volume"):
            shutil.rmtree(folder, ignore_errors=True)
        raise
    return dict(version=tag[1:], restarting=True)
