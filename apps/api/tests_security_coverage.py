"""White-box tests for encryption, sign-in and start-up checks: core/crypto.py (missing key, legacy plain rows),
encrypt_existing.py (the one-off script, run against the Postgres in DATABASE_URL), core/auth.py's Supabase call
and token cache limit, and main.py's refusal to run mock sign-in next to real Supabase auth. Supabase is faked.
Run: python tests_security_coverage.py
"""
import asyncio
import os
import runpy
import uuid
from pathlib import Path

import httpx
import psycopg
import pytest
from dotenv import load_dotenv

load_dotenv()

from fastapi import HTTPException  # noqa: E402
from fastapi.security import HTTPAuthorizationCredentials  # noqa: E402

import core.auth as auth  # noqa: E402
from core import db  # noqa: E402
import core.crypto as core_crypto  # noqa: E402

HERE = Path(__file__).resolve().parent


@pytest.fixture(scope="module", autouse=True)
def close_pool():
    yield
    db.pool.close()  # encrypt_existing.py opened it; an open pool delays the exit by its worker timeouts


def cred(token):
    return HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)


# ---------------------------------------------------------------------------- crypto


def test_encrypt_round_trip_and_plain_legacy_rows():
    module = core_crypto
    module.fernet.cache_clear()
    secret = module.encrypt("Patient books an appointment")
    assert secret.startswith(module.PREFIX) and "Patient" not in secret
    assert module.decrypt(secret) == "Patient books an appointment"
    assert module.encrypt(None) is None
    assert module.decrypt("saved before encryption") == "saved before encryption"


def test_missing_key_fails_loudly(monkeypatch):
    module = core_crypto
    monkeypatch.delenv("DATA_ENCRYPTION_KEY")
    module.fernet.cache_clear()
    try:
        with pytest.raises(RuntimeError, match="DATA_ENCRYPTION_KEY is not set"):
            module.encrypt("x")
    finally:
        monkeypatch.undo()
        module.fernet.cache_clear()
    assert module.encrypt("x").startswith(module.PREFIX)


def test_encrypt_existing_script_encrypts_plain_rows_only():
    """Covers a table with an id column (projects) and one keyed by (project_id, kind) with no id (design_sections),
    which used to stop the script before the later tables were reached."""
    owner = f"dev:encx-{uuid.uuid4().hex[:8]}@example.com"
    pid, already = f"pr_{uuid.uuid4().hex}", core_crypto.encrypt("Already secret")
    url = os.environ["DATABASE_URL"]
    with psycopg.connect(url, prepare_threshold=None) as c:
        c.execute("INSERT INTO projects(id, owner_id, name, client_name, created_at, updated_at) "
                  "VALUES (%s,%s,%s,%s,now(),now())", (pid, owner, "Plain project", already))
        c.execute("INSERT INTO design_sections(project_id, kind, section_content, status, requirement_hash, version, "
                  "updated_at) VALUES (%s,'goals','Plain section','draft','h',1,now())", (pid,))
    try:
        runpy.run_path(str(HERE / "encrypt_existing.py"), run_name="__main__")
        with psycopg.connect(url, prepare_threshold=None) as c:
            name, client = c.execute("SELECT name, client_name FROM projects WHERE id=%s", (pid,)).fetchone()
            (section,) = c.execute("SELECT section_content FROM design_sections WHERE project_id=%s", (pid,)).fetchone()
        assert name.startswith(core_crypto.PREFIX) and core_crypto.decrypt(name) == "Plain project"
        assert client == already  # an encrypted value is not encrypted twice
        assert section.startswith(core_crypto.PREFIX) and core_crypto.decrypt(section) == "Plain section"
    finally:
        with psycopg.connect(url, prepare_threshold=None) as c:
            c.execute("DELETE FROM projects WHERE id=%s", (pid,))


# ---------------------------------------------------------------------------- core/auth.py


class FakeResponse:
    def __init__(self, status, data=None):
        self.status_code, self.data = status, data

    def json(self):
        return self.data


def test_supabase_user_without_configuration_is_no_user(monkeypatch):
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    assert auth.supabase_user("token") is None


def test_supabase_user_asks_supabase_auth(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "anon")
    seen = []

    def fake_get(url, headers, timeout):
        seen.append((url, headers))
        if headers["Authorization"] == "Bearer down":
            raise httpx.ConnectError("unreachable")
        return FakeResponse(200, {"id": "u1"}) if headers["Authorization"] == "Bearer good" else FakeResponse(401)

    monkeypatch.setattr(auth.httpx, "get", fake_get)
    assert auth.supabase_user("good") == {"id": "u1"}
    assert auth.supabase_user("expired") is None
    assert auth.supabase_user("down") is None
    assert seen[0] == ("https://example.supabase.co/auth/v1/user", {"apikey": "anon", "Authorization": "Bearer good"})


def test_mock_token_without_email_is_checked_like_a_real_token(monkeypatch):
    monkeypatch.setenv("DEV_AUTH_BYPASS", "true")
    monkeypatch.setattr(auth, "supabase_user", lambda token: None)
    assert auth.get_current_user(cred("mock-token:dev@example.com")).id == "dev:dev@example.com"
    with pytest.raises(HTTPException) as error:
        auth.get_current_user(cred("mock-token:   "))
    assert error.value.status_code == 401


def test_token_cache_is_emptied_when_it_grows_too_large(monkeypatch):
    monkeypatch.setattr(auth, "_verified", {f"old{i}": (auth.User("x", "x@y"), 0) for i in range(1001)})
    monkeypatch.setattr(auth, "supabase_user", lambda token: {"id": "u2"})  # no email from Supabase
    monkeypatch.setattr(auth.db, "get_user", lambda email, user_id: None)
    user = auth.get_current_user(cred("fresh"))
    assert (user.id, user.email, user.is_admin) == ("u2", "", False)
    assert list(auth._verified) == ["fresh"]


# ---------------------------------------------------------------------------- main.py start-up


def test_app_refuses_to_start_with_mock_auth_and_supabase(monkeypatch):
    from main import app, lifespan
    monkeypatch.setenv("DEV_AUTH_BYPASS", "TRUE")
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")

    async def start():
        async with lifespan(app):
            pass

    with pytest.raises(RuntimeError, match="DEV_AUTH_BYPASS=true is for local development only"):
        asyncio.run(start())


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
