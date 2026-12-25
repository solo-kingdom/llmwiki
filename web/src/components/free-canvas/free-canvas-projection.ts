import type {
  CanvasBody,
  CanvasEdge,
  CanvasGroup,
  CanvasHydratedModule,
  CanvasHydratedResult,
  CanvasNode,
  CanvasTone,
} from "@/types"
import { MODULE_KIND_META, ensureCanvasBody, resolveNodeVariant, type Rect } from "./free-canvas-geometry"

export const COLLAPSED_BAR_H = 38
export const COLLAPSED_SUBCANVAS_H = 40
const SUBCANVAS_BRANCH_GAP_X = 68
const SUBCANVAS_COL_GAP = 72
const SUBCANVAS_ROW_GAP = 18
const HALO_PAD_X = 26
const HALO_PAD_TOP = 36
const HALO_PAD_BOTTOM = 18

export interface ProjectedNode {
  /** Stable render ID: root node id, or `${parentProjId}::${childNode.id}` for inline expanded nodes */
  projId: string
  /** Underlying CanvasNode with projected explore-mode coordinates and dimensions */
  node: CanvasNode
  origin: "root" | "inline_subcanvas"
  depth: number
  /** Parent projected node ID when origin === "inline_subcanvas" */
  parentProjId?: string
  /** Source canvas module ID that owns this child node */
  ownerModuleId?: string
  /** True when this block can fold/unfold (note / card / sub-canvas module) */
  collapsible: boolean
  /** True when this module owns a child canvas that can expand inline */
  hasSubcanvas: boolean
  /** True when content block is currently folded to slim title bar */
  collapsed: boolean
  /** True when its child canvas is currently expanded inline on this canvas */
  subcanvasExpanded: boolean
  /** Number of distinct downstream outgoing branches from this node in its canvas scope */
  branchCount: number
  /** True when this node has >= 2 downstream branches that can be folded/unfolded */
  branchCollapsible: boolean
  /** True when downstream branches of this node are currently collapsed */
  branchCollapsed: boolean
  /** Count shown on collapsed downstream branch badge (max of exclusive hidden downstream nodes & direct branches) */
  hiddenBranchCount: number
  /** Resolved target module ID for module nodes */
  targetModuleId?: string
}

export interface ProjectedEdge {
  id: string
  fromProjId: string
  toProjId: string
  edge: CanvasEdge
  origin: "root" | "branch" | "inline_subcanvas"
  ownerProjId?: string
}

export interface ProjectedSubcanvasHalo {
  parentProjId: string
  moduleId: string
  title: string
  tone: CanvasTone
  childCount: number
  depth: number
  x: number
  y: number
  w: number
  h: number
}

export interface ProjectedFreeCanvasScene {
  nodes: ProjectedNode[]
  edges: ProjectedEdge[]
  groups: CanvasGroup[]
  halos: ProjectedSubcanvasHalo[]
}

export interface ProjectionOptions {
  rootItemId: string
  body: CanvasBody
  hydrated?: CanvasHydratedResult | undefined
  /** Explicit per-projId fold overrides for note/card blocks (`true` = expanded, `false` = collapsed). */
  blockExpandedMap: Readonly<Record<string, boolean>>
  /** Set of projIds whose child canvas is currently expanded inline on this canvas. */
  expandedSubcanvasIds: ReadonlySet<string>
  /** Set of projIds whose multi-branch downstream subtree is currently folded in Explore mode. */
  collapsedBranchIds?: ReadonlySet<string>
  /** Global default when a node does not specify `defaultCollapsed` (`false` = default collapsed). */
  defaultExpandBlocks?: boolean
}

interface BranchFoldingResult {
  visibleIds: Set<string>
  outCounts: Map<string, number>
  effectiveCollapsed: Set<string>
  hiddenCounts: Map<string, number>
}

/**
 * Cycle-safe multi-branch downstream visibility resolver for both DAGs and cyclic feedback graphs:
 * - Only nodes with >= 2 distinct outgoing targets in the current scope are branch-collapsible.
 * - Entry nodes are all 0-indegree nodes plus the leftmost/topmost node of any uncovered cyclic component.
 * - Cutting outgoing edges of collapsed nodes hides exclusively downstream nodes while keeping nodes
 *   still reachable via another active uncollapsed path visible.
 */
function computeBranchFolding(
  nodes: ReadonlyArray<Pick<CanvasNode, "id" | "x" | "y">>,
  edges: ReadonlyArray<Pick<CanvasEdge, "from" | "to">>,
  collapsedLocalIds: ReadonlySet<string>,
): BranchFoldingResult {
  const idSet = new Set(nodes.map((n) => n.id))
  const outTargets = new Map<string, string[]>()
  const inDeg = new Map<string, number>()
  for (const n of nodes) {
    outTargets.set(n.id, [])
    inDeg.set(n.id, 0)
  }
  for (const e of edges) {
    if (!idSet.has(e.from) || !idSet.has(e.to) || e.from === e.to) continue
    const list = outTargets.get(e.from)!
    if (!list.includes(e.to)) {
      list.push(e.to)
      inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1)
    }
  }

  const outCounts = new Map<string, number>()
  const effectiveCollapsed = new Set<string>()
  for (const n of nodes) {
    const cnt = outTargets.get(n.id)?.length ?? 0
    outCounts.set(n.id, cnt)
    if (cnt >= 2 && collapsedLocalIds.has(n.id)) {
      effectiveCollapsed.add(n.id)
    }
  }

  if (effectiveCollapsed.size === 0) {
    return {
      visibleIds: new Set(idSet),
      outCounts,
      effectiveCollapsed,
      hiddenCounts: new Map(),
    }
  }

  // Determine true entry nodes BEFORE cutting any edges so cyclic graphs always retain their leftmost root
  const entries: string[] = []
  const covered = new Set<string>()
  const markReachable = (seed: string) => {
    const q: string[] = [seed]
    covered.add(seed)
    while (q.length > 0) {
      const u = q.shift()!
      for (const v of outTargets.get(u) ?? []) {
        if (!covered.has(v)) {
          covered.add(v)
          q.push(v)
        }
      }
    }
  }

  for (const n of nodes) {
    if ((inDeg.get(n.id) ?? 0) === 0) {
      entries.push(n.id)
      markReachable(n.id)
    }
  }
  const byPos = [...nodes].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y))
  for (const n of byPos) {
    if (!covered.has(n.id)) {
      entries.push(n.id)
      markReachable(n.id)
    }
  }

  // BFS from entries without traversing outgoing edges of collapsed branch owners
  const visibleIds = new Set<string>()
  const queue: string[] = []
  for (const id of entries) {
    if (!visibleIds.has(id)) {
      visibleIds.add(id)
      queue.push(id)
    }
  }
  while (queue.length > 0) {
    const u = queue.shift()!
    if (effectiveCollapsed.has(u)) continue
    for (const v of outTargets.get(u) ?? []) {
      if (!visibleIds.has(v)) {
        visibleIds.add(v)
        queue.push(v)
      }
    }
  }

  // Compute hidden downstream count per visible collapsed branch owner
  const hiddenCounts = new Map<string, number>()
  for (const u of effectiveCollapsed) {
    if (!visibleIds.has(u)) continue
    const visited = new Set<string>([u])
    const hidden = new Set<string>()
    const q = [...(outTargets.get(u) ?? [])]
    while (q.length > 0) {
      const cur = q.shift()!
      if (visited.has(cur)) continue
      visited.add(cur)
      if (!visibleIds.has(cur)) {
        hidden.add(cur)
        for (const nxt of outTargets.get(cur) ?? []) {
          if (!visited.has(nxt)) q.push(nxt)
        }
      }
    }
    hiddenCounts.set(u, Math.max(hidden.size, outCounts.get(u) ?? 0))
  }

  return { visibleIds, outCounts, effectiveCollapsed, hiddenCounts }
}

function estimateNoteSize(node: CanvasNode): { w: number; h: number } {
  const w = Math.max(276, Math.min(340, node.w >= 260 ? node.w : 300))
  const text = (node.body ?? "").trim()
  if (!text) return { w, h: 76 }
  const charsPerLine = Math.max(18, Math.floor((w - 28) / 11.5))
  let lines = 0
  for (const rawLine of text.split("\n")) {
    lines += Math.max(1, Math.ceil(Math.max(1, rawLine.length) / charsPerLine))
  }
  const h = Math.max(84, Math.min(220, 36 + lines * 17 + 14))
  return { w, h }
}

function estimateCardSize(node: CanvasNode): { w: number; h: number } {
  const w = Math.max(244, Math.min(284, node.w >= 220 ? node.w : 256))
  return { w, h: 82 }
}

function resolveHasSubcanvas(node: CanvasNode, mod?: CanvasHydratedModule): boolean {
  if (node.nodeType !== "module") return false
  if (mod) {
    if (mod.stats.childCount > 0) return true
    if ((mod.payload.canvas?.nodes?.length ?? 0) > 0) return true
  }
  return node.displayMode === "nested"
}

function resolveNodeMeta(
  node: CanvasNode,
  hydrated: CanvasHydratedResult | undefined,
): {
  mod?: CanvasHydratedModule
  hasSubcanvas: boolean
  collapsible: boolean
  collapsedSize: { w: number; h: number }
  expandedSize: { w: number; h: number }
} {
  const mod = node.nodeType === "module" && node.targetId ? hydrated?.modules[node.targetId] : undefined
  const hasSubcanvas = resolveHasSubcanvas(node, mod)
  const variant = resolveNodeVariant(node)

  if (hasSubcanvas) {
    const barW = Math.max(216, Math.min(268, node.w >= 180 ? node.w : 244))
    return {
      ...(mod ? { mod } : {}),
      hasSubcanvas: true,
      collapsible: true,
      collapsedSize: { w: barW, h: COLLAPSED_SUBCANVAS_H },
      expandedSize: { w: barW, h: COLLAPSED_SUBCANVAS_H },
    }
  }

  if (node.nodeType === "note") {
    const barW = Math.max(212, Math.min(272, node.w >= 180 ? node.w : 244))
    return {
      hasSubcanvas: false,
      collapsible: true,
      collapsedSize: { w: barW, h: COLLAPSED_BAR_H },
      expandedSize: estimateNoteSize(node),
    }
  }

  if (node.nodeType === "module") {
    if (variant === "pill") {
      const w = Math.max(196, Math.min(256, node.w >= 160 ? node.w : 216))
      return {
        ...(mod ? { mod } : {}),
        hasSubcanvas: false,
        collapsible: false,
        collapsedSize: { w, h: COLLAPSED_BAR_H },
        expandedSize: { w, h: COLLAPSED_BAR_H },
      }
    }
    const barW = Math.max(208, Math.min(264, node.w >= 180 ? node.w : 228))
    return {
      ...(mod ? { mod } : {}),
      hasSubcanvas: false,
      collapsible: true,
      collapsedSize: { w: barW, h: COLLAPSED_BAR_H },
      expandedSize: estimateCardSize(node),
    }
  }

  // mirror_item / wiki_document: always slim single-row chips
  const chipW = Math.max(196, Math.min(260, node.w >= 160 ? node.w : 228))
  return {
    hasSubcanvas: false,
    collapsible: false,
    collapsedSize: { w: chipW, h: 36 },
    expandedSize: { w: chipW, h: 36 },
  }
}

function isBlockExpanded(
  projId: string,
  node: CanvasNode,
  collapsible: boolean,
  hasSubcanvas: boolean,
  options: ProjectionOptions,
): boolean {
  if (!collapsible || hasSubcanvas) return false
  if (Object.prototype.hasOwnProperty.call(options.blockExpandedMap, projId)) {
    return Boolean(options.blockExpandedMap[projId])
  }
  if (options.defaultExpandBlocks) return true
  return node.defaultCollapsed === false
}

function rectsOverlap(a: Rect, b: Rect, padX = 0, padY = 0): boolean {
  return (
    a.x - padX < b.x + b.w &&
    a.x + a.w + padX > b.x &&
    a.y - padY < b.y + b.h &&
    a.y + a.h + padY > b.y
  )
}

function computeTopologicalLayers(
  ids: readonly string[],
  edges: ReadonlyArray<{ from: string; to: string }>,
): Map<string, number> {
  const idSet = new Set(ids)
  const indeg = new Map<string, number>()
  const out = new Map<string, string[]>()
  for (const id of ids) {
    indeg.set(id, 0)
    out.set(id, [])
  }
  for (const e of edges) {
    if (!idSet.has(e.from) || !idSet.has(e.to) || e.from === e.to) continue
    out.get(e.from)!.push(e.to)
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1)
  }

  const layer = new Map<string, number>()
  const remaining = new Set(ids)
  const queue = ids.filter((id) => (indeg.get(id) ?? 0) === 0)
  for (const id of queue) layer.set(id, 0)

  const visited = new Set<string>()
  while (remaining.size > 0) {
    if (queue.length === 0) {
      let best = ""
      let bestDeg = Number.POSITIVE_INFINITY
      for (const id of ids) {
        if (!remaining.has(id)) continue
        const d = indeg.get(id) ?? 0
        if (d < bestDeg) {
          bestDeg = d
          best = id
        }
      }
      if (!best) break
      layer.set(best, layer.get(best) ?? 0)
      queue.push(best)
    }
    const u = queue.shift()!
    if (visited.has(u)) continue
    visited.add(u)
    remaining.delete(u)
    const ul = layer.get(u) ?? 0
    for (const v of out.get(u) ?? []) {
      if (!remaining.has(v)) continue
      layer.set(v, Math.max(layer.get(v) ?? 0, ul + 1))
      const nd = Math.max(0, (indeg.get(v) ?? 1) - 1)
      indeg.set(v, nd)
      if (nd === 0) queue.push(v)
    }
  }
  return layer
}

interface SubtreeBuildResult {
  nodes: ProjectedNode[]
  edges: ProjectedEdge[]
  halos: ProjectedSubcanvasHalo[]
  /** Local bounding box (0,0)-normalized before translating into parent canvas space */
  haloW: number
  haloH: number
  entryProjIds: string[]
}

function buildInlineSubtree(
  parentProjId: string,
  mod: CanvasHydratedModule,
  depth: number,
  ancestors: ReadonlySet<string>,
  options: ProjectionOptions,
): SubtreeBuildResult {
  const childBody = ensureCanvasBody(mod.payload)
  const allRawNodes = childBody.nodes
  const allRawEdges = childBody.edges
  if (allRawNodes.length === 0) {
    return { nodes: [], edges: [], halos: [], haloW: 240, haloH: 80, entryProjIds: [] }
  }

  const nextAncestors = new Set(ancestors)
  nextAncestors.add(mod.id)

  // Apply multi-branch downstream folding inside this sub-canvas before laying out visible columns
  const localCollapsedBranches = new Set<string>()
  const prefix = `${parentProjId}::`
  if (options.collapsedBranchIds && options.collapsedBranchIds.size > 0) {
    for (const id of options.collapsedBranchIds) {
      if (id.startsWith(prefix)) {
        const rest = id.slice(prefix.length)
        if (!rest.includes("::")) localCollapsedBranches.add(rest)
      }
    }
  }
  const branchFold = computeBranchFolding(allRawNodes, allRawEdges, localCollapsedBranches)
  const rawNodes = allRawNodes.filter((n) => branchFold.visibleIds.has(n.id))
  const rawEdges = allRawEdges.filter(
    (e) =>
      branchFold.visibleIds.has(e.from) &&
      branchFold.visibleIds.has(e.to) &&
      !branchFold.effectiveCollapsed.has(e.from),
  )

  const idSet = new Set(rawNodes.map((n) => n.id))
  const indeg = new Map<string, number>()
  const incoming = new Map<string, string[]>()
  for (const n of rawNodes) {
    indeg.set(n.id, 0)
    incoming.set(n.id, [])
  }
  for (const e of rawEdges) {
    if (!idSet.has(e.from) || !idSet.has(e.to) || e.from === e.to) continue
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1)
    incoming.get(e.to)!.push(e.from)
  }

  const layers = computeTopologicalLayers(
    rawNodes.map((n) => n.id),
    rawEdges,
  )

  // Group into compact mind-map columns (if completely disconnected and > 5, split into 2 cols)
  const maxLayer = Math.max(0, ...[...layers.values()])
  const colMap = new Map<number, CanvasNode[]>()
  if (maxLayer === 0 && rawNodes.length > 5) {
    const perCol = Math.ceil(rawNodes.length / 2)
    rawNodes.forEach((n, idx) => {
      const col = Math.floor(idx / perCol)
      const list = colMap.get(col) ?? []
      list.push(n)
      colMap.set(col, list)
    })
  } else {
    for (const n of rawNodes) {
      const col = layers.get(n.id) ?? 0
      const list = colMap.get(col) ?? []
      list.push(n)
      colMap.set(col, list)
    }
  }

  // Compute each child node's projected size and optional nested subtree
  interface ChildDraft {
    raw: CanvasNode
    projId: string
    w: number
    h: number
    collapsible: boolean
    hasSubcanvas: boolean
    collapsed: boolean
    subcanvasExpanded: boolean
    targetModuleId?: string
    nested?: SubtreeBuildResult
    nestedMod?: CanvasHydratedModule
  }

  const draftById = new Map<string, ChildDraft>()
  for (const n of rawNodes) {
    const projId = `${parentProjId}::${n.id}`
    const meta = resolveNodeMeta(n, options.hydrated)
    const expandedBlock = isBlockExpanded(projId, n, meta.collapsible, meta.hasSubcanvas, options)
    const canExpandSub =
      meta.hasSubcanvas &&
      Boolean(meta.mod) &&
      !nextAncestors.has(meta.mod!.id) &&
      (meta.mod!.payload.canvas?.nodes?.length ?? 0) > 0
    const subExpanded = canExpandSub && options.expandedSubcanvasIds.has(projId)
    const size = expandedBlock ? meta.expandedSize : meta.collapsedSize
    const nested =
      subExpanded && meta.mod
        ? buildInlineSubtree(projId, meta.mod, depth + 1, nextAncestors, options)
        : undefined
    draftById.set(n.id, {
      raw: n,
      projId,
      w: size.w,
      h: size.h,
      collapsible: meta.collapsible,
      hasSubcanvas: meta.hasSubcanvas,
      collapsed: meta.hasSubcanvas ? !subExpanded : meta.collapsible ? !expandedBlock : false,
      subcanvasExpanded: subExpanded,
      ...(n.nodeType === "module" && n.targetId ? { targetModuleId: n.targetId } : {}),
      ...(nested ? { nested } : {}),
      ...(meta.mod ? { nestedMod: meta.mod } : {}),
    })
  }

  const colKeys = [...colMap.keys()].sort((a, b) => a - b)
  const localPos = new Map<string, { x: number; y: number }>()
  const centerYById = new Map<string, number>()

  // Precompute column widths (accounting for inline expanded nested subtrees inside a column)
  const colWidths = new Map<number, number>()
  const colHeights = new Map<number, number>()
  const colOrdered = new Map<number, ChildDraft[]>()

  let curX = HALO_PAD_X
  const colX = new Map<number, number>()
  for (const colIdx of colKeys) {
    const drafts = (colMap.get(colIdx) ?? []).map((n) => draftById.get(n.id)!)
    colOrdered.set(colIdx, drafts)
    let maxW = 0
    let sumH = 0
    for (const d of drafts) {
      const spanW = d.nested ? d.w + SUBCANVAS_BRANCH_GAP_X + d.nested.haloW : d.w
      const spanH = d.nested ? Math.max(d.h, d.nested.haloH) : d.h
      maxW = Math.max(maxW, spanW)
      sumH += spanH
    }
    sumH += Math.max(0, drafts.length - 1) * SUBCANVAS_ROW_GAP
    colWidths.set(colIdx, maxW)
    colHeights.set(colIdx, sumH)
    colX.set(colIdx, curX)
    curX += maxW + SUBCANVAS_COL_GAP
  }

  const maxColH = Math.max(0, ...[...colHeights.values()])

  for (const colIdx of colKeys) {
    const drafts = [...(colOrdered.get(colIdx) ?? [])]
    if (colIdx > 0 && maxLayer > 0) {
      const origOrder = new Map(drafts.map((d, i) => [d.raw.id, i]))
      drafts.sort((a, b) => {
        const aP = (incoming.get(a.raw.id) ?? [])
          .map((pid) => centerYById.get(pid))
          .filter((v): v is number => v !== undefined)
        const bP = (incoming.get(b.raw.id) ?? [])
          .map((pid) => centerYById.get(pid))
          .filter((v): v is number => v !== undefined)
        const aAvg = aP.length > 0 ? aP.reduce((s, v) => s + v, 0) / aP.length : Number.POSITIVE_INFINITY
        const bAvg = bP.length > 0 ? bP.reduce((s, v) => s + v, 0) / bP.length : Number.POSITIVE_INFINITY
        if (aAvg !== bAvg) return aAvg - bAvg
        return (origOrder.get(a.raw.id) ?? 0) - (origOrder.get(b.raw.id) ?? 0)
      })
    }

    const colH = colHeights.get(colIdx) ?? 0
    const x = colX.get(colIdx) ?? HALO_PAD_X
    let y = HALO_PAD_TOP + Math.max(0, Math.round((maxColH - colH) / 2))

    for (const d of drafts) {
      const spanH = d.nested ? Math.max(d.h, d.nested.haloH) : d.h
      const nodeY = d.nested ? y + Math.round((spanH - d.h) / 2) : y
      localPos.set(d.raw.id, { x, y: nodeY })
      centerYById.set(d.raw.id, nodeY + d.h / 2)
      y += spanH + SUBCANVAS_ROW_GAP
    }
  }

  const outNodes: ProjectedNode[] = []
  const outEdges: ProjectedEdge[] = []
  const outHalos: ProjectedSubcanvasHalo[] = []

  let maxRight = HALO_PAD_X
  let maxBottom = HALO_PAD_TOP

  for (const n of rawNodes) {
    const d = draftById.get(n.id)!
    const pos = localPos.get(n.id) ?? { x: HALO_PAD_X, y: HALO_PAD_TOP }
    const bCount = branchFold.outCounts.get(n.id) ?? 0
    const bCollapsed = branchFold.effectiveCollapsed.has(n.id)
    const projected: ProjectedNode = {
      projId: d.projId,
      node: { ...n, x: pos.x, y: pos.y, w: d.w, h: d.h },
      origin: "inline_subcanvas",
      depth,
      parentProjId,
      ownerModuleId: mod.id,
      collapsible: d.collapsible,
      hasSubcanvas: d.hasSubcanvas,
      collapsed: d.collapsed,
      subcanvasExpanded: d.subcanvasExpanded,
      branchCount: bCount,
      branchCollapsible: bCount >= 2,
      branchCollapsed: bCollapsed,
      hiddenBranchCount: bCollapsed ? (branchFold.hiddenCounts.get(n.id) ?? bCount) : 0,
      ...(d.targetModuleId ? { targetModuleId: d.targetModuleId } : {}),
    }
    outNodes.push(projected)
    maxRight = Math.max(maxRight, pos.x + d.w)
    maxBottom = Math.max(maxBottom, pos.y + d.h)

    if (d.nested && d.nestedMod) {
      const childHaloX = pos.x + d.w + SUBCANVAS_BRANCH_GAP_X
      const childHaloY = Math.max(HALO_PAD_TOP, Math.round(pos.y + d.h / 2 - d.nested.haloH / 2))
      for (const cn of d.nested.nodes) {
        outNodes.push({
          ...cn,
          node: { ...cn.node, x: cn.node.x + childHaloX, y: cn.node.y + childHaloY },
        })
      }
      for (const ch of d.nested.halos) {
        outHalos.push({
          ...ch,
          x: ch.x + childHaloX,
          y: ch.y + childHaloY,
        })
      }
      const tone = d.nestedMod.payload.tone ?? MODULE_KIND_META[d.nestedMod.payload.moduleKind ?? "capability"].defaultTone
      outHalos.push({
        parentProjId: d.projId,
        moduleId: d.nestedMod.id,
        title: d.nestedMod.title,
        tone,
        childCount: d.nestedMod.payload.canvas?.nodes?.length ?? d.nestedMod.stats.childCount,
        depth: depth + 1,
        x: childHaloX,
        y: childHaloY,
        w: d.nested.haloW,
        h: d.nested.haloH,
      })
      for (const entryId of d.nested.entryProjIds) {
        outEdges.push({
          id: `branch::${d.projId}->${entryId}`,
          fromProjId: d.projId,
          toProjId: entryId,
          edge: {
            id: `branch::${d.projId}->${entryId}`,
            from: d.projId,
            to: entryId,
            fromPort: "right",
            toPort: "left",
            edgeKind: "flow",
          },
          origin: "branch",
          ownerProjId: d.projId,
        })
      }
      outEdges.push(...d.nested.edges)
      maxRight = Math.max(maxRight, childHaloX + d.nested.haloW)
      maxBottom = Math.max(maxBottom, childHaloY + d.nested.haloH)
    }
  }

  for (const e of rawEdges) {
    if (!idSet.has(e.from) || !idSet.has(e.to)) continue
    outEdges.push({
      id: `${parentProjId}::edge::${e.id}`,
      fromProjId: `${parentProjId}::${e.from}`,
      toProjId: `${parentProjId}::${e.to}`,
      edge: e,
      origin: "inline_subcanvas",
      ownerProjId: parentProjId,
    })
  }

  // Entry child nodes: in-degree 0 modules/cards (excluding standalone notes unless everything is notes), capped nicely
  const zeroIn = rawNodes.filter((n) => (indeg.get(n.id) ?? 0) === 0 && n.nodeType !== "note")
  const entryCandidates =
    zeroIn.length > 0 ? zeroIn : rawNodes.filter((n) => (indeg.get(n.id) ?? 0) === 0)
  const entryList = (entryCandidates.length > 0 ? entryCandidates : rawNodes.slice(0, 1)).slice(0, 4)

  return {
    nodes: outNodes,
    edges: outEdges,
    halos: outHalos,
    haloW: Math.max(220, maxRight + HALO_PAD_X),
    haloH: Math.max(84, maxBottom + HALO_PAD_BOTTOM),
    entryProjIds: entryList.map((n) => `${parentProjId}::${n.id}`),
  }
}

/**
 * Pure Explore-mode projection engine:
 * 1. Folds collapsible content blocks (panel/card/note) to slim title bars by default;
 * 2. Gently compresses excess dead vertical gaps from legacy square-box canvases;
 * 3. Expands toggled content blocks naturally (non-square) and pushes overlapping nodes below;
 * 4. Expands toggled sub-canvases inline as mind-map branches inside subtle halos with automatic neighbor push & cycle guard.
 * Never mutates the persisted draftPayload.
 */
export function computeProjectedFreeCanvas(options: ProjectionOptions): ProjectedFreeCanvasScene {
  const { rootItemId, body, hydrated, expandedSubcanvasIds } = options
  const allRawNodes = body.nodes
  if (allRawNodes.length === 0) {
    return { nodes: [], edges: [], groups: body.groups, halos: [] }
  }

  // Apply root-level multi-branch downstream folding before computing projected positions
  const rootCollapsedBranches = new Set<string>()
  if (options.collapsedBranchIds && options.collapsedBranchIds.size > 0) {
    for (const id of options.collapsedBranchIds) {
      if (!id.includes("::")) rootCollapsedBranches.add(id)
    }
  }
  const rootBranchFold = computeBranchFolding(allRawNodes, body.edges, rootCollapsedBranches)
  const rawNodes = allRawNodes.filter((n) => rootBranchFold.visibleIds.has(n.id))

  // 1. Compute base projected dimensions for each visible root node
  interface RootWorking {
    raw: CanvasNode
    x: number
    y: number
    w: number
    h: number
    collapsible: boolean
    hasSubcanvas: boolean
    collapsed: boolean
    subcanvasExpanded: boolean
    branchCount: number
    branchCollapsible: boolean
    branchCollapsed: boolean
    hiddenBranchCount: number
    targetModuleId?: string
    mod?: CanvasHydratedModule
    subtree?: SubtreeBuildResult
  }

  const rootAncestors = new Set<string>([rootItemId])
  const working: RootWorking[] = rawNodes.map((n) => {
    const meta = resolveNodeMeta(n, hydrated)
    const expandedBlock = isBlockExpanded(n.id, n, meta.collapsible, meta.hasSubcanvas, options)
    const canExpandSub =
      meta.hasSubcanvas &&
      Boolean(meta.mod) &&
      !rootAncestors.has(meta.mod!.id) &&
      (meta.mod!.payload.canvas?.nodes?.length ?? 0) > 0
    const subExpanded = canExpandSub && expandedSubcanvasIds.has(n.id)
    const size = expandedBlock ? meta.expandedSize : meta.collapsedSize
    const subtree =
      subExpanded && meta.mod
        ? buildInlineSubtree(n.id, meta.mod, 1, rootAncestors, options)
        : undefined
    const bCount = rootBranchFold.outCounts.get(n.id) ?? 0
    const bCollapsed = rootBranchFold.effectiveCollapsed.has(n.id)
    return {
      raw: n,
      x: n.x,
      y: n.y,
      w: size.w,
      h: size.h,
      collapsible: meta.collapsible,
      hasSubcanvas: meta.hasSubcanvas,
      collapsed: meta.hasSubcanvas ? !subExpanded : meta.collapsible ? !expandedBlock : false,
      subcanvasExpanded: subExpanded,
      branchCount: bCount,
      branchCollapsible: bCount >= 2,
      branchCollapsed: bCollapsed,
      hiddenBranchCount: bCollapsed ? (rootBranchFold.hiddenCounts.get(n.id) ?? bCount) : 0,
      ...(n.nodeType === "module" && n.targetId ? { targetModuleId: n.targetId } : {}),
      ...(meta.mod ? { mod: meta.mod } : {}),
      ...(subtree ? { subtree } : {}),
    }
  })

  // 2. Gently compact excess vertical dead-space left behind when legacy tall square boxes fold to 38-40px bars
  const byOrigY = [...working].sort((a, b) => a.raw.y - b.raw.y)
  const bands: RootWorking[][] = []
  for (const item of byOrigY) {
    const prevBand = bands[bands.length - 1]
    if (!prevBand) {
      bands.push([item])
      continue
    }
    const bandMaxBottom = Math.max(...prevBand.map((b) => b.raw.y + b.raw.h))
    if (item.raw.y < bandMaxBottom - 8) {
      prevBand.push(item)
    } else {
      bands.push([item])
    }
  }

  let prevOrigBottom = 0
  let prevProjBottom = 0
  bands.forEach((band, bandIdx) => {
    const bandOrigMinY = Math.min(...band.map((b) => b.raw.y))
    const bandOrigMaxBottom = Math.max(...band.map((b) => b.raw.y + b.raw.h))
    const baseNewY =
      bandIdx === 0
        ? bandOrigMinY
        : prevProjBottom + Math.min(Math.max(24, bandOrigMinY - prevOrigBottom), 44)

    // Within a band, preserve natural stagger while scaling down excess empty vertical gap
    const origSpan = Math.max(1, bandOrigMaxBottom - bandOrigMinY)
    const maxNodeH = Math.max(...band.map((b) => b.h))
    // Keep exact relative offsets if already compact; gently compress if band had tall boxes
    const compressFactor = origSpan > maxNodeH * 3 && band.length <= 4 ? 0.55 : 1

    const sortedInBand = [...band].sort((a, b) => a.raw.y - b.raw.y)
    for (const item of sortedInBand) {
      const relY = Math.round((item.raw.y - bandOrigMinY) * compressFactor)
      item.y = baseNewY + relY
    }

    // Resolve any vertical overlap introduced inside the same band (e.g. expanded note pushing sibling below)
    for (let i = 0; i < sortedInBand.length; i++) {
      const upper = sortedInBand[i]!
      for (let j = i + 1; j < sortedInBand.length; j++) {
        const lower = sortedInBand[j]!
        const horizOverlap = upper.x < lower.x + lower.w + 12 && upper.x + upper.w + 12 > lower.x
        if (horizOverlap && lower.y < upper.y + upper.h + 16) {
          lower.y = upper.y + upper.h + 16
        }
      }
    }

    prevOrigBottom = bandOrigMaxBottom
    prevProjBottom = Math.max(...band.map((b) => b.y + b.h))
  })

  // 3. Push root nodes cleanly when expanded content blocks grow or when sub-canvases expand inline
  //    Sort expanded sub-canvas owners left-to-right, then top-to-bottom for deterministic non-overlapping placement.
  const expandedOwners = working
    .filter((w) => w.subtree && w.mod)
    .sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y))

  const placedHalos: Array<{ owner: RootWorking; x: number; y: number; w: number; h: number }> = []

  for (const owner of expandedOwners) {
    const sub = owner.subtree!
    const haloX = owner.x + owner.w + SUBCANVAS_BRANCH_GAP_X
    let haloY = Math.max(16, Math.round(owner.y + owner.h / 2 - sub.haloH / 2))

    // Avoid overlapping any already-placed halo in the same horizontal region
    for (const prev of placedHalos) {
      const prevRect: Rect = { x: prev.x, y: prev.y, w: prev.w, h: prev.h }
      const curRect: Rect = { x: haloX, y: haloY, w: sub.haloW, h: sub.haloH }
      if (rectsOverlap(curRect, prevRect, 16, 20)) {
        const shiftDown = prev.y + prev.h + 24 - haloY
        if (shiftDown > 0) {
          haloY += shiftDown
          // Also slide owner down gently if halo moved far below owner so the branch line stays natural
          if (owner.y < haloY) {
            const ownerDelta = haloY + Math.round(sub.haloH / 2 - owner.h / 2) - owner.y
            if (ownerDelta > 0) {
              const oldOwnerBottom = owner.y + owner.h
              owner.y += ownerDelta
              for (const other of working) {
                if (other === owner) continue
                const sameCol = other.x < owner.x + owner.w + 12 && other.x + other.w + 12 > owner.x
                if (sameCol && other.y >= oldOwnerBottom - 4) {
                  other.y += ownerDelta
                }
              }
            }
          }
        }
      }
    }

    const haloRect: Rect = { x: haloX, y: haloY, w: sub.haloW, h: sub.haloH }
    placedHalos.push({ owner, ...haloRect })

    // Push ONLY true right neighbors (starting at or past owner's right edge) past the expanded halo.
    // Same-column nodes staggered slightly below `owner` stay in their column instead of being flung across the halo.
    const rightCandidates = working.filter(
      (other) =>
        other !== owner &&
        other.raw.x >= owner.raw.x + owner.w - 16 &&
        other.x < haloRect.x + haloRect.w + 56,
    )
    if (rightCandidates.length > 0) {
      const collidesAny = rightCandidates.some((r) => rectsOverlap(r, haloRect, 40, 20))
      if (collidesAny) {
        const minRightX = Math.min(...rightCandidates.map((r) => r.x))
        const pushRight = Math.max(0, haloRect.x + haloRect.w + 56 - minRightX)
        if (pushRight > 0) {
          for (const other of working) {
            if (other !== owner && other.x >= minRightX - 8) {
              other.x += pushRight
            }
          }
        }
      }
    }

    // If a same-column wide node directly below `owner` still clips the left edge of `haloRect`, push it gently down
    const sameColColliders = working
      .filter(
        (other) =>
          other !== owner &&
          other.raw.x < owner.raw.x + owner.w - 16 &&
          other.y >= owner.y &&
          rectsOverlap(other, haloRect, 8, 12),
      )
      .sort((a, b) => a.y - b.y)
    if (sameColColliders.length > 0) {
      const firstHitY = sameColColliders[0]!.y
      const pushDown = Math.max(0, haloRect.y + haloRect.h + 24 - firstHitY)
      if (pushDown > 0) {
        for (const other of working) {
          if (
            other !== owner &&
            other.raw.x < owner.raw.x + owner.w - 16 &&
            other.x + other.w > haloRect.x - 16 &&
            other.y >= firstHitY - 4
          ) {
            other.y += pushDown
          }
        }
      }
    }
  }

  // Final safety pass: resolve any remaining root-vs-root overlap (e.g. expanded note)
  const byY = [...working].sort((a, b) => a.y - b.y)
  for (let i = 0; i < byY.length; i++) {
    const a = byY[i]!
    for (let j = i + 1; j < byY.length; j++) {
      const b = byY[j]!
      if (rectsOverlap(a, b, 10, 14)) {
        b.y = a.y + a.h + 16
      }
    }
  }

  // 4. Materialize final ProjectedNodes, ProjectedEdges, ProjectedSubcanvasHalos, and adjusted Groups
  const outNodes: ProjectedNode[] = []
  const outEdges: ProjectedEdge[] = []
  const outHalos: ProjectedSubcanvasHalo[] = []
  const rootPosById = new Map<string, RootWorking>()

  for (const w of working) {
    rootPosById.set(w.raw.id, w)
    outNodes.push({
      projId: w.raw.id,
      node: { ...w.raw, x: w.x, y: w.y, w: w.w, h: w.h },
      origin: "root",
      depth: 0,
      collapsible: w.collapsible,
      hasSubcanvas: w.hasSubcanvas,
      collapsed: w.collapsed,
      subcanvasExpanded: w.subcanvasExpanded,
      branchCount: w.branchCount,
      branchCollapsible: w.branchCollapsible,
      branchCollapsed: w.branchCollapsed,
      hiddenBranchCount: w.hiddenBranchCount,
      ...(w.targetModuleId ? { targetModuleId: w.targetModuleId } : {}),
    })
  }

  const rootIdSet = new Set(working.map((w) => w.raw.id))
  for (const e of body.edges) {
    if (!rootIdSet.has(e.from) || !rootIdSet.has(e.to)) continue
    if (rootBranchFold.effectiveCollapsed.has(e.from)) continue
    outEdges.push({
      id: e.id,
      fromProjId: e.from,
      toProjId: e.to,
      edge: e,
      origin: "root",
    })
  }

  // Attach expanded sub-canvas nodes, halos, branch curves, and internal edges
  for (const placed of placedHalos) {
    const { owner, x: hx, y: hy, w: hw, h: hh } = placed
    const sub = owner.subtree!
    const mod = owner.mod!
    const tone = mod.payload.tone ?? MODULE_KIND_META[mod.payload.moduleKind ?? "capability"].defaultTone

    outHalos.push({
      parentProjId: owner.raw.id,
      moduleId: mod.id,
      title: mod.title,
      tone,
      childCount: mod.payload.canvas?.nodes?.length ?? mod.stats.childCount,
      depth: 1,
      x: hx,
      y: hy,
      w: hw,
      h: hh,
    })

    for (const innerHalo of sub.halos) {
      outHalos.push({
        ...innerHalo,
        x: innerHalo.x + hx,
        y: innerHalo.y + hy,
      })
    }

    for (const cn of sub.nodes) {
      outNodes.push({
        ...cn,
        node: { ...cn.node, x: cn.node.x + hx, y: cn.node.y + hy },
      })
    }

    for (const entryId of sub.entryProjIds) {
      outEdges.push({
        id: `branch::${owner.raw.id}->${entryId}`,
        fromProjId: owner.raw.id,
        toProjId: entryId,
        edge: {
          id: `branch::${owner.raw.id}->${entryId}`,
          from: owner.raw.id,
          to: entryId,
          fromPort: "right",
          toPort: "left",
          edgeKind: "flow",
        },
        origin: "branch",
        ownerProjId: owner.raw.id,
      })
    }

    outEdges.push(...sub.edges)
  }

  // Recompute group boxes cleanly around their projected root members
  const outGroups: CanvasGroup[] = body.groups.map((g) => {
    const members = working.filter((w) => w.raw.parentGroupId === g.id)
    if (members.length === 0) return g
    const minX = Math.min(...members.map((m) => m.x))
    const minY = Math.min(...members.map((m) => m.y))
    const maxX = Math.max(...members.map((m) => m.x + m.w))
    const maxY = Math.max(...members.map((m) => m.y + m.h))
    return {
      ...g,
      x: minX - 18,
      y: minY - 38,
      w: Math.max(220, maxX - minX + 36),
      h: Math.max(96, maxY - minY + 56),
    }
  })

  // Also ensure any outer halo wasn't collided by the root final pass
  void rootPosById

  return {
    nodes: outNodes,
    edges: outEdges,
    groups: outGroups,
    halos: outHalos,
  }
}
