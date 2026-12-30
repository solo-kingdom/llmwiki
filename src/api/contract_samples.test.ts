import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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

interface ContractFixturesFile {
  schema_version: number;
  fixtures: Record<
    string,
    {
      http_status: number;
      required_keys: string[];
      accepted_item_keys?: string[];
      rejected_item_keys?: string[];
      statuses?: string[];
    }
  >;
}

const FIXTURES_PATH = path.resolve(process.cwd(), "src/api/__fixtures__/contract_samples.json");
const RAW_FIXTURES_TEXT = readFileSync(FIXTURES_PATH, "utf8");
const CONTRACT = JSON.parse(RAW_FIXTURES_TEXT) as ContractFixturesFile;

function expectRequiredKeys(actual: Record<string, unknown>, keys: string[], label: string): void {
  for (const key of keys) {
    expect(Object.prototype.hasOwnProperty.call(actual, key), `${label}: missing key "${key}"`).toBe(true);
  }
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
    created_at: "2026-12-30T00:00:00Z",
    updated_at: "2026-12-30T00:00:00Z",
  };
}

function makeContractApp(opts: {
  activeJob?: IngestJob | null;
  waitJobFactory?: (id: string, call: number) => IngestJob;
  wikiHits?: SearchChunk[];
  archiveHits?: ArchiveSearchHit[];
  mirrorHits?: MirrorSearchHit[];
} = {}) {
  const workspace = mkdtempSync(path.join(os.tmpdir(), "llmwiki-contract-"));
  tempDirs.push(workspace);
  const spaces = new Map<string, Space>([
    [DEFAULT_SPACE_ID, makeSpace(DEFAULT_SPACE_ID, "Default")],
    ["space-demo", makeSpace("space-demo", "Demo Space")],
    ["space-readonly", makeSpace("space-readonly", "ReadOnly Space")],
    ["space-secret", makeSpace("space-secret", "Private Space")],
  ]);
  const keys = new Map<string, ApiKeyRecord & { key_hash: string }>();
  const docContent = "---\ntitle: Contract Doc\ntype: concept\ndate: 2026-12-30\n---\n\n# Contract Doc\nLine 1\n";
  const docs = new Map<string, Document>([
    [
      "doc-demo-1",
      {
        id: "doc-demo-1",
        space_id: "space-demo",
        user_id: "default",
        filename: "contract-doc.md",
        title: "Contract Doc",
        path: "/wiki/engineering/caching/",
        relative_path: "wiki/engineering/caching/contract-doc.md",
        source_kind: "wiki",
        file_type: "md",
        file_size: docContent.length,
        document_number: 1,
        status: "ready",
        page_count: 1,
        content: docContent,
        tags: ["cache"],
        date: "2026-12-30",
        metadata: "{}",
        error_message: "",
        version: 4,
        parser: "",
        content_hash: createHash("sha256").update(docContent, "utf8").digest("hex"),
        stale_since: "",
        highlights: "[]",
        created_at: "2026-12-30T00:00:00Z",
        updated_at: "2026-12-30T00:00:00Z",
        page_type: "concept",
      },
    ],
  ]);
  const jobs = new Map<string, IngestJob>();
  let seq = 10;
  let getJobCalls = 0;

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
      findActiveIngestJobBySource: vi.fn(async () => opts.activeJob ?? null),
      createIngestJob: vi.fn(async (job: IngestJob) => {
        job.id = `job-${++seq}`;
        job.space_id = spaceId;
        jobs.set(job.id, { ...job });
      }),
      getIngestJob: vi.fn(async (id: string) => {
        getJobCalls += 1;
        if (opts.waitJobFactory) return opts.waitJobFactory(id, getJobCalls);
        return jobs.get(id) ?? null;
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
      searchChunks: vi.fn(async () => opts.wikiHits ?? []),
      searchArchiveFiles: vi.fn(async () => opts.archiveHits ?? []),
      searchMirrorItems: vi.fn(async () => opts.mirrorHits ?? []),
    }) as unknown as Store;

  const rootStore = {
    ...makeScoped(DEFAULT_SPACE_ID),
    spaceId: undefined,
    forSpace: vi.fn((sid: string) => makeScoped(sid)),
    forSpaces: vi.fn(() => ({
      spaceIds: ["space-demo"],
      searchChunks: vi.fn(async () => opts.wikiHits ?? []),
      searchVector: vi.fn(async () => []),
      searchArchiveFiles: vi.fn(async () => opts.archiveHits ?? []),
      searchMirrorItems: vi.fn(async () => opts.mirrorHits ?? []),
      searchMirrorVector: vi.fn(async () => []),
    })),
    listSpaces: vi.fn(async () => [...spaces.values()]),
    getSpace: vi.fn(async (id: string) => spaces.get(id) ?? null),
    listMountedSpaces: vi.fn(async () => []),
    listSpaceMounts: vi.fn(async () => []),
    hasUsers: vi.fn(async () => false),
    createApiKey: vi.fn(async (input: Parameters<Store["createApiKey"]>[0]) => {
      const rec = {
        id: input.id,
        name: input.name,
        prefix: input.prefix,
        key_hash: input.key_hash,
        default_space_id: input.default_space_id ?? "space-demo",
        scopes: input.scopes ?? { spaces: { "space-demo": "rw" } },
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
    db: rootStore,
    token: "admin-token-contract-test",
    workspace,
    webRoot: "/tmp/no-web",
    skillsRoot: path.resolve(process.cwd(), "skills"),
  });

  return { app, rootStore };
}

async function issueScopedKey(
  app: ReturnType<typeof createApp>,
  scopes: Record<string, "r" | "rw" | "admin">,
): Promise<string> {
  const res = await app.request("/api/v1/api-keys", {
    method: "POST",
    headers: { Authorization: "Bearer admin-token-contract-test", "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "contract-key",
      default_space_id: "space-demo",
      scopes: { spaces: scopes, allow_promote: false },
    }),
  });
  const body = (await res.json()) as { key: string };
  return body.key;
}

describe("Shared HTTP contract fixtures verification", () => {
  it("contains only sanitized, public-safe sample data", () => {
    expect(RAW_FIXTURES_TEXT).not.toMatch(/\.lan\b|192\.168\.|10\.\d+\.\d+\.\d+|sk-[A-Za-z0-9]{16,}/);
    expect(Object.keys(CONTRACT.fixtures)).toEqual(
      expect.arrayContaining([
        "ingest_200_deduplicated",
        "ingest_201_running_timed_out",
        "ingest_201_failed",
        "ingest_201_direct_succeeded",
        "ingest_terminal_states",
        "ingest_batch_partial_failure",
        "patch_409_version_conflict",
        "patch_400_validation_error",
        "search_mirror_only",
        "search_cross_domain_pagination",
        "space_permission_denied_403",
      ]),
    );
  });

  it("matches ingest_200_deduplicated, ingest_201_running_timed_out, ingest_201_failed, ingest_201_direct_succeeded, and ingest_terminal_states", async () => {
    const authHeaders = {
      Authorization: "Bearer admin-token-contract-test",
      "Content-Type": "application/json",
      "X-LLMWiki-Space": "space-demo",
    };

    // 1. ingest_200_deduplicated
    {
      const { app } = makeContractApp({
        activeJob: {
          id: "job-demo-active",
          space_id: "space-demo",
          parent_job_id: "",
          input_type: "text",
          source_path: "inbox/sample-note.md",
          source_ref: "api",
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
          created_at: "",
          updated_at: "",
        },
      });
      const res = await app.request("/api/v1/ingest/jobs/text", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ content: "# Sample\nBody", filename: "sample-note.md" }),
      });
      const spec = CONTRACT.fixtures.ingest_200_deduplicated!;
      expect(res.status).toBe(spec.http_status);
      const body = (await res.json()) as Record<string, unknown>;
      expectRequiredKeys(body, spec.required_keys, "ingest_200_deduplicated");
      expect(body.deduplicated).toBe(true);
      expect(body.timed_out).toBe(false);
    }

    // 2. ingest_201_running_timed_out
    {
      const { app } = makeContractApp({
        waitJobFactory: (id) => ({
          id,
          space_id: "space-demo",
          parent_job_id: "",
          input_type: "text",
          source_path: "inbox/slow.md",
          source_ref: "api",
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
          created_at: "",
          updated_at: "",
        }),
      });
      const res = await app.request("/api/v1/ingest/jobs/text?wait=60ms", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ content: "# Slow\nBody", filename: "slow.md" }),
      });
      const spec = CONTRACT.fixtures.ingest_201_running_timed_out!;
      expect(res.status).toBe(spec.http_status);
      const body = (await res.json()) as Record<string, unknown>;
      expectRequiredKeys(body, spec.required_keys, "ingest_201_running_timed_out");
      expect(body.timed_out).toBe(true);
      expect(body.status).toBe("running");
    }

    // 3. ingest_201_failed
    {
      const { app } = makeContractApp({
        waitJobFactory: (id) => ({
          id,
          space_id: "space-demo",
          parent_job_id: "",
          input_type: "text",
          source_path: "inbox/fail.md",
          source_ref: "api",
          status: "failed",
          execution_mode: "async",
          retries: 1,
          max_retries: 3,
          error: "timeout",
          error_code: "llm_timeout",
          error_message: "timeout",
          missing_dependency: "",
          remediation: "retry with smaller input",
          result_summary: "",
          created_at: "",
          updated_at: "",
        }),
      });
      const res = await app.request("/api/v1/ingest/jobs/text?wait=500ms", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ content: "# Fail\nBody", filename: "fail.md" }),
      });
      const spec = CONTRACT.fixtures.ingest_201_failed!;
      expect(res.status).toBe(spec.http_status);
      const body = (await res.json()) as Record<string, unknown>;
      expectRequiredKeys(body, spec.required_keys, "ingest_201_failed");
      expect(body.status).toBe("failed");
      expect(body.timed_out).toBe(false);
      expect(body.error_code).toBe("llm_timeout");
      expect(body.remediation).toBe("retry with smaller input");
    }

    // 4. ingest_201_direct_succeeded
    {
      const { app } = makeContractApp();
      const res = await app.request("/api/v1/ingest/jobs/text", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          content: [
            "---",
            "title: Cache Pitfall",
            "type: experience",
            "kind: pitfall",
            "last_verified: 2026-12-30",
            "symptoms: [stale read, timeout]",
            "---",
            "",
            "# Cache Pitfall",
          ].join("\n"),
          filename: "cache-pitfall.md",
          mode: "direct",
          target_path: "wiki/engineering/caching/cache-pitfall.md",
        }),
      });
      const spec = CONTRACT.fixtures.ingest_201_direct_succeeded!;
      expect(res.status).toBe(spec.http_status);
      const body = (await res.json()) as Record<string, unknown>;
      expectRequiredKeys(body, spec.required_keys, "ingest_201_direct_succeeded");
      expect(body.status).toBe("succeeded");
      expect(body.mode).toBe("direct");
      expect(body.document).toEqual(
        expect.objectContaining({
          relative_path: "wiki/engineering/caching/cache-pitfall.md",
          page_type: "experience",
          experience_kind: "pitfall",
          page_status: "draft",
          symptoms: ["stale read", "timeout"],
          last_verified: "2026-12-30",
        }),
      );
    }

    // 5. ingest_terminal_states (cancelled, dismissed, superseded)
    const termSpec = CONTRACT.fixtures.ingest_terminal_states!;
    for (const status of termSpec.statuses ?? []) {
      const { app } = makeContractApp({
        waitJobFactory: (id) => ({
          id,
          space_id: "space-demo",
          parent_job_id: "",
          input_type: "text",
          source_path: "inbox/term.md",
          source_ref: "api",
          status,
          execution_mode: "async",
          retries: 0,
          max_retries: 3,
          error: "",
          error_code: "",
          error_message: "",
          missing_dependency: "",
          remediation: "",
          result_summary: status,
          created_at: "",
          updated_at: "",
        }),
      });
      const res = await app.request("/api/v1/ingest/jobs/text?wait=500ms", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ content: "# Terminal\nBody", filename: "term.md" }),
      });
      expect(res.status).toBe(termSpec.http_status);
      const body = (await res.json()) as Record<string, unknown>;
      expectRequiredKeys(body, termSpec.required_keys, `ingest_terminal_states:${status}`);
      expect(body.status).toBe(status);
      expect(body.timed_out).toBe(false);
    }
  });

  it("matches ingest_batch_partial_failure, patch_409_version_conflict, patch_400_validation_error, search_mirror_only, search_cross_domain_pagination, and space_permission_denied_403", async () => {
    const wikiHits: SearchChunk[] = Array.from({ length: 7 }, (_, i) => ({
      document_id: `w-${i}`,
      space_id: "space-demo",
      content: `cache wiki ${i}`,
      page: 1,
      header_breadcrumb: "",
      chunk_index: 0,
      filename: `w-${i}.md`,
      title: `Wiki ${i}`,
      path: "/wiki/engineering/caching/",
      relative_path: `wiki/engineering/caching/w-${i}.md`,
      file_type: "md",
      score: 10 - i,
    }));
    const archiveHits: ArchiveSearchHit[] = Array.from({ length: 7 }, (_, i) => ({
      space_id: "space-demo",
      match_type: "content",
      snippet: `archive cache ${i}`,
      score: 10 - i,
      file: {
        id: `a-${i}`,
        space_id: "space-demo",
        folder_path: "inbox",
        filename: `a-${i}.md`,
        relative_path: `inbox/a-${i}.md`,
        media_type: "text/markdown",
        kind: "markdown",
        size: 100,
        sha256: `sha-${i}`,
        storage_backend: "db",
        storage_key: "",
        origin: "upload",
        source_ref: "",
        ingest_job_id: "",
        created_at: "",
        updated_at: "",
      },
    }));
    const mirrorHits: MirrorSearchHit[] = Array.from({ length: 11 }, (_, i) => ({
      item_id: `m-${i}`,
      space_id: "space-demo",
      category: "canvas",
      folder_path: "",
      slug: `order-flow-${i}`,
      title: `Order Flow ${i}`,
      subtitle: "",
      plain: `cache flow ${i}`,
      status: "verified",
      tags: [],
      snippet: `cache flow ${i}`,
      score: 11 - i,
      updated_at: "2026-12-30T00:00:00Z",
    }));

    const { app } = makeContractApp({ wikiHits, archiveHits, mirrorHits });
    const scopedKey = await issueScopedKey(app, { "space-demo": "rw", "space-readonly": "r" });
    const scopedHeaders = {
      Authorization: `Bearer ${scopedKey}`,
      "Content-Type": "application/json",
      "X-LLMWiki-Space": "space-demo",
    };

    // 6. ingest_batch_partial_failure
    {
      const res = await app.request("/api/v1/ingest/jobs/text/batch", {
        method: "POST",
        headers: scopedHeaders,
        body: JSON.stringify({
          items: [
            { space_id: "space-demo", filename: "ok-item.md", content: "# OK" },
            { space_id: "space-readonly", filename: "denied-item.md", content: "# Denied" },
          ],
        }),
      });
      const spec = CONTRACT.fixtures.ingest_batch_partial_failure!;
      expect(res.status).toBe(spec.http_status);
      const body = (await res.json()) as {
        accepted: Array<Record<string, unknown>>;
        rejected: Array<Record<string, unknown>>;
      };
      expectRequiredKeys(body as unknown as Record<string, unknown>, spec.required_keys, "ingest_batch_partial_failure");
      expectRequiredKeys(body.accepted[0]!, spec.accepted_item_keys!, "accepted[0]");
      expectRequiredKeys(body.rejected[0]!, spec.rejected_item_keys!, "rejected[0]");
      expect(body.accepted[0]?.index).toBe(0);
      expect(body.rejected[0]?.index).toBe(1);
    }

    // 7. patch_409_version_conflict
    {
      const res = await app.request("/api/v1/documents/doc-demo-1/content", {
        method: "PATCH",
        headers: scopedHeaders,
        body: JSON.stringify({ edits: [{ op: "append", text: "x" }], expected_version: 3 }),
      });
      const spec = CONTRACT.fixtures.patch_409_version_conflict!;
      expect(res.status).toBe(spec.http_status);
      const body = (await res.json()) as Record<string, unknown>;
      expectRequiredKeys(body, spec.required_keys, "patch_409_version_conflict");
      expect(body.code).toBe("VERSION_CONFLICT");
      expect(body.current_version).toBe(4);
      expect(body.expected_version).toBe(3);
    }

    // 8. patch_400_validation_error
    {
      const res = await app.request("/api/v1/documents/doc-demo-1/content", {
        method: "PATCH",
        headers: scopedHeaders,
        body: JSON.stringify({}),
      });
      const spec = CONTRACT.fixtures.patch_400_validation_error!;
      expect(res.status).toBe(spec.http_status);
      const body = (await res.json()) as Record<string, unknown>;
      expectRequiredKeys(body, spec.required_keys, "patch_400_validation_error");
      expect(body.code).toBe("PATCH_VALIDATION_ERROR");
    }

    // 9. search_mirror_only
    {
      const res = await app.request("/api/v1/search?q=order-flow&scope=mirror&mode=keyword", {
        headers: scopedHeaders,
      });
      const spec = CONTRACT.fixtures.search_mirror_only!;
      expect(res.status).toBe(spec.http_status);
      const body = (await res.json()) as Record<string, unknown>;
      expectRequiredKeys(body, spec.required_keys, "search_mirror_only");
      expect(body.scope).toBe("mirror");
      expect(body.mirror_total).toBe(11);
    }

    // 10. search_cross_domain_pagination (7/7/11 = 25 with limit=20)
    {
      const res = await app.request("/api/v1/search?q=cache&scope=all&mode=keyword&limit=20&offset=0", {
        headers: scopedHeaders,
      });
      const spec = CONTRACT.fixtures.search_cross_domain_pagination!;
      expect(res.status).toBe(spec.http_status);
      const body = (await res.json()) as Record<string, unknown>;
      expectRequiredKeys(body, spec.required_keys, "search_cross_domain_pagination");
      expect(body.unified_total).toBe(25);
      expect(body.has_more).toBe(false);
      expect(body.unified_has_more).toBe(true);
    }

    // 11. space_permission_denied_403
    {
      const res = await app.request("/api/v1/search?q=cache&mode=keyword&spaces=space-secret", {
        headers: scopedHeaders,
      });
      const spec = CONTRACT.fixtures.space_permission_denied_403!;
      expect(res.status).toBe(spec.http_status);
      const body = (await res.json()) as Record<string, unknown>;
      expectRequiredKeys(body, spec.required_keys, "space_permission_denied_403");
    }
  });
});
