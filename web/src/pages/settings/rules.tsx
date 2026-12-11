import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowRightIcon, PencilIcon, SparklesIcon } from "lucide-react"
import { Navigate, useSearchParams } from "react-router"
import { notify } from "@/components/blocks/notify"
import { AppLink } from "@/components/blocks/router"
import { ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { Actions, Inline, Panel, Rows, Section, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useApp } from "@/context/app-context"
import { useAuth } from "@/context/auth-context"
import { getSpaceRules, updateSettings, updateSpaceRules } from "@/lib/api"
import { SettingRow } from "./shared"

export const GLOBAL_RULES_TEMPLATE = `## 通用写入原则

- 写入前先查重，已有同主题页面优先局部更新（PATCH）而非新建重复页
- 正文采用金字塔结构：先写结论与适用范围，再写核心要点，最后写证据与细节
- 关键论断需标注来源（档案路径或 [[wikilink]]），不确定内容写入 Open Questions

## 通用目录与命名规范

- 目录按「知识域 → 子域 → 专题」2–4 级英文 kebab-case 路径组织，简体中文名词填在 display_name
- 优先复用已有目录；新建目录须写清「收什么 / 不收什么」边界说明
- 页面类型写入 frontmatter \`type\`，知识/经验/踩坑归入 \`tags\`，不以类型词建顶层目录
- 标题使用规范中文（专有名词保留 canonical 原文），旧称/缩写写入 \`aliases\`

## 通用隐私与脱敏红线

- 严禁明文写入密码、Token、API Key、私钥或内部凭据（统一写 \`<REDACTED>\`）
`

export const SPACE_RULES_TEMPLATE = `## 本空间写入约定

- （补充本空间特有的页面模板、必填章节或复审要求）

## 本空间目录与术语约定

- （补充本空间的固定知识域目录映射、专属术语表与标签约定）

## 本空间禁写边界与隔离约束

- （补充本空间禁止收录的话题、额外脱敏词或跨空间隔离约束）
`

interface SpaceRulesEditorDialogProps {
  spaceId: string | null
  spaceName?: string | undefined
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: (() => void | Promise<void>) | undefined
}

export function SpaceRulesEditorDialog({
  spaceId,
  spaceName,
  open,
  onOpenChange,
  onSaved,
}: SpaceRulesEditorDialogProps) {
  const queryClient = useQueryClient()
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

  const updateDraft = (patch: Partial<{ purpose: string; rules: string; supplement: string }>) => {
    if (!spaceId) return
    setDraft({
      spaceId,
      purpose: patch.purpose ?? purpose,
      rules: patch.rules ?? rules,
      supplement: patch.supplement ?? supplement,
    })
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
        rules_supplement: supplement,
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
          <DialogTitle>编辑空间规则：{displayLabel}</DialogTitle>
          <DialogDescription>
            配置该空间的写入规则、文档组织规则与研究目标；Agent（MCP / API / 内置摄取与对话）在写入本空间前必读并遵循。清空文本框并保存即可清除对应字段。
          </DialogDescription>
        </DialogHeader>
        {rulesQuery.isLoading ? (
          <RowsSkeleton rows={4} />
        ) : rulesQuery.isError ? (
          <ErrorState error={rulesQuery.error} onRetry={() => void rulesQuery.refetch()} />
        ) : (
          <Stack gap="md">
            <Stack gap="xs">
              <Label htmlFor="space-rule-purpose">研究目标与收录边界（Purpose）</Label>
              <Textarea
                id="space-rule-purpose"
                aria-label="研究目标与收录边界"
                className="min-h-24 font-mono text-xs break-words field-sizing-fixed"
                placeholder="例如：收录本项目群的架构设计、核心业务规则与线上排障沉淀；不收录临时会议流水。"
                value={purpose}
                onChange={(event) => updateDraft({ purpose: event.target.value })}
              />
              <p className="text-xs text-muted-foreground">
                说明该空间的核心主题、收什么与不收什么，帮助 Agent 判断内容归属。
              </p>
            </Stack>
            <Stack gap="xs">
              <Actions align="between">
                <Label htmlFor="space-rule-body">空间规则（增量约定，留空遵循内置默认）</Label>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => updateDraft({ rules: SPACE_RULES_TEMPLATE })}
                >
                  <SparklesIcon />
                  填入推荐模板
                </Button>
              </Actions>
              <Textarea
                id="space-rule-body"
                aria-label="空间规则"
                className="min-h-56 font-mono text-xs break-words field-sizing-fixed"
                placeholder="留空即遵循系统默认规范；仅补充本空间的专属术语表、固定目录映射、标签或禁写边界（支持 Markdown）"
                value={rules}
                onChange={(event) => updateDraft({ rules: event.target.value })}
              />
              <p className="text-xs text-muted-foreground">
                Markdown 格式，上限 20,000 字符；保存后立即对 API / MCP 外部 Agent 与内置摄取、聚类、对话生效。
              </p>
            </Stack>
            {supplement.trim() ? (
              <Stack gap="xs">
                <Actions align="between">
                  <Label htmlFor="space-rule-supplement">历史补充规则（已弃用，建议合并至空间规则）</Label>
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
          <Button onClick={() => save.mutate()} disabled={save.isPending || rulesQuery.isLoading}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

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
  const [draft, setDraft] = React.useState<string | null>(null)
  const value = draft ?? initialValue

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) setDraft(null)
    onOpenChange(nextOpen)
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
          <DialogTitle>编辑全局通用规则</DialogTitle>
          <DialogDescription>
            所有知识空间共同遵守的全局基线规则；与各空间的专属规则叠加注入 Agent（MCP / API / 内置摄取、聚类与对话）。清空并保存即可停用全局规则层。
          </DialogDescription>
        </DialogHeader>
        <Stack gap="xs">
          <Actions align="between">
            <Label htmlFor="global-rules-body">全局通用规则（Markdown）</Label>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setDraft(GLOBAL_RULES_TEMPLATE)}
            >
              <SparklesIcon />
              填入推荐模板
            </Button>
          </Actions>
          <Textarea
            id="global-rules-body"
            aria-label="全局通用规则"
            className="min-h-64 font-mono text-xs break-words field-sizing-fixed"
            placeholder="填写跨空间通用的写作风格、目录组织原则、引用规范与脱敏红线（支持 Markdown）"
            value={value}
            onChange={(event) => setDraft(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            上限 20,000 字符；保存后立即对所有空间的 Agent 读取（space_rules / guide）与内置摄取流水线生效。配置全局规则后，新建空间将默认留空专属规则并直接继承本规则。
          </p>
        </Stack>
        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>取消</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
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
        title="全局通用规则"
        description="所有知识空间共同遵守的全局基线规则；与各空间专属规则叠加生效，适合放置跨空间一致的写作规范、命名原则与脱敏红线。"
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
            description="Agent 通过 GET /api/v1/spaces/{id}/rules 或 MCP 工具 space_rules 读取任一空间时，都会先收到此处的全局通用规则，再叠加该空间的专属规则。"
          >
            <Stack gap="xs">
              <Inline gap="xs" wrap>
                <Badge variant={hasGlobalRules ? "secondary" : "outline"}>
                  {hasGlobalRules ? "已启用全局通用规则" : "未配置（遵循系统内置默认规范）"}
                </Badge>
                <Badge variant="outline">作用范围：所有空间</Badge>
              </Inline>
              <p className="text-xs text-muted-foreground">
                各空间默认继承此全局基线；只需在对应空间的「空间设置」中补充研究目标与专属差异规则。
              </p>
            </Stack>
          </Panel>

          <Panel
            title="全局通用规则正文"
            description="对所有空间共同生效的写入规则、目录组织原则与安全红线。"
          >
            {hasGlobalRules ? (
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/85">
                {savedGlobalRules}
              </pre>
            ) : (
              <p className="text-xs text-muted-foreground">
                尚未配置全局通用规则，点击右上角「编辑全局规则」添加或载入推荐模板。
              </p>
            )}
          </Panel>
        </Stack>
      </Section>

      <Section
        size="lg"
        gap="lg"
        title="各空间专属规则"
        description="研究目标（Purpose）、空间差异规则与补充规则按空间独立维护，已归位至「空间设置」。"
      >
        <Panel padding="none">
          <Rows label="当前空间规则入口">
            <SettingRow
              label={`当前空间：${activeSpace?.name ?? activeSpaceId}`}
              description="编辑该空间的研究目标、专属规则、补充规则与目录/语言/审阅策略覆盖。"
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
