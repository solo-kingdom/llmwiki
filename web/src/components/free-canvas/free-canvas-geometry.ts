import type {
  CanvasBody,
  CanvasDisplayMode,
  CanvasEdge,
  CanvasEdgeKind,
  CanvasGroup,
  CanvasHydratedResult,
  CanvasModuleKind,
  CanvasModulePayload,
  CanvasNode,
  CanvasNodeVariant,
  CanvasPortSide,
  CanvasTone,
} from "@/types"

export interface Point {
  x: number
  y: number
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export const MODULE_KIND_META: Record<CanvasModuleKind, { label: string; enLabel: string; defaultTone: CanvasTone }> = {
  project: { label: "项目入口", enLabel: "Project", defaultTone: "indigo" },
  domain: { label: "业务域", enLabel: "Domain", defaultTone: "violet" },
  capability: { label: "业务能力", enLabel: "Capability", defaultTone: "teal" },
  service: { label: "服务组件", enLabel: "Service", defaultTone: "sky" },
  process: { label: "流程环节", enLabel: "Process", defaultTone: "emerald" },
  rule: { label: "规则策略", enLabel: "Rule", defaultTone: "amber" },
  data: { label: "数据资产", enLabel: "Data", defaultTone: "orange" },
  external: { label: "外部系统", enLabel: "External", defaultTone: "slate" },
}

export const NODE_VARIANT_OPTIONS: ReadonlyArray<{ value: CanvasNodeVariant; label: string }> = [
  { value: "pill", label: "导图瘦条" },
  { value: "card", label: "紧凑卡片" },
  { value: "panel", label: "子项面板" },
  { value: "note", label: "便签" },
]

export function resolveNodeVariant(
  node: Pick<CanvasNode, "nodeType" | "displayMode" | "variant" | "h">,
  effectiveDisplayMode?: CanvasDisplayMode,
): CanvasNodeVariant {
  if (node.nodeType === "note") return "note"
  const mode = effectiveDisplayMode ?? node.displayMode ?? "card"
  if (node.nodeType === "module" && mode === "nested") return "panel"
  if (node.nodeType === "mirror_item" || node.nodeType === "wiki_document") {
    return node.variant === "card" ? "card" : "pill"
  }
  if (node.variant === "pill" || node.variant === "card" || node.variant === "panel") {
    return node.variant
  }
  return node.h <= 56 ? "pill" : "card"
}

export const EDGE_KIND_META: Record<CanvasEdgeKind, { label: string; defaultDashed: boolean }> = {
  flow: { label: "业务流转", defaultDashed: false },
  sync: { label: "同步调用", defaultDashed: false },
  async: { label: "异步事件", defaultDashed: true },
  data: { label: "数据传递", defaultDashed: false },
  control: { label: "规则控制", defaultDashed: true },
  fallback: { label: "异常兜底", defaultDashed: true },
}

export const CANVAS_TONE_OPTIONS: ReadonlyArray<{ value: CanvasTone; label: string }> = [
  { value: "teal", label: "青碧" },
  { value: "indigo", label: "靛蓝" },
  { value: "violet", label: "淡紫" },
  { value: "sky", label: "天蓝" },
  { value: "emerald", label: "翠绿" },
  { value: "amber", label: "琥珀" },
  { value: "orange", label: "暖橙" },
  { value: "rose", label: "玫红" },
  { value: "slate", label: "石墨" },
]

export function snapToGrid(value: number, grid = 12): number {
  const g = Math.max(4, Math.round(grid))
  return Math.round(value / g) * g
}

export function ensureCanvasBody(payload: CanvasModulePayload | undefined): CanvasBody {
  const raw = payload?.canvas
  return {
    gridSize: raw?.gridSize ?? 12,
    defaultExpandDepth: raw?.defaultExpandDepth ?? 1,
    ...(raw?.layoutMode ? { layoutMode: raw.layoutMode } : {}),
    groups: raw?.groups ?? [],
    nodes: raw?.nodes ?? [],
    edges: raw?.edges ?? [],
  }
}

export function computeCanvasBounds(
  groups: readonly CanvasGroup[],
  nodes: readonly CanvasNode[],
): Rect {
  const rects: Rect[] = [
    ...groups.map((g) => ({ x: g.x, y: g.y, w: g.w, h: g.h })),
    ...nodes.map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h })),
  ]
  if (rects.length === 0) {
    return { x: 0, y: 0, w: 960, h: 560 }
  }
  const minX = Math.min(...rects.map((r) => r.x))
  const minY = Math.min(...rects.map((r) => r.y))
  const maxX = Math.max(...rects.map((r) => r.x + r.w))
  const maxY = Math.max(...rects.map((r) => r.y + r.h))
  return {
    x: minX,
    y: minY,
    w: Math.max(240, maxX - minX),
    h: Math.max(160, maxY - minY),
  }
}

export function computeFitTransform(
  bounds: Rect,
  viewportW: number,
  viewportH: number,
  padding = 64,
): { scale: number; tx: number; ty: number } {
  const availW = Math.max(200, viewportW - padding * 2)
  const availH = Math.max(160, viewportH - padding * 2)
  const rawScale = Math.min(availW / Math.max(1, bounds.w), availH / Math.max(1, bounds.h))
  const scale = Math.max(0.22, Math.min(1.25, rawScale))
  const tx = viewportW / 2 - (bounds.x + bounds.w / 2) * scale
  const ty = viewportH / 2 - (bounds.y + bounds.h / 2) * scale
  return { scale, tx, ty }
}

export function resolvePortPoint(rect: Rect, side: Exclude<CanvasPortSide, "auto">): Point {
  switch (side) {
    case "top":
      return { x: rect.x + rect.w / 2, y: rect.y }
    case "bottom":
      return { x: rect.x + rect.w / 2, y: rect.y + rect.h }
    case "left":
      return { x: rect.x, y: rect.y + rect.h / 2 }
    case "right":
      return { x: rect.x + rect.w, y: rect.y + rect.h / 2 }
  }
}

export function pickAutoPorts(
  from: Rect,
  to: Rect,
): { fromSide: Exclude<CanvasPortSide, "auto">; toSide: Exclude<CanvasPortSide, "auto"> } {
  const fcx = from.x + from.w / 2
  const fcy = from.y + from.h / 2
  const tcx = to.x + to.w / 2
  const tcy = to.y + to.h / 2
  const dx = tcx - fcx
  const dy = tcy - fcy
  if (Math.abs(dx) * 0.85 >= Math.abs(dy)) {
    return dx >= 0 ? { fromSide: "right", toSide: "left" } : { fromSide: "left", toSide: "right" }
  }
  return dy >= 0 ? { fromSide: "bottom", toSide: "top" } : { fromSide: "top", toSide: "bottom" }
}

function portNormal(side: Exclude<CanvasPortSide, "auto">): Point {
  switch (side) {
    case "top":
      return { x: 0, y: -1 }
    case "bottom":
      return { x: 0, y: 1 }
    case "left":
      return { x: -1, y: 0 }
    case "right":
      return { x: 1, y: 0 }
  }
}

export interface ComputedEdgeCurve {
  path: string
  start: Point
  end: Point
  labelPos: Point
  length: number
  fromSide: Exclude<CanvasPortSide, "auto">
  toSide: Exclude<CanvasPortSide, "auto">
}

function segmentIntersectsRect(a: Point, b: Point, rect: Rect, pad = 6): boolean {
  const minX = rect.x - pad
  const maxX = rect.x + rect.w + pad
  const minY = rect.y - pad
  const maxY = rect.y + rect.h + pad
  if (Math.max(a.x, b.x) < minX || Math.min(a.x, b.x) > maxX) return false
  if (Math.max(a.y, b.y) < minY || Math.min(a.y, b.y) > maxY) return false
  // Sample 9 interior points along segment (t in 0.1..0.9) — fast and accurate for canvas scale
  for (let i = 1; i <= 9; i++) {
    const t = i / 10
    const px = a.x + (b.x - a.x) * t
    const py = a.y + (b.y - a.y) * t
    if (px >= minX && px <= maxX && py >= minY && py <= maxY) return true
  }
  return false
}

function rectsSame(a: Rect, b: Rect): boolean {
  return Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.w - b.w) < 1 && Math.abs(a.h - b.h) < 1
}

export function edgeLabelOverlapsAnyRect(
  labelPos: Point,
  label: string,
  rects: readonly Rect[],
  pad = 6,
): boolean {
  const estW = Math.max(48, Math.min(156, label.length * 10 + 18))
  const estH = 22
  const lx1 = labelPos.x - estW / 2 - pad
  const lx2 = labelPos.x + estW / 2 + pad
  const ly1 = labelPos.y - estH / 2 - pad
  const ly2 = labelPos.y + estH / 2 + pad
  for (const r of rects) {
    if (lx2 >= r.x && lx1 <= r.x + r.w && ly2 >= r.y && ly1 <= r.y + r.h) {
      return true
    }
  }
  return false
}

export function buildEdgeCurve(
  fromRect: Rect,
  toRect: Rect,
  edge: Pick<CanvasEdge, "fromPort" | "toPort">,
  obstacles?: readonly Rect[],
): ComputedEdgeCurve {
  if (
    fromRect.x === toRect.x &&
    fromRect.y === toRect.y &&
    fromRect.w === toRect.w &&
    fromRect.h === toRect.h
  ) {
    const sx = fromRect.x + fromRect.w
    const sy = fromRect.y + fromRect.h * 0.35
    const ex = fromRect.x + fromRect.w * 0.7
    const ey = fromRect.y
    const path = `M ${sx} ${sy} C ${sx + 56} ${sy}, ${ex + 28} ${ey - 56}, ${ex} ${ey}`
    return {
      path,
      start: { x: sx, y: sy },
      end: { x: ex, y: ey },
      labelPos: { x: sx + 32, y: ey - 20 },
      length: 96,
      fromSide: "right",
      toSide: "top",
    }
  }

  const auto = pickAutoPorts(fromRect, toRect)
  const fromSide = edge.fromPort && edge.fromPort !== "auto" ? edge.fromPort : auto.fromSide
  const toSide = edge.toPort && edge.toPort !== "auto" ? edge.toPort : auto.toSide

  const start = resolvePortPoint(fromRect, fromSide)
  const end = resolvePortPoint(toRect, toSide)
  const dist = Math.hypot(end.x - start.x, end.y - start.y)
  const horizontalPair =
    (fromSide === "right" && toSide === "left") || (fromSide === "left" && toSide === "right")
  const handle = horizontalPair
    ? Math.max(28, Math.min(148, Math.abs(end.x - start.x) * 0.48))
    : Math.max(30, Math.min(160, dist * 0.38))
  const n1 = portNormal(fromSide)
  const n2 = portNormal(toSide)
  let c1 = { x: start.x + n1.x * handle, y: start.y + n1.y * handle }
  let c2 = { x: end.x + n2.x * handle, y: end.y + n2.y * handle }

  // Obstacle-aware vertical arch detour when a long edge cuts straight across intermediate nodes
  if (obstacles && obstacles.length > 0 && dist > 96) {
    const blocking = obstacles.filter(
      (r) => !rectsSame(r, fromRect) && !rectsSame(r, toRect) && segmentIntersectsRect(start, end, r, 4),
    )
    if (blocking.length > 0) {
      const topBound = Math.min(...blocking.map((r) => r.y))
      const bottomBound = Math.max(...blocking.map((r) => r.y + r.h))
      const midY = (start.y + end.y) / 2
      const upCost = Math.abs(midY - (topBound - 28))
      const downCost = Math.abs((bottomBound + 28) - midY)
      const detourY = upCost <= downCost ? topBound - 28 : bottomBound + 28
      // Shift control points smoothly toward the detour rail so the Bezier clears intermediate boxes
      const ctrlY = (4 * detourY - 0.5 * (start.y + end.y)) / 3
      const clampedY = Math.max(detourY - 96, Math.min(detourY + 96, ctrlY))
      if (horizontalPair) {
        c1 = { x: start.x + n1.x * Math.max(44, handle * 0.85), y: clampedY }
        c2 = { x: end.x + n2.x * Math.max(44, handle * 0.85), y: clampedY }
      } else {
        const leftBound = Math.min(...blocking.map((r) => r.x))
        const rightBound = Math.max(...blocking.map((r) => r.x + r.w))
        const midX = (start.x + end.x) / 2
        const detourX =
          Math.abs(midX - (leftBound - 32)) <= Math.abs(rightBound + 32 - midX)
            ? leftBound - 32
            : rightBound + 32
        const ctrlX = (4 * detourX - 0.5 * (start.x + end.x)) / 3
        c1 = { x: ctrlX, y: start.y + n1.y * Math.max(36, handle * 0.75) }
        c2 = { x: ctrlX, y: end.y + n2.y * Math.max(36, handle * 0.75) }
      }
    }
  }

  // Cubic Bezier midpoint at t = 0.5
  const lx = 0.125 * start.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * end.x
  const ly = 0.125 * start.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * end.y

  return {
    path: `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`,
    start,
    end,
    labelPos: { x: lx, y: ly },
    length: dist,
    fromSide,
    toSide,
  }
}

export function buildDraftEdgeCurve(
  start: Point,
  fromSide: Exclude<CanvasPortSide, "auto">,
  cursor: Point,
): string {
  const dist = Math.hypot(cursor.x - start.x, cursor.y - start.y)
  const handle = Math.max(32, Math.min(160, dist * 0.4))
  const n = portNormal(fromSide)
  const c1 = { x: start.x + n.x * handle, y: start.y + n.y * handle }
  const c2 = { x: cursor.x - n.x * (handle * 0.4), y: cursor.y - n.y * (handle * 0.4) }
  return `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${cursor.x.toFixed(1)} ${cursor.y.toFixed(1)}`
}

export type CanvasLineageDirection = "up" | "down" | "both"

export function traceCanvasLineage(
  edges: readonly CanvasEdge[],
  seedNodeId: string,
  direction: CanvasLineageDirection,
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  const nodeIds = new Set<string>([seedNodeId])
  const edgeIds = new Set<string>()

  const walk = (dir: "up" | "down") => {
    const queue: string[] = [seedNodeId]
    const visited = new Set<string>([seedNodeId])
    while (queue.length > 0) {
      const cur = queue.shift()!
      for (const edge of edges) {
        const match = dir === "down" ? edge.from === cur : edge.to === cur
        const bidirMatch = edge.bidirectional && (edge.from === cur || edge.to === cur)
        if (!match && !bidirMatch) continue
        const next = edge.from === cur ? edge.to : edge.from
        edgeIds.add(edge.id)
        nodeIds.add(next)
        if (!visited.has(next)) {
          visited.add(next)
          queue.push(next)
        }
      }
    }
  }

  if (direction === "up" || direction === "both") walk("up")
  if (direction === "down" || direction === "both") walk("down")
  return { nodeIds, edgeIds }
}

/**
 * Parse a `?trail=id1,id2` roaming breadcrumb query string into a deduplicated ordered array of ancestor IDs.
 */
export function parseCanvasTrailParam(raw: string | null | undefined, currentItemId: string): string[] {
  if (!raw?.trim()) return []
  const out: string[] = []
  const seen = new Set<string>([currentItemId])
  for (const part of raw.split(",")) {
    const id = part.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out.slice(-12)
}

/**
 * Compute next `?trail=` ancestor list when drilling down from `currentItemId` to `targetItemId`.
 * Automatically collapses cycles if the user navigates back to an ancestor already in the trail.
 */
export function buildNextCanvasTrail(
  existingTrail: readonly string[],
  currentItemId: string,
  targetItemId: string,
): string[] {
  if (targetItemId === currentItemId) return [...existingTrail]
  const existingIdx = existingTrail.indexOf(targetItemId)
  if (existingIdx >= 0) {
    return existingTrail.slice(0, existingIdx)
  }
  const combined = [...existingTrail.filter((id) => id !== currentItemId), currentItemId]
  return combined.slice(-12)
}

export interface NestedPreviewLayout {
  bounds: Rect
  scale: number
  offsetX: number
  offsetY: number
}

/**
 * Compute uniform fit scaling so a nested module's child canvas fits cleanly inside its container body.
 */
export function computeNestedPreviewLayout(
  groups: readonly CanvasGroup[],
  nodes: readonly CanvasNode[],
  bodyW: number,
  bodyH: number,
  padding = 18,
): NestedPreviewLayout {
  const bounds = computeCanvasBounds(groups, nodes)
  const availW = Math.max(80, bodyW - padding * 2)
  const availH = Math.max(60, bodyH - padding * 2)
  const scale = Math.max(0.18, Math.min(0.85, Math.min(availW / Math.max(1, bounds.w), availH / Math.max(1, bounds.h))))
  const offsetX = padding + (availW - bounds.w * scale) / 2 - bounds.x * scale
  const offsetY = padding + (availH - bounds.h * scale) / 2 - bounds.y * scale
  return { bounds, scale, offsetX, offsetY }
}

export interface CanvasSearchEntry {
  key: string
  kind: "node" | "nested_node" | "edge" | "group"
  title: string
  subtitle: string
  /** Top-level node/group ID to center viewport on. */
  focusNodeId?: string
  /** Nested target module ID (for direct inspection or drill-down). */
  nestedModuleId?: string
  /** Path of parent module titles when matched inside a nested module. */
  nestedPath?: string
  edgeId?: string
  groupId?: string
  searchText: string
}

export function collectCanvasSearchEntries(
  payload: CanvasModulePayload,
  hydrated?: CanvasHydratedResult,
): CanvasSearchEntry[] {
  const entries: CanvasSearchEntry[] = []
  const body = ensureCanvasBody(payload)
  const modules = hydrated?.modules ?? {}
  const mirrorItems = hydrated?.mirror_items ?? {}
  const wikiDocs = hydrated?.wiki_docs ?? {}

  for (const g of body.groups) {
    entries.push({
      key: `group:${g.id}`,
      kind: "group",
      title: g.title,
      subtitle: g.subtitle || "画布分组",
      groupId: g.id,
      searchText: `${g.title} ${g.subtitle ?? ""}`.toLowerCase(),
    })
  }

  for (const n of body.nodes) {
    let title = n.title || n.targetSlug || n.id
    let subtitle = n.roleLabel || ""
    let extra = `${n.localNote ?? ""} ${n.body ?? ""}`

    if (n.nodeType === "module" && n.targetId && modules[n.targetId]) {
      const mod = modules[n.targetId]!
      title = mod.title
      subtitle = n.roleLabel || mod.subtitle || mod.plain || mod.slug
      const ruleText = (mod.payload.logic?.rules ?? []).map((r) => `${r.title} ${r.condition ?? ""} ${r.action}`).join(" ")
      extra += ` ${mod.slug} ${mod.plain} ${mod.payload.logic?.summary ?? ""} ${ruleText}`

      // Also index nested children (1 level deep) so `/` search discovers nested logic immediately
      if (n.displayMode === "nested" && mod.payload.canvas?.nodes?.length) {
        for (const child of mod.payload.canvas.nodes) {
          const childMod = child.nodeType === "module" && child.targetId ? modules[child.targetId] : undefined
          const childTitle = childMod?.title ?? child.title ?? child.targetSlug ?? child.id
          const childSub = child.roleLabel || childMod?.plain || childMod?.slug || "嵌套子模块"
          const childRules = (childMod?.payload.logic?.rules ?? []).map((r) => r.title).join(" ")
          entries.push({
            key: `nested:${n.id}:${child.id}`,
            kind: "nested_node",
            title: childTitle,
            subtitle: childSub,
            focusNodeId: n.id,
            ...(childMod?.id ? { nestedModuleId: childMod.id } : {}),
            nestedPath: mod.title,
            searchText: `${childTitle} ${childSub} ${childRules} ${mod.title}`.toLowerCase(),
          })
        }
      }
    } else if (n.nodeType === "mirror_item" && n.targetId && mirrorItems[n.targetId]) {
      const ref = mirrorItems[n.targetId]!
      title = ref.title
      subtitle = n.roleLabel || `${ref.category}/${ref.slug}`
      extra += ` ${ref.slug} ${ref.plain}`
    } else if (n.nodeType === "wiki_document" && n.targetId && wikiDocs[n.targetId]) {
      const doc = wikiDocs[n.targetId]!
      title = doc.title
      subtitle = doc.relative_path
    }

    entries.push({
      key: `node:${n.id}`,
      kind: "node",
      title,
      subtitle,
      focusNodeId: n.id,
      searchText: `${title} ${subtitle} ${extra}`.toLowerCase(),
    })
  }

  for (const e of body.edges) {
    const title = e.label || `${e.from} → ${e.to}`
    const subtitle = e.plain || e.condition || EDGE_KIND_META[e.edgeKind ?? "flow"].label
    entries.push({
      key: `edge:${e.id}`,
      kind: "edge",
      title,
      subtitle,
      edgeId: e.id,
      searchText: `${title} ${subtitle} ${e.desc ?? ""} ${e.dataContract ?? ""}`.toLowerCase(),
    })
  }

  return entries
}

function escapeXml(str: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

/**
 * Generate a self-contained standalone SVG document representing the Free Canvas for clean SVG/PNG export.
 */
export function buildFreeCanvasExportSvg(
  rootTitle: string,
  payload: CanvasModulePayload,
  hydrated?: CanvasHydratedResult,
  isDark = false,
): string {
  const body = ensureCanvasBody(payload)
  const bounds = computeCanvasBounds(body.groups, body.nodes)
  const pad = 48
  const vx = Math.floor(bounds.x - pad)
  const vy = Math.floor(bounds.y - pad - 32)
  const vw = Math.ceil(bounds.w + pad * 2)
  const vh = Math.ceil(bounds.h + pad * 2 + 32)

  const bg = isDark ? "#18191d" : "#ffffff"
  const ink = isDark ? "#f2f3f5" : "#1c1b19"
  const muted = isDark ? "#9ca3af" : "#6b7280"
  const cardBg = isDark ? "#23252b" : "#ffffff"
  const cardBorder = isDark ? "#3b3f4a" : "#d6d3cd"
  const groupBg = isDark ? "rgba(99,102,241,0.08)" : "rgba(99,102,241,0.04)"
  const edgeStroke = isDark ? "#94a3b8" : "#64748b"

  const nodeById = new Map(body.nodes.map((n) => [n.id, n]))
  const modules = hydrated?.modules ?? {}
  const mirrorItems = hydrated?.mirror_items ?? {}
  const wikiDocs = hydrated?.wiki_docs ?? {}

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}">`,
    `<defs><marker id="fc-exp-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="${edgeStroke}"/></marker></defs>`,
    `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${bg}"/>`,
    `<text x="${vx + 24}" y="${vy + 26}" font-family="Inter,system-ui,sans-serif" font-size="16" font-weight="700" fill="${ink}">${escapeXml(rootTitle)}</text>`,
  ]

  for (const g of body.groups) {
    parts.push(
      `<g><rect x="${g.x}" y="${g.y}" width="${g.w}" height="${g.h}" rx="12" fill="${groupBg}" stroke="${cardBorder}" stroke-dasharray="6 4" stroke-width="1.5"/>`,
      `<text x="${g.x + 16}" y="${g.y + 26}" font-family="Inter,system-ui,sans-serif" font-size="13" font-weight="600" fill="${ink}">${escapeXml(g.title)}</text></g>`,
    )
  }

  for (const e of body.edges) {
    const src = nodeById.get(e.from)
    const dst = nodeById.get(e.to)
    if (!src || !dst) continue
    const curve = buildEdgeCurve(src, dst, e)
    const dash = e.dashed || EDGE_KIND_META[e.edgeKind ?? "flow"].defaultDashed ? ' stroke-dasharray="6 4"' : ""
    const mStart = e.bidirectional ? ' marker-start="url(#fc-exp-arrow)"' : ""
    parts.push(
      `<path d="${curve.path}" fill="none" stroke="${edgeStroke}" stroke-width="1.8"${dash}${mStart} marker-end="url(#fc-exp-arrow)"/>`,
    )
    if (e.label) {
      parts.push(
        `<rect x="${curve.labelPos.x - 42}" y="${curve.labelPos.y - 11}" width="84" height="22" rx="6" fill="${cardBg}" stroke="${cardBorder}" stroke-width="1"/>`,
        `<text x="${curve.labelPos.x}" y="${curve.labelPos.y + 4}" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="11" fill="${ink}">${escapeXml(e.label.slice(0, 14))}</text>`,
      )
    }
  }

  for (const n of body.nodes) {
    let title = n.title || n.targetSlug || n.id
    let sub = n.roleLabel || ""
    const mod = n.nodeType === "module" && n.targetId ? modules[n.targetId] : undefined
    if (mod) {
      title = mod.title
      sub = n.roleLabel || mod.plain || MODULE_KIND_META[mod.payload.moduleKind ?? "capability"].label
    } else if (n.nodeType === "mirror_item" && n.targetId && mirrorItems[n.targetId]) {
      const r = mirrorItems[n.targetId]!
      title = r.title
      sub = `${r.category}/${r.slug}`
    } else if (n.nodeType === "wiki_document" && n.targetId && wikiDocs[n.targetId]) {
      title = wikiDocs[n.targetId]!.title
      sub = wikiDocs[n.targetId]!.relative_path
    } else if (n.nodeType === "note") {
      sub = n.body || ""
    }
    const variant = resolveNodeVariant(n)
    const isPanel = variant === "panel"
    const isPill = variant === "pill"
    const isNote = variant === "note"
    const fill = isNote ? (isDark ? "#2d2619" : "#fff9e8") : cardBg
    const stroke = isNote ? (isDark ? "#6b5429" : "#e3c984") : cardBorder
    const radius = isPill ? 9 : isPanel ? 12 : 10
    if (isPill) {
      parts.push(
        `<g><rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${radius}" fill="${fill}" stroke="${stroke}" stroke-width="1.3"/>`,
        `<text x="${n.x + 12}" y="${n.y + Math.round(n.h / 2) + 4}" font-family="Inter,system-ui,sans-serif" font-size="12" font-weight="600" fill="${ink}">${escapeXml(title.slice(0, 28))}</text>`,
        `</g>`,
      )
      continue
    }
    parts.push(
      `<g><rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${radius}" fill="${fill}" stroke="${stroke}" stroke-width="${isPanel ? 1.7 : 1.3}"/>`,
      `<text x="${n.x + 12}" y="${n.y + 23}" font-family="Inter,system-ui,sans-serif" font-size="12.5" font-weight="600" fill="${ink}">${escapeXml(title.slice(0, 30))}</text>`,
      sub && n.h >= 58
        ? `<text x="${n.x + 12}" y="${n.y + 41}" font-family="Inter,system-ui,sans-serif" font-size="10.5" fill="${muted}">${escapeXml(sub.slice(0, 38))}</text>`
        : "",
      `</g>`,
    )
  }

  parts.push("</svg>")
  return parts.join("")
}
