import * as React from "react"
import { useLocation, useParams, useSearchParams } from "react-router"
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangleIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  CompassIcon,
  EyeIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  FilePlusIcon,
  FoldVerticalIcon,
  FolderIcon,
  FolderInputIcon,
  FolderPenIcon,
  FolderPlusIcon,
  HistoryIcon,
  InfoIcon,
  Link2Icon,
  ListTreeIcon,
  LocateFixedIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SaveIcon,
  SearchIcon,
  Share2Icon,
  SparklesIcon,
  Trash2Icon,
  UnfoldVerticalIcon,
  XIcon,
} from "lucide-react"
import { DiffViewer } from "@/components/blocks/diff-viewer"
import { Markdown } from "@/components/blocks/markdown"
import { ReferencesBlock } from "@/components/blocks/references-block"
import { AppLink, useAppNavigate } from "@/components/blocks/router"
import { Actions, Body, Inline, NavItem, NavList, Page, Panel, Row, Rows, ScrollRegion, Section, Split, SplitSideTrigger, Stack } from "@/components/blocks/surfaces"
import { StatusBadge } from "@/components/blocks/status-badge"
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { Time, formatNumber } from "@/components/blocks/format"
import { useConfirm } from "@/components/blocks/confirm"
import { notify } from "@/components/blocks/notify"
import { useContainerWidth } from "@/components/blocks/use-container-width"
import { PromoteDialog, type PromoteTargetDoc } from "@/components/promote-dialog"
import { SearchHighlightBar } from "@/components/search-highlight-bar"
import { WikiSearchDialog } from "@/components/search-modal"
import { WikiEditor } from "@/components/wiki-editor"
import { useApp } from "@/context/app-context"
import { useAuth } from "@/context/auth-context"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  ApiError,
  deleteDocument,
  getBacklinks,
  getDocument,
  getFolderOverview,
  getForwardReferences,
  getMirrorTree,
  getRevision,
  getWikiTree,
  listDocuments,
  listPageHistory,
  moveDocument,
  moveFolder,
  patchDocumentContent,
  restoreRevision,
  triggerArchiveIngest,
  updateDocumentContent,
  updateDocumentMetadata,
} from "@/lib/api"
import { resolveWikiStaleArchiveSources } from "@/lib/archive-sync"
import { useDocumentTitle } from "@/lib/document-title"
import { scrollToSectionSlug } from "@/lib/dom-highlight"
import { WikiFileIcon, WikiFolderIcon, WikiPageTypeIcon } from "@/lib/file-icons"
import { folderLabel, formatFolderPathLabel, resolveUiLang, type UiLang } from "@/lib/folder-labels"
import { isImeComposingEvent } from "@/lib/global-search-helpers"
import { headingSlugify } from "@/lib/search-snippet"
import { buildSearchHitUrl } from "@/lib/space-route"
import { ancestorFolderKeys, resolveFolderRowClick } from "@/lib/tree-interaction"
import {
  createBlueprintCardResolver,
  createWikiLinkPreviewResolver,
} from "@/lib/markdown-preview"
import {
  buildBlueprintLinkIndex,
  buildMirrorItemTargetUrl,
  buildWikiLinkIndex,
  buildWikiTargetUrl,
  parseBlueprintLinkTarget,
  parseCommaList,
  prepareWikiMarkdown,
  resolveBlueprintLinkTarget,
  resolveRefToDocId,
  resolveWikiLinkTarget,
} from "@/lib/wiki-links"
import {
  domainToneClass,
  filterAncestorBreadcrumbs,
  previewChildFolders,
  resolveWikiPageTypeStats,
} from "@/lib/wiki-overview"
import { WikiTreeDialogs, type TreeDialogState } from "@/pages/wiki-tree-dialogs"
import type { Document, DocumentListItem, PageRevision, WikiFolder } from "@/types"

function pageTypeOf(doc: { relative_path?: string | undefined; path?: string | undefined; page_type?: string | undefined }): string {
  if (doc.page_type) return doc.page_type
  const subdir = (doc.relative_path ?? doc.path ?? "").replace(/^\/+/, "").split("/")[1] ?? ""
  return ({ entities: "entity", concepts: "concept", experiences: "experience", ledgers: "ledger", sources: "source", synthesis: "synthesis", comparisons: "comparison", queries: "query" } as Record<string, string>)[subdir] ?? "page"
}

type TreeNode = {
  key: string
  segment: string
  folderPath?: string
  folder?: WikiFolder
  doc?: DocumentListItem
  children?: TreeNode[]
}
type TreeModel = { nodes: TreeNode[]; folderKeys: string[]; ancestors: Map<string, string[]> }
type DragPayload = { kind: "doc"; id: string; folder: string } | { kind: "folder"; path: string }

const TREE_OVERRIDES_KEY = "llmwiki:wiki:tree-overrides"

function folderPathOfDoc(doc: { relative_path?: string | undefined; path?: string | undefined }): string {
  const raw = (doc.relative_path ?? doc.path ?? "").replace(/^\/+/, "").replace(/^wiki\//, "")
  const idx = raw.lastIndexOf("/")
  return idx >= 0 ? raw.slice(0, idx) : ""
}

/**
 * Pages maintained by `llmwiki reindex`; mirrors RESERVED_TOP_LEVEL_WIKI_PAGES in
 * src/engine/wiki_org.ts. The API rejects moving/archiving/deleting them.
 */
const SYSTEM_PAGE_PATHS = new Set(["wiki/overview.md"])

const LEGACY_FOLDER_ROOTS = new Set([
  "concepts",
  "entities",
  "devices",
  "synthesis",
  "comparisons",
  "queries",
  "experiences",
  "ledgers",
  "sources",
  "templates",
  "raw",
])

function canClusterFolder(folderPath: string): boolean {
  const parts = folderPath.split("/").filter(Boolean)
  if (parts.length === 0 || parts.length >= 4) return false
  return !LEGACY_FOLDER_ROOTS.has(parts[0]!.toLowerCase())
}

function isSystemPage(doc: { relative_path?: string | undefined; path?: string | undefined }): boolean {
  const rel = (doc.relative_path ?? doc.path ?? "").replace(/^\/+/, "").toLowerCase()
  return SYSTEM_PAGE_PATHS.has(rel) || rel === "overview.md" || rel.endsWith("/_overview.md")
}

/** Total pages under a subtree, including nested folders and the currently filtered/archived view. */
function countTreeDocs(nodes: TreeNode[]): number {
  let count = 0
  for (const node of nodes) {
    if (node.doc !== undefined) count += 1
    if (node.children !== undefined) count += countTreeDocs(node.children)
  }
  return count
}

function buildTree(folders: WikiFolder[], documents: DocumentListItem[], typeFilter: string): TreeModel {
  const folderByPath = new Map(folders.map((f) => [f.path, f]))
  const nodes: TreeNode[] = []
  const folderKeys: string[] = []
  const ancestors = new Map<string, string[]>()
  const index = new Map<string, TreeNode>()

  const ensureFolderChain = (folderPath: string): { level: TreeNode[]; chain: string[] } => {
    if (!folderPath) return { level: nodes, chain: [] }
    const parts = folderPath.split("/").filter(Boolean)
    const chain: string[] = []
    let level = nodes
    let prefix = ""
    for (const part of parts) {
      prefix = prefix === "" ? part : `${prefix}/${part}`
      let folderNode = index.get(prefix)
      if (folderNode === undefined) {
        const meta = folderByPath.get(prefix)
        folderNode = {
          key: `folder:${prefix}`,
          segment: part,
          folderPath: prefix,
          ...(meta ? { folder: meta } : {}),
          children: [],
        }
        index.set(prefix, folderNode)
        folderKeys.push(folderNode.key)
        level.push(folderNode)
      }
      chain.push(folderNode.key)
      level = folderNode.children ?? (folderNode.children = [])
    }
    return { level, chain }
  }

  // Empty folders only in the unfiltered view. System pages are a separate filter,
  // hidden from "全部类型" and every page-type filter.
  if (typeFilter === "all") {
    for (const folder of folders) {
      ensureFolderChain(folder.path)
    }
  }

  for (const doc of documents) {
    const system = isSystemPage(doc)
    if (typeFilter === "system") {
      if (!system) continue
    } else if (system || (typeFilter !== "all" && pageTypeOf(doc) !== typeFilter)) {
      continue
    }
    const folderPath = folderPathOfDoc(doc)
    const { level, chain } = ensureFolderChain(folderPath)
    level.push({ key: `doc:${doc.id}`, segment: doc.title || doc.filename, doc })
    ancestors.set(doc.id, chain)
  }

  return { nodes, folderKeys, ancestors }
}

/** Folders (by sort_order then label), then documents. */
function sortNodes(nodes: TreeNode[], lang: "zh" | "en"): TreeNode[] {
  return [...nodes].sort((a, b) => {
    const folderA = a.children === undefined ? 1 : 0
    const folderB = b.children === undefined ? 1 : 0
    if (folderA !== folderB) return folderA - folderB
    if (folderA === 0) {
      const sa = a.folder?.sort_order ?? 0
      const sb = b.folder?.sort_order ?? 0
      if (sa !== sb) return sa - sb
    }
    const nameA = a.children === undefined ? (a.doc?.title || a.segment) : folderLabel(a.segment, lang, a.folder)
    const nameB = b.children === undefined ? (b.doc?.title || b.segment) : folderLabel(b.segment, lang, b.folder)
    return nameA.localeCompare(nameB, lang === "en" ? "en" : "zh-Hans-CN")
  })
}

function TreeRows({
  nodes,
  depth,
  lang,
  isOpen,
  toggle,
  onFolderClick,
  currentId,
  currentFolderPath,
  dragOverKey,
  setDragOverKey,
  onDropOnFolder,
  onOpenDialog,
  onDeleteDoc,
}: {
  nodes: TreeNode[]
  depth: number
  lang: "zh" | "en"
  isOpen: (key: string) => boolean
  toggle: (key: string) => void
  onFolderClick: (folderPath: string, key: string) => void
  currentId?: string | undefined
  currentFolderPath?: string | undefined
  dragOverKey: string | null
  setDragOverKey: (key: string | null) => void
  onDropOnFolder: (targetFolder: string, payload: DragPayload) => void
  onOpenDialog: (dialog: TreeDialogState) => void
  onDeleteDoc: (doc: DocumentListItem) => void
}) {
  const sorted = sortNodes(nodes, lang)
  const depthStyle = { "--wiki-tree-depth": depth } as React.CSSProperties
  return (
    <>
      {sorted.map((node) => {
        if (node.children !== undefined && node.folderPath !== undefined) {
          const folderPath = node.folderPath
          const folderObj: WikiFolder = node.folder ?? {
            path: folderPath,
            display_name: "",
            description: "",
            sort_order: 0,
            created_at: "",
            updated_at: "",
            direct_count: 0,
            total_count: 0,
          }
          const open = isOpen(node.key)
          const label = folderLabel(node.segment, lang, node.folder)
          const count = countTreeDocs(node.children ?? [])
          const isDropTarget = dragOverKey === node.key
          const canCluster = canClusterFolder(folderPath)
          const menuItems = (
            <>
              <DropdownMenuItem onSelect={() => onOpenDialog({ kind: "create-folder", parentPath: folderPath })}>
                <FolderPlusIcon />新建子目录
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onOpenDialog({ kind: "create-page", folderPath })}>
                <FilePlusIcon />在此新建页面
              </DropdownMenuItem>
              {canCluster ? (
                <DropdownMenuItem onSelect={() => onOpenDialog({ kind: "auto-cluster", folder: folderObj })}>
                  <SparklesIcon />智能聚类
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => onOpenDialog({ kind: "edit-folder", folder: folderObj })}>
                <PencilIcon />编辑目录
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onOpenDialog({ kind: "move-folder", folder: folderObj })}>
                <FolderPenIcon />移动 / 重命名
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => onOpenDialog({ kind: "delete-folder", folder: folderObj })}>
                <Trash2Icon />删除目录
              </DropdownMenuItem>
            </>
          )
          const ctxItems = (
            <>
              <ContextMenuItem onSelect={() => onOpenDialog({ kind: "create-folder", parentPath: folderPath })}>
                <FolderPlusIcon />新建子目录
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => onOpenDialog({ kind: "create-page", folderPath })}>
                <FilePlusIcon />在此新建页面
              </ContextMenuItem>
              {canCluster ? (
                <ContextMenuItem onSelect={() => onOpenDialog({ kind: "auto-cluster", folder: folderObj })}>
                  <SparklesIcon />智能聚类
                </ContextMenuItem>
              ) : null}
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => onOpenDialog({ kind: "edit-folder", folder: folderObj })}>
                <PencilIcon />编辑目录
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => onOpenDialog({ kind: "move-folder", folder: folderObj })}>
                <FolderPenIcon />移动 / 重命名
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem variant="destructive" onSelect={() => onOpenDialog({ kind: "delete-folder", folder: folderObj })}>
                <Trash2Icon />删除目录
              </ContextMenuItem>
            </>
          )
          return (
            <React.Fragment key={node.key}>
              <ContextMenu>
                <ContextMenuTrigger asChild>
                  <div
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData("application/x-llmwiki-tree", JSON.stringify({ kind: "folder", path: folderPath } satisfies DragPayload))
                      e.dataTransfer.effectAllowed = "move"
                    }}
                    onDragOver={(e) => {
                      e.preventDefault()
                      if (dragOverKey !== node.key) setDragOverKey(node.key)
                    }}
                    onDragLeave={() => {
                      if (dragOverKey === node.key) setDragOverKey(null)
                    }}
                    onDrop={(e) => {
                      e.preventDefault()
                      setDragOverKey(null)
                      const raw = e.dataTransfer.getData("application/x-llmwiki-tree")
                      if (!raw) return
                      try {
                        onDropOnFolder(folderPath, JSON.parse(raw) as DragPayload)
                      } catch {
                        // ignore invalid drag payload
                      }
                    }}
                    data-depth={depth}
                    style={depthStyle}
                    className={isDropTarget ? "wiki-tree-row bg-accent/50" : "wiki-tree-row"}
                  >
                    <NavItem
                      icon={<WikiFolderIcon open={open} />}
                      active={currentFolderPath === folderPath}
                      onSelect={() => onFolderClick(folderPath, node.key)}
                      trailing={
                        <Inline gap="xs">
                          <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={open ? `折叠 ${label}` : `展开 ${label}`}
                            onClick={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                              toggle(node.key)
                            }}
                          >
                            {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
                          </Button>
                          <span className="wiki-tree-row-actions">
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  aria-label={`操作目录 ${label}`}
                                  onClick={(e) => {
                                    e.preventDefault()
                                    e.stopPropagation()
                                  }}
                                >
                                  <MoreHorizontalIcon />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>{menuItems}</DropdownMenuContent>
                            </DropdownMenu>
                          </span>
                        </Inline>
                      }
                    >
                      <span className="wiki-tree-folder-label">{label}</span>
                    </NavItem>
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent onClick={(event) => event.stopPropagation()}>{ctxItems}</ContextMenuContent>
              </ContextMenu>
              {open ? (
                <TreeRows
                  nodes={node.children}
                  depth={depth + 1}
                  lang={lang}
                  isOpen={isOpen}
                  toggle={toggle}
                  onFolderClick={onFolderClick}
                  currentId={currentId}
                  currentFolderPath={currentFolderPath}
                  dragOverKey={dragOverKey}
                  setDragOverKey={setDragOverKey}
                  onDropOnFolder={onDropOnFolder}
                  onOpenDialog={onOpenDialog}
                  onDeleteDoc={onDeleteDoc}
                />
              ) : null}
            </React.Fragment>
          )
        }
        const doc = node.doc as DocumentListItem
        const system = isSystemPage(doc)
        const docActions = system ? null : (
          <span className="wiki-tree-row-actions">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`操作页面 ${doc.title || doc.filename}`}
                  onClick={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                  }}
                >
                  <MoreHorizontalIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
                <DropdownMenuItem onSelect={() => onOpenDialog({ kind: "move-doc", doc })}>
                  <FolderInputIcon />移动 / 重命名
                </DropdownMenuItem>
                {doc.archived_at ? (
                  <DropdownMenuItem onSelect={() => onOpenDialog({ kind: "reopen-doc", doc })}>
                    <ArchiveRestoreIcon />重新启用
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onSelect={() => onOpenDialog({ kind: "archive-doc", doc })}>
                    <ArchiveIcon />归档页面
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => onDeleteDoc(doc)}>
                  <Trash2Icon />删除页面
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        )
        const docTrailing = system || doc.archived_at ? (
          <Inline gap="xs">
            {system ? <StatusBadge status="system" /> : null}
            {doc.archived_at ? <StatusBadge status="archived" /> : null}
            {docActions}
          </Inline>
        ) : docActions
        return (
          <React.Fragment key={node.key}>
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <div
                  draggable={!system}
                  data-depth={depth}
                  style={depthStyle}
                  className={doc.archived_at ? "wiki-tree-row is-archived" : "wiki-tree-row"}
                  onDragStart={(e) => {
                    if (system) {
                      e.preventDefault()
                      return
                    }
                    e.dataTransfer.setData(
                      "application/x-llmwiki-tree",
                      JSON.stringify({ kind: "doc", id: doc.id, folder: folderPathOfDoc(doc) } satisfies DragPayload),
                    )
                    e.dataTransfer.effectAllowed = "move"
                  }}
                >
                  <NavItem
                    to={`/wiki/${encodeURIComponent(doc.id)}`}
                    active={doc.id === currentId}
                    icon={<WikiFileIcon doc={doc} treeAligned />}
                    trailing={docTrailing}
                  >
                    {doc.title || doc.filename}
                  </NavItem>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent onClick={(event) => event.stopPropagation()}>
                {system ? (
                  <ContextMenuItem disabled>系统导航页由系统自动维护</ContextMenuItem>
                ) : (
                  <>
                    <ContextMenuItem onSelect={() => onOpenDialog({ kind: "move-doc", doc })}>
                      <FolderInputIcon />移动 / 重命名
                    </ContextMenuItem>
                    {doc.archived_at ? (
                      <ContextMenuItem onSelect={() => onOpenDialog({ kind: "reopen-doc", doc })}>
                        <ArchiveRestoreIcon />重新启用
                      </ContextMenuItem>
                    ) : (
                      <ContextMenuItem onSelect={() => onOpenDialog({ kind: "archive-doc", doc })}>
                        <ArchiveIcon />归档页面
                      </ContextMenuItem>
                    )}
                    <ContextMenuSeparator />
                    <ContextMenuItem variant="destructive" onSelect={() => onDeleteDoc(doc)}>
                      <Trash2Icon />删除页面
                    </ContextMenuItem>
                  </>
                )}
              </ContextMenuContent>
            </ContextMenu>
          </React.Fragment>
        )
      })}
    </>
  )
}

function useWikiPane({
  folders,
  documents,
  currentId,
  currentFolderPath,
  typeFilter,
  onTypeFilterChange,
  showArchived = false,
  onShowArchivedChange,
  onOpenSearch,
  onOpenDialog,
}: {
  folders: WikiFolder[]
  documents: DocumentListItem[]
  currentId?: string | undefined
  currentFolderPath?: string | undefined
  typeFilter: string
  onTypeFilterChange: (value: string) => void
  showArchived?: boolean | undefined
  onShowArchivedChange?: ((v: boolean) => void) | undefined
  onOpenSearch: () => void
  onOpenDialog: (dialog: TreeDialogState) => void
}) {
  const { settings } = useApp()
  const navigate = useAppNavigate()
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const lang: UiLang = resolveUiLang(settings?.ui_language)
  const [dragOverKey, setDragOverKey] = React.useState<string | null>(null)
  // Folders are collapsed by default; only the open page's ancestors are expanded. `overrides` records
  // explicit user choices (toggle / expand-all / collapse-all) so they win over the derived default.
  const [overrides, setOverrides] = React.useState<ReadonlyMap<string, boolean>>(() => {
    try {
      const raw = window.localStorage.getItem(TREE_OVERRIDES_KEY)
      if (raw === null) return new Map()
      const parsed: unknown = JSON.parse(raw)
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return new Map()
      return new Map(Object.entries(parsed).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"))
    } catch {
      return new Map()
    }
  })
  const commitOverrides = React.useCallback((next: ReadonlyMap<string, boolean>) => {
    try {
      window.localStorage.setItem(TREE_OVERRIDES_KEY, JSON.stringify(Object.fromEntries(next)))
    } catch {
      // ignore storage write errors
    }
    setOverrides(next)
  }, [])

  const tree = React.useMemo(() => buildTree(folders, documents, typeFilter), [folders, documents, typeFilter])
  const totalBusinessDocs = React.useMemo(
    () => documents.filter((doc) => !isSystemPage(doc)).length,
    [documents],
  )

  const invalidateTree = React.useCallback(async (docId?: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["wiki-tree"] }),
      queryClient.invalidateQueries({ queryKey: ["wiki-overview"] }),
      queryClient.invalidateQueries({ queryKey: ["wiki-link-documents"] }),
      queryClient.invalidateQueries({ queryKey: ["documents", "wiki"] }),
      queryClient.invalidateQueries({ queryKey: ["workspace"] }),
      ...(docId ? [queryClient.invalidateQueries({ queryKey: ["document", docId] })] : []),
    ])
  }, [queryClient])

  const moveDocMut = useMutation({
    mutationFn: ({ id, targetFolder }: { id: string; targetFolder: string }) =>
      moveDocument(id, { target_folder: targetFolder }),
    onSuccess: async (_res, vars) => {
      notify.success("已移动页面")
      await invalidateTree(vars.id)
    },
    onError: (err) => notify.error(err, "移动页面失败"),
  })

  const moveFolderMut = useMutation({
    mutationFn: ({ fromPath, toPath }: { fromPath: string; toPath: string }) =>
      moveFolder({ from_path: fromPath, to_path: toPath }),
    onSuccess: async () => {
      notify.success("已移动目录")
      await invalidateTree()
    },
    onError: (err) => notify.error(err, "移动目录失败"),
  })

  const deleteDocMut = useMutation({
    mutationFn: (id: string) => deleteDocument(id),
    onSuccess: async (_res, id) => {
      notify.success("页面已删除")
      await invalidateTree(id)
      if (id === currentId) navigate("/wiki")
    },
    onError: (err) => notify.error(err, "删除页面失败"),
  })

  const handleDropOnFolder = (targetFolder: string, payload: DragPayload) => {
    if (payload.kind === "doc") {
      if (payload.folder === targetFolder) return
      moveDocMut.mutate({ id: payload.id, targetFolder })
      return
    }
    const seg = payload.path.includes("/") ? payload.path.slice(payload.path.lastIndexOf("/") + 1) : payload.path
    const toPath = targetFolder ? `${targetFolder}/${seg}` : seg
    if (toPath === payload.path || toPath.startsWith(`${payload.path}/`)) return
    moveFolderMut.mutate({ fromPath: payload.path, toPath })
  }

  const handleDeleteDoc = async (doc: DocumentListItem) => {
    const ok = await confirm({
      title: `删除页面“${doc.title || doc.filename}”？`,
      description: "页面将移入回收站（软删除），与业务「归档」不同，可在历史记录中恢复。",
      confirmLabel: "删除",
      destructive: true,
    })
    if (ok) deleteDocMut.mutate(doc.id)
  }

  const currentAncestors = React.useMemo(() => {
    if (currentId !== undefined) return tree.ancestors.get(currentId) ?? []
    return ancestorFolderKeys(currentFolderPath, false)
  }, [currentFolderPath, currentId, tree.ancestors])
  const isOpen = (key: string) => overrides.get(key) ?? currentAncestors.includes(key)
  const toggle = (key: string) => {
    commitOverrides(new Map(overrides).set(key, !isOpen(key)))
  }
  const handleFolderClick = (folderPath: string, key: string) => {
    const res = resolveFolderRowClick({
      key,
      isSelected: currentFolderPath === folderPath,
      isOpen: isOpen(key),
      overrides,
    })
    if (res.nextOverrides !== null) commitOverrides(res.nextOverrides)
    if (res.action === "select") navigate(`/wiki/folder/${folderPath}`)
  }
  const expandAll = () => commitOverrides(new Map(tree.folderKeys.map((key) => [key, true])))
  const collapseAll = () => commitOverrides(new Map(tree.folderKeys.map((key) => [key, false])))
  const allOpen = tree.folderKeys.length > 0 && tree.folderKeys.every((key) => isOpen(key))
  const locateCurrent = () => {
    const next = new Map(overrides)
    for (const key of currentAncestors) next.set(key, true)
    commitOverrides(next)
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      document.querySelector('ul[aria-label="Wiki 页面"] [aria-current="page"]')?.scrollIntoView({ block: "center", behavior: "smooth" })
    }))
  }

  const sideTitle = (
    <>
      <BookOpenIcon className="llmwiki-tone-indigo" aria-hidden="true" />
      <span className="truncate">知识</span>
    </>
  )

  const sideActions = (
    <>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="搜索 Wiki"
        title="搜索 Wiki (⌘K)"
        onClick={onOpenSearch}
      >
        <SearchIcon />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="新建目录"
        title="新建目录"
        onClick={() => onOpenDialog({ kind: "create-folder", parentPath: "" })}
      >
        <FolderPlusIcon />
      </Button>
    </>
  )

  const sideSubheader = (
    <div className="llmwiki-tree-header">
      <Select value={typeFilter} onValueChange={onTypeFilterChange}>
        <SelectTrigger aria-label="按页面类型筛选" className="shrink-0">
          <SelectValue placeholder="全部类型" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">全部类型</SelectItem>
          <SelectItem value="concept"><span className="llmwiki-select-option"><WikiPageTypeIcon pageType="concept" />概念</span></SelectItem>
          <SelectItem value="entity"><span className="llmwiki-select-option"><WikiPageTypeIcon pageType="entity" />实体</span></SelectItem>
          <SelectItem value="experience"><span className="llmwiki-select-option"><WikiPageTypeIcon pageType="experience" />经验</span></SelectItem>
          <SelectItem value="ledger"><span className="llmwiki-select-option"><WikiPageTypeIcon pageType="ledger" />台账</span></SelectItem>
          <SelectItem value="synthesis"><span className="llmwiki-select-option"><WikiPageTypeIcon pageType="synthesis" />综合</span></SelectItem>
          <SelectItem value="comparison"><span className="llmwiki-select-option"><WikiPageTypeIcon pageType="comparison" />对比</span></SelectItem>
          <SelectItem value="query"><span className="llmwiki-select-option"><WikiPageTypeIcon pageType="query" />问题</span></SelectItem>
          <SelectItem value="page"><span className="llmwiki-select-option"><WikiPageTypeIcon pageType="page" />普通页面</span></SelectItem>
          <SelectSeparator />
          <SelectItem value="system"><span className="llmwiki-select-option"><WikiPageTypeIcon pageType="system" />系统</span></SelectItem>
        </SelectContent>
      </Select>
      <div className="llmwiki-tree-header-actions">
        {onShowArchivedChange ? (
          <Button
            size="icon-sm"
            variant={showArchived ? "secondary" : "ghost"}
            aria-label={showArchived ? "隐藏已归档页面" : "显示已归档页面"}
            aria-pressed={showArchived}
            title={showArchived ? "隐藏已归档页面" : "显示已归档页面"}
            onClick={() => onShowArchivedChange(!showArchived)}
          >
            <ArchiveIcon />
          </Button>
        ) : null}
        <Button size="icon-sm" variant="ghost" aria-label="定位当前页面" title="定位当前页面" onClick={locateCurrent}>
          <LocateFixedIcon />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={allOpen ? "全部折叠" : "全部展开"}
          title={allOpen ? "全部折叠" : "全部展开"}
          onClick={allOpen ? collapseAll : expandAll}
        >
          {allOpen ? <FoldVerticalIcon /> : <UnfoldVerticalIcon />}
        </Button>
      </div>
    </div>
  )

  const side = (
    <Stack gap="sm">
      {tree.nodes.length === 0 ? (
        <EmptyState
          title={typeFilter === "all" ? "工作区还没有 wiki 页面" : "没有符合筛选的页面"}
        />
      ) : null}
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          const raw = e.dataTransfer.getData("application/x-llmwiki-tree")
          if (!raw) return
          try {
            const payload = JSON.parse(raw) as DragPayload
            if (payload.kind === "doc" && payload.folder !== "") {
              e.preventDefault()
              setDragOverKey(null)
              handleDropOnFolder("", payload)
            } else if (payload.kind === "folder" && payload.path.includes("/")) {
              e.preventDefault()
              setDragOverKey(null)
              handleDropOnFolder("", payload)
            }
          } catch {
            // ignore
          }
        }}
      >
        <NavList label="Wiki 页面">
          <NavItem
            icon={<CompassIcon className="llmwiki-tone-indigo" />}
            to="/wiki"
            active={currentId === undefined && !currentFolderPath}
            trailing={<span className="text-xs tabular-nums text-muted-foreground">{formatNumber(totalBusinessDocs)}</span>}
          >
            {lang === "en" ? "Overview" : "知识总览"}
          </NavItem>
          <TreeRows
            nodes={tree.nodes}
            depth={0}
            lang={lang}
            isOpen={isOpen}
            toggle={toggle}
            onFolderClick={handleFolderClick}
            currentId={currentId}
            currentFolderPath={currentFolderPath}
            dragOverKey={dragOverKey}
            setDragOverKey={setDragOverKey}
            onDropOnFolder={handleDropOnFolder}
            onOpenDialog={onOpenDialog}
            onDeleteDoc={handleDeleteDoc}
          />
        </NavList>
      </div>
    </Stack>
  )

  return { sideTitle, sideActions, sideSubheader, side }
}

type OutlineEntry = { id: string; text: string; level: number }
type ReaderDialog = "info" | "backlinks" | "forward" | "history" | "toc" | null

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT"
}

function PageInfoDialog({
  doc,
  isReadOnly,
  backlinkCount,
  forwardCount,
  onClose,
  onNavigateArchive,
  onOpenMoveDialog,
  onSaved,
}: {
  doc: Document
  isReadOnly: boolean
  backlinkCount: number
  forwardCount: number
  onClose: () => void
  onNavigateArchive: (archiveId: string) => void
  onOpenMoveDialog: (dialog: TreeDialogState) => void
  onSaved: () => Promise<void>
}) {
  const [pageType, setPageType] = React.useState(pageTypeOf(doc))
  const [confidence, setConfidence] = React.useState(doc.confidence || "")
  const [pageStatus, setPageStatus] = React.useState(doc.page_status || "")
  const [lastVerified, setLastVerified] = React.useState(doc.last_verified || "")
  const [reviewAfter, setReviewAfter] = React.useState(doc.review_after || "")
  const [tagsText, setTagsText] = React.useState((doc.tags ?? []).join(", "))
  const [aliasesText, setAliasesText] = React.useState((doc.aliases ?? []).join(", "))

  const parsedTags = React.useMemo(() => parseCommaList(tagsText), [tagsText])
  const parsedAliases = React.useMemo(() => parseCommaList(aliasesText), [aliasesText])

  const saveMetaMut = useMutation({
    mutationFn: () =>
      updateDocumentMetadata(doc.id, {
        page_type: pageType,
        confidence,
        page_status: pageStatus,
        last_verified: lastVerified.trim(),
        review_after: reviewAfter.trim(),
        tags: parsedTags,
        aliases: parsedAliases,
        expected_version: doc.version,
      }),
    onSuccess: async () => {
      notify.success("页面元信息已保存")
      await onSaved()
      onClose()
    },
    onError: (err) => notify.error(err, "保存元信息失败"),
  })

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>页面信息与元信息</DialogTitle>
          <DialogDescription>{doc.title || doc.filename}</DialogDescription>
        </DialogHeader>
        <Stack gap="md">
          <div className="llmwiki-meta-form-grid">
            <Stack gap="xs">
              <Label htmlFor="meta-page-type">页面类型</Label>
              <Select value={pageType} disabled={isReadOnly} onValueChange={setPageType}>
                <SelectTrigger id="meta-page-type" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="concept">概念 (concept)</SelectItem>
                  <SelectItem value="entity">实体 (entity)</SelectItem>
                  <SelectItem value="experience">经验 (experience)</SelectItem>
                  <SelectItem value="ledger">台账 (ledger)</SelectItem>
                  <SelectItem value="synthesis">综合 (synthesis)</SelectItem>
                  <SelectItem value="comparison">对比 (comparison)</SelectItem>
                  <SelectItem value="query">问题 (query)</SelectItem>
                  <SelectItem value="page">页面 (page)</SelectItem>
                </SelectContent>
              </Select>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="meta-confidence">置信度</Label>
              <Select
                value={confidence || "__unset__"}
                disabled={isReadOnly}
                onValueChange={(v) => setConfidence(v === "__unset__" ? "" : v)}
              >
                <SelectTrigger id="meta-confidence" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__unset__">未设置</SelectItem>
                  <SelectItem value="high">高置信 (high)</SelectItem>
                  <SelectItem value="medium">中置信 (medium)</SelectItem>
                  <SelectItem value="low">低置信 (low)</SelectItem>
                </SelectContent>
              </Select>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="meta-page-status">页面状态</Label>
              <Select
                value={pageStatus || "__unset__"}
                disabled={isReadOnly}
                onValueChange={(v) => setPageStatus(v === "__unset__" ? "" : v)}
              >
                <SelectTrigger id="meta-page-status" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__unset__">未设置</SelectItem>
                  <SelectItem value="draft">草稿 (draft)</SelectItem>
                  <SelectItem value="validated">已验证 (validated)</SelectItem>
                  <SelectItem value="deprecated">已废弃 (deprecated)</SelectItem>
                </SelectContent>
              </Select>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="meta-last-verified">最近核实日期</Label>
              <Input
                id="meta-last-verified"
                type="date"
                disabled={isReadOnly}
                value={lastVerified}
                onChange={(e) => setLastVerified(e.target.value)}
              />
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="meta-review-after">计划复审日期</Label>
              <Input
                id="meta-review-after"
                type="date"
                disabled={isReadOnly}
                value={reviewAfter}
                onChange={(e) => setReviewAfter(e.target.value)}
              />
            </Stack>
          </div>

          <Stack gap="xs">
            <Label htmlFor="meta-tags">标签（逗号分隔）</Label>
            <Input
              id="meta-tags"
              disabled={isReadOnly}
              placeholder="例如：架构, 检索, pgvector"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
            />
            {parsedTags.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {parsedTags.map((tag) => (
                  <Badge key={tag} variant="secondary" className="text-xs font-normal">
                    #{tag}
                  </Badge>
                ))}
              </div>
            ) : null}
          </Stack>

          <Stack gap="xs">
            <Label htmlFor="meta-aliases">别名（逗号分隔，用于双链与搜索召回）</Label>
            <Input
              id="meta-aliases"
              disabled={isReadOnly}
              placeholder="例如：混合检索, Hybrid Search"
              value={aliasesText}
              onChange={(e) => setAliasesText(e.target.value)}
            />
          </Stack>

          <Panel padding="none">
            <Rows label="页面只读属性">
              {[
                ...(doc.experience_kind ? [{ label: "经验子类", value: <StatusBadge status={doc.experience_kind} /> }] : []),
                ...(doc.symptoms && doc.symptoms.length > 0 ? [{ label: "现象", value: doc.symptoms.join("、") }] : []),
                ...(doc.archived_at ? [{ label: "归档时间", value: doc.archived_at }] : []),
                { label: "路径", value: <span className="font-mono text-xs">{doc.relative_path}</span> },
                { label: "更新", value: <Time value={doc.updated_at} mode="datetime" /> },
                { label: "版本", value: `v${doc.version}` },
                { label: "反链 / 引用", value: `${backlinkCount} 条反链 · ${forwardCount} 条引用` },
                ...(doc.archive_sources && doc.archive_sources.length > 0
                  ? [
                      {
                        label: "关联源文件",
                        value: (
                          <Stack gap="xs">
                            {doc.archive_sources.map((src) => (
                              <button
                                key={src.id}
                                type="button"
                                onClick={() => {
                                  onClose()
                                  onNavigateArchive(src.id)
                                }}
                                className="text-left text-sm text-primary hover:underline"
                              >
                                {src.relative_path}
                              </button>
                            ))}
                          </Stack>
                        ),
                      },
                    ]
                  : []),
              ].map((item) => (
                <Row key={item.label}>
                  <span className="shrink-0 text-xs text-muted-foreground">{item.label}</span>
                  <span className="min-w-0 flex-1 break-words text-sm">{item.value}</span>
                </Row>
              ))}
            </Rows>
          </Panel>

          <DialogFooter className="flex-wrap justify-between gap-2 sm:justify-between">
            <Inline gap="xs">
              {!isReadOnly ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      onClose()
                      onOpenMoveDialog({ kind: "move-doc", doc })
                    }}
                  >
                    <FolderInputIcon />移动目录…
                  </Button>
                  {doc.archived_at ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        onClose()
                        onOpenMoveDialog({ kind: "reopen-doc", doc })
                      }}
                    >
                      <ArchiveRestoreIcon />重新启用
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        onClose()
                        onOpenMoveDialog({ kind: "archive-doc", doc })
                      }}
                    >
                      <ArchiveIcon />归档…
                    </Button>
                  )}
                </>
              ) : null}
            </Inline>
            <Inline gap="xs">
              <Button type="button" size="sm" variant="ghost" onClick={onClose}>关闭</Button>
              {!isReadOnly ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={saveMetaMut.isPending}
                  onClick={() => saveMetaMut.mutate()}
                >
                  <SaveIcon />保存元信息
                </Button>
              ) : null}
            </Inline>
          </DialogFooter>
        </Stack>
      </DialogContent>
    </Dialog>
  )
}

function PageHistoryDialog({
  doc,
  revisions,
  isLoading,
  isError,
  error,
  isReadOnly,
  linkIndex,
  spaceId,
  onRetry,
  onRestore,
  onClose,
}: {
  doc: Document
  revisions: PageRevision[]
  isLoading: boolean
  isError: boolean
  error: unknown
  isReadOnly: boolean
  linkIndex: ReadonlyMap<string, string>
  spaceId: string
  onRetry: () => void
  onRestore: (revision: PageRevision) => Promise<void>
  onClose: () => void
}) {
  const [inspectState, setInspectState] = React.useState<{
    revision: PageRevision
    view: "diff" | "snapshot"
  } | null>(null)

  const revisionDetail = useQuery({
    queryKey: ["revision-detail", inspectState?.revision.id],
    queryFn: () => getRevision(inspectState!.revision.id),
    enabled: inspectState !== null,
  })

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-4xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>页面历史</DialogTitle>
          <DialogDescription>
            {doc.relative_path} · 每次写入生成一个不可变版本，可先对比差异或查看快照再决定是否恢复。
          </DialogDescription>
        </DialogHeader>

        <Stack gap="md">
          {isLoading ? <RowsSkeleton rows={3} /> : null}
          {isError ? <ErrorState error={error} onRetry={onRetry} /> : null}
          {!isLoading && !isError && revisions.length === 0 ? <EmptyState title="暂无历史版本" /> : null}
          {revisions.length > 0 ? (
            <Panel padding="none">
              <Rows label="页面历史">
                {revisions.map((revision, index) => {
                  const isLatest = index === 0
                  const isSelected = inspectState?.revision.id === revision.id
                  return (
                    <Row key={revision.id}>
                      <span className="w-8 shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                        #{revision.revision_no}
                      </span>
                      <StatusBadge status={revision.operation} />
                      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={revision.actor}>
                        {revision.actor}
                      </span>
                      <Time value={revision.created_at} mode="datetime" />
                      <Inline gap="xs">
                        {!isLatest ? (
                          <Button
                            type="button"
                            size="xs"
                            variant={isSelected && inspectState?.view === "diff" ? "secondary" : "ghost"}
                            onClick={() => setInspectState({ revision, view: "diff" })}
                          >
                            <FileDiffIcon />
                            <span>对比当前</span>
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="xs"
                          variant={isSelected && inspectState?.view === "snapshot" ? "secondary" : "ghost"}
                          onClick={() => setInspectState({ revision, view: "snapshot" })}
                        >
                          <EyeIcon />
                          <span>快照</span>
                        </Button>
                        {isLatest ? (
                          <span className="inline-flex h-6 items-center rounded-md bg-muted/65 px-2 text-xs font-medium text-muted-foreground">
                            当前
                          </span>
                        ) : !isReadOnly ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => void onRestore(revision)}
                          >
                            <RotateCcwIcon />恢复
                          </Button>
                        ) : null}
                      </Inline>
                    </Row>
                  )
                })}
              </Rows>
            </Panel>
          ) : null}

          {inspectState ? (
            <Section
              title={`版本 #${inspectState.revision.revision_no}（${inspectState.view === "diff" ? "与当前版本对比" : "快照正文"}）`}
              actions={
                <Inline gap="xs">
                  {revisions[0]?.id !== inspectState.revision.id ? (
                    <div className="llmwiki-diff-mode-group" role="group" aria-label="版本查看方式">
                      <button
                        type="button"
                        className="llmwiki-diff-mode-btn"
                        data-active={inspectState.view === "diff" ? "true" : "false"}
                        aria-pressed={inspectState.view === "diff"}
                        onClick={() => setInspectState({ ...inspectState, view: "diff" })}
                      >
                        <FileDiffIcon className="size-3" />
                        <span>差异对比</span>
                      </button>
                      <button
                        type="button"
                        className="llmwiki-diff-mode-btn"
                        data-active={inspectState.view === "snapshot" ? "true" : "false"}
                        aria-pressed={inspectState.view === "snapshot"}
                        onClick={() => setInspectState({ ...inspectState, view: "snapshot" })}
                      >
                        <EyeIcon className="size-3" />
                        <span>快照正文</span>
                      </button>
                    </div>
                  ) : null}
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label="关闭版本预览"
                    onClick={() => setInspectState(null)}
                  >
                    <XIcon />
                  </Button>
                </Inline>
              }
            >
              {revisionDetail.isLoading ? (
                <RowsSkeleton rows={4} />
              ) : revisionDetail.isError ? (
                <ErrorState error={revisionDetail.error} onRetry={() => void revisionDetail.refetch()} />
              ) : revisionDetail.data ? (
                inspectState.view === "diff" ? (
                  <DiffViewer
                    oldText={revisionDetail.data.content}
                    newText={doc.content ?? ""}
                    title={`${doc.relative_path}（#${inspectState.revision.revision_no} → ${revisions[0] ? `当前 #${revisions[0].revision_no}` : `当前 v${doc.version}`}）`}
                    maxHeight="22rem"
                    emptyMessage="该版本与当前版本内容完全一致"
                  />
                ) : (
                  <Panel padding="md">
                    <div className="flex max-h-96 min-h-0 flex-col">
                      <ScrollRegion name="revision-snapshot" label="版本快照">
                        <Markdown>
                          {prepareWikiMarkdown(
                            revisionDetail.data.content,
                            revisionDetail.data.title || doc.title || doc.filename,
                            linkIndex,
                            spaceId,
                          ) || "_（空内容）_"}
                        </Markdown>
                      </ScrollRegion>
                    </div>
                  </Panel>
                )
              ) : null}
            </Section>
          ) : null}
        </Stack>
      </DialogContent>
    </Dialog>
  )
}

function Reader({
  docId,
  folders,
  documents,
}: {
  docId: string
  folders: WikiFolder[]
  documents: DocumentListItem[]
}) {
  const queryClient = useQueryClient()
  const navigate = useAppNavigate()
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const confirm = useConfirm()
  const { settings } = useApp()
  const { allowPromote, visibleSpaces, activeSpaceId, activeSpace, activeSpaceRole } = useAuth()
  const lang: UiLang = resolveUiLang(settings?.ui_language)
  const isReadOnly = activeSpaceRole === "r"

  const highlightQuery = searchParams.get("q")?.trim() ?? ""
  const urlSectionSlug = React.useMemo(() => {
    const paramSection = searchParams.get("section")?.trim() ?? ""
    if (paramSection) return paramSection
    if (location.hash.length > 1) {
      try {
        return decodeURIComponent(location.hash.slice(1))
      } catch {
        return location.hash.slice(1)
      }
    }
    return ""
  }, [searchParams, location.hash])

  const clearHighlight = React.useCallback(() => {
    const next = new URLSearchParams(searchParams)
    next.delete("q")
    next.delete("section")
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams])

  // Keep the previous page on screen while the next one loads: the tree and header must not unmount (no flash).
  const documentQuery = useQuery({ queryKey: ["document", docId], queryFn: () => getDocument(docId), enabled: docId !== "", placeholderData: keepPreviousData })
  const doc = documentQuery.data
  const activeDoc = doc?.id === docId ? doc : undefined
  const cachedDoc = React.useMemo(
    () => documents.find((item) => item.id === docId),
    [documents, docId],
  )
  const resolvedDocTitle =
    activeDoc?.title || activeDoc?.filename || cachedDoc?.title || cachedDoc?.filename || ""
  useDocumentTitle(
    resolvedDocTitle
      ? [resolvedDocTitle, "知识"]
      : documentQuery.isError
        ? ["加载失败", "知识"]
        : !documentQuery.isLoading && !doc
          ? ["页面不存在", "知识"]
          : ["知识"],
  )

  const backlinks = useQuery({ queryKey: ["backlinks", docId], queryFn: () => getBacklinks(docId), enabled: docId !== "", placeholderData: keepPreviousData })
  const forward = useQuery({ queryKey: ["forward", docId], queryFn: () => getForwardReferences(docId), enabled: docId !== "", placeholderData: keepPreviousData })
  const history = useQuery({
    queryKey: ["page-history", doc?.relative_path],
    queryFn: () => listPageHistory(doc?.relative_path ?? ""),
    enabled: (doc?.relative_path ?? "") !== "",
    placeholderData: keepPreviousData,
  })

  const invalidateDocQueries = React.useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["document", docId] }),
      queryClient.invalidateQueries({ queryKey: ["page-history", doc?.relative_path] }),
      queryClient.invalidateQueries({ queryKey: ["backlinks", docId] }),
      queryClient.invalidateQueries({ queryKey: ["forward", docId] }),
      queryClient.invalidateQueries({ queryKey: ["wiki-tree"] }),
      queryClient.invalidateQueries({ queryKey: ["wiki-overview"] }),
      queryClient.invalidateQueries({ queryKey: ["wiki-link-documents"] }),
      queryClient.invalidateQueries({ queryKey: ["documents", "wiki"] }),
      queryClient.invalidateQueries({ queryKey: ["history"] }),
    ])
  }, [queryClient, docId, doc?.relative_path])

  const [editingDocId, setEditingDocId] = React.useState<string | null>(null)
  const editing = editingDocId === docId && !isReadOnly
  const [conflictState, setConflictState] = React.useState<{
    docId: string
    version: number
    currentVersion?: number
    message: string
  } | null>(null)
  const conflictInfo =
    conflictState && conflictState.docId === docId && conflictState.version === doc?.version
      ? {
          ...(conflictState.currentVersion !== undefined ? { currentVersion: conflictState.currentVersion } : {}),
          message: conflictState.message,
        }
      : null

  const saveContentMut = useMutation({
    mutationFn: (content: string) =>
      updateDocumentContent(docId, content, { expected_version: doc?.version }),
    onSuccess: async () => {
      setConflictState(null)
      notify.success("页面内容已保存")
      await invalidateDocQueries()
    },
    onError: (err) => {
      if (err instanceof ApiError && (err.status === 409 || err.code === "VERSION_CONFLICT")) {
        const currentVersion =
          typeof err.details?.current_version === "number" ? err.details.current_version : undefined
        setConflictState({
          docId,
          version: doc?.version ?? 0,
          ...(currentVersion !== undefined ? { currentVersion } : {}),
          message: "该页面已被其他人或后台任务更新，请先加载最新版本后再合并保存。",
        })
        notify.error(err, "保存失败：文档版本冲突")
        return
      }
      notify.error(err, "保存内容失败")
    },
  })

  const [moveDialog, setMoveDialog] = React.useState<TreeDialogState>(null)

  const breadcrumbs = React.useMemo(() => {
    const items: { label: string; to: string }[] = [{ label: "知识", to: "/wiki" }]
    if (!doc) return items
    const folderPath = folderPathOfDoc(doc)
    if (!folderPath) return items
    const folderMap = new Map(folders.map((f) => [f.path, f]))
    const parts = folderPath.split("/").filter(Boolean)
    let prefix = ""
    for (const part of parts) {
      prefix = prefix === "" ? part : `${prefix}/${part}`
      items.push({ label: folderLabel(part, lang, folderMap.get(prefix)), to: `/wiki/folder/${prefix}` })
    }
    return items
  }, [doc, folders, lang])

  const restore = useMutation({
    mutationFn: (revisionId: string) => restoreRevision(revisionId),
    onSuccess: async () => {
      notify.success("已恢复该版本")
      await invalidateDocQueries()
    },
    onError: (error) => notify.error(error, "恢复失败"),
  })

  // `documents` comes from the visible tree, which omits hidden subdirs (sources/templates).
  // Auto-generated pages still link to `sources/...`, so resolve inline wiki links against the
  // complete wiki document list; otherwise the content index renders dead links.
  const linkDocs = useQuery({
    queryKey: ["wiki-link-documents", activeSpaceId],
    queryFn: () => listDocuments({ source_kind: "wiki", archived: "include" }),
    staleTime: 60_000,
  })
  const mirrorTreeQuery = useQuery({
    queryKey: ["mirror-tree", activeSpaceId],
    queryFn: () => getMirrorTree(),
    enabled: Boolean(activeSpace?.mirror_enabled),
    staleTime: 60_000,
  })
  const allSpaceDocs = React.useMemo(() => {
    const byId = new Map<string, DocumentListItem>()
    for (const item of linkDocs.data ?? []) byId.set(item.id, item)
    for (const item of documents) byId.set(item.id, item)
    return [...byId.values()]
  }, [documents, linkDocs.data])
  const docTitleById = React.useMemo(
    () => new Map(allSpaceDocs.map((item) => [item.id, item.title || item.filename])),
    [allSpaceDocs],
  )
  const linkIndex = React.useMemo(() => buildWikiLinkIndex(allSpaceDocs), [allSpaceDocs])
  const blueprintIndex = React.useMemo(() => {
    const items = [
      ...(mirrorTreeQuery.data?.items ?? []).map((item) => ({
        id: item.id,
        category: item.category,
        slug: item.slug,
        title: item.title,
      })),
      ...(doc?.mirror_links ?? []).map((ml) => ({
        id: ml.item_id,
        category: ml.category,
        slug: ml.slug,
        title: ml.title,
      })),
    ]
    return buildBlueprintLinkIndex(items)
  }, [mirrorTreeQuery.data?.items, doc?.mirror_links])
  const linkPreviewResolver = React.useMemo(
    () => createWikiLinkPreviewResolver(allSpaceDocs),
    [allSpaceDocs],
  )
  const blueprintCardResolver = React.useMemo(
    () => createBlueprintCardResolver(mirrorTreeQuery.data?.items ?? []),
    [mirrorTreeQuery.data?.items],
  )

  const rendered = React.useMemo(
    () =>
      prepareWikiMarkdown(
        doc?.content ?? "",
        doc?.title || doc?.filename || "",
        linkIndex,
        activeSpaceId,
        blueprintIndex,
      ),
    [doc?.content, doc?.title, doc?.filename, linkIndex, activeSpaceId, blueprintIndex],
  )

  const syncArchiveMut = useMutation({
    mutationFn: (archiveId: string) => triggerArchiveIngest(archiveId),
    onSuccess: async (res) => {
      notify.success(`已触发来源档案增量同步（任务 ${res.job.id.slice(0, 8)}）`)
      await queryClient.invalidateQueries({ queryKey: ["document", docId] })
      await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
    },
    onError: (err: Error) => notify.error(err, "触发增量同步失败"),
  })

  const confirmStillValidMut = useMutation({
    mutationFn: () => {
      if (!doc) throw new Error("页面尚未加载完成")
      const today = new Date().toISOString().slice(0, 10)
      return patchDocumentContent(doc.id, {
        frontmatter_merge: { last_verified: today },
        expected_version: doc.version,
      })
    },
    onSuccess: async (updated) => {
      notify.success(
        updated.review_after
          ? `已确认仍有效，下次复审：${updated.review_after}`
          : `已确认仍有效，已更新核验日期`,
      )
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["document", docId] }),
        queryClient.invalidateQueries({ queryKey: ["wiki-tree"] }),
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
        queryClient.invalidateQueries({ queryKey: ["lint"] }),
      ])
    },
    onError: (err: Error) => notify.error(err, "确认复核失败"),
  })

  const onContentClick = React.useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement).closest("a")
    if (anchor === null) return
    const href = anchor.getAttribute("href") ?? ""
    if (!href || /^(https?:|mailto:|tel:)/.test(href)) return
    // Internal SPA links already rendered through <AppLink to="/..."> handle left-click,
    // middle-click, and Cmd/Ctrl+click natively.
    if (href.startsWith("/")) return
    if (href.startsWith("#")) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
      const targetSlug = decodeURIComponent(href.slice(1))
      if (articleRef.current && scrollToSectionSlug(articleRef.current, targetSlug)) {
        event.preventDefault()
      }
      return
    }
    event.preventDefault()
    if (/^(?:blueprint|mirror):/i.test(href)) {
      const bpHit = resolveBlueprintLinkTarget(href, blueprintIndex)
      if (bpHit) {
        navigate(buildMirrorItemTargetUrl(bpHit.id, activeSpaceId))
        return
      }
      const parsed = parseBlueprintLinkTarget(href)
      if (parsed) {
        notify.info(`当前空间未找到蓝图条目：${parsed.category}/${parsed.slug}`)
      } else {
        notify.info(`无效的蓝图链接：${href}`)
      }
      return
    }
    const resolved = resolveWikiLinkTarget(href, linkIndex)
    if (resolved) {
      navigate(
        buildWikiTargetUrl(resolved.docId, {
          ...(resolved.sectionSlug ? { sectionSlug: resolved.sectionSlug } : {}),
          spaceId: activeSpaceId,
        }),
      )
    } else {
      notify.info(`没有找到页面：${href}`)
    }
  }, [blueprintIndex, linkIndex, navigate, activeSpaceId])

  const [outline, setOutline] = React.useState<OutlineEntry[]>([])
  const [activeId, setActiveId] = React.useState("")
  const [dialog, setDialog] = React.useState<ReaderDialog>(null)
  const [promoteDoc, setPromoteDoc] = React.useState<PromoteTargetDoc | null>(null)
  // The outline rail can be hidden; the choice persists across visits.
  const [tocHidden, setTocHidden] = React.useState(() => window.localStorage.getItem("llmwiki:wiki:toc-hidden") === "1")
  const toggleToc = () => {
    setTocHidden((previous) => {
      const next = !previous
      window.localStorage.setItem("llmwiki:wiki:toc-hidden", next ? "1" : "0")
      return next
    })
  }
  const articleRef = React.useRef<HTMLDivElement>(null)
  const [measureRef, containerWidth] = useContainerWidth<HTMLDivElement>()
  // Rail needs the reader column itself to still leave a comfortable reading column beside the 14rem outline.
  const narrow = containerWidth > 0 && containerWidth < 840

  // Keyboard shortcut `E` to enter edit mode when reading (avoid inputs, dialogs, modifiers, and IME).
  React.useEffect(() => {
    if (isReadOnly || editing || dialog !== null || moveDialog !== null || promoteDoc !== null || !doc) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposingEvent(event)) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (isEditableElement(event.target)) return
      if (event.key.toLowerCase() === "e") {
        event.preventDefault()
        setEditingDocId(doc.id)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [isReadOnly, editing, dialog, moveDialog, promoteDoc, doc])

  // Heading ids + outline come from the rendered DOM: code fences never produce headings, and the ids are
  // exactly what jumpTo() can find. h3/h4 are this page's section levels (h1 demoted, title h1 stripped).
  React.useEffect(() => {
    if (editing) return
    const root = articleRef.current
    if (root === null) return
    const seen = new Map<string, number>()
    const items: OutlineEntry[] = []
    for (const heading of Array.from(root.querySelectorAll("h3, h4"))) {
      const text = (heading.textContent ?? "").trim()
      if (text === "") continue
      const base = headingSlugify(text)
      const count = (seen.get(base) ?? 0) + 1
      seen.set(base, count)
      const id = count === 1 ? base : `${base}-${count}`
      heading.id = id
      items.push({ id, text, level: heading.tagName === "H3" ? 2 : 3 })
    }
    setOutline(items)
  }, [rendered, docId, narrow, editing])

  // Auto-scroll to ?section= or #hash when there is no active ?q= highlight bar handling scrolling.
  React.useEffect(() => {
    if (editing || !urlSectionSlug || highlightQuery) return
    const root = articleRef.current
    if (!root) return
    const frame = window.requestAnimationFrame(() => {
      scrollToSectionSlug(root, urlSectionSlug)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [editing, urlSectionSlug, highlightQuery, outline])

  // Scroll spy: the current section is the last heading above the scroller's top edge; at the bottom of the
  // document the final section wins. The article lives in the only declared scroll region of the reader.
  React.useEffect(() => {
    if (editing || outline.length === 0) return
    const scroller = articleRef.current?.closest("[data-scroll-region]")
    const root: HTMLElement | Window = scroller instanceof HTMLElement ? scroller : window
    let frame = 0
    const update = () => {
      frame = 0
      const top = (scroller instanceof HTMLElement ? scroller.getBoundingClientRect().top : 0) + 48
      let current = outline[0]?.id ?? ""
      for (const item of outline) {
        const element = document.getElementById(item.id)
        if (element !== null && element.getBoundingClientRect().top <= top) current = item.id
      }
      if (scroller instanceof HTMLElement && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8) {
        current = outline[outline.length - 1]?.id ?? current
      }
      setActiveId(current)
    }
    const onScroll = () => { if (frame === 0) frame = window.requestAnimationFrame(update) }
    update()
    root.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      root.removeEventListener("scroll", onScroll)
      if (frame !== 0) window.cancelAnimationFrame(frame)
    }
  }, [outline, editing])

  const jumpTo = (id: string) => {
    setActiveId(id)
    setDialog(null)
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  if (documentQuery.isLoading) {
    return (
      <Page title="加载中…" leading={<SplitSideTrigger />}>
        <RowsSkeleton rows={8} />
      </Page>
    )
  }
  if (documentQuery.isError) {
    return (
      <Page title="加载失败" leading={<SplitSideTrigger />}>
        <ErrorState error={documentQuery.error} onRetry={() => void documentQuery.refetch()} />
      </Page>
    )
  }
  if (!doc) {
    return (
      <Page title="页面不存在" leading={<SplitSideTrigger />}>
        <EmptyState title="页面不存在" description="链接可能已失效，或该内容已被删除。" />
      </Page>
    )
  }

  const tocEntries = outline.map((item) => (
    <NavItem key={item.id} indent={item.level === 3} active={activeId === item.id} onSelect={() => jumpTo(item.id)}>
      {item.text}
    </NavItem>
  ))

  const todayIso = new Date().toISOString().slice(0, 10)
  const isOverdue = Boolean(doc?.review_after && !doc?.archived_at && doc.review_after < todayIso)
  const staleArchiveInfo = resolveWikiStaleArchiveSources(doc)
  const primaryArchiveSource = staleArchiveInfo.dirtySources[0] ?? doc.archive_sources?.[0]
  const supersededTarget = doc.superseded_by ? resolveWikiLinkTarget(doc.superseded_by, linkIndex) : null
  const docTags = (doc.tags ?? []).filter((tag) => tag.trim().length > 0)
  const backlinkItems = backlinks.data ?? []

  const content = (
    <Body width="full" align="start">
      <Stack gap="md">
        {highlightQuery ? (
          <SearchHighlightBar
            containerRef={articleRef}
            query={highlightQuery}
            section={urlSectionSlug}
            contentKey={`${doc.id}:${doc.version}:${rendered.length}`}
            onClear={clearHighlight}
          />
        ) : null}
        {doc?.archived_at ? (
          <Panel padding="md">
            <Actions align="between">
              <Stack gap="xs">
                <Actions align="start">
                  <StatusBadge status="archived" />
                  <span className="text-sm font-medium">此页面已于 {doc.archived_at} 归档</span>
                </Actions>
                {doc.archive_reason ? (
                  <span className="text-xs text-muted-foreground">原因：{doc.archive_reason}</span>
                ) : null}
                {doc.superseded_by ? (
                  <span className="text-xs text-muted-foreground">
                    替代页面：
                    {supersededTarget ? (
                      <AppLink
                        to={buildWikiTargetUrl(supersededTarget.docId, {
                          ...(supersededTarget.sectionSlug ? { sectionSlug: supersededTarget.sectionSlug } : {}),
                          spaceId: activeSpaceId,
                        })}
                        className="font-medium text-primary underline-offset-2 hover:underline"
                      >
                        {docTitleById.get(supersededTarget.docId) ?? doc.superseded_by}
                      </AppLink>
                    ) : (
                      doc.superseded_by
                    )}
                  </span>
                ) : null}
              </Stack>
              {!isReadOnly ? (
                <Button size="sm" variant="outline" onClick={() => setMoveDialog({ kind: "reopen-doc", doc })}>
                  <ArchiveRestoreIcon />重新启用
                </Button>
              ) : null}
            </Actions>
          </Panel>
        ) : null}
        {isOverdue ? (
          <Panel padding="md">
            <Actions align="between">
              <Inline gap="xs" wrap>
                <StatusBadge status="overdue" />
                <span className="text-xs text-muted-foreground">
                  计划复审日期 {doc?.review_after} 已到期，核实后可一键确认仍有效（自动顺延复审日期）或归档隔离。
                </span>
              </Inline>
              {!isReadOnly ? (
                <Actions align="end">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={confirmStillValidMut.isPending}
                    onClick={() => confirmStillValidMut.mutate()}
                  >
                    <CheckCircle2Icon />{confirmStillValidMut.isPending ? "更新中…" : "确认仍有效"}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => setMoveDialog({ kind: "archive-doc", doc })}
                  >
                    <ArchiveIcon />归档
                  </Button>
                </Actions>
              ) : null}
            </Actions>
          </Panel>
        ) : null}
        {staleArchiveInfo.shouldWarn ? (
          <Panel padding="md">
            <Actions align="between">
              <Stack gap="xs">
                <Inline gap="xs" wrap>
                  <AlertTriangleIcon className="size-4 shrink-0 llmwiki-tone-amber" />
                  <span className="text-sm font-medium">来源档案已更新/已变更，建议复核或触发增量同步</span>
                </Inline>
                <span className="text-xs text-muted-foreground">
                  {staleArchiveInfo.dirtySources.length > 0
                    ? `待同步档案：${staleArchiveInfo.dirtySources.map((s) => s.relative_path).join("、")}`
                    : doc.stale_since
                      ? `页面自 ${doc.stale_since} 起标记为内容可能过期。`
                      : "来源材料存在更新。"}
                </span>
              </Stack>
              <Actions align="end">
                {primaryArchiveSource ? (
                  <Button asChild size="xs" variant="outline">
                    <AppLink to={`/archives/${encodeURIComponent(primaryArchiveSource.id)}`}>
                      <ExternalLinkIcon />查看源档案
                    </AppLink>
                  </Button>
                ) : null}
                {!isReadOnly && primaryArchiveSource ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={syncArchiveMut.isPending}
                    onClick={() => syncArchiveMut.mutate(primaryArchiveSource.id)}
                  >
                    <RefreshCwIcon />触发增量同步
                  </Button>
                ) : null}
              </Actions>
            </Actions>
          </Panel>
        ) : null}
        <div ref={articleRef} onClick={onContentClick} className="w-full min-w-0">
          <header className="mb-6 border-b border-border/70 pb-4">
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">
              {doc.title || doc.filename}
            </h1>
            <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
              <StatusBadge status={pageTypeOf(doc)} />
              {doc.confidence ? <StatusBadge status={doc.confidence} /> : null}
              {doc.page_status ? <StatusBadge status={doc.page_status} /> : null}
              <span className="whitespace-nowrap">更新于 <Time value={doc.updated_at} /></span>
              {doc.last_verified ? <span className="whitespace-nowrap tabular-nums">核实 {doc.last_verified}</span> : null}
              {backlinkItems.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setDialog("backlinks")}
                  className="inline-flex min-h-6 items-center whitespace-nowrap rounded-md px-1.5 -mx-1.5 text-xs text-primary/85 underline decoration-primary/30 underline-offset-3 transition-colors hover:bg-muted/70 hover:text-primary"
                >
                  {backlinkItems.length} 条反链
                </button>
              ) : null}
            </div>
            {docTags.length > 0 ? (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5" aria-label="页面标签">
                {docTags.map((tag) => (
                  <Badge key={tag} variant="secondary" className="h-5 px-2 text-[11px] font-normal">
                    #{tag}
                  </Badge>
                ))}
              </div>
            ) : null}
          </header>
          <Markdown
            linkPreviewResolver={linkPreviewResolver}
            blueprintCardResolver={blueprintCardResolver}
          >
            {rendered || "_（空页面）_"}
          </Markdown>
          <ReferencesBlock
            entries={doc.reference_entries ?? []}
            archiveSources={doc.archive_sources ?? []}
            mirrorLinks={doc.mirror_links ?? []}
            lang={lang}
            onOpen={(id) => navigate(buildWikiTargetUrl(id, { spaceId: activeSpaceId }))}
            onOpenArchive={(archiveId) => navigate(`/archives/${encodeURIComponent(archiveId)}`)}
            onOpenMirror={(itemId) => navigate(buildMirrorItemTargetUrl(itemId, activeSpaceId))}
          />
          {backlinkItems.length > 0 ? (
            <section className="mt-8 space-y-2.5 border-t border-border/60 pt-4" data-prose-ignore aria-label="反向引用">
              <div className="text-[0.68rem] font-medium tracking-wide text-muted-foreground/75">
                {lang === "en" ? "Backlinks" : "反向引用"}{" "}
                <span className="tabular-nums opacity-75">{backlinkItems.length}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {backlinkItems.map((ref) => {
                  const targetDocId = resolveRefToDocId(ref, linkIndex)
                  const label = ref.title || ref.filename
                  const targetSpace = ref.space_id || activeSpaceId
                  return targetDocId ? (
                    <AppLink
                      key={`${ref.document_id ?? ref.path}-${ref.filename}-${ref.reference_type}`}
                      to={buildWikiTargetUrl(targetDocId, { spaceId: targetSpace })}
                      className="inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-full border border-border/70 bg-card/60 px-3 py-0.5 text-xs text-foreground/90 transition-colors hover:border-primary/50 hover:text-primary"
                    >
                      <Link2Icon className="size-3 shrink-0 text-muted-foreground" />
                      <span className="truncate">{label}</span>
                    </AppLink>
                  ) : (
                    <span
                      key={`${ref.path}-${ref.filename}-${ref.reference_type}`}
                      className="inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-full border border-dashed border-border/60 px-3 py-0.5 text-xs text-muted-foreground"
                    >
                      <span className="truncate">{label}</span>
                    </span>
                  )
                })}
              </div>
            </section>
          ) : null}
        </div>
      </Stack>
    </Body>
  )

  const backlinksDialog = (
    <Dialog open={dialog === "backlinks"} onOpenChange={(open) => { if (!open) setDialog(null) }}>
      <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>反向引用</DialogTitle>
          <DialogDescription>引用当前页面的其他页面。</DialogDescription>
        </DialogHeader>
        {backlinkItems.length === 0 ? <EmptyState title="暂无反向引用" /> : (
          <Panel padding="none">
            <Rows label="反向引用">
              {backlinkItems.map((ref) => {
                const targetDocId = resolveRefToDocId(ref, linkIndex)
                const label = ref.title || ref.filename
                return (
                  <Row key={`${ref.document_id ?? ref.path}-${ref.filename}-${ref.reference_type}`}>
                    {targetDocId ? (
                      <AppLink
                        to={buildWikiTargetUrl(targetDocId, { spaceId: ref.space_id || activeSpaceId })}
                        onClick={() => setDialog(null)}
                        className="min-w-0 flex-1 truncate text-primary hover:underline"
                      >
                        {label}
                      </AppLink>
                    ) : (
                      <span className="min-w-0 flex-1 truncate">{label}</span>
                    )}
                    <StatusBadge status={ref.reference_type} />
                  </Row>
                )
              })}
            </Rows>
          </Panel>
        )}
      </DialogContent>
    </Dialog>
  )

  const forwardDialog = (
    <Dialog open={dialog === "forward"} onOpenChange={(open) => { if (!open) setDialog(null) }}>
      <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>前向引用</DialogTitle>
          <DialogDescription>当前页面引用到的其他页面。</DialogDescription>
        </DialogHeader>
        {(forward.data?.length ?? 0) === 0 ? <EmptyState title="暂无引用" /> : (
          <Panel padding="none">
            <Rows label="前向引用">
              {forward.data?.map((ref) => {
                const targetDocId = resolveRefToDocId(ref, linkIndex)
                const label = ref.title || ref.filename
                return (
                  <Row key={`${ref.document_id ?? ref.path}-${ref.filename}-${ref.reference_type}`}>
                    {targetDocId ? (
                      <AppLink
                        to={buildWikiTargetUrl(targetDocId, { spaceId: ref.space_id || activeSpaceId })}
                        onClick={() => setDialog(null)}
                        className="min-w-0 flex-1 truncate text-primary hover:underline"
                      >
                        {label}
                      </AppLink>
                    ) : (
                      <span className="min-w-0 flex-1 truncate">{label}</span>
                    )}
                    <StatusBadge status={ref.reference_type} />
                    {ref.page > 0 ? <span className="text-xs text-muted-foreground">p.{ref.page}</span> : null}
                  </Row>
                )
              })}
            </Rows>
          </Panel>
        )}
      </DialogContent>
    </Dialog>
  )

  const tocDialog = (
    <Dialog open={dialog === "toc"} onOpenChange={(open) => { if (!open) setDialog(null) }}>
      <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>目录</DialogTitle></DialogHeader>
        <NavList label="目录">{tocEntries}</NavList>
      </DialogContent>
    </Dialog>
  )

  const canPromote =
    allowPromote &&
    visibleSpaces.some((s) => s.id !== activeSpaceId && (s.role === "rw" || s.role === "admin"))

  const tocAction = editing || outline.length === 0
    ? []
    : [narrow
        ? { label: "目录", icon: <ListTreeIcon />, iconOnly: true, onSelect: () => setDialog("toc") }
        : { label: tocHidden ? "显示目录" : "隐藏目录", icon: <ListTreeIcon />, iconOnly: true, onSelect: toggleToc }]

  return (
    <Page
      title={doc.title || doc.filename}
      headingAs={editing ? "h1" : "span"}
      layout="fill"
      leading={<SplitSideTrigger />}
      breadcrumbs={breadcrumbs}
      inlineMax={5}
      primary={
        !isReadOnly && !editing ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            title="编辑页面 (E)"
            onClick={() => setEditingDocId(doc.id)}
          >
            <PencilIcon />
            <span>编辑</span>
          </Button>
        ) : undefined
      }
      actions={[
        ...tocAction,
        ...(canPromote
          ? [
              {
                label: "提炼到共享空间",
                icon: <Share2Icon />,
                onSelect: () =>
                  setPromoteDoc({
                    id: doc.id,
                    title: doc.title || doc.filename,
                    relative_path: doc.relative_path || doc.path,
                  }),
              },
            ]
          : []),
        { label: "反向引用", icon: <Link2Icon />, iconOnly: true, onSelect: () => setDialog("backlinks") },
        { label: "前向引用", icon: <ExternalLinkIcon />, iconOnly: true, onSelect: () => setDialog("forward") },
        { label: "页面历史", icon: <HistoryIcon />, iconOnly: true, onSelect: () => setDialog("history") },
        { label: "页面信息", icon: <InfoIcon />, iconOnly: true, onSelect: () => setDialog("info") },
      ]}
    >
      <div ref={measureRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {editing ? (
          <WikiEditor
            key={doc.id}
            doc={doc}
            documents={allSpaceDocs}
            linkIndex={linkIndex}
            blueprintIndex={blueprintIndex}
            linkPreviewResolver={linkPreviewResolver}
            blueprintCardResolver={blueprintCardResolver}
            spaceId={activeSpaceId}
            saving={saveContentMut.isPending}
            conflictInfo={conflictInfo}
            onSave={async (nextContent) => {
              await saveContentMut.mutateAsync(nextContent)
            }}
            onReloadLatest={async () => {
              setConflictState(null)
              const result = await documentQuery.refetch()
              return result.data?.content
            }}
            onExit={() => {
              setConflictState(null)
              setEditingDocId(null)
            }}
          />
        ) : !narrow && !tocHidden && outline.length > 0 ? (
          <Split
            sideLabel="目录"
            sideWidth="md"
            sidePosition="end"
            collapseBelow={720}
            side={
              <Stack gap="xs">
                <span className="text-xs font-medium text-muted-foreground">目录</span>
                <NavList label="目录">{tocEntries}</NavList>
              </Stack>
            }
          >
            {content}
          </Split>
        ) : (
          <ScrollRegion name="main">{content}</ScrollRegion>
        )}
      </div>
      {dialog === "info" ? (
        <PageInfoDialog
          doc={doc}
          isReadOnly={isReadOnly}
          backlinkCount={backlinkItems.length}
          forwardCount={forward.data?.length ?? 0}
          onClose={() => setDialog(null)}
          onNavigateArchive={(archiveId) => navigate(`/archives/${encodeURIComponent(archiveId)}`)}
          onOpenMoveDialog={setMoveDialog}
          onSaved={invalidateDocQueries}
        />
      ) : null}
      {backlinksDialog}
      {forwardDialog}
      {dialog === "history" ? (
        <PageHistoryDialog
          doc={doc}
          revisions={history.data?.revisions ?? []}
          isLoading={history.isLoading}
          isError={history.isError}
          error={history.error}
          isReadOnly={isReadOnly}
          linkIndex={linkIndex}
          spaceId={activeSpaceId}
          onRetry={() => void history.refetch()}
          onRestore={async (revision) => {
            const ok = await confirm({
              title: `恢复版本 #${revision.revision_no}？`,
              description: "将以该版本内容创建一个新的变更集，不会删除现有历史。",
              confirmLabel: "恢复",
            })
            if (ok) restore.mutate(revision.id)
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {tocDialog}
      <WikiTreeDialogs
        state={moveDialog}
        folders={folders}
        onClose={() => setMoveDialog(null)}
        onCreatedDoc={(newId) => navigate(buildWikiTargetUrl(newId, { spaceId: activeSpaceId }))}
      />
      <PromoteDialog
        open={promoteDoc !== null}
        onOpenChange={(open) => {
          if (!open) setPromoteDoc(null)
        }}
        doc={promoteDoc}
      />
    </Page>
  )
}

function GlobalOverviewView({
  folders,
  documents,
  typeFilter,
  onTypeFilterChange,
  onOpenDialog,
}: {
  folders: WikiFolder[]
  documents: DocumentListItem[]
  typeFilter: string
  onTypeFilterChange: (value: string) => void
  onOpenDialog: (dialog: TreeDialogState) => void
}) {
  const { activeSpace, activeSpaceId } = useAuth()
  const { settings } = useApp()
  const lang: UiLang = resolveUiLang(settings?.ui_language)
  const overviewQuery = useQuery({
    queryKey: ["wiki-overview", "root", activeSpaceId],
    queryFn: () => getFolderOverview(),
  })

  const data = overviewQuery.data
  const folderMap = React.useMemo(() => new Map(folders.map((f) => [f.path, f])), [folders])
  const typeStats = React.useMemo(
    () => resolveWikiPageTypeStats(data?.page_types, documents, lang),
    [data?.page_types, documents, lang],
  )
  const spaceLabel = activeSpace?.name ?? activeSpaceId
  useDocumentTitle(lang === "en" ? "Wiki Overview" : "知识总览")

  return (
    <Page
      title={lang === "en" ? "Wiki Overview" : "知识总览"}
      icon={<CompassIcon className="llmwiki-tone-indigo" aria-hidden="true" />}
      leading={<SplitSideTrigger />}
      layout="fill"
    >
      <ScrollRegion name="main">
        <Body width="full" align="start">
          {overviewQuery.isLoading ? (
            <RowsSkeleton rows={6} />
          ) : overviewQuery.isError ? (
            <ErrorState error={overviewQuery.error} onRetry={() => void overviewQuery.refetch()} />
          ) : !data ? (
            <EmptyState title="暂无总览数据" />
          ) : (
            <Stack gap="lg">
              <Section
                size="lg"
                title={lang === "en" ? `${spaceLabel} · Knowledge Base` : `${spaceLabel} · 知识库`}
                description={
                  lang === "en"
                    ? `${formatNumber(data.total_pages)} pages · ${formatNumber(data.total_folders)} folders · ${formatNumber(data.domains.length)} domains.`
                    : `共 ${formatNumber(data.total_pages)} 篇页面 · ${formatNumber(data.total_folders)} 个目录 · ${formatNumber(data.domains.length)} 个主题域；点击卡片浏览目录或按类型筛选。`
                }
                actions={
                  <Inline gap="xs">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => onOpenDialog({ kind: "create-folder", parentPath: "" })}
                    >
                      <FolderPlusIcon />
                      <span>{lang === "en" ? "New Folder" : "新建目录"}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => onOpenDialog({ kind: "create-page", folderPath: "" })}
                    >
                      <FilePlusIcon />
                      <span>{lang === "en" ? "New Page" : "新建页面"}</span>
                    </Button>
                  </Inline>
                }
              >
                {data.domains.length === 0 ? (
                  <EmptyState
                    title={lang === "en" ? "No domains yet" : "暂无主题目录"}
                    description={lang === "en" ? "Create a folder or page to organize your knowledge base." : "点击上方按钮或从左侧目录树新建目录与页面。"}
                    action={
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => onOpenDialog({ kind: "create-folder", parentPath: "" })}
                      >
                        <FolderPlusIcon />
                        <span>{lang === "en" ? "Create Folder" : "新建第一个目录"}</span>
                      </Button>
                    }
                  />
                ) : (
                  <div className="wiki-overview-grid">
                    {data.domains.map((domain, index) => {
                      const tone = domainToneClass(index)
                      const { visible: childPreview, overflow } = previewChildFolders(domain.children, 3)
                      const footParts: string[] = []
                      if (domain.children.length > 0) {
                        footParts.push(
                          lang === "en"
                            ? `${formatNumber(domain.children.length)} subfolders`
                            : `${formatNumber(domain.children.length)} 个子目录`,
                        )
                      }
                      if (domain.direct_count > 0 || domain.children.length === 0) {
                        footParts.push(
                          lang === "en"
                            ? `${formatNumber(domain.direct_count)} direct`
                            : `直属 ${formatNumber(domain.direct_count)} 篇`,
                        )
                      }
                      return (
                        <div key={domain.path} className="wiki-domain-card">
                          <div className="wiki-domain-card-head">
                            <Inline gap="xs">
                              <FolderIcon className={`size-4 shrink-0 ${tone}`} aria-hidden="true" />
                              <AppLink to={`/wiki/folder/${domain.path}`} className="wiki-domain-card-title">
                                {domain.display_name || domain.path}
                              </AppLink>
                            </Inline>
                            <Badge variant="secondary" className="shrink-0 tabular-nums">
                              {formatNumber(domain.total_count)}
                            </Badge>
                          </div>

                          {domain.description ? (
                            <p className="wiki-domain-card-desc">{domain.description}</p>
                          ) : null}

                          {childPreview.length > 0 ? (
                            <div className="wiki-domain-card-chips">
                              {childPreview.map((child) => (
                                <AppLink
                                  key={child.path}
                                  to={`/wiki/folder/${child.path}`}
                                  className="wiki-domain-chip"
                                >
                                  <span className="truncate">{child.display_name || child.path}</span>
                                  <span className="tabular-nums opacity-75">{formatNumber(child.total_count)}</span>
                                </AppLink>
                              ))}
                              {overflow > 0 ? (
                                <span className="wiki-domain-chip wiki-domain-chip--more">
                                  +{formatNumber(overflow)}
                                </span>
                              ) : null}
                            </div>
                          ) : null}

                          <div className="wiki-domain-card-foot">
                            <span>{footParts.join(" · ")}</span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </Section>

              {typeStats.length > 0 ? (
                <Section
                  title={lang === "en" ? "By Page Type" : "按页面类型"}
                  description={
                    lang === "en"
                      ? "Click a card to filter the sidebar tree by page role."
                      : "按知识职责统计分布，点击卡片可在左侧目录树快速筛选对应类型。"
                  }
                  actions={
                    typeFilter !== "all" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => onTypeFilterChange("all")}
                      >
                        <XIcon />
                        <span>{lang === "en" ? "Clear Filter" : "清除筛选"}</span>
                      </Button>
                    ) : undefined
                  }
                >
                  <div className="wiki-type-grid">
                    {typeStats.map((item) => {
                      const active = typeFilter === item.key
                      return (
                        <button
                          key={item.key}
                          type="button"
                          className="wiki-type-card"
                          data-active={active ? "true" : "false"}
                          aria-pressed={active}
                          onClick={() => onTypeFilterChange(active ? "all" : item.key)}
                        >
                          <div className="wiki-type-card-head">
                            <Inline gap="xs">
                              <WikiPageTypeIcon pageType={item.key} />
                              <span className="text-sm font-semibold">{item.label}</span>
                            </Inline>
                            <Badge variant="secondary" className="tabular-nums">
                              {formatNumber(item.count)}
                            </Badge>
                          </div>
                          {item.description ? (
                            <span className="text-xs text-muted-foreground">{item.description}</span>
                          ) : null}
                        </button>
                      )
                    })}
                  </div>
                </Section>
              ) : null}

              {data.recent_pages.length > 0 ? (
                <Section
                  title={lang === "en" ? "Recently Updated" : "最近更新"}
                  description={lang === "en" ? "Most recently updated knowledge pages in this space." : "当前空间最近编辑与摄入的知识页面。"}
                >
                  <Panel padding="none">
                    <Rows label={lang === "en" ? "Recently Updated" : "最近更新"}>
                      {data.recent_pages.map((page) => {
                        const pageFolder = folderPathOfDoc(page)
                        const folderText = pageFolder
                          ? formatFolderPathLabel(pageFolder, lang, folderMap)
                          : ""
                        return (
                          <Row key={page.id}>
                            <div className="min-w-0 flex-1">
                              <Inline gap="xs">
                                <span className="wiki-overview-row-icon">
                                  <WikiFileIcon doc={page} />
                                </span>
                                <AppLink
                                  to={`/wiki/${encodeURIComponent(page.id)}`}
                                  className="truncate text-sm font-medium text-foreground hover:text-primary hover:underline"
                                >
                                  {page.title || page.filename}
                                </AppLink>
                                {page.page_type ? <StatusBadge status={page.page_type} /> : null}
                                {folderText ? (
                                  <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                                    {folderText}
                                  </span>
                                ) : null}
                              </Inline>
                              {page.description ? (
                                <div className="truncate text-xs text-muted-foreground">{page.description}</div>
                              ) : null}
                            </div>
                            <span className="shrink-0 text-xs text-muted-foreground">
                              <Time value={page.updated_at} />
                            </span>
                          </Row>
                        )
                      })}
                    </Rows>
                  </Panel>
                </Section>
              ) : null}
            </Stack>
          )}
        </Body>
      </ScrollRegion>
    </Page>
  )
}

function FolderOverviewView({
  folderPath,
  folders,
  onOpenDialog,
}: {
  folderPath: string
  folders: WikiFolder[]
  onOpenDialog: (dialog: TreeDialogState) => void
}) {
  const { activeSpaceId } = useAuth()
  const { settings } = useApp()
  const lang: UiLang = resolveUiLang(settings?.ui_language)
  const overviewQuery = useQuery({
    queryKey: ["wiki-overview", "folder", activeSpaceId, folderPath],
    queryFn: () => getFolderOverview(folderPath),
  })

  const data = overviewQuery.data
  const breadcrumbs = React.useMemo(() => {
    if (!data) return [{ label: "知识", to: "/wiki" }]
    return filterAncestorBreadcrumbs(data.ancestors, data.folder.path)
  }, [data])

  const folderRecord = React.useMemo<WikiFolder>(() => {
    const matched = folders.find((f) => f.path === folderPath)
    if (matched) return matched
    return {
      path: data?.folder.path ?? folderPath,
      display_name: data?.folder.display_name ?? "",
      description: data?.folder.description ?? "",
      sort_order: data?.folder.sort_order ?? 0,
      created_at: "",
      updated_at: "",
      direct_count: data?.direct_count ?? 0,
      total_count: data?.total_count ?? 0,
    }
  }, [folders, folderPath, data])

  const canCluster = canClusterFolder(folderPath)
  const folderSummaryStats = data
    ? [
        lang === "en"
          ? `${formatNumber(data.total_count)} total`
          : `总计 ${formatNumber(data.total_count)} 篇`,
        lang === "en"
          ? `${formatNumber(data.direct_count)} direct`
          : `直属 ${formatNumber(data.direct_count)} 篇`,
        ...(data.child_folders.length > 0
          ? [
              lang === "en"
                ? `${formatNumber(data.child_folders.length)} subfolders`
                : `${formatNumber(data.child_folders.length)} 个子目录`,
            ]
          : []),
      ].join(" · ")
    : ""

  const sectionDescription = data
    ? [data.folder.description, folderSummaryStats].filter(Boolean).join(" — ")
    : undefined

  const folderTitle = data?.folder.display_name || folderRecord.display_name || folderPath
  useDocumentTitle([folderTitle, "知识"])

  return (
    <Page
      title={data?.folder.display_name || folderPath}
      icon={<WikiFolderIcon open />}
      breadcrumbs={breadcrumbs}
      leading={<SplitSideTrigger />}
      layout="fill"
    >
      <ScrollRegion name="main">
        <Body width="full" align="start">
          {overviewQuery.isLoading ? (
            <RowsSkeleton rows={6} />
          ) : overviewQuery.isError ? (
            <ErrorState error={overviewQuery.error} onRetry={() => void overviewQuery.refetch()} />
          ) : !data ? (
            <EmptyState title="目录不存在" />
          ) : (
            <Stack gap="lg">
              <Section
                size="lg"
                title={data.folder.display_name || folderPath}
                description={sectionDescription}
                actions={
                  <Inline gap="xs">
                    {canCluster ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onOpenDialog({ kind: "auto-cluster", folder: folderRecord })}
                      >
                        <SparklesIcon />
                        <span>{lang === "en" ? "Auto Cluster" : "智能聚类"}</span>
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => onOpenDialog({ kind: "create-folder", parentPath: folderPath })}
                    >
                      <FolderPlusIcon />
                      <span>{lang === "en" ? "New Subfolder" : "新建子目录"}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => onOpenDialog({ kind: "create-page", folderPath })}
                    >
                      <FilePlusIcon />
                      <span>{lang === "en" ? "New Page" : "新建页面"}</span>
                    </Button>
                  </Inline>
                }
              >
                {data.child_folders.length > 0 ? (
                  <div className="wiki-overview-grid">
                    {data.child_folders.map((child, index) => (
                      <div key={child.path} className="wiki-domain-card">
                        <div className="wiki-domain-card-head">
                          <Inline gap="xs">
                            <FolderIcon className={`size-4 shrink-0 ${domainToneClass(index)}`} aria-hidden="true" />
                            <AppLink to={`/wiki/folder/${child.path}`} className="wiki-domain-card-title">
                              {child.display_name || child.path}
                            </AppLink>
                          </Inline>
                          <Badge variant="secondary" className="shrink-0 tabular-nums">
                            {formatNumber(child.total_count)}
                          </Badge>
                        </div>
                        {child.description ? (
                          <p className="wiki-domain-card-desc">{child.description}</p>
                        ) : null}
                        {child.direct_count !== child.total_count ? (
                          <div className="wiki-domain-card-foot">
                            <span>
                              {lang === "en"
                                ? `${formatNumber(child.direct_count)} direct · incl. subfolders`
                                : `直属 ${formatNumber(child.direct_count)} 篇 · 含下级目录`}
                            </span>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </Section>

              {data.groups.length === 0 && data.child_folders.length === 0 ? (
                <EmptyState
                  title={lang === "en" ? "No pages in this folder" : "该目录下暂无页面"}
                  description={lang === "en" ? "Create a page or subfolder using the actions above." : "可点击上方按钮在此新建页面或子目录。"}
                  action={
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => onOpenDialog({ kind: "create-page", folderPath })}
                    >
                      <FilePlusIcon />
                      <span>{lang === "en" ? "New Page" : "在此新建页面"}</span>
                    </Button>
                  }
                />
              ) : (
                data.groups.map((group) => (
                  <Section
                    key={group.type}
                    title={
                      <Inline gap="xs">
                        <span className="wiki-overview-row-icon">
                          <WikiPageTypeIcon pageType={group.type} />
                        </span>
                        <span>{group.label}</span>
                        <Badge variant="secondary" className="tabular-nums">
                          {formatNumber(group.pages.length)}
                        </Badge>
                      </Inline>
                    }
                  >
                    <Panel padding="none">
                      <Rows label={group.label}>
                        {group.pages.map((page) => (
                          <Row key={page.id}>
                            <div className="min-w-0 flex-1">
                              <Inline gap="xs">
                                <span className="wiki-overview-row-icon">
                                  <WikiFileIcon doc={page} />
                                </span>
                                <AppLink
                                  to={`/wiki/${encodeURIComponent(page.id)}`}
                                  className="truncate text-sm font-medium text-foreground hover:text-primary hover:underline"
                                >
                                  {page.title || page.filename}
                                </AppLink>
                                {page.status ? <StatusBadge status={page.status} /> : null}
                              </Inline>
                              {page.description ? (
                                <div className="truncate text-xs text-muted-foreground">{page.description}</div>
                              ) : null}
                            </div>
                            <span className="shrink-0 text-xs text-muted-foreground">
                              <Time value={page.updated_at} />
                            </span>
                          </Row>
                        ))}
                      </Rows>
                    </Panel>
                  </Section>
                ))
              )}
            </Stack>
          )}
        </Body>
      </ScrollRegion>
    </Page>
  )
}

export function WikiReaderPage() {
  const { id, "*": folderSplat } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const folderPath = (folderSplat ?? "").replace(/^\/+|\/+$/g, "")
  const { activeSpaceId } = useAuth()
  const navigate = useAppNavigate()
  const [typeFilter, setTypeFilter] = React.useState(() => {
    const raw = (searchParams.get("type") ?? "").trim().toLowerCase()
    const valid = new Set(["all", "concept", "entity", "experience", "ledger", "synthesis", "comparison", "query", "page", "system"])
    return valid.has(raw) ? raw : "all"
  })
  const [searchOpen, setSearchOpen] = React.useState(false)
  const [dialogState, setDialogState] = React.useState<TreeDialogState>(null)
  const [showArchived, setShowArchived] = React.useState(
    () => window.localStorage.getItem("llmwiki:wiki:show-archived") === "1",
  )
  React.useEffect(() => {
    window.localStorage.setItem("llmwiki:wiki:show-archived", showArchived ? "1" : "0")
  }, [showArchived])
  const treeQuery = useQuery({
    queryKey: ["wiki-tree", activeSpaceId, showArchived],
    queryFn: () => getWikiTree({ exclude_hidden: true, archived: showArchived ? "include" : "exclude" }),
  })
  const folders = React.useMemo(() => treeQuery.data?.folders ?? [], [treeQuery.data])
  const documents = React.useMemo(() => treeQuery.data?.documents ?? [], [treeQuery.data])

  const wantsNewPageFromUrl = searchParams.get("new") === "page"
  const effectiveDialogState: TreeDialogState =
    dialogState ?? (wantsNewPageFromUrl ? { kind: "create-page", folderPath } : null)
  const closeTreeDialog = React.useCallback(() => {
    setDialogState(null)
    if (searchParams.has("new")) {
      const next = new URLSearchParams(searchParams)
      next.delete("new")
      setSearchParams(next, { replace: true })
    }
  }, [searchParams, setSearchParams])

  const wikiPane = useWikiPane({
    folders,
    documents,
    currentId: id,
    currentFolderPath: id === undefined && folderPath ? folderPath : undefined,
    typeFilter,
    onTypeFilterChange: setTypeFilter,
    showArchived,
    onShowArchivedChange: setShowArchived,
    onOpenSearch: () => setSearchOpen(true),
    onOpenDialog: setDialogState,
  })

  if (treeQuery.isLoading) return <RowsSkeleton rows={8} />
  if (treeQuery.isError) return <ErrorState error={treeQuery.error} onRetry={() => void treeQuery.refetch()} />

  const searchDialog = (
    <WikiSearchDialog
      open={searchOpen}
      onOpenChange={setSearchOpen}
      documents={documents}
      typeFilter={typeFilter}
      onClearTypeFilter={() => setTypeFilter("all")}
      showArchived={showArchived}
      onShowArchivedChange={setShowArchived}
      onSelectDocument={(docId, meta) =>
        navigate(
          buildSearchHitUrl({
            domain: "wiki",
            id: docId,
            spaceId: meta?.spaceId || activeSpaceId,
            query: meta?.query,
            section: meta?.section,
          }),
        )
      }
    />
  )

  return (
    <>
      <Split
        sideLabel="Wiki 页面"
        sideWidth="lg"
        collapseBelow={900}
        collapsible
        mainScroll={false}
        sideTitle={wikiPane.sideTitle}
        sideActions={wikiPane.sideActions}
        sideSubheader={wikiPane.sideSubheader}
        side={wikiPane.side}
      >
        {id !== undefined ? (
          <Reader docId={id} folders={folders} documents={documents} />
        ) : folderPath ? (
          <FolderOverviewView folderPath={folderPath} folders={folders} onOpenDialog={setDialogState} />
        ) : (
          <GlobalOverviewView
            folders={folders}
            documents={documents}
            typeFilter={typeFilter}
            onTypeFilterChange={setTypeFilter}
            onOpenDialog={setDialogState}
          />
        )}
      </Split>
      {searchDialog}
      <WikiTreeDialogs
        state={effectiveDialogState}
        folders={folders}
        onClose={closeTreeDialog}
        onCreatedDoc={(docId) => navigate(buildWikiTargetUrl(docId, { spaceId: activeSpaceId }))}
      />
    </>
  )
}
