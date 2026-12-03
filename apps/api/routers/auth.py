"""Forgot password and reset password.

Accounts live in Supabase Auth; these two routes sit in front of it so that the server, not only the web app,
decides what is allowed:

- POST /auth/forgot-password  sends the reset email through Supabase. It always answers 202 with the same message,
  whether or not the address has an account (no account enumeration), limits requests per address and per client,
  and only lets the email link point back at one of this app's own origins (CORS_ORIGINS).
- POST /auth/reset-password   takes the short-lived recovery token from the emailed link plus the new password,
  checks the password against the same rules the sign-up form shows, sets it in Supabase, then signs the account
  out everywhere so any old session (including a stolen one) stops working.

Neither route needs a logged-in user: the recovery token is the proof of ownership.
"""

import logging
import os
import re
import threading
from collections import defaultdict, deque
from time import monotonic

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from core import auth as core_auth

router = APIRouter(tags=["auth"])
logger = logging.getLogger("sddg.api.auth")

GENERIC_SENT = "If an account exists for that email, we sent a link to reset the password. It is valid for 1 hour."
EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")

# Same rules as apps/web/src/features/auth/password.ts (the live checklist on the sign-up and reset forms).
PASSWORD_RULES = [
    ("At least 8 characters", lambda p: len(p) >= 8),
    ("An uppercase and a lowercase letter", lambda p: bool(re.search(r"[A-Z]", p)) and bool(re.search(r"[a-z]", p))),
    ("At least 2 numbers", lambda p: len(re.findall(r"\d", p)) >= 2),
    ("At least 1 symbol, such as ! @ # ?", lambda p: bool(re.search(r"[^A-Za-z0-9\s]", p))),
]
MAX_PASSWORD_LENGTH = 72  # bcrypt (Supabase Auth) ignores everything past 72 bytes

# Rate limits (per API process). Supabase has its own email limits on top of these.
WINDOW_SECONDS = 15 * 60
MAX_PER_EMAIL = 3
MAX_PER_CLIENT = 10
_hits: dict[str, deque] = defaultdict(deque)
_lock = threading.Lock()


class ForgotPasswordRequest(BaseModel):
    email: str = Field(max_length=320)
    redirect_to: str | None = Field(default=None, max_length=2000)


class ResetPasswordRequest(BaseModel):
    access_token: str = Field(min_length=1, max_length=8000)
    password: str = Field(max_length=1000)


def password_problems(password: str) -> list[str]:
    """The rules this password breaks, in the order the form lists them; empty when it is acceptable."""
    problems = [label for label, ok in PASSWORD_RULES if not ok(password)]
    if len(password.encode()) > MAX_PASSWORD_LENGTH:
        problems.append(f"At most {MAX_PASSWORD_LENGTH} characters")
    return problems


def _allow(key: str, limit: int) -> bool:
    """Sliding-window counter; True when this hit is within the limit (and records it)."""
    now = monotonic()
    with _lock:
        q = _hits[key]
        while q and q[0] <= now - WINDOW_SECONDS:
            q.popleft()
        if len(q) >= limit:
            return False
        q.append(now)
        if len(_hits) > 10_000:  # bound memory: drop keys whose window is empty
            for k in [k for k, v in _hits.items() if not v]:
                del _hits[k]
        return True


def _origins() -> list[str]:
    return [o.strip().rstrip("/") for o in os.getenv("CORS_ORIGINS", "http://localhost:5173").split(",") if o.strip()]


def safe_redirect(redirect_to: str | None) -> str:
    """The reset page on one of this app's own origins. A link pointing anywhere else would hand the recovery
    token to that site, so anything not on the allowlist is replaced by the first origin's reset page."""
    origins = _origins()
    default = f"{origins[0]}/reset-password" if origins else "/reset-password"
    if not redirect_to:
        return default
    for origin in origins:
        if redirect_to == f"{origin}/reset-password" or redirect_to.startswith(f"{origin}/reset-password?"):
            return redirect_to
    return default


def _supabase():
    url, key = os.getenv("SUPABASE_URL"), os.getenv("SUPABASE_PUBLISHABLE_KEY")
    return (url.rstrip("/"), key) if url and key else (None, None)


def _client_key(request: Request) -> str:
    # Render and Vercel put the caller's address first in X-Forwarded-For.
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    return forwarded or (request.client.host if request.client else "unknown")


@router.post("/auth/forgot-password", status_code=202)
def forgot_password(payload: ForgotPasswordRequest, request: Request):
    email = payload.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(422, "Enter a valid email address.")
    if not _allow(f"client:{_client_key(request)}", MAX_PER_CLIENT):
        raise HTTPException(429, "Too many reset requests. Wait a few minutes, then try again.")
    # Over the per-address limit: answer exactly as if the email were sent, so the limit reveals nothing.
    if not _allow(f"email:{email}", MAX_PER_EMAIL):
        return {"detail": GENERIC_SENT}

    url, key = _supabase()
    if not url:
        logger.warning("forgot_password: Supabase Auth is not configured; no email sent")
        return {"detail": GENERIC_SENT}
    try:
        r = httpx.post(
            f"{url}/auth/v1/recover",
            params={"redirect_to": safe_redirect(payload.redirect_to)},
            headers={"apikey": key, "Content-Type": "application/json"},
            json={"email": email},
            timeout=15,
        )
    except httpx.HTTPError:
        logger.warning("forgot_password: Supabase Auth unreachable")
        raise HTTPException(503, "The account service is unreachable. Try again in a minute.")
    if r.status_code == 429:
        raise HTTPException(429, "Too many reset requests. Wait a few minutes, then try again.")
    if r.status_code >= 500:
        logger.warning("forgot_password: Supabase Auth answered %s", r.status_code)
        raise HTTPException(503, "The account service is unreachable. Try again in a minute.")
    # 4xx other than 429 (unknown address on some Supabase versions, etc.): same answer as success.
    return {"detail": GENERIC_SENT}


@router.post("/auth/reset-password")
def reset_password(payload: ResetPasswordRequest):
    problems = password_problems(payload.password)
    if problems:
        raise HTTPException(422, "Your new password does not meet these rules: " + "; ".join(problems) + ".")
    url, key = _supabase()
    if not url:
        raise HTTPException(503, "Password reset needs Supabase Auth, which is not configured on this server.")

    # The recovery link signs the user in with a short-lived token; confirm it is valid and whose it is.
    user = core_auth.supabase_user(payload.access_token)
    if not user:
        raise HTTPException(400, "This reset link has expired or was already used. Request a new one.")

    headers = {"apikey": key, "Authorization": f"Bearer {payload.access_token}", "Content-Type": "application/json"}
    try:
        r = httpx.put(f"{url}/auth/v1/user", headers=headers, json={"password": payload.password}, timeout=15)
    except httpx.HTTPError:
        raise HTTPException(503, "The account service is unreachable. Try again in a minute.")
    if r.status_code != 200:
        code = ""
        try:
            code = (r.json() or {}).get("error_code") or (r.json() or {}).get("code") or ""
        except ValueError:
            pass
        if code == "same_password":
            raise HTTPException(422, "Choose a password you have not used for this account before.")
        if code == "weak_password":
            raise HTTPException(422, "This password is too weak or has appeared in a data breach. Choose another.")
        if r.status_code in (401, 403):
            raise HTTPException(400, "This reset link has expired or was already used. Request a new one.")
        if r.status_code == 429:
            raise HTTPException(429, "Too many attempts. Wait a few minutes, then try again.")
        logger.warning("reset_password: Supabase Auth answered %s", r.status_code)
        raise HTTPException(502, "Could not change the password. Try again.")

    # Sign the account out everywhere: sessions from before the reset (maybe the reason for it) stop working.
    try:
        httpx.post(f"{url}/auth/v1/logout", params={"scope": "global"}, headers=headers, timeout=10)
    except httpx.HTTPError:
        logger.warning("reset_password: global sign-out failed; old sessions end when their tokens expire")
    core_auth.forget_user(user["id"])
    return {"detail": "Your password has been changed. Log in with the new password."}
