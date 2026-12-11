import { describe, expect, it } from "vitest";
import { McpServer } from "../mcp/server.js";
import { defaultToolPolicy } from "../mcp/policy.js";
import { registerTools } from "../mcp/tools.js";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";
import { buildArchiveRelativePath, normalizeArchiveFolderPath } from "../store/postgres/archives.js";
import type { ArchiveFile, ArchiveFolder, Space, WikiFolder } from "../store/types.js";

function createEnforceFolderStore(): Store {
  const space: Space = {
    id: "default",
    name: "Default",
    description: "",
    kind: "private",
    visibility: "private",
    allow_public: false,
    purpose: "",
    rules: "",
    prompts_step_appends: "",
    rules_supplement: "",
    structure_policy_mode: "enforce",
    storage_config: {},
    redaction_terms: [],
    notify_policy: "full",
    sort_order: 0,
    archived_at: "",
    created_at: "2026-12-11T00:00:00Z",
    updated_at: "2026-12-11T00:00:00Z",
    mirror_enabled: true,
  };
  const wikiFolders = new Map<string, WikiFolder>();
  const archiveFolders = new Map<string, ArchiveFolder>();
  const archiveFiles = new Map<string, ArchiveFile>();
  const config = new Map<string, string>([
    ["mcp_enabled", "true"],
    ["mcp_allow_write", "true"],
  ]);

  const store = {
    spaceId: "default",
    forSpace() {
      return store;
    },
    async listSpaces() {
      return [space];
    },
    async getSpace(id: string) {
      return id === space.id ? space : null;
    },
    async listSpaceMounts() {
      return [];
    },
    async listMountedSpaces() {
      return [];
    },
    async getConfig(key: string) {
      return config.get(key) ?? "";
    },
    async setConfig(key: string, val: string) {
      config.set(key, val);
    },
    async logActivity() {},
    async listFolders() {
      return [...wikiFolders.values()].map((f) => ({ ...f, direct_count: 0, total_count: 0 }));
    },
    async getFolder(p: string) {
      return wikiFolders.get(p) ?? null;
    },
    async createFolder(input: { path: string; display_name?: string; description?: string; sort_order?: number }) {
      const f: WikiFolder = {
        path: input.path,
        display_name: input.display_name ?? "",
        description: input.description ?? "",
        sort_order: input.sort_order ?? 0,
        created_at: "2026-12-11T00:00:00Z",
        updated_at: "2026-12-11T00:00:00Z",
      };
      wikiFolders.set(f.path, f);
      return f;
    },
    async updateFolder(p: string, patch: { display_name?: string; description?: string; sort_order?: number }) {
      const cur = wikiFolders.get(p);
      if (!cur) return null;
      const next = {
        ...cur,
        display_name: patch.display_name !== undefined ? patch.display_name : cur.display_name,
        description: patch.description !== undefined ? patch.description : cur.description,
      };
      wikiFolders.set(p, next);
      return next;
    },
    async deleteFolder(p: string, mode: string) {
      wikiFolders.delete(p);
      return { path: p, mode, moved_documents: 0, deleted_documents: 0 };
    },
    async listArchiveFolders() {
      return [...archiveFolders.values()].map((f) => ({ ...f, direct_count: 0, total_count: 0 }));
    },
    async getArchiveFolder(p: string) {
      return archiveFolders.get(normalizeArchiveFolderPath(p)) ?? null;
    },
    async createArchiveFolder(input: { path: string; display_name?: string; description?: string }) {
      const norm = normalizeArchiveFolderPath(input.path);
      const f: ArchiveFolder = {
        path: norm,
        display_name: input.display_name ?? "",
        description: input.description ?? "",
        sort_order: 0,
        sync_policy: "inherit",
        created_at: "2026-12-11T00:00:00Z",
        updated_at: "2026-12-11T00:00:00Z",
      };
      archiveFolders.set(norm, f);
      return f;
    },
    async updateArchiveFolder(p: string, patch: { display_name?: string; description?: string }) {
      const norm = normalizeArchiveFolderPath(p);
      const cur = archiveFolders.get(norm);
      if (!cur) return null;
      const next = {
        ...cur,
        display_name: patch.display_name !== undefined ? patch.display_name : cur.display_name,
        description: patch.description !== undefined ? patch.description : cur.description,
      };
      archiveFolders.set(norm, next);
      return next;
    },
    async deleteArchiveFolder(p: string, mode: string) {
      const norm = normalizeArchiveFolderPath(p);
      archiveFolders.delete(norm);
      return { path: norm, mode, deleted_files: 0, moved_files: 0, deleted_folders: 1, deleted_records: [] };
    },
    async getArchiveFile(id: string) {
      return archiveFiles.get(id) ?? null;
    },
    async getArchiveFileByRelativePath(rel: string) {
      return [...archiveFiles.values()].find((f) => f.relative_path === rel) ?? null;
    },
    async listArchiveFiles() {
      return [...archiveFiles.values()];
    },
    async updateArchiveFileLocation(id: string, folderPath: string, filename: string) {
      const cur = archiveFiles.get(id)!;
      const norm = normalizeArchiveFolderPath(folderPath);
      const next: ArchiveFile = {
        ...cur,
        folder_path: norm,
        filename,
        relative_path: buildArchiveRelativePath(norm, filename),
      };
      archiveFiles.set(id, next);
      return next;
    },
    async listDocumentsByArchiveFile() {
      return [];
    },
    async listDocumentsFiltered() {
      return [];
    },
    _seedArchiveFile(file: ArchiveFile) {
      archiveFiles.set(file.id, file);
    },
  } as unknown as Store & { _seedArchiveFile(file: ArchiveFile): void };

  return store;
}

describe("HTTP & MCP enforce parity for wiki_folders and archive_folders", () => {
  it("enforces display_name, parent registration, and top-level move_to_parent across HTTP and MCP", async () => {
    const store = createEnforceFolderStore() as Store & { _seedArchiveFile(file: ArchiveFile): void };
    const app = createApp({ db: store, workspace: "/tmp/test-folder-parity" });
    const mcp = new McpServer("llmwiki", "");
    mcp.setToolPolicy(defaultToolPolicy(true));
    registerTools(mcp, "/tmp/test-folder-parity", store);

    const callMcp = async (name: string, args: Record<string, unknown>) => {
      const resp = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      });
      return ((resp?.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text ?? "");
    };

    const headers = { "content-type": "application/json" };

    // 1. Wiki folder MCP create rejects empty/bare display_name and missing parent
    expect(await callMcp("folder", { action: "create", path: "trade", display_name: "" })).toContain(
      "display_name is required",
    );
    expect(await callMcp("folder", { action: "create", path: "trade", display_name: "trade" })).toContain(
      "display_name is required",
    );
    expect(
      await callMcp("folder", { action: "create", path: "trade/payment", display_name: "支付" }),
    ).toContain('parent folder "trade" does not exist');

    // Create valid wiki top-level folder
    expect(await callMcp("folder", { action: "create", path: "trade", display_name: "交易" })).toContain(
      "Created folder: trade",
    );

    // HTTP & MCP update reject clearing display_name under enforce
    const httpClearWiki = await app.request("/api/v1/folders", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ path: "trade", display_name: "" }),
    });
    expect(httpClearWiki.status).toBe(400);
    expect(await callMcp("folder", { action: "update", path: "trade", display_name: "trade" })).toContain(
      "display_name cannot be empty",
    );

    // HTTP & MCP delete top-level wiki folder with move_to_parent without target_folder rejected
    const httpDelWiki = await app.request("/api/v1/folders?path=trade&mode=move_to_parent", { method: "DELETE" });
    expect(httpDelWiki.status).toBe(400);
    expect(await callMcp("folder", { action: "delete", path: "trade", mode: "move_to_parent" })).toContain(
      "cannot use move_to_parent on top-level folder",
    );

    // 2. Archive folder MCP create rejects empty display_name & missing parent when wiki has no match
    expect(await callMcp("archive_mkdir", { path: "ops", display_name: "" })).toContain("display_name is required");
    expect(await callMcp("archive_mkdir", { path: "ops/deploy", display_name: "部署" })).toContain(
      'parent archive folder "ops" does not exist',
    );
    expect(await callMcp("archive_mkdir", { path: "ops", display_name: "运维" })).toContain(
      "Created archive folder: ops",
    );

    // HTTP updateArchiveFolder rejects clearing display_name
    const httpClearArch = await app.request("/api/v1/archives/folders", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ path: "ops", display_name: "" }),
    });
    expect(httpClearArch.status).toBe(400);

    // HTTP & MCP delete top-level archive folder with move_to_parent rejected
    const httpDelArch = await app.request("/api/v1/archives/folders?path=ops&mode=move_to_parent", {
      method: "DELETE",
    });
    expect(httpDelArch.status).toBe(400);
    expect(
      await callMcp("archive_delete", { target_type: "folder", path: "ops", mode: "move_to_parent" }),
    ).toContain("cannot use move_to_parent on top-level archive folder");

    // 3. Archive file move via HTTP PATCH, bulk-move, and MCP rejects empty root or unregistered folder
    store._seedArchiveFile({
      id: "af-1",
      folder_path: "ops",
      filename: "note.md",
      relative_path: "ops/note.md",
      title: "Note",
      media_type: "text/markdown",
      kind: "markdown",
      size: 12,
      sha256: "abc",
      storage_backend: "db",
      storage_key: "af-1",
      source_ref: "",
      tags: [],
      metadata: {},
      sync_policy: "manual",
      created_at: "2026-12-11T00:00:00Z",
      updated_at: "2026-12-11T00:00:00Z",
      deleted_at: "",
    });

    const httpMoveRoot = await app.request("/api/v1/archives/files/af-1", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ folder_path: "" }),
    });
    expect(httpMoveRoot.status).toBe(400);

    const httpMoveUnreg = await app.request("/api/v1/archives/files/af-1", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ folder_path: "unregistered-dir" }),
    });
    expect(httpMoveUnreg.status).toBe(400);

    const bulkMoveUnreg = await app.request("/api/v1/archives/files/bulk-move", {
      method: "POST",
      headers,
      body: JSON.stringify({ items: [{ id: "af-1", folder_path: "unregistered-dir" }] }),
    });
    expect(bulkMoveUnreg.status).toBe(400);

    expect(await callMcp("archive_move", { target_type: "file", id: "af-1", to_folder: "" })).toContain(
      "archive folder_path cannot be empty",
    );
    expect(
      await callMcp("archive_move", { target_type: "file", id: "af-1", to_folder: "unregistered-dir" }),
    ).toContain("not registered");
  });
});
