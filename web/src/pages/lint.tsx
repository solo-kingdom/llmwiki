import * as React from "react"
import { useNavigate, useSearchParams } from "react-router"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  FolderSyncIcon,
  Loader2Icon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react"
import { useConfirm } from "@/components/blocks/confirm"
import { Time } from "@/components/blocks/format"
import { notify } from "@/components/blocks/notify"
import { AppLink } from "@/components/blocks/router"
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { Actions, Body, Inline, Page, Panel, Row, Rows, ScrollRegion, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useAuth } from "@/context/auth-context"
import {
  createIngestSession,
  getArchiveTree,
  getLintReport,
  getMirrorTree,
  listDocuments,
  reconcileArchivesPlan,
} from "@/lib/api"
import {
  buildOrganizePromptForLintIssues,
  classifyLintIssueDomain,
  filterLintIssues,
  lintCodeLabel,
  lintDomainLabel,
  lintIssueKey,
  resolveLintIssueTargetUrl,
  summarizeLintIssues,
  type LintDomain,
  type LintFilterState,
} from "@/lib/lint-helpers"
import { withSpaceQuery } from "@/lib/space-route"
import type { ArchiveReconcilePlanResponse, LintIssue } from "@/types"

function parsePrefixes(raw: string): string[] | undefined {
  const parts = raw
    .split(/[,，\s]+/)
    .map((s) => s.trim().replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
  return parts.length > 0 ? parts : undefined
}

function ReconcileArchivesDialog({
  open,
  onOpenChange,
  onApplied,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onApplied: () => Promise<void>
}) {
  const confirm = useConfirm()
  const [prefixInput, setPrefixInput] = React.useState("")
  const [plan, setPlan] = React.useState<ArchiveReconcilePlanResponse | null>(null)

  const previewMut = useMutation({
    mutationFn: (rawPrefixes: string) => {
      const prefixes = parsePrefixes(rawPrefixes)
      return reconcileArchivesPlan(
        prefixes ? { dry_run: true, source_prefixes: prefixes } : { dry_run: true },
      )
    },
    onSuccess: (res) => setPlan(res),
    onError: (err: Error) => notify.error(err, "生成整理预演失败"),
  })

  const applyMut = useMutation({
    mutationFn: (rawPrefixes: string) => {
      const prefixes = parsePrefixes(rawPrefixes)
      return reconcileArchivesPlan(
        prefixes ? { dry_run: false, source_prefixes: prefixes } : { dry_run: false },
      )
    },
    onSuccess: async (res) => {
      setPlan(res)
      notify.success(`已完成对称整理，迁移 ${res.moved_count} 个档案文件`)
      await onApplied()
    },
    onError: (err: Error) => notify.error(err, "执行档案整理失败"),
  })

  const { mutate: runPreview } = previewMut
  React.useEffect(() => {
    if (open) {
      runPreview("")
    }
  }, [open, runPreview])

  const handleApply = async () => {
    if (!plan || plan.items.length === 0) return
    const ok = await confirm({
      title: `确认迁移 ${plan.items.length} 个档案文件？`,
      description: "将按关联 Wiki 知识域目录原子搬迁档案，自动补齐目录并同步重写 Wiki 引用路径。",
      confirmLabel: "执行迁移",
    })
    if (ok) applyMut.mutate(prefixInput)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>档案对称整理预演（reconcile-plan）</DialogTitle>
          <DialogDescription>
            扫描未跟踪或位于旧桶/非对称目录的档案文件，结合关联 Wiki 所在知识域目录推导目标路径。
          </DialogDescription>
        </DialogHeader>
        <Stack gap="md">
          <Inline gap="sm">
            <Input
              value={prefixInput}
              onChange={(e) => setPrefixInput(e.target.value)}
              placeholder="可选：限定源目录前缀（逗号分隔，如 inbox, uploads）"
              aria-label="源目录前缀筛选"
            />
            <Button
              size="sm"
              variant="outline"
              disabled={previewMut.isPending}
              onClick={() => previewMut.mutate(prefixInput)}
            >
              {previewMut.isPending ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}
              重新预演
            </Button>
          </Inline>

          {previewMut.isPending && !plan ? (
            <RowsSkeleton rows={4} />
          ) : plan ? (
            <Stack gap="sm">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Panel padding="md">
                  <div className="text-xs text-muted-foreground">扫描文件</div>
                  <div className="text-lg font-semibold tabular-nums">{plan.total_scanned}</div>
                </Panel>
                <Panel padding="md">
                  <div className="text-xs text-muted-foreground">建议迁移</div>
                  <div className="text-lg font-semibold tabular-nums text-primary">{plan.planned_count}</div>
                </Panel>
                <Panel padding="md">
                  <div className="text-xs text-muted-foreground">已跳过</div>
                  <div className="text-lg font-semibold tabular-nums text-muted-foreground">{plan.skipped.length}</div>
                </Panel>
                <Panel padding="md">
                  <div className="text-xs text-muted-foreground">路径冲突</div>
                  <div className="text-lg font-semibold tabular-nums text-destructive">{plan.conflicts.length}</div>
                </Panel>
              </div>

              {plan.items.length === 0 ? (
                <EmptyState
                  icon={<CheckCircle2Icon className="text-emerald-500" />}
                  title="暂无可自动迁移的档案"
                  description={
                    plan.skipped.length > 0
                      ? `已跳过 ${plan.skipped.length} 个文件（无关联对称 Wiki 目录或已处于对称目录）。`
                      : "当前空间档案目录结构已对齐。"
                  }
                />
              ) : (
                <div className="flex max-h-72 min-h-0 flex-col rounded-md border border-border">
                  <ScrollRegion name="reconcile-preview">
                    <Rows label="建议迁移清单">
                      {plan.items.map((item) => (
                        <Row key={item.file_id}>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
                              <span className="break-all text-muted-foreground">{item.from_path}</span>
                              <ArrowRightIcon className="size-3 shrink-0 text-primary" />
                              <span className="break-all font-medium text-foreground">{item.to_path}</span>
                            </div>
                            {item.linked_wiki_paths.length > 0 ? (
                              <div className="text-[11px] text-muted-foreground">
                                关联 Wiki：{item.linked_wiki_paths.slice(0, 3).join("、")}
                                {item.linked_wiki_paths.length > 3 ? ` 等 ${item.linked_wiki_paths.length} 篇` : ""}
                              </div>
                            ) : null}
                          </div>
                          <Badge variant="secondary" className="shrink-0 text-[11px]">
                            {item.reason}
                          </Badge>
                        </Row>
                      ))}
                    </Rows>
                  </ScrollRegion>
                </div>
              )}

              {plan.conflicts.length > 0 ? (
                <Panel padding="md">
                  <Stack gap="xs">
                    <div className="text-xs font-medium text-destructive">
                      检测到 {plan.conflicts.length} 处目标路径冲突（已跳过）：
                    </div>
                    {plan.conflicts.slice(0, 5).map((conflict) => (
                      <div key={conflict.file_id} className="font-mono text-[11px] text-muted-foreground">
                        {conflict.from_path} → {conflict.to_path}
                      </div>
                    ))}
                  </Stack>
                </Panel>
              ) : null}
            </Stack>
          ) : null}
        </Stack>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button
            disabled={!plan || plan.items.length === 0 || applyMut.isPending || !plan.dry_run}
            onClick={() => void handleApply()}
          >
            {applyMut.isPending ? <Loader2Icon className="animate-spin" /> : <FolderSyncIcon />}
            执行迁移 ({plan?.items.length ?? 0})
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function LintPage() {
  const { activeSpaceId, activeSpace, activeSpaceRole } = useAuth()
  const isReadOnly = activeSpaceRole === "r"
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const queryClient = useQueryClient()
  const urlCode = searchParams.get("code")?.trim() || "all"

  const [localFilters, setLocalFilters] = React.useState<Omit<LintFilterState, "code">>({
    severity: "all",
    domain: "all",
    query: "",
  })
  const filters: LintFilterState = React.useMemo(
    () => ({ ...localFilters, code: urlCode }),
    [localFilters, urlCode],
  )
  const [selectedKeys, setSelectedKeys] = React.useState<ReadonlySet<string>>(() => new Set())
  const [reconcileOpen, setReconcileOpen] = React.useState(false)

  const setCodeFilter = React.useCallback(
    (nextCode: string) => {
      const next = new URLSearchParams(searchParams)
      if (nextCode === "all") next.delete("code")
      else next.set("code", nextCode)
      setSearchParams(next, { replace: true })
    },
    [searchParams, setSearchParams],
  )

  const lintQuery = useQuery({
    queryKey: ["lint-report", activeSpaceId],
    queryFn: () => getLintReport(),
  })

  const docsQuery = useQuery({
    queryKey: ["lint-route-docs", activeSpaceId],
    queryFn: () => listDocuments({ source_kind: "wiki", archived: "include" }),
    staleTime: 60_000,
  })

  const archiveTreeQuery = useQuery({
    queryKey: ["archive-tree", activeSpaceId],
    queryFn: () => getArchiveTree(),
    staleTime: 60_000,
  })

  const mirrorTreeQuery = useQuery({
    queryKey: ["mirror-tree", activeSpaceId],
    queryFn: () => getMirrorTree(),
    enabled: Boolean(activeSpace?.mirror_enabled),
    staleTime: 60_000,
  })

  const report = lintQuery.data
  const issues = React.useMemo(() => report?.issues ?? [], [report?.issues])

  const indexedIssues = React.useMemo(
    () =>
      issues.map((issue, index) => ({
        key: lintIssueKey(issue, index),
        issue,
        domain: classifyLintIssueDomain(issue),
      })),
    [issues],
  )

  const summary = React.useMemo(() => summarizeLintIssues(issues), [issues])

  const distinctCodes = React.useMemo(() => {
    const counts = new Map<string, number>()
    for (const issue of issues) {
      counts.set(issue.code, (counts.get(issue.code) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  }, [issues])

  const filteredIndexed = React.useMemo(() => {
    const allowed = new Set(filterLintIssues(issues, filters))
    return indexedIssues.filter((entry) => allowed.has(entry.issue))
  }, [filters, indexedIssues, issues])

  const routeLookup = React.useMemo(() => {
    const mirrorItems = mirrorTreeQuery.data?.items ?? []
    return {
      documents: docsQuery.data ?? [],
      archiveFiles: archiveTreeQuery.data?.files ?? [],
      mirrorItems,
      spaceId: activeSpaceId,
    }
  }, [activeSpaceId, archiveTreeQuery.data?.files, docsQuery.data, mirrorTreeQuery.data?.items])

  const activeSelectedEntries = React.useMemo(
    () => filteredIndexed.filter((entry) => selectedKeys.has(entry.key)),
    [filteredIndexed, selectedKeys],
  )

  const allFilteredSelected =
    filteredIndexed.length > 0 && activeSelectedEntries.length === filteredIndexed.length

  const toggleIssue = (key: string, checked: boolean) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (checked) next.add(key)
      else next.delete(key)
      return next
    })
  }

  const toggleSelectAllFiltered = (checked: boolean) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      for (const entry of filteredIndexed) {
        if (checked) next.add(entry.key)
        else next.delete(entry.key)
      }
      return next
    })
  }

  const startOrganizeMut = useMutation({
    mutationFn: async (targetIssues: LintIssue[]) => {
      const title =
        targetIssues.length === 1
          ? `体检治理：${lintCodeLabel(targetIssues[0]!.code)}`
          : `体检治理（${targetIssues.length} 项问题）`
      const initialMessage = buildOrganizePromptForLintIssues(targetIssues)
      const res = await createIngestSession(title, "organize")
      return { sessionId: res.session.id, initialMessage }
    },
    onSuccess: ({ sessionId, initialMessage }) => {
      notify.success("已创建 AI 整理会话")
      navigate(withSpaceQuery(`/chat/${encodeURIComponent(sessionId)}`, activeSpaceId), {
        state: { initialMessage },
      })
    },
    onError: (err: Error) => notify.error(err, "创建整理会话失败"),
  })

  const hasActiveFilter =
    filters.severity !== "all" ||
    filters.domain !== "all" ||
    filters.code !== "all" ||
    filters.query.trim() !== ""

  const clearFilters = () => {
    setLocalFilters({ severity: "all", domain: "all", query: "" })
    if (searchParams.has("code")) {
      const next = new URLSearchParams(searchParams)
      next.delete("code")
      setSearchParams(next, { replace: true })
    }
  }

  return (
    <Page
      title="知识体检"
      icon={<ShieldCheckIcon className="llmwiki-tone-emerald" aria-hidden="true" />}
      layout="fill"
      primary={
        <Button
          size="sm"
          variant="outline"
          disabled={lintQuery.isFetching}
          onClick={() => void lintQuery.refetch()}
        >
          {lintQuery.isFetching ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}
          重新体检
        </Button>
      }
      actions={[
        ...(!isReadOnly
          ? [
              {
                label: "档案对称整理预演",
                icon: <FolderSyncIcon />,
                onSelect: () => setReconcileOpen(true),
              },
            ]
          : []),
      ]}
    >
      <ScrollRegion name="main">
        <Body width="full" align="start">
          {lintQuery.isLoading ? (
            <RowsSkeleton rows={8} />
          ) : lintQuery.isError ? (
            <ErrorState error={lintQuery.error} onRetry={() => void lintQuery.refetch()} />
          ) : (
            <Stack gap="md">
              {/* Top KPI Strip */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <Panel padding="md">
                  <button
                    type="button"
                    className="w-full text-left"
                    onClick={() =>
                      setLocalFilters((f) => ({
                        ...f,
                        severity: f.severity === "error" ? "all" : "error",
                      }))
                    }
                  >
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>错误</span>
                      <AlertCircleIcon className="size-3.5 text-destructive" />
                    </div>
                    <div className="mt-1 text-2xl font-semibold tabular-nums text-destructive">
                      {summary.errors}
                    </div>
                  </button>
                </Panel>
                <Panel padding="md">
                  <button
                    type="button"
                    className="w-full text-left"
                    onClick={() =>
                      setLocalFilters((f) => ({
                        ...f,
                        severity: f.severity === "warning" ? "all" : "warning",
                      }))
                    }
                  >
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>警告</span>
                      <AlertTriangleIcon className="size-3.5 llmwiki-tone-amber" />
                    </div>
                    <div className="mt-1 text-2xl font-semibold tabular-nums">{summary.warnings}</div>
                  </button>
                </Panel>
                {(["wiki", "archives", "mirror"] as LintDomain[]).map((domain) => (
                  <Panel key={domain} padding="md">
                    <button
                      type="button"
                      className="w-full text-left"
                      onClick={() =>
                        setLocalFilters((f) => ({
                          ...f,
                          domain: f.domain === domain ? "all" : domain,
                        }))
                      }
                    >
                      <div className="text-xs text-muted-foreground">
                        {domain === "wiki" ? "Wiki 问题" : `${lintDomainLabel(domain)}问题`}
                      </div>
                      <div className="mt-1 text-2xl font-semibold tabular-nums">
                        {summary.byDomain[domain]}
                      </div>
                    </button>
                  </Panel>
                ))}
              </div>

              {report ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <Inline gap="sm" wrap>
                    <span>活跃页：{report.stats.active}</span>
                    <span>·</span>
                    <span>已归档：{report.stats.archived}</span>
                    <span>·</span>
                    <span>逾期复审：{report.stats.review_overdue}</span>
                  </Inline>
                  <span>
                    上次体检：<Time value={report.checked_at} mode="datetime" />
                  </span>
                </div>
              ) : null}

              {/* Multi-filter bar */}
              <Panel padding="md">
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={filters.severity}
                    onValueChange={(v) =>
                      setLocalFilters((f) => ({ ...f, severity: v as LintFilterState["severity"] }))
                    }
                  >
                    <SelectTrigger aria-label="按严重度筛选" className="w-34">
                      <SelectValue placeholder="严重度" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">全部严重度</SelectItem>
                      <SelectItem value="error">错误</SelectItem>
                      <SelectItem value="warning">警告</SelectItem>
                    </SelectContent>
                  </Select>

                  <Select
                    value={filters.domain}
                    onValueChange={(v) =>
                      setLocalFilters((f) => ({ ...f, domain: v as LintFilterState["domain"] }))
                    }
                  >
                    <SelectTrigger aria-label="按域筛选" className="w-28">
                      <SelectValue placeholder="所属域" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">全部域</SelectItem>
                      <SelectItem value="wiki">Wiki</SelectItem>
                      <SelectItem value="archives">档案</SelectItem>
                      <SelectItem value="mirror">蓝图</SelectItem>
                    </SelectContent>
                  </Select>

                  <Select
                    value={filters.code}
                    onValueChange={setCodeFilter}
                  >
                    <SelectTrigger aria-label="按问题码筛选" className="w-48">
                      <SelectValue placeholder="全部问题类型" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">全部问题类型</SelectItem>
                      {filters.code !== "all" && !distinctCodes.some(([code]) => code === filters.code) ? (
                        <SelectItem value={filters.code}>
                          {lintCodeLabel(filters.code)} (0)
                        </SelectItem>
                      ) : null}
                      {distinctCodes.map(([code, count]) => (
                        <SelectItem key={code} value={code}>
                          {lintCodeLabel(code)} ({count})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  <div className="relative min-w-48 flex-1">
                    <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={filters.query}
                      onChange={(e) => setLocalFilters((f) => ({ ...f, query: e.target.value }))}
                      placeholder="按路径、错误码或说明筛选…"
                      aria-label="筛选体检问题"
                      className="pl-8"
                    />
                  </div>

                  {hasActiveFilter ? (
                    <Button size="sm" variant="ghost" onClick={clearFilters}>
                      <XIcon />清除筛选
                    </Button>
                  ) : null}
                </div>
              </Panel>

              {/* Bulk selection & AI organize action bar */}
              {filteredIndexed.length > 0 ? (
                <Panel padding="md">
                  <Actions align="between">
                    <Inline gap="sm">
                      <Checkbox
                        id="lint-select-all"
                        checked={allFilteredSelected}
                        onCheckedChange={(checked) => toggleSelectAllFiltered(checked === true)}
                        aria-label="全选当前筛选结果"
                      />
                      <label htmlFor="lint-select-all" className="cursor-pointer text-xs text-muted-foreground">
                        {activeSelectedEntries.length > 0
                          ? `已选择 ${activeSelectedEntries.length} / ${filteredIndexed.length} 条问题`
                          : `共 ${filteredIndexed.length} 条问题（可勾选多条发起 AI 整理）`}
                      </label>
                    </Inline>
                    {activeSelectedEntries.length > 0 ? (
                      <Actions align="end">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setSelectedKeys(new Set())}
                        >
                          清空选择
                        </Button>
                        {!isReadOnly ? (
                          <Button
                            size="sm"
                            disabled={startOrganizeMut.isPending}
                            onClick={() =>
                              startOrganizeMut.mutate(activeSelectedEntries.map((e) => e.issue))
                            }
                          >
                            {startOrganizeMut.isPending ? (
                              <Loader2Icon className="animate-spin" />
                            ) : (
                              <SparklesIcon />
                            )}
                            发起 AI 整理会话 ({activeSelectedEntries.length})
                          </Button>
                        ) : null}
                      </Actions>
                    ) : null}
                  </Actions>
                </Panel>
              ) : null}

              {/* Issue list */}
              {issues.length === 0 ? (
                <EmptyState
                  icon={<CheckCircle2Icon className="text-emerald-500" />}
                  title="体检全部通过"
                  description="当前空间 Wiki、档案库与系统蓝图未发现死链、悬空引用或规范告警。"
                />
              ) : filteredIndexed.length === 0 ? (
                <EmptyState
                  title="没有符合筛选条件的体检问题"
                  action={
                    <Button size="sm" variant="outline" onClick={clearFilters}>
                      重置筛选
                    </Button>
                  }
                />
              ) : (
                <Panel padding="none">
                  <Rows label="体检问题列表">
                    {filteredIndexed.map((entry) => {
                      const { issue, key, domain } = entry
                      const checked = selectedKeys.has(key)
                      const targetUrl = resolveLintIssueTargetUrl(issue, routeLookup)
                      return (
                        <Row key={key}>
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(val) => toggleIssue(key, val === true)}
                            aria-label={`选择问题 ${issue.path}`}
                            className="mt-0.5 shrink-0"
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant={issue.severity === "error" ? "destructive" : "outline"}>
                                {issue.severity === "error" ? "ERROR" : "WARN"}
                              </Badge>
                              <Badge variant="secondary">{lintDomainLabel(domain)}</Badge>
                              <Badge variant="outline" className="font-mono text-[11px]">
                                {lintCodeLabel(issue.code)}
                              </Badge>
                              <span className="break-all font-mono text-xs text-muted-foreground">
                                {issue.path}
                                {issue.line ? `:${issue.line}` : ""}
                              </span>
                            </div>
                            <div className="text-sm text-foreground">{issue.message}</div>
                          </div>
                          <div className="shrink-0">
                            <Inline gap="xs">
                              {targetUrl ? (
                                <Button asChild size="xs" variant="outline">
                                  <AppLink to={targetUrl}>
                                    <ExternalLinkIcon />直达
                                  </AppLink>
                                </Button>
                              ) : null}
                              {!isReadOnly ? (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  disabled={startOrganizeMut.isPending}
                                  onClick={() => startOrganizeMut.mutate([issue])}
                                >
                                  <SparklesIcon />治理
                                </Button>
                              ) : null}
                            </Inline>
                          </div>
                        </Row>
                      )
                    })}
                  </Rows>
                </Panel>
              )}
            </Stack>
          )}
        </Body>
      </ScrollRegion>

      <ReconcileArchivesDialog
        open={reconcileOpen}
        onOpenChange={setReconcileOpen}
        onApplied={async () => {
          await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
          await queryClient.invalidateQueries({ queryKey: ["lint-report"] })
        }}
      />
    </Page>
  )
}
