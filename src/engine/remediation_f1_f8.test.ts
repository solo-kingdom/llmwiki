import { Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { documentsApi } from "../api/documents.js";
import { PageLockManager } from "../ingest/lock.js";
import { rewriteBlueprintSlugLinks } from "../mirror/wiki_sync.js";
import { bearerAuth } from "../server/auth.js";
import type { Store } from "../store/interfaces.js";
import { documentsRepo } from "../store/postgres/documents.js";
import { API_KEY_PREFIX, type ApiKeyRecord, type Document, type ReferenceEntryView } from "../store/types.js";
import { runDeterministicLintFix } from "./lint_fix.js";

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
      "---\ntitle: Demo\ndate: 2026-12-01\ntype: concept\nconfidence: medium\ndescription: demo\n---\n\n# Demo\n",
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

describe("T13 remediation regressions (F-1..F-8)", () => {
  it("F-1: runDeterministicLintFix preserves reference_entries targeting mounted space documents and bumps data_revision on refOnlyUpdates", async () => {
    const localDoc = makeDoc({
      id: "doc-local",
      relative_path: "wiki/ops/local.md",
      filename: "local.md",
    });
    const sharedStore = {
      spaceId: "shared",
      listDocumentCatalog: vi.fn(async () => [
        {
          id: "shared-doc-1",
          filename: "protocol.md",
          title: "Shared Protocol",
          path: "/wiki/standards/",
          relative_path: "wiki/standards/protocol.md",
          source_kind: "wiki",
          aliases: [],
        },
      ]),
    } as unknown as Store;

    const bumpSpaceDataRevision = vi.fn(async () => 2);
    const replaceReferenceEntriesInTx = vi.fn(async () => undefined);
    const db = {
      spaceId: "default",
      listDocumentsWithContent: vi.fn(async () => [localDoc]),
      listDocumentsFiltered: vi.fn(async () => [localDoc]),
      getDocumentByRelativePath: vi.fn(async () => localDoc),
      listArchiveFiles: vi.fn(async () => []),
      listMountedSpaces: vi.fn(async () => [{ id: "shared", name: "Shared" }]),
      forSpace: vi.fn(() => sharedStore),
      listReferenceEntriesBySpace: vi.fn(async () =>
        new Map<string, ReferenceEntryView[]>([
          [
            "doc-local",
            [
              {
                kind: "related",
                rawText: "[[Shared Protocol]]",
                targetDocumentId: "shared-doc-1",
                annotation: "",
                position: 0,
                targetTitle: "Shared Protocol",
                targetPath: "/wiki/standards/",
                targetFilename: "protocol.md",
              },
              {
                kind: "related",
                rawText: "[[Truly Dead]]",
                targetDocumentId: "",
                annotation: "",
                position: 1,
                targetTitle: "",
                targetPath: "",
                targetFilename: "",
              },
            ],
          ],
        ]),
      ),
      listReferenceEntries: vi.fn(async () => []),
      replaceReferenceEntriesInTx,
      replaceReferencesInTx: vi.fn(async () => undefined),
      bumpSpaceDataRevision,
      getAllConfig: vi.fn(async () => ({})),
    } as unknown as Store;

    const res = await runDeterministicLintFix(db, {
      dry_run: false,
      rules: ["clean_dead_reference_entries"],
    });
    expect(res.by_rule.clean_dead_reference_entries).toBe(1);
    expect(replaceReferenceEntriesInTx).toHaveBeenCalledWith("doc-local", [
      expect.objectContaining({ rawText: "[[Shared Protocol]]", targetDocumentId: "shared-doc-1" }),
    ]);
    // F-2: refOnlyUpdates bumps data_revision
    expect(bumpSpaceDataRevision).toHaveBeenCalledTimes(1);
  });

  it("F-3: archiveDocuments cleans incoming document_reference_entries and outgoing entries and bumps data_revision", async () => {
    const sqls: string[] = [];
    const client = {
      query: vi.fn(async (arg: string | { text: string }) => {
        const text = typeof arg === "string" ? arg : arg.text;
        sqls.push(text);
        return { rows: [[2]], rowCount: 1 };
      }),
      release: vi.fn(),
    } as unknown as PoolClient;
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;

    const repo = documentsRepo(pool, "default");
    const count = await repo.archiveDocuments(["doc-1"]);
    expect(count).toBe(1);
    expect(
      sqls.some((s) => s.includes("UPDATE document_reference_entries") && s.includes("SET target_document_id = NULL")),
    ).toBe(true);
    expect(sqls.some((s) => s.includes("DELETE FROM document_reference_entries"))).toBe(true);
    expect(sqls.some((s) => s.includes("UPDATE spaces SET data_revision"))).toBe(true);
  });

  it("F-4 & F-8: updateDocumentMetadata validates via unified gate & returns lint_warnings; reference-entries mutations acquire PageLock", async () => {
    const existing = makeDoc({
      id: "doc-1",
      relative_path: "wiki/ops/demo.md",
      content: "---\ntitle: Demo\ndate: 2026-12-01\ntype: experience\nstatus: draft\n---\n\n# Demo\n",
      page_type: "experience",
    });
    const lockMgr = new PageLockManager();
    const lockSpy = vi.spyOn(lockMgr, "lock");
    const bumpSpaceDataRevision = vi.fn(async () => 3);

    const db = {
      spaceId: "default",
      getDocument: vi.fn(async () => ({ ...existing })),
      getDocumentByRelativePath: vi.fn(async () => existing),
      listDocumentsFiltered: vi.fn(async () => [existing]),
      listReferenceEntries: vi.fn(async () => []),
      replaceReferenceEntriesInTx: vi.fn(async () => undefined),
      replaceReferencesInTx: vi.fn(async () => undefined),
      applyChangeSet: vi.fn(async () => undefined),
      bumpSpaceDataRevision,
      createActivityLog: vi.fn(async () => undefined),
      getAllConfig: vi.fn(async () => ({})),
    } as unknown as Store;

    const app = new Hono();
    const api = documentsApi({ db, globalDb: db, workspace: "", spaceId: "default", lockMgr });
    app.patch("/api/v1/documents/:id", api.updateDocumentMetadata);
    app.put("/api/v1/documents/:id/reference-entries", api.replaceDocumentReferenceEntries);
    app.delete("/api/v1/documents/:id/reference-entries", api.deleteDocumentReferenceEntries);

    const patchRes = await app.request("/api/v1/documents/doc-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Demo Updated" }),
    });
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as { lint_warnings?: unknown[] };
    expect(Array.isArray(patchBody.lint_warnings)).toBe(true);

    const putRefsRes = await app.request("/api/v1/documents/doc-1/reference-entries", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ entries: [{ kind: "related", raw_text: "[[other]]" }] }),
    });
    expect(putRefsRes.status).toBe(200);
    expect(lockSpy).toHaveBeenCalledWith("wiki/ops/demo.md");
    expect(bumpSpaceDataRevision).toHaveBeenCalled();
  });

  it("F-7: bearerAuth allows GET /api/v1/lint/summary without default space permission", async () => {
    const app = new Hono();
    const record: ApiKeyRecord = {
      id: "key-1",
      name: "ro-work",
      prefix: `${API_KEY_PREFIX}test`,
      key_hash: "h",
      default_space_id: "default",
      scopes: { spaces: { work: "r" } },
      legacy_wildcard: false,
      user_id: null,
      created_at: "2026-12-01T00:00:00Z",
      last_used_at: null,
      revoked_at: null,
    };
    app.use(
      "*",
      bearerAuth(() => "secret-token", {
        findApiKeyByHash: vi.fn(async () => record),
        touchApiKey: vi.fn(async () => undefined),
      }),
    );
    app.get("/api/v1/lint/summary", (c) => c.json({ ok: true }));
    app.get("/api/v1/lint", (c) => c.json({ ok: true }));

    const authHeader = { authorization: `Bearer ${API_KEY_PREFIX}test_key_value_0123456789abcdef` };
    const summaryRes = await app.request("/api/v1/lint/summary", { headers: authHeader });
    expect(summaryRes.status).toBe(200);

    const lintRes = await app.request("/api/v1/lint", { headers: authHeader });
    expect(lintRes.status).toBe(403);
  });

  it("F-8: rewriteBlueprintSlugLinks preserves optional #anchor and |label", () => {
    const src = "See [[blueprint:entities/old-order#schema|Order Schema]] and [[mirror:entities/old-order#v2]].";
    const res = rewriteBlueprintSlugLinks(src, "entities", "old-order", "new-order");
    expect(res.changed).toBe(true);
    expect(res.content).toBe(
      "See [[blueprint:entities/new-order#schema|Order Schema]] and [[mirror:entities/new-order#v2]].",
    );
  });
});
