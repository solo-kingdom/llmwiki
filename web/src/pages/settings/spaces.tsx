import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link2Icon, PencilIcon, PlusIcon, Trash2Icon, UsersIcon } from "lucide-react"
import { useConfirm } from "@/components/blocks/confirm"
import { notify } from "@/components/blocks/notify"
import { EmptyState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { Actions, Inline, Panel, Row, Rows, Section, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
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
  const [newNotify, setNewNotify] = React.useState<SpaceNotifyPolicy>("full")

  const [editing, setEditing] = React.useState<SpaceRecord | null>(null)
  const [editName, setEditName] = React.useState("")
  const [editDesc, setEditDesc] = React.useState("")
  const [editVisibility, setEditVisibility] = React.useState<SpaceVisibility>("private")
  const [editAllowPublic, setEditAllowPublic] = React.useState(false)
  const [editNotify, setEditNotify] = React.useState<SpaceNotifyPolicy>("full")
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
  }

  const createMut = useMutation({
    mutationFn: () =>
      createSpace({
        id: newId.trim().toLowerCase(),
        name: newName.trim(),
        description: newDesc.trim(),
        kind: newKind,
        notify_policy: newNotify,
      }),
    onSuccess: async () => {
      notify.success("空间已创建")
      setCreateOpen(false)
      setNewId("")
      setNewName("")
      setNewDesc("")
      setNewKind("private")
      setNewNotify("full")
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
      return updateSpace(editing.id, {
        name: editName.trim(),
        description: editDesc.trim(),
        visibility: editVisibility,
        allow_public: editing.id === "work" ? false : editAllowPublic,
        notify_policy: editNotify,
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
    setEditNotify(space.notify_policy)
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
                        {space.visibility === "public_readonly" && space.allow_public ? (
                          <Badge variant="secondary">已公开只读</Badge>
                        ) : null}
                        {space.notify_policy !== "full" ? (
                          <Badge variant="outline">通知: {space.notify_policy}</Badge>
                        ) : null}
                      </Inline>
                      <div className="truncate text-xs text-muted-foreground">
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
                      ) : null}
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
        <DialogContent>
          <DialogHeader>
            <DialogTitle>创建空间</DialogTitle>
            <DialogDescription>空间 ID 仅支持小写字母、数字和连字符（如 personal、work、common）。</DialogDescription>
          </DialogHeader>
          <Stack gap="md">
            <Input
              aria-label="空间 ID"
              placeholder="例如：work 或 common"
              value={newId}
              onChange={(e) => setNewId(e.target.value)}
            />
            <Input
              aria-label="空间名称"
              placeholder="例如：工作知识库"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <Select value={newKind} onValueChange={(v) => setNewKind(v as "private" | "shared")}>
              <SelectTrigger aria-label="空间类型">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="private">私有空间（private，禁止被其他空间挂载）</SelectItem>
                <SelectItem value="shared">共享空间（shared，允许只读挂载）</SelectItem>
              </SelectContent>
            </Select>
            <Select value={newNotify} onValueChange={(v) => setNewNotify(v as SpaceNotifyPolicy)}>
              <SelectTrigger aria-label="通知策略">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="full">完整通知（full）</SelectItem>
                <SelectItem value="redacted">脱敏摘要（redacted）</SelectItem>
                <SelectItem value="mute">静默（mute）</SelectItem>
              </SelectContent>
            </Select>
            <Input
              aria-label="空间说明"
              placeholder="可选说明"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
            />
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
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>编辑空间：{editing?.id}</DialogTitle>
            <DialogDescription>配置空间元信息、脱敏词表、通知策略与可选存储隔离目录。</DialogDescription>
          </DialogHeader>
          <Stack gap="md">
            <Input aria-label="编辑空间名称" value={editName} onChange={(e) => setEditName(e.target.value)} />
            <Input aria-label="编辑空间说明" placeholder="说明" value={editDesc} onChange={(e) => setEditDesc(e.target.value)} />
            <Select value={editVisibility} onValueChange={(v) => setEditVisibility(v as SpaceVisibility)}>
              <SelectTrigger aria-label="可见性">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="private">私有（private）</SelectItem>
                <SelectItem value="public_readonly">公开只读意图（public_readonly）</SelectItem>
              </SelectContent>
            </Select>
            <Actions align="between">
              <span className="text-sm">允许 Public Wiki（work 空间硬锁禁用）</span>
              <Switch
                checked={editing?.id === "work" ? false : editAllowPublic}
                disabled={editing?.id === "work"}
                onCheckedChange={setEditAllowPublic}
                aria-label="允许 Public Wiki"
              />
            </Actions>
            <Select value={editNotify} onValueChange={(v) => setEditNotify(v as SpaceNotifyPolicy)}>
              <SelectTrigger aria-label="编辑通知策略">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="full">完整通知（full）</SelectItem>
                <SelectItem value="redacted">脱敏摘要（redacted）</SelectItem>
                <SelectItem value="mute">静默（mute）</SelectItem>
              </SelectContent>
            </Select>
            <Stack gap="xs">
              <span className="text-xs font-medium text-muted-foreground">自定义脱敏词表（每行一项，用于 promote 与通知）</span>
              <Textarea
                aria-label="自定义脱敏词表"
                placeholder="例如：InternalCodename"
                value={editTerms}
                onChange={(e) => setEditTerms(e.target.value)}
              />
            </Stack>
            <Input
              aria-label="空间独立本地存储目录"
              placeholder="可选覆盖 local_dir"
              value={editLocalDir}
              onChange={(e) => setEditLocalDir(e.target.value)}
            />
            <Input
              aria-label="空间独立 S3 前缀"
              placeholder="可选覆盖 s3_prefix"
              value={editS3Prefix}
              onChange={(e) => setEditS3Prefix(e.target.value)}
            />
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
            <DialogDescription>仅可挂载 kind = shared 的共享空间；写入始终留在当前空间。</DialogDescription>
          </DialogHeader>
          <Stack gap="sm">
            {sharedSpaces.filter((s) => s.id !== mountOwner?.id).length === 0 ? (
              <p className="text-sm text-muted-foreground">暂无可挂载的共享空间，请先创建一个 shared 空间。</p>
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
    </Stack>
  )
}
