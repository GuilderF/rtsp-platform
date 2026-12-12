#!/bin/bash

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
BASE_DIR="${SCANNER_BASE_DIR:-$SCRIPT_DIR}"
ATIVOS="$BASE_DIR/ativos.txt"
LOCK_FILE="$BASE_DIR/scan.lock"
PID_FILE="$BASE_DIR/scan.pid"

echo "[!] Parando scanner..."

if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null)"
else
  PID=""
fi

if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
  pkill -TERM -P "$PID" 2>/dev/null || true
  kill -TERM "$PID" 2>/dev/null || true
  sleep 1
  pkill -KILL -P "$PID" 2>/dev/null || true
  kill -KILL "$PID" 2>/dev/null || true
else
  pkill -f "$BASE_DIR/run_scan.sh" 2>/dev/null || true
fi

echo "[*] Salvando..."

sort -u "$ATIVOS" -o "$ATIVOS"
sync
rm -f "$LOCK_FILE" "$PID_FILE"

echo "[✔] Finalizado com segurança"
