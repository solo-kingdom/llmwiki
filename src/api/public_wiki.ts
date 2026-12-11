import type { Context } from "hono";
import {
  isOverviewPseudoPath,
  queryFolderOverview,
  queryRootOverview,
} from "../engine/folder_overview.js";
import { resolveEffectiveDocLanguage } from "../engine/placement_policy.js";
import { scopedStore, type Store } from "../store/interfaces.js";
import { CONFIG_PUBLIC_WIKI_ENABLED, DEFAULT_SPACE_ID, type Document, type SearchChunk, type Space } from "../store/types.js";
import {
  buildReferencesPayload,
  getID,
  parseQueryInt,
  writeError,
  writeJson,
  type ApiContext,
} from "./context.js";
import { hybridSearchDetailed, normalizeSearchMode } from "./search.js";

async function isPublicWikiEnabled(ctx: ApiContext): Promise<boolean> {
  const db = ctx.globalDb ?? ctx.db;
  if (typeof db.getConfig !== "function") return false;
  try {
    const raw = (await db.getConfig(CONFIG_PUBLIC_WIKI_ENABLED)).trim().toLowerCase();
    return raw === "true" || raw === "1";
  } catch {
    return false;
  }
}

function isSpacePublic(space: Space | null | undefined): space is Space {
  return Boolean(space && !space.archived_at && space.visibility === "public_readonly");
}

async function resolvePublicSpace(
  ctx: ApiContext,
  c: Context,
): Promise<{ denied: Response; space?: never; db?: never } | { denied: null; space: Space | null; db: Store }> {
  if (!(await isPublicWikiEnabled(ctx))) {
    return { denied: writeError(c, 403, "public wiki access is disabled") };
  }
  if (typeof ctx.db.getSpace !== "function") {
    // Backward-compatibility fallback for legacy unit test mocks without space management.
    return { denied: null, space: null, db: ctx.db };
  }

  const requestedSpace = c.req.query("space")?.trim() || "";
  let space: Space | null = null;
  if (requestedSpace) {
    const candidate = await ctx.db.getSpace(requestedSpace);
    if (!isSpacePublic(candidate)) {
      return { denied: writeError(c, 403, "public wiki access is disabled for this space") };
    }
    space = candidate;
  } else {
    const defaultSpace = await ctx.db.getSpace(DEFAULT_SPACE_ID);
    if (isSpacePublic(defaultSpace)) {
      space = defaultSpace;
    } else if (typeof ctx.db.listSpaces === "function") {
      const all = await ctx.db.listSpaces(false);
      space = all.find((s) => isSpacePublic(s)) ?? null;
    }
    if (!space) {
      return { denied: writeError(c, 403, "public wiki access is disabled for this space") };
    }
  }

  return { denied: null, space, db: scopedStore(ctx.db, space.id) };
}

function toPublicListItem(doc: Document) {
  return {
    id: doc.id,
    filename: doc.filename,
    title: doc.title,
    path: doc.path,
    relative_path: doc.relative_path,
    source_kind: doc.source_kind,
    page_type: doc.page_type ?? "",
    confidence: doc.confidence ?? "",
    page_status: doc.page_status ?? "",
    experience_kind: doc.experience_kind ?? "",
    file_type: doc.file_type,
    page_count: doc.page_count,
    updated_at: doc.updated_at,
  };
}

function toPublicDocument(doc: Document) {
  return {
    id: doc.id,
    filename: doc.filename,
    title: doc.title,
    path: doc.path,
    file_type: doc.file_type,
    page_count: doc.page_count,
    updated_at: doc.updated_at,
    content: doc.content,
    tags: doc.tags ?? [],
  };
}

function toPublicSearchResult(chunk: SearchChunk) {
  return {
    document_id: chunk.document_id,
    content: chunk.content,
    page: chunk.page,
    header_breadcrumb: chunk.header_breadcrumb,
    chunk_index: chunk.chunk_index,
    filename: chunk.filename,
    title: chunk.title,
    path: chunk.path,
    file_type: chunk.file_type,
    score: chunk.score,
  };
}

export function publicWikiApi(ctx: ApiContext) {
  return {
    async publicWikiStatus(c: Context): Promise<Response> {
      if (!(await isPublicWikiEnabled(ctx))) {
        return writeJson(c, 200, { enabled: false, spaces: [] });
      }
      if (typeof ctx.db.listSpaces !== "function") {
        return writeJson(c, 200, { enabled: true });
      }
      try {
        const publicSpaces = (await ctx.db.listSpaces(false)).filter((s) => isSpacePublic(s));
        const requestedSpace = c.req.query("space")?.trim() || "";
        const enabled = requestedSpace
          ? publicSpaces.some((s) => s.id === requestedSpace)
          : publicSpaces.length > 0;
        return writeJson(c, 200, {
          enabled,
          spaces: publicSpaces.map((s) => ({
            id: s.id,
            name: s.name,
            description: s.description,
          })),
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async listPublicWikiDocuments(c: Context): Promise<Response> {
      const resolved = await resolvePublicSpace(ctx, c);
      if (resolved.denied) return resolved.denied;
      try {
        const docs = await resolved.db.listDocumentsFiltered({
          source_kind: "wiki",
          exclude_hidden: true,
        });
        return writeJson(
          c,
          200,
          docs.filter((d) => !isOverviewPseudoPath(d.relative_path)).map(toPublicListItem),
        );
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async getPublicWikiTree(c: Context): Promise<Response> {
      const resolved = await resolvePublicSpace(ctx, c);
      if (resolved.denied) return resolved.denied;
      try {
        const [folders, docs] = await Promise.all([
          resolved.db.listFolders(true),
          resolved.db.listDocumentsFiltered({
            source_kind: "wiki",
            exclude_hidden: true,
          }),
        ]);
        return writeJson(c, 200, {
          folders,
          documents: docs.filter((d) => !isOverviewPseudoPath(d.relative_path)).map(toPublicListItem),
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async getPublicWikiOverview(c: Context): Promise<Response> {
      const resolved = await resolvePublicSpace(ctx, c);
      if (resolved.denied) return resolved.denied;
      const folderPath = (c.req.query("path") ?? "").trim();
      try {
        const docLang = await resolveEffectiveDocLanguage(resolved.db);
        if (!folderPath) {
          return writeJson(c, 200, await queryRootOverview(resolved.db, docLang));
        }
        const overview = await queryFolderOverview(resolved.db, folderPath, docLang);
        if (!overview) return writeError(c, 404, `folder not found: ${folderPath}`);
        return writeJson(c, 200, overview);
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async getPublicWikiDocument(c: Context): Promise<Response> {
      const resolved = await resolvePublicSpace(ctx, c);
      if (resolved.denied) return resolved.denied;
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      try {
        const doc = await resolved.db.getDocument(id);
        if (!doc || doc.deleted_at || (doc.source_kind && doc.source_kind !== "wiki")) {
          return writeError(c, 404, "document not found");
        }
        const refs = await buildReferencesPayload(resolved.db, doc);
        return writeJson(c, 200, { ...toPublicDocument(doc), ...refs });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async searchPublicWiki(c: Context): Promise<Response> {
      const resolved = await resolvePublicSpace(ctx, c);
      if (resolved.denied) return resolved.denied;
      const query = c.req.query("q") ?? "";
      if (!query) return writeError(c, 400, "query parameter 'q' is required");
      const limit = parseQueryInt(c, "limit", 10);
      const filter = c.req.query("filter") || "wiki";
      const pageTypes = c.req.queries("types") ?? [];
      let mode = normalizeSearchMode(c.req.query("mode") ?? "");
      if (mode === "auto") mode = "hybrid";
      try {
        const canHybrid =
          mode !== "keyword" &&
          typeof resolved.db.searchVector === "function" &&
          typeof (ctx.globalDb ?? ctx.db).getConfig === "function";
        if (canHybrid) {
          const detailed = await hybridSearchDetailed(
            ctx,
            query,
            limit,
            filter,
            pageTypes,
            mode,
            resolved.db,
          );
          return writeJson(c, 200, {
            query,
            effective_mode: detailed.effectiveMode,
            ...(detailed.degradedReason ? { degraded_reason: detailed.degradedReason } : {}),
            results: detailed.results.map(toPublicSearchResult),
          });
        }
        const results = await resolved.db.searchChunks(query, limit, filter, pageTypes);
        return writeJson(c, 200, {
          query,
          effective_mode: "keyword",
          results: results.map(toPublicSearchResult),
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
