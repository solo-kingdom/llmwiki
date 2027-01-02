import type { ChangeSetListFilter, ChangeSetListResult } from "./history_list.js";
import type { IngestJobListFilter, IngestJobListResult } from "./job_list.js";
import type { CacheEntry } from "../ingest/types.js";
import type {
  ActivityLog,
  ActivityLogListFilter,
  ApiAccessLogInput,
  ApiKeyRecord,
  ApiKeyScopes,
  ApiStatsApiKeyDetailResponse,
  ApiStatsApiKeysResponse,
  ApiStatsErrorsResponse,
  ApiStatsFilter,
  ApiStatsOverviewResponse,
  ApiStatsRouteSort,
  ApiStatsRoutesResponse,
  ArchiveDefaultSyncPolicy,
  ArchiveFile,
  ArchiveFileKind,
  ArchiveFilter,
  ArchiveFolder,
  ArchiveFolderWithCounts,
  ArchiveLinkedDocument,
  ArchiveNodeMetadata,
  ArchiveNodeSyncPolicy,
  ArchiveSearchHit,
  DocLanguage,
  ArchiveSearchOptions,
  ArchiveSourceSummary,
  ArchiveStorageBackend,
  ArchiveSyncStatus,
  BuildKnowledgeGraphOptions,
  ChangeSet,
  Chunk,
  ChunkEmbedding,
  DeleteArchiveFolderResult,
  DeleteFolderResult,
  DeleteMirrorFolderResult,
  Document,
  FolderDeleteMode,
  GraphData,
  GraphEdge,
  IngestExecutionMode,
  IngestJob,
  IngestJobEvent,
  IngestReview,
  IngestReviewMessage,
  IngestReviewPlan,
  IngestSession,
  IngestSessionMessage,
  IngestSessionReference,
  LintSnapshot,
  LintSnapshotSummary,
  ListDocumentsFilter,
  MirrorCategoryType,
  MirrorEmbedding,
  MirrorEmbeddingCandidate,
  MirrorFolder,
  MirrorFolderWithCounts,
  MirrorItem,
  MirrorItemStatusType,
  MirrorItemSummary,
  MirrorLink,
  MirrorLinkTargetType,
  MirrorLinkView,
  MirrorOverview,
  MirrorSearchHit,
  MirrorSearchOptions,
  MirrorTree,
  ModelInfo,
  MoveArchiveFolderResult,
  MoveDocumentResult,
  MoveFolderResult,
  MoveMirrorFolderResult,
  PageRevision,
  PageWrite,
  PageWritePreconditions,
  ProviderInfo,
  ProviderInstance,
  ProviderInstanceUpdatePatch,
  RefEdge,
  ReferenceSummary,
  ReferenceEntryInput,
  ReferenceEntryView,
  ReverseMirrorLinkSummary,
  FindSimilarDocumentsOptions,
  SearchChunk,
  SearchOptions,
  SimilarDocumentsVectorResult,
  SessionMessageEvent,
  SourceBlob,
  Space,
  SpaceMemberRecord,
  SpaceMount,
  SpaceNotifyPolicy,
  SpaceRole,
  SpaceStorageConfig,
  SpaceVisibility,
  StalePage,
  UncitedSource,
  UserIdentityRecord,
  UserRecord,
  UserRole,
  UserStatus,
  UserWithSecret,
  OAuthProviderPreset,
  OAuthProviderRecord,
  OAuthStateRecord,
  WikiFolder,
  WikiFolderWithCounts,
  Workspace,
} from "./types.js";

export interface DocumentCatalogEntry {
  id: string;
  filename: string;
  title: string;
  path: string;
  relative_path: string;
  source_kind: string;
  deleted_at?: string;
  archived_at?: string;
  aliases?: string[];
}

export interface DocumentStore {
  createDocument(doc: Document): Promise<void>;
  getDocument(id: string): Promise<Document | null>;
  getDocumentsByIds?(ids: string[]): Promise<Document[]>;
  findDocumentByName(name: string): Promise<Document | null>;
  getDocumentByPath(filename: string, dirPath: string): Promise<Document | null>;
  getDocumentByRelativePath(relativePath: string): Promise<Document | null>;
  getDocumentsByRelativePaths?(relativePaths: string[]): Promise<Document[]>;
  getWikiDocumentByID(id: string): Promise<Document | null>;
  updateDocument(
    id: string,
    content: string,
    title: string,
    tags: string[],
    date: string,
    metadata: string,
  ): Promise<void>;
  archiveDocuments(ids: string[]): Promise<number>;
  listDocuments(): Promise<Document[]>;
  listDocumentsFiltered(filter: ListDocumentsFilter): Promise<Document[]>;
  listDocumentCatalog?(filter?: { archived?: ArchiveFilter; source_kind?: string }): Promise<DocumentCatalogEntry[]>;
  listDocumentsWithContent(): Promise<Document[]>;
}

export interface IndexStore {
  storeChunks(docID: string, chunks: Chunk[]): Promise<void>;
  deleteChunks(docID: string): Promise<void>;
  searchChunks(
    query: string,
    limit: number,
    pathFilter: string,
    options?: string[] | SearchOptions,
  ): Promise<SearchChunk[]>;

  deleteReferences(sourceDocID: string): Promise<void>;
  upsertReference(sourceID: string, targetID: string, refType: string, page: number | null): Promise<void>;
  replaceReferencesInTx(sourceDocID: string, edges: RefEdge[]): Promise<void>;
  replaceReferenceEntriesInTx(docID: string, entries: ReferenceEntryInput[]): Promise<void>;
  mergeReferenceEntriesInTx(docID: string, entries: ReferenceEntryInput[]): Promise<void>;
  listReferenceEntries(docID: string): Promise<ReferenceEntryView[]>;
  listReferenceEntriesBySpace?(): Promise<Map<string, ReferenceEntryView[]>>;
  getBacklinks(docID: string): Promise<ReferenceSummary[]>;
  getForwardReferences(docID: string): Promise<ReferenceSummary[]>;
  findUncitedSources(): Promise<UncitedSource[]>;
  findStalePages(): Promise<StalePage[]>;
  propagateStaleness(docID: string): Promise<void>;
  listWikiGraphEdges(): Promise<GraphEdge[]>;
  buildKnowledgeGraph(
    limit: number,
    folderOrOptions?: string | BuildKnowledgeGraphOptions,
  ): Promise<GraphData>;

  storeChunkEmbeddings(embeddings: ChunkEmbedding[]): Promise<void>;
  searchVector(
    vector: number[],
    model: string,
    limit: number,
    pathFilter: string,
    options?: string[] | SearchOptions,
  ): Promise<SearchChunk[]>;
  chunksMissingEmbedding(model: string, limit: number, expectedDim?: number): Promise<Chunk[]>;
  markChunkEmbedError?(chunkID: string, error: string): Promise<void>;
  findSimilarDocumentsByVector?(
    model: string,
    options?: FindSimilarDocumentsOptions,
  ): Promise<SimilarDocumentsVectorResult>;
}

export type { IngestExecutionMode, PageWritePreconditions };

export interface DirectIngestCommitInput {
  changeSet: ChangeSet;
  write: PageWrite;
  job: IngestJob;
  archiveFileId?: string;
  archiveSha256?: string;
  linkRelation?: string;
  supersedeReason?: string;
  rulesHash?: string;
}

export interface DirectIngestCommitResult {
  change_set_id: string;
  document: Document;
  job: IngestJob;
}

export interface RevisionStore {
  applyChangeSet(cs: ChangeSet, writes: PageWrite[]): Promise<void>;
  commitDirectIngest?(input: DirectIngestCommitInput): Promise<DirectIngestCommitResult>;
  getChangeSet(id: string): Promise<ChangeSet | null>;
  listChangeSets(filter: ChangeSetListFilter): Promise<ChangeSetListResult>;
  listChangeSetRevisions(changeSetID: string): Promise<PageRevision[]>;
  listPageRevisions(relativePath: string, limit: number): Promise<PageRevision[]>;
  latestRevision(documentID: string): Promise<PageRevision | null>;
  getRevision(id: string): Promise<PageRevision | null>;
  undoChangeSet(changeSetID: string, actor: string): Promise<ChangeSet>;
  restoreRevision(revisionID: string, actor: string): Promise<ChangeSet>;
  seedInitialRevisions(actor: string): Promise<number>;
}

export interface SourceStore {
  createSourceBlob(blob: SourceBlob, data: Uint8Array): Promise<void>;
  getSourceBlob(id: string): Promise<{ blob: SourceBlob; data: Uint8Array } | null>;
  getSourceBlobBySHA(sha: string): Promise<{ blob: SourceBlob; data: Uint8Array } | null>;
  listSourceBlobs(): Promise<SourceBlob[]>;
  deleteSourceBlob(id: string): Promise<void>;
}

export interface JobStore {
  createIngestJob(job: IngestJob): Promise<void>;
  getIngestJob(id: string): Promise<IngestJob | null>;
  getIngestJobBySourceRef(sourceRef: string, inputType: string): Promise<IngestJob | null>;
  findQueuedArchiveSyncJob?(archiveFileId: string): Promise<IngestJob | null>;
  rescheduleQueuedArchiveSyncJob?(
    jobId: string,
    patch: { input_type?: string; source_path?: string; source_ref?: string; run_after: string },
  ): Promise<IngestJob | null>;
  cancelQueuedArchiveSyncJobs?(archiveFileId: string): Promise<number>;
  listIngestJobs(filter: IngestJobListFilter): Promise<IngestJobListResult>;
  updateIngestJobStatus(id: string, status: string): Promise<void>;
  updateIngestJobFailure(
    id: string,
    errorCode: string,
    message: string,
    missingDep: string,
    remediation: string,
  ): Promise<void>;
  markIngestJobSucceeded(id: string, summary: string): Promise<void>;
  resetIngestJobToQueued(id: string): Promise<void>;
  deleteIngestJob(id: string): Promise<void>;
  getJobLineage(id: string): Promise<IngestJob[]>;
  cancelIngestJob(id: string): Promise<boolean>;
  retryIngestJob(id: string, opts?: { force?: boolean }): Promise<IngestJob | null>;
  findActiveIngestJobBySource?(sourcePath: string, archiveFileId?: string): Promise<IngestJob | null>;
  hasRunningNonClusterIngestJobs?(excludeJobId?: string): Promise<boolean>;
  deferIngestJob?(id: string, runAfter: string, summary?: string): Promise<void>;
  dismissIngestJobs?(opts: {
    ids?: string[];
    status?: "dismissed" | "superseded";
    reason?: string;
    olderThan?: string;
    errorCodes?: string[];
  }): Promise<string[]>;
  supersedeFailedJobsBySource?(
    sourcePath: string,
    archiveFileId: string,
    byJobId: string,
    reason?: string,
  ): Promise<string[]>;
  claimNextIngestJob(runnerID: string): Promise<IngestJob | null>;
  touchIngestJobHeartbeat(jobID: string, runnerID: string): Promise<void>;
  clearIngestJobLease(jobID: string): Promise<void>;
  recoverStaleRunningJobs(): Promise<string[]>;

  insertIngestJobEvent(
    jobID: string,
    step: string,
    phase: string,
    message: string,
    payload: Record<string, unknown>,
    maxPerJob: number,
  ): Promise<void>;
  listIngestJobEvents(jobID: string, limit: number): Promise<IngestJobEvent[]>;
  trimIngestJobEvents(jobID: string, maxCount: number): Promise<void>;
  trimAllIngestJobEvents(maxCount: number): Promise<void>;
  getJobEventsMaxCount(): Promise<number>;
}

export interface SessionStore {
  countIngestSessions(): Promise<number>;
  createIngestSession(session: IngestSession): Promise<void>;
  getIngestSession(id: string): Promise<IngestSession | null>;
  listIngestSessions(): Promise<IngestSession[]>;
  updateIngestSessionStoragePath(id: string, path: string): Promise<void>;
  updateIngestSessionTitle(id: string, title: string): Promise<void>;
  updateIngestSessionStatus(id: string, status: string): Promise<void>;
  updateIngestSessionMode(id: string, mode: string): Promise<void>;
  updateIngestSessionAgent(id: string, agentKind: string, acpAgentID: string): Promise<void>;
  updateIngestSessionLLM(id: string, instanceID: string, model: string): Promise<void>;
  updateIngestSessionStatusAndTitle(id: string, status: string, title: string): Promise<void>;
  deleteIngestSession(id: string): Promise<void>;

  createIngestSessionMessage(msg: IngestSessionMessage): Promise<void>;
  getIngestSessionMessage(id: string): Promise<IngestSessionMessage | null>;
  listIngestSessionMessages(sessionID: string): Promise<IngestSessionMessage[]>;
  updateIngestSessionMessageContent(id: string, content: string, streamStatus: string): Promise<void>;
  updateIngestSessionMessageExclude(id: string, exclude: boolean): Promise<void>;
  countUserSessionMessages(sessionID: string): Promise<number>;

  upsertSessionReference(
    sessionID: string,
    documentID: string,
    relativePath: string,
    title: string,
    source: string,
  ): Promise<void>;
  listSessionReferences(sessionID: string): Promise<IngestSessionReference[]>;
  countSessionReference(sessionID: string, documentID: string): Promise<number>;

  insertSessionMessageEvent(
    messageID: string,
    step: string,
    phase: string,
    message: string,
    payload: Record<string, unknown>,
    maxPerMessage: number,
  ): Promise<void>;
  listSessionMessageEvents(messageID: string, limit: number): Promise<SessionMessageEvent[]>;
  trimSessionMessageEvents(messageID: string, maxCount: number): Promise<void>;
  getSessionMsgEventsMaxCount(): Promise<number>;
}

export interface ReviewStore {
  createIngestReview(review: IngestReview): Promise<void>;
  getIngestReview(id: string): Promise<IngestReview | null>;
  getLatestIngestReviewBySessionID(sessionID: string): Promise<IngestReview | null>;
  countIngestReviewsBySessionID(sessionID: string): Promise<number>;
  deleteIngestReview(id: string): Promise<void>;
  listIngestReviews(limit: number): Promise<IngestReview[]>;
  updateIngestReviewStatus(id: string, newStatus: string): Promise<void>;
  setIngestReviewPlanVersion(id: string, version: number): Promise<void>;
  setIngestReviewApprovedPlan(id: string, version: number): Promise<void>;
  setIngestReviewFinalJob(id: string, jobID: string): Promise<void>;
  setIngestReviewChangeSet(id: string, changeSetID: string): Promise<void>;

  createIngestReviewMessage(msg: IngestReviewMessage): Promise<void>;
  listIngestReviewMessages(reviewID: string): Promise<IngestReviewMessage[]>;
  createIngestReviewPlan(plan: IngestReviewPlan): Promise<void>;
  listIngestReviewPlans(reviewID: string): Promise<IngestReviewPlan[]>;
  getIngestReviewPlan(reviewID: string, version: number): Promise<IngestReviewPlan | null>;
  nextIngestReviewPlanVersion(reviewID: string): Promise<number>;
}

export interface ConfigStore {
  getConfig(key: string): Promise<string>;
  setConfig(key: string, value: string): Promise<void>;
  setConfigIfAbsent?(key: string, value: string): Promise<string>;
  getAllConfig(): Promise<Record<string, string>>;
  maxConcurrentJobs(): Promise<number>;
  parallelEnabled(): Promise<boolean>;
}

export interface ProviderStore {
  createProviderInstance(inst: ProviderInstance): Promise<void>;
  getProviderInstance(id: string): Promise<ProviderInstance | null>;
  listProviderInstances(): Promise<ProviderInstance[]>;
  updateProviderInstance(id: string, patch: ProviderInstanceUpdatePatch): Promise<void>;
  deleteProviderInstance(id: string): Promise<void>;

  upsertProviderInfo(providers: ProviderInfo[]): Promise<void>;
  upsertModels(models: ModelInfo[]): Promise<void>;
  listProviders(): Promise<ProviderInfo[]>;
  listModelsByProvider(providerID: string): Promise<ModelInfo[]>;
  getProviderInfo(providerID: string): Promise<ProviderInfo | null>;
  cacheIsEmpty(): Promise<boolean>;
  countCatalog(): Promise<{ provider_count: number; model_count: number }>;
}

export interface ActivityStore {
  createActivityLog(log: ActivityLog): Promise<void>;
  listActivityLogs(filter: ActivityLogListFilter): Promise<ActivityLog[]>;
  countActivityLogs(category: string, level: string): Promise<number>;
  deleteAllActivityLogs(): Promise<number>;
  trimActivityLogs(maxCount: number): Promise<number>;
  getActivityLog(id: number): Promise<ActivityLog | null>;
}

export interface WorkspaceStore {
  getWorkspace(): Promise<Workspace | null>;
  upsertWorkspace(ws: Workspace): Promise<void>;
}

export interface FolderStore {
  listFolders(excludeHidden?: boolean, includeArchived?: boolean): Promise<WikiFolderWithCounts[]>;
  getFolder(folderPath: string): Promise<WikiFolder | null>;
  ensureFolders(folderPaths: string[]): Promise<void>;
  createFolder(input: {
    path: string;
    display_name?: string;
    description?: string;
    sort_order?: number;
  }): Promise<WikiFolder>;
  updateFolder(
    folderPath: string,
    patch: { display_name?: string; description?: string; sort_order?: number },
  ): Promise<WikiFolder | null>;
  moveFolder(
    fromPath: string,
    toPath: string,
    actor?: string,
    options?: { onConflict?: "fail" | "merge" },
  ): Promise<MoveFolderResult>;
  deleteFolder(
    folderPath: string,
    mode: FolderDeleteMode,
    targetFolder?: string,
    actor?: string,
  ): Promise<DeleteFolderResult>;
  moveDocument(
    docId: string,
    targetFolder: string,
    newFilename?: string,
    actor?: string,
  ): Promise<MoveDocumentResult>;
}

export interface ApiKeyUpdatePatch {
  name?: string;
  default_space_id?: string;
  scopes?: ApiKeyScopes;
  legacy_wildcard?: boolean;
}

export interface ApiKeyStore {
  createApiKey(input: {
    id: string;
    name: string;
    key_hash: string;
    prefix: string;
    key_ciphertext?: string;
    user_id?: string | null;
    default_space_id?: string;
    scopes?: ApiKeyScopes;
    legacy_wildcard?: boolean;
  }): Promise<ApiKeyRecord>;
  listApiKeys(): Promise<ApiKeyRecord[]>;
  listApiKeysByUser?(userId: string): Promise<ApiKeyRecord[]>;
  countApiKeys(): Promise<number>;
  countApiKeysByUser?(userId: string): Promise<number>;
  findApiKeyByHash(keyHash: string): Promise<ApiKeyRecord | null>;
  getApiKeyById?(id: string): Promise<ApiKeyRecord | null>;
  getApiKeySecretById?(id: string): Promise<{ record: ApiKeyRecord; key_ciphertext: string } | null>;
  updateApiKey?(id: string, patch: ApiKeyUpdatePatch): Promise<ApiKeyRecord | null>;
  touchApiKey(id: string): Promise<void>;
  deleteApiKey(id: string): Promise<boolean>;
}

export interface ArchiveStore {
  listArchiveFolders(): Promise<ArchiveFolderWithCounts[]>;
  getArchiveFolder(folderPath: string): Promise<ArchiveFolder | null>;
  ensureArchiveFolders(folderPaths: string[]): Promise<void>;
  createArchiveFolder(input: {
    path: string;
    display_name?: string;
    description?: string;
    sort_order?: number;
    sync_policy?: ArchiveNodeSyncPolicy;
  }): Promise<ArchiveFolder>;
  updateArchiveFolder(
    folderPath: string,
    patch: {
      display_name?: string;
      description?: string;
      sort_order?: number;
      sync_policy?: ArchiveNodeSyncPolicy;
    },
  ): Promise<ArchiveFolder | null>;
  moveArchiveFolder(
    fromPath: string,
    toPath: string,
    options?: { onConflict?: "fail" | "merge" },
  ): Promise<MoveArchiveFolderResult>;
  deleteArchiveFolder(
    folderPath: string,
    mode: FolderDeleteMode,
    targetFolder?: string,
  ): Promise<DeleteArchiveFolderResult>;

  listArchiveFiles(filter?: {
    folder_path?: string;
    kind?: string;
    q?: string;
    include_deleted?: boolean;
  }): Promise<ArchiveFile[]>;
  getArchiveFile(id: string): Promise<ArchiveFile | null>;
  getArchiveFilesByIds?(ids: string[]): Promise<ArchiveFile[]>;
  getArchiveFileByRelativePath(relativePath: string): Promise<ArchiveFile | null>;
  getArchiveFilesByRelativePaths?(relativePaths: string[]): Promise<ArchiveFile[]>;
  findArchiveFileBySha256?(sha256: string, folderPath?: string): Promise<ArchiveFile | null>;
  getArchiveFileInlineBytes(id: string): Promise<Uint8Array | null>;
  createArchiveFile(
    file: ArchiveFile,
    inlineBytes: Uint8Array | null,
    searchableText?: string,
  ): Promise<ArchiveFile>;
  updateArchiveFileLocation(id: string, folderPath: string, filename: string): Promise<ArchiveFile>;
  setArchiveFileIngestJobId?(id: string, jobId: string): Promise<void>;
  updateArchiveFileTitle?(id: string, title: string): Promise<ArchiveFile | null>;
  updateArchiveFileMeta?(
    id: string,
    patch: {
      title?: string;
      source_ref?: string;
      tags?: string[];
      metadata?: ArchiveNodeMetadata;
      sync_policy?: ArchiveNodeSyncPolicy;
    },
  ): Promise<ArchiveFile | null>;
  updateArchiveFileSyncState?(
    id: string,
    patch: {
      sync_status?: ArchiveSyncStatus;
      ingested_sha256?: string;
      last_synced_at?: string;
      last_review_id?: string;
      ingest_job_id?: string;
    },
  ): Promise<ArchiveFile | null>;
  mergeDuplicateArchiveFiles?(
    keepId: string,
    dropIds: string[],
    patch?: { folderPath?: string; filename?: string; title?: string },
  ): Promise<ArchiveFile>;
  updateArchiveFileContentMeta(
    id: string,
    patch: {
      size: number;
      sha256: string;
      storage_backend: ArchiveStorageBackend;
      storage_key: string;
      inline_bytes: Uint8Array | null;
      media_type?: string;
      kind?: ArchiveFileKind;
      searchable_text?: string;
    },
  ): Promise<ArchiveFile>;
  listArchiveFilesMissingSearchText(limit?: number): Promise<ArchiveFile[]>;
  updateArchiveFileSearchableText(id: string, searchableText: string): Promise<void>;
  searchArchiveFiles(
    query: string,
    options?: ArchiveSearchOptions,
  ): Promise<ArchiveSearchHit[]>;
  listUnlinkedArchiveFiles?(): Promise<ArchiveFile[]>;
  softDeleteArchiveFile?(id: string): Promise<ArchiveFile | null>;
  deleteArchiveFile(id: string): Promise<ArchiveFile | null>;

  linkDocumentArchiveSource(
    documentId: string,
    archiveFileId: string,
    changeSetId?: string,
    relation?: string,
  ): Promise<void>;
  unlinkDocumentArchiveSource(documentId: string, archiveFileId: string): Promise<boolean>;
  listDocumentArchiveSources(documentId: string): Promise<ArchiveSourceSummary[]>;
  listDocumentArchiveSourceCountsBySpace?(): Promise<Map<string, number>>;
  listArchiveFileDocuments(archiveFileId: string): Promise<ArchiveLinkedDocument[]>;
}

export interface IngestCacheStore {
  getIngestCacheEntry?(cacheKey: string): Promise<CacheEntry | null>;
  upsertIngestCacheEntry?(cacheKey: string, entry: CacheEntry): Promise<void>;
  deleteIngestCacheEntry?(cacheKey: string): Promise<void>;
}

export interface ApiAccessStatsStore {
  insertApiAccessLogs(entries: ApiAccessLogInput[]): Promise<void>;
  purgeExpiredApiAccessLogs(beforeIso: string, batchSize?: number): Promise<number>;
  getApiStatsOverview(filter: ApiStatsFilter): Promise<ApiStatsOverviewResponse>;
  getApiStatsRoutes(
    filter: ApiStatsFilter,
    options?: { sort?: ApiStatsRouteSort; limit?: number },
  ): Promise<ApiStatsRoutesResponse>;
  getApiStatsErrors(filter: ApiStatsFilter, limit?: number): Promise<ApiStatsErrorsResponse>;
  getApiStatsApiKeys(filter: ApiStatsFilter): Promise<ApiStatsApiKeysResponse>;
  getApiStatsApiKeyDetail(keyId: string, filter: ApiStatsFilter): Promise<ApiStatsApiKeyDetailResponse | null>;
}

export interface SpaceUpdatePatch {
  name?: string;
  description?: string;
  visibility?: SpaceVisibility;
  allow_public?: boolean;
  purpose?: string;
  rules?: string;
  prompts_step_appends?: string;
  rules_supplement?: string;
  structure_policy_mode?: string;
  open_auto_folder_domains?: string[] | null;
  ingest_review_mode?: string;
  archive_default_sync_policy?: "" | ArchiveDefaultSyncPolicy;
  doc_language?: "" | DocLanguage;
  mirror_enabled?: boolean;
  storage_config?: SpaceStorageConfig;
  redaction_terms?: string[];
  notify_policy?: SpaceNotifyPolicy;
  sort_order?: number;
  archived_at?: string;
}

export interface LintSnapshotStore {
  getSpaceDataRevision?(): Promise<number>;
  bumpSpaceDataRevision?(delta?: number): Promise<number>;
  getLatestLintSnapshot?(): Promise<LintSnapshot | null>;
  saveLintSnapshot?(input: {
    data_revision: number;
    stats: Record<string, unknown>;
    issues: LintSnapshot["issues"];
    retainLimit?: number;
  }): Promise<LintSnapshot>;
  listLintSnapshots?(limit?: number): Promise<LintSnapshotSummary[]>;
  listLatestLintSnapshotsBySpaces?(spaceIds: string[]): Promise<LintSnapshotSummary[]>;
}

export interface SpaceManagementStore {
  listSpaces?(includeArchived?: boolean): Promise<Space[]>;
  getSpace?(id: string): Promise<Space | null>;
  createSpace?(input: {
    id: string;
    name: string;
    description?: string;
    kind?: "private" | "shared";
    visibility?: SpaceVisibility;
    allow_public?: boolean;
    owner_user_id?: string | null;
    purpose?: string;
    rules?: string;
    prompts_step_appends?: string;
    rules_supplement?: string;
    structure_policy_mode?: string;
    open_auto_folder_domains?: string[] | null;
    ingest_review_mode?: string;
    archive_default_sync_policy?: "" | ArchiveDefaultSyncPolicy;
    doc_language?: "" | DocLanguage;
    mirror_enabled?: boolean;
    storage_config?: SpaceStorageConfig;
    redaction_terms?: string[];
    notify_policy?: SpaceNotifyPolicy;
    sort_order?: number;
  }): Promise<Space>;
  updateSpace?(id: string, patch: SpaceUpdatePatch): Promise<Space | null>;
  deleteSpace?(id: string): Promise<boolean>;
  listSpaceMounts?(spaceId: string): Promise<SpaceMount[]>;
  setSpaceMounts?(spaceId: string, targetSpaceIds: string[]): Promise<SpaceMount[]>;
  listMountedSpaces?(spaceId: string): Promise<Space[]>;
}

export interface MultiSpaceReadStore {
  readonly spaceIds: readonly string[];
  searchChunks(
    query: string,
    limit: number,
    pathFilter: string,
    options?: string[] | SearchOptions,
  ): Promise<SearchChunk[]>;
  searchVector(
    vector: number[],
    model: string,
    limit: number,
    pathFilter: string,
    options?: string[] | SearchOptions,
  ): Promise<SearchChunk[]>;
  searchArchiveFiles(
    query: string,
    options?: ArchiveSearchOptions,
  ): Promise<ArchiveSearchHit[]>;
  listUnlinkedArchiveFiles?(): Promise<ArchiveFile[]>;
  searchMirrorItems?(
    query: string,
    options?: MirrorSearchOptions,
  ): Promise<MirrorSearchHit[]>;
  searchMirrorVector?(
    vector: number[],
    model: string,
    limit: number,
    options?: MirrorSearchOptions,
  ): Promise<MirrorSearchHit[]>;
}

export interface MirrorItemCreateInput {
  id?: string;
  category: MirrorCategoryType;
  folder_path?: string;
  slug: string;
  title: string;
  subtitle?: string;
  plain?: string;
  aliases?: string[];
  source_ref?: string;
  status?: MirrorItemStatusType;
  verified_at?: string;
  tags?: string[];
  parent_flow_id?: string | null;
  sort_order?: number;
  payload?: Record<string, unknown>;
  markdown_body?: string;
}

export interface MirrorItemUpdatePatch {
  folder_path?: string;
  slug?: string;
  title?: string;
  subtitle?: string;
  plain?: string;
  aliases?: string[];
  source_ref?: string;
  status?: MirrorItemStatusType;
  verified_at?: string;
  tags?: string[];
  parent_flow_id?: string | null;
  sort_order?: number;
  payload?: Record<string, unknown>;
  markdown_body?: string;
  expected_version?: number;
}

export interface MirrorItemListFilter {
  category?: MirrorCategoryType;
  folder_path?: string;
  recursive?: boolean;
  status?: MirrorItemStatusType;
  tag?: string;
  parent_flow_id?: string | null;
  limit?: number;
  offset?: number;
}

export interface MirrorStore {
  getMirrorOverview?(): Promise<MirrorOverview>;
  getMirrorTree?(): Promise<MirrorTree>;
  listMirrorFolders?(category?: MirrorCategoryType): Promise<MirrorFolderWithCounts[]>;
  createMirrorFolder?(
    category: MirrorCategoryType,
    path: string,
    displayName?: string,
    description?: string,
    existOk?: boolean,
  ): Promise<MirrorFolder>;
  updateMirrorFolder?(
    category: MirrorCategoryType,
    path: string,
    patch: { display_name?: string; description?: string; sort_order?: number },
  ): Promise<MirrorFolder | null>;
  moveMirrorFolder?(
    category: MirrorCategoryType,
    fromPath: string,
    toPath: string,
    onConflict?: "error" | "merge",
  ): Promise<MoveMirrorFolderResult>;
  deleteMirrorFolder?(
    category: MirrorCategoryType,
    path: string,
    mode?: FolderDeleteMode,
  ): Promise<DeleteMirrorFolderResult>;

  listMirrorItems?(filter?: MirrorItemListFilter): Promise<MirrorItemSummary[]>;
  getMirrorItem?(id: string): Promise<MirrorItem | null>;
  getMirrorItemBySlug?(category: MirrorCategoryType, slug: string): Promise<MirrorItem | null>;
  batchGetMirrorItems?(ids: string[]): Promise<MirrorItem[]>;
  createMirrorItem?(input: MirrorItemCreateInput): Promise<MirrorItem>;
  updateMirrorItem?(id: string, patch: MirrorItemUpdatePatch): Promise<MirrorItem | null>;
  deleteMirrorItem?(id: string): Promise<boolean>;
  searchMirrorItems?(query: string, options?: MirrorSearchOptions): Promise<MirrorSearchHit[]>;
  searchMirrorVector?(
    vector: number[],
    model: string,
    limit: number,
    options?: MirrorSearchOptions,
  ): Promise<MirrorSearchHit[]>;
  mirrorItemsMissingEmbedding?(
    model: string,
    limit: number,
    expectedDim?: number,
  ): Promise<MirrorEmbeddingCandidate[]>;
  storeMirrorEmbeddings?(embeddings: MirrorEmbedding[]): Promise<void>;

  listMirrorLinks?(itemId: string): Promise<{ outgoing: MirrorLinkView[]; incoming: MirrorLinkView[] }>;
  listMirrorDeadLinks?(): Promise<
    Array<{
      id: string;
      source_item_id: string;
      source_category: MirrorCategoryType;
      source_slug: string;
      source_title: string;
      target_type: MirrorLinkTargetType;
      target_id: string;
      relation: string;
      auto_derived: boolean;
    }>
  >;
  listMirrorLinkedDocumentIds?(): Promise<string[]>;
  createMirrorLink?(input: {
    source_item_id: string;
    target_type: MirrorLinkTargetType;
    target_id: string;
    relation?: string;
    meta?: Record<string, unknown>;
  }): Promise<MirrorLink>;
  deleteMirrorLink?(linkId: string): Promise<boolean>;
  listMirrorLinksByTarget?(
    targetType: MirrorLinkTargetType,
    targetId: string,
  ): Promise<ReverseMirrorLinkSummary[]>;
  syncWikiDocumentBlueprintLinks?(
    docId: string,
    sourceItemIds: string[],
    opts?: { relation?: string; note?: string },
  ): Promise<{ added: number; removed: number }>;
  deleteMirrorLinksForTarget?(
    targetType: MirrorLinkTargetType,
    targetId: string,
  ): Promise<number>;
  syncAutoMirrorLinks?(
    sourceItemId: string,
    links: Array<{
      target_type: MirrorLinkTargetType;
      target_id: string;
      relation: string;
      meta?: Record<string, unknown>;
    }>,
  ): Promise<void>;
  getMirrorFlowBreadcrumbs?(flowId: string): Promise<Array<{ id: string; slug: string; title: string }>>;
}

export interface UserStore {
  countUsers?(): Promise<number>;
  countActiveAdmins?(): Promise<number>;
  listUsers?(): Promise<UserRecord[]>;
  getUserById?(id: string): Promise<UserWithSecret | null>;
  getUserByUsername?(username: string): Promise<UserWithSecret | null>;
  createUser?(input: {
    id?: string;
    username: string;
    display_name?: string;
    email?: string;
    password_hash?: string;
    role?: UserRole;
    status?: UserStatus;
    default_space_id?: string;
    allow_promote?: boolean;
  }): Promise<UserRecord>;
  updateUser?(
    id: string,
    patch: {
      display_name?: string;
      email?: string;
      password_hash?: string;
      role?: UserRole;
      status?: UserStatus;
      default_space_id?: string;
      allow_promote?: boolean;
      bump_session_version?: boolean;
    },
  ): Promise<UserRecord | null>;
  deleteUser?(id: string): Promise<boolean>;
  touchUserLogin?(id: string): Promise<void>;

  listUserSpaceRoles?(userId: string): Promise<Record<string, SpaceRole>>;
  listSpaceMembers?(spaceId: string): Promise<SpaceMemberRecord[]>;
  upsertSpaceMember?(spaceId: string, userId: string, role: SpaceRole): Promise<SpaceMemberRecord>;
  deleteSpaceMember?(spaceId: string, userId: string): Promise<boolean>;

  listUserIdentities?(userId: string): Promise<UserIdentityRecord[]>;
  findUserIdentity?(providerId: string, subject: string): Promise<UserIdentityRecord | null>;
  createUserIdentity?(input: {
    id?: string;
    user_id: string;
    provider_id: string;
    subject: string;
    username?: string;
    email?: string;
    avatar_url?: string;
  }): Promise<UserIdentityRecord>;
  deleteUserIdentity?(id: string, userId?: string): Promise<boolean>;
}

export interface OAuthStore {
  listOAuthProviders?(onlyEnabled?: boolean): Promise<OAuthProviderRecord[]>;
  getOAuthProvider?(id: string): Promise<OAuthProviderRecord | null>;
  upsertOAuthProvider?(input: {
    id: string;
    name: string;
    preset: OAuthProviderPreset;
    enabled: boolean;
    client_id: string;
    client_secret?: string;
    issuer_url?: string;
    authorize_url: string;
    token_url: string;
    userinfo_url?: string;
    jwks_url?: string;
    scopes?: string;
    allowed_origins?: string[];
    trusted_client_ids?: string[];
    auto_create_user?: boolean;
    admin_subjects?: string[];
    admin_usernames?: string[];
    sort_order?: number;
  }): Promise<OAuthProviderRecord>;
  deleteOAuthProvider?(id: string): Promise<boolean>;
  createOAuthState?(input: Omit<OAuthStateRecord, "created_at">): Promise<OAuthStateRecord>;
  consumeOAuthState?(state: string): Promise<OAuthStateRecord | null>;
  purgeExpiredOAuthStates?(nowIso?: string): Promise<number>;
}

export interface Store
  extends DocumentStore,
    FolderStore,
    ArchiveStore,
    IndexStore,
    RevisionStore,
    SourceStore,
    JobStore,
    SessionStore,
    ReviewStore,
    ConfigStore,
    ProviderStore,
    ActivityStore,
    WorkspaceStore,
    ApiKeyStore,
    IngestCacheStore,
    ApiAccessStatsStore,
    SpaceManagementStore,
    LintSnapshotStore,
    MirrorStore,
    UserStore,
    OAuthStore {
  readonly spaceId?: string;
  forSpace?(spaceId: string): Store;
  forSpaces?(spaceIds: string[]): MultiSpaceReadStore;
  close(): Promise<void>;
}

export function scopedStore(db: Store, spaceId: string): Store {
  return typeof db.forSpace === "function" ? db.forSpace(spaceId) : db;
}
