import {
  FlowAtlasLogicalSpecSchema,
  type AtlasDiagramType,
  type FlowAtlasEdge,
  type FlowAtlasLane,
  type FlowAtlasLogicalLane,
  type FlowAtlasLogicalNode,
  type FlowAtlasNode,
  type FlowAtlasService,
  type FlowAtlasSpec,
  type FlowAtlasSpineItem,
} from "./payload_schema.js";

// ---------------------------------------------------------------------------
// Shared pure geometry helpers (aligned with web/src/components/flow-atlas/geometry.ts)
// ---------------------------------------------------------------------------

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const SVC_PAD_X = 20;
export const SVC_PAD_TOP = 36;
export const SVC_PAD_BOT = 18;
export const SVC_BADGE_PROTRUSION = 11;
export const LANE_HEADER_CLEARANCE = 68;

const TIER_ORDER: Record<string, number> = { config: 0, main: 1, aux: 2 };
const SAME_SVC_VGAP = 42;
const DIFF_SVC_VGAP = 104;
const COL_GAP = 116;
const LANE_GAP = 36;
const LANE_PAD_X = 44;
const LANE_PAD_BOT = 44;
const CANVAS_MARGIN = 28;
const TRACK_SPACING = 20;

// 2D Architecture layout constants
const ARCH_LAYER_HEADER_H = 54;
const ARCH_ZONE_HEADER_H = 44;
const ARCH_INFRA_HEADER_H = 44;
const ARCH_ZONE_PAD_X = 28;
const ARCH_ZONE_PAD_BOT = 24;
const ARCH_NODE_HGAP = 58;
const ARCH_NODE_VGAP = 52;
const ARCH_SVC_EXTRA_X = 18;
const ARCH_SVC_EXTRA_TOP = 28;
const ARCH_SVC_EXTRA_BOT = 16;
const ARCH_ZONE_HGAP = 50;
const ARCH_ZONE_VGAP = 40;
const ARCH_BAND_GAP = 80;
const ARCH_BAND_COL_GAP = 68;
const ARCH_TRACK_SPACING = 18;

export function estTextWidth(text: string, fontSize: number): number {
  let total = 0;
  for (const ch of String(text || "")) {
    const code = ch.charCodeAt(0);
    if (code > 0x2e7f || "→←↔×·—–…".includes(ch)) {
      total += fontSize * 1.02;
    } else if (ch >= "A" && ch <= "Z") {
      total += fontSize * 0.64;
    } else if (" iltfrjI1.,:;|!".includes(ch)) {
      total += fontSize * 0.36;
    } else {
      total += fontSize * 0.56;
    }
  }
  return total;
}

export function rectsOverlap(a: Rect, b: Rect, tol = 2): boolean {
  return !(
    a.x + a.w <= b.x + tol ||
    b.x + b.w <= a.x + tol ||
    a.y + a.h <= b.y + tol ||
    b.y + b.h <= a.y + tol
  );
}

export function rectGap(a: Rect, b: Rect): number {
  const dx = Math.max(0, Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w)));
  const dy = Math.max(0, Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h)));
  return Math.hypot(dx, dy);
}

export function rectContains(outer: Rect, inner: Rect, tol = 2): boolean {
  return (
    inner.x >= outer.x - tol &&
    inner.y >= outer.y - tol &&
    inner.x + inner.w <= outer.x + outer.w + tol &&
    inner.y + inner.h <= outer.y + outer.h + tol
  );
}

export function segCrossesRect(
  p1: [number, number],
  p2: [number, number],
  rect: Rect,
  inset = 3,
): boolean {
  const xMin = rect.x + inset;
  const xMax = rect.x + rect.w - inset;
  const yMin = rect.y + inset;
  const yMax = rect.y + rect.h - inset;
  if (xMin >= xMax || yMin >= yMax) return false;

  const [x1, y1] = p1;
  const [x2, y2] = p2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const tests: Array<[number, number]> = [
    [-dx, x1 - xMin],
    [dx, xMax - x1],
    [-dy, y1 - yMin],
    [dy, yMax - y1],
  ];
  for (const [p, q] of tests) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 < t1;
}

export function computeServiceBox(
  svc: FlowAtlasService,
  nodesById: Map<string, { x: number; y: number; w: number; h: number }>,
): Rect {
  if (
    typeof svc.x === "number" &&
    typeof svc.y === "number" &&
    typeof svc.w === "number" &&
    typeof svc.h === "number"
  ) {
    return { x: svc.x, y: svc.y, w: svc.w, h: svc.h };
  }
  const members = (svc.nodes ?? [])
    .map((id) => nodesById.get(id))
    .filter((n): n is { x: number; y: number; w: number; h: number } => Boolean(n));
  if (members.length === 0) return { x: 0, y: 0, w: 120, h: 80 };
  const minX = Math.min(...members.map((n) => n.x)) - SVC_PAD_X;
  const minY = Math.min(...members.map((n) => n.y)) - SVC_PAD_TOP;
  const maxX = Math.max(...members.map((n) => n.x + n.w)) + SVC_PAD_X;
  const maxY = Math.max(...members.map((n) => n.y + n.h)) + SVC_PAD_BOT;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function hasLaneDetail(lane: {
  plain?: string;
  inputs?: string;
  outputs?: string;
  flow?: unknown[];
  pseudocode?: string;
  details?: string[];
  source?: string;
  stageCode?: string;
  subtitle?: string;
}): boolean {
  if (lane.plain?.trim() || lane.inputs?.trim() || lane.outputs?.trim()) return true;
  if (lane.pseudocode?.trim() || lane.source?.trim() || lane.stageCode?.trim() || lane.subtitle?.trim()) return true;
  if (Array.isArray(lane.flow) && lane.flow.length > 0) return true;
  if (Array.isArray(lane.details) && lane.details.length > 0) return true;
  return false;
}

export function laneBadgeRect(
  lane: {
    x: number;
    y: number;
    label: string;
    plain?: string;
    inputs?: string;
    outputs?: string;
    flow?: unknown[];
    pseudocode?: string;
    details?: string[];
    source?: string;
    stageCode?: string;
    subtitle?: string;
  },
): Rect {
  const extra = hasLaneDetail(lane) ? 24 : 0;
  const lbw = Math.max(96, Math.ceil(estTextWidth(lane.label || "", 12) + 30 + extra));
  return { x: lane.x + 16, y: lane.y + 12, w: lbw, h: 26 };
}

export function serviceBadgeRect(svc: FlowAtlasService, box: Rect): Rect {
  let font = 10.5;
  let needBw = Math.ceil(estTextWidth(svc.name || "", font) + 22);
  if (needBw > box.w - 12) {
    font = 9.5;
    needBw = Math.ceil(estTextWidth(svc.name || "", font) + 18);
  }
  const bw = Math.min(Math.max(40, box.w - 8), Math.max(96, needBw));
  return { x: box.x + 8, y: box.y - SVC_BADGE_PROTRUSION, w: bw, h: 21 };
}

export function spineCapsuleRect(
  sp: FlowAtlasSpineItem,
  idx: number,
  lanesById: Map<string, Rect>,
): Rect {
  const laneRef = sp.lane ? lanesById.get(sp.lane) : undefined;
  return {
    x: sp.x ?? (laneRef ? laneRef.x : 24 + idx * 320),
    y: sp.y ?? 16,
    w: sp.w ?? (laneRef ? laneRef.w : 300),
    h: sp.h ?? 48,
  };
}

export function autoEdgePoints(src: Rect, dst: Rect): Array<[number, number]> {
  const scx = src.x + src.w / 2;
  const scy = src.y + src.h / 2;
  const dcx = dst.x + dst.w / 2;
  const dcy = dst.y + dst.h / 2;

  if (dst.x >= src.x + src.w - 4) {
    const p0: [number, number] = [src.x + src.w, scy];
    const p3: [number, number] = [dst.x, dcy];
    if (Math.abs(scy - dcy) < 4) return [p0, p3];
    const mx = (p0[0] + p3[0]) / 2;
    return [p0, [mx, p0[1]], [mx, p3[1]], p3];
  }
  if (src.x >= dst.x + dst.w - 4) {
    const p0: [number, number] = [src.x, scy];
    const p3: [number, number] = [dst.x + dst.w, dcy];
    if (Math.abs(scy - dcy) < 4) return [p0, p3];
    const mx = (p0[0] + p3[0]) / 2;
    return [p0, [mx, p0[1]], [mx, p3[1]], p3];
  }
  if (dst.y >= src.y + src.h - 4) {
    const p0: [number, number] = [scx, src.y + src.h];
    const p3: [number, number] = [dcx, dst.y];
    if (Math.abs(scx - dcx) < 4) return [p0, p3];
    const my = (p0[1] + p3[1]) / 2;
    return [p0, [p0[0], my], [p3[0], my], p3];
  }
  const p0: [number, number] = [scx, src.y];
  const p3: [number, number] = [dcx, dst.y + dst.h];
  if (Math.abs(scx - dcx) < 4) return [p0, p3];
  const my = (p0[1] + p3[1]) / 2;
  return [p0, [p0[0], my], [p3[0], my], p3];
}

function longestSegment(pts: Array<[number, number]>): [[number, number], [number, number], number] {
  if (pts.length === 0) return [[0, 0], [0, 0], 0];
  if (pts.length === 1) return [pts[0]!, pts[0]!, 0];
  let bestP0 = pts[0]!;
  let bestP1 = pts[1]!;
  let bestLen = -1;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    if (len > bestLen) {
      bestLen = len;
      bestP0 = p0;
      bestP1 = p1;
    }
  }
  return [bestP0, bestP1, Math.max(0, bestLen)];
}

export function bestLabelPos(pts: Array<[number, number]>): [number, number] {
  const [p0, p1] = longestSegment(pts);
  return [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
}

export function edgeLabelRect(label: string, pos: [number, number]): Rect {
  const lw = Math.max(56, Math.ceil(estTextWidth(label, 10.5) + 18));
  return { x: pos[0] - lw / 2, y: pos[1] - 10, w: lw, h: 20 };
}

function pointSegmentDistance(pt: [number, number], p0: [number, number], p1: [number, number]): number {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(pt[0] - p0[0], pt[1] - p0[1]);
  const t = Math.max(0, Math.min(1, ((pt[0] - p0[0]) * dx + (pt[1] - p0[1]) * dy) / lenSq));
  return Math.hypot(pt[0] - (p0[0] + t * dx), pt[1] - (p0[1] + t * dy));
}

function hostSegmentForLabel(
  pts: Array<[number, number]>,
  pos: [number, number],
): { p0: [number, number]; p1: [number, number]; segLen: number; isH: boolean } {
  if (pts.length < 2) return { p0: [0, 0], p1: [0, 0], segLen: 0, isH: true };
  let best = { p0: pts[0]!, p1: pts[1]!, segLen: 0, isH: true };
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    const d = pointSegmentDistance(pos, p0, p1);
    const segLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    if (d < bestDist || (Math.abs(d - bestDist) < 1e-6 && segLen > best.segLen)) {
      bestDist = d;
      best = { p0, p1, segLen, isH: Math.abs(p1[1] - p0[1]) <= Math.abs(p1[0] - p0[0]) };
    }
  }
  return best;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function roundPts(pts: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const [x, y] of pts) {
    const rx = round1(x);
    const ry = round1(y);
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev[0] - rx) < 0.2 && Math.abs(prev[1] - ry) < 0.2) continue;
    out.push([rx, ry]);
  }
  // Remove redundant collinear middle points
  if (out.length <= 2) return out;
  const cleaned: Array<[number, number]> = [out[0]!];
  for (let i = 1; i < out.length - 1; i += 1) {
    const a = cleaned[cleaned.length - 1]!;
    const b = out[i]!;
    const c = out[i + 1]!;
    const sameX = Math.abs(a[0] - b[0]) < 0.5 && Math.abs(b[0] - c[0]) < 0.5;
    const sameY = Math.abs(a[1] - b[1]) < 0.5 && Math.abs(b[1] - c[1]) < 0.5;
    if (sameX || sameY) continue;
    cleaned.push(b);
  }
  cleaned.push(out[out.length - 1]!);
  return cleaned;
}

function pathCrossesAny(
  pts: Array<[number, number]>,
  obstacles: Array<{ id: string; rect: Rect }>,
  ignoreIds: Set<string>,
  inset = 2,
): boolean {
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    for (const obs of obstacles) {
      if (ignoreIds.has(obs.id)) continue;
      if (segCrossesRect(p0, p1, obs.rect, inset)) return true;
    }
  }
  return false;
}

function estimateNodeSize(node: Pick<FlowAtlasLogicalNode, "entity" | "subtitle" | "milestone" | "kind" | "w" | "h">): [number, number] {
  if (typeof node.w === "number" && typeof node.h === "number" && node.w > 0 && node.h > 0) {
    return [Math.round(node.w), Math.round(node.h)];
  }
  const entW = estTextWidth(node.entity || "", 12) + 36;
  const subW = node.subtitle ? estTextWidth(node.subtitle, 10) + 44 : 0;
  const w = Math.max(168, Math.ceil(Math.max(entW, subW) / 4) * 4);
  let h = 54;
  if (node.milestone || node.kind === "hub") h = 74;
  else if (node.subtitle) h = 68;
  return [w, h];
}

function hasCompleteRect(obj: { x?: number; y?: number; w?: number; h?: number }): obj is Rect {
  return (
    typeof obj.x === "number" &&
    typeof obj.y === "number" &&
    typeof obj.w === "number" &&
    obj.w > 0 &&
    typeof obj.h === "number" &&
    obj.h > 0
  );
}

/**
 * Determine whether a raw atlas spec omits pixel geometry on any lane or node
 * (or omits canvas dimensions), indicating server-side auto-layout should run.
 */
export function needsAutoLayout(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  const meta = rec.meta && typeof rec.meta === "object" ? (rec.meta as Record<string, unknown>) : undefined;
  if (meta?.diagramType === "matrix" || (rec.matrix && !Array.isArray(rec.matrix) && (!Array.isArray(rec.nodes) || rec.nodes.length === 0))) {
    return false;
  }
  const lanes = Array.isArray(rec.lanes) ? rec.lanes : [];
  const nodes = Array.isArray(rec.nodes) ? rec.nodes : [];
  if (nodes.length === 0) return false;
  for (const lane of lanes) {
    if (!lane || typeof lane !== "object") continue;
    const l = lane as Record<string, unknown>;
    if (
      typeof l.x !== "number" ||
      typeof l.y !== "number" ||
      typeof l.w !== "number" ||
      l.w <= 0 ||
      typeof l.h !== "number" ||
      l.h <= 0
    ) {
      return true;
    }
  }
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const n = node as Record<string, unknown>;
    if (
      typeof n.x !== "number" ||
      typeof n.y !== "number" ||
      typeof n.w !== "number" ||
      n.w <= 0 ||
      typeof n.h !== "number" ||
      n.h <= 0
    ) {
      return true;
    }
  }
  return false;
}

export function resolveDiagramType(spec: { meta?: { diagramType?: AtlasDiagramType }; matrix?: unknown }): AtlasDiagramType {
  if (spec.meta?.diagramType === "matrix") return "matrix";
  if (spec.meta?.diagramType === "architecture") return "architecture";
  if (spec.meta?.diagramType === "flow") return "flow";
  if (spec.matrix && typeof spec.matrix === "object") return "matrix";
  return "flow";
}

function placeEdgeLabels(
  edges: FlowAtlasEdge[],
  nodesById: Map<string, FlowAtlasNode>,
  lanes: FlowAtlasLane[],
  services: FlowAtlasService[],
  spineList: FlowAtlasSpineItem[],
  force: boolean,
  isArchitecture = false,
): void {
  const leafRects: Rect[] = [];
  const badgeRects: Rect[] = lanes.map((l) => laneBadgeRect(l));
  for (const n of nodesById.values()) {
    if (!n.container) {
      leafRects.push({ x: n.x, y: n.y, w: n.w, h: n.h });
      // Protect top-right drill-down badge protrusion so edge labels never cover it
      if (n.drillDownFlowId) {
        badgeRects.push({ x: n.x + n.w - 72, y: n.y - 14, w: 76, h: 20 });
      }
    }
  }
  if (isArchitecture) {
    // Protect full lane/zone header strips (badge + inline/stacked subtitle) in 2D architecture mode
    for (const l of lanes) {
      badgeRects.push({ x: l.x + 8, y: l.y + 6, w: Math.max(80, l.w - 16), h: l.subtitle ? 44 : 34 });
    }
  }
  const laneRectMap = new Map<string, Rect>(lanes.map((l) => [l.id, { x: l.x, y: l.y, w: l.w, h: l.h }]));
  for (const s of services) {
    const members = (s.nodes ?? []).filter((id) => nodesById.has(id));
    if (members.length > 0 || hasCompleteRect(s)) {
      const box = computeServiceBox(s, nodesById);
      badgeRects.push(serviceBadgeRect(s, box));
    }
  }
  spineList.forEach((sp, idx) => {
    badgeRects.push(spineCapsuleRect(sp, idx, laneRectMap));
  });

  const placedLabels: Rect[] = [];
  const allEdgeSegments: Array<{ edgeId: string; p0: [number, number]; p1: [number, number] }> = [];
  for (const ed of edges) {
    const src = nodesById.get(ed.from);
    const dst = nodesById.get(ed.to);
    if (!src || !dst) continue;
    const pts = ed.points && ed.points.length >= 2 ? ed.points : autoEdgePoints(src, dst);
    for (let i = 0; i < pts.length - 1; i += 1) {
      allEdgeSegments.push({ edgeId: ed.id, p0: pts[i]!, p1: pts[i + 1]! });
    }
  }

  for (const e of edges) {
    if (!e.label) continue;
    const src = nodesById.get(e.from);
    const dst = nodesById.get(e.to);
    if (!src || !dst) continue;
    const pts = e.points && e.points.length >= 2 ? e.points : autoEdgePoints(src, dst);
    if (e.labelPos && !force) {
      placedLabels.push(edgeLabelRect(e.label, e.labelPos));
      continue;
    }

    const lw = Math.max(56, Math.ceil(estTextWidth(e.label, 10.5) + 18));
    const segs: Array<{ prio: number; negLen: number; p0: [number, number]; p1: [number, number]; isH: boolean }> = [];
    for (let i = 0; i < pts.length - 1; i += 1) {
      const p0 = pts[i]!;
      const p1 = pts[i + 1]!;
      const segLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      const isH = Math.abs(p1[1] - p0[1]) <= Math.abs(p1[0] - p0[0]);
      const fits = !isH || segLen >= lw + 12;
      const prio = isH && fits ? 0 : fits ? 1 : 2;
      segs.push({ prio, negLen: -segLen, p0, p1, isH });
    }
    segs.sort((a, b) => a.prio - b.prio || a.negLen - b.negLen);

    let chosen = bestLabelPos(pts);
    let found = false;
    const tCandidates = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74];
    for (const avoidForeignEdges of [true, false]) {
      for (const seg of segs) {
        for (const t of tCandidates) {
          const cx = seg.p0[0] + (seg.p1[0] - seg.p0[0]) * t;
          const cy = seg.p0[1] + (seg.p1[1] - seg.p0[1]) * t;
          const offsets: Array<[number, number]> = seg.isH
            ? [[0, 0], [0, -14], [0, 14]]
            : [[0, 0], [0, -16], [0, 16]];
          for (const [ox, oy] of offsets) {
            const cand: [number, number] = [round1(cx + ox), round1(cy + oy)];
            const lrect = edgeLabelRect(e.label, cand);
            if (badgeRects.some((r) => rectsOverlap(lrect, r, 0))) continue;
            if (leafRects.some((r) => rectsOverlap(lrect, r, 1))) continue;
            if (placedLabels.some((r) => rectsOverlap(lrect, r, 0))) continue;
            if (
              avoidForeignEdges &&
              allEdgeSegments.some(
                (s) => s.edgeId !== e.id && segCrossesRect(s.p0, s.p1, lrect, 1),
              )
            ) {
              continue;
            }
            const host = hostSegmentForLabel(pts, cand);
            if (host.isH && host.segLen > 0 && lrect.w > host.segLen - 12 && seg.prio < 2) continue;
            chosen = cand;
            found = true;
            break;
          }
          if (found) break;
        }
        if (found) break;
      }
      if (found) break;
    }

    e.labelPos = [round1(chosen[0]), round1(chosen[1])];
    placedLabels.push(edgeLabelRect(e.label, e.labelPos));
  }
}

// ---------------------------------------------------------------------------
// Engine 1: 1D Flow Atlas Layout (deterministic left-to-right column & swimlane layout)
// ---------------------------------------------------------------------------

function inferFlowTier(node: FlowAtlasLogicalNode): "config" | "main" | "aux" {
  if (node.tier && node.tier in TIER_ORDER) return node.tier;
  if (node.kind === "config") return "config";
  return "main";
}

function resolveLaneId(
  node: FlowAtlasLogicalNode,
  lanesById: Map<string, FlowAtlasLogicalLane>,
  lanesByLabel: Map<string, FlowAtlasLogicalLane>,
  defaultLaneId: string,
): string {
  if (node.lane && lanesById.has(node.lane)) return node.lane;
  if (node.lane && lanesByLabel.has(node.lane)) return lanesByLabel.get(node.lane)!.id;
  return defaultLaneId;
}

function assignFlowLaneColumns(
  laneNodes: FlowAtlasLogicalNode[],
  edges: FlowAtlasEdge[],
): Map<string, number> {
  const ids = new Set(laneNodes.map((n) => n.id));
  const declIdx = new Map<string, number>(laneNodes.map((n, i) => [n.id, i]));
  const explicit = new Map<string, number>();
  for (const n of laneNodes) {
    if (typeof n.col === "number" && Number.isInteger(n.col) && n.col >= 0) {
      explicit.set(n.id, n.col);
    }
  }

  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const id of ids) {
    preds.set(id, []);
    succs.set(id, []);
  }
  for (const e of edges) {
    if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) continue;
    if (explicit.has(e.from) && explicit.has(e.to) && explicit.get(e.from)! >= explicit.get(e.to)!) {
      continue;
    }
    if (declIdx.get(e.from)! < declIdx.get(e.to)! || (explicit.has(e.from) && !explicit.has(e.to))) {
      succs.get(e.from)!.push(e.to);
      preds.get(e.to)!.push(e.from);
    }
  }

  const tierOf = new Map<string, string>(laneNodes.map((n) => [n.id, inferFlowTier(n)]));
  const col = new Map<string, number>(explicit);
  const indeg = new Map<string, number>([...ids].map((id) => [id, preds.get(id)!.length]));
  const queue = [...ids].filter((id) => indeg.get(id) === 0).sort((a, b) => declIdx.get(a)! - declIdx.get(b)!);
  const topo: string[] = [];
  while (queue.length > 0) {
    const u = queue.shift()!;
    topo.push(u);
    for (const v of succs.get(u)!) {
      const next = indeg.get(v)! - 1;
      indeg.set(v, next);
      if (next === 0) {
        queue.push(v);
        queue.sort((a, b) => declIdx.get(a)! - declIdx.get(b)!);
      }
    }
  }
  for (const id of [...ids].sort((a, b) => declIdx.get(a)! - declIdx.get(b)!)) {
    if (!topo.includes(id)) topo.push(id);
  }

  const satelliteAnchor = new Map<string, string>();
  for (const n of laneNodes) {
    if (explicit.has(n.id)) continue;
    const t = tierOf.get(n.id);
    if (t === "config") {
      const mainTargets = succs.get(n.id)!.filter((v) => tierOf.get(v) === "main");
      if (mainTargets.length === 1 && preds.get(n.id)!.length === 0) {
        satelliteAnchor.set(n.id, mainTargets[0]!);
      }
    } else if (t === "aux") {
      const neighbors = [...new Set([...preds.get(n.id)!, ...succs.get(n.id)!])].filter(
        (x) => tierOf.get(x) === "main",
      );
      if (neighbors.length === 1) {
        satelliteAnchor.set(n.id, neighbors[0]!);
      }
    }
  }

  for (const id of topo) {
    if (col.has(id) || satelliteAnchor.has(id)) continue;
    const parentCols = preds
      .get(id)!
      .filter((p) => col.has(p) && !satelliteAnchor.has(p))
      .map((p) => col.get(p)!);
    col.set(id, parentCols.length > 0 ? Math.max(...parentCols) + 1 : 0);
  }
  for (const [id, anchor] of satelliteAnchor) {
    if (!col.has(id)) col.set(id, col.get(anchor) ?? 0);
  }

  if (explicit.size === 0 && col.size > 0) {
    const used = [...new Set(col.values())].sort((a, b) => a - b);
    const remap = new Map<number, number>(used.map((c, idx) => [c, idx]));
    for (const [id, c] of col) col.set(id, remap.get(c)!);
  }
  return col;
}

function routeFlowEdges(
  edges: FlowAtlasEdge[],
  nodesById: Map<string, FlowAtlasNode>,
  force: boolean,
  corridorTopY: number,
  corridorBotY: number,
): { minCorridorY: number; maxCorridorY: number } {
  const obstacles = [...nodesById.values()]
    .filter((n) => !n.container)
    .map((n) => ({ id: n.id, rect: { x: n.x, y: n.y, w: n.w, h: n.h } }));

  const usedMidX = new Map<number, number>();
  let botTrackIdx = 0;
  let topTrackIdx = 0;
  let maxCorridorY = corridorBotY;
  let minCorridorY = corridorTopY;

  for (const e of edges) {
    const src = nodesById.get(e.from);
    const dst = nodesById.get(e.to);
    if (!src || !dst) continue;
    if (e.points && e.points.length >= 2 && !force) continue;

    const ignore = new Set([src.id, dst.id]);
    let direct = autoEdgePoints(src, dst);
    if (!pathCrossesAny(direct, obstacles, ignore)) {
      if (direct.length === 4 && Math.abs(direct[1]![0] - direct[2]![0]) < 1e-6) {
        const mxKey = Math.round(direct[1]![0] / 6);
        const cnt = usedMidX.get(mxKey) ?? 0;
        usedMidX.set(mxKey, cnt + 1);
        if (cnt > 0) {
          const shift = Math.floor((cnt + 1) / 2) * 14 * (cnt % 2 === 1 ? 1 : -1);
          const cand: Array<[number, number]> = [
            direct[0]!,
            [direct[1]![0] + shift, direct[1]![1]],
            [direct[2]![0] + shift, direct[2]![1]],
            direct[3]!,
          ];
          if (!pathCrossesAny(cand, obstacles, ignore)) direct = cand;
        }
      }
      e.points = roundPts(direct);
      continue;
    }

    const scx = src.x + src.w / 2;
    const scy = src.y + src.h / 2;
    const dcx = dst.x + dst.w / 2;
    const dcy = dst.y + dst.h / 2;
    const useTop = inferFlowTier(src) === "config" && inferFlowTier(dst) === "config";
    let candidates: Array<Array<[number, number]>>;

    if (useTop) {
      const ty = corridorTopY - topTrackIdx * TRACK_SPACING;
      topTrackIdx += 1;
      minCorridorY = Math.min(minCorridorY, ty);
      candidates = [
        [[scx, src.y], [scx, ty], [dcx, ty], [dcx, dst.y]],
        [[src.x + src.w, scy], [src.x + src.w + 28, scy], [src.x + src.w + 28, ty], [dst.x - 28, ty], [dst.x - 28, dcy], [dst.x, dcy]],
        [[src.x, scy], [src.x - 28, scy], [src.x - 28, ty], [dst.x + dst.w + 28, ty], [dst.x + dst.w + 28, dcy], [dst.x + dst.w, dcy]],
      ];
    } else {
      const ty = corridorBotY + botTrackIdx * TRACK_SPACING;
      botTrackIdx += 1;
      maxCorridorY = Math.max(maxCorridorY, ty);
      const goRight = dcx >= scx;
      const exitX = goRight ? src.x + src.w + 26 : src.x - 26;
      const enterX = goRight ? dst.x - 26 : dst.x + dst.w + 26;
      const pSrcSide: [number, number] = goRight ? [src.x + src.w, scy] : [src.x, scy];
      const pDstSide: [number, number] = goRight ? [dst.x, dcy] : [dst.x + dst.w, dcy];
      candidates = [
        [[scx, src.y + src.h], [scx, ty], [dcx, ty], [dcx, dst.y + dst.h]],
        [pSrcSide, [exitX, scy], [exitX, ty], [dcx, ty], [dcx, dst.y + dst.h]],
        [[scx, src.y + src.h], [scx, ty], [enterX, ty], [enterX, dcy], pDstSide],
        [pSrcSide, [exitX, scy], [exitX, ty], [enterX, ty], [enterX, dcy], pDstSide],
      ];
    }

    const chosen = candidates.find((cand) => !pathCrossesAny(cand, obstacles, ignore)) ?? candidates[candidates.length - 1]!;
    e.points = roundPts(chosen);
  }

  return { minCorridorY, maxCorridorY };
}

export function layoutFlowAtlas(rawSpec: unknown, options: { force?: boolean } = {}): FlowAtlasSpec {
  const force = options.force === true;
  const parsed = FlowAtlasLogicalSpecSchema.parse(rawSpec);
  const out = structuredClone(parsed);
  out.meta.diagramType ??= "flow";
  const lanes = out.lanes;
  const nodes = out.nodes;
  const edges = out.edges;
  const services = out.services;
  const spineList = out.spine ?? [];

  // Ensure at least one default lane when nodes exist without lanes
  if (lanes.length === 0 && nodes.length > 0) {
    lanes.push({ id: "lane_main", label: "主流程", shortLabel: "主流程", role: "stage" });
  }

  if (force) {
    for (const l of lanes) {
      delete l.x;
      delete l.y;
      delete l.w;
      delete l.h;
    }
    for (const n of nodes) {
      delete n.x;
      delete n.y;
      delete n.w;
      delete n.h;
    }
    for (const s of services) {
      delete s.x;
      delete s.y;
      delete s.w;
      delete s.h;
    }
    for (const e of edges) {
      delete e.points;
      delete e.labelPos;
    }
    for (const sp of spineList) {
      delete sp.x;
      delete sp.y;
      delete sp.w;
      delete sp.h;
    }
    delete out.meta.width;
    delete out.meta.height;
  }

  if (lanes.length === 0 || nodes.length === 0) {
    return {
      ...out,
      meta: { ...out.meta, width: out.meta.width ?? 1680, height: out.meta.height ?? 720 },
      lanes: lanes.map((l, idx) => ({ ...l, x: l.x ?? 24 + idx * 320, y: l.y ?? 24, w: l.w ?? 300, h: l.h ?? 480 })),
      nodes: nodes.map((n, idx) => ({ ...n, x: n.x ?? 48 + idx * 220, y: n.y ?? 100, w: n.w ?? 180, h: n.h ?? 68 })),
    };
  }

  const lanesById = new Map<string, FlowAtlasLogicalLane>(lanes.map((l) => [l.id, l]));
  const lanesByLabel = new Map<string, FlowAtlasLogicalLane>(lanes.map((l) => [l.label, l]));
  const defaultLaneId = lanes[0]!.id;

  const allLanesPos = lanes.every((l) => hasCompleteRect(l));
  const allNodesPos = nodes.every((n) => hasCompleteRect(n));
  if (allLanesPos && allNodesPos && !force) {
    const matLanes = lanes as FlowAtlasLane[];
    const matNodes = nodes as FlowAtlasNode[];
    const nodesById = new Map<string, FlowAtlasNode>(matNodes.map((n) => [n.id, n]));
    const maxY = Math.max(...matLanes.map((l) => l.y + l.h));
    const minY = Math.min(...matLanes.map((l) => l.y));
    routeFlowEdges(edges, nodesById, false, minY + 52, maxY - 24);
    placeEdgeLabels(edges, nodesById, matLanes, services, spineList, false);
    const width = out.meta.width ?? Math.max(...matLanes.map((l) => l.x + l.w)) + CANVAS_MARGIN;
    const height = out.meta.height ?? maxY + CANVAS_MARGIN;
    return {
      ...out,
      meta: { ...out.meta, width: Math.round(width), height: Math.round(height) },
      lanes: matLanes,
      nodes: matNodes,
    };
  }

  const nodeToSvc = new Map<string, string>();
  const svcById = new Map<string, FlowAtlasService>();
  for (const s of services) {
    svcById.set(s.id, s);
    for (const nid of s.nodes ?? []) nodeToSvc.set(nid, s.id);
  }

  const leafNodes = nodes.filter((n) => !n.container);
  const containerNodes = nodes.filter((n) => Boolean(n.container));
  const nodeDeclIndex = new Map<string, number>(nodes.map((n, idx) => [n.id, idx]));

  const laneNodesMap = new Map<string, FlowAtlasLogicalNode[]>(lanes.map((l) => [l.id, []]));
  for (const n of leafNodes) {
    const lid = resolveLaneId(n, lanesById, lanesByLabel, defaultLaneId);
    laneNodesMap.get(lid)!.push(n);
  }

  const laneColMap = new Map<string, Map<string, number>>();
  const nodeSizes = new Map<string, [number, number]>();
  for (const n of leafNodes) {
    nodeSizes.set(n.id, estimateNodeSize(n));
  }
  for (const l of lanes) {
    laneColMap.set(l.id, assignFlowLaneColumns(laneNodesMap.get(l.id)!, edges));
  }

  // Widen single-column service boxes to fit service badge cleanly
  for (const s of services) {
    const members = leafNodes.filter((n) => (s.nodes ?? []).includes(n.id));
    if (members.length === 0) continue;
    const colsSpanned = new Set(
      members.map((n) => {
        const lid = resolveLaneId(n, lanesById, lanesByLabel, defaultLaneId);
        return `${lid}:${laneColMap.get(lid)?.get(n.id) ?? 0}`;
      }),
    );
    if (colsSpanned.size === 1) {
      const needW = Math.ceil((estTextWidth(s.name, 10.5) + 34 - 2 * SVC_PAD_X) / 4) * 4;
      for (const n of members) {
        const [w, h] = nodeSizes.get(n.id)!;
        if (w < needW) nodeSizes.set(n.id, [needW, h]);
      }
    }
  }

  const laneY = spineList.length > 0 ? 84 : 24;
  const contentTopY = laneY + LANE_HEADER_CLEARANCE + SVC_PAD_TOP;

  const groupCell = (list: FlowAtlasLogicalNode[]) =>
    [...list].sort((a, b) => {
      const oa = typeof a.order === "number" ? a.order : 10_000;
      const ob = typeof b.order === "number" ? b.order : 10_000;
      if (oa !== ob) return oa - ob;
      const sa = nodeToSvc.get(a.id) ?? "";
      const sb = nodeToSvc.get(b.id) ?? "";
      if (sa !== sb) return sa.localeCompare(sb);
      return (nodeDeclIndex.get(a.id) ?? 0) - (nodeDeclIndex.get(b.id) ?? 0);
    });

  const stackHeight = (stack: FlowAtlasLogicalNode[]): number => {
    let total = 0;
    for (let i = 0; i < stack.length; i += 1) {
      total += nodeSizes.get(stack[i]!.id)![1];
      if (i > 0) {
        const prevSvc = nodeToSvc.get(stack[i - 1]!.id);
        const curSvc = nodeToSvc.get(stack[i]!.id);
        total += prevSvc && prevSvc === curSvc ? SAME_SVC_VGAP : DIFF_SVC_VGAP;
      }
    }
    return total;
  };

  const buckets = new Map<string, FlowAtlasLogicalNode[]>();
  const laneColIndices = new Map<string, number[]>();
  for (const l of lanes) {
    const lnodes = laneNodesMap.get(l.id)!;
    const cmap = laneColMap.get(l.id)!;
    const cols = cmap.size > 0 ? [...new Set(cmap.values())].sort((a, b) => a - b) : [0];
    laneColIndices.set(l.id, cols);
    for (const n of lnodes) {
      const c = cmap.get(n.id) ?? 0;
      const t = inferFlowTier(n);
      const key = `${l.id}|${c}|${t}`;
      const arr = buckets.get(key) ?? [];
      arr.push(n);
      buckets.set(key, arr);
    }
  }
  for (const [k, v] of buckets) buckets.set(k, groupCell(v));

  let maxConfigH = 0;
  let configToMainGap = SAME_SVC_VGAP;
  let maxMainH = 0;
  let maxMainFirstH = 0;
  let mainToAuxGap = SAME_SVC_VGAP;

  for (const l of lanes) {
    for (const c of laneColIndices.get(l.id)!) {
      const cfgS = buckets.get(`${l.id}|${c}|config`) ?? [];
      const mainS = buckets.get(`${l.id}|${c}|main`) ?? [];
      const auxS = buckets.get(`${l.id}|${c}|aux`) ?? [];
      maxConfigH = Math.max(maxConfigH, stackHeight(cfgS));
      maxMainH = Math.max(maxMainH, stackHeight(mainS));
      if (mainS.length > 0) {
        maxMainFirstH = Math.max(maxMainFirstH, nodeSizes.get(mainS[0]!.id)![1]);
      }
      if (cfgS.length > 0 && mainS.length > 0) {
        configToMainGap =
          nodeToSvc.get(cfgS[cfgS.length - 1]!.id) !== nodeToSvc.get(mainS[0]!.id)
            ? DIFF_SVC_VGAP
            : Math.max(configToMainGap, 76);
      }
      if (mainS.length > 0 && auxS.length > 0) {
        mainToAuxGap =
          nodeToSvc.get(mainS[mainS.length - 1]!.id) !== nodeToSvc.get(auxS[0]!.id)
            ? DIFF_SVC_VGAP
            : Math.max(mainToAuxGap, 76);
      }
    }
  }

  const configY = contentTopY;
  const mainY = maxConfigH > 0 ? configY + maxConfigH + configToMainGap : contentTopY + 24;
  const auxY = mainY + Math.max(maxMainH, 74) + mainToAuxGap;

  let curLaneX = CANVAS_MARGIN;
  const laneXBounds = new Map<string, [number, number]>();
  for (const l of lanes) {
    const cols = laneColIndices.get(l.id)!;
    const colWidths = new Map<number, number>();
    for (const c of cols) {
      const allCol = [
        ...(buckets.get(`${l.id}|${c}|config`) ?? []),
        ...(buckets.get(`${l.id}|${c}|main`) ?? []),
        ...(buckets.get(`${l.id}|${c}|aux`) ?? []),
      ];
      const cw = allCol.length > 0 ? Math.max(...allCol.map((n) => nodeSizes.get(n.id)![0])) : 180;
      colWidths.set(c, cw);
    }
    const minLaneW = Math.max(240, Math.ceil(estTextWidth(l.label, 12) + 84));
    let curX = curLaneX + LANE_PAD_X;
    for (let ci = 0; ci < cols.length; ci += 1) {
      const c = cols[ci]!;
      const cw = colWidths.get(c)!;
      const tierPairs: Array<["config" | "main" | "aux", number]> = [
        ["config", configY],
        ["main", mainY],
        ["aux", auxY],
      ];
      for (const [tierName, baseY] of tierPairs) {
        const stack = buckets.get(`${l.id}|${c}|${tierName}`) ?? [];
        let yCursor = baseY;
        if (tierName === "main" && stack.length === 1 && maxMainFirstH > 0) {
          yCursor = baseY + Math.floor((maxMainFirstH - nodeSizes.get(stack[0]!.id)![1]) / 2);
        }
        for (let i = 0; i < stack.length; i += 1) {
          const n = stack[i]!;
          const [nw, nh] = nodeSizes.get(n.id)!;
          if (!hasCompleteRect(n)) {
            n.x = Math.round(curX + Math.floor((cw - nw) / 2));
            n.y = Math.round(yCursor);
            n.w = Math.round(nw);
            n.h = Math.round(nh);
          }
          if (i + 1 < stack.length) {
            const nextN = stack[i + 1]!;
            const sameSvc = Boolean(nodeToSvc.get(n.id) && nodeToSvc.get(n.id) === nodeToSvc.get(nextN.id));
            yCursor += nh + (sameSvc ? SAME_SVC_VGAP : DIFF_SVC_VGAP);
          }
        }
      }
      curX += cw;
      if (ci < cols.length - 1) curX += COL_GAP;
    }
    const laneW = Math.max(minLaneW, curX + LANE_PAD_X - curLaneX);
    laneXBounds.set(l.id, [curLaneX, laneW]);
    curLaneX += laneW + LANE_GAP;
  }

  // Service-box anti-overlap vertical pass
  const nodesMapForSvc = new Map<string, FlowAtlasNode>();
  for (const n of leafNodes) {
    nodesMapForSvc.set(n.id, n as FlowAtlasNode);
  }
  for (let pass = 0; pass < 6; pass += 1) {
    const svcBoxes: Array<{ outer: Rect; members: FlowAtlasNode[] }> = [];
    for (const s of services) {
      const members = (s.nodes ?? [])
        .map((id) => nodesMapForSvc.get(id))
        .filter((n): n is FlowAtlasNode => Boolean(n && !n.container));
      if (members.length === 0) continue;
      const box = computeServiceBox(s, nodesMapForSvc);
      svcBoxes.push({
        outer: { x: box.x, y: box.y - SVC_BADGE_PROTRUSION, w: box.w, h: box.h + SVC_BADGE_PROTRUSION },
        members,
      });
    }
    let moved = false;
    for (let i = 0; i < svcBoxes.length; i += 1) {
      for (let j = i + 1; j < svcBoxes.length; j += 1) {
        const a = svcBoxes[i]!;
        const b = svcBoxes[j]!;
        const horizOverlap = !(a.outer.x + a.outer.w <= b.outer.x + 4 || b.outer.x + b.outer.w <= a.outer.x + 4);
        if (!horizOverlap) continue;
        if (rectsOverlap(a.outer, b.outer, 0) || rectGap(a.outer, b.outer) < 28) {
          if (a.outer.y <= b.outer.y) {
            const dy = Math.ceil(a.outer.y + a.outer.h + 28 - b.outer.y);
            if (dy > 0) {
              for (const m of b.members) m.y += dy;
              moved = true;
            }
          } else {
            const dy = Math.ceil(b.outer.y + b.outer.h + 28 - a.outer.y);
            if (dy > 0) {
              for (const m of a.members) m.y += dy;
              moved = true;
            }
          }
        }
      }
    }
    if (!moved) break;
  }

  // Container nodes envelope
  const childrenByParent = new Map<string, FlowAtlasNode[]>();
  for (const n of leafNodes) {
    if (n.parent) {
      const arr = childrenByParent.get(n.parent) ?? [];
      arr.push(n as FlowAtlasNode);
      childrenByParent.set(n.parent, arr);
    }
  }
  for (const cn of containerNodes) {
    if (hasCompleteRect(cn) && !force) continue;
    const kids = childrenByParent.get(cn.id) ?? [];
    if (kids.length > 0) {
      const minX = Math.min(...kids.map((k) => k.x)) - 18;
      const minY = Math.min(...kids.map((k) => k.y)) - 48;
      const maxX = Math.max(...kids.map((k) => k.x + k.w)) + 18;
      const maxY = Math.max(...kids.map((k) => k.y + k.h)) + 16;
      cn.x = Math.round(minX);
      cn.y = Math.round(minY);
      cn.w = Math.round(Math.max(maxX - minX, estTextWidth(cn.entity, 12.5) + 32));
      cn.h = Math.round(maxY - minY);
    } else {
      const lid = resolveLaneId(cn, lanesById, lanesByLabel, defaultLaneId);
      const [lx, lw] = laneXBounds.get(lid) ?? [CANVAS_MARGIN, 280];
      cn.x = Math.round(lx + 24);
      cn.y = Math.round(mainY - 40);
      cn.w = Math.round(Math.max(200, lw - 48));
      cn.h = 140;
    }
  }

  const matNodes = nodes as FlowAtlasNode[];
  const nodesById = new Map<string, FlowAtlasNode>(matNodes.map((n) => [n.id, n]));

  let maxContentBottom = laneY + 240;
  for (const n of matNodes) maxContentBottom = Math.max(maxContentBottom, n.y + n.h);
  for (const s of services) {
    const members = (s.nodes ?? []).filter((id) => nodesById.has(id));
    if (members.length > 0) {
      const box = computeServiceBox(s, nodesById);
      maxContentBottom = Math.max(maxContentBottom, box.y + box.h);
    }
  }

  const corridorTopY = laneY + 52;
  const corridorBotY = maxContentBottom + 26;
  const laneHInit = Math.max(460, Math.round(corridorBotY + LANE_PAD_BOT - laneY));

  for (const l of lanes) {
    const [lx, lw] = laneXBounds.get(l.id)!;
    l.x = Math.round(lx);
    l.y = Math.round(laneY);
    l.w = Math.round(lw);
    l.h = laneHInit;
  }

  const matLanes = lanes as FlowAtlasLane[];
  const { maxCorridorY } = routeFlowEdges(edges, nodesById, true, corridorTopY, corridorBotY);
  let finalLaneH = Math.max(laneHInit, Math.round(maxCorridorY + 36 - laneY));

  const totalW = Math.max(...matLanes.map((l) => l.x + l.w), 1200) + CANVAS_MARGIN;
  const leafArea = matNodes.filter((n) => !n.container).reduce((acc, n) => acc + n.w * n.h, 0);
  let canvasH = laneY + finalLaneH + CANVAS_MARGIN;
  if (totalW > 0 && leafArea > 0) {
    const minCanvasH = Math.ceil(leafArea / (0.26 * totalW));
    if (minCanvasH > canvasH) {
      finalLaneH += minCanvasH - canvasH;
      canvasH = laneY + finalLaneH + CANVAS_MARGIN;
    }
  }
  for (const l of matLanes) l.h = finalLaneH;

  placeEdgeLabels(edges, nodesById, matLanes, services, spineList, force);

  return {
    ...out,
    meta: { ...out.meta, width: Math.round(totalW), height: Math.round(canvasH) },
    lanes: matLanes,
    nodes: matNodes,
  };
}

// ---------------------------------------------------------------------------
// Engine 2: 2D Layered & Nested-Zone Architecture Layout
// ---------------------------------------------------------------------------

interface ZoneMeasure {
  id: string;
  minW: number;
  minH: number;
  headerH: number;
  childZones: FlowAtlasLogicalLane[];
  childDirection: "horizontal" | "vertical" | "grid";
  childGridCols: number;
  leafGrid: Array<{
    node: FlowAtlasLogicalNode;
    row: number;
    col: number;
    colSpan: number;
    w: number;
    h: number;
  }>;
  leafRows: number;
  leafCols: number;
  leafColWidths: number[];
  leafRowHeights: number[];
  leafAreaW: number;
  leafAreaH: number;
  childAreaW: number;
  childAreaH: number;
}

type Side = "top" | "bottom" | "left" | "right";

function archHeaderHeight(lane: FlowAtlasLogicalLane, estimatedW?: number): number {
  if (lane.role === "layer") return lane.subtitle ? ARCH_LAYER_HEADER_H + 4 : ARCH_LAYER_HEADER_H;
  if (lane.role === "infra") return ARCH_INFRA_HEADER_H;
  if (lane.subtitle) {
    const labelW = estTextWidth(lane.label, 11.5) + 34;
    const subW = estTextWidth(lane.subtitle, 10) + 16;
    if (estimatedW !== undefined && estimatedW < labelW + subW + 32) {
      return ARCH_ZONE_HEADER_H + 16;
    }
    return ARCH_ZONE_HEADER_H + 6;
  }
  return ARCH_ZONE_HEADER_H;
}

function resolveZoneParentSafe(
  lanes: FlowAtlasLogicalLane[],
): Map<string, string | null> {
  const byId = new Map<string, FlowAtlasLogicalLane>(lanes.map((l) => [l.id, l]));
  const parentOf = new Map<string, string | null>();
  for (const l of lanes) {
    const p = l.parent?.trim();
    if (!p || !byId.has(p) || p === l.id) {
      parentOf.set(l.id, null);
      continue;
    }
    // Cycle guard
    const visited = new Set<string>([l.id]);
    let cur: string | undefined = p;
    let cyclic = false;
    while (cur && byId.has(cur)) {
      if (visited.has(cur)) {
        cyclic = true;
        break;
      }
      visited.add(cur);
      cur = byId.get(cur)!.parent?.trim();
    }
    parentOf.set(l.id, cyclic ? null : p);
  }
  return parentOf;
}

function buildLeafGrid(
  zone: FlowAtlasLogicalLane,
  leaves: FlowAtlasLogicalNode[],
  nodeSizes: Map<string, [number, number]>,
  nodeToSvc: Map<string, string>,
): {
  items: ZoneMeasure["leafGrid"];
  rows: number;
  cols: number;
  colWidths: number[];
  rowHeights: number[];
  areaW: number;
  areaH: number;
} {
  if (leaves.length === 0) {
    return { items: [], rows: 0, cols: 0, colWidths: [], rowHeights: [], areaW: 0, areaH: 0 };
  }

  const hasExplicitPos = leaves.some((n) => typeof n.row === "number" || typeof n.col === "number");
  let cols = zone.gridCols ?? 0;
  if (cols <= 0) {
    if (zone.direction === "vertical") {
      cols = 1;
    } else if (zone.direction === "horizontal" || zone.role === "infra") {
      cols = Math.min(6, Math.max(1, leaves.length));
    } else if (hasExplicitPos) {
      cols = Math.max(
        1,
        ...leaves.map((n) => (typeof n.col === "number" ? n.col : 0) + (n.colSpan ?? 1)),
      );
    } else {
      cols = leaves.length <= 2 ? leaves.length : Math.min(3, Math.ceil(Math.sqrt(leaves.length)));
    }
  }

  const sortedLeaves = [...leaves].sort((a, b) => {
    const ra = typeof a.row === "number" ? a.row : 10_000;
    const rb = typeof b.row === "number" ? b.row : 10_000;
    if (ra !== rb) return ra - rb;
    const ca = typeof a.col === "number" ? a.col : 10_000;
    const cb = typeof b.col === "number" ? b.col : 10_000;
    if (ca !== cb) return ca - cb;
    const oa = typeof a.order === "number" ? a.order : 10_000;
    const ob = typeof b.order === "number" ? b.order : 10_000;
    if (oa !== ob) return oa - ob;
    return 0;
  });

  const occupied = new Set<string>();
  const items: ZoneMeasure["leafGrid"] = [];
  let autoRow = 0;
  let autoCol = 0;

  for (const n of sortedLeaves) {
    const [w, h] = nodeSizes.get(n.id)!;
    const span = Math.max(1, Math.min(cols, n.colSpan ?? 1));
    let r: number;
    let c: number;
    if (typeof n.row === "number" || typeof n.col === "number") {
      r = typeof n.row === "number" ? n.row : 0;
      c = typeof n.col === "number" ? n.col : 0;
      while (
        Array.from({ length: span }, (_, k) => `${r}:${c + k}`).some((k) => occupied.has(k))
      ) {
        c += 1;
        if (c + span > cols) {
          c = 0;
          r += 1;
        }
      }
    } else {
      while (true) {
        if (autoCol + span > cols) {
          autoCol = 0;
          autoRow += 1;
        }
        const clashes = Array.from({ length: span }, (_, k) => `${autoRow}:${autoCol + k}`).some((k) =>
          occupied.has(k),
        );
        if (!clashes) break;
        autoCol += 1;
      }
      r = autoRow;
      c = autoCol;
      autoCol += span;
    }
    for (let k = 0; k < span; k += 1) occupied.add(`${r}:${c + k}`);
    items.push({ node: n, row: r, col: c, colSpan: span, w, h });
  }

  const maxRow = Math.max(...items.map((it) => it.row)) + 1;
  const maxCol = Math.max(cols, ...items.map((it) => it.col + it.colSpan));
  const colWidths = new Array<number>(maxCol).fill(172);
  const rowHeights = new Array<number>(maxRow).fill(64);

  // Single-column width pass
  for (const it of items) {
    if (it.colSpan === 1) {
      const svcExtra = nodeToSvc.has(it.node.id) ? ARCH_SVC_EXTRA_X * 2 : 0;
      colWidths[it.col] = Math.max(colWidths[it.col]!, it.w + svcExtra);
    }
    const svcExtraH = nodeToSvc.has(it.node.id) ? ARCH_SVC_EXTRA_TOP + ARCH_SVC_EXTRA_BOT : 0;
    rowHeights[it.row] = Math.max(rowHeights[it.row]!, it.h + svcExtraH);
  }
  // Multi-col span expansion
  for (const it of items) {
    if (it.colSpan > 1) {
      const spanW =
        colWidths.slice(it.col, it.col + it.colSpan).reduce((a, b) => a + b, 0) +
        (it.colSpan - 1) * ARCH_NODE_HGAP;
      const needW = it.w + (nodeToSvc.has(it.node.id) ? ARCH_SVC_EXTRA_X * 2 : 0);
      if (needW > spanW) {
        const extra = Math.ceil((needW - spanW) / it.colSpan);
        for (let k = 0; k < it.colSpan; k += 1) colWidths[it.col + k] = colWidths[it.col + k]! + extra;
      }
    }
  }

  const areaW = colWidths.reduce((a, b) => a + b, 0) + Math.max(0, maxCol - 1) * ARCH_NODE_HGAP;
  const areaH = rowHeights.reduce((a, b) => a + b, 0) + Math.max(0, maxRow - 1) * ARCH_NODE_VGAP;
  return { items, rows: maxRow, cols: maxCol, colWidths, rowHeights, areaW, areaH };
}

interface CorridorInterval {
  center: number;
  min: number;
  max: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function routeArchEdges(
  edges: FlowAtlasEdge[],
  nodesById: Map<string, FlowAtlasNode>,
  lanes: FlowAtlasLane[],
  force: boolean,
  bandGapIntervals: CorridorInterval[],
  colGapsX: number[],
  outerBounds: Rect,
): { expandedRight: number; expandedBottom: number; expandedLeft: number } {
  const obstacles = [...nodesById.values()]
    .filter((n) => !n.container)
    .map((n) => ({ id: n.id, rect: { x: n.x, y: n.y, w: n.w, h: n.h } }));

  const laneById = new Map<string, FlowAtlasLane>(lanes.map((l) => [l.id, l]));
  const infraLanes = lanes.filter((l) => l.role === "infra");
  const infraTopY = infraLanes.length > 0 ? Math.min(...infraLanes.map((l) => l.y)) : null;

  // Decide preferred exit/entry side per edge
  const edgeSides = new Map<string, { srcSide: Side; dstSide: Side; isLongFeedback: boolean }>();
  const portGroups = new Map<string, Array<{ edgeId: string; otherCoord: number }>>();

  const addPort = (nodeId: string, side: Side, edgeId: string, otherCoord: number) => {
    const key = `${nodeId}:${side}`;
    const list = portGroups.get(key) ?? [];
    list.push({ edgeId, otherCoord });
    portGroups.set(key, list);
  };

  for (const e of edges) {
    const src = nodesById.get(e.from);
    const dst = nodesById.get(e.to);
    if (!src || !dst) continue;
    const scx = src.x + src.w / 2;
    const scy = src.y + src.h / 2;
    const dcx = dst.x + dst.w / 2;
    const dcy = dst.y + dst.h / 2;
    const dx = dcx - scx;
    const dy = dcy - scy;

    const vertDist = Math.abs(dy);
    const isFeedback =
      e.edgeKind === "feedback" ||
      (Boolean(e.dashed) && dcy < src.y - 160 && vertDist > 260);

    let srcSide: Side;
    let dstSide: Side;
    const diffLane = src.lane !== dst.lane;
    if (isFeedback && vertDist > 240) {
      // Long upward feedback routes via nearest outer/inter-column corridor
      const midX = outerBounds.x + outerBounds.w * 0.5;
      const useRight = scx > midX && dcx >= outerBounds.x + outerBounds.w * 0.35;
      srcSide = useRight ? "right" : "left";
      dstSide = useRight ? "right" : "left";
    } else if (dst.y >= src.y + src.h + 24 && (diffLane || Math.abs(dy) >= Math.abs(dx) * 0.35)) {
      srcSide = "bottom";
      dstSide = "top";
    } else if (src.y >= dst.y + dst.h + 24 && (diffLane || Math.abs(dy) >= Math.abs(dx) * 0.35)) {
      srcSide = "top";
      dstSide = "bottom";
    } else if (dst.x >= src.x + src.w - 4) {
      srcSide = "right";
      dstSide = "left";
    } else if (src.x >= dst.x + dst.w - 4) {
      srcSide = "left";
      dstSide = "right";
    } else if (dy >= 0) {
      srcSide = "bottom";
      dstSide = "top";
    } else {
      srcSide = "top";
      dstSide = "bottom";
    }

    edgeSides.set(e.id, { srcSide, dstSide, isLongFeedback: isFeedback && vertDist > 240 });
    addPort(src.id, srcSide, e.id, srcSide === "top" || srcSide === "bottom" ? dcx : dcy);
    addPort(dst.id, dstSide, e.id, dstSide === "top" || dstSide === "bottom" ? scx : scy);
  }

  // Sort ports per side so edges fan cleanly without immediate crossings
  const portPointMap = new Map<string, [number, number]>();
  for (const [key, list] of portGroups) {
    list.sort((a, b) => a.otherCoord - b.otherCoord);
    const [nodeId, side] = key.split(":") as [string, Side];
    const node = nodesById.get(nodeId)!;
    const count = list.length;
    for (let i = 0; i < count; i += 1) {
      const ratio = count === 1 ? 0.5 : 0.22 + (0.56 * i) / (count - 1);
      let pt: [number, number];
      if (side === "top") pt = [node.x + node.w * ratio, node.y];
      else if (side === "bottom") pt = [node.x + node.w * ratio, node.y + node.h];
      else if (side === "left") pt = [node.x, node.y + node.h * ratio];
      else pt = [node.x + node.w, node.y + node.h * ratio];
      portPointMap.set(`${list[i]!.edgeId}:${nodeId}:${side}`, pt);
    }
  }

  // Track usage counters — ONLY committed when a candidate path actually wins!
  const hTrackUsage = new Map<number, number>();
  const vTrackUsage = new Map<number, number>();
  const localRailUsage = new Map<string, number>();
  let rightFeedbackIdx = 0;
  let leftFeedbackIdx = 0;
  let bottomFallbackIdx = 0;
  let expandedRight = outerBounds.x + outerBounds.w;
  let expandedBottom = outerBounds.y + outerBounds.h;
  let expandedLeft = outerBounds.x;

  const peekHOffset = (interval: CorridorInterval): { y: number; commit: () => void } => {
    const key = Math.round(interval.center / 12);
    const idx = hTrackUsage.get(key) ?? 0;
    const raw =
      idx === 0
        ? interval.center
        : interval.center + Math.ceil(idx / 2) * ARCH_TRACK_SPACING * (idx % 2 === 1 ? 1 : -1);
    const y = clamp(raw, interval.min, interval.max);
    return { y, commit: () => hTrackUsage.set(key, idx + 1) };
  };

  const peekVOffset = (baseX: number, halfWindow = 16): { x: number; commit: () => void } => {
    const key = Math.round(baseX / 12);
    const idx = vTrackUsage.get(key) ?? 0;
    const raw =
      idx === 0 ? baseX : baseX + Math.ceil(idx / 2) * ARCH_TRACK_SPACING * (idx % 2 === 1 ? 1 : -1);
    const x = clamp(raw, baseX - halfWindow, baseX + halfWindow);
    return { x, commit: () => vTrackUsage.set(key, idx + 1) };
  };

  const peekLocalRail = (
    railKey: string,
    baseX: number,
    dir: 1 | -1,
    step = 6,
  ): { x: number; commit: () => void } => {
    const idx = localRailUsage.get(railKey) ?? 0;
    const x = baseX + dir * idx * step;
    return { x, commit: () => localRailUsage.set(railKey, idx + 1) };
  };

  // Deduplicate clean vertical channels (inter-column gaps + zone outer edges)
  const uniqueVGaps: number[] = [];
  const rawVGaps = [
    ...colGapsX,
    ...lanes.filter((l) => l.role === "zone").flatMap((l) => [l.x - 16, l.x + l.w + 16]),
  ];
  for (const gx of rawVGaps) {
    if (!uniqueVGaps.some((u) => Math.abs(u - gx) < 10)) uniqueVGaps.push(gx);
  }

  // Deduplicate safe horizontal inter-band channels (never above outerBounds.y + 6, never below infraTopY)
  const safeHIntervals: CorridorInterval[] = bandGapIntervals.filter(
    (iv) => iv.min >= outerBounds.y + 6 && (infraTopY === null || iv.max <= infraTopY - 6),
  );

  interface CandidateRoute {
    pts: Array<[number, number]>;
    commit: () => void;
    score?: number;
  }

  const routeLength = (pts: Array<[number, number]>): number => {
    let total = 0;
    for (let i = 0; i < pts.length - 1; i += 1) {
      total += Math.hypot(pts[i + 1]![0] - pts[i]![0], pts[i + 1]![1] - pts[i]![1]);
    }
    return total + pts.length * 14;
  };

  interface RoutedSeg {
    p0: [number, number];
    p1: [number, number];
    isH: boolean;
  }
  const routedSegments: RoutedSeg[] = [];

  const scoreCandidate = (pts: Array<[number, number]>): number => {
    let total = pts.length * 26;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a0 = pts[i]!;
      const a1 = pts[i + 1]!;
      total += Math.hypot(a1[0] - a0[0], a1[1] - a0[1]);
      const aIsH = Math.abs(a1[1] - a0[1]) <= Math.abs(a1[0] - a0[0]);
      const aMinX = Math.min(a0[0], a1[0]);
      const aMaxX = Math.max(a0[0], a1[0]);
      const aMinY = Math.min(a0[1], a1[1]);
      const aMaxY = Math.max(a0[1], a1[1]);
      for (const b of routedSegments) {
        const bMinX = Math.min(b.p0[0], b.p1[0]);
        const bMaxX = Math.max(b.p0[0], b.p1[0]);
        const bMinY = Math.min(b.p0[1], b.p1[1]);
        const bMaxY = Math.max(b.p0[1], b.p1[1]);
        if (aIsH && b.isH) {
          if (Math.abs(aMinY - bMinY) < 6) {
            const ov = Math.min(aMaxX, bMaxX) - Math.max(aMinX, bMinX);
            if (ov > 4) total += 6000 + ov * 25;
          }
        } else if (!aIsH && !b.isH) {
          if (Math.abs(aMinX - bMinX) < 6) {
            const ov = Math.min(aMaxY, bMaxY) - Math.max(aMinY, bMinY);
            if (ov > 4) total += 6000 + ov * 25;
          }
        } else {
          const hx1 = aIsH ? aMinX : bMinX;
          const hx2 = aIsH ? aMaxX : bMaxX;
          const hy = aIsH ? aMinY : bMinY;
          const vx = aIsH ? bMinX : aMinX;
          const vy1 = aIsH ? bMinY : aMinY;
          const vy2 = aIsH ? bMaxY : aMaxY;
          if (vx > hx1 + 2 && vx < hx2 - 2 && hy > vy1 + 2 && hy < vy2 - 2) {
            total += 420;
          }
        }
      }
    }
    return total;
  };

  for (const e of edges) {
    const src = nodesById.get(e.from);
    const dst = nodesById.get(e.to);
    if (!src || !dst) continue;
    if (e.points && e.points.length >= 2 && !force) continue;

    const info = edgeSides.get(e.id);
    if (!info) continue;
    const ignore = new Set([src.id, dst.id]);
    const srcLane = laneById.get(src.lane);
    const dstLane = laneById.get(dst.lane);
    const p0 = portPointMap.get(`${e.id}:${src.id}:${info.srcSide}`) ?? [src.x + src.w / 2, src.y + src.h / 2];
    const pEnd = portPointMap.get(`${e.id}:${dst.id}:${info.dstSide}`) ?? [dst.x + dst.w / 2, dst.y + dst.h / 2];
    const srcTopAnchor = portPointMap.get(`${e.id}:${src.id}:top`)?.[0] ?? src.x + src.w / 2;
    const srcBotAnchor = portPointMap.get(`${e.id}:${src.id}:bottom`)?.[0] ?? src.x + src.w / 2;
    const dstTopAnchor = portPointMap.get(`${e.id}:${dst.id}:top`)?.[0] ?? dst.x + dst.w / 2;
    const dstBotAnchor = portPointMap.get(`${e.id}:${dst.id}:bottom`)?.[0] ?? dst.x + dst.w / 2;

    const candidates: CandidateRoute[] = [];
    const addCand = (pts: Array<[number, number]>, commit: () => void = () => {}) => {
      // Never allow any route point to escape above diagram top or cut through bottom infra bar
      const crossesInfra =
        infraTopY !== null &&
        srcLane?.role !== "infra" &&
        dstLane?.role !== "infra" &&
        pts.some(([, py]) => py > infraTopY - 4);
      if (crossesInfra) return;
      if (pts.some(([, py]) => py < outerBounds.y - 6)) return;
      candidates.push({ pts, commit });
    };

    // 1. Long cross-layer feedback highways (prefer clean outer/inter-column corridor)
    if (info.isLongFeedback) {
      const rx = outerBounds.x + outerBounds.w + 22 + rightFeedbackIdx * ARCH_TRACK_SPACING;
      const lx = outerBounds.x - 22 - leftFeedbackIdx * ARCH_TRACK_SPACING;
      const commitRight = () => {
        rightFeedbackIdx += 1;
        expandedRight = Math.max(expandedRight, rx + 24);
      };
      const commitLeft = () => {
        leftFeedbackIdx += 1;
        expandedLeft = Math.min(expandedLeft, lx - 24);
      };

      // Direct outer-highway U-route if destination is unobstructed on that side
      if (info.srcSide === "right") {
        addCand([p0, [rx, p0[1]], [rx, pEnd[1]], pEnd], commitRight);
      } else {
        addCand([p0, [lx, p0[1]], [lx, pEnd[1]], pEnd], commitLeft);
      }

      // If destination sits inside a middle zone (e.g. NpsPredictCluster / UssAndFeatureStore),
      // route cleanly through nearest inter-band bus + vertical gap beside destination zone!
      const nearestBandToDst = [...safeHIntervals].sort(
        (a, b) => Math.abs(a.center - (dst.y + dst.h)) - Math.abs(b.center - (dst.y + dst.h)),
      )[0];
      if (nearestBandToDst) {
        const hSlot = peekHOffset(nearestBandToDst);
        const dstSideXs = [
          ...(dstLane ? [dstLane.x + dstLane.w + 14, dstLane.x - 14] : []),
          ...uniqueVGaps,
        ].sort((a, b) => Math.abs(a - (dst.x + dst.w / 2)) - Math.abs(b - (dst.x + dst.w / 2)));

        for (const vxBase of dstSideXs.slice(0, 3)) {
          const vSlot = peekVOffset(vxBase, 14);
          const enterPt: [number, number] =
            vSlot.x >= dst.x + dst.w
              ? [dst.x + dst.w, dst.y + dst.h * 0.62]
              : [dst.x, dst.y + dst.h * 0.62];
          if (info.srcSide === "right") {
            addCand(
              [
                [src.x + src.w, src.y + src.h * 0.5],
                [rx, src.y + src.h * 0.5],
                [rx, hSlot.y],
                [vSlot.x, hSlot.y],
                [vSlot.x, enterPt[1]],
                enterPt,
              ],
              () => {
                commitRight();
                hSlot.commit();
                vSlot.commit();
              },
            );
          } else {
            addCand(
              [
                [src.x, src.y + src.h * 0.5],
                [lx, src.y + src.h * 0.5],
                [lx, hSlot.y],
                [vSlot.x, hSlot.y],
                [vSlot.x, enterPt[1]],
                enterPt,
              ],
              () => {
                commitLeft();
                hSlot.commit();
                vSlot.commit();
              },
            );
          }
          // Also direct vertical corridor up from src (when src is directly below a clean gap)
          const srcTop: [number, number] = [srcTopAnchor, src.y];
          addCand(
            [srcTop, [srcTop[0], hSlot.y], [vSlot.x, hSlot.y], [vSlot.x, enterPt[1]], enterPt],
            () => {
              hSlot.commit();
              vSlot.commit();
            },
          );
        }
      }
    }

    // 2. Direct 2-pt or Z-elbow based on exit/entry sides
    if ((info.srcSide === "right" && info.dstSide === "left") || (info.srcSide === "left" && info.dstSide === "right")) {
      if (Math.abs(p0[1] - pEnd[1]) < 4) {
        addCand([p0, pEnd]);
      } else {
        const vSlot = peekVOffset((p0[0] + pEnd[0]) / 2, 16);
        addCand([p0, [vSlot.x, p0[1]], [vSlot.x, pEnd[1]], pEnd], vSlot.commit);
      }
    } else if ((info.srcSide === "bottom" && info.dstSide === "top") || (info.srcSide === "top" && info.dstSide === "bottom")) {
      if (Math.abs(p0[0] - pEnd[0]) < 4) {
        addCand([p0, pEnd]);
      } else {
        const minY = Math.min(p0[1], pEnd[1]);
        const maxY = Math.max(p0[1], pEnd[1]);
        const between = safeHIntervals
          .filter((iv) => iv.center > minY + 8 && iv.center < maxY - 8)
          .sort((a, b) => Math.abs(a.center - (minY + maxY) / 2) - Math.abs(b.center - (minY + maxY) / 2));
        if (between.length > 0) {
          for (const iv of between.slice(0, 2)) {
            const hSlot = peekHOffset(iv);
            addCand([p0, [p0[0], hSlot.y], [pEnd[0], hSlot.y], pEnd], hSlot.commit);
          }
        } else {
          const midY = (p0[1] + pEnd[1]) / 2;
          const hSlot = peekHOffset({ center: midY, min: minY + 8, max: maxY - 8 });
          addCand([p0, [p0[0], hSlot.y], [pEnd[0], hSlot.y], pEnd], hSlot.commit);
        }
      }
    }

    // 3. Same-zone vertical skip local side-rail (keeps intra-zone skips crisp inside their zone!)
    if (srcLane && dstLane && srcLane.id === dstLane.id && Math.abs(src.x - dst.x) < src.w * 0.75) {
      const leftRail = peekLocalRail(`${srcLane.id}:L`, srcLane.x + 12, -1, 5);
      const rightRail = peekLocalRail(`${srcLane.id}:R`, srcLane.x + srcLane.w - 12, 1, 5);
      addCand(
        [
          [src.x, src.y + src.h * 0.55],
          [leftRail.x, src.y + src.h * 0.55],
          [leftRail.x, dst.y + dst.h * 0.45],
          [dst.x, dst.y + dst.h * 0.45],
        ],
        leftRail.commit,
      );
      addCand(
        [
          [src.x + src.w, src.y + src.h * 0.55],
          [rightRail.x, src.y + src.h * 0.55],
          [rightRail.x, dst.y + dst.h * 0.45],
          [dst.x + dst.w, dst.y + dst.h * 0.45],
        ],
        rightRail.commit,
      );
    }

    // 4. Clean inter-band horizontal highway routes (strictly inside safe band gaps!)
    const sortedH = [...safeHIntervals].sort(
      (a, b) => Math.abs(a.center - (p0[1] + pEnd[1]) / 2) - Math.abs(b.center - (p0[1] + pEnd[1]) / 2),
    );
    const srcExitXs = [
      src.x + src.w / 2,
      ...(srcLane ? [srcLane.x - 14, srcLane.x + srcLane.w + 14] : []),
      src.x + src.w + 16,
      src.x - 16,
    ];
    const dstEnterXs = [
      dst.x + dst.w / 2,
      ...(dstLane ? [dstLane.x - 14, dstLane.x + dstLane.w + 14] : []),
      dst.x - 16,
      dst.x + dst.w + 16,
    ];

    for (const iv of sortedH.slice(0, 3)) {
      const hSlot = peekHOffset(iv);
      const syCandidates = [
        { y: hSlot.y, commit: hSlot.commit },
        { y: clamp(iv.center - ARCH_TRACK_SPACING, iv.min, iv.max), commit: () => {} },
        { y: clamp(iv.center + ARCH_TRACK_SPACING, iv.min, iv.max), commit: () => {} },
      ];
      for (const syOpt of syCandidates) {
        const sy = syOpt.y;
        const pSrcVert: [number, number] =
          sy >= src.y + src.h ? [srcBotAnchor, src.y + src.h] : [srcTopAnchor, src.y];
        const pDstVert: [number, number] =
          sy >= dst.y + dst.h ? [dstBotAnchor, dst.y + dst.h] : [dstTopAnchor, dst.y];

        // Pure vertical exit & entry into horizontal bus
        addCand([pSrcVert, [pSrcVert[0], sy], [pDstVert[0], sy], pDstVert], syOpt.commit);

        // Horizontal exit to clean zone gap -> horizontal bus -> vertical or horizontal entry
        for (const exBase of srcExitXs.slice(1, 4)) {
          const exSlot = peekVOffset(exBase, 18);
          const pSrcH: [number, number] =
            exSlot.x >= src.x + src.w ? [src.x + src.w, src.y + src.h / 2] : [src.x, src.y + src.h / 2];
          addCand(
            [pSrcH, [exSlot.x, pSrcH[1]], [exSlot.x, sy], [pDstVert[0], sy], pDstVert],
            () => {
              syOpt.commit();
              exSlot.commit();
            },
          );
        }
        // Vertical exit -> horizontal bus -> clean zone gap entry
        for (const ixBase of dstEnterXs.slice(1, 4)) {
          const ixSlot = peekVOffset(ixBase, 18);
          const pDstH: [number, number] =
            ixSlot.x >= dst.x + dst.w ? [dst.x + dst.w, dst.y + dst.h / 2] : [dst.x, dst.y + dst.h / 2];
          addCand(
            [pSrcVert, [pSrcVert[0], sy], [ixSlot.x, sy], [ixSlot.x, pDstH[1]], pDstH],
            () => {
              syOpt.commit();
              ixSlot.commit();
            },
          );
        }
      }
    }

    // 5. Clean vertical inter-zone corridor routes
    const corridorXs = [...uniqueVGaps].sort(
      (a, b) => Math.abs(a - (p0[0] + pEnd[0]) / 2) - Math.abs(b - (p0[0] + pEnd[0]) / 2),
    );
    for (const cx of corridorXs.slice(0, 4)) {
      const vSlot = peekVOffset(cx, 18);
      const pSrcH: [number, number] =
        vSlot.x >= src.x + src.w ? [src.x + src.w, src.y + src.h / 2] : [src.x, src.y + src.h / 2];
      const pDstH: [number, number] =
        vSlot.x >= dst.x + dst.w ? [dst.x + dst.w, dst.y + dst.h / 2] : [dst.x, dst.y + dst.h / 2];
      addCand([pSrcH, [vSlot.x, pSrcH[1]], [vSlot.x, pDstH[1]], pDstH], vSlot.commit);
    }

    // Pick lowest-cost obstacle-free route (penalizes collinear overlap & crossings heavily!)
    const validCandidates = candidates.filter((c) => !pathCrossesAny(c.pts, obstacles, ignore, 2));
    let chosen: CandidateRoute | undefined;
    if (validCandidates.length > 0) {
      validCandidates.sort((a, b) => scoreCandidate(a.pts) - scoreCandidate(b.pts));
      chosen = validCandidates[0];
    }

    if (chosen) {
      chosen.commit();
      e.points = roundPts(chosen.pts);
    } else {
      // Last-resort obstacle-free fallback routed via outer right perimeter (never cutting infra bar)
      const rx = outerBounds.x + outerBounds.w + 24 + rightFeedbackIdx * ARCH_TRACK_SPACING;
      rightFeedbackIdx += 1;
      expandedRight = Math.max(expandedRight, rx + 24);
      const fallbackGap = safeHIntervals[safeHIntervals.length - 1];
      const by = fallbackGap
        ? peekHOffset(fallbackGap).y
        : outerBounds.y + outerBounds.h + 24 + bottomFallbackIdx * ARCH_TRACK_SPACING;
      if (!fallbackGap) {
        bottomFallbackIdx += 1;
        expandedBottom = Math.max(expandedBottom, by + 24);
      }
      const exitX = srcLane ? srcLane.x + srcLane.w + 14 : src.x + src.w + 16;
      const enterX = dstLane ? dstLane.x - 14 : dst.x - 16;
      e.points = roundPts([
        [src.x + src.w, src.y + src.h / 2],
        [exitX, src.y + src.h / 2],
        [exitX, by],
        [enterX, by],
        [enterX, dst.y + dst.h / 2],
        [dst.x, dst.y + dst.h / 2],
      ]);
    }

    for (let i = 0; i < e.points.length - 1; i += 1) {
      const s0 = e.points[i]!;
      const s1 = e.points[i + 1]!;
      routedSegments.push({
        p0: s0,
        p1: s1,
        isH: Math.abs(s1[1] - s0[1]) <= Math.abs(s1[0] - s0[0]),
      });
    }
  }

  return { expandedRight, expandedBottom, expandedLeft };
}

export function layoutArchAtlas(rawSpec: unknown, options: { force?: boolean } = {}): FlowAtlasSpec {
  const force = options.force === true;
  const parsed = FlowAtlasLogicalSpecSchema.parse(rawSpec);
  const out = structuredClone(parsed);
  out.meta.diagramType = "architecture";

  const lanes = out.lanes;
  const nodes = out.nodes;
  const edges = out.edges;
  const services = out.services;
  const spineList = out.spine ?? [];

  if (lanes.length === 0 && nodes.length > 0) {
    lanes.push({ id: "layer_core", label: "核心架构层", shortLabel: "核心层", role: "layer", band: 0 });
  }

  if (force) {
    for (const l of lanes) {
      delete l.x;
      delete l.y;
      delete l.w;
      delete l.h;
    }
    for (const n of nodes) {
      delete n.x;
      delete n.y;
      delete n.w;
      delete n.h;
    }
    for (const s of services) {
      delete s.x;
      delete s.y;
      delete s.w;
      delete s.h;
    }
    for (const e of edges) {
      delete e.points;
      delete e.labelPos;
    }
    delete out.meta.width;
    delete out.meta.height;
  }

  if (lanes.length === 0 || nodes.length === 0) {
    return {
      ...out,
      meta: { ...out.meta, diagramType: "architecture", width: out.meta.width ?? 1600, height: out.meta.height ?? 960 },
      lanes: lanes.map((l, idx) => ({ ...l, x: l.x ?? 28, y: l.y ?? 28 + idx * 240, w: l.w ?? 1540, h: l.h ?? 200 })),
      nodes: nodes.map((n, idx) => ({ ...n, x: n.x ?? 60 + idx * 220, y: n.y ?? 80, w: n.w ?? 180, h: n.h ?? 68 })),
    };
  }

  const allLanesPos = lanes.every((l) => hasCompleteRect(l));
  const allNodesPos = nodes.every((n) => hasCompleteRect(n));
  if (allLanesPos && allNodesPos && !force) {
    const matLanes = lanes as FlowAtlasLane[];
    const matNodes = nodes as FlowAtlasNode[];
    const nodesById = new Map<string, FlowAtlasNode>(matNodes.map((n) => [n.id, n]));
    const minX = Math.min(...matLanes.map((l) => l.x));
    const minY = Math.min(...matLanes.map((l) => l.y));
    const maxX = Math.max(...matLanes.map((l) => l.x + l.w));
    const maxY = Math.max(...matLanes.map((l) => l.y + l.h));
    routeArchEdges(edges, nodesById, matLanes, false, [], [], { x: minX, y: minY, w: maxX - minX, h: maxY - minY });
    placeEdgeLabels(edges, nodesById, matLanes, services, spineList, false);
    return {
      ...out,
      meta: {
        ...out.meta,
        diagramType: "architecture",
        width: Math.round(out.meta.width ?? maxX + CANVAS_MARGIN),
        height: Math.round(out.meta.height ?? maxY + CANVAS_MARGIN),
      },
      lanes: matLanes,
      nodes: matNodes,
    };
  }

  const lanesById = new Map<string, FlowAtlasLogicalLane>(lanes.map((l) => [l.id, l]));
  const lanesByLabel = new Map<string, FlowAtlasLogicalLane>(lanes.map((l) => [l.label, l]));
  const defaultLaneId = lanes[0]!.id;

  const parentOf = resolveZoneParentSafe(lanes);
  const childrenByParent = new Map<string, FlowAtlasLogicalLane[]>();
  const topLevelLanes: FlowAtlasLogicalLane[] = [];
  for (const l of lanes) {
    const p = parentOf.get(l.id);
    if (p) {
      const arr = childrenByParent.get(p) ?? [];
      arr.push(l);
      childrenByParent.set(p, arr);
    } else {
      topLevelLanes.push(l);
    }
  }

  const nodeToSvc = new Map<string, string>();
  for (const s of services) {
    for (const nid of s.nodes ?? []) nodeToSvc.set(nid, s.id);
  }

  const leafNodes = nodes.filter((n) => !n.container);
  const containerNodes = nodes.filter((n) => Boolean(n.container));
  const nodeSizes = new Map<string, [number, number]>(leafNodes.map((n) => [n.id, estimateNodeSize(n)]));

  // Widen single-node service members to accommodate service top badge
  for (const s of services) {
    const members = leafNodes.filter((n) => (s.nodes ?? []).includes(n.id));
    if (members.length === 1) {
      const m = members[0]!;
      const [w, h] = nodeSizes.get(m.id)!;
      const needW = Math.ceil((estTextWidth(s.name, 10.5) + 32 - 2 * ARCH_SVC_EXTRA_X) / 4) * 4;
      if (w < needW) nodeSizes.set(m.id, [needW, h]);
    }
  }

  const directLeavesByLane = new Map<string, FlowAtlasLogicalNode[]>(lanes.map((l) => [l.id, []]));
  for (const n of leafNodes) {
    const lid = resolveLaneId(n, lanesById, lanesByLabel, defaultLaneId);
    directLeavesByLane.get(lid)!.push(n);
  }

  // Recursive bottom-up measure
  const measures = new Map<string, ZoneMeasure>();
  const measureZone = (z: FlowAtlasLogicalLane): ZoneMeasure => {
    const cached = measures.get(z.id);
    if (cached) return cached;

    const kids = [...(childrenByParent.get(z.id) ?? [])].sort((a, b) => {
      const ba = a.band ?? 0;
      const bb = b.band ?? 0;
      if (ba !== bb) return ba - bb;
      const ca = a.col ?? lanes.indexOf(a);
      const cb = b.col ?? lanes.indexOf(b);
      return ca - cb;
    });
    const kidMeasures = kids.map((k) => measureZone(k));
    const leaves = directLeavesByLane.get(z.id) ?? [];
    const lg = buildLeafGrid(z, leaves, nodeSizes, nodeToSvc);

    let childDirection: "horizontal" | "vertical" | "grid" = z.direction ?? (z.role === "layer" ? "horizontal" : kids.length <= 3 ? "horizontal" : "grid");
    if (kids.some((k) => typeof k.band === "number" && k.band > 0) && !z.direction) {
      childDirection = "grid";
    }
    const childGridCols =
      childDirection === "vertical"
        ? 1
        : childDirection === "horizontal"
          ? Math.max(1, kids.length)
          : z.gridCols ?? Math.min(3, Math.max(2, Math.ceil(Math.sqrt(kids.length))));

    let childAreaW = 0;
    let childAreaH = 0;
    if (kidMeasures.length > 0) {
      if (childDirection === "horizontal") {
        childAreaW =
          kidMeasures.reduce((acc, m) => acc + m.minW, 0) +
          Math.max(0, kidMeasures.length - 1) * ARCH_ZONE_HGAP;
        childAreaH = Math.max(...kidMeasures.map((m) => m.minH));
      } else if (childDirection === "vertical") {
        childAreaW = Math.max(...kidMeasures.map((m) => m.minW));
        childAreaH =
          kidMeasures.reduce((acc, m) => acc + m.minH, 0) +
          Math.max(0, kidMeasures.length - 1) * ARCH_ZONE_VGAP;
      } else {
        // 2D child grid
        const numRows = Math.ceil(kidMeasures.length / childGridCols);
        const colW = new Array<number>(childGridCols).fill(0);
        const rowH = new Array<number>(numRows).fill(0);
        kidMeasures.forEach((m, idx) => {
          const r = Math.floor(idx / childGridCols);
          const c = idx % childGridCols;
          colW[c] = Math.max(colW[c]!, m.minW);
          rowH[r] = Math.max(rowH[r]!, m.minH);
        });
        childAreaW = colW.reduce((a, b) => a + b, 0) + Math.max(0, childGridCols - 1) * ARCH_ZONE_HGAP;
        childAreaH = rowH.reduce((a, b) => a + b, 0) + Math.max(0, numRows - 1) * ARCH_ZONE_VGAP;
      }
    }

    const labelNeedW = Math.ceil(
      Math.max(estTextWidth(z.label, 12) + 56, z.subtitle ? estTextWidth(z.subtitle, 10) + 48 : 0),
    );
    const contentW = Math.max(lg.areaW, childAreaW);
    const minW = Math.max(220, labelNeedW, contentW + ARCH_ZONE_PAD_X * 2);
    const headerH = archHeaderHeight(z, minW);
    const contentH =
      lg.areaH + childAreaH + (lg.areaH > 0 && childAreaH > 0 ? ARCH_ZONE_VGAP : 0);
    const minH = Math.max(headerH + 84, headerH + contentH + ARCH_ZONE_PAD_BOT);

    const res: ZoneMeasure = {
      id: z.id,
      minW,
      minH,
      headerH,
      childZones: kids,
      childDirection,
      childGridCols,
      leafGrid: lg.items,
      leafRows: lg.rows,
      leafCols: lg.cols,
      leafColWidths: lg.colWidths,
      leafRowHeights: lg.rowHeights,
      leafAreaW: lg.areaW,
      leafAreaH: lg.areaH,
      childAreaW,
      childAreaH,
    };
    measures.set(z.id, res);
    return res;
  };

  for (const tl of topLevelLanes) measureZone(tl);

  // Assign top-level 2D grid coordinates (band, col, rowSpan, colSpan)
  const hasExplicitTopGrid = topLevelLanes.some(
    (l) => typeof l.band === "number" || typeof l.col === "number" || (l.rowSpan ?? 1) > 1 || (l.colSpan ?? 1) > 1,
  );

  interface TopPlacement {
    lane: FlowAtlasLogicalLane;
    band: number;
    col: number;
    rowSpan: number;
    colSpan: number;
  }

  const topPlacements: TopPlacement[] = [];
  const infraTops = topLevelLanes.filter((l) => l.role === "infra" && typeof l.band !== "number");
  const regularTops = topLevelLanes.filter((l) => !(l.role === "infra" && typeof l.band !== "number"));

  if (hasExplicitTopGrid) {
    // First determine max explicit column count
    let maxCols = 1;
    for (const l of regularTops) {
      const c = l.col ?? 0;
      const cs = l.colSpan ?? 1;
      maxCols = Math.max(maxCols, c + cs);
    }
    let nextBand = 0;
    for (const l of regularTops) {
      const band = typeof l.band === "number" ? l.band : nextBand;
      const isFullWidthLayer =
        (l.role === "layer" || l.role === "infra") && typeof l.col !== "number" && typeof l.colSpan !== "number";
      const col = isFullWidthLayer ? 0 : (l.col ?? 0);
      const colSpan = isFullWidthLayer ? maxCols : (l.colSpan ?? 1);
      const rowSpan = l.rowSpan ?? 1;
      topPlacements.push({ lane: l, band, col, rowSpan, colSpan });
      nextBand = Math.max(nextBand, band + rowSpan);
    }
    for (const l of infraTops) {
      topPlacements.push({ lane: l, band: nextBand, col: 0, rowSpan: 1, colSpan: maxCols });
      nextBand += 1;
    }
  } else {
    const allLayers = regularTops.every((l) => l.role === "layer" || (childrenByParent.get(l.id)?.length ?? 0) > 0);
    if (allLayers || regularTops.length <= 4) {
      regularTops.forEach((l, idx) => {
        topPlacements.push({ lane: l, band: idx, col: 0, rowSpan: 1, colSpan: 1 });
      });
      infraTops.forEach((l, idx) => {
        topPlacements.push({ lane: l, band: regularTops.length + idx, col: 0, rowSpan: 1, colSpan: 1 });
      });
    } else {
      const gCols = Math.min(3, Math.max(2, Math.ceil(Math.sqrt(regularTops.length))));
      regularTops.forEach((l, idx) => {
        topPlacements.push({
          lane: l,
          band: Math.floor(idx / gCols),
          col: idx % gCols,
          rowSpan: 1,
          colSpan: 1,
        });
      });
      const baseBand = Math.ceil(regularTops.length / gCols);
      infraTops.forEach((l, idx) => {
        topPlacements.push({ lane: l, band: baseBand + idx, col: 0, rowSpan: 1, colSpan: gCols });
      });
    }
  }

  const numBands = Math.max(1, ...topPlacements.map((p) => p.band + p.rowSpan));
  const numCols = Math.max(1, ...topPlacements.map((p) => p.col + p.colSpan));
  const colWidths = new Array<number>(numCols).fill(260);
  const bandHeights = new Array<number>(numBands).fill(160);

  // Single-column & single-band sizing pass
  for (const p of topPlacements) {
    const m = measures.get(p.lane.id)!;
    if (p.colSpan === 1) {
      colWidths[p.col] = Math.max(colWidths[p.col]!, m.minW);
    }
    if (p.rowSpan === 1) {
      bandHeights[p.band] = Math.max(bandHeights[p.band]!, m.minH);
    }
  }
  // Multi-col & multi-band span expansion
  for (const p of topPlacements) {
    const m = measures.get(p.lane.id)!;
    if (p.colSpan > 1) {
      const spanW =
        colWidths.slice(p.col, p.col + p.colSpan).reduce((a, b) => a + b, 0) +
        (p.colSpan - 1) * ARCH_BAND_COL_GAP;
      if (m.minW > spanW) {
        const extra = Math.ceil((m.minW - spanW) / p.colSpan);
        for (let c = p.col; c < p.col + p.colSpan; c += 1) colWidths[c] = colWidths[c]! + extra;
      }
    }
    if (p.rowSpan > 1) {
      const spanH =
        bandHeights.slice(p.band, p.band + p.rowSpan).reduce((a, b) => a + b, 0) +
        (p.rowSpan - 1) * ARCH_BAND_GAP;
      if (m.minH > spanH) {
        const extra = Math.ceil((m.minH - spanH) / p.rowSpan);
        for (let b = p.band; b < p.band + p.rowSpan; b += 1) bandHeights[b] = bandHeights[b]! + extra;
      }
    }
  }

  const colX: number[] = [];
  const colGapsX: number[] = [];
  let cx = CANVAS_MARGIN;
  for (let c = 0; c < numCols; c += 1) {
    colX.push(cx);
    cx += colWidths[c]!;
    if (c < numCols - 1) {
      colGapsX.push(cx + ARCH_BAND_COL_GAP / 2);
      cx += ARCH_BAND_COL_GAP;
    }
  }

  const bandY: number[] = [];
  const bandGapIntervals: CorridorInterval[] = [];
  let cy = CANVAS_MARGIN;
  for (let b = 0; b < numBands; b += 1) {
    bandY.push(cy);
    cy += bandHeights[b]!;
    if (b < numBands - 1) {
      bandGapIntervals.push({
        center: cy + ARCH_BAND_GAP / 2,
        min: cy + 10,
        max: cy + ARCH_BAND_GAP - 10,
      });
      cy += ARCH_BAND_GAP;
    }
  }

  // Recursive top-down placement
  const placeZone = (z: FlowAtlasLogicalLane, x: number, y: number, w: number, h: number): void => {
    z.x = Math.round(x);
    z.y = Math.round(y);
    z.w = Math.round(w);
    z.h = Math.round(h);

    const m = measures.get(z.id)!;
    const innerX = x + ARCH_ZONE_PAD_X;
    const innerW = Math.max(120, w - ARCH_ZONE_PAD_X * 2);
    let cursorY = y + m.headerH;

    // 1. Place child zones first if present
    if (m.childZones.length > 0) {
      const kids = m.childZones;
      const kidMs = kids.map((k) => measures.get(k.id)!);
      const availH = m.leafAreaH > 0 ? m.childAreaH : Math.max(m.childAreaH, h - m.headerH - ARCH_ZONE_PAD_BOT);

      if (m.childDirection === "horizontal") {
        const totalMinW = kidMs.reduce((acc, km) => acc + km.minW, 0);
        const gapsW = Math.max(0, kids.length - 1) * ARCH_ZONE_HGAP;
        const extraW = Math.max(0, innerW - gapsW - totalMinW);
        let kx = innerX;
        for (let i = 0; i < kids.length; i += 1) {
          const km = kidMs[i]!;
          const share = totalMinW > 0 ? Math.round((extraW * km.minW) / totalMinW) : 0;
          const kw = i === kids.length - 1 ? Math.max(km.minW, innerX + innerW - kx) : km.minW + share;
          placeZone(kids[i]!, kx, cursorY, kw, availH);
          kx += kw + ARCH_ZONE_HGAP;
          if (i < kids.length - 1) colGapsX.push(kx - ARCH_ZONE_HGAP / 2);
        }
        cursorY += availH + (m.leafAreaH > 0 ? ARCH_ZONE_VGAP : 0);
      } else if (m.childDirection === "vertical") {
        const totalMinH = kidMs.reduce((acc, km) => acc + km.minH, 0);
        const gapsH = Math.max(0, kids.length - 1) * ARCH_ZONE_VGAP;
        const extraH = Math.max(0, availH - gapsH - totalMinH);
        let ky = cursorY;
        for (let i = 0; i < kids.length; i += 1) {
          const km = kidMs[i]!;
          const share = totalMinH > 0 ? Math.round((extraH * km.minH) / totalMinH) : 0;
          const kh = i === kids.length - 1 ? Math.max(km.minH, cursorY + availH - ky) : km.minH + share;
          placeZone(kids[i]!, innerX, ky, innerW, kh);
          ky += kh + ARCH_ZONE_VGAP;
          if (i < kids.length - 1) {
            bandGapIntervals.push({
              center: ky - ARCH_ZONE_VGAP / 2,
              min: ky - ARCH_ZONE_VGAP + 8,
              max: ky - 8,
            });
          }
        }
        cursorY += availH + (m.leafAreaH > 0 ? ARCH_ZONE_VGAP : 0);
      } else {
        const gCols = m.childGridCols;
        const gRows = Math.ceil(kids.length / gCols);
        const colW = new Array<number>(gCols).fill(0);
        const rowH = new Array<number>(gRows).fill(0);
        kidMs.forEach((km, idx) => {
          const r = Math.floor(idx / gCols);
          const c = idx % gCols;
          colW[c] = Math.max(colW[c]!, km.minW);
          rowH[r] = Math.max(rowH[r]!, km.minH);
        });
        const totalMinW = colW.reduce((a, b) => a + b, 0);
        const extraW = Math.max(0, innerW - Math.max(0, gCols - 1) * ARCH_ZONE_HGAP - totalMinW);
        const finalColW = colW.map((cw) => cw + (totalMinW > 0 ? Math.round((extraW * cw) / totalMinW) : 0));
        let ky = cursorY;
        for (let r = 0; r < gRows; r += 1) {
          let kx = innerX;
          for (let c = 0; c < gCols; c += 1) {
            const idx = r * gCols + c;
            if (idx >= kids.length) break;
            placeZone(kids[idx]!, kx, ky, finalColW[c]!, rowH[r]!);
            kx += finalColW[c]! + ARCH_ZONE_HGAP;
          }
          ky += rowH[r]! + ARCH_ZONE_VGAP;
        }
        cursorY = ky;
      }
    }

    // 2. Place direct leaf nodes inside this zone
    if (m.leafGrid.length > 0) {
      const totalColsW = m.leafColWidths.reduce((a, b) => a + b, 0);
      const gapsW = Math.max(0, m.leafCols - 1) * ARCH_NODE_HGAP;
      const availForLeaves = Math.max(totalColsW + gapsW, innerW);
      const extraPerCol = m.leafCols > 0 ? Math.floor(Math.max(0, availForLeaves - gapsW - totalColsW) / m.leafCols) : 0;
      const cellColW = m.leafColWidths.map((cw) => cw + extraPerCol);

      const cellColX: number[] = [];
      let lx = innerX;
      for (let c = 0; c < m.leafCols; c += 1) {
        cellColX.push(lx);
        lx += cellColW[c]! + ARCH_NODE_HGAP;
      }

      const remainingH = Math.max(m.leafAreaH, y + h - ARCH_ZONE_PAD_BOT - cursorY);
      const startY = cursorY + Math.floor(Math.max(0, remainingH - m.leafAreaH) / 2);
      const cellRowY: number[] = [];
      let ly = startY;
      for (let r = 0; r < m.leafRows; r += 1) {
        cellRowY.push(ly);
        ly += m.leafRowHeights[r]! + ARCH_NODE_VGAP;
      }

      for (const it of m.leafGrid) {
        const spanW =
          cellColW.slice(it.col, it.col + it.colSpan).reduce((a, b) => a + b, 0) +
          (it.colSpan - 1) * ARCH_NODE_HGAP;
        const cellH = m.leafRowHeights[it.row]!;
        const nx = cellColX[it.col]! + Math.floor((spanW - it.w) / 2);
        const topOffset = nodeToSvc.has(it.node.id)
          ? ARCH_SVC_EXTRA_TOP + Math.floor(Math.max(0, cellH - ARCH_SVC_EXTRA_TOP - ARCH_SVC_EXTRA_BOT - it.h) / 2)
          : Math.floor((cellH - it.h) / 2);
        const ny = cellRowY[it.row]! + topOffset;
        it.node.x = Math.round(nx);
        it.node.y = Math.round(ny);
        it.node.w = Math.round(it.w);
        it.node.h = Math.round(it.h);
      }
    }
  };

  for (const p of topPlacements) {
    const x = colX[p.col]!;
    const y = bandY[p.band]!;
    const w =
      colWidths.slice(p.col, p.col + p.colSpan).reduce((a, b) => a + b, 0) +
      (p.colSpan - 1) * ARCH_BAND_COL_GAP;
    const h =
      bandHeights.slice(p.band, p.band + p.rowSpan).reduce((a, b) => a + b, 0) +
      (p.rowSpan - 1) * ARCH_BAND_GAP;
    placeZone(p.lane, x, y, w, h);
  }

  // Container nodes envelope
  const kidsByContainer = new Map<string, FlowAtlasNode[]>();
  for (const n of leafNodes) {
    if (n.parent) {
      const arr = kidsByContainer.get(n.parent) ?? [];
      arr.push(n as FlowAtlasNode);
      kidsByContainer.set(n.parent, arr);
    }
  }
  for (const cn of containerNodes) {
    const kids = kidsByContainer.get(cn.id) ?? [];
    if (kids.length > 0) {
      const minX = Math.min(...kids.map((k) => k.x)) - 16;
      const minY = Math.min(...kids.map((k) => k.y)) - 44;
      const maxX = Math.max(...kids.map((k) => k.x + k.w)) + 16;
      const maxY = Math.max(...kids.map((k) => k.y + k.h)) + 16;
      cn.x = Math.round(minX);
      cn.y = Math.round(minY);
      cn.w = Math.round(Math.max(maxX - minX, estTextWidth(cn.entity, 12.5) + 32));
      cn.h = Math.round(maxY - minY);
    } else {
      cn.x = CANVAS_MARGIN + 20;
      cn.y = CANVAS_MARGIN + 60;
      cn.w = 220;
      cn.h = 120;
    }
  }

  const matLanes = lanes as FlowAtlasLane[];
  const matNodes = nodes as FlowAtlasNode[];
  const nodesById = new Map<string, FlowAtlasNode>(matNodes.map((n) => [n.id, n]));

  const minX = Math.min(...matLanes.map((l) => l.x));
  const minY = Math.min(...matLanes.map((l) => l.y));
  const maxX = Math.max(...matLanes.map((l) => l.x + l.w));
  const maxY = Math.max(...matLanes.map((l) => l.y + l.h));

  const { expandedRight, expandedBottom, expandedLeft } = routeArchEdges(
    edges,
    nodesById,
    matLanes,
    true,
    bandGapIntervals,
    colGapsX,
    { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
  );

  // If left outer corridor expanded past margin, shift entire diagram right cleanly
  const shiftX = expandedLeft < CANVAS_MARGIN ? Math.round(CANVAS_MARGIN - expandedLeft) : 0;
  if (shiftX > 0) {
    for (const l of matLanes) l.x += shiftX;
    for (const n of matNodes) n.x += shiftX;
    for (const s of services) {
      if (typeof s.x === "number") s.x += shiftX;
    }
    for (const e of edges) {
      if (e.points) e.points = e.points.map(([px, py]) => [round1(px + shiftX), py]);
      if (e.labelPos) e.labelPos = [round1(e.labelPos[0] + shiftX), e.labelPos[1]];
    }
  }

  placeEdgeLabels(edges, nodesById, matLanes, services, spineList, true, true);

  const totalW = Math.round(Math.max(maxX, expandedRight) + shiftX + CANVAS_MARGIN);
  const totalH = Math.round(Math.max(maxY, expandedBottom) + CANVAS_MARGIN);

  return {
    ...out,
    meta: {
      ...out.meta,
      diagramType: "architecture",
      width: totalW,
      height: totalH,
    },
    lanes: matLanes,
    nodes: matNodes,
  };
}

/**
 * Unified deterministic auto-layout entry point for Flow Atlas (1D),
 * Architecture Atlas (2D layered & nested-zone), and Wide Matrix Atlas (table pass-through).
 */
export function layoutAtlasSpec(
  rawSpec: unknown,
  options: { force?: boolean } = {},
): FlowAtlasSpec {
  const parsed = FlowAtlasLogicalSpecSchema.parse(rawSpec);
  const diagramType = resolveDiagramType(parsed);
  if (diagramType === "matrix") {
    return {
      ...parsed,
      meta: {
        ...parsed.meta,
        diagramType: "matrix",
        width: parsed.meta.width ?? 1680,
        height: parsed.meta.height ?? 720,
      },
      lanes: [],
      nodes: [],
      edges: [],
    };
  }
  if (diagramType === "architecture") {
    return layoutArchAtlas(parsed, options);
  }
  return layoutFlowAtlas(parsed, options);
}
