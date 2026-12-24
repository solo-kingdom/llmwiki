import * as React from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { PlusIcon, SearchIcon } from "lucide-react"
import { notify } from "@/components/blocks/notify"
import { Inline, ScrollRegion, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { createMirrorItem, listDocuments } from "@/lib/api"
import { getMirrorCategoryUi, slugifyForMirror } from "@/pages/mirror-meta"
import type {
  CanvasDisplayMode,
  CanvasModuleKind,
  CanvasTone,
  MirrorFolder,
  MirrorItem,
  MirrorItemSummary,
} from "@/types"
import { CANVAS_TONE_OPTIONS, MODULE_KIND_META } from "./free-canvas-geometry"

export interface FreeCanvasPickerDialogProps {
  open: boolean
  initialTab?: "pick" | "create"
  onOpenChange: (open: boolean) => void
  currentItemId: string
  defaultFolderPath: string
  allMirrorItems: readonly MirrorItemSummary[]
  canvasFolders: readonly MirrorFolder[]
  onInsertExisting: (item: {
    nodeType: "module" | "mirror_item" | "wiki_document"
    targetId: string
    targetCategory?: string
    targetSlug?: string
    displayMode?: CanvasDisplayMode
    roleLabel?: string
  }) => void
  onCreatedAndInsert: (
    created: MirrorItem,
    displayMode: CanvasDisplayMode,
    roleLabel?: string,
  ) => void
}

export function FreeCanvasPickerDialog({
  open,
  initialTab = "pick",
  onOpenChange,
  currentItemId,
  defaultFolderPath,
  allMirrorItems,
  canvasFolders,
  onInsertExisting,
  onCreatedAndInsert,
}: FreeCanvasPickerDialogProps) {
  const [tab, setTab] = React.useState<"pick" | "create">(initialTab)
  const [sourceFilter, setSourceFilter] = React.useState<"canvas" | "mirror" | "wiki">("canvas")
  const [query, setQuery] = React.useState("")
  const [pickMode, setPickMode] = React.useState<CanvasDisplayMode>("card")
  const [roleLabel, setRoleLabel] = React.useState("")

  // Create new standalone module state
  const [newTitle, setNewTitle] = React.useState("")
  const [newSlug, setNewSlug] = React.useState("")
  const [newKind, setNewKind] = React.useState<CanvasModuleKind>("capability")
  const [newTone, setNewTone] = React.useState<CanvasTone>("teal")
  const [newFolder, setNewFolder] = React.useState(defaultFolderPath)
  const [newPlain, setNewPlain] = React.useState("")
  const [newDisplayMode, setNewDisplayMode] = React.useState<CanvasDisplayMode>("card")
  const [newRoleLabel, setNewRoleLabel] = React.useState("")

  const wikiQuery = useQuery({
    queryKey: ["free-canvas-picker-wiki"],
    queryFn: () => listDocuments({ source_kind: "wiki" }),
    enabled: open && sourceFilter === "wiki",
  })

  const filteredMirror = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    return allMirrorItems.filter((item) => {
      if (item.id === currentItemId) return false
      if (sourceFilter === "canvas" && item.category !== "canvas") return false
      if (sourceFilter === "mirror" && item.category === "canvas") return false
      if (!q) return true
      return (
        item.title.toLowerCase().includes(q) ||
        item.slug.toLowerCase().includes(q) ||
        item.plain.toLowerCase().includes(q) ||
        item.folder_path.toLowerCase().includes(q)
      )
    })
  }, [allMirrorItems, currentItemId, sourceFilter, query])

  const filteredWiki = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    const docs = wikiQuery.data ?? []
    if (!q) return docs.slice(0, 60)
    return docs
      .filter(
        (d) =>
          (d.title || "").toLowerCase().includes(q) ||
          (d.relative_path || d.filename).toLowerCase().includes(q),
      )
      .slice(0, 60)
  }, [wikiQuery.data, query])

  const createMut = useMutation({
    mutationFn: async () => {
      const cleanTitle = newTitle.trim()
      if (!cleanTitle) throw new Error("请输入模块名称")
      const slug = newSlug.trim() || slugifyForMirror(cleanTitle)
      return createMirrorItem({
        category: "canvas",
        folder_path: newFolder.trim(),
        slug,
        title: cleanTitle,
        plain: newPlain.trim(),
        status: "draft",
        payload: {
          moduleKind: newKind,
          tone: newTone,
          logic: {
            summary: newPlain.trim(),
            triggers: [],
            inputs: "",
            outputs: "",
            rules: [],
            steps: [],
          },
          canvas: {
            gridSize: 12,
            defaultExpandDepth: 1,
            groups: [],
            nodes: [],
            edges: [],
          },
        },
      })
    },
    onSuccess: (created) => {
      notify.success(`已创建独立模块「${created.title}」并放入画布`)
      onCreatedAndInsert(created, newDisplayMode, newRoleLabel.trim() || undefined)
      onOpenChange(false)
    },
    onError: (err: Error) => notify.error(err, "创建模块失败"),
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="fa-dialog-medium">
        <DialogHeader>
          <DialogTitle>{tab === "create" ? "原地新建独立模块" : "向画布插入引用 / 嵌套模块"}</DialogTitle>
          <DialogDescription>
            每个模块均作为蓝图独立实体持久化存储，修改源实体会同步反映到所有引用和嵌套画布。
          </DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(v) => setTab(v as "pick" | "create")}>
          <TabsList>
            <TabsTrigger value="pick">引用 / 嵌套已有实体</TabsTrigger>
            <TabsTrigger value="create">新建独立模块</TabsTrigger>
          </TabsList>
        </Tabs>

        {tab === "pick" ? (
          <Stack gap="sm">
            <Inline gap="xs">
              <Select value={sourceFilter} onValueChange={(v) => setSourceFilter(v as "canvas" | "mirror" | "wiki")}>
                <SelectTrigger size="sm" aria-label="来源域">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="canvas">画布模块（可引用/嵌套）</SelectItem>
                  <SelectItem value="mirror">其他蓝图资产（字典/架构/流程）</SelectItem>
                  <SelectItem value="wiki">Wiki 文档</SelectItem>
                </SelectContent>
              </Select>
              {sourceFilter === "canvas" ? (
                <Select value={pickMode} onValueChange={(v) => setPickMode(v as CanvasDisplayMode)}>
                  <SelectTrigger size="sm" aria-label="放置方式">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="card">引用卡片（紧凑 + 下钻）</SelectItem>
                    <SelectItem value="nested">嵌套容器（原位展开子画布）</SelectItem>
                  </SelectContent>
                </Select>
              ) : null}
            </Inline>

            <div className="grid grid-cols-2 gap-2">
              <div className="relative flex items-center">
                <SearchIcon className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索名称、slug 或分组…"
                  className="pl-8"
                />
              </div>
              <Input
                value={roleLabel}
                onChange={(e) => setRoleLabel(e.target.value)}
                placeholder="可选：当前画布局部角色"
              />
            </div>

            <div className="h-64 rounded-lg border border-border">
              <ScrollRegion name="picker-list">
                <div className="flex flex-col gap-1 p-2">
                  {sourceFilter === "wiki" ? (
                    filteredWiki.length === 0 ? (
                      <div className="py-8 text-center text-xs text-muted-foreground">未找到匹配的 Wiki 文档</div>
                    ) : (
                      filteredWiki.map((doc) => (
                        <button
                          key={doc.id}
                          type="button"
                          className="fc-rule-card text-left hover:border-primary"
                          onClick={() => {
                            const trimmedRole = roleLabel.trim()
                            onInsertExisting({
                              nodeType: "wiki_document",
                              targetId: doc.id,
                              targetSlug: doc.relative_path || doc.filename,
                              ...(trimmedRole ? { roleLabel: trimmedRole } : {}),
                            })
                            onOpenChange(false)
                          }}
                        >
                          <div className="text-xs font-medium">{doc.title || doc.filename}</div>
                          <div className="truncate font-mono text-[11px] text-muted-foreground">
                            {doc.relative_path || doc.filename}
                          </div>
                        </button>
                      ))
                    )
                  ) : filteredMirror.length === 0 ? (
                    <div className="py-8 text-center text-xs text-muted-foreground">
                      暂无可插入条目，可切换至「新建独立模块」直接创建。
                    </div>
                  ) : (
                    filteredMirror.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="fc-rule-card text-left hover:border-primary"
                        onClick={() => {
                          const trimmedRole = roleLabel.trim()
                          onInsertExisting(
                            item.category === "canvas"
                              ? {
                                  nodeType: "module",
                                  targetId: item.id,
                                  targetCategory: "canvas",
                                  targetSlug: item.slug,
                                  displayMode: pickMode,
                                  ...(trimmedRole ? { roleLabel: trimmedRole } : {}),
                                }
                              : {
                                  nodeType: "mirror_item",
                                  targetId: item.id,
                                  targetCategory: item.category,
                                  targetSlug: item.slug,
                                  ...(trimmedRole ? { roleLabel: trimmedRole } : {}),
                                },
                          )
                          onOpenChange(false)
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold">{item.title}</span>
                          <Inline gap="xs">
                            {item.folder_path ? (
                              <Badge variant="outline" className="text-[10px]">
                                {item.folder_path}
                              </Badge>
                            ) : null}
                            <Badge variant="secondary" className="text-[10px]">
                              {getMirrorCategoryUi(item.category).label}
                            </Badge>
                          </Inline>
                        </div>
                        {item.plain ? (
                          <div className="truncate text-[11px] text-muted-foreground">{item.plain}</div>
                        ) : null}
                      </button>
                    ))
                  )}
                </div>
              </ScrollRegion>
            </div>
          </Stack>
        ) : (
          <Stack gap="sm">
            <div className="grid grid-cols-2 gap-2">
              <Stack gap="xs">
                <Label htmlFor="fc-new-title">模块名称 *</Label>
                <Input
                  id="fc-new-title"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="例如：支付清算核心"
                />
              </Stack>
              <Stack gap="xs">
                <Label htmlFor="fc-new-slug">唯一标识 Slug（可留空自动生成）</Label>
                <Input
                  id="fc-new-slug"
                  value={newSlug}
                  onChange={(e) => setNewSlug(e.target.value)}
                  placeholder="payment-core"
                />
              </Stack>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <Stack gap="xs">
                <Label htmlFor="fc-new-kind">模块类型</Label>
                <Select value={newKind} onValueChange={(v) => setNewKind(v as CanvasModuleKind)}>
                  <SelectTrigger id="fc-new-kind" size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(MODULE_KIND_META) as CanvasModuleKind[]).map((k) => (
                      <SelectItem key={k} value={k}>
                        {MODULE_KIND_META[k].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Stack>
              <Stack gap="xs">
                <Label htmlFor="fc-new-tone">色调</Label>
                <Select value={newTone} onValueChange={(v) => setNewTone(v as CanvasTone)}>
                  <SelectTrigger id="fc-new-tone" size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CANVAS_TONE_OPTIONS.map((t) => (
                      <SelectItem key={t.value} value={t.value}>
                        {t.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Stack>
              <Stack gap="xs">
                <Label htmlFor="fc-new-mode">初始放置形态</Label>
                <Select value={newDisplayMode} onValueChange={(v) => setNewDisplayMode(v as CanvasDisplayMode)}>
                  <SelectTrigger id="fc-new-mode" size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="card">引用卡片</SelectItem>
                    <SelectItem value="nested">嵌套容器</SelectItem>
                  </SelectContent>
                </Select>
              </Stack>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <Stack gap="xs">
                <Label htmlFor="fc-new-folder">所属项目分组（可选）</Label>
                <Select
                  value={newFolder || "__root__"}
                  onValueChange={(v) => setNewFolder(v === "__root__" ? "" : v)}
                >
                  <SelectTrigger id="fc-new-folder" size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__root__">顶层入口（不限分组）</SelectItem>
                    {canvasFolders.map((f) => (
                      <SelectItem key={f.id} value={f.path}>
                        {f.display_name ? `${f.display_name}（${f.path}）` : f.path}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Stack>
              <Stack gap="xs">
                <Label htmlFor="fc-new-role">当前画布局部角色（可选）</Label>
                <Input
                  id="fc-new-role"
                  value={newRoleLabel}
                  onChange={(e) => setNewRoleLabel(e.target.value)}
                  placeholder="例如：下单阶段调用"
                />
              </Stack>
            </div>

            <Stack gap="xs">
              <Label htmlFor="fc-new-plain">一句话业务定位</Label>
              <Textarea
                id="fc-new-plain"
                rows={2}
                value={newPlain}
                onChange={(e) => setNewPlain(e.target.value)}
                placeholder="简述该模块承担的业务职责"
              />
            </Stack>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button
                type="button"
                disabled={createMut.isPending || !newTitle.trim()}
                onClick={() => createMut.mutate()}
              >
                <PlusIcon />
                <span>{createMut.isPending ? "创建中…" : "创建并放入画布"}</span>
              </Button>
            </DialogFooter>
          </Stack>
        )}
      </DialogContent>
    </Dialog>
  )
}
