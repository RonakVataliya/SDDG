"""White-box tests for the request paths the feature tests of the smaller routers leave out: admin, design, flags,
invitations, layout, members, statements, traceability and validation, plus the generation worker's crash after its
AI client opened. Runs against the Postgres in DATABASE_URL with throwaway users; the AI service is faked and
everything created is deleted at the end. Run: python tests_routers_coverage.py
"""
import asyncio
import importlib.util
import json
import os
import sys
import uuid
from pathlib import Path

import psycopg
import pytest
from dotenv import load_dotenv

load_dotenv()
os.environ["DEV_AUTH_BYPASS"] = "true"

from fastapi import HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import routers.design as design  # noqa: E402
import routers.integrated as integrated  # noqa: E402
import routers.invitations as invitations  # noqa: E402
from core import db, invites  # noqa: E402
from core.auth import User, get_current_user  # noqa: E402
from main import app  # noqa: E402
from routers.layout import activity_lines, lines  # noqa: E402

API = "/api/v1"
TAG = uuid.uuid4().hex[:8]
OWNER = f"rcov-owner-{TAG}@example.com"
GUEST = f"rcov-guest-{TAG}@example.com"
ADMIN = User(f"dev:rcov-admin-{TAG}@example.com", f"rcov-admin-{TAG}@example.com", True)
H = {"Authorization": f"Bearer mock-token:{OWNER}"}
GUEST_H = {"Authorization": f"Bearer mock-token:{GUEST}"}
UC_SPEC = {"usecases": [{"id": "UC-1", "name": "Check Orders"}], "associations": [], "includes": [], "extends": []}


def sql(query, *args):
    with psycopg.connect(os.environ["DATABASE_URL"], prepare_threshold=None) as c:
        cur = c.execute(query, args)
        return cur.fetchall() if cur.description else None


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c
    sql("DELETE FROM projects WHERE owner_id=%s", f"dev:{OWNER}")
    sql("DELETE FROM users WHERE id = ANY(%s)", [ADMIN.id, f"dev:{GUEST}", f"dev:target-{TAG}"])


@pytest.fixture
def pid(client):
    return client.post(f"{API}/projects", headers=H, json={"name": f"Routers {uuid.uuid4().hex[:6]}"}).json()["id"]


@pytest.fixture
def as_admin(client):
    db.get_user(ADMIN.email, ADMIN.id)
    sql("UPDATE users SET is_admin=true WHERE id=%s", ADMIN.id)
    app.dependency_overrides[get_current_user] = lambda: ADMIN
    yield {"Authorization": "Bearer admin-token"}
    app.dependency_overrides.pop(get_current_user, None)


# ============================================================================ integrated: generation worker


def test_generation_crash_after_the_client_opened_is_left_to_the_inner_handler(monkeypatch):
    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

    async def crash(*args):
        raise RuntimeError("bug in the generation code")

    monkeypatch.setattr(integrated.httpx, "AsyncClient", Client)
    monkeypatch.setattr(integrated, "_run_generation", crash)
    monkeypatch.setattr(integrated, "fail_job", lambda *a: pytest.fail("the inner handler records failures"))
    assert asyncio.run(integrated.generation_worker("job_x", "pr_x", ["class"])) is None


# ============================================================================ admin


def test_reactivating_an_active_user_changes_nothing(client, as_admin):
    target = f"dev:target-{TAG}"
    db.get_user(f"target-{TAG}@example.com", target)
    res = client.post(f"{API}/admin/users/{target}/reactivate", headers=as_admin)
    assert res.status_code == 200 and res.json()["status"] == "active"
    assert sql("SELECT count(*) FROM activity_log WHERE action='user.reactivated' AND target=%s", target)[0][0] == 0


# ============================================================================ design


def test_goal_with_a_reason_that_is_not_text_is_refused():
    with pytest.raises(HTTPException) as error:
        design._clean_goals({"goals": [{"name": "Reliability", "reason": 5}]}, set())
    assert (error.value.status_code, error.value.detail) == (422, "The design goals are not in the expected form.")


def test_draft_that_breaks_a_rule_fails_the_job_with_its_reason(monkeypatch):
    failed = []

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

    class AI:
        def __init__(self, *args):
            pass

        async def start(self, est_tokens):
            return None

    async def draft(ai, statements, model):
        return {"goals": []}

    async def store(pid, kind, content):
        raise HTTPException(422, "Choose 1 to 28 design goals.")

    monkeypatch.setattr(design.db, "get_statements", lambda pid: [{"id": "st_1", "text": "Fast."}])
    monkeypatch.setattr(design.db, "update_job", lambda *a, **k: None)
    monkeypatch.setattr(design.httpx, "AsyncClient", Client)
    monkeypatch.setattr(design, "AIJob", AI)
    monkeypatch.setattr(design, "design_model", lambda pid: {})
    monkeypatch.setattr(design, "KINDS", {**design.KINDS, "goals": design.KINDS["goals"]._replace(draft=draft)})
    monkeypatch.setattr(design, "store", store)
    monkeypatch.setattr(design, "fail_job", lambda job_id, message: failed.append(message))
    asyncio.run(design.draft_worker("job_x", "pr_x", "goals"))
    assert failed == ["Drafting failed: Choose 1 to 28 design goals."]


# ============================================================================ flags


def test_missing_flag_and_summary_with_repeated_types(client, pid):
    assert client.post(f"{API}/projects/{pid}/flags/fl_missing/resolve", headers=H).status_code == 404
    (sid,) = db.insert_statements(pid, [{"text": "The system should be fast and user friendly."}])
    db.save_flags(pid, [{"statement_id": sid, "type": "ambiguous", "reason": "fast", "trigger_text": "fast"},
                        {"statement_id": sid, "type": "ambiguous", "reason": "user friendly", "trigger_text": "user friendly"}], [sid])
    (row,) = client.get(f"{API}/projects/{pid}/flags/summary", headers=H).json()
    assert (row["total"], row["open"], row["types"]) == (2, 2, ["ambiguous"])


# ============================================================================ invitations


def test_admin_invite_does_not_notify_the_inviter(client, pid, as_admin, monkeypatch):
    told = []
    owner_id = f"dev:{OWNER}"
    # The inviter became an Owner between the two role reads (a concurrent role change): not told about their own act.
    monkeypatch.setattr(invites, "owner_ids", lambda project_id: [ADMIN.id, owner_id])
    monkeypatch.setattr(invitations, "notify", lambda user_id, type, payload: told.append((user_id, type)))
    res = client.post(f"{API}/projects/{pid}/invitations", headers=as_admin,
                      json={"email": f"someone-{TAG}@example.com", "role": "viewer"})
    assert res.status_code == 201
    assert told == [(owner_id, "admin_invited")]


def test_used_invitation_of_someone_removed_since(client, pid):
    inv = client.post(f"{API}/projects/{pid}/invitations", headers=H, json={"email": GUEST, "role": "editor"}).json()
    assert client.post(f"{API}/invitations/{inv['id']}/accept", headers=GUEST_H).json()["role"] == "editor"
    assert client.post(f"{API}/invitations/{inv['id']}/accept", headers=GUEST_H).status_code == 200  # opens it again
    assert client.delete(f"{API}/projects/{pid}/members/dev:{GUEST}", headers=H).status_code == 204
    res = client.post(f"{API}/invitations/{inv['id']}/accept", headers=GUEST_H)
    assert res.status_code == 410 and res.json()["detail"] == "This invitation was already used."


# ============================================================================ layout


def test_activity_lines_edge_cases():
    act = lambda i: {"id": i, "label": i}  # noqa: E731
    spec = {"steps": [
        {"kind": "action"},  # no action: nothing to connect
        {"kind": "loop", "branches": [{"actions": []}]},  # empty loop: skipped
        {"action": act("a1")},
        {"kind": "loop", "branches": [{"actions": [act("a2")]}]},  # one action after a1: no line back to itself
        {"kind": "fork", "branches": [{"actions": []}, {"actions": [act("a3")]}]},  # an empty fork branch adds nothing
        {"kind": "decision", "question": "Paid?", "branches": [{"condition": "no", "ends_flow": True}]},
        {"action": act("a4")},
    ]}
    assert activity_lines(spec) == [("flow-a1-a2", "flow", "a1", "a2", None), ("flow-a2-a3", "flow", "a2", "a3", None)]


def test_lines_of_an_unknown_diagram_type():
    assert lines("package", {"anything": []}) == []


def test_layout_hides_lines_to_unknown_elements_and_refuses_non_numbers(client, pid):
    spec = dict(UC_SPEC, associations=[{"actor_id": "it_gone", "usecase_id": "UC-1"}])
    d = db.create_diagram(pid, "use_case", "Shop · Use Case", "<svg/>", [], [], plantuml_source="@startuml\n@enduml",
                          spec=spec)
    view = client.get(f"{API}/diagrams/{d['id']}/layout", headers=H).json()
    assert [e["id"] for e in view["elements"]] == ["UC-1"] and view["lines"] == []
    body = json.dumps({"positions": {"UC-1": {"x": float("nan"), "y": 0}}})
    res = client.post(f"{API}/diagrams/{d['id']}/layout", headers={**H, "Content-Type": "application/json"},
                      content=body)
    assert res.status_code == 422 and res.json()["detail"] == "Positions must be numbers."


# ============================================================================ members


def test_members_router_without_the_activity_module(monkeypatch):
    monkeypatch.setitem(sys.modules, "core.activity", None)
    path = Path(__file__).resolve().parent / "routers" / "members.py"
    spec = importlib.util.spec_from_file_location("members_without_activity", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.log_event("pr_x", "u", "role.changed", "m") is None


def test_setting_the_same_role_logs_nothing(client, pid):
    me = f"dev:{OWNER}"
    res = client.patch(f"{API}/projects/{pid}/members/{me}", headers=H, json={"role": "owner"})
    assert res.status_code == 200
    assert sql("SELECT count(*) FROM activity_log WHERE project_id=%s AND action='role.changed'", pid)[0][0] == 0


# ============================================================================ statements


def test_unknown_statement_label_is_refused(client, pid):
    res = client.post(f"{API}/projects/{pid}/statements", headers=H, json={"text": "Log in.", "label": "wish"})
    assert res.status_code == 422 and res.json()["detail"].startswith("Label must be one of:")


# ============================================================================ traceability


def test_drift_with_an_unreadable_spec_and_a_version_loop(client, pid):
    bad = {"classes": [{"id": "c1", "name": "Book"}], "relations": [{"id": "r1"}]}  # no ends: lines() cannot read it
    el = [{"element_id": "c1", "kind": "class", "label": "Book", "statement_ids": []}]
    v1 = db.create_diagram(pid, "class", "Shop · Class", "<svg/>", el, [], spec=bad)
    v2 = db.create_diagram(pid, "class", "Shop · Class", "<svg/>", el, [], spec=bad, parent_id=v1["id"])
    sql("UPDATE diagrams SET parent_id=%s WHERE id=%s", v2["id"], v1["id"])  # a damaged history: v1 <-> v2
    res = client.get(f"{API}/diagrams/{v2['id']}/drift", headers=H).json()
    assert res == {"baseline_id": v1["id"], "warnings": []}


def test_apply_naming_also_renames_the_project_item(client, pid):
    item_id = db.uid("it")
    db.add_system_items(pid, [{"id": item_id, "category": "entity", "name": "Book", "statement_ids": []}])
    el = [{"element_id": "c1", "kind": "class", "label": "Book", "model_item_id": item_id, "statement_ids": []}]
    db.create_diagram(pid, "class", "Shop · Class", "<text>Book</text>", el, [], plantuml_source='class "Book"',
                      spec={"classes": [{"id": "c1", "name": "Book"}], "relations": []})
    res = client.post(f"{API}/projects/{pid}/traceability/naming/apply", headers=H,
                      json={"model_item_id": item_id, "name": "Title"})
    assert res.status_code == 200, res.text
    (item,) = db.get_items(pid)
    assert (item["name"], item["origin"]) == ("Title", "user-edited")


# ============================================================================ validation


def test_warning_without_a_suggested_fix_cannot_be_fixed(client, pid):
    d = db.create_diagram(pid, "use_case", "Shop · Use Case", "<svg/>", [], [], plantuml_source="@startuml\n@enduml",
                          spec=UC_SPEC)
    res = client.post(f"{API}/diagrams/{d['id']}/validation/fix", headers=H, json={"warning_id": "no_actor:UC-1"})
    assert res.status_code == 409 and res.json()["detail"] == "No suggested fix. Edit the diagram instead."


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
