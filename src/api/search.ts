import type { Context } from "hono";
import { stripYamlFrontmatter } from "../engine/chunker.js";
import {
  DEFAULT_EMBEDDING_MIN_COSINE,
  embeddingClient,
  parseEmbeddingMinCosine,
} from "../llm/embeddings.js";
import { DEFAULT_QUERY_EMBEDDING_TIMEOUT_MS, type Client } from "../llm/client.js";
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
const VALID_SEARCH_VIEWS = new Set(["full", "unified"]);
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
export const DEFAULT_DEPRECATED_DECAY = 0.75;
export const DEFAULT_SEMANTIC_ONLY_MIN_COSINE_FLOOR = 0.56;
export const DEFAULT_SEMANTIC_ONLY_MIN_COSINE_DELTA = 0.08;
export const DEFAULT_SEARCH_EMBEDDING_TIMEOUT_MS = DEFAULT_QUERY_EMBEDDING_TIMEOUT_MS;

export function hybridCandidateLimit(limit: number): number {
  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 10;
  return Math.min(200, Math.max(safeLimit * 3, 40));
}

export type PrecomputedQueryEmbedding =
  | { ok: true; vector: number[]; model: string; minCosine: number }
  | { ok: false; reason: string };

export interface HybridSearchExtras {
  precomputedEmbedding?: PrecomputedQueryEmbedding | Promise<PrecomputedQueryEmbedding>;
  embeddingTimeoutMs?: number;
}

export interface UnifiedSearchResult {
  domain: "wiki" | "archives" | "mirror";
  id: string;
  title: string;
  path: string;
  space_id: string;
  space_name?: string;
  snippet: string;
  score: number;
  domain_score: number;
  match_type: string;
  updated_at?: string;
  item: SearchChunk | ArchiveSearchHit | MirrorSearchHit;
}

const QUERY_EMBEDDING_CACHE_TTL_MS = 5 * 60_000;
const QUERY_EMBEDDING_CACHE_MAX = 256;
const SPACE_NAMES_CACHE_TTL_MS = 30_000;

interface QueryEmbeddingCacheEntry {
  expiresAt: number;
  vector: number[];
  model: string;
}

const queryEmbeddingCacheByDb = new WeakMap<object, Map<string, QueryEmbeddingCacheEntry>>();
const spaceNamesCacheByDb = new WeakMap<object, { expiresAt: number; names: Map<string, string> }>();

export function clearQueryEmbeddingCache(db?: Store): void {
  if (db && typeof db === "object") {
    queryEmbeddingCacheByDb.delete(db);
  }
}

function readQueryEmbeddingCache(db: Store, key: string): QueryEmbeddingCacheEntry | null {
  if (!db || typeof db !== "object") return null;
  const cache = queryEmbeddingCacheByDb.get(db);
  if (!cache) return null;
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  // Refresh LRU recency
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

function writeQueryEmbeddingCache(db: Store, key: string, vector: number[], model: string): void {
  if (!db || typeof db !== "object") return;
  let cache = queryEmbeddingCacheByDb.get(db);
  if (!cache) {
    cache = new Map();
    queryEmbeddingCacheByDb.set(db, cache);
  }
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= QUERY_EMBEDDING_CACHE_MAX) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, {
    expiresAt: Date.now() + QUERY_EMBEDDING_CACHE_TTL_MS,
    vector,
    model,
  });
}

export async function computeQueryEmbedding(
  db: Store,
  query: string,
  options: {
    resolveEmbeddingClient?: EmbeddingClientResolver;
    timeoutMs?: number;
    minCosineOverride?: number;
  } = {},
): Promise<PrecomputedQueryEmbedding> {
  const resolveClient = options.resolveEmbeddingClient ?? embeddingClient;
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_SEARCH_EMBEDDING_TIMEOUT_MS;
  const cacheQuery = query.trim();

  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new Error(`embedding timeout after ${timeoutMs}ms`));
      reject(new Error(`embedding timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
  });

  try {
    const run = (async (): Promise<PrecomputedQueryEmbedding> => {
      const { client, settings } = await resolveClient(db);
      const minCosine =
        options.minCosineOverride !== undefined
          ? options.minCosineOverride
          : (settings.minCosine ?? DEFAULT_EMBEDDING_MIN_COSINE);
      const cacheKey = cacheQuery ? `${settings.model}\0${cacheQuery}` : "";
      if (cacheKey) {
        const cached = readQueryEmbeddingCache(db, cacheKey);
        if (cached) {
          return { ok: true, vector: cached.vector, model: cached.model, minCosine };
        }
      }
      const vectors = await client.embeddings(settings.model, [query], controller.signal, {
        timeoutMs,
        maxRetries: 0,
      });
      const vector = vectors[0];
      if (!vector || vector.length === 0) {
        return { ok: false, reason: "embedding returned empty vectors" };
      }
      if (cacheKey) {
        writeQueryEmbeddingCache(db, cacheKey, vector, settings.model);
      }
      return { ok: true, vector, model: settings.model, minCosine };
    })();
    return await Promise.race([run, timeoutPromise]);
  } catch (error) {
    return {
      ok: false,
      reason: `embedding unavailable: ${errorMessage(error)}`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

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

  const docKey = (item: { document_id: string; space_id?: string }) =>
    `${item.space_id ?? ""}\0${item.document_id}`;
  const keywordIds = new Set(keyword.map(docKey));
  const filteredSemantic = semantic.filter((item) => {
    if (minCosine > 0 && item.score < minCosine) return false;
    if (keyword.length > 0 && semanticOnlyMinCosine > 0 && !keywordIds.has(docKey(item))) {
      return item.score >= semanticOnlyMinCosine;
    }
    return true;
  });

  interface Entry {
    result: SearchChunk;
    score: number;
    order: number;
    hasKeyword: boolean;
    hasSemantic: boolean;
  }
  const merged = new Map<string, Entry>();

  const matchesExactField = (values: string[] | undefined): boolean => {
    if (!queryLower || !values?.length) return false;
    return values.some((v) => {
      const lower = v.trim().toLowerCase();
      return lower.length > 0 && (lower === queryLower || lower.includes(queryLower));
    });
  };

  keyword.forEach((result, rank) => {
    const key = docKey(result);
    let entry = merged.get(key);
    if (!entry) {
      entry = {
        result: { ...result, match_type: "keyword" },
        score: 0,
        order: merged.size,
        hasKeyword: true,
        hasSemantic: false,
      };
      merged.set(key, entry);
    } else {
      entry.hasKeyword = true;
    }
    let delta = wKw / (k + rank + 1);
    if (exactBoost > 0 && queryLower) {
      const titleLower = (result.title ?? "").trim().toLowerCase();
      const pathLower = (result.relative_path || result.path || "").trim().toLowerCase();
      const exactTitle = titleLower === queryLower || titleLower.includes(queryLower);
      const exactPath = isIdentifier && pathLower.includes(queryLower);
      const exactAliasOrSymptom =
        matchesExactField(result.aliases) || matchesExactField(result.symptoms);
      if (exactTitle || exactPath || exactAliasOrSymptom) {
        delta += exactBoost / (k + 1);
      }
    }
    entry.score += delta;
  });

  filteredSemantic.forEach((result, rank) => {
    const key = docKey(result);
    let entry = merged.get(key);
    if (!entry) {
      entry = {
        result: { ...result, match_type: "semantic" },
        score: 0,
        order: merged.size,
        hasKeyword: false,
        hasSemantic: true,
      };
      merged.set(key, entry);
    } else {
      entry.hasSemantic = true;
    }
    entry.score += wSem / (k + rank + 1);
  });

  for (const entry of merged.values()) {
    if ((entry.result.page_status ?? "").trim().toLowerCase() === "deprecated") {
      entry.score *= DEFAULT_DEPRECATED_DECAY;
    }
  }

  const entries = [...merged.values()].sort((a, b) =>
    a.score === b.score ? a.order - b.order : b.score - a.score,
  );
  return entries.slice(0, limit).map((entry) => ({
    ...entry.result,
    match_type: entry.hasKeyword && entry.hasSemantic ? "hybrid" : entry.hasKeyword ? "keyword" : "semantic",
    score: entry.score,
  }));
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

  const itemKey = (item: { item_id: string; space_id?: string }) =>
    `${item.space_id ?? ""}\0${item.item_id}`;
  const keywordIds = new Set(keyword.map(itemKey));
  const filteredSemantic = semantic.filter((item) => {
    if (minCosine > 0 && item.score < minCosine) return false;
    if (keyword.length > 0 && semanticOnlyMinCosine > 0 && !keywordIds.has(itemKey(item))) {
      return item.score >= semanticOnlyMinCosine;
    }
    return true;
  });

  interface Entry {
    result: MirrorSearchHit;
    score: number;
    order: number;
    hasKeyword: boolean;
    hasSemantic: boolean;
  }
  const merged = new Map<string, Entry>();

  keyword.forEach((result, rank) => {
    const key = itemKey(result);
    let entry = merged.get(key);
    if (!entry) {
      entry = {
        result: { ...result, match_type: "keyword" },
        score: 0,
        order: merged.size,
        hasKeyword: true,
        hasSemantic: false,
      };
      merged.set(key, entry);
    } else {
      entry.hasKeyword = true;
    }
    let delta = wKw / (k + rank + 1);
    if (exactBoost > 0 && queryLower) {
      const titleLower = result.title.trim().toLowerCase();
      const slugLower = result.slug.trim().toLowerCase();
      const aliasHit = (result.aliases ?? []).some((a) => {
        const lower = a.trim().toLowerCase();
        return lower.length > 0 && (lower === queryLower || lower.includes(queryLower));
      });
      if (titleLower === queryLower || titleLower.includes(queryLower) || slugLower === queryLower || aliasHit) {
        delta += exactBoost / (k + 1);
      }
    }
    entry.score += delta;
  });

  filteredSemantic.forEach((result, rank) => {
    const key = itemKey(result);
    let entry = merged.get(key);
    if (!entry) {
      entry = {
        result: { ...result, match_type: "semantic" },
        score: 0,
        order: merged.size,
        hasKeyword: false,
        hasSemantic: true,
      };
      merged.set(key, entry);
    } else {
      entry.hasSemantic = true;
    }
    entry.score += wSem / (k + rank + 1);
  });

  for (const entry of merged.values()) {
    if (entry.result.status === "deprecated") {
      entry.score *= DEFAULT_DEPRECATED_DECAY;
    }
  }

  const entries = [...merged.values()].sort((a, b) =>
    a.score === b.score ? a.order - b.order : b.score - a.score,
  );
  return entries.slice(0, limit).map((entry) => ({
    ...entry.result,
    match_type: entry.hasKeyword && entry.hasSemantic ? "hybrid" : entry.hasKeyword ? "keyword" : "semantic",
    score: entry.score,
  }));
}

export async function hybridMirrorSearchDetailed(
  ctx: ApiContext,
  query: string,
  limit: number,
  options: MirrorSearchOptions = {},
  mode = "hybrid",
  mirrorReader?: MirrorSearchReaderPort,
  resolveEmbeddingClient: EmbeddingClientResolver = embeddingClient,
  extras?: HybridSearchExtras,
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

  const runVectorSide = async (
    vecLimit: number,
  ): Promise<{ ok: true; results: MirrorSearchHit[]; minCosine: number } | { ok: false; reason: string }> => {
    const embedded = extras?.precomputedEmbedding
      ? await extras.precomputedEmbedding
      : await computeQueryEmbedding(ctx.globalDb ?? ctx.db, cleanQuery, {
          resolveEmbeddingClient,
          timeoutMs: extras?.embeddingTimeoutMs,
          minCosineOverride: options.min_cosine,
        });
    if (!embedded.ok) return embedded;
    const minCosine = options.min_cosine ?? embedded.minCosine;
    try {
      const vecHits = await reader.searchMirrorVector!(embedded.vector, embedded.model, vecLimit, {
        ...options,
        min_cosine: minCosine,
      });
      return { ok: true, results: vecHits, minCosine };
    } catch (err) {
      return { ok: false, reason: `mirror vector search failed: ${errorMessage(err)}` };
    }
  };

  if (mode === "semantic") {
    const vecResult = await runVectorSide(limit);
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

  // hybrid / auto: oversample candidate pool and run keyword + vector concurrently
  const candidateLimit = hybridCandidateLimit(limit);
  const [keyword, vecResult] = await Promise.all([
    keywordRun(candidateLimit),
    runVectorSide(candidateLimit),
  ]);
  if (!vecResult.ok) {
    return {
      results: keyword.slice(0, limit).map((hit) => ({ ...hit, match_type: "keyword" })),
      effectiveMode: "keyword",
      degradedReason: vecResult.reason,
    };
  }
  const fused = fuseMirrorSearch(keyword, vecResult.results, limit, {
    query: cleanQuery,
    minCosine: vecResult.minCosine,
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
  extras?: HybridSearchExtras,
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

  const runVectorSide = async (
    vecLimit: number,
  ): Promise<
    | { ok: true; results: SearchChunk[]; minCosine: number }
    | { ok: false; reason: string }
  > => {
    const embedded = extras?.precomputedEmbedding
      ? await extras.precomputedEmbedding
      : await computeQueryEmbedding(ctx.globalDb ?? ctx.db, query, {
          resolveEmbeddingClient,
          timeoutMs: extras?.embeddingTimeoutMs,
          minCosineOverride: searchOpts?.min_cosine,
        });
    if (!embedded.ok) return embedded;
    const effectiveMinCosine = searchOpts?.min_cosine ?? embedded.minCosine;

    try {
      const vectorOpts = withMinCosineOption(options, effectiveMinCosine);
      const semantic = await reader.searchVector(
        embedded.vector,
        embedded.model,
        vecLimit,
        pathFilter,
        vectorOpts,
      );
      return { ok: true, results: semantic, minCosine: effectiveMinCosine };
    } catch (error) {
      return {
        ok: false,
        reason: `vector search failed: ${errorMessage(error)}`,
      };
    }
  };

  if (mode === "semantic") {
    const vec = await runVectorSide(limit);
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

  const candidateLimit = hybridCandidateLimit(limit);
  const [keyword, vec] = await Promise.all([
    reader.searchChunks(query, candidateLimit, pathFilter, options),
    runVectorSide(candidateLimit),
  ]);
  if (!vec.ok) {
    return {
      results: keyword.slice(0, limit),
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
  const { body } = stripYamlFrontmatter(content);
  const normalized = body.replace(/\s+/g, " ").trim();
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

export function buildUnifiedSearchResults(
  wikiItems: SearchChunk[],
  archiveItems: ArchiveSearchHit[],
  mirrorItems: Array<MirrorSearchHit & { space_name?: string }>,
  sort: SearchSortMode = "relevance",
): UnifiedSearchResult[] {
  const out: UnifiedSearchResult[] = [];

  const wikiMax = wikiItems.reduce((m, r) => Math.max(m, Number.isFinite(r.score) ? r.score : 0), 0);
  wikiItems.forEach((item, rank) => {
    const domainScore = Number.isFinite(item.score) ? item.score : 0;
    const norm = wikiMax > 0 ? Math.max(0, domainScore) / wikiMax : 0;
    const score = (1 / (DEFAULT_FUSE_K + rank + 1)) * (0.65 + 0.35 * norm);
    out.push({
      domain: "wiki",
      id: item.document_id,
      title: item.title || item.filename,
      path: item.relative_path || computeRelativePath(item),
      space_id: item.space_id || DEFAULT_SPACE_ID,
      ...(item.space_name ? { space_name: item.space_name } : {}),
      snippet: item.snippet ?? "",
      score,
      domain_score: domainScore,
      match_type: item.match_type ?? "keyword",
      updated_at: item.updated_at,
      item,
    });
  });

  const mirrorMax = mirrorItems.reduce((m, r) => Math.max(m, Number.isFinite(r.score) ? r.score : 0), 0);
  mirrorItems.forEach((item, rank) => {
    const domainScore = Number.isFinite(item.score) ? item.score : 0;
    const norm = mirrorMax > 0 ? Math.max(0, domainScore) / mirrorMax : 0;
    const score = (1 / (DEFAULT_FUSE_K + rank + 1)) * (0.65 + 0.35 * norm);
    out.push({
      domain: "mirror",
      id: item.item_id,
      title: item.title || item.slug,
      path: `${item.category}/${item.slug}`,
      space_id: item.space_id || DEFAULT_SPACE_ID,
      ...(item.space_name ? { space_name: item.space_name } : {}),
      snippet: item.plain || item.snippet || "",
      score,
      domain_score: domainScore,
      match_type: item.match_type ?? "keyword",
      updated_at: item.updated_at,
      item,
    });
  });

  const archiveMax = archiveItems.reduce((m, r) => Math.max(m, Number.isFinite(r.score) ? r.score : 0), 0);
  archiveItems.forEach((item, rank) => {
    const domainScore = Number.isFinite(item.score) ? item.score : 0;
    const norm = archiveMax > 0 ? Math.max(0, domainScore) / archiveMax : 0;
    const score = (1 / (DEFAULT_FUSE_K + rank + 1)) * (0.65 + 0.35 * norm);
    out.push({
      domain: "archives",
      id: item.file.id,
      title: item.file.title || item.file.filename,
      path: item.file.relative_path,
      space_id: item.space_id || item.file.space_id || DEFAULT_SPACE_ID,
      ...(item.space_name ? { space_name: item.space_name } : {}),
      snippet: item.snippet ?? "",
      score,
      domain_score: domainScore,
      match_type: item.match_type,
      updated_at: item.file.updated_at,
      item,
    });
  });

  const domainPriority: Record<UnifiedSearchResult["domain"], number> = {
    wiki: 0,
    mirror: 1,
    archives: 2,
  };
  if (sort === "updated_desc") {
    out.sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? "") || b.score - a.score);
  } else if (sort === "updated_asc") {
    out.sort((a, b) => (a.updated_at ?? "").localeCompare(b.updated_at ?? "") || b.score - a.score);
  } else {
    out.sort((a, b) =>
      b.score !== a.score ? b.score - a.score : domainPriority[a.domain] - domainPriority[b.domain],
    );
  }
  return out;
}

const VALID_MIRROR_STATUSES = new Set(["draft", "verified", "deprecated"]);

export function inferMirrorStatusFilter(
  explicitMirrorStatus: string | undefined,
  statuses: string[] | undefined,
): "draft" | "verified" | "deprecated" | undefined {
  const cleanExplicit = (explicitMirrorStatus ?? "").trim().toLowerCase();
  if (cleanExplicit && VALID_MIRROR_STATUSES.has(cleanExplicit)) {
    return cleanExplicit as "draft" | "verified" | "deprecated";
  }
  if (statuses && statuses.length === 1) {
    const single = statuses[0]!.trim().toLowerCase();
    if (VALID_MIRROR_STATUSES.has(single)) {
      return single as "draft" | "verified" | "deprecated";
    }
  }
  return undefined;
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

      const rawView = (c.req.query("view") ?? "full").trim().toLowerCase();
      if (!VALID_SEARCH_VIEWS.has(rawView)) {
        return writeError(c, 400, "view must be full or unified");
      }
      const view = rawView as "full" | "unified";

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
        ...(tags.length ? { tags, tag_mode: tagMode } : {}),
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
      const wantsAllReadable = requestedSpaces.some((sid) => sid.toLowerCase() === "all_readable");
      const rawIncludeMounts = (c.req.query("include_mounts") ?? "").trim().toLowerCase();
      const includeMounts =
        requestedSpaces.length === 0 && rawIncludeMounts !== "false" && rawIncludeMounts !== "0";

      let effectiveSpaceIds: string[] = [currentSpaceId];
      if (wantsAllReadable) {
        const readable: string[] = [];
        if (typeof rootDb.listSpaces === "function") {
          const allSpaces = await rootDb.listSpaces(false).catch(() => []);
          for (const s of allSpaces) {
            if (hasSpaceRole(auth, s.id, "r")) readable.push(s.id);
          }
        } else {
          if (hasSpaceRole(auth, currentSpaceId, "r")) readable.push(currentSpaceId);
          for (const sid of Object.keys(auth.spaceRoles ?? {})) {
            if (sid !== "*" && hasSpaceRole(auth, sid, "r")) readable.push(sid);
          }
        }
        const uniqueReadable = [...new Set(readable)];
        if (uniqueReadable.length === 0) {
          return writeError(c, 403, "forbidden: no readable spaces available");
        }
        // Keep currentSpaceId first if readable for deterministic ordering
        effectiveSpaceIds = uniqueReadable.includes(currentSpaceId)
          ? [currentSpaceId, ...uniqueReadable.filter((id) => id !== currentSpaceId)]
          : uniqueReadable;
      } else if (requestedSpaces.length > 0) {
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

      let spaceNames = new Map<string, string>();
      if (typeof rootDb.listSpaces === "function") {
        const now = Date.now();
        const cachedNames = typeof rootDb === "object" && rootDb ? spaceNamesCacheByDb.get(rootDb) : undefined;
        if (cachedNames && cachedNames.expiresAt > now) {
          spaceNames = cachedNames.names;
        } else {
          const allSpaces = await rootDb.listSpaces(false).catch(() => []);
          for (const s of allSpaces) spaceNames.set(s.id, s.name);
          if (typeof rootDb === "object" && rootDb && allSpaces.length > 0) {
            spaceNamesCacheByDb.set(rootDb, { expiresAt: now + SPACE_NAMES_CACHE_TTL_MS, names: spaceNames });
          }
        }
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
        const shouldShareEmbedding =
          scope === "all" &&
          mode !== "keyword" &&
          rawMatch !== "phrase" &&
          rawMatch !== "regex" &&
          typeof rootDb.getConfig === "function" &&
          (typeof searchReader.searchVector === "function" ||
            typeof mirrorSearchReader.searchMirrorVector === "function");
        const sharedEmbedding = shouldShareEmbedding
          ? computeQueryEmbedding(rootDb, query.trim(), { minCosineOverride })
          : undefined;

        const wikiPromise =
          scope === "archives" || scope === "mirror"
            ? Promise.resolve<HybridSearchResult>({ results: [], effectiveMode: mode })
            : hybridSearchDetailed(
                ctx,
                query,
                fetchLimit,
                filter,
                searchOptions,
                mode,
                searchReader,
                embeddingClient,
                sharedEmbedding ? { precomputedEmbedding: sharedEmbedding } : undefined,
              );

        const archivePromise =
          scope === "wiki" || scope === "mirror" || typeof archiveSearchReader.searchArchiveFiles !== "function"
            ? Promise.resolve<ArchiveSearchHit[]>([])
            : archiveSearchReader.searchArchiveFiles(query.trim(), archiveOpts);

        const mirrorCategoryRaw = (c.req.query("mirror_category") ?? c.req.query("category") ?? "").trim() || undefined;
        const mirrorStatus = inferMirrorStatusFilter(c.req.query("mirror_status"), statuses);
        const hasMirrorSearch =
          (scope === "mirror" || scope === "all") && typeof mirrorSearchReader.searchMirrorItems === "function";
        const mirrorPromise = !hasMirrorSearch
          ? Promise.resolve<HybridMirrorSearchResult>({ results: [], effectiveMode: "keyword" })
          : hybridMirrorSearchDetailed(
                ctx,
                query.trim(),
                fetchLimit,
                {
                  category: mirrorCategoryRaw as MirrorCategoryType | undefined,
                  status: mirrorStatus,
                  folder: folder || undefined,
                  tags: tags.length ? tags : undefined,
                  ...(minCosineOverride !== undefined ? { min_cosine: minCosineOverride } : {}),
                },
                mode,
                mirrorSearchReader,
                embeddingClient,
                sharedEmbedding ? { precomputedEmbedding: sharedEmbedding } : undefined,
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

        const archiveCap = archiveOpts.limit ?? fetchLimit;
        const wikiTruncated = (scope === "wiki" || scope === "all") && wikiTotal >= fetchLimit;
        const archiveTruncated = (scope === "archives" || scope === "all") && archiveTotal >= archiveCap;
        const mirrorTruncated = (scope === "mirror" || scope === "all") && mirrorTotal >= fetchLimit;
        const totalIsLowerBound = wikiTruncated || archiveTruncated || mirrorTruncated;

        if (scope === "archives") {
          const archiveHasMore = offset + archivePage.length < archiveTotal;
          return writeJson(c, 200, {
            query,
            scope,
            space_id: currentSpaceId,
            searched_spaces: effectiveSpaceIds,
            mode,
            effective_mode: "keyword",
            results: [],
            archive_results: archivePage,
            total: 0,
            archive_total: archiveTotal,
            limit,
            offset,
            has_more: archiveHasMore,
            unified_has_more: archiveHasMore,
            total_is_lower_bound: totalIsLowerBound,
            candidate_truncated: totalIsLowerBound,
          });
        }

        if (scope === "mirror") {
          const mirrorHasMore = offset + mirrorPage.length < mirrorTotal;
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
            has_more: mirrorHasMore,
            unified_has_more: mirrorHasMore,
            total_is_lower_bound: totalIsLowerBound,
            candidate_truncated: totalIsLowerBound,
          });
        }

        const unifiedAll =
          scope === "all"
            ? buildUnifiedSearchResults(wikiItems, annotatedArchives, annotatedMirror, rawSort)
            : [];
        const unifiedPage = scope === "all" ? unifiedAll.slice(offset, offset + limit) : [];
        const wikiHasMore = offset + wikiPage.length < wikiTotal;
        const perDomainHasMore =
          scope === "all"
            ? wikiHasMore ||
              offset + archivePage.length < archiveTotal ||
              offset + mirrorPage.length < mirrorTotal
            : wikiHasMore;
        const unifiedHasMore =
          scope === "all" ? offset + unifiedPage.length < unifiedAll.length : wikiHasMore;
        const combinedEffectiveMode =
          scope === "all" && hasMirrorSearch && (wikiRes.effectiveMode === "hybrid" || mirrorRes.effectiveMode === "hybrid")
            ? "hybrid"
            : wikiRes.effectiveMode;
        const combinedDegradedReason =
          wikiRes.degradedReason ?? (scope === "all" ? mirrorRes.degradedReason : undefined);

        if (scope === "all" && view === "unified") {
          return writeJson(c, 200, {
            query,
            scope,
            view,
            space_id: currentSpaceId,
            searched_spaces: effectiveSpaceIds,
            mode,
            effective_mode: combinedEffectiveMode,
            ...(combinedDegradedReason ? { degraded_reason: combinedDegradedReason } : {}),
            total: wikiTotal,
            archive_total: archiveTotal,
            mirror_total: mirrorTotal,
            unified_results: unifiedPage,
            unified_total: unifiedAll.length,
            limit,
            offset,
            has_more: perDomainHasMore,
            unified_has_more: unifiedHasMore,
            total_is_lower_bound: totalIsLowerBound,
            candidate_truncated: totalIsLowerBound,
          });
        }

        const payload: Record<string, unknown> = {
          query,
          scope,
          space_id: currentSpaceId,
          searched_spaces: effectiveSpaceIds,
          mode,
          effective_mode: combinedEffectiveMode,
          ...(combinedDegradedReason ? { degraded_reason: combinedDegradedReason } : {}),
          results: wikiPage,
          total: wikiTotal,
          limit,
          offset,
          has_more: perDomainHasMore,
          unified_has_more: unifiedHasMore,
          total_is_lower_bound: totalIsLowerBound,
          candidate_truncated: totalIsLowerBound,
        };
        if (scope === "all") {
          payload["archive_results"] = archivePage;
          payload["archive_total"] = archiveTotal;
          payload["mirror_results"] = mirrorPage;
          payload["mirror_total"] = mirrorTotal;
          payload["unified_results"] = unifiedPage;
          payload["unified_total"] = unifiedAll.length;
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
