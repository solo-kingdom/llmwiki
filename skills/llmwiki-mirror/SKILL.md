---
name: llmwiki-mirror
description: Build and maintain a system digital twin in llmwiki Mirror (1 Space = 1 Mirror): 2 hierarchical Flow Atlas dimensions (architecture, flows) + 5 structured spec registries (entities, enums, configs, data, interfaces), flow-spec.json dedup import, semantic/hybrid search, and Chat integration.
license: MIT
metadata:
  author: llmwiki
  version: "2.0"
---

# llmwiki-mirror

Mirror is llmwiki's **As-Is system blueprint & structured spec registry** workbench. Each Space maps 1:1 to a Mirror (`mirror_enabled: true`).

## Hard Boundary with Wiki

- **Mirror**: As-Is interactive Flow Atlas diagrams (`architecture`, `flows`) and machine-addressable structured registries (`entities`, `enums`, `configs`, `data`, `interfaces`) that live-hydrate into atlases. Keep `markdown_body` brief.
- **Wiki**: Narrative knowledge, terminology/ID conventions, long-form business rule explanations, ADRs, troubleshooting, pitfalls, and comparisons. Cross-link via `mirror_links` (`target_type: "wiki_document"`).
- Mirror items are embedded asynchronously (`mirror_embeddings`) and surfaced in unified hybrid search (`scope=mirror|all`) and Chat (`ContextResolver` + `mirror_read`), so never duplicate content into Wiki for searchability.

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

## HTTP API (`/api/v1/mirror/*`)

Always pass `X-LLMWiki-Space: <space_id>` (or `?space=<space_id>`).

- `GET /api/v1/mirror/overview` — counts across all 7 dimensions, top-level architectures & flows, recent updates
- `GET /api/v1/mirror/tree` — full directory tree (folders + items, including `parent_flow_id` hierarchy for both `architecture` and `flows`)
- `GET /api/v1/mirror/search?q=&mode=hybrid|keyword|semantic&category=&status=&folder=&tag=` — hybrid/semantic/keyword search within Mirror (or `GET /api/v1/search?scope=mirror|all`)
- `POST/PATCH/DELETE /api/v1/mirror/folders`, `POST /api/v1/mirror/folders/move` — manage subfolders under the 7 fixed roots
- `GET/POST /api/v1/mirror/items`, `GET /api/v1/mirror/items/by-slug?category=&slug=`, `GET/PATCH/DELETE /api/v1/mirror/items/:id` (`?resolve=1` hydrates atlas asset refs, breadcrumbs, child atlases, and backlinks; `PATCH` supports `expected_version`)
- `POST /api/v1/mirror/items/batch-get`, `POST /api/v1/mirror/items/batch` (`dry_run: true` supported)
- `GET /api/v1/mirror/items/:id/references`, `POST /api/v1/mirror/items/:id/links`, `DELETE /api/v1/mirror/items/:id/links/:linkId`
- `POST /api/v1/mirror/flows/validate` — validate a `flow-spec.json` payload (includes secret leak check & solo-skills quality warnings)
- `POST /api/v1/mirror/flows/import-spec` — validate, deduplicate & extract configs/entities/enums/data/interfaces, bind `refItemId`, and persist into `target_category` (`flows` or `architecture`; `dry_run`, `conflict_strategy: reuse|update|skip`)

## MCP Tools

- Read-only (`r`): `mirror_tree`, `mirror_read`, `mirror_search` (`mode: hybrid|keyword|semantic`), `mirror_references`
- Read-write (`rw`): `mirror_upsert`, `mirror_delete`, `mirror_folder`, `mirror_link`, `mirror_import_flow_spec` (`target_category: flows|architecture`)
