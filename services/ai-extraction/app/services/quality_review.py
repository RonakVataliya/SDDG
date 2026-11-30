"""The AI half of the requirement quality checker.

- review(): the rule-based checker (quality_checker.py) finds candidates cheaply; one LLM call then drops its false
  alarms, words a reason, a question and a rewrite for each finding it keeps, and (on a whole-project check) adds
  conflicts the rules cannot see. If the AI is busy or down, the rule-based findings are returned unchanged.
- rewrite(): the author answered a flag's question; the LLM rewrites the requirement with that answer.
"""
from __future__ import annotations

from typing import List

from app.logging_config import get_logger
from app.schemas.quality import (QualityCheckRequest, QualityFlag, QualityIssueType, QualityReviewLLMOutput,
                                 RewriteOutput, RewriteRequest)
from app.services.ai_service import get_ai_service
from app.services.testgen_service import packed

logger = get_logger("quality_review")
MAX_NEW_CONFLICTS = 5

REVIEW_SYSTEM_PROMPT = """You review the findings of a rule-based checker of software requirements. The rules only
match words, so some findings are false alarms. Types: ambiguous (vague wording that cannot be measured or tested),
incomplete (a needed actor, value or condition is missing), conflict (two requirements demand different values or
opposite behaviour for the same thing under the same conditions).

For EACH numbered finding return its index and:
- keep: false when it is a false alarm. Examples of false alarms: "enable or disable menu items" next to "set the
  daily menu" is two capabilities, not a contradiction; "within 2 seconds" is measurable; "efficient" inside a
  name. Keep real issues even when other requirements help.
- reason: ONE sentence saying what exactly is unclear in THIS requirement, quoting its words.
- question: ONE short question to the author whose answer would remove the issue.
- rewrite: the whole requirement rewritten without the issue, in the same style ("shall"), keeping its actor and
  meaning. Use only facts in the requirements given. Never invent a number, limit, role or feature: when the fix
  needs a fact only the author knows (a time, a size, a list), leave rewrite empty and let the question ask for it.

Then conflicts: pairs of requirements that really contradict each other and are NOT among the findings (at most 5;
only ids from the input; none is a fine answer). Give requirement_id, related_requirement_id, a one-sentence reason
and a question asking which one is right."""

REWRITE_SYSTEM_PROMPT = """A requirement was flagged by a quality check and its author answered the question about
it. Rewrite the requirement so the issue is gone, using the author's answer. Rules:
- One requirement, one or two sentences, in the same style ("shall") and with the same actor.
- Keep everything the original says that the answer does not change.
- Use only facts from the requirement, the answer and the other requirement (for a conflict). Never invent a number,
  role or feature.
- When the answer says the meaning is defined elsewhere ("already in the other requirements"), make the wording
  precise by saying so ("as defined in their own requirements") instead of leaving the vague word.
Return only the rewritten requirement text."""


def _render(requirements) -> str:
    return "\n".join(f"{r.id}: {r.text}" for r in requirements)


def review(request: QualityCheckRequest, flags: List[QualityFlag]) -> tuple[List[QualityFlag], bool]:
    """(the flags to store, whether the AI review ran). Findings outside the scope pass through untouched."""
    scope = set(request.scope) if request.scope is not None else None
    todo = [f for f in flags if scope is None or f.requirement_id in scope]
    rest = [f for f in flags if scope is not None and f.requirement_id not in scope]
    whole = scope is None
    if not todo and not whole:
        return flags, False
    ai = get_ai_service()
    budget_fn = getattr(ai, "content_budget", None)  # test fakes have none: everything in one call
    budget = budget_fn("quality_review", REVIEW_SYSTEM_PROMPT, QualityReviewLLMOutput) if budget_fn else 10**9
    findings = "\n".join(f"{i}. {f.requirement_id} [{f.type.value}] {f.message}" for i, f in enumerate(todo, 1))
    # shortcut: a project too big for one call sends its first requirements only (as the design drafts do).
    sent = packed(request.requirements, _render, max(500, budget - len(findings)))[0]
    try:
        output, _ = ai.structured_extract(
            node_name="quality_review", system_prompt=REVIEW_SYSTEM_PROMPT, schema=QualityReviewLLMOutput,
            user_content=f"Requirements:\n{_render(sent)}\n\nFindings:\n{findings or 'none'}"
                         + ("" if whole else "\n\nDo not look for new conflicts."))
    except Exception as exc:  # noqa: BLE001 - busy or down: the rule-based findings still stand
        logger.warning("quality_review_skipped error_type=%s", type(exc).__name__)
        return flags, False

    by_index = {r.index: r for r in output.reviews}
    kept = []
    for i, f in enumerate(todo, 1):
        r = by_index.get(i)
        if r is None:  # not reviewed: kept as the rules found it
            kept.append(f)
        elif r.keep:
            fix = r.rewrite.strip()
            kept.append(f.model_copy(update={
                "message": r.reason.strip() or f.message, "question": r.question.strip() or None,
                # a reviewed flag's fix is the AI's or none: the rules' blind fixes ("within 2 seconds") are dropped
                "suggested_fix": fix if fix and fix != _text(sent, f.requirement_id) else None}))
    known_ids = {r.id for r in sent}
    pairs = {tuple(sorted([f.requirement_id, *f.related_requirement_ids])) for f in flags if f.type == QualityIssueType.CONFLICT}
    added = []
    for c in output.conflicts if whole else []:
        pair = tuple(sorted([c.requirement_id, c.related_requirement_id]))
        if c.requirement_id == c.related_requirement_id or not set(pair) <= known_ids or pair in pairs or not c.reason.strip():
            continue
        pairs.add(pair)
        for a, b in (pair, pair[::-1]):
            added.append(QualityFlag(requirement_id=a, type=QualityIssueType.CONFLICT, message=c.reason.strip(),
                                     related_requirement_ids=[b], question=c.question.strip() or None))
        if len(added) >= 2 * MAX_NEW_CONFLICTS:
            break
    return rest + kept + added, True


def _text(requirements, rid):
    return next((r.text for r in requirements if r.id == rid), None)


def rewrite(request: RewriteRequest) -> str:
    """The requirement rewritten with the author's answer; raises ValueError when the model returns nothing."""
    parts = [f"Requirement: {request.requirement}", f"Issue ({request.type}): {request.reason}"]
    if request.related:
        parts.append(f"The other requirement: {request.related}")
    parts += [f"Question: {request.question}", f"Author's answer: {request.answer}"]
    output, _ = get_ai_service().structured_extract(node_name="quality_rewrite", system_prompt=REWRITE_SYSTEM_PROMPT,
                                                    user_content="\n".join(parts), schema=RewriteOutput)
    text = " ".join(output.text.split())[:2000]
    if not text:
        raise ValueError("the model returned no rewrite")
    return text
