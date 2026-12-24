import * as React from "react"
import { useParams, useSearchParams } from "react-router"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CornerDownRightIcon,
  FolderIcon,
  FolderPlusIcon,
  GitBranchIcon,
  GitForkIcon,
  LayersIcon,
  LayoutGridIcon,
  Link2Icon,
  NetworkIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SparklesIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react"
import { useConfirm } from "@/components/blocks/confirm"
import { Time } from "@/components/blocks/format"
import { Markdown } from "@/components/blocks/markdown"
import { notify } from "@/components/blocks/notify"
import type { HeaderAction } from "@/components/blocks/page-header"
import { AppLink, useAppNavigate } from "@/components/blocks/router"
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import {
  Body,
  Inline,
  NavItem,
  NavList,
  Page,
  Panel,
  Row,
  Rows,
  ScrollRegion,
  Section,
  Split,
  SplitSideTrigger,
  Stack,
  Toolbar,
} from "@/components/blocks/surfaces"
import { FlowAtlasSpecEditor } from "@/components/flow-atlas/flow-atlas-spec-editor"
import { FlowAtlasViewer } from "@/components/flow-atlas/flow-atlas-viewer"
import {
  buildNextCanvasTrail,
  computeCanvasBounds,
  ensureCanvasBody,
  parseCanvasTrailParam,
} from "@/components/free-canvas/free-canvas-geometry"
import { FreeCanvasSpecEditor } from "@/components/free-canvas/free-canvas-spec-editor"
import { FreeCanvasWorkbench } from "@/components/free-canvas/free-canvas-workbench"
import { WideMatrixViewer } from "@/components/wide-matrix/wide-matrix-viewer"
import { MirrorSearchDialog } from "@/components/search-modal"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useAuth } from "@/context/auth-context"
import { useDocumentTitle, type DocumentTitleInput } from "@/lib/document-title"
import {
  deleteMirrorItem,
  deleteMirrorLink,
  getMirrorItem,
  getMirrorOverview,
  getMirrorTree,
  getSpaceRules,
  updateMirrorItem,
  updateSpace,
} from "@/lib/api"
import type {
  CanvasModulePayload,
  FlowAtlasSpec,
  MirrorCategory,
  MirrorFolder,
  MirrorItem,
  MirrorItemStatus,
  MirrorItemSummary,
  MirrorLinkView,
} from "@/types"
import {
  MIRROR_TREE_ROOT,
  type MirrorTreeToggleMap,
  buildFlowHierarchy,
  buildMirrorFolderHierarchy,
  getAtlasAncestorIds,
  getFolderAncestorPaths,
  resolveTreeNodeOpen,
  toggleTreeNodeEntry,
} from "@/lib/mirror-tree"
import {
  MirrorFolderDialog,
  MirrorImportCanvasDialog,
  MirrorImportFlowDialog,
  MirrorItemFormDialog,
  MirrorLinkDialog,
} from "./mirror-dialogs"
import {
  MIRROR_CATEGORY_LIST,
  getMirrorCategoryUi,
  hasMirrorInteractiveCanvas,
  isMirrorAtlasCategory,
  isMirrorCanvasCategory,
  isMirrorCategoryKey,
  mirrorStatusLabel,
} from "./mirror-meta"
import { MirrorPayloadView } from "./mirror-payload-view"

function FlowAtlasMiniPreview({
  itemId,
  spaceId,
  category,
}: {
  itemId: string
  spaceId: string
  category: "architecture" | "flows"
}) {
  const detailQuery = useQuery({
    queryKey: ["mirror-item-mini-preview", spaceId, itemId],
    queryFn: () => getMirrorItem(itemId, false),
    staleTime: 120_000,
  })
  const spec = (detailQuery.data?.payload as { spec?: FlowAtlasSpec } | undefined)?.spec
  const nodes = spec?.nodes ?? []
  const lanes = spec?.lanes ?? []
  const edges = spec?.edges ?? []

  if (detailQuery.isLoading) {
    return <div className="mirror-mini-preview mirror-mini-preview--loading" aria-hidden="true" />
  }

  if (!spec || nodes.length === 0) {
    return (
      <div className="mirror-mini-preview mirror-mini-preview--empty" aria-hidden="true">
        <span>{category === "architecture" ? "架构画布" : "流程图谱"}</span>
      </div>
    )
  }

  const rects = [
    ...lanes.map((l) => ({ x: l.x, y: l.y, w: l.w, h: l.h })),
    ...nodes.map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h })),
  ]
  const minX = Math.min(...rects.map((r) => r.x)) - 16
  const minY = Math.min(...rects.map((r) => r.y)) - 16
  const maxX = Math.max(...rects.map((r) => r.x + r.w)) + 16
  const maxY = Math.max(...rects.map((r) => r.y + r.h)) + 16
  const vw = Math.max(200, maxX - minX)
  const vh = Math.max(120, maxY - minY)
  const nodeById = new Map(nodes.map((n) => [n.id, n]))

  return (
    <div className="mirror-mini-preview" title={`${nodes.length} 节点 · ${edges.length} 连线`}>
      <svg viewBox={`${minX} ${minY} ${vw} ${vh}`} preserveAspectRatio="xMidYMid meet" className="mirror-mini-preview-svg" aria-hidden="true">
        {lanes.map((l) => (
          <rect key={l.id} x={l.x} y={l.y} width={l.w} height={l.h} rx={12} className="mirror-mini-lane" />
        ))}
        {edges.slice(0, 60).map((e) => {
          const src = nodeById.get(e.from)
          const dst = nodeById.get(e.to)
          if (!src || !dst) return null
          return (
            <line
              key={e.id}
              x1={src.x + src.w / 2}
              y1={src.y + src.h / 2}
              x2={dst.x + dst.w / 2}
              y2={dst.y + dst.h / 2}
              className="mirror-mini-edge"
            />
          )
        })}
        {nodes.map((n) => (
          <rect
            key={n.id}
            x={n.x}
            y={n.y}
            width={n.w}
            height={n.h}
            rx={6}
            className={
              n.container
                ? "mirror-mini-node mirror-mini-node--container"
                : n.milestone
                  ? "mirror-mini-node mirror-mini-node--milestone"
                  : `mirror-mini-node mirror-mini-node--${n.kind || "process"}`
            }
          />
        ))}
      </svg>
      <span className="mirror-mini-preview-meta">
        {nodes.length} 节点 · {edges.length} 边
      </span>
    </div>
  )
}

function FreeCanvasMiniPreview({
  itemId,
  spaceId,
}: {
  itemId: string
  spaceId: string
}) {
  const detailQuery = useQuery({
    queryKey: ["mirror-item-mini-preview", spaceId, itemId],
    queryFn: () => getMirrorItem(itemId, false),
    staleTime: 120_000,
  })
  const payload = detailQuery.data?.payload as CanvasModulePayload | undefined
  const body = ensureCanvasBody(payload)
  const nodes = body.nodes
  const groups = body.groups
  const edges = body.edges
  const ruleCount = payload?.logic?.rules?.length ?? 0

  if (detailQuery.isLoading) {
    return <div className="mirror-mini-preview mirror-mini-preview--loading" aria-hidden="true" />
  }

  if (nodes.length === 0 && groups.length === 0) {
    return (
      <div className="mirror-mini-preview mirror-mini-preview--empty" aria-hidden="true">
        <span>{ruleCount > 0 ? `原子模块 · ${ruleCount} 条规则` : "自由画布模块"}</span>
      </div>
    )
  }

  const bounds = computeCanvasBounds(groups, nodes)
  const minX = bounds.x - 16
  const minY = bounds.y - 16
  const vw = Math.max(200, bounds.w + 32)
  const vh = Math.max(120, bounds.h + 32)
  const nodeById = new Map(nodes.map((n) => [n.id, n]))

  return (
    <div className="mirror-mini-preview" title={`${nodes.length} 模块 · ${edges.length} 连线`}>
      <svg viewBox={`${minX} ${minY} ${vw} ${vh}`} preserveAspectRatio="xMidYMid meet" className="mirror-mini-preview-svg" aria-hidden="true">
        {groups.map((g) => (
          <rect key={g.id} x={g.x} y={g.y} width={g.w} height={g.h} rx={12} className="mirror-mini-lane" />
        ))}
        {edges.slice(0, 60).map((e) => {
          const src = nodeById.get(e.from)
          const dst = nodeById.get(e.to)
          if (!src || !dst) return null
          return (
            <line
              key={e.id}
              x1={src.x + src.w / 2}
              y1={src.y + src.h / 2}
              x2={dst.x + dst.w / 2}
              y2={dst.y + dst.h / 2}
              className="mirror-mini-edge"
            />
          )
        })}
        {nodes.map((n) => (
          <rect
            key={n.id}
            x={n.x}
            y={n.y}
            width={n.w}
            height={n.h}
            rx={6}
            className={
              n.displayMode === "nested"
                ? "mirror-mini-node mirror-mini-node--container"
                : "mirror-mini-node mirror-mini-node--process"
            }
          />
        ))}
      </svg>
      <span className="mirror-mini-preview-meta">
        {nodes.length} 模块 · {edges.length} 边
      </span>
    </div>
  )
}

function MirrorRadialTopology({
  centerTitle,
  incoming,
  outgoing,
  onNavigate,
}: {
  centerTitle: string
  incoming: readonly MirrorLinkView[]
  outgoing: readonly MirrorLinkView[]
  onNavigate: (href: string) => void
}) {
  const leftNodes = incoming.slice(0, 6)
  const rightNodes = outgoing.slice(0, 6)
  if (leftNodes.length === 0 && rightNodes.length === 0) return null

  const width = 560
  const maxSide = Math.max(leftNodes.length, rightNodes.length, 1)
  const height = Math.max(148, maxSide * 34 + 34)
  const cx = width / 2
  const cy = height / 2

  const trim = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`)

  return (
    <div className="mirror-radial-card" aria-label="反链与关联拓扑摘要">
      <div className="mirror-radial-head">
        <span>关联影响面拓扑</span>
        <span className="text-[11px] text-muted-foreground">
          被引用 {incoming.length} · 关联目标 {outgoing.length}
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="mirror-radial-svg" role="img" aria-label={`${centerTitle} 放射状关联拓扑`}>
        {leftNodes.map((link, idx) => {
          const y = ((idx + 1) / (leftNodes.length + 1)) * height
          const nx = 104
          const nodeId = typeof link.meta?.nodeId === "string" ? link.meta.nodeId : ""
          const href = nodeId
            ? `/mirror/item/${link.source_item_id}?node=${encodeURIComponent(nodeId)}`
            : `/mirror/item/${link.source_item_id}`
          return (
            <g key={`in-${link.id}`} className="mirror-radial-node" onClick={() => onNavigate(href)}>
              <title>{`被引用：${link.peer_title} (${link.relation})`}</title>
              <path
                d={`M ${nx + 70} ${y} C ${nx + 120} ${y}, ${cx - 110} ${cy}, ${cx - 66} ${cy}`}
                className="mirror-radial-edge mirror-radial-edge--in"
              />
              <rect x={14} y={y - 12} width={160} height={24} rx={12} className="mirror-radial-pill mirror-radial-pill--in" />
              <text x={94} y={y + 4} textAnchor="middle" className="mirror-radial-label">
                {trim(link.peer_title, 18)}
              </text>
            </g>
          )
        })}

        {rightNodes.map((link, idx) => {
          const y = ((idx + 1) / (rightNodes.length + 1)) * height
          const nx = width - 174
          const href =
            link.target_type === "wiki_document"
              ? `/wiki/${link.target_id}`
              : link.target_type === "archive_file"
                ? `/archives/${link.target_id}`
                : `/mirror/item/${link.target_id}`
          const tone =
            link.target_type === "wiki_document"
              ? "wiki"
              : link.target_type === "archive_file"
                ? "archive"
                : "mirror"
          return (
            <g key={`out-${link.id}`} className="mirror-radial-node" onClick={() => onNavigate(href)}>
              <title>{`关联目标：${link.peer_title} (${link.relation})`}</title>
              <path
                d={`M ${cx + 66} ${cy} C ${cx + 110} ${cy}, ${nx - 46} ${y}, ${nx} ${y}`}
                className="mirror-radial-edge mirror-radial-edge--out"
              />
              <rect x={nx} y={y - 12} width={160} height={24} rx={12} className={`mirror-radial-pill mirror-radial-pill--${tone}`} />
              <text x={nx + 80} y={y + 4} textAnchor="middle" className="mirror-radial-label">
                {trim(link.peer_title, 18)}
              </text>
            </g>
          )
        })}

        <g>
          <rect x={cx - 68} y={cy - 18} width={136} height={36} rx={18} className="mirror-radial-center" />
          <text x={cx} y={cy + 4} textAnchor="middle" className="mirror-radial-center-text">
            {trim(centerTitle, 14)}
          </text>
        </g>
      </svg>
    </div>
  )
}

export function MirrorPage() {
  const params = useParams<{ category?: string; id?: string }>()
  const [searchParams] = useSearchParams()
  const navigate = useAppNavigate()
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const { activeSpace, activeSpaceId, isGlobalAdmin } = useAuth()

  const activeItemId = params.id ?? null
  const activeCategory: MirrorCategory | null = isMirrorCategoryKey(params.category) ? params.category : null
  const focusNodeParam = searchParams.get("node")
  const trailParam = searchParams.get("trail")

  const [expandedCats, setExpandedCats] = React.useState<MirrorTreeToggleMap>(() => ({
    canvas: { open: true, atRoute: "" },
    architecture: { open: true, atRoute: "" },
    flows: { open: true, atRoute: "" },
    entities: { open: true, atRoute: "" },
    configs: { open: true, atRoute: "" },
    enums: { open: true, atRoute: "" },
  }))
  const [expandedFolders, setExpandedFolders] = React.useState<MirrorTreeToggleMap>({})
  const [expandedAtlasNodes, setExpandedAtlasNodes] = React.useState<MirrorTreeToggleMap>({})
  const [statusFilter, setStatusFilter] = React.useState<"all" | MirrorItemStatus>("all")
  const [folderFilterState, setFolderFilterState] = React.useState<{ scope: string; value: string }>({
    scope: "",
    value: "all",
  })
  const [flowViewTab, setFlowViewTab] = React.useState<"canvas" | "spec" | "links" | "notes">("canvas")

  const [searchOpen, setSearchOpen] = React.useState(false)
  const [itemDialog, setItemDialog] = React.useState<{
    open: boolean
    mode: "create" | "edit"
    category: MirrorCategory
    folder?: string
    editingItem?: MirrorItem | null
  }>({ open: false, mode: "create", category: "canvas" })
  const [folderDialogOpen, setFolderDialogOpen] = React.useState(false)
  const [folderDialogCategory, setFolderDialogCategory] = React.useState<MirrorCategory>("canvas")
  const [importDialogOpen, setImportDialogOpen] = React.useState(false)
  const [importTargetCategory, setImportTargetCategory] = React.useState<"flows" | "architecture">("flows")
  const [canvasImportDialogOpen, setCanvasImportDialogOpen] = React.useState(false)
  const [linkDialogOpen, setLinkDialogOpen] = React.useState(false)

  const folderFilterScope = `${activeSpaceId}|${activeCategory ?? ""}`
  const folderFilter = folderFilterState.scope === folderFilterScope ? folderFilterState.value : "all"
  const setFolderFilter = React.useCallback(
    (value: string) => setFolderFilterState({ scope: folderFilterScope, value }),
    [folderFilterScope],
  )

  const mirrorEnabled = Boolean(activeSpace?.mirror_enabled)

  const spaceRulesQuery = useQuery({
    queryKey: ["space-rules", activeSpaceId],
    queryFn: () => getSpaceRules(activeSpaceId),
    enabled: mirrorEnabled,
  })
  const enforceMirrorFolders = spaceRulesQuery.data?.write_policies?.structure_policy_mode === "enforce"

  const enableMirrorMut = useMutation({
    mutationFn: () => updateSpace(activeSpaceId, { mirror_enabled: true }),
    onSuccess: async () => {
      notify.success("已为当前空间启用蓝图")
      await queryClient.invalidateQueries({ queryKey: ["auth-me"] })
      await queryClient.invalidateQueries({ queryKey: ["spaces"] })
    },
    onError: (err: Error) => notify.error(err, "启用蓝图失败"),
  })

  const treeQuery = useQuery({
    queryKey: ["mirror-tree", activeSpaceId],
    queryFn: getMirrorTree,
    enabled: mirrorEnabled,
  })

  const overviewQuery = useQuery({
    queryKey: ["mirror-overview", activeSpaceId],
    queryFn: getMirrorOverview,
    enabled: mirrorEnabled && !activeItemId && !activeCategory,
  })

  const itemQuery = useQuery({
    queryKey: ["mirror-item", activeSpaceId, activeItemId],
    queryFn: () => getMirrorItem(activeItemId!, true, 2),
    enabled: mirrorEnabled && Boolean(activeItemId),
  })

  const invalidateMirror = React.useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["mirror-tree", activeSpaceId] })
    await queryClient.invalidateQueries({ queryKey: ["mirror-overview", activeSpaceId] })
    if (activeItemId) {
      await queryClient.invalidateQueries({ queryKey: ["mirror-item", activeSpaceId, activeItemId] })
    }
  }, [queryClient, activeSpaceId, activeItemId])

  const deleteItemMut = useMutation({
    mutationFn: (id: string) => deleteMirrorItem(id),
    onSuccess: async () => {
      notify.success("已删除蓝图条目")
      await invalidateMirror()
      navigate("/mirror")
    },
    onError: (err: Error) => notify.error(err, "删除失败"),
  })

  const saveFlowSpecMut = useMutation({
    mutationFn: ({ item, nextSpec }: { item: MirrorItem; nextSpec: FlowAtlasSpec }) =>
      updateMirrorItem(item.id, {
        payload: { spec: nextSpec },
        expected_version: item.version,
      }),
    onSuccess: async () => {
      notify.success("Flow Atlas Spec 已校验并保存")
      await invalidateMirror()
    },
    onError: (err: Error) => notify.error(err, "保存 Spec 失败"),
  })

  const saveCanvasPayloadMut = useMutation({
    mutationFn: ({ item, nextPayload }: { item: MirrorItem; nextPayload: CanvasModulePayload }) =>
      updateMirrorItem(item.id, {
        payload: nextPayload as unknown as Record<string, unknown>,
        expected_version: item.version,
      }),
    onSuccess: async () => {
      notify.success("自由画布已保存")
      await invalidateMirror()
    },
    onError: (err: Error) => {
      const msg = err.message || ""
      if (msg.includes("409") || msg.toLowerCase().includes("conflict") || msg.includes("版本")) {
        notify.error("保存冲突：该画布已被其他会话更新，请刷新获取最新版本后再保存")
      } else {
        notify.error(err, "保存自由画布失败")
      }
    },
  })

  const unlinkMut = useMutation({
    mutationFn: ({ sourceId, linkId }: { sourceId: string; linkId: string }) =>
      deleteMirrorLink(sourceId, linkId),
    onSuccess: async () => {
      notify.success("已移除关联")
      await invalidateMirror()
    },
    onError: (err: Error) => notify.error(err, "移除关联失败"),
  })

  const moveItemFolderMut = useMutation({
    mutationFn: ({ id, folderPath }: { id: string; folderPath: string }) =>
      updateMirrorItem(id, { folder_path: folderPath }),
    onSuccess: async (updated) => {
      notify.success(`已归类至「${updated.folder_path}」`)
      await invalidateMirror()
    },
    onError: (err: Error) => notify.error(err, "修改目录失败"),
  })

  const allItems = React.useMemo(() => treeQuery.data?.items ?? [], [treeQuery.data?.items])
  const allFolders = React.useMemo(() => treeQuery.data?.folders ?? [], [treeQuery.data?.folders])
  const allArchitectures = React.useMemo(() => allItems.filter((i) => i.category === "architecture"), [allItems])
  const allFlows = React.useMemo(() => allItems.filter((i) => i.category === "flows"), [allItems])
  const architectureHierarchy = React.useMemo(() => buildFlowHierarchy(allArchitectures), [allArchitectures])
  const flowHierarchy = React.useMemo(() => buildFlowHierarchy(allFlows), [allFlows])

  const itemsByCategory = React.useMemo(() => {
    const map = new Map<MirrorCategory, MirrorItemSummary[]>()
    for (const c of MIRROR_CATEGORY_LIST) map.set(c.key, [])
    for (const item of allItems) {
      const list = map.get(item.category) ?? []
      list.push(item)
      map.set(item.category, list)
    }
    return map
  }, [allItems])

  const foldersByCategory = React.useMemo(() => {
    const map = new Map<MirrorCategory, MirrorFolder[]>()
    for (const c of MIRROR_CATEGORY_LIST) map.set(c.key, [])
    for (const f of allFolders) {
      const list = map.get(f.category) ?? []
      list.push(f)
      map.set(f.category, list)
    }
    return map
  }, [allFolders])

  const currentTreeRouteKey = `${activeSpaceId}:${activeItemId ?? ""}`
  const activeTreeItem = React.useMemo(
    () => (activeItemId ? allItems.find((item) => item.id === activeItemId) ?? null : null),
    [allItems, activeItemId],
  )
  const activeAtlasAncestorSet = React.useMemo(() => {
    if (!activeTreeItem || !isMirrorAtlasCategory(activeTreeItem.category)) return new Set<string>()
    const catItems = itemsByCategory.get(activeTreeItem.category) ?? []
    return new Set(getAtlasAncestorIds(catItems, activeTreeItem.id))
  }, [activeTreeItem, itemsByCategory])
  const activeFolderAncestorSet = React.useMemo(() => {
    if (!activeTreeItem || isMirrorAtlasCategory(activeTreeItem.category) || !activeTreeItem.folder_path) {
      return new Set<string>()
    }
    return new Set(
      getFolderAncestorPaths(activeTreeItem.folder_path).map((fp) => `${activeTreeItem.category}|${fp}`),
    )
  }, [activeTreeItem])

  const mirrorDocumentTitle = React.useMemo<DocumentTitleInput>(() => {
    if (!mirrorEnabled) return ["蓝图"]
    if (activeItemId) {
      const loadedTitle = itemQuery.data?.id === activeItemId ? itemQuery.data.title : undefined
      const title = loadedTitle || activeTreeItem?.title
      if (title) return [title, "蓝图"]
      if (itemQuery.isError) return ["加载失败", "蓝图"]
      return ["蓝图"]
    }
    if (activeCategory) {
      return [getMirrorCategoryUi(activeCategory).label, "蓝图"]
    }
    return ["蓝图总览"]
  }, [mirrorEnabled, activeItemId, itemQuery.data, itemQuery.isError, activeTreeItem, activeCategory])
  useDocumentTitle(mirrorDocumentTitle)

  if (!mirrorEnabled) {
    return (
      <Page title="蓝图">
        <EmptyState
          title="当前空间尚未启用蓝图"
          description={
            isGlobalAdmin
              ? "采用「1 空间 = 1 蓝图」模型：聚焦自由画布（模块实体、跨项目引用/嵌套与业务探索）、2 类交互图谱（架构/流程 Flow Atlas）+ 5 类强结构化字典（实体/枚举/配置/数据/接口），并与 Wiki 经验/ADR 双向互链。"
              : "采用「1 空间 = 1 蓝图」模型：聚焦自由画布、2 类交互图谱与 5 类强结构化字典，可为当前空间开启或联系管理员配置。"
          }
          action={
            <Inline gap="sm">
              <Button
                type="button"
                disabled={enableMirrorMut.isPending}
                onClick={() => enableMirrorMut.mutate()}
              >
                <SparklesIcon />
                <span>{enableMirrorMut.isPending ? "启用中…" : `为「${activeSpace?.name ?? activeSpaceId}」启用蓝图`}</span>
              </Button>
              {isGlobalAdmin ? (
                <Button type="button" variant="outline" asChild>
                  <AppLink to="/settings/spaces">前往空间管理</AppLink>
                </Button>
              ) : null}
            </Inline>
          }
        />
      </Page>
    )
  }

  const renderAtlasTreeNodes = (
    hierarchy: Map<string, MirrorItemSummary[]>,
    category: "architecture" | "flows",
    parentId: string,
    depth: number,
    visited: ReadonlySet<string> = new Set(),
  ): React.ReactNode => {
    const children = hierarchy.get(parentId) ?? []
    const ItemIcon = category === "architecture" ? NetworkIcon : GitBranchIcon
    return children.map((node) => {
      if (visited.has(node.id)) return null
      const subChildren = hierarchy.get(node.id) ?? []
      const hasChildren = subChildren.length > 0
      const isNodeOpen =
        hasChildren &&
        resolveTreeNodeOpen({
          entry: expandedAtlasNodes[node.id],
          defaultOpen: true,
          isActiveAncestor: activeAtlasAncestorSet.has(node.id),
          currentRouteKey: currentTreeRouteKey,
        })
      const nextVisited = hasChildren ? new Set([...visited, node.id]) : visited
      return (
        <React.Fragment key={node.id}>
          <NavItem
            active={activeItemId === node.id}
            depth={depth + 1}
            onSelect={() => navigate(`/mirror/item/${node.id}`)}
            icon={<ItemIcon className="size-3.5 text-muted-foreground" />}
            trailing={
              hasChildren ? (
                <Inline gap="xs">
                  <span className="text-xs tabular-nums text-muted-foreground">{subChildren.length}</span>
                  <Button size="icon-xs" variant="ghost" asChild>
                    <span
                      role="button"
                      tabIndex={0}
                      aria-expanded={isNodeOpen}
                      aria-label={isNodeOpen ? `折叠 ${node.title}` : `展开 ${node.title}`}
                      onClick={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        setExpandedAtlasNodes((prev) =>
                          toggleTreeNodeEntry(prev, node.id, isNodeOpen, currentTreeRouteKey),
                        )
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault()
                          e.stopPropagation()
                          setExpandedAtlasNodes((prev) =>
                            toggleTreeNodeEntry(prev, node.id, isNodeOpen, currentTreeRouteKey),
                          )
                        }
                      }}
                    >
                      {isNodeOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
                    </span>
                  </Button>
                </Inline>
              ) : undefined
            }
          >
            {node.title}
          </NavItem>
          {isNodeOpen ? renderAtlasTreeNodes(hierarchy, category, node.id, depth + 1, nextVisited) : null}
        </React.Fragment>
      )
    })
  }

  const renderLeftTree = () => (
    <NavList label="蓝图目录树">
      <NavItem
        to="/mirror"
        active={!activeCategory && !activeItemId}
        icon={<SparklesIcon className="llmwiki-tone-violet" />}
        trailing={<span className="text-xs tabular-nums text-muted-foreground">{allItems.length}</span>}
      >
        蓝图总览
      </NavItem>

      {MIRROR_CATEGORY_LIST.map((cat, idx) => {
        const Icon = cat.icon
        const catItems = itemsByCategory.get(cat.key) ?? []
        const catFolders = foldersByCategory.get(cat.key) ?? []
        const hasCatChildren = catItems.length > 0 || catFolders.length > 0
        const defaultOpen = activeCategory === cat.key || itemQuery.data?.category === cat.key
        const isCatActiveAncestor = activeTreeItem?.category === cat.key
        const isOpen =
          hasCatChildren &&
          resolveTreeNodeOpen({
            entry: expandedCats[cat.key],
            defaultOpen,
            isActiveAncestor: isCatActiveAncestor,
            currentRouteKey: currentTreeRouteKey,
          })
        const { byParent: folderChildren, pathSet: registeredFolderPaths } = buildMirrorFolderHierarchy(catFolders)
        const directItems = catItems.filter((i) => !i.folder_path)
        const orphanItems = catItems.filter((i) => Boolean(i.folder_path) && !registeredFolderPaths.has(i.folder_path))
        const prevGroup = idx > 0 ? MIRROR_CATEGORY_LIST[idx - 1]?.group : null
        const showGroupHeader = prevGroup !== cat.group

        const renderRegistryFolders = (parentKey: string, depth: number): React.ReactNode => {
          const nodes = folderChildren.get(parentKey) ?? []
          return nodes.map((folder) => {
            const fKey = `${cat.key}|${folder.path}`
            const directFolderItems = catItems.filter((i) => i.folder_path === folder.path)
            const subtreeItemCount = catItems.filter(
              (i) => i.folder_path === folder.path || i.folder_path.startsWith(`${folder.path}/`),
            ).length
            const childFolders = folderChildren.get(folder.path) ?? []
            const hasFolderChildren = childFolders.length > 0 || directFolderItems.length > 0
            const fOpen =
              hasFolderChildren &&
              resolveTreeNodeOpen({
                entry: expandedFolders[fKey],
                defaultOpen: false,
                isActiveAncestor: activeFolderAncestorSet.has(fKey),
                currentRouteKey: currentTreeRouteKey,
              })
            const folderDisplayName = folder.display_name || folder.path
            return (
              <React.Fragment key={folder.id}>
                <NavItem
                  depth={depth}
                  onSelect={
                    hasFolderChildren
                      ? () =>
                          setExpandedFolders((prev) =>
                            toggleTreeNodeEntry(prev, fKey, fOpen, currentTreeRouteKey),
                          )
                      : undefined
                  }
                  icon={<FolderIcon className="text-muted-foreground" />}
                  trailing={
                    hasFolderChildren ? (
                      <Inline gap="xs">
                        <span className="text-xs tabular-nums text-muted-foreground">{subtreeItemCount}</span>
                        <Button size="icon-xs" variant="ghost" asChild>
                          <span
                            aria-hidden="true"
                            data-folder-expanded={fOpen ? "true" : "false"}
                            title={fOpen ? `折叠 ${folderDisplayName}` : `展开 ${folderDisplayName}`}
                          >
                            {fOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
                          </span>
                        </Button>
                      </Inline>
                    ) : (
                      <span className="text-xs tabular-nums text-muted-foreground">{subtreeItemCount}</span>
                    )
                  }
                >
                  {folderDisplayName}
                </NavItem>
                {fOpen ? (
                  <>
                    {childFolders.length > 0 ? renderRegistryFolders(folder.path, depth + 1) : null}
                    {directFolderItems.map((item) => (
                      <NavItem
                        key={item.id}
                        depth={depth + 1}
                        active={activeItemId === item.id}
                        onSelect={() => navigate(`/mirror/item/${item.id}`)}
                      >
                        {item.title}
                      </NavItem>
                    ))}
                  </>
                ) : null}
              </React.Fragment>
            )
          })
        }

        return (
          <React.Fragment key={cat.key}>
            {showGroupHeader ? (
              <div className="mirror-nav-group-label">
                {cat.group === "canvas"
                  ? "自由画布 · 业务探索"
                  : cat.group === "atlas"
                    ? "全景图谱 · Flow Atlas"
                    : "结构化字典"}
              </div>
            ) : null}
            <NavItem
              active={activeCategory === cat.key && !activeItemId}
              onSelect={() => navigate(`/mirror/${cat.key}`)}
              icon={<Icon className={cat.toneClass} />}
              trailing={
                hasCatChildren ? (
                  <Inline gap="xs">
                    <span className="text-xs tabular-nums text-muted-foreground">{catItems.length}</span>
                    <Button size="icon-xs" variant="ghost" asChild>
                      <span
                        role="button"
                        tabIndex={0}
                        aria-expanded={isOpen}
                        aria-label={isOpen ? `折叠 ${cat.label}` : `展开 ${cat.label}`}
                        onClick={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          setExpandedCats((prev) =>
                            toggleTreeNodeEntry(prev, cat.key, isOpen, currentTreeRouteKey),
                          )
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault()
                            e.stopPropagation()
                            setExpandedCats((prev) =>
                              toggleTreeNodeEntry(prev, cat.key, isOpen, currentTreeRouteKey),
                            )
                          }
                        }}
                      >
                        {isOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
                      </span>
                    </Button>
                  </Inline>
                ) : (
                  <span className="text-xs tabular-nums text-muted-foreground">{catItems.length}</span>
                )
              }
            >
              {cat.label}
            </NavItem>

            {isOpen ? (
              cat.key === "architecture" ? (
                renderAtlasTreeNodes(architectureHierarchy, "architecture", MIRROR_TREE_ROOT, 0)
              ) : cat.key === "flows" ? (
                renderAtlasTreeNodes(flowHierarchy, "flows", MIRROR_TREE_ROOT, 0)
              ) : (
                <>
                  {renderRegistryFolders(MIRROR_TREE_ROOT, 1)}
                  {directItems.map((item) => (
                    <NavItem
                      key={item.id}
                      depth={1}
                      active={activeItemId === item.id}
                      onSelect={() => navigate(`/mirror/item/${item.id}`)}
                    >
                      {item.title}
                    </NavItem>
                  ))}
                  {orphanItems.map((item) => (
                    <NavItem
                      key={item.id}
                      depth={1}
                      active={activeItemId === item.id}
                      onSelect={() => navigate(`/mirror/item/${item.id}`)}
                      trailing={
                        <span className="truncate font-mono text-[10px] text-amber-600 dark:text-amber-400">
                          {item.folder_path}
                        </span>
                      }
                    >
                      {item.title}
                    </NavItem>
                  ))}
                </>
              )
            ) : null}
          </React.Fragment>
        )
      })}
    </NavList>
  )

  const renderOverview = () => {
    const overview = overviewQuery.data
    if (overviewQuery.isLoading) return <RowsSkeleton rows={5} />
    if (overviewQuery.isError) return <ErrorState title="加载蓝图总览失败" error={overviewQuery.error} />

    return (
      <Stack gap="lg">
        <Section
          size="lg"
          title={`${activeSpace?.name ?? activeSpaceId} · 系统蓝图`}
          description="聚焦自由画布（独立模块实体、跨项目引用/嵌套与业务逻辑探索）、2 类 Flow Atlas 交互图谱（架构/流程）与 5 类强结构化字典（实体/枚举/配置/数据/接口）；叙事文档与 ADR 留在 Wiki 双向互链。"
          actions={
            <Inline gap="xs">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setCanvasImportDialogOpen(true)}
              >
                <UploadIcon />
                <span>导入画布</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setImportTargetCategory("architecture")
                  setImportDialogOpen(true)
                }}
              >
                <UploadIcon />
                <span>导入 Flow Atlas</span>
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => setItemDialog({ open: true, mode: "create", category: "canvas" })}
              >
                <PlusIcon />
                <span>新建条目</span>
              </Button>
            </Inline>
          }
        >
          <div className="mirror-overview-grid">
            {MIRROR_CATEGORY_LIST.map((cat) => {
              const Icon = cat.icon
              const stats = (overview?.categories ?? []).find((c) => c.category === cat.key)
              return (
                <button
                  key={cat.key}
                  type="button"
                  className="mirror-cat-card"
                  onClick={() => navigate(`/mirror/${cat.key}`)}
                >
                  <div className="mirror-cat-card-head">
                    <Inline gap="xs">
                      <Icon className={`size-4 ${cat.toneClass}`} />
                      <span className="text-sm font-semibold">{cat.label}</span>
                    </Inline>
                    <Badge variant="secondary">{stats?.total ?? 0}</Badge>
                  </div>
                  <span className="text-xs text-muted-foreground">{cat.description}</span>
                  {stats && stats.total > 0 ? (
                    <span className="text-xs text-muted-foreground">
                      已核实 {stats.verified} · 草稿 {stats.draft}
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>
        </Section>

        <Section
          title="自由画布 · 业务探索"
          actions={
            <Inline gap="xs">
              <Button type="button" size="xs" variant="outline" onClick={() => setCanvasImportDialogOpen(true)}>
                <UploadIcon />
                <span>导入画布 JSON</span>
              </Button>
              <Button
                type="button"
                size="xs"
                onClick={() => setItemDialog({ open: true, mode: "create", category: "canvas" })}
              >
                <PlusIcon />
                <span>新建画布模块</span>
              </Button>
            </Inline>
          }
        >
          {(overview?.top_canvases ?? []).length > 0 ? (
            <div className="mirror-atlas-card-grid">
              {(overview?.top_canvases ?? []).map((canvasItem) => (
                <div key={canvasItem.id} className="mirror-atlas-card">
                  <button
                    type="button"
                    className="mirror-atlas-card-preview-btn"
                    onClick={() => navigate(`/mirror/item/${canvasItem.id}`)}
                    aria-label={`打开自由画布 ${canvasItem.title}`}
                  >
                    <FreeCanvasMiniPreview itemId={canvasItem.id} spaceId={activeSpaceId} />
                  </button>
                  <div className="mirror-atlas-card-body">
                    <Inline gap="xs">
                      <LayoutGridIcon className="size-4 shrink-0 llmwiki-tone-teal" />
                      <AppLink to={`/mirror/item/${canvasItem.id}`} className="truncate text-sm font-medium hover:text-primary hover:underline">
                        {canvasItem.title}
                      </AppLink>
                      <Badge variant="outline">{mirrorStatusLabel(canvasItem.status)}</Badge>
                      {canvasItem.folder_path ? (
                        <Badge variant="secondary">{canvasItem.folder_path}</Badge>
                      ) : (
                        <Badge variant="secondary">顶层入口</Badge>
                      )}
                    </Inline>
                    {canvasItem.plain ? (
                      <div className="line-clamp-2 text-xs text-muted-foreground">{canvasItem.plain}</div>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-border/80 bg-muted/20 px-4 py-3">
              <div className="min-w-0 text-xs text-muted-foreground">
                暂无自由画布入口：创建一个跨项目或单项目自由画布，把业务模块做成可复用、可嵌套、可下钻的独立实体。
              </div>
              <Inline gap="xs">
                <Button type="button" size="xs" variant="outline" onClick={() => setCanvasImportDialogOpen(true)}>
                  <UploadIcon />
                  <span>导入画布 JSON</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  onClick={() => setItemDialog({ open: true, mode: "create", category: "canvas" })}
                >
                  <PlusIcon />
                  <span>新建画布</span>
                </Button>
              </Inline>
            </div>
          )}
        </Section>

        <Section title="整体系统架构">
          {(overview?.top_architectures ?? []).length > 0 ? (
            <div className="mirror-atlas-card-grid">
              {(overview?.top_architectures ?? []).map((arch) => (
                <div key={arch.id} className="mirror-atlas-card">
                  <button
                    type="button"
                    className="mirror-atlas-card-preview-btn"
                    onClick={() => navigate(`/mirror/item/${arch.id}`)}
                    aria-label={`打开架构图 ${arch.title}`}
                  >
                    <FlowAtlasMiniPreview itemId={arch.id} spaceId={activeSpaceId} category="architecture" />
                  </button>
                  <div className="mirror-atlas-card-body">
                    <Inline gap="xs">
                      <NetworkIcon className="size-4 shrink-0 llmwiki-tone-indigo" />
                      <AppLink to={`/mirror/item/${arch.id}`} className="truncate text-sm font-medium hover:text-primary hover:underline">
                        {arch.title}
                      </AppLink>
                      <Badge variant="outline">{mirrorStatusLabel(arch.status)}</Badge>
                    </Inline>
                    {arch.plain ? (
                      <div className="line-clamp-2 text-xs text-muted-foreground">{arch.plain}</div>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-border/80 bg-muted/20 px-4 py-3">
              <div className="min-w-0 text-xs text-muted-foreground">
                暂无架构图谱，可导入 <code className="font-mono text-foreground">flow-spec.json</code> 生成分层架构与服务拓扑画布。
              </div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => {
                  setImportTargetCategory("architecture")
                  setImportDialogOpen(true)
                }}
              >
                <UploadIcon />
                <span>导入架构图谱</span>
              </Button>
            </div>
          )}
        </Section>

        <Section title="顶层业务流程">
          {(overview?.top_flows ?? []).length > 0 ? (
            <div className="mirror-atlas-card-grid">
              {(overview?.top_flows ?? []).map((flow) => (
                <div key={flow.id} className="mirror-atlas-card">
                  <button
                    type="button"
                    className="mirror-atlas-card-preview-btn"
                    onClick={() => navigate(`/mirror/item/${flow.id}`)}
                    aria-label={`打开流程图谱 ${flow.title}`}
                  >
                    <FlowAtlasMiniPreview itemId={flow.id} spaceId={activeSpaceId} category="flows" />
                  </button>
                  <div className="mirror-atlas-card-body">
                    <Inline gap="xs">
                      <GitBranchIcon className="size-4 shrink-0 llmwiki-tone-violet" />
                      <AppLink to={`/mirror/item/${flow.id}`} className="truncate text-sm font-medium hover:text-primary hover:underline">
                        {flow.title}
                      </AppLink>
                      <Badge variant="outline">{mirrorStatusLabel(flow.status)}</Badge>
                    </Inline>
                    {flow.plain ? (
                      <div className="line-clamp-2 text-xs text-muted-foreground">{flow.plain}</div>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-border/80 bg-muted/20 px-4 py-3">
              <div className="min-w-0 text-xs text-muted-foreground">
                暂无顶层业务流程，导入 <code className="font-mono text-foreground">flow-spec.json</code> 可自动拆解字典资产并支持节点下钻。
              </div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => {
                  setImportTargetCategory("flows")
                  setImportDialogOpen(true)
                }}
              >
                <UploadIcon />
                <span>导入流程 Spec</span>
              </Button>
            </div>
          )}
        </Section>

        {(overview?.recent_items ?? []).length > 0 ? (
          <Section title="最近更新">
            <Panel padding="none">
              <Rows label="最近更新">
                {(overview?.recent_items ?? []).map((item) => (
                  <Row key={item.id}>
                    <div className="min-w-0 flex-1">
                      <Inline gap="xs">
                        <Badge variant="outline">{getMirrorCategoryUi(item.category).label}</Badge>
                        <AppLink to={`/mirror/item/${item.id}`} className="text-sm font-medium">
                          {item.title}
                        </AppLink>
                        <span className="font-mono text-xs text-muted-foreground">{item.slug}</span>
                      </Inline>
                      {item.plain ? (
                        <div className="truncate text-xs text-muted-foreground">{item.plain}</div>
                      ) : null}
                    </div>
                    <span className="text-xs text-muted-foreground">
                      <Time value={item.updated_at} />
                    </span>
                  </Row>
                ))}
              </Rows>
            </Panel>
          </Section>
        ) : null}
      </Stack>
    )
  }

  const renderCategoryView = (category: MirrorCategory) => {
    const meta = getMirrorCategoryUi(category)
    const isCanvas = isMirrorCanvasCategory(category)
    const isRegistry = !isMirrorAtlasCategory(category) && !isCanvas
    const supportsFolders = isRegistry || isCanvas
    const catFolders = foldersByCategory.get(category) ?? []
    const folderNameByPath = new Map(catFolders.map((f) => [f.path, f.display_name || f.path]))
    const rawItems = itemsByCategory.get(category) ?? []
    const uncategorizedCount = supportsFolders ? rawItems.filter((i) => !i.folder_path).length : 0
    const statusFiltered = statusFilter === "all" ? rawItems : rawItems.filter((i) => i.status === statusFilter)
    const items = !supportsFolders || folderFilter === "all"
      ? statusFiltered
      : folderFilter === "__uncategorized__"
        ? statusFiltered.filter((i) => !i.folder_path)
        : statusFiltered.filter((i) => i.folder_path === folderFilter)

    return (
      <Stack gap="md">
        <Section
          size="lg"
          title={`${meta.label}（${meta.enLabel}）`}
          description={meta.description}
          actions={
            <Inline gap="xs">
              {supportsFolders && (catFolders.length > 0 || uncategorizedCount > 0) ? (
                <Select value={folderFilter} onValueChange={setFolderFilter}>
                  <SelectTrigger size="sm" aria-label={isCanvas ? "项目分组筛选" : "目录筛选"}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{isCanvas ? "全部分组" : "全部目录"}</SelectItem>
                    {uncategorizedCount > 0 ? (
                      <SelectItem value="__uncategorized__">
                        {isCanvas ? `顶层入口（${uncategorizedCount}）` : `未归类（${uncategorizedCount}）`}
                      </SelectItem>
                    ) : null}
                    {catFolders.map((f) => (
                      <SelectItem key={f.id} value={f.path}>
                        {f.display_name ? `${f.display_name}（${f.path}）` : f.path}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}
              <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as "all" | MirrorItemStatus)}>
                <SelectTrigger size="sm" aria-label="状态筛选">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部状态</SelectItem>
                  <SelectItem value="verified">已核实</SelectItem>
                  <SelectItem value="draft">草稿</SelectItem>
                  <SelectItem value="deprecated">已废弃</SelectItem>
                </SelectContent>
              </Select>
              {isCanvas ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setFolderDialogCategory("canvas")
                      setFolderDialogOpen(true)
                    }}
                  >
                    <FolderPlusIcon />
                    <span>新建分组</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setCanvasImportDialogOpen(true)}
                  >
                    <UploadIcon />
                    <span>导入画布 JSON</span>
                  </Button>
                </>
              ) : null}
              {isMirrorAtlasCategory(category) ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setImportTargetCategory(category)
                    setImportDialogOpen(true)
                  }}
                >
                  <UploadIcon />
                  <span>导入 flow-spec.json</span>
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                onClick={() => setItemDialog({ open: true, mode: "create", category })}
              >
                <PlusIcon />
                <span>新建{meta.label}</span>
              </Button>
            </Inline>
          }
        >
          {items.length === 0 ? (
            <EmptyState
              title={`暂无${meta.label}条目`}
              description={meta.description}
              action={
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setItemDialog({ open: true, mode: "create", category })}
                >
                  <PlusIcon />
                  <span>新建第一个{meta.label}</span>
                </Button>
              }
            />
          ) : (
            <Panel padding="none">
              <Rows label={`${meta.label}列表`}>
                {items.map((item) => (
                  <Row key={item.id}>
                    <div className="min-w-0 flex-1">
                      <Inline gap="xs">
                        <AppLink to={`/mirror/item/${item.id}`} className="text-sm font-medium">
                          {item.title}
                        </AppLink>
                        {item.subtitle ? (
                          <span className="text-xs text-muted-foreground">{item.subtitle}</span>
                        ) : null}
                        <span className="font-mono text-xs text-muted-foreground">{item.slug}</span>
                        <Badge variant={item.status === "verified" ? "secondary" : "outline"}>
                          {mirrorStatusLabel(item.status)}
                        </Badge>
                        {item.folder_path ? (
                          <Badge variant="outline">{folderNameByPath.get(item.folder_path) ?? item.folder_path}</Badge>
                        ) : isCanvas ? (
                          <Badge variant="secondary">顶层入口</Badge>
                        ) : isRegistry ? (
                          <Badge variant="destructive">未归类</Badge>
                        ) : null}
                      </Inline>
                      {item.plain ? (
                        <div className="truncate text-xs text-muted-foreground">{item.plain}</div>
                      ) : null}
                    </div>
                    <Inline gap="xs">
                      {isRegistry && !item.folder_path && catFolders.length > 0 ? (
                        <Select
                          value=""
                          disabled={moveItemFolderMut.isPending}
                          onValueChange={(nextPath) => {
                            if (nextPath) moveItemFolderMut.mutate({ id: item.id, folderPath: nextPath })
                          }}
                        >
                          <SelectTrigger size="sm" aria-label={`归类 ${item.title}`}>
                            <SelectValue placeholder="归类到…" />
                          </SelectTrigger>
                          <SelectContent>
                            {catFolders.map((f) => (
                              <SelectItem key={f.id} value={f.path}>
                                {f.display_name ? `${f.display_name}（${f.path}）` : f.path}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : null}
                      <span className="text-xs text-muted-foreground">
                        <Time value={item.updated_at} />
                      </span>
                    </Inline>
                  </Row>
                ))}
              </Rows>
            </Panel>
          )}
        </Section>
      </Stack>
    )
  }

  const handleDeleteItem = async (item: MirrorItem) => {
    const ok = await confirm({
      title: `删除「${item.title}」？`,
      description: "删除后将同步移除该条目的正反向关联记录。",
      confirmLabel: "删除",
      destructive: true,
    })
    if (ok) deleteItemMut.mutate(item.id)
  }

  const renderItemDetail = () => {
    if (itemQuery.isLoading) return <RowsSkeleton rows={6} />
    if (itemQuery.isError || !itemQuery.data) {
      return <ErrorState title="未找到该蓝图条目" error={itemQuery.error ?? new Error("not found")} />
    }

    const item = itemQuery.data
    const outgoing = item.references?.outgoing ?? []
    const incoming = item.references?.incoming ?? []

    if (isMirrorCanvasCategory(item.category)) {
      const hasNotes = Boolean(item.markdown_body.trim())
      const currentTab = flowViewTab === "notes" && !hasNotes ? "canvas" : flowViewTab
      const currentTrail = parseCanvasTrailParam(trailParam, item.id)

      const handleDrillDownModule = (targetModuleId: string, intermediateModuleId?: string) => {
        let nextTrail = buildNextCanvasTrail(currentTrail, item.id, targetModuleId)
        if (
          intermediateModuleId &&
          intermediateModuleId !== item.id &&
          intermediateModuleId !== targetModuleId &&
          !nextTrail.includes(intermediateModuleId)
        ) {
          nextTrail = [...nextTrail, intermediateModuleId].slice(-12)
        }
        const qs = nextTrail.length > 0 ? `?trail=${encodeURIComponent(nextTrail.join(","))}` : ""
        navigate(`/mirror/item/${targetModuleId}${qs}`)
      }

      if (currentTab === "canvas") {
        return (
          <div className="mirror-flow-canvas-stage">
            <FreeCanvasWorkbench
              key={item.id}
              item={item}
              allMirrorItems={allItems}
              canvasFolders={foldersByCategory.get("canvas") ?? []}
              initialFocusNodeId={focusNodeParam}
              saving={saveCanvasPayloadMut.isPending}
              onSavePayload={async (nextPayload) => {
                await saveCanvasPayloadMut.mutateAsync({ item, nextPayload })
              }}
              onModuleCreated={invalidateMirror}
              onDrillDownModule={handleDrillDownModule}
              onOpenMirrorItem={(targetId, nodeId) =>
                navigate(
                  nodeId
                    ? `/mirror/item/${targetId}?node=${encodeURIComponent(nodeId)}`
                    : `/mirror/item/${targetId}`,
                )
              }
              onOpenWikiDoc={(docId) => navigate(`/wiki/${docId}`)}
            />
          </div>
        )
      }

      if (currentTab === "spec") {
        return (
          <div className="mirror-flow-canvas-stage">
            <FreeCanvasSpecEditor
              key={`${item.id}:${item.version}`}
              itemId={item.id}
              itemSlug={item.slug}
              payload={item.payload as unknown as CanvasModulePayload}
              saving={saveCanvasPayloadMut.isPending}
              onSave={async (nextPayload) => {
                await saveCanvasPayloadMut.mutateAsync({ item, nextPayload })
              }}
            />
          </div>
        )
      }

      if (currentTab === "notes" && hasNotes) {
        return (
          <Panel
            title="补充说明"
            actions={
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  setItemDialog({
                    open: true,
                    mode: "edit",
                    category: item.category,
                    editingItem: item,
                  })
                }
              >
                <PencilIcon />
                <span>编辑</span>
              </Button>
            }
          >
            <Markdown>{item.markdown_body}</Markdown>
          </Panel>
        )
      }

      return <div className="mirror-flow-layout">{renderLinksPanel(item.id, item.title, outgoing, incoming)}</div>
    }

    if (isMirrorAtlasCategory(item.category)) {
      const spec = (item.hydrated?.spec ??
        (item.payload as { spec?: FlowAtlasSpec }).spec ?? {
          meta: { title: item.title, width: 1680, height: 680 },
          lanes: [],
          services: [],
          nodes: [],
          edges: [],
          concepts: [],
        }) as FlowAtlasSpec

      const hasNotes = Boolean(item.markdown_body.trim())
      const currentTab = flowViewTab === "notes" && !hasNotes ? "canvas" : flowViewTab

      const isWideMatrix =
        spec.meta?.diagramType === "matrix" ||
        (Boolean(spec.matrix) && (!spec.nodes || spec.nodes.length === 0))

      if (currentTab === "canvas") {
        return (
          <div className="mirror-flow-canvas-stage">
            {isWideMatrix ? (
              <WideMatrixViewer
                spec={spec}
                resolvedItems={item.hydrated?.resolved_items}
                drillDownFlows={item.hydrated?.drill_down_flows}
                onOpenMirrorItem={(targetId) => navigate(`/mirror/item/${targetId}`)}
                onDrillDownFlow={(targetFlowId) => navigate(`/mirror/item/${targetFlowId}`)}
              />
            ) : (
              <FlowAtlasViewer
                spec={spec}
                resolvedItems={item.hydrated?.resolved_items}
                drillDownFlows={item.hydrated?.drill_down_flows}
                initialFocusNodeId={focusNodeParam}
                onOpenMirrorItem={(targetId) => navigate(`/mirror/item/${targetId}`)}
                onDrillDownFlow={(targetFlowId) => navigate(`/mirror/item/${targetFlowId}`)}
              />
            )}
          </div>
        )
      }

      if (currentTab === "spec") {
        return (
          <div className="mirror-flow-canvas-stage">
            <FlowAtlasSpecEditor
              key={`${item.id}:${item.version}`}
              spec={(item.payload as { spec?: FlowAtlasSpec }).spec ?? spec}
              category={item.category === "architecture" ? "architecture" : "flows"}
              markdownBody={item.markdown_body}
              resolvedItems={item.hydrated?.resolved_items}
              drillDownFlows={item.hydrated?.drill_down_flows}
              saving={saveFlowSpecMut.isPending}
              onSave={async (nextSpec) => {
                await saveFlowSpecMut.mutateAsync({ item, nextSpec })
              }}
            />
          </div>
        )
      }

      if (currentTab === "notes" && hasNotes) {
        return (
          <Panel
            title="补充说明"
            actions={
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  setItemDialog({
                    open: true,
                    mode: "edit",
                    category: item.category,
                    editingItem: item,
                  })
                }
              >
                <PencilIcon />
                <span>编辑</span>
              </Button>
            }
          >
            <Markdown>{item.markdown_body}</Markdown>
          </Panel>
        )
      }

      return <div className="mirror-flow-layout">{renderLinksPanel(item.id, item.title, outgoing, incoming)}</div>
    }

    // Non-flow structured asset view (8 fixed categories)
    return (
      <Stack gap="lg">
        {item.plain ? <div className="fa-plain-box">{item.plain}</div> : null}

        <div className="mirror-meta-bar">
          {item.folder_path ? (
            <span className="mirror-meta-chip">
              <span>目录</span>
              <code>{item.folder_path}</code>
            </span>
          ) : null}
          <span className="mirror-meta-chip">
            <span>标识</span>
            <code>{item.slug}</code>
          </span>
          {item.source_ref ? (
            <span className="mirror-meta-chip">
              <span>出处</span>
              <code>{item.source_ref}</code>
            </span>
          ) : null}
          {item.aliases.length > 0 ? (
            <span className="mirror-meta-chip">
              <span>别名</span>
              <span>{item.aliases.join(" / ")}</span>
            </span>
          ) : null}
          <Badge variant="secondary" className="font-mono text-[11px]">v{item.version}</Badge>
          {item.tags.map((t) => (
            <Badge key={t} variant="outline">
              {t}
            </Badge>
          ))}
        </div>

        <Section title="结构化定义">
          <MirrorPayloadView
            category={item.category}
            payload={item.payload}
            allItems={allItems}
            links={{ outgoing, incoming }}
          />
        </Section>

        {item.markdown_body.trim() ? (
          <Panel
            title="详细说明"
            actions={
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  setItemDialog({
                    open: true,
                    mode: "edit",
                    category: item.category,
                    editingItem: item,
                  })
                }
              >
                <PencilIcon />
                <span>编辑</span>
              </Button>
            }
          >
            <Markdown>{item.markdown_body}</Markdown>
          </Panel>
        ) : null}

        <Section title={`双向关联与引用流程（${incoming.length + outgoing.length}）`}>
          {renderLinksPanel(item.id, item.title, outgoing, incoming)}
        </Section>
      </Stack>
    )
  }

  const renderLinksPanel = (
    itemId: string,
    itemTitle: string,
    outgoing: MirrorLinkView[],
    incoming: MirrorLinkView[],
  ) => {
    if (outgoing.length === 0 && incoming.length === 0) {
      return (
        <EmptyState
          title="暂无关联记录"
          description="当某条 Flow Atlas 引用此资产时会自动生成反向引用；你也可以手动关联 Wiki 排障页或原始档案。"
          action={
            <Button type="button" size="sm" variant="outline" onClick={() => setLinkDialogOpen(true)}>
              <Link2Icon />
              <span>添加关联</span>
            </Button>
          }
        />
      )
    }
    return (
      <Stack gap="md">
        <MirrorRadialTopology
          centerTitle={itemTitle}
          incoming={incoming}
          outgoing={outgoing}
          onNavigate={(href) => navigate(href)}
        />
        {incoming.length > 0 ? (
          <Stack gap="xs">
            <span className="text-xs font-semibold text-muted-foreground">被引用（反向链接 · {incoming.length}）</span>
            <Panel padding="none">
              <Rows label="反向引用">
                {incoming.map((link) => {
                  const nodeId = typeof link.meta?.nodeId === "string" ? link.meta.nodeId : ""
                  const targetUrl = nodeId
                    ? `/mirror/item/${link.source_item_id}?node=${encodeURIComponent(nodeId)}`
                    : `/mirror/item/${link.source_item_id}`
                  return (
                    <Row key={link.id}>
                      <div className="min-w-0 flex-1">
                        <Inline gap="xs">
                          <Badge variant="secondary">
                            {link.peer_category ? getMirrorCategoryUi(link.peer_category).label : "蓝图"}
                          </Badge>
                          <AppLink to={targetUrl} className="text-sm font-medium">
                            {link.peer_title}
                          </AppLink>
                          <Badge variant="outline">{link.relation}</Badge>
                          {nodeId ? <span className="font-mono text-xs text-muted-foreground">节点: {nodeId}</span> : null}
                        </Inline>
                      </div>
                      <Button type="button" size="sm" variant="ghost" onClick={() => navigate(targetUrl)}>
                        <ArrowUpRightIcon />
                        <span>{nodeId ? "定位节点" : "查看"}</span>
                      </Button>
                    </Row>
                  )
                })}
              </Rows>
            </Panel>
          </Stack>
        ) : null}

        {outgoing.length > 0 ? (
          <Stack gap="xs">
            <span className="text-xs font-semibold text-muted-foreground">关联目标（正向链接 · {outgoing.length}）</span>
            <Panel padding="none">
              <Rows label="正向引用">
                {outgoing.map((link) => {
                  const href =
                    link.target_type === "wiki_document"
                      ? `/wiki/${link.target_id}`
                      : link.target_type === "archive_file"
                        ? `/archives/${link.target_id}`
                        : `/mirror/item/${link.target_id}`
                  return (
                    <Row key={link.id}>
                      <div className="min-w-0 flex-1">
                        <Inline gap="xs">
                          <Badge variant="outline">
                            {link.target_type === "wiki_document"
                              ? "Wiki"
                              : link.target_type === "archive_file"
                                ? "档案"
                                : link.peer_category
                                  ? getMirrorCategoryUi(link.peer_category).label
                                  : "蓝图"}
                          </Badge>
                          <AppLink to={href} className="text-sm font-medium">
                            {link.peer_title}
                          </AppLink>
                          <Badge variant="secondary">{link.relation}</Badge>
                        </Inline>
                      </div>
                      {!link.auto_derived ? (
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => unlinkMut.mutate({ sourceId: itemId, linkId: link.id })}
                          aria-label="移除关联"
                        >
                          <Trash2Icon />
                        </Button>
                      ) : null}
                    </Row>
                  )
                })}
              </Rows>
            </Panel>
          </Stack>
        ) : null}
      </Stack>
    )
  }

  const activeItem = activeItemId ? itemQuery.data ?? null : null
  const activeAtlasHasNotes = Boolean(
    activeItem && hasMirrorInteractiveCanvas(activeItem.category) && activeItem.markdown_body.trim(),
  )
  const effectiveFlowTab = flowViewTab === "notes" && !activeAtlasHasNotes ? "canvas" : flowViewTab
  const isAtlasCanvasActive = Boolean(
    activeItem &&
      hasMirrorInteractiveCanvas(activeItem.category) &&
      (effectiveFlowTab === "canvas" || effectiveFlowTab === "spec"),
  )

  const headerProps: {
    title: string
    icon?: React.ReactNode
    breadcrumbs?: { label: string; to: string }[]
    toolbar?: React.ReactNode
    actions?: HeaderAction[]
  } = (() => {
    if (activeItemId) {
      if (!activeItem) {
        const summary = allItems.find((i) => i.id === activeItemId)
        return {
          title: summary?.title ?? "加载中…",
          breadcrumbs: [{ label: "蓝图", to: "/mirror" }],
        }
      }

      if (isMirrorCanvasCategory(activeItem.category)) {
        const trailIds = parseCanvasTrailParam(trailParam, activeItem.id)
        const itemTitleById = new Map(allItems.map((i) => [i.id, i.title]))
        const trailCrumbs = trailIds.map((ancId, idx) => {
          const prefix = trailIds.slice(0, idx)
          const qs = prefix.length > 0 ? `?trail=${encodeURIComponent(prefix.join(","))}` : ""
          const label =
            itemTitleById.get(ancId) ??
            activeItem.canvas_hydrated?.modules[ancId]?.title ??
            ancId
          return { label, to: `/mirror/item/${ancId}${qs}` }
        })
        const usedBy = activeItem.canvas_hydrated?.used_by ?? []
        const linkCount = (activeItem.references?.outgoing?.length ?? 0) + (activeItem.references?.incoming?.length ?? 0)

        const actions: HeaderAction[] = [
          {
            label: "属性",
            icon: <PencilIcon />,
            onSelect: () =>
              setItemDialog({
                open: true,
                mode: "edit",
                category: activeItem.category,
                editingItem: activeItem,
              }),
          },
          {
            label: "关联",
            icon: <Link2Icon />,
            onSelect: () => setLinkDialogOpen(true),
          },
          {
            label: "删除画布",
            icon: <Trash2Icon />,
            destructive: true,
            onSelect: () => void handleDeleteItem(activeItem),
          },
        ]

        return {
          title: activeItem.title,
          breadcrumbs: [
            { label: "蓝图", to: "/mirror" },
            { label: "画布", to: "/mirror/canvas" },
            ...trailCrumbs,
          ],
          toolbar: (
            <Toolbar
              end={
                <Inline gap="xs">
                  <Tabs
                    value={effectiveFlowTab}
                    onValueChange={(v) => setFlowViewTab(v as "canvas" | "spec" | "links" | "notes")}
                  >
                    <TabsList>
                      <TabsTrigger value="canvas">自由画布</TabsTrigger>
                      <TabsTrigger value="spec">JSON Spec</TabsTrigger>
                      <TabsTrigger value="links">关联清单 ({linkCount})</TabsTrigger>
                      {activeAtlasHasNotes ? <TabsTrigger value="notes">补充说明</TabsTrigger> : null}
                    </TabsList>
                  </Tabs>
                  {usedBy.length > 0 ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`被引用（${usedBy.length}）`}
                          title={`被 ${usedBy.length} 个上游画布引用或嵌套`}
                        >
                          <LayersIcon />
                          <span className="text-xs">被引用</span>
                          <span className="text-xs tabular-nums text-muted-foreground">{usedBy.length}</span>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-auto max-w-md">
                        <DropdownMenuLabel>上游引用 / 嵌套位置（{usedBy.length}）</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        {usedBy.map((u) => (
                          <DropdownMenuItem
                            key={u.link_id}
                            onSelect={() =>
                              navigate(
                                u.node_id
                                  ? `/mirror/item/${u.source_item_id}?node=${encodeURIComponent(u.node_id)}`
                                  : `/mirror/item/${u.source_item_id}`,
                              )
                            }
                          >
                            <ArrowUpRightIcon />
                            <span className="truncate">{u.source_title}</span>
                            <Badge variant="outline" className="ml-auto text-[10px]">
                              {u.relation === "nests_module" ? "嵌套" : "引用"}
                            </Badge>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </Inline>
              }
            >
              <Badge variant={activeItem.status === "verified" ? "secondary" : "outline"} className="llmwiki-mirror-header-meta">
                {mirrorStatusLabel(activeItem.status)}
              </Badge>
              <Badge variant="outline" className="llmwiki-mirror-header-meta">
                {activeItem.folder_path || "顶层入口"}
              </Badge>
              {activeItem.verified_at ? (
                <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
                  核实于 {activeItem.verified_at}
                </span>
              ) : null}
            </Toolbar>
          ),
          actions,
        }
      }

      if (isMirrorAtlasCategory(activeItem.category)) {
        const isArch = activeItem.category === "architecture"
        const ancestors = (activeItem.breadcrumbs ?? []).filter((b) => b.id !== activeItem.id)
        const childFlows = activeItem.child_flows ?? []
        const linkCount = (activeItem.references?.outgoing?.length ?? 0) + (activeItem.references?.incoming?.length ?? 0)
        const childLabel = isArch ? "局部子架构" : "下级子流程"

        const actions: HeaderAction[] = [
          {
            label: "属性",
            icon: <PencilIcon />,
            onSelect: () =>
              setItemDialog({
                open: true,
                mode: "edit",
                category: activeItem.category,
                editingItem: activeItem,
              }),
          },
          {
            label: "关联",
            icon: <Link2Icon />,
            onSelect: () => setLinkDialogOpen(true),
          },
          {
            label: isArch ? "删除架构图" : "删除流程",
            icon: <Trash2Icon />,
            destructive: true,
            onSelect: () => void handleDeleteItem(activeItem),
          },
        ]

        return {
          title: activeItem.title,
          breadcrumbs: [
            { label: "蓝图", to: "/mirror" },
            { label: isArch ? "架构" : "流程", to: `/mirror/${activeItem.category}` },
            ...ancestors.map((b) => ({ label: b.title, to: `/mirror/item/${b.id}` })),
          ],
          toolbar: (
            <Toolbar
              end={
                <Inline gap="xs">
                  <Tabs
                    value={effectiveFlowTab}
                    onValueChange={(v) => setFlowViewTab(v as "canvas" | "spec" | "links" | "notes")}
                  >
                    <TabsList>
                      <TabsTrigger value="canvas">{isArch ? "架构画布" : "交互图谱"}</TabsTrigger>
                      <TabsTrigger value="spec">Spec 编辑</TabsTrigger>
                      <TabsTrigger value="links">关联清单 ({linkCount})</TabsTrigger>
                      {activeAtlasHasNotes ? <TabsTrigger value="notes">补充说明</TabsTrigger> : null}
                    </TabsList>
                  </Tabs>
                  {childFlows.length > 0 ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`${childLabel}（${childFlows.length}）`}
                          title={`${childLabel}（${childFlows.length}）`}
                        >
                          <GitForkIcon />
                          <span className="text-xs tabular-nums text-muted-foreground">{childFlows.length}</span>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-auto max-w-md">
                        <DropdownMenuLabel>{childLabel}（{childFlows.length}）</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        {childFlows.map((cf) => (
                          <DropdownMenuItem key={cf.id} onSelect={() => navigate(`/mirror/item/${cf.id}`)}>
                            <CornerDownRightIcon />
                            <span className="truncate">{cf.title}</span>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </Inline>
              }
            >
              <Badge variant={activeItem.status === "verified" ? "secondary" : "outline"} className="llmwiki-mirror-header-meta">
                {mirrorStatusLabel(activeItem.status)}
              </Badge>
              {activeItem.verified_at ? (
                <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
                  核实于 {activeItem.verified_at}
                </span>
              ) : null}
            </Toolbar>
          ),
          actions,
        }
      }

      const catMeta = getMirrorCategoryUi(activeItem.category)
      const actions: HeaderAction[] = [
        {
          label: "编辑",
          icon: <PencilIcon />,
          onSelect: () =>
            setItemDialog({
              open: true,
              mode: "edit",
              category: activeItem.category,
              editingItem: activeItem,
            }),
        },
        {
          label: "关联",
          icon: <Link2Icon />,
          onSelect: () => setLinkDialogOpen(true),
        },
        {
          label: "删除条目",
          icon: <Trash2Icon />,
          destructive: true,
          onSelect: () => void handleDeleteItem(activeItem),
        },
      ]

      return {
        title: activeItem.title,
        breadcrumbs: [
          { label: "蓝图", to: "/mirror" },
          { label: catMeta.label, to: `/mirror/${activeItem.category}` },
        ],
        toolbar: (
          <Toolbar>
            <Badge variant={activeItem.status === "verified" ? "secondary" : "outline"} className="llmwiki-mirror-header-meta">
              {mirrorStatusLabel(activeItem.status)}
            </Badge>
            {activeItem.subtitle ? (
              <span className="truncate text-xs text-muted-foreground">{activeItem.subtitle}</span>
            ) : null}
            {activeItem.verified_at ? (
              <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
                核实于 {activeItem.verified_at}
              </span>
            ) : null}
          </Toolbar>
        ),
        actions,
      }
    }

    if (activeCategory) {
      const catMeta = getMirrorCategoryUi(activeCategory)
      const CatIcon = catMeta.icon
      return {
        title: catMeta.label,
        icon: <CatIcon className={catMeta.toneClass} aria-hidden="true" />,
        breadcrumbs: [{ label: "蓝图", to: "/mirror" }],
      }
    }

    return {
      title: "蓝图总览",
      icon: <SparklesIcon className="llmwiki-tone-violet" aria-hidden="true" />,
    }
  })()

  return (
    <>
      <Split
        sideLabel="蓝图目录树"
        sideWidth="lg"
        collapseBelow={900}
        collapsible
        mainScroll={false}
        storageKey="llmwiki:mirror:split"
        sideTitle={(
          <>
            <SparklesIcon className="llmwiki-tone-violet" aria-hidden="true" />
            <span className="truncate">蓝图</span>
          </>
        )}
        sideActions={(
          <>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              onClick={() => setSearchOpen(true)}
              aria-label="搜索蓝图"
              title="搜索蓝图 (Cmd+K)"
            >
              <SearchIcon />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              onClick={() => {
                setFolderDialogCategory(activeCategory ?? "canvas")
                setFolderDialogOpen(true)
              }}
              aria-label="新建分组 / 子目录"
              title="新建分组 / 子目录"
            >
              <FolderPlusIcon />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              onClick={() => {
                if (activeCategory === "canvas") {
                  setCanvasImportDialogOpen(true)
                } else {
                  setImportTargetCategory(activeCategory === "architecture" ? "architecture" : "flows")
                  setImportDialogOpen(true)
                }
              }}
              aria-label={activeCategory === "canvas" ? "导入画布 JSON" : "导入 Flow Atlas"}
              title={activeCategory === "canvas" ? "导入画布 JSON" : "导入 flow-spec.json"}
            >
              <UploadIcon />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              onClick={() =>
                setItemDialog({
                  open: true,
                  mode: "create",
                  category: activeCategory ?? "canvas",
                })
              }
              aria-label="新建条目"
              title="新建条目"
            >
              <PlusIcon />
            </Button>
          </>
        )}
        side={treeQuery.isLoading ? <RowsSkeleton rows={9} /> : renderLeftTree()}
      >
        <Page
          title={headerProps.title}
          icon={headerProps.icon}
          breadcrumbs={headerProps.breadcrumbs}
          toolbar={headerProps.toolbar}
          actions={headerProps.actions}
          leading={<SplitSideTrigger />}
          layout="fill"
        >
          {isAtlasCanvasActive ? (
            renderItemDetail()
          ) : (
            <ScrollRegion name="main">
              <Body width="full" align="start">
                {activeItemId
                  ? renderItemDetail()
                  : activeCategory
                    ? renderCategoryView(activeCategory)
                    : renderOverview()}
              </Body>
            </ScrollRegion>
          )}
        </Page>
      </Split>

      {itemDialog.open ? (
        <MirrorItemFormDialog
          key={`${itemDialog.mode}:${itemDialog.editingItem?.id ?? itemDialog.category}`}
          open={itemDialog.open}
          onOpenChange={(open) => setItemDialog((prev) => ({ ...prev, open }))}
          mode={itemDialog.mode}
          initialCategory={itemDialog.category}
          initialFolder={itemDialog.folder ?? ""}
          editingItem={itemDialog.editingItem ?? null}
          allFolders={allFolders}
          enforceFolders={enforceMirrorFolders}
          allArchitectures={allArchitectures}
          allFlows={allFlows}
          onSaved={async (saved) => {
            await invalidateMirror()
            navigate(`/mirror/item/${saved.id}`)
          }}
          onSwitchToImport={(target) => {
            setImportTargetCategory(target)
            setImportDialogOpen(true)
          }}
          onSwitchToCanvasImport={() => setCanvasImportDialogOpen(true)}
          onRequestCreateFolder={(cat) => {
            setFolderDialogCategory(cat)
            setFolderDialogOpen(true)
          }}
        />
      ) : null}

      <MirrorFolderDialog
        open={folderDialogOpen}
        onOpenChange={setFolderDialogOpen}
        initialCategory={folderDialogCategory || activeCategory || "canvas"}
        enforceFolders={enforceMirrorFolders}
        onCreated={() => void invalidateMirror()}
      />

      <MirrorImportFlowDialog
        open={importDialogOpen}
        onOpenChange={setImportDialogOpen}
        initialTargetCategory={importTargetCategory}
        allFolders={allFolders}
        enforceFolders={enforceMirrorFolders}
        allArchitectures={allArchitectures}
        allFlows={allFlows}
        onImported={async (flowId) => {
          await invalidateMirror()
          navigate(`/mirror/item/${flowId}`)
        }}
      />

      <MirrorImportCanvasDialog
        open={canvasImportDialogOpen}
        onOpenChange={setCanvasImportDialogOpen}
        allFolders={allFolders}
        onImported={async (firstItemId) => {
          await invalidateMirror()
          if (firstItemId) navigate(`/mirror/item/${firstItemId}`)
        }}
      />

      {activeItemId ? (
        <MirrorLinkDialog
          open={linkDialogOpen}
          onOpenChange={setLinkDialogOpen}
          sourceItemId={activeItemId}
          allItems={allItems}
          onLinked={() => void invalidateMirror()}
        />
      ) : null}

      <MirrorSearchDialog
        open={searchOpen}
        onOpenChange={setSearchOpen}
        onSelectItem={(itemId) => navigate(`/mirror/item/${itemId}`)}
      />
    </>
  )
}
