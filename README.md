# 🤖 TriagePilot

**AI-powered GitHub issue triage agent with a human approval gate**  
*Edvinci AI Hackathon 2026 · Problem Statement 4*

> Final verification details: [`FINAL_REPORT.md`](FINAL_REPORT.md)

TriagePilot turns a selected GitHub issue and an optional plain-language request
into a structured triage proposal: summary, severity, suggested labels, duplicate
candidates, and a maintainer reply draft. A person reviews and edits that proposal
before anything is written to GitHub.

---

## 🎯 Target user and task

**Target user:** an individual open-source maintainer, or a hackathon judge acting
as that maintainer, operating one dedicated demo repository.

**Task:** triage one GitHub issue at a time. The agent reads the real issue and
nearby issue titles, produces a proposal, and waits for an explicit human
confirmation before adding labels or posting a comment.

**Scope:** this is deliberately a single-user demo. There are no user accounts,
tenants, roles, database, or background workers. Completed run history and
maintainer reply-tone preferences are persisted in the browser's `localStorage`
(`triagepilot.v1.*`) and can be cleared anytime from **Run History**.

---

## ✅ Problem Statement 4 compliance

| Requirement | How TriagePilot meets it |
|---|---|
| 1. Plain-language request starts the agent | The Agent Workspace starts with an editable default natural-language instruction for the selected issue (`DEFAULT_AGENT_INSTRUCTION`). The user can modify it freely while the selected issue remains the authoritative target. |
| 2. Visible plan and step-by-step progress | Before dispatch, a 6-step execution plan shows each planned step, tool, and purpose as `Planned` (never completed). After completion, `Agent Activity` renders the backend's actual `execution_trace` with UTC timestamps, measured durations (`duration_ms`), tool names, reasons, and honest outcomes. |
| 3. Two real APIs | GitHub REST API reads issues, nearby candidate issues/excerpts, comments, and repo labels, and performs confirmed writes; Gemini Interactions API (`gemini-3.8-flash`) produces structured triage. |
| 4. Human approval | Labels and reply stay editable. A required checkbox gates the exact payload. The backend rejects missing confirmation (`confirmed: true`), validates limits, and blocks exact replay. Duplicate candidates are advisory only and never auto-closed. |
| 5. Safe failure | Primary Gemini failures trigger at most one backup Gemini call on an independent project, then fall back to a clearly labelled deterministic rule-based triage. Failed GitHub duplicate searches explicitly report `unavailable` rather than claiming zero matches. |
| 6. Finished result | Successful writes return real labels, a comment URL, and a visible approval receipt. |
| 7. README | Documents target user, task, 6-step workflow, APIs, primary/backup + fallback, execution trace, human approval, setup, `ALLOWED_ISSUE_NUMBERS` demo protection, timing placeholders, and test-issue evaluation placeholders. |

### Six-step investigation workflow

1. **STEP 1 — Retrieve GitHub issue** (`GitHub REST API`): Retrieve the authoritative issue title, body, labels, comments, and metadata.
2. **STEP 2 — Retrieve related issues** (`GitHub REST API`): Collect nearby issues and bounded description excerpts for potential duplicate detection, returning explicit `completed` / `partial` / `unavailable` status.
3. **STEP 3 — AI investigation** (`Gemini Interactions API`): Assess severity, summarize findings, suggest labels, identify potential duplicates, and draft a maintainer response.
4. **STEP 4 — Provider recovery if needed** (`Independent backup Gemini provider`): Retry the AI task once following a recoverable primary provider failure (recorded in `execution_trace` only if actually invoked).
5. **STEP 5 — Validate the result** (`Backend structured-response validation`): Ensure the result matches `TRIAGE_SCHEMA` and approval limits, filter already-applied labels, and drop self-referential duplicates.
6. **STEP 6 — Prepare the proposal** (`Proposal builder`): Present the editable result and verification notes for human review before any GitHub write.

---

## 🧠 AI usage and human control

- **Model:** Gemini `gemini-3.8-flash` through the Google GenAI Interactions API,
  pinned to `google-genai==3.9.0`.
- **Input:** the selected issue title/body plus up to 15 nearby issue titles for
  duplicate context, and the optional operator instruction.
- **Output:** one structured JSON object validated against a schema before it
  reaches the UI.
- **Fallback:** if Gemini is not configured, fails after bounded retries, or
  returns unusable output, a deterministic keyword/token-overlap triage runs.
  The UI labels this explicitly as **Rule fallback** and does not claim it came
  from Gemini.
- **Human control:** Gemini never writes to GitHub. Only `POST /api/approve`, with
  `confirmed: true` and a valid payload, can write. There is no close-duplicate or
  auto-merge endpoint.

### Gemini retry behaviour

Transient errors (HTTP 408, 429, 5xx, transport timeouts) are retried up to three
times with 2s, 4s, and 8s delays. Non-transient Gemini/SDK failures immediately use
the labelled deterministic fallback. Unexpected programming errors are not
swallowed.

---

## ⏱️ Manual versus agent time

**No manual timing measurement has been claimed or invented in this repository.**
The UI does show the real wall-clock duration of each triage request, measured
from the browser dispatch to the backend response. That is agent time only.

Before submission, complete these measurements and record the actual values:

| Measurement | Status | How to measure |
|---|---|---|
| Manual triage baseline | **Still needed** | Use a stopwatch for five realistic issues: read the issue, choose labels, check likely duplicates, and write a reply. Record each time and use the median. |
| TriagePilot request duration | **Available in the UI** | Run five triages in the Agent Workspace. Read the duration shown on each result and in Run History; use the median. |
| Total human review time with TriagePilot | **Still needed** | Start the stopwatch when the proposal appears, stop when the reviewer finishes editing and confirms or rejects it. Use the median of five runs. |

Do not publish a speed-up percentage until those three measurements exist.

### Live 6-Issue Time Study (Placeholder — Fill After Running Timed Issues)

> **Placeholder only:** No timing measurements have been entered below yet. Record stopwatch values from 6 realistic issues before final submission.

| Issue # | Manual Baseline (s) | TriagePilot Agent Duration (s) | Total Human Review + Agent Time (s) | Notes / AI Source |
|---|---|---|---|---|
| `#1` | _TBD_ | _TBD (from UI)_ | _TBD_ | _TBD_ |
| `#2` | _TBD_ | _TBD (from UI)_ | _TBD_ | _TBD_ |
| `#3` | _TBD_ | _TBD (from UI)_ | _TBD_ | _TBD_ |
| `#4` | _TBD_ | _TBD (from UI)_ | _TBD_ | _TBD_ |
| `#5` | _TBD_ | _TBD (from UI)_ | _TBD_ | _TBD_ |
| `#6` | _TBD_ | _TBD (from UI)_ | _TBD_ | _TBD_ |
| **Median** | _TBD_ | _TBD_ | _TBD_ | — |

### Multi-issue evaluation template (5–10 test issues — measurements pending)

> **Evaluation placeholder:** No accuracy percentage or aggregate score is claimed until these 5–10 test runs are completed and verified by a human reviewer.

| Issue # | Expected Severity | Agent Severity | Duplicate Status (`completed`/`unavailable`) | Net-New Labels Accurate? | Reply Quality Notes |
|---|---|---|---|---|---|
| `#1` | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| `#2` | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| `#3` | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| `#4` | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| `#5` | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| `#6` | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |

---

## 🚀 Features

### Six existing Agent Control Center views

1. **Overview** — agent state, live queue, session metrics, severity mix.
2. **Issue Queue** — live open issues, search, label filters, manual issue lookup,
   and a clearly labelled demo fallback when the feed is unavailable.
3. **Agent Workspace** — plain-language instruction, real triage result, editable
   labels/reply, duplicate evidence, and source truth.
4. **Agent Activity** — honest request timeline with no simulated progress.
5. **Approval Center** — editable final payload, required confirmation checkbox,
   partial-write warnings, and approval receipts.
6. **Run History** — session-only history and analytics computed from completed
   runs.

### Safety properties

- Server-side issue allowlist for the dedicated sandbox repository.
- Fixed `GITHUB_REPO`; clients cannot choose a different repository.
- In-memory rate limits for triage and approval endpoints.
- Request body size limit before validation.
- Trusted Host and Origin checks.
- Explicit CORS allowlist; wildcard CORS is rejected.
- API docs disabled when `APP_ENV=production`.
- Exact configured-secret redaction in logs and error responses.
- Approval replay protection for the exact same successful payload.
- No secrets in the frontend; the production bundle is tested for credential
  patterns.

---

## 🏗️ Architecture

```
React + Vite frontend
  ├─ six-view Agent Control Center
  ├─ browser-session run history
  └─ /api proxy in development

FastAPI backend (single-user demo)
  ├─ /api/health     sanitized status
  ├─ /api/issues     GitHub read
  ├─ /api/triage     Gemini call + deterministic fallback
  └─ /api/approve    confirmed GitHub labels/comment write

External services
  ├─ GitHub REST API (read + approved write)
  └─ Gemini Interactions API (structured triage)
```

---

## 📖 Quick Start

### Prerequisites

- Python 3.11+ (FastAPI 0.168 requires 3.11+)
- Node.js 18+
- A GitHub fine-grained token with issue read/write access to one sandbox repo
- A Gemini API key

### Backend

```bash
cd backend
python -m venv .venv
source .venv/bin/activate        # macOS/Linux
# or .venv\Scripts\activate      # Windows

pip install -r requirements.txt

# Create the env file only if it does not already exist.
# Never overwrite an existing backend/.env.
test -f .env || cp .env.example .env
chmod 600 .env

# Edit .env with your own credentials.
```

Required backend variables:

```dotenv
GITHUB_REPO=your-org/your-sandbox-repo
GITHUB_TOKEN=your-fine-grained-token
GEMINI_API_KEY=your-gemini-key
```

Optional dual-provider failover: set `GEMINI_BACKUP_API_KEY` to a key from a
different Google Cloud project. TriagePilot always calls the primary first and
tries the backup exactly once after a recoverable failure (quota/rate limit,
temporary unavailability, timeout, or rejected credential). If both providers
fail, the deterministic rule-based fallback is used and labelled as such.

Run the backend:

```bash
python -m uvicorn main:app --reload --port 8000
```

### Frontend

```bash
cd frontend
npm install
npm run dev
```

Open <http://localhost:5173>. The Vite dev server proxies `/api` to
`http://localhost:8000`.

Production build:

```bash
cd frontend
npm run build
```

---

## 🔐 Configuration and public-demo protection

### Core variables

| Variable | Required | Description |
|---|---|---|
| `GITHUB_REPO` | ✅ | Fixed server-side repository in `owner/repo` form. |
| `GITHUB_TOKEN` | ✅ | Server-only fine-grained token. Never expose it to the frontend. |
| `GEMINI_API_KEY` | ✅ | Server-only Gemini key for the primary project. |
| `GEMINI_MODEL` | Optional | Primary Gemini model. Defaults to `gemini-3.8-flash`. |
| `GEMINI_BACKUP_API_KEY` | Optional | Server-only key from a **different** Google Cloud project. Enables one backup attempt after a recoverable primary failure. |
| `GEMINI_BACKUP_MODEL` | Optional | Backup Gemini model. Defaults to the primary model when unset. |
| `GEMINI_TIMEOUT_SECONDS` | Optional | Gemini request timeout in seconds (5–180, default `60`). |
| `APP_ENV` | Recommended | Set to `production` for deployment. Disables `/docs`, `/redoc`, and `/openapi.json`. |
| `ALLOWED_HOSTS` | Deployment | Comma-separated hostnames, no scheme or port. Defaults keep `localhost`, `127.0.0.1`, and the test host working; `RENDER_EXTERNAL_HOSTNAME` is also automatically accepted when set on Render. |
| `ALLOWED_ORIGINS` | Deployment | Comma-separated exact origins, e.g. `https://triagepilot-sandbox.vercel.app`. Wildcards are ignored. Same-origin requests are accepted automatically. |
| `ALLOWED_ISSUE_NUMBERS` | **Required for public demo** | Comma-separated issue numbers/ranges for the sandbox, e.g. `1,2,3`. Enforced server-side on listing, triage, and approval so unrelated repository issues cannot be modified. |
| `RATE_LIMIT_TRIAGE_PER_MINUTE` | Optional | Per-client triage limit. Default `20`. |
| `RATE_LIMIT_APPROVE_PER_MINUTE` | Optional | Per-client approval limit. Default `6`. |
| `MAX_REQUEST_BYTES` | Optional | Request body cap. Default `65536`; allowed range `4096`–`1048576`. |
| `ALLOW_FORCE_FALLBACK` | Local only | Enables the `X-Force-Fallback: 1` debug header. Leave unset/false in deployment. |
| `DISABLE_DOCS` | Optional | Set `true` to disable API docs independently of `APP_ENV`. |

### Recommended deployment values

```dotenv
APP_ENV=production
ALLOWED_HOSTS=triagepilot.example.com
ALLOWED_ORIGINS=https://triagepilot.example.com
ALLOWED_ISSUE_NUMBERS=2,3
RATE_LIMIT_TRIAGE_PER_MINUTE=10
RATE_LIMIT_APPROVE_PER_MINUTE=5
```

Do not add `VITE_*` variables for credentials. The frontend never receives a
GitHub or Gemini secret; all privileged calls go through FastAPI.

### Health response

`GET /api/health` exposes only `status`, `service`, and a validated repository
name. It does not expose tokens, API keys, raw environment contents, or exception
details.

### Forced fallback

The `X-Force-Fallback: 1` header is accepted only when
`ALLOW_FORCE_FALLBACK=true`. It exists for local deterministic testing and is not
part of the normal demo flow.

---

## 🧰 API endpoints

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/health` | GET | Sanitized health check |
| `/api/issues` | GET | List open issues from the fixed repository |
| `/api/triage` | POST | Gemini structured triage plus labelled fallback |
| `/api/approve` | POST | Confirmed GitHub label/comment write |
| `/docs` | GET | Local development only; disabled in production |

### Triage request

```json
{
  "issue_number": 2,
  "instruction": "Triage this issue and draft a concise maintainer reply."
}
```

`instruction` is optional and capped at 2,000 characters. `issue_number` must be a
positive integer. The selected GitHub issue is always the target.

### Triage response

```json
{
  "summary": "AI analysis summary...",
  "severity": "low|medium|high|critical",
  "labels": ["bug", "enhancement"],
  "duplicate_candidates": [
    {
      "number": 12,
      "title": "Duplicate issue title",
      "reason": "Shared keywords: bug, feature"
    }
  ],
  "reply_draft": "Draft response text...",
  "fallback_used": false,
  "issue_number": 3,
  "duplicate_search": {
    "status": "completed",
    "message": "Checked 2 nearby issue(s) from GitHub.",
    "candidates_checked": 2
  },
  "execution_trace": [
    {
      "step_id": "retrieve_issue",
      "tool_name": "GitHub REST API",
      "action": "Retrieve GitHub issue #3",
      "reason": "Retrieve the authoritative issue title, body, labels, and metadata.",
      "status": "completed",
      "started_at": "2026-12-13T14:00:00+00:00",
      "completed_at": "2026-12-13T14:00:00.210000+00:00",
      "duration_ms": 210,
      "safe_result_summary": "Retrieved issue #3 (1 existing label(s)).",
      "safe_error_category": null
    }
  ]
}
```

When the fallback is used, `fallback_used` is `true` and `fallback_reason` reflects the actual cause (`gemini_unavailable`, `gemini_quota_exhausted`, `gemini_not_configured`, `gemini_all_providers_failed`, or `forced_for_testing`). When GitHub cannot list nearby issues, `duplicate_search.status` is `unavailable` with `"Duplicate checking could not be completed because GitHub was unavailable."` so a failed search is never misreported as zero matches.

### Approval request

The frontend sends this exact shape only after the reviewer confirms the write:

```json
{
  "issue_number": 3,
  "labels": ["bug", "needs-triage"],
  "reply_draft": "Thanks for the report...",
  "confirmed": true
}
```

Limits: at most 10 labels, each at most 50 characters; reply draft at most 5,000
characters; at least one label or reply must be present. The response reports the
labels applied, whether a comment was posted, and its URL. If GitHub accepts labels
but rejects the comment, the API returns an error that explicitly says the labels
were applied.

---

## 🧪 Testing

### Backend

```bash
cd backend
.venv/bin/python -m pytest -q
```

The suite mocks every GitHub and Gemini call. It covers validation, confirmation
gating, replay rejection, rate limits, host/origin checks, secret redaction,
Gemini fallback, and partial GitHub write failures.

### Frontend

```bash
cd frontend
npm run build
npm test
```

Build first so the bundle security test has a real `dist/` to scan. The frontend
suite covers the live queue, instruction forwarding, approval gating, approval
failures, truthful activity states, demo fallback disclosure, and a scan of the
production bundle for credential names/patterns.

### Dependency audit notes

The final installed backend environment was checked against the OSV advisory
database: all 45 installed packages returned no known advisories. The audit
identified advisories in the original Starlette and python-dotenv pins, so the
backend now uses the mutually compatible patched set `fastapi 0.168.0`,
`starlette 1.10.0`, and `python-dotenv 1.2.4`. `pip check` reports no broken
requirements. `google-genai` remains intentionally pinned to the verified `3.9.0`
Interactions API version. The frontend production dependencies also report zero
known advisories from `npm audit`.

---

## ⚠️ Known limitations and remaining risks

- Run history and rate-limit state are in memory. A backend restart clears rate
  limits and approval replay protection.
- Rate limiting is per client IP as seen by FastAPI. Behind a reverse proxy, all
  users may appear as one IP unless the proxy is configured carefully.
- The demo is single-user. It has no accounts, roles, or persistent audit log.
- `ALLOWED_ISSUE_NUMBERS` must be configured for a public deployment if the
  sandbox repository contains other issues that must not be changed.
- Manual triage timings and total human review timings are still to be measured;
  no speed-up claim is made yet.
- A successful GitHub response is trusted as the write receipt. The app does not
  reconcile eventually consistent GitHub state after a partial failure.
- `requirements.txt` pins the direct dependencies but is not a full lockfile; a
  fresh install can resolve newer transitive versions. Re-run the OSV audit after
  dependency changes.

---

## 📝 License

MIT License. See the repository for details.

---

Built for the **Edvinci AI Hackathon 2026**, Problem Statement 4.
