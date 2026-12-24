import * as React from "react"
import { useMutation } from "@tanstack/react-query"
import { UploadIcon } from "lucide-react"
import { notify } from "@/components/blocks/notify"
import { Inline, Stack } from "@/components/blocks/surfaces"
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
import { Textarea } from "@/components/ui/textarea"
import {
  createMirrorFolder,
  createMirrorItem,
  createMirrorLink,
  importMirrorCanvas,
  importMirrorFlowSpec,
  updateMirrorItem,
} from "@/lib/api"
import type {
  CanvasImportResponse,
  FlowImportResponse,
  MirrorCategory,
  MirrorFolder,
  MirrorItem,
  MirrorItemStatus,
  MirrorItemSummary,
  MirrorLinkTargetType,
} from "@/types"
import {
  MIRROR_CATEGORY_LIST,
  defaultPayloadForCategory,
  getMirrorCategoryUi,
  isMirrorAtlasCategory,
  isMirrorCanvasCategory,
  slugifyForMirror,
} from "./mirror-meta"

export interface ItemFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: "create" | "edit"
  initialCategory: MirrorCategory
  initialFolder?: string
  editingItem?: MirrorItem | null
  allFolders?: MirrorFolder[]
  enforceFolders?: boolean
  allArchitectures: MirrorItemSummary[]
  allFlows: MirrorItemSummary[]
  onSaved: (item: MirrorItem) => void
  onSwitchToImport?: (targetCategory: "architecture" | "flows") => void
  onSwitchToCanvasImport?: () => void
  onRequestCreateFolder?: (category: MirrorCategory) => void
}

export function MirrorItemFormDialog({
  open,
  onOpenChange,
  mode,
  initialCategory,
  initialFolder = "",
  editingItem,
  allFolders = [],
  enforceFolders = false,
  allArchitectures,
  allFlows,
  onSaved,
  onSwitchToImport,
  onSwitchToCanvasImport,
  onRequestCreateFolder,
}: ItemFormDialogProps) {
  const [category, setCategory] = React.useState<MirrorCategory>(editingItem?.category ?? initialCategory)
  const [title, setTitle] = React.useState(editingItem?.title ?? "")
  const [slug, setSlug] = React.useState(editingItem?.slug ?? "")
  const [subtitle, setSubtitle] = React.useState(editingItem?.subtitle ?? "")
  const [folderPath, setFolderPath] = React.useState(editingItem?.folder_path ?? initialFolder)
  const [plain, setPlain] = React.useState(editingItem?.plain ?? "")
  const [aliases, setAliases] = React.useState((editingItem?.aliases ?? []).join(", "))
  const [sourceRef, setSourceRef] = React.useState(editingItem?.source_ref ?? "")
  const [status, setStatus] = React.useState<MirrorItemStatus>(editingItem?.status ?? "draft")
  const [verifiedAt, setVerifiedAt] = React.useState(editingItem?.verified_at ?? "")
  const [tags, setTags] = React.useState((editingItem?.tags ?? []).join(", "))
  const [parentFlowId, setParentFlowId] = React.useState<string>(editingItem?.parent_flow_id ?? "__none__")
  const [payloadJson, setPayloadJson] = React.useState(() =>
    JSON.stringify(
      editingItem?.payload ?? defaultPayloadForCategory(editingItem?.category ?? initialCategory),
      null,
      2,
    ),
  )
  const [markdownBody, setMarkdownBody] = React.useState(editingItem?.markdown_body ?? "")
  const [jsonErr, setJsonErr] = React.useState<string | null>(null)

  const saveMut = useMutation({
    mutationFn: async () => {
      let parsedPayload: Record<string, unknown>
      try {
        parsedPayload = JSON.parse(payloadJson || "{}") as Record<string, unknown>
        setJsonErr(null)
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Payload JSON 格式错误"
        setJsonErr(msg)
        throw new Error(msg)
      }
      if (isMirrorAtlasCategory(category)) {
        const specObj = parsedPayload.spec as { nodes?: unknown[]; edges?: unknown[] } | undefined
        const nodeCount = Array.isArray(specObj?.nodes) ? specObj.nodes.length : 0
        if (!specObj || typeof specObj !== "object" || nodeCount < 2) {
          const msg =
            category === "architecture"
              ? "架构维度只存放架构图（至少 2 个组件节点并体现拓扑/边界关系）；单服务卡片、架构说明长文或设计方案请写入 Wiki 并通过关联链接绑定，或改用「导入 Flow Atlas 图谱」。"
              : "流程维度只存放流程图（至少 2 个节点和至少 1 条流向连线）；普通文档请写入 Wiki，或改用「导入 Flow Atlas 图谱」。"
          setJsonErr(msg)
          throw new Error(msg)
        }
      }
      const cleanAliases = aliases.split(/[,，]+/).map((s) => s.trim()).filter(Boolean)
      const cleanTags = tags.split(/[,，]+/).map((s) => s.trim()).filter(Boolean)
      const resolvedParent = isMirrorAtlasCategory(category)
        ? parentFlowId === "__none__"
          ? null
          : parentFlowId
        : null

      if (mode === "edit" && editingItem) {
        return updateMirrorItem(editingItem.id, {
          slug: slug.trim() || editingItem.slug,
          title: title.trim(),
          subtitle: subtitle.trim(),
          folder_path: folderPath.trim(),
          plain: plain.trim(),
          aliases: cleanAliases,
          source_ref: sourceRef.trim(),
          status,
          verified_at: verifiedAt.trim(),
          tags: cleanTags,
          parent_flow_id: resolvedParent,
          payload: parsedPayload,
          markdown_body: markdownBody,
          expected_version: editingItem.version,
        })
      }

      const finalSlug = slug.trim() || slugifyForMirror(title.trim())
      return createMirrorItem({
        category,
        folder_path: folderPath.trim(),
        slug: finalSlug,
        title: title.trim(),
        subtitle: subtitle.trim(),
        plain: plain.trim(),
        aliases: cleanAliases,
        source_ref: sourceRef.trim(),
        status,
        verified_at: verifiedAt.trim(),
        tags: cleanTags,
        parent_flow_id: resolvedParent,
        payload: parsedPayload,
        markdown_body: markdownBody,
      })
    },
    onSuccess: (saved) => {
      notify.success(mode === "edit" ? "已保存更改" : "已创建蓝图条目")
      onOpenChange(false)
      onSaved(saved)
    },
    onError: (err: Error) => notify.error(err, "保存失败"),
  })

  const parentPool = category === "architecture" ? allArchitectures : allFlows
  const availableParentAtlases = parentPool.filter((f) => f.id !== editingItem?.id)
  const isCanvas = isMirrorCanvasCategory(category)
  const isRegistry = !isMirrorAtlasCategory(category) && !isCanvas
  const showFolderSelector = isRegistry || isCanvas
  const categoryFolders = React.useMemo(
    () => allFolders.filter((f) => f.category === category),
    [allFolders, category],
  )
  const requireFolder = isRegistry && enforceFolders && mode === "create"
  const folderMissingError = requireFolder && !folderPath.trim()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="fa-dialog-medium max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{mode === "edit" ? `编辑：${editingItem?.title}` : "新建蓝图条目"}</DialogTitle>
          <DialogDescription>
            蓝图聚焦自由画布（独立模块实体、引用/嵌套、业务逻辑探索）、现行态图谱（架构/流程）与 5 类强结构化字典（实体/枚举/配置/数据/接口）。
          </DialogDescription>
        </DialogHeader>

        <Stack gap="md">
          {mode === "create" && isCanvas ? (
            <div className="fa-warn-box flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs leading-relaxed">
                「画布」中每个模块都是独立持久实体，既可承载自身业务逻辑，又可拥有子画布；创建后可在任意画布间自由引用、原位嵌套或递归下钻。留空项目分组即可作为顶层跨项目全景入口。
              </div>
              {onSwitchToCanvasImport ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    onOpenChange(false)
                    onSwitchToCanvasImport()
                  }}
                >
                  <UploadIcon className="size-3.5" />
                  <span>批量导入画布 JSON</span>
                </Button>
              ) : null}
            </div>
          ) : null}
          {mode === "create" && isMirrorAtlasCategory(category) ? (
            <div className="fa-warn-box flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs leading-relaxed">
                {category === "architecture"
                  ? "「架构」仅存放展示多组件拓扑、分层或边界关系的架构图（至少 2 个组件节点，禁止空画布或单服务卡片）。文字型架构说明、设计方案或单服务介绍请写进 Wiki 并通过关联链接绑定。"
                  : "「流程」仅存放包含节点与流向连线的端到端业务/数据流程图（至少 2 个节点 + 1 条连线）。建议先用 flow-atlas 布局校验后再导入。"}
              </div>
              {onSwitchToImport ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    onOpenChange(false)
                    onSwitchToImport(category)
                  }}
                >
                  <UploadIcon className="size-3.5" />
                  <span>改用导入 Flow Atlas 图谱</span>
                </Button>
              ) : null}
            </div>
          ) : null}
          <div className="mirror-form-grid">
            <Stack gap="xs">
              <Label htmlFor="mirror-item-cat">所属维度</Label>
              <Select
                value={category}
                disabled={mode === "edit"}
                onValueChange={(v) => {
                  const nextCat = v as MirrorCategory
                  setCategory(nextCat)
                  if (mode === "create") {
                    setPayloadJson(JSON.stringify(defaultPayloadForCategory(nextCat, title), null, 2))
                    setParentFlowId("__none__")
                  }
                }}
              >
                <SelectTrigger id="mirror-item-cat" aria-label="所属维度">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MIRROR_CATEGORY_LIST.map((c) => (
                    <SelectItem key={c.key} value={c.key}>
                      {c.label}（{c.enLabel}）
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Stack>

            <Stack gap="xs">
              <Label htmlFor="mirror-item-status">核实状态</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as MirrorItemStatus)}>
                <SelectTrigger id="mirror-item-status" aria-label="核实状态">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="draft">草稿（draft）</SelectItem>
                  <SelectItem value="verified">已核实（verified）</SelectItem>
                  <SelectItem value="deprecated">已废弃（deprecated）</SelectItem>
                </SelectContent>
              </Select>
            </Stack>

            <Stack gap="xs">
              <Label htmlFor="mirror-item-title">名称 / 标题（必填）</Label>
              <Input
                id="mirror-item-title"
                value={title}
                onChange={(e) => {
                  const next = e.target.value
                  setTitle(next)
                  if (mode === "create" && !slug) {
                    setSlug(slugifyForMirror(next))
                  }
                }}
                placeholder="例如：OrderDraft / OrderStatus / 支付路由配置"
              />
            </Stack>

            <Stack gap="xs">
              <Label htmlFor="mirror-item-slug">Slug 标识（唯一）</Label>
              <Input
                id="mirror-item-slug"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="order-draft"
              />
            </Stack>

            <Stack gap="xs">
              <Label htmlFor="mirror-item-sub">副标题 / 中文简称</Label>
              <Input
                id="mirror-item-sub"
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder="例如：待支付订单对象"
              />
            </Stack>

            <Stack gap="xs">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="mirror-item-folder">
                  {isCanvas
                    ? "所属项目分组（可选，留空为顶层入口）"
                    : isRegistry
                      ? requireFolder
                        ? "所属子目录（必填）"
                        : "所属子目录"
                      : "子目录路径（可选，图谱按父子层级展示）"}
                </Label>
                {showFolderSelector && onRequestCreateFolder ? (
                  <button
                    type="button"
                    className="text-xs text-primary hover:underline"
                    onClick={() => onRequestCreateFolder(category)}
                  >
                    {isCanvas ? "+ 新建分组" : "+ 新建目录"}
                  </button>
                ) : null}
              </div>
              {showFolderSelector && (categoryFolders.length > 0 || isCanvas) ? (
                <Select
                  value={folderPath.trim() || "__root__"}
                  onValueChange={(v) => setFolderPath(v === "__root__" ? "" : v)}
                >
                  <SelectTrigger id="mirror-item-folder" aria-label={isCanvas ? "所属项目分组" : "所属子目录"}>
                    <SelectValue placeholder={isCanvas ? "选择项目分组或留空…" : "选择已注册目录…"} />
                  </SelectTrigger>
                  <SelectContent>
                    {isCanvas ? (
                      <SelectItem value="__root__">顶层入口（不限项目分组）</SelectItem>
                    ) : !enforceFolders || (mode === "edit" && !editingItem?.folder_path) ? (
                      <SelectItem value="__root__">
                        {enforceFolders ? "未归类（根目录，建议尽快归类）" : "无（直挂维度根下）"}
                      </SelectItem>
                    ) : null}
                    {categoryFolders.map((f) => (
                      <SelectItem key={f.id} value={f.path}>
                        {f.display_name ? `${f.display_name}（${f.path}）` : f.path}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id="mirror-item-folder"
                  value={folderPath}
                  onChange={(e) => setFolderPath(e.target.value)}
                  placeholder={
                    isRegistry && enforceFolders
                      ? "当前维度暂无目录，请先点击右上角「+ 新建目录」"
                      : "例如：trade/payment（留空直挂维度根下）"
                  }
                />
              )}
            </Stack>

            <Stack gap="xs">
              <Label htmlFor="mirror-item-source">物理出处（代码路径 / 表名 / 配置中心）</Label>
              <Input
                id="mirror-item-source"
                value={sourceRef}
                onChange={(e) => setSourceRef(e.target.value)}
                placeholder="例如：order-service/model/order.go"
              />
            </Stack>

            <Stack gap="xs">
              <Label htmlFor="mirror-item-verified">核实日期</Label>
              <Input
                id="mirror-item-verified"
                value={verifiedAt}
                onChange={(e) => setVerifiedAt(e.target.value)}
                placeholder="YYYY-MM-DD"
              />
            </Stack>

            <Stack gap="xs">
              <Label htmlFor="mirror-item-aliases">代码 / 表别名（逗号分隔）</Label>
              <Input
                id="mirror-item-aliases"
                value={aliases}
                onChange={(e) => setAliases(e.target.value)}
                placeholder="order_draft, t_order"
              />
            </Stack>

            <Stack gap="xs">
              <Label htmlFor="mirror-item-tags">标签（逗号分隔）</Label>
              <Input
                id="mirror-item-tags"
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="trade, core"
              />
            </Stack>
          </div>

          {isMirrorAtlasCategory(category) ? (
            <Stack gap="xs">
              <Label htmlFor="mirror-item-parent-flow">
                {category === "architecture"
                  ? "上级父架构（构建整体架构 → 局部架构层级树）"
                  : "上级父流程（构建 L0 → L1 → L2 层级树）"}
              </Label>
              <Select value={parentFlowId} onValueChange={setParentFlowId}>
                <SelectTrigger id="mirror-item-parent-flow" aria-label="上级父图谱">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">
                    {category === "architecture" ? "无（顶层整体架构）" : "无（顶层 L0 流程）"}
                  </SelectItem>
                  {availableParentAtlases.map((f) => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.title}（{f.slug}）
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Stack>
          ) : null}

          <Stack gap="xs">
            <Label htmlFor="mirror-item-plain">大白话说明（推荐 1–3 句人话讲清是什么、归谁控、易混点）</Label>
            <Textarea
              id="mirror-item-plain"
              rows={2}
              value={plain}
              onChange={(e) => setPlain(e.target.value)}
              placeholder="用一句话说明该对象在系统里的真实作用…"
            />
          </Stack>

          <Stack gap="xs">
            <Label htmlFor="mirror-item-payload">结构化 Payload（JSON，按维度强校验）</Label>
            {jsonErr ? <div className="fa-bad-box">{jsonErr}</div> : null}
            <Textarea
              id="mirror-item-payload"
              rows={10}
              className="font-mono text-xs"
              value={payloadJson}
              onChange={(e) => setPayloadJson(e.target.value)}
            />
          </Stack>

          <Stack gap="xs">
            <Label htmlFor="mirror-item-md">补充说明（Markdown）</Label>
            <Textarea
              id="mirror-item-md"
              rows={4}
              value={markdownBody}
              onChange={(e) => setMarkdownBody(e.target.value)}
              placeholder="可选：演进历史、注意事项、排查口诀…"
            />
          </Stack>
        </Stack>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            disabled={!title.trim() || folderMissingError || saveMut.isPending}
            onClick={() => saveMut.mutate()}
          >
            {saveMut.isPending ? "保存中…" : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function MirrorFolderDialog({
  open,
  onOpenChange,
  initialCategory,
  enforceFolders = false,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialCategory: MirrorCategory
  enforceFolders?: boolean
  onCreated: () => void
}) {
  const [selectedCategory, setSelectedCategory] = React.useState<MirrorCategory | null>(null)
  const category = selectedCategory ?? initialCategory
  const [path, setPath] = React.useState("")
  const [displayName, setDisplayName] = React.useState("")
  const [description, setDescription] = React.useState("")

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setSelectedCategory(null)
    }
    onOpenChange(nextOpen)
  }

  const createMut = useMutation({
    mutationFn: () =>
      createMirrorFolder({
        category,
        path: path.trim(),
        display_name: displayName.trim(),
        description: description.trim(),
        exist_ok: false,
      }),
    onSuccess: () => {
      notify.success("已创建子目录")
      setPath("")
      setDisplayName("")
      setDescription("")
      handleOpenChange(false)
      onCreated()
    },
    onError: (err: Error) => notify.error(err, "创建目录失败"),
  })

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>新建分组 / 子目录</DialogTitle>
          <DialogDescription>在 8 个固定一级维度下建立多级项目分组或子目录（如在「画布」下按项目/业务域分组）。</DialogDescription>
        </DialogHeader>
        <Stack gap="md">
          <Stack gap="xs">
            <Label htmlFor="mf-cat">所属固定维度</Label>
            <Select value={category} onValueChange={(v) => setSelectedCategory(v as MirrorCategory)}>
              <SelectTrigger id="mf-cat">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MIRROR_CATEGORY_LIST.map((c) => (
                  <SelectItem key={c.key} value={c.key}>
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Stack>
          <Stack gap="xs">
            <Label htmlFor="mf-path">目录路径（必填，如 trade 或 trade/payment）</Label>
            <Input id="mf-path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="trade/payment" />
          </Stack>
          <Stack gap="xs">
            <Label htmlFor="mf-name">{enforceFolders ? "中文显示名（必填）" : "中文显示名（可选）"}</Label>
            <Input id="mf-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="交易与支付" />
          </Stack>
          <Stack gap="xs">
            <Label htmlFor="mf-desc">目录说明（建议填写收什么 / 不收什么）</Label>
            <Input id="mf-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="收什么 / 不收什么" />
          </Stack>
        </Stack>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            disabled={!path.trim() || (enforceFolders && !displayName.trim()) || createMut.isPending}
            onClick={() => createMut.mutate()}
          >
            {createMut.isPending ? "创建中…" : "创建"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function MirrorImportFlowDialog({
  open,
  onOpenChange,
  initialTargetCategory = "flows",
  allFolders = [],
  enforceFolders = false,
  allArchitectures,
  allFlows,
  onImported,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTargetCategory?: "flows" | "architecture"
  allFolders?: MirrorFolder[]
  enforceFolders?: boolean
  allArchitectures: MirrorItemSummary[]
  allFlows: MirrorItemSummary[]
  onImported: (flowItemId: string) => void
}) {
  const [selectedCategory, setSelectedCategory] = React.useState<"flows" | "architecture" | null>(null)
  const targetCategory = selectedCategory ?? initialTargetCategory
  const [rawJson, setRawJson] = React.useState("")
  const [slug, setSlug] = React.useState("")
  const [folderPath, setFolderPath] = React.useState("")
  const [parentFlowId, setParentFlowId] = React.useState("__none__")
  const [strategy, setStrategy] = React.useState<"reuse" | "update" | "skip">("reuse")
  const [preview, setPreview] = React.useState<FlowImportResponse | null>(null)
  const [parseErr, setParseErr] = React.useState<string | null>(null)

  const registryFolderOptions = React.useMemo(() => {
    const byPath = new Map<string, { path: string; display_name: string }>()
    for (const f of allFolders) {
      if (isMirrorAtlasCategory(f.category) || isMirrorCanvasCategory(f.category)) continue
      const existing = byPath.get(f.path)
      if (!existing) {
        byPath.set(f.path, { path: f.path, display_name: f.display_name })
      } else if (!existing.display_name && f.display_name) {
        existing.display_name = f.display_name
      }
    }
    return [...byPath.values()]
  }, [allFolders])

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setSelectedCategory(null)
      setParentFlowId("__none__")
    }
    onOpenChange(nextOpen)
  }

  const parentCandidates = targetCategory === "architecture" ? allArchitectures : allFlows

  const runImport = useMutation({
    mutationFn: async (dryRun: boolean) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(rawJson)
        setParseErr(null)
      } catch (err) {
        const msg = err instanceof Error ? err.message : "JSON 解析失败"
        setParseErr(msg)
        throw new Error(msg)
      }
      return importMirrorFlowSpec({
        spec: parsed,
        target_category: targetCategory,
        ...(slug.trim() ? { slug: slug.trim() } : {}),
        folder_path: folderPath.trim(),
        parent_flow_id: parentFlowId === "__none__" ? null : parentFlowId,
        extract_assets: true,
        conflict_strategy: strategy,
        dry_run: dryRun,
      })
    },
    onSuccess: (res) => {
      setPreview(res)
      if (!res.dry_run && res.flow_item) {
        const label = targetCategory === "architecture" ? "架构图谱" : "流程图谱"
        notify.success(`已导入${label}「${res.flow_item.title}」（新建 ${res.summary.created} / 复用 ${res.summary.reused}）`)
        handleOpenChange(false)
        onImported(res.flow_item.id)
      }
    },
    onError: (err: Error) => notify.error(err, "导入失败"),
  })

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const text = await file.text()
    setRawJson(text)
    setPreview(null)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="fa-dialog-medium max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>导入 Flow Atlas Spec（flow-spec.json）</DialogTitle>
          <DialogDescription>
            选择「架构」前请确认内容本身是系统/子域组件拓扑架构图；端到端步骤执行链请选「流程」；文字型架构说明、ADR 或单服务文档请写入 Wiki。
          </DialogDescription>
        </DialogHeader>
        <Stack gap="md">
          <div className="mirror-form-grid">
            <Stack gap="xs">
              <Label htmlFor="imp-target-cat">导入目标维度</Label>
              <Select
                value={targetCategory}
                onValueChange={(v) => {
                  setSelectedCategory(v as "flows" | "architecture")
                  setParentFlowId("__none__")
                }}
              >
                <SelectTrigger id="imp-target-cat" aria-label="导入目标维度">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="architecture">架构（Architecture Flow Atlas）</SelectItem>
                  <SelectItem value="flows">流程（Flows Flow Atlas）</SelectItem>
                </SelectContent>
              </Select>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="imp-slug">图谱 Slug（可选，留空按标题生成）</Label>
              <Input id="imp-slug" value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="system-overall-arch / order-payment-e2e" />
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="imp-folder">
                {enforceFolders ? "拆解资产默认目录（必填）" : "拆解资产默认目录（可选）"}
              </Label>
              {registryFolderOptions.length > 0 ? (
                <Select
                  value={folderPath.trim() || "__none__"}
                  onValueChange={(v) => setFolderPath(v === "__none__" ? "" : v)}
                >
                  <SelectTrigger id="imp-folder" aria-label="拆解资产默认目录">
                    <SelectValue placeholder="选择已注册子目录…" />
                  </SelectTrigger>
                  <SelectContent>
                    {!enforceFolders ? <SelectItem value="__none__">无（直挂维度根下）</SelectItem> : null}
                    {registryFolderOptions.map((f) => (
                      <SelectItem key={f.path} value={f.path}>
                        {f.display_name ? `${f.display_name}（${f.path}）` : f.path}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id="imp-folder"
                  value={folderPath}
                  onChange={(e) => setFolderPath(e.target.value)}
                  placeholder={enforceFolders ? "请先在对应字典维度创建子目录" : "trade"}
                />
              )}
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="imp-parent">
                {targetCategory === "architecture" ? "上级父架构（可选）" : "上级父流程（可选）"}
              </Label>
              <Select value={parentFlowId} onValueChange={setParentFlowId}>
                <SelectTrigger id="imp-parent">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">
                    {targetCategory === "architecture" ? "无（顶层整体架构）" : "无（顶层 L0 流程）"}
                  </SelectItem>
                  {parentCandidates.map((f) => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="imp-strategy">同名资产冲突策略</Label>
              <Select value={strategy} onValueChange={(v) => setStrategy(v as "reuse" | "update" | "skip")}>
                <SelectTrigger id="imp-strategy">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="reuse">复用已有资产（推荐）</SelectItem>
                  <SelectItem value="update">用导入内容覆盖更新</SelectItem>
                  <SelectItem value="skip">跳过冲突项</SelectItem>
                </SelectContent>
              </Select>
            </Stack>
          </div>

          <Inline gap="xs">
            <Label htmlFor="imp-file" className="text-xs text-muted-foreground">
              从本地选择 .json 文件：
            </Label>
            <Input id="imp-file" type="file" accept=".json,application/json" onChange={(e) => void handleFile(e)} />
          </Inline>

          <Stack gap="xs">
            <Label htmlFor="imp-json">flow-spec.json 正文</Label>
            {parseErr ? <div className="fa-bad-box">{parseErr}</div> : null}
            <Textarea
              id="imp-json"
              rows={12}
              className="font-mono text-xs"
              value={rawJson}
              onChange={(e) => setRawJson(e.target.value)}
              placeholder='{"meta":{"title":"..."},"lanes":[...],"nodes":[...],"edges":[...],"concepts":[...]}'
            />
          </Stack>

          {preview ? (
            <div className={preview.validation.valid ? "fa-ok-box" : "fa-bad-box"}>
              <div className="text-xs font-semibold">
                {preview.dry_run ? "预演结果：" : "导入完成："}
                新建 {preview.summary.created} · 复用 {preview.summary.reused} · 更新 {preview.summary.updated} · 跳过{" "}
                {preview.summary.skipped}
              </div>
              {preview.validation.errors.map((e, i) => (
                <div key={`err-${i}`}>[{e.code}] {e.message}</div>
              ))}
              {preview.validation.warnings.map((w, i) => (
                <div key={`warn-${i}`} className="text-amber-700 dark:text-amber-300">
                  [WARN:{w.code}] {w.message}
                </div>
              ))}
              {preview.actions.length > 0 ? (
                <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                  {preview.actions.slice(0, 12).map((act, i) => (
                    <div key={`act-${i}`}>
                      [{act.action}] {act.category}
                      {act.folder_path ? `/${act.folder_path}` : ""} / {act.slug}
                    </div>
                  ))}
                  {preview.actions.length > 12 ? <div>… 其余 {preview.actions.length - 12} 项</div> : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </Stack>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!rawJson.trim() || runImport.isPending}
            onClick={() => runImport.mutate(true)}
          >
            预演（Dry Run）
          </Button>
          <Button
            type="button"
            disabled={!rawJson.trim() || runImport.isPending}
            onClick={() => runImport.mutate(false)}
          >
            <UploadIcon />
            <span>{runImport.isPending ? "导入中…" : "确认导入"}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function MirrorLinkDialog({
  open,
  onOpenChange,
  sourceItemId,
  allItems,
  onLinked,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  sourceItemId: string
  allItems: MirrorItemSummary[]
  onLinked: () => void
}) {
  const [targetType, setTargetType] = React.useState<MirrorLinkTargetType>("mirror_item")
  const [targetId, setTargetId] = React.useState("")
  const [relation, setRelation] = React.useState("references")

  const linkMut = useMutation({
    mutationFn: () =>
      createMirrorLink(sourceItemId, {
        target_type: targetType,
        target_id: targetId.trim(),
        relation: relation.trim() || "references",
      }),
    onSuccess: () => {
      notify.success("已添加关联")
      setTargetId("")
      onOpenChange(false)
      onLinked()
    },
    onError: (err: Error) => notify.error(err, "添加关联失败"),
  })

  const peerCandidates = allItems.filter((i) => i.id !== sourceItemId)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>添加关联</DialogTitle>
          <DialogDescription>将当前蓝图条目关联到其他蓝图资产、Wiki 排障/经验页或原始档案。</DialogDescription>
        </DialogHeader>
        <Stack gap="md">
          <Stack gap="xs">
            <Label htmlFor="ml-type">目标类型</Label>
            <Select
              value={targetType}
              onValueChange={(v) => {
                setTargetType(v as MirrorLinkTargetType)
                setTargetId("")
              }}
            >
              <SelectTrigger id="ml-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="mirror_item">蓝图资产 / 流程</SelectItem>
                <SelectItem value="wiki_document">Wiki 页面（如排障/ADR）</SelectItem>
                <SelectItem value="archive_file">原始档案文件</SelectItem>
              </SelectContent>
            </Select>
          </Stack>

          {targetType === "mirror_item" ? (
            <Stack gap="xs">
              <Label htmlFor="ml-peer">选择目标蓝图条目</Label>
              <Select value={targetId} onValueChange={setTargetId}>
                <SelectTrigger id="ml-peer">
                  <SelectValue placeholder="选择一个条目…" />
                </SelectTrigger>
                <SelectContent>
                  {peerCandidates.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      [{getMirrorCategoryUi(item.category).label}] {item.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Stack>
          ) : (
            <Stack gap="xs">
              <Label htmlFor="ml-id">目标 ID</Label>
              <Input
                id="ml-id"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                placeholder="输入 Wiki 文档 ID 或档案文件 ID"
              />
            </Stack>
          )}

          <Stack gap="xs">
            <Label htmlFor="ml-rel">关系标签</Label>
            <Input
              id="ml-rel"
              value={relation}
              onChange={(e) => setRelation(e.target.value)}
              placeholder="references / related_wiki / uses_config"
            />
          </Stack>
        </Stack>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" disabled={!targetId.trim() || linkMut.isPending} onClick={() => linkMut.mutate()}>
            {linkMut.isPending ? "保存中…" : "添加"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function MirrorImportCanvasDialog({
  open,
  onOpenChange,
  allFolders = [],
  onImported,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  allFolders?: MirrorFolder[]
  onImported: (firstItemId?: string) => void
}) {
  const [rawJson, setRawJson] = React.useState("")
  const [folderPath, setFolderPath] = React.useState("")
  const [strategy, setStrategy] = React.useState<"update" | "reuse" | "skip">("update")
  const [autoLayout, setAutoLayout] = React.useState(true)
  const [preview, setPreview] = React.useState<CanvasImportResponse | null>(null)
  const [parseErr, setParseErr] = React.useState<string | null>(null)

  const canvasFolders = React.useMemo(
    () => allFolders.filter((f) => f.category === "canvas"),
    [allFolders],
  )

  const runImport = useMutation({
    mutationFn: async (dryRun: boolean) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(rawJson)
        setParseErr(null)
      } catch (err) {
        const msg = err instanceof Error ? err.message : "JSON 解析失败"
        setParseErr(msg)
        throw new Error(msg)
      }
      const modules = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { modules?: unknown[] }).modules)
          ? (parsed as { modules: unknown[] }).modules
          : null
      if (!modules || modules.length === 0) {
        const msg = 'JSON 必须是 {"modules":[...]} 对象或非空模块数组'
        setParseErr(msg)
        throw new Error(msg)
      }
      return importMirrorCanvas({
        modules: modules as Parameters<typeof importMirrorCanvas>[0]["modules"],
        ...(folderPath.trim() ? { folder_path: folderPath.trim() } : {}),
        conflict_strategy: strategy,
        auto_layout: autoLayout,
        dry_run: dryRun,
      })
    },
    onSuccess: (res) => {
      setPreview(res)
      if (!res.dry_run) {
        notify.success(
          `已导入画布模块（新建 ${res.summary.created} / 更新 ${res.summary.updated} / 复用 ${res.summary.reused}）`,
        )
        onOpenChange(false)
        onImported(res.items[0]?.id)
      }
    },
    onError: (err: Error) => notify.error(err, "导入自由画布失败"),
  })

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const text = await file.text()
    setRawJson(text)
    setPreview(null)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="fa-dialog-medium max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>批量导入自由画布模块（Canvas JSON）</DialogTitle>
          <DialogDescription>
            支持一次导入多个可互相引用、原位嵌套的独立模块（1–100 个），自动按 targetSlug 绑定目标并防循环嵌套。
          </DialogDescription>
        </DialogHeader>
        <Stack gap="md">
          <div className="mirror-form-grid">
            <Stack gap="xs">
              <Label htmlFor="imp-canvas-folder">默认项目分组（可选）</Label>
              <Select
                value={folderPath.trim() || "__root__"}
                onValueChange={(v) => setFolderPath(v === "__root__" ? "" : v)}
              >
                <SelectTrigger id="imp-canvas-folder" aria-label="默认项目分组">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__root__">顶层入口（不限项目分组）</SelectItem>
                  {canvasFolders.map((f) => (
                    <SelectItem key={f.id} value={f.path}>
                      {f.display_name ? `${f.display_name}（${f.path}）` : f.path}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="imp-canvas-strategy">同名模块冲突策略</Label>
              <Select value={strategy} onValueChange={(v) => setStrategy(v as "update" | "reuse" | "skip")}>
                <SelectTrigger id="imp-canvas-strategy">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="update">覆盖更新已有模块（推荐）</SelectItem>
                  <SelectItem value="reuse">保留已有模块并复用</SelectItem>
                  <SelectItem value="skip">跳过同名冲突项</SelectItem>
                </SelectContent>
              </Select>
            </Stack>
          </div>

          <label className="inline-flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={autoLayout}
              onChange={(e) => setAutoLayout(e.target.checked)}
            />
            <span>自动补齐缺失的节点与分组坐标（推荐）</span>
          </label>

          <Inline gap="xs">
            <Label htmlFor="imp-canvas-file" className="text-xs text-muted-foreground">
              从本地选择 .json 文件：
            </Label>
            <Input
              id="imp-canvas-file"
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleFile(e)}
            />
          </Inline>

          <Stack gap="xs">
            <Label htmlFor="imp-canvas-json">画布模块 JSON（{"{\"modules\":[...]}"}）</Label>
            {parseErr ? <div className="fa-bad-box">{parseErr}</div> : null}
            <Textarea
              id="imp-canvas-json"
              rows={12}
              className="font-mono text-xs"
              value={rawJson}
              onChange={(e) => setRawJson(e.target.value)}
              placeholder='{"modules":[{"slug":"order-entry","title":"下单全景","payload":{"moduleKind":"project","logic":{"summary":"..."},"canvas":{"nodes":[],"edges":[]}}}]}'
            />
          </Stack>

          {preview ? (
            <div className={preview.valid ? "fa-ok-box" : "fa-bad-box"}>
              <div className="text-xs font-semibold">
                {preview.dry_run ? "预演结果：" : "导入完成："}
                新建 {preview.summary.created} · 更新 {preview.summary.updated} · 复用 {preview.summary.reused} · 跳过{" "}
                {preview.summary.skipped}
              </div>
              {preview.errors.map((e, i) => (
                <div key={`err-${i}`}>
                  [{e.code}] {e.message}
                </div>
              ))}
              {preview.items.length > 0 ? (
                <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                  {preview.items.slice(0, 12).map((act, i) => (
                    <div key={`act-${i}`}>
                      [{act.action}] {act.folder_path ? `${act.folder_path}/` : ""}
                      {act.slug} — {act.title}
                      {act.validation.warnings.length > 0
                        ? `（${act.validation.warnings.length} 警告）`
                        : ""}
                    </div>
                  ))}
                  {preview.items.length > 12 ? <div>… 其余 {preview.items.length - 12} 项</div> : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </Stack>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!rawJson.trim() || runImport.isPending}
            onClick={() => runImport.mutate(true)}
          >
            预演（Dry Run）
          </Button>
          <Button
            type="button"
            disabled={!rawJson.trim() || runImport.isPending}
            onClick={() => runImport.mutate(false)}
          >
            <UploadIcon />
            <span>{runImport.isPending ? "导入中…" : "确认导入"}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
