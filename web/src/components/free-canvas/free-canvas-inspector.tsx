import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CornerDownRightIcon,
  ExpandIcon,
  GitBranchIcon,
  LayersIcon,
  Loader2Icon,
  Maximize2Icon,
  Minimize2Icon,
  PencilIcon,
  PlusIcon,
  StickyNoteIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"
import { Inline, ScrollRegion, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { getMirrorCategoryUi } from "@/pages/mirror-meta"
import type {
  CanvasBusinessRule,
  CanvasEdge,
  CanvasEdgeKind,
  CanvasGroup,
  CanvasHydratedModule,
  CanvasHydratedResult,
  CanvasModuleKind,
  CanvasModuleLogic,
  CanvasModulePayload,
  CanvasNode,
  CanvasNodeVariant,
  CanvasPortSide,
  CanvasTone,
  CanvasUsedByEntry,
  FlowStep,
  MirrorCategory,
  MirrorItemResolved,
} from "@/types"
import {
  CANVAS_TONE_OPTIONS,
  EDGE_KIND_META,
  MODULE_KIND_META,
  NODE_VARIANT_OPTIONS,
  type CanvasLineageDirection,
} from "./free-canvas-geometry"
import type { ProjectedNoteItem } from "./free-canvas-projection"

export type FreeCanvasSelection =
  | { kind: "root" }
  | { kind: "node"; id: string }
  | { kind: "inline_node"; projId: string; ownerModuleId: string; node: CanvasNode }
  | { kind: "inline_edge"; edgeId: string; ownerModuleId: string; edge: CanvasEdge }
  | { kind: "nested_module"; parentNodeId: string; moduleId: string }
  | { kind: "edge"; id: string }
  | { kind: "group"; id: string }

export interface FreeCanvasQuickCardProps {
  rootItem: MirrorItemResolved
  draftPayload: CanvasModulePayload
  hydrated?: CanvasHydratedResult | undefined
  selection: FreeCanvasSelection
  editable: boolean
  activeLineageDir?: CanvasLineageDirection | null
  expandedSubcanvasIds?: ReadonlySet<string>
  loadingSubcanvasIds?: ReadonlySet<string>
  blockExpandedMap?: Readonly<Record<string, boolean>>
  selectedBranchToggle?: {
    projId: string
    branchCount: number
    collapsed: boolean
    hiddenCount: number
  } | null
  selectedAttachedNotes?: {
    ownerTitle: string
    notes: readonly ProjectedNoteItem[]
  } | null
  onClose: () => void
  onOpenDetail: () => void
  onToggleSubcanvas?: (projId: string, targetModuleId: string) => void
  onToggleBlockFold?: (projId: string, currentlyExpanded: boolean) => void
  onToggleBranchFold?: (projId: string) => void
  onOpenNotes?: (ownerTitle: string, notes: readonly ProjectedNoteItem[]) => void
  onDrillDownModule: (targetModuleId: string, intermediateModuleId?: string) => void
  onOpenMirrorItem: (itemId: string, focusNodeId?: string) => void
  onOpenWikiDoc: (docId: string) => void
  onToggleLineage: (nodeId: string, dir: CanvasLineageDirection) => void
}

export interface FreeCanvasDetailDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  rootItem: MirrorItemResolved
  draftPayload: CanvasModulePayload
  hydrated?: CanvasHydratedResult | undefined
  selection: FreeCanvasSelection
  editable: boolean
  activeLineageDir?: CanvasLineageDirection | null
  expandedSubcanvasIds?: ReadonlySet<string>
  onSelectRoot: () => void
  onToggleSubcanvas?: (projId: string, targetModuleId: string) => void
  onDrillDownModule: (targetModuleId: string, intermediateModuleId?: string) => void
  onOpenMirrorItem: (itemId: string, focusNodeId?: string) => void
  onOpenWikiDoc: (docId: string) => void
  onToggleLineage: (nodeId: string, dir: CanvasLineageDirection) => void
  onUpdateRootMeta: (patch: Partial<Pick<CanvasModulePayload, "moduleKind" | "tone" | "owner">>) => void
  onUpdateRootLogic: (nextLogic: CanvasModuleLogic) => void
  onUpdateNode: (nodeId: string, patch: Partial<CanvasNode>, clearKeys?: ReadonlyArray<keyof CanvasNode>) => void
  onToggleNodeDisplayMode: (nodeId: string) => void
  onDeleteNode: (nodeId: string) => void
  onUpdateEdge: (edgeId: string, patch: Partial<CanvasEdge>) => void
  onDeleteEdge: (edgeId: string) => void
  onUpdateGroup: (groupId: string, patch: Partial<CanvasGroup>) => void
  onDeleteGroup: (groupId: string) => void
}

function renderFlowStep(step: FlowStep, idx: number) {
  if (typeof step === "string") {
    return (
      <div key={idx} className="fc-step-row">
        <span className="break-words">{step}</span>
      </div>
    )
  }
  const indent = Math.min(3, Math.max(0, step.depth ?? 0)) * 12
  return (
    <div key={idx} className="fc-step-row" style={indent > 0 ? { marginLeft: indent } : undefined}>
      <div className="flex flex-wrap items-center gap-1.5">
        {step.tag ? (
          <Badge variant="secondary" className="text-[10px]">
            {step.tag}
          </Badge>
        ) : null}
        <span className="break-words">{step.text}</span>
      </div>
      {step.uses && step.uses.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {step.uses.map((u, uIdx) => (
            <Badge key={uIdx} variant="outline" className="font-mono text-[10px]">
              {u.kind}: {u.ref}
              {u.op ? ` (${u.op})` : ""}
            </Badge>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function ModuleLogicReadonlyView({
  title,
  plain,
  payload,
  usedBy,
  onOpenMirrorItem,
}: {
  title: string
  plain?: string | undefined
  payload: CanvasModulePayload
  usedBy?: CanvasUsedByEntry[] | undefined
  onOpenMirrorItem: (itemId: string, focusNodeId?: string) => void
}) {
  const logic = payload.logic
  const kindMeta = MODULE_KIND_META[payload.moduleKind ?? "capability"]
  const rules = logic?.rules ?? []
  const steps = logic?.steps ?? []
  const triggers = logic?.triggers ?? []
  const notes = logic?.notes ?? []
  const metrics = payload.metrics ? Object.entries(payload.metrics) : []

  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Inline gap="xs">
          <Badge variant="secondary">{kindMeta.label}</Badge>
          {payload.owner ? <Badge variant="outline">负责：{payload.owner}</Badge> : null}
        </Inline>
        <div className="break-words text-sm font-semibold">{title}</div>
        {plain ? <p className="break-words text-xs leading-relaxed text-muted-foreground">{plain}</p> : null}
        {metrics.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {metrics.map(([k, v]) => (
              <Badge key={k} variant="outline" className="font-mono text-[11px]">
                {k}: {v}
              </Badge>
            ))}
          </div>
        ) : null}
      </Stack>

      {logic?.summary ? (
        <Stack gap="xs">
          <span className="text-xs font-semibold text-muted-foreground">核心业务逻辑</span>
          <p className="break-words text-xs leading-relaxed">{logic.summary}</p>
        </Stack>
      ) : null}

      {triggers.length > 0 || logic?.inputs || logic?.outputs ? (
        <Stack gap="xs">
          <span className="text-xs font-semibold text-muted-foreground">触发与输入输出</span>
          {triggers.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {triggers.map((t, idx) => (
                <span key={idx} className="fc-trigger-chip">
                  触发：{t}
                </span>
              ))}
            </div>
          ) : null}
          {logic?.inputs ? (
            <div className="break-words text-xs">
              <span className="font-medium text-muted-foreground">输入：</span>
              <span>{logic.inputs}</span>
            </div>
          ) : null}
          {logic?.outputs ? (
            <div className="break-words text-xs">
              <span className="font-medium text-muted-foreground">输出：</span>
              <span>{logic.outputs}</span>
            </div>
          ) : null}
        </Stack>
      ) : null}

      {rules.length > 0 ? (
        <Stack gap="xs">
          <span className="text-xs font-semibold text-muted-foreground">业务规则清单（{rules.length}）</span>
          {rules.map((r) => (
            <div
              key={r.id}
              className={`fc-rule-card ${r.severity && r.severity !== "normal" ? `fc-rule-card--${r.severity}` : ""}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="break-words text-xs font-semibold">{r.title}</span>
                {r.tag ? <Badge variant="outline" className="text-[10px]">{r.tag}</Badge> : null}
              </div>
              {r.condition ? (
                <div className="break-words text-[11px] text-muted-foreground">
                  <span className="font-mono font-semibold">IF</span> {r.condition}
                </div>
              ) : null}
              {r.action ? <div className="break-words text-xs leading-relaxed">{r.action}</div> : null}
            </div>
          ))}
        </Stack>
      ) : null}

      {steps.length > 0 ? (
        <Stack gap="xs">
          <span className="text-xs font-semibold text-muted-foreground">执行步骤（{steps.length}）</span>
          {steps.map((s, idx) => renderFlowStep(s, idx))}
        </Stack>
      ) : null}

      {logic?.pseudocode?.trim() ? (
        <Stack gap="xs">
          <span className="text-xs font-semibold text-muted-foreground">中文伪代码</span>
          <pre className="fc-code-pre">{logic.pseudocode}</pre>
        </Stack>
      ) : null}

      {notes.length > 0 ? (
        <Stack gap="xs">
          <span className="text-xs font-semibold text-muted-foreground">约束与边界</span>
          <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
            {notes.map((n, idx) => (
              <li key={idx} className="break-words">
                {n}
              </li>
            ))}
          </ul>
        </Stack>
      ) : null}

      {usedBy && usedBy.length > 0 ? (
        <Stack gap="xs">
          <span className="text-xs font-semibold text-muted-foreground">被哪些画布引用 / 嵌套（{usedBy.length}）</span>
          {usedBy.map((u) => (
            <button
              key={u.link_id}
              type="button"
              className="fc-rule-card text-left hover:border-primary"
              onClick={() => onOpenMirrorItem(u.source_item_id, u.node_id)}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-medium">{u.source_title}</span>
                <Badge variant="outline" className="text-[10px]">
                  {u.relation === "nests_module" ? "嵌套" : "引用"}
                </Badge>
              </div>
              {u.role_label ? (
                <span className="text-[11px] text-muted-foreground">局部角色：{u.role_label}</span>
              ) : null}
            </button>
          ))}
        </Stack>
      ) : null}
    </Stack>
  )
}

/**
 * Compact bottom-right floating preview card shown on single click.
 * Displays concise summary + quick actions without obstructing the canvas;
 * clicking the card body or "查看详情" opens the full centered detail modal.
 */
export function FreeCanvasQuickCard({
  rootItem,
  draftPayload,
  hydrated,
  selection,
  editable,
  activeLineageDir,
  expandedSubcanvasIds,
  loadingSubcanvasIds,
  blockExpandedMap,
  selectedBranchToggle,
  selectedAttachedNotes,
  onClose,
  onOpenDetail,
  onToggleSubcanvas,
  onToggleBlockFold,
  onToggleBranchFold,
  onOpenNotes,
  onDrillDownModule,
  onOpenMirrorItem,
  onOpenWikiDoc,
  onToggleLineage,
}: FreeCanvasQuickCardProps) {
  const nodes = draftPayload.canvas?.nodes ?? []
  const edges = draftPayload.canvas?.edges ?? []
  const groups = draftPayload.canvas?.groups ?? []

  const selectedNode =
    selection.kind === "node"
      ? nodes.find((n) => n.id === selection.id)
      : selection.kind === "inline_node"
        ? selection.node
        : undefined
  const selectedProjId =
    selection.kind === "node"
      ? selection.id
      : selection.kind === "inline_node"
        ? selection.projId
        : null
  const isInlineSelected = selection.kind === "inline_node"
  const selectedEdge =
    selection.kind === "edge"
      ? edges.find((e) => e.id === selection.id)
      : selection.kind === "inline_edge"
        ? selection.edge
        : undefined
  const selectedGroup = selection.kind === "group" ? groups.find((g) => g.id === selection.id) : undefined
  const selectedNestedMod: CanvasHydratedModule | undefined =
    selection.kind === "nested_module" ? hydrated?.modules[selection.moduleId] : undefined

  let badge = "当前画布"
  let title = rootItem.title
  let summary = rootItem.plain || draftPayload.logic?.summary || ""
  const chips: string[] = []
  let drillTargetId: string | null = null
  let subcanvasToggle: { projId: string; moduleId: string; expanded: boolean; loading: boolean } | null = null
  let foldToggle: { projId: string; expanded: boolean } | null = null
  let openMirrorId: string | null = null
  let openWikiId: string | null = null
  let lineageNodeId: string | null = null

  if (selection.kind === "nested_module" && selectedNestedMod) {
    badge = `嵌套 · ${MODULE_KIND_META[selectedNestedMod.payload.moduleKind ?? "capability"].label}`
    title = selectedNestedMod.title
    summary = selectedNestedMod.plain || selectedNestedMod.payload.logic?.summary || ""
    if (selectedNestedMod.stats.childCount > 0) chips.push(`${selectedNestedMod.stats.childCount} 子模块`)
    if (selectedNestedMod.stats.ruleCount > 0) chips.push(`${selectedNestedMod.stats.ruleCount} 规则`)
    const firstRule = selectedNestedMod.payload.logic?.rules?.[0]
    if (firstRule) chips.push(firstRule.title)
    drillTargetId = selectedNestedMod.id
  } else if (selectedNode && selectedProjId) {
    if (!isInlineSelected) {
      lineageNodeId = selectedNode.id
    }
    const prefix = isInlineSelected ? "子画布 · " : ""
    if (selectedNode.nodeType === "module") {
      const mod = selectedNode.targetId ? hydrated?.modules[selectedNode.targetId] : undefined
      if (mod) {
        badge = `${prefix}${MODULE_KIND_META[mod.payload.moduleKind ?? "capability"].label}`
        title = mod.title
        summary = mod.plain || mod.payload.logic?.summary || selectedNode.roleLabel || ""
        if (selectedNode.roleLabel) chips.push(selectedNode.roleLabel)
        if (mod.stats.childCount > 0) chips.push(`${mod.stats.childCount} 子模块`)
        if (mod.stats.ruleCount > 0) chips.push(`${mod.stats.ruleCount} 规则`)
        const firstRule = mod.payload.logic?.rules?.[0]
        if (firstRule && chips.length < 3) chips.push(firstRule.title)
        drillTargetId = mod.id
        const hasChildCanvas =
          mod.stats.childCount > 0 || (mod.payload.canvas?.nodes?.length ?? 0) > 0 || selectedNode.displayMode === "nested"
        if (!editable && hasChildCanvas && onToggleSubcanvas) {
          subcanvasToggle = {
            projId: selectedProjId,
            moduleId: mod.id,
            expanded: Boolean(expandedSubcanvasIds?.has(selectedProjId)),
            loading: Boolean(loadingSubcanvasIds?.has(selectedProjId)),
          }
        } else if (!editable && !hasChildCanvas && selectedNode.variant !== "pill" && onToggleBlockFold) {
          const isExp =
            blockExpandedMap && Object.prototype.hasOwnProperty.call(blockExpandedMap, selectedProjId)
              ? Boolean(blockExpandedMap[selectedProjId])
              : selectedNode.defaultCollapsed === false
          foldToggle = { projId: selectedProjId, expanded: isExp }
        }
      } else {
        badge = "引用失效"
        title = selectedNode.targetSlug || selectedNode.targetId || selectedNode.id
        summary = "源模块实体不存在或已被删除。"
      }
    } else if (selectedNode.nodeType === "mirror_item") {
      const ref = selectedNode.targetId ? hydrated?.mirror_items[selectedNode.targetId] : undefined
      if (ref) {
        badge = `${prefix}${getMirrorCategoryUi(ref.category as MirrorCategory).label}`
        title = ref.title
        summary = ref.plain || ref.subtitle || `${ref.category}/${ref.slug}`
        if (selectedNode.roleLabel) chips.push(selectedNode.roleLabel)
        chips.push(ref.slug)
        openMirrorId = ref.id
      } else {
        badge = "引用失效"
        title = selectedNode.targetSlug || selectedNode.id
        summary = "关联蓝图条目不存在或已删除。"
      }
    } else if (selectedNode.nodeType === "wiki_document") {
      const doc = selectedNode.targetId ? hydrated?.wiki_docs[selectedNode.targetId] : undefined
      if (doc) {
        badge = `${prefix}Wiki 文档`
        title = doc.title
        summary = selectedNode.roleLabel || doc.relative_path
        chips.push(doc.relative_path)
        openWikiId = doc.id
      } else {
        badge = "引用失效"
        title = selectedNode.targetSlug || selectedNode.id
        summary = "关联 Wiki 文档不存在或已归档。"
      }
    } else {
      badge = `${prefix}便签`
      title = selectedNode.title || "画布便签"
      summary = selectedNode.body || "空白便签"
      if (!editable && onToggleBlockFold) {
        const isExp =
          blockExpandedMap && Object.prototype.hasOwnProperty.call(blockExpandedMap, selectedProjId)
            ? Boolean(blockExpandedMap[selectedProjId])
            : selectedNode.defaultCollapsed === false
        foldToggle = { projId: selectedProjId, expanded: isExp }
      }
    }
  } else if (selectedEdge) {
    badge = `连线 · ${EDGE_KIND_META[selectedEdge.edgeKind ?? "flow"].label}`
    title = selectedEdge.label || `${selectedEdge.from} → ${selectedEdge.to}`
    summary = selectedEdge.plain || selectedEdge.desc || selectedEdge.condition || "点击查看连线业务契约"
    if (selectedEdge.dataContract) chips.push(selectedEdge.dataContract)
    if (selectedEdge.condition) chips.push(`IF ${selectedEdge.condition}`)
  } else if (selection.kind === "group" && selectedGroup) {
    badge = "画布分组"
    title = selectedGroup.title
    summary = selectedGroup.subtitle || "业务分组区域"
  } else {
    badge = MODULE_KIND_META[draftPayload.moduleKind ?? "capability"].label
    title = rootItem.title
    summary = rootItem.plain || draftPayload.logic?.summary || ""
    const ruleCount = draftPayload.logic?.rules?.length ?? 0
    const nodeCount = nodes.length
    if (nodeCount > 0) chips.push(`${nodeCount} 节点`)
    if (ruleCount > 0) chips.push(`${ruleCount} 规则`)
  }

  return (
    <aside className="fc-quick-card" data-fc-quick-card="1" data-fc-hud="1" aria-label="节点简洁预览卡">
      <div className="fc-quick-card-head">
        <Badge variant="secondary" className="shrink-0 text-[10px]">
          {badge}
        </Badge>
        <span className="truncate text-xs font-semibold text-foreground" title={title}>
          {title}
        </span>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="ml-auto shrink-0"
          onClick={onClose}
          aria-label="关闭预览卡"
          title="关闭预览卡"
        >
          <XIcon />
        </Button>
      </div>

      <button
        type="button"
        className="fc-quick-card-body"
        onClick={onOpenDetail}
        title="点击弹窗查看完整详情"
      >
        {summary ? <p className="line-clamp-2 text-[11.5px] leading-relaxed text-muted-foreground">{summary}</p> : null}
        {chips.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {chips.slice(0, 3).map((chip, idx) => (
              <span key={idx} className="fc-quick-chip">
                {chip}
              </span>
            ))}
          </div>
        ) : null}
      </button>

      <div className="fc-quick-card-foot">
        <Button type="button" size="xs" variant="secondary" onClick={onOpenDetail}>
          {editable ? <PencilIcon /> : <ExpandIcon />}
          <span>{editable ? "编辑详情" : "查看详情"}</span>
        </Button>

        {subcanvasToggle ? (
          <Button
            type="button"
            size="xs"
            variant={subcanvasToggle.expanded ? "secondary" : "ghost"}
            disabled={subcanvasToggle.loading}
            onClick={() => onToggleSubcanvas?.(subcanvasToggle!.projId, subcanvasToggle!.moduleId)}
            title={subcanvasToggle.expanded ? "在当前画布收起该子画布" : "在当前画布原位加载并展开子画布"}
          >
            {subcanvasToggle.loading ? (
              <Loader2Icon className="animate-spin" />
            ) : subcanvasToggle.expanded ? (
              <ChevronDownIcon />
            ) : (
              <ChevronRightIcon />
            )}
            <span>{subcanvasToggle.expanded ? "收起子画布" : "展开子画布"}</span>
          </Button>
        ) : null}

        {foldToggle ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => onToggleBlockFold?.(foldToggle!.projId, foldToggle!.expanded)}
          >
            {foldToggle.expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
            <span>{foldToggle.expanded ? "折叠" : "展开内容"}</span>
          </Button>
        ) : null}

        {!editable && selectedAttachedNotes && selectedAttachedNotes.notes.length > 0 && onOpenNotes ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => onOpenNotes(selectedAttachedNotes.ownerTitle, selectedAttachedNotes.notes)}
            title={`查看 ${selectedAttachedNotes.ownerTitle} 的关联便签`}
          >
            <StickyNoteIcon />
            <span>便签（{selectedAttachedNotes.notes.length}）</span>
          </Button>
        ) : null}

        {!editable && selectedBranchToggle && onToggleBranchFold ? (
          <Button
            type="button"
            size="xs"
            variant={selectedBranchToggle.collapsed ? "secondary" : "ghost"}
            onClick={() => onToggleBranchFold(selectedBranchToggle.projId)}
            title={
              selectedBranchToggle.collapsed
                ? `展开该节点的 ${selectedBranchToggle.hiddenCount || selectedBranchToggle.branchCount} 个下游分支`
                : `折叠该节点的 ${selectedBranchToggle.branchCount} 条下游分支`
            }
          >
            <GitBranchIcon />
            <span>
              {selectedBranchToggle.collapsed
                ? `展开下游 (+${selectedBranchToggle.hiddenCount || selectedBranchToggle.branchCount})`
                : `折叠下游 (${selectedBranchToggle.branchCount})`}
            </span>
          </Button>
        ) : null}

        {drillTargetId ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => onDrillDownModule(drillTargetId!)}
            title="跳转到该模块独立画布页（用于单独编辑或查看上游引用）"
          >
            <CornerDownRightIcon />
            <span>{subcanvasToggle ? "独立打开" : "下钻"}</span>
          </Button>
        ) : null}

        {openMirrorId ? (
          <Button type="button" size="xs" variant="ghost" onClick={() => onOpenMirrorItem(openMirrorId!)}>
            <ArrowUpRightIcon />
            <span>打开</span>
          </Button>
        ) : null}

        {openWikiId ? (
          <Button type="button" size="xs" variant="ghost" onClick={() => onOpenWikiDoc(openWikiId!)}>
            <ArrowUpRightIcon />
            <span>阅读</span>
          </Button>
        ) : null}

        {lineageNodeId ? (
          <Button
            type="button"
            size="xs"
            variant={activeLineageDir === "both" ? "secondary" : "ghost"}
            onClick={() => onToggleLineage(lineageNodeId!, "both")}
            title="高亮上下游关联链路"
          >
            <GitBranchIcon />
            <span>链路追踪</span>
          </Button>
        ) : null}
      </div>
    </aside>
  )
}

/**
 * Centered detail modal opened from the bottom-right quick card (or top HUD / double-click in Edit mode).
 * Uses Radix Dialog + ScrollRegion for unobstructed reading and comfortable editing.
 */
export function FreeCanvasDetailDialog({
  open,
  onOpenChange,
  rootItem,
  draftPayload,
  hydrated,
  selection,
  editable,
  activeLineageDir,
  expandedSubcanvasIds,
  onSelectRoot,
  onToggleSubcanvas,
  onDrillDownModule,
  onOpenMirrorItem,
  onOpenWikiDoc,
  onToggleLineage,
  onUpdateRootMeta,
  onUpdateRootLogic,
  onUpdateNode,
  onToggleNodeDisplayMode,
  onDeleteNode,
  onUpdateEdge,
  onDeleteEdge,
  onUpdateGroup,
  onDeleteGroup,
}: FreeCanvasDetailDialogProps) {
  const nodes = draftPayload.canvas?.nodes ?? []
  const edges = draftPayload.canvas?.edges ?? []
  const groups = draftPayload.canvas?.groups ?? []

  const selectedNode = selection.kind === "node" ? nodes.find((n) => n.id === selection.id) : undefined
  const selectedInlineNode = selection.kind === "inline_node" ? selection.node : undefined
  const selectedEdge = selection.kind === "edge" ? edges.find((e) => e.id === selection.id) : undefined
  const selectedInlineEdge = selection.kind === "inline_edge" ? selection.edge : undefined
  const selectedGroup = selection.kind === "group" ? groups.find((g) => g.id === selection.id) : undefined
  const selectedNestedMod: CanvasHydratedModule | undefined =
    selection.kind === "nested_module" ? hydrated?.modules[selection.moduleId] : undefined

  const headerTitle =
    selection.kind === "edge" || selection.kind === "inline_edge"
      ? "连线业务契约"
      : selection.kind === "group"
        ? "分组属性"
        : selection.kind === "nested_module" || selection.kind === "inline_node"
          ? "子画布节点详情"
          : selection.kind === "node"
            ? "模块与节点详情"
            : "当前画布业务逻辑"

  const rootLogic = draftPayload.logic ?? {}

  const handleAddRule = () => {
    const nextRules: CanvasBusinessRule[] = [
      ...(rootLogic.rules ?? []),
      {
        id: `r_${Date.now().toString(36)}`,
        title: "新业务规则",
        condition: "",
        action: "",
        severity: "normal",
      },
    ]
    onUpdateRootLogic({ ...rootLogic, rules: nextRules })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="fc-detail-dialog-content sm:max-w-2xl"
        data-fc-detail-dialog="1"
        aria-label="业务逻辑详情弹窗"
      >
        <DialogHeader className="fc-detail-dialog-head">
          <div className="flex items-center justify-between gap-2 pr-7">
            <div className="flex min-w-0 items-center gap-2">
              <LayersIcon className="size-4 shrink-0 text-primary" />
              <DialogTitle className="truncate text-sm font-semibold">{headerTitle}</DialogTitle>
            </div>
            {selection.kind !== "root" ? (
              <Button type="button" size="xs" variant="ghost" onClick={onSelectRoot}>
                看当前画布
              </Button>
            ) : null}
          </div>
          <DialogDescription className="sr-only">
            查看或编辑当前选中画布元素、嵌套子模块或业务连线的完整逻辑与规则
          </DialogDescription>
        </DialogHeader>

        <div className="fc-detail-dialog-scroll">
          <ScrollRegion name="canvas-detail">
            <div className="fc-inspector-body">
              {/* 1. Nested sub-module */}
              {selection.kind === "nested_module" && selectedNestedMod ? (
                <Stack gap="md">
                  <Inline gap="xs">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        onOpenChange(false)
                        onDrillDownModule(selectedNestedMod.id)
                      }}
                    >
                      <CornerDownRightIcon />
                      <span>下钻进入该模块</span>
                    </Button>
                  </Inline>
                  <ModuleLogicReadonlyView
                    title={selectedNestedMod.title}
                    plain={selectedNestedMod.plain}
                    payload={selectedNestedMod.payload}
                    onOpenMirrorItem={(id, focus) => {
                      onOpenChange(false)
                      onOpenMirrorItem(id, focus)
                    }}
                  />
                </Stack>
              ) : null}

              {/* 1b. Inline expanded sub-canvas child node (read-only detail view + recursive inline expand) */}
              {selection.kind === "inline_node" && selectedInlineNode ? (
                <Stack gap="md">
                  {selectedInlineNode.nodeType === "module" ? (
                    (() => {
                      const mod = selectedInlineNode.targetId
                        ? hydrated?.modules[selectedInlineNode.targetId]
                        : undefined
                      const hasChildCanvas = Boolean(
                        mod &&
                          (mod.stats.childCount > 0 ||
                            (mod.payload.canvas?.nodes?.length ?? 0) > 0 ||
                            selectedInlineNode.displayMode === "nested"),
                      )
                      const isExpanded = Boolean(expandedSubcanvasIds?.has(selection.projId))
                      return (
                        <>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {mod && hasChildCanvas && onToggleSubcanvas ? (
                              <Button
                                type="button"
                                size="sm"
                                onClick={() => {
                                  onToggleSubcanvas(selection.projId, mod.id)
                                  onOpenChange(false)
                                }}
                              >
                                {isExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                                <span>{isExpanded ? "收起子画布" : "当前画布展开子画布"}</span>
                              </Button>
                            ) : null}
                            {mod ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  onOpenChange(false)
                                  onDrillDownModule(mod.id)
                                }}
                              >
                                <CornerDownRightIcon />
                                <span>独立打开画布</span>
                              </Button>
                            ) : null}
                          </div>
                          {selectedInlineNode.localNote ? (
                            <div className="fc-rule-card">
                              <span className="text-[11px] font-semibold text-muted-foreground">所在画布备注</span>
                              <span className="break-words text-xs">{selectedInlineNode.localNote}</span>
                            </div>
                          ) : null}
                          {mod ? (
                            <ModuleLogicReadonlyView
                              title={mod.title}
                              plain={mod.plain}
                              payload={mod.payload}
                              onOpenMirrorItem={(id, focus) => {
                                onOpenChange(false)
                                onOpenMirrorItem(id, focus)
                              }}
                            />
                          ) : (
                            <p className="text-xs text-muted-foreground">该引用的模块实体不存在或已删除。</p>
                          )}
                        </>
                      )
                    })()
                  ) : selectedInlineNode.nodeType === "mirror_item" ? (
                    (() => {
                      const ref = selectedInlineNode.targetId
                        ? hydrated?.mirror_items[selectedInlineNode.targetId]
                        : undefined
                      return ref ? (
                        <Stack gap="sm">
                          <Inline gap="xs">
                            <Badge variant="secondary">
                              {getMirrorCategoryUi(ref.category as MirrorCategory).label}
                            </Badge>
                            <Badge variant="outline" className="font-mono text-[11px]">
                              {ref.slug}
                            </Badge>
                          </Inline>
                          <div className="break-words text-sm font-semibold">{ref.title}</div>
                          {ref.plain ? <p className="break-words text-xs text-muted-foreground">{ref.plain}</p> : null}
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => {
                              onOpenChange(false)
                              onOpenMirrorItem(ref.id)
                            }}
                          >
                            <ArrowUpRightIcon />
                            <span>打开蓝图条目</span>
                          </Button>
                        </Stack>
                      ) : (
                        <p className="text-xs text-muted-foreground">关联蓝图条目不存在。</p>
                      )
                    })()
                  ) : selectedInlineNode.nodeType === "wiki_document" ? (
                    (() => {
                      const doc = selectedInlineNode.targetId
                        ? hydrated?.wiki_docs[selectedInlineNode.targetId]
                        : undefined
                      return doc ? (
                        <Stack gap="sm">
                          <Badge variant="secondary">Wiki 文档</Badge>
                          <div className="break-words text-sm font-semibold">{doc.title}</div>
                          <div className="break-all font-mono text-xs text-muted-foreground">{doc.relative_path}</div>
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => {
                              onOpenChange(false)
                              onOpenWikiDoc(doc.id)
                            }}
                          >
                            <ArrowUpRightIcon />
                            <span>阅读文档</span>
                          </Button>
                        </Stack>
                      ) : (
                        <p className="text-xs text-muted-foreground">关联 Wiki 文档不存在。</p>
                      )
                    })()
                  ) : (
                    <Stack gap="sm">
                      <Badge variant="secondary">子画布便签</Badge>
                      <div className="break-words text-sm font-semibold">{selectedInlineNode.title || "画布便签"}</div>
                      <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
                        {selectedInlineNode.body || "空白便签"}
                      </p>
                    </Stack>
                  )}
                </Stack>
              ) : null}

              {/* 1c. Inline expanded sub-canvas internal edge */}
              {selection.kind === "inline_edge" && selectedInlineEdge ? (
                <Stack gap="sm">
                  <Inline gap="xs">
                    <Badge variant="secondary">
                      {EDGE_KIND_META[selectedInlineEdge.edgeKind ?? "flow"].label}
                    </Badge>
                    {selectedInlineEdge.dataContract ? (
                      <Badge variant="outline" className="font-mono text-[11px]">
                        {selectedInlineEdge.dataContract}
                      </Badge>
                    ) : null}
                  </Inline>
                  <div className="break-words text-sm font-semibold">
                    {selectedInlineEdge.label || `${selectedInlineEdge.from} → ${selectedInlineEdge.to}`}
                  </div>
                  {selectedInlineEdge.condition ? (
                    <div className="break-words text-xs text-muted-foreground">
                      <span className="font-mono font-semibold">IF</span> {selectedInlineEdge.condition}
                    </div>
                  ) : null}
                  {selectedInlineEdge.plain ? (
                    <p className="break-words text-xs leading-relaxed">{selectedInlineEdge.plain}</p>
                  ) : null}
                  {selectedInlineEdge.desc ? (
                    <p className="break-words text-xs leading-relaxed text-muted-foreground">
                      {selectedInlineEdge.desc}
                    </p>
                  ) : null}
                </Stack>
              ) : null}

              {/* 2. Top-level Node */}
              {selection.kind === "node" && selectedNode ? (
                <Stack gap="md">
                  {selectedNode.nodeType === "module" ? (
                    (() => {
                      const mod = selectedNode.targetId ? hydrated?.modules[selectedNode.targetId] : undefined
                      const hasChildCanvas = Boolean(
                        mod &&
                          (mod.stats.childCount > 0 ||
                            (mod.payload.canvas?.nodes?.length ?? 0) > 0 ||
                            selectedNode.displayMode === "nested"),
                      )
                      const isSubExpanded = Boolean(expandedSubcanvasIds?.has(selectedNode.id))
                      return (
                        <>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {!editable && mod && hasChildCanvas && onToggleSubcanvas ? (
                              <Button
                                type="button"
                                size="sm"
                                onClick={() => {
                                  onToggleSubcanvas(selectedNode.id, mod.id)
                                  onOpenChange(false)
                                }}
                              >
                                {isSubExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                                <span>{isSubExpanded ? "收起子画布" : "当前画布展开子画布"}</span>
                              </Button>
                            ) : null}
                            {mod ? (
                              <Button
                                type="button"
                                size="sm"
                                variant={!editable && hasChildCanvas ? "outline" : "default"}
                                onClick={() => {
                                  onOpenChange(false)
                                  onDrillDownModule(mod.id)
                                }}
                              >
                                <CornerDownRightIcon />
                                <span>{!editable && hasChildCanvas ? "独立打开画布" : "下钻进入画布"}</span>
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              size="sm"
                              variant={activeLineageDir === "both" ? "secondary" : "outline"}
                              onClick={() => {
                                onToggleLineage(selectedNode.id, "both")
                                onOpenChange(false)
                              }}
                            >
                              <GitBranchIcon />
                              <span>链路追踪</span>
                            </Button>
                            {editable && mod ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => onToggleNodeDisplayMode(selectedNode.id)}
                              >
                                {selectedNode.displayMode === "nested" ? <Minimize2Icon /> : <Maximize2Icon />}
                                <span>{selectedNode.displayMode === "nested" ? "切为引用卡" : "切为嵌套面板"}</span>
                              </Button>
                            ) : null}
                          </div>

                          {editable ? (
                            <Stack gap="xs">
                              <div className="grid grid-cols-2 gap-2">
                                <Stack gap="xs">
                                  <Label htmlFor="fc-node-variant">视觉形态</Label>
                                  <Select
                                    value={selectedNode.variant || "__auto__"}
                                    onValueChange={(v) =>
                                      v === "__auto__"
                                        ? onUpdateNode(selectedNode.id, {}, ["variant"])
                                        : onUpdateNode(selectedNode.id, {
                                            variant: v as CanvasNodeVariant,
                                            ...(v === "pill" ? { h: 40, w: Math.min(selectedNode.w, 228) } : {}),
                                            ...(v === "card" ? { h: 72, w: Math.min(selectedNode.w, 228) } : {}),
                                          })
                                    }
                                  >
                                    <SelectTrigger id="fc-node-variant" size="sm">
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="__auto__">自动推断</SelectItem>
                                      {NODE_VARIANT_OPTIONS.filter((o) => o.value !== "note").map((o) => (
                                        <SelectItem key={o.value} value={o.value}>
                                          {o.label}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </Stack>
                                <Stack gap="xs">
                                  <Label htmlFor="fc-node-role">局部角色（不改源模块）</Label>
                                  <Input
                                    id="fc-node-role"
                                    value={selectedNode.roleLabel ?? ""}
                                    onChange={(e) => onUpdateNode(selectedNode.id, { roleLabel: e.target.value })}
                                    placeholder="例如：下单前风控"
                                  />
                                </Stack>
                              </div>
                              <Label htmlFor="fc-node-local-note">实例备注</Label>
                              <Textarea
                                id="fc-node-local-note"
                                rows={2}
                                value={selectedNode.localNote ?? ""}
                                onChange={(e) => onUpdateNode(selectedNode.id, { localNote: e.target.value })}
                                placeholder="记录该模块在当前业务画布中的特殊上下文"
                              />
                              {groups.length > 0 ? (
                                <>
                                  <Label htmlFor="fc-node-group">所属分组</Label>
                                  <Select
                                    value={selectedNode.parentGroupId || "__none__"}
                                    onValueChange={(v) =>
                                      v === "__none__"
                                        ? onUpdateNode(selectedNode.id, {}, ["parentGroupId"])
                                        : onUpdateNode(selectedNode.id, { parentGroupId: v })
                                    }
                                  >
                                    <SelectTrigger id="fc-node-group" size="sm">
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="__none__">无分组</SelectItem>
                                      {groups.map((g) => (
                                        <SelectItem key={g.id} value={g.id}>
                                          {g.title}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </>
                              ) : null}
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  onDeleteNode(selectedNode.id)
                                  onOpenChange(false)
                                }}
                              >
                                <Trash2Icon />
                                <span>从当前画布移除（保留源实体）</span>
                              </Button>
                            </Stack>
                          ) : selectedNode.localNote ? (
                            <div className="fc-rule-card">
                              <span className="text-[11px] font-semibold text-muted-foreground">当前画布备注</span>
                              <span className="break-words text-xs">{selectedNode.localNote}</span>
                            </div>
                          ) : null}

                          {mod ? (
                            <ModuleLogicReadonlyView
                              title={mod.title}
                              plain={mod.plain}
                              payload={mod.payload}
                              onOpenMirrorItem={(id, focus) => {
                                onOpenChange(false)
                                onOpenMirrorItem(id, focus)
                              }}
                            />
                          ) : (
                            <p className="text-xs text-destructive">
                              未找到源模块实体（{selectedNode.targetSlug || selectedNode.targetId}），可能已被删除。
                            </p>
                          )}
                        </>
                      )
                    })()
                  ) : selectedNode.nodeType === "mirror_item" ? (
                    (() => {
                      const ref = selectedNode.targetId ? hydrated?.mirror_items[selectedNode.targetId] : undefined
                      return (
                        <Stack gap="sm">
                          {ref ? (
                            <>
                              <Inline gap="xs">
                                <Badge variant="secondary">
                                  {getMirrorCategoryUi(ref.category as MirrorCategory).label}
                                </Badge>
                                <span className="font-mono text-xs text-muted-foreground">{ref.slug}</span>
                              </Inline>
                              <div className="text-sm font-semibold">{ref.title}</div>
                              {ref.plain ? <p className="break-words text-xs text-muted-foreground">{ref.plain}</p> : null}
                              <Button
                                type="button"
                                size="sm"
                                onClick={() => {
                                  onOpenChange(false)
                                  onOpenMirrorItem(ref.id)
                                }}
                              >
                                <ArrowUpRightIcon />
                                <span>查看蓝图源条目</span>
                              </Button>
                            </>
                          ) : (
                            <p className="text-xs text-destructive">关联的蓝图条目不存在或已删除。</p>
                          )}
                          {editable ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                onDeleteNode(selectedNode.id)
                                onOpenChange(false)
                              }}
                            >
                              <Trash2Icon />
                              <span>移除节点</span>
                            </Button>
                          ) : null}
                        </Stack>
                      )
                    })()
                  ) : selectedNode.nodeType === "wiki_document" ? (
                    (() => {
                      const doc = selectedNode.targetId ? hydrated?.wiki_docs[selectedNode.targetId] : undefined
                      return (
                        <Stack gap="sm">
                          {doc ? (
                            <>
                              <Badge variant="secondary">Wiki 文档</Badge>
                              <div className="text-sm font-semibold">{doc.title}</div>
                              <div className="break-all font-mono text-xs text-muted-foreground">{doc.relative_path}</div>
                              <Button
                                type="button"
                                size="sm"
                                onClick={() => {
                                  onOpenChange(false)
                                  onOpenWikiDoc(doc.id)
                                }}
                              >
                                <ArrowUpRightIcon />
                                <span>阅读 Wiki 原文</span>
                              </Button>
                            </>
                          ) : (
                            <p className="text-xs text-destructive">关联 Wiki 文档不存在或已归档。</p>
                          )}
                          {editable ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                onDeleteNode(selectedNode.id)
                                onOpenChange(false)
                              }}
                            >
                              <Trash2Icon />
                              <span>移除节点</span>
                            </Button>
                          ) : null}
                        </Stack>
                      )
                    })()
                  ) : (
                    <Stack gap="sm">
                      {editable ? (
                        <>
                          <Label htmlFor="fc-note-owner">归属逻辑块</Label>
                          <Select
                            value={selectedNode.attachedToNodeId || "__global__"}
                            onValueChange={(v) =>
                              v === "__global__"
                                ? onUpdateNode(selectedNode.id, {}, ["attachedToNodeId"])
                                : onUpdateNode(selectedNode.id, { attachedToNodeId: v })
                            }
                          >
                            <SelectTrigger id="fc-note-owner" size="sm">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__global__">全局便签（顶部工具栏入口）</SelectItem>
                              {nodes
                                .filter((n) => n.nodeType !== "note")
                                .map((n) => {
                                  const label =
                                    (n.nodeType === "module" && n.targetId && hydrated?.modules[n.targetId]?.title) ||
                                    (n.nodeType === "mirror_item" &&
                                      n.targetId &&
                                      hydrated?.mirror_items[n.targetId]?.title) ||
                                    (n.nodeType === "wiki_document" &&
                                      n.targetId &&
                                      hydrated?.wiki_docs[n.targetId]?.title) ||
                                    n.title ||
                                    n.targetSlug ||
                                    n.id
                                  return (
                                    <SelectItem key={n.id} value={n.id}>
                                      {label}
                                    </SelectItem>
                                  )
                                })}
                            </SelectContent>
                          </Select>
                          <Label htmlFor="fc-note-title">便签标题</Label>
                          <Input
                            id="fc-note-title"
                            value={selectedNode.title ?? ""}
                            onChange={(e) => onUpdateNode(selectedNode.id, { title: e.target.value })}
                          />
                          <Label htmlFor="fc-note-body">便签正文</Label>
                          <Textarea
                            id="fc-note-body"
                            rows={6}
                            value={selectedNode.body ?? ""}
                            onChange={(e) => onUpdateNode(selectedNode.id, { body: e.target.value })}
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              onDeleteNode(selectedNode.id)
                              onOpenChange(false)
                            }}
                          >
                            <Trash2Icon />
                            <span>删除便签</span>
                          </Button>
                        </>
                      ) : (
                        <>
                          <div className="text-sm font-semibold">{selectedNode.title || "画布便签"}</div>
                          <p className="break-words whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                            {selectedNode.body || "空白便签"}
                          </p>
                        </>
                      )}
                    </Stack>
                  )}
                </Stack>
              ) : null}

              {/* 3. Edge */}
              {selection.kind === "edge" && selectedEdge ? (
                <Stack gap="sm">
                  {editable ? (
                    <>
                      <Label htmlFor="fc-edge-label">连线标签</Label>
                      <Input
                        id="fc-edge-label"
                        value={selectedEdge.label ?? ""}
                        onChange={(e) => onUpdateEdge(selectedEdge.id, { label: e.target.value })}
                        placeholder="例如：风控放行 / RPC"
                      />
                      <Label htmlFor="fc-edge-kind">流转类型</Label>
                      <Select
                        value={selectedEdge.edgeKind ?? "flow"}
                        onValueChange={(v) => onUpdateEdge(selectedEdge.id, { edgeKind: v as CanvasEdgeKind })}
                      >
                        <SelectTrigger id="fc-edge-kind" size="sm">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(Object.keys(EDGE_KIND_META) as CanvasEdgeKind[]).map((k) => (
                            <SelectItem key={k} value={k}>
                              {EDGE_KIND_META[k].label}（{k}）
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <div className="grid grid-cols-2 gap-2">
                        <Stack gap="xs">
                          <Label htmlFor="fc-edge-from-port">起点端口</Label>
                          <Select
                            value={selectedEdge.fromPort ?? "auto"}
                            onValueChange={(v) => onUpdateEdge(selectedEdge.id, { fromPort: v as CanvasPortSide })}
                          >
                            <SelectTrigger id="fc-edge-from-port" size="sm">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="auto">自动</SelectItem>
                              <SelectItem value="top">上</SelectItem>
                              <SelectItem value="right">右</SelectItem>
                              <SelectItem value="bottom">下</SelectItem>
                              <SelectItem value="left">左</SelectItem>
                            </SelectContent>
                          </Select>
                        </Stack>
                        <Stack gap="xs">
                          <Label htmlFor="fc-edge-to-port">终点端口</Label>
                          <Select
                            value={selectedEdge.toPort ?? "auto"}
                            onValueChange={(v) => onUpdateEdge(selectedEdge.id, { toPort: v as CanvasPortSide })}
                          >
                            <SelectTrigger id="fc-edge-to-port" size="sm">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="auto">自动</SelectItem>
                              <SelectItem value="top">上</SelectItem>
                              <SelectItem value="right">右</SelectItem>
                              <SelectItem value="bottom">下</SelectItem>
                              <SelectItem value="left">左</SelectItem>
                            </SelectContent>
                          </Select>
                        </Stack>
                      </div>
                      <div className="flex items-center gap-3 text-xs">
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={Boolean(selectedEdge.bidirectional)}
                            onChange={(e) => onUpdateEdge(selectedEdge.id, { bidirectional: e.target.checked })}
                          />
                          <span>双向箭头</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={Boolean(selectedEdge.dashed)}
                            onChange={(e) => onUpdateEdge(selectedEdge.id, { dashed: e.target.checked })}
                          />
                          <span>虚线</span>
                        </label>
                      </div>
                      <Label htmlFor="fc-edge-cond">分支 / 触发条件</Label>
                      <Input
                        id="fc-edge-cond"
                        value={selectedEdge.condition ?? ""}
                        onChange={(e) => onUpdateEdge(selectedEdge.id, { condition: e.target.value })}
                        placeholder="例如：risk_decision == PASS"
                      />
                      <Label htmlFor="fc-edge-plain">流转说明</Label>
                      <Textarea
                        id="fc-edge-plain"
                        rows={2}
                        value={selectedEdge.plain ?? ""}
                        onChange={(e) => onUpdateEdge(selectedEdge.id, { plain: e.target.value })}
                      />
                      <Label htmlFor="fc-edge-contract">传递数据契约</Label>
                      <Input
                        id="fc-edge-contract"
                        value={selectedEdge.dataContract ?? ""}
                        onChange={(e) => onUpdateEdge(selectedEdge.id, { dataContract: e.target.value })}
                        placeholder="例如：OrderDraft / PaymentEvent"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          onDeleteEdge(selectedEdge.id)
                          onOpenChange(false)
                        }}
                      >
                        <Trash2Icon />
                        <span>删除连线</span>
                      </Button>
                    </>
                  ) : (
                    <>
                      <Inline gap="xs">
                        <Badge variant="secondary">{EDGE_KIND_META[selectedEdge.edgeKind ?? "flow"].label}</Badge>
                        {selectedEdge.bidirectional ? <Badge variant="outline">双向</Badge> : null}
                      </Inline>
                      <div className="text-sm font-semibold">{selectedEdge.label || `${selectedEdge.from} → ${selectedEdge.to}`}</div>
                      {selectedEdge.condition ? (
                        <div className="fc-rule-card fc-rule-card--guard">
                          <span className="text-[11px] font-semibold text-muted-foreground">触发条件</span>
                          <span className="break-words font-mono text-xs">{selectedEdge.condition}</span>
                        </div>
                      ) : null}
                      {selectedEdge.plain ? <p className="break-words text-xs leading-relaxed">{selectedEdge.plain}</p> : null}
                      {selectedEdge.desc ? (
                        <p className="break-words whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">{selectedEdge.desc}</p>
                      ) : null}
                      {selectedEdge.dataContract ? (
                        <div className="break-words text-xs">
                          <span className="font-medium text-muted-foreground">数据契约：</span>
                          <code className="font-mono">{selectedEdge.dataContract}</code>
                        </div>
                      ) : null}
                      {selectedEdge.steps && selectedEdge.steps.length > 0 ? (
                        <Stack gap="xs">
                          <span className="text-xs font-semibold text-muted-foreground">转换步骤</span>
                          {selectedEdge.steps.map((s, idx) => renderFlowStep(s, idx))}
                        </Stack>
                      ) : null}
                    </>
                  )}
                </Stack>
              ) : null}

              {/* 4. Group */}
              {selection.kind === "group" && selectedGroup ? (
                <Stack gap="sm">
                  {editable ? (
                    <>
                      <Label htmlFor="fc-group-title">分组标题</Label>
                      <Input
                        id="fc-group-title"
                        value={selectedGroup.title}
                        onChange={(e) => onUpdateGroup(selectedGroup.id, { title: e.target.value })}
                      />
                      <Label htmlFor="fc-group-sub">副标题</Label>
                      <Input
                        id="fc-group-sub"
                        value={selectedGroup.subtitle ?? ""}
                        onChange={(e) => onUpdateGroup(selectedGroup.id, { subtitle: e.target.value })}
                      />
                      <Label htmlFor="fc-group-tone">配色</Label>
                      <Select
                        value={selectedGroup.tone ?? "indigo"}
                        onValueChange={(v) => onUpdateGroup(selectedGroup.id, { tone: v as CanvasTone })}
                      >
                        <SelectTrigger id="fc-group-tone" size="sm">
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
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          onDeleteGroup(selectedGroup.id)
                          onOpenChange(false)
                        }}
                      >
                        <Trash2Icon />
                        <span>删除分组框</span>
                      </Button>
                    </>
                  ) : (
                    <>
                      <div className="text-sm font-semibold">{selectedGroup.title}</div>
                      {selectedGroup.subtitle ? (
                        <p className="text-xs text-muted-foreground">{selectedGroup.subtitle}</p>
                      ) : null}
                    </>
                  )}
                </Stack>
              ) : null}

              {/* 5. Root canvas module business logic */}
              {selection.kind === "root" ? (
                editable ? (
                  <Stack gap="sm">
                    <div className="grid grid-cols-2 gap-2">
                      <Stack gap="xs">
                        <Label htmlFor="fc-root-kind">模块类型</Label>
                        <Select
                          value={draftPayload.moduleKind ?? "capability"}
                          onValueChange={(v) => onUpdateRootMeta({ moduleKind: v as CanvasModuleKind })}
                        >
                          <SelectTrigger id="fc-root-kind" size="sm">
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
                        <Label htmlFor="fc-root-tone">模块色调</Label>
                        <Select
                          value={draftPayload.tone ?? MODULE_KIND_META[draftPayload.moduleKind ?? "capability"].defaultTone}
                          onValueChange={(v) => onUpdateRootMeta({ tone: v as CanvasTone })}
                        >
                          <SelectTrigger id="fc-root-tone" size="sm">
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
                    </div>

                    <Label htmlFor="fc-root-owner">负责团队 / Owner</Label>
                    <Input
                      id="fc-root-owner"
                      value={draftPayload.owner ?? ""}
                      onChange={(e) => onUpdateRootMeta({ owner: e.target.value })}
                      placeholder="可选，例如：trade-core"
                    />

                    <Label htmlFor="fc-root-summary">业务逻辑综述</Label>
                    <Textarea
                      id="fc-root-summary"
                      rows={3}
                      value={rootLogic.summary ?? ""}
                      onChange={(e) => onUpdateRootLogic({ ...rootLogic, summary: e.target.value })}
                      placeholder="讲清这个模块的业务职责、上下游协同与核心闭环"
                    />

                    <Label htmlFor="fc-root-inputs">输入契约</Label>
                    <Input
                      id="fc-root-inputs"
                      value={rootLogic.inputs ?? ""}
                      onChange={(e) => onUpdateRootLogic({ ...rootLogic, inputs: e.target.value })}
                    />

                    <Label htmlFor="fc-root-outputs">输出结果</Label>
                    <Input
                      id="fc-root-outputs"
                      value={rootLogic.outputs ?? ""}
                      onChange={(e) => onUpdateRootLogic({ ...rootLogic, outputs: e.target.value })}
                    />

                    <div className="flex items-center justify-between pt-1">
                      <span className="text-xs font-semibold text-muted-foreground">
                        业务规则（{(rootLogic.rules ?? []).length}）
                      </span>
                      <Button type="button" size="xs" variant="outline" onClick={handleAddRule}>
                        <PlusIcon />
                        <span>添加规则</span>
                      </Button>
                    </div>

                    {(rootLogic.rules ?? []).map((rule, idx) => (
                      <div key={rule.id} className="fc-rule-card">
                        <div className="flex items-center gap-1.5">
                          <Input
                            value={rule.title}
                            onChange={(e) => {
                              const next = [...(rootLogic.rules ?? [])]
                              next[idx] = { ...rule, title: e.target.value }
                              onUpdateRootLogic({ ...rootLogic, rules: next })
                            }}
                            placeholder="规则标题"
                          />
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label="删除规则"
                            onClick={() => {
                              const next = (rootLogic.rules ?? []).filter((_, i) => i !== idx)
                              onUpdateRootLogic({ ...rootLogic, rules: next })
                            }}
                          >
                            <Trash2Icon />
                          </Button>
                        </div>
                        <Input
                          value={rule.condition ?? ""}
                          onChange={(e) => {
                            const next = [...(rootLogic.rules ?? [])]
                            next[idx] = { ...rule, condition: e.target.value }
                            onUpdateRootLogic({ ...rootLogic, rules: next })
                          }}
                          placeholder="条件（可选，例如 amount > 50000）"
                        />
                        <Textarea
                          rows={2}
                          value={rule.action}
                          onChange={(e) => {
                            const next = [...(rootLogic.rules ?? [])]
                            next[idx] = { ...rule, action: e.target.value }
                            onUpdateRootLogic({ ...rootLogic, rules: next })
                          }}
                          placeholder="执行动作 / 结论"
                        />
                      </div>
                    ))}

                    <Label htmlFor="fc-root-pseudo">中文伪代码（可选）</Label>
                    <Textarea
                      id="fc-root-pseudo"
                      rows={4}
                      className="font-mono text-xs"
                      value={rootLogic.pseudocode ?? ""}
                      onChange={(e) => onUpdateRootLogic({ ...rootLogic, pseudocode: e.target.value })}
                    />
                  </Stack>
                ) : (
                  <ModuleLogicReadonlyView
                    title={rootItem.title}
                    plain={rootItem.plain}
                    payload={draftPayload}
                    usedBy={hydrated?.used_by}
                    onOpenMirrorItem={(id, focus) => {
                      onOpenChange(false)
                      onOpenMirrorItem(id, focus)
                    }}
                  />
                )
              ) : null}
            </div>
          </ScrollRegion>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export interface FreeCanvasNotesDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  subtitle?: string | undefined
  notes: readonly ProjectedNoteItem[]
}

const NOTE_SOURCE_LABEL: Record<ProjectedNoteItem["source"], string> = {
  global_node: "全局便签",
  attached_node: "逻辑块便签",
  subcanvas_note: "模块便签",
  local_note: "局部说明",
}

/**
 * Clean centered modal showing either a logic block's attached sticky notes
 * or the canvas's global sticky notes triggered from the top toolbar.
 */
export function FreeCanvasNotesDialog({
  open,
  onOpenChange,
  title,
  subtitle,
  notes,
}: FreeCanvasNotesDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="fc-detail-dialog-content sm:max-w-xl"
        data-fc-notes-dialog="1"
      >
        <DialogHeader className="fc-detail-dialog-head">
          <div className="flex items-center gap-2 pr-8">
            <StickyNoteIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <DialogTitle className="truncate text-base">{title}</DialogTitle>
            <Badge variant="secondary" className="shrink-0 text-[10px]">
              {notes.length} 条
            </Badge>
          </div>
          {subtitle ? (
            <DialogDescription className="truncate text-xs">{subtitle}</DialogDescription>
          ) : (
            <DialogDescription className="sr-only">画布便签内容详情</DialogDescription>
          )}
        </DialogHeader>

        <div className="fc-notes-dialog-scroll">
          <ScrollRegion label="画布便签内容">
            <div className="fc-inspector-body">
              {notes.length === 0 ? (
                <p className="text-xs text-muted-foreground">暂无便签内容。</p>
              ) : (
                notes.map((note) => (
                  <div key={note.id} className="fc-notes-card">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">{note.title}</span>
                      <Badge variant="outline" className="shrink-0 text-[10px]">
                        {NOTE_SOURCE_LABEL[note.source]}
                      </Badge>
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/90">
                      {note.body || "空白便签"}
                    </p>
                  </div>
                ))
              )}
            </div>
          </ScrollRegion>
        </div>
      </DialogContent>
    </Dialog>
  )
}
