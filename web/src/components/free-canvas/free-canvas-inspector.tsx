import {
  ArrowUpRightIcon,
  CornerDownRightIcon,
  GitBranchIcon,
  LayersIcon,
  Maximize2Icon,
  Minimize2Icon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"
import { Inline, ScrollRegion, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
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
  type CanvasLineageDirection,
} from "./free-canvas-geometry"

export type FreeCanvasSelection =
  | { kind: "root" }
  | { kind: "node"; id: string }
  | { kind: "nested_module"; parentNodeId: string; moduleId: string }
  | { kind: "edge"; id: string }
  | { kind: "group"; id: string }

export interface FreeCanvasInspectorProps {
  rootItem: MirrorItemResolved
  draftPayload: CanvasModulePayload
  hydrated?: CanvasHydratedResult | undefined
  selection: FreeCanvasSelection
  editable: boolean
  activeLineageDir?: CanvasLineageDirection | null
  onClose: () => void
  onSelectRoot: () => void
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
        <span>{step}</span>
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
        <span>{step.text}</span>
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
        <div className="text-sm font-semibold">{title}</div>
        {plain ? <p className="text-xs leading-relaxed text-muted-foreground">{plain}</p> : null}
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
          <p className="text-xs leading-relaxed">{logic.summary}</p>
        </Stack>
      ) : null}

      {triggers.length > 0 || logic?.inputs || logic?.outputs ? (
        <Stack gap="xs">
          <span className="text-xs font-semibold text-muted-foreground">触发与输入输出</span>
          {triggers.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {triggers.map((t, idx) => (
                <Badge key={idx} variant="secondary" className="text-[11px]">
                  触发：{t}
                </Badge>
              ))}
            </div>
          ) : null}
          {logic?.inputs ? (
            <div className="text-xs">
              <span className="font-medium text-muted-foreground">输入：</span>
              <span>{logic.inputs}</span>
            </div>
          ) : null}
          {logic?.outputs ? (
            <div className="text-xs">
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
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold">{r.title}</span>
                {r.tag ? <Badge variant="outline" className="text-[10px]">{r.tag}</Badge> : null}
              </div>
              {r.condition ? (
                <div className="text-[11px] text-muted-foreground">
                  <span className="font-mono font-semibold">IF</span> {r.condition}
                </div>
              ) : null}
              {r.action ? <div className="text-xs">{r.action}</div> : null}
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
              <li key={idx}>{n}</li>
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

export function FreeCanvasInspector({
  rootItem,
  draftPayload,
  hydrated,
  selection,
  editable,
  activeLineageDir,
  onClose,
  onSelectRoot,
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
}: FreeCanvasInspectorProps) {
  const nodes = draftPayload.canvas?.nodes ?? []
  const edges = draftPayload.canvas?.edges ?? []
  const groups = draftPayload.canvas?.groups ?? []

  const selectedNode = selection.kind === "node" ? nodes.find((n) => n.id === selection.id) : undefined
  const selectedEdge = selection.kind === "edge" ? edges.find((e) => e.id === selection.id) : undefined
  const selectedGroup = selection.kind === "group" ? groups.find((g) => g.id === selection.id) : undefined
  const selectedNestedMod: CanvasHydratedModule | undefined =
    selection.kind === "nested_module" ? hydrated?.modules[selection.moduleId] : undefined

  const headerTitle =
    selection.kind === "edge"
      ? "连线业务契约"
      : selection.kind === "group"
        ? "分组属性"
        : selection.kind === "nested_module"
          ? "嵌套子模块逻辑"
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
    <aside className="fc-inspector" aria-label="业务逻辑检查面板">
      <div className="fc-inspector-head">
        <div className="flex min-w-0 items-center gap-1.5">
          <LayersIcon className="size-4 shrink-0 text-primary" />
          <span className="truncate text-xs font-semibold">{headerTitle}</span>
        </div>
        <div className="flex items-center gap-1">
          {selection.kind !== "root" ? (
            <Button type="button" size="xs" variant="ghost" onClick={onSelectRoot}>
              看当前画布
            </Button>
          ) : null}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            onClick={onClose}
            aria-label="收起详情面板"
            title="收起详情面板"
          >
            <XIcon />
          </Button>
        </div>
      </div>

      <ScrollRegion name="inspector">
        <div className="fc-inspector-body">
          {/* 1. Nested sub-module clicked directly inside a nested container */}
          {selection.kind === "nested_module" && selectedNestedMod ? (
            <Stack gap="md">
              <Inline gap="xs">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => onDrillDownModule(selectedNestedMod.id)}
                >
                  <CornerDownRightIcon />
                  <span>下钻进入该模块</span>
                </Button>
              </Inline>
              <ModuleLogicReadonlyView
                title={selectedNestedMod.title}
                plain={selectedNestedMod.plain}
                payload={selectedNestedMod.payload}
                onOpenMirrorItem={onOpenMirrorItem}
              />
            </Stack>
          ) : null}

          {/* 2. Top-level Node selected */}
          {selection.kind === "node" && selectedNode ? (
            <Stack gap="md">
              {selectedNode.nodeType === "module" ? (
                (() => {
                  const mod = selectedNode.targetId ? hydrated?.modules[selectedNode.targetId] : undefined
                  return (
                    <>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {mod ? (
                          <Button type="button" size="sm" onClick={() => onDrillDownModule(mod.id)}>
                            <CornerDownRightIcon />
                            <span>下钻进入画布</span>
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant={activeLineageDir === "both" ? "secondary" : "outline"}
                          onClick={() => onToggleLineage(selectedNode.id, "both")}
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
                            <span>{selectedNode.displayMode === "nested" ? "切为引用卡" : "切为嵌套展开"}</span>
                          </Button>
                        ) : null}
                      </div>

                      {editable ? (
                        <Stack gap="xs">
                          <Label htmlFor="fc-node-role">当前画布局部角色（不改源模块）</Label>
                          <Input
                            id="fc-node-role"
                            value={selectedNode.roleLabel ?? ""}
                            onChange={(e) => onUpdateNode(selectedNode.id, { roleLabel: e.target.value })}
                            placeholder="例如：下单前风控"
                          />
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
                            onClick={() => onDeleteNode(selectedNode.id)}
                          >
                            <Trash2Icon />
                            <span>从当前画布移除（保留源实体）</span>
                          </Button>
                        </Stack>
                      ) : selectedNode.localNote ? (
                        <div className="fc-rule-card">
                          <span className="text-[11px] font-semibold text-muted-foreground">当前画布备注</span>
                          <span className="text-xs">{selectedNode.localNote}</span>
                        </div>
                      ) : null}

                      {mod ? (
                        <ModuleLogicReadonlyView
                          title={mod.title}
                          plain={mod.plain}
                          payload={mod.payload}
                          onOpenMirrorItem={onOpenMirrorItem}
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
                          {ref.plain ? <p className="text-xs text-muted-foreground">{ref.plain}</p> : null}
                          <Button type="button" size="sm" onClick={() => onOpenMirrorItem(ref.id)}>
                            <ArrowUpRightIcon />
                            <span>查看蓝图源条目</span>
                          </Button>
                        </>
                      ) : (
                        <p className="text-xs text-destructive">关联的蓝图条目不存在或已删除。</p>
                      )}
                      {editable ? (
                        <Button type="button" size="sm" variant="outline" onClick={() => onDeleteNode(selectedNode.id)}>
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
                          <div className="font-mono text-xs text-muted-foreground">{doc.relative_path}</div>
                          <Button type="button" size="sm" onClick={() => onOpenWikiDoc(doc.id)}>
                            <ArrowUpRightIcon />
                            <span>阅读 Wiki 原文</span>
                          </Button>
                        </>
                      ) : (
                        <p className="text-xs text-destructive">关联 Wiki 文档不存在或已归档。</p>
                      )}
                      {editable ? (
                        <Button type="button" size="sm" variant="outline" onClick={() => onDeleteNode(selectedNode.id)}>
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
                      <Label htmlFor="fc-note-title">便签标题</Label>
                      <Input
                        id="fc-note-title"
                        value={selectedNode.title ?? ""}
                        onChange={(e) => onUpdateNode(selectedNode.id, { title: e.target.value })}
                      />
                      <Label htmlFor="fc-note-body">便签正文</Label>
                      <Textarea
                        id="fc-note-body"
                        rows={5}
                        value={selectedNode.body ?? ""}
                        onChange={(e) => onUpdateNode(selectedNode.id, { body: e.target.value })}
                      />
                      <Button type="button" size="sm" variant="outline" onClick={() => onDeleteNode(selectedNode.id)}>
                        <Trash2Icon />
                        <span>删除便签</span>
                      </Button>
                    </>
                  ) : (
                    <>
                      <div className="text-sm font-semibold">{selectedNode.title || "画布便签"}</div>
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                        {selectedNode.body || "空白便签"}
                      </p>
                    </>
                  )}
                </Stack>
              )}
            </Stack>
          ) : null}

          {/* 3. Edge selected */}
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
                  <Button type="button" size="sm" variant="outline" onClick={() => onDeleteEdge(selectedEdge.id)}>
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
                      <span className="font-mono text-xs">{selectedEdge.condition}</span>
                    </div>
                  ) : null}
                  {selectedEdge.plain ? <p className="text-xs leading-relaxed">{selectedEdge.plain}</p> : null}
                  {selectedEdge.desc ? (
                    <p className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">{selectedEdge.desc}</p>
                  ) : null}
                  {selectedEdge.dataContract ? (
                    <div className="text-xs">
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

          {/* 4. Group selected */}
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
                  <Button type="button" size="sm" variant="outline" onClick={() => onDeleteGroup(selectedGroup.id)}>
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
                onOpenMirrorItem={onOpenMirrorItem}
              />
            )
          ) : null}
        </div>
      </ScrollRegion>
    </aside>
  )
}
