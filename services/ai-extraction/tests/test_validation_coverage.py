"""Every non-fatal check of the per-diagram validate_spec functions, one spec per family of problems."""
from app.activity.validation import validate_spec as validate_activity
from app.class_diagram.validation import validate_spec as validate_class
from app.component.validation import validate_spec as validate_component
from app.dfd.validation import validate_spec as validate_dfd
from app.schemas.activity import ActivityAction, ActivityBranch, ActivityLane, ActivitySpec, ActivityStep
from app.schemas.activity import ActivityStepKind as AK
from app.schemas.class_diagram import ClassElement, ClassKind, ClassRelation, ClassSpec
from app.schemas.component import ComponentDependency, ComponentElement, ComponentSpec
from app.schemas.dfd import DfdDataStore, DfdExternalEntity, DfdSpec
from app.schemas.elements import RelationshipType
from app.schemas.sequence import SequenceBranch, SequenceMessage, SequenceParticipant, SequenceSpec, SequenceStep
from app.schemas.sequence import StepKind as SK
from app.schemas.state import StateKind, StateNode, StateSpec, StateTransition
from app.schemas.usecase import UseCaseAssociation, UseCaseElement, UseCaseExtend, UseCaseInclude, UseCaseSpec
from app.sequence.validation import validate_spec as validate_sequence
from app.state.validation import validate_spec as validate_state
from app.usecase.validation import validate_spec as validate_usecase


# ---------------------------------------------------------------- activity
def test_activity_reports_malformed_steps_lanes_and_unknown_ids():
    spec = ActivitySpec(
        system="S",
        lanes=[ActivityLane(id="L-1", name="User")],
        steps=[
            ActivityStep(kind=AK.ACTION, action=None),
            ActivityStep(kind=AK.DECISION, question="  ", branches=[
                ActivityBranch(actions=[ActivityAction(id="AC-1", label="Go", lane_id="L-9",
                                                       source_process_ids=["P-9"])])]),
            ActivityStep(kind=AK.PARALLEL, branches=[ActivityBranch(actions=[ActivityAction(id="AC-1", label="Again")])]),
            ActivityStep(kind=AK.LOOP, question="More?", branches=[]),
        ],
    )
    errors = validate_activity(spec, known_actor_ids=set(), known_process_ids=set())
    assert errors == [
        "Step 1: kind 'action' without an action (skipped)",
        "Step 2: decision has no question",
        "Step 2: decision has 1 branch(es); drawn with an implicit 'else'",
        "Step 3: parallel block needs two branches with actions",
        "Step 4: loop has no actions to repeat (skipped)",
        "Duplicate id 'AC-1' (only the first is drawn)",
        "Action AC-1: unknown lane_id 'L-9'",
        "Action AC-1: unknown approved id 'P-9'",
        "Lane L-1 'User' has no actions (not drawn)",
    ]


def test_activity_without_any_action():
    assert validate_activity(ActivitySpec(system="S")) == ["An activity diagram needs at least one action"]


# ---------------------------------------------------------------- class
def test_class_without_classes():
    assert validate_class(ClassSpec(system="S")) == ["A class diagram needs at least one class"]


def test_class_duplicates_self_inheritance_and_empty_enum():
    spec = ClassSpec(
        system="S",
        classes=[ClassElement(id="C-1", name="Status", kind=ClassKind.ENUM),
                 ClassElement(id="C-1", name="Status copy")],
        relations=[ClassRelation(id="R-1", source_id="C-1", target_id="C-1", type=RelationshipType.INHERITANCE)],
    )
    errors = validate_class(spec)
    assert "Duplicate id 'C-1' (only the first is drawn)" in errors
    assert "Relation R-1: class 'C-1' cannot inheritance itself (not drawn)" in errors
    assert any(e.startswith("Inheritance cycle through class") for e in errors)
    assert any(e.startswith("Enum C-1 ") and e.endswith("has no values") for e in errors)


# ---------------------------------------------------------------- component
def test_component_without_components_skips_the_connectivity_check():
    assert validate_component(ComponentSpec(system="S")) == ["A component diagram needs at least one component"]


def test_component_duplicates_missing_and_self_dependencies():
    spec = ComponentSpec(
        system="S",
        components=[ComponentElement(id="CMP-1", name="Web"), ComponentElement(id="CMP-1", name="Web 2"),
                    ComponentElement(id="CMP-2", name="DB")],
        dependencies=[ComponentDependency(id="D-1", source_id="CMP-1", target_id="CMP-9"),
                      ComponentDependency(id="D-2", source_id="CMP-2", target_id="CMP-2")],
    )
    assert validate_component(spec) == [
        "Duplicate id 'CMP-1' (only the first is drawn)",
        "Dependency D-1: unknown component id 'CMP-9' (not drawn)",
        "Dependency D-2: component 'CMP-2' depends on itself (not drawn)",
        "Component CMP-1 'Web' has no dependencies",
        "Component CMP-1 'Web 2' has no dependencies",
        "Component CMP-2 'DB' has no dependencies",
    ]


# ---------------------------------------------------------------- dfd
def test_dfd_without_processes_and_with_an_unconnected_duplicate_store():
    spec = DfdSpec(
        system="S",
        external_entities=[DfdExternalEntity(id="EE-1", name="User")],
        data_stores=[DfdDataStore(id="DS-1", name="Orders"), DfdDataStore(id="DS-1", name="Orders again")],
    )
    assert validate_dfd(spec) == [
        "Duplicate id 'DS-1' (only the first is drawn)",
        "A DFD needs at least one process",
        "Data store DS-1 'Orders' is not connected to any flow",
        "Data store DS-1 'Orders again' is not connected to any flow",
    ]


# ---------------------------------------------------------------- sequence
def msg(mid, a="PT-1", b="PT-1"):
    return SequenceMessage(id=mid, from_id=a, to_id=b, label="x")


def test_sequence_malformed_steps_and_duplicate_messages():
    spec = SequenceSpec(
        system="S",
        participants=[SequenceParticipant(id="PT-1", name="User")],
        steps=[
            SequenceStep(kind=SK.MESSAGE, message=None),
            SequenceStep(kind=SK.ALT, branches=[]),
            SequenceStep(kind=SK.OPT, branches=[SequenceBranch(condition="ok", messages=[msg("M-1")]),
                                                SequenceBranch(messages=[])]),
            SequenceStep(kind=SK.MESSAGE, message=msg("M-1")),
        ],
    )
    assert validate_sequence(spec) == [
        "Step 1: kind 'message' without a message (skipped)",
        "Step 2: 'alt' fragment has no messages (skipped)",
        "Step 3: 'opt' should have one branch (branches merged)",
        "Step 3: branch '' has no messages",
        "Duplicate id 'M-1' (only the first is drawn)",
    ]


def test_sequence_without_messages():
    spec = SequenceSpec(system="S", participants=[SequenceParticipant(id="PT-1", name="User")])
    assert validate_sequence(spec) == [
        "A sequence diagram needs at least one message",
        "Participant PT-1 'User' sends or receives no message (not drawn)",
    ]


# ---------------------------------------------------------------- state
def test_state_bad_parents_bad_transitions_and_unknown_sources():
    spec = StateSpec(
        system="S", subject="Order",
        states=[
            StateNode(id="I", name="start", kind=StateKind.INITIAL),
            StateNode(id="S-1", name="Open", source_ids=["X-1"]),
            StateNode(id="S-1", name="Open twice"),
            StateNode(id="S-2", name="Sub", parent_id="S-9"),
            StateNode(id="F", name="end", kind=StateKind.FINAL),
            StateNode(id="C", name="?", kind=StateKind.CHOICE),
        ],
        transitions=[
            StateTransition(id="T-1", source_id="I", target_id="S-9"),
            StateTransition(id="T-2", source_id="S-1", target_id="I"),
            StateTransition(id="T-3", source_id="F", target_id="S-1"),
            StateTransition(id="T-4", source_id="C", target_id="S-1"),
        ],
    )
    errors = validate_state(spec, known_source_ids=set())
    for expected in (
        "Duplicate id 'S-1' (only the first is drawn)",
        "State S-2: parent 'S-9' is not a top-level state (drawn flat)",
        "Transition T-1: unknown state id 'S-9' (not drawn)",
        "Transition T-2: enters an initial state (not drawn)",
        "Transition T-3: leaves a final state (not drawn)",
        "Choice C has fewer than two outgoing transitions",
        "Choice C has a transition without a guard",
        "State S-1: unknown approved id 'X-1'",
    ):
        assert expected in errors


def test_state_without_states_or_initial_skips_reachability():
    spec = StateSpec(system="S", subject="Order", states=[StateNode(id="F", name="end", kind=StateKind.FINAL)])
    assert validate_state(spec) == [
        "A state diagram needs at least one state",
        "Expected exactly one top-level initial state (found 0)",
    ]


# ---------------------------------------------------------------- use case
def test_usecase_reports_every_dangling_reference():
    spec = UseCaseSpec(
        system="S",
        usecases=[UseCaseElement(id="UC-1", name="Login")],
        associations=[UseCaseAssociation(actor_id="A-1", usecase_id="UC-9")],
        includes=[UseCaseInclude(base_usecase_id="UC-8", included_usecase_id="UC-7")],
        extends=[UseCaseExtend(base_usecase_id="UC-6", extending_usecase_id="UC-5")],
    )
    assert validate_usecase(spec, known_actor_ids={"A-1"}) == [
        "Association: unknown usecase_id 'UC-9'",
        "Include: unknown base_usecase_id 'UC-8'",
        "Include: unknown included_usecase_id 'UC-7'",
        "Extend: unknown base_usecase_id 'UC-6'",
        "Extend: unknown extending_usecase_id 'UC-5'",
    ]


def test_known_references_are_accepted_next_to_unknown_ones():
    activity = ActivitySpec(system="S", steps=[ActivityStep(action=ActivityAction(
        id="AC-1", label="Go", source_process_ids=["P-1", "P-9"]))])
    assert validate_activity(activity, known_process_ids={"P-1"}) == ["Action AC-1: unknown approved id 'P-9'"]

    state = StateSpec(system="S", subject="Order",
                      states=[StateNode(id="I", name="start", kind=StateKind.INITIAL),
                              StateNode(id="S-1", name="Open", source_ids=["E-1", "E-9"]),
                              StateNode(id="F", name="end", kind=StateKind.FINAL)],
                      transitions=[StateTransition(id="T-1", source_id="I", target_id="S-1"),
                                   StateTransition(id="T-2", source_id="S-1", target_id="F")])
    assert validate_state(state, known_source_ids={"E-1"}) == ["State S-1: unknown approved id 'E-9'"]

    usecase = UseCaseSpec(
        system="S",
        usecases=[UseCaseElement(id="UC-1", name="Pay"), UseCaseElement(id="UC-2", name="Log")],
        associations=[UseCaseAssociation(actor_id="A-1", usecase_id="UC-1")],
        includes=[UseCaseInclude(base_usecase_id="UC-1", included_usecase_id="UC-2")],
        extends=[UseCaseExtend(base_usecase_id="UC-1", extending_usecase_id="UC-2")],
    )
    assert validate_usecase(usecase, known_actor_ids={"A-1"}) == []
