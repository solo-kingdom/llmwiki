import { Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { documentsApi } from "../api/documents.js";
import { promoteApi } from "../api/promote.js";
import { rebuildReferencesForChangeSet } from "../ingest/rebuild.js";
import { rewriteBlueprintSlugLinks } from "../mirror/wiki_sync.js";
import { bearerAuth } from "../server/auth.js";
import type { Store } from "../store/interfaces.js";
import { archivesRepo } from "../store/postgres/archives.js";
import { syncDocumentMetaFromContent } from "../store/postgres/doc_meta.js";
import { revisionsRepo } from "../store/postgres/revisions.js";
import type { Document, PageWrite } from "../store/types.js";
import {
  assertValidWikiDocumentMutation,
  DocumentMutationValidationError,
  prepareWikiDocumentMutation,
} from "./document_mutation.js";
import { BatchOperationError, executeWikiBatch } from "./wiki_batch.js";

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
      "---\ntitle: Demo Page\ndate: 2026-12-01\ntype: concept\n---\n\n# Demo Page\n\nBody.\n",
    tags: overrides.tags ?? ["ops"],
    date: overrides.date ?? "2026-12-01",
    metadata: overrides.metadata ?? '{"description":"old"}',
    error_message: "",
    version: overrides.version ?? 1,
    parser: "md",
    content_hash: overrides.content_hash ?? "hash-1",
    stale_since: overrides.stale_since ?? "",
    highlights: "[]",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    confidence: overrides.confidence ?? "high",
    page_status: overrides.page_status ?? "active",
    experience_kind: overrides.experience_kind ?? "",
    last_verified: overrides.last_verified ?? "2026-12-01",
    aliases: overrides.aliases ?? ["alias-1"],
    symptoms: overrides.symptoms ?? ["sym-1"],
    ...overrides,
  };
}

describe("P1.1 unified write gate (document_mutation.ts)", () => {
  it("blocks Error-level rules (experience_status_invalid, kind_invalid, confidence_invalid, date_invalid, archive_metadata_invalid)", () => {
    expect(() =>
      assertValidWikiDocumentMutation({
        relPath: "wiki/ops/bad-exp.md",
        sourceKind: "wiki",
        content: [
          "---",
          "title: Bad Exp",
          "type: experience",
          "status: stale",
          "kind: unknown-kind",
          "confidence: ultra",
          "date: 2026/13/99",
          "archive_reason: orphaned reason",
          "---",
          "",
          "# Bad Exp",
        ].join("\n"),
      }),
    ).toThrow(DocumentMutationValidationError);

    const res = prepareWikiDocumentMutation({
      relPath: "wiki/ops/bad-exp.md",
      sourceKind: "wiki",
      content: [
        "---",
        "title: Bad Exp",
        "type: experience",
        "status: stale",
        "kind: unknown-kind",
        "confidence: ultra",
        "date: 2026/13/99",
        "archive_reason: orphaned reason",
        "---",
        "",
        "# Bad Exp",
      ].join("\n"),
    });
    const errorCodes = res.errors.map((e) => e.code);
    expect(errorCodes).toContain("experience_status_invalid");
    expect(errorCodes).toContain("kind_invalid");
    expect(errorCodes).toContain("confidence_invalid");
    expect(errorCodes).toContain("date_invalid");
    expect(errorCodes).toContain("archive_metadata_invalid");
  });

  it("allows minimal draft documents and returns Warning-level issues as warnings[]", () => {
    const res = assertValidWikiDocumentMutation({
      relPath: "wiki/ops/minimal-pitfall.md",
      sourceKind: "wiki",
      content: [
        "---",
        "title: Minimal Pitfall",
        "date: 2026-12-01",
        "type: experience",
        "kind: pitfall",
        "status: draft",
        "---",
        "",
        "# Minimal Pitfall",
      ].join("\n"),
    });
    expect(res.errors).toHaveLength(0);
    const warnCodes = res.warnings.map((w) => w.code);
    expect(warnCodes).toContain("description_missing");
    expect(warnCodes).toContain("confidence_missing");
    expect(warnCodes).toContain("sources_missing");
    expect(warnCodes).toContain("symptoms_missing");
  });

  it("rejects invalid writes with HTTP 400 and returns lint_warnings[] on valid writes in documentsApi, wiki_batch, and promoteApi", async () => {
    const existing = makeDoc({ id: "doc-1", relative_path: "wiki/ops/guide.md" });
    const db = {
      spaceId: "default",
      getDocument: vi.fn(async () => ({ ...existing })),
      getDocumentByRelativePath: vi.fn(async () => null),
      getSpace: vi.fn(async (id: string) => ({ id, structure_policy_mode: "legacy", redaction_terms: [] })),
      getConfig: vi.fn(async () => ""),
      getAllConfig: vi.fn(async () => ({})),
      applyChangeSet: vi.fn(async () => undefined),
      listDocumentsFiltered: vi.fn(async () => []),
      listReferenceEntries: vi.fn(async () => []),
      replaceReferenceEntriesInTx: vi.fn(async () => undefined),
      replaceReferencesInTx: vi.fn(async () => undefined),
      createActivityLog: vi.fn(async () => undefined),
      forSpace: vi.fn(),
    } as unknown as Store;
    (db.forSpace as ReturnType<typeof vi.fn>).mockReturnValue(db);

    const app = new Hono();
    app.use("*", bearerAuth(() => "", {}));
    const docs = documentsApi({ db, globalDb: db, workspace: "", spaceId: "default" });
    const promote = promoteApi({ db, globalDb: db, workspace: "", spaceId: "default" });
    app.put("/api/v1/documents/:id/content", docs.updateDocumentContent);
    app.post("/api/v1/documents/:id/promote", promote.promoteDocument);

    // Invalid status: stale -> 400 DOCUMENT_VALIDATION_ERROR
    const badPut = await app.request("/api/v1/documents/doc-1/content", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "---\ntitle: Bad\ntype: experience\nstatus: stale\n---\n\n# Bad\n",
      }),
    });
    expect(badPut.status).toBe(400);
    const badPutBody = (await badPut.json()) as { code: string; issues: Array<{ code: string }> };
    expect(badPutBody.code).toBe("DOCUMENT_VALIDATION_ERROR");
    expect(badPutBody.issues.some((i) => i.code === "experience_status_invalid")).toBe(true);

    // Valid minimal doc -> 200 with lint_warnings[]
    const okPut = await app.request("/api/v1/documents/doc-1/content", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "---\ntitle: Ok Draft\ndate: 2026-12-01\ntype: concept\n---\n\n# Ok Draft\n",
      }),
    });
    expect(okPut.status).toBe(200);
    const okPutBody = (await okPut.json()) as { lint_warnings: Array<{ code: string }> };
    expect(okPutBody.lint_warnings.some((w) => w.code === "description_missing")).toBe(true);

    // Batch rejects invalid status with BatchOperationError(400, DOCUMENT_VALIDATION_ERROR)
    await expect(
      executeWikiBatch(db, {
        ops: [
          {
            op: "create",
            path: "/wiki/ops/",
            filename: "bad-batch.md",
            content: "---\ntitle: Bad\ntype: experience\nstatus: stale\n---\n\n# Bad\n",
          },
        ],
      }),
    ).rejects.toThrow(BatchOperationError);

    // Promote returns lint_warnings[]
    const okPromote = await app.request("/api/v1/documents/doc-1/promote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        target_space_id: "shared-space",
        target_path: "wiki/ops/promoted-guide.md",
        mode: "apply",
      }),
    });
    expect(okPromote.status).toBe(201);
    const promoteBody = (await okPromote.json()) as { lint_warnings: Array<{ code: string }> };
    expect(Array.isArray(promoteBody.lint_warnings)).toBe(true);
  });
});

describe("P1.2 derived-table atomicity & cross-domain consistency", () => {
  it("clears redundant metadata columns in syncDocumentMetaFromContent when frontmatter or tags are removed", () => {
    const doc = makeDoc({
      content: "# Plain markdown without frontmatter\n",
      tags: ["old-tag"],
      metadata: '{"description":"old"}',
      confidence: "high",
      page_status: "validated",
      experience_kind: "pitfall",
      last_verified: "2026-12-01",
      aliases: ["old-alias"],
      symptoms: ["old-symptom"],
    });
    syncDocumentMetaFromContent(doc);
    expect(doc.tags).toEqual([]);
    expect(doc.metadata).toBe("{}");
    expect(doc.confidence).toBe("");
    expect(doc.page_status).toBe("");
    expect(doc.experience_kind).toBe("");
    expect(doc.last_verified).toBe("");
    expect(doc.aliases).toEqual([]);
    expect(doc.symptoms).toEqual([]);

    const docEmptyTags = makeDoc({
      content: "---\ntitle: Cleared Tags\ndate: 2026-12-01\ntype: concept\ntags: []\n---\n\nBody.\n",
      tags: ["stale-tag"],
      metadata: '{"description":"stale"}',
    });
    syncDocumentMetaFromContent(docEmptyTags);
    expect(docEmptyTags.tags).toEqual([]);
    expect(docEmptyTags.metadata).toBe("{}");
  });

  it("persists reference_entries + document_references atomically in-tx, backfills unbound entries on create, and cleans incoming refs on soft delete", async () => {
    const executedSql: Array<{ text: string; values: unknown[] }> = [];
    const client = {
      query: vi.fn(async (arg: string | { text: string; values?: unknown[] }, values?: unknown[]) => {
        const text = typeof arg === "string" ? arg : arg.text;
        const vals = typeof arg === "string" ? (values ?? []) : (arg.values ?? []);
        executedSql.push({ text, values: vals });

        if (text.includes("SELECT COALESCE(MAX(document_number), 0) + 1")) {
          return { rows: [[1]], rowCount: 1 };
        }
        if (text.includes("SELECT DISTINCT target_document_id FROM document_reference_entries")) {
          return { rows: [["doc-target-2"]], rowCount: 1 };
        }
        if (text.includes("WHERE e.target_document_id IS NULL")) {
          return { rows: [["entry-unbound-1", "doc-referrer", "[[New Target]]"]], rowCount: 1 };
        }
        if (text.includes("FROM documents WHERE") && text.includes("FOR UPDATE")) {
          // Return existing doc on delete test, null on create test
          if (vals.includes("wiki/ops/to-delete.md")) {
            const row = new Array(36).fill("");
            row[0] = "doc-del";
            row[2] = "to-delete.md";
            row[3] = "To Delete";
            row[4] = "/wiki/ops/";
            row[5] = "wiki/ops/to-delete.md";
            row[6] = "wiki";
            row[17] = 1;
            return { rows: [row], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn(),
    } as unknown as PoolClient;

    const pool = {
      connect: vi.fn(async () => client),
    } as unknown as Pool;

    const repo = revisionsRepo(pool, "default");

    // 1. Create with ref_entries + refs -> written inside the same transaction + reverse backfill
    const createWrite: PageWrite = {
      relative_path: "wiki/ops/new-target.md",
      document: makeDoc({
        id: "doc-new",
        title: "New Target",
        filename: "new-target.md",
        relative_path: "wiki/ops/new-target.md",
        content: "---\ntitle: New Target\ndate: 2026-12-01\ntype: concept\n---\n\n# New Target\n",
      }),
      operation: "create",
      chunks: [],
      refs: [{ source_id: "doc-new", target_id: "doc-target-1", ref_type: "links_to", page: null }],
      ref_entries: [
        { kind: "related", rawText: "[[Target 2]]", targetDocumentId: "doc-target-2", annotation: "", position: 0 },
      ],
      ref_entries_mode: "replace",
    };

    await repo.applyChangeSet(
      { id: "cs-1", kind: "manual", summary: "create", page_count: 1, created_at: "" },
      [createWrite],
    );

    expect(createWrite.refs_persisted_in_tx).toBe(true);
    expect(executedSql.some((s) => s.text.includes("INSERT INTO document_reference_entries"))).toBe(true);
    expect(
      executedSql.some(
        (s) =>
          s.text.includes("UPDATE document_reference_entries SET target_document_id = $2 WHERE id = $1") &&
          s.values[0] === "entry-unbound-1" &&
          s.values[1] === "doc-new",
      ),
    ).toBe(true);

    // 2. Soft delete cleans incoming document_references + unbinds incoming document_reference_entries
    executedSql.length = 0;
    await repo.applyChangeSet(
      { id: "cs-2", kind: "manual", summary: "delete", page_count: 1, created_at: "" },
      [{ relative_path: "wiki/ops/to-delete.md", document: null, operation: "delete", chunks: [], refs: [] }],
    );

    expect(
      executedSql.some((s) =>
        s.text.includes("DELETE FROM document_references WHERE source_document_id = $1 OR target_document_id = $1"),
      ),
    ).toBe(true);
    expect(
      executedSql.some((s) =>
        s.text.includes("UPDATE document_reference_entries SET target_document_id = NULL WHERE target_document_id = $1"),
      ),
    ).toBe(true);
    expect(
      executedSql.some((s) => s.text.includes("DELETE FROM document_reference_entries WHERE document_id = $1")),
    ).toBe(true);
  });

  it("cleans mirror_links when soft-deleting an archive file", async () => {
    const sqlCalls: string[] = [];
    const client = {
      query: vi.fn(async (arg: string | { text: string }) => {
        const text = typeof arg === "string" ? arg : arg.text;
        sqlCalls.push(text);
        if (text.includes("UPDATE archive_files")) {
          const row = new Array(21).fill("");
          row[0] = "af-1";
          row[1] = "default";
          row[2] = "notes";
          row[3] = "a.md";
          row[4] = "notes/a.md";
          return { rows: [row], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      }),
      release: vi.fn(),
    } as unknown as PoolClient;
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;

    const repo = archivesRepo(pool, "default");
    const deleted = await repo.softDeleteArchiveFile!("af-1");
    expect(deleted?.id).toBe("af-1");
    expect(
      sqlCalls.some((s) =>
        s.includes("DELETE FROM mirror_links WHERE space_id = $1 AND target_type = 'archive_file' AND target_id = $2"),
      ),
    ).toBe(true);
  });

  it("rewrites [[blueprint:<cat>/<slug>]] and [[mirror:<cat>/<slug>]] links while preserving code blocks", () => {
    const src = [
      "See [[blueprint:entities/old-order]] and [[mirror:entities/old-order|Order Entity]].",
      "Inline code `[[blueprint:entities/old-order]]` stays untouched.",
      "```md",
      "[[blueprint:entities/old-order]]",
      "```",
      "Other [[blueprint:entities/other-slug]] stays untouched.",
    ].join("\n");

    const res = rewriteBlueprintSlugLinks(src, "entities", "old-order", "new-order");
    expect(res.changed).toBe(true);
    expect(res.content).toContain("See [[blueprint:entities/new-order]] and [[mirror:entities/new-order|Order Entity]].");
    expect(res.content).toContain("Inline code `[[blueprint:entities/old-order]]` stays untouched.");
    expect(res.content).toContain("```md\n[[blueprint:entities/old-order]]\n```");
    expect(res.content).toContain("Other [[blueprint:entities/other-slug]] stays untouched.");
  });

  it("rebuilds reference_entries, document_references, and mirror_links on rebuildReferencesForChangeSet", async () => {
    const restoredDoc = makeDoc({
      id: "doc-restored",
      relative_path: "wiki/ops/restored.md",
      content: "---\ntitle: Restored\ndate: 2026-12-01\ntype: concept\n---\n\nSee [[blueprint:entities/order]].\n",
    });
    const syncWikiDocumentBlueprintLinks = vi.fn(async () => ({ added: 1, removed: 0 }));
    const deleteMirrorLinksForTarget = vi.fn(async () => 1);
    const replaceReferencesInTx = vi.fn(async () => undefined);

    const db = {
      spaceId: "default",
      listChangeSetRevisions: vi.fn(async () => [
        { document_id: "doc-restored", relative_path: "wiki/ops/restored.md", operation: "restore", source_kind: "wiki" },
        { document_id: "doc-deleted", relative_path: "wiki/ops/deleted.md", operation: "delete", source_kind: "wiki" },
      ]),
      getDocumentByRelativePath: vi.fn(async (rel: string) =>
        rel === "wiki/ops/restored.md" ? restoredDoc : null,
      ),
      listDocumentsFiltered: vi.fn(async () => [restoredDoc]),
      listReferenceEntries: vi.fn(async () => []),
      replaceReferencesInTx,
      getSpace: vi.fn(async () => ({ id: "default", mirror_enabled: true })),
      getMirrorItemBySlug: vi.fn(async () => ({ id: "m-order", deleted_at: "" })),
      syncWikiDocumentBlueprintLinks,
      deleteMirrorLinksForTarget,
    } as unknown as Store;

    const affected = await rebuildReferencesForChangeSet(db, "cs-rollback");
    expect(affected).toEqual(["wiki/ops/restored.md"]);
    expect(replaceReferencesInTx).toHaveBeenCalled();
    expect(syncWikiDocumentBlueprintLinks).toHaveBeenCalledWith("doc-restored", ["m-order"], {
      relation: "documented_by",
      note: "auto:wikilink",
    });
    expect(deleteMirrorLinksForTarget).toHaveBeenCalledWith("wiki_document", "doc-deleted");
  });
});
