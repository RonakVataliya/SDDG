"""
System Design: the AI draft of a section, one LLM call through the gateway (provider chosen by the gateway / the
X-LLM-Provider header, as for every other node).

The output is validated here so the backend can rely on it: goal names outside the lecture vocabulary are dropped
(case is forgiven), a goal is kept once, requirement refs not in the input are dropped, and a goal left without a
citation is dropped. The decomposition gets the same treatment, see run_decomposition.
"""
import re

from app.config import get_settings
from app.design.goals import VOCABULARY
from app.design.prompts import (DECOMPOSITION_SYSTEM_PROMPT, GOALS_SYSTEM_PROMPT, OBJECT_DESIGN_SYSTEM_PROMPT,
                                format_model, format_requirements, format_subsystems)
from app.logging_config import get_logger
from app.schemas.design import (DecomposeRequest, DecompositionLLMOutput, DecompositionResult, Goal, GoalsLLMOutput,
                                GoalsRequest, GoalsResult, Link, Node, ObjectDesignLLMOutput, ObjectDesignRequest,
                                ObjectDesignResult, Reuse, Service, Subsystem)
from app.schemas.testgen import GenerationMetadata
from app.services.ai_service import get_ai_service
from app.services.testgen_service import packed

logger = get_logger("design_service")

MAX_GOALS = 8
MAX_REASON = 300
CANONICAL = {name.lower(): name for name in VOCABULARY}


def run_goals(request: GoalsRequest) -> GoalsResult:
    ai = get_ai_service()
    errors: list[str] = []
    budget_fn = getattr(ai, "content_budget", None)  # test fakes have none: everything in one call
    budget = budget_fn("design_goals", GOALS_SYSTEM_PROMPT, GoalsLLMOutput) if budget_fn else 10**9
    # shortcut: goals are one project-wide answer, so a project too big for one call sends its first requirements
    # only; summarise the rest first if real projects outgrow the smallest provider's per-call limit.
    sent = packed(request.requirements, format_requirements, max(500, budget))[0]
    if len(sent) < len(request.requirements):
        errors.append(f"only the first {len(sent)} of {len(request.requirements)} requirements fitted in one call")
    output, meta = ai.structured_extract(node_name="design_goals", system_prompt=GOALS_SYSTEM_PROMPT,
                                         user_content=format_requirements(sent), schema=GoalsLLMOutput)
    ids = {r.ref: r.id for r in sent}
    goals: dict[str, Goal] = {}
    for g in output.goals:
        name = CANONICAL.get(g.name.strip().lower())
        if not name:
            errors.append(f"dropped unknown goal {g.name!r}")
            continue
        if name in goals:
            continue
        unknown = [r for r in g.requirement_refs if r not in ids]
        if unknown:
            errors.append(f"{name}: dropped unknown requirements {', '.join(unknown)}")
        cited = list(dict.fromkeys(ids[r] for r in g.requirement_refs if r in ids))
        if not cited:
            errors.append(f"dropped {name}: it cites no requirement")
            continue
        goals[name] = Goal(name=name, reason=g.reason.strip()[:MAX_REASON], statement_ids=cited)
    if errors:
        logger.warning("design_goals_validation count=%d", len(errors))
    return GoalsResult(
        goals=list(goals.values())[:MAX_GOALS],
        errors=errors,
        metadata=GenerationMetadata(
            model_used=meta.get("model") or get_settings().active_model,
            llm_duration_seconds=meta.get("duration_seconds", 0.0),
            attempts=meta.get("attempts", 1),
        ),
    )


MAX_SUBSYSTEMS = 20  # the API's limit


def _slug(text):
    # 36 leaves room for a "-2" suffix within the 40 characters the API allows
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:36].strip("-") or "subsystem"


def _unique(value, taken, sep):
    out, n = value, 2
    while out in taken:
        out = f"{value}{sep}{n}"
        n += 1
    taken.add(out)
    return out


def run_decomposition(request: DecomposeRequest) -> DecompositionResult:
    ai = get_ai_service()
    errors: list[str] = []
    model_text = format_model(request.model)
    budget_fn = getattr(ai, "content_budget", None)  # test fakes have none: everything in one call
    budget = budget_fn("design_decomposition", DECOMPOSITION_SYSTEM_PROMPT, DecompositionLLMOutput) if budget_fn \
        else 10**9
    # shortcut: as for the goals, a project too big for one call sends its first requirements only.
    sent = packed(request.requirements, format_requirements, max(500, budget - len(model_text)))[0]
    if len(sent) < len(request.requirements):
        errors.append(f"only the first {len(sent)} of {len(request.requirements)} requirements fitted in one call")
    output, meta = ai.structured_extract(
        node_name="design_decomposition", system_prompt=DECOMPOSITION_SYSTEM_PROMPT,
        user_content=f"Requirements:\n{format_requirements(sent)}\n{model_text}", schema=DecompositionLLMOutput)

    # A subsystem left without a citation is dropped first, so dependencies on it are dropped as unknown below.
    refs = {r.ref: r.id for r in sent}
    drafts = []
    for d in output.subsystems:
        unknown = [r for r in d.requirement_refs if r not in refs]
        if unknown:
            errors.append(f"{d.name}: dropped unknown requirements {', '.join(unknown)}")
        cited = list(dict.fromkeys(refs[r] for r in d.requirement_refs if r in refs))
        if cited:
            drafts.append((d, cited))
        else:
            errors.append(f"dropped {d.name}: it cites no requirement")
    drafts = drafts[:MAX_SUBSYSTEMS]

    ids, names, by_ref = set(), set(), {}
    slugs = [_unique(_slug(d.id or d.name), ids, "-") for d, _ in drafts]
    for (d, _), slug in zip(drafts, slugs):
        by_ref.setdefault(d.id, slug)  # a duplicated id means the first subsystem that has it
        by_ref.setdefault(_slug(d.id), slug)
    classes = {c.lower(): c for c in request.model.classes}
    claimed = set()
    # Three-tier, the most widely used (layered) style, whatever the model returned: the top layer is tier 1, the
    # bottom one tier 3 and any between them tier 2 (fewer than three layers keep 1..n); the architecture is closed;
    # and a dependency stays in its tier or goes to the one directly below (anything else is dropped).
    order = sorted({d.layer for d, _ in drafts})
    layers = {n: i + 1 if len(order) <= 3 else 1 if i == 0 else 3 if i == len(order) - 1 else 2
              for i, n in enumerate(order)}
    tier = {slug: layers[d.layer] for (d, _), slug in zip(drafts, slugs)}
    subsystems = []
    for (d, cited), slug in zip(drafts, slugs):
        owned = []
        for c in d.classes:
            name = classes.get(c.strip().lower())
            if not name:
                errors.append(f"{d.name}: dropped unknown class {c!r}")
            elif name not in claimed:  # a class stays in the first subsystem that claims it
                claimed.add(name)
                owned.append(name)
        depends = []
        for ref in d.depends_on:
            target = by_ref.get(ref) or by_ref.get(_slug(ref))
            if not target:
                errors.append(f"{d.name}: dropped unknown dependency {ref!r}")
            elif not 0 <= tier[target] - tier[slug] <= 1:
                errors.append(f"{d.name}: dropped dependency {ref!r}: three-tier calls go to the same or next tier")
            elif target != slug and target not in depends:
                depends.append(target)
        services = [Service(name=s.name.strip()[:120], operations=[o.strip()[:120] for o in s.operations if o.strip()])
                    for s in d.services if s.name.strip()]
        subsystems.append(Subsystem(
            id=slug, name=_unique(d.name.strip()[:76] or slug, names, " "), description=d.description.strip()[:500],
            layer=layers[d.layer], services=services, classes=owned, depends_on=depends, statement_ids=cited))
    if errors:
        logger.warning("design_decomposition_validation count=%d", len(errors))
    return DecompositionResult(
        architecture="closed",
        subsystems=subsystems,
        errors=errors,
        metadata=GenerationMetadata(
            model_used=meta.get("model") or get_settings().active_model,
            llm_duration_seconds=meta.get("duration_seconds", 0.0),
            attempts=meta.get("attempts", 1),
        ),
    )


MAX_NODES = 20  # the API's limits
NODE_KINDS = {"device": "device", "execution_environment": "execution_environment",
              "execution environment": "execution_environment", "executionenvironment": "execution_environment"}
MECHANISMS = ("inheritance", "delegation")


def _note(text, limit):
    return (text or "").strip()[:limit]


def run_object_design(request: ObjectDesignRequest) -> ObjectDesignResult:
    """One LLM call: where the confirmed subsystems run, the links between the nodes and reuse notes. Validated like
    the other drafts: subsystems the decomposition does not have are dropped, node ids become unique slugs, links
    must join two different known nodes, and each subsystem gets at most one reuse note."""
    ai = get_ai_service()
    errors: list[str] = []
    design_text = format_subsystems(request)
    budget_fn = getattr(ai, "content_budget", None)  # test fakes have none: everything in one call
    budget = budget_fn("design_object", OBJECT_DESIGN_SYSTEM_PROMPT, ObjectDesignLLMOutput) if budget_fn else 10**9
    # The subsystems always go; the requirements fill what is left (they only hint at hardware and protocols).
    sent = packed(request.requirements, format_requirements, max(500, budget - len(design_text)))[0]
    if len(sent) < len(request.requirements):
        errors.append(f"only the first {len(sent)} of {len(request.requirements)} requirements fitted in one call")
    output, meta = ai.structured_extract(
        node_name="design_object", system_prompt=OBJECT_DESIGN_SYSTEM_PROMPT,
        user_content=f"{design_text}\nRequirements:\n{format_requirements(sent)}", schema=ObjectDesignLLMOutput)

    known = {s.id: s.id for s in request.subsystems}
    known.update({s.name.strip().lower(): s.id for s in request.subsystems if s.name.strip().lower() not in known})
    subsystem = lambda ref: known.get(ref) or known.get(ref.strip().lower()) or known.get(_slug(ref))  # noqa: E731

    taken, names, by_ref, nodes = set(), set(), {}, []
    for n in output.nodes[:MAX_NODES]:
        kind = NODE_KINDS.get(n.kind.strip().lower())
        if not kind:
            errors.append(f"{n.name}: unknown node kind {n.kind!r}, taken as a device")
            kind = "device"
        placed = []
        for ref in n.subsystem_ids:
            sid = subsystem(ref)
            if not sid:
                errors.append(f"{n.name}: dropped unknown subsystem {ref!r}")
            elif sid not in placed:
                placed.append(sid)
        slug = _unique(_slug(n.id or n.name), taken, "-")
        by_ref.setdefault(n.id, slug)
        by_ref.setdefault(_slug(n.id), slug)
        nodes.append(Node(id=slug, name=_unique(n.name.strip()[:76] or slug, names, " "), kind=kind,
                          subsystem_ids=placed))
    unplaced = [s.name for s in request.subsystems if not any(s.id in n.subsystem_ids for n in nodes)]
    if unplaced:
        errors.append(f"no node runs {', '.join(unplaced)}")

    links, pairs = [], set()
    for link in output.links:
        source, target = (by_ref.get(x) or by_ref.get(_slug(x)) for x in (link.source, link.target))
        if not source or not target or source == target:
            errors.append(f"dropped the link {link.source!r} - {link.target!r}: it needs two different known nodes")
        elif frozenset((source, target)) not in pairs:
            pairs.add(frozenset((source, target)))
            links.append(Link(source=source, target=target, label=_note(link.label, 80)))

    reuse, noted = [], set()
    for r in output.reuse:
        sid = subsystem(r.subsystem_id)
        component, pattern = _note(r.component, 200), _note(r.pattern, 200)
        if not sid:
            errors.append(f"dropped a reuse note for unknown subsystem {r.subsystem_id!r}")
        elif sid not in noted and (component or pattern):
            noted.add(sid)
            mechanism = r.mechanism.strip().lower()
            reuse.append(Reuse(subsystem_id=sid, component=component, pattern=pattern,
                               mechanism=mechanism if mechanism in MECHANISMS and component else ""))
    if errors:
        logger.warning("design_object_validation count=%d", len(errors))
    return ObjectDesignResult(
        nodes=nodes, links=links, reuse=reuse, errors=errors,
        metadata=GenerationMetadata(
            model_used=meta.get("model") or get_settings().active_model,
            llm_duration_seconds=meta.get("duration_seconds", 0.0),
            attempts=meta.get("attempts", 1),
        ),
    )
