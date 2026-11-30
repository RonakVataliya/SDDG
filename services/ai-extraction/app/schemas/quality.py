"""
Pydantic schemas for the Requirement Quality Checker.
"""
from enum import Enum
from typing import Dict, List, Optional

from pydantic import BaseModel, Field


class QualityIssueType(str, Enum):
    """The three categories of requirement quality issues."""
    AMBIGUOUS = "ambiguous"
    INCOMPLETE = "incomplete"
    CONFLICT = "conflict"


# Single source of truth for what each category means (also returned in every response).
CATEGORY_MEANINGS: Dict[str, str] = {
    "ambiguous": "Vague or subjective wording that cannot be measured or tested (e.g. 'quickly', 'appropriate').",
    "incomplete": "Information needed to build or test is missing: no actor, no numeric value, or an unfinished condition.",
    "conflict": "Two requirements conflict by specifying different values for the same attribute or demanding opposite behaviors under the same conditions.",
}


class QualityFlag(BaseModel):
    """One quality issue. For conflict issues, reciprocal flags link related requirements."""
    requirement_id: str
    type: QualityIssueType
    message: str
    related_requirement_ids: List[str] = Field(default_factory=list)
    trigger_text: Optional[str] = Field(default=None, description="The exact words in the requirement that caused the flag.")
    suggested_fix: Optional[str] = Field(
        default=None,
        description="A full rewritten requirement that removes the issue, only when one can be made safely; "
                    "accepting it replaces the requirement text.",
    )
    question: Optional[str] = Field(default=None, description="What to ask the author about this requirement "
                                                              "(AI review only; the API has a fallback per type).")


class RequirementInput(BaseModel):
    id: str
    text: str


class QualityCheckRequest(BaseModel):
    requirements: List[RequirementInput] = Field(default_factory=list)
    review: bool = Field(default=False, description="Have the AI review the rule-based findings (see quality_review)")
    scope: Optional[List[str]] = Field(default=None, description="Review only these requirement ids; none: all, and "
                                                                 "look for conflicts the rules miss")


class QualityCheckResponse(BaseModel):
    """Field order is the JSON order: quick overview first, details after."""
    overview: List[str] = Field(default_factory=list)
    total_flags: int = 0
    summary: Dict[str, int] = Field(default_factory=lambda: dict.fromkeys(CATEGORY_MEANINGS, 0))
    flags: List[QualityFlag] = Field(default_factory=list)
    category_meanings: Dict[str, str] = Field(default_factory=lambda: dict(CATEGORY_MEANINGS))
    reviewed: bool = Field(default=False, description="True when the AI review ran; false: rule-based flags only")


# AI review of the rule-based findings (POST /quality/check with review=true) ----------------------------------------

class FindingReview(BaseModel):
    index: int = Field(description="The number of the finding, as given")
    keep: bool = Field(description="False when the finding is a false alarm")
    reason: str = Field(default="", description="One sentence: what exactly is unclear in this requirement")
    question: str = Field(default="", description="One short question whose answer would remove the issue")
    rewrite: str = Field(default="", description="The whole requirement rewritten without the issue, or empty when "
                                                 "only the author knows the missing fact")


class FoundConflict(BaseModel):
    requirement_id: str
    related_requirement_id: str
    reason: str
    question: str = ""


class QualityReviewLLMOutput(BaseModel):
    reviews: List[FindingReview] = Field(default_factory=list)
    conflicts: List[FoundConflict] = Field(default_factory=list)


# Rewriting a flagged requirement with the author's answer (POST /quality/rewrite) -----------------------------------

class RewriteRequest(BaseModel):
    requirement: str = Field(min_length=1, max_length=2000)
    type: str = Field(max_length=40, description="The flag's type: ambiguous, incomplete, conflict or untestable")
    reason: str = Field(default="", max_length=1000)
    question: str = Field(default="", max_length=1000)
    answer: str = Field(min_length=1, max_length=1000)
    related: Optional[str] = Field(default=None, max_length=2000, description="The other requirement of a conflict")


class RewriteOutput(BaseModel):
    text: str = Field(description="The rewritten requirement, one sentence")
