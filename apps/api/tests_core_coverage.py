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
    assert "<tr><th>Archived</th><td>20 Nov 2026, 09:30 UTC by o@example.com</td></tr>" in page
    assert "No requirements yet." in page and "No analysis diagrams yet." in page and "No open flags." in page
    assert "Shop &lt;b&gt;" in page and "<b>–</b>requirements with a ready test case" in page
    for text in ("No system design yet.", "No object design yet.", "No test cases yet.", "No source documents.",
                 "No Use Case diagram yet", "No actors identified yet.", "No domain terms extracted yet.",
                 "Document status</th><td>Draft", "List of figures"):
        assert (text in page) != (text == "List of figures"), text
    assert reporting._when(None) == ""


def _svg_diagram(dtype, title, sids=("s1",)):
    return {"type": dtype, "title": title, "version": 1, "statement_ids": list(sids), "svg": "<svg/>"}


def test_report_as_a_full_srs():
    now = dt.datetime(2026, 11, 20, 9, 30, tzinfo=dt.timezone.utc)
    project = {"name": "Clinic", "client_name": "City Clinic", "contact_email": "c@clinic.example",
               "archived_at": None, "confirmed_at": now}

    def row(sid, ref, label, flags=(), diagrams=({"type": "use_case"},)):
        return {"id": sid, "ref": ref, "text": f"text {ref}", "label": label, "source": "srs.pdf",
                "diagrams": list(diagrams), "open_flags": list(flags), "tests": None}

    rows = [row("s1", "R-001", "functional"), row("s2", "R-002", "non-functional", ["ambiguous"]),
            row("s3", "R-003", "constraint", diagrams=()), row("s4", "R-004", None)]
    cov = {"rows": rows, "with_tests": None, "with_diagrams": 3, "total": 4, "with_open_flags": 1,
           "not_represented": 1, "not_represented_refs": ["R-003"]}
    diagrams = [_svg_diagram(t, f"Clinic · {t}") for t in
                ("use_case", "sequence", "class", "dfd", "brand_new", "package", "subsystem_component", "deployment")]
    flags = [{"statement_ref": "R-002", "type": "ambiguous", "reason": "Vague.", "question": "How fast?"},
             {"statement_ref": "R-002", "type": "incomplete", "reason": "Missing.", "question": None}]
    use_cases = [{"name": "Book visit", "actors": ["Patient"], "statement_ids": ["s1"], "flows": [
        {"kind": "basic", "text": "Patient books."}, {"kind": "exception", "text": "Slot taken."}]}] + [
        {"name": f"uC {n}", "actors": [], "statement_ids": [], "flows": []} for n in range(13)]
    subs = [{"id": "ui", "name": "UI", "description": "", "layer": 1, "services": [{"name": "Screens", "operations": []}],
             "classes": ["Visit"], "depends_on": ["db", "gone"], "statement_ids": ["s1"]},
            {"id": "db", "name": "Store", "description": "Keeps data.", "layer": 2, "services": [], "classes": [],
             "depends_on": [], "statement_ids": ["s3"]}]
    sections = {
        "goals": {"status": "confirmed", "content": {"goals": [{"name": "Reliability", "reason": "", "statement_ids": ["s1"]}],
                  "trade_offs": [{"pair": "Cost vs. Robustness", "chosen": "Cost", "reason": ""}]},
                  "derived": {"conflicts": [{"a": "Efficiency", "b": "Portability", "pair": "Efficiency vs. Portability"},
                                            {"a": "A", "b": "B"}, {"pair": "Cost vs. Robustness", "a": "", "b": ""}]}},
        "decomposition": {"status": "confirmed", "content": {"architecture": "open", "style": "mvc", "subsystems": subs},
                          "derived": {"warnings": [{"message": "Too <many> layers."}]}},
        "object_design": {"status": "confirmed", "content": {
            "nodes": [{"id": "pc", "name": "PC", "kind": "device", "subsystem_ids": ["ui"]},
                      {"id": "srv", "name": "Server", "kind": "execution_environment", "subsystem_ids": []}],
            "links": [{"source": "pc", "target": "srv", "label": ""}],
            "reuse": [{"subsystem_id": "db", "component": "PostgreSQL", "pattern": "", "mechanism": ""}]},
            "derived": {"warnings": [{"message": "Store runs on no node."}]}}}
    cases = [
        {"number": "TC-001", "statement_id": "s1", "statement_ref": "R-001", "title": "Book", "kind": "positive",
         "technique": "Use case flow", "priority": "high", "status": "ready", "kept": True, "preconditions": [],
         "steps": ["Open.", "Book."], "expected": "Booked.", "freshness": "current", "last_result": "pass"},
        {"number": "TC-002", "statement_id": "s2", "statement_ref": "R-002", "title": "Slow", "kind": "edge",
         "technique": None, "priority": "low", "status": "draft", "kept": True, "steps": [], "expected": None,
         "freshness": "out_of_date", "last_result": None},
        {"number": "TC-003", "statement_id": "s2", "statement_ref": "R-002", "title": "Gone", "kind": "edge",
         "technique": "x", "priority": "low", "status": "draft", "kept": False, "steps": [], "last_result": None},
        {"number": "TC-004", "statement_id": "s1", "statement_ref": "R-001", "title": "Fail", "kind": "negative",
         "technique": "x", "priority": "low", "status": "ready", "kept": True, "steps": [], "last_result": "fail"},
    ]
    extra = {"members": [{"user_id": "u1", "email": "o@x.example", "role": "owner"},
                         {"user_id": "dev:v", "email": None, "role": "viewer"}],
             "cases": cases,
             "stories": [{"ref": "S-1", "role": "a patient", "goal": "to book", "reason": None, "priority": None,
                          "estimate": None, "status": None, "statement_ids": ["s1"]},
                         {"ref": "S-2", "role": "a nurse", "goal": "to see", "reason": "I plan", "priority": "high",
                          "estimate": 2, "status": "in_progress", "statement_ids": []}],
             "items": [{"category": "actor", "name": "Patient", "description": "Books visits."},
                       {"category": "entity", "name": "Visit", "description": None},
                       {"category": "process", "name": "Book visit"}]}
    page = reporting.report_html(project, cov, diagrams, flags, dt.date(2026, 11, 22), use_cases, sections, extra)
    for text in ("Document status</th><td>Baselined", "Prepared by</th><td>o@x.example", "<td>dev:v</td><td>Viewer</td>",
                 "City Clinic · c@clinic.example", "[1]</td><td>srs.pdf", "model/view/controller system of 2 subsystems",
                 "; and more (see section 3).", "uC 0", "UC-14", "Patient</td><td>Books visits.",
                 "Constraint</th>", "R-003</span></td><td>text R-003", "As a patient, I want to book.",
                 "As a nurse, I want to see, so that I plan.", "In progress", "Patient books.",
                 "Slot taken.", "Domain class", "Glossary", "Too &lt;many&gt; layers.", "Efficiency vs. Portability",
                 "A vs. B", "Open architecture", "Layer 1: UI, Layer 2: Store", "Store runs on no node.",
                 "PostgreSQL", "Communication links", "Execution environment", "2 ready, 1 draft",
                 "1 passed, 1 failed.", "Draft (out of date)", "Not run", "TC-001 Book", "Expected result",
                 "UC-01", "Use Case", "Clinic · brand_new", "Figure 8.", "How fast?", "Missing.", "R-001</span></td><td>Functional",
                 "<b>1</b>requirements with a ready test case", "Unclassified", "Other requirements", "User stories"):
        assert text in page, text
    assert "Gone" not in page and "Cost vs. Robustness" in page  # a discarded draft is left out
    assert page.index("Figure 5.") < page.index('id="s5"') < page.index("Figure 6.")  # new types: additional diagrams
    only_goals = {"goals": {"status": "draft", "content": {"goals": sections["goals"]["content"]["goals"]},
                            "derived": sections["goals"]["derived"]}}
    no_tests = reporting.report_html(project, cov, [], [], dt.date(2026, 11, 22), [], only_goals, {"cases": [cases[1]]})
    assert "none recorded yet." in no_tests and "design in progress" in no_tests
    assert "Design goals (draft)" in no_tests and "no decision yet: Efficiency vs. Portability; A vs. B; Cost vs." in no_tests
    unconfirmed = reporting.report_html(project | {"confirmed_at": None, "client_name": None, "contact_email": None},
                                        cov | {"rows": rows[:1]}, [], [], dt.date(2026, 11, 22))
    assert "No non-functional requirements." in unconfirmed and "No requirement is classified as a constraint." in unconfirmed
    assert "No client set" in unconfirmed and "Other requirements" not in unconfirmed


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
