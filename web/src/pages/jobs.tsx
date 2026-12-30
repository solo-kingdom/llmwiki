import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useSearchParams } from "react-router"
import type { ColumnDef } from "@tanstack/react-table"
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangleIcon,
  BanIcon,
  CheckCircle2Icon,
  FileTextIcon,
  FileUpIcon,
  GlobeIcon,
  ListIcon,
  Loader2Icon,
  MessageSquareIcon,
  PackageXIcon,
  RotateCcwIcon,
  SearchIcon,
  WrenchIcon,
  XCircleIcon,
} from "lucide-react"
import { cn } from "cn"
import { useConfirm } from "@/components/blocks/confirm"
import { DataTable } from "@/components/blocks/data-table"
import { Id, Num, Time } from "@/components/blocks/format"
import { notify } from "@/components/blocks/notify"
import { AppLink } from "@/components/blocks/router"
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { StatusBadge } from "@/components/blocks/status-badge"
import { Inline, Page, Panel, Properties, Row, Rows, ScrollRegion, Stack, Toolbar } from "@/components/blocks/surfaces"
import { Button } from "@/components/ui/button"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { useAuth } from "@/context/auth-context"
import {
  cancelIngestJob,
  dismissIngestJob,
  dismissIngestJobsBatch,
  getIngestJob,
  getIngestJobEvents,
  listIngestJobs,
  retryIngestJob,
} from "@/lib/api"
import {
  isActiveJobStatus,
  jobDetailQueryKey,
  jobDetailRefetchInterval,
  jobEventsQueryKey,
  parseJobStatusParam,
  shouldFetchFinalJobEvents,
  type JobStatusFilter,
} from "@/lib/jobs"
import type { IngestJob, IngestJobStatusCounts } from "@/types"

const PAGE_SIZE = 50

const EMPTY_COUNTS: IngestJobStatusCounts = {
  queued: 0,
  running: 0,
  succeeded: 0,
  failed: 0,
  cancelled: 0,
  superseded: 0,
  dismissed: 0,
}

const INPUT_TYPES = [
  { value: "all", label: "全部类型" },
  { value: "text", label: "文本" },
  { value: "upload", label: "上传" },
  { value: "file", label: "文件" },
  { value: "conversation", label: "对话" },
  { value: "session_archive", label: "会话归档" },
  { value: "archive_create", label: "档案新增同步" },
  { value: "archive_update", label: "档案更新同步" },
  { value: "review_plan", label: "审阅计划" },
  { value: "review_apply", label: "审阅应用" },
  { value: "auto_cluster", label: "自动聚类" },
  { value: "rollback", label: "回滚" },
] as const

function useDebounced(value: string, delay: number): string {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay)
    return () => window.clearTimeout(timer)
  }, [value, delay])
  return debounced
}

function JobSourceIcon({ inputType }: { inputType: string }) {
  const kind = inputType.toLowerCase()
  if (kind === "url" || kind === "web") {
    return <span className="llmwiki-icon-chip llmwiki-icon-chip--sky" aria-hidden="true"><GlobeIcon /></span>
  }
  if (kind === "file" || kind === "upload" || kind === "archive_create" || kind === "archive_update") {
    return <span className="llmwiki-icon-chip llmwiki-icon-chip--emerald" aria-hidden="true"><FileUpIcon /></span>
  }
  if (kind === "session" || kind === "chat" || kind === "conversation" || kind === "session_archive") {
    return <span className="llmwiki-icon-chip llmwiki-icon-chip--violet" aria-hidden="true"><MessageSquareIcon /></span>
  }
  return <span className="llmwiki-icon-chip llmwiki-icon-chip--amber" aria-hidden="true"><FileTextIcon /></span>
}

function JobDetail({ spaceId, jobId, onClose }: { spaceId: string; jobId: string; onClose: () => void }) {
  const queryClient = useQueryClient()
  const jobQuery = useQuery({
    queryKey: jobDetailQueryKey(spaceId, jobId),
    queryFn: () => getIngestJob(jobId),
    refetchInterval: (query) => jobDetailRefetchInterval(query.state.data?.job.status, 2000),
  })
  const jobStatus = jobQuery.data?.job.status
  const eventsQuery = useQuery({
    queryKey: jobEventsQueryKey(spaceId, jobId),
    queryFn: () => getIngestJobEvents(jobId),
    enabled: jobQuery.data?.job !== undefined,
    refetchInterval: () => jobDetailRefetchInterval(jobStatus, 2000),
  })

  const prevStatusRef = useRef<string | undefined>(undefined)
  const finalEventsFetchedRef = useRef(false)

  useEffect(() => {
    prevStatusRef.current = undefined
    finalEventsFetchedRef.current = false
  }, [spaceId, jobId])

  useEffect(() => {
    const prevStatus = prevStatusRef.current
    prevStatusRef.current = jobStatus
    if (shouldFetchFinalJobEvents(prevStatus, jobStatus) && !finalEventsFetchedRef.current) {
      finalEventsFetchedRef.current = true
      void queryClient.invalidateQueries({ queryKey: jobEventsQueryKey(spaceId, jobId) })
      void queryClient.invalidateQueries({ queryKey: ["ingest-jobs", spaceId] })
    } else if (isActiveJobStatus(jobStatus)) {
      finalEventsFetchedRef.current = false
    }
  }, [jobStatus, queryClient, spaceId, jobId])

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["ingest-jobs", spaceId] })
    void queryClient.invalidateQueries({ queryKey: jobDetailQueryKey(spaceId, jobId) })
    void queryClient.invalidateQueries({ queryKey: jobEventsQueryKey(spaceId, jobId) })
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] })
  }

  const retry = useMutation({
    mutationFn: () => retryIngestJob(jobId),
    onSuccess: () => { notify.success("已重新排队"); invalidate() },
    onError: (error: Error) => notify.error(error),
  })
  const cancel = useMutation({
    mutationFn: () => cancelIngestJob(jobId),
    onSuccess: () => { notify.success("已取消"); invalidate() },
    onError: (error: Error) => notify.error(error),
  })
  const dismiss = useMutation({
    mutationFn: () => dismissIngestJob(jobId, { status: "dismissed" }),
    onSuccess: () => { notify.success("已忽略该失败任务"); invalidate() },
    onError: (error: Error) => notify.error(error),
  })

  const job = jobQuery.data?.job
  const events = eventsQuery.data?.events ?? []
  const running = job?.status === "running" || job?.status === "queued"
  const canRetry = job?.status === "failed" || job?.status === "cancelled"

  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose() }}>
      <SheetContent side="right" className="w-full data-[side=right]:sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>任务详情</SheetTitle>
          <SheetDescription>{job?.source_path || jobId}</SheetDescription>
        </SheetHeader>
        <ScrollRegion name="sheet" label="任务详情">
          <Stack gap="md">
            {jobQuery.isError ? (
              <ErrorState error={jobQuery.error} onRetry={() => void jobQuery.refetch()} />
            ) : jobQuery.isLoading ? (
              <RowsSkeleton rows={6} />
            ) : job !== undefined ? (
              <>
                {(job.remediation || job.missing_dependency) ? (
                  <div className="llmwiki-job-remediation" role="note" aria-label="修复指引">
                    <div className="llmwiki-job-remediation-head">
                      <WrenchIcon className="size-4 shrink-0 llmwiki-tone-amber" aria-hidden="true" />
                      <span>修复指引</span>
                    </div>
                    {job.missing_dependency ? (
                      <div className="llmwiki-job-missing-dep">
                        <PackageXIcon className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
                        <span>缺失依赖：</span>
                        <code className="font-mono text-xs text-foreground">{job.missing_dependency}</code>
                      </div>
                    ) : null}
                    {job.remediation ? (
                      <p className="text-xs leading-relaxed text-foreground whitespace-pre-wrap">{job.remediation}</p>
                    ) : null}
                  </div>
                ) : null}

                <Properties
                  items={[
                    {
                      label: "状态",
                      value: <StatusBadge status={job.status} />,
                    },
                    { label: "Job ID", value: job.id, mono: true },
                    { label: "来源", value: job.source_path || "—", mono: true },
                    { label: "类型", value: job.input_type },
                    { label: "重试", value: `${job.retries} / ${job.max_retries}` },
                    job.error_code !== "" ? { label: "错误码", value: job.error_code, mono: true } : null,
                    job.missing_dependency !== "" ? { label: "缺失依赖", value: job.missing_dependency, mono: true } : null,
                    job.error_message !== "" ? { label: "错误详情", value: job.error_message } : null,
                    job.result_summary !== "" ? { label: "结果", value: job.result_summary } : null,
                    { label: "创建", value: <Time value={job.created_at} mode="datetime" /> },
                    { label: "更新", value: <Time value={job.updated_at} mode="datetime" /> },
                  ]}
                />

                <Inline gap="sm" wrap>
                  <Button size="sm" variant="outline" disabled={!canRetry || retry.isPending} onClick={() => retry.mutate()}>
                    <RotateCcwIcon />重试
                  </Button>
                  {canRetry ? (
                    <Button size="sm" variant="ghost" disabled={dismiss.isPending} onClick={() => dismiss.mutate()}>
                      <BanIcon />忽略
                    </Button>
                  ) : null}
                  <Button size="sm" variant="ghost" disabled={!running || cancel.isPending} onClick={() => cancel.mutate()}>
                    <XCircleIcon />取消
                  </Button>
                </Inline>

                <Panel title="事件" padding="none">
                  {eventsQuery.isLoading ? (
                    <RowsSkeleton rows={3} />
                  ) : eventsQuery.isError ? (
                    <ErrorState error={eventsQuery.error} onRetry={() => void eventsQuery.refetch()} />
                  ) : events.length === 0 ? (
                    <EmptyState title="暂无事件" />
                  ) : (
                    <Rows label="任务事件">
                      {events.map((event) => (
                        <Row key={event.id}>
                          <Stack gap="xs">
                            <span className="text-xs text-muted-foreground">
                              <Inline gap="sm">
                                <Time value={event.created_at} mode="datetime" />
                                <span>{event.step}</span>
                                <span>·</span>
                                <span>{event.phase}</span>
                              </Inline>
                            </span>
                            <span className="text-sm">{event.message}</span>
                          </Stack>
                        </Row>
                      ))}
                    </Rows>
                  )}
                </Panel>
              </>
            ) : null}
          </Stack>
        </ScrollRegion>
      </SheetContent>
    </Sheet>
  )
}

function StatusFilterButton({
  label,
  count,
  tone,
  pressed,
  onClick,
  children,
}: {
  label: string
  count: number
  tone: "muted" | "sky" | "emerald" | "rose" | "amber"
  pressed: boolean
  onClick: () => void
  children: ReactNode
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

export function JobsPage() {
  const { activeSpaceId } = useAuth()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const [searchParams, setSearchParams] = useSearchParams()
  const selectedId = searchParams.get("job")?.trim() ?? ""
  const status = parseJobStatusParam(searchParams.get("status"))

  const [search, setSearch] = useState("")
  const [inputType, setInputType] = useState("all")
  const [page, setPage] = useState(1)
  const debounced = useDebounced(search.trim(), 300)
  const prevSpaceIdRef = useRef(activeSpaceId)

  useEffect(() => {
    if (prevSpaceIdRef.current === activeSpaceId) return
    prevSpaceIdRef.current = activeSpaceId
    setPage(1)
    if (searchParams.has("job")) {
      const next = new URLSearchParams(searchParams)
      next.delete("job")
      setSearchParams(next, { replace: true })
    }
  }, [activeSpaceId, searchParams, setSearchParams])

  const setSelectedJob = (jobId: string) => {
    const next = new URLSearchParams(searchParams)
    if (jobId) next.set("job", jobId)
    else next.delete("job")
    setSearchParams(next, { replace: true })
  }

  const setStatusParam = (nextStatus: JobStatusFilter) => {
    const next = new URLSearchParams(searchParams)
    if (nextStatus) next.set("status", nextStatus)
    else next.delete("status")
    setSearchParams(next, { replace: true })
    setPage(1)
  }

  const chooseStatus = (next: JobStatusFilter) => {
    setStatusParam(status === next ? "" : next)
  }

  const jobsQuery = useQuery({
    queryKey: ["ingest-jobs", activeSpaceId, status, inputType, debounced, page],
    queryFn: () => listIngestJobs({
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
      ...(status !== "" ? { status } : {}),
      ...(inputType !== "all" ? { inputType } : {}),
      ...(debounced !== "" ? { q: debounced } : {}),
    }),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => {
      const counts = query.state.data?.counts
      if (counts === undefined) return false
      return counts.queued + counts.running > 0 ? 3000 : false
    },
  })

  const invalidateJobs = () => {
    void queryClient.invalidateQueries({ queryKey: ["ingest-jobs"] })
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] })
  }

  const quickRetry = useMutation({
    mutationFn: (id: string) => retryIngestJob(id),
    onSuccess: () => {
      notify.success("已重新排队")
      invalidateJobs()
    },
    onError: (error: Error) => notify.error(error, "重试失败"),
  })

  const quickDismiss = useMutation({
    mutationFn: (id: string) => dismissIngestJob(id, { status: "dismissed" }),
    onSuccess: () => {
      notify.success("已忽略该任务")
      invalidateJobs()
    },
    onError: (error: Error) => notify.error(error, "忽略失败"),
  })

  const batchDismissFailed = useMutation({
    mutationFn: () => dismissIngestJobsBatch({ all_failed: true, status: "dismissed" }),
    onSuccess: (res) => {
      notify.success(`已批量忽略 ${res.updated} 条失败任务`)
      invalidateJobs()
    },
    onError: (error: Error) => notify.error(error, "批量忽略失败"),
  })

  const columns = useMemo<ColumnDef<IngestJob, unknown>[]>(() => [
    {
      accessorKey: "source_path",
      header: "来源",
      meta: { kind: "primary" },
      cell: ({ row }) => {
        const job = row.original
        const hasError = job.status === "failed" && job.error_message.trim() !== ""
        return (
          <span className="llmwiki-cell-lead">
            <JobSourceIcon inputType={job.input_type} />
            <div className="min-w-0 flex-1">
              <div className="truncate" title={job.source_path || undefined}>{job.source_path || "—"}</div>
              {hasError ? (
                <div
                  className="flex min-w-0 items-center gap-1 truncate text-xs text-destructive"
                  title={job.error_message}
                >
                  <AlertTriangleIcon className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{job.error_message}</span>
                </div>
              ) : null}
            </div>
          </span>
        )
      },
    },
    {
      accessorKey: "status",
      header: "状态",
      meta: { kind: "status" },
      cell: ({ getValue }) => (
        <Inline gap="xs">
          <StatusBadge status={getValue<string>()} />
        </Inline>
      ),
    },
    { accessorKey: "id", header: "Job", meta: { kind: "id", priority: 3 }, cell: ({ getValue }) => <Id value={getValue<string>()} /> },
    { accessorKey: "input_type", header: "类型", meta: { kind: "text", priority: 2 } },
    { accessorKey: "retries", header: "重试", meta: { kind: "number", priority: 2 }, cell: ({ getValue }) => <Num value={getValue<number>()} /> },
    { accessorKey: "updated_at", header: "更新于", meta: { kind: "time" }, cell: ({ getValue }) => <Time value={getValue<string>()} /> },
    {
      id: "actions",
      header: "",
      meta: { kind: "actions" },
      cell: ({ row }) => {
        const job = row.original
        const actionable = job.status === "failed" || job.status === "cancelled"
        if (!actionable) return null
        return (
          <Inline gap="xs">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              title="重试任务"
              aria-label={`重试任务 ${job.source_path || job.id}`}
              disabled={quickRetry.isPending}
              onClick={(event) => {
                event.stopPropagation()
                quickRetry.mutate(job.id)
              }}
            >
              <RotateCcwIcon />
              <span className="hidden @3xl/table:inline">重试</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              title="忽略任务"
              aria-label={`忽略任务 ${job.source_path || job.id}`}
              disabled={quickDismiss.isPending}
              onClick={(event) => {
                event.stopPropagation()
                quickDismiss.mutate(job.id)
              }}
            >
              <BanIcon />
              <span className="hidden @3xl/table:inline">忽略</span>
            </Button>
          </Inline>
        )
      },
    },
  ], [quickRetry, quickDismiss])

  const counts = jobsQuery.data?.counts ?? EMPTY_COUNTS
  const jobs = jobsQuery.data?.jobs ?? []
  const total = jobsQuery.data?.total ?? 0
  const settledCount = (counts.superseded ?? 0) + (counts.dismissed ?? 0)
  const knownTotal = counts.queued + counts.running + counts.succeeded + counts.failed + counts.cancelled + settledCount
  const activeCount = counts.queued + counts.running
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const effectivePage = jobsQuery.data !== undefined && !jobsQuery.isPlaceholderData ? Math.min(page, lastPage) : page

  return (
    <Page
      title="摄入任务"
      layout="fill"
      actions={[{ label: "刷新", icon: <RotateCcwIcon />, iconOnly: true, onSelect: () => { void jobsQuery.refetch() } }]}
      toolbar={
        <Toolbar
          end={
            counts.failed > 0 ? (
              <Button
                size="sm"
                variant="outline"
                disabled={batchDismissFailed.isPending}
                onClick={async () => {
                  const ok = await confirm({
                    title: `批量忽略全部 ${counts.failed} 条失败任务？`,
                    description: "这些失败任务将移入「已收口（dismissed）」状态，不再出现在失败告警中，历史事件仍会保留。",
                    confirmLabel: "批量忽略失败",
                    destructive: true,
                  })
                  if (ok) batchDismissFailed.mutate()
                }}
              >
                <BanIcon />
                批量忽略失败 ({counts.failed})
              </Button>
            ) : undefined
          }
        >
          <InputGroup className="h-7 w-48 max-w-full sm:w-56">
            <InputGroupAddon><SearchIcon /></InputGroupAddon>
            <InputGroupInput
              aria-label="搜索任务"
              placeholder="搜索来源或 Job ID"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                setPage(1)
              }}
            />
          </InputGroup>
          <Select
            value={inputType}
            onValueChange={(value) => {
              setInputType(value)
              setPage(1)
            }}
          >
            <SelectTrigger size="sm" aria-label="按类型筛选"><SelectValue /></SelectTrigger>
            <SelectContent>
              {INPUT_TYPES.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </Toolbar>
      }
    >
      <div className="llmwiki-jobs-shell">
        {jobsQuery.data !== undefined ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="llmwiki-stat-pills" role="group" aria-label="按状态筛选">
              <StatusFilterButton label="全部" count={knownTotal} tone="muted" pressed={status === ""} onClick={() => setStatusParam("")}>
                <ListIcon aria-hidden="true" />
              </StatusFilterButton>
              <StatusFilterButton label="运行中" count={activeCount} tone="sky" pressed={status === "queued,running"} onClick={() => chooseStatus("queued,running")}>
                <Loader2Icon className={counts.running > 0 ? "animate-spin" : undefined} aria-hidden="true" />
              </StatusFilterButton>
              <StatusFilterButton label="成功" count={counts.succeeded} tone="emerald" pressed={status === "succeeded"} onClick={() => chooseStatus("succeeded")}>
                <CheckCircle2Icon aria-hidden="true" />
              </StatusFilterButton>
              <StatusFilterButton label="失败" count={counts.failed} tone="rose" pressed={status === "failed"} onClick={() => chooseStatus("failed")}>
                <XCircleIcon aria-hidden="true" />
              </StatusFilterButton>
              <StatusFilterButton label="已取消" count={counts.cancelled} tone="amber" pressed={status === "cancelled"} onClick={() => chooseStatus("cancelled")}>
                <BanIcon aria-hidden="true" />
              </StatusFilterButton>
              {settledCount > 0 ? (
                <StatusFilterButton label="已收口" count={settledCount} tone="muted" pressed={status === "superseded,dismissed"} onClick={() => chooseStatus("superseded,dismissed")}>
                  <CheckCircle2Icon aria-hidden="true" />
                </StatusFilterButton>
              ) : null}
            </span>
          </div>
        ) : null}
        {jobsQuery.isError ? (
          <ErrorState error={jobsQuery.error} onRetry={() => void jobsQuery.refetch()} />
        ) : jobsQuery.isLoading ? (
          <RowsSkeleton rows={6} />
        ) : jobs.length === 0 ? (
          <EmptyState
            title={knownTotal === 0 ? "还没有摄入任务" : "没有匹配的任务"}
            description={knownTotal === 0 ? "从对话或文本创建摄入后，任务会显示在这里。" : "没有符合当前状态、类型或关键词的任务。"}
            action={knownTotal === 0 ? <Button variant="outline" asChild><AppLink to="/chat">去创建摄入</AppLink></Button> : undefined}
          />
        ) : (
          <div data-surface="panel" className="llmwiki-jobs-table-frame">
            <ScrollRegion name="jobs" label="摄入任务">
              <DataTable
                frame="flush"
                label="摄入任务"
                columns={columns}
                data={jobs}
                getRowId={(job) => job.id}
                onSelect={(job) => setSelectedJob(job.id)}
                selectedId={selectedId === "" ? undefined : selectedId}
                paging={{
                  mode: "pages",
                  page: effectivePage,
                  pageSize: PAGE_SIZE,
                  total,
                  onPage: setPage,
                  loading: jobsQuery.isFetching,
                }}
              />
            </ScrollRegion>
          </div>
        )}
      </div>
      {selectedId !== "" ? (
        <JobDetail
          key={`${activeSpaceId}:${selectedId}`}
          spaceId={activeSpaceId}
          jobId={selectedId}
          onClose={() => setSelectedJob("")}
        />
      ) : null}
    </Page>
  )
}
