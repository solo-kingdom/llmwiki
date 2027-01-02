import { Hono } from "hono";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { documentsApi } from "../api/documents.js";
import { lintApi } from "../api/graph.js";
import { promoteApi } from "../api/promote.js";
import { bearerAuth } from "../server/auth.js";
import type { Store } from "../store/interfaces.js";
import { archivesRepo } from "../store/postgres/archives.js";
import { chunksRepo } from "../store/postgres/chunks.js";
import { graphRepo } from "../store/postgres/graph.js";
import { MIGRATIONS } from "../store/postgres/migrations.js";
import { referenceEntriesRepo } from "../store/postgres/reference_entries.js";
import type { Document } from "../store/types.js";
import { lintDocuments, lintPages, type LintPageInput } from "./lint.js";
import {
  LINT_CODE_DEAD_LINK,
  LINT_CODE_FILENAME_NONCANONICAL,
  LINT_CODE_FOLDER_METADATA_MISSING,
  LINT_CODE_MIRROR_DEAD_LINK,
  LINT_CODE_MIRROR_FLOW_DANGLING_REF,
  LINT_CODE_MIRROR_FOLDER_METADATA_MISSING,
  LINT_CODE_ORPHAN_PAGE,
  LINT_CODE_TITLE_H1_MISMATCH,
} from "./lint_types.js";

function makeDoc(overrides: Partial<Document> = {}): Document {
  return {
    id: overrides.id ?? "doc-1",
    space_id: overrides.space_id ?? "default",
    user_id: "u1",
    filename: overrides.filename ?? "demo-page.md",
    title: overrides.title ?? "Demo Page",
    path: overrides.path ?? "/wiki/ops/",
    relative_path: overrides.relative_path ?? "wiki/ops/demo-page.md",
    source_kind: overrides.source_kind ?? "wiki",
    file_type: "md",
    file_size: 100,
    document_number: 1,
    status: "ready",
    page_count: 1,
    content:
      overrides.content ??
      "---\ntitle: Demo Page\ndate: 2026-12-01\ntype: concept\nconfidence: medium\ndescription: demo\norigin: conversation\n---\n\n# Demo Page\n\nBody.\n",
    tags: [],
    date: "2026-12-01",
    metadata: "{}",
    error_message: "",
    version: overrides.version ?? 1,
    parser: "md",
    content_hash: overrides.content_hash ?? "hash-1",
    stale_since: overrides.stale_since ?? "",
    highlights: "[]",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

describe("P0.1 stale_since pipeline & migration v30", () => {
  it("includes v30 migration cleaning empty-string stale_since to NULL", () => {
    const v30 = MIGRATIONS.find((m) => m.version === 30);
    expect(v30).toBeDefined();
    expect(v30?.statements.join("\n")).toContain("UPDATE documents SET stale_since = NULL WHERE stale_since = ''");
  });

  it("uses COALESCE(stale_since, '') != '' in findStalePages and space-scoped COALESCE = '' in propagateStaleness", async () => {
    const calls: Array<{ text: string; values: unknown[] }> = [];
    const pool = {
      query: vi.fn(async (arg: string | { text: string; values?: unknown[] }, values?: unknown[]) => {
        if (typeof arg === "string") {
          calls.push({ text: arg, values: values ?? [] });
          return { rows: [], rowCount: 1 };
        }
        calls.push({ text: arg.text, values: arg.values ?? [] });
        return { rows: [], rowCount: 0 };
      }),
    } as unknown as Pool;

    const repo = chunksRepo(pool, "space-alpha");
    await repo.findStalePages();
    await repo.propagateStaleness("doc-target");

    expect(calls[0]?.text).toContain("COALESCE(d.stale_since, '') != ''");
    expect(calls[0]?.values).toEqual(["space-alpha"]);
    expect(calls[1]?.text).toContain("COALESCE(stale_since, '') = ''");
    expect(calls[1]?.text).toContain("space_id = $2");
    expect(calls[1]?.values).toEqual(["doc-target", "space-alpha"]);
  });

  it("clears stale_since when updateDocumentContent or patchDocumentContent rewrites content", async () => {
    let savedDoc: Document | null = null;
    const staleDoc = makeDoc({
      id: "doc-stale",
      stale_since: "2026-12-01T00:00:00Z",
      content: "---\ntitle: Demo Page\ndate: 2026-12-01\ntype: concept\n---\n\n# Demo Page\n\nOld text.\n",
    });

    const db = {
      spaceId: "default",
      getDocument: vi.fn(async () => ({ ...staleDoc })),
      applyChangeSet: vi.fn(async (_cs, writes) => {
        savedDoc = writes[0]?.document ?? null;
      }),
      listDocumentsFiltered: vi.fn(async () => []),
      listReferenceEntries: vi.fn(async () => []),
      replaceReferenceEntriesInTx: vi.fn(async () => undefined),
      replaceReferencesInTx: vi.fn(async () => undefined),
      createActivityLog: vi.fn(async () => undefined),
      getAllConfig: vi.fn(async () => ({})),
    } as unknown as Store;

    const app = new Hono();
    const api = documentsApi({ db, workspace: "", spaceId: "default" });
    app.put("/api/v1/documents/:id/content", api.updateDocumentContent);
    app.patch("/api/v1/documents/:id/content", api.patchDocumentContent);

    const putRes = await app.request("/api/v1/documents/doc-stale/content", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "---\ntitle: Demo Page\ndate: 2026-12-01\ntype: concept\n---\n\n# Demo Page\n\nUpdated text.\n",
      }),
    });
    expect(putRes.status).toBe(200);
    expect(savedDoc?.stale_since).toBe("");

    savedDoc = null;
    const patchRes = await app.request("/api/v1/documents/doc-stale/content", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        edits: [{ op: "replace", old_text: "Old text.", new_text: "Patched text." }],
      }),
    });
    expect(patchRes.status).toBe(200);
    expect(savedDoc?.stale_since).toBe("");
  });
});

describe("P0.2 batch store queries, single Atlas batch fetch, and lint ETag/304", () => {
  it("groups reference entries by document_id in a single space query", async () => {
    const query = vi.fn(async () => ({
      rows: [
        ["doc-1", "related", "[[doc-2]]", "doc-2", "", 0, "Doc 2", "/wiki/ops/", "doc-2.md"],
        ["doc-1", "source", "archive:a.md", "", "note", 1, "", "", ""],
        ["doc-2", "related", "[[doc-1]]", "doc-1", "", 0, "Doc 1", "/wiki/ops/", "doc-1.md"],
      ],
    }));
    const repo = referenceEntriesRepo({ query } as unknown as Pool, "space-1");
    const map = await repo.listReferenceEntriesBySpace!();

    expect(query).toHaveBeenCalledTimes(1);
    expect(map.get("doc-1")).toHaveLength(2);
    expect(map.get("doc-2")).toHaveLength(1);
    expect(map.get("doc-1")?.[1]?.kind).toBe("source");
  });

  it("aggregates archive source counts per document in a single GROUP BY query", async () => {
    const query = vi.fn(async () => ({
      rows: [
        ["doc-1", 2],
        ["doc-2", 1],
      ],
    }));
    const repo = archivesRepo({ query } as unknown as Pool, "space-1");
    const counts = await repo.listDocumentArchiveSourceCountsBySpace!();

    expect(query).toHaveBeenCalledTimes(1);
    expect(counts.get("doc-1")).toBe(2);
    expect(counts.get("doc-2")).toBe(1);
  });

  it("uses space batch queries in lintDocuments and fetches Atlas items in a single batch call", async () => {
    const doc1 = makeDoc({ id: "doc-1", relative_path: "wiki/ops/page-a.md", filename: "page-a.md" });
    const doc2 = makeDoc({ id: "doc-2", relative_path: "wiki/ops/page-b.md", filename: "page-b.md" });

    const listReferenceEntriesBySpace = vi.fn(async () => new Map([["doc-1", []], ["doc-2", []]]));
    const listDocumentArchiveSourceCountsBySpace = vi.fn(async () => new Map([["doc-1", 1], ["doc-2", 1]]));
    const listReferenceEntries = vi.fn(async () => []);
    const listDocumentArchiveSources = vi.fn(async () => []);
    const batchGetMirrorItems = vi.fn(async () => [
      {
        id: "atlas-1",
        category: "flows",
        slug: "order-flow",
        title: "Order Flow",
        payload: {
          spec: {
            nodes: [
              { id: "n1", entity: "Order", drillDownFlowId: "missing-flow", refItemId: "missing-entity" },
            ],
          },
        },
      },
    ]);
    const getMirrorItem = vi.fn(async () => null);

    const store = {
      spaceId: "default",
      listDocumentsWithContent: vi.fn(async () => [doc1, doc2]),
      listFolders: vi.fn(async () => []),
      listArchiveFolders: vi.fn(async () => []),
      listArchiveFiles: vi.fn(async () => []),
      getSpace: vi.fn(async () => ({ id: "default", mirror_enabled: true, structure_policy_mode: "report" })),
      listReferenceEntriesBySpace,
      listDocumentArchiveSourceCountsBySpace,
      listReferenceEntries,
      listDocumentArchiveSources,
      listMirrorFolders: vi.fn(async () => []),
      listMirrorItems: vi.fn(async () => [
        {
          id: "atlas-1",
          category: "flows",
          folder_path: "",
          slug: "order-flow",
          title: "Order Flow",
          status: "verified",
          verified_at: "2026-12-01",
          created_at: "2026-12-01",
          updated_at: "2026-12-01",
        },
      ]),
      listMirrorDeadLinks: vi.fn(async () => []),
      listMirrorLinkedDocumentIds: vi.fn(async () => []),
      batchGetMirrorItems,
      getMirrorItem,
      listSourceBlobs: vi.fn(async () => []),
      getConfig: vi.fn(async () => ""),
    } as unknown as Store;

    const report = await lintDocuments(store, { today: "2026-12-10" });

    expect(listReferenceEntriesBySpace).toHaveBeenCalledTimes(1);
    expect(listDocumentArchiveSourceCountsBySpace).toHaveBeenCalledTimes(1);
    expect(listReferenceEntries).not.toHaveBeenCalled();
    expect(listDocumentArchiveSources).not.toHaveBeenCalled();
    expect(batchGetMirrorItems).toHaveBeenCalledTimes(1);
    expect(getMirrorItem).not.toHaveBeenCalled();

    const drillIssue = report.issues.find((i) => i.code === LINT_CODE_MIRROR_DEAD_LINK);
    expect(drillIssue).toMatchObject({
      domain: "mirror",
      target_type: "mirror_item",
      target_id: "atlas-1",
    });
    const flowRefIssue = report.issues.find((i) => i.code === LINT_CODE_MIRROR_FLOW_DANGLING_REF);
    expect(flowRefIssue).toMatchObject({
      domain: "mirror",
      target_type: "mirror_item",
      target_id: "atlas-1",
    });
  });

  it("supports weak ETag and 304 Not Modified on GET /api/v1/lint without re-running lintDocuments", async () => {
    let csTotal = 5;
    let csId = "cs-5";
    const listDocumentsWithContent = vi.fn(async () => [makeDoc()]);
    const db = {
      spaceId: "default",
      listDocumentsWithContent,
      listChangeSets: vi.fn(async () => ({
        changes: [{ id: csId, created_at: "2026-12-10T00:00:00Z" }],
        total: csTotal,
        limit: 1,
        offset: 0,
        has_more: false,
      })),
      getSpace: vi.fn(async () => ({
        id: "default",
        updated_at: "2026-12-10T00:00:00Z",
        structure_policy_mode: "report",
        mirror_enabled: false,
        redaction_terms: [],
      })),
      listActivityLogs: vi.fn(async () => []),
      listFolders: vi.fn(async () => []),
      listArchiveFolders: vi.fn(async () => []),
      listArchiveFiles: vi.fn(async () => []),
      listReferenceEntriesBySpace: vi.fn(async () => new Map()),
      listDocumentArchiveSourceCountsBySpace: vi.fn(async () => new Map()),
      listSourceBlobs: vi.fn(async () => []),
      getConfig: vi.fn(async () => ""),
    } as unknown as Store;

    const app = new Hono();
    app.get("/api/v1/lint", lintApi({ db, workspace: "", spaceId: "default" }).lint);

    const res1 = await app.request("/api/v1/lint");
    expect(res1.status).toBe(200);
    const etag1 = res1.headers.get("etag");
    expect(etag1).toMatch(/^W\/"[0-9a-f]+"$/);
    expect(listDocumentsWithContent).toHaveBeenCalledTimes(1);

    const res2 = await app.request("/api/v1/lint", {
      headers: { "if-none-match": etag1! },
    });
    expect(res2.status).toBe(304);
    expect(res2.headers.get("etag")).toBe(etag1);
    expect(listDocumentsWithContent).toHaveBeenCalledTimes(1);

    csTotal = 6;
    csId = "cs-6";
    const res3 = await app.request("/api/v1/lint", {
      headers: { "if-none-match": etag1! },
    });
    expect(res3.status).toBe(200);
    expect(res3.headers.get("etag")).not.toBe(etag1);
    expect(listDocumentsWithContent).toHaveBeenCalledTimes(2);
  });
});

describe("P0.3 LintIssue domain/target_type/target_id & P0.4 noise reduction + promote + graph orphan mode", () => {
  it("populates domain, target_type, and target_id across wiki docs, wiki folders, archive folders, and mirror folders", async () => {
    const doc = makeDoc({
      id: "doc-wiki-1",
      relative_path: "wiki/ops/orphan-demo.md",
      filename: "orphan-demo.md",
    });
    const store = {
      spaceId: "default",
      listDocumentsWithContent: vi.fn(async () => [doc]),
      listFolders: vi.fn(async () => [{ path: "ops", display_name: "ops", description: "", sort_order: 0, doc_count: 1 }]),
      listArchiveFolders: vi.fn(async () => [{ path: "raw-notes", display_name: "raw-notes", description: "", sort_order: 0, file_count: 0 }]),
      listArchiveFiles: vi.fn(async () => []),
      getSpace: vi.fn(async () => ({ id: "default", mirror_enabled: true, structure_policy_mode: "report" })),
      listReferenceEntriesBySpace: vi.fn(async () => new Map()),
      listDocumentArchiveSourceCountsBySpace: vi.fn(async () => new Map()),
      listMirrorFolders: vi.fn(async () => [
        { category: "entities", path: "core", display_name: "core", description: "", sort_order: 0, item_count: 0 },
      ]),
      listMirrorItems: vi.fn(async () => []),
      listMirrorDeadLinks: vi.fn(async () => []),
      listMirrorLinkedDocumentIds: vi.fn(async () => []),
      listSourceBlobs: vi.fn(async () => []),
      getConfig: vi.fn(async () => ""),
    } as unknown as Store;

    const report = await lintDocuments(store, { today: "2026-12-10" });

    expect(report.issues.find((i) => i.code === LINT_CODE_ORPHAN_PAGE)).toMatchObject({
      domain: "wiki",
      target_type: "document",
      target_id: "doc-wiki-1",
    });
    expect(
      report.issues.find((i) => i.code === LINT_CODE_FOLDER_METADATA_MISSING && i.path === "wiki/ops"),
    ).toMatchObject({
      domain: "wiki",
      target_type: "folder",
      target_id: "ops",
    });
    expect(
      report.issues.find((i) => i.code === LINT_CODE_FOLDER_METADATA_MISSING && i.path === "archives/raw-notes"),
    ).toMatchObject({
      domain: "archive",
      target_type: "archive_folder",
      target_id: "raw-notes",
    });
    expect(report.issues.find((i) => i.code === LINT_CODE_MIRROR_FOLDER_METADATA_MISSING)).toMatchObject({
      domain: "mirror",
      target_type: "mirror_folder",
      target_id: "entities/core",
    });
  });

  it("splits title_h1_mismatch from filename_noncanonical and ignores backticks/punctuation differences", () => {
    const pages: LintPageInput[] = [
      {
        id: "p1",
        relPath: "wiki/ops/nginx-config.md",
        absPath: "wiki/ops/nginx-config.md",
        subdir: "ops",
        inTypedSubdir: true,
        isSystem: false,
        isMisplaced: false,
        content: [
          "---",
          "title: 配置 `nginx.conf`（生产环境）",
          "date: 2026-12-01",
          "type: concept",
          "confidence: medium",
          "description: demo",
          "origin: conversation",
          "---",
          "",
          "# 配置 nginx.conf (生产环境)",
          "",
          "See [[archive:spec.md]] and [Report](archive:notes/report.pdf).",
        ].join("\n"),
      },
      {
        id: "p2",
        relPath: "wiki/ops/redis-cache.md",
        absPath: "wiki/ops/redis-cache.md",
        subdir: "ops",
        inTypedSubdir: true,
        isSystem: false,
        isMisplaced: false,
        content: [
          "---",
          "title: Redis 缓存策略",
          "date: 2026-12-01",
          "type: concept",
          "confidence: medium",
          "description: demo",
          "origin: conversation",
          "---",
          "",
          "# MySQL 锁排查指南",
          "",
          "Missing archive [[archive:not-found.pdf]].",
        ].join("\n"),
      },
    ];

    const report = lintPages(pages, {
      archivePaths: new Set(["spec.md", "notes/report.pdf"]),
    });

    // p1: punctuation/backtick difference is NOT flagged, archive links are NOT dead_link
    expect(report.issues.filter((i) => i.path === "wiki/ops/nginx-config.md" && i.code === LINT_CODE_TITLE_H1_MISMATCH)).toHaveLength(0);
    expect(report.issues.filter((i) => i.path === "wiki/ops/nginx-config.md" && i.code === LINT_CODE_DEAD_LINK)).toHaveLength(0);

    // p2: genuine title/H1 mismatch emits title_h1_mismatch (not filename_noncanonical)
    const mismatch = report.issues.find((i) => i.path === "wiki/ops/redis-cache.md" && i.code === LINT_CODE_TITLE_H1_MISMATCH);
    expect(mismatch).toBeDefined();
    expect(mismatch?.domain).toBe("wiki");
    expect(mismatch?.target_type).toBe("document");
    expect(mismatch?.target_id).toBe("p2");
    expect(report.issues.filter((i) => i.path === "wiki/ops/redis-cache.md" && i.code === LINT_CODE_FILENAME_NONCANONICAL)).toHaveLength(0);

    // p2: missing archive link emits dead_link
    const missingArchive = report.issues.find((i) => i.path === "wiki/ops/redis-cache.md" && i.code === LINT_CODE_DEAD_LINK);
    expect(missingArchive).toBeDefined();
  });

  it("writes status: 'ready' instead of 'indexed' on promote apply", async () => {
    let writtenDoc: Document | null = null;
    const sourceDoc = makeDoc({
      id: "doc-src",
      space_id: "private-space",
      relative_path: "wiki/ops/guide.md",
      content: "---\ntitle: Guide\ndate: 2026-12-01\ntype: concept\n---\n\n# Guide\n\nPublic content.\n",
    });

    const targetDb = {
      spaceId: "shared-space",
      listDocumentsFiltered: vi.fn(async () => []),
      getDocumentByRelativePath: vi.fn(async () => null),
      getSpace: vi.fn(async () => ({ id: "shared-space", structure_policy_mode: "legacy" })),
      getConfig: vi.fn(async () => ""),
      getAllConfig: vi.fn(async () => ({})),
      applyChangeSet: vi.fn(async (_cs, writes) => {
        writtenDoc = writes[0]?.document ?? null;
      }),
      listReferenceEntries: vi.fn(async () => []),
      replaceReferenceEntriesInTx: vi.fn(async () => undefined),
      replaceReferencesInTx: vi.fn(async () => undefined),
      createActivityLog: vi.fn(async () => undefined),
    } as unknown as Store;

    const rootDb = {
      spaceId: "private-space",
      getSpace: vi.fn(async (id: string) => ({ id, redaction_terms: [] })),
      getDocument: vi.fn(async () => sourceDoc),
      forSpace: vi.fn(() => targetDb),
    } as unknown as Store;

    const app = new Hono();
    app.use("*", bearerAuth(() => "", {}));
    app.post("/api/v1/documents/:id/promote", promoteApi({ db: rootDb, globalDb: rootDb, workspace: "", spaceId: "private-space" }).promoteDocument);

    const res = await app.request("/api/v1/documents/doc-src/promote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        target_space_id: "shared-space",
        target_path: "wiki/ops/guide.md",
        mode: "apply",
      }),
    });

    expect(res.status).toBe(201);
    expect(writtenDoc?.status).toBe("ready");
  });

  it("distinguishes isolated (0 edges) vs no_inlink (in_degree === 0) in buildKnowledgeGraph", async () => {
    let callIdx = 0;
    const pool = {
      query: vi.fn(async () => {
        callIdx += 1;
        if (callIdx % 2 === 1) {
          return {
            rows: [
              ["wiki/ops/a.md", "doc-a", "A", "concept", 1],
              ["wiki/ops/b.md", "doc-b", "B", "concept", 1],
              ["wiki/ops/c.md", "doc-c", "C", "concept", 0],
            ],
          };
        }
        return {
          rows: [["wiki/ops/a.md", "wiki/ops/b.md", "links_to"]],
        };
      }),
    } as unknown as Pool;

    const repo = graphRepo(pool, "default");
    const isolated = await repo.buildKnowledgeGraph(100, { orphansOnly: true });
    expect(isolated.nodes.map((n) => n.id)).toEqual(["wiki/ops/c.md"]);

    const noInlink = await repo.buildKnowledgeGraph(100, { orphansOnly: true, orphanMode: "no_inlink" });
    expect(noInlink.nodes.map((n) => n.id).sort()).toEqual(["wiki/ops/a.md", "wiki/ops/c.md"]);
  });
});
