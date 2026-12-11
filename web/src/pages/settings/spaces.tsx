import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowRightIcon,
  Link2Icon,
  PencilIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react"
import { useNavigate } from "react-router"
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
import { useApp } from "@/context/app-context"
import { useAuth } from "@/context/auth-context"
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
import type { SpaceNotifyPolicy, SpaceRecord, SpaceRole } from "@/types"

function countPolicyOverrides(space: SpaceRecord): number {
  let count = 0
  if (space.doc_language) count += 1
  if (space.structure_policy_mode) count += 1
  if (space.ingest_review_mode) count += 1
  if (space.archive_default_sync_policy) count += 1
  if ((space.open_auto_folder_domains?.length ?? 0) > 0) count += 1
  if ((space.redaction_terms?.length ?? 0) > 0) count += 1
  return count
}

function hasStorageOverride(space: SpaceRecord): boolean {
  return Boolean(space.storage_config?.local_dir?.trim() || space.storage_config?.s3_prefix?.trim())
}

export function SpacesSection() {
  const { settings } = useApp()
  const { isGlobalAdmin, switchSpace } = useAuth()
  const confirm = useConfirm()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const publicWikiEnabled = Boolean(settings?.public_wiki_enabled)

  const spacesQuery = useQuery({
    queryKey: ["spaces"],
    queryFn: () => listSpaces(false),
  })

  const [createOpen, setCreateOpen] = React.useState(false)
  const [newId, setNewId] = React.useState("")
  const [newName, setNewName] = React.useState("")
  const [newKind, setNewKind] = React.useState<"private" | "shared">("private")
  const [newDesc, setNewDesc] = React.useState("")
  const [newMirrorEnabled, setNewMirrorEnabled] = React.useState(false)

  const [editing, setEditing] = React.useState<SpaceRecord | null>(null)
  const [editName, setEditName] = React.useState("")
  const [editDesc, setEditDesc] = React.useState("")
  const [editPublicReadonly, setEditPublicReadonly] = React.useState(false)
  const [editMirrorEnabled, setEditMirrorEnabled] = React.useState(false)
  const [editNotify, setEditNotify] = React.useState<SpaceNotifyPolicy>("full")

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
        mirror_enabled: newMirrorEnabled,
      }),
    onSuccess: async () => {
      notify.success("空间已创建")
      setCreateOpen(false)
      setNewId("")
      setNewName("")
      setNewDesc("")
      setNewKind("private")
      setNewMirrorEnabled(false)
      await invalidateSpaces()
    },
    onError: (err: Error) => notify.error(err, "创建空间失败"),
  })

  const updateMut = useMutation({
    mutationFn: () => {
      if (!editing) throw new Error("no space selected")
      return updateSpace(editing.id, {
        name: editName.trim(),
        description: editDesc.trim(),
        ...(isGlobalAdmin
          ? { visibility: editPublicReadonly ? "public_readonly" : "private" }
          : {}),
        notify_policy: editNotify,
        mirror_enabled: editMirrorEnabled,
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
    setEditPublicReadonly(space.visibility === "public_readonly")
    setEditMirrorEnabled(Boolean(space.mirror_enabled))
    setEditNotify(space.notify_policy)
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
        title="空间管理"
        description="管理私有与共享知识空间的创建、可见性、只读挂载与成员权限；单空间的规则定位、写入策略、脱敏词表与存储覆写请进入对应「空间设置」。"
      >
        <Stack gap="md">
          <Panel padding="none">
            {spacesQuery.isLoading ? (
              <RowsSkeleton rows={3} />
            ) : spaces.length === 0 ? (
              <EmptyState title="暂无空间" description="点击下方按钮创建知识空间。" />
            ) : (
              <Rows label="空间列表">
                {spaces.map((space) => {
                  const totalOverrides =
                    countPolicyOverrides(space) + (hasStorageOverride(space) ? 1 : 0)
                  const isPublic = space.visibility === "public_readonly"
                  return (
                    <Row key={space.id}>
                      <div className="min-w-0 flex-1">
                        <Inline gap="sm" wrap>
                          <span className="text-sm font-medium">{space.name}</span>
                          <span className="font-mono text-xs text-muted-foreground">{space.id}</span>
                          <Badge variant={space.kind === "shared" ? "secondary" : "outline"}>
                            {space.kind === "shared" ? "共享" : "私有"}
                          </Badge>
                          {space.mirror_enabled ? (
                            <Badge variant="secondary">蓝图</Badge>
                          ) : null}
                          {isPublic ? (
                            <Badge variant={publicWikiEnabled ? "secondary" : "outline"}>
                              {publicWikiEnabled ? "已公开只读" : "公开只读（全局未开启）"}
                            </Badge>
                          ) : null}
                          {space.is_custom_rules ? (
                            <Badge variant="outline">自定义规则</Badge>
                          ) : null}
                          {totalOverrides > 0 ? (
                            <Badge variant="outline">覆写 {totalOverrides} 项</Badge>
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
                          {space.notify_policy !== "full"
                            ? ` · 通知: ${space.notify_policy}`
                            : ""}
                        </div>
                      </div>
                      <Inline gap="xs">
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`空间设置 ${space.name}`}
                          title="前往该空间的规则与策略设置"
                          onClick={() => {
                            switchSpace(space.id)
                            navigate("/space/settings")
                          }}
                        >
                          <SlidersHorizontalIcon />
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
                  )
                })}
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
        <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>创建空间</DialogTitle>
            <DialogDescription>
              新建空间默认继承全局语言、目录、审阅与档案同步策略；创建后可按需在编辑或空间规则中覆写。
            </DialogDescription>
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
                唯一标识，创建后不可修改；仅支持小写字母、数字和连字符。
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
              <Label htmlFor="create-space-desc">空间说明（可选）</Label>
              <Input
                id="create-space-desc"
                aria-label="空间说明"
                placeholder="简述该空间的用途与收录范围"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
              />
            </Stack>
            <Actions align="between">
              <Stack gap="xs">
                <Label htmlFor="create-space-mirror">启用蓝图（系统架构与字典）</Label>
                <p className="text-xs text-muted-foreground">
                  开启后在侧栏展示「蓝图」，提供 Flow Atlas 图谱与结构化字典。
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
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>编辑空间：{editing?.id}</DialogTitle>
            <DialogDescription>调整空间基础属性；下方折叠区仅在需要偏离全局默认时填写。</DialogDescription>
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
            {isGlobalAdmin ? (
              <Actions align="between">
                <Stack gap="xs">
                  <Label htmlFor="edit-space-public-readonly">公开只读访问</Label>
                  <p className="text-xs text-muted-foreground">
                    {publicWikiEnabled
                      ? "允许外部免登录只读浏览本空间的 Wiki 文档（全局公开访问已开启）。"
                      : "允许外部免登录只读浏览本空间的 Wiki 文档；当前全局公开访问未开启，需先在「设置 › 访问控制」启用后生效。"}
                  </p>
                </Stack>
                <Switch
                  id="edit-space-public-readonly"
                  checked={editPublicReadonly}
                  onCheckedChange={async (checked) => {
                    if (!checked) {
                      setEditPublicReadonly(false)
                      return
                    }
                    const isPrivateKind = editing?.kind === "private"
                    const ok = await confirm({
                      title: isPrivateKind ? "确认公开私有空间" : "开启公开只读访问",
                      description: `开启后，当「设置 › 访问控制」启用全局公开只读访问时，外部访客无需登录即可只读浏览空间「${editing?.name ?? ""}」（${editing?.id ?? ""}）下的 Wiki 文档。请确认该空间不包含敏感内容。`,
                      confirmLabel: "确认开启",
                      destructive: isPrivateKind,
                      typeToConfirm: isPrivateKind ? editing?.id : undefined,
                    })
                    if (ok) setEditPublicReadonly(true)
                  }}
                  aria-label="公开只读访问"
                />
              </Actions>
            ) : null}
            <Actions align="between">
              <Stack gap="xs">
                <Label htmlFor="edit-space-mirror">启用蓝图（系统架构与字典）</Label>
                <p className="text-xs text-muted-foreground">
                  1 空间 = 1 蓝图；关闭后禁止写入蓝图并跳过对话蓝图注入（已有蓝图仍可只读查看）。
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
                控制该空间推送外部告警通知时的内容脱敏级别。
              </p>
            </Stack>

            {editing ? (
              <div className="flex items-center justify-between gap-3 rounded-md border border-border/70 bg-muted/25 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-foreground">规则定位、写入策略覆写、脱敏词表与独立存储</p>
                  <p className="text-xs text-muted-foreground">统一在「知识库 › 空间设置」维护，避免多处重复配置。</p>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const targetId = editing.id
                    setEditing(null)
                    switchSpace(targetId)
                    navigate(`/space/settings?space=${encodeURIComponent(targetId)}&tab=policies`)
                  }}
                >
                  前往空间设置
                  <ArrowRightIcon className="size-3.5" />
                </Button>
              </div>
            ) : null}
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
        <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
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
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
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
    </Stack>
  )
}
