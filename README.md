# Sistema de Controle e Chamada de Leitos

Documentação dos dois sistemas que compõem o fluxo de gestão de leitos do hospital.

## Visão geral

O projeto é dividido em **dois sistemas independentes** que se comunicam via HTTP:

1. **Sistema de Registro** (`setup-de-leitos`) — onde a equipe registra o status de cada leito (Ocupado, Alta/Transferência, Desocupado, Apto). Roda na VM `10.10.29.90`, porta `8000`.
2. **Painel de Chamada** (`painel-leitos`) — tela pública que mostra e anuncia
   as mudanças dos leitos para Apto, Desocupado ou Alta, consultando o Sistema
   de Registro. Roda na mesma VM, porta `8001`.

```
┌─────────────────────┐         ┌──────────────────────┐
│  Sistema de Registro │ ─────▶  │   Painel de Chamada   │
│  (porta 8000)        │  HTTP   │   (porta 8001)        │
│  banco SQLite dev.db │         │   consulta /beds/status│
└─────────────────────┘         └──────────────────────┘
```

---

## 1. Sistema de Registro (`setup-de-leitos`)

### Estrutura
```
setup-de-leitos/
├── backend/
│   ├── app/            (código FastAPI)
│   └── dev.db           (banco SQLite)
└── frontend/
    └── assets/
        ├── app.js        (lógica da tela de registro)
        └── nav.js
```

### Banco de dados (SQLite)

Tabelas principais:
- `wards` — enfermarias. **O nome (`name`) precisa ser único em todo o banco.**
- `beds` — leitos, vinculados a uma `ward` (`ward_id` + `number` únicos por enfermaria).
- `bed_events` — histórico de eventos de status por leito.
- `users` — funções/usuários que registram eventos.

### ⚠️ Ponto de atenção: nomes de `ward`

Como `wards.name` é único no banco inteiro, unidades que originalmente usariam a mesma numeração de enfermaria (ex: `"01"`, `"201"`) precisam de **prefixo** para não colidir:

| Unidade | Nome do `ward` no banco |
|---|---|
| UCC | `UCC-01` |
| RISCO | `RISCO-01` |
| Estabilização | `EST-01` |
| D | `D-01` a `D-04` |
| B | `B-201` a `B-212` |
| Teste, H, UTI-SEMI, A, C, G, I, J | nome numérico direto (`201`, `701`, `101`, `403`, `300`, `602`, `801`, `901`, etc.) |

O `app.js` (`UNIT_BEDS`) precisa usar **exatamente** esses nomes. Se uma unidade nova for adicionada no futuro, sempre conferir se a numeração de enfermaria já não é usada por outra unidade antes de cadastrar no banco.

### Unidade "Teste"

Removida do dropdown de seleção (`registrar.html`) e do `UNIT_BEDS` do `app.js` — não é mais usada no dia a dia. Os leitos `201`–`212` **continuam no banco** (não foram apagados), então eventos antigos ainda são reconhecidos corretamente pelo Painel de Chamada.

---

## 2. Painel de Chamada (`painel-leitos`)

### Estrutura
```
painel-leitos/
├── app/
│   └── main.py                  (backend FastAPI, consulta o Sistema de Registro)
├── static/
│   ├── css/style.css
│   ├── image/
│   └── js/painel_display_tv.js   (lógica do painel)
└── templates/
    └── painel_display.html
```

### Como funciona

1. `main.py` consulta `GET http://10.10.29.90:8000/beds/status` a cada requisição do painel.
2. Repassa os dados pro frontend via `GET /api/leitos`, incluindo o campo `ward` (nome real da enfermaria, sem alteração).
3. `painel_display_tv.js` identifica a unidade de cada leito a partir do `ward`, usando a função `obterUnidadeDoWard()` — que reconhece tanto prefixos de texto (`UCC-`, `B-`, etc.) quanto faixas numéricas (`701`–`710` = H, e assim por diante).
4. A lateral possui duas colunas: uma mostra somente os leitos `APTO`
   (disponíveis) e a outra mostra somente os leitos `DESOCUPADO` e `ALTA`.
5. Cada leito é apresentado por extenso, por exemplo: **Unidade H**, **Leito
   701.1** e **Desocupado**. A tipografia foi ampliada para facilitar a leitura
   em uma TV instalada em posição alta.
6. As cores seguem a paleta visual do hospital:
   - `APTO`: verde;
   - `DESOCUPADO`: azul-petróleo com detalhes em ciano;
   - `ALTA`: azul.
7. Quando o status muda, o mesmo leito é atualizado imediatamente na lateral e
   a movimentação entra na fila do painel principal.
8. O horário apresentado em cada cartão é o `last_event_timestamp`, isto é, o
   momento em que o status do leito foi alterado no Sistema de Registro.
9. Toda mudança para `APTO`, `DESOCUPADO` ou `ALTA` gera uma mensagem de voz
   específica:
   - “Leito disponível. Unidade H. Leito 701.1.”;
   - “Leito desocupado. Unidade H. Leito 701.1.”;
   - “Leito em alta. Unidade H. Leito 701.1.”.
10. A enfermaria não é mostrada nos cartões nem falada. A identificação usa
   somente unidade, leito e status.
11. Leitos `OCUPADO`, `BLOQUEADO`, reservados ou com estados internos não
    aparecem na lateral, não entram no painel principal e não são anunciados.
12. O campo `blocked` possui prioridade sobre o último evento: mesmo que a
    origem ainda informe `last_event_type="APTO"`, um leito com `blocked=true`
    é tratado como `BLOQUEADO` e fica fora do painel.
13. Ao abrir ou atualizar a página, os estados atuais formam uma linha de base
    e não são anunciados novamente.
14. A consulta é feita a cada 1,5 segundo e a rotação das novas chamadas ocorre
    a cada 30 segundos.
15. Quando uma das listas ultrapassa o espaço disponível, sua coluna faz scroll
    automático de forma independente.

### Estados exibidos e comportamento

| Estado recebido | Aparece na lateral | Aparece em uma nova chamada | Voz | Cor |
|---|---:|---:|---:|---|
| `APTO`, `LIVRE` ou `AVAILABLE` | Sim | Sim | Sim | Verde |
| `DESOCUPADO` | Sim | Sim | Sim | Azul-petróleo/ciano |
| `ALTA` | Sim | Sim | Sim | Azul |
| `OCUPADO` ou `OCCUPIED` | Não | Não | Não | — |
| `BLOQUEADO` ou `blocked=true` | Não | Não | Não | — |
| `RESERVADO`, transferência ou estado desconhecido | Não | Não | Não | — |

### Correção de repetição de leitos (28/07/2026)

Foi corrigido o problema em que, ao abrir ou atualizar a página, todos os
leitos aptos voltavam para a fila e eram chamados um por um.

As seguintes proteções foram adicionadas:

- **Identidade estável:** o backend agora repassa o `bed_id` da origem. Quando
  ele não estiver disponível, o painel usa a combinação enfermaria + número do
  leito como chave.
- **Remoção de duplicados:** registros repetidos são consolidados tanto no
  backend quanto no frontend antes da exibição.
- **Lista e chamada separadas:** a lista lateral representa o estado atual da
  API para Apto, Desocupado e Alta. A fila interna contém somente mudanças de
  status que precisam ser apresentadas e anunciadas.
- **Linha de base no carregamento:** abrir a página ou pressionar F5 não gera
  novas chamadas para estados que já estavam registrados.
- **Atualização de status:** Apto, Desocupado e Alta permanecem visíveis com
  cores próprias. Ocupado, Bloqueado, Reservado e estados internos retiram o
  leito da lateral na próxima consulta.
- **Bloqueio prioritário:** `blocked=true` prevalece sobre qualquer último
  evento informado pela origem, impedindo a exibição de leitos bloqueados.
- **Proteção contra consultas simultâneas:** uma nova busca não começa enquanto
  a anterior ainda estiver em andamento, evitando respostas fora de ordem.
- **Proteção contra falhas temporárias:** timeout ou indisponibilidade do
  Sistema de Registro agora gera erro HTTP. A falha não é interpretada como
  uma lista vazia e, por isso, não faz todos os leitos reaparecerem como novos.
- **Atualização dos arquivos estáticos:** os endereços do JavaScript e do CSS
  possuem versão na página HTML para impedir que a TV continue usando código
  antigo em cache.

Comportamento esperado:

1. Ao abrir o painel, os leitos em Apto, Desocupado e Alta aparecem na lateral,
   mas não são anunciados novamente.
2. Se um leito mudar entre Apto, Desocupado e Alta, o cartão troca de status e
   cor, e a mudança aparece com voz no painel principal.
3. Se um leito mudar para Ocupado ou Bloqueado, ele sai da lista e não gera
   aviso.
4. Um leito com `blocked=true` nunca aparece, mesmo que seu último evento seja
   Apto, Desocupado ou Alta.
5. Pressionar F5 mantém a lista baseada no estado atual, sem reiniciar os
   anúncios de todos os leitos.

### Melhorias solicitadas pelos usuários (29–30/07/2026)

- Nome da unidade apresentado por extenso no formato **Unidade H**.
- Número apresentado no formato **Leito 14**, com letras maiores.
- Status acrescentado aos cartões da lateral.
- Exibição simultânea de Apto, Desocupado e Alta na lateral.
- Mudança automática da cor do cartão quando o status do leito muda.
- Voz habilitada para os três estados visíveis.
- Enfermaria removida da mensagem de voz.
- Scroll automático acelerado para comportar a lista maior.
- Cor de Desocupado ajustada para azul-petróleo/ciano, integrada à paleta do
  hospital.
- Correção para impedir a exibição e o anúncio de leitos bloqueados.

Depois de modificar o backend ou os arquivos estáticos, reinicie o serviço e
force a atualização do navegador:

```bash
sudo systemctl restart painel-leitos
```

No navegador, pressione `Ctrl + F5`.

### ⚠️ Ponto de atenção: leitos "sem status"

Um leito recém-cadastrado no banco, sem nenhum evento registrado ainda
(`last_event_type` nulo), **não deve** ser tratado como disponível. A função
`status_do_item()` no `main.py` trata isso explicitamente — ele só entra no
painel quando alguém registrar Apto, Desocupado ou Alta. O mesmo método verifica
o campo `blocked` antes do último evento para garantir que leitos bloqueados
permaneçam ocultos.

### Rodando como serviço permanente (systemd)

O painel roda como serviço systemd na VM, garantindo que continue no ar mesmo após reinício da VM, fechamento de terminal/VS Code ou desconexão do Remote Desktop.

Arquivo de serviço: `/etc/systemd/system/painel-leitos.service`
```ini
[Unit]
Description=Painel de Chamada de Leitos
After=network.target

[Service]
Type=simple
User=caio
WorkingDirectory=/mnt/arquivos/aplicativos/painel-leitos
ExecStart=/mnt/arquivos/aplicativos/painel-leitos/venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8001
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

**Comandos úteis:**
```bash
sudo systemctl status painel-leitos    # ver se está rodando
sudo systemctl restart painel-leitos   # reiniciar (depois de alterar código)
sudo journalctl -u painel-leitos -f    # acompanhar logs em tempo real
```

**Depois de qualquer alteração em `main.py` ou nos arquivos estáticos**, é necessário reiniciar o serviço para aplicar:
```bash
sudo systemctl restart painel-leitos
```

### Acesso

Qualquer computador na mesma rede pode acessar via:
```
http://10.10.29.90:8001/
```
Porta liberada no firewall (`ufw allow 8001/tcp`). Se algum setor não conseguir acessar, é provável que exista segmentação de rede (VLAN) separando aquele setor — nesse caso, contatar a equipe de TI/infraestrutura de rede, não é algo ajustável no código.

---

## Pendências conhecidas

- **Estrutura de pastas duplicada**: existe uma cópia inteira do projeto de
  registro em `/mnt/arquivos/aplicativos/setup-de-leitos (Cópia)/`. Vale
  confirmar se ainda é necessária ou se pode ser removida, para evitar edições
  acidentais no lugar errado no futuro.

---

## Backups

Antes de qualquer alteração no banco (`dev.db`) ou nos arquivos de código, sempre fazer backup:
```bash
cp dev.db dev.db.backup-$(date +%Y%m%d-%H%M)
cp arquivo.py arquivo.py.backup-$(date +%Y%m%d-%H%M)
```
