"""Black-box system tests of the SDDG backend, run over HTTP against a running API.

Test cases are derived from the requirements with equivalence partitioning and boundary-value analysis, plus role
and workflow rules. They only use the public REST interface: no knowledge of the code.

Start the API locally with DEV_AUTH_BYPASS=true (see tests/nonfunctional/load/README.md), then:
    SDDG_API=http://127.0.0.1:8000 python -m pytest -v tests/system
"""
import io
import os
import time
import uuid

import pytest
import requests

BASE = os.environ.get("SDDG_API", "http://127.0.0.1:8000") + "/api/v1"
POLICY = os.environ.get("AI_POLICY_VERSION", "2026-11-16")


def user(name):
    """A fresh account for each test run (accounts are created on first use in development mode)."""
    email = f"{name}-{uuid.uuid4().hex[:8]}@system.test"
    return {"email": email, "id": f"dev:{email}", "h": {"Authorization": f"Bearer mock-token:{email}"}}


def call(method, path, who=None, **kw):
    return requests.request(method, BASE + path, headers=(who or {}).get("h"), timeout=30, **kw)


def new_project(owner, name=None):
    r = call("POST", "/projects", owner, json={"name": name or f"P {uuid.uuid4().hex[:6]}"})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def add_statement(owner, pid, text="The member shall borrow at most 5 books."):
    r = call("POST", f"/projects/{pid}/statements", owner, json={"text": text})
    assert r.status_code == 201, r.text
    return r.json()


def join(owner, pid, member, role):
    inv = call("POST", f"/projects/{pid}/invitations", owner, json={"email": member["email"], "role": role})
    assert inv.status_code == 201, inv.text
    assert call("POST", f"/invitations/{inv.json()['id']}/accept", member).status_code == 200
    return inv.json()


@pytest.fixture
def owner():
    return user("owner")


# ---------- Authentication ----------

def test_ST01_request_without_token_is_unauthenticated():
    assert call("GET", "/projects").status_code in (401, 403)


def test_ST02_health_check_needs_no_token():
    r = requests.get(BASE.replace("/api/v1", "") + "/health", timeout=10)
    assert r.status_code == 200 and r.json()["status"] == "ok"


# ---------- Project name: valid 1..100 characters, unique per owner ----------

@pytest.mark.parametrize("length, expected", [(0, 422), (1, 201), (100, 201), (101, 422)])
def test_ST03_project_name_length_boundaries(owner, length, expected):
    name = (uuid.uuid4().hex * 10)[:length]
    assert call("POST", "/projects", owner, json={"name": name}).status_code == expected


def test_ST04_duplicate_project_name_for_same_owner_is_refused(owner):
    name = f"Library {uuid.uuid4().hex[:6]}"
    new_project(owner, name)
    assert call("POST", "/projects", owner, json={"name": name}).status_code == 409


# ---------- Consent and requirement text: 1..300,000 characters ----------

def test_ST05_ai_input_without_consent_is_refused(owner):
    pid = new_project(owner)
    r = call("POST", f"/projects/{pid}/inputs", owner, json={"text": "The member shall log in."})
    assert r.status_code == 403 and r.json()["code"] == "consent_required"


@pytest.mark.parametrize("length, accepted", [(1, True), (300_000, True), (300_001, False)])
def test_ST06_input_text_length_boundaries(owner, length, accepted):
    pid = new_project(owner)
    assert call("POST", "/me/consent", owner, json={"policy_version": POLICY}).status_code == 201
    r = call("POST", f"/projects/{pid}/inputs", owner, json={"text": "a" * length})
    assert (r.status_code == 202) is accepted, r.text
    if not accepted:
        assert r.status_code in (413, 422)


def test_ST07_empty_input_text_is_refused(owner):
    pid = new_project(owner)
    call("POST", "/me/consent", owner, json={"policy_version": POLICY})
    assert call("POST", f"/projects/{pid}/inputs", owner, json={"text": ""}).status_code == 422


# ---------- Requirement statements ----------

@pytest.mark.parametrize("length, expected", [(2000, 201), (2001, 422)])
def test_ST08_statement_text_length_boundaries(owner, length, expected):
    pid = new_project(owner)
    assert call("POST", f"/projects/{pid}/statements", owner, json={"text": "x" * length}).status_code == expected


def test_ST09_statement_references_are_sequential(owner):
    pid = new_project(owner)
    refs = [add_statement(owner, pid, f"The system shall do task {i}.")["ref"] for i in range(3)]
    assert refs == ["R-001", "R-002", "R-003"]


def test_ST10_stale_edit_is_refused_with_edit_conflict(owner):
    pid = new_project(owner)
    s = add_statement(owner, pid)
    first = call("PATCH", f"/projects/{pid}/statements/{s['id']}", owner,
                 json={"text": "The member shall borrow at most 6 books.", "base_revision": s["revision"]})
    assert first.status_code == 200
    stale = call("PATCH", f"/projects/{pid}/statements/{s['id']}", owner,
                 json={"text": "The member shall borrow at most 7 books.", "base_revision": s["revision"]})
    assert stale.status_code == 409 and stale.json()["code"] == "edit_conflict"
    assert stale.json()["current"]["revision"] == s["revision"] + 1  # the newer version is returned


# ---------- Confirmation gates generation ----------

def test_ST11_generation_needs_confirmed_requirements(owner):
    pid = new_project(owner)
    call("POST", "/me/consent", owner, json={"policy_version": POLICY})
    add_statement(owner, pid)
    r = call("POST", f"/projects/{pid}/generations", owner, json={"diagram_types": ["use_case"]})
    assert r.status_code in (400, 409, 422)
    assert call("POST", f"/projects/{pid}/confirmation", owner).status_code == 201
    assert call("POST", f"/projects/{pid}/generations", owner, json={"diagram_types": ["use_case"]}).status_code == 202


def test_ST12_editing_a_requirement_clears_the_confirmation(owner):
    pid = new_project(owner)
    s = add_statement(owner, pid)
    call("POST", f"/projects/{pid}/confirmation", owner)
    assert call("GET", f"/projects/{pid}", owner).json()["confirmed_at"]
    call("PATCH", f"/projects/{pid}/statements/{s['id']}", owner, json={"text": "The member shall renew a loan once."})
    assert call("GET", f"/projects/{pid}", owner).json()["confirmed_at"] is None


@pytest.mark.parametrize("types, expected", [([], 422), (["use_case"], 202), (["gantt"], 422)])
def test_ST13_diagram_type_selection_classes(owner, types, expected):
    pid = new_project(owner)
    call("POST", "/me/consent", owner, json={"policy_version": POLICY})
    add_statement(owner, pid)
    call("POST", f"/projects/{pid}/confirmation", owner)
    assert call("POST", f"/projects/{pid}/generations", owner, json={"diagram_types": types}).status_code == expected


# ---------- Roles ----------

def test_ST14_non_member_gets_not_found(owner):
    pid = new_project(owner)
    stranger = user("stranger")
    assert call("GET", f"/projects/{pid}", stranger).status_code == 404
    assert call("GET", f"/projects/{pid}/statements", stranger).status_code == 404


def test_ST15_viewer_reads_and_comments_but_cannot_edit(owner):
    pid = new_project(owner)
    s = add_statement(owner, pid)
    viewer = user("viewer")
    join(owner, pid, viewer, "viewer")
    assert call("GET", f"/projects/{pid}/statements", viewer).status_code == 200
    assert call("POST", f"/projects/{pid}/statements", viewer, json={"text": "New."}).status_code == 403
    assert call("POST", f"/projects/{pid}/comments", viewer,
                json={"target_type": "statement", "target_id": s["id"], "body": "Is 5 the right limit?"}).status_code == 201


def test_ST16_editor_cannot_manage_the_project(owner):
    pid = new_project(owner)
    editor = user("editor")
    join(owner, pid, editor, "editor")
    assert call("POST", f"/projects/{pid}/statements", editor, json={"text": "The system shall log out idle users."}).status_code == 201
    assert call("PATCH", f"/projects/{pid}", editor, json={"name": "Renamed"}).status_code == 403
    name = call("GET", f"/projects/{pid}", owner).json()["name"]
    assert call("DELETE", f"/projects/{pid}", editor, json={"confirm_name": name}).status_code == 403
    assert call("GET", f"/projects/{pid}/activity", editor).status_code == 403


def test_ST17_last_owner_cannot_leave_or_be_demoted(owner):
    pid = new_project(owner)
    assert call("PATCH", f"/projects/{pid}/members/{owner['id']}", owner, json={"role": "editor"}).status_code == 409
    assert call("DELETE", f"/projects/{pid}/members/{owner['id']}", owner).status_code == 409


def test_ST18_non_admin_cannot_open_admin_routes(owner):
    for path in ("/admin/users", "/admin/usage", "/admin/errors", "/admin/settings"):
        assert call("GET", path, owner).status_code == 403


# ---------- Invitations ----------

def test_ST19_invitation_cannot_be_accepted_by_someone_else(owner):
    pid = new_project(owner)
    invitee, other = user("invitee"), user("other")
    inv = call("POST", f"/projects/{pid}/invitations", owner, json={"email": invitee["email"], "role": "viewer"}).json()
    assert call("POST", f"/invitations/{inv['id']}/accept", other).status_code == 404
    assert call("POST", f"/invitations/{inv['id']}/accept", invitee).status_code == 200


def test_ST20_revoked_invitation_cannot_be_accepted(owner):
    pid = new_project(owner)
    invitee = user("invitee")
    inv = call("POST", f"/projects/{pid}/invitations", owner, json={"email": invitee["email"], "role": "viewer"}).json()
    assert call("DELETE", f"/projects/{pid}/invitations/{inv['id']}", owner).status_code == 204
    assert call("POST", f"/invitations/{inv['id']}/accept", invitee).status_code in (404, 410)


@pytest.mark.parametrize("email, expected", [("not-an-email", 422), ("ok@example.com", 201)])
def test_ST21_invitation_email_classes(owner, email, expected):
    pid = new_project(owner)
    assert call("POST", f"/projects/{pid}/invitations", owner, json={"email": email, "role": "viewer"}).status_code == expected


# ---------- Comments: 1..2,000 characters ----------

@pytest.mark.parametrize("length, expected", [(0, 422), (1, 201), (2000, 201), (2001, 422)])
def test_ST22_comment_length_boundaries(owner, length, expected):
    pid = new_project(owner)
    s = add_statement(owner, pid)
    r = call("POST", f"/projects/{pid}/comments", owner, json={"target_type": "statement", "target_id": s["id"], "body": "c" * length})
    assert r.status_code == expected


def test_ST23_mention_notifies_the_mentioned_member_once(owner):
    pid = new_project(owner)
    s = add_statement(owner, pid)
    editor = user("editor")
    join(owner, pid, editor, "editor")
    before = call("GET", "/notifications/unread-count", editor).json()["count"]
    r = call("POST", f"/projects/{pid}/comments", owner,
             json={"target_type": "statement", "target_id": s["id"], "body": "Please check this", "mentions": [editor["id"], editor["id"]]})
    assert r.status_code == 201
    assert call("GET", "/notifications/unread-count", editor).json()["count"] == before + 1


# ---------- Backlog stories: estimate 0..100, must link a requirement ----------

@pytest.mark.parametrize("estimate, expected", [(-1, 422), (0, 201), (100, 201), (101, 422)])
def test_ST24_story_estimate_boundaries(owner, estimate, expected):
    pid = new_project(owner)
    s = add_statement(owner, pid)
    r = call("POST", f"/projects/{pid}/stories", owner,
             json={"role": "member", "goal": "borrow a book", "reason": "read at home", "estimate": estimate, "statement_ids": [s["id"]]})
    assert r.status_code == expected


def test_ST25_story_must_link_a_requirement(owner):
    pid = new_project(owner)
    r = call("POST", f"/projects/{pid}/stories", owner, json={"role": "member", "goal": "borrow", "reason": "read"})
    assert r.status_code in (400, 422)


# ---------- Document upload: PDF/DOCX, at most 10 MiB, 100 pages, must contain text ----------

def pdf_bytes(pages=1, text=True, password=None):
    from pypdf import PdfReader, PdfWriter
    from reportlab.pdfgen import canvas

    buf = io.BytesIO()
    c = canvas.Canvas(buf)
    for i in range(pages):
        if text:
            c.drawString(72, 720, f"Page {i + 1}: The librarian shall register members.")
        else:
            c.rect(72, 600, 200, 100, fill=1)  # a drawing, no text
        c.showPage()
    c.save()
    if not password:
        return buf.getvalue()
    writer = PdfWriter()
    for page in PdfReader(io.BytesIO(buf.getvalue())).pages:
        writer.add_page(page)
    writer.encrypt(password)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def upload(owner, pid, name, data, ctype):
    call("POST", "/me/consent", owner, json={"policy_version": POLICY})
    return call("POST", f"/projects/{pid}/documents", owner, files={"file": (name, data, ctype)})


PASSED_VALIDATION = (202, 403, 503)  # locally the file then stops at storage (needs a real Supabase session)


@pytest.mark.parametrize("case, name, make, ctype, expected", [
    ("valid PDF", "srs.pdf", lambda: pdf_bytes(2), "application/pdf", PASSED_VALIDATION),
    ("unsupported type", "srs.txt", lambda: b"The member shall log in.", "text/plain", (400, 415, 422)),
    ("corrupted PDF", "broken.pdf", lambda: b"%PDF-1.4 this is not a pdf", "application/pdf", (400, 422)),
    ("password-protected PDF", "locked.pdf", lambda: pdf_bytes(1, password="secret"), "application/pdf", (400, 422)),
    ("PDF without text", "scan.pdf", lambda: pdf_bytes(2, text=False), "application/pdf", (400, 422)),
    ("101 pages", "long.pdf", lambda: pdf_bytes(101), "application/pdf", (413,)),
    ("100 pages", "hundred.pdf", lambda: pdf_bytes(100), "application/pdf", PASSED_VALIDATION),
])
def test_ST26_document_validation_classes(owner, case, name, make, ctype, expected):
    pid = new_project(owner)
    r = upload(owner, pid, name, make(), ctype)
    assert r.status_code in expected, f"{case}: {r.status_code} {r.text}"


@pytest.mark.parametrize("size, expected", [(10 * 1024 * 1024, PASSED_VALIDATION), (10 * 1024 * 1024 + 1, (413,))])
def test_ST27_document_size_boundary(owner, size, expected):
    pid = new_project(owner)
    base = pdf_bytes(1)
    data = base + b"%" + b"0" * (size - len(base) - 1)  # trailing comment bytes keep the PDF readable
    r = upload(owner, pid, "big.pdf", data, "application/pdf")
    assert r.status_code in expected, f"{size}: {r.status_code} {r.text[:200]}"


# ---------- Project lifecycle ----------

def test_ST28_archive_and_reopen(owner):
    pid = new_project(owner)
    assert call("POST", f"/projects/{pid}/archive", owner).status_code in (200, 201)
    assert call("GET", f"/projects/{pid}", owner).json()["archived_at"]
    assert call("DELETE", f"/projects/{pid}/archive", owner).status_code in (200, 204)
    assert call("GET", f"/projects/{pid}", owner).json()["archived_at"] is None


def test_ST29_delete_needs_the_typed_name_then_project_is_gone(owner):
    pid = new_project(owner, "Delete me " + uuid.uuid4().hex[:6])
    name = call("GET", f"/projects/{pid}", owner).json()["name"]
    assert call("DELETE", f"/projects/{pid}", owner, json={"confirm_name": "wrong name"}).status_code == 422
    assert call("DELETE", f"/projects/{pid}", owner, json={"confirm_name": name}).status_code == 204
    assert call("GET", f"/projects/{pid}", owner).status_code == 404


def test_ST30_activity_log_records_requirement_edits(owner):
    pid = new_project(owner)
    s = add_statement(owner, pid)
    call("PATCH", f"/projects/{pid}/statements/{s['id']}", owner, json={"text": "The member shall renew a loan twice."})
    time.sleep(0.2)
    entries = call("GET", f"/projects/{pid}/activity", owner).json()
    assert any(e["action"] == "statement.edited" for e in entries["events"])
