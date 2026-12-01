import * as React from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { AlertTriangleIcon, ShieldCheckIcon } from "lucide-react"
import { notify } from "@/components/blocks/notify"
import { Actions, Inline, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { useAuth } from "@/context/auth-context"
import { promoteDocument } from "@/lib/api"
import type { PromoteFinding } from "@/types"

export interface PromoteTargetDoc {
  id: string
  title: string
  relative_path: string
}

export function PromoteDialog({
  open,
  onOpenChange,
  doc,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  doc: PromoteTargetDoc | null
}) {
  const { visibleSpaces, activeSpaceId } = useAuth()
  if (!open || !doc) return null
  return (
    <PromoteDialogBody
      key={`${doc.id}:${activeSpaceId}`}
      open={open}
      onOpenChange={onOpenChange}
      doc={doc}
      visibleSpaces={visibleSpaces}
      activeSpaceId={activeSpaceId}
    />
  )
}

function PromoteDialogBody({
  open,
  onOpenChange,
  doc,
  visibleSpaces,
  activeSpaceId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  doc: PromoteTargetDoc
  visibleSpaces: ReturnType<typeof useAuth>["visibleSpaces"]
  activeSpaceId: string
}) {
  const queryClient = useQueryClient()

  const candidateTargets = React.useMemo(
    () =>
      visibleSpaces
        .filter((s) => s.id !== activeSpaceId && (s.role === "rw" || s.role === "admin"))
        .sort((a, b) => (a.kind === "shared" && b.kind !== "shared" ? -1 : a.id.localeCompare(b.id))),
    [visibleSpaces, activeSpaceId],
  )

  const [targetSpaceId, setTargetSpaceId] = React.useState(() => candidateTargets[0]?.id ?? "")
  const [targetPath, setTargetPath] = React.useState(() => doc.relative_path || "")
  const [useLlm, setUseLlm] = React.useState(false)
  const [sanitizedTitle, setSanitizedTitle] = React.useState("")
  const [sanitizedContent, setSanitizedContent] = React.useState("")
  const [findings, setFindings] = React.useState<PromoteFinding[]>([])
  const [blockedReasons, setBlockedReasons] = React.useState<string[]>([])
  const [hasPreview, setHasPreview] = React.useState(false)
  const [applyError, setApplyError] = React.useState("")

  const previewMut = useMutation({
    mutationFn: () => {
      if (!doc || !targetSpaceId) throw new Error("请选择目标空间")
      return promoteDocument(doc.id, {
        target_space_id: targetSpaceId,
        target_path: targetPath.trim() || undefined,
        mode: "preview",
        use_llm_sanitize: useLlm,
      })
    },
    onSuccess: (res) => {
      setTargetPath(res.suggested_path)
      setSanitizedTitle(res.sanitized_title)
      setSanitizedContent(res.sanitized_content)
      setFindings(res.findings)
      setBlockedReasons(res.blocked_reasons)
      setHasPreview(true)
      setApplyError("")
    },
    onError: (err: Error) => notify.error(err, "生成脱敏预览失败"),
  })

  const applyMut = useMutation({
    mutationFn: () => {
      if (!doc || !targetSpaceId) throw new Error("请选择目标空间")
      return promoteDocument(doc.id, {
        target_space_id: targetSpaceId,
        target_path: targetPath.trim() || undefined,
        mode: "apply",
        title: sanitizedTitle.trim() || undefined,
        content_override: sanitizedContent,
      })
    },
    onSuccess: async (res) => {
      notify.success(`已提炼到空间 ${res.target_space_id}（${res.document.relative_path}）`)
      await queryClient.invalidateQueries({ queryKey: ["documents"] })
      await queryClient.invalidateQueries({ queryKey: ["wiki-tree"] })
      onOpenChange(false)
    },
    onError: (err: Error) => {
      setApplyError(err.message)
      notify.error(err, "提炼写入失败")
    },
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>提炼到共享空间</DialogTitle>
          <DialogDescription>
            自动扫描密钥、内网标识与空间脱敏词，单向写入目标空间且不保留私有反向引用。
          </DialogDescription>
        </DialogHeader>

        <Stack gap="md">
          <Inline gap="sm">
            <span className="text-sm font-medium">目标空间</span>
            <Select value={targetSpaceId} onValueChange={setTargetSpaceId}>
              <SelectTrigger aria-label="提炼目标空间">
                <SelectValue placeholder="选择可写目标空间" />
              </SelectTrigger>
              <SelectContent>
                {candidateTargets.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name} ({s.id})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Inline>

          <Input
            aria-label="目标路径"
            placeholder="wiki/topic/page.md"
            value={targetPath}
            onChange={(e) => setTargetPath(e.target.value)}
          />

          <Actions align="between">
            <span className="text-sm">使用默认模型做二次泛化清洗</span>
            <Switch checked={useLlm} onCheckedChange={setUseLlm} aria-label="启用模型泛化" />
          </Actions>

          <Inline>
            <Button
              type="button"
              variant="outline"
              onClick={() => previewMut.mutate()}
              disabled={!doc || !targetSpaceId || previewMut.isPending}
            >
              <ShieldCheckIcon />
              {previewMut.isPending ? "扫描脱敏中…" : "生成脱敏预览"}
            </Button>
          </Inline>

          {hasPreview ? (
            <Stack gap="sm">
              {findings.length > 0 ? (
                <Inline gap="xs" wrap>
                  {findings.map((f, idx) => (
                    <Badge key={idx} variant={f.severity === "block" ? "destructive" : "secondary"}>
                      {f.type} · L{f.line} · {f.match_masked}
                    </Badge>
                  ))}
                </Inline>
              ) : (
                <span className="text-xs text-muted-foreground">未发现敏感项命中</span>
              )}
              {blockedReasons.length > 0 ? (
                <Inline gap="xs">
                  <AlertTriangleIcon className="llmwiki-tone-amber" />
                  <span className="text-xs text-muted-foreground">
                    已在预览中脱敏：{blockedReasons.join("；")}
                  </span>
                </Inline>
              ) : null}
              <Input
                aria-label="脱敏后标题"
                value={sanitizedTitle}
                onChange={(e) => setSanitizedTitle(e.target.value)}
              />
              <Textarea
                aria-label="脱敏后正文"
                className="llmwiki-promote-textarea"
                value={sanitizedContent}
                onChange={(e) => setSanitizedContent(e.target.value)}
              />
            </Stack>
          ) : null}

          {applyError ? (
            <p role="alert" className="text-xs text-destructive">
              {applyError}
            </p>
          ) : null}
        </Stack>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button
            onClick={() => applyMut.mutate()}
            disabled={!hasPreview || !targetSpaceId || applyMut.isPending}
          >
            {applyMut.isPending ? "写入中…" : "确认提炼到目标空间"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
