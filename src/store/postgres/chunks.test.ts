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
  it("adds cosine similarity threshold predicate when min_cosine > 0", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const repo = chunksRepo({ query } as unknown as Pool, "default");
    await repo.searchVector([0.1, 0.2], "qwen3-embedding:8b", 10, "wiki", { min_cosine: 0.48 });

    expect(query).toHaveBeenCalledTimes(1);
    const [config] = query.mock.calls[0] as unknown as [{ text: string; values: unknown[] }];
    expect(config.text).toContain("(1 - (ce.embedding <=> $1::vector)) >=");
    expect(config.values).toContain(0.48);
  });

  it("omits cosine threshold predicate when min_cosine is 0 or undefined", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const repo = chunksRepo({ query } as unknown as Pool, "default");
    await repo.searchVector([0.1, 0.2], "qwen3-embedding:8b", 10, "wiki", { min_cosine: 0 });

    const [sql] = query.mock.calls[0] as unknown as [{ text: string } | string];
    const sqlText = typeof sql === "string" ? sql : sql.text;
    expect(sqlText).not.toContain("(1 - (ce.embedding <=> $1::vector)) >=");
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
