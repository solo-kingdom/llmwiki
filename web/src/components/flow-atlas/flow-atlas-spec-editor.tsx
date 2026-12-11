import * as React from "react"
import { useMutation } from "@tanstack/react-query"
import { CheckCircle2Icon, LayoutGridIcon, SaveIcon, WandSparklesIcon } from "lucide-react"
import { notify } from "@/components/blocks/notify"
import { Inline, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { layoutMirrorFlowSpec, validateMirrorFlowSpec } from "@/lib/api"
import type { FlowAtlasSpec, FlowValidationResponse } from "@/types"

export interface FlowAtlasSpecEditorProps {
  spec: FlowAtlasSpec
  category?: "architecture" | "flows"
  markdownBody?: string
  saving?: boolean
  onSave: (nextSpec: FlowAtlasSpec) => Promise<void> | void
}

export function FlowAtlasSpecEditor({
  spec,
  category,
  markdownBody,
  saving = false,
  onSave,
}: FlowAtlasSpecEditorProps) {
  const [rawJson, setRawJson] = React.useState(() => JSON.stringify(spec, null, 2))
  const [parseError, setParseError] = React.useState<string | null>(null)
  const [validation, setValidation] = React.useState<FlowValidationResponse | null>(null)

  const layoutMut = useMutation({
    mutationFn: (parsed: unknown) =>
      layoutMirrorFlowSpec(parsed, {
        ...(category ? { category } : {}),
        force: true,
      }),
    onSuccess: (res) => {
      setRawJson(JSON.stringify(res.spec, null, 2))
      setValidation(res.validation)
      notify.success(
        `已重新自动布局（${res.spec.meta.diagramType === "architecture" ? "2D 架构" : "1D 流程"} · ${res.spec.meta.width}×${res.spec.meta.height}）`,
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

  const parseCurrent = (): FlowAtlasSpec | null => {
    try {
      const obj = JSON.parse(rawJson) as FlowAtlasSpec
      setParseError(null)
      return obj
    } catch (err) {
      setParseError(err instanceof Error ? err.message : "JSON 格式错误")
      return null
    }
  }

  const handleFormat = () => {
    const obj = parseCurrent()
    if (!obj) return
    setRawJson(JSON.stringify(obj, null, 2))
  }

  const handleAutoLayout = () => {
    const obj = parseCurrent()
    if (!obj) return
    layoutMut.mutate(obj)
  }

  const handleValidate = () => {
    const obj = parseCurrent()
    if (!obj) return
    validateMut.mutate(obj)
  }

  const handleSave = async () => {
    const obj = parseCurrent()
    if (!obj) return
    const res = await validateMut.mutateAsync(obj)
    if (!res.valid) return
    await onSave(obj)
  }

  return (
    <Stack gap="sm" grow>
      <Inline gap="xs">
        <Button type="button" size="sm" variant="outline" onClick={handleFormat}>
          <WandSparklesIcon />
          <span>格式化 JSON</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={layoutMut.isPending}
          onClick={handleAutoLayout}
        >
          <LayoutGridIcon />
          <span>{layoutMut.isPending ? "布局中…" : "自动布局"}</span>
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

      {parseError ? <div className="fa-bad-box">JSON 解析错误：{parseError}</div> : null}

      {validation && validation.errors.length > 0 ? (
        <div className="fa-bad-box">
          {validation.errors.map((e, i) => (
            <div key={i}>
              [{e.code}] {e.message}
            </div>
          ))}
        </div>
      ) : null}

      {validation && validation.warnings.length > 0 ? (
        <div className="fa-warn-box">
          {validation.warnings.map((w, i) => (
            <div key={i}>
              [{w.code}] {w.message}
            </div>
          ))}
        </div>
      ) : null}

      <Textarea
        value={rawJson}
        onChange={(e) => setRawJson(e.target.value)}
        rows={24}
        className="field-sizing-fixed min-h-[420px] flex-1 resize-y font-mono text-xs"
        aria-label="Flow Atlas Spec JSON"
      />
    </Stack>
  )
}
