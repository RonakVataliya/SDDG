"""
Schemas for test generation (Tests feature, Sprint 3 stream 6).

AI request 1 (POST /tests/criteria): acceptance criteria, conditions, flows, performance targets and testability
questions for up to 5 requirements. Equivalence classes, boundary values and draft cases are NOT produced here: the
plain-code engine computes them from the conditions (app/testgen/blackbox.py, POST /tests/derive).
"""
from enum import Enum
from typing import List, Literal, Optional

from pydantic import BaseModel, Field

MAX_REQUIREMENTS_PER_REQUEST = 5


class ConditionKind(str, Enum):
    RANGE = "range"  # a number with a lower and/or upper limit
    COUNT = "count"  # how many of something; never below zero
    SET = "set"      # one of a fixed list of values


class FlowKind(str, Enum):
    BASIC = "basic"
    ALTERNATE = "alternate"
    EXCEPTION = "exception"  # an error the system must handle, e.g. the payment service is down


class Criterion(BaseModel):
    given: str = Field(description="Starting state, e.g. 'A patient holding 1 upcoming appointment'")
    when: str = Field(description="The action, e.g. 'they book a Consultation 10 days ahead'")
    then: str = Field(description="The observable result, e.g. 'the booking is confirmed and shown in their list'")


class ConditionSpec(BaseModel):
    name: str = Field(description="snake_case name of the input, e.g. days_ahead")
    kind: ConditionKind
    description: str = Field(default="", description="Short plain words, e.g. 'days ahead of today'")
    min_value: Optional[float] = Field(default=None, description="Lower limit stated in the requirement (range/count)")
    max_value: Optional[float] = Field(default=None, description="Upper limit stated in the requirement (range/count)")
    unit: Optional[str] = Field(default=None, description="e.g. days, characters, seconds")
    values: List[str] = Field(default_factory=list, description="Valid values of a set")
    invalid_values: List[str] = Field(default_factory=list,
                                      description="1-2 realistic values a set must reject, e.g. 'Surgery'")


class Flow(BaseModel):
    kind: FlowKind
    text: str = Field(description="One sentence")


class PerformanceTarget(BaseModel):
    measure: str = Field(description="What is measured, e.g. 'appointment list load time'")
    limit: float
    unit: str = Field(description="e.g. s, ms, requests/s")
    load: Optional[str] = Field(default=None, description="Load it must hold under, e.g. '50 receptionists'")


class RequirementDesign(BaseModel):
    requirement_id: str = Field(description="The id given in the input, e.g. R-004")
    testable: bool = Field(description="False when a vague or missing detail stops a tester from checking it")
    question: Optional[str] = Field(default=None, description="One short question that would make it testable")
    suggestion_template: Optional[str] = Field(
        default=None,
        description="The requirement rewritten with the literal placeholder {answer} where the user's answer goes")
    criteria: List[Criterion] = Field(default_factory=list)
    conditions: List[ConditionSpec] = Field(default_factory=list)
    flows: List[Flow] = Field(default_factory=list)
    performance_targets: List[PerformanceTarget] = Field(default_factory=list)


class CriteriaLLMOutput(BaseModel):
    """What the LLM returns for AI request 1."""
    requirements: List[RequirementDesign]


class RequirementInput(BaseModel):
    id: str = Field(min_length=1, max_length=20)
    text: str = Field(min_length=1, max_length=2000)


class CriteriaRequest(BaseModel):
    requirements: List[RequirementInput] = Field(min_length=1, max_length=MAX_REQUIREMENTS_PER_REQUEST)


class GenerationMetadata(BaseModel):
    model_used: str
    llm_duration_seconds: float
    attempts: int


class CriteriaResult(BaseModel):
    requirements: List[RequirementDesign]
    errors: List[str] = Field(default_factory=list, description="Problems found and fixed or dropped by validation")
    metadata: GenerationMetadata


# ---------------------------------------------------------------------------------------------------------------------
# Use case flows (POST /tests/use-case-flows): the use case descriptions of the Analysis stage.
# ---------------------------------------------------------------------------------------------------------------------

MAX_USE_CASES_PER_REQUEST = 5


class UseCaseInput(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    actors: List[str] = Field(default_factory=list, max_length=20)
    requirements: List[RequirementInput] = Field(default_factory=list, max_length=20)


class UseCaseFlowsRequest(BaseModel):
    use_cases: List[UseCaseInput] = Field(min_length=1, max_length=MAX_USE_CASES_PER_REQUEST)


class Branch(BaseModel):
    at_step: int = Field(description="The number of the basic-flow step where it starts")
    condition: str = Field(description="What is different at that step, one short sentence")
    steps: List[str] = Field(default_factory=list, description="What happens then, one short sentence each")


class UseCaseDescription(BaseModel):
    """What the LLM writes for one use case, in the lecture template."""
    name: str = Field(description="The use case name given in the input, exactly")
    preconditions: List[str] = Field(default_factory=list)
    basic_flow: List[str] = Field(default_factory=list, description="Numbered steps, one short sentence each")
    alternate_flows: List[Branch] = Field(default_factory=list)
    exception_flows: List[Branch] = Field(default_factory=list)
    postconditions: List[str] = Field(default_factory=list)


class UseCaseFlowsLLMOutput(BaseModel):
    use_cases: List[UseCaseDescription]


class UseCaseFlow(BaseModel):
    """One stored row: the basic flow's steps one per line; a branch's condition, then its steps, one per line; or
    one precondition or postcondition."""
    kind: Literal["basic", "alternate", "exception", "precondition", "postcondition"]
    text: str
    at_step: Optional[int] = None


class UseCaseFlows(BaseModel):
    name: str
    flows: List[UseCaseFlow]


class UseCaseFlowsResult(BaseModel):
    use_cases: List[UseCaseFlows]
    errors: List[str] = Field(default_factory=list, description="Problems found and fixed or dropped by validation")
    metadata: GenerationMetadata


# ---------------------------------------------------------------------------------------------------------------------
# AI request 2 (POST /tests/steps): preconditions, steps and expected results for kept draft cases only.
# ---------------------------------------------------------------------------------------------------------------------

MAX_CASES_PER_REQUEST = 6


class StepCaseInput(BaseModel):
    case_id: str = Field(min_length=1, max_length=80)
    requirement_id: str = Field(min_length=1, max_length=20)
    requirement_text: str = Field(min_length=1, max_length=2000)
    title: str = Field(min_length=1, max_length=300)
    technique: str = Field(max_length=20)
    kind: str = Field(max_length=20)
    test_data: dict[str, str | int | float] = Field(default_factory=dict)
    expected_outcome: Optional[str] = Field(default=None, description="accepted, rejected, or none for flows/targets")


class StepsRequest(BaseModel):
    cases: List[StepCaseInput] = Field(min_length=1, max_length=MAX_CASES_PER_REQUEST)


class CaseSteps(BaseModel):
    case_id: str = Field(description="The case_id given in the input")
    preconditions: List[str] = Field(description="1-3 things that must be true before the test starts")
    steps: List[str] = Field(description="3-7 concrete actions a tester performs, in order")
    expected_result: str = Field(description="What the tester must observe")


class StepsLLMOutput(BaseModel):
    cases: List[CaseSteps]


class StepsResult(BaseModel):
    cases: List[CaseSteps]
    errors: List[str] = Field(default_factory=list)
    metadata: GenerationMetadata
