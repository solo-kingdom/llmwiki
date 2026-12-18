import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  computeChunkContentHash,
  formatContextualChunkText,
  resolveChunkConfig,
  type ChunkConfig,
} from "../../engine/chunker.js";
import { wikiPageTypeFromPaths, WIKI_HIDDEN_SUBDIRS } from "../../engine/wiki_org.js";
import type { IndexStore } from "../interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type Chunk,
  type FindSimilarDocumentsOptions,
  type MatchedLine,
  type SearchChunk,
  type SearchOptions,
  type SearchSortMode,
  type SimilarDocumentPair,
  type SimilarDocumentsVectorResult,
} from "../types.js";
import { parseStringArrayJson, todayIsoDate } from "./doc_meta.js";
import {
  buildCoverageTermTsqueries,
  buildGroupTsqueries,
  buildSearchTsvectorText,
  buildTsqueryFromGroups,
} from "./fts_text.js";
import { asNumber, asString, asUtcTimestamp, exec, queryOne, queryRows, withTransaction } from "./sql.js";

export const MAX_SEARCH_TOKENS = 24;
const MAX_REGEX_LENGTH = 256;
const CJK_SEQ_RE = /[\u4e00-\u9fff]+/g;
// Split on whitespace, symbols, and punctuation except underscore so snake_case identifiers stay intact.
const SEGMENT_SPLIT_RE = /(?:[\s\p{S}]|(?!_)\p{P})+/u;
const HNSW_VECTOR_DIMS = new Set([768, 1024, 1536]);
const HNSW_HALFVEC_DIMS = new Set([3072]);

export class SearchValidationError extends Error {
  public readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "SearchValidationError";
  }
}

export function validateSearchRegex(pattern: string): void {
  if (!pattern.trim()) {
    throw new SearchValidationError("regex query cannot be empty");
  }
  if (pattern.length > MAX_REGEX_LENGTH) {
    throw new SearchValidationError(`regex pattern exceeds ${MAX_REGEX_LENGTH} characters`);
  }
  try {
    new RegExp(pattern);
  } catch (error) {
    throw new SearchValidationError(
      `invalid regex pattern: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function extractMatchedLines(
  content: string,
  query: string,
  match: "phrase" | "regex",
  caseSensitive: boolean,
  maxLines = 10,
): MatchedLine[] {
  if (!content || !query) return [];
  const lines = content.split(/\r?\n/);
  const matched: MatchedLine[] = [];
  let re: RegExp | null = null;
  if (match === "regex") {
    validateSearchRegex(query);
    re = new RegExp(query, caseSensitive ? "" : "i");
  }
  const needle = caseSensitive ? query : query.toLowerCase();

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    const hit =
      match === "regex"
        ? re!.test(lineText)
        : (caseSensitive ? lineText : lineText.toLowerCase()).includes(needle);
    if (hit) {
      const trimmed = lineText.trim();
      matched.push({
        line: i + 1,
        text: trimmed.length > 240 ? `${trimmed.slice(0, 240)}…` : trimmed,
      });
      if (matched.length >= maxLines) break;
    }
  }
  return matched;
}

export interface SearchQueryTokens {
  groups: string[][];
  flatTerms: string[];
}

/**
 * Tokenize mixed Chinese/English queries into match groups.
 * Each whitespace/punctuation segment forms a group; CJK runs >= 2 chars expand to
 * the full run plus overlapping 2-char bigrams so PostgreSQL simple FTS / ILIKE
 * matches Chinese phrases without a morphological tokenizer.
 */
export function tokenizeSearchQuery(query: string): SearchQueryTokens {
  const trimmed = query.trim();
  if (!trimmed) return { groups: [], flatTerms: [] };

  const segments = trimmed.split(SEGMENT_SPLIT_RE).filter(Boolean);
  const groups: string[][] = [];
  const seenPerGroup: Array<Set<string>> = [];
  const pendingCjkRuns: Array<{ groupIdx: number; run: string }> = [];
  const flatSet = new Set<string>();

  const addTermToGroup = (groupIdx: number, term: string): boolean => {
    const clean = term.trim().toLowerCase();
    const seen = seenPerGroup[groupIdx]!;
    if (!clean || seen.has(clean)) return true;
    if (flatSet.size >= MAX_SEARCH_TOKENS && !flatSet.has(clean)) return false;
    seen.add(clean);
    groups[groupIdx]!.push(clean);
    flatSet.add(clean);
    return true;
  };

  // Pass 1: keep every segment's primary terms (ASCII tokens + full CJK runs) before spending budget on bigrams.
  for (const seg of segments) {
    if (flatSet.size >= MAX_SEARCH_TOKENS) break;
    const groupIdx = groups.length;
    groups.push([]);
    seenPerGroup.push(new Set<string>());

    const cjkMatches = [...seg.matchAll(CJK_SEQ_RE)];
    if (cjkMatches.length === 0) {
      addTermToGroup(groupIdx, seg);
    } else {
      const asciiParts = seg.split(CJK_SEQ_RE).filter(Boolean);
      for (const ascii of asciiParts) addTermToGroup(groupIdx, ascii);
      for (const match of cjkMatches) {
        const run = match[0];
        addTermToGroup(groupIdx, run);
        if ([...run].length >= 3) {
          pendingCjkRuns.push({ groupIdx, run });
        }
      }
    }
  }

  // Pass 2: expand CJK runs >= 3 chars into overlapping 2-char bigrams within remaining token budget.
  for (const { groupIdx, run } of pendingCjkRuns) {
    if (flatSet.size >= MAX_SEARCH_TOKENS) break;
    const chars = [...run];
    for (let i = 0; i + 1 < chars.length; i += 1) {
      if (!addTermToGroup(groupIdx, `${chars[i]}${chars[i + 1]}`)) break;
    }
  }

  const nonEmptyGroups = groups.filter((g) => g.length > 0);
  return { groups: nonEmptyGroups, flatTerms: [...flatSet] };
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function buildTokenGroupMatchSql(
  groups: string[][],
  columns: string[],
  args: unknown[],
  requireAllGroups: boolean,
): { whereSql: string; groupHitExpr: string } {
  if (groups.length === 0) return { whereSql: "", groupHitExpr: "0" };
  const groupClauses: string[] = [];
  const hitCases: string[] = [];
  for (const group of groups) {
    const termClauses: string[] = [];
    for (const term of group) {
      args.push(`%${escapeLike(term)}%`);
      const param = `$${args.length}`;
      const colMatch = columns.map((col) => `${col} ILIKE ${param} ESCAPE '\\'`).join(" OR ");
      termClauses.push(`(${colMatch})`);
    }
    const groupSql = `(${termClauses.join(" OR ")})`;
    groupClauses.push(groupSql);
    hitCases.push(`(CASE WHEN ${groupSql} THEN 1 ELSE 0 END)`);
  }
  const joiner = requireAllGroups && groupClauses.length > 1 ? " AND " : " OR ";
  return {
    whereSql: `(${groupClauses.join(joiner)})`,
    groupHitExpr: hitCases.join(" + "),
  };
}

export async function loadChunkConfigTx(client: Pool | PoolClient): Promise<ChunkConfig> {
  try {
    const rows = await queryRows<[string, string]>(
      client,
      `SELECT key, value FROM app_config WHERE key IN ('chunk_size', 'chunk_overlap')`,
    );
    let rawSize = "";
    let rawOverlap = "";
    for (const row of rows) {
      const k = asString(row[0]);
      if (k === "chunk_size") rawSize = asString(row[1]);
      else if (k === "chunk_overlap") rawOverlap = asString(row[1]);
    }
    return resolveChunkConfig(rawSize, rawOverlap);
  } catch {
    return resolveChunkConfig();
  }
}

/**
 * Incremental hash-diff chunk replacement inside an existing transaction or pool.
 * Reuses existing `document_chunks.id` (preserving `chunk_embeddings` without cascade deletion)
 * whenever the contextual chunk `content_hash` matches an existing chunk in the document.
 * Always writes materialized `content_hash` & `content_tsv` and clears `embed_error` on rewrite.
 */
export async function replaceChunksInTx(
  client: Pool | PoolClient,
  docID: string,
  chunks: Chunk[],
  docTitle?: string,
): Promise<{ reused: number; inserted: number; deleted: number }> {
  if (chunks.length === 0) {
    const deleted = await exec(client, "DELETE FROM document_chunks WHERE document_id = $1", [docID]);
    return { reused: 0, inserted: 0, deleted };
  }

  let resolvedTitle = docTitle?.trim() ?? "";
  if (!resolvedTitle) {
    const titleRow = await queryOne<[string]>(
      client,
      `SELECT COALESCE(NULLIF(title, ''), filename) FROM documents WHERE id = $1`,
      [docID],
    );
    resolvedTitle = titleRow ? asString(titleRow[0]).trim() : "";
  }

  const existingRows = await queryRows<[string, number, string, string, string]>(
    client,
    `SELECT id, chunk_index, COALESCE(content_hash, ''), content, COALESCE(header_breadcrumb, '')
     FROM document_chunks
     WHERE document_id = $1
     ORDER BY chunk_index ASC`,
    [docID],
  );

  interface ExistingChunkRef {
    id: string;
    chunkIndex: number;
    hash: string;
  }
  const poolByHash = new Map<string, ExistingChunkRef[]>();
  const allExistingIds = new Set<string>();
  const existingIndexById = new Map<string, number>();

  for (const row of existingRows) {
    const id = asString(row[0]);
    const idx = asNumber(row[1]);
    let hash = asString(row[2]);
    if (!hash) {
      const existingContent = asString(row[3]);
      const existingBreadcrumb = asString(row[4]);
      hash = computeChunkContentHash(
        formatContextualChunkText(resolvedTitle, existingBreadcrumb, existingContent),
      );
    }
    allExistingIds.add(id);
    existingIndexById.set(id, idx);
    const bucket = poolByHash.get(hash) ?? [];
    bucket.push({ id, chunkIndex: idx, hash });
    poolByHash.set(hash, bucket);
  }

  interface PlannedChunk {
    id: string;
    reused: boolean;
    oldIndex: number;
    chunk: Chunk;
    contentHash: string;
    tsvText: string;
  }

  const planned: PlannedChunk[] = [];
  const reusedIds = new Set<string>();

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i]!;
    const contextual = formatContextualChunkText(
      resolvedTitle,
      chunk.header_breadcrumb ?? "",
      chunk.content,
    );
    const contentHash = chunk.content_hash?.trim() || computeChunkContentHash(contextual);
    const tsvText = buildSearchTsvectorText(contextual);

    const bucket = poolByHash.get(contentHash);
    const matched = bucket && bucket.length > 0 ? bucket.shift()! : null;
    if (matched) {
      reusedIds.add(matched.id);
      planned.push({
        id: matched.id,
        reused: true,
        oldIndex: matched.chunkIndex,
        chunk: { ...chunk, chunk_index: i },
        contentHash,
        tsvText,
      });
    } else {
      planned.push({
        id: randomUUID(),
        reused: false,
        oldIndex: -1,
        chunk: { ...chunk, chunk_index: i },
        contentHash,
        tsvText,
      });
    }
  }

  const obsoleteIds = [...allExistingIds].filter((id) => !reusedIds.has(id));
  if (obsoleteIds.length > 0) {
    await client.query(
      `DELETE FROM document_chunks WHERE document_id = $1 AND id = ANY($2::text[])`,
      [docID, obsoleteIds],
    );
  }

  // Avoid UNIQUE(document_id, chunk_index) collisions when any reused chunk moves index
  // or a new chunk takes an index currently held by a reused chunk.
  const needsIndexShift = planned.some(
    (p) => (p.reused && p.oldIndex !== p.chunk.chunk_index) || (!p.reused && [...reusedIds].some((rid) => existingIndexById.get(rid) === p.chunk.chunk_index)),
  );
  if (reusedIds.size > 0 && needsIndexShift) {
    await client.query(
      `UPDATE document_chunks SET chunk_index = -1 - chunk_index WHERE document_id = $1 AND chunk_index >= 0`,
      [docID],
    );
  }

  let reusedCount = 0;
  let insertedCount = 0;
  for (const item of planned) {
    if (item.reused) {
      await client.query(
        `UPDATE document_chunks
         SET chunk_index = $2,
             page = $3,
             start_char = $4,
             token_count = $5,
             header_breadcrumb = $6,
             content_hash = $7,
             content_tsv = to_tsvector('simple', $8),
             embed_error = ''
         WHERE id = $1`,
        [
          item.id,
          item.chunk.chunk_index,
          item.chunk.page,
          item.chunk.start_char,
          item.chunk.token_count,
          item.chunk.header_breadcrumb,
          item.contentHash,
          item.tsvText,
        ],
      );
      reusedCount += 1;
    } else {
      await client.query(
        `INSERT INTO document_chunks (
           id, document_id, chunk_index, content, page, start_char, token_count,
           header_breadcrumb, content_hash, content_tsv, embed_error
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, to_tsvector('simple', $10), '')`,
        [
          item.id,
          docID,
          item.chunk.chunk_index,
          item.chunk.content,
          item.chunk.page,
          item.chunk.start_char,
          item.chunk.token_count,
          item.chunk.header_breadcrumb,
          item.contentHash,
          item.tsvText,
        ],
      );
      insertedCount += 1;
    }
  }

  return { reused: reusedCount, inserted: insertedCount, deleted: obsoleteIds.length };
}

function normalizeSearchOptions(raw?: string[] | SearchOptions): SearchOptions {
  if (!raw) return {};
  if (Array.isArray(raw)) return { page_types: raw };
  return raw;
}

function pathFilterClause(pathFilter: string, args: unknown[]): string {
  const trimmed = pathFilter.trim();
  if (trimmed === "wiki") {
    const hidden = [...WIKI_HIDDEN_SUBDIRS]
      .map((subdir) => `d.relative_path LIKE 'wiki/${subdir}/%'`)
      .join(" OR ");
    return `AND d.source_kind = 'wiki' AND NOT (${hidden}) `;
  }
  if (trimmed === "sources") return "AND d.source_kind != 'wiki' ";
  const clean = trimmed.replace(/^\/+|\/+$/g, "");
  if (clean.startsWith("wiki/")) {
    args.push(clean, `${clean}/%`);
    return `AND d.source_kind = 'wiki' AND (d.relative_path = $${args.length - 1} OR d.relative_path LIKE $${args.length}) `;
  }
  return "";
}

function buildSearchFilterClause(
  pathFilter: string,
  options: SearchOptions,
  args: unknown[],
): string {
  let sql = pathFilterClause(pathFilter, args);
  const archived = options.archived ?? "exclude";
  if (archived === "exclude") {
    sql += "AND COALESCE(d.archived_at, '') = '' ";
  } else if (archived === "only") {
    sql += "AND COALESCE(d.archived_at, '') != '' ";
  }
  if (options.folder && options.folder.trim()) {
    const cleanFolder = options.folder.trim().replace(/^\/+|\/+$/g, "").replace(/^wiki\//, "");
    if (cleanFolder) {
      args.push(`wiki/${cleanFolder}/%`);
      sql += `AND d.relative_path LIKE $${args.length} `;
    }
  }
  if (options.page_types?.length) {
    args.push(options.page_types);
    sql += `AND COALESCE(NULLIF(d.page_type, ''), 'page') = ANY($${args.length}::text[]) `;
  }
  if (options.experience_kinds?.length) {
    args.push(options.experience_kinds);
    sql += `AND d.experience_kind = ANY($${args.length}::text[]) `;
  }
  if (options.statuses?.length) {
    args.push(options.statuses);
    sql += `AND d.page_status = ANY($${args.length}::text[]) `;
  }
  if (options.confidences?.length) {
    args.push(options.confidences);
    sql += `AND d.confidence = ANY($${args.length}::text[]) `;
  }
  const cleanTags = (options.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (cleanTags.length > 0) {
    if (options.tag_mode === "all") {
      args.push(cleanTags, cleanTags.length);
      sql += `AND (SELECT COUNT(DISTINCT lower(t.val)) FROM jsonb_array_elements_text(CASE WHEN COALESCE(d.tags, '') ~ '^\\s*\\[' THEN d.tags::jsonb ELSE '[]'::jsonb END) AS t(val) WHERE lower(t.val) = ANY($${args.length - 1}::text[])) >= $${args.length} `;
    } else {
      args.push(cleanTags);
      sql += `AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN COALESCE(d.tags, '') ~ '^\\s*\\[' THEN d.tags::jsonb ELSE '[]'::jsonb END) AS t(val) WHERE lower(t.val) = ANY($${args.length}::text[])) `;
    }
  }
  if (options.review_overdue) {
    args.push(options.today || todayIsoDate());
    sql += `AND COALESCE(d.archived_at, '') = '' AND COALESCE(d.review_after, '') != '' AND d.review_after < $${args.length} `;
  }
  if (options.updated_after && options.updated_after.trim()) {
    args.push(options.updated_after.trim());
    sql += `AND COALESCE(d.updated_at, '') >= $${args.length} `;
  }
  if (options.updated_before && options.updated_before.trim()) {
    args.push(options.updated_before.trim());
    sql += `AND COALESCE(d.updated_at, '') <= $${args.length} `;
  }
  return sql;
}

const SEARCH_DOC_META_COLS = `
  COALESCE(d.page_type, ''), COALESCE(d.confidence, ''), COALESCE(d.page_status, ''),
  COALESCE(d.experience_kind, ''), COALESCE(d.last_verified, ''), COALESCE(d.review_after, ''),
  COALESCE(d.archived_at, ''), COALESCE(d.symptoms, '[]'),
  COALESCE(d.relative_path, ''), COALESCE(d.tags, '[]'), COALESCE(d.updated_at, ''),
  COALESCE(d.space_id, 'default'), COALESCE(d.metadata, '{}'), COALESCE(d.version, 0),
  COALESCE(d.aliases, '[]')`;

export function extractMetadataDescription(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "{}") return "";
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "";
    const desc = (parsed as Record<string, unknown>).description;
    return typeof desc === "string" ? desc.trim() : "";
  } catch {
    return "";
  }
}

export function scanSearchChunk(row: unknown[]): SearchChunk {
  const pathVal = asString(row[7]);
  const filename = asString(row[5]);
  const storedPageType = asString(row[10]);
  const storedRelPath = asString(row[18]);
  const cleanDir = pathVal.trim().replace(/^\/+|\/+$/g, "");
  const fallbackRel = cleanDir ? (filename ? `${cleanDir}/${filename}` : cleanDir) : filename;
  const aliases = row.length > 24 ? parseStringArrayJson(asString(row[24])) : undefined;
  return {
    document_id: asString(row[0]),
    content: asString(row[1]),
    page: asNumber(row[2]),
    header_breadcrumb: asString(row[3]),
    chunk_index: asNumber(row[4]),
    filename,
    title: asString(row[6]),
    path: pathVal,
    relative_path: storedRelPath || fallbackRel,
    file_type: asString(row[8]),
    score: Number(row[9] ?? 0),
    page_type: storedPageType || wikiPageTypeFromPaths("", pathVal.replace(/^\/+/, "")),
    confidence: asString(row[11]),
    page_status: asString(row[12]),
    experience_kind: asString(row[13]),
    last_verified: asString(row[14]),
    review_after: asString(row[15]),
    archived_at: asString(row[16]),
    symptoms: parseStringArrayJson(asString(row[17])),
    tags: parseStringArrayJson(asString(row[19])),
    updated_at: asUtcTimestamp(row[20]),
    space_id: asString(row[21]) || DEFAULT_SPACE_ID,
    description: extractMetadataDescription(asString(row[22])),
    version: asNumber(row[23]),
    ...(aliases && aliases.length > 0 ? { aliases } : {}),
  };
}

export function mergeSearchResults(
  primary: SearchChunk[],
  extra: SearchChunk[],
  limit: number,
  sort?: SearchSortMode,
): SearchChunk[] {
  const byDoc = new Map<string, { item: SearchChunk; order: number }>();
  for (const item of primary) {
    const existing = byDoc.get(item.document_id);
    if (!existing) {
      byDoc.set(item.document_id, { item: { ...item }, order: byDoc.size });
    } else if (item.score > existing.item.score) {
      existing.item = { ...item };
    }
  }
  for (const item of extra) {
    const existing = byDoc.get(item.document_id);
    if (!existing) {
      byDoc.set(item.document_id, { item: { ...item }, order: byDoc.size });
    } else {
      existing.item = {
        ...existing.item,
        score: Number((existing.item.score + item.score).toFixed(6)),
      };
    }
  }

  const entries = [...byDoc.values()];
  entries.sort((a, b) => {
    if (sort === "updated_desc") {
      const cmp = (b.item.updated_at ?? "").localeCompare(a.item.updated_at ?? "");
      if (cmp !== 0) return cmp;
    } else if (sort === "updated_asc") {
      const cmp = (a.item.updated_at ?? "").localeCompare(b.item.updated_at ?? "");
      if (cmp !== 0) return cmp;
    }
    if (b.item.score !== a.item.score) return b.item.score - a.item.score;
    return a.order - b.order;
  });

  return entries.slice(0, limit).map((entry) => entry.item);
}

function searchSortOrderClause(sort?: SearchSortMode, defaultTieBreak = "chunk_index ASC"): string {
  if (sort === "updated_desc") return `updated_at DESC, score DESC, ${defaultTieBreak}`;
  if (sort === "updated_asc") return `updated_at ASC, score DESC, ${defaultTieBreak}`;
  return `score DESC, ${defaultTieBreak}`;
}

function filterBySearchOptions(results: SearchChunk[], options: SearchOptions): SearchChunk[] {
  let out = results;
  const pageTypes = options.page_types ?? [];
  if (pageTypes.length > 0) {
    const allowed = new Set(pageTypes);
    out = out.filter((item) =>
      allowed.has(item.page_type || wikiPageTypeFromPaths("", item.path.replace(/^\/+/, ""))),
    );
  }
  const cleanTags = (options.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (cleanTags.length > 0) {
    out = out.filter((item) => {
      if (!item.tags) return true;
      const itemTags = new Set(item.tags.map((t) => t.trim().toLowerCase()));
      return options.tag_mode === "all"
        ? cleanTags.every((t) => itemTags.has(t))
        : cleanTags.some((t) => itemTags.has(t));
    });
  }
  return out;
}

export function vectorDistanceSql(column: string, paramIndex: number, dim: number): string {
  if (HNSW_VECTOR_DIMS.has(dim)) {
    return `(${column}::vector(${dim}) <=> $${paramIndex}::vector(${dim}))`;
  }
  if (HNSW_HALFVEC_DIMS.has(dim)) {
    return `(${column}::halfvec(${dim}) <=> $${paramIndex}::halfvec(${dim}))`;
  }
  return `(${column} <=> $${paramIndex}::vector)`;
}

export function chunksRepo(
  pool: Pool,
  spaceScope: string | string[] = DEFAULT_SPACE_ID,
): Omit<
  IndexStore,
  "listWikiGraphEdges" | "buildKnowledgeGraph" | "replaceReferenceEntriesInTx" | "mergeReferenceEntriesInTx" | "listReferenceEntries"
> {
  const spaceIds = Array.isArray(spaceScope)
    ? [...new Set(spaceScope.filter(Boolean))]
    : [spaceScope || DEFAULT_SPACE_ID];
  const primarySpaceId = spaceIds[0] ?? DEFAULT_SPACE_ID;

  function spaceFilterClause(args: unknown[]): string {
    if (spaceIds.length === 0) return "AND 1=0 ";
    args.push(spaceIds);
    return `AND d.space_id = ANY($${args.length}::text[]) `;
  }

  async function searchFTS(query: string, limit: number, pathFilter: string, options: SearchOptions) {
    const tokens = tokenizeSearchQuery(query);
    const requireAll = options.match === "all_terms";
    const exactLike = `%${escapeLike(query)}%`;
    const args: unknown[] = [query, limit, exactLike];

    const tsQueryStr = buildTsqueryFromGroups(tokens.groups, requireAll);
    const groupTsqueries = buildGroupTsqueries(tokens.groups);
    const coverageTerms = buildCoverageTermTsqueries(tokens.flatTerms, 12);
    const tokenMatch = buildTokenGroupMatchSql(tokens.groups, ["dc.content", "d.title"], args, requireAll);

    const exactBoost = `(CASE WHEN d.title ILIKE $3 ESCAPE '\\' THEN 0.8 ELSE 0.0 END) + (CASE WHEN dc.content ILIKE $3 ESCAPE '\\' THEN 0.4 ELSE 0.0 END)`;

    let matchExpr: string;
    let scoreExpr: string;

    if (tsQueryStr) {
      args.push(tsQueryStr);
      const tsqParam = `$${args.length}`;
      const legacyMatchExpr =
        requireAll && tokenMatch.whereSql
          ? tokenMatch.whereSql
          : `(to_tsvector('simple', dc.content) @@ websearch_to_tsquery('simple', $1)
               OR dc.content ILIKE $3 ESCAPE '\\'
               OR d.title ILIKE $3 ESCAPE '\\'
               ${tokenMatch.whereSql ? `OR ${tokenMatch.whereSql}` : ""})`;

      matchExpr = `(
        (dc.content_tsv IS NOT NULL AND dc.content_tsv @@ to_tsquery('simple', ${tsqParam}))
        OR (dc.content_tsv IS NULL AND ${legacyMatchExpr})
      )`;

      const tsvExpr = `COALESCE(dc.content_tsv, to_tsvector('simple', dc.content))`;

      const groupCases: string[] = [];
      for (const gq of groupTsqueries) {
        args.push(gq);
        groupCases.push(`(CASE WHEN ${tsvExpr} @@ to_tsquery('simple', $${args.length}) THEN 1.0 ELSE 0.0 END)`);
      }
      const groupHitSql = groupCases.length > 0 ? `(${groupCases.join(" + ")})` : "0.0";

      let coverageMultiplier = "1.0";
      if (coverageTerms.length > 1) {
        const termCases: string[] = [];
        for (const tq of coverageTerms) {
          args.push(tq);
          termCases.push(`(CASE WHEN ${tsvExpr} @@ to_tsquery('simple', $${args.length}) THEN 1.0 ELSE 0.0 END)`);
        }
        coverageMultiplier = `(0.2 + 0.8 * ((${termCases.join(" + ")}) / ${coverageTerms.length}.0))`;
      }

      scoreExpr = `(${exactBoost} + ((${groupHitSql} * 0.25 + ts_rank_cd(${tsvExpr}, to_tsquery('simple', ${tsqParam}))) * ${coverageMultiplier}))`;
    } else {
      matchExpr = `(dc.content ILIKE $3 ESCAPE '\\' OR d.title ILIKE $3 ESCAPE '\\')`;
      scoreExpr = `(${exactBoost} + similarity(dc.content, $1))`;
    }

    const spaceSql = spaceFilterClause(args);
    const filterSql = buildSearchFilterClause(pathFilter, options, args);
    const orderSql = searchSortOrderClause(options.sort, "chunk_index ASC");

    const selectCols = `
        d.id AS document_id, dc.content AS content, dc.page AS page,
        dc.header_breadcrumb AS header_breadcrumb, dc.chunk_index AS chunk_index,
        d.filename AS filename, d.title AS title, d.path AS path, d.file_type AS file_type,
        ${scoreExpr} AS score,
        COALESCE(d.page_type, '') AS page_type, COALESCE(d.confidence, '') AS confidence,
        COALESCE(d.page_status, '') AS page_status, COALESCE(d.experience_kind, '') AS experience_kind,
        COALESCE(d.last_verified, '') AS last_verified, COALESCE(d.review_after, '') AS review_after,
        COALESCE(d.archived_at, '') AS archived_at, COALESCE(d.symptoms, '[]') AS symptoms,
        COALESCE(d.relative_path, '') AS relative_path, COALESCE(d.tags, '[]') AS tags,
        COALESCE(d.updated_at, '') AS updated_at, COALESCE(d.space_id, 'default') AS space_id,
        COALESCE(d.metadata, '{}') AS metadata, COALESCE(d.version, 0) AS version,
        COALESCE(d.aliases, '[]') AS aliases`;

    const whereBody = `
      FROM document_chunks dc
      JOIN documents d ON dc.document_id = d.id
      WHERE d.status != 'failed' AND COALESCE(d.deleted_at, '') = ''
        ${spaceSql}
        AND ${matchExpr} ${filterSql}`;

    const sql =
      options.group_by === "chunk"
        ? `SELECT ${selectCols} ${whereBody} ORDER BY ${orderSql} LIMIT $2`
        : `WITH ranked AS (
             SELECT ${selectCols},
               ROW_NUMBER() OVER (
                 PARTITION BY d.id
                 ORDER BY ${scoreExpr} DESC, dc.chunk_index ASC
               ) AS rn
             ${whereBody}
           )
           SELECT document_id, content, page, header_breadcrumb, chunk_index,
             filename, title, path, file_type, score,
             page_type, confidence, page_status, experience_kind,
             last_verified, review_after, archived_at, symptoms,
             relative_path, tags, updated_at, space_id, metadata, version, aliases
           FROM ranked
           WHERE rn = 1
           ORDER BY ${orderSql}
           LIMIT $2`;

    const rows = await queryRows(pool, sql, args);
    return rows.map(scanSearchChunk);
  }

  async function searchLIKE(query: string, limit: number, pathFilter: string, options: SearchOptions) {
    const tokens = tokenizeSearchQuery(query);
    const requireAll = options.match === "all_terms";
    const exactLike = `%${escapeLike(query)}%`;
    const args: unknown[] = [limit, exactLike];
    const tokenMatch = buildTokenGroupMatchSql(tokens.groups, ["dc.content", "d.title"], args, requireAll);
    const exactBoost = `(CASE WHEN d.title ILIKE $2 ESCAPE '\\' THEN 0.8 ELSE 0.0 END) + (CASE WHEN dc.content ILIKE $2 ESCAPE '\\' THEN 0.4 ELSE 0.0 END)`;
    const scoreExpr = tokenMatch.whereSql ? `(${exactBoost} + (${tokenMatch.groupHitExpr}) * 0.2)` : exactBoost;
    const matchExpr =
      requireAll && tokenMatch.whereSql
        ? tokenMatch.whereSql
        : `(dc.content ILIKE $2 ESCAPE '\\' OR d.title ILIKE $2 ESCAPE '\\' ${tokenMatch.whereSql ? `OR ${tokenMatch.whereSql}` : ""})`;
    let sql = `
      SELECT d.id, dc.content, dc.page, dc.header_breadcrumb, dc.chunk_index,
        d.filename, d.title, d.path, d.file_type, ${scoreExpr} AS score,
        ${SEARCH_DOC_META_COLS}
      FROM document_chunks dc
      JOIN documents d ON dc.document_id = d.id
      WHERE ${matchExpr} AND d.status != 'failed' AND COALESCE(d.deleted_at, '') = '' `;
    sql += spaceFilterClause(args);
    sql += buildSearchFilterClause(pathFilter, options, args);
    sql += `ORDER BY ${options.sort === "updated_desc" ? "d.updated_at DESC, score DESC" : options.sort === "updated_asc" ? "d.updated_at ASC, score DESC" : "score DESC"} LIMIT $1`;
    const rows = await queryRows(pool, sql, args);
    return rows.map(scanSearchChunk);
  }

  async function searchMetadata(query: string, limit: number, pathFilter: string, options: SearchOptions) {
    const tokens = tokenizeSearchQuery(query);
    const requireAll = options.match === "all_terms";
    const exactLike = `%${escapeLike(query)}%`;
    const args: unknown[] = [query, limit, exactLike];
    // Keep bare d.aliases and d.symptoms (NOT NULL DEFAULT '[]') so PG can use gin_trgm_ops indexes.
    const metaCols = [
      "d.filename",
      "d.title",
      "d.path",
      "COALESCE(d.relative_path, '')",
      "d.aliases",
      "d.symptoms",
      "COALESCE(d.tags, '[]')",
      "COALESCE(d.metadata, '{}')",
    ];
    const tokenMatch = buildTokenGroupMatchSql(tokens.groups, metaCols, args, requireAll);
    const groupScore = tokenMatch.whereSql ? `(${tokenMatch.groupHitExpr}) * 0.3` : "0.0";
    const matchExpr =
      requireAll && tokenMatch.whereSql
        ? tokenMatch.whereSql
        : `(d.filename ILIKE $3 ESCAPE '\\'
             OR d.title ILIKE $3 ESCAPE '\\'
             OR d.path ILIKE $3 ESCAPE '\\'
             OR COALESCE(d.relative_path, '') ILIKE $3 ESCAPE '\\'
             OR d.aliases ILIKE $3 ESCAPE '\\'
             OR d.symptoms ILIKE $3 ESCAPE '\\'
             OR COALESCE(d.tags, '[]') ILIKE $3 ESCAPE '\\'
             OR COALESCE(d.metadata, '{}') ILIKE $3 ESCAPE '\\'
             ${tokenMatch.whereSql ? `OR ${tokenMatch.whereSql}` : ""})`;
    const metaBoost = `(
      (CASE WHEN lower(d.title) = lower($1) THEN 1.5 WHEN d.title ILIKE $3 ESCAPE '\\' THEN 0.9 ELSE 0.0 END)
      + (CASE WHEN d.aliases ILIKE $3 ESCAPE '\\' THEN 0.8 ELSE 0.0 END)
      + (CASE WHEN d.symptoms ILIKE $3 ESCAPE '\\' THEN 0.8 ELSE 0.0 END)
      + (CASE WHEN d.filename ILIKE $3 ESCAPE '\\' OR COALESCE(d.relative_path, '') ILIKE $3 ESCAPE '\\' THEN 0.6 ELSE 0.0 END)
      + (CASE WHEN COALESCE(d.tags, '[]') ILIKE $3 ESCAPE '\\' THEN 0.5 ELSE 0.0 END)
      + ${groupScore}
    )`;
    let sql = `
      SELECT d.id, COALESCE(SUBSTR(d.content, 1, 300), ''), 0, '', 0,
        d.filename, d.title, d.path, d.file_type,
        ${metaBoost} AS score,
        ${SEARCH_DOC_META_COLS}
      FROM documents d
      WHERE d.status != 'failed' AND COALESCE(d.deleted_at, '') = ''
        AND ${matchExpr} `;
    sql += spaceFilterClause(args);
    sql += buildSearchFilterClause(pathFilter, options, args);
    sql += `ORDER BY ${options.sort === "updated_desc" ? "d.updated_at DESC, score DESC" : options.sort === "updated_asc" ? "d.updated_at ASC, score DESC" : "score DESC, d.updated_at DESC"} LIMIT $2`;
    const rows = await queryRows(pool, sql, args);
    return rows.map(scanSearchChunk);
  }

  async function searchExactDocuments(
    query: string,
    limit: number,
    pathFilter: string,
    options: SearchOptions,
    mode: "phrase" | "regex",
  ): Promise<SearchChunk[]> {
    const caseSensitive = Boolean(options.case_sensitive);
    let args: unknown[];
    let matchSql: string;
    let scoreSql: string;
    if (mode === "regex") {
      validateSearchRegex(query);
      const op = caseSensitive ? "~" : "~*";
      args = [query, limit];
      matchSql = `(d.content ${op} $1 OR d.title ${op} $1 OR COALESCE(d.aliases, '[]') ${op} $1 OR COALESCE(d.symptoms, '[]') ${op} $1 OR COALESCE(d.tags, '[]') ${op} $1 OR COALESCE(d.relative_path, '') ${op} $1)`;
      scoreSql = `(CASE WHEN d.title ${op} $1 THEN 2.0 WHEN COALESCE(d.aliases, '[]') ${op} $1 OR COALESCE(d.symptoms, '[]') ${op} $1 OR COALESCE(d.tags, '[]') ${op} $1 OR COALESCE(d.relative_path, '') ${op} $1 THEN 1.5 ELSE 1.0 END)`;
    } else {
      const op = caseSensitive ? "LIKE" : "ILIKE";
      args = [`%${escapeLike(query)}%`, limit];
      matchSql = `(d.content ${op} $1 ESCAPE '\\' OR d.title ${op} $1 ESCAPE '\\' OR COALESCE(d.aliases, '[]') ${op} $1 ESCAPE '\\' OR COALESCE(d.symptoms, '[]') ${op} $1 ESCAPE '\\' OR COALESCE(d.tags, '[]') ${op} $1 ESCAPE '\\' OR COALESCE(d.relative_path, '') ${op} $1 ESCAPE '\\')`;
      scoreSql = `(CASE WHEN d.title ${op} $1 ESCAPE '\\' THEN 2.0 WHEN COALESCE(d.aliases, '[]') ${op} $1 ESCAPE '\\' OR COALESCE(d.symptoms, '[]') ${op} $1 ESCAPE '\\' OR COALESCE(d.tags, '[]') ${op} $1 ESCAPE '\\' OR COALESCE(d.relative_path, '') ${op} $1 ESCAPE '\\' THEN 1.5 ELSE 1.0 END)`;
    }
    let sql = `
      SELECT d.id, COALESCE(d.content, ''), 0, '', 0,
        d.filename, d.title, d.path, d.file_type,
        ${scoreSql} AS score,
        ${SEARCH_DOC_META_COLS}
      FROM documents d
      WHERE d.status != 'failed' AND COALESCE(d.deleted_at, '') = ''
        AND ${matchSql} `;
    sql += spaceFilterClause(args);
    sql += buildSearchFilterClause(pathFilter, options, args);
    sql += `ORDER BY ${options.sort === "updated_desc" ? "d.updated_at DESC, score DESC" : options.sort === "updated_asc" ? "d.updated_at ASC, score DESC" : "score DESC, d.updated_at DESC"} LIMIT $2`;
    const rows = await queryRows(pool, sql, args);
    return rows.map((row) => {
      const chunk = scanSearchChunk(row);
      const matchedLines = extractMatchedLines(chunk.content, query, mode, caseSensitive);
      return {
        ...chunk,
        match_type: mode,
        matched_lines: matchedLines,
      };
    });
  }

  return {
    async storeChunks(docID: string, chunks: Chunk[]): Promise<void> {
      if (typeof pool.connect === "function") {
        await withTransaction(pool, async (client) => {
          await replaceChunksInTx(client, docID, chunks);
        });
      } else {
        await replaceChunksInTx(pool, docID, chunks);
      }
    },

    async deleteChunks(docID: string): Promise<void> {
      await exec(pool, "DELETE FROM document_chunks WHERE document_id = $1", [docID]);
    },

    async searchChunks(
      query: string,
      limit: number,
      pathFilter: string,
      rawOptions?: string[] | SearchOptions,
    ): Promise<SearchChunk[]> {
      const trimmed = query.trim();
      if (!trimmed || limit <= 0) return [];
      const options = normalizeSearchOptions(rawOptions);
      if (options.match === "phrase" || options.match === "regex") {
        const exact = await searchExactDocuments(trimmed, limit, pathFilter, options, options.match);
        return filterBySearchOptions(exact, options);
      }

      const candidateLimit = Math.min(Math.max(limit * 2, 20), 200);
      let ftsError: unknown = null;
      const [ftsResults, metadata] = await Promise.all([
        searchFTS(trimmed, candidateLimit, pathFilter, options).catch((error) => {
          ftsError = error;
          return [] as SearchChunk[];
        }),
        searchMetadata(trimmed, candidateLimit, pathFilter, options),
      ]);

      let primaryResults = ftsResults;
      if (ftsError) {
        try {
          primaryResults = await searchLIKE(trimmed, candidateLimit, pathFilter, options);
        } catch {
          throw ftsError;
        }
      }

      const results = mergeSearchResults(primaryResults, metadata, limit, options.sort);
      return filterBySearchOptions(results, options);
    },

    async deleteReferences(sourceDocID: string): Promise<void> {
      await exec(pool, "DELETE FROM document_references WHERE source_document_id = $1", [sourceDocID]);
    },

    async upsertReference(sourceID: string, targetID: string, refType: string, page: number | null): Promise<void> {
      await exec(
        pool,
        `INSERT INTO document_references (id, source_document_id, target_document_id, reference_type, page)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (source_document_id, target_document_id, reference_type)
         DO UPDATE SET page = EXCLUDED.page`,
        [randomUUID(), sourceID, targetID, refType, page],
      );
    },

    async replaceReferencesInTx(sourceDocID: string, edges): Promise<void> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("DELETE FROM document_references WHERE source_document_id = $1", [sourceDocID]);
        for (const edge of edges) {
          await client.query(
            `INSERT INTO document_references (id, source_document_id, target_document_id, reference_type, page)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (source_document_id, target_document_id, reference_type)
             DO UPDATE SET page = EXCLUDED.page`,
            [randomUUID(), edge.source_id, edge.target_id, edge.ref_type, edge.page],
          );
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },

    async getBacklinks(docID: string) {
      const rows = await queryRows(
        pool,
        `SELECT d.id, d.space_id, d.path, d.filename, d.title, dr.reference_type
         FROM document_references dr
         JOIN documents d ON dr.source_document_id = d.id
         WHERE dr.target_document_id = $1 AND d.space_id = $2
           AND d.status != 'failed' AND COALESCE(d.deleted_at, '') = ''
         ORDER BY d.path, d.filename`,
        [docID, primarySpaceId],
      );
      return rows.map((row) => ({
        document_id: asString(row[0]),
        space_id: asString(row[1]),
        path: asString(row[2]),
        filename: asString(row[3]),
        title: asString(row[4]),
        reference_type: asString(row[5]),
        page: 0,
      }));
    },

    async getForwardReferences(docID: string) {
      const rows = await queryRows(
        pool,
        `SELECT d.id, d.space_id, d.filename, d.title, d.path, dr.reference_type, dr.page
         FROM document_references dr
         JOIN documents src ON dr.source_document_id = src.id AND src.space_id = $2
         JOIN documents d ON dr.target_document_id = d.id
         WHERE dr.source_document_id = $1 AND d.status != 'failed' AND COALESCE(d.deleted_at, '') = ''
           AND (
             d.space_id = $2
             OR EXISTS (
               SELECT 1 FROM space_mounts m
               JOIN spaces ts ON ts.id = m.target_space_id
               WHERE m.space_id = $2 AND m.target_space_id = d.space_id AND ts.kind = 'shared'
             )
           )
         ORDER BY dr.reference_type, d.path, d.filename`,
        [docID, primarySpaceId],
      );
      return rows.map((row) => ({
        document_id: asString(row[0]),
        space_id: asString(row[1]),
        filename: asString(row[2]),
        title: asString(row[3]),
        path: asString(row[4]),
        reference_type: asString(row[5]),
        page: asNumber(row[6]),
      }));
    },

    async findUncitedSources() {
      const rows = await queryRows(
        pool,
        `SELECT d.filename, d.title, d.path, d.file_type
         FROM documents d
         WHERE d.space_id = $1 AND d.source_kind != 'wiki' AND d.status != 'failed' AND COALESCE(d.deleted_at, '') = ''
           AND NOT EXISTS (
             SELECT 1 FROM document_references dr
             WHERE dr.target_document_id = d.id AND dr.reference_type = 'cites'
           )
         ORDER BY d.filename`,
        [primarySpaceId],
      );
      return rows.map((row) => ({
        filename: asString(row[0]),
        title: asString(row[1]),
        path: asString(row[2]),
        file_type: asString(row[3]),
      }));
    },

    async findStalePages() {
      const rows = await queryRows(
        pool,
        `SELECT d.filename, d.title, d.path, d.stale_since
         FROM documents d
         WHERE d.space_id = $1 AND d.status != 'failed' AND COALESCE(d.deleted_at, '') = '' AND COALESCE(d.archived_at, '') = '' AND d.stale_since IS NOT NULL
         ORDER BY d.stale_since DESC`,
        [primarySpaceId],
      );
      return rows.map((row) => ({
        filename: asString(row[0]),
        title: asString(row[1]),
        path: asString(row[2]),
        stale_since: asUtcTimestamp(row[3]),
      }));
    },

    async propagateStaleness(docID: string): Promise<void> {
      await exec(
        pool,
        `UPDATE documents SET stale_since = to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS')
         WHERE id IN (
           SELECT source_document_id FROM document_references
           WHERE target_document_id = $1 AND reference_type = 'links_to'
         ) AND stale_since IS NULL AND COALESCE(deleted_at, '') = ''`,
        [docID],
      );
    },

    async storeChunkEmbeddings(embeddings) {
      if (embeddings.length === 0) return;
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const cleanedModelDims = new Set<string>();
        for (const item of embeddings) {
          const dim = item.dim > 0 ? item.dim : item.embedding.length;
          const targetSpace = item.space_id || primarySpaceId;
          const pairKey = `${targetSpace}\0${item.model}\0${dim}`;
          if (!cleanedModelDims.has(pairKey) && dim > 0) {
            cleanedModelDims.add(pairKey);
            await client.query(
              `DELETE FROM chunk_embeddings WHERE space_id = $1 AND model = $2 AND dim != $3`,
              [targetSpace, item.model, dim],
            );
          }
          const insertRes = await client.query(
            `INSERT INTO chunk_embeddings (chunk_id, space_id, model, dim, embedding)
             SELECT
               dc.id,
               COALESCE(d.space_id, $5),
               $2,
               $3,
               $4::vector
             FROM document_chunks dc
             LEFT JOIN documents d ON d.id = dc.document_id
             WHERE dc.id = $1
             ON CONFLICT (chunk_id, model) DO UPDATE
             SET space_id = EXCLUDED.space_id,
               dim = EXCLUDED.dim,
               embedding = EXCLUDED.embedding,
               created_at = to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS')`,
            [item.chunk_id, item.model, dim, formatVector(item.embedding), targetSpace],
          );
          if ((insertRes.rowCount ?? 0) > 0) {
            await client.query(
              `UPDATE document_chunks SET embed_error = '' WHERE id = $1 AND embed_error != ''`,
              [item.chunk_id],
            );
          }
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },

    async searchVector(vector, model, limit, pathFilter, rawOptions) {
      if (vector.length === 0 || limit <= 0 || spaceIds.length === 0) return [];
      const options = normalizeSearchOptions(rawOptions);
      const dim = Math.floor(vector.length);
      const distExpr = vectorDistanceSql("ce.embedding", 1, dim);
      const args: unknown[] = [formatVector(vector), model, limit, spaceIds];
      const ceSpaceSql = `AND ce.space_id = ANY($4::text[]) AND ce.dim = ${dim} `;
      const docSpaceSql = `AND d.space_id = ANY($4::text[]) `;
      const filterSql = buildSearchFilterClause(pathFilter, options, args);
      let minCosineSql = "";
      if (typeof options.min_cosine === "number" && Number.isFinite(options.min_cosine) && options.min_cosine > 0) {
        const maxDistance = Math.max(0, Number((1 - Math.min(1, options.min_cosine)).toFixed(6)));
        args.push(maxDistance);
        minCosineSql = `AND ${distExpr} <= $${args.length} `;
      }
      const orderSql = searchSortOrderClause(options.sort, "chunk_index ASC");

      const selectCols = `
          d.id AS document_id, dc.content AS content, dc.page AS page,
          dc.header_breadcrumb AS header_breadcrumb, dc.chunk_index AS chunk_index,
          d.filename AS filename, d.title AS title, d.path AS path, d.file_type AS file_type,
          (1 - ${distExpr}) AS score,
          COALESCE(d.page_type, '') AS page_type, COALESCE(d.confidence, '') AS confidence,
          COALESCE(d.page_status, '') AS page_status, COALESCE(d.experience_kind, '') AS experience_kind,
          COALESCE(d.last_verified, '') AS last_verified, COALESCE(d.review_after, '') AS review_after,
          COALESCE(d.archived_at, '') AS archived_at, COALESCE(d.symptoms, '[]') AS symptoms,
          COALESCE(d.relative_path, '') AS relative_path, COALESCE(d.tags, '[]') AS tags,
          COALESCE(d.updated_at, '') AS updated_at, COALESCE(d.space_id, 'default') AS space_id,
          COALESCE(d.metadata, '{}') AS metadata, COALESCE(d.version, 0) AS version,
          COALESCE(d.aliases, '[]') AS aliases`;

      const whereBody = `
        FROM chunk_embeddings ce
        JOIN document_chunks dc ON dc.id = ce.chunk_id
        JOIN documents d ON dc.document_id = d.id
        WHERE ce.model = $2 ${ceSpaceSql}${docSpaceSql}
          AND d.status != 'failed' AND COALESCE(d.deleted_at, '') = '' ${filterSql}${minCosineSql}`;

      let sql: string;
      if (options.group_by === "chunk") {
        sql = `SELECT ${selectCols} ${whereBody} ORDER BY ${distExpr} ASC LIMIT $3`;
      } else {
        const topK = Math.min(500, Math.max(limit * 6, 60));
        args.push(topK);
        const topKParam = `$${args.length}`;
        sql = `WITH candidates AS (
                 SELECT ${selectCols}, ${distExpr} AS dist
                 ${whereBody}
                 ORDER BY ${distExpr} ASC
                 LIMIT ${topKParam}
               ),
               ranked AS (
                 SELECT *,
                   ROW_NUMBER() OVER (
                     PARTITION BY document_id
                     ORDER BY dist ASC, chunk_index ASC
                   ) AS rn
                 FROM candidates
               )
               SELECT document_id, content, page, header_breadcrumb, chunk_index,
                 filename, title, path, file_type, score,
                 page_type, confidence, page_status, experience_kind,
                 last_verified, review_after, archived_at, symptoms,
                 relative_path, tags, updated_at, space_id, metadata, version, aliases
               FROM ranked
               WHERE rn = 1
               ORDER BY ${orderSql}
               LIMIT $3`;
      }

      const rows = await queryRows(pool, sql, args);
      return filterBySearchOptions(rows.map(scanSearchChunk), options);
    },

    async chunksMissingEmbedding(model, limit, expectedDim = 0) {
      if (limit <= 0) return [];
      const args: unknown[] = [model, limit, primarySpaceId];
      let missingCond = `ce.chunk_id IS NULL`;
      if (typeof expectedDim === "number" && Number.isFinite(expectedDim) && expectedDim > 0) {
        args.push(Math.floor(expectedDim));
        missingCond = `(ce.chunk_id IS NULL OR ce.dim != $${args.length})`;
      }
      const rows = await queryRows(
        pool,
        `SELECT dc.id, dc.document_id, dc.chunk_index, dc.content, dc.page, dc.start_char,
          dc.token_count, dc.header_breadcrumb, COALESCE(dc.content_hash, ''),
          COALESCE(NULLIF(d.title, ''), d.filename)
         FROM document_chunks dc
         JOIN documents d ON dc.document_id = d.id
         LEFT JOIN chunk_embeddings ce ON ce.chunk_id = dc.id AND ce.model = $1
         WHERE d.space_id = $3
           AND COALESCE(dc.embed_error, '') = ''
           AND ${missingCond}
           AND d.status != 'failed'
           AND COALESCE(d.deleted_at, '') = ''
         ORDER BY dc.document_id, dc.chunk_index
         LIMIT $2`,
        args,
      );
      return rows.map((row) => ({
        id: asString(row[0]),
        document_id: asString(row[1]),
        chunk_index: asNumber(row[2]),
        content: asString(row[3]),
        page: asNumber(row[4]),
        start_char: asNumber(row[5]),
        token_count: asNumber(row[6]),
        header_breadcrumb: asString(row[7]),
        content_hash: asString(row[8]),
        document_title: asString(row[9]),
      }));
    },

    async markChunkEmbedError(chunkID: string, error: string): Promise<void> {
      await exec(
        pool,
        `UPDATE document_chunks SET embed_error = $2 WHERE id = $1`,
        [chunkID, error.slice(0, 500)],
      );
    },

    async findSimilarDocumentsByVector(
      model: string,
      options: FindSimilarDocumentsOptions = {},
    ): Promise<SimilarDocumentsVectorResult> {
      const cleanModel = model.trim();
      if (!cleanModel) return { pairs: [], embeddedDocs: 0 };
      const minCosine =
        typeof options.minCosine === "number" && Number.isFinite(options.minCosine)
          ? Math.max(0, Math.min(1, options.minCosine))
          : 0.78;
      const limit =
        typeof options.limit === "number" && Number.isFinite(options.limit) && options.limit > 0
          ? Math.floor(options.limit)
          : 50;

      const hidden = [...WIKI_HIDDEN_SUBDIRS]
        .map((subdir) => `d.relative_path LIKE 'wiki/${subdir}/%'`)
        .join(" OR ");
      const wikiActiveClause = `d.status != 'failed' AND COALESCE(d.deleted_at, '') = '' AND COALESCE(d.archived_at, '') = '' AND d.source_kind = 'wiki' AND NOT (${hidden})`;

      const countArgs: unknown[] = [cleanModel];
      const countSpaceSql = spaceFilterClause(countArgs);
      const countCeSpaceSql =
        spaceIds.length === 1 ? `ce.space_id = $2` : `ce.space_id = ANY($2::text[])`;
      const countRows = await queryRows(
        pool,
        `SELECT COUNT(DISTINCT d.id)
         FROM chunk_embeddings ce
         JOIN document_chunks dc ON dc.id = ce.chunk_id
         JOIN documents d ON dc.document_id = d.id
         WHERE ce.model = $1 AND ${countCeSpaceSql} AND ${wikiActiveClause} ${countSpaceSql}`,
        countArgs,
      );
      const embeddedDocs = countRows[0] ? asNumber(countRows[0][0]) : 0;
      if (embeddedDocs < 2) {
        return { pairs: [], embeddedDocs };
      }

      const args: unknown[] = [cleanModel, minCosine, limit];
      const spaceSql = spaceFilterClause(args);
      const ceSpaceSql =
        spaceIds.length === 1 ? `ce.space_id = $4` : `ce.space_id = ANY($4::text[])`;
      const targetIds = (options.documentIds ?? []).map((id) => id.trim()).filter(Boolean);
      let targetSql = "";
      if (targetIds.length > 0) {
        args.push(targetIds);
        targetSql = `AND (a.doc_id = ANY($${args.length}::text[]) OR b.doc_id = ANY($${args.length}::text[]))`;
      }

      const rows = await queryRows(
        pool,
        `WITH doc_vecs AS (
           SELECT d.id AS doc_id,
             COALESCE(d.relative_path, '') AS relative_path,
             COALESCE(NULLIF(d.title, ''), d.filename) AS title,
             AVG(ce.embedding) AS embedding
           FROM chunk_embeddings ce
           JOIN document_chunks dc ON dc.id = ce.chunk_id
           JOIN documents d ON dc.document_id = d.id
           WHERE ce.model = $1 AND ${ceSpaceSql} AND ${wikiActiveClause} ${spaceSql}
           GROUP BY d.id, d.relative_path, d.title, d.filename
         )
         SELECT
           a.doc_id, a.relative_path, a.title,
           b.doc_id, b.relative_path, b.title,
           (1 - (a.embedding <=> b.embedding)) AS score
         FROM doc_vecs a
         JOIN doc_vecs b ON a.doc_id < b.doc_id
         WHERE (1 - (a.embedding <=> b.embedding)) >= $2 ${targetSql}
         ORDER BY score DESC, a.relative_path ASC, b.relative_path ASC
         LIMIT $3`,
        args,
      );

      const pairs: SimilarDocumentPair[] = rows.map((row) => {
        const docAId = asString(row[0]);
        const pathA = asString(row[1]);
        const titleA = asString(row[2]);
        const docBId = asString(row[3]);
        const pathB = asString(row[4]);
        const titleB = asString(row[5]);
        const score = Number(row[6] ?? 0);
        if (pathA > pathB) {
          return {
            doc_a_id: docBId,
            path_a: pathB,
            title_a: titleB,
            doc_b_id: docAId,
            path_b: pathA,
            title_b: titleA,
            score,
          };
        }
        return {
          doc_a_id: docAId,
          path_a: pathA,
          title_a: titleA,
          doc_b_id: docBId,
          path_b: pathB,
          title_b: titleB,
          score,
        };
      });
      return { pairs, embeddedDocs };
    },
  };
}

export function formatVector(vector: number[]): string {
  return `[${vector.map((value) => Number(value).toString()).join(",")}]`;
}
