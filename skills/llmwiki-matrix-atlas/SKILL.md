---
name: llmwiki-matrix-atlas
description: Author Left-to-Right Logical Wide Matrix Atlas specs (meta.diagramType='matrix') for llmwiki Mirror — frozen multi-row source column with vertical row merging, chronological entity columns, slim clickable conversion bridges (rules + per-row config excerpts + full raw configs), per-row ID/enum pools, step & enum dictionaries, plus optional cross-column linkage and PM governance views (drift/coupling/SOP/refactor). Use when a system has many input types, entities, configs, and enums that readers must trace left-to-right at a glance; use llmwiki-flow-atlas for step/pseudocode pipelines or llmwiki-arch-atlas for 2D layered system topologies.
license: MIT
metadata:
  author: llmwiki
  version: "1.0"
---

# llmwiki-matrix-atlas

Self-contained specification for llmwiki Mirror's **Logical Wide Matrix Atlas (`meta.diagramType: "matrix"`)**. Agents author a single structured logical JSON spec; llmwiki validates structure, checks secret hygiene, deduplicates & live-hydrates `configs{}` / `concepts[]` against Mirror registries, and renders an interactive multi-sheet Excel-style workbook natively in the browser — **no external scripts or HTML generators required**.

## When to Choose Matrix Atlas vs Flow / Architecture Atlas

| Choose **`llmwiki-matrix-atlas`** (`"matrix"`) | Choose **`llmwiki-flow-atlas`** (`"flow"`) | Choose **`llmwiki-arch-atlas`** (`"architecture"`) |
| --- | --- | --- |
| Many input types × stages × configs × enum/template pools where readers need to scan **left-to-right across a row** to see exact end-to-end mapping, conversion rules, and config coupling | Single-spine execution pipeline or state machine focused on nested `flow[]` steps, loops, pseudocode, and before/after payloads | Multi-axis layered system panorama (e.g. online/nearline/offline × business domains, service boundaries, bidirectional RPCs & feedback loops) |
| Primary artifact is a **Logical Wide Table** (frozen leftmost source rows + entity columns + slim clickable `⇄` conversion bridges) plus optional step/config/enum/linkage/governance sheets | Primary artifact is a 1D swimlane flow canvas | Primary artifact is a 2D layered & nested-zone sand-table canvas |

## Modeling Methodology (Preventing Common Failure Modes)

Follow this five-step closed loop before writing JSON:

1. **Lock the leftmost source axis (1 row-group per input type)**:
   - Start from concrete upstream types (e.g., asset formats, order channels, payment methods) on Column 0 (`freeze: true`), expanding rightward into distinct business lanes and merging shared upstream cells via `mergeKey` + `mergeCols`.
   - Include dead/deprecated paths explicitly (`isDead: true`) and parallel async branches (e.g., transcoding/fission that joins back downstream via `bridge.fromCol`) rather than hiding them.
2. **Keep columns strictly domain entities — zero temp variables**:
   - Entity columns (`matrix.columns[]`) represent persisted domain objects, tables, or protocol contracts (`OrderDraft`, `FulfillmentPlan`, `LedgerEntry`). Never promote internal in-memory helper structs (`ValidMap`, `SortedBucket`) to entity column headers; keep them inside `bridges[].rules` or `steps[].vars`.
3. **Keep cells crisp; collapse all conversion logic into `bridges[]` and `pools{}`**:
   - Each cell carries concise entity/enum values (≤3 short lines). Never invent synthetic labels when real config/proto enum values exist.
   - Put every stage-to-stage transformation formula, join key, filter gate, and config reference inside a slim `bridges[]` entry (`afterCol: i`) so clicking `⇄` opens the conversion modal with **Input → Output**, per-row `bridgeNotes`, `rules[]`, per-row matched config snippets (`configMatchers`), and 100% full raw config text.
   - Put large per-row ID sets (e.g., 20+ templates/SKUs) into `row.pools{}` and reference them inline with `{{pool:<poolId>}}` so cells stay scannable while every ID remains 1 click away.
4. **Deduplicate & sanitize all configs (`configs{}`)**:
   - Store every referenced config once in top-level `configs{}` with `source`, `verifiedAt`, `format`, and full `content`. Replace all passwords, tokens, API keys, and credential URIs with `<redacted>` (enforced by server `SECRET_LEAK` check).
   - Attach every declared config to at least one column, bridge, step, or linkage item (avoid `MATRIX_ORPHAN_CONFIG` warnings).
5. **Add companion sheets only when the audience needs them**:
   - `steps[]` + `enumGroups[]`: PM/engineer step-by-step dictionary (entities, IDs, clickable enum/config chips, coupling, onboard/sunset notes, refactor disposition).
   - `linkage`: cross-column compact interactive highlight table — mark direct upstream/downstream edges `role: "primary"` and paired/global dependencies `role: "companion"` or `"global_req"` so highlighting never false-cascades across unrelated branches.
   - `governance`: cross-config drift diagnostics (`driftNotes`), implicit `couplingClusters`, ordered onboard/sunset `playbooks`, and `refactorSummary`.

## Logical Matrix Spec Contract

Omit all SVG pixel coordinates (`lanes`/`nodes`/`edges` stay empty `[]`). Set `meta.diagramType: "matrix"` and populate `matrix`:

```json
{
  "meta": {
    "title": "Order Fulfillment Logical Wide Matrix",
    "subtitle": "Channel Input · Inventory Routing · Settlement",
    "diagramType": "matrix",
    "mode": "standard"
  },
  "configs": {
    "routing_rules": {
      "title": "Warehouse Routing Rules",
      "source": "config/routing_rules.json",
      "verifiedAt": "2026-01-15",
      "format": "json",
      "content": "[{\"channel\":\"web\",\"warehouse\":\"WH-EAST\"},{\"channel\":\"app\",\"warehouse\":\"WH-WEST\"}]",
      "note": "Maps intake channel to fulfillment warehouse"
    }
  },
  "concepts": [
    { "id": "ent_order", "cat": "entity", "name": "OrderDraft", "plain": "Validated order payload before routing" }
  ],
  "matrix": {
    "mergeCols": [0],
    "columns": [
      { "id": "col_in", "num": "1", "title": "Channel Input", "entity": "OrderDraft", "phase": "Intake", "phaseTone": "indigo", "width": 170 },
      { "id": "col_wh", "num": "2", "title": "Warehouse Split", "entity": "FulfillmentPlan", "phase": "Fulfillment", "phaseTone": "emerald", "width": 180 },
      { "id": "col_set", "num": "3", "title": "Settlement", "entity": "LedgerEntry", "phase": "Finance", "phaseTone": "rose", "width": 160 }
    ],
    "bridges": [
      {
        "id": "br_route",
        "afterCol": 0,
        "short": "routing",
        "hopTag": "1->2",
        "fromLabel": "1 OrderDraft",
        "toLabel": "2 FulfillmentPlan",
        "title": "Channel-to-Warehouse Routing",
        "rules": ["Lookup channel in routing_rules.json and reserve inventory"],
        "configKeys": ["routing_rules"]
      },
      {
        "id": "br_settle",
        "afterCol": 1,
        "short": "ledger",
        "hopTag": "2->3",
        "fromLabel": "2 FulfillmentPlan",
        "toLabel": "3 LedgerEntry",
        "title": "Settlement Posting",
        "rules": ["Post T+7 ledger entry for physical shipments or T+1 for digital goods"],
        "configKeys": []
      }
    ],
    "rows": [
      {
        "id": "row_web_physical",
        "group": "Physical",
        "mergeKey": "web",
        "cells": ["Web Storefront", "WH-EAST {{pool:skus}}", "T+7 Ledger"],
        "bridgeNotes": { "br_route": "Web physical orders route exclusively to WH-EAST." },
        "pools": {
          "skus": {
            "label": "2 SKUs",
            "title": "Eligible Physical SKUs",
            "headers": ["SKU", "Category"],
            "rows": [["SKU-101", "Hardware"], ["SKU-102", "Accessory"]]
          }
        },
        "configMatchers": { "routing_rules": ["web"] }
      },
      {
        "id": "row_fax_legacy",
        "group": "Deprecated",
        "isDead": true,
        "cells": ["Fax Order (Unused)", "-", "-"]
      }
    ]
  }
}
```

### Schema Field Reference

- `matrix.columns[]`: `id`, `num?`, `title`, `entity`, `sub?`, `phase?`, `phaseTone?` (`slate|indigo|teal|emerald|amber|rose`), `width?`, `freeze?` (defaults to `true` on col 0), `configKeys?`, `refItemId?` / `drillDownFlowSlug?` (live Mirror hydration & drill-down).
- `matrix.bridges[]`: `id`, `afterCol` (`0..columns.length-2`), `short`, `hopTag?`, `fromCol?` (override visual upstream column for parallel branches), `fromLabel`, `toLabel`, `title`, `rules[]`, `configKeys[]`.
- `matrix.rows[]`: `id`, `group` (filter pill), `mergeKey?` (vertical `rowspan` merge on `mergeCols`/`mergeBridges`), `isDead?`, `stopAfterBridge?`, `cells[]` (length must equal `columns.length`; supports `{{pool:<poolId>}}`), `bridgeNotes?`, `pools?`, `configMatchers?` (`configKey -> string[]` tokens for automatic JSON/text snippet extraction).
- Optional companion sections: `matrix.steps[]`, `matrix.enumGroups[]`, `matrix.linkage` (`columns[]` + `links[]`), `matrix.governance` (`configMeta`, `driftNotes`, `couplingClusters`, `playbooks`, `refactorSummary`).

## Validation & Import Workflow

1. **Validate spec (read-only)**:
   - HTTP: `POST /api/v1/mirror/flows/validate` with `{ "category": "flows", "spec": <matrix JSON> }` (or `POST /api/v1/mirror/flows/layout`).
   - Verify `valid === true`, `diagramType === "matrix"`, `errors: []` (checks cell alignment, bridge bounds, dangling config/pool/enum/linkage refs, and `SECRET_LEAK`), and zero orphan config warnings.
2. **Dry-run & import into Mirror**:
   - Check `GET /api/v1/spaces/<id>/rules` and `GET /api/v1/mirror/tree` for registered `folder_path` values.
   - Call `POST /api/v1/mirror/flows/import-spec` (or MCP `mirror_import_flow_spec`) with `target_category: "flows"` (or `"architecture"`), `dry_run: true` first; confirm clean config/entity reuse or creation, then set `dry_run: false`.
   - Link related Flow/Architecture atlases or Wiki docs via `parent_flow_slug`, `drillDownFlowSlug`, `documented_by`, or `POST /api/v1/mirror/items/:id/links`.
