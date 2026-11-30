"""Stream 5, project side: rename, delete and archive a project (Owner only), the coverage
summary and the combined report (any member)."""
from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import HTMLResponse

from core import db
from core import design_db as ddb
from core import stories_db
from core.auth import User, get_current_user
from core.reporting import REPORT_CSP, coverage, diagram_versions, latest_versions, report_html
from routers.integrated import NOT_FOUND, clean_project_name, project_view, require_project
from routers.testing_design import Context
from routers.use_cases import view as use_case_view
from schemas.api import ProjectDelete, ProjectRename

router = APIRouter()


def require_owner(project_id, user):
    """Owner only: rename, delete, archive, client details. Any Owner, not only the creator; another member
    gets 403 and an outsider 404."""
    return require_project(project_id, user, need="own")


@router.patch("/projects/{project_id}")
def rename_project(project_id: str, payload: ProjectRename, user: User = Depends(get_current_user)):
    require_owner(project_id, user)
    return project_view(db.rename_project(project_id, clean_project_name(payload.name, user, project_id)), user)


@router.delete("/projects/{project_id}", status_code=204)
def delete_project(project_id: str, payload: ProjectDelete, user: User = Depends(get_current_user)):
    """The body must repeat the project's exact name; everything in the project is deleted with it."""
    project = require_owner(project_id, user)
    if payload.confirm_name.strip() != project["name"]:
        raise HTTPException(422, "Type the project name to confirm.")
    db.delete_project(project_id)
    return Response(status_code=204)


@router.post("/projects/{project_id}/archive")
def archive_project(project_id: str, user: User = Depends(get_current_user)):
    """Archives the project (idempotent). Archived projects are shown read-only and listed apart on Home; the API
    itself does not block writes yet (Phase 5 enforces read-only on the server)."""
    project = require_owner(project_id, user)
    if not project["archived_at"]:
        project = db.set_archived(project_id, user.email)
    return project_view(project, user)


@router.delete("/projects/{project_id}/archive")
def reopen_project(project_id: str, user: User = Depends(get_current_user)):
    """Reopens an archived project."""
    require_owner(project_id, user)
    return project_view(db.set_archived(project_id, None), user)


@router.get("/projects/{project_id}/coverage")
def get_coverage(project_id: str, user: User = Depends(get_current_user)):
    """Coverage totals and one row per requirement (see core/reporting.coverage)."""
    require_project(project_id, user)
    return coverage(project_id)


@router.get("/projects/{project_id}/report.html", response_class=HTMLResponse)
def get_report(project_id: str, user: User = Depends(get_current_user)):
    """The combined report as one self-contained, print-styled page (the browser saves it as PDF), laid out as a
    Software Requirements Specification and design document: cover, contents, introduction, overall description,
    requirements, user stories and use case descriptions, the analysis model with its diagrams, system and object
    design, test cases and results, the traceability matrix and open issues."""
    project = require_project(project_id, user)
    latest = sorted(latest_versions(diagram_versions(db.diagram_rows(project_id))).values(), key=lambda v: v[0])
    diagrams = sorted((db.get_diagram_row(i) | {"version": n} for i, n in latest), key=lambda d: d["created_at"])
    page = report_html(project, coverage(project_id), diagrams, db.list_flags(project_id, "open"), db.now(),
                       use_case_view(project_id)["use_cases"], ddb.sections(project_id),
                       {"members": db.list_members(project_id), "cases": Context(project_id).cases(),
                        "stories": stories_db.list_stories(project_id), "items": db.get_items(project_id)})
    return HTMLResponse(page, headers={"Content-Security-Policy": REPORT_CSP})
