import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";
import type { SearchChunk } from "../store/types.js";
import type { ApiContext } from "./context.js";
import { buildSearchSnippet, fuseSearch, hybridSearchDetailed, isSingleIdentifierQuery } from "./search.js";

describe("buildSearchSnippet", () => {
  it("returns full normalized text when shorter than maxLen", () => {
    expect(buildSearchSnippet("  hello   world\n\nfoo  ", "world", 100)).toBe("hello world foo");
  });

  it("centers snippet around the first matched term with ellipses", () => {
    const prefix = "a".repeat(120);
    const suffix = "b".repeat(120);
    const content = `${prefix} targetKeyword appears here ${suffix}`;
    const snippet = buildSearchSnippet(content, "targetKeyword", 80);
    expect(snippet).toContain("targetKeyword");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(82);
  });

  it("falls back to leading window when query does not literally appear", () => {
    const content = "前导说明内容".repeat(40);
    const snippet = buildSearchSnippet(content, "unmatched", 60);
    expect(snippet.startsWith("前导说明内容")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(61);
  });
});

describe("GET /api/v1/search snippet", () => {
  it("attaches snippet to search results while preserving content", async () => {
    const longBody = `${"无关背景。".repeat(35)} 关键报错 ECONNREFUSED 发生在上游连接池耗尽时。${"后续细节。".repeat(35)}`;
    const chunk: SearchChunk = {
      document_id: "doc-1",
      content: longBody,
      page: 1,
      header_breadcrumb: "根因",
      chunk_index: 0,
      filename: "conn-pool.md",
      title: "连接池耗尽",
      path: "wiki/experience/conn-pool.md",
      file_type: "md",
      page_type: "experience",
      description: "上游连接池耗尽排查与参数建议",
      version: 5,
      score: 0.92,
    };
    const searchChunks = vi.fn(async () => [chunk]);
    const app = createApp({
      db: { searchChunks } as unknown as Store,
      token: "",
      publicWiki: true,
      noMcp: true,
      mcpAllowWrite: false,
      workspace: "",
      webRoot: "/tmp/nonexistent-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    const res = await app.request("/api/v1/search?q=ECONNREFUSED&mode=keyword");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: SearchChunk[] };
    expect(body.results).toHaveLength(1);
    expect(body.results[0]?.content).toBe(longBody);
    expect(body.results[0]?.description).toBe("上游连接池耗尽排查与参数建议");
    expect(body.results[0]?.version).toBe(5);
    expect(body.results[0]?.snippet).toContain("ECONNREFUSED");
    expect((body.results[0]?.snippet ?? "").length).toBeLessThan(longBody.length);
  });

  it("validates min_cosine query parameter", async () => {
    const app = createApp({
      db: { searchChunks: vi.fn(async () => []) } as unknown as Store,
      token: "",
      publicWiki: true,
      noMcp: true,
      mcpAllowWrite: false,
      workspace: "",
      webRoot: "/tmp/nonexistent-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    const bad = await app.request("/api/v1/search?q=test&mode=keyword&min_cosine=1.5");
    expect(bad.status).toBe(400);
    const ok = await app.request("/api/v1/search?q=test&mode=keyword&min_cosine=0.5");
    expect(ok.status).toBe(200);
  });
});

function makeChunk(overrides: Partial<SearchChunk> & { document_id: string }): SearchChunk {
  return {
    content: "sample content",
    page: 1,
    header_breadcrumb: "",
    chunk_index: 0,
    filename: `${overrides.document_id}.md`,
    title: overrides.document_id,
    path: `wiki/concepts/${overrides.document_id}.md`,
    relative_path: `wiki/concepts/${overrides.document_id}.md`,
    file_type: "md",
    score: 0.5,
    ...overrides,
  };
}

describe("fuseSearch", () => {
  it("detects single-identifier queries accurately", () => {
    expect(isSingleIdentifierQuery("GH013")).toBe(true);
    expect(isSingleIdentifierQuery("ERR_PNPM_LOCKFILE_CONFIG_MISMATCH")).toBe(true);
    expect(isSingleIdentifierQuery("pkill -f")).toBe(false);
    expect(isSingleIdentifierQuery("量子纠缠的通俗解释")).toBe(false);
  });

  it("drops low-cosine semantic noise so identifier top-1 stays protected", () => {
    const kw = [
      makeChunk({ document_id: "doc-gh013", title: "GitHub push protection GH013", score: 2.15 }),
      makeChunk({ document_id: "doc-other", title: "Scanner Tool", score: 0.76 }),
    ];
    const sem = [
      makeChunk({ document_id: "doc-noise", title: "Random Model", score: 0.45 }),
      makeChunk({ document_id: "doc-other", title: "Scanner Tool", score: 0.42 }),
    ];
    const fused = fuseSearch(kw, sem, 10, { query: "GH013", minCosine: 0.48 });
    expect(fused.map((r) => r.document_id)).toEqual(["doc-gh013", "doc-other"]);
    expect(fused[0]?.match_type).toBe("keyword");
  });

  it("applies stricter semantic-only gate when keyword hits exist, but keeps >= minCosine when keyword is empty", () => {
    const kw = [makeChunk({ document_id: "doc-kw", title: "Keyword Doc", score: 1.0 })];
    const sem = [
      makeChunk({ document_id: "doc-sem-mid", title: "Mid Cosine", score: 0.52 }),
      makeChunk({ document_id: "doc-sem-high", title: "High Cosine", score: 0.62 }),
    ];

    const withKw = fuseSearch(kw, sem, 10, { query: "concept question", minCosine: 0.48 });
    expect(withKw.map((r) => r.document_id)).toContain("doc-sem-high");
    expect(withKw.map((r) => r.document_id)).not.toContain("doc-sem-mid");
    expect(withKw.find((r) => r.document_id === "doc-sem-high")?.match_type).toBe("semantic");

    const withoutKw = fuseSearch([], sem, 10, { query: "concept question", minCosine: 0.48 });
    expect(withoutKw.map((r) => r.document_id)).toEqual(["doc-sem-mid", "doc-sem-high"]);
  });

  it("disables cosine filtering when minCosine is 0", () => {
    const sem = [makeChunk({ document_id: "doc-low", score: 0.25 })];
    const fused = fuseSearch([], sem, 10, { query: "anything", minCosine: 0 });
    expect(fused.map((r) => r.document_id)).toEqual(["doc-low"]);
  });
});

describe("hybridSearchDetailed", () => {
  it("skips searchChunks in semantic mode on success and passes min_cosine", async () => {
    const searchChunks = vi.fn(async () => [makeChunk({ document_id: "kw-1", score: 1.0 })]);
    const searchVector = vi.fn(async () => [makeChunk({ document_id: "sem-1", score: 0.72 })]);
    const resolveClient = vi.fn(async () => ({
      client: { embeddings: vi.fn(async () => [[0.1, 0.2]]) },
      settings: { instanceId: "inst-1", model: "qwen3-embedding:8b", dim: 2, minCosine: 0.48 },
    }));

    const res = await hybridSearchDetailed(
      { db: { searchChunks, searchVector } as unknown as Store } as ApiContext,
      "what is ssp",
      10,
      "wiki",
      {},
      "semantic",
      undefined,
      resolveClient,
    );

    expect(res.effectiveMode).toBe("semantic");
    expect(res.results.map((r) => r.document_id)).toEqual(["sem-1"]);
    expect(searchChunks).not.toHaveBeenCalled();
    expect(searchVector).toHaveBeenCalledWith(
      [0.1, 0.2],
      "qwen3-embedding:8b",
      10,
      "wiki",
      expect.objectContaining({ min_cosine: 0.48 }),
    );
  });

  it("falls back to searchChunks in semantic mode when embedding fails", async () => {
    const searchChunks = vi.fn(async () => [makeChunk({ document_id: "kw-fallback", score: 1.0 })]);
    const searchVector = vi.fn(async () => []);
    const resolveClient = vi.fn(async () => {
      throw new Error("ollama unreachable");
    });

    const res = await hybridSearchDetailed(
      { db: { searchChunks, searchVector } as unknown as Store } as ApiContext,
      "what is ssp",
      10,
      "wiki",
      {},
      "semantic",
      undefined,
      resolveClient,
    );

    expect(res.effectiveMode).toBe("keyword");
    expect(res.degradedReason).toContain("ollama unreachable");
    expect(searchChunks).toHaveBeenCalledTimes(1);
    expect(res.results.map((r) => r.document_id)).toEqual(["kw-fallback"]);
  });

  it("runs keyword and vector paths concurrently in hybrid mode", async () => {
    let releaseKeyword!: () => void;
    let vectorStartedBeforeKeywordDone = false;
    const keywordGate = new Promise<void>((resolve) => {
      releaseKeyword = resolve;
    });

    const searchChunks = vi.fn(async () => {
      await keywordGate;
      return [makeChunk({ document_id: "doc-1", title: "Target", score: 1.0 })];
    });
    const searchVector = vi.fn(async () => {
      vectorStartedBeforeKeywordDone = true;
      releaseKeyword();
      return [makeChunk({ document_id: "doc-1", title: "Target", score: 0.78 })];
    });
    const resolveClient = vi.fn(async () => ({
      client: { embeddings: vi.fn(async () => [[0.3, 0.4]]) },
      settings: { instanceId: "inst-1", model: "qwen3-embedding:8b", dim: 2, minCosine: 0.48 },
    }));

    const res = await hybridSearchDetailed(
      { db: { searchChunks, searchVector } as unknown as Store } as ApiContext,
      "Target",
      10,
      "wiki",
      {},
      "hybrid",
      undefined,
      resolveClient,
    );

    expect(vectorStartedBeforeKeywordDone).toBe(true);
    expect(res.effectiveMode).toBe("hybrid");
    expect(res.results.map((r) => r.document_id)).toEqual(["doc-1"]);
  });
});

describe("GET /api/public/wiki/search", () => {
  it("supports hybrid mode with graceful degradation to keyword", async () => {
    const searchChunks = vi.fn(async () => [makeChunk({ document_id: "pub-1", title: "Public Guide", score: 1.0 })]);
    const searchVector = vi.fn(async () => []);
    const app = createApp({
      db: {
        searchChunks,
        searchVector,
        getConfig: vi.fn(async () => ""),
      } as unknown as Store,
      token: "",
      publicWiki: true,
      noMcp: true,
      mcpAllowWrite: false,
      workspace: "",
      webRoot: "/tmp/nonexistent-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    const res = await app.request("/api/public/wiki/search?q=Public");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      effective_mode: string;
      degraded_reason?: string;
      results: Array<{ document_id: string }>;
    };
    expect(body.effective_mode).toBe("keyword");
    expect(body.degraded_reason).toContain("embedding is not configured");
    expect(body.results.map((r) => r.document_id)).toEqual(["pub-1"]);
  });
});
