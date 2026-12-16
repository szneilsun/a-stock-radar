"""Anonymous release checks and opt-in downloads from GitHub."""

import gzip
import hashlib
import json
import platform
import re
import ssl
import sys
import tempfile
from contextlib import contextmanager
from http.client import HTTPException
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

REPO = "szneilsun/a-stock-radar"
RELEASES = f"https://github.com/{REPO}/releases"
API = f"https://api.github.com/repos/{REPO}/releases"
TAG = re.compile(r"v[0-9]+\.[0-9]+\.[0-9]+")


@contextmanager
def _request(url, timeout=12):
    accept = "application/json" if url.startswith(API) else "application/octet-stream"
    headers = {"User-Agent": "AStockRadar", "Accept": accept}
    if url.startswith(API):
        headers["Accept-Encoding"] = "gzip"
    req = Request(url, headers=headers)
    try:
        with urlopen(req, timeout=timeout) as response:
            yield response
    except HTTPError as exc:
        exc.close()
        if exc.code in (403, 429):
            raise ValueError("GitHub 暂时限制访问，请稍后重试或从发布页下载") from None
        if exc.code == 404:
            raise ValueError("未找到此版本或安装包，请重新检查更新") from None
        raise ValueError(f"GitHub 暂不可用（HTTP {exc.code}），请稍后重试") from None
    except (OSError, HTTPException) as exc:
        if getattr(exc, "filename", None):
            raise
        reason = exc.reason if isinstance(exc, URLError) else exc
        if isinstance(reason, ssl.SSLCertVerificationError):
            message = "GitHub HTTPS 证书验证失败，请检查系统时间、证书或代理设置"
        elif isinstance(reason, TimeoutError):
            message = "GitHub 请求超时，请稍后重试或从发布页下载"
        else:
            message = "无法连接 GitHub，请检查网络或代理设置，或从发布页下载"
        raise ValueError(message) from None


def _metadata(path):
    with _request(API + path) as response:
        payload = response.read()
        try:
            if response.headers.get("Content-Encoding", "").lower() == "gzip":
                payload = gzip.decompress(payload)
            return json.loads(payload)
        except (ValueError, OSError, EOFError):
            raise ValueError("GitHub 返回的版本信息无效，请稍后重试") from None


def package():
    if sys.platform == "win32":
        return "windows-x64.exe"
    if sys.platform == "darwin":
        return "macOS-arm64.dmg" if platform.machine() == "arm64" else "macOS-x64.dmg"
    return None


def _stable(release):
    return (isinstance(release, dict) and release.get("draft") is False
            and release.get("prerelease") is False and isinstance(release.get("tag_name"), str)
            and TAG.fullmatch(release["tag_name"]) is not None)


def _asset(release, suffix):
    name = f"AStockRadar-{release['tag_name'][1:]}-{suffix}"
    for asset in release.get("assets") or []:
        if (isinstance(asset, dict) and asset.get("name") == name and asset.get("state") == "uploaded"
                and re.fullmatch(r"sha256:[0-9a-f]{64}", str(asset.get("digest")))
                and isinstance(asset.get("size"), int) and asset["size"] > 0):
            return asset
    return None


def releases(version):
    suffix = package()
    latest = _metadata("/latest")
    if _stable(latest) and (not suffix or _asset(latest, suffix)):
        data = [latest]
    else:
        data = _metadata("?per_page=30")
    if not isinstance(data, list):
        raise ValueError("GitHub 返回的版本列表无效")
    tags = [r["tag_name"] for r in data if _stable(r) and (not suffix or _asset(r, suffix))]

    def parts(tag):
        return tuple(map(int, tag.lstrip("v").split(".")))

    if not tags:
        raise ValueError("暂无适配当前系统的可验证正式版，请查看发布页")
    tags.sort(key=parts, reverse=True)
    return dict(current=version, latest=tags[0], newer=parts(tags[0]) > parts(version),
                tags=tags[:12], package=suffix, url=RELEASES)


def download(tag, folder):
    suffix = package()
    if not suffix or not isinstance(tag, str) or not TAG.fullmatch(tag):
        raise ValueError("版本号或平台无效")
    metadata = _metadata("/tags/" + tag)
    if not _stable(metadata) or metadata["tag_name"] != tag:
        raise ValueError("此版本不是正式版")
    asset = _asset(metadata, suffix)
    if not asset:
        raise ValueError("此版本没有可验证的正式安装包")
    name, digest = asset["name"], asset["digest"]
    folder.mkdir(parents=True, exist_ok=True)
    dest = folder / name
    if dest.exists():
        if (not dest.is_file() or dest.stat().st_size != asset["size"]
                or "sha256:" + hashlib.sha256(dest.read_bytes()).hexdigest() != digest):
            raise ValueError("下载目录存在不同内容的同名文件，请先移走")
        return dict(path=str(dest), digest=digest)
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        path = Path(temp) / name
        checksum = hashlib.sha256()
        with _request(f"{RELEASES}/download/{tag}/{name}", timeout=60) as response, path.open("wb") as out:
            while chunk := response.read(256 * 1024):
                if out.tell() + len(chunk) > asset["size"]:
                    raise ValueError("安装包大小异常，未保存文件")
                checksum.update(chunk)
                out.write(chunk)
        if path.stat().st_size != asset["size"] or "sha256:" + checksum.hexdigest() != digest:
            raise ValueError("SHA-256 校验失败，未保存安装包")
        if dest.exists():
            raise ValueError("下载目录已出现同名文件，请重新检查")
        path.rename(dest)
    return dict(path=str(dest), digest=digest)
