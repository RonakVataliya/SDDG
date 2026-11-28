"""Kroki client, use-case revision, AI service internals (client factory, retries, malformed output, budgets),
gateway and limiter corners, and settings for the non-default provider. No network, no real LLM."""
import pytest
import requests

import app.services.kroki_service as kroki_mod
import app.services.usecase_service as usecase_mod
from app.config import get_settings
from app.llm.gateway import Gateway, requested_provider
from app.llm.limiter import AIBusy, Limiter, Limits
from app.schemas.usecase import (
    UseCaseAssociation,
    UseCaseElement,
    UseCaseExtend,
    UseCaseInclude,
    UseCaseRevisionRequest,
    UseCaseSpec,
)
from app.services import ai_service
from tests.diagram_helpers import FakeAIService, FakeKrokiService
from tests.test_llm_gateway import FakeClock, Out, ScriptedLlm, gateway


# ---------------------------------------------------------------- Kroki client
class FakeResponse:
    def __init__(self, status_code=200, text="<svg/>"):
        self.status_code, self.text = status_code, text

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.exceptions.HTTPError(f"{self.status_code}", response=self)


@pytest.fixture
def kroki_posts(monkeypatch):
    """Scripted requests.post: each call pops the next response or exception."""
    script, calls = [], []

    def post(url, headers, data, timeout):
        calls.append({"url": url, "data": data, "timeout": timeout})
        step = script.pop(0)
        if isinstance(step, Exception):
            raise step
        return step

    monkeypatch.setattr(kroki_mod.requests, "post", post)
    monkeypatch.setattr("time.sleep", lambda s: None)  # tenacity's back-off
    return script, calls


def test_kroki_renders_with_the_default_engine(kroki_posts):
    script, calls = kroki_posts
    script.append(FakeResponse(text="<svg>ok</svg>"))
    service = kroki_mod.KrokiService()
    svg, duration = service.render_svg("@startuml\n@enduml")
    assert svg == "<svg>ok</svg>" and duration >= 0
    settings = get_settings()
    assert calls == [{"url": f"{settings.KROKI_BASE_URL}/{settings.KROKI_ENGINE}/svg", "data": b"@startuml\n@enduml",
                      "timeout": settings.KROKI_TIMEOUT_SECONDS}]


def test_kroki_connection_errors_are_retried_then_reported(kroki_posts):
    script, calls = kroki_posts
    script += [requests.exceptions.ConnectionError("down"), requests.exceptions.ConnectionError("down")]
    with pytest.raises(kroki_mod.KrokiServiceError, match="Could not reach Kroki"):
        kroki_mod.KrokiService().render_svg("x", engine="graphviz")
    assert len(calls) == 2 and calls[0]["url"].endswith("/graphviz/svg")


def test_kroki_a_5xx_is_retried_and_can_recover(kroki_posts):
    script, calls = kroki_posts
    script += [FakeResponse(503, "waking up"), FakeResponse(text="<svg>late</svg>")]
    assert kroki_mod.KrokiService().render_svg("x", engine="plantuml")[0] == "<svg>late</svg>"
    assert len(calls) == 2


def test_kroki_a_400_is_not_retried_and_quotes_the_reason(kroki_posts):
    script, calls = kroki_posts
    script.append(FakeResponse(400, "Syntax error at line 2" + "!" * 400))
    with pytest.raises(kroki_mod.KrokiServiceError) as err:
        kroki_mod.KrokiService().render_svg("x", engine="plantuml")
    assert len(calls) == 1
    assert str(err.value).startswith("Kroki rejected the diagram source: Syntax error at line 2")
    assert len(str(err.value)) == len("Kroki rejected the diagram source: ") + 300


def test_kroki_an_http_error_without_a_response(kroki_posts):
    script, calls = kroki_posts
    script.append(requests.exceptions.HTTPError("no response attached"))
    with pytest.raises(kroki_mod.KrokiServiceError, match="Kroki rejected the diagram source: no response attached"):
        kroki_mod.KrokiService().render_svg("x", engine="plantuml")
    assert len(calls) == 1


def test_kroki_timeouts_are_retried_then_reported_as_request_failures(kroki_posts):
    script, calls = kroki_posts
    script += [requests.exceptions.ReadTimeout("slow"), requests.exceptions.ReadTimeout("slow")]
    with pytest.raises(kroki_mod.KrokiServiceError, match="Kroki request failed: slow"):
        kroki_mod.KrokiService().render_svg("x", engine="plantuml")
    assert len(calls) == 2


def test_kroki_other_request_errors_are_not_retried(kroki_posts):
    script, calls = kroki_posts
    script.append(requests.exceptions.InvalidURL("bad url"))
    with pytest.raises(kroki_mod.KrokiServiceError, match="Kroki request failed: bad url"):
        kroki_mod.KrokiService().render_svg("x", engine="plantuml")
    assert len(calls) == 1


def test_get_kroki_service_is_a_singleton(monkeypatch):
    monkeypatch.setattr(kroki_mod, "_kroki_service", None)
    first = kroki_mod.get_kroki_service()
    assert isinstance(first, kroki_mod.KrokiService) and kroki_mod.get_kroki_service() is first


# ---------------------------------------------------------------- use-case revision
def revised_spec():
    return UseCaseSpec(
        system="Shop",
        usecases=[UseCaseElement(id="UC-001", name="Checkout"), UseCaseElement(id="UC-002", name="Pay"),
                  UseCaseElement(id="UC-003", name="Use coupon")],
        associations=[UseCaseAssociation(actor_id="A-001", usecase_id="UC-001")],
        includes=[UseCaseInclude(base_usecase_id="UC-001", included_usecase_id="UC-002"),
                  UseCaseInclude(base_usecase_id="UC-001", included_usecase_id="UC-404")],
        extends=[UseCaseExtend(base_usecase_id="UC-001", extending_usecase_id="UC-003"),
                 UseCaseExtend(base_usecase_id="UC-404", extending_usecase_id="UC-003")],
    )


@pytest.fixture
def usecase_fakes(monkeypatch):
    ai, kroki = FakeAIService(revised_spec()), FakeKrokiService()
    monkeypatch.setattr(usecase_mod, "get_ai_service", lambda: ai)
    monkeypatch.setattr(usecase_mod, "get_kroki_service", lambda: kroki)
    return ai, kroki


def test_usecase_revision_with_actor_names(usecase_fakes):
    ai, kroki = usecase_fakes
    request = UseCaseRevisionRequest(spec=revised_spec(), instruction="add coupons", system_name="Web Shop",
                                     actor_names={"A-001": "Customer"})
    result = usecase_mod.run_usecase_diagram_revision(request)
    assert result.spec.system == "Web Shop"
    assert 'actor "Customer" as A_001' in result.plantuml_source
    assert "UC_001 ..> UC_002 : <<include>>" in result.plantuml_source
    assert "UC_001 ..> UC_003 : <<extend>>" in result.plantuml_source
    assert "UC_404" not in result.plantuml_source  # dangling include/extend are not drawn ...
    assert result.errors == ["Include: unknown included_usecase_id 'UC-404'",  # ... but reported
                             "Extend: unknown base_usecase_id 'UC-404'"]
    assert "User change request:\nadd coupons" in ai.calls[0]["user_content"]
    assert "System name: Web Shop" in ai.calls[0]["user_content"]
    assert kroki.calls[0]["engine"] == "plantuml" and result.metadata.render_duration_seconds == 0.05


def test_usecase_revision_without_actor_names_uses_the_ids(usecase_fakes):
    ai, _ = usecase_fakes
    result = usecase_mod.run_usecase_diagram_revision(UseCaseRevisionRequest(spec=revised_spec(), instruction="x"))
    assert result.spec.system == "Shop" and "System name: Shop" in ai.calls[0]["user_content"]
    assert 'actor "A-001" as A_001' in result.plantuml_source
    assert not any("actor_id" in e for e in result.errors)


def test_usecase_generation_reports_validation_errors(usecase_fakes):
    from app.schemas.elements import Actor, Process
    from app.schemas.usecase import UseCaseApprovalRequest

    request = UseCaseApprovalRequest(actors=[Actor(id="A-002", name="Admin")], processes=[Process(id="P-1", name="x")])
    result = usecase_mod.run_usecase_diagram_generation(request)
    assert "Association: unknown actor_id 'A-001'" in result.errors


# ---------------------------------------------------------------- settings for the gemini provider
def test_settings_follow_the_active_provider():
    gemini = get_settings().model_copy(update={"LLM_PROVIDER": "gemini", "GOOGLE_API_KEY": "", "GROQ_API_KEY": "g"})
    assert gemini.active_model == gemini.GEMINI_MODEL and gemini.has_api_key is False
    groq = gemini.model_copy(update={"LLM_PROVIDER": "groq"})
    assert groq.active_model == groq.GROQ_MODEL and groq.has_api_key is True


# ---------------------------------------------------------------- AI service: client factory
@pytest.fixture
def fresh_clients():
    ai_service._client.cache_clear()
    yield
    ai_service._client.cache_clear()


def test_client_factory_rejects_unknown_and_keyless_providers(monkeypatch, fresh_clients):
    monkeypatch.setattr(ai_service, "get_gateway", lambda: gateway(GOOGLE_API_KEY=""))
    with pytest.raises(ai_service.AIServiceError, match="Unknown LLM provider 'openai'"):
        ai_service._client("openai")
    with pytest.raises(ai_service.AIServiceError, match="No API key configured for provider 'gemini'"):
        ai_service._client("gemini")


def test_client_factory_builds_groq_and_gemini_clients(monkeypatch, fresh_clients):
    from langchain_google_genai import ChatGoogleGenerativeAI
    from langchain_groq import ChatGroq

    gw = gateway(GROQ_REASONING="low", GEMINI_REASONING="512")
    monkeypatch.setattr(ai_service, "get_gateway", lambda: gw)
    groq = ai_service._client("groq")
    assert isinstance(groq, ChatGroq) and groq.model_name == gw.providers["groq"].model
    assert groq.model_kwargs == {"seed": 7}
    assert groq.reasoning_effort == "low" and groq.max_retries == 0
    assert ai_service._client("groq") is groq  # cached
    gemini = ai_service._client("gemini", 0.3)
    assert isinstance(gemini, ChatGoogleGenerativeAI) and gemini.temperature == 0.3
    assert gemini.thinking_budget == 512

    plain = gateway(GROQ_REASONING="", GEMINI_REASONING="", LLM_SEED=None)
    monkeypatch.setattr(ai_service, "get_gateway", lambda: plain)
    ai_service._client.cache_clear()
    unseeded = ai_service._client("groq")
    assert unseeded.reasoning_effort is None and unseeded.model_kwargs == {}
    assert ai_service._client("gemini").thinking_budget is None


def test_get_llm_defaults_to_the_configured_provider(monkeypatch):
    seen = []
    monkeypatch.setattr(ai_service, "_client", lambda provider, temperature: seen.append((provider, temperature)))
    ai_service._get_llm()
    ai_service._get_llm(0.5, provider="gemini")
    assert seen == [(get_settings().LLM_PROVIDER, None), ("gemini", 0.5)]


# ---------------------------------------------------------------- AI service: calls
@pytest.fixture
def one_provider(monkeypatch):
    gw = Gateway(get_settings().model_copy(update={"GROQ_API_KEY": "g", "GOOGLE_API_KEY": "", "LLM_PROVIDERS": "groq"}))
    monkeypatch.setattr(ai_service, "get_gateway", lambda: gw)
    monkeypatch.setattr("time.sleep", lambda s: None)
    return gw


class NoUsage:
    usage_metadata = None


class RawLlm(ScriptedLlm):
    """Returns the scripted value as-is (not wrapped in the include_raw dict)."""

    def invoke(self, messages):
        step = self.script.pop(0)
        if isinstance(step, Exception):
            raise step
        return step


def test_a_plain_result_without_usage_is_accepted(monkeypatch, one_provider):
    monkeypatch.setattr(ai_service, "_get_llm", lambda **kw: RawLlm([Out(x=5)]))
    result, meta = ai_service.AIService().structured_extract(node_name="n", system_prompt="s", user_content="u",
                                                             schema=Out)
    assert result.x == 5 and meta["status"] == "ok"
    assert meta["input_tokens"] is None and meta["output_tokens"] is None


def test_malformed_output_is_retried_then_reported(monkeypatch, one_provider):
    class DictLlm(ScriptedLlm):
        def invoke(self, messages):
            return {"raw": NoUsage(), "parsed": self.script.pop(0), "parsing_error": "bad json"}

    llm = DictLlm([None, None, None, None, None])
    monkeypatch.setattr(ai_service, "_get_llm", lambda **kw: llm)
    service = ai_service.AIService()
    service.settings = service.settings.model_copy(update={"MAX_RETRIES": 2})
    with pytest.raises(ai_service.MalformedOutputError, match="node=n"):
        service.structured_extract(node_name="n", system_prompt="s", user_content="u", schema=Out)
    assert len(llm.script) == 3  # two attempts used
    assert one_provider.limiters["groq"].status()["in_flight"] == 0  # every lease released


def test_busy_while_waiting_for_a_retry_is_not_a_failure(monkeypatch, one_provider):
    """The limiter raises AIBusy before the second attempt: it passes through without failover or error record."""
    from tests.test_llm_gateway import rate_limit_error
    from app.llm.gateway import call_log

    monkeypatch.setattr(ai_service, "_get_llm", lambda **kw: ScriptedLlm([rate_limit_error("500")]))
    service = ai_service.AIService()
    service.settings = service.settings.model_copy(update={"LLM_MAX_WAIT_SECONDS": 1})
    token = call_log.set([])
    try:
        with pytest.raises(AIBusy):
            service.structured_extract(node_name="n", system_prompt="s", user_content="u", schema=Out)
        assert call_log.get() == []
    finally:
        call_log.reset(token)
    assert one_provider.limiters["groq"].status()["cooldown_seconds"] == 500


def test_retry_after_is_ignored_when_missing_or_not_a_number():
    class Resp:
        def __init__(self, headers):
            self.headers = headers

    class Err(Exception):
        def __init__(self, headers):
            self.response = Resp(headers)

    assert ai_service._retry_after(Err({"retry-after": "2.5"})) == 2.5
    assert ai_service._retry_after(Err({"retry-after": "soon"})) is None
    assert ai_service._retry_after(Err({})) is None
    assert ai_service._retry_after(ValueError()) is None


def test_content_budget_without_any_live_provider_is_unbounded(monkeypatch):
    monkeypatch.setattr(ai_service, "get_gateway", lambda: gateway(GROQ_API_KEY="", GOOGLE_API_KEY=""))
    assert ai_service.AIService().content_budget("split", "prompt", Out) == 10**9


def test_content_budget_uses_the_requested_provider(monkeypatch):
    gw = gateway()
    monkeypatch.setattr(ai_service, "get_gateway", lambda: gw)
    service = ai_service.AIService()
    token = requested_provider.set("gemini")
    try:
        gemini_budget = service.content_budget("split", "prompt", Out)
    finally:
        requested_provider.reset(token)
    groq_budget = service.content_budget("split", "prompt", Out)  # no header: the first provider with a key
    assert gemini_budget > groq_budget > 0


# ---------------------------------------------------------------- gateway and limiter corners
def test_unpinned_choice_takes_the_first_fitting_provider_when_all_waits_are_long():
    gw = gateway()
    for name in ("groq", "gemini"):
        gw.limiters[name].cool_down(60)  # over the 20 s failover wait, under the 120 s hard-down limit
    assert gw.choose(100) == "groq"


def test_limiter_forgets_calls_older_than_a_day():
    clock = FakeClock()
    lim = Limiter("p", Limits(rpd=1), clock=clock)
    lim.release(lim.acquire(10, max_wait=0))
    assert lim.status()["requests_left_today"] == 0
    clock.t += 86_400
    assert lim.status()["requests_left_today"] == 1
    assert lim.acquire(10, max_wait=0).waited == 0


def test_releasing_a_lease_twice_counts_once():
    lim = Limiter("p", Limits(concurrency=2), clock=FakeClock())
    lease = lim.acquire(10, max_wait=0)
    other = lim.acquire(10, max_wait=0)
    lim.release(lease, actual_tokens=3)
    lim.release(lease, actual_tokens=999)
    assert lim.status()["in_flight"] == 1 and lease.entry[1] == 3
    lim.release(other)
    assert lim.status()["in_flight"] == 0

