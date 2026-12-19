import type {
  FlowAtlasConcept,
  FlowAtlasEdge,
  FlowAtlasLane,
  FlowAtlasNode,
  FlowAtlasService,
  FlowAtlasSpec,
  FlowAtlasSpineItem,
} from "@/types"

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export function estTextWidth(text: string, fontSize: number): number {
  let total = 0
  for (const ch of String(text || "")) {
    const code = ch.charCodeAt(0)
    if (code > 0x2e7f || "→←↔×·—–…".includes(ch)) {
      total += fontSize * 1.02
    } else if (ch >= "A" && ch <= "Z") {
      total += fontSize * 0.64
    } else if (" iltfrjI1.,:;|!".includes(ch)) {
      total += fontSize * 0.36
    } else {
      total += fontSize * 0.56
    }
  }
  return total
}

export function fitTextToWidth(
  raw: string,
  maxWidth: number,
  baseFontSize: number,
  minFontSize = Math.max(8.5, baseFontSize - 1.5),
): { text: string; fontSize: number; truncated: boolean } {
  const text = String(raw || "")
  if (!text || maxWidth <= 0) return { text: "", fontSize: baseFontSize, truncated: false }
  if (estTextWidth(text, baseFontSize) <= maxWidth) {
    return { text, fontSize: baseFontSize, truncated: false }
  }
  if (minFontSize < baseFontSize) {
    const ratio = maxWidth / Math.max(1, estTextWidth(text, baseFontSize))
    const shrunk = Math.max(minFontSize, Math.floor(baseFontSize * ratio * 2) / 2)
    if (estTextWidth(text, shrunk) <= maxWidth) {
      return { text, fontSize: shrunk, truncated: false }
    }
  }
  const fs = minFontSize
  const ellipsisW = estTextWidth("…", fs)
  const budget = Math.max(0, maxWidth - ellipsisW)
  let acc = 0
  let out = ""
  for (const ch of text) {
    const w = estTextWidth(ch, fs)
    if (acc + w > budget) break
    out += ch
    acc += w
  }
  return { text: out ? `${out}…` : "…", fontSize: fs, truncated: true }
}

export function formatByteSize(raw: string): string {
  const bytes = new TextEncoder().encode(String(raw || "")).length
  return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`
}

export function countLines(raw: string): number {
  if (!raw) return 0
  return raw.split("\n").length
}

export type InlineToken =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "bold"; value: string }
  | { type: "br" }

export function parseInlineTokens(raw: string): InlineToken[] {
  const out: InlineToken[] = []
  const lines = String(raw || "").split("\n")
  const re = /`([^`]+)`|\*\*([^*]+)\*\*/g
  lines.forEach((line, lineIdx) => {
    if (lineIdx > 0) out.push({ type: "br" })
    let last = 0
    re.lastIndex = 0
    let m: RegExpExecArray | null = re.exec(line)
    while (m !== null) {
      if (m.index > last) out.push({ type: "text", value: line.slice(last, m.index) })
      if (m[1] !== undefined) out.push({ type: "code", value: m[1] })
      else if (m[2] !== undefined) out.push({ type: "bold", value: m[2] })
      last = m.index + m[0].length
      m = re.exec(line)
    }
    if (last < line.length) out.push({ type: "text", value: line.slice(last) })
  })
  return out
}

const SAFE_CSS_COLOR_RE = /^(?:#[0-9a-f]{3,8}|(?:rgb|hsl|oklch)a?\([^)]+\)|[a-z]{3,20})$/i

export function parseHexRgb(color: string | null | undefined): [number, number, number] | null {
  if (!color || typeof color !== "string") return null
  const s = color.trim()
  if (!s.startsWith("#")) return null
  const hx = s.slice(1)
  if (/^[0-9a-f]{3}$/i.test(hx)) {
    return [
      Number.parseInt(hx[0]! + hx[0]!, 16),
      Number.parseInt(hx[1]! + hx[1]!, 16),
      Number.parseInt(hx[2]! + hx[2]!, 16),
    ]
  }
  if (/^[0-9a-f]{6}$/i.test(hx)) {
    return [
      Number.parseInt(hx.slice(0, 2), 16),
      Number.parseInt(hx.slice(2, 4), 16),
      Number.parseInt(hx.slice(4, 6), 16),
    ]
  }
  return null
}

function relLuminance([r, g, b]: [number, number, number]): number {
  const chan = (c: number) => {
    const v = c / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b)
}

export function contrastRatio(c1: string | null | undefined, c2: string | null | undefined): number | null {
  const rgb1 = parseHexRgb(c1)
  const rgb2 = parseHexRgb(c2)
  if (!rgb1 || !rgb2) return null
  const l1 = relLuminance(rgb1)
  const l2 = relLuminance(rgb2)
  const hi = Math.max(l1, l2)
  const lo = Math.min(l1, l2)
  return (hi + 0.05) / (lo + 0.05)
}

export function pickReadableFg(
  bg: string,
  candidates: Array<string | null | undefined>,
  fallback = "#1e293b",
  minRatio = 3.0,
): string {
  const bgRgb = parseHexRgb(bg)
  for (const cand of candidates) {
    if (!cand || !cand.trim()) continue
    if (!bgRgb) return cand
    const ratio = contrastRatio(cand, bg)
    if (ratio === null || ratio >= minRatio) return cand
  }
  return fallback
}

export const BRANCH_KIND_COLORS: Record<"fallback" | "error" | "async", string> = {
  fallback: "#d97706",
  error: "#e11d48",
  async: "#0891b2",
}

export function effectiveEdgeColor(edge: Pick<FlowAtlasEdge, "color" | "branchKind">): string | undefined {
  const raw = edge.color?.trim()
  if (raw) return raw
  if (edge.branchKind && edge.branchKind !== "normal") {
    return BRANCH_KIND_COLORS[edge.branchKind]
  }
  return undefined
}

export function resolveEdgeMarkerId(color?: string): string {
  const c = (color || "").trim().toLowerCase()
  if (!c || c === "#64748b" || c === "#94a3b8") return "fa-arrow"
  if (c === "#ea580c" || c === "#f97316" || c === "#c2410c" || c === "#d97706") return "fa-arrow-orange"
  if (c === "#0891b2" || c === "#0f766e" || c === "#0d9488" || c === "#14b8a6") return "fa-arrow-teal"
  if (c === "#2563eb" || c === "#3b82f6" || c === "#1d4ed8" || c === "#0284c7" || c === "#0369a1") return "fa-arrow-blue"
  if (c === "#4f46e5" || c === "#6366f1" || c === "#4338ca") return "fa-arrow-indigo"
  if (c === "#16a34a" || c === "#059669" || c === "#15803d") return "fa-arrow-green"
  if (c === "#7c3aed" || c === "#6d28d9" || c === "#5b21b6") return "fa-arrow-purple"
  if (c === "#db2777" || c === "#be185d" || c === "#e11d48") return "fa-arrow-pink"
  if (!SAFE_CSS_COLOR_RE.test(c)) return "fa-arrow"
  const slug = c.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
  return slug ? `fa-arrow-c-${slug}` : "fa-arrow"
}

const BUILTIN_MARKER_IDS = new Set([
  "fa-arrow",
  "fa-arrow-orange",
  "fa-arrow-teal",
  "fa-arrow-blue",
  "fa-arrow-indigo",
  "fa-arrow-green",
  "fa-arrow-purple",
  "fa-arrow-pink",
])

export function collectCustomEdgeMarkers(
  edges: readonly Pick<FlowAtlasEdge, "color" | "branchKind">[],
): Array<{ id: string; color: string }> {
  const seen = new Map<string, string>()
  for (const edge of edges) {
    const color = effectiveEdgeColor(edge)
    if (!color) continue
    const id = resolveEdgeMarkerId(color)
    if (BUILTIN_MARKER_IDS.has(id) || seen.has(id)) continue
    seen.set(id, color)
  }
  return [...seen.entries()].map(([id, color]) => ({ id, color }))
}

export type LineageDirection = "up" | "down" | "both"

export interface LineageResult {
  nodeIds: Set<string>
  edgeIds: Set<string>
}

export function traceLineage(
  edges: readonly FlowAtlasEdge[],
  startNodeId: string,
  direction: LineageDirection,
): LineageResult {
  const nodeIds = new Set<string>()
  const edgeIds = new Set<string>()
  if (!startNodeId) return { nodeIds, edgeIds }
  nodeIds.add(startNodeId)

  const incoming = new Map<string, FlowAtlasEdge[]>()
  const outgoing = new Map<string, FlowAtlasEdge[]>()
  for (const edge of edges) {
    const inc = incoming.get(edge.to)
    if (inc) inc.push(edge)
    else incoming.set(edge.to, [edge])

    const out = outgoing.get(edge.from)
    if (out) out.push(edge)
    else outgoing.set(edge.from, [edge])
  }

  const walk = (adj: Map<string, FlowAtlasEdge[]>, nextOf: (e: FlowAtlasEdge) => string) => {
    const visited = new Set<string>([startNodeId])
    const queue: string[] = [startNodeId]
    while (queue.length > 0) {
      const cur = queue.shift()!
      for (const edge of adj.get(cur) ?? []) {
        edgeIds.add(edge.id)
        const nxt = nextOf(edge)
        nodeIds.add(nxt)
        if (!visited.has(nxt)) {
          visited.add(nxt)
          queue.push(nxt)
        }
      }
    }
  }

  if (direction === "up" || direction === "both") {
    walk(incoming, (e) => e.from)
  }
  if (direction === "down" || direction === "both") {
    walk(outgoing, (e) => e.to)
  }

  return { nodeIds, edgeIds }
}

export function sortContainersByDepth(nodes: readonly FlowAtlasNode[]): FlowAtlasNode[] {
  const byId = new Map<string, FlowAtlasNode>()
  const origIndex = new Map<string, number>()
  nodes.forEach((n, idx) => {
    byId.set(n.id, n)
    origIndex.set(n.id, idx)
  })

  const depthCache = new Map<string, number>()
  const depthOf = (id: string, trail = new Set<string>()): number => {
    const cached = depthCache.get(id)
    if (cached !== undefined) return cached
    const node = byId.get(id)
    if (!node?.parent || !byId.has(node.parent) || trail.has(node.parent)) {
      depthCache.set(id, 0)
      return 0
    }
    trail.add(id)
    const d = depthOf(node.parent, trail) + 1
    depthCache.set(id, d)
    return d
  }

  const containers: FlowAtlasNode[] = []
  const leaves: FlowAtlasNode[] = []
  for (const n of nodes) {
    if (n.container) containers.push(n)
    else leaves.push(n)
  }

  const cmp = (a: FlowAtlasNode, b: FlowAtlasNode) => {
    const da = depthOf(a.id)
    const db = depthOf(b.id)
    if (da !== db) return da - db
    return (origIndex.get(a.id) ?? 0) - (origIndex.get(b.id) ?? 0)
  }

  containers.sort(cmp)
  leaves.sort(cmp)
  return [...containers, ...leaves]
}

const SNAP_GRID = 12
const snap12 = (value: number): number => Math.round(value / SNAP_GRID) * SNAP_GRID

function tierRank(node: FlowAtlasNode): number {
  if (node.tier === "config") return 0
  if (node.tier === "main") return 1
  if (node.tier === "aux") return 2
  return node.kind === "config" ? 0 : 1
}

/**
 * Zero-dependency deterministic swimlane + nested container auto-layout.
 * Consumes lane / col / tier / order / parent (and falls back to topological depth from edges
 * when col is omitted), guarantees zero NODE_OVERLAP across all leaf nodes, recomputes container
 * and lane bounding boxes, and preserves all custom metadata, services, edges, concepts & configs.
 */
export function autoLayoutFlowAtlasSpec(spec: FlowAtlasSpec): FlowAtlasSpec {
  const nodes = (spec.nodes ?? []).map((n) => ({ ...n }))
  if (nodes.length === 0) return { ...spec }

  const edges = (spec.edges ?? []).map((e) => ({ ...e }))
  const origIndex = new Map<string, number>()
  const nodeById = new Map<string, FlowAtlasNode>()
  nodes.forEach((n, idx) => {
    origIndex.set(n.id, idx)
    // Normalize sane minimum box dimensions
    n.w = Math.max(120, snap12(n.w || 180))
    n.h = Math.max(48, snap12(n.h || 64))
    nodeById.set(n.id, n)
  })

  // Guard parent pointers (must point to an existing container and not form cycles)
  const childrenByParent = new Map<string, FlowAtlasNode[]>()
  const validParentOf = new Map<string, string>()
  for (const n of nodes) {
    if (!n.parent || n.parent === n.id) continue
    const p = nodeById.get(n.parent)
    if (!p || !p.container) continue
    // Cycle check
    let cur: string | undefined = p.id
    let cycle = false
    const seen = new Set<string>([n.id])
    while (cur) {
      if (seen.has(cur)) {
        cycle = true
        break
      }
      seen.add(cur)
      cur = nodeById.get(cur)?.parent
    }
    if (cycle) continue
    validParentOf.set(n.id, p.id)
    const list = childrenByParent.get(p.id) ?? []
    list.push(n)
    childrenByParent.set(p.id, list)
  }

  // Helper: find top-level ancestor (unit root) for a node
  const topUnitOf = (id: string): string => {
    let cur = id
    while (validParentOf.has(cur)) {
      cur = validParentOf.get(cur)!
    }
    return cur
  }

  // Compute topological columns for a set of sibling items using edges projected onto them
  const assignColumns = (items: FlowAtlasNode[], scopeIdMap: Map<string, string>): Map<string, number> => {
    const itemIds = new Set(items.map((n) => n.id))
    const colMap = new Map<string, number>()
    for (const n of items) {
      if (n.col !== undefined && Number.isFinite(n.col) && n.col >= 0) {
        colMap.set(n.id, Math.floor(n.col))
      }
    }

    // Build projected DAG among items
    const outAdj = new Map<string, Set<string>>()
    const inDeg = new Map<string, number>()
    for (const id of itemIds) {
      outAdj.set(id, new Set())
      inDeg.set(id, 0)
    }
    for (const edge of edges) {
      const u = scopeIdMap.get(edge.from)
      const v = scopeIdMap.get(edge.to)
      if (!u || !v || u === v || !itemIds.has(u) || !itemIds.has(v)) continue
      const set = outAdj.get(u)!
      if (!set.has(v)) {
        set.add(v)
        inDeg.set(v, (inDeg.get(v) ?? 0) + 1)
      }
    }

    // Kahn topological pass for nodes without explicit col
    const queue: string[] = []
    for (const n of items) {
      if ((inDeg.get(n.id) ?? 0) === 0) queue.push(n.id)
    }
    const topoOrder: string[] = []
    const visited = new Set<string>()
    while (queue.length > 0) {
      const u = queue.shift()!
      if (visited.has(u)) continue
      visited.add(u)
      topoOrder.push(u)
      for (const v of outAdj.get(u) ?? []) {
        const nextDeg = (inDeg.get(v) ?? 1) - 1
        inDeg.set(v, nextDeg)
        if (nextDeg <= 0) queue.push(v)
      }
    }
    // Append any cycle members stably
    for (const n of items) {
      if (!visited.has(n.id)) topoOrder.push(n.id)
    }

    const derived = new Map<string, number>()
    for (const id of topoOrder) {
      derived.set(id, colMap.get(id) ?? 0)
    }
    for (const u of topoOrder) {
      const cu = derived.get(u) ?? 0
      for (const v of outAdj.get(u) ?? []) {
        if (colMap.has(v)) continue
        const prev = derived.get(v) ?? 0
        if (cu + 1 > prev) derived.set(v, cu + 1)
      }
    }

    // Compact column indices to 0..k-1 preserving relative ordering
    const distinctCols = [...new Set([...derived.values()])].sort((a, b) => a - b)
    const remap = new Map<number, number>()
    distinctCols.forEach((c, idx) => remap.set(c, idx))
    for (const [id, c] of derived) {
      derived.set(id, remap.get(c) ?? 0)
    }
    return derived
  }

  // Relative layout inside a box (used for containers and lanes)
  const relPos = new Map<string, { dx: number; dy: number }>()
  const boxSize = new Map<string, { w: number; h: number }>()

  const GAP_X = 36
  const GAP_Y = 24
  const TIER_GAP = 16
  const CONTAINER_PAD_X = 18
  const CONTAINER_PAD_TOP = 48
  const CONTAINER_PAD_BOTTOM = 18

  const layoutContainer = (container: FlowAtlasNode): { w: number; h: number } => {
    const cached = boxSize.get(container.id)
    if (cached) return cached
    const directChildren = childrenByParent.get(container.id) ?? []
    if (directChildren.length === 0) {
      const sz = { w: Math.max(180, container.w), h: Math.max(84, container.h) }
      boxSize.set(container.id, sz)
      return sz
    }

    // Layout nested child containers first
    for (const child of directChildren) {
      if (child.container) layoutContainer(child)
      else boxSize.set(child.id, { w: child.w, h: child.h })
    }

    // Map every descendant to its direct child inside this container
    const childScopeMap = new Map<string, string>()
    const markDesc = (nodeId: string, directId: string) => {
      childScopeMap.set(nodeId, directId)
      for (const sub of childrenByParent.get(nodeId) ?? []) {
        markDesc(sub.id, directId)
      }
    }
    for (const child of directChildren) markDesc(child.id, child.id)

    const cols = assignColumns(directChildren, childScopeMap)
    const byCol = new Map<number, FlowAtlasNode[]>()
    for (const child of directChildren) {
      const c = cols.get(child.id) ?? 0
      const list = byCol.get(c) ?? []
      list.push(child)
      byCol.set(c, list)
    }

    const sortedCols = [...byCol.keys()].sort((a, b) => a - b)
    let cursorX = CONTAINER_PAD_X
    let maxColBottom = CONTAINER_PAD_TOP

    for (const colIdx of sortedCols) {
      const items = byCol.get(colIdx)!
      items.sort(
        (a, b) =>
          tierRank(a) - tierRank(b) ||
          (a.order ?? 0) - (b.order ?? 0) ||
          (origIndex.get(a.id) ?? 0) - (origIndex.get(b.id) ?? 0),
      )
      const colW = Math.max(...items.map((it) => boxSize.get(it.id)!.w))
      let cursorY = CONTAINER_PAD_TOP
      let prevTier = -1
      for (const it of items) {
        const t = tierRank(it)
        if (prevTier !== -1 && t !== prevTier) cursorY += TIER_GAP
        prevTier = t
        const sz = boxSize.get(it.id)!
        relPos.set(it.id, { dx: snap12(cursorX + (colW - sz.w) / 2), dy: snap12(cursorY) })
        cursorY += sz.h + GAP_Y
      }
      maxColBottom = Math.max(maxColBottom, cursorY - GAP_Y)
      cursorX += colW + GAP_X
    }

    const totalW = snap12(Math.max(container.w, cursorX - GAP_X + CONTAINER_PAD_X))
    const totalH = snap12(Math.max(96, maxColBottom + CONTAINER_PAD_BOTTOM))
    const sz = { w: totalW, h: totalH }
    boxSize.set(container.id, sz)
    return sz
  }

  // Top-level units (nodes without a valid container parent)
  const topUnits = nodes.filter((n) => !validParentOf.has(n.id))
  for (const u of topUnits) {
    if (u.container) layoutContainer(u)
    else boxSize.set(u.id, { w: u.w, h: u.h })
  }

  // Group top-level units by lane
  const existingLanes = (spec.lanes ?? []).map((l) => ({ ...l }))
  const laneOrder: string[] = existingLanes.map((l) => l.id)
  const laneSet = new Set(laneOrder)

  const unitsByLane = new Map<string, FlowAtlasNode[]>()
  for (const lid of laneOrder) unitsByLane.set(lid, [])

  const fallbackLaneId = laneOrder[0] ?? "__default__"
  for (const u of topUnits) {
    const lid = u.lane && laneSet.has(u.lane) ? u.lane : u.lane || fallbackLaneId
    if (!unitsByLane.has(lid)) {
      unitsByLane.set(lid, [])
      laneOrder.push(lid)
    }
    unitsByLane.get(lid)!.push(u)
  }

  const unitScopeMap = new Map<string, string>()
  for (const n of nodes) unitScopeMap.set(n.id, topUnitOf(n.id))

  const hasSpine = Boolean(spec.spine && spec.spine.length > 0)
  const LANE_START_X = 24
  const LANE_START_Y = hasSpine ? 78 : 24
  const LANE_PAD_X = 24
  const LANE_PAD_TOP = 60
  const LANE_PAD_BOTTOM = 24
  const LANE_GAP = 28
  const LANE_COL_GAP = 44

  const laneGeoms = new Map<string, Rect>()
  const unitAbsPos = new Map<string, { x: number; y: number }>()

  let laneCursorX = LANE_START_X
  let maxLaneH = 220

  for (const lid of laneOrder) {
    const laneUnits = unitsByLane.get(lid) ?? []
    if (laneUnits.length === 0 && !laneSet.has(lid)) continue

    if (laneUnits.length === 0) {
      const orig = existingLanes.find((l) => l.id === lid)
      const w = Math.max(220, snap12(orig?.w ?? 260))
      const h = Math.max(220, snap12(orig?.h ?? 260))
      laneGeoms.set(lid, { x: snap12(laneCursorX), y: LANE_START_Y, w, h })
      maxLaneH = Math.max(maxLaneH, h)
      laneCursorX += w + LANE_GAP
      continue
    }

    const cols = assignColumns(laneUnits, unitScopeMap)
    const byCol = new Map<number, FlowAtlasNode[]>()
    for (const u of laneUnits) {
      const c = cols.get(u.id) ?? 0
      const list = byCol.get(c) ?? []
      list.push(u)
      byCol.set(c, list)
    }

    const sortedCols = [...byCol.keys()].sort((a, b) => a - b)
    let colCursorX = laneCursorX + LANE_PAD_X
    let laneMaxBottom = LANE_START_Y + LANE_PAD_TOP

    for (const colIdx of sortedCols) {
      const items = byCol.get(colIdx)!
      items.sort(
        (a, b) =>
          tierRank(a) - tierRank(b) ||
          (a.order ?? 0) - (b.order ?? 0) ||
          (origIndex.get(a.id) ?? 0) - (origIndex.get(b.id) ?? 0),
      )
      const colW = Math.max(...items.map((it) => boxSize.get(it.id)!.w))
      let cursorY = LANE_START_Y + LANE_PAD_TOP
      let prevTier = -1
      for (const it of items) {
        const t = tierRank(it)
        if (prevTier !== -1 && t !== prevTier) cursorY += TIER_GAP
        prevTier = t
        const sz = boxSize.get(it.id)!
        unitAbsPos.set(it.id, {
          x: snap12(colCursorX + (colW - sz.w) / 2),
          y: snap12(cursorY),
        })
        cursorY += sz.h + GAP_Y
      }
      laneMaxBottom = Math.max(laneMaxBottom, cursorY - GAP_Y)
      colCursorX += colW + LANE_COL_GAP
    }

    const laneW = snap12(Math.max(240, colCursorX - LANE_COL_GAP + LANE_PAD_X - laneCursorX))
    const laneH = snap12(Math.max(220, laneMaxBottom + LANE_PAD_BOTTOM - LANE_START_Y))
    laneGeoms.set(lid, { x: snap12(laneCursorX), y: LANE_START_Y, w: laneW, h: laneH })
    maxLaneH = Math.max(maxLaneH, laneH)
    laneCursorX += laneW + LANE_GAP
  }

  // Propagate absolute coordinates down into all nested containers & leaf nodes
  const placeSubtree = (node: FlowAtlasNode, absX: number, absY: number) => {
    const sz = boxSize.get(node.id) ?? { w: node.w, h: node.h }
    node.x = snap12(absX)
    node.y = snap12(absY)
    node.w = sz.w
    node.h = sz.h
    for (const child of childrenByParent.get(node.id) ?? []) {
      const offset = relPos.get(child.id) ?? { dx: CONTAINER_PAD_X, dy: CONTAINER_PAD_TOP }
      placeSubtree(child, node.x + offset.dx, node.y + offset.dy)
    }
  }

  for (const u of topUnits) {
    const pos = unitAbsPos.get(u.id) ?? { x: LANE_START_X + LANE_PAD_X, y: LANE_START_Y + LANE_PAD_TOP }
    placeSubtree(u, pos.x, pos.y)
  }

  // Normalize all lanes to uniform height and update lane coordinates
  const nextLanes = existingLanes.map((lane) => {
    const geom = laneGeoms.get(lane.id)
    if (!geom) return lane
    return {
      ...lane,
      x: geom.x,
      y: geom.y,
      w: geom.w,
      h: maxLaneH,
    }
  })

  // Update services to wrap their new member coordinates cleanly
  const nextNodeMap = new Map(nodes.map((n) => [n.id, n]))
  const nextServices = (spec.services ?? []).map((svc) => {
    const cleaned: FlowAtlasService = { ...svc }
    delete cleaned.x
    delete cleaned.y
    delete cleaned.w
    delete cleaned.h
    const rect = computeServiceRect(cleaned, nextNodeMap)
    return rect ? { ...cleaned, x: snap12(rect.x), y: snap12(rect.y), w: snap12(rect.w), h: snap12(rect.h) } : cleaned
  })

  // Clear stale manual edge polylines/labelPos so orthogonal router snaps cleanly to new node geometry
  const nextEdges = edges.map((edge) => {
    const copy: FlowAtlasEdge = { ...edge }
    delete copy.points
    delete copy.labelPos
    return copy
  })

  const allRects: Rect[] = [
    ...nextLanes.map((l) => ({ x: l.x, y: l.y, w: l.w, h: l.h })),
    ...nodes.map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h })),
  ]
  const totalW = snap12(Math.max(840, ...allRects.map((r) => r.x + r.w + 36)))
  const totalH = snap12(Math.max(480, ...allRects.map((r) => r.y + r.h + 36)))

  return {
    ...spec,
    meta: {
      ...spec.meta,
      width: totalW,
      height: totalH,
    },
    lanes: nextLanes,
    services: nextServices,
    nodes,
    edges: nextEdges,
  }
}

export function sortLanesByNestingDepth(lanes: FlowAtlasLane[]): Array<{ lane: FlowAtlasLane; depth: number }> {
  const byId = new Map(lanes.map((l) => [l.id, l]))
  const depthOf = (lane: FlowAtlasLane): number => {
    let depth = 0
    const seen = new Set<string>([lane.id])
    let cur = lane.parent?.trim()
    while (cur && byId.has(cur) && !seen.has(cur)) {
      seen.add(cur)
      depth += 1
      cur = byId.get(cur)!.parent?.trim()
    }
    return depth
  }
  return lanes
    .map((lane, idx) => ({ lane, depth: depthOf(lane), idx }))
    .sort((a, b) => a.depth - b.depth || a.idx - b.idx)
    .map(({ lane, depth }) => ({ lane, depth }))
}

export function roundedPolylinePath(pts: Array<[number, number]>, radius = 14): string {
  if (pts.length < 2) return ""
  if (pts.length === 2) {
    return `M ${pts[0]![0].toFixed(1)} ${pts[0]![1].toFixed(1)} L ${pts[1]![0].toFixed(1)} ${pts[1]![1].toFixed(1)}`
  }
  const segs: string[] = [`M ${pts[0]![0].toFixed(1)} ${pts[0]![1].toFixed(1)}`]
  for (let i = 1; i < pts.length - 1; i += 1) {
    const p0 = pts[i - 1]!
    const p1 = pts[i]!
    const p2 = pts[i + 1]!
    const v1x = p0[0] - p1[0]
    const v1y = p0[1] - p1[1]
    const v2x = p2[0] - p1[0]
    const v2y = p2[1] - p1[1]
    const d1 = Math.hypot(v1x, v1y)
    const d2 = Math.hypot(v2x, v2y)
    if (d1 === 0 || d2 === 0) {
      segs.push(`L ${p1[0].toFixed(1)} ${p1[1].toFixed(1)}`)
      continue
    }
    const r = Math.min(radius, d1 / 2.2, d2 / 2.2)
    const ax = p1[0] + (v1x / d1) * r
    const ay = p1[1] + (v1y / d1) * r
    const bx = p1[0] + (v2x / d2) * r
    const by = p1[1] + (v2y / d2) * r
    segs.push(`L ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${p1[0].toFixed(1)} ${p1[1].toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}`)
  }
  const last = pts[pts.length - 1]!
  segs.push(`L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`)
  return segs.join(" ")
}

export function autoEdgePoints(src: Rect, dst: Rect): Array<[number, number]> {
  const scx = src.x + src.w / 2
  const scy = src.y + src.h / 2
  const dcx = dst.x + dst.w / 2
  const dcy = dst.y + dst.h / 2

  // Left -> Right
  if (dst.x >= src.x + src.w - 4) {
    const p0: [number, number] = [src.x + src.w, scy]
    const p3: [number, number] = [dst.x, dcy]
    if (Math.abs(scy - dcy) < 4) return [p0, p3]
    const mx = (p0[0] + p3[0]) / 2
    return [p0, [mx, scy], [mx, dcy], p3]
  }
  // Right -> Left
  if (src.x >= dst.x + dst.w - 4) {
    const p0: [number, number] = [src.x, scy]
    const p3: [number, number] = [dst.x + dst.w, dcy]
    if (Math.abs(scy - dcy) < 4) return [p0, p3]
    const mx = (p0[0] + p3[0]) / 2
    return [p0, [mx, scy], [mx, dcy], p3]
  }
  // Top -> Bottom
  if (dst.y >= src.y + src.h - 4) {
    const p0: [number, number] = [scx, src.y + src.h]
    const p3: [number, number] = [dcx, dst.y]
    if (Math.abs(scx - dcx) < 4) return [p0, p3]
    const my = (p0[1] + p3[1]) / 2
    return [p0, [scx, my], [dcx, my], p3]
  }
  // Bottom -> Top
  const p0: [number, number] = [scx, src.y]
  const p3: [number, number] = [dcx, dst.y + dst.h]
  if (Math.abs(scx - dcx) < 4) return [p0, p3]
  const my = (p0[1] + p3[1]) / 2
  return [p0, [scx, my], [dcx, my], p3]
}

export function resolveEdgePoints(
  edge: FlowAtlasEdge,
  nodeMap: Map<string, FlowAtlasNode>,
): Array<[number, number]> {
  if (edge.points && edge.points.length >= 2) return edge.points
  const src = nodeMap.get(edge.from)
  const dst = nodeMap.get(edge.to)
  if (!src || !dst) return []
  return autoEdgePoints(src, dst)
}

export function bestLabelPos(pts: Array<[number, number]>): [number, number] {
  if (pts.length === 0) return [0, 0]
  if (pts.length === 1) return pts[0]!
  let bestLen = -1
  let bestMid: [number, number] = [(pts[0]![0] + pts[1]![0]) / 2, (pts[0]![1] + pts[1]![1]) / 2]
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i]!
    const b = pts[i + 1]!
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len > bestLen) {
      bestLen = len
      bestMid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    }
  }
  return bestMid
}

export function computeServiceRect(
  svc: FlowAtlasService,
  nodeMap: Map<string, FlowAtlasNode>,
): Rect | null {
  if (
    svc.x !== undefined &&
    svc.y !== undefined &&
    svc.w !== undefined &&
    svc.h !== undefined
  ) {
    return { x: svc.x, y: svc.y, w: svc.w, h: svc.h }
  }
  const members = svc.nodes
    .map((id) => nodeMap.get(id))
    .filter((n): n is FlowAtlasNode => Boolean(n))
  if (members.length === 0) return null
  const padX = 18
  const padTop = 34
  const padBottom = 18
  const minX = Math.min(...members.map((m) => m.x)) - padX
  const minY = Math.min(...members.map((m) => m.y)) - padTop
  const maxX = Math.max(...members.map((m) => m.x + m.w)) + padX
  const maxY = Math.max(...members.map((m) => m.y + m.h)) + padBottom
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

export interface ComputedSpineItem extends FlowAtlasSpineItem {
  rect: Rect
  displayTitle: string
}

export function hasLaneDetail(lane?: Partial<FlowAtlasLane> | null): boolean {
  if (!lane) return false
  if (lane.plain?.trim() || lane.inputs?.trim() || lane.outputs?.trim()) return true
  if (lane.pseudocode?.trim() || lane.source?.trim() || lane.stageCode?.trim() || lane.subtitle?.trim()) return true
  if (Array.isArray(lane.flow) && lane.flow.length > 0) return true
  if (Array.isArray(lane.details) && lane.details.length > 0) return true
  return false
}

export function computeSpineRects(
  spine: FlowAtlasSpineItem[] | undefined,
  lanes: FlowAtlasLane[],
): ComputedSpineItem[] {
  if (!spine || spine.length === 0) return []
  const laneMap = new Map(lanes.map((l) => [l.id, l]))
  return spine.map((item, idx) => {
    const lane = item.lane ? laneMap.get(item.lane) : undefined
    const x = item.x ?? lane?.x ?? 40 + idx * 320
    const y = item.y ?? 14
    const w = item.w ?? lane?.w ?? 290
    const h = item.h ?? 46
    return {
      ...item,
      rect: { x, y, w, h },
      displayTitle: item.title || item.label || `阶段 ${idx + 1}`,
    }
  })
}

export interface NodeQuickRefs {
  entities: string[]
  configs: string[]
  enums: string[]
}

export function deriveNodeQuickMap(spec: FlowAtlasSpec): Map<string, NodeQuickRefs> {
  const configsMap = spec.configs ?? {}
  const concepts = spec.concepts ?? []
  const entityIdSet = new Set(concepts.filter((c) => c.cat === "entity").map((c) => c.id))
  const enumIdSet = new Set(concepts.filter((c) => c.cat === "enum").map((c) => c.id))
  const out = new Map<string, NodeQuickRefs>()

  for (const n of spec.nodes ?? []) {
    let ents: string[] = []
    if (n.quickEntities !== undefined) {
      ents = n.quickEntities.filter((id) => entityIdSet.has(id))
    } else {
      ents = concepts.filter((c) => c.cat === "entity" && c.nodes.includes(n.id)).map((c) => c.id)
    }

    let cfgs: string[] = []
    if (n.quickConfigs !== undefined) {
      cfgs = n.quickConfigs.filter((k) => Boolean(configsMap[k]))
    } else {
      if (n.configRef && configsMap[n.configRef]) cfgs.push(n.configRef)
      for (const k of n.configRefs ?? []) {
        if (configsMap[k] && !cfgs.includes(k)) cfgs.push(k)
      }
      for (const c of concepts) {
        if (c.cat === "config" && c.nodes.includes(n.id)) {
          const refs = [...(c.configRef ? [c.configRef] : []), ...(c.configRefs ?? [])]
          for (const k of refs) {
            if (configsMap[k] && !cfgs.includes(k)) cfgs.push(k)
          }
        }
      }
    }

    let enms: string[] = []
    if (n.quickEnums !== undefined) {
      enms = n.quickEnums.filter((e) => enumIdSet.has(e))
    } else {
      enms = concepts.filter((c) => c.cat === "enum" && c.nodes.includes(n.id)).map((c) => c.id)
    }

    // Also include explicit flow[].uses[] references
    for (const step of n.flow ?? []) {
      if (typeof step === "string" || !step.uses) continue
      for (const u of step.uses) {
        if (u.kind === "entity" && entityIdSet.has(u.ref)) ents.push(u.ref)
        else if (u.kind === "config" && configsMap[u.ref]) cfgs.push(u.ref)
        else if (u.kind === "enum" && enumIdSet.has(u.ref)) enms.push(u.ref)
      }
    }

    ents = [...new Set(ents)]
    cfgs = [...new Set(cfgs)]
    enms = [...new Set(enms)]
    if (ents.length > 0 || cfgs.length > 0 || enms.length > 0) {
      out.set(n.id, { entities: ents, configs: cfgs, enums: enms })
    }
  }
  return out
}

export function deriveMainlineNodeIds(spec: FlowAtlasSpec): Set<string> {
  const nodes = spec.nodes ?? []
  const hasExplicit = nodes.some((n) => n.mainline === true)
  const set = new Set<string>()
  for (const n of nodes) {
    if (hasExplicit ? n.mainline === true : n.kind !== "config") {
      set.add(n.id)
    }
  }
  return set
}

export type StepUseOpTone = "write" | "read" | "map"

export function classifyStepUseOp(op?: string): StepUseOpTone {
  const clean = (op ?? "").trim()
  if (/产出|写入?|回填|输出|创建|生成|更新|落库|发[送布]/.test(clean)) return "write"
  if (/映射|控|加权|排序|路由|转换|降级|开关|限流|打分|决策/.test(clean)) return "map"
  return "read"
}

export interface SymbolSegment {
  text: string
  conceptId?: string
}

export interface SymbolMatcher {
  regex: RegExp | null
  tokenToConceptId: Map<string, string>
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

const STOP_SYMBOL_TOKENS = new Set([
  "id",
  "txt",
  "go",
  "php",
  "proto",
  "html",
  "conf",
  "yaml",
  "yml",
  "key",
  "value",
  "type",
  "status",
  "name",
  "url",
  "code",
  "json",
  "mysql",
  "mongo",
  "apollo",
  "config",
  "option",
  "final",
  "raw",
  "map",
])

export function buildSymbolMatcher(concepts: FlowAtlasConcept[]): SymbolMatcher {
  const tokenToConceptId = new Map<string, string>()
  const tokens: string[] = []
  const register = (tok: string, id: string) => {
    const clean = tok.trim()
    if (clean.length < 3) return
    const key = clean.toLowerCase()
    if (STOP_SYMBOL_TOKENS.has(key)) return
    if (tokenToConceptId.has(key)) return
    tokenToConceptId.set(key, id)
    tokens.push(clean)
  }

  for (const c of concepts) {
    register(c.name, c.id)
    if (c.name && c.name.includes("(")) {
      const base = c.name.split("(")[0]?.trim() ?? ""
      if (base.length >= 3) register(base, c.id)
    }
    if (c.cat !== "transform" && c.alias) {
      const tokens = c.alias.match(/[A-Za-z][A-Za-z0-9_.-]{2,}/g) ?? []
      for (const raw of tokens) {
        const clean = raw.replace(/\.txt$/i, "").replace(/^\.+|\.+$/g, "")
        register(raw, c.id)
        register(clean, c.id)
        if (clean.includes(".")) {
          const tail = clean.split(".").pop()
          if (tail) register(tail, c.id)
        }
      }
    }
  }

  if (tokens.length === 0) return { regex: null, tokenToConceptId }
  tokens.sort((a, b) => b.length - a.length)
  const pattern = tokens.map(escapeRegExp).join("|")
  return {
    regex: new RegExp(`(?<![A-Za-z0-9_])(${pattern})(?![A-Za-z0-9_])`, "gi"),
    tokenToConceptId,
  }
}

export function tokenizeWithSymbols(text: string, matcher: SymbolMatcher): SymbolSegment[] {
  if (!text || !matcher.regex) return text ? [{ text }] : []
  const segments: SymbolSegment[] = []
  let lastIdx = 0
  matcher.regex.lastIndex = 0
  let match: RegExpExecArray | null = matcher.regex.exec(text)
  while (match !== null) {
    const start = match.index
    const end = start + match[0].length
    if (start > lastIdx) {
      segments.push({ text: text.slice(lastIdx, start) })
    }
    const conceptId = matcher.tokenToConceptId.get(match[0].toLowerCase())
    segments.push(conceptId ? { text: match[0], conceptId } : { text: match[0] })
    lastIdx = end
    match = matcher.regex.exec(text)
  }
  if (lastIdx < text.length) {
    segments.push({ text: text.slice(lastIdx) })
  }
  return segments
}

export function prettyJson(raw: string): string {
  const s = raw.trim()
  if (s.startsWith("{") || s.startsWith("[")) {
    try {
      return JSON.stringify(JSON.parse(s), null, 2)
    } catch {
      return raw
    }
  }
  return raw
}

export const DEFAULT_FLOW_CATEGORIES: Record<string, { label: string; bg?: string; fg?: string }> = {
  entity: { label: "实体", bg: "#dbeafe", fg: "#1d4ed8" },
  config: { label: "配置", bg: "#fef3c7", fg: "#b45309" },
  id: { label: "ID", bg: "#e0e7ff", fg: "#3730a3" },
  enum: { label: "枚举", bg: "#ccfbf1", fg: "#0f766e" },
  transform: { label: "转换", bg: "#ffedd5", fg: "#c2410c" },
}
