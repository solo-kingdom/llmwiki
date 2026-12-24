---
name: llmwiki
description: Operate an LLM Wiki server over its HTTP API — read and write wiki pages, run ingest pipelines, lint and repair the vault, and inspect or roll back history. Use when the user mentions llmwiki, the wiki server, or asks to add, query, ingest, reorganize, lint, or roll back wiki knowledge. Entry skill: it routes to the stage skills.
license: MIT
metadata:
  author: llmwiki
  version: "2.1"
---

# llmwiki

An LLM Wiki is a markdown knowledge base (`wiki/` + `archives/`) backed by PostgreSQL as the single source of truth. This skill talks to that server over HTTP only. You do not need filesystem access to the vault, and you must not assume it — every read and write goes through the API.

## Access & Authentication

- **API Base**: Use the server URL from the handoff prompt (e.g. `http://127.0.0.1:8080` or `https://wiki.example.com`).
- **Authentication**: Send `Authorization: Bearer <API Key>` on every `/api/v1/*` business request. Keys use the `llmwiki_sk_…` prefix and are created in **Settings › Access Control** (with `default_space_id` and per-space `r` / `rw` / `admin` scopes; the legacy `--token` / `api_token` is also accepted).
- **Multi-Space Addressing & Smart Routing**: Pass `?space=<id>` or header `X-LLMWiki-Space: <id>` to target a specific space. If omitted, requests default to the credential's `default_space_id` (`default` for admin). **Before writing, call `GET /api/v1/spaces` to inspect each visible space's `description`, pick the matching space, pass `X-LLMWiki-Space` explicitly, and MUST read that space's rules via `GET /api/v1/spaces/<id>/rules` (or MCP `space_rules`) before any write.** Configure per-device scoped keys via environment variables to reuse the exact same skills across isolated spaces.
- **Public endpoints** (no auth required): `GET /api/v1/health`, `GET /api/public/wiki/status` (and `/api/public/wiki/*?space=<id>` when global `public_wiki_enabled` is enabled in Settings and the target space has `visibility=public_readonly`), `GET /skill.md`, `GET /skills/*`, `GET /api/v1/skills`.
- **Boundary**: Scoped API Keys cannot access unauthorized spaces (`403`), write with read-only (`r`) scopes (`403`), manage credentials (`GET/POST/PATCH/DELETE /api/v1/api-keys*`), or mutate global infrastructure settings/providers (`403`). Inspect visible spaces and roles via `GET /api/v1/auth/me` or `GET /api/v1/spaces`.
- **401 handling**: `401` means the key is invalid or revoked — stop retrying and ask the user to recreate a key in **Settings › Access Control** and update local credentials. Never print full keys in output or logs; only show the prefix (`llmwiki_sk_xxxx…`).

```bash
# Configure LLMWIKI_API_BASE / LLMWIKI_API_KEY via environment variables
B="${LLMWIKI_API_BASE:-http://127.0.0.1:8868}"
K="${LLMWIKI_API_KEY:?set LLMWIKI_API_KEY}"
AUTH=(-H "Authorization: Bearer $K")

curl -fsS "$B/api/v1/health"                   # {"status":"ok"}
curl -fsS "${AUTH[@]}" "$B/api/v1/workspace"   # vault layout & counts
```

`GET /api/v1/workspace` is the first call of every task. It returns `root`, `layout` (which parts of the vault exist), `counts`, `page_types`, `wiki_dirs`. Empty counts + `layout.index_db: false` means PostgreSQL is not initialized: check `--database-url` and run `llmwiki init` before anything else.

## Install the skills

The server serves its own skills without authentication, so an agent can inspect or install them without cloning the repo:

```bash
curl -fsS "$APP_API_BASE/skill.md"           # this entry doc
curl -fsS "$APP_API_BASE/api/v1/skills"      # {"entry":"/skill.md","skills":[{name,description,lang,url,url_zh}]}
curl -fsS "$APP_API_BASE/skills/<name>.md"   # stage skill (or <name>.zh.md for Chinese)
```

If a file-based `llm-wiki` skill is also installed, the two cover different targets: that one edits a local markdown vault directly, this one drives a running server over HTTP. Do not mix them on the same vault at the same time — pick the one that matches how the user reaches the knowledge.

## Core Endpoints

| Area | Method & Path | Summary |
| --- | --- | --- |
| System | `GET /api/v1/health` | Health check (public) |
| Workspace | `GET /api/v1/workspace` | Vault layout, counts, page types, directories |
| Index | `POST /api/v1/reindex` | Rebuild derived index from store/vault |
| Tree & Folders | `GET /api/v1/tree`, `GET/POST/PATCH/DELETE /api/v1/folders`, `POST /api/v1/folders/move` | Topic tree, idempotent `exist_ok`, folder move/merge (`on_conflict=merge`) |
| Documents | `GET/POST /api/v1/documents`, `GET /api/v1/documents/by-path`, `GET/PATCH/DELETE /api/v1/documents/:id` | List (with `folder`/`tags`/`updated_*`/`paginated`), path addressing, CRUD |
| Content | `GET/PUT/PATCH /api/v1/documents/:id/content` | Read, full replace, or atomic `edits[]` patch (`dry_run` + optimistic lock) |
| Lifecycle & Batch | `POST /api/v1/documents/:id/{move,archive,reopen}`, `POST /api/v1/documents/{batch,batch-get,bulk-delete}` | Atomic multi-op `batch` (single `change_set`, `dry_run`) & `batch-get` |
| Spaces & Auth | `GET /api/v1/auth/me`, `GET /api/v1/spaces?writable=1`, `GET/POST/PATCH/DELETE /api/v1/spaces*`, `GET/PUT /api/v1/spaces/:id/rules`, `GET/PUT /api/v1/spaces/:id/mounts` | Session permissions, space CRUD (`{spaces:[...]}`), per-space rules (mandatory before write), shared readonly mounts |
| Search | `GET /api/v1/search?q=&scope=&mode=&match=&include_mounts=&spaces=` | Unified Wiki/Archive/All & permission-scoped federated search; `mode=hybrid\|keyword\|semantic` (default `hybrid`, see `llmwiki-query`; results tagged with `space_id`/`space_name`) |
| Promote | `POST /api/v1/documents/:id/promote` | Cross-space sanitized `preview` & one-way `apply` (no private backpointers) |
| Graph & Lint | `GET /api/v1/graph`, `GET /api/v1/graph/{backlinks/:id,forward/:id,uncited,stale}`, `GET /api/v1/lint` | Knowledge graph and vault health checks |
| Ingest | `GET/POST /api/v1/ingest/jobs*`, `POST /api/v1/ingest/jobs/text/batch`, `POST /api/v1/ingest/jobs/batch-get`, `GET/POST /api/v1/ingest/sessions*`, `GET/POST /api/v1/ingest/reviews*` | Ingest jobs (`mode: "full"\|"direct"`), batch submit/get, interactive sessions, review plans |
| History | `GET /api/v1/history?kind=&from=&to=&q=&limit=&offset=`, `GET /api/v1/history/:id{,/diff}`, `POST /api/v1/history/:id/rollback`, `GET /api/v1/pages/history`, `POST /api/v1/revisions/:id/restore` | Change sets, diffs, rollback, revision restore |
| Archives | `GET /api/v1/archives/tree`, `GET /api/v1/archives/search`, `POST/PATCH/DELETE /api/v1/archives/folders`, `POST /api/v1/archives/folders/move`, `POST /api/v1/archives/files`, `GET /api/v1/archives/files/by-path{,/raw}`, `GET/PATCH/DELETE /api/v1/archives/files/:id`, `PUT/PATCH /api/v1/archives/files/:id/content`, `POST /api/v1/archives/files/{batch-get,bulk-move,bulk-delete,bulk-ingest,bulk-link}`, `POST /api/v1/archives/files/:id/ingest`, `POST/DELETE /api/v1/documents/:id/archive-sources` | File tree & raw storage, JSON/multipart upload, `PATCH /content`, bulk ops, Range streaming, Wiki linking & ingest |
| Mirror | `GET /api/v1/mirror/{overview,tree,search}`, `POST/PATCH/DELETE /api/v1/mirror/folders`, `POST /api/v1/mirror/folders/move`, `GET/POST /api/v1/mirror/items`, `GET /api/v1/mirror/items/by-slug`, `GET/PATCH/DELETE /api/v1/mirror/items/:id`, `POST /api/v1/mirror/items/{batch,batch-get}`, `GET /api/v1/mirror/items/:id/references`, `POST/DELETE /api/v1/mirror/items/:id/links*`, `POST /api/v1/mirror/canvas/{layout,import}`, `POST /api/v1/mirror/flows/{layout,validate,import-spec}` | System digital twin (1 Space = 1 Mirror): 8 fixed categories (leading `canvas` Free Canvas composable module entities + 2 Atlases `architecture`/`flows` + 5 registries `entities`/`enums`/`configs`/`data`/`interfaces`), recursive hydration, vector/hybrid search & Chat integration (see `/skills/llmwiki-mirror.md`) |
| Settings | `GET/PUT /api/v1/settings`, `POST /api/v1/settings/storage/check`, `GET/PUT /api/v1/spaces/:id/rules` | Runtime settings (`api_token` and S3 credentials blocked for API Keys), L1 `global_rules`, and L2 per-space `purpose` / `rules` |

## Vault model

```
/wiki, /wiki/folder/*  DB-computed dynamic overview views (via GET /api/v1/folders/overview; no stored overview.md/_overview.md files)
wiki/<topic>/...       nested kebab-case topic folders (page `type` in frontmatter: entity|concept|synthesis|comparison|query|experience|ledger|page)
archives/              raw source files (DB inline / local / S3)
PostgreSQL             pages, folders, revisions, rules, search, graph, lint — the only source of truth
```

- **Write through the API.** Changes are stored in PostgreSQL with full revision history (`change_sets`).
- `archives/` holds raw sources & working artifacts under full agent/user autonomy; Wiki sync never relocates or deletes them.
- **Two recommended knowledge paths**:
  1. **Raw sources, notes, drafts, media → Archives (`llmwiki-archive`)**: Upload/patch/move/delete freely in `archives/`; set `sync_policy` (`auto`/`manual`/`ignore`) and optional `metadata.wiki_folder_hint`/`page_type_hint` (or `sync=auto|now|skip`) so background jobs (`archive_create`/`update`/`delete`/`move`) keep Wiki converged automatically.
  2. **Already-curated structured knowledge → Direct Wiki (`llmwiki-organize` or `POST /api/v1/ingest/jobs/text` with `mode: "direct"`)**: Write/patch Wiki pages directly without waiting for LLM compilation.
- Every path in a response is workspace-relative (`wiki/products/llmwiki/page.md`). Quote those paths when reporting.

## Route the task

| Task | Stage skill | Endpoint |
| --- | --- | --- |
| Install, first run, configure models and embeddings, history and rollback | `llmwiki-guide` | `GET /skills/llmwiki-guide.md` |
| Answer a question, find pages, inspect references | `llmwiki-query` | `GET /skills/llmwiki-query.md` |
| Create, edit, merge, move or delete pages | `llmwiki-organize` | `GET /skills/llmwiki-organize.md` |
| Manage raw files, folders, media & Wiki source links | `llmwiki-archive` | `GET /skills/llmwiki-archive.md` |
| Turn files/URLs/paste into wiki knowledge | `llmwiki-ingest` | `GET /skills/llmwiki-ingest.md` |
| Build or maintain system blueprints, choose diagram paradigm & manage structured registries | `llmwiki-mirror` | `GET /skills/llmwiki-mirror.md` |
| Map complete single/multi-project business logic into composable Free Canvas module entities (`category: "canvas"`) | `llmwiki-canvas-atlas` | `GET /skills/llmwiki-canvas-atlas.md` |
| Author a 2D layered & nested-zone system Architecture Atlas (`diagramType: "architecture"`) | `llmwiki-arch-atlas` | `GET /skills/llmwiki-arch-atlas.md` |
| Author a 1D end-to-end execution/data Flow Atlas (`diagramType: "flow"`) | `llmwiki-flow-atlas` | `GET /skills/llmwiki-flow-atlas.md` |
| Author a Left-to-Right Logical Wide Matrix Atlas (`diagramType: "matrix"`) | `llmwiki-matrix-atlas` | `GET /skills/llmwiki-matrix-atlas.md` |
| Find and repair vault defects | `llmwiki-lint` | `GET /skills/llmwiki-lint.md` |

Read the stage skill before starting its task; each one lists the exact payloads and the verification step.

## Hard rules

1. **Read space rules and existing pages before you write.** Before creating, editing, moving, ingesting, archiving, or organizing anything in a space, **MUST call `GET /api/v1/spaces/{id}/rules` (or MCP `space_rules`) and strictly follow its writing rules, document organization rules, purpose, and effective write policies**. Then check `GET /api/v1/search?mode=semantic` (inspect cosine similarity; fall back to keyword if degraded) and `GET /api/v1/documents?source_kind=wiki` to avoid semantic duplicates.
2. **One page, one truth.** Prefer `PATCH /api/v1/documents/{id}/content` (`edits[]` + `expected_version`/`expected_content_hash` or `If-Match`) for targeted edits; use `PUT /api/v1/documents/{id}/content` for full rewrites, and `POST /api/v1/documents/batch` (`dry_run: true` first) for multi-page changes.
3. **Frontmatter is mandatory** on wiki pages: `title`, `date` (`YYYY-MM-DD`), `type`; `status` is required for `experience`/`ledger`; include `confidence` (`high|medium|low`) and `sources`.
4. **No silent inventing.** If the vault lacks the evidence, say so and ingest a source instead of guessing; never present `draft`, `deprecated`, or archived pages as current truth.
5. **Confirm destructive changes.** Confirm with the user before deleting, overwriting, or bulk-modifying pages.
6. **Verify with lint after every batch** of page changes; do not report success while `GET /api/v1/lint` returns `severity: error` issues you caused.
7. **Never edit derived system state directly.** Use the document/settings/archive APIs.
8. **Report evidence, not activity**: list the paths you changed, the lint result, and the change set id when you rolled back.

## Response conventions

- Errors are `{"error": "message"}` with a 4xx/5xx status. `503` on `/api/v1/workspace` or ingest endpoints means the server has no vault configured — stop and report, do not retry in a loop.
- Lists return `[]`, never `null`.
- Ingest jobs return an id immediately; poll `GET /api/v1/ingest/jobs/{id}` (statuses `queued → running → succeeded|failed`) instead of assuming completion.
- `GET /api/v1/ingest/jobs` returns `{ jobs, total, counts }`, not a bare array. Filter with `status` (comma-separated `queued`, `running`, `succeeded`, `failed`, `cancelled`), `input_type`, and `q` (matches id, source path, and source ref). `limit` defaults to 50 and caps at 100; `offset` pages through `total`. `counts` is the unfiltered tally of every status.
- Every non-streaming request is cut off after 60s by the server's timeout middleware. A long `POST /api/v1/reindex` on a big vault can hit it — treat a timeout as "maybe still running", re-read state, and do not fire a second reindex blindly.
