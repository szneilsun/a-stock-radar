"""Opt-in local download of verified assets from the project's private releases."""

import hashlib
import json
import platform
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = "szneilsun/a-stock-radar"
RELEASES = f"https://github.com/{REPO}/releases"


def gh(*args, timeout=12):
    executable = shutil.which("gh")
    if not executable and sys.platform == "darwin":
        executable = next((p for p in ("/opt/homebrew/bin/gh", "/usr/local/bin/gh") if Path(p).is_file()), None)
    if not executable:
        raise ValueError("未找到 GitHub CLI，可登录 GitHub 后从发布页下载")
    try:
        return subprocess.check_output(
            [executable, "release", *args, "--repo", REPO], stdin=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, timeout=timeout, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)
        )
    except (OSError, subprocess.SubprocessError):
        raise ValueError("无法访问私有发布页，请检查网络和 GitHub CLI 登录状态") from None


def package():
    if sys.platform == "win32":
        return "windows-x64.exe"
    if sys.platform == "darwin":
        return "macOS-arm64.dmg" if platform.machine() == "arm64" else "macOS-x64.dmg"
    return None


def releases(version):
    data = json.loads(gh("list", "--limit", "12", "--exclude-drafts", "--exclude-pre-releases",
                         "--json", "tagName"))
    tags = [r["tagName"] for r in data if re.fullmatch(r"v\d+\.\d+\.\d+", r["tagName"])]
    def parts(tag):
        return tuple(map(int, tag.lstrip("v").split(".")))
    if not tags:
        raise ValueError("没有可用的正式版本")
    tags.sort(key=parts, reverse=True)
    return dict(current=version, latest=tags[0], newer=parts(tags[0]) > parts(version),
                tags=tags, package=package(), url=RELEASES)


def download(tag, folder):
    suffix = package()
    if not suffix or not isinstance(tag, str) or not re.fullmatch(r"v\d+\.\d+\.\d+", tag):
        raise ValueError("版本号或平台无效")
    name = f"AStockRadar-{tag[1:]}-{suffix}"
    metadata = json.loads(gh("view", tag, "--json", "assets,isDraft,isPrerelease"))
    digest = next((a.get("digest") for a in metadata["assets"] if a["name"] == name), None)
    if metadata["isDraft"] or metadata["isPrerelease"] or not digest:
        raise ValueError("此版本没有可验证的正式安装包")
    folder.mkdir(parents=True, exist_ok=True)
    dest = folder / name
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        gh("download", tag, "--pattern", name, "--dir", temp, timeout=150)
        path = Path(temp) / name
        if "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError("SHA-256 校验失败，未保存安装包")
        if dest.exists():
            if hashlib.sha256(dest.read_bytes()).digest() != hashlib.sha256(path.read_bytes()).digest():
                raise ValueError("下载目录存在不同内容的同名文件，请先移走")
        else:
            path.rename(dest)
    return dict(path=str(dest), digest=digest)
