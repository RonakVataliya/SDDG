"""Corners of the deterministic generators and shared rendering helpers: steps that draw nothing, one-branch
decisions, enums, exit actions, duplicate interfaces, unowned classes, engine config problems, escaping."""
import pytest

from app.activity.layout import prepare as prepare_activity, to_graph
from app.activity.mermaid_gen import to_mermaid as activity_mermaid
from app.activity.plantuml_gen import to_plantuml as activity_plantuml
from app.class_diagram.dot_gen import to_dot as class_dot
from app.class_diagram.mermaid_gen import to_mermaid as class_mermaid
from app.class_diagram.plantuml_gen import to_plantuml as class_plantuml
from app.component.layout import prepare as prepare_components
from app.design.decomposition import derive_decomposition
from app.dfd.mermaid_gen import to_mermaid as dfd_mermaid
from app.extraction_assessment import assess_extraction
from app.rendering import engines
from app.rendering.context import name_index, processes_block
from app.rendering.escape import AliasMap, puml
from app.schemas.activity import ActivityAction, ActivityBranch, ActivitySpec, ActivityStep
from app.schemas.activity import ActivityStepKind as AK
from app.schemas.class_diagram import ClassElement, ClassKind, ClassSpec
from app.schemas.component import ComponentElement, ComponentSpec
from app.schemas.dfd import DfdDataStore, DfdFlow, DfdProcess, DfdSpec
from app.schemas.diagram_common import DiagramMetadata
from app.schemas.elements import Actor, DataStore, Entity, Process
from app.schemas.results import ExtractionMetadata, ExtractionResult
from app.schemas.sequence import SequenceBranch, SequenceMessage, SequenceParticipant, SequenceSpec, SequenceStep
from app.schemas.sequence import StepKind as SK
from app.schemas.state import StateKind, StateNode, StateSpec, StateTransition
from app.sequence.layout import prepare as prepare_sequence
from app.services.diagram_pipeline import run_spec_pipeline
from app.state.dot_gen import to_dot as state_dot
from app.state.mermaid_gen import to_mermaid as state_mermaid
from app.state.plantuml_gen import to_plantuml as state_plantuml
from tests.diagram_helpers import FakeAIService, FakeKrokiService


# ---------------------------------------------------------------- activity
def act(aid, label):
    return ActivityAction(id=aid, label=label)


def one_branch_activity():
    return ActivitySpec(system="Shop", steps=[
        ActivityStep(action=act("AC-1", "Open cart")),
        ActivityStep(kind=AK.DECISION, question="Coupon?", branches=[
            ActivityBranch(condition="has one", actions=[act("AC-2", "Apply coupon")])]),
        ActivityStep(kind=AK.DECISION, question="Gift?", branches=[ActivityBranch(condition="yes"),
                                                                   ActivityBranch(condition="no")]),
        ActivityStep(kind=AK.PARALLEL, branches=[ActivityBranch(), ActivityBranch()]),
    ])


def test_activity_steps_that_draw_nothing_are_dropped():
    blocks = prepare_activity(one_branch_activity()).blocks
    assert [(b.kind, b.question) for b in blocks] == [(AK.ACTION, ""), (AK.DECISION, "Coupon?")]


def test_activity_one_branch_decision_gets_an_implicit_else():
    spec = one_branch_activity()
    nodes, edges = to_graph(prepare_activity(spec))
    decision = next(n.id for n in nodes if n.kind == "decision")
    assert {(e.source, e.label) for e in edges if e.source == decision} == {(decision, "has one"), (decision, "else")}
    assert any(n.kind == "merge" for n in nodes)

    source = activity_plantuml(spec)
    assert "if (Coupon?) then (has one)" in source and "else (else)\nendif" in source

    mermaid = activity_mermaid(spec)
    assert not any(line.startswith("  class ") and line.endswith(" bar") for line in mermaid.splitlines())
    assert mermaid.endswith(" terminal")  # no fork/join bars to style


# ---------------------------------------------------------------- class
def enum_spec():
    return ClassSpec(system="Shop", classes=[ClassElement(id="C-1", name="Status", kind=ClassKind.ENUM,
                                                          enum_values=["OPEN", "PAID"])])


def test_enum_values_are_drawn_by_every_engine():
    dot = class_dot(enum_spec())
    assert "OPEN<BR/>PAID" in dot
    assert dot.count("<HR/>") == 1  # an enum without members has only its values compartment
    assert "OPEN" in class_mermaid(enum_spec()) and "PAID" in class_mermaid(enum_spec())
    puml_source = class_plantuml(enum_spec())
    assert 'enum "Status"' in puml_source and "  OPEN" in puml_source and "  PAID" in puml_source


# ---------------------------------------------------------------- component
def test_component_interfaces_are_deduplicated_and_blank_ones_ignored():
    spec = ComponentSpec(system="S", components=[
        ComponentElement(id="CMP-1", name="Orders", provided_interfaces=["IOrders", "iorders", "   "])])
    assert [(i.key, i.name) for i in prepare_components(spec).interfaces] == [("CMP-1::iorders", "IOrders")]


# ---------------------------------------------------------------- design decomposition
def test_relations_of_classes_no_subsystem_owns_are_ignored():
    content = {"architecture": "closed", "subsystems": [
        {"id": "booking", "name": "Booking", "layer": 1, "classes": ["Appointment"], "depends_on": []}]}
    owned = {"classes": ["Appointment"], "relations": [{"source": "Appointment", "target": "Appointment"}]}
    with_unowned = {"classes": ["Appointment"],
                    "relations": [*owned["relations"], {"source": "Appointment", "target": "Audit"}]}
    assert derive_decomposition(content, with_unowned) == derive_decomposition(content, owned)
    assert derive_decomposition(content, owned)["subsystems"][0]["coupling"] == 0


# ---------------------------------------------------------------- dfd
def test_dfd_mermaid_without_external_entities_has_no_entity_class():
    spec = DfdSpec(system="S", processes=[DfdProcess(id="P-1", name="Save")],
                   data_stores=[DfdDataStore(id="DS-1", name="Orders")],
                   flows=[DfdFlow(id="F-1", source_id="P-1", target_id="DS-1", label="order")])
    source = dfd_mermaid(spec)
    assert "classDef entity" in source and " entity\n" not in source and not source.endswith(" entity")


# ---------------------------------------------------------------- extraction assessment
def test_assessment_reports_when_nothing_was_split():
    issues, _ = assess_extraction([], actors=[], entities=[], processes=[], data_stores=[], data_flows=[],
                                  interactions=[], relationships=[])
    assert [i.code for i in issues] == ["no_requirements"]


# ---------------------------------------------------------------- sequence
def test_optional_fragment_with_several_branches_is_merged_into_one():
    m = [SequenceMessage(id=f"M-{n}", from_id="PT-1", to_id="PT-2", label=f"m{n}") for n in (1, 2)]
    spec = SequenceSpec(system="S", participants=[SequenceParticipant(id="PT-1", name="A"),
                                                  SequenceParticipant(id="PT-2", name="B")],
                        steps=[SequenceStep(kind=SK.OPT, branches=[SequenceBranch(condition="first", messages=[m[0]]),
                                                                   SequenceBranch(condition="second", messages=[m[1]])])])
    [block] = prepare_sequence(spec).blocks
    assert block.kind == SK.OPT
    assert [(c, [x.id for x in ms]) for c, ms in block.branches] == [("first", ["M-1", "M-2"])]


# ---------------------------------------------------------------- state
def state_with_exit_action():
    return StateSpec(system="Shop", subject="Order", states=[
        StateNode(id="I", name="start", kind=StateKind.INITIAL),
        StateNode(id="S-1", name="Open", exit_action="close cart"),
        StateNode(id="F", name="end", kind=StateKind.FINAL),
    ], transitions=[StateTransition(id="T-1", source_id="I", target_id="S-1"),
                    StateTransition(id="T-2", source_id="S-1", target_id="F", event="pay")])


@pytest.mark.parametrize("generator", [state_dot, state_mermaid, state_plantuml])
def test_state_exit_actions_are_drawn(generator):
    source = generator(state_with_exit_action())
    assert "exit / close cart" in source and "entry /" not in source


# ---------------------------------------------------------------- rendering helpers
def test_name_index_skips_unnamed_elements_and_process_details_are_listed():
    class Unnamed:
        id, name = "X-1", ""

    assert name_index([Actor(id="A-1", name="User"), Unnamed()]) == {"A-1": "User"}
    block = processes_block([Process(id="P-1", name="Pay", inputs=["card"], outputs=["receipt"], triggers="checkout")])
    assert block.endswith("| inputs: card; outputs: receipt; trigger: checkout")


def test_engine_helpers_report_misconfigured_types(monkeypatch):
    assert engines.supported_engines("activity") == ["graphviz", "mermaid", "plantuml"]
    assert engines.supported_engines("nope") == []
    assert engines.check_engine_config() == []
    monkeypatch.setitem(engines.ENGINE_FOR_DIAGRAM, "component", "mermaid")
    [problem] = engines.check_engine_config()
    assert problem.startswith("Engine 'mermaid' is not available for 'component' diagrams.")


def test_plantuml_escapes_a_leading_heading_marker():
    assert puml("= Title") == "&#61; Title"
    assert puml("!include x") == "&#33;include x"


def test_alias_map_membership():
    alias = AliasMap()
    alias("EE-001")
    assert "EE-001" in alias and "EE-002" not in alias


def test_element_index_names_every_element():
    result = ExtractionResult(
        actors=[Actor(id="A-1", name="User")], entities=[Entity(id="E-1", name="Order")],
        processes=[Process(id="P-1", name="Pay")], data_stores=[DataStore(id="DS-1", name="Orders")],
        metadata=ExtractionMetadata(model_used="m", requirement_count=0, total_duration_seconds=0,
                                    timing_target_seconds=1, met_timing_target=True),
    )
    assert result.element_index() == {"A-1": "User", "E-1": "Order", "P-1": "Pay", "DS-1": "Orders"}


# ---------------------------------------------------------------- shared pipeline
def test_spec_pipeline_without_finalize_reports_validation_errors():
    spec = DfdSpec(system="S", processes=[DfdProcess(id="P-1", name="Save")])
    kroki = FakeKrokiService()
    out = run_spec_pipeline(
        diagram_type="dfd", node_name="dfd_spec", system_prompt="p", user_content="u", spec_schema=DfdSpec,
        validate=lambda s: ["P-1 is lonely"], generators={"graphviz": lambda s: "digraph {}"},
        ai=FakeAIService(spec), kroki=kroki,
    )
    assert out.spec == spec and out.errors == ["P-1 is lonely"] and out.source == "digraph {}"
    assert isinstance(out.metadata, DiagramMetadata) and out.metadata.engine == "graphviz"
    assert kroki.calls == [{"source": "digraph {}", "engine": "graphviz"}]
