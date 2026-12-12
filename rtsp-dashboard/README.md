# RTSP Dashboard

Frontend React/Vite do projeto RTSP.

## Scripts

```bash
npm run dev
npm run build
npm run lint
```

## Configuração

O servidor principal entrega o build do painel junto com a API em `http://127.0.0.1:3001`. Durante o desenvolvimento, `npm run dev` abre o frontend em `http://127.0.0.1:5173` e usa a API na porta `3001`. Use `VITE_API_BASE_URL` e `VITE_WS_BASE_URL` se precisar configurar outro endereço.

Consulte o [README do projeto](../README.md) para configurar o arquivo de CIDRs autorizados.
