"""Use case descriptions (Analysis stage): preconditions, basic, alternate and exception flows and postconditions per
use case (see core/use_cases.py for the form).

  GET    /projects/{id}/use-cases                 the latest Use Case diagram's use cases with their flows
  POST   /projects/{id}/use-cases/flow-jobs       AI: flows for the chosen use cases (5 per call), replacing theirs
  POST   /projects/{id}/use-cases/flows           add a flow by hand
  PATCH  /projects/{id}/use-cases/flows/{flow_id} edit one
  DELETE /projects/{id}/use-cases/flows/{flow_id} delete one

Each flow becomes one draft test case under the use case's first requirement, once that requirement has a test
design (Test cases stage): any change here rebuilds those drafts in plain code, with no AI call.
"""
import logging
from typing import Literal

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator

from core import db
from core import design_db as ddb
from core import testing_db as tdb
from core.ai_client import AIJob
from core.auth import User, get_current_user
from core.use_cases import add_use_case_flow, delete_use_case_flow, get_use_case_flow, list_use_case_flows, \
    replace_use_case_flows, update_use_case_flow, use_cases
from routers.integrated import AI_HEADERS, AI_TIMEOUT, NOT_FOUND, ai_error_detail, fail_job, queued, require_project
from routers.testing_design import BUSY, consent_required, one_call_tokens, rebuild_drafts

router = APIRouter()
logger = logging.getLogger("sddg.use_cases")
AI_BATCH = 5  # the AI service takes at most 5 use cases per call
Kind = Literal["basic", "alternate", "exception", "precondition", "postcondition"]


class FlowUpdate(BaseModel):
    kind: Kind
    text: str = Field(min_length=1, max_length=2000)  # steps one per line; a branch's first line is its condition
    at_step: int | None = Field(default=None, ge=1, le=99)  # the basic-flow step a branch starts from

    @field_validator("text")
    @classmethod
    def not_blank(cls, text):
        """A hand-written flow needs at least one line: spaces alone would store an empty flow (and a blank draft case)."""
        if not text.strip():
            raise ValueError("Write at least one line.")
        return text


class FlowCreate(FlowUpdate):
    use_case: str = Field(min_length=1, max_length=200)


class FlowJobCreate(BaseModel):
    names: list[str] | None = Field(default=None, max_length=200)  # None: every use case


def view(pid, warning=None):
    flows = list_use_case_flows(pid)
    return {"use_cases": [u | {"flows": [{k: f[k] for k in ("id", "kind", "text", "at_step")} for f in flows
                                         if f["use_case"] == u["name"]]} for u in use_cases(pid)],
            "job": ddb.latest_job(pid, "use_case_flows"), "warning": warning}


async def refresh_drafts(pid, names):
    """Rebuilds the draft test cases of the first requirement of each named use case that has a test design."""
    for sid in dict.fromkeys(u["statement_ids"][0] for u in use_cases(pid) if u["name"] in names and u["statement_ids"]):
        if tdb.get_design(pid, sid):
            await rebuild_drafts(pid, sid, tdb.get_statement(pid, sid)["text"])


async def saved(pid, name):
    """The view after a hand edit; a failed draft rebuild is a warning, not an error: the flow is saved."""
    try:
        await refresh_drafts(pid, [name])
    except Exception as e:
        logger.exception("rebuilding the drafts after a use case flow edit failed")
        return view(pid, f"The flow is saved, but the draft test cases were not updated: {ai_error_detail(e)}")
    return view(pid)


async def flows_worker(job_id, pid, names):
    try:
        statements = {s["id"]: s for s in db.get_statements(pid)}
        chosen = [u for u in use_cases(pid) if u["name"] in names]
        batches = [chosen[i:i + AI_BATCH] for i in range(0, len(chosen), AI_BATCH)]
        total = len(batches) + 1
        db.update_job(job_id, status="running", queue_position=None, started_at=db.now(), progress_step=0,
                      progress_total=total, progress_label="Writing the use case flows")
        payload = lambda batch: {"use_cases": [  # noqa: E731
            {"name": u["name"], "actors": u["actors"][:20],
             "requirements": [{"id": statements[i]["ref"], "text": statements[i]["text"]} for i in u["statement_ids"][:20]]}
            for u in batch]}
        async with httpx.AsyncClient(timeout=AI_TIMEOUT, headers=AI_HEADERS) as client:
            ai = AIJob(client, pid, job_id)  # one provider, 'waiting' while the AI is busy, usage recorded
            await ai.start(est_tokens=one_call_tokens(max(len(str(payload(b))) for b in batches)))
            for n, batch in enumerate(batches, 1):
                db.update_job(job_id, progress_step=n - 1,
                              progress_label=f"Writing the flows of {', '.join(u['name'] for u in batch)}")
                result = await ai.post("/tests/use-case-flows", payload(batch))
                for r in result["use_cases"]:
                    replace_use_case_flows(pid, r["name"], r["flows"])
        db.update_job(job_id, progress_step=total - 1, progress_label="Updating the draft test cases")
        await refresh_drafts(pid, names)
        db.update_job(job_id, status="succeeded", queue_position=None, progress_step=total, progress_total=total,
                      progress_label="Flows ready", finished_at=db.now())
    except Exception as e:
        logger.exception("use case flows job %s failed", job_id)
        fail_job(job_id, f"Writing the flows failed: {ai_error_detail(e)}")


def _flow(pid, flow_id):
    flow = get_use_case_flow(pid, flow_id)
    if not flow:
        raise HTTPException(404, NOT_FOUND)
    return flow


@router.get("/projects/{project_id}/use-cases")
def list_use_cases(project_id: str, user: User = Depends(get_current_user)):
    require_project(project_id, user)
    return view(project_id)


@router.post("/projects/{project_id}/use-cases/flow-jobs", status_code=202)
def start_flows(project_id: str, body: FlowJobCreate, bg: BackgroundTasks, user: User = Depends(get_current_user)):
    require_project(project_id, user, need="edit")
    refused = consent_required(user)
    if refused:
        return refused
    names = [u["name"] for u in use_cases(project_id) if body.names is None or u["name"] in body.names]
    if not names:
        raise HTTPException(422, "Draw a Use Case diagram first: the flows are written for its use cases.")
    job = tdb.start_test_job(project_id, "use_case_flows", -(-len(names) // AI_BATCH) + 1, "Queued")
    if not job:
        raise HTTPException(409, BUSY)
    bg.add_task(queued, flows_worker, job["id"], project_id, names)
    return job


@router.post("/projects/{project_id}/use-cases/flows", status_code=201)
async def add_flow(project_id: str, body: FlowCreate, user: User = Depends(get_current_user)):
    require_project(project_id, user, need="edit")
    if body.use_case not in {u["name"] for u in use_cases(project_id)}:
        raise HTTPException(422, "That use case is not in the latest Use Case diagram.")
    add_use_case_flow(project_id, body.use_case, body.kind, body.text.strip(), body.at_step)
    return await saved(project_id, body.use_case)


@router.patch("/projects/{project_id}/use-cases/flows/{flow_id}")
async def update_flow(project_id: str, flow_id: str, body: FlowUpdate, user: User = Depends(get_current_user)):
    require_project(project_id, user, need="edit")
    flow = _flow(project_id, flow_id)
    update_use_case_flow(project_id, flow_id, body.kind, body.text.strip(), body.at_step)
    return await saved(project_id, flow["use_case"])


@router.delete("/projects/{project_id}/use-cases/flows/{flow_id}")
async def delete_flow(project_id: str, flow_id: str, user: User = Depends(get_current_user)):
    require_project(project_id, user, need="edit")
    flow = _flow(project_id, flow_id)
    delete_use_case_flow(project_id, flow_id)
    return await saved(project_id, flow["use_case"])
