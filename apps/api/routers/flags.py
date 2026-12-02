"""Explain and resolve flagged requirements (issue #34).

Flags come from the requirement quality checker in the AI service (POST /quality/check).
"""
import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from core import db
from core.activity import log_event
from core.auth import User, get_current_user
from core.quality import NO_SUGGESTION, detect, rewrite
from core.requirements import on_requirement_edited
from routers.integrated import NOT_FOUND, require_project

router = APIRouter()


class Answer(BaseModel):
    answer: str = Field(min_length=1, max_length=1000)


ANSWER_SLOT = "{answer}"


def view(f):
    """A flag as the API returns it: `suggestion` is the replacement text, or "No suggestion available."
    (never an empty placeholder), and `has_suggestion` says which.

    An unanswered `untestable` flag (Tests feature) keeps the AI's rewrite template, with an {answer} slot, in
    suggested_fix; it is not a usable suggestion until the answer fills the slot."""
    fix = f["suggested_fix"]
    if fix and ANSWER_SLOT in fix:
        fix = None
    return {**f, "has_suggestion": bool(fix), "suggestion": fix or NO_SUGGESTION}


def get_flag(project_id, flag_id, user, need="view"):
    require_project(project_id, user, need)
    flag = db.get_flag(project_id, flag_id)
    if not flag:
        raise HTTPException(404, NOT_FOUND)
    return flag


@router.get("/projects/{project_id}/flags")
def list_flags(project_id: str, status: str | None = None, user: User = Depends(get_current_user)):
    require_project(project_id, user)
    return [view(f) for f in db.list_flags(project_id, status)]


@router.get("/projects/{project_id}/flags/summary")
def flag_summary(project_id: str, user: User = Depends(get_current_user)):
    """Per flagged requirement: how many flags it has (total and open) and of which types, for the icon and count."""
    require_project(project_id, user)
    out = {}
    for f in db.list_flags(project_id):
        s = out.setdefault(f["statement_id"], {"statement_id": f["statement_id"], "statement_ref": f["statement_ref"],
                                              "total": 0, "open": 0, "types": []})
        s["total"] += 1
        s["open"] += f["status"] == "open"
        if f["type"] not in s["types"]:
            s["types"].append(f["type"])
    return list(out.values())


@router.post("/projects/{project_id}/flags/{flag_id}/answer")
def answer(project_id: str, flag_id: str, body: Answer, user: User = Depends(get_current_user)):
    """The answer is the user's clarification of the flagged requirement. It is saved, and the AI rewrites the
    requirement with it: the rewrite becomes the flag's suggestion, and the flag stays open until the user applies it
    (Apply fix) or marks the flag resolved. If the AI cannot write it, the answer is still saved (503).

    An unanswered Tests 'untestable' flag already holds the AI's rewrite with an {answer} slot: the answer fills it
    with no AI call, and the flag is resolved as before."""
    flag = get_flag(project_id, flag_id, user, need="edit")
    answer_text = body.answer.strip()
    if flag["type"] == "untestable" and flag["suggested_fix"] and ANSWER_SLOT in flag["suggested_fix"]:
        db.update_flag(project_id, flag_id, answer=answer_text, status="resolved", resolved_by=user.email,
                       resolved_at=db.now(), suggested_fix=flag["suggested_fix"].replace(ANSWER_SLOT, answer_text.rstrip(".")))
        detect(project_id, [flag["statement_id"]])
        return view(db.get_flag(project_id, flag_id))
    db.update_flag(project_id, flag_id, answer=answer_text)
    statement = db.get_statement(project_id, flag["statement_id"])
    related = db.get_statement(project_id, flag["related_statement_id"]) if flag["related_statement_id"] else None
    try:
        text = rewrite(statement["text"], flag, answer_text, related and related["text"])
    except httpx.HTTPError as e:
        raise HTTPException(503, f"Your answer is saved, but the rewrite could not be written: {e}. Try again, or edit "
                                 "the requirement yourself.") from e
    db.update_flag(project_id, flag_id, suggested_fix=text)
    return view(db.get_flag(project_id, flag_id))


@router.post("/projects/{project_id}/flags/{flag_id}/resolve")
def resolve(project_id: str, flag_id: str, user: User = Depends(get_current_user)):
    get_flag(project_id, flag_id, user, need="edit")
    db.update_flag(project_id, flag_id, status="resolved", resolved_by=user.email, resolved_at=db.now())
    return view(db.get_flag(project_id, flag_id))


@router.post("/projects/{project_id}/flags/{flag_id}/reopen")
def reopen(project_id: str, flag_id: str, user: User = Depends(get_current_user)):
    get_flag(project_id, flag_id, user, need="edit")
    db.update_flag(project_id, flag_id, status="open", resolved_by=None, resolved_at=None)
    return view(db.get_flag(project_id, flag_id))


@router.post("/projects/{project_id}/flags/{flag_id}/apply-fix")
def apply_fix(project_id: str, flag_id: str, user: User = Depends(get_current_user)):
    flag = get_flag(project_id, flag_id, user, need="edit")
    if not flag["suggested_fix"]:
        raise HTTPException(409, NO_SUGGESTION)
    db.set_statement_text(project_id, flag["statement_id"], flag["suggested_fix"], by=user.id)
    db.reset_model(project_id)  # the requirement changed: confirm again, building blocks are re-extracted
    statement = db.get_statement(project_id, flag["statement_id"])
    log_event(project_id, user.id, "statement.edited", f"{statement['ref']} - rev {statement['revision']}")
    on_requirement_edited(project_id, [flag["statement_id"]], user.id)
    db.update_flag(project_id, flag_id, status="resolved", resolved_by=user.email, resolved_at=db.now())
    detect(project_id, [i for i in (flag["statement_id"], flag["related_statement_id"]) if i])
    return view(db.get_flag(project_id, flag_id))
