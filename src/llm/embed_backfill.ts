import { scopedStore, type Store } from "../store/interfaces.js";
import { DEFAULT_SPACE_ID, type ChunkEmbedding, type MirrorEmbedding } from "../store/types.js";
import type { Client } from "./client.js";
import { embeddingClient } from "./embeddings.js";
import type { EmbeddingSettings } from "./types.js";

export const DEFAULT_EMBED_BATCH_SIZE = 32;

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
  bySpace: Record<string, number>;
  batches: number;
  stopped: boolean;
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
      const chunks = await scoped.chunksMissingEmbedding(settings.model, batch);
      if (chunks.length === 0) break;

      const inputs = chunks.map((chunk) => chunk.content);
      const vectors = await client.embeddings(settings.model, inputs, options.signal);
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
          model: settings.model,
          dim: vector.length,
          embedding: vector,
        };
      });

      await scoped.storeChunkEmbeddings(embeddings);
      batches += 1;
      bySpace[spaceId] += embeddings.length;
      grandTotal += embeddings.length;
      options.onBatch?.({
        spaceId,
        batchCount: embeddings.length,
        spaceTotal: bySpace[spaceId],
        grandTotal,
      });
    }

    if (
      !stopped &&
      typeof scoped.mirrorItemsMissingEmbedding === "function" &&
      typeof scoped.storeMirrorEmbeddings === "function"
    ) {
      for (;;) {
        if (options.signal?.aborted || (options.shouldContinue && !options.shouldContinue())) {
          stopped = true;
          break;
        }
        const items = await scoped.mirrorItemsMissingEmbedding(settings.model, batch);
        if (items.length === 0) break;

        const inputs = items.map((item) => item.embed_text);
        const vectors = await client.embeddings(settings.model, inputs, options.signal);
        if (vectors.length !== items.length) {
          throw new Error(
            `mirror embedding vector count mismatch: got ${vectors.length} for ${items.length} item(s)`,
          );
        }

        const mirrorEmbeddings: MirrorEmbedding[] = items.map((item, index) => {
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

        await scoped.storeMirrorEmbeddings(mirrorEmbeddings);
        batches += 1;
        bySpace[spaceId] += mirrorEmbeddings.length;
        grandTotal += mirrorEmbeddings.length;
        options.onBatch?.({
          spaceId,
          batchCount: mirrorEmbeddings.length,
          spaceTotal: bySpace[spaceId],
          grandTotal,
        });
      }
    }

    if (stopped) break;
  }

  return {
    model: settings.model,
    spaces,
    total: grandTotal,
    bySpace,
    batches,
    stopped,
  };
}
