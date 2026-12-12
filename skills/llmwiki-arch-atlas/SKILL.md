---
name: llmwiki-arch-atlas
description: Author 2D layered & nested-zone Architecture Atlas specs (meta.diagramType='architecture') for llmwiki Mirror — horizontal runtime layers (e.g. online/nearline/offline), nested domain zones, cross-layer sidebars, full-width infrastructure base bars, bidirectional/feedback semantic edges, and click-to-drill-down links into L1 flows or sub-architectures. Use for complex multi-axis system topologies; for single-spine end-to-end execution/data flows, use llmwiki-flow-atlas instead.
license: MIT
metadata:
  author: llmwiki
  version: "1.0"
---

# llmwiki-arch-atlas

Authoring specification for **2D Architecture Atlas** diagrams (`meta.diagramType: "architecture"`) inside llmwiki Mirror. Designed specifically for complex systems that partition naturally along **orthogonal axes** (for example: Online / Nearline / Offline horizontal layers × Supply / Core Engine / Tracking / Warehouse / MLOps domain zones + Control Plane sidebar + Multi-Cloud Infra/Observability base), where forcing everything into a 1D left-to-right flow ribbon would distort the architecture.

## When to Use Architecture Atlas vs Flow Atlas

| Signal | Use **`llmwiki-arch-atlas`** (`diagramType: "architecture"`) | Use **`llmwiki-flow-atlas`** (`diagramType: "flow"`) |
| --- | --- | --- |
| Primary structure | 2D layers (Online/Nearline/Offline, Control/Data/Infra) × nested business domains | 1D sequential stages along a single time/causality spine |
| Interactions | Multi-entry, bidirectional RPCs, cross-layer feedback/sync loops, shared infra base | Mostly forward step-by-step transformations & branch/loop logic |
| Detail focus | Subsystem boundaries, ownership, contracts, closed loops & drill-down to L1 flows | Step indentation `flow[]`, pseudocode, tri-color `uses[]`, data samples |
| Canvas target | Compact 1.3:1 – 2.2:1 sand-table panorama | Horizontal left-to-right pipeline |

## 2D Spatial Modeling Primitives

Omit pixel coordinates (`meta.width`/`height`, `lanes[].x/y/w/h`, `nodes[].x/y/w/h`, `edges[].points/labelPos`). llmwiki's built-in 2D architecture layout engine computes flush horizontal layers, nested domain zones, four-side port distribution, obstacle-avoiding inter-band corridors, and outer feedback highways automatically.

### 1. Regions (`lanes[]`) — Layers, Nested Zones & Infra Bars

| Field | Values / Meaning |
| --- | --- |
| `role` | `"layer"` (full-width or column-aligned horizontal runtime tier), `"zone"` (nested domain box inside a layer, or cross-band sidebar), `"infra"` (full-width bottom infrastructure/observability base) |
| `parent` | Optional ID of enclosing `layer` or parent `zone` (supports multi-level nesting; no cycles) |
| `band` | Optional 0-based vertical row index (`0` = top layer, `1` = second layer, ...) |
| `col` | Optional 0-based horizontal column index within the top grid or within parent layer |
| `colSpan` / `rowSpan` | Optional grid spans (e.g. left Control Plane sidebar with `band: 0, col: 0, rowSpan: 2` alongside Online `band: 0, col: 1` and Nearline `band: 1, col: 1`) |
| `direction` | `"horizontal"` \| `"vertical"` \| `"grid"` (controls how child zones or leaf nodes pack inside this region) |
| `gridCols` | Optional max columns for automatic leaf-node grid packing inside a zone |
| `subtitle` | Optional crisp latency/scope subtitle rendered next to the region badge (e.g. `"ms-level serving"`, `"10s–60s streaming"`) |

### 2. Nodes (`nodes[]`)

- Assign `lane` to the innermost containing `zone` or `layer` ID.
- Optional `row`, `col`, `colSpan` to align nodes cleanly inside a zone grid.
- `kind`: `"process"` (service/engine) \| `"hub"` (shared store/bus/middleware) \| `"entity"` (external source/artifact) \| `"config"` (config store).
- Optional `archRole`: `"entry"` \| `"service"` \| `"engine"` \| `"storage"` \| `"bus"` \| `"control"` \| `"external"` \| `"infra"`.
- `milestone: true`: highlights primary architectural hubs (no `flow[]` step warning in `architecture` mode).
- `drillDownFlowId` / `drillDownFlowSlug`: links any architecture subsystem node directly to an L1 flow or L1 sub-architecture in Mirror (slugs resolve at import time and lazily on `?resolve=1`)!

### 3. Semantic Edges (`edges[]`)

- `edgeKind`:
  - `"sync"`: synchronous RPC / HTTP hot path (solid line)
  - `"async"`: asynchronous log shipping / event emission (dashed line)
  - `"data"`: streaming or batch data pipeline transfer (solid line)
  - `"control"`: config / rule / index synchronization from control plane
  - `"feedback"`: cross-layer return loop (e.g. offline model hot-swap, real-time budget pacing, live feature feedback — dashed, auto-routed along outer highways, and toggleable via the viewer's "回流线" declutter button!)
- `bidirectional: true`: renders arrows on both ends for request/response or read/write couplings.
- Keep edge labels concise and sparse (≤40% labeled) to preserve visual clarity.

## Example Logical Spec

```json
{
  "meta": {
    "title": "Platform System Architecture Panorama",
    "subtitle": "Control Plane · Online / Nearline / Offline Layers · Shared Infra",
    "diagramType": "architecture",
    "mode": "standard"
  },
  "lanes": [
    { "id": "zone_ctrl", "label": "Control Plane", "shortLabel": "Control", "role": "zone", "band": 0, "col": 0, "rowSpan": 2, "direction": "vertical" },
    { "id": "layer_online", "label": "Online Serving Layer", "shortLabel": "Online", "subtitle": "ms-level hot path", "role": "layer", "band": 0, "col": 1 },
    { "id": "zone_ingress", "label": "Ingress & Gateway", "shortLabel": "Ingress", "role": "zone", "parent": "layer_online", "col": 0 },
    { "id": "zone_engine", "label": "Core Decision Engine", "shortLabel": "Engine", "role": "zone", "parent": "layer_online", "col": 1 },
    { "id": "layer_nearline", "label": "Nearline Streaming Layer", "shortLabel": "Nearline", "subtitle": "sec-level pacing", "role": "layer", "band": 1, "col": 1 },
    { "id": "layer_offline", "label": "Offline Warehouse & ML Layer", "shortLabel": "Offline", "subtitle": "hr/day training & BI", "role": "layer", "band": 2 },
    { "id": "layer_infra", "label": "Multi-Cloud K8s · Mesh · Observability", "shortLabel": "Infra", "role": "infra" }
  ],
  "services": [],
  "nodes": [
    { "id": "AdminUI", "entity": "AdminUI", "name": "Operations Portal", "subtitle": "Rules & Campaigns", "kind": "process", "archRole": "control", "lane": "zone_ctrl", "row": 0, "plain": "Manages catalog items and rollout rules." },
    { "id": "ConfigHub", "entity": "ConfigHub", "name": "Online Sync Hub", "subtitle": "60s Snapshot Sync", "kind": "hub", "archRole": "storage", "lane": "zone_ctrl", "row": 1, "plain": "Pushes materialized snapshots to online serving memory." },
    { "id": "Gateway", "entity": "Gateway", "name": "Edge Gateway", "subtitle": "Ingress & Auth", "kind": "process", "archRole": "entry", "lane": "zone_ingress", "milestone": true, "plain": "Terminates external traffic and enriches user context." },
    { "id": "DecisionSvc", "entity": "DecisionSvc", "name": "Core Engine", "subtitle": "Recall · Rank · Price", "kind": "process", "archRole": "engine", "lane": "zone_engine", "milestone": true, "plain": "Executes real-time candidate recall and model scoring.", "drillDownFlowId": "<optional_l1_flow_id>" },
    { "id": "StreamEtl", "entity": "StreamEtl", "name": "Flink Real-Time ETL", "subtitle": "10s Pacing · Live KV", "kind": "process", "archRole": "engine", "lane": "layer_nearline", "plain": "Aggregates real-time metrics and feeds pacing limits." },
    { "id": "BatchDw", "entity": "BatchDw", "name": "Warehouse & ML", "subtitle": "DW · BI · Training", "kind": "process", "archRole": "storage", "lane": "layer_offline", "plain": "Builds analytical tables and trains daily models." },
    { "id": "ClusterInfra", "entity": "ClusterInfra", "name": "K8s & Monitoring", "subtitle": "GitOps · Alerts", "kind": "hub", "archRole": "infra", "lane": "layer_infra", "plain": "Runs workloads and collects cluster telemetry." }
  ],
  "edges": [
    { "id": "e1", "from": "AdminUI", "to": "ConfigHub", "edgeKind": "control", "plain": "Publishes rules" },
    { "id": "e2", "from": "ConfigHub", "to": "DecisionSvc", "label": "60s Sync", "dashed": true, "edgeKind": "control", "plain": "Syncs runtime snapshots" },
    { "id": "e3", "from": "Gateway", "to": "DecisionSvc", "label": "RPC", "bidirectional": true, "edgeKind": "sync", "plain": "Low-latency serving RPC" },
    { "id": "e4", "from": "Gateway", "to": "StreamEtl", "edgeKind": "async", "plain": "Streams event logs" },
    { "id": "e5", "from": "StreamEtl", "to": "BatchDw", "edgeKind": "data", "plain": "Feeds offline warehouse" },
    { "id": "e6", "from": "BatchDw", "to": "DecisionSvc", "label": "Model Sync", "dashed": true, "edgeKind": "feedback", "plain": "Distributes updated models to serving" }
  ],
  "concepts": [],
  "logicExplainers": []
}
```

## Architecture Quality Guidelines

1. **Multi-axis structure over flat strips**: Use at least 2 horizontal layers or nested zones; keep canvas aspect ratio compact (`width / height <= 3.0`, target `1.3:1 ~ 2.2:1`).
2. **Keep prose in Wiki & step details in Flows**: Give every architecture node a crisp `plain` summary (1–2 sentences), `source`, and `drillDownFlowId` pointing to detailed L1 `flows` rather than stuffing 20-step pseudocode inside an L0 architecture box.
3. **Explain system-level loops & evolution in `logicExplainers[]`**: Use 1–2 tabs to summarize the system's key closed loops (e.g. ms serving / sec pacing / hr billing / day ML training) or architecture boundaries.
4. **No secret leaks**: Redact any credentials in `configs{}` or `code` as `<redacted>`.

## Server-Side Layout, Validation & Import

1. Preview 2D layout & validate (read-only):
   - HTTP: `POST /api/v1/mirror/flows/layout` with `{ "category": "architecture", "spec": <logical_arch_spec> }`
   - MCP: `mirror_layout_spec`
   - Confirm `validation.valid === true`, `validation.diagramType === "architecture"`, zero errors, and healthy aspect ratio.
2. Dry-run and import into Mirror `architecture`:
   - Check `GET /api/v1/spaces/<id>/rules` and `GET /api/v1/mirror/tree` first; pass a registered `folder_path` when extracting dictionary assets.
   - HTTP: `POST /api/v1/mirror/flows/import-spec` with `{ "target_category": "architecture", "slug": "...", "folder_path": "<registered_folder>", "spec": <logical_arch_spec>, "dry_run": true }` (built-in auto-layout runs automatically).
   - MCP: `mirror_import_flow_spec`.
   - Re-run with `dry_run: false` once preview checks pass, then link narrative architecture docs in Wiki via `POST /api/v1/mirror/items/:id/links`.
