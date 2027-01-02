import { Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { buildReferencesPayload } from "../api/context.js";
import { lintApi } from "../api/graph.js";
import { resolvePoolConfig, withReadTimeout } from "../db/pool.js";
import { withAdvisoryPageLocks } from "../ingest/lock.js";
import { bearerAuth } from "../server/auth.js";
import type { Store } from "../store/interfaces.js";
import { lintSnapshotsRepo } from "../store/postgres/lint_snapshots.js";
import { MIGRATIONS } from "../store/postgres/migrations.js";
import type { Document, LintSnapshot, LintSnapshotSummary } from "../store/types.js";
import { lintDocuments, lintPages, type LintPageInput } from "./lint.js";
import { LINT_CODE_DEAD_LINK } from "./lint_types.js";

function makeDoc(overrides: Partial<Document> = {}): Document {
  return {
    id: overrides.id ?? "doc-1",
    space_id: overrides.space_id ?? "default",
    user_id: "u1",
    filename: overrides.filename ?? "demo.md",
    title: overrides.title ?? "Demo",
    path: overrides.path ?? "/wiki/ops/",
    relative_path: overrides.relative_path ?? "wiki/ops/demo.md",
    source_kind: "wiki",
    file_type: "md",
    file_size: 80,
    document_number: 1,
    status: "ready",
    page_count: 1,
    content:
      overrides.content ??
      "---\ntitle: Demo\ndate: 2026-12-01\ntype: concept\nconfidence: medium\ndescription: demo\norigin: conversation\n---\n\n# Demo\n",
    tags: [],
    date: "2026-12-01",
    metadata: "{}",
    error_message: "",
    version: 1,
    parser: "md",
    content_hash: "h1",
    stale_since: "",
    highlights: "[]",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

describe("P2.1 materialized lint snapshots, federated summary & history", () => {
  it("includes v32 migration adding spaces.data_revision and lint_snapshots table", () => {
    const v32 = MIGRATIONS.find((m) => m.version === 32);
    expect(v32).toBeDefined();
    const sql = v32!.statements.join("\n");
    expect(sql).toContain("ALTER TABLE spaces ADD COLUMN IF NOT EXISTS data_revision BIGINT");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS lint_snapshots");
  });

  it("saves, reads, lists, and fetches federated snapshots via lintSnapshotsRepo", async () => {
    const query = vi.fn(async (arg: string | { text: string; values?: unknown[] }) => {
      const text = typeof arg === "string" ? arg : arg.text;
      if (text.includes("INSERT INTO lint_snapshots")) {
        return {
          rows: [
            [
              "snap-1",
              "default",
              3,
              1,
              2,
              0,
              3,
              { page_count: 10 },
              "2026-12-10 00:00:00",
              [{ severity: "error", code: "dead_link", path: "wiki/ops/a.md", message: "dead" }],
            ],
          ],
          rowCount: 1,
        };
      }
      if (text.includes("DISTINCT ON (space_id)")) {
        return {
          rows: [
            ["snap-1", "default", 3, 1, 2, 0, 3, { page_count: 10 }, "2026-12-10 00:00:00"],
            ["snap-2", "shared", 5, 0, 1, 0, 1, { page_count: 4 }, "2026-12-10 00:00:00"],
          ],
          rowCount: 2,
        };
      }
      return { rows: [], rowCount: 0 };
    });
    const repo = lintSnapshotsRepo({ query } as unknown as Pool, "default");

    const saved = await repo.saveLintSnapshot({
      data_revision: 3,
      stats: { page_count: 10 },
      issues: [{ severity: "error", code: "dead_link", path: "wiki/ops/a.md", message: "dead" }],
    });
    expect(saved.id).toBe("snap-1");
    expect(saved.data_revision).toBe(3);

    const federated = await repo.listLatestLintSnapshotsBySpaces(["default", "shared"]);
    expect(federated).toHaveLength(2);
    expect(federated.map((s) => s.space_id)).toEqual(["default", "shared"]);
  });

  it("serves O(issues) snapshot on GET /api/v1/lint when data_revision matches, bypasses on ?refresh=1, and exposes /summary & /history", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const listDocumentsWithContent = vi.fn(async () => [makeDoc()]);
    const latestSnap: LintSnapshot = {
      id: "snap-cached",
      space_id: "default",
      data_revision: 7,
      stats: { page_count: 1, source_count: 0, active: 1, archived: 0, draft: 0, validated: 0, deprecated: 0 },
      issues: [
        { severity: "warning", code: "orphan_page", path: "wiki/ops/demo.md", message: "orphan" },
      ],
      error_count: 0,
      warning_count: 1,
      info_count: 0,
      issue_count: 1,
      created_at: `${today}T00:00:00Z`,
    };
    const historyList: LintSnapshotSummary[] = [
      {
        id: "snap-2",
        space_id: "default",
        data_revision: 7,
        error_count: 0,
        warning_count: 1,
        info_count: 0,
        issue_count: 1,
        stats: {},
        created_at: `${today}T01:00:00Z`,
      },
      {
        id: "snap-1",
        space_id: "default",
        data_revision: 6,
        error_count: 1,
        warning_count: 2,
        info_count: 0,
        issue_count: 3,
        stats: {},
        created_at: `${today}T00:00:00Z`,
      },
    ];
    const saveLintSnapshot = vi.fn(async () => ({ ...latestSnap, id: "snap-fresh" }));

    const db = {
      spaceId: "default",
      listDocumentsWithContent,
      getSpaceDataRevision: vi.fn(async () => 7),
      getLatestLintSnapshot: vi.fn(async () => latestSnap),
      saveLintSnapshot,
      listLintSnapshots: vi.fn(async () => historyList),
      listSpaces: vi.fn(async () => [
        { id: "default", name: "Default", data_revision: 7 },
        { id: "shared", name: "Shared", data_revision: 2 },
      ]),
      listLatestLintSnapshotsBySpaces: vi.fn(async () => [
        historyList[0]!,
        { ...historyList[0]!, id: "snap-s", space_id: "shared", data_revision: 2, error_count: 2, warning_count: 0, issue_count: 2 },
      ]),
      listFolders: vi.fn(async () => []),
      listArchiveFolders: vi.fn(async () => []),
      listArchiveFiles: vi.fn(async () => []),
      listReferenceEntriesBySpace: vi.fn(async () => new Map()),
      listDocumentArchiveSourceCountsBySpace: vi.fn(async () => new Map()),
      listSourceBlobs: vi.fn(async () => []),
      getSpace: vi.fn(async () => ({ id: "default", mirror_enabled: false, structure_policy_mode: "report" })),
      getConfig: vi.fn(async () => ""),
    } as unknown as Store;

    const app = new Hono();
    app.use("*", bearerAuth(() => "", {}));
    const api = lintApi({ db, globalDb: db, workspace: "", spaceId: "default" });
    app.get("/api/v1/lint", api.lint);
    app.get("/api/v1/lint/summary", api.lintSummary);
    app.get("/api/v1/lint/history", api.lintHistory);

    // 1. Snapshot fast path (does NOT call listDocumentsWithContent)
    const snapRes = await app.request("/api/v1/lint");
    expect(snapRes.status).toBe(200);
    const snapBody = (await snapRes.json()) as { from_snapshot: boolean; snapshot_id: string };
    expect(snapBody.from_snapshot).toBe(true);
    expect(snapBody.snapshot_id).toBe("snap-cached");
    expect(listDocumentsWithContent).not.toHaveBeenCalled();

    // 2. ?refresh=1 forces recompute and saves new snapshot
    const freshRes = await app.request("/api/v1/lint?refresh=1");
    expect(freshRes.status).toBe(200);
    const freshBody = (await freshRes.json()) as { from_snapshot: boolean; snapshot_id: string };
    expect(freshBody.from_snapshot).toBe(false);
    expect(freshBody.snapshot_id).toBe("snap-fresh");
    expect(listDocumentsWithContent).toHaveBeenCalledTimes(1);
    expect(saveLintSnapshot).toHaveBeenCalledTimes(1);

    // 3. Federated summary
    const sumRes = await app.request("/api/v1/lint/summary");
    expect(sumRes.status).toBe(200);
    const sumBody = (await sumRes.json()) as { total_spaces: number; total_errors: number; total_warnings: number };
    expect(sumBody.total_spaces).toBe(2);
    expect(sumBody.total_errors).toBe(2);
    expect(sumBody.total_warnings).toBe(1);

    // 4. History & trend delta
    const histRes = await app.request("/api/v1/lint/history");
    expect(histRes.status).toBe(200);
    const histBody = (await histRes.json()) as { latest_delta: { fixed_count: number; added_count: number } };
    expect(histBody.latest_delta).toMatchObject({ fixed_count: 2, added_count: 0 });
  });
});

describe("P2.2 mounted spaces cross-space link validation", () => {
  it("does not report dead_link when target exists in a mounted space", async () => {
    const pages: LintPageInput[] = [
      {
        id: "p1",
        relPath: "wiki/ops/local.md",
        absPath: "wiki/ops/local.md",
        subdir: "ops",
        inTypedSubdir: true,
        isSystem: false,
        isMisplaced: false,
        content:
          "---\ntitle: Local\ndate: 2026-12-01\ntype: concept\nconfidence: medium\ndescription: d\norigin: conversation\n---\n\n# Local\n\nSee [[Shared Protocol]] and [[Nonexistent]].\n",
      },
    ];

    const report = lintPages(pages, {
      mountedDocs: [
        {
          id: "shared-doc-1",
          filename: "shared-protocol.md",
          title: "Shared Protocol",
          path: "/wiki/standards/",
          aliases: [],
        },
      ],
    });
    const deadLinks = report.issues.filter((i) => i.code === LINT_CODE_DEAD_LINK);
    expect(deadLinks).toHaveLength(1);
    expect(deadLinks[0]?.message).toContain("Nonexistent");

    // Also verify lintDocuments loads catalogs from mounted spaces
    const sharedStore = {
      spaceId: "shared",
      listDocumentCatalog: vi.fn(async () => [
        { id: "shared-doc-1", filename: "shared-protocol.md", title: "Shared Protocol", path: "/wiki/standards/", relative_path: "wiki/standards/shared-protocol.md", source_kind: "wiki", aliases: [] },
      ]),
    } as unknown as Store;
    const localStore = {
      spaceId: "default",
      listDocumentsWithContent: vi.fn(async () => [
        makeDoc({
          id: "p1",
          relative_path: "wiki/ops/local.md",
          content:
            "---\ntitle: Local\ndate: 2026-12-01\ntype: concept\nconfidence: medium\ndescription: d\norigin: conversation\n---\n\n# Local\n\nSee [[Shared Protocol]].\n",
        }),
      ]),
      listMountedSpaces: vi.fn(async () => [{ id: "shared", name: "Shared" }]),
      forSpace: vi.fn(() => sharedStore),
      listFolders: vi.fn(async () => []),
      listArchiveFolders: vi.fn(async () => []),
      listArchiveFiles: vi.fn(async () => []),
      listReferenceEntriesBySpace: vi.fn(async () => new Map()),
      listDocumentArchiveSourceCountsBySpace: vi.fn(async () => new Map()),
      listSourceBlobs: vi.fn(async () => []),
      getSpace: vi.fn(async () => ({ id: "default", mirror_enabled: false, structure_policy_mode: "report" })),
      getConfig: vi.fn(async () => ""),
    } as unknown as Store;

    const fullReport = await lintDocuments(localStore);
    expect(fullReport.issues.filter((i) => i.code === LINT_CODE_DEAD_LINK)).toHaveLength(0);
  });
});

describe("P2.3 advisory locks, revision-based ref cache, and PG pool config", () => {
  it("acquires pg_advisory_xact_lock in deterministic sorted order", async () => {
    const lockKeys: string[] = [];
    const client = {
      query: vi.fn(async (sql: string, values?: unknown[]) => {
        if (sql.includes("pg_advisory_xact_lock") && values?.[0]) {
          lockKeys.push(String(values[0]));
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    const pool = { connect: vi.fn(async () => client) };

    const result = await withAdvisoryPageLocks(pool, "default", ["wiki/b.md", "wiki/a.md", "wiki/b.md"], async (txClient) => {
      expect(txClient).toBe(client);
      return "ok";
    });
    expect(result).toBe("ok");
    expect(lockKeys).toEqual(["llmwiki:page:default:wiki/a.md", "llmwiki:page:default:wiki/b.md"]);
  });

  it("invalidates refIndexCacheByRoot when spaces.data_revision changes", async () => {
    let rev = 1;
    const listDocumentsFiltered = vi.fn(async () => [
      makeDoc({ id: "doc-target", title: "Target", filename: "target.md", relative_path: "wiki/ops/target.md" }),
    ]);
    const db = {
      spaceId: "default",
      getSpaceDataRevision: vi.fn(async () => rev),
      listReferenceEntries: vi.fn(async () => []),
      listDocumentsFiltered,
    } as unknown as Store;

    const doc = makeDoc({ content: "See [[Target]]." });
    await buildReferencesPayload(db, doc, db);
    await buildReferencesPayload(db, doc, db);
    expect(listDocumentsFiltered).toHaveBeenCalledTimes(1);

    rev = 2;
    await buildReferencesPayload(db, doc, db);
    expect(listDocumentsFiltered).toHaveBeenCalledTimes(2);
  });

  it("reads PG_POOL_MAX and PG_STATEMENT_TIMEOUT_MS from env and sets LOCAL statement_timeout in withReadTimeout", async () => {
    const cfg = resolvePoolConfig("postgres://localhost/test", {
      PG_POOL_MAX: "25",
      PG_STATEMENT_TIMEOUT_MS: "15000",
    });
    expect(cfg.max).toBe(25);
    expect(cfg.statement_timeout).toBe(15000);

    const sqls: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        sqls.push(sql);
        return { rows: [] };
      }),
      release: vi.fn(),
    } as unknown as PoolClient;
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;

    const val = await withReadTimeout(pool, 3000, async () => 42);
    expect(val).toBe(42);
    expect(sqls).toEqual(["BEGIN READ ONLY", "SET LOCAL statement_timeout = 3000", "COMMIT"]);
  });
});
