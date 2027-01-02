export type ArchiveFilter = "exclude" | "include" | "only"

export interface Document {
  id: string
  user_id: string
  filename: string
  title: string
  path: string
  relative_path: string
  source_kind: string
  page_type?: string
  confidence?: string
  page_status?: string
  experience_kind?: string
  last_verified?: string
  review_after?: string
  archived_at?: string
  archive_reason?: string
  superseded_by?: string
  aliases?: string[]
  symptoms?: string[]
  file_type: string
  file_size: number
  document_number: number
  status: string
  page_count: number
  content: string
  tags: string[] | null
  date: string
  metadata: string
  error_message: string
  version: number
  parser: string
  content_hash: string
  stale_since: string
  highlights: string
  created_at: string
  updated_at: string
  reference_entries?: ReferenceEntry[]
  wikilinks?: Wikilink[]
  archive_sources?: ArchiveSourceSummary[]
  mirror_links?: ReverseMirrorLinkSummary[]
}

export interface DocumentListItem {
  id: string
  filename: string
  title: string
  path: string
  relative_path?: string
  source_kind?: string
  page_type?: string
  confidence?: string
  page_status?: string
  experience_kind?: string
  last_verified?: string
  review_after?: string
  archived_at?: string
  archive_reason?: string
  superseded_by?: string
  aliases?: string[]
  symptoms?: string[]
  file_type: string
  page_count: number
  created_at?: string
  updated_at: string
}

export interface WikiFolder {
  path: string
  display_name: string
  description: string
  sort_order: number
  created_at: string
  updated_at: string
  direct_count: number
  total_count: number
}

export interface WikiTreeResponse {
  folders: WikiFolder[]
  documents: DocumentListItem[]
}

export type FolderDeleteMode = "empty" | "move_to_parent" | "cascade"

export interface MoveDocumentResponse {
  document: Document
  old_relative_path: string
  change_set_id: string
  updated_link_count: number
}

export interface MoveFolderResponse {
  from_path: string
  to_path: string
  moved_folders: number
  moved_documents: number
  moved_doc_paths: string[]
  change_set_id: string
  updated_link_paths: string[]
}

export interface DeleteFolderResponse {
  path: string
  mode: FolderDeleteMode
  deleted_folders: number
  moved_documents: number
  deleted_documents: number
  change_set_id: string
}

/** Structured reference entry from document_reference_entries (trailing
 * 相关/来源 sections extracted server-side). */
export interface ReferenceEntry {
  kind: "related" | "source"
  raw_text: string
  target_document_id: string
  annotation: string
  target_title: string
}

/** Server-resolved inline [[..]] map returned with document payloads. */
export interface Wikilink {
  text: string
  doc_id: string
  title: string
}

/** Public read-only document payload from /api/public/wiki/documents/{id} */
export interface PublicWikiDocument {
  id: string
  filename: string
  title: string
  path: string
  file_type: string
  page_count: number
  updated_at: string
  content: string
  tags: string[]
  reference_entries?: ReferenceEntry[]
  wikilinks?: Wikilink[]
  archive_sources?: ArchiveSourceSummary[]
  mirror_links?: ReverseMirrorLinkSummary[]
}

export interface OverviewPageItem {
  id: string
  relative_path: string
  filename: string
  title: string
  description: string
  page_type: string
  confidence: string
  status: string
  updated_at: string
}

export interface OverviewTypeGroup {
  type: string
  label: string
  pages: OverviewPageItem[]
}

export interface OverviewFolderSummary {
  path: string
  display_name: string
  description: string
  sort_order: number
  direct_count: number
  total_count: number
}

export interface OverviewDomainItem extends OverviewFolderSummary {
  children: OverviewFolderSummary[]
}

export interface RootOverviewData {
  kind: "root"
  doc_language: "zh" | "en"
  total_pages: number
  total_folders: number
  page_types?: Record<string, number>
  domains: OverviewDomainItem[]
  recent_pages: OverviewPageItem[]
}

export interface FolderOverviewData {
  kind: "folder"
  doc_language: "zh" | "en"
  folder: OverviewFolderSummary
  ancestors: Array<{ path: string; display_name: string }>
  child_folders: OverviewFolderSummary[]
  groups: OverviewTypeGroup[]
  direct_count: number
  total_count: number
}

export type SearchScope = "all" | "wiki" | "archives" | "mirror"
export type SearchMatchMode = "fuzzy" | "all_terms" | "phrase" | "regex"
export type SearchSortMode = "relevance" | "updated_desc" | "updated_asc"

export interface SearchChunk {
  document_id: string
  space_id?: string
  space_name?: string
  content: string
  snippet?: string
  page: number
  header_breadcrumb: string
  chunk_index: number
  filename: string
  title: string
  path: string
  relative_path?: string
  file_type: string
  page_type?: string
  confidence?: string
  page_status?: string
  tags?: string[]
  aliases?: string[]
  updated_at?: string
  archived_at?: string
  score: number
  match_type?: "keyword" | "semantic" | "hybrid"
}

export type SearchMode = "keyword" | "semantic" | "hybrid"
export type SearchViewMode = "full" | "unified"

export interface UnifiedSearchResult {
  domain: "wiki" | "archives" | "mirror"
  id: string
  title: string
  path: string
  space_id: string
  space_name?: string
  snippet: string
  score: number
  domain_score: number
  match_type: string
  updated_at?: string
  item: SearchChunk | ArchiveSearchHit | MirrorSearchHit
}

export interface SearchResponse {
  query: string
  scope?: SearchScope
  view?: SearchViewMode
  space_id?: string
  searched_spaces?: string[]
  mode?: SearchMode
  effective_mode?: string
  degraded_reason?: string
  results?: SearchChunk[]
  archive_results?: ArchiveSearchHit[]
  mirror_results?: MirrorSearchHit[]
  unified_results?: UnifiedSearchResult[]
  total?: number
  archive_total?: number
  mirror_total?: number
  unified_total?: number
  limit?: number
  offset?: number
  has_more?: boolean
  unified_has_more?: boolean
  total_is_lower_bound?: boolean
  candidate_truncated?: boolean
}

export type TextEdit =
  | { op: "replace"; old_text: string; new_text: string; replace_all?: boolean }
  | { op: "replace_lines"; start_line: number; end_line: number; new_text: string }
  | { op: "append"; text: string }
  | { op: "prepend"; text: string }
  | { op: "insert_after"; anchor: string; text: string }
  | { op: "append_section"; heading: string; text: string; create_if_missing?: boolean }
  | { op: "replace_section"; heading: string; text: string; create_if_missing?: boolean }

export type ProviderApiFormat = "openai" | "anthropic" | "ollama"

export interface Provider {
  id: string
  name: string
  api_base: string
  api_format: string
  env_key: string
  doc_url: string
  npm?: string
}

export interface ProviderInstance {
  id: string
  name: string
  catalog_id: string
  api_format: string
  api_key_masked: string
  base_url: string
  models: string[]
  created_at: string
  updated_at: string
}

export interface CatalogStatus {
  availability: "available" | "fallback" | "empty"
  provider_count: number
  model_count: number
  synced_at: string
  last_error: string
}

export interface ProviderModelsDiscoveryResult {
  models: string[]
  fetched_at: string
}

export interface ProviderDraftTestResult {
  status: "ok" | "unauthorized" | "error"
  message: string
}

export interface ModelInfo {
  provider_id: string
  model_id: string
  name: string
  family: string
  context_limit: number
  output_limit: number
  cost_input: number
  cost_output: number
  reasoning: boolean
  tool_call: boolean
  attachment: boolean
}

export type AgentKind = "native" | "pi" | "acp"

export type HarnessPermissionMode = "allow_all" | "readonly" | "deny_all"

export interface NativeHarnessSettings {
  providerInstanceId?: string
  model?: string
  temperature?: number
  maxTokens?: number
  maxTurns: number
  maxToolCalls: number
  maxToolCallsPerTurn: number
  timeoutMs: number
  includeUsage: boolean
  permissionMode: HarnessPermissionMode
}

export interface PiHarnessSettings {
  providerInstanceId?: string
  model?: string
  reasoning: boolean
  contextWindow: number
  maxTokens: number
  maxTurns: number
  maxToolCalls: number
  maxToolCallsPerTurn: number
  timeoutMs: number
  permissionMode: HarnessPermissionMode
}

export interface AcpAgentPermissionSettings {
  mode: "auto"
  allowRead: boolean
  allowSearch: boolean
  allowFetch: boolean
  allowWrite: boolean
  allowExecute: boolean
}

export interface AcpAgentEntry {
  id: string
  name: string
  enabled: boolean
  command: string
  args: string[]
  envPassthrough: string[]
  cwdPolicy: "workspace" | "session"
  initTimeoutMs: number
  promptTimeoutMs: number
  idleTimeoutMs: number
  permission: AcpAgentPermissionSettings
}

export interface AcpHarnessSettings {
  defaultAgentId: string
  maxConcurrentSessions: number
  defaults: {
    readonlyOnly: boolean
    onUnavailable: "error"
  }
  agents: Record<string, AcpAgentEntry>
}

export interface HarnixSettings {
  version: 1
  defaultKind: AgentKind
  native: NativeHarnessSettings
  pi: PiHarnessSettings
  acp: AcpHarnessSettings
}

export interface HarnessConfigFieldSpec {
  key: string
  label: string
  description: string
  type: "boolean" | "number" | "string" | "select" | "acp_agents"
  defaultValue?: unknown
  min?: number
  max?: number
  step?: number
  options?: Array<{ value: string; label: string }>
}

export interface HarnessDescriptor {
  id: AgentKind
  name: string
  summary: string
  requiresProvider: boolean
  capabilities: string[]
  fields: HarnessConfigFieldSpec[]
}

export interface HarnessHealthCheckDetail {
  id: string
  name: string
  status: "ok" | "error" | "disabled"
  code?: string
  message: string
  agentName?: string
  agentVersion?: string
  protocolVersion?: number
}

export interface HarnessHealthCheckResult {
  kind: AgentKind
  ok: boolean
  status: "ok" | "error" | "disabled"
  message: string
  details?: HarnessHealthCheckDetail[]
}

export interface ACPAgentEnvVar {
  name: string
  present: boolean
}

export interface ACPAgent {
  id: string
  name: string
  enabled: boolean
  command: string
  args: string[]
  cwd_policy: string
  permission: {
    mode: string
    allow_read: boolean
    allow_search: boolean
    allow_fetch: boolean
    allow_write: boolean
    allow_execute: boolean
  }
  env_passthrough: ACPAgentEnvVar[]
  available: boolean
  unavailable_reason?: string
}

export interface ACPAgentCheckResult {
  id: string
  name: string
  enabled: boolean
  status: "ok" | "error" | "disabled"
  code?: string
  message?: string
  agent_name?: string
  agent_version?: string
  protocol_version?: number
}

export interface SessionListItem {
  id: string
  title: string
  status: "active" | "archived"
  llm_instance_id: string
  llm_model: string
  mode?: string
  agent_kind?: AgentKind
  acp_agent_id?: string
  created_at: string
  updated_at: string
}

export interface Settings {
  last_instance_id: string
  last_model: string
  job_instance_id: string
  job_model: string
  // Stored as strings ("true"/"false", "1".."32"); the API keeps the historical text form.
  job_parallel_enabled?: boolean | string
  job_max_concurrent?: number | string
  max_tokens: number
  api_key: string
  temperature: number
  chunk_size: number
  chunk_overlap: number
  activity_logs_max_count?: number
  ingest_job_events_max_count?: number
  session_message_events_max_count?: number
  mcp_servers_json?: string
  ui_language: string
  doc_language: string
  space_doc_language?: "" | "zh" | "en"
  effective_doc_language?: "zh" | "en"
  global_rules?: string
  rules_supplement?: string
  structure_policy_mode?: "legacy" | "report" | "enforce"
  space_structure_policy_mode?: "" | "legacy" | "report" | "enforce"
  effective_structure_policy_mode?: "legacy" | "report" | "enforce"
  open_auto_folder_domains?: string[] | null
  open_auto_folder_domains_own?: string[] | null
  space_ingest_review_mode?: "" | "skip" | "auto"
  effective_ingest_review_mode?: "skip" | "auto"
  archive_default_sync_policy?: ArchiveDefaultSyncPolicy
  space_archive_default_sync_policy?: "" | ArchiveDefaultSyncPolicy
  effective_archive_default_sync_policy?: ArchiveDefaultSyncPolicy
  archive_sync_debounce_seconds?: string | number
  auto_cluster_mode?: "off" | "auto"
  auto_cluster_min_size?: string | number
  auto_cluster_overcrowded_threshold?: string | number
  auto_cluster_debounce_seconds?: string | number
  ingest_review_mode?: "skip" | "auto"
  auto_review_instance_id?: string
  auto_review_model?: string
  session_tool_loop_max_rounds_ingest?: number
  session_tool_loop_max_rounds_qa?: number
  session_tool_loop_max_rounds_organize?: number
  session_tool_loop_max_calls_per_round?: number
  embedding_instance_id?: string
  embedding_model?: string
  embedding_dim?: string | number
  embedding_auto_enabled?: boolean | string
  embedding_configured?: boolean
  harnix_settings?: HarnixSettings
  acp_agents_json?: string
  default_agent_kind?: AgentKind
  default_acp_agent_id?: string
  acp_max_concurrent_agents?: string | number
  // Write-only: the server never returns the token, only its mask and where it comes from.
  api_token?: string
  api_token_set?: boolean
  api_token_masked?: string
  api_token_source?: "flag" | "settings" | "none"
  archive_inline_max_bytes?: string
  archive_storage_backend?: "local" | "s3"
  archive_local_dir?: string
  archive_local_dir_effective?: string
  archive_s3_endpoint?: string
  archive_s3_region?: string
  archive_s3_bucket?: string
  archive_s3_prefix?: string
  archive_s3_force_path_style?: boolean
  archive_s3_access_key_id?: string
  archive_s3_access_key_id_set?: boolean
  archive_s3_access_key_id_masked?: string
  archive_s3_secret_access_key?: string
  archive_s3_secret_access_key_set?: boolean
  archive_s3_secret_access_key_masked?: string
  hela_notify_enabled?: boolean
  hela_notify_base_url?: string
  hela_notify_base_url_effective?: string
  hela_notify_api_key?: string
  hela_notify_api_key_set?: boolean
  hela_notify_api_key_masked?: string
  hela_notify_source?: "settings" | "env" | "none"
  hela_notify_events?: string
  auth_self_registration_enabled?: boolean
  auth_auto_create_personal_space?: boolean
  public_wiki_enabled?: boolean
  mcp_enabled?: boolean
  mcp_allow_write?: boolean
}

export interface HelaNotifyTestResult {
  ok: boolean
  status?: number
  message_id?: string
  target: string
  message: string
}

export type ArchiveFileKind =
  | "markdown"
  | "html"
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "text"
  | "other"

export type ArchiveStorageBackend = "db" | "local" | "s3"

export type ArchiveFileOrigin =
  | "upload"
  | "ingest_upload"
  | "ingest_text"
  | "ingest_conversation"
  | "ingest_session"

export type ArchiveDefaultSyncPolicy = "auto" | "manual" | "ignore"

export type ArchiveNodeSyncPolicy = "inherit" | ArchiveDefaultSyncPolicy

export type ArchiveSyncStatus =
  | "untracked"
  | "pending"
  | "review_pending"
  | "synced"
  | "dirty"
  | "failed"
  | "ignored"

export type ArchiveNodeMetadata = Record<string, unknown> & {
  wiki_folder_hint?: string
  page_type_hint?: string
}

export interface ArchiveFolder {
  path: string
  display_name: string
  description: string
  sort_order: number
  sync_policy?: ArchiveNodeSyncPolicy
  created_at: string
  updated_at: string
  direct_count: number
  total_count: number
}

export interface ArchiveFile {
  id: string
  folder_path: string
  filename: string
  title?: string
  relative_path: string
  media_type: string
  kind: ArchiveFileKind
  size: number
  sha256: string
  storage_backend: ArchiveStorageBackend
  storage_key: string
  origin: ArchiveFileOrigin
  source_ref: string
  ingest_job_id: string
  tags?: string[]
  metadata?: ArchiveNodeMetadata
  sync_policy?: ArchiveNodeSyncPolicy
  effective_sync_policy?: ArchiveDefaultSyncPolicy
  sync_status?: ArchiveSyncStatus
  ingested_sha256?: string
  last_synced_at?: string
  last_review_id?: string
  created_at: string
  updated_at: string
}

export interface ArchiveLinkedDocument {
  document_id: string
  title: string
  relative_path: string
  page_type: string
  relation: string
  created_at: string
}

export interface ReverseMirrorLinkSummary {
  link_id: string
  item_id: string
  category: MirrorCategory
  slug: string
  title: string
  status: MirrorItemStatus
  relation: string
  auto_derived: boolean
}

export interface ArchiveFileDetail extends ArchiveFile {
  wiki_documents: ArchiveLinkedDocument[]
  mirror_links?: ReverseMirrorLinkSummary[]
}

export interface ArchiveSourceSummary {
  id: string
  filename: string
  folder_path: string
  relative_path: string
  kind: ArchiveFileKind
  media_type: string
  size: number
  origin: ArchiveFileOrigin
  relation: string
  sync_status?: ArchiveSyncStatus
  updated_at?: string
  created_at: string
}

export type LintIssueDomain = "wiki" | "mirror" | "archive"
export type LintIssueTargetType =
  | "document"
  | "folder"
  | "mirror_item"
  | "mirror_folder"
  | "mirror_canvas"
  | "archive_folder"

export interface LintIssue {
  severity: "error" | "warning" | "info" | string
  code: string
  path: string
  message: string
  line?: number
  domain?: LintIssueDomain
  target_type?: LintIssueTargetType
  target_id?: string
}

export interface LintStats {
  page_count: number
  source_count: number
  last_updated?: string
  active: number
  archived: number
  draft: number
  validated: number
  deprecated: number
}

export interface LintReport {
  issues: LintIssue[]
  stats: LintStats
  checked_at: string
  data_revision?: number
  from_snapshot?: boolean
  snapshot_id?: string
}

export interface LintSnapshotSummary {
  id: string
  space_id: string
  data_revision: number
  error_count: number
  warning_count: number
  info_count: number
  issue_count: number
  created_at: string
}

export interface LintHistoryResponse {
  space_id: string
  snapshots: LintSnapshotSummary[]
  latest_delta: {
    issue_delta: number
    error_delta: number
    warning_delta: number
    added_count: number
    fixed_count: number
  } | null
}

export interface LintFederatedSpaceSummary {
  space_id: string
  space_name: string
  data_revision: number
  snapshot_revision: number | null
  stale_snapshot: boolean
  issue_count: number
  error_count: number
  warning_count: number
  info_count: number
  checked_at: string | null
}

export interface LintFederatedSummaryResponse {
  total_spaces: number
  checked_spaces: number
  total_issues: number
  total_errors: number
  total_warnings: number
  total_infos: number
  spaces: LintFederatedSpaceSummary[]
}

export type LintFixRule =
  | "clean_dead_reference_entries"
  | "fill_confidence"
  | "extract_description"
  | "clear_verified_stale"

export interface LintFixItem {
  document_id: string
  relative_path: string
  title: string
  rule: LintFixRule
  summary: string
  before?: string
  after?: string
}

export interface LintFixResponse {
  dry_run: boolean
  applied: boolean
  change_set_id?: string
  total_fixes: number
  affected_documents: number
  by_rule: Record<LintFixRule, number>
  items: LintFixItem[]
}

export interface UncitedSource {
  filename: string
  title: string
  path: string
  file_type: string
}

export interface OvercrowdedFolderItem {
  kind: "wiki" | "archive"
  path: string
  direct_count: number
  threshold: number
}

export interface OvercrowdedFoldersResponse {
  overcrowded: OvercrowdedFolderItem[]
  candidates: Array<{
    path: string
    direct_count: number
    reason: "overcrowded" | "cluster_detected" | "both"
    candidate_clusters: Array<{ label: string; slug: string; count: number }>
  }>
}

export interface DocumentReferenceEntriesResponse {
  document_id: string
  entries: Array<{
    kind: "related" | "source"
    raw_text: string
    target_document_id: string
    annotation: string
    position: number
    target_title: string
  }>
}

export interface ArchiveReconcilePlanItem {
  file_id: string
  from_path: string
  from_folder: string
  to_folder: string
  to_path: string
  reason: string
  linked_wiki_paths: string[]
}

export interface ArchiveReconcileSkippedItem {
  file_id: string
  from_path: string
  reason: string
}

export interface ArchiveReconcileConflictItem {
  file_id: string
  from_path: string
  to_path: string
  reason: string
}

export interface ArchiveReconcilePlanResponse {
  dry_run: boolean
  total_scanned: number
  planned_count: number
  moved_count: number
  items: ArchiveReconcilePlanItem[]
  skipped: ArchiveReconcileSkippedItem[]
  conflicts: ArchiveReconcileConflictItem[]
  refreshed_documents?: string[]
}

export interface BulkArchiveMoveResponse {
  ok: boolean
  dry_run?: boolean
  moved?: number
  count?: number
  files?: ArchiveFile[]
}

export interface BulkArchiveDeleteResponse {
  deleted: number
  deleted_ids: string[]
  not_found: string[]
}

export interface BulkArchiveIngestResponse {
  queued: number
  jobs: IngestJob[]
  skipped: Array<{ target: string; reason: string }>
}

export interface ArchiveTreeResponse {
  folders: ArchiveFolder[]
  files: ArchiveFile[]
}

export type ArchiveSearchMatchType = "filename" | "title" | "path" | "content" | "both"

export interface ArchiveSearchHit {
  file: ArchiveFile
  space_id?: string
  space_name?: string
  match_type: ArchiveSearchMatchType
  snippet: string
  score: number
}

export interface ArchiveSearchResponse {
  query: string
  results: ArchiveSearchHit[]
}

export interface ArchiveStorageCheckResult {
  ok: boolean
  backend: "local" | "s3"
  target: string
  message: string
}

export type SpaceKind = "private" | "shared"
export type SpaceVisibility = "private" | "public_readonly"
export type SpaceNotifyPolicy = "full" | "redacted" | "mute"
export type SpaceRole = "r" | "rw" | "admin"

export interface ApiKeyScopes {
  spaces: Record<string, SpaceRole>
  allow_promote?: boolean
}

export interface ApiKey {
  id: string
  name: string
  prefix: string
  user_id?: string | null
  owner_username?: string | null
  default_space_id?: string
  scopes?: ApiKeyScopes
  legacy_wildcard?: boolean
  recoverable?: boolean
  can_reveal?: boolean
  created_at: string
  last_used_at: string | null
}

export interface SpaceSummary {
  id: string
  name: string
  description: string
  kind: SpaceKind
  visibility: SpaceVisibility
  allow_public: boolean
  mirror_enabled?: boolean
  has_rules?: boolean
  is_custom_rules?: boolean
  sort_order: number
  role: SpaceRole
  mounted_space_ids: string[]
}

export interface SpaceRecord extends SpaceSummary {
  purpose: string
  rules: string
  prompts_step_appends: string
  rules_supplement: string
  structure_policy_mode: string
  open_auto_folder_domains?: string[] | null | null
  ingest_review_mode?: "" | "skip" | "auto"
  archive_default_sync_policy?: "" | ArchiveDefaultSyncPolicy
  doc_language?: "" | "zh" | "en"
  storage_config: {
    local_dir?: string
    s3_prefix?: string
  }
  redaction_terms: string[]
  notify_policy: SpaceNotifyPolicy
  archived_at: string
  created_at: string
  updated_at: string
}

export type UserRole = "admin" | "member"
export type UserStatus = "active" | "disabled"
export type OAuthProviderPreset = "casdoor" | "github" | "oidc" | "custom"

export interface AuthUserSummary {
  id: string
  username: string
  display_name: string
  email: string
  role: UserRole
  allow_promote: boolean
  has_password: boolean
}

export interface OAuthProviderPublicSummary {
  id: string
  name: string
  preset: OAuthProviderPreset
}

export interface OAuthProviderAdminItem {
  id: string
  name: string
  preset: OAuthProviderPreset
  enabled: boolean
  client_id: string
  client_secret_set: boolean
  client_secret_masked: string
  issuer_url: string
  authorize_url: string
  token_url: string
  userinfo_url: string
  jwks_url: string
  scopes: string
  allowed_origins: string[]
  trusted_client_ids?: string[]
  auto_create_user: boolean
  admin_subjects: string[]
  admin_usernames: string[]
  sort_order: number
  source: "db" | "env"
  created_at: string
  updated_at: string
}

export interface UserIdentityItem {
  id: string
  user_id: string
  provider_id: string
  subject: string
  username: string
  email: string
  avatar_url?: string
  created_at?: string
}

export interface UserAdminItem {
  id: string
  username: string
  display_name: string
  email: string
  role: UserRole
  status: UserStatus
  default_space_id: string
  allow_promote: boolean
  session_version: number
  has_password: boolean
  last_login_at: string | null
  created_at: string
  updated_at: string
  space_roles: Record<string, SpaceRole>
  identities: Array<{
    id: string
    provider_id: string
    subject: string
    username: string
    email: string
  }>
  api_key_count: number
}

export interface SpaceMemberItem {
  space_id: string
  user_id: string
  role: SpaceRole
  username?: string
  display_name?: string
  email?: string
  user_role?: UserRole
  user_status?: UserStatus
  created_at: string
  updated_at: string
}

export interface AuthMeResponse {
  auth_required: boolean
  authenticated: boolean
  auth_kind?: "none" | "legacy_token" | "api_key" | "web_cookie"
  auth_type?: "session" | "api_key" | "anonymous" | "invalid_key"
  is_global_admin?: boolean
  can_manage_credentials?: boolean
  can_access_global_settings?: boolean
  allow_promote?: boolean
  default_space_id?: string
  user?: AuthUserSummary | null
  multi_user_enabled?: boolean
  setup_required?: boolean
  can_bootstrap_admin?: boolean
  setup_requires_api_token?: boolean
  self_registration_enabled?: boolean
  legacy_token_enabled?: boolean
  oauth_providers?: OAuthProviderPublicSummary[]
  key_id?: string | null
  key_name?: string | null
  key_prefix?: string | null
  visible_spaces?: SpaceSummary[]
  role_by_space?: Record<string, SpaceRole>
}

export interface PromoteFinding {
  type: string
  severity: "block" | "warn"
  match_masked: string
  line: number
}

export interface PromotePreviewResponse {
  mode: "preview"
  target_space_id: string
  suggested_path: string
  sanitized_title: string
  sanitized_content: string
  findings: PromoteFinding[]
  blocked_reasons: string[]
}

export interface PromoteApplyResponse {
  mode: "apply"
  target_space_id: string
  operation: "create" | "update"
  document: {
    id: string
    space_id: string
    title: string
    relative_path: string
  }
}

export interface CreatedApiKey extends ApiKey {
  key: string
}

export interface SpaceWritePoliciesView {
  effective_doc_language: "zh" | "en"
  doc_language: "" | "zh" | "en"
  structure_policy_mode: string
  open_auto_folder_domains: string[] | null
  effective_open_auto_folder_domains?: string[] | "*"
  ingest_review_mode: "" | "skip" | "auto"
  effective_ingest_review_mode?: "skip" | "auto"
  archive_default_sync_policy: ArchiveDefaultSyncPolicy
  mirror_enabled: boolean
  redaction_terms_count: number
}

export interface SpaceRulesView {
  space_id: string
  space_name: string
  description: string
  system_contract_summary?: string
  rule_limits?: {
    global_rules: number
    purpose: number
    rules: number
  }
  global_rules?: string
  has_global_rules?: boolean
  purpose: string
  rules: string
  rules_supplement: string
  has_rules: boolean
  is_custom_rules: boolean
  rules_hash: string
  updated_at: string
  write_policies: SpaceWritePoliciesView
  mirror_folders?: Array<{
    path: string
    display_name: string
    description: string
    categories: string[]
  }>
  rendered_markdown: string
}

export interface WorkspaceRuleFilesPreview {
  space_id?: string
  space_name?: string
  global_rules?: string
  has_global_rules?: boolean
  purpose?: string
  rules?: string
  rules_supplement?: string
  has_rules?: boolean
  is_custom_rules?: boolean
  rules_hash?: string
  updated_at?: string
  write_policies?: SpaceWritePoliciesView
  rendered_markdown?: string
  purpose_preview: string
  rules_preview: string
}

export interface ActivityLog {
  id: number
  created_at: string
  level: string
  category: string
  action: string
  message: string
  resource_type: string
  resource_id: string
  status: string
  details: string
  source: string
}

export interface ReferenceSummary {
  document_id?: string
  space_id?: string
  path: string
  filename: string
  title: string
  reference_type: string
  page: number
}

export type GraphNodeDomain = "wiki" | "mirror" | "archive"

export interface GraphNode {
  id: string
  document_id: string
  title: string
  type: string
  link_count: number
  folder_path?: string
  in_degree?: number
  out_degree?: number
  domain?: GraphNodeDomain
}

export interface GraphEdge {
  source: string
  target: string
  type: string
}

export interface KnowledgeGraphResponse {
  nodes: GraphNode[]
  edges: GraphEdge[]
  total_nodes: number
  truncated: boolean
}

export interface StalePage {
  filename: string
  title: string
  path: string
  stale_since: string
}

export interface TreeNode {
  name: string
  path: string
  isFolder: boolean
  children: TreeNode[]
  doc?: DocumentListItem
}

export interface IngestJob {
  id: string
  space_id?: string
  parent_job_id: string
  input_type: string
  source_path: string
  source_ref: string
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "superseded" | "dismissed"
  execution_mode?: "async" | "direct"
  retries: number
  max_retries: number
  error: string
  error_code: string
  error_message: string
  missing_dependency: string
  remediation: string
  result_summary: string
  created_at: string
  updated_at: string
}

export interface IngestJobResponse {
  job: IngestJob
  space_id?: string
  job_id?: string
  deduplicated?: boolean
  timed_out?: boolean
  status?: IngestJob["status"]
  error_code?: string
  remediation?: string
  mode?: "full" | "direct"
  document?: {
    id: string
    relative_path: string
    version: number
    page_type?: string
  } | null
}

export interface IngestJobStatusCounts {
  queued: number
  running: number
  succeeded: number
  failed: number
  cancelled: number
  superseded?: number
  dismissed?: number
}

export interface IngestJobList {
  jobs: IngestJob[]
  total: number
  counts: IngestJobStatusCounts
}

export interface IngestJobEvent {
  id: number
  job_id: string
  step: string
  phase: string
  message: string
  payload: string
  created_at: string
}

export interface IngestJobEventsResponse {
  events: IngestJobEvent[]
}

export interface UploadAcceptedItem {
  filename: string
  job_id: string
  status: string
  source_path: string
}

export interface UploadRejectedItem {
  filename: string
  error_code: string
  message: string
  remediation?: string
}

export interface UploadIngestResponse {
  accepted: UploadAcceptedItem[]
  rejected: UploadRejectedItem[]
}

export interface RuntimeDependency {
  name: string
  found: boolean
  purpose: string
}

export interface FileTypeCapability {
  extension: string
  mime_type: string
  tier: string
  can_extract: boolean
  can_chunk: boolean
  missing_deps?: string[]
  remediation?: string
}

export interface CapabilitiesResponse {
  file_types: FileTypeCapability[]
  runtime_dependencies: RuntimeDependency[]
  access_model: string
}

export interface SessionArchiveJobSummary {
  job_id: string
  status: string
  archive_file_id: string
  source_path: string
  result_summary?: string
  error_message?: string
}

export interface IngestSession {
  id: string
  title: string
  mode: string
  status: "active" | "archived"
  storage_path: string
  llm_instance_id: string
  llm_model: string
  agent_kind?: AgentKind
  acp_agent_id?: string
  created_at: string
  updated_at: string
}

export interface WikiRefPayload {
  document_id: string
  relative_path: string
  title: string
}

export interface IngestSessionMessage {
  id: string
  session_id: string
  role: "user" | "assistant" | "system"
  content: string
  message_type: "text" | "attachment_summary"
  attachment_id: string
  stream_status: "streaming" | "complete" | "incomplete" | "failed"
  wiki_refs_json?: string
  exclude_from_archive?: boolean
  /** Populated when stream_status is failed (from SSE error or client-side stream failure). */
  error_message?: string
  /** Client-side warning during streaming (e.g. tool loop fallback). */
  warning_message?: string
  /** Client-side parsed wiki refs for display. */
  wiki_refs?: WikiRefPayload[]
  /** Client-side tool activity during streaming. */
  tool_status?: string | null
  tool_reads?: string[]
  thought_text?: string
  plan_entries?: ACPPlanEntry[]
  created_at: string
}

export interface ACPPlanEntry {
  content: string
  priority?: string
  status: string
}

export interface SessionWikiReference {
  id: string
  session_id: string
  document_id: string
  relative_path: string
  title: string
  source: "user_mention" | "tool_read"
  first_seen_at: string
}

export interface ArchiveSessionResponse {
  job_id: string
  review_id?: string
  status: string
  source_path: string
  archive_file_id?: string
  session_id: string
}

export interface IngestReview {
  id: string
  session_id: string
  archive_source_path: string
  status:
    | "planning"
    | "ready_for_review"
    | "revising"
    | "approved"
    | "applying"
    | "succeeded"
    | "failed"
    | "cancelled"
  current_plan_version: number
  approved_plan_version: number
  final_job_id?: string
  change_set_id?: string
  trigger_code?: string
  trigger_reason?: string
  source_job_id?: string
  review_mode?: "manual" | "auto"
  created_at: string
  updated_at: string
}

export interface IngestReviewMessage {
  id: string
  review_id: string
  role: string
  message_type: string
  content: string
  created_at: string
}

export interface IngestReviewPlan {
  id: string
  review_id: string
  version: number
  plan_markdown: string
  plan_json: string
  created_at: string
}

export interface OutlineItem {
  level: number
  text: string
  slug: string
}

/** One atomic write operation recorded in PostgreSQL revision history. */
export interface ChangeSet {
  id: string
  kind: string
  job_id?: string
  review_id?: string
  source_blob_id?: string
  source_filename?: string
  summary?: string
  rollback_of?: string
  page_count: number
  created_at: string
}

export type RevisionOperation = "create" | "update" | "delete" | "restore" | "move" | "archive" | "reopen"

/** Immutable snapshot of one page within a change set. */
export interface PageRevision {
  id: string
  document_id?: string
  relative_path: string
  revision_no: number
  parent_revision_id?: string
  change_set_id: string
  operation: RevisionOperation
  title: string
  content: string
  metadata: string
  content_hash: string
  source_kind: string
  file_type: string
  actor: string
  created_at: string
}

export interface ChangeSetKindCounts {
  ingest: number
  review_apply: number
  rollback: number
  manual: number
  delete: number
  import: number
}

export interface HistoryListResponse {
  changes: ChangeSet[]
  total: number
  limit: number
  offset: number
  has_more: boolean
  counts: ChangeSetKindCounts
}

export interface HistoryDetailResponse {
  change_set: ChangeSet
  pages: PageRevision[]
}

export interface PageHistoryResponse {
  path: string
  revisions: PageRevision[]
}

export interface RollbackResponse {
  status: string
  job_id: string
}

export interface ProviderCheckResult {
  status: "ok" | "error"
  message: string
  details: {
    has_api_key: boolean
    has_base_url: boolean
    reachable: boolean
    catalog_id: string
  }
}

export interface MCPServerCheckResult {
  id: string
  name: string
  enabled: boolean
  status: "ok" | "error" | "disabled"
  message?: string
  tool_count?: number
}

export interface SessionMessageEvent {
  id: number
  message_id: string
  step: string
  phase: string
  message: string
  payload: string
  created_at: string
}

export interface SessionMessageEventsResponse {
  events: SessionMessageEvent[]
}

export interface WorkspaceLayoutFlags {
  purpose: boolean
  rules: boolean
  wiki: boolean
  raw_sources: boolean
  index_db: boolean
}

export interface WorkspaceCounts {
  documents: number
  wiki_pages: number
  sources: number
}

export interface WorkspaceDir {
  dir: string
  count: number
}

export interface WorkspaceOverview {
  root: string
  layout: WorkspaceLayoutFlags
  counts: WorkspaceCounts
  page_types: Record<string, number>
  wiki_dirs: WorkspaceDir[]
  last_updated?: string
}

export type ApiAuthType = "session" | "api_key" | "anonymous" | "invalid_key"
export type ApiAuthOutcome = "ok" | "unauthorized_401" | "forbidden_403" | "rate_limited_429" | "error_5xx"
export type ApiStatsRange = "1h" | "24h" | "7d" | "30d"
export type ApiStatsStatusClass = "2xx" | "3xx" | "4xx" | "5xx"
export type ApiStatsRouteSort = "count" | "error_rate" | "p95"

export interface ApiStatsQuery {
  range?: ApiStatsRange
  from?: string
  to?: string
  method?: string
  route?: string
  status_class?: ApiStatsStatusClass
  auth_type?: ApiAuthType
  api_key_id?: string
}

export interface ApiStatsSeriesPoint {
  bucket_start: string
  requests: number
  error_4xx: number
  error_5xx: number
  p95_ms: number
}

export interface ApiStatsOverviewResponse {
  capabilities: {
    has_api_keys: boolean
    scope: "global" | "user"
  }
  range: {
    key: ApiStatsRange
    from: string
    to: string
    bucket: "minute" | "hour" | "day"
  }
  summary: {
    total_requests: number
    rps: number
    success_rate: number
    error_4xx_rate: number
    error_5xx_rate: number
    avg_duration_ms: number
    p50_ms: number
    p95_ms: number
    p99_ms: number
    active_routes: number
  }
  series: ApiStatsSeriesPoint[]
  status_distribution: Array<{ status_class: ApiStatsStatusClass; count: number }>
  auth_sources: Array<{ auth_type: ApiAuthType; count: number }>
}

export interface ApiStatsRouteItem {
  method: string
  route_template: string
  count: number
  error_4xx: number
  error_5xx: number
  error_rate: number
  avg_ms: number
  p95_ms: number
  p99_ms: number
}

export interface ApiStatsRoutesResponse {
  items: ApiStatsRouteItem[]
}

export interface ApiStatsErrorItem {
  id: number
  occurred_at: string
  method: string
  route_template: string
  status_code: number
  duration_ms: number
  auth_type: ApiAuthType
  user_id: string | null
  api_key_id: string | null
  api_key_prefix: string | null
  api_key_name: string | null
  auth_outcome: ApiAuthOutcome
  client_ip: string | null
  user_agent: string | null
  error_code: string | null
}

export interface ApiStatsErrorsResponse {
  items: ApiStatsErrorItem[]
}

export interface ApiStatsApiKeyItem {
  api_key_id: string
  api_key_prefix: string
  api_key_name: string
  user_id: string | null
  status: "active" | "revoked"
  count: number
  share_pct: number
  error_4xx: number
  error_5xx: number
  p95_ms: number
  last_seen_at: string | null
}

export interface ApiStatsApiKeysResponse {
  summary: {
    total_key_requests: number
    active_key_count: number
    unauthorized_401_count: number
    forbidden_403_count: number
  }
  items: ApiStatsApiKeyItem[]
}

export interface ApiStatsApiKeyDetailResponse {
  key: {
    api_key_id: string
    api_key_prefix: string
    api_key_name: string
    status: "active" | "revoked" | "invalid"
    total_requests: number
    error_4xx: number
    error_5xx: number
    p95_ms: number
    last_seen_at: string | null
  }
  series: ApiStatsSeriesPoint[]
  top_routes: ApiStatsRouteItem[]
  error_routes: ApiStatsRouteItem[]
  recent_errors: ApiStatsErrorItem[]
}

export interface DashboardSummary {
  wiki_active: number
  wiki_archived: number
  wiki_draft: number
  wiki_validated: number
  wiki_deprecated: number
  archive_files: number
  recent_created_pages: number
  recent_updated_pages: number
  recent_changes: number
  jobs_running: number
  jobs_failed: number
  reviews_pending: number
  last_updated: string
}

export interface DashboardDailyPoint {
  date: string
  created: number
  updated: number
}

export interface DashboardHeatmapPoint {
  date: string
  created: number
  updated: number
  total: number
}

export interface DashboardMirrorSummary {
  enabled: boolean
  total_items: number
  verified: number
  draft: number
  deprecated: number
  by_category: Record<string, number>
}

export interface DashboardHealthSummary {
  verified_ratio: number
  overdue_count: number
  orphan_count: number
  dirty_archive_count: number
  untracked_archive_count: number
}

export interface DashboardPageItem {
  id: string
  title: string
  filename: string
  relative_path: string
  folder_path: string
  page_type: string
  page_status: string
  confidence: string
  created_at: string
  updated_at: string
  review_after: string
  space_id?: string
  space_name?: string
}

export interface DashboardChangeItem {
  id: string
  kind: string
  summary: string
  source_filename: string
  page_count: number
  created_at: string
  space_id?: string
  space_name?: string
}

export interface DashboardJobItem {
  id: string
  input_type: string
  source_path: string
  source_ref: string
  status: string
  result_summary: string
  error_message: string
  created_at: string
  updated_at: string
  space_id?: string
  space_name?: string
}

export interface DashboardArchiveItem {
  id: string
  title: string
  filename: string
  folder_path: string
  relative_path: string
  media_type: string
  kind: string
  size: number
  origin: string
  created_at: string
  updated_at: string
  space_id?: string
  space_name?: string
}

export interface DashboardReviewItem {
  id: string
  session_id: string
  archive_source_path: string
  status: string
  review_mode?: "manual" | "auto"
  trigger_reason?: string
  created_at: string
  updated_at: string
  space_id?: string
  space_name?: string
}

export interface DashboardSpaceOverview {
  id: string
  name: string
  description: string
  kind: SpaceKind
  role: SpaceRole
  wiki_active: number
  archive_files: number
  recent_created_pages: number
  recent_updated_pages: number
  jobs_running: number
  jobs_failed: number
  reviews_pending: number
  last_updated: string
}

export interface DashboardResponse {
  scope?: "space" | "all"
  space_id?: string
  window_days: number
  summary: DashboardSummary
  spaces?: DashboardSpaceOverview[]
  page_types: Record<string, number>
  daily_activity: DashboardDailyPoint[]
  recent_created: DashboardPageItem[]
  recent_updated: DashboardPageItem[]
  recent_changes: DashboardChangeItem[]
  recent_jobs: DashboardJobItem[]
  recent_archives: DashboardArchiveItem[]
  recent_reviews?: DashboardReviewItem[]
  overdue_pages: DashboardPageItem[]
  folder_names: Record<string, string>
  folder_names_by_space?: Record<string, Record<string, string>>
  mirror_summary?: DashboardMirrorSummary
  health?: DashboardHealthSummary
  heatmap_90d?: DashboardHeatmapPoint[]
}

export interface AutoClusterFolderMeta {
  path: string
  display_name: string
  description: string
  sort_order: number
  needs_llm_naming?: boolean
}

export interface AutoClusterEntry {
  document_id: string
  old_path: string
  new_path: string
  rationale: string
}

export interface AutoClusterBatchOp {
  op: "move"
  id: string
  target_folder: string
  filename?: string
}

export interface AutoClusterPlanResponse {
  folder: string
  total_docs: number
  mode: "llm" | "deterministic"
  rationale?: string
  fallback_reason?: string
  clusters: AutoClusterFolderMeta[]
  entries: AutoClusterEntry[]
  unassigned: string[]
  batch_ops: AutoClusterBatchOp[]
}

export interface AutoClusterApplyResponse {
  dry_run: boolean
  ok: true
  created_folders: string[]
  change_set_id: string
  moved_count: number
  rewritten_link_pages: string[]
}

// ---------------------------------------------------------------------------
// Mirror (System Digital Twin) & Flow Atlas types
// ---------------------------------------------------------------------------

export type MirrorCategory =
  | "canvas"
  | "architecture"
  | "flows"
  | "entities"
  | "enums"
  | "configs"
  | "data"
  | "interfaces"

export type MirrorCategoryGroup = "canvas" | "atlas" | "registry"
export type MirrorItemStatus = "draft" | "verified" | "deprecated"
export type MirrorLinkTargetType = "mirror_item" | "wiki_document" | "archive_file"

export interface MirrorCategoryMeta {
  key: MirrorCategory
  group?: MirrorCategoryGroup
  label: string
  enLabel: string
  description: string
  order: number
}

export interface MirrorFolder {
  id: string
  space_id: string
  category: MirrorCategory
  path: string
  display_name: string
  description: string
  sort_order: number
  direct_count?: number
  total_count?: number
  created_at: string
  updated_at: string
}

export interface MirrorItemSummary {
  id: string
  space_id: string
  category: MirrorCategory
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
  sort_order: number
  version: number
  created_at: string
  updated_at: string
}

export interface MirrorItem extends MirrorItemSummary {
  payload: Record<string, unknown>
  markdown_body: string
}

export interface MirrorLinkView {
  id: string
  space_id: string
  source_item_id: string
  target_type: MirrorLinkTargetType
  target_id: string
  relation: string
  auto_derived: boolean
  meta: Record<string, unknown>
  created_at: string
  direction: "outgoing" | "incoming"
  peer_title: string
  peer_subtitle?: string
  peer_category?: MirrorCategory
  peer_slug?: string
  peer_path?: string
}

export interface MirrorHydratedRefSummary {
  id: string
  category: MirrorCategory
  slug: string
  title: string
  subtitle: string
  plain: string
  status: string
  source_ref: string
  verified_at: string
}

export interface MirrorItemResolved extends MirrorItem {
  references?: { outgoing: MirrorLinkView[]; incoming: MirrorLinkView[] }
  hydrated?: {
    spec: FlowAtlasSpec
    resolved_items: Record<string, MirrorHydratedRefSummary>
    drill_down_flows: Record<
      string,
      { id: string; category?: MirrorCategory; slug: string; title: string; subtitle: string }
    >
  }
  canvas_hydrated?: CanvasHydratedResult
  breadcrumbs?: Array<{ id: string; slug: string; title: string }>
  child_flows?: MirrorItemSummary[]
}

export type CanvasModuleKind =
  | "project"
  | "domain"
  | "capability"
  | "service"
  | "process"
  | "rule"
  | "data"
  | "external"

export type CanvasTone =
  | "indigo"
  | "violet"
  | "sky"
  | "teal"
  | "emerald"
  | "amber"
  | "orange"
  | "rose"
  | "slate"

export type CanvasEdgeKind = "flow" | "sync" | "async" | "data" | "control" | "fallback"
export type CanvasPortSide = "auto" | "top" | "right" | "bottom" | "left"
export type CanvasNodeType = "module" | "mirror_item" | "wiki_document" | "note"
export type CanvasDisplayMode = "card" | "nested"
export type CanvasNodeVariant = "pill" | "card" | "panel" | "note"
export type CanvasLayoutMode = "hybrid" | "mindmap" | "free"

export interface CanvasBusinessRule {
  id: string
  title: string
  condition?: string
  action: string
  tag?: string
  severity?: "normal" | "key" | "edge" | "guard"
}

export interface CanvasModuleLogic {
  summary?: string
  triggers?: string[]
  inputs?: string
  outputs?: string
  rules?: CanvasBusinessRule[]
  steps?: FlowStep[]
  pseudocode?: string
  notes?: string[]
}

export interface CanvasGroup {
  id: string
  title: string
  subtitle?: string
  tone?: CanvasTone
  x: number
  y: number
  w: number
  h: number
}

export interface CanvasNode {
  id: string
  nodeType: CanvasNodeType
  targetId?: string
  targetCategory?: string
  targetSlug?: string
  displayMode?: CanvasDisplayMode
  variant?: CanvasNodeVariant
  defaultCollapsed?: boolean
  x: number
  y: number
  w: number
  h: number
  parentGroupId?: string
  attachedToNodeId?: string
  roleLabel?: string
  localNote?: string
  title?: string
  body?: string
  tone?: CanvasTone
}

export interface CanvasEdge {
  id: string
  from: string
  to: string
  fromPort?: CanvasPortSide
  toPort?: CanvasPortSide
  label?: string
  edgeKind?: CanvasEdgeKind
  dashed?: boolean
  bidirectional?: boolean
  condition?: string
  plain?: string
  desc?: string
  dataContract?: string
  steps?: FlowStep[]
}

export interface CanvasBody {
  gridSize: number
  defaultExpandDepth: number
  layoutMode?: CanvasLayoutMode
  groups: CanvasGroup[]
  nodes: CanvasNode[]
  edges: CanvasEdge[]
}

export interface CanvasModulePayload {
  moduleKind: CanvasModuleKind
  tone?: CanvasTone
  icon?: string
  owner?: string
  metrics?: Record<string, string>
  logic?: CanvasModuleLogic
  canvas?: CanvasBody
}

export interface CanvasModuleStats {
  childCount: number
  nestedCount: number
  edgeCount: number
  groupCount: number
  ruleCount: number
  stepCount: number
}

export interface CanvasHydratedModule {
  id: string
  slug: string
  title: string
  subtitle: string
  plain: string
  folder_path: string
  status: string
  source_ref: string
  verified_at: string
  tags: string[]
  version: number
  payload: CanvasModulePayload
  stats: CanvasModuleStats
}

export interface CanvasHydratedWikiDoc {
  id: string
  title: string
  relative_path: string
  page_type?: string
  updated_at: string
}

export interface CanvasUsedByEntry {
  link_id: string
  source_item_id: string
  source_category?: MirrorCategory
  source_slug?: string
  source_title: string
  relation: string
  node_id?: string
  display_mode?: string
  role_label?: string
}

export interface CanvasHydratedResult {
  depth: number
  truncated: boolean
  total_resolved: number
  payload: CanvasModulePayload
  modules: Record<string, CanvasHydratedModule>
  mirror_items: Record<string, MirrorHydratedRefSummary>
  wiki_docs: Record<string, CanvasHydratedWikiDoc>
  used_by: CanvasUsedByEntry[]
}

export interface CanvasValidationResponse {
  valid: boolean
  errors: Array<{ severity: "error" | "warning"; code: string; message: string; target?: string }>
  warnings: Array<{ severity: "error" | "warning"; code: string; message: string; target?: string }>
  stats: {
    nodes: number
    nestedNodes: number
    edges: number
    groups: number
    rules: number
    steps: number
  }
}

export interface CanvasLayoutResponse {
  payload: CanvasModulePayload
  layout_applied: boolean
  validation: CanvasValidationResponse
}

export interface CanvasImportResponse {
  dry_run: boolean
  valid: boolean
  errors: Array<{ severity: "error" | "warning"; code: string; message: string; target?: string }>
  items: Array<{
    slug: string
    title: string
    folder_path: string
    action: "create" | "update" | "reuse" | "skip"
    id?: string
    layout_applied: boolean
    validation: CanvasValidationResponse
  }>
  summary: {
    total: number
    created: number
    updated: number
    reused: number
    skipped: number
  }
}

export interface MirrorCategoryOverview {
  category: MirrorCategory
  group?: MirrorCategoryGroup
  label: string
  description: string
  total: number
  verified: number
  draft: number
  deprecated: number
}

export interface MirrorOverviewResponse {
  space_id: string
  total_items: number
  verified_items: number
  categories: MirrorCategoryOverview[]
  top_canvases?: MirrorItemSummary[]
  top_architectures?: MirrorItemSummary[]
  top_flows: MirrorItemSummary[]
  recent_items: MirrorItemSummary[]
  fixed_categories: MirrorCategoryMeta[]
}

export interface MirrorTreeResponse {
  space_id: string
  folders: MirrorFolder[]
  items: MirrorItemSummary[]
  fixed_categories: MirrorCategoryMeta[]
}

export interface MirrorSearchHit {
  item_id: string
  space_id: string
  space_name?: string
  category: MirrorCategory
  folder_path: string
  slug: string
  title: string
  subtitle: string
  plain: string
  status: MirrorItemStatus
  tags: string[]
  snippet: string
  score: number
  match_type?: "keyword" | "semantic" | "hybrid"
  updated_at: string
}

export interface FlowStepUse {
  kind: "entity" | "config" | "enum"
  ref: string
  op?: string
  note?: string
}

export interface EntityStorageLocation {
  layer?: string
  location: string
  pk?: string
  sync?: string
}

export interface FlowStepSampleBlock {
  label: string
  badge?: string
  tone?: "blue" | "warn" | "ok"
  code: string
  note?: string
}

export interface FlowStepObject {
  text: string
  depth?: number
  tag?: string
  nodeRef?: string
  uses?: FlowStepUse[]
  sample?: {
    title?: string
    blocks: FlowStepSampleBlock[]
  }
}

export type FlowStep = string | FlowStepObject

export interface FlowAtlasConfigEntry {
  title: string
  source: string
  verifiedAt?: string
  format?: "json" | "text" | "yaml" | "sql" | "tsv" | "properties"
  content: string
  note?: string
  refItemId?: string
  refSlug?: string
}

export interface FlowAtlasSpineItem {
  title?: string
  label?: string
  sub?: string
  lane?: string
  x?: number
  y?: number
  w?: number
  h?: number
  bg?: string
  fg?: string
  border?: string
}

export type AtlasDiagramType = "flow" | "architecture" | "matrix"
export type AtlasLaneRole = "stage" | "layer" | "zone" | "infra"
export type AtlasLaneDirection = "horizontal" | "vertical" | "grid"
export type AtlasNodeArchRole =
  | "entry"
  | "service"
  | "engine"
  | "storage"
  | "bus"
  | "control"
  | "external"
  | "infra"
export type AtlasEdgeKind = "sync" | "async" | "feedback" | "control" | "data"

export interface FlowAtlasLane {
  id: string
  label: string
  shortLabel?: string
  stageCode?: string
  subtitle?: string
  plain?: string
  inputs?: string
  outputs?: string
  source?: string
  configRef?: string
  configRefs?: string[]
  flow?: FlowStep[]
  pseudocode?: string
  details?: string[]
  role?: AtlasLaneRole
  parent?: string
  band?: number
  col?: number
  colSpan?: number
  rowSpan?: number
  direction?: AtlasLaneDirection
  gridCols?: number
  x: number
  y: number
  w: number
  h: number
  bg?: string
  border?: string
  badgeBg?: string
  badgeFg?: string
}

export interface FlowAtlasService {
  id: string
  name: string
  tag?: string
  lane?: string
  repo?: string
  desc?: string
  files?: string[]
  nodes: string[]
  x?: number
  y?: number
  w?: number
  h?: number
  stroke?: string
  fill?: string
  badgeBg?: string
  badgeFg?: string
  refItemId?: string
  refSlug?: string
}

export interface FlowAtlasNode {
  id: string
  entity: string
  name: string
  subtitle?: string
  kind: "entity" | "config" | "process" | "hub"
  archRole?: AtlasNodeArchRole
  lane: string
  x: number
  y: number
  w: number
  h: number
  row?: number
  col?: number
  colSpan?: number
  tier?: "config" | "main" | "aux"
  order?: number
  parent?: string
  container?: boolean
  milestone?: boolean
  mainline?: boolean
  plain?: string
  source?: string
  desc?: string
  inputs?: string
  outputs?: string
  configRef?: string
  configRefs?: string[]
  quickEntities?: string[]
  quickConfigs?: string[]
  quickEnums?: string[]
  flow?: FlowStep[]
  pseudocode?: string
  details?: string[]
  code?: string
  icon?: string
  metrics?: Record<string, string>
  refItemId?: string
  refCategory?: string
  refSlug?: string
  drillDownFlowId?: string
}

export interface FlowAtlasEdge {
  id: string
  from: string
  to: string
  name?: string
  plain?: string
  label?: string
  labelPos?: [number, number]
  points?: Array<[number, number]>
  color?: string
  dashed?: boolean
  branchKind?: "normal" | "fallback" | "error" | "async"
  bidirectional?: boolean
  edgeKind?: AtlasEdgeKind
  radius?: number
  source?: string
  desc?: string
  flow?: FlowStep[]
  pseudocode?: string
  details?: string[]
  code?: string
}

export interface FlowAtlasConcept {
  id: string
  cat: string
  name: string
  plain?: string
  alias?: string
  source?: string
  nodes: string[]
  desc: string
  configRef?: string
  configRefs?: string[]
  code?: string
  storage?: EntityStorageLocation[]
  fields?: string[][]
  values?: string[][]
  fromTo?: string
  why?: string
  refItemId?: string
  refCategory?: string
  refSlug?: string
}

export interface FlowAtlasLogicExplainer {
  id: string
  tab: string
  tldr: string
  steps?: Array<{
    badge?: string
    title: string
    body: string
    code?: string
    highlight?: boolean
  }>
  demos?: Array<{
    title: string
    pill?: string
    pillTone?: string
    table?: { headers: string[]; rows: string[][] }
    boxes?: Array<{
      title: string
      tone?: "info" | "ok" | "bad" | "warn"
      body?: string
      chips?: Array<{ text: string; state?: string }>
      code?: string
    }>
    code?: string
    foldableConfigs?: Array<{
      configRef?: string
      title?: string
      source?: string
      content?: string
      open?: boolean
    }>
  }>
  myths?: Array<{ no: string; yes: string; detail?: string }>
  jumps?: Array<{ type: "node" | "concept" | "tab"; id: string; label: string }>
}

export type WideMatrixTone = "slate" | "indigo" | "teal" | "emerald" | "amber" | "rose"

export interface WideMatrixColumn {
  id: string
  num?: string
  title: string
  entity: string
  sub?: string
  phase?: string
  phaseTone?: WideMatrixTone
  width?: number
  freeze?: boolean
  configKeys?: string[]
  refItemId?: string
  refCategory?: string
  refSlug?: string
  drillDownFlowId?: string
  drillDownFlowSlug?: string
}

export interface WideMatrixBridge {
  id: string
  afterCol: number
  short: string
  hopTag?: string
  fromCol?: number
  fromLabel: string
  toLabel: string
  title: string
  rules: string[]
  configKeys: string[]
}

export interface WideMatrixPool {
  label: string
  title: string
  headers: string[]
  rows: string[][]
}

export interface WideMatrixRow {
  id: string
  group: string
  mergeKey?: string
  isDead?: boolean
  stopAfterBridge?: number
  cells: string[]
  bridgeNotes?: Record<string, string>
  pools?: Record<string, WideMatrixPool>
  configMatchers?: Record<string, string[]>
}

export interface WideMatrixStep {
  id: string
  phase: string
  phaseTone?: WideMatrixTone
  step: string
  entities: string
  vars?: string
  enumRefs: Array<{ id: string; label: string }>
  configKeys: string[]
  coupling?: string
  sop?: string
  refactor?: string
}

export interface WideMatrixEnumGroup {
  id: string
  step?: string
  title: string
  headers: string[]
  rows: string[][]
}

export interface WideMatrixLinkageItem {
  id: string
  label: string
  sub?: string
  tone?: "default" | "warn" | "dead"
  configKeys?: string[]
  matchTokens?: string[]
}

export interface WideMatrixLinkageColumn {
  id: string
  num?: string
  title: string
  entity: string
  field?: string
  accent?: string
  width?: number
  configKeys?: string[]
  refItemId?: string
  refCategory?: string
  refSlug?: string
  items: WideMatrixLinkageItem[]
}

export interface WideMatrixLinkageEdge {
  from: string
  to: string
  role?: "primary" | "companion" | "global_req"
}

export interface WideMatrixLinkage {
  columns: WideMatrixLinkageColumn[]
  links: WideMatrixLinkageEdge[]
}

export interface WideMatrixGovernance {
  configMeta?: Record<
    string,
    {
      disposition?: "core" | "consolidate" | "retire"
      target?: string
      reason?: string
      drift?: string
      cluster?: string
      step?: string
    }
  >
  driftNotes?: Array<{
    severity: "error" | "warn" | "info"
    title: string
    detail: string
    configKeys?: string[]
  }>
  couplingClusters?: Array<{
    id: string
    title: string
    severity?: string
    configKeys: string[]
    pain: string
    target: string
  }>
  playbooks?: Array<{
    id: string
    title: string
    kind?: "onboard" | "sunset" | "change"
    steps: Array<{ step: string; action: string; configKeys?: string[]; pitfall?: string }>
  }>
  refactorSummary?: {
    before: string
    after: string
    coreDomains: Array<{ name: string; desc: string }>
    quickWins: string[]
  }
}

export interface WideMatrixSpec {
  mergeCols?: number[]
  mergeBridges?: number[]
  defaultTab?: "flow" | "steps" | "configs" | "enums" | "linkage" | "governance"
  columns: WideMatrixColumn[]
  bridges: WideMatrixBridge[]
  rows: WideMatrixRow[]
  steps?: WideMatrixStep[]
  enumGroups?: WideMatrixEnumGroup[]
  linkage?: WideMatrixLinkage
  governance?: WideMatrixGovernance
}

export interface FlowAtlasSpec {
  meta: {
    title: string
    subtitle?: string
    diagramType?: AtlasDiagramType
    mode?: "standard" | "deep"
    width: number
    height: number
  }
  categories?: Record<string, { label: string; bg?: string; fg?: string }>
  configs?: Record<string, FlowAtlasConfigEntry>
  spine?: FlowAtlasSpineItem[]
  lanes: FlowAtlasLane[]
  services: FlowAtlasService[]
  nodes: FlowAtlasNode[]
  edges: FlowAtlasEdge[]
  concepts: FlowAtlasConcept[]
  logicExplainers?: FlowAtlasLogicExplainer[]
  matrix?: WideMatrixSpec
}

export interface FlowValidationResponse {
  valid: boolean
  diagramType?: AtlasDiagramType
  errors: Array<{ severity: "error" | "warning"; code: string; message: string; target?: string }>
  warnings: Array<{ severity: "error" | "warning"; code: string; message: string; target?: string }>
  stats: {
    lanes: number
    services: number
    nodes: number
    edges: number
    concepts: number
    configs: number
    logicExplainers: number
  }
}

export interface FlowLayoutResponse {
  spec: FlowAtlasSpec
  layout_applied?: boolean
  diagram_type?: AtlasDiagramType
  validation: FlowValidationResponse
}

export interface FlowImportResponse {
  dry_run: boolean
  validation: FlowValidationResponse
  flow_item?: MirrorItem
  actions: Array<{
    category: MirrorCategory
    slug: string
    title: string
    folder_path?: string
    action: "create" | "reuse" | "update" | "skip"
    item_id?: string
  }>
  summary: { created: number; reused: number; updated: number; skipped: number }
}
