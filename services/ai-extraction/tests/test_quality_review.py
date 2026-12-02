"""The AI review of the rule-based quality findings and the rewrite from the author's answer (LLM faked)."""
from fastapi.testclient import TestClient

import app.services.quality_review as qr
from app.llm.limiter import AIBusy
from app.main import app
from app.schemas.quality import (FindingReview, FoundConflict, QualityCheckRequest, QualityFlag, QualityReviewLLMOutput,
                                 RewriteOutput, RewriteRequest)

REQS = [{"id": "R-001", "text": "The system shall respond quickly."},
        {"id": "R-002", "text": "The manager shall set the daily menu."},
        {"id": "R-003", "text": "The manager shall enable or disable menu items."},
        {"id": "R-004", "text": "Orders close at 11:00."},
        {"id": "R-005", "text": "Orders close at noon."}]


class FakeAI:
    def __init__(self, output=None, error=None, budget=None):
        self.output, self.error, self.calls = output, error, []
        if budget:
            self.content_budget = lambda *a: budget

    def structured_extract(self, *, node_name, system_prompt, user_content, schema):
        self.calls.append((node_name, user_content))
        if self.error:
            raise self.error
        return self.output, {}


def flag(rid, type_="ambiguous", msg="m", related=(), fix=None):
    return QualityFlag(requirement_id=rid, type=type_, message=msg, related_requirement_ids=list(related), suggested_fix=fix)


def use(monkeypatch, ai):
    monkeypatch.setattr(qr, "get_ai_service", lambda: ai)
    return ai


def test_review_keeps_rewords_drops_and_adds_conflicts(monkeypatch):
    found = [flag("R-001", msg="Vague: 'quickly'", fix="The system shall respond within 2 seconds."),
             flag("R-002", "conflict", related=["R-003"]), flag("R-003", "conflict", related=["R-002"]),
             flag("R-004", "incomplete", fix="kept as found")]
    ai = use(monkeypatch, FakeAI(QualityReviewLLMOutput(
        reviews=[FindingReview(index=1, keep=True, reason=" 'quickly' is not measurable. ", question="How fast?", rewrite=""),
                 FindingReview(index=2, keep=False), FindingReview(index=3, keep=False)],
        conflicts=[FoundConflict(requirement_id="R-004", related_requirement_id="R-005", reason="11:00 vs noon.", question="Which?"),
                   FoundConflict(requirement_id="R-005", related_requirement_id="R-004", reason="again"),  # same pair
                   FoundConflict(requirement_id="R-004", related_requirement_id="R-004", reason="itself"),
                   FoundConflict(requirement_id="R-004", related_requirement_id="R-999", reason="unknown id"),
                   FoundConflict(requirement_id="R-001", related_requirement_id="R-002", reason=" ")])))
    flags, reviewed = qr.review(QualityCheckRequest(requirements=REQS), found)
    assert reviewed and "Findings:\n1. R-001 [ambiguous] Vague: 'quickly'" in ai.calls[0][1]
    assert "Do not look for new conflicts" not in ai.calls[0][1]
    assert [(f.requirement_id, f.type.value, f.message, f.question, f.suggested_fix, f.related_requirement_ids) for f in flags] == [
        ("R-001", "ambiguous", "'quickly' is not measurable.", "How fast?", None, []),  # the rules' blind fix is gone
        ("R-004", "incomplete", "m", None, "kept as found", []),  # not reviewed: as the rules found it
        ("R-004", "conflict", "11:00 vs noon.", "Which?", None, ["R-005"]),
        ("R-005", "conflict", "11:00 vs noon.", "Which?", None, ["R-004"])]


def test_review_rewrite_and_empty_reason(monkeypatch):
    use(monkeypatch, FakeAI(QualityReviewLLMOutput(reviews=[
        FindingReview(index=1, keep=True, reason="", question="", rewrite="The system shall respond in 2 s."),
        FindingReview(index=2, keep=True, rewrite="The manager shall set the daily menu.")])))  # unchanged: no fix
    flags, _ = qr.review(QualityCheckRequest(requirements=REQS), [flag("R-001", msg="rules"), flag("R-002")])
    assert [(f.message, f.question, f.suggested_fix) for f in flags] == [
        ("rules", None, "The system shall respond in 2 s."), ("m", None, None)]


def test_new_conflicts_are_capped(monkeypatch):
    pairs = [("R-001", "R-002"), ("R-001", "R-003"), ("R-001", "R-004"), ("R-001", "R-005"), ("R-002", "R-003"),
             ("R-002", "R-004")]
    use(monkeypatch, FakeAI(QualityReviewLLMOutput(conflicts=[
        FoundConflict(requirement_id=a, related_requirement_id=b, reason="x") for a, b in pairs])))
    flags, _ = qr.review(QualityCheckRequest(requirements=REQS), [])
    assert len(flags) == 2 * qr.MAX_NEW_CONFLICTS


def test_scoped_review_leaves_the_rest_and_finds_no_new_conflicts(monkeypatch):
    other = flag("R-002")
    ai = use(monkeypatch, FakeAI(QualityReviewLLMOutput(
        reviews=[FindingReview(index=1, keep=False)],
        conflicts=[FoundConflict(requirement_id="R-004", related_requirement_id="R-005", reason="x")]), budget=600))
    flags, reviewed = qr.review(QualityCheckRequest(requirements=REQS, scope=["R-001"]), [flag("R-001"), other])
    assert reviewed and flags == [other] and "Do not look for new conflicts" in ai.calls[0][1]
    # Nothing in scope to review: no call at all.
    calls = len(ai.calls)
    assert qr.review(QualityCheckRequest(requirements=REQS, scope=["R-003"]), [other]) == ([other], False)
    assert len(ai.calls) == calls


def test_review_falls_back_to_the_rules_when_the_ai_cannot(monkeypatch):
    use(monkeypatch, FakeAI(error=AIBusy("groq", 3)))
    found = [flag("R-001", fix="The system shall respond within 2 seconds.")]
    assert qr.review(QualityCheckRequest(requirements=REQS), found) == (found, False)


def test_rewrite_uses_the_answer(monkeypatch):
    ai = use(monkeypatch, FakeAI(RewriteOutput(text="  The system shall respond\\n within 2 seconds. ".replace("\\n", "\n"))))
    req = RewriteRequest(requirement="Orders close at 11:00.", type="conflict", reason="11:00 vs noon", question="Which?",
                         answer="Noon is right.", related="Orders close at noon.")
    assert qr.rewrite(req) == "The system shall respond within 2 seconds."
    assert "The other requirement: Orders close at noon." in ai.calls[0][1] and "Author's answer: Noon is right." in ai.calls[0][1]
    ai.output = RewriteOutput(text=" ")
    try:
        qr.rewrite(req.model_copy(update={"related": None}))
    except ValueError:
        pass
    else:
        raise AssertionError("an empty rewrite must fail")


def test_endpoints(monkeypatch):
    client = TestClient(app)
    use(monkeypatch, FakeAI(QualityReviewLLMOutput(reviews=[FindingReview(index=1, keep=False)])))
    plain = client.post("/api/v1/quality/check", json={"requirements": REQS[:1]}).json()
    assert plain["reviewed"] is False and plain["total_flags"] == 1
    reviewed = client.post("/api/v1/quality/check", json={"requirements": REQS[:1], "review": True}).json()
    assert reviewed["reviewed"] is True and reviewed["total_flags"] == 0 and reviewed["summary"]["ambiguous"] == 0

    body = {"requirement": "R", "type": "ambiguous", "answer": "A"}
    use(monkeypatch, FakeAI(RewriteOutput(text="Better.")))
    assert client.post("/api/v1/quality/rewrite", json=body).json() == {"text": "Better."}
    use(monkeypatch, FakeAI(error=AIBusy("groq", 3)))
    assert client.post("/api/v1/quality/rewrite", json=body).status_code == 429
    use(monkeypatch, FakeAI(RewriteOutput(text="")))
    r = client.post("/api/v1/quality/rewrite", json=body)
    assert (r.status_code, r.json()["detail"]) == (503, "The AI could not write the rewrite. Try again.")
