#!/bin/bash

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
BASE_DIR="${SCANNER_BASE_DIR:-$SCRIPT_DIR}"
DB_FILE="$BASE_DIR/database.json"
TARGET="${1:-}"

if [ -z "$TARGET" ]; then
  echo "Uso: $0 <ip-ou-groupId>"
  exit 1
fi

if [ ! -f "$DB_FILE" ]; then
  echo "database.json nao encontrado em $DB_FILE"
  exit 1
fi

mapfile -t STREAMS < <(
  python3 - "$DB_FILE" "$TARGET" <<'PY'
import json
import sys

db_path, target = sys.argv[1], sys.argv[2]

with open(db_path, encoding="utf-8") as handle:
    payload = json.load(handle)

rows = []
for item in payload:
    if not isinstance(item, dict):
        continue
    if item.get("status") != "online":
        continue
    if item.get("groupId") == target or item.get("ip") == target:
        channel = item.get("channelLabel") or item.get("path") or "/"
        rows.append((channel, item.get("url")))

for channel, url in sorted(rows):
    if url:
        print(f"{channel}\t{url}")
PY
)

if [ "${#STREAMS[@]}" -eq 0 ]; then
  echo "Nenhuma stream online encontrada para $TARGET"
  exit 1
fi

export DISPLAY="${DISPLAY:-:0}"
export XAUTHORITY="${XAUTHORITY:-/home/vlscorp/.Xauthority}"

for row in "${STREAMS[@]}"; do
  channel="${row%%$'\t'*}"
  url="${row#*$'\t'}"
  ffplay -window_title "$TARGET - $channel" \
    -rtsp_transport tcp \
    -fflags nobuffer \
    -flags low_delay \
    "$url" >/dev/null 2>&1 &
done

echo "Abrindo ${#STREAMS[@]} janela(s) para $TARGET"
