# Spectre — laboratório de segurança RTSP

Spectre é um experimento de cibersegurança para estudar como o escopo de rede e o controle de acesso afetam a verificação de câmeras e DVRs. O painel reúne o inventário, a disponibilidade dos streams e o histórico de verificações em um ambiente de laboratório.

![Demonstração do Spectre com quatro dispositivos sintéticos e histórico de uma falha seguida de recuperação](docs/spectre-demo.png)

## Operar pelo painel

- **Inventário.** Os cartões filtram os dispositivos online, offline e pendentes. Ao selecionar um stream, veja a prévia, a disponibilidade na amostra de verificações, a latência e a última falha registrada.
- **Administração.** Cadastre câmeras, edite metadados e verifique streams conhecidos. Para ajustar o escopo do inventário, informe os IPs ou CIDRs, revise os dispositivos afetados e declare que tem autorização para testar os endereços antes de aplicar. O painel valida o escopo contra o limite definido no servidor.
- **Demonstração.** Abra [o modo de demonstração local](http://127.0.0.1:3001/?demo=1) após iniciar a aplicação. Escolha uma câmera, simule uma falha e restaure o stream para acompanhar os indicadores e o histórico. Durante o desenvolvimento, a demonstração também roda diretamente no frontend.

## O que o experimento demonstra

- **Escopo explícito.** O operador fornece um arquivo com IPs ou faixas CIDR IPv4 que tem autorização para testar. O projeto começa sem alvos configurados.
- **Inventário RTSP.** O painel agrupa canais por dispositivo e oferece histórico, prévia e reprodução para os streams do laboratório.
- **Separação entre código e dados.** Os arquivos locais de escopo, inventário, credenciais e resultados ficam fora do Git. O backend HTTP e o WebSocket escutam apenas na interface local.

## Como o projeto funciona

| Componente | Função |
| --- | --- |
| `rtsp-dashboard/` | Painel React e Vite para cadastro, visualização e histórico |
| `backend/` | API Express, atualizações por WebSocket e histórico em SQLite |
| `rtsp-core/` | Ferramentas de laboratório e validação do escopo em Python |

A configuração aceita um IP ou CIDR IPv4 por linha e comentários iniciados por `#`. Um IP individual equivale a uma faixa `/32`. Uma configuração ausente, vazia ou inválida bloqueia as verificações. A retomada de uma sessão também confere se os IPs reaproveitados pertencem ao escopo atual. O escopo controla o IP inicial dos contatos feitos pelo backend. Em um laboratório isolado, a política de saída da rede pode impor os mesmos limites ao tráfego dos reprodutores e aos redirecionamentos.

## Executar no Linux e no Windows

O painel, a API, o inventário, o escopo e o histórico em SQLite rodam nativamente no Linux e no Windows. A rotina legada de descoberta usa Bash e ferramentas de Linux.

Use **Node.js 24** e **Python 3.10 ou superior**. Para verificar streams, gerar prévias e abrir o player, coloque `ffprobe`, `ffmpeg` e `ffplay` no PATH. O backend procura `python3` no Linux e `python` no Windows. Se a instalação usa outro nome ou caminho, informe-o em `PYTHON_BIN`.

### 1. Defina o escopo autorizado para testar câmeras

Crie `authorized-ranges.txt` na raiz do checkout ou em outra pasta local. Preencha com os IPs ou CIDRs que você tem autorização para testar. As linhas abaixo estão comentadas e usam endereços reservados à documentação.

```text
# 192.0.2.0/28
# 192.0.2.40
```

Se quiser usar esse arquivo, crie um `.env` local na raiz do repositório:

```dotenv
SCANNER_RANGES_FILE=authorized-ranges.txt
```

Reinicie a aplicação após mudar o **limite autorizado do servidor**. Os ajustes do escopo do inventário feitos no painel entram em vigor ao aplicar. O escopo e a data da declaração do operador ficam registrados no arquivo local ignorado `inventory_scope.json`. Você pode abrir o modo demonstração com o escopo vazio.

### 2. Prepare e inicie a aplicação

No Linux, a partir da raiz do repositório:

```bash
npm run setup
npm start
```

No PowerShell do Windows, a partir da raiz do repositório:

```powershell
npm.cmd run setup
npm.cmd start
```

`setup` instala as dependências e compila o painel. Nas próximas execuções, use apenas o comando de início.

### 3. Abra o painel

Abra [o painel local](http://127.0.0.1:3001/) e vá à aba **Administração** para cadastrar o endereço RTSP de um dispositivo sob sua responsabilidade. Use o IP literal do equipamento e informe as credenciais do próprio laboratório, quando exigidas. A aba de inventário mostra o resultado das verificações e a prévia dos streams disponíveis.

## Verificações de desenvolvimento

- Backend em `backend/` · `npm test`
- Painel em `rtsp-dashboard/` · `npm run lint` e `npm run build`
- Regras de escopo na raiz · `python3 -m unittest discover -s rtsp-core/scanner/tests -p test_authorized_scope.py` no Linux ou o mesmo comando com `python` no Windows

## Compartilhar no portfólio

O link de um repositório privado abre apenas para pessoas com acesso no GitHub. Para disponibilizar uma versão pública, prepare um repositório independente com dados sintéticos e histórico novo. O histórico deste repositório privado ainda contém os arquivos de faixas removidos da versão atual e a rotina legada de teste de credenciais integra o código privado.
