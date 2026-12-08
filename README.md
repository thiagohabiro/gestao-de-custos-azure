# Azure FinOps Dashboard

Portal HTML interativo de **controle de custos do Azure** para todas as assinaturas (CSP), inspirado no
Azure Cost Management e nas práticas da FinOps Foundation. Ele cobre visão por assinatura, filtros cruzados
(grupo de recursos, recurso, tipo, serviço, região, tags), orçamentos com previsão, anomalias, otimização
(Advisor, recursos ociosos, reservas/savings plans) e showback por tags. O acesso é controlado pelo
**Microsoft Entra ID**.

> **Teste rápido (sem Azure):** `cd frontend && python -m http.server 8080` e abra http://localhost:8080.
> Com `mock: true` em `frontend/js/config.js` (padrão), o portal roda com 13 meses de dados fictícios gerados no navegador.

---

## Arquitetura

```
 Assinaturas CSP ── Export FOCUS 1.0 diário (Parquet) ──► Storage "data" / container cost-exports
                                                              │  timer de hora em hora
 Azure Advisor + Resource Graph ─┐                            ▼
 PTAX (Banco Central) ───────────┴──────────► Azure Functions (Python, Flex Consumption)
                                                 │  ingestão, anomalias, Advisor, câmbio
                                                 ▼
                                          Azure SQL Database (serverless, columnstore)
                                                 ▲
                                                 │  API REST /api/* (JWT Entra ID + grupos → assinaturas)
 Usuário ─► Storage "web" (site estático $web) ── HTML + ECharts + MSAL.js (login Entra ID)

 GitHub Actions (OIDC, sem segredos) ─► Bicep (infra) · deploy da API · publicação do site
```

| Camada | Tecnologia | Pasta |
|---|---|---|
| Portal | HTML/CSS/JS puro, ECharts 5.5.1 e MSAL.js 3.10.0 servidos pelo próprio site (`frontend/vendor`) | `frontend/` |
| API e jobs | Azure Functions Python 3.11 (modelo v2) | `api/` |
| Banco | Azure SQL Database serverless (Entra-only) | `sql/` |
| Infra | Bicep | `infra/main.bicep` |
| Entra ID / onboarding | PowerShell + az CLI | `infra/scripts/` |
| CI/CD | GitHub Actions | `.github/workflows/` |

### Segurança

- **O site estático não contém dados.** Todo dado vem da API, que valida o *access token* do Entra ID
  (assinatura, emissor, audiência, expiração e escopo `Dashboard.Read`).
- **Quem pode entrar:** `appRoleAssignmentRequired = true` no SPA e na API. Só membros dos grupos atribuídos
  (`FinOps-Admins` e `FinOps-Readers`) conseguem obter token.
- **O que cada um vê:** os grupos do token (claim `groups`, emitido apenas para grupos atribuídos ao app) são
  cruzados com `sec.AccessGrant` (grupo/usuário → assinatura). A API **sempre** injeta o filtro de
  assinaturas permitidas (`api/shared/filters.py::build_where`). Para dar acesso total, use `*`.
- **Admins** (app role `FinOps.Admin` ou grant `Admin` em `*`) editam orçamentos, acessos, tags e status de anomalias.
  Toda alteração vai para `sec.AuditLog`.
- Sem segredos: a Function usa **Managed Identity** (SQL, Storage, Resource Graph), o GitHub usa **OIDC** e
  o SQL aceita **somente autenticação Entra ID**.

---

## Módulo do Newave Core (fase 1: iframe)

O portal é o módulo `ti-finops` (Custos de Nuvem) do Newave Core. O catálogo do Core abre cada tela pelo hash:
`#overview`, `#analysis`, `#resources`, `#budgets`, `#anomalies`, `#optimization`, `#tags` e `#admin`.

### Iframe e login

- **Quem pode emoldurar:** só o Core (`https://core.nwenergia.com.br` e `https://core-teste.nwenergia.com.br`) e o
  próprio site. O site estático do Storage não envia cabeçalhos, então hoje a proteção é feita no navegador
  (`js/auth.js` confere `location.ancestorOrigins`/`document.referrer` e não carrega nada fora dessa lista).
  O cabeçalho `Content-Security-Policy: frame-ancestors 'self' <origens do Core>` está pronto no Bicep
  (`cabecalhosNoFrontDoor`, desligado). Ligar cria um *rule set* no Front Door compartilhado (`rg-shared-edge`), por
  isso depende de autorização do dono. Não há `X-Frame-Options` (ele não aceita lista de origens).
- **Login dentro do iframe:** o Entra ID não abre em iframe. Dentro do Core o portal tenta `ssoSilent`; se o navegador
  bloquear (cookies de terceiros), o botão **Entrar** abre um **popup**. Token renovado com `acquireTokenSilent` e, se
  precisar de interação, `acquireTokenPopup`. Fora do iframe nada muda (redirect).
- **Pedido ao Core:** se o `<iframe>` usar `sandbox`, ele precisa de `allow-scripts allow-same-origin allow-popups
  allow-popups-to-escape-sandbox allow-forms`, e não pode usar `referrerpolicy="no-referrer"`.
- **Bibliotecas:** ECharts e MSAL ficam em `frontend/vendor/<lib>-<versão>/`, iguais aos pacotes do npm
  (ECharts 5.5.1 `dist/echarts.min.js`, SHA-256 `e84270bd…a3cf`; MSAL 3.10.0 `lib/msal-browser.min.js`,
  SHA-256 `f6129efa…309b`). Para atualizar: `npm pack`, nova pasta com a versão, conferir o hash e trocar o `<script>`.

### Evento `custo.anomalia` (outbox + Service Bus próprio)

Segue a ADR-012 do Core: o FinOps tem o **próprio** Service Bus e é dono do tópico.

1. `jobs.run_anomaly_detection` grava a anomalia e, se ela é **nova**, o evento em `finops.EventOutbox` na mesma
   transação. Anomalias por assinatura e por grupo de recursos viram evento; por serviço, não (seria o mesmo pico).
2. O timer `timer_outbox` (de hora em hora, minuto 20, logo depois da ingestão) envia os pendentes ao tópico `custos`
   com identidade gerenciada (`azure-servicebus` + `DefaultAzureCredential`). Também dá para enviar em
   **Configurações › Ingestão › Enviar eventos ao Core**.
3. Só daqui para frente: a primeira execução do `sql/001_schema.sql` grava `finops.ModuleSetting.CoreEventosDesde`
   com o dia em que a integração foi ligada. Anomalias de antes desse dia ficam só no painel e não viram evento
   (evita uma leva de chamados na Central TI no primeiro dia). Para mudar o corte, atualize essa linha.
4. Idempotência: o `id` do CloudEvent é um uuid5 de (assinatura, dimensão, valor, dia) e vira o `MessageId`; o tópico
   tem detecção de duplicidade de 1 h. Barramento fora do ar só atrasa o evento.

Envelope (CloudEvents 1.0, dados fictícios):

```json
{
  "specversion": "1.0", "id": "uuid5-do-fato", "source": "/modulos/ti-finops",
  "type": "br.com.nwenergia.core.custo.anomalia", "time": "2026-12-01T08:30:00Z",
  "datacontenttype": "application/json", "correlationid": "anomalias-<uuid>",
  "data": { "assinatura": "00000000-0000-0000-0000-000000000001", "projeto": "rg-exemplo", "impactoReais": 1234.56, "dia": "2026-11-30" }
}
```

`projeto` é o grupo de recursos (ausente na anomalia da assinatura inteira). Sem dado sensível.

**Infra (Bicep):** namespace `sb-<prefixo>-finops-*` (Standard, só Entra ID), tópico `custos` (TTL 14 dias,
duplicidade 1 h), subscription `ti-chamados` (Central TI), **Azure Service Bus Data Sender** da Function no tópico,
**Data Receiver** da identidade da Central TI só na subscription dela e alerta de dead-letter. Variável nova do
GitHub: `CENTRAL_TI_PRINCIPAL_ID` (principal da identidade gerenciada da Central TI; vazio = subscription sem papel).
Custo: cerca de R$ 55/mês por ambiente (Service Bus Standard).

### Próximo passo: fase 2 (`core-entry.js` em Shadow DOM), não implementado

1. Gerar `core/<versão>/core-entry.js` (ES module) que exporta `mount(elemento, ctx)`, `unmount(elemento)` e
   `aoNavegar(caminho)`, conforme `docs/05-contrato-de-modulo.md` do Core.
2. Montar o portal dentro de um **Shadow DOM** no `elemento`, com `app.css` dentro da sombra (sem CSS global) e
   ECharts apontando para nós dentro da sombra.
3. Trocar o MSAL próprio por `ctx.getToken(escopo)`, rotas por `ctx.rotaBase` (`/m/ti-finops/...`) e o menu lateral
   pelo trilho do Core (`aoNavegar` recebe `/visao-geral`, `/anomalias` etc.).
4. Publicar no endereço próprio com CORS só para o Core; a URL antiga continua no ar como contingência.
5. Manifesto no Core: `modo: "federado"`, `fase: 1`, `entrada` com a versão no caminho.

---

## Indicadores (KPIs FinOps)

| KPI | Definição |
|---|---|
| Custo no período | Soma do custo (amortizado ou real) com variação contra o período anterior equivalente |
| Previsão do mês | Realizado no mês + projeção (média ponderada de 14 dias × sazonalidade por dia da semana, faixa de 80%) |
| % do orçamento | Realizado e previsão ÷ orçamento mensal do escopo |
| Média diária / taxa mensal (run rate) | Custo médio por dia × 30,4 |
| Taxa de economia efetiva (ESR) | (custo de lista − custo efetivo) ÷ custo de lista |
| Cobertura de compromissos | Gasto coberto por RI/SP ÷ (coberto + on-demand elegível) |
| Utilização de compromissos | Usado ÷ (usado + não utilizado) |
| Custo alocado por tags | % do custo em recursos com **todas** as tags obrigatórias |
| Economia potencial | Advisor (anual ÷ 12) + custo de 30 dias dos recursos ociosos |
| Anomalias | Dias com custo > mediana móvel de 28 dias + 3,5 × MAD, com impacto mínimo configurável |

**Amortizado vs. real:** o seletor *Amortizado* usa `EffectiveCost`, com a compra de reservas distribuída
pelo uso. É a visão de gestão e showback. *Real (faturado)* usa `BilledCost`, que bate com a fatura.

---

## Telas

- **Visão geral:** 8 KPIs, curva acumulada com previsão e orçamento, custo por assinatura, top serviços, grupos e
  recursos (com marcador do período anterior), tendência de 12 meses, mapa de custos (treemap) e maiores variações.
- **Análise de custos:** explorador no estilo Cost Analysis. Agrupa por qualquer dimensão ou tag, com
  granularidade diária ou mensal, gráfico em colunas, área, linhas ou acumulado, três rosquinhas e tabela com
  drill-down (assinatura › grupo › recurso; serviço › medidor › recurso).
- **Recursos:** inventário paginado e ordenado no servidor, com busca, tags e variação. Um painel lateral
  mostra o custo diário por medidor e tem link para o portal.
- **Orçamentos:** consumo × previsão × orçamento, burn-down com linhas de alerta e cadastro (admins).
- **Anomalias:** série diária com marcadores e triagem (Nova › Em análise › Esperada › Resolvida).
- **Otimização:** recomendações do Advisor, recursos ociosos, cobertura mensal e utilização de compromissos.
- **Tags e showback:** conformidade por tag obrigatória, showback/chargeback por qualquer tag (com exportação)
  e recursos sem tags.
- **Configurações (admins):** acessos grupo → assinatura, metadados das assinaturas, tags obrigatórias e
  saúde da ingestão, com botões para executar os jobs.

Todo gráfico é clicável e vira **filtro cruzado**. Os filtros ficam na URL (**Copiar link** compartilha a visão
exata). Há tema claro/escuro e o layout se adapta ao celular.

---

## Implantação

### Pré-requisitos

- Azure CLI (`az login`) com **Owner** na assinatura que hospedará a dashboard e **Application Administrator** no Entra ID
- PowerShell 7+, GitHub CLI (opcional)
- **CSP:** o parceiro deve habilitar a política *“Visibilidade de custos para o cliente”* (Azure Plan).
  Sem ela o Cost Management não expõe custos e os exports vêm vazios. Os valores refletem os preços de
  varejo/pay-as-you-go expostos ao cliente, não necessariamente o preço negociado com o parceiro.

### 1. Entra ID, resource group e identidade do GitHub (uma vez)

```powershell
cd infra/scripts
./setup-entra.ps1 -SubscriptionId <assinatura-hospedagem> -ResourceGroup rg-finops-dashboard `
                  -Location brazilsouth -Prefix nwe -GitHubRepo thiagohabiro/gestao-de-custos-azure
```

Cria os grupos `FinOps-Admins`, `FinOps-Readers` e `FinOps-SQL-Admins`, os app registrations (API, Portal e
GitHub Deploy com credencial federada), atribui os grupos e imprime as **variáveis do repositório**. O script
grava as variáveis automaticamente se o `gh` estiver autenticado.

### 2. Infraestrutura e banco

No GitHub: **Actions › infra › Run workflow**. O workflow faz o deploy do Bicep, habilita o site estático,
libera temporariamente o IP do runner no SQL e aplica `sql/001…003`. O resumo da execução mostra o
endpoint do site, a Function e o SQL.

### 3. Redirect URI do portal

```powershell
./add-redirect-uri.ps1 -SpaAppId <SPA_CLIENT_ID> -Url https://<storage-web>.z15.web.core.windows.net/
```

### 4. API e portal

Rode os workflows **api** e **web**. Eles também rodam automaticamente a cada push em `api/**` e `frontend/**`.
O workflow `web` gera o `config.js` de produção (`mock: false`).

### 5. Onboarding das assinaturas (exports FOCUS + permissões)

```powershell
./onboard-subscriptions.ps1 -DataStorageId <dataStorageId> -FunctionPrincipalId <functionPrincipalId> -BackfillMonths 12
```

Para cada assinatura, o script cria o export diário `finops-focus-daily` (FOCUS 1.0r2, Parquet, mês corrente),
dispara o backfill de 12 meses e concede **Reader** à Function (Advisor/Resource Graph). Os arquivos aparecem
em algumas horas e a Function carrega novos manifests de hora em hora. Em **Configurações › Ingestão** é
possível forçar a carga.

### 6. Acessos

1. Inclua pessoas nos grupos `FinOps-Admins` (tudo) ou `FinOps-Readers`.
2. Para acesso por assinatura, crie grupos por área (ex.: `GRP-Time-Dados`), atribua-os ao enterprise app
   **"Azure FinOps Dashboard API"** com o papel *FinOps Reader* e mapeie-os em **Configurações › Acessos**.

---

## Desenvolvimento local

```bash
# Portal com dados fictícios
cd frontend && python -m http.server 8080

# Testes da API (sem Azure)
cd api && python -m pytest -q tests && cd ..

# API (requer Azure Functions Core Tools, ODBC Driver 18 e az login com acesso ao SQL)
cd api
cp local.settings.sample.json local.settings.json   # preencha os valores
python -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt
func start
```

Para apontar o portal local para a API local, use em `frontend/js/config.js` `mock: false` e
`apiBaseUrl: "http://localhost:7071/api"`, além do redirect `http://localhost:8080/` (já criado pelo script).

---

## Modelo de dados (resumo)

| Tabela | Conteúdo |
|---|---|
| `cost.CostDaily` | Fato FOCUS agregado por dia/recurso/medidor (columnstore), valores originais e em BRL |
| `cost.ResourceTag` | Último valor de cada tag por recurso (chaves em minúsculas) |
| `dim.Subscription` | Assinaturas e metadados (dono, centro de custo, ambiente) |
| `finops.Budget` / `Anomaly` / `AdvisorRecommendation` / `IdleResource` / `TagPolicy` / `FxRate` | Recursos FinOps |
| `sec.AccessGrant` / `sec.AuditLog` | Permissões por assinatura e auditoria |
| `etl.IngestionLog` | Controle idempotente dos manifests processados |

A carga é **idempotente**: cada export regrava o mês, e `etl.usp_ApplyCostLoad` substitui o intervalo
(assinatura + datas). A retenção padrão é de 25 meses, o que permite comparar ano contra ano.

## Custos estimados da solução

Valores aproximados para cerca de 10 assinaturas: Azure SQL serverless (0,5–2 vCores, pausa automática) de
R$ 150 a 400/mês; Functions Flex Consumption, Storage e Log Analytics normalmente abaixo de R$ 100/mês.

## Limitações conhecidas

- Os custos do Azure são consolidados com 8 a 48 horas de atraso. A dashboard indica a data do último dado.
- O claim `groups` tem limite de 200 grupos no token. Por isso o app emite apenas os grupos **atribuídos ao app**
  (`groupMembershipClaims = ApplicationGroup`).
- Conta de armazenamento estática não permite cabeçalhos HTTP personalizados (CSP/HSTS). O site fica atrás do
  **Azure Front Door compartilhado** (`rg-shared-edge`, exceção documentada à ADR-012 do Core); o CSP
  `frame-ancestors` está pronto no Bicep, desligado (`cabecalhosNoFrontDoor`), até a autorização do dono.
