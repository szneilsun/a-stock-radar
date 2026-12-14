#!/bin/zsh
cd "$(dirname "$0")" || exit 1
url="http://127.0.0.1:${RADAR_PORT:-8765}"
if curl --silent --max-time 2 "$url/" | grep -q '资金雷达'; then
  open "$url/"
  exit 0
fi
(sleep 1; open "$url/") &
exec python3 -B server.py
