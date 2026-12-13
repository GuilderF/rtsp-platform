#!/bin/bash

set -euo pipefail

URL="${1:-}"

if [ -z "$URL" ]; then
  echo "Uso: $0 <rtsp-url>"
  exit 1
fi

export DISPLAY=:0
export XAUTHORITY=$HOME/.Xauthority

ffplay -rtsp_transport tcp \
  -fflags nobuffer \
  -flags low_delay \
  "$URL"
