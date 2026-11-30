"""
FastAPI router for requirement quality checking.
Provides POST /quality/check to analyze software requirements.
"""
from fastapi import APIRouter, HTTPException
from fastapi.concurrency import run_in_threadpool

from app.llm.limiter import AIBusy
from app.logging_config import error_location, get_logger
from app.schemas.quality import QualityCheckRequest, QualityCheckResponse, RewriteRequest
from app.services import quality_review
from app.services.quality_checker import analyze_requirements, respond

logger = get_logger("quality_router")
router = APIRouter(prefix="/quality", tags=["quality"])


@router.post("/check", response_model=QualityCheckResponse)
async def check_quality(request: QualityCheckRequest) -> QualityCheckResponse:
    """
    Flags requirement quality issues. Response starts with a short `overview`.

    Categories:
    - **ambiguous**: vague or subjective wording that cannot be measured or tested.
    - **incomplete**: missing actor, numeric value, or an unfinished condition.
    - **inconsistent**: two requirements give different values for the same attribute.
    - **contradiction**: two requirements demand opposite behavior under the same conditions.

    Each conflicting pair is reported once (not once per requirement).
    With review=true the AI then reviews the findings (quality_review.review); if it cannot, the rules' findings
    are returned with reviewed=false.
    """
    result = analyze_requirements(request.requirements)
    if request.review:
        flags, reviewed = await run_in_threadpool(quality_review.review, request, result.flags)
        result = respond(flags, reviewed)
    logger.info(
        "quality_check requirements=%d total_flags=%d summary=%s",
        len(request.requirements), result.total_flags, result.summary,
    )
    return result


@router.post("/rewrite")
async def rewrite(request: RewriteRequest) -> dict:
    """The flagged requirement rewritten with the author's answer: {"text": ...}."""
    try:
        return {"text": await run_in_threadpool(quality_review.rewrite, request)}
    except AIBusy:
        raise  # the app answers 429 ai_busy with Retry-After (app/main.py)
    except Exception as exc:  # noqa: BLE001
        logger.error("quality_rewrite_failed error_type=%s at=%s", type(exc).__name__, error_location(exc))
        raise HTTPException(status_code=503, detail="The AI could not write the rewrite. Try again.") from exc
