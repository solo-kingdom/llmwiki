import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";
import type { SearchChunk } from "../store/types.js";
import type { ApiContext } from "./context.js";
import {
  buildSearchSnippet,
  buildUnifiedSearchResults,
  fuseMirrorSearch,
  fuseSearch,
  hybridMirrorSearchDetailed,
  hybridSearchDetailed,
  isSingleIdentifierQuery,
} from "./search.js";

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

  it("strips YAML frontmatter before generating snippet", () => {
    const content = [
      "---",
      "title: Secret Frontmatter Title",
      "tags: [internal, yaml-key]",
      "---",
      "",
      "真实正文内容关于连接池重试策略。",
    ].join("\n");
    const snippet = buildSearchSnippet(content, "重试策略", 100);
    expect(snippet).toBe("真实正文内容关于连接池重试策略。");
    expect(snippet).not.toContain("Secret Frontmatter");
    expect(snippet).not.toContain("yaml-key");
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

  it("marks dual-path hits as hybrid, boosts alias/symptom exact hits, and decays deprecated pages", () => {
    const kw = [
      makeChunk({ document_id: "doc-old", title: "Legacy Cache", page_status: "deprecated", score: 1.5 }),
      makeChunk({ document_id: "doc-both", title: "Redis Cache", score: 1.2 }),
      makeChunk({ document_id: "doc-alias", title: "Connection Guide", aliases: ["pool_oom"], symptoms: ["OOM killed"], score: 1.0 }),
    ];
    const sem = [
      makeChunk({ document_id: "doc-old", title: "Legacy Cache", page_status: "deprecated", score: 0.85 }),
      makeChunk({ document_id: "doc-both", title: "Redis Cache", score: 0.85 }),
    ];

    const fused = fuseSearch(kw, sem, 10, { query: "cache", minCosine: 0.48 });
    expect(fused.find((r) => r.document_id === "doc-both")?.match_type).toBe("hybrid");
    expect(fused.find((r) => r.document_id === "doc-alias")?.match_type).toBe("keyword");
    // Deprecated doc-old receives 0.75 decay, allowing active doc-both to overtake it
    expect(fused[0]?.document_id).toBe("doc-both");

    // Alias / symptom exact hit boost
    const aliasBoosted = fuseSearch(
      [
        makeChunk({ document_id: "plain-1", title: "Plain Page", score: 1.0 }),
        makeChunk({ document_id: "alias-1", title: "Other Page", aliases: ["pool_oom"], score: 0.9 }),
      ],
      [],
      10,
      { query: "pool_oom", minCosine: 0.48 },
    );
    expect(aliasBoosted[0]?.document_id).toBe("alias-1");
  });

  it("fuseMirrorSearch marks dual-path hits as hybrid, boosts aliases, and decays deprecated items", () => {
    const baseHit = {
      space_id: "default",
      category: "entities" as const,
      folder_path: "core",
      subtitle: "",
      plain: "desc",
      tags: [],
      snippet: "desc",
      updated_at: "2026-12-01T00:00:00Z",
    };
    const kw = [
      { ...baseHit, item_id: "m-old", slug: "old-order", title: "Order", status: "deprecated" as const, score: 10 },
      { ...baseHit, item_id: "m-new", slug: "order-v2", title: "Order", status: "verified" as const, aliases: ["t_order"], score: 9 },
    ];
    const sem = [
      { ...baseHit, item_id: "m-old", slug: "old-order", title: "Order", status: "deprecated" as const, score: 0.9 },
      { ...baseHit, item_id: "m-new", slug: "order-v2", title: "Order", status: "verified" as const, score: 0.9 },
    ];
    const fused = fuseMirrorSearch(kw, sem, 10, { query: "Order", minCosine: 0.48 });
    expect(fused[0]?.item_id).toBe("m-new");
    expect(fused[0]?.match_type).toBe("hybrid");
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
    expect(res.results[0]?.match_type).toBe("hybrid");
    // Hybrid mode oversamples candidate pool: Math.min(200, Math.max(10 * 3, 40)) === 40
    expect(searchChunks).toHaveBeenCalledWith("Target", 40, "wiki", {});
    expect(searchVector).toHaveBeenCalledWith(
      [0.3, 0.4],
      "qwen3-embedding:8b",
      40,
      "wiki",
      expect.objectContaining({ min_cosine: 0.48 }),
    );
  });

  it("degrades immediately to keyword when query embedding exceeds timeoutMs", async () => {
    const searchChunks = vi.fn(async () => [makeChunk({ document_id: "kw-fast", score: 1.0 })]);
    const searchVector = vi.fn(async () => []);
    const resolveClient = vi.fn(async () => ({
      client: {
        embeddings: vi.fn(
          () =>
            new Promise<number[][]>((resolve) => {
              setTimeout(() => resolve([[0.1, 0.2]]), 5_000);
            }),
        ),
      },
      settings: { instanceId: "inst-1", model: "qwen3-embedding:8b", dim: 2, minCosine: 0.48 },
    }));

    const started = Date.now();
    const res = await hybridSearchDetailed(
      { db: { searchChunks, searchVector } as unknown as Store } as ApiContext,
      "slow query",
      10,
      "wiki",
      {},
      "hybrid",
      undefined,
      resolveClient,
      { embeddingTimeoutMs: 40 },
    );

    expect(Date.now() - started).toBeLessThan(400);
    expect(res.effectiveMode).toBe("keyword");
    expect(res.degradedReason).toContain("embedding timeout");
    expect(res.results.map((r) => r.document_id)).toEqual(["kw-fast"]);
  });

  it("runs mirror keyword and vector searches concurrently in hybridMirrorSearchDetailed", async () => {
    let releaseKw!: () => void;
    let vecStartedBeforeKwDone = false;
    const kwGate = new Promise<void>((resolve) => {
      releaseKw = resolve;
    });
    const mirrorHit = {
      item_id: "m1",
      space_id: "default",
      category: "entities" as const,
      folder_path: "core",
      slug: "user",
      title: "User",
      subtitle: "",
      plain: "User entity",
      status: "verified" as const,
      tags: [],
      snippet: "User entity",
      score: 5,
      updated_at: "2026-12-01T00:00:00Z",
    };
    const searchMirrorItems = vi.fn(async () => {
      await kwGate;
      return [mirrorHit];
    });
    const searchMirrorVector = vi.fn(async () => {
      vecStartedBeforeKwDone = true;
      releaseKw();
      return [{ ...mirrorHit, score: 0.88 }];
    });
    const resolveClient = vi.fn(async () => ({
      client: { embeddings: vi.fn(async () => [[0.1, 0.9]]) },
      settings: { instanceId: "inst-1", model: "bge-m3", dim: 2, minCosine: 0.48 },
    }));

    const res = await hybridMirrorSearchDetailed(
      { db: { searchMirrorItems, searchMirrorVector } as unknown as Store } as ApiContext,
      "User",
      10,
      {},
      "hybrid",
      undefined,
      resolveClient,
    );

    expect(vecStartedBeforeKwDone).toBe(true);
    expect(res.effectiveMode).toBe("hybrid");
    expect(res.results[0]?.match_type).toBe("hybrid");
  });
});

describe("GET /api/v1/search scope=all unified results and filter passthrough", () => {
  it("returns unified_results and forwards tags to archives and status to mirror", async () => {
    const searchChunks = vi.fn(async () => [
      makeChunk({ document_id: "w1", title: "Gateway Wiki", score: 1.4 }),
    ]);
    const searchArchiveFiles = vi.fn(async () => [
      {
        file: {
          id: "a1",
          space_id: "default",
          folder_path: "specs",
          filename: "gateway.md",
          title: "Gateway Spec",
          relative_path: "specs/gateway.md",
          media_type: "text/markdown",
          kind: "markdown" as const,
          size: 120,
          sha256: "abc",
          storage_backend: "db" as const,
          storage_key: "",
          origin: "upload" as const,
          source_ref: "",
          ingest_job_id: "",
          tags: ["net"],
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
        },
        space_id: "default",
        match_type: "title" as const,
        snippet: "Gateway spec snippet",
        score: 2.0,
      },
    ]);
    const searchMirrorItems = vi.fn(async () => [
      {
        item_id: "m1",
        space_id: "default",
        category: "interfaces" as const,
        folder_path: "net",
        slug: "gateway-api",
        title: "Gateway API",
        subtitle: "",
        plain: "Gateway entry interface",
        status: "verified" as const,
        tags: ["net"],
        snippet: "Gateway entry interface",
        score: 10,
        match_type: "keyword" as const,
        updated_at: "2026-12-01T00:00:00Z",
      },
    ]);

    const app = createApp({
      db: {
        searchChunks,
        searchArchiveFiles,
        searchMirrorItems,
        getConfig: vi.fn(async () => ""),
      } as unknown as Store,
      token: "",
      workspace: "",
      webRoot: "/tmp/nonexistent-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    const res = await app.request("/api/v1/search?q=gateway&scope=all&mode=keyword&tags=net&tag_mode=all&status=verified");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      results: unknown[];
      archive_results: unknown[];
      mirror_results: unknown[];
      unified_results: Array<{ domain: string; id: string }>;
      unified_total: number;
    };
    expect(body.results).toHaveLength(1);
    expect(body.archive_results).toHaveLength(1);
    expect(body.mirror_results).toHaveLength(1);
    expect(body.unified_total).toBe(3);
    expect(body.unified_results.map((u) => u.domain)).toEqual(["wiki", "mirror", "archives"]);
    expect(searchArchiveFiles).toHaveBeenCalledWith(
      "gateway",
      expect.objectContaining({ tags: ["net"], tag_mode: "all" }),
    );
    expect(searchMirrorItems).toHaveBeenCalledWith(
      "gateway",
      expect.objectContaining({ status: "verified", tags: ["net"] }),
    );
    expect(buildUnifiedSearchResults([], [], []).length).toBe(0);
  });

  it("calls the embedding endpoint only once when scope=all runs wiki and mirror hybrid search", async () => {
    let embedCalls = 0;
    const server: Server = createServer((req, res) => {
      embedCalls += 1;
      req.resume();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ index: 0, embedding: [0.5, 0.5] }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;

    try {
      const searchChunks = vi.fn(async () => [
        makeChunk({ document_id: "w1", title: "Gateway Wiki", score: 1.2 }),
      ]);
      const searchVector = vi.fn(async () => [
        makeChunk({ document_id: "w1", title: "Gateway Wiki", score: 0.85 }),
      ]);
      const searchMirrorItems = vi.fn(async () => []);
      const searchMirrorVector = vi.fn(async () => [
        {
          item_id: "m1",
          space_id: "default",
          category: "interfaces" as const,
          folder_path: "net",
          slug: "gateway",
          title: "Gateway",
          subtitle: "",
          plain: "Gateway API",
          status: "verified" as const,
          tags: [],
          snippet: "Gateway API",
          score: 0.9,
          match_type: "semantic" as const,
          updated_at: "2026-12-01T00:00:00Z",
        },
      ]);

      const app = createApp({
        db: {
          searchChunks,
          searchVector,
          searchArchiveFiles: vi.fn(async () => []),
          searchMirrorItems,
          searchMirrorVector,
          getConfig: vi.fn(async (key: string) => {
            if (key === "embedding_instance_id") return "inst-local";
            if (key === "embedding_model") return "test-embed";
            if (key === "embedding_min_cosine") return "0.48";
            return "";
          }),
          getProviderInstance: vi.fn(async () => ({
            id: "inst-local",
            catalog_id: "openai",
            name: "Local",
            api_format: "openai",
            base_url: baseUrl,
            api_key: "sk-test",
            models: ["test-embed"],
          })),
          getProviderInfo: vi.fn(async () => ({ id: "openai", api_format: "openai", api_base: baseUrl })),
        } as unknown as Store,
        token: "",
        workspace: "",
        webRoot: "/tmp/nonexistent-web",
        skillsRoot: path.resolve(process.cwd(), "skills"),
      });

      const res = await app.request("/api/v1/search?q=gateway&scope=all&mode=hybrid");
      expect(res.status).toBe(200);
      expect(embedCalls).toBe(1);
      expect(searchVector).toHaveBeenCalledTimes(1);
      expect(searchMirrorVector).toHaveBeenCalledTimes(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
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
        getConfig: vi.fn(async (key: string) => (key === "public_wiki_enabled" ? "true" : "")),
      } as unknown as Store,
      token: "",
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
