import path from "node:path";
import type { Pool, QueryArrayConfig } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../server/app.js";
import type { Store } from "../interfaces.js";
import { graphRepo } from "./graph.js";

function createMockPool(responder: (sql: string, values: unknown[]) => unknown[][]) {
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const pool = {
    query: vi.fn(async (config: QueryArrayConfig | string, valuesArg?: unknown[]) => {
      const sql = typeof config === "string" ? config : config.text;
      const values = typeof config === "string" ? (valuesArg ?? []) : (config.values ?? []);
      queries.push({ sql, values });
      return { rows: responder(sql, values) };
    }),
  } as unknown as Pool;
  return { pool, queries };
}

describe("graphRepo (postgres knowledge graph)", () => {
  it("uses COUNT(dr.source_document_id) and assigns link_count=0 to orphan wiki nodes", async () => {
    const { pool, queries } = createMockPool((sql) => {
      if (sql.includes("FROM documents d") && sql.includes("LEFT JOIN document_references dr")) {
        return [
          ["wiki/concepts/hub.md", "doc-hub", "Hub", "concept", 1],
          ["wiki/concepts/leaf.md", "doc-leaf", "Leaf", "entity", 1],
          ["wiki/experiences/orphan.md", "doc-orphan", "Orphan Note", "experience", 0],
        ];
      }
      if (sql.includes("FROM document_references dr") && sql.includes("JOIN documents src")) {
        return [["wiki/concepts/hub.md", "wiki/concepts/leaf.md", "links_to"]];
      }
      return [];
    });

    const repo = graphRepo(pool, "space-1");
    const graph = await repo.buildKnowledgeGraph(100);

    const wikiNodeSql = queries[0]?.sql ?? "";
    expect(wikiNodeSql).toContain("COUNT(dr.source_document_id) AS cnt");
    expect(wikiNodeSql).not.toContain("COUNT(*) AS cnt");

    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    expect(byId.get("wiki/experiences/orphan.md")).toMatchObject({
      document_id: "doc-orphan",
      type: "experience",
      folder_path: "experiences",
      domain: "wiki",
      in_degree: 0,
      out_degree: 0,
      link_count: 0,
    });
    expect(byId.get("wiki/concepts/hub.md")).toMatchObject({
      folder_path: "concepts",
      domain: "wiki",
      in_degree: 0,
      out_degree: 1,
      link_count: 1,
    });
    expect(byId.get("wiki/concepts/leaf.md")).toMatchObject({
      folder_path: "concepts",
      domain: "wiki",
      in_degree: 1,
      out_degree: 0,
      link_count: 1,
    });
    expect(graph.edges).toEqual([
      { source: "wiki/concepts/hub.md", target: "wiki/concepts/leaf.md", type: "links_to" },
    ]);
  });

  it("filters to orphan nodes only when orphansOnly=true", async () => {
    const { pool } = createMockPool((sql) => {
      if (sql.includes("FROM documents d") && sql.includes("LEFT JOIN document_references dr")) {
        return [
          ["wiki/concepts/a.md", "doc-a", "A", "concept", 1],
          ["wiki/concepts/b.md", "doc-b", "B", "concept", 1],
          ["wiki/notes/lonely.md", "doc-lonely", "Lonely", "page", 0],
        ];
      }
      if (sql.includes("FROM document_references dr") && sql.includes("JOIN documents src")) {
        return [["wiki/concepts/a.md", "wiki/concepts/b.md", "links_to"]];
      }
      return [];
    });

    const repo = graphRepo(pool, "space-1");
    const graph = await repo.buildKnowledgeGraph(100, { orphansOnly: true });

    expect(graph.total_nodes).toBe(1);
    expect(graph.nodes.map((n) => n.id)).toEqual(["wiki/notes/lonely.md"]);
    expect(graph.nodes[0]?.link_count).toBe(0);
    expect(graph.edges).toEqual([]);
  });

  it("loads three-domain graph (wiki + mirror + archives) with cross-domain edges and accurate degrees", async () => {
    const { pool } = createMockPool((sql) => {
      if (sql.includes("FROM documents d") && sql.includes("LEFT JOIN document_references dr")) {
        return [["wiki/concepts/order.md", "doc-order", "Order Concept", "concept", 0]];
      }
      if (sql.includes("FROM document_references dr") && sql.includes("JOIN documents src")) {
        return [];
      }
      if (sql.includes("FROM mirror_items")) {
        return [
          ["m-flow-1", "flows", "order-flow", "Order Flow", "trade"],
          ["m-ent-1", "entities", "order-entity", "Order Entity", "trade"],
        ];
      }
      if (sql.includes("FROM mirror_links")) {
        return [
          ["m-flow-1", "mirror_item", "m-ent-1", "uses_entity"],
          ["m-flow-1", "wiki_document", "doc-order", "documents"],
          ["m-ent-1", "archive_file", "arch-1", "sourced_from"],
        ];
      }
      if (sql.includes("FROM archive_files")) {
        return [["arch-1", "prd.pdf", "Order PRD", "pdf", "specs"]];
      }
      if (sql.includes("FROM document_archive_sources")) {
        return [["arch-1", "wiki/concepts/order.md", "ingest_source"]];
      }
      return [];
    });

    const repo = graphRepo(pool, "space-1");
    const graph = await repo.buildKnowledgeGraph(200, {
      includeDomains: ["wiki", "mirror", "archives"],
    });

    expect(graph.total_nodes).toBe(4);
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    expect(byId.get("mirror:m-flow-1")).toMatchObject({
      domain: "mirror",
      type: "flows",
      folder_path: "trade",
      in_degree: 0,
      out_degree: 2,
      link_count: 2,
    });
    expect(byId.get("mirror:m-ent-1")).toMatchObject({
      domain: "mirror",
      type: "entities",
      in_degree: 1,
      out_degree: 1,
      link_count: 2,
    });
    expect(byId.get("archive:arch-1")).toMatchObject({
      domain: "archive",
      type: "pdf",
      folder_path: "specs",
      in_degree: 1,
      out_degree: 1,
      link_count: 2,
    });
    expect(byId.get("wiki/concepts/order.md")).toMatchObject({
      domain: "wiki",
      in_degree: 2,
      out_degree: 0,
      link_count: 2,
    });
    expect(graph.edges).toHaveLength(4);
  });
});

describe("GET /api/v1/graph query parameter routing", () => {
  it("parses include_domains and orphans_only while keeping legacy default call shape", async () => {
    const buildKnowledgeGraph = vi.fn(async () => ({
      nodes: [],
      edges: [],
      total_nodes: 0,
      truncated: false,
    }));

    const app = createApp({
      db: { buildKnowledgeGraph } as unknown as Store,
      token: "",
      workspace: "",
      webRoot: "/tmp/nonexistent-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    const legacyRes = await app.request("/api/v1/graph?limit=80&folder=concepts");
    expect(legacyRes.status).toBe(200);
    expect(buildKnowledgeGraph).toHaveBeenNthCalledWith(1, 80, "concepts");

    const multiRes = await app.request(
      "/api/v1/graph?limit=120&folder=trade&include_domains=wiki,mirror,archives,invalid&orphans_only=true",
    );
    expect(multiRes.status).toBe(200);
    expect(buildKnowledgeGraph).toHaveBeenNthCalledWith(2, 120, {
      folderPrefix: "trade",
      includeDomains: ["wiki", "mirror", "archives"],
      orphansOnly: true,
    });
  });
});
