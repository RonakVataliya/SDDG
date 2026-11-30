"""HTTP contract of every router: the happy path through the real services (LLM and Kroki faked) and the error
mapping (429 ai_busy, 503 AI unavailable, 502 renderer, 422 empty/unappliable, 500 anything else)."""
import asyncio
import importlib

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.llm.limiter import AIBusy
from app.main import app
from app.rendering.engines import DiagramEngineError, EmptyDiagramError
from app.routers.diagram_errors import run_diagram_call
from app.services.ai_service import AIServiceError
from app.services.kroki_service import KrokiServiceError
from tests import test_activity, test_class_diagram, test_component, test_dfd, test_sequence, test_state
from tests.diagram_helpers import FakeAIService, FakeKrokiService

API = "/api/v1"


@pytest.fixture
def client():
    return TestClient(app)


def raiser(exc):
    def fn(*args, **kwargs):
        raise exc
    return fn


# ---------------------------------------------------------------- the six spec-based diagram routers
# (url prefix, service module, router module, test module with make_spec/make_request, function name stem)
DIAGRAMS = [
    ("activity", "activity_service", "activity", test_activity, "activity"),
    ("class", "class_diagram_service", "class_diagram", test_class_diagram, "class"),
    ("component", "component_service", "component", test_component, "component"),
    ("dfd", "dfd_service", "dfd", test_dfd, "dfd"),
    ("sequence", "sequence_service", "sequence", test_sequence, "sequence"),
    ("state", "state_service", "state", test_state, "state"),
]


@pytest.mark.parametrize("prefix,service,router,module,stem", DIAGRAMS, ids=[d[0] for d in DIAGRAMS])
def test_generate_render_and_revise_succeed_through_the_router(monkeypatch, client, prefix, service, router, module,
                                                               stem):
    svc = importlib.import_module(f"app.services.{service}")
    kroki = FakeKrokiService()
    monkeypatch.setattr(svc, "get_ai_service", lambda: FakeAIService(module.make_spec()))
    monkeypatch.setattr(svc, "get_kroki_service", lambda: kroki)

    generated = client.post(f"{API}/{prefix}/generate", json=module.make_request().model_dump(mode="json"))
    assert generated.status_code == 200, generated.text
    assert generated.json()["svg"] == "<svg>fake</svg>"

    rendered = client.post(f"{API}/{prefix}/render", json={"source": "hand edited", "engine": "plantuml"})
    assert rendered.status_code == 200, rendered.text
    assert rendered.json()["engine"] == "plantuml" and kroki.calls[-1] == {"source": "hand edited", "engine": "plantuml"}

    revised = client.post(f"{API}/{prefix}/revise",
                          json={"spec": module.make_spec().model_dump(mode="json"), "instruction": "rename it",
                                "system_name": "Renamed"})
    assert revised.status_code == 200, revised.text
    assert revised.json()["spec"]["system"] == "Renamed"


@pytest.mark.parametrize("prefix,service,router,module,stem", DIAGRAMS, ids=[d[0] for d in DIAGRAMS])
def test_render_and_revise_map_errors_to_their_fallback_status(monkeypatch, client, prefix, service, router, module,
                                                                stem):
    mod = importlib.import_module(f"app.routers.{router}")
    monkeypatch.setattr(mod, f"render_{stem}_source", raiser(RuntimeError("boom")))
    monkeypatch.setattr(mod, f"run_{stem}_diagram_revision", raiser(RuntimeError("boom")))
    r = client.post(f"{API}/{prefix}/render", json={"source": "x"})
    assert (r.status_code, r.json()["detail"]) == (500, "Rendering failed.")
    r = client.post(f"{API}/{prefix}/revise",
                    json={"spec": module.make_spec().model_dump(mode="json"), "instruction": "do it"})
    assert r.status_code == 422 and "could not be applied" in r.json()["detail"]


def test_dfd_needs_more_than_processes(client):
    r = client.post(f"{API}/dfd/generate", json={"processes": [{"id": "P-1", "name": "Order"}]})
    assert r.status_code == 422 and "besides its processes" in r.json()["detail"]


@pytest.mark.parametrize("exc,status,detail", [
    (DiagramEngineError("engine missing"), 500, "engine missing"),
    (EmptyDiagramError("nothing to draw"), 422, "nothing to draw"),
    (AIServiceError("no key"), 503, "AI service is not available."),
    (KrokiServiceError("kroki said no"), 502, "kroki said no"),
    (ValueError("anything"), 418, "fallback"),
])
def test_run_diagram_call_maps_each_error(exc, status, detail):
    with pytest.raises(HTTPException) as err:
        asyncio.run(run_diagram_call(raiser(exc), None, label="t", fallback_status=418, fallback_detail="fallback"))
    assert (err.value.status_code, err.value.detail) == (status, detail)
    assert err.value.__cause__ is exc


def test_run_diagram_call_lets_busy_through_and_returns_results():
    with pytest.raises(AIBusy):
        asyncio.run(run_diagram_call(raiser(AIBusy("groq", 4)), None, label="t", fallback_status=500,
                                     fallback_detail="x"))
    assert asyncio.run(run_diagram_call(lambda r: r * 2, 21, label="t", fallback_status=500, fallback_detail="x")) == 42


# ---------------------------------------------------------------- shared error contract of the other routers
ERRORS = [
    (AIBusy("groq", 2.2), 429, "Waiting for AI capacity, about 3 s."),
    (AIServiceError("no key"), 503, "AI service is not available."),
]

REQS = [{"id": "st_1", "ref": "R-001", "text": "Patients book appointments online."}]
OTHER_ROUTES = [
    # (patch target, url, payload, message for any other exception)
    ("app.services.design_service.run_goals", "/design/goals", {"requirements": REQS},
     "Drafting the design goals failed. Please try again."),
    ("app.services.design_service.run_decomposition", "/design/decompose", {"requirements": REQS},
     "Drafting the subsystem decomposition failed. Please try again."),
    ("app.services.design_service.run_object_design", "/design/object-design",
     {"requirements": REQS, "subsystems": [{"id": "ui", "name": "UI"}]},
     "Drafting the object design failed. Please try again."),
    ("app.routers.extraction.run_split", "/extraction/split", {"text": "A user logs in."},
     "Splitting failed. Please try again."),
    ("app.routers.extraction.run_extraction_pipeline", "/extraction/extract", {"text": "A user logs in."},
     "Extraction failed. Please try again."),
    ("app.routers.testgen.run_criteria", "/tests/criteria", {"requirements": [{"id": "R-1", "text": "Log in."}]},
     "Test generation failed. Please try again."),
]


@pytest.mark.parametrize("target,url,payload,other", OTHER_ROUTES, ids=[r[1] for r in OTHER_ROUTES])
def test_ai_routes_map_busy_unavailable_and_unexpected_errors(monkeypatch, client, target, url, payload, other):
    for exc, status, detail in [*ERRORS, (KeyError("x"), 500, other)]:
        monkeypatch.setattr(target, raiser(exc))
        r = client.post(API + url, json=payload)
        assert (r.status_code, r.json()["detail"]) == (status, detail), (url, exc)
        if status == 429:
            assert r.headers["Retry-After"] == "3" and r.json()["code"] == "ai_busy"


def test_extract_route_returns_the_pipeline_result(client):
    """Everything the activity diagram needs was extracted earlier: the route answers without an AI call."""
    r = client.post(f"{API}/extraction/extract", json={
        "requirements": [{"id": "R-001", "text": "The user shall log in."}],
        "diagram_types": ["activity"], "done_nodes": ["processes"]})
    assert r.status_code == 200, r.text
    assert r.json()["requirements"][0]["id"] == "R-001" and r.json()["metadata"]["nodes_run"] == []


# ---------------------------------------------------------------- use case router
def usecase_request():
    return {"project_name": "Shop", "actors": [{"id": "A-001", "name": "Customer"}],
            "processes": [{"id": "P-001", "name": "Register Account"}]}


def test_usecase_generate_render_and_revise_succeed(monkeypatch, client):
    import app.services.usecase_service as svc
    from tests.test_usecase import FakeAIService as UseCaseAI

    kroki = FakeKrokiService()
    monkeypatch.setattr(svc, "get_ai_service", lambda: UseCaseAI())
    monkeypatch.setattr(svc, "get_kroki_service", lambda: kroki)
    monkeypatch.setattr("app.routers.usecase.get_kroki_service", lambda: kroki)

    generated = client.post(f"{API}/usecase/generate", json=usecase_request())
    assert generated.status_code == 200, generated.text
    assert "UC_001" in generated.json()["plantuml_source"]

    rendered = client.post(f"{API}/usecase/render", json={"plantuml_source": "@startuml\n@enduml"})
    assert rendered.json() == {"svg": "<svg>fake</svg>", "render_duration_seconds": 0.05}

    revised = client.post(f"{API}/usecase/revise", json={"spec": generated.json()["spec"], "instruction": "x",
                                                          "actor_names": {"A-001": "Customer"}})
    assert revised.status_code == 200, revised.text
    assert 'actor "Customer" as A_001' in revised.json()["plantuml_source"]


def test_usecase_generate_needs_an_actor_and_a_process(client):
    r = client.post(f"{API}/usecase/generate", json={"actors": [{"id": "A-1", "name": "U"}]})
    assert r.status_code == 422 and r.json()["detail"].startswith("At least one actor")


@pytest.mark.parametrize("route,target,fallback", [
    ("generate", "run_usecase_diagram_generation", (500, "Use-case diagram generation failed. Please try again.")),
    ("revise", "run_usecase_diagram_revision", (422, "That change could not be applied. Try a more specific instruction.")),
])
def test_usecase_generate_and_revise_error_mapping(monkeypatch, client, route, target, fallback):
    payload = usecase_request() if route == "generate" else {"spec": {"system": "S"}, "instruction": "x"}
    cases = [*ERRORS, (KrokiServiceError("bad puml"), 502, "bad puml"), (KeyError("x"), *fallback)]
    for exc, status, detail in cases:
        monkeypatch.setattr(f"app.routers.usecase.{target}", raiser(exc))
        r = client.post(f"{API}/usecase/{route}", json=payload)
        assert (r.status_code, r.json()["detail"]) == (status, detail), exc


def test_usecase_render_maps_kroki_errors_to_502(monkeypatch, client):
    class Broken:
        def render_svg(self, source, engine=None):
            raise KrokiServiceError("Kroki rejected the diagram source: line 1")

    monkeypatch.setattr("app.routers.usecase.get_kroki_service", lambda: Broken())
    r = client.post(f"{API}/usecase/render", json={"plantuml_source": "@startuml"})
    assert (r.status_code, r.json()["detail"]) == (502, "Kroki rejected the diagram source: line 1")


# ---------------------------------------------------------------- app startup
class Spec:
    def __init__(self, available):
        self.available = available


class StubGateway:
    def __init__(self, **providers):
        self.providers = {name: Spec(up) for name, up in providers.items()}


@pytest.mark.parametrize("key,providers,expected", [
    ("", {"groq": False}, ["INTERNAL_API_KEY is not set", "no LLM provider has an API key", "providers=none"]),
    ("s3cret", {"groq": True, "gemini": False}, ["providers=groq"]),
])
def test_startup_logs_missing_key_and_live_providers(monkeypatch, key, providers, expected):
    import app.main as main

    logged = []
    monkeypatch.setattr(main, "settings", main.settings.model_copy(update={"INTERNAL_API_KEY": key}))
    monkeypatch.setattr(main, "get_gateway", lambda: StubGateway(**providers))
    monkeypatch.setattr(main, "check_engine_config", lambda: logged.append("engines checked"))
    for level in ("error", "warning", "info"):
        monkeypatch.setattr(main.logger, level, lambda msg, *args: logged.append(msg % args))
    with TestClient(app):
        pass
    joined = "\n".join(logged)
    assert "engines checked" in logged
    for text in expected:
        assert text in joined
    if key:
        assert "INTERNAL_API_KEY" not in joined and "no LLM provider" not in joined
