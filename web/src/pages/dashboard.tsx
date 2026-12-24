import * as React from "react"
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ActivityIcon,
  AlertCircleIcon,
  ArchiveIcon,
  ArrowRightIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  FolderArchiveIcon,
  HeartPulseIcon,
  HistoryIcon,
  LayersIcon,
  ListChecksIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SparklesIcon,
} from "lucide-react"
import { useConfirm } from "@/components/blocks/confirm"
import { Num, Time, formatBytes } from "@/components/blocks/format"
import { notify } from "@/components/blocks/notify"
import { AppLink, useAppNavigate } from "@/components/blocks/router"
import { RowLink } from "@/components/blocks/row-link"
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { StatusBadge } from "@/components/blocks/status-badge"
import { Grid, Inline, Page, Panel, Rows, Stack, Toolbar } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useApp } from "@/context/app-context"
import { useAuth } from "@/context/auth-context"
import { archiveDocument, getDashboard, patchDocumentContent } from "@/lib/api"
import {
  buildDashboardAttentionItems,
  buildHealthIndicators,
  buildHeatmapWeeks,
  dashboardChangeTitle,
  dashboardFolderLabel,
  dashboardJobTitle,
  dashboardPageTitle,
  dashboardSpaceAlerts,
  dashboardSpaceRecentLabel,
  formatActivityDateLabel,
  nonZeroPageTypes,
  resolveDashboardFolderNames,
  resolveDashboardItemSpaceId,
  resolveDashboardSpaces,
  resolveDefaultOpsTab,
  resolveOpsTabAction,
  toggleDashboardSpaceSelection,
  type DashboardOpsTab,
  type HeatmapCell,
} from "@/lib/dashboard"
import { WikiFileIcon } from "@/lib/file-icons"
import { openGlobalSearch } from "@/lib/shortcuts"
import { withSpaceQuery } from "@/lib/space-route"
import { statusEntry } from "@/lib/vocab"
import "@/styles/dashboard-spaces.css"
import type {
  DashboardDailyPoint,
  DashboardHeatmapPoint,
  DashboardPageItem,
  DashboardSpaceOverview,
} from "@/types"

const WINDOW_OPTIONS = [
  { value: 7, label: "近 7 天" },
  { value: 30, label: "近 30 天" },
  { value: 90, label: "近 90 天" },
] as const

const MIRROR_CAT_LABELS: Record<string, string> = {
  canvas: "画布",
  architecture: "架构",
  flows: "流程",
  entities: "实体",
  enums: "枚举",
  configs: "配置",
  data: "数据",
  interfaces: "接口",
}

function ActivitySparkBars({
  points,
  onSelectDate,
}: {
  points: DashboardDailyPoint[]
  onSelectDate: (date: string) => void
}) {
  const [hovered, setHovered] = React.useState<{ pt: DashboardDailyPoint; pctX: number } | null>(null)
  if (points.length === 0) return null
  const width = 320
  const height = 64
  const padX = 2
  const padY = 6
  const chartH = height - padY * 2
  const step = (width - padX * 2) / points.length
  const barW = Math.max(2, Math.min(14, step * 0.64))
  const maxTotal = Math.max(1, ...points.map((p) => p.created + p.updated))

  return (
    <div className="llmwiki-dash-activity llmwiki-dash-chart-wrap" onMouseLeave={() => setHovered(null)}>
      {hovered ? (
        <div
          className="llmwiki-dash-tooltip"
          style={{ left: `${Math.min(84, Math.max(16, hovered.pctX))}%` }}
          role="tooltip"
        >
          <strong>{hovered.pt.date}</strong>
          <span>新建 {hovered.pt.created} · 更新 {hovered.pt.updated} · 点击看时间线</span>
        </div>
      ) : null}
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="每日新建与更新柱图">
        <line x1={padX} y1={padY + chartH} x2={width - padX} y2={padY + chartH} stroke="currentColor" strokeOpacity={0.14} />
        {points.map((pt, idx) => {
          const total = pt.created + pt.updated
          const x = padX + idx * step + (step - barW) / 2
          const pctX = ((idx + 0.5) / points.length) * 100
          const totalH = total > 0 ? Math.max(3, (total / maxTotal) * chartH) : 2
          const createdH = total > 0 ? (pt.created / total) * totalH : 0
          const updatedH = Math.max(0, totalH - createdH)
          const updatedY = padY + chartH - totalH
          const createdY = padY + chartH - createdH
          return (
            <g
              key={pt.date}
              className="llmwiki-dash-bar-group"
              onMouseEnter={() => setHovered({ pt, pctX })}
              onClick={() => onSelectDate(pt.date)}
            >
              <rect x={padX + idx * step} y={0} width={step} height={height} fill="transparent" />
              {total === 0 ? (
                <rect
                  x={x}
                  y={padY + chartH - 2}
                  width={barW}
                  height={2}
                  rx={1}
                  fill="currentColor"
                  fillOpacity={0.14}
                />
              ) : (
                <>
                  {updatedH > 0 && (
                    <rect
                      x={x}
                      y={updatedY}
                      width={barW}
                      height={updatedH}
                      rx={1.5}
                      fill="var(--primary)"
                      fillOpacity={hovered?.pt.date === pt.date ? 0.58 : 0.35}
                    />
                  )}
                  {createdH > 0 && (
                    <rect
                      x={x}
                      y={createdY}
                      width={barW}
                      height={createdH}
                      rx={1.5}
                      fill="var(--primary)"
                      fillOpacity={hovered?.pt.date === pt.date ? 1 : 0.88}
                    />
                  )}
                </>
              )}
            </g>
          )
        })}
      </svg>
      <div className="llmwiki-dash-legend">
        <span>{formatActivityDateLabel(points[0]?.date ?? "")}</span>
        <span>深色：新建 · 浅色：更新（悬停详情 / 点击钻取）</span>
        <span>{formatActivityDateLabel(points[points.length - 1]?.date ?? "")}</span>
      </div>
    </div>
  )
}

function ContributionHeatmap90d({
  points,
  onSelectDate,
}: {
  points: DashboardHeatmapPoint[]
  onSelectDate: (date: string) => void
}) {
  const weeks = React.useMemo(() => buildHeatmapWeeks(points), [points])
  const [hovered, setHovered] = React.useState<{ cell: HeatmapCell; pctX: number } | null>(null)
  const totalActions = React.useMemo(() => points.reduce((sum, p) => sum + p.total, 0), [points])
  const activeDays = React.useMemo(() => points.filter((p) => p.total > 0).length, [points])

  if (weeks.length === 0) return null

  return (
    <div className="llmwiki-dash-heatmap-wrap" onMouseLeave={() => setHovered(null)}>
      {hovered ? (
        <div
          className="llmwiki-dash-tooltip"
          style={{ left: `${Math.min(82, Math.max(18, hovered.pctX))}%` }}
          role="tooltip"
        >
          <strong>{hovered.cell.date}</strong>
          <span>新建 {hovered.cell.created} · 更新 {hovered.cell.updated} · 共 {hovered.cell.total} 次</span>
        </div>
      ) : null}

      <div className="llmwiki-dash-heatmap-grid" role="grid" aria-label="近 90 天知识库活跃贡献热力图">
        {weeks.map((week, wIdx) => (
          <div key={wIdx} className="llmwiki-dash-heatmap-col" role="row">
            {week.map((cell, dIdx) =>
              cell ? (
                <button
                  key={cell.date}
                  type="button"
                  role="gridcell"
                  aria-label={`${cell.date}：新建 ${cell.created}，更新 ${cell.updated}`}
                  data-level={cell.level}
                  className="llmwiki-dash-heatmap-cell"
                  onMouseEnter={() => setHovered({ cell, pctX: ((wIdx + 0.5) / weeks.length) * 100 })}
                  onFocus={() => setHovered({ cell, pctX: ((wIdx + 0.5) / weeks.length) * 100 })}
                  onClick={() => onSelectDate(cell.date)}
                />
              ) : (
                <span key={`empty-${wIdx}-${dIdx}`} className="llmwiki-dash-heatmap-cell is-empty" aria-hidden="true" />
              ),
            )}
          </div>
        ))}
      </div>

      <div className="llmwiki-dash-heatmap-foot">
        <span>
          近 90 天活跃 <strong className="tabular-nums text-foreground">{activeDays}</strong> 天 · 共{" "}
          <strong className="tabular-nums text-foreground">{totalActions}</strong> 次写入/更新
        </span>
        <span className="llmwiki-dash-heatmap-scale" aria-hidden="true">
          <span>少</span>
          <span className="llmwiki-dash-heatmap-swatch" data-level="0" />
          <span className="llmwiki-dash-heatmap-swatch" data-level="1" />
          <span className="llmwiki-dash-heatmap-swatch" data-level="2" />
          <span className="llmwiki-dash-heatmap-swatch" data-level="3" />
          <span className="llmwiki-dash-heatmap-swatch" data-level="4" />
          <span>多</span>
        </span>
      </div>
    </div>
  )
}

function SpaceTagBadge({ show, spaceName }: { show: boolean; spaceName: string | undefined }) {
  if (!show || !spaceName) return null
  return (
    <Badge variant="outline" className="h-4 px-1.5 text-[10px] font-normal">
      {spaceName}
    </Badge>
  )
}

function PageListRows({
  pages,
  timeField,
  uiLanguage,
  folderNames,
  folderNamesBySpace,
  showSpaceBadge,
  scopedTo,
  emptyTitle,
  emptyDescription,
}: {
  pages: DashboardPageItem[]
  timeField: "created_at" | "updated_at"
  uiLanguage: string | undefined
  folderNames: Record<string, string>
  folderNamesBySpace: Record<string, Record<string, string>> | undefined
  showSpaceBadge: boolean
  scopedTo: (to: string, itemSpaceId?: string) => string
  emptyTitle: string
  emptyDescription: string
}) {
  if (pages.length === 0) {
    return (
      <EmptyState
        title={emptyTitle}
        description={emptyDescription}
        action={<Button variant="outline" size="sm" asChild><AppLink to={scopedTo("/chat")}>去对话创建</AppLink></Button>}
      />
    )
  }

  return (
    <Rows>
      {pages.map((page) => {
        const title = dashboardPageTitle(page)
        const resolvedFolderNames = resolveDashboardFolderNames(
          { folder_names: folderNames, ...(folderNamesBySpace ? { folder_names_by_space: folderNamesBySpace } : {}) },
          page.space_id,
        )
        const folderLabel = dashboardFolderLabel(page.folder_path, uiLanguage, resolvedFolderNames)
        const ts = timeField === "created_at" ? page.created_at || page.updated_at : page.updated_at || page.created_at
        return (
          <li key={`${page.space_id ?? ""}:${page.id}`} className="llmwiki-dash-row">
            <RowLink to={scopedTo(`/wiki/${page.id}`, page.space_id)} label={title} />
            <WikiFileIcon doc={{ filename: page.filename, relative_path: page.relative_path, page_type: page.page_type }} />
            <div className="llmwiki-dash-row-main">
              <span className="llmwiki-dash-row-title" title={title}>{title}</span>
              <div className="llmwiki-dash-row-sub">
                <SpaceTagBadge show={showSpaceBadge} spaceName={page.space_name} />
                <span>{folderLabel}</span>
                {page.page_type ? <StatusBadge status={page.page_type} /> : null}
                {page.page_status ? <StatusBadge status={page.page_status} /> : null}
              </div>
            </div>
            <div className="llmwiki-dash-row-meta">
              <Time value={ts} />
            </div>
          </li>
        )
      })}
    </Rows>
  )
}

function SpaceOverviewSection({
  spaces,
  selectedSpaceId,
  windowDays,
  isGlobalAdmin,
  onToggleSpace,
  onClearSelection,
}: {
  spaces: DashboardSpaceOverview[]
  selectedSpaceId: string | null
  windowDays: number
  isGlobalAdmin: boolean
  onToggleSpace: (spaceId: string) => void
  onClearSelection: () => void
}) {
  const stripRef = React.useRef<HTMLDivElement | null>(null)
  const [overflow, setOverflow] = React.useState<{ left: boolean; right: boolean }>({ left: false, right: false })

  React.useEffect(() => {
    const el = stripRef.current
    if (!el) return
    const update = () => {
      const left = el.scrollLeft > 4
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4
      setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
    }
    update()
    el.addEventListener("scroll", update, { passive: true })
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null
    ro?.observe(el)
    return () => {
      el.removeEventListener("scroll", update)
      ro?.disconnect()
    }
  }, [spaces.length])

  if (spaces.length === 0) return null

  const selectedSpace = selectedSpaceId ? spaces.find((s) => s.id === selectedSpaceId) : undefined

  return (
    <section className="llmwiki-dash-spaces" aria-label="知识空间总览">
      <div className="llmwiki-dash-spaces-head">
        <div className="llmwiki-dash-spaces-title">
          <LayersIcon aria-hidden="true" />
          <span>知识空间</span>
          <span className="llmwiki-dash-spaces-count">
            <Num value={spaces.length} unit="个空间" />
          </span>
          <span className="llmwiki-dash-scope-hint" data-active={selectedSpace ? "true" : "false"}>
            · {selectedSpace ? `已选：${selectedSpace.name}` : "全部空间汇总"}
          </span>
        </div>
        <div className="llmwiki-dash-spaces-actions">
          {selectedSpace ? (
            <Button variant="ghost" size="sm" onClick={onClearSelection}>
              查看全部
            </Button>
          ) : null}
          {isGlobalAdmin ? (
            <Button variant="ghost" size="sm" asChild>
              <AppLink to="/settings/spaces">管理空间</AppLink>
            </Button>
          ) : null}
        </div>
      </div>

      <div
        className="llmwiki-dash-space-strip"
        data-overflow-left={overflow.left ? "true" : "false"}
        data-overflow-right={overflow.right ? "true" : "false"}
      >
        <div ref={stripRef} className="llmwiki-dash-space-grid">
          {spaces.map((space) => {
            const isActive = selectedSpaceId !== null && space.id === selectedSpaceId
            const recentLabel = dashboardSpaceRecentLabel(space, windowDays)
            const alerts = dashboardSpaceAlerts(space)
            return (
              <button
                key={space.id}
                type="button"
                className="llmwiki-dash-space-card"
                data-space-id={space.id}
                data-active={isActive ? "true" : "false"}
                aria-pressed={isActive}
                title={[
                  space.name,
                  recentLabel,
                  space.description,
                  isActive ? "再次点击取消选中，查看全部空间" : "点击查看该空间统计",
                ]
                  .filter(Boolean)
                  .join(" · ")}
                onClick={() => onToggleSpace(space.id)}
              >
                <div className="llmwiki-dash-space-top">
                  <span className="llmwiki-dash-space-name">{space.name}</span>
                  <span className="llmwiki-dash-space-tags">
                    {isActive ? <span className="size-2 rounded-full bg-primary" aria-label="已选中空间" /> : null}
                    {space.kind === "shared" ? <Badge variant="secondary" className="h-4 px-1.5 text-[10.5px]">共享</Badge> : null}
                    {space.role === "r" ? <Badge variant="outline" className="h-4 px-1.5 text-[10.5px]">只读</Badge> : null}
                  </span>
                </div>

                <div className="llmwiki-dash-space-metrics">
                  <span><Num value={space.wiki_active} unit="页" /></span>
                  <span>·</span>
                  <span><Num value={space.archive_files} unit="档案" /></span>
                </div>

                <div className="llmwiki-dash-space-foot">
                  <span className="llmwiki-dash-space-recent">
                    {recentLabel || `近 ${windowDays} 天无变更`}
                  </span>
                  {alerts.length > 0 ? (
                    <span className="llmwiki-dash-space-alerts">
                      {alerts.map((alert) => (
                        <span key={alert.key} className="llmwiki-dash-space-alert" data-tone={alert.tone}>
                          {alert.label}
                        </span>
                      ))}
                    </span>
                  ) : null}
                </div>
              </button>
            )
          })}
        </div>
      </div>
    </section>
  )
}

export function DashboardPage() {
  const navigate = useAppNavigate()
  const { settings } = useApp()
  const { visibleSpaces, isGlobalAdmin } = useAuth()
  const [days, setDays] = React.useState<7 | 30 | 90>(7)
  const [selectedSpaceId, setSelectedSpaceId] = React.useState<string | null>(null)
  const [activityChart, setActivityChart] = React.useState<"heatmap" | "bars">("heatmap")
  const [pickedOpsTab, setPickedOpsTab] = React.useState<{ scopeKey: string; tab: DashboardOpsTab } | null>(null)

  const effectiveSelectedSpaceId = React.useMemo(() => {
    if (!selectedSpaceId) return null
    if (visibleSpaces.length > 0 && !visibleSpaces.some((s) => s.id === selectedSpaceId)) {
      return null
    }
    return selectedSpaceId
  }, [selectedSpaceId, visibleSpaces])

  const isAllSpacesMode = effectiveSelectedSpaceId === null
  const scopeKey = effectiveSelectedSpaceId ?? "__all__"
  const selectedSpace = React.useMemo(
    () => (effectiveSelectedSpaceId ? visibleSpaces.find((s) => s.id === effectiveSelectedSpaceId) : undefined),
    [effectiveSelectedSpaceId, visibleSpaces],
  )

  const dashboardQuery = useQuery({
    queryKey: ["dashboard", scopeKey, days],
    queryFn: () =>
      getDashboard({
        limit: 8,
        days,
        ...(effectiveSelectedSpaceId ? { spaceId: effectiveSelectedSpaceId } : { scope: "all" }),
      }),
    placeholderData: keepPreviousData,
  })
  const data = dashboardQuery.data
  const opsTab: DashboardOpsTab =
    pickedOpsTab && pickedOpsTab.scopeKey === scopeKey
      ? pickedOpsTab.tab
      : resolveDefaultOpsTab()
  const opsTabAction = resolveOpsTabAction(opsTab)

  const uiLanguage = settings?.ui_language
  const typeEntries = React.useMemo(() => nonZeroPageTypes(data?.page_types), [data?.page_types])
  const spaces = React.useMemo(
    () => resolveDashboardSpaces(data?.spaces, visibleSpaces),
    [data?.spaces, visibleSpaces],
  )
  const spaceRoleById = React.useMemo(
    () => new Map(spaces.map((s) => [s.id, s.role])),
    [spaces],
  )
  const queryClient = useQueryClient()
  const confirm = useConfirm()

  const verifyOverdueMut = useMutation({
    mutationFn: (page: DashboardPageItem) => {
      const today = new Date().toISOString().slice(0, 10)
      const targetSpaceId = resolveDashboardItemSpaceId(page.space_id, effectiveSelectedSpaceId)
      return patchDocumentContent(
        page.id,
        { frontmatter_merge: { last_verified: today } },
        targetSpaceId ? { spaceId: targetSpaceId } : undefined,
      )
    },
    onSuccess: async (updated, page) => {
      notify.success(
        updated.review_after
          ? `已确认仍有效，下次复审：${updated.review_after}`
          : "已确认仍有效，核验日期已更新",
      )
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
        queryClient.invalidateQueries({ queryKey: ["lint"] }),
        queryClient.invalidateQueries({ queryKey: ["wiki-tree"] }),
        queryClient.invalidateQueries({ queryKey: ["document", page.id] }),
      ])
    },
    onError: (err: Error) => notify.error(err, "确认复核失败"),
  })

  const archiveOverdueMut = useMutation({
    mutationFn: (page: DashboardPageItem) => {
      const targetSpaceId = resolveDashboardItemSpaceId(page.space_id, effectiveSelectedSpaceId)
      return archiveDocument(
        page.id,
        { reason: "复审逾期归档" },
        targetSpaceId ? { spaceId: targetSpaceId } : undefined,
      )
    },
    onSuccess: async (_updated, page) => {
      notify.success(`已归档「${dashboardPageTitle(page)}」`)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
        queryClient.invalidateQueries({ queryKey: ["lint"] }),
        queryClient.invalidateQueries({ queryKey: ["wiki-tree"] }),
        queryClient.invalidateQueries({ queryKey: ["document", page.id] }),
      ])
    },
    onError: (err: Error) => notify.error(err, "归档页面失败"),
  })

  const handleArchiveOverdue = React.useCallback(
    async (page: DashboardPageItem) => {
      const title = dashboardPageTitle(page)
      const ok = await confirm({
        title: `归档「${title}」？`,
        description: "归档后该页面将退出活跃检索与复审提醒，随时可在知识库中重新启用。",
        confirmLabel: "归档",
      })
      if (!ok) return
      archiveOverdueMut.mutate(page)
    },
    [confirm, archiveOverdueMut],
  )
  const showSpaceBadge = isAllSpacesMode && spaces.length > 1
  const healthIndicators = React.useMemo(() => buildHealthIndicators(data?.health), [data?.health])
  const attentionItems = React.useMemo(
    () => buildDashboardAttentionItems(data?.summary, data?.health),
    [data?.summary, data?.health],
  )
  const showMirrorCard = Boolean(data?.mirror_summary?.enabled || selectedSpace?.mirror_enabled)

  const wikiVerifiedPct = data && data.summary.wiki_active > 0
    ? Math.round((data.summary.wiki_validated / data.summary.wiki_active) * 100)
    : 0
  const mirrorVerifiedPct =
    data?.mirror_summary && data.mirror_summary.total_items > 0
      ? Math.round((data.mirror_summary.verified / data.mirror_summary.total_items) * 100)
      : 0
  const archiveSyncedCount = data
    ? Math.max(
        0,
        data.summary.archive_files -
          (data.health?.dirty_archive_count ?? 0) -
          (data.health?.untracked_archive_count ?? 0),
      )
    : 0
  const archiveSyncedPct =
    data && data.summary.archive_files > 0
      ? Math.round((archiveSyncedCount / data.summary.archive_files) * 100)
      : 0

  const scopedTo = React.useCallback(
    (to: string, itemSpaceId?: string) =>
      withSpaceQuery(to, resolveDashboardItemSpaceId(itemSpaceId, effectiveSelectedSpaceId)),
    [effectiveSelectedSpaceId],
  )

  const handleToggleSpace = React.useCallback((spaceId: string) => {
    setSelectedSpaceId((prev) => toggleDashboardSpaceSelection(prev, spaceId))
  }, [])

  const handleClearSpaceSelection = React.useCallback(() => {
    setSelectedSpaceId(null)
  }, [])

  const handleDrillDate = React.useCallback(
    (date: string) => {
      navigate(scopedTo(`/timeline?date=${encodeURIComponent(date)}`))
    },
    [navigate, scopedTo],
  )

  return (
    <Page
      title="看板"
      primary={
        <Button size="sm" asChild>
          <AppLink to={scopedTo("/chat")}>
            <MessageSquarePlusIcon />
            新建对话
          </AppLink>
        </Button>
      }
      inlineMax={3}
      actions={[
        {
          label: "搜索",
          icon: <SearchIcon />,
          onSelect: () => openGlobalSearch(),
        },
        {
          label: "前往知识库",
          icon: <BookOpenIcon />,
          onSelect: () => navigate(scopedTo("/wiki")),
        },
        {
          label: "刷新",
          icon: <RefreshCwIcon />,
          iconOnly: true,
          onSelect: () => void dashboardQuery.refetch(),
        },
      ]}
      toolbar={
        <Toolbar>
          <div className="llmwiki-diff-mode-group" role="group" aria-label="统计时间范围">
            {WINDOW_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={days === opt.value}
                data-active={days === opt.value ? "true" : "false"}
                onClick={() => setDays(opt.value)}
                className="llmwiki-diff-mode-btn"
              >
                {opt.label}
              </button>
            ))}
          </div>
          {data?.summary.last_updated ? (
            <span className="hidden text-[11.5px] text-muted-foreground/85 md:inline">
              · 最近更新 <Time value={data.summary.last_updated} />
            </span>
          ) : null}
        </Toolbar>
      }
    >
      {dashboardQuery.isLoading ? (
        <RowsSkeleton rows={8} />
      ) : dashboardQuery.error ? (
        <ErrorState error={dashboardQuery.error as Error} onRetry={() => void dashboardQuery.refetch()} />
      ) : data ? (
        <Stack gap="lg">
          <SpaceOverviewSection
            spaces={spaces}
            selectedSpaceId={effectiveSelectedSpaceId}
            windowDays={data.window_days}
            isGlobalAdmin={isGlobalAdmin}
            onToggleSpace={handleToggleSpace}
            onClearSelection={handleClearSpaceSelection}
          />

          {attentionItems.length > 0 ? (
            <section className="llmwiki-dash-attention-bar" aria-label="待处理事项">
              <div className="llmwiki-dash-attention-lead">
                <AlertCircleIcon className="size-4 shrink-0 llmwiki-tone-amber" aria-hidden="true" />
                <span className="text-xs font-semibold text-foreground">待处理</span>
              </div>
              <div className="llmwiki-dash-attention-items">
                {attentionItems.map((item) => (
                  <AppLink
                    key={item.key}
                    to={scopedTo(item.to)}
                    className="llmwiki-dash-attention-chip"
                    data-tone={item.tone}
                  >
                    <span>{item.label}</span>
                    <ArrowRightIcon className="size-3 shrink-0" aria-hidden="true" />
                  </AppLink>
                ))}
              </div>
            </section>
          ) : null}

          {/* Three-Domain Coverage Overview (Mirror card shown only when enabled) */}
          <Grid columns={showMirrorCard ? 3 : 2} gap="md">
            <Panel
              title="Wiki 知识库"
              actions={<Button variant="ghost" size="sm" asChild><AppLink to={scopedTo("/wiki")}>打开</AppLink></Button>}
            >
              <Stack gap="sm">
                <div className="llmwiki-dash-domain-head">
                  <div className="llmwiki-dash-kpi-value">
                    <Num value={data.summary.wiki_active} unit="页" />
                  </div>
                  <BookOpenIcon className="size-4 llmwiki-tone-indigo" aria-hidden="true" />
                </div>
                <div className="llmwiki-dash-progress-row">
                  <div className="llmwiki-dash-progress-track" aria-label={`Wiki 已验证率 ${wikiVerifiedPct}%`}>
                    <div className="llmwiki-dash-progress-fill llmwiki-dash-progress-fill--indigo" style={{ width: `${wikiVerifiedPct}%` }} />
                  </div>
                  <span className="text-[11px] tabular-nums text-muted-foreground">已验证 {wikiVerifiedPct}%</span>
                </div>
                <div className="llmwiki-dash-kpi-meta">
                  <span>已验证 <Num value={data.summary.wiki_validated} /></span>
                  <span>草稿 <Num value={data.summary.wiki_draft} /></span>
                  {data.summary.wiki_deprecated > 0 ? (
                    <span className="text-muted-foreground">已废弃 <Num value={data.summary.wiki_deprecated} /></span>
                  ) : null}
                  <span>已归档 <Num value={data.summary.wiki_archived} /></span>
                  {data.summary.review_overdue > 0 ? (
                    <span className="text-destructive">复审逾期 <Num value={data.summary.review_overdue} /></span>
                  ) : null}
                </div>
                {typeEntries.length > 0 ? (
                  <div className="llmwiki-dash-type-list" aria-label="按页面类型快速筛选">
                    {typeEntries.slice(0, 8).map(([type, count]) => (
                      <AppLink
                        key={type}
                        to={scopedTo(`/wiki?type=${encodeURIComponent(type)}`)}
                        className="llmwiki-dash-type-pill llmwiki-dash-type-pill--link"
                        title={`查看「${statusEntry(type).label}」类型的全部页面`}
                      >
                        <span>{statusEntry(type).label}</span>
                        <strong>{count}</strong>
                      </AppLink>
                    ))}
                  </div>
                ) : null}
              </Stack>
            </Panel>

            {showMirrorCard ? (
              <Panel
                title="系统蓝图"
                actions={<Button variant="ghost" size="sm" asChild><AppLink to={scopedTo("/mirror")}>打开</AppLink></Button>}
              >
                <Stack gap="sm">
                  <div className="llmwiki-dash-domain-head">
                    <div className="llmwiki-dash-kpi-value">
                      <Num value={data.mirror_summary?.total_items ?? 0} unit="项资产" />
                    </div>
                    <SparklesIcon className="size-4 llmwiki-tone-violet" aria-hidden="true" />
                  </div>
                  <div className="llmwiki-dash-progress-row">
                    <div className="llmwiki-dash-progress-track" aria-label={`蓝图已核实率 ${mirrorVerifiedPct}%`}>
                      <div className="llmwiki-dash-progress-fill llmwiki-dash-progress-fill--violet" style={{ width: `${mirrorVerifiedPct}%` }} />
                    </div>
                    <span className="text-[11px] tabular-nums text-muted-foreground">已核实 {mirrorVerifiedPct}%</span>
                  </div>
                  <div className="llmwiki-dash-kpi-meta">
                    <span>已核实 <Num value={data.mirror_summary?.verified ?? 0} /></span>
                    <span>草稿 <Num value={data.mirror_summary?.draft ?? 0} /></span>
                    {(data.mirror_summary?.deprecated ?? 0) > 0 ? (
                      <span>已废弃 <Num value={data.mirror_summary?.deprecated ?? 0} /></span>
                    ) : null}
                  </div>
                  {data.mirror_summary ? (
                    <div className="llmwiki-dash-type-list">
                      {Object.entries(data.mirror_summary.by_category)
                        .filter(([, count]) => count > 0)
                        .map(([cat, count]) => (
                          <AppLink
                            key={cat}
                            to={scopedTo(`/mirror/${encodeURIComponent(cat)}`)}
                            className="llmwiki-dash-type-pill llmwiki-dash-type-pill--link"
                          >
                            <span>{MIRROR_CAT_LABELS[cat] ?? cat}</span>
                            <strong>{count}</strong>
                          </AppLink>
                        ))}
                    </div>
                  ) : null}
                </Stack>
              </Panel>
            ) : null}

            <Panel
              title="原始档案与摄入"
              actions={
                <Inline gap="xs">
                  <Button variant="ghost" size="sm" asChild><AppLink to={scopedTo("/archives")}>档案</AppLink></Button>
                  <Button variant="ghost" size="sm" asChild><AppLink to={scopedTo("/jobs")}>任务</AppLink></Button>
                </Inline>
              }
            >
              <Stack gap="sm">
                <div className="llmwiki-dash-domain-head">
                  <div className="llmwiki-dash-kpi-value">
                    <Num value={data.summary.archive_files} unit="份档案" />
                  </div>
                  <FolderArchiveIcon className="size-4 llmwiki-tone-teal" aria-hidden="true" />
                </div>
                <div className="llmwiki-dash-progress-row">
                  <div className="llmwiki-dash-progress-track" aria-label={`档案已同步率 ${archiveSyncedPct}%`}>
                    <div className="llmwiki-dash-progress-fill llmwiki-dash-progress-fill--teal" style={{ width: `${archiveSyncedPct}%` }} />
                  </div>
                  <span className="text-[11px] tabular-nums text-muted-foreground">已同步 {archiveSyncedPct}%</span>
                </div>
                <div className="llmwiki-dash-kpi-meta">
                  <span>进行中任务 <Num value={data.summary.jobs_running} /></span>
                  <span>失败 <Num value={data.summary.jobs_failed} /></span>
                </div>
                <Inline gap="xs" wrap>
                  {data.summary.jobs_running > 0 ? (
                    <StatusBadge status="running" />
                  ) : (
                    <StatusBadge status="ok" />
                  )}
                  {data.summary.jobs_failed > 0 ? (
                    <AppLink to={scopedTo("/jobs?status=failed")} aria-label={`查看 ${data.summary.jobs_failed} 项失败任务`}>
                      <StatusBadge status="failed" />
                    </AppLink>
                  ) : null}
                </Inline>
              </Stack>
            </Panel>
          </Grid>

          {/* Knowledge Health Bar + 90d Contribution Heatmap & Activity Bars */}
          <Grid columns={2} gap="md">
            <Panel
              title="知识健康度"
              description="每项指标均可点击直达治理工作台"
              actions={
                <Inline gap="xs">
                  <Button variant="ghost" size="sm" asChild><AppLink to={scopedTo("/lint")}>治理检查</AppLink></Button>
                  <Button variant="ghost" size="sm" asChild><AppLink to={scopedTo("/wiki/graph")}>知识图谱</AppLink></Button>
                </Inline>
              }
            >
              <Stack gap="sm">
                <div className="llmwiki-dash-health-grid">
                  {healthIndicators.map((item) => (
                    <AppLink
                      key={item.key}
                      to={scopedTo(item.to)}
                      className="llmwiki-dash-health-card"
                      data-tone={item.tone}
                    >
                      <span className="llmwiki-dash-health-label">{item.label}</span>
                      <span className="llmwiki-dash-health-val">{item.valueText}</span>
                    </AppLink>
                  ))}
                </div>
                <div className="llmwiki-dash-health-foot">
                  <HeartPulseIcon className="size-3.5 shrink-0 llmwiki-tone-emerald" aria-hidden="true" />
                  <span>
                    近 {data.window_days} 天新建 <strong className="tabular-nums text-foreground">{data.summary.recent_created_pages}</strong> 页 ·
                    更新 <strong className="tabular-nums text-foreground">{data.summary.recent_updated_pages}</strong> 页 ·
                    变更集 <strong className="tabular-nums text-foreground">{data.summary.recent_changes}</strong> 次
                  </span>
                </div>
              </Stack>
            </Panel>

            <Panel
              title={activityChart === "heatmap" ? "90 天贡献热力图" : `近 ${data.window_days} 天趋势柱图`}
              actions={
                <Inline gap="xs">
                  <div className="llmwiki-diff-mode-group" role="group" aria-label="图表视图切换">
                    <button
                      type="button"
                      aria-pressed={activityChart === "heatmap"}
                      data-active={activityChart === "heatmap" ? "true" : "false"}
                      onClick={() => setActivityChart("heatmap")}
                      className="llmwiki-diff-mode-btn"
                    >
                      90 天热力图
                    </button>
                    <button
                      type="button"
                      aria-pressed={activityChart === "bars"}
                      data-active={activityChart === "bars" ? "true" : "false"}
                      onClick={() => setActivityChart("bars")}
                      className="llmwiki-diff-mode-btn"
                    >
                      <ActivityIcon className="size-3" />
                      <span>趋势柱图</span>
                    </button>
                  </div>
                  <Button variant="ghost" size="sm" asChild><AppLink to={scopedTo("/timeline")}>时间线</AppLink></Button>
                </Inline>
              }
            >
              {activityChart === "heatmap" && data.heatmap_90d && data.heatmap_90d.length > 0 ? (
                <ContributionHeatmap90d points={data.heatmap_90d} onSelectDate={handleDrillDate} />
              ) : (
                <ActivitySparkBars points={data.daily_activity} onSelectDate={handleDrillDate} />
              )}
            </Panel>
          </Grid>

          <Grid columns={2} gap="md">
            <Panel
              title="新建的页面"
              description="按创建时间倒序展示"
              padding="none"
              actions={<Button variant="ghost" size="sm" asChild><AppLink to={scopedTo("/wiki")}>全部页面</AppLink></Button>}
            >
              <PageListRows
                pages={data.recent_created}
                timeField="created_at"
                uiLanguage={uiLanguage}
                folderNames={data.folder_names}
                folderNamesBySpace={data.folder_names_by_space}
                showSpaceBadge={showSpaceBadge}
                scopedTo={scopedTo}
                emptyTitle="暂无新建 Wiki 页面"
                emptyDescription="通过对话或上传档案摄入后，新生成的页面会出现在这里。"
              />
            </Panel>

            <Panel
              title="最近更新"
              description="按最后更新时间倒序展示"
              padding="none"
              actions={<Button variant="ghost" size="sm" asChild><AppLink to={scopedTo("/wiki")}>打开 Wiki</AppLink></Button>}
            >
              <PageListRows
                pages={data.recent_updated}
                timeField="updated_at"
                uiLanguage={uiLanguage}
                folderNames={data.folder_names}
                folderNamesBySpace={data.folder_names_by_space}
                showSpaceBadge={showSpaceBadge}
                scopedTo={scopedTo}
                emptyTitle="暂无更新动态"
                emptyDescription="编辑或修订 Wiki 页面后，更新记录会出现在这里。"
              />
            </Panel>
          </Grid>

          <Grid columns={2} gap="md">
            <Panel
              title="近期变更动态"
              description="知识库写入与摄入变更集"
              padding="none"
              actions={<Button variant="ghost" size="sm" asChild><AppLink to={scopedTo("/timeline")}>全部时间线</AppLink></Button>}
            >
              {data.recent_changes.length === 0 ? (
                <EmptyState
                  title="暂无变更记录"
                  description="摄入或手动保存页面后，时间线动态会显示在这里。"
                />
              ) : (
                <Rows>
                  {data.recent_changes.map((change) => {
                    const title = dashboardChangeTitle(change)
                    return (
                      <li key={`${change.space_id ?? ""}:${change.id}`} className="llmwiki-dash-row">
                        <RowLink to={scopedTo(`/timeline?change=${encodeURIComponent(change.id)}`, change.space_id)} label={title} />
                        <HistoryIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <div className="llmwiki-dash-row-main">
                          <span className="llmwiki-dash-row-title" title={title}>{title}</span>
                          <div className="llmwiki-dash-row-sub">
                            <SpaceTagBadge show={showSpaceBadge} spaceName={change.space_name} />
                            <StatusBadge status={change.kind} />
                            <span><Num value={change.page_count} unit="页" /></span>
                            {change.source_filename ? <span>{change.source_filename}</span> : null}
                          </div>
                        </div>
                        <div className="llmwiki-dash-row-meta">
                          <Time value={change.created_at} />
                        </div>
                      </li>
                    )
                  })}
                </Rows>
              )}
            </Panel>

            <Panel
              title="运行与待关注"
              description="近期摄入任务、最新档案与待复核页面"
              padding="none"
              actions={
                <Button variant="ghost" size="sm" asChild>
                  <AppLink to={scopedTo(opsTabAction.to)}>{opsTabAction.label}</AppLink>
                </Button>
              }
            >
              <Tabs
                value={opsTab}
                onValueChange={(v) => setPickedOpsTab({ scopeKey, tab: v as DashboardOpsTab })}
              >
                <div className="llmwiki-dash-tabs-bar">
                  <TabsList>
                    <TabsTrigger value="jobs">摄入任务</TabsTrigger>
                    <TabsTrigger value="archives">最新档案</TabsTrigger>
                    <TabsTrigger value="overdue">
                      待复核{data.summary.review_overdue > 0 ? ` (${data.summary.review_overdue})` : ""}
                    </TabsTrigger>
                  </TabsList>
                </div>

                <TabsContent value="jobs" tabIndex={-1}>
                  {data.recent_jobs.length === 0 ? (
                    <EmptyState
                      title="暂无摄入任务"
                      description="上传文档或发起文本摄入后，任务状态会显示在这里。"
                      action={<Button variant="outline" size="sm" asChild><AppLink to={scopedTo("/chat")}>去创建摄入</AppLink></Button>}
                    />
                  ) : (
                    <Rows>
                      {data.recent_jobs.map((job) => {
                        const title = dashboardJobTitle(job)
                        return (
                          <li key={`${job.space_id ?? ""}:${job.id}`} className="llmwiki-dash-row">
                            <RowLink to={scopedTo(`/jobs?job=${encodeURIComponent(job.id)}`, job.space_id)} label={title} />
                            <ListChecksIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <div className="llmwiki-dash-row-main">
                              <span className="llmwiki-dash-row-title" title={title}>{title}</span>
                              <div className="llmwiki-dash-row-sub">
                                <SpaceTagBadge show={showSpaceBadge} spaceName={job.space_name} />
                                <StatusBadge status={job.status} />
                                {job.error_message ? (
                                  <span className="text-destructive">{job.error_message}</span>
                                ) : job.result_summary ? (
                                  <span>{job.result_summary}</span>
                                ) : null}
                              </div>
                            </div>
                            <div className="llmwiki-dash-row-meta">
                              <Time value={job.updated_at || job.created_at} />
                            </div>
                          </li>
                        )
                      })}
                    </Rows>
                  )}
                </TabsContent>

                <TabsContent value="archives" tabIndex={-1}>
                  {data.recent_archives.length === 0 ? (
                    <EmptyState
                      title="暂无档案文件"
                      description="上传 Markdown、PDF、图片或音视频档案后会展示在这里。"
                      action={<Button variant="outline" size="sm" asChild><AppLink to={scopedTo("/archives")}>打开档案</AppLink></Button>}
                    />
                  ) : (
                    <Rows>
                      {data.recent_archives.map((file) => {
                        const title = file.title || file.filename
                        return (
                          <li key={`${file.space_id ?? ""}:${file.id}`} className="llmwiki-dash-row">
                            <RowLink to={scopedTo(`/archives/${file.id}`, file.space_id)} label={title} />
                            <WikiFileIcon doc={{ filename: file.filename, file_type: file.kind, relative_path: file.relative_path }} />
                            <div className="llmwiki-dash-row-main">
                              <span className="llmwiki-dash-row-title" title={title}>{title}</span>
                              <div className="llmwiki-dash-row-sub">
                                <SpaceTagBadge show={showSpaceBadge} spaceName={file.space_name} />
                                <span>{dashboardFolderLabel(file.folder_path, uiLanguage, undefined)}</span>
                                <span>{formatBytes(file.size)}</span>
                              </div>
                            </div>
                            <div className="llmwiki-dash-row-meta">
                              <Time value={file.created_at || file.updated_at} />
                            </div>
                          </li>
                        )
                      })}
                    </Rows>
                  )}
                </TabsContent>

                <TabsContent value="overdue" tabIndex={-1}>
                  {data.overdue_pages.length === 0 ? (
                    <EmptyState
                      title="暂无待复核页面"
                      description="所有设置过复审周期的页面均在有效期内。"
                    />
                  ) : (
                    <Rows>
                      {data.overdue_pages.map((page) => {
                        const title = dashboardPageTitle(page)
                        const targetSpaceId = resolveDashboardItemSpaceId(page.space_id, effectiveSelectedSpaceId)
                        const canWrite = (targetSpaceId ? spaceRoleById.get(targetSpaceId) : undefined) !== "r"
                        const isVerifying = verifyOverdueMut.isPending && verifyOverdueMut.variables?.id === page.id
                        const isArchiving = archiveOverdueMut.isPending && archiveOverdueMut.variables?.id === page.id
                        const isBusy = isVerifying || isArchiving
                        return (
                          <li key={`${page.space_id ?? ""}:${page.id}`} className="llmwiki-dash-row">
                            <RowLink to={scopedTo(`/wiki/${page.id}`, page.space_id)} label={title} />
                            <WikiFileIcon doc={{ filename: page.filename, relative_path: page.relative_path, page_type: page.page_type }} />
                            <div className="llmwiki-dash-row-main">
                              <span className="llmwiki-dash-row-title" title={title}>{title}</span>
                              <div className="llmwiki-dash-row-sub">
                                <SpaceTagBadge show={showSpaceBadge} spaceName={page.space_name} />
                                <StatusBadge status="overdue" />
                                <span>应复审：{page.review_after}</span>
                              </div>
                            </div>
                            <div className="llmwiki-dash-row-meta">
                              <Time value={page.updated_at} />
                            </div>
                            {canWrite ? (
                              <div className="relative z-10 flex shrink-0 items-center gap-1">
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={isBusy}
                                  onClick={() => verifyOverdueMut.mutate(page)}
                                >
                                  <CheckCircle2Icon />{isVerifying ? "更新中…" : "确认仍有效"}
                                </Button>
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  disabled={isBusy}
                                  onClick={() => void handleArchiveOverdue(page)}
                                >
                                  <ArchiveIcon />归档
                                </Button>
                              </div>
                            ) : null}
                          </li>
                        )
                      })}
                    </Rows>
                  )}
                </TabsContent>
              </Tabs>
            </Panel>
          </Grid>
        </Stack>
      ) : null}
    </Page>
  )
}
