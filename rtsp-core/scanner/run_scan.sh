#!/bin/bash

set -u
set -o pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
BASE_DIR="${SCANNER_BASE_DIR:-$SCRIPT_DIR}"

MODE="${1:-ranges}"
MODE="${MODE,,}"
case "$MODE" in
  ranges|validate-only|resume|sample-validate) ;;
  *) printf '%s\n' 'Modo de scanner inválido. Use um modo com escopo autorizado.' >&2; exit 2 ;;
esac

RANGES_FILE="${SCANNER_RANGES_FILE:-}"
if [ -z "$RANGES_FILE" ]; then
  printf '%s\n' 'Defina SCANNER_RANGES_FILE com o arquivo local de CIDRs autorizados.' >&2
  exit 2
fi
if [[ "$RANGES_FILE" != /* ]]; then
  RANGES_FILE="$PWD/$RANGES_FILE"
fi
SCOPE_TOOL="$SCRIPT_DIR/authorized_scope.py"
AUTHORIZED_RANGES="$(python3 "$SCOPE_TOOL" normalize "$RANGES_FILE")" || exit 2
RANGES_SOURCE_LABEL="$(basename "$RANGES_FILE")"

cd "$BASE_DIR" || {
  echo "ERRO: nao conseguiu acessar $BASE_DIR"
  exit 1
}

LOG_FILE="$BASE_DIR/scan.log"
MASSCAN_OUT="$BASE_DIR/masscan.txt"
MASSCAN_STDOUT="$BASE_DIR/masscan.stdout.log"
LAST_MASSCAN_OUT="$BASE_DIR/masscan.last.txt"
LAST_MASSCAN_STDOUT="$BASE_DIR/masscan.stdout.last.log"
IPS_FILE="$BASE_DIR/ips.txt"
VALID_STREAMS_FILE="$BASE_DIR/valid_streams.txt"
LAST_ERRORS_FILE="$BASE_DIR/last_probe_errors.log"
LAST_SAMPLE_IPS_FILE="$BASE_DIR/last_sample_ips.txt"
LAST_SAMPLE_STREAMS_FILE="$BASE_DIR/last_sample_valid_streams.txt"
EXCLUDE_FILE="$BASE_DIR/exclude.txt"
LOCK_FILE="$BASE_DIR/scan.lock"
PID_FILE="$BASE_DIR/scan.pid"
TMP_DIR="$BASE_DIR/.scan_tmp"
STATE_DIR="$BASE_DIR/.scan_state"
RUN_REPORTS_DIR="$BASE_DIR/scan_reports"
IPS_SAMPLE_FILE="$TMP_DIR/ips_sample.txt"
WORK_IPS_FILE="$IPS_FILE"
WORK_VALID_STREAMS_FILE="$VALID_STREAMS_FILE"
CLEAN_RANGES_FILE="$TMP_DIR/ranges_clean.txt"
SELECTED_RANGES_FILE="$TMP_DIR/ranges_selected.txt"
PROGRESS_FILE="$TMP_DIR/progress.count"
PROGRESS_LOCK="$TMP_DIR/progress.lock"
ERRORS_FILE="$TMP_DIR/probe_errors.log"
MASSCAN_CONF="$TMP_DIR/masscan.conf"
PROCESSED_IPS_FILE="$TMP_DIR/processed_ips.txt"
REMAINING_IPS_FILE="$TMP_DIR/remaining_ips.txt"
CLEANED_UP=0
INTERRUPTED=0
CURRENT_STAGE="startup"
MASSCAN_PID=""
SIGNAL_COUNT=0
SAMPLE_SIZE="${2:-200}"
DEFAULT_SAMPLE_SIZE="${SAMPLE_SIZE:-200}"
SAMPLE_SIZE="$DEFAULT_SAMPLE_SIZE"
RESUME_ALREADY_PROCESSED=0
RESUME_FROM_INDEX="${RESUME_FROM_INDEX:-0}"
RUN_ID="$(date '+%Y%m%dT%H%M%S%z')"
RUN_REPORT_FILE="$RUN_REPORTS_DIR/scan_report_${RUN_ID}.json"
RUN_RECLASSIFICATION_REPORT_FILE="$RUN_REPORTS_DIR/camera_reclassification_report_${RUN_ID}.json"

MAX_PARALLEL="${RTSP_PARALLEL:-15}"
PROBE_TIMEOUT="${RTSP_PROBE_TIMEOUT:-3}"
DUPLICATE_FINGERPRINT_TIMEOUT="${RTSP_FINGERPRINT_TIMEOUT:-6}"
DISCOVER_PROBE_WORKERS="${RTSP_DISCOVER_WORKERS:-8}"
MASSCAN_RATE_RANGES="${MASSCAN_RATE_RANGES:-3000}"
MAX_RANGE_HOSTS="${MAX_RANGE_HOSTS:-250000000}"
RANGES_MAX_DURATION="${RANGES_MAX_DURATION:-3600}"
RANGES_TARGET_UTILIZATION_PCT="${RANGES_TARGET_UTILIZATION_PCT:-90}"
TELEGRAM_SCRIPT="$BASE_DIR/telegram.sh"
SANITIZE_STREAMS_SCRIPT="$BASE_DIR/sanitize_saved_streams.py"
SCAN_TOOLS_SCRIPT="$BASE_DIR/scan_state_tools.py"
SANITIZE_FINGERPRINT_TIMEOUT="${SANITIZE_FINGERPRINT_TIMEOUT:-6}"
SANITIZE_FINGERPRINT_JOBS="${SANITIZE_FINGERPRINT_JOBS:-16}"
SANITIZE_REPORT_FILE="$TMP_DIR/camera_reclassification_report.json"
GEO_FILTER_SCRIPT="$BASE_DIR/filter_streams_by_geo.py"
GEO_FILTER_ENABLED=0
GEO_FILTER_CITY="${SCANNER_FILTER_CITY:-}"
GEO_FILTER_COUNTRY="${SCANNER_FILTER_COUNTRY:-}"
GEO_FILTER_SUBDIVISION="${SCANNER_FILTER_SUBDIVISION:-}"
GEO_FILTER_MATCH_MODE="${SCANNER_FILTER_MATCH_MODE:-contains}"
GEO_FILTER_STAGE="${SCANNER_FILTER_STAGE:-post}"
FILTERED_DISCOVERED_IPS_FILE="$TMP_DIR/ips_filtered_by_geo.txt"
PREFILTERED_DISCOVERED_IPS_FILE="$TMP_DIR/ips_prefiltered_by_geo.txt"
GEO_FILTER_REPORT_FILE="$TMP_DIR/geo_filter_report.json"
GEO_PREFILTER_REPORT_FILE="$TMP_DIR/geo_prefilter_report.json"
RANGE_CURSOR_FILE=""
SOURCE_RANGE_LINES=0
SOURCE_TARGET_HOSTS=0
SELECTED_RANGE_LINES=0
SELECTED_TARGET_HOSTS=0
RANGE_ROTATION_WRAPPED=0
RANGE_ROTATION_START_INDEX=0
RANGE_ROTATION_NEXT_INDEX=0
DISCOVERY_STATUS="pending"
VALIDATION_STATUS="pending"
DISCOVERED_IPS=0
IPS_SELECTED_FOR_VALIDATION=0
VALID_STREAMS_BEFORE_SANITIZE=0
SANITIZED_DUPLICATES_REMOVED=0
MASSCAN_EXIT_CODE=0
VALIDATION_EXIT_CODE=0
DATABASE_UPDATE_STATUS="pending"

if [ -f "$TELEGRAM_SCRIPT" ]; then
  # shellcheck source=/dev/null
  source "$TELEGRAM_SCRIPT"
fi

log_raw() {
  printf '%s\n' "$*" | tee -a "$LOG_FILE"
}

log() {
  local level="$1"
  shift
  log_raw "[$(date '+%H:%M:%S')][$level] $*"
}

preserve_scan_artifact() {
  local source_file="$1"
  local latest_file="$2"
  local label="$3"

  [ ! -s "$source_file" ] && return 0

  local timestamped_file="${source_file%.txt}.${RUN_ID}.bak"
  if [[ "$source_file" == *.log ]]; then
    timestamped_file="${source_file%.log}.${RUN_ID}.bak.log"
  fi

  cp "$source_file" "$latest_file"
  cp "$source_file" "$timestamped_file"
  log INFO "$label preservado em $(basename "$latest_file") e $(basename "$timestamped_file")"
}

notify_telegram() {
  local text="$1"
  local response=""

  if ! command -v send_msg >/dev/null 2>&1; then
    log WARN "Telegram indisponivel: funcao send_msg nao carregada"
    return 1
  fi

  response="$(send_msg "$text" 2>&1)"
  if [ "$?" -ne 0 ]; then
    log WARN "Falha ao enviar Telegram: $response"
    return 1
  fi

  if printf '%s' "$response" | grep -q '"ok":true'; then
    log INFO "Telegram enviado com sucesso"
    return 0
  fi

  log WARN "Telegram respondeu com falha: $response"
  return 1
}

notify_scan_completion() {
  if [ "$MODE" = "sample-validate" ]; then
    notify_telegram "📡 Scan finalizado

🧪 Modo amostra
✅ Streams validos: $VALID_TOTAL
📊 IPs descobertos: $DISCOVERED_IPS" || true
    return 0
  fi

  notify_telegram "📡 Scan finalizado

✅ Streams validos: $VALID_TOTAL
📷 Cameras avulsas novas: $NEW_STANDALONE_CAMERAS
🎛️ DVRs novos: $NEW_DVRS
🔀 Streams de DVR novos: $NEW_DVR_STREAMS
📊 IPs descobertos: $DISCOVERED_IPS" || true
  return 0
}

format_number() {
  printf "%'.0f" "$1" 2>/dev/null || printf "%s" "$1"
}

format_duration_seconds() {
  local seconds="$1"
  local days hours minutes

  if [ "$seconds" -lt 0 ]; then
    seconds=0
  fi

  days=$((seconds / 86400))
  hours=$(((seconds % 86400) / 3600))
  minutes=$(((seconds % 3600) / 60))

  if [ "$days" -gt 0 ]; then
    printf "%dd %02dh %02dm" "$days" "$hours" "$minutes"
    return
  fi

  printf "%02dh %02dm" "$hours" "$minutes"
}

sanitize_name() {
  printf '%s' "$1" | tr -c '[:alnum:]_.-' '_'
}

run_scan_tool() {
  python3 "$SCAN_TOOLS_SCRIPT" "$@"
}

collect_processed_ips_from_log() {
  run_scan_tool collect-processed-ips "$1" "$2"
}

filter_remaining_ips() {
  run_scan_tool filter-remaining-ips "$1" "$2" "$3"
}

slice_ips_from_index() {
  run_scan_tool slice-ips "$1" "$2" "$3"
}

estimate_hosts_from_ranges() {
  run_scan_tool estimate-hosts "$1"
}

select_rotating_ranges() {
  run_scan_tool select-rotating-ranges "$1" "$2" "$3" "$4"
}

build_masscan_config() {
  local output_file="$1"
  shift
  local rate="$1"

  {
    printf 'ports = 554\n'
    printf 'rate = %s\n' "$rate"
    printf 'output-format = list\n'
    printf 'output-filename = %s\n' "$MASSCAN_OUT"
    printf 'exclude = 255.255.255.255/32\n'
    while IFS= read -r cidr; do
      [ -z "$cidr" ] && continue
      printf 'range = %s\n' "$cidr"
    done < "$output_file"
  } > "$MASSCAN_CONF"
}

cleanup() {
  if [ "$CLEANED_UP" -eq 1 ]; then
    exit "${1:-0}"
  fi

  CLEANED_UP=1
  local exit_code="${1:-$?}"

  rm -f "$LOCK_FILE" "$PID_FILE"
  rm -rf "$TMP_DIR"

  if [ "$exit_code" -ne 0 ]; then
    log ERROR "Execucao encerrada com codigo $exit_code"
  fi

  exit "$exit_code"
}

on_signal() {
  SIGNAL_COUNT=$((SIGNAL_COUNT + 1))

  if [ "$CURRENT_STAGE" = "masscan" ]; then
    if [ "$SIGNAL_COUNT" -gt 1 ]; then
      log WARN "Segunda interrupcao recebida. Encerrando sem reaproveitar o parcial."
      cleanup 130
    fi

    INTERRUPTED=1
    DISCOVERY_STATUS="operator_interrupted"
    CURRENT_STAGE="masscan-stopping"
    trap '' INT TERM
    log WARN "Interrupcao recebida durante o masscan. Finalizando descoberta e seguindo com resultados parciais."
    if [ -n "$MASSCAN_PID" ]; then
      kill -INT "$MASSCAN_PID" 2>/dev/null || true
      kill -TERM "$MASSCAN_PID" 2>/dev/null || true
    fi
    return
  fi

  if [ "$CURRENT_STAGE" = "validation" ]; then
    if [ "$SIGNAL_COUNT" -gt 1 ]; then
      log WARN "Segunda interrupcao recebida durante a validacao. Encerrando sem consolidar o parcial."
      cleanup 130
    fi

    INTERRUPTED=1
    VALIDATION_STATUS="partial_operator_interrupted"
    CURRENT_STAGE="validation-stopping"
    trap '' INT TERM
    log WARN "Interrupcao recebida durante a validacao. Consolidando os streams validos ja encontrados."
    return
  fi

  log WARN "STOP SCAN ACIONADO"
  cleanup 130
}

if ! (set -o noclobber; : > "$LOCK_FILE") 2>/dev/null; then
  printf '%s\n' 'Já existe um scan em andamento ou não foi possível criar o lock.' >&2
  exit 1
fi
trap 'on_signal' INT TERM
trap 'cleanup $?' EXIT

printf '%s\n' "$$" > "$PID_FILE" || exit 1
mkdir -p "$TMP_DIR" "$STATE_DIR" "$RUN_REPORTS_DIR" || exit 1
printf '%s\n' "$AUTHORIZED_RANGES" > "$CLEAN_RANGES_FILE" || exit 1
: > "$MASSCAN_STDOUT" || exit 1
: > "$ERRORS_FILE" || exit 1

if [ "$#" -gt 0 ] && [ "$1" = "$MODE" ]; then
  shift
elif [ "$#" -gt 0 ]; then
  normalized_first_arg="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
  if [ "$normalized_first_arg" = "$MODE" ]; then
    shift
  fi
fi

while [ "$#" -gt 0 ]; do
  case "$1" in
    --city|--geo-city)
      [ "$#" -ge 2 ] || { log ERROR "Faltou valor para --city"; exit 1; }
      GEO_FILTER_CITY="$2"
      shift 2
      ;;
    --country|--geo-country)
      [ "$#" -ge 2 ] || { log ERROR "Faltou valor para --country"; exit 1; }
      GEO_FILTER_COUNTRY="$2"
      shift 2
      ;;
    --state|--region|--subdivision|--geo-subdivision)
      [ "$#" -ge 2 ] || { log ERROR "Faltou valor para $1"; exit 1; }
      GEO_FILTER_SUBDIVISION="$2"
      shift 2
      ;;
    --geo-match)
      [ "$#" -ge 2 ] || { log ERROR "Faltou valor para --geo-match"; exit 1; }
      GEO_FILTER_MATCH_MODE="$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')"
      shift 2
      ;;
    --geo-stage)
      [ "$#" -ge 2 ] || { log ERROR "Faltou valor para --geo-stage"; exit 1; }
      GEO_FILTER_STAGE="$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')"
      shift 2
      ;;
    --sample-size)
      [ "$#" -ge 2 ] || { log ERROR "Faltou valor para --sample-size"; exit 1; }
      SAMPLE_SIZE="$2"
      shift 2
      ;;
    *)
      if [ "$MODE" = "sample-validate" ] && [[ "$1" =~ ^[0-9]+$ ]] && [ "$SAMPLE_SIZE" = "$DEFAULT_SAMPLE_SIZE" ]; then
        SAMPLE_SIZE="$1"
        shift
        continue
      fi
      log ERROR "Argumento desconhecido: $1"
      exit 1
      ;;
  esac
done

if [ -n "$GEO_FILTER_CITY" ] || [ -n "$GEO_FILTER_COUNTRY" ] || [ -n "$GEO_FILTER_SUBDIVISION" ]; then
  GEO_FILTER_ENABLED=1
fi

if [ "$GEO_FILTER_MATCH_MODE" != "exact" ] && [ "$GEO_FILTER_MATCH_MODE" != "contains" ]; then
  log ERROR "Valor invalido para --geo-match: $GEO_FILTER_MATCH_MODE"
  exit 1
fi

if [ "$GEO_FILTER_STAGE" != "pre" ] && [ "$GEO_FILTER_STAGE" != "post" ] && [ "$GEO_FILTER_STAGE" != "both" ]; then
  log ERROR "Valor invalido para --geo-stage: $GEO_FILTER_STAGE"
  exit 1
fi

if [ "$MODE" != "resume" ]; then
  : > "$LOG_FILE"
fi

log_raw "========================================"
log_raw "RTSP SCANNER PRO - EXECUCAO"
log_raw "========================================"
log_raw "[*] Inicio: $(date)"
log INFO "Contexto cron: user=$(id -un 2>/dev/null || printf '%s' "${USER:-desconhecido}") host=$(hostname 2>/dev/null || printf '%s' "desconhecido") pid=$$ pwd=$BASE_DIR"
log INFO "Arquivos: scan.log=$LOG_FILE masscan.txt=$MASSCAN_OUT ips.txt=$WORK_IPS_FILE valid_streams.txt=$WORK_VALID_STREAMS_FILE"
log INFO "Paralelo: $MAX_PARALLEL workers | Timeout: ${PROBE_TIMEOUT}s por probe | Descoberta interna: ${DISCOVER_PROBE_WORKERS} workers/IP"
log INFO "Deduplicacao por frame: ${DUPLICATE_FINGERPRINT_TIMEOUT}s por stream com mesmo IP"
log INFO "Modo: ${MODE^^}"
if [ "$GEO_FILTER_ENABLED" -eq 1 ]; then
  log INFO "Filtro geo ativo: city=${GEO_FILTER_CITY:-<qualquer>} subdivision=${GEO_FILTER_SUBDIVISION:-<qualquer>} country=${GEO_FILTER_COUNTRY:-<qualquer>} match=${GEO_FILTER_MATCH_MODE} stage=${GEO_FILTER_STAGE}"
fi
if [ "$MODE" = "validate-only" ] || [ "$MODE" = "resume" ] || [ "$MODE" = "sample-validate" ]; then
  log INFO "Modo de reaproveitamento do masscan.txt existente"
else
  log INFO "Fase 1: Descoberta..."
fi

notify_telegram "🚀 Scan iniciado
🧭 Modo: ${MODE^^}
🕒 $(date '+%d/%m/%Y %H:%M:%S')"

cat > "$EXCLUDE_FILE" <<'EOF'
255.255.255.255/32
0.0.0.0/8
127.0.0.0/8
224.0.0.0/4
EOF

if [ "$MODE" != "validate-only" ] && [ "$MODE" != "resume" ] && [ "$MODE" != "sample-validate" ]; then
  preserve_scan_artifact "$MASSCAN_OUT" "$LAST_MASSCAN_OUT" "masscan.txt anterior"
  preserve_scan_artifact "$MASSCAN_STDOUT" "$LAST_MASSCAN_STDOUT" "stdout anterior do masscan"
  rm -f "$MASSCAN_OUT"
fi
rm -f "$LAST_ERRORS_FILE"

if [ "$MODE" = "sample-validate" ]; then
  WORK_IPS_FILE="$TMP_DIR/ips_work.txt"
  WORK_VALID_STREAMS_FILE="$TMP_DIR/valid_streams_work.txt"
else
  if [ "$MODE" != "resume" ]; then
    rm -f "$IPS_FILE" "$VALID_STREAMS_FILE"
    : > "$VALID_STREAMS_FILE"
  fi
fi

if [ "$MODE" != "resume" ]; then
  : > "$WORK_VALID_STREAMS_FILE"
elif [ -s "$WORK_VALID_STREAMS_FILE" ]; then
  python3 "$SCOPE_TOOL" check-streams "$CLEAN_RANGES_FILE" < "$WORK_VALID_STREAMS_FILE" || exit 2
fi

if [ "$MODE" = "validate-only" ] || [ "$MODE" = "resume" ] || [ "$MODE" = "sample-validate" ]; then
  DISCOVERY_STATUS="reused"
  if [ ! -s "$MASSCAN_OUT" ]; then
    log ERROR "masscan.txt nao encontrado ou vazio para reaproveitamento."
    exit 1
  fi

  if [ "$MODE" = "sample-validate" ]; then
    log INFO "Pulando descoberta. Validando apenas uma amostra do masscan.txt existente."
  else
    log INFO "Pulando descoberta. Usando masscan.txt existente."
  fi
else
  DISCOVERY_STATUS="running"
  MASSCAN_RATE="$MASSCAN_RATE_RANGES"
  log INFO "RANGES"
  log INFO "Fonte de ranges: $RANGES_SOURCE_LABEL"
  log INFO "RANGES -> duracao maxima $(format_duration_seconds "$RANGES_MAX_DURATION")"
  read -r SOURCE_RANGE_LINES SOURCE_TARGET_HOSTS <<< "$(estimate_hosts_from_ranges "$CLEAN_RANGES_FILE")"
  TARGET_RANGES="$SOURCE_RANGE_LINES"
  TARGET_HOSTS="$SOURCE_TARGET_HOSTS"
  ESTIMATED_SECONDS=$((TARGET_HOSTS / MASSCAN_RATE))
  log INFO "Ranges carregados: $(format_number "$TARGET_RANGES")"
  log INFO "Alvos estimados: $(format_number "$TARGET_HOSTS") hosts"
  log INFO "Tempo teorico minimo no rate atual: $(format_duration_seconds "$ESTIMATED_SECONDS")"

  if [ "$TARGET_HOSTS" -gt "$MAX_RANGE_HOSTS" ]; then
    log WARN "Sua selecao atual esta grande: $(format_number "$TARGET_HOSTS") hosts."
    log WARN "Considere reduzir os paises no select_ranges.sh antes de seguir."
  fi

  RANGE_BUDGET_HOSTS=$((RANGES_MAX_DURATION * MASSCAN_RATE * RANGES_TARGET_UTILIZATION_PCT / 100))
  if [ "$RANGE_BUDGET_HOSTS" -le 0 ]; then
    RANGE_BUDGET_HOSTS=1
  fi
  RANGE_CURSOR_FILE="$STATE_DIR/$(sanitize_name "${RANGES_SOURCE_LABEL}_cursor.txt")"
  read -r TARGET_RANGES TARGET_HOSTS SELECTED_RANGE_LINES SELECTED_TARGET_HOSTS RANGE_ROTATION_WRAPPED RANGE_ROTATION_START_INDEX RANGE_ROTATION_NEXT_INDEX <<< "$(select_rotating_ranges "$CLEAN_RANGES_FILE" "$SELECTED_RANGES_FILE" "$RANGE_CURSOR_FILE" "$RANGE_BUDGET_HOSTS")"
  log INFO "Rotacao de ranges: cursor_inicio=$RANGE_ROTATION_START_INDEX cursor_fim=$RANGE_ROTATION_NEXT_INDEX wrap=$RANGE_ROTATION_WRAPPED"
  log INFO "Bloco desta rodada: $(format_number "$SELECTED_RANGE_LINES") ranges / $(format_number "$SELECTED_TARGET_HOSTS") hosts (orcamento $(format_number "$RANGE_BUDGET_HOSTS"))"
  if [ "$SOURCE_TARGET_HOSTS" -gt 0 ]; then
    RANGE_COVERAGE_PCT="$(run_scan_tool compute-coverage "$SELECTED_TARGET_HOSTS" "$SOURCE_TARGET_HOSTS")"
    log INFO "Cobertura estimada da rodada: ${RANGE_COVERAGE_PCT}% dos hosts do arquivo de ranges"
  fi

  build_masscan_config "$SELECTED_RANGES_FILE" "$MASSCAN_RATE"
  MASSCAN_ARGS=(
    -c "$MASSCAN_CONF"
    --excludefile "$EXCLUDE_FILE"
    --wait 2
  )
fi

if [ "$MODE" != "validate-only" ] && [ "$MODE" != "resume" ] && [ "$MODE" != "sample-validate" ]; then
  log INFO "Iniciando masscan..."
  CURRENT_STAGE="masscan"
  timeout --signal=INT --kill-after=15s "${RANGES_MAX_DURATION}s" \
    masscan "${MASSCAN_ARGS[@]}" > >(tr '\r' '\n' | tee "$MASSCAN_STDOUT" | tee -a "$LOG_FILE") 2>&1 &
  MASSCAN_PID="$!"
  wait "$MASSCAN_PID"
  masscan_exit="$?"
  MASSCAN_EXIT_CODE="$masscan_exit"
  MASSCAN_PID=""
  CURRENT_STAGE="post-masscan"
  trap 'on_signal' INT TERM

  if grep -qi "range too big, need confirmation" "$MASSCAN_STDOUT"; then
    log ERROR "Masscan bloqueou a execucao por confirmacao de exclusao."
    exit 1
  fi

  if [ "$masscan_exit" -eq 124 ]; then
    INTERRUPTED=1
    DISCOVERY_STATUS="timeout"
    log WARN "Masscan ranges atingiu o limite de $(format_duration_seconds "$RANGES_MAX_DURATION"). Validando resultados parciais."
  fi

  if [ "$DISCOVERY_STATUS" = "operator_interrupted" ]; then
    log WARN "Masscan interrompido pelo operador. Validando resultados parciais."
  elif [ "$DISCOVERY_STATUS" = "timeout" ]; then
    preserve_scan_artifact "$MASSCAN_OUT" "$LAST_MASSCAN_OUT" "masscan parcial"
    preserve_scan_artifact "$MASSCAN_STDOUT" "$LAST_MASSCAN_STDOUT" "stdout parcial do masscan"
    log WARN "Timeout controlado tratado como parcial valida. Prosseguindo para validacao."
  elif [ "$masscan_exit" -ne 0 ]; then
    log ERROR "Masscan falhou com codigo $masscan_exit."
    exit 1
  else
    DISCOVERY_STATUS="completed"
  fi
fi

if [ ! -s "$MASSCAN_OUT" ]; then
  log ERROR "Masscan nao gerou saida (arquivo vazio). Abortando."
  exit 1
fi

log INFO "Processando resultados..."
if ! awk '$1 == "open" { print $4 }' "$MASSCAN_OUT" \
  | python3 "$SCOPE_TOOL" filter-ips "$CLEAN_RANGES_FILE" \
  | sort -u > "$WORK_IPS_FILE"; then
  log ERROR "Falha ao aplicar o escopo aos IPs da sessão."
  exit 1
fi

DISCOVERED_IPS="$(wc -l < "$WORK_IPS_FILE")"
TOTAL="$DISCOVERED_IPS"
log INFO "IPs encontrados: $TOTAL"

if [ "$TOTAL" -eq 0 ]; then
  log WARN "Nenhum IP encontrado"
  VALIDATION_STATUS="skipped_no_ips"
  VALID_TOTAL=0
  NEW_STANDALONE_CAMERAS=0
  NEW_DVRS=0
  NEW_DVR_STREAMS=0
  notify_scan_completion
  exit 0
fi

if [ "$MODE" = "sample-validate" ]; then
  if ! [[ "$SAMPLE_SIZE" =~ ^[0-9]+$ ]] || [ "$SAMPLE_SIZE" -le 0 ]; then
    log ERROR "Sample invalido: $SAMPLE_SIZE"
    exit 1
  fi

  if command -v shuf >/dev/null 2>&1; then
    shuf -n "$SAMPLE_SIZE" "$WORK_IPS_FILE" > "$IPS_SAMPLE_FILE"
  else
    run_scan_tool random-sample "$WORK_IPS_FILE" "$IPS_SAMPLE_FILE" "$SAMPLE_SIZE"
  fi
  mv "$IPS_SAMPLE_FILE" "$WORK_IPS_FILE"
  cp "$WORK_IPS_FILE" "$LAST_SAMPLE_IPS_FILE"
  TOTAL="$(wc -l < "$WORK_IPS_FILE")"
  log INFO "Modo amostra: validando aleatoriamente $TOTAL IPs"
fi

if [ "$MODE" = "resume" ]; then
  if [[ "$RESUME_FROM_INDEX" =~ ^[0-9]+$ ]] && [ "$RESUME_FROM_INDEX" -gt 0 ]; then
    RESUME_ALREADY_PROCESSED="$RESUME_FROM_INDEX"
    REMAINING_TOTAL="$(slice_ips_from_index "$WORK_IPS_FILE" "$RESUME_FROM_INDEX" "$REMAINING_IPS_FILE")"
  else
    read -r RESUME_ALREADY_PROCESSED <<< "$(collect_processed_ips_from_log "$LOG_FILE" "$PROCESSED_IPS_FILE")"
    REMAINING_TOTAL="$(filter_remaining_ips "$WORK_IPS_FILE" "$PROCESSED_IPS_FILE" "$REMAINING_IPS_FILE")"
  fi
  mv "$REMAINING_IPS_FILE" "$WORK_IPS_FILE"
  TOTAL="$(wc -l < "$WORK_IPS_FILE")"
  log INFO "Retomada: $RESUME_ALREADY_PROCESSED IPs ja validados anteriormente"
  log INFO "Retomada: faltam $TOTAL IPs para validar"
fi

UPDATE_DB_ENV=()
GEO_FILTER_ARGS=()

if [ "$GEO_FILTER_ENABLED" -eq 1 ]; then
  if [ ! -f "$GEO_FILTER_SCRIPT" ]; then
    log ERROR "Filtro geografico solicitado, mas nao encontrou $GEO_FILTER_SCRIPT"
    exit 1
  fi

  if [ -n "$GEO_FILTER_CITY" ]; then
    GEO_FILTER_ARGS+=(--city "$GEO_FILTER_CITY")
  fi
  if [ -n "$GEO_FILTER_COUNTRY" ]; then
    GEO_FILTER_ARGS+=(--country "$GEO_FILTER_COUNTRY")
  fi
  if [ -n "$GEO_FILTER_SUBDIVISION" ]; then
    GEO_FILTER_ARGS+=(--subdivision "$GEO_FILTER_SUBDIVISION")
  fi

  if [ "$GEO_FILTER_STAGE" = "pre" ] || [ "$GEO_FILTER_STAGE" = "both" ]; then
    log INFO "Aplicando filtro geografico antes da validacao RTSP..."
    if python3 "$GEO_FILTER_SCRIPT" \
      --ips-input "$WORK_IPS_FILE" \
      --ips-output "$PREFILTERED_DISCOVERED_IPS_FILE" \
      --match-mode "$GEO_FILTER_MATCH_MODE" \
      --report "$GEO_PREFILTER_REPORT_FILE" \
      "${GEO_FILTER_ARGS[@]}" | tee -a "$LOG_FILE"; then
      mv "$PREFILTERED_DISCOVERED_IPS_FILE" "$WORK_IPS_FILE"
      TOTAL="$(wc -l < "$WORK_IPS_FILE")"
      DISCOVERED_IPS="$TOTAL"
      log INFO "IPs restantes apos pre-filtro geografico: $TOTAL"
      UPDATE_DB_ENV=("SCANNER_DISCOVERED_IPS_FILE=$WORK_IPS_FILE")
    else
      log ERROR "Falha ao aplicar pre-filtro geografico"
      exit 1
    fi
  fi
fi

IPS_SELECTED_FOR_VALIDATION="$TOTAL"

if [ "$TOTAL" -eq 0 ]; then
  log WARN "Nenhum IP restante para validar"
  CURRENT_STAGE="update-db"
  VALIDATION_STATUS="skipped_no_ips"
  if [ -x "$BASE_DIR/geoenv/bin/python" ]; then
    if env "${UPDATE_DB_ENV[@]}" "$BASE_DIR/geoenv/bin/python" "$BASE_DIR/update_db.py" | tee -a "$LOG_FILE"; then
      DATABASE_UPDATE_STATUS="updated"
    else
      DATABASE_UPDATE_STATUS="failed"
      exit 1
    fi
  else
    if env "${UPDATE_DB_ENV[@]}" python3 "$BASE_DIR/update_db.py" | tee -a "$LOG_FILE"; then
      DATABASE_UPDATE_STATUS="updated"
    else
      DATABASE_UPDATE_STATUS="failed"
      exit 1
    fi
  fi
  VALID_TOTAL=0
  NEW_STANDALONE_CAMERAS=0
  NEW_DVRS=0
  NEW_DVR_STREAMS=0
  notify_scan_completion
  exit 0
fi

log INFO "Fase 2: Validacao..."
printf '%s' "$RESUME_ALREADY_PROCESSED" > "$PROGRESS_FILE"
CURRENT_STAGE="validation"

validate_ip() {
  local ip="$1"
  python3 "$BASE_DIR/discover_rtsp_streams.py" \
    --ip "$ip" \
    --probe-timeout "$PROBE_TIMEOUT" \
    --probe-workers "$DISCOVER_PROBE_WORKERS" \
    --fingerprint-timeout "$DUPLICATE_FINGERPRINT_TIMEOUT" 2>>"$ERRORS_FILE"
}

next_progress_value() {
  run_scan_tool next-progress "$PROGRESS_FILE" "$PROGRESS_LOCK"
}

export BASE_DIR SCAN_TOOLS_SCRIPT PROBE_TIMEOUT DUPLICATE_FINGERPRINT_TIMEOUT DISCOVER_PROBE_WORKERS ERRORS_FILE PROGRESS_FILE PROGRESS_LOCK WORK_VALID_STREAMS_FILE TOTAL
export -f run_scan_tool validate_ip next_progress_value

xargs -P "$MAX_PARALLEL" -I {} bash -lc '
  ip="$1"
  current="$(next_progress_value)"
  printf "[*] Testando (%s/%s): %s\n" "$current" "$TOTAL" "$ip"

  result="$(validate_ip "$ip")"
  if [ -n "$result" ]; then
    printf "%s\n" "$result" >> "$WORK_VALID_STREAMS_FILE"
    printf "[✔] STREAM OK: %s\n" "$result"
  fi
' _ {} < "$WORK_IPS_FILE" | tee -a "$LOG_FILE"
validation_exit="$?"
VALIDATION_EXIT_CODE="$validation_exit"

if [ "$VALIDATION_STATUS" = "partial_operator_interrupted" ]; then
  log WARN "Validacao interrompida pelo operador. Consolidando resultados parciais."
elif [ "$validation_exit" -ne 0 ]; then
  VALIDATION_STATUS="partial_error"
  log WARN "Validacao retornou codigo $validation_exit. Consolidando resultados obtidos ate aqui."
else
  VALIDATION_STATUS="completed"
fi

sort -u "$WORK_VALID_STREAMS_FILE" -o "$WORK_VALID_STREAMS_FILE"
cp "$ERRORS_FILE" "$LAST_ERRORS_FILE"
CURRENT_STAGE="update-db"

VALID_STREAMS_BEFORE_SANITIZE="$(wc -l < "$WORK_VALID_STREAMS_FILE")"

if [ -s "$WORK_VALID_STREAMS_FILE" ] && [ -f "$SANITIZE_STREAMS_SCRIPT" ]; then
  log INFO "Sanitizando streams espelhados por fingerprint..."
  if python3 "$SANITIZE_STREAMS_SCRIPT" \
    --input "$WORK_VALID_STREAMS_FILE" \
    --in-place \
    --timeout "$SANITIZE_FINGERPRINT_TIMEOUT" \
    --jobs "$SANITIZE_FINGERPRINT_JOBS" \
    --report "$SANITIZE_REPORT_FILE" | tee -a "$LOG_FILE"; then
    log INFO "Sanitizacao por fingerprint concluida"
    if [ -f "$SANITIZE_REPORT_FILE" ]; then
      cp "$SANITIZE_REPORT_FILE" "$RUN_RECLASSIFICATION_REPORT_FILE"
      cp "$SANITIZE_REPORT_FILE" "$BASE_DIR/camera_reclassification_report.json"
    fi
  else
    log WARN "Sanitizacao por fingerprint falhou. Prosseguindo com os resultados atuais."
  fi
fi

if [ "$GEO_FILTER_ENABLED" -eq 1 ]; then
  if [ "$GEO_FILTER_STAGE" = "post" ] || [ "$GEO_FILTER_STAGE" = "both" ]; then
    log INFO "Aplicando filtro geografico antes de persistir os resultados..."
    if python3 "$GEO_FILTER_SCRIPT" \
      --valid-streams-input "$WORK_VALID_STREAMS_FILE" \
      --valid-streams-output "$WORK_VALID_STREAMS_FILE" \
      --ips-input "$WORK_IPS_FILE" \
      --ips-output "$FILTERED_DISCOVERED_IPS_FILE" \
      --match-mode "$GEO_FILTER_MATCH_MODE" \
      --report "$GEO_FILTER_REPORT_FILE" \
      "${GEO_FILTER_ARGS[@]}" | tee -a "$LOG_FILE"; then
      UPDATE_DB_ENV=("SCANNER_DISCOVERED_IPS_FILE=$FILTERED_DISCOVERED_IPS_FILE" "SCANNER_VALID_STREAMS_FILE=$WORK_VALID_STREAMS_FILE")
      log INFO "Filtro geografico aplicado com sucesso"
    else
      log ERROR "Falha ao aplicar filtro geografico"
      exit 1
    fi
  else
    UPDATE_DB_ENV=("SCANNER_DISCOVERED_IPS_FILE=$WORK_IPS_FILE" "SCANNER_VALID_STREAMS_FILE=$WORK_VALID_STREAMS_FILE")
  fi
fi

if [ "$MODE" = "sample-validate" ]; then
  cp "$WORK_VALID_STREAMS_FILE" "$LAST_SAMPLE_STREAMS_FILE"
  log INFO "Modo amostra: pulando update_db.py para nao contaminar a base principal."
  DATABASE_UPDATE_STATUS="skipped_sample_mode"
else
  if [ -x "$BASE_DIR/geoenv/bin/python" ]; then
    if env "${UPDATE_DB_ENV[@]}" "$BASE_DIR/geoenv/bin/python" "$BASE_DIR/update_db.py" | tee -a "$LOG_FILE"; then
      DATABASE_UPDATE_STATUS="updated"
    else
      DATABASE_UPDATE_STATUS="failed"
      exit 1
    fi
  else
    if env "${UPDATE_DB_ENV[@]}" python3 "$BASE_DIR/update_db.py" | tee -a "$LOG_FILE"; then
      DATABASE_UPDATE_STATUS="updated"
    else
      DATABASE_UPDATE_STATUS="failed"
      exit 1
    fi
  fi
fi

VALID_TOTAL="$(wc -l < "$WORK_VALID_STREAMS_FILE")"
SANITIZED_DUPLICATES_REMOVED=$((VALID_STREAMS_BEFORE_SANITIZE - VALID_TOTAL))
if [ "$SANITIZED_DUPLICATES_REMOVED" -lt 0 ]; then
  SANITIZED_DUPLICATES_REMOVED=0
fi
NEW_STANDALONE_CAMERAS=0
NEW_DVRS=0
NEW_DVR_STREAMS=0

if [ "$MODE" != "sample-validate" ] && [ -f "$BASE_DIR/database.json" ]; then
  read -r NEW_STANDALONE_CAMERAS NEW_DVRS NEW_DVR_STREAMS <<EOF
$(run_scan_tool summarize-new-cameras "$BASE_DIR/database.json")
EOF
fi

if [ -f "$RUN_RECLASSIFICATION_REPORT_FILE" ]; then
  RECLASSIFICATION_REPORT_VALUE="$RUN_RECLASSIFICATION_REPORT_FILE"
else
  RECLASSIFICATION_REPORT_VALUE=""
fi

run_scan_tool write-run-report \
  "$RUN_REPORT_FILE" \
  "$RUN_ID" \
  "$MODE" \
  "$RANGES_SOURCE_LABEL" \
  "$DISCOVERY_STATUS" \
  "$VALIDATION_STATUS" \
  "$DATABASE_UPDATE_STATUS" \
  "${MASSCAN_EXIT_CODE:-0}" \
  "${VALIDATION_EXIT_CODE:-0}" \
  "${SOURCE_RANGE_LINES:-0}" \
  "${SOURCE_TARGET_HOSTS:-0}" \
  "${SELECTED_RANGE_LINES:-0}" \
  "${SELECTED_TARGET_HOSTS:-0}" \
  "${RANGE_ROTATION_WRAPPED:-0}" \
  "${RANGE_ROTATION_START_INDEX:-0}" \
  "${RANGE_ROTATION_NEXT_INDEX:-0}" \
  "${DISCOVERED_IPS:-0}" \
  "${IPS_SELECTED_FOR_VALIDATION:-0}" \
  "${VALID_STREAMS_BEFORE_SANITIZE:-0}" \
  "${VALID_TOTAL:-0}" \
  "${SANITIZED_DUPLICATES_REMOVED:-0}" \
  "${NEW_STANDALONE_CAMERAS:-0}" \
  "${NEW_DVRS:-0}" \
  "${NEW_DVR_STREAMS:-0}" \
  "$RECLASSIFICATION_REPORT_VALUE"

log_raw "============================================"
log_raw "[✔] FINALIZADO"
log_raw "[✔] Novos/validos: $VALID_TOTAL"
log_raw "[✔] Cameras avulsas novas: $NEW_STANDALONE_CAMERAS"
log_raw "[✔] DVRs novos: $NEW_DVRS"
log_raw "[✔] Streams de DVR novos: $NEW_DVR_STREAMS"
log_raw "[✔] Descoberta: $DISCOVERY_STATUS"
log_raw "[✔] Validacao: $VALIDATION_STATUS"
log_raw "[✔] IPs descobertos: $DISCOVERED_IPS"
log_raw "[✔] IPs validados nesta rodada: $IPS_SELECTED_FOR_VALIDATION"
log_raw "[✔] Fim: $(date)"
log_raw "============================================"
log INFO "Resumo final: mode=${MODE^^} discovery_status=$DISCOVERY_STATUS validation_status=$VALIDATION_STATUS validos=$VALID_TOTAL validos_pre_sanitize=$VALID_STREAMS_BEFORE_SANITIZE duplicados_removidos=$SANITIZED_DUPLICATES_REMOVED novos_avulsos=$NEW_STANDALONE_CAMERAS novos_dvrs=$NEW_DVRS novos_streams_dvr=$NEW_DVR_STREAMS discovered_ips=$DISCOVERED_IPS ips_validados=$IPS_SELECTED_FOR_VALIDATION interrupted=$INTERRUPTED report=$RUN_REPORT_FILE"

notify_scan_completion
