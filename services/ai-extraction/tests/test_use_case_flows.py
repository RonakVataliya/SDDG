"""Use case flows (POST /tests/use-case-flows): validation of the LLM output and the HTTP contract, LLM faked."""
from fastapi.testclient import TestClient

import app.services.testgen_service as svc
from app.main import app
from app.schemas.testgen import Branch, UseCaseDescription, UseCaseFlowsLLMOutput, UseCaseFlowsRequest, UseCaseInput

SALE = UseCaseInput(name="Handle sale", actors=["Cashier"], requirements=[{"id": "R-001", "text": "The cashier sells items."}])
DELIVER = UseCaseInput(name="Deliver item", requirements=[{"id": "R-001", "text": "The cashier sells items."}])


class FakeAI:
    def __init__(self, output):
        self.output, self.prompt = output, ""

    def structured_extract(self, *, node_name, system_prompt, user_content, schema):
        assert schema is UseCaseFlowsLLMOutput and node_name == "use_case_flows"
        self.prompt = user_content
        return self.output, {"duration_seconds": 0.2, "attempts": 1, "model": "fake"}


def branch(at, condition, *steps):
    return Branch(at_step=at, condition=condition, steps=list(steps))


def test_descriptions_become_capped_rows_and_each_use_case_gets_its_own(monkeypatch):
    out = UseCaseFlowsLLMOutput(use_cases=[
        UseCaseDescription(
            name="Handle sale", preconditions=[" Till is open. ", " ", "a", "b", "c"],
            basic_flow=["The cashier scans the items.", " ", " The customer pays. "],
            alternate_flows=[branch(2, " Card declined. ", "The system asks for another card.", " "),
                             branch(1, " "), branch(9, "Coupon expired."), branch(1, "Third alternate.")],
            exception_flows=[branch(1, "Payment service down."), branch(2, "Printer jam.")],
            postconditions=["The sale is recorded."]),
        UseCaseDescription(name="Handle sale", basic_flow=["duplicate entry"]),
        UseCaseDescription(name="Deliver item", alternate_flows=[branch(1, "Address missing.")]),
        UseCaseDescription(name="Refund", basic_flow=["x"]),
    ])
    fake = FakeAI(out)
    monkeypatch.setattr(svc, "get_ai_service", lambda: fake)
    result = svc.run_use_case_flows(UseCaseFlowsRequest(use_cases=[SALE, DELIVER]))
    assert "use case: Handle sale\nactors: Cashier\nrequirement R-001" in fake.prompt and "actors: none" in fake.prompt
    sale, deliver = result.use_cases
    assert [(f.kind, f.text, f.at_step) for f in sale.flows] == [
        ("precondition", "Till is open.", None), ("precondition", "a", None), ("precondition", "b", None),
        ("basic", "The cashier scans the items.\nThe customer pays.", None),
        ("alternate", "Card declined.\nThe system asks for another card.", 2),
        ("alternate", "Coupon expired.", None),  # the basic flow has no step 9
        ("exception", "Payment service down.", 1), ("postcondition", "The sale is recorded.", None)]
    assert [(f.kind, f.text, f.at_step) for f in deliver.flows] == [("alternate", "Address missing.", None)]
    assert result.errors == ["Deliver item: no basic flow returned", "dropped flows for unknown use case Refund"]
    assert result.metadata.model_used == "fake"


def test_missing_use_case_is_reported(monkeypatch):
    monkeypatch.setattr(svc, "get_ai_service", lambda: FakeAI(UseCaseFlowsLLMOutput(use_cases=[])))
    result = svc.run_use_case_flows(UseCaseFlowsRequest(use_cases=[SALE]))
    assert result.use_cases == [] and result.errors == ["Handle sale: no flows returned"]


def test_endpoint_contract(monkeypatch):
    out = UseCaseFlowsLLMOutput(use_cases=[UseCaseDescription(name="Handle sale", basic_flow=["Pays."])])
    monkeypatch.setattr(svc, "get_ai_service", lambda: FakeAI(out))
    client = TestClient(app)
    ok = client.post("/api/v1/tests/use-case-flows", json={"use_cases": [SALE.model_dump()]})
    assert ok.status_code == 200, ok.text
    assert ok.json()["use_cases"][0]["flows"] == [{"kind": "basic", "text": "Pays.", "at_step": None}]
    six = [{**SALE.model_dump(), "name": f"UC {i}"} for i in range(6)]
    assert client.post("/api/v1/tests/use-case-flows", json={"use_cases": six}).status_code == 422
