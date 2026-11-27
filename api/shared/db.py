"""Acesso ao Azure SQL com autenticação Entra ID (Managed Identity / az login)."""
from __future__ import annotations

import logging
import os
import struct
import threading
import time
from contextlib import contextmanager
from decimal import Decimal
from datetime import date, datetime
from typing import Any, Iterable

import pyodbc
from azure.identity import DefaultAzureCredential

SQL_COPT_SS_ACCESS_TOKEN = 1256
_credential = DefaultAzureCredential(exclude_interactive_browser_credential=True)
_token_lock = threading.Lock()
_token_cache: dict[str, Any] = {"token": None, "exp": 0}

pyodbc.pooling = False  # o pool do driver não reaproveita tokens; usamos conexão por requisição


def _conn_str() -> str:
    server = os.environ["SQL_SERVER"]          # ex.: sql-finops.database.windows.net
    database = os.environ["SQL_DATABASE"]      # ex.: finops
    driver = os.environ.get("SQL_ODBC_DRIVER", "ODBC Driver 18 for SQL Server")
    return (
        f"Driver={{{driver}}};Server=tcp:{server},1433;Database={database};"
        "Encrypt=yes;TrustServerCertificate=no;Connection Timeout=30;"
    )


def _access_token() -> bytes:
    with _token_lock:
        if not _token_cache["token"] or _token_cache["exp"] - time.time() < 300:
            tok = _credential.get_token("https://database.windows.net/.default")
            _token_cache["token"] = tok.token
            _token_cache["exp"] = tok.expires_on
        raw = _token_cache["token"].encode("utf-16-le")
    return struct.pack(f"<I{len(raw)}s", len(raw), raw)


def connect(retries: int = 3) -> pyodbc.Connection:
    """Abre conexão; tenta novamente (Azure SQL serverless pode estar 'acordando')."""
    last: Exception | None = None
    for attempt in range(retries):
        try:
            return pyodbc.connect(_conn_str(), attrs_before={SQL_COPT_SS_ACCESS_TOKEN: _access_token()})
        except pyodbc.Error as exc:  # 40613 = database unavailable (auto-pause)
            last = exc
            logging.warning("Falha ao conectar no SQL (tentativa %s): %s", attempt + 1, exc)
            time.sleep(5 * (attempt + 1))
    raise last  # type: ignore[misc]


@contextmanager
def cursor(autocommit: bool = True):
    conn = connect()
    conn.autocommit = autocommit
    try:
        cur = conn.cursor()
        yield cur
        if not autocommit:
            conn.commit()
    except Exception:
        if not autocommit:
            conn.rollback()
        raise
    finally:
        conn.close()


def _clean(value: Any) -> Any:
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    return value


def query(sql: str, params: Iterable[Any] = ()) -> list[dict[str, Any]]:
    with cursor() as cur:
        cur.execute(sql, list(params))
        if cur.description is None:
            return []
        cols = [c[0] for c in cur.description]
        return [{k: _clean(v) for k, v in zip(cols, row)} for row in cur.fetchall()]


def scalar(sql: str, params: Iterable[Any] = ()) -> Any:
    rows = query(sql, params)
    if not rows:
        return None
    return next(iter(rows[0].values()))


def execute(sql: str, params: Iterable[Any] = ()) -> int:
    with cursor() as cur:
        cur.execute(sql, list(params))
        return cur.rowcount
