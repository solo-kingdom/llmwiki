import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  GlobeIcon,
  InfoIcon,
  LayersIcon,
  PencilIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from "lucide-react"
import { useSearchParams } from "react-router"
import { useConfirm } from "@/components/blocks/confirm"
import { notify } from "@/components/blocks/notify"
import { AppLink } from "@/components/blocks/router"
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { Actions, Inline, Page, Panel, Row, Rows, Section, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useApp } from "@/context/app-context"
import { useAuth } from "@/context/auth-context"
import {
  deleteSpaceMember,
  getSpaceRules,
  listSpaceMembers,
  listSpaces,
  listUsers,
  setSpaceMounts,
  updateSpace,
  upsertSpaceMember,
} from "@/lib/api"
import { SpaceRulesEditorDialog } from "@/components/space-rules-editor-dialog"
import { SettingRow } from "@/pages/settings/shared"
import type { ArchiveDefaultSyncPolicy, SpaceNotifyPolicy, SpaceRecord, SpaceRole } from "@/types"

type SpaceSettingsTab = "rules" | "policies" | "access"

function parseTab(raw: string | null): SpaceSettingsTab {
  if (raw === "policies" || raw === "access") return raw
  return "rules"
}

function roleLabel(role: SpaceRole | null | undefined, isGlobalAdmin: boolean): string {
  if (isGlobalAdmin) return "全局管理员"
  if (role === "admin") return "空间管理员"
  if (role === "rw") return "读写"
  if (role === "r") return "只读"
  return ""
}

export function SpaceSettingsPage() {
  const { settings } = useApp()
  const {
    visibleSpaces,
    activeSpaceId,
    activeSpace,
    activeSpaceRole,
    isGlobalAdmin,
    switchSpace,
  } = useAuth()
  const publicWikiEnabled = Boolean(settings?.public_wiki_enabled)
  const [searchParams, setSearchParams] = useSearchParams()
  const tab = parseTab(searchParams.get("tab"))

  // Support deep links like /space/settings?space=<id>&tab=rules by switching active space.
  const urlSpace = searchParams.get("space")?.trim() || ""
  React.useEffect(() => {
    if (!urlSpace) return
    if (visibleSpaces.some((s) => s.id === urlSpace) && urlSpace !== activeSpaceId) {
      switchSpace(urlSpace)
    }
    const next = new URLSearchParams(searchParams)
    next.delete("space")
    setSearchParams(next, { replace: true })
  }, [urlSpace, visibleSpaces, activeSpaceId, switchSpace, searchParams, setSearchParams])

  const spacesQuery = useQuery({
    queryKey: ["spaces"],
    queryFn: () => listSpaces(false),
  })
  const spaces = React.useMemo(() => spacesQuery.data ?? [], [spacesQuery.data])
  const currentSpaceRecord = spaces.find((s) => s.id === activeSpaceId)
  const canEdit = isGlobalAdmin || activeSpaceRole === "admin" || currentSpaceRecord?.role === "admin"

  const spaceName = currentSpaceRecord?.name ?? activeSpace?.name ?? activeSpaceId
  const spaceKind = currentSpaceRecord?.kind ?? activeSpace?.kind ?? "private"
  const spaceDescription =
    currentSpaceRecord?.description ||
    activeSpace?.description ||
    "本页所有规则、写入策略与挂载配置仅作用于当前知识空间；全局默认项位于系统「设置」。"
  const effectiveRole = currentSpaceRecord?.role ?? activeSpaceRole
  const roleText = roleLabel(effectiveRole, isGlobalAdmin)

  const handleTabChange = (nextTab: string) => {
    const parsed = parseTab(nextTab)
    setSearchParams(parsed === "rules" ? {} : { tab: parsed }, { replace: true })
  }

  return (
    <Page
      title="空间设置"
      icon={<SlidersHorizontalIcon className="llmwiki-tone-emerald" aria-hidden="true" />}
      width="form"
      toolbar={
        <div
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 @4xl/header:flex-nowrap"
          aria-label={`当前空间：${spaceName}`}
        >
          <span
            className="min-w-12 max-w-44 truncate text-sm font-medium text-foreground"
            title={`当前空间：${spaceName}`}
          >
            {spaceName}
          </span>
          <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-1.5">
            <Badge variant="outline" className="font-mono">{activeSpaceId}</Badge>
            <Badge variant={spaceKind === "shared" ? "secondary" : "outline"}>
              {spaceKind === "shared" ? "共享空间" : "私有空间"}
            </Badge>
            {roleText ? <Badge variant="outline">{roleText}</Badge> : null}
            {currentSpaceRecord?.mirror_enabled ? <Badge variant="secondary">已启用蓝图</Badge> : null}
            {currentSpaceRecord?.visibility === "public_readonly" ? (
              <Badge variant={publicWikiEnabled ? "secondary" : "outline"}>
                {publicWikiEnabled ? "已公开只读" : "公开只读（全局未开启）"}
              </Badge>
            ) : null}
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="当前空间说明"
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <InfoIcon className="size-3.5" aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="start" className="max-w-sm leading-relaxed">
              {spaceDescription}
            </TooltipContent>
          </Tooltip>
        </div>
      }
      primary={
        visibleSpaces.length > 1 ? (
          <Select value={activeSpaceId} onValueChange={switchSpace}>
            <SelectTrigger aria-label="切换当前空间" className="h-8 w-48">
              <LayersIcon className="size-3.5 text-muted-foreground" />
              <SelectValue placeholder="选择空间" />
            </SelectTrigger>
            <SelectContent>
              {visibleSpaces.map((space) => (
                <SelectItem key={space.id} value={space.id}>
                  {space.name} ({space.id})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : undefined
      }
    >
      <Tabs value={tab} onValueChange={handleTabChange}>
        <TabsList>
          <TabsTrigger value="rules">空间规则</TabsTrigger>
          <TabsTrigger value="policies">写入与策略</TabsTrigger>
          <TabsTrigger value="access">挂载与成员</TabsTrigger>
        </TabsList>

        <TabsContent value="rules" className="mt-4">
          <SpaceRulesTab
            spaceId={activeSpaceId}
            spaceName={spaceName}
            canEdit={canEdit}
            isGlobalAdmin={isGlobalAdmin}
          />
        </TabsContent>

        <TabsContent value="policies" className="mt-4">
          {spacesQuery.isLoading ? (
            <RowsSkeleton rows={6} />
          ) : spacesQuery.isError ? (
            <ErrorState error={spacesQuery.error} onRetry={() => void spacesQuery.refetch()} />
          ) : currentSpaceRecord ? (
            <SpacePoliciesTab
              key={`${currentSpaceRecord.id}:${currentSpaceRecord.updated_at}`}
              space={currentSpaceRecord}
              canEdit={canEdit}
              isGlobalAdmin={isGlobalAdmin}
            />
          ) : (
            <EmptyState title="未找到当前空间" description="请通过空间切换器选择一个可访问的空间。" />
          )}
        </TabsContent>

        <TabsContent value="access" className="mt-4">
          {spacesQuery.isLoading ? (
            <RowsSkeleton rows={4} />
          ) : spacesQuery.isError ? (
            <ErrorState error={spacesQuery.error} onRetry={() => void spacesQuery.refetch()} />
          ) : currentSpaceRecord ? (
            <SpaceAccessTab
              space={currentSpaceRecord}
              allSpaces={spaces}
              canEdit={canEdit}
              isGlobalAdmin={isGlobalAdmin}
            />
          ) : (
            <EmptyState title="未找到当前空间" description="请通过空间切换器选择一个可访问的空间。" />
          )}
        </TabsContent>
      </Tabs>
    </Page>
  )
}

function SpaceRulesTab({
  spaceId,
  spaceName,
  canEdit,
  isGlobalAdmin,
}: {
  spaceId: string
  spaceName: string
  canEdit: boolean
  isGlobalAdmin: boolean
}) {
  const [open, setOpen] = React.useState(false)
  const [systemExpanded, setSystemExpanded] = React.useState(false)
  const [globalExpanded, setGlobalExpanded] = React.useState(false)

  const spaceRulesQuery = useQuery({
    queryKey: ["space-rules", spaceId],
    queryFn: () => getSpaceRules(spaceId),
    enabled: Boolean(spaceId),
  })

  if (spaceRulesQuery.isError) {
    return <ErrorState error={spaceRulesQuery.error} onRetry={() => void spaceRulesQuery.refetch()} />
  }
  if (spaceRulesQuery.isLoading) {
    return <RowsSkeleton rows={4} />
  }

  const data = spaceRulesQuery.data
  const systemSummary = data?.system_contract_summary ?? ""
  const globalRules = data?.global_rules ?? ""
  const hasGlobalRules = Boolean(data?.has_global_rules && globalRules.trim())
  const savedPurpose = data?.purpose ?? ""
  const savedRules = data?.rules ?? ""
  const savedSupplement = data?.rules_supplement ?? ""

  const spaceRuleStatusLabel = data?.is_custom_rules
    ? "已自定义空间设置"
    : hasGlobalRules
      ? "遵循系统规范 + 全局规则"
      : "遵循系统内置规范"

  return (
    <Section
      size="lg"
      gap="lg"
      title="空间规则与定位"
      description="系统内置规范已默认生效，此处只需维护本空间的定位边界与空间差异约定；Agent 写入前通过 GET /api/v1/spaces/{id}/rules 或 MCP 工具 space_rules 必读。"
      actions={
        canEdit ? (
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
            <PencilIcon />
            编辑空间设置
          </Button>
        ) : undefined
      }
    >
      <Stack gap="md">
        <Panel
          title="系统内置规范（L0，只读默认生效）"
          description="双树金字塔、中文目录名、7 类页面模板、内容忠实性与凭据脱敏已由系统内置保障，无需在下方重复填写。"
          actions={
            systemSummary.trim() ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setSystemExpanded((prev) => !prev)}
              >
                {systemExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                {systemExpanded ? "收起" : "展开查看"}
              </Button>
            ) : undefined
          }
        >
          {systemSummary.trim() ? (
            systemExpanded ? (
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/85">
                {systemSummary}
              </pre>
            ) : (
              <p className="line-clamp-2 font-mono text-xs text-muted-foreground">
                {systemSummary}
              </p>
            )
          ) : (
            <p className="text-xs text-muted-foreground">
              系统内置规范由当前空间生效的目录与审阅策略自动联动生成。
            </p>
          )}
        </Panel>

        <Panel
          title="继承的全局通用规则（L1，只读）"
          description={
            hasGlobalRules
              ? "以下实例级全局规则自动作用于所有空间，并与本空间设置叠加注入 Agent 上下文。"
              : "当前未配置实例级全局规则，直接基于上方系统内置规范生效。"
          }
          actions={
            <Inline gap="xs">
              {hasGlobalRules ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setGlobalExpanded((prev) => !prev)}
                >
                  {globalExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                  {globalExpanded ? "收起" : "展开查看"}
                </Button>
              ) : null}
              {isGlobalAdmin ? (
                <Button size="xs" variant="outline" asChild>
                  <AppLink to="/settings/rules">
                    <GlobeIcon />
                    {hasGlobalRules ? "编辑全局规则" : "配置全局规则"}
                  </AppLink>
                </Button>
              ) : null}
            </Inline>
          }
        >
          {hasGlobalRules ? (
            globalExpanded ? (
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/85">
                {globalRules}
              </pre>
            ) : (
              <p className="line-clamp-2 font-mono text-xs text-muted-foreground">
                {globalRules}
              </p>
            )
          ) : (
            <p className="text-xs text-muted-foreground">
              如需配置跨空间一致的实例偏好（如路径、日期、外部密钥键名写法），可由全局管理员在「设置 › 全局通用规则」中维护。
            </p>
          )}
        </Panel>

        <Panel
          title="生效策略与 Agent 协议入口"
          description={
            canEdit
              ? "Agent 写入本空间前必读以下生效策略与规则。"
              : "你当前对该空间仅有只读/读写权限，需空间管理员（admin）修改规则。"
          }
        >
          <Stack gap="xs">
            <Inline gap="xs" wrap>
              <Badge variant={data?.is_custom_rules ? "secondary" : "outline"}>{spaceRuleStatusLabel}</Badge>
              {hasGlobalRules ? <Badge variant="secondary">叠加全局规则</Badge> : null}
              {data?.write_policies ? (
                <>
                  <Badge variant="outline">语言: {data.write_policies.effective_doc_language}</Badge>
                  <Badge variant="outline">目录策略: {data.write_policies.structure_policy_mode}</Badge>
                  {data.write_policies.effective_ingest_review_mode ? (
                    <Badge variant="outline">审阅: {data.write_policies.effective_ingest_review_mode}</Badge>
                  ) : null}
                  <Badge variant="outline">档案同步: {data.write_policies.archive_default_sync_policy}</Badge>
                  {data.write_policies.mirror_enabled ? <Badge variant="secondary">已启用蓝图</Badge> : null}
                </>
              ) : null}
            </Inline>
            <p className="font-mono text-xs text-muted-foreground">
              API: GET /api/v1/spaces/{spaceId}/rules · MCP: space_rules(space=&quot;{spaceId}&quot;)
            </p>
          </Stack>
        </Panel>

        <Panel
          title="空间定位与收录边界（L2 Purpose）"
          description="说明本空间的核心主题、收什么与不收什么，帮助 Agent 判断内容归属。"
        >
          {savedPurpose.trim() ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/85">
              {savedPurpose}
            </pre>
          ) : (
            <p className="text-xs text-muted-foreground">尚未填写空间定位与收录边界，点击右上角「编辑空间设置」补充。</p>
          )}
        </Panel>

        <Panel
          title="空间专属规则（L2 差异与补充，可选）"
          description="仅填写相对系统内置规范与全局规则的本空间差异约定（专属术语、标签、模板补充或隔离例外）。"
        >
          {savedRules.trim() ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/85">
              {savedRules}
            </pre>
          ) : (
            <p className="text-xs text-muted-foreground">
              {hasGlobalRules
                ? "未配置空间差异规则，当前已自动遵循上方系统内置规范与全局通用规则（留空即为推荐默认态）。"
                : "未配置空间差异规则，当前已自动遵循上方系统内置规范（留空即为推荐默认态）。"}
            </p>
          )}
        </Panel>

        {savedSupplement.trim() ? (
          <Panel
            title="历史补充规则（已弃用）"
            description="该字段保留只读兼容，建议点击「编辑空间规则」一键合并到空间规则中。"
          >
            <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground/85">
              {savedSupplement}
            </pre>
          </Panel>
        ) : null}
      </Stack>

      <SpaceRulesEditorDialog
        spaceId={spaceId}
        spaceName={data?.space_name ?? spaceName}
        open={open}
        onOpenChange={setOpen}
        onSaved={async () => {
          await spaceRulesQuery.refetch()
        }}
      />
    </Section>
  )
}

function SpacePoliciesTab({
  space,
  canEdit,
  isGlobalAdmin,
}: {
  space: SpaceRecord
  canEdit: boolean
  isGlobalAdmin: boolean
}) {
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const { settings } = useApp()
  const publicWikiEnabled = Boolean(settings?.public_wiki_enabled)

  const globalDocLangLabel = settings?.doc_language === "en" ? "English" : "简体中文"
  const globalStructureLabel = settings?.structure_policy_mode ?? "report"
  const globalReviewLabel = settings?.ingest_review_mode ?? "auto"
  const globalArchiveSyncLabel = settings?.archive_default_sync_policy ?? "auto"

  const [name, setName] = React.useState(space.name)
  const [description, setDescription] = React.useState(space.description)
  const [mirrorEnabled, setMirrorEnabled] = React.useState(Boolean(space.mirror_enabled))
  const [notifyPolicy, setNotifyPolicy] = React.useState<SpaceNotifyPolicy>(space.notify_policy)
  const [structureMode, setStructureMode] = React.useState(space.structure_policy_mode ?? "")
  const [openDomains, setOpenDomains] = React.useState((space.open_auto_folder_domains ?? []).join(", "))
  const [reviewMode, setReviewMode] = React.useState(space.ingest_review_mode ?? "")
  const [docLanguage, setDocLanguage] = React.useState(space.doc_language ?? "")
  const [archiveSyncPolicy, setArchiveSyncPolicy] = React.useState<"" | ArchiveDefaultSyncPolicy>(
    space.archive_default_sync_policy ?? "",
  )
  const [redactionTerms, setRedactionTerms] = React.useState((space.redaction_terms ?? []).join("\n"))
  const [publicReadonly, setPublicReadonly] = React.useState(
    space.visibility === "public_readonly",
  )
  const [localDir, setLocalDir] = React.useState(space.storage_config?.local_dir ?? "")
  const [s3Prefix, setS3Prefix] = React.useState(space.storage_config?.s3_prefix ?? "")

  const saveMut = useMutation({
    mutationFn: () => {
      const terms = redactionTerms
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      const rawDomains = openDomains.trim()
      const parsedDomains = rawDomains
        ? rawDomains.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean)
        : null
      const patch: Parameters<typeof updateSpace>[1] = {
        name: name.trim(),
        description: description.trim(),
        mirror_enabled: mirrorEnabled,
        notify_policy: notifyPolicy,
        structure_policy_mode: structureMode,
        open_auto_folder_domains: parsedDomains,
        ingest_review_mode: reviewMode,
        doc_language: docLanguage,
        archive_default_sync_policy: archiveSyncPolicy,
        redaction_terms: terms,
      }
      if (isGlobalAdmin) {
        patch.visibility = publicReadonly ? "public_readonly" : "private"
        const storage_config: { local_dir?: string; s3_prefix?: string } = {}
        if (localDir.trim()) storage_config.local_dir = localDir.trim()
        if (s3Prefix.trim()) storage_config.s3_prefix = s3Prefix.trim()
        patch.storage_config = storage_config
      }
      return updateSpace(space.id, patch)
    },
    onSuccess: async () => {
      notify.success("空间配置已保存")
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["spaces"] }),
        queryClient.invalidateQueries({ queryKey: ["auth-me"] }),
        queryClient.invalidateQueries({ queryKey: ["space-rules", space.id] }),
        queryClient.invalidateQueries({ queryKey: ["settings"] }),
      ])
    },
    onError: (err: Error) => notify.error(err, "保存空间配置失败"),
  })

  return (
    <Stack gap="lg">
      {!canEdit ? (
        <Panel>
          <p className="text-xs text-muted-foreground">
            你当前对该空间为只读/读写权限，仅空间管理员（admin）或全局管理员可修改空间策略。
          </p>
        </Panel>
      ) : null}

      <Section
        size="lg"
        gap="lg"
        title="写入与摄入策略（当前空间）"
        description="覆盖本空间的目录规范、内容语言、自动摄入审阅门禁与档案同步方式；选择「继承全局默认」时沿用系统设置。"
      >
        <Panel padding="none">
          <Rows label="空间写入与摄入策略">
            <SettingRow
              label="主题目录写入策略"
              description="legacy 兼容旧结构；report 记录旧类型根告警；enforce 禁止新自动页面写入旧类型根或未登记目录"
              control={
                <Select
                  disabled={!canEdit}
                  value={structureMode || "__default__"}
                  onValueChange={(v) => setStructureMode(v === "__default__" ? "" : v)}
                >
                  <SelectTrigger aria-label="空间主题目录写入策略" className="w-full sm:max-w-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__default__">继承全局默认（{globalStructureLabel}）</SelectItem>
                    <SelectItem value="report">规范校验 + 告警（report）</SelectItem>
                    <SelectItem value="enforce">强制已登记目录（enforce）</SelectItem>
                    <SelectItem value="legacy">兼容旧结构（legacy）</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
            <SettingRow
              label="开放自动建目录域"
              description="允许自动摄入直接新建二级主题组的顶层域（逗号分隔，支持 * 通配；留空按模式默认规则）"
              control={
                <Input
                  disabled={!canEdit}
                  aria-label="开放自动建目录域"
                  className="w-full sm:max-w-sm"
                  placeholder="例如：products, dev-tools 或 *"
                  value={openDomains}
                  onChange={(e) => setOpenDomains(e.target.value)}
                />
              }
            />
            <SettingRow
              label="自动摄入审阅模式"
              description="覆写本空间的自动摄入审阅模式；选择继承时使用系统全局默认"
              control={
                <Select
                  disabled={!canEdit}
                  value={reviewMode || "__inherit__"}
                  onValueChange={(v) => setReviewMode(v === "__inherit__" ? "" : (v as "skip" | "manual" | "auto"))}
                >
                  <SelectTrigger aria-label="空间自动摄入审阅模式" className="w-full sm:max-w-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__inherit__">继承全局默认（{globalReviewLabel}）</SelectItem>
                    <SelectItem value="auto">自动评审（auto）</SelectItem>
                    <SelectItem value="manual">人工评审（manual）</SelectItem>
                    <SelectItem value="skip">直接落库（skip）</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
            <SettingRow
              label="内容生成语言"
              description="覆写本空间生成 Wiki 页面、摘要与评审说明的主语言"
              control={
                <Select
                  disabled={!canEdit}
                  value={docLanguage || "__inherit__"}
                  onValueChange={(v) => setDocLanguage(v === "__inherit__" ? "" : (v as "zh" | "en"))}
                >
                  <SelectTrigger aria-label="空间内容生成语言" className="w-full sm:max-w-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__inherit__">继承全局默认（{globalDocLangLabel}）</SelectItem>
                    <SelectItem value="zh">简体中文</SelectItem>
                    <SelectItem value="en">English</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
            <SettingRow
              label="档案默认同步策略"
              description="决定档案新建/修改后是否自动防抖提交 Wiki 同步任务"
              control={
                <Select
                  disabled={!canEdit}
                  value={archiveSyncPolicy || "__inherit__"}
                  onValueChange={(v) => setArchiveSyncPolicy(v === "__inherit__" ? "" : (v as ArchiveDefaultSyncPolicy))}
                >
                  <SelectTrigger aria-label="空间档案默认同步策略" className="w-full sm:max-w-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__inherit__">继承全局默认（{globalArchiveSyncLabel}）</SelectItem>
                    <SelectItem value="auto">自动同步（auto）</SelectItem>
                    <SelectItem value="manual">手动触发（manual）</SelectItem>
                    <SelectItem value="ignore">忽略（ignore）</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
          </Rows>
        </Panel>
      </Section>

      <Section
        size="lg"
        gap="lg"
        title="空间信息与安全"
        description="维护空间名称、蓝图功能开关、告警脱敏策略与自定义敏感词表。"
      >
        <Panel padding="none">
          <Rows label="空间基本信息与安全">
            <SettingRow
              label="空间名称"
              control={
                <Input
                  disabled={!canEdit}
                  aria-label="空间名称"
                  className="w-full sm:max-w-sm"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              }
            />
            <SettingRow
              label="空间说明"
              description="供空间列表与 Agent 路由识别本空间的用途"
              control={
                <Input
                  disabled={!canEdit}
                  aria-label="空间说明"
                  className="w-full sm:max-w-sm"
                  placeholder="简述该空间的用途与收录范围"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              }
            />
            <SettingRow
              label="启用蓝图（系统架构与字典）"
              description="1 空间 = 1 蓝图；关闭后禁止写入蓝图并跳过对话蓝图上下文注入（已有蓝图仍可只读查看）"
              control={
                <Switch
                  disabled={!canEdit}
                  checked={mirrorEnabled}
                  onCheckedChange={setMirrorEnabled}
                  aria-label="启用蓝图"
                />
              }
            />
            <SettingRow
              label="告警通知策略"
              description="控制本空间推送外部告警通知时的内容脱敏级别"
              control={
                <Select
                  disabled={!canEdit}
                  value={notifyPolicy}
                  onValueChange={(v) => setNotifyPolicy(v as SpaceNotifyPolicy)}
                >
                  <SelectTrigger aria-label="通知策略" className="w-full sm:max-w-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="full">完整通知（full）</SelectItem>
                    <SelectItem value="redacted">脱敏摘要（redacted）</SelectItem>
                    <SelectItem value="mute">静默（mute）</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
            <SettingRow
              label="敏感词脱敏表"
              description="每行一个敏感词（支持 /regex/）；跨空间提炼（promote）与通知自动脱敏，空间内 lint 检查触发告警"
              control={
                <Textarea
                  disabled={!canEdit}
                  aria-label="敏感词脱敏表"
                  className="min-h-20 w-full font-mono text-xs sm:max-w-sm"
                  placeholder="每行一项，例如：InternalCodename"
                  value={redactionTerms}
                  onChange={(e) => setRedactionTerms(e.target.value)}
                />
              }
            />
            {isGlobalAdmin ? (
              <>
                <SettingRow
                  label="公开只读访问"
                  description={
                    publicWikiEnabled
                      ? "允许外部免登录只读浏览本空间的 Wiki 文档（全局公开访问已开启）。"
                      : "允许外部免登录只读浏览本空间的 Wiki 文档；当前全局公开访问未开启，需先在「设置 › 访问控制」启用后生效。"
                  }
                  control={
                    <Switch
                      checked={publicReadonly}
                      onCheckedChange={async (checked) => {
                        if (!checked) {
                          setPublicReadonly(false)
                          return
                        }
                        const isPrivateKind = space.kind === "private"
                        const ok = await confirm({
                          title: isPrivateKind ? "确认公开私有空间" : "开启公开只读访问",
                          description: `开启后，当「设置 › 访问控制」启用全局公开只读访问时，外部访客无需登录即可只读浏览空间「${space.name}」（${space.id}）下的 Wiki 文档。请确认该空间不包含敏感内容。`,
                          confirmLabel: "确认开启",
                          destructive: isPrivateKind,
                          typeToConfirm: isPrivateKind ? space.id : undefined,
                        })
                        if (ok) setPublicReadonly(true)
                      }}
                      aria-label="公开只读访问"
                    />
                  }
                />
                <SettingRow
                  label="独立本地存储目录（可选）"
                  description="覆盖全局 local_dir，用于将本空间大文件档案隔离到独立目录"
                  control={
                    <Input
                      aria-label="独立本地存储目录"
                      className="w-full sm:max-w-sm"
                      placeholder="留空沿用全局档案存储目录"
                      value={localDir}
                      onChange={(e) => setLocalDir(e.target.value)}
                    />
                  }
                />
                <SettingRow
                  label="独立 S3 对象前缀（可选）"
                  description="覆盖全局 s3_prefix，仅在使用对象存储后端时生效"
                  control={
                    <Input
                      aria-label="独立 S3 对象前缀"
                      className="w-full sm:max-w-sm"
                      placeholder="留空沿用全局 S3 前缀，例如 spaces/team"
                      value={s3Prefix}
                      onChange={(e) => setS3Prefix(e.target.value)}
                    />
                  }
                />
              </>
            ) : null}
          </Rows>
        </Panel>
      </Section>

      {canEdit ? (
        <Actions align="start">
          <Button
            onClick={() => saveMut.mutate()}
            disabled={!name.trim() || saveMut.isPending}
          >
            {saveMut.isPending ? "保存中…" : "保存空间配置"}
          </Button>
        </Actions>
      ) : null}
    </Stack>
  )
}

function SpaceAccessTab({
  space,
  allSpaces,
  canEdit,
  isGlobalAdmin,
}: {
  space: SpaceRecord
  allSpaces: SpaceRecord[]
  canEdit: boolean
  isGlobalAdmin: boolean
}) {
  const queryClient = useQueryClient()
  const sharedSpaces = allSpaces.filter((s) => s.kind === "shared" && s.id !== space.id)
  const [mountDraft, setMountDraft] = React.useState<{ spaceId: string; targets: string[] } | null>(null)
  const mountTargets = mountDraft?.spaceId === space.id ? mountDraft.targets : (space.mounted_space_ids ?? [])

  const [selectedUserId, setSelectedUserId] = React.useState("")
  const [selectedMemberRole, setSelectedMemberRole] = React.useState<SpaceRole>("rw")

  const usersQuery = useQuery({
    queryKey: ["admin-users"],
    queryFn: listUsers,
    enabled: isGlobalAdmin,
  })
  const membersQuery = useQuery({
    queryKey: ["space-members", space.id],
    queryFn: () => listSpaceMembers(space.id),
    enabled: canEdit,
  })

  const mountMut = useMutation({
    mutationFn: (targets: string[]) => setSpaceMounts(space.id, targets),
    onSuccess: async () => {
      notify.success("挂载关系已更新")
      setMountDraft(null)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["spaces"] }),
        queryClient.invalidateQueries({ queryKey: ["auth-me"] }),
      ])
    },
    onError: (err: Error) => notify.error(err, "更新挂载失败"),
  })

  const upsertMemberMut = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: SpaceRole }) =>
      upsertSpaceMember(space.id, userId, role),
    onSuccess: async () => {
      notify.success("成员权限已更新")
      setSelectedUserId("")
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["space-members", space.id] }),
        queryClient.invalidateQueries({ queryKey: ["admin-users"] }),
      ])
    },
    onError: (err: Error) => notify.error(err, "更新成员失败"),
  })

  const removeMemberMut = useMutation({
    mutationFn: (userId: string) => deleteSpaceMember(space.id, userId),
    onSuccess: async () => {
      notify.success("成员已移除")
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["space-members", space.id] }),
        queryClient.invalidateQueries({ queryKey: ["admin-users"] }),
      ])
    },
    onError: (err: Error) => notify.error(err, "移除成员失败"),
  })

  return (
    <Stack gap="lg">
      <Section
        size="lg"
        gap="lg"
        title="只读挂载共享空间"
        description="挂载共享空间后，本空间的检索与问答可合并读取其中内容，写入仍留在当前空间。"
      >
        <Panel padding="none">
          {sharedSpaces.length === 0 ? (
            <EmptyState
              title="暂无可挂载的共享空间"
              description={
                isGlobalAdmin
                  ? "可在「设置 › 空间管理」创建类型为「共享」的空间后在此挂载。"
                  : "当前没有可挂载的共享空间。"
              }
            />
          ) : (
            <Rows label="可挂载的共享空间">
              {sharedSpaces.map((target) => {
                const checked = mountTargets.includes(target.id)
                return (
                  <Row key={target.id}>
                    <div className="min-w-0 flex-1">
                      <Inline gap="xs">
                        <span className="text-sm font-medium">{target.name}</span>
                        <span className="font-mono text-xs text-muted-foreground">{target.id}</span>
                      </Inline>
                      {target.description ? (
                        <p className="truncate text-xs text-muted-foreground">{target.description}</p>
                      ) : null}
                    </div>
                    <Switch
                      disabled={!canEdit || mountMut.isPending}
                      checked={checked}
                      aria-label={`挂载 ${target.id}`}
                      onCheckedChange={(next) => {
                        const updated = next
                          ? [...new Set([...mountTargets, target.id])]
                          : mountTargets.filter((id) => id !== target.id)
                        setMountDraft({ spaceId: space.id, targets: updated })
                        mountMut.mutate(updated)
                      }}
                    />
                  </Row>
                )
              })}
            </Rows>
          )}
        </Panel>
      </Section>

      {canEdit ? (
        <Section
          size="lg"
          gap="lg"
          title="空间成员与权限"
          description="管理用户在本空间的访问角色（只读 r / 读写 rw / 空间管理 admin）；全局管理员默认拥有全空间权限。"
        >
          <Stack gap="md">
            {isGlobalAdmin ? (
              <Inline gap="sm" wrap>
                <Label htmlFor="space-member-user" className="sr-only">选择用户</Label>
                <Select value={selectedUserId} onValueChange={setSelectedUserId}>
                  <SelectTrigger id="space-member-user" aria-label="选择成员用户" className="w-56">
                    <SelectValue placeholder="选择用户" />
                  </SelectTrigger>
                  <SelectContent>
                    {(usersQuery.data ?? []).map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {u.display_name || u.username} ({u.username})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={selectedMemberRole} onValueChange={(v) => setSelectedMemberRole(v as SpaceRole)}>
                  <SelectTrigger aria-label="选择成员角色" className="w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="r">只读 (r)</SelectItem>
                    <SelectItem value="rw">读写 (rw)</SelectItem>
                    <SelectItem value="admin">空间管理 (admin)</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  onClick={() => upsertMemberMut.mutate({ userId: selectedUserId, role: selectedMemberRole })}
                  disabled={!selectedUserId || upsertMemberMut.isPending}
                >
                  添加 / 更新
                </Button>
              </Inline>
            ) : null}

            <Panel padding="none">
              {membersQuery.isLoading ? (
                <RowsSkeleton rows={2} />
              ) : membersQuery.isError ? (
                <ErrorState error={membersQuery.error} onRetry={() => void membersQuery.refetch()} />
              ) : (membersQuery.data?.members ?? []).length === 0 ? (
                <EmptyState
                  title="暂无显式成员"
                  description="全局管理员默认拥有全空间权限；可由管理员为普通成员分配本空间角色。"
                />
              ) : (
                <Rows label="空间成员">
                  {(membersQuery.data?.members ?? []).map((m) => (
                    <Row key={m.user_id}>
                      <div className="min-w-0 flex-1">
                        <Inline gap="xs">
                          <span className="text-sm font-medium">{m.display_name || m.username}</span>
                          <span className="font-mono text-xs text-muted-foreground">{m.username}</span>
                          {m.user_role === "admin" ? <Badge variant="secondary">全局管理</Badge> : null}
                        </Inline>
                      </div>
                      <Inline gap="xs">
                        <Select
                          value={m.role}
                          onValueChange={(nextRole) =>
                            upsertMemberMut.mutate({ userId: m.user_id, role: nextRole as SpaceRole })
                          }
                        >
                          <SelectTrigger aria-label={`调整 ${m.username} 权限`} className="h-7 w-28 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="r">只读 (r)</SelectItem>
                            <SelectItem value="rw">读写 (rw)</SelectItem>
                            <SelectItem value="admin">管理 (admin)</SelectItem>
                          </SelectContent>
                        </Select>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`移除成员 ${m.username}`}
                          disabled={removeMemberMut.isPending}
                          onClick={() => removeMemberMut.mutate(m.user_id)}
                        >
                          <Trash2Icon />
                        </Button>
                      </Inline>
                    </Row>
                  ))}
                </Rows>
              )}
            </Panel>
          </Stack>
        </Section>
      ) : null}
    </Stack>
  )
}
