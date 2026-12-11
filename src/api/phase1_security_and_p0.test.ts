import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { hashApiKey } from "./api_keys.js";
import { lintPages } from "../engine/lint.js";
import { LINT_CODE_REDACTION_TERM_HIT, LINT_SEVERITY_WARNING } from "../engine/lint_types.js";
import type { IngestRunner } from "../harness/ingest_runner.js";
import { runAutoReview } from "../ingest/auto_reviewer.js";
import { diffMergeBody } from "../ingest/diff_merge.js";
import { registerMirrorTools } from "../mcp/mirror_tools.js";
import type { ToolHandler } from "../mcp/types.js";
import { createApp } from "../server/app.js";
import { makeAdminAuthContext } from "../server/auth.js";
import type { Store } from "../store/interfaces.js";
import type { ApiKeyRecord, Space } from "../store/types.js";

function makeSpace(id: string, overrides: Partial<Space> = {}): Space {
  return {
    id,
    name: id,
    description: "",
    kind: "private",
    visibility: "private",
    allow_public: false,
    purpose: "",
    rules: "",
    prompts_step_appends: "",
    rules_supplement: "",
    structure_policy_mode: "",
    open_auto_folder_domains: null,
    ingest_review_mode: "",
    archive_default_sync_policy: "",
    doc_language: "",
    mirror_enabled: false,
    storage_config: {},
    redaction_terms: [],
    notify_policy: "full",
    sort_order: 0,
    archived_at: "",
    created_at: "2026-12-11T00:00:00Z",
    updated_at: "2026-12-11T00:00:00Z",
    ...overrides,
  };
}

function makeAuthStore(opts: { keyRoleBySpace: Record<string, "r" | "rw" | "admin">; spaces?: Space[] }) {
  const config = new Map<string, string>();
  const spacesMap = new Map<string, Space>((opts.spaces ?? [makeSpace("default"), makeSpace("work")]).map((s) => [s.id, s]));
  const rawKey = "llmwiki_sk_testkey_phase1_0001_abcdefgh";
  const keyHash = hashApiKey(rawKey);
  const keyRecord: ApiKeyRecord = {
    id: "k1",
    name: "scoped-key",
    prefix: "llmwiki_sk_test",
    default_space_id: "default",
    scopes: { spaces: opts.keyRoleBySpace },
    created_at: "2026-12-11T00:00:00Z",
    last_used_at: null,
  };

  const makeScoped = (spaceId: string): Store =>
    ({
      spaceId,
      getConfig: vi.fn(async (k: string) => config.get(k) ?? ""),
      setConfig: vi.fn(async (k: string, v: string) => {
        config.set(k, v);
      }),
      getAllConfig: vi.fn(async () => Object.fromEntries(config.entries())),
      listSpaces: vi.fn(async () => [...spacesMap.values()]),
      getSpace: vi.fn(async (id: string) => spacesMap.get(id) ?? null),
      updateSpace: vi.fn(async (id: string, patch: Partial<Space>) => {
        const cur = spacesMap.get(id);
        if (!cur) return null;
        const next = { ...cur, ...patch };
        spacesMap.set(id, next);
        return next;
      }),
      countApiKeys: vi.fn(async () => 1),
      findApiKeyByHash: vi.fn(async (h: string) => (h === keyHash ? keyRecord : null)),
      touchApiKey: vi.fn(async () => undefined),
      countUsers: vi.fn(async () => 0),
      listDocuments: vi.fn(async () => []),
      listDocumentsFiltered: vi.fn(async () => []),
      listFolders: vi.fn(async () => []),
      getWorkspace: vi.fn(async () => null),
      countActivityLogs: vi.fn(async () => 0),
      createActivityLog: vi.fn(async () => undefined),
      getMirrorOverview: vi.fn(async () => ({
        space_id: spaceId,
        total_items: 0,
        verified_items: 0,
        categories: [],
        top_flows: [],
        recent_items: [],
      })),
      createMirrorItem: vi.fn(async () => ({ id: "m1" })),
      updateMirrorItem: vi.fn(async () => ({ id: "m1" })),
      deleteMirrorItem: vi.fn(async () => true),
      getMirrorItemBySlug: vi.fn(async () => null),
      createMirrorFolder: vi.fn(async () => ({ id: "f1" })),
      forSpace(id: string) {
        return makeScoped(id);
      },
    }) as unknown as Store;

  const store = makeScoped("default");
  const app = createApp({
    db: store,
    token: "admin-legacy-token",
    workspace: "",
    webRoot: "/tmp/nonexistent-web",
    skillsRoot: path.resolve(process.cwd(), "skills"),
  });
  return { app, store, config, spacesMap, rawKey };
}

describe("Phase 1: permissions, mirror guard, lint redaction, auto_review & diff_merge", () => {
  it("blocks non-global-admin from editing global settings including previously mismatched keys", async () => {
    const { app, rawKey } = makeAuthStore({ keyRoleBySpace: { default: "rw" } });
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${rawKey}`,
    };

    for (const payload of [
      { job_max_concurrent: 12 },
      { ingest_job_events_max_count: 500 },
      { session_message_events_max_count: 500 },
      { auto_cluster_mode: "off" },
      { temperature: "0.9" },
      { archive_sync_debounce_seconds: "30" },
    ]) {
      const res = await app.request("/api/v1/settings", {
        method: "PUT",
        headers,
        body: JSON.stringify(payload),
      });
      expect(res.status, `payload=${JSON.stringify(payload)}`).toBe(403);
    }

    // Non-admin user preference ui_language remains allowed
    const okRes = await app.request("/api/v1/settings", {
      method: "PUT",
      headers,
      body: JSON.stringify({ ui_language: "en" }),
    });
    expect(okRes.status).toBe(200);
  });

  it("blocks non-space-admin from modifying space_* policies via PUT /api/v1/settings", async () => {
    const { app, rawKey } = makeAuthStore({ keyRoleBySpace: { default: "rw", work: "admin" } });

    const denied = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rawKey}`,
        "X-LLMWiki-Space": "default",
      },
      body: JSON.stringify({ space_doc_language: "en" }),
    });
    expect(denied.status).toBe(403);

    const allowed = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rawKey}`,
        "X-LLMWiki-Space": "work",
      },
      body: JSON.stringify({ space_doc_language: "en" }),
    });
    expect(allowed.status).toBe(200);
  });

  it("requires space admin on PUT /api/v1/workspace/rule-files and returns Deprecation header", async () => {
    const { app, rawKey } = makeAuthStore({ keyRoleBySpace: { default: "rw", work: "admin" } });

    const denied = await app.request("/api/v1/workspace/rule-files", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rawKey}`,
        "X-LLMWiki-Space": "default",
      },
      body: JSON.stringify({ purpose: "hijacked" }),
    });
    expect(denied.status).toBe(403);

    const allowed = await app.request("/api/v1/workspace/rule-files", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rawKey}`,
        "X-LLMWiki-Space": "work",
      },
      body: JSON.stringify({ purpose: "Work space purpose" }),
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("deprecation")).toBe("true");
  });

  it("blocks Mirror writes via HTTP and MCP when mirror_enabled=false while allowing read-only queries", async () => {
    const { app, store } = makeAuthStore({
      keyRoleBySpace: { default: "admin" },
      spaces: [makeSpace("default", { mirror_enabled: false })],
    });
    const adminHeaders = {
      "Content-Type": "application/json",
      Authorization: "Bearer admin-legacy-token",
    };

    const readRes = await app.request("/api/v1/mirror/overview", { headers: adminHeaders });
    expect(readRes.status).toBe(200);

    const writeRes = await app.request("/api/v1/mirror/items", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ category: "services", slug: "svc-a", title: "Service A" }),
    });
    expect(writeRes.status).toBe(403);

    const handlers = new Map<string, ToolHandler>();
    registerMirrorTools((tool, handler) => {
      handlers.set(tool.name, handler);
    }, store);
    const upsertHandler = handlers.get("mirror_upsert")!;
    const mcpWrite = await upsertHandler(
      { category: "services", slug: "svc-a", title: "Service A" },
      { auth: makeAdminAuthContext("legacy_token") } as never,
    );
    expect(mcpWrite).toContain("Blueprint (Mirror) is disabled");
  });

  it("emits redaction_term_hit warning in lintPages when space redaction_terms match", () => {
    const report = lintPages(
      [
        {
          relPath: "wiki/ops/network/dns.md",
          absPath: "wiki/ops/network/dns.md",
          subdir: "ops",
          inTypedSubdir: true,
          isSystem: false,
          isMisplaced: false,
          content: `---\ntitle: DNS Setup\ntype: entity\ndate: 2026-12-11\nconfidence: medium\ndescription: DNS notes\nsources: []\n---\n\n# DNS Setup\n\nInternal cluster ACME-SECRET-CORP handles routing.\n`,
        },
      ],
      { redactionTerms: ["ACME-SECRET-CORP"] },
    );
    const hit = report.issues.find((i) => i.code === LINT_CODE_REDACTION_TERM_HIT);
    expect(hit).toBeDefined();
    expect(hit?.severity).toBe(LINT_SEVERITY_WARNING);
    expect(hit?.message).not.toContain("ACME-SECRET-CORP");
  });

  it("injects globalRules, spacePurpose, spaceRules and structurePolicyMode into runAutoReview prompt", async () => {
    let capturedSystem = "";
    const runner = {
      runTextTurn: vi.fn(async (input: { systemPrompt: string }) => {
        capturedSystem = input.systemPrompt;
        return { text: '```json\n{"decision":"approve","reason":"ok"}\n```' };
      }),
    } as unknown as IngestRunner;

    const result = await runAutoReview({
      runner,
      sourceName: "note.md",
      sourceContent: "hello",
      folderTreeContext: "",
      plan: { pages: [], proposed_folders: [] },
      triggerCode: "folder_review",
      triggerReason: "new folder",
      globalRules: "GLOBAL_RULE_TOKEN_X",
      spacePurpose: "SPACE_PURPOSE_TOKEN_Y",
      spaceRules: "SPACE_RULE_TOKEN_Z",
      structurePolicyMode: "enforce",
    });

    expect(result.decision).toBe("approve");
    expect(capturedSystem).toContain("GLOBAL_RULE_TOKEN_X");
    expect(capturedSystem).toContain("SPACE_PURPOSE_TOKEN_Y");
    expect(capturedSystem).toContain("SPACE_RULE_TOKEN_Z");
    expect(capturedSystem).toContain("enforce");
  });

  it("preserves globalRules when diffMergeBody falls back to whole-body merge", async () => {
    let capturedSystem = "";
    const runner = {
      runTextTurn: vi.fn(async (input: { systemPrompt: string }) => {
        capturedSystem = input.systemPrompt;
        return { text: "merged body content preserving everything from old body and adding new detail" };
      }),
    } as unknown as IngestRunner;

    await diffMergeBody(
      {
        runner,
        docLang: "zh",
        recorder: null,
        globalRules: "GLOBAL_MERGE_SENTINEL",
        workspacePurpose: "PURPOSE_SENTINEL",
        workspaceRules: "RULES_SENTINEL",
        rulesSupplement: "",
      },
      "old short body without sections",
      "new short body without sections",
    );

    expect(capturedSystem).toContain("GLOBAL_MERGE_SENTINEL");
  });

  it("rejects mode=direct without target_path or hints.target_folder under report/enforce policy", async () => {
    const { app } = makeAuthStore({ keyRoleBySpace: { default: "admin" } });
    const res = await app.request("/api/v1/ingest/jobs/text", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer admin-legacy-token",
      },
      body: JSON.stringify({
        mode: "direct",
        title: "Test Direct",
        content: "# Test\n\nBody text",
        page_type: "concept",
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain("direct mode requires target_path or hints.target_folder");
  });
});
