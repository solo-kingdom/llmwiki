import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Context } from "hono";
import { logDocument, logIngestJob } from "../activity/index.js";
import {
  ensureDefaultSemanticArchiveFolderMeta,
  evaluateArchiveFolderPlacement,
  isDefaultSemanticArchiveFolder,
  resolveDefaultArchiveTags,
  resolveDefaultTextIngestArchiveFolder,
} from "../archive/path_policy.js";
import { ArchiveStorageService, ingestAutoFolder } from "../archive/storage.js";
import {
  ArchiveValidationError,
  buildArchiveRelativePath,
  normalizeArchiveFolderPath,
  validateArchiveFilename,
} from "../store/postgres/archives.js";
import { fillMissingWikiFrontmatter, parseFrontmatter } from "../engine/frontmatter.js";
import { isOverviewPseudoPath } from "../engine/folder_overview.js";
import {
  assertCanonicalWikiFolderPath,
  assertCanonicalWikiWritePath,
  resolveSpaceIngestPolicy,
} from "../engine/placement_policy.js";
import {
  isValidExperienceKind,
  isValidPageType,
  isWikiSystemPath,
  PAGE_TYPE_TO_WIKI_SUBDIR,
  RESERVED_TOP_LEVEL_WIKI_PAGES,
  resolvePageType,
  validateWikiWritePath,
} from "../engine/wiki_org.js";
import { todayIsoDate } from "../store/postgres/doc_meta.js";
import { normalizeConversation, normalizeText, normalizeUpload, slug } from "../ingest/normalize.js";
import { recordRulesSnapshot } from "../ingest/processor.js";
import { getAuthContext, hasSpaceRole } from "../server/auth.js";
import { scopedStore } from "../store/interfaces.js";
import {
  JOB_LIST_DEFAULT_LIMIT,
  clampJobListLimit,
  clampJobListOffset,
  parseJobStatusFilter,
  type IngestJobListFilter,
} from "../store/job_list.js";
import {
  DEFAULT_SPACE_ID,
  type ArchiveFile,
  type ArchiveFileOrigin,
  type Document,
  type IngestJob,
  type IngestJobHints,
} from "../store/types.js";
import {
  applyPageWrite,
  contentHash,
  getID,
  parseQueryInt,
  readJsonBody,
  writeError,
  writeJson,
  type ApiContext,
} from "./context.js";

const IMAGE_SOURCE_EXTENSIONS: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

const TEXT_SOURCE_EXTENSIONS = new Set([".md", ".txt"]);

export const SUPPORTED_INGEST_EXTENSIONS = new Set([
  ".md", ".txt", ".pdf",
  ".doc", ".docx",
  ".ppt", ".pptx",
  ".xls", ".xlsx",
  ".csv", ".json", ".xml",
  ".html", ".htm",
  ".png", ".jpg", ".jpeg",
  ".gif", ".webp", ".svg",
  ".zip", ".rar", ".7z",
]);

function newJob(
  inputType: string,
  sourcePath: string,
  sourceRef: string,
  archiveFileId = "",
): IngestJob {
  return {
    id: "",
    parent_job_id: "",
    input_type: inputType,
    source_path: sourcePath,
    source_ref: sourceRef,
    archive_file_id: archiveFileId,
    status: "queued",
    retries: 0,
    max_retries: 3,
    error: "",
    error_code: "",
    error_message: "",
    missing_dependency: "",
    remediation: "",
    result_summary: "",
    created_at: "",
    updated_at: "",
  };
}

const MAX_WAIT_MS = 55_000;
const DEFAULT_WAIT_POLL_MS = 200;
const TERMINAL_JOB_STATUSES = new Set(["succeeded", "failed", "cancelled"]);

export function isTerminalIngestStatus(status: string): boolean {
  return TERMINAL_JOB_STATUSES.has(status);
}

/**
 * Parse ?wait= duration query parameter into milliseconds (clamped to [0, maxMs]).
 * Accepts "30s", "500ms", "1m", or bare seconds like "30". Returns 0 on empty/invalid input.
 */
export function parseWaitMs(raw: string | undefined, maxMs = MAX_WAIT_MS): number {
  if (!raw) return 0;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return 0;
  const match = /^(\d+(?:\.\d+)?)(ms|s|m)?$/.exec(trimmed);
  if (!match) return 0;
  const value = Number.parseFloat(match[1] ?? "0");
  if (!Number.isFinite(value) || value <= 0) return 0;
  const unit = match[2] ?? "s";
  let ms = value;
  if (unit === "s") ms = value * 1000;
  else if (unit === "m") ms = value * 60_000;
  return Math.min(Math.floor(ms), maxMs);
}

async function waitForIngestJob(
  getJob: (id: string) => Promise<IngestJob | null>,
  initial: IngestJob,
  waitMs: number,
  pollMs = DEFAULT_WAIT_POLL_MS,
): Promise<{ job: IngestJob; timedOut: boolean }> {
  let latest = initial;
  if (isTerminalIngestStatus(latest.status)) {
    return { job: latest, timedOut: false };
  }
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    const sleepMs = Math.max(1, Math.min(pollMs, remaining));
    await new Promise((resolve) => setTimeout(resolve, sleepMs));
    const refreshed = await getJob(latest.id).catch(() => null);
    if (refreshed) {
      latest = refreshed;
      if (isTerminalIngestStatus(latest.status)) {
        return { job: latest, timedOut: false };
      }
    }
  }
  const finalCheck = await getJob(latest.id).catch(() => null);
  if (finalCheck) latest = finalCheck;
  return { job: latest, timedOut: !isTerminalIngestStatus(latest.status) };
}

export interface TextIngestItemInput {
  content?: string;
  filename?: string;
  title?: string;
  source_ref?: string;
  archive_folder?: string;
  mode?: "full" | "direct";
  target_path?: string;
  page_type?: string;
  tags?: string[];
  on_conflict?: "fail" | "update";
  hints?: IngestJobHints;
}

function normalizeHintStrings(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.length > 0 ? out : undefined;
}

function normalizeHintTargetFolder(rawFolder: string | undefined, fallbackTargetPath: string | undefined): string | undefined {
  const fromHint = (rawFolder ?? "").trim().replace(/^\/+/, "").replace(/^wiki\//, "").replace(/\/+$/, "");
  if (fromHint) return fromHint;
  const fromTarget = (fallbackTargetPath ?? "").trim().replace(/^\/+/, "").replace(/^wiki\//, "").replace(/\/+$/, "");
  if (!fromTarget) return undefined;
  if (fromTarget.endsWith(".md")) {
    const dir = path.posix.dirname(fromTarget);
    return dir === "." ? undefined : dir;
  }
  return fromTarget;
}

function buildFullIngestHints(req: TextIngestItemInput): IngestJobHints | null {
  const pageType = req.hints?.page_type?.trim().toLowerCase() || req.page_type?.trim().toLowerCase() || undefined;
  const experienceKind = req.hints?.experience_kind?.trim().toLowerCase() || undefined;
  const targetFolder = normalizeHintTargetFolder(req.hints?.target_folder, req.target_path);
  const tags = normalizeHintStrings(req.hints?.tags) ?? normalizeHintStrings(req.tags);
  const symptoms = normalizeHintStrings(req.hints?.symptoms);

  const merged: IngestJobHints = {};
  if (pageType) merged.page_type = pageType;
  if (experienceKind) merged.experience_kind = experienceKind;
  if (targetFolder) merged.target_folder = targetFolder;
  if (tags) merged.tags = tags;
  if (symptoms) merged.symptoms = symptoms;
  return Object.keys(merged).length > 0 ? merged : null;
}

export interface TextIngestItemResult {
  status: number;
  body: Record<string, unknown>;
  error_code?: string;
  error_message?: string;
}

function resolveDirectTargetPath(
  req: TextIngestItemInput,
  fallbackFilename: string,
  structurePolicyMode: string,
): string {
  const explicit = (req.target_path ?? "").trim().replace(/^\/+/, "");
  if (explicit) {
    return explicit.startsWith("wiki/") ? explicit : `wiki/${explicit}`;
  }
  const stemRaw = path.posix.basename(fallbackFilename, path.posix.extname(fallbackFilename));
  const stem = slug(stemRaw) || slug(req.title ?? "") || "page";
  const hintFolder = normalizeHintTargetFolder(req.hints?.target_folder, undefined);
  if (hintFolder) {
    return `wiki/${hintFolder}/${stem}.md`;
  }
  if (structurePolicyMode !== "legacy") {
    throw new Error(
      'direct mode requires target_path or hints.target_folder (2-4 level kebab-case topic folder) under report/enforce structure policy; omit mode or use mode="full" for automatic placement',
    );
  }
  const pageType = (req.page_type ?? "").trim().toLowerCase();
  const subdir = PAGE_TYPE_TO_WIKI_SUBDIR[pageType] || "notes";
  return `wiki/${subdir}/${stem}.md`;
}

export async function submitTextIngestItem(
  itemCtx: ApiContext,
  req: TextIngestItemInput,
  opts: { waitMs?: number; actor?: string } = {},
): Promise<TextIngestItemResult> {
  if (!(req.content ?? "").trim()) {
    return { status: 400, body: { error: "content is required" }, error_code: "invalid_request", error_message: "content is required" };
  }
  const mode = req.mode ?? "full";
  if (mode !== "full" && mode !== "direct") {
    return { status: 400, body: { error: `invalid mode: ${mode}` }, error_code: "invalid_mode", error_message: `invalid mode: ${mode}` };
  }
  if (req.page_type && !isValidPageType(req.page_type)) {
    return { status: 400, body: { error: `invalid page_type: ${req.page_type}` }, error_code: "invalid_page_type", error_message: `invalid page_type: ${req.page_type}` };
  }
  const hintPageType = req.hints?.page_type?.trim();
  if (hintPageType && !isValidPageType(hintPageType)) {
    return { status: 400, body: { error: `invalid hints.page_type: ${req.hints?.page_type}` }, error_code: "invalid_page_type", error_message: `invalid hints.page_type: ${req.hints?.page_type}` };
  }
  const hintExpKind = req.hints?.experience_kind?.trim();
  if (hintExpKind && !isValidExperienceKind(hintExpKind)) {
    return { status: 400, body: { error: `invalid hints.experience_kind: ${req.hints?.experience_kind}` }, error_code: "invalid_experience_kind", error_message: `invalid hints.experience_kind: ${req.hints?.experience_kind}` };
  }

  const normalized = normalizeText(
    req.title ?? "",
    req.filename ?? "",
    req.content ?? "",
    req.source_ref ?? "",
    new Date(),
  );

  let directRelPath = "";
  let existingDoc: Document | null = null;
  if (mode === "direct") {
    const ingestPolicy = await resolveSpaceIngestPolicy(itemCtx.db);
    try {
      directRelPath = resolveDirectTargetPath(req, normalized.originalName, ingestPolicy.structurePolicyMode);
      validateWikiWritePath(directRelPath);
    } catch (error) {
      const msg = errorMessage(error);
      return { status: 400, body: { error: msg }, error_code: "invalid_target_path", error_message: msg };
    }
    if (RESERVED_TOP_LEVEL_WIKI_PAGES.has(directRelPath) || isOverviewPseudoPath(directRelPath)) {
      const msg = `cannot overwrite reserved overview path in direct mode: ${directRelPath}`;
      return { status: 400, body: { error: msg }, error_code: "reserved_path", error_message: msg };
    }
    if (typeof itemCtx.db.getDocumentByRelativePath === "function") {
      existingDoc = await itemCtx.db.getDocumentByRelativePath(directRelPath);
    }
    if (existingDoc && req.on_conflict !== "update") {
      return {
        status: 409,
        body: { error: `document already exists: ${directRelPath}`, code: "DOCUMENT_EXISTS", relative_path: directRelPath },
        error_code: "DOCUMENT_EXISTS",
        error_message: `document already exists: ${directRelPath}`,
      };
    }
    try {
      await assertCanonicalWikiWritePath(itemCtx.db, directRelPath, {
        existing: Boolean(existingDoc),
        origin: "manual",
      });
    } catch (error) {
      const msg = errorMessage(error);
      return { status: 400, body: { error: msg }, error_code: "invalid_target_path", error_message: msg };
    }
  } else {
    const hints = buildFullIngestHints(req);
    if (hints?.target_folder) {
      try {
        await assertCanonicalWikiFolderPath(itemCtx.db, hints.target_folder);
      } catch (error) {
        const msg = errorMessage(error);
        return { status: 400, body: { error: msg }, error_code: "invalid_target_folder", error_message: msg };
      }
    }
  }

  try {
    const svc = new ArchiveStorageService(itemCtx.db, itemCtx.workspace);
    const rawFolder = (req.archive_folder ?? "").trim();
    const folderPath = rawFolder
      ? await evaluateArchiveFolderPlacement(itemCtx.db, rawFolder, { origin: "ingest" })
      : resolveDefaultTextIngestArchiveFolder(req.hints, req.page_type, req.target_path);
    const archiveTags = resolveDefaultArchiveTags(req.hints, req.page_type, req.tags);
    if (isDefaultSemanticArchiveFolder(folderPath)) {
      await ensureDefaultSemanticArchiveFolderMeta(itemCtx.db, folderPath);
    }

    const normFolder = normalizeArchiveFolderPath(folderPath);
    const validFilename = validateArchiveFilename(normalized.originalName);
    const targetRelPath = buildArchiveRelativePath(normFolder, validFilename);
    const existingAtPath =
      typeof itemCtx.db.getArchiveFileByRelativePath === "function"
        ? await itemCtx.db.getArchiveFileByRelativePath(targetRelPath)
        : null;

    let archiveFile: ArchiveFile | null = null;
    if (existingAtPath) {
      let shouldReplaceInPlace = req.on_conflict === "update";
      if (
        !shouldReplaceInPlace &&
        (existingAtPath.sync_status === "untracked" || existingAtPath.sync_status === "failed")
      ) {
        const linkedDocs =
          typeof itemCtx.db.listArchiveFileDocuments === "function"
            ? await itemCtx.db.listArchiveFileDocuments(existingAtPath.id).catch(() => [])
            : [];
        if (linkedDocs.length === 0) {
          shouldReplaceInPlace = true;
        }
      }
      if (shouldReplaceInPlace) {
        const nextSha = createHash("sha256").update(normalized.content).digest("hex");
        if (nextSha === existingAtPath.sha256) {
          archiveFile = existingAtPath;
        } else {
          const replaced = await svc.replaceFileBytes(existingAtPath, normalized.content);
          archiveFile = replaced.file;
        }
        const nextTitle = (req.title ?? "").trim();
        if (
          archiveFile &&
          nextTitle &&
          nextTitle !== archiveFile.title &&
          typeof itemCtx.db.updateArchiveFileTitle === "function"
        ) {
          archiveFile = (await itemCtx.db.updateArchiveFileTitle(archiveFile.id, nextTitle)) ?? archiveFile;
        }
      }
    }

    if (!archiveFile) {
      archiveFile = await svc.storeNewFile({
        folderPath,
        filename: normalized.originalName,
        title: req.title,
        bytes: normalized.content,
        origin: "ingest_text",
        sourceRef: normalized.sourceRef,
        tags: archiveTags.length > 0 ? archiveTags : undefined,
        autoRename: true,
        dedup: "reuse",
      });
    }

    if (mode === "full" && typeof itemCtx.db.findActiveIngestJobBySource === "function") {
      const existingActive = await itemCtx.db
        .findActiveIngestJobBySource(archiveFile.relative_path, archiveFile.id)
        .catch(() => null);
      if (existingActive) {
        const waitMs = opts.waitMs ?? 0;
        if (waitMs > 0 && typeof itemCtx.db.getIngestJob === "function") {
          const { job: latestJob, timedOut } = await waitForIngestJob(
            (id) => itemCtx.db.getIngestJob(id),
            existingActive,
            waitMs,
          );
          return {
            status: 200,
            body: {
              job: latestJob,
              archive_file: archiveFile,
              waited: true,
              timed_out: timedOut,
              deduplicated: true,
            },
          };
        }
        return {
          status: 200,
          body: {
            job: existingActive,
            archive_file: archiveFile,
            deduplicated: true,
          },
        };
      }
    }

    const job = newJob("text", archiveFile.relative_path, normalized.sourceRef, archiveFile.id);
    if (mode === "full") {
      const mergedHints = buildFullIngestHints(req);
      if (mergedHints) {
        job.hints_json = JSON.stringify(mergedHints);
      }
    }
    await itemCtx.db.createIngestJob(job);
    if (archiveFile.id && typeof itemCtx.db.setArchiveFileIngestJobId === "function") {
      await itemCtx.db.setArchiveFileIngestJobId(archiveFile.id, job.id).catch(() => undefined);
    }
    await recordRulesSnapshot(itemCtx.db, job.id, itemCtx.workspace);

    if (mode === "direct") {
      const rawContent = req.content ?? "";
      const fm = parseFrontmatter(rawContent);
      const resolvedPageType = resolvePageType(fm.type, req.page_type ?? "", directRelPath);
      const pageContent = !isWikiSystemPath(directRelPath)
        ? fillMissingWikiFrontmatter(rawContent, {
            relPath: directRelPath,
            pageType: resolvedPageType,
            title: req.title,
            tags: req.tags,
            today: todayIsoDate(),
          })
        : rawContent;
      const effectiveFm = parseFrontmatter(pageContent);
      let dir = path.posix.dirname(`/${directRelPath}`);
      if (!dir.endsWith("/")) dir += "/";

      const doc: Document = existingDoc
        ? {
            ...existingDoc,
            title: req.title || effectiveFm.title || existingDoc.title,
            content: pageContent,
            tags: req.tags ?? effectiveFm.tags ?? existingDoc.tags,
            date: effectiveFm.date || existingDoc.date,
            page_type: resolvedPageType,
            content_hash: contentHash(pageContent),
          }
        : {
            id: "",
            user_id: "",
            filename: path.posix.basename(directRelPath),
            title: req.title || effectiveFm.title || "",
            path: dir,
            relative_path: directRelPath,
            source_kind: "wiki",
            file_type: path.extname(directRelPath).replace(/^\./, "") || "md",
            file_size: 0,
            document_number: 0,
            status: "ready",
            page_count: 0,
            content: pageContent,
            tags: req.tags ?? effectiveFm.tags ?? [],
            date: effectiveFm.date || "",
            metadata: "",
            error_message: "",
            version: 0,
            parser: "",
            content_hash: contentHash(pageContent),
            stale_since: "",
            highlights: "[]",
            created_at: "",
            updated_at: "",
            page_type: resolvedPageType,
          };

      const release = itemCtx.lockMgr ? await itemCtx.lockMgr.lock(doc.relative_path) : null;
      try {
        await applyPageWrite(
          itemCtx,
          "ingest",
          existingDoc ? "direct ingest update page" : "direct ingest create page",
          doc,
          existingDoc ? "update" : "create",
        );
      } finally {
        release?.();
      }
      const savedDoc = (doc.id ? await itemCtx.db.getDocument(doc.id).catch(() => null) : null) ?? doc;
      if (savedDoc.id && archiveFile.id && typeof itemCtx.db.linkDocumentArchiveSource === "function") {
        await itemCtx.db.linkDocumentArchiveSource(savedDoc.id, archiveFile.id).catch(() => undefined);
      }
      logDocument(itemCtx.db, existingDoc ? "updated" : "created", savedDoc.id, savedDoc.relative_path, opts.actor ?? "api");

      const summary = `direct: ${savedDoc.relative_path}`;
      if (typeof itemCtx.db.markIngestJobSucceeded === "function") {
        await itemCtx.db.markIngestJobSucceeded(job.id, summary);
      }
      if (typeof itemCtx.db.supersedeFailedJobsBySource === "function") {
        await itemCtx.db
          .supersedeFailedJobsBySource(archiveFile.relative_path, archiveFile.id, job.id, `superseded by direct ingest ${job.id}`)
          .catch(() => undefined);
      }
      if (archiveFile.id && typeof itemCtx.db.updateArchiveFileSyncState === "function") {
        await itemCtx.db
          .updateArchiveFileSyncState(archiveFile.id, {
            sync_status: "synced",
            ingested_sha256: archiveFile.sha256,
            last_synced_at: new Date().toISOString().replace("T", " ").slice(0, 19),
            last_review_id: "",
            ingest_job_id: job.id,
          })
          .catch(() => undefined);
      }
      job.status = "succeeded";
      job.result_summary = summary;
      logIngestJob(itemCtx.db, job, "succeeded", opts.actor ?? "api");
      const latestJob = (await itemCtx.db.getIngestJob(job.id).catch(() => null)) ?? job;

      return {
        status: 201,
        body: {
          job: latestJob,
          archive_file: archiveFile,
          mode: "direct",
          document: {
            id: savedDoc.id,
            relative_path: savedDoc.relative_path,
            version: savedDoc.version,
            page_type: savedDoc.page_type,
          },
        },
      };
    }

    logIngestJob(itemCtx.db, job, "queued", opts.actor ?? "api");
    const waitMs = opts.waitMs ?? 0;
    if (waitMs > 0 && typeof itemCtx.db.getIngestJob === "function") {
      const { job: latestJob, timedOut } = await waitForIngestJob(
        (id) => itemCtx.db.getIngestJob(id),
        job,
        waitMs,
      );
      return {
        status: 201,
        body: {
          job: latestJob,
          archive_file: archiveFile,
          waited: true,
          timed_out: timedOut,
        },
      };
    }
    return { status: 201, body: { job, archive_file: archiveFile } };
  } catch (error) {
    if (error instanceof ArchiveValidationError) {
      const msg = errorMessage(error);
      return { status: 400, body: { error: msg }, error_code: "invalid_archive_folder", error_message: msg };
    }
    const msg = `persist source failed: ${errorMessage(error)}`;
    return { status: 500, body: { error: msg }, error_code: "persist_failed", error_message: msg };
  }
}

export function ingestJobsApi(ctx: ApiContext) {
  async function persistArchiveSource(
    origin: ArchiveFileOrigin,
    filename: string,
    bytes: Uint8Array,
    sourceRef: string,
    archiveFolder?: string,
    mediaType?: string,
    title?: string,
  ) {
    const svc = new ArchiveStorageService(ctx.db, ctx.workspace);
    const rawFolder = (archiveFolder ?? "").trim();
    const folderPath = rawFolder
      ? await evaluateArchiveFolderPlacement(ctx.db, rawFolder, { origin: "ingest" })
      : ingestAutoFolder(origin, new Date());
    return svc.storeNewFile({
      folderPath,
      filename,
      title,
      bytes,
      mediaType,
      origin,
      sourceRef,
      autoRename: true,
      dedup: "reuse",
    });
  }

  async function createQueuedJob(
    inputType: string,
    sourcePath: string,
    sourceRef: string,
    archiveFileId = "",
  ): Promise<IngestJob> {
    const job = newJob(inputType, sourcePath, sourceRef, archiveFileId);
    await ctx.db.createIngestJob(job);
    if (archiveFileId && typeof ctx.db.setArchiveFileIngestJobId === "function") {
      await ctx.db.setArchiveFileIngestJobId(archiveFileId, job.id).catch(() => undefined);
    }
    await recordRulesSnapshot(ctx.db, job.id, ctx.workspace);
    logIngestJob(ctx.db, job, "queued", "api");
    return job;
  }

  return {
    async createConversationIngestJob(c: Context): Promise<Response> {
      const req = await readJsonBody<{
        content?: string;
        title?: string;
        source_ref?: string;
        archive_folder?: string;
      }>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      if (!(req.content ?? "").trim()) return writeError(c, 400, "content is required");
      try {
        const normalized = normalizeConversation(req.title ?? "", req.content ?? "", req.source_ref ?? "", new Date());
        const archiveFile = await persistArchiveSource(
          "ingest_conversation",
          normalized.originalName,
          normalized.content,
          normalized.sourceRef,
          req.archive_folder,
          "text/markdown; charset=utf-8",
          req.title,
        );
        const job = await createQueuedJob(
          normalized.kind,
          archiveFile.relative_path,
          normalized.sourceRef,
          archiveFile.id,
        );
        const waitMs = parseWaitMs(c.req.query("wait"));
        if (waitMs > 0 && typeof ctx.db.getIngestJob === "function") {
          const { job: latestJob, timedOut } = await waitForIngestJob(
            (id) => ctx.db.getIngestJob(id),
            job,
            waitMs,
          );
          return writeJson(c, 201, {
            job: latestJob,
            archive_file: archiveFile,
            waited: true,
            timed_out: timedOut,
          });
        }
        return writeJson(c, 201, { job, archive_file: archiveFile });
      } catch (error) {
        return writeError(c, 500, `persist source failed: ${errorMessage(error)}`);
      }
    },

    async createTextIngestJob(c: Context): Promise<Response> {
      const req = await readJsonBody<TextIngestItemInput>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      const waitMs = parseWaitMs(c.req.query("wait"));
      const res = await submitTextIngestItem(ctx, req, { waitMs, actor: "api" });
      return writeJson(c, res.status, res.body);
    },

    async createTextIngestJobsBatch(c: Context): Promise<Response> {
      const req = await readJsonBody<{
        items?: Array<TextIngestItemInput & { space_id?: string }>;
      }>(c);
      if (!req || !Array.isArray(req.items) || req.items.length === 0) {
        return writeError(c, 400, "items array is required");
      }
      if (req.items.length > 50) {
        return writeError(c, 400, "items cannot exceed 50 per batch");
      }

      const auth = getAuthContext(c);
      const rootDb = ctx.globalDb ?? ctx.db;
      const accepted: Array<Record<string, unknown>> = [];
      const rejected: Array<Record<string, unknown>> = [];

      for (let i = 0; i < req.items.length; i += 1) {
        const item = req.items[i] ?? {};
        const targetSpace = (item.space_id ?? "").trim() || ctx.spaceId || DEFAULT_SPACE_ID;
        if (!hasSpaceRole(auth, targetSpace, "rw")) {
          rejected.push({
            index: i,
            space_id: targetSpace,
            filename: item.filename ?? "",
            error_code: "forbidden",
            message: `forbidden: insufficient rw permission for space "${targetSpace}"`,
          });
          continue;
        }
        const itemCtx: ApiContext = {
          ...ctx,
          db: scopedStore(rootDb, targetSpace),
          globalDb: rootDb,
          spaceId: targetSpace,
          lockMgr: ctx.lockMgr ? ctx.lockMgr.forSpace(targetSpace) : null,
        };
        const res = await submitTextIngestItem(itemCtx, item, { actor: "api" });
        if (res.status === 201 || res.status === 200) {
          const job = res.body.job as IngestJob;
          const af = res.body.archive_file as { id?: string } | undefined;
          const entry: Record<string, unknown> = {
            index: i,
            space_id: targetSpace,
            filename: item.filename ?? "",
            job_id: job.id,
            status: job.status,
            archive_file_id: af?.id ?? job.archive_file_id ?? "",
            mode: (res.body.mode as string | undefined) ?? "full",
          };
          if (res.body.deduplicated) entry.deduplicated = true;
          if (res.body.document) entry.document = res.body.document;
          accepted.push(entry);
        } else {
          rejected.push({
            index: i,
            space_id: targetSpace,
            filename: item.filename ?? "",
            error_code: res.error_code ?? "ingest_failed",
            message: res.error_message ?? String(res.body.error ?? "ingest failed"),
          });
        }
      }

      return writeJson(c, accepted.length === 0 ? 400 : 201, { accepted, rejected });
    },

    async batchGetIngestJobs(c: Context): Promise<Response> {
      const req = await readJsonBody<{
        items?: Array<{ id?: string; space_id?: string }>;
        ids?: string[];
      }>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      const rawItems: Array<{ id: string; space_id: string }> = [];
      if (Array.isArray(req.items)) {
        for (const it of req.items) {
          const id = (it?.id ?? "").trim();
          const sp = (it?.space_id ?? "").trim() || ctx.spaceId || DEFAULT_SPACE_ID;
          if (id) rawItems.push({ id, space_id: sp });
        }
      } else if (Array.isArray(req.ids)) {
        const sp = ctx.spaceId || DEFAULT_SPACE_ID;
        for (const rawId of req.ids) {
          const id = String(rawId ?? "").trim();
          if (id) rawItems.push({ id, space_id: sp });
        }
      }
      if (rawItems.length === 0) {
        return writeError(c, 400, "items or ids is required");
      }
      if (rawItems.length > 100) {
        return writeError(c, 400, "cannot query more than 100 jobs at once");
      }

      const auth = getAuthContext(c);
      const rootDb = ctx.globalDb ?? ctx.db;
      const jobs: Array<IngestJob & { space_id: string }> = [];
      const notFound: Array<{ id: string; space_id: string; reason: string }> = [];

      for (const item of rawItems) {
        if (!hasSpaceRole(auth, item.space_id, "r")) {
          notFound.push({ id: item.id, space_id: item.space_id, reason: "forbidden" });
          continue;
        }
        const scopedDb = scopedStore(rootDb, item.space_id);
        const job = await scopedDb.getIngestJob(item.id).catch(() => null);
        if (!job) {
          notFound.push({ id: item.id, space_id: item.space_id, reason: "not_found" });
        } else {
          jobs.push({ ...job, space_id: item.space_id });
        }
      }

      return writeJson(c, 200, { jobs, not_found: notFound });
    },

    async createUploadIngestJobs(c: Context): Promise<Response> {
      let form: FormData;
      try {
        form = await c.req.formData();
      } catch {
        return writeError(c, 400, "invalid multipart form");
      }
      const files = [...form.getAll("files"), ...form.getAll("file")].filter(
        (entry): entry is File => typeof entry !== "string",
      );
      if (files.length === 0) return writeError(c, 400, "no files provided");
      const sourceRef = String(form.get("source_ref") ?? "").trim() || "upload";
      const archiveFolder = String(form.get("archive_folder") ?? "").trim();

      const accepted: Array<{
        filename: string;
        job_id: string;
        status: string;
        source_path: string;
        archive_file_id: string;
      }> = [];
      const rejected: Array<{ filename: string; error_code: string; message: string; remediation?: string }> = [];

      for (const file of files) {
        const name = file.name.trim();
        const ext = path.extname(name).toLowerCase();
        if (!SUPPORTED_INGEST_EXTENSIONS.has(ext)) {
          rejected.push({
            filename: name,
            error_code: "unsupported_file_type",
            message: `unsupported file extension: ${ext}`,
            remediation: "upload a supported text, office, image, or archive file",
          });
          continue;
        }
        let data: Uint8Array;
        try {
          data = new Uint8Array(await file.arrayBuffer());
        } catch (error) {
          rejected.push({ filename: name, error_code: "read_failed", message: errorMessage(error) });
          continue;
        }
        let normalized;
        try {
          normalized = normalizeUpload(name, data, sourceRef);
        } catch (error) {
          rejected.push({ filename: name, error_code: "invalid_upload_input", message: errorMessage(error) });
          continue;
        }
        let archiveFile;
        try {
          archiveFile = await persistArchiveSource(
            "ingest_upload",
            normalized.originalName,
            normalized.content,
            normalized.sourceRef,
            archiveFolder,
            file.type || undefined,
          );
        } catch (error) {
          rejected.push({
            filename: name,
            error_code: "persist_failed",
            message: errorMessage(error),
            remediation: "check workspace permissions and free disk space",
          });
          continue;
        }
        try {
          const job = await createQueuedJob(
            normalized.kind,
            archiveFile.relative_path,
            normalized.sourceRef,
            archiveFile.id,
          );
          accepted.push({
            filename: name,
            job_id: job.id,
            status: job.status,
            source_path: archiveFile.relative_path,
            archive_file_id: archiveFile.id,
          });
        } catch (error) {
          rejected.push({ filename: name, error_code: "enqueue_failed", message: errorMessage(error) });
        }
      }

      return writeJson(c, accepted.length === 0 ? 400 : 201, { accepted, rejected });
    },

    async getIngestJob(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing job id");
      try {
        const job = await ctx.db.getIngestJob(id);
        if (!job) return writeError(c, 404, "job not found");
        return writeJson(c, 200, { job });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async getIngestJobEvents(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing job id");
      try {
        const job = await ctx.db.getIngestJob(id);
        if (!job) return writeError(c, 404, "job not found");
        const limit = parseQueryInt(c, "limit", 500);
        return writeJson(c, 200, { events: await ctx.db.listIngestJobEvents(id, limit) });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async listIngestJobs(c: Context): Promise<Response> {
      let statuses: string[];
      try {
        statuses = parseJobStatusFilter(c.req.query("status") ?? "");
      } catch (error) {
        return writeError(c, 400, errorMessage(error));
      }
      const filter: IngestJobListFilter = {
        statuses,
        inputType: (c.req.query("input_type") ?? "").trim(),
        query: (c.req.query("q") ?? "").trim(),
        limit: clampJobListLimit(parseQueryInt(c, "limit", JOB_LIST_DEFAULT_LIMIT)),
        offset: clampJobListOffset(parseQueryInt(c, "offset", 0)),
      };
      try {
        return writeJson(c, 200, await ctx.db.listIngestJobs(filter));
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async retryIngestJob(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing job id");
      const force = c.req.query("force") === "true" || c.req.query("force") === "1";
      try {
        const job = await ctx.db.retryIngestJob(id, force ? { force: true } : undefined);
        if (!job) return writeError(c, 404, "job not found");
        logIngestJob(ctx.db, job, "retried", "api");
        return writeJson(c, 200, { job });
      } catch (error) {
        const message = errorMessage(error);
        const status = message.includes("max_retries") ? 409 : 400;
        return writeError(c, status, message);
      }
    },

    async dismissIngestJob(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing job id");
      if (typeof ctx.db.dismissIngestJobs !== "function") {
        return writeError(c, 501, "dismissIngestJobs is not supported by current store");
      }
      const req = (await readJsonBody<{
        status?: "dismissed" | "superseded";
        reason?: string;
        superseded_by_job_id?: string;
      }>(c)) ?? {};
      const targetStatus = req.status === "superseded" ? "superseded" : "dismissed";
      if (req.status && req.status !== "dismissed" && req.status !== "superseded") {
        return writeError(c, 400, "status must be 'dismissed' or 'superseded'");
      }
      const reason =
        (req.reason ?? "").trim() ||
        (req.superseded_by_job_id?.trim()
          ? `superseded by ${req.superseded_by_job_id.trim()}`
          : targetStatus);
      try {
        const existing = await ctx.db.getIngestJob(id);
        if (!existing) return writeError(c, 404, "job not found");
        if (existing.status !== "failed" && existing.status !== "cancelled") {
          return writeJson(c, 409, {
            status: existing.status,
            message: "only failed or cancelled jobs can be dismissed",
          });
        }
        const updatedIds = await ctx.db.dismissIngestJobs({
          ids: [id],
          status: targetStatus,
          reason,
        });
        if (updatedIds.length === 0) {
          return writeJson(c, 409, {
            status: existing.status,
            message: "job cannot be dismissed in current status",
          });
        }
        const updated = await ctx.db.getIngestJob(id);
        if (updated) logIngestJob(ctx.db, updated, targetStatus, "api");
        return writeJson(c, 200, { job: updated, status: targetStatus });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async dismissIngestJobsBatch(c: Context): Promise<Response> {
      if (typeof ctx.db.dismissIngestJobs !== "function") {
        return writeError(c, 501, "dismissIngestJobs is not supported by current store");
      }
      const req = await readJsonBody<{
        job_ids?: string[];
        status?: "dismissed" | "superseded";
        reason?: string;
        older_than?: string;
        error_codes?: string[];
        all_failed?: boolean;
      }>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      if (req.status && req.status !== "dismissed" && req.status !== "superseded") {
        return writeError(c, 400, "status must be 'dismissed' or 'superseded'");
      }
      const hasFilter =
        (Array.isArray(req.job_ids) && req.job_ids.length > 0) ||
        Boolean((req.older_than ?? "").trim()) ||
        (Array.isArray(req.error_codes) && req.error_codes.length > 0) ||
        req.all_failed === true;
      if (!hasFilter) {
        return writeError(c, 400, "provide job_ids, older_than, error_codes, or all_failed=true");
      }
      try {
        const updatedIds = await ctx.db.dismissIngestJobs({
          ids: req.job_ids,
          status: req.status === "superseded" ? "superseded" : "dismissed",
          reason: req.reason,
          olderThan: req.older_than,
          errorCodes: req.error_codes,
        });
        return writeJson(c, 200, { updated: updatedIds.length, job_ids: updatedIds });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async cancelIngestJob(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing job id");
      try {
        const job = await ctx.db.getIngestJob(id);
        if (!job) return writeError(c, 404, "job not found");
        const cancelled = await ctx.db.cancelIngestJob(id);
        if (cancelled) {
          const updated = await ctx.db.getIngestJob(id);
          if (updated) logIngestJob(ctx.db, updated, "cancelled", "api");
          // Archives are owned by the user/external agents; cancelling a job must not delete its source archive file.
          return writeJson(c, 200, { status: "cancelled" });
        }
        const message =
          job.status === "running"
            ? "cancellation is not supported for current running stage"
            : "job cannot be cancelled in current status";
        return writeJson(c, 409, { status: job.status, message });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async markIngestJobFailed(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing job id");
      const req = await readJsonBody<{
        error_code?: string;
        message?: string;
        missing_dependency?: string;
        remediation?: string;
      }>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      if (!(req.message ?? "").trim()) return writeError(c, 400, "message is required");
      try {
        await ctx.db.updateIngestJobFailure(
          id,
          (req.error_code ?? "").trim(),
          (req.message ?? "").trim(),
          (req.missing_dependency ?? "").trim(),
          (req.remediation ?? "").trim(),
        );
        const job = await ctx.db.getIngestJob(id);
        if (!job) return writeError(c, 404, "job not found");
        return writeJson(c, 200, { job });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async getJobSource(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing job id");
      let job;
      try {
        job = await ctx.db.getIngestJob(id);
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
      if (!job) return writeError(c, 404, "job not found");
      if (job.archive_file_id) {
        try {
          const file = await ctx.db.getArchiveFile(job.archive_file_id);
          if (file) {
            const bytes = await new ArchiveStorageService(ctx.db, ctx.workspace).readFullBytes(file);
            const ext = path.extname(file.filename).toLowerCase();
            const imgType = IMAGE_SOURCE_EXTENSIONS[ext];
            if (imgType) {
              return c.body(new Uint8Array(bytes), 200, { "Content-Type": imgType });
            }
            if (TEXT_SOURCE_EXTENSIONS.has(ext) || file.kind === "markdown" || file.kind === "text") {
              return writeJson(c, 200, {
                content: new TextDecoder().decode(bytes),
                filename: file.filename,
                archive_file_id: file.id,
              });
            }
            return writeError(c, 400, "unsupported source file type for preview");
          }
        } catch (error) {
          return writeError(c, 500, errorMessage(error));
        }
      }
      const sourcePath = job.source_path.trim();
      if (!sourcePath) return writeError(c, 400, "job has no source path");
      if (sourcePath.includes("..")) {
        return writeError(c, 400, "source path contains invalid traversal components");
      }
      const root = path.resolve(ctx.workspace);
      const absPath = path.resolve(root, sourcePath);
      if (absPath !== root && !absPath.startsWith(`${root}${path.sep}`)) {
        return writeError(c, 400, "source path resolves outside workspace");
      }
      const ext = path.extname(sourcePath).toLowerCase();
      const contentType = IMAGE_SOURCE_EXTENSIONS[ext];
      if (contentType) {
        try {
          const data = await readFile(absPath);
          return c.body(new Uint8Array(data), 200, { "Content-Type": contentType });
        } catch {
          return writeError(c, 404, "source file not found");
        }
      }
      if (TEXT_SOURCE_EXTENSIONS.has(ext)) {
        try {
          const data = await readFile(absPath, "utf8");
          return writeJson(c, 200, { content: data, filename: path.basename(sourcePath) });
        } catch {
          return writeError(c, 404, "source file not found");
        }
      }
      return writeError(c, 400, "unsupported source file type for preview");
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
