import { formatContextualChunkText } from "../engine/chunker.js";
import { logger } from "../logger.js";
import { scopedStore, type Store } from "../store/interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type Chunk,
  type ChunkEmbedding,
  type MirrorEmbedding,
  type MirrorEmbeddingCandidate,
} from "../store/types.js";
import { LLMRequestError, type Client } from "./client.js";
import { embeddingClient } from "./embeddings.js";
import type { EmbeddingSettings } from "./types.js";

export const DEFAULT_EMBED_BATCH_SIZE = 32;
export const MAX_CHUNK_EMBED_CHARS = 8_000;

export interface BackfillBatchProgress {
  spaceId: string;
  batchCount: number;
  spaceTotal: number;
  grandTotal: number;
}

export interface BackfillEmbeddingsOptions {
  batchSize?: number;
  spaces?: string | string[] | null;
  signal?: AbortSignal;
  shouldContinue?: () => boolean;
  onBatch?: (progress: BackfillBatchProgress) => void;
  resolveClient?: (db: Store) => Promise<{ client: Pick<Client, "embeddings">; settings: EmbeddingSettings }>;
}

export interface BackfillEmbeddingsResult {
  model: string;
  spaces: string[];
  total: number;
  isolated: number;
  bySpace: Record<string, number>;
  batches: number;
  stopped: boolean;
}

const PROVIDER_ERROR_RE =
  /ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket|aborted|TimeoutError|AbortError|timed out|HTTP 401|HTTP 403|HTTP 404|HTTP 429|HTTP 5\d\d|returned 401|returned 403|returned 404|returned 429|returned 5\d\d|authentication error|rate limit exceeded|server error|dimension mismatch/i;

export function isProviderLevelEmbeddingError(error: unknown): boolean {
  if (error instanceof LLMRequestError) {
    if (error.kind === "rate_limit" || error.kind === "transient") return true;
    if (error.status === 401 || error.status === 403 || error.status === 404 || error.status === 429 || error.status >= 500) {
      return true;
    }
    if (error.status === 400 || error.status === 413 || error.status === 422) {
      return false;
    }
  }
  const message = error instanceof Error ? error.message : String(error);
  return PROVIDER_ERROR_RE.test(message);
}

export function truncateForEmbedding(text: string, maxChars = MAX_CHUNK_EMBED_CHARS): string {
  if (text.length <= maxChars) return text;
  let end = maxChars;
  // Avoid cutting in the middle of a UTF-16 surrogate pair
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

export function formatChunkEmbeddingInput(chunk: Chunk): string {
  const contextual = formatContextualChunkText(
    chunk.document_title ?? "",
    chunk.header_breadcrumb ?? "",
    chunk.content,
  );
  return truncateForEmbedding(contextual || chunk.content, MAX_CHUNK_EMBED_CHARS);
}

/**
 * Parses space filter strings (comma-separated or repeated flags).
 * Returns `null` when all spaces should be scanned (`undefined`, empty, `"all"`, or `"*"`).
 */
export function parseSpaceFilter(raw?: string | string[] | null): string[] | null {
  if (raw === undefined || raw === null) return null;
  const parts = (Array.isArray(raw) ? raw : [raw])
    .flatMap((item) => item.split(","))
    .map((item) => item.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.some((item) => item.toLowerCase() === "all" || item === "*")) return null;
  return [...new Set(parts)];
}

export function parseEnvBatchSize(raw: string | undefined, fallback = DEFAULT_EMBED_BATCH_SIZE): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export async function resolveEmbedSpaces(
  store: Store,
  requested?: string | string[] | null,
): Promise<string[]> {
  const filter = parseSpaceFilter(requested);
  const listed =
    typeof store.listSpaces === "function"
      ? (await store.listSpaces()).map((sp) => sp.id.trim()).filter(Boolean)
      : [];

  if (!filter) {
    if (listed.length > 0) return [...new Set(listed)];
    return [store.spaceId?.trim() || DEFAULT_SPACE_ID];
  }

  if (listed.length > 0) {
    const known = new Set(listed);
    const unknown = filter.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new Error(`unknown space(s): ${unknown.join(", ")} (available: ${listed.join(", ")})`);
    }
  }
  return filter;
}

async function embedChunkBatchWithIsolation(
  client: Pick<Client, "embeddings">,
  scoped: Store,
  spaceId: string,
  settings: EmbeddingSettings,
  chunks: Chunk[],
  signal?: AbortSignal,
): Promise<{ embeddings: ChunkEmbedding[]; isolated: number }> {
  if (chunks.length === 0) return { embeddings: [], isolated: 0 };
  const inputs = chunks.map((chunk) => formatChunkEmbeddingInput(chunk));
  try {
    const vectors = await client.embeddings(settings.model, inputs, signal);
    if (vectors.length !== chunks.length) {
      throw new Error(
        `embedding vector count mismatch: got ${vectors.length} for ${chunks.length} chunk(s)`,
      );
    }
    const embeddings: ChunkEmbedding[] = chunks.map((chunk, index) => {
      const vector = vectors[index] ?? [];
      if (settings.dim > 0 && vector.length !== settings.dim) {
        throw new Error(
          `embedding dimension mismatch: got ${vector.length}, configured ${settings.dim}`,
        );
      }
      return {
        chunk_id: chunk.id,
        space_id: spaceId,
        model: settings.model,
        dim: vector.length,
        embedding: vector,
      };
    });
    return { embeddings, isolated: 0 };
  } catch (error) {
    if (signal?.aborted || isProviderLevelEmbeddingError(error)) {
      throw error;
    }
    if (chunks.length > 1) {
      const mid = Math.ceil(chunks.length / 2);
      const left = await embedChunkBatchWithIsolation(
        client,
        scoped,
        spaceId,
        settings,
        chunks.slice(0, mid),
        signal,
      );
      const right = await embedChunkBatchWithIsolation(
        client,
        scoped,
        spaceId,
        settings,
        chunks.slice(mid),
        signal,
      );
      return {
        embeddings: [...left.embeddings, ...right.embeddings],
        isolated: left.isolated + right.isolated,
      };
    }
    const poison = chunks[0]!;
    const errMsg = error instanceof Error ? error.message : String(error);
    if (typeof scoped.markChunkEmbedError !== "function") {
      throw error;
    }
    await scoped.markChunkEmbedError(poison.id, errMsg.slice(0, 500));
    logger.warn(
      { spaceId, chunkId: poison.id, documentId: poison.document_id, error: errMsg },
      "isolated poison-pill chunk after embedding error",
    );
    return { embeddings: [], isolated: 1 };
  }
}

async function embedMirrorBatchWithIsolation(
  client: Pick<Client, "embeddings">,
  spaceId: string,
  settings: EmbeddingSettings,
  items: MirrorEmbeddingCandidate[],
  skippedIds: Set<string>,
  signal?: AbortSignal,
): Promise<{ embeddings: MirrorEmbedding[]; isolated: number }> {
  if (items.length === 0) return { embeddings: [], isolated: 0 };
  const inputs = items.map((item) => truncateForEmbedding(item.embed_text, MAX_CHUNK_EMBED_CHARS));
  try {
    const vectors = await client.embeddings(settings.model, inputs, signal);
    if (vectors.length !== items.length) {
      throw new Error(
        `mirror embedding vector count mismatch: got ${vectors.length} for ${items.length} item(s)`,
      );
    }
    const embeddings: MirrorEmbedding[] = items.map((item, index) => {
      const vector = vectors[index] ?? [];
      if (settings.dim > 0 && vector.length !== settings.dim) {
        throw new Error(
          `mirror embedding dimension mismatch: got ${vector.length}, configured ${settings.dim}`,
        );
      }
      return {
        item_id: item.item_id,
        space_id: item.space_id || spaceId,
        model: settings.model,
        dim: vector.length,
        content_hash: item.content_hash,
        embedding: vector,
      };
    });
    return { embeddings, isolated: 0 };
  } catch (error) {
    if (signal?.aborted || isProviderLevelEmbeddingError(error)) {
      throw error;
    }
    if (items.length > 1) {
      const mid = Math.ceil(items.length / 2);
      const left = await embedMirrorBatchWithIsolation(
        client,
        spaceId,
        settings,
        items.slice(0, mid),
        skippedIds,
        signal,
      );
      const right = await embedMirrorBatchWithIsolation(
        client,
        spaceId,
        settings,
        items.slice(mid),
        skippedIds,
        signal,
      );
      return {
        embeddings: [...left.embeddings, ...right.embeddings],
        isolated: left.isolated + right.isolated,
      };
    }
    const poison = items[0]!;
    skippedIds.add(poison.item_id);
    const errMsg = error instanceof Error ? error.message : String(error);
    logger.warn(
      { spaceId, mirrorItemId: poison.item_id, error: errMsg },
      "skipped poison-pill mirror item after embedding error",
    );
    return { embeddings: [], isolated: 1 };
  }
}

export async function backfillMissingEmbeddings(
  store: Store,
  options: BackfillEmbeddingsOptions = {},
): Promise<BackfillEmbeddingsResult> {
  const batch =
    typeof options.batchSize === "number" && Number.isFinite(options.batchSize) && options.batchSize > 0
      ? Math.floor(options.batchSize)
      : DEFAULT_EMBED_BATCH_SIZE;
  const resolveClient = options.resolveClient ?? embeddingClient;
  const { client, settings } = await resolveClient(store);
  const spaces = await resolveEmbedSpaces(store, options.spaces);

  const bySpace: Record<string, number> = {};
  let grandTotal = 0;
  let totalIsolated = 0;
  let batches = 0;
  let stopped = false;

  for (const spaceId of spaces) {
    bySpace[spaceId] = 0;
    const scoped = scopedStore(store, spaceId);

    for (;;) {
      if (options.signal?.aborted || (options.shouldContinue && !options.shouldContinue())) {
        stopped = true;
        break;
      }
      const chunks = await scoped.chunksMissingEmbedding(settings.model, batch, settings.dim);
      if (chunks.length === 0) break;

      const outcome = await embedChunkBatchWithIsolation(
        client,
        scoped,
        spaceId,
        settings,
        chunks,
        options.signal,
      );
      totalIsolated += outcome.isolated;

      if (outcome.embeddings.length > 0) {
        await scoped.storeChunkEmbeddings(outcome.embeddings);
        batches += 1;
        bySpace[spaceId] += outcome.embeddings.length;
        grandTotal += outcome.embeddings.length;
        options.onBatch?.({
          spaceId,
          batchCount: outcome.embeddings.length,
          spaceTotal: bySpace[spaceId],
          grandTotal,
        });
      } else if (outcome.isolated === 0) {
        break;
      }
    }

    if (
      !stopped &&
      typeof scoped.mirrorItemsMissingEmbedding === "function" &&
      typeof scoped.storeMirrorEmbeddings === "function"
    ) {
      const skippedMirrorIds = new Set<string>();
      for (;;) {
        if (options.signal?.aborted || (options.shouldContinue && !options.shouldContinue())) {
          stopped = true;
          break;
        }
        const rawItems = await scoped.mirrorItemsMissingEmbedding(settings.model, batch, settings.dim);
        const items = rawItems.filter((item) => !skippedMirrorIds.has(item.item_id));
        if (items.length === 0) break;

        const outcome = await embedMirrorBatchWithIsolation(
          client,
          spaceId,
          settings,
          items,
          skippedMirrorIds,
          options.signal,
        );
        totalIsolated += outcome.isolated;

        if (outcome.embeddings.length > 0) {
          await scoped.storeMirrorEmbeddings(outcome.embeddings);
          batches += 1;
          bySpace[spaceId] += outcome.embeddings.length;
          grandTotal += outcome.embeddings.length;
          options.onBatch?.({
            spaceId,
            batchCount: outcome.embeddings.length,
            spaceTotal: bySpace[spaceId],
            grandTotal,
          });
        } else if (outcome.isolated === 0) {
          break;
        }
      }
    }

    if (stopped) break;
  }

  return {
    model: settings.model,
    spaces,
    total: grandTotal,
    isolated: totalIsolated,
    bySpace,
    batches,
    stopped,
  };
}
