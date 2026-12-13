# Three-Domain Architecture: Archives, Wiki, and Blueprint (Mirror)

`llmwiki` organizes every knowledge space into **three complementary domains** with strict ownership boundaries, bidirectional cross-domain links, an anti-double-write contract, and an automated self-healing governance loop.

```
┌────────────────────────────────────────────────────────────────────────────┐
│                               Knowledge Space                              │
│                                                                            │
│   ┌──────────────────┐     archive_sources      ┌──────────────────────┐   │
│   │     Archives     │ ◄──────────────────────► │         Wiki         │   │
│   │  Raw primary     │   archive_create /       │  Narrative knowledge │   │
│   │  sources & media │   archive_update sync    │  concepts, ADRs,     │   │
│   └────────┬─────────┘                          │  experiences, guides │   │
│            │                                    └──────────┬───────────┘   │
│            │ mirror_links (sourced_from)                   │               │
│            │ import-spec (archive_file_id /                │ [[blueprint:  │
│            │ auto_archive)                                 │  cat/slug]]   │
│            ▼                                               ▼ auto-sync     │
│   ┌────────────────────────────────────────────────────────────────────┐   │
│   │                         Blueprint (Mirror)                         │   │
│   │  2 Flow Atlas topologies (architecture, flows)                     │   │
│   │  5 Structured registries (entities, enums, configs, data, ifaces)  │   │
│   └────────────────────────────────────────────────────────────────────┘   │
│                                                                            │
│   Unified Hybrid Search (scope=all) · Three-Domain Graph · /lint Governance│
└────────────────────────────────────────────────────────────────────────────┘
```

## 1. Hard Boundaries Across the Three Domains

| Domain | Storage & Identity | What Belongs Here | What Does NOT Belong Here |
| --- | --- | --- | --- |
| **Archives** (`/archives`) | `archive_files` + `archive_folders` (inline DB for small files; local disk or S3-compatible object storage for large blobs) | Unmodified primary sources: PDFs, slide decks, screenshots, meeting transcripts, exported specs, media files, raw logs. Agents and users retain full folder & filename sovereignty. | Distilled prose summaries or manual edits meant to replace Wiki knowledge pages. |
| **Wiki** (`/wiki`) | `documents` + `wiki_folders` + PostgreSQL revision history & change sets | Narrative, evolving knowledge: domain concepts, architecture decision records (ADRs), troubleshooting experiences, pitfalls, patterns, comparisons, onboarding guides, and synthesis pages. | Full copies of raw binary sources, or verbatim multi-page field/enum/config tables already registered in Blueprint. |
| **Blueprint / Mirror** (`/mirror`) | `mirror_items` + `mirror_folders` + `mirror_links` (enabled per space via `mirror_enabled: true`) | **As-Is** system digital twin: 2 interactive Flow Atlas topologies (`architecture`, `flows`) and 5 machine-addressable structured registries (`entities`, `enums`, `configs`, `data`, `interfaces`). | Long-form design proposals, RFC/ADR narratives, single-service prose cards, or troubleshooting war stories. |

### Folder Organization Symmetry

- Both **Wiki** and **Archives** follow a 2–4 level **knowledge-domain pyramid** using canonical lowercase English kebab-case paths (for example `backend/storage`, `networking/dns`) paired with human-readable `display_name` and boundary `description`.
- Content types (`concept`, `experience`, `pitfall`, `ledger`) belong in frontmatter `type`/`kind` or archive `tags`, never as top-level folder roots.
- Blueprint's 5 structured registries mirror the same canonical kebab-case subfolder convention under the 7 fixed category roots.

## 2. Bidirectional Cross-Domain Linking

Every pair of domains is connected through explicit, queryable links so readers and AI agents can traverse from raw evidence → narrative explanation → structured specification and back:

1. **Archives ↔ Wiki (`archive_sources`)**:
   - Ingest jobs record provenance links between archive files and generated/updated Wiki documents (`POST/DELETE /api/v1/documents/:id/archive-sources`).
   - Reading an Archive file returns `wiki_documents[]`; reading a Wiki document returns `archive_sources[]` (including sync status so stale/dirty sources are surfaced directly in the reader banner).
2. **Wiki ↔ Blueprint (`[[blueprint:<category>/<slug>]]` + `mirror_links`)**:
   - Wiki pages reference Blueprint items inline using `[[blueprint:<category>/<slug>]]` or `[[blueprint:<category>/<slug>|Display Alias]]` (legacy alias `[[mirror:...]]` is also parsed).
   - On every Wiki create, update, or batch write, the backend extracts inline `[[blueprint:...]]` references outside code fences/inline code and **automatically synchronizes** `mirror_links` (`target_type: "wiki_document"`, `meta.note: "auto:wikilink"`):
     - Newly added inline links create `mirror_links` entries.
     - Removed inline links prune auto-generated links while **preserving manual links**.
     - Deleting a Wiki page cascades cleanup cleanly.
   - Wiki documents return reverse `mirror_links[]`, and the Web UI renders inline Blueprint links as interactive purple capsules with hover preview cards.
3. **Archives ↔ Blueprint (`mirror_links` with `relation: "sourced_from"`)**:
   - `POST /api/v1/mirror/flows/import-spec` accepts `archive_file_id` (bind an existing archived spec file) or `auto_archive: true` (persist the imported `flow-spec.json` into Archives and bind it automatically).
   - Archive file details return reverse `mirror_links[]`.
   - When an Archive linked to a Blueprint item is updated, `sync_scheduler` flags the update (`archive_update_mirror_review`) instead of blindly overwriting Wiki prose, protecting Blueprint-sourced specs from accidental drift.

## 3. Anti-Double-Write Contract

Duplicating the same facts across domains creates immediate drift. `llmwiki` enforces a single source of truth per artifact class:

- **Structured definitions live once in Blueprint**: Entity field tables, enum code tables, raw config payloads, physical table schemas, and interface contracts are stored in Blueprint registries. Wiki pages reference them via `[[blueprint:<category>/<slug>]]` and focus exclusively on design rationale, trade-offs, operational caveats, and troubleshooting narratives.
- **Raw sources live once in Archives**: Binary files and unedited source snapshots remain in Archives under user/agent sovereignty. Background Wiki sync never moves or deletes user archive files.
- **Incremental Wiki updates instead of duplicate pages**: Re-syncing an already-linked or previously synced archive (`POST /api/v1/archives/files/:id/ingest`, `bulk-ingest`, or debounced edits) emits `input_type: "archive_update"` and injects existing linked Wiki documents plus `wiki_folder_hint` / `page_type_hint` into the analysis prompt so existing pages are updated in place.
- **Shared search & Chat injection removes the incentive to duplicate**: Blueprint items (`mirror_embeddings`) and Archives (`searchable_text`) participate directly in unified search (`GET /api/v1/search?scope=all`) and Chat context retrieval (`mirror_read`, `archive_search`), so content never needs to be copied into Wiki solely for discoverability.

## 4. Unified Retrieval & Self-Healing Governance Loop

1. **Cross-Domain Hybrid Search**:
   - `GET /api/v1/search?scope=all&mode=hybrid` queries Wiki, Blueprint, and Archives in parallel, returning domain-specific lists plus a normalized `unified_results` list ranked across domains.
   - Hits recalled by both lexical and vector signals carry `match_type: "hybrid"`.
   - Query embedding generation enforces a short timeout with zero retries; if the embedding provider is slow or unavailable, search degrades immediately to keyword mode with an explicit `degraded_reason` rather than blocking interactive `⌘K` queries.
2. **Cross-Domain Knowledge Graph (`/wiki/graph`)**:
   - Visualizes Wiki documents alongside optional Blueprint (`mirror`) and Archive (`archives`) nodes and cross-domain edges, with orphan highlighting (`?orphans=1`) and multi-hop neighborhood inspection.
3. **Continuous Lint & Self-Healing (`/lint`)**:
   - `GET /api/v1/lint` audits all three domains in one pass, covering Wiki integrity (`dead_link`, `ambiguous_link`, `orphan_page`, `review_overdue`, `misplaced_wiki_page`, `folder_metadata_missing`) and Blueprint health:
     - `mirror_dangling_link` (`error`): Wiki `[[blueprint:...]]` link or `mirror_links` record points to a deleted/missing target.
     - `mirror_flow_dangling_ref` (`warning`): Flow Atlas node or config `refItemId` references a deleted/missing registry item.
     - `mirror_verification_overdue` (`warning`): Verified Blueprint item exceeds its 90-day verification window, or a `draft` item stays unverified for more than 30 days.
     - `mirror_item_uncategorized` / `mirror_folder_metadata_missing` / `mirror_orphan_folder`: Blueprint folder placement and metadata hygiene.
   - From the `/lint` workbench, operators can jump straight to offending items, select batches of issues to launch an AI `organize` Chat session, or run **Archive Symmetry Reconciliation** (`POST /api/v1/archives/reconcile-plan` with `dry_run: true/false`) to migrate legacy archive files into folders matching their linked Wiki topics while atomically rewriting both Wiki body links and `document_reference_entries`.
4. **Closed-Loop Human-in-the-Loop Evolution**:
   - **Chat → Distill / Review → Timeline**: Insights explored in Chat can be distilled directly into a Wiki page or archived into a structured review plan (`/reviews/:id`), inspected as a structured file checklist (`plan_json`) or Markdown diff, approved into versioned PostgreSQL change sets (`/timeline?change=<id>`), and rolled back safely when needed.
