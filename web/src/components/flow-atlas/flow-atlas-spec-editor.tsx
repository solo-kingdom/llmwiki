import * as React from "react"
import { useMutation } from "@tanstack/react-query"
import {
  CheckCircle2Icon,
  Code2Icon,
  Columns2Icon,
  EyeIcon,
  LayoutGridIcon,
  SaveIcon,
  WandSparklesIcon,
} from "lucide-react"
import { notify } from "@/components/blocks/notify"
import { Inline } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { layoutMirrorFlowSpec, validateMirrorFlowSpec } from "@/lib/api"
import type {
  FlowAtlasSpec,
  FlowValidationResponse,
  MirrorCategory,
  MirrorHydratedRefSummary,
} from "@/types"
import { FlowAtlasViewer } from "./flow-atlas-viewer"
import { WideMatrixViewer } from "@/components/wide-matrix/wide-matrix-viewer"

export interface FlowAtlasSpecEditorProps {
  spec: FlowAtlasSpec
  category?: "architecture" | "flows"
  markdownBody?: string
  resolvedItems?: Record<string, MirrorHydratedRefSummary> | undefined
  drillDownFlows?:
    | Record<string, { id: string; category?: MirrorCategory; slug: string; title: string; subtitle: string }>
    | undefined
  saving?: boolean
  onSave: (nextSpec: FlowAtlasSpec) => Promise<void> | void
}

type EditorLayoutMode = "split" | "json" | "canvas"

function locateTargetInJson(raw: string, rawTarget: string): { start: number; end: number; line: number } | null {
  const firstTarget = rawTarget.split(",")[0]?.trim()
  if (!firstTarget) return null

  const escaped = firstTarget.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const patterns = [
    new RegExp(`"id"\\s*:\\s*"${escaped}"`),
    new RegExp(`"${escaped}"\\s*:`),
    new RegExp(`"${escaped}"`),
  ]
  for (const re of patterns) {
    const match = re.exec(raw)
    if (match && match.index >= 0) {
      const line = raw.slice(0, match.index).split("\n").length
      return { start: match.index, end: match.index + match[0].length, line }
    }
  }
  return null
}

function isFlowAtlasSpecLike(value: unknown): value is FlowAtlasSpec {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return Array.isArray(rec.nodes) && Array.isArray(rec.edges) && Array.isArray(rec.lanes)
}

export function FlowAtlasSpecEditor({
  spec,
  category,
  markdownBody,
  resolvedItems,
  drillDownFlows,
  saving = false,
  onSave,
}: FlowAtlasSpecEditorProps) {
  const [rawJson, setRawJson] = React.useState(() => JSON.stringify(spec, null, 2))
  const [layoutMode, setLayoutMode] = React.useState<EditorLayoutMode>("split")
  const [validation, setValidation] = React.useState<FlowValidationResponse | null>(null)
  const [focusTarget, setFocusTarget] = React.useState<string | null>(null)
  const [lastValidSpec, setLastValidSpec] = React.useState<FlowAtlasSpec>(spec)
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null)
  const gutterRef = React.useRef<HTMLDivElement | null>(null)

  const tryParseSpec = React.useCallback((raw: string): { spec: FlowAtlasSpec | null; error: string | null } => {
    try {
      const obj = JSON.parse(raw) as unknown
      if (!isFlowAtlasSpecLike(obj)) {
        return { spec: null, error: "JSON 顶层需包含 lanes / nodes / edges 数组" }
      }
      return { spec: obj, error: null }
    } catch (err) {
      return {
        spec: null,
        error: err instanceof Error ? err.message : "JSON 格式错误",
      }
    }
  }, [])

  const parsedResult = React.useMemo(() => tryParseSpec(rawJson), [rawJson, tryParseSpec])

  const commitRawJson = React.useCallback(
    (nextRaw: string) => {
      setRawJson(nextRaw)
      const parsed = tryParseSpec(nextRaw)
      if (parsed.spec) setLastValidSpec(parsed.spec)
    },
    [tryParseSpec],
  )

  const previewSpec = parsedResult.spec ?? lastValidSpec
  const lineCount = React.useMemo(() => Math.max(1, rawJson.split("\n").length), [rawJson])

  const layoutMut = useMutation({
    mutationFn: (parsed: unknown) =>
      layoutMirrorFlowSpec(parsed, {
        ...(category ? { category } : {}),
        force: true,
      }),
    onSuccess: (res) => {
      commitRawJson(JSON.stringify(res.spec, null, 2))
      setValidation(res.validation)
      const typeLabel =
        res.spec.meta.diagramType === "architecture"
          ? "2D 架构"
          : res.spec.meta.diagramType === "matrix"
            ? "宽表矩阵"
            : "1D 流程"
      notify.success(
        res.spec.meta.diagramType === "matrix"
          ? `宽表矩阵规格已校验规范化（${typeLabel}）`
          : `已重新自动布局（${typeLabel} · ${res.spec.meta.width}×${res.spec.meta.height}）`,
      )
    },
    onError: (err: Error) => notify.error(err, "自动布局失败"),
  })

  const validateMut = useMutation({
    mutationFn: (parsed: unknown) =>
      validateMirrorFlowSpec(parsed, {
        ...(category ? { category } : {}),
        ...(markdownBody !== undefined ? { markdownBody } : {}),
      }),
    onSuccess: (res) => {
      setValidation(res)
      if (res.valid) {
        notify.success(`校验通过（${res.stats.nodes} 节点 / ${res.stats.edges} 连线 / ${res.warnings.length} 提示）`)
      } else {
        notify.error(`发现 ${res.errors.length} 处错误`)
      }
    },
    onError: (err: Error) => notify.error(err, "校验失败"),
  })

  const handleFormat = () => {
    if (!parsedResult.spec) {
      notify.error(parsedResult.error ?? "JSON 格式错误")
      return
    }
    commitRawJson(JSON.stringify(parsedResult.spec, null, 2))
  }

  const handleAutoLayout = () => {
    if (!parsedResult.spec) {
      notify.error(parsedResult.error ?? "请先修正 JSON 语法后再自动排版")
      return
    }
    layoutMut.mutate(parsedResult.spec)
  }

  const handleValidate = () => {
    if (!parsedResult.spec) {
      notify.error(parsedResult.error ?? "JSON 格式错误")
      return
    }
    validateMut.mutate(parsedResult.spec)
  }

  const handleSave = async () => {
    if (!parsedResult.spec) {
      notify.error(parsedResult.error ?? "JSON 格式错误")
      return
    }
    const res = await validateMut.mutateAsync(parsedResult.spec)
    if (!res.valid) return
    await onSave(parsedResult.spec)
  }

  const handleJumpToTarget = React.useCallback(
    (target: string) => {
      const firstId = target.split(",")[0]?.trim() ?? ""
      if (firstId) setFocusTarget(firstId)
      if (layoutMode === "canvas") setLayoutMode("split")
      const loc = locateTargetInJson(rawJson, target)
      if (!loc) return
      window.requestAnimationFrame(() => {
        const ta = textareaRef.current
        if (!ta) return
        ta.focus()
        ta.setSelectionRange(loc.start, loc.end)
        const lineHeight = 19
        const targetScroll = Math.max(0, (loc.line - 4) * lineHeight)
        ta.scrollTop = targetScroll
        if (gutterRef.current) gutterRef.current.scrollTop = targetScroll
      })
    },
    [rawJson, layoutMode],
  )

  const handleNodeMove = React.useCallback(
    (nodeId: string, nextX: number, nextY: number) => {
      setRawJson((prev) => {
        try {
          const obj = JSON.parse(prev) as FlowAtlasSpec
          if (!Array.isArray(obj.nodes)) return prev
          let changed = false
          const nextNodes = obj.nodes.map((n) => {
            if (n.id !== nodeId) return n
            if (n.x === nextX && n.y === nextY) return n
            changed = true
            return { ...n, x: nextX, y: nextY }
          })
          if (!changed) return prev
          const updated = { ...obj, nodes: nextNodes }
          setLastValidSpec(updated)
          return JSON.stringify(updated, null, 2)
        } catch {
          return prev
        }
      })
    },
    [],
  )

  return (
    <div className="fa-spec-editor-shell">
      <div className="fa-spec-editor-toolbar">
        <Inline gap="xs" wrap>
          <Button type="button" size="sm" variant="outline" onClick={handleFormat}>
            <WandSparklesIcon />
            <span>格式化</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={layoutMut.isPending}
            onClick={handleAutoLayout}
            title="调用内置 1D 流程 / 2D 架构自动布局引擎重算全部坐标与连线"
          >
            <LayoutGridIcon />
            <span>{layoutMut.isPending ? "排版中…" : "一键自动排版"}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={validateMut.isPending}
            onClick={handleValidate}
          >
            <CheckCircle2Icon />
            <span>校验 Spec</span>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving || validateMut.isPending}
            onClick={() => void handleSave()}
          >
            <SaveIcon />
            <span>{saving ? "保存中…" : "校验并保存"}</span>
          </Button>
          {validation ? (
            <Badge variant={validation.valid ? "secondary" : "destructive"}>
              {validation.valid
                ? `有效 · ${validation.stats.nodes} 节点 · ${validation.warnings.length} 提示`
                : `${validation.errors.length} 错误`}
            </Badge>
          ) : null}
        </Inline>

        <div className="fa-spec-mode-switch" role="group" aria-label="编辑器视图模式">
          <button
            type="button"
            className={`fa-spec-mode-btn ${layoutMode === "split" ? "is-active" : ""}`}
            aria-pressed={layoutMode === "split"}
            onClick={() => setLayoutMode("split")}
          >
            <Columns2Icon className="size-3.5" />
            <span>分屏</span>
          </button>
          <button
            type="button"
            className={`fa-spec-mode-btn ${layoutMode === "json" ? "is-active" : ""}`}
            aria-pressed={layoutMode === "json"}
            onClick={() => setLayoutMode("json")}
          >
            <Code2Icon className="size-3.5" />
            <span>仅 JSON</span>
          </button>
          <button
            type="button"
            className={`fa-spec-mode-btn ${layoutMode === "canvas" ? "is-active" : ""}`}
            aria-pressed={layoutMode === "canvas"}
            onClick={() => setLayoutMode("canvas")}
          >
            <EyeIcon className="size-3.5" />
            <span>仅画布</span>
          </button>
        </div>
      </div>

      {parsedResult.error ? (
        <div className="fa-bad-box fa-spec-issue-bar" role="alert">
          JSON 解析错误：{parsedResult.error}（右侧画布维持上一次有效预览）
        </div>
      ) : null}

      {validation && (validation.errors.length > 0 || validation.warnings.length > 0) ? (
        <div className="fa-spec-issues-panel">
          {validation.errors.length > 0 ? (
            <div className="fa-bad-box">
              {validation.errors.map((e, i) => (
                <div key={`err-${i}`} className="fa-spec-issue-row">
                  <span>
                    [{e.code}] {e.message}
                  </span>
                  {e.target ? (
                    <button
                      type="button"
                      className="fa-spec-jump-btn"
                      onClick={() => handleJumpToTarget(e.target!)}
                    >
                      定位 {e.target}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          {validation.warnings.length > 0 ? (
            <div className="fa-warn-box">
              {validation.warnings.map((w, i) => (
                <div key={`warn-${i}`} className="fa-spec-issue-row">
                  <span>
                    [{w.code}] {w.message}
                  </span>
                  {w.target ? (
                    <button
                      type="button"
                      className="fa-spec-jump-btn"
                      onClick={() => handleJumpToTarget(w.target!)}
                    >
                      定位 {w.target}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="fa-spec-panes" data-mode={layoutMode}>
        {layoutMode !== "canvas" ? (
          <div className="fa-spec-json-pane">
            <div ref={gutterRef} className="fa-spec-gutter" aria-hidden="true">
              {Array.from({ length: lineCount }, (_, idx) => (
                <div key={idx} className="fa-spec-gutter-ln">
                  {idx + 1}
                </div>
              ))}
            </div>
            <textarea
              ref={textareaRef}
              value={rawJson}
              spellCheck={false}
              onChange={(e) => commitRawJson(e.target.value)}
              onScroll={(e) => {
                if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop
              }}
              onKeyDown={(e) => {
                if (e.key === "Tab") {
                  e.preventDefault()
                  const ta = e.currentTarget
                  const start = ta.selectionStart
                  const end = ta.selectionEnd
                  const next = `${rawJson.slice(0, start)}  ${rawJson.slice(end)}`
                  commitRawJson(next)
                  window.requestAnimationFrame(() => {
                    ta.setSelectionRange(start + 2, start + 2)
                  })
                }
              }}
              className="fa-spec-textarea"
              aria-label="Flow Atlas Spec JSON"
            />
          </div>
        ) : null}

        {layoutMode !== "json" ? (() => {
          const isWideMatrix =
            previewSpec.meta?.diagramType === "matrix" ||
            (Boolean(previewSpec.matrix) && (!previewSpec.nodes || previewSpec.nodes.length === 0))
          return (
            <div className="fa-spec-preview-pane">
              <div className="fa-spec-preview-hint">
                <span>
                  {isWideMatrix
                    ? "实时宽表矩阵预览 · 修改左侧 JSON 即时刷新右侧逻辑宽表与转换桥"
                    : "实时画布预览 · 可直接拖拽节点微调坐标（12px 网格吸附并回写左侧 JSON）"}
                </span>
              </div>
              <div className="fa-spec-preview-canvas">
                {isWideMatrix ? (
                  <WideMatrixViewer
                    spec={previewSpec}
                    resolvedItems={resolvedItems}
                    drillDownFlows={drillDownFlows}
                    compact={layoutMode === "split"}
                  />
                ) : (
                  <FlowAtlasViewer
                    spec={previewSpec}
                    resolvedItems={resolvedItems}
                    drillDownFlows={drillDownFlows}
                    initialFocusNodeId={focusTarget}
                    compact={layoutMode === "split"}
                    editable
                    onNodeMove={handleNodeMove}
                  />
                )}
              </div>
            </div>
          )
        })() : null}
      </div>
    </div>
  )
}
