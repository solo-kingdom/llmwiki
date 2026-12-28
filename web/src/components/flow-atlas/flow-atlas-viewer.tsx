import * as React from "react"
import {
  ArrowLeftIcon,
  ArrowLeftRightIcon,
  ArrowUpRightIcon,
  CornerDownRightIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  FilterIcon,
  GitPullRequestArrowIcon,
  ImageIcon,
  LayersIcon,
  MapIcon,
  Maximize2Icon,
  Minimize2Icon,
  ScanIcon,
  SparklesIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react"
import { notify } from "@/components/blocks/notify"
import { Inline, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { computeWheelZoomFactor } from "@/lib/canvas-zoom"
import type {
  EntityStorageLocation,
  FlowAtlasConcept,
  FlowAtlasConfigEntry,
  FlowAtlasEdge,
  FlowAtlasLane,
  FlowAtlasNode,
  FlowAtlasService,
  FlowAtlasSpec,
  FlowStep,
  FlowStepUse,
  MirrorCategory,
  MirrorHydratedRefSummary,
} from "@/types"
import {
  DEFAULT_FLOW_CATEGORIES,
  bestLabelPos,
  buildSymbolMatcher,
  classifyStepUseOp,
  collectCustomEdgeMarkers,
  computeServiceRect,
  computeSpineRects,
  countLines,
  deriveMainlineNodeIds,
  deriveNodeQuickMap,
  effectiveEdgeColor,
  estTextWidth,
  fitTextToWidth,
  hasLaneDetail,
  parseInlineTokens,
  pickReadableFg,
  prettyJson,
  resolveEdgeMarkerId,
  resolveEdgePoints,
  roundedPolylinePath,
  sortContainersByDepth,
  sortLanesByNestingDepth,
  tokenizeWithSymbols,
  traceLineage,
  type LineageDirection,
  type Rect,
  type SymbolMatcher,
} from "./geometry"
import {
  exportFlowAtlasPng,
  exportFlowAtlasSvg,
  resolveNodeIconGlyph,
} from "./export-utils"
import { JsonConfigViewer } from "./json-config-viewer"

export interface FlowAtlasViewerProps {
  spec: FlowAtlasSpec
  resolvedItems?: Record<string, MirrorHydratedRefSummary> | undefined
  drillDownFlows?:
    | Record<string, { id: string; category?: MirrorCategory; slug: string; title: string; subtitle: string }>
    | undefined
  initialFocusNodeId?: string | null | undefined
  compact?: boolean | undefined
  editable?: boolean | undefined
  onNodeMove?: ((nodeId: string, x: number, y: number) => void) | undefined
  onOpenMirrorItem?: ((itemId: string) => void) | undefined
  onDrillDownFlow?: ((flowId: string) => void) | undefined
}

type NodeModalTab = "detail" | "entities" | "configs" | "enums"

type SelectionTarget =
  | { type: "node"; id: string; tab?: NodeModalTab }
  | { type: "lane"; id: string; tab?: NodeModalTab }
  | { type: "edge"; id: string }
  | { type: "service"; id: string }
  | { type: "concept"; id: string }

const KIND_LABELS = {
  entity: "核心实体",
  config: "配置 / 词表",
  process: "处理逻辑",
  hub: "共享枢纽",
  edge: "连线转换",
  service: "服务边界",
  lane: "阶段详情",
} as const

function kindLabel(key: string): string {
  return (KIND_LABELS as Record<string, string>)[key] ?? key
}

function cssVars(vars: Record<string, string | undefined>): React.CSSProperties | undefined {
  const out: Record<string, string> = {}
  let hasAny = false
  for (const [k, v] of Object.entries(vars)) {
    if (v) {
      out[k] = v
      hasAny = true
    }
  }
  return hasAny ? (out as React.CSSProperties) : undefined
}

function LinkedText({
  text,
  matcher,
  onSelectConcept,
  inCode = false,
}: {
  text: string
  matcher: SymbolMatcher
  onSelectConcept: (conceptId: string) => void
  inCode?: boolean | undefined
}) {
  const segments = React.useMemo(() => tokenizeWithSymbols(text, matcher), [text, matcher])
  const linkClass = inCode ? "fa-code-sym-link" : "fa-symbol-link"
  return (
    <>
      {segments.map((seg, idx) =>
        seg.conceptId ? (
          <button
            key={idx}
            type="button"
            className={linkClass}
            onClick={() => onSelectConcept(seg.conceptId!)}
          >
            {seg.text}
          </button>
        ) : (
          <React.Fragment key={idx}>{seg.text}</React.Fragment>
        ),
      )}
    </>
  )
}

function InlineRichText({
  text,
  matcher,
  onSelectConcept,
}: {
  text: string
  matcher?: SymbolMatcher | undefined
  onSelectConcept?: ((conceptId: string) => void) | undefined
}) {
  const tokens = React.useMemo(() => parseInlineTokens(text), [text])
  const renderPart = (val: string, inCode = false) =>
    matcher && onSelectConcept ? (
      <LinkedText text={val} matcher={matcher} onSelectConcept={onSelectConcept} inCode={inCode} />
    ) : (
      val
    )
  return (
    <>
      {tokens.map((tok, idx) => {
        if (tok.type === "br") return <br key={idx} />
        if (tok.type === "code") {
          return (
            <code key={idx} className="fa-inline-code">
              {renderPart(tok.value, false)}
            </code>
          )
        }
        if (tok.type === "bold") return <strong key={idx}>{renderPart(tok.value, false)}</strong>
        return <React.Fragment key={idx}>{renderPart(tok.value, false)}</React.Fragment>
      })}
    </>
  )
}

function EnumTable({
  values,
  ariaLabel,
}: {
  values: string[][]
  ariaLabel: string
}) {
  return (
    <div className="fa-table-wrap">
      <div className="fa-table" role="table" aria-label={ariaLabel}>
        <div className="fa-table-head" role="rowgroup">
          <div className="fa-table-row" role="row">
            <span className="fa-table-th" role="columnheader">取值</span>
            <span className="fa-table-th" role="columnheader">名称</span>
            <span className="fa-table-th" role="columnheader">说明</span>
          </div>
        </div>
        <div className="fa-table-body" role="rowgroup">
          {values.map((row, idx) => (
            <div key={idx} className="fa-table-row" role="row">
              <span className="fa-table-td" role="cell">
                <code className="fa-enum-val">{row[0]}</code>
              </span>
              <span className="fa-table-td" role="cell">{row[1]}</span>
              <span className="fa-table-td" role="cell">{row[2]}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function EntityStorageTable({
  storage,
  fallbackSource,
}: {
  storage?: EntityStorageLocation[] | undefined
  fallbackSource?: string | undefined
}) {
  if (!storage || storage.length === 0) {
    if (!fallbackSource) return null
    return (
      <div className="fa-storage-single">
        <code>{fallbackSource}</code>
      </div>
    )
  }
  return (
    <div className="fa-storage-table" role="table" aria-label="实体保存位置">
      {storage.map((st, idx) => (
        <div key={idx} className="fa-storage-row" role="row">
          {st.layer ? <span className="fa-storage-layer">{st.layer}</span> : null}
          <code className="fa-storage-loc">{st.location}</code>
          {st.pk ? <span className="fa-storage-pk">PK: {st.pk}</span> : null}
          {st.sync ? <span className="fa-storage-sync">{st.sync}</span> : null}
        </div>
      ))}
    </div>
  )
}

function EntityFieldsTable({
  fields,
  ariaLabel,
  matcher,
  onSelectConcept,
}: {
  fields: string[][]
  ariaLabel: string
  matcher?: SymbolMatcher | undefined
  onSelectConcept?: ((conceptId: string) => void) | undefined
}) {
  if (!fields.length) return null
  const renderCell = (raw: string) =>
    matcher && onSelectConcept ? (
      <LinkedText text={raw} matcher={matcher} onSelectConcept={onSelectConcept} />
    ) : (
      raw
    )
  return (
    <div className="fa-fields-table" role="table" aria-label={ariaLabel}>
      <div className="fa-fields-head" role="row">
        <span role="columnheader">字段</span>
        <span role="columnheader">类型</span>
        <span role="columnheader">说明</span>
      </div>
      {fields.map((row, idx) => (
        <div key={idx} className="fa-fields-row" role="row">
          <span role="cell"><code>{renderCell(row[0] ?? "")}</code></span>
          <span role="cell"><code className="fa-field-type">{renderCell(row[1] ?? "")}</code></span>
          <span role="cell">{renderCell(row[2] ?? "-")}</span>
        </div>
      ))}
    </div>
  )
}

function FoldableConfigCard({
  entry,
  defaultOpen = false,
  onOpenMirrorItem,
}: {
  entry: FlowAtlasConfigEntry
  defaultOpen?: boolean | undefined
  onOpenMirrorItem?: ((itemId: string) => void) | undefined
}) {
  const subtitleParts = [
    entry.source ? `来源：${entry.source}` : "",
    entry.verifiedAt ? `核实：${entry.verifiedAt}` : "",
  ].filter(Boolean)

  return (
    <div className="fa-cfg-card-wrap">
      {entry.refItemId && onOpenMirrorItem ? (
        <div className="fa-cfg-asset-bar">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onOpenMirrorItem(entry.refItemId!)}
          >
            <ArrowUpRightIcon />
            <span>打开配置蓝图资产</span>
          </Button>
        </div>
      ) : null}
      <JsonConfigViewer
        title={entry.title}
        subtitle={subtitleParts.join(" · ") || undefined}
        note={entry.note}
        content={entry.content || "(空)"}
        defaultOpen={defaultOpen}
      />
    </div>
  )
}

function FlowStepsBlock({
  title = "处理步骤",
  steps,
  pseudocode,
  matcher,
  configsMap,
  conceptMap,
  nodeMap,
  onSelectConcept,
  onSelectUse,
  onSelectNode,
}: {
  title?: string | undefined
  steps?: FlowStep[] | undefined
  pseudocode?: string | undefined
  matcher: SymbolMatcher
  configsMap?: Record<string, FlowAtlasConfigEntry> | undefined
  conceptMap?: Map<string, FlowAtlasSpec["concepts"][number]> | undefined
  nodeMap?: Map<string, FlowAtlasNode> | undefined
  onSelectConcept: (conceptId: string) => void
  onSelectUse?: ((use: FlowStepUse) => void) | undefined
  onSelectNode?: ((nodeId: string) => void) | undefined
}) {
  const [view, setView] = React.useState<"steps" | "pseudo">("steps")
  const [openSamples, setOpenSamples] = React.useState<Record<number, boolean>>({})
  const hasSteps = Boolean(steps && steps.length > 0)
  const hasPseudo = Boolean(pseudocode && pseudocode.trim())
  const normalizedSteps = React.useMemo(() => {
    const list = steps ?? []
    const out: Array<{
      step: Exclude<FlowStep, string>
      depth: number
      nextDepth: number
      prefix: string
    }> = []
    let seq = 0
    for (let idx = 0; idx < list.length; idx += 1) {
      const rawStep = list[idx]!
      const step = typeof rawStep === "string" ? { text: rawStep, depth: 0 } : rawStep
      const depth = Math.min(3, Math.max(0, step.depth ?? 0))
      const nextRaw = list[idx + 1]
      const nextDepth = nextRaw
        ? typeof nextRaw === "string"
          ? 0
          : Math.min(3, Math.max(0, nextRaw.depth ?? 0))
        : -1
      if (depth === 0) seq += 1
      out.push({ step, depth, nextDepth, prefix: depth === 0 ? `${seq}.` : "└" })
    }
    return out
  }, [steps])
  if (!hasSteps && !hasPseudo) return null

  const activeView = hasSteps ? view : "pseudo"

  return (
    <div className="fa-sec">
      <div className="fa-flow-head">
        <span className="fa-sec-label">{title}</span>
        {hasSteps && hasPseudo ? (
          <div className="fa-flow-switch" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeView === "steps"}
              className={`fa-flow-sw-btn ${activeView === "steps" ? "fa-flow-sw-btn-active" : ""}`}
              onClick={() => setView("steps")}
            >
              文本流程
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeView === "pseudo"}
              className={`fa-flow-sw-btn ${activeView === "pseudo" ? "fa-flow-sw-btn-active" : ""}`}
              onClick={() => setView("pseudo")}
            >
              伪代码
            </button>
          </div>
        ) : null}
      </div>

      {activeView === "pseudo" && hasPseudo ? (
        <pre className="fa-code-block">
          <LinkedText text={pseudocode!} matcher={matcher} onSelectConcept={onSelectConcept} inCode />
        </pre>
      ) : (
        <div className="fa-step-list">
          {normalizedSteps.map(({ step, depth, nextDepth, prefix }, idx) => {
            const depthClass =
              depth === 1 ? "fa-step-d1" : depth === 2 ? "fa-step-d2" : depth === 3 ? "fa-step-d3" : ""
            const sampleOpen = Boolean(openSamples[idx])
            return (
              <React.Fragment key={idx}>
                <div className={`fa-step-row ${depthClass}`}>
                  <div className="fa-step-top">
                    <div className="fa-step-main">
                      <span className="fa-step-prefix">{prefix}</span>
                      {step.tag ? <Badge variant="secondary">{step.tag}</Badge> : null}{" "}
                      <LinkedText text={step.text} matcher={matcher} onSelectConcept={onSelectConcept} />
                    </div>
                    <div className="fa-step-actions">
                      {step.sample ? (
                        <Button
                          type="button"
                          size="sm"
                          variant={sampleOpen ? "secondary" : "outline"}
                          onClick={() => setOpenSamples((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                        >
                          {sampleOpen ? "收起样例" : "数据样例"}
                        </Button>
                      ) : null}
                      {step.nodeRef && nodeMap?.has(step.nodeRef) && onSelectNode ? (
                        <button
                          type="button"
                          className="fa-step-node-btn"
                          onClick={() => onSelectNode(step.nodeRef!)}
                          title="打开该步骤对应的画布节点详情"
                        >
                          节点 {nodeMap.get(step.nodeRef)!.entity} →
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {step.uses && step.uses.length > 0 ? (
                    <div className="fa-uses-list">
                      {step.uses.map((u, uIdx) => {
                        const tone = classifyStepUseOp(u.op)
                        const label =
                          u.kind === "config"
                            ? configsMap?.[u.ref]?.title ?? u.ref
                            : conceptMap?.get(u.ref)?.name ?? u.ref
                        return (
                          <div key={uIdx} className="fa-use-item">
                            <button
                              type="button"
                              className={`fa-use-chip fa-use-op-${tone}`}
                              onClick={() => {
                                if (onSelectUse) onSelectUse(u)
                                else if (u.kind !== "config" && conceptMap?.has(u.ref)) onSelectConcept(u.ref)
                              }}
                            >
                              {u.op ? <span className="fa-use-op">{u.op}</span> : null}
                              <span className="fa-use-kind">
                                {u.kind === "entity" ? "实体" : u.kind === "config" ? "配置" : "枚举"}
                              </span>
                              <span className="fa-use-ref">{label}</span>
                            </button>
                            {u.note ? <span className="fa-use-note">{u.note}</span> : null}
                          </div>
                        )
                      })}
                    </div>
                  ) : null}
                  {step.sample && sampleOpen ? (
                    <div className="fa-sample-box">
                      {step.sample.title ? (
                        <div className="text-xs font-semibold text-muted-foreground">{step.sample.title}</div>
                      ) : null}
                      {step.sample.blocks.map((blk, bIdx) => (
                        <div key={bIdx} className="fa-fold-card">
                          <div className="fa-fold-head fa-fold-head-open">
                            <span>{blk.label}</span>
                            {blk.badge ? <Badge variant="outline">{blk.badge}</Badge> : null}
                          </div>
                          <div className="fa-fold-body">
                            <pre className="fa-code-block">
                              <LinkedText
                                text={prettyJson(blk.code)}
                                matcher={matcher}
                                onSelectConcept={onSelectConcept}
                                inCode
                              />
                            </pre>
                            {blk.note ? (
                              <div className="text-xs text-muted-foreground">
                                <LinkedText text={blk.note} matcher={matcher} onSelectConcept={onSelectConcept} />
                              </div>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
                {depth === 0 && nextDepth === 0 ? <div className="fa-step-arrow">↓</div> : null}
              </React.Fragment>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function FlowAtlasViewer({
  spec,
  resolvedItems = {},
  drillDownFlows = {},
  initialFocusNodeId,
  compact = false,
  editable = false,
  onNodeMove,
  onOpenMirrorItem,
  onDrillDownFlow,
}: FlowAtlasViewerProps) {
  const shellRef = React.useRef<HTMLDivElement | null>(null)
  const viewportRef = React.useRef<HTMLDivElement | null>(null)
  const svgRef = React.useRef<SVGSVGElement | null>(null)
  const searchInputRef = React.useRef<HTMLInputElement | null>(null)
  const topHudRef = React.useRef<HTMLDivElement | null>(null)
  const bottomHudRef = React.useRef<HTMLDivElement | null>(null)
  const logicBodyRef = React.useRef<HTMLDivElement | null>(null)
  const detailDialogRef = React.useRef<HTMLDivElement | null>(null)

  const [scale, setScale] = React.useState(0.85)
  const [tx, setTx] = React.useState(24)
  const [ty, setTy] = React.useState(68)
  const [viewportSize, setViewportSize] = React.useState({ w: 960, h: 560 })
  const viewRef = React.useRef({ scale: 0.85, tx: 24, ty: 68 })
  React.useEffect(() => {
    viewRef.current = { scale, tx, ty }
  }, [scale, tx, ty])

  const [dragging, setDragging] = React.useState(false)
  const dragStartRef = React.useRef<{ x: number; y: number; tx: number; ty: number } | null>(null)
  const dragMovedRef = React.useRef(false)
  const dragResetTimerRef = React.useRef<number | null>(null)
  const [nodeDrag, setNodeDrag] = React.useState<{
    nodeId: string
    startClientX: number
    startClientY: number
    origX: number
    origY: number
    curX: number
    curY: number
    moved: boolean
  } | null>(null)
  const nodeDragRef = React.useRef(nodeDrag)
  React.useEffect(() => {
    nodeDragRef.current = nodeDrag
  }, [nodeDrag])
  const minimapDragRef = React.useRef(false)

  const [showServices, setShowServices] = React.useState(true)
  const [showFeedbackEdges, setShowFeedbackEdges] = React.useState(false)
  const [hoveredNodeId, setHoveredNodeId] = React.useState<string | null>(null)
  const [showQuickIcons, setShowQuickIcons] = React.useState(false)
  const [mainlineOnly, setMainlineOnly] = React.useState(false)
  const [fullscreen, setFullscreen] = React.useState(false)
  const [minimapOpen, setMinimapOpen] = React.useState(false)
  const [exportingPng, setExportingPng] = React.useState(false)

  const isArchDiagram = spec.meta?.diagramType === "architecture"

  const [activeCat, setActiveCat] = React.useState<string>("all")
  const [searchQuery, setSearchQuery] = React.useState("")
  const [searchOpen, setSearchOpen] = React.useState(false)
  const [highlightedNodeIds, setHighlightedNodeIds] = React.useState<Set<string> | null>(null)
  const [activeConceptId, setActiveConceptId] = React.useState<string | null>(null)
  const [lineageState, setLineageState] = React.useState<{
    nodeId: string
    direction: LineageDirection
  } | null>(null)
  const [collapsedLanes, setCollapsedLanes] = React.useState<ReadonlySet<string>>(() => new Set())
  const [collapsedContainers, setCollapsedContainers] = React.useState<ReadonlySet<string>>(() => new Set())

  const [miniTarget, setMiniTarget] = React.useState<SelectionTarget | null>(null)
  const [modalStack, setModalStack] = React.useState<SelectionTarget[]>([])
  const [logicOpen, setLogicOpen] = React.useState(false)
  const [logicTabId, setLogicTabId] = React.useState<string>("")

  const focusedNodeId = React.useMemo(() => {
    if (highlightedNodeIds !== null) return null
    if (hoveredNodeId) return hoveredNodeId
    if (miniTarget?.type === "node") return miniTarget.id
    return null
  }, [highlightedNodeIds, hoveredNodeId, miniTarget])

  const focusedPeerIds = React.useMemo(() => {
    if (!focusedNodeId) return null
    const peers = new Set<string>([focusedNodeId])
    for (const e of spec.edges ?? []) {
      if (e.from === focusedNodeId) peers.add(e.to)
      else if (e.to === focusedNodeId) peers.add(e.from)
    }
    return peers
  }, [focusedNodeId, spec.edges])

  const canvasW = spec.meta?.width || 1680
  const canvasH = spec.meta?.height || 720

  React.useEffect(() => {
    const el = viewportRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const sync = () => {
      setViewportSize({
        w: Math.max(1, el.clientWidth || 960),
        h: Math.max(1, el.clientHeight || 560),
      })
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const laneMap = React.useMemo(
    () => new Map((spec.lanes ?? []).map((l) => [l.id, l])),
    [spec.lanes],
  )
  const rawNodeMap = React.useMemo(
    () => new Map((spec.nodes ?? []).map((n) => [n.id, n])),
    [spec.nodes],
  )
  const displayNodes = React.useMemo(() => {
    const nodes = spec.nodes ?? []
    if (!nodeDrag) return nodes
    return nodes.map((n) =>
      n.id === nodeDrag.nodeId ? { ...n, x: nodeDrag.curX, y: nodeDrag.curY } : n,
    )
  }, [spec.nodes, nodeDrag])
  const nodeMap = React.useMemo(
    () => new Map(displayNodes.map((n) => [n.id, n])),
    [displayNodes],
  )
  const edgeMap = React.useMemo(
    () => new Map((spec.edges ?? []).map((e) => [e.id, e])),
    [spec.edges],
  )
  const serviceMap = React.useMemo(
    () => new Map((spec.services ?? []).map((s) => [s.id, s])),
    [spec.services],
  )
  const conceptMap = React.useMemo(
    () => new Map((spec.concepts ?? []).map((c) => [c.id, c])),
    [spec.concepts],
  )
  const configsMap = React.useMemo(() => spec.configs ?? {}, [spec.configs])
  const catConfig = React.useMemo(
    () => spec.categories ?? DEFAULT_FLOW_CATEGORIES,
    [spec.categories],
  )
  const symbolMatcher = React.useMemo(
    () => buildSymbolMatcher(spec.concepts ?? []),
    [spec.concepts],
  )
  const nodeQuickMap = React.useMemo(() => deriveNodeQuickMap(spec), [spec])
  const mainlineNodeIds = React.useMemo(() => deriveMainlineNodeIds(spec), [spec])
  const orderedLanes = React.useMemo(
    () => sortLanesByNestingDepth(spec.lanes ?? []),
    [spec.lanes],
  )
  const focusableLanes = React.useMemo(() => {
    const all = spec.lanes ?? []
    if (!isArchDiagram) return all
    const topLevel = all.filter((l) => !l.parent?.trim())
    return topLevel.length > 0 ? topLevel : all
  }, [spec.lanes, isArchDiagram])
  const hasFeedbackEdges = React.useMemo(
    () =>
      (spec.edges ?? []).some(
        (e) => e.edgeKind === "feedback" || (isArchDiagram && e.edgeKind === "control" && Boolean(e.dashed)),
      ),
    [spec.edges, isArchDiagram],
  )
  const hasNonMainlineNodes = React.useMemo(
    () => (spec.nodes ?? []).some((n) => !mainlineNodeIds.has(n.id)),
    [spec.nodes, mainlineNodeIds],
  )
  const nodeNeighbors = React.useMemo(() => {
    const incoming = new Map<string, string[]>()
    const outgoing = new Map<string, string[]>()
    const incomingEdges = new Map<string, FlowAtlasEdge[]>()
    const outgoingEdges = new Map<string, FlowAtlasEdge[]>()
    for (const e of spec.edges ?? []) {
      const inc = incoming.get(e.to) ?? []
      if (!inc.includes(e.from)) inc.push(e.from)
      incoming.set(e.to, inc)
      const out = outgoing.get(e.from) ?? []
      if (!out.includes(e.to)) out.push(e.to)
      outgoing.set(e.from, out)
      const incE = incomingEdges.get(e.to) ?? []
      incE.push(e)
      incomingEdges.set(e.to, incE)
      const outE = outgoingEdges.get(e.from) ?? []
      outE.push(e)
      outgoingEdges.set(e.from, outE)
    }
    return { incoming, outgoing, incomingEdges, outgoingEdges }
  }, [spec.edges])
  const nodeServicesMap = React.useMemo(() => {
    const map = new Map<string, FlowAtlasService[]>()
    for (const svc of spec.services ?? []) {
      for (const nid of svc.nodes ?? []) {
        const list = map.get(nid) ?? []
        if (!list.includes(svc)) list.push(svc)
        map.set(nid, list)
      }
    }
    return map
  }, [spec.services])
  const spineRects = React.useMemo(
    () => computeSpineRects(spec.spine, spec.lanes ?? []),
    [spec.spine, spec.lanes],
  )

  const conceptCounts = React.useMemo(() => {
    const counts: Record<string, number> = { all: (spec.concepts ?? []).length }
    for (const c of spec.concepts ?? []) {
      counts[c.cat] = (counts[c.cat] ?? 0) + 1
    }
    return counts
  }, [spec.concepts])

  const filteredConcepts = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return (spec.concepts ?? []).filter((c) => {
      if (activeCat !== "all" && c.cat !== activeCat) return false
      if (!q) return true
      return (
        c.name.toLowerCase().includes(q) ||
        (c.plain ?? "").toLowerCase().includes(q) ||
        (c.alias ?? "").toLowerCase().includes(q) ||
        c.desc.toLowerCase().includes(q)
      )
    })
  }, [spec.concepts, activeCat, searchQuery])

  const unifiedSearch = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) {
      return {
        hasQuery: false,
        nodes: [] as FlowAtlasNode[],
        services: [] as FlowAtlasSpec["services"],
        edges: [] as FlowAtlasSpec["edges"],
        lanes: [] as FlowAtlasSpec["lanes"],
        concepts: filteredConcepts,
        total: filteredConcepts.length,
      }
    }
    const matchedNodes = (spec.nodes ?? []).filter(
      (n) =>
        n.entity.toLowerCase().includes(q) ||
        n.name.toLowerCase().includes(q) ||
        n.id.toLowerCase().includes(q) ||
        (n.subtitle ?? "").toLowerCase().includes(q) ||
        (n.plain ?? "").toLowerCase().includes(q) ||
        (n.source ?? "").toLowerCase().includes(q),
    )
    const matchedServices = (spec.services ?? []).filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        (s.tag ?? "").toLowerCase().includes(q) ||
        (s.repo ?? "").toLowerCase().includes(q) ||
        (s.desc ?? "").toLowerCase().includes(q),
    )
    const matchedEdges = (spec.edges ?? []).filter(
      (e) =>
        (e.label ?? "").toLowerCase().includes(q) ||
        (e.name ?? "").toLowerCase().includes(q) ||
        (e.plain ?? "").toLowerCase().includes(q) ||
        (e.desc ?? "").toLowerCase().includes(q) ||
        e.id.toLowerCase().includes(q) ||
        e.from.toLowerCase().includes(q) ||
        e.to.toLowerCase().includes(q),
    )
    const matchedLanes = (spec.lanes ?? []).filter(
      (l) =>
        l.label.toLowerCase().includes(q) ||
        (l.shortLabel ?? "").toLowerCase().includes(q) ||
        (l.stageCode ?? "").toLowerCase().includes(q) ||
        (l.subtitle ?? "").toLowerCase().includes(q) ||
        (l.plain ?? "").toLowerCase().includes(q) ||
        (l.inputs ?? "").toLowerCase().includes(q) ||
        (l.outputs ?? "").toLowerCase().includes(q) ||
        l.id.toLowerCase().includes(q),
    )
    const concepts = filteredConcepts
    return {
      hasQuery: true,
      nodes: matchedNodes.slice(0, 15),
      services: matchedServices.slice(0, 10),
      edges: matchedEdges.slice(0, 10),
      lanes: matchedLanes.slice(0, 10),
      concepts: concepts.slice(0, 20),
      total:
        matchedNodes.length +
        matchedServices.length +
        matchedEdges.length +
        matchedLanes.length +
        concepts.length,
    }
  }, [searchQuery, spec.nodes, spec.services, spec.edges, spec.lanes, filteredConcepts])

  const activeLineage = React.useMemo(() => {
    if (!lineageState || !rawNodeMap.has(lineageState.nodeId)) return null
    return traceLineage(spec.edges ?? [], lineageState.nodeId, lineageState.direction)
  }, [lineageState, spec.edges, rawNodeMap])

  const effectiveHighlightedNodes = React.useMemo(() => {
    if (activeLineage) return activeLineage.nodeIds
    return highlightedNodeIds
  }, [activeLineage, highlightedNodeIds])

  const customEdgeMarkers = React.useMemo(
    () => collectCustomEdgeMarkers(spec.edges ?? []),
    [spec.edges],
  )

  const worldBounds = React.useMemo<Rect>(() => {
    const rects: Rect[] = [
      ...spineRects.map((s) => s.rect),
      ...(spec.lanes ?? []).map((l) => ({ x: l.x, y: l.y, w: l.w, h: l.h })),
      ...displayNodes.map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h })),
    ]
    if (rects.length === 0) {
      return { x: 0, y: 0, w: canvasW, h: canvasH }
    }
    const minX = Math.min(...rects.map((r) => r.x))
    const minY = Math.min(...rects.map((r) => r.y))
    const maxX = Math.max(...rects.map((r) => r.x + r.w))
    const maxY = Math.max(...rects.map((r) => r.y + r.h))
    return { x: minX, y: minY, w: Math.max(120, maxX - minX), h: Math.max(120, maxY - minY) }
  }, [spineRects, spec.lanes, displayNodes, canvasW, canvasH])

  const fitRect = React.useCallback((rect: Rect, padSide = 26) => {
    const el = viewportRef.current
    if (!el) return
    const vw = el.clientWidth || 960
    const vh = el.clientHeight || 560
    const padTop = Math.max(64, (topHudRef.current?.offsetHeight ?? 44) + 22)
    const padBot = Math.max(54, (bottomHudRef.current?.offsetHeight ?? 38) + 20)
    const aw = Math.max(200, vw - padSide * 2)
    const ah = Math.max(160, vh - padTop - padBot)
    const sx = aw / Math.max(1, rect.w)
    const sy = ah / Math.max(1, rect.h)
    const nextScale = Math.max(0.22, Math.min(1.45, Math.min(sx, sy)))
    const nextTx = padSide + (aw - rect.w * nextScale) / 2 - rect.x * nextScale
    const nextTy = padTop + (ah - rect.h * nextScale) / 2 - rect.y * nextScale
    setScale(nextScale)
    setTx(nextTx)
    setTy(nextTy)
  }, [])

  const fitToViewport = React.useCallback(() => {
    const rects: Rect[] = [
      ...spineRects.map((s) => s.rect),
      ...(spec.lanes ?? []).map((l) => ({ x: l.x, y: l.y, w: l.w, h: l.h })),
      ...(spec.nodes ?? []).map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h })),
    ]
    if (rects.length === 0) {
      fitRect({ x: 0, y: 0, w: canvasW, h: canvasH })
      return
    }
    const minX = Math.min(...rects.map((r) => r.x))
    const minY = Math.min(...rects.map((r) => r.y))
    const maxX = Math.max(...rects.map((r) => r.x + r.w))
    const maxY = Math.max(...rects.map((r) => r.y + r.h))
    fitRect({ x: minX, y: minY, w: maxX - minX, h: maxY - minY })
  }, [fitRect, spineRects, spec.lanes, spec.nodes, canvasW, canvasH])

  const focusLane = React.useCallback(
    (laneId: string) => {
      const lane = laneMap.get(laneId)
      if (!lane) return
      const topSpine = spineRects.find((s) => s.lane === laneId)
      const minY = topSpine ? Math.min(topSpine.rect.y, lane.y) : lane.y
      const maxY = lane.y + lane.h
      fitRect({ x: lane.x - 10, y: minY - 6, w: lane.w + 20, h: maxY - minY + 14 })
    },
    [laneMap, spineRects, fitRect],
  )

  // Initial fit on spec / focus node change
  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      if (initialFocusNodeId && nodeMap.has(initialFocusNodeId)) {
        const n = nodeMap.get(initialFocusNodeId)!
        setHighlightedNodeIds(new Set([n.id]))
        setMiniTarget({ type: "node", id: n.id })
        fitRect({ x: n.x - 120, y: n.y - 80, w: n.w + 240, h: n.h + 160 })
      } else {
        fitToViewport()
      }
    }, 30)
    return () => window.clearTimeout(timer)
  }, [spec, initialFocusNodeId, nodeMap, fitRect, fitToViewport])

  // Re-fit smoothly after entering/exiting fullscreen
  React.useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      fitToViewport()
    })
    return () => window.cancelAnimationFrame(raf)
  }, [fullscreen, fitToViewport])

  // Non-passive native wheel zoom (prevents outer scroll and console passive warning)
  React.useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement | null)?.closest("[data-fa-hud='1']")) return
      e.preventDefault()
      const factor = computeWheelZoomFactor(e)
      if (factor === 1) return
      const rect = el.getBoundingClientRect()
      const cx = e.clientX - rect.left
      const cy = e.clientY - rect.top
      const cur = viewRef.current
      const nextScale = Math.max(0.18, Math.min(2.6, cur.scale * factor))
      if (nextScale === cur.scale) return
      const ratio = nextScale / cur.scale
      const nextTx = cx - (cx - cur.tx) * ratio
      const nextTy = cy - (cy - cur.ty) * ratio
      viewRef.current = { scale: nextScale, tx: nextTx, ty: nextTy }
      setScale(nextScale)
      setTx(nextTx)
      setTy(nextTy)
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [])

  const zoomAtCenter = React.useCallback((factor: number) => {
    const el = viewportRef.current
    const cur = viewRef.current
    const cx = (el?.clientWidth ?? 960) / 2
    const cy = (el?.clientHeight ?? 560) / 2
    const nextScale = Math.max(0.18, Math.min(2.6, cur.scale * factor))
    const ratio = nextScale / cur.scale
    setTx(cx - (cx - cur.tx) * ratio)
    setTy(cy - (cy - cur.ty) * ratio)
    setScale(nextScale)
  }, [])

  const currentModal = modalStack.length > 0 ? modalStack[modalStack.length - 1]! : null

  // Keyboard shortcuts (+/-/0 zoom/fit, / focus search, Esc layered clear)
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (currentModal !== null || logicOpen) return
      const target = e.target as HTMLElement | null
      const inEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable)

      if (e.key === "Escape") {
        if (searchOpen) {
          setSearchOpen(false)
          searchInputRef.current?.blur()
        } else if (lineageState !== null) {
          setLineageState(null)
        } else if (highlightedNodeIds !== null || activeConceptId !== null) {
          setHighlightedNodeIds(null)
          setActiveConceptId(null)
        } else if (miniTarget !== null) {
          setMiniTarget(null)
        } else if (fullscreen) {
          setFullscreen(false)
        }
        return
      }

      if (inEditable || e.metaKey || e.ctrlKey || e.altKey) return

      if (e.key === "+" || e.key === "=") {
        e.preventDefault()
        zoomAtCenter(1.16)
      } else if (e.key === "-") {
        e.preventDefault()
        zoomAtCenter(1 / 1.16)
      } else if (e.key === "0") {
        e.preventDefault()
        fitToViewport()
      } else if (e.key === "/") {
        e.preventDefault()
        setSearchOpen(true)
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [
    currentModal,
    logicOpen,
    searchOpen,
    lineageState,
    highlightedNodeIds,
    activeConceptId,
    miniTarget,
    fullscreen,
    zoomAtCenter,
    fitToViewport,
  ])

  // Reset modal scroll when navigating within detail stack
  React.useEffect(() => {
    const root = detailDialogRef.current
    if (!root) return
    root.querySelectorAll<HTMLElement>("[data-fa-scroll='1']").forEach((el) => {
      el.scrollTop = 0
    })
  }, [currentModal])

  const effectiveLogicTabId =
    logicTabId && spec.logicExplainers?.some((e) => e.id === logicTabId)
      ? logicTabId
      : (spec.logicExplainers?.[0]?.id ?? "")

  React.useEffect(() => {
    if (logicBodyRef.current) logicBodyRef.current.scrollTop = 0
  }, [effectiveLogicTabId, logicOpen])

  const cancelPendingDragReset = React.useCallback(() => {
    if (dragResetTimerRef.current !== null) {
      window.clearTimeout(dragResetTimerRef.current)
      dragResetTimerRef.current = null
    }
  }, [])

  const resetDragMovedSoon = React.useCallback(() => {
    cancelPendingDragReset()
    if (!dragMovedRef.current) return
    // Suppress only the click dispatched synchronously right after pointerup; reset on next turn
    // so subsequent clicks that bypass viewport pointerdown (e.g. stopPropagation controls) still fire.
    dragResetTimerRef.current = window.setTimeout(() => {
      dragMovedRef.current = false
      dragResetTimerRef.current = null
    }, 0)
  }, [cancelPendingDragReset])

  React.useEffect(() => cancelPendingDragReset, [cancelPendingDragReset])

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    cancelPendingDragReset()
    if ((e.target as HTMLElement).closest("[data-fa-hud='1']")) {
      dragMovedRef.current = false
      return
    }
    if (nodeDragRef.current) return
    setDragging(true)
    dragMovedRef.current = false
    dragStartRef.current = { x: e.clientX, y: e.clientY, tx, ty }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const activeNodeDrag = nodeDragRef.current
    if (activeNodeDrag) {
      const dx = (e.clientX - activeNodeDrag.startClientX) / viewRef.current.scale
      const dy = (e.clientY - activeNodeDrag.startClientY) / viewRef.current.scale
      const moved = activeNodeDrag.moved || Math.abs(e.clientX - activeNodeDrag.startClientX) > 3 || Math.abs(e.clientY - activeNodeDrag.startClientY) > 3
      if (moved) dragMovedRef.current = true
      const curX = Math.round((activeNodeDrag.origX + dx) / 12) * 12
      const curY = Math.round((activeNodeDrag.origY + dy) / 12) * 12
      const nextDrag = { ...activeNodeDrag, curX, curY, moved }
      nodeDragRef.current = nextDrag
      setNodeDrag(nextDrag)
      return
    }
    if (!dragging || !dragStartRef.current) return
    const dx = e.clientX - dragStartRef.current.x
    const dy = e.clientY - dragStartRef.current.y
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragMovedRef.current = true
    setTx(dragStartRef.current.tx + dx)
    setTy(dragStartRef.current.ty + dy)
  }

  const handlePointerUp = React.useCallback(() => {
    const activeNodeDrag = nodeDragRef.current
    if (activeNodeDrag) {
      nodeDragRef.current = null
      setNodeDrag(null)
      if (
        activeNodeDrag.moved &&
        (activeNodeDrag.curX !== activeNodeDrag.origX || activeNodeDrag.curY !== activeNodeDrag.origY)
      ) {
        onNodeMove?.(activeNodeDrag.nodeId, activeNodeDrag.curX, activeNodeDrag.curY)
      }
      resetDragMovedSoon()
      return
    }
    setDragging(false)
    dragStartRef.current = null
    resetDragMovedSoon()
  }, [onNodeMove, resetDragMovedSoon])

  // Guarantee drag state cleans up even if pointer is released outside viewport or window blurs
  React.useEffect(() => {
    if (!dragging && !nodeDrag) return
    const onGlobalEnd = () => handlePointerUp()
    window.addEventListener("pointerup", onGlobalEnd)
    window.addEventListener("pointercancel", onGlobalEnd)
    window.addEventListener("blur", onGlobalEnd)
    return () => {
      window.removeEventListener("pointerup", onGlobalEnd)
      window.removeEventListener("pointercancel", onGlobalEnd)
      window.removeEventListener("blur", onGlobalEnd)
    }
  }, [dragging, nodeDrag, handlePointerUp])

  const focusNodes = React.useCallback(
    (ids: string[]) => {
      const found = ids.map((id) => nodeMap.get(id)).filter((n): n is FlowAtlasNode => Boolean(n))
      if (found.length === 0) return
      setHighlightedNodeIds(new Set(found.map((n) => n.id)))
      const minX = Math.min(...found.map((n) => n.x))
      const minY = Math.min(...found.map((n) => n.y))
      const maxX = Math.max(...found.map((n) => n.x + n.w))
      const maxY = Math.max(...found.map((n) => n.y + n.h))
      fitRect({ x: minX - 70, y: minY - 60, w: maxX - minX + 140, h: maxY - minY + 120 })
    },
    [nodeMap, fitRect],
  )

  const openModalTarget = React.useCallback((target: SelectionTarget) => {
    setModalStack((prev) => {
      const top = prev[prev.length - 1]
      if (top && top.type === target.type && top.id === target.id) {
        if (
          (target.type === "node" || target.type === "lane") &&
          top.type === target.type &&
          (target.tab ?? "detail") !== (top.tab ?? "detail")
        ) {
          return [...prev.slice(0, -1), { ...top, tab: target.tab ?? "detail" }]
        }
        return prev
      }
      return [...prev, target]
    })
  }, [])

  const setActiveNodeTab = React.useCallback((tab: NodeModalTab) => {
    setModalStack((prev) => {
      if (prev.length === 0) return prev
      const top = prev[prev.length - 1]!
      if (top.type !== "node" && top.type !== "lane") return prev
      return [...prev.slice(0, -1), { ...top, tab }]
    })
  }, [])

  const getLaneNodes = React.useCallback(
    (lane: FlowAtlasLane): FlowAtlasNode[] => {
      return (spec.nodes ?? [])
        .filter((n) => n.lane === lane.id || n.lane === lane.label)
        .sort((a, b) => (a.col ?? 0) - (b.col ?? 0) || (a.order ?? 0) - (b.order ?? 0))
    },
    [spec.nodes],
  )

  const getLaneQuickBundle = React.useCallback(
    (lane: FlowAtlasLane) => {
      const lnodes = getLaneNodes(lane)
      const entIds: string[] = []
      const cfgKeys: string[] = []
      const enmIds: string[] = []
      const seenEnt = new Set<string>()
      const seenCfg = new Set<string>()
      const seenEnm = new Set<string>()
      const addEnt = (id?: string) => {
        if (id && !seenEnt.has(id) && conceptMap.get(id)?.cat === "entity") {
          seenEnt.add(id)
          entIds.push(id)
        }
      }
      const addCfg = (k?: string) => {
        if (k && !seenCfg.has(k) && configsMap[k]) {
          seenCfg.add(k)
          cfgKeys.push(k)
        }
      }
      const addEnm = (id?: string) => {
        if (id && !seenEnm.has(id) && conceptMap.get(id)?.cat === "enum") {
          seenEnm.add(id)
          enmIds.push(id)
        }
      }
      for (const n of lnodes) {
        const q = nodeQuickMap.get(n.id)
        if (q) {
          q.entities.forEach(addEnt)
          q.configs.forEach(addCfg)
          q.enums.forEach(addEnm)
        }
      }
      addCfg(lane.configRef)
      for (const k of lane.configRefs ?? []) addCfg(k)
      for (const step of lane.flow ?? []) {
        if (typeof step !== "string" && step.uses) {
          for (const u of step.uses) {
            if (u.kind === "entity") addEnt(u.ref)
            else if (u.kind === "config") addCfg(u.ref)
            else if (u.kind === "enum") addEnm(u.ref)
          }
        }
      }
      return { entities: entIds, configs: cfgKeys, enums: enmIds, nodes: lnodes }
    },
    [getLaneNodes, nodeQuickMap, conceptMap, configsMap],
  )

  const selectConcept = React.useCallback(
    (conceptId: string, openModal = false) => {
      const c = conceptMap.get(conceptId)
      if (!c) return
      setActiveConceptId(conceptId)
      setSearchOpen(false)
      if (c.nodes.length > 0) focusNodes(c.nodes)
      setMiniTarget({ type: "concept", id: conceptId })
      if (openModal) openModalTarget({ type: "concept", id: conceptId })
    },
    [conceptMap, focusNodes, openModalTarget],
  )

  const clearHighlight = () => {
    setHighlightedNodeIds(null)
    setActiveConceptId(null)
    setLineageState(null)
    setSearchQuery("")
  }

  const activateLineage = React.useCallback(
    (nodeId: string, direction: LineageDirection) => {
      setLineageState({ nodeId, direction })
      const result = traceLineage(spec.edges ?? [], nodeId, direction)
      if (result.nodeIds.size > 0) {
        focusNodes([...result.nodeIds])
      }
    },
    [spec.edges, focusNodes],
  )

  const toggleLaneCollapse = React.useCallback((laneId: string) => {
    setCollapsedLanes((prev) => {
      const next = new Set(prev)
      if (next.has(laneId)) next.delete(laneId)
      else next.add(laneId)
      return next
    })
  }, [])

  const toggleContainerCollapse = React.useCallback((containerId: string) => {
    setCollapsedContainers((prev) => {
      const next = new Set(prev)
      if (next.has(containerId)) next.delete(containerId)
      else next.add(containerId)
      return next
    })
  }, [])

  // Collapse visibility & descendant counting for lanes and nested containers
  const collapseState = React.useMemo(() => {
    const hiddenNodeIds = new Set<string>()
    const redirectToContainer = new Map<string, string>()
    const containerChildCounts = new Map<string, number>()
    const laneNodeCounts = new Map<string, number>()

    for (const node of displayNodes) {
      if (node.lane) {
        laneNodeCounts.set(node.lane, (laneNodeCounts.get(node.lane) ?? 0) + 1)
      }
      // Walk ancestors to count descendants for containers and detect outermost collapsed container
      let curParent = node.parent
      let outermostCollapsed: string | null = null
      const visited = new Set<string>([node.id])
      while (curParent && !visited.has(curParent) && nodeMap.has(curParent)) {
        visited.add(curParent)
        containerChildCounts.set(curParent, (containerChildCounts.get(curParent) ?? 0) + 1)
        if (collapsedContainers.has(curParent)) {
          outermostCollapsed = curParent
        }
        curParent = nodeMap.get(curParent)?.parent
      }
      if (outermostCollapsed) {
        hiddenNodeIds.add(node.id)
        redirectToContainer.set(node.id, outermostCollapsed)
      } else if (node.lane && collapsedLanes.has(node.lane)) {
        hiddenNodeIds.add(node.id)
      }
    }

    return { hiddenNodeIds, redirectToContainer, containerChildCounts, laneNodeCounts }
  }, [displayNodes, nodeMap, collapsedContainers, collapsedLanes])

  const effectiveNodeMap = React.useMemo(() => {
    const map = new Map<string, FlowAtlasNode>()
    for (const n of displayNodes) {
      if (n.container && collapsedContainers.has(n.id)) {
        map.set(n.id, { ...n, h: Math.min(n.h, 74) })
      } else {
        map.set(n.id, n)
      }
    }
    return map
  }, [displayNodes, collapsedContainers])

  const orderedNodes = React.useMemo(() => {
    const visible = displayNodes
      .filter((n) => !collapseState.hiddenNodeIds.has(n.id))
      .map((n) => effectiveNodeMap.get(n.id) ?? n)
    return sortContainersByDepth(visible)
  }, [displayNodes, collapseState.hiddenNodeIds, effectiveNodeMap])

  const renderedEdges = React.useMemo(() => {
    return (spec.edges ?? [])
      .map((edge) => {
        const effFrom = collapseState.redirectToContainer.get(edge.from) ?? edge.from
        const effTo = collapseState.redirectToContainer.get(edge.to) ?? edge.to
        if (effFrom === effTo) return null
        if (collapseState.hiddenNodeIds.has(effFrom) || collapseState.hiddenNodeIds.has(effTo)) {
          return null
        }
        const redirected = effFrom !== edge.from || effTo !== edge.to
        const draggingEndpoint = Boolean(nodeDrag && (edge.from === nodeDrag.nodeId || edge.to === nodeDrag.nodeId))
        let edgeForGeom: FlowAtlasEdge = edge
        if (redirected || draggingEndpoint) {
          edgeForGeom = { ...edge, from: effFrom, to: effTo }
          delete edgeForGeom.points
          delete edgeForGeom.labelPos
        }
        const pts = resolveEdgePoints(edgeForGeom, effectiveNodeMap)
        if (pts.length < 2) return null
        return {
          edge,
          d: roundedPolylinePath(pts, edge.radius ?? 14),
          labelPos: edgeForGeom.labelPos ?? bestLabelPos(pts),
        }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
  }, [spec.edges, collapseState, effectiveNodeMap, nodeDrag])

  const metaTitle = spec.meta?.title

  const handleExportSvg = React.useCallback(() => {
    if (!svgRef.current || !shellRef.current) return
    try {
      exportFlowAtlasSvg(svgRef.current, shellRef.current, worldBounds, metaTitle)
      notify.success("已导出 SVG 文件")
    } catch (err) {
      notify.error(err, "导出 SVG 失败")
    }
  }, [worldBounds, metaTitle])

  const handleExportPng = React.useCallback(async () => {
    if (!svgRef.current || !shellRef.current || exportingPng) return
    setExportingPng(true)
    try {
      await exportFlowAtlasPng(svgRef.current, shellRef.current, worldBounds, metaTitle)
      notify.success("已导出 2x 高清 PNG")
    } catch (err) {
      notify.error(err, "导出 PNG 失败")
    } finally {
      setExportingPng(false)
    }
  }, [worldBounds, metaTitle, exportingPng])

  const panFromMinimapEvent = React.useCallback(
    (clientX: number, clientY: number, svgEl: SVGSVGElement) => {
      const rect = svgEl.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const pad = 24
      const bx = worldBounds.x - pad
      const by = worldBounds.y - pad
      const bw = worldBounds.w + pad * 2
      const bh = worldBounds.h + pad * 2
      const rx = (clientX - rect.left) / rect.width
      const ry = (clientY - rect.top) / rect.height
      const worldX = bx + rx * bw
      const worldY = by + ry * bh
      const curScale = viewRef.current.scale
      setTx(viewportSize.w / 2 - worldX * curScale)
      setTy(viewportSize.h / 2 - worldY * curScale)
    },
    [worldBounds, viewportSize],
  )

  const renderModalContent = (target: SelectionTarget) => {
    if (target.type === "lane") {
      const lane = laneMap.get(target.id)
      if (!lane) return null
      const activeTab: NodeModalTab = target.tab ?? "detail"
      const bundle = getLaneQuickBundle(lane)
      const qEntities = bundle.entities
      const qConfigs = bundle.configs
      const qEnums = bundle.enums
      const hasQuickTabs = qEntities.length > 0 || qConfigs.length > 0 || qEnums.length > 0
      const laneNodes = bundle.nodes
      const laneNodeIdSet = new Set(laneNodes.map((n) => n.id))
      const relatedConcepts = (spec.concepts ?? []).filter((c) => c.nodes.some((nid) => laneNodeIdSet.has(nid)))
      const allLanes = focusableLanes
      const laneIdx = allLanes.findIndex((l) => l.id === lane.id)
      const prevLane = laneIdx > 0 ? allLanes[laneIdx - 1] : null
      const nextLane = laneIdx >= 0 && laneIdx < allLanes.length - 1 ? allLanes[laneIdx + 1] : null
      const cfgKeys = [...new Set([...(lane.configRef ? [lane.configRef] : []), ...(lane.configRefs ?? [])])]
      const cfgEntries = cfgKeys
        .map((k) => configsMap[k])
        .filter((e): e is FlowAtlasConfigEntry => Boolean(e))

      const handleLaneStepUseClick = (u: FlowStepUse) => {
        if (u.kind === "config") {
          if (qConfigs.includes(u.ref)) setActiveNodeTab("configs")
        } else if (u.kind === "enum") {
          if (qEnums.includes(u.ref)) setActiveNodeTab("enums")
          else if (conceptMap.has(u.ref)) openModalTarget({ type: "concept", id: u.ref })
        } else if (u.kind === "entity") {
          if (qEntities.includes(u.ref)) setActiveNodeTab("entities")
          else if (conceptMap.has(u.ref)) openModalTarget({ type: "concept", id: u.ref })
        }
      }

      return (
        <div className="fa-node-modal-wrap">
          {hasQuickTabs ? (
            <div className="fa-modal-tabs" role="tablist" aria-label="阶段详情分页">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "detail"}
                className={`fa-mtab ${activeTab === "detail" ? "fa-mtab-active" : ""}`}
                onClick={() => setActiveNodeTab("detail")}
              >
                ◉ 阶段详情
              </button>
              {qEntities.length > 0 ? (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "entities"}
                  className={`fa-mtab ${activeTab === "entities" ? "fa-mtab-active" : ""}`}
                  onClick={() => setActiveNodeTab("entities")}
                >
                  ◫ 实体与存储 ({qEntities.length})
                </button>
              ) : null}
              {qConfigs.length > 0 ? (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "configs"}
                  className={`fa-mtab ${activeTab === "configs" ? "fa-mtab-active" : ""}`}
                  onClick={() => setActiveNodeTab("configs")}
                >
                  ⚙ 配置 ({qConfigs.length})
                </button>
              ) : null}
              {qEnums.length > 0 ? (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "enums"}
                  className={`fa-mtab ${activeTab === "enums" ? "fa-mtab-active" : ""}`}
                  onClick={() => setActiveNodeTab("enums")}
                >
                  ☰ 枚举 ({qEnums.length})
                </button>
              ) : null}
            </div>
          ) : null}

          {activeTab === "entities" ? (
            <div data-fa-scroll="1" className="fa-modal-scroll">
              {qEntities.map((eid) => {
                const c = conceptMap.get(eid)
                if (!c) return null
                return (
                  <div key={eid} className="fa-fold-card">
                    <div className="fa-fold-head fa-fold-head-open">
                      <Inline gap="xs">
                        <button
                          type="button"
                          className="fa-rel-title-btn"
                          onClick={() => openModalTarget({ type: "concept", id: c.id })}
                        >
                          <span className="font-mono font-semibold">{c.name}</span>
                        </button>
                        {c.alias ? <span className="font-mono text-xs text-muted-foreground">{c.alias}</span> : null}
                      </Inline>
                      {c.refItemId && onOpenMirrorItem ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setModalStack([])
                            onOpenMirrorItem(c.refItemId!)
                          }}
                        >
                          <ArrowUpRightIcon />
                          <span>打开实体资产</span>
                        </Button>
                      ) : null}
                    </div>
                    <div className="fa-fold-body">
                      {c.plain ? (
                        <div className="fa-plain-box fa-plain-box-compact">
                          <span className="fa-plain-tag">大白话</span>
                          {c.plain}
                        </div>
                      ) : null}
                      <EntityStorageTable storage={c.storage} fallbackSource={c.source} />
                      {c.fields && c.fields.length > 0 ? (
                        <EntityFieldsTable
                          fields={c.fields}
                          ariaLabel={`${c.name} 字段`}
                          matcher={symbolMatcher}
                          onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                        />
                      ) : null}
                      {c.code ? (
                        <JsonConfigViewer
                          title="源码定义"
                          content={c.code}
                          defaultOpen={!c.fields || c.fields.length === 0}
                        />
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : activeTab === "configs" ? (
            <div data-fa-scroll="1" className="fa-modal-scroll">
              {qConfigs.map((k) => {
                const entry = configsMap[k]
                if (!entry) return null
                return (
                  <FoldableConfigCard
                    key={k}
                    entry={entry}
                    defaultOpen
                    onOpenMirrorItem={
                      onOpenMirrorItem
                        ? (id) => {
                            setModalStack([])
                            onOpenMirrorItem(id)
                          }
                        : undefined
                    }
                  />
                )
              })}
            </div>
          ) : activeTab === "enums" ? (
            <div data-fa-scroll="1" className="fa-modal-scroll">
              {qEnums.map((eid) => {
                const c = conceptMap.get(eid)
                if (!c) return null
                return (
                  <div key={eid} className="fa-fold-card">
                    <div className="fa-fold-head fa-fold-head-open">
                      <Inline gap="xs">
                        <button
                          type="button"
                          className="fa-rel-title-btn"
                          onClick={() => openModalTarget({ type: "concept", id: c.id })}
                        >
                          <span className="font-mono font-semibold">{c.name}</span>
                        </button>
                        {c.alias ? <span className="font-mono text-xs text-muted-foreground">{c.alias}</span> : null}
                      </Inline>
                      {c.refItemId && onOpenMirrorItem ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setModalStack([])
                            onOpenMirrorItem(c.refItemId!)
                          }}
                        >
                          <ArrowUpRightIcon />
                          <span>打开枚举资产</span>
                        </Button>
                      ) : null}
                    </div>
                    <div className="fa-fold-body">
                      {c.plain ? (
                        <div className="fa-plain-box fa-plain-box-compact">
                          <span className="fa-plain-tag">大白话</span>
                          {c.plain}
                        </div>
                      ) : null}
                      {c.values && c.values.length > 0 ? (
                        <EnumTable values={c.values} ariaLabel={`${c.name} 枚举值`} />
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="fa-modal-body-grid">
              <div data-fa-scroll="1" className="fa-modal-col fa-modal-col-left">
                {prevLane || nextLane || laneNodes.length > 0 ? (
                  <div className="fa-sec">
                    <div className="fa-flow-nav-row">
                      {prevLane ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => openModalTarget({ type: "lane", id: prevLane.id, tab: "detail" })}
                        >
                          ← {prevLane.shortLabel || prevLane.label}
                        </Button>
                      ) : null}
                      {nextLane ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => openModalTarget({ type: "lane", id: nextLane.id, tab: "detail" })}
                        >
                          {nextLane.shortLabel || nextLane.label} →
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setModalStack([])
                          focusLane(lane.id)
                          if (laneNodes.length > 0) setHighlightedNodeIds(new Set(laneNodes.map((n) => n.id)))
                        }}
                      >
                        画布聚焦并高亮本阶段
                      </Button>
                    </div>
                  </div>
                ) : null}

                {lane.plain ? (
                  <div className="fa-plain-box">
                    <span className="fa-plain-tag">阶段职责</span>
                    <LinkedText
                      text={lane.plain}
                      matcher={symbolMatcher}
                      onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                    />
                  </div>
                ) : null}

                {lane.inputs || lane.outputs ? (
                  <div className="fa-sec">
                    <span className="fa-sec-label">阶段输入与输出</span>
                    <div className="fa-stage-io-grid">
                      {lane.inputs ? (
                        <div className="fa-stage-io-card fa-stage-io-in">
                          <div className="fa-stage-io-hd">▸ 阶段输入（Inputs）</div>
                          <div>
                            <LinkedText
                              text={lane.inputs}
                              matcher={symbolMatcher}
                              onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                            />
                          </div>
                        </div>
                      ) : null}
                      {lane.outputs ? (
                        <div className="fa-stage-io-card fa-stage-io-out">
                          <div className="fa-stage-io-hd">◂ 阶段输出（Outputs）</div>
                          <div>
                            <LinkedText
                              text={lane.outputs}
                              matcher={symbolMatcher}
                              onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                            />
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {lane.source ? (
                  <div className="fa-sec">
                    <span className="fa-sec-label">涉及代码与配置入口</span>
                    <div className="fa-sec-val">
                      <code>{lane.source}</code>
                    </div>
                  </div>
                ) : null}

                <FlowStepsBlock
                  title="阶段处理步骤"
                  steps={lane.flow}
                  pseudocode={lane.pseudocode}
                  matcher={symbolMatcher}
                  configsMap={configsMap}
                  conceptMap={conceptMap}
                  nodeMap={nodeMap}
                  onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                  onSelectUse={handleLaneStepUseClick}
                  onSelectNode={(nid) => openModalTarget({ type: "node", id: nid })}
                />

                {laneNodes.length > 0 ? (
                  <div className="fa-sec">
                    <span className="fa-sec-label">本阶段包含环节（{laneNodes.length}，点击直达）</span>
                    <div className="fa-flow-nav-row">
                      {laneNodes.map((n) => (
                        <Button
                          key={n.id}
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => openModalTarget({ type: "node", id: n.id })}
                        >
                          <Badge variant="secondary">{kindLabel(n.kind)}</Badge>
                          <span>
                            {n.entity}
                            {n.name && n.name !== n.entity ? ` · ${n.name}` : ""}
                          </span>
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {lane.details && lane.details.length > 0 ? (
                  <div className="fa-sec">
                    <span className="fa-sec-label">关键约束与注意事项</span>
                    <Stack gap="xs">
                      {lane.details.map((d, i) => (
                        <div key={i} className="fa-sec-val">
                          •{" "}
                          <LinkedText
                            text={d}
                            matcher={symbolMatcher}
                            onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                          />
                        </div>
                      ))}
                    </Stack>
                  </div>
                ) : null}
              </div>

              <div data-fa-scroll="1" className="fa-modal-col fa-modal-col-right">
                {cfgEntries.length > 0 ? (
                  <div className="fa-sec">
                    <span className="fa-sec-label">阶段直连配置（{cfgEntries.length}）</span>
                    <Stack gap="xs">
                      {cfgEntries.map((entry, idx) => (
                        <FoldableConfigCard
                          key={idx}
                          entry={entry}
                          defaultOpen={countLines(entry.content || "") <= 20}
                          onOpenMirrorItem={
                            onOpenMirrorItem
                              ? (id) => {
                                  setModalStack([])
                                  onOpenMirrorItem(id)
                                }
                              : undefined
                          }
                        />
                      ))}
                    </Stack>
                  </div>
                ) : null}

                <div className="fa-sec">
                  <span className="fa-sec-label">本阶段关联概念（{relatedConcepts.length}）</span>
                  {relatedConcepts.length === 0 ? (
                    <div className="text-xs text-muted-foreground">暂无额外关联概念</div>
                  ) : (
                    <Stack gap="xs">
                      {relatedConcepts.map((c) => {
                        const cStyle = catConfig[c.cat]
                        return (
                          <div key={c.id} className="fa-rel-card">
                            <div className="fa-rel-head">
                              <button
                                type="button"
                                className="fa-rel-title-btn"
                                onClick={() => openModalTarget({ type: "concept", id: c.id })}
                              >
                                <span
                                  className="fa-cat-tag"
                                  style={cssVars({ "--fa-cat-bg": cStyle?.bg, "--fa-cat-fg": cStyle?.fg })}
                                >
                                  {cStyle?.label ?? c.cat}
                                </span>
                                <span>{c.name}</span>
                              </button>
                              <Inline gap="xs">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setModalStack([])
                                    selectConcept(c.id, false)
                                  }}
                                >
                                  高亮
                                </Button>
                                {c.refItemId && onOpenMirrorItem ? (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    onClick={() => {
                                      setModalStack([])
                                      onOpenMirrorItem(c.refItemId!)
                                    }}
                                    aria-label={`打开 ${c.name} 蓝图资产`}
                                  >
                                    <ArrowUpRightIcon />
                                  </Button>
                                ) : null}
                              </Inline>
                            </div>
                            {c.plain ? (
                              <div className="fa-plain-box fa-plain-box-compact">
                                <span className="fa-plain-tag">大白话</span>
                                {c.plain}
                              </div>
                            ) : null}
                            {c.alias ? <div className="font-mono text-xs text-muted-foreground">别名：{c.alias}</div> : null}
                          </div>
                        )
                      })}
                    </Stack>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )
    }

    if (target.type === "node") {
      const node = nodeMap.get(target.id)
      if (!node) return null
      const activeTab: NodeModalTab = target.tab ?? "detail"
      const quick = nodeQuickMap.get(node.id)
      const qEntities = quick?.entities ?? []
      const qConfigs = quick?.configs ?? []
      const qEnums = quick?.enums ?? []
      const relatedConceptIds = new Set<string>([
        ...(spec.concepts ?? []).filter((c) => c.nodes.includes(node.id)).map((c) => c.id),
        ...qEntities,
        ...qEnums,
      ])
      const relatedConcepts = Array.from(relatedConceptIds)
        .map((cid) => conceptMap.get(cid))
        .filter((c): c is FlowAtlasConcept => Boolean(c))
      const cfgKeys = [...new Set([...(node.configRef ? [node.configRef] : []), ...(node.configRefs ?? []), ...qConfigs])]
      const cfgEntries = cfgKeys
        .map((k) => configsMap[k])
        .filter((e): e is FlowAtlasConfigEntry => Boolean(e))
      const drill = node.drillDownFlowId ? drillDownFlows[node.drillDownFlowId] : undefined
      const drillLabel = drill?.category === "architecture" ? "进入局部架构" : "进入子流程"
      const refSummary = node.refItemId ? resolvedItems[node.refItemId] : undefined
      const hasQuickTabs = qEntities.length > 0 || qConfigs.length > 0 || qEnums.length > 0
      const inEdges = nodeNeighbors.incomingEdges.get(node.id) ?? []
      const outEdges = nodeNeighbors.outgoingEdges.get(node.id) ?? []
      const nodeLane = node.lane ? laneMap.get(node.lane) : undefined
      const nodeSpine = nodeLane ? (spec.spine ?? []).find((sp) => sp.lane === nodeLane.id) : undefined
      const ownerServices = nodeServicesMap.get(node.id) ?? []
      const primaryEntityStorage = qEntities
        .map((eid) => conceptMap.get(eid))
        .find((c) => c?.storage && c.storage.length > 0)?.storage

      const handleStepUseClick = (u: FlowStepUse) => {
        if (u.kind === "config") {
          setActiveNodeTab("configs")
        } else if (u.kind === "enum") {
          if (qEnums.includes(u.ref)) setActiveNodeTab("enums")
          else if (conceptMap.has(u.ref)) openModalTarget({ type: "concept", id: u.ref })
        } else if (u.kind === "entity") {
          if (qEntities.includes(u.ref)) setActiveNodeTab("entities")
          else if (conceptMap.has(u.ref)) openModalTarget({ type: "concept", id: u.ref })
        }
      }

      return (
        <div className="fa-node-modal-wrap">
          {hasQuickTabs ? (
            <div className="fa-modal-tabs" role="tablist" aria-label="节点详情分页">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "detail"}
                className={`fa-mtab ${activeTab === "detail" ? "fa-mtab-active" : ""}`}
                onClick={() => setActiveNodeTab("detail")}
              >
                ◉ 详情
              </button>
              {qEntities.length > 0 ? (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "entities"}
                  className={`fa-mtab ${activeTab === "entities" ? "fa-mtab-active" : ""}`}
                  onClick={() => setActiveNodeTab("entities")}
                >
                  ◫ 实体与存储 ({qEntities.length})
                </button>
              ) : null}
              {qConfigs.length > 0 ? (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "configs"}
                  className={`fa-mtab ${activeTab === "configs" ? "fa-mtab-active" : ""}`}
                  onClick={() => setActiveNodeTab("configs")}
                >
                  ⚙ 配置 ({qConfigs.length})
                </button>
              ) : null}
              {qEnums.length > 0 ? (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "enums"}
                  className={`fa-mtab ${activeTab === "enums" ? "fa-mtab-active" : ""}`}
                  onClick={() => setActiveNodeTab("enums")}
                >
                  ☰ 枚举 ({qEnums.length})
                </button>
              ) : null}
            </div>
          ) : null}

          {activeTab === "entities" ? (
            <div data-fa-scroll="1" className="fa-modal-scroll">
              {qEntities.map((eid) => {
                const c = conceptMap.get(eid)
                if (!c) return null
                return (
                  <div key={eid} className="fa-fold-card">
                    <div className="fa-fold-head fa-fold-head-open">
                      <Inline gap="xs">
                        <button
                          type="button"
                          className="fa-rel-title-btn"
                          onClick={() => openModalTarget({ type: "concept", id: c.id })}
                        >
                          <span className="font-mono font-semibold">{c.name}</span>
                        </button>
                        {c.alias ? <span className="font-mono text-xs text-muted-foreground">{c.alias}</span> : null}
                      </Inline>
                      {c.refItemId && onOpenMirrorItem ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setModalStack([])
                            onOpenMirrorItem(c.refItemId!)
                          }}
                        >
                          <ArrowUpRightIcon />
                          <span>打开实体资产</span>
                        </Button>
                      ) : null}
                    </div>
                    <div className="fa-fold-body">
                      {c.plain ? (
                        <div className="fa-plain-box fa-plain-box-compact">
                          <span className="fa-plain-tag">大白话</span>
                          {c.plain}
                        </div>
                      ) : null}
                      <EntityStorageTable storage={c.storage} fallbackSource={c.source} />
                      {c.fields && c.fields.length > 0 ? (
                        <EntityFieldsTable
                          fields={c.fields}
                          ariaLabel={`${c.name} 字段`}
                          matcher={symbolMatcher}
                          onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                        />
                      ) : null}
                      {c.code ? (
                        <JsonConfigViewer
                          title="源码定义"
                          content={c.code}
                          defaultOpen={!c.fields || c.fields.length === 0}
                        />
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : activeTab === "configs" ? (
            <div data-fa-scroll="1" className="fa-modal-scroll">
              {qConfigs.map((k) => {
                const entry = configsMap[k]
                if (!entry) return null
                return (
                  <FoldableConfigCard
                    key={k}
                    entry={entry}
                    defaultOpen
                    onOpenMirrorItem={
                      onOpenMirrorItem
                        ? (id) => {
                            setModalStack([])
                            onOpenMirrorItem(id)
                          }
                        : undefined
                    }
                  />
                )
              })}
            </div>
          ) : activeTab === "enums" ? (
            <div data-fa-scroll="1" className="fa-modal-scroll">
              {qEnums.map((eid) => {
                const c = conceptMap.get(eid)
                if (!c) return null
                return (
                  <div key={eid} className="fa-fold-card">
                    <div className="fa-fold-head fa-fold-head-open">
                      <Inline gap="xs">
                        <button
                          type="button"
                          className="fa-rel-title-btn"
                          onClick={() => openModalTarget({ type: "concept", id: c.id })}
                        >
                          <span className="font-mono font-semibold">{c.name}</span>
                        </button>
                        {c.alias ? <span className="font-mono text-xs text-muted-foreground">{c.alias}</span> : null}
                      </Inline>
                      {c.refItemId && onOpenMirrorItem ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setModalStack([])
                            onOpenMirrorItem(c.refItemId!)
                          }}
                        >
                          <ArrowUpRightIcon />
                          <span>打开枚举资产</span>
                        </Button>
                      ) : null}
                    </div>
                    <div className="fa-fold-body">
                      {c.plain ? (
                        <div className="fa-plain-box fa-plain-box-compact">
                          <span className="fa-plain-tag">大白话</span>
                          {c.plain}
                        </div>
                      ) : null}
                      {c.values && c.values.length > 0 ? (
                        <EnumTable values={c.values} ariaLabel={`${c.name} 枚举值`} />
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="fa-modal-body-grid">
              <div data-fa-scroll="1" className="fa-modal-col fa-modal-col-left">
                {node.plain ? (
                  <div className="fa-plain-box">
                    <span className="fa-plain-tag">大白话</span>
                    <LinkedText
                      text={node.plain}
                      matcher={symbolMatcher}
                      onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                    />
                  </div>
                ) : null}

                {node.refItemId || node.drillDownFlowId ? (
                  <Inline gap="xs">
                    {node.refItemId && onOpenMirrorItem ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setModalStack([])
                          onOpenMirrorItem(node.refItemId!)
                        }}
                      >
                        <ArrowUpRightIcon />
                        <span>蓝图资产{refSummary ? `：${refSummary.title}` : ""}</span>
                      </Button>
                    ) : null}
                    {node.drillDownFlowId && onDrillDownFlow ? (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          setModalStack([])
                          onDrillDownFlow(node.drillDownFlowId!)
                        }}
                      >
                        <CornerDownRightIcon />
                        <span>{drillLabel}{drill ? `：${drill.title}` : ""}</span>
                      </Button>
                    ) : null}
                  </Inline>
                ) : null}

                {nodeLane || ownerServices.length > 0 || node.milestone ? (
                  <div className="fa-sec fa-stage-meta-card" data-fa-stage-meta="1">
                    <span className="fa-sec-label">阶段与归属</span>
                    <div className="fa-stage-meta-rows">
                      {nodeLane ? (
                        <div className="fa-stage-meta-row">
                          <span className="fa-stage-meta-key">所属阶段</span>
                          <span className="fa-stage-meta-val">
                            <strong>{nodeLane.label}</strong>
                            {nodeSpine?.title && nodeSpine.title !== nodeLane.label ? (
                              <span className="fa-stage-meta-sub"> · {nodeSpine.title}</span>
                            ) : null}
                            {nodeSpine?.sub ? <span className="fa-stage-meta-sub">（{nodeSpine.sub}）</span> : null}
                          </span>
                        </div>
                      ) : null}
                      {ownerServices.length > 0 ? (
                        <div className="fa-stage-meta-row">
                          <span className="fa-stage-meta-key">所属服务</span>
                          <div className="fa-flow-nav-row">
                            {ownerServices.map((svc) => (
                              <Button
                                key={svc.id}
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => openModalTarget({ type: "service", id: svc.id })}
                              >
                                {svc.name}
                                {svc.tag ? ` · ${svc.tag}` : ""}
                              </Button>
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                <div className="fa-sec" data-fa-io-section="1">
                  <span className="fa-sec-label">输入与输出</span>
                  <div className="fa-io-grid">
                    <div className="fa-io-box fa-io-box-in" data-fa-io-kind="inputs">
                      <div className="fa-io-title">↓ 输入（Inputs）</div>
                      {node.inputs ? (
                        <div className="fa-sec-val">
                          <LinkedText
                            text={node.inputs}
                            matcher={symbolMatcher}
                            onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                          />
                        </div>
                      ) : null}
                      {inEdges.length > 0 ? (
                        <div className="fa-io-edge-list">
                          {inEdges.map((edge) => {
                            const srcNode = nodeMap.get(edge.from)
                            if (!srcNode) return null
                            return (
                              <div key={edge.id} className="fa-io-edge-row">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => openModalTarget({ type: "node", id: srcNode.id })}
                                >
                                  ← {srcNode.entity}
                                </Button>
                                {edge.label || edge.plain ? (
                                  <button
                                    type="button"
                                    className="fa-io-edge-note"
                                    onClick={() => openModalTarget({ type: "edge", id: edge.id })}
                                    title="查看连线转换详情"
                                  >
                                    {edge.label || edge.plain}
                                  </button>
                                ) : null}
                              </div>
                            )
                          })}
                        </div>
                      ) : null}
                      {!node.inputs && inEdges.length === 0 ? (
                        <div className="fa-io-empty">起点 / 暂无声明输入</div>
                      ) : null}
                    </div>

                    <div className="fa-io-box fa-io-box-out" data-fa-io-kind="outputs">
                      <div className="fa-io-title">↑ 输出（Outputs）</div>
                      {node.outputs ? (
                        <div className="fa-sec-val">
                          <LinkedText
                            text={node.outputs}
                            matcher={symbolMatcher}
                            onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                          />
                        </div>
                      ) : null}
                      {outEdges.length > 0 ? (
                        <div className="fa-io-edge-list">
                          {outEdges.map((edge) => {
                            const dstNode = nodeMap.get(edge.to)
                            if (!dstNode) return null
                            return (
                              <div key={edge.id} className="fa-io-edge-row">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => openModalTarget({ type: "node", id: dstNode.id })}
                                >
                                  {dstNode.entity} →
                                </Button>
                                {edge.label || edge.plain ? (
                                  <button
                                    type="button"
                                    className="fa-io-edge-note"
                                    onClick={() => openModalTarget({ type: "edge", id: edge.id })}
                                    title="查看连线转换详情"
                                  >
                                    {edge.label || edge.plain}
                                  </button>
                                ) : null}
                              </div>
                            )
                          })}
                        </div>
                      ) : null}
                      {!node.outputs && outEdges.length === 0 ? (
                        <div className="fa-io-empty">终点 / 暂无声明输出</div>
                      ) : null}
                    </div>
                  </div>
                </div>

                {primaryEntityStorage ? (
                  <div className="fa-sec">
                    <span className="fa-sec-label">实体保存位置</span>
                    <EntityStorageTable storage={primaryEntityStorage} />
                  </div>
                ) : null}

                {node.source ? (
                  <div className="fa-sec">
                    <span className="fa-sec-label">源码 / 物理出处</span>
                    <div className="fa-sec-val">
                      <code>{node.source}</code>
                    </div>
                  </div>
                ) : null}

                {node.desc ? (
                  <div className="fa-sec">
                    <span className="fa-sec-label">职责与机制</span>
                    <div className="fa-sec-val">
                      <LinkedText
                        text={node.desc}
                        matcher={symbolMatcher}
                        onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                      />
                    </div>
                  </div>
                ) : null}

                <FlowStepsBlock
                  steps={node.flow}
                  pseudocode={node.pseudocode}
                  matcher={symbolMatcher}
                  configsMap={configsMap}
                  conceptMap={conceptMap}
                  onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                  onSelectUse={handleStepUseClick}
                />

                {node.details && node.details.length > 0 ? (
                  <div className="fa-sec">
                    <span className="fa-sec-label">补充要点</span>
                    <Stack gap="xs">
                      {node.details.map((d, i) => (
                        <div key={i} className="fa-sec-val">
                          •{" "}
                          <LinkedText
                            text={d}
                            matcher={symbolMatcher}
                            onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                          />
                        </div>
                      ))}
                    </Stack>
                  </div>
                ) : null}

                {node.code ? (
                  <div className="fa-sec">
                    <JsonConfigViewer
                      title="结构 / 代码片段"
                      content={node.code}
                      defaultOpen={countLines(node.code) <= 14}
                    />
                  </div>
                ) : null}
              </div>

              <div data-fa-scroll="1" className="fa-modal-col fa-modal-col-right">
                {cfgEntries.length > 0 ? (
                  <div className="fa-sec">
                    <span className="fa-sec-label">关联配置（{cfgEntries.length}）</span>
                    <Stack gap="xs">
                      {cfgEntries.map((entry, idx) => (
                        <FoldableConfigCard
                          key={idx}
                          entry={entry}
                          defaultOpen={countLines(entry.content || "") <= 20}
                          onOpenMirrorItem={
                            onOpenMirrorItem
                              ? (id) => {
                                  setModalStack([])
                                  onOpenMirrorItem(id)
                                }
                              : undefined
                          }
                        />
                      ))}
                    </Stack>
                  </div>
                ) : null}

                <div className="fa-sec">
                  <span className="fa-sec-label">关联概念（{relatedConcepts.length}）</span>
                  {relatedConcepts.length === 0 ? (
                    <div className="text-xs text-muted-foreground">暂无额外关联概念</div>
                  ) : (
                    <Stack gap="xs">
                      {relatedConcepts.map((c) => {
                        const cStyle = catConfig[c.cat]
                        return (
                          <div key={c.id} className="fa-rel-card">
                            <div className="fa-rel-head">
                              <button
                                type="button"
                                className="fa-rel-title-btn"
                                onClick={() => openModalTarget({ type: "concept", id: c.id })}
                              >
                                <span
                                  className="fa-cat-tag"
                                  style={cssVars({ "--fa-cat-bg": cStyle?.bg, "--fa-cat-fg": cStyle?.fg })}
                                >
                                  {cStyle?.label ?? c.cat}
                                </span>
                                <span>{c.name}</span>
                              </button>
                              <Inline gap="xs">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setModalStack([])
                                    selectConcept(c.id, false)
                                  }}
                                >
                                  高亮
                                </Button>
                                {c.refItemId && onOpenMirrorItem ? (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    onClick={() => {
                                      setModalStack([])
                                      onOpenMirrorItem(c.refItemId!)
                                    }}
                                    aria-label={`打开 ${c.name} 蓝图资产`}
                                  >
                                    <ArrowUpRightIcon />
                                  </Button>
                                ) : null}
                              </Inline>
                            </div>
                            {c.plain ? (
                              <div className="fa-plain-box fa-plain-box-compact">
                                <span className="fa-plain-tag">大白话</span>
                                {c.plain}
                              </div>
                            ) : null}
                            {c.alias ? <div className="font-mono text-xs text-muted-foreground">别名：{c.alias}</div> : null}
                          </div>
                        )
                      })}
                    </Stack>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )
    }

    if (target.type === "edge") {
      const edge = edgeMap.get(target.id)
      if (!edge) return null
      const src = nodeMap.get(edge.from)
      const dst = nodeMap.get(edge.to)
      return (
        <div data-fa-scroll="1" className="fa-modal-scroll">
          {edge.plain ? (
            <div className="fa-plain-box">
              <span className="fa-plain-tag">大白话</span>
              <LinkedText
                text={edge.plain}
                matcher={symbolMatcher}
                onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
              />
            </div>
          ) : null}

          <Inline gap="xs">
            {src ? (
              <Button type="button" size="sm" variant="outline" onClick={() => openModalTarget({ type: "node", id: src.id })}>
                上游：{src.entity}
              </Button>
            ) : null}
            <span>→</span>
            {dst ? (
              <Button type="button" size="sm" variant="outline" onClick={() => openModalTarget({ type: "node", id: dst.id })}>
                下游：{dst.entity}
              </Button>
            ) : null}
          </Inline>

          {edge.source ? (
            <div className="fa-sec">
              <span className="fa-sec-label">源码出处</span>
              <div className="fa-sec-val">
                <code>{edge.source}</code>
              </div>
            </div>
          ) : null}

          {edge.desc ? (
            <div className="fa-sec">
              <span className="fa-sec-label">转换逻辑</span>
              <div className="fa-sec-val">
                <LinkedText
                  text={edge.desc}
                  matcher={symbolMatcher}
                  onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                />
              </div>
            </div>
          ) : null}

          <FlowStepsBlock
            steps={edge.flow}
            pseudocode={edge.pseudocode ?? edge.code}
            matcher={symbolMatcher}
            onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
          />

          {edge.details && edge.details.length > 0 ? (
            <div className="fa-sec">
              <span className="fa-sec-label">补充要点</span>
              <Stack gap="xs">
                {edge.details.map((d, i) => (
                  <div key={i} className="fa-sec-val">
                    •{" "}
                    <LinkedText
                      text={d}
                      matcher={symbolMatcher}
                      onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                    />
                  </div>
                ))}
              </Stack>
            </div>
          ) : null}
        </div>
      )
    }

    if (target.type === "service") {
      const svc = serviceMap.get(target.id)
      if (!svc) return null
      return (
        <div data-fa-scroll="1" className="fa-modal-scroll">
          {svc.desc ? (
            <div className="fa-plain-box">
              <span className="fa-plain-tag">职责边界</span>
              {svc.desc}
            </div>
          ) : null}
          {svc.repo ? (
            <div className="fa-sec">
              <span className="fa-sec-label">代码仓库</span>
              <div className="fa-sec-val">
                <code>{svc.repo}</code>
              </div>
            </div>
          ) : null}
          {svc.refItemId && onOpenMirrorItem ? (
            <Inline>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  setModalStack([])
                  onOpenMirrorItem(svc.refItemId!)
                }}
              >
                <ArrowUpRightIcon />
                <span>打开架构服务资产</span>
              </Button>
            </Inline>
          ) : null}
          {svc.files && svc.files.length > 0 ? (
            <div className="fa-sec">
              <span className="fa-sec-label">关键入口文件</span>
              <pre className="fa-code-block">{svc.files.join("\n")}</pre>
            </div>
          ) : null}
          <div className="fa-sec">
            <span className="fa-sec-label">归属节点（{svc.nodes.length}）</span>
            <Inline gap="xs">
              {svc.nodes.map((nid) => {
                const n = nodeMap.get(nid)
                if (!n) return null
                return (
                  <Button
                    key={nid}
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => openModalTarget({ type: "node", id: nid })}
                  >
                    {n.entity}
                  </Button>
                )
              })}
            </Inline>
          </div>
        </div>
      )
    }

    const concept = conceptMap.get(target.id)
    if (!concept) return null
    const cfgKeys = [...new Set([...(concept.configRef ? [concept.configRef] : []), ...(concept.configRefs ?? [])])]
    const cfgEntries = cfgKeys.map((k) => configsMap[k]).filter((e): e is FlowAtlasConfigEntry => Boolean(e))
    return (
      <div data-fa-scroll="1" className="fa-modal-scroll">
        {concept.plain ? (
          <div className="fa-plain-box">
            <span className="fa-plain-tag">大白话</span>
            <LinkedText
              text={concept.plain}
              matcher={symbolMatcher}
              onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
            />
          </div>
        ) : null}

        <Inline gap="xs">
          {concept.alias ? <span className="font-mono text-xs text-muted-foreground">别名：{concept.alias}</span> : null}
          {concept.refItemId && onOpenMirrorItem ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                setModalStack([])
                onOpenMirrorItem(concept.refItemId!)
              }}
            >
              <ArrowUpRightIcon />
              <span>打开蓝图资产页</span>
            </Button>
          ) : null}
        </Inline>

        {concept.storage && concept.storage.length > 0 ? (
          <div className="fa-sec">
            <span className="fa-sec-label">保存位置（{concept.storage.length}）</span>
            <EntityStorageTable storage={concept.storage} />
          </div>
        ) : concept.source ? (
          <div className="fa-sec">
            <span className="fa-sec-label">出处</span>
            <div className="fa-sec-val">
              <code>{concept.source}</code>
            </div>
          </div>
        ) : null}

        {concept.fromTo ? <div className="fa-tr-route">转换路径：{concept.fromTo}</div> : null}
        {concept.why ? <div className="fa-tr-why">设计原因：{concept.why}</div> : null}

        {concept.desc ? (
          <div className="fa-sec">
            <span className="fa-sec-label">说明</span>
            <div className="fa-sec-val">
              <LinkedText
                text={concept.desc}
                matcher={symbolMatcher}
                onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
              />
            </div>
          </div>
        ) : null}

        {concept.fields && concept.fields.length > 0 ? (
          <div className="fa-sec">
            <span className="fa-sec-label">核心字段（{concept.fields.length}）</span>
            <EntityFieldsTable
              fields={concept.fields}
              ariaLabel={`${concept.name} 核心字段`}
              matcher={symbolMatcher}
              onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
            />
          </div>
        ) : null}

        {concept.values && concept.values.length > 0 ? (
          <div className="fa-sec">
            <span className="fa-sec-label">枚举取值（{concept.values.length}）</span>
            <EnumTable values={concept.values} ariaLabel={`${concept.name} 枚举值表`} />
          </div>
        ) : null}

        {cfgEntries.map((entry, idx) => (
          <FoldableConfigCard
            key={idx}
            entry={entry}
            defaultOpen
            onOpenMirrorItem={
              onOpenMirrorItem
                ? (id) => {
                    setModalStack([])
                    onOpenMirrorItem(id)
                  }
                : undefined
            }
          />
        ))}

        {concept.code ? (
          <div className="fa-sec">
            <JsonConfigViewer
              title={concept.fields && concept.fields.length > 0 ? "源码定义" : "代码 / 结构"}
              content={concept.code}
              defaultOpen={!concept.fields || concept.fields.length === 0}
            />
          </div>
        ) : null}

        {concept.nodes.length > 0 ? (
          <div className="fa-sec">
            <span className="fa-sec-label">画布定位</span>
            <Inline gap="xs">
              {concept.nodes.map((nid) => {
                const n = nodeMap.get(nid)
                return (
                  <Button
                    key={nid}
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setModalStack([])
                      focusNodes([nid])
                      setMiniTarget({ type: "node", id: nid })
                    }}
                  >
                    {n?.entity ?? nid}
                  </Button>
                )
              })}
            </Inline>
          </div>
        ) : null}
      </div>
    )
  }

  const modalHeading = React.useMemo(() => {
    if (!currentModal) return { title: "", subtitle: "", badge: "", laneBadge: "" }
    if (currentModal.type === "lane") {
      const lane = laneMap.get(currentModal.id)
      return {
        title: lane?.label ?? "",
        subtitle: lane?.subtitle ?? "",
        badge: KIND_LABELS.lane,
        laneBadge: lane?.stageCode || lane?.shortLabel || "",
      }
    }
    if (currentModal.type === "node") {
      const n = nodeMap.get(currentModal.id)
      const lane = n ? laneMap.get(n.lane) : undefined
      return {
        title: n?.entity ?? "",
        subtitle: n?.name ?? "",
        badge: n?.kind ? kindLabel(n.kind) : "节点",
        laneBadge: lane?.shortLabel || lane?.label || "",
      }
    }
    if (currentModal.type === "edge") {
      const e = edgeMap.get(currentModal.id)
      return {
        title: e?.name ?? e?.label ?? "连线转换",
        subtitle: `${e?.from ?? ""} → ${e?.to ?? ""}`,
        badge: KIND_LABELS.edge,
        laneBadge: "",
      }
    }
    if (currentModal.type === "service") {
      const s = serviceMap.get(currentModal.id)
      return {
        title: s?.name ?? "",
        subtitle: s?.tag ?? "服务边界",
        badge: KIND_LABELS.service,
        laneBadge: "",
      }
    }
    const c = conceptMap.get(currentModal.id)
    return {
      title: c?.name ?? "",
      subtitle: c?.alias ?? "",
      badge: catConfig[c?.cat ?? ""]?.label ?? c?.cat ?? "概念",
      laneBadge: "",
    }
  }, [currentModal, nodeMap, laneMap, edgeMap, serviceMap, conceptMap, catConfig])

  const openConceptFromLogic = React.useCallback(
    (cid: string) => {
      setLogicOpen(false)
      openModalTarget({ type: "concept", id: cid })
    },
    [openModalTarget],
  )

  const activeLogicExplainer = React.useMemo(
    () => (spec.logicExplainers ?? []).find((e) => e.id === effectiveLogicTabId) ?? null,
    [spec.logicExplainers, effectiveLogicTabId],
  )

  const renderMiniCard = () => {
    if (!miniTarget) return null
    let badge = ""
    let laneLabel = ""
    let title = ""
    let subtitle = ""
    let source = ""
    let plain = ""
    let desc = ""
    let refItemId: string | undefined
    let drillFlowId: string | undefined
    let drillCategory: MirrorCategory | undefined
    let qEntCount = 0
    let qCfgCount = 0
    let qEnmCount = 0
    let laneTarget: FlowAtlasLane | undefined
    let laneNodeCount = 0

    if (miniTarget.type === "lane") {
      const l = laneMap.get(miniTarget.id)
      if (!l) return null
      laneTarget = l
      laneLabel = l.stageCode || l.shortLabel || ""
      badge = KIND_LABELS.lane
      title = l.label
      subtitle = l.subtitle ?? ""
      source = l.source ?? ""
      plain = l.plain ?? ""
      const bundle = getLaneQuickBundle(l)
      qEntCount = bundle.entities.length
      qCfgCount = bundle.configs.length
      qEnmCount = bundle.enums.length
      laneNodeCount = bundle.nodes.length
    } else if (miniTarget.type === "node") {
      const n = nodeMap.get(miniTarget.id)
      if (!n) return null
      const lane = laneMap.get(n.lane)
      laneLabel = lane?.shortLabel || lane?.label || ""
      badge = kindLabel(n.kind)
      title = n.entity
      subtitle = n.name
      source = n.source ?? ""
      plain = n.plain ?? ""
      desc = n.desc ?? ""
      refItemId = n.refItemId
      drillFlowId = n.drillDownFlowId
      drillCategory = drillFlowId ? drillDownFlows[drillFlowId]?.category : undefined
      const q = nodeQuickMap.get(n.id)
      qEntCount = q?.entities.length ?? 0
      qCfgCount = q?.configs.length ?? 0
      qEnmCount = q?.enums.length ?? 0
    } else if (miniTarget.type === "edge") {
      const e = edgeMap.get(miniTarget.id)
      if (!e) return null
      badge = KIND_LABELS.edge
      title = e.name || e.label || `${e.from} → ${e.to}`
      source = e.source ?? ""
      plain = e.plain ?? ""
      desc = e.desc ?? ""
    } else if (miniTarget.type === "service") {
      const s = serviceMap.get(miniTarget.id)
      if (!s) return null
      badge = KIND_LABELS.service
      title = s.name
      subtitle = s.tag ?? ""
      source = s.repo ?? ""
      desc = s.desc ?? ""
      refItemId = s.refItemId
    } else {
      const c = conceptMap.get(miniTarget.id)
      if (!c) return null
      badge = catConfig[c.cat]?.label ?? c.cat
      title = c.name
      subtitle = c.alias ?? ""
      source = c.source ?? ""
      plain = c.plain ?? ""
      desc = c.desc ?? ""
      refItemId = c.refItemId
    }

    const hasFooterActions =
      miniTarget.type === "node" ||
      miniTarget.type === "lane" ||
      Boolean(drillFlowId && onDrillDownFlow) ||
      Boolean(refItemId && onOpenMirrorItem)

    const isLineageForThisNode =
      miniTarget.type === "node" && lineageState?.nodeId === miniTarget.id ? lineageState.direction : null

    const laneIdx = laneTarget ? focusableLanes.findIndex((l) => l.id === laneTarget.id) : -1
    const prevMiniLane = laneIdx > 0 ? focusableLanes[laneIdx - 1] : null
    const nextMiniLane = laneIdx >= 0 && laneIdx < focusableLanes.length - 1 ? focusableLanes[laneIdx + 1] : null

    return (
      <div
        className={`fa-mini-card ${miniTarget.type === "lane" ? "fa-mini-card-lane" : ""}`}
        data-testid="flow-atlas-mini-card"
        data-fa-hud="1"
      >
        <div className="fa-mini-header">
          <div className="fa-mini-title-wrap">
            <div className="fa-mini-badges">
              {laneLabel ? <Badge variant="outline">{laneLabel}</Badge> : null}
              <Badge variant="secondary">{badge}</Badge>
            </div>
            <div className="fa-mini-entity">{title}</div>
            {subtitle ? <div className="fa-mini-sub">{subtitle}</div> : null}
          </div>
          <div className="fa-mini-head-actions">
            <button
              type="button"
              className="fa-btn-expand"
              onClick={() => openModalTarget(miniTarget)}
              title="放大为大弹窗查看完整详情"
            >
              展开详情 ⤢
            </button>
            <button
              type="button"
              className="fa-mini-close"
              onClick={() => setMiniTarget(null)}
              aria-label="关闭概述卡"
              title="关闭 (Esc)"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        </div>

        <div className="fa-mini-body" onClick={() => openModalTarget(miniTarget)} title="点击展开完整详情">
          {plain ? (
            <div className="fa-plain-box fa-plain-box-compact">
              <span className="fa-plain-tag">{miniTarget.type === "lane" ? "阶段职责" : "大白话"}</span>
              {plain}
            </div>
          ) : null}
          {laneTarget && (laneTarget.inputs || laneTarget.outputs) ? (
            <div className="fa-mini-io-grid">
              {laneTarget.inputs ? (
                <div className="fa-mini-io-row fa-mini-io-in">
                  <span className="fa-mini-io-tag">输入</span>
                  <span className="fa-mini-io-text">{laneTarget.inputs}</span>
                </div>
              ) : null}
              {laneTarget.outputs ? (
                <div className="fa-mini-io-row fa-mini-io-out">
                  <span className="fa-mini-io-tag">输出</span>
                  <span className="fa-mini-io-text">{laneTarget.outputs}</span>
                </div>
              ) : null}
            </div>
          ) : null}
          {laneTarget && laneTarget.flow && laneTarget.flow.length > 0 ? (
            <div className="fa-mini-steps-wrap">
              <div className="fa-mini-steps-hd">
                <span>核心步骤（{laneTarget.flow.length} 步）</span>
                <span>点右侧直达节点</span>
              </div>
              {laneTarget.flow.slice(0, 6).map((raw, idx) => {
                const s = typeof raw === "string" ? { text: raw } : raw
                const targetNode = s.nodeRef ? nodeMap.get(s.nodeRef) : undefined
                return (
                  <div key={idx} className="fa-mini-step-item">
                    <span className="fa-mini-step-num">{idx + 1}.</span>
                    {s.tag ? <span className="fa-mini-step-tag">{s.tag}</span> : null}
                    <span className="fa-mini-step-txt">{s.text}</span>
                    {targetNode ? (
                      <button
                        type="button"
                        className="fa-mini-step-go"
                        onClick={(e) => {
                          e.stopPropagation()
                          openModalTarget({ type: "node", id: targetNode.id })
                        }}
                      >
                        看节点 →
                      </button>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : null}
          {!laneTarget && source ? <div className="fa-mini-src">{source}</div> : null}
          {desc && desc !== plain ? <div className="fa-mini-desc">{desc}</div> : null}
        </div>

        {miniTarget.type === "node" ? (
          <div className="fa-mini-lineage-bar" role="group" aria-label="全链路追踪">
            <button
              type="button"
              className={`fa-lineage-btn ${isLineageForThisNode === "up" ? "fa-lineage-btn-active" : ""}`}
              onClick={() => activateLineage(miniTarget.id, "up")}
              title="高亮所有上游前置节点与有向边"
            >
              ← 上游溯源
            </button>
            <button
              type="button"
              className={`fa-lineage-btn ${isLineageForThisNode === "down" ? "fa-lineage-btn-active" : ""}`}
              onClick={() => activateLineage(miniTarget.id, "down")}
              title="高亮所有下游受影响节点与有向边"
            >
              下游影响 →
            </button>
            <button
              type="button"
              className={`fa-lineage-btn ${isLineageForThisNode === "both" ? "fa-lineage-btn-active" : ""}`}
              onClick={() => activateLineage(miniTarget.id, "both")}
              title="高亮完整上下游有向链路"
            >
              <ArrowLeftRightIcon className="size-3" />
              <span>全链路</span>
            </button>
            {lineageState ? (
              <button
                type="button"
                className="fa-lineage-btn fa-lineage-btn-clear"
                onClick={() => {
                  setLineageState(null)
                  setHighlightedNodeIds(null)
                }}
              >
                清除
              </button>
            ) : null}
          </div>
        ) : null}

        {hasFooterActions ? (
          <div className="fa-mini-actions">
            {(miniTarget.type === "node" || miniTarget.type === "lane") && qEntCount > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => openModalTarget({ type: miniTarget.type, id: miniTarget.id, tab: "entities" })}
              >
                实体 ({qEntCount})
              </Button>
            ) : null}
            {(miniTarget.type === "node" || miniTarget.type === "lane") && qCfgCount > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => openModalTarget({ type: miniTarget.type, id: miniTarget.id, tab: "configs" })}
              >
                配置 ({qCfgCount})
              </Button>
            ) : null}
            {(miniTarget.type === "node" || miniTarget.type === "lane") && qEnmCount > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => openModalTarget({ type: miniTarget.type, id: miniTarget.id, tab: "enums" })}
              >
                枚举 ({qEnmCount})
              </Button>
            ) : null}
            {prevMiniLane ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  focusLane(prevMiniLane.id)
                  setMiniTarget({ type: "lane", id: prevMiniLane.id })
                }}
              >
                ← {prevMiniLane.shortLabel || prevMiniLane.label}
              </Button>
            ) : null}
            {nextMiniLane ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  focusLane(nextMiniLane.id)
                  setMiniTarget({ type: "lane", id: nextMiniLane.id })
                }}
              >
                {nextMiniLane.shortLabel || nextMiniLane.label} →
              </Button>
            ) : null}
            {drillFlowId && onDrillDownFlow ? (
              <Button type="button" size="sm" variant="secondary" onClick={() => onDrillDownFlow(drillFlowId!)}>
                <CornerDownRightIcon />
                <span>{drillCategory === "architecture" ? "进入局部架构" : "进入子流程"}</span>
              </Button>
            ) : null}
            {refItemId && onOpenMirrorItem ? (
              <Button type="button" size="sm" variant="outline" onClick={() => onOpenMirrorItem(refItemId!)}>
                <ArrowUpRightIcon />
                <span>蓝图资产</span>
              </Button>
            ) : null}
            <span className="fa-mini-hint">
              {laneTarget ? `共 ${laneTarget.flow?.length ?? 0} 步 · ${laneNodeCount} 个环节` : "双击画布元素直达详情"}
            </span>
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div ref={shellRef} className={`fa-shell ${fullscreen ? "fa-shell-fullscreen" : ""}`} data-testid="flow-atlas-shell">
      {/* Floating Top HUD */}
      <div ref={topHudRef} className="fa-hud-top" data-fa-hud="1">
        {fullscreen && spec.meta?.title ? (
          <div className="fa-hud-title">
            <div className="fa-hud-title-name">{spec.meta.title}</div>
            {spec.meta.subtitle ? <div className="fa-hud-title-sub">{spec.meta.subtitle}</div> : null}
          </div>
        ) : null}

        {!(compact && !fullscreen) ? (
          <div className="fa-hud-index">
            <div className="fa-stat-pills">
              <button
                type="button"
                className={`fa-pill ${activeCat === "all" ? "fa-pill-active" : ""}`}
                onClick={() => {
                  setActiveCat("all")
                  setSearchOpen(true)
                }}
              >
                全部 <span>{conceptCounts.all ?? 0}</span>
              </button>
              {Object.entries(catConfig).map(([key, cfg]) => (
                <button
                  key={key}
                  type="button"
                  className={`fa-pill ${activeCat === key ? "fa-pill-active" : ""}`}
                  onClick={() => {
                    setActiveCat(key)
                    setSearchOpen(true)
                  }}
                >
                  {cfg.label} <span>{conceptCounts[key] ?? 0}</span>
                </button>
              ))}
            </div>

            <div className="fa-search-box">
              <input
                ref={searchInputRef}
                type="text"
                className="fa-search-input"
                value={searchQuery}
                onFocus={() => setSearchOpen(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value)
                  setSearchOpen(true)
                }}
                placeholder="搜索节点、服务或概念 (/)"
                aria-label="搜索图谱全部元素"
                autoComplete="off"
              />
            <span className="fa-search-caret">▾</span>
            {searchOpen ? (
              <div className="fa-search-dropdown">
                <div className="fa-search-head">
                  <span>匹配 {unifiedSearch.total} 项</span>
                  <button
                    type="button"
                    className="fa-tool-btn"
                    onClick={() => setSearchOpen(false)}
                  >
                    关闭
                  </button>
                </div>
                {unifiedSearch.total === 0 ? (
                  <div className="py-3 text-center text-xs text-muted-foreground">无匹配元素</div>
                ) : (
                  <>
                    {unifiedSearch.nodes.length > 0 ? (
                      <div className="fa-search-group">
                        <div className="fa-search-group-label">节点 ({unifiedSearch.nodes.length})</div>
                        {unifiedSearch.nodes.map((n) => (
                          <button
                            key={`sn-${n.id}`}
                            type="button"
                            className="fa-search-item"
                            onClick={() => {
                              setSearchOpen(false)
                              setLineageState(null)
                              setActiveConceptId(null)
                              focusNodes([n.id])
                              setMiniTarget({ type: "node", id: n.id })
                            }}
                          >
                            <div className="fa-search-item-row">
                              <span className="fa-cat-tag">{kindLabel(n.kind)}</span>
                              <span className="fa-search-name">{n.entity}</span>
                              {n.name && n.name !== n.entity ? <span className="fa-search-alias">{n.name}</span> : null}
                            </div>
                            {n.plain || n.subtitle ? (
                              <span className="fa-search-plain">{n.plain || n.subtitle}</span>
                            ) : null}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {unifiedSearch.services.length > 0 ? (
                      <div className="fa-search-group">
                        <div className="fa-search-group-label">服务边界 ({unifiedSearch.services.length})</div>
                        {unifiedSearch.services.map((s) => (
                          <button
                            key={`ss-${s.id}`}
                            type="button"
                            className="fa-search-item"
                            onClick={() => {
                              setSearchOpen(false)
                              setLineageState(null)
                              setActiveConceptId(null)
                              setShowServices(true)
                              const rect = computeServiceRect(s, effectiveNodeMap)
                              if (rect) {
                                fitRect({ x: rect.x - 40, y: rect.y - 32, w: rect.w + 80, h: rect.h + 64 })
                              } else if (s.nodes.length > 0) {
                                focusNodes(s.nodes)
                              }
                              setHighlightedNodeIds(s.nodes.length > 0 ? new Set(s.nodes) : null)
                              setMiniTarget({ type: "service", id: s.id })
                            }}
                          >
                            <div className="fa-search-item-row">
                              <span className="fa-cat-tag">服务</span>
                              <span className="fa-search-name">{s.name}</span>
                              {s.tag ? <span className="fa-search-alias">{s.tag}</span> : null}
                            </div>
                            {s.desc ? <span className="fa-search-plain">{s.desc}</span> : null}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {unifiedSearch.edges.length > 0 ? (
                      <div className="fa-search-group">
                        <div className="fa-search-group-label">连线 ({unifiedSearch.edges.length})</div>
                        {unifiedSearch.edges.map((e) => (
                          <button
                            key={`se-${e.id}`}
                            type="button"
                            className="fa-search-item"
                            onClick={() => {
                              setSearchOpen(false)
                              setLineageState(null)
                              setActiveConceptId(null)
                              focusNodes([e.from, e.to])
                              setMiniTarget({ type: "edge", id: e.id })
                            }}
                          >
                            <div className="fa-search-item-row">
                              <span className="fa-cat-tag">连线</span>
                              <span className="fa-search-name">{e.label || e.name || `${e.from} → ${e.to}`}</span>
                              <span className="fa-search-alias">{`${e.from}→${e.to}`}</span>
                            </div>
                            {e.plain || e.desc ? <span className="fa-search-plain">{e.plain || e.desc}</span> : null}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {unifiedSearch.lanes.length > 0 ? (
                      <div className="fa-search-group">
                        <div className="fa-search-group-label">泳道 ({unifiedSearch.lanes.length})</div>
                        {unifiedSearch.lanes.map((l) => (
                          <button
                            key={`sl-${l.id}`}
                            type="button"
                            className="fa-search-item"
                            onClick={() => {
                              setSearchOpen(false)
                              focusLane(l.id)
                              if (hasLaneDetail(l)) setMiniTarget({ type: "lane", id: l.id })
                            }}
                          >
                            <div className="fa-search-item-row">
                              <span className="fa-cat-tag">泳道</span>
                              <span className="fa-search-name">{l.label}</span>
                              {l.shortLabel ? <span className="fa-search-alias">{l.shortLabel}</span> : null}
                            </div>
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {unifiedSearch.concepts.length > 0 ? (
                      <div className="fa-search-group">
                        {unifiedSearch.hasQuery ? (
                          <div className="fa-search-group-label">概念 ({unifiedSearch.concepts.length})</div>
                        ) : null}
                        {unifiedSearch.concepts.slice(0, 50).map((c) => {
                          const cStyle = catConfig[c.cat]
                          return (
                            <button
                              key={c.id}
                              type="button"
                              className="fa-search-item"
                              onClick={() => selectConcept(c.id)}
                            >
                              <div className="fa-search-item-row">
                                <span
                                  className="fa-cat-tag"
                                  style={cssVars({ "--fa-cat-bg": cStyle?.bg, "--fa-cat-fg": cStyle?.fg })}
                                >
                                  {cStyle?.label ?? c.cat}
                                </span>
                                <span className="fa-search-name">{c.name}</span>
                                {c.alias ? <span className="fa-search-alias">{c.alias}</span> : null}
                              </div>
                              {c.plain ? <span className="fa-search-plain">{c.plain}</span> : null}
                            </button>
                          )
                        })}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}
          </div>

          {effectiveHighlightedNodes || activeConceptId || activeLineage ? (
            <button type="button" className="fa-btn-clear" onClick={clearHighlight}>
              {activeLineage ? (
                <span className="inline-flex items-center gap-1">
                  <GitPullRequestArrowIcon className="size-3" />
                  <span>退出追踪 ({activeLineage.nodeIds.size})</span>
                </span>
              ) : (
                "清除高亮"
              )}
            </button>
          ) : null}
        </div>
        ) : null}

        <div className="fa-hud-tools">
          <button
            type="button"
            className="fa-tool-btn fa-tool-btn-icon"
            onClick={() => zoomAtCenter(1 / 1.16)}
            aria-label="缩小"
            title="缩小"
          >
            <ZoomOutIcon />
          </button>
          <span className="fa-zoom-val">{Math.round(scale * 100)}%</span>
          <button
            type="button"
            className="fa-tool-btn fa-tool-btn-icon"
            onClick={() => zoomAtCenter(1.16)}
            aria-label="放大"
            title="放大"
          >
            <ZoomInIcon />
          </button>
          <button type="button" className="fa-tool-btn" onClick={fitToViewport} aria-label="适配画布" title="全图适配">
            <ScanIcon />
            <span>全图</span>
          </button>

          {spec.logicExplainers && spec.logicExplainers.length > 0 ? (
            <>
              <span className="fa-hud-sep" />
              <button
                type="button"
                className="fa-tool-btn fa-tool-btn-logic"
                onClick={() => setLogicOpen(true)}
                title="拆解画布背后的核心隐形机制与实例推演"
              >
                <SparklesIcon />
                <span>核心逻辑解读 ✦</span>
              </button>
            </>
          ) : null}

          {hasNonMainlineNodes ? (
            <button
              type="button"
              className={`fa-tool-btn ${mainlineOnly ? "fa-tool-btn-active" : ""}`}
              onClick={() => setMainlineOnly((v) => !v)}
              title="一键淡化配置与旁路节点，聚焦核心主线"
            >
              <FilterIcon />
              <span>仅看主线</span>
            </button>
          ) : null}

          {!(compact && !fullscreen) && nodeQuickMap.size > 0 ? (
            <button
              type="button"
              className={`fa-tool-btn ${showQuickIcons ? "fa-tool-btn-active" : ""}`}
              onClick={() => setShowQuickIcons((v) => !v)}
              title="显隐节点右上角实体/配置/枚举快捷徽章"
            >
              <LayersIcon />
              <span>快捷图标</span>
            </button>
          ) : null}

          {isArchDiagram && hasFeedbackEdges ? (
            <button
              type="button"
              className={`fa-tool-btn ${showFeedbackEdges ? "fa-tool-btn-active" : ""}`}
              onClick={() => setShowFeedbackEdges((v) => !v)}
              title="显示或隐藏跨层回流/控制反馈虚线"
            >
              {showFeedbackEdges ? <EyeIcon /> : <EyeOffIcon />}
              <span>回流线</span>
            </button>
          ) : null}

          <button
            type="button"
            className={`fa-tool-btn ${showServices ? "fa-tool-btn-active" : ""}`}
            onClick={() => setShowServices((v) => !v)}
            title="显示或隐藏服务虚线边界"
          >
            {showServices ? <EyeIcon /> : <EyeOffIcon />}
            <span>服务边界</span>
          </button>

          {!(compact && !fullscreen) ? (
            <>
              <button
                type="button"
                className={`fa-tool-btn ${minimapOpen ? "fa-tool-btn-active" : ""}`}
                onClick={() => setMinimapOpen((v) => !v)}
                aria-label={minimapOpen ? "收起小地图" : "展开小地图"}
                title={minimapOpen ? "收起小地图" : "展开小地图"}
              >
                <MapIcon />
                <span>小地图</span>
              </button>

              <span className="fa-hud-sep" />
              <button
                type="button"
                className="fa-tool-btn"
                onClick={handleExportSvg}
                aria-label="导出 SVG"
                title="导出高清矢量 SVG"
              >
                <DownloadIcon />
                <span>SVG</span>
              </button>
              <button
                type="button"
                className="fa-tool-btn"
                disabled={exportingPng}
                onClick={() => void handleExportPng()}
                aria-label="导出 PNG"
                title="导出 2x 高清 PNG"
              >
                <ImageIcon />
                <span>{exportingPng ? "导出中…" : "PNG"}</span>
              </button>

              <span className="fa-hud-sep" />
            </>
          ) : null}
          <button
            type="button"
            className={`fa-tool-btn ${fullscreen ? "fa-tool-btn-active" : ""}`}
            onClick={() => setFullscreen((v) => !v)}
            aria-label={fullscreen ? "退出全屏" : "全屏查看"}
            title={fullscreen ? "退出全屏 (Esc)" : "全屏查看"}
          >
            {fullscreen ? <Minimize2Icon /> : <Maximize2Icon />}
            <span>{fullscreen ? "退出全屏" : "全屏"}</span>
          </button>
        </div>
      </div>

      {/* Interactive SVG Viewport (full-bleed inside shell) */}
      <div
        ref={viewportRef}
        className={`fa-viewport ${dragging ? "fa-viewport-dragging" : ""}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerUp}
        onClick={(e) => {
          if (dragMovedRef.current) return
          if (!(e.target as HTMLElement).closest("[data-fa-interactive='1']")) {
            setSearchOpen(false)
            setMiniTarget(null)
          }
        }}
      >
        <svg
          ref={svgRef}
          className={`fa-svg ${mainlineOnly ? "fa-mainline-only" : ""}`}
          role="img"
          aria-label={spec.meta?.title || "Flow Atlas"}
        >
          <defs>
            <marker id="fa-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="fa-arrow-default" />
            </marker>
            <marker id="fa-arrow-teal" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="fa-arrow-teal" />
            </marker>
            <marker id="fa-arrow-orange" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="fa-arrow-orange" />
            </marker>
            <marker id="fa-arrow-blue" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="fa-arrow-blue" />
            </marker>
            <marker id="fa-arrow-indigo" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="fa-arrow-indigo" />
            </marker>
            <marker id="fa-arrow-green" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="fa-arrow-green" />
            </marker>
            <marker id="fa-arrow-purple" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="fa-arrow-purple" />
            </marker>
            <marker id="fa-arrow-pink" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="fa-arrow-pink" />
            </marker>
            {customEdgeMarkers.map((m) => (
              <marker
                key={m.id}
                id={m.id}
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={m.color} />
              </marker>
            ))}
          </defs>

          <g data-fa-world="1" transform={`translate(${tx.toFixed(1)}, ${ty.toFixed(1)}) scale(${scale.toFixed(4)})`}>
            {/* 0. Top Spine Stage Pills & Connectors */}
            {spineRects.map((sp, idx) => {
              const laneRef = sp.lane ? laneMap.get(sp.lane) : undefined
              const spBg = sp.bg ?? laneRef?.bg
              const spFg = sp.fg
                ? sp.fg
                : laneRef && (laneRef.badgeFg || laneRef.badgeBg || laneRef.border)
                  ? pickReadableFg(
                      spBg ?? "#f8fafc",
                      [laneRef.badgeFg, laneRef.badgeBg, laneRef.border, "#1d4ed8"],
                      "#1e293b",
                      3.0,
                    )
                  : undefined
              const showSpineDetailBtn = Boolean(laneRef && hasLaneDetail(laneRef) && sp.rect.w >= 200)
              const spVars = cssVars({
                "--fa-spec-bg": spBg,
                "--fa-spec-bd": sp.border ?? laneRef?.border,
                "--fa-spec-fg": spFg,
              })
              const textBudgetW = sp.rect.w - (showSpineDetailBtn ? 96 : 24)
              const titleFit = fitTextToWidth(sp.displayTitle, textBudgetW, 12, 10)
              const subFit = sp.sub ? fitTextToWidth(sp.sub, textBudgetW, 10.5, 9) : null
              const nextSp = spineRects[idx + 1]
              const arrowY = sp.rect.y + sp.rect.h / 2
              const dbw = 66
              const dbh = 22
              const dbx = sp.rect.x + sp.rect.w - dbw - 10
              const dby = sp.rect.y + (sp.rect.h - dbh) / 2
              return (
                <React.Fragment key={`spine-${idx}`}>
                  <g
                    className="fa-spine-group"
                    data-fa-interactive="1"
                    style={spVars}
                    onClick={() => {
                      if (dragMovedRef.current) return
                      if (sp.lane) {
                        focusLane(sp.lane)
                        if (laneRef && hasLaneDetail(laneRef)) {
                          setMiniTarget({ type: "lane", id: sp.lane })
                        }
                      }
                    }}
                  >
                    <title>{sp.sub ? `${sp.displayTitle} — ${sp.sub}` : sp.displayTitle}</title>
                    <rect
                      x={sp.rect.x}
                      y={sp.rect.y}
                      width={sp.rect.w}
                      height={sp.rect.h}
                      rx={12}
                      className="fa-spine-pill"
                    />
                    {subFit ? (
                      <>
                        <text
                          x={sp.rect.x + 14}
                          y={sp.rect.y + 20}
                          fontSize={titleFit.fontSize}
                          className="fa-spine-title"
                        >
                          {titleFit.text}
                        </text>
                        <text
                          x={sp.rect.x + 14}
                          y={sp.rect.y + 36}
                          fontSize={subFit.fontSize}
                          className="fa-spine-sub"
                        >
                          {subFit.text}
                        </text>
                      </>
                    ) : (
                      <text
                        x={sp.rect.x + (showSpineDetailBtn ? (sp.rect.w - dbw - 12) / 2 : sp.rect.w / 2)}
                        y={sp.rect.y + sp.rect.h / 2 + 4.5}
                        fontSize={titleFit.fontSize}
                        textAnchor="middle"
                        className="fa-spine-title"
                      >
                        {titleFit.text}
                      </text>
                    )}
                    {showSpineDetailBtn && sp.lane ? (
                      <g
                        className="fa-spine-detail-btn"
                        data-fa-interactive="1"
                        data-open-lane={sp.lane}
                        onPointerDown={(e) => {
                          e.stopPropagation()
                          cancelPendingDragReset()
                          dragMovedRef.current = false
                        }}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (dragMovedRef.current) return
                          focusLane(sp.lane!)
                          openModalTarget({ type: "lane", id: sp.lane!, tab: "detail" })
                        }}
                      >
                        <title>查看该阶段完整详情（输入 / 输出 / 步骤）</title>
                        <rect
                          x={dbx}
                          y={dby}
                          width={dbw}
                          height={dbh}
                          rx={7}
                          className="fa-spine-detail-btn-rect"
                        />
                        <text
                          x={dbx + dbw / 2}
                          y={dby + 14.5}
                          textAnchor="middle"
                          className="fa-spine-detail-btn-text"
                        >
                          详情 ↗
                        </text>
                      </g>
                    ) : null}
                  </g>
                  {nextSp && nextSp.rect.x > sp.rect.x + sp.rect.w + 4 ? (
                    <line
                      x1={sp.rect.x + sp.rect.w + 3}
                      y1={arrowY}
                      x2={nextSp.rect.x - 4}
                      y2={arrowY}
                      className="fa-spine-arrow"
                      markerEnd="url(#fa-arrow)"
                    />
                  ) : null}
                </React.Fragment>
              )
            })}

            {/* 1. Swimlanes (flow, collapsible) or Nested Layers & Domain Zones (architecture) */}
            {orderedLanes.map(({ lane, depth }) => {
              const isNestedZone = depth > 0
              const isInfraBar = lane.role === "infra"
              const isLayerBand = lane.role === "layer"
              const canCollapseLane = !isArchDiagram && !isNestedZone && !isInfraBar && !isLayerBand
              const isCollapsed = canCollapseLane && collapsedLanes.has(lane.id)
              const laneNodeCount = collapseState.laneNodeCounts.get(lane.id) ?? 0
              const laneH = isCollapsed ? Math.min(lane.h, 96) : lane.h
              const laneVars = cssVars({
                "--fa-spec-bg": lane.bg,
                "--fa-spec-bd": lane.border,
                "--fa-spec-badge-bg": lane.badgeBg,
                "--fa-spec-badge-fg": lane.badgeFg,
              })
              const laneDetailed = hasLaneDetail(lane)
              const showLaneInfoIcon = laneDetailed && !isNestedZone
              const isLaneActive = miniTarget?.type === "lane" && miniTarget.id === lane.id
              const labelMaxW = Math.max(
                80,
                lane.w - (canCollapseLane && laneNodeCount > 0 ? 72 : isNestedZone ? 30 : 38) - (showLaneInfoIcon ? 24 : 0),
              )
              const labelFit = fitTextToWidth(lane.label, labelMaxW, isNestedZone ? 11.5 : 12, 9.5)
              const bw = Math.min(
                lane.w - (canCollapseLane && laneNodeCount > 0 ? 58 : isNestedZone ? 26 : 34),
                Math.max(84, Math.ceil(estTextWidth(labelFit.text, labelFit.fontSize) + 24 + (showLaneInfoIcon ? 24 : 0))),
              )
              const inlineSubMaxW = lane.w - bw - (isNestedZone ? 40 : 48)
              const stackedSub = Boolean(lane.subtitle && inlineSubMaxW < 88)
              const subFit = lane.subtitle
                ? fitTextToWidth(
                    lane.subtitle,
                    stackedSub ? Math.max(80, lane.w - 32) : inlineSubMaxW,
                    stackedSub ? 9.8 : 10.5,
                    8.5,
                  )
                : null
              const rectClass = [
                isInfraBar
                  ? "fa-lane-rect fa-infra-rect"
                  : isNestedZone
                    ? "fa-lane-rect fa-zone-nested-rect"
                    : isLayerBand
                      ? "fa-lane-rect fa-layer-band-rect"
                      : "fa-lane-rect",
                isLaneActive ? "fa-lane-active" : "",
              ]
                .filter(Boolean)
                .join(" ")
              const rx = isNestedZone || isInfraBar ? 14 : 18
              const badgeX = lane.x + (isNestedZone ? 14 : 18)
              const badgeY = lane.y + (isNestedZone ? 10 : 12)
              const badgeH = isNestedZone ? 24 : 26
              const infoCx = badgeX + bw - 13
              const infoCy = badgeY + badgeH / 2
              const labelTx = showLaneInfoIcon ? badgeX + (bw - 20) / 2 : badgeX + bw / 2
              const btnX = lane.x + lane.w - 34
              const btnY = lane.y + 15
              return (
                <g key={lane.id} style={laneVars} data-lane-role={lane.role ?? "stage"} data-lane-depth={depth}>
                  <rect x={lane.x} y={lane.y} width={lane.w} height={laneH} rx={rx} className={rectClass} />
                  {isLayerBand ? (
                    <rect
                      x={lane.x}
                      y={lane.y + 12}
                      width={4}
                      height={Math.max(16, laneH - 24)}
                      rx={2}
                      className="fa-layer-accent"
                    />
                  ) : null}
                  <g
                    className={`fa-lane-badge-group ${isLaneActive ? "fa-lane-badge-active" : ""}`}
                    data-fa-interactive="1"
                    data-lane-id={lane.id}
                    onPointerDown={(e) => {
                      e.stopPropagation()
                      cancelPendingDragReset()
                      dragMovedRef.current = false
                    }}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (dragMovedRef.current) return
                      focusLane(lane.id)
                      setMiniTarget({ type: "lane", id: lane.id })
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      openModalTarget({ type: "lane", id: lane.id, tab: "detail" })
                    }}
                  >
                    <title>
                      {laneDetailed
                        ? `点击查看「${lane.label}」阶段详情卡片（双击展开完整弹窗）`
                        : `点击聚焦「${lane.label}」`}
                    </title>
                    <rect x={badgeX} y={badgeY} width={bw} height={badgeH} rx={badgeH / 2} className="fa-lane-badge" />
                    <text
                      x={labelTx}
                      y={badgeY + (isNestedZone ? 15.5 : 17)}
                      fontSize={labelFit.fontSize}
                      textAnchor="middle"
                      className="fa-lane-label"
                    >
                      {labelFit.text}
                    </text>
                    {showLaneInfoIcon ? (
                      <>
                        <circle cx={infoCx} cy={infoCy} r={7} className="fa-lane-info-circle" />
                        <text x={infoCx} y={infoCy + 3.5} textAnchor="middle" className="fa-lane-info-text">
                          i
                        </text>
                      </>
                    ) : null}
                  </g>
                  {subFit ? (
                    <text
                      x={stackedSub ? badgeX + 4 : badgeX + bw + 12}
                      y={stackedSub ? badgeY + badgeH + 14 : badgeY + (isNestedZone ? 15.5 : 17)}
                      fontSize={subFit.fontSize}
                      className="fa-lane-sub"
                    >
                      {subFit.text}
                    </text>
                  ) : null}
                  {canCollapseLane && laneNodeCount > 0 ? (
                    <g
                      className="fa-collapse-btn"
                      data-fa-interactive="1"
                      onPointerDown={(e) => {
                        e.stopPropagation()
                        cancelPendingDragReset()
                        dragMovedRef.current = false
                      }}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (dragMovedRef.current) return
                        toggleLaneCollapse(lane.id)
                      }}
                    >
                      <title>{isCollapsed ? `展开泳道（含 ${laneNodeCount} 个节点）` : "折叠此泳道"}</title>
                      <rect x={btnX} y={btnY} width={20} height={20} rx={6} className="fa-collapse-btn-rect" />
                      <text x={btnX + 10} y={btnY + 14} textAnchor="middle" className="fa-collapse-btn-text">
                        {isCollapsed ? "+" : "−"}
                      </text>
                    </g>
                  ) : null}
                  {isCollapsed ? (
                    <g
                      className="fa-collapse-btn"
                      data-fa-interactive="1"
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleLaneCollapse(lane.id)
                      }}
                    >
                      <rect
                        x={lane.x + 18}
                        y={lane.y + 52}
                        width={Math.min(lane.w - 36, 168)}
                        height={28}
                        rx={8}
                        className="fa-collapsed-pill"
                      />
                      <text x={lane.x + 30} y={lane.y + 70} className="fa-collapsed-pill-text">
                        已折叠 {laneNodeCount} 个节点 · 点击展开
                      </text>
                    </g>
                  ) : null}
                </g>
              )
            })}

            {/* 2. Service dashed boundaries */}
            {showServices
              ? (spec.services ?? []).map((svc) => {
                  const visibleMembers = svc.nodes.filter((id) => !collapseState.hiddenNodeIds.has(id))
                  if (svc.nodes.length > 0 && visibleMembers.length === 0) return null
                  const rect = computeServiceRect(
                    visibleMembers.length > 0 ? { ...svc, nodes: visibleMembers } : svc,
                    effectiveNodeMap,
                  )
                  if (!rect) return null
                  const isActive = miniTarget?.type === "service" && miniTarget.id === svc.id
                  const svcVars = cssVars({
                    "--fa-spec-fill": svc.fill,
                    "--fa-spec-stroke": svc.stroke,
                    "--fa-spec-badge-bg": svc.badgeBg,
                    "--fa-spec-badge-fg": svc.badgeFg,
                  })
                  const maxBadgeW = Math.max(84, rect.w - 16)
                  const nameFit = fitTextToWidth(svc.name, maxBadgeW - 18, 10.5, 9)
                  const badgeW = Math.min(
                    maxBadgeW,
                    Math.max(88, Math.ceil(estTextWidth(nameFit.text, nameFit.fontSize) + 20)),
                  )
                  let bx = rect.x + 10
                  let by = rect.y - 11
                  for (const lane of spec.lanes ?? []) {
                    const lFit = fitTextToWidth(lane.label, Math.max(80, lane.w - 72), 12, 10)
                    const lbw = Math.min(lane.w - 58, Math.max(92, Math.ceil(estTextWidth(lFit.text, lFit.fontSize) + 28)))
                    const lx1 = lane.x + 18
                    const ly1 = lane.y + 14
                    const lx2 = lx1 + lbw
                    const ly2 = ly1 + 26
                    const overlapsX = bx < lx2 + 6 && bx + badgeW > lx1 - 6
                    const overlapsY = by < ly2 + 4 && by + 22 > ly1 - 4
                    if (overlapsX && overlapsY) {
                      const shiftedX = lx2 + 12
                      if (shiftedX + badgeW <= rect.x + rect.w - 8) {
                        bx = shiftedX
                      } else {
                        by = Math.max(by, ly2 + 6)
                      }
                    }
                  }
                  return (
                    <g
                      key={svc.id}
                      style={svcVars}
                      className={`fa-svc-group ${isActive ? "fa-svc-active" : ""}`}
                    >
                      <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} rx={14} className="fa-svc-rect" />
                      <g
                        className="fa-svc-badge-group"
                        data-fa-interactive="1"
                        onClick={() => {
                          if (dragMovedRef.current) return
                          setMiniTarget({ type: "service", id: svc.id })
                        }}
                        onDoubleClick={() => openModalTarget({ type: "service", id: svc.id })}
                      >
                        <title>{svc.name}</title>
                        <rect x={bx} y={by} width={badgeW} height={22} rx={10} className="fa-svc-badge" />
                        <text
                          x={bx + badgeW / 2}
                          y={by + 14.5}
                          fontSize={nameFit.fontSize}
                          textAnchor="middle"
                          className="fa-svc-label"
                        >
                          {nameFit.text}
                        </text>
                      </g>
                    </g>
                  )
                })
              : null}

            {/* 3. Edge paths (rendered beneath nodes; edge labels rendered on top of nodes) */}
            {renderedEdges.map(({ edge, d }) => {
              const isFeedbackEdge =
                edge.edgeKind === "feedback" ||
                (isArchDiagram && edge.edgeKind === "control" && Boolean(edge.dashed))
              if (isArchDiagram && !showFeedbackEdges && isFeedbackEdge) return null
              const isLineageHit = activeLineage !== null && activeLineage.edgeIds.has(edge.id)
              const isDimmed = activeLineage !== null
                ? !isLineageHit
                : effectiveHighlightedNodes !== null &&
                  !effectiveHighlightedNodes.has(edge.from) &&
                  !effectiveHighlightedNodes.has(edge.to)
              const isFocusConnected =
                focusedNodeId !== null && (edge.from === focusedNodeId || edge.to === focusedNodeId)
              const isFocusMuted = focusedNodeId !== null && !isFocusConnected
              const isSecondaryArchEdge =
                isArchDiagram &&
                !isFocusConnected &&
                (edge.edgeKind === "async" || edge.edgeKind === "control" || edge.edgeKind === "feedback")
              const isActive = miniTarget?.type === "edge" && miniTarget.id === edge.id
              const isEdgeMainline = mainlineNodeIds.has(edge.from) && mainlineNodeIds.has(edge.to)
              const color = effectiveEdgeColor(edge)
              const markerId = resolveEdgeMarkerId(color)
              const branchClass =
                edge.branchKind && edge.branchKind !== "normal" ? `fa-edge-${edge.branchKind}` : ""
              const dashArray =
                edge.dashed || edge.edgeKind === "feedback" || edge.edgeKind === "async"
                  ? "5 4"
                  : edge.branchKind === "fallback"
                    ? "6 4"
                    : edge.branchKind === "error"
                      ? "4 3"
                      : edge.branchKind === "async"
                        ? "6 4"
                        : undefined
              return (
                <g
                  key={edge.id}
                  data-fa-interactive="1"
                  style={cssVars({ "--fa-spec-color": color })}
                  className={[
                    "fa-edge-group",
                    branchClass,
                    isDimmed ? "fa-dimmed" : "",
                    isActive ? "fa-edge-active" : "",
                    isLineageHit ? "fa-edge-lineage" : "",
                    isEdgeMainline ? "fa-is-mainline" : "",
                    isFocusConnected ? "fa-edge-focus" : "",
                    isFocusMuted ? "fa-edge-muted" : "",
                    isSecondaryArchEdge ? "fa-edge-secondary" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() => {
                    if (dragMovedRef.current) return
                    setMiniTarget({ type: "edge", id: edge.id })
                  }}
                  onDoubleClick={() => openModalTarget({ type: "edge", id: edge.id })}
                >
                  <path d={d} className="fa-edge-hit" />
                  <path
                    d={d}
                    className="fa-edge-path"
                    strokeDasharray={dashArray}
                    markerStart={edge.bidirectional ? `url(#${markerId})` : undefined}
                    markerEnd={`url(#${markerId})`}
                  />
                </g>
              )
            })}

            {/* 4. Nodes (containers sorted by nesting depth first, leaf nodes on top) */}
            {orderedNodes.map((node) => {
              const isDimmed =
                (effectiveHighlightedNodes !== null && !effectiveHighlightedNodes.has(node.id)) ||
                (focusedPeerIds !== null && !focusedPeerIds.has(node.id))
              const isHit = effectiveHighlightedNodes !== null && effectiveHighlightedNodes.has(node.id)
              const isSelected = miniTarget?.type === "node" && miniTarget.id === node.id
              const isDraggingThisNode = nodeDrag?.nodeId === node.id
              const isContainerCollapsed = Boolean(node.container && collapsedContainers.has(node.id))
              const containerChildCount = collapseState.containerChildCounts.get(node.id) ?? 0
              const kind = node.kind || "process"
              const isMilestone = Boolean(node.milestone)
              const visualTone = isMilestone ? "milestone" : kind
              const quick = nodeQuickMap.get(node.id)
              const quickTotal =
                (quick?.entities.length ?? 0) + (quick?.configs.length ?? 0) + (quick?.enums.length ?? 0)
              const isNodeMainline = mainlineNodeIds.has(node.id)
              const hasDrill = Boolean(node.drillDownFlowId && onDrillDownFlow)
              const drillInfo = node.drillDownFlowId ? drillDownFlows[node.drillDownFlowId] : undefined
              const drillBadgeText = drillInfo?.category === "architecture" ? "↘ 子架构" : "↘ 子流程"
              const rx = node.container || kind === "hub" || isMilestone ? 14 : 11
              const rectClass = [
                "fa-node-box",
                isMilestone ? "fa-node-milestone" : `fa-node-rect-${kind}`,
              ].join(" ")

              const refStatus = node.refItemId ? resolvedItems[node.refItemId]?.status : undefined
              const refVerifiedAt = node.refItemId ? resolvedItems[node.refItemId]?.verified_at : undefined
              const iconGlyph = resolveNodeIconGlyph(node.icon)
              const displayEntity = iconGlyph ? `${iconGlyph} ${node.entity}` : node.entity
              const metricEntries = node.metrics ? Object.entries(node.metrics).filter(([k, v]) => k && v) : []

              const innerMaxW = Math.max(48, node.w - (node.container ? 44 : 22))
              const cx = node.x + node.w / 2
              const titleBase = node.container ? 12.5 : node.subtitle ? 12 : 11.5
              const titleFit = fitTextToWidth(displayEntity, innerMaxW, titleBase, 9.5)

              const containerSubText = node.container ? (node.subtitle || node.name || "") : ""
              const containerSubFit = containerSubText
                ? fitTextToWidth(containerSubText, innerMaxW, 10, 8.5)
                : null

              const hasLeafSubPill = !node.container && Boolean(node.subtitle) && node.h >= 46
              const subPillFit = hasLeafSubPill
                ? fitTextToWidth(node.subtitle!, Math.max(40, node.w - 24), 10, 8.5)
                : null
              const subPillW = subPillFit
                ? Math.min(node.w - 14, Math.max(64, Math.ceil(estTextWidth(subPillFit.text, subPillFit.fontSize) + 16)))
                : 0

              const showLeafNameFallback =
                !node.container && !hasLeafSubPill && Boolean(node.name) && node.name !== node.entity && node.h >= 52
              const leafNameFit = showLeafNameFallback
                ? fitTextToWidth(node.name, innerMaxW, 10.5, 8.5)
                : null

              const tooltipParts = [
                node.entity,
                node.name,
                node.subtitle,
                refStatus ? `状态：${refStatus}${refVerifiedAt ? ` (${refVerifiedAt})` : ""}` : "",
                ...metricEntries.map(([k, v]) => `${k}: ${v}`),
              ].filter(Boolean)
              const detailBadgeX = node.x + node.w - 36
              const quickBadgeX = detailBadgeX - 36
              const drillBadgeX = showQuickIcons && quickTotal > 0 ? quickBadgeX - 60 : detailBadgeX - 60

              return (
                <g
                  key={node.id}
                  data-fa-interactive="1"
                  data-node-id={node.id}
                  className={[
                    "fa-node-group",
                    editable ? "fa-node-editable" : "",
                    isDraggingThisNode ? "fa-node-dragging" : "",
                    isDimmed ? "fa-dimmed" : "",
                    isHit ? "fa-node-hit" : "",
                    isSelected ? "fa-node-selected" : "",
                    isNodeMainline ? "fa-is-mainline" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onPointerDown={
                    editable
                      ? (e) => {
                          if (e.button !== 0) return
                          e.stopPropagation()
                          cancelPendingDragReset()
                          dragMovedRef.current = false
                          const orig = rawNodeMap.get(node.id) ?? node
                          const nextDrag = {
                            nodeId: node.id,
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                            origX: orig.x,
                            origY: orig.y,
                            curX: orig.x,
                            curY: orig.y,
                            moved: false,
                          }
                          nodeDragRef.current = nextDrag
                          setNodeDrag(nextDrag)
                        }
                      : undefined
                  }
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() => setHoveredNodeId((cur) => (cur === node.id ? null : cur))}
                  onClick={() => {
                    if (dragMovedRef.current) return
                    setMiniTarget({ type: "node", id: node.id })
                  }}
                  onDoubleClick={() => openModalTarget({ type: "node", id: node.id })}
                >
                  <title>{tooltipParts.join(" · ")}</title>
                  <rect x={node.x} y={node.y} width={node.w} height={node.h} rx={rx} className={rectClass} />

                  {/* Hydrated mirror ref status dot (verified / draft / deprecated) */}
                  {refStatus ? (
                    <circle
                      cx={node.x + 11}
                      cy={node.y + 11}
                      r={4.2}
                      className={
                        refStatus === "verified"
                          ? "fa-status-dot-verified"
                          : refStatus === "deprecated"
                            ? "fa-status-dot-deprecated"
                            : "fa-status-dot-draft"
                      }
                    >
                      <title>{`蓝图核实状态：${refStatus}${refVerifiedAt ? ` · ${refVerifiedAt}` : ""}`}</title>
                    </circle>
                  ) : null}

                  {node.container ? (
                    <>
                      <text
                        x={cx}
                        y={node.y + 21}
                        fontSize={titleFit.fontSize}
                        textAnchor="middle"
                        className={`fa-node-title-${visualTone}`}
                      >
                        {titleFit.text}
                      </text>
                      {containerSubFit ? (
                        <text
                          x={cx}
                          y={node.y + 37}
                          fontSize={containerSubFit.fontSize}
                          textAnchor="middle"
                          className={`fa-node-sub-text-${visualTone}`}
                        >
                          {containerSubFit.text}
                        </text>
                      ) : null}
                      {containerChildCount > 0 ? (
                        <g
                          className="fa-collapse-btn"
                          data-fa-interactive="1"
                          onPointerDown={(e) => {
                            e.stopPropagation()
                            cancelPendingDragReset()
                            dragMovedRef.current = false
                          }}
                          onClick={(e) => {
                            e.stopPropagation()
                            if (dragMovedRef.current) return
                            toggleContainerCollapse(node.id)
                          }}
                        >
                          <title>{isContainerCollapsed ? `展开容器（${containerChildCount} 个子节点）` : "折叠此容器"}</title>
                          <rect
                            x={node.x + node.w - 26}
                            y={node.y + 12}
                            width={18}
                            height={18}
                            rx={5}
                            className="fa-collapse-btn-rect"
                          />
                          <text
                            x={node.x + node.w - 17}
                            y={node.y + 24.5}
                            textAnchor="middle"
                            className="fa-collapse-btn-text"
                          >
                            {isContainerCollapsed ? "+" : "−"}
                          </text>
                        </g>
                      ) : null}
                      {isContainerCollapsed ? (
                        <g>
                          <rect
                            x={node.x + 12}
                            y={node.y + 44}
                            width={Math.max(88, node.w - 24)}
                            height={22}
                            rx={6}
                            className="fa-collapsed-pill"
                          />
                          <text
                            x={cx}
                            y={node.y + 58.5}
                            textAnchor="middle"
                            className="fa-collapsed-pill-text"
                          >
                            已折叠 {containerChildCount} 项
                          </text>
                        </g>
                      ) : null}
                    </>
                  ) : subPillFit ? (
                    <>
                      <text
                        x={cx}
                        y={node.y + node.h * 0.4}
                        fontSize={titleFit.fontSize}
                        textAnchor="middle"
                        className={`fa-node-title-${visualTone}`}
                      >
                        {titleFit.text}
                      </text>
                      <rect
                        x={node.x + (node.w - subPillW) / 2}
                        y={node.y + node.h * 0.54}
                        width={subPillW}
                        height={19}
                        rx={6}
                        className={`fa-node-sub-pill-${visualTone}`}
                      />
                      <text
                        x={cx}
                        y={node.y + node.h * 0.54 + 13}
                        fontSize={subPillFit.fontSize}
                        textAnchor="middle"
                        className={`fa-node-sub-text-${visualTone}`}
                      >
                        {subPillFit.text}
                      </text>
                    </>
                  ) : leafNameFit ? (
                    <>
                      <text
                        x={cx}
                        y={node.y + node.h * 0.42}
                        fontSize={titleFit.fontSize}
                        textAnchor="middle"
                        className={`fa-node-title-${visualTone}`}
                      >
                        {titleFit.text}
                      </text>
                      <text
                        x={cx}
                        y={node.y + node.h * 0.72}
                        fontSize={leafNameFit.fontSize}
                        textAnchor="middle"
                        className="fa-node-name"
                      >
                        {leafNameFit.text}
                      </text>
                    </>
                  ) : (
                    <text
                      x={cx}
                      y={node.y + node.h / 2 + 4}
                      fontSize={titleFit.fontSize}
                      textAnchor="middle"
                      className={`fa-node-title-${visualTone}`}
                    >
                      {titleFit.text}
                    </text>
                  )}

                  {/* Optional metrics badges pinned to bottom edge */}
                  {!node.container && metricEntries.length > 0 ? (() => {
                    const summaryText = metricEntries
                      .slice(0, 2)
                      .map(([k, v]) => `${k}:${v}`)
                      .join(" · ")
                    const fit = fitTextToWidth(summaryText, Math.max(54, node.w - 16), 9, 8)
                    const pillW = Math.min(node.w - 12, Math.max(48, Math.ceil(estTextWidth(fit.text, fit.fontSize) + 12)))
                    return (
                      <g>
                        <rect
                          x={node.x + (node.w - pillW) / 2}
                          y={node.y + node.h - 8}
                          width={pillW}
                          height={16}
                          rx={8}
                          className="fa-metric-pill"
                        />
                        <text
                          x={cx}
                          y={node.y + node.h + 3}
                          fontSize={fit.fontSize}
                          textAnchor="middle"
                          className="fa-metric-text"
                        >
                          {fit.text}
                        </text>
                      </g>
                    )
                  })() : null}

                  {/* Always-available Node Detail Button (stage details, inputs/outputs, entities, configs) */}
                  <g
                    className={`fa-detail-btn-group ${isNodeMainline ? "fa-is-mainline" : ""}`}
                    data-fa-interactive="1"
                    data-fa-node-detail-btn={node.id}
                    role="button"
                    aria-label={`查看 ${node.entity} 详情`}
                    onPointerDown={(e) => {
                      e.stopPropagation()
                      cancelPendingDragReset()
                      dragMovedRef.current = false
                    }}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (dragMovedRef.current) return
                      openModalTarget({ type: "node", id: node.id, tab: "detail" })
                    }}
                  >
                    <title>{`查看「${node.entity}」阶段详情、输入输出、实体与配置`}</title>
                    <rect x={detailBadgeX} y={node.y - 9} width={34} height={18} rx={9} className="fa-detail-btn-pill" />
                    <text x={detailBadgeX + 17} y={node.y + 3.5} textAnchor="middle" className="fa-detail-btn-text">
                      详情
                    </text>
                  </g>

                  {/* Lazy Quick Entity/Config/Enum Badge (opens fused wide detail modal) */}
                  {showQuickIcons && quickTotal > 0 ? (
                    <g
                      className={`fa-quick-badge-group ${isNodeMainline ? "fa-is-mainline" : ""}`}
                      data-fa-interactive="1"
                      onPointerDown={(e) => {
                        e.stopPropagation()
                        cancelPendingDragReset()
                        dragMovedRef.current = false
                      }}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (dragMovedRef.current) return
                        const firstTab: NodeModalTab =
                          (quick?.entities.length ?? 0) > 0
                            ? "entities"
                            : (quick?.configs.length ?? 0) > 0
                              ? "configs"
                              : (quick?.enums.length ?? 0) > 0
                                ? "enums"
                                : "detail"
                        openModalTarget({ type: "node", id: node.id, tab: firstTab })
                      }}
                    >
                      <title>{`速查：${quick?.entities.length ?? 0} 项实体 · ${quick?.configs.length ?? 0} 项配置 · ${quick?.enums.length ?? 0} 项枚举`}</title>
                      <rect x={quickBadgeX} y={node.y - 9} width={32} height={18} rx={9} className="fa-quick-badge" />
                      <text x={quickBadgeX + 16} y={node.y + 3.5} textAnchor="middle" className="fa-quick-badge-text">
                        ⚡{quickTotal}
                      </text>
                    </g>
                  ) : null}

                  {/* Drill-Down Sub-Flow / Sub-Architecture Badge */}
                  {hasDrill ? (
                    <g
                      className="fa-drill-badge-group"
                      onPointerDown={(e) => {
                        e.stopPropagation()
                        cancelPendingDragReset()
                        dragMovedRef.current = false
                      }}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (dragMovedRef.current) return
                        onDrillDownFlow!(node.drillDownFlowId!)
                      }}
                    >
                      <title>{drillInfo?.title ? `下钻：${drillInfo.title}` : "点击下钻"}</title>
                      <rect x={drillBadgeX} y={node.y - 9} width={56} height={18} rx={9} className="fa-drill-badge" />
                      <text x={drillBadgeX + 28} y={node.y + 3.5} textAnchor="middle" className="fa-drill-badge-text">
                        {drillBadgeText}
                      </text>
                    </g>
                  ) : null}
                </g>
              )
            })}

            {/* 5. Edge Labels (always rendered ABOVE nodes so labels are never occluded) */}
            {renderedEdges.map(({ edge, labelPos }) => {
              if (!edge.label) return null
              const isFeedbackEdge =
                edge.edgeKind === "feedback" ||
                (isArchDiagram && edge.edgeKind === "control" && Boolean(edge.dashed))
              if (isArchDiagram && !showFeedbackEdges && isFeedbackEdge) return null
              const isLineageHit = activeLineage !== null && activeLineage.edgeIds.has(edge.id)
              const isDimmed = activeLineage !== null
                ? !isLineageHit
                : effectiveHighlightedNodes !== null &&
                  !effectiveHighlightedNodes.has(edge.from) &&
                  !effectiveHighlightedNodes.has(edge.to)
              const isFocusConnected =
                focusedNodeId !== null && (edge.from === focusedNodeId || edge.to === focusedNodeId)
              const isFocusMuted = focusedNodeId !== null && !isFocusConnected
              const isSecondaryArchEdge =
                isArchDiagram &&
                !isFocusConnected &&
                (edge.edgeKind === "async" || edge.edgeKind === "control" || edge.edgeKind === "feedback")
              const isEdgeMainline = mainlineNodeIds.has(edge.from) && mainlineNodeIds.has(edge.to)
              const labelW = Math.max(52, Math.ceil(estTextWidth(edge.label, 10.5) + 18))
              const color = effectiveEdgeColor(edge)
              return (
                <g
                  key={`lbl-${edge.id}`}
                  data-fa-interactive="1"
                  style={cssVars({ "--fa-spec-color": color })}
                  className={[
                    "fa-edge-label-group",
                    isDimmed ? "fa-dimmed" : "",
                    isEdgeMainline ? "fa-is-mainline" : "",
                    isFocusConnected ? "fa-edge-label-focus" : "",
                    isFocusMuted ? "fa-edge-muted" : "",
                    isSecondaryArchEdge ? "fa-edge-secondary" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() => {
                    if (dragMovedRef.current) return
                    setMiniTarget({ type: "edge", id: edge.id })
                  }}
                  onDoubleClick={() => openModalTarget({ type: "edge", id: edge.id })}
                >
                  <rect
                    x={labelPos[0] - labelW / 2}
                    y={labelPos[1] - 10}
                    width={labelW}
                    height={20}
                    rx={6}
                    className="fa-edge-label-box"
                  />
                  <text
                    x={labelPos[0]}
                    y={labelPos[1] + 4}
                    textAnchor="middle"
                    className="fa-edge-label-text"
                  >
                    {edge.label}
                  </text>
                </g>
              )
            })}
          </g>
        </svg>

        {/* Collapsible Interactive Minimap (bottom-right, hidden by default; shifts left when mini-card is open) */}
        {!(compact && !fullscreen) && minimapOpen && displayNodes.length > 0 ? (() => {
          const pad = 24
          const bx = worldBounds.x - pad
          const by = worldBounds.y - pad
          const bw = worldBounds.w + pad * 2
          const bh = worldBounds.h + pad * 2
          const viewX = -tx / scale
          const viewY = -ty / scale
          const viewW = viewportSize.w / scale
          const viewH = viewportSize.h / scale
          return (
            <div
              className={`fa-minimap ${miniTarget !== null ? "fa-minimap-avoid-card" : ""}`}
              data-fa-hud="1"
              aria-label="画布小地图"
            >
              <div className="fa-minimap-head">
                <span>小地图</span>
                <button
                  type="button"
                  className="fa-minimap-close"
                  aria-label="收起小地图"
                  onClick={() => setMinimapOpen(false)}
                >
                  <XIcon className="size-3" />
                </button>
              </div>
              <svg
                className="fa-minimap-svg"
                viewBox={`${bx} ${by} ${bw} ${bh}`}
                preserveAspectRatio="xMidYMid meet"
                onPointerDown={(e) => {
                  e.stopPropagation()
                  e.currentTarget.setPointerCapture(e.pointerId)
                  minimapDragRef.current = true
                  panFromMinimapEvent(e.clientX, e.clientY, e.currentTarget)
                }}
                onPointerMove={(e) => {
                  if (!minimapDragRef.current) return
                  e.stopPropagation()
                  panFromMinimapEvent(e.clientX, e.clientY, e.currentTarget)
                }}
                onPointerUp={(e) => {
                  e.stopPropagation()
                  minimapDragRef.current = false
                }}
                onPointerCancel={() => {
                  minimapDragRef.current = false
                }}
              >
                {(spec.lanes ?? []).map((l) => (
                  <rect
                    key={`mm-l-${l.id}`}
                    x={l.x}
                    y={l.y}
                    width={l.w}
                    height={collapsedLanes.has(l.id) ? Math.min(l.h, 96) : l.h}
                    rx={12}
                    className="fa-minimap-lane"
                  />
                ))}
                {orderedNodes.map((n) => {
                  const isHit = effectiveHighlightedNodes?.has(n.id)
                  const isSel = miniTarget?.type === "node" && miniTarget.id === n.id
                  return (
                    <rect
                      key={`mm-n-${n.id}`}
                      x={n.x}
                      y={n.y}
                      width={n.w}
                      height={n.h}
                      rx={6}
                      className={
                        isSel
                          ? "fa-minimap-node fa-minimap-node-selected"
                          : isHit
                            ? "fa-minimap-node fa-minimap-node-hit"
                            : n.container
                              ? "fa-minimap-node fa-minimap-node-container"
                              : "fa-minimap-node"
                      }
                    />
                  )
                })}
                <rect
                  x={viewX}
                  y={viewY}
                  width={Math.max(20, viewW)}
                  height={Math.max(20, viewH)}
                  rx={8}
                  className="fa-minimap-viewport"
                />
              </svg>
            </div>
          )
        })() : null}

        {renderMiniCard()}
      </div>

      {/* Floating Bottom Stage/Layer Focus & Legend Bar */}
      <div ref={bottomHudRef} className="fa-hud-bottom" data-fa-hud="1">
        {focusableLanes.length > 0 ? (
          <div className="fa-hud-lanes">
            <span className="fa-lanes-prefix">{isArchDiagram ? "聚焦分层" : "聚焦阶段"}</span>
            {focusableLanes.map((lane) => (
              <button
                key={lane.id}
                type="button"
                className="fa-tool-btn"
                onClick={() => {
                  focusLane(lane.id)
                  if (hasLaneDetail(lane)) setMiniTarget({ type: "lane", id: lane.id })
                }}
              >
                {lane.shortLabel || lane.label}
              </button>
            ))}
          </div>
        ) : null}

        <div className="fa-hud-legend">
          <span className="fa-leg-item">
            <span className="fa-leg-dot fa-leg-dot-ms" />
            {isArchDiagram ? "核心枢纽" : "核心里程碑"}
          </span>
          <span className="fa-leg-item">
            <span className="fa-leg-dot fa-leg-dot-entity" />
            {isArchDiagram ? "外部/存储" : "实体"}
          </span>
          <span className="fa-leg-item">
            <span className="fa-leg-dot fa-leg-dot-process" />
            {isArchDiagram ? "服务/引擎" : "处理"}
          </span>
          <span className="fa-leg-item">
            <span className="fa-leg-dot fa-leg-dot-config" />
            配置
          </span>
          <span className="fa-leg-item">
            <span className="fa-leg-dot fa-leg-dot-svc" />
            服务边界
          </span>
          <span className="fa-leg-sep" />
          <span className="fa-leg-hint">滚轮缩放 · 拖拽平移 · 单击概述 · 双击详情</span>
        </div>
      </div>

      {/* Detail Modal (wide two-column / scrollable single-column, with back-stack) */}
      <Dialog open={currentModal !== null} onOpenChange={(open) => { if (!open) setModalStack([]) }}>
        <DialogContent ref={detailDialogRef} className="fa-dialog-detail">
          <DialogHeader className="fa-modal-head">
            <div className="fa-modal-title-group">
              <div className="fa-modal-badges">
                {modalHeading.laneBadge ? <Badge variant="outline">{modalHeading.laneBadge}</Badge> : null}
                {modalHeading.badge ? <Badge variant="secondary">{modalHeading.badge}</Badge> : null}
              </div>
              <DialogTitle className="fa-modal-entity">{modalHeading.title}</DialogTitle>
              {modalHeading.subtitle ? (
                <DialogDescription className="fa-modal-sub">{modalHeading.subtitle}</DialogDescription>
              ) : null}
            </div>
            {modalStack.length > 1 ? (
              <div className="fa-modal-head-actions">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setModalStack((prev) => prev.slice(0, -1))}
                  aria-label="返回上一级"
                >
                  <ArrowLeftIcon />
                  <span>返回</span>
                </Button>
              </div>
            ) : null}
          </DialogHeader>
          {currentModal ? renderModalContent(currentModal) : null}
        </DialogContent>
      </Dialog>

      {/* Core Logic Explainers Modal (fixed header + tabs, dedicated scrollable body) */}
      <Dialog open={logicOpen} onOpenChange={setLogicOpen}>
        <DialogContent className="fa-dialog-logic">
          <DialogHeader className="fa-logic-head">
            <div>
              <div className="fa-logic-kicker">
                DEEP LOGIC EXPLAINER · 白话拆解画布背后的 {spec.logicExplainers?.length ?? 0} 个关键隐形机制
              </div>
              <DialogTitle>核心逻辑解读（为什么这样设计 · 实例一步步走通）</DialogTitle>
              <DialogDescription className="sr-only">
                拆解隐形机制、白板实例推演与常见误区对照
              </DialogDescription>
            </div>
            {spec.logicExplainers && spec.logicExplainers.length > 0 ? (
              <div className="fa-logic-tabs" role="tablist">
                {spec.logicExplainers.map((exp) => (
                  <button
                    key={exp.id}
                    type="button"
                    role="tab"
                    aria-selected={effectiveLogicTabId === exp.id}
                    className={`fa-ltab ${effectiveLogicTabId === exp.id ? "fa-ltab-active" : ""}`}
                    onClick={() => setLogicTabId(exp.id)}
                  >
                    {exp.tab}
                  </button>
                ))}
              </div>
            ) : null}
          </DialogHeader>

          {activeLogicExplainer ? (
            <div ref={logicBodyRef} className="fa-logic-body">
              {activeLogicExplainer.tldr ? (
                <div className="fa-l-tldr">
                  <InlineRichText text={activeLogicExplainer.tldr} matcher={symbolMatcher} onSelectConcept={openConceptFromLogic} />
                </div>
              ) : null}

              {activeLogicExplainer.steps && activeLogicExplainer.steps.length > 0 ? (
                <div
                  className={
                    activeLogicExplainer.steps.length === 2
                      ? "fa-l-steps fa-l-steps-2"
                      : activeLogicExplainer.steps.length === 3
                        ? "fa-l-steps fa-l-steps-3"
                        : "fa-l-steps"
                  }
                >
                  {activeLogicExplainer.steps.map((st, idx) => (
                    <div key={idx} className={`fa-l-step ${st.highlight ? "fa-l-step-hi" : ""}`}>
                      <div className="fa-l-step-top">
                        <span className="fa-l-badge">{st.badge || idx + 1}</span>
                        <span className="fa-l-step-title">{st.title}</span>
                      </div>
                      <div className="fa-l-step-body">
                        <InlineRichText text={st.body} matcher={symbolMatcher} onSelectConcept={openConceptFromLogic} />
                      </div>
                      {st.code ? <div className="fa-l-step-code">{st.code}</div> : null}
                    </div>
                  ))}
                </div>
              ) : null}

              {activeLogicExplainer.demos?.map((demo, dIdx) => {
                const pillTone =
                  demo.pillTone === "ok"
                    ? "fa-l-pill-ok"
                    : demo.pillTone === "bad"
                      ? "fa-l-pill-bad"
                      : demo.pillTone === "warn"
                        ? "fa-l-pill-warn"
                        : "fa-l-pill-blue"
                const boxCount = demo.boxes?.length ?? 0
                const boardClass =
                  boxCount === 1
                    ? "fa-l-board fa-l-board-1"
                    : boxCount === 2
                      ? "fa-l-board fa-l-board-2"
                      : "fa-l-board"
                return (
                  <div key={dIdx} className="fa-l-demo">
                    <div className="fa-l-demo-head">
                      <span>
                        <InlineRichText text={demo.title} matcher={symbolMatcher} onSelectConcept={openConceptFromLogic} />
                      </span>
                      {demo.pill ? <span className={`fa-l-pill ${pillTone}`}>{demo.pill}</span> : null}
                    </div>

                    {demo.table && demo.table.headers.length > 0 ? (
                      <div className="fa-table-wrap">
                        <div className="fa-table" role="table" aria-label={demo.title}>
                          <div className="fa-table-head" role="rowgroup">
                            <div className="fa-table-row" role="row">
                              {demo.table.headers.map((h, i) => (
                                <span key={i} className="fa-table-th" role="columnheader">
                                  <InlineRichText text={h} />
                                </span>
                              ))}
                            </div>
                          </div>
                          <div className="fa-table-body" role="rowgroup">
                            {demo.table.rows.map((row, ri) => (
                              <div key={ri} className="fa-table-row" role="row">
                                {row.map((cell, ci) => (
                                  <span key={ci} className="fa-table-td" role="cell">
                                    <InlineRichText text={cell} matcher={symbolMatcher} onSelectConcept={openConceptFromLogic} />
                                  </span>
                                ))}
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    ) : null}

                    {demo.boxes && demo.boxes.length > 0 ? (
                      <div className={boardClass}>
                        {demo.boxes.map((box, bIdx) => {
                          const toneCls =
                            box.tone === "ok"
                              ? "fa-l-box-ok"
                              : box.tone === "bad"
                                ? "fa-l-box-bad"
                                : box.tone === "warn"
                                  ? "fa-l-box-warn"
                                  : box.tone === "info"
                                    ? "fa-l-box-info"
                                    : ""
                          return (
                            <div key={bIdx} className={`fa-l-box ${toneCls}`}>
                              <div className="fa-l-box-title">
                                <InlineRichText text={box.title} matcher={symbolMatcher} onSelectConcept={openConceptFromLogic} />
                              </div>
                              {box.body ? (
                                <div>
                                  <InlineRichText text={box.body} matcher={symbolMatcher} onSelectConcept={openConceptFromLogic} />
                                </div>
                              ) : null}
                              {box.chips && box.chips.length > 0 ? (
                                <div className="fa-l-chips">
                                  {box.chips.map((ch, cIdx) => (
                                    <span
                                      key={cIdx}
                                      className={`fa-l-chip ${
                                        ch.state === "hit"
                                          ? "fa-l-chip-hit"
                                          : ch.state === "miss"
                                            ? "fa-l-chip-miss"
                                            : ""
                                      }`}
                                    >
                                      {ch.text}
                                    </span>
                                  ))}
                                </div>
                              ) : null}
                              {box.code ? <pre className="fa-code-block">{prettyJson(box.code)}</pre> : null}
                            </div>
                          )
                        })}
                      </div>
                    ) : null}

                    {demo.code ? <pre className="fa-code-block">{prettyJson(demo.code)}</pre> : null}

                    {demo.foldableConfigs?.map((fc, fIdx) => {
                      const resolved = fc.configRef ? configsMap[fc.configRef] : undefined
                      const entry: FlowAtlasConfigEntry = resolved ?? {
                        title: fc.title ?? fc.configRef ?? "配置",
                        source: fc.source ?? "",
                        content: fc.content ?? "",
                      }
                      return (
                        <FoldableConfigCard
                          key={fIdx}
                          entry={entry}
                          defaultOpen={Boolean(fc.open)}
                          onOpenMirrorItem={
                            onOpenMirrorItem
                              ? (id) => {
                                  setLogicOpen(false)
                                  onOpenMirrorItem(id)
                                }
                              : undefined
                          }
                        />
                      )
                    })}
                  </div>
                )
              })}

              {activeLogicExplainer.myths && activeLogicExplainer.myths.length > 0 ? (
                <div className="fa-l-myths">
                  {activeLogicExplainer.myths.map((m, mIdx) => (
                    <div key={mIdx} className="fa-l-myth">
                      <div className="fa-l-myth-no">
                        ❌ <InlineRichText text={m.no} matcher={symbolMatcher} onSelectConcept={openConceptFromLogic} />
                      </div>
                      <div className="fa-l-myth-yes">
                        ✅ <InlineRichText text={m.yes} matcher={symbolMatcher} onSelectConcept={openConceptFromLogic} />
                      </div>
                      {m.detail ? (
                        <div>
                          <InlineRichText text={m.detail} matcher={symbolMatcher} onSelectConcept={openConceptFromLogic} />
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}

              {activeLogicExplainer.jumps && activeLogicExplainer.jumps.length > 0 ? (
                <div className="fa-l-jumps">
                  <span>直达画布与概念卡：</span>
                  {activeLogicExplainer.jumps.map((j, jIdx) => (
                    <Button
                      key={jIdx}
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (j.type === "tab") {
                          setLogicTabId(j.id)
                        } else if (j.type === "node") {
                          setLogicOpen(false)
                          focusNodes([j.id])
                          setMiniTarget({ type: "node", id: j.id })
                        } else {
                          setLogicOpen(false)
                          selectConcept(j.id, true)
                        }
                      }}
                    >
                      {j.label}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
