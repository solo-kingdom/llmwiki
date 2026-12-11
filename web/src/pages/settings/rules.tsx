import * as React from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ArrowRightIcon, PencilIcon, SparklesIcon } from "lucide-react"
import { Navigate, useSearchParams } from "react-router"
import { useConfirm } from "@/components/blocks/confirm"
import { Num } from "@/components/blocks/format"
import { notify } from "@/components/blocks/notify"
import { AppLink } from "@/components/blocks/router"
import { RowsSkeleton } from "@/components/blocks/state-boundary"
import { Actions, Inline, Panel, Rows, Section, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useApp } from "@/context/app-context"
import { useAuth } from "@/context/auth-context"
import { updateSettings } from "@/lib/api"
import { SettingRow } from "./shared"

export { SpaceRulesEditorDialog, SPACE_RULES_TEMPLATE, SPACE_PURPOSE_TEMPLATE } from "@/components/space-rules-editor-dialog"

const MAX_GLOBAL_RULES_LEN = 8000

export const GLOBAL_RULES_TEMPLATE = `## 实例通用偏好

- **凭据引用方式**：涉及密钥或令牌时仅记录密钥管理键名，不出现明文或带认证段 URI
- **路径与时间写法**：代码与本机路径使用规范相对路径，日期统一采用 YYYY-MM-DD
- **统一写作口吻**：保持结论先行、短句直述，保留专有名词与命令原文
`

function GlobalRulesEditorDialog({
  initialValue,
  open,
  onOpenChange,
  onSaved,
}: {
  initialValue: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => Promise<void>
}) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const [draft, setDraft] = React.useState<string | null>(null)
  const value = draft ?? initialValue
  const valueLen = [...value].length
  const overLimit = valueLen > MAX_GLOBAL_RULES_LEN

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) setDraft(null)
    onOpenChange(nextOpen)
  }

  const handleApplyTemplate = async () => {
    if (value.trim()) {
      const ok = await confirm({
        title: "覆盖当前全局通用规则",
        description: "当前全局通用规则已有内容，填入示例将替换现有全部文本。确定要覆盖吗？",
        confirmLabel: "覆盖填入",
        destructive: true,
      })
      if (!ok) return
    }
    setDraft(GLOBAL_RULES_TEMPLATE)
  }

  const save = useMutation({
    mutationFn: () => updateSettings({ global_rules: value }),
    onSuccess: async () => {
      notify.success("全局通用规则已保存")
      setDraft(null)
      onOpenChange(false)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["settings"] }),
        queryClient.invalidateQueries({ queryKey: ["space-rules"] }),
        queryClient.invalidateQueries({ queryKey: ["rule-files"] }),
      ])
      await onSaved()
    },
    onError: (error) => notify.error(error, "保存全局通用规则失败"),
  })

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>编辑全局通用规则（L1）</DialogTitle>
          <DialogDescription>
            放置本实例所有空间共同遵守的团队/个人习惯（如路径与日期格式、外部工具引用习惯、统一口吻）；系统已内置双树金字塔、中文目录名、页面模板与凭据脱敏，无需在此重复。
          </DialogDescription>
        </DialogHeader>
        <Stack gap="xs">
          <Actions align="between">
            <Label htmlFor="global-rules-body">全局通用规则（Markdown，可选留空）</Label>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => void handleApplyTemplate()}
            >
              <SparklesIcon />
              填入示例
            </Button>
          </Actions>
          <Textarea
            id="global-rules-body"
            aria-label="全局通用规则"
            className="min-h-60 font-mono text-xs break-words field-sizing-fixed"
            placeholder="留空即仅使用系统内置规范；可填写跨空间共享的个人/团队写作偏好、路径或引用习惯（支持 Markdown）"
            value={value}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Actions align="between">
            <p className="text-xs text-muted-foreground">
              保存后立即对所有空间的外部 Agent（space_rules / guide）与内置摄取、评审、聚类、对话生效。
            </p>
            <span className={`font-mono text-xs ${overLimit ? "text-destructive" : "text-muted-foreground"}`}>
              <Num value={valueLen} /> / <Num value={MAX_GLOBAL_RULES_LEN} />
            </span>
          </Actions>
        </Stack>
        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>取消</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || overLimit}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function RulesSection() {
  const { settings, refresh } = useApp()
  const { activeSpace, activeSpaceId } = useAuth()
  const [searchParams] = useSearchParams()
  const [open, setOpen] = React.useState(false)

  // Preserve compatibility for old bookmarks like /settings/rules?space=<id>.
  const querySpace = searchParams.get("space")?.trim() || ""
  if (querySpace) {
    return <Navigate to={`/space/settings?space=${encodeURIComponent(querySpace)}&tab=rules`} replace />
  }

  if (settings === undefined) return <RowsSkeleton rows={4} />

  const savedGlobalRules = settings.global_rules ?? ""
  const hasGlobalRules = savedGlobalRules.trim().length > 0

  return (
    <Stack gap="lg">
      <Section
        size="lg"
        gap="lg"
        title="全局通用规则（L1）"
        description="本实例所有空间共享的个人/团队习惯；叠加在系统内置规范（L0）之上、空间差异规则（L2）之前，无需重复填写系统已内置的目录、模板与脱敏规范。"
        actions={
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
            <PencilIcon />
            编辑全局规则
          </Button>
        }
      >
        <Stack gap="md">
          <Panel
            title="生效范围：全部知识空间"
            description="Agent 通过 GET /api/v1/spaces/{id}/rules 或 MCP 工具 space_rules 读取任一空间时，会按「系统内置规范 → 全局通用规则 → 空间定位与差异规则」依次叠加生效。"
          >
            <Stack gap="xs">
              <Inline gap="xs" wrap>
                <Badge variant={hasGlobalRules ? "secondary" : "outline"}>
                  {hasGlobalRules ? "已启用全局通用规则" : "未配置（直接使用系统内置规范）"}
                </Badge>
                <Badge variant="outline">作用范围：所有空间</Badge>
              </Inline>
              <p className="text-xs text-muted-foreground">
                新建空间默认留空专属规则并直接继承系统内置规范与此处全局规则；仅需在各空间的「空间设置」中维护收录范围与空间差异约定。
              </p>
            </Stack>
          </Panel>

          <Panel
            title="全局通用规则正文"
            description="跨空间一致的实例级偏好（如凭据键名写法、路径与日期约定、统一口吻）。"
          >
            {hasGlobalRules ? (
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/85">
                {savedGlobalRules}
              </pre>
            ) : (
              <p className="text-xs text-muted-foreground">
                当前未配置实例级全局规则，所有空间默认遵循系统内置规范。如需统一实例偏好，可点击右上角「编辑全局规则」。
              </p>
            )}
          </Panel>
        </Stack>
      </Section>

      <Section
        size="lg"
        gap="lg"
        title="各空间专属设置（L2）"
        description="每个空间的定位与收录边界（Purpose）、空间差异规则及写入策略均在「空间设置」中独立维护。"
      >
        <Panel padding="none">
          <Rows label="当前空间规则入口">
            <SettingRow
              label={`当前空间：${activeSpace?.name ?? activeSpaceId}`}
              description="查看系统内置规范摘要，并编辑当前空间的定位边界、差异规则与写入策略。"
              control={
                <Button size="sm" variant="outline" asChild>
                  <AppLink to="/space/settings?tab=rules">
                    前往空间设置
                    <ArrowRightIcon />
                  </AppLink>
                </Button>
              }
            />
          </Rows>
        </Panel>
      </Section>

      <GlobalRulesEditorDialog
        initialValue={savedGlobalRules}
        open={open}
        onOpenChange={setOpen}
        onSaved={refresh}
      />
    </Stack>
  )
}
