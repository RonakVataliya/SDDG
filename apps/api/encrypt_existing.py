"""Encrypts content saved before DATA_ENCRYPTION_KEY was set up. Safe to run again. Run: python encrypt_existing.py"""
from dotenv import load_dotenv

load_dotenv()
from core import db  # noqa: E402
from core.crypto import PREFIX, encrypt  # noqa: E402

db.init_db()
# Rows are addressed by ctid (Postgres's own row address) because some tables have a composite key and no id column
for table, columns in db.SECRET.items():
    for col in columns:
        rows = db.many(f"SELECT ctid::text AS row, {col} AS v FROM {table} "
                       f"WHERE {col} IS NOT NULL AND {col} NOT LIKE '{PREFIX}%'")
        for r in rows:
            db.run(f"UPDATE {table} SET {col}=%s WHERE ctid=%s::tid", encrypt(r["v"]), r["row"])
        print(f"{table}.{col} done")
