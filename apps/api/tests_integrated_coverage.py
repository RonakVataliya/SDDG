"""White-box tests for routers/integrated.py paths the feature tests do not reach: error handling in the extraction and
generation workers, document upload/delete against faked Supabase Storage, request checks on inputs, items,
confirmation, generation and revisions, and Kroki export failures (single diagram and project ZIP).

Runs against the Postgres in DATABASE_URL with a throwaway user. The AI service, Kroki and Supabase Storage are
replaced with fakes, so nothing leaves the machine. Run: python tests_integrated_coverage.py
"""
import asyncio
import io
import os
import uuid
import zipfile

import httpx
import psycopg
import pytest
from dotenv import load_dotenv

load_dotenv()
os.environ["DEV_AUTH_BYPASS"] = "true"

from fastapi import BackgroundTasks, HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import routers.integrated as integrated  # noqa: E402
from core import db  # noqa: E402
from core.auth import User, get_current_user  # noqa: E402
from core.diagram_models import kroki_engine_for_source  # noqa: E402
from main import app  # noqa: E402
from schemas.api import GenerationCreate, InputCreate  # noqa: E402

API = "/api/v1"
EMAIL = f"icov-{uuid.uuid4().hex[:8]}@example.com"
USER = User(f"dev:{EMAIL}", EMAIL)
H = {"Authorization": f"Bearer mock-token:{EMAIL}"}
PLANTUML = "@startuml\nactor Customer\nusecase \"Check Orders\" as UC\nCustomer --> UC\n@enduml"
MERMAID = "flowchart LR\n  A[Customer] --> B[Orders]"
SPEC = {"system": "Shop", "usecases": [{"id": "UC-001", "name": "Check Orders"}], "associations": [],
        "includes": [], "extends": []}


def sql(query, *args):
    with psycopg.connect(os.environ["DATABASE_URL"], prepare_threshold=None) as c:
        cur = c.execute(query, args)
        return cur.fetchall() if cur.description else None


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c
    sql("DELETE FROM projects WHERE owner_id=%s", USER.id)
    sql("DELETE FROM consents WHERE user_id=%s", USER.id)


@pytest.fixture
def pid(client):
    return client.post(f"{API}/projects", headers=H, json={"name": f"Cov {uuid.uuid4().hex[:8]}"}).json()["id"]


def request():
    return httpx.Request("POST", "http://fake")


def response(status, **kwargs):
    return httpx.Response(status, request=request(), **kwargs)


class FakeClient:
    """Stands in for httpx.AsyncClient. post/delete answer from the handlers given; get (AIJob.start asking for
    /llm/status) fails, as with an older AI service, so the service picks the provider."""
    post_handler = delete_handler = None
    created = []

    def __init__(self, *args, **kwargs):
        FakeClient.created.append(kwargs)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None

    async def get(self, url, **kwargs):
        raise httpx.ConnectError("no /llm/status")

    async def post(self, url, **kwargs):
        return type(self).post_handler(url, **kwargs)

    async def delete(self, url, **kwargs):
        return type(self).delete_handler(url, **kwargs)


def fake_http(monkeypatch, post=None, delete=None):
    cls = type("Fake", (FakeClient,), {"post_handler": staticmethod(post or (lambda url, **kw: response(200))),
                                       "delete_handler": staticmethod(delete or (lambda url, **kw: response(204)))})
    monkeypatch.setattr(integrated.httpx, "AsyncClient", cls)
    return cls


def raise_(exc):
    raise exc


# ============================================================================ helpers without routes


def test_use_case_elements_cover_associations_includes_and_extends():
    actors = [{"id": "it_a", "name": "Clerk", "source_refs": ["st_1"]}]
    processes = [{"id": "it_p", "name": "File", "source_refs": ["st_2"]}]
    spec = {
        "usecases": [{"id": "UC-1", "name": "File report", "source_process_ids": ["it_p"]},
                     {"id": "UC-2", "name": "Attach", "source_process_ids": []}],
        "associations": [{"actor_id": "it_a", "usecase_id": "UC-1"}, {"actor_id": "it_ghost", "usecase_id": "UC-1"}],
        "includes": [{"base_usecase_id": "UC-1", "included_usecase_id": "UC-2"}],
        "extends": [{"base_usecase_id": "UC-1", "extending_usecase_id": "UC-2"}],
    }
    elements = integrated.diagram_elements_from_spec(spec, actors, processes)
    assert [(e["element_id"], e["kind"]) for e in elements] == [
        ("it_a", "actor"), ("UC-1", "use_case"), ("UC-1_include_UC-2", "include"), ("UC-1_extend_UC-2", "extend")]
    assert elements[-1]["is_assumption"] is True and elements[-1]["statement_ids"] == []


@pytest.mark.parametrize("exc, detail", [
    (ValueError("No requirements could be extracted."), "No requirements could be extracted."),
    (httpx.HTTPStatusError("x", request=request(), response=response(422, json={"detail": "Bad spec"})), "Bad spec"),
    (httpx.HTTPStatusError("x", request=request(), response=response(500, json={"detail": ""})),
     "the AI service returned HTTP 500"),
    (httpx.HTTPStatusError("x", request=request(), response=response(502, text="<html>gateway</html>")),
     "the AI service returned HTTP 502"),
    (integrated.AIBusyTimeout("busy"), "the AI service is busy (provider rate limits). Try again in a few minutes"),
    (httpx.ReadTimeout("slow"), "the AI service timed out"),
    (httpx.ConnectError("down"), "the AI service is unreachable"),
    (KeyError("secret requirement text"), "an unexpected server error"),
])
def test_ai_error_detail(exc, detail):
    assert integrated.ai_error_detail(exc) == detail


def test_latest_only_keeps_the_newest_version_whatever_the_order():
    names = {"d3": "use-case/v3", "d1": "use-case/v1", "d2": "use-case/v2", "c1": "class/v1"}
    assert integrated.latest_only(names) == {"d3": "use-case", "c1": "class"}


def test_engine_of_an_unrecognised_source_is_plantuml():
    assert kroki_engine_for_source("Alice -> Bob: hello") == "plantuml"


# ============================================================================ extraction worker


def doc_for(pid, warning=None):
    return db.create_document(pid, "srs.pdf", f"{pid}/srs.pdf", "application/pdf", 100, 1, warning=warning)


def test_extraction_falls_back_to_rules_and_appends_to_the_document_warning(client, pid, monkeypatch):
    fake_http(monkeypatch, post=lambda url, **kw: raise_(httpx.ConnectError("AI down")))
    doc = doc_for(pid, warning="Page 2 skipped")
    job = db.create_job(pid, "extraction", 3, "Queued", document_id=doc["id"])
    text = "FR1: The librarian shall register members for the library.\nFR2: The member shall borrow books."
    asyncio.run(integrated.extraction_worker(job["id"], pid, text, "Library", document_id=doc["id"]))

    done = db.get_job(job["id"])
    assert done["status"] == "succeeded" and "rule-based" in done["progress"]["label"]
    assert [s["source_label"] for s in db.get_statements(pid)] == ["FR1", "FR2"]
    stored = db.get_document(pid, doc["id"])
    assert stored["status"] == "processed"
    assert stored["warning"] == "Page 2 skipped; Extracted using rule-based parsing (AI service unavailable)"


def test_extraction_fallback_without_an_earlier_warning(client, pid, monkeypatch):
    fake_http(monkeypatch, post=lambda url, **kw: response(200, json={"requirements": []}))
    doc = doc_for(pid)
    job = db.create_job(pid, "extraction", 3, "Queued")
    asyncio.run(integrated.extraction_worker(job["id"], pid, "The clerk shall approve every loan.", "Lib",
                                             document_id=doc["id"]))
    assert db.get_document(pid, doc["id"])["warning"] == "Extracted using rule-based parsing (AI service unavailable)"


def test_extraction_succeeds_even_if_the_document_record_cannot_be_updated(client, pid, monkeypatch):
    split = {"requirements": [{"id": "R-001", "text": "The user shall log in.", "labels": ["functional"]}]}
    fake_http(monkeypatch, post=lambda url, **kw: response(200, json=split))
    monkeypatch.setattr(integrated.db, "update_document", lambda *a, **k: raise_(psycopg.OperationalError("down")))
    job = db.create_job(pid, "extraction", 3, "Queued")
    asyncio.run(integrated.extraction_worker(job["id"], pid, "The user shall log in.", "P", document_id="doc_x"))
    assert db.get_job(job["id"])["status"] == "succeeded"
    assert [s["text"] for s in db.get_statements(pid)] == ["The user shall log in."]


def test_extraction_failure_is_recorded_even_if_the_document_cannot_be_marked(client, pid, monkeypatch):
    fake_http(monkeypatch, post=lambda url, **kw: response(200, json={"requirements": []}))
    monkeypatch.setattr(integrated.db, "update_document", lambda *a, **k: raise_(psycopg.OperationalError("down")))
    job = db.create_job(pid, "extraction", 3, "Queued")
    asyncio.run(integrated.extraction_worker(job["id"], pid, "hello", "P", document_id="doc_x"))
    failed = db.get_job(job["id"])
    assert failed["status"] == "failed"
    assert failed["error"] == "Finding requirements failed: No requirements could be extracted from this document."


# ============================================================================ generation worker


def test_tell_project_never_fails_the_job(monkeypatch):
    monkeypatch.setattr(integrated, "notify_project", lambda *a: raise_(psycopg.OperationalError("down")))
    assert asyncio.run(integrated.tell_project("pr_x", "generation_ready", "job_x", ["dg_1"])) is None


def recorder(monkeypatch):
    calls = {"fail": [], "update": [], "told": []}

    async def tell(project_id, type, job_id, diagram_ids=()):
        calls["told"].append((type, list(diagram_ids)))

    monkeypatch.setattr(integrated, "tell_project", tell)
    monkeypatch.setattr(integrated, "fail_job", lambda job_id, message, total=3: calls["fail"].append((message, total)))
    monkeypatch.setattr(integrated.db, "update_job", lambda job_id, **f: calls["update"].append(f))
    return calls


@pytest.mark.parametrize("fail_job_breaks", [False, True])
def test_generation_worker_records_a_client_that_cannot_open(monkeypatch, fail_job_breaks):
    calls = recorder(monkeypatch)
    if fail_job_breaks:
        monkeypatch.setattr(integrated, "fail_job", lambda *a: raise_(psycopg.OperationalError("down")))

    def broken_client(*args, **kwargs):
        raise RuntimeError("cannot open client")

    monkeypatch.setattr(integrated.httpx, "AsyncClient", broken_client)
    asyncio.run(integrated.generation_worker("job_x", "pr_x", ["use_case", "dfd"]))
    assert calls["fail"] == ([] if fail_job_breaks else [("Generation failed: an unexpected server error", 4)])
    assert calls["told"] == [("generation_failed", [])]


def generation_setup(monkeypatch, generate=None, extract=None):
    calls = recorder(monkeypatch)
    monkeypatch.setattr(integrated.db, "get_project", lambda pid: {"id": pid, "name": "Shop"})
    monkeypatch.setattr(integrated.db, "get_statements", lambda pid: [])
    monkeypatch.setattr(integrated, "approved_model", lambda pid: ([], [], []))

    async def no_extract(ai, project, types):
        return []

    monkeypatch.setattr(integrated, "extract_building_blocks", extract or no_extract)
    if generate:
        monkeypatch.setattr(integrated, "generate_one", generate)
    return calls


def test_generation_reports_a_failed_building_block_extraction(monkeypatch):
    async def extract(ai, project, types):
        raise httpx.ReadTimeout("slow")

    calls = generation_setup(monkeypatch, extract=extract)
    asyncio.run(integrated._run_generation(FakeClient(), "job_x", "pr_x", ["class"]))
    assert calls["fail"] == [("Extracting building blocks failed: the AI service timed out", 3)]
    assert calls["told"] == [("generation_failed", [])]


def test_generation_where_every_type_fails_lists_no_saved_diagrams(monkeypatch):
    async def generate(*args):
        raise httpx.ConnectError("down")

    calls = generation_setup(monkeypatch, generate=generate)
    asyncio.run(integrated._run_generation(FakeClient(), "job_x", "pr_x", ["class", "dfd"]))
    final = calls["update"][-1]
    assert final["status"] == "failed" and final["diagram_ids"] == []
    assert final["error"] == ("Generation failed: Class (the AI service is unreachable); "
                              "Data Flow (DFD) (the AI service is unreachable)")
    assert calls["told"] == [("generation_failed", [])]


@pytest.mark.parametrize("fail_job_breaks", [False, True])
def test_generation_last_resort_never_leaves_the_job_running(monkeypatch, fail_job_breaks):
    async def generate(*args):
        return {"id": "dg_1"}

    calls = generation_setup(monkeypatch, generate=generate)

    def update_job(job_id, **fields):
        if fields.get("status") == "succeeded":
            raise psycopg.OperationalError("connection lost")
        calls["update"].append(fields)

    monkeypatch.setattr(integrated.db, "update_job", update_job)
    if fail_job_breaks:
        monkeypatch.setattr(integrated, "fail_job", lambda *a: raise_(psycopg.OperationalError("down")))
    asyncio.run(integrated._run_generation(FakeClient(), "job_x", "pr_x", ["class"]))
    assert calls["fail"] == ([] if fail_job_breaks else [("Generation failed: an unexpected server error", 3)])
    assert calls["told"] == [("generation_failed", [])]


# ============================================================================ consent


def test_consent_read_and_outdated_version(client):
    assert client.post(f"{API}/me/consent", headers=H, json={"policy_version": "1999-01-01"}).status_code == 409
    sql("DELETE FROM consents WHERE user_id=%s", USER.id)
    before = client.get(f"{API}/me/consent", headers=H).json()
    assert before == {"consented": False, "policy_version": None, "consented_at": None,
                      "current_policy_version": integrated.POLICY_VERSION}
    client.post(f"{API}/me/consent", headers=H, json={"policy_version": integrated.POLICY_VERSION})
    after = client.get(f"{API}/me/consent", headers=H).json()
    assert after["consented"] is True and after["policy_version"] == integrated.POLICY_VERSION


# ============================================================================ storage and documents


def test_delete_storage(monkeypatch):
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    assert asyncio.run(integrated._delete_storage("p/a.pdf", "tok")) is True  # nothing configured: nothing to delete

    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "anon")
    assert asyncio.run(integrated._delete_storage("", "tok")) is True
    seen = []
    for status, ok in ((204, True), (404, True), (500, False)):
        fake_http(monkeypatch, delete=lambda url, headers: seen.append((url, headers)) or response(status, text="x"))
        assert asyncio.run(integrated._delete_storage("p/a.pdf")) is ok
    assert seen[0] == ("https://example.supabase.co/storage/v1/object/project-documents/p/a.pdf",
                       {"apikey": "anon", "Authorization": "Bearer "})
    fake_http(monkeypatch, delete=lambda url, headers: raise_(httpx.ConnectError("down")))
    assert asyncio.run(integrated._delete_storage("p/a.pdf", "tok")) is False


def pdf(*lines):
    from reportlab.pdfgen import canvas
    out = io.BytesIO()
    page = canvas.Canvas(out)
    for n, line in enumerate(lines):
        page.drawString(50, 750 - 20 * n, line)
    page.save()
    return out.getvalue()


@pytest.fixture
def real_token(client, monkeypatch):
    """Upload needs a real (non-mock) bearer token: the signed-in user comes from a dependency override instead."""
    app.dependency_overrides[get_current_user] = lambda: USER
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    async def no_background_job(*args):
        return None

    monkeypatch.setattr(integrated, "queued", no_background_job)  # no extraction in the background
    db.set_consent(USER.id, integrated.POLICY_VERSION)
    yield {"Authorization": "Bearer real-user-token"}
    app.dependency_overrides.pop(get_current_user, None)


def upload(client, pid, headers, data=None, name="srs.pdf"):
    files = {"file": (name, data or pdf("FR1: The user shall log in."), "application/pdf")} if data != b"" else None
    return client.post(f"{API}/projects/{pid}/documents", headers=headers, files=files)


def test_upload_needs_a_file_consent_and_a_bearer_token(client, pid, real_token):
    res = client.post(f"{API}/projects/{pid}/documents", headers=real_token)
    assert res.status_code == 422 and "No file was uploaded" in res.json()["detail"]

    sql("DELETE FROM consents WHERE user_id=%s", USER.id)
    res = upload(client, pid, real_token)
    assert res.status_code == 403 and res.json()["code"] == "consent_required"
    db.set_consent(USER.id, integrated.POLICY_VERSION)

    res = upload(client, pid, {"Authorization": "Basic abc"})  # no bearer token to pass on to Storage
    assert res.status_code == 403 and "Valid authenticated token required" in res.json()["detail"]


@pytest.mark.parametrize("storage, status, detail", [
    (lambda url, **kw: response(500, text="bucket missing"), 502, "Failed to store document in storage: bucket missing"),
    (lambda url, **kw: raise_(httpx.ConnectError("refused")), 503, "Supabase Storage is unreachable: refused"),
])
def test_upload_reports_storage_failures(client, pid, real_token, monkeypatch, storage, status, detail):
    fake_http(monkeypatch, post=storage)
    res = upload(client, pid, real_token)
    assert (res.status_code, res.json()["detail"]) == (status, detail)
    assert db.list_documents(pid) == []


def test_upload_cleans_up_when_the_document_record_fails(client, pid, real_token, monkeypatch):
    removed = []
    fake_http(monkeypatch, post=lambda url, **kw: response(201),
              delete=lambda url, headers: removed.append(url) or response(204))
    for error, status in ((ValueError("A project can contain at most 15 documents."), 400),
                          (psycopg.OperationalError("down"), 500)):
        monkeypatch.setattr(integrated.db, "create_document", lambda *a, error=error, **k: raise_(error))
        res = upload(client, pid, real_token)
        assert res.status_code == status
    assert res.json()["detail"] == "Failed to save document record in database."
    assert len(removed) == 2 and all(url.endswith("/srs.pdf") for url in removed)


def test_upload_cleans_up_when_the_job_cannot_be_created(client, pid, real_token, monkeypatch):
    removed = []
    fake_http(monkeypatch, post=lambda url, **kw: response(200),
              delete=lambda url, headers: removed.append(url) or response(204))
    monkeypatch.setattr(integrated.db, "create_job", lambda *a, **k: raise_(psycopg.OperationalError("down")))
    res = upload(client, pid, real_token)
    assert res.status_code == 500 and res.json()["detail"] == "Failed to initialize extraction job."
    assert db.list_documents(pid) == [] and len(removed) == 1


@pytest.mark.parametrize("warning_saves", [True, False])
def test_upload_keeps_the_format_warning_of_unnumbered_lines(client, pid, real_token, monkeypatch, warning_saves):
    fake_http(monkeypatch, post=lambda url, **kw: response(200))
    if not warning_saves:
        real_update = db.update_document

        def update_document(document_id, **fields):
            if set(fields) == {"warning"}:
                raise psycopg.OperationalError("down")
            return real_update(document_id, **fields)

        monkeypatch.setattr(integrated.db, "update_document", update_document)
    res = upload(client, pid, real_token, pdf("FR1: The user shall log in.", "Pages load quickly."))
    assert res.status_code == 202, res.text
    doc = res.json()["document"]
    assert "do not have numbered FR/NFR IDs" in doc["warning"]
    stored = db.get_document(pid, doc["id"])
    assert stored["job_id"] == res.json()["job"]["id"]
    assert (stored["warning"] == doc["warning"]) is warning_saves


def test_get_and_delete_document(client, pid, monkeypatch):
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    doc = db.create_document(pid, "srs.pdf", "", "application/pdf", 100, 1)  # no storage object to delete
    assert client.get(f"{API}/projects/{pid}/documents/{doc['id']}", headers=H).json()["filename"] == "srs.pdf"
    assert client.get(f"{API}/projects/{pid}/documents/doc_missing", headers=H).status_code == 404
    assert client.delete(f"{API}/projects/{pid}/documents/doc_missing", headers=H).status_code == 404

    app.dependency_overrides[get_current_user] = lambda: USER
    try:
        res = client.delete(f"{API}/projects/{pid}/documents/{doc['id']}")  # no Authorization header at all
    finally:
        app.dependency_overrides.pop(get_current_user, None)
    assert res.json() == {"deleted": True, "id": doc["id"]}
    assert db.list_documents(pid) == []


# ============================================================================ inputs, items, confirmation, generation


def test_pasted_input_limits(client, pid):
    db.create_document(pid, "big.pdf", "p/big", "application/pdf", 100, 99)
    res = client.post(f"{API}/projects/{pid}/inputs", headers=H, json={"text": "x" * 3001})  # 2 pages, 1 left
    assert res.status_code == 413 and "1 pages available out of 100" in res.json()["detail"]

    # The request model already caps the length; the route checks it again for direct callers.
    too_long = InputCreate.model_construct(text="x" * (integrated.MAX_INPUT_CHARS + 1))
    with pytest.raises(HTTPException) as error:
        integrated.submit_input(pid, too_long, BackgroundTasks(), USER)
    assert error.value.status_code == 413 and "101 pages" in error.value.detail


def test_editing_a_missing_item_is_not_found(client, pid):
    res = client.patch(f"{API}/projects/{pid}/items/it_missing", headers=H, json={"name": "Clerk"})
    assert res.status_code == 404


def test_confirmation_needs_requirements_and_a_finished_extraction(client, pid):
    res = client.post(f"{API}/projects/{pid}/confirmation", headers=H)
    assert res.status_code == 409 and res.json()["detail"] == "Add some requirements first."
    db.insert_statements(pid, [{"text": "The user shall log in."}])
    db.create_job(pid, "extraction", 3, "Queued")
    res = client.post(f"{API}/projects/{pid}/confirmation", headers=H)
    assert res.status_code == 409 and "Wait for the requirements" in res.json()["detail"]


def test_generation_of_an_unsupported_type_is_refused(client, pid):
    db.set_confirmed(pid)
    payload = GenerationCreate.model_construct(diagram_types=["erd", "class", "erd"])  # the request model allows none
    with pytest.raises(HTTPException) as error:
        integrated.generate_diagram(pid, payload, BackgroundTasks(), USER)
    assert error.value.status_code == 422 and error.value.detail == "Not available in this version: erd."


# ============================================================================ revisions


def diagram(pid, source=PLANTUML, spec=SPEC, dtype="use_case", title="Shop · Use Case", **extra):
    return db.create_diagram(pid, dtype, title, "<svg/>", [], [], plantuml_source=source, spec=spec, **extra)


def test_revision_request_checks(client, pid):
    d = diagram(pid)
    res = client.post(f"{API}/diagrams/{d['id']}/revisions", headers=H, json={"instruction": "   "})
    assert res.status_code == 422 and res.json()["detail"] == "Describe the change you want."
    old = diagram(pid, spec=None)
    res = client.post(f"{API}/diagrams/{old['id']}/revisions", headers=H, json={"instruction": "Rename it"})
    assert res.status_code == 422 and "made before editing was available" in res.json()["detail"]


@pytest.mark.parametrize("ai, status, detail", [
    (response(429, headers={"retry-after": "3600"}), 503, "The AI service is busy right now. Try again in a minute."),
    (response(422, json={"detail": "Unknown use case 'X'."}), 422, "Unknown use case 'X'."),
    (response(422, json={"error": "no detail"}), 422, "The AI could not apply that change."),
    (response(400, text="not json"), 422, "The AI could not apply that change."),
])
def test_revision_ai_errors(client, pid, monkeypatch, ai, status, detail):
    fake_http(monkeypatch, post=lambda url, **kw: ai)
    d = diagram(pid)
    res = client.post(f"{API}/diagrams/{d['id']}/revisions", headers=H, json={"instruction": "Rename it"})
    assert (res.status_code, res.json()["detail"]) == (status, detail)
    assert len(db.list_diagrams(pid)) == 1  # nothing saved


# ============================================================================ export


class Kroki(FakeClient):
    fail = ()  # formats that fail to render
    calls = []

    async def post(self, url, content=None, headers=None, **kwargs):
        Kroki.calls.append(url)
        fmt = url.rsplit("/", 1)[1]
        if fmt in self.fail:
            raise httpx.ConnectError("kroki down")
        return response(200, content=f"{fmt}-bytes".encode())


def kroki(monkeypatch, fail=()):
    cls = type("K", (Kroki,), {"fail": fail})
    Kroki.calls = []
    monkeypatch.setattr(integrated.httpx, "AsyncClient", cls)


def test_single_export_errors(client, pid, monkeypatch):
    kroki(monkeypatch, fail=("png",))
    none = diagram(pid, source=None)
    res = client.get(f"{API}/diagrams/{none['id']}/export?format=svg", headers=H)
    assert res.status_code == 409 and "Regenerate the diagram before exporting SVG" in res.json()["detail"]

    mermaid = diagram(pid, source=MERMAID, dtype="activity", title="Shop · Activity")
    res = client.get(f"{API}/diagrams/{mermaid['id']}/export?format=pdf", headers=H)
    assert res.status_code == 422 and "renderer (mermaid)" in res.json()["detail"]
    res = client.get(f"{API}/diagrams/{mermaid['id']}/export?format=SVG", headers=H)
    assert res.status_code == 200 and res.content == b"svg-bytes"
    assert Kroki.calls[-1].endswith("/mermaid/svg")

    res = client.get(f"{API}/diagrams/{mermaid['id']}/export?format=png", headers=H)
    assert res.status_code == 424 and "renderer is unavailable" in res.json()["detail"]


def test_project_zip_errors_and_problem_notes(client, pid, monkeypatch):
    res = client.get(f"{API}/projects/{pid}/diagrams/export", headers=H)
    assert res.status_code == 404 and "no diagrams yet" in res.json()["detail"]

    kroki(monkeypatch, fail=("pdf",))
    v1 = diagram(pid)
    diagram(pid, parent_id=v1["id"], instruction="Rename")  # v2 of the use case diagram
    diagram(pid, source=MERMAID, dtype="activity", title="Shop · Activity")
    diagram(pid, source=None, dtype="class", title="Shop · Class")

    res = client.get(f"{API}/projects/{pid}/diagrams/export?versions=latest", headers=H)
    assert res.status_code == 200
    z = zipfile.ZipFile(io.BytesIO(res.content))
    assert sorted(z.namelist()) == ["README.txt", "shop-activity.mmd", "shop-activity.png", "shop-activity.svg",
                                    "shop-use-case.png", "shop-use-case.puml", "shop-use-case.svg"]
    readme = z.read("README.txt").decode()
    assert "Not included:" in readme
    assert "shop-class: no stored source (made by an older build); regenerate it to export." in readme
    assert "shop-use-case: PDF could not be rendered (renderer unavailable)." in readme
    assert not any(url.endswith("/mermaid/pdf") for url in Kroki.calls)  # Mermaid has no PDF: not even tried


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
