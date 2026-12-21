"""Bible Companion API: auth, per-user state, and an AI proxy that keeps
provider API keys on the server. Run with:
    uvicorn main:app --host 0.0.0.0 --port 8000
"""

import copy
import json
import os
import re
import secrets
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

import httpx
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

import db
import mfa
import ratelimit
from auth import (SESSION_COOKIE, clear_session, create_session, get_current_user,
                  hash_password, hash_token, require_admin, verify_password)

# Env var seeds the initial value only; afterwards the app_settings row (which
# admins can toggle in Settings -> Account) is the source of truth.
ALLOW_REGISTRATION_DEFAULT = os.environ.get("ALLOW_REGISTRATION", "1") == "1"


@asynccontextmanager
async def lifespan(app: FastAPI):
    await db.init_pool()
    async with db.pool().acquire() as conn:
        await db.seed_app_setting(conn, "allow_registration", ALLOW_REGISTRATION_DEFAULT)
    yield


app = FastAPI(title="Bible Companion API", lifespan=lifespan)


# ---------------------------------------------------------------- health

@app.get("/api/healthz")
async def healthz():
    async with db.pool().acquire() as conn:
        await conn.execute("SELECT 1")
    return {"ok": True}


# ---------------------------------------------------------------- auth

MIN_PASSWORD_LENGTH = 15


def validate_password_length(password: str) -> None:
    if len(password) < MIN_PASSWORD_LENGTH:
        raise HTTPException(400, f"Password must be at least {MIN_PASSWORD_LENGTH} characters")


def rate_limit_exception(detail: str, retry_after: int) -> HTTPException:
    return HTTPException(
        status_code=429,
        detail=detail,
        headers={"Retry-After": str(retry_after)},
    )


def require_mfa_config() -> None:
    if not mfa.mfa_available():
        raise HTTPException(503, mfa.UNCONFIGURED_DETAIL)


def decrypt_mfa_secret(encrypted: str) -> str:
    try:
        return mfa.decrypt_secret(encrypted)
    except mfa.MFAConfigError:
        raise HTTPException(503, mfa.UNCONFIGURED_DETAIL)


def json_list(value) -> list:
    if isinstance(value, (str, bytearray, memoryview)):
        return json.loads(value)
    return value if isinstance(value, list) else []


class RegisterBody(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(max_length=256)
    display_name: str = ""


@app.post("/api/auth/register")
async def register(request: Request, body: RegisterBody, response: Response):
    ip = ratelimit.get_client_ip(request)
    retry_after = ratelimit.register_by_ip.retry_after(ip)
    if retry_after is not None:
        raise rate_limit_exception(ratelimit.REGISTER_RATE_LIMIT_DETAIL, retry_after)
    # Count every request that reaches the endpoint, including rejected ones.
    ratelimit.register_by_ip.record(ip)
    validate_password_length(body.password)
    async with db.pool().acquire() as conn:
        user_count = await conn.fetchval("SELECT count(*) FROM users")
        if user_count > 0:
            allowed = await db.get_app_setting(conn, "allow_registration", ALLOW_REGISTRATION_DEFAULT)
            if not allowed:
                raise HTTPException(403, "Registration is disabled. Ask an administrator to create an account for you.")
        try:
            username = body.username.strip().lower()
            if not re.fullmatch(r"[a-z0-9_.-]{2,64}", username):
                raise HTTPException(400, "Username may contain letters, numbers, . _ -")
            user_id = await conn.fetchval(
                """
                INSERT INTO users (username, password_hash, display_name, is_admin)
                VALUES ($1, $2, $3, $4)
                RETURNING id
                """,
                username, hash_password(body.password),
                body.display_name.strip() or body.username.strip(),
                user_count == 0,  # first account is the admin
            )
        except Exception as e:
            if "unique" in str(e).lower():
                raise HTTPException(409, "Username already taken")
            raise
    await create_session(response, user_id)
    return {"ok": True}


@app.get("/api/public-config")
async def public_config():
    """Unauthenticated config the login screen needs (e.g. hide register button)."""
    async with db.pool().acquire() as conn:
        allowed = await db.get_app_setting(conn, "allow_registration", ALLOW_REGISTRATION_DEFAULT)
    return {"allow_registration": bool(allowed)}


class RegistrationBody(BaseModel):
    allowed: bool


@app.get("/api/admin/registration")
async def admin_get_registration(user: dict = Depends(require_admin)):
    async with db.pool().acquire() as conn:
        allowed = await db.get_app_setting(conn, "allow_registration", ALLOW_REGISTRATION_DEFAULT)
    return {"allowed": bool(allowed)}


@app.put("/api/admin/registration")
async def admin_set_registration(body: RegistrationBody, user: dict = Depends(require_admin)):
    async with db.pool().acquire() as conn:
        await db.set_app_setting(conn, "allow_registration", bool(body.allowed))
    return {"ok": True, "allowed": bool(body.allowed)}


class LoginBody(BaseModel):
    username: str
    password: str


@app.post("/api/auth/login")
async def login(request: Request, body: LoginBody, response: Response):
    username = body.username.strip().lower()
    ip = ratelimit.get_client_ip(request)
    retry_after = ratelimit.login_retry_after(username, ip)
    if retry_after is not None:
        raise rate_limit_exception(ratelimit.LOGIN_RATE_LIMIT_DETAIL, retry_after)
    async with db.pool().acquire() as conn:
        row = await conn.fetchrow(
            "SELECT id, password_hash, totp_enabled FROM users WHERE username = $1",
            username,
        )
    if not row or not verify_password(body.password, row["password_hash"]):
        # Only a failed password check counts; successful/MFA logins do not.
        ratelimit.record_login_failure(username, ip)
        raise HTTPException(401, "Invalid username or password")
    if row["totp_enabled"]:
        require_mfa_config()
        token = secrets.token_urlsafe(32)
        expires = datetime.now(timezone.utc) + timedelta(minutes=5)
        async with db.pool().acquire() as conn:
            await conn.execute("DELETE FROM mfa_challenges WHERE expires_at < now()")
            await conn.execute(
                "INSERT INTO mfa_challenges (token_hash, user_id, expires_at) VALUES ($1, $2, $3)",
                mfa.hash_token(token), row["id"], expires,
            )
        # A password-only login for an enrolled user must not create a session.
        return {"mfa_required": True, "challenge": token}
    await create_session(response, row["id"])
    return {"ok": True}


class PasswordChangeBody(BaseModel):
    current_password: str = Field(max_length=256)
    new_password: str = Field(max_length=256)


@app.put("/api/auth/password")
async def change_password(request: Request, body: PasswordChangeBody,
                          user: dict = Depends(get_current_user)):
    validate_password_length(body.new_password)
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise HTTPException(401, "Not signed in")
    token_hash = hash_token(token)
    async with db.pool().acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                "SELECT password_hash FROM users WHERE id = $1 FOR UPDATE", user["id"]
            )
            if row is None or not verify_password(body.current_password, row["password_hash"]):
                raise HTTPException(401, "Current password is incorrect")
            await conn.execute(
                "UPDATE users SET password_hash = $1 WHERE id = $2",
                hash_password(body.new_password), user["id"],
            )
            # Keep the session that made this request; revoke every other one.
            await conn.execute(
                "DELETE FROM sessions WHERE user_id = $1 AND token_hash != $2",
                user["id"], token_hash,
            )
    return {"ok": True}


class LoginMfaBody(BaseModel):
    challenge: str = Field(min_length=1, max_length=256)
    code: str = Field(min_length=1, max_length=32)


@app.post("/api/auth/login/mfa")
async def login_mfa(body: LoginMfaBody, response: Response):
    require_mfa_config()
    failure = False
    user_id = None
    async with db.pool().acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                """
                SELECT c.user_id, c.expires_at, c.attempts,
                       u.totp_secret_encrypted, u.backup_codes
                FROM mfa_challenges c JOIN users u ON u.id = c.user_id
                WHERE c.token_hash = $1
                FOR UPDATE OF c, u
                """,
                mfa.hash_token(body.challenge),
            )
            if row is None:
                failure = True
            else:
                user_id = row["user_id"]
                if (row["expires_at"] <= datetime.now(timezone.utc)
                        or row["attempts"] >= 5):
                    await conn.execute("DELETE FROM mfa_challenges WHERE token_hash = $1",
                                       mfa.hash_token(body.challenge))
                    failure = True
                else:
                    secret = (decrypt_mfa_secret(row["totp_secret_encrypted"])
                              if row["totp_secret_encrypted"] else None)
                    code = body.code.strip()
                    valid = bool(
                        secret and re.fullmatch(r"\d{6}", code)
                        and mfa.verify_totp(secret, code)
                    )
                    codes = json_list(row["backup_codes"])
                    backup_hash = mfa.hash_backup_code(code)
                    backup_index = next(
                        (i for i, value in enumerate(codes) if value == backup_hash), None
                    )
                    if not valid and backup_index is not None:
                        remaining = codes[:backup_index] + codes[backup_index + 1:]
                        await conn.execute(
                            "UPDATE users SET backup_codes = $1::jsonb WHERE id = $2",
                            json.dumps(remaining), user_id,
                        )
                        valid = True
                    if not valid:
                        attempts = row["attempts"] + 1
                        if attempts >= 5:
                            await conn.execute(
                                "DELETE FROM mfa_challenges WHERE token_hash = $1",
                                mfa.hash_token(body.challenge),
                            )
                        else:
                            await conn.execute(
                                "UPDATE mfa_challenges SET attempts = $1 WHERE token_hash = $2",
                                attempts, mfa.hash_token(body.challenge),
                            )
                        failure = True
                    else:
                        await conn.execute(
                            "DELETE FROM mfa_challenges WHERE token_hash = $1",
                            mfa.hash_token(body.challenge),
                        )
        if failure:
            raise HTTPException(400, "Invalid code")
    await create_session(response, user_id)
    return {"ok": True}


class MfaCodeBody(BaseModel):
    code: str = Field(min_length=1, max_length=32)


class MfaPasswordBody(BaseModel):
    password: str = Field(max_length=256)


@app.post("/api/auth/mfa/enroll")
async def mfa_enroll(user: dict = Depends(get_current_user)):
    require_mfa_config()
    secret = mfa.new_totp_secret()
    encrypted = mfa.encrypt_secret(secret)
    uri = mfa.provisioning_uri(secret, user["username"])
    qr = mfa.qr_svg(uri)
    async with db.pool().acquire() as conn:
        await conn.execute(
            "UPDATE users SET totp_pending_encrypted = $1 WHERE id = $2",
            encrypted, user["id"],
        )
    return {"otpauth_url": uri, "secret": secret, "qr_svg": qr}


@app.post("/api/auth/mfa/verify")
async def mfa_verify(body: MfaCodeBody, user: dict = Depends(get_current_user)):
    require_mfa_config()
    async with db.pool().acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                "SELECT totp_pending_encrypted FROM users WHERE id = $1 FOR UPDATE",
                user["id"],
            )
            if row is None or not row["totp_pending_encrypted"]:
                raise HTTPException(400, "Start two-factor enrollment first")
            secret = decrypt_mfa_secret(row["totp_pending_encrypted"])
            if not mfa.verify_totp(secret, body.code.strip()):
                raise HTTPException(400, "Invalid code")
            codes, hashes = mfa.generate_backup_codes()
            await conn.execute(
                """
                UPDATE users
                SET totp_secret_encrypted = $1,
                    totp_pending_encrypted = NULL,
                    totp_enabled = TRUE,
                    backup_codes = $2::jsonb
                WHERE id = $3
                """,
                row["totp_pending_encrypted"], json.dumps(hashes), user["id"],
            )
    return {"ok": True, "backup_codes": codes}


@app.post("/api/auth/mfa/disable")
async def mfa_disable(body: MfaPasswordBody, user: dict = Depends(get_current_user)):
    require_mfa_config()
    async with db.pool().acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                "SELECT password_hash FROM users WHERE id = $1 FOR UPDATE", user["id"]
            )
            if row is None or not verify_password(body.password, row["password_hash"]):
                raise HTTPException(401, "Invalid password")
            await conn.execute(
                """
                UPDATE users
                SET totp_secret_encrypted = NULL,
                    totp_pending_encrypted = NULL,
                    totp_enabled = FALSE,
                    backup_codes = '[]'::jsonb
                WHERE id = $1
                """,
                user["id"],
            )
            await conn.execute("DELETE FROM mfa_challenges WHERE user_id = $1", user["id"])
    return {"ok": True}


@app.post("/api/auth/mfa/backup-codes/regenerate")
async def mfa_regenerate(body: MfaPasswordBody, user: dict = Depends(get_current_user)):
    require_mfa_config()
    async with db.pool().acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                "SELECT password_hash, totp_enabled FROM users WHERE id = $1 FOR UPDATE",
                user["id"],
            )
            if row is None or not verify_password(body.password, row["password_hash"]):
                raise HTTPException(401, "Invalid password")
            if not row["totp_enabled"]:
                raise HTTPException(400, "Two-factor authentication is not enabled")
            codes, hashes = mfa.generate_backup_codes()
            await conn.execute(
                "UPDATE users SET backup_codes = $1::jsonb WHERE id = $2",
                json.dumps(hashes), user["id"],
            )
    return {"ok": True, "backup_codes": codes}


class AdminMfaBody(BaseModel):
    enabled: bool


@app.put("/api/admin/users/{user_id}/mfa")
async def set_user_mfa(user_id: int, body: AdminMfaBody,
                       admin: dict = Depends(require_admin)):
    if body.enabled:
        raise HTTPException(400, "Two-factor authentication must be enabled through enrollment")
    async with db.pool().acquire() as conn:
        async with conn.transaction():
            result = await conn.execute(
                """
                UPDATE users
                SET totp_secret_encrypted = NULL,
                    totp_pending_encrypted = NULL,
                    totp_enabled = FALSE,
                    backup_codes = '[]'::jsonb
                WHERE id = $1
                """,
                user_id,
            )
            if result.endswith("0"):
                raise HTTPException(404, "User not found")
            await conn.execute("DELETE FROM mfa_challenges WHERE user_id = $1", user_id)
    return {"ok": True, "enabled": False}


@app.post("/api/auth/logout")
async def logout(request: Request, response: Response):
    await clear_session(request, response)
    return {"ok": True}


@app.get("/api/auth/me")
async def me(user: dict = Depends(get_current_user)):
    return user


# ---------------------------------------------------------------- admin

class CreateUserBody(BaseModel):
    username: str
    password: str = Field(max_length=256)
    display_name: str = ""


@app.get("/api/admin/users")
async def list_users(_: dict = Depends(require_admin)):
    async with db.pool().acquire() as conn:
        rows = await conn.fetch(
            "SELECT id, username, display_name, is_admin, totp_enabled, created_at FROM users ORDER BY id"
        )
    return [dict(r) for r in rows]


@app.post("/api/admin/users")
async def create_user(body: CreateUserBody, _: dict = Depends(require_admin)):
    validate_password_length(body.password)
    username = body.username.strip().lower()
    if not re.fullmatch(r"[a-z0-9_.-]{2,64}", username):
        raise HTTPException(400, "Username may contain letters, numbers, . _ -")
    async with db.pool().acquire() as conn:
        try:
            user_id = await conn.fetchval(
                "INSERT INTO users (username, password_hash, display_name) VALUES ($1, $2, $3) RETURNING id",
                username, hash_password(body.password), body.display_name.strip(),
            )
        except Exception as e:
            if "unique" in str(e).lower():
                raise HTTPException(409, "Username already taken")
            raise
    return {"ok": True, "id": user_id}


class ResetPasswordBody(BaseModel):
    password: str = Field(max_length=256)


@app.post("/api/admin/users/{user_id}/password")
async def reset_password(user_id: int, body: ResetPasswordBody,
                         admin: dict = Depends(require_admin)):
    validate_password_length(body.password)
    async with db.pool().acquire() as conn:
        result = await conn.execute(
            "UPDATE users SET password_hash = $1 WHERE id = $2",
            hash_password(body.password), user_id,
        )
    if result.endswith("0"):
        raise HTTPException(404, "User not found")
    async with db.pool().acquire() as conn:
        await conn.execute("DELETE FROM sessions WHERE user_id = $1", user_id)
    return {"ok": True}


@app.delete("/api/admin/users/{user_id}")
async def delete_user(user_id: int, admin: dict = Depends(require_admin)):
    if user_id == admin["id"]:
        raise HTTPException(400, "You cannot delete your own account")
    async with db.pool().acquire() as conn:
        result = await conn.execute("DELETE FROM users WHERE id = $1", user_id)
    if result.endswith("0"):
        raise HTTPException(404, "User not found")
    return {"ok": True}


class AdminRoleBody(BaseModel):
    is_admin: bool


@app.put("/api/admin/users/{user_id}/admin")
async def set_user_admin(user_id: int, body: AdminRoleBody,
                         admin: dict = Depends(require_admin)):
    if user_id == admin["id"]:
        raise HTTPException(400, "You cannot change your own admin role")
    async with db.pool().acquire() as conn:
        result = await conn.execute(
            "UPDATE users SET is_admin = $1 WHERE id = $2",
            bool(body.is_admin), user_id,
        )
    if result.endswith("0"):
        raise HTTPException(404, "User not found")
    return {"ok": True, "is_admin": bool(body.is_admin)}


# ---------------------------------------------------------------- state helpers

async def get_user_data(conn, user_id: int, namespace: str, default=None):
    row = await conn.fetchrow(
        "SELECT data FROM user_data WHERE user_id = $1 AND namespace = $2",
        user_id, namespace,
    )
    if row is None:
        return copy.deepcopy(default) if default is not None else None
    return json.loads(row["data"]) if isinstance(row["data"], (str, bytearray, memoryview)) else row["data"]


async def put_user_data(conn, user_id: int, namespace: str, data) -> None:
    await conn.execute(
        """
        INSERT INTO user_data (user_id, namespace, data, updated_at)
        VALUES ($1, $2, $3::jsonb, now())
        ON CONFLICT (user_id, namespace)
        DO UPDATE SET data = EXCLUDED.data, updated_at = now()
        """,
        user_id, namespace, json.dumps(data),
    )


DEFAULT_SETTINGS = {
    "providers": [],
    "activeProviderId": None,
    "prayerSignature": "\u2014 Bible Companion",
    "emailGreeting": "",
    "emailSubject": "Prayer List",
    "commentaryModel": None,
    "commentaryVerbosity": "normal",
}


def mask_settings(settings: dict) -> dict:
    """Never send provider API keys to the browser."""
    out = copy.deepcopy(settings)
    for p in out.get("providers", []):
        key = p.pop("apiKey", "") or ""
        p["hasKey"] = bool(key)
    return out


def merge_provider_keys(stored: dict | None, incoming: dict) -> dict:
    """Keep server-side API keys when the client did not supply a new one."""
    incoming = copy.deepcopy(incoming)
    stored_providers = {p.get("id"): p for p in (stored or {}).get("providers", [])}
    for p in incoming.get("providers", []):
        if not p.get("apiKey"):
            old = stored_providers.get(p.get("id")) or {}
            p["apiKey"] = old.get("apiKey", "")
    return incoming


@app.get("/api/state")
async def get_state(user: dict = Depends(get_current_user)):
    async with db.pool().acquire() as conn:
        settings = await get_user_data(conn, user["id"], "settings", DEFAULT_SETTINGS)
        ui = await get_user_data(conn, user["id"], "ui", {}) or {}
        notes = await get_user_data(conn, user["id"], "notes", {"content": ""})
        review = await get_user_data(conn, user["id"], "review", {})
        tab_rows = await conn.fetch(
            "SELECT tab_id, book, chapter FROM reading_tabs WHERE user_id = $1 ORDER BY position, tab_id",
            user["id"],
        )
        tabs_meta = await get_user_data(conn, user["id"], "tabs", {}) or {}
        prayer_rows = await conn.fetch(
            "SELECT tab_id, name, content, recipients, recipient_list FROM prayer_tabs WHERE user_id = $1 ORDER BY position, tab_id",
            user["id"],
        )
        prayer_meta = await get_user_data(conn, user["id"], "prayertabs", {}) or {}
    notes_blob = notes or {"content": ""}
    return {
        "settings": mask_settings(settings or DEFAULT_SETTINGS),
        "ui": ui,
        "notes": notes_blob.get("content", ""),
        "review": review or {},
        "tabs": {
            "tabs": [{"id": r["tab_id"], "book": r["book"], "chapter": r["chapter"]} for r in tab_rows],
            "activeTabId": tabs_meta.get("activeTabId"),
            "nextTabId": tabs_meta.get("nextTabId"),
        },
        "prayerTabs": {
            "tabs": [{"id": r["tab_id"], "name": r["name"], "content": r["content"],
                      "recipients": r["recipients"],
                      "recipientList": (json.loads(r["recipient_list"])
                                        if isinstance(r["recipient_list"], (str, bytearray, memoryview))
                                        else r["recipient_list"]) or []} for r in prayer_rows],
            "activePrayerTabId": prayer_meta.get("activePrayerTabId"),
            "nextPrayerTabId": prayer_meta.get("nextPrayerTabId"),
        },
    }


class SettingsBody(BaseModel):
    settings: dict


@app.put("/api/state/settings")
async def put_settings(body: SettingsBody, user: dict = Depends(get_current_user)):
    async with db.pool().acquire() as conn:
        stored = await get_user_data(conn, user["id"], "settings")
        merged = merge_provider_keys(stored, body.settings)
        await put_user_data(conn, user["id"], "settings", merged)
    return {"ok": True}


class UiBody(BaseModel):
    ui: dict


@app.put("/api/state/ui")
async def put_ui(body: UiBody, user: dict = Depends(get_current_user)):
    async with db.pool().acquire() as conn:
        current = await get_user_data(conn, user["id"], "ui", {}) or {}
        current.update(body.ui)  # partial updates
        await put_user_data(conn, user["id"], "ui", current)
    return {"ok": True}


class NotesBody(BaseModel):
    content: str


@app.put("/api/state/notes")
async def put_notes(body: NotesBody, user: dict = Depends(get_current_user)):
    async with db.pool().acquire() as conn:
        await put_user_data(conn, user["id"], "notes", {"content": body.content})
    return {"ok": True}


class ReviewBody(BaseModel):
    review: dict


@app.put("/api/state/review")
async def put_review(body: ReviewBody, user: dict = Depends(get_current_user)):
    async with db.pool().acquire() as conn:
        await put_user_data(conn, user["id"], "review", body.review)
    return {"ok": True}


class TabsBody(BaseModel):
    tabs: list = []
    activeTabId: int | None = None
    nextTabId: int | None = None


@app.put("/api/state/tabs")
async def put_tabs(body: TabsBody, user: dict = Depends(get_current_user)):
    async with db.pool().acquire() as conn:
        async with conn.transaction():
            await conn.execute("DELETE FROM reading_tabs WHERE user_id = $1", user["id"])
            for i, t in enumerate(body.tabs):
                await conn.execute(
                    "INSERT INTO reading_tabs (user_id, tab_id, book, chapter, position) VALUES ($1, $2, $3, $4, $5)",
                    user["id"], int(t["id"]), str(t.get("book", "")), int(t.get("chapter", 1)), i,
                )
            await put_user_data(conn, user["id"], "tabs",
                                {"activeTabId": body.activeTabId, "nextTabId": body.nextTabId})
    return {"ok": True}


class PrayerTab(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: int
    name: str = ""
    content: str = ""
    recipients: str = ""
    recipient_list: list = Field(default_factory=list, validation_alias="recipientList")


class PrayerTabsBody(BaseModel):
    tabs: list[PrayerTab] = []
    activePrayerTabId: int | None = None
    nextPrayerTabId: int | None = None


@app.put("/api/state/prayer-tabs")
async def put_prayer_tabs(body: PrayerTabsBody, user: dict = Depends(get_current_user)):
    async with db.pool().acquire() as conn:
        async with conn.transaction():
            await conn.execute("DELETE FROM prayer_tabs WHERE user_id = $1", user["id"])
            for i, t in enumerate(body.tabs):
                await conn.execute(
                    """
                    INSERT INTO prayer_tabs (user_id, tab_id, name, content, recipients, recipient_list, position, updated_at)
                    VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, now())
                    """,
                    user["id"], t.id, t.name, t.content, t.recipients,
                    json.dumps(t.recipient_list), i,
                )
            await put_user_data(conn, user["id"], "prayertabs",
                                {"activePrayerTabId": body.activePrayerTabId,
                                 "nextPrayerTabId": body.nextPrayerTabId})
    return {"ok": True}


# ---------------------------------------------------------------- legacy migration

@app.post("/api/migrate-legacy")
async def migrate_legacy(request: Request, user: dict = Depends(get_current_user)):
    """Import a browser localStorage dump (from the old client-side version).
    Only fills namespaces that are still empty so server data is never clobbered."""
    payload = await request.json()
    if not isinstance(payload, dict):
        raise HTTPException(400, "Expected an object")

    def parse(key):
        val = payload.get(key)
        if val is None:
            return None
        if isinstance(val, str):
            try:
                return json.loads(val)
            except json.JSONDecodeError:
                return val
        return val

    imported = []
    async with db.pool().acquire() as conn:
        async with conn.transaction():
            # settings (merge provider keys is unnecessary here; fresh import)
            legacy_settings = parse("bibleCompanion_settings")
            if legacy_settings:
                existing = await get_user_data(conn, user["id"], "settings")
                if not existing or not existing.get("providers"):
                    await put_user_data(conn, user["id"], "settings", legacy_settings)
                    imported.append("settings")

            # reading tabs
            legacy_tabs = parse("bibleCompanion_tabs")
            if isinstance(legacy_tabs, list) and legacy_tabs:
                existing = await conn.fetchval("SELECT count(*) FROM reading_tabs WHERE user_id = $1", user["id"])
                if existing == 0:
                    for i, t in enumerate(legacy_tabs):
                        await conn.execute(
                            "INSERT INTO reading_tabs (user_id, tab_id, book, chapter, position) VALUES ($1,$2,$3,$4,$5)",
                            user["id"], int(t["id"]), str(t.get("book", "")), int(t.get("chapter", 1)), i,
                        )
                    await put_user_data(conn, user["id"], "tabs", {
                        "activeTabId": parse("bibleCompanion_activeTabId"),
                        "nextTabId": parse("bibleCompanion_nextTabId"),
                    })
                    imported.append("tabs")

            # prayer tabs (including the very old single-blob key)
            legacy_prayers = parse("bibleCompanion_prayerTabs")
            if not isinstance(legacy_prayers, list) or not legacy_prayers:
                old_blob = payload.get("bibleCompanion_prayerCompanion")
                if isinstance(old_blob, str) and old_blob.strip():
                    legacy_prayers = [{"id": 1, "name": "General", "content": old_blob, "recipients": ""}]
            if isinstance(legacy_prayers, list) and legacy_prayers:
                existing = await conn.fetchval("SELECT count(*) FROM prayer_tabs WHERE user_id = $1", user["id"])
                if existing == 0:
                    for i, t in enumerate(legacy_prayers):
                        await conn.execute(
                            """
                            INSERT INTO prayer_tabs (user_id, tab_id, name, content, recipients, position, updated_at)
                            VALUES ($1,$2,$3,$4,$5,$6, now())
                            """,
                            user["id"], int(t["id"]), str(t.get("name", "General")),
                            str(t.get("content", "")), str(t.get("recipients", "")), i,
                        )
                    await put_user_data(conn, user["id"], "prayertabs", {
                        "activePrayerTabId": parse("bibleCompanion_activePrayerTabId"),
                        "nextPrayerTabId": parse("bibleCompanion_nextPrayerTabId"),
                    })
                    imported.append("prayerTabs")

            # notes
            legacy_notes = payload.get("bibleCompanion_notes")
            if isinstance(legacy_notes, str) and legacy_notes.strip():
                existing = await get_user_data(conn, user["id"], "notes")
                if not existing or not (existing.get("content") or "").strip():
                    await put_user_data(conn, user["id"], "notes", {"content": legacy_notes})
                    imported.append("notes")

            # review state
            legacy_review = parse("bibleCompanion_reviewState")
            if isinstance(legacy_review, dict) and legacy_review.get("questions"):
                existing = await get_user_data(conn, user["id"], "review")
                if not existing or not existing.get("questions"):
                    await put_user_data(conn, user["id"], "review", legacy_review)
                    imported.append("review")

            # ui prefs
            ui = {}
            for src, dst in [("bibleCompanion_theme", "theme"),
                             ("bibleCompanion_splitter", "splitter"),
                             ("bibleCompanion_aiCollapsed", "aiCollapsed"),
                             ("bibleCompanion_bibleCollapsed", "bibleCollapsed")]:
                val = payload.get(src)
                if val is not None:
                    ui[dst] = val
            if ui:
                existing = await get_user_data(conn, user["id"], "ui", {}) or {}
                for k, v in ui.items():
                    existing.setdefault(k, v)
                await put_user_data(conn, user["id"], "ui", existing)
                imported.append("ui")

    return {"ok": True, "imported": imported}


# ---------------------------------------------------------------- AI proxy

def normalize_endpoint(url: str) -> str:
    url = (url or "").strip().rstrip("/")
    if not url:
        return ""
    if not re.match(r"^https?://", url, re.I):
        url = "https://" + url
    url = re.sub(r"/(chat/)?completions$", "", url, flags=re.I)
    if not re.search(r"/v\d+$", url):
        url += "/v1"
    return url


async def _resolve_provider(user_id: int, provider_id: str | None):
    async with db.pool().acquire() as conn:
        settings = await get_user_data(conn, user_id, "settings", DEFAULT_SETTINGS) or DEFAULT_SETTINGS
    providers = settings.get("providers", [])
    if not providers:
        raise HTTPException(400, "No AI providers configured. Open Settings to add one.")
    provider = None
    if provider_id:
        provider = next((p for p in providers if p.get("id") == provider_id), None)
        if provider is None:
            raise HTTPException(400, f"Unknown provider: {provider_id}")
    if provider is None:
        active = settings.get("activeProviderId")
        provider = next((p for p in providers if p.get("id") == active), providers[0])
    endpoint = normalize_endpoint(provider.get("endpoint", ""))
    if not endpoint:
        raise HTTPException(400, "Provider has no endpoint configured")
    return provider, endpoint


@app.post("/api/ai/chat")
async def ai_chat(request: Request, user: dict = Depends(get_current_user)):
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(400, "Expected a JSON object")
    provider_id = body.pop("providerId", None)
    provider, endpoint = await _resolve_provider(user["id"], provider_id)
    url = endpoint + "/chat/completions"
    headers = {"Content-Type": "application/json"}
    if provider.get("apiKey"):
        headers["Authorization"] = f"Bearer {provider['apiKey']}"

    if not body.get("stream"):
        async with httpx.AsyncClient(timeout=300) as client:
            resp = await client.post(url, json=body, headers=headers)
        return Response(content=resp.content, status_code=resp.status_code,
                        media_type=resp.headers.get("content-type", "application/json"))

    # Streaming: open the upstream connection first so an error status can be
    # passed through to the browser (its SSE parser expects real event data).
    client = httpx.AsyncClient(timeout=httpx.Timeout(300, connect=15))
    req = client.build_request("POST", url, json=body, headers=headers)
    resp = await client.send(req, stream=True)
    if resp.status_code != 200:
        text = (await resp.aread()).decode(errors="replace")
        await resp.aclose()
        await client.aclose()
        return Response(content=text, status_code=resp.status_code,
                        media_type="application/json")

    async def stream():
        try:
            async for chunk in resp.aiter_bytes():
                yield chunk
        finally:
            await resp.aclose()
            await client.aclose()

    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


async def _fetch_models(endpoint: str, api_key: str) -> list | None:
    headers = {"Accept": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            resp = await client.get(endpoint + "/models", headers=headers)
        if resp.status_code != 200:
            return None
        data = resp.json()
        if isinstance(data.get("data"), list):
            return [m["id"] if isinstance(m, dict) else m for m in data["data"] if m]
        return None
    except (httpx.HTTPError, ValueError, KeyError):
        return None


@app.get("/api/ai/models")
async def ai_models(refresh: int = 0, user: dict = Depends(get_current_user)):
    async with db.pool().acquire() as conn:
        settings = await get_user_data(conn, user["id"], "settings", DEFAULT_SETTINGS) or DEFAULT_SETTINGS
    providers = settings.get("providers", [])
    results = []
    async with db.pool().acquire() as conn:
        for p in providers:
            endpoint = normalize_endpoint(p.get("endpoint", ""))
            if not endpoint:
                continue
            models = None
            if refresh:
                models = await _fetch_models(endpoint, p.get("apiKey", ""))
                if models is not None:
                    await conn.execute(
                        """
                        INSERT INTO model_cache (user_id, endpoint, models, fetched_at)
                        VALUES ($1, $2, $3::jsonb, now())
                        ON CONFLICT (user_id, endpoint) DO UPDATE
                        SET models = EXCLUDED.models, fetched_at = now()
                        """,
                        user["id"], endpoint, json.dumps(models),
                    )
            if models is None:
                row = await conn.fetchrow(
                    "SELECT models FROM model_cache WHERE user_id = $1 AND endpoint = $2",
                    user["id"], endpoint,
                )
                if row is not None:
                    models = json.loads(row["models"]) if isinstance(row["models"], (str, bytearray, memoryview)) else row["models"]
            results.append({"providerId": p.get("id"), "providerName": p.get("name", ""),
                            "models": models or []})
    return results


@app.post("/api/ai/test")
async def ai_test(request: Request, user: dict = Depends(get_current_user)):
    """Validate a stored provider by listing its models (server-side)."""
    body = await request.json()
    provider_id = (body or {}).get("providerId")
    provider, endpoint = await _resolve_provider(user["id"], provider_id)
    models = await _fetch_models(endpoint, provider.get("apiKey", ""))
    if models is None:
        return {"ok": False}
    return {"ok": True, "count": len(models)}
