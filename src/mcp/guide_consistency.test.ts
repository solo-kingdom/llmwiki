import { describe, expect, it, vi } from "vitest";
import { defaultToolPolicy } from "./policy.js";
import { McpServer } from "./server.js";
import { registerTools } from "./tools.js";
import type { Store } from "../store/interfaces.js";

function makeMinimalStore(): Store {
  const store = {
    spaceId: "default",
    forSpace() {
      return store;
    },
    getConfig: vi.fn(async (k: string) => (k === "global_rules" ? "Global test baseline" : "")),
    getSpace: vi.fn(async () => ({
      id: "default",
      name: "Default",
      description: "Main space",
      kind: "private",
      visibility: "private",
      allow_public: false,
      purpose: "Test space purpose",
      rules: "",
      prompts_step_appends: "",
      rules_supplement: "",
      structure_policy_mode: "enforce",
      open_auto_folder_domains: null,
      ingest_review_mode: "",
      archive_default_sync_policy: "manual",
      doc_language: "zh",
      mirror_enabled: true,
      storage_config: {},
      redaction_terms: ["INTERNAL-SECRET"],
      notify_policy: "full",
      sort_order: 0,
      archived_at: "",
      created_at: "2026-12-11T00:00:00Z",
      updated_at: "2026-12-11T00:00:00Z",
    })),
    listSpaces: vi.fn(async () => []),
    listFolders: vi.fn(async () => []),
    listDocumentsFiltered: vi.fn(async () => []),
    listArchiveFiles: vi.fn(async () => []),
    listMountedSpaces: vi.fn(async () => []),
  } as unknown as Store;
  return store;
}

describe("MCP guide consistency with registered tools and SpaceRulesView", () => {
  it("lists exact registered MCP tools (zero phantom tools, zero missing mirror/ingest tools) and renders L0/L1/L2 rules + write_policies", async () => {
    const server = new McpServer("llmwiki", "");
    server.setToolPolicy(defaultToolPolicy(true));
    const db = makeMinimalStore();
    registerTools(server, "", db);

    const listResp = await server.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const tools = ((listResp?.result as { tools?: Array<{ name: string; inputSchema?: { properties?: Record<string, { enum?: string[]; description?: string }> } }> })?.tools ?? []);
    const registeredNames = tools.map((t) => t.name);

    // Search tool supports mirror scope; ingest_text archive_folder no longer recommends legacy experience/knowledge
    const searchTool = tools.find((t) => t.name === "search");
    expect(searchTool?.inputSchema?.properties?.scope?.enum).toContain("mirror");
    const ingestTool = tools.find((t) => t.name === "ingest_text");
    expect(ingestTool?.inputSchema?.properties?.archive_folder?.description).not.toContain("experience or knowledge");

    const guideResp = await server.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "guide", arguments: {} },
    });
    const text = (guideResp?.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text ?? "";

    // Includes L0 system contract summary + effective write policies + L1/L2 rules
    expect(text).toContain("系统内置规范（L0");
    expect(text).toContain("effective_ingest_review_mode");
    expect(text).toContain("effective_open_auto_folder_domains");
    expect(text).toContain("Global test baseline");
    expect(text).toContain("Test space purpose");

    // Zero phantom tools
    for (const phantom of ["audit", "structure", "gaps", "similar"]) {
      expect(text).not.toContain(`\`${phantom}\``);
      expect(registeredNames).not.toContain(phantom);
    }

    // Every registered tool is documented in guide
    for (const name of registeredNames) {
      expect(text, `missing registered tool ${name} in guide`).toContain(`\`${name}\``);
    }
  });
});
