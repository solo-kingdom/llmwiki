import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { PencilIcon, PlusIcon, Trash2Icon, UserCheckIcon } from "lucide-react"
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
import { useApp } from "@/context/app-context"
import { useAuth } from "@/context/auth-context"
import { createUser, deleteUser, listUsers, updateUser } from "@/lib/api"
import type { UserAdminItem, UserRole, UserStatus } from "@/types"
import { SettingRow, useSettingsSave } from "./shared"

export function UsersSection() {
  const { settings } = useApp()
  const { user: currentUser } = useAuth()
  const saveSettings = useSettingsSave()
  const confirm = useConfirm()
  const queryClient = useQueryClient()

  const usersQuery = useQuery({
    queryKey: ["admin-users"],
    queryFn: listUsers,
  })

  const [createOpen, setCreateOpen] = React.useState(false)
  const [newUsername, setNewUsername] = React.useState("")
  const [newDisplayName, setNewDisplayName] = React.useState("")
  const [newEmail, setNewEmail] = React.useState("")
  const [newPassword, setNewPassword] = React.useState("")
  const [newRole, setNewRole] = React.useState<UserRole>("member")
  const [newAllowPromote, setNewAllowPromote] = React.useState(false)
  const [newCreateSpace, setNewCreateSpace] = React.useState(true)

  const [editing, setEditing] = React.useState<UserAdminItem | null>(null)
  const [editDisplayName, setEditDisplayName] = React.useState("")
  const [editEmail, setEditEmail] = React.useState("")
  const [editRole, setEditRole] = React.useState<UserRole>("member")
  const [editStatus, setEditStatus] = React.useState<UserStatus>("active")
  const [editAllowPromote, setEditAllowPromote] = React.useState(false)
  const [editPassword, setEditPassword] = React.useState("")

  const createMut = useMutation({
    mutationFn: () =>
      createUser({
        username: newUsername.trim(),
        ...(newDisplayName.trim() ? { display_name: newDisplayName.trim() } : {}),
        ...(newEmail.trim() ? { email: newEmail.trim() } : {}),
        ...(newPassword ? { password: newPassword } : {}),
        role: newRole,
        allow_promote: newAllowPromote,
        create_personal_space: newCreateSpace,
      }),
    onSuccess: async () => {
      notify.success("用户已创建")
      setCreateOpen(false)
      setNewUsername("")
      setNewDisplayName("")
      setNewEmail("")
      setNewPassword("")
      setNewRole("member")
      setNewAllowPromote(false)
      setNewCreateSpace(true)
      await queryClient.invalidateQueries({ queryKey: ["admin-users"] })
      await queryClient.invalidateQueries({ queryKey: ["spaces"] })
      await queryClient.invalidateQueries({ queryKey: ["auth-me"] })
    },
    onError: (err: Error) => notify.error(err, "创建用户失败"),
  })

  const updateMut = useMutation({
    mutationFn: () => {
      if (!editing) throw new Error("no user selected")
      return updateUser(editing.id, {
        display_name: editDisplayName.trim(),
        email: editEmail.trim(),
        role: editRole,
        status: editStatus,
        allow_promote: editAllowPromote,
        ...(editPassword ? { password: editPassword } : {}),
      })
    },
    onSuccess: async () => {
      notify.success("用户信息已更新")
      setEditing(null)
      setEditPassword("")
      await queryClient.invalidateQueries({ queryKey: ["admin-users"] })
      await queryClient.invalidateQueries({ queryKey: ["auth-me"] })
    },
    onError: (err: Error) => notify.error(err, "更新用户失败"),
  })

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteUser(id),
    onSuccess: async () => {
      notify.success("用户已删除")
      await queryClient.invalidateQueries({ queryKey: ["admin-users"] })
    },
    onError: (err: Error) => notify.error(err, "删除用户失败"),
  })

  function openEdit(u: UserAdminItem) {
    setEditing(u)
    setEditDisplayName(u.display_name)
    setEditEmail(u.email)
    setEditRole(u.role)
    setEditStatus(u.status)
    setEditAllowPromote(u.allow_promote)
    setEditPassword("")
  }

  const users = usersQuery.data ?? []

  return (
    <>
      <Section size="lg" gap="lg" title="多用户策略" description="控制自助注册与新用户默认私有空间。">
        <Panel padding="none">
          <Rows label="多用户策略">
            <SettingRow
              label="开放公开自助注册"
              description="开启后访客可在登录页自行注册普通成员账号"
              control={
                <Switch
                  aria-label="开放公开自助注册"
                  checked={Boolean(settings?.auth_self_registration_enabled)}
                  onCheckedChange={(checked) => saveSettings.mutate({ auth_self_registration_enabled: checked })}
                />
              }
            />
            <SettingRow
              label="新用户自动创建私有空间"
              description="新注册、管理员创建或 OAuth2 首次建号时自动分配专属空间"
              control={
                <Switch
                  aria-label="新用户自动创建私有空间"
                  checked={settings?.auth_auto_create_personal_space !== false}
                  onCheckedChange={(checked) => saveSettings.mutate({ auth_auto_create_personal_space: checked })}
                />
              }
            />
          </Rows>
        </Panel>
      </Section>

      <Section size="lg" gap="lg" title="用户列表" description="管理本地账号、系统角色、状态及密码重置。">
        <Panel padding="none">
          {usersQuery.isLoading ? (
            <RowsSkeleton rows={3} />
          ) : users.length === 0 ? (
            <EmptyState
              title="暂无本地用户"
              description="创建第一个管理员或成员账号，立即启用多用户认证。"
              action={
                <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
                  <PlusIcon />新建用户
                </Button>
              }
            />
          ) : (
            <Rows label="用户列表">
              {users.map((u) => (
                <Row key={u.id}>
                  <Actions align="between">
                    <Stack gap="xs">
                      <Inline gap="sm" wrap>
                        <UserCheckIcon className="llmwiki-tone-indigo" />
                        <span className="font-medium">{u.display_name || u.username}</span>
                        <Badge variant="outline" className="font-mono text-xs">{u.username}</Badge>
                        <Badge variant={u.role === "admin" ? "secondary" : "outline"}>
                          {u.role === "admin" ? "管理员" : "成员"}
                        </Badge>
                        {u.status === "disabled" ? <Badge variant="destructive">已禁用</Badge> : null}
                      </Inline>
                      <span className="llmwiki-auth-hint">
                        默认空间：{u.default_space_id || "default"} · 授权空间 {Object.keys(u.space_roles ?? {}).length} 个 · OAuth {(u.identities ?? []).length} · Key {u.api_key_count ?? 0}
                      </span>
                    </Stack>
                    <Inline gap="xs">
                      <Button size="sm" variant="ghost" aria-label={`编辑 ${u.username}`} onClick={() => openEdit(u)}>
                        <PencilIcon />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={currentUser?.id === u.id}
                        aria-label={`删除 ${u.username}`}
                        onClick={async () => {
                          const ok = await confirm({
                            title: `删除用户「${u.username}」？`,
                            description: "将同步清理该用户的空间成员授权、OAuth 绑定与 API Key。",
                            confirmLabel: "确认删除",
                          })
                          if (ok) deleteMut.mutate(u.id)
                        }}
                      >
                        <Trash2Icon />
                      </Button>
                    </Inline>
                  </Actions>
                </Row>
              ))}
            </Rows>
          )}
        </Panel>
        {users.length > 0 ? (
          <Actions align="end">
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <PlusIcon />新建用户
            </Button>
          </Actions>
        ) : null}
      </Section>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>新建用户</DialogTitle>
            <DialogDescription>创建本地或 OAuth2 预建用户账号。</DialogDescription>
          </DialogHeader>
          <Stack gap="md">
            <label className="llmwiki-auth-field">
              <span className="llmwiki-auth-label">用户名</span>
              <Input aria-label="新用户名" placeholder="alice" value={newUsername} onChange={(e) => setNewUsername(e.target.value)} />
            </label>
            <label className="llmwiki-auth-field">
              <span className="llmwiki-auth-label">显示名</span>
              <Input aria-label="新用户显示名" placeholder="Alice" value={newDisplayName} onChange={(e) => setNewDisplayName(e.target.value)} />
            </label>
            <label className="llmwiki-auth-field">
              <span className="llmwiki-auth-label">邮箱（可选）</span>
              <Input aria-label="新用户邮箱" placeholder="alice@example.com" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} />
            </label>
            <label className="llmwiki-auth-field">
              <span className="llmwiki-auth-label">初始密码（留空则仅允许 OAuth2）</span>
              <Input type="password" aria-label="新用户密码" placeholder="至少 8 位" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
            </label>
            <Actions align="between">
              <span>系统角色</span>
              <Select value={newRole} onValueChange={(v) => setNewRole(v as UserRole)}>
                <SelectTrigger aria-label="新用户角色"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="member">成员 (member)</SelectItem>
                  <SelectItem value="admin">管理员 (admin)</SelectItem>
                </SelectContent>
              </Select>
            </Actions>
            <Actions align="between">
              <span>允许跨空间脱敏提炼（promote）</span>
              <Switch checked={newAllowPromote} onCheckedChange={setNewAllowPromote} aria-label="新用户允许提炼" />
            </Actions>
            <Actions align="between">
              <span>自动创建个人私有空间</span>
              <Switch checked={newCreateSpace} onCheckedChange={setNewCreateSpace} aria-label="自动创建私有空间" />
            </Actions>
          </Stack>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>取消</Button>
            <Button onClick={() => createMut.mutate()} disabled={!newUsername.trim() || createMut.isPending}>
              创建
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(editing)} onOpenChange={(open) => { if (!open) setEditing(null) }}>
        <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>编辑用户：{editing?.username}</DialogTitle>
            <DialogDescription>修改角色、启停状态或重置密码（将使旧会话立即失效）。</DialogDescription>
          </DialogHeader>
          <Stack gap="md">
            <label className="llmwiki-auth-field">
              <span className="llmwiki-auth-label">显示名</span>
              <Input aria-label="编辑显示名" value={editDisplayName} onChange={(e) => setEditDisplayName(e.target.value)} />
            </label>
            <label className="llmwiki-auth-field">
              <span className="llmwiki-auth-label">邮箱</span>
              <Input aria-label="编辑邮箱" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} />
            </label>
            <Actions align="between">
              <span>系统角色</span>
              <Select value={editRole} onValueChange={(v) => setEditRole(v as UserRole)}>
                <SelectTrigger aria-label="编辑角色"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="member">成员 (member)</SelectItem>
                  <SelectItem value="admin">管理员 (admin)</SelectItem>
                </SelectContent>
              </Select>
            </Actions>
            <Actions align="between">
              <span>账号状态</span>
              <Select value={editStatus} onValueChange={(v) => setEditStatus(v as UserStatus)}>
                <SelectTrigger aria-label="编辑状态"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">正常 (active)</SelectItem>
                  <SelectItem value="disabled">禁用 (disabled)</SelectItem>
                </SelectContent>
              </Select>
            </Actions>
            <Actions align="between">
              <span>允许跨空间脱敏提炼</span>
              <Switch checked={editAllowPromote} onCheckedChange={setEditAllowPromote} aria-label="编辑允许提炼" />
            </Actions>
            <label className="llmwiki-auth-field">
              <span className="llmwiki-auth-label">重置密码（留空则不修改）</span>
              <Input type="password" aria-label="重置密码" placeholder="至少 8 位" value={editPassword} onChange={(e) => setEditPassword(e.target.value)} />
            </label>
          </Stack>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>取消</Button>
            <Button onClick={() => updateMut.mutate()} disabled={updateMut.isPending}>保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
