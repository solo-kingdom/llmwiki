---
name: llmwiki-mirror
description: Build and maintain a system digital twin in llmwiki Mirror (1 Space = 1 Mirror): 2 hierarchical Flow Atlas dimensions (architecture, flows) + 5 structured spec registries (entities, enums, configs, data, interfaces), flow-atlas standard/deep authoring & auto-layout workflow, flow-spec.json dedup import, semantic/hybrid search, and Chat integration.
license: MIT
metadata:
  author: llmwiki
  version: "2.1"
---

# llmwiki-mirror

Mirror is llmwiki's **As-Is system blueprint & structured spec registry** workbench. Each Space maps 1:1 to a Mirror (`mirror_enabled: true`). When `mirror_enabled` is `false`, all Mirror write APIs and MCP write tools reject requests (`403` / error) and Chat skips Mirror context injection, while read-only queries remain available.

## Hard Boundary with Wiki

- **Mirror**: As-Is interactive Flow Atlas diagrams (`architecture`, `flows`) and machine-addressable structured registries (`entities`, `enums`, `configs`, `data`, `interfaces`) that live-hydrate into atlases. Keep `markdown_body` brief.
- **Wiki**: Narrative knowledge, terminology/ID conventions, long-form business rule explanations, architecture design docs / ADRs, single-service profiles, troubleshooting, pitfalls, and comparisons. Reference registered Blueprint items directly in Wiki prose using `[[blueprint:<category>/<slug>]]` (or `[[blueprint:<category>/<slug>|alias]]`) instead of copying full field/enum/config tables into Wiki. On Wiki create/update/batch writes, inline `[[blueprint:...]]` links auto-sync into `mirror_links` (`target_type: "wiki_document"`, `meta.note: "auto:wikilink"`) while preserving manual links, expose reverse `mirror_links[]` on Wiki reads, and cascade-prune on link removal or page deletion.
- Mirror items are embedded asynchronously (`mirror_embeddings`) and surfaced in unified hybrid search (`scope=mirror|all`) and Chat (`ContextResolver` + `mirror_read`), so never duplicate content into Wiki for searchability.

## Semantic Admission Gate for `architecture`

Before writing to `architecture`, **verify that the content genuinely belongs in an architecture diagram** — never place prose docs or single-service cards under `architecture` just because the topic mentions architecture:

| Content Type | Allow in `architecture`? | Correct Destination |
| --- | --- | --- |
| System/subdomain topology, layers, service boundaries & component dependencies (≥2 components with edges, containment, or multi-lane/service boundaries) | **✅ Yes** | `POST /api/v1/mirror/flows/import-spec` (`target_category: "architecture"`) |
| Single service/module card, repo pointer, or deployment note | **❌ Reject** | Keep inline in a flow's `services[]` box or write to **Wiki** |
| Narrative architecture doc, RFC/ADR, design proposal, long prose | **❌ Reject** | Write to **Wiki** and link via `mirror_links` |
| Step-by-step end-to-end request/data execution flow | **❌ Reject** | Write to **`flows`** |
| Domain object schemas, enums, configs, physical tables, API contracts | **❌ Reject** | Write to the 5 registries (`entities`/`enums`/`configs`/`data`/`interfaces`) |

> All write paths (`POST/PATCH /api/v1/mirror/items`, `POST /api/v1/mirror/items/batch`, `import-spec`, MCP `mirror_upsert`) strictly reject missing/empty `spec`, `< 2` nodes (including single-service cards and `node_legacy` stubs), and isolated nodes with no topology structure.

## Fixed 7 Dimensions (2 Atlases + 5 Registries)

| Group | Category | Chinese | Purpose |
| --- | --- | --- | --- |
| Atlas | `architecture` | 架构 | Hierarchical Flow Atlas for system/subdomain/service architecture with drill-down & asset links |
| Atlas | `flows` | 流程 | Hierarchical Flow Atlas for end-to-end business/data flows with live asset hydration |
| Registry | `entities` | 实体 | Domain objects, Proto/Struct schemas, multi-layer `storage[]`, and `fields[]` |
| Registry | `enums` | 枚举 | Status/type codes, value matrices, cross-enum collision warnings |
| Registry | `configs` | 配置 | Dynamic rules, config tables, switches & full raw content (>16-line JSON collapsible tree search) |
| Registry | `data` | 数据 | Physical tables, field lineage ledgers, real samples, combination matrices |
| Registry | `interfaces` | 接口 | External protocols & internal HTTP/gRPC/RPC/MQ contracts |

## Authoring Flow Atlas Specs (aligned with `flow-atlas`)

Both `architecture` and `flows` atlases follow the `flow-atlas` `flow-spec.json` contract. Author logical topology first, let `flow-atlas` compute deterministic layout & verification, then import the laid-out spec into llmwiki:

1. **Choose `meta.mode` first**:
   - `standard` (default, fast overview & review, target 3–5 min): full horizontal spine, lanes, single-service dashed boxes, `spine[]`, and core entities/configs/enums; populate `plain`, `inputs`/`outputs`, and key `flow[]` on core or `milestone: true` nodes; write `pseudocode` only for complex state machines/algorithms; `plain`/`desc` suffices on simple intra-service direct edges; keep `0–2` high-value `logicExplainers` tabs.
   - `deep` (exhaustive blueprint / knowledge archive): populate nested `flow[]` (`depth: 0..3`, tri-color `uses[]`, `sample`), `inputs`/`outputs`, and `pseudocode` on all mainline `process`/`hub` nodes; model key in-memory intermediate objects as standalone `entity` concepts (`storage[]`/`fields[]`); for large multi-repo systems, gather evidence per lane and assemble via script to avoid single-shot truncation.
2. **Author logical topology instead of hand-calculating pixels**:
   - Omit `meta.width`/`height`, `lanes[]`/`nodes[]` `x`/`y`/`w`/`h`, and `edges[]` `points`/`labelPos`; declare only `lane`, optional `col` (inferred from topology if omitted), `tier` (`config` | `main` | `aux`), `order`, and `parent` (for `container: true` parent boxes). Add explicit coordinates only for targeted tweaks.
   - Follow `flow-atlas` quality hygiene: one `services[]` box per deployed service/process (no mixing multiple services); normalize concept names by data structure (`*Map`/`*Index`, `*Set`, `*Cache`) with 1:1 original code names in `alias` and file paths in `source`; deduplicate full configs in top-level `configs{}` (`source`, `verifiedAt`, `<redacted>` for all credentials); mark disabled / 0-row configs and cross-enum code collisions explicitly; avoid meaningless `StepN` labels; write language-agnostic pseudocode.
3. **Run `flow-atlas` auto-layout, validation & verification before importing**:
   ```bash
   python3 <flow-atlas>/scripts/build_atlas.py .tmp/<slug>.spec.json .tmp/<slug>.html \
     --auto-layout --write-layout .tmp/<slug>.layout.spec.json
   ```
   - Common flags: `--force-layout`, `--skip-verify`, `--plain`, `--export-md <dir> [--prefix <slug>] [--link-style md|wiki]`, `--open`.
   - Exit codes: `0` all passed; `1` validation `ERROR` / render or runtime verify failure; `2` HTML rendered cleanly but no headless browser available (`unverified`).
   - Standalone scripts remain compatible: `layout_flow.py`, `validate_flow.py [--json]` (mode-aware checks, badge/node/edge collision, secret hygiene, 0 symbol conflicts), `render_flow.py [--plain] [--auto-layout]`, `verify_html.py [--engine auto|playwright|chrome]` (Playwright + native Chrome single-process CDP), `export_md.py`.
4. **Import the laid-out spec into llmwiki**:
   - Inspect existing Mirror folders first via `GET /api/v1/spaces/<space_id>/rules` + `GET /api/v1/mirror/tree` (or MCP `space_rules` + `mirror_tree`). When `extract_assets=true` (default), pass a registered lowercase kebab-case `folder_path` (or `asset_folder_path`) for extracted registry items (`entities`/`enums`/`configs`/`data`/`interfaces`), and optionally override per-asset folders via `asset_folders` (map by slug / config key / concept id) or per-entry `folder_path` inside `configs{}` / `concepts[]`. Under `enforce` policy, empty or unregistered folders are rejected (create missing folders top-down via `POST /api/v1/mirror/folders` with human-readable `display_name` and `description` first).
   - Pass `.tmp/<slug>.layout.spec.json` (with materialized `x`/`y`/`w`/`h`, `points`, `labelPos`, `meta.width`/`height`, plus preserved `meta.mode` and `col`/`tier`/`order`/`parent`) to `POST /api/v1/mirror/flows/import-spec` (or MCP `mirror_import_flow_spec`), previewing with `dry_run: true` first.

## HTTP API (`/api/v1/mirror/*`)

Always pass `X-LLMWiki-Space: <space_id>` (or `?space=<space_id>`), and read `GET /api/v1/spaces/<space_id>/rules` + `GET /api/v1/mirror/tree` (or MCP `space_rules` + `mirror_tree`) before writing or importing into Mirror.

- `GET /api/v1/mirror/overview` — counts across all 7 dimensions, top-level architectures & flows, recent updates
- `GET /api/v1/mirror/tree` — full directory tree (folders + items, including `parent_flow_id` hierarchy for both `architecture` and `flows`)
- `GET /api/v1/mirror/search?q=&mode=hybrid|keyword|semantic&category=&status=&folder=&tag=` — hybrid/semantic/keyword search within Mirror (or `GET /api/v1/search?scope=mirror|all`)
- `POST/PATCH/DELETE /api/v1/mirror/folders`, `POST /api/v1/mirror/folders/move` — manage subfolders under the 7 fixed roots (`enforce` requires lowercase kebab-case segments and non-empty human-readable `display_name`)
- `GET/POST /api/v1/mirror/items`, `GET /api/v1/mirror/items/by-slug?category=&slug=`, `GET/PATCH/DELETE /api/v1/mirror/items/:id` (`?resolve=1` hydrates atlas asset refs, breadcrumbs, child atlases, and backlinks; `PATCH` supports `expected_version`; `enforce` requires a registered `folder_path` on the 5 registry categories)
- `POST /api/v1/mirror/items/batch-get`, `POST /api/v1/mirror/items/batch` (`dry_run: true` supported)
- `GET /api/v1/mirror/items/:id/references`, `POST /api/v1/mirror/items/:id/links`, `DELETE /api/v1/mirror/items/:id/links/:linkId`
- `POST /api/v1/mirror/flows/validate` — validate a coordinate-materialized `flow-spec.json` payload (includes secret leak check & `meta.mode`-aware `flow-atlas` quality warnings)
- `POST /api/v1/mirror/flows/import-spec` — validate (including folder placement), deduplicate & extract configs/entities/enums/data/interfaces, bind `refItemId`, and persist the laid-out spec into `target_category` (`flows` or `architecture`; supports `folder_path`, `asset_folder_path`, `asset_folders`, `dry_run`, `conflict_strategy: reuse|update|skip`, plus provenance binding via `archive_file_id` to link an existing archive file or `auto_archive: true` to store the spec JSON in Archives and create a `sourced_from` link)

## MCP Tools

- Read-only (`r`): `mirror_tree`, `mirror_read`, `mirror_search` (`mode: hybrid|keyword|semantic`), `mirror_references`
- Read-write (`rw`): `mirror_upsert`, `mirror_delete`, `mirror_folder`, `mirror_link`, `mirror_import_flow_spec` (`target_category: flows|architecture`)
