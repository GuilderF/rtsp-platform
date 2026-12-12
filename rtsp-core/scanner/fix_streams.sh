#!/bin/bash

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
BASE_DIR="${SCANNER_BASE_DIR:-$SCRIPT_DIR}"

INPUT="$BASE_DIR/ativos.txt"
OUTPUT="$BASE_DIR/ativos_corrigido.txt"
TEMP_IPS="$BASE_DIR/ips_fix.txt"

> "$OUTPUT"
> "$TEMP_IPS"

echo "========================================="
echo "   🔧 CORREÇÃO DE STREAMS EXISTENTES"
echo "========================================="

# extrai IPs únicos
cat "$INPUT" | awk -F[/:] '{print $4}' | sort -u > "$TEMP_IPS"

TOTAL=$(wc -l < "$TEMP_IPS")
COUNT=0

PATHS=(
""
"11"
"12"
"10"
"stream1"
"live.sdp"
"ch1/main/av_stream"
"ch2/main/av_stream"
"ch3/main/av_stream"
"ch4/main/av_stream"
"ch5/main/av_stream"
"ch6/main/av_stream"
"ch7/main/av_stream"
"cam/realmonitor?channel=1&subtype=0"
"cam/realmonitor?channel=2&subtype=0"
"cam/realmonitor?channel=3&subtype=0"
"cam/realmonitor?channel=4&subtype=0"
"cam/realmonitor?channel=5&subtype=0"
"cam/realmonitor?channel=6&subtype=0"
"cam/realmonitor?channel=7&subtype=0"
)

echo "[*] IPs únicos: $TOTAL"
echo ""

while read ip; do
    COUNT=$((COUNT + 1))

    echo -ne "[*] ($COUNT/$TOTAL) Testando $ip\r"

    FOUND=0

    for path in "${PATHS[@]}"; do
        if [ -z "$path" ]; then
            url="rtsp://$ip:554"
        else
            url="rtsp://$ip:554/$path"
        fi

        timeout 4 ffprobe -rtsp_transport tcp -i "$url" \
        -select_streams v:0 \
        -show_entries stream=codec_type \
        -of csv=p=0 &>/dev/null

        if [ $? -eq 0 ]; then
            echo ""
            echo "[✔] OK: $url"

            echo "$url" >> "$OUTPUT"
            FOUND=1
            break
        fi
    done

    if [ $FOUND -eq 0 ]; then
        echo ""
        echo "[✖] inválido: $ip"
    fi

done < "$TEMP_IPS"

echo ""
echo "========================================="
echo "[✔] Correção finalizada"
echo "[✔] Total corrigido:"
wc -l "$OUTPUT"
echo "========================================="
