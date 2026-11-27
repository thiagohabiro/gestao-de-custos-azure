"""Tradução dos filtros da dashboard em SQL parametrizado.

Toda consulta analítica passa por build_where(), que SEMPRE injeta o filtro de
assinaturas permitidas ao usuário (segurança por linha aplicada na API).
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, timedelta

from .auth import UserContext

UNTAGGED = "(sem tag)"
_TAG_KEY_RE = re.compile(r"^[\w\-\.\s:/@]{1,256}$", re.UNICODE)
MAX_RANGE_DAYS = 800

# dimensão -> (expressão da chave, expressão do rótulo)
DIMENSIONS: dict[str, tuple[str, str]] = {
    "subscription":    ("c.SubscriptionId", "COALESCE(s.SubscriptionName, c.SubscriptionId)"),
    "resourceGroup":   ("COALESCE(c.ResourceGroup, N'(sem grupo)')", "COALESCE(c.ResourceGroup, N'(sem grupo)')"),
    "resource":        ("COALESCE(c.ResourceId, N'(sem recurso)')", "COALESCE(c.ResourceName, c.MeterCategory, N'(sem recurso)')"),
    "resourceType":    ("COALESCE(c.ResourceType, N'(não informado)')", "COALESCE(c.ResourceType, N'(não informado)')"),
    "service":         ("COALESCE(c.ServiceName, N'(não informado)')", "COALESCE(c.ServiceName, N'(não informado)')"),
    "serviceCategory": ("COALESCE(c.ServiceCategory, N'(não informado)')", "COALESCE(c.ServiceCategory, N'(não informado)')"),
    "region":          ("COALESCE(c.RegionName, N'(global)')", "COALESCE(c.RegionName, N'(global)')"),
    "meter":           ("COALESCE(c.MeterCategory, N'(não informado)')", "COALESCE(c.MeterCategory, N'(não informado)')"),
    "chargeCategory":  ("COALESCE(c.ChargeCategory, N'(não informado)')", "COALESCE(c.ChargeCategory, N'(não informado)')"),
    "pricingCategory": ("COALESCE(c.PricingCategory, N'(não informado)')", "COALESCE(c.PricingCategory, N'(não informado)')"),
}

# filtro (chave do JSON) -> coluna
LIST_FILTERS = {
    "subscriptions": "c.SubscriptionId",
    "resourceGroups": "c.ResourceGroup",
    "resourceTypes": "c.ResourceType",
    "services": "c.ServiceName",
    "serviceCategories": "c.ServiceCategory",
    "regions": "c.RegionName",
    "resources": "c.ResourceId",
    "meters": "c.MeterCategory",
    "pricingCategories": "c.PricingCategory",
}


class FilterError(ValueError):
    pass


@dataclass
class Filters:
    start: date
    end: date
    lists: dict[str, list[str]] = field(default_factory=dict)
    tags: list[tuple[str, str | None]] = field(default_factory=list)
    metric: str = "effective"

    @property
    def days(self) -> int:
        return (self.end - self.start).days + 1

    def previous(self) -> "Filters":
        """Período anterior equivalente (mês fechado -> mês anterior fechado)."""
        if self.start.day == 1 and (self.end + timedelta(days=1)).day == 1:
            months = (self.end.year - self.start.year) * 12 + self.end.month - self.start.month + 1
            y, m = self.start.year, self.start.month - months
            while m <= 0:
                m += 12
                y -= 1
            p_start = date(y, m, 1)
            p_end = self.start - timedelta(days=1)
        elif self.start.day == 1 and self.end.month == self.start.month and self.end.year == self.start.year:
            # mês corrente parcial (MTD): compara com os mesmos dias do mês anterior
            p_end_month = self.start - timedelta(days=1)
            p_start = p_end_month.replace(day=1)
            p_end = min(p_start + timedelta(days=self.days - 1), p_end_month)
        else:
            p_end = self.start - timedelta(days=1)
            p_start = p_end - timedelta(days=self.days - 1)
        return Filters(p_start, p_end, self.lists, self.tags, self.metric)

    def with_dates(self, start: date, end: date) -> "Filters":
        return Filters(start, end, self.lists, self.tags, self.metric)


def cost_column(metric: str) -> str:
    return "c.BilledCostBRL" if metric == "billed" else "c.EffectiveCostBRL"


def tag_path(key: str) -> str:
    key = key.strip().lower()
    if not _TAG_KEY_RE.match(key):
        raise FilterError(f"Chave de tag inválida: {key!r}")
    return f'$."{key}"'


def parse(body: dict) -> Filters:
    f = (body or {}).get("filters") or {}
    try:
        start = date.fromisoformat(f.get("from"))
        end = date.fromisoformat(f.get("to"))
    except (TypeError, ValueError) as exc:
        raise FilterError("Período inválido: informe filters.from e filters.to (AAAA-MM-DD)") from exc
    if end < start:
        raise FilterError("Data final anterior à inicial")
    if (end - start).days > MAX_RANGE_DAYS:
        raise FilterError(f"Período máximo de {MAX_RANGE_DAYS} dias")

    lists: dict[str, list[str]] = {}
    for key in LIST_FILTERS:
        values = f.get(key) or []
        if not isinstance(values, list):
            raise FilterError(f"{key} deve ser uma lista")
        values = [str(v).strip().lower() for v in values if str(v).strip()][:200]
        if values:
            lists[key] = values

    tags: list[tuple[str, str | None]] = []
    for t in f.get("tags") or []:
        k = str(t.get("key", "")).strip().lower()
        if not k:
            continue
        tag_path(k)  # valida
        v = t.get("value")
        tags.append((k, None if v in (None, "", UNTAGGED) else str(v)))

    metric = (body or {}).get("metric", "effective")
    if metric not in ("effective", "billed"):
        raise FilterError("metric deve ser 'effective' ou 'billed'")
    return Filters(start, end, lists, tags, metric)


def build_where(flt: Filters, user: UserContext, *, ignore: set[str] | None = None,
                date_from: date | None = None, date_to: date | None = None) -> tuple[str, list]:
    """Retorna cláusula WHERE (sem a palavra WHERE) + parâmetros.

    ignore: filtros a desconsiderar (ex.: para montar listas de opções de um próprio filtro).
    """
    ignore = ignore or set()
    clauses = ["c.ChargeDate BETWEEN ? AND ?"]
    params: list = [date_from or flt.start, date_to or flt.end]

    # Segurança: interseção entre o que foi pedido e o que o usuário pode ver
    allowed = set(user.subscriptions)
    requested = set(flt.lists.get("subscriptions", [])) if "subscriptions" not in ignore else set()
    subs = sorted(requested & allowed) if requested else sorted(allowed)
    if not subs:
        clauses.append("1 = 0")
    else:
        clauses.append(f"c.SubscriptionId IN ({','.join('?' * len(subs))})")
        params.extend(subs)

    for key, col in LIST_FILTERS.items():
        if key == "subscriptions" or key in ignore:
            continue
        values = flt.lists.get(key)
        if values:
            clauses.append(f"LOWER({col}) IN ({','.join('?' * len(values))})")
            params.extend(values)

    if "tags" not in ignore:
        # Mesmo chave repetida = OR entre valores; chaves diferentes = AND
        by_key: dict[str, list[str | None]] = {}
        for k, v in flt.tags:
            by_key.setdefault(k, []).append(v)
        for k, values in by_key.items():
            ors = []
            for v in values:
                if v is None:
                    ors.append("JSON_VALUE(c.Tags, ?) IS NULL")
                    params.append(tag_path(k))
                else:
                    ors.append("JSON_VALUE(c.Tags, ?) = ?")
                    params.extend([tag_path(k), v])
            clauses.append("(" + " OR ".join(ors) + ")")

    return " AND ".join(clauses), params


def dimension_exprs(group_by: str) -> tuple[str, str, list]:
    """Retorna (expr_chave, expr_rótulo, params) para a dimensão de agrupamento."""
    if group_by.startswith("tag:"):
        path = tag_path(group_by[4:])
        expr = f"COALESCE(JSON_VALUE(c.Tags, ?), N'{UNTAGGED}')"
        return expr, expr, [path, path]
    if group_by not in DIMENSIONS:
        raise FilterError(f"Dimensão inválida: {group_by}")
    key, label = DIMENSIONS[group_by]
    return key, label, []
