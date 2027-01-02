import type {
  ArchiveFilter,
  AutoClusterApplyResponse,
  AutoClusterPlanResponse,
  CanvasImportResponse,
  CanvasLayoutResponse,
  FlowImportResponse,
  FlowLayoutResponse,
  FlowValidationResponse,
  MirrorCategory,
  MirrorFolder,
  MirrorItem,
  MirrorItemResolved,
  MirrorItemStatus,
  MirrorLinkTargetType,
  MirrorLinkView,
  MirrorOverviewResponse,
  MirrorSearchHit,
  MirrorTreeResponse,
  Document,
  DocumentListItem,
  FolderOverviewData,
  RootOverviewData,
  SearchResponse,
  Settings,
  WorkspaceRuleFilesPreview,
  ReferenceSummary,
  StalePage,
  UncitedSource,
  OvercrowdedFoldersResponse,
  DocumentReferenceEntriesResponse,
  KnowledgeGraphResponse,
  LintFixResponse,
  LintFixRule,
  LintFederatedSummaryResponse,
  LintHistoryResponse,
  LintReport,
  IngestJob,
  IngestJobList,
  IngestJobResponse,
  IngestJobEventsResponse,
  UploadIngestResponse,
  CapabilitiesResponse,
  IngestSession,
  IngestSessionMessage,
  SessionArchiveJobSummary,
  ArchiveSessionResponse,
  WikiRefPayload,
  SessionWikiReference,
  Provider,
  ProviderInstance,
  ModelInfo,
  PublicWikiDocument,
  SessionListItem,
  CatalogStatus,
  ChangeSet,
  PageRevision,
  HistoryListResponse,
  HistoryDetailResponse,
  PageHistoryResponse,
  RollbackResponse,
  SearchMatchMode,
  SearchMode,
  SearchScope,
  SearchSortMode,
  SearchViewMode,
  TextEdit,
  ProviderCheckResult,
  ProviderDraftTestResult,
  ProviderModelsDiscoveryResult,
  MCPServerCheckResult,
  HarnessDescriptor,
  HarnessHealthCheckResult,
  HarnixSettings,
  ActivityLog,
  SessionMessageEventsResponse,
  ACPAgent,
  ACPAgentCheckResult,
  AgentKind,
  WorkspaceOverview,
  WikiFolder,
  WikiTreeResponse,
  FolderDeleteMode,
  MoveDocumentResponse,
  MoveFolderResponse,
  DeleteFolderResponse,
  ApiKey,
  CreatedApiKey,
  ArchiveTreeResponse,
  ArchiveFolder,
  ArchiveFile,
  ArchiveFileDetail,
  ArchiveReconcilePlanResponse,
  ArchiveSearchResponse,
  ArchiveStorageCheckResult,
  BulkArchiveDeleteResponse,
  BulkArchiveIngestResponse,
  BulkArchiveMoveResponse,
  HelaNotifyTestResult,
  ApiStatsQuery,
  ApiStatsRouteSort,
  ApiStatsOverviewResponse,
  ApiStatsRoutesResponse,
  ApiStatsErrorsResponse,
  ApiStatsApiKeysResponse,
  ApiStatsApiKeyDetailResponse,
  DashboardResponse,
  AuthMeResponse,
  OAuthProviderAdminItem,
  OAuthProviderPreset,
  SpaceMemberItem,
  SpaceRecord,
  SpaceRole,
  SpaceRulesView,
  SpaceSummary,
  UserAdminItem,
  UserIdentityItem,
  UserRole,
  UserStatus,
  ApiKeyScopes,
  PromotePreviewResponse,
  PromoteApplyResponse,
} from "@/types"

const BASE = ""

let activeSpaceId = ""
let unauthorizedHandler: (() => void) | null = null

export function getActiveSpaceId(): string {
  return activeSpaceId
}

export function setActiveSpaceId(spaceId: string): void {
  activeSpaceId = spaceId
}

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn
}

async function fetchApi(url: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers)
  const isFormData = init?.body instanceof FormData
  if (!isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json")
  }
  if (activeSpaceId && url.startsWith("/api/v1/") && !headers.has("X-LLMWiki-Space")) {
    headers.set("X-LLMWiki-Space", activeSpaceId)
  }

  const res = await fetch(BASE + url, {
    ...init,
    credentials: init?.credentials ?? "include",
    headers,
  })
  if (res.status === 401 && !url.startsWith("/api/v1/auth/")) {
    unauthorizedHandler?.()
  }
  return res
}

export class ApiError extends Error {
  status: number
  code?: string
  details?: Record<string, unknown>

  constructor(message: string, status: number, code?: string, details?: Record<string, unknown>) {
    super(message)
    this.name = "ApiError"
    this.status = status
    if (code !== undefined) this.code = code
    if (details !== undefined) this.details = details
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetchApi(url, init)
  if (!res.ok) {
    const body = (await res.json().catch(() => ({ error: res.statusText }))) as Record<string, unknown>
    const msg = typeof body.error === "string" && body.error ? body.error : res.statusText
    const code = typeof body.code === "string" ? body.code : undefined
    throw new ApiError(msg, res.status, code, body)
  }
  return res.json()
}

export function listDocuments(params?: {
  source_kind?: string
  types?: string[]
  exclude_hidden?: boolean
  archived?: ArchiveFilter
  kinds?: string[]
  statuses?: string[]
  confidences?: string[]
  review_overdue?: boolean
}): Promise<DocumentListItem[]> {
  const q = new URLSearchParams()
  if (params?.source_kind) q.set("source_kind", params.source_kind)
  for (const t of params?.types ?? []) q.append("types", t)
  if (params?.exclude_hidden) q.set("exclude_hidden", "true")
  if (params?.archived) q.set("archived", params.archived)
  for (const k of params?.kinds ?? []) q.append("kinds", k)
  for (const s of params?.statuses ?? []) q.append("statuses", s)
  for (const c of params?.confidences ?? []) q.append("confidences", c)
  if (params?.review_overdue) q.set("review_overdue", "true")
  const qs = q.toString()
  return request<DocumentListItem[]>(
    `/api/v1/documents${qs ? `?${qs}` : ""}`,
  )
}

export function getDocument(id: string): Promise<Document> {
  return request<Document>(`/api/v1/documents/${encodeURIComponent(id)}`)
}

export function getWikiTree(params?: {
  exclude_hidden?: boolean
  types?: string[]
  archived?: ArchiveFilter
  kinds?: string[]
  statuses?: string[]
  confidences?: string[]
  review_overdue?: boolean
}): Promise<WikiTreeResponse> {
  const q = new URLSearchParams()
  if (params?.exclude_hidden === false) q.set("exclude_hidden", "false")
  for (const t of params?.types ?? []) q.append("types", t)
  if (params?.archived) q.set("archived", params.archived)
  for (const k of params?.kinds ?? []) q.append("kinds", k)
  for (const s of params?.statuses ?? []) q.append("statuses", s)
  for (const c of params?.confidences ?? []) q.append("confidences", c)
  if (params?.review_overdue) q.set("review_overdue", "true")
  const qs = q.toString()
  return request<WikiTreeResponse>(`/api/v1/tree${qs ? `?${qs}` : ""}`)
}

export function createFolder(payload: {
  path: string
  display_name?: string
  description?: string
  sort_order?: number
}): Promise<WikiFolder> {
  return request<WikiFolder>("/api/v1/folders", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function updateFolder(payload: {
  path: string
  display_name?: string
  description?: string
  sort_order?: number
}): Promise<WikiFolder> {
  return request<WikiFolder>("/api/v1/folders", {
    method: "PATCH",
    body: JSON.stringify(payload),
  })
}

export function moveFolder(payload: {
  from_path: string
  to_path: string
}): Promise<MoveFolderResponse> {
  return request<MoveFolderResponse>("/api/v1/folders/move", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function deleteFolder(params: {
  path: string
  mode: FolderDeleteMode
  target_folder?: string
}): Promise<DeleteFolderResponse> {
  const q = new URLSearchParams({ path: params.path, mode: params.mode })
  if (params.target_folder) q.set("target_folder", params.target_folder)
  return request<DeleteFolderResponse>(`/api/v1/folders?${q.toString()}`, {
    method: "DELETE",
  })
}

export function createDocument(payload: {
  filename: string
  path: string
  title?: string
  content?: string
  tags?: string[]
  page_type?: string
}): Promise<Document> {
  return request<Document>("/api/v1/documents", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function updateDocumentContent(
  id: string,
  content: string,
  opts?: { expected_version?: number | undefined; expected_content_hash?: string | undefined },
): Promise<Document> {
  return request<Document>(`/api/v1/documents/${encodeURIComponent(id)}/content`, {
    method: "PUT",
    body: JSON.stringify({
      content,
      ...(opts?.expected_version !== undefined ? { expected_version: opts.expected_version } : {}),
      ...(opts?.expected_content_hash !== undefined ? { expected_content_hash: opts.expected_content_hash } : {}),
    }),
  })
}

export function patchDocumentContent(
  id: string,
  payload: {
    edits?: TextEdit[]
    frontmatter_merge?: Record<string, unknown>
    expected_version?: number
    expected_content_hash?: string
    dry_run?: boolean
  },
  options?: { spaceId?: string },
): Promise<Document & { applied_edits?: number; changed?: boolean; line_delta?: number }> {
  return request<Document & { applied_edits?: number; changed?: boolean; line_delta?: number }>(
    `/api/v1/documents/${encodeURIComponent(id)}/content`,
    {
      method: "PATCH",
      ...(options?.spaceId ? { headers: { "X-LLMWiki-Space": options.spaceId } } : {}),
      body: JSON.stringify(payload),
    },
  )
}

export function updateDocumentMetadata(
  id: string,
  payload: {
    title?: string
    tags?: string[]
    date?: string
    metadata?: string
    page_type?: string
    confidence?: string
    page_status?: string
    experience_kind?: string
    last_verified?: string
    review_after?: string
    aliases?: string[]
    symptoms?: string[]
    expected_version?: number
    expected_content_hash?: string
  },
  options?: { spaceId?: string },
): Promise<Document> {
  return request<Document>(`/api/v1/documents/${encodeURIComponent(id)}`, {
    method: "PATCH",
    ...(options?.spaceId ? { headers: { "X-LLMWiki-Space": options.spaceId } } : {}),
    body: JSON.stringify(payload),
  })
}

export function moveDocument(
  id: string,
  payload: { target_folder: string; filename?: string },
): Promise<MoveDocumentResponse> {
  return request<MoveDocumentResponse>(`/api/v1/documents/${encodeURIComponent(id)}/move`, {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function deleteDocument(id: string): Promise<{ status: string; path: string }> {
  return request<{ status: string; path: string }>(`/api/v1/documents/${encodeURIComponent(id)}`, {
    method: "DELETE",
  })
}

export function archiveDocument(
  id: string,
  payload: { reason: string; superseded_by?: string; date?: string },
  options?: { spaceId?: string },
): Promise<Document> {
  return request<Document>(`/api/v1/documents/${encodeURIComponent(id)}/archive`, {
    method: "POST",
    ...(options?.spaceId ? { headers: { "X-LLMWiki-Space": options.spaceId } } : {}),
    body: JSON.stringify(payload),
  })
}

export function reopenDocument(
  id: string,
  payload?: {
    reason?: string
    confidence?: string
    last_verified?: string
    review_after?: string
    date?: string
  },
): Promise<Document> {
  return request<Document>(`/api/v1/documents/${encodeURIComponent(id)}/reopen`, {
    method: "POST",
    body: JSON.stringify(payload ?? {}),
  })
}

export interface UnifiedSearchParams {
  q: string
  scope?: SearchScope
  view?: SearchViewMode
  mode?: SearchMode
  match?: SearchMatchMode
  sort?: SearchSortMode
  spaces?: string[]
  include_mounts?: boolean
  types?: string[]
  archived?: ArchiveFilter
  folder?: string
  tags?: string[]
  mirror_category?: MirrorCategory
  archive_kind?: string
  limit?: number
  offset?: number
}

export function searchUnified(params: UnifiedSearchParams): Promise<SearchResponse> {
  const sp = new URLSearchParams({ q: params.q })
  if (params.scope) sp.set("scope", params.scope)
  if (params.view && params.view !== "full") sp.set("view", params.view)
  if (params.mode) sp.set("mode", params.mode)
  if (params.match) sp.set("match", params.match)
  if (params.sort) sp.set("sort", params.sort)
  if (params.spaces?.length) sp.set("spaces", params.spaces.join(","))
  if (params.include_mounts === false) sp.set("include_mounts", "false")
  else if (params.include_mounts === true) sp.set("include_mounts", "true")
  for (const t of params.types ?? []) sp.append("types", t)
  if (params.archived) sp.set("archived", params.archived)
  if (params.folder) sp.set("folder", params.folder)
  for (const tag of params.tags ?? []) sp.append("tags", tag)
  if (params.mirror_category) sp.set("mirror_category", params.mirror_category)
  if (params.archive_kind && params.archive_kind !== "all") sp.set("archive_kind", params.archive_kind)
  if (params.limit !== undefined) sp.set("limit", String(params.limit))
  if (params.offset !== undefined && params.offset > 0) sp.set("offset", String(params.offset))
  return request<SearchResponse>(`/api/v1/search?${sp.toString()}`)
}

export function searchDocuments(
  q: string,
  limit = 10,
  types?: string[],
  mode?: SearchMode,
  opts?: {
    archived?: ArchiveFilter
    kinds?: string[]
    statuses?: string[]
    confidences?: string[]
    review_overdue?: boolean
    include_mounts?: boolean
    spaces?: string[]
  },
): Promise<SearchResponse> {
  const params = new URLSearchParams({
    q,
    limit: String(limit),
  })
  for (const t of types ?? []) params.append("types", t)
  if (mode) params.set("mode", mode)
  if (opts?.archived) params.set("archived", opts.archived)
  for (const k of opts?.kinds ?? []) params.append("kinds", k)
  for (const s of opts?.statuses ?? []) params.append("statuses", s)
  for (const c of opts?.confidences ?? []) params.append("confidences", c)
  if (opts?.review_overdue) params.set("review_overdue", "true")
  if (opts?.include_mounts === false) params.set("include_mounts", "false")
  if (opts?.spaces?.length) params.set("spaces", opts.spaces.join(","))
  return request<SearchResponse>(`/api/v1/search?${params.toString()}`)
}

export function getPublicWikiStatus(): Promise<{ enabled: boolean }> {
  return request<{ enabled: boolean }>("/api/public/wiki/status")
}

export function listPublicDocuments(): Promise<DocumentListItem[]> {
  return request<DocumentListItem[]>("/api/public/wiki/documents")
}

export function getPublicDocument(id: string): Promise<PublicWikiDocument> {
  return request<PublicWikiDocument>(
    `/api/public/wiki/documents/${encodeURIComponent(id)}`,
  )
}

export function searchPublicWiki(
  q: string,
  limit = 10,
  types?: string[],
): Promise<SearchResponse> {
  const params = new URLSearchParams({
    q,
    limit: String(limit),
  })
  for (const t of types ?? []) params.append("types", t)
  return request<SearchResponse>(
    `/api/public/wiki/search?${params.toString()}`,
  )
}

export function getSettings(): Promise<Settings> {
  return request<Settings>("/api/v1/settings")
}

export function updateSettings(
  settings: Partial<Settings>,
): Promise<Settings> {
  return request<Settings>("/api/v1/settings", {
    method: "PUT",
    body: JSON.stringify(settings),
  })
}

export function getWorkspaceRuleFiles(): Promise<WorkspaceRuleFilesPreview> {
  return request<WorkspaceRuleFilesPreview>("/api/v1/workspace/rule-files")
}

export function updateWorkspaceRuleFiles(payload: {
  purpose?: string
  rules?: string
}): Promise<{ status: string; written: string[] }> {
  return request<{ status: string; written: string[] }>("/api/v1/workspace/rule-files", {
    method: "PUT",
    body: JSON.stringify(payload),
  })
}

export type ActivityLogListResponse = {
  logs: ActivityLog[]
  total: number
  limit: number
  offset: number
  has_more: boolean
}

export function listActivityLogs(params?: {
  limit?: number
  offset?: number
  category?: string
  level?: string
}): Promise<ActivityLogListResponse> {
  const q = new URLSearchParams()
  if (params?.limit != null) q.set("limit", String(params.limit))
  if (params?.offset != null) q.set("offset", String(params.offset))
  if (params?.category) q.set("category", params.category)
  if (params?.level) q.set("level", params.level)
  const qs = q.toString()
  return request<ActivityLogListResponse>(
    `/api/v1/logs${qs ? `?${qs}` : ""}`,
  )
}

export function clearActivityLogs(): Promise<{ deleted_count: number }> {
  return request<{ deleted_count: number }>("/api/v1/logs", {
    method: "DELETE",
  })
}

export function getBacklinks(id: string): Promise<ReferenceSummary[]> {
  return request<ReferenceSummary[]>(
    `/api/v1/graph/backlinks/${encodeURIComponent(id)}`,
  )
}

export function getForwardReferences(
  id: string,
): Promise<ReferenceSummary[]> {
  return request<ReferenceSummary[]>(
    `/api/v1/graph/forward/${encodeURIComponent(id)}`,
  )
}

export function getStalePages(): Promise<StalePage[]> {
  return request<StalePage[]>("/api/v1/graph/stale")
}

export function getUncitedSources(): Promise<UncitedSource[]> {
  return request<UncitedSource[]>("/api/v1/graph/uncited")
}

export function getOvercrowdedFolders(): Promise<OvercrowdedFoldersResponse> {
  return request<OvercrowdedFoldersResponse>("/api/v1/organize/overcrowded")
}

export function triggerReindex(): Promise<{ indexed?: number; documents?: number; status?: string }> {
  return request<{ indexed?: number; documents?: number; status?: string }>("/api/v1/reindex", {
    method: "POST",
  })
}

export function getDocumentReferenceEntries(id: string): Promise<DocumentReferenceEntriesResponse> {
  return request<DocumentReferenceEntriesResponse>(
    `/api/v1/documents/${encodeURIComponent(id)}/reference-entries`,
  )
}

export function replaceDocumentReferenceEntries(
  id: string,
  entries: Array<{
    kind: "related" | "source"
    raw_text: string
    target_document_id?: string
    annotation?: string
  }>,
): Promise<DocumentReferenceEntriesResponse> {
  return request<DocumentReferenceEntriesResponse>(
    `/api/v1/documents/${encodeURIComponent(id)}/reference-entries`,
    {
      method: "PUT",
      body: JSON.stringify({ entries }),
    },
  )
}

export function deleteDocumentReferenceEntry(
  id: string,
  params: { position?: number; raw_text?: string; kind?: string },
): Promise<{ document_id: string; removed: number; remaining: number }> {
  if (params.position !== undefined) {
    return request<{ document_id: string; removed: number; remaining: number }>(
      `/api/v1/documents/${encodeURIComponent(id)}/reference-entries/${encodeURIComponent(String(params.position))}`,
      { method: "DELETE" },
    )
  }
  const q = new URLSearchParams()
  if (params.raw_text) q.set("raw_text", params.raw_text)
  if (params.kind) q.set("kind", params.kind)
  const qs = q.toString()
  return request<{ document_id: string; removed: number; remaining: number }>(
    `/api/v1/documents/${encodeURIComponent(id)}/reference-entries${qs ? `?${qs}` : ""}`,
    { method: "DELETE" },
  )
}

export function getKnowledgeGraph(params?: {
  limit?: number
  folder?: string
  includeDomains?: Array<"wiki" | "mirror" | "archives">
  orphansOnly?: boolean
}): Promise<KnowledgeGraphResponse> {
  const qs = new URLSearchParams()
  if (params?.limit) qs.set("limit", String(params.limit))
  if (params?.folder) qs.set("folder", params.folder)
  if (params?.includeDomains && params.includeDomains.length > 0) {
    qs.set("include_domains", params.includeDomains.join(","))
  }
  if (params?.orphansOnly) qs.set("orphans_only", "true")
  const query = qs.toString()
  return request<KnowledgeGraphResponse>("/api/v1/graph" + (query ? `?${query}` : ""))
}

export function healthCheck(): Promise<{ status: string }> {
  return request<{ status: string }>("/api/v1/health")
}

export function createConversationIngestJob(payload: {
  content: string
  title?: string
  source_ref?: string
}): Promise<IngestJobResponse> {
  return request<IngestJobResponse>("/api/v1/ingest/jobs/conversation", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function createTextIngestJob(payload: {
  content: string
  title?: string
  filename?: string
  source_ref?: string
  mode?: "full" | "direct"
  target_path?: string
  page_type?: string
  tags?: string[]
  on_conflict?: "fail" | "update"
  hints?: {
    page_type?: string
    experience_kind?: string
    target_folder?: string
    tags?: string[]
    symptoms?: string[]
  }
}): Promise<IngestJobResponse> {
  return request<IngestJobResponse>("/api/v1/ingest/jobs/text", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function uploadIngestJobs(
  files: File[],
  sourceRef = "upload",
): Promise<UploadIngestResponse> {
  const form = new FormData()
  for (const file of files) {
    form.append("files", file)
  }
  form.append("source_ref", sourceRef)
  return request<UploadIngestResponse>("/api/v1/ingest/jobs/upload", {
    method: "POST",
    body: form,
  })
}

export function listIngestJobs(params: {
  status?: string
  inputType?: string
  q?: string
  limit?: number
  offset?: number
} = {}): Promise<IngestJobList> {
  const search = new URLSearchParams()
  search.set("limit", String(params.limit ?? 50))
  search.set("offset", String(params.offset ?? 0))
  if (params.status) search.set("status", params.status)
  if (params.inputType) search.set("input_type", params.inputType)
  if (params.q) search.set("q", params.q)
  return request<IngestJobList>(`/api/v1/ingest/jobs?${search.toString()}`)
}

export function getIngestJob(id: string): Promise<IngestJobResponse> {
  return request<IngestJobResponse>(
    `/api/v1/ingest/jobs/${encodeURIComponent(id)}`,
  )
}

export function getIngestJobEvents(
  id: string,
  limit = 500,
): Promise<IngestJobEventsResponse> {
  return request<IngestJobEventsResponse>(
    `/api/v1/ingest/jobs/${encodeURIComponent(id)}/events?limit=${limit}`,
  )
}

export function retryIngestJob(id: string): Promise<IngestJobResponse> {
  return request<IngestJobResponse>(
    `/api/v1/ingest/jobs/${encodeURIComponent(id)}/retry`,
    { method: "POST" },
  )
}

export function cancelIngestJob(id: string): Promise<{ status: string; message?: string }> {
  return request<{ status: string; message?: string }>(
    `/api/v1/ingest/jobs/${encodeURIComponent(id)}/cancel`,
    { method: "POST" },
  )
}

export function dismissIngestJob(
  id: string,
  payload: { status?: "dismissed" | "superseded"; reason?: string } = {},
): Promise<{ job: IngestJob; status: string }> {
  return request<{ job: IngestJob; status: string }>(
    `/api/v1/ingest/jobs/${encodeURIComponent(id)}/dismiss`,
    { method: "POST", body: JSON.stringify(payload) },
  )
}

export function dismissIngestJobsBatch(
  payload: {
    job_ids?: string[]
    status?: "dismissed" | "superseded"
    reason?: string
    older_than?: string
    error_codes?: string[]
    all_failed?: boolean
  },
): Promise<{ updated: number; job_ids: string[] }> {
  return request<{ updated: number; job_ids: string[] }>(
    "/api/v1/ingest/jobs/dismiss",
    { method: "POST", body: JSON.stringify(payload) },
  )
}

export interface SourceContentResponse {
  content: string
  filename: string
}

export function getSourceContent(id: string): Promise<SourceContentResponse> {
  return request<SourceContentResponse>(
    `/api/v1/ingest/jobs/${encodeURIComponent(id)}/source`,
  )
}

export function getSourceUrl(id: string): string {
  const base = `${BASE}/api/v1/ingest/jobs/${encodeURIComponent(id)}/source`
  if (!activeSpaceId) return base
  const params = new URLSearchParams({ space: activeSpaceId })
  return `${base}?${params.toString()}`
}

export function getCapabilities(): Promise<CapabilitiesResponse> {
  return request<CapabilitiesResponse>("/api/v1/capabilities")
}

export function getFolderOverview(): Promise<RootOverviewData>
export function getFolderOverview(folderPath: string): Promise<FolderOverviewData>
export function getFolderOverview(folderPath?: string): Promise<RootOverviewData | FolderOverviewData> {
  const qs = folderPath ? `?path=${encodeURIComponent(folderPath)}` : ""
  return request<RootOverviewData | FolderOverviewData>(`/api/v1/folders/overview${qs}`)
}

export function createIngestSession(title?: string, mode?: string, agentKind?: AgentKind, acpAgentId?: string): Promise<{ session: IngestSession }> {
  const body: Record<string, string> = { title: title ?? "" }
  if (mode) body.mode = mode
  if (agentKind) body.agent_kind = agentKind
  if (acpAgentId) body.acp_agent_id = acpAgentId
  return request<{ session: IngestSession }>("/api/v1/ingest/sessions", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export function updateSessionMode(id: string, mode: string): Promise<{ session: IngestSession }> {
  return request<{ session: IngestSession }>(
    `/api/v1/ingest/sessions/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ mode }),
    },
  )
}

export function getIngestSession(id: string): Promise<{
  session: IngestSession
  archive_job?: SessionArchiveJobSummary | null
}> {
  return request<{
    session: IngestSession
    archive_job?: SessionArchiveJobSummary | null
  }>(
    `/api/v1/ingest/sessions/${encodeURIComponent(id)}`,
  )
}

export function listIngestSessionMessages(
  sessionId: string,
): Promise<{ messages: IngestSessionMessage[] }> {
  return request<{ messages: IngestSessionMessage[] }>(
    `/api/v1/ingest/sessions/${encodeURIComponent(sessionId)}/messages`,
  )
}

export function appendIngestSessionMessage(
  sessionId: string,
  content: string,
): Promise<{ message: IngestSessionMessage }> {
  return request<{ message: IngestSessionMessage }>(
    `/api/v1/ingest/sessions/${encodeURIComponent(sessionId)}/messages`,
    {
      method: "POST",
      body: JSON.stringify({ content }),
    },
  )
}

export function getSessionMessageEvents(
  sessionId: string,
  messageId: string,
  limit = 200,
): Promise<SessionMessageEventsResponse> {
  return request<SessionMessageEventsResponse>(
    `/api/v1/ingest/sessions/${encodeURIComponent(sessionId)}` +
      `/messages/${encodeURIComponent(messageId)}/events?limit=${limit}`,
  )
}

export type SessionStreamHandler = (
  event: string,
  data: unknown,
) => void

function parseSSEPart(part: string, onEvent: SessionStreamHandler) {
  const lines = part.split("\n")
  let event = "message"
  let data = ""
  for (const line of lines) {
    if (line.startsWith("event:")) event = line.slice(6).trim()
    if (line.startsWith("data:")) data = line.slice(5).trim()
  }
  if (!data) return
  try {
    onEvent(event, JSON.parse(data))
  } catch {
    onEvent(event, data)
  }
}

async function consumeSessionSSE(
  res: Response,
  onEvent: SessionStreamHandler,
): Promise<void> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(body.error || res.statusText)
  }
  const reader = res.body?.getReader()
  if (!reader) throw new Error("no response body")
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const parts = buffer.split("\n\n")
      buffer = parts.pop() ?? ""
      for (const part of parts) {
        parseSSEPart(part, onEvent)
      }
    }
    if (buffer.trim()) {
      parseSSEPart(buffer, onEvent)
    }
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") throw e
    if (typeof DOMException !== "undefined" && e instanceof DOMException && e.name === "AbortError") throw e
    const msg = e instanceof Error ? e.message : String(e)
    if (msg.includes("input stream") || msg.includes("network")) {
      throw new Error(`__i18n:error.connection_interrupted:${msg}`, { cause: e })
    }
    throw e instanceof Error ? e : new Error(msg)
  }
}

export async function streamIngestSessionMessage(
  sessionId: string,
  content: string,
  onEvent: SessionStreamHandler,
  wikiRefs?: WikiRefPayload[],
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetchApi(
    `/api/v1/ingest/sessions/${encodeURIComponent(sessionId)}/messages?stream=1`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({ content, wiki_refs: wikiRefs ?? [] }),
      ...(signal !== undefined ? { signal } : {}),
    },
  )
  await consumeSessionSSE(res, onEvent)
}

export function listIngestSessionReferences(
  sessionId: string,
): Promise<{ references: SessionWikiReference[] }> {
  return request<{ references: SessionWikiReference[] }>(
    `/api/v1/ingest/sessions/${encodeURIComponent(sessionId)}/references`,
  )
}

export async function streamRetryIngestSessionMessage(
  sessionId: string,
  assistantMessageId: string,
  onEvent: SessionStreamHandler,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetchApi(
    `/api/v1/ingest/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(assistantMessageId)}/retry?stream=1`,
    {
      method: "POST",
      headers: { Accept: "text/event-stream" },
      ...(signal !== undefined ? { signal } : {}),
    },
  )
  await consumeSessionSSE(res, onEvent)
}

export function uploadIngestSessionAttachment(
  sessionId: string,
  file: File,
): Promise<{
  attachment_id: string
  path: string
  message: IngestSessionMessage
}> {
  const form = new FormData()
  form.append("file", file)
  return request(`/api/v1/ingest/sessions/${encodeURIComponent(sessionId)}/attachments`, {
    method: "POST",
    body: form,
  })
}

export function patchIngestSessionMessage(
  sessionId: string,
  messageId: string,
  patch: { exclude_from_archive?: boolean },
): Promise<{ message: IngestSessionMessage }> {
  return request<{ message: IngestSessionMessage }>(
    `/api/v1/ingest/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    },
  )
}

export function archiveIngestSession(
  sessionId: string,
  title?: string,
  deepOrganize?: boolean,
): Promise<ArchiveSessionResponse> {
  return request<ArchiveSessionResponse>(
    `/api/v1/ingest/sessions/${encodeURIComponent(sessionId)}/archive`,
    {
      method: "POST",
      body: JSON.stringify({
        title: title ?? "",
        ...(deepOrganize != null ? { deep_organize: deepOrganize } : {}),
      }),
    },
  )
}

export function listProviders(): Promise<Provider[]> {
  return request<Provider[]>("/api/v1/providers")
}

export function getProviderCatalogStatus(): Promise<CatalogStatus> {
  return request<CatalogStatus>("/api/v1/providers/catalog-status")
}

export function syncProviderCatalog(): Promise<CatalogStatus> {
  return request<CatalogStatus>("/api/v1/providers/sync", { method: "POST" })
}

export function listProviderModels(providerId: string): Promise<ModelInfo[]> {
  return request<ModelInfo[]>(
    `/api/v1/providers/${encodeURIComponent(providerId)}/models`,
  )
}

export function updateLastModel(
  instanceId: string,
  model: string,
): Promise<{ status: string }> {
  return request<{ status: string }>("/api/v1/settings/last-model", {
    method: "PUT",
    body: JSON.stringify({ instance_id: instanceId, model }),
  })
}

export function createProviderInstance(payload: {
  name: string
  catalog_id: string
  api_format?: string
  api_key?: string
  base_url?: string
  models?: string[]
}): Promise<{ instance: ProviderInstance }> {
  return request<{ instance: ProviderInstance }>("/api/v1/provider-instances", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function listProviderInstances(): Promise<{ instances: ProviderInstance[] }> {
  return request<{ instances: ProviderInstance[] }>("/api/v1/provider-instances")
}

export function getProviderInstance(
  id: string,
): Promise<{ instance: ProviderInstance }> {
  return request<{ instance: ProviderInstance }>(
    `/api/v1/provider-instances/${encodeURIComponent(id)}`,
  )
}

export function updateProviderInstance(
  id: string,
  payload: {
    name?: string
    catalog_id?: string
    api_format?: string
    api_key?: string
    base_url?: string
    models?: string[]
  },
): Promise<{ instance: ProviderInstance }> {
  return request<{ instance: ProviderInstance }>(
    `/api/v1/provider-instances/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  )
}

export function discoverProviderModels(payload: {
  instance_id?: string
  catalog_id?: string
  api_format?: string
  base_url?: string
  api_key?: string
}): Promise<ProviderModelsDiscoveryResult> {
  return request<ProviderModelsDiscoveryResult>("/api/v1/provider-instances/models", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function testProviderDraft(payload: {
  instance_id?: string
  catalog_id?: string
  api_format?: string
  base_url?: string
  api_key?: string
  model_id?: string
}): Promise<ProviderDraftTestResult> {
  return request<ProviderDraftTestResult>("/api/v1/provider-instances/test", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function deleteProviderInstance(
  id: string,
): Promise<{ status: string }> {
  return request<{ status: string }>(
    `/api/v1/provider-instances/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  )
}

export function checkProviderInstance(
  id: string,
): Promise<ProviderCheckResult> {
  return request<ProviderCheckResult>(
    `/api/v1/provider-instances/${encodeURIComponent(id)}/check`,
    { method: "POST" },
  )
}

export function checkAllProviderInstances(): Promise<{
  instances: Array<{
    instance_id: string
    name: string
    check: ProviderCheckResult
  }>
}> {
  return request("/api/v1/provider-instances/check", { method: "POST" })
}

export function checkMCPStatus(mcpServersJson?: string): Promise<{
  servers: MCPServerCheckResult[]
}> {
  return request("/api/v1/settings/mcp/check", {
    method: "POST",
    body: JSON.stringify(
      mcpServersJson != null ? { mcp_servers_json: mcpServersJson } : {},
    ),
  })
}

export function listIngestSessions(): Promise<{ sessions: SessionListItem[] }> {
  return request<{ sessions: SessionListItem[] }>("/api/v1/ingest/sessions")
}

export function updateIngestSession(
  id: string,
  patch: { instance_id?: string; model?: string; title?: string; agent_kind?: AgentKind; acp_agent_id?: string },
): Promise<{ session: IngestSession }> {
  return request<{ session: IngestSession }>(
    `/api/v1/ingest/sessions/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  )
}

export function listACPAgents(): Promise<{ agents: ACPAgent[]; config_error?: string }> {
  return request<{ agents: ACPAgent[]; config_error?: string }>("/api/v1/acp-agents")
}

export function checkACPAgents(acpAgentsJson?: string): Promise<{ agents: ACPAgentCheckResult[] }> {
  return request<{ agents: ACPAgentCheckResult[] }>("/api/v1/acp-agents/check", {
    method: "POST",
    ...(acpAgentsJson === undefined ? {} : { body: JSON.stringify({ acp_agents_json: acpAgentsJson }) }),
  })
}

export function deleteIngestSession(
  id: string,
): Promise<{ status: string }> {
  return request<{ status: string }>(
    `/api/v1/ingest/sessions/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  )
}

// Revision history API (PostgreSQL-backed change sets)

export function listHistory(params: {
  limit?: number
  offset?: number
  before?: string
  kind?: string
  from?: string
  to?: string
  q?: string
} = {}): Promise<HistoryListResponse> {
  const search = new URLSearchParams()
  search.set("limit", String(params.limit ?? 50))
  search.set("offset", String(params.offset ?? 0))
  if (params.before) search.set("before", params.before)
  if (params.kind) search.set("kind", params.kind)
  if (params.from) search.set("from", params.from)
  if (params.to) search.set("to", params.to)
  if (params.q) search.set("q", params.q)
  return request<HistoryListResponse>(`/api/v1/history?${search.toString()}`)
}

export function getHistory(id: string): Promise<HistoryDetailResponse> {
  return request<HistoryDetailResponse>(
    `/api/v1/history/${encodeURIComponent(id)}`,
  )
}

export function getHistoryDiff(id: string): Promise<{ diff: string }> {
  return request<{ diff: string }>(
    `/api/v1/history/${encodeURIComponent(id)}/diff`,
  )
}

export function rollbackHistory(id: string): Promise<RollbackResponse> {
  return request<RollbackResponse>(
    `/api/v1/history/${encodeURIComponent(id)}/rollback`,
    { method: "POST" },
  )
}

export function rollbackChangeSet(
  changeSetId: string,
): Promise<RollbackResponse> {
  return request<RollbackResponse>("/api/v1/ingest/rollback", {
    method: "POST",
    body: JSON.stringify({ change_set_id: changeSetId }),
  })
}

export function listPageHistory(
  path: string,
  limit = 100,
): Promise<PageHistoryResponse> {
  const params = new URLSearchParams({ path, limit: String(limit) })
  return request<PageHistoryResponse>(
    `/api/v1/pages/history?${params.toString()}`,
  )
}

export function getRevision(id: string): Promise<PageRevision> {
  return request<PageRevision>(`/api/v1/revisions/${encodeURIComponent(id)}`)
}

export function restoreRevision(id: string): Promise<ChangeSet> {
  return request<ChangeSet>(
    `/api/v1/revisions/${encodeURIComponent(id)}/restore`,
    { method: "POST" },
  )
}

export function getWorkspace(): Promise<WorkspaceOverview> {
  return request<WorkspaceOverview>("/api/v1/workspace")
}

export async function listApiKeys(mineOnly = false): Promise<ApiKey[]> {
  const qs = mineOnly ? "?mine=1" : ""
  const res = await request<{ api_keys: ApiKey[] }>(`/api/v1/api-keys${qs}`)
  return res.api_keys
}

export function createApiKey(
  input:
    | string
    | {
        name: string
        default_space_id?: string
        scopes?: ApiKeyScopes
        legacy_wildcard?: boolean
      },
): Promise<CreatedApiKey> {
  const body = typeof input === "string" ? { name: input } : input
  return request<CreatedApiKey>("/api/v1/api-keys", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export function revealApiKey(id: string): Promise<CreatedApiKey> {
  return request<CreatedApiKey>(`/api/v1/api-keys/${encodeURIComponent(id)}/reveal`, {
    method: "POST",
  })
}

export function updateApiKey(
  id: string,
  input: {
    name?: string
    default_space_id?: string
    scopes?: ApiKeyScopes
    legacy_wildcard?: boolean
  },
): Promise<ApiKey> {
  return request<ApiKey>(`/api/v1/api-keys/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  })
}

export function deleteApiKey(id: string): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/api/v1/api-keys/${encodeURIComponent(id)}`, {
    method: "DELETE",
  })
}

export function getArchiveTree(params?: { kind?: string; q?: string }): Promise<ArchiveTreeResponse> {
  const sp = new URLSearchParams()
  if (params?.kind) sp.set("kind", params.kind)
  if (params?.q) sp.set("q", params.q)
  const qs = sp.toString()
  return request(`/api/v1/archives/tree${qs ? `?${qs}` : ""}`)
}

export function searchArchiveFiles(params: {
  q: string
  kind?: string
  folder?: string
  limit?: number
}): Promise<ArchiveSearchResponse> {
  const sp = new URLSearchParams({ q: params.q })
  if (params.kind && params.kind !== "all") sp.set("kind", params.kind)
  if (params.folder) sp.set("folder", params.folder)
  if (params.limit !== undefined) sp.set("limit", String(params.limit))
  return request<ArchiveSearchResponse>(`/api/v1/archives/search?${sp.toString()}`)
}

export function createArchiveFolder(body: {
  path: string
  display_name?: string
  description?: string
  sort_order?: number
  sync_policy?: string
}): Promise<ArchiveFolder> {
  return request("/api/v1/archives/folders", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export function updateArchiveFolder(body: {
  path: string
  display_name?: string
  description?: string
  sort_order?: number
  sync_policy?: string
}): Promise<ArchiveFolder> {
  return request("/api/v1/archives/folders", {
    method: "PATCH",
    body: JSON.stringify(body),
  })
}

export function moveArchiveFolder(from_path: string, to_path: string): Promise<{
  from_path: string
  to_path: string
  moved_folders: number
  moved_files: number
}> {
  return request("/api/v1/archives/folders/move", {
    method: "POST",
    body: JSON.stringify({ from_path, to_path }),
  })
}

export function deleteArchiveFolder(
  path: string,
  mode: FolderDeleteMode,
  target_folder?: string,
): Promise<{ path: string; mode: FolderDeleteMode; deleted_folders: number; moved_files: number; deleted_files: number }> {
  const sp = new URLSearchParams({ path, mode })
  if (target_folder !== undefined) sp.set("target_folder", target_folder)
  return request(`/api/v1/archives/folders?${sp.toString()}`, { method: "DELETE" })
}

export function uploadArchiveFiles(
  files: File[],
  folder_path = "",
  overwrite = false,
): Promise<{ files: ArchiveFile[] }> {
  const form = new FormData()
  form.set("folder_path", folder_path)
  if (overwrite) form.set("overwrite", "true")
  for (const file of files) form.append("files", file)
  return request("/api/v1/archives/files", { method: "POST", body: form })
}

export function getArchiveFile(id: string): Promise<ArchiveFileDetail> {
  return request(`/api/v1/archives/files/${encodeURIComponent(id)}`)
}

export function archiveFileRawUrl(id: string, download = false): string {
  const base = `${BASE}/api/v1/archives/files/${encodeURIComponent(id)}/raw`
  const params = new URLSearchParams()
  if (download) params.set("download", "1")
  if (activeSpaceId) params.set("space", activeSpaceId)
  const qs = params.toString()
  return qs ? `${base}?${qs}` : base
}

export async function getArchiveFileText(id: string): Promise<string> {
  const res = await fetch(archiveFileRawUrl(id), { credentials: "include" })
  if (!res.ok) {
    if (res.status === 401) {
      unauthorizedHandler?.()
    }
    throw new Error(res.statusText)
  }
  return res.text()
}

export function updateArchiveFileLocation(
  id: string,
  body: {
    folder_path?: string
    filename?: string
    title?: string
    source_ref?: string
    tags?: string[]
    metadata?: Record<string, unknown>
    sync_policy?: string
  },
): Promise<ArchiveFile> {
  return request(`/api/v1/archives/files/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  })
}

export function updateArchiveFileContent(
  id: string,
  content: string,
): Promise<{ file: ArchiveFile; promoted: boolean; previous_backend: string }> {
  return request(`/api/v1/archives/files/${encodeURIComponent(id)}/content`, {
    method: "PUT",
    body: JSON.stringify({ content }),
  })
}

export function deleteArchiveFile(id: string): Promise<{
  deleted: boolean
  id: string
  mode?: string
  linked_documents?: number
  job_id?: string
  mirror_review_required?: boolean
  linked_mirror_items?: Array<{ item_id: string; category: string; slug: string; title: string; relation: string }>
}> {
  return request(`/api/v1/archives/files/${encodeURIComponent(id)}`, { method: "DELETE" })
}

export function triggerArchiveIngest(
  id: string,
  sourceRef?: string,
): Promise<{ job: IngestJob; archive_file: ArchiveFile }> {
  return request(`/api/v1/archives/files/${encodeURIComponent(id)}/ingest`, {
    method: "POST",
    body: JSON.stringify(sourceRef ? { source_ref: sourceRef } : {}),
  })
}

export function bulkMoveArchiveFiles(payload: {
  items: Array<{ id?: string; path?: string; folder_path?: string; filename?: string }>
  dry_run?: boolean
}): Promise<BulkArchiveMoveResponse> {
  return request("/api/v1/archives/files/bulk-move", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function bulkDeleteArchiveFiles(payload: {
  ids?: string[]
  paths?: string[]
  sync?: string
}): Promise<BulkArchiveDeleteResponse> {
  return request("/api/v1/archives/files/bulk-delete", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function bulkIngestArchiveFiles(payload: {
  ids?: string[]
  paths?: string[]
  source_ref_prefix?: string
}): Promise<BulkArchiveIngestResponse> {
  return request("/api/v1/archives/files/bulk-ingest", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function reconcileArchivesPlan(payload?: {
  dry_run?: boolean
  source_prefixes?: string[]
}): Promise<ArchiveReconcilePlanResponse> {
  return request("/api/v1/archives/reconcile-plan", {
    method: "POST",
    body: JSON.stringify(payload ?? { dry_run: true }),
  })
}

export function getLintReport(opts?: { refresh?: boolean }): Promise<LintReport> {
  return request<LintReport>(opts?.refresh ? "/api/v1/lint?refresh=1" : "/api/v1/lint")
}

export function getLintHistory(limit = 10): Promise<LintHistoryResponse> {
  return request<LintHistoryResponse>(`/api/v1/lint/history?limit=${encodeURIComponent(String(limit))}`)
}

export function getLintSummary(): Promise<LintFederatedSummaryResponse> {
  return request<LintFederatedSummaryResponse>("/api/v1/lint/summary")
}

export function runLintFix(payload?: {
  dry_run?: boolean
  rules?: LintFixRule[]
  document_ids?: string[]
}): Promise<LintFixResponse> {
  return request<LintFixResponse>("/api/v1/lint/fix", {
    method: "POST",
    body: JSON.stringify(payload ?? { dry_run: true }),
  })
}

export function checkArchiveStorage(body?: Record<string, unknown>): Promise<ArchiveStorageCheckResult> {
  return request("/api/v1/settings/storage/check", {
    method: "POST",
    body: JSON.stringify(body ?? {}),
  })
}

export function testHelaNotification(body?: Record<string, unknown>): Promise<HelaNotifyTestResult> {
  return request("/api/v1/settings/notify/hela/test", {
    method: "POST",
    body: JSON.stringify(body ?? {}),
  })
}

export function listHarnessDescriptors(): Promise<{ descriptors: HarnessDescriptor[] }> {
  return request("/api/v1/harness/descriptors")
}

export function checkHarness(body: {
  kind: AgentKind
  harnix_settings?: HarnixSettings
  instance_id?: string
  model?: string
  acp_agent_id?: string
}): Promise<HarnessHealthCheckResult> {
  return request("/api/v1/harness/check", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

function buildApiStatsSearch(query?: ApiStatsQuery, extra?: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams()
  if (query?.range) q.set("range", query.range)
  if (query?.from) q.set("from", query.from)
  if (query?.to) q.set("to", query.to)
  if (query?.method) q.set("method", query.method)
  if (query?.route) q.set("route", query.route)
  if (query?.status_class) q.set("status_class", query.status_class)
  if (query?.auth_type) q.set("auth_type", query.auth_type)
  if (query?.api_key_id) q.set("api_key_id", query.api_key_id)
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== "") q.set(k, String(v))
    }
  }
  const s = q.toString()
  return s ? `?${s}` : ""
}

export function getApiStatsOverview(query?: ApiStatsQuery): Promise<ApiStatsOverviewResponse> {
  return request(`/api/v1/api-stats/overview${buildApiStatsSearch(query)}`)
}

export function getApiStatsRoutes(
  query?: ApiStatsQuery,
  options?: { sort?: ApiStatsRouteSort; limit?: number },
): Promise<ApiStatsRoutesResponse> {
  return request(
    `/api/v1/api-stats/routes${buildApiStatsSearch(query, { sort: options?.sort, limit: options?.limit })}`,
  )
}

export function getApiStatsErrors(query?: ApiStatsQuery, limit?: number): Promise<ApiStatsErrorsResponse> {
  return request(`/api/v1/api-stats/errors${buildApiStatsSearch(query, { limit })}`)
}

export function getApiStatsApiKeys(query?: ApiStatsQuery): Promise<ApiStatsApiKeysResponse> {
  return request(`/api/v1/api-stats/api-keys${buildApiStatsSearch(query)}`)
}

export function getApiStatsApiKeyDetail(
  keyId: string,
  query?: ApiStatsQuery,
): Promise<ApiStatsApiKeyDetailResponse> {
  return request(`/api/v1/api-stats/api-keys/${encodeURIComponent(keyId)}${buildApiStatsSearch(query)}`)
}

export function getDashboard(params?: {
  limit?: number
  days?: number
  spaceId?: string
  scope?: "space" | "all"
}): Promise<DashboardResponse> {
  const q = new URLSearchParams()
  if (params?.limit !== undefined) q.set("limit", String(params.limit))
  if (params?.days !== undefined) q.set("days", String(params.days))
  if (params?.scope === "all") q.set("scope", "all")
  const qs = q.toString()
  return request<DashboardResponse>(
    `/api/v1/dashboard${qs ? `?${qs}` : ""}`,
    params?.spaceId ? { headers: { "X-LLMWiki-Space": params.spaceId } } : undefined,
  )
}

export function getAuthMe(): Promise<AuthMeResponse> {
  return request<AuthMeResponse>("/api/v1/auth/me")
}

export function loginWithCredential(credential: string): Promise<AuthMeResponse> {
  return request<AuthMeResponse>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ credential }),
  })
}

export function loginWithPassword(username: string, password: string): Promise<AuthMeResponse> {
  return request<AuthMeResponse>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  })
}

export function setupInitialAdmin(payload: {
  username: string
  password: string
  display_name?: string
  email?: string
  api_token?: string
}): Promise<AuthMeResponse> {
  return request<AuthMeResponse>("/api/v1/auth/setup", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function registerAccount(payload: {
  username: string
  password: string
  display_name?: string
  email?: string
}): Promise<AuthMeResponse> {
  return request<AuthMeResponse>("/api/v1/auth/register", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function changeMyPassword(payload: {
  current_password?: string
  new_password?: string
  display_name?: string
}): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>("/api/v1/auth/change-password", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export async function listMyIdentities(): Promise<UserIdentityItem[]> {
  const res = await request<{ identities: UserIdentityItem[] }>("/api/v1/auth/identities")
  return res.identities
}

export function deleteMyIdentity(id: string): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/api/v1/auth/identities/${encodeURIComponent(id)}`, {
    method: "DELETE",
  })
}

export async function listUsers(): Promise<UserAdminItem[]> {
  const res = await request<{ users: UserAdminItem[] }>("/api/v1/users")
  return res.users
}

export function createUser(payload: {
  username: string
  display_name?: string
  email?: string
  password?: string
  role?: UserRole
  status?: UserStatus
  allow_promote?: boolean
  create_personal_space?: boolean
  space_roles?: Record<string, SpaceRole>
}): Promise<{ user: UserAdminItem }> {
  return request<{ user: UserAdminItem }>("/api/v1/users", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function updateUser(
  id: string,
  patch: Partial<{
    display_name: string
    email: string
    role: UserRole
    status: UserStatus
    allow_promote: boolean
    password: string
    default_space_id: string
  }>,
): Promise<{ user: UserAdminItem }> {
  return request<{ user: UserAdminItem }>(`/api/v1/users/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function deleteUser(id: string): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/api/v1/users/${encodeURIComponent(id)}`, {
    method: "DELETE",
  })
}

export async function listSpaceMembers(spaceId: string): Promise<{
  space_id: string
  owner_user_id: string | null
  members: SpaceMemberItem[]
}> {
  return request(`/api/v1/spaces/${encodeURIComponent(spaceId)}/members`)
}

export function upsertSpaceMember(
  spaceId: string,
  userId: string,
  role: SpaceRole,
): Promise<{ member: SpaceMemberItem }> {
  return request(`/api/v1/spaces/${encodeURIComponent(spaceId)}/members/${encodeURIComponent(userId)}`, {
    method: "PUT",
    body: JSON.stringify({ role }),
  })
}

export function deleteSpaceMember(spaceId: string, userId: string): Promise<{ deleted: boolean }> {
  return request(`/api/v1/spaces/${encodeURIComponent(spaceId)}/members/${encodeURIComponent(userId)}`, {
    method: "DELETE",
  })
}

export async function listOAuthProviders(): Promise<OAuthProviderAdminItem[]> {
  const res = await request<{ providers: OAuthProviderAdminItem[] }>("/api/v1/oauth/providers")
  return res.providers
}

export function saveOAuthProvider(
  payload: {
    id: string
    name: string
    preset: OAuthProviderPreset
    enabled: boolean
    client_id: string
    client_secret?: string
    issuer_url?: string
    authorize_url?: string
    token_url?: string
    userinfo_url?: string
    jwks_url?: string
    scopes?: string
    allowed_origins?: string[]
    trusted_client_ids?: string[]
    auto_create_user?: boolean
    admin_subjects?: string[]
    admin_usernames?: string[]
    sort_order?: number
  },
  existingId?: string,
): Promise<{ provider: OAuthProviderAdminItem }> {
  if (existingId) {
    return request<{ provider: OAuthProviderAdminItem }>(
      `/api/v1/oauth/providers/${encodeURIComponent(existingId)}`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      },
    )
  }
  return request<{ provider: OAuthProviderAdminItem }>("/api/v1/oauth/providers", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function deleteOAuthProvider(id: string): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/api/v1/oauth/providers/${encodeURIComponent(id)}`, {
    method: "DELETE",
  })
}

export function logoutSession(): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>("/api/v1/auth/logout", {
    method: "POST",
  })
}

export async function listSpaces(includeArchived = false): Promise<SpaceRecord[]> {
  const qs = includeArchived ? "?include_archived=true" : ""
  const res = await request<{ spaces: SpaceRecord[] }>(`/api/v1/spaces${qs}`)
  return res.spaces
}

export function getSpaceRules(spaceId: string): Promise<SpaceRulesView> {
  return request<SpaceRulesView>(`/api/v1/spaces/${encodeURIComponent(spaceId)}/rules`)
}

export function updateSpaceRules(
  spaceId: string,
  payload: {
    purpose?: string
    rules?: string
    rules_supplement?: string
  },
): Promise<SpaceRulesView> {
  return request<SpaceRulesView>(`/api/v1/spaces/${encodeURIComponent(spaceId)}/rules`, {
    method: "PUT",
    body: JSON.stringify(payload),
  })
}

export function createSpace(payload: {
  id: string
  name: string
  description?: string
  kind?: "private" | "shared"
  visibility?: "private" | "public_readonly"
  notify_policy?: "full" | "redacted" | "mute"
  purpose?: string
  rules?: string
  rules_supplement?: string
  structure_policy_mode?: string
  open_auto_folder_domains?: string[] | null
  ingest_review_mode?: string
  archive_default_sync_policy?: string
  doc_language?: string
  mirror_enabled?: boolean
}): Promise<SpaceSummary> {
  return request<SpaceSummary>("/api/v1/spaces", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function updateSpace(
  id: string,
  patch: Partial<{
    name: string
    description: string
    visibility: "private" | "public_readonly"
    notify_policy: "full" | "redacted" | "mute"
    purpose: string
    rules: string
    rules_supplement: string
    structure_policy_mode: string
    open_auto_folder_domains: string[] | null
    ingest_review_mode: string
    archive_default_sync_policy: string
    doc_language: string
    mirror_enabled: boolean
    redaction_terms: string[]
    storage_config: { local_dir?: string; s3_prefix?: string }
  }>,
): Promise<SpaceRecord> {
  return request<SpaceRecord>(`/api/v1/spaces/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function deleteSpace(id: string): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/api/v1/spaces/${encodeURIComponent(id)}`, {
    method: "DELETE",
  })
}

export function setSpaceMounts(
  spaceId: string,
  targetSpaceIds: string[],
): Promise<{ space_id: string; mounts: Array<{ space_id: string; target_space_id: string; mode: string }> }> {
  return request(`/api/v1/spaces/${encodeURIComponent(spaceId)}/mounts`, {
    method: "PUT",
    body: JSON.stringify({ target_space_ids: targetSpaceIds }),
  })
}

export function promoteDocument(
  docId: string,
  payload: {
    target_space_id: string
    target_path?: string | undefined
    mode: "preview"
    use_llm_sanitize?: boolean | undefined
  },
): Promise<PromotePreviewResponse>
export function promoteDocument(
  docId: string,
  payload: {
    target_space_id: string
    target_path?: string | undefined
    mode: "apply"
    title?: string | undefined
    content_override?: string | undefined
  },
): Promise<PromoteApplyResponse>
export function promoteDocument(
  docId: string,
  payload: Record<string, unknown>,
): Promise<PromotePreviewResponse | PromoteApplyResponse> {
  return request(`/api/v1/documents/${encodeURIComponent(docId)}/promote`, {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function previewAutoCluster(payload: {
  folder: string
  min_cluster_size?: number
  mode?: "auto" | "llm" | "deterministic"
}): Promise<AutoClusterPlanResponse> {
  return request<AutoClusterPlanResponse>("/api/v1/organize/auto-cluster", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function applyAutoCluster(payload: {
  folder: string
  clusters: Array<{ path: string; display_name: string; description: string; sort_order: number }>
  batch_ops: Array<{ op: "move"; id: string; target_folder: string; filename?: string }>
  dry_run?: boolean
  summary?: string
}): Promise<AutoClusterApplyResponse> {
  return request<AutoClusterApplyResponse>("/api/v1/organize/auto-cluster/apply", {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

// ---------------------------------------------------------------------------
// Mirror (System Digital Twin) API
// ---------------------------------------------------------------------------

export function getMirrorOverview(): Promise<MirrorOverviewResponse> {
  return request<MirrorOverviewResponse>("/api/v1/mirror/overview")
}

export function getMirrorTree(): Promise<MirrorTreeResponse> {
  return request<MirrorTreeResponse>("/api/v1/mirror/tree")
}

export function searchMirrorItems(params: {
  q: string
  mode?: "hybrid" | "keyword" | "semantic"
  category?: MirrorCategory
  status?: MirrorItemStatus
  folder?: string
  tag?: string
  limit?: number
}): Promise<{ query: string; results: MirrorSearchHit[]; total: number; effective_mode?: string; degraded_reason?: string }> {
  const sp = new URLSearchParams()
  if (params.q) sp.set("q", params.q)
  if (params.mode) sp.set("mode", params.mode)
  if (params.category) sp.set("category", params.category)
  if (params.status) sp.set("status", params.status)
  if (params.folder) sp.set("folder", params.folder)
  if (params.tag) sp.set("tag", params.tag)
  if (params.limit !== undefined) sp.set("limit", String(params.limit))
  return request(`/api/v1/mirror/search?${sp.toString()}`)
}

export function createMirrorFolder(body: {
  category: MirrorCategory
  path: string
  display_name?: string
  description?: string
  exist_ok?: boolean
}): Promise<MirrorFolder> {
  return request("/api/v1/mirror/folders", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export function updateMirrorFolder(body: {
  category: MirrorCategory
  path: string
  display_name?: string
  description?: string
  sort_order?: number
}): Promise<MirrorFolder> {
  return request("/api/v1/mirror/folders", {
    method: "PATCH",
    body: JSON.stringify(body),
  })
}

export function moveMirrorFolder(body: {
  category: MirrorCategory
  from: string
  to: string
  on_conflict?: "error" | "merge"
}): Promise<{ category: MirrorCategory; from: string; to: string; folders_moved: number; items_moved: number }> {
  return request("/api/v1/mirror/folders/move", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export function deleteMirrorFolder(
  category: MirrorCategory,
  path: string,
  mode: FolderDeleteMode = "empty",
): Promise<{ category: MirrorCategory; path: string; folders_deleted: number; items_affected: number }> {
  const sp = new URLSearchParams({ category, path, mode })
  return request(`/api/v1/mirror/folders?${sp.toString()}`, { method: "DELETE" })
}

export function getMirrorItem(id: string, resolve = true, depth?: number): Promise<MirrorItemResolved> {
  const sp = new URLSearchParams()
  if (resolve) sp.set("resolve", "1")
  if (depth !== undefined) sp.set("depth", String(depth))
  const qs = sp.toString() ? `?${sp.toString()}` : ""
  return request<MirrorItemResolved>(`/api/v1/mirror/items/${encodeURIComponent(id)}${qs}`)
}

export function createMirrorItem(body: {
  category: MirrorCategory
  folder_path?: string
  slug: string
  title: string
  subtitle?: string
  plain?: string
  aliases?: string[]
  source_ref?: string
  status?: MirrorItemStatus
  verified_at?: string
  tags?: string[]
  parent_flow_id?: string | null
  payload?: Record<string, unknown>
  markdown_body?: string
}): Promise<MirrorItem> {
  return request("/api/v1/mirror/items", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export function updateMirrorItem(
  id: string,
  patch: Partial<{
    folder_path: string
    slug: string
    title: string
    subtitle: string
    plain: string
    aliases: string[]
    source_ref: string
    status: MirrorItemStatus
    verified_at: string
    tags: string[]
    parent_flow_id: string | null
    payload: Record<string, unknown>
    markdown_body: string
    expected_version: number
  }>,
): Promise<MirrorItem> {
  return request(`/api/v1/mirror/items/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export function deleteMirrorItem(id: string): Promise<{ deleted: boolean; id: string }> {
  return request(`/api/v1/mirror/items/${encodeURIComponent(id)}`, { method: "DELETE" })
}

export function listMirrorReferences(
  id: string,
): Promise<{ outgoing: MirrorLinkView[]; incoming: MirrorLinkView[] }> {
  return request(`/api/v1/mirror/items/${encodeURIComponent(id)}/references`)
}

export function createMirrorLink(
  sourceItemId: string,
  body: {
    target_type: MirrorLinkTargetType
    target_id: string
    relation?: string
    meta?: Record<string, unknown>
  },
): Promise<{ id: string }> {
  return request(`/api/v1/mirror/items/${encodeURIComponent(sourceItemId)}/links`, {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export function deleteMirrorLink(sourceItemId: string, linkId: string): Promise<{ deleted: boolean; id: string }> {
  return request(
    `/api/v1/mirror/items/${encodeURIComponent(sourceItemId)}/links/${encodeURIComponent(linkId)}`,
    { method: "DELETE" },
  )
}

export function layoutMirrorFlowSpec(
  spec: unknown,
  options?: { category?: "architecture" | "flows"; force?: boolean },
): Promise<FlowLayoutResponse> {
  return request("/api/v1/mirror/flows/layout", {
    method: "POST",
    body: JSON.stringify({
      spec,
      ...(options?.category ? { category: options.category } : {}),
      ...(options?.force !== undefined ? { force: options.force } : {}),
    }),
  })
}

export function validateMirrorFlowSpec(
  spec: unknown,
  options?: { category?: "architecture" | "flows"; markdownBody?: string; autoLayout?: boolean },
): Promise<FlowValidationResponse> {
  return request("/api/v1/mirror/flows/validate", {
    method: "POST",
    body: JSON.stringify({
      spec,
      ...(options?.category ? { category: options.category } : {}),
      ...(options?.markdownBody !== undefined ? { markdown_body: options.markdownBody } : {}),
      ...(options?.autoLayout !== undefined ? { auto_layout: options.autoLayout } : {}),
    }),
  })
}

export function importMirrorFlowSpec(body: {
  spec: unknown
  target_category?: "flows" | "architecture"
  slug?: string
  title?: string
  subtitle?: string
  folder_path?: string
  asset_folder_path?: string
  asset_folders?: Record<string, string>
  parent_flow_id?: string | null
  status?: MirrorItemStatus
  verified_at?: string
  tags?: string[]
  extract_assets?: boolean
  conflict_strategy?: "reuse" | "update" | "skip"
  dry_run?: boolean
}): Promise<FlowImportResponse> {
  return request("/api/v1/mirror/flows/import-spec", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

export function layoutMirrorCanvas(
  payload: unknown,
  options?: { force?: boolean; selfId?: string; selfSlug?: string },
): Promise<CanvasLayoutResponse> {
  return request("/api/v1/mirror/canvas/layout", {
    method: "POST",
    body: JSON.stringify({
      payload,
      ...(options?.force !== undefined ? { force: options.force } : {}),
      ...(options?.selfId ? { self_id: options.selfId } : {}),
      ...(options?.selfSlug ? { self_slug: options.selfSlug } : {}),
    }),
  })
}

export function importMirrorCanvas(body: {
  modules: Array<{
    slug?: string
    title: string
    subtitle?: string
    plain?: string
    folder_path?: string
    status?: MirrorItemStatus
    verified_at?: string
    tags?: string[]
    markdown_body?: string
    payload: Record<string, unknown>
  }>
  folder_path?: string
  status?: MirrorItemStatus
  verified_at?: string
  tags?: string[]
  conflict_strategy?: "update" | "reuse" | "skip"
  dry_run?: boolean
  auto_layout?: boolean
  force_layout?: boolean
}): Promise<CanvasImportResponse> {
  return request("/api/v1/mirror/canvas/import", {
    method: "POST",
    body: JSON.stringify(body),
  })
}
