#!/bin/bash

# Token do bot e ID do chat: defina por variavel de ambiente, nunca em texto puro.
#   export TELEGRAM_BOT_TOKEN="INSIRA_SEU_TOKEN_AQUI"
#   export TELEGRAM_CHAT_ID="INSIRA_SEU_CHAT_ID_AQUI"
TOKEN="${TELEGRAM_BOT_TOKEN:-INSIRA_SEU_TOKEN_AQUI}"
CHAT_ID="${TELEGRAM_CHAT_ID:-INSIRA_SEU_CHAT_ID_AQUI}"

send_msg() {
    TEXT="$1"
    curl -s --max-time 20 -X POST "https://api.telegram.org/bot$TOKEN/sendMessage" \
        -d chat_id="$CHAT_ID" \
        -d text="$TEXT" \
        -d parse_mode="Markdown"
}
