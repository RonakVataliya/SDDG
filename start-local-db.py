"""Used by start-local.ps1. Checks the database in apps/api/.env and, only when asked, prepares it.

  python start-local-db.py check     prints one word: empty | needs-migrations | ready | unreachable
  python start-local-db.py setup     applies apps/api/schema.sql, then every migration in number order (on plain
                                     PostgreSQL it first adds the stand-ins for Supabase's auth and storage schemas)
  python start-local-db.py migrate   applies the design-workflow migrations 0018 (use_case_flows) and 0019
                                     (use_case_flows.at_step); both are safe to run again

Run only against a database you may change (a test database), never the live one.
"""
import pathlib
import sys

from dotenv import dotenv_values
import psycopg

ROOT = pathlib.Path(__file__).resolve().parent
API = ROOT / "apps" / "api"
URL = dotenv_values(API / ".env").get("DATABASE_URL", "")


def connect():
    return psycopg.connect(URL, autocommit=True, prepare_threshold=None, connect_timeout=15)


def check():
    try:
        with connect() as c:
            tables = {r[0] for r in c.execute(
                "SELECT table_name FROM information_schema.tables WHERE table_schema='public'").fetchall()}
            # 0019 adds a column, so a table check alone would miss it
            columns = {r[0] for r in c.execute(
                "SELECT column_name FROM information_schema.columns WHERE table_name='use_case_flows'").fetchall()}
    except Exception as e:  # noqa: BLE001
        print("unreachable")
        print(f"  {type(e).__name__}: {str(e).splitlines()[0] if str(e) else ''}", file=sys.stderr)
        return
    print("empty" if "projects" not in tables else "needs-migrations" if "at_step" not in columns else "ready")


# Supabase has these; plain PostgreSQL needs stand-ins for the migrations that touch them (as CI does).
STAND_INS = """
DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean);
CREATE TABLE IF NOT EXISTS storage.objects (id serial, bucket_id text, owner uuid, name text);
"""


def run(files):
    with connect() as c:
        if not c.execute("SELECT 1 FROM pg_namespace WHERE nspname='auth'").fetchone():
            print("  plain PostgreSQL: adding the auth and storage stand-ins")
            c.execute(STAND_INS)
        for f in files:
            print(f"  applying {f.relative_to(ROOT)}")
            c.execute(f.read_text(encoding="utf-8"))


if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else "check"
    migrations = sorted((API / "migrations").glob("*.sql"))
    if what == "check":
        check()
    elif what == "setup":
        run([API / "schema.sql", *migrations])
    elif what == "migrate":
        run([API / "migrations" / "0018_use_case_flows.sql", API / "migrations" / "0019_use_case_flow_steps.sql"])
