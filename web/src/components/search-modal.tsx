import * as React from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { ArchiveIcon, FileSearchIcon, SearchIcon } from "lucide-react"
import { ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { StatusBadge } from "@/components/blocks/status-badge"
import { Badge } from "@/components/ui/badge"
import { Command, CommandDialog, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Kbd } from "@/components/ui/kbd"
import { useAuth } from "@/context/auth-context"
import { searchArchiveFiles, searchDocuments, searchMirrorItems } from "@/lib/api"
import { WikiFileIcon } from "@/lib/file-icons"
import {
  buildContentSnippet,
  extractLastHeadingSlug,
  formatMirrorHitPath,
  nextMirrorCategoryFilter,
  resolveMirrorHitSnippet,
  splitHighlightSegments,
  type MirrorCategoryFilter,
} from "@/lib/search-snippet"
import { ARCHIVE_MATCH_LABELS, WIKI_TYPE_LABELS, isImeComposingEvent } from "@/lib/global-search-helpers"
import { MIRROR_CATEGORY_LIST, getMirrorCategoryUi } from "@/pages/mirror-meta"
import type { DocumentListItem, SearchChunk } from "@/types"

function useDebounced<T>(value: T, delay = 220): T {
  const [debounced, setDebounced] = React.useState(value)
  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay)
    return () => window.clearTimeout(timer)
  }, [value, delay])
  return debounced
}

/** Register Cmd/Ctrl+K shortcut to open the page's search modal. */
export function useSearchShortcut(onOpen: () => void) {
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposingEvent(event)) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault()
        onOpen()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onOpen])
}

export function HighlightText({ text, query }: { text: string; query: string }) {
  const segments = React.useMemo(() => splitHighlightSegments(text, query), [text, query])
  return (
    <>
      {segments.map((seg, idx) =>
        seg.match ? (
          <mark key={idx} className="llmwiki-search-mark">
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={idx}>{seg.text}</React.Fragment>
        ),
      )}
    </>
  )
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const ARCHIVE_KIND_LABELS: Record<string, string> = {
  markdown: "Markdown",
  html: "HTML",
  image: "图片",
  video: "视频",
  audio: "音频",
  pdf: "PDF",
  text: "文本/代码",
  other: "其他",
}

function SearchModalShell({
  open,
  onOpenChange,
  title,
  description,
  placeholder,
  query,
  onQueryChange,
  scopeBar,
  filterBar,
  fetching,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: string
  placeholder: string
  query: string
  onQueryChange: (value: string) => void
  scopeBar: React.ReactNode
  filterBar?: React.ReactNode
  fetching?: boolean
  children: React.ReactNode
}) {
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      className="llmwiki-search-dialog"
    >
      <Command shouldFilter={false} loop className="llmwiki-search-command">
        <CommandInput
          placeholder={placeholder}
          value={query}
          onValueChange={onQueryChange}
          autoFocus
        />
        <div className="llmwiki-search-scope-bar">{scopeBar}</div>
        {filterBar ? <div className="llmwiki-search-filter-bar">{filterBar}</div> : null}
        <CommandList className="llmwiki-search-list" data-fetching={fetching ? "true" : "false"}>
          {children}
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
            <Kbd>⌘K</Kbd>
            <span>/</span>
            <Kbd>Ctrl K</Kbd>
          </span>
        </div>
      </Command>
    </CommandDialog>
  )
}

function SearchEmptyBlock({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode
  title: string
  description: string
  action?: React.ReactNode
}) {
  return (
    <div className="llmwiki-search-empty">
      <div className="llmwiki-search-empty-icon">{icon}</div>
      <div className="llmwiki-search-empty-title">{title}</div>
      <div className="llmwiki-search-empty-desc">{description}</div>
      {action ? <div className="llmwiki-search-empty-action">{action}</div> : null}
    </div>
  )
}

const SYSTEM_PAGE_PATHS = new Set(["wiki/overview.md"])

function isSystemHit(hit: SearchChunk): boolean {
  const cleaned = hit.path.replace(/^\/+/, "")
  return SYSTEM_PAGE_PATHS.has(cleaned) || cleaned.endsWith("/_overview.md") || hit.page_type === "system"
}

export function WikiSearchDialog({
  open,
  onOpenChange,
  documents,
  typeFilter,
  onClearTypeFilter,
  showArchived,
  onShowArchivedChange,
  onSelectDocument,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  documents: DocumentListItem[]
  typeFilter: string
  onClearTypeFilter?: () => void
  showArchived: boolean
  onShowArchivedChange?: (value: boolean) => void
  onSelectDocument: (docId: string, meta?: { query: string; section?: string; spaceId?: string }) => void
}) {
  const { activeSpace, activeSpaceId, switchSpace } = useAuth()
  const hasMounts = (activeSpace?.mounted_space_ids?.length ?? 0) > 0
  const [includeMounts, setIncludeMounts] = React.useState(true)
  const [query, setQuery] = React.useState("")
  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) setQuery("")
      onOpenChange(nextOpen)
    },
    [onOpenChange],
  )

  const debounced = useDebounced(query.trim(), 220)
  const search = useQuery({
    queryKey: ["wiki-modal-search", activeSpaceId, debounced, typeFilter, showArchived, includeMounts],
    queryFn: () =>
      searchDocuments(
        debounced,
        20,
        typeFilter === "all" || typeFilter === "system" ? undefined : [typeFilter],
        undefined,
        {
          archived: showArchived ? "include" : "exclude",
          include_mounts: includeMounts,
        },
      ),
    enabled: open && debounced.length > 0,
    placeholderData: keepPreviousData,
  })

  const docById = React.useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents])
  const hits = React.useMemo(() => {
    const raw = search.data?.results ?? []
    return raw.filter((hit) => (typeFilter === "system" ? isSystemHit(hit) : !isSystemHit(hit)))
  }, [search.data?.results, typeFilter])

  const hasQuery = query.trim().length > 0
  const searching = debounced.length > 0

  return (
    <SearchModalShell
      open={open}
      onOpenChange={handleOpenChange}
      title="搜索 Wiki"
      description="按标题、路径或文档正文内容检索 Wiki 页面"
      placeholder="搜索 Wiki 标题、路径或正文内容…"
      query={query}
      onQueryChange={setQuery}
      scopeBar={
        <>
          <div className="llmwiki-search-scope-group">
            <span className="llmwiki-search-scope-pill">{activeSpace?.name || "Wiki 知识库"}</span>
            {hasMounts ? (
              <button
                type="button"
                className="llmwiki-search-scope-action"
                data-active={includeMounts ? "true" : "false"}
                onClick={() => setIncludeMounts((prev) => !prev)}
              >
                {includeMounts ? "已含挂载空间" : "仅当前空间"}
              </button>
            ) : null}
            {typeFilter !== "all" && (
              <button
                type="button"
                className="llmwiki-search-scope-action"
                onClick={onClearTypeFilter}
                title="点击恢复全部类型"
              >
                类型：{WIKI_TYPE_LABELS[typeFilter] ?? typeFilter} ×
              </button>
            )}
            {onShowArchivedChange && (
              <button
                type="button"
                className="llmwiki-search-scope-action"
                data-active={showArchived ? "true" : "false"}
                onClick={() => onShowArchivedChange(!showArchived)}
              >
                <ArchiveIcon className="size-3" />
                <span>{showArchived ? "已含归档" : "含已归档"}</span>
              </button>
            )}
          </div>
          <span>
            {searching && !search.isFetching ? `${hits.length} 条结果` : "标题 · 路径 · 正文"}
          </span>
        </>
      }
    >
      {!hasQuery ? (
        <SearchEmptyBlock
          icon={<SearchIcon />}
          title="输入关键词搜索 Wiki"
          description="支持页面标题、目录路径、别名及正文内容的全文与语义检索"
        />
      ) : search.isError ? (
        <ErrorState error={search.error} onRetry={() => void search.refetch()} />
      ) : search.isLoading || (search.isFetching && hits.length === 0) ? (
        <RowsSkeleton rows={4} />
      ) : hits.length === 0 ? (
        <SearchEmptyBlock
          icon={<FileSearchIcon />}
          title="没有匹配的 Wiki 页面"
          description={`未找到包含“${debounced}”的标题、路径或正文内容`}
        />
      ) : (
        hits.map((hit) => {
          const docMeta = docById.get(hit.document_id)
          const title = hit.title || docMeta?.title || hit.filename
          const pageType = hit.page_type || docMeta?.page_type || "page"
          const pathLabel = hit.path.replace(/^\/+/, "")
          const subtitle = hit.header_breadcrumb ? `${pathLabel} · ${hit.header_breadcrumb}` : pathLabel
          const snippet = buildContentSnippet(hit.content, debounced, 180)
          return (
            <CommandItem
              key={`${hit.document_id}-${hit.chunk_index}`}
              value={`${hit.document_id} ${title} ${pathLabel}`}
              className="llmwiki-search-item"
              onSelect={() => {
                handleOpenChange(false)
                if (hit.space_id && hit.space_id !== activeSpaceId) {
                  switchSpace(hit.space_id)
                }
                const section = extractLastHeadingSlug(hit.header_breadcrumb)
                onSelectDocument(hit.document_id, {
                  query: debounced,
                  ...(section ? { section } : {}),
                  ...(hit.space_id ? { spaceId: hit.space_id } : {}),
                })
              }}
            >
              <span className="llmwiki-search-item-icon">
                <WikiFileIcon doc={{ filename: hit.filename, page_type: pageType, relative_path: pathLabel }} />
              </span>
              <div className="llmwiki-search-item-body">
                <div className="llmwiki-search-item-head">
                  <span className="llmwiki-search-item-title">
                    <HighlightText text={title} query={debounced} />
                  </span>
                  <div className="llmwiki-search-item-badges">
                    {hit.space_id && hit.space_id !== activeSpaceId ? (
                      <Badge variant="outline">{hit.space_name || hit.space_id}</Badge>
                    ) : null}
                    {hit.archived_at ? <Badge variant="outline">已归档</Badge> : null}
                    {hit.match_type === "hybrid" ? <Badge variant="secondary">混合</Badge> : null}
                    {hit.match_type === "semantic" ? <Badge variant="secondary">语义</Badge> : null}
                    <StatusBadge status={pageType} />
                  </div>
                </div>
                <div className="llmwiki-search-item-path">
                  <HighlightText text={subtitle} query={debounced} />
                </div>
                {snippet ? (
                  <div className="llmwiki-search-snippet">
                    <HighlightText text={snippet} query={debounced} />
                  </div>
                ) : null}
              </div>
            </CommandItem>
          )
        })
      )}
    </SearchModalShell>
  )
}

export function ArchiveSearchDialog({
  open,
  onOpenChange,
  kindFilter,
  onClearKindFilter,
  onSelectFile,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  kindFilter: string
  onClearKindFilter?: () => void
  onSelectFile: (fileId: string, query?: string) => void
}) {
  const { activeSpaceId } = useAuth()
  const [query, setQuery] = React.useState("")
  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) setQuery("")
      onOpenChange(nextOpen)
    },
    [onOpenChange],
  )

  const debounced = useDebounced(query.trim(), 220)
  const search = useQuery({
    queryKey: ["archive-modal-search", activeSpaceId, debounced, kindFilter],
    queryFn: () => searchArchiveFiles({ q: debounced, kind: kindFilter, limit: 20 }),
    enabled: open && debounced.length > 0,
    placeholderData: keepPreviousData,
  })

  const hits = search.data?.results ?? []
  const hasQuery = query.trim().length > 0
  const searching = debounced.length > 0

  return (
    <SearchModalShell
      open={open}
      onOpenChange={handleOpenChange}
      title="搜索档案"
      description="按文件名、目录路径或文本类文档正文内容检索档案文件"
      placeholder="搜索档案文件名、路径或文档正文…"
      query={query}
      onQueryChange={setQuery}
      scopeBar={
        <>
          <div className="llmwiki-search-scope-group">
            <span className="llmwiki-search-scope-pill">档案文件</span>
            {kindFilter !== "all" && (
              <button
                type="button"
                className="llmwiki-search-scope-action"
                onClick={onClearKindFilter}
                title="点击恢复全部类型"
              >
                类型：{ARCHIVE_KIND_LABELS[kindFilter] ?? kindFilter} ×
              </button>
            )}
          </div>
          <span>
            {searching && !search.isFetching ? `${hits.length} 条结果` : "文件名 · 路径 · 文本正文"}
          </span>
        </>
      }
    >
      {!hasQuery ? (
        <SearchEmptyBlock
          icon={<SearchIcon />}
          title="输入关键词搜索档案"
          description="支持按文件名、路径，以及 Markdown / HTML / 纯文本与代码正文检索"
        />
      ) : search.isError ? (
        <ErrorState error={search.error} onRetry={() => void search.refetch()} />
      ) : search.isLoading || (search.isFetching && hits.length === 0) ? (
        <RowsSkeleton rows={4} />
      ) : hits.length === 0 ? (
        <SearchEmptyBlock
          icon={<FileSearchIcon />}
          title="没有匹配的档案文件"
          description={`未找到包含“${debounced}”的文件名、路径或正文内容`}
        />
      ) : (
        hits.map((hit) => {
          const { file } = hit
          return (
            <CommandItem
              key={file.id}
              value={`${file.id} ${file.filename} ${file.relative_path}`}
              className="llmwiki-search-item"
              onSelect={() => {
                handleOpenChange(false)
                onSelectFile(file.id, debounced)
              }}
            >
              <span className="llmwiki-search-item-icon">
                <WikiFileIcon doc={file} />
              </span>
              <div className="llmwiki-search-item-body">
                <div className="llmwiki-search-item-head">
                  <span className="llmwiki-search-item-title">
                    <HighlightText text={file.filename} query={debounced} />
                  </span>
                  <div className="llmwiki-search-item-badges">
                    <Badge variant="secondary">{ARCHIVE_MATCH_LABELS[hit.match_type] ?? hit.match_type}</Badge>
                    <Badge variant="outline">{formatSize(file.size)}</Badge>
                  </div>
                </div>
                <div className="llmwiki-search-item-path">
                  <HighlightText text={file.relative_path} query={debounced} />
                </div>
                {hit.snippet ? (
                  <div className="llmwiki-search-snippet">
                    <HighlightText text={hit.snippet} query={debounced} />
                  </div>
                ) : null}
              </div>
            </CommandItem>
          )
        })
      )}
    </SearchModalShell>
  )
}

export function MirrorSearchDialog({
  open,
  onOpenChange,
  onSelectItem,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelectItem: (itemId: string) => void
}) {
  const { activeSpace, activeSpaceId } = useAuth()
  const [query, setQuery] = React.useState("")
  const [categoryFilter, setCategoryFilter] = React.useState<MirrorCategoryFilter>("all")

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        setQuery("")
        setCategoryFilter("all")
      }
      onOpenChange(nextOpen)
    },
    [onOpenChange],
  )

  const debounced = useDebounced(query.trim(), 180)
  const search = useQuery({
    queryKey: ["mirror-modal-search", activeSpaceId, debounced, categoryFilter],
    queryFn: () =>
      searchMirrorItems({
        q: debounced,
        ...(categoryFilter === "all" ? {} : { category: categoryFilter }),
        limit: 30,
      }),
    enabled: open,
    placeholderData: keepPreviousData,
  })

  const hits = search.data?.results ?? []
  const hasQuery = debounced.length > 0
  const activeCategoryMeta = categoryFilter === "all" ? null : getMirrorCategoryUi(categoryFilter)

  return (
    <SearchModalShell
      open={open}
      onOpenChange={handleOpenChange}
      title="搜索蓝图"
      description="按标题、标识、摘要或结构化内容检索蓝图条目（支持语义/混合召回与 7 大维度筛选）"
      placeholder="搜索蓝图标题、标识、摘要或正文内容…"
      query={query}
      onQueryChange={setQuery}
      fetching={search.isFetching}
      scopeBar={
        <>
          <div className="llmwiki-search-scope-group">
            <span className="llmwiki-search-scope-pill">
              {activeSpace?.name ? `${activeSpace.name} · 蓝图` : "蓝图资产"}
            </span>
            {activeCategoryMeta ? (
              <button
                type="button"
                className="llmwiki-search-scope-action"
                data-active="true"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setCategoryFilter("all")}
                title="点击恢复全部类型"
              >
                类型：{activeCategoryMeta.label} ×
              </button>
            ) : null}
          </div>
          <span>
            {search.isFetching && hits.length === 0 ? "检索中…" : `${hits.length} 条结果`}
          </span>
        </>
      }
      filterBar={
        <div className="llmwiki-search-filter-group" role="radiogroup" aria-label="按类型筛选蓝图条目">
          <button
            type="button"
            role="radio"
            aria-checked={categoryFilter === "all"}
            className="llmwiki-search-filter-chip"
            data-active={categoryFilter === "all" ? "true" : "false"}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setCategoryFilter("all")}
          >
            全部
          </button>
          {MIRROR_CATEGORY_LIST.map((cat) => {
            const Icon = cat.icon
            const selected = categoryFilter === cat.key
            return (
              <button
                key={cat.key}
                type="button"
                role="radio"
                aria-checked={selected}
                className="llmwiki-search-filter-chip"
                data-active={selected ? "true" : "false"}
                title={`${cat.label}：${cat.description}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setCategoryFilter((prev) => nextMirrorCategoryFilter(prev, cat.key))}
              >
                <Icon className={selected ? undefined : cat.toneClass} />
                <span>{cat.label}</span>
              </button>
            )
          })}
        </div>
      }
    >
      {search.isError ? (
        <ErrorState error={search.error} onRetry={() => void search.refetch()} />
      ) : search.isLoading || (search.isFetching && hits.length === 0) ? (
        <RowsSkeleton rows={4} />
      ) : hits.length === 0 ? (
        <SearchEmptyBlock
          icon={<FileSearchIcon />}
          title={
            activeCategoryMeta
              ? `没有匹配的「${activeCategoryMeta.label}」条目`
              : "没有匹配的蓝图条目"
          }
          description={
            hasQuery
              ? activeCategoryMeta
                ? `未在「${activeCategoryMeta.label}」中找到包含“${debounced}”的条目`
                : `未找到包含“${debounced}”的标题、标识或摘要内容`
              : activeCategoryMeta
                ? `当前空间暂无「${activeCategoryMeta.label}」类型的蓝图条目`
                : "当前空间暂无蓝图条目，可先在目录树新建条目或导入流程"
          }
          action={
            activeCategoryMeta ? (
              <button
                type="button"
                className="llmwiki-search-scope-action"
                data-active="true"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setCategoryFilter("all")}
              >
                查看全部类型
              </button>
            ) : null
          }
        />
      ) : (
        hits.map((hit) => {
          const catUi = getMirrorCategoryUi(hit.category)
          const Icon = catUi.icon
          const pathLine = formatMirrorHitPath(hit)
          const snippet = resolveMirrorHitSnippet(hit, debounced)
          return (
            <CommandItem
              key={hit.item_id}
              value={`${hit.item_id} ${hit.title} ${hit.slug}`}
              className="llmwiki-search-item"
              onSelect={() => {
                handleOpenChange(false)
                onSelectItem(hit.item_id)
              }}
            >
              <span className="llmwiki-search-item-icon">
                <Icon className={catUi.toneClass} />
              </span>
              <div className="llmwiki-search-item-body">
                <div className="llmwiki-search-item-head">
                  <span className="llmwiki-search-item-title">
                    <HighlightText text={hit.title} query={debounced} />
                  </span>
                  <div className="llmwiki-search-item-badges">
                    {hit.status === "deprecated" ? <Badge variant="outline">已废弃</Badge> : null}
                    {hit.status === "verified" ? <Badge variant="outline">已核实</Badge> : null}
                    <Badge variant="secondary">{catUi.label}</Badge>
                  </div>
                </div>
                <div className="llmwiki-search-item-path llmwiki-search-item-slug">
                  <HighlightText text={pathLine} query={debounced} />
                </div>
                {snippet ? (
                  <div className="llmwiki-search-snippet">
                    <HighlightText text={snippet} query={debounced} />
                  </div>
                ) : null}
              </div>
            </CommandItem>
          )
        })
      )}
    </SearchModalShell>
  )
}
