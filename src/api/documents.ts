import path from "node:path";
import type { Context } from "hono";
import { record, logDocument } from "../activity/index.js";
import {
  ArchiveValidationError,
  buildArchivedDocument,
  buildReopenedDocument,
} from "../engine/archive.js";
import {
  fillMissingWikiFrontmatter,
  isValidIsoDate,
  mergeFrontmatterPatch,
  parseFrontmatter,
  upsertFrontmatterFields,
  type FrontmatterMergePatch,
} from "../engine/frontmatter.js";
import { CanonicalPageConflictError } from "../engine/canonical.js";
import {
  assertValidWikiDocumentMutation,
  DocumentMutationValidationError,
} from "../engine/document_mutation.js";
import { isOverviewPseudoPath } from "../engine/folder_overview.js";
import { assertCanonicalWikiWritePath, resolveSpaceIngestPolicy } from "../engine/placement_policy.js";
import { applyTextEdits, TextPatchError, type TextEdit } from "../engine/text_patch.js";
import {
  BatchOperationError,
  executeWikiBatch,
  MAX_BATCH_GET,
  type BatchDocOp,
} from "../engine/wiki_batch.js";
import { extractMarkdownOutline, extractMarkdownSection } from "../mcp/local_tools.js";
export { extractMarkdownSection };
import {
  isValidConfidence,
  isValidExperienceKind,
  isValidExperienceStatus,
  isValidPageType,
  isWikiSystemPath,
  normalizeCreateDocumentRelPath,
  RESERVED_TOP_LEVEL_WIKI_PAGES,
  resolvePageType,
  validateWikiWritePath,
} from "../engine/wiki_org.js";
import { rebuildReferences } from "../ingest/dbapply.js";
import {
  FolderConflictError,
  FolderNotFoundError,
  FolderValidationError,
} from "../store/postgres/folders.js";
import { VersionConflictError } from "../store/postgres/revisions.js";
import { syncDocumentMetaFromContent, todayIsoDate } from "../store/postgres/doc_meta.js";
import type { ArchiveFilter, Document, PageWritePreconditions } from "../store/types.js";
import {
  applyPageDelete,
  applyPageDeletes,
  applyPageWrite,
  buildReferencesPayload,
  computeWeakEtag,
  contentHash,
  docRelativePath,
  getID,
  invalidateReferencesIndexCache,
  matchesIfNoneMatch,
  readJsonBody,
  writeError,
  writeJson,
  type ApiContext,
} from "./context.js";

interface CreateDocumentRequest {
  filename?: string;
  path?: string;
  content?: string;
  title?: string;
  tags?: string[];
  page_type?: string;
  source_kind?: string;
}

interface UpdateContentRequest {
  content?: string;
  expected_version?: number;
  expected_content_hash?: string;
}

interface PatchContentRequest {
  edits?: TextEdit[];
  frontmatter_merge?: FrontmatterMergePatch;
  expected_version?: number;
  expected_content_hash?: string;
  dry_run?: boolean;
}

interface UpdateMetadataRequest {
  title?: string;
  tags?: string[];
  date?: string;
  metadata?: string;
  page_type?: string;
  confidence?: string;
  page_status?: string;
  experience_kind?: string;
  last_verified?: string;
  review_after?: string;
  aliases?: string[];
  symptoms?: string[];
  expected_version?: number;
  expected_content_hash?: string;
}

interface ArchiveDocumentRequest {
  reason?: string;
  superseded_by?: string;
  date?: string;
  expected_version?: number;
  expected_content_hash?: string;
}

interface ReopenDocumentRequest {
  reason?: string;
  confidence?: string;
  last_verified?: string;
  review_after?: string;
  date?: string;
  expected_version?: number;
  expected_content_hash?: string;
}

function parseIfMatch(header?: string): string {
  if (!header) return "";
  let cleaned = header.trim();
  if (cleaned.startsWith("W/")) cleaned = cleaned.slice(2).trim();
  if (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) {
    cleaned = cleaned.slice(1, -1);
  }
  return cleaned.trim();
}

function resolveDocumentPreconditions(
  c: Context,
  expectedVersion?: number,
  expectedHash?: string,
): PageWritePreconditions | undefined {
  let targetVersion = expectedVersion;
  let targetHash = (expectedHash ?? "").trim();
  const ifMatch = parseIfMatch(c.req.header("if-match"));
  if (ifMatch && ifMatch !== "*") {
    if (/^\d+$/.test(ifMatch)) {
      if (targetVersion === undefined) targetVersion = Number.parseInt(ifMatch, 10);
    } else if (!targetHash) {
      targetHash = ifMatch;
    }
  }
  if (targetVersion === undefined && !targetHash) return undefined;
  return {
    ...(targetVersion !== undefined ? { expected_version: targetVersion } : {}),
    ...(targetHash ? { expected_content_hash: targetHash } : {}),
  };
}

function versionConflictResponse(c: Context, err: VersionConflictError): Response {
  return writeJson(c, 409, {
    error: err.message,
    code: err.code,
    ...(err.current_version !== undefined ? { current_version: err.current_version } : {}),
    ...(err.expected_version !== undefined ? { expected_version: err.expected_version } : {}),
    ...(err.current_content_hash !== undefined ? { current_content_hash: err.current_content_hash } : {}),
    ...(err.expected_content_hash ? { expected_content_hash: err.expected_content_hash } : {}),
    ...(err.relative_path ? { relative_path: err.relative_path } : {}),
  });
}

function checkDocumentConcurrency(
  c: Context,
  doc: Document,
  preconditions?: PageWritePreconditions,
): Response | null {
  if (!preconditions) return null;
  if (preconditions.expected_version !== undefined && doc.version !== preconditions.expected_version) {
    return writeJson(c, 409, {
      error: "document version conflict",
      code: "VERSION_CONFLICT",
      current_version: doc.version,
      expected_version: preconditions.expected_version,
      current_content_hash: doc.content_hash,
    });
  }
  if (preconditions.expected_content_hash && doc.content_hash !== preconditions.expected_content_hash) {
    return writeJson(c, 409, {
      error: "document content hash conflict",
      code: "VERSION_CONFLICT",
      current_version: doc.version,
      ...(preconditions.expected_version !== undefined ? { expected_version: preconditions.expected_version } : {}),
      current_content_hash: doc.content_hash,
      expected_content_hash: preconditions.expected_content_hash,
    });
  }
  return null;
}

interface MoveDocumentRequest {
  target_folder?: string;
  filename?: string;
}

interface BulkDeleteRequest {
  ids?: string[];
}

async function withPageLock<T>(ctx: ApiContext, relPath: string, fn: () => Promise<T>): Promise<T> {
  if (!ctx.lockMgr || !relPath) return fn();
  const release = await ctx.lockMgr.lock(relPath);
  try {
    return await fn();
  } finally {
    release();
  }
}

function parseOptionalPositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n >= 1 ? n : undefined;
}

function sliceMarkdownLines(content: string, lineStart?: number, lineEnd?: number): { text: string; lineCount: number } {
  const lines = content.split(/\r?\n/);
  const total = lines.length;
  const start = Math.max(1, lineStart ?? 1);
  const end = Math.min(total, lineEnd ?? total);
  const text = start <= end ? lines.slice(start - 1, end).join("\n") : "";
  return { text, lineCount: total };
}

function parseReadViewOptions(c: Context, defaultIncludeContent: boolean) {
  const includeContentRaw = c.req.query("include_content");
  const includeContent =
    includeContentRaw !== undefined ? includeContentRaw !== "false" && includeContentRaw !== "0" : defaultIncludeContent;
  const includeRefsRaw = (c.req.query("include_refs") ?? "").trim().toLowerCase();
  const includeRefs = includeRefsRaw !== "false" && includeRefsRaw !== "0";
  const outlineOnlyRaw = (c.req.query("outline_only") ?? "").trim().toLowerCase();
  const outlineOnly = outlineOnlyRaw === "true" || outlineOnlyRaw === "1";
  const heading = (c.req.query("heading") ?? "").trim();
  const lineStart = parseOptionalPositiveInt(c.req.query("line_start"));
  const lineEnd = parseOptionalPositiveInt(c.req.query("line_end"));
  return { includeContent, includeRefs, outlineOnly, heading, lineStart, lineEnd };
}

function applyReadViewToContent(
  content: string,
  opts: { includeContent: boolean; outlineOnly: boolean; heading: string; lineStart?: number; lineEnd?: number },
): Record<string, unknown> {
  const contentLength = [...content].length;
  const lineCount = content ? content.split(/\r?\n/).length : 0;
  if (opts.outlineOnly) {
    return {
      content: "",
      content_length: contentLength,
      line_count: lineCount,
      outline: extractMarkdownOutline(content),
    };
  }
  if (!opts.includeContent) {
    return {
      content: "",
      content_length: contentLength,
    };
  }
  if (opts.heading) {
    const sec = extractMarkdownSection(content, opts.heading);
    return {
      content: sec.text,
      content_length: contentLength,
      line_count: lineCount,
      section_heading: opts.heading,
      section_matched: sec.matched,
    };
  }
  if (opts.lineStart !== undefined || opts.lineEnd !== undefined) {
    const sliced = sliceMarkdownLines(content, opts.lineStart, opts.lineEnd);
    return {
      content: sliced.text,
      content_length: contentLength,
      line_count: sliced.lineCount,
      line_sliced: true,
    };
  }
  return {
    content,
    content_length: contentLength,
  };
}

export function documentsApi(ctx: ApiContext) {
  return {
    async listDocuments(c: Context): Promise<Response> {
      const rawArchived = (c.req.query("archived") ?? "").trim().toLowerCase();
      const archived: ArchiveFilter =
        rawArchived === "include" || rawArchived === "only" || rawArchived === "exclude"
          ? rawArchived
          : c.req.query("include_archived") === "true"
            ? "include"
            : "exclude";
      const folder = (c.req.query("folder") ?? "").trim();
      const tags = c.req.queries("tags") ?? c.req.queries("tag") ?? [];
      const tagMode = (c.req.query("tag_mode") ?? "").trim().toLowerCase() === "all" ? "all" : "any";
      const updatedAfter = (c.req.query("updated_after") ?? "").trim();
      const updatedBefore = (c.req.query("updated_before") ?? "").trim();
      const paginated = c.req.query("paginated") === "true";
      const rawLimit = Number.parseInt(c.req.query("limit") ?? "", 10);
      const rawOffset = Number.parseInt(c.req.query("offset") ?? "", 10);
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, rawLimit) : undefined;
      const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;

      const filter = {
        source_kind: c.req.query("source_kind") ?? "",
        page_types: c.req.queries("types") ?? c.req.queries("type") ?? [],
        exclude_hidden: c.req.query("exclude_hidden") === "true",
        experience_kinds: c.req.queries("kinds") ?? c.req.queries("kind") ?? [],
        statuses: c.req.queries("statuses") ?? c.req.queries("status") ?? [],
        confidences: c.req.queries("confidences") ?? c.req.queries("confidence") ?? [],
        archived,
        review_overdue: c.req.query("review_overdue") === "true",
        ...(folder ? { folder } : {}),
        ...(tags.length > 0 ? { tags, tag_mode: tagMode as "any" | "all" } : {}),
        ...(updatedAfter ? { updated_after: updatedAfter } : {}),
        ...(updatedBefore ? { updated_before: updatedBefore } : {}),
        ...(!paginated && limit !== undefined ? { limit } : {}),
        ...(!paginated && offset > 0 ? { offset } : {}),
      };
      try {
        let docs = await ctx.db.listDocumentsFiltered(filter);
        // Apply folder/tag/date filtering in-memory too so mock stores in tests stay consistent
        if (folder) {
          const cleanFolder = folder.replace(/^\/+|\/+$/g, "").replace(/^wiki\//, "");
          if (cleanFolder) {
            docs = docs.filter((d) => d.relative_path.startsWith(`wiki/${cleanFolder}/`));
          }
        }
        if (tags.length > 0) {
          const wanted = tags.map((t) => t.trim().toLowerCase()).filter(Boolean);
          if (wanted.length > 0) {
            docs = docs.filter((d) => {
              const docTags = new Set((d.tags ?? []).map((t) => t.trim().toLowerCase()));
              return tagMode === "all"
                ? wanted.every((t) => docTags.has(t))
                : wanted.some((t) => docTags.has(t));
            });
          }
        }
        if (updatedAfter) {
          docs = docs.filter((d) => (d.updated_at || "") >= updatedAfter);
        }
        if (updatedBefore) {
          docs = docs.filter((d) => (d.updated_at || "") <= updatedBefore);
        }

        if (paginated) {
          const total = docs.length;
          const pageLimit = limit ?? 50;
          const items = docs.slice(offset, offset + pageLimit);
          return writeJson(c, 200, {
            items,
            total,
            limit: pageLimit,
            offset,
            has_more: offset + items.length < total,
          });
        }
        if (offset > 0 || limit !== undefined) {
          const end = limit !== undefined ? offset + limit : undefined;
          docs = docs.slice(offset, end);
        }
        return writeJson(c, 200, docs);
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async getDocumentByPath(c: Context): Promise<Response> {
      const rawPath = (c.req.query("path") ?? "").trim();
      if (!rawPath) return writeError(c, 400, "query parameter 'path' is required");
      const cleanPath = rawPath.replace(/^\/+/, "");
      const view = parseReadViewOptions(c, true);
      try {
        let doc = await ctx.db.getDocumentByRelativePath(cleanPath);
        if (!doc && !cleanPath.startsWith("wiki/")) {
          doc = await ctx.db.getDocumentByRelativePath(`wiki/${cleanPath}`);
        }
        if (!doc) return writeError(c, 404, "document not found");

        const etag = computeWeakEtag([
          doc.id,
          doc.version,
          doc.content_hash,
          view.includeContent,
          view.includeRefs,
          view.outlineOnly,
          view.heading,
          view.lineStart,
          view.lineEnd,
        ]);
        if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
          return new Response(null, { status: 304, headers: { ETag: etag } });
        }

        const [refs, archiveSources, mirrorLinks] = view.includeRefs
          ? await Promise.all([
              buildReferencesPayload(ctx.db, doc, ctx.globalDb ?? ctx.db),
              typeof ctx.db.listDocumentArchiveSources === "function"
                ? ctx.db.listDocumentArchiveSources(doc.id)
                : Promise.resolve([]),
              typeof ctx.db.listMirrorLinksByTarget === "function"
                ? ctx.db.listMirrorLinksByTarget("wiki_document", doc.id).catch(() => [])
                : Promise.resolve([]),
            ])
          : [{ reference_entries: [], wikilinks: [] }, [], []];

        const viewPatch = applyReadViewToContent(doc.content ?? "", view);
        c.header("ETag", etag);
        return writeJson(c, 200, {
          ...doc,
          ...viewPatch,
          ...refs,
          archive_sources: archiveSources,
          mirror_links: mirrorLinks,
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async getDocument(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      const view = parseReadViewOptions(c, true);
      try {
        const doc = await ctx.db.getDocument(id);
        if (!doc) return writeError(c, 404, "document not found");

        const etag = computeWeakEtag([
          doc.id,
          doc.version,
          doc.content_hash,
          view.includeContent,
          view.includeRefs,
          view.outlineOnly,
          view.heading,
          view.lineStart,
          view.lineEnd,
        ]);
        if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
          return new Response(null, { status: 304, headers: { ETag: etag } });
        }

        const [refs, archiveSources, mirrorLinks] = view.includeRefs
          ? await Promise.all([
              buildReferencesPayload(ctx.db, doc, ctx.globalDb ?? ctx.db),
              typeof ctx.db.listDocumentArchiveSources === "function"
                ? ctx.db.listDocumentArchiveSources(doc.id)
                : Promise.resolve([]),
              typeof ctx.db.listMirrorLinksByTarget === "function"
                ? ctx.db.listMirrorLinksByTarget("wiki_document", doc.id).catch(() => [])
                : Promise.resolve([]),
            ])
          : [{ reference_entries: [], wikilinks: [] }, [], []];

        const viewPatch = applyReadViewToContent(doc.content ?? "", view);
        c.header("ETag", etag);
        return writeJson(c, 200, {
          ...doc,
          ...viewPatch,
          ...refs,
          archive_sources: archiveSources,
          mirror_links: mirrorLinks,
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async getDocumentContent(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      try {
        const doc = await ctx.db.getDocument(id);
        if (!doc) return writeError(c, 404, "document not found");
        const etag = computeWeakEtag([doc.id, doc.version, doc.content_hash, "content"]);
        if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
          return new Response(null, { status: 304, headers: { ETag: etag } });
        }
        c.header("ETag", etag);
        return writeJson(c, 200, { content: doc.content });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async createDocument(c: Context): Promise<Response> {
      const req = await readJsonBody<CreateDocumentRequest>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      if (!req.filename) return writeError(c, 400, "filename is required");

      const { relPath, sourceKind } = normalizeCreateDocumentRelPath(req.path, req.filename, req.source_kind);
      if (sourceKind === "wiki") {
        if (isOverviewPseudoPath(relPath)) {
          return writeError(c, 400, `overview pages (${relPath}) are dynamically computed from DB`);
        }
        try {
          validateWikiWritePath(relPath);
          const existingByPath =
            typeof ctx.db.getDocumentByRelativePath === "function"
              ? await ctx.db.getDocumentByRelativePath(relPath)
              : null;
          await assertCanonicalWikiWritePath(ctx.db, relPath, {
            existing: Boolean(existingByPath),
            origin: "manual",
          });
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
      }
      if (req.page_type && !isValidPageType(req.page_type)) {
        return writeError(c, 400, `invalid page_type: ${req.page_type}`);
      }
      let dir = path.posix.dirname(`/${relPath}`);
      if (!dir.endsWith("/")) dir += "/";

      const rawContent = req.content ?? "";
      const fm = parseFrontmatter(rawContent);
      const resolvedPageType =
        sourceKind === "wiki"
          ? resolvePageType(fm.type, req.page_type ?? "", relPath)
          : "";
      const initialContent =
        sourceKind === "wiki" && !isWikiSystemPath(relPath)
          ? fillMissingWikiFrontmatter(rawContent, {
              relPath,
              pageType: resolvedPageType,
              title: req.title,
              tags: req.tags,
              today: todayIsoDate(),
            })
          : rawContent;
      let prepared;
      try {
        prepared = assertValidWikiDocumentMutation({
          relPath,
          content: initialContent,
          sourceKind,
          fileType: path.extname(relPath).replace(/^\./, ""),
          pageType: resolvedPageType,
        });
      } catch (error) {
        if (error instanceof DocumentMutationValidationError) {
          return writeJson(c, error.status, {
            error: error.message,
            code: error.code,
            issues: error.issues,
          });
        }
        return writeError(c, 400, errorMessage(error));
      }
      const effectiveFm = sourceKind === "wiki" ? prepared.fm : fm;

      const doc: Document = {
        id: "",
        user_id: "",
        filename: path.posix.basename(relPath),
        title: req.title || effectiveFm.title || "",
        path: dir,
        relative_path: relPath,
        source_kind: sourceKind,
        file_type: path.extname(relPath).replace(/^\./, ""),
        file_size: 0,
        document_number: 0,
        status: "ready",
        page_count: 0,
        content: prepared.content,
        tags: req.tags ?? effectiveFm.tags ?? [],
        date: effectiveFm.date || "",
        metadata: "",
        error_message: "",
        version: 0,
        parser: "",
        content_hash: prepared.contentHash,
        stale_since: "",
        highlights: "[]",
        created_at: "",
        updated_at: "",
        page_type: prepared.pageType || resolvedPageType,
      };

      try {
        const changeSetId = await withPageLock(ctx, doc.relative_path, () =>
          applyPageWrite(
            ctx,
            "manual",
            "create page",
            doc,
            "create",
            { must_not_exist: true },
            prepared.entries,
          ),
        );
        const saved = await ctx.db.getDocument(doc.id);
        if (saved) Object.assign(doc, saved);
        logDocument(ctx.db, "created", doc.id, doc.relative_path, "api");
        return writeJson(c, 201, {
          ...doc,
          change_set_id: changeSetId,
          lint_warnings: prepared.warnings,
        });
      } catch (error) {
        if (error instanceof VersionConflictError) return versionConflictResponse(c, error);
        if (error instanceof CanonicalPageConflictError) {
          return writeJson(c, 409, { error: error.message, code: "CANONICAL_CONFLICT" });
        }
        return writeError(c, 500, errorMessage(error));
      }
    },

    async updateDocumentContent(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      const req = await readJsonBody<UpdateContentRequest>(c);
      if (!req) return writeError(c, 400, "invalid request body");

      try {
        const doc = await ctx.db.getDocument(id);
        if (!doc) return writeError(c, 404, "document not found");
        const preconditions = resolveDocumentPreconditions(c, req.expected_version, req.expected_content_hash);
        const conflict = checkDocumentConcurrency(c, doc, preconditions);
        if (conflict) return conflict;

        const prepared = assertValidWikiDocumentMutation({
          relPath: doc.relative_path,
          content: req.content ?? "",
          sourceKind: doc.source_kind,
          fileType: doc.file_type,
          pageType: doc.page_type,
        });
        doc.content = prepared.content;
        doc.stale_since = "";
        if (doc.source_kind === "wiki") {
          if (prepared.pageType) {
            doc.page_type = prepared.pageType;
          }
          syncDocumentMetaFromContent(doc);
        }
        doc.content_hash = prepared.contentHash;
        const changeSetId = await withPageLock(ctx, doc.relative_path, () =>
          applyPageWrite(ctx, "manual", "update page content", doc, "update", preconditions, prepared.entries),
        );
        const updated = await ctx.db.getDocument(id);
        logDocument(ctx.db, "updated", id, doc.relative_path, "api");
        return writeJson(c, 200, {
          ...(updated ?? doc),
          change_set_id: changeSetId,
          lint_warnings: prepared.warnings,
        });
      } catch (error) {
        if (error instanceof DocumentMutationValidationError) {
          return writeJson(c, error.status, {
            error: error.message,
            code: error.code,
            issues: error.issues,
          });
        }
        if (error instanceof VersionConflictError) return versionConflictResponse(c, error);
        if (error instanceof CanonicalPageConflictError) {
          return writeJson(c, 409, { error: error.message, code: "CANONICAL_CONFLICT" });
        }
        return writeError(c, 500, errorMessage(error));
      }
    },

    async patchDocumentContent(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      const req = await readJsonBody<PatchContentRequest>(c);
      if (!req) return writeError(c, 400, "invalid request body");

      try {
        const doc = await ctx.db.getDocument(id);
        if (!doc) return writeError(c, 404, "document not found");
        const preconditions = resolveDocumentPreconditions(c, req.expected_version, req.expected_content_hash);
        const conflict = checkDocumentConcurrency(c, doc, preconditions);
        if (conflict) return conflict;

        const edits = Array.isArray(req.edits) ? req.edits : [];
        const hasEdits = edits.length > 0;
        const mergePatch = req.frontmatter_merge;
        const hasMerge = Boolean(
          mergePatch && typeof mergePatch === "object" && !Array.isArray(mergePatch) && Object.keys(mergePatch).length > 0,
        );
        if (!hasEdits && !hasMerge) {
          throw new TextPatchError("PATCH_VALIDATION_ERROR", 400, "edits or frontmatter_merge must be provided");
        }

        if (hasMerge && mergePatch) {
          if (mergePatch.confidence !== undefined) {
            const conf = mergePatch.confidence.trim().toLowerCase();
            if (conf && !isValidConfidence(conf)) {
              return writeError(c, 400, `invalid confidence: ${mergePatch.confidence}`);
            }
          }
          if (mergePatch.page_status !== undefined) {
            const st = mergePatch.page_status.trim().toLowerCase();
            if (doc.page_type === "experience" && st && !isValidExperienceStatus(st)) {
              return writeError(c, 400, `invalid experience status: ${mergePatch.page_status}`);
            }
          }
          if (mergePatch.last_verified !== undefined) {
            const lv = mergePatch.last_verified.trim();
            if (lv && !isValidIsoDate(lv)) {
              return writeError(c, 400, `invalid last_verified date: ${mergePatch.last_verified}`);
            }
          }
          if (mergePatch.date !== undefined) {
            const dt = mergePatch.date.trim();
            if (dt && !isValidIsoDate(dt)) {
              return writeError(c, 400, `invalid date: ${mergePatch.date}`);
            }
          }
        }

        const origContent = doc.content ?? "";
        const patched = hasEdits
          ? applyTextEdits(origContent, edits)
          : { content: origContent, applied_edits: 0, changed: false, line_delta: 0 };

        const finalContent = hasMerge && mergePatch
          ? mergeFrontmatterPatch(patched.content, mergePatch)
          : patched.content;
        const finalChanged = finalContent !== origContent;
        const finalLineDelta = (finalContent ? finalContent.split("\n").length : 0) - (origContent ? origContent.split("\n").length : 0);

        if (req.dry_run) {
          return writeJson(c, 200, {
            dry_run: true,
            document_id: doc.id,
            relative_path: doc.relative_path,
            applied_edits: patched.applied_edits,
            changed: finalChanged,
            line_delta: finalLineDelta,
            current_version: doc.version,
            content_hash: contentHash(finalContent),
            preview_content: finalContent,
          });
        }

        const prepared = assertValidWikiDocumentMutation({
          relPath: doc.relative_path,
          content: finalContent,
          sourceKind: doc.source_kind,
          fileType: doc.file_type,
          pageType: doc.page_type,
        });
        doc.content = prepared.content;
        doc.content_hash = prepared.contentHash;
        if (finalChanged) {
          doc.stale_since = "";
        }
        if (doc.source_kind === "wiki") {
          if (prepared.pageType) {
            doc.page_type = prepared.pageType;
          }
          syncDocumentMetaFromContent(doc);
        }
        const changeSetId = await withPageLock(ctx, doc.relative_path, () =>
          applyPageWrite(ctx, "manual", "patch page content", doc, "update", preconditions, prepared.entries),
        );
        const updated = await ctx.db.getDocument(id);
        logDocument(ctx.db, "updated", id, doc.relative_path, "api");
        return writeJson(c, 200, {
          ...(updated ?? doc),
          applied_edits: patched.applied_edits,
          changed: finalChanged,
          line_delta: finalLineDelta,
          change_set_id: changeSetId,
          lint_warnings: prepared.warnings,
        });
      } catch (error) {
        if (error instanceof DocumentMutationValidationError) {
          return writeJson(c, error.status, {
            error: error.message,
            code: error.code,
            issues: error.issues,
          });
        }
        if (error instanceof VersionConflictError) return versionConflictResponse(c, error);
        if (error instanceof CanonicalPageConflictError) {
          return writeJson(c, 409, { error: error.message, code: "CANONICAL_CONFLICT" });
        }
        if (error instanceof TextPatchError) {
          return writeJson(c, error.status, {
            error: error.message,
            code: error.code,
            ...(error.details ? { details: error.details } : {}),
          });
        }
        return writeError(c, 500, errorMessage(error));
      }
    },

    async updateDocumentMetadata(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      const req = await readJsonBody<UpdateMetadataRequest>(c);
      if (!req) return writeError(c, 400, "invalid request body");

      try {
        const existing = await ctx.db.getDocument(id);
        if (!existing) return writeError(c, 404, "document not found");
        const preconditions = resolveDocumentPreconditions(c, req.expected_version, req.expected_content_hash);
        const conflict = checkDocumentConcurrency(c, existing, preconditions);
        if (conflict) return conflict;

        const fmUpdates: Record<string, string | string[] | undefined> = {};
        if (req.page_type !== undefined) {
          if (!isValidPageType(req.page_type)) {
            return writeError(c, 400, `invalid page_type: ${req.page_type}`);
          }
          const cleanType = req.page_type.trim().toLowerCase();
          existing.page_type = cleanType;
          fmUpdates.type = cleanType;
        }
        if (req.confidence !== undefined) {
          const conf = req.confidence.trim().toLowerCase();
          if (conf && !isValidConfidence(conf)) {
            return writeError(c, 400, `invalid confidence: ${req.confidence}`);
          }
          existing.confidence = conf;
          fmUpdates.confidence = conf;
        }
        if (req.experience_kind !== undefined) {
          const kind = req.experience_kind.trim().toLowerCase();
          if (kind && !isValidExperienceKind(kind)) {
            return writeError(c, 400, `invalid experience_kind: ${req.experience_kind}`);
          }
          existing.experience_kind = kind;
          fmUpdates.kind = kind;
        }
        if (req.page_status !== undefined) {
          const status = req.page_status.trim().toLowerCase();
          if (existing.page_type === "experience" && status && !isValidExperienceStatus(status)) {
            return writeError(c, 400, `invalid experience status: ${req.page_status}`);
          }
          existing.page_status = status;
          fmUpdates.status = status;
        }
        if (req.last_verified !== undefined) {
          const lv = req.last_verified.trim();
          if (lv && !isValidIsoDate(lv)) {
            return writeError(c, 400, `invalid last_verified date: ${req.last_verified}`);
          }
          existing.last_verified = lv;
          fmUpdates.last_verified = lv;
        }
        if (existing.review_after || req.review_after !== undefined) {
          existing.review_after = "";
          fmUpdates.review_after = "";
        }
        if (req.aliases !== undefined) {
          existing.aliases = req.aliases.map((a) => a.trim()).filter(Boolean);
          fmUpdates.aliases = existing.aliases;
        }
        if (req.symptoms !== undefined) {
          existing.symptoms = req.symptoms.map((s) => s.trim()).filter(Boolean);
          fmUpdates.symptoms = existing.symptoms;
        }
        if (req.title) {
          existing.title = req.title;
          fmUpdates.title = req.title;
        }
        if (req.tags !== undefined) {
          existing.tags = req.tags;
          fmUpdates.tags = req.tags;
        }
        if (req.date) {
          existing.date = req.date;
          fmUpdates.date = req.date;
        }
        if (req.metadata) existing.metadata = req.metadata;

        let metadataWarnings: Array<{ severity: "error" | "warning"; code: string; message: string }> = [];
        if (existing.source_kind === "wiki" && Object.keys(fmUpdates).length > 0) {
          existing.content = upsertFrontmatterFields(existing.content ?? "", fmUpdates);
          const preparedMeta = assertValidWikiDocumentMutation({
            relPath: existing.relative_path,
            content: existing.content,
            sourceKind: existing.source_kind,
            fileType: existing.file_type,
            pageType: existing.page_type,
          });
          existing.content = preparedMeta.content;
          existing.content_hash = preparedMeta.contentHash;
          metadataWarnings = preparedMeta.warnings;
          syncDocumentMetaFromContent(existing);
        }
        const changeSetId = await withPageLock(ctx, existing.relative_path, () =>
          applyPageWrite(ctx, "manual", "update page metadata", existing, "update", preconditions),
        );
        const doc = await ctx.db.getDocument(id);
        logDocument(ctx.db, "updated", id, existing.relative_path, "api");
        return writeJson(c, 200, {
          ...(doc ?? existing),
          change_set_id: changeSetId,
          lint_warnings: metadataWarnings,
        });
      } catch (error) {
        if (error instanceof DocumentMutationValidationError) {
          return writeJson(c, error.status, {
            error: error.message,
            code: error.code,
            issues: error.issues,
          });
        }
        if (error instanceof VersionConflictError) return versionConflictResponse(c, error);
        if (error instanceof CanonicalPageConflictError) {
          return writeJson(c, 409, { error: error.message, code: "CANONICAL_CONFLICT" });
        }
        return writeError(c, 500, errorMessage(error));
      }
    },

    async archiveDocument(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      const req = await readJsonBody<ArchiveDocumentRequest>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      try {
        const existing = await ctx.db.getDocument(id);
        if (!existing) return writeError(c, 404, "document not found");
        const preconditions = resolveDocumentPreconditions(c, req.expected_version, req.expected_content_hash);
        const conflict = checkDocumentConcurrency(c, existing, preconditions);
        if (conflict) return conflict;
        if (isSystemDocument(existing)) {
          return writeError(c, 400, `system page cannot be archived: ${existing.relative_path}`);
        }
        const archived = buildArchivedDocument(existing, {
          reason: req.reason ?? "",
          supersededBy: req.superseded_by,
          date: req.date,
        });
        const changeSetId = await withPageLock(ctx, existing.relative_path, () =>
          applyPageWrite(ctx, "manual", `archive page: ${archived.archive_reason}`, archived, "archive", preconditions),
        );
        const doc = await ctx.db.getDocument(id);
        logDocument(ctx.db, "archived", id, existing.relative_path, "api");
        return writeJson(c, 200, { ...(doc ?? archived), change_set_id: changeSetId });
      } catch (error) {
        if (error instanceof VersionConflictError) return versionConflictResponse(c, error);
        if (error instanceof ArchiveValidationError) return writeError(c, 400, error.message);
        return writeError(c, 500, errorMessage(error));
      }
    },

    async reopenDocument(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      const req = (await readJsonBody<ReopenDocumentRequest>(c)) ?? {};
      try {
        const existing = await ctx.db.getDocument(id);
        if (!existing) return writeError(c, 404, "document not found");
        const preconditions = resolveDocumentPreconditions(c, req.expected_version, req.expected_content_hash);
        const conflict = checkDocumentConcurrency(c, existing, preconditions);
        if (conflict) return conflict;
        const reopened = buildReopenedDocument(existing, {
          reason: req.reason,
          confidence: req.confidence,
          lastVerified: req.last_verified,
          reviewAfter: req.review_after,
          date: req.date,
        });
        const changeSetId = await withPageLock(ctx, existing.relative_path, () =>
          applyPageWrite(ctx, "manual", "reopen page", reopened, "reopen", preconditions),
        );
        const doc = await ctx.db.getDocument(id);
        logDocument(ctx.db, "reopened", id, existing.relative_path, "api");
        return writeJson(c, 200, { ...(doc ?? reopened), change_set_id: changeSetId });
      } catch (error) {
        if (error instanceof VersionConflictError) return versionConflictResponse(c, error);
        if (error instanceof ArchiveValidationError) return writeError(c, 400, error.message);
        return writeError(c, 500, errorMessage(error));
      }
    },

    async moveDocument(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      const req = await readJsonBody<MoveDocumentRequest>(c);
      if (!req || typeof req.target_folder !== "string") {
        return writeError(c, 400, "target_folder is required (empty string for the wiki root)");
      }
      try {
        const existing = typeof ctx.db.getDocument === "function" ? await ctx.db.getDocument(id) : null;
        if (existing) {
          const policy = await resolveSpaceIngestPolicy(ctx.db);
          const nextFolder = req.target_folder.trim().replace(/^\/+|\/+$/g, "").replace(/^wiki\//, "");
          const nextFile = (req.filename ?? existing.filename ?? "").trim() || existing.filename;
          const nextFilename = nextFile.toLowerCase().endsWith(".md") ? nextFile : `${nextFile}.md`;
          const nextRel = nextFolder ? `wiki/${nextFolder}/${nextFilename}` : `wiki/${nextFilename}`;
          if (policy.structurePolicyMode !== "legacy" && !nextFolder) {
            return writeError(c, 400, "业务页面不允许移动到 wiki/ 根目录，请指定主题目录");
          }
          await assertCanonicalWikiWritePath(ctx.db, nextRel, {
            existing: nextRel === existing.relative_path,
            origin: "manual",
          });
        }
        const result = await ctx.db.moveDocument(id, req.target_folder, req.filename, "api");
        const toRebuild = [
          result.document.relative_path,
          ...result.updated_link_paths,
        ].filter(Boolean);
        if (toRebuild.length > 0) {
          await rebuildReferences(ctx.db, [...new Set(toRebuild)]).catch(() => undefined);
        }
        if (result.updated_link_paths.length > 0) {
          ctx.wakeEmbeddingWorker?.();
        }
        logDocument(ctx.db, "moved", id, result.document.relative_path, "api");
        invalidateReferencesIndexCache(ctx.globalDb ?? ctx.db, ctx.spaceId);
        return writeJson(c, 200, {
          document: result.document,
          old_relative_path: result.old_relative_path,
          change_set_id: result.change_set_id,
          updated_link_count: result.updated_link_paths.length,
        });
      } catch (error) {
        if (error instanceof FolderValidationError) return writeError(c, 400, error.message);
        if (error instanceof FolderNotFoundError) return writeError(c, 404, error.message);
        if (error instanceof FolderConflictError) return writeError(c, 409, error.message);
        return writeError(c, 500, errorMessage(error));
      }
    },

    async deleteDocument(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      try {
        const doc = await ctx.db.getDocument(id);
        if (!doc) return writeError(c, 404, "document not found");
        if (isSystemDocument(doc)) {
          return writeError(c, 400, `system page cannot be deleted: ${doc.relative_path}`);
        }
        const relPath = docRelativePath(doc);
        await applyPageDelete(ctx, "manual", "delete page", relPath);
        logDocument(ctx.db, "deleted", id, relPath, "api");
        return writeJson(c, 200, { status: "deleted", path: relPath.replace(/^\/+/, "") });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async bulkDeleteDocuments(c: Context): Promise<Response> {
      const req = await readJsonBody<BulkDeleteRequest>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      if (!req.ids?.length) return writeError(c, 400, "ids array is required");

      const relPaths: string[] = [];
      for (const id of req.ids) {
        try {
          const doc = await ctx.db.getDocument(id);
          if (!doc) continue;
          if (isSystemDocument(doc)) {
            return writeError(c, 400, `system page cannot be deleted: ${doc.relative_path}`);
          }
          const rel = docRelativePath(doc);
          if (rel) relPaths.push(rel);
        } catch {
          continue;
        }
      }
      try {
        await applyPageDeletes(ctx, "manual", "bulk delete", relPaths);
        const deleted = relPaths.length;
        record(ctx.db, {
          level: "info",
          category: "document",
          action: "bulk_deleted",
          message: `批量删除 ${deleted} 个文档`,
          source: "api",
          details: { deleted_count: deleted, ids: req.ids },
        });
        return writeJson(c, 200, { deleted });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async batchDocuments(c: Context): Promise<Response> {
      const req = await readJsonBody<{
        ops?: BatchDocOp[];
        summary?: string;
        dry_run?: boolean;
      }>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      try {
        const result = await executeWikiBatch(ctx.db, req, "api");
        if (!result.dry_run) {
          if (result.affected_pages > 0) {
            invalidateReferencesIndexCache(ctx.globalDb ?? ctx.db, ctx.spaceId ?? ctx.db.spaceId);
            ctx.wakeEmbeddingWorker?.();
          }
          record(ctx.db, {
            level: "info",
            category: "document",
            action: "batch_applied",
            message: `批量执行 ${result.op_count} 个文档操作（影响 ${result.affected_pages} 页）`,
            source: "api",
            details: {
              change_set_id: result.change_set_id,
              op_count: result.op_count,
              affected_pages: result.affected_pages,
            },
          });
        }
        return writeJson(c, 200, result);
      } catch (error) {
        if (error instanceof BatchOperationError) {
          return writeJson(c, error.status, {
            error: error.message,
            code: error.code,
            ...(error.opIndex !== undefined ? { op_index: error.opIndex } : {}),
            ...(error.details ? { details: error.details } : {}),
          });
        }
        if (error instanceof VersionConflictError) return versionConflictResponse(c, error);
        if (error instanceof CanonicalPageConflictError) {
          return writeJson(c, 409, { error: error.message, code: "CANONICAL_CONFLICT" });
        }
        return writeError(c, 500, errorMessage(error));
      }
    },

    async batchGetDocuments(c: Context): Promise<Response> {
      const req = await readJsonBody<{
        ids?: string[];
        paths?: string[];
        folder?: string;
        limit?: number;
        exclude_index?: boolean;
        fields?: "meta" | "content" | "outline";
        heading?: string;
      }>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      const ids = Array.isArray(req.ids) ? req.ids.map((s) => String(s).trim()).filter(Boolean) : [];
      const paths = Array.isArray(req.paths) ? req.paths.map((s) => String(s).trim()).filter(Boolean) : [];
      const folder = typeof req.folder === "string" ? req.folder.trim() : "";
      const excludeIndex = req.exclude_index === true;
      const heading = typeof req.heading === "string" ? req.heading.trim() : "";
      if (ids.length === 0 && paths.length === 0 && !folder) {
        return writeError(c, 400, "ids, paths, or folder is required");
      }
      if (ids.length + paths.length > MAX_BATCH_GET) {
        return writeError(c, 400, `batch-get total items exceeds maximum ${MAX_BATCH_GET}`);
      }
      const fields = req.fields ?? "content";
      if (fields !== "meta" && fields !== "content" && fields !== "outline") {
        return writeError(c, 400, "fields must be meta, content, or outline");
      }
      const rawLimit = typeof req.limit === "number" && Number.isFinite(req.limit) ? Math.floor(req.limit) : MAX_BATCH_GET;
      const folderLimit = Math.max(1, Math.min(MAX_BATCH_GET, rawLimit));

      try {
        const seenIds = new Set<string>();
        const documents: Array<Record<string, unknown>> = [];
        const notFound: string[] = [];

        const pushDoc = (doc: Document) => {
          if (seenIds.has(doc.id)) return;
          if (excludeIndex && doc.filename.toLowerCase().endsWith("index.md")) return;
          seenIds.add(doc.id);
          const content = doc.content ?? "";
          const contentLength = [...content].length;
          if (fields === "meta") {
            documents.push({ ...doc, content: "", content_length: contentLength });
          } else if (fields === "outline") {
            documents.push({
              ...doc,
              content: "",
              content_length: contentLength,
              line_count: content.split(/\r?\n/).length,
              outline: extractMarkdownOutline(content),
            });
          } else if (heading) {
            const sec = extractMarkdownSection(content, heading);
            documents.push({
              ...doc,
              content: sec.text,
              content_length: contentLength,
              section_heading: heading,
              section_matched: sec.matched,
            });
          } else {
            documents.push({ ...doc, content_length: contentLength });
          }
        };

        const effectiveIds = [...ids];
        if (folder) {
          const cleanFolder = folder.replace(/^\/+|\/+$/g, "").replace(/^wiki\//, "");
          let listed = await ctx.db.listDocumentsFiltered({
            source_kind: "wiki",
            folder,
            archived: "exclude",
          });
          if (cleanFolder) {
            listed = listed.filter((d) => d.relative_path.startsWith(`wiki/${cleanFolder}/`));
          }
          if (excludeIndex) {
            listed = listed.filter((d) => !d.filename.toLowerCase().endsWith("index.md"));
          }
          const remaining = Math.max(0, MAX_BATCH_GET - effectiveIds.length - paths.length);
          const capped = listed.slice(0, Math.min(folderLimit, remaining));
          if (fields === "meta") {
            for (const d of capped) pushDoc(d);
          } else {
            for (const d of capped) effectiveIds.push(d.id);
          }
        }

        // Batch fetch IDs and paths in parallel (single SQL ANY($1::text[]) on PostgresStore)
        const pathCandidates = new Set<string>();
        for (const rawPath of paths) {
          const clean = rawPath.replace(/^\/+/, "");
          if (!clean) continue;
          pathCandidates.add(clean);
          if (!clean.startsWith("wiki/")) pathCandidates.add(`wiki/${clean}`);
        }
        const candidatePathList = [...pathCandidates];

        const [byIdRows, byPathRows] = await Promise.all([
          effectiveIds.length === 0
            ? Promise.resolve<Document[]>([])
            : typeof ctx.db.getDocumentsByIds === "function"
              ? ctx.db.getDocumentsByIds(effectiveIds)
              : Promise.all(effectiveIds.map((id) => ctx.db.getDocument(id))).then((arr) =>
                  arr.filter((d): d is Document => d !== null),
                ),
          candidatePathList.length === 0
            ? Promise.resolve<Document[]>([])
            : typeof ctx.db.getDocumentsByRelativePaths === "function"
              ? ctx.db.getDocumentsByRelativePaths(candidatePathList)
              : Promise.all(candidatePathList.map((p) => ctx.db.getDocumentByRelativePath(p))).then((arr) =>
                  arr.filter((d): d is Document => d !== null),
                ),
        ]);

        const docById = new Map(byIdRows.map((d) => [d.id, d]));
        const docByPath = new Map(byPathRows.map((d) => [d.relative_path, d]));

        for (const id of effectiveIds) {
          const doc = docById.get(id);
          if (!doc) {
            if (ids.includes(id)) notFound.push(id);
          } else {
            pushDoc(doc);
          }
        }
        for (const rawPath of paths) {
          const clean = rawPath.replace(/^\/+/, "");
          const doc = docByPath.get(clean) ?? (!clean.startsWith("wiki/") ? docByPath.get(`wiki/${clean}`) : undefined);
          if (!doc) notFound.push(rawPath);
          else pushDoc(doc);
        }

        return writeJson(c, 200, { documents, not_found: notFound });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async listDocumentReferenceEntries(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      try {
        const doc = await ctx.db.getDocument(id);
        if (!doc || doc.deleted_at) return writeError(c, 404, "document not found");
        const entries = await ctx.db.listReferenceEntries(doc.id);
        return writeJson(c, 200, {
          document_id: doc.id,
          entries: entries.map((e) => ({
            kind: e.kind,
            raw_text: e.rawText,
            target_document_id: e.targetDocumentId,
            annotation: e.annotation,
            position: e.position,
            target_title: e.targetTitle || e.targetFilename,
          })),
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async replaceDocumentReferenceEntries(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      const req = await readJsonBody<{
        entries?: Array<{
          kind?: string;
          raw_text?: string;
          target_document_id?: string;
          annotation?: string;
        }>;
      }>(c);
      if (!req || !Array.isArray(req.entries)) {
        return writeError(c, 400, "entries array is required");
      }
      try {
        const doc = await ctx.db.getDocument(id);
        if (!doc || doc.deleted_at) return writeError(c, 404, "document not found");
        const mapped = req.entries
          .map((item, idx) => ({
            kind: (item.kind === "source" ? "source" : "related") as "related" | "source",
            rawText: String(item.raw_text ?? "").trim(),
            targetDocumentId: String(item.target_document_id ?? "").trim(),
            annotation: String(item.annotation ?? "").trim(),
            position: idx,
          }))
          .filter((e) => e.rawText.length > 0);
        await withPageLock(ctx, doc.relative_path, async () => {
          await ctx.db.replaceReferenceEntriesInTx(doc.id, mapped);
          await rebuildReferences(ctx.db, [doc.relative_path]).catch(() => undefined);
          if (typeof ctx.db.bumpSpaceDataRevision === "function") {
            await ctx.db.bumpSpaceDataRevision().catch(() => undefined);
          }
        });
        invalidateReferencesIndexCache(ctx.globalDb ?? ctx.db, ctx.spaceId ?? doc.space_id);
        const updated = await ctx.db.listReferenceEntries(doc.id);
        return writeJson(c, 200, {
          document_id: doc.id,
          entries: updated.map((e) => ({
            kind: e.kind,
            raw_text: e.rawText,
            target_document_id: e.targetDocumentId,
            annotation: e.annotation,
            position: e.position,
            target_title: e.targetTitle || e.targetFilename,
          })),
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async deleteDocumentReferenceEntries(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      const rawTextFilter = (c.req.query("raw_text") ?? "").trim();
      const kindFilter = (c.req.query("kind") ?? "").trim();
      const posParam = c.req.param("position");
      try {
        if (posParam !== undefined && posParam !== "") {
          const parsedPos = Number.parseInt(posParam, 10);
          if (!Number.isFinite(parsedPos) || parsedPos < 0) {
            return writeError(c, 400, "invalid position parameter");
          }
        }
        const doc = await ctx.db.getDocument(id);
        if (!doc || doc.deleted_at) return writeError(c, 404, "document not found");
        const { removedCount, remainingCount } = await withPageLock(ctx, doc.relative_path, async () => {
          const current = await ctx.db.listReferenceEntries(doc.id);
          let remaining = current;
          if (posParam !== undefined && posParam !== "") {
            const targetPos = Number.parseInt(posParam, 10);
            remaining = current.filter((e, idx) => e.position !== targetPos && idx !== targetPos);
          } else if (rawTextFilter) {
            remaining = current.filter(
              (e) => !(e.rawText === rawTextFilter && (!kindFilter || e.kind === kindFilter)),
            );
          } else {
            remaining = [];
          }
          const removed = current.length - remaining.length;
          await ctx.db.replaceReferenceEntriesInTx(
            doc.id,
            remaining.map((e, idx) => ({
              kind: e.kind,
              rawText: e.rawText,
              targetDocumentId: e.targetDocumentId,
              annotation: e.annotation,
              position: idx,
            })),
          );
          await rebuildReferences(ctx.db, [doc.relative_path]).catch(() => undefined);
          if (typeof ctx.db.bumpSpaceDataRevision === "function") {
            await ctx.db.bumpSpaceDataRevision().catch(() => undefined);
          }
          return { removedCount: removed, remainingCount: remaining.length };
        });
        invalidateReferencesIndexCache(ctx.globalDb ?? ctx.db, ctx.spaceId ?? doc.space_id);
        return writeJson(c, 200, {
          document_id: doc.id,
          removed: removedCount,
          remaining: remainingCount,
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },
  };
}

function isSystemDocument(doc: Document): boolean {
  return RESERVED_TOP_LEVEL_WIKI_PAGES.has(doc.relative_path) || isWikiSystemPath(doc.relative_path);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
