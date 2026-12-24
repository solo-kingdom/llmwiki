import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PageLockManager } from "../ingest/lock.js";
import { JobProcessor } from "../ingest/processor.js";
import { loadWorkspaceRules } from "../ingest/prompts.js";
import { ChatWikiExecutor } from "../ingest/tools.js";
import { notifyHelaEvent, resetHelaNotifyDedupeForTests } from "../notify/hela.js";
import { createApp } from "../server/app.js";
import type { MultiSpaceReadStore, SpaceUpdatePatch, Store } from "../store/interfaces.js";
import {
  CONFIG_HELA_NOTIFY_API_KEY,
  CONFIG_HELA_NOTIFY_BASE_URL,
  CONFIG_HELA_NOTIFY_ENABLED,
  DEFAULT_SPACE_ID,
  type ActivityLog,
  type ApiKeyRecord,
  type ApiKeyScopes,
  type ChangeSet,
  type Document,
  type IngestJob,
  type PageWrite,
  type SearchChunk,
  type Space,
  type SpaceMount,
} from "../store/types.js";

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

function makeMultiSpaceTestStore() {
  const spaces = new Map<string, Space>([
    [DEFAULT_SPACE_ID, makeSpace({ id: DEFAULT_SPACE_ID, name: "Default", kind: "private" })],
  ]);
  const mounts = new Map<string, SpaceMount[]>();
  const keys = new Map<string, StoredKey>();
  const docs = new Map<string, Document>();
  const logs: ActivityLog[] = [];
  const changeSets: ChangeSet[] = [];
  const refEntries = new Map<string, unknown[]>();
  const config = new Map<string, string>();
  let logSeq = 1;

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
      if (!spaceIds.includes(sid)) continue;
      if (d.deleted_at) continue;
      if (
        !q ||
        d.title.toLowerCase().includes(q) ||
        d.content.toLowerCase().includes(q) ||
        d.relative_path.toLowerCase().includes(q)
      ) {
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
      updateSpace: vi.fn(async (id: string, patch: SpaceUpdatePatch) => {
        const existing = spaces.get(id);
        if (!existing) return null;
        const updated: Space = { ...existing, ...patch, updated_at: "2026-12-01T01:00:00.000Z" };
        spaces.set(id, updated);
        return updated;
      }),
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
      listArchiveFiles: vi.fn(async () => []),
      listChangeSets: vi.fn(async () => ({
        changes: changeSets.filter((cs) => cs.space_id === spaceId),
        total: changeSets.filter((cs) => cs.space_id === spaceId).length,
        limit: 20,
        offset: 0,
        has_more: false,
        counts: { ingest: 0, review_apply: 0, rollback: 0, manual: 0, delete: 0, import: 0, promote: 0 },
      })),
      listIngestJobs: vi.fn(async () => ({
        jobs: [],
        total: 0,
        counts: { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
      })),
      listIngestReviews: vi.fn(async () => []),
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
      createActivityLog: vi.fn(async (log: Omit<ActivityLog, "id" | "created_at">) => {
        logs.push({
          ...log,
          id: logSeq++,
          space_id: spaceId,
          created_at: "2026-12-01T00:00:00.000Z",
        });
      }),
      listActivityLogs: vi.fn(async () => logs.filter((l) => l.space_id === spaceId)),
      countActivityLogs: vi.fn(async () => logs.filter((l) => l.space_id === spaceId).length),
      deleteAllActivityLogs: vi.fn(async () => 0),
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
        kind: input.kind ?? "private",
        purpose: input.purpose ?? "",
        rules: input.rules ?? "",
        redaction_terms: input.redaction_terms ?? [],
        notify_policy: input.notify_policy ?? "full",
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

  return { store: rootStore, spaces, mounts, docs, logs, changeSets, refEntries, config };
}

function makeApp(store: Store) {
  return createApp({
    db: store,
    token: "admin-secret-token-123",
    workspace: "",
    webRoot: "/tmp/nonexistent-web",
    skillsRoot: path.resolve(process.cwd(), "skills"),
    lockMgr: new PageLockManager(),
  });
}

describe("S3 Multi-Space Routing, Federated Search, Chat QA, JobProcessor, Hela & Promote", () => {
  it("isolates documents, workspace rules, dashboard, and logs across personal vs work", async () => {
    const { store, docs } = makeMultiSpaceTestStore();
    const app = makeApp(store);
    const adminHeader = { Authorization: "Bearer admin-secret-token-123" };

    await store.createSpace!({
      id: "personal",
      name: "Personal",
      kind: "private",
      purpose: "Personal notes",
      rules: "Personal rules",
    });
    await store.createSpace!({
      id: "work",
      name: "Work",
      kind: "private",
      purpose: "Work engineering",
      rules: "Work rules",
    });

    docs.set("doc-personal", makeDoc({ id: "doc-personal", space_id: "personal", title: "Personal Budget" }));
    docs.set("doc-work", makeDoc({ id: "doc-work", space_id: "work", title: "Work Runbook" }));

    // Documents list & cross-space UUID blind-guess protection (returns 404)
    const workDocs = (await (
      await app.request("/api/v1/documents?space=work", { headers: adminHeader })
    ).json()) as Array<{ id: string }>;
    expect(workDocs.map((d) => d.id)).toEqual(["doc-work"]);
    expect((await app.request("/api/v1/documents/doc-personal?space=work", { headers: adminHeader })).status).toBe(404);

    // Workspace rule-files are isolated per space
    const workRules = (await (
      await app.request("/api/v1/workspace/rule-files?space=work", { headers: adminHeader })
    ).json()) as { space_id: string; purpose: string; rules: string };
    expect(workRules.space_id).toBe("work");
    expect(workRules.purpose).toBe("Work engineering");

    const personalRules = (await (
      await app.request("/api/v1/workspace/rule-files?space=personal", { headers: adminHeader })
    ).json()) as { space_id: string; purpose: string };
    expect(personalRules.space_id).toBe("personal");
    expect(personalRules.purpose).toBe("Personal notes");

    // Dashboard & logs are space-isolated
    await store.forSpace!("personal").createActivityLog({
      level: "info",
      category: "system",
      action: "personal_evt",
      message: "personal only",
      resource_type: "doc",
      resource_id: "doc-personal",
      status: "ok",
      details: "{}",
      source: "api",
    });
    const workLogs = (await (
      await app.request("/api/v1/logs?space=work", { headers: adminHeader })
    ).json()) as { logs: ActivityLog[] };
    expect(workLogs.logs).toEqual([]);

    const workDash = (await (
      await app.request("/api/v1/dashboard?space=work", { headers: adminHeader })
    ).json()) as { summary: { wiki_active: number } };
    expect(workDash.summary.wiki_active).toBe(1);
  });

  it("performs permission-scoped federated search with space_id/space_name labels", async () => {
    const { store, docs } = makeMultiSpaceTestStore();
    const app = makeApp(store);
    const adminHeader = { Authorization: "Bearer admin-secret-token-123" };

    await store.createSpace!({ id: "personal", name: "Personal", kind: "private" });
    await store.createSpace!({ id: "work", name: "Work", kind: "private" });
    await store.createSpace!({ id: "common", name: "Common", kind: "shared" });
    await store.setSpaceMounts!("work", ["common"]);

    docs.set("d-p", makeDoc({ id: "d-p", space_id: "personal", title: "Docker Home Setup" }));
    docs.set("d-w", makeDoc({ id: "d-w", space_id: "work", title: "Docker Service Deploy" }));
    docs.set("d-c", makeDoc({ id: "d-c", space_id: "common", title: "Docker Networking Guide" }));

    const keyRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "work-key",
        default_space_id: "work",
        scopes: { spaces: { work: "rw", common: "rw" }, allow_promote: true },
      }),
    });
    const workKey = (await keyRes.json()) as { key: string };
    const workHeader = { Authorization: `Bearer ${workKey.key}` };

    // Default include_mounts=true hits work + common, never personal
    const fedRes = await app.request("/api/v1/search?q=Docker&mode=keyword", { headers: workHeader });
    expect(fedRes.status).toBe(200);
    const fedJson = (await fedRes.json()) as {
      searched_spaces: string[];
      results: Array<{ document_id: string; space_id: string; space_name: string }>;
    };
    expect(fedJson.searched_spaces).toEqual(["work", "common"]);
    expect(fedJson.results.map((r) => r.document_id).sort()).toEqual(["d-c", "d-w"]);
    expect(fedJson.results.find((r) => r.document_id === "d-w")?.space_name).toBe("Work");
    expect(fedJson.results.find((r) => r.document_id === "d-c")?.space_name).toBe("Common");

    // include_mounts=false searches only current space
    const localRes = await app.request("/api/v1/search?q=Docker&mode=keyword&include_mounts=false", {
      headers: workHeader,
    });
    const localJson = (await localRes.json()) as { results: Array<{ document_id: string }> };
    expect(localJson.results.map((r) => r.document_id)).toEqual(["d-w"]);

    // Explicit unauthorized spaces=work,personal returns 403
    expect(
      (await app.request("/api/v1/search?q=Docker&spaces=work,personal", { headers: workHeader })).status,
    ).toBe(403);
  });

  it("allows Chat qa mode to read mounted shared spaces while locking chat/organize to session space", async () => {
    const { store, docs } = makeMultiSpaceTestStore();
    await store.createSpace!({ id: "personal", name: "Personal", kind: "private" });
    await store.createSpace!({ id: "work", name: "Work", kind: "private" });
    await store.createSpace!({ id: "common", name: "Common", kind: "shared" });

    docs.set("d-p", makeDoc({ id: "d-p", space_id: "personal", title: "Personal Secret", relative_path: "wiki/p.md" }));
    docs.set("d-w", makeDoc({ id: "d-w", space_id: "work", title: "Work Note", relative_path: "wiki/w.md" }));
    docs.set("d-c", makeDoc({ id: "d-c", space_id: "common", title: "Common Pattern", relative_path: "wiki/c.md" }));

    const workDb = store.forSpace!("work");

    const qaExec = new ChatWikiExecutor("", workDb, "sess-1", null, "qa", null, ["common"], store);
    const qaSearch = await qaExec.execute("search", JSON.stringify({ mode: "search", query: "Pattern", search_mode: "keyword" }));
    expect(qaSearch).toContain("Common Pattern");
    expect(qaSearch).toContain("[space:common]");
    expect(qaSearch).not.toContain("Personal Secret");

    const qaReadCommon = await qaExec.execute("read", JSON.stringify({ path: "wiki/c.md" }));
    expect(qaReadCommon).toContain("Common Pattern");
    const qaReadPersonal = await qaExec.execute("read", JSON.stringify({ path: "wiki/p.md" }));
    expect(qaReadPersonal).toContain("Document not found");

    const chatExec = new ChatWikiExecutor("", workDb, "sess-2", null, "chat", null, ["common"], store);
    const chatSearch = await chatExec.execute("search", JSON.stringify({ mode: "search", query: "Pattern", search_mode: "keyword" }));
    expect(chatSearch).toContain("No results found");
  });

  it("isolates JobProcessor execution and rules by job.space_id", async () => {
    const { store } = makeMultiSpaceTestStore();
    await store.createSpace!({
      id: "personal",
      name: "Personal",
      kind: "private",
      purpose: "Personal Purpose",
      rules: "Personal Rules",
    });
    await store.createSpace!({
      id: "work",
      name: "Work",
      kind: "private",
      purpose: "Work Purpose",
      rules: "Work Rules",
    });

    let seenSpaceId = "";
    let seenPurpose = "";
    const workJob: IngestJob = {
      id: "job-work-1",
      space_id: "work",
      parent_job_id: "",
      input_type: "text",
      source_path: "note.md",
      source_ref: "hello",
      status: "running",
      retries: 0,
      max_retries: 3,
      error: "",
      error_code: "",
      error_message: "",
      missing_dependency: "",
      remediation: "",
      result_summary: "",
      runnerId: undefined,
      archive_file_id: "af-work-1",
      created_at: "",
      updated_at: "",
    };

    const rootWithJob = {
      ...store,
      claimNextIngestJob: vi.fn(async () => workJob),
      forSpace: vi.fn((sid: string) => {
        const sdb = store.forSpace!(sid);
        return {
          ...sdb,
          createIngestJobEvent: vi.fn(),
          insertIngestJobEvent: vi.fn(async () => undefined),
          listIngestJobEvents: vi.fn(async () => []),
          touchIngestJobHeartbeat: vi.fn(async () => undefined),
          clearIngestJobLease: vi.fn(async () => undefined),
          getArchiveFile: vi.fn(async () => ({
            id: "af-work-1",
            space_id: sid,
            folder_path: "ingest",
            filename: "note.md",
            relative_path: "ingest/note.md",
            media_type: "text/markdown",
            kind: "markdown" as const,
            size: 5,
            sha256: "abc",
            storage_backend: "db" as const,
            storage_key: "",
            origin: "ingest_text" as const,
            source_ref: "hello",
            ingest_job_id: "job-work-1",
            created_at: "",
            updated_at: "",
          })),
          getArchiveFileInlineBytes: vi.fn(async () => new TextEncoder().encode("hello")),
          getConfig: vi.fn(async (k: string) => {
            if (k === "job_instance_id") return "inst-1";
            if (k === "job_model") return "gpt-4o-mini";
            return "";
          }),
          getProviderInstance: vi.fn(async () => ({
            id: "inst-1",
            name: "Mock",
            catalog_id: "openai",
            api_format: "openai",
            api_key: "sk-mock",
            base_url: "https://api.example.com/v1",
            models: ["gpt-4o-mini"],
            runnerId: undefined,
      archive_file_id: "af-work-1",
      created_at: "",
            updated_at: "",
          })),
          getProviderInfo: vi.fn(async () => ({
            id: "openai",
            name: "OpenAI",
            api_base: "https://api.example.com/v1",
            api_format: "openai",
            env_key: "OPENAI_API_KEY",
            doc_url: "",
            npm: "@ai-sdk/openai",
          })),
          updateIngestJobFailure: vi.fn(async () => undefined),
          getIngestJob: vi.fn(async () => workJob),
        } as unknown as Store;
      }),
    } as unknown as Store;

    const processor = new JobProcessor(rootWithJob, "", {
      createPipeline: (_lm, jobDb) => {
        seenSpaceId = jobDb?.spaceId ?? "";
        return {
          setJobRecorder: vi.fn(),
          setToolLoopConfig: vi.fn(),
          setIngestRunner: vi.fn(),
          setDocLanguage: vi.fn(),
          setWorkspaceRules: vi.fn((bundle: { purpose: string }) => {
            seenPurpose = bundle.purpose;
          }),
          setChangeSetMeta: vi.fn(),
          setMcpRouter: vi.fn(),
          currentRecorder: vi.fn(() => null),
          ingestNormalized: vi.fn(async () => {
            const rules = await loadWorkspaceRules(jobDb ?? null);
            seenPurpose = rules.purpose;
            throw new Error("stop-after-check");
          }),
        } as unknown as import("../ingest/pipeline.js").Pipeline;
      },
    });

    await processor.processNext();
    expect(seenSpaceId).toBe("work");
    expect(seenPurpose).toBe("Work Purpose");
  });

  it("enforces Hela space notify_policy (mute, redacted, full with redaction_terms)", async () => {
    resetHelaNotifyDedupeForTests();
    const { store, config } = makeMultiSpaceTestStore();
    config.set(CONFIG_HELA_NOTIFY_ENABLED, "true");
    config.set(CONFIG_HELA_NOTIFY_BASE_URL, "http://hela.example.com");
    config.set(CONFIG_HELA_NOTIFY_API_KEY, "hela_sk_test123");

    await store.createSpace!({ id: "mute-space", name: "Mute", kind: "private", notify_policy: "mute" });
    await store.createSpace!({ id: "redacted-space", name: "Redacted", kind: "private", notify_policy: "redacted" });
    await store.createSpace!({
      id: "full-space",
      name: "Full",
      kind: "private",
      notify_policy: "full",
      redaction_terms: ["ProjectXSecret"],
    });

    const sent: Array<{
      title: string;
      content: string;
      source?: string;
      level?: string;
      groupKey?: string;
      tags?: string[];
      meta?: Record<string, unknown>;
    }> = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as (typeof sent)[number];
      sent.push(body);
      return new Response(JSON.stringify({ id: "msg-1" }), { status: 201 });
    });

    const muteSent = await notifyHelaEvent(
      store,
      { type: "ingest_failed", spaceId: "mute-space", title: "Failed", content: "secret detail" },
      { fetchImpl: fetchMock as unknown as typeof fetch, retryDelayMs: 0 },
    );
    expect(muteSent).toBe(false);
    expect(sent).toHaveLength(0);

    await notifyHelaEvent(
      store,
      {
        type: "ingest_failed",
        spaceId: "redacted-space",
        title: "[llmwiki] 摄入失败：internal-secret-file.pdf",
        content: "详情：包含内部敏感信息",
      },
      { fetchImpl: fetchMock as unknown as typeof fetch, retryDelayMs: 0 },
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.title).toBe("redacted-space 空间：摄入任务失败");
    expect(sent[0]?.source).toBe("llmwiki");
    expect(sent[0]?.level).toBe("error");
    expect(sent[0]?.groupKey).toBe("llmwiki:redacted-space:ingest_failed");
    expect(sent[0]?.tags).toEqual(["llmwiki", "知识库", "redacted-space"]);
    expect(sent[0]?.content).not.toContain("内部敏感信息");
    expect(JSON.stringify(sent[0]?.meta)).not.toContain("internal-secret-file.pdf");
    expect(JSON.stringify(sent[0]?.meta)).not.toContain("内部敏感信息");

    await notifyHelaEvent(
      store,
      {
        type: "ingest_failed",
        spaceId: "full-space",
        title: "[llmwiki] 任务失败",
        content: "提及 ProjectXSecret 细节",
      },
      { fetchImpl: fetchMock as unknown as typeof fetch, retryDelayMs: 0 },
    );
    expect(sent).toHaveLength(2);
    expect(sent[1]?.title).toBe("full-space 空间：任务失败");
    expect(sent[1]?.source).toBe("llmwiki");
    expect(sent[1]?.level).toBe("error");
    expect(sent[1]?.groupKey).toBe("llmwiki:full-space:ingest_failed");
    expect(sent[1]?.content).toContain("<REDACTED>");
    expect(sent[1]?.content).not.toContain("ProjectXSecret");
    expect(JSON.stringify(sent[1]?.meta)).not.toContain("ProjectXSecret");
  });

  it("sanitizes secrets/internal hosts/custom terms in promote preview & enforces unlinked apply", async () => {
    const { store, docs, changeSets, refEntries } = makeMultiSpaceTestStore();
    const app = makeApp(store);
    const adminHeader = { Authorization: "Bearer admin-secret-token-123" };

    await store.createSpace!({
      id: "work",
      name: "Work",
      kind: "private",
      redaction_terms: ["InternalCodename"],
    });
    await store.createSpace!({ id: "common", name: "Common", kind: "shared" });

    docs.set(
      "work-doc-1",
      makeDoc({
        id: "work-doc-1",
        space_id: "work",
        title: "Docker Debug for InternalCodename",
        relative_path: "wiki/ops/private-runbook.md",
        content: [
          "---",
          "title: Docker Debug",
          "sources:",
          "  - archives/private/secret-log.txt",
          "---",
          "",
          "Connect to 10.20.30.40 or service.internal using llmwiki_sk_abcdef1234567890.",
          "InternalCodename cluster notes.",
        ].join("\n"),
      }),
    );

    const keyRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "promoter",
        default_space_id: "work",
        scopes: { spaces: { work: "r", common: "rw" }, allow_promote: true },
      }),
    });
    const promoter = (await keyRes.json()) as { key: string };
    const promoterHeader = { Authorization: `Bearer ${promoter.key}`, "Content-Type": "application/json" };

    // Preview detects and redacts secrets, internal IPs/hosts, custom terms, and strips sources
    const prevRes = await app.request("/api/v1/documents/work-doc-1/promote?space=work", {
      method: "POST",
      headers: promoterHeader,
      body: JSON.stringify({
        target_space_id: "common",
        target_path: "wiki/docker/debug-guide.md",
        mode: "preview",
      }),
    });
    expect(prevRes.status).toBe(200);
    const prevJson = (await prevRes.json()) as {
      sanitized_title: string;
      sanitized_content: string;
      findings: Array<{ type: string; match_masked: string }>;
      blocked_reasons: string[];
    };
    expect(prevJson.sanitized_title).not.toContain("InternalCodename");
    expect(prevJson.sanitized_content).not.toContain("llmwiki_sk_abcdef1234567890");
    expect(prevJson.sanitized_content).not.toContain("10.20.30.40");
    expect(prevJson.sanitized_content).not.toContain("service.internal");
    expect(prevJson.sanitized_content).not.toContain("InternalCodename");
    expect(prevJson.sanitized_content).not.toContain("archives/private/secret-log.txt");
    expect(prevJson.findings.some((f) => f.type === "api_key")).toBe(true);
    expect(prevJson.findings.some((f) => f.type === "internal_ip")).toBe(true);

    // Apply with unredacted secret in content_override is blocked (422)
    const blockedApply = await app.request("/api/v1/documents/work-doc-1/promote?space=work", {
      method: "POST",
      headers: promoterHeader,
      body: JSON.stringify({
        target_space_id: "common",
        target_path: "wiki/docker/debug-guide.md",
        mode: "apply",
        content_override: "Oops still has llmwiki_sk_abcdef1234567890",
      }),
    });
    expect(blockedApply.status).toBe(422);
    expect(await store.forSpace!("common").getDocumentByRelativePath("wiki/docker/debug-guide.md")).toBeNull();

    // Clean apply writes to common with NO reverse pointer to work-doc-1 or private path
    const applyRes = await app.request("/api/v1/documents/work-doc-1/promote?space=work", {
      method: "POST",
      headers: promoterHeader,
      body: JSON.stringify({
        target_space_id: "common",
        target_path: "wiki/docker/debug-guide.md",
        mode: "apply",
        title: prevJson.sanitized_title,
        content_override: prevJson.sanitized_content,
      }),
    });
    expect(applyRes.status).toBe(201);
    const applyJson = (await applyRes.json()) as { document: { id: string; space_id: string } };
    const promotedDoc = await store.forSpace!("common").getDocument(applyJson.document.id);
    expect(promotedDoc).not.toBeNull();
    expect(promotedDoc?.id).not.toBe("work-doc-1");
    expect(promotedDoc?.content).not.toContain("work-doc-1");
    expect(promotedDoc?.content).not.toContain("private-runbook.md");
    expect(refEntries.get(applyJson.document.id) ?? []).toEqual([]);
    const promoteCs = changeSets.find((cs) => cs.kind === "promote" && cs.space_id === "common");
    expect(promoteCs).toBeTruthy();
    expect(promoteCs?.summary).not.toContain("work-doc-1");
    expect(promoteCs?.summary).not.toContain("private-runbook.md");
  });
});
