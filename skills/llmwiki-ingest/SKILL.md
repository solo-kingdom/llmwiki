---
name: llmwiki-ingest
description: Feed files, URLs or pasted text into an llmwiki vault over HTTP — queue ingest jobs, drive the review/plan/approve pipeline for sessions, and roll back a change set. Use when the user wants to add source material, ingest a document, summarize a conversation into the wiki, or undo a previous ingest.
license: MIT
metadata:
  author: llmwiki
  version: "2.0"
---

# llmwiki-ingest

Ingest turns source material into vault knowledge: the server stores raw sources in `archives`, extracts text, has the configured model plan and update wiki pages under `wiki/<topic-domain>/<topic-group>/`, and (in the review flow) commits only after approval. `$LLMWIKI_URL` and auth come from the `llmwiki` entry skill.

In `llmwiki`, choose between two paths:
1. **Archives-first (raw sources / working notes)**: Upload or patch files via `llmwiki-archive` with `sync_policy: "auto"` (or `sync=now`) and optional `metadata.wiki_folder_hint` / `metadata.page_type_hint`. The server debounces rapid edits and runs `archive_create`, `archive_update` (incremental merge), `archive_delete` (sole-source archive / multi-source stale), or `archive_move` (zero-LLM ref refresh), linking `sync_status=review_pending` when human review is required.
2. **Direct or one-shot text ingest**: Use `POST /api/v1/ingest/jobs/text` (`mode: "direct"` for pre-refined Wiki pages, `mode: "full"` for LLM compilation) or `POST /api/v1/ingest/jobs/upload`.

Prerequisite: `job_instance_id` and `job_model` must be set (`llmwiki-guide` §3), otherwise LLM-backed jobs fail with a configuration error. **Before submitting ingest, MUST call `GET /api/v1/spaces/<space_id>/rules`** (or MCP `space_rules`) to align `archive_folder`, `target_path`, `tags`, and writing conventions with the target space (server-side `full` ingest also injects space rules automatically).

## Fast path: one source, one job

```bash
# pasted text or a small document (inspect GET /api/v1/tree & /api/v1/archives/tree; pass a 2-4 level knowledge-domain archive_folder and put knowledge/experience in tags)
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/ingest/jobs/text" \
  -H 'Content-Type: application/json' \
  -d '{"content":"<text>","title":"<title>","filename":"note.md","source_ref":"user-paste","archive_folder":"products/llmwiki","tags":["knowledge"]}'
# → 201 {"job":{"id":"…","status":"queued",…}}

# files (multipart, repeat -F files=@… for several)
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/ingest/jobs/upload" \
  -F "files=@./paper.pdf" -F "source_ref=user-upload"
```

The processor picks queued jobs up within a couple of seconds and walks `queued → running → succeeded | failed`. Poll:

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/ingest/jobs/{id}"
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/ingest/jobs/{id}/events"   # step-by-step progress
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/ingest/jobs/{id}/source"   # the stored source text
```

- `succeeded`: `result_summary` names the pages created or updated. Verify with `llmwiki-query`, not by trusting the summary.
- `failed`: read `error_code`, `error_message`, `missing_dependency`, `remediation`. A missing dependency (e.g. a PDF/OCR tool) is reported by `GET /api/v1/capabilities` — surface it to the user instead of retrying.
- `POST /api/v1/ingest/jobs/{id}/retry` requeues a failed job (bounded by `max_retries`); `POST /{id}/cancel` stops a queued/running one.

Do not poll in a tight loop. Check once, then wait ~10–30s between checks, and stop after a few minutes with the job id and last event in your report.

`POST /api/v1/ingest/jobs/conversation` is the legacy one-shot path (paste → job). Prefer the session flow below when the user wants to discuss, refine, or review before committing.

## Large batches: parallel processing

Parallel processing is enabled by default (`job_parallel_enabled: true`, `job_max_concurrent: 3`). For large batches, raise the concurrency limit (or disable parallel processing to run serially):

```bash
curl -fsS "${AUTH[@]}" -X PUT "$LLMWIKI_URL/api/v1/settings" \
  -H 'Content-Type: application/json' \
  -d '{"job_parallel_enabled":true,"job_max_concurrent":8}'
```

- Applies to new claims immediately, no restart needed; `job_parallel_enabled:false` switches to serial execution.
- Writes to the same wiki page are serialized and merged. Cross-path duplicates with equivalent normalized title/filename/alias are locked and rejected in PostgreSQL, so no second copy is committed.
- Empty analysis, a missing page plan, or generation drift fails before writing. Unless `ingest_review_mode` is `skip`, exceeding 8 atomic `entity` pages, 3 non-entity business pages, 2 concepts, or 10 total pages per source triggers review.
- `structure_policy_mode`: `legacy` keeps compatibility, `report` warns on legacy roots, and `enforce` rejects new automatic pages under legacy roots or unregistered topic groups. Existing updates and rollback/reindex remain compatible.
- Rate-limited (429) and transient (5xx, network, idle stream) requests are retried with bounded backoff and show up as `llm request retry` in the job events. A provider's per-minute request cap turns high concurrency into more retries rather than more failures; lower `job_max_concurrent` if retries dominate.

## Reviewed path: session → archive → plan → approve

```
POST /ingest/sessions              → session id
POST /ingest/sessions/{id}/messages (stream)  ← discuss, refine, attach files
POST /ingest/sessions/{id}/archive → review(id) in status "planning" + plan job
GET  /ingest/reviews/{review_id}/plans        → plan versions (plan_markdown + plan_json)
POST /ingest/reviews/{id}/feedback            → request changes, then /replan
POST /ingest/reviews/{id}/approve             → apply job, merges into the vault
GET  /ingest/jobs/{apply_job_id}              → succeeded → review.change_set_id
```

### Session

```bash
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/ingest/sessions" \
  -H 'Content-Type: application/json' \
  -d '{"title":"季报要点","mode":"ingest"}'
```

`mode` is `ingest` (default), `qa` or `organize`; `agent_kind` defaults to `native` (this server's own LLM runtime) and can be `acp` with `acp_agent_id` to delegate to an external agent — leave it unset unless the user asks.

Messages:

```bash
# store only (no model call)
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/ingest/sessions/{id}/messages" \
  -H 'Content-Type: application/json' -d '{"content":"…"}'

# stream a model reply (SSE)
curl -fsS -N "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/ingest/sessions/{id}/messages?stream=1" \
  -H 'Content-Type: application/json' \
  -d '{"content":"请把这份纪要整理到对应主题组","wiki_refs":[{"path":"wiki/products/llmwiki/foo.md"}]}'
```

SSE events: `user_message`, `assistant_start`, `token`, `thought`, `tool_start`, `tool_done`, `plan`, `permission`, `warning`, `done` (final message object), `error`. One stream at a time per session — a second request returns `409`. Attachment upload is `POST /ingest/sessions/{id}/attachments` (multipart `file`); attachments are archived with the session.

### Archive → review

```bash
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/ingest/sessions/{id}/archive" \
  -H 'Content-Type: application/json' -d '{"title":"季报要点","deep_organize":false}'
# → 201 {"review_id":"…","status":"planning","source_path":"ingest/sessions/…","plan_job_id":"…"}
```

The archive transcript becomes a source file in `archives` (under `ingest/sessions/YYYY-MM`); the review then plans how to fold it into the wiki (using the space's `doc_language` or falling back to the global `doc_language` setting). `deep_organize: true` lets the planner touch existing pages, not just add new ones.

Review statuses: `planning → ready_for_review → (revising ⇄) → approved → applying → succeeded | failed | cancelled`. Read plans and request changes:

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/ingest/reviews/{id}"          # review row incl. current_plan_version
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/ingest/reviews/{id}/plans"    # [{version, plan_markdown, plan_json}]
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/ingest/reviews/{id}/feedback" \
  -H 'Content-Type: application/json' -d '{"content":"合并到现有 attention 页，不要新建"}'
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/ingest/reviews/{id}/replan"   # 202, regenerates the plan
```

Show the user `plan_markdown` before approving — this is the last checkpoint before the vault changes. `approve` is only accepted in `ready_for_review` and returns `202` with an apply job id; writes execute atomically inside a PostgreSQL transaction, so the vault is never left half-written.

### Verify

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/ingest/reviews/{id}"     # succeeded + change_set_id
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/reindex"
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/lint"
```

Then answer the user's question from the new pages and cite their paths.

## Rollback

```bash
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/ingest/rollback" \
  -H 'Content-Type: application/json' -d '{"change_set_id":"<from review>"}'
```

Queues a deterministic rollback job: each page in the change set returns to its parent revision, pages created by it are soft-deleted. Poll it like any job. Never roll back a change set you did not identify from `GET /api/v1/history`.

## Rules

- One concern per session. A session archive becomes one source file; mixing unrelated material makes the plan unmergeable.
- Never approve a plan the user has not seen, and never approve twice — the second call returns `409`.
- If a job fails for a missing dependency or unavailable model, stop and report; retrying cannot fix configuration.
- Ingest never relocates existing archive files (`llmwiki-archive` sovereignty). Always inspect `GET /api/v1/tree` and `GET /api/v1/archives/tree` first and pass a 2–4 level knowledge-domain `archive_folder` (e.g. `products/llmwiki`), storing `experience`/`knowledge` in `tags` instead of type-root folders. Before targeting a new folder, create it (and any missing ancestors) with human-readable `display_name` and boundary `description` via `POST /api/v1/folders` and `POST /api/v1/archives/folders` (supports `ancestors[]`). When `archive_folder` is omitted on text ingest, the server derives it from `hints.target_folder` / `target_path` or falls back to `inbox`. Retrying a failed/untracked text ingest with the same `filename` overwrites in place instead of creating `-2.md` duplicates.
- In `mode: "full"`, optional `"hints": {"page_type":"experience","experience_kind":"pitfall","target_folder":"<domain>/<group>","tags":["..."],"symptoms":["..."]}` (and top-level `page_type`/`tags`/`target_path` fallbacks) are persisted with the job and injected into analysis & generation prompts as preferred placement/taxonomy hints.
- For already-structured Markdown with a known target path, pass `"mode": "direct"` (and `"target_path"` or `"hints": {"target_folder": "<domain>/<group>"}`, optional `"page_type"`, `"on_conflict": "fail"|"update"`) to `POST /api/v1/ingest/jobs/text` or `POST /api/v1/ingest/jobs/text/batch` to persist the archive, wiki page, chunks, and job receipt immediately without secondary LLM generation. Under `report`/`enforce` structure policy, omitting both `target_path` and `hints.target_folder` returns `400` instead of falling back to legacy type roots. Use `POST /api/v1/ingest/jobs/batch-get` to fetch status snapshots for multiple jobs in one call.
- For targeted incremental edits on an existing page, use `PATCH /api/v1/documents/{id}/content` with `edits` (`append_section` / `replace_section`, supporting `heading` and optional `create_if_missing: true`, plus `replace` / `replace_lines` / `insert_after` / `prepend` / `append`) and optional atomic `frontmatter_merge` (`tags`, `aliases`, `symptoms`, `confidence`, `page_status`, `last_verified`, `review_after`, `date`). Pass `expected_version` / `expected_content_hash` for optimistic concurrency and `dry_run: true` to preview.
