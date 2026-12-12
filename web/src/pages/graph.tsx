import * as React from "react"
import { useSearchParams } from "react-router"
import { useQuery } from "@tanstack/react-query"
import {
  CrosshairIcon,
  ExternalLinkIcon,
  InfoIcon,
  NetworkIcon,
  RotateCcwIcon,
  ScanIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react"
import { AppLink } from "@/components/blocks/router"
import { Inline, NavItem, NavList, Page, Properties, Split, SplitSideTrigger, Stack, Toolbar } from "@/components/blocks/surfaces"
import { StatusBadge } from "@/components/blocks/status-badge"
import { EmptyState, ErrorState } from "@/components/blocks/state-boundary"
import { Num } from "@/components/blocks/format"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useAuth } from "@/context/auth-context"
import { statusEntry } from "@/lib/vocab"
import { getKnowledgeGraph } from "@/lib/api"
import type { GraphNode } from "@/types"
import { KnowledgeGraphCanvas, type KnowledgeGraphCanvasHandle } from "@/components/graph/knowledge-graph-canvas"
import {
  buildAdjacency,
  filterGraphNodes,
  folderColorIndex,
  getNeighborhood,
  listTopFolders,
  nodeDomainOf,
  nodeTargetRoute,
  topLevelFolderOf,
  type GraphColorMode,
} from "@/components/graph/graph-model"

const WIKI_TYPE_LEGEND: ReadonlyArray<{ type: string; label: string }> = [
  { type: "concept", label: "概念" },
  { type: "entity", label: "实体" },
  { type: "experience", label: "经验" },
  { type: "ledger", label: "台账" },
  { type: "synthesis", label: "综合" },
  { type: "comparison", label: "对比" },
  { type: "query", label: "问题" },
  { type: "page", label: "页面" },
]

function nodeDotClass(node: GraphNode): string {
  const domain = nodeDomainOf(node)
  if (domain === "mirror") return "graph-node-type graph-node-type--mirror"
  if (domain === "archive") return "graph-node-type graph-node-type--archive"
  const known = new Set(["concept", "entity", "experience", "ledger", "synthesis", "comparison", "query", "page"])
  const t = known.has(node.type) ? node.type : "concept"
  return `graph-node-type graph-node-type--${t}`
}

interface NodeBrowserListProps {
  nodes: GraphNode[]
  filtered: GraphNode[]
  totalNodes: number
  selectedId: string | null
  onSelect: (nodeId: string) => void
}

function NodeBrowserList({ nodes, filtered, totalNodes, selectedId, onSelect }: NodeBrowserListProps) {
  return (
    <Stack gap="sm">
      {filtered.length === 0 ? (
        <EmptyState title="没有匹配节点" description={nodes.length === 0 ? "暂无可视化节点" : "换一个标题、目录或筛选条件"} />
      ) : (
        <NavList label="图谱节点">
          {filtered.map((node) => {
            const label = node.title || node.id
            const domain = nodeDomainOf(node)
            const typeLabel =
              domain === "mirror"
                ? `蓝图·${node.type}`
                : domain === "archive"
                  ? `档案·${node.type}`
                  : statusEntry(node.type).label
            return (
              <NavItem
                key={node.id}
                active={selectedId === node.id}
                onSelect={() => onSelect(node.id)}
                icon={
                  <span
                    className={nodeDotClass(node)}
                    title={`类型：${typeLabel}`}
                    aria-label={`类型：${typeLabel}`}
                  />
                }
                trailing={<Num value={node.link_count} />}
              >
                <span className="truncate" title={label}>{label}</span>
              </NavItem>
            )
          })}
        </NavList>
      )}
      <span className="pb-3 text-xs text-muted-foreground">当前视图共 <Num value={totalNodes} /> 个节点</span>
    </Stack>
  )
}

export function GraphPage() {
  const { activeSpace, activeSpaceId } = useAuth()
  const [searchParams] = useSearchParams()
  const initialOrphans = searchParams.get("orphans") === "1" || searchParams.get("orphans") === "true"

  const [limit, setLimit] = React.useState("100")
  const [query, setQuery] = React.useState("")
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [focused, setFocused] = React.useState(false)
  const [hops, setHops] = React.useState<1 | 2 | 3>(1)
  const [colorMode, setColorMode] = React.useState<GraphColorMode>("type")
  const [includeMirror, setIncludeMirror] = React.useState(false)
  const [includeArchives, setIncludeArchives] = React.useState(false)
  const [orphansOnly, setOrphansOnly] = React.useState(initialOrphans)
  const [highlightOrphans, setHighlightOrphans] = React.useState(initialOrphans)
  const [folderFilter, setFolderFilter] = React.useState("all")
  const [detailOpen, setDetailOpen] = React.useState(false)
  const canvasRef = React.useRef<KnowledgeGraphCanvasHandle>(null)

  const includeDomains = React.useMemo<Array<"wiki" | "mirror" | "archives">>(() => {
    const out: Array<"wiki" | "mirror" | "archives"> = ["wiki"]
    if (includeMirror) out.push("mirror")
    if (includeArchives) out.push("archives")
    return out
  }, [includeMirror, includeArchives])

  const graph = useQuery({
    queryKey: ["knowledge-graph", activeSpaceId, limit, includeDomains.join(","), orphansOnly],
    queryFn: () =>
      getKnowledgeGraph({
        limit: Number.parseInt(limit, 10),
        includeDomains,
        orphansOnly,
      }),
  })

  const rawNodes = React.useMemo(() => graph.data?.nodes ?? [], [graph.data?.nodes])
  const rawEdges = React.useMemo(() => graph.data?.edges ?? [], [graph.data?.edges])

  const topFolders = React.useMemo(() => listTopFolders(rawNodes), [rawNodes])
  const effectiveFolderFilter =
    folderFilter !== "all" && topFolders.some((f) => f.folder === folderFilter) ? folderFilter : "all"

  const nodes = React.useMemo(() => {
    if (effectiveFolderFilter === "all") return rawNodes
    return rawNodes.filter((n) => topLevelFolderOf(n) === effectiveFolderFilter)
  }, [rawNodes, effectiveFolderFilter])

  const nodeIdSet = React.useMemo(() => new Set(nodes.map((n) => n.id)), [nodes])
  const edges = React.useMemo(
    () => (effectiveFolderFilter === "all" ? rawEdges : rawEdges.filter((e) => nodeIdSet.has(e.source) && nodeIdSet.has(e.target))),
    [rawEdges, effectiveFolderFilter, nodeIdSet],
  )

  const orphanCount = React.useMemo(() => nodes.filter((n) => n.link_count === 0).length, [nodes])
  const filteredNodes = React.useMemo(() => filterGraphNodes(nodes, query), [nodes, query])
  const matchedIds = React.useMemo(() => {
    if (query.trim() === "") return null
    return new Set(filteredNodes.map((n) => n.id))
  }, [query, filteredNodes])

  const adjacency = React.useMemo(() => buildAdjacency(nodes, edges), [nodes, edges])
  const selected = nodes.find((node) => node.id === selectedId)
  const activeSelectedId = selectedId !== null && nodeIdSet.has(selectedId) ? selectedId : null
  const neighborhood = React.useMemo(
    () => getNeighborhood(adjacency, activeSelectedId, hops),
    [adjacency, activeSelectedId, hops],
  )

  const selectFromBrowser = (nodeId: string) => {
    setSelectedId(nodeId)
    canvasRef.current?.centerOn(nodeId)
  }

  const toggleDomainMirror = () => {
    const next = !includeMirror
    setIncludeMirror(next)
    if (next && colorMode !== "domain") setColorMode("domain")
  }

  const toggleDomainArchives = () => {
    const next = !includeArchives
    setIncludeArchives(next)
    if (next && colorMode !== "domain") setColorMode("domain")
  }

  const browserFilters = (
    <Stack gap="sm">
      <Input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="搜索节点并高亮…"
        aria-label="搜索图谱节点"
      />

      {/* Domain & orphan filters grouped by role */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5">
          <span className="w-8 shrink-0 text-[11px] font-medium text-muted-foreground">范围</span>
          <div className="graph-filter-chips" role="group" aria-label="图谱域筛选">
            <button
              type="button"
              className="graph-filter-chip is-active"
              disabled
              title="Wiki 知识页面（默认包含）"
            >
              Wiki
            </button>
            {activeSpace?.mirror_enabled !== false ? (
              <button
                type="button"
                className={`graph-filter-chip ${includeMirror ? "is-active" : ""}`}
                aria-pressed={includeMirror}
                onClick={toggleDomainMirror}
                title="联合展示蓝图资产与跨页关联"
              >
                蓝图
              </button>
            ) : null}
            <button
              type="button"
              className={`graph-filter-chip ${includeArchives ? "is-active" : ""}`}
              aria-pressed={includeArchives}
              onClick={toggleDomainArchives}
              title="联合展示档案文件与来源映射"
            >
              档案
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="w-8 shrink-0 text-[11px] font-medium text-muted-foreground">孤立</span>
          <div className="graph-filter-chips" role="group" aria-label="孤立节点筛选">
            <button
              type="button"
              className={`graph-filter-chip ${highlightOrphans ? "is-active" : ""}`}
              aria-pressed={highlightOrphans}
              onClick={() => setHighlightOrphans((v) => !v)}
              title="在画布中突出圈出无任何连线的孤立节点"
            >
              高亮 ({orphanCount})
            </button>
            <button
              type="button"
              className={`graph-filter-chip ${orphansOnly ? "is-active" : ""}`}
              aria-pressed={orphansOnly}
              onClick={() => {
                const next = !orphansOnly
                setOrphansOnly(next)
                setHighlightOrphans(next)
                setSelectedId(null)
                setFocused(false)
              }}
              title="仅从服务端查询无连线的孤立节点"
            >
              仅看孤立
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="w-8 shrink-0 text-[11px] font-medium text-muted-foreground">着色</span>
          <div className="llmwiki-diff-mode-group" role="group" aria-label="着色视角">
            {(
              [
                { key: "type", label: "类型" },
                { key: "folder", label: "目录" },
                { key: "domain", label: "三域" },
              ] as const
            ).map((mode) => (
              <button
                key={mode.key}
                type="button"
                className="llmwiki-diff-mode-btn"
                data-active={colorMode === mode.key ? "true" : "false"}
                aria-pressed={colorMode === mode.key}
                onClick={() => setColorMode(mode.key)}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <Toolbar end={<span className="text-xs text-muted-foreground"><Num value={filteredNodes.length} /></span>}>
        <Inline gap="xs">
          <Select
            value={effectiveFolderFilter}
            onValueChange={(value) => {
              setFolderFilter(value)
              setSelectedId(null)
              setFocused(false)
            }}
          >
            <SelectTrigger size="sm" aria-label="按顶级目录筛选"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部目录</SelectItem>
              {topFolders.map((item) => (
                <SelectItem key={item.folder} value={item.folder}>
                  {item.folder} ({item.count})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={limit}
            onValueChange={(value) => {
              setLimit(value)
              setSelectedId(null)
              setFocused(false)
            }}
          >
            <SelectTrigger size="sm" aria-label="节点上限"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="50">50 节点</SelectItem>
              <SelectItem value="100">100 节点</SelectItem>
              <SelectItem value="200">200 节点</SelectItem>
              <SelectItem value="500">500 节点</SelectItem>
            </SelectContent>
          </Select>
        </Inline>
      </Toolbar>
    </Stack>
  )

  const browserList = (
    <NodeBrowserList
      nodes={nodes}
      filtered={filteredNodes}
      totalNodes={graph.data?.total_nodes ?? nodes.length}
      selectedId={selectedId}
      onSelect={selectFromBrowser}
    />
  )

  const selectedRoute = selected ? nodeTargetRoute(selected) : "/wiki"
  const selectedDomain = selected ? nodeDomainOf(selected) : "wiki"

  const detailDialog = (
    <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{selected?.title || selected?.id || "节点详情"}</DialogTitle>
          <DialogDescription>节点拓扑与路径信息</DialogDescription>
        </DialogHeader>
        {selected ? (
          <Stack gap="md">
            <Properties
              columns={1}
              items={[
                { label: "所属域", value: selectedDomain === "mirror" ? "蓝图" : selectedDomain === "archive" ? "档案" : "Wiki" },
                { label: "类型", value: <StatusBadge status={selected.type} /> },
                { label: "总连接度", value: <Num value={selected.link_count} /> },
                ...(selected.in_degree !== undefined && selected.out_degree !== undefined
                  ? [{ label: "入度 / 出度", value: `${selected.in_degree} 入 · ${selected.out_degree} 出` }]
                  : []),
                { label: `${hops} 跳关联`, value: <Num value={Math.max(0, neighborhood.size - 1)} /> },
                ...(selected.folder_path ? [{ label: "目录", value: selected.folder_path, mono: true }] : []),
                { label: "标识", value: selected.id, mono: true, wide: true },
              ]}
            />
            <Inline>
              <AppLink to={selectedRoute} className="inline-flex min-h-6 items-center text-sm text-brand underline underline-offset-2">
                {selectedDomain === "mirror" ? "打开蓝图条目" : selectedDomain === "archive" ? "打开档案文件" : "打开 Wiki 页面"}
              </AppLink>
            </Inline>
          </Stack>
        ) : null}
      </DialogContent>
    </Dialog>
  )

  let stage: React.ReactNode
  if (graph.isLoading) {
    stage = <div className="graph-state" role="status"><Inline><Spinner /><span className="text-sm text-muted-foreground">正在加载知识星图…</span></Inline></div>
  } else if (graph.isError) {
    stage = <div className="graph-state"><ErrorState error={graph.error} onRetry={() => void graph.refetch()} /></div>
  } else if (nodes.length === 0) {
    stage = (
      <div className="graph-state">
        <EmptyState
          title={orphansOnly ? "太棒了，当前空间没有孤立节点" : "暂无图谱数据"}
          description={orphansOnly ? "所有节点均已建立引用连接，可关闭「仅看孤立」查看完整知识星图。" : "写入知识页面并建立引用后，这里会形成知识星图"}
          action={
            orphansOnly ? (
              <Button size="sm" variant="outline" onClick={() => { setOrphansOnly(false); setHighlightOrphans(false) }}>
                返回完整星图
              </Button>
            ) : undefined
          }
        />
      </div>
    )
  } else {
    stage = (
      <div className="graph-stage">
        <KnowledgeGraphCanvas
          ref={canvasRef}
          nodes={nodes}
          edges={edges}
          selectedId={activeSelectedId}
          neighborhood={neighborhood}
          focused={focused && selected !== undefined}
          colorMode={colorMode}
          hops={hops}
          matchedIds={matchedIds}
          highlightOrphans={highlightOrphans}
          onSelect={setSelectedId}
        />
        <div className="graph-summary">
          <span aria-live="polite">
            {focused && selected
              ? <><Num value={neighborhood.size} /> 个节点（{hops} 跳）</>
              : <><Num value={nodes.length} /> / <Num value={graph.data?.total_nodes ?? nodes.length} /> 节点 · <Num value={edges.length} /> 边</>}
          </span>
          {orphanCount > 0 ? (
            <>
              <span className="graph-summary-divider" />
              <span>孤立 <Num value={orphanCount} /></span>
            </>
          ) : null}
          {matchedIds ? (
            <>
              <span className="graph-summary-divider" />
              <span>匹配 <Num value={matchedIds.size} /></span>
            </>
          ) : null}
          {graph.data?.truncated && !(focused && selected) ? <span title="按关联数加载排名靠前的节点">已截断</span> : null}
        </div>
        {selected ? (
          <div className="graph-selection-actions">
            <div className="graph-hop-group" role="group" aria-label="邻域跳数">
              {([1, 2, 3] as const).map((h) => (
                <button
                  key={h}
                  type="button"
                  className={`graph-hop-btn ${hops === h ? "is-active" : ""}`}
                  aria-pressed={hops === h}
                  onClick={() => setHops(h)}
                >
                  {h}跳
                </button>
              ))}
            </div>
            <Button variant="ghost" size="sm" onClick={() => setFocused((value) => !value)}>
              {focused ? <ScanIcon /> : <CrosshairIcon />}
              {focused ? "返回全局" : "聚焦子图"}
            </Button>
            <Button asChild variant="ghost" size="sm">
              <AppLink to={selectedRoute}><ExternalLinkIcon />打开</AppLink>
            </Button>
          </div>
        ) : null}
        <div className="graph-legend" aria-label="节点图例">
          {colorMode === "domain" ? (
            <>
              <span className="graph-legend-item"><span className="graph-legend-dot graph-legend-dot--domain-wiki" />Wiki（圆形）</span>
              <span className="graph-legend-item"><span className="graph-legend-dot graph-legend-shape--mirror" />蓝图（菱形）</span>
              <span className="graph-legend-item"><span className="graph-legend-dot graph-legend-shape--archive" />档案（方形）</span>
            </>
          ) : colorMode === "folder" ? (
            topFolders.length > 0 ? (
              topFolders.slice(0, 8).map((item) => (
                <span key={item.folder} className="graph-legend-item">
                  <span className={`graph-legend-dot graph-legend-dot--folder-${folderColorIndex(item.folder, 8)}`} />
                  {item.folder}
                </span>
              ))
            ) : (
              <span className="graph-legend-item">根目录节点</span>
            )
          ) : (
            <>
              {WIKI_TYPE_LEGEND.map((item) => (
                <span key={item.type} className="graph-legend-item">
                  <span className={`graph-legend-dot graph-legend-dot--${item.type}`} />
                  {item.label}
                </span>
              ))}
              {includeMirror ? (
                <span className="graph-legend-item"><span className="graph-legend-dot graph-legend-shape--mirror" />蓝图</span>
              ) : null}
              {includeArchives ? (
                <span className="graph-legend-item"><span className="graph-legend-dot graph-legend-shape--archive" />档案</span>
              ) : null}
            </>
          )}
        </div>
        <div className="graph-controls" aria-label="图谱视图控制">
          <Button variant="ghost" size="icon-lg" onClick={() => canvasRef.current?.zoomIn()} aria-label="放大图谱" title="放大">
            <ZoomInIcon />
          </Button>
          <Button variant="ghost" size="icon-lg" onClick={() => canvasRef.current?.zoomOut()} aria-label="缩小图谱" title="缩小">
            <ZoomOutIcon />
          </Button>
          <Button variant="ghost" size="icon-lg" onClick={() => canvasRef.current?.reset()} aria-label="重居中图谱" title="重居中">
            <CrosshairIcon />
          </Button>
        </div>
      </div>
    )
  }

  return (
    <Split
      sideLabel="图谱节点"
      sideWidth="md"
      collapseBelow={900}
      collapsible
      mainScroll={false}
      sideTitle={(
        <>
          <NetworkIcon className="llmwiki-tone-violet" aria-hidden="true" />
          <span className="truncate">图谱节点</span>
        </>
      )}
      sideSubheader={browserFilters}
      side={browserList}
    >
      <Page
        title="知识图谱"
        icon={<NetworkIcon className="llmwiki-tone-violet" aria-hidden="true" />}
        layout="fill"
        leading={<SplitSideTrigger />}
        actions={[
          { label: "刷新", icon: <RotateCcwIcon />, iconOnly: true, onSelect: () => void graph.refetch() },
          ...(selected ? [{ label: "节点详情", icon: <InfoIcon />, iconOnly: true, onSelect: () => setDetailOpen(true) }] : []),
        ]}
      >
        {stage}
        {detailDialog}
      </Page>
    </Split>
  )
}
