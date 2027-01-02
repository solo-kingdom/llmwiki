import type { Context } from "hono";
import { logDocument, record } from "../activity/index.js";
import {
  isOverviewPseudoPath,
  queryFolderOverview,
  queryRootOverview,
} from "../engine/folder_overview.js";
import {
  assertCanonicalWikiFolderPath,
  resolveEffectiveDocLanguage,
  resolveSpaceIngestPolicy,
  validateWikiFolderEnforceMutation,
} from "../engine/placement_policy.js";
import { ancestorFolderPaths } from "../engine/wiki_org.js";
import { rebuildReferences } from "../ingest/dbapply.js";
import {
  FolderConflictError,
  FolderNotFoundError,
  FolderValidationError,
} from "../store/postgres/folders.js";
import type { ArchiveFilter, FolderDeleteMode } from "../store/types.js";
import { invalidateReferencesIndexCache, readJsonBody, writeError, writeJson, type ApiContext } from "./context.js";

function mapFolderError(c: Context, error: unknown): Response {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof FolderValidationError) return writeError(c, 400, message);
  if (error instanceof FolderNotFoundError) return writeError(c, 404, message);
  if (error instanceof FolderConflictError) {
    return writeJson(c, 409, {
      error: message,
      ...(error.conflicts?.length ? { conflicts: error.conflicts } : {}),
    });
  }
  return writeError(c, 500, message);
}

export function foldersApi(ctx: ApiContext) {
  return {
    async getTree(c: Context): Promise<Response> {
      const excludeHidden = c.req.query("exclude_hidden") !== "false";
      const pageTypes = c.req.queries("types") ?? c.req.queries("type") ?? [];
      const experienceKinds = c.req.queries("kinds") ?? c.req.queries("kind") ?? [];
      const statuses = c.req.queries("statuses") ?? c.req.queries("status") ?? [];
      const confidences = c.req.queries("confidences") ?? c.req.queries("confidence") ?? [];
      const rawFolder = (c.req.query("folder") ?? "").trim();
      const cleanFolder = rawFolder.replace(/^\/+|\/+$/g, "").replace(/^wiki\//, "");
      const compactRaw = (c.req.query("compact") ?? "").trim().toLowerCase();
      const compact = compactRaw === "true" || compactRaw === "1";
      const rawArchived = (c.req.query("archived") ?? "").trim().toLowerCase();
      const archived: ArchiveFilter =
        rawArchived === "include" || rawArchived === "only" || rawArchived === "exclude"
          ? rawArchived
          : c.req.query("include_archived") === "true"
            ? "include"
            : "exclude";
      const includeArchived = archived !== "exclude";
      const reviewOverdue = c.req.query("review_overdue") === "true";
      try {
        const [allFolders, allDocuments] = await Promise.all([
          ctx.db.listFolders(excludeHidden, includeArchived),
          ctx.db.listDocumentsFiltered({
            source_kind: "wiki",
            exclude_hidden: excludeHidden,
            page_types: pageTypes,
            experience_kinds: experienceKinds,
            statuses,
            confidences,
            archived,
            review_overdue: reviewOverdue,
            ...(cleanFolder ? { folder: cleanFolder } : {}),
          }),
        ]);
        const folders = cleanFolder
          ? allFolders.filter((f) => f.path === cleanFolder || f.path.startsWith(`${cleanFolder}/`))
          : allFolders;
        let docs = allDocuments.filter((d) => !isOverviewPseudoPath(d.relative_path));
        if (cleanFolder) {
          docs = docs.filter((d) => d.relative_path.startsWith(`wiki/${cleanFolder}/`));
        }
        const documents = compact
          ? docs.map((d) => ({
              id: d.id,
              filename: d.filename,
              title: d.title,
              path: d.path,
              relative_path: d.relative_path,
              page_type: d.page_type,
              page_status: d.page_status,
              version: d.version,
              updated_at: d.updated_at,
              tags: d.tags,
            }))
          : docs;
        return writeJson(c, 200, {
          folders,
          documents,
        });
      } catch (error) {
        return mapFolderError(c, error);
      }
    },

    async getOverview(c: Context): Promise<Response> {
      const folderPath = (c.req.query("path") ?? "").trim();
      try {
        const docLang = await resolveEffectiveDocLanguage(ctx.db);
        if (!folderPath) {
          const overview = await queryRootOverview(ctx.db, docLang);
          return writeJson(c, 200, overview);
        }
        const overview = await queryFolderOverview(ctx.db, folderPath, docLang);
        if (!overview) return writeError(c, 404, `folder not found: ${folderPath}`);
        return writeJson(c, 200, overview);
      } catch (error) {
        return mapFolderError(c, error);
      }
    },

    async listFolders(c: Context): Promise<Response> {
      const excludeHidden = c.req.query("exclude_hidden") !== "false";
      try {
        const folders = await ctx.db.listFolders(excludeHidden);
        return writeJson(c, 200, folders);
      } catch (error) {
        return mapFolderError(c, error);
      }
    },

    async createFolder(c: Context): Promise<Response> {
      const req = await readJsonBody<{
        path?: string;
        display_name?: string;
        description?: string;
        sort_order?: number;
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
        const canonicalPath = await assertCanonicalWikiFolderPath(ctx.db, req.path);
        const policy = await resolveSpaceIngestPolicy(ctx.db);
        const ancestorMeta = new Map<string, { display_name?: string; description?: string; sort_order?: number }>();
        for (const anc of req.ancestors ?? []) {
          if (!anc?.path) continue;
          const normAnc = await assertCanonicalWikiFolderPath(ctx.db, anc.path);
          ancestorMeta.set(normAnc, {
            display_name: anc.display_name?.trim() || undefined,
            description: anc.description?.trim() || undefined,
            sort_order: anc.sort_order,
          });
        }

        const parentPaths = ancestorFolderPaths(canonicalPath).slice(0, -1);
        if (policy.structurePolicyMode === "enforce") {
          const providedWithNames = new Set(
            [...ancestorMeta.entries()]
              .filter(([, meta]) => Boolean(meta.display_name?.trim()))
              .map(([p]) => p),
          );
          await validateWikiFolderEnforceMutation(ctx.db, {
            action: "create",
            path: canonicalPath,
            displayName: req.display_name,
            providedAncestorPaths: providedWithNames,
          });
          for (const parentPath of parentPaths) {
            const existingParent =
              typeof ctx.db.getFolder === "function"
                ? await ctx.db.getFolder(parentPath).catch(() => null)
                : null;
            const provided = ancestorMeta.get(parentPath);
            if (!existingParent) {
              if (!provided?.display_name) {
                return writeError(
                  c,
                  400,
                  `parent folder "${parentPath}" does not exist under enforce policy; create it with display_name first or pass ancestors[]`,
                );
              }
              await ctx.db.createFolder({
                path: parentPath,
                display_name: provided.display_name,
                description: provided.description,
                sort_order: provided.sort_order,
              });
            } else if (
              provided &&
              typeof ctx.db.updateFolder === "function" &&
              ((!existingParent.display_name?.trim() && provided.display_name) ||
                (!existingParent.description?.trim() && provided.description))
            ) {
              await ctx.db.updateFolder(parentPath, {
                ...(!existingParent.display_name?.trim() && provided.display_name
                  ? { display_name: provided.display_name }
                  : {}),
                ...(!existingParent.description?.trim() && provided.description
                  ? { description: provided.description }
                  : {}),
              });
            }
          }
        } else if (ancestorMeta.size > 0) {
          for (const parentPath of parentPaths) {
            const provided = ancestorMeta.get(parentPath);
            if (!provided) continue;
            const existingParent =
              typeof ctx.db.getFolder === "function"
                ? await ctx.db.getFolder(parentPath).catch(() => null)
                : null;
            if (!existingParent) {
              await ctx.db.createFolder({
                path: parentPath,
                display_name: provided.display_name,
                description: provided.description,
                sort_order: provided.sort_order,
              });
            } else if (
              typeof ctx.db.updateFolder === "function" &&
              ((!existingParent.display_name?.trim() && provided.display_name) ||
                (!existingParent.description?.trim() && provided.description))
            ) {
              await ctx.db.updateFolder(parentPath, {
                ...(!existingParent.display_name?.trim() && provided.display_name
                  ? { display_name: provided.display_name }
                  : {}),
                ...(!existingParent.description?.trim() && provided.description
                  ? { description: provided.description }
                  : {}),
              });
            }
          }
        }

        const folder = await ctx.db.createFolder({
          path: canonicalPath,
          display_name: req.display_name,
          description: req.description,
          sort_order: req.sort_order,
        });
        record(ctx.db, {
          level: "info",
          category: "folder",
          action: "created",
          message: `创建目录 ${folder.path}`,
          resourceType: "folder",
          resourceId: folder.path,
          source: "api",
        });
        return writeJson(c, 201, folder);
      } catch (error) {
        if (req.exist_ok && error instanceof FolderConflictError) {
          const existing = await ctx.db.getFolder(req.path);
          if (existing) return writeJson(c, 200, existing);
        }
        return mapFolderError(c, error);
      }
    },

    async updateFolder(c: Context): Promise<Response> {
      const req = await readJsonBody<{
        path?: string;
        display_name?: string;
        description?: string;
        sort_order?: number;
      }>(c);
      if (!req || !req.path) return writeError(c, 400, "path is required");
      try {
        await validateWikiFolderEnforceMutation(ctx.db, {
          action: "update",
          path: req.path,
          displayName: req.display_name,
        });
        const updated = await ctx.db.updateFolder(req.path, {
          display_name: req.display_name,
          description: req.description,
          sort_order: req.sort_order,
        });
        if (!updated) return writeError(c, 404, "folder not found");
        return writeJson(c, 200, updated);
      } catch (error) {
        return mapFolderError(c, error);
      }
    },

    async moveFolder(c: Context): Promise<Response> {
      const req = await readJsonBody<{ from_path?: string; to_path?: string; on_conflict?: string }>(c);
      if (!req || !req.from_path || !req.to_path) {
        return writeError(c, 400, "from_path and to_path are required");
      }
      const rawConflict = (req.on_conflict ?? "fail").trim().toLowerCase();
      if (rawConflict !== "fail" && rawConflict !== "merge") {
        return writeError(c, 400, "on_conflict must be fail or merge");
      }
      try {
        const canonicalToPath = await assertCanonicalWikiFolderPath(ctx.db, req.to_path);
        const result = await ctx.db.moveFolder(req.from_path, canonicalToPath, "api", {
          onConflict: rawConflict as "fail" | "merge",
        });
        const toRebuild = [...new Set([...result.moved_doc_paths, ...result.updated_link_paths])];
        if (toRebuild.length > 0) {
          await rebuildReferences(ctx.db, toRebuild).catch(() => undefined);
        }
        if (result.updated_link_paths.length > 0) {
          ctx.wakeEmbeddingWorker?.();
        }
        invalidateReferencesIndexCache(ctx.globalDb ?? ctx.db, ctx.spaceId);
        record(ctx.db, {
          level: "info",
          category: "folder",
          action: "moved",
          message: `移动目录 ${result.from_path} -> ${result.to_path}`,
          resourceType: "folder",
          resourceId: result.to_path,
          source: "api",
          details: {
            moved_folders: result.moved_folders,
            moved_documents: result.moved_documents,
            change_set_id: result.change_set_id,
          },
        });
        return writeJson(c, 200, result);
      } catch (error) {
        return mapFolderError(c, error);
      }
    },

    async deleteFolder(c: Context): Promise<Response> {
      const folderPath = (c.req.query("path") ?? "").trim();
      if (!folderPath) return writeError(c, 400, "query parameter 'path' is required");
      const rawMode = (c.req.query("mode") ?? "empty").trim();
      if (rawMode !== "empty" && rawMode !== "move_to_parent" && rawMode !== "cascade") {
        return writeError(c, 400, "mode must be empty, move_to_parent, or cascade");
      }
      const targetFolder = (c.req.query("target_folder") ?? "").trim();
      try {
        const canonicalTarget = targetFolder
          ? await assertCanonicalWikiFolderPath(ctx.db, targetFolder, { allowEmpty: true })
          : "";
        await validateWikiFolderEnforceMutation(ctx.db, {
          action: "delete",
          path: folderPath,
          deleteMode: rawMode as FolderDeleteMode,
          targetFolder: canonicalTarget,
        });
        const result = await ctx.db.deleteFolder(
          folderPath,
          rawMode as FolderDeleteMode,
          canonicalTarget,
          "api",
        );
        if (rawMode === "move_to_parent" && result.moved_documents > 0) {
          ctx.wakeEmbeddingWorker?.();
        }
        invalidateReferencesIndexCache(ctx.globalDb ?? ctx.db, ctx.spaceId);
        logDocument(ctx.db, "folder_deleted", folderPath, `wiki/${result.path}`, "api");
        return writeJson(c, 200, result);
      } catch (error) {
        return mapFolderError(c, error);
      }
    },
  };
}
