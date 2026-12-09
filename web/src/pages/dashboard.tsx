import * as React from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import {
  BookOpenIcon,
  ClipboardCheckIcon,
  HistoryIcon,
  LayersIcon,
  ListChecksIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
} from "lucide-react"
import { Num, Time, formatBytes } from "@/components/blocks/format"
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
import { getDashboard, listIngestReviews } from "@/lib/api"
import {
  dashboardChangeTitle,
  dashboardFolderLabel,
  dashboardJobTitle,
  dashboardPageTitle,
  dashboardSpaceAlerts,
  dashboardSpaceRecentLabel,
  formatActivityDateLabel,
  nonZeroPageTypes,
  resolveDashboardSpaces,
} from "@/lib/dashboard"
import { WikiFileIcon } from "@/lib/file-icons"
import { isPendingReview, reviewDisplayTitle } from "@/lib/reviews"
import { statusEntry } from "@/lib/vocab"
import "@/styles/dashboard-spaces.css"
import type { DashboardDailyPoint, DashboardPageItem, DashboardSpaceOverview } from "@/types"

const WINDOW_OPTIONS = [
  { value: 7, label: "近 7 天" },
  { value: 30, label: "近 30 天" },
] as const

function ActivitySparkBars({ points }: { points: DashboardDailyPoint[] }) {
  if (points.length === 0) return null
  const width = 280
  const height = 52
  const padX = 2
  const padY = 4
  const chartH = height - padY * 2
  const step = (width - padX * 2) / points.length
  const barW = Math.max(3, Math.min(14, step * 0.62))
  const maxTotal = Math.max(1, ...points.map((p) => p.created + p.updated))

  return (
    <div className="llmwiki-dash-activity">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="每日新建与更新动态">
        <line x1={padX} y1={padY + chartH} x2={width - padX} y2={padY + chartH} stroke="currentColor" strokeOpacity={0.14} />
        {points.map((pt, idx) => {
          const total = pt.created + pt.updated
          const x = padX + idx * step + (step - barW) / 2
          const totalH = total > 0 ? Math.max(3, (total / maxTotal) * chartH) : 2
          const createdH = total > 0 ? (pt.created / total) * totalH : 0
          const updatedH = Math.max(0, totalH - createdH)
          const updatedY = padY + chartH - totalH
          const createdY = padY + chartH - createdH
          return (
            <g key={pt.date}>
              <title>{`${formatActivityDateLabel(pt.date)} · 新建 ${pt.created} · 更新 ${pt.updated}`}</title>
              {total === 0 ? (
                <rect
                  x={x}
                  y={padY + chartH - 2}
                  width={barW}
                  height={2}
                  rx={1}
                  fill="currentColor"
                  fillOpacity={0.12}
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
                      fillOpacity={0.35}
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
                      fillOpacity={0.9}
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
        <span>深色：新建 · 浅色：更新</span>
        <span>{formatActivityDateLabel(points[points.length - 1]?.date ?? "")}</span>
      </div>
    </div>
  )
}

function PageListRows({
  pages,
  timeField,
  uiLanguage,
  folderNames,
  emptyTitle,
  emptyDescription,
}: {
  pages: DashboardPageItem[]
  timeField: "created_at" | "updated_at"
  uiLanguage: string | undefined
  folderNames: Record<string, string>
  emptyTitle: string
  emptyDescription: string
}) {
  if (pages.length === 0) {
    return (
      <EmptyState
        title={emptyTitle}
        description={emptyDescription}
        action={<Button variant="outline" size="sm" asChild><AppLink to="/chat">去对话创建</AppLink></Button>}
      />
    )
  }

  return (
    <Rows>
      {pages.map((page) => {
        const title = dashboardPageTitle(page)
        const folderLabel = dashboardFolderLabel(page.folder_path, uiLanguage, folderNames)
        const ts = timeField === "created_at" ? page.created_at || page.updated_at : page.updated_at || page.created_at
        return (
          <li key={page.id} className="llmwiki-dash-row">
            <RowLink to={`/wiki/${page.id}`} label={title} />
            <WikiFileIcon doc={{ filename: page.filename, relative_path: page.relative_path, page_type: page.page_type }} />
            <div className="llmwiki-dash-row-main">
              <span className="llmwiki-dash-row-title" title={title}>{title}</span>
              <div className="llmwiki-dash-row-sub">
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
  activeSpaceId,
  windowDays,
  isGlobalAdmin,
  onSelectSpace,
}: {
  spaces: DashboardSpaceOverview[]
  activeSpaceId: string
  windowDays: number
  isGlobalAdmin: boolean
  onSelectSpace: (spaceId: string) => void
}) {
  if (spaces.length === 0) return null

  return (
    <section className="llmwiki-dash-spaces" aria-label="知识空间总览">
      <div className="llmwiki-dash-spaces-head">
        <div className="llmwiki-dash-spaces-title">
          <LayersIcon aria-hidden="true" />
          <span>知识空间</span>
          <span className="llmwiki-dash-spaces-count">
            <Num value={spaces.length} unit="个空间" />
          </span>
        </div>
        {isGlobalAdmin ? (
          <Button variant="ghost" size="sm" asChild>
            <AppLink to="/settings/spaces">管理空间</AppLink>
          </Button>
        ) : null}
      </div>

      <div className="llmwiki-dash-space-grid">
        {spaces.map((space) => {
          const isActive = space.id === activeSpaceId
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
              title={space.description ? `${space.name} — ${space.description}` : space.name}
              onClick={() => onSelectSpace(space.id)}
            >
              <div className="llmwiki-dash-space-top">
                <span className="llmwiki-dash-space-name">{space.name}</span>
                <span className="llmwiki-dash-space-tags">
                  {isActive ? <span className="size-2 rounded-full bg-primary" aria-label="当前空间" /> : null}
                  {space.kind === "shared" ? <Badge variant="secondary" className="h-4 px-1.5 text-[10.5px]">共享</Badge> : null}
                  {space.role === "r" ? <Badge variant="outline" className="h-4 px-1.5 text-[10.5px]">只读</Badge> : null}
                </span>
              </div>

              <div className="llmwiki-dash-space-metrics">
                <span><Num value={space.wiki_active} unit="页" /></span>
                <span>·</span>
                <span><Num value={space.archive_files} unit="档案" /></span>
                {alerts.length > 0 ? (
                  <span className="llmwiki-dash-space-alerts">
                    {alerts.map((alert) => (
                      <span key={alert.key} className="llmwiki-dash-space-alert" data-tone={alert.tone}>
                        {alert.label}
                      </span>
                    ))}
                  </span>
                ) : recentLabel ? (
                  <span className="llmwiki-dash-space-recent truncate" title={recentLabel}>{recentLabel}</span>
                ) : null}
              </div>
            </button>
          )
        })}
      </div>
    </section>
  )
}

export function DashboardPage() {
  const navigate = useAppNavigate()
  const { settings } = useApp()
  const { visibleSpaces, activeSpaceId, isGlobalAdmin, switchSpace } = useAuth()
  const [days, setDays] = React.useState<7 | 30>(7)
  const [opsTab, setOpsTab] = React.useState<"jobs" | "reviews" | "archives" | "overdue">("jobs")

  const dashboardQuery = useQuery({
    queryKey: ["dashboard", activeSpaceId, days],
    queryFn: () => getDashboard({ limit: 8, days, ...(activeSpaceId ? { spaceId: activeSpaceId } : {}) }),
    placeholderData: keepPreviousData,
  })
  const reviewsQuery = useQuery({
    queryKey: ["ingest-reviews", activeSpaceId],
    queryFn: listIngestReviews,
    enabled: Boolean(activeSpaceId) && (opsTab === "reviews" || (dashboardQuery.data?.summary.reviews_pending ?? 0) > 0),
    staleTime: 30_000,
  })
  const pendingReviews = React.useMemo(
    () => (reviewsQuery.data ?? []).filter(isPendingReview),
    [reviewsQuery.data],
  )

  const data = dashboardQuery.data
  const uiLanguage = settings?.ui_language
  const typeEntries = React.useMemo(() => nonZeroPageTypes(data?.page_types), [data?.page_types])
  const spaces = React.useMemo(
    () => resolveDashboardSpaces(data?.spaces, visibleSpaces),
    [data?.spaces, visibleSpaces],
  )

  return (
    <Page
      title="看板"
      primary={
        <Button size="sm" asChild>
          <AppLink to="/chat">
            <MessageSquarePlusIcon />
            新建对话
          </AppLink>
        </Button>
      }
      actions={[
        {
          label: "刷新",
          icon: <RefreshCwIcon />,
          iconOnly: true,
          onSelect: () => void dashboardQuery.refetch(),
        },
        {
          label: "浏览 Wiki",
          icon: <BookOpenIcon />,
          onSelect: () => navigate("/wiki"),
        },
      ]}
      toolbar={
        <Toolbar
          end={
            data?.summary.last_updated ? (
              <span className="hidden text-xs text-muted-foreground sm:inline">
                最近动态 <Time value={data.summary.last_updated} />
              </span>
            ) : null
          }
        >
          <div className="inline-flex items-center rounded-lg border border-border/80 bg-muted/50 p-0.5" role="group" aria-label="统计时间范围">
            {WINDOW_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={days === opt.value}
                onClick={() => setDays(opt.value)}
                className={
                  days === opt.value
                    ? "inline-flex h-6 items-center rounded-md bg-card px-2.5 text-xs font-medium text-foreground shadow-xs transition-colors"
                    : "inline-flex h-6 items-center rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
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
            activeSpaceId={activeSpaceId}
            windowDays={data.window_days}
            isGlobalAdmin={isGlobalAdmin}
            onSelectSpace={switchSpace}
          />
          <Grid columns={3} gap="md">
            <Panel
              title="Wiki 页面"
              actions={<Button variant="ghost" size="sm" asChild><AppLink to="/wiki">打开</AppLink></Button>}
            >
              <Stack gap="sm">
                <div className="llmwiki-dash-kpi-value">
                  <Num value={data.summary.wiki_active} unit="页" />
                </div>
                <div className="llmwiki-dash-kpi-meta">
                  <span>已验证 <Num value={data.summary.wiki_validated} /></span>
                  <span>草稿 <Num value={data.summary.wiki_draft} /></span>
                  <span>已归档 <Num value={data.summary.wiki_archived} /></span>
                  {data.summary.review_overdue > 0 ? (
                    <span className="text-destructive">复审逾期 <Num value={data.summary.review_overdue} /></span>
                  ) : null}
                </div>
                {typeEntries.length > 0 ? (
                  <div className="llmwiki-dash-type-list">
                    {typeEntries.slice(0, 6).map(([type, count]) => (
                      <span key={type} className="llmwiki-dash-type-pill">
                        <span>{statusEntry(type).label}</span>
                        <strong>{count}</strong>
                      </span>
                    ))}
                  </div>
                ) : null}
              </Stack>
            </Panel>

            <Panel
              title={`近 ${data.window_days} 天动态`}
              actions={<Button variant="ghost" size="sm" asChild><AppLink to="/timeline">时间线</AppLink></Button>}
            >
              <Stack gap="sm">
                <div className="llmwiki-dash-kpi-value">
                  <Num value={data.summary.recent_created_pages} unit="新建" />
                </div>
                <div className="llmwiki-dash-kpi-meta">
                  <span>更新页面 <Num value={data.summary.recent_updated_pages} /></span>
                  <span>变更集 <Num value={data.summary.recent_changes} /></span>
                </div>
                <ActivitySparkBars points={data.daily_activity} />
              </Stack>
            </Panel>

            <Panel
              title="档案与摄入"
              actions={
                <Inline gap="xs">
                  <Button variant="ghost" size="sm" asChild>
                    <AppLink to="/reviews">
                      {data.summary.reviews_pending > 0 ? `待评审 (${data.summary.reviews_pending})` : "评审"}
                    </AppLink>
                  </Button>
                  <Button variant="ghost" size="sm" asChild><AppLink to="/jobs">任务</AppLink></Button>
                </Inline>
              }
            >
              <Stack gap="sm">
                <div className="llmwiki-dash-kpi-value">
                  <Num value={data.summary.archive_files} unit="份档案" />
                </div>
                <div className="llmwiki-dash-kpi-meta">
                  <span>进行中任务 <Num value={data.summary.jobs_running} /></span>
                  <span>失败 <Num value={data.summary.jobs_failed} /></span>
                  <span>待评审 <Num value={data.summary.reviews_pending} /></span>
                </div>
                <Inline gap="xs" wrap>
                  {data.summary.jobs_running > 0 ? (
                    <StatusBadge status="running" />
                  ) : (
                    <StatusBadge status="ok" />
                  )}
                  {data.summary.reviews_pending > 0 ? (
                    <AppLink to="/reviews?status=pending" aria-label={`查看 ${data.summary.reviews_pending} 项待评审`}>
                      <StatusBadge status="ready_for_review" />
                    </AppLink>
                  ) : null}
                  {data.summary.jobs_failed > 0 ? (
                    <StatusBadge status="failed" />
                  ) : null}
                </Inline>
              </Stack>
            </Panel>
          </Grid>

          <Grid columns={2} gap="md">
            <Panel
              title="新建的页面"
              description="按创建时间倒序展示"
              padding="none"
              actions={<Button variant="ghost" size="sm" asChild><AppLink to="/wiki">全部页面</AppLink></Button>}
            >
              <PageListRows
                pages={data.recent_created}
                timeField="created_at"
                uiLanguage={uiLanguage}
                folderNames={data.folder_names}
                emptyTitle="暂无新建 Wiki 页面"
                emptyDescription="通过对话或上传档案摄入后，新生成的页面会出现在这里。"
              />
            </Panel>

            <Panel
              title="最近更新"
              description="按最后更新时间倒序展示"
              padding="none"
              actions={<Button variant="ghost" size="sm" asChild><AppLink to="/wiki">打开 Wiki</AppLink></Button>}
            >
              <PageListRows
                pages={data.recent_updated}
                timeField="updated_at"
                uiLanguage={uiLanguage}
                folderNames={data.folder_names}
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
              actions={<Button variant="ghost" size="sm" asChild><AppLink to="/timeline">全部时间线</AppLink></Button>}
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
                      <li key={change.id} className="llmwiki-dash-row">
                        <RowLink to="/timeline" label={title} />
                        <HistoryIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <div className="llmwiki-dash-row-main">
                          <span className="llmwiki-dash-row-title" title={title}>{title}</span>
                          <div className="llmwiki-dash-row-sub">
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
              description="近期摄入任务、待评审计划、最新档案与待复核页面"
              padding="none"
              actions={
                opsTab === "reviews" ? (
                  <Button variant="ghost" size="sm" asChild><AppLink to="/reviews">查看评审</AppLink></Button>
                ) : (
                  <Button variant="ghost" size="sm" asChild><AppLink to="/jobs">查看任务</AppLink></Button>
                )
              }
            >
              <Tabs value={opsTab} onValueChange={(v) => setOpsTab(v as "jobs" | "reviews" | "archives" | "overdue")}>
                <div className="llmwiki-dash-tabs-bar">
                  <TabsList>
                    <TabsTrigger value="jobs">摄入任务</TabsTrigger>
                    <TabsTrigger value="reviews">
                      待评审{data.summary.reviews_pending > 0 ? ` (${data.summary.reviews_pending})` : ""}
                    </TabsTrigger>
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
                      action={<Button variant="outline" size="sm" asChild><AppLink to="/chat">去创建摄入</AppLink></Button>}
                    />
                  ) : (
                    <Rows>
                      {data.recent_jobs.map((job) => {
                        const title = dashboardJobTitle(job)
                        return (
                          <li key={job.id} className="llmwiki-dash-row">
                            <RowLink to="/jobs" label={title} />
                            <ListChecksIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <div className="llmwiki-dash-row-main">
                              <span className="llmwiki-dash-row-title" title={title}>{title}</span>
                              <div className="llmwiki-dash-row-sub">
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

                <TabsContent value="reviews" tabIndex={-1}>
                  {reviewsQuery.isLoading ? (
                    <RowsSkeleton rows={4} />
                  ) : reviewsQuery.isError ? (
                    <ErrorState error={reviewsQuery.error} onRetry={() => void reviewsQuery.refetch()} />
                  ) : pendingReviews.length === 0 ? (
                    <EmptyState
                      title="暂无待评审项"
                      description="需要人工确认的归档整理计划会显示在这里。"
                      action={<Button variant="outline" size="sm" asChild><AppLink to="/reviews?status=all">查看全部评审</AppLink></Button>}
                    />
                  ) : (
                    <Rows>
                      {pendingReviews.slice(0, 8).map((review) => {
                        const title = reviewDisplayTitle(review)
                        return (
                          <li key={review.id} className="llmwiki-dash-row">
                            <RowLink to={`/reviews/${review.id}`} label={title} />
                            <ClipboardCheckIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <div className="llmwiki-dash-row-main">
                              <span className="llmwiki-dash-row-title" title={title}>{title}</span>
                              <div className="llmwiki-dash-row-sub">
                                <StatusBadge status={review.status} />
                                <span>{review.review_mode === "auto" ? "自动评审" : "人工评审"}</span>
                                {review.trigger_reason ? <span>{review.trigger_reason}</span> : null}
                              </div>
                            </div>
                            <div className="llmwiki-dash-row-meta">
                              <Time value={review.updated_at} />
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
                      action={<Button variant="outline" size="sm" asChild><AppLink to="/archives">打开档案</AppLink></Button>}
                    />
                  ) : (
                    <Rows>
                      {data.recent_archives.map((file) => {
                        const title = file.title || file.filename
                        return (
                          <li key={file.id} className="llmwiki-dash-row">
                            <RowLink to={`/archives/${file.id}`} label={title} />
                            <WikiFileIcon doc={{ filename: file.filename, file_type: file.kind, relative_path: file.relative_path }} />
                            <div className="llmwiki-dash-row-main">
                              <span className="llmwiki-dash-row-title" title={title}>{title}</span>
                              <div className="llmwiki-dash-row-sub">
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
                        return (
                          <li key={page.id} className="llmwiki-dash-row">
                            <RowLink to={`/wiki/${page.id}`} label={title} />
                            <WikiFileIcon doc={{ filename: page.filename, relative_path: page.relative_path, page_type: page.page_type }} />
                            <div className="llmwiki-dash-row-main">
                              <span className="llmwiki-dash-row-title" title={title}>{title}</span>
                              <div className="llmwiki-dash-row-sub">
                                <StatusBadge status="overdue" />
                                <span>应复审：{page.review_after}</span>
                              </div>
                            </div>
                            <div className="llmwiki-dash-row-meta">
                              <Time value={page.updated_at} />
                            </div>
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
