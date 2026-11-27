"""Administração: acessos, políticas de tags, metadados de assinaturas e saúde da ingestão."""
from __future__ import annotations

import re

from . import db
from .auth import UserContext, invalidate_caches
from .filters import FilterError

GUID = re.compile(r"^[0-9a-fA-F-]{36}$")


def audit(user: UserContext, action: str, details: str = "") -> None:
    db.execute("INSERT INTO sec.AuditLog (UserOid, UserName, Action, Details) VALUES (?,?,?,?)",
               [user.oid, user.upn, action, details[:2000]])


def list_grants() -> list[dict]:
    return db.query("""SELECT g.GrantId AS id, g.PrincipalObjectId AS principalId, g.PrincipalName AS principalName,
                              g.PrincipalType AS principalType, g.SubscriptionId AS subscriptionId,
                              COALESCE(s.SubscriptionName, CASE WHEN g.SubscriptionId = '*' THEN 'Todas as assinaturas' END) AS subscriptionName,
                              g.AccessRole AS role, g.CreatedBy AS createdBy, g.CreatedAt AS createdAt
                       FROM sec.AccessGrant g LEFT JOIN dim.Subscription s ON s.SubscriptionId = g.SubscriptionId
                       ORDER BY g.PrincipalName, subscriptionName""")


def add_grant(user: UserContext, body: dict) -> dict:
    pid = str(body.get("principalId", "")).strip().lower()
    sub = str(body.get("subscriptionId", "")).strip().lower()
    if not GUID.match(pid):
        raise FilterError("principalId deve ser o Object ID (GUID) do grupo ou usuário no Entra ID")
    if sub != "*" and not GUID.match(sub):
        raise FilterError("subscriptionId deve ser um GUID ou '*'")
    ptype = body.get("principalType", "Group")
    role = body.get("role", "Reader")
    if ptype not in ("Group", "User") or role not in ("Reader", "Admin"):
        raise FilterError("principalType/role inválidos")
    new_id = db.scalar("""INSERT INTO sec.AccessGrant (PrincipalObjectId, PrincipalName, PrincipalType, SubscriptionId, AccessRole, CreatedBy)
                          OUTPUT INSERTED.GrantId VALUES (?,?,?,?,?,?)""",
                       [pid, str(body.get("principalName", ""))[:256], ptype, sub, role, user.upn])
    audit(user, "grant.add", f"{ptype} {pid} -> {sub} ({role})")
    invalidate_caches()
    return {"id": new_id}


def delete_grant(user: UserContext, grant_id: int) -> None:
    db.execute("DELETE FROM sec.AccessGrant WHERE GrantId = ?", [grant_id])
    audit(user, "grant.delete", str(grant_id))
    invalidate_caches()


def list_tag_policies() -> list[dict]:
    return db.query("SELECT TagKey AS [key], DisplayName AS displayName, IsRequired AS required, Description AS description FROM finops.TagPolicy ORDER BY TagKey")


def upsert_tag_policy(user: UserContext, body: dict) -> None:
    key = str(body.get("key", "")).strip().lower()
    if not key or '"' in key or len(key) > 256:
        raise FilterError("Chave de tag inválida")
    db.execute("""MERGE finops.TagPolicy AS t USING (SELECT ? AS k, ? AS n, ? AS r, ? AS d) s ON t.TagKey = s.k
                  WHEN MATCHED THEN UPDATE SET DisplayName = s.n, IsRequired = s.r, Description = s.d
                  WHEN NOT MATCHED THEN INSERT (TagKey, DisplayName, IsRequired, Description) VALUES (s.k, s.n, s.r, s.d);""",
               [key, str(body.get("displayName") or key)[:256], 1 if body.get("required", True) else 0, (body.get("description") or "")[:500]])
    audit(user, "tagpolicy.upsert", key)


def delete_tag_policy(user: UserContext, key: str) -> None:
    db.execute("DELETE FROM finops.TagPolicy WHERE TagKey = ?", [key.lower()])
    audit(user, "tagpolicy.delete", key)


def list_subscriptions() -> list[dict]:
    return db.query("""SELECT LOWER(SubscriptionId) AS id, SubscriptionName AS name, BusinessOwner AS owner, CostCenter AS costCenter,
                              Environment AS environment, IsActive AS isActive FROM dim.Subscription ORDER BY SubscriptionName""")


def update_subscription(user: UserContext, sub_id: str, body: dict) -> None:
    db.execute("""UPDATE dim.Subscription SET BusinessOwner=?, CostCenter=?, Environment=?, IsActive=?, UpdatedAt=SYSUTCDATETIME()
                  WHERE LOWER(SubscriptionId)=?""",
               [(body.get("owner") or None), (body.get("costCenter") or None), (body.get("environment") or None),
                1 if body.get("isActive", True) else 0, sub_id.lower()])
    audit(user, "subscription.update", sub_id)
    invalidate_caches()


def ingestion_status() -> dict:
    logs = db.query("""SELECT TOP 100 LogId AS id, Source AS source, ManifestPath AS manifest, LOWER(SubscriptionId) AS subscriptionId,
                              StartDate AS startDate, EndDate AS endDate, RowsRead AS rowsRead, RowsLoaded AS rowsLoaded,
                              Status AS status, Message AS message, StartedAt AS startedAt, FinishedAt AS finishedAt
                       FROM etl.IngestionLog ORDER BY LogId DESC""")
    freshness = db.query("""SELECT LOWER(c.SubscriptionId) AS subscriptionId, MAX(s.SubscriptionName) AS name,
                                   MAX(c.ChargeDate) AS lastDate, MAX(c.LoadedAt) AS lastLoad
                            FROM cost.CostDaily c LEFT JOIN dim.Subscription s ON s.SubscriptionId = c.SubscriptionId
                            WHERE c.ChargeDate > DATEADD(DAY, -45, CAST(GETUTCDATE() AS DATE))
                            GROUP BY LOWER(c.SubscriptionId)""")
    return {"logs": logs, "freshness": freshness}
