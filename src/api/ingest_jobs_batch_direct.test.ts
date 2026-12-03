import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultToolPolicy, effectivePolicyForAuth, toolPolicyAllows } from "../mcp/policy.js";
import { McpServer } from "../mcp/server.js";
import { registerTools } from "../mcp/tools.js";
import { createApp } from "../server/app.js";
import { scopedStore, type Store } from "../store/interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type ApiKeyRecord,
  type ArchiveFile,
  type ChangeSet,
  type Document,
  type IngestJob,
  type PageWrite,
  type Space,
} from "../store/types.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

interface StoredKey extends ApiKeyRecord {
  key_hash: string;
}

function makeSpace(id: string, name: string): Space {
  return {
    id,
    name,
    description: `${name} space`,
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
  };
}

function makeTestStore() {
  const spaces = new Map<string, Space>([
    [DEFAULT_SPACE_ID, makeSpace(DEFAULT_SPACE_ID, "Default")],
    ["work", makeSpace("work", "Work")],
    ["readonly", makeSpace("readonly", "ReadOnly")],
  ]);
  const keys = new Map<string, StoredKey>();
  const docs = new Map<string, Document>();
  const archives = new Map<string, ArchiveFile>();
  const jobs = new Map<string, IngestJob>();
  const docArchiveLinks = new Map<string, string[]>();
  let seq = 0;

  const nextId = (prefix: string) => `${prefix}-${++seq}`;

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

  const makeScoped = (spaceId: string): Store =>
    ({
      spaceId,
      getConfig: vi.fn(async () => ""),
      getAllConfig: vi.fn(async () => ({})),
      listRuleFiles: vi.fn(async () => []),
      insertIngestJobEvent: vi.fn(async () => undefined),
      createActivity: vi.fn(async () => undefined),
      insertActivity: vi.fn(async () => undefined),
      createArchiveFolder: vi.fn(async () => undefined),
      ensureArchiveFolderPath: vi.fn(async (p: string) => ({ id: nextId("afdir"), path: p })),
      getArchiveFileByRelativePath: vi.fn(async () => null),
      findArchiveFileBySha256: vi.fn(async () => null),
      createArchiveFile: vi.fn(async (file: ArchiveFile) => {
        const saved = { ...file, id: file.id || nextId("af") };
        archives.set(saved.id, saved);
        return saved;
      }),
      setArchiveFileIngestJobId: vi.fn(async (id: string, jobId: string) => {
        const f = archives.get(id);
        if (f) f.ingest_job_id = jobId;
      }),
      createIngestJob: vi.fn(async (job: IngestJob) => {
        job.id = nextId("job");
        job.created_at = "2026-12-02T00:00:00.000Z";
        job.updated_at = "2026-12-02T00:00:00.000Z";
        jobs.set(job.id, { ...job, space_id: spaceId } as IngestJob);
      }),
      getIngestJob: vi.fn(async (id: string) => {
        const j = jobs.get(id) as (IngestJob & { space_id?: string }) | undefined;
        if (!j) return null;
        return (j.space_id ?? DEFAULT_SPACE_ID) === spaceId ? j : null;
      }),
      markIngestJobSucceeded: vi.fn(async (id: string, summary: string) => {
        const j = jobs.get(id);
        if (j) {
          j.status = "succeeded";
          j.result_summary = summary;
        }
      }),
      getDocumentByRelativePath: vi.fn(async (relPath: string) => {
        for (const d of docs.values()) {
          if ((d.space_id ?? DEFAULT_SPACE_ID) === spaceId && d.relative_path === relPath && !d.deleted_at) {
            return d;
          }
        }
        return null;
      }),
      getDocument: vi.fn(async (id: string) => docs.get(id) ?? null),
      getDocumentByPath: vi.fn(async (filename: string, dirPath: string) => {
        for (const d of docs.values()) {
          if ((d.space_id ?? DEFAULT_SPACE_ID) === spaceId && d.filename === filename && d.path === dirPath) {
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
      listDocuments: vi.fn(async () =>
        [...docs.values()].filter((d) => (d.space_id ?? DEFAULT_SPACE_ID) === spaceId && !d.deleted_at),
      ),
      listDocumentsFiltered: vi.fn(async () =>
        [...docs.values()].filter((d) => (d.space_id ?? DEFAULT_SPACE_ID) === spaceId && !d.deleted_at),
      ),
      listFolders: vi.fn(async () => []),
      ensureFolder: vi.fn(async () => undefined),
      listReferenceEntries: vi.fn(async () => []),
      replaceReferenceEntriesInTx: vi.fn(async () => undefined),
      replaceReferencesInTx: vi.fn(async () => undefined),
      applyChangeSet: vi.fn(async (cs: ChangeSet, writes: PageWrite[]) => {
        const allowedKinds = new Set(["ingest", "review_apply", "rollback", "manual", "delete", "import", "promote"]);
        if (!allowedKinds.has(cs.kind)) {
          throw new Error(`new row for relation "change_sets" violates check constraint "change_sets_kind_check": ${cs.kind}`);
        }
        for (const w of writes) {
          if (w.document) {
            const id = w.document.id || nextId("doc");
            const saved: Document = {
              ...w.document,
              id,
              version: (w.document.version || 0) + 1,
              space_id: spaceId,
            };
            w.document.id = id;
            w.document.version = saved.version;
            docs.set(id, saved);
          }
        }
      }),
      linkDocumentArchiveSource: vi.fn(async (docId: string, afId: string) => {
        const list = docArchiveLinks.get(docId) ?? [];
        list.push(afId);
        docArchiveLinks.set(docId, list);
      }),
    }) as unknown as Store;

  const rootStore = {
    ...makeScoped(DEFAULT_SPACE_ID),
    spaceId: undefined,
    forSpace: vi.fn((spaceId: string) => makeScoped(spaceId)),
    hasUsers: vi.fn(async () => false),
    listSpaces: vi.fn(async () => [...spaces.values()]),
    getSpace: vi.fn(async (id: string) => spaces.get(id) ?? null),
    listSpaceMounts: vi.fn(async () => []),
    listMountedSpaces: vi.fn(async () => []),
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
    findApiKeyByHash: vi.fn(async (hash: string) => {
      for (const item of keys.values()) {
        if (item.key_hash === hash) return toPublicKey(item);
      }
      return null;
    }),
    getApiKeyById: vi.fn(async (id: string) => {
      const item = keys.get(id);
      return item ? toPublicKey(item) : null;
    }),
    touchApiKey: vi.fn(async () => undefined),
  } as unknown as Store;

  return { db: rootStore, docs, jobs, docArchiveLinks };
}

describe("llmwiki batch, direct ingest, spaces?writable=1, and MCP tools", () => {
  it("filters writable spaces with GET /api/v1/spaces?writable=1", async () => {
    const workspace = mkdtempSync(path.join(os.tmpdir(), "llmwiki-batch-"));
    tempDirs.push(workspace);
    const { db } = makeTestStore();
    const app = createApp({
      db,
      token: "admin-secret-token-123",
      publicWiki: false,
      noMcp: true,
      mcpAllowWrite: false,
      workspace,
      webRoot: "/tmp/no-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });
    const adminHeader = { Authorization: "Bearer admin-secret-token-123", "Content-Type": "application/json" };
    const { key: rawKey } = (await (
      await app.request("/api/v1/api-keys", {
        method: "POST",
        headers: adminHeader,
        body: JSON.stringify({
          name: "scoped-key",
          default_space_id: DEFAULT_SPACE_ID,
          scopes: { spaces: { default: "rw", work: "rw", readonly: "r" }, allow_promote: false },
        }),
      })
    ).json()) as { key: string };

    const resAll = await app.request("/api/v1/spaces", { headers: { Authorization: `Bearer ${rawKey}` } });
    expect(resAll.status).toBe(200);
    const allBody = (await resAll.json()) as { spaces: Array<{ id: string }> };
    expect(allBody.spaces.map((s) => s.id)).toEqual(["default", "work", "readonly"]);

    const resWritable = await app.request("/api/v1/spaces?writable=1", { headers: { Authorization: `Bearer ${rawKey}` } });
    expect(resWritable.status).toBe(200);
    const wBody = (await resWritable.json()) as { spaces: Array<{ id: string }> };
    expect(wBody.spaces.map((s) => s.id)).toEqual(["default", "work"]);
  });

  it("supports mode=direct, conflict handling, batch text ingest, and batch-get", async () => {
    const workspace = mkdtempSync(path.join(os.tmpdir(), "llmwiki-batch-"));
    tempDirs.push(workspace);
    const { db, docArchiveLinks } = makeTestStore();
    const app = createApp({
      db,
      token: "admin-secret-token-123",
      publicWiki: false,
      noMcp: true,
      mcpAllowWrite: false,
      workspace,
      webRoot: "/tmp/no-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });
    const adminHeader = { Authorization: "Bearer admin-secret-token-123", "Content-Type": "application/json" };
    const { key: rawKey } = (await (
      await app.request("/api/v1/api-keys", {
        method: "POST",
        headers: adminHeader,
        body: JSON.stringify({
          name: "scoped-key",
          default_space_id: DEFAULT_SPACE_ID,
          scopes: { spaces: { default: "rw", work: "rw", readonly: "r" }, allow_promote: false },
        }),
      })
    ).json()) as { key: string };
    const { key: roRawKey } = (await (
      await app.request("/api/v1/api-keys", {
        method: "POST",
        headers: adminHeader,
        body: JSON.stringify({
          name: "ro-key",
          default_space_id: DEFAULT_SPACE_ID,
          scopes: { spaces: { default: "r", readonly: "r" }, allow_promote: false },
        }),
      })
    ).json()) as { key: string };

    // 1. Invalid target_path (reserved & misplaced) -> 400
    const badRes = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers: { Authorization: `Bearer ${rawKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# Bad", mode: "direct", target_path: "wiki/overview.md" }),
    });
    expect(badRes.status).toBe(400);

    const misplacedRes = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers: { Authorization: `Bearer ${rawKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "# Bad", mode: "direct", target_path: "wiki/foo.md" }),
    });
    expect(misplacedRes.status).toBe(400);

    // 2. Valid direct ingest -> 201, job succeeded immediately, archive linked
    const okRes = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers: { Authorization: `Bearer ${rawKey}`, "Content-Type": "application/json", "X-LLMWiki-Space": "work" },
      body: JSON.stringify({
        content: "---\ntitle: Fleet Probe\ndate: 2026-12-02\ntype: experience\n---\n\n# Fleet Probe\n",
        title: "Fleet Probe",
        filename: "fleet-probe.md",
        mode: "direct",
        target_path: "wiki/experiences/fleet-probe.md",
      }),
    });
    expect(okRes.status, await okRes.clone().text()).toBe(201);
    const okBody = (await okRes.json()) as {
      mode: string;
      job: IngestJob;
      archive_file: ArchiveFile;
      document: { id: string; relative_path: string; version: number };
    };
    expect(okBody.mode).toBe("direct");
    expect(okBody.job.status).toBe("succeeded");
    expect(okBody.document.relative_path).toBe("wiki/experiences/fleet-probe.md");
    expect(docArchiveLinks.get(okBody.document.id)).toEqual([okBody.archive_file.id]);

    // 3. Duplicate path without on_conflict=update -> 409; with on_conflict=update -> 201
    const dupRes = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers: { Authorization: `Bearer ${rawKey}`, "Content-Type": "application/json", "X-LLMWiki-Space": "work" },
      body: JSON.stringify({
        content: "# Dup",
        mode: "direct",
        target_path: "wiki/experiences/fleet-probe.md",
      }),
    });
    expect(dupRes.status).toBe(409);

    const updRes = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers: { Authorization: `Bearer ${rawKey}`, "Content-Type": "application/json", "X-LLMWiki-Space": "work" },
      body: JSON.stringify({
        content: "---\ntitle: Fleet Probe Updated\ndate: 2026-12-02\ntype: experience\n---\n\n# Updated\n",
        mode: "direct",
        target_path: "wiki/experiences/fleet-probe.md",
        on_conflict: "update",
      }),
    });
    expect(updRes.status).toBe(201);
    const updBody = (await updRes.json()) as { document: { version: number } };
    expect(updBody.document.version).toBe(2);

    // 4. Batch text ingest across spaces (1 writable, 1 readonly -> partial accepted + rejected)
    const batchRes = await app.request("/api/v1/ingest/jobs/text/batch", {
      method: "POST",
      headers: { Authorization: `Bearer ${rawKey}`, "Content-Type": "application/json", "X-LLMWiki-Space": "default" },
      body: JSON.stringify({
        items: [
          { space_id: "default", title: "Full Item", filename: "full-item.md", content: "# Full" },
          { space_id: "readonly", title: "Denied Item", filename: "denied.md", content: "# Denied" },
        ],
      }),
    });
    expect(batchRes.status).toBe(201);
    const batchBody = (await batchRes.json()) as {
      accepted: Array<{ job_id: string; space_id: string }>;
      rejected: Array<{ space_id: string; error_code: string }>;
    };
    expect(batchBody.accepted).toHaveLength(1);
    expect(batchBody.accepted[0]?.space_id).toBe("default");
    expect(batchBody.rejected).toHaveLength(1);
    expect(batchBody.rejected[0]?.error_code).toBe("forbidden");

    // 5. Batch-get with readonly key: allowed for default, forbidden for work
    const bgRes = await app.request("/api/v1/ingest/jobs/batch-get", {
      method: "POST",
      headers: { Authorization: `Bearer ${roRawKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [
          { space_id: "default", id: batchBody.accepted[0]!.job_id },
          { space_id: "work", id: okBody.job.id },
        ],
      }),
    });
    expect(bgRes.status).toBe(200);
    const bgBody = (await bgRes.json()) as {
      jobs: Array<{ id: string; space_id: string }>;
      not_found: Array<{ id: string; reason: string }>;
    };
    expect(bgBody.jobs.map((j) => j.id)).toEqual([batchBody.accepted[0]!.job_id]);
    expect(bgBody.not_found[0]?.reason).toBe("forbidden");
  });

  it("exposes list_spaces, ingest_text, and ingest_job_status MCP tools with policy enforcement", async () => {
    const workspace = mkdtempSync(path.join(os.tmpdir(), "llmwiki-mcp-ingest-"));
    tempDirs.push(workspace);
    const { db } = makeTestStore();
    const server = new McpServer("Test", "test");
    server.setToolPolicy(defaultToolPolicy(true));
    registerTools(server, workspace, db);

    const roPolicy = effectivePolicyForAuth(defaultToolPolicy(true), {
      kind: "api_key",
      authenticated: true,
      isGlobalAdmin: false,
      defaultSpaceId: DEFAULT_SPACE_ID,
      spaceRoles: { default: "r" },
      allowPromote: false,
      canManageCredentials: false,
      canAccessGlobalSettings: false,
    });
    expect(toolPolicyAllows(roPolicy, "list_spaces")).toBe(true);
    expect(toolPolicyAllows(roPolicy, "ingest_job_status")).toBe(true);
    expect(toolPolicyAllows(roPolicy, "ingest_text")).toBe(false);

    const spacesRes = await server.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_spaces", arguments: { writable: true } } });
    const spacesText = ((spacesRes?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "{}";
    const parsedSpaces = JSON.parse(spacesText) as { spaces: Array<{ id: string }> };
    expect(parsedSpaces.spaces.length).toBeGreaterThan(0);

    const ingRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "ingest_text", arguments: { content: "# MCP Direct\n", filename: "mcp-direct.md", mode: "direct", target_path: "wiki/notes/mcp-direct.md" } },
    });
    expect(ingRes?.result, JSON.stringify(ingRes)).toBeDefined();
    const ingText = ((ingRes?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "{}";
    const parsedIng = JSON.parse(ingText) as { ok: boolean; job_id: string; status: string };
    expect(parsedIng.ok).toBe(true);
    expect(parsedIng.status).toBe("succeeded");

    const stRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "ingest_job_status", arguments: { id: parsedIng.job_id } },
    });
    const stText = ((stRes?.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "{}";
    const parsedSt = JSON.parse(stText) as { jobs: Array<{ id: string; status: string }> };
    expect(parsedSt.jobs[0]?.status).toBe("succeeded");
  });
});
