"""Azure FinOps Dashboard - API e jobs (Azure Functions, modelo de programação Python v2)."""

import json
import logging
from datetime import date, datetime
from decimal import Decimal
from typing import Callable

import azure.functions as func

from shared import admin, analytics, eventos, jobs
from shared.auth import AuthError, UserContext, authenticate, require_admin
from shared.filters import FilterError, parse

app = func.FunctionApp(http_auth_level=func.AuthLevel.ANONYMOUS)  # autenticação feita via JWT do Entra ID


def _json_default(o):
    if isinstance(o, (date, datetime)):
        return o.isoformat()
    if isinstance(o, Decimal):
        return float(o)
    raise TypeError(type(o))


def _resp(payload, status: int = 200) -> func.HttpResponse:
    return func.HttpResponse(json.dumps(payload, default=_json_default, ensure_ascii=False), status_code=status,
                             mimetype="application/json", headers={"Cache-Control": "no-store"})


def _body(req: func.HttpRequest) -> dict:
    try:
        return req.get_json() if req.get_body() else {}
    except ValueError:
        raise FilterError("Corpo JSON inválido")


def endpoint(handler: Callable[[func.HttpRequest, UserContext], object], admin_only: bool = False):
    def wrapper(req: func.HttpRequest) -> func.HttpResponse:
        try:
            user = authenticate(req.headers)
            if admin_only:
                require_admin(user)
            result = handler(req, user)
            if isinstance(result, func.HttpResponse):
                return result
            return _resp(result if result is not None else {"ok": True})
        except AuthError as exc:
            return _resp({"error": str(exc)}, exc.status)
        except FilterError as exc:
            return _resp({"error": str(exc)}, 400)
        except Exception:  # noqa: BLE001
            logging.exception("Erro na rota %s", req.url)
            return _resp({"error": "Erro interno. Consulte o Application Insights."}, 500)
    wrapper.__name__ = handler.__name__
    return wrapper


# ------------------------------------------------------------------ leitura
@app.route(route="health", methods=["GET"])
def health(req: func.HttpRequest) -> func.HttpResponse:
    return _resp({"status": "ok"})


@app.route(route="me", methods=["GET"])
@endpoint
def me(req, user):
    return analytics.me(user)


@app.route(route="filters", methods=["POST"])
@endpoint
def filters(req, user):
    return analytics.filter_options(parse(_body(req)), user)


@app.route(route="summary", methods=["POST"])
@endpoint
def summary(req, user):
    return analytics.summary(parse(_body(req)), user)


@app.route(route="trend", methods=["POST"])
@endpoint
def trend(req, user):
    b = _body(req)
    return analytics.trend(parse(b), user, b.get("granularity", "day"), b.get("groupBy") or None, int(b.get("top", 7)))


@app.route(route="breakdown", methods=["POST"])
@endpoint
def breakdown(req, user):
    b = _body(req)
    return analytics.breakdown(parse(b), user, b.get("groupBy", "service"), int(b.get("top", 10)))


@app.route(route="treemap", methods=["POST"])
@endpoint
def treemap(req, user):
    return analytics.treemap(parse(_body(req)), user)


@app.route(route="resources", methods=["POST"])
@endpoint
def resources(req, user):
    b = _body(req)
    return analytics.resources(parse(b), user, b.get("page", 1), b.get("pageSize", 50), b.get("sort", "cost"),
                               b.get("dir", "desc"), b.get("search"))


@app.route(route="resources/export", methods=["POST"])
@endpoint
def resources_export(req, user):
    csv_text = analytics.resources_csv(parse(_body(req)), user)
    return func.HttpResponse(csv_text, mimetype="text/csv", charset="utf-8",
                             headers={"Content-Disposition": f"attachment; filename=custos-recursos-{date.today()}.csv"})


@app.route(route="resources/tags", methods=["GET"])
@endpoint
def resource_tags(req, user):
    return analytics.resource_tags(user, req.params.get("id", ""))


@app.route(route="commitment", methods=["POST"])
@endpoint
def commitment(req, user):
    return analytics.commitment(parse(_body(req)), user)


@app.route(route="tags/compliance", methods=["POST"])
@endpoint
def tag_compliance(req, user):
    b = _body(req)
    return analytics.tag_compliance(parse(b), user, b.get("showbackKey"))


@app.route(route="optimization", methods=["POST"])
@endpoint
def optimization(req, user):
    return analytics.optimization(parse(_body(req)), user)


@app.route(route="anomalies", methods=["POST"])
@endpoint
def anomalies(req, user):
    b = _body(req)
    return analytics.anomalies(parse(b), user, b.get("status"))


@app.route(route="anomalies/{id:int}", methods=["PATCH"])
@endpoint
def anomaly_update(req, user):
    require_admin(user)
    analytics.update_anomaly(user, int(req.route_params["id"]), _body(req))
    admin.audit(user, "anomaly.update", req.route_params["id"])


# ------------------------------------------------------------------ orçamentos
@app.route(route="budgets", methods=["GET"])
@endpoint
def budgets_list(req, user):
    return analytics.budgets(user)


@app.route(route="budgets", methods=["POST"])
@endpoint
def budgets_create(req, user):
    require_admin(user)
    out = analytics.save_budget(user, _body(req))
    admin.audit(user, "budget.create", str(out["id"]))
    return out


@app.route(route="budgets/{id:int}", methods=["PUT", "DELETE"])
@endpoint
def budgets_change(req, user):
    require_admin(user)
    bid = int(req.route_params["id"])
    if req.method == "DELETE":
        analytics.delete_budget(bid)
        admin.audit(user, "budget.delete", str(bid))
        return {"ok": True}
    admin.audit(user, "budget.update", str(bid))
    return analytics.save_budget(user, _body(req), bid)


# ------------------------------------------------------------------ administração
@app.route(route="admin/grants", methods=["GET", "POST"])
@endpoint
def admin_grants(req, user):
    require_admin(user)
    return admin.list_grants() if req.method == "GET" else admin.add_grant(user, _body(req))


@app.route(route="admin/grants/{id:int}", methods=["DELETE"])
@endpoint
def admin_grant_delete(req, user):
    require_admin(user)
    admin.delete_grant(user, int(req.route_params["id"]))


@app.route(route="admin/tag-policies", methods=["GET", "PUT"])
@endpoint
def admin_tag_policies(req, user):
    if req.method == "GET":
        return admin.list_tag_policies()
    require_admin(user)
    admin.upsert_tag_policy(user, _body(req))


@app.route(route="admin/tag-policies/{key}", methods=["DELETE"])
@endpoint
def admin_tag_policy_delete(req, user):
    require_admin(user)
    admin.delete_tag_policy(user, req.route_params["key"])


@app.route(route="admin/subscriptions", methods=["GET"])
@endpoint
def admin_subscriptions(req, user):
    require_admin(user)
    return admin.list_subscriptions()


@app.route(route="admin/subscriptions/{id}", methods=["PUT"])
@endpoint
def admin_subscription_update(req, user):
    require_admin(user)
    admin.update_subscription(user, req.route_params["id"], _body(req))


@app.route(route="admin/ingestion", methods=["GET"])
@endpoint
def admin_ingestion(req, user):
    require_admin(user)
    return admin.ingestion_status()


@app.route(route="admin/run/{job}", methods=["POST"])
@endpoint
def admin_run(req, user):
    require_admin(user)
    job = req.route_params["job"]
    runners = {"ingest": jobs_ingest, "advisor": jobs.sync_advisor, "fx": jobs.sync_fx, "anomalies": jobs.run_anomaly_detection,
               "eventos": eventos.publicar_pendentes}
    if job not in runners:
        raise FilterError("Job inválido")
    admin.audit(user, "job.run", job)
    return runners[job]()


# ------------------------------------------------------------------ jobs agendados (UTC)
def jobs_ingest():
    from shared import ingest
    results = ingest.run_ingestion()
    if any("rows" in r for r in results):
        jobs.run_anomaly_detection()
    return {"processed": results}


@app.timer_trigger(arg_name="timer", schedule="0 10 * * * *", run_on_startup=False)
def timer_ingest(timer: func.TimerRequest) -> None:
    logging.info("Ingestão de exports: %s", jobs_ingest())


@app.timer_trigger(arg_name="timer", schedule="0 0 6 * * *", run_on_startup=False)
def timer_advisor(timer: func.TimerRequest) -> None:
    logging.info("Advisor/ociosos: %s", jobs.sync_advisor())


@app.timer_trigger(arg_name="timer", schedule="0 30 20 * * 1-5", run_on_startup=False)
def timer_fx(timer: func.TimerRequest) -> None:
    logging.info("PTAX: %s", jobs.sync_fx())


@app.timer_trigger(arg_name="timer", schedule="0 30 8 * * *", run_on_startup=False)
def timer_anomalies(timer: func.TimerRequest) -> None:
    logging.info("Anomalias: %s", jobs.run_anomaly_detection())


# Publicador do outbox (custo.anomalia -> Service Bus próprio). De hora em hora, logo depois da ingestão,
# para não acordar o Azure SQL serverless fora dos horários em que ele já está ativo.
@app.timer_trigger(arg_name="timer", schedule="0 20 * * * *", run_on_startup=False)
def timer_outbox(timer: func.TimerRequest) -> None:
    logging.info("Outbox de eventos: %s", eventos.publicar_pendentes())


@app.timer_trigger(arg_name="timer", schedule="0 0 3 * * 0", run_on_startup=False)
def timer_retention(timer: func.TimerRequest) -> None:
    from shared import db
    db.execute("EXEC etl.usp_ApplyRetention @Months = 25")
