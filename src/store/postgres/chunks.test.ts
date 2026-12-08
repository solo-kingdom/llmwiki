import { describe, expect, it } from "vitest";
import { extractMetadataDescription, MAX_SEARCH_TOKENS, scanSearchChunk, tokenizeSearchQuery } from "./chunks.js";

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
