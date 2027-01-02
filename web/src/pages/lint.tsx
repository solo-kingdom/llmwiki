import * as React from "react"
import { useNavigate, useSearchParams } from "react-router"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  DatabaseIcon,
  ExternalLinkIcon,
  FileQuestionIcon,
  FolderKanbanIcon,
  FolderSyncIcon,
  InfoIcon,
  Loader2Icon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  SparklesIcon,
  WrenchIcon,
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
  getLintHistory,
  getLintReport,
  getLintSummary,
  getOvercrowdedFolders,
  getStalePages,
  getUncitedSources,
  reconcileArchivesPlan,
  runLintFix,
  triggerReindex,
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
import type { ArchiveReconcilePlanResponse, LintFixResponse, LintFixRule, LintIssue } from "@/types"

const LINT_FIX_RULE_LABELS: Record<LintFixRule, string> = {
  clean_dead_reference_entries: "清理死链/归档尾部引用",
  fill_confidence: "补齐默认 confidence",
  extract_description: "首段提取 description",
  clear_verified_stale: "清除已核实页 stale_since",
}

function LintFixDialog({
  open,
  onOpenChange,
  onApplied,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onApplied: () => Promise<void>
}) {
  const confirm = useConfirm()
  const [preview, setPreview] = React.useState<LintFixResponse | null>(null)

  const previewMut = useMutation({
    mutationFn: () => runLintFix({ dry_run: true }),
    onSuccess: (res) => setPreview(res),
    onError: (err: Error) => notify.error(err, "生成确定性修复预演失败"),
  })

  const applyMut = useMutation({
    mutationFn: () => runLintFix({ dry_run: false }),
    onSuccess: async (res) => {
      setPreview(res)
      notify.success(`已完成 ${res.total_fixes} 项确定性修复（涉及 ${res.affected_documents} 页）`)
      await onApplied()
    },
    onError: (err: Error) => notify.error(err, "执行确定性修复失败"),
  })

  const { mutate: runPreview } = previewMut
  React.useEffect(() => {
    if (open) runPreview()
  }, [open, runPreview])

  const handleApply = async () => {
    if (!preview || preview.total_fixes === 0) return
    const ok = await confirm({
      title: `确认执行 ${preview.total_fixes} 项确定性修复？`,
      description: `将在单个原子变更集中更新 ${preview.affected_documents} 篇页面，并同步刷新引用与体检报告。`,
      confirmLabel: "执行修复",
    })
    if (ok) applyMut.mutate()
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>确定性一键修复预演</DialogTitle>
          <DialogDescription>
            仅执行高确定性机械修复（清理死链尾部引用、补齐默认 confidence、首段提取 description、清除已核实页 stale_since），所有改动单事务提交且可回滚。
          </DialogDescription>
        </DialogHeader>
        <Stack gap="md">
          {previewMut.isPending && !preview ? (
            <RowsSkeleton rows={4} />
          ) : preview ? (
            <Stack gap="sm">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {(Object.keys(LINT_FIX_RULE_LABELS) as LintFixRule[]).map((rule) => (
                  <Panel key={rule} padding="md">
                    <div className="text-xs text-muted-foreground">{LINT_FIX_RULE_LABELS[rule]}</div>
                    <div className="text-lg font-semibold tabular-nums">{preview.by_rule[rule] ?? 0}</div>
                  </Panel>
                ))}
              </div>
              {preview.items.length === 0 ? (
                <EmptyState
                  icon={<CheckCircle2Icon className="text-emerald-500" />}
                  title="无需确定性修复"
                  description="当前空间未发现可自动机械修复的元数据、过时标记或尾部死链引用。"
                />
              ) : (
                <div className="flex max-h-72 min-h-0 flex-col rounded-md border border-border">
                  <ScrollRegion name="lint-fix-preview">
                    <Rows label="修复预览明细">
                      {preview.items.slice(0, 100).map((item, idx) => (
                        <Row key={`${item.document_id}-${item.rule}-${idx}`}>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant="outline" className="text-[11px]">
                                {LINT_FIX_RULE_LABELS[item.rule]}
                              </Badge>
                              <span className="break-all font-mono text-xs text-muted-foreground">
                                {item.relative_path}
                              </span>
                            </div>
                            <div className="text-xs text-foreground">{item.summary}</div>
                            {item.before || item.after ? (
                              <div className="font-mono text-[11px] text-muted-foreground">
                                {item.before ?? ""} → {item.after ?? ""}
                              </div>
                            ) : null}
                          </div>
                        </Row>
                      ))}
                    </Rows>
                  </ScrollRegion>
                </div>
              )}
            </Stack>
          ) : null}
        </Stack>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button
            variant="outline"
            disabled={previewMut.isPending}
            onClick={() => previewMut.mutate()}
          >
            {previewMut.isPending ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}
            重新预演
          </Button>
          <Button
            disabled={!preview || preview.total_fixes === 0 || applyMut.isPending || !preview.dry_run}
            onClick={() => void handleApply()}
          >
            {applyMut.isPending ? <Loader2Icon className="animate-spin" /> : <WrenchIcon />}
            执行修复 ({preview?.total_fixes ?? 0})
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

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

const LINT_PAGE_SIZE = 50

function parseSeverityParam(raw: string | null): LintFilterState["severity"] {
  if (raw === "error" || raw === "warning" || raw === "info") return raw
  return "all"
}

function parseDomainParam(raw: string | null): LintFilterState["domain"] {
  if (raw === "wiki" || raw === "archives" || raw === "mirror") return raw
  return "all"
}

type LintWorkbenchTab = "issues" | "stale" | "uncited" | "overcrowded"

function parseTabParam(raw: string | null): LintWorkbenchTab {
  if (raw === "stale" || raw === "uncited" || raw === "overcrowded") return raw
  return "issues"
}

export function LintPage() {
  const { activeSpaceId, activeSpaceRole } = useAuth()
  const isReadOnly = activeSpaceRole === "r"
  const confirm = useConfirm()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const queryClient = useQueryClient()
  const activeTab = parseTabParam(searchParams.get("tab"))

  const setActiveTab = React.useCallback(
    (nextTab: LintWorkbenchTab) => {
      const next = new URLSearchParams(searchParams)
      if (nextTab === "issues") next.delete("tab")
      else next.set("tab", nextTab)
      setSearchParams(next, { replace: true })
    },
    [searchParams, setSearchParams],
  )

  const filters: LintFilterState = React.useMemo(
    () => ({
      severity: parseSeverityParam(searchParams.get("severity")),
      domain: parseDomainParam(searchParams.get("domain")),
      code: searchParams.get("code")?.trim() || "all",
      query: searchParams.get("query") ?? "",
    }),
    [searchParams],
  )
  const [selectionState, setSelectionState] = React.useState<{
    spaceId: string
    keys: ReadonlySet<string>
  }>(() => ({ spaceId: activeSpaceId, keys: new Set() }))
  const selectedKeys = React.useMemo(
    () => (selectionState.spaceId === activeSpaceId ? selectionState.keys : new Set<string>()),
    [activeSpaceId, selectionState],
  )
  const setSelectedKeys = React.useCallback(
    (updater: ReadonlySet<string> | ((prev: ReadonlySet<string>) => ReadonlySet<string>)) => {
      setSelectionState((prev) => {
        const base = prev.spaceId === activeSpaceId ? prev.keys : new Set<string>()
        const next = typeof updater === "function" ? updater(base) : updater
        return { spaceId: activeSpaceId, keys: next }
      })
    },
    [activeSpaceId],
  )

  const [pageState, setPageState] = React.useState<{ spaceId: string; value: number }>(() => ({
    spaceId: activeSpaceId,
    value: 1,
  }))
  const page = pageState.spaceId === activeSpaceId ? pageState.value : 1
  const setPage = React.useCallback(
    (updater: number | ((prev: number) => number)) => {
      setPageState((prev) => {
        const base = prev.spaceId === activeSpaceId ? prev.value : 1
        const next = typeof updater === "function" ? updater(base) : updater
        return { spaceId: activeSpaceId, value: next }
      })
    },
    [activeSpaceId],
  )

  const [reconcileOpen, setReconcileOpen] = React.useState(false)
  const [fixDialogOpen, setFixDialogOpen] = React.useState(false)

  const updateFilters = React.useCallback(
    (patch: Partial<LintFilterState>) => {
      const nextFilters: LintFilterState = { ...filters, ...patch }
      const next = new URLSearchParams(searchParams)
      if (nextFilters.severity === "all") next.delete("severity")
      else next.set("severity", nextFilters.severity)
      if (nextFilters.domain === "all") next.delete("domain")
      else next.set("domain", nextFilters.domain)
      if (!nextFilters.code || nextFilters.code === "all") next.delete("code")
      else next.set("code", nextFilters.code)
      if (!nextFilters.query) next.delete("query")
      else next.set("query", nextFilters.query)
      setSearchParams(next, { replace: true })
      setPage(1)
    },
    [filters, searchParams, setPage, setSearchParams],
  )

  const lintQuery = useQuery({
    queryKey: ["lint-report", activeSpaceId],
    queryFn: () => getLintReport(),
  })

  const lintHistoryQuery = useQuery({
    queryKey: ["lint-history", activeSpaceId],
    queryFn: () => getLintHistory(10),
    enabled: Boolean(lintQuery.data),
    staleTime: 60_000,
  })

  const lintSummaryQuery = useQuery({
    queryKey: ["lint-summary"],
    queryFn: () => getLintSummary(),
    enabled: Boolean(lintQuery.data),
    staleTime: 60_000,
  })

  const forceRefreshMut = useMutation({
    mutationFn: () => getLintReport({ refresh: true }),
    onSuccess: async (freshReport) => {
      queryClient.setQueryData(["lint-report", activeSpaceId], freshReport)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["lint-history", activeSpaceId] }),
        queryClient.invalidateQueries({ queryKey: ["lint-summary"] }),
      ])
    },
    onError: (err: Error) => notify.error(err, "重新体检失败"),
  })

  const staleQuery = useQuery({
    queryKey: ["lint-stale-pages", activeSpaceId],
    queryFn: () => getStalePages(),
    enabled: activeTab === "stale",
  })

  const uncitedQuery = useQuery({
    queryKey: ["lint-uncited-sources", activeSpaceId],
    queryFn: () => getUncitedSources(),
    enabled: activeTab === "uncited",
  })

  const overcrowdedQuery = useQuery({
    queryKey: ["lint-overcrowded-folders", activeSpaceId],
    queryFn: () => getOvercrowdedFolders(),
    enabled: activeTab === "overcrowded",
  })

  const reindexMut = useMutation({
    mutationFn: () => triggerReindex(),
    onSuccess: async () => {
      notify.success("已完成索引重建")
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["lint-report"] }),
        queryClient.invalidateQueries({ queryKey: ["lint-history"] }),
        queryClient.invalidateQueries({ queryKey: ["lint-summary"] }),
        queryClient.invalidateQueries({ queryKey: ["lint-stale-pages"] }),
        queryClient.invalidateQueries({ queryKey: ["lint-uncited-sources"] }),
        queryClient.invalidateQueries({ queryKey: ["lint-overcrowded-folders"] }),
      ])
    },
    onError: (err: Error) => notify.error(err, "重建索引失败"),
  })

  const handleReindex = async () => {
    const ok = await confirm({
      title: "确认重建空间索引？",
      description: "将重新解析文档元数据、分块与引用边（不会修改文档正文）。",
      confirmLabel: "重建索引",
    })
    if (ok) reindexMut.mutate()
  }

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

  const totalPages = Math.max(1, Math.ceil(filteredIndexed.length / LINT_PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pagedIndexed = React.useMemo(() => {
    const start = (safePage - 1) * LINT_PAGE_SIZE
    return filteredIndexed.slice(start, start + LINT_PAGE_SIZE)
  }, [filteredIndexed, safePage])

  const routeLookup = React.useMemo(() => ({ spaceId: activeSpaceId }), [activeSpaceId])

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
    updateFilters({ severity: "all", domain: "all", code: "all", query: "" })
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
          disabled={lintQuery.isFetching || forceRefreshMut.isPending}
          onClick={() => forceRefreshMut.mutate()}
        >
          {lintQuery.isFetching || forceRefreshMut.isPending ? (
            <Loader2Icon className="animate-spin" />
          ) : (
            <RefreshCwIcon />
          )}
          重新体检
        </Button>
      }
      actions={[
        ...(!isReadOnly
          ? [
              {
                label: "确定性一键修复",
                icon: <WrenchIcon />,
                onSelect: () => setFixDialogOpen(true),
              },
              {
                label: "档案对称整理预演",
                icon: <FolderSyncIcon />,
                onSelect: () => setReconcileOpen(true),
              },
              {
                label: "重建索引",
                icon: <DatabaseIcon />,
                onSelect: () => void handleReindex(),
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
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                <Panel padding="md">
                  <button
                    type="button"
                    className="w-full text-left"
                    onClick={() =>
                      updateFilters({
                        severity: filters.severity === "error" ? "all" : "error",
                      })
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
                      updateFilters({
                        severity: filters.severity === "warning" ? "all" : "warning",
                      })
                    }
                  >
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>警告</span>
                      <AlertTriangleIcon className="size-3.5 llmwiki-tone-amber" />
                    </div>
                    <div className="mt-1 text-2xl font-semibold tabular-nums">{summary.warnings}</div>
                  </button>
                </Panel>
                <Panel padding="md">
                  <button
                    type="button"
                    className="w-full text-left"
                    onClick={() =>
                      updateFilters({
                        severity: filters.severity === "info" ? "all" : "info",
                      })
                    }
                  >
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>提示</span>
                      <InfoIcon className="size-3.5 text-muted-foreground" />
                    </div>
                    <div className="mt-1 text-2xl font-semibold tabular-nums">{summary.infos}</div>
                  </button>
                </Panel>
                {(["wiki", "archives", "mirror"] as LintDomain[]).map((domain) => (
                  <Panel key={domain} padding="md">
                    <button
                      type="button"
                      className="w-full text-left"
                      onClick={() =>
                        updateFilters({
                          domain: filters.domain === domain ? "all" : domain,
                        })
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
                    {report.from_snapshot !== undefined ? (
                      <>
                        <span>·</span>
                        <Badge variant="outline" className="text-[11px]">
                          {report.from_snapshot ? "快照命中" : "实时计算"}
                          {report.data_revision !== undefined ? ` #${report.data_revision}` : ""}
                        </Badge>
                      </>
                    ) : null}
                    {lintHistoryQuery.data?.latest_delta ? (
                      <>
                        <span>·</span>
                        <span>
                          较上次：
                          {lintHistoryQuery.data.latest_delta.fixed_count > 0
                            ? `已修复 ${lintHistoryQuery.data.latest_delta.fixed_count} 项`
                            : lintHistoryQuery.data.latest_delta.added_count > 0
                              ? `新增 ${lintHistoryQuery.data.latest_delta.added_count} 项`
                              : "无变化"}
                        </span>
                      </>
                    ) : null}
                  </Inline>
                  <span>
                    上次体检：<Time value={report.checked_at} mode="datetime" />
                  </span>
                </div>
              ) : null}

              {lintSummaryQuery.data && lintSummaryQuery.data.total_spaces > 1 ? (
                <Panel padding="md">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      多空间健康总览（{lintSummaryQuery.data.checked_spaces}/{lintSummaryQuery.data.total_spaces} 已体检，共 {lintSummaryQuery.data.total_errors} 错误 / {lintSummaryQuery.data.total_warnings} 警告）
                    </span>
                    <Inline gap="xs" wrap>
                      {lintSummaryQuery.data.spaces.map((sp) => (
                        <Button
                          key={sp.space_id}
                          asChild
                          size="xs"
                          variant={sp.space_id === activeSpaceId ? "secondary" : "outline"}
                        >
                          <AppLink to={withSpaceQuery("/lint", sp.space_id)}>
                            {sp.space_name || sp.space_id}
                            <span className="tabular-nums opacity-75">
                              ({sp.error_count}/{sp.warning_count})
                            </span>
                          </AppLink>
                        </Button>
                      ))}
                    </Inline>
                  </div>
                </Panel>
              ) : null}

              {/* Workbench sub-tabs */}
              <Inline gap="xs" wrap>
                <Button
                  size="sm"
                  variant={activeTab === "issues" ? "default" : "outline"}
                  onClick={() => setActiveTab("issues")}
                >
                  <ShieldCheckIcon />体检问题 ({summary.total})
                </Button>
                <Button
                  size="sm"
                  variant={activeTab === "stale" ? "default" : "outline"}
                  onClick={() => setActiveTab("stale")}
                >
                  <ClockIcon />过时页面{staleQuery.data ? ` (${staleQuery.data.length})` : ""}
                </Button>
                <Button
                  size="sm"
                  variant={activeTab === "uncited" ? "default" : "outline"}
                  onClick={() => setActiveTab("uncited")}
                >
                  <FileQuestionIcon />未引用源{uncitedQuery.data ? ` (${uncitedQuery.data.length})` : ""}
                </Button>
                <Button
                  size="sm"
                  variant={activeTab === "overcrowded" ? "default" : "outline"}
                  onClick={() => setActiveTab("overcrowded")}
                >
                  <FolderKanbanIcon />拥挤目录{overcrowdedQuery.data ? ` (${overcrowdedQuery.data.overcrowded.length})` : ""}
                </Button>
              </Inline>

              {activeTab === "stale" ? (
                staleQuery.isLoading ? (
                  <RowsSkeleton rows={5} />
                ) : staleQuery.isError ? (
                  <ErrorState error={staleQuery.error} onRetry={() => void staleQuery.refetch()} />
                ) : (staleQuery.data?.length ?? 0) === 0 ? (
                  <EmptyState
                    icon={<CheckCircle2Icon className="text-emerald-500" />}
                    title="暂无过时页面"
                    description="当前空间所有活跃页面均未标记 stale_since。"
                  />
                ) : (
                  <Panel padding="none">
                    <Rows label="过时页面列表">
                      {(staleQuery.data ?? []).map((pageItem) => (
                        <Row key={`${pageItem.path}${pageItem.filename}`}>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="text-sm font-medium text-foreground">
                              {pageItem.title || pageItem.filename}
                            </div>
                            <div className="font-mono text-xs text-muted-foreground">
                              {pageItem.path}
                              {pageItem.filename}
                            </div>
                          </div>
                          <Badge variant="outline" className="shrink-0 text-[11px]">
                            过时于 <Time value={pageItem.stale_since} mode="datetime" />
                          </Badge>
                        </Row>
                      ))}
                    </Rows>
                  </Panel>
                )
              ) : activeTab === "uncited" ? (
                uncitedQuery.isLoading ? (
                  <RowsSkeleton rows={5} />
                ) : uncitedQuery.isError ? (
                  <ErrorState error={uncitedQuery.error} onRetry={() => void uncitedQuery.refetch()} />
                ) : (uncitedQuery.data?.length ?? 0) === 0 ? (
                  <EmptyState
                    icon={<CheckCircle2Icon className="text-emerald-500" />}
                    title="暂无未引用源"
                    description="当前空间所有原始资料均已被至少一篇 Wiki 页面引用。"
                  />
                ) : (
                  <Panel padding="none">
                    <Rows label="未引用源列表">
                      {(uncitedQuery.data ?? []).map((src) => (
                        <Row key={`${src.path}${src.filename}`}>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="text-sm font-medium text-foreground">
                              {src.title || src.filename}
                            </div>
                            <div className="font-mono text-xs text-muted-foreground">
                              {src.path}
                              {src.filename}
                            </div>
                          </div>
                          <Badge variant="secondary" className="shrink-0 text-[11px]">
                            {src.file_type || "source"}
                          </Badge>
                        </Row>
                      ))}
                    </Rows>
                  </Panel>
                )
              ) : activeTab === "overcrowded" ? (
                overcrowdedQuery.isLoading ? (
                  <RowsSkeleton rows={5} />
                ) : overcrowdedQuery.isError ? (
                  <ErrorState error={overcrowdedQuery.error} onRetry={() => void overcrowdedQuery.refetch()} />
                ) : (overcrowdedQuery.data?.overcrowded.length ?? 0) === 0 ? (
                  <EmptyState
                    icon={<CheckCircle2Icon className="text-emerald-500" />}
                    title="暂无拥挤目录"
                    description="当前空间 Wiki 与档案目录均在建议容量阈值内。"
                  />
                ) : (
                  <Panel padding="none">
                    <Rows label="拥挤目录列表">
                      {(overcrowdedQuery.data?.overcrowded ?? []).map((folder) => {
                        const folderUrl = withSpaceQuery(
                          folder.kind === "archive"
                            ? `/archives/folder/${folder.path}`
                            : `/wiki/folder/${folder.path}`,
                          activeSpaceId,
                        )
                        return (
                          <Row key={`${folder.kind}:${folder.path}`}>
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex items-center gap-1.5">
                                <Badge variant="secondary">{folder.kind === "archive" ? "档案" : "Wiki"}</Badge>
                                <span className="font-mono text-xs text-foreground">{folder.path}</span>
                              </div>
                              <div className="text-xs text-muted-foreground">
                                直属条目 {folder.direct_count}（阈值 {folder.threshold}）
                              </div>
                            </div>
                            <Button asChild size="xs" variant="outline">
                              <AppLink to={folderUrl}>
                                <ExternalLinkIcon />直达
                              </AppLink>
                            </Button>
                          </Row>
                        )
                      })}
                    </Rows>
                  </Panel>
                )
              ) : (
                <>
              {/* Multi-filter bar */}
              <Panel padding="md">
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={filters.severity}
                    onValueChange={(v) =>
                      updateFilters({ severity: v as LintFilterState["severity"] })
                    }
                  >
                    <SelectTrigger aria-label="按严重度筛选" className="w-34">
                      <SelectValue placeholder="严重度" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">全部严重度</SelectItem>
                      <SelectItem value="error">错误</SelectItem>
                      <SelectItem value="warning">警告</SelectItem>
                      <SelectItem value="info">提示</SelectItem>
                    </SelectContent>
                  </Select>

                  <Select
                    value={filters.domain}
                    onValueChange={(v) =>
                      updateFilters({ domain: v as LintFilterState["domain"] })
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
                    onValueChange={(v) => updateFilters({ code: v })}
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
                      onChange={(e) => updateFilters({ query: e.target.value })}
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
                    {pagedIndexed.map((entry) => {
                      const { issue, key, domain } = entry
                      const checked = selectedKeys.has(key)
                      const targetUrl = resolveLintIssueTargetUrl(issue, routeLookup)
                      const severityVariant =
                        issue.severity === "error"
                          ? "destructive"
                          : issue.severity === "info"
                            ? "secondary"
                            : "outline"
                      const severityText =
                        issue.severity === "error"
                          ? "ERROR"
                          : issue.severity === "info"
                            ? "INFO"
                            : "WARN"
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
                              <Badge variant={severityVariant}>
                                {severityText}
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
                  {totalPages > 1 ? (
                    <div className="border-t border-border px-4 py-2.5">
                      <Actions align="between">
                        <span className="text-xs text-muted-foreground tabular-nums">
                          第 {safePage} / {totalPages} 页（共 {filteredIndexed.length} 条，每页 {LINT_PAGE_SIZE} 条）
                        </span>
                        <Inline gap="xs">
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={safePage <= 1}
                            onClick={() => setPage((p) => Math.max(1, p - 1))}
                          >
                            <ChevronLeftIcon />上一页
                          </Button>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={safePage >= totalPages}
                            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                          >
                            下一页<ChevronRightIcon />
                          </Button>
                        </Inline>
                      </Actions>
                    </div>
                  ) : null}
                </Panel>
              )}
                </>
              )}
            </Stack>
          )}
        </Body>
      </ScrollRegion>

      <LintFixDialog
        open={fixDialogOpen}
        onOpenChange={setFixDialogOpen}
        onApplied={async () => {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["lint-report"] }),
            queryClient.invalidateQueries({ queryKey: ["lint-history"] }),
            queryClient.invalidateQueries({ queryKey: ["lint-summary"] }),
            queryClient.invalidateQueries({ queryKey: ["lint-stale-pages"] }),
          ])
        }}
      />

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
