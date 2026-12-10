import { describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import type { SearchChunk } from "../store/types.js";
import { ContextResolver, formatRelatedMirrorSection } from "./context.js";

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

describe("ContextResolver.resolveRelatedMirrorSubset & formatRelatedMirrorSection", () => {
  it("fuses mirror keyword and vector hits and formats concise prompt index", async () => {
    const searchMirrorItems = vi.fn(async () => [
      {
        item_id: "m1",
        category: "architecture" as const,
        slug: "ecom-overall",
        title: "电商整体架构",
        subtitle: "L0 总览",
        plain: "订单、库存与支付域交互全景",
        folder_path: "",
        snippet: "订单 支付",
        score: 0.9,
      },
    ]);
    const searchMirrorVector = vi.fn(async () => [
      {
        item_id: "m2",
        category: "entities" as const,
        slug: "order",
        title: "Order 订单主表",
        subtitle: "MySQL orders",
        plain: "核心交易实体",
        folder_path: "trade",
        snippet: "order_id",
        score: 0.82,
      },
    ]);
    const db = {
      searchMirrorItems,
      searchMirrorVector,
      getConfig: vi.fn(async () => ""),
    } as unknown as Store;

    const resolver = new ContextResolver(db, "/tmp/ws", async () => ({
      client: { embeddings: vi.fn(async () => [[0.1, 0.2]]) },
      settings: { instanceId: "inst-1", model: "qwen3-embedding:8b", dim: 2, minCosine: 0.48 },
    }));

    const hits = await resolver.resolveRelatedMirrorSubset("订单整体架构与主表");
    const ids = hits.map((h) => h.item_id);
    expect(ids).toContain("m1");
    expect(ids).toContain("m2");
    expect(searchMirrorVector).toHaveBeenCalledTimes(1);

    const zhSection = formatRelatedMirrorSection("zh", hits);
    expect(zhSection).toContain("相关魔镜资产");
    expect(zhSection).toContain("architecture/ecom-overall");
    expect(zhSection).toContain("entities/order");
    expect(zhSection).toContain("mirror_read");

    const enSection = formatRelatedMirrorSection("en", hits);
    expect(enSection).toContain("Related Mirror assets");
  });
});
