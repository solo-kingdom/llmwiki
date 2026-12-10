import type { Context } from "hono";
import {
  DEFAULT_EMBEDDING_MIN_COSINE,
  embeddingClient,
  parseEmbeddingMinCosine,
} from "../llm/embeddings.js";
import type { Client } from "../llm/client.js";
import type { EmbeddingSettings } from "../llm/types.js";
import { getAuthContext, hasSpaceRole } from "../server/auth.js";
import { scopedStore, type Store } from "../store/interfaces.js";
import { ArchiveValidationError } from "../store/postgres/archives.js";
import { SearchValidationError, validateSearchRegex } from "../store/postgres/chunks.js";
import {
  DEFAULT_SPACE_ID,
  type ArchiveFilter,
  type ArchiveSearchHit,
  type ArchiveSearchOptions,
  type MirrorCategoryType,
  type MirrorSearchHit,
  type MirrorSearchOptions,
  type SearchChunk,
  type SearchMatchMode,
  type SearchOptions,
  type SearchSortMode,
} from "../store/types.js";
import { writeError, writeJson, type ApiContext } from "./context.js";

const VALID_SEARCH_SCOPES = new Set(["wiki", "archives", "mirror", "all"]);
const VALID_MATCH_MODES = new Set<SearchMatchMode>(["fuzzy", "all_terms", "phrase", "regex"]);
const VALID_SORT_MODES = new Set<SearchSortMode>(["relevance", "updated_desc", "updated_asc"]);

export interface HybridSearchResult {
  results: SearchChunk[];
  effectiveMode: string;
  degradedReason?: string;
}

export function normalizeSearchMode(raw: string): string {
  switch (raw.trim().toLowerCase()) {
    case "keyword":
    case "semantic":
    case "hybrid":
      return raw.trim().toLowerCase();
    default:
      return "auto";
  }
}

export function markMatchType(results: SearchChunk[], kind: string): SearchChunk[] {
  return results.map((result) => ({ ...result, match_type: kind }));
}

const SINGLE_IDENTIFIER_RE = /^[A-Za-z0-9_.\-/:]+$/;
export const DEFAULT_FUSE_K = 30;
export const DEFAULT_KEYWORD_WEIGHT = 1.0;
export const DEFAULT_SEMANTIC_WEIGHT = 1.3;
export const DEFAULT_IDENTIFIER_SEMANTIC_WEIGHT = 0.8;
export const DEFAULT_EXACT_TITLE_BOOST = 0.5;
export const DEFAULT_SEMANTIC_ONLY_MIN_COSINE_FLOOR = 0.56;
export const DEFAULT_SEMANTIC_ONLY_MIN_COSINE_DELTA = 0.08;

export interface FuseSearchOptions {
  query?: string;
  minCosine?: number;
  k?: number;
  keywordWeight?: number;
  semanticWeight?: number;
  identifierSemanticWeight?: number;
  exactTitleBoost?: number;
  semanticOnlyMinCosine?: number;
}

export function isSingleIdentifierQuery(query: string): boolean {
  const trimmed = query.trim();
  return trimmed.length >= 2 && trimmed.length <= 64 && SINGLE_IDENTIFIER_RE.test(trimmed);
}

export function resolveSemanticOnlyMinCosine(minCosine: number): number {
  if (!Number.isFinite(minCosine) || minCosine <= 0) return 0;
  return Math.min(1, Math.max(minCosine + DEFAULT_SEMANTIC_ONLY_MIN_COSINE_DELTA, DEFAULT_SEMANTIC_ONLY_MIN_COSINE_FLOOR));
}

export function fuseSearch(
  keyword: SearchChunk[],
  semantic: SearchChunk[],
  limit: number,
  options: FuseSearchOptions = {},
): SearchChunk[] {
  const k = options.k ?? DEFAULT_FUSE_K;
  const query = (options.query ?? "").trim();
  const queryLower = query.toLowerCase();
  const isIdentifier = query ? isSingleIdentifierQuery(query) : false;
  const wKw = options.keywordWeight ?? DEFAULT_KEYWORD_WEIGHT;
  const wSem = isIdentifier
    ? (options.identifierSemanticWeight ?? DEFAULT_IDENTIFIER_SEMANTIC_WEIGHT)
    : (options.semanticWeight ?? DEFAULT_SEMANTIC_WEIGHT);
  const exactBoost = options.exactTitleBoost ?? DEFAULT_EXACT_TITLE_BOOST;
  const minCosine = options.minCosine ?? DEFAULT_EMBEDDING_MIN_COSINE;
  const semanticOnlyMinCosine =
    options.semanticOnlyMinCosine ?? resolveSemanticOnlyMinCosine(minCosine);

  const keywordIds = new Set(keyword.map((item) => item.document_id));
  const filteredSemantic = semantic.filter((item) => {
    if (minCosine > 0 && item.score < minCosine) return false;
    if (keyword.length > 0 && semanticOnlyMinCosine > 0 && !keywordIds.has(item.document_id)) {
      return item.score >= semanticOnlyMinCosine;
    }
    return true;
  });

  interface Entry {
    result: SearchChunk;
    score: number;
    order: number;
  }
  const merged = new Map<string, Entry>();

  keyword.forEach((result, rank) => {
    const tagged = { ...result, match_type: "keyword" };
    let entry = merged.get(result.document_id);
    if (!entry) {
      entry = { result: tagged, score: 0, order: merged.size };
      merged.set(result.document_id, entry);
    }
    let delta = wKw / (k + rank + 1);
    if (exactBoost > 0 && queryLower) {
      const titleLower = (result.title ?? "").trim().toLowerCase();
      const pathLower = (result.relative_path || result.path || "").trim().toLowerCase();
      const exactTitle = titleLower === queryLower || titleLower.includes(queryLower);
      const exactPath = isIdentifier && pathLower.includes(queryLower);
      if (exactTitle || exactPath) {
        delta += exactBoost / (k + 1);
      }
    }
    entry.score += delta;
  });

  filteredSemantic.forEach((result, rank) => {
    const tagged = { ...result, match_type: "semantic" };
    let entry = merged.get(result.document_id);
    if (!entry) {
      entry = { result: tagged, score: 0, order: merged.size };
      merged.set(result.document_id, entry);
    }
    entry.score += wSem / (k + rank + 1);
  });

  const entries = [...merged.values()].sort((a, b) =>
    a.score === b.score ? a.order - b.order : b.score - a.score,
  );
  return entries.slice(0, limit).map((entry) => ({ ...entry.result, score: entry.score }));
}

export interface SearchReaderPort {
  searchChunks: Store["searchChunks"];
  searchVector: Store["searchVector"];
}

export interface MirrorSearchReaderPort {
  searchMirrorItems?: Store["searchMirrorItems"];
  searchMirrorVector?: Store["searchMirrorVector"];
}

export interface HybridMirrorSearchResult {
  results: MirrorSearchHit[];
  effectiveMode: string;
  degradedReason?: string;
}

export function fuseMirrorSearch(
  keyword: MirrorSearchHit[],
  semantic: MirrorSearchHit[],
  limit: number,
  options: FuseSearchOptions = {},
): MirrorSearchHit[] {
  const k = options.k ?? DEFAULT_FUSE_K;
  const query = (options.query ?? "").trim();
  const queryLower = query.toLowerCase();
  const isIdentifier = query ? isSingleIdentifierQuery(query) : false;
  const wKw = options.keywordWeight ?? DEFAULT_KEYWORD_WEIGHT;
  const wSem = isIdentifier
    ? (options.identifierSemanticWeight ?? DEFAULT_IDENTIFIER_SEMANTIC_WEIGHT)
    : (options.semanticWeight ?? DEFAULT_SEMANTIC_WEIGHT);
  const exactBoost = options.exactTitleBoost ?? DEFAULT_EXACT_TITLE_BOOST;
  const minCosine = options.minCosine ?? DEFAULT_EMBEDDING_MIN_COSINE;
  const semanticOnlyMinCosine =
    options.semanticOnlyMinCosine ?? resolveSemanticOnlyMinCosine(minCosine);

  const keywordIds = new Set(keyword.map((item) => item.item_id));
  const filteredSemantic = semantic.filter((item) => {
    if (minCosine > 0 && item.score < minCosine) return false;
    if (keyword.length > 0 && semanticOnlyMinCosine > 0 && !keywordIds.has(item.item_id)) {
      return item.score >= semanticOnlyMinCosine;
    }
    return true;
  });

  interface Entry {
    result: MirrorSearchHit;
    score: number;
    order: number;
  }
  const merged = new Map<string, Entry>();

  keyword.forEach((result, rank) => {
    const tagged: MirrorSearchHit = { ...result, match_type: "keyword" };
    let entry = merged.get(result.item_id);
    if (!entry) {
      entry = { result: tagged, score: 0, order: merged.size };
      merged.set(result.item_id, entry);
    }
    let delta = wKw / (k + rank + 1);
    if (exactBoost > 0 && queryLower) {
      const titleLower = result.title.trim().toLowerCase();
      const slugLower = result.slug.trim().toLowerCase();
      if (titleLower === queryLower || titleLower.includes(queryLower) || slugLower === queryLower) {
        delta += exactBoost / (k + 1);
      }
    }
    entry.score += delta;
  });

  filteredSemantic.forEach((result, rank) => {
    const tagged: MirrorSearchHit = { ...result, match_type: "semantic" };
    let entry = merged.get(result.item_id);
    if (!entry) {
      entry = { result: tagged, score: 0, order: merged.size };
      merged.set(result.item_id, entry);
    }
    entry.score += wSem / (k + rank + 1);
  });

  const entries = [...merged.values()].sort((a, b) =>
    a.score === b.score ? a.order - b.order : b.score - a.score,
  );
  return entries.slice(0, limit).map((entry) => ({ ...entry.result, score: entry.score }));
}

export async function hybridMirrorSearchDetailed(
  ctx: ApiContext,
  query: string,
  limit: number,
  options: MirrorSearchOptions = {},
  mode = "hybrid",
  mirrorReader?: MirrorSearchReaderPort,
  resolveEmbeddingClient: EmbeddingClientResolver = embeddingClient,
): Promise<HybridMirrorSearchResult> {
  const reader: MirrorSearchReaderPort = mirrorReader ?? ctx.db;
  const cleanQuery = query.trim();
  const keywordRun = async (lim: number): Promise<MirrorSearchHit[]> =>
    typeof reader.searchMirrorItems === "function"
      ? reader.searchMirrorItems(cleanQuery, { ...options, limit: lim })
      : [];

  if (!cleanQuery || mode === "keyword" || typeof reader.searchMirrorVector !== "function") {
    const keyword = await keywordRun(limit);
    return {
      results: keyword.map((hit) => ({ ...hit, match_type: "keyword" })),
      effectiveMode: "keyword",
    };
  }

  let minCosine = options.min_cosine ?? DEFAULT_EMBEDDING_MIN_COSINE;
  try {
    if (options.min_cosine === undefined) {
      const rawMin = await (ctx.globalDb ?? ctx.db).getConfig("embedding_min_cosine").catch(() => "");
      minCosine = parseEmbeddingMinCosine(rawMin);
    }
  } catch {
    minCosine = DEFAULT_EMBEDDING_MIN_COSINE;
  }

  let vecResult: { ok: true; results: MirrorSearchHit[] } | { ok: false; reason: string };
  try {
    const { client, settings } = await resolveEmbeddingClient(ctx.globalDb ?? ctx.db);
    const vectors = await client.embeddings(settings.model, [cleanQuery]);
    const vector = vectors[0];
    if (!vector || vector.length === 0) {
      vecResult = { ok: false, reason: "embedding provider returned empty vector" };
    } else {
      const vecHits = await reader.searchMirrorVector(vector, settings.model, limit * 2, {
        ...options,
        min_cosine: minCosine,
      });
      vecResult = { ok: true, results: vecHits };
    }
  } catch (err) {
    vecResult = { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }

  if (mode === "semantic") {
    if (vecResult.ok) {
      return {
        results: vecResult.results.slice(0, limit).map((hit) => ({ ...hit, match_type: "semantic" })),
        effectiveMode: "semantic",
      };
    }
    const keyword = await keywordRun(limit);
    return {
      results: keyword.map((hit) => ({ ...hit, match_type: "keyword" })),
      effectiveMode: "keyword",
      degradedReason: vecResult.reason,
    };
  }

  // hybrid / auto
  const keyword = await keywordRun(limit * 2);
  if (!vecResult.ok) {
    return {
      results: keyword.slice(0, limit).map((hit) => ({ ...hit, match_type: "keyword" })),
      effectiveMode: "keyword",
      degradedReason: vecResult.reason,
    };
  }
  const fused = fuseMirrorSearch(keyword, vecResult.results, limit, {
    query: cleanQuery,
    minCosine,
  });
  return {
    results: fused,
    effectiveMode: "hybrid",
  };
}

export type EmbeddingClientResolver = (
  db: Store,
) => Promise<{ client: Pick<Client, "embeddings">; settings: EmbeddingSettings }>;

function withMinCosineOption(
  options: string[] | SearchOptions,
  minCosine: number,
): SearchOptions {
  if (Array.isArray(options)) {
    return { page_types: options, min_cosine: minCosine };
  }
  return { ...options, min_cosine: minCosine };
}

export async function hybridSearchDetailed(
  ctx: ApiContext,
  query: string,
  limit: number,
  pathFilter: string,
  options: string[] | SearchOptions,
  mode: string,
  searchReader?: SearchReaderPort,
  resolveEmbeddingClient: EmbeddingClientResolver = embeddingClient,
): Promise<HybridSearchResult> {
  const reader = searchReader ?? ctx.db;
  if (mode === "keyword") {
    const keyword = await reader.searchChunks(query, limit, pathFilter, options);
    return { results: keyword, effectiveMode: "keyword" };
  }

  const searchOpts = Array.isArray(options) ? undefined : options;
  if (searchOpts?.match === "phrase" || searchOpts?.match === "regex") {
    const keyword = await reader.searchChunks(query, limit, pathFilter, options);
    return {
      results: keyword,
      effectiveMode: "keyword",
      degradedReason: `match=${searchOpts.match} requires keyword search`,
    };
  }

  const runVectorSide = async (): Promise<
    | { ok: true; results: SearchChunk[]; minCosine: number }
    | { ok: false; reason: string }
  > => {
    let vectors: number[][] = [];
    let model = "";
    let effectiveMinCosine = searchOpts?.min_cosine ?? DEFAULT_EMBEDDING_MIN_COSINE;
    try {
      const { client, settings } = await resolveEmbeddingClient(ctx.globalDb ?? ctx.db);
      model = settings.model;
      if (searchOpts?.min_cosine === undefined) {
        effectiveMinCosine = settings.minCosine ?? DEFAULT_EMBEDDING_MIN_COSINE;
      }
      vectors = await client.embeddings(settings.model, [query]);
    } catch (error) {
      return {
        ok: false,
        reason: `embedding unavailable: ${errorMessage(error)}`,
      };
    }
    if (!vectors.length) {
      return {
        ok: false,
        reason: "embedding returned empty vectors",
      };
    }

    try {
      const vectorOpts = withMinCosineOption(options, effectiveMinCosine);
      const semantic = await reader.searchVector(vectors[0] ?? [], model, limit, pathFilter, vectorOpts);
      return { ok: true, results: semantic, minCosine: effectiveMinCosine };
    } catch (error) {
      return {
        ok: false,
        reason: `vector search failed: ${errorMessage(error)}`,
      };
    }
  };

  if (mode === "semantic") {
    const vec = await runVectorSide();
    if (vec.ok) {
      return { results: markMatchType(vec.results, "semantic"), effectiveMode: "semantic" };
    }
    const keyword = await reader.searchChunks(query, limit, pathFilter, options);
    return {
      results: keyword,
      effectiveMode: "keyword",
      degradedReason: vec.reason,
    };
  }

  const [keyword, vec] = await Promise.all([
    reader.searchChunks(query, limit, pathFilter, options),
    runVectorSide(),
  ]);
  if (!vec.ok) {
    return {
      results: keyword,
      effectiveMode: "keyword",
      degradedReason: vec.reason,
    };
  }
  return {
    results: fuseSearch(keyword, vec.results, limit, { query, minCosine: vec.minCosine }),
    effectiveMode: "hybrid",
  };
}

export async function hybridSearch(
  ctx: ApiContext,
  query: string,
  limit: number,
  pathFilter: string,
  options: string[] | SearchOptions,
  mode: string,
): Promise<SearchChunk[]> {
  const res = await hybridSearchDetailed(ctx, query, limit, pathFilter, options, mode);
  return res.results;
}

export const DEFAULT_SNIPPET_LENGTH = 280;

export function buildSearchSnippet(
  content: string,
  query: string,
  maxLen = DEFAULT_SNIPPET_LENGTH,
): string {
  const normalized = content.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  if (normalized.length <= maxLen) return normalized;

  const terms = query
    .trim()
    .split(/[\s,，。、;；:：/\\|()（）[\]【】"']+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  const lower = normalized.toLowerCase();
  let matchIdx = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx !== -1 && (matchIdx === -1 || idx < matchIdx)) {
      matchIdx = idx;
    }
  }

  let start = 0;
  if (matchIdx > 0) {
    const lead = Math.floor(maxLen * 0.3);
    start = Math.max(0, matchIdx - lead);
    if (start + maxLen > normalized.length) {
      start = Math.max(0, normalized.length - maxLen);
    }
  }

  const end = Math.min(normalized.length, start + maxLen);
  const slice = normalized.slice(start, end).trim();
  const prefix = start > 0 ? "…" : "";
  const suffix = end < normalized.length ? "…" : "";
  return `${prefix}${slice}${suffix}`;
}

function computeRelativePath(item: SearchChunk): string {
  if (item.relative_path && item.relative_path.trim()) return item.relative_path.trim().replace(/^\/+/, "");
  const cleanDir = item.path.trim().replace(/^\/+|\/+$/g, "");
  const cleanFile = item.filename.trim().replace(/^\/+/, "");
  if (!cleanDir) return cleanFile;
  if (!cleanFile) return cleanDir;
  if (cleanDir === cleanFile || cleanDir.endsWith(`/${cleanFile}`)) return cleanDir;
  return `${cleanDir}/${cleanFile}`;
}

export function attachSearchSnippets(results: SearchChunk[], query: string): SearchChunk[] {
  return results.map((item) => ({
    ...item,
    relative_path: computeRelativePath(item),
    snippet: item.snippet?.trim() ? item.snippet : buildSearchSnippet(item.content, query),
  }));
}

function parseListParams(c: Context, ...keys: string[]): string[] {
  const out: string[] = [];
  for (const key of keys) {
    const values = c.req.queries(key) ?? [];
    for (const v of values) {
      for (const part of v.split(",")) {
        const clean = part.trim();
        if (clean) out.push(clean);
      }
    }
  }
  return [...new Set(out)];
}

export function searchApi(ctx: ApiContext) {
  return {
    async search(c: Context): Promise<Response> {
      const query = c.req.query("q") ?? "";
      if (!query.trim()) return writeError(c, 400, "query parameter 'q' is required");

      const rawScope = (c.req.query("scope") ?? "wiki").trim().toLowerCase();
      if (!VALID_SEARCH_SCOPES.has(rawScope)) {
        return writeError(c, 400, "scope must be wiki, archives, mirror, or all");
      }
      const scope = rawScope as "wiki" | "archives" | "mirror" | "all";

      const rawMatch = (c.req.query("match") ?? "fuzzy").trim().toLowerCase() as SearchMatchMode;
      if (!VALID_MATCH_MODES.has(rawMatch)) {
        return writeError(c, 400, "match must be fuzzy, all_terms, phrase, or regex");
      }

      const rawSort = (c.req.query("sort") ?? "relevance").trim().toLowerCase() as SearchSortMode;
      if (!VALID_SORT_MODES.has(rawSort)) {
        return writeError(c, 400, "sort must be relevance, updated_desc, or updated_asc");
      }

      const rawLimit = parseLimit(c.req.query("limit"), 10);
      const limit = Math.max(1, Math.min(100, rawLimit));
      const rawOffset = parseLimit(c.req.query("offset"), 0);
      const offset = Math.max(0, rawOffset);

      if (rawMatch === "regex") {
        try {
          validateSearchRegex(query.trim());
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
      }

      const filter = c.req.query("filter") || "wiki";
      const folder = (c.req.query("folder") ?? "").trim();
      const pageTypes = parseListParams(c, "types", "type");
      const experienceKinds = parseListParams(c, "kinds", "kind");
      const statuses = parseListParams(c, "statuses", "status");
      const confidences = parseListParams(c, "confidences", "confidence");
      const tags = parseListParams(c, "tags", "tag");
      const tagMode = (c.req.query("tag_mode") ?? "any").trim().toLowerCase() === "all" ? "all" : "any";
      const updatedAfter = (c.req.query("updated_after") ?? "").trim() || undefined;
      const updatedBefore = (c.req.query("updated_before") ?? "").trim() || undefined;
      const caseSensitive = c.req.query("case_sensitive") === "true" || c.req.query("case_sensitive") === "1";
      const groupBy = (c.req.query("group_by") ?? "document").trim().toLowerCase() === "chunk" ? "chunk" : "document";

      const rawArchived = (c.req.query("archived") ?? "").trim().toLowerCase();
      const archived: ArchiveFilter =
        rawArchived === "include" || rawArchived === "only" || rawArchived === "exclude"
          ? rawArchived
          : c.req.query("include_archived") === "true"
            ? "include"
            : "exclude";
      const reviewOverdue = c.req.query("review_overdue") === "true";

      const rawMinCosine = (c.req.query("min_cosine") ?? "").trim();
      let minCosineOverride: number | undefined;
      if (rawMinCosine) {
        try {
          minCosineOverride = parseEmbeddingMinCosine(rawMinCosine, true);
        } catch {
          return writeError(c, 400, "min_cosine must be a number between 0 and 1");
        }
      }

      const searchOptions: SearchOptions = {
        page_types: pageTypes,
        experience_kinds: experienceKinds,
        statuses,
        confidences,
        archived,
        review_overdue: reviewOverdue,
        ...(folder ? { folder } : {}),
        ...(tags.length ? { tags, tag_mode: tagMode } : {}),
        ...(updatedAfter ? { updated_after: updatedAfter } : {}),
        ...(updatedBefore ? { updated_before: updatedBefore } : {}),
        ...(minCosineOverride !== undefined ? { min_cosine: minCosineOverride } : {}),
        sort: rawSort,
        match: rawMatch,
        case_sensitive: caseSensitive,
        group_by: groupBy,
      };

      const archiveOpts: ArchiveSearchOptions = {
        kind: (c.req.query("archive_kind") ?? c.req.query("kind") ?? "").trim() || undefined,
        folder_path: folder || undefined,
        origin: (c.req.query("origin") ?? "").trim() || undefined,
        media_type: (c.req.query("media_type") ?? "").trim() || undefined,
        unlinked_only: c.req.query("unlinked_only") === "true" || c.req.query("unlinked_only") === "1",
        updated_after: updatedAfter,
        updated_before: updatedBefore,
        match: rawMatch,
        case_sensitive: caseSensitive,
        limit: Math.min(500, Math.max(offset + limit + 1, 100)),
      };

      let mode = normalizeSearchMode(c.req.query("mode") ?? "");
      if (mode === "auto") mode = "hybrid";

      const fetchLimit = Math.min(500, Math.max(offset + limit + 1, 100));

      const auth = getAuthContext(c);
      const rootDb = ctx.globalDb ?? ctx.db;
      const currentSpaceId = ctx.spaceId ?? DEFAULT_SPACE_ID;
      const requestedSpaces = parseListParams(c, "spaces");
      const rawIncludeMounts = (c.req.query("include_mounts") ?? "").trim().toLowerCase();
      const includeMounts =
        requestedSpaces.length === 0 && rawIncludeMounts !== "false" && rawIncludeMounts !== "0";

      let effectiveSpaceIds: string[] = [currentSpaceId];
      if (requestedSpaces.length > 0) {
        for (const sid of requestedSpaces) {
          if (!hasSpaceRole(auth, sid, "r")) {
            return writeError(c, 403, "forbidden: insufficient space permission for requested spaces");
          }
        }
        effectiveSpaceIds = [...new Set(requestedSpaces)];
      } else if (includeMounts) {
        const mountedIds: string[] = [];
        if (typeof rootDb.listMountedSpaces === "function") {
          const mounted = await rootDb.listMountedSpaces(currentSpaceId).catch(() => []);
          for (const s of mounted) {
            if (s.kind === "shared" && hasSpaceRole(auth, s.id, "r")) {
              mountedIds.push(s.id);
            }
          }
        } else if (typeof rootDb.listSpaceMounts === "function") {
          const mounts = await rootDb.listSpaceMounts(currentSpaceId).catch(() => []);
          for (const m of mounts) {
            if (!hasSpaceRole(auth, m.target_space_id, "r")) continue;
            if (typeof rootDb.getSpace === "function") {
              const target = await rootDb.getSpace(m.target_space_id).catch(() => null);
              if (!target || target.kind !== "shared") continue;
            }
            mountedIds.push(m.target_space_id);
          }
        }
        effectiveSpaceIds = [...new Set([currentSpaceId, ...mountedIds])];
      }

      const spaceNames = new Map<string, string>();
      if (typeof rootDb.listSpaces === "function") {
        const allSpaces = await rootDb.listSpaces(false).catch(() => []);
        for (const s of allSpaces) spaceNames.set(s.id, s.name);
      }

      let searchReader: SearchReaderPort = ctx.db;
      let archiveSearchReader: { searchArchiveFiles?: Store["searchArchiveFiles"] } = ctx.db;
      let mirrorSearchReader: MirrorSearchReaderPort = ctx.db;
      if (effectiveSpaceIds.length > 1 && typeof rootDb.forSpaces === "function") {
        const multiDb = rootDb.forSpaces(effectiveSpaceIds);
        searchReader = multiDb;
        archiveSearchReader = multiDb;
        mirrorSearchReader = multiDb;
      } else if (effectiveSpaceIds.length === 1 && effectiveSpaceIds[0] !== currentSpaceId) {
        const singleDb = scopedStore(rootDb, effectiveSpaceIds[0]!);
        searchReader = singleDb;
        archiveSearchReader = singleDb;
        mirrorSearchReader = singleDb;
      }

      const fallbackSpaceId = effectiveSpaceIds[0] ?? currentSpaceId;
      const annotateWiki = (item: SearchChunk): SearchChunk => {
        const sid = item.space_id || fallbackSpaceId;
        return {
          ...item,
          space_id: sid,
          space_name: item.space_name || spaceNames.get(sid) || sid,
        };
      };
      const annotateArchive = (hit: ArchiveSearchHit): ArchiveSearchHit => {
        const sid = hit.space_id || hit.file.space_id || fallbackSpaceId;
        return {
          ...hit,
          space_id: sid,
          space_name: hit.space_name || spaceNames.get(sid) || sid,
        };
      };

      const annotateMirror = (hit: MirrorSearchHit): MirrorSearchHit & { space_name: string } => {
        const sid = hit.space_id || fallbackSpaceId;
        return {
          ...hit,
          space_id: sid,
          space_name: spaceNames.get(sid) || sid,
        };
      };

      try {
        const wikiPromise =
          scope === "archives" || scope === "mirror"
            ? Promise.resolve<HybridSearchResult>({ results: [], effectiveMode: mode })
            : hybridSearchDetailed(ctx, query, fetchLimit, filter, searchOptions, mode, searchReader);

        const archivePromise =
          scope === "wiki" || scope === "mirror" || typeof archiveSearchReader.searchArchiveFiles !== "function"
            ? Promise.resolve<ArchiveSearchHit[]>([])
            : archiveSearchReader.searchArchiveFiles(query.trim(), archiveOpts);

        const mirrorCategoryRaw = (c.req.query("mirror_category") ?? c.req.query("category") ?? "").trim() || undefined;
        const mirrorPromise =
          (scope !== "mirror" && scope !== "all") || typeof mirrorSearchReader.searchMirrorItems !== "function"
            ? Promise.resolve<HybridMirrorSearchResult>({ results: [], effectiveMode: mode })
            : hybridMirrorSearchDetailed(
                ctx,
                query.trim(),
                fetchLimit,
                {
                  category: mirrorCategoryRaw as MirrorCategoryType | undefined,
                  folder: folder || undefined,
                  tags: tags.length ? tags : undefined,
                },
                mode,
                mirrorSearchReader,
              );

        const [wikiRes, allArchives, mirrorRes] = await Promise.all([wikiPromise, archivePromise, mirrorPromise]);
        const allMirror = mirrorRes.results;

        let wikiItems = attachSearchSnippets(wikiRes.results, query).map(annotateWiki);
        if (rawSort === "updated_desc") {
          wikiItems = [...wikiItems].sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""));
        } else if (rawSort === "updated_asc") {
          wikiItems = [...wikiItems].sort((a, b) => (a.updated_at ?? "").localeCompare(b.updated_at ?? ""));
        }

        const annotatedArchives = allArchives.map(annotateArchive);
        const annotatedMirror = allMirror.map(annotateMirror);
        const wikiTotal = wikiItems.length;
        const wikiPage = wikiItems.slice(offset, offset + limit);
        const archiveTotal = annotatedArchives.length;
        const archivePage = annotatedArchives.slice(offset, offset + limit);
        const mirrorTotal = annotatedMirror.length;
        const mirrorPage = annotatedMirror.slice(offset, offset + limit);

        if (scope === "archives") {
          return writeJson(c, 200, {
            query,
            scope,
            space_id: currentSpaceId,
            searched_spaces: effectiveSpaceIds,
            results: [],
            archive_results: archivePage,
            total: 0,
            archive_total: archiveTotal,
            limit,
            offset,
            has_more: offset + archivePage.length < archiveTotal,
          });
        }

        if (scope === "mirror") {
          return writeJson(c, 200, {
            query,
            scope,
            space_id: currentSpaceId,
            searched_spaces: effectiveSpaceIds,
            mode,
            effective_mode: mirrorRes.effectiveMode,
            ...(mirrorRes.degradedReason ? { degraded_reason: mirrorRes.degradedReason } : {}),
            results: [],
            mirror_results: mirrorPage,
            total: 0,
            mirror_total: mirrorTotal,
            limit,
            offset,
            has_more: offset + mirrorPage.length < mirrorTotal,
          });
        }

        const payload: Record<string, unknown> = {
          query,
          scope,
          space_id: currentSpaceId,
          searched_spaces: effectiveSpaceIds,
          mode,
          effective_mode: wikiRes.effectiveMode,
          ...(wikiRes.degradedReason ? { degraded_reason: wikiRes.degradedReason } : {}),
          results: wikiPage,
          total: wikiTotal,
          limit,
          offset,
          has_more:
            scope === "all"
              ? offset + wikiPage.length < wikiTotal ||
                offset + archivePage.length < archiveTotal ||
                offset + mirrorPage.length < mirrorTotal
              : offset + wikiPage.length < wikiTotal,
        };
        if (scope === "all") {
          payload["archive_results"] = archivePage;
          payload["archive_total"] = archiveTotal;
          payload["mirror_results"] = mirrorPage;
          payload["mirror_total"] = mirrorTotal;
        }
        return writeJson(c, 200, payload);
      } catch (error) {
        if (error instanceof SearchValidationError || error instanceof ArchiveValidationError) {
          return writeError(c, 400, errorMessage(error));
        }
        return writeError(c, 500, errorMessage(error));
      }
    },
  };
}

function parseLimit(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : fallback;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
