"""White-box tests for core modules the feature tests leave partly unexercised: the AI client's busy handling and
usage bookkeeping, invitation helpers, the project report, saved diagram styles and the traceability checks.
The AI service is faked; the database parts use the Postgres in DATABASE_URL with a throwaway
user whose rows are deleted at the end. Run: python tests_core_coverage.py
"""
import asyncio
import atexit
import datetime as dt
import os
import sys
import uuid

import httpx
import psycopg
import pytest
from dotenv import load_dotenv

load_dotenv()

from core import ai_client, db, invites, reporting, styling, traceability  # noqa: E402
from core.auth import User  # noqa: E402

OWNER = f"dev:corecov-{uuid.uuid4().hex[:8]}@example.com"


@pytest.fixture(scope="module", autouse=True)
def database():
    db.init_db()
    yield
    with psycopg.connect(os.environ["DATABASE_URL"], prepare_threshold=None) as c:
        c.execute("DELETE FROM projects WHERE owner_id=%s", (OWNER,))
    atexit.register(db.pool.close)  # at exit, not here: the tests may run more than once in one process


@pytest.fixture
def pid():
    return db.create_project(OWNER, f"Core {uuid.uuid4().hex[:6]}")["id"]


def response(status, **kwargs):
    return httpx.Response(status, request=httpx.Request("POST", "http://ai"), **kwargs)


# ---------------------------------------------------------------------------- core/ai_client.py


@pytest.mark.parametrize("res, attempt, wait", [
    (response(429, headers={"retry-after": "soon"}, text="busy"), 0, 2.0),  # unreadable header: back off
    (response(429, json={"code": "ai_busy"}), 3, 5.0),
    (response(429, headers={"retry-after": "0.2"}), 0, 1.0),  # never less than a second
    (response(504, text="gateway"), 6, 30.0),  # capped
    (response(503, json={"detail": "no API key"}), 0, None),  # the AI service's own answer: not busy
])
def test_busy_retry_after(res, attempt, wait):
    assert ai_client.busy_retry_after(res, attempt) == wait


class Scripted:
    """An AI client that answers posts from a list, in order."""

    def __init__(self, *answers):
        self.answers, self.posts = list(answers), []

    async def post(self, url, json=None, headers=None):
        self.posts.append(url)
        return self.answers.pop(0)


def test_call_inside_a_request_waits_without_a_job_record(monkeypatch):
    slept = []

    async def no_wait(seconds):
        slept.append(seconds)

    monkeypatch.setattr(ai_client.asyncio, "sleep", no_wait)
    monkeypatch.setattr(ai_client.db, "update_job", lambda *a, **k: pytest.fail("no job to update"))
    client = Scripted(response(429, headers={"retry-after": "2"}), response(200, json={"ok": True}))
    job = ai_client.AIJob(client, "pr_x", job_id=None, deadline=60)
    assert asyncio.run(job.post("/usecase/revise", {})) == {"ok": True}
    assert slept == [2.0] and len(client.posts) == 2


def test_unreadable_usage_header_never_fails_the_call(monkeypatch):
    monkeypatch.setattr(ai_client.db, "add_llm_calls", lambda *a: pytest.fail("nothing to record"))
    client = Scripted(response(200, json={"ok": 1}, headers={"x-llm-usage": "{not json"}))
    job = ai_client.AIJob(client, "pr_x")
    assert asyncio.run(job.post("/x", {})) == {"ok": 1}
    assert job.model_used is None


# ---------------------------------------------------------------------------- core/invites.py


def test_log_does_nothing_without_the_activity_module(monkeypatch):
    monkeypatch.setitem(sys.modules, "core.activity", None)  # makes "from core.activity import ..." fail
    assert invites.log("pr_x", "u", "member.invited", "inv_x") is None


def test_sync_skips_a_user_without_email(monkeypatch):
    monkeypatch.setattr(invites.db, "run", lambda *a: pytest.fail("nothing to deliver"))
    assert invites.sync_notifications(User("u1", "")) is None


def test_notification_for_a_deleted_invitation_has_no_invitation_view(pid):
    inv = invites.create(pid, "guest@example.com", "viewer", OWNER)
    rows = [{"id": "nt_1", "payload": {"invitation_id": inv["id"]}},
            {"id": "nt_2", "payload": {"invitation_id": "inv_gone"}},
            {"id": "nt_3", "payload": {}}]
    out = invites.notification_view(User(OWNER, "o@example.com"), rows)
    assert set(out) == {"nt_1"} and out["nt_1"]["invitation"]["status"] == "open"


# ---------------------------------------------------------------------------- core/reporting.py


def test_latest_versions_whatever_the_order():
    versions = {"d2": ("use-case", 2), "d1": ("use-case", 1), "c1": ("class", 1)}
    assert reporting.latest_versions(versions) == {"use-case": ("d2", 2), "class": ("c1", 1)}



def test_slugify_and_version_numbers():
    assert reporting.slugify("Shop · Use Case (v2)!") == "shop-use-case-v2"
    assert reporting.slugify("") == reporting.slugify(None) == reporting.slugify("···") == "diagram"
    rows = [{"id": "d3", "title": "Shop Class", "created_at": 3}, {"id": "d1", "title": "Shop · Class", "created_at": 1},
            {"id": "d2", "title": "Shop  class", "created_at": 2}, {"id": "u1", "title": "Use case", "created_at": 9}]
    assert reporting.diagram_versions(rows) == {"d1": ("shop-class", 1), "d2": ("shop-class", 2),
                                                "d3": ("shop-class", 3), "u1": ("use-case", 1)}
    assert reporting.latest_versions(reporting.diagram_versions(rows)) == {"shop-class": ("d3", 3), "use-case": ("u1", 1)}


def test_coverage_counts_only_the_latest_version_of_each_diagram(monkeypatch):
    def st(sid, ref):
        return {"id": sid, "ref": ref, "text": f"text {ref}", "label": "functional", "source": {"document": "srs.pdf"}}

    statements = [st("s1", "R-001"), st("s2", "R-002"), st("s3", "R-003")]
    rows = [
        {"id": "u1", "type": "use_case", "title": "Use Case", "created_at": 1, "statement_ids": ["s1", "s2"]},
        {"id": "u2", "type": "use_case", "title": "Use Case", "created_at": 2, "statement_ids": ["s1"]},  # newer
        {"id": "c1", "type": "class", "title": "Class", "created_at": 1, "statement_ids": ["s1"]},
    ]
    flags = [{"statement_id": "s2", "type": "ambiguous"}, {"statement_id": "s2", "type": "ambiguous"},
             {"statement_id": "s2", "type": "conflict"}, {"statement_id": "s3", "type": "incomplete"}]
    asked = []
    monkeypatch.setattr(reporting.db, "get_statements", lambda pid: asked.append(("statements", pid)) or statements)
    monkeypatch.setattr(reporting.db, "diagram_rows", lambda pid: asked.append(("diagrams", pid)) or rows)
    monkeypatch.setattr(reporting.db, "list_flags", lambda pid, status: asked.append(("flags", pid, status)) or flags)

    cov = reporting.coverage("pr_1")
    assert asked == [("statements", "pr_1"), ("diagrams", "pr_1"), ("flags", "pr_1", "open")]
    assert {k: v for k, v in cov.items() if k != "rows"} == {
        "total": 3, "with_diagrams": 1, "not_represented": 2, "not_represented_refs": ["R-002", "R-003"],
        "with_open_flags": 2, "with_tests": None}
    assert cov["rows"][0] == {
        "id": "s1", "ref": "R-001", "text": "text R-001", "label": "functional", "source": "srs.pdf",
        "diagrams": [{"id": "u2", "type": "use_case", "title": "Use Case", "version": 2},
                     {"id": "c1", "type": "class", "title": "Class", "version": 1}],
        "open_flags": [], "tests": None}
    assert cov["rows"][1]["diagrams"] == [] and cov["rows"][1]["open_flags"] == ["ambiguous", "conflict"]
    assert cov["rows"][2]["open_flags"] == ["incomplete"]

def test_report_of_an_archived_project_without_requirements():
    project = {"name": "Shop <b>", "client_name": None, "contact_email": None, "archived_by": "o@example.com",
               "archived_at": dt.datetime(2026, 11, 20, 9, 30, tzinfo=dt.timezone.utc)}
    cov = {"rows": [], "with_tests": None, "with_diagrams": 0, "total": 0, "with_open_flags": 0, "not_represented": 0,
           "not_represented_refs": []}
    page = reporting.report_html(project, cov, [], [], dt.date(2026, 11, 22))
    assert "<dt>Archived</dt><dd>20 Nov 2026, 09:30 UTC by o@example.com</dd>" in page
    assert "No requirements yet." in page and "No diagrams yet." in page and "No open flags." in page
    assert "Shop &lt;b&gt;" in page and "<b>–</b>with tests" in page
    assert reporting._when(None) == ""


# ---------------------------------------------------------------------------- core/styling.py


def test_saved_style_is_inherited_by_later_versions(pid):
    v1 = db.create_diagram(pid, "class", "Shop · Class", "<svg/>", [], [], plantuml_source="@startuml\n@enduml")
    v2 = db.create_diagram(pid, "class", "Shop · Class", "<svg/>", [], [], parent_id=v1["id"])
    assert styling.saved_style(v2["id"]) is None
    look = dict(styling.DEFAULT_STYLE, font_size=18)
    styling.save_style(v1["id"], look)
    assert styling.saved_style(v1["id"]) == look and styling.saved_style(v2["id"]) == look
    assert styling.style_for(v2["id"]) == look


def test_saved_style_before_the_style_column_exists(monkeypatch):
    def no_column(*args):
        raise psycopg.errors.UndefinedColumn('column "style" does not exist')

    monkeypatch.setattr(styling.db, "one", no_column)
    assert styling.saved_style("dg_x") is None
    assert styling.style_for("dg_x") == styling.DEFAULT_STYLE


def test_saved_style_read_as_json_or_as_a_mapping(monkeypatch):
    look = dict(styling.DEFAULT_STYLE, font_size=18)
    monkeypatch.setattr(styling.db, "one", lambda *args: {"style": look})
    assert styling.saved_style("dg_x") == look
    monkeypatch.setattr(styling.db, "one", lambda *args: {"style": '{"font_size": 18}'})
    assert styling.saved_style("dg_x") == {"font_size": 18}
    monkeypatch.setattr(styling.db, "one", lambda *args: None)
    assert styling.saved_style("dg_x") is None


def test_unknown_engine_source_is_drawn_unchanged():
    assert styling.apply_style("A -> B", "ditaa", styling.DEFAULT_STYLE, "class") == "A -> B"


# ---------------------------------------------------------------------------- core/traceability.py


def test_added_relation_with_a_missing_end_is_ignored():
    node = {"element_id": "c1", "kind": "class", "label": "Book", "statement_ids": []}
    root = traceability.shape({"elements": [node]}, [])
    current = traceability.shape({"elements": [node]}, [("r1", "association", "c1", "c_gone", None)])
    assert traceability.drift_warnings(root, current, {}) == []


def test_naming_lists_a_diagram_once_per_label():
    els = [{"model_item_id": "it_1", "label": "Book"}, {"model_item_id": "it_1", "label": "Book"},
           {"model_item_id": "it_1", "label": "   "}, {"label": "No item"}]
    issues = traceability.naming_issues([
        {"id": "d1", "title": "Class", "version": 1, "elements": els},
        {"id": "d2", "title": "DFD", "elements": [{"model_item_id": "it_1", "label": "Title"}]},
    ])
    assert issues == [{"model_item_id": "it_1", "names": [
        {"label": "Book", "diagrams": [{"diagram_id": "d1", "title": "Class", "version": 1}]},
        {"label": "Title", "diagrams": [{"diagram_id": "d2", "title": "DFD", "version": None}]}]}]


def test_rename_keeps_non_text_spec_values():
    d = {"elements": [{"model_item_id": "it_1", "label": "Book"}], "svg": "<text>Book</text>",
         "plantuml_source": 'class "Book"', "spec": {"classes": [{"name": "Book", "order": 3, "abstract": None}]}}
    out = traceability.rename_in_diagram(d, "it_1", "Title")
    assert out["spec"] == {"classes": [{"name": "Title", "order": 3, "abstract": None}]}
    assert out["plantuml_source"] == 'class "Title"' and out["svg"] == "<text>Title</text>"


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
