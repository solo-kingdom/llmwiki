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
2. **Reference (`card`) vs Nesting (`nested`)**:
   - `displayMode: "card"` renders a compact module card (title, kind, local `roleLabel`, rule/child counts) with one-click drill-down. Ideal for shared capabilities (auth, risk, notifications) reused across projects.
   - `displayMode: "nested"` renders the target module's inner sub-canvas inline so readers can inspect multi-level business logic at a glance. The server enforces strict DFS cycle prevention (`CANVAS_NESTING_CYCLE`) on all `nested` edges.
   - Canvases can also place existing Mirror items (`nodeType: "mirror_item"`), Wiki pages (`nodeType: "wiki_document"`), and local notes (`nodeType: "note"`).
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
