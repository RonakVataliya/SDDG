"""POST /transcribe: forwards a chunk to Groq Whisper and returns only the text. No network: httpx is faked."""
import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.main import app
from app.routers import transcription


class FakeResponse:
    def __init__(self, status, body=None, headers=None):
        self.status_code, self._body, self.headers = status, body or {}, headers or {}

    def json(self):
        return self._body


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(get_settings(), "GROQ_API_KEY", "test-key")
    monkeypatch.setattr(get_settings(), "TRANSCRIBE_RPM", 0)
    transcription._window.clear()
    return TestClient(app)


def fake_post(monkeypatch, response, seen=None):
    class FakeClient:
        def __init__(self, *a, **k): ...
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, url, **kwargs):
            if seen is not None:
                seen.update(url=url, **kwargs)
            if isinstance(response, Exception):
                raise response
            return response
    monkeypatch.setattr(transcription.httpx, "AsyncClient", FakeClient)


def send(client, data=b"\x1aE\xdf\xa3audio", ctype="audio/webm", language=""):
    return client.post("/api/v1/transcribe", files={"audio": ("c.webm", data, ctype)}, data={"language": language})


def test_returns_text(client, monkeypatch):
    seen = {}
    fake_post(monkeypatch, FakeResponse(200, {"text": "  The system shall send invoices.  "}), seen)
    r = send(client, language="en")
    assert r.status_code == 200 and r.json() == {"text": "The system shall send invoices."}
    assert seen["data"]["model"] == get_settings().GROQ_TRANSCRIBE_MODEL and seen["data"]["language"] == "en"
    assert seen["data"]["response_format"] == "verbose_json" and "prompt" not in seen["data"]
    assert seen["headers"]["Authorization"] == "Bearer test-key"


def test_rejects_bad_input(client, monkeypatch):
    fake_post(monkeypatch, FakeResponse(200, {"text": "x"}))
    assert send(client, data=b"").status_code == 400
    assert send(client, ctype="text/plain").status_code == 415
    monkeypatch.setattr(transcription, "MAX_AUDIO_BYTES", 4)
    assert send(client, data=b"123456").status_code == 413


def test_provider_busy_and_errors(client, monkeypatch):
    fake_post(monkeypatch, FakeResponse(429, headers={"retry-after": "7"}))
    r = send(client)
    assert r.status_code == 429 and r.json()["code"] == "ai_busy" and r.headers["Retry-After"] == "7"
    fake_post(monkeypatch, FakeResponse(500))
    assert send(client).status_code == 502
    fake_post(monkeypatch, httpx.ConnectError("down"))
    assert send(client).status_code == 502


def test_local_rate_limit(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "TRANSCRIBE_RPM", 1)
    fake_post(monkeypatch, FakeResponse(200, {"text": "a"}))
    assert send(client).status_code == 200
    assert send(client).status_code == 429


def test_not_configured(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "GROQ_API_KEY", "")
    assert send(client).status_code == 503


def seg(text, no_speech=0.05, logprob=-0.3, compression=1.4):
    return {"text": text, "no_speech_prob": no_speech, "avg_logprob": logprob, "compression_ratio": compression}


def test_drops_invented_segments(client, monkeypatch):
    body = {"text": "ignored", "segments": [
        seg(" Students order from the canteen."),
        seg(" The user can...", no_speech=0.9, logprob=-1.2),   # silence turned into text
        seg(" Thank you."),                                       # stock phantom phrase
        seg(" the the the the the the", compression=3.1),         # repetition loop
        seg(" mumble", logprob=-1.8),                             # pure guess
        seg(" They pay at pick up."),
    ]}
    fake_post(monkeypatch, FakeResponse(200, body))
    assert send(client).json() == {"text": "Students order from the canteen. They pay at pick up."}


def test_all_noise_gives_empty_text(client, monkeypatch):
    fake_post(monkeypatch, FakeResponse(200, {"text": "x", "segments": [seg(" You", no_speech=0.95, logprob=-1.5)]}))
    assert send(client).json() == {"text": ""}


def test_bad_retry_after_and_expired_window(client, monkeypatch):
    fake_post(monkeypatch, FakeResponse(429, headers={"retry-after": "soon"}))
    r = send(client)
    assert r.status_code == 429 and r.headers["Retry-After"] == "20"
    monkeypatch.setattr(get_settings(), "TRANSCRIBE_RPM", 1)
    transcription._window.append(transcription.time.monotonic() - 61)  # older than a minute: dropped, not counted
    fake_post(monkeypatch, FakeResponse(200, {"text": "a"}))
    assert send(client).status_code == 200 and len(transcription._window) == 1
