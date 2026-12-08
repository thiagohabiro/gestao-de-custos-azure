"""Jobs agendados: Advisor, recursos ociosos (Resource Graph), câmbio PTAX e anomalias."""
from __future__ import annotations

import logging
import os
import uuid
from collections import defaultdict
from datetime import date, timedelta

import requests
from azure.identity import DefaultAzureCredential

from . import db, eventos
from .forecast import detect_anomalies

ARG_URL = "https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2022-10-01"
_cred = DefaultAzureCredential()

ADVISOR_QUERY = """
advisorresources
| where type == 'microsoft.advisor/recommendations'
| where tostring(properties.category) == 'Cost'
| project id, subscriptionId, resourceGroup,
    impact = tostring(properties.impact),
    problem = tostring(properties.shortDescription.problem),
    solution = tostring(properties.shortDescription.solution),
    impactedField = tostring(properties.impactedField),
    impactedValue = tostring(properties.impactedValue),
    savings = todouble(properties.extendedProperties.annualSavingsAmount),
    currency = tostring(properties.extendedProperties.savingsCurrency),
    resourceId = tostring(properties.resourceMetadata.resourceId),
    lastUpdated = todatetime(properties.lastUpdated)
"""

# Regras de recursos ociosos/desperdício (boas práticas FinOps - "waste")
IDLE_QUERY = """
resources
| where (type =~ 'microsoft.compute/disks' and tostring(properties.diskState) =~ 'Unattached')
     or (type =~ 'microsoft.network/publicipaddresses' and isnull(properties.ipConfiguration) and isnull(properties.natGateway))
     or (type =~ 'microsoft.compute/virtualmachines' and tostring(properties.extended.instanceView.powerState.code) =~ 'PowerState/deallocated')
     or (type =~ 'microsoft.web/serverfarms' and toint(properties.numberOfSites) == 0 and tostring(sku.tier) !in~ ('Free','Shared'))
     or (type =~ 'microsoft.compute/snapshots' and todatetime(properties.timeCreated) < ago(90d))
     or (type =~ 'microsoft.network/loadbalancers' and array_length(properties.backendAddressPools) == 0 and tostring(sku.name) =~ 'Standard')
     or (type =~ 'microsoft.network/natgateways' and isnull(properties.subnets))
     or (type =~ 'microsoft.network/applicationgateways' and tostring(properties.operationalState) =~ 'Stopped')
| extend reason = case(
    type =~ 'microsoft.compute/disks', 'Disco não anexado',
    type =~ 'microsoft.network/publicipaddresses', 'IP público sem associação',
    type =~ 'microsoft.compute/virtualmachines', 'VM desalocada (discos continuam cobrados)',
    type =~ 'microsoft.web/serverfarms', 'App Service Plan sem aplicações',
    type =~ 'microsoft.compute/snapshots', 'Snapshot com mais de 90 dias',
    type =~ 'microsoft.network/loadbalancers', 'Load Balancer sem backend',
    type =~ 'microsoft.network/natgateways', 'NAT Gateway sem sub-rede',
    'Application Gateway parado')
| extend details = case(
    type =~ 'microsoft.compute/disks', strcat(tostring(sku.name), ' ', tostring(properties.diskSizeGB), ' GB'),
    type =~ 'microsoft.compute/snapshots', strcat('Criado em ', tostring(properties.timeCreated), ' - ', tostring(properties.diskSizeGB), ' GB'),
    type =~ 'microsoft.web/serverfarms', strcat(tostring(sku.tier), ' ', tostring(sku.name)),
    tostring(sku.name))
| project id, subscriptionId, resourceGroup, name, type, reason, details
"""


def _arg(query: str) -> list[dict]:
    token = _cred.get_token("https://management.azure.com/.default").token
    rows, skip = [], None
    while True:
        body = {"query": query, "options": {"resultFormat": "objectArray", "$top": 1000}}
        if skip:
            body["options"]["$skipToken"] = skip
        resp = requests.post(ARG_URL, json=body, headers={"Authorization": f"Bearer {token}"}, timeout=60)
        resp.raise_for_status()
        data = resp.json()
        rows.extend(data.get("data", []))
        skip = data.get("$skipToken")
        if not skip:
            return rows


def _fx(currency: str) -> float:
    if not currency or currency.upper() == "BRL":
        return 1.0
    v = db.scalar("SELECT TOP 1 RateToBRL FROM finops.FxRate WHERE CurrencyCode = ? ORDER BY RateDate DESC", [currency.upper()])
    return float(v) if v else float(os.environ.get("FX_DEFAULT_USD_BRL", "5.40"))


def sync_advisor() -> dict:
    recs = _arg(ADVISOR_QUERY)
    with db.cursor(autocommit=False) as cur:
        cur.execute("DELETE FROM finops.AdvisorRecommendation")
        for r in recs:
            savings = r.get("savings") or 0.0
            cur.execute("""INSERT INTO finops.AdvisorRecommendation (RecommendationId, SubscriptionId, ResourceGroup, ResourceId,
                           ImpactedField, ImpactedValue, Impact, Problem, Solution, AnnualSavings, SavingsCurrency, AnnualSavingsBRL, LastUpdated)
                           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                        [r["id"][:450], (r.get("subscriptionId") or "").lower(), (r.get("resourceGroup") or "").lower() or None,
                         (r.get("resourceId") or "").lower()[:512] or None, (r.get("impactedField") or "")[:200],
                         (r.get("impactedValue") or "")[:260], r.get("impact"), (r.get("problem") or "")[:1000],
                         (r.get("solution") or "")[:1000], savings, (r.get("currency") or "")[:3] or None,
                         round(savings * _fx(r.get("currency") or "BRL"), 2), (r.get("lastUpdated") or "")[:19] or None])

    idle = _arg(IDLE_QUERY)
    with db.cursor(autocommit=False) as cur:
        cur.execute("DELETE FROM finops.IdleResource")
        for r in idle:
            cur.execute("""INSERT INTO finops.IdleResource (ResourceId, SubscriptionId, ResourceGroup, ResourceName, ResourceType, Reason, Details)
                           VALUES (?,?,?,?,?,?,?)""",
                        [r["id"].lower()[:450], r["subscriptionId"].lower(), (r.get("resourceGroup") or "").lower(),
                         r.get("name"), (r.get("type") or "").lower(), r["reason"], (r.get("details") or "")[:1000]])
    db.execute("INSERT INTO etl.IngestionLog (Source, RowsLoaded, Status, FinishedAt) VALUES ('Advisor', ?, 'Succeeded', SYSUTCDATETIME())",
               [len(recs) + len(idle)])
    return {"advisor": len(recs), "idle": len(idle)}


def sync_fx(days: int = 10) -> dict:
    """Cotação PTAX (venda) do Banco Central para USD e EUR."""
    loaded = 0
    end = date.today()
    start = end - timedelta(days=days)
    for cur in ("USD", "EUR"):
        url = ("https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/"
               "CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)"
               f"?@moeda='{cur}'&@dataInicial='{start:%m-%d-%Y}'&@dataFinalCotacao='{end:%m-%d-%Y}'"
               "&$filter=tipoBoletim%20eq%20'Fechamento'&$format=json&$select=cotacaoVenda,dataHoraCotacao")
        try:
            resp = requests.get(url, timeout=30)
            resp.raise_for_status()
            for item in resp.json().get("value", []):
                d = item["dataHoraCotacao"][:10]
                db.execute("""MERGE finops.FxRate AS t USING (SELECT ? AS c, ? AS d, ? AS r) s
                              ON t.CurrencyCode = s.c AND t.RateDate = s.d
                              WHEN MATCHED THEN UPDATE SET RateToBRL = s.r
                              WHEN NOT MATCHED THEN INSERT (CurrencyCode, RateDate, RateToBRL) VALUES (s.c, s.d, s.r);""",
                           [cur, d, item["cotacaoVenda"]])
                loaded += 1
        except requests.RequestException:
            logging.exception("Falha ao obter PTAX para %s", cur)
    return {"rates": loaded}


def run_anomaly_detection(lookback_days: int = 10) -> dict:
    last = db.scalar("SELECT MAX(ChargeDate) FROM cost.CostDaily")
    if not last:
        return {"anomalies": 0}
    last = date.fromisoformat(last)
    start = last - timedelta(days=lookback_days + 30)
    check_from = last - timedelta(days=lookback_days)
    min_delta = float(os.environ.get("ANOMALY_MIN_DELTA_BRL", "50"))

    rows = db.query("""SELECT ChargeDate AS d, SubscriptionId AS sub, COALESCE(ServiceName, '(n/i)') AS svc,
                              COALESCE(ResourceGroup, '(sem grupo)') AS rg, SUM(EffectiveCostBRL) AS v
                       FROM cost.CostDaily WHERE ChargeDate BETWEEN ? AND ?
                       GROUP BY ChargeDate, SubscriptionId, COALESCE(ServiceName, '(n/i)'), COALESCE(ResourceGroup, '(sem grupo)')""",
                    [start, last])
    series: dict[tuple, dict[date, float]] = defaultdict(lambda: defaultdict(float))
    for r in rows:
        d = date.fromisoformat(r["d"])
        v = r["v"] or 0
        series[(r["sub"], "Subscription", r["sub"])][d] += v
        series[(r["sub"], "Service", r["svc"])][d] += v
        series[(r["sub"], "ResourceGroup", r["rg"])][d] += v

    # MERGE da anomalia e gravação do evento custo.anomalia no outbox na MESMA transação (ADR-012).
    # Só anomalia nova (INSERT) gera evento; recalcular uma anomalia existente não publica de novo.
    found = novas = eventos_gravados = 0
    correlationid = f"anomalias-{uuid.uuid4()}"
    eventos_desde = db.scalar("SELECT Value FROM finops.ModuleSetting WHERE Name = 'CoreEventosDesde'")
    if not eventos_desde:
        logging.warning("Outbox: finops.ModuleSetting.CoreEventosDesde ausente; nenhuma anomalia vira evento")
    with db.cursor(autocommit=False) as cur:
        for (sub, dim, val), s in series.items():
            threshold = min_delta * (2 if dim == "Subscription" else 1)
            for a in detect_anomalies(dict(s), check_from, last, min_delta=threshold):
                cur.execute("""SET NOCOUNT ON;
                    MERGE finops.Anomaly AS t
                    USING (SELECT ? AS d, ? AS sub, ? AS dim, ? AS val) s
                    ON t.AnomalyDate = s.d AND t.SubscriptionId = s.sub AND t.Dimension = s.dim AND t.DimensionValue = s.val
                    WHEN MATCHED THEN UPDATE SET ActualCost=?, ExpectedCost=?, UpperBound=?, DeltaCost=?, DeltaPct=?, Score=?, Severity=?
                    WHEN NOT MATCHED THEN INSERT (AnomalyDate, SubscriptionId, Dimension, DimensionValue, ActualCost, ExpectedCost,
                         UpperBound, DeltaCost, DeltaPct, Score, Severity) VALUES (?,?,?,?,?,?,?,?,?,?,?)
                    OUTPUT $action;""",
                    [a["date"], sub, dim, val[:260],
                     a["actual"], a["expected"], a["upper"], a["delta"], a["deltaPct"], a["score"], a["severity"],
                     a["date"], sub, dim, val[:260], a["actual"], a["expected"], a["upper"], a["delta"], a["deltaPct"], a["score"], a["severity"]])
                row = cur.fetchone()
                found += 1
                if row and row[0] == "INSERT":
                    novas += 1
                    if not eventos.deve_publicar(a["date"], eventos_desde):
                        continue  # anomalia anterior à ligação da integração: fica só no painel
                    evento = eventos.custo_anomalia(sub, dim, val[:260], a["date"], a["delta"], correlationid)
                    if evento:
                        eventos.gravar(cur, evento)
                        eventos_gravados += 1
    db.execute("INSERT INTO etl.IngestionLog (Source, RowsLoaded, Status, FinishedAt) VALUES ('Anomaly', ?, 'Succeeded', SYSUTCDATETIME())", [found])
    if eventos_gravados:
        try:  # envio imediato é só otimização; o timer do outbox garante a entrega
            eventos.publicar_pendentes()
        except Exception:  # noqa: BLE001
            logging.exception("Outbox: envio imediato falhou; o timer tenta de novo")
    return {"anomalies": found, "novas": novas, "eventos": eventos_gravados}
