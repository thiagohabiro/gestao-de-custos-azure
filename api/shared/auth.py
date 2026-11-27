"""Validação do token Entra ID e resolução de permissões por assinatura.

Fluxo:
  1. O SPA (MSAL.js) obtém um access token para o escopo api://<API_CLIENT_ID>/Dashboard.Read
  2. A API valida assinatura, emissor, audiência, expiração e escopo do JWT (v2.0)
  3. Os grupos (claim "groups") e o próprio OID são cruzados com sec.AccessGrant
  4. O app role "FinOps.Admin" (ou grant com AccessRole=Admin em '*') concede visão total + edição
"""
from __future__ import annotations

import logging
import os
import time
from dataclasses import dataclass, field

import jwt
from jwt import PyJWKClient

from . import db

ADMIN_ROLE = "FinOps.Admin"
REQUIRED_SCOPE = os.environ.get("API_SCOPE_NAME", "Dashboard.Read")

_jwks_client: PyJWKClient | None = None
_grants_cache: dict[str, object] = {"rows": None, "exp": 0.0}
_subs_cache: dict[str, object] = {"rows": None, "exp": 0.0}


class AuthError(Exception):
    def __init__(self, message: str, status: int = 401):
        super().__init__(message)
        self.status = status


@dataclass
class UserContext:
    oid: str
    name: str
    upn: str
    groups: list[str]
    roles: list[str]
    is_admin: bool = False
    subscriptions: list[str] = field(default_factory=list)   # IDs liberados

    def can_see(self, subscription_id: str) -> bool:
        return subscription_id.lower() in self.subscriptions


def _jwks() -> PyJWKClient:
    global _jwks_client
    if _jwks_client is None:
        tenant = os.environ["AZURE_TENANT_ID"]
        _jwks_client = PyJWKClient(
            f"https://login.microsoftonline.com/{tenant}/discovery/v2.0/keys", cache_keys=True, lifespan=3600
        )
    return _jwks_client


def _decode(token: str) -> dict:
    tenant = os.environ["AZURE_TENANT_ID"]
    client_id = os.environ["API_CLIENT_ID"]
    try:
        key = _jwks().get_signing_key_from_jwt(token).key
        claims = jwt.decode(
            token,
            key,
            algorithms=["RS256"],
            audience=[client_id, f"api://{client_id}"],
            issuer=f"https://login.microsoftonline.com/{tenant}/v2.0",
            options={"require": ["exp", "iat", "aud", "iss", "oid"]},
            leeway=60,
        )
    except jwt.PyJWTError as exc:
        raise AuthError(f"Token inválido: {exc}") from exc

    scopes = (claims.get("scp") or "").split()
    if REQUIRED_SCOPE not in scopes:
        raise AuthError("Token sem o escopo exigido", 403)
    if "_claim_names" in claims and "groups" in claims.get("_claim_names", {}):
        # Overage de grupos: configure groupMembershipClaims=ApplicationGroup (veja infra/scripts)
        logging.warning("Overage de grupos para %s; apenas grants diretos ao usuário serão considerados", claims.get("oid"))
    return claims


def _all_grants() -> list[dict]:
    if _grants_cache["rows"] is None or _grants_cache["exp"] < time.time():
        _grants_cache["rows"] = db.query(
            "SELECT LOWER(PrincipalObjectId) AS PrincipalObjectId, LOWER(SubscriptionId) AS SubscriptionId, AccessRole "
            "FROM sec.AccessGrant"
        )
        _grants_cache["exp"] = time.time() + 300
    return _grants_cache["rows"]  # type: ignore[return-value]


def _all_subscriptions() -> list[str]:
    if _subs_cache["rows"] is None or _subs_cache["exp"] < time.time():
        _subs_cache["rows"] = [r["SubscriptionId"].lower() for r in db.query("SELECT SubscriptionId FROM dim.Subscription WHERE IsActive = 1")]
        _subs_cache["exp"] = time.time() + 300
    return _subs_cache["rows"]  # type: ignore[return-value]


def invalidate_caches() -> None:
    _grants_cache["exp"] = 0
    _subs_cache["exp"] = 0


def authenticate(headers) -> UserContext:
    """Valida o bearer token e devolve o contexto do usuário com assinaturas permitidas."""
    if os.environ.get("AUTH_DISABLED_FOR_LOCAL_DEV") == "true" and os.environ.get("AZURE_FUNCTIONS_ENVIRONMENT") == "Development":
        user = UserContext(oid="00000000-0000-0000-0000-000000000000", name="Dev Local", upn="dev@local", groups=[], roles=[ADMIN_ROLE], is_admin=True)
        user.subscriptions = _all_subscriptions()
        return user

    auth = headers.get("Authorization") or headers.get("authorization") or ""
    if not auth.lower().startswith("bearer "):
        raise AuthError("Cabeçalho Authorization ausente")
    claims = _decode(auth.split(" ", 1)[1].strip())

    user = UserContext(
        oid=claims["oid"].lower(),
        name=claims.get("name", ""),
        upn=claims.get("preferred_username", ""),
        groups=[g.lower() for g in claims.get("groups", [])],
        roles=list(claims.get("roles", [])),
    )

    principals = set(user.groups) | {user.oid}
    grants = [g for g in _all_grants() if g["PrincipalObjectId"] in principals]
    all_subs = _all_subscriptions()

    user.is_admin = ADMIN_ROLE in user.roles or any(g["AccessRole"] == "Admin" and g["SubscriptionId"] == "*" for g in grants)
    if user.is_admin or any(g["SubscriptionId"] == "*" for g in grants):
        user.subscriptions = all_subs
    else:
        allowed = {g["SubscriptionId"] for g in grants}
        user.subscriptions = [s for s in all_subs if s in allowed]

    if not user.subscriptions and not user.is_admin:
        raise AuthError("Usuário autenticado, mas sem acesso a nenhuma assinatura. Solicite inclusão a um grupo FinOps.", 403)
    return user


def require_admin(user: UserContext) -> None:
    if not user.is_admin:
        raise AuthError("Operação restrita a administradores FinOps", 403)
