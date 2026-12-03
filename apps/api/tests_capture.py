"""Document text preview and live transcription (routers/capture.py). No database, AI service or Supabase:
the database calls and httpx are faked. Run: python tests_capture.py
"""
import io
import os
os.environ.setdefault("DATABASE_URL", "postgresql://unused")
from docx import Document
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from core.auth import User, get_current_user
import routers.capture as cap

app = FastAPI(); app.include_router(cap.router, prefix="/api/v1")
app.dependency_overrides[get_current_user] = lambda: User("u1", "a@b.c")
c = TestClient(app)

roles = {"p1": "edit", "p2": "view"}
def require_project(pid, user, need="view"):
    if pid not in roles: raise HTTPException(404, "Not found")
    if need == "edit" and roles[pid] != "edit": raise HTTPException(403, "Not permitted")
    return {"id": pid, "name": "P"}
cap.require_project = require_project
pages_used = {"total_pages": 0, "document_count": 0}
cap.db.project_document_totals = lambda pid: pages_used
consents = {"u1": {"policy_version": cap.POLICY_VERSION}}
cap.db.consent = lambda uid: consents.get(uid)

def docx_bytes(*lines):
    d = Document()
    for l in lines: d.add_paragraph(l)
    b = io.BytesIO(); d.save(b); return b.getvalue()

DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
# --- extract-text: returns the text, stores nothing
r = c.post("/api/v1/projects/p1/documents/extract-text",
           files={"file": ("srs.docx", docx_bytes("FR1: The clerk shall add a book.", "FR2: Members can search."), DOCX)})
assert r.status_code == 200, r.text
body = r.json()
assert body["filename"] == "srs.docx" and "FR1: The clerk shall add a book." in body["text"] and "FR2" in body["text"]
assert body["page_count"] >= 1
assert c.post("/api/v1/projects/p2/documents/extract-text", files={"file": ("a.docx", docx_bytes("x"), DOCX)}).status_code == 403
assert c.post("/api/v1/projects/nope/documents/extract-text", files={"file": ("a.docx", docx_bytes("x"), DOCX)}).status_code == 404
assert c.post("/api/v1/projects/p1/documents/extract-text").status_code == 422
assert c.post("/api/v1/projects/p1/documents/extract-text", files={"file": ("a.txt", b"hi", "text/plain")}).status_code == 415
assert c.post("/api/v1/projects/p1/documents/extract-text", files={"file": ("a.pdf", b"not a pdf", "application/pdf")}).status_code == 400
pages_used["total_pages"] = 100
assert c.post("/api/v1/projects/p1/documents/extract-text", files={"file": ("a.docx", docx_bytes("x"), DOCX)}).status_code == 413
pages_used["total_pages"] = 0

# --- transcribe
class R:
    def __init__(self, status, body=None, headers=None): self.status_code, self._b, self.headers = status, body or {}, headers or {}
    def json(self): return self._b
sent = {}
def fake_client(response):
    class FC:
        def __init__(self, *a, **k): ...
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, url, **kw):
            sent.update(url=url, **kw)
            if isinstance(response, Exception): raise response
            return response
    cap.httpx.AsyncClient = FC

audio = {"audio": ("chunk.webm", b"\x1aE\xdf\xa3data", "audio/webm")}
fake_client(R(200, {"text": " The client wants invoices emailed. "}))
r = c.post("/api/v1/projects/p1/transcribe", files=audio, data={"language": "en"})
assert r.status_code == 200 and r.json() == {"text": "The client wants invoices emailed."}, r.text
assert sent["url"].endswith("/transcribe") and "X-Internal-Key" in sent["headers"] and sent["data"] == {"language": "en"}
assert c.post("/api/v1/projects/p2/transcribe", files=audio).status_code == 403
assert c.post("/api/v1/projects/p1/transcribe").status_code == 422
assert c.post("/api/v1/projects/p1/transcribe", files={"audio": ("c.webm", b"", "audio/webm")}).status_code == 400
fake_client(R(429, headers={"retry-after": "9"}))
r = c.post("/api/v1/projects/p1/transcribe", files=audio)
assert r.status_code == 429 and r.headers["Retry-After"] == "9" and r.json()["code"] == "ai_busy"
fake_client(R(503, {"detail": "Speech to text is not configured (GROQ_API_KEY is not set)."}))
r = c.post("/api/v1/projects/p1/transcribe", files=audio)
assert r.status_code == 503 and "GROQ_API_KEY" in r.json()["detail"]
fake_client(R(500))
assert c.post("/api/v1/projects/p1/transcribe", files=audio).status_code == 502
fake_client(cap.httpx.ConnectError("down"))
assert c.post("/api/v1/projects/p1/transcribe", files=audio).status_code == 503
class NotJson(R):
    def json(self): raise ValueError("not json")
fake_client(NotJson(500))
assert c.post("/api/v1/projects/p1/transcribe", files=audio).json()["detail"] == "Speech to text failed for this part of the meeting."
size = cap.MAX_AUDIO_BYTES
cap.MAX_AUDIO_BYTES = 4
assert c.post("/api/v1/projects/p1/transcribe", files=audio).status_code == 413
cap.MAX_AUDIO_BYTES = size
consents.clear()
r = c.post("/api/v1/projects/p1/transcribe", files=audio)
assert r.status_code == 403 and r.json()["code"] == "consent_required"
print("capture tests passed")
