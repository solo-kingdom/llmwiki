import * as React from "react"
import { useMutation } from "@tanstack/react-query"
import {
  CompassIcon,
  DownloadIcon,
  ExpandIcon,
  FolderPlusIcon,
  GitBranchIcon,
  ImageIcon,
  InfoIcon,
  LayoutGridIcon,
  MapIcon,
  Maximize2Icon,
  Minimize2Icon,
  PencilIcon,
  PlusIcon,
  Redo2Icon,
  SaveIcon,
  ScanIcon,
  SearchIcon,
  ShrinkIcon,
  StickyNoteIcon,
  Undo2Icon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react"
import { useConfirm } from "@/components/blocks/confirm"
import { notify } from "@/components/blocks/notify"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { getMirrorItem, layoutMirrorCanvas } from "@/lib/api"
import { computeWheelZoomFactor } from "@/lib/canvas-zoom"
import type {
  CanvasDisplayMode,
  CanvasEdge,
  CanvasGroup,
  CanvasHydratedModule,
  CanvasHydratedResult,
  CanvasModuleLogic,
  CanvasModulePayload,
  CanvasNode,
  CanvasPortSide,
  MirrorFolder,
  MirrorItem,
  MirrorItemResolved,
  MirrorItemSummary,
} from "@/types"
import {
  EDGE_KIND_META,
  buildDraftEdgeCurve,
  buildFreeCanvasExportSvg,
  buildRoutedEdgeCurves,
  collectCanvasSearchEntries,
  computeCanvasBounds,
  computeFitTransform,
  edgeLabelOverlapsAnyRect,
  ensureCanvasBody,
  resolvePortPoint,
  snapToGrid,
  traceCanvasLineage,
  type CanvasLineageDirection,
  type CanvasSearchEntry,
  type ComputedEdgeCurve,
  type Point,
  type Rect,
  type RoutableEdgeInput,
} from "./free-canvas-geometry"
import {
  FreeCanvasDetailDialog,
  FreeCanvasNotesDialog,
  FreeCanvasQuickCard,
  type FreeCanvasSelection,
} from "./free-canvas-inspector"
import { FreeCanvasNodeCard } from "./free-canvas-node"
import { FreeCanvasPickerDialog } from "./free-canvas-picker-dialog"
import {
  computeProjectedFreeCanvas,
  type ProjectedEdge,
  type ProjectedNode,
  type ProjectedNoteItem,
} from "./free-canvas-projection"

export interface FreeCanvasWorkbenchProps {
  item: MirrorItemResolved
  allMirrorItems: readonly MirrorItemSummary[]
  canvasFolders: readonly MirrorFolder[]
  initialFocusNodeId?: string | null
  saving?: boolean
  onSavePayload: (nextPayload: CanvasModulePayload) => Promise<void>
  onModuleCreated: () => Promise<void>
  onDrillDownModule: (targetModuleId: string, intermediateModuleId?: string) => void
  onOpenMirrorItem: (itemId: string, focusNodeId?: string) => void
  onOpenWikiDoc: (docId: string) => void
}

type InteractionState =
  | {
      kind: "pan"
      startClientX: number
      startClientY: number
      origTx: number
      origTy: number
    }
  | {
      kind: "drag-node"
      nodeId: string
      startClientX: number
      startClientY: number
      origX: number
      origY: number
    }
  | {
      kind: "resize-node"
      nodeId: string
      startClientX: number
      startClientY: number
      origW: number
      origH: number
      minW: number
      minH: number
    }
  | {
      kind: "drag-group"
      groupId: string
      startClientX: number
      startClientY: number
      origX: number
      origY: number
      childOrig: Array<{ id: string; x: number; y: number }>
    }
  | {
      kind: "resize-group"
      groupId: string
      startClientX: number
      startClientY: number
      origW: number
      origH: number
    }
  | {
      kind: "connect"
      fromNodeId: string
      fromSide: Exclude<CanvasPortSide, "auto">
      startWorld: Point
    }

function normalizeCanvasPayload(raw: Record<string, unknown> | undefined): CanvasModulePayload {
  const payload = (raw ?? {}) as unknown as Partial<CanvasModulePayload>
  return {
    ...payload,
    moduleKind: payload.moduleKind ?? "capability",
    canvas: ensureCanvasBody(payload as CanvasModulePayload),
  }
}

function makeShortId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

function wouldCreateClientNestingCycle(
  rootId: string,
  candidateTargetId: string,
  hydrated?: CanvasHydratedResult,
): boolean {
  if (candidateTargetId === rootId) return true
  const modules = hydrated?.modules
  if (!modules) return false
  const queue: string[] = [candidateTargetId]
  const visited = new Set<string>([candidateTargetId])
  while (queue.length > 0) {
    const curId = queue.shift()!
    const mod = modules[curId]
    if (!mod) continue
    for (const child of mod.payload.canvas?.nodes ?? []) {
      if (child.nodeType !== "module" || child.displayMode !== "nested" || !child.targetId) continue
      if (child.targetId === rootId) return true
      if (!visited.has(child.targetId)) {
        visited.add(child.targetId)
        queue.push(child.targetId)
      }
    }
  }
  return false
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function FreeCanvasWorkbench({
  item,
  allMirrorItems,
  canvasFolders,
  initialFocusNodeId,
  saving = false,
  onSavePayload,
  onModuleCreated,
  onDrillDownModule,
  onOpenMirrorItem,
  onOpenWikiDoc,
}: FreeCanvasWorkbenchProps) {
  const confirm = useConfirm()
  const stageRef = React.useRef<HTMLDivElement | null>(null)
  const searchInputRef = React.useRef<HTMLInputElement | null>(null)

  const serverPayload = React.useMemo(() => normalizeCanvasPayload(item.payload), [item.payload])
  const [localDraft, setLocalDraft] = React.useState<CanvasModulePayload | null>(null)
  const [undoStack, setUndoStack] = React.useState<CanvasModulePayload[]>([])
  const [redoStack, setRedoStack] = React.useState<CanvasModulePayload[]>([])

  const draftPayload = localDraft ?? serverPayload
  const isDirty = localDraft !== null
  const body = React.useMemo(() => ensureCanvasBody(draftPayload), [draftPayload])
  const gridSize = body.gridSize ?? 12

  // On-demand hydration cache for inline-expanded sub-canvases (any depth without page navigation)
  const [extraHydrated, setExtraHydrated] = React.useState<{
    modules: Record<string, CanvasHydratedModule>
    mirror_items: NonNullable<CanvasHydratedResult["mirror_items"]>
    wiki_docs: NonNullable<CanvasHydratedResult["wiki_docs"]>
  }>({ modules: {}, mirror_items: {}, wiki_docs: {} })

  const hydrated = React.useMemo<CanvasHydratedResult | undefined>(() => {
    const base = item.canvas_hydrated
    if (
      !base &&
      Object.keys(extraHydrated.modules).length === 0 &&
      Object.keys(extraHydrated.mirror_items).length === 0 &&
      Object.keys(extraHydrated.wiki_docs).length === 0
    ) {
      return undefined
    }
    return {
      depth: base?.depth ?? 2,
      truncated: base?.truncated ?? false,
      total_resolved: base?.total_resolved ?? 0,
      payload: base?.payload ?? serverPayload,
      modules: { ...(base?.modules ?? {}), ...extraHydrated.modules },
      mirror_items: { ...(base?.mirror_items ?? {}), ...extraHydrated.mirror_items },
      wiki_docs: { ...(base?.wiki_docs ?? {}), ...extraHydrated.wiki_docs },
      used_by: base?.used_by ?? [],
    }
  }, [item.canvas_hydrated, extraHydrated, serverPayload])

  const [editable, setEditable] = React.useState(false)
  const [fullscreen, setFullscreen] = React.useState(false)
  const [quickCardOpen, setQuickCardOpen] = React.useState(() => Boolean(initialFocusNodeId))
  const [detailDialogOpen, setDetailDialogOpen] = React.useState(false)
  const [notesModal, setNotesModal] = React.useState<{
    open: boolean
    title: string
    subtitle?: string
    notes: readonly ProjectedNoteItem[]
  }>({ open: false, title: "", notes: [] })
  const [minimapOpen, setMinimapOpen] = React.useState(false)
  // Explore-mode fold, downstream multi-branch fold & inline sub-canvas expansion state
  const [blockExpandedMap, setBlockExpandedMap] = React.useState<Record<string, boolean>>({})
  const [expandedSubcanvasIds, setExpandedSubcanvasIds] = React.useState<Set<string>>(() => new Set())
  const [loadingSubcanvasIds, setLoadingSubcanvasIds] = React.useState<Set<string>>(() => new Set())
  const [collapsedBranchIds, setCollapsedBranchIds] = React.useState<Set<string>>(() => new Set())
  const [hoveredEdgeId, setHoveredEdgeId] = React.useState<string | null>(null)
  const [hoveredNodeId, setHoveredNodeId] = React.useState<string | null>(null)
  const [maxInlineDepth] = React.useState<1 | 2>(2)

  const [selection, setSelection] = React.useState<FreeCanvasSelection>(() =>
    initialFocusNodeId && serverPayload.canvas?.nodes?.some((n) => n.id === initialFocusNodeId)
      ? { kind: "node", id: initialFocusNodeId }
      : { kind: "root" },
  )
  const [lineage, setLineage] = React.useState<{ nodeId: string; dir: CanvasLineageDirection } | null>(null)
  const [pulsedNodeId, setPulsedNodeId] = React.useState<string | null>(initialFocusNodeId ?? null)

  const [searchQuery, setSearchQuery] = React.useState("")
  const [searchFocused, setSearchFocused] = React.useState(false)
  const [pickerState, setPickerState] = React.useState<{
    open: boolean
    tab: "pick" | "create"
    nonce: number
  }>({ open: false, tab: "pick", nonce: 0 })

  const [viewport, setViewport] = React.useState<{ tx: number; ty: number; scale: number }>({
    tx: 48,
    ty: 68,
    scale: 1,
  })
  const [stageSize, setStageSize] = React.useState<{ w: number; h: number }>({ w: 960, h: 600 })
  const [interactionKind, setInteractionKind] = React.useState<InteractionState["kind"] | null>(null)
  const [connectDraft, setConnectDraft] = React.useState<{
    fromSide: Exclude<CanvasPortSide, "auto">
    startWorld: Point
    cursorWorld: Point
  } | null>(null)

  const activeGestureRef = React.useRef<InteractionState | null>(null)
  const gridSizeRef = React.useRef(gridSize)
  React.useEffect(() => {
    gridSizeRef.current = gridSize
  }, [gridSize])

  const viewportRef = React.useRef(viewport)
  React.useEffect(() => {
    viewportRef.current = viewport
  }, [viewport])

  const draftRef = React.useRef(draftPayload)
  React.useEffect(() => {
    draftRef.current = draftPayload
  }, [draftPayload])

  const preDragSnapshotRef = React.useRef<CanvasModulePayload | null>(null)
  const gestureMovedRef = React.useRef(false)
  const pulseTimerRef = React.useRef<number | null>(null)

  const triggerPulse = React.useCallback((nodeId: string) => {
    setPulsedNodeId(nodeId)
    if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current)
    pulseTimerRef.current = window.setTimeout(() => {
      setPulsedNodeId(null)
    }, 2200)
  }, [])

  React.useEffect(() => {
    return () => {
      if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current)
    }
  }, [])

  // Track stage size via ResizeObserver
  React.useEffect(() => {
    const el = stageRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const sync = () => {
      setStageSize({
        w: Math.max(240, el.clientWidth || 960),
        h: Math.max(180, el.clientHeight || 600),
      })
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const centerOnRect = React.useCallback((rect: Rect, padding = 44) => {
    const el = stageRef.current
    const fullW = Math.max(240, el?.clientWidth || 960)
    const vh = Math.max(180, el?.clientHeight || 600)
    const next = computeFitTransform(rect, fullW, vh, padding)
    setViewport(next)
  }, [])

  const projectedScene = React.useMemo(() => {
    if (editable) return null
    return computeProjectedFreeCanvas({
      rootItemId: item.id,
      body,
      hydrated,
      blockExpandedMap,
      expandedSubcanvasIds,
      collapsedBranchIds,
    })
  }, [editable, item.id, body, hydrated, blockExpandedMap, expandedSubcanvasIds, collapsedBranchIds])

  const projectedSceneRef = React.useRef(projectedScene)
  const expandedSubcanvasIdsRef = React.useRef(expandedSubcanvasIds)
  const loadingSubcanvasIdsRef = React.useRef(loadingSubcanvasIds)
  const pendingViewportActionRef = React.useRef<
    | { kind: "fit" }
    | { kind: "focus-halo"; projId: string }
    | { kind: "ensure-visible"; projId: string }
    | null
  >(null)

  const fitToViewport = React.useCallback(() => {
    const scene = projectedSceneRef.current
    if (scene) {
      const bounds = computeCanvasBounds(
        [
          ...scene.groups,
          ...scene.halos.map((h) => ({ id: h.parentProjId, title: h.title, x: h.x, y: h.y, w: h.w, h: h.h })),
        ],
        scene.nodes.map((n) => n.node),
      )
      centerOnRect(bounds, 44)
      return
    }
    const curBody = ensureCanvasBody(draftRef.current)
    const bounds = computeCanvasBounds(curBody.groups, curBody.nodes)
    centerOnRect(bounds, 44)
  }, [centerOnRect])

  React.useLayoutEffect(() => {
    expandedSubcanvasIdsRef.current = expandedSubcanvasIds
  }, [expandedSubcanvasIds])

  React.useLayoutEffect(() => {
    loadingSubcanvasIdsRef.current = loadingSubcanvasIds
  }, [loadingSubcanvasIds])

  React.useLayoutEffect(() => {
    projectedSceneRef.current = projectedScene
    const action = pendingViewportActionRef.current
    if (!action) return
    pendingViewportActionRef.current = null
    if (action.kind === "fit") {
      fitToViewport()
      return
    }
    if (action.kind === "focus-halo" && projectedScene) {
      const el = stageRef.current
      const halo = projectedScene.halos.find((h) => h.parentProjId === action.projId)
      const owner = projectedScene.nodes.find((n) => n.projId === action.projId)?.node
      if (!el || !halo) return
      const curVp = viewportRef.current
      const sw = Math.max(240, el.clientWidth || 960)
      const sh = Math.max(180, el.clientHeight || 600)
      const haloRightScreen = (halo.x + halo.w) * curVp.scale + curVp.tx
      const haloBottomScreen = (halo.y + halo.h) * curVp.scale + curVp.ty
      const haloTopScreen = halo.y * curVp.scale + curVp.ty
      const haloLeftScreen = halo.x * curVp.scale + curVp.tx
      const overflows =
        haloRightScreen > sw - 28 ||
        haloBottomScreen > sh - 28 ||
        haloTopScreen < 60 ||
        haloLeftScreen < 24
      if (overflows) {
        const focusRect: Rect = owner
          ? {
              x: Math.min(owner.x, halo.x) - 24,
              y: Math.min(owner.y, halo.y) - 24,
              w: Math.max(owner.x + owner.w, halo.x + halo.w) - Math.min(owner.x, halo.x) + 48,
              h: Math.max(owner.y + owner.h, halo.y + halo.h) - Math.min(owner.y, halo.y) + 48,
            }
          : { x: halo.x - 24, y: halo.y - 24, w: halo.w + 48, h: halo.h + 48 }
        centerOnRect(focusRect, 56)
      }
      return
    }
    if (action.kind === "ensure-visible" && projectedScene) {
      const el = stageRef.current
      const target = projectedScene.nodes.find((n) => n.projId === action.projId)?.node
      if (!el || !target) return
      const curVp = viewportRef.current
      const sw = Math.max(240, el.clientWidth || 960)
      const sh = Math.max(180, el.clientHeight || 600)
      const sx1 = target.x * curVp.scale + curVp.tx
      const sx2 = (target.x + target.w) * curVp.scale + curVp.tx
      const sy1 = target.y * curVp.scale + curVp.ty
      const sy2 = (target.y + target.h) * curVp.scale + curVp.ty
      if (sx2 < 48 || sx1 > sw - 48 || sy2 < 60 || sy1 > sh - 48) {
        fitToViewport()
      }
    }
  }, [projectedScene, editable, fitToViewport, centerOnRect])

  const hydratedRef = React.useRef(hydrated)
  React.useEffect(() => {
    hydratedRef.current = hydrated
  }, [hydrated])

  const handleOpenBlockNotes = React.useCallback(
    (ownerTitle: string, notes: readonly ProjectedNoteItem[]) => {
      setNotesModal({
        open: true,
        title: `${ownerTitle} · 便签`,
        subtitle: "归属于该逻辑块的业务说明与边界约束",
        notes,
      })
    },
    [],
  )

  const handleOpenGlobalNotes = React.useCallback(
    (notes: readonly ProjectedNoteItem[]) => {
      setNotesModal({
        open: true,
        title: `${item.title} · 全局便签`,
        subtitle: "当前画布全局说明、核心闭环与架构边界",
        notes,
      })
    },
    [item.title],
  )

  const handleToggleBlockFold = React.useCallback((projId: string, currentlyExpanded?: boolean) => {
    const projectedNode = projectedSceneRef.current?.nodes.find((n) => n.projId === projId)
    setBlockExpandedMap((prev) => {
      const cur =
        currentlyExpanded !== undefined
          ? currentlyExpanded
          : projectedNode
            ? !projectedNode.collapsed
            : Object.prototype.hasOwnProperty.call(prev, projId)
              ? Boolean(prev[projId])
              : false
      return { ...prev, [projId]: !cur }
    })
  }, [])

  const handleToggleBranchFold = React.useCallback((projId: string) => {
    setCollapsedBranchIds((prev) => {
      const next = new Set(prev)
      if (next.has(projId)) {
        next.delete(projId)
      } else {
        next.add(projId)
      }
      return next
    })
  }, [])

  const handleToggleSubcanvas = React.useCallback(async (projId: string, targetModuleId: string) => {
    // Check current expansion synchronously via ref (React 18/19 state updaters are queued asynchronously)
    if (expandedSubcanvasIdsRef.current.has(projId)) {
      const next = new Set<string>()
      const prefix = `${projId}::`
      for (const id of expandedSubcanvasIdsRef.current) {
        if (id === projId || id.startsWith(prefix)) continue
        next.add(id)
      }
      expandedSubcanvasIdsRef.current = next
      pendingViewportActionRef.current =
        next.size === 0 ? { kind: "fit" } : { kind: "ensure-visible", projId }
      setExpandedSubcanvasIds(next)
      setCollapsedBranchIds((prev) => {
        let changed = false
        const cleaned = new Set<string>()
        for (const id of prev) {
          if (id.startsWith(prefix)) {
            changed = true
            continue
          }
          cleaned.add(id)
        }
        return changed ? cleaned : prev
      })
      setSelection((cur) => {
        if (cur.kind === "inline_node" && (cur.projId === projId || cur.projId.startsWith(prefix))) {
          return projId.includes("::") ? { kind: "root" } : { kind: "node", id: projId }
        }
        if (cur.kind === "inline_edge" && cur.edgeId.startsWith(prefix)) {
          return { kind: "root" }
        }
        return cur
      })
      return
    }

    if (loadingSubcanvasIdsRef.current.has(projId)) return

    // Check whether this module and all its direct child references are already hydrated
    const curHyd = hydratedRef.current
    const existingMod = curHyd?.modules[targetModuleId]
    const needsFetch = (() => {
      if (!existingMod) return true
      const childNodes = existingMod.payload.canvas?.nodes ?? []
      if (childNodes.length === 0 && existingMod.stats.childCount > 0) return true
      for (const cn of childNodes) {
        if (!cn.targetId) continue
        if (cn.nodeType === "module" && !curHyd?.modules[cn.targetId]) return true
        if (cn.nodeType === "mirror_item" && !curHyd?.mirror_items[cn.targetId]) return true
        if (cn.nodeType === "wiki_document" && !curHyd?.wiki_docs[cn.targetId]) return true
      }
      return false
    })()

    if (needsFetch) {
      const nextLoading = new Set(loadingSubcanvasIdsRef.current)
      nextLoading.add(projId)
      loadingSubcanvasIdsRef.current = nextLoading
      setLoadingSubcanvasIds(nextLoading)
      try {
        const loaded = await getMirrorItem(targetModuleId, true, 1)
        const loadedPayload = normalizeCanvasPayload(loaded.payload)
        const loadedNodes = loadedPayload.canvas?.nodes ?? []
        const loadedEntry: CanvasHydratedModule = {
          id: loaded.id,
          slug: loaded.slug,
          title: loaded.title,
          subtitle: loaded.subtitle,
          plain: loaded.plain,
          folder_path: loaded.folder_path,
          status: loaded.status,
          source_ref: loaded.source_ref,
          verified_at: loaded.verified_at,
          tags: loaded.tags,
          version: loaded.version,
          payload: loadedPayload,
          stats: {
            childCount: loadedNodes.length,
            nestedCount: loadedNodes.filter((n) => n.displayMode === "nested").length,
            edgeCount: loadedPayload.canvas?.edges?.length ?? 0,
            groupCount: loadedPayload.canvas?.groups?.length ?? 0,
            ruleCount: loadedPayload.logic?.rules?.length ?? 0,
            stepCount: loadedPayload.logic?.steps?.length ?? 0,
          },
        }
        const subHyd = loaded.canvas_hydrated
        setExtraHydrated((prev) => ({
          modules: {
            ...prev.modules,
            ...(subHyd?.modules ?? {}),
            [loaded.id]: loadedEntry,
          },
          mirror_items: {
            ...prev.mirror_items,
            ...(subHyd?.mirror_items ?? {}),
          },
          wiki_docs: {
            ...prev.wiki_docs,
            ...(subHyd?.wiki_docs ?? {}),
          },
        }))
      } catch (err) {
        notify.error(err instanceof Error ? `加载子画布失败：${err.message}` : "加载子画布失败")
        return
      } finally {
        const cleaned = new Set(loadingSubcanvasIdsRef.current)
        cleaned.delete(projId)
        loadingSubcanvasIdsRef.current = cleaned
        setLoadingSubcanvasIds(cleaned)
      }
    }

    const nextExpanded = new Set(expandedSubcanvasIdsRef.current)
    nextExpanded.add(projId)
    expandedSubcanvasIdsRef.current = nextExpanded
    pendingViewportActionRef.current = { kind: "focus-halo", projId }
    setExpandedSubcanvasIds(nextExpanded)
  }, [])

  const handleExpandAllBlocks = React.useCallback(() => {
    const next: Record<string, boolean> = {}
    for (const n of body.nodes) {
      if (n.nodeType === "module" && n.displayMode !== "nested" && n.variant !== "pill") {
        next[n.id] = true
      }
    }
    setBlockExpandedMap((prev) => ({ ...prev, ...next }))
    setCollapsedBranchIds(new Set())
  }, [body.nodes])

  const handleCollapseAll = React.useCallback(() => {
    const next: Record<string, boolean> = {}
    for (const n of body.nodes) {
      next[n.id] = false
    }
    expandedSubcanvasIdsRef.current = new Set()
    pendingViewportActionRef.current = { kind: "fit" }
    setBlockExpandedMap(next)
    setExpandedSubcanvasIds(new Set())
    setSelection((cur) => (cur.kind === "inline_node" || cur.kind === "inline_edge" ? { kind: "root" } : cur))
  }, [body.nodes])

  // Initial fit / focus on mount (async timer avoids sync setState-in-effect)
  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      const curBody = ensureCanvasBody(draftRef.current)
      if (initialFocusNodeId) {
        const target = curBody.nodes.find((n) => n.id === initialFocusNodeId)
        if (target) {
          centerOnRect({ x: target.x - 100, y: target.y - 80, w: target.w + 200, h: target.h + 160 }, 72)
          triggerPulse(target.id)
          return
        }
      }
      fitToViewport()
    }, 36)
    return () => window.clearTimeout(timer)
  }, [initialFocusNodeId, centerOnRect, fitToViewport, triggerPulse])

  // Re-fit smoothly on fullscreen toggle
  React.useEffect(() => {
    const raf = window.requestAnimationFrame(() => fitToViewport())
    return () => window.cancelAnimationFrame(raf)
  }, [fullscreen, fitToViewport])

  // Non-passive native wheel zoom centered at cursor
  React.useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement | null)?.closest("[data-fc-hud='1']")) return
      e.preventDefault()
      const factor = computeWheelZoomFactor(e)
      if (factor === 1) return
      const rect = el.getBoundingClientRect()
      const mx = e.clientX - rect.left
      const my = e.clientY - rect.top
      const cur = viewportRef.current
      const nextScale = Math.max(0.2, Math.min(2.4, cur.scale * factor))
      if (nextScale === cur.scale) return
      const ratio = nextScale / cur.scale
      const next = {
        scale: nextScale,
        tx: mx - (mx - cur.tx) * ratio,
        ty: my - (my - cur.ty) * ratio,
      }
      viewportRef.current = next
      setViewport(next)
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [])

  // Draft mutation helpers with undo/redo
  const commitDraft = React.useCallback((updater: (prev: CanvasModulePayload) => CanvasModulePayload) => {
    setLocalDraft((prev) => {
      const base = prev ?? draftRef.current
      const next = updater(base)
      setUndoStack((stack) => [...stack.slice(-39), base])
      setRedoStack([])
      return next
    })
  }, [])

  const applyTransientDraft = React.useCallback((updater: (prev: CanvasModulePayload) => CanvasModulePayload) => {
    setLocalDraft((prev) => updater(prev ?? draftRef.current))
  }, [])

  const handleUndo = React.useCallback(() => {
    setUndoStack((stack) => {
      if (stack.length === 0) return stack
      const previous = stack[stack.length - 1]!
      setRedoStack((r) => [...r.slice(-39), draftRef.current])
      setLocalDraft(previous)
      return stack.slice(0, -1)
    })
  }, [])

  const handleRedo = React.useCallback(() => {
    setRedoStack((stack) => {
      if (stack.length === 0) return stack
      const next = stack[stack.length - 1]!
      setUndoStack((u) => [...u.slice(-39), draftRef.current])
      setLocalDraft(next)
      return stack.slice(0, -1)
    })
  }, [])

  const handleSave = React.useCallback(async () => {
    try {
      await onSavePayload(draftRef.current)
      setLocalDraft(null)
      setUndoStack([])
      setRedoStack([])
    } catch {
      // Error notification handled by caller mutation
    }
  }, [onSavePayload])

  const handleToggleMode = React.useCallback(
    async (nextEditable: boolean) => {
      if (nextEditable === editable) return
      if (!nextEditable && isDirty) {
        const ok = await confirm({
          title: "放弃未保存的画布修改？",
          description: "当前编辑态有尚未保存的更改，切回探索模式将还原到上次保存版本。",
          confirmLabel: "放弃并切回探索",
          destructive: true,
        })
        if (!ok) return
        setLocalDraft(null)
        setUndoStack([])
        setRedoStack([])
      }
      pendingViewportActionRef.current = { kind: "fit" }
      setEditable(nextEditable)
    },
    [editable, isDirty, confirm],
  )

  const layoutMut = useMutation({
    mutationFn: () =>
      layoutMirrorCanvas(draftRef.current, {
        force: true,
        selfId: item.id,
        selfSlug: item.slug,
      }),
    onSuccess: (res) => {
      commitDraft(() => normalizeCanvasPayload(res.payload as unknown as Record<string, unknown>))
      notify.success("已自动排布画布，确认后点击保存")
      window.setTimeout(() => fitToViewport(), 40)
    },
    onError: (err: Error) => notify.error(err, "自动排布失败"),
  })

  // Screen -> World coordinate conversion
  const clientToWorld = React.useCallback((clientX: number, clientY: number): Point => {
    const el = stageRef.current
    const rect = el?.getBoundingClientRect()
    const cur = viewportRef.current
    const sx = clientX - (rect?.left ?? 0)
    const sy = clientY - (rect?.top ?? 0)
    return {
      x: (sx - cur.tx) / cur.scale,
      y: (sy - cur.ty) / cur.scale,
    }
  }, [])

  const viewportCenterWorld = React.useCallback((): Point => {
    const el = stageRef.current
    const cur = viewportRef.current
    const vw = el?.clientWidth || stageSize.w
    const vh = el?.clientHeight || stageSize.h
    return {
      x: snapToGrid((vw / 2 - cur.tx) / cur.scale, gridSize),
      y: snapToGrid((vh / 2 - cur.ty) / cur.scale, gridSize),
    }
  }, [stageSize.w, stageSize.h, gridSize])

  // Node / Edge / Group CRUD
  const handleAddGroup = () => {
    const center = viewportCenterWorld()
    const id = makeShortId("grp")
    const group: CanvasGroup = {
      id,
      title: "新业务分组",
      subtitle: "",
      tone: "indigo",
      x: snapToGrid(center.x - 220, gridSize),
      y: snapToGrid(center.y - 140, gridSize),
      w: 440,
      h: 280,
    }
    commitDraft((prev) => {
      const b = ensureCanvasBody(prev)
      return { ...prev, canvas: { ...b, groups: [...b.groups, group] } }
    })
    setSelection({ kind: "group", id })
    setQuickCardOpen(true)
  }

  const handleAddNote = () => {
    const center = viewportCenterWorld()
    const id = makeShortId("note")
    const note: CanvasNode = {
      id,
      nodeType: "note",
      variant: "note",
      title: "业务说明便签",
      body: "记录该区域的关键假设、边界或待办事项…",
      x: snapToGrid(center.x - 102, gridSize),
      y: snapToGrid(center.y - 48, gridSize),
      w: 204,
      h: 96,
    }
    commitDraft((prev) => {
      const b = ensureCanvasBody(prev)
      return { ...prev, canvas: { ...b, nodes: [...b.nodes, note] } }
    })
    setSelection({ kind: "node", id })
    setQuickCardOpen(true)
  }

  const insertCanvasNode = (cfg: {
    nodeType: "module" | "mirror_item" | "wiki_document"
    targetId: string
    targetCategory?: string
    targetSlug?: string
    displayMode?: CanvasDisplayMode
    roleLabel?: string
  }) => {
    if (
      cfg.nodeType === "module" &&
      cfg.displayMode === "nested" &&
      wouldCreateClientNestingCycle(item.id, cfg.targetId, hydrated)
    ) {
      notify.error("不能嵌套该模块：会形成循环嵌套，已改为引用卡片形态")
      cfg = { ...cfg, displayMode: "card" }
    }
    const center = viewportCenterWorld()
    const isNested = cfg.nodeType === "module" && cfg.displayMode === "nested"
    const isRef = cfg.nodeType === "mirror_item" || cfg.nodeType === "wiki_document"
    const w = isNested ? 252 : isRef ? 216 : 204
    const h = isNested ? 180 : isRef ? 38 : 44
    const offset = (body.nodes.length % 5) * 24
    const id = makeShortId("n")
    const node: CanvasNode = {
      id,
      nodeType: cfg.nodeType,
      targetId: cfg.targetId,
      ...(cfg.targetCategory ? { targetCategory: cfg.targetCategory } : {}),
      ...(cfg.targetSlug ? { targetSlug: cfg.targetSlug } : {}),
      ...(cfg.nodeType === "module" ? { displayMode: cfg.displayMode ?? "card" } : {}),
      ...(isNested ? { variant: "panel" } : { variant: "pill" }),
      ...(cfg.roleLabel ? { roleLabel: cfg.roleLabel } : {}),
      x: snapToGrid(center.x - w / 2 + offset, gridSize),
      y: snapToGrid(center.y - h / 2 + offset, gridSize),
      w,
      h,
    }
    commitDraft((prev) => {
      const b = ensureCanvasBody(prev)
      return { ...prev, canvas: { ...b, nodes: [...b.nodes, node] } }
    })
    setSelection({ kind: "node", id })
    setQuickCardOpen(true)
  }

  const handleCreatedAndInsert = async (
    created: MirrorItem,
    displayMode: CanvasDisplayMode,
    roleLabel?: string,
  ) => {
    await onModuleCreated()
    insertCanvasNode({
      nodeType: "module",
      targetId: created.id,
      targetCategory: "canvas",
      targetSlug: created.slug,
      displayMode,
      ...(roleLabel ? { roleLabel } : {}),
    })
  }

  const handleUpdateNode = (
    nodeId: string,
    patch: Partial<CanvasNode>,
    clearKeys?: ReadonlyArray<keyof CanvasNode>,
  ) => {
    commitDraft((prev) => {
      const b = ensureCanvasBody(prev)
      return {
        ...prev,
        canvas: {
          ...b,
          nodes: b.nodes.map((n) => {
            if (n.id !== nodeId) return n
            const next: CanvasNode = { ...n, ...patch }
            if (clearKeys) {
              for (const k of clearKeys) {
                delete next[k]
              }
            }
            return next
          }),
        },
      }
    })
  }

  const handleToggleNodeDisplayMode = (nodeId: string) => {
    const node = body.nodes.find((n) => n.id === nodeId)
    if (!node || node.nodeType !== "module" || !node.targetId) return
    const nextMode: CanvasDisplayMode = node.displayMode === "nested" ? "card" : "nested"
    if (nextMode === "nested" && wouldCreateClientNestingCycle(item.id, node.targetId, hydrated)) {
      notify.error("不能切换为嵌套形态：目标模块与当前画布存在循环嵌套依赖")
      return
    }
    const nextW = nextMode === "nested" ? Math.max(node.w, 252) : Math.min(node.w, 216)
    const nextH = nextMode === "nested" ? Math.max(node.h, 180) : Math.min(node.h, 72)
    handleUpdateNode(nodeId, {
      displayMode: nextMode,
      variant: nextMode === "nested" ? "panel" : "card",
      w: nextW,
      h: nextH,
    })
  }

  const handleDeleteNode = React.useCallback(
    (nodeId: string) => {
      commitDraft((prev) => {
        const b = ensureCanvasBody(prev)
        return {
          ...prev,
          canvas: {
            ...b,
            nodes: b.nodes.filter((n) => n.id !== nodeId),
            edges: b.edges.filter((e) => e.from !== nodeId && e.to !== nodeId),
          },
        }
      })
      setSelection((sel) => (sel.kind === "node" && sel.id === nodeId ? { kind: "root" } : sel))
    },
    [commitDraft],
  )

  const handleUpdateEdge = (edgeId: string, patch: Partial<CanvasEdge>) => {
    commitDraft((prev) => {
      const b = ensureCanvasBody(prev)
      return {
        ...prev,
        canvas: {
          ...b,
          edges: b.edges.map((e) => (e.id === edgeId ? { ...e, ...patch } : e)),
        },
      }
    })
  }

  const handleDeleteEdge = React.useCallback(
    (edgeId: string) => {
      commitDraft((prev) => {
        const b = ensureCanvasBody(prev)
        return {
          ...prev,
          canvas: {
            ...b,
            edges: b.edges.filter((e) => e.id !== edgeId),
          },
        }
      })
      setSelection((sel) => (sel.kind === "edge" && sel.id === edgeId ? { kind: "root" } : sel))
    },
    [commitDraft],
  )

  const handleUpdateGroup = (groupId: string, patch: Partial<CanvasGroup>) => {
    commitDraft((prev) => {
      const b = ensureCanvasBody(prev)
      return {
        ...prev,
        canvas: {
          ...b,
          groups: b.groups.map((g) => (g.id === groupId ? { ...g, ...patch } : g)),
        },
      }
    })
  }

  const handleDeleteGroup = React.useCallback(
    (groupId: string) => {
      commitDraft((prev) => {
        const b = ensureCanvasBody(prev)
        return {
          ...prev,
          canvas: {
            ...b,
            groups: b.groups.filter((g) => g.id !== groupId),
            nodes: b.nodes.map((n) => {
              if (n.parentGroupId !== groupId) return n
              const next: CanvasNode = { ...n }
              delete next.parentGroupId
              return next
            }),
          },
        }
      })
      setSelection((sel) => (sel.kind === "group" && sel.id === groupId ? { kind: "root" } : sel))
    },
    [commitDraft],
  )

  const handleUpdateRootMeta = (patch: Partial<Pick<CanvasModulePayload, "moduleKind" | "tone" | "owner">>) => {
    commitDraft((prev) => ({ ...prev, ...patch }))
  }

  const handleUpdateRootLogic = (nextLogic: CanvasModuleLogic) => {
    commitDraft((prev) => ({ ...prev, logic: nextLogic }))
  }

  const createEdgeBetween = React.useCallback(
    (
      fromNodeId: string,
      fromSide: Exclude<CanvasPortSide, "auto">,
      toNodeId: string,
      toSide: CanvasPortSide,
    ) => {
      if (fromNodeId === toNodeId) return
      const id = makeShortId("e")
      const edge: CanvasEdge = {
        id,
        from: fromNodeId,
        to: toNodeId,
        fromPort: fromSide,
        toPort: toSide,
        edgeKind: "flow",
        label: "",
      }
      commitDraft((prev) => {
        const b = ensureCanvasBody(prev)
        return { ...prev, canvas: { ...b, edges: [...b.edges, edge] } }
      })
      setSelection({ kind: "edge", id })
      setQuickCardOpen(true)
    },
    [commitDraft],
  )

  // Pointer interaction lifecycle (synchronous ref-backed so fast drags & port connects never race)
  const beginGesture = React.useCallback((gesture: InteractionState) => {
    activeGestureRef.current = gesture
    setInteractionKind(gesture.kind)
  }, [])

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement | null)?.closest("[data-fc-hud='1']")) return
    setSearchFocused(false)
    setSelection({ kind: "root" })
    setQuickCardOpen(false)
    beginGesture({
      kind: "pan",
      startClientX: e.clientX,
      startClientY: e.clientY,
      origTx: viewport.tx,
      origTy: viewport.ty,
    })
  }

  const handleStartDragNode = (e: React.PointerEvent, node: CanvasNode) => {
    if (!editable || e.button !== 0) return
    e.stopPropagation()
    preDragSnapshotRef.current = draftRef.current
    gestureMovedRef.current = false
    setSelection({ kind: "node", id: node.id })
    beginGesture({
      kind: "drag-node",
      nodeId: node.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: node.x,
      origY: node.y,
    })
  }

  const handleStartResizeNode = (e: React.PointerEvent, node: CanvasNode) => {
    if (!editable || e.button !== 0) return
    e.stopPropagation()
    preDragSnapshotRef.current = draftRef.current
    gestureMovedRef.current = false
    setSelection({ kind: "node", id: node.id })
    const isNested = node.nodeType === "module" && node.displayMode === "nested"
    beginGesture({
      kind: "resize-node",
      nodeId: node.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origW: node.w,
      origH: node.h,
      minW: isNested ? 204 : 96,
      minH: isNested ? 120 : 32,
    })
  }

  const handleStartDragGroup = (e: React.PointerEvent, group: CanvasGroup) => {
    if (!editable || e.button !== 0) return
    e.stopPropagation()
    preDragSnapshotRef.current = draftRef.current
    gestureMovedRef.current = false
    setSelection({ kind: "group", id: group.id })
    const childOrig = body.nodes
      .filter((n) => n.parentGroupId === group.id)
      .map((n) => ({ id: n.id, x: n.x, y: n.y }))
    beginGesture({
      kind: "drag-group",
      groupId: group.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: group.x,
      origY: group.y,
      childOrig,
    })
  }

  const handleStartResizeGroup = (e: React.PointerEvent, group: CanvasGroup) => {
    if (!editable || e.button !== 0) return
    e.stopPropagation()
    preDragSnapshotRef.current = draftRef.current
    gestureMovedRef.current = false
    setSelection({ kind: "group", id: group.id })
    beginGesture({
      kind: "resize-group",
      groupId: group.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origW: group.w,
      origH: group.h,
    })
  }

  const handleStartConnectPort = (
    e: React.PointerEvent,
    node: CanvasNode,
    side: Exclude<CanvasPortSide, "auto">,
  ) => {
    if (!editable || e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const startWorld = resolvePortPoint(node, side)
    const cursorWorld = clientToWorld(e.clientX, e.clientY)
    setConnectDraft({ fromSide: side, startWorld, cursorWorld })
    beginGesture({
      kind: "connect",
      fromNodeId: node.id,
      fromSide: side,
      startWorld,
    })
  }

  React.useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const gesture = activeGestureRef.current
      if (!gesture) return
      const curScale = viewportRef.current.scale
      const gSize = gridSizeRef.current
      if (gesture.kind === "pan") {
        setViewport((prev) => ({
          ...prev,
          tx: gesture.origTx + (e.clientX - gesture.startClientX),
          ty: gesture.origTy + (e.clientY - gesture.startClientY),
        }))
        return
      }
      if (gesture.kind === "drag-node") {
        const dx = (e.clientX - gesture.startClientX) / curScale
        const dy = (e.clientY - gesture.startClientY) / curScale
        const nextX = snapToGrid(gesture.origX + dx, gSize)
        const nextY = snapToGrid(gesture.origY + dy, gSize)
        gestureMovedRef.current = nextX !== gesture.origX || nextY !== gesture.origY
        applyTransientDraft((prev) => {
          const b = ensureCanvasBody(prev)
          return {
            ...prev,
            canvas: {
              ...b,
              nodes: b.nodes.map((n) => (n.id === gesture.nodeId ? { ...n, x: nextX, y: nextY } : n)),
            },
          }
        })
        return
      }
      if (gesture.kind === "resize-node") {
        const dx = (e.clientX - gesture.startClientX) / curScale
        const dy = (e.clientY - gesture.startClientY) / curScale
        const nextW = Math.max(gesture.minW, snapToGrid(gesture.origW + dx, gSize))
        const nextH = Math.max(gesture.minH, snapToGrid(gesture.origH + dy, gSize))
        gestureMovedRef.current = nextW !== gesture.origW || nextH !== gesture.origH
        applyTransientDraft((prev) => {
          const b = ensureCanvasBody(prev)
          return {
            ...prev,
            canvas: {
              ...b,
              nodes: b.nodes.map((n) => (n.id === gesture.nodeId ? { ...n, w: nextW, h: nextH } : n)),
            },
          }
        })
        return
      }
      if (gesture.kind === "drag-group") {
        const dx = snapToGrid((e.clientX - gesture.startClientX) / curScale, gSize)
        const dy = snapToGrid((e.clientY - gesture.startClientY) / curScale, gSize)
        const nextX = gesture.origX + dx
        const nextY = gesture.origY + dy
        gestureMovedRef.current = dx !== 0 || dy !== 0
        const childMap = new Map(gesture.childOrig.map((c) => [c.id, c]))
        applyTransientDraft((prev) => {
          const b = ensureCanvasBody(prev)
          return {
            ...prev,
            canvas: {
              ...b,
              groups: b.groups.map((g) => (g.id === gesture.groupId ? { ...g, x: nextX, y: nextY } : g)),
              nodes: b.nodes.map((n) => {
                const orig = childMap.get(n.id)
                return orig ? { ...n, x: orig.x + dx, y: orig.y + dy } : n
              }),
            },
          }
        })
        return
      }
      if (gesture.kind === "resize-group") {
        const dx = (e.clientX - gesture.startClientX) / curScale
        const dy = (e.clientY - gesture.startClientY) / curScale
        const nextW = Math.max(240, snapToGrid(gesture.origW + dx, gSize))
        const nextH = Math.max(160, snapToGrid(gesture.origH + dy, gSize))
        gestureMovedRef.current = nextW !== gesture.origW || nextH !== gesture.origH
        applyTransientDraft((prev) => {
          const b = ensureCanvasBody(prev)
          return {
            ...prev,
            canvas: {
              ...b,
              groups: b.groups.map((g) => (g.id === gesture.groupId ? { ...g, w: nextW, h: nextH } : g)),
            },
          }
        })
        return
      }
      if (gesture.kind === "connect") {
        const cursorWorld = clientToWorld(e.clientX, e.clientY)
        setConnectDraft({
          fromSide: gesture.fromSide,
          startWorld: gesture.startWorld,
          cursorWorld,
        })
      }
    }

    const onUp = (e: PointerEvent) => {
      const gesture = activeGestureRef.current
      if (!gesture) return
      activeGestureRef.current = null
      setInteractionKind(null)
      setConnectDraft(null)

      if (
        (gesture.kind === "drag-node" ||
          gesture.kind === "resize-node" ||
          gesture.kind === "drag-group" ||
          gesture.kind === "resize-group") &&
        gestureMovedRef.current &&
        preDragSnapshotRef.current
      ) {
        const snap = preDragSnapshotRef.current
        setUndoStack((stack) => [...stack.slice(-39), snap])
        setRedoStack([])
      }

      if (gesture.kind === "connect") {
        let connected = false
        const targetEl = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null
        const portEl = targetEl?.closest("[data-fc-port]") as HTMLElement | null
        if (portEl?.dataset.fcPort) {
          const [toNodeId, toSide] = portEl.dataset.fcPort.split(":") as [
            string,
            Exclude<CanvasPortSide, "auto">,
          ]
          if (toNodeId && toNodeId !== gesture.fromNodeId) {
            createEdgeBetween(gesture.fromNodeId, gesture.fromSide, toNodeId, toSide)
            connected = true
          }
        } else {
          const nodeEl = targetEl?.closest("[data-fc-node]") as HTMLElement | null
          const toNodeId = nodeEl?.dataset.fcNode
          if (toNodeId && toNodeId !== gesture.fromNodeId) {
            createEdgeBetween(gesture.fromNodeId, gesture.fromSide, toNodeId, "auto")
            connected = true
          }
        }
        // Magnetic geometric fallback in world space so fast drops near ports always snap cleanly
        if (!connected) {
          const dropWorld = clientToWorld(e.clientX, e.clientY)
          const curScale = Math.max(0.2, viewportRef.current.scale)
          const portSnapDist = 28 / curScale
          const curNodes = ensureCanvasBody(draftRef.current).nodes
          const sides: ReadonlyArray<Exclude<CanvasPortSide, "auto">> = ["top", "right", "bottom", "left"]
          let bestPort: { nodeId: string; side: Exclude<CanvasPortSide, "auto">; dist: number } | null = null
          for (const n of curNodes) {
            if (n.id === gesture.fromNodeId) continue
            for (const s of sides) {
              const p = resolvePortPoint(n, s)
              const dist = Math.hypot(dropWorld.x - p.x, dropWorld.y - p.y)
              if (dist <= portSnapDist && (!bestPort || dist < bestPort.dist)) {
                bestPort = { nodeId: n.id, side: s, dist }
              }
            }
          }
          if (bestPort) {
            createEdgeBetween(gesture.fromNodeId, gesture.fromSide, bestPort.nodeId, bestPort.side)
          } else {
            const pad = 10 / curScale
            const hitNode = curNodes.find(
              (n) =>
                n.id !== gesture.fromNodeId &&
                dropWorld.x >= n.x - pad &&
                dropWorld.x <= n.x + n.w + pad &&
                dropWorld.y >= n.y - pad &&
                dropWorld.y <= n.y + n.h + pad,
            )
            if (hitNode) {
              createEdgeBetween(gesture.fromNodeId, gesture.fromSide, hitNode.id, "auto")
            }
          }
        }
      }
      preDragSnapshotRef.current = null
      gestureMovedRef.current = false
    }

    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp, true)
    return () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp, true)
    }
  }, [applyTransientDraft, clientToWorld, createEdgeBetween])

  // Keyboard shortcuts
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (pickerState.open || detailDialogOpen || notesModal.open) return
      const target = e.target as HTMLElement | null
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && editable) {
        e.preventDefault()
        if (isDirty && !saving) void handleSave()
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && editable && !inInput) {
        e.preventDefault()
        if (e.shiftKey) handleRedo()
        else handleUndo()
        return
      }
      if (e.key === "Escape") {
        if (searchFocused) {
          setSearchFocused(false)
          searchInputRef.current?.blur()
        } else if (lineage) {
          setLineage(null)
        } else if (fullscreen) {
          setFullscreen(false)
        }
        return
      }
      if (inInput) return
      if (e.key === "/") {
        e.preventDefault()
        searchInputRef.current?.focus()
        setSearchFocused(true)
      } else if (e.key === "0") {
        e.preventDefault()
        fitToViewport()
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault()
        setViewport((v) => ({ ...v, scale: Math.min(2.4, v.scale * 1.15) }))
      } else if (e.key === "-") {
        e.preventDefault()
        setViewport((v) => ({ ...v, scale: Math.max(0.2, v.scale / 1.15) }))
      } else if ((e.key === "Delete" || e.key === "Backspace") && editable) {
        if (selection.kind === "node") handleDeleteNode(selection.id)
        else if (selection.kind === "edge") handleDeleteEdge(selection.id)
        else if (selection.kind === "group") handleDeleteGroup(selection.id)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [
    pickerState.open,
    detailDialogOpen,
    notesModal.open,
    editable,
    isDirty,
    saving,
    searchFocused,
    lineage,
    fullscreen,
    selection,
    fitToViewport,
    handleSave,
    handleUndo,
    handleRedo,
    handleDeleteNode,
    handleDeleteEdge,
    handleDeleteGroup,
  ])

  // Lineage highlighting
  const lineageTrace = React.useMemo(() => {
    if (!lineage) return null
    return traceCanvasLineage(body.edges, lineage.nodeId, lineage.dir)
  }, [lineage, body.edges])

  const handleToggleLineage = (nodeId: string, dir: CanvasLineageDirection) => {
    setLineage((prev) => (prev && prev.nodeId === nodeId && prev.dir === dir ? null : { nodeId, dir }))
  }

  // Search entries (including 1-level nested children)
  const searchEntries = React.useMemo(
    () => collectCanvasSearchEntries(draftPayload, hydrated),
    [draftPayload, hydrated],
  )
  const searchHits = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return searchEntries.slice(0, 10)
    return searchEntries.filter((e) => e.searchText.includes(q)).slice(0, 14)
  }, [searchEntries, searchQuery])

  const nodeById = React.useMemo(() => new Map(body.nodes.map((n) => [n.id, n])), [body.nodes])

  const activeNodes = React.useMemo<ProjectedNode[]>(() => {
    if (projectedScene) return projectedScene.nodes
    return body.nodes.map((n) => ({
      projId: n.id,
      node: n,
      origin: "root" as const,
      depth: 0,
      collapsible: false,
      hasSubcanvas: false,
      collapsed: false,
      subcanvasExpanded: false,
      branchCount: 0,
      branchCollapsible: false,
      branchCollapsed: false,
      hiddenBranchCount: 0,
      attachedNotes: [],
      ...(n.nodeType === "module" && n.targetId ? { targetModuleId: n.targetId } : {}),
    }))
  }, [projectedScene, body.nodes])

  const projectedNodeMap = React.useMemo(
    () => new Map(activeNodes.map((pn) => [pn.projId, pn])),
    [activeNodes],
  )

  const activeGroups = projectedScene ? projectedScene.groups : body.groups
  const activeHalos = React.useMemo(() => projectedScene?.halos ?? [], [projectedScene])
  const globalNotes = React.useMemo(() => projectedScene?.globalNotes ?? [], [projectedScene])

  const activeNodeRects = React.useMemo<Rect[]>(
    () => activeNodes.map((pn) => ({ x: pn.node.x, y: pn.node.y, w: pn.node.w, h: pn.node.h })),
    [activeNodes],
  )

  const activeEdges = React.useMemo<ProjectedEdge[]>(() => {
    if (projectedScene) return projectedScene.edges
    return body.edges.map((e) => ({
      id: e.id,
      fromProjId: e.from,
      toProjId: e.to,
      edge: e,
      origin: "root" as const,
    }))
  }, [projectedScene, body.edges])

  const handlePickSearchHit = (hit: CanvasSearchEntry) => {
    setSearchFocused(false)
    setQuickCardOpen(true)
    if (hit.kind === "group" && hit.groupId) {
      const grp = (projectedScene?.groups ?? body.groups).find((g) => g.id === hit.groupId)
      if (grp) centerOnRect(grp, 64)
      setSelection({ kind: "group", id: hit.groupId })
      return
    }
    if (hit.kind === "edge" && hit.edgeId) {
      const edge = body.edges.find((e) => e.id === hit.edgeId)
      if (edge) {
        const src = projectedNodeMap.get(edge.from)?.node ?? nodeById.get(edge.from)
        const dst = projectedNodeMap.get(edge.to)?.node ?? nodeById.get(edge.to)
        if (src && dst) {
          centerOnRect(computeCanvasBounds([], [src, dst]), 72)
        }
      }
      setSelection({ kind: "edge", id: hit.edgeId })
      return
    }
    if (hit.focusNodeId) {
      const parentRaw = nodeById.get(hit.focusNodeId)
      // In Explore mode, note nodes live inside either the global Notes modal or their owning logic block's note icon
      if (!editable && parentRaw?.nodeType === "note") {
        const globalMatch = globalNotes.find((gn) => gn.nodeId === parentRaw.id)
        if (globalMatch) {
          setQuickCardOpen(false)
          handleOpenGlobalNotes(globalNotes)
          return
        }
        const ownerNode = activeNodes.find((pn) =>
          pn.attachedNotes.some((an) => an.nodeId === parentRaw.id),
        )
        if (ownerNode) {
          centerOnRect(
            {
              x: ownerNode.node.x - 48,
              y: ownerNode.node.y - 48,
              w: ownerNode.node.w + 96,
              h: ownerNode.node.h + 96,
            },
            44,
          )
          triggerPulse(ownerNode.projId)
          setQuickCardOpen(false)
          handleOpenBlockNotes(
            ownerNode.attachedNotes[0]?.ownerTitle ?? ownerNode.node.title ?? ownerNode.projId,
            ownerNode.attachedNotes,
          )
          return
        }
      }
      if (!editable && collapsedBranchIds.size > 0 && !projectedNodeMap.has(hit.focusNodeId)) {
        setCollapsedBranchIds(new Set())
      }
      const target = projectedNodeMap.get(hit.focusNodeId)?.node ?? parentRaw
      if (target) {
        centerOnRect({ x: target.x - 48, y: target.y - 48, w: target.w + 96, h: target.h + 96 }, 44)
        triggerPulse(hit.focusNodeId)
      }
      if (hit.kind === "nested_node" && hit.nestedModuleId) {
        // Automatically expand the containing sub-canvas inline on the current canvas (no route jump)
        if (!editable && parentRaw?.nodeType === "module" && parentRaw.targetId) {
          if (!expandedSubcanvasIds.has(hit.focusNodeId)) {
            void handleToggleSubcanvas(hit.focusNodeId, parentRaw.targetId)
          }
          const parentMod = hydrated?.modules[parentRaw.targetId]
          const childNode = parentMod?.payload.canvas?.nodes?.find((cn) => cn.targetId === hit.nestedModuleId)
          if (childNode) {
            setSelection({
              kind: "inline_node",
              projId: `${hit.focusNodeId}::${childNode.id}`,
              ownerModuleId: parentRaw.targetId,
              node: childNode,
            })
            return
          }
        }
        setSelection({
          kind: "nested_module",
          parentNodeId: hit.focusNodeId,
          moduleId: hit.nestedModuleId,
        })
      } else {
        setSelection({ kind: "node", id: hit.focusNodeId })
      }
    }
  }

  // Export SVG / PNG
  const handleExportSvg = () => {
    const isDark = document.documentElement.classList.contains("dark")
    const svgText = buildFreeCanvasExportSvg(item.title, draftPayload, hydrated, isDark)
    downloadBlob(new Blob([svgText], { type: "image/svg+xml;charset=utf-8" }), `${item.slug || "canvas"}.svg`)
    notify.success("已导出 SVG 画布")
  }

  const handleExportPng = () => {
    const isDark = document.documentElement.classList.contains("dark")
    const svgText = buildFreeCanvasExportSvg(item.title, draftPayload, hydrated, isDark)
    const svgBlob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" })
    const url = URL.createObjectURL(svgBlob)
    const img = new Image()
    img.onload = () => {
      const scale = 2
      const canvas = document.createElement("canvas")
      canvas.width = Math.max(1, img.width * scale)
      canvas.height = Math.max(1, img.height * scale)
      const ctx = canvas.getContext("2d")
      if (ctx) {
        ctx.scale(scale, scale)
        ctx.drawImage(img, 0, 0)
        canvas.toBlob((pngBlob) => {
          if (pngBlob) {
            downloadBlob(pngBlob, `${item.slug || "canvas"}.png`)
            notify.success("已导出 2x PNG 画布")
          }
          URL.revokeObjectURL(url)
        }, "image/png")
      } else {
        URL.revokeObjectURL(url)
      }
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      notify.error("导出 PNG 失败，请改用 SVG 导出")
    }
    img.src = url
  }

  const rootAncestorIds = React.useMemo(() => new Set<string>([item.id]), [item.id])

  const haloByOwner = React.useMemo(
    () => new Map(activeHalos.map((h) => [h.parentProjId, h])),
    [activeHalos],
  )

  const computedEdges = React.useMemo(() => {
    const rootNodeRects: Rect[] = []
    const inlineRectsByOwner = new Map<string, Rect[]>()
    for (const pn of activeNodes) {
      const r: Rect = { x: pn.node.x, y: pn.node.y, w: pn.node.w, h: pn.node.h }
      if (pn.origin === "root") {
        rootNodeRects.push(r)
      } else if (pn.parentProjId) {
        const list = inlineRectsByOwner.get(pn.parentProjId) ?? []
        list.push(r)
        inlineRectsByOwner.set(pn.parentProjId, list)
      }
    }

    const routable: Array<{ projEdge: ProjectedEdge; input: RoutableEdgeInput }> = []
    for (const pe of activeEdges) {
      const rawSrc = projectedNodeMap.get(pe.fromProjId)?.node
      const dst = projectedNodeMap.get(pe.toProjId)?.node
      if (!rawSrc || !dst) continue
      // When a parent node's sub-canvas is expanded inline, re-anchor its outgoing downstream root edges
      // to depart smoothly from the right edge of its expanded halo instead of jumping over the subtree.
      const isRootScopeEdge = pe.origin === "root" || (pe.origin === "rollup" && !pe.fromProjId.includes("::"))
      const expandedHalo = isRootScopeEdge ? haloByOwner.get(pe.fromProjId) : undefined
      const src: Rect =
        expandedHalo && dst.x >= expandedHalo.x + expandedHalo.w - 12
          ? { x: expandedHalo.x, y: expandedHalo.y, w: expandedHalo.w, h: expandedHalo.h }
          : rawSrc

      let obstacles: Rect[] | undefined
      if (isRootScopeEdge) {
        const haloObstacles: Rect[] = activeHalos
          .filter((h) => h.parentProjId !== pe.fromProjId && h.parentProjId !== pe.toProjId)
          .map((h) => ({ x: h.x, y: h.y, w: h.w, h: h.h }))
        obstacles = [...rootNodeRects, ...haloObstacles]
      } else if ((pe.origin === "inline_subcanvas" || pe.origin === "rollup") && pe.ownerProjId) {
        obstacles = inlineRectsByOwner.get(pe.ownerProjId)
      }

      routable.push({
        projEdge: pe,
        input: {
          id: pe.id,
          fromId: pe.fromProjId,
          toId: pe.toProjId,
          fromRect: src,
          toRect: dst,
          edge: pe.edge,
          bundleScope:
            pe.origin === "inline_subcanvas" || (pe.origin === "rollup" && pe.fromProjId.includes("::"))
              ? `inline:${pe.ownerProjId ?? ""}`
              : pe.origin === "rollup"
                ? "root"
                : pe.origin,
          ...(obstacles ? { obstacles } : {}),
        },
      })
    }

    const curveMap = buildRoutedEdgeCurves(routable.map((r) => r.input))
    const out: Array<{ projEdge: ProjectedEdge; curve: ComputedEdgeCurve }> = []
    for (const r of routable) {
      const curve = curveMap.get(r.projEdge.id)
      if (curve) out.push({ projEdge: r.projEdge, curve })
    }
    return out
  }, [activeEdges, activeNodes, activeHalos, projectedNodeMap, haloByOwner])

  const selectedQuickBranchToggle = React.useMemo(() => {
    if (editable) return null
    const projId =
      selection.kind === "node"
        ? selection.id
        : selection.kind === "inline_node"
          ? selection.projId
          : null
    if (!projId) return null
    const pn = projectedNodeMap.get(projId)
    if (!pn || !pn.branchCollapsible) return null
    return {
      projId: pn.projId,
      branchCount: pn.branchCount,
      collapsed: pn.branchCollapsed,
      hiddenCount: pn.hiddenBranchCount,
    }
  }, [editable, selection, projectedNodeMap])

  const selectedQuickNotes = React.useMemo(() => {
    if (editable) return null
    const projId =
      selection.kind === "node"
        ? selection.id
        : selection.kind === "inline_node"
          ? selection.projId
          : null
    if (!projId) return null
    const pn = projectedNodeMap.get(projId)
    if (!pn || pn.attachedNotes.length === 0) return null
    const ownerTitle = pn.attachedNotes[0]?.ownerTitle ?? pn.node.title ?? pn.projId
    return { ownerTitle, notes: pn.attachedNotes }
  }, [editable, selection, projectedNodeMap])

  const hasAnyFoldable = React.useMemo(
    () =>
      activeNodes.some((pn) => pn.collapsible) || expandedSubcanvasIds.size > 0,
    [activeNodes, expandedSubcanvasIds],
  )

  const anyBlockOrSubExpanded = React.useMemo(
    () =>
      expandedSubcanvasIds.size > 0 ||
      activeNodes.some((pn) => pn.collapsible && !pn.hasSubcanvas && !pn.collapsed),
    [expandedSubcanvasIds, activeNodes],
  )

  // Minimap projection
  const minimapBounds = React.useMemo(
    () =>
      computeCanvasBounds(
        [
          ...activeGroups,
          ...activeHalos.map((h) => ({ id: h.parentProjId, title: h.title, x: h.x, y: h.y, w: h.w, h: h.h })),
        ],
        activeNodes.map((pn) => pn.node),
      ),
    [activeGroups, activeHalos, activeNodes],
  )
  const minimapPad = 36
  const mmVx = minimapBounds.x - minimapPad
  const mmVy = minimapBounds.y - minimapPad
  const mmVw = minimapBounds.w + minimapPad * 2
  const mmVh = minimapBounds.h + minimapPad * 2
  const vpWorldX = -viewport.tx / viewport.scale
  const vpWorldY = -viewport.ty / viewport.scale
  const vpWorldW = stageSize.w / viewport.scale
  const vpWorldH = stageSize.h / viewport.scale

  const handleMinimapClick = (e: React.MouseEvent<SVGSVGElement>) => {
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    const rx = (e.clientX - rect.left) / Math.max(1, rect.width)
    const ry = (e.clientY - rect.top) / Math.max(1, rect.height)
    const worldX = mmVx + rx * mmVw
    const worldY = mmVy + ry * mmVh
    setViewport((prev) => ({
      ...prev,
      tx: stageSize.w / 2 - worldX * prev.scale,
      ty: stageSize.h / 2 - worldY * prev.scale,
    }))
  }

  const stageClass = [
    "fc-stage",
    interactionKind ? "fc-stage--interacting" : "",
    interactionKind === "pan" ? "fc-stage--panning" : "",
    interactionKind === "connect" ? "fc-stage--connecting" : "",
  ]
    .filter(Boolean)
    .join(" ")

  return (
    <div className={`fc-shell ${fullscreen ? "fc-shell--fullscreen" : ""}`} data-fc-workbench="1">
      <div ref={stageRef} className={stageClass} onPointerDown={handleStagePointerDown}>
        {/* Top Floating HUD */}
        <div className="fc-hud-top" data-fc-hud="1">
          <div className="fc-hud-group">
            <div className="fc-mode-switch" role="group" aria-label="画布模式切换">
              <button
                type="button"
                className={`fc-mode-btn ${!editable ? "fc-mode-btn--active" : ""}`}
                onClick={() => void handleToggleMode(false)}
              >
                <CompassIcon className="size-3.5" />
                <span>探索</span>
              </button>
              <button
                type="button"
                className={`fc-mode-btn ${editable ? "fc-mode-btn--active" : ""}`}
                onClick={() => void handleToggleMode(true)}
              >
                <PencilIcon className="size-3.5" />
                <span>编辑</span>
              </button>
            </div>

            {!editable ? (
              <div className="fc-search-wrap">
                <SearchIcon className="fc-search-icon" />
                <input
                  ref={searchInputRef}
                  type="text"
                  className="fc-search-input"
                  placeholder="搜模块、嵌套子项或连线…"
                  aria-label="搜索画布节点与嵌套模块"
                  value={searchQuery}
                  onFocus={() => setSearchFocused(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value)
                    setSearchFocused(true)
                  }}
                />
                {searchQuery ? (
                  <button
                    type="button"
                    className="absolute right-1.5 text-muted-foreground hover:text-foreground"
                    aria-label="清空搜索"
                    onClick={() => setSearchQuery("")}
                  >
                    <XIcon className="size-3" />
                  </button>
                ) : (
                  <span className="fc-search-kbd">/</span>
                )}
                {searchFocused && searchHits.length > 0 ? (
                  <div className="fc-search-dropdown" role="listbox" aria-label="画布搜索结果">
                    {searchHits.map((hit) => (
                      <button
                        key={hit.key}
                        type="button"
                        className="fc-search-hit"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => handlePickSearchHit(hit)}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-medium">{hit.title}</span>
                          <Badge variant="outline" className="text-[10px]">
                            {hit.kind === "nested_node"
                              ? `嵌套于 ${hit.nestedPath}`
                              : hit.kind === "edge"
                                ? "连线"
                                : hit.kind === "group"
                                  ? "分组"
                                  : "节点"}
                          </Badge>
                        </div>
                        {hit.subtitle ? (
                          <span className="truncate text-[11px] text-muted-foreground">{hit.subtitle}</span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {!editable && hasAnyFoldable ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={handleExpandAllBlocks}
                  title="展开当前层便签与摘要卡片"
                >
                  <ExpandIcon />
                  <span>展开内容</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={anyBlockOrSubExpanded ? "secondary" : "ghost"}
                  disabled={!anyBlockOrSubExpanded}
                  onClick={handleCollapseAll}
                  title="全部折叠为标题条并收起已展开的子画布"
                >
                  <ShrinkIcon />
                  <span>
                    {expandedSubcanvasIds.size > 0
                      ? `全部折叠（${expandedSubcanvasIds.size} 子画布）`
                      : "全部折叠"}
                  </span>
                </Button>
                {collapsedBranchIds.size > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => setCollapsedBranchIds(new Set())}
                    title="展开所有已折叠的多下游分支"
                  >
                    <GitBranchIcon />
                    <span>展开分支（{collapsedBranchIds.size}）</span>
                  </Button>
                ) : null}
              </>
            ) : null}

            {editable ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  title="向画布插入已有模块、蓝图资产或 Wiki 文档"
                  onClick={() => setPickerState((p) => ({ open: true, tab: "pick", nonce: p.nonce + 1 }))}
                >
                  <PlusIcon />
                  <span>引用</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  title="原地创建独立业务模块实体并放入画布"
                  onClick={() => setPickerState((p) => ({ open: true, tab: "create", nonce: p.nonce + 1 }))}
                >
                  <PlusIcon />
                  <span>新建</span>
                </Button>
                <Button type="button" size="xs" variant="ghost" onClick={handleAddGroup} title="添加业务分组框">
                  <FolderPlusIcon />
                  <span>分组</span>
                </Button>
                <Button type="button" size="xs" variant="ghost" onClick={handleAddNote} title="添加画布便签">
                  <StickyNoteIcon />
                  <span>便签</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={layoutMut.isPending || body.nodes.length === 0}
                  onClick={() => layoutMut.mutate()}
                  title="调用服务端引擎按分层拓扑自动排布"
                >
                  <LayoutGridIcon />
                  <span>{layoutMut.isPending ? "排布中…" : "自动排布"}</span>
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  disabled={undoStack.length === 0}
                  onClick={handleUndo}
                  aria-label="撤销"
                  title="撤销 (Cmd+Z)"
                >
                  <Undo2Icon />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  disabled={redoStack.length === 0}
                  onClick={handleRedo}
                  aria-label="重做"
                  title="重做 (Cmd+Shift+Z)"
                >
                  <Redo2Icon />
                </Button>
                <Button
                  type="button"
                  size="xs"
                  disabled={!isDirty || saving}
                  onClick={() => void handleSave()}
                >
                  <SaveIcon />
                  <span>{saving ? "保存中…" : isDirty ? "保存修改" : "已保存"}</span>
                </Button>
              </>
            ) : null}
          </div>

          <div className="fc-hud-group">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" size="icon-xs" variant="ghost" aria-label="导出画布" title="导出画布">
                  <DownloadIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={handleExportSvg}>
                  <DownloadIcon />
                  <span>导出 SVG 矢量图</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={handleExportPng}>
                  <ImageIcon />
                  <span>导出高清 PNG（2x）</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <Button
              type="button"
              size="icon-xs"
              variant={minimapOpen ? "secondary" : "ghost"}
              onClick={() => setMinimapOpen((v) => !v)}
              aria-label="切换鹰眼缩略图"
              title="切换鹰眼缩略图"
            >
              <MapIcon />
            </Button>

            <Button
              type="button"
              size="icon-xs"
              variant={fullscreen ? "secondary" : "ghost"}
              onClick={() => setFullscreen((v) => !v)}
              aria-label={fullscreen ? "退出全屏" : "全屏沉浸浏览"}
              title={fullscreen ? "退出全屏" : "全屏沉浸浏览"}
            >
              {fullscreen ? <Minimize2Icon /> : <Maximize2Icon />}
            </Button>

            {!editable && globalNotes.length > 0 ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                data-fc-global-notes-btn="1"
                className="fc-global-notes-btn"
                onClick={() => handleOpenGlobalNotes(globalNotes)}
                aria-label={`查看全局便签（${globalNotes.length}）`}
                title={`查看当前画布全局便签（${globalNotes.length} 条）`}
              >
                <StickyNoteIcon className="text-amber-600 dark:text-amber-400" />
                <span>便签</span>
                <span className="fc-global-notes-count">{globalNotes.length}</span>
              </Button>
            ) : null}

            <Button
              type="button"
              size="xs"
              variant={detailDialogOpen ? "secondary" : "ghost"}
              onClick={() => {
                setSelection({ kind: "root" })
                setDetailDialogOpen(true)
              }}
              aria-label="查看当前画布详情"
              title="查看当前画布完整业务逻辑与规则"
            >
              <InfoIcon />
              <span>画布详情</span>
            </Button>
          </div>
        </div>

        {/* World Transform Layer */}
        <div
          className="fc-world"
          style={{
            transform: `translate(${viewport.tx.toFixed(1)}px, ${viewport.ty.toFixed(1)}px) scale(${viewport.scale.toFixed(3)})`,
          }}
        >
          {/* 1. Visual Groups Layer */}
          {activeGroups.map((grp) => {
            const isSelected = selection.kind === "group" && selection.id === grp.id
            return (
              <div
                key={grp.id}
                data-fc-group={grp.id}
                className={`fc-group fc-tone--${grp.tone ?? "indigo"} ${isSelected ? "fc-group--selected" : ""}`}
                style={{ left: grp.x, top: grp.y, width: grp.w, height: grp.h }}
                onPointerDown={(e) => {
                  e.stopPropagation()
                  setSelection({ kind: "group", id: grp.id })
                  setQuickCardOpen(true)
                }}
              >
                <div
                  className={`fc-group-header ${editable ? "fc-group-header--editable" : ""}`}
                  onPointerDown={(e) => {
                    if (editable) handleStartDragGroup(e, grp)
                  }}
                >
                  <div className="min-w-0">
                    <div className="fc-group-title truncate">{grp.title}</div>
                    {grp.subtitle ? <div className="fc-group-sub truncate">{grp.subtitle}</div> : null}
                  </div>
                </div>
                {editable ? (
                  <div
                    className="fc-resize-handle"
                    title="拖拽调整分组框大小"
                    onPointerDown={(e) => handleStartResizeGroup(e, grp)}
                  />
                ) : null}
              </div>
            )
          })}

          {/* 1b. Inline-Expanded Sub-Canvas Halos (Explore Mode) */}
          {!editable
            ? activeHalos.map((halo) => {
                const ownerNotes = projectedNodeMap.get(halo.parentProjId)?.attachedNotes ?? []
                return (
                  <div
                    key={`halo-${halo.parentProjId}`}
                    data-fc-subcanvas-halo={halo.parentProjId}
                    className={`fc-subcanvas-halo fc-tone--${halo.tone}`}
                    style={{ left: halo.x, top: halo.y, width: halo.w, height: halo.h }}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <div className="fc-subcanvas-halo-head">
                      <span className="fc-panel-dot" aria-hidden="true" />
                      <span className="truncate text-[11px] font-semibold text-foreground" title={halo.title}>
                        {halo.title}
                      </span>
                      <span className="fc-panel-count">{halo.childCount}</span>
                      {ownerNotes.length > 0 ? (
                        <button
                          type="button"
                          data-fc-halo-note-btn={halo.parentProjId}
                          className="fc-note-badge-btn"
                          aria-label={`查看 ${halo.title} 便签（${ownerNotes.length}）`}
                          title={`查看 ${halo.title} 便签（${ownerNotes.length}）`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation()
                            handleOpenBlockNotes(halo.title, ownerNotes)
                          }}
                        >
                          <StickyNoteIcon className="size-3" />
                          {ownerNotes.length > 1 ? <span>{ownerNotes.length}</span> : null}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="fc-subcanvas-halo-close"
                        aria-label={`收起子画布 ${halo.title}`}
                        title={`收起子画布 ${halo.title}`}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleToggleSubcanvas(halo.parentProjId, halo.moduleId)
                        }}
                      >
                        <span>收起</span>
                        <XIcon className="size-3" />
                      </button>
                    </div>
                  </div>
                )
              })
            : null}

          {/* 2. Edges SVG Layer */}
          <svg className="fc-edges-svg" width={1} height={1} aria-label="画布业务连线">
            <defs>
              <marker
                id="fc-arrow-default"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="currentColor" className="text-muted-foreground" />
              </marker>
              <marker
                id="fc-arrow-selected"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="7.5"
                markerHeight="7.5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="currentColor" className="text-primary" />
              </marker>
            </defs>

            {computedEdges.map(({ projEdge, curve }) => {
              const { edge } = projEdge
              const isSelected =
                (projEdge.origin === "root" && selection.kind === "edge" && selection.id === edge.id) ||
                ((projEdge.origin === "inline_subcanvas" || projEdge.origin === "rollup") &&
                  selection.kind === "inline_edge" &&
                  selection.edgeId === projEdge.id)
              const isDimmed = Boolean(
                lineageTrace && (projEdge.origin !== "root" || !lineageTrace.edgeIds.has(edge.id)),
              )
              const isBackgroundRoot =
                !isSelected &&
                hoveredEdgeId !== projEdge.id &&
                hoveredNodeId !== projEdge.fromProjId &&
                hoveredNodeId !== projEdge.toProjId &&
                activeHalos.length > 0 &&
                (projEdge.origin === "root" || (projEdge.origin === "rollup" && !projEdge.fromProjId.includes("::"))) &&
                !haloByOwner.has(projEdge.fromProjId) &&
                !haloByOwner.has(projEdge.toProjId)
              const dashed =
                projEdge.origin === "branch"
                  ? false
                  : projEdge.origin === "rollup"
                    ? true
                    : edge.dashed || EDGE_KIND_META[edge.edgeKind ?? "flow"].defaultDashed
              const marker =
                projEdge.origin === "branch"
                  ? undefined
                  : isSelected
                    ? "url(#fc-arrow-selected)"
                    : "url(#fc-arrow-default)"
              return (
                <g
                  key={projEdge.id}
                  data-fc-edge={projEdge.origin === "root" ? edge.id : undefined}
                  data-fc-rollup-edge={projEdge.origin === "rollup" ? projEdge.id : undefined}
                  data-fc-inline-edge={projEdge.origin !== "root" ? projEdge.id : undefined}
                  onPointerEnter={() => setHoveredEdgeId(projEdge.id)}
                  onPointerLeave={() => setHoveredEdgeId((prev) => (prev === projEdge.id ? null : prev))}
                >
                  {projEdge.origin !== "branch" ? (
                    <path
                      d={curve.path}
                      className="fc-edge-hit"
                      onPointerDown={(e) => {
                        e.stopPropagation()
                        if (projEdge.origin === "root") {
                          setSelection({ kind: "edge", id: edge.id })
                        } else {
                          setSelection({
                            kind: "inline_edge",
                            edgeId: projEdge.id,
                            ownerModuleId: projEdge.ownerProjId ?? "",
                            edge,
                          })
                        }
                        setQuickCardOpen(true)
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation()
                        if (projEdge.origin === "root") {
                          setSelection({ kind: "edge", id: edge.id })
                        } else {
                          setSelection({
                            kind: "inline_edge",
                            edgeId: projEdge.id,
                            ownerModuleId: projEdge.ownerProjId ?? "",
                            edge,
                          })
                        }
                        setDetailDialogOpen(true)
                      }}
                    />
                  ) : null}
                  <path
                    d={curve.path}
                    className={[
                      "fc-edge-path",
                      projEdge.origin === "branch"
                        ? "fc-edge-path--branch"
                        : projEdge.origin === "rollup"
                          ? "fc-edge-path--rollup"
                          : `fc-edge-path--${edge.edgeKind ?? "flow"}`,
                      isSelected ? "fc-edge-path--selected" : "",
                      hoveredEdgeId === projEdge.id ? "fc-edge-path--hover" : "",
                      isBackgroundRoot ? "fc-edge-path--background" : "",
                      isDimmed ? "fc-edge-path--dimmed" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    strokeDasharray={projEdge.origin === "rollup" ? "4 3" : dashed ? "5 4" : undefined}
                    markerEnd={marker}
                    markerStart={edge.bidirectional && marker ? marker : undefined}
                  />
                </g>
              )
            })}

            {connectDraft ? (
              <path
                d={buildDraftEdgeCurve(connectDraft.startWorld, connectDraft.fromSide, connectDraft.cursorWorld)}
                className="fc-edge-path fc-edge-path--draft"
                markerEnd="url(#fc-arrow-selected)"
              />
            ) : null}
          </svg>

          {/* 3. Edge Label Pills (never overlap nodes at rest; always shown on hover/select or endpoint hover) */}
          {computedEdges.map(({ projEdge, curve }) => {
            const { edge } = projEdge
            if (!edge.label || projEdge.origin === "branch") return null
            const isSelected =
              (projEdge.origin === "root" && selection.kind === "edge" && selection.id === edge.id) ||
              ((projEdge.origin === "inline_subcanvas" || projEdge.origin === "rollup") &&
                selection.kind === "inline_edge" &&
                selection.edgeId === projEdge.id)
            const isHovered =
              hoveredEdgeId === projEdge.id ||
              hoveredNodeId === projEdge.fromProjId ||
              hoveredNodeId === projEdge.toProjId
            if (!isSelected && !isHovered) {
              if (curve.length < 108) return null
              if (edgeLabelOverlapsAnyRect(curve.labelPos, edge.label, activeNodeRects, 8)) return null
            }
            const isDimmed = Boolean(
              lineageTrace && (projEdge.origin !== "root" || !lineageTrace.edgeIds.has(edge.id)),
            )
            return (
              <button
                key={`lbl-${projEdge.id}`}
                type="button"
                data-fc-edge-label={projEdge.id}
                className={[
                  "fc-edge-label-pill",
                  isSelected || isHovered ? "fc-edge-label-pill--selected" : "",
                  isDimmed ? "fc-edge-label-pill--dimmed" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                style={{ left: curve.labelPos.x, top: curve.labelPos.y }}
                onPointerDown={(e) => {
                  e.stopPropagation()
                  if (projEdge.origin === "root") {
                    setSelection({ kind: "edge", id: edge.id })
                  } else {
                    setSelection({
                      kind: "inline_edge",
                      edgeId: projEdge.id,
                      ownerModuleId: projEdge.ownerProjId ?? "",
                      edge,
                    })
                  }
                  setQuickCardOpen(true)
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  if (projEdge.origin === "root") {
                    setSelection({ kind: "edge", id: edge.id })
                  } else {
                    setSelection({
                      kind: "inline_edge",
                      edgeId: projEdge.id,
                      ownerModuleId: projEdge.ownerProjId ?? "",
                      edge,
                    })
                  }
                  setDetailDialogOpen(true)
                }}
              >
                {edge.label}
              </button>
            )
          })}

          {/* 4. Nodes Layer */}
          {activeNodes.map((pn) => {
            const { node, projId } = pn
            const isSelected =
              (pn.origin === "root" && selection.kind === "node" && selection.id === node.id) ||
              (pn.origin === "inline_subcanvas" &&
                selection.kind === "inline_node" &&
                selection.projId === projId)
            const isDimmed = Boolean(
              lineageTrace && (pn.origin !== "root" || !lineageTrace.nodeIds.has(node.id)),
            )
            const selectedNestedModuleId =
              selection.kind === "nested_module" && selection.parentNodeId === node.id
                ? selection.moduleId
                : null
            return (
              <FreeCanvasNodeCard
                key={projId}
                node={node}
                renderId={projId}
                isInlineChild={pn.origin === "inline_subcanvas"}
                collapsible={pn.collapsible}
                collapsed={pn.collapsed}
                hasSubcanvas={pn.hasSubcanvas}
                subcanvasExpanded={pn.subcanvasExpanded}
                loadingSubcanvas={loadingSubcanvasIds.has(projId)}
                branchCount={pn.branchCount}
                branchCollapsible={pn.branchCollapsible}
                branchCollapsed={pn.branchCollapsed}
                hiddenBranchCount={pn.hiddenBranchCount}
                attachedNotes={pn.attachedNotes}
                hydrated={hydrated}
                selected={isSelected}
                dimmed={isDimmed}
                pulsed={pulsedNodeId === projId}
                editable={editable}
                nestedView="list"
                maxInlineDepth={maxInlineDepth}
                rootAncestorIds={rootAncestorIds}
                selectedNestedModuleId={selectedNestedModuleId}
                onSelectNode={() => {
                  if (pn.origin === "root") {
                    setSelection({ kind: "node", id: node.id })
                  } else {
                    setSelection({
                      kind: "inline_node",
                      projId,
                      ownerModuleId: pn.ownerModuleId ?? "",
                      node,
                    })
                  }
                  setQuickCardOpen(true)
                }}
                onSelectNestedModule={(parentNodeId, nestedModuleId) => {
                  setSelection({ kind: "nested_module", parentNodeId, moduleId: nestedModuleId })
                  setQuickCardOpen(true)
                }}
                onToggleFold={(id) => handleToggleBlockFold(id, !pn.collapsed)}
                onToggleSubcanvas={(id, modId) => void handleToggleSubcanvas(id, modId)}
                onToggleBranchFold={handleToggleBranchFold}
                onOpenNotes={handleOpenBlockNotes}
                onHoverNode={setHoveredNodeId}
                onDrillDownModule={onDrillDownModule}
                onOpenMirrorItem={(id) => onOpenMirrorItem(id)}
                onOpenWikiDoc={onOpenWikiDoc}
                onOpenDetailForNode={() => {
                  if (pn.origin === "root") {
                    setSelection({ kind: "node", id: node.id })
                  } else {
                    setSelection({
                      kind: "inline_node",
                      projId,
                      ownerModuleId: pn.ownerModuleId ?? "",
                      node,
                    })
                  }
                  setDetailDialogOpen(true)
                }}
                onStartDragNode={handleStartDragNode}
                onStartResizeNode={handleStartResizeNode}
                onStartConnectPort={handleStartConnectPort}
                onToggleDisplayMode={handleToggleNodeDisplayMode}
                onDeleteNode={handleDeleteNode}
              />
            )
          })}
        </div>

        {/* Empty Atomic Module Overlay */}
        {body.nodes.length === 0 && body.groups.length === 0 ? (
          <div className="fc-empty-overlay">
            <div className="fc-empty-card">
              <div className="text-sm font-semibold">{item.title}</div>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                {draftPayload.logic?.summary || item.plain || "当前为原子业务模块，可点击下方查看业务规则详情，或进入编辑态向画布组合子模块。"}
              </p>
              <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setSelection({ kind: "root" })
                    setDetailDialogOpen(true)
                  }}
                >
                  <InfoIcon />
                  <span>查看业务逻辑</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setEditable(true)
                    setPickerState((p) => ({ open: true, tab: "pick", nonce: p.nonce + 1 }))
                  }}
                >
                  <PlusIcon />
                  <span>引用 / 嵌套模块</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setEditable(true)
                    setPickerState((p) => ({ open: true, tab: "create", nonce: p.nonce + 1 }))
                  }}
                >
                  <PlusIcon />
                  <span>原地新建子模块</span>
                </Button>
              </div>
            </div>
          </div>
        ) : null}

        {/* Bottom-left Zoom & Lineage HUD */}
        <div className="fc-hud-bottom-left" data-fc-hud="1">
          <div className="fc-hud-group">
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="缩小"
              onClick={() => setViewport((v) => ({ ...v, scale: Math.max(0.2, v.scale / 1.15) }))}
            >
              <ZoomOutIcon />
            </Button>
            <span className="min-w-10 text-center font-mono text-[11px] tabular-nums text-muted-foreground">
              {Math.round(viewport.scale * 100)}%
            </span>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="放大"
              onClick={() => setViewport((v) => ({ ...v, scale: Math.min(2.4, v.scale * 1.15) }))}
            >
              <ZoomInIcon />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="自适应全貌"
              title="自适应全貌 (0)"
              onClick={fitToViewport}
            >
              <ScanIcon />
            </Button>
          </div>

          {lineage && lineageTrace ? (
            <div className="fc-hud-group">
              <GitBranchIcon className="size-3.5 text-primary" />
              <span className="text-xs font-medium">链路高亮（{lineageTrace.nodeIds.size} 节点）</span>
              <Button type="button" size="xs" variant="ghost" onClick={() => setLineage(null)}>
                清除
              </Button>
            </div>
          ) : null}
        </div>

        {/* Bottom-right Minimap (shifts cleanly left of the bottom-right quick card when both open) */}
        {minimapOpen && (body.nodes.length > 0 || body.groups.length > 0) ? (
          <div
            className={`fc-minimap ${quickCardOpen ? "fc-minimap--shifted" : ""}`}
            data-fc-hud="1"
            aria-label="画布鹰眼缩略图"
          >
            <svg
              viewBox={`${mmVx} ${mmVy} ${mmVw} ${mmVh}`}
              preserveAspectRatio="xMidYMid meet"
              className="h-full w-full"
              onClick={handleMinimapClick}
            >
              {activeGroups.map((g) => (
                <rect
                  key={g.id}
                  x={g.x}
                  y={g.y}
                  width={g.w}
                  height={g.h}
                  rx={10}
                  className="mirror-mini-lane"
                />
              ))}
              {activeHalos.map((h) => (
                <rect
                  key={`mm-h-${h.parentProjId}`}
                  x={h.x}
                  y={h.y}
                  width={h.w}
                  height={h.h}
                  rx={10}
                  className="mirror-mini-lane"
                />
              ))}
              {activeNodes.map((pn) => (
                <rect
                  key={pn.projId}
                  x={pn.node.x}
                  y={pn.node.y}
                  width={pn.node.w}
                  height={pn.node.h}
                  rx={6}
                  className={
                    pn.hasSubcanvas
                      ? "mirror-mini-node mirror-mini-node--container"
                      : "mirror-mini-node mirror-mini-node--process"
                  }
                />
              ))}
              <rect
                x={vpWorldX}
                y={vpWorldY}
                width={vpWorldW}
                height={vpWorldH}
                fill="none"
                stroke="var(--primary)"
                strokeWidth={Math.max(4, mmVw * 0.012)}
                rx={6}
              />
            </svg>
          </div>
        ) : null}
      </div>

      {/* Bottom-right Concise Quick Preview Card */}
      {quickCardOpen ? (
        <FreeCanvasQuickCard
          rootItem={item}
          draftPayload={draftPayload}
          hydrated={hydrated}
          selection={selection}
          editable={editable}
          activeLineageDir={
            selection.kind === "node" && lineage?.nodeId === selection.id ? lineage.dir : null
          }
          expandedSubcanvasIds={expandedSubcanvasIds}
          loadingSubcanvasIds={loadingSubcanvasIds}
          blockExpandedMap={blockExpandedMap}
          selectedBranchToggle={selectedQuickBranchToggle}
          selectedAttachedNotes={selectedQuickNotes}
          onClose={() => setQuickCardOpen(false)}
          onOpenDetail={() => setDetailDialogOpen(true)}
          onToggleSubcanvas={(projId, modId) => void handleToggleSubcanvas(projId, modId)}
          onToggleBlockFold={handleToggleBlockFold}
          onToggleBranchFold={handleToggleBranchFold}
          onOpenNotes={handleOpenBlockNotes}
          onDrillDownModule={onDrillDownModule}
          onOpenMirrorItem={onOpenMirrorItem}
          onOpenWikiDoc={onOpenWikiDoc}
          onToggleLineage={handleToggleLineage}
        />
      ) : null}

      {/* Centered Full Detail / Edit Modal */}
      <FreeCanvasDetailDialog
        open={detailDialogOpen}
        onOpenChange={setDetailDialogOpen}
        rootItem={item}
        draftPayload={draftPayload}
        hydrated={hydrated}
        selection={selection}
        editable={editable}
        activeLineageDir={
          selection.kind === "node" && lineage?.nodeId === selection.id ? lineage.dir : null
        }
        expandedSubcanvasIds={expandedSubcanvasIds}
        onSelectRoot={() => setSelection({ kind: "root" })}
        onToggleSubcanvas={(projId, modId) => void handleToggleSubcanvas(projId, modId)}
        onDrillDownModule={onDrillDownModule}
        onOpenMirrorItem={onOpenMirrorItem}
        onOpenWikiDoc={onOpenWikiDoc}
        onToggleLineage={handleToggleLineage}
        onUpdateRootMeta={handleUpdateRootMeta}
        onUpdateRootLogic={handleUpdateRootLogic}
        onUpdateNode={handleUpdateNode}
        onToggleNodeDisplayMode={handleToggleNodeDisplayMode}
        onDeleteNode={handleDeleteNode}
        onUpdateEdge={handleUpdateEdge}
        onDeleteEdge={handleDeleteEdge}
        onUpdateGroup={handleUpdateGroup}
        onDeleteGroup={handleDeleteGroup}
      />

      {/* Centered Notes Modal (logic block attached notes or global canvas notes) */}
      <FreeCanvasNotesDialog
        open={notesModal.open}
        onOpenChange={(open) => setNotesModal((prev) => ({ ...prev, open }))}
        title={notesModal.title}
        subtitle={notesModal.subtitle}
        notes={notesModal.notes}
      />

      {/* Picker / Create Standalone Module Dialog */}
      {pickerState.open ? (
        <FreeCanvasPickerDialog
          key={`${pickerState.tab}:${pickerState.nonce}`}
          open={pickerState.open}
          initialTab={pickerState.tab}
          onOpenChange={(open) => setPickerState((p) => ({ ...p, open }))}
          currentItemId={item.id}
          defaultFolderPath={item.folder_path}
          allMirrorItems={allMirrorItems}
          canvasFolders={canvasFolders}
          onInsertExisting={insertCanvasNode}
          onCreatedAndInsert={(created, mode, role) => void handleCreatedAndInsert(created, mode, role)}
        />
      ) : null}
    </div>
  )
}
