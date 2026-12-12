import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildSemanticClusterPlan } from "../engine/semantic_cluster.js";
import { computeSpaceRuleFlags, MAX_SPACE_RULE_TEXT_LEN } from "../engine/space_rules.js";
import type { IngestRunner } from "../harness/ingest_runner.js";
import { diffMergeBody } from "../ingest/diff_merge.js";
import { mergeBodyLLM } from "../ingest/merge.js";
import { RULES_SCAFFOLD_MD } from "../ingest/prompts.js";
import { defaultToolPolicy, toolPolicyAllows } from "../mcp/policy.js";
import { McpServer } from "../mcp/server.js";
import { registerTools } from "../mcp/tools.js";
import { createApp } from "../server/app.js";
import type { SpaceUpdatePatch, Store } from "../store/interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type ApiKeyRecord,
  type Document,
  type Space,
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
    open_auto_folder_domains: null,
    ingest_review_mode: "",
    archive_default_sync_policy: "manual",
    doc_language: "",
    mirror_enabled: false,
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

function makeStore() {
  const spaces = new Map<string, Space>([
    [
      DEFAULT_SPACE_ID,
      makeSpace({
        id: DEFAULT_SPACE_ID,
        name: "Default Space",
        purpose: "Default purpose",
        rules: RULES_SCAFFOLD_MD,
      }),
    ],
    [
      "work",
      makeSpace({
        id: "work",
        name: "Work KB",
        description: "Engineering specs and runbooks",
        purpose: "Record service architecture and incident runbooks.",
        rules: "## 写入规则\n- 所有排障页必须包含最短判别步骤\n## 文档组织规则\n- 按服务域归类",
        rules_supplement: "严禁写入内部域名",
        structure_policy_mode: "enforce",
        doc_language: "zh",
        mirror_enabled: true,
        redaction_terms: ["InternalHost"],
      }),
    ],
    [
      "personal",
      makeSpace({
        id: "personal",
        name: "Personal Notes",
        description: "Personal study notes",
        purpose: "",
        rules: "",
      }),
    ],
  ]);
  const config = new Map<string, string>([
    ["workspace_purpose", "Legacy default purpose"],
    ["workspace_rules", "Legacy default rules"],
    ["doc_language", "zh"],
  ]);
  const keys = new Map<string, StoredKey>();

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
      forSpace(nextSpaceId: string) {
        return makeScoped(nextSpaceId);
      },
      async getConfig(key: string) {
        return config.get(key) ?? "";
      },
      async setConfig(key: string, value: string) {
        config.set(key, value);
      },
      async getAllConfig() {
        return Object.fromEntries(config.entries());
      },
      async listSpaces() {
        return [...spaces.values()];
      },
      async getSpace(id: string) {
        return spaces.get(id) ?? null;
      },
      async createSpace(input: Partial<Space> & { id: string; name: string }) {
        const created = makeSpace({ ...input, id: input.id, name: input.name });
        spaces.set(created.id, created);
        return created;
      },
      async updateSpace(id: string, patch: SpaceUpdatePatch) {
        const existing = spaces.get(id);
        if (!existing) return null;
        const updated: Space = {
          ...existing,
          ...patch,
          updated_at: "2026-12-11T00:00:00.000Z",
        };
        spaces.set(id, updated);
        return updated;
      },
      async listSpaceMounts() {
        return [];
      },
      async listMountedSpaces() {
        return [];
      },
      async listDocumentsFiltered() {
        return [];
      },
      async listFolders() {
        return [];
      },
      async listArchiveFiles() {
        return [];
      },
      async createApiKey(input: {
        id: string;
        name: string;
        prefix: string;
        key_hash: string;
        default_space_id?: string;
        scopes?: ApiKeyRecord["scopes"];
      }) {
        const item: StoredKey = {
          id: input.id,
          name: input.name,
          prefix: input.prefix,
          key_hash: input.key_hash,
          default_space_id: input.default_space_id ?? DEFAULT_SPACE_ID,
          scopes: input.scopes,
          created_at: "2026-12-11T00:00:00.000Z",
          last_used_at: null,
        };
        keys.set(item.id, item);
        return toPublicKey(item);
      },
      async countApiKeys() {
        return keys.size;
      },
      async findApiKeyByHash(hash: string) {
        for (const item of keys.values()) {
          if (item.key_hash === hash) return toPublicKey(item);
        }
        return null;
      },
      async touchApiKey() {},
      async createActivityLog() {},
    }) as unknown as Store;

  return { store: makeScoped(DEFAULT_SPACE_ID), spaces, config };
}

async function createScopedKey(
  app: ReturnType<typeof createApp>,
  adminHeader: Record<string, string>,
  payload: { name: string; default_space_id: string; scopes: { spaces: Record<string, "r" | "rw" | "admin"> } },
): Promise<string> {
  const res = await app.request("/api/v1/api-keys", {
    method: "POST",
    headers: { ...adminHeader, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { key: string };
  return body.key;
}

describe("Per-space rules API, permissions, MCP, and LLM propagation", () => {
  const adminToken = "space-rules-admin-token";
  const adminHeader = { Authorization: `Bearer ${adminToken}` };

  it("computes has_rules and is_custom_rules accurately", () => {
    expect(computeSpaceRuleFlags({ purpose: "", rules: "", rules_supplement: "" })).toEqual({
      has_rules: false,
      is_custom_rules: false,
    });
    expect(computeSpaceRuleFlags({ purpose: "", rules: RULES_SCAFFOLD_MD, rules_supplement: "" })).toEqual({
      has_rules: true,
      is_custom_rules: false,
    });
    expect(
      computeSpaceRuleFlags({
        purpose: "",
        rules: "## 写入规则\n- 强制引用原始档案",
        rules_supplement: "",
      }),
    ).toEqual({
      has_rules: true,
      is_custom_rules: true,
    });
  });

  it("serves, updates, clears, and enforces permissions on /api/v1/spaces/:id/rules", async () => {
    const { store, config } = makeStore();
    const app = createApp({
      db: store,
      token: adminToken,
      workspace: "",
      webRoot: "",
      skillsRoot: path.resolve("skills"),
      statsCollector: null,
    });

    // List spaces exposes rule flags
    const listRes = await app.request("/api/v1/spaces", { headers: adminHeader });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      spaces: Array<{ id: string; has_rules: boolean; is_custom_rules: boolean }>;
    };
    const workSummary = listBody.spaces.find((s) => s.id === "work");
    const personalSummary = listBody.spaces.find((s) => s.id === "personal");
    expect(workSummary).toMatchObject({ has_rules: true, is_custom_rules: true });
    expect(personalSummary).toMatchObject({ has_rules: false, is_custom_rules: false });

    // GET /api/v1/spaces/work/rules returns full rules + policies + rendered_markdown
    const workRulesRes = await app.request("/api/v1/spaces/work/rules", { headers: adminHeader });
    expect(workRulesRes.status).toBe(200);
    const workRules = (await workRulesRes.json()) as {
      space_id: string;
      space_name: string;
      purpose: string;
      rules: string;
      rules_supplement: string;
      has_rules: boolean;
      is_custom_rules: boolean;
      rules_hash: string;
      write_policies: {
        effective_doc_language: string;
        structure_policy_mode: string;
        mirror_enabled: boolean;
        redaction_terms_count: number;
      };
      rendered_markdown: string;
    };
    expect(workRules.space_id).toBe("work");
    expect(workRules.has_rules).toBe(true);
    expect(workRules.is_custom_rules).toBe(true);
    expect(workRules.rules).toContain("所有排障页必须包含最短判别步骤");
    expect(workRules.write_policies).toMatchObject({
      effective_doc_language: "zh",
      structure_policy_mode: "enforce",
      mirror_enabled: true,
      redaction_terms_count: 1,
    });
    expect(workRules.rendered_markdown).toContain("写入前必读");
    expect(workRules.rendered_markdown).toContain("所有排障页必须包含最短判别步骤");

    // Workspace overview exposes space_rules summary & endpoint
    const wsRes = await app.request("/api/v1/workspace?space=work", { headers: adminHeader });
    expect(wsRes.status).toBe(200);
    const wsBody = (await wsRes.json()) as {
      space_rules?: { has_rules: boolean; is_custom_rules: boolean; rules_endpoint: string };
    };
    expect(wsBody.space_rules).toMatchObject({
      has_rules: true,
      is_custom_rules: true,
      rules_endpoint: "/api/v1/spaces/work/rules",
    });

    // Scoped keys: rw can read work rules, cannot PUT work rules, cannot read personal rules
    const workRwKey = await createScopedKey(app, adminHeader, {
      name: "work-rw",
      default_space_id: "work",
      scopes: { spaces: { work: "rw" } },
    });
    const workAdminKey = await createScopedKey(app, adminHeader, {
      name: "work-admin",
      default_space_id: "work",
      scopes: { spaces: { work: "admin" } },
    });

    const rwGet = await app.request("/api/v1/spaces/work/rules", {
      headers: { Authorization: `Bearer ${workRwKey}` },
    });
    expect(rwGet.status).toBe(200);

    const rwPut = await app.request("/api/v1/spaces/work/rules", {
      method: "PUT",
      headers: { Authorization: `Bearer ${workRwKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ rules: "should be rejected" }),
    });
    expect(rwPut.status).toBe(403);

    const rwCrossGet = await app.request("/api/v1/spaces/personal/rules", {
      headers: { Authorization: `Bearer ${workRwKey}` },
    });
    expect(rwCrossGet.status).toBe(403);

    // Space admin can update rules
    const adminPut = await app.request("/api/v1/spaces/work/rules", {
      method: "PUT",
      headers: { Authorization: `Bearer ${workAdminKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        purpose: "更新后的工作研究目标",
        rules: "## 文档组织规则\n- 严格按系统子域建目录",
        rules_supplement: "",
      }),
    });
    expect(adminPut.status).toBe(200);
    const adminUpdated = (await adminPut.json()) as {
      purpose: string;
      rules: string;
      rules_supplement: string;
    };
    expect(adminUpdated.purpose).toBe("更新后的工作研究目标");
    expect(adminUpdated.rules).toContain("严格按系统子域建目录");
    expect(adminUpdated.rules_supplement).toBe("");

    // Over-length rules rejected with 400
    const tooLongRes = await app.request("/api/v1/spaces/work/rules", {
      method: "PUT",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ rules: "x".repeat(MAX_SPACE_RULE_TEXT_LEN + 1) }),
    });
    expect(tooLongRes.status).toBe(400);

    // Clearing default space rules also clears legacy app_config fallback (no ghost resurrection)
    const clearDefaultRes = await app.request("/api/v1/spaces/default/rules", {
      method: "PUT",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ purpose: "", rules: "", rules_supplement: "" }),
    });
    expect(clearDefaultRes.status).toBe(200);
    const clearedDefault = (await clearDefaultRes.json()) as {
      purpose: string;
      rules: string;
      has_rules: boolean;
      is_custom_rules: boolean;
    };
    expect(clearedDefault.purpose).toBe("");
    expect(clearedDefault.rules).toBe("");
    expect(clearedDefault.has_rules).toBe(false);
    expect(clearedDefault.is_custom_rules).toBe(false);
    expect(config.get("workspace_purpose")).toBe("");
    expect(config.get("workspace_rules")).toBe("");

    // Missing space returns 404
    const missingRes = await app.request("/api/v1/spaces/does-not-exist/rules", {
      headers: adminHeader,
    });
    expect(missingRes.status).toBe(404);
  });

  it("exposes space_rules in MCP readonly policy, guide, and list_spaces", async () => {
    const { store } = makeStore();
    await store.setConfig("mcp_enabled", "true");
    await store.setConfig("mcp_allow_write", "true");
    expect(toolPolicyAllows(defaultToolPolicy(false), "space_rules")).toBe(true);

    const mcpServer = new McpServer("LLM Wiki", "Test");
    registerTools(mcpServer, "", store);
    mcpServer.setToolPolicy(defaultToolPolicy(true));

    const app = createApp({
      db: store,
      token: adminToken,
      workspace: "",
      webRoot: "",
      skillsRoot: path.resolve("skills"),
      mcpServer,
      statsCollector: null,
    });

    const callTool = async (
      token: string,
      name: string,
      args: Record<string, unknown>,
    ): Promise<string> => {
      const res = await app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result: { content: Array<{ text: string }> } };
      return body.result.content[0]?.text ?? "";
    };

    // MCP space_rules markdown
    const mdOut = await callTool(adminToken, "space_rules", { space: "work" });
    expect(mdOut).toContain("写入前必读");
    expect(mdOut).toContain("所有排障页必须包含最短判别步骤");
    expect(mdOut).toContain("严禁写入内部域名");

    // MCP space_rules json
    const jsonOut = await callTool(adminToken, "space_rules", { space: "work", format: "json" });
    const parsed = JSON.parse(jsonOut) as { space_id: string; is_custom_rules: boolean };
    expect(parsed.space_id).toBe("work");
    expect(parsed.is_custom_rules).toBe(true);

    // MCP guide embeds active space rules and mandatory guidance
    const guideOut = await callTool(adminToken, "guide", { space: "work" });
    expect(guideOut).toContain("Space Rules — Mandatory Before Writing");
    expect(guideOut).toContain("所有排障页必须包含最短判别步骤");
    expect(guideOut).toContain("custom-rules");

    // MCP list_spaces reports has_rules & mandatory_before_write
    const spacesOut = await callTool(adminToken, "list_spaces", {});
    const spacesParsed = JSON.parse(spacesOut) as {
      spaces: Array<{ id: string; has_rules: boolean; is_custom_rules: boolean }>;
      mandatory_before_write: string;
    };
    expect(spacesParsed.mandatory_before_write).toContain("space_rules");
    expect(spacesParsed.spaces.find((s) => s.id === "work")).toMatchObject({
      has_rules: true,
      is_custom_rules: true,
    });

    // Scoped key cannot read unauthorized space rules via MCP
    const personalKey = await createScopedKey(app, adminHeader, {
      name: "personal-only",
      default_space_id: "personal",
      scopes: { spaces: { personal: "rw" } },
    });
    const denied = await callTool(personalKey, "space_rules", { space: "work" });
    expect(denied).toContain("forbidden");
  });

  it("propagates space rules into mergeBodyLLM, diffMergeBody, and semantic clustering prompts", async () => {
    const capturedPrompts: string[] = [];
    const runner: IngestRunner = {
      model: "test-model",
      runStep: vi.fn(),
      runTextTurn: vi.fn(async (input) => {
        capturedPrompts.push(input.systemPrompt);
        if (input.step === "auto_cluster") {
          return {
            text: '```json\n{"rationale":"ok","clusters":[{"slug":"core-runtime","display_name":"核心运行时","description":"收运行时；不收其他","doc_ids":["d1","d2"],"rationale":"related"}]}\n```',
            stopReason: "stop",
            truncated: false,
            maxTokensUsed: 1000,
          };
        }
        return {
          text: "保留旧内容并整合新内容。".repeat(20),
          stopReason: "stop",
          truncated: false,
          maxTokensUsed: 1000,
        };
      }),
    };

    await mergeBodyLLM(runner, "zh", null, "旧正文内容", "新正文增量", {
      workspacePurpose: "广告投放架构知识库",
      workspaceRules: "所有接口必须标注协议版本",
      rulesSupplement: "严禁暴露内部域名",
    });
    expect(capturedPrompts[0]).toContain("广告投放架构知识库");
    expect(capturedPrompts[0]).toContain("所有接口必须标注协议版本");
    expect(capturedPrompts[0]).toContain("严禁暴露内部域名");

    await diffMergeBody(
      {
        runner,
        docLang: "zh",
        recorder: null,
        workspacePurpose: "测试目标",
        workspaceRules: "章节合并必须保留代码示例",
      },
      "## 概述\n旧概述内容\n",
      "## 概述\n新概述内容\n",
    );
    expect(capturedPrompts[1]).toContain("章节合并必须保留代码示例");

    const docs: Document[] = [
      {
        id: "d1",
        space_id: "work",
        user_id: "u1",
        filename: "a.md",
        title: "运行时 A",
        path: "/wiki/engineering/backend",
        relative_path: "wiki/engineering/backend/a.md",
        source_kind: "wiki",
        page_type: "entity",
        file_type: "md",
        file_size: 100,
        document_number: 1,
        status: "indexed",
        page_count: 1,
        content: "# 运行时 A\n\n详情",
        tags: ["runtime"],
        date: "2026-12-01",
        metadata: "{}",
        error_message: "",
        version: 1,
        parser: "md",
        content_hash: "h1",
        stale_since: "",
        highlights: "",
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "d2",
        space_id: "work",
        user_id: "u1",
        filename: "b.md",
        title: "运行时 B",
        path: "/wiki/engineering/backend",
        relative_path: "wiki/engineering/backend/b.md",
        source_kind: "wiki",
        page_type: "entity",
        file_type: "md",
        file_size: 100,
        document_number: 2,
        status: "indexed",
        page_count: 1,
        content: "# 运行时 B\n\n详情",
        tags: ["runtime"],
        date: "2026-12-01",
        metadata: "{}",
        error_message: "",
        version: 1,
        parser: "md",
        content_hash: "h2",
        stale_since: "",
        highlights: "",
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
      },
    ];
    await buildSemanticClusterPlan(docs, "engineering/backend", {
      runner,
      minClusterSize: 2,
      docLang: "zh",
      mode: "llm",
      globalRules: "全局脱敏：禁止暴露内网域名",
      spacePurpose: "核心工程域",
      spaceRules: "子目录必须以服务名命名",
    });
    expect(capturedPrompts[2]).toContain("全局脱敏：禁止暴露内网域名");
    expect(capturedPrompts[2]).toContain("核心工程域");
    expect(capturedPrompts[2]).toContain("子目录必须以服务名命名");
  });

  it("creates spaces with clean inheritance defaults and syncs visibility with allow_public", async () => {
    const { store, spaces } = makeStore();
    spaces.delete("work");
    const app = createApp({
      db: store,
      token: adminToken,
      workspace: "",
      webRoot: "",
      skillsRoot: path.resolve("skills"),
      statsCollector: null,
    });

    // Newly created regular space defaults to enforce structure policy and starts with empty rules
    const createNotes = await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "notes", name: "Notes", kind: "shared" }),
    });
    expect(createNotes.status).toBe(201);
    const notes = (await createNotes.json()) as Space;
    expect(notes.structure_policy_mode).toBe("enforce");
    expect(notes.archive_default_sync_policy).toBe("");
    expect(notes.ingest_review_mode).toBe("");
    expect(notes.doc_language).toBe("");
    expect(notes.rules).toBe("");
    expect(notes.notify_policy).toBe("full");
    expect(notes.visibility).toBe("private");
    expect(notes.allow_public).toBe(false);

    // Single-field visibility update auto-syncs allow_public
    const pubRes = await app.request("/api/v1/spaces/notes", {
      method: "PATCH",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ visibility: "public_readonly" }),
    });
    expect(pubRes.status).toBe(200);
    const pubSpace = (await pubRes.json()) as Space;
    expect(pubSpace.visibility).toBe("public_readonly");
    expect(pubSpace.allow_public).toBe(true);

    // Turning off via allow_public auto-syncs visibility back to private
    const privRes = await app.request("/api/v1/spaces/notes", {
      method: "PATCH",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ allow_public: false }),
    });
    expect(privRes.status).toBe(200);
    const privSpace = (await privRes.json()) as Space;
    expect(privSpace.visibility).toBe("private");
    expect(privSpace.allow_public).toBe(false);

    // Newly created private space starts private with clean defaults (no server-side lock)
    const createWork = await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "work", name: "Work" }),
    });
    expect(createWork.status).toBe(201);
    const work = (await createWork.json()) as Space;
    expect(work.visibility).toBe("private");
    expect(work.allow_public).toBe(false);
    expect(work.notify_policy).toBe("full");
    expect(work.rules).toBe("");
  });

  it("layers global_rules from /api/v1/settings into space rules API, MCP, new spaces, and prompts", async () => {
    const { store } = makeStore();
    await store.setConfig("mcp_enabled", "true");
    await store.setConfig("mcp_allow_write", "true");
    const mcpServer = new McpServer("LLM Wiki", "Test");
    registerTools(mcpServer, "", store);

    const app = createApp({
      db: store,
      token: adminToken,
      workspace: "",
      webRoot: "",
      skillsRoot: path.resolve("skills"),
      mcpServer,
      statsCollector: null,
    });

    const beforeRes = await app.request("/api/v1/spaces/work/rules", { headers: adminHeader });
    expect(beforeRes.status).toBe(200);
    const beforeView = (await beforeRes.json()) as {
      global_rules: string;
      has_global_rules: boolean;
      rules_hash: string;
    };
    expect(beforeView.global_rules).toBe("");
    expect(beforeView.has_global_rules).toBe(false);

    // Scoped non-global key cannot modify global_rules
    const workAdminKey = await createScopedKey(app, adminHeader, {
      name: "work-admin-global-check",
      default_space_id: "work",
      scopes: { spaces: { work: "admin" } },
    });
    const deniedPut = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { Authorization: `Bearer ${workAdminKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ global_rules: "unauthorized" }),
    });
    expect(deniedPut.status).toBe(403);

    // Over-length global_rules rejected with 400
    const tooLongGlobal = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ global_rules: "g".repeat(MAX_SPACE_RULE_TEXT_LEN + 1) }),
    });
    expect(tooLongGlobal.status).toBe(400);

    // Global admin sets global_rules
    const putRes = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ global_rules: "## 全局基线\n- 所有空间正文必须采用金字塔结构" }),
    });
    expect(putRes.status).toBe(200);
    const putSettings = (await putRes.json()) as { global_rules: string };
    expect(putSettings.global_rules).toContain("所有空间正文必须采用金字塔结构");

    // Space rules API merges global_rules ahead of space rules and updates rules_hash
    const afterRes = await app.request("/api/v1/spaces/work/rules", { headers: adminHeader });
    expect(afterRes.status).toBe(200);
    const afterView = (await afterRes.json()) as {
      global_rules: string;
      has_global_rules: boolean;
      system_contract_summary: string;
      rule_limits: { global_rules: number; purpose: number; rules: number };
      write_policies: { effective_ingest_review_mode: string };
      rules_hash: string;
      rendered_markdown: string;
    };
    expect(afterView.has_global_rules).toBe(true);
    expect(afterView.global_rules).toContain("所有空间正文必须采用金字塔结构");
    expect(afterView.rules_hash).not.toBe(beforeView.rules_hash);
    const systemIdx = afterView.rendered_markdown.indexOf("系统内置规范（L0");
    const globalIdx = afterView.rendered_markdown.indexOf("全局通用规则（L1");
    const spaceIdx = afterView.rendered_markdown.indexOf("空间专属规则（L2 差异与补充）");
    expect(systemIdx).toBeGreaterThan(-1);
    expect(globalIdx).toBeGreaterThan(systemIdx);
    expect(spaceIdx).toBeGreaterThan(globalIdx);
    expect(afterView.system_contract_summary).toContain("双树对称金字塔");
    expect(afterView.rule_limits).toEqual({ global_rules: 8000, purpose: 4000, rules: 8000 });
    expect(afterView.write_policies.effective_ingest_review_mode).toBeTruthy();

    // Personal space with empty own rules still inherits global_rules cleanly
    const personalRes = await app.request("/api/v1/spaces/personal/rules", { headers: adminHeader });
    expect(personalRes.status).toBe(200);
    const personalView = (await personalRes.json()) as {
      has_global_rules: boolean;
      has_rules: boolean;
      rendered_markdown: string;
    };
    expect(personalView.has_global_rules).toBe(true);
    expect(personalView.has_rules).toBe(false);
    expect(personalView.rendered_markdown).toContain("所有空间正文必须采用金字塔结构");
    expect(personalView.rendered_markdown).toContain("暂未配置专属空间规则");

    // Creating a new space while global_rules is configured leaves space rules empty
    const createdRes = await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "team-new", name: "New Team Space" }),
    });
    expect(createdRes.status).toBe(201);
    const createdSpace = (await createdRes.json()) as { id: string; rules: string };
    expect(createdSpace.rules).toBe("");

    // MCP guide embeds global rules alongside space rules
    const guideRes = await app.request("/mcp", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "guide", arguments: { space: "work" } },
      }),
    });
    expect(guideRes.status).toBe(200);
    const guideJson = (await guideRes.json()) as { result: { content: Array<{ text: string }> } };
    const guideText = guideJson.result.content[0]?.text ?? "";
    expect(guideText).toContain("系统内置规范（L0");
    expect(guideText).toContain("全局通用规则（L1，所有空间共同遵守）");
    expect(guideText).toContain("所有空间正文必须采用金字塔结构");
    expect(guideText).toContain("所有排障页必须包含最短判别步骤");
  });
});
