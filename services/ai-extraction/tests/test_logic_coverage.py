"""Plain-code corners of test generation, system design, quality checks and the extraction graph (LLM faked)."""
import pytest

import app.graph.nodes.split as split_mod
import app.services.design_service as design
import app.services.extraction_service as extraction
import app.services.testgen_service as testgen
from app.config import get_settings
from app.graph.deterministic_split import deterministic_split
from app.graph.node_runner import canonical_elements, canonical_relations, chunk_requirements
from app.schemas.design import (
    DecomposeRequest,
    DecompositionLLMOutput,
    GoalDraft,
    GoalsLLMOutput,
    GoalsRequest,
    RequirementInput as DesignRequirement,
    SubsystemDraft,
)
from app.schemas.elements import Actor, Relationship, RelationshipType
from app.schemas.requirements import RequirementLabel, RequirementSplitResult, RequirementStatement
from app.schemas.testgen import (
    ConditionKind,
    ConditionSpec,
    CriteriaLLMOutput,
    CriteriaRequest,
    Criterion,
    RequirementDesign,
    RequirementInput,
)
from app.services.quality_checker import analyze_requirements, detect_ambiguity
from app.testgen import blackbox


class FixedAI:
    """Answers every structured call with the same output; optionally exposes a content budget."""

    def __init__(self, output, budget=None):
        self.output, self.calls = output, []
        if budget is not None:
            self.content_budget = lambda node, prompt, schema: budget

    def structured_extract(self, *, node_name, system_prompt, user_content, schema):
        self.calls.append(user_content)
        return self.output, {"duration_seconds": 0.1, "attempts": 1, "model": "fake-model"}


# ---------------------------------------------------------------- test generation: AI request 1 clean-up
def test_criteria_cleanup_renames_drops_and_ignores_repeats(monkeypatch):
    design_one = RequirementDesign(
        requirement_id="R-1", testable=True, criteria=[],
        conditions=[ConditionSpec(name="Days", kind=ConditionKind.RANGE, min_value=1, max_value=5),
                    ConditionSpec(name="days", kind=ConditionKind.COUNT, max_value=3),
                    ConditionSpec(name="Open", kind=ConditionKind.RANGE)],
    )
    repeat = RequirementDesign(requirement_id="R-1", testable=False, question="Ignored?")
    ai = FixedAI(CriteriaLLMOutput(requirements=[design_one, repeat]))
    monkeypatch.setattr(testgen, "get_ai_service", lambda: ai)

    result = testgen.run_criteria(CriteriaRequest(requirements=[RequirementInput(id="R-1", text="Book 1-5 days.")]))
    [kept] = result.requirements
    assert kept.testable is True  # the first entry wins, the repeat is ignored
    assert [(c.name, c.min_value, c.max_value) for c in kept.conditions] == [("days", 1, 5), ("days_2", 0.0, 3)]
    assert result.errors == ["R-1: dropped range 'open' with no limits", "R-1: no acceptance criteria returned"]
    assert result.metadata.model_used == "fake-model"


def test_packed_with_nothing_makes_no_groups():
    assert testgen.packed([], str, 100) == []
    assert testgen.packed(["aa", "bb", "cc"], "".join, 4) == [["aa", "bb"], ["cc"]]


# ---------------------------------------------------------------- test generation: black-box derive
@pytest.mark.parametrize("condition,classes,boundaries,nominal", [
    ({"kind": "range", "min": 2, "max": None}, ["≥ 2", "< 2"], [1, 2, 3], 2),
    ({"kind": "range", "min": None, "max": 9}, ["≤ 9", "> 9"], [8, 9, 10], 9),
    ({"kind": "count", "min": None, "max": None}, ["≥ 0"], [0], 0),
    ({"kind": "count", "min": 1, "max": None}, ["≥ 1", "< 1"], [0, 1], 1),
])
def test_open_ended_conditions(condition, classes, boundaries, nominal):
    assert [c["label"] for c in blackbox.classes(condition)] == classes
    assert [b["value"] for b in blackbox.boundaries(condition)] == boundaries
    assert blackbox.nominal(condition) == nominal


def test_unbounded_range_has_no_classes_or_boundaries():
    unbounded = {"kind": "range", "min": None, "max": None}
    assert blackbox.classes(unbounded) == [] and blackbox.boundaries(unbounded) == []
    assert blackbox.nominal(unbounded) == 0


def test_with_classes_adds_the_derived_values():
    c = {"name": "held", "kind": "count", "min": 0, "max": 2}
    assert blackbox.with_classes(c) == {**c, "classes": blackbox.classes(c), "boundaries": blackbox.boundaries(c)}
    assert [b["value"] for b in blackbox.with_classes(c)["boundaries"]] == [0, 2, 3]


# ---------------------------------------------------------------- system design
LONG = [DesignRequirement(id=f"st_{n}", ref=f"R-00{n}", text="Patients book appointments online. " * 12)
        for n in (1, 2)]


def test_goals_send_only_what_fits_one_call(monkeypatch):
    ai = FixedAI(GoalsLLMOutput(goals=[GoalDraft(name="Reliability", reason="r", requirement_refs=["R-001"])]),
                 budget=0)
    monkeypatch.setattr(design, "get_ai_service", lambda: ai)
    result = design.run_goals(GoalsRequest(requirements=LONG))
    assert result.errors == ["only the first 1 of 2 requirements fitted in one call"]
    assert "R-002" not in ai.calls[0] and [g.statement_ids for g in result.goals] == [["st_1"]]


def test_clean_goals_have_no_errors(monkeypatch):
    ai = FixedAI(GoalsLLMOutput(goals=[GoalDraft(name="Reliability", reason="r", requirement_refs=["R-001"])]))
    monkeypatch.setattr(design, "get_ai_service", lambda: ai)
    result = design.run_goals(GoalsRequest(requirements=LONG))
    assert result.errors == [] and result.goals[0].name == "Reliability"


def subsystem(**kw):
    base = {"id": "booking", "name": "Booking", "description": "Books.", "layer": 1, "services": [], "classes": [],
            "depends_on": [], "requirement_refs": ["R-001"]}
    return SubsystemDraft(**{**base, **kw})


def test_decomposition_sends_only_what_fits_one_call(monkeypatch):
    ai = FixedAI(DecompositionLLMOutput(architecture="closed", subsystems=[subsystem()]), budget=0)
    monkeypatch.setattr(design, "get_ai_service", lambda: ai)
    result = design.run_decomposition(DecomposeRequest(requirements=LONG))
    assert result.errors == ["only the first 1 of 2 requirements fitted in one call"]
    assert "R-002" not in ai.calls[0]


def test_clean_decomposition_has_no_errors(monkeypatch):
    ai = FixedAI(DecompositionLLMOutput(architecture="Open", subsystems=[subsystem()]))
    monkeypatch.setattr(design, "get_ai_service", lambda: ai)
    result = design.run_decomposition(DecomposeRequest(requirements=LONG))
    assert result.errors == [] and result.architecture == "closed"  # three-tier is always closed
    assert [(s.id, s.statement_ids) for s in result.subsystems] == [("booking", ["st_1"])]


# ---------------------------------------------------------------- quality checks
def test_blank_text_has_no_rule_flags():
    assert detect_ambiguity("R-1", "   ") == []


def test_repeated_requirements_are_flagged_once():
    vague = {"id": "R-1", "text": "The system should be user-friendly."}
    once, twice = analyze_requirements([vague]), analyze_requirements([vague, vague])
    assert once.total_flags > 0
    assert twice.total_flags == once.total_flags and twice.flags == once.flags


# ---------------------------------------------------------------- extraction graph
def test_missed_timing_target_is_still_a_result(monkeypatch):
    slow = get_settings().model_copy(update={"EXTRACTION_TIMING_TARGET_SECONDS": -1.0})
    monkeypatch.setattr(extraction, "get_settings", lambda: slow)
    result = extraction.run_extraction_pipeline(requirements=[RequirementStatement(id="R-001", text="Log in.")],
                                                diagram_types=["activity"], done_nodes=["processes"])
    assert result.metadata.met_timing_target is False and result.metadata.timing_target_seconds == -1.0


def test_elements_whose_name_is_only_filler_are_dropped():
    items = [Actor(id="x1", name="The"), Actor(id="x2", name="Customer")]
    elements, remap = canonical_elements("actors", items)
    assert [e.name for e in elements] == ["Customer"] and "x1" not in remap


def test_repeated_relations_merge_their_sources():
    rel = Relationship(id="r1", source_id="E-1", target_id="E-2", type=RelationshipType.ASSOCIATION,
                       source_refs=["R-001"])
    again = rel.model_copy(update={"id": "r2", "source_refs": ["R-002", "R-001"]})
    [merged] = canonical_relations("relationships", [rel, again])
    assert merged.source_refs == ["R-001", "R-002"] and merged.id.startswith("REL-")


def test_no_requirements_make_no_batches():
    assert chunk_requirements([], 100) == []


def test_rule_split_labels_stories_and_keeps_unplaced_lines():
    text = "As a user, I want to log in.\n\nThe system shall log out.\nThe system shall save.\n" \
           "The system shall print.\nrandom note"
    statements = deterministic_split(text)
    assert [(s.id, s.text, s.labels[0]) for s in statements] == [
        ("R-001", "As a user, I want to log in.", RequirementLabel.USER_STORY),
        ("R-002", "The system shall log out.", RequirementLabel.FUNCTIONAL),
        ("R-003", "The system shall save.", RequirementLabel.FUNCTIONAL),
        ("R-004", "The system shall print.", RequirementLabel.FUNCTIONAL),
        ("R-005", "random note", RequirementLabel.UNKNOWN),
    ]
    assert statements[1].source_location.line_start == 3  # the blank line still counts


def test_rules_first_falls_back_to_the_llm_for_prose(monkeypatch):
    rules_first = get_settings().model_copy(update={"SPLIT_MODE": "rules_first"})
    monkeypatch.setattr(split_mod, "get_settings", lambda: rules_first)
    ai = FixedAI(RequirementSplitResult(requirements=[RequirementStatement(id="R-001", text="Users log in.")]))
    monkeypatch.setattr(split_mod, "get_ai_service", lambda: ai)
    out = split_mod.split_requirements({"raw_input": "Users log in and then they browse around for a while."})
    assert [r.text for r in out["requirements"]] == ["Users log in."] and len(ai.calls) == 1
