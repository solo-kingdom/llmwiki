import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CopyIcon, ExternalLinkIcon, PlusIcon, Trash2Icon } from "lucide-react"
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
import { createApiKey, deleteApiKey, listApiKeys, listSpaces } from "@/lib/api"
import { agentHandoffText, apiKeyCurlExample } from "@/lib/apikeys"
import type { CreatedApiKey, SpaceRole } from "@/types"
import { SettingRow, useSettingsSave } from "./shared"

async function copyText(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text)
    notify.success(`已复制${label}`)
  } catch (error) {
    notify.error(error, `复制${label}失败`)
  }
}

function AgentApiKeysSection() {
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const [createOpen, setCreateOpen] = React.useState(false)
  const [name, setName] = React.useState("")
  const [defaultSpaceId, setDefaultSpaceId] = React.useState("default")
  const [roleMatrix, setRoleMatrix] = React.useState<Record<string, SpaceRole | "none">>({})
  const [allowPromote, setAllowPromote] = React.useState(false)
  const [created, setCreated] = React.useState<CreatedApiKey | null>(null)

  const apiBase = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8080"

  const keysQuery = useQuery({
    queryKey: ["api-keys"],
    queryFn: listApiKeys,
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
      description="创建独立 API Key 供外部 Agent 经 HTTP API 管理知识库；明文仅创建时展示一次，不可用于管理凭证。"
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
        <DialogContent className={created === null ? "sm:max-w-lg max-h-[90vh] overflow-y-auto" : "sm:max-w-2xl max-h-[90vh] overflow-y-auto"}>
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
                <DialogTitle>API Key 已创建（明文仅展示一次）</DialogTitle>
                <DialogDescription>
                  请立即复制保存或直接复制下方「Agent 接入话术」发给 Agent。关闭后将无法再次查看完整明文。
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
    </Section>
  )
}

export function AccessSection() {
  const { settings } = useApp()
  const save = useSettingsSave()
  const [token, setToken] = React.useState("")
  if (settings === undefined) return <RowsSkeleton rows={6} />

  return (
    <>
      <Section size="lg" gap="lg" title="访问控制" description="界面语言、API 访问与默认 Agent。">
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
            <SettingRow
              label="文档语言"
              description="生成 wiki 页面使用的主语言"
              control={
                <Select value={settings.doc_language} onValueChange={(value) => save.mutate({ doc_language: value })}>
                  <SelectTrigger aria-label="文档语言" className="w-40"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="zh">简体中文</SelectItem>
                    <SelectItem value="en">English</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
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
    </>
  )
}
