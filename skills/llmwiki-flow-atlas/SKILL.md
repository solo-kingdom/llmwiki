---
name: llmwiki-flow-atlas
description: Author 1D end-to-end Flow Atlas specs (meta.diagramType='flow') for llmwiki Mirror — left-to-right stage swimlanes, single-service dashed boxes, nested flow[] steps with tri-color uses[] and data samples, language-agnostic pseudocode, deduplicated configs{}, and server-side deterministic auto-layout. Use when documenting an end-to-end request/data execution pipeline or state machine; for multi-axis layered system architectures (e.g. online/nearline/offline x domains), use llmwiki-arch-atlas instead.
license: MIT
metadata:
  author: llmwiki
  version: "1.0"
---

# llmwiki-flow-atlas

Authoring specification for **1D Flow Atlas** diagrams (`meta.diagramType: "flow"`) inside llmwiki Mirror. Self-contained: llmwiki computes deterministic coordinates, orthogonal obstacle-avoiding routes, and validation natively on the server (`POST /api/v1/mirror/flows/layout` / `import-spec`).

## When to Use Flow Atlas vs Architecture Atlas

| Choose **`llmwiki-flow-atlas`** (`diagramType: "flow"`) | Choose **`llmwiki-arch-atlas`** (`diagramType: "architecture"`) |
| --- | --- |
| Single-spine left→right execution, data, or state lifecycle | Multi-axis system panorama (Online / Nearline / Offline × Business Domains) |
| Focuses on step-by-step transformations, loops/branches, pseudocode & before/after samples | Focuses on layers, nested domain zones, control/data/infra planes & multi-directional loops |
| Primary target category: `flows` (or linear subsystem pipelines) | Primary target category: `architecture` |

## Authoring Modes (`meta.mode`)

- **`standard`** (default, fast review): full left→right lanes, single-service dashed boxes, `spine[]`, core entities/configs/enums; populate `plain`, `inputs`/`outputs`, and key `flow[]` on core / `milestone: true` process nodes; add `pseudocode` only for complex algorithms/state machines; keep `0–2` high-value `logicExplainers` tabs.
- **`deep`** (exhaustive blueprint): populate nested `flow[]` (`depth: 0..3`, tri-color `uses[]`, `sample`), `inputs`/`outputs`, and `pseudocode` on all mainline `process`/`hub` nodes; model key intermediate in-memory objects as standalone `entity` concepts (`storage[]`/`fields[]`); complete `logicExplainers` tabs.

## Logical Spec Contract (No Hand-Calculated Pixels)

Omit `meta.width`/`height`, `lanes[].x/y/w/h`, `nodes[].x/y/w/h`, and `edges[].points/labelPos`. Declare logical topology only (server auto-layout defaults omitted `meta.diagramType` to `"flow"`):

```json
{
  "meta": {
    "title": "Order Checkout to Settlement Flow",
    "subtitle": "Intake · Risk · Payment · Ledger",
    "diagramType": "flow",
    "mode": "standard"
  },
  "spine": [
    { "title": "1. Intake", "sub": "Validate & reserve", "lane": "lane_intake" },
    { "title": "2. Settlement", "sub": "Capture & post ledger", "lane": "lane_pay" }
  ],
  "lanes": [
    { "id": "lane_intake", "label": "Stage 1 · Order Intake", "shortLabel": "Intake" },
    { "id": "lane_pay", "label": "Stage 2 · Payment", "shortLabel": "Payment" }
  ],
  "services": [
    { "id": "svc_order", "name": "order-service", "nodes": ["OrderApi", "StockCheck"] }
  ],
  "nodes": [
    {
      "id": "OrderApi",
      "entity": "OrderApi",
      "name": "Order Intake",
      "subtitle": "POST /orders",
      "kind": "process",
      "lane": "lane_intake",
      "col": 0,
      "tier": "main",
      "milestone": true,
      "plain": "Accepts checkout requests and emits validated order drafts.",
      "inputs": "Client checkout payload",
      "outputs": "Validated OrderDraft",
      "flow": [
        { "depth": 0, "tag": "Validate", "text": "Verify SKU list and compute subtotal" }
      ]
    }
  ],
  "edges": [
    { "id": "e1", "from": "OrderApi", "to": "StockCheck", "label": "OrderDraft", "plain": "Passes validated draft" }
  ],
  "configs": {},
  "concepts": [],
  "logicExplainers": []
}
```

### Core Modeling Rules

1. **Logical layout hints & stage details**:
   - `lanes[]`: ordered left-to-right stages (`role: "stage"` default); optionally attach stage-detail fields (`stageCode`, `subtitle`, `plain`, `inputs`, `outputs`, `source`, `flow[]` with optional `nodeRef`, `pseudocode`, `details[]`) to render clickable lane badges (`i` indicator), spine `详情 ↗` buttons, stage overview cards, and 4-tab stage detail modals.
   - `nodes[]`: `lane`, optional `col` (`0, 1, 2...`, inferred from edges if omitted), `tier` (`"config"` above mainline | `"main"` center axis | `"aux"` below mainline), optional `order`, optional `parent` (for `container: true` boxes).
   - `services[]`: **one dashed box per deployed service/process** — never mix multiple distinct services with `/` or `+` inside one service box; reuse the same color palette when one service spans multiple stages.
2. **Structured `flow[]` & `pseudocode`**:
   - Use structured step objects `{ depth: 0..3, tag, text, uses[], sample }` whenever loops, iterators, or branches occur; never skip depth levels (`0 → 2`) and never use meaningless `Step1` labels.
   - Declare iterators as the loop header (`Iterate []OrderItem`) with loop body indented at `depth + 1`.
   - `uses[]`: `[{ kind: "entity"|"config"|"enum", ref, op, note }]` (auto-colored: write/output = green, read/filter = blue, map/sort/weight = orange). `kind: "config"` `ref` **must reference a top-level `configs{}` key** (not a `concepts[cat="config"]` id), and each entry should include a usage `note`.
   - Avoid non-CJK non-whitespace runs of `≥44` characters in `flow[].text` and `uses[].note` (excluding URLs and plain file paths) to prevent modal horizontal overflow; redact secrets in `sample.blocks[].code` as well.
   - `pseudocode`: language-agnostic structured pseudocode (no Go `:= range`, Python `def`, or Java visibility modifiers).
3. **Concept & config hygiene**:
   - Normalize concept names by real data structure (`*Map`/`*Index`, `*Set`, `*Cache`); place 1:1 original identifiers in `alias` and file paths in `source`.
   - Separate scalar IDs from in-memory maps/indexes to maintain **0 symbol conflicts**.
   - Deduplicate full raw configs in top-level `configs{}` (`title`, `source`, `verifiedAt`, `format`, `content`, `note`) without `...` truncation, `example.com`, or `TODO` placeholders; redact all passwords, tokens, and keys as `<redacted>`. Omitted `spine[].fg` automatically falls back to WCAG-readable contrast against the pill background.
   - Label edge transitions sparingly (≤40% labeled — focus on cross-stage/branch edges).
   - Wire `drillDownFlowId` or same-space `drillDownFlowSlug` on nodes to link parent flows to child flows or sub-architectures (resolved at import time and lazily on `?resolve=1`).

## Server-Side Layout, Validation & Import

1. Preview deterministic layout & check errors/warnings (read-only):
   - HTTP: `POST /api/v1/mirror/flows/layout` with `{ "category": "flows", "spec": <logical_spec> }`
   - MCP: `mirror_layout_spec`
2. Dry-run and import into Mirror (auto-layout runs automatically when coordinates are omitted):
   - HTTP: `POST /api/v1/mirror/flows/import-spec` with `{ "target_category": "flows", "slug": "...", "folder_path": "<registered_folder>", "spec": <logical_spec>, "dry_run": true }`
   - MCP: `mirror_import_flow_spec`
   - Once `validation.valid === true` and asset folders are confirmed, re-run with `dry_run: false`.
