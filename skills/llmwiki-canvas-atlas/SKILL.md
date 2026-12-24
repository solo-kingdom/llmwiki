---
name: llmwiki-canvas-atlas
description: Author and maintain llmwiki Blueprint Free Canvas modules (category="canvas"): decompose one or multiple projects' end-to-end business logic into independent reusable module entities that can reference (card) or recursively nest (nested) each other with live hydration, dynamic breadcrumb drill-down, and declarative batch import without manual pixel coordinates.
license: MIT
metadata:
  author: llmwiki
  version: "1.0"
---

# llmwiki-canvas-atlas (Free Canvas & Composable Module Entities)

**Canvas (`canvas`)** is the first-position dimension in llmwiki Mirror. It decomposes the complete business logic of **one or multiple projects** into independent module entities arranged on nested freeform canvases designed for interactive **exploration and roaming**.

## Choosing Canvas vs Other Blueprint Paradigms

| Visual / Modeling Goal | Recommended Dimension / Skill | Strengths |
| --- | --- | --- |
| Map complete business logic across one or multiple projects as independent reusable modules with cross-canvas references, recursive nesting, and exploratory drill-down | **`canvas` (this skill)** | Every module is a standalone entity with its own optional freeform canvas; toggle instances between `card` (reference) and `nested` (inline sub-canvas); dynamic breadcrumb trail; multi-level project folder grouping |
| Multi-axis system layers × business zones topology | `architecture` (`llmwiki-arch-atlas`) | Deterministic 2D layered sand-table |
| Single-spine end-to-end request/data step pipeline | `flows` (`llmwiki-flow-atlas`) | 1D swimlanes + single-service boxes |
| Multi-input × multi-stage config/enum mapping table | `flows` (`llmwiki-matrix-atlas`) | Frozen-column wide matrix + conversion bridges |

## Core Modeling Rules

1. **One Module = One Single-Source Entity**:
   - Every `canvas` item is a standalone entity (`moduleKind`: `project` | `domain` | `capability` | `service` | `process` | `rule` | `data` | `external`).
   - Atomic modules can omit `canvas.nodes` and carry structured `logic` (`summary`, `triggers`, `inputs`, `outputs`, `rules[]`, `steps[]`, `pseudocode`, `notes[]`). Composite modules place and connect other modules on their `canvas`.
   - Editing the source module updates every referencing or nesting canvas automatically.
2. **Hybrid Mixed Canvas Forms (`variant`: `pill` | `card` | `panel` | `note`) & `card` vs `nested`**:
   - **Mind-map slim branch (`variant: "pill"`, default `204×40`)**: single-row compact pill with left tone accent/icon and short role badge — ideal for dense mind-map branches; `mirror_item` and `wiki_document` nodes also default to slim single-row chips (`216×38`).
   - **Compact summary card (`displayMode: "card"`, default `216×72`)**: lightweight card showing title, kind, 1–2 line summary, and rule/child badge for shared capabilities reused across projects.
   - **Structured child-list panel (`displayMode: "nested"` / `variant: "panel"`, default `240×156 ~ 264×228`)**: displays child modules as a crisp, directly readable interactive list (with one-click toggle to mini sub-canvas view). The server enforces strict DFS cycle prevention (`CANVAS_NESTING_CYCLE`) on all `nested` edges.
   - **Sticky note (`nodeType: "note"`, default `204×96`)**: lightweight callout card attached via dashed curve for key decisions, invariants, or reminders.
   - `CanvasNode` accepts compact sizes down to `w ≥ 96, h ≥ 32`; `canvas.layoutMode` supports `"hybrid"` (default), `"mindmap"`, or `"free"`. Clicking any node or edge opens a compact bottom-right quick preview card, and clicking "View Details" opens the centered full detail modal.
3. **Project / Domain Folder Grouping (`folder_path`)**:
   - Organize multi-project modules into `mirror_folders` under `category: "canvas"` (e.g. `commerce/trade`, `risk-platform`). Top-level entry panoramas may stay at root (`folder_path: ""`).
4. **Business-Rich Connections**:
   - Populate `edgeKind` (`flow` | `sync` | `async` | `data` | `control` | `fallback`), concise `label`, `condition`, `plain`, and `dataContract` so readers inspecting an edge see the exact handoff contract.

## Declarative Batch Import Workflow (No Manual Coordinates)

Use `POST /api/v1/mirror/canvas/import` (or MCP `mirror_import_canvas`) to import `1..100` interconnected modules in a single request. Omit `x/y/w/h` to let the built-in layout engine place nodes, groups, and nested containers cleanly on a 12px grid:

1. Read `GET /api/v1/spaces/<id>/rules` and `GET /api/v1/mirror/tree?category=canvas`; create any needed project folders via `POST /api/v1/mirror/folders` (`category: "canvas"`).
2. Optionally preview a single module layout via read-only `POST /api/v1/mirror/canvas/layout` (or MCP `mirror_layout_canvas`).
3. Call `POST /api/v1/mirror/canvas/import` (or MCP `mirror_import_canvas`) with `dry_run: true` first to verify schema, folder policy, and space-wide nesting cycle checks; re-run with `dry_run: false` to persist.
4. Read recursively hydrated canvases with `GET /api/v1/mirror/items/:id?resolve=1&depth=2` (or MCP `mirror_read` with `resolve: true, depth: 2`), reference modules from Wiki via `[[blueprint:canvas/<slug>]]`, and verify health via `GET /api/v1/lint`.
