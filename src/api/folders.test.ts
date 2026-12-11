import { describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.js";
import {
  FolderConflictError,
  FolderNotFoundError,
  FolderValidationError,
} from "../store/postgres/folders.js";
import type { Store } from "../store/interfaces.js";

function makeMockStore(overrides: Partial<Store> = {}): Store {
  return {
    getConfig: vi.fn().mockResolvedValue(""),
    countActivityLogs: vi.fn().mockResolvedValue(0),
    createActivityLog: vi.fn().mockResolvedValue(undefined),
    listFolders: vi.fn().mockResolvedValue([
      {
        path: "AI工程",
        display_name: "AI 工程",
        description: "AI 工程实践",
        sort_order: 1,
        created_at: "2026-11-24",
        updated_at: "2026-11-24",
        direct_count: 1,
        total_count: 1,
      },
    ]),
    listDocumentsFiltered: vi.fn().mockResolvedValue([
      {
        id: "doc-1",
        filename: "harness.md",
        title: "Harness",
        path: "/wiki/AI工程/",
        relative_path: "wiki/AI工程/harness.md",
        source_kind: "wiki",
        page_type: "concept",
        file_type: "md",
        page_count: 0,
        updated_at: "2026-11-24",
      },
    ]),
    listDocuments: vi.fn().mockResolvedValue([]),
    listReferenceEntries: vi.fn().mockResolvedValue([]),
    createFolder: vi.fn().mockResolvedValue({
      path: "AI工程/Agent",
      display_name: "Agent",
      description: "",
      sort_order: 0,
      created_at: "2026-11-24",
      updated_at: "2026-11-24",
    }),
    updateFolder: vi.fn().mockResolvedValue({
      path: "AI工程",
      display_name: "AI Engineering",
      description: "updated",
      sort_order: 2,
      created_at: "2026-11-24",
      updated_at: "2026-11-24",
    }),
    moveFolder: vi.fn().mockResolvedValue({
      from_path: "AI工程/Agent",
      to_path: "工程/Agent",
      moved_folders: 1,
      moved_documents: 1,
      moved_doc_paths: ["wiki/工程/Agent/harness.md"],
      change_set_id: "cs-1",
      updated_link_paths: [],
    }),
    deleteFolder: vi.fn().mockResolvedValue({
      path: "AI工程/Agent",
      mode: "empty",
      deleted_folders: 1,
      moved_documents: 0,
      deleted_documents: 0,
      change_set_id: "",
    }),
    moveDocument: vi.fn().mockResolvedValue({
      document: {
        id: "doc-1",
        filename: "harness.md",
        title: "Harness",
        path: "/wiki/工程/",
        relative_path: "wiki/工程/harness.md",
        source_kind: "wiki",
        page_type: "concept",
      },
      old_relative_path: "wiki/AI工程/harness.md",
      change_set_id: "cs-2",
      updated_link_paths: [],
    }),
    ...overrides,
  } as unknown as Store;
}

function makeApp(store: Store) {
  return createApp({
    db: store,
    token: "",
    workspace: "/tmp/nonexistent-llmwiki-ws",
    webRoot: "/tmp/nonexistent-web",
    skillsRoot: "/tmp/nonexistent-skills",
  });
}

describe("folders and tree API", () => {
  it("GET /api/v1/tree returns folders and documents", async () => {
    const app = makeApp(makeMockStore());
    const res = await app.request("/api/v1/tree");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { folders: unknown[]; documents: unknown[] };
    expect(body.folders).toHaveLength(1);
    expect(body.documents).toHaveLength(1);
  });

  it("GET /api/public/wiki/tree returns public tree", async () => {
    const app = makeApp(
      makeMockStore({
        getConfig: vi.fn(async (key: string) => (key === "public_wiki_enabled" ? "true" : "")),
      }),
    );
    const res = await app.request("/api/public/wiki/tree");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { folders: unknown[]; documents: unknown[] };
    expect(body.folders).toHaveLength(1);
    expect(body.documents).toHaveLength(1);
  });

  it("POST /api/v1/folders creates folder and maps conflict/validation errors", async () => {
    const okApp = makeApp(makeMockStore());
    const res1 = await okApp.request("/api/v1/folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "ai-engineering/agent", display_name: "Agent" }),
    });
    expect(res1.status).toBe(201);

    const conflictApp = makeApp(
      makeMockStore({
        createFolder: vi.fn().mockRejectedValue(new FolderConflictError("already exists")),
      }),
    );
    const res2 = await conflictApp.request("/api/v1/folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "ai-engineering" }),
    });
    expect(res2.status).toBe(409);

    const invalidApp = makeApp(
      makeMockStore({
        createFolder: vi.fn().mockRejectedValue(new FolderValidationError("bad path")),
      }),
    );
    const res3 = await invalidApp.request("/api/v1/folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "../bad" }),
    });
    expect(res3.status).toBe(400);
  });

  it("PATCH /api/v1/folders updates metadata and returns 404 when missing", async () => {
    const app = makeApp(makeMockStore());
    const res = await app.request("/api/v1/folders", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "AI工程", display_name: "AI Engineering" }),
    });
    expect(res.status).toBe(200);

    const missingApp = makeApp(makeMockStore({ updateFolder: vi.fn().mockResolvedValue(null) }));
    const res404 = await missingApp.request("/api/v1/folders", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "missing", display_name: "X" }),
    });
    expect(res404.status).toBe(404);
  });

  it("POST /api/v1/folders/move and DELETE /api/v1/folders handle validation and success", async () => {
    const app = makeApp(makeMockStore());
    const moveRes = await app.request("/api/v1/folders/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from_path: "ai-engineering/agent", to_path: "engineering/agent" }),
    });
    expect(moveRes.status).toBe(200);

    const badDelRes = await app.request("/api/v1/folders?path=ai-engineering&mode=invalid", {
      method: "DELETE",
    });
    expect(badDelRes.status).toBe(400);

    const delRes = await app.request("/api/v1/folders?path=ai-engineering/agent&mode=empty", {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
  });

  it("POST /api/v1/documents/:id/move moves document and maps 404", async () => {
    const app = makeApp(makeMockStore());
    const res = await app.request("/api/v1/documents/doc-1/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target_folder: "工程" }),
    });
    expect(res.status).toBe(200);

    const missingApp = makeApp(
      makeMockStore({
        moveDocument: vi.fn().mockRejectedValue(new FolderNotFoundError("not found")),
      }),
    );
    const res404 = await missingApp.request("/api/v1/documents/doc-404/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target_folder: "工程" }),
    });
    expect(res404.status).toBe(404);
  });

  it("POST /api/v1/documents/:id/move accepts an empty target_folder for the wiki root", async () => {
    const moveDocument = vi.fn().mockResolvedValue({
      document: { id: "doc-1", relative_path: "wiki/harness.md" },
      old_relative_path: "wiki/AI工程/harness.md",
      change_set_id: "cs-3",
      updated_link_paths: [],
    });
    const app = makeApp(makeMockStore({ moveDocument }));
    const res = await app.request("/api/v1/documents/doc-1/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target_folder: "", filename: "harness.md" }),
    });
    expect(res.status).toBe(200);
    expect(moveDocument).toHaveBeenCalledWith("doc-1", "", "harness.md", "api");
  });

  it("rejects archiving and deleting system pages", async () => {
    const systemDoc = { id: "doc-sys", relative_path: "wiki/overview.md", source_kind: "wiki" };
    const app = makeApp(makeMockStore({ getDocument: vi.fn().mockResolvedValue(systemDoc) }));
    const archiveRes = await app.request("/api/v1/documents/doc-sys/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "test" }),
    });
    expect(archiveRes.status).toBe(400);
    const deleteRes = await app.request("/api/v1/documents/doc-sys", { method: "DELETE" });
    expect(deleteRes.status).toBe(400);
  });

  it("POST /api/v1/documents/:id/archive and /reopen validate and apply changes", async () => {
    const sampleDoc = {
      id: "doc-exp",
      user_id: "default",
      filename: "pg-pool.md",
      title: "PG Pool",
      path: "/wiki/experiences/",
      relative_path: "wiki/experiences/pg-pool.md",
      source_kind: "wiki",
      file_type: "md",
      file_size: 40,
      document_number: 1,
      status: "ready",
      page_count: 1,
      content: "---\ntitle: PG Pool\ntype: experience\nkind: pitfall\nstatus: draft\nconfidence: low\ndate: 2026-11-20\n---\n\n# 适用场景\n",
      tags: [],
      date: "2026-11-20",
      metadata: "{}",
      error_message: "",
      version: 1,
      parser: "",
      content_hash: "h1",
      stale_since: "",
      highlights: "[]",
      created_at: "",
      updated_at: "",
      page_type: "experience",
      archived_at: "",
    };
    let currentDoc = { ...sampleDoc };
    const store = makeMockStore({
      getDocument: vi.fn().mockImplementation(async (id) => (id === "doc-exp" ? currentDoc : null)),
      getDocumentByRelativePath: vi.fn().mockResolvedValue(currentDoc),
      applyChangeSet: vi.fn().mockImplementation(async (_cs, writes) => {
        if (writes[0]?.document) currentDoc = { ...writes[0].document };
      }),
      replaceReferenceEntriesInTx: vi.fn().mockResolvedValue(undefined),
      replaceReferencesInTx: vi.fn().mockResolvedValue(undefined),
      listDocumentsWithContent: vi.fn().mockImplementation(async () => [currentDoc]),
      listSourceBlobs: vi.fn().mockResolvedValue([]),
    });
    const app = makeApp(store);

    const badArchive = await app.request("/api/v1/documents/doc-exp/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "   " }),
    });
    expect(badArchive.status).toBe(400);

    const archRes = await app.request("/api/v1/documents/doc-exp/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "已替代", superseded_by: "[[new-pool]]", date: "2026-11-25" }),
    });
    expect(archRes.status).toBe(200);
    const archivedBody = (await archRes.json()) as { archived_at: string; archive_reason: string };
    expect(archivedBody.archived_at).toBe("2026-11-25");
    expect(archivedBody.archive_reason).toBe("已替代");

    const lintRes = await app.request("/api/v1/lint");
    expect(lintRes.status).toBe(200);
    const lintBody = (await lintRes.json()) as { stats: { archived: number } };
    expect(lintBody.stats.archived).toBe(1);

    const reopenRes = await app.request("/api/v1/documents/doc-exp/reopen", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "重新核实", confidence: "high", last_verified: "2026-11-25", date: "2026-11-25" }),
    });
    expect(reopenRes.status).toBe(200);
    const reopenedBody = (await reopenRes.json()) as { archived_at: string; confidence: string };
    expect(reopenedBody.archived_at).toBe("");
    expect(reopenedBody.confidence).toBe("high");
  });

  it("GET /api/v1/folders/overview computes root and folder overviews from DB and filters pseudo-pages from tree", async () => {
    const store = makeMockStore({
      listDocumentsFiltered: vi.fn().mockResolvedValue([
        {
          id: "doc-ov",
          filename: "_overview.md",
          title: "旧概览",
          path: "/wiki/AI工程/",
          relative_path: "wiki/AI工程/_overview.md",
          source_kind: "wiki",
          page_type: "page",
          file_type: "md",
          page_count: 0,
          updated_at: "2026-11-24",
        },
        {
          id: "doc-1",
          filename: "harness.md",
          title: "Harness",
          path: "/wiki/AI工程/",
          relative_path: "wiki/AI工程/harness.md",
          source_kind: "wiki",
          page_type: "concept",
          file_type: "md",
          page_count: 0,
          updated_at: "2026-11-24",
        },
      ]),
      listDocumentsWithContent: vi.fn().mockResolvedValue([
        {
          id: "doc-ov",
          filename: "_overview.md",
          title: "旧概览",
          path: "/wiki/AI工程/",
          relative_path: "wiki/AI工程/_overview.md",
          source_kind: "wiki",
          page_type: "page",
          file_type: "md",
          content: "",
          archived_at: "",
          updated_at: "2026-11-24",
        },
        {
          id: "doc-1",
          filename: "harness.md",
          title: "Harness",
          path: "/wiki/AI工程/",
          relative_path: "wiki/AI工程/harness.md",
          source_kind: "wiki",
          page_type: "concept",
          file_type: "md",
          content: "# Harness\n\nAgent harness overview.",
          archived_at: "",
          updated_at: "2026-11-24",
        },
      ]),
    });
    const app = makeApp(store);

    const treeRes = await app.request("/api/v1/tree");
    expect(treeRes.status).toBe(200);
    const treeBody = (await treeRes.json()) as { documents: Array<{ relative_path: string }> };
    expect(treeBody.documents.map((d) => d.relative_path)).toEqual(["wiki/AI工程/harness.md"]);

    const rootOvRes = await app.request("/api/v1/folders/overview");
    expect(rootOvRes.status).toBe(200);
    const rootOv = (await rootOvRes.json()) as { kind: string; total_pages: number; domains: Array<{ path: string }> };
    expect(rootOv.kind).toBe("root");
    expect(rootOv.total_pages).toBe(1);
    expect(rootOv.domains.map((d) => d.path)).toEqual(["AI工程"]);

    const folderOvRes = await app.request("/api/v1/folders/overview?path=AI%E5%B7%A5%E7%A8%8B");
    expect(folderOvRes.status).toBe(200);
    const folderOv = (await folderOvRes.json()) as { kind: string; direct_count: number; groups: Array<{ type: string }> };
    expect(folderOv.kind).toBe("folder");
    expect(folderOv.direct_count).toBe(1);
    expect(folderOv.groups.map((g) => g.type)).toEqual(["concept"]);
  });

  it("POST /api/v1/folders enforces display_name and ancestor registration under enforce policy", async () => {
    const foldersMap = new Map<string, { path: string; display_name: string; description: string }>();
    const store = makeMockStore({
      getConfig: vi.fn().mockImplementation(async (k: string) => (k === "structure_policy_mode" ? "enforce" : "")),
      getFolder: vi.fn().mockImplementation(async (p: string) => foldersMap.get(p) ?? null),
      createFolder: vi.fn().mockImplementation(async (input: { path: string; display_name?: string; description?: string }) => {
        const created = {
          path: input.path,
          display_name: input.display_name ?? "",
          description: input.description ?? "",
          sort_order: 0,
          created_at: "2026-12-10",
          updated_at: "2026-12-10",
        };
        foldersMap.set(input.path, created);
        return created;
      }),
    });
    const app = makeApp(store);

    const noDisplay = await app.request("/api/v1/folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "infra" }),
    });
    expect(noDisplay.status).toBe(400);

    const missingParent = await app.request("/api/v1/folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "infra/consul", display_name: "Consul 配置" }),
    });
    expect(missingParent.status).toBe(400);

    const withAncestors = await app.request("/api/v1/folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "infra/consul",
        display_name: "Consul 配置",
        description: "收 Consul 拓扑与配置",
        ancestors: [{ path: "infra", display_name: "基础设施与平台", description: "收基础设施" }],
      }),
    });
    expect(withAncestors.status).toBe(201);
    expect(foldersMap.get("infra")?.display_name).toBe("基础设施与平台");
    expect(foldersMap.get("infra/consul")?.display_name).toBe("Consul 配置");
  });
});
