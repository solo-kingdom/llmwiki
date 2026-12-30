import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultToolPolicy } from "../mcp/policy.js";
import { McpServer } from "../mcp/server.js";
import { registerTools } from "../mcp/tools.js";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type ApiKeyRecord,
  type ArchiveFile,
  type ArchiveSearchHit,
  type ChangeSet,
  type Document,
  type IngestJob,
  type MirrorSearchHit,
  type PageWrite,
  type SearchChunk,
  type Space,
} from "../store/types.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeSpace(id: string, name: string, kind: "private" | "shared" = "private"): Space {
  return {
    id,
    name,
    description: `${name} space`,
    kind,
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
    created_at: "2026-12-30T00:00:00Z",
    updated_at: "2026-12-30T00:00:00Z",
  };
}

function makeWikiHits(count: number, spaceId = "default", titlePrefix = "Wiki"): SearchChunk[] {
  return Array.from({ length: count }, (_, i) => ({
    document_id: `${spaceId}-w-${i}`,
    space_id: spaceId,
    content: `match body ${i}`,
    page: 1,
    header_breadcrumb: "",
    chunk_index: 0,
    filename: `w-${i}.md`,
    title: `${titlePrefix} ${i}`,
    path: "/wiki/engineering/search/",
    relative_path: `wiki/engineering/search/w-${i}.md`,
    file_type: "md",
    score: 100 - i,
  }));
}

function makeArchiveHits(count: number, spaceId = "default"): ArchiveSearchHit[] {
  return Array.from({ length: count }, (_, i) => ({
    space_id: spaceId,
    match_type: "content",
    snippet: `archive match ${i}`,
    score: 100 - i,
    file: {
      id: `${spaceId}-a-${i}`,
      space_id: spaceId,
      folder_path: "inbox",
      filename: `a-${i}.md`,
      title: `Archive ${i}`,
      relative_path: `inbox/a-${i}.md`,
      media_type: "text/markdown",
      kind: "markdown",
      size: 100,
      sha256: `sha-${spaceId}-${i}`,
      storage_backend: "db",
      storage_key: "",
      origin: "upload",
      source_ref: "",
      ingest_job_id: "",
      created_at: "",
      updated_at: "",
    },
  }));
}

function makeMirrorHits(count: number, spaceId = "default"): MirrorSearchHit[] {
  return Array.from({ length: count }, (_, i) => ({
    item_id: `${spaceId}-m-${i}`,
    space_id: spaceId,
    category: "canvas",
    folder_path: "",
    slug: `canvas-${i}`,
    title: `Canvas ${i}`,
    subtitle: "",
    plain: `mirror match ${i}`,
    status: "verified",
    tags: [],
    snippet: `mirror match ${i}`,
    score: 100 - i,
    updated_at: "2026-12-30T00:00:00Z",
  }));
}

describe("P1-1 Unified Search pagination, lower-bound flag, spaces=all_readable, and MCP mirror search", () => {
  it("returns 100% unique unified results across 7/7/11=25, 29/11/9=49, and 55/30/0=85 with limit=20", async () => {
    for (const [w, a, m] of [
      [7, 7, 11],
      [29, 11, 9],
      [55, 30, 0],
    ] as const) {
      const db = {
        spaceId: DEFAULT_SPACE_ID,
        getConfig: vi.fn(async () => ""),
        listSpaces: vi.fn(async () => [makeSpace(DEFAULT_SPACE_ID, "Default")]),
        listMountedSpaces: vi.fn(async () => []),
        searchChunks: vi.fn(async () => makeWikiHits(w)),
        searchArchiveFiles: vi.fn(async () => makeArchiveHits(a)),
        searchMirrorItems: vi.fn(async () => makeMirrorHits(m)),
      } as unknown as Store;

      const app = createApp({
        db,
        token: "",
        workspace: "",
        webRoot: "/tmp/no-web",
        skillsRoot: path.resolve(process.cwd(), "skills"),
      });

      const seen = new Set<string>();
      let offset = 0;
      let pages = 0;
      for (;;) {
        const res = await app.request(
          `/api/v1/search?q=match&scope=all&mode=keyword&limit=20&offset=${offset}`,
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as {
          searched_spaces: string[];
          effective_mode: string;
          unified_results: Array<{ domain: string; space_id: string; id: string }>;
          unified_total: number;
          unified_has_more: boolean;
          has_more: boolean;
          total_is_lower_bound: boolean;
        };
        expect(body.searched_spaces).toEqual([DEFAULT_SPACE_ID]);
        expect(body.effective_mode).toBe("keyword");
        expect(body.unified_total).toBe(w + a + m);
        expect(body.total_is_lower_bound).toBe(false);
        for (const item of body.unified_results) {
          seen.add(`${item.domain}:${item.space_id}:${item.id}`);
        }
        pages += 1;
        if (!body.unified_has_more) break;
        offset += 20;
      }
      expect(seen.size).toBe(w + a + m);
      expect(pages).toBe(Math.ceil((w + a + m) / 20));
    }
  });

  it("sets total_is_lower_bound=true when candidate fetch cap is reached", async () => {
    const db = {
      spaceId: DEFAULT_SPACE_ID,
      getConfig: vi.fn(async () => ""),
      listSpaces: vi.fn(async () => [makeSpace(DEFAULT_SPACE_ID, "Default")]),
      listMountedSpaces: vi.fn(async () => []),
      searchChunks: vi.fn(async (_q: string, limit: number) => makeWikiHits(limit)),
    } as unknown as Store;

    const app = createApp({
      db,
      token: "",
      workspace: "",
      webRoot: "/tmp/no-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    const res = await app.request("/api/v1/search?q=match&scope=wiki&mode=keyword&limit=20&offset=0");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { total_is_lower_bound: boolean; candidate_truncated: boolean };
    expect(body.total_is_lower_bound).toBe(true);
    expect(body.candidate_truncated).toBe(true);
  });

  it("supports explicit spaces=all_readable without silently expanding default scope, respects RBAC/mounts, and keeps cross-space same-title docs distinct", async () => {
    const spaces = new Map<string, Space>([
      ["default", makeSpace("default", "Default", "private")],
      ["shared-a", makeSpace("shared-a", "Shared A", "shared")],
      ["work", makeSpace("work", "Work", "private")],
      ["secret", makeSpace("secret", "Secret", "private")],
    ]);
    const keys = new Map<string, ApiKeyRecord & { key_hash: string }>();

    const hitsBySpace: Record<string, SearchChunk[]> = {
      default: [
        {
          ...makeWikiHits(1, "default", "Shared Architecture")[0]!,
          document_id: "doc-default-same",
          title: "Shared Architecture",
        },
      ],
      "shared-a": [
        {
          ...makeWikiHits(1, "shared-a", "Shared Architecture")[0]!,
          document_id: "doc-shared-same",
          title: "Shared Architecture",
        },
      ],
      work: [
        {
          ...makeWikiHits(1, "work", "Shared Architecture")[0]!,
          document_id: "doc-work-same",
          title: "Shared Architecture",
        },
      ],
      secret: [
        {
          ...makeWikiHits(1, "secret", "Top Secret")[0]!,
          document_id: "doc-secret",
          title: "Top Secret",
        },
      ],
    };

    const makeScoped = (spaceId: string): Store =>
      ({
        spaceId,
        getConfig: vi.fn(async () => ""),
        createActivityLog: vi.fn(async () => undefined),
        searchChunks: vi.fn(async () => hitsBySpace[spaceId] ?? []),
        searchArchiveFiles: vi.fn(async () => []),
        searchMirrorItems: vi.fn(async () => []),
      }) as unknown as Store;

    const rootDb = {
      ...makeScoped("default"),
      spaceId: undefined,
      forSpace: vi.fn((sid: string) => makeScoped(sid)),
      forSpaces: vi.fn((sids: string[]) => ({
        spaceIds: sids,
        searchChunks: vi.fn(async () => sids.flatMap((sid) => hitsBySpace[sid] ?? [])),
        searchVector: vi.fn(async () => []),
        searchArchiveFiles: vi.fn(async () => []),
        searchMirrorItems: vi.fn(async () => []),
        searchMirrorVector: vi.fn(async () => []),
      })),
      listSpaces: vi.fn(async () => [...spaces.values()]),
      getSpace: vi.fn(async (id: string) => spaces.get(id) ?? null),
      listMountedSpaces: vi.fn(async (sid: string) => (sid === "default" ? [spaces.get("shared-a")!] : [])),
      hasUsers: vi.fn(async () => false),
      createApiKey: vi.fn(async (input: Parameters<Store["createApiKey"]>[0]) => {
        const rec = {
          id: input.id,
          name: input.name,
          prefix: input.prefix,
          key_hash: input.key_hash,
          default_space_id: input.default_space_id ?? "default",
          scopes: input.scopes ?? { spaces: { default: "r" } },
          legacy_wildcard: Boolean(input.legacy_wildcard),
          created_at: "2026-12-30T00:00:00Z",
          last_used_at: null,
        };
        keys.set(rec.id, rec);
        return rec;
      }),
      countApiKeys: vi.fn(async () => keys.size),
      findApiKeyByHash: vi.fn(async (hash: string) => {
        for (const rec of keys.values()) if (rec.key_hash === hash) return rec;
        return null;
      }),
      touchApiKey: vi.fn(async () => undefined),
    } as unknown as Store;

    const app = createApp({
      db: rootDb,
      token: "admin-secret",
      workspace: "",
      webRoot: "/tmp/no-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    const createKey = async (scopeMap: Record<string, "r" | "rw" | "admin">) => {
      const res = await app.request("/api/v1/api-keys", {
        method: "POST",
        headers: { Authorization: "Bearer admin-secret", "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "k",
          default_space_id: "default",
          scopes: { spaces: scopeMap, allow_promote: false },
        }),
      });
      return ((await res.json()) as { key: string }).key;
    };

    const userKey = await createKey({ default: "r", "shared-a": "r", work: "r" });
    const revokedKey = await createKey({ default: "r" });

    // Default omitted `spaces` does NOT include unmounted `work`
    const defaultRes = await app.request("/api/v1/search?q=Shared&mode=keyword", {
      headers: { Authorization: `Bearer ${userKey}` },
    });
    expect(defaultRes.status).toBe(200);
    const defaultBody = (await defaultRes.json()) as { searched_spaces: string[]; results: SearchChunk[] };
    expect(defaultBody.searched_spaces).toEqual(["default", "shared-a"]);
    expect(defaultBody.results.map((r) => r.space_id)).toEqual(["default", "shared-a"]);

    // Explicit spaces=all_readable includes default + shared-a + work, excludes secret, keeps all 3 same-title docs
    const allReadableRes = await app.request("/api/v1/search?q=Shared&mode=keyword&spaces=all_readable", {
      headers: { Authorization: `Bearer ${userKey}` },
    });
    expect(allReadableRes.status).toBe(200);
    const allBody = (await allReadableRes.json()) as { searched_spaces: string[]; results: SearchChunk[] };
    expect(allBody.searched_spaces).toEqual(["default", "shared-a", "work"]);
    expect(allBody.searched_spaces).not.toContain("secret");
    expect(allBody.results).toHaveLength(3);
    expect(new Set(allBody.results.map((r) => `${r.space_id}:${r.document_id}`)).size).toBe(3);

    // Revoked key only gets spaces it can still read (no shared-a mount if not readable!)
    const revokedDefaultRes = await app.request("/api/v1/search?q=Shared&mode=keyword&spaces=all_readable", {
      headers: { Authorization: `Bearer ${revokedKey}` },
    });
    expect(revokedDefaultRes.status).toBe(200);
    const revokedBody = (await revokedDefaultRes.json()) as { searched_spaces: string[] };
    expect(revokedBody.searched_spaces).toEqual(["default"]);
  });

  it("supports MCP search with scope=mirror and surfaces searched_spaces, effective_mode, degraded_reason, and unified_has_more", async () => {
    const db = {
      spaceId: "default",
      getConfig: vi.fn(async () => ""),
      listMountedSpaces: vi.fn(async () => []),
      searchMirrorItems: vi.fn(async () => makeMirrorHits(3, "default")),
      searchMirrorVector: vi.fn(async () => {
        throw new Error("embedding not configured");
      }),
    } as unknown as Store;

    const server = new McpServer("Test", "test");
    server.setToolPolicy(defaultToolPolicy(true));
    registerTools(server, "", db);

    const res = await server.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "search",
        arguments: { mode: "search", scope: "mirror", query: "canvas", limit: 2 },
      },
    });
    const text = (res?.result as { content: Array<{ text: string }> }).content[0]?.text ?? "";
    expect(text).toContain("searched_spaces: [default]");
    expect(text).toContain("effective_mode: keyword");
    expect(text).toContain("degraded_reason:");
    expect(text).toContain("unified_has_more: true");
    expect(text).toContain("Mirror Results (2");
  });
});

describe("P1-2 Direct experience metadata & batch index preservation", () => {
  function makeDirectAndBatchEnv() {
    const workspace = mkdtempSync(path.join(os.tmpdir(), "llmwiki-p1-2-"));
    tempDirs.push(workspace);
    const spaces = new Map<string, Space>([
      ["default", makeSpace("default", "Default")],
      ["work", makeSpace("work", "Work")],
      ["readonly", makeSpace("readonly", "ReadOnly")],
    ]);
    const keys = new Map<string, ApiKeyRecord & { key_hash: string }>();
    const docs = new Map<string, Document>();
    const jobs = new Map<string, IngestJob>();
    let seq = 10;

    const makeScoped = (spaceId: string): Store =>
      ({
        spaceId,
        getConfig: vi.fn(async () => ""),
        getAllConfig: vi.fn(async () => ({})),
        createActivityLog: vi.fn(async () => undefined),
        listRuleFiles: vi.fn(async () => []),
        insertIngestJobEvent: vi.fn(async () => undefined),
        listFolders: vi.fn(async () => []),
        listReferenceEntries: vi.fn(async () => []),
        replaceReferenceEntriesInTx: vi.fn(async () => undefined),
        replaceReferencesInTx: vi.fn(async () => undefined),
        createArchiveFolder: vi.fn(async () => undefined),
        getArchiveFileByRelativePath: vi.fn(async () => null),
        findArchiveFileBySha256: vi.fn(async () => null),
        createArchiveFile: vi.fn(async (file: ArchiveFile) => ({ ...file, id: `af-${++seq}` })),
        setArchiveFileIngestJobId: vi.fn(async () => undefined),
        updateArchiveFileSyncState: vi.fn(async () => null),
        linkDocumentArchiveSource: vi.fn(async () => undefined),
        createIngestJob: vi.fn(async (job: IngestJob) => {
          job.id = `job-${++seq}`;
          job.space_id = spaceId;
          jobs.set(job.id, { ...job });
        }),
        getIngestJob: vi.fn(async (id: string) => {
          const j = jobs.get(id);
          return j && (j.space_id ?? DEFAULT_SPACE_ID) === spaceId ? j : null;
        }),
        markIngestJobSucceeded: vi.fn(async (id: string, summary: string) => {
          const j = jobs.get(id);
          if (j) {
            j.status = "succeeded";
            j.result_summary = summary;
          }
        }),
        getDocument: vi.fn(async (id: string) => docs.get(id) ?? null),
        getDocumentByRelativePath: vi.fn(async (relPath: string) => {
          for (const d of docs.values()) {
            if (d.relative_path === relPath && (d.space_id ?? DEFAULT_SPACE_ID) === spaceId) return d;
          }
          return null;
        }),
        listDocumentsFiltered: vi.fn(async () => [...docs.values()]),
        applyChangeSet: vi.fn(async (_cs: ChangeSet, writes: PageWrite[]) => {
          for (const w of writes) {
            if (w.document) {
              const id = w.document.id || `doc-${++seq}`;
              const saved: Document = {
                ...w.document,
                id,
                space_id: spaceId,
                version: (w.document.version || 0) + 1,
              };
              w.document.id = id;
              w.document.version = saved.version;
              docs.set(id, saved);
            }
          }
        }),
      }) as unknown as Store;

    const rootDb = {
      ...makeScoped("default"),
      spaceId: undefined,
      forSpace: vi.fn((sid: string) => makeScoped(sid)),
      listSpaces: vi.fn(async () => [...spaces.values()]),
      getSpace: vi.fn(async (id: string) => spaces.get(id) ?? null),
      hasUsers: vi.fn(async () => false),
      createApiKey: vi.fn(async (input: Parameters<Store["createApiKey"]>[0]) => {
        const rec = {
          id: input.id,
          name: input.name,
          prefix: input.prefix,
          key_hash: input.key_hash,
          default_space_id: input.default_space_id ?? "default",
          scopes: input.scopes ?? { spaces: { default: "rw" } },
          legacy_wildcard: Boolean(input.legacy_wildcard),
          created_at: "2026-12-30T00:00:00Z",
          last_used_at: null,
        };
        keys.set(rec.id, rec);
        return rec;
      }),
      countApiKeys: vi.fn(async () => keys.size),
      findApiKeyByHash: vi.fn(async (hash: string) => {
        for (const rec of keys.values()) if (rec.key_hash === hash) return rec;
        return null;
      }),
      touchApiKey: vi.fn(async () => undefined),
    } as unknown as Store;

    const app = createApp({
      db: rootDb,
      token: "admin-p1-2",
      workspace,
      webRoot: "/tmp/no-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    return { app, docs, jobs };
  }

  it("parses frontmatter experience fields, fills missing fields from hints without fabricating validated, and rejects conflicts with 400", async () => {
    const { app, docs } = makeDirectAndBatchEnv();
    const headers = { Authorization: "Bearer admin-p1-2", "Content-Type": "application/json" };

    // 1. Direct from frontmatter
    const fmRes = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers,
      body: JSON.stringify({
        content: [
          "---",
          "title: Pool Timeout",
          "type: experience",
          "kind: pitfall",
          "status: validated",
          "last_verified: 2026-12-28",
          "symptoms: [connection timeout, pool exhausted]",
          "---",
          "",
          "# Pool Timeout",
        ].join("\n"),
        filename: "pool-timeout.md",
        mode: "direct",
        target_path: "wiki/engineering/db/pool-timeout.md",
      }),
    });
    expect(fmRes.status).toBe(201);
    const fmBody = (await fmRes.json()) as {
      document: { id: string; experience_kind: string; page_status: string; symptoms: string[]; last_verified: string };
    };
    expect(fmBody.document.experience_kind).toBe("pitfall");
    expect(fmBody.document.page_status).toBe("validated");
    expect(fmBody.document.symptoms).toEqual(["connection timeout", "pool exhausted"]);
    expect(fmBody.document.last_verified).toBe("2026-12-28");
    const savedFmDoc = docs.get(fmBody.document.id)!;
    expect(savedFmDoc.experience_kind).toBe("pitfall");
    expect(savedFmDoc.page_status).toBe("validated");
    expect(savedFmDoc.symptoms).toEqual(["connection timeout", "pool exhausted"]);
    expect(savedFmDoc.last_verified).toBe("2026-12-28");

    // 2. Fill missing fields from hints without fabricating validated (defaults to draft)
    const hintsRes = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers,
      body: JSON.stringify({
        content: "# Cache Stampede\nNotes on stampede mitigation.",
        title: "Cache Stampede",
        filename: "cache-stampede.md",
        mode: "direct",
        target_path: "wiki/engineering/db/cache-stampede.md",
        hints: {
          page_type: "experience",
          experience_kind: "pattern",
          symptoms: ["cpu spike", "cache miss burst"],
        },
      }),
    });
    expect(hintsRes.status).toBe(201);
    const hintsBody = (await hintsRes.json()) as {
      document: { id: string; experience_kind: string; page_status: string; symptoms: string[] };
    };
    expect(hintsBody.document.experience_kind).toBe("pattern");
    expect(hintsBody.document.page_status).toBe("draft");
    expect(hintsBody.document.symptoms).toEqual(["cpu spike", "cache miss burst"]);

    // 3. Explicit conflict between frontmatter and hints -> 400
    const conflictKindRes = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers,
      body: JSON.stringify({
        content: "---\ntitle: Conflict\ntype: experience\nkind: pitfall\n---\n\n# Conflict",
        filename: "conflict-kind.md",
        mode: "direct",
        target_path: "wiki/engineering/db/conflict-kind.md",
        hints: { experience_kind: "pattern" },
      }),
    });
    expect(conflictKindRes.status).toBe(400);
    expect(((await conflictKindRes.json()) as { code: string }).code).toBe("FRONTMATTER_HINTS_CONFLICT");

    const conflictSymptomsRes = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers,
      body: JSON.stringify({
        content: "---\ntitle: Conflict2\ntype: experience\nsymptoms: [oom]\n---\n\n# Conflict2",
        filename: "conflict-sym.md",
        mode: "direct",
        target_path: "wiki/engineering/db/conflict-sym.md",
        hints: { symptoms: ["timeout"] },
      }),
    });
    expect(conflictSymptomsRes.status).toBe(400);
    expect(((await conflictSymptomsRes.json()) as { code: string }).code).toBe("FRONTMATTER_HINTS_CONFLICT");
  });

  it("preserves original input index and space_id across text/batch and batch-get with per-space RBAC", async () => {
    const { app } = makeDirectAndBatchEnv();
    const keyRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: { Authorization: "Bearer admin-p1-2", "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "batch-key",
        default_space_id: "default",
        scopes: { spaces: { default: "rw", work: "rw", readonly: "r" }, allow_promote: false },
      }),
    });
    const scopedKey = ((await keyRes.json()) as { key: string }).key;
    const headers = { Authorization: `Bearer ${scopedKey}`, "Content-Type": "application/json" };

    const batchRes = await app.request("/api/v1/ingest/jobs/text/batch", {
      method: "POST",
      headers,
      body: JSON.stringify({
        items: [
          { space_id: "readonly", filename: "denied-0.md", content: "# Denied" },
          { space_id: "work", filename: "ok-1.md", content: "# Work Item" },
          { space_id: "default", filename: "empty-2.md", content: "" },
          { space_id: "default", filename: "ok-3.md", content: "# Default Item" },
        ],
      }),
    });
    expect(batchRes.status).toBe(201);
    const batchBody = (await batchRes.json()) as {
      accepted: Array<{ index: number; space_id: string; job_id: string }>;
      rejected: Array<{ index: number; space_id: string; error_code: string }>;
    };
    expect(batchBody.accepted.map((a) => [a.index, a.space_id])).toEqual([
      [1, "work"],
      [3, "default"],
    ]);
    expect(batchBody.rejected.map((r) => [r.index, r.space_id, r.error_code])).toEqual([
      [0, "readonly", "forbidden"],
      [2, "default", "invalid_request"],
    ]);

    const workJobId = batchBody.accepted[0]!.job_id;
    const defaultJobId = batchBody.accepted[1]!.job_id;

    // Issue a key that can only read `default` (not `work`)
    const roRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: { Authorization: "Bearer admin-p1-2", "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "ro-batch-key",
        default_space_id: "default",
        scopes: { spaces: { default: "r" }, allow_promote: false },
      }),
    });
    const roKey = ((await roRes.json()) as { key: string }).key;

    const getRes = await app.request("/api/v1/ingest/jobs/batch-get", {
      method: "POST",
      headers: { Authorization: `Bearer ${roKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [
          { space_id: "work", id: workJobId },
          { space_id: "default", id: "nonexistent-id" },
          { space_id: "default", id: defaultJobId },
          { space_id: "default", id: "" },
        ],
      }),
    });
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      jobs: Array<{ index: number; space_id: string; id: string }>;
      not_found: Array<{ index: number; space_id: string; id: string; reason: string }>;
    };
    expect(getBody.jobs.map((j) => [j.index, j.space_id, j.id])).toEqual([[2, "default", defaultJobId]]);
    expect(getBody.not_found).toEqual([
      { index: 0, space_id: "work", id: workJobId, reason: "forbidden" },
      { index: 1, space_id: "default", id: "nonexistent-id", reason: "not_found" },
      { index: 3, space_id: "default", id: "", reason: "invalid_id" },
    ]);
  });
});
