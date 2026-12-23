"""Server-only model configuration. Never expose credentials through the status API."""

import math
import os
from pathlib import Path
import re
from urllib.parse import urlsplit


def settings():
    url, key, model = [os.getenv("RADAR_AI_" + k, "").strip() for k in ("URL", "KEY", "MODEL")]
    folder = os.getenv("CREDENTIALS_DIRECTORY")
    try:
        if folder and not (url or key):
            path = Path(folder) / "radar-localai"
            if path.is_file():
                config = {}
                for line in path.read_text(encoding="utf-8-sig").splitlines():
                    if not line.strip() or line.lstrip().startswith("#"):
                        continue
                    name, value = line.split(":", 1)
                    name = name.strip()
                    if name in config:
                        return None
                    config[name] = value.strip().strip("\"'")
                base = config["base_url"].rstrip("/")
                url = base if base.endswith("/chat/completions") else base + "/chat/completions"
                key = config["apikey"]
                model = model or config.get("model", "")
        target = urlsplit(url)
        if not (
            target.scheme == "https"
            and target.hostname
            and not target.username
            and not target.query
            and not target.fragment
            and key
            and model
        ):
            return None
        return url, key, model
    except (ValueError, KeyError, OSError):
        return None


def request_model(url, model):
    # Provider-scoped endpoints already route the request to OpenAI.
    if model == "openai/gpt-6-luna" and urlsplit(url).path.endswith("/openai/v1/chat/completions"):
        return "gpt-6-luna"
    return model


def enterprise():
    return os.getenv("RADAR_AI_MODE") == "enterprise"


def budget_ok():
    if enterprise():
        return True
    try:
        cost = float(os.getenv("RADAR_AI_MAX_CALL_CNY", "0"))
        daily = float(os.getenv("RADAR_AI_DAILY_CNY", "10"))
        return math.isfinite(daily) and 0 < cost <= daily
    except ValueError:
        return False


def status():
    config = settings()
    result = dict(configured=bool(config), enabled=bool(config) and budget_ok())
    if config and enterprise():
        result["enterprise"] = True
    if config and config[2] == "openai/gpt-6-luna":
        result["name"] = config[2]
    return result


def final_text(choice):
    if choice.get("finish_reason", "stop") != "stop":
        raise ValueError("Incomplete model reply")
    text = choice["message"]["content"] or ""
    text = re.sub(r"<(reasoning|think)>.*?</\1>", "", text, flags=re.I | re.S).strip()
    if not text or re.search(r"</?(?:reasoning|think)\b|<\|channel\|>", text, re.I):
        raise ValueError("No final reply")
    return text[:1500]
