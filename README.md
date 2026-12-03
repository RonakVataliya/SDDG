# SDDG: Software Design Diagram Generator

SDDG turns software requirements into software design diagrams that stay traceable to those requirements. You paste requirements or upload an SRS document; SDDG splits it into numbered requirement statements, flags quality problems, and, once you confirm the requirements, generates UML and data-flow diagrams from them. Around that core it supports system design, test design and test runs, a user-story backlog, reporting, team collaboration with roles, and system administration.

**Live app:** https://sddg-eight.vercel.app/

IT314 Software Engineering, Group 27.

## Contents

- [Features](#features)
- [Architecture](#architecture)
- [Technology stack](#technology-stack)
- [Repository layout](#repository-layout)
- [Running locally](#running-locally)
- [Configuration reference](#configuration-reference)
- [Running the tests](#running-the-tests)
- [Deployment](#deployment)
- [Known limitations](#known-limitations)
- [Team](#team)

## Features

**Requirements input and review**
- Paste or type text (up to 300,000 characters): free text, user stories ("As a ..., I want ..., so that ...") or numbered FR/NFR lists. The original labels and story parts are kept.
- Upload PDF and DOCX documents (up to 10 MiB each, page limits per project), with a document list per project.
- **Live meeting capture**: during a Google Meet with a client, share the Meet tab (with its audio) and your microphone; what the client and you say is typed into the input box as it is heard, optionally labelled "Client:" / "Me:". A microphone-only mode uses the browser's own speech recognition. Speech to text uses Groq Whisper (`/transcribe` on the AI service); audio and transcripts are not stored or logged.
- **Chrome extension** (`extension/`, see its README): start the same meeting capture from the Google Meet tab's toolbar button; the text arrives in the open SDDG Requirements page.
- **Documents go to the input box first**: an uploaded PDF or DOCX is read on the server (no AI, nothing stored) and its text is placed in the input box for review.
- **Confirm before extraction**: nothing reaches the AI extractor until the user ticks "My client and I have checked this text" in a confirmation dialog that shows the full text and where it came from (meeting, document).
- Consent step before any text is sent to the AI provider, with a privacy policy page.
- Requirements are split into statements with stable references (R-001, R-002, ...). Add, edit and delete statements; concurrent edits are detected and nothing is overwritten.
- Quality flags: **Ambiguous**, **Incomplete** and **Conflict** (names the other requirement), with an explanation and a suggested fix or a question to answer. Flags never block generation.
- Confirm the requirements before generating.

**Diagrams**
- Diagram types: **Use Case, Class, Activity, Sequence, Data Flow (DFD), Component**, and a **Package** diagram drawn from the system-design step.
- Only the building blocks the chosen diagrams need (actors, entities, processes, data flows, interactions, relationships) are extracted, to stay within free AI limits. The extracted items can be viewed and edited.
- Viewer with zoom, a trace inspector (which requirements an element comes from) and assumptions (elements without a source requirement).
- Rule-based validation warnings, with accept or fix.
- Plain-language changes ("rename Librarian to Staff") create new versions; earlier versions are kept and can be opened.
- Layout editor to move elements; style panel with presets, colours and fonts (text contrast is checked).
- Diagrams are marked **out of date** when a requirement they use changes.
- Export one version as **PNG, SVG, PDF** or **diagram source** (`.puml` / `.dot` / `.mmd`), or the whole project as a **ZIP**.

**Design, tests and project management**
- System design: design goals and subsystem decomposition (drawn as a Package diagram).
- Tests: acceptance criteria (Given/When/Then) per requirement, input conditions with boundary values and equivalence classes, test cases, test runs with pass/fail and notes, test coverage; export as CSV or Gherkin.
- User-story backlog linked to requirements; requirements coverage page; combined project report (print or save as PDF).
- Project search over requirements, extracted items and diagrams, with filters (flagged, unresolved, exported, diagram type).

**Accounts**
- Sign-up with email verification, log in, and **forgot / reset password**: the API's `POST /auth/forgot-password` sends the Supabase reset email (same answer whether or not the account exists, rate-limited, link only back to `CORS_ORIGINS`); `POST /auth/reset-password` checks the password rules on the server, sets it, and signs the account out everywhere. Add `<your web origin>/reset-password` to Supabase > Authentication > URL Configuration > Redirect URLs.

**Collaboration and administration**
- Project roles: **Owner**, **Editor**, **Viewer**, enforced on the server (non-members get "not found").
- Invitations by email address, in-app notifications, comments with @mentions, project activity log (Owners), client details.
- **Administrator** console: users (deactivate and reactivate), usage (active users, projects, storage, generation times against targets, slow runs), errors, feedback, and settings.
- Light, dark and system themes with a choice of accent colour.

**Under the hood**
- Requirement text and everything derived from it is encrypted at rest (Fernet) with a key that only the API holds.
- Logs contain metadata only, never requirement text or model output.
- An LLM gateway in the AI service limits requests and tokens per provider, queues calls beyond capacity, and falls back from Groq to Gemini.
- Long work runs as background jobs with clear states (queued, running, waiting for AI capacity, failed with a reason); the web app shows a banner while the free backend wakes up.

## Architecture

```mermaid
flowchart LR
    U[Browser] --> W[Web app<br/>React, Vercel]
    W -->|REST /api/v1| A[Backend API<br/>FastAPI, Render]
    W -->|sign-up / log-in| SA[Supabase Auth]
    A --> DB[(Supabase PostgreSQL<br/>+ Storage)]
    A -->|internal key| AI[AI service<br/>FastAPI + LangGraph, Render]
    AI --> L[Groq GPT-OSS-120B<br/>Gemini fallback]
    AI --> K[Kroki<br/>PlantUML / Graphviz]
    A -->|exports| K
```

| Part | Folder | Responsibility |
|---|---|---|
| Web app | `apps/web` | All user interaction. Talks only to the backend API (and to Supabase Auth for accounts). Has a mock mode (MSW) that runs without any backend. |
| Backend API | `apps/api` | Session check, roles, all persistent data, background jobs, encryption, rule-based checks (validation, coverage, traceability), exports. |
| AI service | `services/ai-extraction` | Every LLM call: splitting, quality checks, extraction, diagram specifications, revisions, design and test drafts; diagram source generation; the LLM gateway. Accepts calls only with the internal API key. |
| Kroki | `infra/kroki-compose.yml` | Renders diagram source to SVG, PNG and PDF. |
| Supabase | — | PostgreSQL database, file storage for uploaded documents, and authentication (email verification, sessions). |

## Technology stack

| Area | Technologies |
|---|---|
| Web app | React 19, TypeScript, Vite, React Router, TanStack Query, Tailwind CSS, MSW (mock API) |
| Backend API | Python 3.12, FastAPI, psycopg 3, PostgreSQL 16, cryptography (Fernet), pypdf, python-docx |
| AI service | Python 3.12, FastAPI, LangGraph, LangChain, Pydantic; Groq (GPT-OSS-120B) and Google Gemini |
| Diagrams | PlantUML and Graphviz source, rendered by Kroki |
| Auth, data | Supabase Auth, Supabase PostgreSQL and Storage |
| Testing | Vitest, Testing Library, Playwright, axe-core, pytest, coverage.py, Locust |
| Hosting, CI | Vercel (web), Render (API, AI service, Kroki), GitHub Actions |

## Repository layout

```text
SDDG/
├── apps/
│   ├── web/                    # React + TypeScript web app
│   │   ├── src/features/       # one folder per feature (input, review, generate, viewer, tests, admin, ...)
│   │   ├── src/mocks/          # MSW mock API for demo and tests
│   │   └── e2e/                # Playwright GUI tests
│   └── api/                    # FastAPI backend
│       ├── routers/            # one router per feature
│       ├── core/               # database access, crypto, AI client, rule-based logic
│       ├── schema.sql          # database schema
│       ├── migrations/         # numbered SQL migrations, applied after schema.sql
│       └── tests_*.py          # API tests (each runs as a script)
├── services/
│   └── ai-extraction/          # AI service
│       ├── app/                # graph (extraction pipeline), llm (gateway), one package per diagram type,
│       │                       # design, testgen, services, routers
│       ├── evals/              # evaluation harness with a hand-labelled golden set
│       └── tests/              # pytest tests
├── tests/
│   ├── system/                 # black-box system tests over HTTP
│   └── nonfunctional/          # load test (Locust) and AI queueing test
├── extension/                  # SDDG Meeting Capture Chrome extension (load unpacked)
├── infra/kroki-compose.yml     # local Kroki (PlantUML, Graphviz, Mermaid)
├── docs/                       # early requirements, design and research documents
└── .github/workflows/          # CI: tests, GUI tests, nightly AI eval
```

## Running locally

### Prerequisites

- Node.js 22 and npm
- Python 3.12
- PostgreSQL 16 (local, or a Supabase project) and `psql`
- Docker with Compose, for Kroki
- A Groq API key and/or a Google Gemini API key (only for real AI calls)

Commands are for a Bash shell; on Windows use WSL or adapt them.

### Quick start: web app only (mock mode)

The web app can run on its own with an in-browser mock API and mock log-in. Nothing is sent to a server and no AI is called.

```bash
cd apps/web
npm ci
cp .env.example .env.local
# in .env.local set: VITE_USE_MOCKS=true
npm run dev                  # http://localhost:5173
```

Set `VITE_MOCK_COLD_START=true` to see the "server is waking up" banner.

### Full stack

Start each service in its own terminal.

**1. Database.** Create a database and apply the schema, then every migration in number order:

```bash
psql "$DATABASE_URL" -f apps/api/schema.sql
for f in apps/api/migrations/*.sql; do psql "$DATABASE_URL" -f "$f"; done
```

On plain PostgreSQL (not Supabase), first create the stand-ins for Supabase's `auth` and `storage` schemas that some migrations expect; the exact SQL is in the "Database" step of `.github/workflows/tests.yml`.

**2. Kroki.**

```bash
docker compose -f infra/kroki-compose.yml up -d      # http://localhost:8080
```

**3. AI service.**

```bash
cd services/ai-extraction
cp .env.example .env         # set INTERNAL_API_KEY and GROQ_API_KEY and/or GOOGLE_API_KEY
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8001
# health: http://localhost:8001/api/v1/health   docs: http://localhost:8001/docs
```

**4. Backend API.**

```bash
cd apps/api
cp .env.example .env         # set DATABASE_URL, DATA_ENCRYPTION_KEY, INTERNAL_API_KEY (same as the AI service)
python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"   # a new DATA_ENCRYPTION_KEY
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
# health: http://localhost:8000/health   docs: http://localhost:8000/docs
```

For local work without Supabase Auth, set `DEV_AUTH_BYPASS=true` and leave `SUPABASE_URL` empty; the API refuses to start if both are set. Never enable the bypass in a deployment.

**5. Web app.**

```bash
cd apps/web
cp .env.example .env.local   # VITE_USE_MOCKS=false, VITE_API_URL=http://localhost:8000/api/v1
npm ci
npm run dev                  # http://localhost:5173
```

With `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` empty, the web app uses mock log-in, which works with `DEV_AUTH_BYPASS=true` on the API. For real accounts, fill in both Supabase values here and `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` in the API, and set the bypass to `false`.

To make a user an Administrator, set `users.is_admin = true` for that user in the database.

## Configuration reference

Every variable is listed with a comment in the `.env.example` file of each part. The main ones:

**Backend API (`apps/api/.env`)**

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string (required) |
| `DATA_ENCRYPTION_KEY` | Fernet key that encrypts stored content (required; keep a backup: without it stored content cannot be read) |
| `INTERNAL_API_KEY` | Shared secret sent to the AI service (same value there) |
| `AI_SERVICE_URL`, `KROKI_URL` | Where the AI service (`.../api/v1`) and Kroki are |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | Real authentication |
| `DEV_AUTH_BYPASS` | Accept mock tokens (local development only) |
| `CORS_ORIGINS` | Allowed web app origins, comma-separated |
| `AI_POLICY_VERSION` | Version of the AI-processing consent policy |
| `LLM_JOB_DEADLINE_SECONDS` | Longest a job waits in total for AI capacity (default 600) |
| `LLM_FAILOVER_WAIT_SECONDS` | Choose the next provider at job start if the preferred one would wait longer than this |
| `SESSION_TIMEOUT_HOURS`, `FAILED_LOGINS_BEFORE_LOCK`, `LOGIN_LOCK_MINUTES` | Shown on the admin Settings page only (Supabase enforces them) |

**AI service (`services/ai-extraction/.env`)**

| Variable | Purpose |
|---|---|
| `INTERNAL_API_KEY` | Required; without it every endpoint except `/health` answers 503 |
| `LLM_PROVIDER`, `LLM_PROVIDERS` | Preferred provider, and the provider order (`groq,gemini`); one name means no fallback |
| `GROQ_API_KEY`, `GROQ_MODEL` | Groq key and model (`openai/gpt-oss-120b`) |
| `GOOGLE_API_KEY`, `GEMINI_MODEL` | Gemini key and model |
| `GROQ_RPM`, `GROQ_TPM`, `GROQ_RPD`, `GROQ_TPD`, `GROQ_MAX_CONCURRENCY`, `GROQ_MAX_REQUEST_TOKENS` (and the same for `GEMINI_`) | Working limits for the LLM gateway (about 80% of the provider's limits) |
| `LLM_MAX_WAIT_SECONDS`, `LLM_FAILOVER_WAIT_SECONDS` | Longest wait for capacity per call; fallback threshold |
| `KROKI_BASE_URL`, `KROKI_ENGINE` | Kroki address and default engine |
| `MAX_RETRIES`, `REQUEST_TIMEOUT_SECONDS`, `LOG_LEVEL` | Retries, timeouts, log level |

**Web app (`apps/web/.env.local`)**

| Variable | Purpose |
|---|---|
| `VITE_API_URL` | Backend API base URL, including `/api/v1` |
| `VITE_USE_MOCKS` | `true` = in-browser mock API, no backend needed |
| `VITE_MOCK_COLD_START` | In mock mode, answer the first requests with 503 to show the waking banner |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Supabase Auth; leave empty for mock log-in |

## Running the tests

Statement and branch coverage are measured for all three parts.

**Web app** (`apps/web`)

```bash
npm run typecheck
npm test                     # unit and component tests (Vitest + Testing Library + MSW)
npm run coverage             # same, with coverage in coverage/
npm run build                # production build
```

**GUI tests** (`apps/web`, Playwright). The app is started automatically in mock mode at 1280 × 800.

```bash
npx playwright install chromium firefox
npx playwright test --project=chromium-ci --project=firefox    # as in CI
npm run e2e:chrome                                              # with an installed Google Chrome
```

The HTML report, with the axe accessibility results, is written to `reports/playwright/`.

**Backend API** (`apps/api`). Needs a PostgreSQL database prepared as in [Full stack](#full-stack); AI and Kroki calls are faked.

```bash
pip install -r requirements.txt -r ../../services/ai-extraction/requirements.txt reportlab pytest
export DATABASE_URL=postgresql://postgres@localhost:5432/postgres
export DATA_ENCRYPTION_KEY=$(python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())")
export INTERNAL_API_KEY=ci DEV_AUTH_BYPASS=true
for t in tests_*.py; do python "$t" || break; done
```

**AI service** (`services/ai-extraction`). No LLM is called. Tests that need a real renderer are skipped unless Kroki runs at `http://localhost:8080`.

```bash
python -m pytest -q
```

**System tests** (black box, over HTTP). Start the API locally with `DEV_AUTH_BYPASS=true`, then from the repository root:

```bash
SDDG_API=http://127.0.0.1:8000 python -m pytest -v tests/system
```

**Non-functional tests**

```bash
# AI request queueing under concurrency (from services/ai-extraction)
python -m pytest -q ../../tests/nonfunctional/ai_queue

# Load test against a local API started with DEV_AUTH_BYPASS=true (from tests/nonfunctional/load)
locust -f locustfile.py --host http://127.0.0.1:8000 --headless -u 50 -r 10 -t 2m --csv results/u50
```

**AI evaluation** (real LLM calls; uses provider quota) from `services/ai-extraction`:

```bash
python -m evals.run --provider groq --docs all --repeat 3
```

CI (`.github/workflows/`): `tests.yml` runs the web type check, unit tests and build, the AI service tests and the API tests (with a PostgreSQL 16 service) on every push to `main` and every pull request; `e2e.yml` runs the GUI tests in Chromium and Firefox; `eval.yml` runs the AI evaluation manually or nightly.

## Deployment

| Part | Host | Notes |
|---|---|---|
| Web app | Vercel | Builds `apps/web` (`npm run build`); `vercel.json` sends every path to `index.html`. Set `VITE_API_URL`, `VITE_USE_MOCKS=false` and the Supabase values. |
| Backend API | Render (free) | `uvicorn main:app` from `apps/api`. Set the variables above; keep `DEV_AUTH_BYPASS=false`. Health check: `/health`. |
| AI service | Render (free) | `services/ai-extraction/Dockerfile`. Set `INTERNAL_API_KEY` and the provider keys. |
| Kroki | Render (free) | `yuzutech/kroki` image. |
| Database, storage, auth | Supabase | Apply `schema.sql` and new migrations before deploying an API version that needs them. |

Vercel and Render deploy automatically from `main`.

- Free Render instances sleep after about 15 minutes without traffic and take about a minute to wake. The web app retries and shows a banner meanwhile.
- Jobs run inside the API process. A restart fails any job that was running, with "Interrupted by a server restart. Try again."
- Encrypted storage: set `DATA_ENCRYPTION_KEY` before the first deploy and keep a copy. To encrypt rows stored before encryption was added, run `python encrypt_existing.py` once from `apps/api`.

## Known limitations

- On the free LLM tiers, generating several diagram types can take minutes or fail with "AI service is busy" when the per-minute token limit is reached.
- No direct drawing on the canvas: diagrams change through plain-language changes and moving elements. No draw.io export.
- No Google sign-in or password reset in the app; no email notifications (in-app only).
- A State diagram generator exists in the AI service but is not offered in the interface.
- Desktop browsers at 1280 px width and above; no mobile layout.

## Team

IT314 Software Engineering, Group 27.

| Member | Main areas |
|---|---|
| Vataliya Ronak Jigneshkumar (leader) | AI extraction pipeline, LLM gateway, system-design decomposition, project management |
| Sutariya Lakshya Hiteshkumar | API foundations, quality checker, search, backlog, coverage, settings, design goals |
| Kavya K Patel | API foundations, documentation, PDF/DOCX upload |
| Vyom Rajendrakumar Patel | Use Case generation, the other diagram generators, tests feature |
| Uma Sainitin Burra (Nitin) | Web authentication and projects, layout editor, styling, admin console, account deactivation |
| Chaudhari Naisargi Kashirambhai | Web app, flag explanations, layout editor, validation, tests feature, frontend redesign |
| Sutariya Raj Kanubhai | Export, roles, revisions and comments, admin console |
| Triambika Vashisth | Notifications, invitations, traceability |
| Chaudhari Jainishkumar Sanjaybhai | Diagram style panel |
| Parmar Madhav Yogesh | Database, test infrastructure, access control and encryption, tests feature, CI |
