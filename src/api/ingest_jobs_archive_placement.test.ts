import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { submitTextIngestItem } from "./ingest_jobs.js";
import type { ApiContext } from "./context.js";
import { defaultToolPolicy } from "../mcp/policy.js";
import { McpServer } from "../mcp/server.js";
import { registerTools } from "../mcp/tools.js";
import type { Store } from "../store/interfaces.js";
import { DEFAULT_SPACE_ID, type ArchiveFile, type ArchiveFolder, type IngestJob } from "../store/types.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makePlacementStore() {
  const folders = new Map<string, ArchiveFolder>();
  const files = new Map<string, ArchiveFile>();
  const fileBytes = new Map<string, Uint8Array>();
  const linkedDocs = new Map<string, string[]>();
  const jobs = new Map<string, IngestJob>();
  let seq = 0;

  const db = {
    spaceId: DEFAULT_SPACE_ID,
    getConfig: vi.fn(async () => ""),
    getAllConfig: vi.fn(async () => ({})),
    getSpace: vi.fn(async () => ({
      id: DEFAULT_SPACE_ID,
      structure_policy_mode: "enforce",
    })),
    listRuleFiles: vi.fn(async () => []),
    insertIngestJobEvent: vi.fn(async () => undefined),
    createActivity: vi.fn(async () => undefined),
    insertActivity: vi.fn(async () => undefined),
    listArchiveFolders: vi.fn(async () => Array.from(folders.values())),
    getArchiveFolder: vi.fn(async (p: string) => folders.get(p) ?? null),
    createArchiveFolder: vi.fn(async (input: { path: string; display_name?: string; description?: string }) => {
      const f: ArchiveFolder = {
        space_id: DEFAULT_SPACE_ID,
        path: input.path,
        display_name: input.display_name ?? input.path,
        description: input.description ?? "",
        sort_order: 0,
        sync_policy: "inherit",
        created_at: "2026-12-03T00:00:00Z",
        updated_at: "2026-12-03T00:00:00Z",
      };
      folders.set(f.path, f);
      return f;
    }),
    updateArchiveFolder: vi.fn(async (p: string, patch: { display_name?: string; description?: string }) => {
      const existing = folders.get(p);
      if (!existing) return null;
      const updated = { ...existing, ...patch };
      folders.set(p, updated);
      return updated;
    }),
    getArchiveFileByRelativePath: vi.fn(async (rel: string) => {
      for (const f of files.values()) {
        if (f.relative_path === rel) return f;
      }
      return null;
    }),
    findArchiveFileBySha256: vi.fn(async (sha: string) => {
      for (const f of files.values()) {
        if (f.sha256 === sha) return f;
      }
      return null;
    }),
    listArchiveFileDocuments: vi.fn(async (fileId: string) => {
      return (linkedDocs.get(fileId) ?? []).map((id) => ({ document_id: id }));
    }),
    createArchiveFile: vi.fn(async (file: ArchiveFile, inlineBytes: Uint8Array | null) => {
      const saved: ArchiveFile = { ...file, id: file.id || `af-${++seq}` };
      files.set(saved.id, saved);
      if (inlineBytes) fileBytes.set(saved.id, inlineBytes);
      return saved;
    }),
    updateArchiveFileContentMeta: vi.fn(
      async (
        id: string,
        patch: {
          size: number;
          sha256: string;
          storage_backend: ArchiveFile["storage_backend"];
          storage_key: string;
          inline_bytes: Uint8Array | null;
          media_type: string;
          kind: ArchiveFile["kind"];
        },
      ) => {
        const existing = files.get(id);
        if (!existing) throw new Error("not found");
        const updated: ArchiveFile = {
          ...existing,
          size: patch.size,
          sha256: patch.sha256,
          storage_backend: patch.storage_backend,
          storage_key: patch.storage_key,
          media_type: patch.media_type,
          kind: patch.kind,
        };
        files.set(id, updated);
        if (patch.inline_bytes) fileBytes.set(id, patch.inline_bytes);
        return updated;
      },
    ),
    updateArchiveFileTitle: vi.fn(async (id: string, title: string) => {
      const existing = files.get(id);
      if (!existing) return null;
      const updated = { ...existing, title };
      files.set(id, updated);
      return updated;
    }),
    setArchiveFileIngestJobId: vi.fn(async (id: string, jobId: string) => {
      const f = files.get(id);
      if (f) f.ingest_job_id = jobId;
    }),
    createIngestJob: vi.fn(async (job: IngestJob) => {
      job.id = `job-${++seq}`;
      jobs.set(job.id, job);
    }),
    linkDocumentArchiveSource: vi.fn(async (docId: string, afId: string) => {
      const arr = linkedDocs.get(afId) ?? [];
      arr.push(docId);
      linkedDocs.set(afId, arr);
    }),
    updateArchiveFileSyncState: vi.fn(async (id: string, patch: Partial<ArchiveFile>) => {
      const f = files.get(id);
      if (f) Object.assign(f, patch);
    }),
    markIngestJobSucceeded: vi.fn(async () => undefined),
    getIngestJob: vi.fn(async (id: string) => jobs.get(id) ?? null),
    getArchiveFile: vi.fn(async (id: string) => files.get(id) ?? null),
  } as unknown as Store;

  const workspace = mkdtempSync(path.join(os.tmpdir(), "llmwiki-archive-place-"));
  tempDirs.push(workspace);
  const ctx: ApiContext = {
    db,
    globalDb: db,
    spaceId: DEFAULT_SPACE_ID,
    workspace,
    lockMgr: null,
    publicWikiEnabled: false,
    harnessMgr: null,
    flagToken: "",
  };

  return { db, ctx, files, folders, linkedDocs, workspace };
}

describe("text ingest archive placement and duplicate prevention", () => {
  it("routes omitted archive_folder to target_folder pyramid or inbox and records knowledge/experience in tags", async () => {
    const { ctx, folders } = makePlacementStore();

    const exp = await submitTextIngestItem(ctx, {
      content: "# 踩坑\n内容",
      title: "踩坑",
      filename: "pitfall.md",
      hints: {
        page_type: "experience",
        experience_kind: "pitfall",
        target_folder: "infrastructure/kubernetes/pod-diagnostics",
      },
    });
    expect(exp.status).toBe(201);
    const expFile = exp.body.archive_file as ArchiveFile;
    expect(expFile.relative_path).toBe("infrastructure/kubernetes/pod-diagnostics/pitfall.md");
    expect(expFile.tags).toEqual(expect.arrayContaining(["experience", "pitfall"]));

    const know = await submitTextIngestItem(ctx, {
      content: "# 概念\n内容",
      title: "概念",
      filename: "concept.md",
      page_type: "concept",
    });
    expect(know.status).toBe(201);
    const knowFile = know.body.archive_file as ArchiveFile;
    expect(knowFile.relative_path).toBe("inbox/concept.md");
    expect(knowFile.tags).toEqual(expect.arrayContaining(["knowledge"]));
    expect(folders.get("inbox")?.display_name).toBe("收件箱");

    const inbox = await submitTextIngestItem(ctx, {
      content: "# 随记\n内容",
      title: "随记",
      filename: "note.md",
    });
    expect(inbox.status).toBe(201);
    expect((inbox.body.archive_file as ArchiveFile).relative_path).toBe("inbox/note.md");
  });

  it("overwrites untracked/unlinked file in place on retry instead of creating -2.md", async () => {
    const { ctx, files, folders } = makePlacementStore();
    folders.set("ad-business/creative", {
      path: "ad-business/creative",
      display_name: "广告创意",
      description: "创意资料",
      sort_order: 0,
      created_at: "",
      updated_at: "",
    });

    const first = await submitTextIngestItem(ctx, {
      content: "# 初版\nv1",
      title: "初版标题",
      filename: "retry-case.md",
      archive_folder: "ad-business/creative",
    });
    expect(first.status).toBe(201);
    const firstFile = first.body.archive_file as ArchiveFile;
    expect(firstFile.relative_path).toBe("ad-business/creative/retry-case.md");

    const second = await submitTextIngestItem(ctx, {
      content: "# 修订版\nv2 内容",
      title: "修订标题",
      filename: "retry-case.md",
      archive_folder: "ad-business/creative",
    });
    expect(second.status).toBe(201);
    const secondFile = second.body.archive_file as ArchiveFile;
    expect(secondFile.id).toBe(firstFile.id);
    expect(secondFile.relative_path).toBe("ad-business/creative/retry-case.md");
    expect(secondFile.title).toBe("修订标题");
    expect(secondFile.sha256).toBe(createHash("sha256").update("# 修订版\nv2 内容").digest("hex"));
    expect(files.size).toBe(1);
  });

  it("keeps autoRename for synced linked files unless on_conflict=update is set", async () => {
    const { ctx, files, folders, linkedDocs } = makePlacementStore();
    folders.set("ad-business/creative", {
      path: "ad-business/creative",
      display_name: "广告创意",
      description: "创意资料",
      sort_order: 0,
      created_at: "",
      updated_at: "",
    });

    const first = await submitTextIngestItem(ctx, {
      content: "# 已同步\nv1",
      title: "已同步文档",
      filename: "synced-case.md",
      archive_folder: "ad-business/creative",
    });
    const firstFile = first.body.archive_file as ArchiveFile;
    firstFile.sync_status = "synced";
    linkedDocs.set(firstFile.id, ["doc-1"]);

    const autoRenamed = await submitTextIngestItem(ctx, {
      content: "# 新副本\nv2",
      title: "新副本",
      filename: "synced-case.md",
      archive_folder: "ad-business/creative",
    });
    expect((autoRenamed.body.archive_file as ArchiveFile).relative_path).toBe("ad-business/creative/synced-case-2.md");
    expect(files.size).toBe(2);

    const updated = await submitTextIngestItem(ctx, {
      content: "# 显式覆盖\nv3",
      title: "显式覆盖",
      filename: "synced-case.md",
      archive_folder: "ad-business/creative",
      on_conflict: "update",
    });
    expect((updated.body.archive_file as ArchiveFile).id).toBe(firstFile.id);
    expect((updated.body.archive_file as ArchiveFile).relative_path).toBe("ad-business/creative/synced-case.md");
  });

  it("forwards archive_folder and hints from MCP ingest_text tool", async () => {
    const { db, folders, workspace } = makePlacementStore();
    folders.set("ad-business/creative", {
      path: "ad-business/creative",
      display_name: "广告创意",
      description: "创意资料",
      sort_order: 0,
      created_at: "",
      updated_at: "",
    });
    const server = new McpServer("Test", "test");
    server.setToolPolicy(defaultToolPolicy(true));
    registerTools(server, workspace, db);
    const res = await server.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "ingest_text",
        arguments: {
          content: "# MCP 笔记\n内容",
          title: "MCP 笔记",
          filename: "mcp-note.md",
          archive_folder: "ad-business/creative",
          hints: { page_type: "experience", experience_kind: "pitfall" },
        },
      },
    });
    const raw = ((res?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "{}";
    const parsed = JSON.parse(raw) as { ok: boolean; archive_file_id: string };
    expect(parsed.ok).toBe(true);
    const saved = await db.getArchiveFile(parsed.archive_file_id);
    expect(saved?.relative_path).toBe("ad-business/creative/mcp-note.md");
    expect(saved?.tags).toEqual(expect.arrayContaining(["experience", "pitfall"]));
  });
});
