---
name: llmwiki-guide
description: Set up and operate an llmwiki server through HTTP — check the vault, configure the model instance used by ingest and sessions and the embedding provider, rebuild the index, and inspect or roll back revision history. Use when the wiki is unreachable, freshly deployed, missing model config, gives stale search results, or when the user asks to inspect history or restore a page.
license: MIT
metadata:
  author: llmwiki
  version: "2.0"
---

# llmwiki-guide

Setup and operation. Every step is one HTTP call; nothing here needs shell access to the vault.

`$LLMWIKI_URL` and the optional `Authorization` header come from the `llmwiki` entry skill.

## 1. Is it alive and does it have a vault?

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/health"
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/workspace"
```

Read the workspace payload before anything else:

| Field | Meaning | Action when it looks wrong |
|---|---|---|
| `root` | vault path on the server | report it; never assume it locally |
| `layout.purpose` / `layout.rules` | `purpose.md` / `rules.md` present | missing ⇒ the vault is uninitialised; tell the user to run `llmwiki init` on the server (there is no HTTP init) |
| `layout.wiki` / `layout.raw_sources` | content dirs present | missing ⇒ same as above |
| `layout.index_db` | PostgreSQL is reachable and initialized | `false` ⇒ check `--database-url` and run `llmwiki init` |
| `counts` | documents / wiki pages / sources | all zero with files presumably present ⇒ reindex |
| `page_types` | pages per type (entity, concept, …) | mismatch with `wiki_dirs` hints at misplacement — see `llmwiki-lint` |
| `wiki_dirs` | markdown files per `wiki/` subdir, `""` = top level | empty subdirs mean the vault has no content yet |

`503` here means the server was started without `--workspace`. Stop and report; retrying cannot fix it.

## 2. Rebuild the derived index

```bash
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/reindex"
```

Response: `{"indexed": <n>, "status": "ok"}`. It is synchronous, and the server kills any non-streaming request after 60s — on a large vault a timeout does not necessarily mean the run failed. Check `GET /api/v1/workspace` counts and `GET /api/v1/lint` before retrying. Reindex rebuilds chunks and reference graphs from PostgreSQL documents (folder overviews are computed dynamically from PostgreSQL). Note that rebuilding chunks cascades deletion of existing chunk embeddings (`chunk_embeddings`), which are then recomputed asynchronously in the background when `embedding_auto_enabled` is enabled (this can take a while on large vaults; during recomputation `effective_mode` may still report `hybrid` while semantic recall is incomplete).

## 3. Configure the model used by ingest and sessions

Ingest jobs and ingest sessions need one provider instance plus a model, stored in settings as `job_instance_id` / `job_model`.

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/providers"                       # catalog: id, name, api_base
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/providers/{catalog_id}/models"   # known models for that catalog entry
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/provider-instances" \
  -H 'Content-Type: application/json' \
  -d '{"name":"main","catalog_id":"<id>","api_key":"<key>","base_url":"<optional override>"}'
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/provider-instances/{instance_id}/check"  # live connectivity probe
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/settings"
curl -fsS "${AUTH[@]}" -X PUT "$LLMWIKI_URL/api/v1/settings" \
  -H 'Content-Type: application/json' \
  -d '{"job_instance_id":"<instance_id>","job_model":"<model id>"}'
```

`PUT /api/v1/settings` is a partial update: send only the keys you change. Accepted keys include `job_instance_id`, `job_model`, `job_parallel_enabled`, `job_max_concurrent`, `temperature`, `max_tokens`, `chunk_size`, `chunk_overlap`, `doc_language` (`zh`/`en`, global default under Settings → Ingest; per-space override via `PATCH /api/v1/spaces/:id` under Settings → Spaces), `ui_language`, `rules_supplement`, `embedding_instance_id`, `embedding_model`, `embedding_dim`, `embedding_auto_enabled`, `default_agent_kind`, `default_acp_agent_id`. Unknown keys are ignored — verify by re-reading settings.

`GET` on provider instances returns `api_key_masked` only, never the key. `PUT /api/v1/provider-instances/{id}` replaces fields, including the key.

About 25 catalog providers ship with an empty `api_base` (e.g. `openai`, `groq`, `xai`) — the instance is unusable until you pass `base_url` yourself. `check` says `未设置 Base URL` in that case.

Secrets: never echo an `api_key` back to the user or into a report.

## 4. Know what the server can parse

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/capabilities"
```

Returns `file_types[]` with `tier`, `can_extract`, `can_chunk`, `missing_deps`, `remediation`, plus `runtime_dependencies[]`. If a requested format has `missing_deps`, tell the user which dependency is missing instead of queueing an ingest job that will fail.

Writes now land in PostgreSQL as the single source of truth; every write creates a change set and per-page revisions.

## 5. Global & per-space rules (writing & document organization)

Rules are layered: global admins can maintain cross-space baseline rules in **Settings › Global Rules** (`global_rules` via `PUT /api/v1/settings`), and every space can maintain its own `purpose`, `rules`, and optional `rules_supplement` in **Knowledge Base › Space Settings**. **Agents MUST read the target space's rules before writing** (the response automatically combines `global_rules` and space rules):

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/spaces/<space_id>/rules"   # recommended: global_rules, space rules, effective write_policies & rendered_markdown
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/workspace/rule-files"       # compatible space-scoped endpoint (via X-LLMWiki-Space)
```

Space admins can update space rules via API or Web **Knowledge Base › Space Settings**:

```bash
curl -fsS "${AUTH[@]}" -X PUT "$LLMWIKI_URL/api/v1/spaces/<space_id>/rules" \
  -H 'Content-Type: application/json' \
  -d '{"purpose":"Architecture & troubleshooting for this domain","rules":"## Writing Rules\n- Cite sources on every entity page\n","rules_supplement":""}'
```

`PUT` accepts any subset of `purpose`, `rules`, and `rules_supplement` (pass `""` to clear a field). Only modify space rules when the user asks — they govern every future built-in LLM ingest/cluster/chat step and every external agent writing to that space. Do not paste long space policies into regular wiki pages.

## 6. History and rollback

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/history?limit=20"          # change sets
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/history/{id}"              # affected pages and revisions
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/history/{id}/diff"         # unified diff
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/pages/history?path=wiki/concepts/x.md"
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/history/{id}/rollback"   # undo that change set
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/revisions/{id}/restore"  # restore one page revision
```

Rollback is deterministic: each page in the change set returns to its parent revision, and pages created by it are soft-deleted; no LLM call is involved. `POST /api/v1/ingest/rollback {"change_set_id":"…"}` queues a rollback job — poll it like any other job. The old `commit_sha` field is no longer accepted.

## 7. Finish

Report: vault `root`, counts after reindex, the configured `job_instance_id`/`job_model`, whether embeddings are configured, and the change set id you rolled back. Skip fields you did not touch.
