"""POST /transcribe (internal): speech to text for live meeting capture.

The web app records short chunks (about 15 s) of the meeting: the user's microphone and, when shared, the
Google Meet tab's audio. The backend forwards each chunk here and the text goes back into the requirement input
box. Nothing is extracted or stored: turning the text into requirements happens only after the user confirms it
and submits it through the normal extraction path.

Uses Groq's Whisper endpoint (OpenAI-compatible). Audio and transcript are never logged; only sizes and timing.
"""
import threading
import time
from collections import deque

import httpx
from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from app.config import get_settings
from app.llm.limiter import AIBusy
from app.logging_config import get_logger

router = APIRouter(tags=["transcription"])
logger = get_logger("transcription")

GROQ_TRANSCRIBE_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
MAX_AUDIO_BYTES = 10 * 1024 * 1024
ALLOWED_TYPES = ("audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav", "audio/x-wav", "video/webm")
# No prompt is sent: on quiet or unclear audio Whisper tends to repeat its prompt back as if it had been said.

# Whisper reports, per segment, how sure it is that there was speech and how sensible the words are. Segments that
# fail these checks are background noise, breathing or keyboard sounds turned into invented text, and are dropped.
NO_SPEECH_MAX = 0.6        # probability the segment is not speech
AVG_LOGPROB_MIN = -1.0     # average token log-probability (lower = the model was guessing)
COMPRESSION_MAX = 2.4      # text compression ratio (higher = repeating loops like "the the the")
PHANTOM_PHRASES = {
    "thank you", "thank you.", "thanks for watching", "thanks for watching!", "thank you for watching",
    "please subscribe", "subscribe", "you", "bye", "bye.", "okay.", "so", ".", "...",
    "subtitles by the amara.org community",
}


def keep_segment(seg: dict) -> bool:
    text = (seg.get("text") or "").strip()
    if not text or text.lower().strip(" .!?") in {p.strip(" .!?") for p in PHANTOM_PHRASES}:
        return False
    no_speech = float(seg.get("no_speech_prob") or 0)
    logprob = float(seg.get("avg_logprob") or 0)
    if no_speech > NO_SPEECH_MAX and logprob < AVG_LOGPROB_MIN:
        return False  # Whisper's own rule for "this was silence"
    if no_speech > 0.85 or logprob < -1.4:
        return False
    if float(seg.get("compression_ratio") or 0) > COMPRESSION_MAX:
        return False
    return True


def clean_transcript(body: dict) -> str:
    """The text of the segments worth keeping; the plain text when the provider sent no segments."""
    segments = body.get("segments")
    if not isinstance(segments, list):
        text = (body.get("text") or "").strip()
        return "" if text.lower() in PHANTOM_PHRASES else text
    return " ".join((s.get("text") or "").strip() for s in segments if keep_segment(s)).strip()

_window: deque = deque()
_lock = threading.Lock()


def _reserve(rpm: int) -> None:
    """Requests-per-minute guard for the Whisper quota; raises AIBusy (429 + Retry-After) when full."""
    if rpm <= 0:
        return
    now = time.monotonic()
    with _lock:
        while _window and _window[0] <= now - 60:
            _window.popleft()
        if len(_window) >= rpm:
            raise AIBusy("groq-whisper", 60 - (now - _window[0]))
        _window.append(now)


@router.post("/transcribe")
async def transcribe(audio: UploadFile = File(...), language: str = Form("")):
    settings = get_settings()
    if not settings.GROQ_API_KEY:
        raise HTTPException(status_code=503, detail="Speech to text is not configured (GROQ_API_KEY is not set).")
    content_type = (audio.content_type or "").split(";")[0].strip().lower()
    if content_type and content_type not in ALLOWED_TYPES:
        raise HTTPException(status_code=415, detail="Send audio as WebM, Ogg, MP4, MP3 or WAV.")
    data = await audio.read(MAX_AUDIO_BYTES + 1)
    if not data:
        raise HTTPException(status_code=400, detail="The audio chunk is empty.")
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="The audio chunk is larger than 10 MB.")

    _reserve(settings.TRANSCRIBE_RPM)
    form = {"model": settings.GROQ_TRANSCRIBE_MODEL, "response_format": "verbose_json", "temperature": "0"}
    if language:
        form["language"] = language[:8]
    started = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=settings.REQUEST_TIMEOUT_SECONDS) as client:
            r = await client.post(
                GROQ_TRANSCRIBE_URL,
                headers={"Authorization": f"Bearer {settings.GROQ_API_KEY}"},
                data=form,
                files={"file": (audio.filename or "chunk.webm", data, content_type or "audio/webm")},
            )
    except httpx.HTTPError as exc:
        logger.warning("transcribe_error kind=%s", type(exc).__name__)
        raise HTTPException(status_code=502, detail="The speech-to-text provider is unreachable.") from exc
    if r.status_code == 429:
        try:
            wait = float(r.headers.get("retry-after", "20"))
        except ValueError:
            wait = 20.0
        raise AIBusy("groq-whisper", wait)
    if r.status_code != 200:
        logger.warning("transcribe_failed status=%s bytes=%d", r.status_code, len(data))
        raise HTTPException(status_code=502, detail="Speech to text failed for this chunk.")
    body = r.json()
    text = clean_transcript(body)
    logger.info(
        "transcribe_ok bytes=%d chars=%d kept=%d/%d ms=%d", len(data), len(text),
        sum(1 for s in body.get("segments") or [] if keep_segment(s)), len(body.get("segments") or []),
        int((time.monotonic() - started) * 1000),
    )
    return {"text": text}
