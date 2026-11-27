"""Previsão de custo (forecast) e detecção de anomalias.

Forecast: run-rate ponderado dos últimos 14 dias com sazonalidade por dia da semana
          (fatores calculados nas últimas 8 semanas) + intervalo de confiança de 80%.
Anomalias: mediana móvel de 28 dias + MAD robusto (z-score modificado), igual em espírito
           ao modelo de anomalias do Azure Cost Management (WaveNet), porém explicável.
"""
from __future__ import annotations

import math
import statistics
from datetime import date, timedelta


def _dow_factors(series: dict[date, float], last: date) -> list[float]:
    window = [last - timedelta(days=i) for i in range(56)]
    values = [series.get(d, 0.0) for d in window]
    overall = statistics.fmean(values) if values else 0.0
    if overall <= 0:
        return [1.0] * 7
    factors = []
    for dow in range(7):
        vals = [series.get(d, 0.0) for d in window if d.weekday() == dow]
        f = (statistics.fmean(vals) / overall) if vals else 1.0
        factors.append(min(max(f, 0.3), 3.0))
    return factors


def forecast(series: dict[date, float], last_actual: date, until: date) -> dict:
    """Projeta custo diário de last_actual+1 até until.

    Retorna {"dates": [...], "values": [...], "lower": [...], "upper": [...], "total": float}
    """
    if until <= last_actual:
        return {"dates": [], "values": [], "lower": [], "upper": [], "total": 0.0}

    recent = [series.get(last_actual - timedelta(days=i), 0.0) for i in range(14)]
    if not any(recent):
        return {"dates": [], "values": [], "lower": [], "upper": [], "total": 0.0}

    # média ponderada: dias mais recentes pesam mais
    weights = [math.exp(-i / 7) for i in range(14)]
    factors = _dow_factors(series, last_actual)
    deseason = [recent[i] / factors[(last_actual - timedelta(days=i)).weekday()] for i in range(14)]
    # limita picos pontuais (anomalias) para não contaminar a projeção
    cap = statistics.median(deseason) * 2.0
    deseason = [min(v, cap) for v in deseason] if cap > 0 else deseason
    base = sum(w * v for w, v in zip(weights, deseason)) / sum(weights)
    sd = statistics.pstdev(deseason) if len(deseason) > 1 else 0.0

    dates, values, lower, upper = [], [], [], []
    d = last_actual + timedelta(days=1)
    n = 0
    while d <= until:
        n += 1
        v = base * factors[d.weekday()]
        band = 1.2816 * sd * factors[d.weekday()] * math.sqrt(1 + n / 14)
        dates.append(d.isoformat())
        values.append(round(v, 2))
        lower.append(round(max(v - band, 0.0), 2))
        upper.append(round(v + band, 2))
        d += timedelta(days=1)
    return {"dates": dates, "values": values, "lower": lower, "upper": upper, "total": round(sum(values), 2)}


def month_end_forecast(series: dict[date, float], last_actual: date) -> tuple[float, float]:
    """(custo realizado no mês até last_actual, previsão para o mês inteiro)."""
    month_start = last_actual.replace(day=1)
    next_month = (month_start + timedelta(days=32)).replace(day=1)
    month_end = next_month - timedelta(days=1)
    mtd = sum(v for d, v in series.items() if month_start <= d <= last_actual)
    fc = forecast(series, last_actual, month_end)
    return round(mtd, 2), round(mtd + fc["total"], 2)


def detect_anomalies(series: dict[date, float], check_from: date, check_to: date,
                     min_delta: float = 50.0, window: int = 28) -> list[dict]:
    """Retorna dias anômalos (picos) entre check_from e check_to."""
    out = []
    d = check_from
    while d <= check_to:
        hist = [series.get(d - timedelta(days=i), 0.0) for i in range(1, window + 1)]
        actual = series.get(d, 0.0)
        if sum(1 for h in hist if h > 0) >= 14:
            med = statistics.median(hist)
            mad = statistics.median([abs(h - med) for h in hist]) * 1.4826
            mad = max(mad, med * 0.05, 1.0)
            score = (actual - med) / mad
            delta = actual - med
            if score >= 3.5 and delta >= min_delta:
                severity = "Crítica" if score >= 10 else "Alta" if score >= 6 else "Média" if score >= 4.5 else "Baixa"
                out.append({
                    "date": d, "actual": round(actual, 2), "expected": round(med, 2),
                    "upper": round(med + 3.5 * mad, 2), "delta": round(delta, 2),
                    "deltaPct": round(delta / med * 100, 2) if med > 0 else None,
                    "score": round(min(score, 9999), 2), "severity": severity,
                })
        d += timedelta(days=1)
    return out
