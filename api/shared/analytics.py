"""Consultas analíticas usadas pela dashboard."""
from __future__ import annotations

import csv
import io
import time
from collections import defaultdict
from datetime import date, timedelta

from . import db
from .auth import UserContext
from .filters import (UNTAGGED, Filters, FilterError, build_where, cost_column,
                      dimension_exprs, tag_path)
from .forecast import forecast, month_end_forecast

FROM = "FROM cost.CostDaily c LEFT JOIN dim.Subscription s ON s.SubscriptionId = c.SubscriptionId"
OTHERS = "Outros"
_last_date_cache: dict[str, tuple[float, date | None]] = {}


# ---------------------------------------------------------------- utilitários
def last_data_date(user: UserContext) -> date | None:
    key = ",".join(user.subscriptions)
    hit = _last_date_cache.get(key)
    if hit and hit[0] > time.time():
        return hit[1]
    if not user.subscriptions:
        return None
    ph = ",".join("?" * len(user.subscriptions))
    v = db.scalar(f"SELECT MAX(ChargeDate) FROM cost.CostDaily WHERE SubscriptionId IN ({ph})", user.subscriptions)
    d = date.fromisoformat(v) if v else None
    _last_date_cache[key] = (time.time() + 600, d)
    return d


def _required_tags() -> list[str]:
    return [r["TagKey"] for r in db.query("SELECT TagKey FROM finops.TagPolicy WHERE IsRequired = 1 ORDER BY TagKey")]


def _missing_required_sql(tags: list[str]) -> tuple[str, list]:
    if not tags:
        return "1 = 0", []
    return "(" + " OR ".join("JSON_VALUE(c.Tags, ?) IS NULL" for _ in tags) + ")", [tag_path(t) for t in tags]


def daily_series(flt: Filters, user: UserContext, start: date, end: date) -> dict[date, float]:
    where, params = build_where(flt, user, date_from=start, date_to=end)
    rows = db.query(f"SELECT c.ChargeDate AS d, SUM({cost_column(flt.metric)}) AS v {FROM} WHERE {where} GROUP BY c.ChargeDate", params)
    return {date.fromisoformat(r["d"]): r["v"] or 0.0 for r in rows}


def _only_subscription_filters(flt: Filters) -> bool:
    return not flt.tags and all(k == "subscriptions" for k in flt.lists)


def _budget_total(flt: Filters, user: UserContext) -> float | None:
    """Orçamento mensal aplicável ao escopo atual (apenas quando o filtro é por assinatura)."""
    if not _only_subscription_filters(flt):
        return None
    subs = sorted(set(flt.lists.get("subscriptions", [])) & set(user.subscriptions)) or user.subscriptions
    if not subs:
        return None
    ph = ",".join("?" * len(subs))
    v = db.scalar(
        f"SELECT SUM(MonthlyAmount) FROM finops.Budget WHERE IsActive = 1 AND ScopeType = 'Subscription' "
        f"AND LOWER(SubscriptionId) IN ({ph}) AND StartDate <= CAST(GETUTCDATE() AS DATE) "
        f"AND (EndDate IS NULL OR EndDate >= CAST(GETUTCDATE() AS DATE))", subs)
    return float(v) if v else None


def _month_end(d: date) -> date:
    return (d.replace(day=1) + timedelta(days=32)).replace(day=1) - timedelta(days=1)


# ---------------------------------------------------------------- endpoints
def me(user: UserContext) -> dict:
    subs = []
    if user.subscriptions:
        ph = ",".join("?" * len(user.subscriptions))
        subs = db.query(
            f"SELECT LOWER(SubscriptionId) AS id, SubscriptionName AS name, BusinessOwner AS owner, CostCenter AS costCenter, "
            f"Environment AS environment FROM dim.Subscription WHERE LOWER(SubscriptionId) IN ({ph}) ORDER BY SubscriptionName",
            user.subscriptions)
    last = last_data_date(user)
    return {
        "name": user.name, "upn": user.upn, "isAdmin": user.is_admin,
        "subscriptions": subs, "lastDataDate": last.isoformat() if last else None,
        "currency": "BRL", "requiredTags": _required_tags(),
    }


def filter_options(flt: Filters, user: UserContext) -> dict:
    where, params = build_where(flt, user, ignore={"resourceGroups", "resourceTypes", "services", "regions",
                                                    "resources", "serviceCategories", "meters", "pricingCategories", "tags"})
    col = cost_column(flt.metric)
    rows = db.query(f"""
        SELECT LOWER(c.ResourceGroup) AS rg, c.ResourceType AS rt, c.ServiceName AS svc, c.RegionName AS reg,
               c.ServiceCategory AS cat, c.MeterCategory AS meter, c.PricingCategory AS pc,
               GROUPING_ID(LOWER(c.ResourceGroup), c.ResourceType, c.ServiceName, c.RegionName, c.ServiceCategory,
                           c.MeterCategory, c.PricingCategory) AS gid,
               SUM({col}) AS cost
        {FROM} WHERE {where}
        GROUP BY GROUPING SETS ((LOWER(c.ResourceGroup)), (c.ResourceType), (c.ServiceName), (c.RegionName),
                                (c.ServiceCategory), (c.MeterCategory), (c.PricingCategory))""", params)
    out: dict[str, list] = defaultdict(list)
    mapping = {"rg": "resourceGroups", "rt": "resourceTypes", "svc": "services", "reg": "regions",
               "cat": "serviceCategories", "meter": "meters", "pc": "pricingCategories"}
    for r in sorted(rows, key=lambda x: -(x["cost"] or 0)):
        for k, target in mapping.items():
            if r[k] is not None:
                out[target].append({"value": r[k], "cost": round(r["cost"] or 0, 2)})
                break
    res = db.query(f"""
        SELECT TOP 500 LOWER(c.ResourceId) AS value, MAX(c.ResourceName) AS label, MAX(c.ResourceType) AS type,
               SUM({col}) AS cost
        {FROM} WHERE {where} AND c.ResourceId IS NOT NULL
        GROUP BY LOWER(c.ResourceId) ORDER BY cost DESC""", params)
    out["resources"] = [{"value": r["value"], "label": r["label"], "type": r["type"], "cost": round(r["cost"] or 0, 2)} for r in res]

    ph = ",".join("?" * len(user.subscriptions)) or "''"
    tag_rows = db.query(f"""
        SELECT TagKey, TagValue, COUNT(*) AS n FROM cost.ResourceTag
        WHERE LOWER(SubscriptionId) IN ({ph}) GROUP BY TagKey, TagValue""", user.subscriptions)
    tags: dict[str, list] = defaultdict(list)
    for r in sorted(tag_rows, key=lambda x: -x["n"]):
        if len(tags[r["TagKey"]]) < 200:
            tags[r["TagKey"]].append(r["TagValue"])
    out["tags"] = [{"key": k, "values": v} for k, v in sorted(tags.items())]
    return out


def summary(flt: Filters, user: UserContext) -> dict:
    col = cost_column(flt.metric)
    req = _required_tags()
    missing_sql, missing_params = _missing_required_sql(req)
    where, params = build_where(flt, user)
    row = db.query(f"""
        SELECT SUM({col}) AS total,
               SUM(CASE WHEN c.ChargeCategory = 'Usage' AND c.ListCostBRL > 0 THEN c.ListCostBRL END) AS listCost,
               SUM(CASE WHEN c.ChargeCategory = 'Usage' AND c.ListCostBRL > 0 THEN c.EffectiveCostBRL END) AS effOnList,
               SUM(CASE WHEN c.PricingCategory = 'Committed' AND ISNULL(c.CommitmentDiscountStatus, 'Used') <> 'Unused'
                        THEN c.EffectiveCostBRL END) AS committed,
               SUM(CASE WHEN c.PricingCategory = 'Standard' AND c.CommitmentEligible = 1 THEN c.EffectiveCostBRL END) AS eligibleOnDemand,
               SUM(CASE WHEN c.CommitmentDiscountStatus = 'Used' THEN c.EffectiveCostBRL END) AS commitUsed,
               SUM(CASE WHEN c.CommitmentDiscountStatus = 'Unused' THEN c.EffectiveCostBRL END) AS commitUnused,
               SUM(CASE WHEN {missing_sql} THEN {col} END) AS untagged,
               COUNT(DISTINCT c.ResourceId) AS resources
        {FROM} WHERE {where}""", missing_params + params)[0]
    total = row["total"] or 0.0

    prev = flt.previous()
    pwhere, pparams = build_where(prev, user)
    prev_total = db.scalar(f"SELECT SUM({col}) {FROM} WHERE {pwhere}", pparams) or 0.0

    series = daily_series(flt, user, flt.start, flt.end)
    days = sorted(series)
    spark = [round(series[d], 2) for d in days]

    last = last_data_date(user)
    mtd = fc_month = None
    if last:
        hist = daily_series(flt, user, last - timedelta(days=62), last)
        mtd, fc_month = month_end_forecast(hist, last)
    budget = _budget_total(flt, user)

    committed = row["committed"] or 0.0
    eligible = row["eligibleOnDemand"] or 0.0
    used, unused = row["commitUsed"] or 0.0, row["commitUnused"] or 0.0
    list_cost = row["listCost"] or 0.0

    ph = ",".join("?" * len(user.subscriptions)) or "''"
    sel_subs = sorted(set(flt.lists.get("subscriptions", [])) & set(user.subscriptions)) or user.subscriptions
    sph = ",".join("?" * len(sel_subs)) or "''"
    advisor = db.scalar(f"SELECT SUM(AnnualSavingsBRL) FROM finops.AdvisorRecommendation WHERE LOWER(SubscriptionId) IN ({sph})", sel_subs) or 0.0
    idle = db.scalar(f"""
        SELECT SUM(c.EffectiveCostBRL) FROM cost.CostDaily c
        JOIN finops.IdleResource i ON LOWER(i.ResourceId) = c.ResourceId
        WHERE c.SubscriptionId IN ({sph}) AND c.ChargeDate > DATEADD(DAY, -30, CAST(GETUTCDATE() AS DATE))""", sel_subs) or 0.0
    anomalies = db.scalar(f"""
        SELECT COUNT(*) FROM finops.Anomaly WHERE LOWER(SubscriptionId) IN ({sph})
        AND Status IN ('Nova','Em análise') AND AnomalyDate BETWEEN ? AND ?""", sel_subs + [flt.start, flt.end]) or 0

    return {
        "period": {"from": flt.start.isoformat(), "to": flt.end.isoformat(), "days": flt.days},
        "previousPeriod": {"from": prev.start.isoformat(), "to": prev.end.isoformat()},
        "total": round(total, 2),
        "previousTotal": round(prev_total, 2),
        "deltaPct": round((total - prev_total) / prev_total * 100, 2) if prev_total else None,
        "avgDaily": round(total / max(len(days), 1), 2),
        "runRateMonthly": round(total / max(len(days), 1) * 30.4, 2),
        "sparkline": spark,
        "lastDataDate": last.isoformat() if last else None,
        "monthToDate": mtd, "forecastMonth": fc_month, "budgetMonth": budget,
        "budgetPct": round(mtd / budget * 100, 2) if budget and mtd is not None else None,
        "forecastBudgetPct": round(fc_month / budget * 100, 2) if budget and fc_month else None,
        "esr": round((list_cost - (row["effOnList"] or 0)) / list_cost * 100, 2) if list_cost else None,
        "savingsRealized": round(list_cost - (row["effOnList"] or 0), 2),
        "commitmentCoverage": round(committed / (committed + eligible) * 100, 2) if (committed + eligible) else None,
        "commitmentUtilization": round(used / (used + unused) * 100, 2) if (used + unused) else None,
        "untaggedCost": round(row["untagged"] or 0, 2),
        "allocatedPct": round((1 - (row["untagged"] or 0) / total) * 100, 2) if total else None,
        "potentialSavingsMonthly": round(advisor / 12 + idle, 2),
        "openAnomalies": int(anomalies),
        "resourceCount": row["resources"] or 0,
    }


def trend(flt: Filters, user: UserContext, granularity: str = "day", group_by: str | None = None, top: int = 7) -> dict:
    col = cost_column(flt.metric)
    if granularity not in ("day", "month"):
        raise FilterError("granularity deve ser 'day' ou 'month'")
    period_expr = "c.ChargeDate" if granularity == "day" else "DATEFROMPARTS(YEAR(c.ChargeDate), MONTH(c.ChargeDate), 1)"
    where, params = build_where(flt, user)

    if group_by:
        kexpr, lexpr, dparams = dimension_exprs(group_by)
        rows = db.query(f"""
            SELECT x.p, x.k, MAX(x.l) AS l, SUM(x.v) AS v FROM (
                SELECT {period_expr} AS p, {kexpr} AS k, {lexpr} AS l, {col} AS v {FROM} WHERE {where}
            ) x GROUP BY x.p, x.k""", dparams + params)
    else:
        rows = db.query(f"""
            SELECT x.p, N'total' AS k, N'Total' AS l, SUM(x.v) AS v FROM (
                SELECT {period_expr} AS p, {col} AS v {FROM} WHERE {where}
            ) x GROUP BY x.p""", params)

    # eixo completo de períodos
    periods: list[str] = []
    d = flt.start if granularity == "day" else flt.start.replace(day=1)
    while d <= flt.end:
        periods.append(d.isoformat())
        d = d + timedelta(days=1) if granularity == "day" else (d + timedelta(days=32)).replace(day=1)
    idx = {p: i for i, p in enumerate(periods)}

    totals_by_key: dict[str, float] = defaultdict(float)
    labels: dict[str, str] = {}
    for r in rows:
        totals_by_key[r["k"]] += r["v"] or 0
        labels[r["k"]] = r["l"]
    ranked = sorted(totals_by_key, key=lambda k: -totals_by_key[k])
    keep = set(ranked[:top])
    series_map: dict[str, list[float]] = {}
    for r in rows:
        key = r["k"] if r["k"] in keep else OTHERS
        series_map.setdefault(key, [0.0] * len(periods))
        i = idx.get(r["p"])
        if i is not None:
            series_map[key][i] += r["v"] or 0
    order = [k for k in ranked if k in keep] + ([OTHERS] if OTHERS in series_map else [])
    series = [{"key": k, "label": labels.get(k, k), "values": [round(v, 2) for v in series_map[k]],
               "total": round(sum(series_map[k]), 2)} for k in order]
    total = [round(sum(s["values"][i] for s in series), 2) for i in range(len(periods))]
    cumulative, acc = [], 0.0
    for v in total:
        acc += v
        cumulative.append(round(acc, 2))

    result = {"granularity": granularity, "groupBy": group_by, "periods": periods, "series": series,
              "total": total, "cumulative": cumulative, "forecast": None, "budgetMonthly": _budget_total(flt, user)}

    last = last_data_date(user)
    if granularity == "day" and last and flt.start <= last <= flt.end + timedelta(days=1):
        until = max(flt.end, _month_end(last)) if flt.end >= last else None
        if until:
            hist = daily_series(flt, user, last - timedelta(days=62), last)
            fc = forecast(hist, last, until)
            result["forecast"] = fc
            result["lastDataDate"] = last.isoformat()
    return result


def breakdown(flt: Filters, user: UserContext, group_by: str, top: int = 10) -> dict:
    col = cost_column(flt.metric)
    top = max(1, min(int(top), 500))
    kexpr, lexpr, dparams = dimension_exprs(group_by)
    where, params = build_where(flt, user)
    sql = f"""
        SELECT x.k, MAX(x.l) AS l, MAX(x.sub) AS sub, SUM(x.v) AS v FROM (
            SELECT {kexpr} AS k, {lexpr} AS l, c.SubscriptionId AS sub, {col} AS v {FROM} WHERE {{where}}
        ) x GROUP BY x.k"""
    cur = db.query(sql.format(where=where), dparams + params)
    total = sum(r["v"] or 0 for r in cur)
    ranked = sorted(cur, key=lambda r: -(r["v"] or 0))
    head = ranked[:top]

    prev = flt.previous()
    pwhere, pparams = build_where(prev, user)
    prev_rows = {r["k"]: r["v"] or 0 for r in db.query(sql.format(where=pwhere), dparams + pparams)}

    rows = []
    for r in head:
        v = r["v"] or 0
        p = prev_rows.get(r["k"], 0.0)
        rows.append({"key": r["k"], "label": r["l"], "subscriptionId": r["sub"], "cost": round(v, 2), "prevCost": round(p, 2),
                     "delta": round(v - p, 2), "deltaPct": round((v - p) / p * 100, 2) if p else None,
                     "share": round(v / total * 100, 2) if total else 0})
    rest = ranked[top:]
    others = None
    if rest:
        ov = sum(r["v"] or 0 for r in rest)
        op = sum(prev_rows.get(r["k"], 0) for r in rest)
        others = {"key": OTHERS, "label": f"{OTHERS} ({len(rest)})", "cost": round(ov, 2), "prevCost": round(op, 2),
                  "delta": round(ov - op, 2), "share": round(ov / total * 100, 2) if total else 0}
    return {"groupBy": group_by, "total": round(total, 2), "previousTotal": round(sum(prev_rows.values()), 2),
            "rows": rows, "others": others, "count": len(ranked)}


def treemap(flt: Filters, user: UserContext, limit: int = 400) -> dict:
    col = cost_column(flt.metric)
    where, params = build_where(flt, user)
    rows = db.query(f"""
        SELECT TOP {int(limit)} c.SubscriptionId AS sub, MAX(COALESCE(s.SubscriptionName, c.SubscriptionId)) AS subName,
               COALESCE(c.ResourceGroup, N'(sem grupo)') AS rg, COALESCE(c.ResourceId, N'(sem recurso)') AS rid,
               MAX(COALESCE(c.ResourceName, c.MeterCategory)) AS name, SUM({col}) AS v
        {FROM} WHERE {where}
        GROUP BY c.SubscriptionId, COALESCE(c.ResourceGroup, N'(sem grupo)'), COALESCE(c.ResourceId, N'(sem recurso)')
        HAVING SUM({col}) > 0 ORDER BY v DESC""", params)
    tree: dict = {}
    for r in rows:
        sub = tree.setdefault(r["sub"], {"key": r["sub"], "name": r["subName"], "children": {}})
        rg = sub["children"].setdefault(r["rg"], {"key": r["rg"], "name": r["rg"], "children": []})
        rg["children"].append({"key": r["rid"], "name": r["name"] or r["rid"].split("/")[-1], "value": round(r["v"], 2)})
    return {"children": [
        {"key": s["key"], "name": s["name"], "children": [
            {"key": g["key"], "name": g["name"], "children": g["children"]} for g in s["children"].values()]}
        for s in tree.values()]}


def resources(flt: Filters, user: UserContext, page: int = 1, page_size: int = 50, sort: str = "cost",
              direction: str = "desc", search: str | None = None) -> dict:
    col = cost_column(flt.metric)
    page_size = max(10, min(int(page_size), 500))
    page = max(1, int(page))
    where, params = build_where(flt, user)
    if search:
        where += " AND (c.ResourceName LIKE ? OR c.ResourceGroup LIKE ? OR c.ResourceType LIKE ?)"
        like = f"%{search.strip()}%"
        params += [like, like, like]
    sort_col = {"cost": "cost", "name": "name", "type": "type", "resourceGroup": "rg", "subscription": "subName",
                "region": "region", "service": "service"}.get(sort, "cost")
    direction = "ASC" if direction == "asc" else "DESC"
    rows = db.query(f"""
        SELECT c.ResourceId AS id, MAX(c.ResourceName) AS name, MAX(c.ResourceType) AS type, MAX(c.ResourceGroup) AS rg,
               MAX(c.SubscriptionId) AS sub, MAX(COALESCE(s.SubscriptionName, c.SubscriptionId)) AS subName,
               MAX(c.ServiceName) AS service, MAX(c.RegionName) AS region, SUM({col}) AS cost,
               COUNT(*) OVER () AS totalRows
        {FROM} WHERE {where} AND c.ResourceId IS NOT NULL
        GROUP BY c.ResourceId
        ORDER BY {sort_col} {direction}, id
        OFFSET ? ROWS FETCH NEXT ? ROWS ONLY""", params + [(page - 1) * page_size, page_size])
    ids = [r["id"] for r in rows]
    prev_map: dict[str, float] = {}
    tags_map: dict[str, dict] = defaultdict(dict)
    if ids:
        prev = flt.previous()
        pwhere, pparams = build_where(prev, user)
        ph = ",".join("?" * len(ids))
        for r in db.query(f"SELECT c.ResourceId AS id, SUM({col}) AS v {FROM} WHERE {pwhere} AND c.ResourceId IN ({ph}) GROUP BY c.ResourceId", pparams + ids):
            prev_map[r["id"]] = r["v"] or 0
        for r in db.query(f"SELECT ResourceId, TagKey, TagValue FROM cost.ResourceTag WHERE ResourceId IN ({ph})", ids):
            tags_map[r["ResourceId"]][r["TagKey"]] = r["TagValue"]
    out = []
    for r in rows:
        p = prev_map.get(r["id"], 0.0)
        out.append({"id": r["id"], "name": r["name"], "type": r["type"], "resourceGroup": r["rg"], "subscriptionId": r["sub"],
                    "subscriptionName": r["subName"], "service": r["service"], "region": r["region"], "cost": round(r["cost"] or 0, 2),
                    "prevCost": round(p, 2), "delta": round((r["cost"] or 0) - p, 2),
                    "deltaPct": round(((r["cost"] or 0) - p) / p * 100, 2) if p else None, "tags": tags_map.get(r["id"], {})})
    return {"rows": out, "total": rows[0]["totalRows"] if rows else 0, "page": page, "pageSize": page_size}


def resources_csv(flt: Filters, user: UserContext) -> str:
    data = resources(flt, user, page=1, page_size=500)
    rows = list(data["rows"])
    page = 2
    while len(rows) < min(data["total"], 20000):
        more = resources(flt, user, page=page, page_size=500)["rows"]
        if not more:
            break
        rows += more
        page += 1
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=";")
    w.writerow(["Recurso", "Tipo", "Grupo de recursos", "Assinatura", "Serviço", "Região", "Custo (BRL)",
                "Período anterior (BRL)", "Variação (BRL)", "Variação %", "Tags", "ResourceId"])
    for r in rows:
        w.writerow([r["name"], r["type"], r["resourceGroup"], r["subscriptionName"], r["service"], r["region"],
                    f"{r['cost']:.2f}".replace(".", ","), f"{r['prevCost']:.2f}".replace(".", ","),
                    f"{r['delta']:.2f}".replace(".", ","), "" if r["deltaPct"] is None else f"{r['deltaPct']:.1f}".replace(".", ","),
                    "; ".join(f"{k}={v}" for k, v in r["tags"].items()), r["id"]])
    return "﻿" + buf.getvalue()


def resource_tags(user: UserContext, resource_id: str) -> dict:
    rows = db.query("SELECT TagKey, TagValue, SubscriptionId, LastSeen FROM cost.ResourceTag WHERE ResourceId = ?", [resource_id.lower()])
    rows = [r for r in rows if user.can_see(r["SubscriptionId"])]
    return {"tags": {r["TagKey"]: r["TagValue"] for r in rows}}


def commitment(flt: Filters, user: UserContext) -> dict:
    where, params = build_where(flt, user)
    rows = db.query(f"""
        SELECT DATEFROMPARTS(YEAR(c.ChargeDate), MONTH(c.ChargeDate), 1) AS m,
               SUM(CASE WHEN c.PricingCategory = 'Committed' AND ISNULL(c.CommitmentDiscountStatus,'Used') <> 'Unused' THEN c.EffectiveCostBRL ELSE 0 END) AS committed,
               SUM(CASE WHEN c.PricingCategory = 'Standard' AND c.CommitmentEligible = 1 THEN c.EffectiveCostBRL ELSE 0 END) AS onDemand,
               SUM(CASE WHEN c.CommitmentDiscountStatus = 'Unused' THEN c.EffectiveCostBRL ELSE 0 END) AS unused,
               SUM(CASE WHEN c.PricingCategory = 'Dynamic' THEN c.EffectiveCostBRL ELSE 0 END) AS spot,
               SUM(CASE WHEN c.PricingCategory = 'Committed' AND c.ListCostBRL > 0 THEN c.ListCostBRL - c.EffectiveCostBRL ELSE 0 END) AS savings
        {FROM} WHERE {where}
        GROUP BY DATEFROMPARTS(YEAR(c.ChargeDate), MONTH(c.ChargeDate), 1) ORDER BY m""", params)
    by_commit = db.query(f"""
        SELECT COALESCE(c.CommitmentDiscountName, N'(sem nome)') AS name, MAX(c.CommitmentDiscountType) AS type,
               SUM(CASE WHEN c.CommitmentDiscountStatus = 'Used' THEN c.EffectiveCostBRL ELSE 0 END) AS used,
               SUM(CASE WHEN c.CommitmentDiscountStatus = 'Unused' THEN c.EffectiveCostBRL ELSE 0 END) AS unused
        {FROM} WHERE {where} AND c.CommitmentDiscountStatus IS NOT NULL
        GROUP BY COALESCE(c.CommitmentDiscountName, N'(sem nome)') ORDER BY SUM(CASE WHEN c.CommitmentDiscountStatus IN ('Used','Unused') THEN c.EffectiveCostBRL ELSE 0 END) DESC""", params)
    for r in by_commit:
        tot = (r["used"] or 0) + (r["unused"] or 0)
        r["utilization"] = round((r["used"] or 0) / tot * 100, 2) if tot else None
    return {"monthly": rows, "commitments": by_commit}


def tag_compliance(flt: Filters, user: UserContext, showback_key: str | None = None) -> dict:
    col = cost_column(flt.metric)
    req = _required_tags()
    policies = db.query("SELECT TagKey AS [key], DisplayName AS displayName, IsRequired AS required, Description AS description FROM finops.TagPolicy ORDER BY TagKey")
    where, params = build_where(flt, user)
    per_tag = []
    total = db.scalar(f"SELECT SUM({col}) {FROM} WHERE {where}", params) or 0.0
    if req:
        sel = ", ".join(f"SUM(CASE WHEN JSON_VALUE(c.Tags, ?) IS NOT NULL THEN {col} ELSE 0 END) AS t{i}" for i in range(len(req)))
        missing_sql, missing_params = _missing_required_sql(req)
        row = db.query(f"SELECT {sel}, SUM(CASE WHEN {missing_sql} THEN {col} ELSE 0 END) AS missing {FROM} WHERE {where}",
                       [tag_path(t) for t in req] + missing_params + params)[0]
        for i, t in enumerate(req):
            tagged = row[f"t{i}"] or 0
            per_tag.append({"key": t, "taggedCost": round(tagged, 2), "untaggedCost": round(total - tagged, 2),
                            "pct": round(tagged / total * 100, 2) if total else None})
        missing = row["missing"] or 0
        untagged_top = db.query(f"""
            SELECT TOP 25 c.ResourceId AS id, MAX(c.ResourceName) AS name, MAX(c.ResourceType) AS type, MAX(c.ResourceGroup) AS rg,
                   MAX(COALESCE(s.SubscriptionName, c.SubscriptionId)) AS subName, SUM({col}) AS cost, MAX(c.Tags) AS tags
            {FROM} WHERE {where} AND {missing_sql} AND c.ResourceId IS NOT NULL
            GROUP BY c.ResourceId ORDER BY cost DESC""", params + missing_params)
    else:
        missing, untagged_top = 0.0, []

    showback = None
    key = (showback_key or (req[0] if req else None))
    if key:
        showback = breakdown(flt, user, f"tag:{key}", top=50)
        showback["key"] = key
        showback["trend"] = trend(flt.with_dates((flt.end - timedelta(days=334)).replace(day=1), flt.end),
                                  user, "month", f"tag:{key}", top=7)
    return {"total": round(total, 2), "policies": policies, "perTag": per_tag,
            "fullyTaggedPct": round((1 - missing / total) * 100, 2) if total else None,
            "untaggedCost": round(missing, 2), "untaggedTop": untagged_top, "showback": showback}


# ---------------------------------------------------------------- orçamentos
def budgets(user: UserContext) -> dict:
    if not user.subscriptions:
        return {"budgets": [], "lastDataDate": None}
    ph = ",".join("?" * len(user.subscriptions))
    items = db.query(f"""
        SELECT BudgetId AS id, BudgetName AS name, ScopeType AS scopeType, LOWER(b.SubscriptionId) AS subscriptionId,
               COALESCE(s.SubscriptionName, b.SubscriptionId) AS subscriptionName, LOWER(ResourceGroup) AS resourceGroup,
               MonthlyAmount AS amount, StartDate AS startDate, EndDate AS endDate, AlertThresholds AS thresholds,
               OwnerEmail AS ownerEmail, b.IsActive AS isActive
        FROM finops.Budget b LEFT JOIN dim.Subscription s ON s.SubscriptionId = b.SubscriptionId
        WHERE LOWER(b.SubscriptionId) IN ({ph}) ORDER BY BudgetName""", user.subscriptions)
    last = last_data_date(user)
    if not items or not last:
        return {"budgets": items, "lastDataDate": last.isoformat() if last else None}

    sub_ids = sorted({b["subscriptionId"] for b in items})
    sph = ",".join("?" * len(sub_ids))
    rows = db.query(f"""
        SELECT c.ChargeDate AS d, c.SubscriptionId AS sub, LOWER(c.ResourceGroup) AS rg, SUM(c.EffectiveCostBRL) AS v
        FROM cost.CostDaily c WHERE c.SubscriptionId IN ({sph}) AND c.ChargeDate BETWEEN ? AND ?
        GROUP BY c.ChargeDate, c.SubscriptionId, LOWER(c.ResourceGroup)""", sub_ids + [last - timedelta(days=62), last])
    by_sub: dict[str, dict[date, float]] = defaultdict(lambda: defaultdict(float))
    by_rg: dict[tuple, dict[date, float]] = defaultdict(lambda: defaultdict(float))
    for r in rows:
        d = date.fromisoformat(r["d"])
        by_sub[r["sub"]][d] += r["v"] or 0
        by_rg[(r["sub"], r["rg"])][d] += r["v"] or 0

    month_start = last.replace(day=1)
    month_end = _month_end(last)
    for b in items:
        series = by_sub[b["subscriptionId"]] if b["scopeType"] == "Subscription" else by_rg[(b["subscriptionId"], b["resourceGroup"])]
        mtd, fc = month_end_forecast(dict(series), last)
        amount = b["amount"] or 0
        b.update({"spent": mtd, "forecast": fc, "spentPct": round(mtd / amount * 100, 2) if amount else None,
                  "forecastPct": round(fc / amount * 100, 2) if amount else None})
        cum, acc, d = [], 0.0, month_start
        while d <= last:
            acc += series.get(d, 0.0)
            cum.append(round(acc, 2))
            d += timedelta(days=1)
        fc_daily = forecast(dict(series), last, month_end)
        acc_fc, fc_cum = acc, []
        for v in fc_daily["values"]:
            acc_fc += v
            fc_cum.append(round(acc_fc, 2))
        b["burn"] = {"from": month_start.isoformat(), "actualCumulative": cum, "forecastCumulative": fc_cum,
                     "daysInMonth": month_end.day}
        if mtd >= amount:
            b["status"] = "exceeded"
        elif fc >= amount:
            b["status"] = "forecastExceeded"
        elif fc >= amount * 0.8:
            b["status"] = "warning"
        else:
            b["status"] = "ok"
    return {"budgets": items, "lastDataDate": last.isoformat()}


def save_budget(user: UserContext, body: dict, budget_id: int | None = None) -> dict:
    sub = str(body.get("subscriptionId", "")).lower()
    if not user.can_see(sub):
        raise FilterError("Assinatura inválida ou sem acesso")
    scope = body.get("scopeType", "Subscription")
    if scope not in ("Subscription", "ResourceGroup"):
        raise FilterError("scopeType inválido")
    rg = (body.get("resourceGroup") or None) if scope == "ResourceGroup" else None
    amount = float(body.get("amount", 0))
    if amount <= 0:
        raise FilterError("Valor do orçamento deve ser maior que zero")
    name = str(body.get("name", "")).strip()[:200] or f"Orçamento {sub[:8]}"
    start = body.get("startDate") or date.today().replace(day=1).isoformat()
    end = body.get("endDate") or None
    thresholds = str(body.get("thresholds") or "50,80,100")[:50]
    owner = (body.get("ownerEmail") or None)
    if budget_id:
        db.execute("""UPDATE finops.Budget SET BudgetName=?, ScopeType=?, SubscriptionId=?, ResourceGroup=?, MonthlyAmount=?,
                      StartDate=?, EndDate=?, AlertThresholds=?, OwnerEmail=?, UpdatedBy=?, UpdatedAt=SYSUTCDATETIME()
                      WHERE BudgetId=?""", [name, scope, sub, rg, amount, start, end, thresholds, owner, user.upn, budget_id])
        return {"id": budget_id}
    new_id = db.scalar("""INSERT INTO finops.Budget (BudgetName, ScopeType, SubscriptionId, ResourceGroup, MonthlyAmount, StartDate,
                          EndDate, AlertThresholds, OwnerEmail, CreatedBy, UpdatedBy)
                          OUTPUT INSERTED.BudgetId VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                       [name, scope, sub, rg, amount, start, end, thresholds, owner, user.upn, user.upn])
    return {"id": new_id}


def delete_budget(budget_id: int) -> None:
    db.execute("DELETE FROM finops.Budget WHERE BudgetId = ?", [budget_id])


# ---------------------------------------------------------------- anomalias / otimização
def anomalies(flt: Filters, user: UserContext, status: str | None = None) -> dict:
    subs = sorted(set(flt.lists.get("subscriptions", [])) & set(user.subscriptions)) or user.subscriptions
    if not subs:
        return {"items": []}
    ph = ",".join("?" * len(subs))
    sql = f"""SELECT a.AnomalyId AS id, a.AnomalyDate AS date, LOWER(a.SubscriptionId) AS subscriptionId,
                     COALESCE(s.SubscriptionName, a.SubscriptionId) AS subscriptionName, a.Dimension AS dimension,
                     a.DimensionValue AS dimensionValue, a.ActualCost AS actual, a.ExpectedCost AS expected,
                     a.UpperBound AS upper, a.DeltaCost AS delta, a.DeltaPct AS deltaPct, a.Score AS score,
                     a.Severity AS severity, a.Status AS status, a.Comment AS comment, a.UpdatedBy AS updatedBy
              FROM finops.Anomaly a LEFT JOIN dim.Subscription s ON s.SubscriptionId = a.SubscriptionId
              WHERE LOWER(a.SubscriptionId) IN ({ph}) AND a.AnomalyDate BETWEEN ? AND ?"""
    params: list = subs + [flt.start, flt.end]
    if status:
        sql += " AND a.Status = ?"
        params.append(status)
    sql += " ORDER BY a.AnomalyDate DESC, a.DeltaCost DESC"
    return {"items": db.query(sql, params)}


def update_anomaly(user: UserContext, anomaly_id: int, body: dict) -> None:
    status = body.get("status")
    if status not in ("Nova", "Em análise", "Esperada", "Resolvida"):
        raise FilterError("Status inválido")
    sub = db.scalar("SELECT LOWER(SubscriptionId) FROM finops.Anomaly WHERE AnomalyId = ?", [anomaly_id])
    if not sub or not user.can_see(sub):
        raise FilterError("Anomalia não encontrada")
    db.execute("UPDATE finops.Anomaly SET Status=?, Comment=?, UpdatedBy=?, UpdatedAt=SYSUTCDATETIME() WHERE AnomalyId=?",
               [status, (body.get("comment") or None), user.upn, anomaly_id])


def optimization(flt: Filters, user: UserContext) -> dict:
    subs = sorted(set(flt.lists.get("subscriptions", [])) & set(user.subscriptions)) or user.subscriptions
    if not subs:
        return {"advisor": [], "idle": []}
    ph = ",".join("?" * len(subs))
    advisor = db.query(f"""
        SELECT a.RecommendationId AS id, LOWER(a.SubscriptionId) AS subscriptionId,
               COALESCE(s.SubscriptionName, a.SubscriptionId) AS subscriptionName, a.ResourceGroup AS resourceGroup,
               a.ResourceId AS resourceId, a.ImpactedField AS impactedField, a.ImpactedValue AS impactedValue,
               a.Impact AS impact, a.Problem AS problem, a.Solution AS solution, a.AnnualSavingsBRL AS annualSavings,
               a.LastUpdated AS lastUpdated
        FROM finops.AdvisorRecommendation a LEFT JOIN dim.Subscription s ON s.SubscriptionId = a.SubscriptionId
        WHERE LOWER(a.SubscriptionId) IN ({ph}) ORDER BY a.AnnualSavingsBRL DESC""", subs)
    idle = db.query(f"""
        SELECT i.ResourceId AS id, LOWER(i.SubscriptionId) AS subscriptionId,
               COALESCE(s.SubscriptionName, i.SubscriptionId) AS subscriptionName, i.ResourceGroup AS resourceGroup,
               i.ResourceName AS name, i.ResourceType AS type, i.Reason AS reason, i.Details AS details,
               (SELECT SUM(c.EffectiveCostBRL) FROM cost.CostDaily c WHERE c.ResourceId = LOWER(i.ResourceId)
                  AND c.ChargeDate > DATEADD(DAY, -30, CAST(GETUTCDATE() AS DATE))) AS monthlyCost
        FROM finops.IdleResource i LEFT JOIN dim.Subscription s ON s.SubscriptionId = i.SubscriptionId
        WHERE LOWER(i.SubscriptionId) IN ({ph}) ORDER BY monthlyCost DESC""", subs)
    return {"advisor": advisor, "idle": idle}
