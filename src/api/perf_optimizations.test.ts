import { createHash } from "node:crypto";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { hashApiKey } from "./api_keys.js";
import { buildReferencesPayload, invalidateReferencesIndexCache } from "./context.js";
import { clearQueryEmbeddingCache, computeQueryEmbedding } from "./search.js";
import { formatDocumentRead, parseReadFormatOptions } from "../mcp/local_tools.js";
import { defaultToolPolicy } from "../mcp/policy.js";
import { McpServer } from "../mcp/server.js";
import { registerTools } from "../mcp/tools.js";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";
import {
  API_KEY_PREFIX,
  DEFAULT_SPACE_ID,
  type ArchiveFile,
  type Document,
  type FolderWithCount,
} from "../store/types.js";

function sha256(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

function makeDoc(overrides: Partial<Document> & { id: string; relative_path: string; content: string }): Document {
  const rel = overrides.relative_path;
  const parts = rel.split("/");
  const filename = overrides.filename ?? parts[parts.length - 1] ?? `${overrides.id}.md`;
  const dir = parts.length > 1 ? `/${parts.slice(0, -1).join("/")}/` : "/";
  return {
    user_id: "u1",
    filename,
    title: overrides.title ?? filename.replace(/\.md$/, ""),
    path: overrides.path ?? dir,
    source_kind: "wiki",
    file_type: "md",
    file_size: Buffer.byteLength(overrides.content, "utf8"),
    document_number: 1,
    status: "indexed",
    page_count: 1,
    tags: [],
    date: "2026-12-01",
    metadata: "{}",
    error_message: "",
    version: 1,
    parser: "md",
    content_hash: sha256(overrides.content),
    stale_since: "",
    highlights: "[]",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    page_type: "concept",
    page_status: "active",
    space_id: DEFAULT_SPACE_ID,
    ...overrides,
  };
}

function makeTestEnv() {
  const p1Rel = "profiles/alpha.yaml";
  const p2Rel = "profiles/beta.yaml";
  const p1Buf = Buffer.from("service: alpha\nreplicas: 2\n", "utf8");
  const p2Buf = Buffer.from("service: beta\nreplicas: 3\n", "utf8");
  const inlineArchiveBytes = new Map<string, Uint8Array>([
    ["af-1", new Uint8Array(p1Buf)],
    ["af-2", new Uint8Array(p2Buf)],
  ]);
  const hostAContent = [
    "---",
    "title: Host A",
    "---",
    "",
    "# Host A",
    "",
    "## Summary",
    "- role: compute",
    "- region: eu-west",
    "",
    "### Subnotes",
    "- owner: ops",
    "",
    "## Changelog",
    ...Array.from({ length: 40 }, (_, i) => `- 2026-01-${String(i + 1).padStart(2, "0")}: routine log entry ${i}`),
  ].join("\n");

  const hostBContent = [
    "# Host B",
    "",
    "## Summary",
    "- role: storage",
    "See [[ops/hosts/host-a|Host A]].",
    "",
    "## Changelog",
    "- 2026-01-02: created",
  ].join("\n");

  const docs = new Map<string, Document>([
    ["doc-a", makeDoc({ id: "doc-a", relative_path: "wiki/ops/hosts/host-a.md", title: "Host A", content: hostAContent, tags: ["ops", "host"] })],
    ["doc-b", makeDoc({ id: "doc-b", relative_path: "wiki/ops/hosts/host-b.md", title: "Host B", content: hostBContent, tags: ["ops"] })],
    ["doc-idx", makeDoc({ id: "doc-idx", relative_path: "wiki/ops/hosts/index.md", title: "Hosts Index", content: "# Hosts Index\n", tags: ["ops"] })],
    ["doc-guide", makeDoc({ id: "doc-guide", relative_path: "wiki/guides/start.md", title: "Getting Started", content: "# Getting Started\n\nWelcome.", tags: ["guide"] })],
  ]);

  const folders: FolderWithCount[] = [
    { path: "ops", display_name: "Ops", description: "", sort_order: 1, created_at: "", updated_at: "", direct_count: 0, total_count: 3 },
    { path: "ops/hosts", display_name: "Hosts", description: "", sort_order: 2, created_at: "", updated_at: "", direct_count: 3, total_count: 3 },
    { path: "guides", display_name: "Guides", description: "", sort_order: 3, created_at: "", updated_at: "", direct_count: 1, total_count: 1 },
  ];

  const archiveFiles = new Map<string, ArchiveFile>([
    [
      "af-1",
      {
        id: "af-1",
        folder_path: "profiles",
        filename: "alpha.yaml",
        title: "Alpha",
        relative_path: p1Rel,
        media_type: "text/yaml",
        kind: "text",
        size: p1Buf.length,
        sha256: sha256(p1Buf.toString("utf8")),
        storage_backend: "db",
        storage_key: "",
        source_ref: "",
        origin: "upload",
        tags: [],
        metadata: {},
        sync_policy: "default",
        created_at: "",
        updated_at: "",
        deleted_at: "",
        space_id: DEFAULT_SPACE_ID,
      } as ArchiveFile,
    ],
    [
      "af-2",
      {
        id: "af-2",
        folder_path: "profiles",
        filename: "beta.yaml",
        title: "Beta",
        relative_path: p2Rel,
        media_type: "text/yaml",
        kind: "text",
        size: p2Buf.length,
        sha256: sha256(p2Buf.toString("utf8")),
        storage_backend: "db",
        storage_key: "",
        source_ref: "",
        origin: "upload",
        tags: [],
        metadata: {},
        sync_policy: "default",
        created_at: "",
        updated_at: "",
        deleted_at: "",
        space_id: DEFAULT_SPACE_ID,
      } as ArchiveFile,
    ],
  ]);

  const rawKey = `${API_KEY_PREFIX}perf_test_secret_key_001`;
  const keyHash = hashApiKey(rawKey);
  const apiKeyRecord = {
    id: "key-1",
    name: "perf-test",
    prefix: rawKey.slice(0, API_KEY_PREFIX.length + 4),
    default_space_id: DEFAULT_SPACE_ID,
    scopes: { spaces: { [DEFAULT_SPACE_ID]: "admin" as const } },
    legacy_wildcard: false,
    created_at: "2026-12-01T00:00:00.000Z",
    last_used_at: "",
  };

  const spies = {
    listDocumentsFiltered: vi.fn(async () => [...docs.values()]),
    getDocument: vi.fn(async (id: string) => docs.get(id) ?? null),
    getDocumentsByIds: vi.fn(async (ids: string[]) => ids.map((id) => docs.get(id)).filter((d): d is Document => Boolean(d))),
    getDocumentByRelativePath: vi.fn(async (rel: string) => {
      for (const d of docs.values()) if (d.relative_path === rel) return d;
      return null;
    }),
    getDocumentsByRelativePaths: vi.fn(async (rels: string[]) => {
      const set = new Set(rels);
      return [...docs.values()].filter((d) => set.has(d.relative_path));
    }),
    getArchiveFile: vi.fn(async (id: string) => archiveFiles.get(id) ?? null),
    getArchiveFilesByIds: vi.fn(async (ids: string[]) => ids.map((id) => archiveFiles.get(id)).filter((f): f is ArchiveFile => Boolean(f))),
    getArchiveFileByRelativePath: vi.fn(async (rel: string) => {
      for (const f of archiveFiles.values()) if (f.relative_path === rel) return f;
      return null;
    }),
    getArchiveFilesByRelativePaths: vi.fn(async (rels: string[]) => {
      const set = new Set(rels);
      return [...archiveFiles.values()].filter((f) => set.has(f.relative_path));
    }),
    findApiKeyByHash: vi.fn(async (hash: string) => (hash === keyHash ? apiKeyRecord : null)),
    touchApiKey: vi.fn(async () => undefined),
    listReferenceEntries: vi.fn(async () => []),
    listDocumentArchiveSources: vi.fn(async () => []),
    listMirrorLinksByTarget: vi.fn(async () => []),
  };

  const store = {
    spaceId: DEFAULT_SPACE_ID,
    ...spies,
    listFolders: vi.fn(async () => folders),
    listArchiveFiles: vi.fn(async () => [...archiveFiles.values()]),
    getArchiveFileInlineBytes: vi.fn(async (id: string) => inlineArchiveBytes.get(id) ?? null),
    listSpaces: vi.fn(async () => []),
    getSpace: vi.fn(async () => null),
    getConfig: vi.fn(async () => ""),
    getAllConfig: vi.fn(async () => ({})),
    createActivityLog: vi.fn(async () => undefined),
    listApiKeys: vi.fn(async () => [apiKeyRecord]),
    deleteApiKey: vi.fn(async () => true),
  } as unknown as Store;

  const adminToken = "admin-perf-test-token";
  const app = createApp({
    db: store,
    token: adminToken,
    workspace: "",
    webRoot: "/tmp/nonexistent-web",
    skillsRoot: path.resolve(process.cwd(), "skills"),
  });

  return { app, store, spies, docs, rawKey, adminToken };
}

describe("S0 & S1 server performance optimizations", () => {
  it("skips full-space document scan in buildReferencesPayload when content has no wikilinks, and caches parser when wikilinks exist", async () => {
    const { store, spies, docs } = makeTestEnv();

    // Doc A has no [[...]] wikilinks -> should NOT scan listDocumentsFiltered
    const refsA = await buildReferencesPayload(store, docs.get("doc-a")!, store);
    expect(refsA.wikilinks).toEqual([]);
    expect(spies.listDocumentsFiltered).toHaveBeenCalledTimes(0);

    // Doc B has [[ops/hosts/host-a|Host A]] -> loads index once, second call hits TTL cache
    const refsB1 = await buildReferencesPayload(store, docs.get("doc-b")!, store);
    expect(refsB1.wikilinks).toHaveLength(1);
    expect(refsB1.wikilinks[0]?.doc_id).toBe("doc-a");
    expect(spies.listDocumentsFiltered).toHaveBeenCalledTimes(1);

    const refsB2 = await buildReferencesPayload(store, docs.get("doc-b")!, store);
    expect(refsB2.wikilinks).toHaveLength(1);
    expect(spies.listDocumentsFiltered).toHaveBeenCalledTimes(1);

    // Explicit invalidation forces reload
    invalidateReferencesIndexCache(store, DEFAULT_SPACE_ID);
    await buildReferencesPayload(store, docs.get("doc-b")!, store);
    expect(spies.listDocumentsFiltered).toHaveBeenCalledTimes(2);
  });

  it("supports include_refs=false, outline_only, heading, line_start/line_end, and ETag/304 on document read", async () => {
    const { app, spies, rawKey } = makeTestEnv();
    const auth = { Authorization: `Bearer ${rawKey}` };

    // include_refs=false + heading slice avoids ref queries and returns only the requested section
    const res1 = await app.request(
      "/api/v1/documents/by-path?path=wiki/ops/hosts/host-a.md&include_refs=false&heading=Summary",
      { headers: auth },
    );
    expect(res1.status).toBe(200);
    const etag = res1.headers.get("etag");
    expect(etag).toBeTruthy();
    const body1 = (await res1.json()) as {
      content: string;
      section_matched: boolean;
      section_heading: string;
      wikilinks: unknown[];
    };
    expect(body1.section_matched).toBe(true);
    expect(body1.section_heading).toBe("Summary");
    expect(body1.content).toContain("role: compute");
    expect(body1.content).toContain("### Subnotes");
    expect(body1.content).not.toContain("## Changelog");
    expect(spies.listReferenceEntries).toHaveBeenCalledTimes(0);

    // ETag conditional request -> 304 Not Modified
    const res304 = await app.request(
      "/api/v1/documents/by-path?path=wiki/ops/hosts/host-a.md&include_refs=false&heading=Summary",
      { headers: { ...auth, "If-None-Match": etag! } },
    );
    expect(res304.status).toBe(304);

    // outline_only returns headings without full content
    const resOutline = await app.request(
      "/api/v1/documents/by-path?path=wiki/ops/hosts/host-a.md&include_refs=false&outline_only=true",
      { headers: auth },
    );
    expect(resOutline.status).toBe(200);
    const bodyOutline = (await resOutline.json()) as { content: string; outline: string[] };
    expect(bodyOutline.content).toBe("");
    expect(bodyOutline.outline).toContain("L7: ## Summary");
    expect(bodyOutline.outline).toContain("L14: ## Changelog");

    // line_start / line_end slice
    const resLines = await app.request(
      "/api/v1/documents/doc-a?include_refs=false&line_start=7&line_end=9",
      { headers: auth },
    );
    expect(resLines.status).toBe(200);
    const bodyLines = (await resLines.json()) as { content: string; line_sliced: boolean };
    expect(bodyLines.line_sliced).toBe(true);
    expect(bodyLines.content).toBe("## Summary\n- role: compute\n- region: eu-west");
  });

  it("uses batch SQL lookup on POST /documents/batch-get and supports folder, exclude_index, and heading", async () => {
    const { app, spies, rawKey } = makeTestEnv();
    const headers = { Authorization: `Bearer ${rawKey}`, "Content-Type": "application/json" };

    const resIds = await app.request("/api/v1/documents/batch-get", {
      method: "POST",
      headers,
      body: JSON.stringify({ ids: ["doc-a", "doc-b"], fields: "content", heading: "Summary" }),
    });
    expect(resIds.status).toBe(200);
    const bodyIds = (await resIds.json()) as { documents: Array<{ id: string; content: string }> };
    expect(bodyIds.documents).toHaveLength(2);
    expect(bodyIds.documents[0]?.content).toContain("role: compute");
    expect(bodyIds.documents[0]?.content).not.toContain("## Changelog");
    expect(spies.getDocumentsByIds).toHaveBeenCalledTimes(1);
    expect(spies.getDocument).toHaveBeenCalledTimes(0);

    const resFolder = await app.request("/api/v1/documents/batch-get", {
      method: "POST",
      headers,
      body: JSON.stringify({ folder: "wiki/ops/hosts", exclude_index: true, heading: "Summary" }),
    });
    expect(resFolder.status).toBe(200);
    const bodyFolder = (await resFolder.json()) as { documents: Array<{ id: string; content: string }> };
    expect(bodyFolder.documents.map((d) => d.id)).toEqual(["doc-a", "doc-b"]);
    expect(bodyFolder.documents.every((d) => !d.content.includes("## Changelog"))).toBe(true);
  });

  it("uses batch SQL lookup on POST /archives/files/batch-get and returns ETag/304 on raw download", async () => {
    const { app, spies, rawKey } = makeTestEnv();
    const headers = { Authorization: `Bearer ${rawKey}`, "Content-Type": "application/json" };

    const resBatch = await app.request("/api/v1/archives/files/batch-get", {
      method: "POST",
      headers,
      body: JSON.stringify({ ids: ["af-1", "af-2"], include_text: true }),
    });
    expect(resBatch.status).toBe(200);
    const bodyBatch = (await resBatch.json()) as { files: Array<{ id: string; text: string }> };
    expect(bodyBatch.files).toHaveLength(2);
    expect(bodyBatch.files[0]?.text).toContain("service: alpha");
    expect(spies.getArchiveFilesByIds).toHaveBeenCalledTimes(1);
    expect(spies.getArchiveFile).toHaveBeenCalledTimes(0);

    const resRaw = await app.request("/api/v1/archives/files/af-1/raw", {
      headers: { Authorization: `Bearer ${rawKey}` },
    });
    expect(resRaw.status).toBe(200);
    const etag = resRaw.headers.get("etag");
    expect(etag).toBeTruthy();

    const resRaw304 = await app.request("/api/v1/archives/files/af-1/raw", {
      headers: { Authorization: `Bearer ${rawKey}`, "If-None-Match": etag! },
    });
    expect(resRaw304.status).toBe(304);
  });

  it("supports folder and compact=1 on GET /api/v1/tree and gzip compression on large responses", async () => {
    const { app, rawKey } = makeTestEnv();
    const auth = { Authorization: `Bearer ${rawKey}` };

    const resCompact = await app.request("/api/v1/tree?folder=ops/hosts&compact=1", { headers: auth });
    expect(resCompact.status).toBe(200);
    const bodyCompact = (await resCompact.json()) as {
      folders: Array<{ path: string }>;
      documents: Array<Record<string, unknown>>;
    };
    expect(bodyCompact.folders.map((f) => f.path)).toEqual(["ops/hosts"]);
    expect(bodyCompact.documents).toHaveLength(3);
    expect(Object.keys(bodyCompact.documents[0]!).sort()).toEqual([
      "filename",
      "id",
      "page_status",
      "page_type",
      "path",
      "relative_path",
      "tags",
      "title",
      "updated_at",
      "version",
    ]);

    // Response > 1KB with Accept-Encoding: gzip should be gzipped
    const resGzip = await app.request("/api/v1/documents/by-path?path=wiki/ops/hosts/host-a.md&include_refs=false", {
      headers: { ...auth, "Accept-Encoding": "gzip" },
    });
    expect(resGzip.status).toBe(200);
    expect(resGzip.headers.get("content-encoding")).toBe("gzip");
    const inflated = JSON.parse(gunzipSync(Buffer.from(await resGzip.arrayBuffer())).toString("utf8")) as { id: string };
    expect(inflated.id).toBe("doc-a");
  });

  it("caches API key auth lookup, throttles touchApiKey, and invalidates on API key mutation", async () => {
    const { app, spies, rawKey, adminToken } = makeTestEnv();
    const auth = { Authorization: `Bearer ${rawKey}` };

    await app.request("/api/v1/documents/doc-a?include_refs=false", { headers: auth });
    await app.request("/api/v1/documents/doc-b?include_refs=false", { headers: auth });
    expect(spies.findApiKeyByHash).toHaveBeenCalledTimes(1);
    expect(spies.touchApiKey).toHaveBeenCalledTimes(1);

    // Admin mutation on /api/v1/api-keys invalidates the auth cache immediately
    const delRes = await app.request("/api/v1/api-keys/key-1", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(delRes.status).toBe(200);
    await app.request("/api/v1/documents/doc-a?include_refs=false", { headers: auth });
    expect(spies.findApiKeyByHash).toHaveBeenCalledTimes(2);
  });

  it("caches successful computeQueryEmbedding results per (db, model, query) and never caches errors", async () => {
    const db = {} as Store;
    const embeddings = vi.fn(async (_model: string, input: string[]) => [[input[0]!.length, 0.5]]);
    const resolver = vi.fn(async () => ({
      client: { embeddings },
      settings: { instanceId: "inst-1", model: "embed-v1", dim: 2, minCosine: 0.48 },
    }));

    const first = await computeQueryEmbedding(db, "network latency", { resolveEmbeddingClient: resolver });
    const second = await computeQueryEmbedding(db, "  network latency  ", { resolveEmbeddingClient: resolver });
    expect(first).toEqual({ ok: true, vector: [15, 0.5], model: "embed-v1", minCosine: 0.48 });
    expect(second).toEqual(first);
    expect(embeddings).toHaveBeenCalledTimes(1);

    // Errors are NOT cached
    const failingEmbeddings = vi
      .fn()
      .mockRejectedValueOnce(new Error("transient upstream 503"))
      .mockResolvedValueOnce([[1, 2]]);
    const failingResolver = vi.fn(async () => ({
      client: { embeddings: failingEmbeddings },
      settings: { instanceId: "inst-1", model: "embed-v2", dim: 2, minCosine: 0.5 },
    }));
    const errRes = await computeQueryEmbedding(db, "retry me", { resolveEmbeddingClient: failingResolver });
    expect(errRes.ok).toBe(false);
    const okRes = await computeQueryEmbedding(db, "retry me", { resolveEmbeddingClient: failingResolver });
    expect(okRes).toEqual({ ok: true, vector: [1, 2], model: "embed-v2", minCosine: 0.5 });
    expect(failingEmbeddings).toHaveBeenCalledTimes(2);

    clearQueryEmbeddingCache(db);
  });

  it("supports heading slicing in MCP read and folder/exclude_index/heading/batch SQL in MCP batch_read", async () => {
    const { store, spies, docs } = makeTestEnv();

    const formatted = formatDocumentRead(docs.get("doc-a")!, parseReadFormatOptions({ heading: "Summary" }));
    expect(formatted).toContain("Section: Summary");
    expect(formatted).toContain("role: compute");
    expect(formatted).not.toContain("## Changelog");

    const server = new McpServer("test", "test");
    registerTools(server, "", store);
    const res = await server.handleRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "batch_read",
          arguments: { folder: "wiki/ops/hosts", exclude_index: true, heading: "Summary" },
        },
      },
      defaultToolPolicy(),
    );
    const text = ((res?.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text) ?? "";
    expect(text).toContain("Found 2 document(s)");
    expect(text).toContain("role: compute");
    expect(text).toContain("role: storage");
    expect(text).not.toContain("Hosts Index");
    expect(text).not.toContain("## Changelog");
    expect(spies.getDocumentsByIds).toHaveBeenCalledTimes(1);
    expect(spies.getDocument).toHaveBeenCalledTimes(0);
  });
});
