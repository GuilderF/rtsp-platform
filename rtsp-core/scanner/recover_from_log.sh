#!/bin/bash

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
BASE_DIR="${SCANNER_BASE_DIR:-$SCRIPT_DIR}"

LOG_FILE="$BASE_DIR/scan.log"
ATIVOS="$BASE_DIR/ativos.txt"
TEMP="$BASE_DIR/recovered.txt"

echo "[*] Recuperando streams do log..."

# extrai URLs do log
grep "STREAM OK:" "$LOG_FILE" | \
sed 's/.*STREAM OK: //' > "$TEMP"

TOTAL=$(wc -l < "$TEMP")

echo "[+] Encontrados no log: $TOTAL"

# =========================
# REMOVE duplicados por IP (mantém o último)
# =========================
echo "[*] Normalizando por IP..."

awk -F'/' '
{
    split($3, a, ":")
    ip=a[1]
    last[ip]=$0
}
END {
    for (i in last) print last[i]
}
' "$TEMP" > temp_clean.txt

# =========================
# REMOVE antigos e insere novos
# =========================
echo "[*] Atualizando base..."

while read url; do
    ip=$(echo "$url" | cut -d'/' -f3 | cut -d':' -f1)

    # remove entradas antigas desse IP
    grep -v "^rtsp://$ip:" "$ATIVOS" > temp_db.txt
    mv temp_db.txt "$ATIVOS"

    # adiciona a correta
    echo "$url" >> "$ATIVOS"

done < temp_clean.txt

# =========================
# FINAL
# =========================
sort -u "$ATIVOS" -o "$ATIVOS"

TOTAL_FINAL=$(wc -l < "$ATIVOS")

echo ""
echo "[✔] Recuperação concluída"
echo "[✔] Total atual: $TOTAL_FINAL"

rm -f "$TEMP" temp_clean.txt
