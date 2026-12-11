---
name: llmwiki-organize
description: Create, edit, merge, move and delete llmwiki pages over HTTP — enforce frontmatter and directory contract, and leave the vault lintable. Use when the user asks to add or rewrite a wiki page, clean up duplicates, reorganize structure, or fix page metadata.
license: MIT
metadata:
  author: llmwiki
  version: "2.0"
---

# llmwiki-organize

Writes go through the API so the file, the index and the graph stay consistent. `$LLMWIKI_URL` and auth come from the `llmwiki` entry skill.

> **Mandatory Before Writing**: Before creating, editing, moving, merging pages, or creating folders in any space, **MUST call `GET /api/v1/spaces/<space_id>/rules`** (or MCP `space_rules`) and strictly follow that space's writing rules, document organization rules, research purpose, and effective write policies.

## Page contract

Use 2–4 level knowledge-domain pyramid folders `wiki/<topic-domain>/<topic-group>[/<subtopic>]/<page>.md` (`^[a-z0-9]+(?:-[a-z0-9]+)*$` lowercase kebab-case slugs). Folder `display_name` must be a stable human-readable noun phrase (Simplified Chinese in `zh` spaces, never bare English slug placeholders), and every folder needs a "covers / excludes" `description`. Before writing into a new folder, create it and any missing ancestors top-down via `POST /api/v1/folders` (or pass `ancestors[]`); under `enforce` mode, writing directly into an unregistered or 1-level folder is rejected. Page type is independent of folders; one topic group may mix entity, concept, and experience pages. `concepts/`, `entities/`, `devices/`, and similar type roots are legacy paths for existing-page updates only.

| `type` | Independent-page threshold | Required sections |
|---|---|---|
| `entity` | Unique identity and reusable facts | Overview / Key Facts / Related Concepts / Sources |
| `concept` | Neutral and reusable across cases | Definition / Key Points / Related Entities / Sources |
| `synthesis` | Relationship analysis has independent value | Question/Purpose / Analysis / References / Next Steps |
| `comparison` | At least two objects and explicit dimensions | Comparison Dimensions / Similarities and Differences / Conclusion |
| `query` | Reusable question and answer | Question / Answer / References |
| `experience` | One complete reusable experience, not one page per phrase | Applicable Scenarios / Trigger Signals / Conclusion / Prevention & Handling / Verification / Evidence / Boundaries & Failure Conditions / Sources (`pitfall`/`pattern` also include Misconceptions & Detours, Shortest Discrimination; `pitfall` adds Recurrence Log) |
| `ledger` | Current state plus append-only history | Current State / History (append-only) / Sources |

> Raw sources live in `archives/` (referenced via `sources: ["archive:<relative_path>"]`). Do not create new `wiki/sources/` summary pages (`type: source` is retained only for legacy compatibility).

Write content as a pyramid: conclusion and applicability, then key points, then evidence. Ordinary relationships use wikilinks/structured references, not relation pages. Filenames use stable readable names, `-` for whitespace, never `_` word splitting; old names and abbreviations belong in `aliases`.

Frontmatter on every wiki page — a missing `title`, `date` or `type` is a lint error:

```yaml
---
title: 注意力机制
type: concept
date: 2025-01-31
description: 一句话摘要
tags: [transformer, nlp]
---
```

Rules the linter enforces:

- `type` must be valid (`entity`, `concept`, `synthesis`, `comparison`, `query`, `experience`, `ledger`, `page`; legacy `source` is only for pre-existing `wiki/sources/` pages — do not create new `wiki/sources/` pages). Business pages can live in any nested topic folder under `wiki/`.
- `experience` requires `status` (`draft`/`validated`/`deprecated`) and supports `kind` (`practice`/`pitfall`/`pattern`) and `symptoms`; `ledger` requires `status`; `confidence: high` requires `last_verified`, and `validated` experience requires `last_verified` and `review_after`.
- Business pages live inside topic subfolders (e.g. `wiki/ai-agent/agent-runtime/harness.md`) using lowercase English kebab-case slugs; store Chinese or human-readable titles in `display_name`. `wiki/foo.md` is `misplaced_wiki_page`; global and folder overviews are computed dynamically from PostgreSQL rather than stored as `overview.md` / `_overview.md` files.
- Body headings: start with a single H1 matching frontmatter `title` (`# <title>`) and use `##` for all sections (never use `# Overview` or `# Definition` as H1). Reference archive files in `sources:` as `archive:<relative_path>`.
- Links use Obsidian syntax: `[[ai-agent/agent-runtime/harness|Harness]]`, `[[entities/transformer|Transformer]]`, or bare `[[attention]]` when the slug is unique. Markdown links `[text](/wiki/concepts/attention.md)` work too. A link to a missing page is `dead_link`.
- One page, one subject. If a page grows two subjects, split it and link the halves.

## Create a page

```bash
# 0. MUST read target space rules (writing rules, document organization rules, effective language & folder policy)
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/spaces/<space_id>/rules"

# 1. does it already exist? (prefer mode=semantic to inspect cosine similarity for duplicates; fall back to keyword if degraded)
curl -fsS -G "${AUTH[@]}" "$LLMWIKI_URL/api/v1/search" --data-urlencode "q=<topic>" --data-urlencode "mode=semantic" --data-urlencode "limit=5"

# 2. write it (path → kind is derived: wiki/** is a wiki page, anything else is a source)
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/documents" \
  -H 'Content-Type: application/json' \
  -d '{
    "filename": "attention-mechanism.md",
    "path": "/wiki/ai-agent/skills-tools",
    "title": "注意力机制",
    "tags": ["transformer"],
    "content": "---\ntitle: 注意力机制\ntype: concept\ndate: 2025-01-31\n---\n\n# 注意力机制\n\n## 定义\n…\n"
  }'
```

The response is the created row: check `source_kind == "wiki"` and `relative_path == "wiki/ai-agent/skills-tools/attention-mechanism.md"`. `content` must contain the frontmatter — the API stores the body verbatim and does not invent metadata.

## Edit a page

Prefer atomic partial edits (`PATCH /content`) with optimistic locking (`expected_version`, `expected_content_hash`, or `If-Match` header — returns `409 Conflict` on mismatch):

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/documents/by-path?path=wiki/topic/page.md&include_content=false"
curl -fsS "${AUTH[@]}" -X PATCH "$LLMWIKI_URL/api/v1/documents/{id}/content" \
  -H 'Content-Type: application/json' \
  -d '{
    "expected_version": 3,
    "dry_run": false,
    "edits": [
      {"op": "replace", "old_text": "old line", "new_text": "new line"},
      {"op": "insert_after", "anchor": "## Summary", "text": "\nNew bullet"}
    ]
  }'
```

Supported `edits[]` ops: `replace` (`replace_all?`), `replace_lines` (`start_line`, `end_line`, `text`), `append`, `prepend`, `insert_after`. Use `PUT /api/v1/documents/{id}/content` when rewriting the whole body. `PATCH /api/v1/documents/{id}` syncs `title` / `tags` / `date` / `metadata` and supports optimistic locking (`expected_version` / `If-Match`).

## Batch operations & dry_run

Use `POST /api/v1/documents/batch` (max 100 ops) to run mixed `create`, `replace`, `patch`, `update_meta`, `move`, `archive`, `reopen`, `delete` atomically in a single `change_set` (with merged link-rewriting and `dry_run: true` preflight):

```bash
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/documents/batch" \
  -H 'Content-Type: application/json' \
  -d '{"dry_run": true, "summary": "reorganize topic", "ops": [{"op": "move", "path": "wiki/a/p.md", "target_folder": "b"}]}'
```

Read many pages at once with `POST /api/v1/documents/batch-get` (`{"ids": [...], "paths": [...], "fields": "meta|content|outline"}`). `POST /api/v1/organize/auto-cluster` also emits `batch_ops` ready for `POST /api/v1/documents/batch`.

## Merge duplicates

1. `GET /graph/backlinks/{id}` on the page you plan to drop — inbound links must be repointed first.
2. Write the survivor with the merged content (`PUT /content`).
3. Update each inbound page's link to the survivor (`PUT /content`).
4. Delete the redundant page (below).
5. `POST /api/v1/reindex`, then confirm `GET /api/v1/lint` no longer reports `dead_link` or `duplicate_page`.

## Move or rename

Use `POST /api/v1/documents/{id}/move` (`{"target_folder": "ai-agent/agent-runtime", "filename": "new-name.md"}`) or `POST /api/v1/folders/move` (`{"from_path": "old", "to_path": "new", "on_conflict": "fail|merge"}`). `on_conflict: "merge"` merges folders/subfolders transactionally and returns `409` with `conflicts[]` on filename collision. Moves preserve `document_id`, version history, and automatically rewrite explicit path-qualified wikilinks/markdown links. Use `GET /api/v1/tree` and `POST/PATCH/DELETE /api/v1/folders` (`exist_ok: true` for idempotent mkdir) to inspect and manage the folder tree.

## Archive and reopen (in-place, distinct from delete)

```bash
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/documents/{id}/archive" \
  -H 'Content-Type: application/json' \
  -d '{"reason":"Superseded by newer design","superseded_by":"[[new-page]]"}'

curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/documents/{id}/reopen" \
  -H 'Content-Type: application/json' \
  -d '{"reason":"Re-verified","confidence":"medium","last_verified":"2026-11-25"}'
```

## Delete a page

```bash
curl -fsS "${AUTH[@]}" -X DELETE "$LLMWIKI_URL/api/v1/documents/{id}"
# {"status":"deleted","path":"wiki/concepts/old.md"}
```

Delete removes the document from PostgreSQL (recorded in `change_sets`). Before deleting, check `backlinks`; afterwards reindex and check lint. `POST /documents/bulk-delete {"ids":[…]}` does the same for many pages.

## Close the loop

```bash
curl -fsS "${AUTH[@]}" -X POST "$LLMWIKI_URL/api/v1/reindex"     # rebuilds chunks, graph + folder overviews
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/lint"                # must have no error-severity issue you caused
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/history?limit=1"  # change set id for the write you just made
```

Report the changed paths, the lint summary, and the change set id if you rolled back.

## Never

- Edit derived system state directly outside the document API.
- Create pages at `wiki/` root, in singular dirs (`entity/`, `concept/`) or in `wiki/raw/`.
- Write a page whose body contradicts its frontmatter (`type`, `date`).
- Leave a batch of edits unlinted or unreindexed.

## Promote sanitized knowledge to a shared space

To extract reusable engineering knowledge from a private space (e.g. `work` or `personal`) into a `shared` space (e.g. `common`) without leaking secrets or private backpointers:

1. **Preview first**: `POST /api/v1/documents/{id}/promote?space=work` with `{"target_space_id":"common","target_path":"wiki/topic/page.md","mode":"preview"}`. Inspect `findings`, `blocked_reasons`, and `sanitized_content`.
2. **Apply**: Re-call with `"mode":"apply"` and the reviewed `title` / `content_override`. Any remaining secret or space `redaction_terms` hit is blocked (`422`). Target pages never record source `document_id` or private paths.
