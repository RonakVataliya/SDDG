"""White-box tests for the Tests feature paths the end-to-end test (tests_testing.py) does not reach: request checks
on conditions, criteria, step jobs and runs, hand-written cases, steps the AI answers badly, and a few storage helpers
in core/testing_db.py.

Runs against the Postgres in DATABASE_URL with a throwaway user. The AI service is replaced by tests_testing.py's
fake (its plain-code engine runs locally), so nothing leaves the machine. Run: python tests_testing_coverage.py
"""
import os
import uuid

import psycopg
import pytest
from dotenv import load_dotenv

load_dotenv()
os.environ["DEV_AUTH_BYPASS"] = "true"

from fastapi import HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import routers.integrated as integrated  # noqa: E402
import tests_integration  # noqa: E402
import tests_testing  # noqa: E402
from core import db  # noqa: E402
from core import testing_db as tdb  # noqa: E402
from main import app  # noqa: E402
from routers import testing_cases  # noqa: E402

API = "/api/v1"
EMAIL = f"tcov-{uuid.uuid4().hex[:8]}@example.com"
USER_ID = f"dev:{EMAIL}"
H = {"Authorization": f"Bearer mock-token:{EMAIL}"}


class StepsAI(tests_testing.FakeTestsAI):
    """Answers steps for a case it was not asked about and for one case without steps; only the rest are saved."""

    async def post(self, url, **kwargs):
        if url.endswith("/tests/steps"):
            cases = kwargs["json"]["cases"]
            answer = [{"case_id": "tc_not_asked", "steps": ["x"], "expected_result": "x"},
                      {"case_id": cases[0]["case_id"], "steps": [], "expected_result": "x"}]
            answer += [{"case_id": c["case_id"], "preconditions": None, "steps": ["Open", "Book"],
                        "expected_result": "Done."} for c in cases[1:]]
            return tests_integration.FakeResponse({"cases": answer, "errors": [], "metadata": {}})
        return await super().post(url, **kwargs)


class BrokenStepsAI(tests_testing.FakeTestsAI):
    async def post(self, url, **kwargs):
        if url.endswith("/tests/steps"):
            raise tests_testing.integrated.httpx.ConnectError("AI down")
        return await super().post(url, **kwargs)


@pytest.fixture(scope="module")
def client():
    original = integrated.httpx.AsyncClient
    integrated.httpx.AsyncClient = tests_testing.FakeTestsAI
    try:
        with TestClient(app) as c:
            yield c
    finally:
        integrated.httpx.AsyncClient = original
        with psycopg.connect(os.environ["DATABASE_URL"], prepare_threshold=None) as conn:
            conn.execute("DELETE FROM projects WHERE owner_id=%s", (USER_ID,))
            conn.execute("DELETE FROM consents WHERE user_id=%s", (USER_ID,))


@pytest.fixture(scope="module")
def designed(client):
    """A project whose booking requirement has criteria, conditions and draft cases, and a vague second one."""
    pid = client.post(f"{API}/projects", headers=H, json={"name": "Tests coverage"}).json()["id"]
    r1, r2 = db.insert_statements(pid, [{"text": tests_testing.BOOKING}, {"text": tests_testing.SLOW}])
    tests_testing.use_case(pid, "Book appointment", [r1, r2], [("basic", "The booking is confirmed."),
                                                               ("alternate", "The slot is taken.\nPick another slot."),
                                                               ("precondition", "The patient is registered.")])
    client.post(f"{API}/me/consent", headers=H, json={"policy_version": integrated.POLICY_VERSION})
    job = client.post(f"{API}/projects/{pid}/tests/criteria-jobs", headers=H, json={"statement_ids": [r1, r2]}).json()
    assert client.get(f"{API}/jobs/{job['id']}", headers=H).json()["status"] == "succeeded"
    design = client.get(f"{API}/projects/{pid}/tests/requirements/{r1}", headers=H).json()
    return {"pid": pid, "r1": r1, "r2": r2, "t": f"{API}/projects/{pid}/tests",
            "conditions": {c["name"]: c for c in design["conditions"]}, "criteria": design["criteria"]}


def without_consent(client):
    with psycopg.connect(os.environ["DATABASE_URL"], prepare_threshold=None) as conn:
        conn.execute("DELETE FROM consents WHERE user_id=%s", (USER_ID,))


def with_consent(client):
    client.post(f"{API}/me/consent", headers=H, json={"policy_version": integrated.POLICY_VERSION})


# ---------------------------------------------------------------------------- design


def test_unknown_requirement_and_unknown_statement_in_a_job(client, designed):
    t = designed["t"]
    assert client.get(f"{t}/requirements/st_missing", headers=H).status_code == 404
    res = client.post(f"{t}/criteria-jobs", headers=H, json={"statement_ids": [designed["r1"], "st_missing"]})
    assert res.status_code == 422 and "no longer exists" in res.json()["detail"]


def test_condition_edit_checks(client, designed):
    t, conds = designed["t"], designed["conditions"]
    assert client.patch(f"{t}/conditions/tc_missing", headers=H, json={"min": 1}).status_code == 404
    res = client.patch(f"{t}/conditions/{conds['held']['id']}", headers=H, json={"min": -1})
    assert res.status_code == 422 and res.json()["detail"] == "A count cannot go below zero."
    res = client.patch(f"{t}/conditions/{conds['days_ahead']['id']}", headers=H, json={"min": 40, "max": 30})
    assert res.status_code == 422 and "lower limit" in res.json()["detail"]


def test_set_condition_edit_drops_invalid_values_that_became_valid(client, designed):
    t, cond = designed["t"], designed["conditions"]["type"]
    res = client.patch(f"{t}/conditions/{cond['id']}", headers=H,
                       json={"values": [" Consultation ", "Surgery", "Consultation", ""],
                             "invalid_values": ["Surgery", "Massage"], "min": 5})
    assert res.status_code == 200, res.text
    edited = next(c for c in res.json()["conditions"] if c["id"] == cond["id"])
    assert (edited["values"], edited["invalid_values"]) == (["Consultation", "Surgery"], ["Massage"])
    assert edited["min"] is None and edited["max"] is None  # a set has no limits


def test_criterion_edit(client, designed):
    t, crit = designed["t"], designed["criteria"][0]
    body = {"given": " A patient ", "when": "they book", "then": "it is confirmed "}
    assert client.patch(f"{t}/criteria/cr_missing", headers=H, json=body).status_code == 404
    res = client.patch(f"{t}/criteria/{crit['id']}", headers=H, json=dict(body, when="   "))
    assert res.status_code == 422 and res.json()["detail"] == "Fill in Given, When and Then."
    res = client.patch(f"{t}/criteria/{crit['id']}", headers=H, json=body)
    assert res.json() == {"id": crit["id"], "given": "A patient", "when": "they book", "then": "it is confirmed"}
    assert tdb.get_criterion(designed["pid"], crit["id"])["then"] == "it is confirmed"


# ---------------------------------------------------------------------------- hand-written cases


def test_add_case_checks_and_success(client, designed):
    t = designed["t"]
    body = {"statement_id": designed["r1"], "title": " Book on the last day ", "kind": "edge", "priority": "high",
            "preconditions": ["Signed in", "  ", ""], "steps": ["Open booking", " "], "expected": " Confirmed "}
    res = client.post(f"{t}/cases", headers=H, json=dict(body, statement_id="st_missing"))
    assert res.status_code == 422 and res.json()["detail"] == "Pick the requirement this case tests."
    res = client.post(f"{t}/cases", headers=H, json=dict(body, steps=["  "]))
    assert res.status_code == 422 and "at least one step" in res.json()["detail"]

    case = client.post(f"{t}/cases", headers=H, json=body).json()
    assert (case["title"], case["status"], case["origin"]) == ("Book on the last day", "ready", "manual")
    assert (case["preconditions"], case["steps"], case["expected"]) == (["Signed in"], ["Open booking"], "Confirmed")


def test_case_edit_checks(client, designed):
    t = designed["t"]
    case = client.post(f"{t}/cases", headers=H, json={
        "statement_id": designed["r1"], "title": "Manual", "kind": "positive", "priority": "low",
        "steps": ["Open"], "expected": "Shown"}).json()
    url = f"{t}/cases/{case['id']}"
    assert client.patch(f"{t}/cases/tc_missing", headers=H, json={"kept": True}).status_code == 404
    res = client.patch(url, headers=H, json={"title": "   "})
    assert res.status_code == 422 and res.json()["detail"] == "The title cannot be empty."
    res = client.patch(url, headers=H, json={"steps": [" ", ""]})
    assert res.status_code == 422 and res.json()["detail"] == "A case needs at least one step."
    edited = client.patch(url, headers=H, json={"preconditions": [" Logged in ", ""], "steps": ["Open", "Check"],
                                                "expected": " Listed "}).json()
    assert (edited["preconditions"], edited["steps"], edited["expected"]) == (["Logged in"], ["Open", "Check"], "Listed")
    assert client.patch(url, headers=H, json={}).json() == edited  # nothing to change


def test_case_lookup_after_it_vanished():
    with pytest.raises(HTTPException) as error:
        testing_cases._case_or_404("pr_missing", "tc_missing")
    assert error.value.status_code == 404


# ---------------------------------------------------------------------------- AI request 2 and runs


def drafts(client, designed):
    return client.get(f"{designed['t']}/requirements/{designed['r1']}", headers=H).json()["drafts"]


def test_step_job_checks(client, designed):
    t = designed["t"]
    without_consent(client)
    res = client.post(f"{t}/step-jobs", headers=H, json={})
    assert res.status_code == 403 and res.json()["code"] == "consent_required"
    with_consent(client)
    res = client.post(f"{t}/step-jobs", headers=H, json={"case_ids": ["tc_not_a_draft"]})
    assert res.status_code == 409 and "no kept draft cases" in res.json()["detail"]


def test_steps_answered_for_unknown_or_without_steps_are_skipped(client, designed):
    asked = [d["id"] for d in drafts(client, designed)[:3]]
    integrated.httpx.AsyncClient = StepsAI
    try:
        job = client.post(f"{designed['t']}/step-jobs", headers=H, json={"case_ids": asked}).json()
    finally:
        integrated.httpx.AsyncClient = tests_testing.FakeTestsAI
    done = client.get(f"{API}/jobs/{job['id']}", headers=H).json()
    assert done["status"] == "succeeded" and done["progress"]["label"] == "Steps written for 2 of 3 cases"
    status = {c["id"]: c["status"] for c in client.get(f"{designed['t']}/cases", headers=H).json()}
    assert [status[i] for i in asked] == ["draft", "ready", "ready"]


def test_step_job_failure_is_recorded(client, designed):
    asked = [drafts(client, designed)[0]["id"]]
    integrated.httpx.AsyncClient = BrokenStepsAI
    try:
        job = client.post(f"{designed['t']}/step-jobs", headers=H, json={"case_ids": asked}).json()
    finally:
        integrated.httpx.AsyncClient = tests_testing.FakeTestsAI
    failed = client.get(f"{API}/jobs/{job['id']}", headers=H).json()
    assert failed["status"] == "failed" and failed["error"] == "Writing steps failed: the AI service is unreachable"


def test_run_needs_a_name_and_picked_cases(client, designed):
    t = designed["t"]
    res = client.post(f"{t}/runs", headers=H, json={"name": "   ", "mode": "all"})
    assert res.status_code == 422 and res.json()["detail"] == "Give the run a name."
    res = client.post(f"{t}/runs", headers=H, json={"name": "Sprint run", "mode": "pick", "case_ids": []})
    assert res.status_code == 422 and res.json()["detail"] == "Pick at least one case."


# ---------------------------------------------------------------------------- core/testing_db.py helpers


def test_storage_helpers(client, designed):
    pid, r1, r2 = designed["pid"], designed["r1"], designed["r2"]
    assert tdb.get_statement(pid, r1)["text"] == tests_testing.BOOKING
    assert tdb.get_statement(pid, "st_missing") is None
    # Flows come from the use cases whose first requirement this is, named after the use case (and a branch's
    # condition); a precondition is no flow.
    assert [f["text"] for f in tdb.get_flows(pid, r1)] == ["Book appointment", "Book appointment: The slot is taken."]
    assert tdb.get_flows(pid, r2) == []

    # A second question for a requirement with an open one updates it instead of adding another.
    first = tdb.save_untestable_flag(pid, r2, "How fast is fast?", "Loads in {answer}.")
    again = tdb.save_untestable_flag(pid, r2, "How many users, how fast?", None)
    assert first == again
    flag = db.get_flag(pid, first)
    assert (flag["question"], flag["suggested_fix"]) == ("How many users, how fast?", None)


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
