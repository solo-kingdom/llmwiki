import type { Context } from "hono";
import {
  folderPathFromWikiRelPath,
  isWikiSystemPath,
  PAGE_TYPE_TO_WIKI_SUBDIR,
  wikiPageType,
} from "../engine/wiki_org.js";
import { getAuthContext, getEffectiveSpaceRole, hasSpaceRole } from "../server/auth.js";
import type { ChangeSetListResult } from "../store/history_list.js";
import { scopedStore } from "../store/interfaces.js";
import type { IngestJobListResult } from "../store/job_list.js";
import { todayIsoDate } from "../store/postgres/doc_meta.js";
import {
  DEFAULT_SPACE_ID,
  type ArchiveFile,
  type Document,
  type GraphEdge,
  type IngestReview,
  type MirrorItemSummary,
  type Space,
  type SpaceKind,
  type SpaceRole,
  type WikiFolderWithCounts,
} from "../store/types.js";
import { parseQueryInt, writeError, writeJson, type ApiContext } from "./context.js";

const DEFAULT_DASHBOARD_LIMIT = 8;
const MAX_DASHBOARD_LIMIT = 30;
const DEFAULT_DASHBOARD_DAYS = 7;
const MAX_DASHBOARD_DAYS = 90;

export interface DashboardSummary {
  wiki_active: number;
  wiki_archived: number;
  wiki_draft: number;
  wiki_validated: number;
  wiki_deprecated: number;
  review_overdue: number;
  archive_files: number;
  recent_created_pages: number;
  recent_updated_pages: number;
  recent_changes: number;
  jobs_running: number;
  jobs_failed: number;
  reviews_pending: number;
  last_updated: string;
}

export interface DashboardDailyPoint {
  date: string;
  created: number;
  updated: number;
}

export interface DashboardHeatmapPoint {
  date: string;
  created: number;
  updated: number;
  total: number;
}

export interface DashboardMirrorSummary {
  enabled: boolean;
  total_items: number;
  verified: number;
  draft: number;
  deprecated: number;
  by_category: Record<string, number>;
}

export interface DashboardHealthSummary {
  verified_ratio: number;
  overdue_count: number;
  orphan_count: number;
  dirty_archive_count: number;
  untracked_archive_count: number;
}

export interface DashboardPageItem {
  id: string;
  title: string;
  filename: string;
  relative_path: string;
  folder_path: string;
  page_type: string;
  page_status: string;
  confidence: string;
  created_at: string;
  updated_at: string;
  review_after: string;
  space_id?: string;
  space_name?: string;
}

export interface DashboardChangeItem {
  id: string;
  kind: string;
  summary: string;
  source_filename: string;
  page_count: number;
  created_at: string;
  space_id?: string;
  space_name?: string;
}

export interface DashboardJobItem {
  id: string;
  input_type: string;
  source_path: string;
  source_ref: string;
  status: string;
  result_summary: string;
  error_message: string;
  created_at: string;
  updated_at: string;
  space_id?: string;
  space_name?: string;
}

export interface DashboardArchiveItem {
  id: string;
  title: string;
  filename: string;
  folder_path: string;
  relative_path: string;
  media_type: string;
  kind: string;
  size: number;
  origin: string;
  created_at: string;
  updated_at: string;
  space_id?: string;
  space_name?: string;
}

export interface DashboardReviewItem {
  id: string;
  session_id: string;
  archive_source_path: string;
  status: string;
  review_mode?: "manual" | "auto";
  trigger_reason?: string;
  created_at: string;
  updated_at: string;
  space_id?: string;
  space_name?: string;
}

export interface DashboardSpaceOverview {
  id: string;
  name: string;
  description: string;
  kind: SpaceKind;
  role: SpaceRole;
  wiki_active: number;
  archive_files: number;
  recent_created_pages: number;
  recent_updated_pages: number;
  jobs_running: number;
  jobs_failed: number;
  reviews_pending: number;
  review_overdue: number;
  last_updated: string;
}

export interface DashboardResponse {
  scope?: "space" | "all";
  space_id: string;
  window_days: number;
  summary: DashboardSummary;
  spaces: DashboardSpaceOverview[];
  page_types: Record<string, number>;
  daily_activity: DashboardDailyPoint[];
  recent_created: DashboardPageItem[];
  recent_updated: DashboardPageItem[];
  recent_changes: DashboardChangeItem[];
  recent_jobs: DashboardJobItem[];
  recent_archives: DashboardArchiveItem[];
  recent_reviews?: DashboardReviewItem[];
  overdue_pages: DashboardPageItem[];
  folder_names: Record<string, string>;
  folder_names_by_space?: Record<string, Record<string, string>>;
  mirror_summary?: DashboardMirrorSummary;
  health?: DashboardHealthSummary;
  heatmap_90d?: DashboardHeatmapPoint[];
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function emptyPageTypes(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const pageType of Object.keys(PAGE_TYPE_TO_WIKI_SUBDIR)) out[pageType] = 0;
  return out;
}

function parseTimestampMs(raw: string | undefined): number {
  if (!raw) return 0;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? 0 : ms;
}

function utcDateKey(raw: string | undefined): string {
  if (!raw) return "";
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) return "";
  return new Date(ms).toISOString().slice(0, 10);
}

function buildDailyWindow(days: number, now: Date): {
  keys: string[];
  map: Map<string, DashboardDailyPoint>;
  sinceMs: number;
  sinceIso: string;
} {
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const startUtc = new Date(todayUtc.getTime() - (days - 1) * 86_400_000);
  const keys: string[] = [];
  const map = new Map<string, DashboardDailyPoint>();
  for (let i = 0; i < days; i += 1) {
    const day = new Date(startUtc.getTime() + i * 86_400_000).toISOString().slice(0, 10);
    keys.push(day);
    map.set(day, { date: day, created: 0, updated: 0 });
  }
  return {
    keys,
    map,
    sinceMs: startUtc.getTime(),
    sinceIso: startUtc.toISOString(),
  };
}

function toPageItem(doc: Document, spaceId?: string, spaceName?: string): DashboardPageItem {
  const relPath = doc.relative_path || doc.path;
  return {
    id: doc.id,
    title: doc.title || doc.filename,
    filename: doc.filename,
    relative_path: relPath,
    folder_path: folderPathFromWikiRelPath(relPath),
    page_type: doc.page_type || wikiPageType(relPath),
    page_status: doc.page_status ?? "",
    confidence: doc.confidence ?? "",
    created_at: doc.created_at || "",
    updated_at: doc.updated_at || "",
    review_after: doc.review_after ?? "",
    ...(spaceId ? { space_id: spaceId } : {}),
    ...(spaceName ? { space_name: spaceName } : {}),
  };
}

function emptyMirrorByCategory(): Record<string, number> {
  return {
    architecture: 0,
    flows: 0,
    entities: 0,
    enums: 0,
    configs: 0,
    data: 0,
    interfaces: 0,
  };
}

interface SpaceDashboardData {
  spaceId: string;
  spaceName: string;
  summary: DashboardSummary;
  pageTypes: Record<string, number>;
  dailyCounts: Map<string, DashboardDailyPoint>;
  heatmapCounts: Map<string, DashboardDailyPoint>;
  recentCreated: DashboardPageItem[];
  recentUpdated: DashboardPageItem[];
  recentChanges: DashboardChangeItem[];
  recentJobs: DashboardJobItem[];
  recentArchives: DashboardArchiveItem[];
  recentReviews: DashboardReviewItem[];
  overduePages: DashboardPageItem[];
  folderNames: Record<string, string>;
  mirrorSummary: DashboardMirrorSummary;
  orphanCount: number;
  dirtyArchiveCount: number;
  untrackedArchiveCount: number;
}

async function collectSpaceDashboardData(
  spaceDb: ApiContext["db"],
  opts: {
    spaceId: string;
    spaceName: string;
    mirrorEnabledFlag: boolean;
    limit: number;
    days: number;
    now: Date;
    today: string;
  },
): Promise<SpaceDashboardData> {
  const { spaceId, spaceName, mirrorEnabledFlag, limit, days, now, today } = opts;
  const window = buildDailyWindow(days, now);
  const heatmapWindow = buildDailyWindow(MAX_DASHBOARD_DAYS, now);
  const emptyChangeResult: ChangeSetListResult = {
    changes: [],
    total: 0,
    limit,
    offset: 0,
    has_more: false,
    counts: { ingest: 0, review_apply: 0, rollback: 0, manual: 0, delete: 0, import: 0, promote: 0 },
  };
  const emptyJobResult: IngestJobListResult = {
    jobs: [],
    total: 0,
    counts: { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
  };

  const [
    docs,
    archiveFiles,
    changeResult,
    windowChangeResult,
    jobResult,
    reviews,
    folders,
    wikiGraphEdges,
    mirrorItems,
  ] = await Promise.all([
    typeof spaceDb.listDocumentsFiltered === "function"
      ? spaceDb.listDocumentsFiltered({ archived: "include" })
      : Promise.resolve([] as Document[]),
    typeof spaceDb.listArchiveFiles === "function"
      ? spaceDb.listArchiveFiles().catch(() => [] as ArchiveFile[])
      : Promise.resolve([] as ArchiveFile[]),
    typeof spaceDb.listChangeSets === "function"
      ? spaceDb
          .listChangeSets({ kinds: [], query: "", from: "", to: "", before: "", limit, offset: 0 })
          .catch(() => emptyChangeResult)
      : Promise.resolve(emptyChangeResult),
    typeof spaceDb.listChangeSets === "function"
      ? spaceDb
          .listChangeSets({ kinds: [], query: "", from: window.sinceIso, to: "", before: "", limit: 1, offset: 0 })
          .catch(() => emptyChangeResult)
      : Promise.resolve(emptyChangeResult),
    typeof spaceDb.listIngestJobs === "function"
      ? spaceDb
          .listIngestJobs({ statuses: [], inputType: "", query: "", limit, offset: 0 })
          .catch(() => emptyJobResult)
      : Promise.resolve(emptyJobResult),
    typeof spaceDb.listIngestReviews === "function"
      ? spaceDb.listIngestReviews(50).catch(() => [] as IngestReview[])
      : Promise.resolve([] as IngestReview[]),
    typeof spaceDb.listFolders === "function"
      ? spaceDb.listFolders().catch(() => [] as WikiFolderWithCounts[])
      : Promise.resolve([] as WikiFolderWithCounts[]),
    typeof spaceDb.listWikiGraphEdges === "function"
      ? spaceDb.listWikiGraphEdges().catch(() => [] as GraphEdge[])
      : Promise.resolve([] as GraphEdge[]),
    typeof spaceDb.listMirrorItems === "function"
      ? spaceDb.listMirrorItems().catch(() => [] as MirrorItemSummary[])
      : Promise.resolve([] as MirrorItemSummary[]),
  ]);

  const pageTypes = emptyPageTypes();
  const activePages: Document[] = [];
  const overdueDocs: Document[] = [];

  let wikiArchived = 0;
  let wikiDraft = 0;
  let wikiValidated = 0;
  let wikiDeprecated = 0;
  let recentCreatedPages = 0;
  let recentUpdatedPages = 0;
  let lastUpdated = "";

  for (const doc of docs) {
    if (doc.updated_at && doc.updated_at > lastUpdated) {
      lastUpdated = doc.updated_at;
    }
    if (doc.source_kind !== "wiki" || isWikiSystemPath(doc.relative_path)) continue;

    if (doc.archived_at) {
      wikiArchived += 1;
      continue;
    }

    activePages.push(doc);
    const pt = doc.page_type || wikiPageType(doc.relative_path);
    if (PAGE_TYPE_TO_WIKI_SUBDIR[pt]) {
      pageTypes[pt] = (pageTypes[pt] ?? 0) + 1;
    }

    if (doc.page_status === "draft") wikiDraft += 1;
    else if (doc.page_status === "validated") wikiValidated += 1;
    else if (doc.page_status === "deprecated") wikiDeprecated += 1;

    if (doc.review_after && doc.review_after < today) {
      overdueDocs.push(doc);
    }

    const createdMs = parseTimestampMs(doc.created_at || doc.updated_at);
    if (createdMs >= window.sinceMs) {
      recentCreatedPages += 1;
    }
    const updatedMs = parseTimestampMs(doc.updated_at || doc.created_at);
    if (updatedMs >= window.sinceMs) {
      recentUpdatedPages += 1;
    }

    const createdDay = utcDateKey(doc.created_at || doc.updated_at);
    const createdPoint = window.map.get(createdDay);
    if (createdPoint) createdPoint.created += 1;
    const hmCreated = heatmapWindow.map.get(createdDay);
    if (hmCreated) hmCreated.created += 1;

    const updatedDay = utcDateKey(doc.updated_at || doc.created_at);
    const updatedPoint = window.map.get(updatedDay);
    if (updatedPoint) updatedPoint.updated += 1;
    const hmUpdated = heatmapWindow.map.get(updatedDay);
    if (hmUpdated) hmUpdated.updated += 1;
  }

  const recentCreated = [...activePages]
    .sort((a, b) => compareTimeDesc(a.created_at || a.updated_at, b.created_at || b.updated_at))
    .slice(0, limit)
    .map((doc) => toPageItem(doc, spaceId, spaceName));

  const recentUpdated = [...activePages]
    .sort((a, b) => compareTimeDesc(a.updated_at || a.created_at, b.updated_at || b.created_at))
    .slice(0, limit)
    .map((doc) => toPageItem(doc, spaceId, spaceName));

  const overduePages = [...overdueDocs]
    .sort((a, b) => (a.review_after ?? "").localeCompare(b.review_after ?? ""))
    .slice(0, limit)
    .map((doc) => toPageItem(doc, spaceId, spaceName));

  const spaceMeta = {
    ...(spaceId ? { space_id: spaceId } : {}),
    ...(spaceName ? { space_name: spaceName } : {}),
  };

  const recentChanges: DashboardChangeItem[] = changeResult.changes.slice(0, limit).map((item) => ({
    id: item.id,
    kind: item.kind,
    summary: item.summary ?? "",
    source_filename: item.source_filename ?? "",
    page_count: item.page_count ?? 0,
    created_at: item.created_at ?? "",
    ...spaceMeta,
  }));

  const recentJobs: DashboardJobItem[] = jobResult.jobs.slice(0, limit).map((job) => ({
    id: job.id,
    input_type: job.input_type,
    source_path: job.source_path,
    source_ref: job.source_ref,
    status: job.status,
    result_summary: job.result_summary,
    error_message: job.error_message,
    created_at: job.created_at,
    updated_at: job.updated_at,
    ...spaceMeta,
  }));

  const recentArchives: DashboardArchiveItem[] = [...archiveFiles]
    .sort((a, b) => compareTimeDesc(a.created_at || a.updated_at, b.created_at || b.updated_at))
    .slice(0, limit)
    .map((file) => ({
      id: file.id,
      title: file.title || file.filename,
      filename: file.filename,
      folder_path: file.folder_path,
      relative_path: file.relative_path,
      media_type: file.media_type,
      kind: file.kind,
      size: file.size,
      origin: file.origin,
      created_at: file.created_at,
      updated_at: file.updated_at,
      ...spaceMeta,
    }));

  const pendingReviews = reviews.filter((r) => r.status === "ready_for_review");
  const recentReviews: DashboardReviewItem[] = [...pendingReviews]
    .sort((a, b) => compareTimeDesc(a.updated_at || a.created_at, b.updated_at || b.created_at))
    .slice(0, limit)
    .map((review) => ({
      id: review.id,
      session_id: review.session_id ?? "",
      archive_source_path: review.archive_source_path ?? "",
      status: review.status,
      ...(review.review_mode ? { review_mode: review.review_mode } : {}),
      ...(review.trigger_reason ? { trigger_reason: review.trigger_reason } : {}),
      created_at: review.created_at ?? "",
      updated_at: review.updated_at ?? "",
      ...spaceMeta,
    }));

  for (const file of archiveFiles) {
    const ts = file.updated_at || file.created_at;
    if (ts && ts > lastUpdated) lastUpdated = ts;
  }
  if (recentChanges[0]?.created_at && recentChanges[0].created_at > lastUpdated) {
    lastUpdated = recentChanges[0].created_at;
  }

  const folderNames: Record<string, string> = {};
  for (const folder of folders) {
    if (folder.path && folder.display_name?.trim()) {
      folderNames[folder.path] = folder.display_name.trim();
    }
  }

  const reviewsPending = pendingReviews.length;
  const jobsRunning = (jobResult.counts.queued ?? 0) + (jobResult.counts.running ?? 0);
  const jobsFailed = jobResult.counts.failed ?? 0;

  const mirrorByCategory = emptyMirrorByCategory();
  let mirrorVerified = 0;
  let mirrorDraft = 0;
  let mirrorDeprecated = 0;
  for (const item of mirrorItems) {
    mirrorByCategory[item.category] = (mirrorByCategory[item.category] ?? 0) + 1;
    if (item.status === "verified") mirrorVerified += 1;
    else if (item.status === "deprecated") mirrorDeprecated += 1;
    else mirrorDraft += 1;
  }
  const mirrorSummary: DashboardMirrorSummary = {
    enabled: mirrorEnabledFlag || mirrorItems.length > 0,
    total_items: mirrorItems.length,
    verified: mirrorVerified,
    draft: mirrorDraft,
    deprecated: mirrorDeprecated,
    by_category: mirrorByCategory,
  };

  const connectedWikiPaths = new Set<string>();
  for (const edge of wikiGraphEdges) {
    if (edge.source) connectedWikiPaths.add(edge.source);
    if (edge.target) connectedWikiPaths.add(edge.target);
  }
  let orphanCount = 0;
  for (const doc of activePages) {
    const rel = doc.relative_path || doc.path;
    if (!rel || rel === "wiki/overview.md" || doc.filename === "_overview.md") continue;
    if (!connectedWikiPaths.has(rel)) orphanCount += 1;
  }
  let dirtyArchiveCount = 0;
  let untrackedArchiveCount = 0;
  for (const file of archiveFiles) {
    if (file.sync_status === "dirty") dirtyArchiveCount += 1;
    else if (!file.sync_status || file.sync_status === "untracked") untrackedArchiveCount += 1;
  }

  return {
    spaceId,
    spaceName,
    summary: {
      wiki_active: activePages.length,
      wiki_archived: wikiArchived,
      wiki_draft: wikiDraft,
      wiki_validated: wikiValidated,
      wiki_deprecated: wikiDeprecated,
      review_overdue: overdueDocs.length,
      archive_files: archiveFiles.length,
      recent_created_pages: recentCreatedPages,
      recent_updated_pages: recentUpdatedPages,
      recent_changes: windowChangeResult.total,
      jobs_running: jobsRunning,
      jobs_failed: jobsFailed,
      reviews_pending: reviewsPending,
      last_updated: lastUpdated,
    },
    pageTypes,
    dailyCounts: window.map,
    heatmapCounts: heatmapWindow.map,
    recentCreated,
    recentUpdated,
    recentChanges,
    recentJobs,
    recentArchives,
    recentReviews,
    overduePages,
    folderNames,
    mirrorSummary,
    orphanCount,
    dirtyArchiveCount,
    untrackedArchiveCount,
  };
}

function toSpaceOverview(
  space: Pick<Space, "id" | "name" | "description" | "kind">,
  role: SpaceRole,
  summary: DashboardSummary,
): DashboardSpaceOverview {
  return {
    id: space.id,
    name: space.name,
    description: space.description ?? "",
    kind: space.kind,
    role,
    wiki_active: summary.wiki_active,
    archive_files: summary.archive_files,
    recent_created_pages: summary.recent_created_pages,
    recent_updated_pages: summary.recent_updated_pages,
    jobs_running: summary.jobs_running,
    jobs_failed: summary.jobs_failed,
    reviews_pending: summary.reviews_pending,
    review_overdue: summary.review_overdue,
    last_updated: summary.last_updated,
  };
}

function mergeDailyMaps(
  keys: string[],
  maps: Array<Map<string, DashboardDailyPoint>>,
): DashboardDailyPoint[] {
  return keys.map((key) => {
    let created = 0;
    let updated = 0;
    for (const map of maps) {
      const pt = map.get(key);
      if (pt) {
        created += pt.created;
        updated += pt.updated;
      }
    }
    return { date: key, created, updated };
  });
}

function compareTimeDesc(a: string, b: string): number {
  const diff = parseTimestampMs(b) - parseTimestampMs(a);
  if (diff !== 0) return diff;
  return b.localeCompare(a);
}

async function buildSpaceOverview(
  space: Space,
  role: SpaceRole,
  rootDb: ApiContext["db"],
  sinceMs: number,
  today: string,
): Promise<DashboardSpaceOverview> {
  const base: DashboardSpaceOverview = {
    id: space.id,
    name: space.name,
    description: space.description ?? "",
    kind: space.kind,
    role,
    wiki_active: 0,
    archive_files: 0,
    recent_created_pages: 0,
    recent_updated_pages: 0,
    jobs_running: 0,
    jobs_failed: 0,
    reviews_pending: 0,
    review_overdue: 0,
    last_updated: "",
  };
  if (typeof rootDb.forSpace !== "function") {
    return base;
  }

  const spaceDb = scopedStore(rootDb, space.id);
  const emptyJobResult: IngestJobListResult = {
    jobs: [],
    total: 0,
    counts: { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
  };
  const [docs, archiveFiles, jobResult, reviews] = await Promise.all([
    typeof spaceDb.listDocumentsFiltered === "function"
      ? spaceDb.listDocumentsFiltered({ source_kind: "wiki", archived: "exclude" }).catch(() => [] as Document[])
      : Promise.resolve([] as Document[]),
    typeof spaceDb.listArchiveFiles === "function"
      ? spaceDb.listArchiveFiles().catch(() => [] as ArchiveFile[])
      : Promise.resolve([] as ArchiveFile[]),
    typeof spaceDb.listIngestJobs === "function"
      ? spaceDb
          .listIngestJobs({ statuses: [], inputType: "", query: "", limit: 1, offset: 0 })
          .catch(() => emptyJobResult)
      : Promise.resolve(emptyJobResult),
    typeof spaceDb.listIngestReviews === "function"
      ? spaceDb.listIngestReviews(50).catch(() => [] as IngestReview[])
      : Promise.resolve([] as IngestReview[]),
  ]);

  let wikiActive = 0;
  let reviewOverdue = 0;
  let recentCreatedPages = 0;
  let recentUpdatedPages = 0;
  let lastUpdated = "";

  for (const doc of docs) {
    if (doc.updated_at && doc.updated_at > lastUpdated) {
      lastUpdated = doc.updated_at;
    }
    if (doc.source_kind !== "wiki" || isWikiSystemPath(doc.relative_path) || doc.archived_at) {
      continue;
    }
    wikiActive += 1;
    if (doc.review_after && doc.review_after < today) {
      reviewOverdue += 1;
    }
    const createdMs = parseTimestampMs(doc.created_at || doc.updated_at);
    if (createdMs >= sinceMs) {
      recentCreatedPages += 1;
    }
    const updatedMs = parseTimestampMs(doc.updated_at || doc.created_at);
    if (updatedMs >= sinceMs) {
      recentUpdatedPages += 1;
    }
  }

  for (const file of archiveFiles) {
    const ts = file.updated_at || file.created_at;
    if (ts && ts > lastUpdated) lastUpdated = ts;
  }

  return {
    ...base,
    wiki_active: wikiActive,
    archive_files: archiveFiles.length,
    recent_created_pages: recentCreatedPages,
    recent_updated_pages: recentUpdatedPages,
    jobs_running: (jobResult.counts.queued ?? 0) + (jobResult.counts.running ?? 0),
    jobs_failed: jobResult.counts.failed ?? 0,
    reviews_pending: reviews.filter((r) => r.status === "ready_for_review").length,
    review_overdue: reviewOverdue,
    last_updated: lastUpdated,
  };
}

export function dashboardApi(ctx: ApiContext) {
  return {
    async getDashboard(c: Context): Promise<Response> {
      const limit = clampInt(parseQueryInt(c, "limit", DEFAULT_DASHBOARD_LIMIT), 1, MAX_DASHBOARD_LIMIT);
      const days = clampInt(parseQueryInt(c, "days", DEFAULT_DASHBOARD_DAYS), 1, MAX_DASHBOARD_DAYS);
      const isAllScope = c.req.query("scope")?.trim().toLowerCase() === "all";
      const now = new Date();
      const today = todayIsoDate();
      const window = buildDailyWindow(days, now);
      const heatmapWindow = buildDailyWindow(MAX_DASHBOARD_DAYS, now);
      const currentSpaceId = ctx.spaceId || DEFAULT_SPACE_ID;
      const rootDb = ctx.globalDb ?? ctx.db;
      const auth = getAuthContext(c);

      try {
        if (isAllScope) {
          let collectedSpaces: Array<{
            space: Pick<Space, "id" | "name" | "description" | "kind">;
            role: SpaceRole;
            data: SpaceDashboardData;
          }> = [];
          if (typeof rootDb.listSpaces === "function") {
            const allSpaces = await rootDb.listSpaces(false).catch(() => [] as Space[]);
            const visibleSpaces = allSpaces.filter((s) => hasSpaceRole(auth, s.id, "r"));
            collectedSpaces = await Promise.all(
              visibleSpaces.map(async (space) => {
                const role = getEffectiveSpaceRole(auth, space.id) ?? "r";
                const spaceDb = space.id === currentSpaceId ? ctx.db : scopedStore(rootDb, space.id);
                const data = await collectSpaceDashboardData(spaceDb, {
                  spaceId: space.id,
                  spaceName: space.name,
                  mirrorEnabledFlag: Boolean(space.mirror_enabled),
                  limit,
                  days,
                  now,
                  today,
                });
                return { space, role, data };
              }),
            );
          } else {
            const fallbackData = await collectSpaceDashboardData(ctx.db, {
              spaceId: currentSpaceId,
              spaceName: "",
              mirrorEnabledFlag: false,
              limit,
              days,
              now,
              today,
            });
            collectedSpaces = [
              {
                space: {
                  id: currentSpaceId,
                  name: currentSpaceId,
                  description: "",
                  kind: "private",
                },
                role: getEffectiveSpaceRole(auth, currentSpaceId) ?? "r",
                data: fallbackData,
              },
            ];
          }

          const summary: DashboardSummary = {
            wiki_active: 0,
            wiki_archived: 0,
            wiki_draft: 0,
            wiki_validated: 0,
            wiki_deprecated: 0,
            review_overdue: 0,
            archive_files: 0,
            recent_created_pages: 0,
            recent_updated_pages: 0,
            recent_changes: 0,
            jobs_running: 0,
            jobs_failed: 0,
            reviews_pending: 0,
            last_updated: "",
          };
          const pageTypes = emptyPageTypes();
          const mirrorByCategory = emptyMirrorByCategory();
          let mirrorEnabled = false;
          let mirrorTotal = 0;
          let mirrorVerified = 0;
          let mirrorDraft = 0;
          let mirrorDeprecated = 0;
          let orphanCount = 0;
          let dirtyArchiveCount = 0;
          let untrackedArchiveCount = 0;

          const allCreated: DashboardPageItem[] = [];
          const allUpdated: DashboardPageItem[] = [];
          const allOverdue: DashboardPageItem[] = [];
          const allChanges: DashboardChangeItem[] = [];
          const allJobs: DashboardJobItem[] = [];
          const allArchives: DashboardArchiveItem[] = [];
          const allReviews: DashboardReviewItem[] = [];
          const folderNames: Record<string, string> = {};
          const folderNamesBySpace: Record<string, Record<string, string>> = {};
          const spaces: DashboardSpaceOverview[] = [];

          for (const { space, role, data } of collectedSpaces) {
            spaces.push(toSpaceOverview(space, role, data.summary));
            summary.wiki_active += data.summary.wiki_active;
            summary.wiki_archived += data.summary.wiki_archived;
            summary.wiki_draft += data.summary.wiki_draft;
            summary.wiki_validated += data.summary.wiki_validated;
            summary.wiki_deprecated += data.summary.wiki_deprecated;
            summary.review_overdue += data.summary.review_overdue;
            summary.archive_files += data.summary.archive_files;
            summary.recent_created_pages += data.summary.recent_created_pages;
            summary.recent_updated_pages += data.summary.recent_updated_pages;
            summary.recent_changes += data.summary.recent_changes;
            summary.jobs_running += data.summary.jobs_running;
            summary.jobs_failed += data.summary.jobs_failed;
            summary.reviews_pending += data.summary.reviews_pending;
            if (data.summary.last_updated && data.summary.last_updated > summary.last_updated) {
              summary.last_updated = data.summary.last_updated;
            }

            for (const [pt, count] of Object.entries(data.pageTypes)) {
              pageTypes[pt] = (pageTypes[pt] ?? 0) + count;
            }
            if (data.mirrorSummary.enabled) mirrorEnabled = true;
            mirrorTotal += data.mirrorSummary.total_items;
            mirrorVerified += data.mirrorSummary.verified;
            mirrorDraft += data.mirrorSummary.draft;
            mirrorDeprecated += data.mirrorSummary.deprecated;
            for (const [cat, count] of Object.entries(data.mirrorSummary.by_category)) {
              mirrorByCategory[cat] = (mirrorByCategory[cat] ?? 0) + count;
            }

            orphanCount += data.orphanCount;
            dirtyArchiveCount += data.dirtyArchiveCount;
            untrackedArchiveCount += data.untrackedArchiveCount;

            allCreated.push(...data.recentCreated);
            allUpdated.push(...data.recentUpdated);
            allOverdue.push(...data.overduePages);
            allChanges.push(...data.recentChanges);
            allJobs.push(...data.recentJobs);
            allArchives.push(...data.recentArchives);
            allReviews.push(...data.recentReviews);

            folderNamesBySpace[space.id] = data.folderNames;
            for (const [pathKey, label] of Object.entries(data.folderNames)) {
              if (!folderNames[pathKey]) folderNames[pathKey] = label;
            }
          }

          const dailyActivity = mergeDailyMaps(
            window.keys,
            collectedSpaces.map((item) => item.data.dailyCounts),
          );
          const heatmap90d: DashboardHeatmapPoint[] = mergeDailyMaps(
            heatmapWindow.keys,
            collectedSpaces.map((item) => item.data.heatmapCounts),
          ).map((pt) => ({
            date: pt.date,
            created: pt.created,
            updated: pt.updated,
            total: pt.created + pt.updated,
          }));

          const payload: DashboardResponse = {
            scope: "all",
            space_id: "",
            window_days: days,
            summary,
            spaces,
            page_types: pageTypes,
            daily_activity: dailyActivity,
            recent_created: allCreated
              .sort((a, b) => compareTimeDesc(a.created_at || a.updated_at, b.created_at || b.updated_at))
              .slice(0, limit),
            recent_updated: allUpdated
              .sort((a, b) => compareTimeDesc(a.updated_at || a.created_at, b.updated_at || b.created_at))
              .slice(0, limit),
            recent_changes: allChanges
              .sort((a, b) => compareTimeDesc(a.created_at, b.created_at))
              .slice(0, limit),
            recent_jobs: allJobs
              .sort((a, b) => compareTimeDesc(a.updated_at || a.created_at, b.updated_at || b.created_at))
              .slice(0, limit),
            recent_archives: allArchives
              .sort((a, b) => compareTimeDesc(a.created_at || a.updated_at, b.created_at || b.updated_at))
              .slice(0, limit),
            recent_reviews: allReviews
              .sort((a, b) => compareTimeDesc(a.updated_at || a.created_at, b.updated_at || b.created_at))
              .slice(0, limit),
            overdue_pages: allOverdue
              .sort((a, b) => (a.review_after ?? "").localeCompare(b.review_after ?? ""))
              .slice(0, limit),
            folder_names: folderNames,
            folder_names_by_space: folderNamesBySpace,
            mirror_summary: {
              enabled: mirrorEnabled,
              total_items: mirrorTotal,
              verified: mirrorVerified,
              draft: mirrorDraft,
              deprecated: mirrorDeprecated,
              by_category: mirrorByCategory,
            },
            health: {
              verified_ratio:
                summary.wiki_active > 0 ? Number((summary.wiki_validated / summary.wiki_active).toFixed(4)) : 0,
              overdue_count: summary.review_overdue,
              orphan_count: orphanCount,
              dirty_archive_count: dirtyArchiveCount,
              untracked_archive_count: untrackedArchiveCount,
            },
            heatmap_90d: heatmap90d,
          };

          return writeJson(c, 200, payload);
        }

        const currentData = await collectSpaceDashboardData(ctx.db, {
          spaceId: currentSpaceId,
          spaceName: "",
          mirrorEnabledFlag: false,
          limit,
          days,
          now,
          today,
        });

        let spaces: DashboardSpaceOverview[] = [];
        let currentSpaceMeta: Space | undefined;
        if (typeof rootDb.listSpaces === "function") {
          const allSpaces = await rootDb.listSpaces(false).catch(() => [] as Space[]);
          currentSpaceMeta = allSpaces.find((s) => s.id === currentSpaceId);
          const visibleSpaces = allSpaces.filter((s) => hasSpaceRole(auth, s.id, "r"));
          spaces = await Promise.all(
            visibleSpaces.map((space): Promise<DashboardSpaceOverview> => {
              const role = getEffectiveSpaceRole(auth, space.id) ?? "r";
              if (space.id === currentSpaceId) {
                return Promise.resolve(toSpaceOverview(space, role, currentData.summary));
              }
              return buildSpaceOverview(space, role, rootDb, window.sinceMs, today);
            }),
          );
        }

        const mirrorSummary: DashboardMirrorSummary = {
          ...currentData.mirrorSummary,
          enabled: Boolean(currentSpaceMeta?.mirror_enabled) || currentData.mirrorSummary.total_items > 0,
        };

        const health: DashboardHealthSummary = {
          verified_ratio:
            currentData.summary.wiki_active > 0
              ? Number((currentData.summary.wiki_validated / currentData.summary.wiki_active).toFixed(4))
              : 0,
          overdue_count: currentData.summary.review_overdue,
          orphan_count: currentData.orphanCount,
          dirty_archive_count: currentData.dirtyArchiveCount,
          untracked_archive_count: currentData.untrackedArchiveCount,
        };

        const heatmap90d: DashboardHeatmapPoint[] = heatmapWindow.keys.map((key) => {
          const pt = currentData.heatmapCounts.get(key)!;
          return {
            date: pt.date,
            created: pt.created,
            updated: pt.updated,
            total: pt.created + pt.updated,
          };
        });

        const payload: DashboardResponse = {
          scope: "space",
          space_id: currentSpaceId,
          window_days: days,
          summary: currentData.summary,
          spaces,
          page_types: currentData.pageTypes,
          daily_activity: window.keys.map((key) => currentData.dailyCounts.get(key)!),
          recent_created: currentData.recentCreated,
          recent_updated: currentData.recentUpdated,
          recent_changes: currentData.recentChanges,
          recent_jobs: currentData.recentJobs,
          recent_archives: currentData.recentArchives,
          recent_reviews: currentData.recentReviews,
          overdue_pages: currentData.overduePages,
          folder_names: currentData.folderNames,
          folder_names_by_space: { [currentSpaceId]: currentData.folderNames },
          mirror_summary: mirrorSummary,
          health,
          heatmap_90d: heatmap90d,
        };

        return writeJson(c, 200, payload);
      } catch (error) {
        return writeError(c, 500, error instanceof Error ? error.message : String(error));
      }
    },
  };
}
