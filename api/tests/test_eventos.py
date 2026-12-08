"""Testes do evento custo.anomalia e do publicador do outbox (sem Azure, sem banco)."""
import json
import sys
from contextlib import contextmanager
from datetime import date, datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from shared import eventos  # noqa: E402

SUB = "00000000-0000-0000-0000-000000000001"  # assinatura fictícia
AGORA = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


def test_envelope_cloudevents_no_formato_do_core():
    ev = eventos.custo_anomalia(SUB.upper(), "ResourceGroup", "rg-exemplo", date(2026, 11, 30), 1234.567, "corr-1", AGORA)
    assert ev["specversion"] == "1.0"
    assert ev["source"] == "/modulos/ti-finops"
    assert ev["type"] == "br.com.nwenergia.core.custo.anomalia"
    assert ev["time"] == "2026-12-01T12:00:00Z"
    assert ev["datacontenttype"] == "application/json"
    assert ev["correlationid"] == "corr-1"
    assert ev["data"] == {"assinatura": SUB, "projeto": "rg-exemplo", "impactoReais": 1234.57, "dia": "2026-11-30"}


def test_dados_so_com_campos_do_contrato():
    ev = eventos.custo_anomalia(SUB, "Subscription", SUB, "2026-11-30", 10, "c")
    assert set(ev["data"]) <= {"assinatura", "projeto", "impactoReais", "dia"}
    assert "projeto" not in ev["data"]


def test_grupo_sem_nome_nao_vira_projeto():
    ev = eventos.custo_anomalia(SUB, "ResourceGroup", "(sem grupo)", "2026-11-30", 10, "c")
    assert "projeto" not in ev["data"]


def test_dimensao_servico_nao_publica():
    assert eventos.custo_anomalia(SUB, "Service", "Storage", "2026-11-30", 10, "c") is None


def test_id_deterministico_para_idempotencia():
    a = eventos.custo_anomalia(SUB, "ResourceGroup", "RG-Exemplo", "2026-11-30", 10, "c1")
    b = eventos.custo_anomalia(SUB.upper(), "ResourceGroup", "rg-exemplo", date(2026, 11, 30), 99, "c2")
    c = eventos.custo_anomalia(SUB, "ResourceGroup", "rg-exemplo", "2026-11-29", 10, "c1")
    assert a["id"] == b["id"]
    assert a["id"] != c["id"]


def test_topico_padrao_do_catalogo(monkeypatch):
    monkeypatch.delenv("TOPICO_CUSTO_ANOMALIA", raising=False)
    assert eventos.topico("custo.anomalia") == "custos"
    monkeypatch.setenv("TOPICO_CUSTO_ANOMALIA", "outro")
    assert eventos.topico("custo.anomalia") == "outro"


class FakeCursor:
    def __init__(self, pendentes):
        self.pendentes = pendentes
        self.comandos = []

    def execute(self, sql, params=()):
        self.comandos.append((" ".join(sql.split()), list(params)))

    def fetchall(self):
        return self.pendentes


def _factory(cur):
    @contextmanager
    def cursor(**_):
        yield cur
    return cursor


def test_gravar_no_outbox_e_idempotente_por_id():
    cur = FakeCursor([])
    ev = eventos.custo_anomalia(SUB, "Subscription", SUB, "2026-11-30", 10, "c")
    eventos.gravar(cur, ev)
    sql, params = cur.comandos[0]
    assert "IF NOT EXISTS" in sql and "INSERT INTO finops.EventOutbox" in sql
    assert params[0] == params[1] == ev["id"]
    assert params[2] == "custo.anomalia"
    assert json.loads(params[3]) == ev


def test_publicador_marca_enviados_e_registra_falhas():
    pendentes = [("ID-1", "custo.anomalia", "{}"), ("ID-2", "custo.anomalia", "{}")]
    cur = FakeCursor(pendentes)
    enviados = []

    def enviar(lote):
        enviados.extend(lote)
        return [("id-1", None), ("id-2", RuntimeError("barramento fora"))]

    r = eventos.publicar_pendentes(enviar=enviar, cursor_factory=_factory(cur))
    assert r == {"enviados": 1, "falhas": 1}
    assert [e[0] for e in enviados] == ["id-1", "id-2"]
    updates = [c for c in cur.comandos if c[0].startswith("UPDATE")]
    assert "SentAt = SYSUTCDATETIME()" in updates[0][0] and updates[0][1] == ["id-1"]
    assert "LastError" in updates[1][0] and updates[1][1] == ["barramento fora", "id-2"]


def test_publicador_sem_service_bus_nao_falha(monkeypatch):
    monkeypatch.delenv("MODULO_SERVICEBUS__fullyQualifiedNamespace", raising=False)
    assert eventos.publicar_pendentes()["enviados"] == 0


def test_so_publica_anomalias_a_partir_da_ligacao_da_integracao():
    assert eventos.deve_publicar(date(2026, 12, 10), "2026-12-10")
    assert eventos.deve_publicar("2026-12-11", date(2026, 12, 10))
    assert not eventos.deve_publicar(date(2026, 12, 9), "2026-12-10")


def test_sem_data_de_corte_nada_e_publicado():
    assert not eventos.deve_publicar(date(2026, 12, 10), None)
