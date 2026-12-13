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
}

export interface DashboardChangeItem {
  id: string;
  kind: string;
  summary: string;
  source_filename: string;
  page_count: number;
  created_at: string;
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
  overdue_pages: DashboardPageItem[];
  folder_names: Record<string, string>;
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

function toPageItem(doc: Document): DashboardPageItem {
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
  };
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
      const now = new Date();
      const today = todayIsoDate();
      const window = buildDailyWindow(days, now);
      const currentSpaceId = ctx.spaceId || DEFAULT_SPACE_ID;
      const rootDb = ctx.globalDb ?? ctx.db;
      const auth = getAuthContext(c);

      try {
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

        const heatmapWindow = buildDailyWindow(MAX_DASHBOARD_DAYS, now);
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
          typeof ctx.db.listDocumentsFiltered === "function"
            ? ctx.db.listDocumentsFiltered({ archived: "include" })
            : Promise.resolve([] as Document[]),
          typeof ctx.db.listArchiveFiles === "function"
            ? ctx.db.listArchiveFiles().catch(() => [] as ArchiveFile[])
            : Promise.resolve([] as ArchiveFile[]),
          typeof ctx.db.listChangeSets === "function"
            ? ctx.db
                .listChangeSets({ kinds: [], query: "", from: "", to: "", before: "", limit, offset: 0 })
                .catch(() => emptyChangeResult)
            : Promise.resolve(emptyChangeResult),
          typeof ctx.db.listChangeSets === "function"
            ? ctx.db
                .listChangeSets({ kinds: [], query: "", from: window.sinceIso, to: "", before: "", limit: 1, offset: 0 })
                .catch(() => emptyChangeResult)
            : Promise.resolve(emptyChangeResult),
          typeof ctx.db.listIngestJobs === "function"
            ? ctx.db
                .listIngestJobs({ statuses: [], inputType: "", query: "", limit, offset: 0 })
                .catch(() => emptyJobResult)
            : Promise.resolve(emptyJobResult),
          typeof ctx.db.listIngestReviews === "function"
            ? ctx.db.listIngestReviews(50).catch(() => [] as IngestReview[])
            : Promise.resolve([] as IngestReview[]),
          typeof ctx.db.listFolders === "function"
            ? ctx.db.listFolders().catch(() => [] as WikiFolderWithCounts[])
            : Promise.resolve([] as WikiFolderWithCounts[]),
          typeof ctx.db.listWikiGraphEdges === "function"
            ? ctx.db.listWikiGraphEdges().catch(() => [] as GraphEdge[])
            : Promise.resolve([] as GraphEdge[]),
          typeof ctx.db.listMirrorItems === "function"
            ? ctx.db.listMirrorItems().catch(() => [] as MirrorItemSummary[])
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
          .map(toPageItem);

        const recentUpdated = [...activePages]
          .sort((a, b) => compareTimeDesc(a.updated_at || a.created_at, b.updated_at || b.created_at))
          .slice(0, limit)
          .map(toPageItem);

        const overduePages = [...overdueDocs]
          .sort((a, b) => (a.review_after ?? "").localeCompare(b.review_after ?? ""))
          .slice(0, limit)
          .map(toPageItem);

        const recentChanges: DashboardChangeItem[] = changeResult.changes.slice(0, limit).map((item) => ({
          id: item.id,
          kind: item.kind,
          summary: item.summary ?? "",
          source_filename: item.source_filename ?? "",
          page_count: item.page_count ?? 0,
          created_at: item.created_at ?? "",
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

        const reviewsPending = reviews.filter((r) => r.status === "ready_for_review").length;

        const jobsRunning = (jobResult.counts.queued ?? 0) + (jobResult.counts.running ?? 0);
        const jobsFailed = jobResult.counts.failed ?? 0;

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
                return Promise.resolve({
                  id: space.id,
                  name: space.name,
                  description: space.description ?? "",
                  kind: space.kind,
                  role,
                  wiki_active: activePages.length,
                  archive_files: archiveFiles.length,
                  recent_created_pages: recentCreatedPages,
                  recent_updated_pages: recentUpdatedPages,
                  jobs_running: jobsRunning,
                  jobs_failed: jobsFailed,
                  reviews_pending: reviewsPending,
                  review_overdue: overdueDocs.length,
                  last_updated: lastUpdated,
                });
              }
              return buildSpaceOverview(space, role, rootDb, window.sinceMs, today);
            }),
          );
        }

        // Three-domain mirror summary (populated when mirror is enabled or items exist)
        const mirrorEnabled = Boolean(currentSpaceMeta?.mirror_enabled) || mirrorItems.length > 0;
        const mirrorByCategory: Record<string, number> = {
          architecture: 0,
          flows: 0,
          entities: 0,
          enums: 0,
          configs: 0,
          data: 0,
          interfaces: 0,
        };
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
          enabled: mirrorEnabled,
          total_items: mirrorItems.length,
          verified: mirrorVerified,
          draft: mirrorDraft,
          deprecated: mirrorDeprecated,
          by_category: mirrorByCategory,
        };

        // Knowledge health summary (verification rate, overdue, orphans, dirty/untracked archives)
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
        const health: DashboardHealthSummary = {
          verified_ratio: activePages.length > 0 ? Number((wikiValidated / activePages.length).toFixed(4)) : 0,
          overdue_count: overdueDocs.length,
          orphan_count: orphanCount,
          dirty_archive_count: dirtyArchiveCount,
          untracked_archive_count: untrackedArchiveCount,
        };

        const heatmap90d: DashboardHeatmapPoint[] = heatmapWindow.keys.map((key) => {
          const pt = heatmapWindow.map.get(key)!;
          return {
            date: pt.date,
            created: pt.created,
            updated: pt.updated,
            total: pt.created + pt.updated,
          };
        });

        const payload: DashboardResponse = {
          space_id: currentSpaceId,
          window_days: days,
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
          spaces,
          page_types: pageTypes,
          daily_activity: window.keys.map((key) => window.map.get(key)!),
          recent_created: recentCreated,
          recent_updated: recentUpdated,
          recent_changes: recentChanges,
          recent_jobs: recentJobs,
          recent_archives: recentArchives,
          overdue_pages: overduePages,
          folder_names: folderNames,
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
