import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useLocation, useNavigate, useParams } from "react-router"
import {
  ArchiveIcon,
  BookOpenIcon,
  BookPlusIcon,
  BotIcon,
  BrainIcon,
  CalendarClockIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleIcon,
  Clock3Icon,
  CompassIcon,
  CopyIcon,
  CpuIcon,
  EyeOffIcon,
  ListTodoIcon,
  Loader2Icon,
  MessageSquareIcon,
  MessageSquareTextIcon,
  PaperclipIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  SendIcon,
  SparklesIcon,
  SquareIcon,
  Trash2Icon,
  UserIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react"
import { useConfirm } from "@/components/blocks/confirm"
import { notify } from "@/components/blocks/notify"
import {
  AttachmentChip,
  ComposerDock,
  Message,
  Step,
  Steps,
  StreamingCursor,
  Transcript,
  TranscriptEmpty,
  Turn,
} from "@/components/blocks/conversation"
import { Time } from "@/components/blocks/format"
import { ListDetailLayout, ListPaneCloseButton, ListPaneTrigger, PaneHeader, PaneSection } from "@/components/blocks/list-detail"
import { Markdown, type MarkdownPreviewResolver } from "@/components/blocks/markdown"
import { AppLink } from "@/components/blocks/router"
import { ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { StatusBadge } from "@/components/blocks/status-badge"
import { Actions, Body, Inline, Page, Panel, ScrollRegion, Stack } from "@/components/blocks/surfaces"
import { ChatDistillDialog } from "@/components/chat-distill-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupTextarea } from "@/components/ui/input-group"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useApp } from "@/context/app-context"
import { useAuth } from "@/context/auth-context"
import {
  archiveIngestSession,
  createIngestSession,
  deleteIngestSession,
  getIngestSession,
  getMirrorTree,
  listDocuments,
  listIngestSessionMessages,
  listIngestSessionReferences,
  listIngestSessions,
  listProviderModels,
  patchIngestSessionMessage,
  streamIngestSessionMessage,
  streamRetryIngestSessionMessage,
  updateIngestSession,
  updateSessionMode,
  uploadIngestSessionAttachment,
} from "@/lib/api"
import {
  CHAT_MODE_OPTIONS,
  CHAT_STARTER_PROMPTS,
  deriveSessionTitleFromPrompt,
  isAbortError,
  normalizeChatMode,
  resolveMessageCitations,
  type ChatCitationChip,
  type ChatSessionMode,
} from "@/lib/chat-helpers"
import { useDocumentTitle } from "@/lib/document-title"
import { isImeComposingEvent } from "@/lib/global-search-helpers"
import { createBlueprintCardResolver, createWikiLinkPreviewResolver } from "@/lib/markdown-preview"
import {
  buildBlueprintLinkIndex,
  buildWikiLinkIndex,
  buildWikiTargetUrl,
  linkifyWikilinks,
  type BlueprintLinkIndexItem,
} from "@/lib/wiki-links"
import type {
  ACPPlanEntry,
  AgentKind,
  IngestSession,
  IngestSessionMessage,
  SessionArchiveJobSummary,
  SessionListItem,
  SessionWikiReference,
} from "@/types"

function payloadString(data: unknown, key: string): string {
  if (typeof data !== "object" || data === null) return ""
  const value = (data as Record<string, unknown>)[key]
  return typeof value === "string" ? value : ""
}

function upsertMessage(list: IngestSessionMessage[], next: IngestSessionMessage): IngestSessionMessage[] {
  const index = list.findIndex((item) => item.id === next.id)
  if (index < 0) return [...list, next]
  const copy = [...list]
  copy[index] = next
  return copy
}

function patchMessage(
  list: IngestSessionMessage[],
  id: string,
  patch: (message: IngestSessionMessage) => IngestSessionMessage,
): IngestSessionMessage[] {
  return list.map((message) => (message.id === id ? patch(message) : message))
}

type RecencyKey = "today" | "yesterday" | "week" | "older"

const RECENCY_GROUPS: readonly { key: RecencyKey; label: string; recent: boolean }[] = [
  { key: "today", label: "今天", recent: true },
  { key: "yesterday", label: "昨天", recent: true },
  { key: "week", label: "7 天内", recent: false },
  { key: "older", label: "更早", recent: false },
]

function recencyBucket(time: string | undefined, now: Date): RecencyKey {
  if (!time) return "older"
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const parsed = new Date(time).getTime()
  if (Number.isNaN(parsed)) return "older"
  if (parsed >= start) return "today"
  if (parsed >= start - 86_400_000) return "yesterday"
  if (parsed >= start - 6 * 86_400_000) return "week"
  return "older"
}

function ChatPane({ sessionId, onCreate, creating }: { sessionId: string | undefined; onCreate: () => void; creating: boolean }) {
  const { activeSpaceId } = useAuth()
  const [filter, setFilter] = useState("")
  const sessionsQuery = useQuery({ queryKey: ["ingest-sessions", activeSpaceId], queryFn: listIngestSessions })
  const sessions = useMemo(() => sessionsQuery.data?.sessions ?? [], [sessionsQuery.data])

  const filtered = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    if (needle === "") return sessions
    return sessions.filter((session) => (session.title || "未命名对话").toLowerCase().includes(needle))
  }, [sessions, filter])

  const grouped = useMemo(() => {
    const now = new Date()
    const map = new Map<RecencyKey, SessionListItem[]>()
    for (const session of filtered) {
      const key = recencyBucket(session.updated_at, now)
      map.set(key, [...(map.get(key) ?? []), session])
    }
    return map
  }, [filtered])

  return (
    <>
      <PaneHeader>
        <div className="llmwiki-chat-pane-title">
          <MessageSquareIcon className="size-4 shrink-0 llmwiki-tone-sky" aria-hidden="true" />
          <span className="truncate text-sm font-semibold">会话</span>
          {sessions.length > 0 ? <span className="llmwiki-chat-count">{sessions.length}</span> : null}
        </div>
        <div className="llmwiki-tree-header-actions">
          <Button size="icon-sm" variant="ghost" aria-label="新对话" title="新对话" disabled={creating} onClick={onCreate}>
            <PlusIcon />
          </Button>
          <ListPaneCloseButton />
        </div>
      </PaneHeader>
      {sessions.length > 0 ? (
        <PaneSection bordered>
          <InputGroup>
            <InputGroupAddon><SearchIcon /></InputGroupAddon>
            <InputGroupInput
              aria-label="筛选会话"
              placeholder="搜索对话…"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </InputGroup>
        </PaneSection>
      ) : null}
      <PaneSection grow>
        {sessionsQuery.isLoading ? (
          <RowsSkeleton rows={5} />
        ) : sessionsQuery.isError ? (
          <ErrorState error={sessionsQuery.error} onRetry={() => void sessionsQuery.refetch()} />
        ) : sessions.length === 0 ? (
          <p className="text-sm text-muted-foreground">还没有会话，可直接输入提问开启新对话。</p>
        ) : filtered.length === 0 ? (
          <p className="text-sm text-muted-foreground">没有匹配“{filter}”的会话。</p>
        ) : (
          <div className="llmwiki-chat-groups" aria-label="会话列表">
            {RECENCY_GROUPS.map((group) => {
              const list = grouped.get(group.key)
              if (list === undefined || list.length === 0) return null
              return (
                <section key={group.key} className="llmwiki-chat-group" aria-label={group.label}>
                  <h2 className="llmwiki-chat-group-header">
                    {group.recent ? <Clock3Icon aria-hidden="true" /> : <CalendarClockIcon aria-hidden="true" />}
                    <span>{group.label}</span>
                  </h2>
                  <ul className="llmwiki-chat-list">
                    {list.map((session) => {
                      const active = sessionId === session.id
                      const archived = session.status === "archived"
                      const title = session.title || "未命名对话"
                      return (
                        <li key={session.id} className="llmwiki-chat-item" data-active={active ? "true" : "false"}>
                          <AppLink
                            to={`/chat/${session.id}`}
                            aria-current={active ? "page" : undefined}
                            className="llmwiki-chat-item-link"
                          >
                            <span className="llmwiki-chat-item-avatar" data-archived={archived ? "true" : "false"} aria-hidden="true">
                              {archived ? <ArchiveIcon /> : <MessageSquareTextIcon />}
                            </span>
                            <span className="llmwiki-chat-item-body">
                              <span className="llmwiki-chat-item-title">{title}</span>
                              <span className="llmwiki-chat-item-meta">
                                <Time value={session.updated_at} />
                                {archived ? <span className="llmwiki-chat-item-tag">已归档</span> : null}
                              </span>
                            </span>
                          </AppLink>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )
            })}
          </div>
        )}
      </PaneSection>
    </>
  )
}

function ModePicker({ session }: { session: IngestSession }) {
  const queryClient = useQueryClient()
  const currentMode = normalizeChatMode(session.mode)
  const currentOption = CHAT_MODE_OPTIONS.find((opt) => opt.value === currentMode) ?? CHAT_MODE_OPTIONS[1]!
  const archived = session.status === "archived"

  const update = useMutation({
    mutationFn: (mode: ChatSessionMode) => updateSessionMode(session.id, mode),
    onSuccess: (_res, mode) => {
      const label = CHAT_MODE_OPTIONS.find((opt) => opt.value === mode)?.label ?? mode
      void queryClient.invalidateQueries({ queryKey: ["ingest-session", session.id] })
      void queryClient.invalidateQueries({ queryKey: ["ingest-sessions"] })
      notify.success(`已切换为「${label}」模式`)
    },
    onError: (error: Error) => notify.error(error, "切换模式失败"),
  })

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          aria-label="会话模式"
          title={`模式：${currentOption.label}（${currentOption.description}）`}
          disabled={archived || update.isPending}
          className="text-xs text-muted-foreground hover:text-foreground"
        >
          <CompassIcon className="llmwiki-tone-teal" />
          <span>{currentOption.label}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-64">
        <Stack gap="sm">
          <span className="text-xs text-muted-foreground">对话模式</span>
          <Select
            value={currentMode}
            disabled={archived || update.isPending}
            onValueChange={(value) => update.mutate(value as ChatSessionMode)}
          >
            <SelectTrigger aria-label="选择对话模式" size="sm" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {CHAT_MODE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label} ({opt.value})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{currentOption.description}</p>
        </Stack>
      </PopoverContent>
    </Popover>
  )
}

function ModelPicker({ session }: { session: IngestSession }) {
  const { instances } = useApp()
  const queryClient = useQueryClient()
  const defaultInstanceId = session.llm_instance_id || instances[0]?.id || ""
  const [pickedInstance, setPickedInstance] = useState<{ key: string; id: string } | null>(null)
  const instanceKey = `${session.id}:${defaultInstanceId}`
  const instanceId = pickedInstance?.key === instanceKey ? pickedInstance.id : defaultInstanceId
  const instance = instances.find((item) => item.id === instanceId)
  const configuredModels = instance?.models ?? []
  const catalogId = instance?.catalog_id ?? ""
  const modelsQuery = useQuery({
    queryKey: ["provider-models", catalogId],
    queryFn: () => listProviderModels(catalogId),
    enabled: catalogId !== "" && catalogId !== "custom" && configuredModels.length === 0,
  })
  const fallbackModels = (modelsQuery.data ?? []).map((m) => ({
    id: m.model_id,
    label: m.name || m.model_id,
  }))
  const modelOptions =
    configuredModels.length > 0
      ? configuredModels.map((id) => ({ id, label: id }))
      : fallbackModels
  const selectedInstanceId = instance === undefined ? "" : instanceId
  const selectedModel = modelOptions.some((model) => model.id === session.llm_model) ? session.llm_model : ""
  const update = useMutation({
    mutationFn: ({ nextInstanceId, model }: { nextInstanceId: string; model: string }) =>
      updateIngestSession(session.id, { instance_id: nextInstanceId, model }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["ingest-session", session.id] })
      notify.success("模型已更新")
    },
    onError: (error: Error) => notify.error(error),
  })

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" aria-label="模型设置" title={selectedModel ? `模型：${selectedModel}` : "模型设置"} className="max-w-44 text-xs text-muted-foreground hover:text-foreground">
          <CpuIcon className="llmwiki-tone-indigo" />
          <span className="truncate">{selectedModel || "模型"}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-64">
        <Stack gap="sm">
          <span className="text-xs text-muted-foreground">模型</span>
          <Select
            value={selectedInstanceId}
            onValueChange={(value) => {
              setPickedInstance({ key: instanceKey, id: value })
              const nextInst = instances.find((item) => item.id === value)
              const nextModels = nextInst?.models ?? []
              const nextModel = nextModels.includes(session.llm_model)
                ? session.llm_model
                : (nextModels[0] ?? "")
              if (nextModel !== "") {
                update.mutate({ nextInstanceId: value, model: nextModel })
              }
            }}
          >
            <SelectTrigger aria-label="对话 Provider 实例" size="sm" className="w-full"><SelectValue placeholder="选择实例" /></SelectTrigger>
            <SelectContent>
              {instances.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select
            value={selectedModel}
            disabled={modelOptions.length === 0}
            onValueChange={(model) => update.mutate({ nextInstanceId: instanceId, model })}
          >
            <SelectTrigger aria-label="对话模型" size="sm" className="w-full"><SelectValue placeholder="选择模型" /></SelectTrigger>
            <SelectContent>
              {modelOptions.map((model) => <SelectItem key={model.id} value={model.id}>{model.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </Stack>
      </PopoverContent>
    </Popover>
  )
}

function HarnessPicker({ session }: { session: IngestSession }) {
  const { acpAgents, instances, settings } = useApp()
  const queryClient = useQueryClient()
  const enabledAgents = acpAgents.filter((a) => a.enabled)
  const currentKind: AgentKind = session.agent_kind ?? settings?.harnix_settings?.defaultKind ?? "native"
  const currentAcpId = session.acp_agent_id || settings?.harnix_settings?.acp.defaultAgentId || ""
  const archived = session.status === "archived"

  const update = useMutation({
    mutationFn: ({
      kind,
      acpAgentId,
      instanceId,
      model,
    }: {
      kind: AgentKind
      acpAgentId?: string
      instanceId?: string
      model?: string
    }) =>
      updateIngestSession(session.id, {
        agent_kind: kind,
        ...(acpAgentId !== undefined ? { acp_agent_id: acpAgentId } : {}),
        ...(instanceId !== undefined ? { instance_id: instanceId } : {}),
        ...(model !== undefined ? { model } : {}),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["ingest-session", session.id] })
      notify.success("Harness 已更新")
    },
    onError: (error: Error) => notify.error(error),
  })

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" aria-label="Harness 设置" title={`Harness: ${currentKind}`} disabled={archived} className="text-xs text-muted-foreground hover:text-foreground">
          <BotIcon className="llmwiki-tone-violet" />
          <span>{currentKind === "pi" ? "Pi" : currentKind === "acp" ? "ACP" : "Native"}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-64">
        <Stack gap="sm">
          <span className="text-xs text-muted-foreground">Harness 运行时</span>
          <Select
            value={currentKind}
            disabled={archived || update.isPending}
            onValueChange={(value) => {
              const kind = value as AgentKind
              const acpAgentId = kind === "acp" ? (currentAcpId || enabledAgents[0]?.id || "") : ""
              if (kind === "acp") {
                update.mutate({ kind, acpAgentId })
                return
              }
              const bound = kind === "pi" ? settings?.harnix_settings?.pi : settings?.harnix_settings?.native
              const boundInstanceId = bound?.providerInstanceId?.trim() ?? ""
              const boundModel = bound?.model?.trim() ?? ""
              const inst = instances.find((item) => item.id === boundInstanceId)
              const validModel =
                inst !== undefined && boundModel !== "" && (inst.models ?? []).includes(boundModel)
                  ? boundModel
                  : ""
              update.mutate({
                kind,
                acpAgentId,
                ...(inst !== undefined ? { instanceId: inst.id } : {}),
                ...(inst !== undefined && validModel !== "" ? { model: validModel } : {}),
              })
            }}
          >
            <SelectTrigger aria-label="对话 Harness 实现" size="sm" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="native">Native</SelectItem>
              <SelectItem value="pi">Pi AI</SelectItem>
              <SelectItem value="acp">ACP</SelectItem>
            </SelectContent>
          </Select>
          {currentKind === "acp" ? (
            <Select
              value={currentAcpId}
              disabled={archived || enabledAgents.length === 0 || update.isPending}
              onValueChange={(acpAgentId) => update.mutate({ kind: "acp", acpAgentId })}
            >
              <SelectTrigger aria-label="对话 ACP Agent" size="sm" className="w-full">
                <SelectValue placeholder={enabledAgents.length === 0 ? "无已启用 Agent" : "选择 ACP Agent"} />
              </SelectTrigger>
              <SelectContent>
                {enabledAgents.map((agent) => <SelectItem key={agent.id} value={agent.id}>{agent.name}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : null}
        </Stack>
      </PopoverContent>
    </Popover>
  )
}

function PlanStatusIcon({ status }: { status: string }) {
  if (status === "completed") return <CheckCircle2Icon className="llmwiki-plan-icon llmwiki-tone-emerald" aria-hidden="true" />
  if (status === "in_progress") return <Loader2Icon className="llmwiki-plan-icon llmwiki-tone-sky animate-spin" aria-hidden="true" />
  return <CircleIcon className="llmwiki-plan-icon text-muted-foreground" aria-hidden="true" />
}

function MessageView({
  message,
  spaceId,
  linkIndex,
  blueprintIndex,
  linkPreviewResolver,
  blueprintCardResolver,
  citations,
  togglingExclude,
  onRetry,
  onToggleExclude,
  onDistill,
}: {
  message: IngestSessionMessage
  spaceId: string
  linkIndex: ReadonlyMap<string, string>
  blueprintIndex?: ReadonlyMap<string, BlueprintLinkIndexItem>
  linkPreviewResolver?: MarkdownPreviewResolver
  blueprintCardResolver?: MarkdownPreviewResolver
  citations: readonly ChatCitationChip[]
  togglingExclude: boolean
  onRetry: () => void
  onToggleExclude: () => void
  onDistill: () => void
}) {
  const isUser = message.role === "user"
  const isSystem = message.role === "system"
  const isStreaming = message.stream_status === "streaming"
  const [copied, setCopied] = useState(false)

  const renderedAssistant = useMemo(
    () => (isUser ? "" : linkifyWikilinks(message.content, linkIndex, spaceId, blueprintIndex)),
    [isUser, message.content, linkIndex, spaceId, blueprintIndex],
  )

  const handleCopy = async () => {
    if (!message.content) return
    try {
      await navigator.clipboard.writeText(message.content)
      setCopied(true)
      notify.success("已复制到剪贴板")
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      notify.error("复制失败，请手动选中复制")
    }
  }

  const showActions = !isStreaming && message.content.trim().length > 0 && message.id !== ""
  const hasFooter = citations.length > 0 || showActions || (!isUser && (message.stream_status === "failed" || message.stream_status === "incomplete"))

  return (
    <Turn>
      <Message
        meta={
          <>
            <span className="llmwiki-role-badge">
              <span
                className={
                  isUser
                    ? "llmwiki-role-icon llmwiki-role-icon--user"
                    : isSystem
                      ? "llmwiki-role-icon llmwiki-role-icon--system"
                      : "llmwiki-role-icon llmwiki-role-icon--assistant"
                }
                aria-hidden="true"
              >
                {isUser ? <UserIcon /> : isSystem ? <BotIcon /> : <SparklesIcon />}
              </span>
              {isUser ? "你" : isSystem ? "系统" : "助手"}
            </span>
            {message.created_at !== "" ? <> · <Time value={message.created_at} /></> : null}
            {message.exclude_from_archive ? (
              <Badge variant="outline" className="h-4 px-1.5 text-[10px]">已排除归档</Badge>
            ) : null}
          </>
        }
        footer={
          hasFooter ? (
            <div className="llmwiki-chat-msg-footer">
              {citations.length > 0 ? (
                <div className="llmwiki-chat-citations" aria-label="引用来源">
                  {citations.map((chip) => (
                    <AppLink
                      key={chip.documentId}
                      to={buildWikiTargetUrl(chip.documentId, { spaceId })}
                      className="llmwiki-chat-citation-chip"
                      title={chip.relativePath || chip.title}
                    >
                      <BookOpenIcon className="size-3 shrink-0 llmwiki-tone-indigo" />
                      <span className="truncate">{chip.title}</span>
                    </AppLink>
                  ))}
                </div>
              ) : null}
              <div className="llmwiki-chat-msg-actions">
                {showActions ? (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="text-muted-foreground hover:text-foreground"
                      onClick={() => void handleCopy()}
                    >
                      {copied ? <CheckIcon className="llmwiki-tone-emerald" /> : <CopyIcon />}
                      <span>{copied ? "已复制" : "复制"}</span>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant={message.exclude_from_archive ? "secondary" : "ghost"}
                      className={message.exclude_from_archive ? undefined : "text-muted-foreground hover:text-foreground"}
                      disabled={togglingExclude}
                      onClick={onToggleExclude}
                    >
                      <EyeOffIcon />
                      <span>{message.exclude_from_archive ? "已排除" : "排除归档"}</span>
                    </Button>
                    {!isUser ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className="text-muted-foreground hover:text-primary"
                        onClick={onDistill}
                      >
                        <BookPlusIcon />
                        <span>沉淀到 Wiki</span>
                      </Button>
                    ) : null}
                  </>
                ) : null}
                {!isUser && (message.stream_status === "failed" || message.stream_status === "incomplete") ? (
                  <Button type="button" size="xs" variant="ghost" onClick={onRetry}>
                    <RotateCcwIcon />
                    <span>重试</span>
                  </Button>
                ) : null}
              </div>
            </div>
          ) : undefined
        }
      >
        {message.tool_status != null ? (
          <Steps
            summary={
              <span className="llmwiki-step-summary">
                <WrenchIcon className="llmwiki-tone-amber" aria-hidden="true" />
                <span>{message.tool_status}</span>
              </span>
            }
            defaultOpen
          />
        ) : null}
        {message.thought_text !== undefined && message.thought_text !== "" ? (
          <Steps
            summary={
              <span className="llmwiki-step-summary">
                <BrainIcon className="llmwiki-tone-violet" aria-hidden="true" />
                <span>思考过程</span>
              </span>
            }
          >
            <Step>{message.thought_text}</Step>
          </Steps>
        ) : null}
        {message.plan_entries !== undefined && message.plan_entries.length > 0 ? (
          <Steps
            summary={
              <span className="llmwiki-step-summary">
                <ListTodoIcon className="llmwiki-tone-sky" aria-hidden="true" />
                <span>计划 {message.plan_entries.length} 项</span>
              </span>
            }
            defaultOpen
          >
            {message.plan_entries.map((entry: ACPPlanEntry, index: number) => (
              <Step key={`${index}-${entry.content}`}>
                <PlanStatusIcon status={entry.status} />
                <span>{entry.content}</span>
              </Step>
            ))}
          </Steps>
        ) : null}
        {message.content === "" && isStreaming
          ? <StreamingCursor />
          : isUser
            ? <p className="whitespace-pre-wrap">{message.content}</p>
            : (
                <Markdown
                  linkPreviewResolver={linkPreviewResolver}
                  blueprintCardResolver={blueprintCardResolver}
                >
                  {renderedAssistant}
                </Markdown>
              )}
        {message.warning_message !== undefined ? <p className="text-xs text-warning">{message.warning_message}</p> : null}
        {message.error_message !== undefined ? <p className="text-xs text-destructive">{message.error_message}</p> : null}
      </Message>
    </Turn>
  )
}

function Conversation({
  session,
  archiveJob,
}: {
  session: IngestSession
  archiveJob?: SessionArchiveJobSummary | null | undefined
}) {
  const { settings } = useApp()
  const { activeSpace, activeSpaceId } = useAuth()
  const queryClient = useQueryClient()
  const sessionKind: AgentKind = session.agent_kind ?? settings?.harnix_settings?.defaultKind ?? "native"
  const navigate = useNavigate()
  const location = useLocation()
  const confirm = useConfirm()

  const messagesQuery = useQuery({
    queryKey: ["session-messages", session.id],
    queryFn: () => listIngestSessionMessages(session.id),
  })
  const refsQuery = useQuery({
    queryKey: ["session-references", session.id],
    queryFn: () => listIngestSessionReferences(session.id),
  })
  const docsQuery = useQuery({
    queryKey: ["wiki-link-documents", activeSpaceId],
    queryFn: () => listDocuments({ source_kind: "wiki", archived: "include" }),
    staleTime: 60_000,
  })
  const mirrorTreeQuery = useQuery({
    queryKey: ["mirror-tree", activeSpaceId],
    queryFn: () => getMirrorTree(),
    enabled: Boolean(activeSpace?.mirror_enabled),
    staleTime: 60_000,
  })

  const linkIndex = useMemo(() => buildWikiLinkIndex(docsQuery.data ?? []), [docsQuery.data])
  const blueprintIndex = useMemo(
    () =>
      buildBlueprintLinkIndex(
        (mirrorTreeQuery.data?.items ?? []).map((item) => ({
          id: item.id,
          category: item.category,
          slug: item.slug,
          title: item.title,
        })),
      ),
    [mirrorTreeQuery.data?.items],
  )
  const linkPreviewResolver = useMemo(
    () => createWikiLinkPreviewResolver(docsQuery.data ?? []),
    [docsQuery.data],
  )
  const blueprintCardResolver = useMemo(
    () => createBlueprintCardResolver(mirrorTreeQuery.data?.items ?? []),
    [mirrorTreeQuery.data?.items],
  )
  const docTitleById = useMemo(
    () => new Map((docsQuery.data ?? []).map((doc) => [doc.id, doc.title || doc.filename])),
    [docsQuery.data],
  )
  const sessionRefs: readonly SessionWikiReference[] = useMemo(
    () => refsQuery.data?.references ?? [],
    [refsQuery.data],
  )

  const [live, setLive] = useState<IngestSessionMessage[]>([])
  const [input, setInput] = useState("")
  const [sending, setSending] = useState(false)
  const [attachmentName, setAttachmentName] = useState("")
  const [archiveDialog, setArchiveDialog] = useState<{ title: string; deepOrganize: boolean } | null>(null)
  const [distillTarget, setDistillTarget] = useState<{
    messageId: string
    content: string
    citations: ChatCitationChip[]
  } | null>(null)

  const fileRef = useRef<HTMLInputElement>(null)
  const assistantIdRef = useRef("")
  const abortControllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort()
    }
  }, [])

  const messages = useMemo(() => {
    const byId = new Map<string, IngestSessionMessage>()
    for (const message of messagesQuery.data?.messages ?? []) byId.set(message.id, message)
    for (const message of live) byId.set(message.id, message)
    return [...byId.values()]
  }, [messagesQuery.data, live])

  const lastAssistantId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "assistant") return messages[i]!.id
    }
    return ""
  }, [messages])

  const handleEvent = useCallback((event: string, data: unknown) => {
    if (event === "user_message") {
      setLive((prev) => upsertMessage(prev, data as IngestSessionMessage))
      return
    }
    if (event === "assistant_start") {
      const id = payloadString(data, "id")
      assistantIdRef.current = id
      setLive((prev) => upsertMessage(prev, {
        id, session_id: session.id, role: "assistant", content: "", message_type: "text",
        attachment_id: "", stream_status: "streaming", created_at: "",
      }))
      return
    }
    const assistantId = assistantIdRef.current
    if (event === "token") {
      const content = payloadString(data, "content")
      setLive((prev) => patchMessage(prev, assistantId, (message) => ({ ...message, content: message.content + content })))
      return
    }
    if (event === "thought") {
      const content = payloadString(data, "content")
      setLive((prev) => patchMessage(prev, assistantId, (message) => ({ ...message, thought_text: (message.thought_text ?? "") + content })))
      return
    }
    if (event === "tool_start") {
      const tool = payloadString(data, "tool")
      const detail = payloadString(data, "detail")
      setLive((prev) => patchMessage(prev, assistantId, (message) => ({
        ...message,
        tool_status: detail !== "" ? `${tool} · ${detail}` : tool,
        tool_reads: [...(message.tool_reads ?? []), detail !== "" ? `${tool} · ${detail}` : tool],
      })))
      return
    }
    if (event === "tool_done") {
      setLive((prev) => patchMessage(prev, assistantId, (message) => ({ ...message, tool_status: null })))
      return
    }
    if (event === "plan") {
      const entries = typeof data === "object" && data !== null
        ? (data as Record<string, unknown>).entries
        : undefined
      if (Array.isArray(entries)) {
        setLive((prev) => patchMessage(prev, assistantId, (message) => ({ ...message, plan_entries: entries as ACPPlanEntry[] })))
      }
      return
    }
    if (event === "permission") {
      notify.info("Agent 请求权限，已按配置处理")
      return
    }
    if (event === "warning") {
      const message = payloadString(data, "message")
      setLive((prev) => patchMessage(prev, assistantId, (item) => ({ ...item, warning_message: message })))
      return
    }
    if (event === "error") {
      const message = payloadString(data, "message")
      setLive((prev) => patchMessage(prev, assistantId, (item) => ({ ...item, error_message: message, stream_status: "failed" })))
      return
    }
    if (event === "done") {
      const done = data as IngestSessionMessage
      setLive((prev) => upsertMessage(prev, done))
      void queryClient.invalidateQueries({ queryKey: ["ingest-sessions"] })
      void queryClient.invalidateQueries({ queryKey: ["session-references", session.id] })
    }
  }, [session.id, queryClient])

  const sendText = useCallback(async (rawText: string) => {
    const text = rawText.trim()
    if (text === "" || sending) return
    setInput("")
    setAttachmentName("")
    setSending(true)
    setLive([])
    assistantIdRef.current = ""
    const controller = new AbortController()
    abortControllerRef.current = controller
    try {
      await streamIngestSessionMessage(session.id, text, handleEvent, undefined, controller.signal)
    } catch (error) {
      if (isAbortError(error)) {
        const currentAssistantId = assistantIdRef.current
        if (currentAssistantId) {
          setLive((prev) =>
            patchMessage(prev, currentAssistantId, (item) => ({
              ...item,
              stream_status: "incomplete",
              tool_status: null,
            })),
          )
        }
        notify.info("已停止生成")
      } else {
        notify.error(error)
      }
    } finally {
      abortControllerRef.current = null
      setSending(false)
      // Wait for persisted messages to refresh before dropping live buffer to eliminate flicker.
      await queryClient.refetchQueries({ queryKey: ["session-messages", session.id] })
      setLive([])
      void queryClient.invalidateQueries({ queryKey: ["ingest-sessions"] })
      void queryClient.invalidateQueries({ queryKey: ["session-references", session.id] })
    }
  }, [sending, session.id, handleEvent, queryClient])

  const stop = useCallback(() => {
    abortControllerRef.current?.abort()
  }, [])

  // Auto-send initial prompt passed from empty-state quick start (/chat -> /chat/:id).
  const autoSentSessionRef = useRef<string>("")
  useEffect(() => {
    const state = location.state as { initialMessage?: string } | null
    const initial = state?.initialMessage?.trim()
    if (!initial || autoSentSessionRef.current === session.id) return
    autoSentSessionRef.current = session.id
    void navigate(`${location.pathname}${location.search}`, { replace: true, state: null })
    void sendText(initial)
  }, [location.state, location.pathname, location.search, navigate, session.id, sendText])

  const retry = async (message: IngestSessionMessage) => {
    if (sending) return
    setSending(true)
    setLive([])
    assistantIdRef.current = message.id
    const controller = new AbortController()
    abortControllerRef.current = controller
    try {
      await streamRetryIngestSessionMessage(session.id, message.id, handleEvent, controller.signal)
    } catch (error) {
      if (isAbortError(error)) {
        setLive((prev) =>
          patchMessage(prev, message.id, (item) => ({
            ...item,
            stream_status: "incomplete",
            tool_status: null,
          })),
        )
        notify.info("已停止生成")
      } else {
        notify.error(error)
      }
    } finally {
      abortControllerRef.current = null
      setSending(false)
      await queryClient.refetchQueries({ queryKey: ["session-messages", session.id] })
      setLive([])
      void queryClient.invalidateQueries({ queryKey: ["session-references", session.id] })
    }
  }

  const toggleExclude = useMutation({
    mutationFn: ({ messageId, exclude }: { messageId: string; exclude: boolean }) =>
      patchIngestSessionMessage(session.id, messageId, { exclude_from_archive: exclude }),
    onSuccess: (_res, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["session-messages", session.id] })
      notify.success(vars.exclude ? "已将该消息排除出归档" : "已恢复纳入归档")
    },
    onError: (error: Error) => notify.error(error, "更新消息归档状态失败"),
  })

  const archive = useMutation({
    mutationFn: ({ title, deepOrganize }: { title: string; deepOrganize: boolean }) =>
      archiveIngestSession(session.id, title, deepOrganize),
    onSuccess: (result) => {
      setArchiveDialog(null)
      void queryClient.invalidateQueries({ queryKey: ["ingest-sessions"] })
      void queryClient.invalidateQueries({ queryKey: ["ingest-session", session.id] })
      void queryClient.invalidateQueries({ queryKey: ["ingest-jobs"] })
      const jobUrl = result.job_id ? `/jobs?job=${encodeURIComponent(result.job_id)}` : "/jobs"
      notify.success("已归档并提交后台自动写入 Wiki", {
        action: {
          label: "查看任务",
          onClick: () => void navigate(jobUrl),
        },
        duration: 8000,
      })
    },
    onError: (error: Error) => notify.error(error, "归档对话失败"),
  })

  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null)
  const rename = useMutation({
    mutationFn: (value: { id: string; title: string }) => updateIngestSession(value.id, { title: value.title }),
    onSuccess: async () => {
      notify.success("会话已重命名")
      setRenaming(null)
      await queryClient.invalidateQueries({ queryKey: ["ingest-sessions"] })
      await queryClient.invalidateQueries({ queryKey: ["ingest-session", session.id] })
    },
    onError: (error: Error) => notify.error(error),
  })

  const remove = useMutation({
    mutationFn: () => deleteIngestSession(session.id),
    onSuccess: async () => {
      notify.success("会话已删除")
      await queryClient.invalidateQueries({ queryKey: ["ingest-sessions"] })
      void navigate("/chat")
    },
    onError: (error: Error) => notify.error(error),
  })

  const upload = useMutation({
    mutationFn: (file: File) => uploadIngestSessionAttachment(session.id, file),
    onSuccess: (_result, file) => {
      setAttachmentName(file.name || "已上传附件")
      void queryClient.invalidateQueries({ queryKey: ["session-messages", session.id] })
      notify.success(`附件「${file.name}」已上传`)
    },
    onError: (error: Error) => notify.error(error),
  })

  return (
    <Page
      title={session.title || "新对话"}
      icon={<MessageSquareIcon className="llmwiki-tone-sky" aria-hidden="true" />}
      layout="fill"
      leading={<ListPaneTrigger />}
      inlineMax={3}
      actions={[
        { label: "重命名", icon: <PencilIcon />, iconOnly: true, onSelect: () => setRenaming({ id: session.id, title: session.title || "" }) },
        {
          label: "归档",
          icon: <ArchiveIcon />,
          iconOnly: true,
          disabled: archive.isPending,
          onSelect: () => setArchiveDialog({ title: session.title || "", deepOrganize: false }),
        },
        { label: "刷新", icon: <RotateCcwIcon />, iconOnly: true, onSelect: () => { void messagesQuery.refetch() } },
        {
          label: "删除会话",
          icon: <Trash2Icon />,
          destructive: true,
          disabled: remove.isPending,
          onSelect: () => void (async () => {
            const ok = await confirm({
              title: `删除会话「${session.title || "未命名对话"}」？`,
              description: "会话消息会一并删除，已归档的档案与知识页不受影响。",
              confirmLabel: "删除",
              destructive: true,
            })
            if (ok) remove.mutate()
          })(),
        },
      ]}
    >
      {archiveJob ? (
        <div className="llmwiki-chat-review-banner">
          <div className="llmwiki-chat-review-banner-inner">
            <Inline gap="sm">
              <ArchiveIcon className="size-4 shrink-0 llmwiki-tone-amber" aria-hidden="true" />
              <span className="text-xs font-medium text-foreground">已归档并入库</span>
              <StatusBadge status={archiveJob.status} />
              {archiveJob.result_summary ? (
                <span className="text-xs text-muted-foreground truncate max-w-xs">
                  {archiveJob.result_summary}
                </span>
              ) : null}
            </Inline>
            <Button size="xs" variant="outline" asChild>
              <AppLink to={`/jobs?job=${encodeURIComponent(archiveJob.job_id)}`}>
                查看任务
              </AppLink>
            </Button>
          </div>
        </div>
      ) : null}

      <ScrollRegion name="conversation" follow={sending}>
        <Body width="reading">
          <div className="pb-6">
            {messages.length === 0 ? (
              <Transcript label="对话"><TranscriptEmpty>发一条消息开始整理你的知识库。</TranscriptEmpty></Transcript>
            ) : (
              <Transcript label="对话">
                {messages.map((message) => {
                  const citations = resolveMessageCitations(
                    message,
                    linkIndex,
                    docTitleById,
                    sessionRefs,
                    message.id === lastAssistantId,
                  )
                  return (
                    <MessageView
                      key={message.id}
                      message={message}
                      spaceId={activeSpaceId}
                      linkIndex={linkIndex}
                      blueprintIndex={blueprintIndex}
                      linkPreviewResolver={linkPreviewResolver}
                      blueprintCardResolver={blueprintCardResolver}
                      citations={citations}
                      togglingExclude={toggleExclude.isPending}
                      onRetry={() => { void retry(message) }}
                      onToggleExclude={() =>
                        toggleExclude.mutate({
                          messageId: message.id,
                          exclude: !message.exclude_from_archive,
                        })
                      }
                      onDistill={() =>
                        setDistillTarget({
                          messageId: message.id,
                          content: message.content,
                          citations,
                        })
                      }
                    />
                  )
                })}
              </Transcript>
            )}
          </div>
        </Body>
      </ScrollRegion>

      <ComposerDock>
        <InputGroup>
          <InputGroupTextarea
            aria-label="输入消息"
            placeholder="输入消息，Enter 发送，Shift+Enter 换行"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (isImeComposingEvent(event.nativeEvent)) return
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault()
                void sendText(input)
              }
            }}
          />
          <InputGroupAddon align="block-end">
            <ModePicker session={session} />
            <HarnessPicker session={session} />
            {sessionKind !== "acp" ? <ModelPicker session={session} /> : null}
            <Stack direction="row" gap="xs" grow justify="end">
              <Button size="icon-sm" variant="ghost" aria-label="上传附件" title="上传附件" disabled={upload.isPending || sending} onClick={() => fileRef.current?.click()}>
                <PaperclipIcon />
              </Button>
              {sending ? (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="destructive"
                  aria-label="停止生成"
                  title="停止生成"
                  onClick={stop}
                >
                  <SquareIcon />
                </Button>
              ) : (
                <Button
                  type="button"
                  size="icon-sm"
                  aria-label="发送"
                  title="发送"
                  disabled={input.trim() === ""}
                  onClick={() => { void sendText(input) }}
                >
                  <SendIcon />
                </Button>
              )}
            </Stack>
            <input
              ref={fileRef}
              type="file"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file !== undefined) upload.mutate(file)
                event.target.value = ""
              }}
            />
          </InputGroupAddon>
        </InputGroup>
        {attachmentName !== "" ? (
          <div className="mt-2 flex items-center gap-2">
            <AttachmentChip icon={<PaperclipIcon />} name={attachmentName} meta="已上传附件" />
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="清除附件提示"
              onClick={() => setAttachmentName("")}
            >
              <XIcon />
            </Button>
          </div>
        ) : null}
      </ComposerDock>

      {/* Rename session dialog */}
      <Dialog open={renaming !== null} onOpenChange={(open) => { if (!open) setRenaming(null) }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>重命名会话</DialogTitle>
            <DialogDescription>标题只影响列表展示。</DialogDescription>
          </DialogHeader>
          <Stack gap="xs">
            <Label htmlFor="rename-session-title">会话标题</Label>
            <Input
              id="rename-session-title"
              aria-label="会话标题"
              placeholder="输入新的会话标题"
              value={renaming?.title ?? ""}
              onChange={(event) => setRenaming((current) => current === null ? current : { ...current, title: event.target.value })}
            />
          </Stack>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenaming(null)}>取消</Button>
            <Button
              disabled={renaming === null || renaming.title.trim() === "" || rename.isPending}
              onClick={() => { if (renaming !== null) rename.mutate({ id: renaming.id, title: renaming.title.trim() }) }}
            >
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Archive session dialog with deep_organize option */}
      <Dialog open={archiveDialog !== null} onOpenChange={(open) => { if (!open) setArchiveDialog(null) }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>归档对话并自动写入 Wiki</DialogTitle>
            <DialogDescription>
              将未被排除的消息保存至档案，并由后台自动提炼与写入 Wiki（无需人工审核，可在时间线查看与回滚）。
            </DialogDescription>
          </DialogHeader>
          <Stack gap="md">
            <Stack gap="xs">
              <Label htmlFor="archive-session-title">归档标题</Label>
              <Input
                id="archive-session-title"
                placeholder="输入归档标题"
                value={archiveDialog?.title ?? ""}
                onChange={(event) =>
                  setArchiveDialog((cur) => (cur ? { ...cur, title: event.target.value } : cur))
                }
              />
            </Stack>
            <Panel padding="md">
              <Actions align="between">
                <Stack gap="xs">
                  <Label htmlFor="archive-deep-organize" className="text-sm font-medium">深度整理（deep_organize）</Label>
                  <span className="text-xs text-muted-foreground">
                    归档写入时同时检查相关页面的合并、目录归类与索引更新。
                  </span>
                </Stack>
                <Switch
                  id="archive-deep-organize"
                  checked={archiveDialog?.deepOrganize ?? false}
                  onCheckedChange={(checked) =>
                    setArchiveDialog((cur) => (cur ? { ...cur, deepOrganize: checked } : cur))
                  }
                />
              </Actions>
            </Panel>
          </Stack>
          <DialogFooter>
            <Button variant="outline" disabled={archive.isPending} onClick={() => setArchiveDialog(null)}>
              取消
            </Button>
            <Button
              disabled={archive.isPending || archiveDialog === null}
              onClick={() => {
                if (archiveDialog) {
                  archive.mutate({
                    title: archiveDialog.title.trim() || session.title || "未命名对话",
                    deepOrganize: archiveDialog.deepOrganize,
                  })
                }
              }}
            >
              {archive.isPending ? <Loader2Icon className="animate-spin" /> : <ArchiveIcon />}
              <span>开始归档</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Distill single assistant answer directly into Wiki */}
      {distillTarget ? (
        <ChatDistillDialog
          sessionId={session.id}
          messageId={distillTarget.messageId}
          content={distillTarget.content}
          citations={distillTarget.citations}
          onClose={() => setDistillTarget(null)}
        />
      ) : null}
    </Page>
  )
}

function EmptyChatStarter({
  creating,
  onStartWithMessage,
}: {
  creating: boolean
  onStartWithMessage: (payload: { prompt: string; mode: ChatSessionMode }) => void
}) {
  const [mode, setMode] = useState<ChatSessionMode>("qa")
  const [draft, setDraft] = useState("")

  const submit = () => {
    const clean = draft.trim()
    if (!clean || creating) return
    setDraft("")
    onStartWithMessage({ prompt: clean, mode })
  }

  return (
    <Page
      title="对话"
      icon={<MessageSquareIcon className="llmwiki-tone-sky" aria-hidden="true" />}
      leading={<ListPaneTrigger />}
      layout="fill"
    >
      <ScrollRegion name="conversation">
        <Body width="reading">
          <div className="llmwiki-chat-empty-starter">
            <Stack gap="sm" align="center">
              <span className="llmwiki-chat-starter-badge">
                <SparklesIcon className="size-4 llmwiki-tone-indigo" />
              </span>
              <h2 className="text-lg font-semibold tracking-[-0.015em] text-foreground">
                与你的知识库直接对话
              </h2>
              <p className="max-w-md text-center text-xs text-muted-foreground">
                选择下方场景直接发起会话，或在输入框键入问题自动新建对话并回答。
              </p>
            </Stack>

            <div className="llmwiki-chat-starter-grid" role="list" aria-label="快捷场景提示词">
              {CHAT_STARTER_PROMPTS.map((item) => {
                const modeLabel = CHAT_MODE_OPTIONS.find((m) => m.value === item.mode)?.label
                const showModeHint = Boolean(modeLabel && modeLabel !== item.category)
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="listitem"
                    disabled={creating}
                    className="llmwiki-chat-starter-card"
                    onClick={() => onStartWithMessage({ prompt: item.prompt, mode: item.mode })}
                  >
                    <div className="llmwiki-chat-starter-card-head">
                      <Badge variant="secondary" className="text-[11px]">{item.category}</Badge>
                      {showModeHint ? (
                        <span className="text-[11px] text-muted-foreground">→ {modeLabel}</span>
                      ) : null}
                    </div>
                    <div className="text-sm font-medium text-foreground">{item.title}</div>
                    <div className="llmwiki-chat-starter-prompt">{item.prompt}</div>
                  </button>
                )
              })}
            </div>
          </div>
        </Body>
      </ScrollRegion>

      <ComposerDock>
        <InputGroup>
          <InputGroupTextarea
            aria-label="开始新对话"
            placeholder="输入问题或要整理的素材，Enter 直接新建会话并发送，Shift+Enter 换行…"
            value={draft}
            disabled={creating}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (isImeComposingEvent(event.nativeEvent)) return
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault()
                submit()
              }
            }}
          />
          <InputGroupAddon align="block-end">
            <div className="llmwiki-diff-mode-group" role="radiogroup" aria-label="初始会话模式">
              {CHAT_MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={mode === opt.value}
                  className="llmwiki-diff-mode-btn"
                  data-active={mode === opt.value ? "true" : "false"}
                  title={opt.description}
                  onClick={() => setMode(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <Stack direction="row" gap="xs" grow justify="end">
              <Button
                type="button"
                size="icon-sm"
                aria-label="创建并发送"
                title="创建并发送"
                disabled={creating || draft.trim() === ""}
                onClick={submit}
              >
                {creating ? <Loader2Icon className="animate-spin" /> : <SendIcon />}
              </Button>
            </Stack>
          </InputGroupAddon>
        </InputGroup>
      </ComposerDock>
    </Page>
  )
}

export function ChatPage() {
  const { id } = useParams()
  const { activeSpaceId } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const sessionQuery = useQuery({
    queryKey: ["ingest-session", id, activeSpaceId],
    queryFn: () => getIngestSession(id ?? ""),
    enabled: id !== undefined,
  })
  const create = useMutation({
    mutationFn: (opts?: { title?: string; mode?: ChatSessionMode; initialMessage?: string }) =>
      createIngestSession(opts?.title ?? "新对话", opts?.mode),
    onSuccess: (result, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["ingest-sessions"] })
      void navigate(`/chat/${result.session.id}`, {
        ...(vars?.initialMessage ? { state: { initialMessage: vars.initialMessage } } : {}),
      })
    },
    onError: (error: Error) => notify.error(error),
  })

  const session = sessionQuery.data?.session
  const archiveJob = sessionQuery.data?.archive_job
  useDocumentTitle(
    id !== undefined
      ? session !== undefined
        ? [session.title || "新对话", "对话"]
        : sessionQuery.isError
          ? ["加载失败", "对话"]
          : ["对话"]
      : ["对话"],
  )
  return (
    <ListDetailLayout
      label="会话列表"
      detailScroll={false}
      pane={<ChatPane sessionId={id} creating={create.isPending} onCreate={() => create.mutate({})} />}
    >
      {session !== undefined ? (
        <Conversation key={session.id} session={session} archiveJob={archiveJob} />
      ) : id === undefined ? (
        <EmptyChatStarter
          creating={create.isPending}
          onStartWithMessage={({ prompt, mode }) =>
            create.mutate({
              title: deriveSessionTitleFromPrompt(prompt),
              mode,
              initialMessage: prompt,
            })
          }
        />
      ) : (
        <Page
          title={sessionQuery.isError ? "加载失败" : "加载中…"}
          icon={<MessageSquareIcon className="llmwiki-tone-sky" aria-hidden="true" />}
          leading={<ListPaneTrigger />}
          width="reading"
        >
          {sessionQuery.isError ? (
            <ErrorState error={sessionQuery.error} onRetry={() => void sessionQuery.refetch()} />
          ) : (
            <RowsSkeleton rows={5} />
          )}
        </Page>
      )}
    </ListDetailLayout>
  )
}
