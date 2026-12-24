import * as React from "react"
import { useMutation } from "@tanstack/react-query"
import { CheckCircle2Icon, LayoutGridIcon, SaveIcon } from "lucide-react"
import { notify } from "@/components/blocks/notify"
import { Inline } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { layoutMirrorCanvas } from "@/lib/api"
import type { CanvasModulePayload, CanvasValidationResponse } from "@/types"

export interface FreeCanvasSpecEditorProps {
  itemId: string
  itemSlug: string
  payload: CanvasModulePayload
  saving?: boolean
  onSave: (nextPayload: CanvasModulePayload) => Promise<void> | void
}

export function FreeCanvasSpecEditor({
  itemId,
  itemSlug,
  payload,
  saving = false,
  onSave,
}: FreeCanvasSpecEditorProps) {
  const [rawJson, setRawJson] = React.useState(() => JSON.stringify(payload, null, 2))
  const [validation, setValidation] = React.useState<CanvasValidationResponse | null>(null)

  const parsedResult = React.useMemo(() => {
    try {
      const obj = JSON.parse(rawJson) as unknown
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
        return { value: null, error: "JSON 顶层必须是对象" }
      }
      return { value: obj as CanvasModulePayload, error: null }
    } catch (err) {
      return { value: null, error: err instanceof Error ? err.message : "JSON 格式错误" }
    }
  }, [rawJson])

  const layoutMut = useMutation({
    mutationFn: (parsed: unknown) =>
      layoutMirrorCanvas(parsed, { force: true, selfId: itemId, selfSlug: itemSlug }),
    onSuccess: (res) => {
      setRawJson(JSON.stringify(res.payload, null, 2))
      setValidation(res.validation)
      notify.success("已按服务端引擎完成自由画布自动排布与校验")
    },
    onError: (err: Error) => notify.error(err, "自动排布失败"),
  })

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
        <Inline gap="xs">
          {parsedResult.error ? (
            <Badge variant="destructive">JSON 语法错误</Badge>
          ) : validation ? (
            <Badge variant={validation.valid ? "secondary" : "destructive"}>
              {validation.valid
                ? `校验通过 · ${validation.stats.nodes} 节点 / ${validation.stats.edges} 连线`
                : `${validation.errors.length} 错误`}
            </Badge>
          ) : (
            <Badge variant="outline">JSON 格式有效</Badge>
          )}
        </Inline>
        <Inline gap="xs">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!parsedResult.value || layoutMut.isPending}
            onClick={() => parsedResult.value && layoutMut.mutate(parsedResult.value)}
          >
            <LayoutGridIcon />
            <span>{layoutMut.isPending ? "排布中…" : "自动排布并校验"}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!parsedResult.value || saving}
            onClick={() => parsedResult.value && void onSave(parsedResult.value)}
          >
            <SaveIcon />
            <span>{saving ? "保存中…" : "保存 JSON"}</span>
          </Button>
        </Inline>
      </div>

      {parsedResult.error ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {parsedResult.error}
        </div>
      ) : null}

      {validation && validation.errors.length > 0 ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {validation.errors.map((e, i) => (
            <div key={i}>
              [{e.code}] {e.message}
            </div>
          ))}
        </div>
      ) : validation?.valid ? (
        <div className="flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
          <CheckCircle2Icon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
          <span>结构、防自引与脱敏校验均已通过。</span>
        </div>
      ) : null}

      <textarea
        value={rawJson}
        onChange={(e) => setRawJson(e.target.value)}
        spellCheck={false}
        aria-label="自由画布 JSON 源码"
        className="min-h-0 flex-1 resize-none rounded-xl border border-border bg-card p-3 font-mono text-xs leading-relaxed text-foreground outline-none focus:border-primary"
      />
    </div>
  )
}
