import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CopyIcon, ExternalLinkIcon, EyeIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react"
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
import { useApp } from "@/context/app-context"
import { useAuth } from "@/context/auth-context"
import {
  createApiKey,
  deleteApiKey,
  deleteOAuthProvider,
  listApiKeys,
  listOAuthProviders,
  listSpaces,
  revealApiKey,
  saveOAuthProvider,
  updateApiKey,
} from "@/lib/api"
import { agentHandoffText, apiKeyCurlExample, copyToClipboard } from "@/lib/apikeys"
import type { ApiKey, CreatedApiKey, OAuthProviderAdminItem, OAuthProviderPreset, SpaceRole } from "@/types"
import { SettingRow, useSettingsSave } from "./shared"

async function copyText(text: string, label: string) {
  try {
    await copyToClipboard(text)
    notify.success(`已复制${label}`)
  } catch (error) {
    notify.error(error, `复制${label}失败`)
  }
}

function AgentApiKeysSection() {
  const { user } = useAuth()
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const [createOpen, setCreateOpen] = React.useState(false)
  const [name, setName] = React.useState("")
  const [defaultSpaceId, setDefaultSpaceId] = React.useState("default")
  const [roleMatrix, setRoleMatrix] = React.useState<Record<string, SpaceRole | "none">>({})
  const [allowPromote, setAllowPromote] = React.useState(false)
  const [created, setCreated] = React.useState<CreatedApiKey | null>(null)
  const [viewed, setViewed] = React.useState<CreatedApiKey | null>(null)
  const [revealingId, setRevealingId] = React.useState<string | null>(null)
  const [editingKey, setEditingKey] = React.useState<ApiKey | null>(null)
  const [editName, setEditName] = React.useState("")
  const [editDefaultSpaceId, setEditDefaultSpaceId] = React.useState("default")
  const [editRoleMatrix, setEditRoleMatrix] = React.useState<Record<string, SpaceRole | "none">>({})
  const [editAllowPromote, setEditAllowPromote] = React.useState(false)

  const apiBase = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8080"

  const keysQuery = useQuery({
    queryKey: ["api-keys"],
    queryFn: () => listApiKeys(),
  })
  const spacesQuery = useQuery({
    queryKey: ["spaces"],
    queryFn: () => listSpaces(false),
  })
  const spaces = spacesQuery.data ?? []

  const create = useMutation({
    mutationFn: () => {
      const scopedSpaces: Record<string, SpaceRole> = {}
      for (const s of spaces) {
        const chosen = roleMatrix[s.id]
        if (chosen && chosen !== "none") {
          scopedSpaces[s.id] = chosen
        }
      }
      if (Object.keys(scopedSpaces).length === 0) {
        scopedSpaces[defaultSpaceId || "default"] = "rw"
      }
      const chosenDefault =
        scopedSpaces[defaultSpaceId] ? defaultSpaceId : (Object.keys(scopedSpaces)[0] ?? "default")
      return createApiKey({
        name: name.trim(),
        default_space_id: chosenDefault,
        scopes: {
          spaces: scopedSpaces,
          allow_promote: allowPromote,
        },
      })
    },
    onSuccess: async (result) => {
      setCreated(result)
      setName("")
      setRoleMatrix({})
      setAllowPromote(false)
      await queryClient.invalidateQueries({ queryKey: ["api-keys"] })
    },
    onError: (error: Error) => notify.error(error, "创建 API Key 失败"),
  })

  const remove = useMutation({
    mutationFn: (id: string) => deleteApiKey(id),
    onSuccess: async () => {
      notify.success("已吊销 API Key")
      await queryClient.invalidateQueries({ queryKey: ["api-keys"] })
    },
    onError: (error: Error) => notify.error(error, "吊销 API Key 失败"),
  })

  const editSpaceOptions = React.useMemo(() => {
    const known = new Set(spaces.map((s) => s.id))
    const extraIds = Object.keys(editingKey?.scopes?.spaces ?? {}).filter((id) => id !== "*" && !known.has(id))
    return [
      ...spaces.map((s) => ({ id: s.id, name: s.name })),
      ...extraIds.map((id) => ({ id, name: id })),
    ]
  }, [spaces, editingKey])

  const editScopedSpaces = React.useMemo(() => {
    const scoped: Record<string, SpaceRole> = {}
    for (const s of editSpaceOptions) {
      const role = editRoleMatrix[s.id]
      if (role && role !== "none") {
        scoped[s.id] = role
      }
    }
    return scoped
  }, [editSpaceOptions, editRoleMatrix])

  function openEditKeyDialog(item: ApiKey) {
    const itemSpaces = item.scopes?.spaces ?? {}
    const wildcardRole = itemSpaces["*"] ?? (item.legacy_wildcard ? "admin" : undefined)
    const known = new Set(spaces.map((s) => s.id))
    const optionIds = [
      ...spaces.map((s) => s.id),
      ...Object.keys(itemSpaces).filter((id) => id !== "*" && !known.has(id)),
    ]
    const nextMatrix: Record<string, SpaceRole | "none"> = {}
    for (const sid of optionIds) {
      const explicit = itemSpaces[sid]
      nextMatrix[sid] = explicit ?? wildcardRole ?? "none"
    }
    const candidateDefault = item.default_space_id || optionIds[0] || "default"
    const firstAllowed = optionIds.find((sid) => nextMatrix[sid] && nextMatrix[sid] !== "none")
    setEditName(item.name)
    setEditRoleMatrix(nextMatrix)
    setEditDefaultSpaceId(
      nextMatrix[candidateDefault] && nextMatrix[candidateDefault] !== "none"
        ? candidateDefault
        : (firstAllowed ?? candidateDefault),
    )
    setEditAllowPromote(Boolean(item.scopes?.allow_promote ?? item.legacy_wildcard))
    setEditingKey(item)
  }

  const update = useMutation({
    mutationFn: () => {
      if (!editingKey) throw new Error("missing api key")
      const chosenDefault = editScopedSpaces[editDefaultSpaceId]
        ? editDefaultSpaceId
        : (Object.keys(editScopedSpaces)[0] ?? "default")
      return updateApiKey(editingKey.id, {
        name: editName.trim(),
        default_space_id: chosenDefault,
        scopes: {
          spaces: editScopedSpaces,
          allow_promote: editAllowPromote,
        },
        legacy_wildcard: false,
      })
    },
    onSuccess: async () => {
      notify.success("已更新 API Key 空间权限")
      setEditingKey(null)
      await queryClient.invalidateQueries({ queryKey: ["api-keys"] })
      await queryClient.invalidateQueries({ queryKey: ["my-api-keys"] })
    },
    onError: (error: Error) => notify.error(error, "更新 API Key 权限失败"),
  })

  async function handleCopy(item: ApiKey) {
    setRevealingId(item.id)
    try {
      const res = await revealApiKey(item.id)
      try {
        await copyToClipboard(res.key)
        notify.success("已复制 API Key")
      } catch (err) {
        setViewed(res)
        notify.error(err, "自动复制失败，已打开密钥详情供手动复制")
      }
    } catch (err) {
      notify.error(err, "获取 API Key 失败")
    } finally {
      setRevealingId((cur) => (cur === item.id ? null : cur))
    }
  }

  async function handleView(item: ApiKey) {
    setRevealingId(item.id)
    try {
      const res = await revealApiKey(item.id)
      setViewed(res)
    } catch (err) {
      notify.error(err, "获取 API Key 失败")
    } finally {
      setRevealingId((cur) => (cur === item.id ? null : cur))
    }
  }

  const keys = keysQuery.data ?? []

  function handleDialogChange(nextOpen: boolean) {
    setCreateOpen(nextOpen)
    if (!nextOpen) {
      setCreated(null)
      setName("")
    }
  }

  return (
    <Section
      size="lg"
      gap="lg"
      title="Agent 接入与 API Key"
      description="创建独立 API Key 供外部 Agent 经 HTTP API 管理知识库；个人或实例密钥可随时再次查看与复制，不可用于管理凭证。"
    >
      <Stack gap="md">
        <Panel padding="none">
          {keysQuery.isLoading ? (
            <RowsSkeleton rows={3} />
          ) : keys.length === 0 ? (
            <EmptyState
              title="还没有 API Key"
              description="创建一个 API Key，并把接入话术发给你的 Agent 即可自动接入。"
              action={
                <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
                  <PlusIcon />创建 API Key
                </Button>
              }
            />
          ) : (
            <Rows label="API Key 列表">
              {keys.map((item) => (
                <Row key={item.id}>
                  <div className="min-w-0 flex-1">
                    <Inline gap="xs">
                      <span className="truncate text-sm font-medium">{item.name}</span>
                      {item.owner_username ? (
                        <Badge variant="outline">归属: {item.owner_username}</Badge>
                      ) : null}
                      {item.default_space_id ? (
                        <Badge variant="outline">默认: {item.default_space_id}</Badge>
                      ) : null}
                      {item.legacy_wildcard ? (
                        <Badge variant="secondary">通配兼容</Badge>
                      ) : null}
                    </Inline>
                    <div className="truncate font-mono text-xs text-muted-foreground">
                      {item.prefix}… · 创建于 {item.created_at} · {item.last_used_at ? `最近使用 ${item.last_used_at}` : "尚未使用"}
                      {item.scopes?.spaces
                        ? ` · 权限: ${Object.entries(item.scopes.spaces).map(([sid, role]) => `${sid}:${role}`).join(", ")}`
                        : ""}
                    </div>
                  </div>
                  <Inline gap="xs">
                    {item.can_reveal ? (
                      <>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          title="复制 API Key"
                          aria-label={`复制 ${item.name}`}
                          disabled={revealingId === item.id}
                          onClick={() => void handleCopy(item)}
                        >
                          <CopyIcon />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          title="查看完整密钥与接入话术"
                          aria-label={`查看 ${item.name}`}
                          disabled={revealingId === item.id}
                          onClick={() => void handleView(item)}
                        >
                          <EyeIcon />
                        </Button>
                      </>
                    ) : item.recoverable === false && (!item.user_id || item.user_id === user?.id) ? (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        disabled
                        title="早期创建的密钥未保存密文，请重新创建"
                        aria-label={`早期密钥不可复制 ${item.name}`}
                      >
                        <CopyIcon />
                      </Button>
                    ) : null}
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      title="编辑空间权限"
                      aria-label={`编辑权限 ${item.name}`}
                      onClick={() => openEditKeyDialog(item)}
                    >
                      <PencilIcon />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`吊销 ${item.name}`}
                      onClick={async () => {
                        const ok = await confirm({
                          title: `吊销 API Key「${item.name}」？`,
                          description: "吊销后使用该 Key 的 Agent 会立即收到 401，需要重新创建并更新配置。",
                          confirmLabel: "吊销",
                          destructive: true,
                        })
                        if (ok) remove.mutate(item.id)
                      }}
                    >
                      <Trash2Icon />
                    </Button>
                  </Inline>
                </Row>
              ))}
            </Rows>
          )}
        </Panel>

        <Inline>
          {keys.length > 0 ? (
            <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
              <PlusIcon />创建 API Key
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            onClick={() => void copyText(agentHandoffText(apiBase, "llmwiki_sk_xxx"), "接入话术模板")}
          >
            <CopyIcon />复制接入话术模板
          </Button>
          <Button size="sm" variant="ghost" asChild>
            <a href={`${apiBase}/skill.md`} target="_blank" rel="noreferrer">
              <ExternalLinkIcon />查看 /skill.md
            </a>
          </Button>
        </Inline>
      </Stack>

      <Dialog open={createOpen} onOpenChange={handleDialogChange}>
        <DialogContent className={created === null ? "sm:max-w-xl max-h-[90vh] overflow-y-auto" : "sm:max-w-2xl max-h-[90vh] overflow-y-auto"}>
          {created === null ? (
            <>
              <DialogHeader>
                <DialogTitle>创建 API Key</DialogTitle>
                <DialogDescription>为外部 Agent 或自动化脚本分配独立凭证（最多 20 个）。</DialogDescription>
              </DialogHeader>
              <Stack gap="md">
                <Stack gap="xs">
                  <Label htmlFor="create-apikey-name">名称（必填）</Label>
                  <Input
                    id="create-apikey-name"
                    aria-label="API Key 名称"
                    placeholder="例如：工作助手 / 个人助手"
                    maxLength={64}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && name.trim() && !create.isPending) {
                        create.mutate()
                      }
                    }}
                  />
                  <p className="text-xs text-muted-foreground">
                    用于标识该凭证的用途或所属 Agent，最多 64 字符。
                  </p>
                </Stack>
                {spaces.length > 0 ? (
                  <>
                    <Stack gap="xs">
                      <Label htmlFor="create-apikey-default-space">默认空间</Label>
                      <Select value={defaultSpaceId} onValueChange={setDefaultSpaceId}>
                        <SelectTrigger id="create-apikey-default-space" aria-label="默认空间" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {spaces.map((s) => (
                            <SelectItem key={s.id} value={s.id}>
                              {s.name} ({s.id})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <p className="text-xs text-muted-foreground">
                        请求未显式指定空间时默认落入的知识空间。
                      </p>
                    </Stack>
                    <Stack gap="xs">
                      <Label>各空间读写权限</Label>
                      <p className="text-xs text-muted-foreground">
                        按空间控制访问级别；未授权空间对调用方完全不可见。
                      </p>
                      {spaces.map((s) => (
                        <Actions key={s.id} align="between">
                          <span className="text-sm">{s.name} ({s.id})</span>
                          <Select
                            value={roleMatrix[s.id] ?? (s.id === defaultSpaceId ? "rw" : "none")}
                            onValueChange={(val) =>
                              setRoleMatrix((prev) => ({ ...prev, [s.id]: val as SpaceRole | "none" }))
                            }
                          >
                            <SelectTrigger aria-label={`空间权限 ${s.id}`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">无访问</SelectItem>
                              <SelectItem value="r">只读 (r)</SelectItem>
                              <SelectItem value="rw">读写 (rw)</SelectItem>
                              <SelectItem value="admin">空间管理 (admin)</SelectItem>
                            </SelectContent>
                          </Select>
                        </Actions>
                      ))}
                    </Stack>
                    <Actions align="between">
                      <Stack gap="xs">
                        <Label htmlFor="create-apikey-promote">允许跨空间脱敏提炼（promote）</Label>
                        <p className="text-xs text-muted-foreground">
                          开启后该 Key 可将文档脱敏后单向写入其他有写权限的空间。
                        </p>
                      </Stack>
                      <Switch
                        id="create-apikey-promote"
                        checked={allowPromote}
                        onCheckedChange={setAllowPromote}
                        aria-label="允许跨空间脱敏提炼"
                      />
                    </Actions>
                  </>
                ) : null}
              </Stack>
              <DialogFooter>
                <Button variant="outline" onClick={() => handleDialogChange(false)}>取消</Button>
                <Button
                  onClick={() => create.mutate()}
                  disabled={name.trim() === "" || create.isPending}
                >
                  创建
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>API Key 已创建</DialogTitle>
                <DialogDescription>
                  请立即复制保存或直接复制下方「Agent 接入话术」发给 Agent；后续可随时在列表中再次查看或复制。
                </DialogDescription>
              </DialogHeader>
              <Stack gap="md">
                <Stack gap="xs">
                  <Label htmlFor="created-apikey-plain">API Key 明文</Label>
                  <Stack direction="row" gap="sm" align="center">
                    <Input id="created-apikey-plain" readOnly className="min-w-0 flex-1 font-mono text-xs" value={created.key} />
                    <Button size="sm" variant="outline" className="shrink-0" onClick={() => void copyText(created.key, " API Key")}>
                      <CopyIcon />复制
                    </Button>
                  </Stack>
                </Stack>

                <Stack gap="xs">
                  <Label htmlFor="created-apikey-handoff">Agent 接入话术（含完整密钥，请妥善保管）</Label>
                  <Textarea
                    id="created-apikey-handoff"
                    readOnly
                    className="min-h-40 font-mono text-xs break-words field-sizing-fixed"
                    value={agentHandoffText(apiBase, created.key)}
                  />
                </Stack>

                <Stack gap="xs">
                  <Label htmlFor="created-apikey-curl">curl 验证示例</Label>
                  <Textarea
                    id="created-apikey-curl"
                    readOnly
                    className="min-h-16 font-mono text-xs break-words field-sizing-fixed"
                    value={apiKeyCurlExample(apiBase, created.key)}
                  />
                </Stack>
              </Stack>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => void copyText(agentHandoffText(apiBase, created.key), "Agent 接入话术")}
                >
                  <CopyIcon />一键复制接入话术
                </Button>
                <Button onClick={() => handleDialogChange(false)}>完成</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(viewed)}
        onOpenChange={(open) => {
          if (!open) setViewed(null)
        }}
      >
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          {viewed ? (
            <>
              <DialogHeader>
                <DialogTitle>API Key「{viewed.name}」</DialogTitle>
                <DialogDescription>
                  请妥善保管完整密钥，勿写入公开仓库或对外泄露。
                </DialogDescription>
              </DialogHeader>
              <Stack gap="md">
                <Stack gap="xs">
                  <Label htmlFor="viewed-apikey-plain">API Key 明文</Label>
                  <Stack direction="row" gap="sm" align="center">
                    <Input id="viewed-apikey-plain" readOnly className="min-w-0 flex-1 font-mono text-xs" value={viewed.key} />
                    <Button size="sm" variant="outline" className="shrink-0" onClick={() => void copyText(viewed.key, " API Key")}>
                      <CopyIcon />复制
                    </Button>
                  </Stack>
                </Stack>

                <Stack gap="xs">
                  <Label htmlFor="viewed-apikey-handoff">Agent 接入话术（含完整密钥，请妥善保管）</Label>
                  <Textarea
                    id="viewed-apikey-handoff"
                    readOnly
                    className="min-h-40 font-mono text-xs break-words field-sizing-fixed"
                    value={agentHandoffText(apiBase, viewed.key)}
                  />
                </Stack>

                <Stack gap="xs">
                  <Label htmlFor="viewed-apikey-curl">curl 验证示例</Label>
                  <Textarea
                    id="viewed-apikey-curl"
                    readOnly
                    className="min-h-16 font-mono text-xs break-words field-sizing-fixed"
                    value={apiKeyCurlExample(apiBase, viewed.key)}
                  />
                </Stack>
              </Stack>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => void copyText(agentHandoffText(apiBase, viewed.key), "Agent 接入话术")}
                >
                  <CopyIcon />一键复制接入话术
                </Button>
                <Button onClick={() => setViewed(null)}>关闭</Button>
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
                  修改「{editingKey.name}」的默认空间与各空间访问级别；保存后立即生效，原有密钥不变。
                </DialogDescription>
              </DialogHeader>
              <Stack gap="md">
                {editingKey.legacy_wildcard || editingKey.scopes?.spaces?.["*"] ? (
                  <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                    该 Key 当前为通配权限（*），保存后将切换为下方显式空间权限。
                  </p>
                ) : null}
                {editingKey.user_id && editingKey.user_id !== user?.id ? (
                  <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                    个人 Key 实际生效权限仍受归属用户当前空间权限上限约束。
                  </p>
                ) : null}
                <Stack gap="xs">
                  <Label htmlFor="edit-apikey-name">名称（必填）</Label>
                  <Input
                    id="edit-apikey-name"
                    aria-label="编辑 API Key 名称"
                    maxLength={64}
                    value={editName}
                    onChange={(event) => setEditName(event.target.value)}
                  />
                </Stack>
                {editSpaceOptions.length > 0 ? (
                  <>
                    <Stack gap="xs">
                      <Label htmlFor="edit-apikey-default-space">默认空间</Label>
                      <Select
                        value={editDefaultSpaceId}
                        onValueChange={(nextDefault) => {
                          setEditDefaultSpaceId(nextDefault)
                          setEditRoleMatrix((prev) => {
                            if (!prev[nextDefault] || prev[nextDefault] === "none") {
                              return { ...prev, [nextDefault]: "rw" }
                            }
                            return prev
                          })
                        }}
                      >
                        <SelectTrigger id="edit-apikey-default-space" aria-label="编辑默认空间" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {editSpaceOptions.map((s) => (
                            <SelectItem key={s.id} value={s.id}>
                              {s.name} ({s.id})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Stack>
                    <Stack gap="xs">
                      <Label>各空间读写权限</Label>
                      {editSpaceOptions.map((s) => (
                        <Actions key={s.id} align="between">
                          <span className="text-sm">{s.name} ({s.id})</span>
                          <Select
                            value={editRoleMatrix[s.id] ?? "none"}
                            onValueChange={(val) => {
                              const role = val as SpaceRole | "none"
                              const nextMatrix = { ...editRoleMatrix, [s.id]: role }
                              setEditRoleMatrix(nextMatrix)
                              if (role === "none" && s.id === editDefaultSpaceId) {
                                const fallback = editSpaceOptions.find(
                                  (opt) => opt.id !== s.id && nextMatrix[opt.id] && nextMatrix[opt.id] !== "none",
                                )
                                if (fallback) setEditDefaultSpaceId(fallback.id)
                              }
                            }}
                          >
                            <SelectTrigger aria-label={`编辑空间权限 ${s.id}`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">无访问</SelectItem>
                              <SelectItem value="r">只读 (r)</SelectItem>
                              <SelectItem value="rw">读写 (rw)</SelectItem>
                              <SelectItem value="admin">空间管理 (admin)</SelectItem>
                            </SelectContent>
                          </Select>
                        </Actions>
                      ))}
                      {Object.keys(editScopedSpaces).length === 0 ? (
                        <p className="text-xs text-destructive">请至少为一个空间分配访问权限</p>
                      ) : null}
                    </Stack>
                    <Actions align="between">
                      <Stack gap="xs">
                        <Label htmlFor="edit-apikey-promote">允许跨空间脱敏提炼（promote）</Label>
                        <p className="text-xs text-muted-foreground">
                          开启后该 Key 可将文档脱敏后单向写入其他有写权限的空间。
                        </p>
                      </Stack>
                      <Switch
                        id="edit-apikey-promote"
                        checked={editAllowPromote}
                        onCheckedChange={setEditAllowPromote}
                        aria-label="编辑允许跨空间脱敏提炼"
                      />
                    </Actions>
                  </>
                ) : null}
              </Stack>
              <DialogFooter>
                <Button variant="outline" onClick={() => setEditingKey(null)}>取消</Button>
                <Button
                  onClick={() => update.mutate()}
                  disabled={
                    editName.trim() === "" ||
                    Object.keys(editScopedSpaces).length === 0 ||
                    update.isPending
                  }
                >
                  {update.isPending ? "保存中…" : "保存"}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </Section>
  )
}

export function AccessSection() {
  const { settings } = useApp()
  const { isGlobalAdmin } = useAuth()
  const confirm = useConfirm()
  const save = useSettingsSave()
  const [token, setToken] = React.useState("")
  if (settings === undefined) return <RowsSkeleton rows={6} />

  const publicWikiEnabled = Boolean(settings.public_wiki_enabled)
  const mcpEnabled = Boolean(settings.mcp_enabled)
  const mcpAllowWrite = Boolean(settings.mcp_allow_write)

  return (
    <>
      <Section size="lg" gap="lg" title="访问控制" description="界面语言、公开只读与远程 MCP 开关、API 访问与身份认证。">
        <Panel padding="none">
          <Rows label="访问设置">
            <SettingRow
              label="界面语言"
              control={
                <Select value={settings.ui_language} onValueChange={(value) => save.mutate({ ui_language: value })}>
                  <SelectTrigger aria-label="界面语言" className="w-40"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="zh">简体中文</SelectItem>
                    <SelectItem value="en">English</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
            {isGlobalAdmin ? (
              <>
                <SettingRow
                  label="公开只读访问（Public Wiki）"
                  description="全局总开关；开启后，已在「空间管理」设为公开只读的空间才允许外部免登录只读浏览 /wiki 与 /api/public/wiki/*。"
                  control={
                    <Switch
                      checked={publicWikiEnabled}
                      disabled={save.isPending}
                      aria-label="公开只读访问（Public Wiki）"
                      onCheckedChange={async (checked) => {
                        if (!checked) {
                          save.mutate({ public_wiki_enabled: false })
                          return
                        }
                        const ok = await confirm({
                          title: "开启全局公开只读访问",
                          description: "开启后，所有已在「空间管理」启用公开只读的空间将立即对外免登录只读开放。请确认这些空间不含敏感信息。",
                          confirmLabel: "确认开启",
                        })
                        if (ok) save.mutate({ public_wiki_enabled: true })
                      }}
                    />
                  }
                />
                <SettingRow
                  label="远程 MCP 服务（POST /mcp）"
                  description="开启后允许外部 MCP 客户端携带有效 API Key 通过 HTTP JSON-RPC 接入；默认关闭。"
                  control={
                    <Switch
                      checked={mcpEnabled}
                      disabled={save.isPending}
                      aria-label="远程 MCP 服务"
                      onCheckedChange={(checked) => save.mutate({ mcp_enabled: checked })}
                    />
                  }
                />
                <SettingRow
                  label="允许远程 MCP 写操作"
                  description={
                    mcpEnabled
                      ? "允许拥有对应空间写权限（rw/admin）的远程 MCP 客户端调用写入、整理与删除工具；默认仅只读。"
                      : "需先开启「远程 MCP 服务」后生效；开启后远程 MCP 客户端可按 Key 权限调用写入与删除工具。"
                  }
                  control={
                    <Switch
                      checked={mcpAllowWrite}
                      disabled={save.isPending || !mcpEnabled}
                      aria-label="允许远程 MCP 写操作"
                      onCheckedChange={async (checked) => {
                        if (!checked) {
                          save.mutate({ mcp_allow_write: false })
                          return
                        }
                        const ok = await confirm({
                          title: "允许远程 MCP 写操作",
                          description: "开启后，通过 POST /mcp 接入且持有可写（rw/admin）API Key 的 Agent 将可创建、修改、移动和删除文档与档案。",
                          confirmLabel: "确认开启",
                        })
                        if (ok) save.mutate({ mcp_allow_write: true })
                      }}
                    />
                  }
                />
              </>
            ) : null}
            <SettingRow
              label="API Token（兼容全局令牌）"
              description={settings.api_token_set ? `当前：${settings.api_token_masked}（${settings.api_token_source}）` : "当前未设置"}
              control={
                <Inline>
                  <Input aria-label="API Token" className="w-44 max-sm:w-full" type="password" placeholder="留空不修改" value={token} onChange={(event) => setToken(event.target.value)} />
                  <Button size="sm" variant="outline" onClick={() => { save.mutate({ api_token: token }); setToken("") }}>保存</Button>
                </Inline>
              }
            />
          </Rows>
        </Panel>
      </Section>

      <AgentApiKeysSection />
      <OAuthProvidersSection />
    </>
  )
}

function OAuthProvidersSection() {
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8868"

  const providersQuery = useQuery({
    queryKey: ["oauth-providers"],
    queryFn: listOAuthProviders,
  })

  const [dialogOpen, setDialogOpen] = React.useState(false)
  const [editingId, setEditingId] = React.useState<string | undefined>(undefined)
  const [id, setId] = React.useState("")
  const [name, setName] = React.useState("")
  const [preset, setPreset] = React.useState<OAuthProviderPreset>("casdoor")
  const [enabled, setEnabled] = React.useState(true)
  const [clientId, setClientId] = React.useState("")
  const [clientSecret, setClientSecret] = React.useState("")
  const [issuerUrl, setIssuerUrl] = React.useState("")
  const [authorizeUrl, setAuthorizeUrl] = React.useState("")
  const [tokenUrl, setTokenUrl] = React.useState("")
  const [userinfoUrl, setUserinfoUrl] = React.useState("")
  const [jwksUrl, setJwksUrl] = React.useState("")
  const [scopes, setScopes] = React.useState("openid profile email")
  const [allowedOrigins, setAllowedOrigins] = React.useState("")
  const [trustedClientIds, setTrustedClientIds] = React.useState("")
  const [autoCreateUser, setAutoCreateUser] = React.useState(true)
  const [adminSubjects, setAdminSubjects] = React.useState("")
  const [adminUsernames, setAdminUsernames] = React.useState("")

  function resetForm() {
    setEditingId(undefined)
    setId("")
    setName("")
    setPreset("casdoor")
    setEnabled(true)
    setClientId("")
    setClientSecret("")
    setIssuerUrl("")
    setAuthorizeUrl("")
    setTokenUrl("")
    setUserinfoUrl("")
    setJwksUrl("")
    setScopes("openid profile email")
    setAllowedOrigins("")
    setTrustedClientIds("")
    setAutoCreateUser(true)
    setAdminSubjects("")
    setAdminUsernames("")
  }

  function openCreate() {
    resetForm()
    setDialogOpen(true)
  }

  function openEdit(item: OAuthProviderAdminItem) {
    setEditingId(item.id)
    setId(item.id)
    setName(item.name)
    setPreset(item.preset)
    setEnabled(item.enabled)
    setClientId(item.client_id)
    setClientSecret("")
    setIssuerUrl(item.issuer_url)
    setAuthorizeUrl(item.authorize_url)
    setTokenUrl(item.token_url)
    setUserinfoUrl(item.userinfo_url)
    setJwksUrl(item.jwks_url)
    setScopes(item.scopes)
    setAllowedOrigins(item.allowed_origins.join(", "))
    setTrustedClientIds((item.trusted_client_ids ?? []).join(", "))
    setAutoCreateUser(item.auto_create_user)
    setAdminSubjects(item.admin_subjects.join(", "))
    setAdminUsernames(item.admin_usernames.join(", "))
    setDialogOpen(true)
  }

  const saveMut = useMutation({
    mutationFn: () =>
      saveOAuthProvider(
        {
          id: id.trim().toLowerCase(),
          name: name.trim(),
          preset,
          enabled,
          client_id: clientId.trim(),
          ...(clientSecret.trim() ? { client_secret: clientSecret.trim() } : {}),
          issuer_url: issuerUrl.trim(),
          authorize_url: authorizeUrl.trim(),
          token_url: tokenUrl.trim(),
          userinfo_url: userinfoUrl.trim(),
          jwks_url: jwksUrl.trim(),
          scopes: scopes.trim(),
          allowed_origins: allowedOrigins.split(",").map((v) => v.trim()).filter(Boolean),
          trusted_client_ids: trustedClientIds.split(",").map((v) => v.trim()).filter(Boolean),
          auto_create_user: autoCreateUser,
          admin_subjects: adminSubjects.split(",").map((v) => v.trim()).filter(Boolean),
          admin_usernames: adminUsernames.split(",").map((v) => v.trim().toLowerCase()).filter(Boolean),
        },
        editingId,
      ),
    onSuccess: async () => {
      notify.success("OAuth2 提供方已保存")
      setDialogOpen(false)
      resetForm()
      await queryClient.invalidateQueries({ queryKey: ["oauth-providers"] })
      await queryClient.invalidateQueries({ queryKey: ["auth-me"] })
    },
    onError: (err: Error) => notify.error(err, "保存 OAuth2 提供方失败"),
  })

  const deleteMut = useMutation({
    mutationFn: (providerId: string) => deleteOAuthProvider(providerId),
    onSuccess: async () => {
      notify.success("已删除 OAuth2 提供方")
      await queryClient.invalidateQueries({ queryKey: ["oauth-providers"] })
      await queryClient.invalidateQueries({ queryKey: ["auth-me"] })
    },
    onError: (err: Error) => notify.error(err, "删除失败"),
  })

  const providers = providersQuery.data ?? []

  return (
    <Section
      size="lg"
      gap="lg"
      title="OAuth2 / OIDC 认证提供方"
      description="配置外部统一认证（支持 Casdoor、GitHub、标准 OIDC Discovery 及自定义 OAuth2）。"
    >
      <Stack gap="md">
        <Panel padding="none">
          {providersQuery.isLoading ? (
            <RowsSkeleton rows={2} />
          ) : providers.length === 0 ? (
            <EmptyState
              title="还没有配置 OAuth2 提供方"
              description="新增提供方后，登录页将自动展示对应的单点登录按钮。"
              action={
                <Button size="sm" variant="outline" onClick={openCreate}>
                  <PlusIcon />新增 OAuth2 提供方
                </Button>
              }
            />
          ) : (
            <Rows label="OAuth2 提供方列表">
              {providers.map((item) => {
                const callbackUrl = `${origin}/api/v1/auth/oauth/${encodeURIComponent(item.id)}/callback`
                return (
                  <Row key={item.id}>
                    <Actions align="between">
                      <Stack gap="xs">
                        <Inline gap="xs" wrap>
                          <span className="font-medium">{item.name}</span>
                          <Badge variant="outline">{item.preset}</Badge>
                          <Badge variant="outline">{item.source === "env" ? "Env" : "DB"}</Badge>
                          <Badge variant={item.enabled ? "secondary" : "outline"}>
                            {item.enabled ? "已启用" : "已停用"}
                          </Badge>
                          {item.client_secret_set ? (
                            <Badge variant="outline">Secret: {item.client_secret_masked}</Badge>
                          ) : null}
                          {item.preset === "casdoor" && (item.trusted_client_ids?.length ?? 0) > 0 ? (
                            <Badge variant="outline">联合 SSO: {item.trusted_client_ids!.length} Client</Badge>
                          ) : null}
                        </Inline>
                        <span className="font-mono text-xs text-muted-foreground">
                          回调地址：{callbackUrl}
                        </span>
                      </Stack>
                      <Inline gap="xs">
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          title="复制回调地址"
                          aria-label={`复制 ${item.name} 回调地址`}
                          onClick={() => void copyText(callbackUrl, "回调地址")}
                        >
                          <CopyIcon />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`编辑 ${item.name}`}
                          onClick={() => openEdit(item)}
                        >
                          <PencilIcon />
                        </Button>
                        {item.source === "db" ? (
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`删除 ${item.name}`}
                            onClick={async () => {
                              const ok = await confirm({
                                title: `删除 OAuth2 提供方「${item.name}」？`,
                                description: "删除后用户将无法继续通过该提供方登录。",
                                confirmLabel: "删除",
                                destructive: true,
                              })
                              if (ok) deleteMut.mutate(item.id)
                            }}
                          >
                            <Trash2Icon />
                          </Button>
                        ) : null}
                      </Inline>
                    </Actions>
                  </Row>
                )
              })}
            </Rows>
          )}
        </Panel>
        {providers.length > 0 ? (
          <Actions align="end">
            <Button size="sm" variant="outline" onClick={openCreate}>
              <PlusIcon />新增 OAuth2 提供方
            </Button>
          </Actions>
        ) : null}
      </Stack>

      <Dialog open={dialogOpen} onOpenChange={(open) => { setDialogOpen(open); if (!open) resetForm() }}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingId ? `编辑 OAuth2 提供方：${editingId}` : "新增 OAuth2 提供方"}</DialogTitle>
            <DialogDescription>选择预设后仅需填写 Issuer URL（或端点）与 Client 凭证即可。</DialogDescription>
          </DialogHeader>
          <Stack gap="sm">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="llmwiki-auth-field">
                <span className="llmwiki-auth-label">ID（小写字母/数字/-）</span>
                <Input
                  aria-label="OAuth ID"
                  disabled={Boolean(editingId)}
                  placeholder="casdoor"
                  value={id}
                  onChange={(e) => setId(e.target.value)}
                />
              </label>
              <label className="llmwiki-auth-field">
                <span className="llmwiki-auth-label">显示名称</span>
                <Input aria-label="OAuth 名称" placeholder="Casdoor SSO" value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            </div>
            <Actions align="between">
              <span>协议预设</span>
              <Select
                value={preset}
                onValueChange={(v) => {
                  const next = v as OAuthProviderPreset
                  setPreset(next)
                  if (next === "github") setScopes("read:user user:email")
                  else setScopes("openid profile email")
                }}
              >
                <SelectTrigger aria-label="OAuth 预设"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="casdoor">Casdoor</SelectItem>
                  <SelectItem value="oidc">标准 OIDC (Discovery)</SelectItem>
                  <SelectItem value="github">GitHub</SelectItem>
                  <SelectItem value="custom">自定义 OAuth2</SelectItem>
                </SelectContent>
              </Select>
            </Actions>
            <label className="llmwiki-auth-field">
              <span className="llmwiki-auth-label">Issuer URL（Casdoor / OIDC 自动补全端点）</span>
              <Input aria-label="Issuer URL" placeholder="https://auth.example.com" value={issuerUrl} onChange={(e) => setIssuerUrl(e.target.value)} />
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="llmwiki-auth-field">
                <span className="llmwiki-auth-label">Client ID</span>
                <Input aria-label="Client ID" value={clientId} onChange={(e) => setClientId(e.target.value)} />
              </label>
              <label className="llmwiki-auth-field">
                <span className="llmwiki-auth-label">Client Secret（编辑留空保留原值）</span>
                <Input type="password" aria-label="Client Secret" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
              </label>
            </div>
            {preset === "custom" ? (
              <>
                <label className="llmwiki-auth-field">
                  <span className="llmwiki-auth-label">Authorize URL</span>
                  <Input aria-label="Authorize URL" value={authorizeUrl} onChange={(e) => setAuthorizeUrl(e.target.value)} />
                </label>
                <label className="llmwiki-auth-field">
                  <span className="llmwiki-auth-label">Token URL</span>
                  <Input aria-label="Token URL" value={tokenUrl} onChange={(e) => setTokenUrl(e.target.value)} />
                </label>
                <label className="llmwiki-auth-field">
                  <span className="llmwiki-auth-label">Userinfo URL（可选）</span>
                  <Input aria-label="Userinfo URL" value={userinfoUrl} onChange={(e) => setUserinfoUrl(e.target.value)} />
                </label>
                <label className="llmwiki-auth-field">
                  <span className="llmwiki-auth-label">JWKS URL（可选）</span>
                  <Input aria-label="JWKS URL" value={jwksUrl} onChange={(e) => setJwksUrl(e.target.value)} />
                </label>
              </>
            ) : null}
            <label className="llmwiki-auth-field">
              <span className="llmwiki-auth-label">Scopes</span>
              <Input aria-label="OAuth Scopes" value={scopes} onChange={(e) => setScopes(e.target.value)} />
            </label>
            <label className="llmwiki-auth-field">
              <span className="llmwiki-auth-label">允许的 Origin 白名单（逗号分隔，留空仅允许同源）</span>
              <Input aria-label="Allowed Origins" placeholder="https://wiki.example.com" value={allowedOrigins} onChange={(e) => setAllowedOrigins(e.target.value)} />
            </label>
            {preset === "casdoor" ? (
              <label className="llmwiki-auth-field">
                <span className="llmwiki-auth-label">联合 SSO 信任的 Client ID 白名单（逗号分隔，留空禁用 /api/v1/auth/sso/exchange）</span>
                <Input
                  aria-label="Trusted Client IDs"
                  placeholder="例如：portal-client-id, app-client-id"
                  value={trustedClientIds}
                  onChange={(e) => setTrustedClientIds(e.target.value)}
                />
              </label>
            ) : null}
            <label className="llmwiki-auth-field">
              <span className="llmwiki-auth-label">管理员 Subject 白名单（逗号分隔，可选）</span>
              <Input aria-label="Admin Subjects" value={adminSubjects} onChange={(e) => setAdminSubjects(e.target.value)} />
            </label>
            <label className="llmwiki-auth-field">
              <span className="llmwiki-auth-label">管理员用户名白名单（逗号分隔，可选）</span>
              <Input aria-label="Admin Usernames" value={adminUsernames} onChange={(e) => setAdminUsernames(e.target.value)} />
            </label>
            <Actions align="between">
              <span>启用此提供方</span>
              <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="启用 OAuth2 提供方" />
            </Actions>
            <Actions align="between">
              <span>首次登录自动创建账号</span>
              <Switch checked={autoCreateUser} onCheckedChange={setAutoCreateUser} aria-label="自动创建账号" />
            </Actions>
          </Stack>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>取消</Button>
            <Button
              onClick={() => saveMut.mutate()}
              disabled={!id.trim() || !name.trim() || !clientId.trim() || saveMut.isPending}
            >
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  )
}
