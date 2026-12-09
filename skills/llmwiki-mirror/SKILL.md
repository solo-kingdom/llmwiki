---
name: llmwiki-mirror
description: Build and maintain a system digital twin in llmwiki Mirror (1 Space = 1 Mirror): manage structured assets across 9 fixed top-level dimensions (architecture, entities, identifiers, enums, configs, data, interfaces, rules, flows), import flow-spec.json into deduplicated assets + live-linked hierarchical Flow Atlas diagrams, and query backlinks.
license: MIT
metadata:
  author: llmwiki
  version: "1.0"
---

# llmwiki-mirror

Mirror is a dedicated system digital-twin domain inside llmwiki. Each Space maps 1:1 to a Mirror (`mirror_enabled: true`).

## Fixed 9 Top-Level Dimensions

| Category | Chinese | Purpose |
| --- | --- | --- |
| `architecture` | 架构 | Layers, subdomains, services, repositories, entrypoints, dependencies |
| `entities` | 实体 | Core domain objects, Proto/Struct/DTO schemas & field definitions |
| `identifiers` | 标识 | ID / Key formats, numbering conversion rules, terminology |
| `enums` | 枚举 | Status/type codes, value matrices, cross-enum collision warnings |
| `configs` | 配置 | Dynamic rules, config tables, dictionaries, switches & full raw content |
| `data` | 数据 | Physical tables, field lineage ledgers, real samples, combination matrices |
| `interfaces` | 接口 | External protocols & internal HTTP/gRPC/RPC/MQ contracts |
| `rules` | 规则 | Cross-flow business rules, formulas, transformations & pseudocode |
| `flows` | 流程 | Hierarchical business flows (`parent_flow_id`) rendered as native Flow Atlas |

## HTTP API (`/api/v1/mirror/*`)

Always pass `X-LLMWiki-Space: <space_id>` (or `?space=<space_id>`).

- `GET /api/v1/mirror/overview` — counts across all 9 dimensions, top-level flows, recent updates
- `GET /api/v1/mirror/tree` — full directory tree (folders + items, including `parent_flow_id` hierarchy)
- `GET /api/v1/mirror/search?q=&category=&status=&folder=&tag=` — search within Mirror (or use `GET /api/v1/search?scope=mirror|all`)
- `POST/PATCH/DELETE /api/v1/mirror/folders`, `POST /api/v1/mirror/folders/move` — manage subfolders under the 9 fixed roots
- `GET/POST /api/v1/mirror/items`, `GET /api/v1/mirror/items/by-slug?category=&slug=`, `GET/PATCH/DELETE /api/v1/mirror/items/:id` (`?resolve=1` hydrates flow asset refs, breadcrumbs, child flows, and backlinks; `PATCH` supports `expected_version`)
- `POST /api/v1/mirror/items/batch-get`, `POST /api/v1/mirror/items/batch` (`dry_run: true` supported)
- `GET /api/v1/mirror/items/:id/references`, `POST /api/v1/mirror/items/:id/links`, `DELETE /api/v1/mirror/items/:id/links/:linkId`
- `POST /api/v1/mirror/flows/validate` — validate a `flow-spec.json` payload
- `POST /api/v1/mirror/flows/import-spec` — validate, deduplicate & extract services/configs/concepts into the 9 categories, bind `refItemId`, and persist the Flow Atlas item (`dry_run`, `conflict_strategy: reuse|update|skip`)

## MCP Tools

- Read-only (`r`): `mirror_tree`, `mirror_read`, `mirror_search`, `mirror_references`
- Read-write (`rw`): `mirror_upsert`, `mirror_delete`, `mirror_folder`, `mirror_link`, `mirror_import_flow_spec`
