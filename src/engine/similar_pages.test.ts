import { describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import type { Document, SearchChunk } from "../store/types.js";
import { findSimilarWikiPairs } from "./similar_pages.js";

function makeDoc(id: string, relativePath: string, title: string, content = "body text"): Document {
  return {
    id,
    user_id: "u1",
    filename: relativePath.split("/").pop() ?? relativePath,
    title,
    path: relativePath,
    relative_path: relativePath,
    source_kind: "wiki",
    file_type: "md",
    file_size: content.length,
    document_number: 1,
    status: "ready",
    page_count: 1,
    content,
    tags: [],
    date: "",
    metadata: "{}",
    error_message: "",
    version: 1,
    parser: "markdown",
    content_hash: "h",
    stale_since: "",
    highlights: "",
    created_at: "",
    updated_at: "",
  };
}

describe("findSimilarWikiPairs", () => {
  it("uses in-DB vector similarity without calling searchChunks when embeddings exist", async () => {
    const searchChunks = vi.fn(async () => []);
    const findSimilarDocumentsByVector = vi.fn(async () => ({
      embeddedDocs: 4,
      pairs: [
        {
          doc_a_id: "d1",
          path_a: "wiki/concepts/a.md",
          title_a: "Concept A",
          doc_b_id: "d2",
          path_b: "wiki/concepts/b.md",
          title_b: "Concept B",
          score: 0.87,
        },
      ],
    }));
    const db = {
      getConfig: vi.fn(async (key: string) => {
        if (key === "embedding_instance_id") return "inst-1";
        if (key === "embedding_model") return "qwen3-embedding:8b";
        return "";
      }),
      findSimilarDocumentsByVector,
      searchChunks,
      listDocuments: vi.fn(async () => []),
    } as unknown as Store;

    const pairs = await findSimilarWikiPairs(db, { limit: 10 });
    expect(pairs).toEqual([
      {
        pathA: "wiki/concepts/a.md",
        titleA: "Concept A",
        pathB: "wiki/concepts/b.md",
        titleB: "Concept B",
        score: 0.87,
        method: "vector",
      },
    ]);
    expect(searchChunks).not.toHaveBeenCalled();
  });

  it("returns empty without keyword fallback when space is vectorized and truly has no similar pairs", async () => {
    const searchChunks = vi.fn(async () => []);
    const db = {
      getConfig: vi.fn(async (key: string) => {
        if (key === "embedding_instance_id") return "inst-1";
        if (key === "embedding_model") return "qwen3-embedding:8b";
        return "";
      }),
      findSimilarDocumentsByVector: vi.fn(async () => ({ embeddedDocs: 10, pairs: [] })),
      searchChunks,
      listDocuments: vi.fn(async () => [makeDoc("d1", "wiki/a.md", "A"), makeDoc("d2", "wiki/b.md", "B")]),
    } as unknown as Store;

    const pairs = await findSimilarWikiPairs(db);
    expect(pairs).toEqual([]);
    expect(searchChunks).not.toHaveBeenCalled();
  });

  it("falls back to keyword searchChunks when embedding is unconfigured", async () => {
    const docA = makeDoc("d1", "wiki/a.md", "Doc A", "detailed content about redis cluster");
    const docB = makeDoc("d2", "wiki/b.md", "Doc B", "detailed content about redis cluster");
    const searchChunks = vi.fn(async (): Promise<SearchChunk[]> => [
      {
        document_id: "d2",
        content: docB.content,
        page: 1,
        header_breadcrumb: "",
        chunk_index: 0,
        filename: "b.md",
        title: "Doc B",
        path: "wiki/b.md",
        file_type: "md",
        score: 0.65,
      },
    ]);
    const db = {
      getConfig: vi.fn(async () => ""),
      findSimilarDocumentsByVector: vi.fn(),
      searchChunks,
      listDocuments: vi.fn(async () => [docA, docB]),
    } as unknown as Store;

    const pairs = await findSimilarWikiPairs(db, { wikiDocs: [docA, docB] });
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({
      pathA: "wiki/a.md",
      pathB: "wiki/b.md",
      method: "keyword",
      score: 0.65,
    });
    expect(db.findSimilarDocumentsByVector).not.toHaveBeenCalled();
  });

  it("loads full content via listDocumentsWithContent and resolves directory path + filename on keyword fallback", async () => {
    const docA = makeDoc(
      "d1",
      "wiki/infra/a.md",
      "Doc A",
      "---\ntitle: Doc A\n---\n\nDetailed redis cluster failover guide",
    );
    const docB = makeDoc("d2", "wiki/infra/b.md", "Doc B", "Detailed redis cluster failover guide");
    const searchChunks = vi.fn(async (query: string): Promise<SearchChunk[]> => {
      // Frontmatter should be stripped before building keyword query
      expect(query).not.toContain("title: Doc A");
      return [
        {
          document_id: "d2",
          content: docB.content,
          page: 1,
          header_breadcrumb: "",
          chunk_index: 0,
          filename: "b.md",
          title: "Doc B",
          path: "/wiki/infra/",
          relative_path: "wiki/infra/b.md",
          file_type: "md",
          score: 0.72,
        },
      ];
    });
    const listDocuments = vi.fn(async () => [
      { ...docA, content: "" },
      { ...docB, content: "" },
    ]);
    const listDocumentsWithContent = vi.fn(async () => [docA, docB]);
    const db = {
      getConfig: vi.fn(async () => ""),
      searchChunks,
      listDocuments,
      listDocumentsWithContent,
    } as unknown as Store;

    const pairs = await findSimilarWikiPairs(db);
    expect(listDocumentsWithContent).toHaveBeenCalledTimes(1);
    expect(listDocuments).not.toHaveBeenCalled();
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({
      pathA: "wiki/infra/a.md",
      pathB: "wiki/infra/b.md",
      method: "keyword",
    });
  });
});
