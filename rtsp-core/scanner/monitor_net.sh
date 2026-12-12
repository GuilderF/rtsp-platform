#!/bin/bash

IFACE="wlan0"   # troque para eth0 se for cabo
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
LOG="${SCANNER_NET_LOG:-$SCRIPT_DIR/net_usage.log}"

echo "[*] Monitorando rede em $IFACE..."

while true; do
    RX=$(cat /sys/class/net/$IFACE/statistics/rx_bytes)
    TX=$(cat /sys/class/net/$IFACE/statistics/tx_bytes)

    sleep 1

    RX2=$(cat /sys/class/net/$IFACE/statistics/rx_bytes)
    TX2=$(cat /sys/class/net/$IFACE/statistics/tx_bytes)

    RX_RATE=$(( (RX2 - RX) / 1024 ))
    TX_RATE=$(( (TX2 - TX) / 1024 ))

    echo "$(date '+%H:%M:%S') | RX: ${RX_RATE} KB/s | TX: ${TX_RATE} KB/s" | tee -a "$LOG"
done
