"""Use case flows (POST /tests/use-case-flows): validation of the LLM output and the HTTP contract, LLM faked."""
from fastapi.testclient import TestClient

import app.services.testgen_service as svc
from app.main import app
from app.schemas.testgen import Flow, UseCaseFlows, UseCaseFlowsLLMOutput, UseCaseFlowsRequest, UseCaseInput

SALE = UseCaseInput(name="Handle sale", actors=["Cashier"], requirements=[{"id": "R-001", "text": "The cashier sells items."}])
DELIVER = UseCaseInput(name="Deliver item", requirements=[{"id": "R-001", "text": "The cashier sells items."}])


class FakeAI:
    def __init__(self, output):
        self.output, self.prompt = output, ""

    def structured_extract(self, *, node_name, system_prompt, user_content, schema):
        assert schema is UseCaseFlowsLLMOutput and node_name == "use_case_flows"
        self.prompt = user_content
        return self.output, {"duration_seconds": 0.2, "attempts": 1, "model": "fake"}


def flow(kind, text):
    return Flow(kind=kind, text=text)


def test_flows_are_capped_per_kind_and_each_use_case_gets_its_own(monkeypatch):
    out = UseCaseFlowsLLMOutput(use_cases=[
        UseCaseFlows(name="Handle sale", flows=[
            flow("basic", " Cashier scans and the customer pays. "), flow("basic", "Second basic."),
            flow("alternate", "Card declined."), flow("alternate", " "), flow("alternate", "Coupon expired."),
            flow("alternate", "Third alternate."), flow("exception", "Payment service down."),
            flow("exception", "Printer jam.")]),
        UseCaseFlows(name="Handle sale", flows=[flow("basic", "duplicate entry")]),
        UseCaseFlows(name="Deliver item", flows=[flow("alternate", "Address missing.")]),
        UseCaseFlows(name="Refund", flows=[flow("basic", "x")]),
    ])
    fake = FakeAI(out)
    monkeypatch.setattr(svc, "get_ai_service", lambda: fake)
    result = svc.run_use_case_flows(UseCaseFlowsRequest(use_cases=[SALE, DELIVER]))
    assert "use case: Handle sale\nactors: Cashier\nrequirement R-001" in fake.prompt and "actors: none" in fake.prompt
    sale, deliver = result.use_cases
    assert [(f.kind.value, f.text) for f in sale.flows] == [
        ("basic", "Cashier scans and the customer pays."), ("alternate", "Card declined."),
        ("alternate", "Coupon expired."), ("exception", "Payment service down.")]
    assert [f.text for f in deliver.flows] == ["Address missing."]
    assert result.errors == ["Deliver item: no basic flow returned", "dropped flows for unknown use case Refund"]
    assert result.metadata.model_used == "fake"


def test_missing_use_case_is_reported(monkeypatch):
    monkeypatch.setattr(svc, "get_ai_service", lambda: FakeAI(UseCaseFlowsLLMOutput(use_cases=[])))
    result = svc.run_use_case_flows(UseCaseFlowsRequest(use_cases=[SALE]))
    assert result.use_cases == [] and result.errors == ["Handle sale: no flows returned"]


def test_endpoint_contract(monkeypatch):
    out = UseCaseFlowsLLMOutput(use_cases=[UseCaseFlows(name="Handle sale", flows=[flow("basic", "Pays.")])])
    monkeypatch.setattr(svc, "get_ai_service", lambda: FakeAI(out))
    client = TestClient(app)
    ok = client.post("/api/v1/tests/use-case-flows", json={"use_cases": [SALE.model_dump()]})
    assert ok.status_code == 200, ok.text
    assert ok.json()["use_cases"][0]["flows"] == [{"kind": "basic", "text": "Pays."}]
    six = [{**SALE.model_dump(), "name": f"UC {i}"} for i in range(6)]
    assert client.post("/api/v1/tests/use-case-flows", json={"use_cases": six}).status_code == 422
