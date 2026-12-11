import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { SparklesIcon } from "lucide-react"
import { useConfirm } from "@/components/blocks/confirm"
import { Num } from "@/components/blocks/format"
import { notify } from "@/components/blocks/notify"
import { ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { Actions, Stack } from "@/components/blocks/surfaces"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { getSpaceRules, updateSpaceRules } from "@/lib/api"

export const SPACE_RULES_TEMPLATE = `## 本空间专属术语与标签

- （例如：固定专名写法、缩写对照、本空间专属标签词表）

## 本空间页面与目录差异约定

- （仅填写相对系统内置规范的补充或例外，例如固定顶层域映射或额外章节）

## 本空间禁写边界与隔离例外

- （例如：禁止收录的话题、跨空间脱敏边界或历史只读封存目录）
`

export const SPACE_PURPOSE_TEMPLATE = `收录范围：（一句话说明本空间的核心主题与主要内容）

- **收录**：...
- **不收录**：...
- **核心主题域**：...
`

interface SpaceRulesEditorDialogProps {
  spaceId: string | null
  spaceName?: string | undefined
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: (() => void | Promise<void>) | undefined
}

function runeCount(text: string): number {
  return [...text].length
}

export function SpaceRulesEditorDialog({
  spaceId,
  spaceName,
  open,
  onOpenChange,
  onSaved,
}: SpaceRulesEditorDialogProps) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const rulesQuery = useQuery({
    queryKey: ["space-rules", spaceId ?? ""],
    queryFn: () => getSpaceRules(spaceId!),
    enabled: open && Boolean(spaceId),
  })

  const [draft, setDraft] = React.useState<{
    spaceId: string
    purpose: string
    rules: string
    supplement: string
  } | null>(null)

  const activeDraft = draft && draft.spaceId === spaceId ? draft : null
  const purpose = activeDraft?.purpose ?? rulesQuery.data?.purpose ?? ""
  const rules = activeDraft?.rules ?? rulesQuery.data?.rules ?? ""
  const supplement = activeDraft?.supplement ?? rulesQuery.data?.rules_supplement ?? ""

  const purposeLimit = rulesQuery.data?.rule_limits?.purpose ?? 4000
  const rulesLimit = rulesQuery.data?.rule_limits?.rules ?? 8000
  const purposeLen = runeCount(purpose)
  const rulesLen = runeCount(rules)
  const overLimit = purposeLen > purposeLimit || rulesLen > rulesLimit

  const updateDraft = (patch: Partial<{ purpose: string; rules: string; supplement: string }>) => {
    if (!spaceId) return
    setDraft({
      spaceId,
      purpose: patch.purpose ?? purpose,
      rules: patch.rules ?? rules,
      supplement: patch.supplement ?? supplement,
    })
  }

  const applyTemplateSafely = async (field: "purpose" | "rules", template: string, label: string) => {
    const current = field === "purpose" ? purpose : rules
    if (current.trim()) {
      const ok = await confirm({
        title: `覆盖当前${label}`,
        description: `当前${label}已有内容，填入模板将替换全部现有文本。确定要覆盖吗？`,
        confirmLabel: "覆盖填入",
        destructive: true,
      })
      if (!ok) return
    }
    updateDraft(field === "purpose" ? { purpose: template } : { rules: template })
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) setDraft(null)
    onOpenChange(nextOpen)
  }

  const save = useMutation({
    mutationFn: () => {
      if (!spaceId) throw new Error("未选择空间")
      return updateSpaceRules(spaceId, {
        purpose,
        rules,
        ...(supplement.trim() || rulesQuery.data?.rules_supplement?.trim()
          ? { rules_supplement: supplement }
          : {}),
      })
    },
    onSuccess: async () => {
      notify.success("空间规则已保存")
      setDraft(null)
      onOpenChange(false)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["space-rules", spaceId ?? ""] }),
        queryClient.invalidateQueries({ queryKey: ["rule-files"] }),
        queryClient.invalidateQueries({ queryKey: ["spaces"] }),
      ])
      await onSaved?.()
    },
    onError: (error) => notify.error(error, "保存空间规则失败"),
  })

  const displayLabel = spaceName ? `${spaceName}（${spaceId ?? ""}）` : (spaceId ?? "")

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>编辑空间设置：{displayLabel}</DialogTitle>
          <DialogDescription>
            双树金字塔、中文目录名、页面模板、内容忠实性与凭据脱敏已由系统内置保障；此处仅填写本空间的定位边界与专属差异约定。清空并保存即恢复默认。
          </DialogDescription>
        </DialogHeader>
        {rulesQuery.isLoading ? (
          <RowsSkeleton rows={4} />
        ) : rulesQuery.isError ? (
          <ErrorState error={rulesQuery.error} onRetry={() => void rulesQuery.refetch()} />
        ) : (
          <Stack gap="md">
            <Stack gap="xs">
              <Actions align="between">
                <Label htmlFor="space-rule-purpose">空间定位与收录边界（Purpose，纯 Markdown）</Label>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => void applyTemplateSafely("purpose", SPACE_PURPOSE_TEMPLATE, "空间定位与收录边界")}
                >
                  <SparklesIcon />
                  填入示例
                </Button>
              </Actions>
              <Textarea
                id="space-rule-purpose"
                aria-label="研究目标与收录边界"
                className="min-h-28 font-mono text-xs break-words field-sizing-fixed"
                placeholder="例如：收录跨项目通用的开发工具链经验（覆盖 dev-tools、git-operations 等域）；不收录具体业务项目的私有配置。"
                value={purpose}
                onChange={(event) => updateDraft({ purpose: event.target.value })}
              />
              <Actions align="between">
                <p className="text-xs text-muted-foreground">
                  只写本空间收什么、不收什么与核心领域划分，无需写 YAML frontmatter 或通用目录规则。
                </p>
                <span className={`font-mono text-xs ${purposeLen > purposeLimit ? "text-destructive" : "text-muted-foreground"}`}>
                  <Num value={purposeLen} /> / <Num value={purposeLimit} />
                </span>
              </Actions>
            </Stack>
            <Stack gap="xs">
              <Actions align="between">
                <Label htmlFor="space-rule-body">空间专属规则（差异与补充，可选留空）</Label>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => void applyTemplateSafely("rules", SPACE_RULES_TEMPLATE, "空间专属规则")}
                >
                  <SparklesIcon />
                  填入示例
                </Button>
              </Actions>
              <Textarea
                id="space-rule-body"
                aria-label="空间规则"
                className="min-h-48 font-mono text-xs break-words field-sizing-fixed"
                placeholder="留空即完全遵循系统内置规范与全局规则；仅补充本空间专属术语表、专属标签、模板差异或例外。"
                value={rules}
                onChange={(event) => updateDraft({ rules: event.target.value })}
              />
              <Actions align="between">
                <p className="text-xs text-muted-foreground">
                  Markdown 格式，保存后立即对 API / MCP 外部 Agent 与内置摄取、评审、聚类、对话生效。
                </p>
                <span className={`font-mono text-xs ${rulesLen > rulesLimit ? "text-destructive" : "text-muted-foreground"}`}>
                  <Num value={rulesLen} /> / <Num value={rulesLimit} />
                </span>
              </Actions>
            </Stack>
            {supplement.trim() ? (
              <Stack gap="xs">
                <Actions align="between">
                  <Label htmlFor="space-rule-supplement">历史补充规则（已弃用，建议合并后清空）</Label>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const merged = [rules.trim(), supplement.trim()].filter(Boolean).join("\n\n")
                      updateDraft({ rules: merged, supplement: "" })
                    }}
                  >
                    合并到空间规则并清空
                  </Button>
                </Actions>
                <Textarea
                  id="space-rule-supplement"
                  aria-label="历史补充规则"
                  className="min-h-20 font-mono text-xs break-words field-sizing-fixed"
                  value={supplement}
                  onChange={(event) => updateDraft({ supplement: event.target.value })}
                />
              </Stack>
            ) : null}
          </Stack>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>取消</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || rulesQuery.isLoading || overLimit}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
