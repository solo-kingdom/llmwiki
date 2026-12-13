import path from "node:path";
import { loadEmbeddingSettings } from "../llm/embeddings.js";
import type { Store } from "../store/interfaces.js";
import type { Document, SearchChunk } from "../store/types.js";
import { stripYamlFrontmatter } from "./chunker.js";

export const DEFAULT_SIMILAR_MIN_COSINE = 0.78;
const DEFAULT_SIMILAR_MIN_KEYWORD_SCORE = 0.3;

export interface SimilarWikiPair {
  pathA: string;
  titleA: string;
  pathB: string;
  titleB: string;
  score: number;
  method: "vector" | "keyword";
}

export interface FindSimilarWikiPairsOptions {
  /** Pre-loaded wiki docs to avoid duplicate listDocuments calls. */
  wikiDocs?: Document[];
  /** Subset of candidate docs to inspect (e.g. single target page). */
  candidates?: Document[];
  /** Maximum number of pairs to return. */
  limit?: number;
  /** Minimum cosine similarity when using stored chunk_embeddings. */
  minCosine?: number;
  /** Minimum keyword score when falling back to searchChunks. */
  minKeywordScore?: number;
}

function titleForPath(relativePath: string, docs: Document[]): string {
  for (const doc of docs) {
    if (doc.relative_path === relativePath) return doc.title || doc.filename;
  }
  return path.posix.basename(relativePath);
}

function resolveResultRelativePath(result: SearchChunk): string {
  if (result.relative_path && result.relative_path.trim()) {
    return result.relative_path.trim().replace(/^\/+/, "");
  }
  const cleanDir = (result.path ?? "").trim().replace(/^\/+|\/+$/g, "");
  const cleanFile = (result.filename ?? "").trim().replace(/^\/+/, "");
  if (!cleanDir) return cleanFile;
  if (!cleanFile || cleanDir === cleanFile || cleanDir.endsWith(`/${cleanFile}`)) {
    return cleanDir;
  }
  return `${cleanDir}/${cleanFile}`;
}

async function loadWikiDocsWithContent(db: Store): Promise<Document[]> {
  const all =
    typeof db.listDocumentsWithContent === "function"
      ? await db.listDocumentsWithContent()
      : await db.listDocuments();
  return all.filter((doc) => doc.source_kind === "wiki");
}

/**
 * Find semantically or lexically similar wiki page pairs.
 * Prefers in-database vector similarity over stored `chunk_embeddings` (zero embedding API calls)
 * and transparently falls back to keyword `searchChunks` when embeddings are unconfigured or missing.
 */
export async function findSimilarWikiPairs(
  db: Store,
  options: FindSimilarWikiPairsOptions = {},
): Promise<SimilarWikiPair[]> {
  const limit = options.limit && options.limit > 0 ? Math.floor(options.limit) : 50;
  const minCosine = options.minCosine ?? DEFAULT_SIMILAR_MIN_COSINE;
  const minKeywordScore = options.minKeywordScore ?? DEFAULT_SIMILAR_MIN_KEYWORD_SCORE;

  if (typeof db.findSimilarDocumentsByVector === "function" && typeof db.getConfig === "function") {
    try {
      const settings = await loadEmbeddingSettings(db);
      const documentIds = options.candidates?.map((doc) => doc.id).filter(Boolean);
      const res = await db.findSimilarDocumentsByVector(settings.model, {
        minCosine,
        limit,
        ...(documentIds && documentIds.length > 0 ? { documentIds } : {}),
      });
      if (res.embeddedDocs >= 2) {
        return res.pairs.map((pair) => ({
          pathA: pair.path_a,
          titleA: pair.title_a || path.posix.basename(pair.path_a),
          pathB: pair.path_b,
          titleB: pair.title_b || path.posix.basename(pair.path_b),
          score: pair.score,
          method: "vector" as const,
        }));
      }
    } catch {
      // Embedding unconfigured or vector query unavailable: fall back to keyword scan below.
    }
  }

  let wikiDocs = options.wikiDocs ?? (await loadWikiDocsWithContent(db));
  if (wikiDocs.length === 0) return [];
  let candidates = options.candidates ?? wikiDocs;

  // Guard against callers that passed metadata-only rows from listDocuments() (content === "").
  if (
    candidates.length > 0 &&
    candidates.every((doc) => !doc.content?.trim()) &&
    typeof db.listDocumentsWithContent === "function"
  ) {
    const loaded = await loadWikiDocsWithContent(db);
    const byId = new Map(loaded.map((doc) => [doc.id, doc]));
    const byPath = new Map(loaded.map((doc) => [doc.relative_path, doc]));
    const hydrate = (doc: Document): Document =>
      byId.get(doc.id) ?? byPath.get(doc.relative_path) ?? doc;
    wikiDocs = wikiDocs.map(hydrate);
    candidates = options.candidates ? options.candidates.map(hydrate) : wikiDocs;
  }

  const pairs: SimilarWikiPair[] = [];
  const seen = new Set<string>();
  for (const doc of candidates) {
    const { body } = stripYamlFrontmatter(doc.content ?? "");
    let query = (body || doc.content || "").trim();
    if ([...query].length > 500) query = [...query].slice(0, 500).join("");
    if (!query) continue;
    let results;
    try {
      results = await db.searchChunks(query, 5, "wiki");
    } catch {
      continue;
    }
    for (const result of results) {
      const resultPath = resolveResultRelativePath(result);
      if (
        !resultPath ||
        (doc.id && result.document_id && result.document_id === doc.id) ||
        resultPath === doc.relative_path ||
        result.score < minKeywordScore
      ) {
        continue;
      }
      let a = doc.relative_path;
      let b = resultPath;
      if (a > b) [a, b] = [b, a];
      const key = `${a}|${b}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({
        pathA: a,
        titleA: titleForPath(a, wikiDocs),
        pathB: b,
        titleB: titleForPath(b, wikiDocs),
        score: result.score,
        method: "keyword",
      });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  return pairs.slice(0, limit);
}
