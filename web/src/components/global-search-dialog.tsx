import * as React from "react"
import { useInfiniteQuery } from "@tanstack/react-query"
import { useNavigate } from "react-router"
import {
  AlertTriangleIcon,
  ArchiveIcon,
  BookOpenIcon,
  ClipboardCheckIcon,
  ClockIcon,
  FilePlusIcon,
  FileSearchIcon,
  FolderArchiveIcon,
  HistoryIcon,
  LayersIcon,
  LayoutDashboardIcon,
  ListChecksIcon,
  Loader2Icon,
  MessageSquarePlusIcon,
  MoonIcon,
  NetworkIcon,
  SearchIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  SunIcon,
  XIcon,
} from "lucide-react"
import { formatBytes } from "@/components/blocks/format"
import { ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { StatusBadge } from "@/components/blocks/status-badge"
import { useTheme } from "@/components/blocks/theme"
import { HighlightText } from "@/components/search-modal"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Command,
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { Kbd } from "@/components/ui/kbd"
import { useAuth } from "@/context/auth-context"
import { searchUnified } from "@/lib/api"
import { WikiFileIcon } from "@/lib/file-icons"
import {
  WIKI_TYPE_LABELS,
  clearRecentSearches,
  loadRecentSearches,
  matchTypeBadgeLabel,
  mergeSearchHitPages,
  normalizeSearchResponseHits,
  resolveApiSearchModeAndMatch,
  resolveSearchSpaceOptions,
  saveRecentSearch,
  type GlobalSearchPresetMode,
  type GlobalSearchSpaceScope,
  type NormalizedSearchHit,
} from "@/lib/global-search-helpers"
import { buildSearchHitUrl, withSpaceQuery } from "@/lib/space-route"
import { getMirrorCategoryUi } from "@/pages/mirror-meta"
import type { SearchScope, SearchSortMode } from "@/types"

const PAGE_LIMIT = 20

function formatDegradedNotice(raw: string): { message: string; showSettingsLink: boolean } {
  const lower = raw.toLowerCase()
  if (
    lower.includes("not configured") ||
    lower.includes("embedding_instance_id") ||
    lower.includes("embedding_model") ||
    lower.includes("no embedding")
  ) {
    return {
      message: "未配置向量模型，当前已自动降级为关键词检索",
      showSettingsLink: true,
    }
  }
  if (lower.includes("timeout") || lower.includes("timed out") || lower.includes("abort")) {
    return {
      message: "向量检索响应超时，当前已自动降级为关键词检索",
      showSettingsLink: false,
    }
  }
  if (lower.includes("dimension") || lower.includes("mismatch")) {
    return {
      message: "向量维度尚未对齐，当前已自动降级为关键词检索",
      showSettingsLink: true,
    }
  }
  return {
    message: "向量检索暂不可用，当前已自动降级为关键词检索",
    showSettingsLink: true,
  }
}

function cleanSearchSnippet(snippet: string): string {
  return snippet
    .replace(/(?:^|\s)>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gi, " ")
    .replace(/(?:^|\s)>\s+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
}

const WIKI_TYPE_OPTIONS = [
  { value: "all", label: "全部类型" },
  { value: "concept", label: "概念" },
  { value: "entity", label: "实体" },
  { value: "experience", label: "经验" },
  { value: "ledger", label: "台账" },
  { value: "synthesis", label: "综合" },
  { value: "comparison", label: "对比" },
  { value: "query", label: "问题" },
  { value: "page", label: "页面" },
] as const

const DOMAIN_LABELS: Record<NormalizedSearchHit["domain"], string> = {
  wiki: "知识",
  archives: "档案",
  mirror: "蓝图",
}

function useDebounced<T>(value: T, delay = 220): T {
  const [debounced, setDebounced] = React.useState(value)
  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay)
    return () => window.clearTimeout(timer)
  }, [value, delay])
  return debounced
}

export interface GlobalSearchDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSwitchSpace: (nextSpaceId: string) => void
}

export function GlobalSearchDialog({
  open,
  onOpenChange,
  onSwitchSpace,
}: GlobalSearchDialogProps) {
  const navigate = useNavigate()
  const { resolved: resolvedTheme, setPreference } = useTheme()
  const { activeSpace, activeSpaceId, visibleSpaces, switchSpace } = useAuth()

  const hasMounts = (activeSpace?.mounted_space_ids?.length ?? 0) > 0
  const hasMultipleSpaces = visibleSpaces.length > 1

  const [query, setQuery] = React.useState("")
  const [scope, setScope] = React.useState<SearchScope>("all")
  const [spaceScope, setSpaceScope] = React.useState<GlobalSearchSpaceScope>("current")
  const [filtersOpen, setFiltersOpen] = React.useState(false)
  const [presetMode, setPresetMode] = React.useState<GlobalSearchPresetMode>("hybrid")
  const [sortMode, setSortMode] = React.useState<SearchSortMode>("relevance")
  const [includeArchived, setIncludeArchived] = React.useState(false)
  const [wikiType, setWikiType] = React.useState<string>("all")
  const [recentSearches, setRecentSearches] = React.useState<string[]>(() => loadRecentSearches())

  const mirrorAvailable = React.useMemo(() => {
    if (spaceScope === "all") {
      return visibleSpaces.some((s) => Boolean(s.mirror_enabled))
    }
    if (spaceScope === "mounts" && hasMounts) {
      const mountIds = new Set(activeSpace?.mounted_space_ids ?? [])
      return Boolean(activeSpace?.mirror_enabled) ||
        visibleSpaces.some((s) => mountIds.has(s.id) && Boolean(s.mirror_enabled))
    }
    return Boolean(activeSpace?.mirror_enabled)
  }, [spaceScope, visibleSpaces, hasMounts, activeSpace])

  const effectiveScope: SearchScope = scope === "mirror" && !mirrorAvailable ? "all" : scope
  const effectiveSpaceScope: GlobalSearchSpaceScope =
    spaceScope === "mounts" && !hasMounts
      ? "current"
      : spaceScope === "all" && !hasMultipleSpaces
        ? "current"
        : spaceScope

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) {
        setRecentSearches(loadRecentSearches())
      } else {
        setQuery("")
      }
      onOpenChange(nextOpen)
    },
    [onOpenChange],
  )

  const trimmedQuery = query.trim()
  const debouncedQuery = useDebounced(trimmedQuery, 200)
  const { mode: apiMode, match: apiMatch } = resolveApiSearchModeAndMatch(presetMode)
  const spaceOpts = React.useMemo(
    () => resolveSearchSpaceOptions(effectiveSpaceScope, activeSpace, visibleSpaces),
    [effectiveSpaceScope, activeSpace, visibleSpaces],
  )

  const searchQuery = useInfiniteQuery({
    queryKey: [
      "global-unified-search",
      activeSpaceId,
      debouncedQuery,
      effectiveScope,
      effectiveSpaceScope,
      spaceOpts.spaces?.join(",") ?? "",
      spaceOpts.include_mounts,
      apiMode,
      apiMatch,
      sortMode,
      includeArchived,
      wikiType,
    ],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      searchUnified({
        q: debouncedQuery,
        scope: effectiveScope,
        mode: apiMode,
        match: apiMatch,
        sort: sortMode,
        include_mounts: spaceOpts.include_mounts,
        ...(spaceOpts.spaces ? { spaces: spaceOpts.spaces } : {}),
        ...(wikiType !== "all" ? { types: [wikiType] } : {}),
        archived: includeArchived ? "include" : "exclude",
        limit: PAGE_LIMIT,
        offset: pageParam,
      }),
    getNextPageParam: (lastPage, allPages) => {
      if (!lastPage.has_more) return undefined
      return allPages.length * PAGE_LIMIT
    },
    enabled: open && debouncedQuery.length > 0,
  })

  const hits = React.useMemo(() => {
    let acc: NormalizedSearchHit[] = []
    for (const page of searchQuery.data?.pages ?? []) {
      const normalized = normalizeSearchResponseHits(page, effectiveScope, debouncedQuery, activeSpaceId)
      acc = mergeSearchHitPages(acc, normalized)
    }
    return acc
  }, [searchQuery.data?.pages, effectiveScope, debouncedQuery, activeSpaceId])

  const firstPage = searchQuery.data?.pages[0]
  const degradedReason = firstPage?.degraded_reason?.trim() ?? ""
  const degradedNotice = degradedReason ? formatDegradedNotice(degradedReason) : null
  const activeFilterCount =
    (presetMode !== "hybrid" ? 1 : 0) +
    (sortMode !== "relevance" ? 1 : 0) +
    (includeArchived ? 1 : 0) +
    (wikiType !== "all" ? 1 : 0)

  const runNavigation = React.useCallback(
    (to: string, targetSpaceId?: string) => {
      handleOpenChange(false)
      if (targetSpaceId && targetSpaceId !== activeSpaceId) {
        switchSpace(targetSpaceId)
      }
      void navigate(to)
    },
    [handleOpenChange, activeSpaceId, switchSpace, navigate],
  )

  const selectHit = React.useCallback(
    (hit: NormalizedSearchHit) => {
      if (debouncedQuery) {
        setRecentSearches(saveRecentSearch(debouncedQuery))
      }
      const url = buildSearchHitUrl({
        domain: hit.domain,
        id: hit.id,
        spaceId: hit.spaceId || activeSpaceId,
        query: debouncedQuery,
        section: hit.sectionSlug,
      })
      runNavigation(url, hit.spaceId)
    },
    [debouncedQuery, activeSpaceId, runNavigation],
  )

  const otherSpaces = React.useMemo(
    () => visibleSpaces.filter((s) => s.id !== activeSpaceId),
    [visibleSpaces, activeSpaceId],
  )

  const hasQuery = trimmedQuery.length > 0
  const searching = debouncedQuery.length > 0

  return (
    <CommandDialog
      open={open}
      onOpenChange={handleOpenChange}
      title="全局搜索与命令"
      description="跨知识、档案与蓝图联合检索，或执行快捷命令与空间切换"
      className="llmwiki-search-dialog llmwiki-global-search-dialog"
    >
      <Command shouldFilter={false} loop className="llmwiki-search-command">
        <CommandInput
          placeholder="搜索知识、档案、蓝图，或直接选择下方快捷命令…"
          value={query}
          onValueChange={setQuery}
          autoFocus
        />

        {/* Domain tabs + Space scope + Filter toggle */}
        <div className="llmwiki-search-scope-bar">
          <div className="llmwiki-search-scope-group" role="tablist" aria-label="检索范围">
            {(
              [
                { value: "all", label: "全部" },
                { value: "wiki", label: "知识" },
                { value: "archives", label: "档案" },
                ...(mirrorAvailable ? [{ value: "mirror" as const, label: "蓝图" }] : []),
              ] as const
            ).map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={effectiveScope === tab.value}
                className="llmwiki-search-filter-chip"
                data-active={effectiveScope === tab.value ? "true" : "false"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setScope(tab.value)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="llmwiki-search-scope-group">
            {(hasMounts || hasMultipleSpaces) ? (
              <div className="llmwiki-global-space-switch" role="radiogroup" aria-label="空间范围">
                <button
                  type="button"
                  role="radio"
                  aria-checked={effectiveSpaceScope === "current"}
                  className="llmwiki-search-scope-action"
                  data-active={effectiveSpaceScope === "current" ? "true" : "false"}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setSpaceScope("current")}
                >
                  当前空间
                </button>
                {hasMounts ? (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={effectiveSpaceScope === "mounts"}
                    className="llmwiki-search-scope-action"
                    data-active={effectiveSpaceScope === "mounts" ? "true" : "false"}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setSpaceScope("mounts")}
                  >
                    含挂载
                  </button>
                ) : null}
                {hasMultipleSpaces ? (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={effectiveSpaceScope === "all"}
                    className="llmwiki-search-scope-action"
                    data-active={effectiveSpaceScope === "all" ? "true" : "false"}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setSpaceScope("all")}
                  >
                    全部空间
                  </button>
                ) : null}
              </div>
            ) : (
              <span className="llmwiki-search-scope-pill">{activeSpace?.name || activeSpaceId}</span>
            )}
            <button
              type="button"
              className="llmwiki-search-scope-action"
              data-active={filtersOpen || activeFilterCount > 0 ? "true" : "false"}
              aria-expanded={filtersOpen}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setFiltersOpen((prev) => !prev)}
            >
              <SlidersHorizontalIcon className="size-3" />
              <span>筛选{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}</span>
            </button>
          </div>
        </div>

        {/* Collapsible advanced filter bar */}
        {filtersOpen ? (
          <div className="llmwiki-search-filter-bar llmwiki-global-filter-panel">
            <div className="llmwiki-global-filter-row">
              <span className="llmwiki-global-filter-label">模式</span>
              <div className="llmwiki-search-filter-group">
                {(
                  [
                    { value: "hybrid", label: "混合" },
                    { value: "keyword", label: "关键词" },
                    { value: "semantic", label: "语义" },
                    { value: "phrase", label: "精确短语" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className="llmwiki-search-filter-chip"
                    data-active={presetMode === item.value ? "true" : "false"}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setPresetMode(item.value)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="llmwiki-global-filter-row">
              <span className="llmwiki-global-filter-label">排序</span>
              <div className="llmwiki-search-filter-group">
                <button
                  type="button"
                  className="llmwiki-search-filter-chip"
                  data-active={sortMode === "relevance" ? "true" : "false"}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setSortMode("relevance")}
                >
                  相关度
                </button>
                <button
                  type="button"
                  className="llmwiki-search-filter-chip"
                  data-active={sortMode === "updated_desc" ? "true" : "false"}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setSortMode("updated_desc")}
                >
                  最近更新
                </button>
                <button
                  type="button"
                  className="llmwiki-search-filter-chip"
                  data-active={includeArchived ? "true" : "false"}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setIncludeArchived((prev) => !prev)}
                >
                  <ArchiveIcon className="size-3" />
                  <span>{includeArchived ? "已含归档" : "含已归档"}</span>
                </button>
              </div>
            </div>
            {(effectiveScope === "all" || effectiveScope === "wiki") ? (
              <div className="llmwiki-global-filter-row">
                <span className="llmwiki-global-filter-label">类型</span>
                <div className="llmwiki-search-filter-group">
                  {WIKI_TYPE_OPTIONS.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      className="llmwiki-search-filter-chip"
                      data-active={wikiType === item.value ? "true" : "false"}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setWikiType(item.value)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Degraded fallback notice */}
        {searching && degradedNotice ? (
          <div className="llmwiki-search-degraded-bar" role="status">
            <AlertTriangleIcon className="size-3.5 shrink-0 llmwiki-tone-amber" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate" title={degradedReason}>
              {degradedNotice.message}
            </span>
            {degradedNotice.showSettingsLink ? (
              <button
                type="button"
                className="shrink-0 text-xs font-medium text-primary hover:underline"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => runNavigation("/settings/models")}
              >
                前往配置 →
              </button>
            ) : null}
          </div>
        ) : null}

        <CommandList
          className="llmwiki-search-list"
          data-fetching={searchQuery.isFetching ? "true" : "false"}
        >
          {!hasQuery ? (
            <>
              {recentSearches.length > 0 ? (
                <CommandGroup
                  heading={
                    <span className="llmwiki-global-group-head">
                      <span>最近搜索</span>
                      <button
                        type="button"
                        className="llmwiki-global-group-clear"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setRecentSearches(clearRecentSearches())}
                      >
                        清空
                      </button>
                    </span>
                  }
                >
                  {recentSearches.map((term) => (
                    <CommandItem
                      key={`recent-${term}`}
                      value={`recent ${term}`}
                      className="llmwiki-global-cmd-item"
                      onSelect={() => setQuery(term)}
                    >
                      <ClockIcon className="size-3.5 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{term}</span>
                      <span className="text-xs text-muted-foreground">重新搜索</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}

              <CommandGroup heading="快捷操作">
                <CommandItem
                  value="cmd-new-wiki"
                  className="llmwiki-global-cmd-item"
                  onSelect={() => runNavigation(withSpaceQuery("/wiki?new=page", activeSpaceId))}
                >
                  <FilePlusIcon className="size-3.5 llmwiki-tone-indigo" />
                  <span className="min-w-0 flex-1 truncate">新建 Wiki 页面</span>
                  <span className="text-xs text-muted-foreground">知识</span>
                </CommandItem>
                <CommandItem
                  value="cmd-new-chat"
                  className="llmwiki-global-cmd-item"
                  onSelect={() => runNavigation(withSpaceQuery("/chat", activeSpaceId))}
                >
                  <MessageSquarePlusIcon className="size-3.5 llmwiki-tone-sky" />
                  <span className="min-w-0 flex-1 truncate">新建对话</span>
                  <span className="text-xs text-muted-foreground">工作台</span>
                </CommandItem>
                <CommandItem
                  value="cmd-toggle-theme"
                  className="llmwiki-global-cmd-item"
                  onSelect={() => {
                    setPreference(resolvedTheme === "dark" ? "light" : "dark")
                    handleOpenChange(false)
                  }}
                >
                  {resolvedTheme === "dark" ? (
                    <SunIcon className="size-3.5 llmwiki-tone-amber" />
                  ) : (
                    <MoonIcon className="size-3.5 llmwiki-tone-indigo" />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    切换为{resolvedTheme === "dark" ? "浅色" : "深色"}主题
                  </span>
                  <span className="text-xs text-muted-foreground">外观</span>
                </CommandItem>
              </CommandGroup>

              <CommandGroup heading="跳转页面">
                <CommandItem
                  value="nav-dashboard"
                  className="llmwiki-global-cmd-item"
                  onSelect={() => runNavigation("/")}
                >
                  <LayoutDashboardIcon className="size-3.5 llmwiki-tone-indigo" />
                  <span className="min-w-0 flex-1 truncate">看板</span>
                  <span className="text-xs text-muted-foreground">/</span>
                </CommandItem>
                <CommandItem
                  value="nav-wiki"
                  className="llmwiki-global-cmd-item"
                  onSelect={() => runNavigation(withSpaceQuery("/wiki", activeSpaceId))}
                >
                  <BookOpenIcon className="size-3.5 llmwiki-tone-indigo" />
                  <span className="min-w-0 flex-1 truncate">知识</span>
                  <span className="text-xs text-muted-foreground">/wiki</span>
                </CommandItem>
                <CommandItem
                  value="nav-archives"
                  className="llmwiki-global-cmd-item"
                  onSelect={() => runNavigation(withSpaceQuery("/archives", activeSpaceId))}
                >
                  <FolderArchiveIcon className="size-3.5 llmwiki-tone-teal" />
                  <span className="min-w-0 flex-1 truncate">档案</span>
                  <span className="text-xs text-muted-foreground">/archives</span>
                </CommandItem>
                {activeSpace?.mirror_enabled ? (
                  <CommandItem
                    value="nav-mirror"
                    className="llmwiki-global-cmd-item"
                    onSelect={() => runNavigation(withSpaceQuery("/mirror", activeSpaceId))}
                  >
                    <SparklesIcon className="size-3.5 llmwiki-tone-violet" />
                    <span className="min-w-0 flex-1 truncate">蓝图</span>
                    <span className="text-xs text-muted-foreground">/mirror</span>
                  </CommandItem>
                ) : null}
                <CommandItem
                  value="nav-graph"
                  className="llmwiki-global-cmd-item"
                  onSelect={() => runNavigation(withSpaceQuery("/wiki/graph", activeSpaceId))}
                >
                  <NetworkIcon className="size-3.5 llmwiki-tone-violet" />
                  <span className="min-w-0 flex-1 truncate">图谱</span>
                  <span className="text-xs text-muted-foreground">/wiki/graph</span>
                </CommandItem>
                <CommandItem
                  value="nav-reviews"
                  className="llmwiki-global-cmd-item"
                  onSelect={() => runNavigation(withSpaceQuery("/reviews", activeSpaceId))}
                >
                  <ClipboardCheckIcon className="size-3.5 llmwiki-tone-amber" />
                  <span className="min-w-0 flex-1 truncate">评审</span>
                  <span className="text-xs text-muted-foreground">/reviews</span>
                </CommandItem>
                <CommandItem
                  value="nav-jobs"
                  className="llmwiki-global-cmd-item"
                  onSelect={() => runNavigation(withSpaceQuery("/jobs", activeSpaceId))}
                >
                  <ListChecksIcon className="size-3.5 llmwiki-tone-emerald" />
                  <span className="min-w-0 flex-1 truncate">任务</span>
                  <span className="text-xs text-muted-foreground">/jobs</span>
                </CommandItem>
                <CommandItem
                  value="nav-timeline"
                  className="llmwiki-global-cmd-item"
                  onSelect={() => runNavigation(withSpaceQuery("/timeline", activeSpaceId))}
                >
                  <HistoryIcon className="size-3.5 llmwiki-tone-amber" />
                  <span className="min-w-0 flex-1 truncate">时间线</span>
                  <span className="text-xs text-muted-foreground">/timeline</span>
                </CommandItem>
                <CommandItem
                  value="nav-settings"
                  className="llmwiki-global-cmd-item"
                  onSelect={() => runNavigation("/settings")}
                >
                  <SettingsIcon className="size-3.5 llmwiki-tone-slate" />
                  <span className="min-w-0 flex-1 truncate">设置</span>
                  <span className="text-xs text-muted-foreground">/settings</span>
                </CommandItem>
              </CommandGroup>

              {otherSpaces.length > 0 ? (
                <CommandGroup heading="切换空间">
                  {otherSpaces.map((space) => (
                    <CommandItem
                      key={`space-${space.id}`}
                      value={`switch space ${space.name} ${space.id}`}
                      className="llmwiki-global-cmd-item"
                      onSelect={() => {
                        handleOpenChange(false)
                        onSwitchSpace(space.id)
                      }}
                    >
                      <LayersIcon className="size-3.5 llmwiki-tone-emerald" />
                      <span className="min-w-0 flex-1 truncate">{space.name}</span>
                      {space.kind === "shared" ? <Badge variant="secondary">共享</Badge> : null}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}
            </>
          ) : searchQuery.isError ? (
            <ErrorState error={searchQuery.error} onRetry={() => void searchQuery.refetch()} />
          ) : searchQuery.isLoading || (searchQuery.isFetching && hits.length === 0) ? (
            <RowsSkeleton rows={5} />
          ) : hits.length === 0 ? (
            <div className="llmwiki-search-empty">
              <div className="llmwiki-search-empty-icon">
                <FileSearchIcon />
              </div>
              <div className="llmwiki-search-empty-title">没有找到匹配结果</div>
              <div className="llmwiki-search-empty-desc">
                未在当前筛选范围内找到包含“{debouncedQuery}”的条目
              </div>
              {(activeFilterCount > 0 || effectiveSpaceScope !== "all") ? (
                <div className="llmwiki-search-empty-action">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setPresetMode("hybrid")
                      setSortMode("relevance")
                      setIncludeArchived(false)
                      setWikiType("all")
                      if (hasMultipleSpaces) setSpaceScope("all")
                    }}
                  >
                    <XIcon />
                    <span>放宽筛选并重试</span>
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <>
              {hits.map((hit) => {
                const mirrorCat = hit.mirrorCategory ? getMirrorCategoryUi(hit.mirrorCategory) : null
                const MirrorIcon = mirrorCat?.icon
                const subtitle =
                  hit.domain === "wiki" && hit.headerBreadcrumb
                    ? `${hit.path} · ${hit.headerBreadcrumb}`
                    : hit.path
                const matchLabel = matchTypeBadgeLabel(hit.domain, hit.matchType)
                return (
                  <CommandItem
                    key={hit.key}
                    value={`${hit.key} ${hit.title} ${hit.path}`}
                    className="llmwiki-search-item"
                    onSelect={() => selectHit(hit)}
                  >
                    <span className="llmwiki-search-item-icon">
                      {hit.domain === "wiki" ? (
                        <WikiFileIcon
                          doc={{
                            filename: hit.filename ?? `${hit.title}.md`,
                            page_type: hit.pageType ?? "page",
                            relative_path: hit.path,
                          }}
                        />
                      ) : hit.domain === "archives" ? (
                        <WikiFileIcon
                          doc={{
                            filename: hit.filename ?? hit.title,
                            relative_path: hit.path,
                          }}
                        />
                      ) : MirrorIcon ? (
                        <MirrorIcon className={mirrorCat?.toneClass} />
                      ) : (
                        <SparklesIcon className="llmwiki-tone-violet" />
                      )}
                    </span>
                    <div className="llmwiki-search-item-body">
                      <div className="llmwiki-search-item-head">
                        <span className="llmwiki-search-item-title">
                          <HighlightText text={hit.title} query={debouncedQuery} />
                        </span>
                        <div className="llmwiki-search-item-badges">
                          {effectiveScope === "all" ? (
                            <Badge variant="outline">{DOMAIN_LABELS[hit.domain]}</Badge>
                          ) : null}
                          {hit.spaceId && hit.spaceId !== activeSpaceId ? (
                            <Badge variant="outline">{hit.spaceName || hit.spaceId}</Badge>
                          ) : null}
                          {hit.archivedAt ? <Badge variant="outline">已归档</Badge> : null}
                          {matchLabel ? <Badge variant="secondary">{matchLabel}</Badge> : null}
                          {hit.domain === "wiki" && hit.pageType ? (
                            <StatusBadge status={hit.pageType} />
                          ) : null}
                          {hit.domain === "mirror" && mirrorCat ? (
                            <Badge variant="outline">{mirrorCat.label}</Badge>
                          ) : null}
                          {hit.domain === "archives" && hit.archiveSize !== undefined ? (
                            <Badge variant="outline">{formatBytes(hit.archiveSize)}</Badge>
                          ) : null}
                        </div>
                      </div>
                      <div className="llmwiki-search-item-path">
                        <HighlightText text={subtitle} query={debouncedQuery} />
                      </div>
                      {hit.snippet ? (
                        <div className="llmwiki-search-snippet">
                          <HighlightText text={cleanSearchSnippet(hit.snippet)} query={debouncedQuery} />
                        </div>
                      ) : null}
                    </div>
                  </CommandItem>
                )
              })}
              {searchQuery.hasNextPage ? (
                <div className="llmwiki-search-load-more">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={searchQuery.isFetchingNextPage}
                    onClick={() => void searchQuery.fetchNextPage()}
                  >
                    {searchQuery.isFetchingNextPage ? (
                      <>
                        <Loader2Icon className="animate-spin" />
                        <span>加载中…</span>
                      </>
                    ) : (
                      <span>加载更多</span>
                    )}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </CommandList>

        <div className="llmwiki-search-footer">
          <div className="llmwiki-search-footer-hints">
            <span className="llmwiki-search-footer-hint">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              <span>选择</span>
            </span>
            <span className="llmwiki-search-footer-hint">
              <Kbd>↵</Kbd>
              <span>打开</span>
            </span>
            <span className="llmwiki-search-footer-hint">
              <Kbd>Esc</Kbd>
              <span>关闭</span>
            </span>
          </div>
          <span className="llmwiki-search-footer-hint">
            {searching && !searchQuery.isFetching ? (
              <span>
                已加载 {hits.length} 条{searchQuery.hasNextPage ? "+" : ""}
                {wikiType !== "all" ? ` · ${WIKI_TYPE_LABELS[wikiType] ?? wikiType}` : ""}
              </span>
            ) : (
              <>
                <SearchIcon className="size-3" />
                <span>三域联合检索</span>
              </>
            )}
          </span>
        </div>
      </Command>
    </CommandDialog>
  )
}
