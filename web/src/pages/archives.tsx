import * as React from "react"
import { useParams, useSearchParams } from "react-router"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CodeIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FoldVerticalIcon,
  FolderArchiveIcon,
  FolderIcon,
  FolderInputIcon,
  FolderPlusIcon,
  InfoIcon,
  Loader2Icon,
  LocateFixedIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RefreshCwIcon,
  SaveIcon,
  SearchIcon,
  SparklesIcon,
  Trash2Icon,
  UnfoldVerticalIcon,
  UploadIcon,
} from "lucide-react"
import { useConfirm } from "@/components/blocks/confirm"
import { Time } from "@/components/blocks/format"
import { ClickableLightboxImage } from "@/components/blocks/image-lightbox"
import { Markdown } from "@/components/blocks/markdown"
import { notify } from "@/components/blocks/notify"
import { AppLink, useAppNavigate } from "@/components/blocks/router"
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { Actions, Body, Inline, NavItem, NavList, Page, Panel, Row, Rows, ScrollRegion, Section, Split, SplitSideTrigger, Stack } from "@/components/blocks/surfaces"
import { SearchHighlightBar } from "@/components/search-highlight-bar"
import { ArchiveSearchDialog } from "@/components/search-modal"
import { useDocumentTitle } from "@/lib/document-title"
import { buildSearchHitUrl } from "@/lib/space-route"
import { useApp } from "@/context/app-context"
import { useAuth } from "@/context/auth-context"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import {
  archiveFileRawUrl,
  bulkDeleteArchiveFiles,
  bulkIngestArchiveFiles,
  bulkMoveArchiveFiles,
  deleteArchiveFile,
  getArchiveFile,
  getArchiveFileText,
  getArchiveTree,
  moveArchiveFolder,
  triggerArchiveIngest,
  updateArchiveFileContent,
  updateArchiveFileLocation,
  uploadArchiveFiles,
} from "@/lib/api"
import {
  resolveArchiveDropFolder,
  resolveArchiveSyncBanner,
  resolveArchiveSyncDot,
  syncStatusLabel,
} from "@/lib/archive-sync"
import { WikiFileIcon, WikiFolderIcon } from "@/lib/file-icons"
import { folderLabel, resolveUiLang, type UiLang } from "@/lib/folder-labels"
import { demoteHeadings, parseMarkdownFrontmatter, stripDuplicateTitle } from "@/lib/markdown-frontmatter"
import { ancestorFolderKeys, resolveFolderRowClick } from "@/lib/tree-interaction"
import { ArchiveTreeDialogs, type ArchiveDialogState } from "@/pages/archive-dialogs"
import type { ArchiveFile, ArchiveFolder } from "@/types"

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function backendLabel(backend: ArchiveFile["storage_backend"]): string {
  if (backend === "db") return "数据库"
  if (backend === "s3") return "S3 对象存储"
  return "本地目录"
}

const ARCHIVE_TREE_OVERRIDES_KEY = "llmwiki:archive:tree-overrides"

const ARCHIVE_KIND_OPTIONS: { value: string; label: string; filename: string }[] = [
  { value: "markdown", label: "Markdown", filename: "file.md" },
  { value: "html", label: "HTML", filename: "file.html" },
  { value: "image", label: "图片", filename: "file.png" },
  { value: "video", label: "视频", filename: "file.mp4" },
  { value: "audio", label: "音频", filename: "file.mp3" },
  { value: "pdf", label: "PDF", filename: "file.pdf" },
  { value: "text", label: "文本/代码", filename: "file.txt" },
  { value: "other", label: "其他", filename: "file.bin" },
]

type ArchiveDragPayload = { kind: "file"; id: string; folder: string } | { kind: "folder"; path: string }

type TreeNode = {
  key: string
  segment: string
  folderPath?: string | undefined
  folder?: ArchiveFolder | undefined
  file?: ArchiveFile | undefined
  children?: TreeNode[] | undefined
}

function countTreeFiles(nodes: TreeNode[]): number {
  let count = 0
  for (const node of nodes) {
    if (node.file !== undefined) count += 1
    if (node.children !== undefined) count += countTreeFiles(node.children)
  }
  return count
}

function buildArchiveTree(folders: ArchiveFolder[], files: ArchiveFile[], showEmptyFolders: boolean) {
  const folderMap = new Map<string, ArchiveFolder>()
  for (const folder of folders) folderMap.set(folder.path, folder)

  const nodes: TreeNode[] = []
  const folderKeys: string[] = []
  const index = new Map<string, TreeNode>()

  const ensureFolderChain = (folderPath: string): TreeNode[] => {
    if (!folderPath) return nodes
    const parts = folderPath.split("/").filter(Boolean)
    let level = nodes
    let prefix = ""
    for (const part of parts) {
      prefix = prefix === "" ? part : `${prefix}/${part}`
      let folderNode = index.get(prefix)
      if (folderNode === undefined) {
        const meta = folderMap.get(prefix)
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
      level = folderNode.children ?? (folderNode.children = [])
    }
    return level
  }

  if (showEmptyFolders) {
    for (const folder of folders) ensureFolderChain(folder.path)
  }
  for (const file of files) {
    const level = ensureFolderChain(file.folder_path)
    level.push({ key: `file:${file.id}`, segment: file.filename, file })
  }
  return { nodes, folderKeys }
}

function sortArchiveNodes(nodes: TreeNode[], lang: UiLang): TreeNode[] {
  return [...nodes].sort((a, b) => {
    const folderA = a.children === undefined ? 1 : 0
    const folderB = b.children === undefined ? 1 : 0
    if (folderA !== folderB) return folderA - folderB
    if (folderA === 0) {
      const sa = a.folder?.sort_order ?? 0
      const sb = b.folder?.sort_order ?? 0
      if (sa !== sb) return sa - sb
    }
    const nameA = a.children === undefined ? (a.file?.title || a.segment) : folderLabel(a.segment, lang, a.folder)
    const nameB = b.children === undefined ? (b.file?.title || b.segment) : folderLabel(b.segment, lang, b.folder)
    return nameA.localeCompare(nameB, lang === "en" ? "en" : "zh-Hans-CN")
  })
}

function ArchiveTreeRows({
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
  onUpload,
  onOpenDialog,
  onTriggerUpload,
  onDeleteFile,
}: {
  nodes: TreeNode[]
  depth: number
  lang: UiLang
  isOpen: (key: string) => boolean
  toggle: (key: string) => void
  onFolderClick: (folderPath: string, key: string) => void
  currentId?: string | undefined
  currentFolderPath?: string | undefined
  dragOverKey: string | null
  setDragOverKey: (key: string | null) => void
  onDropOnFolder: (targetFolder: string, payload: ArchiveDragPayload) => void
  onUpload: (folderPath: string, picked: File[]) => void
  onOpenDialog: (state: ArchiveDialogState) => void
  onTriggerUpload: (folderPath: string) => void
  onDeleteFile: (file: ArchiveFile) => void
}) {
  const sorted = sortArchiveNodes(nodes, lang)
  const depthStyle = { "--wiki-tree-depth": depth } as React.CSSProperties
  return (
    <>
      {sorted.map((node) => {
        if (node.children !== undefined && node.folderPath !== undefined) {
          const folderPath = node.folderPath
          const open = isOpen(node.key)
          const label = folderLabel(node.segment, lang, node.folder)
          const count = countTreeFiles(node.children ?? [])
          const isDropTarget = dragOverKey === node.key
          const menuItems = (
            <>
              <DropdownMenuItem onSelect={() => onTriggerUpload(folderPath)}>
                <UploadIcon />上传到此目录
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onOpenDialog({ kind: "new-folder", parentPath: folderPath })}>
                <FolderPlusIcon />新建子目录
              </DropdownMenuItem>
              {node.folder ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => onOpenDialog({ kind: "rename-folder", folder: node.folder! })}>
                    <PencilIcon />重命名显示名
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onOpenDialog({ kind: "move-folder", folder: node.folder! })}>
                    <FolderIcon />移动目录路径
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => onOpenDialog({ kind: "delete-folder", folder: node.folder! })}>
                    <Trash2Icon />删除目录
                  </DropdownMenuItem>
                </>
              ) : null}
            </>
          )
          const ctxItems = (
            <>
              <ContextMenuItem onSelect={() => onTriggerUpload(folderPath)}>
                <UploadIcon />上传到此目录
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => onOpenDialog({ kind: "new-folder", parentPath: folderPath })}>
                <FolderPlusIcon />新建子目录
              </ContextMenuItem>
              {node.folder ? (
                <>
                  <ContextMenuSeparator />
                  <ContextMenuItem onSelect={() => onOpenDialog({ kind: "rename-folder", folder: node.folder! })}>
                    <PencilIcon />重命名显示名
                  </ContextMenuItem>
                  <ContextMenuItem onSelect={() => onOpenDialog({ kind: "move-folder", folder: node.folder! })}>
                    <FolderIcon />移动目录路径
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem variant="destructive" onSelect={() => onOpenDialog({ kind: "delete-folder", folder: node.folder! })}>
                    <Trash2Icon />删除目录
                  </ContextMenuItem>
                </>
              ) : null}
            </>
          )
          return (
            <React.Fragment key={node.key}>
              <ContextMenu>
                <ContextMenuTrigger asChild>
                  <div
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData("application/x-llmwiki-archive", JSON.stringify({ kind: "folder", path: folderPath } satisfies ArchiveDragPayload))
                      e.dataTransfer.effectAllowed = "move"
                    }}
                    onDragOver={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      if (dragOverKey !== node.key) setDragOverKey(node.key)
                    }}
                    onDragLeave={() => {
                      if (dragOverKey === node.key) setDragOverKey(null)
                    }}
                    onDrop={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      setDragOverKey(null)
                      if (e.dataTransfer.files.length > 0) {
                        onUpload(folderPath, [...e.dataTransfer.files])
                        return
                      }
                      const raw = e.dataTransfer.getData("application/x-llmwiki-archive")
                      if (!raw) return
                      try {
                        onDropOnFolder(folderPath, JSON.parse(raw) as ArchiveDragPayload)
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
                <ArchiveTreeRows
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
                  onUpload={onUpload}
                  onOpenDialog={onOpenDialog}
                  onTriggerUpload={onTriggerUpload}
                  onDeleteFile={onDeleteFile}
                />
              ) : null}
            </React.Fragment>
          )
        }

        const file = node.file as ArchiveFile
        return (
          <React.Fragment key={node.key}>
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <div
                  draggable
                  data-depth={depth}
                  style={depthStyle}
                  className="wiki-tree-row"
                  onDragStart={(e) => {
                    e.dataTransfer.setData(
                      "application/x-llmwiki-archive",
                      JSON.stringify({ kind: "file", id: file.id, folder: file.folder_path } satisfies ArchiveDragPayload),
                    )
                    e.dataTransfer.effectAllowed = "move"
                  }}
                >
                  <NavItem
                    to={`/archives/${encodeURIComponent(file.id)}`}
                    active={file.id === currentId}
                    icon={<WikiFileIcon doc={file} treeAligned statusDot={resolveArchiveSyncDot(file.sync_status)} />}
                    trailing={
                      <span className="wiki-tree-row-actions">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={`操作文件 ${file.filename}`}
                              onClick={(e) => {
                                e.preventDefault()
                                e.stopPropagation()
                              }}
                            >
                              <MoreHorizontalIcon />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
                            <DropdownMenuItem onSelect={() => onOpenDialog({ kind: "move-file", file })}>
                              <FolderInputIcon />移动 / 重命名
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onSelect={() => onDeleteFile(file)}>
                              <Trash2Icon />删除文件
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </span>
                    }
                  >
                    <span title={file.relative_path}>{file.title || file.filename}</span>
                  </NavItem>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent onClick={(event) => event.stopPropagation()}>
                <ContextMenuItem onSelect={() => onOpenDialog({ kind: "move-file", file })}>
                  <FolderInputIcon />移动 / 重命名
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem variant="destructive" onSelect={() => onDeleteFile(file)}>
                  <Trash2Icon />删除文件
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          </React.Fragment>
        )
      })}
    </>
  )
}

function useArchivePane({
  folders,
  files,
  lang,
  currentId,
  currentFolderPath,
  kindFilter,
  onKindFilterChange,
  onOpenSearch,
  onTriggerUpload,
  onOpenDialog,
}: {
  folders: ArchiveFolder[]
  files: ArchiveFile[]
  lang: UiLang
  currentId?: string | undefined
  currentFolderPath?: string | undefined
  kindFilter: string
  onKindFilterChange: (v: string) => void
  onOpenSearch: () => void
  onTriggerUpload: (folderPath: string) => void
  onOpenDialog: (state: ArchiveDialogState) => void
}) {
  const navigate = useAppNavigate()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const [dragOverKey, setDragOverKey] = React.useState<string | null>(null)
  const [overrides, setOverrides] = React.useState<ReadonlyMap<string, boolean>>(() => {
    try {
      const raw = window.localStorage.getItem(ARCHIVE_TREE_OVERRIDES_KEY)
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
      window.localStorage.setItem(ARCHIVE_TREE_OVERRIDES_KEY, JSON.stringify(Object.fromEntries(next)))
    } catch {
      // ignore storage write errors
    }
    setOverrides(next)
  }, [])

  const filteredFiles = React.useMemo(() => {
    return files.filter((file) => kindFilter === "all" || file.kind === kindFilter)
  }, [files, kindFilter])

  const tree = React.useMemo(
    () => buildArchiveTree(folders, filteredFiles, kindFilter === "all"),
    [folders, filteredFiles, kindFilter],
  )

  const currentAncestors = React.useMemo(() => {
    if (currentId !== undefined) {
      const current = files.find((file) => file.id === currentId)
      return ancestorFolderKeys(current?.folder_path, true)
    }
    return ancestorFolderKeys(currentFolderPath, false)
  }, [currentFolderPath, currentId, files])

  const moveDropFileMut = useMutation({
    mutationFn: ({ id, folder }: { id: string; folder: string }) =>
      updateArchiveFileLocation(id, { folder_path: folder }),
    onSuccess: async () => {
      notify.success("已移动文件")
      await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
    },
    onError: (err: Error) => notify.error(err, "移动文件失败"),
  })

  const moveDropFolderMut = useMutation({
    mutationFn: ({ from, to }: { from: string; to: string }) => moveArchiveFolder(from, to),
    onSuccess: async () => {
      notify.success("已移动目录")
      await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
    },
    onError: (err: Error) => notify.error(err, "移动目录失败"),
  })

  const deleteFileMut = useMutation({
    mutationFn: (id: string) => deleteArchiveFile(id),
    onSuccess: async (_res, id) => {
      notify.success("文件已删除")
      await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
      if (id === currentId) navigate("/archives", { replace: true })
    },
    onError: (err: Error) => notify.error(err, "删除文件失败"),
  })

  const handleDeleteFile = async (file: ArchiveFile) => {
    const ok = await confirm({
      title: `删除档案文件「${file.filename}」？`,
      description: "删除后将同时清理对应存储实体，不可撤销。",
      confirmLabel: "删除",
      destructive: true,
    })
    if (ok) deleteFileMut.mutate(file.id)
  }

  const handleUpload = async (folderPath: string, picked: File[]) => {
    if (picked.length === 0) return
    try {
      await uploadArchiveFiles(picked, folderPath)
      notify.success(folderPath ? `已上传到 ${folderPath}` : "已上传")
      await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
    } catch (err) {
      notify.error(err, "上传失败")
    }
  }

  const handleDropOnFolder = (targetFolder: string, payload: ArchiveDragPayload) => {
    if (payload.kind === "file") {
      if (payload.folder === targetFolder) return
      moveDropFileMut.mutate({ id: payload.id, folder: targetFolder })
      return
    }
    if (payload.path === targetFolder || targetFolder.startsWith(`${payload.path}/`)) return
    const seg = payload.path.includes("/") ? payload.path.slice(payload.path.lastIndexOf("/") + 1) : payload.path
    const toPath = targetFolder ? `${targetFolder}/${seg}` : seg
    if (toPath === payload.path) return
    moveDropFolderMut.mutate({ from: payload.path, to: toPath })
  }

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
    if (res.action === "select") navigate(`/archives/folder/${folderPath}`)
  }
  const expandAll = () => commitOverrides(new Map(tree.folderKeys.map((key) => [key, true])))
  const collapseAll = () => commitOverrides(new Map(tree.folderKeys.map((key) => [key, false])))
  const allOpen = tree.folderKeys.length > 0 && tree.folderKeys.every((key) => isOpen(key))
  const locateCurrent = () => {
    const next = new Map(overrides)
    for (const key of currentAncestors) next.set(key, true)
    commitOverrides(next)
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      document.querySelector('ul[aria-label="档案文件"] [aria-current="page"]')?.scrollIntoView({ block: "center", behavior: "smooth" })
    }))
  }

  const sideTitle = (
    <>
      <FolderArchiveIcon className="llmwiki-tone-teal" aria-hidden="true" />
      <span className="truncate">档案</span>
    </>
  )

  const sideActions = (
    <>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="搜索档案"
        title="搜索档案 (⌘K)"
        onClick={onOpenSearch}
      >
        <SearchIcon />
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label="上传文件" title="上传文件" onClick={() => onTriggerUpload("")}>
        <UploadIcon />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="新建目录"
        title="新建目录"
        onClick={() => onOpenDialog({ kind: "new-folder", parentPath: "" })}
      >
        <FolderPlusIcon />
      </Button>
    </>
  )

  const sideSubheader = (
    <div className="llmwiki-tree-header">
      <Select value={kindFilter} onValueChange={onKindFilterChange}>
        <SelectTrigger aria-label="按类型筛选" className="shrink-0">
          <SelectValue placeholder="全部类型" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">全部类型</SelectItem>
          {ARCHIVE_KIND_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              <span className="llmwiki-select-option"><WikiFileIcon doc={{ filename: option.filename }} />{option.label}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className="llmwiki-tree-header-actions">
        <Button size="icon-sm" variant="ghost" aria-label="定位当前文件" title="定位当前文件" onClick={locateCurrent}>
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

  const empty = tree.nodes.length === 0
  const side = (
    <Stack gap="sm">
      {empty ? (
        <EmptyState
          title={kindFilter === "all" ? "暂无档案文件" : "没有符合筛选的档案文件"}
          description={kindFilter === "all" ? "点击上方上传按钮或直接拖入文件即可开始。" : undefined}
          action={
            <Button size="sm" variant="outline" onClick={() => onTriggerUpload("")}>
              <UploadIcon />上传文件
            </Button>
          }
        />
      ) : null}
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          const raw = e.dataTransfer.getData("application/x-llmwiki-archive")
          if (!raw) return
          try {
            const payload = JSON.parse(raw) as ArchiveDragPayload
            if (payload.kind === "file" && payload.folder !== "") {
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
        <NavList label="档案文件">
          <ArchiveTreeRows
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
            onUpload={(folderPath, picked) => { void handleUpload(folderPath, picked) }}
            onOpenDialog={onOpenDialog}
            onTriggerUpload={onTriggerUpload}
            onDeleteFile={(file) => { void handleDeleteFile(file) }}
          />
        </NavList>
      </div>
    </Stack>
  )

  return { sideTitle, sideActions, sideSubheader, side }
}

function ArchiveFileReader({
  fileId,
  fallbackTitle,
  folders,
  lang,
  onOpenDialog,
}: {
  fileId: string
  fallbackTitle?: string | undefined
  folders: ArchiveFolder[]
  lang: UiLang
  onOpenDialog: (state: ArchiveDialogState) => void
}) {
  const navigate = useAppNavigate()
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const highlightQuery = searchParams.get("q")?.trim() ?? ""
  const readerContentRef = React.useRef<HTMLDivElement>(null)
  const [viewMode, setViewMode] = React.useState<"preview" | "source" | "edit">("preview")
  const [draft, setDraft] = React.useState<string | null>(null)
  const [infoOpen, setInfoOpen] = React.useState(false)

  const clearHighlight = React.useCallback(() => {
    const next = new URLSearchParams(searchParams)
    next.delete("q")
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams])

  const detailQuery = useQuery({
    queryKey: ["archive-file", fileId],
    queryFn: () => getArchiveFile(fileId),
  })

  const file = detailQuery.data
  const isTextLike = file ? file.kind === "markdown" || file.kind === "html" || file.kind === "text" : false

  const textQuery = useQuery({
    queryKey: ["archive-file-text", fileId, file?.updated_at],
    queryFn: () => getArchiveFileText(fileId),
    enabled: Boolean(file && isTextLike),
  })

  const activeDraft = draft ?? textQuery.data ?? ""
  const parsedMarkdown = React.useMemo(() => {
    if (file?.kind !== "markdown") return null
    return parseMarkdownFrontmatter(textQuery.data ?? "")
  }, [file?.kind, textQuery.data])
  const displayTitle = file?.title || parsedMarkdown?.title || file?.filename || ""
  const documentTitleName = displayTitle || fallbackTitle || ""
  useDocumentTitle(
    documentTitleName
      ? [documentTitleName, "档案"]
      : detailQuery.isError
        ? ["加载失败", "档案"]
        : ["档案"],
  )
  const renderedMarkdown = React.useMemo(() => {
    if (!parsedMarkdown) return ""
    return demoteHeadings(stripDuplicateTitle(parsedMarkdown.body, displayTitle))
  }, [parsedMarkdown, displayTitle])

  const saveContentMut = useMutation({
    mutationFn: () => updateArchiveFileContent(fileId, activeDraft),
    onSuccess: async (res) => {
      if (res.promoted) {
        notify.success("已保存并自动提升至大文件存储")
      } else {
        notify.success("文件内容已保存")
      }
      setViewMode("preview")
      await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
      await queryClient.invalidateQueries({ queryKey: ["archive-file", fileId] })
      await queryClient.invalidateQueries({ queryKey: ["archive-file-text", fileId] })
    },
    onError: (err: Error) => notify.error(err, "保存内容失败"),
  })

  const deleteMut = useMutation({
    mutationFn: () => deleteArchiveFile(fileId),
    onSuccess: async (res) => {
      if (res.mirror_review_required) {
        notify.success("文件已软删除保护（有关联蓝图条目需复核）")
      } else {
        notify.success("文件已删除")
      }
      await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
      navigate("/archives", { replace: true })
    },
    onError: (err: Error) => notify.error(err, "删除文件失败"),
  })

  const syncMut = useMutation({
    mutationFn: () => triggerArchiveIngest(fileId),
    onSuccess: async (res) => {
      notify.success(`已触发同步到 Wiki（任务 ${res.job.id.slice(0, 8)}）`)
      await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
      await queryClient.invalidateQueries({ queryKey: ["archive-file", fileId] })
    },
    onError: (err: Error) => notify.error(err, "同步到 Wiki 失败"),
  })

  const updateSyncPolicyMut = useMutation({
    mutationFn: (syncPolicy: string) => updateArchiveFileLocation(fileId, { sync_policy: syncPolicy }),
    onSuccess: async () => {
      notify.success("档案同步策略已更新")
      await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
      await queryClient.invalidateQueries({ queryKey: ["archive-file", fileId] })
    },
    onError: (err: Error) => notify.error(err, "更新同步策略失败"),
  })

  const folderPath = file?.folder_path
  const folderMap = React.useMemo(() => new Map(folders.map((f) => [f.path, f])), [folders])
  const breadcrumbs = React.useMemo(() => {
    const items = [{ label: "档案", to: "/archives" }]
    if (!folderPath) return items
    let prefix = ""
    for (const part of folderPath.split("/").filter(Boolean)) {
      prefix = prefix === "" ? part : `${prefix}/${part}`
      items.push({ label: folderLabel(part, lang, folderMap.get(prefix)), to: `/archives/folder/${prefix}` })
    }
    return items
  }, [folderPath, folderMap, lang])

  if (detailQuery.isLoading) {
    return (
      <Page title="加载中…" icon={<FolderArchiveIcon className="llmwiki-tone-teal" aria-hidden="true" />} leading={<SplitSideTrigger />}>
        <RowsSkeleton rows={8} />
      </Page>
    )
  }

  if (detailQuery.isError || !file) {
    return (
      <Page title="加载失败" icon={<FolderArchiveIcon className="llmwiki-tone-teal" aria-hidden="true" />} leading={<SplitSideTrigger />}>
        <ErrorState
          error={detailQuery.error ?? new Error("档案文件不存在")}
          onRetry={() => void detailQuery.refetch()}
        />
      </Page>
    )
  }

  const rawUrl = archiveFileRawUrl(file.id)
  const downloadUrl = archiveFileRawUrl(file.id, true)

  return (
    <Page
      title={displayTitle}
      headingAs={file.kind === "markdown" && viewMode === "preview" ? "span" : "h1"}
      breadcrumbs={breadcrumbs}
      leading={<SplitSideTrigger />}
      layout="fill"
      actions={[
        ...(file.kind === "markdown" || file.kind === "html"
          ? [
              {
                label: viewMode === "source" ? "预览" : "源码",
                icon: <CodeIcon />,
                onSelect: () => setViewMode((m) => (m === "source" ? "preview" : "source")),
              },
            ]
          : []),
        ...(isTextLike
          ? [
              viewMode === "edit"
                ? {
                    label: "保存",
                    icon: <SaveIcon />,
                    onSelect: () => saveContentMut.mutate(),
                  }
                : {
                    label: "编辑",
                    icon: <PencilIcon />,
                    onSelect: () => {
                      setDraft(textQuery.data ?? "")
                      setViewMode("edit")
                    },
                  },
            ]
          : []),
        {
          label: "移动",
          icon: <FolderIcon />,
          onSelect: () => onOpenDialog({ kind: "move-file", file }),
        },
        {
          label: "下载",
          icon: <DownloadIcon />,
          onSelect: () => {
            window.open(downloadUrl, "_blank", "noopener")
          },
        },
        {
          label: "信息",
          icon: <InfoIcon />,
          iconOnly: true,
          onSelect: () => setInfoOpen(true),
        },
        {
          label: "删除",
          icon: <Trash2Icon />,
          iconOnly: true,
          destructive: true,
          onSelect: async () => {
            const ok = await confirm({
              title: `删除档案文件「${file.filename}」？`,
              description: "删除后将同时清理对应存储实体，不可撤销。",
              confirmLabel: "删除",
              destructive: true,
            })
            if (ok) deleteMut.mutate()
          },
        },
      ]}
    >
      <ScrollRegion name="main">
        <Body width="full" align="start">
          <Stack gap="md">
            {(() => {
              const syncBanner = resolveArchiveSyncBanner(file.sync_status)
              if (!syncBanner && viewMode !== "edit") return null
              return (
                <Panel padding="md">
                  <Actions align="between">
                    <Inline gap="sm" wrap>
                      {syncBanner ? (
                        <>
                          <Badge variant={syncBanner.tone === "destructive" ? "destructive" : "outline"}>
                            {syncBanner.badge}
                          </Badge>
                          <span className="text-xs text-muted-foreground">{syncBanner.message}</span>
                        </>
                      ) : (
                        <span className="text-xs text-muted-foreground">正在编辑档案内容</span>
                      )}
                    </Inline>
                    <Actions align="end">
                      {syncBanner?.showSyncAction ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={syncMut.isPending}
                          onClick={() => syncMut.mutate()}
                        >
                          {syncMut.isPending ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}
                          同步到 Wiki
                        </Button>
                      ) : null}
                      {viewMode === "edit" ? (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => setViewMode("preview")}>取消</Button>
                          <Button size="sm" disabled={saveContentMut.isPending} onClick={() => saveContentMut.mutate()}>
                            <SaveIcon />保存修改
                          </Button>
                        </>
                      ) : null}
                    </Actions>
                  </Actions>
                </Panel>
              )
            })()}

            {(file.wiki_documents.length > 0 || (file.mirror_links?.length ?? 0) > 0) ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {file.wiki_documents.map((doc) => (
                  <AppLink
                    key={`wiki-${doc.document_id}`}
                    to={`/wiki/${encodeURIComponent(doc.document_id)}`}
                    className="inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-full border border-border/80 bg-card/70 px-2.5 py-0.5 text-xs text-foreground/90 transition-colors hover:border-primary/50 hover:text-primary"
                  >
                    <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" />
                    <span className="truncate">Wiki：{doc.title || doc.relative_path}</span>
                  </AppLink>
                ))}
                {(file.mirror_links ?? []).map((ml) => (
                  <AppLink
                    key={`mirror-${ml.link_id}`}
                    to={`/mirror/item/${encodeURIComponent(ml.item_id)}`}
                    className="inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-full border border-border/80 bg-card/70 px-2.5 py-0.5 text-xs text-foreground/90 transition-colors hover:border-primary/50 hover:text-primary"
                  >
                    <SparklesIcon className="size-3 shrink-0 llmwiki-tone-violet" />
                    <span className="truncate">蓝图：{ml.title || `${ml.category}/${ml.slug}`}</span>
                  </AppLink>
                ))}
              </div>
            ) : null}

            {highlightQuery && viewMode !== "edit" && isTextLike ? (
              <SearchHighlightBar
                containerRef={readerContentRef}
                query={highlightQuery}
                contentKey={`${file.id}:${viewMode}:${textQuery.data?.length ?? 0}`}
                onClear={clearHighlight}
              />
            ) : null}

            {viewMode === "edit" && isTextLike ? (
              <Textarea
                rows={22}
                className="font-mono text-xs"
                value={activeDraft}
                onChange={(e) => setDraft(e.target.value)}
              />
            ) : file.kind === "markdown" && viewMode === "preview" ? (
              <div ref={readerContentRef} className="w-full min-w-0">
                <header className="mb-6 border-b border-border/70 pb-4">
                  <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">{displayTitle}</h1>
                  <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                    <Badge variant="secondary" className="h-5 px-2 text-[11px]">Markdown 档案</Badge>
                    <span>{formatBytes(file.size)}</span>
                    <span>· 更新于 <Time value={file.updated_at || file.created_at} /></span>
                  </div>
                </header>
                <Markdown>{renderedMarkdown}</Markdown>
              </div>
            ) : file.kind === "html" && viewMode === "preview" ? (
              <Panel padding="none">
                <iframe
                  title={file.filename}
                  src={rawUrl}
                  sandbox="allow-scripts"
                  style={{ border: 0 }}
                  className="h-[72vh] w-full bg-background"
                />
              </Panel>
            ) : (file.kind === "markdown" || file.kind === "html" || file.kind === "text") ? (
              <div ref={readerContentRef} className="w-full min-w-0">
                <Panel padding="md">
                  <pre className="overflow-auto whitespace-pre-wrap break-words font-mono text-xs">
                    {textQuery.isLoading ? "加载中…" : (textQuery.data ?? "")}
                  </pre>
                </Panel>
              </div>
            ) : file.kind === "image" ? (
              <Panel padding="md">
                <ClickableLightboxImage
                  src={rawUrl}
                  alt={file.filename}
                  title={displayTitle}
                  downloadUrl={downloadUrl}
                  className="max-h-[75vh] max-w-full object-contain"
                />
              </Panel>
            ) : file.kind === "video" ? (
              <Panel padding="none">
                <video controls preload="metadata" src={rawUrl} className="max-h-[75vh] w-full bg-black" />
              </Panel>
            ) : file.kind === "audio" ? (
              <Panel padding="md">
                <audio controls preload="metadata" src={rawUrl} className="w-full" />
              </Panel>
            ) : file.kind === "pdf" ? (
              <Panel padding="none">
                <iframe title={file.filename} src={rawUrl} style={{ border: 0 }} className="h-[75vh] w-full" />
              </Panel>
            ) : (
              <EmptyState
                title={file.filename}
                description={`类型 ${file.media_type} · 大小 ${formatBytes(file.size)}，暂不支持直接在线预览。`}
                action={
                  <Button asChild variant="outline" size="sm">
                    <a href={downloadUrl} target="_blank" rel="noreferrer">
                      <DownloadIcon />下载文件
                    </a>
                  </Button>
                }
              />
            )}
          </Stack>
        </Body>
      </ScrollRegion>

      <Dialog open={infoOpen} onOpenChange={setInfoOpen}>
        <DialogContent className="sm:max-w-xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>档案文件信息</DialogTitle>
            <DialogDescription>{file.relative_path}</DialogDescription>
          </DialogHeader>
          <Stack gap="md">
            <Panel padding="none">
              <Rows label="档案属性">
                {[
                  { label: "路径", value: file.relative_path },
                  { label: "类型", value: `${file.kind} (${file.media_type})` },
                  { label: "大小", value: `${formatBytes(file.size)} (${file.size} bytes)` },
                  { label: "存储后端", value: backendLabel(file.storage_backend) },
                  ...(file.storage_key ? [{ label: "存储键", value: file.storage_key }] : []),
                  { label: "SHA-256", value: file.sha256 },
                  { label: "来源", value: file.origin },
                  { label: "同步状态", value: `${syncStatusLabel(file.sync_status)}（生效策略：${file.effective_sync_policy ?? "manual"}）` },
                  ...(file.tags?.length ? [{ label: "标签", value: file.tags.join(", ") }] : []),
                  { label: "更新时间", value: <Time value={file.updated_at} mode="datetime" /> },
                ].map((item) => (
                  <Row key={item.label}>
                    <span className="shrink-0 text-xs text-muted-foreground">{item.label}</span>
                    <span className="min-w-0 flex-1 break-all text-xs">{item.value}</span>
                  </Row>
                ))}
                <Row>
                  <span className="shrink-0 text-xs text-muted-foreground">同步策略</span>
                  <div className="flex-1">
                    <Select
                      value={file.sync_policy ?? "inherit"}
                      disabled={updateSyncPolicyMut.isPending}
                      onValueChange={(value) => updateSyncPolicyMut.mutate(value)}
                    >
                      <SelectTrigger aria-label="文件同步策略" className="h-7 w-44 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="inherit">继承目录（inherit）</SelectItem>
                        <SelectItem value="auto">自动同步（auto）</SelectItem>
                        <SelectItem value="manual">手动触发（manual）</SelectItem>
                        <SelectItem value="ignore">忽略（ignore）</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </Row>
                {file.wiki_documents.length > 0 && (
                  <Row>
                    <span className="shrink-0 text-xs text-muted-foreground">关联 Wiki</span>
                    <Stack gap="xs">
                      {file.wiki_documents.map((doc) => (
                        <button
                          key={doc.document_id}
                          type="button"
                          onClick={() => {
                            setInfoOpen(false)
                            navigate(`/wiki/${encodeURIComponent(doc.document_id)}`)
                          }}
                          className="text-left text-xs text-primary hover:underline"
                        >
                          <Inline gap="xs">
                            <ExternalLinkIcon className="size-3" />
                            <span>{doc.title || doc.relative_path}</span>
                          </Inline>
                        </button>
                      ))}
                    </Stack>
                  </Row>
                )}
                {(file.mirror_links?.length ?? 0) > 0 && (
                  <Row>
                    <span className="shrink-0 text-xs text-muted-foreground">关联蓝图</span>
                    <Stack gap="xs">
                      {(file.mirror_links ?? []).map((ml) => (
                        <button
                          key={ml.link_id}
                          type="button"
                          onClick={() => {
                            setInfoOpen(false)
                            navigate(`/mirror/item/${encodeURIComponent(ml.item_id)}`)
                          }}
                          className="text-left text-xs text-primary hover:underline"
                        >
                          <Inline gap="xs">
                            <SparklesIcon className="size-3 llmwiki-tone-violet" />
                            <span>{ml.title || `${ml.category}/${ml.slug}`}</span>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              ({ml.category}/{ml.slug})
                            </span>
                          </Inline>
                        </button>
                      ))}
                    </Stack>
                  </Row>
                )}
              </Rows>
            </Panel>
            {parsedMarkdown && parsedMarkdown.entries.length > 0 && (
              <Panel title="文档属性" padding="none">
                <Rows label="文档属性">
                  {parsedMarkdown.entries.map((entry) => (
                    <Row key={entry.key}>
                      <span className="shrink-0 text-xs text-muted-foreground">{entry.key}</span>
                      <span className="min-w-0 flex-1 break-all text-xs">{entry.value}</span>
                    </Row>
                  ))}
                </Rows>
              </Panel>
            )}
          </Stack>
        </DialogContent>
      </Dialog>
    </Page>
  )
}

function ArchiveFolderView({
  folderPath,
  folders,
  files,
  kindFilter,
  lang,
  onTriggerUpload,
  onOpenDialog,
}: {
  folderPath: string
  folders: ArchiveFolder[]
  files: ArchiveFile[]
  kindFilter: string
  lang: UiLang
  onTriggerUpload: (folderPath: string) => void
  onOpenDialog: (state: ArchiveDialogState) => void
}) {
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const [selectedIds, setSelectedIds] = React.useState<ReadonlySet<string>>(() => new Set())
  const [bulkMoveOpen, setBulkMoveOpen] = React.useState(false)
  const [bulkMoveTarget, setBulkMoveTarget] = React.useState("")

  const folderMap = React.useMemo(() => new Map(folders.map((f) => [f.path, f])), [folders])
  const folderMeta = folderMap.get(folderPath)
  const segments = React.useMemo(() => folderPath.split("/").filter(Boolean), [folderPath])
  const currentSegment = segments[segments.length - 1] ?? folderPath
  const title = folderLabel(currentSegment, lang, folderMeta)

  const breadcrumbs = React.useMemo(() => {
    const items = [{ label: "档案", to: "/archives" }]
    let prefix = ""
    for (let i = 0; i < Math.max(0, segments.length - 1); i += 1) {
      const seg = segments[i]!
      prefix = prefix === "" ? seg : `${prefix}/${seg}`
      items.push({ label: folderLabel(seg, lang, folderMap.get(prefix)), to: `/archives/folder/${prefix}` })
    }
    return items
  }, [folderMap, lang, segments])

  const folderExists = React.useMemo(() => {
    const prefix = `${folderPath}/`
    return (
      folders.some((f) => f.path === folderPath || f.path.startsWith(prefix)) ||
      files.some((f) => f.folder_path === folderPath || f.folder_path.startsWith(prefix))
    )
  }, [files, folderPath, folders])

  const filteredFiles = React.useMemo(
    () => files.filter((file) => kindFilter === "all" || file.kind === kindFilter),
    [files, kindFilter],
  )

  const directFiles = React.useMemo(
    () =>
      filteredFiles
        .filter((file) => file.folder_path === folderPath)
        .sort((a, b) => (a.title || a.filename).localeCompare(b.title || b.filename, lang === "en" ? "en" : "zh-Hans-CN")),
    [filteredFiles, folderPath, lang],
  )

  const activeSelectedIds = React.useMemo(
    () => directFiles.filter((f) => selectedIds.has(f.id)).map((f) => f.id),
    [directFiles, selectedIds],
  )
  const allDirectSelected = directFiles.length > 0 && activeSelectedIds.length === directFiles.length

  const bulkIngestMut = useMutation({
    mutationFn: (ids: string[]) => bulkIngestArchiveFiles({ ids }),
    onSuccess: async (res) => {
      notify.success(`已加入 ${res.queued} 个同步任务${res.skipped.length > 0 ? `（跳过 ${res.skipped.length} 个）` : ""}`)
      setSelectedIds(new Set())
      await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
    },
    onError: (err: Error) => notify.error(err, "批量同步到 Wiki 失败"),
  })

  const bulkMoveMut = useMutation({
    mutationFn: ({ ids, targetFolder }: { ids: string[]; targetFolder: string }) =>
      bulkMoveArchiveFiles({ items: ids.map((id) => ({ id, folder_path: targetFolder })) }),
    onSuccess: async (res) => {
      notify.success(`已移动 ${res.moved ?? activeSelectedIds.length} 个档案文件`)
      setBulkMoveOpen(false)
      setSelectedIds(new Set())
      await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
    },
    onError: (err: Error) => notify.error(err, "批量移动失败"),
  })

  const bulkDeleteMut = useMutation({
    mutationFn: (ids: string[]) => bulkDeleteArchiveFiles({ ids }),
    onSuccess: async (res) => {
      notify.success(`已删除 ${res.deleted} 个档案文件`)
      setSelectedIds(new Set())
      await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
    },
    onError: (err: Error) => notify.error(err, "批量删除失败"),
  })

  const toggleSelectFile = (fileId: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(fileId)
      else next.delete(fileId)
      return next
    })
  }

  const toggleSelectAllDirect = (checked: boolean) => {
    setSelectedIds(checked ? new Set(directFiles.map((f) => f.id)) : new Set())
  }

  const handleBulkDelete = async () => {
    if (activeSelectedIds.length === 0) return
    const ok = await confirm({
      title: `批量删除 ${activeSelectedIds.length} 个档案文件？`,
      description: "将清理所选档案文件；被蓝图或自动同步引用的文件会自动走保护/收敛流程。",
      confirmLabel: "确认删除",
      destructive: true,
    })
    if (ok) bulkDeleteMut.mutate(activeSelectedIds)
  }

  const subtreeFileCount = React.useMemo(() => {
    const prefix = `${folderPath}/`
    return filteredFiles.filter((file) => file.folder_path === folderPath || file.folder_path.startsWith(prefix)).length
  }, [filteredFiles, folderPath])

  const childFolders = React.useMemo(() => {
    const prefix = `${folderPath}/`
    const map = new Map<string, { path: string; segment: string; folder?: ArchiveFolder | undefined; count: number }>()
    const ensureChild = (childPath: string) => {
      let item = map.get(childPath)
      if (!item) {
        const segment = childPath.slice(prefix.length)
        item = { path: childPath, segment, folder: folderMap.get(childPath), count: 0 }
        map.set(childPath, item)
      }
      return item
    }
    if (kindFilter === "all") {
      for (const f of folders) {
        if (!f.path.startsWith(prefix)) continue
        const rest = f.path.slice(prefix.length)
        const firstSeg = rest.split("/")[0]
        if (firstSeg) ensureChild(`${prefix}${firstSeg}`)
      }
    }
    for (const file of filteredFiles) {
      if (!file.folder_path.startsWith(prefix)) continue
      const rest = file.folder_path.slice(prefix.length)
      const firstSeg = rest.split("/")[0]
      if (!firstSeg) continue
      const child = ensureChild(`${prefix}${firstSeg}`)
      child.count += 1
    }
    return [...map.values()].sort((a, b) => {
      const sa = a.folder?.sort_order ?? 0
      const sb = b.folder?.sort_order ?? 0
      if (sa !== sb) return sa - sb
      return folderLabel(a.segment, lang, a.folder).localeCompare(
        folderLabel(b.segment, lang, b.folder),
        lang === "en" ? "en" : "zh-Hans-CN",
      )
    })
  }, [filteredFiles, folderMap, folderPath, folders, kindFilter, lang])

  useDocumentTitle([title, "档案"])

  return (
    <Page
      title={title}
      breadcrumbs={breadcrumbs}
      leading={<SplitSideTrigger />}
      layout="fill"
      actions={[
        { label: "上传到此目录", icon: <UploadIcon />, onSelect: () => onTriggerUpload(folderPath) },
        {
          label: "新建子目录",
          icon: <FolderPlusIcon />,
          onSelect: () => onOpenDialog({ kind: "new-folder", parentPath: folderPath }),
        },
        ...(folderMeta
          ? [
              {
                label: "重命名显示名",
                icon: <PencilIcon />,
                onSelect: () => onOpenDialog({ kind: "rename-folder", folder: folderMeta }),
              },
            ]
          : []),
      ]}
    >
      <ScrollRegion name="main">
        <Body width="full" align="start">
          {!folderExists ? (
            <EmptyState
              title="目录不存在"
              description="该目录可能已被移动或删除，请从左侧目录树重新选择。"
            />
          ) : (
            <Stack gap="lg">
              <Panel padding="md">
                <Actions align="between">
                  <Stack gap="xs">
                    {folderMeta?.description ? (
                      <span className="text-sm text-foreground">{folderMeta.description}</span>
                    ) : null}
                    <Inline gap="sm" wrap>
                      <span className="text-xs text-muted-foreground">路径：{folderPath}</span>
                      <span className="text-xs text-muted-foreground">直属文件：{directFiles.length}</span>
                      <span className="text-xs text-muted-foreground">总计文件：{subtreeFileCount}</span>
                      <span className="text-xs text-muted-foreground">子目录：{childFolders.length}</span>
                    </Inline>
                  </Stack>
                  {folderMeta?.sync_policy && folderMeta.sync_policy !== "inherit" ? (
                    <Badge variant="secondary">同步：{folderMeta.sync_policy}</Badge>
                  ) : null}
                </Actions>
              </Panel>

              {childFolders.length > 0 ? (
                <Section title="子目录">
                  <Rows>
                    {childFolders.map((child) => (
                      <Row key={child.path}>
                        <div className="min-w-0 flex-1">
                          <Stack gap="xs">
                            <AppLink to={`/archives/folder/${child.path}`} className="font-medium hover:underline">
                              <Inline gap="xs">
                                <WikiFolderIcon open={false} />
                                <span>{folderLabel(child.segment, lang, child.folder)}</span>
                              </Inline>
                            </AppLink>
                            {child.folder?.description ? (
                              <span className="text-sm text-muted-foreground">{child.folder.description}</span>
                            ) : null}
                          </Stack>
                        </div>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{child.count} 个文件</span>
                      </Row>
                    ))}
                  </Rows>
                </Section>
              ) : null}

              {directFiles.length === 0 && childFolders.length === 0 ? (
                <EmptyState
                  title={kindFilter === "all" ? "该目录下暂无文件" : "该目录下没有符合筛选的文件"}
                  description={kindFilter === "all" ? "点击上传文件或直接拖拽文件到此处。" : undefined}
                  action={
                    <Button size="sm" variant="outline" onClick={() => onTriggerUpload(folderPath)}>
                      <UploadIcon />上传到此目录
                    </Button>
                  }
                />
              ) : directFiles.length > 0 ? (
                <Section title={`文件 (${directFiles.length})`}>
                  <Stack gap="sm">
                    <Panel padding="md">
                      <Actions align="between">
                        <Inline gap="sm">
                          <Checkbox
                            id={`archive-select-all-${folderPath}`}
                            checked={allDirectSelected}
                            onCheckedChange={(v) => toggleSelectAllDirect(v === true)}
                            aria-label="全选当前目录文件"
                          />
                          <label
                            htmlFor={`archive-select-all-${folderPath}`}
                            className="cursor-pointer text-xs text-muted-foreground"
                          >
                            {activeSelectedIds.length > 0
                              ? `已选择 ${activeSelectedIds.length} / ${directFiles.length} 个文件`
                              : "勾选文件以执行批量操作"}
                          </label>
                        </Inline>
                        {activeSelectedIds.length > 0 ? (
                          <Actions align="end">
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={bulkIngestMut.isPending}
                              onClick={() => bulkIngestMut.mutate(activeSelectedIds)}
                            >
                              {bulkIngestMut.isPending ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}
                              同步到 Wiki
                            </Button>
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => {
                                setBulkMoveTarget(folderPath)
                                setBulkMoveOpen(true)
                              }}
                            >
                              <FolderInputIcon />移动到目录
                            </Button>
                            <Button
                              size="xs"
                              variant="destructive"
                              disabled={bulkDeleteMut.isPending}
                              onClick={() => void handleBulkDelete()}
                            >
                              <Trash2Icon />批量删除
                            </Button>
                          </Actions>
                        ) : null}
                      </Actions>
                    </Panel>
                    <Rows>
                      {directFiles.map((file) => (
                        <Row key={file.id}>
                          <Checkbox
                            checked={selectedIds.has(file.id)}
                            onCheckedChange={(v) => toggleSelectFile(file.id, v === true)}
                            aria-label={`选择文件 ${file.filename}`}
                            className="shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <Stack gap="xs">
                              <AppLink to={`/archives/${encodeURIComponent(file.id)}`} className="font-medium hover:underline">
                                <Inline gap="xs">
                                  <WikiFileIcon doc={file} statusDot={resolveArchiveSyncDot(file.sync_status)} />
                                  <span>{file.title || file.filename}</span>
                                </Inline>
                              </AppLink>
                              <span className="text-xs text-muted-foreground">{file.relative_path}</span>
                            </Stack>
                          </div>
                          <Inline gap="sm">
                            {(file.sync_status === "failed" ||
                              file.sync_status === "review_pending" ||
                              file.sync_status === "dirty") ? (
                              <Badge variant={file.sync_status === "failed" ? "destructive" : "outline"}>
                                {syncStatusLabel(file.sync_status)}
                              </Badge>
                            ) : null}
                            <span className="text-xs tabular-nums text-muted-foreground">{formatBytes(file.size)}</span>
                            <Time value={file.updated_at} />
                          </Inline>
                        </Row>
                      ))}
                    </Rows>
                  </Stack>
                </Section>
              ) : null}
            </Stack>
          )}
        </Body>
      </ScrollRegion>
      <Dialog open={bulkMoveOpen} onOpenChange={setBulkMoveOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>批量移动 {activeSelectedIds.length} 个档案文件</DialogTitle>
            <DialogDescription>选择目标档案目录，移动后将自动刷新关联 Wiki 引用路径。</DialogDescription>
          </DialogHeader>
          <Select value={bulkMoveTarget || "__root__"} onValueChange={(v) => setBulkMoveTarget(v === "__root__" ? "" : v)}>
            <SelectTrigger aria-label="目标目录">
              <SelectValue placeholder="选择目标目录" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__root__">根目录</SelectItem>
              {folders.map((f) => (
                <SelectItem key={f.path} value={f.path}>
                  {f.display_name ? `${f.display_name} (${f.path})` : f.path}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setBulkMoveOpen(false)}>取消</Button>
            <Button
              disabled={bulkMoveMut.isPending}
              onClick={() => bulkMoveMut.mutate({ ids: activeSelectedIds, targetFolder: bulkMoveTarget })}
            >
              {bulkMoveMut.isPending ? <Loader2Icon className="animate-spin" /> : <FolderInputIcon />}
              确认移动
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  )
}

export function ArchivesPage() {
  const { id, "*": folderSplat } = useParams()
  const folderPath = (folderSplat ?? "").replace(/^\/+|\/+$/g, "")
  const currentFolderPath = id ? undefined : folderPath || undefined
  const { settings } = useApp()
  const { activeSpaceId } = useAuth()
  const lang = resolveUiLang(settings?.ui_language)
  const navigate = useAppNavigate()
  const queryClient = useQueryClient()
  const fileInputRef = React.useRef<HTMLInputElement>(null)
  const [uploadFolder, setUploadFolder] = React.useState("")
  const [kindFilter, setKindFilter] = React.useState("all")
  const [searchOpen, setSearchOpen] = React.useState(false)
  const [dialogState, setDialogState] = React.useState<ArchiveDialogState>(null)
  const dragDepthRef = React.useRef(0)
  const [fileDragActive, setFileDragActive] = React.useState(false)

  const treeQuery = useQuery({
    queryKey: ["archive-tree", activeSpaceId],
    queryFn: () => getArchiveTree(),
  })

  const folders = React.useMemo(() => treeQuery.data?.folders ?? [], [treeQuery.data])
  const files = React.useMemo(() => treeQuery.data?.files ?? [], [treeQuery.data])
  const dropTargetFolder = React.useMemo(
    () => resolveArchiveDropFolder(id, files, folderPath),
    [id, files, folderPath],
  )
  const dropTargetLabel = React.useMemo(() => {
    if (!dropTargetFolder) return "根目录"
    const meta = folders.find((f) => f.path === dropTargetFolder)
    const seg = dropTargetFolder.split("/").pop() ?? dropTargetFolder
    return `${folderLabel(seg, lang, meta)} (${dropTargetFolder})`
  }, [dropTargetFolder, folders, lang])

  const uploadMut = useMutation({
    mutationFn: ({ picked, folderPath }: { picked: File[]; folderPath: string }) =>
      uploadArchiveFiles(picked, folderPath),
    onSuccess: async (res) => {
      notify.success(`已上传 ${res.files.length} 个文件`)
      await queryClient.invalidateQueries({ queryKey: ["archive-tree"] })
      if (res.files[0]) navigate(`/archives/${encodeURIComponent(res.files[0].id)}`)
    },
    onError: (err: Error) => notify.error(err, "上传失败"),
  })

  function triggerUpload(folderPath: string) {
    setUploadFolder(folderPath)
    fileInputRef.current?.click()
  }

  const pane = useArchivePane({
    folders,
    files,
    lang,
    currentId: id,
    currentFolderPath,
    kindFilter,
    onKindFilterChange: setKindFilter,
    onOpenSearch: () => setSearchOpen(true),
    onTriggerUpload: triggerUpload,
    onOpenDialog: setDialogState,
  })

  if (treeQuery.isLoading) {
    return (
      <Page title="档案">
        <RowsSkeleton rows={8} />
      </Page>
    )
  }
  if (treeQuery.isError) {
    return (
      <Page title="档案">
        <ErrorState error={treeQuery.error} onRetry={() => void treeQuery.refetch()} />
      </Page>
    )
  }

  const hasExternalFiles = (dt: DataTransfer | null): boolean => {
    if (!dt) return false
    const types = [...dt.types]
    return types.includes("Files") && !types.includes("application/x-llmwiki-archive")
  }

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      onDragEnter={(e) => {
        if (!hasExternalFiles(e.dataTransfer)) return
        e.preventDefault()
        dragDepthRef.current += 1
        setFileDragActive(true)
      }}
      onDragOver={(e) => {
        if (hasExternalFiles(e.dataTransfer)) {
          e.preventDefault()
          e.dataTransfer.dropEffect = "copy"
        }
      }}
      onDragLeave={(e) => {
        if (!hasExternalFiles(e.dataTransfer)) return
        e.preventDefault()
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) setFileDragActive(false)
      }}
      onDrop={(e) => {
        dragDepthRef.current = 0
        setFileDragActive(false)
        if (e.dataTransfer.files.length > 0 && hasExternalFiles(e.dataTransfer)) {
          e.preventDefault()
          uploadMut.mutate({ picked: [...e.dataTransfer.files], folderPath: dropTargetFolder })
        }
      }}
    >
      {fileDragActive ? (
        <div className="llmwiki-drop-overlay" aria-live="polite">
          <UploadIcon className="size-8 text-primary" />
          <div className="text-sm font-semibold">松开鼠标上传档案文件</div>
          <div className="text-xs text-muted-foreground">目标目录：{dropTargetLabel}</div>
        </div>
      ) : null}
      {uploadMut.isPending ? (
        <div className="flex items-center justify-center gap-2 border-b border-border bg-muted/60 px-4 py-1.5 text-xs text-muted-foreground">
          <Loader2Icon className="size-3.5 animate-spin text-primary" />
          <span>正在上传档案文件…</span>
        </div>
      ) : null}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const picked = [...(e.target.files ?? [])]
          e.target.value = ""
          if (picked.length > 0) uploadMut.mutate({ picked, folderPath: uploadFolder })
        }}
      />

      <Split
        sideLabel="档案文件树"
        sideWidth="lg"
        collapseBelow={900}
        collapsible
        mainScroll={false}
        sideTitle={pane.sideTitle}
        sideActions={pane.sideActions}
        sideSubheader={pane.sideSubheader}
        side={pane.side}
      >
        {id ? (
          <ArchiveFileReader
            key={id}
            fileId={id}
            fallbackTitle={(() => {
              const cached = files.find((item) => item.id === id)
              return cached?.title || cached?.filename
            })()}
            folders={folders}
            lang={lang}
            onOpenDialog={setDialogState}
          />
        ) : currentFolderPath ? (
          <ArchiveFolderView
            folderPath={currentFolderPath}
            folders={folders}
            files={files}
            kindFilter={kindFilter}
            lang={lang}
            onTriggerUpload={triggerUpload}
            onOpenDialog={setDialogState}
          />
        ) : (
          <Page
            title="档案"
            icon={<FolderArchiveIcon className="llmwiki-tone-teal" aria-hidden="true" />}
            leading={<SplitSideTrigger />}
            layout="fill"
            actions={[
              { label: "上传文件", icon: <UploadIcon />, onSelect: () => triggerUpload("") },
              {
                label: "新建目录",
                icon: <FolderPlusIcon />,
                onSelect: () => setDialogState({ kind: "new-folder", parentPath: "" }),
              },
            ]}
          >
            <ScrollRegion name="main">
              <Body width="full" align="start">
                <EmptyState
                  title="选择一个档案文件"
                  description="从左侧目录树选择目录或文件，或直接拖拽文件到此处上传。"
                  action={
                    <Button size="sm" variant="outline" onClick={() => triggerUpload("")}>
                      <UploadIcon />上传文件
                    </Button>
                  }
                />
              </Body>
            </ScrollRegion>
          </Page>
        )}
      </Split>

      <ArchiveTreeDialogs state={dialogState} folders={folders} lang={lang} onClose={() => setDialogState(null)} />
      <ArchiveSearchDialog
        open={searchOpen}
        onOpenChange={setSearchOpen}
        kindFilter={kindFilter}
        onClearKindFilter={() => setKindFilter("all")}
        onSelectFile={(fileId, query) =>
          navigate(buildSearchHitUrl({ domain: "archives", id: fileId, spaceId: activeSpaceId, query }))
        }
      />
    </div>
  )
}
