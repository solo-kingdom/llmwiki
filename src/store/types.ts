export const SESSION_REF_SOURCE_USER_MENTION = "user_mention";
export const SESSION_REF_SOURCE_TOOL_READ = "tool_read";

export const DEFAULT_JOB_EVENTS_MAX_COUNT = 200;
export const MIN_JOB_EVENTS_MAX_COUNT = 50;
export const MAX_JOB_EVENTS_MAX_COUNT = 2000;

export const DEFAULT_SESSION_MSG_EVENTS_MAX_COUNT = 100;
export const MIN_SESSION_MSG_EVENTS_MAX_COUNT = 10;
export const MAX_SESSION_MSG_EVENTS_MAX_COUNT = 500;

export const DEFAULT_MAX_CONCURRENT_JOBS = 3;
export const MIN_CONCURRENT_JOBS = 1;
export const MAX_CONCURRENT_JOBS = 32;
export const STALE_HEARTBEAT_SECONDS = 120;

export const DEFAULT_SPACE_ID = "default";

export type SpaceKind = "private" | "shared";
export type SpaceVisibility = "private" | "public_readonly";
export type SpaceNotifyPolicy = "full" | "redacted" | "mute";
export type SpaceRole = "r" | "rw" | "admin";
export type DocLanguage = "zh" | "en";
export const CONFIG_DOC_LANGUAGE = "doc_language";

export interface SpaceStorageConfig {
  local_dir?: string;
  s3_prefix?: string;
}

export interface Space {
  id: string;
  name: string;
  description: string;
  kind: SpaceKind;
  visibility: SpaceVisibility;
  allow_public: boolean;
  owner_user_id?: string | null;
  purpose: string;
  rules: string;
  prompts_step_appends: string;
  rules_supplement: string;
  structure_policy_mode: string;
  open_auto_folder_domains?: string[] | null;
  ingest_review_mode?: "" | IngestReviewMode;
  archive_default_sync_policy?: "" | ArchiveDefaultSyncPolicy;
  doc_language?: "" | DocLanguage;
  mirror_enabled?: boolean;
  storage_config: SpaceStorageConfig;
  redaction_terms: string[];
  notify_policy: SpaceNotifyPolicy;
  sort_order: number;
  data_revision?: number;
  archived_at: string;
  created_at: string;
  updated_at: string;
}

export interface SpaceMount {
  space_id: string;
  target_space_id: string;
  mode: "readonly";
  created_at: string;
}

export interface ApiKeyScopes {
  spaces: Record<string, SpaceRole>;
  allow_promote?: boolean;
}

export interface Document {
  id: string;
  space_id?: string;
  user_id: string;
  filename: string;
  title: string;
  path: string;
  relative_path: string;
  source_kind: string;
  file_type: string;
  file_size: number;
  document_number: number;
  status: string;
  page_count: number;
  content: string;
  tags: string[];
  date: string;
  metadata: string;
  error_message: string;
  version: number;
  parser: string;
  content_hash: string;
  stale_since: string;
  highlights: string;
  created_at: string;
  updated_at: string;
  deleted_at?: string;
  page_type?: string;
  confidence?: string;
  page_status?: string;
  experience_kind?: string;
  last_verified?: string;
  review_after?: string;
  archived_at?: string;
  archive_reason?: string;
  superseded_by?: string;
  aliases?: string[];
  symptoms?: string[];
}

export type ArchiveFilter = "exclude" | "include" | "only";

export interface ListDocumentsFilter {
  source_kind?: string;
  page_types?: string[];
  exclude_hidden?: boolean;
  experience_kinds?: string[];
  statuses?: string[];
  confidences?: string[];
  archived?: ArchiveFilter;
  review_overdue?: boolean;
  today?: string;
  folder?: string;
  tags?: string[];
  tag_mode?: "any" | "all";
  updated_after?: string;
  updated_before?: string;
  limit?: number;
  offset?: number;
}

export type SearchMatchMode = "fuzzy" | "all_terms" | "phrase" | "regex";

export type SearchSortMode = "relevance" | "updated_desc" | "updated_asc";

export interface MatchedLine {
  line: number;
  text: string;
}

export interface SearchOptions {
  page_types?: string[];
  experience_kinds?: string[];
  statuses?: string[];
  confidences?: string[];
  archived?: ArchiveFilter;
  review_overdue?: boolean;
  today?: string;
  folder?: string;
  tags?: string[];
  tag_mode?: "any" | "all";
  updated_after?: string;
  updated_before?: string;
  sort?: SearchSortMode;
  match?: SearchMatchMode;
  case_sensitive?: boolean;
  offset?: number;
  group_by?: "document" | "chunk";
  min_cosine?: number;
}

export interface SimilarDocumentPair {
  doc_a_id: string;
  path_a: string;
  title_a: string;
  doc_b_id: string;
  path_b: string;
  title_b: string;
  score: number;
}

export interface FindSimilarDocumentsOptions {
  minCosine?: number;
  limit?: number;
  documentIds?: string[];
}

export interface SimilarDocumentsVectorResult {
  pairs: SimilarDocumentPair[];
  embeddedDocs: number;
}

export interface ArchiveSearchOptions {
  kind?: string;
  folder_path?: string;
  limit?: number;
  offset?: number;
  match?: SearchMatchMode;
  case_sensitive?: boolean;
  origin?: string;
  media_type?: string;
  unlinked_only?: boolean;
  tags?: string[];
  tag_mode?: "any" | "all";
  updated_after?: string;
  updated_before?: string;
}

export interface Chunk {
  id: string;
  document_id: string;
  chunk_index: number;
  content: string;
  page: number;
  start_char: number;
  token_count: number;
  header_breadcrumb: string;
  content_hash?: string;
  document_title?: string;
  embed_error?: string;
}

export interface SearchChunk {
  document_id: string;
  space_id?: string;
  space_name?: string;
  content: string;
  snippet?: string;
  page: number;
  header_breadcrumb: string;
  chunk_index: number;
  filename: string;
  title: string;
  path: string;
  relative_path?: string;
  file_type: string;
  page_type?: string;
  score: number;
  match_type?: string;
  confidence?: string;
  page_status?: string;
  experience_kind?: string;
  last_verified?: string;
  review_after?: string;
  archived_at?: string;
  tags?: string[];
  updated_at?: string;
  aliases?: string[];
  symptoms?: string[];
  description?: string;
  version?: number;
  matched_lines?: MatchedLine[];
}

export interface Reference {
  source_document_id: string;
  target_document_id: string;
  reference_type: string;
  page: number;
}

export interface ReferenceSummary {
  document_id?: string;
  space_id?: string;
  path: string;
  filename: string;
  title: string;
  reference_type: string;
  page: number;
}

export interface ReferenceEntryInput {
  kind: "related" | "source";
  rawText: string;
  targetDocumentId: string;
  annotation: string;
  position: number;
}

export interface ReferenceEntryView {
  kind: "related" | "source";
  rawText: string;
  targetDocumentId: string;
  annotation: string;
  position: number;
  targetTitle: string;
  targetPath: string;
  targetFilename: string;
}

export interface StalePage {
  filename: string;
  title: string;
  path: string;
  stale_since: string;
}

export interface UncitedSource {
  filename: string;
  title: string;
  path: string;
  file_type: string;
}

export interface RefEdge {
  source_id: string;
  target_id: string;
  ref_type: string;
  page: number | null;
}

export type GraphNodeDomain = "wiki" | "mirror" | "archive";

export type GraphOrphanMode = "isolated" | "no_inlink";

export interface BuildKnowledgeGraphOptions {
  folderPrefix?: string;
  includeDomains?: Array<"wiki" | "mirror" | "archives">;
  /** When true, filter to orphan nodes. Semantics controlled by `orphanMode` (default `"isolated"`, i.e. 0 total edges). */
  orphansOnly?: boolean;
  /** `"isolated"` = link_count === 0 (0 edges, default); `"no_inlink"` = in_degree === 0 (aligned with Lint orphan_page). */
  orphanMode?: GraphOrphanMode;
}

export interface GraphNode {
  id: string;
  document_id: string;
  title: string;
  type: string;
  link_count: number;
  folder_path?: string;
  in_degree?: number;
  out_degree?: number;
  domain?: GraphNodeDomain;
}

export interface GraphEdge {
  source: string;
  target: string;
  type: string;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  total_nodes: number;
  truncated: boolean;
}

export interface IngestJobHints {
  page_type?: string;
  experience_kind?: string;
  target_folder?: string;
  tags?: string[];
  symptoms?: string[];
  deep_organize?: boolean;
}

export type IngestExecutionMode = "async" | "direct";

export interface IngestJob {
  id: string;
  space_id?: string;
  parent_job_id: string;
  input_type: string;
  source_path: string;
  source_ref: string;
  status: string;
  execution_mode?: IngestExecutionMode;
  retries: number;
  max_retries: number;
  error: string;
  error_code: string;
  error_message: string;
  missing_dependency: string;
  remediation: string;
  result_summary: string;
  runner_id?: string;
  heartbeat_at?: string;
  archive_file_id?: string;
  run_after?: string;
  hints_json?: string;
  created_at: string;
  updated_at: string;
}

export interface IngestJobEvent {
  id: number;
  job_id: string;
  step: string;
  phase: string;
  message: string;
  payload: string;
  created_at: string;
}

export interface IngestSession {
  id: string;
  space_id?: string;
  title: string;
  status: string;
  storage_path: string;
  llm_instance_id: string;
  llm_model: string;
  mode: string;
  agent_kind: string;
  acp_agent_id: string;
  created_at: string;
  updated_at: string;
}

export interface IngestSessionMessage {
  id: string;
  session_id: string;
  role: string;
  content: string;
  message_type: string;
  attachment_id: string;
  stream_status: string;
  wiki_refs_json?: string;
  exclude_from_archive: boolean;
  created_at: string;
}

export interface IngestSessionReference {
  id: string;
  session_id: string;
  document_id: string;
  relative_path: string;
  title: string;
  source: string;
  first_seen_at: string;
}

export interface SessionMessageEvent {
  id: number;
  message_id: string;
  step: string;
  phase: string;
  message: string;
  payload: string;
  created_at: string;
}

export interface IngestReview {
  id: string;
  space_id?: string;
  session_id: string;
  archive_source_path: string;
  archive_file_id?: string;
  status: string;
  current_plan_version: number;
  approved_plan_version: number;
  final_job_id?: string;
  change_set_id?: string;
  created_at: string;
  updated_at: string;
  deep_organize: boolean;
  trigger_code?: string;
  trigger_reason?: string;
  source_job_id?: string;
  review_mode?: "manual" | "auto";
}

export interface ActiveReviewSummary {
  review_id: string;
  status: string;
  current_plan_version: number;
  change_set_id?: string;
}

export interface IngestReviewMessage {
  id: string;
  review_id: string;
  role: string;
  message_type: string;
  content: string;
  created_at: string;
}

export interface IngestReviewPlan {
  id: string;
  review_id: string;
  version: number;
  plan_markdown: string;
  plan_json: string;
  created_at: string;
}

export interface ActivityLog {
  id: number;
  space_id?: string;
  created_at: string;
  level: string;
  category: string;
  action: string;
  message: string;
  resource_type: string;
  resource_id: string;
  status: string;
  details: string;
  source: string;
}

export interface ActivityLogListFilter {
  limit: number;
  offset: number;
  category: string;
  level: string;
}

export interface ProviderInstance {
  id: string;
  name: string;
  catalog_id: string;
  api_format: string;
  api_key: string;
  api_key_masked?: string;
  base_url: string;
  models: string[];
  created_at: string;
  updated_at: string;
}

export interface ProviderInstanceUpdatePatch {
  name?: string;
  catalog_id?: string;
  api_format?: string;
  api_key?: string;
  base_url?: string;
  models?: string[];
}

export interface ProviderInfo {
  id: string;
  name: string;
  api_base: string;
  api_format: string;
  env_key: string;
  doc_url: string;
  npm: string;
}

export interface ModelInfo {
  provider_id: string;
  model_id: string;
  name: string;
  family: string;
  context_limit: number;
  output_limit: number;
  cost_input: number;
  cost_output: number;
  reasoning: boolean;
  tool_call: boolean;
  attachment: boolean;
  modalities: string;
}

export interface Workspace {
  id: string;
  name: string;
  description: string;
  user_id: string;
  created_at: string;
}

export interface SourceBlob {
  id: string;
  space_id?: string;
  document_id: string;
  filename: string;
  media_type: string;
  size: number;
  sha256: string;
  created_at: string;
}

export interface ChangeSet {
  id: string;
  space_id?: string;
  kind: string;
  job_id?: string;
  review_id?: string;
  source_blob_id?: string;
  archive_file_id?: string;
  source_filename?: string;
  normalized_content?: string;
  summary?: string;
  rollback_of?: string;
  page_count: number;
  created_at: string;
}

export type RevisionOperation = "create" | "update" | "delete" | "restore" | "move" | "archive" | "reopen";

export interface WikiFolder {
  space_id?: string;
  path: string;
  display_name: string;
  description: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface WikiFolderWithCounts extends WikiFolder {
  direct_count: number;
  total_count: number;
}

export type FolderDeleteMode = "empty" | "move_to_parent" | "cascade";

export interface MoveDocumentResult {
  document: Document;
  old_relative_path: string;
  change_set_id: string;
  updated_link_paths: string[];
}

export interface MoveFolderResult {
  from_path: string;
  to_path: string;
  moved_folders: number;
  moved_documents: number;
  moved_doc_paths: string[];
  change_set_id: string;
  updated_link_paths: string[];
}

export interface DeleteFolderResult {
  path: string;
  mode: FolderDeleteMode;
  deleted_folders: number;
  moved_documents: number;
  deleted_documents: number;
  change_set_id: string;
}

export interface PageRevision {
  id: string;
  space_id?: string;
  document_id?: string;
  relative_path: string;
  revision_no: number;
  parent_revision_id?: string;
  change_set_id: string;
  operation: RevisionOperation;
  title: string;
  content: string;
  metadata: string;
  content_hash: string;
  source_kind: string;
  file_type: string;
  actor: string;
  created_at: string;
}

export interface ChunkEmbedding {
  chunk_id: string;
  space_id?: string;
  model: string;
  dim: number;
  embedding: number[];
}

export interface PageWritePreconditions {
  expected_version?: number;
  expected_content_hash?: string;
  must_not_exist?: boolean;
}

export interface PageWrite {
  relative_path: string;
  document: Document | null;
  operation: RevisionOperation;
  chunks: Chunk[];
  refs: RefEdge[];
  /** Optional structured reference entries persisted atomically in the write transaction. */
  ref_entries?: ReferenceEntryInput[];
  /** "replace" wipes & inserts entries (default for create); "merge" merges by (kind, rawText). */
  ref_entries_mode?: "replace" | "merge";
  /** Internal marker set by transactional stores (e.g. Postgres revisionsRepo) when refs & entries were persisted in-tx. */
  refs_persisted_in_tx?: boolean;
  expected_version?: number;
  expected_content_hash?: string;
  must_not_exist?: boolean;
  preconditions?: PageWritePreconditions;
}

export type IngestReviewMode = "skip" | "auto";

export const CONFIG_INGEST_REVIEW_MODE = "ingest_review_mode";
export const DEFAULT_INGEST_REVIEW_MODE: IngestReviewMode = "auto";
export const CONFIG_AUTO_REVIEW_INSTANCE_ID = "auto_review_instance_id";
export const CONFIG_AUTO_REVIEW_MODEL = "auto_review_model";

export const CONFIG_API_TOKEN = "api_token";
export const CONFIG_PUBLIC_WIKI_ENABLED = "public_wiki_enabled";
export const CONFIG_MCP_ENABLED = "mcp_enabled";
export const CONFIG_MCP_ALLOW_WRITE = "mcp_allow_write";
export const CONFIG_AUTH_SELF_REGISTRATION_ENABLED = "auth_self_registration_enabled";
export const CONFIG_AUTH_AUTO_CREATE_PERSONAL_SPACE = "auth_auto_create_personal_space";
export const CONFIG_AUTH_COOKIE_SECRET = "auth_cookie_secret";
export const CONFIG_API_KEY_ENCRYPTION_SECRET = "api_key_encryption_secret";

export const CONFIG_HELA_NOTIFY_ENABLED = "hela_notify_enabled";
export const CONFIG_HELA_NOTIFY_BASE_URL = "hela_notify_base_url";
export const CONFIG_HELA_NOTIFY_API_KEY = "hela_notify_api_key";
export const CONFIG_HELA_NOTIFY_EVENTS = "hela_notify_events";
export const DEFAULT_HELA_NOTIFY_EVENTS = "ingest_failed,server_error";

export const DEFAULT_ARCHIVE_INLINE_MAX_BYTES = 131072; // 128 KB
export const CONFIG_ARCHIVE_DEFAULT_SYNC_POLICY = "archive_default_sync_policy";
export const DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY: ArchiveDefaultSyncPolicy = "auto";
export const CONFIG_ARCHIVE_SYNC_DEBOUNCE_SECONDS = "archive_sync_debounce_seconds";
export const DEFAULT_ARCHIVE_SYNC_DEBOUNCE_SECONDS = 20;

export type AutoClusterMode = "off" | "auto";
export const CONFIG_AUTO_CLUSTER_MODE = "auto_cluster_mode";
export const DEFAULT_AUTO_CLUSTER_MODE: AutoClusterMode = "auto";
export const CONFIG_AUTO_CLUSTER_MIN_SIZE = "auto_cluster_min_size";
export const DEFAULT_AUTO_CLUSTER_MIN_SIZE_CONFIG = 3;
export const CONFIG_AUTO_CLUSTER_OVERCROWDED_THRESHOLD = "auto_cluster_overcrowded_threshold";
export const DEFAULT_AUTO_CLUSTER_OVERCROWDED_THRESHOLD_CONFIG = 12;
export const CONFIG_AUTO_CLUSTER_DEBOUNCE_SECONDS = "auto_cluster_debounce_seconds";
export const DEFAULT_AUTO_CLUSTER_DEBOUNCE_SECONDS = 60;
export const CONFIG_ARCHIVE_INLINE_MAX_BYTES = "archive_inline_max_bytes";
export const CONFIG_ARCHIVE_STORAGE_BACKEND = "archive_storage_backend";
export const CONFIG_ARCHIVE_LOCAL_DIR = "archive_local_dir";
export const CONFIG_ARCHIVE_S3_ENDPOINT = "archive_s3_endpoint";
export const CONFIG_ARCHIVE_S3_REGION = "archive_s3_region";
export const CONFIG_ARCHIVE_S3_BUCKET = "archive_s3_bucket";
export const CONFIG_ARCHIVE_S3_PREFIX = "archive_s3_prefix";
export const CONFIG_ARCHIVE_S3_ACCESS_KEY_ID = "archive_s3_access_key_id";
export const CONFIG_ARCHIVE_S3_SECRET_ACCESS_KEY = "archive_s3_secret_access_key";
export const CONFIG_ARCHIVE_S3_FORCE_PATH_STYLE = "archive_s3_force_path_style";

export type ArchiveFileKind =
  | "markdown"
  | "html"
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "text"
  | "other";

export type ArchiveStorageBackend = "db" | "local" | "s3";

export type ArchiveFileOrigin =
  | "upload"
  | "ingest_upload"
  | "ingest_text"
  | "ingest_conversation"
  | "ingest_session";

export type ArchiveDefaultSyncPolicy = "auto" | "manual" | "ignore";

export type ArchiveNodeSyncPolicy = "inherit" | ArchiveDefaultSyncPolicy;

export type ArchiveSyncStatus =
  | "untracked"
  | "pending"
  | "review_pending"
  | "synced"
  | "dirty"
  | "failed"
  | "ignored";

export type ArchiveSyncTriggerMode = "auto" | "now" | "skip";

export type ArchiveNodeMetadata = Record<string, unknown> & {
  wiki_folder_hint?: string;
  page_type_hint?: string;
};

export interface ArchiveFolder {
  space_id?: string;
  path: string;
  display_name: string;
  description: string;
  sort_order: number;
  sync_policy?: ArchiveNodeSyncPolicy;
  created_at: string;
  updated_at: string;
}

export interface ArchiveFolderWithCounts extends ArchiveFolder {
  direct_count: number;
  total_count: number;
}

export interface ArchiveFile {
  id: string;
  space_id?: string;
  folder_path: string;
  filename: string;
  title?: string;
  relative_path: string;
  media_type: string;
  kind: ArchiveFileKind;
  size: number;
  sha256: string;
  storage_backend: ArchiveStorageBackend;
  storage_key: string;
  origin: ArchiveFileOrigin;
  source_ref: string;
  ingest_job_id: string;
  tags?: string[];
  metadata?: ArchiveNodeMetadata;
  sync_policy?: ArchiveNodeSyncPolicy;
  sync_status?: ArchiveSyncStatus;
  ingested_sha256?: string;
  last_synced_at?: string;
  last_review_id?: string;
  deleted_at?: string;
  created_at: string;
  updated_at: string;
}

export interface ArchiveLinkedDocument {
  document_id: string;
  title: string;
  relative_path: string;
  page_type: string;
  relation: string;
  created_at: string;
}

export interface ArchiveSourceSummary {
  id: string;
  filename: string;
  title?: string;
  folder_path: string;
  relative_path: string;
  kind: ArchiveFileKind;
  media_type: string;
  size: number;
  origin: ArchiveFileOrigin;
  relation: string;
  sync_status?: ArchiveSyncStatus;
  updated_at?: string;
  created_at: string;
}

export type ArchiveSearchMatchType = "filename" | "title" | "path" | "content" | "both";

export interface ArchiveSearchHit {
  file: ArchiveFile;
  space_id?: string;
  space_name?: string;
  match_type: ArchiveSearchMatchType;
  snippet: string;
  score: number;
  matched_lines?: MatchedLine[];
}

export interface MoveArchiveFolderResult {
  from_path: string;
  to_path: string;
  moved_folders: number;
  moved_files: number;
}

export interface DeleteArchiveFolderResult {
  path: string;
  mode: FolderDeleteMode;
  deleted_folders: number;
  moved_files: number;
  deleted_files: number;
  removed_storage_refs: Array<{ storage_backend: ArchiveStorageBackend; storage_key: string }>;
}

export const API_KEY_PREFIX = "llmwiki_sk_";
export const MAX_API_KEYS = 20;

export interface ApiKeyRecord {
  id: string;
  name: string;
  prefix: string;
  user_id?: string | null;
  default_space_id?: string;
  scopes?: ApiKeyScopes;
  legacy_wildcard?: boolean;
  recoverable?: boolean;
  created_at: string;
  last_used_at: string | null;
}

export type UserRole = "admin" | "member";
export type UserStatus = "active" | "disabled";

export interface UserRecord {
  id: string;
  username: string;
  display_name: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  default_space_id: string;
  allow_promote: boolean;
  session_version: number;
  has_password: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface UserWithSecret extends UserRecord {
  password_hash: string;
}

export interface UserIdentityRecord {
  id: string;
  user_id: string;
  provider_id: string;
  subject: string;
  username: string;
  email: string;
  avatar_url: string;
  created_at: string;
  updated_at: string;
}

export interface SpaceMemberRecord {
  space_id: string;
  user_id: string;
  role: SpaceRole;
  username?: string;
  display_name?: string;
  email?: string;
  user_role?: UserRole;
  user_status?: UserStatus;
  created_at: string;
  updated_at: string;
}

export type OAuthProviderPreset = "casdoor" | "github" | "oidc" | "custom";

export interface OAuthProviderRecord {
  id: string;
  name: string;
  preset: OAuthProviderPreset;
  enabled: boolean;
  client_id: string;
  client_secret: string;
  issuer_url: string;
  authorize_url: string;
  token_url: string;
  userinfo_url: string;
  jwks_url: string;
  scopes: string;
  allowed_origins: string[];
  trusted_client_ids?: string[];
  auto_create_user: boolean;
  admin_subjects: string[];
  admin_usernames: string[];
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface OAuthProviderPublicSummary {
  id: string;
  name: string;
  preset: OAuthProviderPreset;
}

export interface OAuthStateRecord {
  state: string;
  provider_id: string;
  code_verifier: string;
  nonce_hash: string;
  redirect_uri: string;
  return_to: string;
  mode: "login" | "bind";
  bind_user_id: string | null;
  expires_at: string;
  created_at: string;
}

export type ApiAuthType = "session" | "api_key" | "anonymous" | "invalid_key";
export type ApiAuthOutcome = "ok" | "unauthorized_401" | "forbidden_403" | "rate_limited_429" | "error_5xx";
export type ApiStatsRange = "1h" | "24h" | "7d" | "30d";
export type ApiStatsStatusClass = "2xx" | "3xx" | "4xx" | "5xx";
export type ApiStatsRouteSort = "count" | "error_rate" | "p95";

export interface ApiAccessLogInput {
  occurred_at: string;
  space_id?: string | null;
  method: string;
  route_template: string;
  status_code: number;
  duration_ms: number;
  auth_type: ApiAuthType;
  user_id?: string | null;
  api_key_id?: string | null;
  api_key_prefix?: string | null;
  api_key_name?: string | null;
  auth_outcome: ApiAuthOutcome;
  client_ip?: string | null;
  user_agent?: string | null;
  error_code?: string | null;
}

export interface ApiAccessLogRecord extends ApiAccessLogInput {
  id: number;
  user_id: string | null;
  api_key_id: string | null;
  api_key_prefix: string | null;
  api_key_name: string | null;
  client_ip: string | null;
  user_agent: string | null;
  error_code: string | null;
}

export interface ApiStatsFilter {
  from: string;
  to: string;
  range?: ApiStatsRange;
  method?: string;
  route?: string;
  status_class?: ApiStatsStatusClass;
  auth_type?: ApiAuthType;
  api_key_id?: string;
}

export interface ApiStatsSeriesPoint {
  bucket_start: string;
  requests: number;
  error_4xx: number;
  error_5xx: number;
  p95_ms: number;
}

export interface ApiStatsOverviewResponse {
  capabilities: {
    has_api_keys: boolean;
    scope: "global" | "user";
  };
  range: {
    key: ApiStatsRange;
    from: string;
    to: string;
    bucket: "minute" | "hour" | "day";
  };
  summary: {
    total_requests: number;
    rps: number;
    success_rate: number;
    error_4xx_rate: number;
    error_5xx_rate: number;
    avg_duration_ms: number;
    p50_ms: number;
    p95_ms: number;
    p99_ms: number;
    active_routes: number;
  };
  series: ApiStatsSeriesPoint[];
  status_distribution: Array<{ status_class: ApiStatsStatusClass; count: number }>;
  auth_sources: Array<{ auth_type: ApiAuthType; count: number }>;
}

export interface ApiStatsRouteItem {
  method: string;
  route_template: string;
  count: number;
  error_4xx: number;
  error_5xx: number;
  error_rate: number;
  avg_ms: number;
  p95_ms: number;
  p99_ms: number;
}

export interface ApiStatsRoutesResponse {
  items: ApiStatsRouteItem[];
}

export interface ApiStatsErrorsResponse {
  items: ApiAccessLogRecord[];
}

export interface ApiStatsApiKeyItem {
  api_key_id: string;
  api_key_prefix: string;
  api_key_name: string;
  user_id: string | null;
  status: "active" | "revoked";
  count: number;
  share_pct: number;
  error_4xx: number;
  error_5xx: number;
  p95_ms: number;
  last_seen_at: string | null;
}

export interface ApiStatsApiKeysResponse {
  summary: {
    total_key_requests: number;
    active_key_count: number;
    unauthorized_401_count: number;
    forbidden_403_count: number;
  };
  items: ApiStatsApiKeyItem[];
}

export interface ApiStatsApiKeyDetailResponse {
  key: {
    api_key_id: string;
    api_key_prefix: string;
    api_key_name: string;
    status: "active" | "revoked" | "invalid";
    total_requests: number;
    error_4xx: number;
    error_5xx: number;
    p95_ms: number;
    last_seen_at: string | null;
  };
  series: ApiStatsSeriesPoint[];
  top_routes: ApiStatsRouteItem[];
  error_routes: ApiStatsRouteItem[];
  recent_errors: ApiAccessLogRecord[];
}

export const ACTIVE_INGEST_REVIEW_STATUSES = new Set([
  "planning",
  "ready_for_review",
  "revising",
  "approved",
  "applying",
]);

export function isActiveIngestReviewStatus(status: string): boolean {
  return ACTIVE_INGEST_REVIEW_STATUSES.has(status.trim());
}

export function activeReviewSummaryFromReview(review: IngestReview | null): ActiveReviewSummary | null {
  if (!review || !review.id || review.status === "cancelled") return null;
  return {
    review_id: review.id,
    status: review.status,
    current_plan_version: review.current_plan_version,
    change_set_id: review.change_set_id,
  };
}

export function parseJobEventsMaxCount(raw: string): number {
  const value = raw.trim();
  if (!value) return DEFAULT_JOB_EVENTS_MAX_COUNT;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    throw new Error(`invalid ingest_job_events_max_count: "${raw}"`);
  }
  if (parsed < MIN_JOB_EVENTS_MAX_COUNT || parsed > MAX_JOB_EVENTS_MAX_COUNT) {
    throw new Error(
      `ingest_job_events_max_count must be between ${MIN_JOB_EVENTS_MAX_COUNT} and ${MAX_JOB_EVENTS_MAX_COUNT}`,
    );
  }
  return parsed;
}

export function parseSessionMsgEventsMaxCount(raw: string): number {
  const value = raw.trim();
  if (!value) return DEFAULT_SESSION_MSG_EVENTS_MAX_COUNT;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    throw new Error(`invalid session_message_events_max_count: "${raw}"`);
  }
  if (parsed < MIN_SESSION_MSG_EVENTS_MAX_COUNT || parsed > MAX_SESSION_MSG_EVENTS_MAX_COUNT) {
    throw new Error(
      `session_message_events_max_count must be between ${MIN_SESSION_MSG_EVENTS_MAX_COUNT} and ${MAX_SESSION_MSG_EVENTS_MAX_COUNT}`,
    );
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Mirror (System Digital Twin) types
// ---------------------------------------------------------------------------

export type MirrorCategoryType =
  | "canvas"
  | "architecture"
  | "flows"
  | "entities"
  | "enums"
  | "configs"
  | "data"
  | "interfaces";

export type MirrorCategoryGroupType = "canvas" | "atlas" | "registry";

export type MirrorItemStatusType = "draft" | "verified" | "deprecated";

export type MirrorLinkTargetType = "mirror_item" | "wiki_document" | "archive_file";

export interface ReverseMirrorLinkSummary {
  link_id: string;
  item_id: string;
  category: MirrorCategoryType;
  slug: string;
  title: string;
  status: MirrorItemStatusType;
  relation: string;
  auto_derived: boolean;
}

export interface MirrorFolder {
  id: string;
  space_id: string;
  category: MirrorCategoryType;
  path: string;
  display_name: string;
  description: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface MirrorFolderWithCounts extends MirrorFolder {
  direct_count: number;
  total_count: number;
}

export interface MirrorItem {
  id: string;
  space_id: string;
  category: MirrorCategoryType;
  folder_path: string;
  slug: string;
  title: string;
  subtitle: string;
  plain: string;
  aliases: string[];
  source_ref: string;
  status: MirrorItemStatusType;
  verified_at: string;
  tags: string[];
  parent_flow_id: string | null;
  sort_order: number;
  payload: Record<string, unknown>;
  markdown_body: string;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at?: string;
}

export interface MirrorItemSummary {
  id: string;
  space_id: string;
  category: MirrorCategoryType;
  folder_path: string;
  slug: string;
  title: string;
  subtitle: string;
  plain: string;
  aliases: string[];
  source_ref: string;
  status: MirrorItemStatusType;
  verified_at: string;
  tags: string[];
  parent_flow_id: string | null;
  sort_order: number;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface MirrorLink {
  id: string;
  space_id: string;
  source_item_id: string;
  target_type: MirrorLinkTargetType;
  target_id: string;
  relation: string;
  auto_derived: boolean;
  meta: Record<string, unknown>;
  created_at: string;
}

export interface MirrorLinkView extends MirrorLink {
  direction: "outgoing" | "incoming";
  peer_title: string;
  peer_subtitle?: string;
  peer_category?: MirrorCategoryType;
  peer_slug?: string;
  peer_path?: string;
}

export interface MirrorSearchOptions {
  category?: MirrorCategoryType;
  status?: MirrorItemStatusType;
  folder?: string;
  tags?: string[];
  limit?: number;
  min_cosine?: number;
}

export interface MirrorSearchHit {
  item_id: string;
  space_id: string;
  category: MirrorCategoryType;
  folder_path: string;
  slug: string;
  title: string;
  subtitle: string;
  plain: string;
  aliases?: string[];
  status: MirrorItemStatusType;
  tags: string[];
  snippet: string;
  score: number;
  match_type?: "keyword" | "semantic" | "hybrid";
  updated_at: string;
}

export interface MirrorEmbedding {
  item_id: string;
  space_id: string;
  model: string;
  dim: number;
  content_hash: string;
  embedding: number[];
}

export interface MirrorEmbeddingCandidate {
  item_id: string;
  space_id: string;
  category: MirrorCategoryType;
  slug: string;
  title: string;
  subtitle: string;
  plain: string;
  aliases: string[];
  tags: string[];
  search_text: string;
  embed_text: string;
  content_hash: string;
}

export interface MirrorCategoryOverview {
  category: MirrorCategoryType;
  group?: MirrorCategoryGroupType;
  label: string;
  description: string;
  total: number;
  verified: number;
  draft: number;
  deprecated: number;
}

export interface MirrorOverview {
  space_id: string;
  total_items: number;
  verified_items: number;
  categories: MirrorCategoryOverview[];
  top_canvases?: MirrorItemSummary[];
  top_architectures?: MirrorItemSummary[];
  top_flows: MirrorItemSummary[];
  recent_items: MirrorItemSummary[];
}

export interface MirrorTree {
  space_id: string;
  folders: MirrorFolderWithCounts[];
  items: MirrorItemSummary[];
}

export interface MoveMirrorFolderResult {
  category: MirrorCategoryType;
  from: string;
  to: string;
  folders_moved: number;
  items_moved: number;
}

export interface LintSnapshot {
  id: string;
  space_id: string;
  data_revision: number;
  stats: Record<string, unknown>;
  issues: Array<{
    severity: string;
    code: string;
    path: string;
    message: string;
    line?: number;
    domain?: string;
    target_type?: string;
    target_id?: string;
  }>;
  error_count: number;
  warning_count: number;
  info_count: number;
  issue_count: number;
  created_at: string;
}

export interface LintSnapshotSummary {
  id: string;
  space_id: string;
  data_revision: number;
  error_count: number;
  warning_count: number;
  info_count: number;
  issue_count: number;
  stats: Record<string, unknown>;
  created_at: string;
}

export interface DeleteMirrorFolderResult {
  category: MirrorCategoryType;
  path: string;
  folders_deleted: number;
  items_affected: number;
}
