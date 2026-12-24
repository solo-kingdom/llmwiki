---
name: llmwiki-mirror
description: Build and maintain a system digital twin in llmwiki Mirror (1 Space = 1 Mirror): 1 leading Free Canvas dimension (canvas: independent reusable/nestable module entities for exploring multi-project business logic) + 2 interactive Atlas dimensions (architecture, flows) + 5 structured spec registries (entities, enums, configs, data, interfaces), built-in server-side auto-layout & validation, declarative batch import, semantic/hybrid search, and Chat integration.
license: MIT
metadata:
  author: llmwiki
  version: "4.0"
---

# llmwiki-mirror

Mirror is llmwiki's **As-Is system blueprint & structured spec registry** workbench. Each Space maps 1:1 to a Mirror (`mirror_enabled: true`). When `mirror_enabled` is `false`, all Mirror write APIs and MCP write tools reject requests (`403` / error) and Chat skips Mirror context injection, while read-only queries remain available.

## Hard Boundary with Wiki

- **Mirror**: As-Is interactive Atlas diagrams (`architecture`, `flows`) and machine-addressable structured registries (`entities`, `enums`, `configs`, `data`, `interfaces`) that live-hydrate into atlases. Keep `markdown_body` brief.
- **Wiki**: Narrative knowledge, terminology/ID conventions, long-form business rule explanations, architecture design docs / ADRs, single-service profiles, troubleshooting, pitfalls, and comparisons. Reference registered Blueprint items directly in Wiki prose using `[[blueprint:<category>/<slug>]]` (or `[[blueprint:<category>/<slug>|alias]]`) instead of copying full field/enum/config tables into Wiki. On Wiki create/update/batch writes, inline `[[blueprint:...]]` links auto-sync into `mirror_links` (`target_type: "wiki_document"`, `meta.note: "auto:wikilink"`) while preserving manual links, expose reverse `mirror_links[]` on Wiki reads, and cascade-prune on link removal or page deletion; explicit links can also be managed via `mirror_links` (`target_type: "wiki_document"`).
- Mirror items are embedded asynchronously (`mirror_embeddings`) and surfaced in unified hybrid search (`scope=mirror|all`) and Chat (`ContextResolver` + `mirror_read`), so never duplicate content into Wiki for searchability.

## Semantic Admission Gate for `architecture`

Before writing to `architecture`, **verify that the content genuinely belongs in an architecture diagram** — never place prose docs or single-service cards under `architecture` just because the topic mentions architecture:

| Content Type | Allow in `architecture`? | Correct Destination |
| --- | --- | --- |
| System/subdomain topology, layers, nested zones, service boundaries & component dependencies (≥2 components with edges, containment, or multi-lane/service boundaries) | **✅ Yes** | `POST /api/v1/mirror/flows/import-spec` (`target_category: "architecture"`) |
| Single service/module card, repo pointer, or deployment note | **❌ Reject** | Keep inline in a diagram's `services[]` box or write to **Wiki** |
| Narrative architecture doc, RFC/ADR, design proposal, long prose | **❌ Reject** | Write to **Wiki** and link via `mirror_links` |
| Step-by-step end-to-end request/data execution flow | **❌ Reject** | Write to **`flows`** |
| Domain object schemas, enums, configs, physical tables, API contracts | **❌ Reject** | Write to the 5 registries (`entities`/`enums`/`configs`/`data`/`interfaces`) |

> All write paths (`POST/PATCH /api/v1/mirror/items`, `POST /api/v1/mirror/items/batch`, `import-spec`, MCP `mirror_upsert`) strictly reject missing/empty `spec`, `< 2` nodes (including single-service cards and `node_legacy` stubs), and isolated nodes with no topology structure.

## Fixed 8 Dimensions (1 Free Canvas + 2 Atlases + 5 Registries)

| Group | Category | Chinese | Purpose |
| --- | --- | --- | --- |
| Canvas | `canvas` | 画布 | **Leading dimension**: Independent business module entities with recursive freeform canvases, cross-canvas references (`card`), inline nesting (`nested`), project folder grouping & dynamic drill-down |
| Atlas | `architecture` | 架构 | Hierarchical interactive Atlas (2D Architecture Atlas or 1D subsystem view) for system/subdomain/service architecture with drill-down & asset links |
| Atlas | `flows` | 流程 | Hierarchical interactive Flow Atlas for end-to-end business/data flows with step-level detail & live asset hydration |
| Registry | `entities` | 实体 | Domain objects, Proto/Struct schemas, multi-layer `storage[]`, and `fields[]` |
| Registry | `enums` | 枚举 | Status/type codes, value matrices, cross-enum collision warnings |
| Registry | `configs` | 配置 | Dynamic rules, config tables, switches & full raw content (>16-line JSON collapsible tree search) |
| Registry | `data` | 数据 | Physical tables, field lineage ledgers, real samples, combination matrices |
| Registry | `interfaces` | 接口 | External protocols & internal HTTP/gRPC/RPC/MQ contracts |

## Choosing the Right Diagram Paradigm (Smart Router)

Before drafting a spec, choose among llmwiki's **three built-in authoring skills** based on the actual shape of the system — never force a multi-axis architecture into a 1D ribbon, never flatten a step-by-step execution pipeline into static boxes, and never cram dozens of input-type × config × enum combinations into unreadable prose cards:

| Scenario / Visual Goal | Paradigm (`category` / `meta.diagramType`) | Built-in Authoring Skill | Typical `target_category` |
| --- | --- | --- | --- |
| Map complete business logic across one or multiple projects as independent reusable module entities with cross-canvas references, inline recursive nesting, project grouping & exploratory roaming | **`canvas` (Free Canvas & Composable Modules)** | **`llmwiki-canvas-atlas`** (`GET /skills/llmwiki-canvas-atlas.md`) | `canvas` |
| Complex multi-axis system panorama divisible by runtime layers (Online / Nearline / Offline, Control / Data / Infra) × business domains (e.g., Supply / Core Engine / Tracking / DW / MLOps), multi-entry topology, bidirectional RPCs & cross-layer feedback loops | **`"architecture"`** (2D layered & nested-zone sand-table) | **`llmwiki-arch-atlas`** (`GET /skills/llmwiki-arch-atlas.md`) | `architecture` |
| Single-spine left→right end-to-end request, data pipeline, or state machine where indented `flow[]` steps, tri-color `uses[]`, pseudocode, and before/after data samples matter most | **`"flow"`** (1D stage swimlanes + single-service boxes) | **`llmwiki-flow-atlas`** (`GET /skills/llmwiki-flow-atlas.md`) | `flows` (or linear pipeline under `architecture`) |
| Many input types × stages × configs × enum/template pools where readers must trace **left-to-right across a row**, inspect conversion rules & matched config excerpts via `⇄` bridge modals, and optionally explore cross-column linkage or PM governance (drift/coupling/SOP/refactor) | **`"matrix"`** (Frozen-column Logical Wide Matrix + conversion bridges) | **`llmwiki-matrix-atlas`** (`GET /skills/llmwiki-matrix-atlas.md`) | `flows` (companion to an E2E Flow Atlas) |

**Rule of thumb**: Read `llmwiki-arch-atlas` for L0/L1 system architectures; `llmwiki-flow-atlas` for step-by-step execution flows; `llmwiki-matrix-atlas` for wide entity/config/enum transformation tables. All three share the exact same JSON base contract, live asset hydration (`refItemId`), `configs{}` deduplication, and `drillDownFlowId` navigation.

## Self-Contained Authoring & Built-In Auto-Layout Workflow

llmwiki is completely self-contained — **no external scripts or layout tools are required**. Author logical topology first, preview deterministic layout & validation via llmwiki's built-in engine, then import:

1. **Read Space rules & existing Mirror tree first**:
   - Call `GET /api/v1/spaces/<space_id>/rules` + `GET /api/v1/mirror/tree` (or MCP `space_rules` + `mirror_tree`).
   - Under `enforce` policy, ensure target lowercase kebab-case folders exist for any extracted registry items (`entities`/`enums`/`configs`/`data`/`interfaces`); create missing folders top-down via `POST /api/v1/mirror/folders` with human-readable `display_name` and `description`.
2. **Pick paradigm & read its built-in skill**:
   - Multi-axis layered architecture → `GET /skills/llmwiki-arch-atlas.md` (`meta.diagramType: "architecture"`).
   - End-to-end execution/data pipeline → `GET /skills/llmwiki-flow-atlas.md` (`meta.diagramType: "flow"`).
   - Left-to-right entity/config/enum logical wide matrix → `GET /skills/llmwiki-matrix-atlas.md` (`meta.diagramType: "matrix"`).
   - Choose `meta.mode`: `standard` (default, crisp overview) or `deep` (exhaustive archive).
3. **Author logical topology only (omit pixel coordinates)**:
   - Omit `meta.width`/`height`, `lanes[].x/y/w/h`, `nodes[].x/y/w/h`, and `edges[].points/labelPos`.
   - For `"architecture"`, declare `lanes[]` with `role` (`"layer"` | `"zone"` | `"infra"`), `parent`, `band`, `col`, `colSpan`, `rowSpan`, `direction`, `gridCols`, `subtitle`, plus semantic `edges[]` (`edgeKind`: `"sync"` | `"async"` | `"feedback"` | `"control"`, `bidirectional`).
   - For `"flow"`, declare left-to-right `lanes[]`, single-service `services[]`, `nodes[]` (`lane`, optional `col`/`tier`/`order`/`parent`), `spine[]`, and `flow[]`/`pseudocode`.
   - Maintain strict hygiene: deduplicate configs in top-level `configs{}` with `<redacted>` for all credentials, normalize concept names, and wire `drillDownFlowId` to existing L1 flows/sub-architectures where available.
4. **Preview built-in deterministic layout & validation**:
   - Call `POST /api/v1/mirror/flows/layout` (or MCP `mirror_layout_spec`) with `{ spec, force_layout?: boolean }` to inspect materialized geometry (`meta.width`/`height`, aspect ratio, lane/node boxes, routed edge points) and validation errors/warnings without persisting.
   - Or call `POST /api/v1/mirror/flows/validate` with `{ spec, auto_layout: true }`.
5. **Dry-run & import into Mirror**:
   - Call `POST /api/v1/mirror/flows/import-spec` (or MCP `mirror_import_flow_spec`) with `dry_run: true` first (`auto_layout` defaults to `true` whenever coordinates are omitted; pass `force_layout: true` to recompute all coordinates).
   - Pass `target_category: "architecture"` or `"flows"`, plus `folder_path` / `asset_folder_path` (and optional `asset_folders` map or per-entry `folder_path` for shared assets).
   - Confirm `valid: true`, zero errors, clean asset placement, then repeat with `dry_run: false`.
   - In the Web UI Spec Editor, users can also click **Auto Layout** at any time to re-run the same server-side layout engine on edited specs.

## HTTP API (`/api/v1/mirror/*`)

Always pass `X-LLMWiki-Space: <space_id>` (or `?space=<space_id>`), and read `GET /api/v1/spaces/<space_id>/rules` + `GET /api/v1/mirror/tree` (or MCP `space_rules` + `mirror_tree`) before writing or importing into Mirror.

- `GET /api/v1/mirror/overview` — counts across all 7 dimensions, top-level architectures & flows, recent updates
- `GET /api/v1/mirror/tree` — full directory tree (folders + items, including `parent_flow_id` hierarchy for both `architecture` and `flows`)
- `GET /api/v1/mirror/search?q=&mode=hybrid|keyword|semantic&category=&status=&folder=&tag=` — hybrid/semantic/keyword search within Mirror (or `GET /api/v1/search?scope=mirror|all`)
- `POST/PATCH/DELETE /api/v1/mirror/folders`, `POST /api/v1/mirror/folders/move` — manage subfolders under the 7 fixed roots (`enforce` requires lowercase kebab-case segments and non-empty human-readable `display_name`)
- `GET/POST /api/v1/mirror/items`, `GET /api/v1/mirror/items/by-slug?category=&slug=`, `GET/PATCH/DELETE /api/v1/mirror/items/:id` (`?resolve=1` hydrates atlas asset refs, lazy `drillDownFlowSlug` targets, breadcrumbs, child atlases, and backlinks; `PATCH` supports `expected_version`; `enforce` requires a registered `folder_path` on the 5 registry categories)
- `POST /api/v1/mirror/items/batch-get`, `POST /api/v1/mirror/items/batch` (`dry_run: true` supported)
- `GET /api/v1/mirror/items/:id/references`, `POST/DELETE /api/v1/mirror/items/:id/links*`
  - Create link request body: `{ target_type: "mirror_item" | "wiki_document" | "archive_file", target_id: "<uuid>", relation: "documented_by" | "references" | ..., meta?: {} }` (field name is **`relation`**, not `link_type`)
- `POST /api/v1/mirror/canvas/layout` — pure read-only Free Canvas deterministic auto-layout & validation (`{ payload, force_layout? }` → `{ payload, layout_applied, validation }`)
- `POST /api/v1/mirror/canvas/import` — declaratively batch-import `1..100` interconnected Free Canvas module entities (`dry_run`, forward `targetSlug` resolution, space-wide nesting cycle checks, auto-layout & `mirror_links` sync)
- `POST /api/v1/mirror/flows/layout` — pure read-only built-in 1D Flow / 2D Architecture auto-layout + paradigm-aware validation (`{ spec, force_layout? }` → `{ spec, layout_applied, diagram_type, validation }`)
- `POST /api/v1/mirror/flows/validate` — validate a logical or coordinate-materialized spec (`auto_layout`, `force_layout`, secret leak check, paradigm- & `meta.mode`-aware quality warnings)
- `POST /api/v1/mirror/flows/import-spec` — auto-layout (when coords omitted or `force_layout: true`), validate (including folder placement), deduplicate & extract configs/entities/enums/data/interfaces, bind `refItemId`, resolve `parent_flow_slug` and node `drillDownFlowSlug`, and persist into `target_category` (`flows` or `architecture`).
  - Single request body: `{ spec, target_category?, slug?, title?, subtitle?, plain?, parent_flow_id?, parent_flow_slug?, folder_path?, asset_folder_path?, asset_folders?, status?, verified_at?, tags?, extract_assets?, conflict_strategy?: "reuse"|"update"|"skip", dry_run?, auto_layout?, force_layout?, documented_by?, archive_file_id?, auto_archive? }` (`plain` is preserved when explicitly provided and falls back to `subtitle`/`spec.meta.subtitle` only when empty; `archive_file_id` links an existing archive file or `auto_archive: true` stores the spec JSON in Archives with a `sourced_from` link).
  - Single response shape (`200` on `dry_run`, `201` on persist): `{ dry_run, layout_applied, validation, flow_item, archive_file_id?, actions, linked_documents?, summary }` — the persisted atlas record is at top-level **`flow_item`** (`flow_item.id`, not `flow` or `item`).
  - Batch request body: `{ flows: [ <single_item>, ... ], ...sharedDefaults }` (1–50 items) imports L0 + L1 trees in one call with automatic two-pass resolution of forward `parent_flow_slug` and node `drillDownFlowSlug` references; returns `{ dry_run, valid, items, summary }`.

## MCP Tools

- Read-only (`r`): `mirror_tree`, `mirror_read` (`resolve=true, depth=1..4` for recursive `canvas` hydration), `mirror_search` (`mode: hybrid|keyword|semantic`), `mirror_references`, `mirror_layout_spec`, `mirror_layout_canvas`
- Read-write (`rw`): `mirror_upsert`, `mirror_delete`, `mirror_folder`, `mirror_link`, `mirror_import_flow_spec` (`target_category: flows|architecture`, built-in `auto_layout`/`force_layout`), `mirror_import_canvas`
