import { describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import type { Chunk, ChunkEmbedding, Space } from "../store/types.js";
import { LLMRequestError } from "./client.js";
import { backfillMissingEmbeddings, parseSpaceFilter } from "./embed_backfill.js";
import { CONFIG_EMBEDDING_AUTO_ENABLED, CONFIG_EMBEDDING_DIM, CONFIG_EMBEDDING_INSTANCE_ID, CONFIG_EMBEDDING_MODEL } from "./embeddings.js";
import { EmbeddingWorker } from "./embed_worker.js";

function makeChunk(id: string, content: string): Chunk {
  return {
    id,
    document_id: `doc_${id}`,
    chunk_index: 0,
    content,
    page: 1,
    start_char: 0,
    token_count: content.length,
    header_breadcrumb: "",
  };
}

function makeFakeStore(initial: {
  spaces: string[];
  chunksBySpace: Record<string, Chunk[]>;
  config?: Record<string, string>;
}) {
  const config = new Map<string, string>(Object.entries(initial.config ?? {}));
  const stored = new Map<string, ChunkEmbedding>();
  const embedErrors = new Map<string, string>();
  const spaceMap = new Map<string, Chunk[]>(
    initial.spaces.map((id) => [id, [...(initial.chunksBySpace[id] ?? [])]]),
  );

  const buildScoped = (spaceId: string): Store =>
    ({
      spaceId,
      getConfig: vi.fn(async (key: string) => config.get(key) ?? ""),
      setConfig: vi.fn(async (key: string, value: string) => {
        config.set(key, value);
      }),
      listSpaces: vi.fn(async (): Promise<Space[]> =>
        initial.spaces.map((id) => ({
          id,
          name: id,
          description: "",
          kind: "private",
          visibility: "private",
          allow_public: false,
          owner_user_id: null,
          purpose: "",
          doc_language: "",
          structure_policy_mode: "legacy",
          open_auto_folder_domains: null,
          ingest_review_mode: "",
          archive_default_sync_policy: "manual",
          created_at: "",
          updated_at: "",
        })),
      ),
      chunksMissingEmbedding: vi.fn(async (model: string, limit: number, expectedDim = 0): Promise<Chunk[]> => {
        const list = spaceMap.get(spaceId) ?? [];
        return list
          .filter((chunk) => {
            if (embedErrors.has(chunk.id)) return false;
            const existing = stored.get(`${chunk.id}:${model}`);
            if (!existing) return true;
            return expectedDim > 0 && existing.dim !== expectedDim;
          })
          .slice(0, limit);
      }),
      markChunkEmbedError: vi.fn(async (chunkId: string, err: string) => {
        embedErrors.set(chunkId, err);
      }),
      storeChunkEmbeddings: vi.fn(async (items: ChunkEmbedding[]) => {
        for (const item of items) {
          stored.set(`${item.chunk_id}:${item.model}`, item);
        }
      }),
      forSpace: (nextSpaceId: string) => buildScoped(nextSpaceId),
    }) as unknown as Store;

  return {
    store: buildScoped(initial.spaces[0] ?? "default"),
    config,
    stored,
    embedErrors,
    addChunk(spaceId: string, chunk: Chunk) {
      const list = spaceMap.get(spaceId) ?? [];
      list.push(chunk);
      spaceMap.set(spaceId, list);
    },
  };
}

describe("parseSpaceFilter", () => {
  it("returns null for empty, all, or wildcard inputs", () => {
    expect(parseSpaceFilter(undefined)).toBeNull();
    expect(parseSpaceFilter("")).toBeNull();
    expect(parseSpaceFilter("all")).toBeNull();
    expect(parseSpaceFilter(["default", "*"])).toBeNull();
  });

  it("splits comma-separated and repeated values while deduplicating", () => {
    expect(parseSpaceFilter(["default, work", "work", "docs"])).toEqual([
      "default",
      "work",
      "docs",
    ]);
  });
});

describe("backfillMissingEmbeddings", () => {
  it("scans all spaces by default and writes embeddings in batches", async () => {
    const fake = makeFakeStore({
      spaces: ["default", "work", "development"],
      chunksBySpace: {
        default: [makeChunk("d1", "alpha"), makeChunk("d2", "beta"), makeChunk("d3", "gamma")],
        work: [makeChunk("w1", "delta")],
        development: [],
      },
    });
    const embeddings = vi.fn(async (_model: string, inputs: string[]) =>
      inputs.map((_, idx) => [idx + 0.1, idx + 0.2, idx + 0.3]),
    );

    const result = await backfillMissingEmbeddings(fake.store, {
      batchSize: 2,
      resolveClient: async () => ({
        client: { embeddings },
        settings: { instanceId: "inst-1", model: "qwen3-embedding:8b", dim: 3 },
      }),
    });

    expect(result.spaces).toEqual(["default", "work", "development"]);
    expect(result.total).toBe(4);
    expect(result.bySpace).toEqual({ default: 3, work: 1, development: 0 });
    expect(result.batches).toBe(3);
    expect(fake.stored.size).toBe(4);
  });

  it("restricts backfill to configured spaces and rejects unknown spaces", async () => {
    const fake = makeFakeStore({
      spaces: ["default", "work"],
      chunksBySpace: {
        default: [makeChunk("d1", "alpha")],
        work: [makeChunk("w1", "beta")],
      },
    });
    const embeddings = vi.fn(async (_model: string, inputs: string[]) => inputs.map(() => [1, 2]));

    const result = await backfillMissingEmbeddings(fake.store, {
      spaces: "work",
      resolveClient: async () => ({
        client: { embeddings },
        settings: { instanceId: "inst-1", model: "qwen3-embedding:8b", dim: 2 },
      }),
    });

    expect(result.spaces).toEqual(["work"]);
    expect(result.total).toBe(1);
    expect(fake.stored.has("w1:qwen3-embedding:8b")).toBe(true);
    expect(fake.stored.has("d1:qwen3-embedding:8b")).toBe(false);

    await expect(
      backfillMissingEmbeddings(fake.store, {
        spaces: ["work", "missing-space"],
        resolveClient: async () => ({
          client: { embeddings },
          settings: { instanceId: "inst-1", model: "qwen3-embedding:8b", dim: 2 },
        }),
      }),
    ).rejects.toThrow("unknown space(s): missing-space");
  });

  it("injects contextual title/breadcrumb into embedding input and isolates poison-pill chunks via bisect", async () => {
    const good1: Chunk = {
      ...makeChunk("c1", "healthy alpha body"),
      document_title: "Cache Guide",
      header_breadcrumb: "Setup",
    };
    const poison: Chunk = {
      ...makeChunk("c2", "POISON_PAYLOAD_400"),
      document_title: "Bad Page",
      header_breadcrumb: "Broken",
    };
    const good2: Chunk = {
      ...makeChunk("c3", "healthy gamma body"),
      document_title: "Queue Guide",
      header_breadcrumb: "Retry",
    };

    const fake = makeFakeStore({
      spaces: ["default"],
      chunksBySpace: { default: [good1, poison, good2] },
    });

    const seenInputs: string[][] = [];
    const embeddings = vi.fn(async (_model: string, inputs: string[]) => {
      seenInputs.push(inputs);
      if (inputs.some((text) => text.includes("POISON_PAYLOAD_400"))) {
        throw new LLMRequestError("bad request (HTTP 400): invalid input token", "fatal", 400);
      }
      return inputs.map(() => [0.5, 0.5]);
    });

    const result = await backfillMissingEmbeddings(fake.store, {
      batchSize: 8,
      resolveClient: async () => ({
        client: { embeddings },
        settings: { instanceId: "inst-1", model: "bge-m3", dim: 2 },
      }),
    });

    expect(result.total).toBe(2);
    expect(result.isolated).toBe(1);
    expect(fake.stored.has("c1:bge-m3")).toBe(true);
    expect(fake.stored.has("c3:bge-m3")).toBe(true);
    expect(fake.stored.has("c2:bge-m3")).toBe(false);
    expect(fake.embedErrors.get("c2")).toContain("HTTP 400");
    // Verify contextual prefix was injected
    expect(seenInputs[0]?.[0]).toContain("[Cache Guide] Setup");
    expect(seenInputs[0]?.[0]).toContain("healthy alpha body");
  });
});

describe("EmbeddingWorker", () => {
  it("runs automatically by default across all spaces and respects embedding_auto_enabled=false", async () => {
    const fake = makeFakeStore({
      spaces: ["default", "work"],
      chunksBySpace: {
        default: [makeChunk("d1", "doc one")],
        work: [makeChunk("w1", "work doc")],
      },
      config: {
        [CONFIG_EMBEDDING_INSTANCE_ID]: "inst-1",
        [CONFIG_EMBEDDING_MODEL]: "qwen3-embedding:8b",
        [CONFIG_EMBEDDING_DIM]: "2",
      },
    });
    const embeddings = vi.fn(async (_model: string, inputs: string[]) => inputs.map(() => [0.5, 0.5]));
    const worker = new EmbeddingWorker(fake.store, {
      resolveClient: async () => ({
        client: { embeddings },
        settings: { instanceId: "inst-1", model: "qwen3-embedding:8b", dim: 2 },
      }),
    });

    const first = await worker.runOnce();
    expect(first.status).toBe("embedded");
    expect(first.embedded).toBe(2);
    expect(fake.stored.size).toBe(2);

    // Disable auto-embedding: new chunks should not be processed until re-enabled.
    fake.config.set(CONFIG_EMBEDDING_AUTO_ENABLED, "false");
    fake.addChunk("work", makeChunk("w2", "work doc 2"));
    const disabled = await worker.runOnce();
    expect(disabled.status).toBe("disabled");
    expect(fake.stored.has("w2:qwen3-embedding:8b")).toBe(false);

    // Re-enable auto-embedding: missing chunk is picked up immediately.
    fake.config.set(CONFIG_EMBEDDING_AUTO_ENABLED, "true");
    const resumed = await worker.runOnce();
    expect(resumed.status).toBe("embedded");
    expect(resumed.embedded).toBe(1);
    expect(fake.stored.has("w2:qwen3-embedding:8b")).toBe(true);
  });

  it("skips silently when embedding is unconfigured", async () => {
    const fake = makeFakeStore({
      spaces: ["default"],
      chunksBySpace: { default: [makeChunk("d1", "doc one")] },
    });
    const worker = new EmbeddingWorker(fake.store);
    const outcome = await worker.runOnce();
    expect(outcome.status).toBe("unconfigured");
    expect(outcome.embedded).toBe(0);
  });

  it("backs off on transient provider errors and recovers after backoff or resetBackoff wake", async () => {
    let nowMs = 1_000;
    const fake = makeFakeStore({
      spaces: ["default"],
      chunksBySpace: { default: [makeChunk("d1", "doc one")] },
    });
    let shouldFail = true;
    const embeddings = vi.fn(async (_model: string, inputs: string[]) => {
      if (shouldFail) throw new Error("connect ECONNREFUSED 127.0.0.1:11434");
      return inputs.map(() => [0.25, 0.75]);
    });
    const worker = new EmbeddingWorker(fake.store, {
      baseBackoffMs: 10_000,
      maxBackoffMs: 60_000,
      now: () => nowMs,
      resolveClient: async () => ({
        client: { embeddings },
        settings: { instanceId: "inst-1", model: "qwen3-embedding:8b", dim: 2 },
      }),
    });

    const failed = await worker.runOnce();
    expect(failed.status).toBe("error");
    expect(embeddings).toHaveBeenCalledTimes(1);

    // Within backoff window, worker skips without calling provider.
    nowMs += 5_000;
    const skipped = await worker.runOnce();
    expect(skipped.status).toBe("backed_off");
    expect(embeddings).toHaveBeenCalledTimes(1);

    // Resetting backoff via wake allows immediate retry once provider recovers.
    shouldFail = false;
    worker.wake({ resetBackoff: true });
    const recovered = await worker.runOnce();
    expect(recovered.status).toBe("embedded");
    expect(recovered.embedded).toBe(1);
    expect(fake.stored.has("d1:qwen3-embedding:8b")).toBe(true);
  });
});
