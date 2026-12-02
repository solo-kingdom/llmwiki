import { describe, expect, it } from "vitest";
import {
  PagePlanReviewRequiredError,
  assertBlocksMatchApprovedPlan,
  assertGenerationMatchesPagePlan,
  detectPagePlanThresholdIssue,
  ensureApprovedPlanFolders,
  ensureProposedFolders,
  parseAnalysisPagePlan,
  validateAnalysisPagePlanAgainstStore,
} from "./page_plan.js";
import type { Store } from "../store/interfaces.js";

const validPlan = JSON.stringify({
  pages: [
    {
      path: "wiki/产品与项目/llmwiki/Provider协议错配导致401.md",
      action: "create",
      type: "experience",
      title: "Provider协议错配导致401",
      reuse_reason: "相同症状与判别流程可复用",
      relations: [{ target: "wiki/AI与Agent/模型与Provider/MiniMax.md", kind: "involves" }],
    },
  ],
});

describe("analysis page plan", () => {
  it("parses a fenced plan and keeps relations out of pages", () => {
    const plan = parseAnalysisPagePlan(`分析摘要\n\n\`\`\`json\n${validPlan}\n\`\`\``);
    expect(plan.pages).toHaveLength(1);
    expect(plan.pages[0]?.relations).toEqual([
      { target: "wiki/AI与Agent/模型与Provider/MiniMax.md", kind: "involves" },
    ]);
  });

  it("fails empty analysis and creates without a reuse reason", () => {
    expect(() => parseAnalysisPagePlan("  ")).toThrow("analysis is empty");
    expect(() => parseAnalysisPagePlan(JSON.stringify({
      pages: [{ path: "wiki/主题/页面.md", action: "create", type: "concept", title: "页面" }],
    }))).toThrow("reuse_reason");
  });

  it("requires review for more than three business pages or two concepts", () => {
    const pages = [1, 2, 3, 4].map((index) => ({
      path: `wiki/主题/经验${index}.md`,
      action: "create",
      type: "experience",
      title: `经验${index}`,
      reuse_reason: "完整独立经验",
    }));
    expect(() => parseAnalysisPagePlan(JSON.stringify({ pages }))).toThrow(PagePlanReviewRequiredError);

    pages.length = 3;
    for (const page of pages) page.type = "concept";
    expect(() => parseAnalysisPagePlan(JSON.stringify({ pages }))).toThrow(PagePlanReviewRequiredError);
  });

  it("rejects generated paths or types that drift from the plan", () => {
    const plan = parseAnalysisPagePlan(validPlan);
    const valid = new Map([[
      plan.pages[0]!.path,
      "---\ntitle: Provider协议错配导致401\ntype: experience\n---\n# Provider协议错配导致401\n",
    ]]);
    expect(() => assertGenerationMatchesPagePlan(valid, plan)).not.toThrow();

    const wrongPath = new Map([["wiki/concepts/Provider协议错配导致401.md", valid.values().next().value!]]);
    expect(() => assertGenerationMatchesPagePlan(wrongPath, plan)).toThrow("未包含在 page plan");

    const wrongType = new Map([[plan.pages[0]!.path, "---\ntitle: Provider协议错配导致401\ntype: concept\n---\n"]]);
    expect(() => assertGenerationMatchesPagePlan(wrongType, plan)).toThrow("type");
  });

  it("rejects REDACTED entity names and attaches plan to PagePlanReviewRequiredError", () => {
    expect(() => parseAnalysisPagePlan(JSON.stringify({
      pages: [{
        path: "wiki/projects/demo/REDACTED-service.md",
        action: "create",
        type: "entity",
        title: "REDACTED 服务",
        reuse_reason: "独立服务实体",
      }],
    }))).toThrow("REDACTED");

    const pages = [1, 2, 3, 4].map((index) => ({
      path: `wiki/system-network/proxy-dns/exp-${index}.md`,
      action: "create",
      type: "experience",
      title: `经验 ${index}`,
      reuse_reason: "独立可复用经验",
    }));
    let caught: unknown;
    try {
      parseAnalysisPagePlan(JSON.stringify({ pages }));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PagePlanReviewRequiredError);
    expect((caught as PagePlanReviewRequiredError).plan.pages).toHaveLength(4);
  });

  it("enforces approved plan paths in assertBlocksMatchApprovedPlan", () => {
    const blocks = new Map([["wiki/system-network/proxy-dns/extra.md", "---\ntitle: Extra\n---\n"]]);
    const approved = JSON.stringify({
      changes: [{ path: "wiki/system-network/proxy-dns/allowed.md", action: "create" }],
    });
    expect(() => assertBlocksMatchApprovedPlan(blocks, approved)).toThrow("未包含在已批准计划中");
  });

  it("repairs unescaped double quotes in long 2.8KB analysis summary", () => {
    const longPrefix = "诊断背景：".repeat(350);
    const raw = `${longPrefix}\n\n\`\`\`json\n{\n  "summary": "汇总 "wiki 页面写入探针的清理顺序" 与 "超时预算" 两个问题",\n  "pages": [\n    {\n      "path": "wiki/system-network/reverse-proxy-diagnostics/probe-order.md",\n      "action": "create",\n      "type": "experience",\n      "title": "探针清理顺序",\n      "reuse_reason": "含 "probe" 场景可复用",\n      "relations": [],\n    },\n  ]\n}\n\`\`\``;
    const plan = parseAnalysisPagePlan(raw);
    expect(plan.summary).toContain('"wiki 页面写入探针的清理顺序"');
    expect(plan.pages).toHaveLength(1);
    expect(plan.pages[0]?.path).toBe("wiki/system-network/reverse-proxy-diagnostics/probe-order.md");
  });

  it("still rejects completely unrecoverable invalid JSON", () => {
    expect(() => parseAnalysisPagePlan("```json\n{not-json-at-all\n```")).toThrow("analysis page plan is invalid JSON");
  });

  it("detects page/concept thresholds and creates proposed/approved 2-level folders idempotently", async () => {
    const created: Array<{ path: string; display_name?: string }> = [];
    const existing = new Set<string>();
    const fakeDb = {
      listFolders: async () => [...existing].map((p) => ({ path: p, display_name: p, description: "", sort_order: 0 })),
      createFolder: async (f: { path: string; display_name?: string }) => {
        existing.add(f.path);
        created.push(f);
      },
    } as unknown as import("../store/interfaces.js").Store;

    await ensureProposedFolders(fakeDb, [
      { path: "dev-tools/grepom", display_name: "grepom", description: "grepom docs" },
    ]);
    expect(created.map((c) => c.path)).toEqual(["dev-tools", "dev-tools/grepom"]);

    await ensureApprovedPlanFolders(
      fakeDb,
      JSON.stringify({
        changes: [{ path: "wiki/git-operations/branch-audit/reset.md", action: "create" }],
      }),
    );
    expect(existing.has("git-operations")).toBe(true);
    expect(existing.has("git-operations/branch-audit")).toBe(true);

    const parsed = parseAnalysisPagePlan(validPlan, { enforceReviewThreshold: false });
    expect(detectPagePlanThresholdIssue(parsed)).toBeNull();
  });

  it("includes existing document_id when create target already exists in store", async () => {
    const parsed = parseAnalysisPagePlan(validPlan);
    const db = {
      getDocumentByRelativePath: async () => ({ id: "doc-existing-123" }),
    } as unknown as Store;
    await expect(validateAnalysisPagePlanAgainstStore(parsed, db)).rejects.toThrow("document_id=doc-existing-123");
  });
});
