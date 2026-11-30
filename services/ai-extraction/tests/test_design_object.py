"""Object design (Lecture 25): the plain-code component and deployment diagrams and POST /design/derive for it."""
from fastapi.testclient import TestClient

from app.design.decomposition import derive_decomposition
from app.design.object_design import derive_object_design
from app.main import app

SUBSYSTEMS = [
    {"id": "ui", "name": "Web UI", "layer": 1, "services": [], "depends_on": ["loans", "ghost"]},
    {"id": "loans", "name": "Loans", "layer": 2, "services": [{"name": "LoanService", "operations": ["lend"]},
                                                              {"name": "ReturnService", "operations": []}],
     "depends_on": ["store"]},
    {"id": "store", "name": "Storage", "layer": 3, "services": [], "depends_on": []},
]
CONTENT = {
    "nodes": [{"id": "pc", "name": "Librarian PC", "kind": "device", "subsystem_ids": ["ui", "gone"]},
              {"id": "srv", "name": "App server", "kind": "execution_environment", "subsystem_ids": ["loans"]}],
    "links": [{"source": "pc", "target": "srv", "label": "HTTPS"}, {"source": "srv", "target": "pc"}],
}


def test_component_diagram_has_provided_and_required_interfaces():
    out = derive_object_design(CONTENT, {"subsystems": SUBSYSTEMS})["component_diagram"]
    assert out.splitlines()[3:] == [
        'component "Web UI" as ui', 'component "Loans" as loans',
        'interface "LoanService" as loans_0', "loans -- loans_0", 'interface "ReturnService" as loans_1', "loans -- loans_1",
        'component "Storage" as store',
        "ui ..> loans_0 : uses", "ui ..> loans_1 : uses",  # "ghost" is no subsystem: skipped
        "loans ..> store : uses",  # Storage offers no service: the component itself
        "@enduml"]


def test_deployment_diagram_places_subsystems_and_warns_for_unplaced_ones():
    derived = derive_object_design(CONTENT, {"subsystems": SUBSYSTEMS})
    out = derived["deployment_diagram"].splitlines()
    assert 'node "Librarian PC" <<device>> as pc {' in out
    assert 'node "App server" <<execution environment>> as srv {' in out
    assert sum(line.strip().startswith('component "') for line in out) == 2  # "gone" is not a subsystem
    assert "pc -- srv : HTTPS" in out and "srv -- pc" in out
    assert [w["subsystem_ids"] for w in derived["warnings"]] == [["store"]]


def test_without_model_or_nodes():
    derived = derive_object_design({})
    assert derived["warnings"] == [] and "node" not in derived["deployment_diagram"]


def test_package_diagram_title_shows_the_style():
    sub = [{"id": "a", "name": "A", "layer": 1}]
    assert "Architectural style: Three-tier" in derive_decomposition({"subsystems": sub, "style": "three_tier"})["package_diagram"]
    assert "title" not in derive_decomposition({"subsystems": sub, "style": "nope"})["package_diagram"]


def test_derive_endpoint():
    r = TestClient(app).post("/api/v1/design/derive",
                             json={"kind": "object_design", "content": CONTENT, "model": {"subsystems": SUBSYSTEMS}})
    assert r.status_code == 200 and set(r.json()) == {"component_diagram", "deployment_diagram", "warnings"}


# ---------------------------------------------------------------------------------------------------------------------
# The LLM draft of the object design, validated after the call
# ---------------------------------------------------------------------------------------------------------------------

import app.services.design_service as svc  # noqa: E402
from app.schemas.design import ObjectDesignLLMOutput, ObjectDesignRequest  # noqa: E402

REQS = [{"id": "st_1", "ref": "R-001", "text": "Members borrow books online."}]
OBJ_REQUEST = {"requirements": REQS, "architecture": "closed", "style": "three_tier", "subsystems": [
    {"id": "ui", "name": "Web UI", "description": "Screens.", "layer": 1, "depends_on": ["loans"],
     "services": [{"name": "Loan screens", "operations": ["show"]}]},
    {"id": "loans", "name": "Loans", "layer": 2, "depends_on": ["store"]},
    {"id": "store", "name": "Storage", "layer": 3},
    {"id": "audit", "name": "Audit", "layer": 3},
]}


class FakeObjectAI:
    def __init__(self, output):
        self.output, self.calls = output, []

    def structured_extract(self, *, node_name, system_prompt, user_content, schema):
        assert schema is ObjectDesignLLMOutput and node_name == "design_object"
        self.calls.append(user_content)
        return self.output, {"duration_seconds": 0.2, "attempts": 1, "model": "fake"}


OBJ_DRAFT = ObjectDesignLLMOutput.model_validate({
    "nodes": [
        {"id": "Browser", "name": "Web browser", "kind": "Execution Environment", "subsystem_ids": ["ui", "ui", "ghost"]},
        {"id": "server", "name": "App server", "kind": "server", "subsystem_ids": ["LOANS"]},
        {"id": "server", "name": "App server", "kind": "device", "subsystem_ids": ["Storage"]},
    ],
    "links": [{"source": "Browser", "target": "server", "label": " HTTPS "},
              {"source": "server", "target": "browser", "label": "again"},  # same pair: dropped
              {"source": "server", "target": "server"}, {"source": "server", "target": "nowhere"}],
    "reuse": [{"subsystem_id": "store", "component": "PostgreSQL", "pattern": "", "mechanism": "Delegation"},
              {"subsystem_id": "store", "component": "MySQL"},  # one note per subsystem
              {"subsystem_id": "loans", "component": "", "pattern": "Facade", "mechanism": "inheritance"},
              {"subsystem_id": "ui", "component": "", "pattern": ""},  # empty: dropped
              {"subsystem_id": "nope", "component": "X"}],
})


def test_object_design_draft_is_validated(monkeypatch):
    fake = FakeObjectAI(OBJ_DRAFT)
    monkeypatch.setattr(svc, "get_ai_service", lambda: fake)
    result = svc.run_object_design(ObjectDesignRequest(**OBJ_REQUEST))
    sent = fake.calls[0]
    assert "Architectural style: Three-tier (closed architecture)" in sent and 'ui "Web UI" (layer 1)' in sent
    assert "Services: Loan screens. Calls: loans" in sent and "R-001: Members borrow" in sent
    assert [n.model_dump() for n in result.nodes] == [
        {"id": "browser", "name": "Web browser", "kind": "execution_environment", "subsystem_ids": ["ui"]},
        {"id": "server", "name": "App server", "kind": "device", "subsystem_ids": ["loans"]},
        {"id": "server-2", "name": "App server 2", "kind": "device", "subsystem_ids": ["store"]},
    ]
    assert [x.model_dump() for x in result.links] == [{"source": "browser", "target": "server", "label": "HTTPS"}]
    assert [x.model_dump() for x in result.reuse] == [
        {"subsystem_id": "store", "component": "PostgreSQL", "pattern": "", "mechanism": "delegation"},
        {"subsystem_id": "loans", "component": "", "pattern": "Facade", "mechanism": ""}]
    for word in ("ghost", "server", "no node runs Audit", "nowhere", "nope"):
        assert any(word in e for e in result.errors), word
    assert result.metadata.model_used == "fake"


def test_object_design_sends_only_what_fits(monkeypatch):
    fake = FakeObjectAI(ObjectDesignLLMOutput(nodes=[]))
    fake.content_budget = lambda *a: 0
    monkeypatch.setattr(svc, "get_ai_service", lambda: fake)
    many = [{"id": f"st_{i}", "ref": f"R-{i:03}", "text": "x" * 300} for i in range(5)]
    result = svc.run_object_design(ObjectDesignRequest(**{**OBJ_REQUEST, "requirements": many, "style": None}))
    assert "Architectural style: not chosen" in fake.calls[0]
    assert any("fitted in one call" in e for e in result.errors) and result.nodes == []


def test_object_design_endpoint(monkeypatch):
    monkeypatch.setattr(svc, "get_ai_service", lambda: FakeObjectAI(OBJ_DRAFT))
    r = TestClient(app).post("/api/v1/design/object-design", json=OBJ_REQUEST)
    assert r.status_code == 200, r.text
    assert [n["id"] for n in r.json()["nodes"]] == ["browser", "server", "server-2"]
    assert TestClient(app).post("/api/v1/design/object-design", json={**OBJ_REQUEST, "subsystems": []}).status_code == 422


def test_a_clean_object_design_draft_has_no_errors(monkeypatch):
    clean = ObjectDesignLLMOutput.model_validate({"nodes": [
        {"id": "pc", "name": "PC", "kind": "device", "subsystem_ids": ["ui", "loans", "store", "audit"]}]})
    monkeypatch.setattr(svc, "get_ai_service", lambda: FakeObjectAI(clean))
    result = svc.run_object_design(ObjectDesignRequest(**OBJ_REQUEST))
    assert result.errors == [] and result.nodes[0].subsystem_ids == ["ui", "loans", "store", "audit"]
