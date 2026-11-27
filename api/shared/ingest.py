"""Ingestão dos exports FOCUS do Azure Cost Management (Parquet ou CSV) no Azure SQL.

Cada execução de export gera um manifest.json com a lista de arquivos. A função:
  1. lista manifests ainda não processados (etl.IngestionLog por caminho + ETag);
  2. lê os arquivos, normaliza (minúsculas, tags, câmbio) e agrega por dia/recurso/medidor;
  3. grava na staging e chama etl.usp_ApplyCostLoad (substitui o intervalo de forma idempotente).
"""
from __future__ import annotations

import io
import json
import logging
import os
import re
import uuid
from datetime import date, datetime, timedelta

import pandas as pd
from azure.identity import DefaultAzureCredential
from azure.storage.blob import BlobServiceClient

from . import db

SUB_RE = re.compile(r"/subscriptions/([0-9a-fA-F-]{36})")
STAGE_COLUMNS = [
    "LoadId", "ChargeDate", "SubscriptionId", "ResourceGroup", "ResourceId", "ResourceName", "ResourceType",
    "ServiceName", "ServiceCategory", "RegionName", "MeterCategory", "MeterName", "ChargeCategory", "PricingCategory",
    "CommitmentDiscountType", "CommitmentDiscountStatus", "CommitmentDiscountName", "CommitmentEligible",
    "BillingCurrency", "BilledCost", "EffectiveCost", "ListCost", "BilledCostBRL", "EffectiveCostBRL", "ListCostBRL",
    "ConsumedQuantity", "ConsumedUnit", "Tags", "SourceRunId",
]
DIM_COLS = ["ChargeDate", "SubscriptionId", "SubscriptionName", "ResourceGroup", "ResourceId", "ResourceName", "ResourceType",
            "ServiceName", "ServiceCategory", "RegionName", "MeterCategory", "MeterName", "ChargeCategory", "PricingCategory",
            "CommitmentDiscountType", "CommitmentDiscountStatus", "CommitmentDiscountName", "CommitmentEligible",
            "BillingCurrency", "ConsumedUnit", "Tags"]
SUM_COLS = ["BilledCost", "EffectiveCost", "ListCost", "ConsumedQuantity"]

# coluna FOCUS (export Microsoft) -> coluna interna
FOCUS_MAP = {
    "ChargePeriodStart": "ChargeDate", "SubAccountId": "SubscriptionId", "SubAccountName": "SubscriptionName",
    "x_ResourceGroupName": "ResourceGroup", "ResourceId": "ResourceId", "ResourceName": "ResourceName",
    "ResourceType": "ResourceType", "ServiceName": "ServiceName", "ServiceCategory": "ServiceCategory",
    "RegionName": "RegionName", "x_SkuMeterCategory": "MeterCategory", "x_SkuMeterName": "MeterName",
    "ChargeCategory": "ChargeCategory", "PricingCategory": "PricingCategory",
    "CommitmentDiscountType": "CommitmentDiscountType", "CommitmentDiscountStatus": "CommitmentDiscountStatus",
    "CommitmentDiscountName": "CommitmentDiscountName", "x_CommitmentDiscountSpendEligibility": "CommitmentEligible",
    "BillingCurrency": "BillingCurrency", "BilledCost": "BilledCost", "EffectiveCost": "EffectiveCost",
    "ListCost": "ListCost", "ConsumedQuantity": "ConsumedQuantity", "ConsumedUnit": "ConsumedUnit", "Tags": "Tags",
}


def _blob_service() -> BlobServiceClient:
    return BlobServiceClient(os.environ["EXPORT_STORAGE_ACCOUNT_URL"], credential=DefaultAzureCredential())


def _normalize_tags(raw) -> str | None:
    if raw is None or (isinstance(raw, float) and pd.isna(raw)) or raw == "":
        return None
    try:
        obj = raw if isinstance(raw, dict) else json.loads(raw if str(raw).strip().startswith("{") else "{" + str(raw) + "}")
    except (ValueError, TypeError):
        return None
    if not isinstance(obj, dict) or not obj:
        return None
    norm = {str(k).strip().lower(): (str(v).strip() if v is not None else "") for k, v in obj.items()}
    text = json.dumps(dict(sorted(norm.items())), ensure_ascii=False)
    return text[:4000] if len(text) <= 4000 else json.dumps(dict(list(sorted(norm.items()))[:40]), ensure_ascii=False)[:4000]


def _read_blob(container, blob_name: str) -> pd.DataFrame:
    data = container.download_blob(blob_name).readall()
    name = blob_name.lower()
    if name.endswith(".parquet"):
        df = pd.read_parquet(io.BytesIO(data))
    elif name.endswith(".csv.gz") or name.endswith(".gz"):
        df = pd.read_csv(io.BytesIO(data), compression="gzip", low_memory=False)
    elif name.endswith(".csv"):
        df = pd.read_csv(io.BytesIO(data), low_memory=False)
    else:
        raise ValueError(f"Formato não suportado: {blob_name}")
    present = {k: v for k, v in FOCUS_MAP.items() if k in df.columns}
    df = df[list(present)].rename(columns=present)
    for col in set(FOCUS_MAP.values()) - set(df.columns):
        df[col] = None
    return df


def _transform(df: pd.DataFrame) -> pd.DataFrame:
    df["ChargeDate"] = pd.to_datetime(df["ChargeDate"], utc=True, errors="coerce").dt.date
    df = df[df["ChargeDate"].notna()].copy()
    df["SubscriptionId"] = df["SubscriptionId"].astype(str).str.extract(r"([0-9a-fA-F-]{36})", expand=False).str.lower()
    df = df[df["SubscriptionId"].notna()]
    for col in ("ResourceGroup", "ResourceId", "ResourceType"):
        df[col] = df[col].where(df[col].notna(), None)
        df[col] = df[col].map(lambda v: str(v).lower() if v not in (None, "") else None)
    df["CommitmentEligible"] = df["CommitmentEligible"].map(
        lambda v: None if v is None or (isinstance(v, float) and pd.isna(v)) else (1 if str(v).lower() == "eligible" else 0))
    df["Tags"] = df["Tags"].map(_normalize_tags)
    for col in SUM_COLS:
        df[col] = pd.to_numeric(df[col], errors="coerce").fillna(0.0)
    df["BillingCurrency"] = df["BillingCurrency"].fillna("BRL").astype(str).str.upper().str[:3]
    for col in DIM_COLS:
        if col not in ("ChargeDate", "CommitmentEligible"):
            df[col] = df[col].astype(object).where(df[col].notna(), "\x00")
    df["CommitmentEligible"] = df["CommitmentEligible"].fillna(-1)
    agg = df.groupby(DIM_COLS, dropna=False, sort=False)[SUM_COLS].sum().reset_index()
    agg = agg.replace({"\x00": None})
    agg["CommitmentEligible"] = agg["CommitmentEligible"].map(lambda v: None if v == -1 else int(v))
    return agg


def _fx_rates(currencies: set[str], start: date, end: date) -> dict[str, list[tuple[date, float]]]:
    out: dict[str, list[tuple[date, float]]] = {}
    default_usd = float(os.environ.get("FX_DEFAULT_USD_BRL", "5.40"))
    for cur in currencies:
        if cur == "BRL":
            continue
        rows = db.query("SELECT RateDate, RateToBRL FROM finops.FxRate WHERE CurrencyCode = ? AND RateDate BETWEEN ? AND ? ORDER BY RateDate",
                        [cur, start - timedelta(days=15), end])
        out[cur] = [(date.fromisoformat(r["RateDate"]), float(r["RateToBRL"])) for r in rows] or [(start, default_usd)]
    return out


def _apply_fx(df: pd.DataFrame) -> pd.DataFrame:
    currencies = set(df["BillingCurrency"].unique())
    rates = _fx_rates(currencies, min(df["ChargeDate"]), max(df["ChargeDate"]))

    def rate(cur: str, d: date) -> float:
        if cur == "BRL":
            return 1.0
        best = rates[cur][0][1]
        for rd, r in rates[cur]:
            if rd <= d:
                best = r
            else:
                break
        return best

    keys = df[["BillingCurrency", "ChargeDate"]].drop_duplicates()
    lookup = {(c, d): rate(c, d) for c, d in keys.itertuples(index=False)}
    fx = [lookup[(c, d)] for c, d in zip(df["BillingCurrency"], df["ChargeDate"])]
    df["BilledCostBRL"] = df["BilledCost"] * fx
    df["EffectiveCostBRL"] = df["EffectiveCost"] * fx
    df["ListCostBRL"] = df["ListCost"] * fx
    return df


def _truncate(df: pd.DataFrame) -> pd.DataFrame:
    limits = {"ResourceGroup": 90, "ResourceId": 512, "ResourceName": 260, "ResourceType": 200, "ServiceName": 200,
              "ServiceCategory": 100, "RegionName": 100, "MeterCategory": 200, "MeterName": 200, "ChargeCategory": 50,
              "PricingCategory": 50, "CommitmentDiscountType": 50, "CommitmentDiscountStatus": 20,
              "CommitmentDiscountName": 260, "ConsumedUnit": 100}
    for col, n in limits.items():
        df[col] = df[col].map(lambda v: v[:n] if isinstance(v, str) else v)
    return df


def _load_stage(df: pd.DataFrame, load_id: uuid.UUID, run_id: str) -> None:
    df = df.copy()
    df["LoadId"] = str(load_id)
    df["SourceRunId"] = run_id[:64] if run_id else None
    records = df[STAGE_COLUMNS].astype(object).where(df[STAGE_COLUMNS].notna(), None).values.tolist()
    sql = f"INSERT INTO cost.CostDaily_Stage ({','.join(STAGE_COLUMNS)}) VALUES ({','.join('?' * len(STAGE_COLUMNS))})"
    with db.cursor(autocommit=False) as cur:
        cur.fast_executemany = True
        for i in range(0, len(records), 5000):
            cur.executemany(sql, records[i:i + 5000])


def process_manifest(container, manifest_name: str, etag: str) -> dict:
    manifest = json.loads(container.download_blob(manifest_name).readall())
    run = manifest.get("runInfo", {})
    cfg = manifest.get("exportConfig", {})
    run_id = run.get("runId") or ""
    start = datetime.fromisoformat(run["startDate"][:19]).date() if run.get("startDate") else None
    end = datetime.fromisoformat(run["endDate"][:19]).date() if run.get("endDate") else None
    scope_match = SUB_RE.search(cfg.get("resourceId", "") or "")
    scope_sub = scope_match.group(1).lower() if scope_match else None
    load_id = uuid.uuid4()

    log_id = db.scalar("""INSERT INTO etl.IngestionLog (Source, ManifestPath, ManifestETag, SubscriptionId, StartDate, EndDate, RunId, LoadId, Status)
                          OUTPUT INSERTED.LogId VALUES ('FocusExport', ?, ?, ?, ?, ?, ?, ?, 'Running')""",
                       [manifest_name, etag, scope_sub, start, end, run_id, str(load_id)])
    try:
        if cfg.get("type") and cfg["type"].lower() not in ("focuscost",):
            raise ValueError(f"Tipo de export não suportado: {cfg.get('type')} (use FocusCost)")
        frames, rows_read = [], 0
        for b in manifest.get("blobs", []):
            df = _read_blob(container, b["blobName"])
            rows_read += len(df)
            if len(df):
                frames.append(_transform(df))
        if frames:
            data = pd.concat(frames, ignore_index=True)
            data = data.groupby([c for c in DIM_COLS], dropna=False, sort=False)[SUM_COLS].sum(min_count=1).reset_index() \
                if len(frames) > 1 else data
            data[SUM_COLS] = data[SUM_COLS].fillna(0.0)
        else:
            data = pd.DataFrame(columns=DIM_COLS + SUM_COLS)

        start = start or (min(data["ChargeDate"]) if len(data) else None)
        end = end or (max(data["ChargeDate"]) if len(data) else None)
        if start is None:
            raise ValueError("Manifest sem período e sem dados")

        loaded = 0
        subs = set(data["SubscriptionId"].dropna().unique()) if len(data) else set()
        if scope_sub:
            subs.add(scope_sub)
        if len(data):
            data = _truncate(_apply_fx(data))
        for sub in sorted(subs):
            part = data[data["SubscriptionId"] == sub] if len(data) else data
            sub_name = None
            if len(part) and part["SubscriptionName"].notna().any():
                sub_name = str(part["SubscriptionName"].dropna().iloc[0])[:200]
            sub_load = uuid.uuid4() if len(subs) > 1 else load_id
            if len(part):
                _load_stage(part, sub_load, run_id)
            rows = db.query("EXEC etl.usp_ApplyCostLoad @LoadId=?, @SubscriptionId=?, @StartDate=?, @EndDate=?, @SubscriptionName=?",
                            [str(sub_load), sub, start, end, sub_name])
            loaded += int(rows[0]["RowsLoaded"]) if rows else 0

        db.execute("UPDATE etl.IngestionLog SET Status='Succeeded', RowsRead=?, RowsLoaded=?, StartDate=?, EndDate=?, FinishedAt=SYSUTCDATETIME() WHERE LogId=?",
                   [rows_read, loaded, start, end, log_id])
        logging.info("Manifest %s carregado: %s linhas lidas, %s gravadas", manifest_name, rows_read, loaded)
        return {"manifest": manifest_name, "subscriptions": sorted(subs), "start": start, "end": end, "rows": loaded}
    except Exception as exc:
        logging.exception("Falha ao processar %s", manifest_name)
        db.execute("UPDATE etl.IngestionLog SET Status='Failed', Message=?, FinishedAt=SYSUTCDATETIME() WHERE LogId=?",
                   [str(exc)[:4000], log_id])
        raise


def pending_manifests(container) -> list[tuple[str, str, datetime]]:
    done = {(r["ManifestPath"], r["ManifestETag"]) for r in db.query(
        "SELECT ManifestPath, ManifestETag FROM etl.IngestionLog WHERE Source='FocusExport' AND Status IN ('Succeeded','Running') "
        "AND StartedAt > DATEADD(DAY, -120, SYSUTCDATETIME())")}
    failures = {}
    for r in db.query("SELECT ManifestPath, ManifestETag, COUNT(*) AS n FROM etl.IngestionLog WHERE Source='FocusExport' "
                      "AND Status='Failed' GROUP BY ManifestPath, ManifestETag"):
        failures[(r["ManifestPath"], r["ManifestETag"])] = r["n"]
    out = []
    for blob in container.list_blobs():
        if not blob.name.lower().endswith("manifest.json"):
            continue
        key = (blob.name, blob.etag)
        if key in done or failures.get(key, 0) >= 3:
            continue
        out.append((blob.name, blob.etag, blob.last_modified))
    return sorted(out, key=lambda x: x[2])


def run_ingestion(max_manifests: int = 20) -> list[dict]:
    container = _blob_service().get_container_client(os.environ.get("EXPORT_CONTAINER", "cost-exports"))
    db.execute("EXEC etl.usp_CleanupStage")
    results = []
    for name, etag, _ in pending_manifests(container)[:max_manifests]:
        try:
            results.append(process_manifest(container, name, etag))
        except Exception as exc:  # segue para os próximos manifests
            results.append({"manifest": name, "error": str(exc)})
    return results
