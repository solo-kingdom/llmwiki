---
name: llmwiki-lint
description: Audit and repair an llmwiki vault over HTTP — read lint findings by severity, trace each one to its page, fix it through the document API, then reindex and prove the vault is clean. Use when the user asks for a health check, wants broken links or orphans cleaned up, or a lint run reports errors.
license: MIT
metadata:
  author: llmwiki
  version: "2.0"
---

# llmwiki-lint

Lint is read-only: it reports what is wrong. Repair happens through `llmwiki-organize` endpoints. `$LLMWIKI_URL` and auth come from the `llmwiki` entry skill.

## Run it

```bash
curl -fsS "${AUTH[@]}" "$LLMWIKI_URL/api/v1/lint"
```

```json
{
  "issues": [
    {"severity": "error", "code": "dead_link", "path": "wiki/concepts/attention.md", "message": "死链：目标不存在 \"entities/transformer\""}
  ],
  "stats": {"page_count": 42, "source_count": 7, "last_updated": "…"},
  "checked_at": "…"
}
```

Severities: `error` (breaks navigation, indexing or the page contract), `warning` (structure drift that a human may accept), `info` (advisory). Start a sweep with `python3 -c` / `jq` to group by `code` — fixing twenty of one code is usually one cause. In the Web UI, operators can also triage all three domains interactively at `/lint` (supports `?code=<rule>` deep links, batch AI organize sessions, and archive folder reconciliation).

## Codes and repairs

| Code | Severity | Meaning | Repair |
|---|---|---|---|
| `missing_frontmatter` | error | `title`, `date` or `type` absent in a typed page | `PUT /documents/{id}/content` with a complete frontmatter block |
| `type_dir_mismatch` | error | `type` disagrees with a legacy directory (`wiki/sources/` or legacy type root) | decide which is right; usually move via `POST /documents/{id}/move` (preserves `document_id` and history), otherwise fix `type` |
| `dead_link` | error | `[[target]]` resolves to nothing | create the target page, or repoint the link to the page that exists |
| `misplaced_wiki_page` | warning | business page sits at `wiki/*.md` | move it into a topic folder via `POST /documents/{id}/move`; business pages belong under `wiki/<domain>/<group>/...` |
| `legacy_type_root` | warning/error | active page still resides under legacy type roots (`concepts/`, `entities/`, etc.); `error` under `enforce` | move to a topic folder via `POST /documents/{id}/move` (preserves `document_id` and rewrites links) |
| `global_duplicate_page` | error | cross-folder collision on normalized title, filename, or alias | pick one canonical page, merge unique facts, repoint backlinks, delete the redundant page |
| `folder_metadata_missing` | warning | wiki or archive folder lacks human-readable `display_name` (or uses bare English slug) or boundary `description` | update folder metadata via `PATCH /folders` or `PATCH /archives/folders` |
| `folder_fanout` / `topic_depth_exceeded` | warning/error | folder is over-crowded, sparse, or exceeds depth limit | review taxonomy manually; do not auto-split solely by count |
| `filename_noncanonical` / `non_canonical_path` | warning/error | archive/wiki folder or filename violates lowercase English kebab-case rules | rename/move to lowercase English kebab-case (`display_name` / `title` holds localized names) |
| `experience_shape_mismatch` | warning | `concept` page body actually describes a troubleshooting experience | reclassify as `experience` and add required experience frontmatter |
| `redaction_term_hit` | warning | active page hits a space `redaction_terms` pattern | verify whether the sensitive term should be replaced with `<REDACTED>` or kept inside the private space |
| `orphan_page` | warning | no other active wiki page links here | link it from a related page in the same topic folder |
| `duplicate_page` | warning | two pages in one dir share a normalized filename | merge into one, repoint inbound links, delete the loser |
| `entity_concept_coupling` | warning | a concept page's title is bound to one entity | rename/generalize the concept and link the entity case as `[[entities/…]]` |
| `confidence_invalid` / `confidence_missing` | error / warning | invalid or missing `confidence` on active page | set `high`/`medium`/`low` |
| `verification_missing` | error | `high` missing `last_verified` or `validated` experience missing dates | add `last_verified` / `review_after` |
| `date_invalid` | error | non-ISO or invalid calendar date | fix to `YYYY-MM-DD` |
| `archive_metadata_invalid` | error | unpaired `archived_at` / `archive_reason` / `superseded_by` | use `/archive` or `/reopen` |
| `kind_invalid` / `experience_status_invalid` | error | invalid `kind` or `experience.status` | fix enum value |
| `ambiguous_link` | error | short link matches multiple pages | use path-qualified `[[folder/slug]]` |
| `symptoms_missing` / `pattern_instances_insufficient` | warning | `pitfall`/`pattern` missing `symptoms`, or `pattern` has `< 2` active pitfalls | add `symptoms` or link instances |
| `review_overdue` / `archived_reference` | warning | past `review_after` / active page links to archived page | re-verify or update link |
| `mirror_dangling_link` | error | Wiki `[[blueprint:...]]` link or `mirror_links` record points to a deleted/archived/missing Wiki, Archive, or Mirror item | fix or remove the broken `[[blueprint:...]]` reference, or clean up the stale `mirror_links` entry via `DELETE /api/v1/mirror/items/:id/links/:linkId` |
| `mirror_verification_overdue` | warning | verified Blueprint item exceeds 90 days since `verified_at`, or `draft` item stays unverified > 30 days | re-verify against current system state and update `status` / `verified_at` via `PATCH /api/v1/mirror/items/:id` |
| `mirror_flow_dangling_ref` | warning | Flow Atlas node/config `refItemId` points to a deleted or missing Blueprint registry item | re-bind `refItemId` to the active registry item or re-import the updated flow spec |
| `mirror_item_uncategorized` / `mirror_folder_metadata_missing` / `mirror_orphan_folder` | warning / error | Blueprint registry item lacks a registered `folder_path`, or a Blueprint folder lacks `display_name`/`description` or points to an unregistered folder | register missing folders with `POST /api/v1/mirror/folders` and update `folder_path` / metadata |

A freshly initialized PostgreSQL workspace lints clean.

Topic folders do not determine `page_type`; only legacy type roots and `wiki/sources/` retain compatibility inference. `date` is validated as `YYYY-MM-DD`, and `redaction_terms` matches are flagged as `redaction_term_hit` warnings.

`page_count` / `source_count` in `stats` are the fastest sanity check after a bulk import to verify active PostgreSQL document counts.

## Sweep protocol

1. `GET /lint`. If `issues` is empty, report the stats and stop — do not "improve" pages nobody asked about.
2. Group by `code`; pick the code with the largest count and a mechanical fix (frontmatter and dates first — they are cheap and unambiguous).
3. Resolve `path` to a document: `GET /documents?source_kind=wiki&exclude_hidden=true`, match `relative_path`, or `GET /api/v1/search?q=<filename>`. Then `GET /documents/{id}/content`.
4. Fix with `PUT /documents/{id}/content` (full body) — the only write that keeps file and index in sync. Structural moves follow `llmwiki-organize`.
5. After each batch: `POST /api/v1/reindex`, then `GET /lint` again and diff the issue list. Count going *up* means your fix introduced something (usually a link you forgot to repoint).
6. Stop when the remaining issues are ones only the user can decide (for example: two pages that both look correct and need a subject-matter call). Report them with paths instead of guessing.

## Report

Give: issues by severity before → after, the files changed, anything deliberately left, and the commands to reproduce. Quote exact `code` values and paths so the user can re-check. If the user asked to roll back, include the change set id.

## Never

- Edit derived state directly to silence a finding.
- Delete a page with inbound links before repointing them.
- Mass-delete "orphans" — an orphan is often a page that simply needs one link, and deleting user knowledge to make a number go down is not a fix.
- Claim a clean vault without a post-fix `GET /lint`.
