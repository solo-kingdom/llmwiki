import * as React from "react"
import { useParams, useSearchParams } from "react-router"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  CheckCircle2Icon,
  CheckIcon,
  ClipboardCheckIcon,
  FileCode2Icon,
  FileTextIcon,
  FolderPlusIcon,
  ListChecksIcon,
  ListIcon,
  Loader2Icon,
  RotateCcwIcon,
  SearchIcon,
  SendIcon,
  XCircleIcon,
} from "lucide-react"
import { cn } from "cn"
import { useConfirm } from "@/components/blocks/confirm"
import { Id, Num, Time } from "@/components/blocks/format"
import {
  ListDetailLayout,
  ListPaneCloseButton,
  ListPaneTrigger,
  PaneHeader,
  PaneSection,
} from "@/components/blocks/list-detail"
import { Markdown } from "@/components/blocks/markdown"
import { notify } from "@/components/blocks/notify"
import { AppLink, useAppNavigate } from "@/components/blocks/router"
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { StatusBadge } from "@/components/blocks/status-badge"
import { Actions, Body, Inline, Page, Panel, Properties, Row, Rows, ScrollRegion, Section, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { useAuth } from "@/context/auth-context"
import {
  addIngestReviewFeedback,
  approveIngestReview,
  getIngestReviewDetail,
  listIngestReviewPlans,
  listIngestReviews,
  rejectIngestReview,
  replanIngestReview,
} from "@/lib/api"
import {
  countReviewsByFilter,
  filterReviews,
  isPendingReview,
  parseReviewPlanJson,
  resolveInitialReviewFilter,
  reviewDisplayTitle,
  runBatchReviewAction,
  type ReviewFilter,
  type ReviewPlanChangeAction,
} from "@/lib/reviews"

const ACTION_BADGE_META: Record<ReviewPlanChangeAction, { label: string; className: string }> = {
  create: { label: "新增", className: "llmwiki-review-action-badge llmwiki-review-action-badge--create" },
  update: { label: "更新", className: "llmwiki-review-action-badge llmwiki-review-action-badge--update" },
  delete: { label: "删除", className: "llmwiki-review-action-badge llmwiki-review-action-badge--delete" },
  move: { label: "移动", className: "llmwiki-review-action-badge llmwiki-review-action-badge--move" },
  other: { label: "变更", className: "llmwiki-review-action-badge llmwiki-review-action-badge--other" },
}

function FilterPillButton({
  label,
  count,
  tone,
  pressed,
  onClick,
  children,
}: {
  label: string
  count: number
  tone: "muted" | "amber" | "sky" | "emerald" | "rose"
  pressed: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      className={cn("llmwiki-stat-pill", `llmwiki-stat-pill--${tone}`, pressed && "llmwiki-stat-pill--pressed")}
      aria-pressed={pressed}
      onClick={onClick}
    >
      {children}
      {label} {count}
    </button>
  )
}

export function ReviewsPage() {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const navigate = useAppNavigate()
  const { activeSpaceId } = useAuth()
  const { id: routeReviewId } = useParams<{ id?: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const queryReviewId = routeReviewId ?? searchParams.get("review")
  const rawStatusParam = searchParams.get("status")

  const filter = resolveInitialReviewFilter(rawStatusParam, queryReviewId)
  const [search, setSearch] = React.useState("")
  const [feedback, setFeedback] = React.useState("")
  const [checkedIds, setCheckedIds] = React.useState<ReadonlySet<string>>(() => new Set())
  const [batchBusy, setBatchBusy] = React.useState(false)
  const [pickedPlanVersion, setPickedPlanVersion] = React.useState<{ reviewId: string; version: number } | null>(null)
  const [planViewOverride, setPlanViewOverride] = React.useState<{ key: string; mode: "structured" | "markdown" } | null>(null)

  const reviewsQuery = useQuery({
    queryKey: ["ingest-reviews", activeSpaceId],
    queryFn: listIngestReviews,
  })

  const allReviews = React.useMemo(() => reviewsQuery.data ?? [], [reviewsQuery.data])
  const counts = React.useMemo(() => countReviewsByFilter(allReviews), [allReviews])
  const visibleReviews = React.useMemo(
    () => filterReviews(allReviews, filter, search),
    [allReviews, filter, search],
  )
  const pendingVisibleIds = React.useMemo(
    () => visibleReviews.filter(isPendingReview).map((review) => review.id),
    [visibleReviews],
  )
  const activeCheckedPendingIds = React.useMemo(
    () => pendingVisibleIds.filter((id) => checkedIds.has(id)),
    [pendingVisibleIds, checkedIds],
  )
  const allPendingChecked =
    pendingVisibleIds.length > 0 && activeCheckedPendingIds.length === pendingVisibleIds.length

  const selected = React.useMemo(() => {
    if (queryReviewId) {
      const fromVisible = visibleReviews.find((review) => review.id === queryReviewId)
      if (fromVisible) return fromVisible
      const fromAll = allReviews.find((review) => review.id === queryReviewId)
      if (fromAll) return fromAll
    }
    return visibleReviews[0]
  }, [allReviews, queryReviewId, visibleReviews])

  const detail = useQuery({
    queryKey: ["ingest-review", selected?.id],
    queryFn: () => getIngestReviewDetail(selected?.id ?? ""),
    enabled: selected !== undefined,
  })
  const plans = useQuery({
    queryKey: ["ingest-review-plans", selected?.id],
    queryFn: () => listIngestReviewPlans(selected?.id ?? ""),
    enabled: selected !== undefined,
  })
  const sortedPlans = React.useMemo(
    () => [...(plans.data ?? [])].sort((left, right) => right.version - left.version),
    [plans.data],
  )
  const activePlan = React.useMemo(() => {
    if (sortedPlans.length === 0) return undefined
    if (selected && pickedPlanVersion && pickedPlanVersion.reviewId === selected.id) {
      const matched = sortedPlans.find((plan) => plan.version === pickedPlanVersion.version)
      if (matched) return matched
    }
    return sortedPlans[0]
  }, [sortedPlans, selected, pickedPlanVersion])

  const parsedPlan = React.useMemo(
    () => parseReviewPlanJson(activePlan?.plan_json),
    [activePlan?.plan_json],
  )
  const planViewKey = `${selected?.id ?? ""}:${activePlan?.version ?? 0}`
  const hasStructuredPlan = Boolean(
    parsedPlan && (parsedPlan.changes.length > 0 || parsedPlan.proposedFolders.length > 0),
  )
  const planViewMode: "structured" | "markdown" =
    planViewOverride && planViewOverride.key === planViewKey
      ? planViewOverride.mode
      : hasStructuredPlan
        ? "structured"
        : "markdown"

  const selectReview = React.useCallback(
    (reviewId: string) => {
      const nextParams = new URLSearchParams(searchParams)
      nextParams.delete("review")
      const qs = nextParams.toString()
      navigate(`/reviews/${encodeURIComponent(reviewId)}${qs ? `?${qs}` : ""}`)
    },
    [navigate, searchParams],
  )

  const refresh = React.useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["ingest-reviews"] }),
      queryClient.invalidateQueries({ queryKey: ["ingest-review", selected?.id] }),
      queryClient.invalidateQueries({ queryKey: ["ingest-review-plans", selected?.id] }),
      queryClient.invalidateQueries({ queryKey: ["history"] }),
      queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
    ])
  }, [queryClient, selected?.id])

  const sendFeedback = useMutation({
    mutationFn: () => addIngestReviewFeedback(selected?.id ?? "", feedback),
    onSuccess: async () => {
      notify.success("反馈已提交")
      setFeedback("")
      await refresh()
    },
    onError: (error) => notify.error(error, "提交失败"),
  })
  const replan = useMutation({
    mutationFn: () => replanIngestReview(selected?.id ?? ""),
    onSuccess: async () => {
      notify.success("已开始重新规划")
      await refresh()
    },
    onError: (error) => notify.error(error, "重新规划失败"),
  })
  const approve = useMutation({
    mutationFn: () => approveIngestReview(selected?.id ?? ""),
    onSuccess: async () => {
      notify.success("已批准并开始应用")
      await refresh()
    },
    onError: (error) => notify.error(error, "批准失败"),
  })
  const reject = useMutation({
    mutationFn: () => rejectIngestReview(selected?.id ?? "", feedback.trim() || undefined),
    onSuccess: async () => {
      notify.success("已拒绝该审阅单")
      setFeedback("")
      await refresh()
    },
    onError: (error) => notify.error(error, "拒绝失败"),
  })

  const chooseFilter = (next: ReviewFilter) => {
    const nextParams = new URLSearchParams(searchParams)
    if (next === "pending" && !queryReviewId) nextParams.delete("status")
    else nextParams.set("status", next)
    setSearchParams(nextParams, { replace: true })
  }

  const toggleCheck = (id: string, checked: boolean) => {
    setCheckedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const toggleCheckAllPending = (checked: boolean) => {
    setCheckedIds((prev) => {
      const next = new Set(prev)
      for (const id of pendingVisibleIds) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  const handleBatchAction = async (mode: "approve" | "reject") => {
    const targets = activeCheckedPendingIds
    if (targets.length === 0 || batchBusy) return
    const ok = await confirm(
      mode === "approve"
        ? {
            title: `批量批准并应用 ${targets.length} 条审阅单？`,
            description: "将逐条批准所选待评审计划并写入 Wiki 页面与变更集。",
            confirmLabel: `批量批准 (${targets.length})`,
          }
        : {
            title: `批量拒绝 ${targets.length} 条审阅单？`,
            description: "拒绝后所选审阅单将标记为已取消，不会写入 Wiki 页面。",
            confirmLabel: `批量拒绝 (${targets.length})`,
            destructive: true,
          },
    )
    if (!ok) return
    setBatchBusy(true)
    try {
      const result = await runBatchReviewAction(targets, (id) =>
        mode === "approve" ? approveIngestReview(id) : rejectIngestReview(id),
      )
      setCheckedIds((prev) => {
        const next = new Set(prev)
        for (const id of result.succeeded) next.delete(id)
        return next
      })
      await refresh()
      const verb = mode === "approve" ? "批准" : "拒绝"
      if (result.failed.length === 0) {
        notify.success(`已批量${verb} ${result.succeeded.length} 条审阅单`)
      } else if (result.succeeded.length > 0) {
        notify.error(
          new Error(result.failed.map((item) => `${item.id}: ${item.error}`).join("; ")),
          `批量${verb}部分完成：成功 ${result.succeeded.length}，失败 ${result.failed.length}`,
        )
      } else {
        notify.error(
          new Error(result.failed[0]?.error ?? "未知错误"),
          `批量${verb}失败（${result.failed.length} 条）`,
        )
      }
    } finally {
      setBatchBusy(false)
    }
  }

  const reviewDetail = detail.data?.review
  const reviewMessages = detail.data?.messages ?? []
  const canReject =
    reviewDetail?.status === "planning"
    || reviewDetail?.status === "ready_for_review"
    || reviewDetail?.status === "revising"
    || reviewDetail?.status === "failed"

  const pane = (
    <>
      <PaneHeader>
        <div className="llmwiki-chat-pane-title">
          <ClipboardCheckIcon className="size-4 shrink-0 llmwiki-tone-amber" aria-hidden="true" />
          <span className="truncate text-sm font-semibold">归档评审</span>
          {counts.pending > 0 ? (
            <Badge variant="secondary" className="h-5 px-1.5 text-[11px] tabular-nums">
              {counts.pending} 待审
            </Badge>
          ) : null}
        </div>
        <div className="llmwiki-tree-header-actions">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="刷新评审列表"
            title="刷新评审列表"
            onClick={() => void refresh()}
          >
            <RotateCcwIcon />
          </Button>
          <ListPaneCloseButton />
        </div>
      </PaneHeader>

      <PaneSection bordered>
        <InputGroup className="h-8">
          <InputGroupAddon><SearchIcon /></InputGroupAddon>
          <InputGroupInput
            aria-label="搜索审阅单"
            placeholder="搜索路径、原因或 ID…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </InputGroup>
        <span className="llmwiki-stat-pills" role="group" aria-label="按评审状态筛选">
          <FilterPillButton
            label="待审"
            count={counts.pending}
            tone="amber"
            pressed={filter === "pending"}
            onClick={() => chooseFilter("pending")}
          >
            <ClipboardCheckIcon aria-hidden="true" />
          </FilterPillButton>
          <FilterPillButton
            label="处理中"
            count={counts.active}
            tone="sky"
            pressed={filter === "active"}
            onClick={() => chooseFilter("active")}
          >
            <Loader2Icon aria-hidden="true" />
          </FilterPillButton>
          <FilterPillButton
            label="通过"
            count={counts.done}
            tone="emerald"
            pressed={filter === "done"}
            onClick={() => chooseFilter("done")}
          >
            <CheckCircle2Icon aria-hidden="true" />
          </FilterPillButton>
          <FilterPillButton
            label="结束"
            count={counts.closed}
            tone="rose"
            pressed={filter === "closed"}
            onClick={() => chooseFilter("closed")}
          >
            <XCircleIcon aria-hidden="true" />
          </FilterPillButton>
          <FilterPillButton
            label="全部"
            count={counts.all}
            tone="muted"
            pressed={filter === "all"}
            onClick={() => chooseFilter("all")}
          >
            <ListIcon aria-hidden="true" />
          </FilterPillButton>
        </span>
      </PaneSection>

      {pendingVisibleIds.length > 0 ? (
        <PaneSection bordered>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Inline gap="xs">
              <Checkbox
                id="reviews-select-all-pending"
                checked={allPendingChecked}
                disabled={batchBusy}
                onCheckedChange={(checked) => toggleCheckAllPending(checked === true)}
                aria-label="全选当前待评审项"
              />
              <label htmlFor="reviews-select-all-pending" className="cursor-pointer text-xs text-muted-foreground">
                {activeCheckedPendingIds.length > 0
                  ? `已选 ${activeCheckedPendingIds.length} 项`
                  : `全选待审 (${pendingVisibleIds.length})`}
              </label>
            </Inline>
            {activeCheckedPendingIds.length > 0 ? (
              <Inline gap="xs">
                <Button
                  size="xs"
                  disabled={batchBusy}
                  onClick={() => void handleBatchAction("approve")}
                >
                  <CheckIcon />批量批准
                </Button>
                <Button
                  size="xs"
                  variant="destructive"
                  disabled={batchBusy}
                  onClick={() => void handleBatchAction("reject")}
                >
                  <XCircleIcon />批量拒绝
                </Button>
              </Inline>
            ) : null}
          </div>
        </PaneSection>
      ) : null}

      <PaneSection grow>
        {reviewsQuery.isLoading ? (
          <RowsSkeleton rows={5} />
        ) : reviewsQuery.isError ? (
          <ErrorState error={reviewsQuery.error} onRetry={() => void reviewsQuery.refetch()} />
        ) : visibleReviews.length === 0 ? (
          <EmptyState
            title={filter === "pending" ? "暂无待评审项" : "没有匹配的审阅单"}
            description={
              allReviews.length === 0
                ? "会话归档或需要人工确认的摄入任务会在这里生成整理计划。"
                : "可切换状态筛选或清除搜索查看其他记录。"
            }
            action={
              allReviews.length > 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSearch("")
                    chooseFilter("all")
                  }}
                >
                  查看全部（{counts.all}）
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="llmwiki-review-pane-list" aria-label="归档评审列表">
            {visibleReviews.map((review) => {
              const isSelected = selected?.id === review.id
              const selectable = isPendingReview(review)
              const checked = selectable && checkedIds.has(review.id)
              const title = reviewDisplayTitle(review)
              return (
                <li
                  key={review.id}
                  className="llmwiki-review-pane-item"
                  data-active={isSelected ? "true" : "false"}
                >
                  {selectable ? (
                    <div className="pl-2 pt-2.5">
                      <Checkbox
                        checked={checked}
                        disabled={batchBusy}
                        aria-label={`选择审阅单 ${title}`}
                        onCheckedChange={(next) => toggleCheck(review.id, next === true)}
                      />
                    </div>
                  ) : null}
                  <button
                    type="button"
                    aria-current={isSelected ? "page" : undefined}
                    onClick={() => selectReview(review.id)}
                    className="llmwiki-review-pane-btn"
                  >
                    <div className="llmwiki-review-pane-title" title={title}>{title}</div>
                    <div className="llmwiki-review-pane-meta">
                      <StatusBadge status={review.status} />
                      <span>{review.review_mode === "auto" ? "自动" : "人工"}</span>
                      <span className="ml-auto"><Time value={review.updated_at} /></span>
                    </div>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </PaneSection>
    </>
  )

  return (
    <ListDetailLayout
      label="审阅列表"
      storageKey="reviews-pane"
      detailScroll={false}
      pane={pane}
    >
      <Page
        title={selected ? reviewDisplayTitle(selected) : "审阅详情"}
        icon={<ClipboardCheckIcon className="llmwiki-tone-amber" aria-hidden="true" />}
        leading={<ListPaneTrigger />}
        layout="fill"
        actions={
          selected
            ? [
                {
                  label: "刷新",
                  icon: <RotateCcwIcon />,
                  iconOnly: true,
                  onSelect: () => void refresh(),
                },
              ]
            : []
        }
      >
        <ScrollRegion name="review-detail" label="审阅单详情">
          <Body width="full" gap="md">
            {reviewsQuery.isLoading ? (
              <RowsSkeleton rows={6} />
            ) : reviewsQuery.isError ? (
              <ErrorState error={reviewsQuery.error} onRetry={() => void reviewsQuery.refetch()} />
            ) : !selected ? (
              <div className="flex min-h-[22rem] items-center justify-center">
                <EmptyState
                  title={allReviews.length === 0 ? "当前无需处理的审阅单" : "未选中审阅单"}
                  description={
                    allReviews.length === 0
                      ? "在对话页点击「归档」或触发人工确认摄入后，整理计划会自动出现在这里。"
                      : "请从左侧列表选择一条审阅单查看计划详情与审批操作。"
                  }
                  action={
                    allReviews.length > 0 && filter === "pending" && counts.pending === 0 ? (
                      <Button variant="outline" size="sm" onClick={() => chooseFilter("all")}>
                        查看全部评审（{counts.all}）
                      </Button>
                    ) : undefined
                  }
                />
              </div>
            ) : detail.isLoading ? (
              <RowsSkeleton rows={6} />
            ) : detail.isError ? (
              <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
            ) : reviewDetail ? (
              <Stack gap="md">
                <Panel
                  title={reviewDisplayTitle(reviewDetail)}
                  description={`审阅单 ID：${reviewDetail.id}`}
                  actions={<StatusBadge status={reviewDetail.status} />}
                >
                  <Properties
                    columns={2}
                    items={[
                      { label: "评审模式", value: reviewDetail.review_mode === "auto" ? "自动评审" : "人工评审" },
                      { label: "触发原因", value: reviewDetail.trigger_reason || (reviewDetail.session_id ? "会话归档" : "—") },
                      { label: "当前计划版本", value: <Num value={reviewDetail.current_plan_version} /> },
                      { label: "已批准版本", value: <Num value={reviewDetail.approved_plan_version} /> },
                      {
                        label: "变更集",
                        value: reviewDetail.change_set_id ? (
                          <AppLink
                            to={`/timeline?change=${encodeURIComponent(reviewDetail.change_set_id)}`}
                            className="inline-flex items-center text-primary hover:underline"
                          >
                            <Id value={reviewDetail.change_set_id} />
                          </AppLink>
                        ) : "—",
                      },
                      {
                        label: "关联会话",
                        mono: Boolean(reviewDetail.session_id),
                        value: reviewDetail.session_id ? (
                          <AppLink
                            to={`/chat/${encodeURIComponent(reviewDetail.session_id)}`}
                            className="text-primary hover:underline"
                          >
                            {reviewDetail.session_id}
                          </AppLink>
                        ) : "—",
                      },
                    ]}
                  />
                </Panel>

                <Panel
                  title={`整理计划 v${activePlan?.version ?? 0}`}
                  description={
                    activePlan?.created_at ? (
                      <span>生成于 <Time value={activePlan.created_at} mode="datetime" /></span>
                    ) : undefined
                  }
                  actions={
                    <Inline gap="xs" wrap>
                      {sortedPlans.length > 1 ? (
                        <Select
                          value={String(activePlan?.version ?? "")}
                          onValueChange={(value) => {
                            if (selected) {
                              setPickedPlanVersion({ reviewId: selected.id, version: Number(value) })
                            }
                          }}
                        >
                          <SelectTrigger size="sm" aria-label="选择计划版本" className="h-7 w-28">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {sortedPlans.map((plan) => (
                              <SelectItem key={plan.id} value={String(plan.version)}>
                                v{plan.version}{plan.version === sortedPlans[0]?.version ? " (最新)" : ""}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : null}
                      {hasStructuredPlan ? (
                        <div className="llmwiki-diff-mode-group" role="tablist" aria-label="计划视图切换">
                          <button
                            type="button"
                            role="tab"
                            aria-selected={planViewMode === "structured"}
                            data-active={planViewMode === "structured" ? "true" : "false"}
                            className="llmwiki-diff-mode-btn"
                            onClick={() => setPlanViewOverride({ key: planViewKey, mode: "structured" })}
                          >
                            <ListChecksIcon className="size-3" aria-hidden="true" />
                            <span>结构化清单</span>
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={planViewMode === "markdown"}
                            data-active={planViewMode === "markdown" ? "true" : "false"}
                            className="llmwiki-diff-mode-btn"
                            onClick={() => setPlanViewOverride({ key: planViewKey, mode: "markdown" })}
                          >
                            <FileCode2Icon className="size-3" aria-hidden="true" />
                            <span>Markdown</span>
                          </button>
                        </div>
                      ) : null}
                    </Inline>
                  }
                >
                  {plans.isLoading ? (
                    <RowsSkeleton rows={4} />
                  ) : !activePlan ? (
                    <EmptyState title="暂无计划" />
                  ) : planViewMode === "structured" && parsedPlan ? (
                    <Stack gap="md">
                      {parsedPlan.summary ? (
                        <p className="text-sm text-foreground">{parsedPlan.summary}</p>
                      ) : null}
                      <Inline gap="xs" wrap>
                        {parsedPlan.counts.create > 0 ? (
                          <span className={ACTION_BADGE_META.create.className}>
                            新增 {parsedPlan.counts.create}
                          </span>
                        ) : null}
                        {parsedPlan.counts.update > 0 ? (
                          <span className={ACTION_BADGE_META.update.className}>
                            更新 {parsedPlan.counts.update}
                          </span>
                        ) : null}
                        {parsedPlan.counts.delete > 0 ? (
                          <span className={ACTION_BADGE_META.delete.className}>
                            删除 {parsedPlan.counts.delete}
                          </span>
                        ) : null}
                        {parsedPlan.counts.move > 0 ? (
                          <span className={ACTION_BADGE_META.move.className}>
                            移动 {parsedPlan.counts.move}
                          </span>
                        ) : null}
                      </Inline>

                      {parsedPlan.proposedFolders.length > 0 ? (
                        <Section title="提议新建目录">
                          <Panel padding="none" tone="muted">
                            <Rows label="提议新建目录">
                              {parsedPlan.proposedFolders.map((folder) => (
                                <Row key={folder.path}>
                                  <FolderPlusIcon className="size-4 shrink-0 llmwiki-tone-indigo" aria-hidden="true" />
                                  <div className="min-w-0 flex-1">
                                    <Inline gap="xs" wrap>
                                      <span className="font-mono text-xs text-foreground">wiki/{folder.path}/</span>
                                      {folder.displayName ? (
                                        <Badge variant="secondary">{folder.displayName}</Badge>
                                      ) : null}
                                    </Inline>
                                    {folder.description ? (
                                      <p className="mt-0.5 text-xs text-muted-foreground">{folder.description}</p>
                                    ) : null}
                                  </div>
                                </Row>
                              ))}
                            </Rows>
                          </Panel>
                        </Section>
                      ) : null}

                      {parsedPlan.changes.length > 0 ? (
                        <Section title={`变更文件清单（${parsedPlan.changes.length}）`}>
                          <Panel padding="none">
                            <Rows label="结构化变更清单">
                              {parsedPlan.changes.map((item, idx) => {
                                const meta = ACTION_BADGE_META[item.action]
                                return (
                                  <Row key={`${item.path}-${idx}`}>
                                    <span className={meta.className}>{meta.label}</span>
                                    <div className="min-w-0 flex-1">
                                      <Inline gap="xs" wrap>
                                        <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                                        <span className="break-all font-mono text-xs font-medium text-foreground">
                                          {item.path}
                                        </span>
                                        {item.pageType ? <StatusBadge status={item.pageType} /> : null}
                                      </Inline>
                                      {item.summary ? (
                                        <p className="mt-0.5 text-xs text-muted-foreground">{item.summary}</p>
                                      ) : null}
                                    </div>
                                  </Row>
                                )
                              })}
                            </Rows>
                          </Panel>
                        </Section>
                      ) : null}
                    </Stack>
                  ) : activePlan.plan_markdown ? (
                    <Markdown className="text-sm leading-7 [&_h1]:mt-0 [&_h1]:mb-2.5 [&_h1]:text-[15.5px] [&_h1]:leading-relaxed [&_h1]:font-semibold [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-sm [&_h3]:mt-4 [&_h3]:text-sm">
                      {activePlan.plan_markdown}
                    </Markdown>
                  ) : (
                    <EmptyState title="暂无计划正文" />
                  )}
                </Panel>

                {reviewMessages.length > 0 ? (
                  <Panel title="评审记录" padding="none">
                    <Rows label="评审消息">
                      {reviewMessages.map((msg) => (
                        <Row key={msg.id}>
                          <Stack gap="xs">
                            <span className="text-xs text-muted-foreground">
                              {msg.role} · {msg.message_type} · <Time value={msg.created_at} mode="datetime" />
                            </span>
                            <span className="text-sm whitespace-pre-wrap">{msg.content}</span>
                          </Stack>
                        </Row>
                      ))}
                    </Rows>
                  </Panel>
                ) : null}

                <Panel title="审批操作">
                  {reviewDetail.status === "succeeded" || reviewDetail.status === "cancelled" || reviewDetail.status === "failed" ? (
                    <Actions align="between">
                      <span className="text-xs text-muted-foreground">
                        {reviewDetail.status === "succeeded"
                          ? "该归档评审已批准并应用完成。"
                          : reviewDetail.status === "cancelled"
                            ? "该归档评审已取消 / 拒绝。"
                            : "该归档评审执行失败，可按需重新规划。"}
                      </span>
                      {reviewDetail.status === "failed" ? (
                        <Button size="sm" variant="outline" onClick={() => replan.mutate()} disabled={replan.isPending}>
                          <RotateCcwIcon />重新规划
                        </Button>
                      ) : null}
                    </Actions>
                  ) : (
                    <Stack gap="md">
                      <Stack gap="xs">
                        <Label htmlFor="review-feedback-input">评审反馈</Label>
                        <Textarea
                          id="review-feedback-input"
                          aria-label="评审反馈"
                          placeholder="写下修改意见，例如：把行动项拆到独立的 query 页（若拒绝也可在此填写原因）"
                          value={feedback}
                          onChange={(event) => setFeedback(event.target.value)}
                        />
                      </Stack>
                      <Actions align="between">
                        <Inline gap="sm" wrap>
                          <Button
                            size="sm"
                            variant="default"
                            onClick={async () => {
                              const ok = await confirm({
                                title: "批准并应用该计划？",
                                description: "批准后会写入 wiki 页面并生成变更集。",
                                confirmLabel: "批准并应用",
                              })
                              if (ok) approve.mutate()
                            }}
                            disabled={approve.isPending || reviewDetail.status !== "ready_for_review"}
                          >
                            <CheckIcon />批准并应用
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => sendFeedback.mutate()}
                            disabled={feedback.trim() === "" || sendFeedback.isPending}
                          >
                            <SendIcon />提交反馈
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => replan.mutate()}
                            disabled={replan.isPending}
                          >
                            <RotateCcwIcon />重新规划
                          </Button>
                        </Inline>
                        {canReject ? (
                          <Button
                            size="sm"
                            variant="destructive"
                            onClick={async () => {
                              const ok = await confirm({
                                title: "拒绝 / 忽略该审阅单？",
                                description: "拒绝后该审阅单将标记为已取消，不会写入 wiki 页面。",
                                confirmLabel: "确认拒绝",
                                destructive: true,
                              })
                              if (ok) reject.mutate()
                            }}
                            disabled={reject.isPending}
                          >
                            <XCircleIcon />拒绝
                          </Button>
                        ) : null}
                      </Actions>
                    </Stack>
                  )}
                </Panel>
              </Stack>
            ) : null}
          </Body>
        </ScrollRegion>
      </Page>
    </ListDetailLayout>
  )
}
