import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link2Icon, PencilIcon, PlusIcon, ScrollTextIcon, SparklesIcon, Trash2Icon, UsersIcon } from "lucide-react"
import { useConfirm } from "@/components/blocks/confirm"
import { notify } from "@/components/blocks/notify"
import { EmptyState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { Actions, Inline, Panel, Row, Rows, Section, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import {
  createSpace,
  deleteSpace,
  deleteSpaceMember,
  listSpaceMembers,
  listSpaces,
  listUsers,
  setSpaceMounts,
  updateSpace,
  upsertSpaceMember,
} from "@/lib/api"
import { SPACE_RULES_TEMPLATE, SpaceRulesEditorDialog } from "@/pages/settings/rules"
import type { SpaceNotifyPolicy, SpaceRecord, SpaceRole, SpaceVisibility } from "@/types"

export function SpacesSection() {
  const confirm = useConfirm()
  const queryClient = useQueryClient()

  const spacesQuery = useQuery({
    queryKey: ["spaces"],
    queryFn: () => listSpaces(false),
  })

  const [createOpen, setCreateOpen] = React.useState(false)
  const [newId, setNewId] = React.useState("")
  const [newName, setNewName] = React.useState("")
  const [newKind, setNewKind] = React.useState<"private" | "shared">("private")
  const [newDesc, setNewDesc] = React.useState("")
  const [newPurpose, setNewPurpose] = React.useState("")
  const [newRules, setNewRules] = React.useState("")
  const [newNotify, setNewNotify] = React.useState<SpaceNotifyPolicy>("full")
  const [newMirrorEnabled, setNewMirrorEnabled] = React.useState(false)

  const [rulesSpace, setRulesSpace] = React.useState<SpaceRecord | null>(null)

  const [editing, setEditing] = React.useState<SpaceRecord | null>(null)
  const [editName, setEditName] = React.useState("")
  const [editDesc, setEditDesc] = React.useState("")
  const [editVisibility, setEditVisibility] = React.useState<SpaceVisibility>("private")
  const [editAllowPublic, setEditAllowPublic] = React.useState(false)
  const [editMirrorEnabled, setEditMirrorEnabled] = React.useState(false)
  const [editNotify, setEditNotify] = React.useState<SpaceNotifyPolicy>("full")
  const [editStructureMode, setEditStructureMode] = React.useState("")
  const [editOpenDomains, setEditOpenDomains] = React.useState("")
  const [editReviewMode, setEditReviewMode] = React.useState("")
  const [editArchiveSyncPolicy, setEditArchiveSyncPolicy] = React.useState<"auto" | "manual" | "ignore">("manual")
  const [editDocLanguage, setEditDocLanguage] = React.useState("")
  const [editTerms, setEditTerms] = React.useState("")
  const [editLocalDir, setEditLocalDir] = React.useState("")
  const [editS3Prefix, setEditS3Prefix] = React.useState("")

  const [mountOwner, setMountOwner] = React.useState<SpaceRecord | null>(null)
  const [mountTargets, setMountTargets] = React.useState<string[]>([])

  const [memberSpace, setMemberSpace] = React.useState<SpaceRecord | null>(null)
  const [selectedUserId, setSelectedUserId] = React.useState("")
  const [selectedMemberRole, setSelectedMemberRole] = React.useState<SpaceRole>("rw")

  const usersQuery = useQuery({
    queryKey: ["admin-users"],
    queryFn: listUsers,
    enabled: memberSpace !== null,
  })
  const membersQuery = useQuery({
    queryKey: ["space-members", memberSpace?.id ?? ""],
    queryFn: () => listSpaceMembers(memberSpace!.id),
    enabled: memberSpace !== null,
  })

  const upsertMemberMut = useMutation({
    mutationFn: () => {
      if (!memberSpace || !selectedUserId) throw new Error("请选择用户")
      return upsertSpaceMember(memberSpace.id, selectedUserId, selectedMemberRole)
    },
    onSuccess: async () => {
      notify.success("成员权限已更新")
      setSelectedUserId("")
      await queryClient.invalidateQueries({ queryKey: ["space-members", memberSpace?.id ?? ""] })
      await queryClient.invalidateQueries({ queryKey: ["admin-users"] })
    },
    onError: (err: Error) => notify.error(err, "更新成员失败"),
  })

  const removeMemberMut = useMutation({
    mutationFn: (userId: string) => deleteSpaceMember(memberSpace!.id, userId),
    onSuccess: async () => {
      notify.success("成员已移除")
      await queryClient.invalidateQueries({ queryKey: ["space-members", memberSpace?.id ?? ""] })
      await queryClient.invalidateQueries({ queryKey: ["admin-users"] })
    },
    onError: (err: Error) => notify.error(err, "移除成员失败"),
  })

  const invalidateSpaces = async () => {
    await queryClient.invalidateQueries({ queryKey: ["spaces"] })
    await queryClient.invalidateQueries({ queryKey: ["auth-me"] })
    await queryClient.invalidateQueries({ queryKey: ["settings"] })
  }

  const createMut = useMutation({
    mutationFn: () =>
      createSpace({
        id: newId.trim().toLowerCase(),
        name: newName.trim(),
        description: newDesc.trim(),
        kind: newKind,
        notify_policy: newNotify,
        mirror_enabled: newMirrorEnabled,
        ...(newPurpose.trim() ? { purpose: newPurpose.trim() } : {}),
        ...(newRules.trim() ? { rules: newRules } : {}),
      }),
    onSuccess: async () => {
      notify.success("空间已创建")
      setCreateOpen(false)
      setNewId("")
      setNewName("")
      setNewDesc("")
      setNewPurpose("")
      setNewRules("")
      setNewKind("private")
      setNewNotify("full")
      setNewMirrorEnabled(false)
      await invalidateSpaces()
    },
    onError: (err: Error) => notify.error(err, "创建空间失败"),
  })

  const updateMut = useMutation({
    mutationFn: () => {
      if (!editing) throw new Error("no space selected")
      const terms = editTerms
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      const storage_config: { local_dir?: string; s3_prefix?: string } = {}
      if (editLocalDir.trim()) storage_config.local_dir = editLocalDir.trim()
      if (editS3Prefix.trim()) storage_config.s3_prefix = editS3Prefix.trim()
      const rawDomains = editOpenDomains.trim()
      const openDomains = rawDomains
        ? rawDomains.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean)
        : null
      return updateSpace(editing.id, {
        name: editName.trim(),
        description: editDesc.trim(),
        visibility: editVisibility,
        allow_public: editing.id === "work" ? false : editAllowPublic,
        notify_policy: editNotify,
        structure_policy_mode: editStructureMode,
        open_auto_folder_domains: openDomains,
        ingest_review_mode: editReviewMode,
        archive_default_sync_policy: editArchiveSyncPolicy,
        doc_language: editDocLanguage,
        mirror_enabled: editMirrorEnabled,
        redaction_terms: terms,
        storage_config,
      })
    },
    onSuccess: async () => {
      notify.success("空间配置已更新")
      setEditing(null)
      await invalidateSpaces()
    },
    onError: (err: Error) => notify.error(err, "更新空间失败"),
  })

  const mountMut = useMutation({
    mutationFn: () => {
      if (!mountOwner) throw new Error("no space selected")
      return setSpaceMounts(mountOwner.id, mountTargets)
    },
    onSuccess: async () => {
      notify.success("挂载关系已更新")
      setMountOwner(null)
      await invalidateSpaces()
    },
    onError: (err: Error) => notify.error(err, "更新挂载失败"),
  })

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteSpace(id),
    onSuccess: async () => {
      notify.success("空间已删除")
      await invalidateSpaces()
    },
    onError: (err: Error) => notify.error(err, "删除空间失败"),
  })

  const spaces = spacesQuery.data ?? []
  const sharedSpaces = spaces.filter((s) => s.kind === "shared")

  function openEdit(space: SpaceRecord) {
    setEditing(space)
    setEditName(space.name)
    setEditDesc(space.description)
    setEditVisibility(space.visibility)
    setEditAllowPublic(space.allow_public)
    setEditMirrorEnabled(Boolean(space.mirror_enabled))
    setEditNotify(space.notify_policy)
    setEditStructureMode(space.structure_policy_mode ?? "")
    setEditOpenDomains((space.open_auto_folder_domains ?? []).join(", "))
    setEditReviewMode(space.ingest_review_mode ?? "")
    setEditArchiveSyncPolicy(space.archive_default_sync_policy ?? "manual")
    setEditDocLanguage(space.doc_language ?? "")
    setEditTerms((space.redaction_terms ?? []).join("\n"))
    setEditLocalDir(space.storage_config?.local_dir ?? "")
    setEditS3Prefix(space.storage_config?.s3_prefix ?? "")
  }

  function openMounts(space: SpaceRecord) {
    setMountOwner(space)
    setMountTargets(space.mounted_space_ids ?? [])
  }

  return (
    <Stack gap="lg">
      <Section
        size="lg"
        gap="lg"
        title="空间管理（Spaces & Mounts）"
        description="管理私有与共享知识空间、只读挂载关系、脱敏词表与空间级 Public Wiki 锁。"
      >
        <Stack gap="md">
          <Panel padding="none">
            {spacesQuery.isLoading ? (
              <RowsSkeleton rows={3} />
            ) : spaces.length === 0 ? (
              <EmptyState title="暂无空间" description="点击下方按钮创建知识空间。" />
            ) : (
              <Rows label="空间列表">
                {spaces.map((space) => (
                  <Row key={space.id}>
                    <div className="min-w-0 flex-1">
                      <Inline gap="sm">
                        <span className="text-sm font-medium">{space.name}</span>
                        <span className="font-mono text-xs text-muted-foreground">{space.id}</span>
                        <Badge variant={space.kind === "shared" ? "secondary" : "outline"}>
                          {space.kind === "shared" ? "共享" : "私有"}
                        </Badge>
                        {space.is_custom_rules ? (
                          <Badge variant="secondary">空间规则</Badge>
                        ) : null}
                        {space.mirror_enabled ? (
                          <Badge variant="secondary">蓝图</Badge>
                        ) : null}
                        {space.visibility === "public_readonly" && space.allow_public ? (
                          <Badge variant="secondary">已公开只读</Badge>
                        ) : null}
                        {space.notify_policy !== "full" ? (
                          <Badge variant="outline">通知: {space.notify_policy}</Badge>
                        ) : null}
                        {space.structure_policy_mode ? (
                          <Badge variant="outline">目录: {space.structure_policy_mode}</Badge>
                        ) : null}
                        {space.ingest_review_mode ? (
                          <Badge variant="outline">审阅: {space.ingest_review_mode}</Badge>
                        ) : null}
                        {space.doc_language ? (
                          <Badge variant="outline">语言: {space.doc_language}</Badge>
                        ) : null}
                      </Inline>
                      <div
                        className="truncate text-xs text-muted-foreground"
                        title={space.description || undefined}
                      >
                        {space.description || "无说明"}
                        {space.mounted_space_ids.length > 0
                          ? ` · 挂载: ${space.mounted_space_ids.join(", ")}`
                          : ""}
                      </div>
                    </div>
                    <Inline gap="xs">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`空间规则 ${space.name}`}
                        title="编辑空间规则（写入与文档组织规则）"
                        onClick={() => setRulesSpace(space)}
                      >
                        <ScrollTextIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`成员管理 ${space.name}`}
                        title="成员管理"
                        onClick={() => {
                          setMemberSpace(space)
                          setSelectedUserId("")
                          setSelectedMemberRole("rw")
                        }}
                      >
                        <UsersIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`配置挂载 ${space.name}`}
                        title="配置只读挂载"
                        onClick={() => openMounts(space)}
                      >
                        <Link2Icon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`编辑空间 ${space.name}`}
                        title="编辑空间"
                        onClick={() => openEdit(space)}
                      >
                        <PencilIcon />
                      </Button>
                      {space.id !== "default" ? (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`删除空间 ${space.name}`}
                          title="删除空间"
                          onClick={async () => {
                            const ok = await confirm({
                              title: `删除空间「${space.name}」？`,
                              description: "仅空空间可删除；若存在文档或档案请先清理。",
                              confirmLabel: "删除",
                              destructive: true,
                            })
                            if (ok) deleteMut.mutate(space.id)
                          }}
                        >
                          <Trash2Icon />
                        </Button>
                      ) : (
                        <span className="inline-block size-7 shrink-0" aria-hidden="true" />
                      )}
                    </Inline>
                  </Row>
                ))}
              </Rows>
            )}
          </Panel>

          <Inline>
            <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
              <PlusIcon />创建空间
            </Button>
          </Inline>
        </Stack>
      </Section>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>创建空间</DialogTitle>
            <DialogDescription>新建独立的知识空间，隔离页面、档案与任务；创建后可再配置只读挂载与脱敏词表。</DialogDescription>
          </DialogHeader>
          <Stack gap="md">
            <Stack gap="xs">
              <Label htmlFor="create-space-id">空间 ID（必填）</Label>
              <Input
                id="create-space-id"
                aria-label="空间 ID"
                placeholder="例如：work 或 common"
                value={newId}
                onChange={(e) => setNewId(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                唯一标识，创建后不可修改；仅支持小写字母、数字和连字符（如 personal、work、common）。
              </p>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="create-space-name">空间名称（必填）</Label>
              <Input
                id="create-space-name"
                aria-label="空间名称"
                placeholder="例如：工作知识库"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                显示在侧栏空间切换器与管理列表中的名称。
              </p>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="create-space-kind">空间类型</Label>
              <Select value={newKind} onValueChange={(v) => setNewKind(v as "private" | "shared")}>
                <SelectTrigger id="create-space-kind" aria-label="空间类型" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="private">私有空间（private，禁止被其他空间挂载）</SelectItem>
                  <SelectItem value="shared">共享空间（shared，允许只读挂载）</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                私有空间隔离存放敏感内容；共享空间可被其他空间只读挂载，便于跨空间复用。
              </p>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="create-space-notify">通知策略</Label>
              <Select value={newNotify} onValueChange={(v) => setNewNotify(v as SpaceNotifyPolicy)}>
                <SelectTrigger id="create-space-notify" aria-label="通知策略" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="full">完整通知（full）</SelectItem>
                  <SelectItem value="redacted">脱敏摘要（redacted）</SelectItem>
                  <SelectItem value="mute">静默（mute）</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                控制该空间推送到 Hela 告警通知时的内容级别（完整 / 脱敏摘要 / 静默）。
              </p>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="create-space-desc">空间说明（可选）</Label>
              <Input
                id="create-space-desc"
                aria-label="空间说明"
                placeholder="例如：存放公司业务规则与排障沉淀"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
              />
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="create-space-purpose">研究目标与收录边界（可选）</Label>
              <Textarea
                id="create-space-purpose"
                aria-label="空间研究目标"
                className="min-h-20 font-mono text-xs break-words field-sizing-fixed"
                placeholder="说明该空间收什么 / 不收什么，帮助 Agent 判断内容归属"
                value={newPurpose}
                onChange={(e) => setNewPurpose(e.target.value)}
              />
            </Stack>
            <Stack gap="xs">
              <Actions align="between">
                <Label htmlFor="create-space-rules">空间规则（可选，Agent 写入前必读）</Label>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setNewRules(SPACE_RULES_TEMPLATE)}
                >
                  <SparklesIcon />
                  填入推荐模板
                </Button>
              </Actions>
              <Textarea
                id="create-space-rules"
                aria-label="空间规则"
                className="min-h-32 font-mono text-xs break-words field-sizing-fixed"
                placeholder="填写写入规则、文档组织规则、命名与脱敏规范；留空使用默认脚手架"
                value={newRules}
                onChange={(e) => setNewRules(e.target.value)}
              />
            </Stack>
            <Actions align="between">
              <Stack gap="xs">
                <Label htmlFor="create-space-mirror">蓝图空间（系统架构与字典）</Label>
                <p className="text-xs text-muted-foreground">
                  开启后在左侧导航展示「蓝图」（1 空间 = 1 蓝图），提供架构/流程 Flow Atlas 图谱与 5 类强结构化字典。
                </p>
              </Stack>
              <Switch
                id="create-space-mirror"
                checked={newMirrorEnabled}
                onCheckedChange={setNewMirrorEnabled}
                aria-label="启用蓝图"
              />
            </Actions>
          </Stack>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>取消</Button>
            <Button
              onClick={() => createMut.mutate()}
              disabled={!newId.trim() || !newName.trim() || createMut.isPending}
            >
              创建
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open) setEditing(null) }}>
        <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>编辑空间：{editing?.id}</DialogTitle>
            <DialogDescription>配置空间元信息、脱敏词表、通知策略与可选存储隔离目录。</DialogDescription>
          </DialogHeader>
          <Stack gap="md">
            <Stack gap="xs">
              <Label htmlFor="edit-space-name">空间名称（必填）</Label>
              <Input
                id="edit-space-name"
                aria-label="编辑空间名称"
                placeholder="例如：工作知识库"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
              />
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="edit-space-desc">空间说明（可选）</Label>
              <Input
                id="edit-space-desc"
                aria-label="编辑空间说明"
                placeholder="简述该空间的用途与收录范围"
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
              />
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="edit-space-visibility">可见性</Label>
              <Select value={editVisibility} onValueChange={(v) => setEditVisibility(v as SpaceVisibility)}>
                <SelectTrigger id="edit-space-visibility" aria-label="可见性" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="private">私有（private）</SelectItem>
                  <SelectItem value="public_readonly">公开只读意图（public_readonly）</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                设为「公开只读意图」并开启下方 Public Wiki 开关后，外部才可免登录只读访问。
              </p>
            </Stack>
            <Actions align="between">
              <Stack gap="xs">
                <Label htmlFor="edit-space-allow-public">允许 Public Wiki</Label>
                <p className="text-xs text-muted-foreground">
                  空间级双门禁开关；work 空间由服务端硬锁禁用。
                </p>
              </Stack>
              <Switch
                id="edit-space-allow-public"
                checked={editing?.id === "work" ? false : editAllowPublic}
                disabled={editing?.id === "work"}
                onCheckedChange={setEditAllowPublic}
                aria-label="允许 Public Wiki"
              />
            </Actions>
            <Actions align="between">
              <Stack gap="xs">
                <Label htmlFor="edit-space-mirror">启用蓝图（系统架构与字典）</Label>
                <p className="text-xs text-muted-foreground">
                  1 空间 = 1 蓝图；关闭仅隐藏入口，不删除已有蓝图数据。
                </p>
              </Stack>
              <Switch
                id="edit-space-mirror"
                checked={editMirrorEnabled}
                onCheckedChange={setEditMirrorEnabled}
                aria-label="编辑启用蓝图"
              />
            </Actions>
            <Stack gap="xs">
              <Label htmlFor="edit-space-notify">通知策略</Label>
              <Select value={editNotify} onValueChange={(v) => setEditNotify(v as SpaceNotifyPolicy)}>
                <SelectTrigger id="edit-space-notify" aria-label="编辑通知策略" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="full">完整通知（full）</SelectItem>
                  <SelectItem value="redacted">脱敏摘要（redacted）</SelectItem>
                  <SelectItem value="mute">静默（mute）</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                控制该空间推送到 Hela 通知时的内容脱敏级别。
              </p>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="edit-space-structure-mode">主题目录写入策略</Label>
              <Select
                value={editStructureMode || "__default__"}
                onValueChange={(v) => setEditStructureMode(v === "__default__" ? "" : v)}
              >
                <SelectTrigger id="edit-space-structure-mode" aria-label="空间主题目录策略" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__default__">空间默认（default 继承全局，其余默认 report）</SelectItem>
                  <SelectItem value="legacy">兼容（legacy）</SelectItem>
                  <SelectItem value="report">仅告警（report）</SelectItem>
                  <SelectItem value="enforce">强制主题目录（enforce）</SelectItem>
                </SelectContent>
              </Select>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="edit-space-open-domains">允许自动建目录的顶层域（可选）</Label>
              <Input
                id="edit-space-open-domains"
                aria-label="允许自动建目录的顶层域"
                placeholder="逗号分隔或 * 通配，留空按空间模式默认规则"
                value={editOpenDomains}
                onChange={(e) => setEditOpenDomains(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                例如：products, dev-tools 或 *；非 default 空间在非 enforce 模式下留空默认放行规范二级目录。
              </p>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="edit-space-review-mode">自动摄入审阅模式</Label>
              <Select
                value={editReviewMode || "__inherit__"}
                onValueChange={(v) => setEditReviewMode(v === "__inherit__" ? "" : v)}
              >
                <SelectTrigger id="edit-space-review-mode" aria-label="空间自动摄入审阅模式" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__inherit__">继承全局默认</SelectItem>
                  <SelectItem value="skip">可跳过（skip）</SelectItem>
                  <SelectItem value="manual">人工评审（manual）</SelectItem>
                  <SelectItem value="auto">自动评审（auto）</SelectItem>
                </SelectContent>
              </Select>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="edit-space-doc-language">内容生成语言</Label>
              <Select
                value={editDocLanguage || "__inherit__"}
                onValueChange={(v) => setEditDocLanguage(v === "__inherit__" ? "" : v)}
              >
                <SelectTrigger id="edit-space-doc-language" aria-label="空间内容生成语言" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__inherit__">继承全局默认</SelectItem>
                  <SelectItem value="zh">简体中文</SelectItem>
                  <SelectItem value="en">English</SelectItem>
                </SelectContent>
              </Select>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="edit-space-archive-sync">档案默认同步策略</Label>
              <Select
                value={editArchiveSyncPolicy}
                onValueChange={(v) => setEditArchiveSyncPolicy(v as "auto" | "manual" | "ignore")}
              >
                <SelectTrigger id="edit-space-archive-sync" aria-label="空间档案默认同步策略" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="manual">手动触发（manual）</SelectItem>
                  <SelectItem value="auto">自动同步（auto）</SelectItem>
                  <SelectItem value="ignore">忽略（ignore）</SelectItem>
                </SelectContent>
              </Select>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="edit-space-redaction">自定义脱敏词表（可选）</Label>
              <Textarea
                id="edit-space-redaction"
                aria-label="自定义脱敏词表"
                placeholder="每行一项，例如：InternalCodename"
                value={editTerms}
                onChange={(e) => setEditTerms(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                每行一个敏感词，在跨空间提炼（promote）与脱敏通知时自动替换。
              </p>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="edit-space-local-dir">独立本地存储目录（可选）</Label>
              <Input
                id="edit-space-local-dir"
                aria-label="空间独立本地存储目录"
                placeholder="留空沿用全局档案存储目录"
                value={editLocalDir}
                onChange={(e) => setEditLocalDir(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                覆盖全局 local_dir，用于将本空间大文件档案隔离到独立目录。
              </p>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="edit-space-s3-prefix">独立 S3 对象前缀（可选）</Label>
              <Input
                id="edit-space-s3-prefix"
                aria-label="空间独立 S3 前缀"
                placeholder="留空沿用全局 S3 前缀，例如 spaces/work"
                value={editS3Prefix}
                onChange={(e) => setEditS3Prefix(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                覆盖全局 s3_prefix，仅在使用对象存储后端时生效。
              </p>
            </Stack>
          </Stack>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>取消</Button>
            <Button onClick={() => updateMut.mutate()} disabled={!editName.trim() || updateMut.isPending}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={mountOwner !== null} onOpenChange={(open) => { if (!open) setMountOwner(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>配置只读挂载：{mountOwner?.name}</DialogTitle>
            <DialogDescription>选择要只读挂载的共享空间（shared）；挂载后检索与问答可合并读取其中内容，写入仍留在当前空间。</DialogDescription>
          </DialogHeader>
          <Stack gap="sm">
            {sharedSpaces.filter((s) => s.id !== mountOwner?.id).length === 0 ? (
              <p className="text-sm text-muted-foreground">暂无可挂载的共享空间，请先创建一个类型为「共享」的空间。</p>
            ) : (
              sharedSpaces
                .filter((s) => s.id !== mountOwner?.id)
                .map((target) => {
                  const checked = mountTargets.includes(target.id)
                  return (
                    <Actions key={target.id} align="between">
                      <span className="text-sm">
                        {target.name} <span className="font-mono text-xs text-muted-foreground">({target.id})</span>
                      </span>
                      <Switch
                        checked={checked}
                        aria-label={`挂载 ${target.id}`}
                        onCheckedChange={(next) => {
                          setMountTargets((prev) =>
                            next ? [...new Set([...prev, target.id])] : prev.filter((id) => id !== target.id),
                          )
                        }}
                      />
                    </Actions>
                  )
                })
            )}
          </Stack>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMountOwner(null)}>取消</Button>
            <Button onClick={() => mountMut.mutate()} disabled={mountMut.isPending}>
              保存挂载
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={memberSpace !== null} onOpenChange={(open) => { if (!open) setMemberSpace(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>空间成员：{memberSpace?.name}</DialogTitle>
            <DialogDescription>分配或调整用户在此空间的读写权限（r / rw / admin）。</DialogDescription>
          </DialogHeader>
          <Stack gap="md">
            <Inline gap="sm">
              <Select value={selectedUserId} onValueChange={setSelectedUserId}>
                <SelectTrigger aria-label="选择成员用户">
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
                <SelectTrigger aria-label="选择成员角色">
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
                onClick={() => upsertMemberMut.mutate()}
                disabled={!selectedUserId || upsertMemberMut.isPending}
              >
                添加 / 更新
              </Button>
            </Inline>

            <Panel padding="none">
              {membersQuery.isLoading ? (
                <RowsSkeleton rows={2} />
              ) : (membersQuery.data?.members ?? []).length === 0 ? (
                <EmptyState title="暂无显式成员" description="全局管理员默认拥有全空间权限；可在此为普通成员授权。" />
              ) : (
                <Rows label="空间成员">
                  {(membersQuery.data?.members ?? []).map((m) => (
                    <Row key={m.user_id}>
                      <Actions align="between">
                        <Inline gap="sm">
                          <span className="font-medium">{m.display_name || m.username || m.user_id}</span>
                          {m.username ? <Badge variant="outline">{m.username}</Badge> : null}
                          <Badge variant="secondary">{m.role}</Badge>
                        </Inline>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`移除成员 ${m.username || m.user_id}`}
                          onClick={() => removeMemberMut.mutate(m.user_id)}
                        >
                          <Trash2Icon />
                        </Button>
                      </Actions>
                    </Row>
                  ))}
                </Rows>
              )}
            </Panel>
          </Stack>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMemberSpace(null)}>关闭</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <SpaceRulesEditorDialog
        spaceId={rulesSpace?.id ?? null}
        spaceName={rulesSpace?.name}
        open={rulesSpace !== null}
        onOpenChange={(open) => { if (!open) setRulesSpace(null) }}
        onSaved={invalidateSpaces}
      />
    </Stack>
  )
}
