import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { documentsApi } from "../api/documents.js";
import { lintApi } from "../api/graph.js";
import type { Store } from "../store/interfaces.js";
import { MIGRATIONS } from "../store/postgres/migrations.js";
import type { ChangeSet, Document, PageWrite, ReferenceEntryInput, ReferenceEntryView } from "../store/types.js";
import { extractDescriptionFromBody, runDeterministicLintFix } from "./lint_fix.js";

function makeDoc(overrides: Partial<Document> = {}): Document {
  return {
    id: overrides.id ?? "doc-1",
    space_id: "default",
    user_id: "u1",
    filename: overrides.filename ?? "demo.md",
    title: overrides.title ?? "Demo",
    path: overrides.path ?? "/wiki/ops/",
    relative_path: overrides.relative_path ?? "wiki/ops/demo.md",
    source_kind: overrides.source_kind ?? "wiki",
    file_type: "md",
    file_size: 100,
    document_number: 1,
    status: "ready",
    page_count: 1,
    content:
      overrides.content ??
      "---\ntitle: Demo\ndate: 2026-12-01\ntype: concept\n---\n\n# Demo\n\nThis is the first paragraph with **bold** and [[Link|Display]].\n",
    tags: [],
    date: "2026-12-01",
    metadata: "{}",
    error_message: "",
    version: 1,
    parser: "md",
    content_hash: "h1",
    stale_since: overrides.stale_since ?? "",
    highlights: "[]",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

describe("P1.3 reference-entries CRUD & POST /api/v1/lint/fix", () => {
  it("supports GET / PUT / DELETE /api/v1/documents/:id/reference-entries", async () => {
    const doc = makeDoc({ id: "doc-1", relative_path: "wiki/ops/demo.md" });
    let storedEntries: ReferenceEntryView[] = [
      {
        kind: "related",
        rawText: "[[doc-2]]",
        targetDocumentId: "doc-2",
        annotation: "see also",
        position: 0,
        targetTitle: "Doc 2",
        targetPath: "/wiki/ops/",
        targetFilename: "doc-2.md",
      },
      {
        kind: "source",
        rawText: "[[missing-page]]",
        targetDocumentId: "",
        annotation: "",
        position: 1,
        targetTitle: "",
        targetPath: "",
        targetFilename: "",
      },
    ];

    const db = {
      spaceId: "default",
      getDocument: vi.fn(async (id: string) => (id === "doc-1" ? doc : null)),
      getDocumentByRelativePath: vi.fn(async () => doc),
      listDocumentsFiltered: vi.fn(async () => [doc]),
      listReferenceEntries: vi.fn(async () => storedEntries),
      replaceReferenceEntriesInTx: vi.fn(async (_docId: string, next: ReferenceEntryInput[]) => {
        storedEntries = next.map((e, idx) => ({
          kind: e.kind,
          rawText: e.rawText,
          targetDocumentId: e.targetDocumentId,
          annotation: e.annotation,
          position: idx,
          targetTitle: "",
          targetPath: "",
          targetFilename: "",
        }));
      }),
      replaceReferencesInTx: vi.fn(async () => undefined),
    } as unknown as Store;

    const app = new Hono();
    const api = documentsApi({ db, globalDb: db, workspace: "", spaceId: "default" });
    app.get("/api/v1/documents/:id/reference-entries", api.listDocumentReferenceEntries);
    app.put("/api/v1/documents/:id/reference-entries", api.replaceDocumentReferenceEntries);
    app.delete("/api/v1/documents/:id/reference-entries", api.deleteDocumentReferenceEntries);
    app.delete("/api/v1/documents/:id/reference-entries/:position", api.deleteDocumentReferenceEntries);

    const getRes = await app.request("/api/v1/documents/doc-1/reference-entries");
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as { entries: unknown[] };
    expect(getBody.entries).toHaveLength(2);

    const delPosRes = await app.request("/api/v1/documents/doc-1/reference-entries/1", {
      method: "DELETE",
    });
    expect(delPosRes.status).toBe(200);
    const delPosBody = (await delPosRes.json()) as { removed: number; remaining: number };
    expect(delPosBody).toEqual({ document_id: "doc-1", removed: 1, remaining: 1 });

    const putRes = await app.request("/api/v1/documents/doc-1/reference-entries", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        entries: [{ kind: "related", raw_text: "[[doc-3]]", annotation: "new ref" }],
      }),
    });
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as { entries: Array<{ raw_text: string }> };
    expect(putBody.entries.map((e) => e.raw_text)).toEqual(["[[doc-3]]"]);
  });

  it("extracts clean single-line description from first body paragraph", () => {
    const md = [
      "---",
      "title: Cache Guide",
      "---",
      "",
      "# Cache Guide",
      "",
      "```ts",
      "const ignored = true;",
      "```",
      "",
      "Use **Redis** with [[TTL Policy|TTL]] and `SET NX` to prevent cache stampede.",
    ].join("\n");
    expect(extractDescriptionFromBody(md)).toBe(
      "Use Redis with TTL and SET NX to prevent cache stampede.",
    );
  });

  it("previews (dry_run) and atomically applies (apply) all 4 deterministic fix rules in a single change_set", async () => {
    const activeTarget = makeDoc({
      id: "doc-target",
      filename: "target.md",
      title: "Target",
      relative_path: "wiki/ops/target.md",
      content: "---\ntitle: Target\ndate: 2026-12-01\ntype: concept\nconfidence: high\ndescription: target\n---\n\n# Target\n",
    });
    const needsFix = makeDoc({
      id: "doc-fix",
      filename: "needs-fix.md",
      title: "Needs Fix",
      relative_path: "wiki/ops/needs-fix.md",
      stale_since: "2026-12-01T00:00:00Z",
      last_verified: "2026-12-05",
      content: [
        "---",
        "title: Needs Fix",
        "date: 2026-12-01",
        "type: concept",
        "last_verified: 2026-12-05",
        "---",
        "",
        "# Needs Fix",
        "",
        "First paragraph summary for deterministic description extraction.",
      ].join("\n"),
    });

    const appliedChangeSets: Array<{ cs: ChangeSet; writes: PageWrite[] }> = [];
    const replacedEntries = new Map<string, ReferenceEntryInput[]>();

    const db = {
      spaceId: "default",
      listDocumentsWithContent: vi.fn(async () => [activeTarget, needsFix]),
      listDocumentsFiltered: vi.fn(async () => [activeTarget, needsFix]),
      getDocumentByRelativePath: vi.fn(async (rel: string) =>
        rel === "wiki/ops/needs-fix.md" ? needsFix : activeTarget,
      ),
      listArchiveFiles: vi.fn(async () => []),
      listReferenceEntriesBySpace: vi.fn(async () =>
        new Map<string, ReferenceEntryView[]>([
          [
            "doc-fix",
            [
              {
                kind: "related",
                rawText: "[[target]]",
                targetDocumentId: "doc-target",
                annotation: "",
                position: 0,
                targetTitle: "Target",
                targetPath: "/wiki/ops/",
                targetFilename: "target.md",
              },
              {
                kind: "related",
                rawText: "[[dead-page]]",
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
      replaceReferenceEntriesInTx: vi.fn(async (docId: string, entries: ReferenceEntryInput[]) => {
        replacedEntries.set(docId, entries);
      }),
      replaceReferencesInTx: vi.fn(async () => undefined),
      applyChangeSet: vi.fn(async (cs: ChangeSet, writes: PageWrite[]) => {
        appliedChangeSets.push({ cs, writes });
      }),
      getAllConfig: vi.fn(async () => ({})),
    } as unknown as Store;

    // 1. dry_run preview
    const preview = await runDeterministicLintFix(db, { dry_run: true });
    expect(preview.dry_run).toBe(true);
    expect(preview.applied).toBe(false);
    expect(preview.affected_documents).toBe(1);
    expect(preview.by_rule).toEqual({
      clean_dead_reference_entries: 1,
      fill_confidence: 1,
      extract_description: 1,
      clear_verified_stale: 1,
    });
    expect(appliedChangeSets).toHaveLength(0);

    // 2. apply via HTTP POST /api/v1/lint/fix
    const app = new Hono();
    app.post("/api/v1/lint/fix", lintApi({ db, globalDb: db, workspace: "", spaceId: "default" }).fixLint);

    const res = await app.request("/api/v1/lint/fix", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dry_run: false }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { applied: boolean; change_set_id?: string; total_fixes: number };
    expect(body.applied).toBe(true);
    expect(body.change_set_id).toBeTruthy();
    expect(body.total_fixes).toBe(4);

    // Single atomic change_set
    expect(appliedChangeSets).toHaveLength(1);
    const written = appliedChangeSets[0]!.writes[0]!.document!;
    expect(written.content).toContain("confidence: medium");
    expect(written.content).toContain("description: First paragraph summary for deterministic description extraction.");
    expect(written.stale_since).toBe("");
    expect(replacedEntries.get("doc-fix")?.map((e) => e.rawText)).toEqual(["[[target]]"]);
  });
});

describe("P1.4 review_after retirement migration", () => {
  it("adds idempotent v31 migration dropping idx_documents_review_after", () => {
    const v31 = MIGRATIONS.find((m) => m.version === 31);
    expect(v31).toBeDefined();
    expect(v31?.statements.join("\n")).toContain("DROP INDEX IF EXISTS idx_documents_review_after");
  });
});
