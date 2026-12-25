import * as React from "react"
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CornerDownRightIcon,
  HashIcon,
  LayersIcon,
  Loader2Icon,
  Maximize2Icon,
  Minimize2Icon,
  StickyNoteIcon,
  Trash2Icon,
} from "lucide-react"
import { getMirrorCategoryUi } from "@/pages/mirror-meta"
import type {
  CanvasHydratedModule,
  CanvasHydratedResult,
  CanvasNode,
  CanvasPortSide,
  CanvasTone,
  MirrorCategory,
} from "@/types"
import {
  EDGE_KIND_META,
  MODULE_KIND_META,
  buildEdgeCurve,
  computeNestedPreviewLayout,
  ensureCanvasBody,
  resolveNodeVariant,
} from "./free-canvas-geometry"
import type { ProjectedNoteItem } from "./free-canvas-projection"

export type FreeCanvasNestedView = "list" | "mini"

export interface FreeCanvasNodeCardProps {
  node: CanvasNode
  /** Unique render key/ID (root node.id or projected inline child ID like `parent::child`). */
  renderId?: string
  /** True when rendered inside an inline-expanded sub-canvas branch on the current canvas. */
  isInlineChild?: boolean
  /** True when this block supports folding/unfolding in Explore mode. */
  collapsible?: boolean
  /** True when currently folded to title-only bar in Explore mode. */
  collapsed?: boolean
  /** True when this module owns a child canvas that expands inline. */
  hasSubcanvas?: boolean
  /** True when its child canvas is currently expanded inline. */
  subcanvasExpanded?: boolean
  /** True while fetching this node's sub-canvas on demand. */
  loadingSubcanvas?: boolean
  /** Number of distinct downstream outgoing branches from this node in Explore mode. */
  branchCount?: number
  /** True when this node has >= 2 downstream branches and supports folding them. */
  branchCollapsible?: boolean
  /** True when downstream branches of this node are currently collapsed. */
  branchCollapsed?: boolean
  /** Count shown on collapsed downstream branch pill. */
  hiddenBranchCount?: number
  /** Sticky notes attached to this logic block (opens notes popup on click in Explore mode). */
  attachedNotes?: readonly ProjectedNoteItem[]
  hydrated?: CanvasHydratedResult | undefined
  selected: boolean
  dimmed: boolean
  pulsed: boolean
  editable: boolean
  /** Runtime inline expansion override in Explore mode ("auto" respects node.displayMode). */
  expandOverride?: "auto" | "expand_all" | "collapse_all"
  /** How nested modules render their children in Edit mode: readable structured list or mini sub-canvas. */
  nestedView?: FreeCanvasNestedView
  maxInlineDepth?: number
  rootAncestorIds: ReadonlySet<string>
  selectedNestedModuleId?: string | null | undefined
  onSelectNode: (renderId: string) => void
  onSelectNestedModule: (parentNodeId: string, nestedModuleId: string) => void
  onToggleFold?: (renderId: string) => void
  onToggleSubcanvas?: (renderId: string, targetModuleId: string) => void
  onToggleBranchFold?: (renderId: string) => void
  onOpenNotes?: (ownerTitle: string, notes: readonly ProjectedNoteItem[]) => void
  onHoverNode?: (renderId: string | null) => void
  onDrillDownModule: (targetModuleId: string, intermediateModuleId?: string) => void
  onOpenMirrorItem: (itemId: string) => void
  onOpenWikiDoc: (docId: string) => void
  onOpenDetailForNode?: (renderId: string) => void
  onStartDragNode?: (e: React.PointerEvent, node: CanvasNode) => void
  onStartResizeNode?: (e: React.PointerEvent, node: CanvasNode) => void
  onStartConnectPort?: (e: React.PointerEvent, node: CanvasNode, side: Exclude<CanvasPortSide, "auto">) => void
  onToggleDisplayMode?: (nodeId: string) => void
  onDeleteNode?: (nodeId: string) => void
}

function resolveModuleTone(mod: CanvasHydratedModule | undefined, node: CanvasNode): CanvasTone {
  if (node.tone) return node.tone
  if (mod?.payload.tone) return mod.payload.tone
  const kind = mod?.payload.moduleKind ?? "capability"
  return MODULE_KIND_META[kind]?.defaultTone ?? "teal"
}

/**
 * Compact, directly readable structured item list for nested domain/project modules.
 * Inspired by hybrid mind-map/project canvases: every child is sharp 12px text, clickable
 * to preview in the bottom-right quick card, and double-clickable to drill down.
 */
function NestedPanelList({
  parentNodeId,
  mod,
  hydrated,
  bodyH,
  selectedNestedModuleId,
  onSelectNestedModule,
  onDrillDownModule,
  onOpenMirrorItem,
  onOpenWikiDoc,
}: {
  parentNodeId: string
  mod: CanvasHydratedModule
  hydrated?: CanvasHydratedResult | undefined
  bodyH: number
  selectedNestedModuleId?: string | null | undefined
  onSelectNestedModule: (parentNodeId: string, nestedModuleId: string) => void
  onDrillDownModule: (targetModuleId: string, intermediateModuleId?: string) => void
  onOpenMirrorItem: (itemId: string) => void
  onOpenWikiDoc: (docId: string) => void
}) {
  const childBody = ensureCanvasBody(mod.payload)
  const childNodes = childBody.nodes
  const modules = hydrated?.modules ?? {}
  const mirrorItems = hydrated?.mirror_items ?? {}
  const wikiDocs = hydrated?.wiki_docs ?? {}

  if (childNodes.length === 0) {
    return (
      <div className="fc-panel-empty">
        <span className="line-clamp-2">{mod.plain || mod.payload.logic?.summary || "原子业务模块"}</span>
      </div>
    )
  }

  // Prioritize module entities first, then mirror items, wiki docs, and notes
  const rank = (n: CanvasNode) =>
    n.nodeType === "module" ? 0 : n.nodeType === "mirror_item" ? 1 : n.nodeType === "wiki_document" ? 2 : 3
  const sorted = [...childNodes].sort((a, b) => rank(a) - rank(b))

  const rowHeight = 25
  const maxVisible = Math.max(3, Math.min(8, Math.floor((bodyH - 12) / rowHeight)))
  const overflowCount = Math.max(0, sorted.length - maxVisible)
  const visible = overflowCount > 0 ? sorted.slice(0, Math.max(2, maxVisible - 1)) : sorted
  const actualOverflow = sorted.length - visible.length

  return (
    <div className="fc-panel-list">
      {visible.map((cn) => {
        const childMod = cn.nodeType === "module" && cn.targetId ? modules[cn.targetId] : undefined
        const childRef = cn.nodeType === "mirror_item" && cn.targetId ? mirrorItems[cn.targetId] : undefined
        const childDoc = cn.nodeType === "wiki_document" && cn.targetId ? wikiDocs[cn.targetId] : undefined
        const tone = resolveModuleTone(childMod, cn)
        const title =
          childMod?.title ??
          childRef?.title ??
          childDoc?.title ??
          cn.title ??
          cn.targetSlug ??
          cn.id
        const metaTag =
          cn.roleLabel ||
          (childMod && childMod.stats.ruleCount > 0 ? `${childMod.stats.ruleCount} 规则` : "") ||
          (childRef ? getMirrorCategoryUi(childRef.category as MirrorCategory).label : "") ||
          (childDoc ? "Wiki" : "")
        const isSelectedChild = Boolean(childMod && selectedNestedModuleId === childMod.id)

        return (
          <div
            key={cn.id}
            role="button"
            tabIndex={0}
            data-fc-nested-child={cn.id}
            className={`fc-panel-row fc-tone--${tone} ${isSelectedChild ? "fc-panel-row--selected" : ""}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              if (childMod) {
                onSelectNestedModule(parentNodeId, childMod.id)
              } else if (childRef) {
                onOpenMirrorItem(childRef.id)
              } else if (childDoc) {
                onOpenWikiDoc(childDoc.id)
              }
            }}
            onDoubleClick={(e) => {
              e.stopPropagation()
              if (childMod) {
                onDrillDownModule(childMod.id, mod.id)
              } else if (childRef) {
                onOpenMirrorItem(childRef.id)
              } else if (childDoc) {
                onOpenWikiDoc(childDoc.id)
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && childMod) {
                e.stopPropagation()
                onSelectNestedModule(parentNodeId, childMod.id)
              }
            }}
          >
            <span className="fc-panel-row-dot" aria-hidden="true" />
            <span className="fc-panel-row-title" title={title}>
              {title}
            </span>
            {metaTag ? <span className="fc-panel-row-meta">{metaTag}</span> : null}
            {childMod ? (
              <button
                type="button"
                className="fc-panel-row-drill"
                title={`下钻进入 ${childMod.title}`}
                aria-label={`下钻进入 ${childMod.title}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onDrillDownModule(childMod.id, mod.id)
                }}
              >
                <CornerDownRightIcon className="size-3" />
              </button>
            ) : null}
          </div>
        )
      })}

      {actualOverflow > 0 ? (
        <button
          type="button"
          className="fc-panel-overflow"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onDrillDownModule(mod.id)
          }}
        >
          <span>+ 其余 {actualOverflow} 项 · 进入画布</span>
          <CornerDownRightIcon className="size-3" />
        </button>
      ) : null}
    </div>
  )
}

function NestedSubCanvas({
  parentNodeId,
  mod,
  hydrated,
  bodyW,
  bodyH,
  depth,
  maxDepth,
  ancestors,
  selectedNestedModuleId,
  onSelectNestedModule,
  onDrillDownModule,
}: {
  parentNodeId: string
  mod: CanvasHydratedModule
  hydrated?: CanvasHydratedResult | undefined
  bodyW: number
  bodyH: number
  depth: number
  maxDepth: number
  ancestors: ReadonlySet<string>
  selectedNestedModuleId?: string | null | undefined
  onSelectNestedModule: (parentNodeId: string, nestedModuleId: string) => void
  onDrillDownModule: (targetModuleId: string, intermediateModuleId?: string) => void
}) {
  const childBody = ensureCanvasBody(mod.payload)
  const childNodes = childBody.nodes
  const childGroups = childBody.groups
  const childEdges = childBody.edges

  if (childNodes.length === 0) {
    return (
      <div className="fc-nested-empty">
        <span>{mod.plain || mod.payload.logic?.summary || "原子业务模块（暂无嵌套子节点）"}</span>
      </div>
    )
  }

  const fit = computeNestedPreviewLayout(childGroups, childNodes, bodyW, bodyH, 12)
  const nodeById = new Map(childNodes.map((n) => [n.id, n]))
  const modules = hydrated?.modules ?? {}
  const mirrorItems = hydrated?.mirror_items ?? {}
  const wikiDocs = hydrated?.wiki_docs ?? {}
  const nextAncestors = new Set(ancestors)
  nextAncestors.add(mod.id)

  return (
    <div
      className="fc-nested-world"
      style={{
        transform: `translate(${fit.offsetX.toFixed(1)}px, ${fit.offsetY.toFixed(1)}px) scale(${fit.scale.toFixed(3)})`,
      }}
    >
      {childGroups.map((g) => (
        <div
          key={g.id}
          className={`fc-group fc-tone--${g.tone ?? "indigo"}`}
          style={{ left: g.x, top: g.y, width: g.w, height: g.h }}
        >
          <div className="fc-group-header">
            <span className="fc-group-title">{g.title}</span>
          </div>
        </div>
      ))}

      <svg className="fc-edges-svg" width={1} height={1} aria-hidden="true">
        {childEdges.map((edge) => {
          const src = nodeById.get(edge.from)
          const dst = nodeById.get(edge.to)
          if (!src || !dst) return null
          const curve = buildEdgeCurve(src, dst, edge)
          const dashed = edge.dashed || EDGE_KIND_META[edge.edgeKind ?? "flow"].defaultDashed
          return (
            <path
              key={edge.id}
              d={curve.path}
              className={`fc-edge-path fc-edge-path--${edge.edgeKind ?? "flow"}`}
              strokeDasharray={dashed ? "5 3" : undefined}
            />
          )
        })}
      </svg>

      {childNodes.map((cn) => {
        const childMod = cn.nodeType === "module" && cn.targetId ? modules[cn.targetId] : undefined
        const childRef = cn.nodeType === "mirror_item" && cn.targetId ? mirrorItems[cn.targetId] : undefined
        const childDoc = cn.nodeType === "wiki_document" && cn.targetId ? wikiDocs[cn.targetId] : undefined
        const tone = resolveModuleTone(childMod, cn)
        const title =
          childMod?.title ??
          childRef?.title ??
          childDoc?.title ??
          cn.title ??
          cn.targetSlug ??
          cn.id
        const canRecurse =
          Boolean(childMod) &&
          cn.displayMode === "nested" &&
          depth < maxDepth &&
          !nextAncestors.has(childMod!.id) &&
          (childMod!.payload.canvas?.nodes?.length ?? 0) > 0
        const isSelectedChild = Boolean(childMod && selectedNestedModuleId === childMod.id)

        return (
          <div
            key={cn.id}
            role="button"
            tabIndex={0}
            data-fc-nested-child={cn.id}
            className={`fc-nested-child fc-tone--${tone} ${isSelectedChild ? "fc-nested-child--selected" : ""}`}
            style={{ left: cn.x, top: cn.y, width: cn.w, height: cn.h }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              if (childMod) onSelectNestedModule(parentNodeId, childMod.id)
            }}
            onDoubleClick={(e) => {
              e.stopPropagation()
              if (childMod) onDrillDownModule(childMod.id, mod.id)
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && childMod) {
                e.stopPropagation()
                onSelectNestedModule(parentNodeId, childMod.id)
              }
            }}
          >
            <span className="fc-node-title text-xs">{title}</span>
            {canRecurse && childMod ? (
              <div className="fc-nested-viewport">
                <NestedSubCanvas
                  parentNodeId={`${parentNodeId}:${cn.id}`}
                  mod={childMod}
                  hydrated={hydrated}
                  bodyW={Math.max(100, cn.w - 14)}
                  bodyH={Math.max(54, cn.h - 32)}
                  depth={depth + 1}
                  maxDepth={maxDepth}
                  ancestors={nextAncestors}
                  selectedNestedModuleId={selectedNestedModuleId}
                  onSelectNestedModule={onSelectNestedModule}
                  onDrillDownModule={onDrillDownModule}
                />
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

const PORT_SIDES: ReadonlyArray<Exclude<CanvasPortSide, "auto">> = ["top", "right", "bottom", "left"]

export function FreeCanvasNodeCard({
  node,
  renderId,
  isInlineChild = false,
  collapsible = false,
  collapsed = false,
  hasSubcanvas = false,
  subcanvasExpanded = false,
  loadingSubcanvas = false,
  branchCount = 0,
  branchCollapsible = false,
  branchCollapsed = false,
  hiddenBranchCount = 0,
  attachedNotes,
  hydrated,
  selected,
  dimmed,
  pulsed,
  editable,
  expandOverride = "auto",
  nestedView = "list",
  maxInlineDepth = 2,
  rootAncestorIds,
  selectedNestedModuleId,
  onSelectNode,
  onSelectNestedModule,
  onToggleFold,
  onToggleSubcanvas,
  onToggleBranchFold,
  onOpenNotes,
  onHoverNode,
  onDrillDownModule,
  onOpenMirrorItem,
  onOpenWikiDoc,
  onOpenDetailForNode,
  onStartDragNode,
  onStartResizeNode,
  onStartConnectPort,
  onToggleDisplayMode,
  onDeleteNode,
}: FreeCanvasNodeCardProps) {
  const effectiveId = renderId ?? node.id
  const mod = node.nodeType === "module" && node.targetId ? hydrated?.modules[node.targetId] : undefined
  const mirrorRef = node.nodeType === "mirror_item" && node.targetId ? hydrated?.mirror_items[node.targetId] : undefined
  const wikiDoc = node.nodeType === "wiki_document" && node.targetId ? hydrated?.wiki_docs[node.targetId] : undefined

  const isDangling =
    (node.nodeType === "module" && !mod) ||
    (node.nodeType === "mirror_item" && !mirrorRef) ||
    (node.nodeType === "wiki_document" && !wikiDoc)

  const effectiveDisplayMode =
    node.nodeType === "module" && mod
      ? expandOverride === "expand_all" && mod.stats.childCount > 0
        ? "nested"
        : expandOverride === "collapse_all"
          ? "card"
          : node.displayMode ?? "card"
      : "card"

  const isNested = node.nodeType === "module" && Boolean(mod) && effectiveDisplayMode === "nested"
  const exploreBarMode = !editable && hasSubcanvas && Boolean(mod)
  const exploreCollapsedBlock = !editable && !hasSubcanvas && collapsible && collapsed
  const variant = resolveNodeVariant(node, effectiveDisplayMode)
  const tone = resolveModuleTone(mod, node)

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (editable) {
      onOpenDetailForNode?.(effectiveId)
      return
    }
    if (exploreBarMode && mod && onToggleSubcanvas) {
      onToggleSubcanvas(effectiveId, mod.id)
      return
    }
    if (collapsible && onToggleFold) {
      onToggleFold(effectiveId)
      return
    }
    if (node.nodeType === "mirror_item" && mirrorRef) {
      onOpenMirrorItem(mirrorRef.id)
    } else if (node.nodeType === "wiki_document" && wikiDoc) {
      onOpenWikiDoc(wikiDoc.id)
    } else {
      onOpenDetailForNode?.(effectiveId)
    }
  }

  const classNames = [
    "fc-node",
    `fc-tone--${tone}`,
    exploreBarMode ? "fc-node--bar" : `fc-node--${variant}`,
    exploreCollapsedBlock ? "fc-node--collapsed" : "",
    exploreBarMode && subcanvasExpanded ? "fc-node--subcanvas-open" : "",
    !editable && branchCollapsible ? "fc-node--has-branch-toggle" : "",
    isInlineChild ? "fc-node--inline-child" : "",
    !exploreBarMode && isNested ? "fc-node--nested" : "",
    isDangling ? "fc-node--dangling" : "",
    selected ? "fc-node--selected" : "",
    dimmed ? "fc-node--dimmed" : "",
    pulsed ? "fc-node--pulse" : "",
  ]
    .filter(Boolean)
    .join(" ")

  const renderNoteIconButton = (ownerTitle: string) => {
    if (editable || !attachedNotes || attachedNotes.length === 0 || !onOpenNotes) return null
    const count = attachedNotes.length
    const firstTitle = attachedNotes[0]?.title
    const tip = count === 1 && firstTitle ? `查看便签：${firstTitle}` : `查看 ${ownerTitle} 便签（${count}）`
    return (
      <button
        type="button"
        data-fc-note-btn={effectiveId}
        className="fc-note-badge-btn"
        title={tip}
        aria-label={`查看 ${ownerTitle} 便签（${count}）`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onOpenNotes(ownerTitle, attachedNotes)
        }}
      >
        <StickyNoteIcon className="size-3" />
        {count > 1 ? <span>{count}</span> : null}
      </button>
    )
  }

  const renderFoldButton = (label: string, isOpen: boolean, onClick: () => void, isLoading = false) => (
    <button
      type="button"
      data-fc-fold-btn="1"
      className={`fc-fold-btn ${isOpen ? "fc-fold-btn--open" : ""}`}
      title={label}
      aria-label={label}
      aria-expanded={isOpen}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
    >
      {isLoading ? (
        <Loader2Icon className="size-3 animate-spin" />
      ) : isOpen ? (
        <ChevronDownIcon className="size-3.5" />
      ) : (
        <ChevronRightIcon className="size-3.5" />
      )}
    </button>
  )

  const renderActionButtons = (compact = false) => (
    <div className={`fc-node-actions ${compact ? "fc-node-actions--compact" : ""}`}>
      {editable && node.nodeType === "module" && mod && onToggleDisplayMode ? (
        <button
          type="button"
          className="fc-node-action-btn"
          title={isNested ? "折叠为引用卡片" : "切换为原位嵌套容器"}
          aria-label={isNested ? "折叠为引用卡片" : "切换为原位嵌套容器"}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onToggleDisplayMode(node.id)
          }}
        >
          {isNested ? <Minimize2Icon className="size-3" /> : <Maximize2Icon className="size-3" />}
        </button>
      ) : null}
      {editable && node.nodeType === "module" && mod ? (
        <button
          type="button"
          className="fc-node-action-btn fc-node-action-btn--drill"
          title={`下钻查看「${mod.title}」`}
          aria-label={`下钻查看 ${mod.title}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onDrillDownModule(mod.id)
          }}
        >
          <CornerDownRightIcon className="size-3" />
        </button>
      ) : null}
      {node.nodeType === "mirror_item" && mirrorRef ? (
        <button
          type="button"
          className="fc-node-action-btn fc-node-action-btn--drill"
          title={`打开「${mirrorRef.title}」`}
          aria-label={`打开 ${mirrorRef.title}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onOpenMirrorItem(mirrorRef.id)
          }}
        >
          <ArrowUpRightIcon className="size-3" />
        </button>
      ) : null}
      {node.nodeType === "wiki_document" && wikiDoc ? (
        <button
          type="button"
          className="fc-node-action-btn fc-node-action-btn--drill"
          title={`打开 Wiki「${wikiDoc.title}」`}
          aria-label={`打开 Wiki ${wikiDoc.title}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onOpenWikiDoc(wikiDoc.id)
          }}
        >
          <ArrowUpRightIcon className="size-3" />
        </button>
      ) : null}
      {editable && onDeleteNode ? (
        <button
          type="button"
          className="fc-node-action-btn"
          title="从当前画布移除（不删源实体）"
          aria-label="从当前画布移除"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onDeleteNode(node.id)
          }}
        >
          <Trash2Icon className="size-3" />
        </button>
      ) : null}
    </div>
  )

  const renderContent = () => {
    if (isDangling) {
      return (
        <div
          className={`fc-pill-inner ${editable ? "fc-node-head--editable" : ""}`}
          onPointerDown={(e) => {
            if (editable && onStartDragNode) onStartDragNode(e, node)
          }}
        >
          <AlertTriangleIcon className="size-3.5 shrink-0 text-destructive" />
          <span className="fc-node-title flex-1">
            {node.targetSlug || node.targetId || node.id}
          </span>
          {renderActionButtons(true)}
        </div>
      )
    }

    // 0. Explore-mode Sub-Canvas Mind-Map Title Bar (expands child canvas inline without navigating away)
    if (exploreBarMode && mod) {
      const childCount =
        mod.payload.canvas?.nodes?.filter((cn) => cn.nodeType !== "note").length ?? mod.stats.childCount
      const label = subcanvasExpanded ? `收起子画布 ${mod.title}` : `展开子画布 ${mod.title}`
      return (
        <div className="fc-bar-inner">
          <span className="fc-panel-dot" aria-hidden="true" />
          <span className="fc-node-title flex-1" title={mod.title}>
            {mod.title}
          </span>
          {renderNoteIconButton(mod.title)}
          {childCount > 0 ? <span className="fc-panel-count">{childCount}</span> : null}
          {onToggleSubcanvas
            ? renderFoldButton(label, subcanvasExpanded, () => onToggleSubcanvas(effectiveId, mod.id), loadingSubcanvas)
            : null}
        </div>
      )
    }

    // 1. Slim Mind-Map Pill / Reference Row (module pill, mirror_item, wiki_document)
    if (variant === "pill") {
      const title =
        mod?.title ?? mirrorRef?.title ?? wikiDoc?.title ?? node.title ?? node.targetSlug ?? node.id
      const shortTag =
        node.nodeType === "wiki_document"
          ? "Wiki"
          : node.nodeType === "mirror_item" && mirrorRef
            ? getMirrorCategoryUi(mirrorRef.category as MirrorCategory).label
            : mod && mod.stats.childCount > 0
              ? `${mod.stats.childCount} 项`
              : mod && mod.stats.ruleCount > 0
                ? `${mod.stats.ruleCount} 规`
                : node.roleLabel && node.roleLabel.length <= 4
                  ? node.roleLabel
                  : ""

      return (
        <div
          className={`fc-pill-inner ${editable ? "fc-node-head--editable" : ""}`}
          onPointerDown={(e) => {
            if (editable && onStartDragNode) onStartDragNode(e, node)
          }}
        >
          <span className="fc-pill-icon" aria-hidden="true">
            {node.nodeType === "wiki_document" ? (
              <BookOpenIcon className="size-3.5" />
            ) : node.nodeType === "mirror_item" ? (
              <LayersIcon className="size-3.5" />
            ) : (
              <HashIcon className="size-3" />
            )}
          </span>
          <span className="fc-node-title flex-1" title={title}>
            {title}
          </span>
          {renderNoteIconButton(title)}
          {shortTag ? <span className="fc-pill-tag">{shortTag}</span> : null}
          {renderActionButtons(true)}
        </div>
      )
    }

    // 2. Sticky Note (folds to title bar by default in Explore mode; expands to natural wide note)
    if (variant === "note") {
      const noteTitle = node.title || "便签"
      if (exploreCollapsedBlock) {
        return (
          <div className="fc-bar-inner">
            <StickyNoteIcon className="size-3.5 shrink-0 opacity-75" />
            <span className="fc-node-title flex-1" title={noteTitle}>
              {noteTitle}
            </span>
            {onToggleFold ? renderFoldButton(`展开 ${noteTitle}`, false, () => onToggleFold(effectiveId)) : null}
          </div>
        )
      }
      return (
        <>
          <div
            className={`fc-note-head ${editable ? "fc-node-head--editable" : ""}`}
            onPointerDown={(e) => {
              if (editable && onStartDragNode) onStartDragNode(e, node)
            }}
          >
            <StickyNoteIcon className="size-3 shrink-0 opacity-75" />
            <span className="fc-node-title flex-1" title={noteTitle}>
              {noteTitle}
            </span>
            {!editable && collapsible && onToggleFold
              ? renderFoldButton(`折叠 ${noteTitle}`, true, () => onToggleFold(effectiveId))
              : renderActionButtons(true)}
          </div>
          <div className="fc-note-body">
            <p className="whitespace-pre-wrap">{node.body || "空白便签"}</p>
          </div>
        </>
      )
    }

    // 3. Structured Nested Panel Card (default readable list or optional mini-map)
    if (variant === "panel" && mod) {
      const countLabel =
        mod.stats.childCount > 0
          ? `${mod.stats.childCount}`
          : mod.stats.ruleCount > 0
            ? `${mod.stats.ruleCount} 规`
            : ""
      return (
        <>
          <div
            className={`fc-panel-head ${editable ? "fc-node-head--editable" : ""}`}
            onPointerDown={(e) => {
              if (editable && onStartDragNode) onStartDragNode(e, node)
            }}
          >
            <span className="fc-panel-dot" aria-hidden="true" />
            <span className="fc-node-title flex-1" title={mod.title}>
              {mod.title}
            </span>
            {countLabel ? <span className="fc-panel-count">{countLabel}</span> : null}
            {renderActionButtons(false)}
          </div>

          {nestedView === "mini" ? (
            <div className="fc-nested-viewport">
              <NestedSubCanvas
                parentNodeId={node.id}
                mod={mod}
                hydrated={hydrated}
                bodyW={Math.max(140, node.w - 14)}
                bodyH={Math.max(72, node.h - 42)}
                depth={1}
                maxDepth={maxInlineDepth}
                ancestors={rootAncestorIds}
                selectedNestedModuleId={selectedNestedModuleId}
                onSelectNestedModule={onSelectNestedModule}
                onDrillDownModule={onDrillDownModule}
              />
            </div>
          ) : (
            <NestedPanelList
              parentNodeId={node.id}
              mod={mod}
              hydrated={hydrated}
              bodyH={Math.max(76, node.h - 38)}
              selectedNestedModuleId={selectedNestedModuleId}
              onSelectNestedModule={onSelectNestedModule}
              onDrillDownModule={onDrillDownModule}
              onOpenMirrorItem={onOpenMirrorItem}
              onOpenWikiDoc={onOpenWikiDoc}
            />
          )}
        </>
      )
    }

    // 4. Compact Summary Card
    const title = mod?.title ?? mirrorRef?.title ?? wikiDoc?.title ?? node.title ?? node.id
    const plainDesc =
      mod?.plain ||
      mod?.payload.logic?.summary ||
      mirrorRef?.plain ||
      wikiDoc?.relative_path ||
      ""
    const subText =
      node.roleLabel && plainDesc && !plainDesc.startsWith(node.roleLabel)
        ? `${node.roleLabel} · ${plainDesc}`
        : plainDesc || node.roleLabel || ""
    const badgeText = mod
      ? mod.stats.childCount > 0
        ? `${mod.stats.childCount} 项`
        : mod.stats.ruleCount > 0
          ? `${mod.stats.ruleCount} 规`
          : MODULE_KIND_META[mod.payload.moduleKind ?? "capability"].label
      : mirrorRef
        ? getMirrorCategoryUi(mirrorRef.category as MirrorCategory).label
        : "Wiki"

    if (exploreCollapsedBlock) {
      return (
        <div className="fc-bar-inner">
          <span className="fc-panel-dot" aria-hidden="true" />
          <span className="fc-node-title flex-1" title={title}>
            {title}
          </span>
          {renderNoteIconButton(title)}
          <span className="fc-pill-tag">{badgeText}</span>
          {onToggleFold ? renderFoldButton(`展开 ${title}`, false, () => onToggleFold(effectiveId)) : null}
        </div>
      )
    }

    return (
      <>
        <div
          className={`fc-card-head ${editable ? "fc-node-head--editable" : ""}`}
          onPointerDown={(e) => {
            if (editable && onStartDragNode) onStartDragNode(e, node)
          }}
        >
          <span className="fc-panel-dot" aria-hidden="true" />
          <span className="fc-node-title flex-1" title={title}>
            {title}
          </span>
          {renderNoteIconButton(title)}
          <span className="fc-pill-tag">{badgeText}</span>
          {!editable && collapsible && onToggleFold
            ? renderFoldButton(`折叠 ${title}`, true, () => onToggleFold(effectiveId))
            : renderActionButtons(true)}
        </div>
        {subText ? (
          <div className="fc-card-body">
            <p className="line-clamp-2">{subText}</p>
          </div>
        ) : null}
      </>
    )
  }

  return (
    <div
      data-fc-node={effectiveId}
      data-fc-display-mode={effectiveDisplayMode}
      data-fc-variant={exploreBarMode ? "bar" : variant}
      data-fc-collapsed={exploreBarMode ? (subcanvasExpanded ? "0" : "1") : exploreCollapsedBlock ? "1" : "0"}
      data-fc-subcanvas-expanded={exploreBarMode && subcanvasExpanded ? "1" : undefined}
      data-fc-branch-collapsed={!editable && branchCollapsible ? (branchCollapsed ? "1" : "0") : undefined}
      data-fc-inline-child={isInlineChild ? "1" : undefined}
      className={classNames}
      style={{ left: node.x, top: node.y, width: node.w, height: node.h }}
      onPointerEnter={() => onHoverNode?.(effectiveId)}
      onPointerLeave={() => onHoverNode?.(null)}
      onPointerDown={(e) => {
        e.stopPropagation()
        onSelectNode(effectiveId)
      }}
      onDoubleClick={handleDoubleClick}
    >
      {renderContent()}

      {!editable && branchCollapsible && onToggleBranchFold ? (
        <button
          type="button"
          data-fc-branch-fold-btn={effectiveId}
          data-fc-branch-collapsed={branchCollapsed ? "1" : "0"}
          className={`fc-branch-fold-btn ${branchCollapsed ? "fc-branch-fold-btn--collapsed" : ""}`}
          aria-expanded={!branchCollapsed}
          aria-label={
            branchCollapsed
              ? `展开下游分支（已折叠 ${hiddenBranchCount || branchCount} 项）`
              : `折叠下游分支（${branchCount} 条下游）`
          }
          title={
            branchCollapsed
              ? `展开下游分支（已折叠 ${hiddenBranchCount || branchCount} 项）`
              : `折叠下游分支（${branchCount} 条下游）`
          }
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onToggleBranchFold(effectiveId)
          }}
        >
          {branchCollapsed ? `+${hiddenBranchCount || branchCount}` : "−"}
        </button>
      ) : null}

      {editable
        ? PORT_SIDES.map((side) => (
            <button
              key={side}
              type="button"
              data-fc-port={`${node.id}:${side}`}
              className={`fc-port fc-port--${side}`}
              title={`从${side}端口拖拽连线`}
              aria-label={`节点 ${node.id} ${side} 端口`}
              onPointerDown={(e) => {
                e.stopPropagation()
                onStartConnectPort?.(e, node, side)
              }}
            />
          ))
        : null}

      {editable ? (
        <div
          className="fc-resize-handle"
          title="拖拽调整尺寸"
          onPointerDown={(e) => {
            e.stopPropagation()
            onStartResizeNode?.(e, node)
          }}
        />
      ) : null}
    </div>
  )
}
