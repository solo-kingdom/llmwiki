import {
  CanvasModuleLogicalPayloadSchema,
  type CanvasGroup,
  type CanvasLayoutMode,
  type CanvasLogicalGroup,
  type CanvasLogicalNode,
  type CanvasModulePayload,
  type CanvasNode,
} from "./payload_schema.js";

const DEFAULT_GRID_SIZE = 12;
const CANVAS_PAD_X = 48;
const CANVAS_PAD_Y = 48;
const NODE_GAP_X = 60;
const NODE_GAP_Y = 16;
const GROUP_PAD_X = 20;
const GROUP_PAD_TOP = 40;
const GROUP_PAD_BOTTOM = 20;
const GROUP_GAP_X = 48;
const GROUP_GAP_Y = 36;

function snap(val: number, grid: number): number {
  const g = Math.max(4, Math.round(grid));
  return Math.round(val / g) * g;
}

function defaultNodeSize(
  node: Pick<CanvasLogicalNode, "nodeType" | "displayMode" | "variant" | "targetId" | "targetSlug">,
  childCountByTarget?: ReadonlyMap<string, number>,
  layoutMode?: CanvasLayoutMode,
): { w: number; h: number } {
  if (node.nodeType === "module" && (node.displayMode === "nested" || node.variant === "panel")) {
    const key = node.targetId?.trim() || node.targetSlug?.trim().toLowerCase() || "";
    const childCount = key ? (childCountByTarget?.get(key) ?? 0) : 0;
    if (childCount >= 6) return { w: 264, h: 228 };
    if (childCount >= 4) return { w: 252, h: 192 };
    return { w: 240, h: 156 };
  }
  if (node.nodeType === "module") {
    if (node.variant === "pill" || (layoutMode === "mindmap" && node.variant !== "card")) {
      return { w: 204, h: 40 };
    }
    return { w: 216, h: 72 };
  }
  if (node.nodeType === "note") {
    return { w: 204, h: 96 };
  }
  // mirror_item / wiki_document render as crisp single-row slim chips
  if (node.variant === "card") return { w: 216, h: 68 };
  return { w: 216, h: 38 };
}

function hasExplicitRect(item: { x?: unknown; y?: unknown; w?: unknown; h?: unknown }): boolean {
  return (
    typeof item.x === "number" &&
    Number.isFinite(item.x) &&
    typeof item.y === "number" &&
    Number.isFinite(item.y) &&
    typeof item.w === "number" &&
    Number.isFinite(item.w) &&
    item.w > 0 &&
    typeof item.h === "number" &&
    Number.isFinite(item.h) &&
    item.h > 0
  );
}

/**
 * Returns true if the canvas payload has nodes or groups missing explicit coordinates.
 */
export function needsCanvasAutoLayout(rawPayload: unknown): boolean {
  if (!rawPayload || typeof rawPayload !== "object") return false;
  const canvas = (rawPayload as { canvas?: { nodes?: unknown[]; groups?: unknown[] } }).canvas;
  if (!canvas || typeof canvas !== "object") return false;
  const nodes = Array.isArray(canvas.nodes) ? canvas.nodes : [];
  const groups = Array.isArray(canvas.groups) ? canvas.groups : [];
  for (const n of nodes) {
    if (!n || typeof n !== "object" || !hasExplicitRect(n as Record<string, unknown>)) {
      return true;
    }
  }
  for (const g of groups) {
    if (!g || typeof g !== "object" || !hasExplicitRect(g as Record<string, unknown>)) {
      return true;
    }
  }
  return false;
}

interface SizedNode {
  raw: CanvasLogicalNode;
  w: number;
  h: number;
}

/**
 * Compute topological layers (column indices) for a list of nodes using Kahn + cycle-breaking fallback.
 */
function computeLayers(
  nodeIds: readonly string[],
  edges: ReadonlyArray<{ from: string; to: string }>,
): Map<string, number> {
  const idSet = new Set(nodeIds);
  const indeg = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const id of nodeIds) {
    indeg.set(id, 0);
    outgoing.set(id, []);
  }
  for (const e of edges) {
    if (!idSet.has(e.from) || !idSet.has(e.to) || e.from === e.to) continue;
    outgoing.get(e.from)!.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }

  const layer = new Map<string, number>();
  const remaining = new Set(nodeIds);
  const queue: string[] = nodeIds.filter((id) => (indeg.get(id) ?? 0) === 0);
  for (const id of queue) layer.set(id, 0);

  const visited = new Set<string>();
  while (remaining.size > 0) {
    if (queue.length === 0) {
      let bestId = "";
      let bestDeg = Number.POSITIVE_INFINITY;
      for (const id of nodeIds) {
        if (!remaining.has(id)) continue;
        const d = indeg.get(id) ?? 0;
        if (d < bestDeg) {
          bestDeg = d;
          bestId = id;
        }
      }
      if (!bestId) break;
      layer.set(bestId, layer.get(bestId) ?? 0);
      queue.push(bestId);
    }

    const u = queue.shift()!;
    if (visited.has(u)) continue;
    visited.add(u);
    remaining.delete(u);
    const uLayer = layer.get(u) ?? 0;
    for (const v of outgoing.get(u) ?? []) {
      if (!remaining.has(v)) continue;
      layer.set(v, Math.max(layer.get(v) ?? 0, uLayer + 1));
      const nextDeg = Math.max(0, (indeg.get(v) ?? 1) - 1);
      indeg.set(v, nextDeg);
      if (nextDeg === 0) queue.push(v);
    }
  }

  return layer;
}

/**
 * Lay out a subset of nodes left-to-right in compact mind-map / topological columns
 * with barycenter ordering and vertical centering of columns for clean organic branches.
 */
function layoutNodeSubset(
  items: readonly SizedNode[],
  edges: ReadonlyArray<{ from: string; to: string }>,
  grid: number,
): { positions: Map<string, { x: number; y: number; w: number; h: number }>; width: number; height: number } {
  const positions = new Map<string, { x: number; y: number; w: number; h: number }>();
  if (items.length === 0) return { positions, width: 0, height: 0 };

  const idSet = new Set(items.map((i) => i.raw.id));
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  for (const item of items) {
    incoming.set(item.raw.id, []);
    outgoing.set(item.raw.id, []);
  }
  for (const e of edges) {
    if (!idSet.has(e.from) || !idSet.has(e.to) || e.from === e.to) continue;
    outgoing.get(e.from)!.push(e.to);
    incoming.get(e.to)!.push(e.from);
  }

  const layers = computeLayers(
    items.map((i) => i.raw.id),
    edges,
  );

  // If all nodes have no internal edges and there are > 4, pack into compact columns (max 2-3 cols)
  const maxLayer = Math.max(0, ...[...layers.values()]);
  const columns = new Map<number, SizedNode[]>();
  if (maxLayer === 0 && items.length > 4) {
    const colCount = items.length <= 8 ? 2 : 3;
    const perCol = Math.ceil(items.length / colCount);
    items.forEach((item, idx) => {
      const col = Math.floor(idx / perCol);
      const list = columns.get(col) ?? [];
      list.push(item);
      columns.set(col, list);
    });
  } else {
    for (const item of items) {
      const col = layers.get(item.raw.id) ?? 0;
      const list = columns.get(col) ?? [];
      list.push(item);
      columns.set(col, list);
    }
  }

  const colKeys = [...columns.keys()].sort((a, b) => a - b);
  const colHeights = new Map<number, number>();
  const colWidths = new Map<number, number>();
  const colX = new Map<number, number>();

  let curX = 0;
  for (const colIdx of colKeys) {
    const colNodes = columns.get(colIdx) ?? [];
    const colW = Math.max(...colNodes.map((n) => n.w));
    const colH =
      colNodes.reduce((acc, n) => acc + n.h, 0) + Math.max(0, colNodes.length - 1) * NODE_GAP_Y;
    colX.set(colIdx, snap(curX, grid));
    colWidths.set(colIdx, colW);
    colHeights.set(colIdx, colH);
    curX += colW + NODE_GAP_X;
  }

  const maxColH = Math.max(0, ...[...colHeights.values()]);
  const placedCenterY = new Map<string, number>();

  // Pass 1: Place each column left-to-right, ordering nodes by average parent Y to minimize crossings
  // and vertically centering shorter columns relative to the tallest column (mind-map fan feel).
  for (const colIdx of colKeys) {
    const colNodes = [...(columns.get(colIdx) ?? [])];
    if (colIdx > 0 && maxLayer > 0) {
      const origIndex = new Map(colNodes.map((n, i) => [n.raw.id, i]));
      colNodes.sort((a, b) => {
        const aParents = (incoming.get(a.raw.id) ?? [])
          .map((pid) => placedCenterY.get(pid))
          .filter((v): v is number => v !== undefined);
        const bParents = (incoming.get(b.raw.id) ?? [])
          .map((pid) => placedCenterY.get(pid))
          .filter((v): v is number => v !== undefined);
        const aAvg = aParents.length > 0 ? aParents.reduce((s, v) => s + v, 0) / aParents.length : Number.POSITIVE_INFINITY;
        const bAvg = bParents.length > 0 ? bParents.reduce((s, v) => s + v, 0) / bParents.length : Number.POSITIVE_INFINITY;
        if (aAvg !== bAvg) return aAvg - bAvg;
        return (origIndex.get(a.raw.id) ?? 0) - (origIndex.get(b.raw.id) ?? 0);
      });
    }

    const colH = colHeights.get(colIdx) ?? 0;
    const x = colX.get(colIdx) ?? 0;
    let curY = maxLayer > 0 ? Math.max(0, snap((maxColH - colH) / 2, grid)) : 0;

    for (const node of colNodes) {
      const y = snap(curY, grid);
      positions.set(node.raw.id, { x, y, w: node.w, h: node.h });
      placedCenterY.set(node.raw.id, y + node.h / 2);
      curY += node.h + NODE_GAP_Y;
    }
  }

  // Normalize minY to 0 cleanly
  let minY = Number.POSITIVE_INFINITY;
  let maxBottom = 0;
  for (const pos of positions.values()) {
    minY = Math.min(minY, pos.y);
  }
  if (!Number.isFinite(minY)) minY = 0;
  for (const pos of positions.values()) {
    pos.y = snap(pos.y - minY, grid);
    maxBottom = Math.max(maxBottom, pos.y + pos.h);
  }

  const width = Math.max(0, curX - NODE_GAP_X);
  return { positions, width, height: maxBottom };
}

export interface CanvasLayoutOptions {
  force?: boolean;
  childCountByTarget?: ReadonlyMap<string, number>;
}

/**
 * Materialize deterministic 12px-grid coordinates for a logical or partial CanvasModulePayload.
 * Preserves existing coordinates unless `force: true` or coordinates are missing.
 */
export function layoutCanvasPayload(
  rawPayload: unknown,
  options: CanvasLayoutOptions = {},
): CanvasModulePayload {
  const parsed = CanvasModuleLogicalPayloadSchema.parse(rawPayload ?? {});
  if (!parsed.canvas) {
    return parsed as CanvasModulePayload;
  }

  const grid = parsed.canvas.gridSize ?? DEFAULT_GRID_SIZE;
  const force = options.force === true;
  const rawNodes = parsed.canvas.nodes ?? [];
  const rawGroups = parsed.canvas.groups ?? [];
  const edges = parsed.canvas.edges ?? [];
  const layoutMode = parsed.canvas.layoutMode;

  if (!force && !needsCanvasAutoLayout(parsed)) {
    return {
      ...parsed,
      canvas: {
        gridSize: grid,
        defaultExpandDepth: parsed.canvas.defaultExpandDepth ?? 1,
        ...(layoutMode ? { layoutMode } : {}),
        groups: rawGroups as CanvasGroup[],
        nodes: rawNodes as CanvasNode[],
        edges,
      },
    };
  }

  const sizedNodes: SizedNode[] = rawNodes.map((n) => {
    const def = defaultNodeSize(n, options.childCountByTarget, layoutMode);
    const w = snap(!force && typeof n.w === "number" && n.w >= 96 ? n.w : def.w, grid);
    const h = snap(!force && typeof n.h === "number" && n.h >= 32 ? n.h : def.h, grid);
    return { raw: n, w, h };
  });

  const groupIdSet = new Set(rawGroups.map((g) => g.id));
  const nodesByGroup = new Map<string, SizedNode[]>();
  const ungrouped: SizedNode[] = [];

  for (const sn of sizedNodes) {
    if (sn.raw.parentGroupId && groupIdSet.has(sn.raw.parentGroupId)) {
      const list = nodesByGroup.get(sn.raw.parentGroupId) ?? [];
      list.push(sn);
      nodesByGroup.set(sn.raw.parentGroupId, list);
    } else {
      ungrouped.push(sn);
    }
  }

  const finalNodes = new Map<string, CanvasNode>();
  const finalGroups: CanvasGroup[] = [];

  let cursorX = CANVAS_PAD_X;
  let cursorY = CANVAS_PAD_Y;
  let rowMaxH = 0;
  const maxRowWidth = 1320;

  // 1. Lay out each declared group as a compact padded block
  for (const g of rawGroups) {
    const members = nodesByGroup.get(g.id) ?? [];
    const local = layoutNodeSubset(members, edges, grid);
    const boxW = snap(Math.max(240, local.width + GROUP_PAD_X * 2), grid);
    const boxH = snap(Math.max(120, local.height + GROUP_PAD_TOP + GROUP_PAD_BOTTOM), grid);

    if (cursorX > CANVAS_PAD_X && cursorX + boxW > maxRowWidth) {
      cursorX = CANVAS_PAD_X;
      cursorY = snap(cursorY + rowMaxH + GROUP_GAP_Y, grid);
      rowMaxH = 0;
    }

    const gx = snap(cursorX, grid);
    const gy = snap(cursorY, grid);
    finalGroups.push({
      ...(g as CanvasLogicalGroup),
      x: gx,
      y: gy,
      w: boxW,
      h: boxH,
    });

    for (const m of members) {
      const pos = local.positions.get(m.raw.id)!;
      finalNodes.set(m.raw.id, {
        ...m.raw,
        x: snap(gx + GROUP_PAD_X + pos.x, grid),
        y: snap(gy + GROUP_PAD_TOP + pos.y, grid),
        w: pos.w,
        h: pos.h,
      });
    }

    cursorX = snap(gx + boxW + GROUP_GAP_X, grid);
    rowMaxH = Math.max(rowMaxH, boxH);
  }

  // 2. Lay out ungrouped nodes cleanly alongside or below groups
  if (ungrouped.length > 0) {
    const startY = finalGroups.length > 0 ? snap(cursorY + rowMaxH + GROUP_GAP_Y, grid) : CANVAS_PAD_Y;
    const local = layoutNodeSubset(ungrouped, edges, grid);
    for (const sn of ungrouped) {
      const pos = local.positions.get(sn.raw.id)!;
      finalNodes.set(sn.raw.id, {
        ...sn.raw,
        x: snap(CANVAS_PAD_X + pos.x, grid),
        y: snap(startY + pos.y, grid),
        w: pos.w,
        h: pos.h,
      });
    }
  }

  const orderedNodes = rawNodes.map((n) => finalNodes.get(n.id)!);

  return {
    ...parsed,
    canvas: {
      gridSize: grid,
      defaultExpandDepth: parsed.canvas.defaultExpandDepth ?? 1,
      ...(layoutMode ? { layoutMode } : {}),
      groups: finalGroups,
      nodes: orderedNodes,
      edges,
    },
  };
}
