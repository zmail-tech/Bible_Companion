"""Auth: pbkdf2 password hashing, session tokens, current-user dependency.

Standard library only for hashing (pbkdf2-hmac-sha256) so the image stays small.
Session tokens are random 256-bit values stored hashed in the sessions table;
the browser holds one in an HttpOnly cookie.
"""

import hashlib
import hmac
import os
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import Depends, HTTPException, Request, Response

from db import pool
from mfa import mfa_available

SESSION_COOKIE = "bc_session"
SESSION_TTL = timedelta(days=30)
_PBKDF2_ROUNDS = 310_000  # OWASP 2023 guidance for SHA-256


# --- passwords ---

def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, _PBKDF2_ROUNDS)
    return f"pbkdf2_sha256${_PBKDF2_ROUNDS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, rounds, salt_hex, digest_hex = stored.split("$")
        if algo != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac(
            "sha256", password.encode(), bytes.fromhex(salt_hex), int(rounds)
        )
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, AttributeError):
        return False


# --- sessions ---

def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def create_session(response: Response, user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    expires = datetime.now(timezone.utc) + SESSION_TTL
    async with pool().acquire() as conn:
        await conn.execute(
            "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)",
            _hash_token(token), user_id, expires,
        )
        # opportunistic cleanup of expired sessions
        await conn.execute("DELETE FROM sessions WHERE expires_at < now()")
    response.set_cookie(
        SESSION_COOKIE, token,
        max_age=int(SESSION_TTL.total_seconds()),
        httponly=True, samesite="lax", path="/",
    )
    return token


async def clear_session(request: Request, response: Response) -> None:
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        async with pool().acquire() as conn:
            await conn.execute("DELETE FROM sessions WHERE token_hash = $1", _hash_token(token))
    response.delete_cookie(SESSION_COOKIE, path="/")


async def get_current_user(request: Request) -> dict:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise HTTPException(status_code=401, detail="Not signed in")
    async with pool().acquire() as conn:
        row = await conn.fetchrow(
            """
            SELECT u.id, u.username, u.display_name, u.is_admin, u.totp_enabled
            FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = $1 AND s.expires_at > now()
            """,
            _hash_token(token),
        )
    if not row:
        raise HTTPException(status_code=401, detail="Session expired")
    return {"id": row["id"], "username": row["username"],
            "display_name": row["display_name"], "is_admin": row["is_admin"],
            "mfa_available": mfa_available(), "mfa_enabled": bool(row["totp_enabled"])}


async def require_admin(user: dict = Depends(get_current_user)) -> dict:
    if not user["is_admin"]:
        raise HTTPException(status_code=403, detail="Admin required")
    return user
