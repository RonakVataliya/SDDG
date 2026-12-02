# Running the API locally for the system and load tests

The black-box system tests (`tests/system`) and the load test (`locustfile.py` here) talk to a running API over
HTTP. They need a local Postgres and the API started in development sign-in mode, so no Supabase account is used.

## 1. Database (Postgres 16)

Create an empty database, then load the schema and every migration in number order, the same way CI does
(`.github/workflows/tests.yml`). Plain Postgres needs stand-ins for the Supabase parts first:

```bash
export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "CREATE ROLE authenticated; CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
  CREATE SCHEMA storage; CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean);
  CREATE TABLE storage.objects (id serial, bucket_id text, owner uuid, name text);"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f apps/api/schema.sql
for f in apps/api/migrations/*.sql; do psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$f"; done
```

## 2. API

```bash
cd apps/api
pip install -r requirements.txt
export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
export DATA_ENCRYPTION_KEY=$(python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())")
export INTERNAL_API_KEY=local DEV_AUTH_BYPASS=true
uvicorn main:app --host 127.0.0.1 --port 8000
```

With `DEV_AUTH_BYPASS=true` a bearer token `mock-token:<email>` signs in as that email, and the account is created on
first use. Never set it on a deployed server. The AI service does not need to run for these tests: the quality
check that runs when a requirement is added then fails and is skipped (the requirement is still saved, without
flags).

## 3. Tests

```bash
# system tests (52 tests)
pip install pytest requests
SDDG_API=http://127.0.0.1:8000 python -m pytest -v tests/system

# load test, e.g. 50 users for 2 minutes, CSV results in results/
pip install locust
cd tests/nonfunctional/load
locust -f locustfile.py --host http://127.0.0.1:8000 --headless -u 50 -r 10 -t 2m --csv results/u50
```
