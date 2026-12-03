"""
Shared generate / revise / render plumbing for the six non-use-case diagram
types. Same three stages as usecase_service.py:

  1. LLM turns approved items (or an existing spec + an instruction) into a
     typed spec via AIService.structured_extract.
  2. A deterministic generator turns the spec into diagram source for the
     engine chosen in app/rendering/engines.py (no LLM involved, so the source
     is always syntactically valid whatever the model returned).
  3. Kroki renders the source to SVG.

Each <type>_service.py passes in its AI and Kroki service instances (so tests
can monkeypatch get_ai_service / get_kroki_service per module, exactly like
test_usecase.py does) and only declares what differs per type.
"""
from dataclasses import dataclass
from time import perf_counter
from typing import Any, Callable, List, Mapping, Optional, Type

from pydantic import BaseModel

from app.config import get_settings
from app.logging_config import get_logger
from app.rendering.engines import EmptyDiagramError, resolve_engine  # noqa: F401 (re-exported)
from app.schemas.diagram_common import DiagramMetadata, DiagramRenderResult
from app.services.ai_service import RequestTooLarge

logger = get_logger("diagram_pipeline")


@dataclass
class PipelineOutput:
    spec: Any
    source: str
    engine: str
    svg: str
    errors: List[str]
    metadata: DiagramMetadata


# The lists that grow with the project; actors, processes and entities (the ids the model may use) go in every call.
HEAVY_LISTS = ("interactions", "requirements", "data_flows", "relationships")
MIN_SLICE_CHARS = 500
ADD_INSTRUCTION = (
    "Extend the diagram with the newly approved items below. Keep everything already in the specification "
    "(ids, names, order) and add only what these items require; more items may follow in later steps.\n\n"
)


def _next_chunk(rest: BaseModel, context: Callable[[Any], str], budget: int) -> tuple[BaseModel, BaseModel]:
    """The longest run of `rest`'s heavy-list items (in list order) whose context fits `budget`, at least one,
    and what is left over."""
    heavy = [f for f in HEAVY_LISTS if getattr(rest, f, None)]
    base = rest.model_copy(update={f: [] for f in heavy})
    taken: dict[str, list] = {f: [] for f in heavy}
    count = 0
    for f in heavy:
        for item in getattr(rest, f):
            taken[f].append(item)
            if count and len(context(base.model_copy(update=taken))) > budget:
                taken[f].pop()
                return base.model_copy(update=taken), _left(rest, heavy, taken)
            count += 1
    return base.model_copy(update=taken), _left(rest, heavy, taken)


def _left(rest: BaseModel, heavy: list[str], taken: dict[str, list]) -> BaseModel:
    return rest.model_copy(update={f: getattr(rest, f)[len(taken[f]):] for f in heavy})


def extract_spec(
    *, ai: Any, request: BaseModel, context: Callable[[Any], str], node_name: str, system_prompt: str,
    revision_prompt: str, schema: Type[BaseModel], system_name: Optional[str],
) -> tuple[Any, dict]:
    """The spec for `request`. One call when its context fits the provider's per-call budget; otherwise the first
    slice of the project is drawn, and each next slice is added to the spec so far with the revision prompt. The
    gateway picks the Groq key for every call, so the slices spread over all keys instead of falling to Gemini."""
    content = context(request)
    budget_fn = getattr(ai, "content_budget", None)  # test fakes have none: one call
    budget = budget_fn(node_name, system_prompt, schema) if budget_fn else 10**9
    if len(content) <= budget:
        return ai.structured_extract(node_name=node_name, system_prompt=system_prompt, user_content=content, schema=schema)
    chunk, rest = _next_chunk(request, context, budget)
    spec, meta = ai.structured_extract(node_name=node_name, system_prompt=system_prompt,
                                       user_content=context(chunk), schema=schema)
    duration, parts = meta["duration_seconds"], 1
    part_node = f"{node_name}_part"
    while any(getattr(rest, f, None) for f in HEAVY_LISTS):
        room = budget_fn(part_node, revision_prompt, schema) - len(revision_content(spec, ADD_INSTRUCTION, system_name))
        if room < MIN_SLICE_CHARS:  # the spec so far fills the call: fail now, not after a provider error
            raise RequestTooLarge(f"node={node_name}: spec so far leaves {room} chars of room for the next slice")
        chunk, rest = _next_chunk(rest, context, room)
        spec, meta = ai.structured_extract(
            node_name=part_node, system_prompt=revision_prompt, schema=schema,
            user_content=revision_content(spec, ADD_INSTRUCTION + context(chunk), system_name))
        duration += meta["duration_seconds"]
        parts += 1
    logger.info("diagram_chunked node=%s parts=%d", node_name, parts)
    return spec, {**meta, "duration_seconds": round(duration, 4)}


def run_spec_pipeline(
    *,
    diagram_type: str,
    node_name: str,
    system_prompt: str,
    user_content: Optional[str] = None,
    spec_schema: Type[BaseModel],
    validate: Callable[[Any], List[str]],
    generators: Mapping[str, Callable[[Any], str]],
    ai: Any,
    kroki: Any,
    finalize: Optional[Callable[[Any], Any]] = None,
    request: Optional[BaseModel] = None,  # generation: give request + context + revision_prompt instead of user_content
    context: Optional[Callable[[Any], str]] = None,
    revision_prompt: str = "",
    system_name: Optional[str] = None,
) -> PipelineOutput:
    settings = get_settings()
    total_start = perf_counter()

    # Resolve first: a misconfigured engine should fail before spending an LLM call.
    engine, generate = resolve_engine(diagram_type, generators)

    if request is not None:
        spec, ai_meta = extract_spec(ai=ai, request=request, context=context, node_name=node_name,
                                     system_prompt=system_prompt, revision_prompt=revision_prompt,
                                     schema=spec_schema, system_name=system_name)
    else:
        spec, ai_meta = ai.structured_extract(
            node_name=node_name,
            system_prompt=system_prompt,
            user_content=user_content,
            schema=spec_schema,
        )
    if finalize is not None:
        spec = finalize(spec) or spec

    errors = validate(spec)
    if errors:
        logger.warning("%s_spec_validation_errors count=%d", diagram_type, len(errors))

    source = generate(spec)
    svg, render_duration = kroki.render_svg(source, engine=engine)

    metadata = DiagramMetadata(
        model_used=settings.active_model,
        engine=engine,
        total_duration_seconds=round(perf_counter() - total_start, 4),
        llm_duration_seconds=ai_meta["duration_seconds"],
        render_duration_seconds=render_duration,
    )
    logger.info(
        "%s_diagram_ok engine=%s errors=%d source_chars=%d",
        diagram_type, engine, len(errors), len(source),
    )
    return PipelineOutput(spec=spec, source=source, engine=engine, svg=svg, errors=errors, metadata=metadata)


def revision_content(spec: BaseModel, instruction: str, system_name: Optional[str]) -> str:
    return (
        f"Current specification:\n{spec.model_dump_json(indent=2)}\n\n"
        f"User change request:\n{instruction}\n\n"
        f"System name: {system_name or getattr(spec, 'system', '')}"
    )


def render_source(
    *,
    diagram_type: str,
    source: str,
    engine_override: Optional[str],
    generators: Mapping[str, Callable],
    kroki: Any,
) -> DiagramRenderResult:
    engine, _ = resolve_engine(diagram_type, generators, override=engine_override)
    svg, duration = kroki.render_svg(source, engine=engine)
    return DiagramRenderResult(svg=svg, engine=engine, render_duration_seconds=duration)
