"""Forgot password / reset password (routers/auth.py). Needs no database or Supabase: httpx is faked.
Run: python tests_auth_reset.py
"""
import os
os.environ.setdefault("DATABASE_URL", "postgresql://unused")
os.environ["CORS_ORIGINS"] = "https://app.example.com,http://localhost:5173"
os.environ["SUPABASE_URL"] = "https://sb.example.com"
os.environ["SUPABASE_PUBLISHABLE_KEY"] = "pk"
from fastapi import FastAPI
from fastapi.testclient import TestClient
import routers.auth as ra

app = FastAPI(); app.include_router(ra.router, prefix="/api/v1")
c = TestClient(app)


class R:
    def __init__(self, status, body=None): self.status_code, self._b = status, body or {}
    def json(self): return self._b


calls = []
def fake(method, status=200, body=None, raise_=None):
    def f(url, **kw):
        calls.append((method, url, kw))
        if raise_: raise raise_
        return R(status, body)
    return f

# --- password rules match the sign-up checklist
assert ra.password_problems("Abcdef12!") == []
assert ra.password_problems("abc") == ["At least 8 characters", "An uppercase and a lowercase letter", "At least 2 numbers",
                                      "At least 1 symbol, such as ! @ # ?"]
assert "At most 72 characters" in ra.password_problems("Aa11!" + "x" * 80)

# --- redirect allowlist
assert ra.safe_redirect(None) == "https://app.example.com/reset-password"
assert ra.safe_redirect("http://localhost:5173/reset-password") == "http://localhost:5173/reset-password"
assert ra.safe_redirect("https://evil.example/reset-password") == "https://app.example.com/reset-password"
assert ra.safe_redirect("https://app.example.com.evil.io/reset-password") == "https://app.example.com/reset-password"

# --- forgot password: generic answer, Supabase called with the safe redirect
ra.httpx.post = fake("post")
r = c.post("/api/v1/auth/forgot-password", json={"email": " Me@Example.com ", "redirect_to": "https://evil.example/x"})
assert r.status_code == 202 and r.json()["detail"] == ra.GENERIC_SENT, r.text
m, url, kw = calls[-1]
assert url == "https://sb.example.com/auth/v1/recover" and kw["json"] == {"email": "me@example.com"}
assert kw["params"]["redirect_to"] == "https://app.example.com/reset-password"
assert c.post("/api/v1/auth/forgot-password", json={"email": "nope"}).status_code == 422
# unknown address / 4xx from Supabase: same answer
ra.httpx.post = fake("post", 400, {"msg": "user not found"})
assert c.post("/api/v1/auth/forgot-password", json={"email": "x@example.com"}).json()["detail"] == ra.GENERIC_SENT
# per-email limit: still 202, but Supabase is not called again
ra._hits.clear(); calls.clear(); ra.httpx.post = fake("post")
for _ in range(5):
    assert c.post("/api/v1/auth/forgot-password", json={"email": "same@example.com"}).status_code == 202
assert len(calls) == ra.MAX_PER_EMAIL, calls
# per-client limit: 429
ra._hits.clear()
codes = [c.post("/api/v1/auth/forgot-password", json={"email": f"u{i}@example.com"}).status_code for i in range(12)]
assert codes.count(429) == 12 - ra.MAX_PER_CLIENT, codes
ra._hits.clear()
ra.httpx.post = fake("post", 429)
assert c.post("/api/v1/auth/forgot-password", json={"email": "a@example.com"}).status_code == 429
ra._hits.clear()
ra.httpx.post = fake("post", raise_=ra.httpx.ConnectError("down"))
assert c.post("/api/v1/auth/forgot-password", json={"email": "a@example.com"}).status_code == 503

# --- reset password
ra._hits.clear(); calls.clear()
forgotten = []
ra.core_auth.forget_user = forgotten.append
ra.core_auth.supabase_user = lambda t: {"id": "u1", "email": "a@b.c"} if t == "recovery" else None
ra.httpx.put = fake("put")
ra.httpx.post = fake("post")
assert c.post("/api/v1/auth/reset-password", json={"access_token": "recovery", "password": "weak"}).status_code == 422
assert calls == []  # rules are checked before Supabase is asked
r = c.post("/api/v1/auth/reset-password", json={"access_token": "expired", "password": "Abcdef12!"})
assert r.status_code == 400 and "expired" in r.json()["detail"]
r = c.post("/api/v1/auth/reset-password", json={"access_token": "recovery", "password": "Abcdef12!"})
assert r.status_code == 200, r.text
assert calls[0][0] == "put" and calls[0][2]["json"] == {"password": "Abcdef12!"}
assert calls[0][2]["headers"]["Authorization"] == "Bearer recovery"
assert calls[1][0] == "post" and calls[1][1].endswith("/auth/v1/logout") and calls[1][2]["params"] == {"scope": "global"}
assert forgotten == ["u1"]
ra.httpx.put = fake("put", 422, {"error_code": "same_password"})
assert "not used" in c.post("/api/v1/auth/reset-password", json={"access_token": "recovery", "password": "Abcdef12!"}).json()["detail"]
ra.httpx.put = fake("put", 422, {"error_code": "weak_password"})
assert "weak" in c.post("/api/v1/auth/reset-password", json={"access_token": "recovery", "password": "Abcdef12!"}).json()["detail"]
ra.httpx.put = fake("put", 500)
assert c.post("/api/v1/auth/reset-password", json={"access_token": "recovery", "password": "Abcdef12!"}).status_code == 502
del os.environ["SUPABASE_URL"]
assert c.post("/api/v1/auth/reset-password", json={"access_token": "recovery", "password": "Abcdef12!"}).status_code == 503
assert c.post("/api/v1/auth/forgot-password", json={"email": "b@example.com"}).status_code == 202
print("forgot/reset password tests passed")

# --- branches the cases above do not reach
os.environ["SUPABASE_URL"] = "https://sb.example.com"
ra._hits.clear()
ra.httpx.post = fake("post", 502)
assert c.post("/api/v1/auth/forgot-password", json={"email": "c@example.com"}).status_code == 503
ok = {"access_token": "recovery", "password": "Abcdef12!"}
ra.httpx.put = fake("put")
ra.httpx.post = fake("post", raise_=ra.httpx.ConnectError("down"))  # global sign-out fails: the password is still changed
assert c.post("/api/v1/auth/reset-password", json=ok).status_code == 200
ra.httpx.put = fake("put", raise_=ra.httpx.ConnectError("down"))
assert c.post("/api/v1/auth/reset-password", json=ok).status_code == 503
class NotJson(R):
    def json(self): raise ValueError("not json")
ra.httpx.put = lambda url, **kw: NotJson(401)
assert c.post("/api/v1/auth/reset-password", json=ok).status_code == 400
ra.httpx.put = fake("put", 429)
assert c.post("/api/v1/auth/reset-password", json=ok).status_code == 429
# sliding window: an expired hit is dropped; empty keys are pruned once the table passes 10 000 keys
ra._hits.clear()
ra._hits["old"].append(ra.monotonic() - ra.WINDOW_SECONDS - 1)
assert ra._allow("old", 1) and len(ra._hits["old"]) == 1
for i in range(10_001):
    ra._hits[f"k{i}"]
assert ra._allow("new", 1) and set(ra._hits) == {"old", "new"}
print("reset password edge cases passed")
