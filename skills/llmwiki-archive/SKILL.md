---
name: llmwiki-archive
description: Manage raw files and multi-level folder trees in llmwiki Archives (markdown, html, image, video, audio, pdf, code) over HTTP API or MCP — upload/overwrite, browse, edit text with auto-promotion, link/unlink to Wiki pages, and trigger Wiki ingest from archived files.
license: MIT
metadata:
  author: llmwiki
  version: "1.0"
---

# llmwiki-archive

Archives store raw files and media independently from the Wiki abstraction layer (`wiki/`). `$LLMWIKI_URL` and auth (`Authorization: Bearer <token_or_api_key>`) come from the `llmwiki` entry skill.

## Folder Organization Rules

- **Read space rules first**: Before uploading files or creating archive folders, **MUST call `GET /api/v1/spaces/<space_id>/rules`** (or MCP `space_rules`) to follow the target space's writing and organization rules.
- **Knowledge-domain pyramid symmetry & inspect first**: Archive folders follow the same 2–4 level knowledge-domain pyramid as `wiki/` (e.g. `advertising/creative`, `system-network/proxy-dns`). Do **not** use content-type roots like `experience` or `knowledge` as folders — put `experience` / `knowledge` / `pitfall` in file `tags`. Always call `GET /api/v1/archives/tree` first and reuse existing folders.
- **Canonical kebab-case paths + human-readable `display_name`**: Folder paths must be lowercase English kebab-case (`^[a-z0-9]+(?:-[a-z0-9]+)*$`, max depth 4), and human-readable names (Simplified Chinese noun phrases in `zh` spaces) belong in `display_name` (never leave bare English slugs). When creating nested folders, create missing ancestors top-down or pass `ancestors[]` with `display_name` and `description` in `POST /api/v1/archives/folders`; when a matching `wiki_folders` entry exists, the server also inherits its `display_name` and `description`. Under `enforce` mode, unregistered folders and empty `display_name` are rejected; only `inbox` and system auto-ingest buckets are exempt.
- **Preserve original filenames**: Uploaded binary files and attachments keep their original filenames rather than being renamed to slugs.
- **Document boundaries**: When creating a folder with `POST /api/v1/archives/folders`, always fill `description` stating what belongs there and what does not.
- **Archive sovereignty**: Agents own the archive folder tree and files. Background wiki sync never relocates or deletes user/agent archive files.
- **Lightweight node attributes**: Files support `tags` (`string[]`), `metadata` (including optional `wiki_folder_hint` and `page_type_hint` to guide wiki organization without polluting source text), `sync_policy` (`inherit|auto|manual|ignore`), `sync_status` (`untracked|pending|review_pending|synced|dirty|failed|ignored`), and `last_review_id`. Folders support `sync_policy` (`inherit|auto|manual|ignore`), inherited from file → nearest ancestor folder → space `archive_default_sync_policy` → global default (`auto`).

## Storage model

- **Small files** (`size <= archive_inline_max_bytes`, default `131072` / 128 KB) are stored inline in PostgreSQL (`storage_backend = "db"`).
- **Large files** are stored in `local` (`<workspace>/.archive-blobs`) or `s3` (S3 / Aliyun OSS / MinIO).
- Editing a `db` file past the threshold via `PUT /api/v1/archives/files/:id/content` or `overwrite=true` automatically promotes it to external storage.
- HTML and SVG responses on `/raw` include `Content-Security-Policy: sandbox` and `X-Content-Type-Options: nosniff`.

## HTTP Endpoints

### Folder tree & folders

| Method & Path | Body / Query | Notes |
|---|---|---|
| `GET /api/v1/archives/tree` | `?folder=&kind=&q=` | Returns `{ folders, files }` filtered by optional `folder` subtree |
| `GET /api/v1/archives/search` | `?q=&kind=&folder=&match=&origin=&media_type=&unlinked_only=&limit=&offset=` | Searches `filename`, `title`, `relative_path`, and `searchable_text` (`fuzzy\|all_terms\|phrase\|regex`); returns `{ query, results, total, limit, offset, has_more }` |
| `POST /api/v1/archives/folders` | `{ path, display_name?, description?, sort_order?, exist_ok?, ancestors? }` | Creates folder (supports `ancestors[]` for missing parent metadata; inherits `display_name`/`description` from matching `wiki_folders`; `exist_ok: true` is idempotent) |
| `PATCH /api/v1/archives/folders` | `{ path, display_name?, description?, sort_order?, sync_policy? }` | Updates folder metadata & sync policy |
| `POST /api/v1/archives/folders/move` | `{ from_path, to_path, on_conflict?: "fail" \| "merge" }` | Moves/merges folder tree (`merge` rolls back with `409 conflicts[]` on filename collision) and refreshes linked Wiki refs |
| `DELETE /api/v1/archives/folders` | `?path=&mode=empty\|move_to_parent\|cascade&target_folder=` | `move_to_parent` preserves subfolder hierarchy; `cascade` deletes external blobs |

### Files (by ID or relative path)

| Method & Path | Body / Query | Notes |
|---|---|---|
| `POST /api/v1/archives/files` | `multipart/form-data` (`files`, `folder_path?`, `relative_paths?`, `overwrite?`, `sync?`) or `application/json` (`{ filename, folder_path?, content? \| content_base64?, title?, source_ref?, tags?, metadata?, sync_policy?, sync?, overwrite? }`) | Supports subtree `relative_paths`, lightweight node attrs, and debounced `archive_create` (`sync=auto\|now\|skip`) |
| `GET /api/v1/archives/files/:id` | — | Returns file metadata + `effective_sync_policy` + `wiki_documents` + `mirror_links` |
| `GET /api/v1/archives/files/by-path` | `?path=<relative_path>` | Lookup file metadata + `effective_sync_policy` + `wiki_documents` + `mirror_links` by path |
| `GET /api/v1/archives/files/:id/raw` | `Range` header, `?download=1` | Streams raw bytes (`200` / `206 Partial Content`) |
| `GET /api/v1/archives/files/by-path/raw` | `?path=<relative_path>&download=1` | Streams raw bytes by path |
| `PATCH /api/v1/archives/files/:id` | `{ folder_path?, filename?, title?, source_ref?, tags?, metadata?, sync_policy?, expected_sha256? }` | Move/rename (zero-LLM Wiki ref refresh) or update metadata/policy (triggers `archive_create` if unsynced enters `auto`) |
| `PUT /api/v1/archives/files/:id/content` | `{ content, expected_sha256?, sync? }` | Replace UTF-8 text content (`409` on sha256 mismatch); schedules debounced `archive_update`; returns `{ file, promoted, previous_backend, sync_result? }` |
| `PATCH /api/v1/archives/files/:id/content` | `{ edits, expected_sha256?, dry_run?, sync? }` | Atomic text patch (`replace`/`replace_lines`/`append`/`prepend`/`insert_after`) and debounced `archive_update` |
| `POST /api/v1/archives/files/batch-get` | `{ ids?, paths?, include_text? }` | Batch read metadata and optional UTF-8 text |
| `POST /api/v1/archives/files/bulk-move` | `{ items: [{ id?\|path?, folder_path?, filename? }], dry_run? }` | Pre-checks conflicts, moves files, and refreshes linked Wiki refs |
| `POST /api/v1/archives/files/bulk-delete` | `{ ids?, paths?, sync? }` | Deletes multiple archive files (hard or soft-queued `archive_delete`) |
| `POST /api/v1/archives/files/bulk-ingest` | `{ ids?, paths? }` | Queues ingest jobs for multiple archive files (already-synced/linked files automatically use `input_type: "archive_update"` to update linked Wiki pages in place; fresh files use `upload`) |
| `POST /api/v1/archives/files/bulk-link` | `{ action: "link"\|"unlink", items }` | Links/unlinks multiple archive files to Wiki documents |
| `DELETE /api/v1/archives/files/:id` | `?expected_sha256=&sync=auto\|now\|skip` | Hard-deletes unlinked/`manual`/`skip` files, or soft-deletes & queues `archive_delete` (archives sole-source pages, marks multi-source/manual-edited pages `stale`, then purges) |

### Wiki integration & ingest

| Method & Path | Body | Notes |
|---|---|---|
| `POST /api/v1/archives/files/:id/ingest` | `{ source_ref? }` | Queues a Wiki ingest job from an existing archive file (`201 { job, archive_file }`); already-synced or Wiki-linked archives emit `input_type: "archive_update"` (injecting linked Wiki pages & archive hints to update in place instead of duplicating) |
| `POST /api/v1/archives/reconcile-plan` | `{ dry_run?: boolean, source_prefixes?: string[] }` | Previews (`dry_run: true`, default) or executes (`dry_run: false`) symmetrical archive folder migration aligning legacy archive files (e.g. under `inbox/`) to their linked Wiki topic folders, atomically rewriting both Wiki content references and `document_reference_entries` |
| `POST /api/v1/documents/:id/archive-sources` | `{ archive_file_id? \| path?, relation? }` | Manually links an archive file to a Wiki document |
| `DELETE /api/v1/documents/:id/archive-sources/:archiveId` | — | Unlinks an archive file from a Wiki document |

### Storage settings & credentials

- `GET/PUT /api/v1/settings` manages `archive_inline_max_bytes`, `archive_storage_backend` (`local`/`s3`), `archive_local_dir`, and `archive_s3_*`.
- `POST /api/v1/settings/storage/check` tests local directory writability or S3 bucket reachability.
- **Credential boundary**: Agent API Keys can read/write all `/api/v1/archives/*` and `/api/v1/documents/*/archive-sources*` endpoints, but `PUT /api/v1/settings` returns `403` if `archive_s3_access_key_id` or `archive_s3_secret_access_key` is included.

## MCP Tools

- Readonly: `archive_list`, `archive_read`, `archive_search`
- Write (requires **Allow Remote MCP Writes** in Settings): `archive_mkdir`, `archive_upload`, `archive_update`, `archive_patch`, `archive_move`, `archive_delete`, `archive_link`, `archive_ingest`, `archive_batch`

## Examples

```bash
# Upload a file into docs/specs
curl -sS -X POST "$LLMWIKI_URL/api/v1/archives/files" \
  -H "Authorization: Bearer $LLMWIKI_TOKEN" \
  -F "folder_path=docs/specs" \
  -F "files=@./spec.md"

# Read metadata by path, then queue Wiki ingest
curl -sS "$LLMWIKI_URL/api/v1/archives/files/by-path?path=docs/specs/spec.md" \
  -H "Authorization: Bearer $LLMWIKI_TOKEN"

curl -sS -X POST "$LLMWIKI_URL/api/v1/archives/files/<archive_id>/ingest" \
  -H "Authorization: Bearer $LLMWIKI_TOKEN" \
  -H "Content-Type: application/json" -d '{}'
```

### Minimal JSON Payloads (Archive Upload & Wiki Source Binding)

- **`POST /api/v1/archives/files`** (JSON upload; read the created ID from `archive_file.id` or top-level `id`):

```json
{
  "folder_path": "orders/checkout",
  "filename": "checkout-spec-2026-01-15.md",
  "title": "Checkout Original Spec",
  "content": "# Raw Spec\n...",
  "media_type": "text/markdown",
  "source_ref": "manual-archive",
  "sync": "skip",
  "sync_policy": "ignore",
  "tags": ["orders", "spec"],
  "overwrite": true
}
```

- **`POST /api/v1/documents/:id/archive-sources`** (bind an archive file as a formal source of a Wiki page; recognized by `GET /api/v1/lint`):

```json
{
  "archive_file_id": "<archive_file_id>",
  "relation": "source"
}
```
