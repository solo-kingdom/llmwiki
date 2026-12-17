import path from "node:path";
import type { Context } from "hono";
import { logIngestJob, record } from "../activity/index.js";
import {
  defaultDirectUploadFolder,
  evaluateArchiveFolderPlacement,
  isBareSlugDisplayName,
  isCanonicalArchiveFolderPath,
  isDefaultSemanticArchiveFolder,
  isSystemAutoArchiveFolder,
  syncArchiveFolderMetaFromWiki,
  validateArchiveFolderEnforceMutation,
  validateCanonicalArchiveFolderPath,
} from "../archive/path_policy.js";
import { LEGACY_TYPE_ROOTS, resolveSpaceIngestPolicy } from "../engine/placement_policy.js";
import { folderPathFromWikiRelPath, WIKI_HIDDEN_SUBDIRS } from "../engine/wiki_org.js";
import { ArchiveStorageService, isTextEditableKind } from "../archive/storage.js";
import {
  buildFolderPolicyMap,
  normalizeArchiveMetadata,
  normalizeArchiveTags,
  parseArchiveNodeSyncPolicy,
  resolveArchiveEffectiveSyncPolicyFromStore,
  resolveEffectiveArchiveSyncPolicy,
  resolveSpaceArchiveDefaultSyncPolicy,
} from "../archive/sync_policy.js";
import {
  handleArchiveMoveOrPolicyChange,
  parseArchiveSyncTriggerMode,
  scheduleArchiveDelete,
  scheduleArchiveSync,
  type ScheduleArchiveSyncResult,
} from "../archive/sync_scheduler.js";
import { applyTextEdits, TextPatchError, type TextEdit } from "../engine/text_patch.js";
import { recordRulesSnapshot } from "../ingest/processor.js";
import {
  ancestorArchiveFolderPaths,
  ArchiveConflictError,
  ArchiveNotFoundError,
  ArchiveValidationError,
  buildArchiveRelativePath,
  normalizeArchiveFolderPath,
  validateArchiveFilename,
} from "../store/postgres/archives.js";

const MAX_ARCHIVE_BATCH = 100;
const MAX_ARCHIVE_BULK_INGEST = 50;
const MAX_BATCH_TEXT_BYTES = 256 * 1024;
import { SearchValidationError, validateSearchRegex } from "../store/postgres/chunks.js";
import type {
  ArchiveFile,
  ArchiveNodeMetadata,
  ArchiveNodeSyncPolicy,
  FolderDeleteMode,
  IngestJob,
  SearchMatchMode,
} from "../store/types.js";
import { getID, matchesIfNoneMatch, readJsonBody, writeError, writeJson, type ApiContext } from "./context.js";
import { SUPPORTED_INGEST_EXTENSIONS } from "./ingest_jobs.js";

function mapArchiveError(c: Context, error: unknown): Response {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof ArchiveValidationError || error instanceof SearchValidationError) {
    return writeError(c, 400, message);
  }
  if (error instanceof ArchiveNotFoundError) return writeError(c, 404, message);
  if (error instanceof ArchiveConflictError) {
    return writeJson(c, 409, {
      error: message,
      ...(error.conflicts?.length ? { conflicts: error.conflicts } : {}),
    });
  }
  return writeError(c, 500, message);
}

function parseArchiveIfMatch(header?: string): string {
  if (!header) return "";
  let cleaned = header.trim();
  if (cleaned.startsWith("W/")) cleaned = cleaned.slice(2).trim();
  if (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) {
    cleaned = cleaned.slice(1, -1);
  }
  return cleaned.trim();
}

function checkArchiveConcurrency(
  c: Context,
  file: ArchiveFile,
  expectedSha256?: string,
): Response | null {
  let target = (expectedSha256 ?? "").trim();
  if (!target) {
    const ifMatch = parseArchiveIfMatch(c.req.header("if-match"));
    if (ifMatch && ifMatch !== "*") target = ifMatch;
  }
  if (target && file.sha256 !== target) {
    return writeJson(c, 409, {
      error: "archive content conflict",
      code: "CONTENT_CONFLICT",
      current_sha256: file.sha256,
    });
  }
  return null;
}

function isSandboxedMedia(file: ArchiveFile): boolean {
  const ext = path.extname(file.filename).toLowerCase();
  const mime = file.media_type.toLowerCase();
  return (
    file.kind === "html" ||
    mime.includes("html") ||
    mime.includes("svg") ||
    ext === ".html" ||
    ext === ".htm" ||
    ext === ".svg"
  );
}

export function archivesApi(ctx: ApiContext) {
  const storage = () => new ArchiveStorageService(ctx.db, ctx.workspace);

  async function serveArchiveRaw(c: Context, file: ArchiveFile): Promise<Response> {
    const download = c.req.query("download") === "1" || c.req.query("download") === "true";
    const rangeHeader = c.req.header("range");
    const etag = file.sha256 ? `"${file.sha256}"` : "";
    if (etag && !rangeHeader && matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
      const notModHeaders = new Headers();
      notModHeaders.set("ETag", etag);
      notModHeaders.set("Cache-Control", "private, max-age=60");
      return new Response(null, { status: 304, headers: notModHeaders });
    }
    const res = await storage().openRangeStream(file, rangeHeader);

    const headers = new Headers();
    headers.set("Accept-Ranges", "bytes");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cache-Control", "private, max-age=60");
    if (etag) headers.set("ETag", etag);

    if (isSandboxedMedia(file)) {
      headers.set("Content-Security-Policy", download ? "sandbox" : "sandbox allow-scripts");
    }

    if (res.status === 416) {
      headers.set("Content-Range", res.contentRange ?? `bytes */${res.totalSize}`);
      return new Response(null, { status: 416, headers });
    }

    headers.set("Content-Type", file.media_type || "application/octet-stream");
    headers.set("Content-Length", String(res.contentLength));
    if (res.status === 206 && res.contentRange) {
      headers.set("Content-Range", res.contentRange);
    }
    if (download) {
      headers.set(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
      );
    }

    return new Response(res.stream ?? null, {
      status: res.status,
      headers,
    });
  }

  async function resolveArchiveByIdOrPath(id?: string, rawPath?: string): Promise<ArchiveFile | null> {
    const cleanId = (id ?? "").trim();
    if (cleanId) return ctx.db.getArchiveFile(cleanId);
    const cleanPath = (rawPath ?? "").trim().replace(/^\/+/, "");
    if (!cleanPath) return null;
    return ctx.db.getArchiveFileByRelativePath(cleanPath);
  }

  return {
    async getArchiveTree(c: Context): Promise<Response> {
      const folder = (c.req.query("folder") ?? "").trim();
      const kind = (c.req.query("kind") ?? "").trim();
      const q = (c.req.query("q") ?? "").trim();
      try {
        const normFolder = folder ? normalizeArchiveFolderPath(folder) : "";
        const [allFolders, files, spaceDefaultSyncPolicy] = await Promise.all([
          ctx.db.listArchiveFolders(),
          ctx.db.listArchiveFiles({ folder_path: normFolder, kind, q }),
          resolveSpaceArchiveDefaultSyncPolicy(ctx.db),
        ]);
        const folderPolicies = buildFolderPolicyMap(allFolders);
        const folders = normFolder
          ? allFolders.filter((f) => f.path === normFolder || f.path.startsWith(`${normFolder}/`))
          : allFolders;
        const enrichedFiles = files.map((file) => ({
          ...file,
          effective_sync_policy: resolveEffectiveArchiveSyncPolicy({
            filePolicy: file.sync_policy,
            folderPath: file.folder_path,
            folderPolicies,
            spaceDefaultPolicy: spaceDefaultSyncPolicy,
          }),
        }));
        return writeJson(c, 200, {
          folders,
          files: enrichedFiles,
          space_default_sync_policy: spaceDefaultSyncPolicy,
        });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async searchArchives(c: Context): Promise<Response> {
      const q = (c.req.query("q") ?? "").trim();
      if (!q) return writeError(c, 400, "query parameter 'q' is required");
      const kind = (c.req.query("kind") ?? "").trim();
      const folderPath = (c.req.query("folder") ?? "").trim();
      const origin = (c.req.query("origin") ?? "").trim();
      const mediaType = (c.req.query("media_type") ?? "").trim();
      const unlinkedOnly =
        c.req.query("unlinked_only") === "true" || c.req.query("unlinked_only") === "1";
      const updatedAfter = (c.req.query("updated_after") ?? "").trim();
      const updatedBefore = (c.req.query("updated_before") ?? "").trim();
      const rawTags = [...(c.req.queries("tags") ?? []), ...(c.req.queries("tag") ?? [])];
      const tags = [
        ...new Set(
          rawTags
            .flatMap((v) => v.split(","))
            .map((v) => v.trim())
            .filter(Boolean),
        ),
      ];
      const tagMode: "any" | "all" =
        (c.req.query("tag_mode") ?? "").trim().toLowerCase() === "all" ? "all" : "any";
      const rawMatch = (c.req.query("match") ?? "fuzzy").trim().toLowerCase() as SearchMatchMode;
      if (rawMatch !== "fuzzy" && rawMatch !== "all_terms" && rawMatch !== "phrase" && rawMatch !== "regex") {
        return writeError(c, 400, "match must be fuzzy, all_terms, phrase, or regex");
      }
      const caseSensitive =
        c.req.query("case_sensitive") === "true" || c.req.query("case_sensitive") === "1";
      const rawLimit = Number.parseInt(c.req.query("limit") ?? "20", 10);
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 20;
      const rawOffset = Number.parseInt(c.req.query("offset") ?? "0", 10);
      const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;

      if (rawMatch === "regex") {
        try {
          validateSearchRegex(q);
        } catch (error) {
          return mapArchiveError(c, error);
        }
      }

      try {
        const all = await ctx.db.searchArchiveFiles(q, {
          kind: kind || undefined,
          folder_path: folderPath || undefined,
          origin: origin || undefined,
          media_type: mediaType || undefined,
          unlinked_only: unlinkedOnly || undefined,
          updated_after: updatedAfter || undefined,
          updated_before: updatedBefore || undefined,
          tags: tags.length > 0 ? tags : undefined,
          tag_mode: tags.length > 0 ? tagMode : undefined,
          match: rawMatch,
          case_sensitive: caseSensitive,
          limit: Math.min(500, Math.max(offset + limit + 1, 100)),
        });
        const page = all.slice(offset, offset + limit);
        return writeJson(c, 200, {
          query: q,
          results: page,
          total: all.length,
          limit,
          offset,
          has_more: offset + page.length < all.length,
        });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async createArchiveFolder(c: Context): Promise<Response> {
      const req = await readJsonBody<{
        path?: string;
        display_name?: string;
        description?: string;
        sort_order?: number;
        sync_policy?: string;
        exist_ok?: boolean;
        ancestors?: Array<{
          path?: string;
          display_name?: string;
          description?: string;
          sort_order?: number;
        }>;
      }>(c);
      if (!req || !req.path) return writeError(c, 400, "path is required");
      try {
        const canonicalPath = validateCanonicalArchiveFolderPath(req.path);
        const syncPolicy =
          req.sync_policy !== undefined
            ? parseArchiveNodeSyncPolicy(String(req.sync_policy))
            : undefined;
        const policy = await resolveSpaceIngestPolicy(ctx.db);
        const isSystemFolder =
          isSystemAutoArchiveFolder(canonicalPath) || isDefaultSemanticArchiveFolder(canonicalPath);

        // Pre-index caller-provided ancestor metadata
        const ancestorMeta = new Map<string, { display_name?: string; description?: string; sort_order?: number }>();
        for (const anc of req.ancestors ?? []) {
          if (!anc?.path) continue;
          const normAnc = validateCanonicalArchiveFolderPath(anc.path);
          ancestorMeta.set(normAnc, {
            display_name: anc.display_name?.trim() || undefined,
            description: anc.description?.trim() || undefined,
            sort_order: anc.sort_order,
          });
        }

        // Resolve display_name & description: explicit > matching wiki_folder
        let resolvedDisplayName = (req.display_name ?? "").trim();
        let resolvedDescription = (req.description ?? "").trim();
        if (
          (!resolvedDisplayName || !resolvedDescription) &&
          typeof ctx.db.getFolder === "function"
        ) {
          const wikiMatch = await ctx.db.getFolder(canonicalPath).catch(() => null);
          if (wikiMatch) {
            if (!resolvedDisplayName && !isBareSlugDisplayName(wikiMatch.display_name, canonicalPath)) {
              resolvedDisplayName = wikiMatch.display_name.trim();
            }
            if (!resolvedDescription && wikiMatch.description?.trim()) {
              resolvedDescription = wikiMatch.description.trim();
            }
          }
        }

        if (policy.structurePolicyMode === "enforce" && !isSystemFolder) {
          if (isBareSlugDisplayName(resolvedDisplayName, canonicalPath)) {
            return writeError(
              c,
              400,
              `display_name is required for archive folder "${canonicalPath}" under enforce policy (do not leave empty or bare English slug)`,
            );
          }
          const parentPaths = ancestorArchiveFolderPaths(canonicalPath).slice(0, -1);
          for (const parentPath of parentPaths) {
            const existingParent =
              typeof ctx.db.getArchiveFolder === "function"
                ? await ctx.db.getArchiveFolder(parentPath).catch(() => null)
                : null;
            if (existingParent) continue;
            const provided = ancestorMeta.get(parentPath);
            const wikiParent =
              typeof ctx.db.getFolder === "function"
                ? await ctx.db.getFolder(parentPath).catch(() => null)
                : null;
            const parentDn =
              provided?.display_name ||
              (wikiParent && !isBareSlugDisplayName(wikiParent.display_name, parentPath)
                ? wikiParent.display_name.trim()
                : "");
            if (!parentDn) {
              return writeError(
                c,
                400,
                `parent archive folder "${parentPath}" does not exist under enforce policy; create it with display_name first or pass ancestors[]`,
              );
            }
            await ctx.db.createArchiveFolder({
              path: parentPath,
              display_name: parentDn,
              description: provided?.description ?? wikiParent?.description ?? "",
              sort_order: provided?.sort_order,
            });
          }
        } else if (ancestorMeta.size > 0) {
          const parentPaths = ancestorArchiveFolderPaths(canonicalPath).slice(0, -1);
          for (const parentPath of parentPaths) {
            const provided = ancestorMeta.get(parentPath);
            if (!provided) continue;
            const existingParent =
              typeof ctx.db.getArchiveFolder === "function"
                ? await ctx.db.getArchiveFolder(parentPath).catch(() => null)
                : null;
            if (!existingParent) {
              await ctx.db.createArchiveFolder({
                path: parentPath,
                display_name: provided.display_name,
                description: provided.description,
                sort_order: provided.sort_order,
              });
            } else if (
              typeof ctx.db.updateArchiveFolder === "function" &&
              ((provided.display_name && isBareSlugDisplayName(existingParent.display_name, parentPath)) ||
                (provided.description && !existingParent.description?.trim()))
            ) {
              await ctx.db.updateArchiveFolder(parentPath, {
                ...(provided.display_name && isBareSlugDisplayName(existingParent.display_name, parentPath)
                  ? { display_name: provided.display_name }
                  : {}),
                ...(provided.description && !existingParent.description?.trim()
                  ? { description: provided.description }
                  : {}),
              });
            }
          }
        }

        const folder = await ctx.db.createArchiveFolder({
          path: canonicalPath,
          display_name: resolvedDisplayName || undefined,
          description: resolvedDescription || undefined,
          sort_order: req.sort_order,
          sync_policy: syncPolicy,
        });
        await syncArchiveFolderMetaFromWiki(ctx.db, canonicalPath);
        record(ctx.db, {
          level: "info",
          category: "archive",
          action: "folder_created",
          message: `创建档案目录 ${folder.path}`,
          resourceType: "archive_folder",
          resourceId: folder.path,
          source: "api",
        });
        return writeJson(c, 201, folder);
      } catch (error) {
        if (req.exist_ok && error instanceof ArchiveConflictError) {
          const existing = await ctx.db.getArchiveFolder(req.path);
          if (existing) return writeJson(c, 200, existing);
        }
        return mapArchiveError(c, error);
      }
    },

    async updateArchiveFolder(c: Context): Promise<Response> {
      const req = await readJsonBody<{
        path?: string;
        display_name?: string;
        description?: string;
        sort_order?: number;
        sync_policy?: string;
      }>(c);
      if (!req || !req.path) return writeError(c, 400, "path is required");
      try {
        await validateArchiveFolderEnforceMutation(ctx.db, {
          action: "update",
          path: req.path,
          displayName: req.display_name,
        });
        const syncPolicy =
          req.sync_policy !== undefined
            ? parseArchiveNodeSyncPolicy(String(req.sync_policy))
            : undefined;
        const updated = await ctx.db.updateArchiveFolder(req.path, {
          display_name: req.display_name,
          description: req.description,
          sort_order: req.sort_order,
          sync_policy: syncPolicy,
        });
        if (!updated) return writeError(c, 404, "archive folder not found");
        return writeJson(c, 200, updated);
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async moveArchiveFolder(c: Context): Promise<Response> {
      const req = await readJsonBody<{ from_path?: string; to_path?: string; on_conflict?: string }>(c);
      if (!req || !req.from_path || !req.to_path) {
        return writeError(c, 400, "from_path and to_path are required");
      }
      const rawConflict = (req.on_conflict ?? "fail").trim().toLowerCase();
      if (rawConflict !== "fail" && rawConflict !== "merge") {
        return writeError(c, 400, "on_conflict must be fail or merge");
      }
      try {
        const fromNorm = normalizeArchiveFolderPath(req.from_path);
        const toCanonical = validateCanonicalArchiveFolderPath(req.to_path);
        const allFilesBefore =
          typeof ctx.db.listArchiveFiles === "function"
            ? await ctx.db.listArchiveFiles().catch(() => [])
            : [];
        const filesBefore = allFilesBefore.filter(
          (f) => f.folder_path === fromNorm || f.folder_path.startsWith(`${fromNorm}/`),
        );
        const policyBeforeById = new Map<string, Awaited<ReturnType<typeof resolveArchiveEffectiveSyncPolicyFromStore>>>();
        for (const f of filesBefore) {
          policyBeforeById.set(f.id, await resolveArchiveEffectiveSyncPolicyFromStore(ctx.db, f));
        }

        const result = await ctx.db.moveArchiveFolder(req.from_path, toCanonical, {
          onConflict: rawConflict as "fail" | "merge",
        });
        for (const beforeFile of filesBefore) {
          const afterFile = await ctx.db.getArchiveFile(beforeFile.id).catch(() => null);
          if (!afterFile || afterFile.deleted_at) continue;
          const beforeEffectivePolicy = policyBeforeById.get(beforeFile.id) ?? "manual";
          await handleArchiveMoveOrPolicyChange(ctx.db, ctx.workspace, beforeFile, afterFile, {
            beforeEffectivePolicy,
            actor: "api",
          }).catch(() => undefined);
        }
        record(ctx.db, {
          level: "info",
          category: "archive",
          action: "folder_moved",
          message: `移动档案目录 ${result.from_path} -> ${result.to_path}`,
          resourceType: "archive_folder",
          resourceId: result.to_path,
          source: "api",
        });
        return writeJson(c, 200, result);
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async deleteArchiveFolder(c: Context): Promise<Response> {
      const folderPath = (c.req.query("path") ?? "").trim();
      if (!folderPath) return writeError(c, 400, "query parameter 'path' is required");
      const rawMode = (c.req.query("mode") ?? "empty").trim();
      if (rawMode !== "empty" && rawMode !== "move_to_parent" && rawMode !== "cascade") {
        return writeError(c, 400, "mode must be empty, move_to_parent, or cascade");
      }
      const targetFolder = c.req.query("target_folder");
      try {
        const validatedTarget =
          targetFolder !== undefined && targetFolder !== ""
            ? validateCanonicalArchiveFolderPath(targetFolder, { allowEmpty: true })
            : targetFolder;
        await validateArchiveFolderEnforceMutation(ctx.db, {
          action: "delete",
          path: folderPath,
          deleteMode: rawMode as FolderDeleteMode,
          targetFolder: validatedTarget,
        });
        const result = await storage().deleteFolder(
          folderPath,
          rawMode as FolderDeleteMode,
          validatedTarget,
        );
        record(ctx.db, {
          level: "info",
          category: "archive",
          action: "folder_deleted",
          message: `删除档案目录 ${result.path}`,
          resourceType: "archive_folder",
          resourceId: result.path,
          source: "api",
        });
        return writeJson(c, 200, result);
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async uploadArchiveFiles(c: Context): Promise<Response> {
      const contentType = (c.req.header("content-type") ?? "").toLowerCase();
      if (contentType.includes("application/json")) {
        const req = await readJsonBody<{
          filename?: string;
          folder_path?: string;
          content?: string;
          content_base64?: string;
          title?: string;
          media_type?: string;
          source_ref?: string;
          tags?: string[];
          metadata?: ArchiveNodeMetadata;
          sync_policy?: string;
          sync?: string;
          overwrite?: boolean;
        }>(c);
        if (!req) return writeError(c, 400, "invalid request body");
        const filename = (req.filename ?? "").trim();
        if (!filename) return writeError(c, 400, "filename is required");
        if (req.content === undefined && req.content_base64 === undefined) {
          return writeError(c, 400, "either content or content_base64 is required");
        }
        const bytes =
          req.content_base64 !== undefined
            ? new Uint8Array(Buffer.from(req.content_base64, "base64"))
            : new Uint8Array(Buffer.from(req.content ?? "", "utf8"));
        try {
          const syncMode = parseArchiveSyncTriggerMode(req.sync);
          const tags = req.tags !== undefined ? normalizeArchiveTags(req.tags) : undefined;
          const metadata = req.metadata !== undefined ? normalizeArchiveMetadata(req.metadata) : undefined;
          const syncPolicy =
            req.sync_policy !== undefined
              ? parseArchiveNodeSyncPolicy(String(req.sync_policy))
              : undefined;
          const rawFolder = (req.folder_path ?? "").trim();
          const folderPath = rawFolder
            ? await evaluateArchiveFolderPlacement(ctx.db, rawFolder, { origin: "upload" })
            : defaultDirectUploadFolder();
          const relPath = buildArchiveRelativePath(normalizeArchiveFolderPath(folderPath), validateArchiveFilename(filename));
          const existedBefore = Boolean(req.overwrite) && Boolean(await ctx.db.getArchiveFileByRelativePath(relPath));
          const saved = await storage().storeNewFile({
            folderPath,
            filename,
            title: req.title,
            bytes,
            mediaType: req.media_type,
            origin: "upload",
            sourceRef: req.source_ref,
            tags,
            metadata,
            syncPolicy,
            overwrite: Boolean(req.overwrite),
            autoRename: false,
          });
          record(ctx.db, {
            level: "info",
            category: "archive",
            action: "file_uploaded",
            message: `上传档案文件 ${saved.relative_path}`,
            resourceType: "archive_file",
            resourceId: saved.id,
            source: "api",
          });
          const syncResult = await scheduleArchiveSync(
            ctx.db,
            ctx.workspace,
            saved,
            existedBefore ? "archive_update" : "archive_create",
            { sync: syncMode, sourceRef: req.source_ref, actor: "api" },
          );
          const latest = (await ctx.db.getArchiveFile(saved.id).catch(() => null)) ?? saved;
          return writeJson(c, 201, { file: latest, files: [latest], sync_result: syncResult });
        } catch (error) {
          return mapArchiveError(c, error);
        }
      }

      let form: FormData;
      try {
        form = await c.req.formData();
      } catch {
        return writeError(c, 400, "invalid multipart form");
      }
      const entries = [...form.getAll("files"), ...form.getAll("file")].filter(
        (entry): entry is File => typeof entry !== "string",
      );
      if (entries.length === 0) return writeError(c, 400, "no files provided");
      const relPathEntries = form.getAll("relative_paths").map((v) => String(v).trim());
      let parsedRelPaths: string[] = [];
      if (relPathEntries.length === 1 && relPathEntries[0]?.startsWith("[")) {
        try {
          const parsed = JSON.parse(relPathEntries[0]);
          if (Array.isArray(parsed)) parsedRelPaths = parsed.map((v) => String(v).trim());
        } catch {
          parsedRelPaths = relPathEntries;
        }
      } else {
        parsedRelPaths = relPathEntries;
      }

      const rawFolderPath = String(form.get("folder_path") ?? "").trim();
      const folderPath = rawFolderPath || (parsedRelPaths.some(Boolean) ? "" : defaultDirectUploadFolder());
      const rawOverwrite = String(form.get("overwrite") ?? "").trim().toLowerCase();
      const overwrite = rawOverwrite === "true" || rawOverwrite === "1";
      const rawSyncPolicy = String(form.get("sync_policy") ?? "").trim();
      const rawSync = form.get("sync");
      const rawTags = form.get("tags");
      const rawMetadata = form.get("metadata");

      let multipartSyncPolicy: ArchiveNodeSyncPolicy | undefined;
      let multipartSyncMode: ReturnType<typeof parseArchiveSyncTriggerMode> = "auto";
      let multipartTags: string[] | undefined;
      let multipartMetadata: ArchiveNodeMetadata | undefined;
      try {
        multipartSyncMode = parseArchiveSyncTriggerMode(typeof rawSync === "string" ? rawSync : undefined);
        if (rawSyncPolicy) {
          multipartSyncPolicy = parseArchiveNodeSyncPolicy(rawSyncPolicy);
        }
        if (typeof rawTags === "string" && rawTags.trim()) {
          multipartTags = normalizeArchiveTags(JSON.parse(rawTags));
        }
        if (typeof rawMetadata === "string" && rawMetadata.trim()) {
          multipartMetadata = normalizeArchiveMetadata(JSON.parse(rawMetadata));
        }
      } catch (error) {
        return writeError(
          c,
          400,
          error instanceof Error ? error.message : "invalid tags, metadata, or sync_policy",
        );
      }

      const svc = storage();
      const planned: Array<{
        item: File;
        targetFolder: string;
        filename: string;
        relPath: string;
      }> = [];
      try {
        for (let i = 0; i < entries.length; i += 1) {
          const item = entries[i]!;
          const rawRel = parsedRelPaths[i] || "";
          let targetFolder = folderPath;
          let filename = item.name.trim();
          if (rawRel) {
            const cleanRel = rawRel.replace(/\\/g, "/").replace(/^\/+/, "");
            const dir = path.posix.dirname(cleanRel);
            const base = path.posix.basename(cleanRel);
            if (base && base !== "." && base !== "..") filename = base;
            if (dir && dir !== ".") {
              targetFolder = targetFolder ? `${normalizeArchiveFolderPath(targetFolder)}/${dir}` : dir;
            }
          }
          targetFolder = targetFolder
            ? await evaluateArchiveFolderPlacement(ctx.db, targetFolder, { origin: "upload" })
            : defaultDirectUploadFolder();
          filename = validateArchiveFilename(filename);
          const relPath = buildArchiveRelativePath(targetFolder, filename);
          planned.push({ item, targetFolder, filename, relPath });
        }

        if (!overwrite) {
          const conflicts: string[] = [];
          const seenBatchPaths = new Set<string>();
          for (const p of planned) {
            if (seenBatchPaths.has(p.relPath)) {
              conflicts.push(p.relPath);
              continue;
            }
            seenBatchPaths.add(p.relPath);
            const existing = await ctx.db.getArchiveFileByRelativePath(p.relPath);
            if (existing) conflicts.push(p.relPath);
          }
          if (conflicts.length > 0) {
            return writeJson(c, 409, {
              error: `archive upload conflict on ${conflicts.length} file(s)`,
              conflicts: [...new Set(conflicts)],
            });
          }
        }

        const uploaded: ArchiveFile[] = [];
        const syncResults: Array<ScheduleArchiveSyncResult & { file_id: string }> = [];
        for (const p of planned) {
          const bytes = new Uint8Array(await p.item.arrayBuffer());
          const existedBefore = overwrite && Boolean(await ctx.db.getArchiveFileByRelativePath(p.relPath));
          const saved = await svc.storeNewFile({
            folderPath: p.targetFolder,
            filename: p.filename,
            bytes,
            mediaType: p.item.type || undefined,
            origin: "upload",
            tags: multipartTags,
            metadata: multipartMetadata,
            syncPolicy: multipartSyncPolicy,
            overwrite,
            autoRename: false,
          });
          record(ctx.db, {
            level: "info",
            category: "archive",
            action: "file_uploaded",
            message: `上传档案文件 ${saved.relative_path}`,
            resourceType: "archive_file",
            resourceId: saved.id,
            source: "api",
          });
          const sr = await scheduleArchiveSync(
            ctx.db,
            ctx.workspace,
            saved,
            existedBefore ? "archive_update" : "archive_create",
            { sync: multipartSyncMode, actor: "api" },
          );
          syncResults.push({ ...sr, file_id: saved.id });
          const latest = (await ctx.db.getArchiveFile(saved.id).catch(() => null)) ?? saved;
          uploaded.push(latest);
        }
        return writeJson(c, 201, { files: uploaded, sync_results: syncResults });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async getArchiveFile(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing archive file id");
      try {
        const file = await ctx.db.getArchiveFile(id);
        if (!file || file.deleted_at) return writeError(c, 404, "archive file not found");
        const [wikiDocuments, effectiveSyncPolicy, mirrorLinks] = await Promise.all([
          typeof ctx.db.listArchiveFileDocuments === "function"
            ? ctx.db.listArchiveFileDocuments(file.id)
            : Promise.resolve([]),
          resolveArchiveEffectiveSyncPolicyFromStore(ctx.db, file),
          typeof ctx.db.listMirrorLinksByTarget === "function"
            ? ctx.db.listMirrorLinksByTarget("archive_file", file.id).catch(() => [])
            : Promise.resolve([]),
        ]);
        return writeJson(c, 200, {
          ...file,
          effective_sync_policy: effectiveSyncPolicy,
          wiki_documents: wikiDocuments,
          mirror_links: mirrorLinks,
        });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async getArchiveFileRaw(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing archive file id");
      try {
        const file = await ctx.db.getArchiveFile(id);
        if (!file || file.deleted_at) return writeError(c, 404, "archive file not found");
        return await serveArchiveRaw(c, file);
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async getArchiveFileByPath(c: Context): Promise<Response> {
      const rawPath = (c.req.query("path") ?? "").trim().replace(/^\/+/, "");
      if (!rawPath) return writeError(c, 400, "query parameter 'path' is required");
      try {
        const file = await ctx.db.getArchiveFileByRelativePath(rawPath);
        if (!file) return writeError(c, 404, "archive file not found");
        const [wikiDocuments, effectiveSyncPolicy, mirrorLinks] = await Promise.all([
          typeof ctx.db.listArchiveFileDocuments === "function"
            ? ctx.db.listArchiveFileDocuments(file.id)
            : Promise.resolve([]),
          resolveArchiveEffectiveSyncPolicyFromStore(ctx.db, file),
          typeof ctx.db.listMirrorLinksByTarget === "function"
            ? ctx.db.listMirrorLinksByTarget("archive_file", file.id).catch(() => [])
            : Promise.resolve([]),
        ]);
        return writeJson(c, 200, {
          ...file,
          effective_sync_policy: effectiveSyncPolicy,
          wiki_documents: wikiDocuments,
          mirror_links: mirrorLinks,
        });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async getArchiveFileRawByPath(c: Context): Promise<Response> {
      const rawPath = (c.req.query("path") ?? "").trim().replace(/^\/+/, "");
      if (!rawPath) return writeError(c, 400, "query parameter 'path' is required");
      try {
        const file = await ctx.db.getArchiveFileByRelativePath(rawPath);
        if (!file) return writeError(c, 404, "archive file not found");
        return await serveArchiveRaw(c, file);
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async ingestArchiveFile(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing archive file id");
      const req = (await readJsonBody<{ source_ref?: string }>(c)) ?? {};
      try {
        const file = await ctx.db.getArchiveFile(id);
        if (!file || file.deleted_at) return writeError(c, 404, "archive file not found");
        const ext = path.extname(file.filename).toLowerCase();
        if (!SUPPORTED_INGEST_EXTENSIONS.has(ext)) {
          return writeError(c, 400, `unsupported file extension for ingest: ${ext || "(none)"}`);
        }
        const linkedDocs =
          typeof ctx.db.listArchiveFileDocuments === "function"
            ? await ctx.db.listArchiveFileDocuments(file.id).catch(() => [])
            : [];
        const isUpdate = Boolean(file.ingested_sha256) || linkedDocs.length > 0;
        const job: IngestJob = {
          id: "",
          parent_job_id: "",
          input_type: isUpdate ? "archive_update" : "upload",
          source_path: file.relative_path,
          source_ref: (req.source_ref ?? "").trim() || `archive:${file.relative_path}`,
          archive_file_id: file.id,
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
        await ctx.db.createIngestJob(job);
        if (typeof ctx.db.updateArchiveFileSyncState === "function") {
          await ctx.db
            .updateArchiveFileSyncState(file.id, { sync_status: "pending", ingest_job_id: job.id })
            .catch(() => undefined);
        }
        await recordRulesSnapshot(ctx.db, job.id, ctx.workspace);
        logIngestJob(ctx.db, job, "queued", "api");
        const latestFile = (await ctx.db.getArchiveFile(file.id).catch(() => null)) ?? {
          ...file,
          sync_status: "pending" as const,
          ingest_job_id: job.id,
        };
        return writeJson(c, 201, { job, archive_file: latestFile });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async linkDocumentArchiveSource(c: Context): Promise<Response> {
      const docId = getID(c);
      if (!docId) return writeError(c, 400, "missing document id");
      const req = await readJsonBody<{
        archive_file_id?: string;
        path?: string;
        relation?: string;
      }>(c);
      if (!req || (!req.archive_file_id && !req.path)) {
        return writeError(c, 400, "archive_file_id or path is required");
      }
      try {
        const doc = await ctx.db.getDocument(docId);
        if (!doc) return writeError(c, 404, "document not found");
        const file = await resolveArchiveByIdOrPath(req.archive_file_id, req.path);
        if (!file) return writeError(c, 404, "archive file not found");
        const relation = (req.relation ?? "").trim() || "manual_link";
        await ctx.db.linkDocumentArchiveSource(doc.id, file.id, "", relation);
        const archiveSources =
          typeof ctx.db.listDocumentArchiveSources === "function"
            ? await ctx.db.listDocumentArchiveSources(doc.id)
            : [];
        return writeJson(c, 201, {
          document_id: doc.id,
          archive_file_id: file.id,
          relation,
          archive_sources: archiveSources,
        });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async unlinkDocumentArchiveSource(c: Context): Promise<Response> {
      const docId = getID(c);
      const archiveId = c.req.param("archiveId") ?? "";
      if (!docId || !archiveId) return writeError(c, 400, "missing document or archive id");
      try {
        const doc = await ctx.db.getDocument(docId);
        if (!doc) return writeError(c, 404, "document not found");
        const unlinked = await ctx.db.unlinkDocumentArchiveSource(doc.id, archiveId);
        if (!unlinked) return writeError(c, 404, "archive source link not found");
        return writeJson(c, 200, {
          unlinked: true,
          document_id: doc.id,
          archive_file_id: archiveId,
        });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async updateArchiveFileLocation(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing archive file id");
      const req = await readJsonBody<{
        folder_path?: string;
        filename?: string;
        title?: string;
        source_ref?: string;
        tags?: string[];
        metadata?: ArchiveNodeMetadata;
        sync_policy?: string;
        expected_sha256?: string;
      }>(c);
      if (
        !req ||
        (req.folder_path === undefined &&
          req.filename === undefined &&
          req.title === undefined &&
          req.source_ref === undefined &&
          req.tags === undefined &&
          req.metadata === undefined &&
          req.sync_policy === undefined)
      ) {
        return writeError(
          c,
          400,
          "folder_path, filename, title, source_ref, tags, metadata, or sync_policy is required",
        );
      }
      try {
        const existing = await ctx.db.getArchiveFile(id);
        if (!existing || existing.deleted_at) return writeError(c, 404, "archive file not found");
        const conflict = checkArchiveConcurrency(c, existing, req.expected_sha256);
        if (conflict) return conflict;
        const beforeEffectivePolicy = await resolveArchiveEffectiveSyncPolicyFromStore(ctx.db, existing);

        const tags = req.tags !== undefined ? normalizeArchiveTags(req.tags) : undefined;
        const metadata = req.metadata !== undefined ? normalizeArchiveMetadata(req.metadata) : undefined;
        const syncPolicy: ArchiveNodeSyncPolicy | undefined =
          req.sync_policy !== undefined
            ? parseArchiveNodeSyncPolicy(String(req.sync_policy))
            : undefined;

        let updated = existing;
        if (req.folder_path !== undefined || req.filename !== undefined) {
          const nextFolder =
            req.folder_path !== undefined
              ? await evaluateArchiveFolderPlacement(ctx.db, req.folder_path, {
                  origin: "move",
                  allowEmpty: true,
                })
              : existing.folder_path;
          const nextFilename = req.filename !== undefined ? req.filename : existing.filename;
          updated = await ctx.db.updateArchiveFileLocation(id, nextFolder, nextFilename);
        }
        if (
          req.title !== undefined ||
          req.source_ref !== undefined ||
          tags !== undefined ||
          metadata !== undefined ||
          syncPolicy !== undefined
        ) {
          if (typeof ctx.db.updateArchiveFileMeta === "function") {
            const metaUpdated = await ctx.db.updateArchiveFileMeta(id, {
              title: req.title,
              source_ref: req.source_ref,
              tags,
              metadata,
              sync_policy: syncPolicy,
            });
            if (metaUpdated) updated = metaUpdated;
          } else if (req.title !== undefined && typeof ctx.db.updateArchiveFileTitle === "function") {
            const titleUpdated = await ctx.db.updateArchiveFileTitle(id, req.title);
            if (titleUpdated) updated = titleUpdated;
          }
        }
        const moveRes = await handleArchiveMoveOrPolicyChange(ctx.db, ctx.workspace, existing, updated, {
          beforeEffectivePolicy,
          actor: "api",
        });
        const latest = (await ctx.db.getArchiveFile(updated.id).catch(() => null)) ?? updated;
        return writeJson(c, 200, {
          ...latest,
          ...(moveRes.refreshed_documents.length > 0 ? { refreshed_documents: moveRes.refreshed_documents } : {}),
          ...(moveRes.sync_result ? { sync_result: moveRes.sync_result } : {}),
        });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async updateArchiveFileContent(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing archive file id");
      const req = await readJsonBody<{ content?: string; expected_sha256?: string; sync?: string }>(c);
      if (!req || typeof req.content !== "string") {
        return writeError(c, 400, "content is required");
      }
      try {
        const syncMode = parseArchiveSyncTriggerMode(req.sync);
        const existing = await ctx.db.getArchiveFile(id);
        if (!existing || existing.deleted_at) return writeError(c, 404, "archive file not found");
        const conflict = checkArchiveConcurrency(c, existing, req.expected_sha256);
        if (conflict) return conflict;
        const bytes = Buffer.from(req.content, "utf8");
        const result = await storage().replaceFileBytes(existing, bytes);
        const contentChanged = result.file.sha256 !== existing.sha256;
        const syncResult =
          contentChanged || syncMode === "now"
            ? await scheduleArchiveSync(ctx.db, ctx.workspace, result.file, "archive_update", {
                sync: syncMode,
                actor: "api",
              })
            : undefined;
        const latest = (await ctx.db.getArchiveFile(result.file.id).catch(() => null)) ?? result.file;
        return writeJson(c, 200, {
          file: latest,
          promoted: result.promoted,
          previous_backend: result.previousBackend,
          ...(syncResult ? { sync_result: syncResult } : {}),
        });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async patchArchiveFileContent(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing archive file id");
      const req = await readJsonBody<{
        edits?: TextEdit[];
        expected_sha256?: string;
        dry_run?: boolean;
        sync?: string;
      }>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      try {
        const syncMode = parseArchiveSyncTriggerMode(req.sync);
        const existing = await ctx.db.getArchiveFile(id);
        if (!existing || existing.deleted_at) return writeError(c, 404, "archive file not found");
        if (!isTextEditableKind(existing.kind)) {
          return writeError(c, 400, `archive file kind "${existing.kind}" is not text-patchable`);
        }
        const conflict = checkArchiveConcurrency(c, existing, req.expected_sha256);
        if (conflict) return conflict;

        const rawBytes = await storage().readFullBytes(existing);
        const text = new TextDecoder("utf-8", { fatal: false }).decode(rawBytes);
        const patched = applyTextEdits(text, req.edits ?? []);
        if (req.dry_run) {
          return writeJson(c, 200, {
            dry_run: true,
            file_id: existing.id,
            relative_path: existing.relative_path,
            applied_edits: patched.applied_edits,
            changed: patched.changed,
            line_delta: patched.line_delta,
            current_sha256: existing.sha256,
            preview_content: patched.content,
          });
        }
        const bytes = Buffer.from(patched.content, "utf8");
        const result = await storage().replaceFileBytes(existing, bytes);
        const syncResult =
          patched.changed || syncMode === "now"
            ? await scheduleArchiveSync(ctx.db, ctx.workspace, result.file, "archive_update", {
                sync: syncMode,
                actor: "api",
              })
            : undefined;
        const latest = (await ctx.db.getArchiveFile(result.file.id).catch(() => null)) ?? result.file;
        return writeJson(c, 200, {
          file: latest,
          promoted: result.promoted,
          previous_backend: result.previousBackend,
          applied_edits: patched.applied_edits,
          changed: patched.changed,
          line_delta: patched.line_delta,
          ...(syncResult ? { sync_result: syncResult } : {}),
        });
      } catch (error) {
        if (error instanceof TextPatchError) {
          return writeJson(c, error.status, {
            error: error.message,
            code: error.code,
            ...(error.details ? { details: error.details } : {}),
          });
        }
        return mapArchiveError(c, error);
      }
    },

    async deleteArchiveFile(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing archive file id");
      try {
        const syncMode = parseArchiveSyncTriggerMode(c.req.query("sync"));
        const existing = await ctx.db.getArchiveFile(id);
        if (!existing || existing.deleted_at) return writeError(c, 404, "archive file not found");
        const delRes = await scheduleArchiveDelete(ctx.db, storage(), ctx.workspace, existing, {
          sync: syncMode,
          actor: "api",
        });
        record(ctx.db, {
          level: "info",
          category: "archive",
          action: "file_deleted",
          message: `删除档案文件 ${existing.relative_path} (${delRes.mode})`,
          resourceType: "archive_file",
          resourceId: existing.id,
          source: "api",
        });
        return writeJson(c, 200, {
          deleted: true,
          id: existing.id,
          mode: delRes.mode,
          linked_documents: delRes.linked_documents,
          ...(delRes.job_id ? { job_id: delRes.job_id } : {}),
          ...(delRes.mirror_review_required ? { mirror_review_required: true } : {}),
          ...(delRes.linked_mirror_items?.length ? { linked_mirror_items: delRes.linked_mirror_items } : {}),
        });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async batchGetArchiveFiles(c: Context): Promise<Response> {
      const req = await readJsonBody<{
        ids?: string[];
        paths?: string[];
        include_text?: boolean;
      }>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      const ids = Array.isArray(req.ids) ? req.ids.map((s) => String(s).trim()).filter(Boolean) : [];
      const paths = Array.isArray(req.paths) ? req.paths.map((s) => String(s).trim()).filter(Boolean) : [];
      if (ids.length === 0 && paths.length === 0) {
        return writeError(c, 400, "ids or paths is required");
      }
      if (ids.length + paths.length > MAX_ARCHIVE_BATCH) {
        return writeError(c, 400, `batch-get total items exceeds maximum ${MAX_ARCHIVE_BATCH}`);
      }
      const includeText = req.include_text === true;
      try {
        const seenIds = new Set<string>();
        const orderedFiles: ArchiveFile[] = [];
        const notFound: string[] = [];

        const cleanPaths = paths.map((p) => p.replace(/^\/+/, ""));
        const [byIdRows, byPathRows] = await Promise.all([
          ids.length === 0
            ? Promise.resolve<ArchiveFile[]>([])
            : typeof ctx.db.getArchiveFilesByIds === "function"
              ? ctx.db.getArchiveFilesByIds(ids)
              : Promise.all(ids.map((id) => ctx.db.getArchiveFile(id))).then((arr) =>
                  arr.filter((f): f is ArchiveFile => f !== null),
                ),
          cleanPaths.length === 0
            ? Promise.resolve<ArchiveFile[]>([])
            : typeof ctx.db.getArchiveFilesByRelativePaths === "function"
              ? ctx.db.getArchiveFilesByRelativePaths(cleanPaths)
              : Promise.all(cleanPaths.map((p) => ctx.db.getArchiveFileByRelativePath(p))).then((arr) =>
                  arr.filter((f): f is ArchiveFile => f !== null),
                ),
        ]);

        const byId = new Map(byIdRows.map((f) => [f.id, f]));
        const byPath = new Map(byPathRows.map((f) => [f.relative_path, f]));

        for (const id of ids) {
          const f = byId.get(id);
          if (!f) notFound.push(id);
          else if (!seenIds.has(f.id)) {
            seenIds.add(f.id);
            orderedFiles.push(f);
          }
        }
        for (let i = 0; i < paths.length; i += 1) {
          const rawPath = paths[i]!;
          const clean = cleanPaths[i]!;
          const f = byPath.get(clean);
          if (!f) notFound.push(rawPath);
          else if (!seenIds.has(f.id)) {
            seenIds.add(f.id);
            orderedFiles.push(f);
          }
        }

        const archiveStorage = storage();
        const files: Array<Record<string, unknown>> = await Promise.all(
          orderedFiles.map(async (file) => {
            if (includeText && isTextEditableKind(file.kind) && file.size <= MAX_BATCH_TEXT_BYTES) {
              const bytes = await archiveStorage.readFullBytes(file);
              return { ...file, text: new TextDecoder("utf-8", { fatal: false }).decode(bytes) };
            }
            return { ...file };
          }),
        );
        return writeJson(c, 200, { files, not_found: notFound });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async bulkMoveArchiveFiles(c: Context): Promise<Response> {
      const req = await readJsonBody<{
        items?: Array<{ id?: string; path?: string; folder_path?: string; filename?: string }>;
        dry_run?: boolean;
      }>(c);
      if (!req || !Array.isArray(req.items) || req.items.length === 0) {
        return writeError(c, 400, "items array is required");
      }
      if (req.items.length > MAX_ARCHIVE_BATCH) {
        return writeError(c, 400, `items count exceeds maximum ${MAX_ARCHIVE_BATCH}`);
      }
      try {
        const resolved: Array<{
          file: ArchiveFile;
          nextFolder: string;
          nextFilename: string;
          nextRel: string;
        }> = [];
        const movingIds = new Set<string>();
        const targetPaths = new Set<string>();
        const conflicts: string[] = [];

        for (let i = 0; i < req.items.length; i += 1) {
          const item = req.items[i]!;
          const file = await resolveArchiveByIdOrPath(item.id, item.path);
          if (!file) {
            return writeError(c, 404, `archive file not found at item[${i}]`);
          }
          if (item.folder_path === undefined && item.filename === undefined) {
            return writeError(c, 400, `item[${i}] requires folder_path or filename`);
          }
          const nextFolder =
            item.folder_path !== undefined
              ? await evaluateArchiveFolderPlacement(ctx.db, item.folder_path, {
                  origin: "move",
                  allowEmpty: true,
                })
              : file.folder_path;
          const nextFilename =
            item.filename !== undefined ? validateArchiveFilename(item.filename) : file.filename;
          const nextRel = buildArchiveRelativePath(nextFolder, nextFilename);
          if (targetPaths.has(nextRel)) {
            conflicts.push(nextRel);
          }
          targetPaths.add(nextRel);
          movingIds.add(file.id);
          resolved.push({ file, nextFolder, nextFilename, nextRel });
        }

        for (const r of resolved) {
          if (r.nextRel === r.file.relative_path) continue;
          const existing = await ctx.db.getArchiveFileByRelativePath(r.nextRel);
          if (existing && !movingIds.has(existing.id)) {
            conflicts.push(r.nextRel);
          }
        }
        if (conflicts.length > 0) {
          return writeJson(c, 409, {
            error: `bulk move conflict on ${conflicts.length} path(s)`,
            conflicts: [...new Set(conflicts)],
          });
        }

        if (req.dry_run) {
          return writeJson(c, 200, {
            dry_run: true,
            ok: true,
            count: resolved.length,
            moves: resolved.map((r) => ({
              id: r.file.id,
              from: r.file.relative_path,
              to: r.nextRel,
            })),
          });
        }

        const updatedFiles: ArchiveFile[] = [];
        for (const r of resolved) {
          const beforeEffectivePolicy = await resolveArchiveEffectiveSyncPolicyFromStore(ctx.db, r.file);
          const updated = await ctx.db.updateArchiveFileLocation(r.file.id, r.nextFolder, r.nextFilename);
          await handleArchiveMoveOrPolicyChange(ctx.db, ctx.workspace, r.file, updated, {
            beforeEffectivePolicy,
            actor: "api",
          }).catch(() => undefined);
          const latest = (await ctx.db.getArchiveFile(updated.id).catch(() => null)) ?? updated;
          updatedFiles.push(latest);
        }
        return writeJson(c, 200, { ok: true, moved: updatedFiles.length, files: updatedFiles });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async bulkDeleteArchiveFiles(c: Context): Promise<Response> {
      const req = await readJsonBody<{ ids?: string[]; paths?: string[]; sync?: string }>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      const ids = Array.isArray(req.ids) ? req.ids.map((s) => String(s).trim()).filter(Boolean) : [];
      const paths = Array.isArray(req.paths) ? req.paths.map((s) => String(s).trim()).filter(Boolean) : [];
      if (ids.length === 0 && paths.length === 0) {
        return writeError(c, 400, "ids or paths is required");
      }
      if (ids.length + paths.length > MAX_ARCHIVE_BATCH) {
        return writeError(c, 400, `bulk-delete total items exceeds maximum ${MAX_ARCHIVE_BATCH}`);
      }
      try {
        const syncMode = parseArchiveSyncTriggerMode(req.sync);
        const svc = storage();
        const deletedIds: string[] = [];
        const notFound: string[] = [];
        const seen = new Set<string>();

        for (const id of ids) {
          if (seen.has(id)) continue;
          const found = await ctx.db.getArchiveFile(id);
          if (!found || found.deleted_at) {
            notFound.push(id);
            continue;
          }
          await scheduleArchiveDelete(ctx.db, svc, ctx.workspace, found, { sync: syncMode, actor: "api" });
          seen.add(found.id);
          deletedIds.push(found.id);
        }
        for (const rawPath of paths) {
          const found = await ctx.db.getArchiveFileByRelativePath(rawPath.replace(/^\/+/, ""));
          if (!found || found.deleted_at) {
            notFound.push(rawPath);
            continue;
          }
          if (seen.has(found.id)) continue;
          await scheduleArchiveDelete(ctx.db, svc, ctx.workspace, found, { sync: syncMode, actor: "api" });
          seen.add(found.id);
          deletedIds.push(found.id);
        }
        return writeJson(c, 200, { deleted: deletedIds.length, deleted_ids: deletedIds, not_found: notFound });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async bulkIngestArchiveFiles(c: Context): Promise<Response> {
      const req = await readJsonBody<{
        ids?: string[];
        paths?: string[];
        source_ref_prefix?: string;
      }>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      const ids = Array.isArray(req.ids) ? req.ids.map((s) => String(s).trim()).filter(Boolean) : [];
      const paths = Array.isArray(req.paths) ? req.paths.map((s) => String(s).trim()).filter(Boolean) : [];
      if (ids.length === 0 && paths.length === 0) {
        return writeError(c, 400, "ids or paths is required");
      }
      if (ids.length + paths.length > MAX_ARCHIVE_BULK_INGEST) {
        return writeError(c, 400, `bulk-ingest total items exceeds maximum ${MAX_ARCHIVE_BULK_INGEST}`);
      }
      const prefix = (req.source_ref_prefix ?? "").trim();
      try {
        const jobs: IngestJob[] = [];
        const skipped: Array<{ target: string; reason: string }> = [];
        const seen = new Set<string>();

        const enqueueFile = async (file: ArchiveFile) => {
          if (seen.has(file.id)) return;
          seen.add(file.id);
          const ext = path.extname(file.filename).toLowerCase();
          if (!SUPPORTED_INGEST_EXTENSIONS.has(ext)) {
            skipped.push({ target: file.relative_path, reason: `unsupported extension: ${ext || "(none)"}` });
            return;
          }
          const linkedDocs =
            typeof ctx.db.listArchiveFileDocuments === "function"
              ? await ctx.db.listArchiveFileDocuments(file.id).catch(() => [])
              : [];
          const isUpdate = Boolean(file.ingested_sha256) || linkedDocs.length > 0;
          const job: IngestJob = {
            id: "",
            parent_job_id: "",
            input_type: isUpdate ? "archive_update" : "upload",
            source_path: file.relative_path,
            source_ref: prefix ? `${prefix}:${file.relative_path}` : `archive:${file.relative_path}`,
            archive_file_id: file.id,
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
          await ctx.db.createIngestJob(job);
          if (typeof ctx.db.updateArchiveFileSyncState === "function") {
            await ctx.db
              .updateArchiveFileSyncState(file.id, { sync_status: "pending", ingest_job_id: job.id })
              .catch(() => undefined);
          }
          await recordRulesSnapshot(ctx.db, job.id, ctx.workspace);
          logIngestJob(ctx.db, job, "queued", "api");
          jobs.push(job);
        };

        for (const id of ids) {
          const f = await ctx.db.getArchiveFile(id);
          if (!f) skipped.push({ target: id, reason: "not_found" });
          else await enqueueFile(f);
        }
        for (const rawPath of paths) {
          const f = await ctx.db.getArchiveFileByRelativePath(rawPath.replace(/^\/+/, ""));
          if (!f) skipped.push({ target: rawPath, reason: "not_found" });
          else await enqueueFile(f);
        }
        return writeJson(c, 201, { queued: jobs.length, jobs, skipped });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async bulkLinkArchiveFiles(c: Context): Promise<Response> {
      const req = await readJsonBody<{
        action?: "link" | "unlink";
        items?: Array<{ document_id: string; archive_file_id?: string; path?: string; relation?: string }>;
      }>(c);
      if (!req || !Array.isArray(req.items) || req.items.length === 0) {
        return writeError(c, 400, "items array is required");
      }
      if (req.items.length > MAX_ARCHIVE_BATCH) {
        return writeError(c, 400, `items count exceeds maximum ${MAX_ARCHIVE_BATCH}`);
      }
      const action = req.action ?? "link";
      if (action !== "link" && action !== "unlink") {
        return writeError(c, 400, "action must be link or unlink");
      }
      try {
        const results: Array<{ document_id: string; archive_file_id: string; status: string }> = [];
        const errors: Array<{ index: number; error: string }> = [];

        for (let i = 0; i < req.items.length; i += 1) {
          const item = req.items[i]!;
          const docId = (item.document_id ?? "").trim();
          if (!docId) {
            errors.push({ index: i, error: "document_id is required" });
            continue;
          }
          const doc = await ctx.db.getDocument(docId);
          if (!doc) {
            errors.push({ index: i, error: `document not found: ${docId}` });
            continue;
          }
          const file = await resolveArchiveByIdOrPath(item.archive_file_id, item.path);
          if (!file) {
            errors.push({ index: i, error: `archive file not found: ${item.archive_file_id || item.path || ""}` });
            continue;
          }
          if (action === "link") {
            const relation = (item.relation ?? "").trim() || "manual_link";
            await ctx.db.linkDocumentArchiveSource(doc.id, file.id, "", relation);
            results.push({ document_id: doc.id, archive_file_id: file.id, status: "linked" });
          } else {
            const ok = await ctx.db.unlinkDocumentArchiveSource(doc.id, file.id);
            results.push({
              document_id: doc.id,
              archive_file_id: file.id,
              status: ok ? "unlinked" : "not_linked",
            });
          }
        }
        return writeJson(c, 200, {
          ok: errors.length === 0,
          action,
          processed: results.length,
          results,
          errors,
        });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },

    async reconcileArchivesPlan(c: Context): Promise<Response> {
      const req =
        (await readJsonBody<{
          dry_run?: boolean;
          source_prefixes?: string[];
        }>(c)) ?? {};
      const dryRun = req.dry_run !== false;
      const rawPrefixes = Array.isArray(req.source_prefixes)
        ? req.source_prefixes.map((s) => normalizeArchiveFolderPath(String(s))).filter((s) => s !== undefined)
        : [];
      const hasExplicitPrefixes = Array.isArray(req.source_prefixes) && req.source_prefixes.length > 0;

      const LEGACY_ARCHIVE_BUCKETS = new Set([
        "inbox",
        "uploads",
        "imports",
        "ingest",
        "ingest-uploads",
        "ingest-text",
        "experience",
        "knowledge",
        "sources",
        "misc",
        "unclassified",
        ...LEGACY_TYPE_ROOTS,
      ]);

      const isSymmetricDomainFolder = (folder: string): boolean => {
        if (!folder) return false;
        const norm = normalizeArchiveFolderPath(folder);
        if (!norm || !isCanonicalArchiveFolderPath(norm)) return false;
        const parts = norm.split("/").filter(Boolean);
        if (parts.length < 2 || parts.length > 4) return false;
        const top = parts[0]!.toLowerCase();
        if (LEGACY_ARCHIVE_BUCKETS.has(top) || WIKI_HIDDEN_SUBDIRS.has(top)) return false;
        return true;
      };

      try {
        const allFiles = await ctx.db.listArchiveFiles();
        const existingPathSet = new Set(allFiles.map((f) => f.relative_path));
        const items: Array<{
          file_id: string;
          from_path: string;
          from_folder: string;
          to_folder: string;
          to_path: string;
          reason: string;
          linked_wiki_paths: string[];
        }> = [];
        const skipped: Array<{ file_id: string; from_path: string; reason: string }> = [];
        const conflicts: Array<{ file_id: string; from_path: string; to_path: string; reason: string }> = [];
        const plannedTargets = new Set<string>();
        const fileById = new Map(allFiles.map((f) => [f.id, f]));

        let totalScanned = 0;
        for (const file of allFiles) {
          if (file.deleted_at) continue;
          const fp = normalizeArchiveFolderPath(file.folder_path);
          const topSeg = fp.split("/")[0]?.toLowerCase() ?? "";

          if (hasExplicitPrefixes) {
            const matched = rawPrefixes.some((p) =>
              p === "" ? fp === "" : fp === p || fp.startsWith(`${p}/`),
            );
            if (!matched) continue;
          } else {
            if (topSeg === "blueprint") continue;
            const isLegacyOrBucket =
              fp === "" ||
              LEGACY_ARCHIVE_BUCKETS.has(topSeg) ||
              isSystemAutoArchiveFolder(fp) ||
              !isCanonicalArchiveFolderPath(fp) ||
              fp.split("/").filter(Boolean).length < 2;
            const isUntracked = (file.sync_status ?? "untracked") === "untracked";
            if (!isLegacyOrBucket && !isUntracked) continue;
          }

          totalScanned += 1;
          const linkedDocs =
            typeof ctx.db.listArchiveFileDocuments === "function"
              ? await ctx.db.listArchiveFileDocuments(file.id).catch(() => [])
              : [];

          const folderCounts = new Map<string, number>();
          for (const doc of linkedDocs) {
            const docFolder = folderPathFromWikiRelPath(doc.relative_path);
            if (docFolder && isSymmetricDomainFolder(docFolder)) {
              folderCounts.set(docFolder, (folderCounts.get(docFolder) ?? 0) + 1);
            }
          }

          let targetFolder = "";
          let reason = "";
          if (folderCounts.size > 0) {
            const ranked = [...folderCounts.entries()].sort((a, b) =>
              b[1] !== a[1] ? b[1] - a[1] : a[0].length !== b[0].length ? a[0].length - b[0].length : a[0].localeCompare(b[0]),
            );
            targetFolder = ranked[0]![0];
            reason =
              fp === "" || LEGACY_ARCHIVE_BUCKETS.has(topSeg) || isSystemAutoArchiveFolder(fp)
                ? "legacy_bucket_to_linked_wiki_domain"
                : (file.sync_status ?? "untracked") === "untracked"
                  ? "untracked_to_linked_wiki_domain"
                  : "non_symmetric_to_linked_wiki_domain";
          } else {
            const hint =
              typeof file.metadata?.wiki_folder_hint === "string"
                ? normalizeArchiveFolderPath(file.metadata.wiki_folder_hint.replace(/^wiki\//, ""))
                : "";
            if (hint && isSymmetricDomainFolder(hint)) {
              targetFolder = hint;
              reason = "metadata_wiki_folder_hint";
            }
          }

          if (!targetFolder) {
            skipped.push({
              file_id: file.id,
              from_path: file.relative_path,
              reason: linkedDocs.length > 0 ? "linked_wiki_not_in_symmetric_domain" : "no_linked_wiki_domain",
            });
            continue;
          }

          if (targetFolder === fp) {
            skipped.push({
              file_id: file.id,
              from_path: file.relative_path,
              reason: "already_symmetric",
            });
            continue;
          }

          const toPath = buildArchiveRelativePath(targetFolder, file.filename);
          if ((existingPathSet.has(toPath) && toPath !== file.relative_path) || plannedTargets.has(toPath)) {
            conflicts.push({
              file_id: file.id,
              from_path: file.relative_path,
              to_path: toPath,
              reason: "target_path_conflict",
            });
            continue;
          }

          plannedTargets.add(toPath);
          items.push({
            file_id: file.id,
            from_path: file.relative_path,
            from_folder: fp,
            to_folder: targetFolder,
            to_path: toPath,
            reason,
            linked_wiki_paths: linkedDocs.map((d) => d.relative_path),
          });
        }

        if (dryRun) {
          return writeJson(c, 200, {
            dry_run: true,
            total_scanned: totalScanned,
            planned_count: items.length,
            moved_count: 0,
            items,
            skipped,
            conflicts,
          });
        }

        const refreshedDocuments = new Set<string>();
        let movedCount = 0;
        for (const plan of items) {
          const beforeFile = fileById.get(plan.file_id);
          if (!beforeFile) continue;
          await syncArchiveFolderMetaFromWiki(ctx.db, plan.to_folder);
          if (typeof ctx.db.createArchiveFolder === "function") {
            for (const anc of ancestorArchiveFolderPaths(plan.to_folder)) {
              const existingFolder =
                typeof ctx.db.getArchiveFolder === "function"
                  ? await ctx.db.getArchiveFolder(anc).catch(() => null)
                  : null;
              if (!existingFolder) {
                await ctx.db.createArchiveFolder({ path: anc }).catch(() => undefined);
              }
            }
          }
          const beforeEffectivePolicy = await resolveArchiveEffectiveSyncPolicyFromStore(ctx.db, beforeFile);
          const updated = await ctx.db.updateArchiveFileLocation(
            beforeFile.id,
            plan.to_folder,
            beforeFile.filename,
          );
          const moveRes = await handleArchiveMoveOrPolicyChange(
            ctx.db,
            ctx.workspace,
            beforeFile,
            updated,
            { beforeEffectivePolicy, actor: "api" },
          ).catch(() => ({ refreshed_documents: [] as string[] }));
          for (const p of moveRes.refreshed_documents) refreshedDocuments.add(p);
          movedCount += 1;
        }

        if (movedCount > 0) {
          record(ctx.db, {
            level: "info",
            category: "archive",
            action: "archives_reconciled",
            message: `对称整理迁移 ${movedCount} 个档案文件`,
            resourceType: "archive_folder",
            resourceId: "reconcile-plan",
            source: "api",
          });
        }

        return writeJson(c, 200, {
          dry_run: false,
          total_scanned: totalScanned,
          planned_count: items.length,
          moved_count: movedCount,
          items,
          skipped,
          conflicts,
          refreshed_documents: [...refreshedDocuments],
        });
      } catch (error) {
        return mapArchiveError(c, error);
      }
    },
  };
}
