"""White-box tests for core/input_processing.py branches the upload and parsing tests do not reach: blank lines, story matching
by text, the rule-based fallback extractor, PDF/DOCX edge cases and the three DOCX page-count tiers.
No database or AI service required. Run: python tests_input_processing_coverage.py
"""
import asyncio
import io
import os
import subprocess
import zipfile
from pathlib import Path

os.environ.setdefault("DATABASE_URL", "postgresql://unused")

import pytest  # noqa: E402
from fastapi import HTTPException  # noqa: E402
from starlette.datastructures import UploadFile  # noqa: E402

import core.input_processing as ip  # noqa: E402


def _docx(*paragraphs, table_rows=()):
    from docx import Document
    doc = Document()
    for p in paragraphs:
        doc.add_paragraph(p)
    if table_rows:
        table = doc.add_table(rows=len(table_rows), cols=len(table_rows[0]))
        for r, row in enumerate(table_rows):
            for c, value in enumerate(row):
                table.cell(r, c).text = value
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()


def _zip(members, compression=zipfile.ZIP_DEFLATED):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression) as z:
        for name, body in members.items():
            z.writestr(name, body)
    return out.getvalue()


def _no_office(monkeypatch):
    monkeypatch.setattr(ip.shutil, "which", lambda name: None)


# ---------------------------------------------------------------------------- text parsing


def test_blank_lines_are_skipped_by_both_parsers():
    text, meta, warning = ip.parse_user_stories("As a user, I want to log in, so that I can work.\n\n   \n")
    assert text == "As a user, I want to log in, so that I can work."
    assert [s["line"] for s in meta["parsed_stories"]] == [1] and warning is None

    _, meta, warning = ip.parse_fr_nfr("FR1: Log in.\n\nFR2: Log out.")
    assert meta["source_labels_by_line"] == {"1": "FR1", "3": "FR2"}
    assert warning is None  # the blank line is not counted as an unnumbered requirement


def test_numbered_line_among_user_stories_is_kept_but_not_recorded_as_a_story():
    text, meta, _ = ip.parse_user_stories("FR1: The system shall log in.\nAs a user, I want x, so that y.")
    assert text.splitlines()[0] == "FR1: The system shall log in."
    assert [s["line"] for s in meta["parsed_stories"]] == [2]


def test_attach_user_stories_by_text_by_pattern_and_unstructured():
    original = ("As a clerk, I want to file reports, so that audits pass.\n"
                "As a guest browsing anonymously\n"
                "Some other line")
    stories = [
        {"line": 1, "structured": True, "role": "clerk", "goal": "to file reports", "reason": "audits pass",
         "original": "As a clerk, I want to file reports, so that audits pass."},
        {"line": 2, "structured": False, "original": "As a guest browsing anonymously"},
        {"line": 99, "structured": False, "original": ""},  # no text to index by
    ]
    reqs = [
        # no line number: matched through the parsed story's original text
        {"text": "As a clerk, I want to file reports, so that audits pass.", "source_location": {}},
        # matched by text to an unstructured story
        {"text": "As a guest browsing anonymously"},
        # not a parsed story, but the statement itself is a valid story
        {"text": "As an admin, I want to ban users, so that spam stops."},
        # unmatched, looks like a story start: marked unstructured
        {"text": "as a visitor nothing else"},
        # unmatched and not a story: left alone
        {"text": "Plain requirement"},
    ]
    out = ip.attach_user_stories(reqs, original, parsed_stories=stories)
    assert out[0]["metadata"] == {"role": "clerk", "goal": "to file reports", "reason": "audits pass", "structured": True}
    assert out[1]["metadata"] == {"structured": False}
    assert out[2]["metadata"] == {"role": "admin", "goal": "to ban users", "reason": "spam stops", "structured": True}
    assert out[3]["metadata"] == {"structured": False}
    assert "metadata" not in out[4]


def test_enrich_reads_original_ids_from_the_text_without_metadata():
    original = "FR7: The user shall export data.\nNFR 2: Fast."
    reqs = [{"text": "The user shall export data.", "source_location": {"line_start": 1}},
            {"text": "Fast.", "source_location": {"line_start": 2}}]
    out = ip.enrich_extracted_statements(reqs, original)
    assert [r["source_label"] for r in out] == ["FR7", "NFR-2"]


# ---------------------------------------------------------------------------- rule-based fallback


def test_fallback_extractor_reads_stories_numbered_lines_and_modal_sentences():
    text = "\n".join([
        "As a librarian, I want to register members, so that I can manage them.",
        "- As a Librarian, I want to register members, so that duplicates are visible.",  # same actor and process
        "",
        "FR1: The user shall be able to borrow books from the library.",
        "FR2: The user shall borrow books for loans.",  # same process name as the line above
        "FR3: The system must notify",  # one-word predicate: a process, no entity
        "FR4: Librarian shall create librarian",  # entity name equals a known actor: not an entity
        "FR5 The system shall",  # modal with an empty predicate
        "FR6:",  # nothing after the id: the line itself is the text
        "NFR1: Pages shall load within 2 seconds.",
        "The clerk should approve loans for members.",
        "The clerk should approve loans for staff.",  # same process name again
        "Administrators must to",  # modal sentence whose predicate is only a preposition
        "short shall x",  # modal but too short to count
        "Just a note without a modal verb at all.",
    ])
    reqs, model = ip.extract_fallback_statements_and_items(text, "Library")

    assert [r["id"] for r in reqs][:2] == ["R-001", "R-002"]
    assert reqs[1]["text"].startswith("As a Librarian")  # the bullet is stripped
    assert reqs[0]["metadata"] == {"role": "librarian", "goal": "to register members",
                                   "reason": "I can manage them", "structured": True}
    by_label = {r["source_label"]: r for r in reqs if r["source_label"]}
    assert by_label["FR1"]["text"] == "The user shall be able to borrow books from the library."
    assert by_label["FR1"]["source_location"]["line_start"] == 4  # the blank line still counts
    assert by_label["FR6"]["text"] == "FR6:"
    assert by_label["NFR1"]["labels"] == ["non-functional"]
    assert by_label["FR2"]["labels"] == ["functional"]
    modal = [r for r in reqs if r["text"].startswith("The clerk")]
    assert len(modal) == 2 and modal[0]["source_label"] is None
    assert any(r["text"] == "Administrators must to" for r in reqs)
    assert not any(r["text"] in ("short shall x", "Just a note without a modal verb at all.") for r in reqs)

    assert [a["name"] for a in model["actors"]] == ["Librarian"]
    assert [p["name"] for p in model["processes"]] == ["Register members", "Borrow books", "Notify", "Create librarian",
                                                       "Approve loans"]
    assert [e["name"] for e in model["entities"]] == ["Books"]
    assert model["data_flows"] == model["relationships"] == []


def test_fallback_extractor_on_empty_text_finds_nothing():
    reqs, model = ip.extract_fallback_statements_and_items("\n  \n", "Empty")
    assert reqs == [] and model["actors"] == model["processes"] == model["entities"] == []


# ---------------------------------------------------------------------------- PDF


def _pdf(text="FR1: The user shall log in.", password=None):
    from pypdf import PdfReader, PdfWriter
    from reportlab.pdfgen import canvas
    raw = io.BytesIO()
    pdf = canvas.Canvas(raw)
    pdf.drawString(50, 750, text)
    pdf.save()
    writer = PdfWriter()
    writer.append(PdfReader(io.BytesIO(raw.getvalue())))
    if password is not None:
        writer.encrypt(password)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def test_pdf_encrypted_with_an_empty_password_is_read():
    text, pages, skipped = ip._extract_pdf(_pdf(password=""))
    assert "log in" in text and pages == 1 and skipped == []


class _FakeReader:
    is_encrypted = False

    def __init__(self, *args, **kwargs):
        pass


def test_pdf_decrypt_crash_counts_as_password_protected(monkeypatch):
    import pypdf

    class Reader(_FakeReader):
        is_encrypted = True

        def decrypt(self, password):
            raise RuntimeError("unsupported crypt filter")

    monkeypatch.setattr(pypdf, "PdfReader", Reader)
    with pytest.raises(HTTPException) as error:
        ip._extract_pdf(b"%PDF-1.7")
    assert error.value.status_code == 400 and "password-protected" in error.value.detail


def test_pdf_pages_that_need_a_password_are_reported(monkeypatch):
    import pypdf
    from pypdf.errors import FileNotDecryptedError

    class Reader(_FakeReader):
        @property
        def pages(self):
            raise FileNotDecryptedError("File has not been decrypted")

    monkeypatch.setattr(pypdf, "PdfReader", Reader)
    with pytest.raises(HTTPException) as error:
        ip._extract_pdf(b"%PDF-1.7")
    assert error.value.status_code == 400 and "password-protected" in error.value.detail


def test_pdf_page_whose_text_cannot_be_read_is_skipped(monkeypatch):
    import pypdf

    class Page:
        def __init__(self, text):
            self.text = text

        def extract_text(self):
            if self.text is None:
                raise ValueError("broken content stream")
            return self.text

    class Reader(_FakeReader):
        pages = [Page("FR1: Log in."), Page(None)]

    monkeypatch.setattr(pypdf, "PdfReader", Reader)
    assert ip._extract_pdf(b"%PDF-1.7") == ("FR1: Log in.", 2, [2])


# ---------------------------------------------------------------------------- DOCX text


def test_docx_text_skips_empty_paragraphs_and_empty_table_rows():
    data = _docx("FR1: Log in.", "", table_rows=[("", ""), ("NFR1", "Fast")])
    assert ip._docx_text(data) == "FR1: Log in.\nNFR1 | Fast"


def test_docx_without_text_is_rejected():
    with pytest.raises(HTTPException) as error:
        ip._docx_text(_docx("", "   "))
    assert error.value.status_code == 422 and "no extractable text" in error.value.detail


def test_docx_text_that_cannot_be_parsed():
    with pytest.raises(HTTPException) as error:
        ip._docx_text(bytes.fromhex("D0CF11E0A1B11AE1") + b"ole")
    assert error.value.status_code == 400 and "password-protected" in error.value.detail
    with pytest.raises(HTTPException) as error:
        ip._docx_text(_zip({"[Content_Types].xml": "<Types/>", "word/document.xml": "not xml"}))
    assert error.value.status_code == 400 and "DOCX file appears corrupted" in error.value.detail


# ---------------------------------------------------------------------------- DOCX page count tiers


def _fake_office(monkeypatch, returncode=0, write_pdf=True, crash=False):
    calls = []
    monkeypatch.setattr(ip.shutil, "which", lambda name: "/usr/bin/soffice" if name == "soffice" else None)

    def run(cmd, **kwargs):
        calls.append(cmd)
        if crash:
            raise subprocess.TimeoutExpired(cmd, 30)
        outdir = Path(cmd[cmd.index("--outdir") + 1])
        if write_pdf:
            (outdir / "source.pdf").write_bytes(_pdf())
        return subprocess.CompletedProcess(cmd, returncode)

    monkeypatch.setattr(ip.subprocess, "run", run)
    return calls


def test_docx_page_count_from_libreoffice(monkeypatch):
    calls = _fake_office(monkeypatch)
    assert ip._docx_page_count(_docx("FR1"), "FR1") == (1, None)
    assert calls[0][0] == "/usr/bin/soffice" and "--headless" in calls[0]


@pytest.mark.parametrize("kwargs", [{"returncode": 1}, {"write_pdf": False}, {"crash": True}])
def test_docx_page_count_falls_back_when_libreoffice_fails(monkeypatch, kwargs):
    _fake_office(monkeypatch, **kwargs)
    data = _zip({"docProps/app.xml": "<Properties><Pages>4</Pages></Properties>"})
    assert ip._docx_page_count(data, "x") == (4, None)


@pytest.mark.parametrize("data", [
    _zip({"docProps/app.xml": "<Properties><Pages>0</Pages></Properties>"}),  # zero pages is not believed
    _zip({"docProps/app.xml": "<Properties/>"}),  # no <Pages>
    _zip({"word/document.xml": "<w/>"}),  # no app.xml
    b"not a zip",  # unreadable
])
def test_docx_page_count_estimate_with_warning(monkeypatch, data):
    _no_office(monkeypatch)
    pages, warning = ip._docx_page_count(data, "x" * 6001)
    assert pages == 3 and "estimated" in warning


# ---------------------------------------------------------------------------- read_and_extract_upload


def test_declared_size_over_limit_is_rejected_before_reading():
    upload = UploadFile(filename="big.pdf", file=io.BytesIO(b"%PDF-"), size=ip.MAX_FILE_BYTES + 1)
    with pytest.raises(HTTPException) as error:
        asyncio.run(ip.read_and_extract_upload(upload))
    assert error.value.status_code == 413 and "10,485,761 bytes" in error.value.detail


def test_empty_upload_is_rejected():
    with pytest.raises(HTTPException) as error:
        asyncio.run(ip.read_and_extract_upload(UploadFile(filename="empty.docx", file=io.BytesIO(b""))))
    assert error.value.status_code == 400 and "empty" in error.value.detail


def test_docx_missing_package_members_is_corrupt():
    with pytest.raises(HTTPException) as error:
        ip._extract_upload_bytes(_zip({"word/document.xml": "<w/>"}), "a.docx", ".docx")
    assert error.value.status_code == 400 and "DOCX file appears corrupted" in error.value.detail


def test_docx_with_a_damaged_member_is_corrupt():
    good = _zip({"[Content_Types].xml": "<Types/>", "word/document.xml": "AAAAAAAA"}, zipfile.ZIP_STORED)
    damaged = good.replace(b"AAAAAAAA", b"BBBBBBBB")  # CRC no longer matches
    with zipfile.ZipFile(io.BytesIO(damaged)) as z:
        assert z.testzip() == "word/document.xml"
    with pytest.raises(HTTPException) as error:
        ip._extract_upload_bytes(damaged, "a.docx", ".docx")
    assert error.value.status_code == 400 and "DOCX file appears corrupted" in error.value.detail


def test_docx_rendering_to_more_than_100_pages_is_rejected(monkeypatch):
    monkeypatch.setattr(ip, "_docx_page_count", lambda data, text: (101, None))
    with pytest.raises(HTTPException) as error:
        ip._extract_upload_bytes(_docx("FR1: Log in."), "a.docx", ".docx")
    assert error.value.status_code == 413 and "101 pages" in error.value.detail


def test_docx_upload_result_carries_the_page_warning(monkeypatch):
    _no_office(monkeypatch)
    result = ip._extract_upload_bytes(_docx("FR1: Log in."), "a.docx", ".docx")
    assert result["page_count"] >= 1 and result["skipped_pages"] == []
    assert result["text"] == "FR1: Log in." and result["extension"] == ".docx"


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
