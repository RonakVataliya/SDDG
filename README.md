# SDDG — Software Design Diagram Generator

**From raw requirements to a reviewed analysis model, system design, test cases and a hand-over report, with AI doing the drafting and people making every decision.**

[![Tests](https://github.com/RonakVataliya/SDDG/actions/workflows/tests.yml/badge.svg)](https://github.com/RonakVataliya/SDDG/actions/workflows/tests.yml)
[![GUI tests](https://github.com/RonakVataliya/SDDG/actions/workflows/e2e.yml/badge.svg)](https://github.com/RonakVataliya/SDDG/actions/workflows/e2e.yml)

**Live app:** https://sddg-eight.vercel.app

SDDG is a web application that takes the requirements of a software system in whatever form they arrive (typed notes, a pasted SRS, an uploaded PDF or DOCX, or a live client meeting on Google Meet) and walks a team through the software engineering life cycle:

1. **Requirements**: the AI splits the text into numbered requirement statements and flags the ones that are ambiguous, incomplete or in conflict. The team reviews, fixes and confirms them.
2. **Analysis**: from the confirmed requirements SDDG extracts the building blocks of the system (actors, entities, processes, data flows, interactions, relationships). It then draws the analysis model as standard UML and structured-analysis diagrams: Use Case, Sequence, State, Activity, Class, DFD and Component. It also writes the use case descriptions.
3. **Design**: design goals, the subsystem decomposition and the object design, drawn as Package, Component and Deployment diagrams.
4. **Test cases**: black-box test design per requirement (criteria, equivalence classes, boundary values, flows), draft test cases, manual test runs and coverage tracking.
5. **Hand over**: a combined report, every diagram in one ZIP, and a coverage view of which requirements each diagram represents.

The AI never has the last word. Nothing is drawn until the requirements are confirmed, each design section unlocks only after the previous one is confirmed, and every diagram can be revised in plain language, rearranged by hand, restyled, validated and versioned. Around this workflow SDDG adds what a real team needs: projects with clients, roles and invitations, comments and issue reports, an activity log, notifications, a user-story backlog, search, and an admin console.

SDDG was built as the semester project of **Group 27** for **IT314 Software Engineering** at **Dhirubhai Ambani University (DAU), Gandhinagar**.

---

## Group members — IT314 Group 27

| # | Name | Student ID | GitHub |
|---|------|-----------|--------|
| 1 | Lakshya Sutariya | 202401220 |
| 2 | Vataliya Ronak Jigneshkumar | 202401241 |
| 3 | Jainish TBD | 202401246 |
| 4 | Madhav TBD | 202401260 |
| 5 | Naisargi Chaudhari | 202401411 |
| 6 | Kavya Patel | 202401428 |
| 7 | Triambika TBD | 202401486 |
| 8 | Nitin Burra | 202401487 |
| 9 | Raj Sutariya | 202401220 |
| 10 | Vyom Patel | 202401245 |

---

## Table of contents

- [Features](#features)
- [Diagram types](#diagram-types)
- [How a project flows](#how-a-project-flows)
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Repository structure](#repository-structure)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Database](#database)
- [Testing](#testing)
- [Continuous integration](#continuous-integration)
- [Deployment](#deployment)
- [API overview](#api-overview)
- [Meeting Capture browser extension](#meeting-capture-browser-extension)
- [Security and privacy](#security-and-privacy)
- [Project documents](#project-documents)
- [Acknowledgements](#acknowledgements)

---

## Features

### 1. Requirements: capture, review and confirm
- **Four ways in:** type, paste, upload a **PDF or DOCX** (the text is read on the server without any AI call and put in the input box), or **capture a live Google Meet** through the SDDG Meeting Capture Chrome extension (speech-to-text, one sentence per line, optional `Client:` / `Me:` labels).
- **Nothing reaches the AI without confirmation.** Captured text is checked with the client first. An explicit AI-processing consent is asked before the first submission, and asked again whenever the AI section of the privacy policy changes. The server enforces the consent too.
- **AI split into requirement statements** (R-001, R-002, …), each linked back to its source document.
- **Requirement quality checker**: flags requirements that are **ambiguous**, **incomplete** or in **conflict** with another. Each flag can be answered (the AI rewrites the requirement with your clarification), its fix applied, resolved or reopened.
- **Edit-conflict check**: if someone saved a requirement after you opened it, your save is refused and both versions are shown side by side.
- **Building blocks**: review the extracted actors, entities, processes, data flows, interactions and relationships. Fixing one offers to redraw the affected diagrams.

### 2. Analysis: the analysis model
- Diagrams are grouped as in the course's analysis model: **functional** (Use Case), **dynamic** (Sequence, State, Activity) and **object** (Class), plus extra diagrams (DFD, Component from requirements).
- **Use case descriptions**: preconditions, basic, alternate and exception flows, and postconditions per use case, drafted by AI and editable by hand. Each flow becomes a draft test case.
- **Revise in plain language**: a chat instruction (for example "add a Guest actor who can only browse") creates a new diagram version. Older versions are kept and can be compared.
- **Move and arrange elements** on a custom canvas. Only positions are stored, so lines stay attached to the right elements.
- **Styling** (colour scheme, layout direction, font size) is kept apart from the diagram's content, so restyling never creates a new version.
- **Validation** against notation rules, the confirmed building blocks and the diagram's own structure. Each finding comes with a suggested fix that can be applied in one click.
- **Traceability**: every element links to its source requirements. A drift warning appears when a hand-edited diagram no longer matches the requirements, and diagrams are marked out of date when their requirements change.
- **Export** each version as **PNG**, **SVG**, **PDF** or **diagram source** (PlantUML `.puml` / Graphviz `.dot`).

### 3. Design: system and object design
- Three sections, each drafted by AI, edited and confirmed in order: **Design goals** → **Subsystem decomposition** → **Object design** (subsystems placed on nodes, links and reuse notes).
- Confirming a section draws its diagrams: **Package**, **Component** (subsystems with provided and required interfaces) and **Deployment**. A later section is marked stale when an earlier one changes.

### 4. Test cases
- **Test design per requirement**: acceptance criteria, input conditions with **equivalence classes** and **boundary values**, and flows. Changing a limit recomputes classes, boundaries and drafts in code, with no AI call.
- A requirement that cannot be tested raises an **untestable** question for the team to answer.
- **Draft test cases** to keep or discard, plus cases added by hand. A case is shown as **Out of date** when its requirement's text has changed since it was written.
- **Manual test runs** with run modes **All**, **Failed** (failed or blocked last time), **Regression** (requirements changed since their cases were made), **Minimal** (one case per kind per requirement) or **Pick**. Each case is marked **Pass / Fail / Blocked / Skipped**, and finished runs are kept for comparison.
- **Coverage tab** and **CSV export** of the test cases.

### 5. Hand over
- A **combined SRS-style report** (HTML, printable to PDF): contents, numbered chapters and figures, requirements, the analysis model, system and object design, test results and a glossary. Also a **ZIP of every diagram**.
- **Requirement coverage**: which requirements the latest version of each diagram represents, and which are not represented yet.

### Collaboration
- **Roles** per project: **Owner**, **Editor** and **Viewer**, enforced on the server (a Viewer's change buttons are disabled and the API answers 403). A project always keeps at least one Owner.
- **Invitations** by email, accepted from the link or the notifications bell, and revocable while pending. **Members** page to change roles, remove people or leave.
- **Comments** on a requirement, a diagram version or the project, with **@mentions**, resolve and reopen, and **"Send as an issue report"** to the administrators.
- **Activity log** for Owners and administrators, and an in-app **notifications** bell (a generation finished or failed, an invitation to a project, an @mention).

### Project management
- **Projects grouped by client** (client name and contact), rename, archive and delete.
- **Backlog** of user stories ("As a … I want to … so I can …") linked to the requirements they come from, with an assignee from the project's members and stable S-numbers.
- **Search** across requirements, building blocks and diagrams (including element labels), with direct ID search (for example `R-001`) and filters: **Flagged**, **Unresolved**, **Exported** and diagram type.

### Admin console (System Administrators)
- **Users**: search, deactivate (blocks sign-in at once, keeps their projects) and reactivate.
- **Usage**: active users, projects, storage against the limit, and generation time (median and p95) against targets.
- **Errors**: recorded API, job and AI errors and rate limits. Only kinds and IDs are recorded, never requirement text.
- **Feedback**: issue reports from every project. **Settings**: read-only server configuration, never a secret.

### Accounts and experience
- Sign up with email verification, sign in, forgot and reset password (rate limited, with no account enumeration). Authentication is handled by **Supabase Auth**.
- Light and dark themes with an accent colour, keyboard-accessible UI checked with **axe** in the GUI tests, and a "server is waking up" banner for free-tier cold starts.
- AI jobs queue politely: when the providers' rate limits are reached, a job waits ("Waiting for AI capacity, about N s") instead of failing, until a deadline.

---

## Diagram types

| Stage | Diagram | Shows | Drawn from |
|-------|---------|-------|------------|
| Analysis: functional | **Use Case** | Actors and what they can do in the system | Actors, processes, interactions |
| Analysis: dynamic | **Sequence** | Who talks to whom, in order | Actors, entities, processes, interactions |
| Analysis: dynamic | **State** | States of the main object and the events that change them | Processes |
| Analysis: dynamic | **Activity** | Process flow with decisions | Processes |
| Analysis: object | **Class** | Entities, their attributes and relationships | Entities, relationships |
| Analysis: extra | **Data Flow (DFD)** | Processes, data flows, data stores and external entities | Actors, processes, data flows |
| Analysis: extra | **Component (from requirements)** | System parts and their interfaces | Processes, entities, relationships |
| Design | **Package** | Subsystems by layer | Confirmed subsystem decomposition |
| Design | **Component** | Subsystems with the interfaces they provide and require | Confirmed object design |
| Design | **Deployment** | Nodes and the subsystems that run on them | Confirmed object design |

Diagrams are produced as a validated JSON specification, converted to PlantUML or Graphviz source, and rendered to SVG/PNG/PDF by **Kroki**.

---

## How a project flows

```mermaid
flowchart LR
    A[Requirement text<br/>type · paste · PDF/DOCX · live meeting] --> B[AI split into<br/>requirement statements]
    B --> C[Quality check<br/>ambiguous · incomplete · conflict]
    C --> D{Team reviews<br/>and confirms}
    D --> E[AI extracts<br/>building blocks]
    E --> F[Analysis diagrams<br/>+ use case descriptions]
    D --> G[Design<br/>goals → decomposition → object design]
    G --> H[Package · Component · Deployment]
    D --> I[Test design · cases · runs]
    F --> J[Hand over<br/>report · ZIP · coverage]
    H --> J
    I --> J
```

In the app these are the five numbered steps in the project sidebar: **1 Requirements → 2 Analysis → 3 Design → 4 Test cases → 5 Hand over**. A step stays locked until what it depends on is confirmed.

---

## Architecture

```mermaid
flowchart LR
    U[Browser<br/>React SPA] -- HTTPS + Supabase JWT --> API[Backend API<br/>FastAPI]
    EXT[Chrome extension<br/>Meeting Capture] -. audio chunks via SDDG tab .-> U
    U -- sign-in --> SA[(Supabase Auth)]
    API -- SQL, encrypted content --> DB[(Supabase PostgreSQL<br/>+ Storage)]
    API -- X-Internal-Key<br/>X-LLM-Provider --> AI[AI Extraction Service<br/>FastAPI + LangGraph]
    API -- render source --> K[Kroki<br/>PlantUML / Graphviz]
    AI -- LLM calls --> G[Groq<br/>gpt-oss-120b]
    AI -- fallback --> GM[Google Gemini]
    AI -- speech-to-text --> W[Groq Whisper]
    AI --> K
```

The system has three services and one extension:

| Part | Folder | Role |
|------|--------|------|
| **Web app** | `apps/web` | React 19 + TypeScript single-page app. Talks only to the backend API through a typed client generated from the OpenAPI contract. Has a full **mock mode** (MSW) that runs without any backend. |
| **Backend API** | `apps/api` | FastAPI service with business logic, roles and permissions, jobs, encryption, the database, exports and reports. The only service the browser calls. |
| **AI Extraction Service** | `services/ai-extraction` | Internal FastAPI service, protected by a shared `INTERNAL_API_KEY`. Hosts the LangGraph extraction pipeline, the diagram generators, quality checks, design drafts, test generation and speech-to-text. |
| **Kroki** | `infra/kroki-compose.yml` | Renders PlantUML and Graphviz source to images. A hosted instance is used by default. |
| **Meeting Capture** | `extension` | Chrome/Edge MV3 extension that captures a Google Meet tab and the microphone for live requirement capture. |

### The AI pipeline
- **Extraction** is a **LangGraph** graph built from only the nodes a diagram needs: `split → actors, entities, processes` (in parallel) `→ dataflows, interactions → relationships → merge`. A Use Case run does not pay for data flows or relationships.
- Every model output is a **Pydantic schema** (structured output), validated and repaired before it is used.
- The **LLM gateway** (`app/llm`) treats providers as data. It enforces per-provider rate limits (requests and tokens per minute and per day, concurrency, per-request size) before a call is made, so calls are throttled instead of hitting 429s. It fails over to the next provider when one is down or too slow, and returns per-call metadata (never content) in an `X-LLM-Usage` header that the backend stores in `llm_calls`.
- **Providers**: **Groq `openai/gpt-oss-120b`** first, with **Google Gemini** as fallback. Up to five Groq keys can share the load. The backend pins one provider per job so a job never mixes models. Only free-tier provider plans are used.
- **Evaluations** (`services/ai-extraction/evals`) score extraction against a golden set of labelled documents, including prompt-injection cases.

---

## Tech stack

| Layer | Technologies |
|-------|--------------|
| Frontend | React 19, TypeScript 5.9, Vite 8, React Router 8, TanStack Query 5, Tailwind CSS 4, Radix UI, lucide-react, openapi-fetch / openapi-typescript, react-zoom-pan-pinch, Supabase JS |
| Backend API | Python 3.12, FastAPI, Uvicorn, psycopg 3 (connection pool), httpx, cryptography (Fernet), pypdf, python-docx |
| AI service | FastAPI, LangChain, LangGraph, langchain-groq, langchain-google-genai, Pydantic v2, pydantic-settings, tenacity |
| AI models | Groq `openai/gpt-oss-120b`, Google Gemini (fallback), Groq `whisper-large-v3-turbo` (speech-to-text) |
| Rendering | Kroki (PlantUML, Graphviz) |
| Data and auth | Supabase PostgreSQL, Supabase Storage, Supabase Auth |
| Testing | Vitest, Testing Library, MSW, Playwright (+ axe-core), Stryker (mutation), pytest, Locust |
| Hosting | Vercel (web), Render (API, AI service via Docker, Kroki), Supabase |
| CI | GitHub Actions |

---

## Repository structure

```
SDDG/
├── apps/
│   ├── web/                    # React + TypeScript frontend
│   │   ├── src/
│   │   │   ├── api/            # OpenAPI contract, generated types, typed client, React Query hooks
│   │   │   ├── features/       # one folder per feature: input, review, generate, viewer, design, tests,
│   │   │   │                   # reporting, search, backlog, members, invitations, comments, admin, auth, …
│   │   │   ├── routes/         # router, layouts, auth guard
│   │   │   ├── components/     # shared UI components
│   │   │   ├── mocks/          # MSW mock API and in-browser database (mock mode, tests)
│   │   │   └── lib/            # helpers (theme, env, SVG sanitising, toasts, …)
│   │   └── e2e/                # Playwright GUI tests
│   └── api/                    # FastAPI backend
│       ├── main.py             # app, CORS, error recording, router registration
│       ├── routers/            # HTTP routes by feature (23 routers, ~106 endpoints)
│       ├── core/               # business logic, DB access, AI client, encryption, reports, styling, …
│       ├── schemas/            # request/response models
│       ├── schema.sql          # base database schema
│       ├── migrations/         # numbered SQL migrations
│       └── tests_*.py          # API integration tests (run against PostgreSQL)
├── services/
│   └── ai-extraction/          # FastAPI AI service
│       ├── app/
│       │   ├── graph/          # LangGraph extraction pipeline
│       │   ├── llm/            # provider specs, rate limiter, gateway
│       │   ├── usecase/ class_diagram/ sequence/ activity/ state/ dfd/ component/   # one generator per diagram type
│       │   ├── design/         # design goals, decomposition, object design
│       │   ├── testgen/        # test design and black-box derivation
│       │   ├── rendering/      # spec → PlantUML / Graphviz, Kroki engines
│       │   └── routers/        # HTTP routes
│       ├── evals/              # golden-set evaluation of extraction quality
│       ├── tests/              # pytest suite
│       └── Dockerfile
├── extension/                  # SDDG Meeting Capture (Chrome / Edge, Manifest V3)
├── infra/kroki-compose.yml     # local Kroki (core + mermaid) with Docker Compose
├── tests/
│   ├── system/                 # black-box API system tests
│   └── nonfunctional/          # load test (Locust) and AI queueing test
├── docs/                       # requirements, backlog, technology stack, elicitation, concept poster
├── start-local.cmd / .ps1      # one-click local launcher for Windows
├── start-local-db.py           # database check / setup / migrate helper used by the launcher
└── .github/workflows/          # Tests, GUI tests, Eval
```

---

## Getting started

### Prerequisites
- **Node.js 22** and npm
- **Python 3.12**
- A **PostgreSQL 16** database: a Supabase project (recommended, use a **test** project, never the live one) or a local PostgreSQL
- At least one LLM key: **Groq** ([console.groq.com](https://console.groq.com)) and/or **Google AI Studio** ([aistudio.google.com](https://aistudio.google.com)). Both have free tiers.
- Kroki: the hosted instance `https://sddg-kroki.onrender.com` works out of the box, or run it locally with Docker

### Option A: frontend only, in mock mode (no backend needed)
The web app ships with a complete mock API (MSW) and mock sign-in, which is enough to click through every screen.

```bash
cd apps/web
npm install
cp .env.example .env.local      # leave the Supabase values empty
# set VITE_USE_MOCKS=true in .env.local
npm run dev                     # http://localhost:5173, sign in with any email
```

### Option B: the full stack on Windows (one click)
```bat
start-local.cmd
```
- **First run:** creates `apps\api\.env`, `services\ai-extraction\.env` and `apps\web\.env.local` with fresh secrets (a shared `INTERNAL_API_KEY` and a Fernet `DATA_ENCRYPTION_KEY`), opens them in Notepad and stops. Fill in `DATABASE_URL` and an LLM key.
- **Next runs:** checks the settings, installs dependencies when they change, checks the database (and can set up an empty one or apply missing migrations), wakes the hosted Kroki, and starts the AI service (port **8001**), the API (port **8000**) and the web app (port **5173**) in three windows.
- `start-local.cmd -Reinstall` forces a fresh dependency install. Close the three windows to stop.

With `DEV_AUTH_BYPASS=true` in the API and empty Supabase values in the web app, you can sign in with any email (mock login).

### Option C: the full stack by hand (any OS)

**1. Database.** Load the schema, then every migration in number order. On plain PostgreSQL, add stand-ins for the Supabase `auth` and `storage` schemas first (`python start-local-db.py setup` does all of this).

```bash
export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
python start-local-db.py setup      # or: check | migrate
```

**2. AI service** (port 8001)
```bash
cd services/ai-extraction
python -m venv .venv && source .venv/bin/activate     # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env    # set INTERNAL_API_KEY, GROQ_API_KEY and/or GOOGLE_API_KEY, KROKI_BASE_URL
uvicorn app.main:app --host 127.0.0.1 --port 8001 --reload
```

**3. Backend API** (port 8000)
```bash
cd apps/api
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env    # set DATABASE_URL, DATA_ENCRYPTION_KEY, the same INTERNAL_API_KEY,
                        # AI_SERVICE_URL=http://127.0.0.1:8001/api/v1, KROKI_URL, and auth (see below)
uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

**4. Web app** (port 5173)
```bash
cd apps/web
npm install
cp .env.example .env.local    # VITE_API_URL=http://localhost:8000/api/v1, VITE_USE_MOCKS=false
npm run dev
```

**5. Kroki (optional, local)**
```bash
docker compose -f infra/kroki-compose.yml up -d    # serves on http://localhost:8080
```

Generate the two secrets with:
```bash
python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"   # DATA_ENCRYPTION_KEY
python -c "import secrets; print(secrets.token_urlsafe(32))"                               # INTERNAL_API_KEY
```

---

## Configuration

Each part has a `.env.example` with every setting documented. The most important ones:

### Backend API — `apps/api/.env`
| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | PostgreSQL connection string (Supabase session pooler or local) |
| `DATA_ENCRYPTION_KEY` | Fernet key that encrypts requirement text, extracted items, diagrams and comments at rest. **Losing it makes stored content unreadable.** |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | Real Supabase authentication |
| `DEV_AUTH_BYPASS` | `true` = mock sign-in for local development only. The API refuses to start if it is `true` while `SUPABASE_URL` is set. |
| `AI_SERVICE_URL`, `INTERNAL_API_KEY` | Where the AI service is, and the shared secret it requires |
| `AI_POLICY_VERSION` | Version of the AI-processing policy. Changing it asks every user for consent again. |
| `KROKI_URL` | Kroki base URL |
| `CORS_ORIGINS` | Allowed web origins (comma separated) |
| `LLM_JOB_DEADLINE_SECONDS`, `LLM_FAILOVER_WAIT_SECONDS` | How long a job may wait for AI capacity, and when to prefer the next provider |

### AI service — `services/ai-extraction/.env`
| Variable | Purpose |
|----------|---------|
| `INTERNAL_API_KEY` | Required. Without it, every endpoint except `/health` answers 503. |
| `GROQ_API_KEY` (+ optional `GROQ_API_KEY_2` … `_5`) | Groq keys. Extra keys from separate accounts take turns. |
| `GOOGLE_API_KEY` | Gemini key |
| `LLM_PROVIDER`, `LLM_PROVIDERS` | Preferred provider and the fallback order (for example `groq,gemini`) |
| `GROQ_MODEL`, `GEMINI_MODEL` | Model names |
| `GROQ_RPM/TPM/RPD/TPD`, `GEMINI_*` | Working rate limits, about 80 % of the provider's documented free-tier limits |
| `KROKI_BASE_URL`, `KROKI_ENGINE` | Rendering |
| `GROQ_TRANSCRIBE_MODEL`, `TRANSCRIBE_RPM` | Speech-to-text for live meeting capture |

### Web app — `apps/web/.env.local`
| Variable | Purpose |
|----------|---------|
| `VITE_API_URL` | Backend API base URL |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Supabase project. Leave empty for mock login. |
| `VITE_USE_MOCKS` | `true` = serve the API from MSW in the browser |
| `VITE_MOCK_COLD_START` | `true` = demo the "server is starting" banner in mock mode |

---

## Database

- **PostgreSQL** (Supabase in production). The base schema is `apps/api/schema.sql`, followed by numbered migrations in `apps/api/migrations/`, applied in order.
- Main tables: `users`, `projects`, `project_members`, `invitations`, `consents`, `documents`, `statements`, `flags`, `items`, `diagrams`, `jobs`, `design_sections`, `use_case_flows`, `stories`, `test_criteria`, `test_conditions`, `test_designs`, `test_flows`, `test_cases`, `test_runs`, `test_results`, `comments`, `notifications`, `activity_log`, `errors`, `llm_calls`.
- Uploaded files are kept in **Supabase Storage**. User content is **encrypted before it is written** to the database.
- `start-local-db.py check | setup | migrate` reports the database state (`empty`, `needs-migrations`, `ready`, `unreachable`), prepares an empty database, or applies missing migrations. Use it only on a test database.

---

## Testing

The project is tested at every level, and none of the automated suites call a real AI provider, Kroki or Supabase: they use fakes and a mock API.

| Suite | Where | Tools | Run with |
|-------|-------|-------|----------|
| Web unit and component tests (87 files, 760+ tests) | `apps/web/src/**/*.test.ts(x)` | Vitest, Testing Library, MSW | `cd apps/web && npm test` (coverage: `npm run coverage`) |
| Web type check and build | `apps/web` | TypeScript, Vite | `npm run typecheck`, `npm run build` |
| GUI / end-to-end tests | `apps/web/e2e` | Playwright on Chromium and Firefox, axe-core for accessibility | `npm run e2e` |
| Mutation testing | `apps/web` | Stryker | `npm run mutation` |
| AI service tests (420+ tests) | `services/ai-extraction/tests` | pytest | `cd services/ai-extraction && python -m pytest -q` |
| API integration tests (40+ files) | `apps/api/tests_*.py` | Python, real PostgreSQL | `cd apps/api && for t in tests_*.py; do python "$t"; done` |
| System (black-box) tests | `tests/system` | pytest + HTTP against a running API | see `tests/nonfunctional/load/README.md` |
| Load test | `tests/nonfunctional/load` | Locust | `locust -f tests/nonfunctional/load/locustfile.py` |
| AI queueing test | `tests/nonfunctional/ai_queue` | pytest | `python -m pytest tests/nonfunctional/ai_queue` |
| Extraction quality eval | `services/ai-extraction/evals` | real LLM, golden set | `python -m evals.run --provider groq --docs all --repeat 3` |

The API tests need a database prepared as described in [Database](#database), plus `DATA_ENCRYPTION_KEY`, `INTERNAL_API_KEY=ci` and `DEV_AUTH_BYPASS=true`.

---

## Continuous integration

GitHub Actions (`.github/workflows`):

| Workflow | Trigger | What it does |
|----------|---------|--------------|
| **Tests** (`tests.yml`) | every push to `main` and every pull request | **web**: install, type check, unit tests, build · **ai-service**: pytest · **api**: starts a PostgreSQL 16 service, loads the schema and all migrations, runs every `tests_*.py` |
| **GUI tests** (`e2e.yml`) | every push to `main` and every pull request | Builds the web app in mock mode and runs Playwright on Chromium and Firefox; uploads the HTML report |
| **Eval** (`eval.yml`) | manual or nightly (02:47 IST) | Runs the real-LLM extraction evaluation with repository secrets and uploads `eval-report.json`. It is not part of CI because it costs provider quota. |

Vercel also builds a preview deployment for every pull request.

---

## Deployment

| Component | Host | Notes |
|-----------|------|-------|
| Web app | **Vercel** | `apps/web`, SPA rewrites in `vercel.json`. Production: https://sddg-eight.vercel.app |
| Backend API | **Render** | `uvicorn main:app` from `apps/api` |
| AI Extraction Service | **Render** (Docker) | Built from `services/ai-extraction/Dockerfile` (Python 3.12-slim) |
| Kroki | **Render** | https://sddg-kroki.onrender.com |
| Database, file storage, auth | **Supabase** | PostgreSQL, Storage, Auth |

The services run on free tiers, so the first request after a period of inactivity can take up to a minute while a service wakes up. The web app shows a "server is waking up" banner and retries automatically.

---

## API overview

The backend API is served under `/api/v1`. Interactive OpenAPI documentation is available at `http://localhost:8000/docs` when running locally. The web app's contract lives in `apps/web/src/api/openapi.draft.yaml` and its types are generated with `npm run gen:api`.

| Area | Main routes |
|------|-------------|
| Projects and inputs | projects (create, list, rename, archive, delete), consent, inputs, documents, `documents/extract-text`, `transcribe` |
| Requirements | statements, flags (`summary`, answer, resolve, reopen, apply-fix), items |
| Diagrams | generate, revise, versions, `layout`, `style`, `validate`, `export?format=png\|svg\|pdf\|source`, project ZIP |
| Analysis and design | `use-cases` (flows), `design/{kind}` (draft-jobs, save, confirm) |
| Tests | `tests/requirements`, `tests/criteria-jobs`, `tests/conditions`, `tests/cases`, `tests/runs` |
| Reporting | `coverage`, `report.html`, traceability (drift) |
| Collaboration | members, invitations, comments, activity, notifications, stories, clients |
| Accounts and admin | `me`, `auth/forgot-password`, `auth/reset-password`, `admin/users`, `admin/usage`, `admin/errors`, `admin/feedback`, `admin/settings` |
| Health | `/health` |

The AI service (internal only, behind `X-Internal-Key`) exposes `extraction/split`, `extraction/extract`, `quality/check` and `quality/rewrite`, `generate` / `render` / `revise` for each diagram type, `design/goals`, `design/decompose`, `design/object-design`, `testgen/*`, `transcribe`, `llm/status` and `health`.

---

## Meeting Capture browser extension

`extension/` contains **SDDG Meeting Capture**, a Manifest V3 extension for Chrome and Edge. During a Google Meet with the client it records the meeting tab (the client) and the microphone (you) separately, cuts the audio at pauses, drops silence, and types each sentence into the open SDDG project's requirement box.

**Install:** open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `extension` folder.

The SDDG page, not the extension, sends each audio piece to the API with the signed-in user's session. The extension therefore holds no passwords or tokens, and the server's checks (Editor role, AI consent) still apply. Audio and transcripts are never stored. See [`extension/README.md`](extension/README.md) for usage details.

---

## Security and privacy

- **Encryption at rest**: requirement text, extracted items, diagrams and comment bodies are encrypted with Fernet (AES-128-CBC + HMAC-SHA256) before they reach the database.
- **Server-side authorisation**: every route checks the user's project role or administrator flag on the server. The browser never queries data tables directly.
- **Internal service**: the AI service answers only requests that carry the shared `INTERNAL_API_KEY`. Provider API keys never leave the server.
- **Consent first**: no requirement text is sent to an AI provider without the user's recorded consent to the current AI policy.
- **Metadata-only logs**: logs, the errors table, `llm_calls` and the activity log hold kinds, IDs and references (such as "R-006"), never document or requirement text.
- **Safe rendering**: SVGs are sanitised before they are shown. Password reset is rate limited, does not reveal whether an account exists, and only redirects to the app's own origins.
- **Development bypass guarded**: mock sign-in cannot be enabled together with real Supabase authentication.

---

## Project documents

| Category | Document | Path |
|----------|----------|------|
| Requirements | Software Requirements Specification | [`docs/Requirements/Software_Requirements_Specification.pdf`](docs/Requirements/Software_Requirements_Specification.pdf) |
| Requirements | Use Cases | [`docs/Requirements/Use_Cases.pdf`](docs/Requirements/Use_Cases.pdf) |
| Requirements | User Stories | [`docs/Requirements/User_Stories.pdf`](docs/Requirements/User_Stories.pdf) |
| Requirements | Requirements Not Implemented | [`docs/Requirements/Requirements_Not_Implemented.pdf`](docs/Requirements/Requirements_Not_Implemented.pdf) |
| Design | Design Diagrams | [`docs/Design/Design_Diagrams.pdf`](docs/Design/Design_Diagrams.pdf) |
| Design | System Design | [`docs/Design/System_Design.pdf`](docs/Design/System_Design.pdf) |
| Design | Object Design | [`docs/Design/Object_Design.pdf`](docs/Design/Object_Design.pdf) |
| Design | Technology Stack and design decisions | [`docs/Design/SDDG Technology Stack.pdf`](docs/Design/SDDG%20Technology%20Stack.pdf) |
| Sprints | Sprint 1 Details | [`docs/Sprints/Sprint_1_Details.pdf`](docs/Sprints/Sprint_1_Details.pdf) |
| Sprints | Sprint 2 Details | [`docs/Sprints/Sprint_2_Details.pdf`](docs/Sprints/Sprint_2_Details.pdf) |
| Sprints | Sprint 3 Details | [`docs/Sprints/Sprint_3_Details.pdf`](docs/Sprints/Sprint_3_Details.pdf) |
| Sprints | Sprint 4 Details | [`docs/Sprints/Sprint_4_Details.pdf`](docs/Sprints/Sprint_4_Details.pdf) |
| Testing | Unit Testing | [`docs/Testing/Unit_Testing.pdf`](docs/Testing/Unit_Testing.pdf) |
| Testing | GUI Testing | [`docs/Testing/GUI_Testing.pdf`](docs/Testing/GUI_Testing.pdf) |
| Testing | Mutation Testing | [`docs/Testing/Mutation_Testing.pdf`](docs/Testing/Mutation_Testing.pdf) |
| Testing | Non-Functional Testing | [`docs/Testing/Non_Functional_Testing.pdf`](docs/Testing/Non_Functional_Testing.pdf) |
| Testing | System Testing | [`docs/Testing/System_Testing.pdf`](docs/Testing/System_Testing.pdf) |
| Research | Stakeholder Elicitation | [`docs/research/Stackholder_Ellicitation.pdf`](docs/research/Stackholder_Ellicitation.pdf) |
| Research | Concept Poster | [`docs/research/Concept_Poster.pdf`](docs/research/Concept_Poster.pdf) |
| Contribution | Group 27 Contribution | [`docs/Contribution/Group27_Contribution.pdf`](docs/Contribution/Group27_Contribution.pdf) |
| Presentation | Group 27 Presentation (PDF) | [`docs/Presentation/SDDG_Group27_Presentation.pdf`](docs/Presentation/SDDG_Group27_Presentation.pdf) |
| Presentation | Group 27 Presentation (PPTX) | [`docs/Presentation/SDDG_Group27_Presentation.pptx`](docs/Presentation/SDDG_Group27_Presentation.pptx) |

----------|------|
| Software Requirements (functional and non-functional) | [`docs/Requirements/Requirements_SDDG.pdf`](docs/Requirements/Requirements_SDDG.pdf) |
| Product Backlog | [`docs/Requirements/SDDG_Product_Backlog.pdf`](docs/Requirements/SDDG_Product_Backlog.pdf) |
| Technology Stack and design decisions | [`docs/Designs/SDDG Technology Stack.pdf`](docs/Designs/SDDG%20Technology%20Stack.pdf) |
| Stakeholder Elicitation | [`docs/research/Stackholder_Ellicitation.pdf`](docs/research/Stackholder_Ellicitation.pdf) |
| Concept Poster | [`docs/research/Concept_Poster.pdf`](docs/research/Concept_Poster.pdf) |

---

## Acknowledgements

Built by Group 27 for **IT314 Software Engineering**, Dhirubhai Ambani University (DAU), Gandhinagar. The project was planned and delivered in sprints, with each feature owned end to end by a member of the team.

Thanks to the open-source projects SDDG stands on: FastAPI, LangChain and LangGraph, React, TanStack Query, Tailwind CSS, Radix UI, Kroki, PlantUML, Graphviz, Playwright, Vitest and MSW. Thanks also to Groq, Google AI Studio, Supabase, Vercel and Render for their free tiers.
