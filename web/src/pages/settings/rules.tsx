import * as React from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { PencilIcon } from "lucide-react"
import { notify } from "@/components/blocks/notify"
import { ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { Panel, Section, Stack } from "@/components/blocks/surfaces"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { getWorkspaceRuleFiles, updateWorkspaceRuleFiles } from "@/lib/api"
import { useAuth } from "@/context/auth-context"

export function RulesSection() {
  const { activeSpaceId } = useAuth()
  const ruleFiles = useQuery({
    queryKey: ["rule-files", activeSpaceId],
    queryFn: getWorkspaceRuleFiles,
  })
  const [draft, setDraft] = React.useState<{ purpose: string; rules: string } | null>(null)
  const [open, setOpen] = React.useState(false)
  const purpose = draft?.purpose ?? ruleFiles.data?.purpose ?? ruleFiles.data?.purpose_preview ?? ""
  const rules = draft?.rules ?? ruleFiles.data?.rules ?? ruleFiles.data?.rules_preview ?? ""
  const savedPurpose = ruleFiles.data?.purpose ?? ruleFiles.data?.purpose_preview ?? ""
  const savedRules = ruleFiles.data?.rules ?? ruleFiles.data?.rules_preview ?? ""

  const save = useMutation({
    mutationFn: () => updateWorkspaceRuleFiles({
      ...(purpose.trim() !== "" ? { purpose } : {}),
      ...(rules.trim() !== "" ? { rules } : {}),
    }),
    onSuccess: async () => {
      notify.success("知识库规则已保存")
      setOpen(false)
      setDraft(null)
      await ruleFiles.refetch()
    },
    onError: (error) => notify.error(error, "保存失败"),
  })

  return (
    <Section
      size="lg"
      gap="lg"
      title="知识库规则"
      description="研究目标与全局规则保存在数据库中，参与当前空间的摄入、对话与整理提示词。"
      actions={
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          <PencilIcon />
          编辑规则
        </Button>
      }
    >
      {ruleFiles.isError ? (
        <ErrorState error={ruleFiles.error} onRetry={() => void ruleFiles.refetch()} />
      ) : ruleFiles.isLoading ? (
        <RowsSkeleton rows={4} />
      ) : (
        <Stack gap="md">
          <Panel
            title="研究目标（Purpose）"
            description="说明该空间的核心主题与收录范围，帮助 Agent 把握归类方向。"
          >
            {savedPurpose.trim() ? (
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/85">
                {savedPurpose}
              </pre>
            ) : (
              <p className="text-xs text-muted-foreground">尚未填写研究目标，点击右上角「编辑规则」补充。</p>
            )}
          </Panel>
          <Panel
            title="全局规则（Rules）"
            description="约定写作风格、目录组织与校验要求，参与摄入、对话与整理提示词。"
          >
            {savedRules.trim() ? (
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/85">
                {savedRules}
              </pre>
            ) : (
              <p className="text-xs text-muted-foreground">尚未填写全局规则，点击右上角「编辑规则」补充。</p>
            )}
          </Panel>
        </Stack>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>编辑知识库规则</DialogTitle>
            <DialogDescription>研究目标与全局规则保存在数据库中，保存后立即作用于后续摄入与对话。</DialogDescription>
          </DialogHeader>
          <Stack gap="md">
            <Stack gap="xs">
              <Label htmlFor="rule-purpose">研究目标（Purpose）</Label>
              <Textarea id="rule-purpose" className="min-h-32 font-mono text-xs break-words field-sizing-fixed" value={purpose} onChange={(event) => setDraft({ purpose: event.target.value, rules })} />
              <p className="text-xs text-muted-foreground">
                说明该空间的核心主题与收录范围，帮助 Agent 把握归类方向。
              </p>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="rule-global">全局规则（Rules）</Label>
              <Textarea id="rule-global" className="min-h-32 font-mono text-xs break-words field-sizing-fixed" value={rules} onChange={(event) => setDraft({ purpose, rules: event.target.value })} />
              <p className="text-xs text-muted-foreground">
                约定写作风格、目录组织与校验要求，参与摄入、对话与整理提示词。
              </p>
            </Stack>
          </Stack>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>取消</Button>
            <Button onClick={() => save.mutate()} disabled={save.isPending}>保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  )
}
