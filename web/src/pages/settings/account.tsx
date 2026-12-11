import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CopyIcon, ExternalLinkIcon, EyeIcon, KeyRoundIcon, PencilIcon, PlusIcon, Trash2Icon, UnlinkIcon } from "lucide-react"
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
import { useApp } from "@/context/app-context"
import { useAuth } from "@/context/auth-context"
import {
  changeMyPassword,
  createApiKey,
  deleteApiKey,
  deleteMyIdentity,
  listApiKeys,
  listMyIdentities,
  revealApiKey,
  updateApiKey,
  updateSettings,
} from "@/lib/api"
import { agentHandoffText, apiKeyCurlExample, copyToClipboard } from "@/lib/apikeys"
import type { ApiKey, CreatedApiKey, SpaceRole } from "@/types"
import { SettingRow } from "./shared"

const ROLE_ORDER: SpaceRole[] = ["r", "rw", "admin"]

async function copyText(text: string, label: string) {
  try {
    await copyToClipboard(text)
    notify.success(`已复制${label}`)
  } catch (error) {
    notify.error(error, `复制${label}失败`)
  }
}

export function AccountSection() {
  const { settings, refresh } = useApp()
  const { me, user, visibleSpaces, allowPromote, refreshMe } = useAuth()
  const confirm = useConfirm()
  const queryClient = useQueryClient()

  const uiLangMut = useMutation({
    mutationFn: (ui_language: string) => updateSettings({ ui_language }),
    onSuccess: async () => {
      await refresh()
      notify.success("界面语言已保存")
    },
    onError: (err: Error) => notify.error(err, "保存界面语言失败"),
  })

  const uiLanguageSection = settings ? (
    <Section size="lg" gap="lg" title="界面偏好" description="控制 Web 界面显示语言（与文档内容生成语言相互独立）。">
      <Panel padding="none">
        <Rows label="界面偏好">
          <SettingRow
            label="界面语言"
            control={
              <Select
                value={settings.ui_language}
                disabled={uiLangMut.isPending}
                onValueChange={(value) => uiLangMut.mutate(value)}
              >
                <SelectTrigger aria-label="界面语言" className="w-40"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="zh">简体中文</SelectItem>
                  <SelectItem value="en">English</SelectItem>
                </SelectContent>
              </Select>
            }
          />
        </Rows>
      </Panel>
    </Section>
  ) : null

  const [displayNameDraft, setDisplayNameDraft] = React.useState<string | null>(null)
  const displayName = displayNameDraft ?? user?.display_name ?? ""
  const [currentPassword, setCurrentPassword] = React.useState("")
  const [newPassword, setNewPassword] = React.useState("")
  const [confirmPassword, setConfirmPassword] = React.useState("")

  const canManageCredentials = me?.can_manage_credentials !== false

  const identitiesQuery = useQuery({
    queryKey: ["my-identities"],
    queryFn: listMyIdentities,
    enabled: Boolean(user) && canManageCredentials,
  })

  const myKeysQuery = useQuery({
    queryKey: ["my-api-keys"],
    queryFn: () => listApiKeys(true),
    enabled: Boolean(user) && canManageCredentials,
  })

  const saveProfileMut = useMutation({
    mutationFn: async () => {
      if (newPassword) {
        if (newPassword.length < 8) throw new Error("新密码至少需要 8 位字符")
        if (newPassword !== confirmPassword) throw new Error("两次输入的新密码不一致")
      }
      return changeMyPassword({
        ...(displayName.trim() !== (user?.display_name ?? "") ? { display_name: displayName.trim() } : {}),
        ...(newPassword ? { current_password: currentPassword, new_password: newPassword } : {}),
      })
    },
    onSuccess: async () => {
      notify.success("个人账号信息已更新")
      setDisplayNameDraft(null)
      setCurrentPassword("")
      setNewPassword("")
      setConfirmPassword("")
      await refreshMe()
    },
    onError: (err: Error) => notify.error(err, "更新个人账号失败"),
  })

  const unlinkMut = useMutation({
    mutationFn: (id: string) => deleteMyIdentity(id),
    onSuccess: async () => {
      notify.success("已解绑第三方身份")
      await queryClient.invalidateQueries({ queryKey: ["my-identities"] })
    },
    onError: (err: Error) => notify.error(err, "解绑失败"),
  })

  // Personal API key creation & reveal
  const [createKeyOpen, setCreateKeyOpen] = React.useState(false)
  const [keyName, setKeyName] = React.useState("")
  const [defaultSpaceId, setDefaultSpaceId] = React.useState(visibleSpaces[0]?.id ?? "default")
  const [roleMatrix, setRoleMatrix] = React.useState<Record<string, SpaceRole | "none">>({})
  const [grantPromote, setGrantPromote] = React.useState(false)
  const [createdKey, setCreatedKey] = React.useState<CreatedApiKey | null>(null)
  const [viewedKey, setViewedKey] = React.useState<CreatedApiKey | null>(null)
  const [revealingId, setRevealingId] = React.useState<string | null>(null)
  const [editingKey, setEditingKey] = React.useState<ApiKey | null>(null)
  const [editKeyName, setEditKeyName] = React.useState("")
  const [editDefaultSpaceId, setEditDefaultSpaceId] = React.useState(visibleSpaces[0]?.id ?? "default")
  const [editRoleMatrix, setEditRoleMatrix] = React.useState<Record<string, SpaceRole | "none">>({})
  const [editGrantPromote, setEditGrantPromote] = React.useState(false)

  const apiBase = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8080"

  const createKeyMut = useMutation({
    mutationFn: () => {
      const scopedSpaces: Record<string, SpaceRole> = {}
      for (const s of visibleSpaces) {
        const chosen = roleMatrix[s.id]
        if (chosen && chosen !== "none") {
          scopedSpaces[s.id] = chosen
        }
      }
      if (Object.keys(scopedSpaces).length === 0 && visibleSpaces[0]) {
        const first = visibleSpaces[0]
        scopedSpaces[first.id] = first.role === "r" ? "r" : "rw"
      }
      const chosenDefault =
        scopedSpaces[defaultSpaceId] ? defaultSpaceId : (Object.keys(scopedSpaces)[0] ?? "default")
      return createApiKey({
        name: keyName.trim(),
        default_space_id: chosenDefault,
        scopes: {
          spaces: scopedSpaces,
          allow_promote: allowPromote && grantPromote,
        },
      })
    },
    onSuccess: async (res) => {
      setCreatedKey(res)
      setKeyName("")
      setRoleMatrix({})
      setGrantPromote(false)
      await queryClient.invalidateQueries({ queryKey: ["my-api-keys"] })
    },
    onError: (err: Error) => notify.error(err, "创建 API Key 失败"),
  })

  const deleteKeyMut = useMutation({
    mutationFn: (id: string) => deleteApiKey(id),
    onSuccess: async () => {
      notify.success("已吊销 API Key")
      await queryClient.invalidateQueries({ queryKey: ["my-api-keys"] })
    },
    onError: (err: Error) => notify.error(err, "吊销失败"),
  })

  const editScopedSpaces = React.useMemo(() => {
    const scoped: Record<string, SpaceRole> = {}
    for (const s of visibleSpaces) {
      const chosen = editRoleMatrix[s.id]
      if (chosen && chosen !== "none") {
        scoped[s.id] = chosen
      }
    }
    return scoped
  }, [visibleSpaces, editRoleMatrix])

  function openEditKeyDialog(item: ApiKey) {
    const itemSpaces = item.scopes?.spaces ?? {}
    const wildcardRole = itemSpaces["*"]
    const nextMatrix: Record<string, SpaceRole | "none"> = {}
    for (const s of visibleSpaces) {
      const rawRole = itemSpaces[s.id] ?? wildcardRole
      if (!rawRole) {
        nextMatrix[s.id] = "none"
        continue
      }
      const maxIdx = ROLE_ORDER.indexOf(s.role)
      const curIdx = ROLE_ORDER.indexOf(rawRole)
      nextMatrix[s.id] = curIdx > maxIdx ? s.role : rawRole
    }
    const candidateDefault = item.default_space_id || visibleSpaces[0]?.id || "default"
    const firstAllowed = visibleSpaces.find((s) => nextMatrix[s.id] && nextMatrix[s.id] !== "none")?.id
    setEditKeyName(item.name)
    setEditRoleMatrix(nextMatrix)
    setEditDefaultSpaceId(
      nextMatrix[candidateDefault] && nextMatrix[candidateDefault] !== "none"
        ? candidateDefault
        : (firstAllowed ?? candidateDefault),
    )
    setEditGrantPromote(Boolean(allowPromote && item.scopes?.allow_promote))
    setEditingKey(item)
  }

  const updateKeyMut = useMutation({
    mutationFn: () => {
      if (!editingKey) throw new Error("missing api key")
      const chosenDefault = editScopedSpaces[editDefaultSpaceId]
        ? editDefaultSpaceId
        : (Object.keys(editScopedSpaces)[0] ?? visibleSpaces[0]?.id ?? "default")
      return updateApiKey(editingKey.id, {
        name: editKeyName.trim(),
        default_space_id: chosenDefault,
        scopes: {
          spaces: editScopedSpaces,
          allow_promote: allowPromote && editGrantPromote,
        },
        legacy_wildcard: false,
      })
    },
    onSuccess: async () => {
      notify.success("已更新 API Key 空间权限")
      setEditingKey(null)
      await queryClient.invalidateQueries({ queryKey: ["my-api-keys"] })
      await queryClient.invalidateQueries({ queryKey: ["api-keys"] })
    },
    onError: (err: Error) => notify.error(err, "更新 API Key 权限失败"),
  })

  async function handleCopyKey(item: ApiKey) {
    setRevealingId(item.id)
    try {
      const res = await revealApiKey(item.id)
      try {
        await copyToClipboard(res.key)
        notify.success("已复制 API Key")
      } catch (err) {
        setViewedKey(res)
        notify.error(err, "自动复制失败，已打开密钥详情供手动复制")
      }
    } catch (err) {
      notify.error(err, "获取 API Key 失败")
    } finally {
      setRevealingId((cur) => (cur === item.id ? null : cur))
    }
  }

  async function handleViewKey(item: ApiKey) {
    setRevealingId(item.id)
    try {
      const res = await revealApiKey(item.id)
      setViewedKey(res)
    } catch (err) {
      notify.error(err, "获取 API Key 失败")
    } finally {
      setRevealingId((cur) => (cur === item.id ? null : cur))
    }
  }

  if (!user) {
    return (
      <Stack gap="lg">
        {uiLanguageSection}
        <Section size="lg" gap="lg" title="个人账号" description="当前为全局令牌或免登模式，未关联具体用户账号。">
          <Panel padding="md">
            <EmptyState
              title="未绑定用户会话"
              description="请使用本地账号或 OAuth2 登录后在此管理个人资料、第三方绑定与自有 API Key。"
            />
          </Panel>
        </Section>
      </Stack>
    )
  }

  if (!canManageCredentials) {
    return (
      <Stack gap="lg">
        {uiLanguageSection}
        <Section
          size="lg"
          gap="lg"
          title="个人账号"
          description={`当前账号：${user.display_name || user.username}（${user.role === "admin" ? "管理员" : "成员"}）`}
        >
          <div className="max-w-xl rounded-xl border border-border/80 bg-card p-5">
            <div className="flex items-start gap-3.5">
              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <KeyRoundIcon className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 space-y-1.5">
                <h3 className="text-sm font-semibold text-foreground">当前为 API Key 会话</h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  出于安全边界，API Key 会话仅用于访问授权空间，不可修改密码、管理第三方身份或签发个人 API Key。如需管理账号凭据，请退出后通过本地账号密码或 OAuth2 登录。
                </p>
              </div>
            </div>
          </div>
        </Section>
      </Stack>
    )
  }

  const identities = identitiesQuery.data ?? []
  const oauthProviders = me?.oauth_providers ?? []
  const boundProviderIds = new Set(identities.map((i) => i.provider_id))
  const unboundProviders = oauthProviders.filter((p) => !boundProviderIds.has(p.id))
  const keys = myKeysQuery.data ?? []

  return (
    <>
      {uiLanguageSection}
      <Section size="lg" gap="lg" title="个人资料与密码" description={`当前账号：${user.username}（${user.role === "admin" ? "管理员" : "成员"}）`}>
        <Panel padding="none">
          <Rows label="个人资料与密码">
            <SettingRow
              label="显示名"
              control={
                <Input
                  aria-label="个人显示名"
                  value={displayName}
                  onChange={(e) => setDisplayNameDraft(e.target.value)}
                />
              }
            />
            {user.has_password ? (
              <SettingRow
                label="当前密码"
                description="修改密码时需验证当前密码"
                control={
                  <Input
                    type="password"
                    aria-label="当前密码"
                    placeholder="仅改密时填写"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                  />
                }
              />
            ) : null}
            <SettingRow
              label={user.has_password ? "新密码" : "设置本地密码"}
              description="至少 8 位字符；修改密码后将使其他设备上的旧会话立即失效"
              control={
                <Input
                  type="password"
                  aria-label="新密码"
                  placeholder="至少 8 位"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              }
            />
            <SettingRow
              label="确认新密码"
              control={
                <Input
                  type="password"
                  aria-label="确认新密码"
                  placeholder="再次输入新密码"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
              }
            />
          </Rows>
        </Panel>
        <Actions align="end">
          <Button
            onClick={() => saveProfileMut.mutate()}
            disabled={saveProfileMut.isPending || (!newPassword && displayName.trim() === user.display_name)}
          >
            {saveProfileMut.isPending ? "保存中…" : "保存资料与密码"}
          </Button>
        </Actions>
      </Section>

      <Section size="lg" gap="lg" title="OAuth2 第三方身份" description="绑定外部统一认证账号，便于免密快捷登录。">
        <Panel padding="none">
          {identitiesQuery.isLoading ? (
            <RowsSkeleton rows={2} />
          ) : identities.length === 0 ? (
            <EmptyState title="尚未绑定第三方身份" description="你可以从下方已启用的 OAuth2 提供方发起绑定。" />
          ) : (
            <Rows label="已绑定身份">
              {identities.map((item) => {
                const isLastMethod = !user.has_password && identities.length <= 1
                return (
                  <Row key={item.id}>
                    <Actions align="between">
                      <Stack gap="xs">
                        <Inline gap="sm">
                          <span className="font-medium">{item.provider_id}</span>
                          <Badge variant="outline">{item.username || item.subject}</Badge>
                        </Inline>
                        {item.email ? <span className="llmwiki-auth-hint">{item.email}</span> : null}
                      </Stack>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={isLastMethod || unlinkMut.isPending}
                        title={isLastMethod ? "未设置本地密码时不能解绑最后一个登录方式" : "解绑"}
                        onClick={async () => {
                          const ok = await confirm({
                            title: `解绑 ${item.provider_id}？`,
                            description: "解绑后将无法再通过该外部身份登录当前账号。",
                            confirmLabel: "确认解绑",
                          })
                          if (ok) unlinkMut.mutate(item.id)
                        }}
                      >
                        <UnlinkIcon />解绑
                      </Button>
                    </Actions>
                  </Row>
                )
              })}
            </Rows>
          )}
        </Panel>
        {unboundProviders.length > 0 ? (
          <Inline gap="sm" wrap>
            {unboundProviders.map((p) => (
              <Button
                key={p.id}
                size="sm"
                variant="outline"
                onClick={() => {
                  const origin = window.location.origin
                  window.location.assign(
                    `/api/v1/auth/oauth/${encodeURIComponent(p.id)}/start?mode=bind&origin=${encodeURIComponent(origin)}&return_to=${encodeURIComponent("/settings/account")}`,
                  )
                }}
              >
                <ExternalLinkIcon />绑定 {p.name}
              </Button>
            ))}
          </Inline>
        ) : null}
      </Section>

      <Section size="lg" gap="lg" title="我的 Agent API Key" description="创建归属本人的 Agent API Key，空间与角色权限不会超过你当前的账号权限。">
        <Panel padding="none">
          {myKeysQuery.isLoading ? (
            <RowsSkeleton rows={2} />
          ) : keys.length === 0 ? (
            <EmptyState
              title="还没有个人 API Key"
              description="创建一个个人 API Key，供你的外部 Agent 访问已授权空间。"
              action={
                <Button size="sm" variant="outline" onClick={() => setCreateKeyOpen(true)}>
                  <PlusIcon />创建 API Key
                </Button>
              }
            />
          ) : (
            <Rows label="我的 API Keys">
              {keys.map((item) => (
                <Row key={item.id}>
                  <Actions align="between">
                    <Stack gap="xs">
                      <Inline gap="sm">
                        <KeyRoundIcon className="llmwiki-tone-amber" />
                        <span className="font-medium">{item.name}</span>
                        <Badge variant="outline" className="font-mono text-xs">{item.prefix}…</Badge>
                      </Inline>
                      <span className="llmwiki-auth-hint">
                        默认空间：{item.default_space_id ?? "default"}
                        {item.scopes?.spaces
                          ? ` · 权限：${Object.entries(item.scopes.spaces).map(([sid, role]) => `${sid}:${role}`).join(", ")}`
                          : ""}
                      </span>
                    </Stack>
                    <Inline gap="xs">
                      {item.can_reveal ? (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`复制 ${item.name}`}
                            title="复制 API Key"
                            disabled={revealingId === item.id}
                            onClick={() => void handleCopyKey(item)}
                          >
                            <CopyIcon />复制
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`查看 ${item.name}`}
                            title="查看完整密钥与 Agent 接入话术"
                            disabled={revealingId === item.id}
                            onClick={() => void handleViewKey(item)}
                          >
                            <EyeIcon />查看
                          </Button>
                        </>
                      ) : item.recoverable === false ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled
                          title="早期创建的密钥未保存密文，请重新创建"
                          aria-label={`早期密钥不可复制 ${item.name}`}
                        >
                          <CopyIcon />不可恢复
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`编辑权限 ${item.name}`}
                        title="重新设置空间权限"
                        onClick={() => openEditKeyDialog(item)}
                      >
                        <PencilIcon />权限
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`吊销 ${item.name}`}
                        onClick={async () => {
                          const ok = await confirm({
                            title: `吊销 API Key「${item.name}」？`,
                            description: "吊销后使用该 Key 的 Agent 请求将立即被拒绝。",
                            confirmLabel: "确认吊销",
                          })
                          if (ok) deleteKeyMut.mutate(item.id)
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
        {keys.length > 0 ? (
          <Actions align="end">
            <Button size="sm" variant="outline" onClick={() => setCreateKeyOpen(true)}>
              <PlusIcon />创建 API Key
            </Button>
          </Actions>
        ) : null}
      </Section>

      <Dialog
        open={createKeyOpen}
        onOpenChange={(open) => {
          setCreateKeyOpen(open)
          if (!open) {
            setCreatedKey(null)
            setKeyName("")
          }
        }}
      >
        <DialogContent className={createdKey === null ? "sm:max-w-xl max-h-[90vh] overflow-y-auto" : "sm:max-w-2xl max-h-[90vh] overflow-y-auto"}>
          {!createdKey ? (
            <>
              <DialogHeader>
                <DialogTitle>创建我的 API Key</DialogTitle>
                <DialogDescription>可授予的空间与权限以你当前的账号权限为上限。</DialogDescription>
              </DialogHeader>
              <Stack gap="md">
                <label className="llmwiki-auth-field">
                  <span className="llmwiki-auth-label">名称</span>
                  <Input
                    aria-label="API Key 名称"
                    placeholder="例如：My Claude Agent"
                    value={keyName}
                    onChange={(e) => setKeyName(e.target.value)}
                  />
                </label>
                <label className="llmwiki-auth-field">
                  <span className="llmwiki-auth-label">默认空间</span>
                  <Select value={defaultSpaceId} onValueChange={setDefaultSpaceId}>
                    <SelectTrigger aria-label="默认空间">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {visibleSpaces.map((s) => (
                        <SelectItem key={s.id} value={s.id}>{s.name} ({s.id})</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
                <Stack gap="xs">
                  <span className="llmwiki-auth-label">空间权限矩阵</span>
                  {visibleSpaces.map((s) => {
                    const maxIdx = ROLE_ORDER.indexOf(s.role)
                    const allowedRoles = ROLE_ORDER.slice(0, maxIdx + 1)
                    const currentVal = roleMatrix[s.id] ?? (s.id === defaultSpaceId ? (s.role === "r" ? "r" : "rw") : "none")
                    return (
                      <Actions key={s.id} align="between">
                        <span>{s.name}</span>
                        <Select
                          value={currentVal}
                          onValueChange={(v) =>
                            setRoleMatrix((prev) => ({ ...prev, [s.id]: v as SpaceRole | "none" }))
                          }
                        >
                          <SelectTrigger aria-label={`空间 ${s.id} 权限`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">不授权</SelectItem>
                            {allowedRoles.map((r) => (
                              <SelectItem key={r} value={r}>{r}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Actions>
                    )
                  })}
                </Stack>
                {allowPromote ? (
                  <Actions align="between">
                    <span>允许跨空间脱敏提炼（promote）</span>
                    <Switch checked={grantPromote} onCheckedChange={setGrantPromote} aria-label="允许提炼" />
                  </Actions>
                ) : null}
              </Stack>
              <DialogFooter>
                <Button variant="outline" onClick={() => setCreateKeyOpen(false)}>取消</Button>
                <Button
                  onClick={() => createKeyMut.mutate()}
                  disabled={keyName.trim() === "" || createKeyMut.isPending}
                >
                  创建
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>API Key 已创建</DialogTitle>
                <DialogDescription>请妥善保管密钥；后续可随时在列表中再次查看或复制。</DialogDescription>
              </DialogHeader>
              <Stack gap="md">
                <Inline gap="sm">
                  <Input readOnly aria-label="新创建的 API Key 明文" className="font-mono text-xs" value={createdKey.key} />
                  <Button size="sm" variant="outline" onClick={() => void copyText(createdKey.key, "API Key")}>
                    <CopyIcon />复制
                  </Button>
                </Inline>
                <Textarea
                  readOnly
                  className="min-h-40 font-mono text-xs break-words field-sizing-fixed"
                  value={agentHandoffText(apiBase, createdKey.key)}
                />
                <Textarea
                  readOnly
                  className="min-h-16 font-mono text-xs break-words field-sizing-fixed"
                  value={apiKeyCurlExample(apiBase, createdKey.key)}
                />
              </Stack>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => void copyText(agentHandoffText(apiBase, createdKey.key), "Agent 接入话术")}
                >
                  <CopyIcon />一键复制接入话术
                </Button>
                <Button onClick={() => setCreateKeyOpen(false)}>完成</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(viewedKey)}
        onOpenChange={(open) => {
          if (!open) setViewedKey(null)
        }}
      >
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          {viewedKey ? (
            <>
              <DialogHeader>
                <DialogTitle>API Key「{viewedKey.name}」</DialogTitle>
                <DialogDescription>请妥善保管完整密钥，勿写入公开仓库或对外泄露。</DialogDescription>
              </DialogHeader>
              <Stack gap="md">
                <Inline gap="sm">
                  <Input readOnly aria-label="API Key 明文" className="font-mono text-xs" value={viewedKey.key} />
                  <Button size="sm" variant="outline" onClick={() => void copyText(viewedKey.key, "API Key")}>
                    <CopyIcon />复制
                  </Button>
                </Inline>
                <Textarea
                  readOnly
                  className="min-h-40 font-mono text-xs break-words field-sizing-fixed"
                  value={agentHandoffText(apiBase, viewedKey.key)}
                />
                <Textarea
                  readOnly
                  className="min-h-16 font-mono text-xs break-words field-sizing-fixed"
                  value={apiKeyCurlExample(apiBase, viewedKey.key)}
                />
              </Stack>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => void copyText(agentHandoffText(apiBase, viewedKey.key), "Agent 接入话术")}
                >
                  <CopyIcon />一键复制接入话术
                </Button>
                <Button onClick={() => setViewedKey(null)}>关闭</Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(editingKey)}
        onOpenChange={(open) => {
          if (!open) setEditingKey(null)
        }}
      >
        <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
          {editingKey ? (
            <>
              <DialogHeader>
                <DialogTitle>编辑 API Key 空间权限</DialogTitle>
                <DialogDescription>
                  修改「{editingKey.name}」的默认空间与空间权限（以你当前的账号权限为上限）；保存后立即生效，原有密钥不变。
                </DialogDescription>
              </DialogHeader>
              <Stack gap="md">
                <label className="llmwiki-auth-field">
                  <span className="llmwiki-auth-label">名称</span>
                  <Input
                    aria-label="编辑 API Key 名称"
                    maxLength={64}
                    value={editKeyName}
                    onChange={(e) => setEditKeyName(e.target.value)}
                  />
                </label>
                <label className="llmwiki-auth-field">
                  <span className="llmwiki-auth-label">默认空间</span>
                  <Select
                    value={editDefaultSpaceId}
                    onValueChange={(nextDefault) => {
                      setEditDefaultSpaceId(nextDefault)
                      const targetSpace = visibleSpaces.find((s) => s.id === nextDefault)
                      if (targetSpace) {
                        setEditRoleMatrix((prev) => {
                          if (!prev[nextDefault] || prev[nextDefault] === "none") {
                            return {
                              ...prev,
                              [nextDefault]: targetSpace.role === "r" ? "r" : "rw",
                            }
                          }
                          return prev
                        })
                      }
                    }}
                  >
                    <SelectTrigger aria-label="编辑默认空间">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {visibleSpaces.map((s) => (
                        <SelectItem key={s.id} value={s.id}>{s.name} ({s.id})</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
                <Stack gap="xs">
                  <span className="llmwiki-auth-label">空间权限矩阵</span>
                  {visibleSpaces.map((s) => {
                    const maxIdx = ROLE_ORDER.indexOf(s.role)
                    const allowedRoles = ROLE_ORDER.slice(0, maxIdx + 1)
                    const currentVal = editRoleMatrix[s.id] ?? "none"
                    return (
                      <Actions key={s.id} align="between">
                        <span>{s.name}</span>
                        <Select
                          value={currentVal}
                          onValueChange={(v) => {
                            const role = v as SpaceRole | "none"
                            const nextMatrix = { ...editRoleMatrix, [s.id]: role }
                            setEditRoleMatrix(nextMatrix)
                            if (role === "none" && s.id === editDefaultSpaceId) {
                              const fallback = visibleSpaces.find(
                                (opt) => opt.id !== s.id && nextMatrix[opt.id] && nextMatrix[opt.id] !== "none",
                              )
                              if (fallback) setEditDefaultSpaceId(fallback.id)
                            }
                          }}
                        >
                          <SelectTrigger aria-label={`编辑空间 ${s.id} 权限`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">不授权</SelectItem>
                            {allowedRoles.map((r) => (
                              <SelectItem key={r} value={r}>{r}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Actions>
                    )
                  })}
                  {Object.keys(editScopedSpaces).length === 0 ? (
                    <p className="text-xs text-destructive">请至少为一个空间分配访问权限</p>
                  ) : null}
                </Stack>
                {allowPromote ? (
                  <Actions align="between">
                    <span>允许跨空间脱敏提炼（promote）</span>
                    <Switch checked={editGrantPromote} onCheckedChange={setEditGrantPromote} aria-label="编辑允许提炼" />
                  </Actions>
                ) : null}
              </Stack>
              <DialogFooter>
                <Button variant="outline" onClick={() => setEditingKey(null)}>取消</Button>
                <Button
                  onClick={() => updateKeyMut.mutate()}
                  disabled={
                    editKeyName.trim() === "" ||
                    Object.keys(editScopedSpaces).length === 0 ||
                    updateKeyMut.isPending
                  }
                >
                  {updateKeyMut.isPending ? "保存中…" : "保存"}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}
