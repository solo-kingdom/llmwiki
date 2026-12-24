import * as React from "react"
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  CornerDownRightIcon,
  LayersIcon,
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
} from "./free-canvas-geometry"

export interface FreeCanvasNodeCardProps {
  node: CanvasNode
  hydrated?: CanvasHydratedResult | undefined
  selected: boolean
  dimmed: boolean
  pulsed: boolean
  editable: boolean
  /** Runtime inline expansion override in Explore mode ("auto" respects node.displayMode). */
  expandOverride?: "auto" | "expand_all" | "collapse_all"
  maxInlineDepth?: number
  rootAncestorIds: ReadonlySet<string>
  selectedNestedModuleId?: string | null | undefined
  onSelectNode: (nodeId: string) => void
  onSelectNestedModule: (parentNodeId: string, nestedModuleId: string) => void
  onDrillDownModule: (targetModuleId: string, intermediateModuleId?: string) => void
  onOpenMirrorItem: (itemId: string) => void
  onOpenWikiDoc: (docId: string) => void
  onStartDragNode?: (e: React.PointerEvent, node: CanvasNode) => void
  onStartResizeNode?: (e: React.PointerEvent, node: CanvasNode) => void
  onStartConnectPort?: (e: React.PointerEvent, node: CanvasNode, side: Exclude<CanvasPortSide, "auto">) => void
  onCompleteConnectPort?: (e: React.PointerEvent, node: CanvasNode, side: Exclude<CanvasPortSide, "auto">) => void
  onToggleDisplayMode?: (nodeId: string) => void
  onDeleteNode?: (nodeId: string) => void
}

function resolveModuleTone(mod: CanvasHydratedModule | undefined, node: CanvasNode): CanvasTone {
  if (node.tone) return node.tone
  if (mod?.payload.tone) return mod.payload.tone
  const kind = mod?.payload.moduleKind ?? "capability"
  return MODULE_KIND_META[kind]?.defaultTone ?? "teal"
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
        <button
          type="button"
          className="fc-node-action-btn fc-node-action-btn--drill"
          onClick={(e) => {
            e.stopPropagation()
            onDrillDownModule(mod.id)
          }}
        >
          <CornerDownRightIcon className="size-3" />
          <span>进入画布</span>
        </button>
      </div>
    )
  }

  const fit = computeNestedPreviewLayout(childGroups, childNodes, bodyW, bodyH, 16)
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
        <defs>
          <marker
            id={`fc-nested-arrow-${parentNodeId}-${depth}`}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="currentColor" />
          </marker>
        </defs>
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
              strokeDasharray={dashed ? "6 4" : undefined}
              markerEnd={`url(#fc-nested-arrow-${parentNodeId}-${depth})`}
              markerStart={edge.bidirectional ? `url(#fc-nested-arrow-${parentNodeId}-${depth})` : undefined}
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
        const isCycleGuard = Boolean(childMod && nextAncestors.has(childMod.id))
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
              if (childMod) {
                onSelectNestedModule(parentNodeId, childMod.id)
              }
            }}
            onDoubleClick={(e) => {
              e.stopPropagation()
              if (childMod) {
                onDrillDownModule(childMod.id, mod.id)
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && childMod) {
                e.stopPropagation()
                onSelectNestedModule(parentNodeId, childMod.id)
              }
            }}
          >
            <div className="flex items-center justify-between gap-1">
              <span className="fc-node-title text-xs">{title}</span>
              {childMod ? (
                <button
                  type="button"
                  className="fc-node-action-btn fc-node-action-btn--drill"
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
            {canRecurse && childMod ? (
              <div className="fc-nested-viewport">
                <NestedSubCanvas
                  parentNodeId={`${parentNodeId}:${cn.id}`}
                  mod={childMod}
                  hydrated={hydrated}
                  bodyW={Math.max(120, cn.w - 18)}
                  bodyH={Math.max(64, cn.h - 42)}
                  depth={depth + 1}
                  maxDepth={maxDepth}
                  ancestors={nextAncestors}
                  selectedNestedModuleId={selectedNestedModuleId}
                  onSelectNestedModule={onSelectNestedModule}
                  onDrillDownModule={onDrillDownModule}
                />
              </div>
            ) : (
              <div className="truncate text-[11px] text-muted-foreground">
                {isCycleGuard
                  ? "循环引用保护（点击下钻）"
                  : cn.roleLabel ||
                    childMod?.plain ||
                    childRef?.plain ||
                    cn.body ||
                    (childMod ? `${childMod.stats.childCount} 子模块 · ${childMod.stats.ruleCount} 规则` : "")}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

const PORT_SIDES: ReadonlyArray<Exclude<CanvasPortSide, "auto">> = ["top", "right", "bottom", "left"]

export function FreeCanvasNodeCard({
  node,
  hydrated,
  selected,
  dimmed,
  pulsed,
  editable,
  expandOverride = "auto",
  maxInlineDepth = 2,
  rootAncestorIds,
  selectedNestedModuleId,
  onSelectNode,
  onSelectNestedModule,
  onDrillDownModule,
  onOpenMirrorItem,
  onOpenWikiDoc,
  onStartDragNode,
  onStartResizeNode,
  onStartConnectPort,
  onCompleteConnectPort,
  onToggleDisplayMode,
  onDeleteNode,
}: FreeCanvasNodeCardProps) {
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
  const tone = resolveModuleTone(mod, node)

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (editable) return
    if (node.nodeType === "module" && mod) {
      onDrillDownModule(mod.id)
    } else if (node.nodeType === "mirror_item" && mirrorRef) {
      onOpenMirrorItem(mirrorRef.id)
    } else if (node.nodeType === "wiki_document" && wikiDoc) {
      onOpenWikiDoc(wikiDoc.id)
    }
  }

  const classNames = [
    "fc-node",
    `fc-tone--${tone}`,
    isNested ? "fc-node--nested" : "",
    node.nodeType === "note" ? "fc-node--note" : "",
    isDangling ? "fc-node--dangling" : "",
    selected ? "fc-node--selected" : "",
    dimmed ? "fc-node--dimmed" : "",
    pulsed ? "fc-node--pulse" : "",
  ]
    .filter(Boolean)
    .join(" ")

  const renderHeaderTitle = () => {
    if (node.nodeType === "module" && mod) {
      const kindMeta = MODULE_KIND_META[mod.payload.moduleKind ?? "capability"]
      return (
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="fc-node-kind-pill">{kindMeta.label}</span>
            {node.roleLabel ? <span className="fc-node-role-pill">{node.roleLabel}</span> : null}
          </div>
          <div className="fc-node-title mt-1" title={mod.title}>
            {mod.title}
          </div>
        </div>
      )
    }
    if (node.nodeType === "mirror_item" && mirrorRef) {
      const catUi = getMirrorCategoryUi(mirrorRef.category as MirrorCategory)
      return (
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="fc-node-kind-pill">{catUi.label}</span>
            {node.roleLabel ? <span className="fc-node-role-pill">{node.roleLabel}</span> : null}
          </div>
          <div className="fc-node-title mt-1" title={mirrorRef.title}>
            {mirrorRef.title}
          </div>
        </div>
      )
    }
    if (node.nodeType === "wiki_document" && wikiDoc) {
      return (
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="fc-node-kind-pill">
              <BookOpenIcon className="mr-1 size-2.5" />
              Wiki
            </span>
          </div>
          <div className="fc-node-title mt-1" title={wikiDoc.title}>
            {wikiDoc.title}
          </div>
        </div>
      )
    }
    if (node.nodeType === "note") {
      return (
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <StickyNoteIcon className="size-3.5 shrink-0 opacity-75" />
            <span className="fc-node-title">{node.title || "画布便签"}</span>
          </div>
        </div>
      )
    }
    return (
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-destructive">
          <AlertTriangleIcon className="size-3.5 shrink-0" />
          <span className="text-xs font-semibold">引用已失效</span>
        </div>
        <div className="fc-node-title mt-1">{node.targetSlug || node.targetId || node.id}</div>
      </div>
    )
  }

  return (
    <div
      data-fc-node={node.id}
      data-fc-display-mode={effectiveDisplayMode}
      className={classNames}
      style={{ left: node.x, top: node.y, width: node.w, height: node.h }}
      onPointerDown={(e) => {
        e.stopPropagation()
        onSelectNode(node.id)
      }}
      onDoubleClick={handleDoubleClick}
    >
      {node.nodeType !== "note" ? <div className="fc-node-accent-bar" /> : null}

      <div
        className={`fc-node-head ${editable ? "fc-node-head--editable" : ""}`}
        onPointerDown={(e) => {
          if (editable && onStartDragNode) {
            onStartDragNode(e, node)
          }
        }}
      >
        {renderHeaderTitle()}
        <div className="flex shrink-0 items-center gap-0.5">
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
              {isNested ? <Minimize2Icon className="size-3.5" /> : <Maximize2Icon className="size-3.5" />}
            </button>
          ) : null}
          {node.nodeType === "module" && mod ? (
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
              <CornerDownRightIcon className="size-3.5" />
              {!isNested ? null : <span>下钻</span>}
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
              <ArrowUpRightIcon className="size-3.5" />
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
              <ArrowUpRightIcon className="size-3.5" />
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
              <Trash2Icon className="size-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      {isNested && mod ? (
        <div className="fc-nested-viewport">
          <NestedSubCanvas
            parentNodeId={node.id}
            mod={mod}
            hydrated={hydrated}
            bodyW={Math.max(160, node.w - 18)}
            bodyH={Math.max(88, node.h - 86)}
            depth={1}
            maxDepth={maxInlineDepth}
            ancestors={rootAncestorIds}
            selectedNestedModuleId={selectedNestedModuleId}
            onSelectNestedModule={onSelectNestedModule}
            onDrillDownModule={onDrillDownModule}
          />
        </div>
      ) : (
        <div className="fc-node-body">
          {node.nodeType === "module" && mod ? (
            <p className="line-clamp-2">{mod.plain || mod.payload.logic?.summary || mod.subtitle || "点击查看业务逻辑"}</p>
          ) : node.nodeType === "mirror_item" && mirrorRef ? (
            <p className="line-clamp-2">{mirrorRef.plain || mirrorRef.subtitle || `${mirrorRef.category}/${mirrorRef.slug}`}</p>
          ) : node.nodeType === "wiki_document" && wikiDoc ? (
            <p className="truncate font-mono text-[11px]">{wikiDoc.relative_path}</p>
          ) : node.nodeType === "note" ? (
            <p className="line-clamp-4 whitespace-pre-wrap">{node.body || "空白便签"}</p>
          ) : (
            <p className="text-[11px]">源实体不存在或已被删除，可在编辑态移除或重绑。</p>
          )}
        </div>
      )}

      {node.nodeType === "module" && mod ? (
        <div className="fc-node-foot">
          <span className="inline-flex items-center gap-1.5 truncate">
            {mod.stats.childCount > 0 ? (
              <span className="inline-flex items-center gap-0.5">
                <LayersIcon className="size-3" />
                {mod.stats.childCount} 子模块
              </span>
            ) : (
              <span>原子模块</span>
            )}
            {mod.stats.ruleCount > 0 ? <span>· {mod.stats.ruleCount} 规则</span> : null}
          </span>
          <span className="font-mono text-[10px] opacity-70">{isNested ? "嵌套" : "引用"}</span>
        </div>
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
              onPointerUp={(e) => {
                e.stopPropagation()
                onCompleteConnectPort?.(e, node, side)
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
