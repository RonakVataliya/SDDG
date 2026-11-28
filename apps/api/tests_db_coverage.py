"""White-box tests for core/db.py paths the feature tests do not reach: the schema-compatibility fallbacks (a database
before migration 0008), document records, statements stored before source_label/metadata existed, duplicate items
and flags, and the "never breaks the caller" error handlers. Run against the Postgres in DATABASE_URL with a
throwaway user; everything it created is deleted. Run: python tests_db_coverage.py
"""
import json
import os
import uuid

import psycopg
import pytest
from dotenv import load_dotenv

load_dotenv()

from core import db  # noqa: E402

USER = f"dev:dbcov-{uuid.uuid4().hex[:8]}@example.com"


def sql(query, *args):
    with psycopg.connect(os.environ["DATABASE_URL"], prepare_threshold=None) as c:
        cur = c.execute(query, args)
        return cur.fetchall() if cur.description else None


@pytest.fixture(scope="module", autouse=True)
def database():
    db.init_db()
    yield
    sql("DELETE FROM projects WHERE owner_id=%s", USER)
    db.pool.close()


@pytest.fixture
def pid():
    return db.create_project(USER, f"DB coverage {uuid.uuid4().hex[:6]}")["id"]


class BrokenPool:
    def connection(self):
        raise psycopg.OperationalError("database is down")


# ---------------------------------------------------------------------------- schema check and error log


def test_schema_check_survives_an_unreachable_database(monkeypatch):
    monkeypatch.setattr(db, "_SCHEMA_CHECKED", False)
    monkeypatch.setattr(db, "pool", BrokenPool())
    db._check_schema_once()  # must not raise; it is tried again on the next call
    assert db._SCHEMA_CHECKED is False


def test_record_error_never_breaks_the_caller(monkeypatch):
    def fail(*args):
        raise psycopg.OperationalError("down")

    monkeypatch.setattr(db, "run", fail)
    assert db.record_error("api", "error", "boom") is None


# ---------------------------------------------------------------------------- before migration 0008


def test_without_the_documents_table(monkeypatch, pid):
    monkeypatch.setattr(db, "_DOCUMENTS_TABLE_EXISTS", False)
    assert db.project_document_totals(pid) == {"document_count": 0, "total_pages": 0}
    assert db.project_counts(pid)["document_count"] == 0
    assert db.get_document(pid, "doc_x") is None
    assert db.list_documents(pid) == []
    assert db.update_document("doc_x", status="processed") is None
    assert db.delete_document(pid, "doc_x") is None
    with pytest.raises(RuntimeError, match="0008_documents.sql"):
        db.create_document(pid, "a.pdf", "p/a.pdf", "application/pdf", 10, 1)


def test_statements_without_source_label_and_metadata_columns(monkeypatch, pid):
    monkeypatch.setattr(db, "_HAS_STATEMENT_SOURCE_LABEL", False)
    ids = db.insert_statements(pid, [
        {"text": "The user shall log in.", "source_label": "FR1", "source_location": {"excerpt": "The user shall log in."}},
        {"text": "Pages load fast.", "source_label": "NFR2", "source_location": {"excerpt": "NFR2: Pages load fast."}},
        {"text": "No id here.", "source_label": "FR3"},
        {"text": "Plain text.", "metadata": {"structured": False}},
    ])
    rows = {r["id"]: r for r in db.get_statements(pid)}
    # The original id is kept in the excerpt instead, and read back from there.
    assert rows[ids[0]]["source"]["excerpt"] == "FR1: The user shall log in."
    assert rows[ids[0]]["source_label"] == "FR1"
    assert rows[ids[1]]["source"]["excerpt"] == "NFR2: Pages load fast."  # not prefixed twice
    assert rows[ids[2]]["source"]["excerpt"] == "FR3"
    assert rows[ids[3]]["source"]["excerpt"] is None and rows[ids[3]]["metadata"] is None  # metadata not stored


def test_get_statements_derives_story_and_label_for_old_rows(pid):
    ids = db.insert_statements(pid, [
        {"text": "As a clerk, I want to file reports, so that audits pass.", "labels": ["user_story"]},
        {"text": "FR 9: The system shall export."},
        {"text": "Stored with metadata.", "metadata": {"structured": False}, "source_label": "FR10"},
        {"text": "Nothing to derive."},
    ])
    rows = {r["id"]: r for r in db.get_statements(pid)}
    assert rows[ids[0]]["metadata"] == {"structured": True, "role": "clerk", "goal": "to file reports",
                                        "reason": "audits pass"}
    assert rows[ids[0]]["source_label"] is None
    assert rows[ids[1]]["source_label"] == "FR-9" and rows[ids[1]]["metadata"] is None
    assert rows[ids[2]]["metadata"] == {"structured": False} and rows[ids[2]]["source_label"] == "FR10"
    assert rows[ids[3]]["metadata"] is None and rows[ids[3]]["source_label"] is None
    # metadata is user content: stored encrypted
    assert sql("SELECT metadata FROM statements WHERE id=%s", ids[2])[0][0].startswith("enc:")


# ---------------------------------------------------------------------------- items, jobs, flags


def test_duplicate_item_in_one_batch_merges_its_refs(pid):
    s1, s2 = db.insert_statements(pid, [{"text": "One."}, {"text": "Two."}])
    db.add_system_items(pid, [
        {"id": db.uid("it"), "category": "actor", "name": "Clerk", "statement_ids": [s1]},
        {"id": db.uid("it"), "category": "actor", "name": " clerk ", "statement_ids": [s2]},
        {"id": db.uid("it"), "category": "actor", "name": "CLERK", "statement_ids": [s2]},  # nothing new to add
    ])
    items = db.get_items(pid)
    assert len(items) == 1 and items[0]["statement_ids"] == [s1, s2]


def test_job_linked_to_a_document_and_failure_of_a_missing_job(pid):
    doc = db.create_document(pid, " srs.pdf ", f"{pid}/srs.pdf", "application/pdf", 100, 2, warning="w",
                             skipped_pages=[2])
    job = db.create_job(pid, "extraction", 3, "Queued", document_id=doc["id"])
    assert job["document_id"] == doc["id"] and job["queue_position"] >= 1
    before = sql("SELECT count(*) FROM errors")[0][0]
    db.update_job("job_missing", status="failed", error="x")  # no row: nothing to log
    assert sql("SELECT count(*) FROM errors")[0][0] == before


def test_save_flags_skips_repeats_and_reopens_flags_closed_by_reanalysis(pid):
    (sid,) = db.insert_statements(pid, [{"text": "The system should be fast."}])
    flag = {"statement_id": sid, "type": "ambiguous", "reason": "vague word 'fast'"}
    db.save_flags(pid, [flag, dict(flag)], [sid])  # the same flag twice in one result is stored once
    (stored,) = db.list_flags(pid)
    db.save_flags(pid, [flag], [sid])  # still found while open: left as it is
    assert [(f["id"], f["status"]) for f in db.list_flags(pid)] == [(stored["id"], "open")]
    db.save_flags(pid, [], [sid])  # no longer found: resolved by re-analysis
    assert db.get_flag(pid, stored["id"])["resolved_by"] == "re-analysis"
    db.save_flags(pid, [flag], [sid])  # found again: the same flag reopens
    again = db.list_flags(pid)
    assert [f["id"] for f in again] == [stored["id"]] and again[0]["status"] == "open"


# ---------------------------------------------------------------------------- documents


def test_document_validation_and_project_limits(monkeypatch, pid):
    for args, message in [
        (("  ", "p", "application/pdf", 10, 1), "filename is required"),
        (("a.pdf", "p", "application/pdf", 0, 1), "between 1 byte and 10 MiB"),
        (("a.pdf", "p", "application/pdf", db.MAX_DOCUMENT_BYTES + 1, 1), "between 1 byte and 10 MiB"),
        (("a.pdf", "p", "application/pdf", 10, 0), "between 1 and 100"),
        (("a.pdf", "p", "application/pdf", 10, 101), "between 1 and 100"),
    ]:
        with pytest.raises(ValueError, match=message):
            db.create_document(pid, *args)
    with pytest.raises(ValueError, match="Project not found"):
        db.create_document("pr_missing", "a.pdf", "p", "application/pdf", 10, 1)

    db.create_document(pid, "big.pdf", "p/big", "application/pdf", 10, 99)
    with pytest.raises(ValueError, match="at most 100 pages"):
        db.create_document(pid, "more.pdf", "p/more", "application/pdf", 10, 2)
    monkeypatch.setattr(db, "MAX_DOCUMENTS_PER_PROJECT", 1)
    with pytest.raises(ValueError, match="at most 1 documents"):
        db.create_document(pid, "one-more.pdf", "p/x", "application/pdf", 10, 1)


def test_document_lifecycle(pid):
    doc = db.create_document(pid, " srs.docx ", f"{pid}/srs.docx", "application/vnd", 2048, 3)
    assert doc["filename"] == "srs.docx" and doc["status"] == "uploaded" and doc["skipped_pages"] == []
    assert sql("SELECT filename FROM documents WHERE id=%s", doc["id"])[0][0].startswith("enc:")
    assert db.project_document_totals(pid) == {"document_count": 1, "total_pages": 3}

    updated = db.update_document(doc["id"], status="processed", skipped_pages=[1, 3], warning="estimated")
    assert (updated["status"], updated["skipped_pages"], updated["warning"]) == ("processed", [1, 3], "estimated")
    assert db.update_document(doc["id"], status="failed")["skipped_pages"] == [1, 3]
    assert db.get_document(pid, doc["id"])["status"] == "failed"
    assert [d["id"] for d in db.list_documents(pid)] == [doc["id"]]
    for bad in ({}, {"filename": "x"}):
        with pytest.raises(ValueError, match="Invalid document update"):
            db.update_document(doc["id"], **bad)

    assert db.delete_document(pid, doc["id"])["id"] == doc["id"]
    assert db.get_document(pid, doc["id"]) is None
    assert db.delete_document(pid, doc["id"]) is None


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
