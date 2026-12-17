import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { chunksRepo, extractMetadataDescription, MAX_SEARCH_TOKENS, scanSearchChunk, tokenizeSearchQuery } from "./chunks.js";

describe("tokenizeSearchQuery", () => {
  it("expands CJK sequences into bigrams alongside ASCII terms", () => {
    const tokens = tokenizeSearchQuery("DNS 多源解析 401");
    expect(tokens.flatTerms).toContain("dns");
    expect(tokens.flatTerms).toContain("401");
    expect(tokens.flatTerms).toContain("多源解析");
    expect(tokens.flatTerms).toContain("多源");
    expect(tokens.flatTerms).toContain("源解");
    expect(tokens.flatTerms).toContain("解析");
    expect(tokens.groups).toHaveLength(3);
  });

  it("caps total tokens at MAX_SEARCH_TOKENS", () => {
    const words = Array.from({ length: MAX_SEARCH_TOKENS + 8 }, (_, idx) => `tok${idx}`).join(" ");
    const tokens = tokenizeSearchQuery(words);
    expect(tokens.flatTerms.length).toBe(MAX_SEARCH_TOKENS);
  });

  it("keeps snake_case identifiers intact instead of splitting on underscores", () => {
    const tokens = tokenizeSearchQuery("词表加载 smart_bid_dict_v7 dsp_id_list");
    expect(tokens.flatTerms).toContain("smart_bid_dict_v7");
    expect(tokens.flatTerms).toContain("dsp_id_list");
    expect(tokens.flatTerms).not.toContain("id");
    expect(tokens.flatTerms).not.toContain("list");
  });
});

describe("extractMetadataDescription & scanSearchChunk", () => {
  it("extracts trimmed description safely from metadata JSON", () => {
    expect(extractMetadataDescription('{"description": "  TLS strict curl guide  "}')).toBe("TLS strict curl guide");
    expect(extractMetadataDescription("{}")).toBe("");
    expect(extractMetadataDescription("not-json")).toBe("");
    expect(extractMetadataDescription('{"description": 123}')).toBe("");
  });

  it("maps description and version from row columns 22 and 23", () => {
    const chunk = scanSearchChunk([
      "doc-1",
      "body content",
      1,
      "Overview",
      0,
      "guide.md",
      "Guide",
      "/wiki/ops/",
      "md",
      0.88,
      "experience",
      "high",
      "active",
      "pitfall",
      "2026-12-02",
      "",
      "",
      '["timeout"]',
      "wiki/ops/guide.md",
      '["ops"]',
      "2026-12-02 10:00:00",
      "work",
      '{"description":"TLS strict guide","extra":1}',
      7,
    ]);
    expect(chunk.description).toBe("TLS strict guide");
    expect(chunk.version).toBe(7);
    expect(chunk.space_id).toBe("work");
  });
});

describe("chunksRepo.searchVector min_cosine filter", () => {
  it("adds HNSW-compatible distance threshold predicate (<= 1 - min_cosine) when min_cosine > 0", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const repo = chunksRepo({ query } as unknown as Pool, "default");
    await repo.searchVector([0.1, 0.2], "qwen3-embedding:8b", 10, "wiki", { min_cosine: 0.48 });

    expect(query).toHaveBeenCalledTimes(1);
    const [config] = query.mock.calls[0] as unknown as [{ text: string; values: unknown[] }];
    expect(config.text).toContain("(ce.embedding <=> $1::vector) <=");
    expect(config.text).toContain("ce.space_id = ANY(");
    expect(config.text).toContain("ce.dim = 2");
    expect(config.values).toContain(0.52);
  });

  it("casts embedding expression to fixed vector(N) for HNSW-indexed dimensions (768/1024/1536)", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const repo = chunksRepo({ query } as unknown as Pool, "default");
    const vec1024 = Array.from({ length: 1024 }, () => 0.01);
    await repo.searchVector(vec1024, "bge-m3", 10, "wiki", { min_cosine: 0.5 });

    const [config] = query.mock.calls[0] as unknown as [{ text: string; values: unknown[] }];
    expect(config.text).toContain("(ce.embedding::vector(1024) <=> $1::vector(1024))");
    expect(config.text).toContain("ce.dim = 1024");
    expect(config.values).toContain(0.5);
  });

  it("casts 3072-dim embeddings to halfvec(3072) to match partial HNSW halfvec indexes", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const repo = chunksRepo({ query } as unknown as Pool, "default");
    const vec3072 = Array.from({ length: 3072 }, () => 0.01);
    await repo.searchVector(vec3072, "text-embedding-3-large", 10, "wiki", { min_cosine: 0.5 });

    const [config] = query.mock.calls[0] as unknown as [{ text: string; values: unknown[] }];
    expect(config.text).toContain("(ce.embedding::halfvec(3072) <=> $1::halfvec(3072))");
    expect(config.text).toContain("ce.dim = 3072");
    expect(config.values).toContain(0.5);
  });

  it("omits distance threshold predicate when min_cosine is 0 or undefined", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const repo = chunksRepo({ query } as unknown as Pool, "default");
    await repo.searchVector([0.1, 0.2], "qwen3-embedding:8b", 10, "wiki", { min_cosine: 0 });

    const [sql] = query.mock.calls[0] as unknown as [{ text: string } | string];
    const sqlText = typeof sql === "string" ? sql : sql.text;
    expect(sqlText).not.toContain("(ce.embedding <=> $1::vector) <=");
  });
});

describe("chunksRepo searchChunks & chunksMissingEmbedding", () => {
  it("runs FTS and metadata in parallel and only falls back to LIKE when FTS errors (without rerunning metadata)", async () => {
    let callCount = 0;
    const query = vi.fn(async (cfg: { text: string }) => {
      callCount += 1;
      if (callCount === 1) {
        expect(cfg.text).toContain("dc.content_tsv");
        throw new Error("simulated fts error");
      }
      if (callCount === 2) {
        // Metadata query uses bare d.aliases and d.symptoms columns for pg_trgm index matching
        expect(cfg.text).toContain("d.aliases ILIKE");
        expect(cfg.text).toContain("d.symptoms ILIKE");
        return { rows: [] };
      }
      // 3rd call is searchLIKE fallback
      expect(cfg.text).toContain("dc.content ILIKE");
      return { rows: [] };
    });
    const repo = chunksRepo({ query } as unknown as Pool, "default");
    await repo.searchChunks("redis cluster", 10, "wiki");
    expect(query).toHaveBeenCalledTimes(3);
  });

  it("filters out embed_error chunks and detects dimension mismatch in chunksMissingEmbedding", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const repo = chunksRepo({ query } as unknown as Pool, "default");
    await repo.chunksMissingEmbedding("bge-m3", 16, 1024);

    expect(query).toHaveBeenCalledTimes(1);
    const [config] = query.mock.calls[0] as unknown as [{ text: string; values: unknown[] }];
    expect(config.text).toContain("COALESCE(dc.embed_error, '') = ''");
    expect(config.text).toContain("OR ce.dim != $4");
    expect(config.values).toEqual(["bge-m3", 16, "default", 1024]);
  });
});

describe("chunksRepo.findSimilarDocumentsByVector", () => {
  it("short-circuits when fewer than 2 embedded wiki documents exist", async () => {
    const query = vi.fn(async () => ({ rows: [[1]] }));
    const repo = chunksRepo({ query } as unknown as Pool, "default");
    const res = await repo.findSimilarDocumentsByVector!("qwen3-embedding:8b", { minCosine: 0.78 });
    expect(res).toEqual({ pairs: [], embeddedDocs: 1 });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("queries averaged document vectors and orders returned pairs canonically", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [[5]] })
      .mockResolvedValueOnce({
        rows: [["d2", "wiki/z.md", "Z Page", "d1", "wiki/a.md", "A Page", 0.86]],
      });
    const repo = chunksRepo({ query } as unknown as Pool, "default");
    const res = await repo.findSimilarDocumentsByVector!("qwen3-embedding:8b", {
      minCosine: 0.8,
      limit: 20,
      documentIds: ["d1"],
    });
    expect(res.embeddedDocs).toBe(5);
    expect(res.pairs).toEqual([
      {
        doc_a_id: "d1",
        path_a: "wiki/a.md",
        title_a: "A Page",
        doc_b_id: "d2",
        path_b: "wiki/z.md",
        title_b: "Z Page",
        score: 0.86,
      },
    ]);
    const [pairQuery] = query.mock.calls[1] as unknown as [{ text: string; values: unknown[] }];
    expect(pairQuery.text).toContain("AVG(ce.embedding)");
    expect(pairQuery.values).toContain(0.8);
    expect(pairQuery.values).toContain(20);
  });
});
