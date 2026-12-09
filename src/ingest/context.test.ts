import { describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import type { SearchChunk } from "../store/types.js";
import { ContextResolver } from "./context.js";

function makeChunk(id: string, relPath: string, title: string, score: number): SearchChunk {
  return {
    document_id: id,
    content: "sample",
    page: 1,
    header_breadcrumb: "",
    chunk_index: 0,
    filename: relPath.split("/").pop() ?? relPath,
    title,
    path: relPath,
    relative_path: relPath,
    file_type: "md",
    score,
  };
}

describe("ContextResolver.resolveRelatedSubset", () => {
  it("uses hybrid vector recall when embeddings are available", async () => {
    const searchChunks = vi.fn(async () => [makeChunk("d1", "wiki/kw.md", "Keyword Hit", 0.9)]);
    const searchVector = vi.fn(async () => [makeChunk("d2", "wiki/sem.md", "Semantic Hit", 0.75)]);
    const db = {
      searchChunks,
      searchVector,
      listWikiGraphEdges: vi.fn(async () => []),
      getConfig: vi.fn(async () => ""),
    } as unknown as Store;

    const resolver = new ContextResolver(db, "/tmp/ws", async () => ({
      client: { embeddings: vi.fn(async () => [[0.1, 0.2]]) },
      settings: { instanceId: "inst-1", model: "qwen3-embedding:8b", dim: 2, minCosine: 0.48 },
    }));

    const entries = await resolver.resolveRelatedSubset("semantic concept query", []);
    const paths = entries.map((e) => e.relativePath);
    expect(paths).toContain("wiki/sem.md");
    expect(paths).toContain("wiki/kw.md");
    expect(searchVector).toHaveBeenCalledTimes(1);
  });

  it("gracefully degrades to keyword searchChunks when embedding is unavailable", async () => {
    const searchChunks = vi.fn(async () => [makeChunk("d1", "wiki/kw.md", "Keyword Hit", 0.9)]);
    const db = {
      searchChunks,
      searchVector: vi.fn(),
      listWikiGraphEdges: vi.fn(async () => []),
      getConfig: vi.fn(async () => ""),
    } as unknown as Store;

    const resolver = new ContextResolver(db, "/tmp/ws");
    const entries = await resolver.resolveRelatedSubset("fallback query", []);
    expect(entries.map((e) => e.relativePath)).toEqual(["wiki/kw.md"]);
  });
});
