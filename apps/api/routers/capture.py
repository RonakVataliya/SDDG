"""Getting requirement text into the input box without sending it to the AI extractor.

- POST /projects/{id}/documents/extract-text  reads a PDF or DOCX on this server (pypdf / python-docx, no AI) and
  returns its text. The file is not stored and no job starts: the web app puts the text in the input box, the user
  checks and edits it with the client, and only a confirmed submission (POST /projects/{id}/inputs) goes to the AI.
- POST /projects/{id}/transcribe  turns one short audio chunk from a live meeting (microphone and/or the Google
  Meet tab) into text through the AI service's speech-to-text. Audio and text are not stored or logged. The text
  goes to the input box, again waiting for confirmation before extraction.
"""

import logging

import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse

from core import db
from core.auth import User, get_current_user
from core.input_processing import read_and_extract_upload
from routers.integrated import AI_HEADERS, AI_URL, POLICY_VERSION, require_project

router = APIRouter(tags=["capture"])
logger = logging.getLogger("sddg.api.capture")

MAX_AUDIO_BYTES = 10 * 1024 * 1024
TRANSCRIBE_TIMEOUT = 90


@router.post("/projects/{project_id}/documents/extract-text")
async def extract_document_text(
    project_id: str,
    file: UploadFile | None = File(None),  # optional so a non-member gets 404 before a missing file gets 422
    user: User = Depends(get_current_user),
):
    """Text of an uploaded PDF or DOCX, for review in the input box. Same checks as a document upload (type by
    content, 10 MiB, page limits, password-protected and corrupt files), but nothing is saved and no AI runs."""
    require_project(project_id, user, need="edit")
    if file is None:
        raise HTTPException(422, "No file was uploaded. Send a PDF or DOCX in the 'file' form field.")
    extracted = await read_and_extract_upload(file)
    totals = db.project_document_totals(project_id)
    remaining = db.MAX_PAGES_PER_PROJECT - totals["total_pages"]
    if extracted["page_count"] > remaining:
        raise HTTPException(
            413,
            f"This document has {extracted['page_count']} pages, which exceeds the remaining project limit of "
            f"{remaining} pages ({db.MAX_PAGES_PER_PROJECT} pages maximum).",
        )
    return {
        "filename": extracted["filename"],
        "text": extracted["text"],
        "page_count": extracted["page_count"],
        "warning": extracted["warning"],
    }


@router.post("/projects/{project_id}/transcribe")
async def transcribe_chunk(
    project_id: str,
    audio: UploadFile | None = File(None),
    language: str = Form(""),
    user: User = Depends(get_current_user),
):
    """Speech to text for one meeting audio chunk. Audio goes to the AI provider, so AI consent is required."""
    require_project(project_id, user, need="edit")
    if audio is None:
        raise HTTPException(422, "No audio was sent. Send it in the 'audio' form field.")
    consent = db.consent(user.id)
    if not consent or consent["policy_version"] != POLICY_VERSION:
        return JSONResponse(
            status_code=403,
            content={"detail": "Agree to AI processing before using live transcription.", "code": "consent_required"},
        )
    data = await audio.read(MAX_AUDIO_BYTES + 1)
    if not data:
        raise HTTPException(400, "The audio chunk is empty.")
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(413, "The audio chunk is larger than 10 MB.")
    content_type = audio.content_type or "audio/webm"
    try:
        async with httpx.AsyncClient(timeout=TRANSCRIBE_TIMEOUT) as client:
            r = await client.post(
                f"{AI_URL}/transcribe",
                headers=AI_HEADERS,
                data={"language": language[:8]},
                files={"audio": (audio.filename or "chunk.webm", data, content_type)},
            )
    except httpx.HTTPError:
        raise HTTPException(503, "The speech-to-text service is unreachable. Try again in a minute.")
    if r.status_code == 429:
        retry = r.headers.get("retry-after", "20")
        return JSONResponse(
            status_code=429,
            headers={"Retry-After": retry},
            content={"detail": f"Speech to text is busy; it resumes in about {retry} s.", "code": "ai_busy"},
        )
    if r.status_code != 200:
        detail = "Speech to text failed for this part of the meeting."
        try:
            detail = r.json().get("detail") or detail
        except ValueError:
            pass
        logger.warning("transcribe: AI service answered %s", r.status_code)
        raise HTTPException(502 if r.status_code >= 500 and r.status_code != 503 else r.status_code, detail)
    return {"text": (r.json().get("text") or "").strip()}
