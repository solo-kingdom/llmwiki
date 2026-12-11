import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.js";
import type { MultiSpaceReadStore, Store } from "../store/interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type ApiKeyRecord,
  type ApiKeyScopes,
  type ChangeSet,
  type Document,
  type PageWrite,
  type SearchChunk,
  type Space,
  type SpaceMount,
} from "../store/types.js";
import { McpServer } from "./server.js";
import { registerTools } from "./tools.js";

interface StoredKey extends ApiKeyRecord {
  key_hash: string;
}

function makeSpace(overrides: Partial<Space> & { id: string; name: string }): Space {
  return {
    description: "",
    kind: "private",
    visibility: "private",
    allow_public: false,
    purpose: "",
    rules: "",
    prompts_step_appends: "",
    rules_supplement: "",
    structure_policy_mode: "",
    storage_config: {},
    redaction_terms: [],
    notify_policy: "full",
    sort_order: 0,
    archived_at: "",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeDoc(overrides: Partial<Document> & { id: string; space_id: string; title: string }): Document {
  const filename = overrides.filename ?? `${overrides.id}.md`;
  const dirPath = overrides.path ?? "/wiki/notes/";
  const relative_path =
    overrides.relative_path ?? `${dirPath.replace(/^\/+|\/+$/g, "")}/${filename}`;
  return {
    user_id: "u1",
    filename,
    title: overrides.title,
    path: dirPath,
    relative_path,
    source_kind: "wiki",
    file_type: "md",
    file_size: 100,
    document_number: 1,
    status: "indexed",
    page_count: 1,
    content: `# ${overrides.title}\n\ncontent`,
    tags: ["guide"],
    date: "2026-12-01",
    metadata: "{}",
    error_message: "",
    version: 1,
    parser: "md",
    content_hash: "abc",
    stale_since: "",
    highlights: "",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeMcpMultiSpaceStore() {
  const spaces = new Map<string, Space>([
    [DEFAULT_SPACE_ID, makeSpace({ id: DEFAULT_SPACE_ID, name: "Default", kind: "private" })],
  ]);
  const mounts = new Map<string, SpaceMount[]>();
  const keys = new Map<string, StoredKey>();
  const docs = new Map<string, Document>();
  const changeSets: ChangeSet[] = [];
  const refEntries = new Map<string, unknown[]>();
  const config = new Map<string, string>();

  const toPublicKey = (item: StoredKey): ApiKeyRecord => ({
    id: item.id,
    name: item.name,
    prefix: item.prefix,
    default_space_id: item.default_space_id,
    scopes: item.scopes,
    legacy_wildcard: item.legacy_wildcard,
    created_at: item.created_at,
    last_used_at: item.last_used_at,
  });

  const searchInSpaces = (spaceIds: readonly string[], query: string): SearchChunk[] => {
    const q = query.trim().toLowerCase();
    const out: SearchChunk[] = [];
    for (const d of docs.values()) {
      const sid = d.space_id ?? DEFAULT_SPACE_ID;
      if (!spaceIds.includes(sid) || d.deleted_at) continue;
      if (!q || d.title.toLowerCase().includes(q) || d.content.toLowerCase().includes(q)) {
        out.push({
          document_id: d.id,
          space_id: sid,
          content: d.content,
          page: 1,
          header_breadcrumb: d.title,
          chunk_index: 0,
          filename: d.filename,
          title: d.title,
          path: d.path,
          relative_path: d.relative_path,
          file_type: d.file_type,
          score: 0.9,
        });
      }
    }
    return out;
  };

  const makeScopedStore = (spaceId: string): Store =>
    ({
      spaceId,
      getConfig: vi.fn(async (k: string) => config.get(k) ?? ""),
      setConfig: vi.fn(async (k: string, v: string) => {
        config.set(k, v);
      }),
      getAllConfig: vi.fn(async () => Object.fromEntries(config.entries())),
      getSpace: vi.fn(async (id: string) => spaces.get(id) ?? null),
      listSpaces: vi.fn(async (includeArchived = false) =>
        [...spaces.values()].filter((s) => includeArchived || !s.archived_at),
      ),
      listMountedSpaces: vi.fn(async (ownerId: string) =>
        (mounts.get(ownerId) ?? [])
          .map((m) => spaces.get(m.target_space_id))
          .filter((s): s is Space => Boolean(s && s.kind === "shared" && !s.archived_at)),
      ),
      forSpace: vi.fn((sid: string) => makeScopedStore(sid)),
      forSpaces: vi.fn((sids: string[]) => makeMultiReadStore(sids)),

      getDocument: vi.fn(async (id: string) => {
        const doc = docs.get(id);
        return doc && (doc.space_id ?? DEFAULT_SPACE_ID) === spaceId ? doc : null;
      }),
      getDocumentByPath: vi.fn(async (filename: string, dirPath: string) => {
        for (const d of docs.values()) {
          if ((d.space_id ?? DEFAULT_SPACE_ID) === spaceId && d.filename === filename && d.path === dirPath) {
            return d;
          }
        }
        return null;
      }),
      getDocumentByRelativePath: vi.fn(async (relPath: string) => {
        for (const d of docs.values()) {
          if ((d.space_id ?? DEFAULT_SPACE_ID) === spaceId && d.relative_path === relPath && !d.deleted_at) {
            return d;
          }
        }
        return null;
      }),
      findDocumentByName: vi.fn(async (name: string) => {
        for (const d of docs.values()) {
          if ((d.space_id ?? DEFAULT_SPACE_ID) === spaceId && (d.filename === name || d.title === name)) {
            return d;
          }
        }
        return null;
      }),
      listDocumentsFiltered: vi.fn(async () =>
        [...docs.values()].filter((d) => (d.space_id ?? DEFAULT_SPACE_ID) === spaceId && !d.deleted_at),
      ),
      listDocuments: vi.fn(async () =>
        [...docs.values()].filter((d) => (d.space_id ?? DEFAULT_SPACE_ID) === spaceId && !d.deleted_at),
      ),
      listFolders: vi.fn(async () => []),
      listArchiveFolders: vi.fn(async () => []),
      listArchiveFiles: vi.fn(async () => []),
      searchChunks: vi.fn(async (q: string) => searchInSpaces([spaceId], q)),
      searchVector: vi.fn(async () => []),
      searchArchiveFiles: vi.fn(async () => []),
      listReferenceEntries: vi.fn(async (docId: string) => refEntries.get(docId) ?? []),
      replaceReferenceEntriesInTx: vi.fn(async (docId: string, entries: unknown[]) => {
        refEntries.set(docId, entries);
      }),
      replaceReferencesInTx: vi.fn(async () => undefined),
      applyChangeSet: vi.fn(async (cs: ChangeSet, writes: PageWrite[]) => {
        changeSets.push({ ...cs, space_id: spaceId });
        for (const w of writes) {
          if (w.document) {
            docs.set(w.document.id, { ...w.document, space_id: spaceId });
          }
        }
      }),
      createActivityLog: vi.fn(async () => undefined),
      countActivityLogs: vi.fn(async () => 0),
    }) as unknown as Store;

  const makeMultiReadStore = (spaceIds: string[]): MultiSpaceReadStore => ({
    spaceIds,
    searchChunks: vi.fn(async (q: string) => searchInSpaces(spaceIds, q)),
    searchVector: vi.fn(async () => []),
    searchArchiveFiles: vi.fn(async () => []),
  });

  const rootStore = {
    ...makeScopedStore(DEFAULT_SPACE_ID),
    spaceId: undefined,
    forSpace: vi.fn((spaceId: string) => makeScopedStore(spaceId)),
    forSpaces: vi.fn((spaceIds: string[]) => makeMultiReadStore(spaceIds)),
    createSpace: vi.fn(async (input: Parameters<NonNullable<Store["createSpace"]>>[0]) => {
      const space = makeSpace({
        id: input.id,
        name: input.name,
        description: input.description ?? "",
        kind: input.kind ?? "private",
        redaction_terms: input.redaction_terms ?? [],
      });
      spaces.set(space.id, space);
      return space;
    }),
    listSpaceMounts: vi.fn(async (spaceId: string) => mounts.get(spaceId) ?? []),
    setSpaceMounts: vi.fn(async (spaceId: string, targetIds: string[]) => {
      const next = targetIds.map((t) => ({
        space_id: spaceId,
        target_space_id: t,
        mode: "readonly" as const,
        created_at: "2026-12-01T00:00:00.000Z",
      }));
      mounts.set(spaceId, next);
      return next;
    }),
    createApiKey: vi.fn(async (input: Parameters<Store["createApiKey"]>[0]) => {
      const record: StoredKey = {
        id: input.id,
        name: input.name,
        prefix: input.prefix,
        key_hash: input.key_hash,
        default_space_id: input.default_space_id ?? DEFAULT_SPACE_ID,
        scopes: input.scopes ?? { spaces: { [DEFAULT_SPACE_ID]: "rw" } },
        legacy_wildcard: Boolean(input.legacy_wildcard),
        created_at: "2026-12-01T00:00:00.000Z",
        last_used_at: null,
      };
      keys.set(record.id, record);
      return toPublicKey(record);
    }),
    listApiKeys: vi.fn(async () => [...keys.values()].map(toPublicKey)),
    countApiKeys: vi.fn(async () => keys.size),
    findApiKeyByHash: vi.fn(async (keyHash: string) => {
      for (const item of keys.values()) {
        if (item.key_hash === keyHash) return toPublicKey(item);
      }
      return null;
    }),
    getApiKeyById: vi.fn(async (id: string) => {
      const item = keys.get(id);
      return item ? toPublicKey(item) : null;
    }),
    touchApiKey: vi.fn(async () => undefined),
    deleteApiKey: vi.fn(async (id: string) => keys.delete(id)),
  } as unknown as Store;

  return { store: rootStore, docs, changeSets, refEntries };
}

function makeAppWithMcp(store: Store, options: { enableMcp?: boolean; allowWrite?: boolean } = {}) {
  if (options.enableMcp !== false) {
    void store.setConfig("mcp_enabled", "true");
  }
  if (options.allowWrite !== false) {
    void store.setConfig("mcp_allow_write", "true");
  }
  const mcpServer = new McpServer("LLM Wiki", "Test");
  registerTools(mcpServer, "", store);
  return createApp({
    db: store,
    token: "admin-secret-token-123",
    workspace: "",
    webRoot: "/tmp/nonexistent-web",
    skillsRoot: path.resolve(process.cwd(), "skills"),
    mcpServer,
  });
}

async function mcpRpc(
  app: ReturnType<typeof createApp>,
  token: string,
  method: string,
  params?: Record<string, unknown>,
) {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return res.json() as Promise<{
    result?: Record<string, unknown>;
    error?: { code: number; message: string };
  }>;
}

describe("S4 MCP AuthContext Pass-Through, Dynamic Policy, Space Routing & Promote", () => {
  it("prunes write tools for readonly key, omits promote without allow_promote, and prunes guide", async () => {
    const { store } = makeMcpMultiSpaceStore();
    const app = makeAppWithMcp(store);
    const adminToken = "admin-secret-token-123";
    const adminHeader = { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" };

    await store.createSpace!({ id: "personal", name: "Personal", kind: "private", description: "Private personal notes" });
    await store.createSpace!({ id: "work", name: "Work", kind: "private", description: "Internal company engineering" });
    await store.createSpace!({ id: "common", name: "Common", kind: "shared", description: "Shared cross-project knowledge" });
    await store.setSpaceMounts!("work", ["common"]);

    const roKey = (await (
      await app.request("/api/v1/api-keys", {
        method: "POST",
        headers: adminHeader,
        body: JSON.stringify({
          name: "common-ro",
          default_space_id: "common",
          scopes: { spaces: { common: "r" } },
        }),
      })
    ).json()) as { key: string };

    const rwNoPromoteKey = (await (
      await app.request("/api/v1/api-keys", {
        method: "POST",
        headers: adminHeader,
        body: JSON.stringify({
          name: "work-rw-nopromote",
          default_space_id: "work",
          scopes: { spaces: { work: "rw", common: "rw" }, allow_promote: false },
        }),
      })
    ).json()) as { key: string };

    // Readonly key: tools/list has NO write tools; tools/call write is denied
    const roList = await mcpRpc(app, roKey.key, "tools/list");
    const roNames = ((roList.result?.tools as Array<{ name: string }>) ?? []).map((t) => t.name);
    expect(roNames).toContain("guide");
    expect(roNames).toContain("search");
    expect(roNames).toContain("read");
    expect(roNames).not.toContain("write");
    expect(roNames).not.toContain("delete");
    expect(roNames).not.toContain("promote");
    expect(roNames).not.toContain("archive_upload");

    const roWriteCall = await mcpRpc(app, roKey.key, "tools/call", {
      name: "write",
      arguments: { title: "Blocked", content: "hi" },
    });
    expect(roWriteCall.error?.code).toBe(-32000);

    // RW key without allow_promote: has write, omits promote & denies calling promote
    const rwList = await mcpRpc(app, rwNoPromoteKey.key, "tools/list");
    const rwNames = ((rwList.result?.tools as Array<{ name: string }>) ?? []).map((t) => t.name);
    expect(rwNames).toContain("write");
    expect(rwNames).not.toContain("promote");

    const rwPromoteCall = await mcpRpc(app, rwNoPromoteKey.key, "tools/call", {
      name: "promote",
      arguments: { id: "d1", target_space_id: "common" },
    });
    expect(rwPromoteCall.error?.code).toBe(-32000);

    // guide with work key does NOT leak "personal"
    const workGuide = await mcpRpc(app, rwNoPromoteKey.key, "tools/call", {
      name: "guide",
      arguments: {},
    });
    const workGuideText = ((workGuide.result?.content as Array<{ text: string }>) ?? [])[0]?.text ?? "";
    expect(workGuideText).toContain("work");
    expect(workGuideText).toContain("Internal company engineering");
    expect(workGuideText).toContain("common");
    expect(workGuideText).toContain("Shared cross-project knowledge");
    expect(workGuideText).not.toContain("personal");
    expect(workGuideText).not.toContain("Private personal notes");

    // guide with admin token DOES see "personal"
    const adminGuide = await mcpRpc(app, adminToken, "tools/call", {
      name: "guide",
      arguments: {},
    });
    const adminGuideText = ((adminGuide.result?.content as Array<{ text: string }>) ?? [])[0]?.text ?? "";
    expect(adminGuideText).toContain("personal");
    expect(adminGuideText).toContain("Private personal notes");
  });

  it("enforces space isolation, federated search, and sanitized promote over /mcp", async () => {
    const { store, docs, changeSets, refEntries } = makeMcpMultiSpaceStore();
    const app = makeAppWithMcp(store);
    const adminHeader = { Authorization: "Bearer admin-secret-token-123", "Content-Type": "application/json" };

    await store.createSpace!({ id: "personal", name: "Personal", kind: "private" });
    await store.createSpace!({
      id: "work",
      name: "Work",
      kind: "private",
      redaction_terms: ["ProjectSecretTerm"],
    });
    await store.createSpace!({ id: "common", name: "Common", kind: "shared" });
    await store.setSpaceMounts!("work", ["common"]);

    docs.set(
      "doc-personal",
      makeDoc({ id: "doc-personal", space_id: "personal", title: "Personal Docker Note" }),
    );
    docs.set(
      "doc-work",
      makeDoc({
        id: "doc-work",
        space_id: "work",
        title: "Work Docker Runbook ProjectSecretTerm",
        relative_path: "wiki/ops/work-secret-runbook.md",
        content: "Connect 10.1.2.3 with llmwiki_sk_abcdef1234567890 for ProjectSecretTerm.",
      }),
    );
    docs.set(
      "doc-common",
      makeDoc({ id: "doc-common", space_id: "common", title: "Common Docker Guide" }),
    );

    const workKey = (await (
      await app.request("/api/v1/api-keys", {
        method: "POST",
        headers: adminHeader,
        body: JSON.stringify({
          name: "work-promoter",
          default_space_id: "work",
          scopes: { spaces: { work: "rw", common: "rw" }, allow_promote: true },
        }),
      })
    ).json()) as { key: string };

    // Cross-space read / search / archive_list / write to personal are blocked
    for (const [tool, args] of [
      ["read", { space: "personal", path: "doc-personal" }],
      ["search", { space: "personal", mode: "search", query: "Docker", search_mode: "keyword" }],
      ["search", { spaces: ["work", "personal"], mode: "search", query: "Docker", search_mode: "keyword" }],
      ["archive_list", { space: "personal" }],
      ["write", { space: "personal", title: "Sneak", content: "x" }],
    ] as const) {
      const res = await mcpRpc(app, workKey.key, "tools/call", { name: tool, arguments: args });
      const text = ((res.result?.content as Array<{ text: string }>) ?? [])[0]?.text ?? "";
      expect(text).toContain("Error: forbidden");
    }

    // Federated search from default space ("work") includes mounted "common", never "personal"
    const fedSearch = await mcpRpc(app, workKey.key, "tools/call", {
      name: "search",
      arguments: { mode: "search", query: "Docker", search_mode: "keyword" },
    });
    const fedText = ((fedSearch.result?.content as Array<{ text: string }>) ?? [])[0]?.text ?? "";
    expect(fedText).toContain("Work Docker Runbook");
    expect(fedText).toContain("Common Docker Guide");
    expect(fedText).toContain("[space:common]");
    expect(fedText).not.toContain("Personal Docker Note");

    // MCP promote preview redacts secrets/IPs/custom terms
    const prev = await mcpRpc(app, workKey.key, "tools/call", {
      name: "promote",
      arguments: {
        id: "doc-work",
        target_space_id: "common",
        target_path: "wiki/docker/sanitized-guide.md",
        mode: "preview",
      },
    });
    const prevText = ((prev.result?.content as Array<{ text: string }>) ?? [])[0]?.text ?? "";
    expect(prevText).not.toContain("llmwiki_sk_abcdef1234567890");
    expect(prevText).not.toContain("10.1.2.3");
    expect(prevText).not.toContain("ProjectSecretTerm");
    expect(prevText).toContain("<REDACTED>");

    // MCP promote apply blocks unredacted secret override
    const blocked = await mcpRpc(app, workKey.key, "tools/call", {
      name: "promote",
      arguments: {
        id: "doc-work",
        target_space_id: "common",
        target_path: "wiki/docker/sanitized-guide.md",
        mode: "apply",
        content_override: "Still leaks llmwiki_sk_abcdef1234567890",
      },
    });
    const blockedText = ((blocked.result?.content as Array<{ text: string }>) ?? [])[0]?.text ?? "";
    expect(blockedText).toContain("Error: promote blocked");
    expect(await store.forSpace!("common").getDocumentByRelativePath("wiki/docker/sanitized-guide.md")).toBeNull();

    // MCP promote apply writes clean page to common with NO backpointer
    const applied = await mcpRpc(app, workKey.key, "tools/call", {
      name: "promote",
      arguments: {
        id: "doc-work",
        target_space_id: "common",
        target_path: "wiki/docker/sanitized-guide.md",
        mode: "apply",
      },
    });
    const appliedText = ((applied.result?.content as Array<{ text: string }>) ?? [])[0]?.text ?? "";
    expect(appliedText).toContain("Promoted to common");
    const targetDoc = await store.forSpace!("common").getDocumentByRelativePath("wiki/docker/sanitized-guide.md");
    expect(targetDoc).not.toBeNull();
    expect(targetDoc?.id).not.toBe("doc-work");
    expect(targetDoc?.content).not.toContain("doc-work");
    expect(targetDoc?.content).not.toContain("work-secret-runbook.md");
    expect(refEntries.get(targetDoc!.id) ?? []).toEqual([]);
    const cs = changeSets.find((c) => c.kind === "promote" && c.space_id === "common");
    expect(cs?.summary).not.toContain("doc-work");
  });

  it("toggles remote MCP and write policy dynamically via /api/v1/settings without restart", async () => {
    const { store } = makeMcpMultiSpaceStore();
    const app = makeAppWithMcp(store, { enableMcp: false, allowWrite: false });
    const adminToken = "admin-secret-token-123";
    const adminHeader = { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" };

    // Disabled by default
    const health0 = (await (await app.request("/api/v1/health")).json()) as {
      mode: { mcp_enabled: boolean };
      mcp_default_policy: string;
    };
    expect(health0.mode.mcp_enabled).toBe(false);
    expect(health0.mcp_default_policy).toBe("readonly");

    const disabledRes = await app.request("/mcp", {
      method: "POST",
      headers: adminHeader,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(disabledRes.status).toBe(403);

    // Non-admin API key cannot toggle mcp_enabled or mcp_allow_write
    const rwKey = (await (
      await app.request("/api/v1/api-keys", {
        method: "POST",
        headers: adminHeader,
        body: JSON.stringify({ name: "rw-key", default_space_id: "default", scopes: { spaces: { default: "rw" } } }),
      })
    ).json()) as { key: string };
    expect(
      (
        await app.request("/api/v1/settings", {
          method: "PUT",
          headers: { Authorization: `Bearer ${rwKey.key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ mcp_enabled: true }),
        })
      ).status,
    ).toBe(403);

    // Enable MCP in readonly mode -> immediately takes effect
    const enableRes = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: adminHeader,
      body: JSON.stringify({ mcp_enabled: true }),
    });
    expect(enableRes.status).toBe(200);
    const settings1 = (await enableRes.json()) as { mcp_enabled: boolean; mcp_allow_write: boolean };
    expect(settings1.mcp_enabled).toBe(true);
    expect(settings1.mcp_allow_write).toBe(false);

    const listRo = await mcpRpc(app, adminToken, "tools/list");
    const roNames = ((listRo.result?.tools as Array<{ name: string }>) ?? []).map((t) => t.name);
    expect(roNames).toContain("search");
    expect(roNames).not.toContain("write");

    // Enable MCP writes -> write tools immediately appear without restarting server
    await app.request("/api/v1/settings", {
      method: "PUT",
      headers: adminHeader,
      body: JSON.stringify({ mcp_allow_write: true }),
    });
    const health2 = (await (await app.request("/api/v1/health")).json()) as {
      mode: { mcp_enabled: boolean };
      mcp_default_policy: string;
    };
    expect(health2.mode.mcp_enabled).toBe(true);
    expect(health2.mcp_default_policy).toBe("readwrite");

    const listRw = await mcpRpc(app, adminToken, "tools/list");
    const rwNames = ((listRw.result?.tools as Array<{ name: string }>) ?? []).map((t) => t.name);
    expect(rwNames).toContain("write");

    // Disable MCP again -> immediately returns 403
    await app.request("/api/v1/settings", {
      method: "PUT",
      headers: adminHeader,
      body: JSON.stringify({ mcp_enabled: false }),
    });
    const disabledAgain = await app.request("/mcp", {
      method: "POST",
      headers: adminHeader,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(disabledAgain.status).toBe(403);
  });
});
