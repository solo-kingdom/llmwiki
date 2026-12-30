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
2. **Hybrid Mixed Canvas Forms (`variant`: `pill` | `card` | `panel` | `note`), Default-Collapsed Title Bars, Attached/Global Notes & In-Place Branch Exploration**:
   - **Default collapsed logic blocks**: In Explore mode, collapsible logic blocks (`panel`, `card`) default to slim single-row title bars (`h ≈ 38–40px`) unless `defaultCollapsed: false` is explicitly set; clicking a card's fold chevron expands its summary in place.
   - **Notes bound to logic blocks or global toolbar (never floating detached in Explore mode)**: Set `attachedToNodeId` (or link a `note` node via a single edge to one logic block, or set `localNote` on the block) to render an amber sticky-note icon right on that logic block (clicking opens a centered Notes modal). Unattached notes inside a child sub-canvas attach automatically to the parent module block; unattached root-level notes move cleanly into the top-right toolbar's global Notes button.
   - **In-place sub-canvas expansion & multi-branch downstream folding (no route jump)**: Clicking expand on a module node with a child canvas loads `GET /api/v1/mirror/items/:id?resolve=1&depth=1` on demand and fans out its logic blocks and edges directly on the current canvas inside a collapsible halo with automatic neighbor push. Any logic block with `≥ 2` outgoing branches that own exclusive downstream nodes also offers a right-edge `−`/`+N` branch-fold handle: direct edges between still-visible blocks are always preserved, and cross-boundary links from folded subtrees roll up as dashed summary edges onto the folded owner. Forward fan-outs share a single mind-map stem before forking, and long/halo-crossing edges detour on spaced parallel corridors. Standalone page navigation remains a secondary action inside the quick preview card or detail modal.
   - **Non-square defaults**: slim mind-map branches & `mirror_item`/`wiki_document` chips (`216×38`), wide compact summary cards (`228×72`), horizontal notes (`264×96`, editable on canvas in Edit mode), and horizontal panels (`252×120 ~ 276×168`). The server enforces strict DFS cycle prevention (`CANVAS_NESTING_CYCLE`) on all `nested` edges.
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

## Public Schema Field Reference & Constraints

- **`CanvasModulePayload`**: `moduleKind` (`project` | `domain` | `capability` | `service` | `process` | `rule` | `data` | `external`), `tone` (`indigo` | `violet` | `sky` | `teal` | `emerald` | `amber` | `orange` | `rose` | `slate`), `icon`, `owner`, `metrics` (`Record<string, string>`), `logic`, `canvas`.
- **`CanvasModuleLogic` (`logic`)**: `summary`, `triggers`, `inputs`, `outputs`, `rules` (items: `id`, `title`, `condition`, `action`, `tag`, `severity`: `normal` | `key` | `edge` | `guard`), `steps`, `pseudocode`, `notes`.
- **`CanvasBody` (`canvas`)**: `gridSize` (int `4..48`, default `12`), `defaultExpandDepth` (int `1..3`, default `1`), `layoutMode` (`hybrid` | `mindmap` | `free`), `groups`, `nodes`, `edges`.
- **`CanvasGroup` (`canvas.groups[]`)**: `id`, `title`, `subtitle`, `tone`, `x`, `y`, `w` (`120..8000`), `h` (`80..6000`).
- **`CanvasNode` (`canvas.nodes[]`)**: `id`, `nodeType` (`module` | `mirror_item` | `wiki_document` | `note`), `targetId`, `targetCategory`, `targetSlug`, `displayMode` (`card` | `nested`), `variant` (`pill` | `card` | `panel` | `note`), `defaultCollapsed`, `x`, `y`, `w` (`96..4000`), `h` (`32..3000`), `parentGroupId`, `attachedToNodeId`, `roleLabel`, `localNote`, `title`, `body`, `tone`.
- **`CanvasEdge` (`canvas.edges[]`)**: `id`, `from`, `to`, `fromPort` (`auto` | `top` | `right` | `bottom` | `left`), `toPort` (`auto` | `top` | `right` | `bottom` | `left`), `label`, `edgeKind` (`flow` | `sync` | `async` | `data` | `control` | `fallback`), `dashed`, `bidirectional`, `condition`, `plain`, `desc`, `dataContract`, `steps`.
- **Validator limits & drilldown invariants**: max `200` nodes (`MAX_CANVAS_NODES`), max `500` edges (`MAX_CANVAS_EDGES`), max `50` groups (`MAX_CANVAS_GROUPS`); strict DFS cycle check (`CANVAS_NESTING_CYCLE`) and self-reference rejection (`CANVAS_SELF_REFERENCE`); recursive drilldown via `GET /api/v1/mirror/items/:id?resolve=1&depth=1..3` (zero plaintext secrets).
