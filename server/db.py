"""Postgres connection pool and schema bootstrap."""

import json
import os
import asyncpg

_pool: asyncpg.Pool | None = None

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id            SERIAL PRIMARY KEY,
    username      TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    display_name  TEXT NOT NULL DEFAULT '',
    is_admin      BOOLEAN NOT NULL DEFAULT FALSE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);

-- Per-user JSON blobs: settings, ui, notes, review
CREATE TABLE IF NOT EXISTS user_data (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    namespace  TEXT NOT NULL,
    data       JSONB NOT NULL DEFAULT '{}',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, namespace)
);

-- Reading tabs (book/chapter open in the app)
CREATE TABLE IF NOT EXISTS reading_tabs (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tab_id  INTEGER NOT NULL,
    book    TEXT NOT NULL,
    chapter INTEGER NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, tab_id)
);

-- Prayer tabs (the collaboration primitive: named prayer lists with content)
CREATE TABLE IF NOT EXISTS prayer_tabs (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tab_id     INTEGER NOT NULL,
    name       TEXT NOT NULL DEFAULT '',
    content    TEXT NOT NULL DEFAULT '',
    recipients TEXT NOT NULL DEFAULT '',
    position   INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, tab_id)
);

-- Idempotent migrations (SCHEMA runs on every boot)
ALTER TABLE prayer_tabs ADD COLUMN IF NOT EXISTS recipient_list JSONB NOT NULL DEFAULT '[]';

-- TOTP secrets are encrypted at rest. The pending secret is kept separate so
-- enrollment can be replaced without disabling an already-active setup.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret_encrypted TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending_encrypted TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS backup_codes JSONB NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS mfa_challenges (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS mfa_challenges_user_idx ON mfa_challenges(user_id);

-- Server-side cache of provider model lists
CREATE TABLE IF NOT EXISTS model_cache (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint   TEXT NOT NULL,
    models     JSONB NOT NULL DEFAULT '[]',
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, endpoint)
);

CREATE TABLE IF NOT EXISTS app_settings (
    key   TEXT PRIMARY KEY,
    value JSONB NOT NULL
);
"""


async def init_pool() -> asyncpg.Pool:
    global _pool
    dsn = os.environ.get(
        "DATABASE_URL",
        "postgresql://bible:bible@db:5432/bible",
    )
    _pool = await asyncpg.create_pool(dsn, min_size=1, max_size=10)
    async with _pool.acquire() as conn:
        await conn.execute(SCHEMA)
    return _pool


def pool() -> asyncpg.Pool:
    if _pool is None:
        raise RuntimeError("database pool not initialized")
    return _pool


async def get_app_setting(conn, key: str, default=None):
    """Read a global app setting (JSONB-decoded). Returns default if unset."""
    row = await conn.fetchrow("SELECT value FROM app_settings WHERE key = $1", key)
    if row is None:
        return default
    value = row["value"]
    return json.loads(value) if isinstance(value, (str, bytearray)) else value


async def set_app_setting(conn, key: str, value) -> None:
    """Write a global app setting (value is JSON-encoded)."""
    await conn.execute(
        """
        INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
        """,
        key,
        json.dumps(value),
    )


async def seed_app_setting(conn, key: str, value) -> None:
    """Seed a setting only if it does not exist yet (env-var defaults)."""
    await conn.execute(
        """
        INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb)
        ON CONFLICT (key) DO NOTHING
        """,
        key,
        json.dumps(value),
    )
