# Document analyzer

A small, stateless Python service that turns the text of a requirements document into a plan
using the [DocuMind SDK](https://pypi.org/project/documind/) 0.2.2.

## What DocuMind actually does

DocuMind 0.2.2 is a **document generation** SDK. It has no parse, OCR or extraction API. The
service therefore uses it as a generator: it sends a versioned brief containing the cleaned
document text and asks for one Markdown document containing exactly one fenced JSON plan.
DocuMind wraps that answer in a publication document (front matter, headings, a closing rule),
so the service reads the one fenced JSON *object* in it and ignores everything around it, then
validates the object and deletes the generated files.

The SDK runs a multi-agent pipeline internally and may make several provider calls. The
"one request" guarantee is about TaskMan → this service → one `generate` invocation, not about
the number of provider calls (see below).

## Local development

```bash
cd services/document-analyzer
cp .env.example .env          # fill in the service token
uv sync
uv run --env-file .env uvicorn app.main:app --reload --port 8000
```

`--env-file .env` is required: the service reads environment variables, it does not parse `.env`
itself. In Docker or Render, set the same variables in the service settings instead. Uvicorn's
`--reload` watches Python files, not `.env`; restart the service after changing it.

`--env-file` fills in variables that are not already set; it never overrides one that is. Some
shells export a `PORT` of their own (MSYS2/Git Bash export `PORT=0`), which would otherwise shadow
the `PORT=8000` in `.env`. An unusable `PORT` falls back to the default, so this does not stop the
service, but if you need a specific port set it explicitly:

```bash
PORT=8000 pnpm dev:analyzer
```

If `uv` reports that `.venv` is not a valid Python environment (for example after an interrupted
`uv sync`), delete the generated directory and sync again:

```bash
rm -rf .venv            # PowerShell: Remove-Item -Recurse -Force .venv
uv sync
```

Health check:

```bash
curl http://127.0.0.1:8000/healthz
```

The API server points at it with:

```env
DOCUMENT_ANALYZER_MODE=documind
DOCUMENT_ANALYZER_URL=http://127.0.0.1:8000
DOCUMENT_ANALYZER_TOKEN=<same token>
```

`documind` is the default mode. Every plan runs on the provider of the workspace that uploaded the
document (BYOK): the API sends that workspace's endpoint, model and key in the request's `llm` block,
and this service hands it to the SDK. **This service holds no provider credentials of its own** —
there are no `DOCUMIND_LLM_*` variables to set — so the block is required and a request without one is
refused. Set `DOCUMENT_ANALYZER_MODE=ai` on the API to use the v1 single-call workspace-provider path
instead, which is what a deployment with no analyzer needs.

## API

`POST /v1/plans:analyze` — `Authorization: Bearer <DOCUMENT_ANALYZER_TOKEN>`

```json
{
  "contractVersion": 1,
  "requestId": "0f0b2f7c-1a11-4c0e-9a0e-9f1c2f7e6f4a",
  "document": { "fileName": "requirements.pdf", "mimeType": "application/pdf", "text": "..." },
  "options": {
    "projectName": "", "projectKey": "", "sprintLengthWeeks": 2,
    "startDate": "2026-11-02", "teamSize": 5, "extraInstructions": "",
    "language": "en", "existingProject": false
  },
  "llm": {
    "model": "qwen-plus",
    "apiKey": "sk-workspace",
    "baseUrl": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"
  }
}
```

The `llm` block is the BYOK provider of the workspace that queued the plan (HTTPS only; no userinfo,
query or fragment). It is **required**: it carries the only provider credentials involved, so a plan
cannot run without it and the request is refused with 422 if it is missing.

It returns `{ contractVersion, requestId, plan, analyzer, warnings }`. Errors are
`{ requestId, code, message }` with `ANALYZER_UNAUTHORIZED`, `ANALYZER_INVALID_REQUEST`,
`ANALYZER_BODY_TOO_LARGE`, `ANALYZER_INVALID_OUTPUT`, `ANALYZER_PROVIDER_ERROR`,
`ANALYZER_RATE_LIMITED`, `ANALYZER_TIMEOUT`, `ANALYZER_UNAVAILABLE` or
`ANALYZER_NOT_CONFIGURED`.

`ANALYZER_PROVIDER_ERROR` means the workspace's own model refused the call (used-up free
allowance, no balance, rate limit, bad key, unknown model or an unreachable endpoint). DocuMind
swallows agent failures and renders a document with no plan block, so the analyzer records every
failed model call and reports the refusal instead of the misleading "must contain one fenced JSON
block". The provider's own message is never echoed.

`GET /healthz` is unauthenticated and returns only the status and SDK version.

## Rules engine (no AI)

`POST /v1/plans:extract` builds a plan from the document text with fixed rules: no model, no network and
no provider key. It has the same bearer token, request-id header, size limits, concurrency slot, timeout
and error envelope as `plans:analyze`. The request is `plans:analyze` without the `llm` block (a request
that carries one is refused, because the contract is strict). It carries **either** one `document` **or**
`documents`: 1 to 10 documents of different formats (a deck as Markdown, a spec from a PDF, a Word brief)
that are planned as ONE project. Exactly one of the two is allowed, and the total text of all the documents
is bounded by `ANALYZER_RULES_MAX_CHARS`:

```json
{
  "contractVersion": 1,
  "requestId": "0f0b2f7c-1a11-4c0e-9a0e-9f1c2f7e6f4a",
  "document": { "fileName": "spec.md", "mimeType": "text/markdown", "text": "..." },
  "options": { "projectName": "", "projectKey": "", "sprintLengthWeeks": 2, "startDate": "2026-11-02",
               "teamSize": 5, "extraInstructions": "", "language": "en", "existingProject": false }
}
```

```json
{
  "contractVersion": 1,
  "requestId": "0f0b2f7c-1a11-4c0e-9a0e-9f1c2f7e6f4a",
  "documents": [
    { "fileName": "pitch.md", "mimeType": "text/markdown", "text": "..." },
    { "fileName": "spec.pdf", "mimeType": "application/pdf", "text": "..." }
  ],
  "options": { "projectName": "", "language": "en", "sprintLengthWeeks": 2, "teamSize": 5 }
}
```

Each document gets its own structure pass; the results are merged: epics with the same title (ignoring
case, spacing, punctuation and a simple plural) become one, near-identical items inside an epic become one
(criteria and subtasks are unioned, the larger estimate wins), and the sprints are planned once over the
merged backlog. The project name is `options.projectName`, else the title of the first document. The
response shape does not change.

The answer has the `plans:analyze` shape with `analyzer = { engine: "rules", sdkVersion: "rules-1",
model: "rules", latencyMs }` and `warnings` containing `rules-engine` (plus `items-capped`, `epics-capped`
or `sprints-capped` when a plan limit dropped something). The same text and options always give the same plan.

What it extracts (`app/rules.py`):

- **Structure:** markdown and numbered headings, short Title Case / ALL CAPS / colon lines, bullets of any
  kind (`-`, `*`, bullets from PDF or DOCX, `1.`, `1)`, `a)`, `(i)`), hard-wrapped lines; page numbers and
  repeated headers or footers are dropped. Introduction, overview, scope, glossary, references, appendix
  and revision-history sections yield no items (the introduction still feeds the project description).
- **Real specifications:** a number written on its own line ("01", "1.", "1)", "Section 3", "Chapter 2")
  joins the title line below it, also when the title wraps over two lines, and "Step 3 - X" /
  "Steps 5 to 9 - X" epics are named "X". A line repeated on many pages ("Product | Technical
  Specification") and "Page N" lines are removed. The cover (title, subtitle, stack line before section 01)
  names and describes the project and is never an epic. Code, schema and configuration lines are ignored,
  and a flattened table (many short lines with hardly any sentence end) is not read as prose. Context
  sections (product flow and scope, design principles, "About ...", "Recommended ...", assumptions,
  glossary, roadmap) are not epics: their sentences feed the assumptions and the risks.
- **Epics:** one per top-level section that holds items (or, for a "Step" style section that states no
  requirement, a task "Build <section>" or one task per numbered sub-section "7.1 Summary cards").
  Foundations (setup, accounts, authentication, data model, upload) come before features.
  A table row that names a component ("UploadModule Receive file or prompt, validate, store original,
  create Lesson row  No -") becomes the task "Build UploadModule" whose responsibilities are its subtasks,
  and an endpoint line ("POST /lessons") becomes the task "Implement POST /lessons" under the API / data
  model epic. **Items:** each bullet and each requirement
  sentence (shall, must, should, can, "As a ... I want ... so that ...", and the French and Arabic
  equivalents), de-duplicated. Title, type, priority (must = high, should = medium, could / optional /
  later = low, which goes to the backlog), Fibonacci story points and up to three labels are derived from
  the wording.
- **Subtasks:** every task, story and bug gets 2 to 5 (not spikes): the document's own steps (sub-bullets,
  the comma / semicolon separated responsibilities of a table row) first, otherwise templates by keyword
  (UI -> "Build the <thing> UI", API -> "Add the <thing> endpoint", data -> "Model the data for <thing>",
  integration -> "Integrate <X>"), and always "Write tests for <title>" last. A task with 3 or more
  subtasks is at least 3 points. The 300 subtasks of a plan are shared evenly when the document is large.
- **Sprints:** when a section is a roadmap / phases / milestones / timeline with numbered phases ("1. Auth
  and dashboard ...", "3b. Remaining generators ...", optional "Done when" column), there is one sprint
  per phase, named "Sprint N: <phase>" with the outcome as goal; every item goes to the phase whose name or
  build text overlaps its title and epic most, foundations to the first one, "later" work to the backlog
  (more than 8 phases: the trailing ones merge, warning `sprints-merged`). Without a roadmap the capacity
  is `teamSize (default 4) x sprintLengthWeeks x 3` points; high priority first, then medium, foundations
  epics first, in document order; low priority and overflow stay in the backlog.
- **Language:** `options.language` (`en`, `fr`, `ar`) sets every generated phrase (criteria, subtasks, sprint
  names and goals, default assumption); text taken from the document is left as written.
- **PDF text:** text extracted from a PDF has no bullet markers, so a plain line that follows a requirement
  and holds no modal verb ("A booked slot is no longer shown as free.") becomes one of its acceptance
  criteria (at most 6). A short line followed by requirements is a heading. `Must:`, `Should:`, `Could:`,
  `Later:`, `(Must)` and the French `Doit :` / `Optionnel :` tags set the priority and are removed from the
  title. Narrative ("We agreed ... and will meet again") and past tense are not requirements; `will` only
  counts with a system or user subject. Criteria come from the document (the following lines, `so that`
  clauses, measurable fragments); when it gives none, one criterion restates the requirement without its
  modal ("The system shall let patients sign up" -> "The system lets patients sign up.").
- **Size:** the rules endpoint has its own limit, `ANALYZER_RULES_MAX_CHARS` (default 100,000), because it
  reads text with plain code and not through a model context; `ANALYZER_MAX_CHARS` only applies to
  `plans:analyze`. With `documents` it bounds the total of all the texts.
- **Limits:** at most 120 items, 12 epics, 8 sprints, 12 notes; titles up to 90 characters, descriptions
  up to 300. A document with no requirement is refused with `422 RULES_NO_REQUIREMENTS`.

It reads structure, not meaning: estimates are rough and prose without headings, bullets or modal verbs
yields little. Use `plans:analyze` when the workspace has an AI provider.

## Security and limits

- The service has no database and no tenant routes; only the API server calls it.
- The bearer token comes from the environment. The only provider key involved is the uploading
  workspace's, sent in the request's `llm` block: it is never returned or logged, and it is handed
  straight to the SDK for that one request only. Production refuses to start without a ≥32-byte token;
  no provider key is required, because this service does not have one.
- Document text stays in memory. Generated files go to a per-request `0700` directory that is
  removed in a `finally` block; nothing is cached or persisted.
- Logs contain the request id, sizes, latency, engine and code only.
- `ANALYZER_MAX_CHARS` (default 24,000) is the largest text one request may carry. The API keeps every
  request at or below it: a longer document is split into pages of this size, each page is one request,
  and the answers are merged on the API side. `ANALYZER_MAX_BYTES` (2 MB), `ANALYZER_MAX_CONCURRENCY`
  (2) and `ANALYZER_TIMEOUT_SECONDS` (280, under the API's 300 s plan budget) bound the work.
- Run it on a private network or behind HTTPS; the production API must use an `https://` URL.

## Cost, latency and provider calls (RISK-022)

Run ten real documents through both paths and record:

1. provider calls per plan (provider dashboard or SDK logs),
2. p95 latency,
3. token cost,
4. plan quality (items, criteria, obvious errors).

Publish the numbers. `documind` is the default, so if they are worse than the v1 single-call path,
set `DOCUMENT_ANALYZER_MODE=ai`.

`scripts/measure_risk_022.py` produces 1, 2 and a prompt-size proxy for token cost, and leaves
any column it could not measure empty instead of estimating it. It drives the running service
over its own routes, so the counts come from the hook in `app/engine.py`. Without `--url` and
`--token` it sends nothing and only reports prompt sizes.

Measured on the local container (Docker 29.7.2, Windows):

| Measure | Value |
| --- | --- |
| Image size | 172.5 MiB (180,898,985 bytes) |
| Cold start to first `/healthz` 200 | 2.9 s |
| Idle RSS | 46 MiB |
| RSS after a 34 KB document | 80 MiB |
| Prompt for a 20,000-char document | 23,668 chars |
| Provider calls, analyzer running without a key | 0, failing as `ANALYZER_UNAVAILABLE` in 2 ms |
| Latency, provider calls and token cost on real documents | **not measured**: needs a keyed run |

## Hosting on Vercel

Production runs the service as its own Vercel project, `taskman-analyzer`
(https://taskman-analyzer.vercel.app), next to the `taskman` web/API project. `vercel.json` selects
the FastAPI preset and gives `app/main.py` a 300 s function; `.vercelignore` keeps tests and local
virtualenvs out of the bundle (about 350 MB of dependencies, under Vercel's 500 MB limit), and
`.python-version` pins 3.12, the version Vercel's Python runtime provides.

Environment of `taskman-analyzer` (Production): `ANALYZER_ENV=production` and
`DOCUMENT_ANALYZER_TOKEN` (32+ random bytes). The `taskman` project holds the same token plus
`DOCUMENT_ANALYZER_URL=https://taskman-analyzer.vercel.app`; `DOCUMENT_ANALYZER_MODE` stays unset
(DocuMind). Each plan still runs on the uploading workspace's own AI provider, sent in the request.

Deploy from this folder:

```bash
vercel deploy --prod
```

Check it: `GET /healthz` answers `{"status":"ok","sdkVersion":"0.2.2"}`, and `POST /v1/plans:analyze`
without the token answers 401.

## Rollback

Set `DOCUMENT_ANALYZER_MODE=ai` on the API service, or enable
`DOCUMENT_ANALYZER_FALLBACK=true`. No data migration is involved; plans already created keep
their recorded `analyzer` value.

## Container

```bash
docker build -t taskman-document-analyzer .
docker run --rm -p 8000:8000 --env-file .env taskman-document-analyzer
```
