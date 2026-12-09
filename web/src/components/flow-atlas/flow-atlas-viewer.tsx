import * as React from "react"
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  CornerDownRightIcon,
  EyeIcon,
  EyeOffIcon,
  LayersIcon,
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
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type {
  FlowAtlasConfigEntry,
  FlowAtlasNode,
  FlowAtlasSpec,
  FlowStep,
  MirrorHydratedRefSummary,
} from "@/types"
import {
  DEFAULT_FLOW_CATEGORIES,
  bestLabelPos,
  buildSymbolMatcher,
  computeServiceRect,
  computeSpineRects,
  deriveNodeQuickMap,
  prettyJson,
  resolveEdgePoints,
  roundedPolylinePath,
  tokenizeWithSymbols,
  type Rect,
  type SymbolMatcher,
} from "./geometry"

export interface FlowAtlasViewerProps {
  spec: FlowAtlasSpec
  resolvedItems?: Record<string, MirrorHydratedRefSummary> | undefined
  drillDownFlows?: Record<string, { id: string; slug: string; title: string; subtitle: string }> | undefined
  initialFocusNodeId?: string | null | undefined
  onOpenMirrorItem?: ((itemId: string) => void) | undefined
  onDrillDownFlow?: ((flowId: string) => void) | undefined
}

type SelectionTarget =
  | { type: "node"; id: string }
  | { type: "edge"; id: string }
  | { type: "service"; id: string }
  | { type: "concept"; id: string }

function LinkedText({
  text,
  matcher,
  onSelectConcept,
}: {
  text: string
  matcher: SymbolMatcher
  onSelectConcept: (conceptId: string) => void
}) {
  const segments = React.useMemo(() => tokenizeWithSymbols(text, matcher), [text, matcher])
  return (
    <>
      {segments.map((seg, idx) =>
        seg.conceptId ? (
          <button
            key={idx}
            type="button"
            className="fa-symbol-link"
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

function FoldableConfigCard({
  entry,
  defaultOpen = false,
  onOpenMirrorItem,
}: {
  entry: FlowAtlasConfigEntry
  defaultOpen?: boolean | undefined
  onOpenMirrorItem?: ((itemId: string) => void) | undefined
}) {
  const [open, setOpen] = React.useState(defaultOpen)
  const formatted = React.useMemo(() => prettyJson(entry.content || ""), [entry.content])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatted)
      notify.success("已复制配置正文")
    } catch {
      notify.error("复制失败")
    }
  }

  return (
    <div className="fa-fold-card">
      <div className="fa-fold-head">
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen((v) => !v)}>
          {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
          <span>{entry.title}</span>
        </Button>
        <Inline gap="xs">
          {entry.refItemId && onOpenMirrorItem ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpenMirrorItem(entry.refItemId!)}
            >
              <ArrowUpRightIcon />
              <span>资产</span>
            </Button>
          ) : null}
          <Button type="button" variant="ghost" size="sm" onClick={() => void handleCopy()}>
            <CopyIcon />
            <span>复制</span>
          </Button>
        </Inline>
      </div>
      {open ? (
        <div className="fa-fold-body">
          {entry.source ? (
            <div className="text-xs text-muted-foreground">
              来源：{entry.source}
              {entry.verifiedAt ? ` · 核实于 ${entry.verifiedAt}` : ""}
            </div>
          ) : null}
          {entry.note ? <div className="text-xs text-muted-foreground">{entry.note}</div> : null}
          <pre className="fa-code-block">{formatted || "(空)"}</pre>
        </div>
      ) : null}
    </div>
  )
}

function FlowStepsBlock({
  steps,
  pseudocode,
  matcher,
  onSelectConcept,
}: {
  steps?: FlowStep[] | undefined
  pseudocode?: string | undefined
  matcher: SymbolMatcher
  onSelectConcept: (conceptId: string) => void
}) {
  const [view, setView] = React.useState<"steps" | "pseudo">("steps")
  const [openSamples, setOpenSamples] = React.useState<Record<number, boolean>>({})
  const hasSteps = Boolean(steps && steps.length > 0)
  const hasPseudo = Boolean(pseudocode && pseudocode.trim())
  if (!hasSteps && !hasPseudo) return null

  const activeView = hasSteps ? view : "pseudo"

  return (
    <Stack gap="xs">
      <Inline gap="sm">
        <span className="text-xs font-semibold text-muted-foreground">处理步骤</span>
        {hasSteps && hasPseudo ? (
          <Inline gap="xs">
            <Button
              type="button"
              size="sm"
              variant={activeView === "steps" ? "secondary" : "ghost"}
              onClick={() => setView("steps")}
            >
              文本流程
            </Button>
            <Button
              type="button"
              size="sm"
              variant={activeView === "pseudo" ? "secondary" : "ghost"}
              onClick={() => setView("pseudo")}
            >
              伪代码
            </Button>
          </Inline>
        ) : null}
      </Inline>

      {activeView === "pseudo" && hasPseudo ? (
        <pre className="fa-code-block">
          <LinkedText text={pseudocode!} matcher={matcher} onSelectConcept={onSelectConcept} />
        </pre>
      ) : (
        <div className="fa-step-list">
          {(steps ?? []).map((rawStep, idx) => {
            const step = typeof rawStep === "string" ? { text: rawStep, depth: 0 } : rawStep
            const depth = Math.min(3, Math.max(0, step.depth ?? 0))
            const depthClass =
              depth === 1 ? "fa-step-d1" : depth === 2 ? "fa-step-d2" : depth === 3 ? "fa-step-d3" : ""
            const sampleOpen = Boolean(openSamples[idx])
            return (
              <div key={idx} className={`fa-step-row ${depthClass}`}>
                <div className="fa-step-top">
                  <div>
                    {step.tag ? <Badge variant="secondary">{step.tag}</Badge> : null}{" "}
                    <LinkedText text={step.text} matcher={matcher} onSelectConcept={onSelectConcept} />
                  </div>
                  {step.sample ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setOpenSamples((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                    >
                      {sampleOpen ? "收起样例" : "数据样例"}
                    </Button>
                  ) : null}
                </div>
                {step.sample && sampleOpen ? (
                  <Stack gap="xs">
                    {step.sample.title ? (
                      <div className="text-xs font-medium text-muted-foreground">{step.sample.title}</div>
                    ) : null}
                    {step.sample.blocks.map((blk, bIdx) => (
                      <div key={bIdx} className="fa-fold-card">
                        <div className="fa-fold-head">
                          <span>{blk.label}</span>
                          {blk.badge ? <Badge variant="outline">{blk.badge}</Badge> : null}
                        </div>
                        <div className="fa-fold-body">
                          <pre className="fa-code-block">{prettyJson(blk.code)}</pre>
                          {blk.note ? <div className="text-xs text-muted-foreground">{blk.note}</div> : null}
                        </div>
                      </div>
                    ))}
                  </Stack>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </Stack>
  )
}

export function FlowAtlasViewer({
  spec,
  resolvedItems = {},
  drillDownFlows = {},
  initialFocusNodeId,
  onOpenMirrorItem,
  onDrillDownFlow,
}: FlowAtlasViewerProps) {
  const viewportRef = React.useRef<HTMLDivElement | null>(null)
  const [scale, setScale] = React.useState(0.85)
  const [tx, setTx] = React.useState(24)
  const [ty, setTy] = React.useState(24)
  const [dragging, setDragging] = React.useState(false)
  const dragStartRef = React.useRef<{ x: number; y: number; tx: number; ty: number } | null>(null)

  const [showServices, setShowServices] = React.useState(true)
  const [showQuickIcons, setShowQuickIcons] = React.useState(false)
  const [fullscreen, setFullscreen] = React.useState(false)

  const [activeCat, setActiveCat] = React.useState<string>("all")
  const [searchQuery, setSearchQuery] = React.useState("")
  const [searchOpen, setSearchOpen] = React.useState(false)
  const [highlightedNodeIds, setHighlightedNodeIds] = React.useState<Set<string> | null>(null)
  const [activeConceptId, setActiveConceptId] = React.useState<string | null>(null)

  const [miniTarget, setMiniTarget] = React.useState<SelectionTarget | null>(null)
  const [modalStack, setModalStack] = React.useState<SelectionTarget[]>([])
  const [quickNodeId, setQuickNodeId] = React.useState<string | null>(null)
  const [logicOpen, setLogicOpen] = React.useState(false)
  const [logicTabId, setLogicTabId] = React.useState<string>("")

  const canvasW = spec.meta?.width || 1680
  const canvasH = spec.meta?.height || 720

  const nodeMap = React.useMemo(
    () => new Map((spec.nodes ?? []).map((n) => [n.id, n])),
    [spec.nodes],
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

  const fitRect = React.useCallback((rect: Rect, padding = 36) => {
    const el = viewportRef.current
    if (!el) return
    const vw = el.clientWidth || 960
    const vh = el.clientHeight || 560
    const sx = (vw - padding * 2) / Math.max(1, rect.w)
    const sy = (vh - padding * 2) / Math.max(1, rect.h)
    const nextScale = Math.max(0.25, Math.min(1.6, Math.min(sx, sy)))
    const nextTx = (vw - rect.w * nextScale) / 2 - rect.x * nextScale
    const nextTy = (vh - rect.h * nextScale) / 2 - rect.y * nextScale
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
      fitRect({ x: 0, y: 0, w: canvasW, h: canvasH }, 24)
      return
    }
    const minX = Math.min(...rects.map((r) => r.x))
    const minY = Math.min(...rects.map((r) => r.y))
    const maxX = Math.max(...rects.map((r) => r.x + r.w))
    const maxY = Math.max(...rects.map((r) => r.y + r.h))
    fitRect({ x: minX, y: minY, w: maxX - minX, h: maxY - minY }, 28)
  }, [fitRect, spineRects, spec.lanes, spec.nodes, canvasW, canvasH])

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      if (initialFocusNodeId && nodeMap.has(initialFocusNodeId)) {
        const n = nodeMap.get(initialFocusNodeId)!
        setHighlightedNodeIds(new Set([n.id]))
        setMiniTarget({ type: "node", id: n.id })
        fitRect({ x: n.x - 120, y: n.y - 80, w: n.w + 240, h: n.h + 160 }, 40)
      } else {
        fitToViewport()
      }
    }, 30)
    return () => window.clearTimeout(timer)
  }, [spec, initialFocusNodeId, nodeMap, fitRect, fitToViewport])

  const effectiveLogicTabId =
    logicTabId && spec.logicExplainers?.some((e) => e.id === logicTabId)
      ? logicTabId
      : (spec.logicExplainers?.[0]?.id ?? "")

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault()
    const el = viewportRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const cx = e.clientX - rect.left
    const cy = e.clientY - rect.top
    const factor = e.deltaY < 0 ? 1.12 : 0.89
    const nextScale = Math.max(0.2, Math.min(2.4, scale * factor))
    const ratio = nextScale / scale
    setTx(cx - (cx - tx) * ratio)
    setTy(cy - (cy - ty) * ratio)
    setScale(nextScale)
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-fa-interactive='1']")) return
    setDragging(true)
    dragStartRef.current = { x: e.clientX, y: e.clientY, tx, ty }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !dragStartRef.current) return
    const dx = e.clientX - dragStartRef.current.x
    const dy = e.clientY - dragStartRef.current.y
    setTx(dragStartRef.current.tx + dx)
    setTy(dragStartRef.current.ty + dy)
  }

  const handlePointerUp = () => {
    setDragging(false)
    dragStartRef.current = null
  }

  const focusNodes = React.useCallback(
    (ids: string[]) => {
      const found = ids.map((id) => nodeMap.get(id)).filter((n): n is FlowAtlasNode => Boolean(n))
      if (found.length === 0) return
      setHighlightedNodeIds(new Set(found.map((n) => n.id)))
      const minX = Math.min(...found.map((n) => n.x))
      const minY = Math.min(...found.map((n) => n.y))
      const maxX = Math.max(...found.map((n) => n.x + n.w))
      const maxY = Math.max(...found.map((n) => n.y + n.h))
      fitRect({ x: minX - 60, y: minY - 60, w: maxX - minX + 120, h: maxY - minY + 120 }, 40)
    },
    [nodeMap, fitRect],
  )

  const openModalTarget = React.useCallback((target: SelectionTarget) => {
    setModalStack((prev) => [...prev, target])
  }, [])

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
    setSearchQuery("")
  }

  const orderedNodes = React.useMemo(() => {
    const containers = (spec.nodes ?? []).filter((n) => n.container)
    const leaves = (spec.nodes ?? []).filter((n) => !n.container)
    return [...containers, ...leaves]
  }, [spec.nodes])

  const currentModal = modalStack.length > 0 ? modalStack[modalStack.length - 1]! : null

  const renderModalContent = (target: SelectionTarget) => {
    if (target.type === "node") {
      const node = nodeMap.get(target.id)
      if (!node) return null
      const relatedConcepts = (spec.concepts ?? []).filter((c) => c.nodes.includes(node.id))
      const cfgKeys = [...new Set([...(node.configRef ? [node.configRef] : []), ...(node.configRefs ?? [])])]
      const cfgEntries = cfgKeys
        .map((k) => configsMap[k])
        .filter((e): e is FlowAtlasConfigEntry => Boolean(e))
      const drill = node.drillDownFlowId ? drillDownFlows[node.drillDownFlowId] : undefined
      const refSummary = node.refItemId ? resolvedItems[node.refItemId] : undefined

      return (
        <div className="fa-modal-grid">
          <div className="fa-modal-col">
            {node.plain ? <div className="fa-plain-box">{node.plain}</div> : null}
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
                  <span>打开魔镜资产{refSummary ? `：${refSummary.title}` : ""}</span>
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
                  <span>进入子流程{drill ? `：${drill.title}` : ""}</span>
                </Button>
              ) : null}
            </Inline>
            {node.source ? <div className="text-xs text-muted-foreground">出处：{node.source}</div> : null}
            {node.desc ? (
              <div className="text-sm">
                <LinkedText
                  text={node.desc}
                  matcher={symbolMatcher}
                  onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                />
              </div>
            ) : null}
            {node.inputs || node.outputs ? (
              <Stack gap="xs">
                {node.inputs ? (
                  <div className="text-xs text-muted-foreground">
                    输入：
                    <LinkedText
                      text={node.inputs}
                      matcher={symbolMatcher}
                      onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                    />
                  </div>
                ) : null}
                {node.outputs ? (
                  <div className="text-xs text-muted-foreground">
                    输出：
                    <LinkedText
                      text={node.outputs}
                      matcher={symbolMatcher}
                      onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                    />
                  </div>
                ) : null}
              </Stack>
            ) : null}
            <FlowStepsBlock
              steps={node.flow}
              pseudocode={node.pseudocode}
              matcher={symbolMatcher}
              onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
            />
            {node.details && node.details.length > 0 ? (
              <Stack gap="xs">
                <span className="text-xs font-semibold text-muted-foreground">补充要点</span>
                {node.details.map((d, i) => (
                  <div key={i} className="text-xs">
                    •{" "}
                    <LinkedText
                      text={d}
                      matcher={symbolMatcher}
                      onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
                    />
                  </div>
                ))}
              </Stack>
            ) : null}
            {node.code ? <pre className="fa-code-block">{prettyJson(node.code)}</pre> : null}
          </div>
          <div className="fa-modal-col">
            {cfgEntries.length > 0 ? (
              <Stack gap="xs">
                <span className="text-xs font-semibold text-muted-foreground">关联配置</span>
                {cfgEntries.map((entry, idx) => (
                  <FoldableConfigCard
                    key={idx}
                    entry={entry}
                    onOpenMirrorItem={onOpenMirrorItem}
                  />
                ))}
              </Stack>
            ) : null}
            {relatedConcepts.length > 0 ? (
              <Stack gap="xs">
                <span className="text-xs font-semibold text-muted-foreground">
                  关联概念（{relatedConcepts.length}）
                </span>
                {relatedConcepts.map((c) => (
                  <div key={c.id} className="fa-fold-card">
                    <div className="fa-fold-head">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => openModalTarget({ type: "concept", id: c.id })}
                      >
                        <Badge variant="outline">{catConfig[c.cat]?.label ?? c.cat}</Badge>
                        <span>{c.name}</span>
                      </Button>
                      {c.refItemId && onOpenMirrorItem ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setModalStack([])
                            onOpenMirrorItem(c.refItemId!)
                          }}
                        >
                          <ArrowUpRightIcon />
                        </Button>
                      ) : null}
                    </div>
                    <div className="fa-fold-body">
                      {c.plain ? <div className="text-xs">{c.plain}</div> : null}
                      {c.alias ? <div className="text-xs text-muted-foreground">别名：{c.alias}</div> : null}
                    </div>
                  </div>
                ))}
              </Stack>
            ) : null}
          </div>
        </div>
      )
    }

    if (target.type === "edge") {
      const edge = edgeMap.get(target.id)
      if (!edge) return null
      const src = nodeMap.get(edge.from)
      const dst = nodeMap.get(edge.to)
      return (
        <Stack gap="sm">
          {edge.plain ? <div className="fa-plain-box">{edge.plain}</div> : null}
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
          {edge.source ? <div className="text-xs text-muted-foreground">出处：{edge.source}</div> : null}
          {edge.desc ? (
            <div className="text-sm">
              <LinkedText
                text={edge.desc}
                matcher={symbolMatcher}
                onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
              />
            </div>
          ) : null}
          <FlowStepsBlock
            steps={edge.flow}
            pseudocode={edge.pseudocode ?? edge.code}
            matcher={symbolMatcher}
            onSelectConcept={(cid) => openModalTarget({ type: "concept", id: cid })}
          />
        </Stack>
      )
    }

    if (target.type === "service") {
      const svc = serviceMap.get(target.id)
      if (!svc) return null
      return (
        <Stack gap="sm">
          {svc.desc ? <div className="fa-plain-box">{svc.desc}</div> : null}
          {svc.repo ? <div className="text-xs text-muted-foreground">仓库：{svc.repo}</div> : null}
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
            <Stack gap="xs">
              <span className="text-xs font-semibold text-muted-foreground">关键入口文件</span>
              <pre className="fa-code-block">{svc.files.join("\n")}</pre>
            </Stack>
          ) : null}
          <Stack gap="xs">
            <span className="text-xs font-semibold text-muted-foreground">归属节点（{svc.nodes.length}）</span>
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
          </Stack>
        </Stack>
      )
    }

    const concept = conceptMap.get(target.id)
    if (!concept) return null
    const cfgKeys = [...new Set([...(concept.configRef ? [concept.configRef] : []), ...(concept.configRefs ?? [])])]
    const cfgEntries = cfgKeys.map((k) => configsMap[k]).filter((e): e is FlowAtlasConfigEntry => Boolean(e))
    return (
      <Stack gap="sm">
        {concept.plain ? <div className="fa-plain-box">{concept.plain}</div> : null}
        <Inline gap="xs">
          <Badge variant="secondary">{catConfig[concept.cat]?.label ?? concept.cat}</Badge>
          {concept.alias ? <span className="text-xs text-muted-foreground">别名：{concept.alias}</span> : null}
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
              <span>打开魔镜资产页</span>
            </Button>
          ) : null}
        </Inline>
        {concept.source ? <div className="text-xs text-muted-foreground">出处：{concept.source}</div> : null}
        {concept.desc ? <div className="text-sm">{concept.desc}</div> : null}
        {concept.fromTo ? <div className="text-xs text-muted-foreground">转换路径：{concept.fromTo}</div> : null}
        {concept.why ? <div className="text-xs text-muted-foreground">设计原因：{concept.why}</div> : null}
        {concept.values && concept.values.length > 0 ? (
          <div className="mirror-kv-list" role="table" aria-label="枚举值表">
            <div className="mirror-kv-head" role="row">
              <span role="columnheader">取值</span>
              <span role="columnheader">名称</span>
              <span role="columnheader">说明</span>
            </div>
            {concept.values.map((row, idx) => (
              <div key={idx} className="mirror-kv-row" role="row">
                <span role="cell"><code>{row[0]}</code></span>
                <span role="cell">{row[1]}</span>
                <span role="cell">{row[2]}</span>
              </div>
            ))}
          </div>
        ) : null}
        {cfgEntries.map((entry, idx) => (
          <FoldableConfigCard key={idx} entry={entry} defaultOpen onOpenMirrorItem={onOpenMirrorItem} />
        ))}
        {concept.code ? <pre className="fa-code-block">{prettyJson(concept.code)}</pre> : null}
        {concept.nodes.length > 0 ? (
          <Inline gap="xs">
            <span className="text-xs text-muted-foreground">画布定位：</span>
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
        ) : null}
      </Stack>
    )
  }

  const modalHeading = React.useMemo(() => {
    if (!currentModal) return { title: "", subtitle: "" }
    if (currentModal.type === "node") {
      const n = nodeMap.get(currentModal.id)
      return { title: n?.entity ?? "", subtitle: n?.name ?? "" }
    }
    if (currentModal.type === "edge") {
      const e = edgeMap.get(currentModal.id)
      return { title: e?.name ?? e?.label ?? "连线转换", subtitle: `${e?.from ?? ""} → ${e?.to ?? ""}` }
    }
    if (currentModal.type === "service") {
      const s = serviceMap.get(currentModal.id)
      return { title: s?.name ?? "", subtitle: s?.tag ?? "服务边界" }
    }
    const c = conceptMap.get(currentModal.id)
    return { title: c?.name ?? "", subtitle: catConfig[c?.cat ?? ""]?.label ?? c?.cat ?? "" }
  }, [currentModal, nodeMap, edgeMap, serviceMap, conceptMap, catConfig])

  const quickData = quickNodeId ? nodeQuickMap.get(quickNodeId) : undefined
  const quickNode = quickNodeId ? nodeMap.get(quickNodeId) : undefined

  const renderMiniCard = () => {
    if (!miniTarget) return null
    let badge = ""
    let title = ""
    let subtitle = ""
    let plain = ""
    let refItemId: string | undefined
    let drillFlowId: string | undefined
    let quickCount = 0

    if (miniTarget.type === "node") {
      const n = nodeMap.get(miniTarget.id)
      if (!n) return null
      badge = n.kind
      title = n.entity
      subtitle = n.name
      plain = n.plain || n.desc || ""
      refItemId = n.refItemId
      drillFlowId = n.drillDownFlowId
      const q = nodeQuickMap.get(n.id)
      quickCount = (q?.configs.length ?? 0) + (q?.enums.length ?? 0)
    } else if (miniTarget.type === "edge") {
      const e = edgeMap.get(miniTarget.id)
      if (!e) return null
      badge = "连线"
      title = e.name || e.label || `${e.from} → ${e.to}`
      plain = e.plain || e.desc || ""
    } else if (miniTarget.type === "service") {
      const s = serviceMap.get(miniTarget.id)
      if (!s) return null
      badge = "服务"
      title = s.name
      subtitle = s.tag ?? ""
      plain = s.desc || ""
      refItemId = s.refItemId
    } else {
      const c = conceptMap.get(miniTarget.id)
      if (!c) return null
      badge = catConfig[c.cat]?.label ?? c.cat
      title = c.name
      subtitle = c.alias ?? ""
      plain = c.plain || c.desc || ""
      refItemId = c.refItemId
    }

    return (
      <div className="fa-mini-card" data-testid="flow-atlas-mini-card">
        <div className="fa-mini-header">
          <Stack gap="xs">
            <Inline gap="xs">
              <Badge variant="secondary">{badge}</Badge>
              <span className="text-sm font-semibold">{title}</span>
            </Inline>
            {subtitle ? <span className="text-xs text-muted-foreground">{subtitle}</span> : null}
          </Stack>
          <Button type="button" variant="ghost" size="icon-sm" onClick={() => setMiniTarget(null)} aria-label="关闭概述卡">
            <XIcon />
          </Button>
        </div>
        {plain ? <div className="fa-plain-box">{plain}</div> : null}
        <div className="fa-mini-actions">
          <Button type="button" size="sm" variant="default" onClick={() => openModalTarget(miniTarget)}>
            展开详情
          </Button>
          {miniTarget.type === "node" && quickCount > 0 ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setQuickNodeId(miniTarget.id)}>
              速查 ({quickCount})
            </Button>
          ) : null}
          {drillFlowId && onDrillDownFlow ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => onDrillDownFlow(drillFlowId!)}>
              <CornerDownRightIcon />
              <span>进入子流程</span>
            </Button>
          ) : null}
          {refItemId && onOpenMirrorItem ? (
            <Button type="button" size="sm" variant="outline" onClick={() => onOpenMirrorItem(refItemId!)}>
              <ArrowUpRightIcon />
              <span>魔镜资产</span>
            </Button>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div className={`fa-shell ${fullscreen ? "fa-shell-fullscreen" : ""}`} data-testid="flow-atlas-shell">
      {/* Top HUD Bar */}
      <div className="fa-hud">
        <div className="fa-hud-group">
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

          <div className="fa-search-box">
            <Input
              value={searchQuery}
              onFocus={() => setSearchOpen(true)}
              onChange={(e) => {
                setSearchQuery(e.target.value)
                setSearchOpen(true)
              }}
              placeholder="搜索概念/配置/枚举…"
              aria-label="搜索图谱概念"
            />
            {searchOpen && filteredConcepts.length > 0 ? (
              <div className="fa-search-dropdown">
                <Inline gap="xs">
                  <span className="text-xs text-muted-foreground">匹配 {filteredConcepts.length} 项</span>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setSearchOpen(false)}>
                    关闭
                  </Button>
                </Inline>
                {filteredConcepts.slice(0, 40).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="fa-search-item"
                    onClick={() => selectConcept(c.id)}
                  >
                    <Inline gap="xs">
                      <Badge variant="outline">{catConfig[c.cat]?.label ?? c.cat}</Badge>
                      <span className="text-xs font-medium">{c.name}</span>
                    </Inline>
                    {c.plain ? <span className="text-xs text-muted-foreground truncate">{c.plain}</span> : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {highlightedNodeIds || activeConceptId ? (
            <Button type="button" size="sm" variant="ghost" onClick={clearHighlight}>
              清除高亮
            </Button>
          ) : null}
        </div>

        <div className="fa-hud-group">
          {(spec.lanes ?? []).map((lane) => (
            <Button
              key={lane.id}
              type="button"
              size="sm"
              variant="outline"
              onClick={() => fitRect({ x: lane.x, y: lane.y, w: lane.w, h: lane.h }, 32)}
            >
              {lane.shortLabel || lane.label}
            </Button>
          ))}

          {spec.logicExplainers && spec.logicExplainers.length > 0 ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => setLogicOpen(true)}>
              <SparklesIcon />
              <span>核心逻辑解读</span>
            </Button>
          ) : null}

          {nodeQuickMap.size > 0 ? (
            <Button
              type="button"
              size="sm"
              variant={showQuickIcons ? "secondary" : "outline"}
              onClick={() => setShowQuickIcons((v) => !v)}
            >
              <LayersIcon />
              <span>快捷图标</span>
            </Button>
          ) : null}

          <Button
            type="button"
            size="sm"
            variant={showServices ? "secondary" : "outline"}
            onClick={() => setShowServices((v) => !v)}
          >
            {showServices ? <EyeIcon /> : <EyeOffIcon />}
            <span>服务边界</span>
          </Button>

          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            onClick={() => setScale((s) => Math.max(0.2, s * 0.86))}
            aria-label="缩小"
          >
            <ZoomOutIcon />
          </Button>
          <span className="text-xs text-muted-foreground">{Math.round(scale * 100)}%</span>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            onClick={() => setScale((s) => Math.min(2.4, s * 1.15))}
            aria-label="放大"
          >
            <ZoomInIcon />
          </Button>
          <Button type="button" size="icon-sm" variant="outline" onClick={fitToViewport} aria-label="适配画布">
            <ScanIcon />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            onClick={() => setFullscreen((v) => !v)}
            aria-label={fullscreen ? "退出全屏" : "全屏查看"}
          >
            {fullscreen ? <Minimize2Icon /> : <Maximize2Icon />}
          </Button>
        </div>
      </div>

      {/* Interactive SVG Viewport */}
      <div
        ref={viewportRef}
        className={`fa-viewport ${dragging ? "fa-viewport-dragging" : ""}`}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest("[data-fa-interactive='1']")) {
            setSearchOpen(false)
          }
        }}
      >
        <svg className="fa-svg" role="img" aria-label={spec.meta?.title || "Flow Atlas"}>
          <defs>
            <marker id="fa-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" className="fill-muted-foreground" />
            </marker>
          </defs>

          <g transform={`translate(${tx.toFixed(1)}, ${ty.toFixed(1)}) scale(${scale.toFixed(4)})`}>
            {/* Top Spine Stage Pills */}
            {spineRects.map((sp, idx) => (
              <g
                key={`spine-${idx}`}
                data-fa-interactive="1"
                onClick={() => {
                  if (sp.lane) {
                    const lane = (spec.lanes ?? []).find((l) => l.id === sp.lane)
                    if (lane) fitRect({ x: lane.x, y: lane.y, w: lane.w, h: lane.h }, 32)
                  }
                }}
              >
                <rect
                  x={sp.rect.x}
                  y={sp.rect.y}
                  width={sp.rect.w}
                  height={sp.rect.h}
                  rx={10}
                  className="fa-spine-pill"
                />
                <text x={sp.rect.x + 14} y={sp.rect.y + 20} className="fa-spine-title">
                  {sp.displayTitle}
                </text>
                {sp.sub ? (
                  <text x={sp.rect.x + 14} y={sp.rect.y + 36} className="fa-spine-sub">
                    {sp.sub}
                  </text>
                ) : null}
              </g>
            ))}

            {/* Swimlanes */}
            {(spec.lanes ?? []).map((lane) => (
              <g key={lane.id}>
                <rect x={lane.x} y={lane.y} width={lane.w} height={lane.h} rx={12} className="fa-lane-rect" />
                <rect x={lane.x + 12} y={lane.y + 10} width={Math.max(88, lane.label.length * 14 + 22)} height={26} rx={6} className="fa-lane-badge" />
                <text x={lane.x + 22} y={lane.y + 27} className="fa-lane-label">
                  {lane.label}
                </text>
              </g>
            ))}

            {/* Services dashed boundaries */}
            {showServices
              ? (spec.services ?? []).map((svc) => {
                  const rect = computeServiceRect(svc, nodeMap)
                  if (!rect) return null
                  const badgeW = Math.max(96, svc.name.length * 8 + 24)
                  return (
                    <g
                      key={svc.id}
                      data-fa-interactive="1"
                      onClick={() => setMiniTarget({ type: "service", id: svc.id })}
                      onDoubleClick={() => openModalTarget({ type: "service", id: svc.id })}
                    >
                      <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} rx={10} className="fa-svc-rect" />
                      <rect x={rect.x + 10} y={rect.y - 11} width={badgeW} height={22} rx={6} className="fa-svc-badge" />
                      <text x={rect.x + 18} y={rect.y + 4} className="fa-svc-label">
                        {svc.name}
                      </text>
                    </g>
                  )
                })
              : null}

            {/* Edges */}
            {(spec.edges ?? []).map((edge) => {
              const pts = resolveEdgePoints(edge, nodeMap)
              if (pts.length < 2) return null
              const d = roundedPolylinePath(pts, edge.radius ?? 14)
              const labelPos = edge.labelPos ?? bestLabelPos(pts)
              const isDimmed =
                highlightedNodeIds !== null &&
                !highlightedNodeIds.has(edge.from) &&
                !highlightedNodeIds.has(edge.to)
              const labelW = edge.label ? Math.max(44, edge.label.length * 11 + 16) : 0
              return (
                <g
                  key={edge.id}
                  data-fa-interactive="1"
                  className={isDimmed ? "fa-dimmed" : undefined}
                  onClick={() => setMiniTarget({ type: "edge", id: edge.id })}
                  onDoubleClick={() => openModalTarget({ type: "edge", id: edge.id })}
                >
                  <path
                    d={d}
                    className="fa-edge-path"
                    strokeDasharray={edge.dashed ? "6 4" : undefined}
                    markerEnd="url(#fa-arrow)"
                  />
                  <path d={d} className="fa-edge-hit" />
                  {edge.label ? (
                    <g>
                      <rect
                        x={labelPos[0] - labelW / 2}
                        y={labelPos[1] - 11}
                        width={labelW}
                        height={22}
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
                  ) : null}
                </g>
              )
            })}

            {/* Nodes */}
            {orderedNodes.map((node) => {
              const isDimmed = highlightedNodeIds !== null && !highlightedNodeIds.has(node.id)
              const isSelected = miniTarget?.type === "node" && miniTarget.id === node.id
              const kind = node.kind || "process"
              const quick = nodeQuickMap.get(node.id)
              const quickTotal = (quick?.configs.length ?? 0) + (quick?.enums.length ?? 0)
              const hasDrill = Boolean(node.drillDownFlowId)
              const rectClass = [
                `fa-node-rect-${kind}`,
                node.milestone ? "fa-node-milestone" : "",
                isSelected ? "fa-node-selected" : "",
              ]
                .filter(Boolean)
                .join(" ")

              return (
                <g
                  key={node.id}
                  data-fa-interactive="1"
                  data-node-id={node.id}
                  className={`fa-node-group ${isDimmed ? "fa-dimmed" : ""}`}
                  onClick={() => setMiniTarget({ type: "node", id: node.id })}
                  onDoubleClick={() => openModalTarget({ type: "node", id: node.id })}
                >
                  <rect x={node.x} y={node.y} width={node.w} height={node.h} rx={10} className={rectClass} />
                  <text
                    x={node.x + 12}
                    y={node.y + (node.container ? 22 : 26)}
                    className={`fa-node-title-${kind}`}
                  >
                    {node.entity}
                  </text>
                  {node.name ? (
                    <text x={node.x + 12} y={node.y + (node.container ? 40 : 45)} className="fa-node-name">
                      {node.name}
                    </text>
                  ) : null}
                  {node.subtitle && !node.container ? (
                    <g>
                      <rect
                        x={node.x + 10}
                        y={node.y + node.h - 26}
                        width={Math.min(node.w - 20, Math.max(64, node.subtitle.length * 10 + 16))}
                        height={18}
                        rx={5}
                        className={`fa-node-sub-pill-${kind}`}
                      />
                      <text
                        x={node.x + 16}
                        y={node.y + node.h - 14}
                        className={`fa-node-sub-text-${kind}`}
                      >
                        {node.subtitle}
                      </text>
                    </g>
                  ) : null}

                  {/* Lazy Quick Config/Enum Icon */}
                  {showQuickIcons && quickTotal > 0 ? (
                    <g
                      onClick={(e) => {
                        e.stopPropagation()
                        setQuickNodeId(node.id)
                      }}
                    >
                      <rect x={node.x + node.w - 38} y={node.y - 10} width={34} height={20} rx={10} className="fa-quick-badge" />
                      <text x={node.x + node.w - 21} y={node.y + 4} textAnchor="middle" className="fa-quick-badge-text">
                        ⚡{quickTotal}
                      </text>
                    </g>
                  ) : null}

                  {/* Drill-Down Sub-Flow Badge */}
                  {hasDrill && onDrillDownFlow ? (
                    <g
                      onClick={(e) => {
                        e.stopPropagation()
                        onDrillDownFlow(node.drillDownFlowId!)
                      }}
                    >
                      <rect
                        x={node.x + node.w - 64}
                        y={node.y + node.h - 22}
                        width={58}
                        height={18}
                        rx={9}
                        className="fa-drill-badge"
                      />
                      <text
                        x={node.x + node.w - 35}
                        y={node.y + node.h - 10}
                        textAnchor="middle"
                        className="fa-drill-badge-text"
                      >
                        ↘ 子流程
                      </text>
                    </g>
                  ) : null}
                </g>
              )
            })}
          </g>
        </svg>

        {renderMiniCard()}
      </div>

      {/* Detail Modal (with back-stack) */}
      <Dialog open={currentModal !== null} onOpenChange={(open) => { if (!open) setModalStack([]) }}>
        <DialogContent className="fa-dialog-wide">
          <DialogHeader>
            <DialogTitle>
              <Inline gap="xs">
                {modalStack.length > 1 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setModalStack((prev) => prev.slice(0, -1))}
                    aria-label="返回上一级"
                  >
                    <ArrowLeftIcon />
                  </Button>
                ) : null}
                <span>{modalHeading.title}</span>
              </Inline>
            </DialogTitle>
            {modalHeading.subtitle ? <DialogDescription>{modalHeading.subtitle}</DialogDescription> : null}
          </DialogHeader>
          {currentModal ? renderModalContent(currentModal) : null}
        </DialogContent>
      </Dialog>

      {/* Quick Config & Enum Lookup Modal */}
      <Dialog open={quickNodeId !== null} onOpenChange={(open) => { if (!open) setQuickNodeId(null) }}>
        <DialogContent className="fa-dialog-medium">
          <DialogHeader>
            <DialogTitle>速查：{quickNode?.entity}</DialogTitle>
            <DialogDescription>节点关联的真实配置与枚举值</DialogDescription>
          </DialogHeader>
          {quickData ? (
            <Tabs defaultValue={quickData.configs.length > 0 ? "configs" : "enums"}>
              <TabsList>
                <TabsTrigger value="configs">真实配置 ({quickData.configs.length})</TabsTrigger>
                <TabsTrigger value="enums">关联枚举 ({quickData.enums.length})</TabsTrigger>
              </TabsList>
              <TabsContent value="configs">
                <Stack gap="sm">
                  {quickData.configs.map((k) => {
                    const entry = configsMap[k]
                    if (!entry) return null
                    return (
                      <FoldableConfigCard
                        key={k}
                        entry={entry}
                        defaultOpen
                        onOpenMirrorItem={onOpenMirrorItem}
                      />
                    )
                  })}
                </Stack>
              </TabsContent>
              <TabsContent value="enums">
                <Stack gap="sm">
                  {quickData.enums.map((eid) => {
                    const c = conceptMap.get(eid)
                    if (!c) return null
                    return (
                      <div key={eid} className="fa-fold-card">
                        <div className="fa-fold-head">
                          <span>{c.name}</span>
                          {c.refItemId && onOpenMirrorItem ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                setQuickNodeId(null)
                                onOpenMirrorItem(c.refItemId!)
                              }}
                            >
                              <ArrowUpRightIcon />
                              <span>资产</span>
                            </Button>
                          ) : null}
                        </div>
                        <div className="fa-fold-body">
                          {c.plain ? <div className="fa-plain-box">{c.plain}</div> : null}
                          {c.values && c.values.length > 0 ? (
                            <div className="mirror-kv-list" role="table" aria-label={`${c.name} 枚举值`}>
                              <div className="mirror-kv-head" role="row">
                                <span role="columnheader">取值</span>
                                <span role="columnheader">名称</span>
                                <span role="columnheader">说明</span>
                              </div>
                              {c.values.map((row, idx) => (
                                <div key={idx} className="mirror-kv-row" role="row">
                                  <span role="cell"><code>{row[0]}</code></span>
                                  <span role="cell">{row[1]}</span>
                                  <span role="cell">{row[2]}</span>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    )
                  })}
                </Stack>
              </TabsContent>
            </Tabs>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Core Logic Explainers Modal */}
      <Dialog open={logicOpen} onOpenChange={setLogicOpen}>
        <DialogContent className="fa-dialog-wide">
          <DialogHeader>
            <DialogTitle>核心逻辑解读</DialogTitle>
            <DialogDescription>拆解隐形机制、白板实例推演与常见误区对照</DialogDescription>
          </DialogHeader>
          {spec.logicExplainers && spec.logicExplainers.length > 0 ? (
            <Tabs value={effectiveLogicTabId} onValueChange={setLogicTabId}>
              <TabsList>
                {spec.logicExplainers.map((exp) => (
                  <TabsTrigger key={exp.id} value={exp.id}>
                    {exp.tab}
                  </TabsTrigger>
                ))}
              </TabsList>
              {spec.logicExplainers.map((exp) => (
                <TabsContent key={exp.id} value={exp.id}>
                  <Stack gap="sm">
                    {exp.tldr ? <div className="fa-plain-box">{exp.tldr}</div> : null}
                    {exp.steps && exp.steps.length > 0 ? (
                      <div className="mirror-overview-grid">
                        {exp.steps.map((st, idx) => (
                          <div key={idx} className="fa-fold-card">
                            <div className="fa-fold-head">
                              <span>
                                {st.badge ? `${st.badge} ` : ""}
                                {st.title}
                              </span>
                            </div>
                            <div className="fa-fold-body">
                              <div className="text-xs">{st.body}</div>
                              {st.code ? <pre className="fa-code-block">{st.code}</pre> : null}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {exp.demos?.map((demo, dIdx) => (
                      <div key={dIdx} className="fa-fold-card">
                        <div className="fa-fold-head">
                          <span>{demo.title}</span>
                          {demo.pill ? <Badge variant="outline">{demo.pill}</Badge> : null}
                        </div>
                        <div className="fa-fold-body">
                          {demo.table ? (
                            <div className="mirror-kv-list" role="table" aria-label={demo.title}>
                              <div className="mirror-kv-head" role="row">
                                {demo.table.headers.map((h, i) => (
                                  <span key={i} role="columnheader">{h}</span>
                                ))}
                              </div>
                              {demo.table.rows.map((row, ri) => (
                                <div key={ri} className="mirror-kv-row" role="row">
                                  {row.map((cell, ci) => (
                                    <span key={ci} role="cell">{cell}</span>
                                  ))}
                                </div>
                              ))}
                            </div>
                          ) : null}
                          {demo.boxes?.map((box, bIdx) => (
                            <div
                              key={bIdx}
                              className={
                                box.tone === "ok"
                                  ? "fa-ok-box"
                                  : box.tone === "bad"
                                    ? "fa-bad-box"
                                    : box.tone === "warn"
                                      ? "fa-warn-box"
                                      : "fa-plain-box"
                              }
                            >
                              <div className="text-xs font-semibold">{box.title}</div>
                              {box.body ? <div className="text-xs">{box.body}</div> : null}
                              {box.code ? <pre className="fa-code-block">{box.code}</pre> : null}
                            </div>
                          ))}
                          {demo.code ? <pre className="fa-code-block">{demo.code}</pre> : null}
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
                                onOpenMirrorItem={onOpenMirrorItem}
                              />
                            )
                          })}
                        </div>
                      </div>
                    ))}
                    {exp.myths && exp.myths.length > 0 ? (
                      <Stack gap="xs">
                        {exp.myths.map((m, mIdx) => (
                          <div key={mIdx} className="fa-warn-box">
                            <div className="text-xs font-semibold">误区：{m.no}</div>
                            <div className="text-xs font-semibold">真相：{m.yes}</div>
                            {m.detail ? <div className="text-xs">{m.detail}</div> : null}
                          </div>
                        ))}
                      </Stack>
                    ) : null}
                    {exp.jumps && exp.jumps.length > 0 ? (
                      <Inline gap="xs">
                        {exp.jumps.map((j, jIdx) => (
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
                      </Inline>
                    ) : null}
                  </Stack>
                </TabsContent>
              ))}
            </Tabs>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
