import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CanonicalPageConflictError } from "../engine/canonical.js";
import { createApp } from "../server/app.js";
import type { DocumentCatalogEntry, Store } from "../store/interfaces.js";
import { CANONICAL_METADATA_COLUMNS, revisionsRepo } from "../store/postgres/revisions.js";
import {
  DEFAULT_SPACE_ID,
  type ArchiveFile,
  type ArchiveSearchHit,
  type ChangeSet,
  type Document,
  type IngestJob,
  type MirrorSearchHit,
  type PageWrite,
  type RefEdge,
  type ReferenceEntryInput,
  type SearchChunk,
} from "../store/types.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function sha256(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

function makeDoc(overrides: Partial<Document> & { id: string; relative_path: string; content: string }): Document {
  const filename = overrides.filename ?? path.posix.basename(overrides.relative_path);
  const dir = `/${path.posix.dirname(overrides.relative_path)}/`;
  return {
    space_id: DEFAULT_SPACE_ID,
    user_id: "default",
    filename,
    title: overrides.title ?? filename.replace(/\.md$/, ""),
    path: dir,
    source_kind: "wiki",
    file_type: "md",
    file_size: Buffer.byteLength(overrides.content, "utf8"),
    document_number: 1,
    status: "ready",
    page_count: 1,
    tags: [],
    date: "2026-12-30",
    metadata: "{}",
    error_message: "",
    version: 1,
    parser: "md",
    content_hash: sha256(overrides.content),
    stale_since: "",
    highlights: "[]",
    created_at: "2026-12-30T00:00:00Z",
    updated_at: "2026-12-30T00:00:00Z",
    page_type: "concept",
    aliases: [],
    ...overrides,
  };
}

describe("P2-1 direct write DB read reduction", () => {
  it("reduces space catalog reads from 2 to 1 on direct document create while keeping reference entries & edges intact", async () => {
    const workspace = mkdtempSync(path.join(os.tmpdir(), "llmwiki-p2-write-"));
    tempDirs.push(workspace);

    const targetDoc = makeDoc({
      id: "doc-target",
      relative_path: "wiki/engineering/caching/redis-pool.md",
      title: "Redis Pool",
      aliases: ["PoolManager"],
      content: "# Redis Pool\nDetails.",
    });
    const docs = new Map<string, Document>([[targetDoc.id, targetDoc]]);
    const storedEntries: ReferenceEntryInput[] = [];
    const storedRefs: RefEdge[] = [];

    const toCatalogEntry = (d: Document): DocumentCatalogEntry => ({
      id: d.id,
      filename: d.filename,
      title: d.title,
      path: d.path,
      relative_path: d.relative_path,
      source_kind: d.source_kind,
      deleted_at: d.deleted_at,
      archived_at: d.archived_at,
      aliases: d.aliases,
    });

    const listDocumentCatalog = vi.fn(async () => [...docs.values()].map(toCatalogEntry));
    const listDocumentsFiltered = vi.fn(async () => [...docs.values()]);
    let seq = 10;

    const store = {
      spaceId: DEFAULT_SPACE_ID,
      getConfig: vi.fn(async () => ""),
      getAllConfig: vi.fn(async () => ({})),
      createActivityLog: vi.fn(async () => undefined),
      listFolders: vi.fn(async () => []),
      listDocumentCatalog,
      listDocumentsFiltered,
      getDocument: vi.fn(async (id: string) => docs.get(id) ?? null),
      getDocumentByRelativePath: vi.fn(async (rel: string) => {
        for (const d of docs.values()) if (d.relative_path === rel) return d;
        return null;
      }),
      listReferenceEntries: vi.fn(async () =>
        storedEntries.map((e) => ({
          ...e,
          targetTitle: targetDoc.title,
          targetPath: targetDoc.path,
          targetFilename: targetDoc.filename,
        })),
      ),
      replaceReferenceEntriesInTx: vi.fn(async (_docId: string, entries: ReferenceEntryInput[]) => {
        storedEntries.splice(0, storedEntries.length, ...entries);
      }),
      replaceReferencesInTx: vi.fn(async (_docId: string, edges: RefEdge[]) => {
        storedRefs.splice(0, storedRefs.length, ...edges);
      }),
      applyChangeSet: vi.fn(async (_cs: ChangeSet, writes: PageWrite[]) => {
        for (const w of writes) {
          if (w.document) {
            const id = w.document.id || `doc-${++seq}`;
            const saved: Document = { ...w.document, id, version: 0 };
            w.document.id = id;
            w.document.version = 0;
            docs.set(id, saved);
          }
        }
      }),
    } as unknown as Store;

    const app = createApp({
      db: store,
      token: "",
      workspace,
      webRoot: "/tmp/no-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    const content = [
      "---",
      "title: Cache Guide",
      "type: concept",
      "date: 2026-12-30",
      "---",
      "",
      "# Cache Guide",
      "See [[PoolManager]] for connection tuning.",
      "",
      "## Related",
      "- [[Redis Pool]] — core pool design",
    ].join("\n");

    const res = await app.request("/api/v1/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "cache-guide.md",
        path: "/wiki/engineering/caching/",
        title: "Cache Guide",
        content,
      }),
    });

    expect(res.status).toBe(201);
    // Single space catalog read shared across storeReferenceEntries + rebuildReferences!
    expect(listDocumentCatalog).toHaveBeenCalledTimes(1);
    expect(listDocumentsFiltered).toHaveBeenCalledTimes(0);
    expect(storedEntries).toHaveLength(1);
    expect(storedEntries[0]?.targetDocumentId).toBe("doc-target");
    expect(storedRefs.some((e) => e.target_id === "doc-target")).toBe(true);
  });

  it("reduces space catalog reads from 2 to 1 on direct text ingest via commitDirectIngest", async () => {
    const workspace = mkdtempSync(path.join(os.tmpdir(), "llmwiki-p2-direct-"));
    tempDirs.push(workspace);

    const targetDoc = makeDoc({
      id: "doc-peer",
      relative_path: "wiki/engineering/caching/eviction.md",
      title: "Cache Eviction",
      content: "# Cache Eviction",
    });
    const docs = new Map<string, Document>([[targetDoc.id, targetDoc]]);
    const listDocumentCatalog = vi.fn(async () =>
      [...docs.values()].map((d) => ({
        id: d.id,
        filename: d.filename,
        title: d.title,
        path: d.path,
        relative_path: d.relative_path,
        source_kind: d.source_kind,
        aliases: d.aliases,
      })),
    );
    const listDocumentsFiltered = vi.fn(async () => [...docs.values()]);
    const storedRefs: RefEdge[] = [];

    const store = {
      spaceId: DEFAULT_SPACE_ID,
      getConfig: vi.fn(async () => ""),
      getAllConfig: vi.fn(async () => ({})),
      createActivityLog: vi.fn(async () => undefined),
      listFolders: vi.fn(async () => []),
      listDocumentCatalog,
      listDocumentsFiltered,
      getDocument: vi.fn(async (id: string) => docs.get(id) ?? null),
      getDocumentByRelativePath: vi.fn(async (rel: string) => {
        for (const d of docs.values()) if (d.relative_path === rel) return d;
        return null;
      }),
      createArchiveFolder: vi.fn(async () => undefined),
      getArchiveFileByRelativePath: vi.fn(async () => null),
      findArchiveFileBySha256: vi.fn(async () => null),
      createArchiveFile: vi.fn(async (file: ArchiveFile) => ({ ...file, id: "af-direct-1" })),
      listReferenceEntries: vi.fn(async () => []),
      replaceReferenceEntriesInTx: vi.fn(async () => undefined),
      replaceReferencesInTx: vi.fn(async (_docId: string, edges: RefEdge[]) => {
        storedRefs.splice(0, storedRefs.length, ...edges);
      }),
      commitDirectIngest: vi.fn(async (input) => {
        const doc = { ...input.write.document!, id: "doc-new-direct", version: 0 };
        docs.set(doc.id, doc);
        const job: IngestJob = {
          ...input.job,
          id: "job-direct-1",
          status: "succeeded",
          execution_mode: "direct",
        };
        return { change_set_id: input.changeSet.id || "cs-1", document: doc, job };
      }),
    } as unknown as Store;

    const app = createApp({
      db: store,
      token: "",
      workspace,
      webRoot: "/tmp/no-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    const res = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "# Direct Note\nLinks to [[Cache Eviction]].\n",
        title: "Direct Note",
        filename: "direct-note.md",
        mode: "direct",
        target_path: "wiki/engineering/caching/direct-note.md",
      }),
    });

    expect(res.status).toBe(201);
    expect(listDocumentCatalog).toHaveBeenCalledTimes(1);
    expect(listDocumentsFiltered).toHaveBeenCalledTimes(0);
    expect(storedRefs.some((e) => e.target_id === "doc-peer")).toBe(true);
  });

  it("canonical conflict SQL excludes full content body while preserving alias, case, soft-delete, and folder semantics", async () => {
    expect(CANONICAL_METADATA_COLUMNS).not.toMatch(/\bcontent\b/i);

    const executedSql: string[] = [];
    // Columns in CANONICAL_METADATA_COLUMNS:
    // [id, filename, title, relative_path, source_kind, deleted_at, archived_at, aliases]
    const mockExistingRows: unknown[][] = [
      [
        "doc-existing-1",
        "alpha-service.md",
        "Alpha Service",
        "wiki/engineering/core/alpha-service.md",
        "wiki",
        "",
        "",
        JSON.stringify(["AlphaSvc", "core_alpha"]),
      ],
    ];

    const client = {
      query: vi.fn(async (arg: string | { text: string; rowMode?: string }) => {
        const sql = typeof arg === "string" ? arg : arg.text;
        executedSql.push(sql);
        if (sql.includes("FROM documents") && sql.includes("source_kind='wiki'")) {
          return { rows: mockExistingRows };
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
    const repo = revisionsRepo(pool, DEFAULT_SPACE_ID);

    // 1. Alias + case-insensitive conflict across folders triggers CanonicalPageConflictError
    const aliasConflictDoc = makeDoc({
      id: "",
      relative_path: "wiki/engineering/other/core-alpha-copy.md",
      filename: "core-alpha-copy.md",
      title: "CORE ALPHA",
      content: "# CORE ALPHA\nLarge body",
    });

    await expect(
      repo.applyChangeSet(
        { id: "", kind: "manual", summary: "test alias conflict", page_count: 1, created_at: "" },
        [{ relative_path: aliasConflictDoc.relative_path, document: aliasConflictDoc, operation: "create", chunks: [], refs: [] }],
      ),
    ).rejects.toThrow(CanonicalPageConflictError);

    const canonicalQuery = executedSql.find((s) => s.includes("FROM documents") && s.includes("source_kind='wiki'"));
    expect(canonicalQuery).toBeDefined();
    expect(canonicalQuery).not.toMatch(/\bcontent\b/i);
    expect(canonicalQuery).toContain("COALESCE(deleted_at,'')=''");
    expect(canonicalQuery).toContain("COALESCE(archived_at,'')=''");

    // 2. Non-business (sources) write skips canonical scan completely
    executedSql.length = 0;
    const sourceDoc = makeDoc({
      id: "",
      relative_path: "wiki/sources/raw-note.md",
      filename: "raw-note.md",
      title: "Alpha Service",
      content: "# Alpha Service",
    });
    // Only test that canonical scan SQL is skipped before insertChangeSet
    await repo.applyChangeSet(
      { id: "cs-src", kind: "manual", summary: "source page", page_count: 1, created_at: "" },
      [{ relative_path: sourceDoc.relative_path, document: sourceDoc, operation: "create", chunks: [], refs: [] }],
    );
    expect(executedSql.some((s) => s.includes("source_kind='wiki'") && s.includes("COALESCE(aliases"))).toBe(false);
  });
});

describe("P2-1 search view=unified payload projection", () => {
  it("returns identical unified_results order/content and reduces serialized JSON bytes by >=40%", async () => {
    const padBody = "Detailed technical documentation about distributed cache invalidation and lease management. ".repeat(6);
    const wikiHits: SearchChunk[] = Array.from({ length: 12 }, (_, i) => ({
      document_id: `w-${i}`,
      space_id: DEFAULT_SPACE_ID,
      content: `${padBody} wiki-${i}`,
      snippet: `cache snippet wiki-${i}`,
      page: 1,
      header_breadcrumb: "Architecture > Cache",
      chunk_index: 0,
      filename: `wiki-${i}.md`,
      title: `Wiki Cache Doc ${i}`,
      path: "/wiki/engineering/caching/",
      relative_path: `wiki/engineering/caching/wiki-${i}.md`,
      file_type: "md",
      page_type: "concept",
      score: 20 - i,
      updated_at: "2026-12-30T00:00:00Z",
    }));
    const archiveHits: ArchiveSearchHit[] = Array.from({ length: 10 }, (_, i) => ({
      space_id: DEFAULT_SPACE_ID,
      match_type: "content",
      snippet: `${padBody.slice(0, 180)} archive-${i}`,
      score: 18 - i,
      file: {
        id: `a-${i}`,
        space_id: DEFAULT_SPACE_ID,
        folder_path: "engineering/caching",
        filename: `archive-${i}.md`,
        title: `Archive Cache Note ${i}`,
        relative_path: `engineering/caching/archive-${i}.md`,
        media_type: "text/markdown",
        kind: "markdown",
        size: 2048,
        sha256: `sha-archive-${i}`,
        storage_backend: "db",
        storage_key: "",
        origin: "upload",
        source_ref: "",
        ingest_job_id: "",
        created_at: "2026-12-30T00:00:00Z",
        updated_at: "2026-12-30T00:00:00Z",
      },
    }));
    const mirrorHits: MirrorSearchHit[] = Array.from({ length: 8 }, (_, i) => ({
      item_id: `m-${i}`,
      space_id: DEFAULT_SPACE_ID,
      category: "canvas",
      folder_path: "engineering",
      slug: `cache-canvas-${i}`,
      title: `Cache Canvas ${i}`,
      subtitle: "System topology",
      plain: `${padBody.slice(0, 180)} mirror-${i}`,
      status: "verified",
      tags: ["cache", "architecture"],
      snippet: `${padBody.slice(0, 180)} mirror-${i}`,
      score: 16 - i,
      updated_at: "2026-12-30T00:00:00Z",
    }));

    const store = {
      spaceId: DEFAULT_SPACE_ID,
      getConfig: vi.fn(async () => ""),
      listSpaces: vi.fn(async () => []),
      listMountedSpaces: vi.fn(async () => []),
      searchChunks: vi.fn(async () => wikiHits),
      searchArchiveFiles: vi.fn(async () => archiveHits),
      searchMirrorItems: vi.fn(async () => mirrorHits),
    } as unknown as Store;

    const app = createApp({
      db: store,
      token: "",
      workspace: "",
      webRoot: "/tmp/no-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    const fullRes = await app.request("/api/v1/search?q=cache&scope=all&mode=keyword&limit=20&offset=0");
    expect(fullRes.status).toBe(200);
    const fullText = await fullRes.text();
    const fullBody = JSON.parse(fullText) as Record<string, unknown>;

    const unifiedRes = await app.request(
      "/api/v1/search?q=cache&scope=all&mode=keyword&limit=20&offset=0&view=unified",
    );
    expect(unifiedRes.status).toBe(200);
    const unifiedText = await unifiedRes.text();
    const unifiedBody = JSON.parse(unifiedText) as Record<string, unknown>;

    // Identical unified_results order, content, and pagination/meta fields
    expect(unifiedBody.view).toBe("unified");
    expect(unifiedBody.unified_results).toEqual(fullBody.unified_results);
    expect(unifiedBody.unified_total).toBe(fullBody.unified_total);
    expect(unifiedBody.unified_has_more).toBe(fullBody.unified_has_more);
    expect(unifiedBody.searched_spaces).toEqual(fullBody.searched_spaces);
    expect(unifiedBody.effective_mode).toBe(fullBody.effective_mode);
    expect(unifiedBody.total_is_lower_bound).toBe(fullBody.total_is_lower_bound);

    // Redundant per-domain arrays omitted in view=unified
    expect(unifiedBody.results).toBeUndefined();
    expect(unifiedBody.archive_results).toBeUndefined();
    expect(unifiedBody.mirror_results).toBeUndefined();

    // Byte size reduction >= 40%
    const fullBytes = Buffer.byteLength(fullText, "utf8");
    const unifiedBytes = Buffer.byteLength(unifiedText, "utf8");
    const reductionRatio = (fullBytes - unifiedBytes) / fullBytes;
    expect(reductionRatio).toBeGreaterThanOrEqual(0.4);

    // Invalid view returns 400
    const badView = await app.request("/api/v1/search?q=cache&scope=all&view=invalid");
    expect(badView.status).toBe(400);
  });
});
