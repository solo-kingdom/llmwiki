import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { PencilIcon, SparklesIcon } from "lucide-react"
import { useSearchParams } from "react-router"
import { notify } from "@/components/blocks/notify"
import { ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { Actions, Inline, Panel, Section, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { getSpaceRules, listSpaces, updateSpaceRules } from "@/lib/api"
import { useAuth } from "@/context/auth-context"

export const SPACE_RULES_TEMPLATE = `## 写入规则

- 写入前先查重，已有同主题页面优先局部更新（PATCH）而非新建重复页
- 正文采用金字塔结构：先写结论与适用范围，再写核心要点，最后写证据与细节
- 关键论断需标注来源（档案路径或 [[wikilink]]），不确定内容写入 Open Questions

## 文档组织规则

- 按「知识域 → 子域 → 专题」2–4 级英文 kebab-case 路径组织，简体中文名词填在 display_name
- 优先复用已有目录；新建目录须写清「收什么 / 不收什么」边界说明
- 页面类型写入 frontmatter \`type\`，知识/经验/踩坑归入 \`tags\`，不以类型词建顶层目录

## 命名、术语与标签规范

- 标题使用规范中文（专有名词保留 canonical 原文），旧称/缩写写入 \`aliases\`
- （在此补充本空间的专属术语表、固定目录映射与标签约定）

## 禁写边界与脱敏要求

- 严禁明文写入密码、Token、API Key、私钥或内部凭据（统一写 \`<REDACTED>\`）
- （在此补充本空间禁止收录的话题或跨空间隔离约束）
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

export function RulesSection() {
  const { activeSpaceId, isGlobalAdmin } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const querySpace = searchParams.get("space")?.trim() || ""

  const spacesQuery = useQuery({
    queryKey: ["spaces"],
    queryFn: () => listSpaces(false),
  })
  const spaces = React.useMemo(() => spacesQuery.data ?? [], [spacesQuery.data])

  const selectedSpaceId = React.useMemo(() => {
    if (querySpace && spaces.some((s) => s.id === querySpace)) return querySpace
    if (activeSpaceId && (spaces.length === 0 || spaces.some((s) => s.id === activeSpaceId))) {
      return activeSpaceId
    }
    return spaces[0]?.id ?? activeSpaceId ?? "default"
  }, [querySpace, activeSpaceId, spaces])

  const selectedSpace = spaces.find((s) => s.id === selectedSpaceId)
  const canEdit = isGlobalAdmin || selectedSpace?.role === "admin"

  const spaceRulesQuery = useQuery({
    queryKey: ["space-rules", selectedSpaceId],
    queryFn: () => getSpaceRules(selectedSpaceId),
    enabled: Boolean(selectedSpaceId),
  })

  const [open, setOpen] = React.useState(false)

  const data = spaceRulesQuery.data
  const savedPurpose = data?.purpose ?? ""
  const savedRules = data?.rules ?? ""
  const savedSupplement = data?.rules_supplement ?? ""

  return (
    <Section
      size="lg"
      gap="lg"
      title="空间规则"
      description="按空间独立维护研究目标、写入规则与文档组织规则；Agent（MCP / API / 内置摄取与整理）在写入目标空间前必读并遵循。"
      actions={
        <Inline gap="sm">
          {spaces.length > 0 ? (
            <Select
              value={selectedSpaceId}
              onValueChange={(nextId) => {
                setSearchParams(nextId === activeSpaceId ? {} : { space: nextId }, { replace: true })
              }}
            >
              <SelectTrigger aria-label="选择空间" className="h-8 w-44">
                <SelectValue placeholder="选择空间" />
              </SelectTrigger>
              <SelectContent>
                {spaces.map((space) => (
                  <SelectItem key={space.id} value={space.id}>
                    {space.name} ({space.id})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          {canEdit ? (
            <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
              <PencilIcon />
              编辑规则
            </Button>
          ) : null}
        </Inline>
      }
    >
      {spaceRulesQuery.isError ? (
        <ErrorState error={spaceRulesQuery.error} onRetry={() => void spaceRulesQuery.refetch()} />
      ) : spaceRulesQuery.isLoading ? (
        <RowsSkeleton rows={4} />
      ) : (
        <Stack gap="md">
          <Panel
            title={`当前空间：${data?.space_name || selectedSpaceId}`}
            description={
              canEdit
                ? "Agent 写入前通过 GET /api/v1/spaces/{id}/rules 或 MCP 工具 space_rules 必读本页规则。"
                : "你当前对该空间仅有只读/读写权限，需空间管理员（admin）修改规则。"
            }
          >
            <Stack gap="xs">
              <Inline gap="xs" wrap>
                <Badge variant="outline" className="font-mono">{selectedSpaceId}</Badge>
                <Badge variant={data?.is_custom_rules ? "secondary" : "outline"}>
                  {data?.is_custom_rules ? "已自定义空间规则" : "遵循内置默认规则"}
                </Badge>
                {data?.write_policies ? (
                  <>
                    <Badge variant="outline">语言: {data.write_policies.effective_doc_language}</Badge>
                    <Badge variant="outline">目录策略: {data.write_policies.structure_policy_mode}</Badge>
                    <Badge variant="outline">档案同步: {data.write_policies.archive_default_sync_policy}</Badge>
                    {data.write_policies.mirror_enabled ? <Badge variant="secondary">已启用蓝图</Badge> : null}
                  </>
                ) : null}
              </Inline>
              <p className="font-mono text-xs text-muted-foreground">
                API: GET /api/v1/spaces/{selectedSpaceId}/rules · MCP: space_rules(space=&quot;{selectedSpaceId}&quot;)
              </p>
            </Stack>
          </Panel>

          <Panel
            title="研究目标与收录边界（Purpose）"
            description="说明该空间的核心主题、收录与排除范围，帮助 Agent 判断内容归属。"
          >
            {savedPurpose.trim() ? (
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/85">
                {savedPurpose}
              </pre>
            ) : (
              <p className="text-xs text-muted-foreground">尚未填写研究目标，点击右上角「编辑规则」补充。</p>
            )}
          </Panel>

          <Panel
            title="空间规则（写入规则与文档组织规则）"
            description="仅需填写本空间专属规则、术语表与禁写红线；留空自动遵循系统内置默认规范。"
          >
            {savedRules.trim() ? (
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/85">
                {savedRules}
              </pre>
            ) : (
              <p className="text-xs text-muted-foreground">当前遵循系统内置默认规范；如有空间专属约定，可点击右上角「编辑规则」补充。</p>
            )}
          </Panel>

          {savedSupplement.trim() ? (
            <Panel
              title="历史补充规则（已弃用）"
              description="该字段保留只读兼容，建议点击「编辑规则」一键合并到空间规则中。"
            >
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/85">
                {savedSupplement}
              </pre>
            </Panel>
          ) : null}
        </Stack>
      )}

      <SpaceRulesEditorDialog
        spaceId={selectedSpaceId}
        spaceName={data?.space_name ?? selectedSpace?.name}
        open={open}
        onOpenChange={setOpen}
        onSaved={async () => {
          await spaceRulesQuery.refetch()
        }}
      />
    </Section>
  )
}
