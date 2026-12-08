"""Eventos do Newave Core (ADR-005 e ADR-012) com outbox.

- O evento é gravado em ``finops.EventOutbox`` na mesma transação do fato (ex.: anomalia nova).
- ``publicar_pendentes`` envia depois ao Service Bus PRÓPRIO do FinOps, com identidade gerenciada.
- Idempotente: o ``id`` do CloudEvent é determinístico (uuid5 do fato) e vira o ``MessageId``;
  o tópico tem detecção de duplicidade de 1 h e o consumidor trata o mesmo ``id`` sem efeito.
- Sem dado sensível: o envelope só leva os campos do contrato ``DadosEvento['custo.anomalia']``.
"""
from __future__ import annotations

import json
import logging
import os
import uuid
from datetime import date, datetime, timezone
from typing import Any, Callable, Iterable

MODULO = "ti-finops"
ORIGEM = f"/modulos/{MODULO}"
PREFIXO_TIPO = "br.com.nwenergia.core."
CUSTO_ANOMALIA = "custo.anomalia"

# Namespace fixo para gerar ids determinísticos (mesmo fato => mesmo id).
_NS = uuid.UUID("6f1d2a8e-3c55-4b5e-9a57-0c3f1b7d9e21")

# Dimensões de anomalia que viram evento. "Service" fica de fora para não repetir o mesmo pico
# (a assinatura e o grupo de recursos já cobrem o fato).
DIMENSOES_PUBLICADAS = {"Subscription", "ResourceGroup"}


def topico(tipo: str) -> str:
    """Tópico no barramento do FinOps para cada tipo (doc 06 do Core: custo.anomalia -> custos)."""
    if tipo == CUSTO_ANOMALIA:
        return os.environ.get("TOPICO_CUSTO_ANOMALIA", "custos")
    raise ValueError(f"Tipo de evento sem tópico: {tipo}")


def deve_publicar(dia: date | str, desde: date | str | None) -> bool:
    """Só anomalias a partir do dia em que a integração foi ligada (``finops.ModuleSetting.CoreEventosDesde``).

    Sem a configuração, nada é publicado: melhor atrasar o primeiro evento do que mandar o histórico de uma vez.
    """
    if not desde:
        return False
    d = dia if isinstance(dia, date) else date.fromisoformat(str(dia)[:10])
    corte = desde if isinstance(desde, date) else date.fromisoformat(str(desde)[:10])
    return d >= corte


def id_anomalia(assinatura: str, dimensao: str, valor: str, dia: date | str) -> str:
    chave = f"{CUSTO_ANOMALIA}|{assinatura.lower()}|{dimensao}|{valor.lower()}|{dia if isinstance(dia, str) else dia.isoformat()}"
    return str(uuid.uuid5(_NS, chave))


def custo_anomalia(assinatura: str, dimensao: str, valor: str, dia: date | str, impacto_reais: float,
                   correlationid: str, agora: datetime | None = None) -> dict[str, Any] | None:
    """Envelope CloudEvents 1.0 de ``custo.anomalia``. Retorna None se a dimensão não é publicada."""
    if dimensao not in DIMENSOES_PUBLICADAS:
        return None
    dia_iso = dia if isinstance(dia, str) else dia.isoformat()
    dados: dict[str, Any] = {
        "assinatura": assinatura.lower(),
        "impactoReais": round(float(impacto_reais), 2),
        "dia": dia_iso,
    }
    if dimensao == "ResourceGroup" and valor and valor != "(sem grupo)":
        dados["projeto"] = valor
    return {
        "specversion": "1.0",
        "id": id_anomalia(assinatura, dimensao, valor, dia_iso),
        "source": ORIGEM,
        "type": PREFIXO_TIPO + CUSTO_ANOMALIA,
        "time": (agora or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "datacontenttype": "application/json",
        "correlationid": correlationid,
        "data": dados,
    }


def gravar(cur, evento: dict[str, Any]) -> None:
    """Grava no outbox usando o cursor da transação do fato. Mesmo id duas vezes = nada acontece."""
    tipo = evento["type"][len(PREFIXO_TIPO):]
    cur.execute("""IF NOT EXISTS (SELECT 1 FROM finops.EventOutbox WHERE EventId = ?)
                   INSERT INTO finops.EventOutbox (EventId, EventType, Payload) VALUES (?, ?, ?)""",
                [evento["id"], evento["id"], tipo, json.dumps(evento, ensure_ascii=False)])


def _enviar_service_bus(lote: list[tuple[str, str, str]]) -> list[tuple[str, Exception | None]]:
    """Envia [(id, tipo, payload)] ao Service Bus do módulo. Retorna [(id, erro ou None)]."""
    from azure.identity import DefaultAzureCredential
    from azure.servicebus import ServiceBusClient, ServiceBusMessage

    fqdn = os.environ["MODULO_SERVICEBUS__fullyQualifiedNamespace"]
    resultado: list[tuple[str, Exception | None]] = []
    with ServiceBusClient(fqdn, DefaultAzureCredential(exclude_interactive_browser_credential=True)) as cliente:
        senders: dict[str, Any] = {}
        try:
            for event_id, tipo, payload in lote:
                try:
                    nome = topico(tipo)
                    if nome not in senders:
                        senders[nome] = cliente.get_topic_sender(topic_name=nome)
                    senders[nome].send_messages(ServiceBusMessage(
                        payload, message_id=event_id, content_type="application/cloudevents+json; charset=utf-8",
                        subject=PREFIXO_TIPO + tipo))
                    resultado.append((event_id, None))
                except Exception as exc:  # noqa: BLE001 - um evento com erro não bloqueia os demais
                    resultado.append((event_id, exc))
        finally:
            for s in senders.values():
                s.close()
    return resultado


def publicar_pendentes(limite: int = 200,
                       enviar: Callable[[list[tuple[str, str, str]]], Iterable[tuple[str, Exception | None]]] | None = None,
                       cursor_factory: Callable[..., Any] | None = None) -> dict:
    """Publicador do outbox (chamado pelo timer). Seguro para rodar em paralelo e repetir."""
    if enviar is None and not os.environ.get("MODULO_SERVICEBUS__fullyQualifiedNamespace"):
        logging.info("Outbox: Service Bus não configurado; eventos ficam pendentes.")
        return {"enviados": 0, "falhas": 0, "pendentes": None}
    if cursor_factory is None:
        from . import db
        cursor_factory = db.cursor
    enviar = enviar or _enviar_service_bus

    with cursor_factory() as cur:
        cur.execute("""SELECT TOP (?) CONVERT(NVARCHAR(36), EventId), EventType, Payload FROM finops.EventOutbox
                       WHERE SentAt IS NULL ORDER BY CreatedAt""", [limite])
        lote = [(str(r[0]).lower(), r[1], r[2]) for r in cur.fetchall()]
    if not lote:
        return {"enviados": 0, "falhas": 0}

    enviados = falhas = 0
    with cursor_factory() as cur:
        for event_id, erro in enviar(lote):
            if erro is None:
                cur.execute("UPDATE finops.EventOutbox SET SentAt = SYSUTCDATETIME(), Attempts = Attempts + 1, LastError = NULL "
                            "WHERE EventId = ?", [event_id])
                enviados += 1
            else:
                logging.warning("Outbox: falha ao enviar %s: %s", event_id, erro)
                cur.execute("UPDATE finops.EventOutbox SET Attempts = Attempts + 1, LastError = ? WHERE EventId = ?",
                            [str(erro)[:1000], event_id])
                falhas += 1
        # retenção: eventos enviados há mais de 30 dias
        cur.execute("DELETE FROM finops.EventOutbox WHERE SentAt < DATEADD(DAY, -30, SYSUTCDATETIME())")
    return {"enviados": enviados, "falhas": falhas}
