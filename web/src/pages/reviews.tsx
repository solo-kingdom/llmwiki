import * as React from "react"
import { useParams, useSearchParams } from "react-router"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  CheckCircle2Icon,
  CheckIcon,
  ClipboardCheckIcon,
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
import { Markdown } from "@/components/blocks/markdown"
import { notify } from "@/components/blocks/notify"
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { StatusBadge } from "@/components/blocks/status-badge"
import { Inline, Page, Panel, Properties, Row, Rows, Section, Stack, Toolbar } from "@/components/blocks/surfaces"
import { Button } from "@/components/ui/button"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Label } from "@/components/ui/label"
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
  resolveInitialReviewFilter,
  reviewDisplayTitle,
  type ReviewFilter,
} from "@/lib/reviews"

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
  const { activeSpaceId } = useAuth()
  const { id: routeReviewId } = useParams<{ id?: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const queryReviewId = routeReviewId ?? searchParams.get("review")
  const rawStatusParam = searchParams.get("status")

  const filter = resolveInitialReviewFilter(rawStatusParam, queryReviewId)
  const [search, setSearch] = React.useState("")
  const [picked, setPicked] = React.useState<{ key: string | null; id: string | null }>({
    key: queryReviewId,
    id: queryReviewId,
  })
  const selectedId = picked.key === queryReviewId ? picked.id : queryReviewId
  const [feedback, setFeedback] = React.useState("")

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

  const selected = React.useMemo(() => {
    if (selectedId) {
      const fromVisible = visibleReviews.find((review) => review.id === selectedId)
      if (fromVisible) return fromVisible
      if (queryReviewId && selectedId === queryReviewId) {
        const fromAll = allReviews.find((review) => review.id === selectedId)
        if (fromAll) return fromAll
      }
    }
    return visibleReviews[0]
  }, [allReviews, queryReviewId, selectedId, visibleReviews])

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
  const latestPlan = plans.data?.length
    ? [...plans.data].sort((left, right) => right.version - left.version)[0]
    : undefined

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["ingest-reviews"] }),
      queryClient.invalidateQueries({ queryKey: ["ingest-review", selected?.id] }),
      queryClient.invalidateQueries({ queryKey: ["ingest-review-plans", selected?.id] }),
      queryClient.invalidateQueries({ queryKey: ["history"] }),
      queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
    ])
  }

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

  const reviewDetail = detail.data?.review
  const reviewMessages = detail.data?.messages ?? []
  const canReject =
    reviewDetail?.status === "planning"
    || reviewDetail?.status === "ready_for_review"
    || reviewDetail?.status === "revising"
    || reviewDetail?.status === "failed"

  return (
    <Page
      title="归档评审"
      actions={[
        {
          label: "刷新",
          icon: <RotateCcwIcon />,
          iconOnly: true,
          onSelect: () => void refresh(),
        },
      ]}
      toolbar={
        <Toolbar
          end={
            reviewsQuery.data !== undefined ? (
              <span className="llmwiki-stat-pills" role="group" aria-label="按评审状态筛选">
                <FilterPillButton
                  label="待评审"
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
                  label="已通过"
                  count={counts.done}
                  tone="emerald"
                  pressed={filter === "done"}
                  onClick={() => chooseFilter("done")}
                >
                  <CheckCircle2Icon aria-hidden="true" />
                </FilterPillButton>
                <FilterPillButton
                  label="失败/取消"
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
            ) : undefined
          }
        >
          <InputGroup className="h-7 w-48 max-w-full sm:w-56">
            <InputGroupAddon><SearchIcon /></InputGroupAddon>
            <InputGroupInput
              aria-label="搜索审阅单"
              placeholder="搜索来源路径、原因或 ID"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </InputGroup>
          {search.trim() !== "" ? (
            <Button size="sm" variant="ghost" onClick={() => setSearch("")}>清除搜索</Button>
          ) : null}
        </Toolbar>
      }
    >
      {reviewsQuery.isLoading ? (
        <RowsSkeleton rows={5} />
      ) : reviewsQuery.isError ? (
        <ErrorState error={reviewsQuery.error} onRetry={() => void reviewsQuery.refetch()} />
      ) : allReviews.length === 0 ? (
        <Panel padding="none">
          <EmptyState title="暂无归档评审" description="会话归档或需要人工确认的摄入任务会在这里生成整理计划。" />
        </Panel>
      ) : visibleReviews.length === 0 ? (
        <Panel padding="none">
          <EmptyState
            title={filter === "pending" ? "当前没有待评审项" : "没有匹配的审阅单"}
            description={
              filter === "pending"
                ? `所有归档评审均已处理，共 ${counts.all} 条历史记录。`
                : "可以切换状态筛选或清除搜索条件查看其他记录。"
            }
            action={
              <Button variant="outline" size="sm" onClick={() => { setSearch(""); chooseFilter("all") }}>
                查看全部评审（{counts.all}）
              </Button>
            }
          />
        </Panel>
      ) : (
        <Stack gap="md">
          <Panel padding="none">
            <Rows label="归档评审列表">
              {visibleReviews.map((review) => {
                const isSelected = selected?.id === review.id
                return (
                  <Row key={review.id}>
                    <span className="llmwiki-icon-chip llmwiki-icon-chip--amber" aria-hidden="true">
                      <ClipboardCheckIcon />
                    </span>
                    <button
                      type="button"
                      className={cn(
                        "inline-flex min-h-6 min-w-0 flex-1 items-center truncate text-left text-sm hover:text-brand",
                        isSelected && "font-semibold text-brand",
                      )}
                      title={reviewDisplayTitle(review)}
                      aria-pressed={isSelected}
                      onClick={() => setPicked({ key: queryReviewId, id: review.id })}
                    >
                      <span className="truncate">{reviewDisplayTitle(review)}</span>
                    </button>
                    <span className="text-xs text-muted-foreground">
                      {review.review_mode === "auto" ? "自动评审" : "人工评审"}
                    </span>
                    <StatusBadge status={review.status} />
                    <Time value={review.updated_at} mode="datetime" />
                  </Row>
                )
              })}
            </Rows>
          </Panel>

          {selected && detail.isLoading ? <RowsSkeleton rows={4} /> : null}
          {selected && detail.isError ? (
            <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
          ) : null}

          {selected && reviewDetail ? (
            <Panel title={reviewDisplayTitle(reviewDetail)} actions={<StatusBadge status={reviewDetail.status} />}>
              <Stack gap="md">
                <Properties
                  columns={2}
                  items={[
                    { label: "评审模式", value: reviewDetail.review_mode === "auto" ? "自动评审" : "人工评审" },
                    { label: "触发原因", value: reviewDetail.trigger_reason || (reviewDetail.session_id ? "会话归档" : "—") },
                    { label: "当前计划版本", value: <Num value={reviewDetail.current_plan_version} /> },
                    { label: "已批准版本", value: <Num value={reviewDetail.approved_plan_version} /> },
                    { label: "变更集", value: reviewDetail.change_set_id ? <Id value={reviewDetail.change_set_id} /> : "—" },
                    { label: "会话", value: reviewDetail.session_id || "—" },
                  ]}
                />
                {reviewMessages.length > 0 ? (
                  <Section title="评审记录">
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
                  </Section>
                ) : null}
                <div className="border-t border-border/75 pt-4">
                  <Section title={`整理计划 v${latestPlan?.version ?? 0}`}>
                    {plans.isLoading ? <RowsSkeleton rows={4} /> : null}
                    {latestPlan?.plan_markdown ? (
                      <Markdown className="max-w-none text-sm leading-7 [&_h1]:mt-0 [&_h1]:mb-2.5 [&_h1]:text-[15.5px] [&_h1]:leading-relaxed [&_h1]:font-semibold [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-sm [&_h3]:mt-4 [&_h3]:text-sm">
                        {latestPlan.plan_markdown}
                      </Markdown>
                    ) : (
                      <EmptyState title="暂无计划" />
                    )}
                  </Section>
                </div>
                {reviewDetail.status === "succeeded" || reviewDetail.status === "cancelled" || reviewDetail.status === "failed" ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/75 bg-muted/35 px-3.5 py-2.5 text-xs text-muted-foreground">
                    <span>
                      {reviewDetail.status === "succeeded"
                        ? "该归档评审已批准并应用完成。"
                        : reviewDetail.status === "cancelled"
                          ? "该归档评审已取消 / 拒绝。"
                          : "该归档评审执行失败，可按需重新规划。"}
                    </span>
                    {reviewDetail.status === "failed" ? (
                      <Button size="xs" variant="outline" onClick={() => replan.mutate()} disabled={replan.isPending}>
                        <RotateCcwIcon />重新规划
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  <>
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
                    <Inline>
                      <Button
                        size="sm"
                        onClick={() => sendFeedback.mutate()}
                        disabled={feedback.trim() === "" || sendFeedback.isPending}
                      >
                        <SendIcon />提交反馈
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => replan.mutate()} disabled={replan.isPending}>
                        <RotateCcwIcon />重新规划
                      </Button>
                      <Button
                        size="sm"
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
                      {canReject ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={async () => {
                            const ok = await confirm({
                              title: "拒绝 / 忽略该审阅单？",
                              description: "拒绝后该审阅单将标记为已取消，不会写入 wiki 页面。",
                              confirmLabel: "确认拒绝",
                            })
                            if (ok) reject.mutate()
                          }}
                          disabled={reject.isPending}
                        >
                          <XCircleIcon />拒绝 / 忽略
                        </Button>
                      ) : null}
                    </Inline>
                  </>
                )}
              </Stack>
            </Panel>
          ) : null}
        </Stack>
      )}
    </Page>
  )
}
