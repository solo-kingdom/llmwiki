import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CanonicalPageConflictError } from "../engine/canonical.js";
import { JobProcessor } from "../ingest/processor.js";
import { defaultToolPolicy } from "../mcp/policy.js";
import { McpServer } from "../mcp/server.js";
import { registerTools } from "../mcp/tools.js";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";
import { VersionConflictError } from "../store/postgres/revisions.js";
import {
  DEFAULT_SPACE_ID,
  type ArchiveFile,
  type ChangeSet,
  type Document,
  type IngestJob,
  type PageWrite,
} from "../store/types.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function makeDoc(overrides: Partial<Document> = {}): Document {
  const content = overrides.content ?? "---\ntitle: Demo\ntype: concept\ndate: 2026-12-30\n---\n\n# Demo\nBody\n";
  return {
    id: "doc-1",
    space_id: DEFAULT_SPACE_ID,
    user_id: "default",
    filename: "demo.md",
    title: "Demo",
    path: "/wiki/engineering/backend/",
    relative_path: "wiki/engineering/backend/demo.md",
    source_kind: "wiki",
    file_type: "md",
    file_size: content.length,
    document_number: 1,
    status: "ready",
    page_count: 1,
    content,
    tags: ["backend"],
    date: "2026-12-30",
    metadata: "{}",
    error_message: "",
    version: 3,
    parser: "",
    content_hash: sha256(content),
    stale_since: "",
    highlights: "[]",
    created_at: "2026-12-30T00:00:00Z",
    updated_at: "2026-12-30T00:00:00Z",
    page_type: "concept",
    ...overrides,
  };
}

function makeHarness(overrides: Partial<Record<keyof Store, unknown>> = {}) {
  const workspace = mkdtempSync(path.join(os.tmpdir(), "llmwiki-p0-test-"));
  tempDirs.push(workspace);
  const docs = new Map<string, Document>([["doc-1", makeDoc()]]);
  const archives = new Map<string, ArchiveFile>();
  const jobs = new Map<string, IngestJob>();
  const appliedWrites: PageWrite[] = [];
  let seq = 10;

  const store = {
    spaceId: DEFAULT_SPACE_ID,
    getConfig: vi.fn(async () => ""),
    getAllConfig: vi.fn(async () => ({})),
    createActivityLog: vi.fn(async () => undefined),
    listRuleFiles: vi.fn(async () => []),
    insertIngestJobEvent: vi.fn(async () => undefined),
    listFolders: vi.fn(async () => []),
    listReferenceEntries: vi.fn(async () => []),
    replaceReferenceEntriesInTx: vi.fn(async () => undefined),
    replaceReferencesInTx: vi.fn(async () => undefined),
    getDocument: vi.fn(async (id: string) => docs.get(id) ?? null),
    getDocumentByRelativePath: vi.fn(async (relPath: string) => {
      for (const d of docs.values()) {
        if (d.relative_path === relPath && !d.deleted_at) return d;
      }
      return null;
    }),
    listDocumentsFiltered: vi.fn(async () => [...docs.values()]),
    applyChangeSet: vi.fn(async (_cs: ChangeSet, writes: PageWrite[]) => {
      for (const w of writes) {
        appliedWrites.push(w);
        if (w.document) {
          const prev = docs.get(w.document.id);
          const id = w.document.id || `doc-${++seq}`;
          const saved: Document = {
            ...w.document,
            id,
            version: prev ? prev.version + 1 : 0,
          };
          w.document.id = id;
          w.document.version = saved.version;
          docs.set(id, saved);
        }
      }
    }),
    createArchiveFolder: vi.fn(async () => undefined),
    getArchiveFileByRelativePath: vi.fn(async () => null),
    findArchiveFileBySha256: vi.fn(async () => null),
    createArchiveFile: vi.fn(async (file: ArchiveFile) => {
      const saved = { ...file, id: file.id || `af-${++seq}` };
      archives.set(saved.id, saved);
      return saved;
    }),
    setArchiveFileIngestJobId: vi.fn(async () => undefined),
    updateArchiveFileSyncState: vi.fn(async (id: string, patch: Partial<ArchiveFile>) => {
      const af = archives.get(id);
      if (af) Object.assign(af, patch);
      return af ?? null;
    }),
    linkDocumentArchiveSource: vi.fn(async () => undefined),
    createIngestJob: vi.fn(async (job: IngestJob) => {
      job.id = job.id || `job-${++seq}`;
      jobs.set(job.id, { ...job });
    }),
    getIngestJob: vi.fn(async (id: string) => jobs.get(id) ?? null),
    markIngestJobSucceeded: vi.fn(async (id: string, summary: string) => {
      const j = jobs.get(id);
      if (j) {
        j.status = "succeeded";
        j.result_summary = summary;
      }
    }),
    ...overrides,
  } as unknown as Store;

  const app = createApp({
    db: store,
    token: "",
    workspace,
    webRoot: "/tmp/nonexistent-web",
    skillsRoot: path.resolve(process.cwd(), "skills"),
  });

  return { app, store, docs, archives, jobs, appliedWrites, workspace };
}

describe("P0-1 transactional preconditions & 409 VersionConflictError mapping", () => {
  it("passes preconditions to applyChangeSet on POST, PUT, PATCH content, and PATCH metadata", async () => {
    const { app, docs, appliedWrites } = makeHarness();

    const createRes = await app.request("/api/v1/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "fresh-page.md",
        path: "/wiki/engineering/backend/",
        title: "Fresh Page",
        content: "# Fresh Page\nHello",
      }),
    });
    expect(createRes.status).toBe(201);
    expect(appliedWrites.at(-1)?.preconditions).toEqual({ must_not_exist: true });

    const putRes = await app.request("/api/v1/documents/doc-1/content", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# Demo\nUpdated", expected_version: 3 }),
    });
    expect(putRes.status).toBe(200);
    expect(appliedWrites.at(-1)?.preconditions).toEqual({ expected_version: 3 });

    const patchRes = await app.request("/api/v1/documents/doc-1/content", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": '"4"' },
      body: JSON.stringify({ edits: [{ op: "append", text: "more" }] }),
    });
    expect(patchRes.status).toBe(200);
    expect(appliedWrites.at(-1)?.preconditions).toEqual({ expected_version: 4 });

    const metaRes = await app.request("/api/v1/documents/doc-1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Demo v5", expected_version: 5 }),
    });
    expect(metaRes.status).toBe(200);
    expect(appliedWrites.at(-1)?.preconditions).toEqual({ expected_version: 5 });

    // Unconditional update remains backward-compatible with no preconditions
    const uncondRes = await app.request("/api/v1/documents/doc-1/content", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# Demo\nUnconditional" }),
    });
    expect(uncondRes.status).toBe(200);
    expect(appliedWrites.at(-1)?.preconditions).toBeUndefined();
    expect(docs.get("doc-1")?.version).toBe(7);
  });

  it("maps store-level VersionConflictError to HTTP 409 with current_version and expected_version", async () => {
    const { app } = makeHarness({
      applyChangeSet: vi.fn(async () => {
        throw new VersionConflictError("document version conflict: expected 3, current 4", {
          reason: "version_mismatch",
          current_version: 4,
          expected_version: 3,
          current_content_hash: "abc123",
          relative_path: "wiki/engineering/backend/demo.md",
          document_id: "doc-1",
        });
      }),
    });

    for (const [method, url, payload] of [
      ["PUT", "/api/v1/documents/doc-1/content", { content: "# Race", expected_version: 3 }],
      ["PATCH", "/api/v1/documents/doc-1/content", { edits: [{ op: "append", text: "x" }], expected_version: 3 }],
      ["PATCH", "/api/v1/documents/doc-1", { title: "Race", expected_version: 3 }],
      [
        "POST",
        "/api/v1/documents",
        { filename: "dup.md", path: "/wiki/engineering/backend/", title: "Dup", content: "# Dup" },
      ],
    ] as const) {
      const res = await app.request(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(409);
      const body = (await res.json()) as {
        code: string;
        current_version: number;
        expected_version: number;
      };
      expect(body.code).toBe("VERSION_CONFLICT");
      expect(body.current_version).toBe(4);
      expect(body.expected_version).toBe(3);
    }
  });
});

describe("P0-2 direct ingest isolation, canonical conflict 409, and explicit link failure", () => {
  it("never creates a queued job on direct ingest failure and returns 409 on canonical conflict", async () => {
    const createIngestJob = vi.fn(async () => undefined);
    const { app } = makeHarness({
      createIngestJob,
      applyChangeSet: vi.fn(async () => {
        throw new CanonicalPageConflictError("wiki/engineering/backend/demo-dup.md", makeDoc());
      }),
    });

    const res = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "# Demo\nDuplicate canonical title",
        title: "Demo",
        filename: "demo-dup.md",
        mode: "direct",
        target_path: "wiki/engineering/backend/demo-dup.md",
      }),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; existing_document_id: string };
    expect(body.code).toBe("CANONICAL_CONFLICT");
    expect(body.existing_document_id).toBe("doc-1");
    expect(createIngestJob).not.toHaveBeenCalled();
  });

  it("does not mark archive synced or report succeeded when direct link fails, surfacing recovery context", async () => {
    const updateArchiveFileSyncState = vi.fn(async () => null);
    const createIngestJob = vi.fn(async () => undefined);
    const { app } = makeHarness({
      updateArchiveFileSyncState,
      createIngestJob,
      linkDocumentArchiveSource: vi.fn(async () => {
        throw new Error("simulated link failure");
      }),
    });

    const res = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "# Link Fail\nBody",
        title: "Link Fail",
        filename: "link-fail.md",
        mode: "direct",
        target_path: "wiki/engineering/backend/link-fail.md",
      }),
    });
    expect(res.status).toBe(500);
    const body = (await res.json()) as {
      code: string;
      status: string;
      document_id: string;
      change_set_id: string;
      archive_file_id: string;
      missing_step: string;
      remediation: string;
    };
    expect(body.code).toBe("DIRECT_INGEST_LINK_FAILED");
    expect(body.status).toBe("failed");
    expect(body.document_id).toBeTruthy();
    expect(body.change_set_id).toBeTruthy();
    expect(body.archive_file_id).toBeTruthy();
    expect(body.missing_step).toBe("link_document_archive_source");
    expect(body.remediation).toBeTruthy();
    expect(updateArchiveFileSyncState).not.toHaveBeenCalled();
    expect(createIngestJob).not.toHaveBeenCalled();
  });

  it("enforces expected_version on direct update and returns 409 without queueing any job", async () => {
    const createIngestJob = vi.fn(async () => undefined);
    const { app } = makeHarness({ createIngestJob });

    const res = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "# Demo\nStale update",
        title: "Demo",
        filename: "demo.md",
        mode: "direct",
        target_path: "wiki/engineering/backend/demo.md",
        on_conflict: "update",
        expected_version: 1,
      }),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; current_version: number; expected_version: number };
    expect(body.code).toBe("VERSION_CONFLICT");
    expect(body.current_version).toBe(3);
    expect(body.expected_version).toBe(1);
    expect(createIngestJob).not.toHaveBeenCalled();
  });

  it("refuses to execute direct-mode jobs asynchronously in JobProcessor", async () => {
    const clearIngestJobLease = vi.fn(async () => undefined);
    const markIngestJobSucceeded = vi.fn(async () => undefined);
    const db = {
      spaceId: DEFAULT_SPACE_ID,
      clearIngestJobLease,
      markIngestJobSucceeded,
      createActivityLog: vi.fn(async () => undefined),
    } as unknown as Store;

    const processor = new JobProcessor(db, "/tmp/unused");
    await (processor as unknown as { runClaimedJob: (job: IngestJob) => Promise<void> }).runClaimedJob({
      id: "job-direct",
      parent_job_id: "",
      input_type: "text",
      source_path: "inbox/direct.md",
      source_ref: "api",
      status: "succeeded",
      execution_mode: "direct",
      retries: 0,
      max_retries: 3,
      error: "",
      error_code: "",
      error_message: "",
      missing_dependency: "",
      remediation: "",
      result_summary: "",
      created_at: "",
      updated_at: "",
    });
    expect(clearIngestJobLease).toHaveBeenCalledWith("job-direct");
    expect(markIngestJobSucceeded).not.toHaveBeenCalled();
  });
});

describe("P0-3 MCP unified ingest receipt & terminal state distinction", () => {
  it("accepts HTTP 200 deduplicated response in MCP ingest_text and distinguishes all 5 terminal states", async () => {
    const activeJob: IngestJob = {
      id: "job-existing",
      space_id: DEFAULT_SPACE_ID,
      parent_job_id: "",
      input_type: "text",
      source_path: "inbox/dedup.md",
      source_ref: "mcp",
      status: "running",
      execution_mode: "async",
      retries: 0,
      max_retries: 3,
      error: "",
      error_code: "",
      error_message: "",
      missing_dependency: "",
      remediation: "",
      result_summary: "",
      archive_file_id: "af-1",
      created_at: "2026-12-30T00:00:00Z",
      updated_at: "2026-12-30T00:00:00Z",
    };

    const statusJobs = new Map<string, IngestJob>([
      ["j-ok", { ...activeJob, id: "j-ok", status: "succeeded" }],
      ["j-fail", { ...activeJob, id: "j-fail", status: "failed", error_code: "pipeline_error", remediation: "retry" }],
      ["j-cancel", { ...activeJob, id: "j-cancel", status: "cancelled" }],
      ["j-dismiss", { ...activeJob, id: "j-dismiss", status: "dismissed" }],
      ["j-super", { ...activeJob, id: "j-super", status: "superseded" }],
      ["j-run", { ...activeJob, id: "j-run", status: "running" }],
    ]);

    const { store, workspace } = makeHarness({
      findActiveIngestJobBySource: vi.fn(async () => activeJob),
      getIngestJob: vi.fn(async (id: string) => statusJobs.get(id) ?? null),
    });

    const server = new McpServer("Test", "test");
    server.setToolPolicy(defaultToolPolicy(true));
    registerTools(server, workspace, store);

    const dedupRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "ingest_text",
        arguments: { content: "# Dedup\nbody", filename: "dedup.md" },
      },
    });
    const dedupText = (dedupRes?.result as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    const parsedDedup = JSON.parse(dedupText) as {
      ok: boolean;
      space_id: string;
      job_id: string;
      deduplicated: boolean;
      timed_out: boolean;
      status: string;
      terminal: boolean;
      terminal_state: string | null;
      error_code: string;
      remediation: string;
      document: unknown;
    };
    expect(parsedDedup.ok).toBe(true);
    expect(parsedDedup.space_id).toBe(DEFAULT_SPACE_ID);
    expect(parsedDedup.job_id).toBe("job-existing");
    expect(parsedDedup.deduplicated).toBe(true);
    expect(parsedDedup.timed_out).toBe(false);
    expect(parsedDedup.status).toBe("running");
    expect(parsedDedup.terminal).toBe(false);
    expect(parsedDedup.terminal_state).toBeNull();
    expect(parsedDedup.error_code).toBe("");
    expect(parsedDedup.remediation).toBe("");
    expect(parsedDedup.document).toBeNull();

    const statusRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "ingest_job_status",
        arguments: { ids: ["j-ok", "j-fail", "j-cancel", "j-dismiss", "j-super", "j-run"] },
      },
    });
    const statusText = (statusRes?.result as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    const parsedStatus = JSON.parse(statusText) as {
      jobs: Array<{ id: string; status: string; terminal: boolean; terminal_state: string | null }>;
    };
    expect(parsedStatus.jobs.map((j) => [j.status, j.terminal, j.terminal_state])).toEqual([
      ["succeeded", true, "succeeded"],
      ["failed", true, "failed"],
      ["cancelled", true, "cancelled"],
      ["dismissed", true, "dismissed"],
      ["superseded", true, "superseded"],
      ["running", false, null],
    ]);
  });
});
