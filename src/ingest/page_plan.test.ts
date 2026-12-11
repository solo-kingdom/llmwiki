import { describe, expect, it } from "vitest";
import {
  GenerationPlanMismatchError,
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
    expect(() => assertGenerationMatchesPagePlan(wrongPath, plan)).toThrow(GenerationPlanMismatchError);
    expect(() => assertGenerationMatchesPagePlan(wrongPath, plan)).toThrow("未包含在 page plan");

    const wrongType = new Map([[plan.pages[0]!.path, "---\ntitle: Provider协议错配导致401\ntype: concept\n---\n"]]);
    expect(() => assertGenerationMatchesPagePlan(wrongType, plan)).toThrow(GenerationPlanMismatchError);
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
    expect(() => assertBlocksMatchApprovedPlan(blocks, approved)).toThrow(GenerationPlanMismatchError);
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

  it("supports 2-4 level pyramid proposed_folders and creates all missing ancestors idempotently", async () => {
    const created: Array<{ path: string; display_name?: string; description?: string }> = [];
    const existing = new Set<string>();
    const fakeDb = {
      listFolders: async () => [...existing].map((p) => ({ path: p, display_name: p, description: "", sort_order: 0 })),
      createFolder: async (f: { path: string; display_name?: string; description?: string }) => {
        existing.add(f.path);
        created.push(f);
      },
    } as unknown as Store;

    const plan = parseAnalysisPagePlan(
      JSON.stringify({
        summary: "订单离线链路",
        proposed_folders: [
          {
            path: "commerce/orders/offline-pipeline",
            display_name: "离线同步链路",
            description: "收离线订单同步与聚合；不收在线下单",
          },
        ],
        pages: [
          {
            path: "wiki/commerce/orders/offline-pipeline/order-item.md",
            action: "create",
            type: "entity",
            title: "OrderItem",
            reuse_reason: "订单核心实体",
          },
        ],
      }),
    );
    await ensureProposedFolders(fakeDb, plan.proposed_folders);
    expect(created.map((c) => c.path)).toEqual([
      "commerce",
      "commerce/orders",
      "commerce/orders/offline-pipeline",
    ]);
    expect(created[2]?.display_name).toBe("离线同步链路");

    // Rejects 1-level, 5-level, and legacy type roots
    for (const badPath of ["commerce", "a/b/c/d/e", "entities/orders"]) {
      expect(() =>
        parseAnalysisPagePlan(
          JSON.stringify({
            proposed_folders: [{ path: badPath, display_name: "Bad", description: "desc" }],
            pages: [
              {
                path: "wiki/commerce/orders/order-item.md",
                action: "create",
                type: "entity",
                title: "OrderItem",
                reuse_reason: "实体",
              },
            ],
          }),
        ),
      ).toThrow();
    }
  });

  it("allows up to 8 atomic entities per source and rejects compound/report-style entity titles", () => {
    const eightEntities = Array.from({ length: 8 }, (_, i) => ({
      path: `wiki/commerce/orders/entity-${i + 1}.md`,
      action: "create",
      type: "entity",
      title: `EntityNode${i + 1}`,
      reuse_reason: "独立可复用实体",
    }));
    expect(() => parseAnalysisPagePlan(JSON.stringify({ pages: eightEntities }))).not.toThrow();

    const nineEntities = [
      ...eightEntities,
      {
        path: "wiki/commerce/orders/entity-9.md",
        action: "create",
        type: "entity",
        title: "EntityNode9",
        reuse_reason: "独立可复用实体",
      },
    ];
    expect(() => parseAnalysisPagePlan(JSON.stringify({ pages: nineEntities }))).toThrow(PagePlanReviewRequiredError);

    for (const badTitle of [
      "OrderItem 与 OrderLedger 实体拆分口径",
      "BillingRule / TaxRule",
      "在线订单配置存放位置与结算归属",
    ]) {
      expect(() =>
        parseAnalysisPagePlan(
          JSON.stringify({
            pages: [
              {
                path: "wiki/commerce/orders/bad-entity.md",
                action: "create",
                type: "entity",
                title: badTitle,
                reuse_reason: "测试拦截",
              },
            ],
          }),
        ),
      ).toThrow(/single canonical proper noun/);
    }
  });

  it("includes existing document_id when create target already exists in store", async () => {
    const parsed = parseAnalysisPagePlan(validPlan);
    const db = {
      getDocumentByRelativePath: async () => ({ id: "doc-existing-123" }),
    } as unknown as Store;
    await expect(validateAnalysisPagePlanAgainstStore(parsed, db)).rejects.toThrow("document_id=doc-existing-123");
  });

  it("detects cross-path canonical conflicts against existing store pages with path and document_id", async () => {
    const parsed = parseAnalysisPagePlan(
      JSON.stringify({
        pages: [
          {
            path: "wiki/commerce/order-pipeline/order-item.md",
            action: "create",
            type: "entity",
            title: "OrderItem",
            reuse_reason: "订单实体",
          },
        ],
      }),
    );
    const db = {
      getDocumentByRelativePath: async () => null,
      listDocumentsFiltered: async () => [
        {
          id: "10dec832-4533-4707-a140-28fc0a9956c6",
          filename: "order-item.md",
          title: "OrderItem",
          path: "wiki/commerce/orders/order-item.md",
          relative_path: "wiki/commerce/orders/order-item.md",
          source_kind: "wiki",
        },
      ],
    } as unknown as Store;

    await expect(validateAnalysisPagePlanAgainstStore(parsed, db)).rejects.toThrow(
      /page plan .*wiki\/commerce\/orders\/order-item\.md.*document_id=10dec832-4533-4707-a140-28fc0a9956c6/,
    );
  });

  it("collects all cross-path canonical conflicts in a single validation pass", async () => {
    const parsed = parseAnalysisPagePlan(
      JSON.stringify({
        pages: [
          {
            path: "wiki/commerce/order-pipeline/order-item.md",
            action: "create",
            type: "entity",
            title: "OrderItem",
            reuse_reason: "实体1",
          },
          {
            path: "wiki/commerce/order-pipeline/order-ledger.md",
            action: "create",
            type: "entity",
            title: "OrderLedger",
            reuse_reason: "实体2",
          },
        ],
      }),
    );
    const db = {
      getDocumentByRelativePath: async () => null,
      listDocumentsFiltered: async () => [
        {
          id: "doc-order-1",
          filename: "order-item.md",
          title: "OrderItem",
          path: "wiki/commerce/orders/order-item.md",
          relative_path: "wiki/commerce/orders/order-item.md",
          source_kind: "wiki",
        },
        {
          id: "doc-ledger-2",
          filename: "order-ledger.md",
          title: "OrderLedger",
          path: "wiki/commerce/orders/order-ledger.md",
          relative_path: "wiki/commerce/orders/order-ledger.md",
          source_kind: "wiki",
        },
      ],
    } as unknown as Store;

    let caught: unknown;
    try {
      await validateAnalysisPagePlanAgainstStore(parsed, db);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toMatch(/^page plan /);
    expect(message).toContain("wiki/commerce/orders/order-item.md");
    expect(message).toContain("document_id=doc-order-1");
    expect(message).toContain("wiki/commerce/orders/order-ledger.md");
    expect(message).toContain("document_id=doc-ledger-2");
  });

  it("detects cross-path canonical conflicts between two pages within the same plan", async () => {
    const parsed = parseAnalysisPagePlan(
      JSON.stringify({
        pages: [
          {
            path: "wiki/commerce/orders/order-item.md",
            action: "create",
            type: "entity",
            title: "OrderItem",
            reuse_reason: "实体1",
          },
          {
            path: "wiki/commerce/order-pipeline/order-item.md",
            action: "create",
            type: "entity",
            title: "OrderItem",
            reuse_reason: "实体2",
          },
        ],
      }),
    );
    const db = {
      getDocumentByRelativePath: async () => null,
      listDocumentsFiltered: async () => [],
    } as unknown as Store;

    await expect(validateAnalysisPagePlanAgainstStore(parsed, db)).rejects.toThrow(
      /page plan .*wiki\/commerce\/order-pipeline\/order-item\.md.*wiki\/commerce\/orders\/order-item\.md/,
    );
  });

  it("allows updating an existing canonical page without self-conflict and blocks title collisions", async () => {
    const existingSelf = {
      id: "doc-order-1",
      filename: "order-item.md",
      title: "OrderItem",
      path: "wiki/commerce/orders/order-item.md",
      relative_path: "wiki/commerce/orders/order-item.md",
      source_kind: "wiki",
    };
    const otherExisting = {
      id: "doc-other-2",
      filename: "sku-slot.md",
      title: "SkuSlot",
      path: "wiki/commerce/inventory/sku-slot.md",
      relative_path: "wiki/commerce/inventory/sku-slot.md",
      source_kind: "wiki",
    };
    const db = {
      getDocumentByRelativePath: async (p: string) => (p === existingSelf.relative_path ? existingSelf : null),
      listDocumentsFiltered: async () => [existingSelf, otherExisting],
    } as unknown as Store;

    const validUpdate = parseAnalysisPagePlan(
      JSON.stringify({
        pages: [
          {
            path: "wiki/commerce/orders/order-item.md",
            action: "update",
            type: "entity",
            title: "OrderItem",
            document_id: "doc-order-1",
          },
        ],
      }),
    );
    await expect(validateAnalysisPagePlanAgainstStore(validUpdate, db)).resolves.toBeUndefined();

    const collidingUpdate = parseAnalysisPagePlan(
      JSON.stringify({
        pages: [
          {
            path: "wiki/commerce/orders/order-item.md",
            action: "update",
            type: "entity",
            title: "SkuSlot",
            document_id: "doc-order-1",
          },
        ],
      }),
    );
    await expect(validateAnalysisPagePlanAgainstStore(collidingUpdate, db)).rejects.toThrow(
      /page plan .*wiki\/commerce\/inventory\/sku-slot\.md.*document_id=doc-other-2/,
    );
  });

  it("preserves 1-level ancestor metadata in proposed_folders when covered by a 2-4 level descendant and applies it in ensureProposedFolders", async () => {
    const plan = parseAnalysisPagePlan(
      JSON.stringify({
        summary: "grepom 多仓命令语义",
        proposed_folders: [
          { path: "dev-tools", display_name: "开发工具", description: "收开发工具" },
          { path: "dev-tools/grepom", display_name: "grepom 多仓管理", description: "收 grepom 用法" },
        ],
        pages: [
          {
            path: "wiki/dev-tools/grepom/grepom.md",
            action: "create",
            type: "entity",
            title: "grepom",
            reuse_reason: "多仓管理工具实体",
          },
        ],
      }),
    );
    expect(plan.proposed_folders).toEqual([
      {
        path: "dev-tools",
        display_name: "开发工具",
        description: "收开发工具",
      },
      {
        path: "dev-tools/grepom",
        display_name: "grepom 多仓管理",
        description: "收 grepom 用法",
      },
    ]);

    const created: Array<{ path: string; display_name?: string; description?: string }> = [];
    const fakeDb = {
      listFolders: async () => [],
      createFolder: async (f: { path: string; display_name?: string; description?: string }) => {
        created.push(f);
        return { ...f, display_name: f.display_name ?? "", description: f.description ?? "", sort_order: 0, created_at: "", updated_at: "" };
      },
    } as unknown as Store;

    await ensureProposedFolders(fakeDb, plan.proposed_folders);
    expect(created).toEqual([
      { path: "dev-tools", display_name: "开发工具", description: "收开发工具" },
      { path: "dev-tools/grepom", display_name: "grepom 多仓管理", description: "收 grepom 用法" },
    ]);
  });

  it("ignores string entries in proposed_folders that already exist, but still rejects unknown string entries", () => {
    const existingFolders = new Set([
      "system-network/object-storage-oss",
      "engineering-delivery/config-sync",
    ]);
    const plan = parseAnalysisPagePlan(
      JSON.stringify({
        summary: "已有目录误写成字符串数组",
        proposed_folders: [
          "system-network/object-storage-oss",
          "wiki/engineering-delivery/config-sync",
        ],
        pages: [
          {
            path: "wiki/system-network/object-storage-oss/ali-oss-sdk.md",
            action: "create",
            type: "entity",
            title: "ali-oss",
            reuse_reason: "独立实体",
          },
        ],
      }),
      { existingFolderPaths: existingFolders },
    );
    expect(plan.proposed_folders).toBeUndefined();

    expect(() =>
      parseAnalysisPagePlan(
        JSON.stringify({
          summary: "不存在的新目录写成字符串",
          proposed_folders: ["brand-new/folder"],
          pages: [
            {
              path: "wiki/brand-new/folder/item.md",
              action: "create",
              type: "entity",
              title: "Item",
              reuse_reason: "独立实体",
            },
          ],
        }),
        { existingFolderPaths: existingFolders },
      ),
    ).toThrow("page plan proposed_folders[0] must be an object");
  });

  it("parses fenced analysis JSON prefixed with a stray 'page plan' header line", () => {
    const raw = [
      "已完成检索，现给出 page plan。",
      "",
      "```json",
      "page plan",
      JSON.stringify({
        summary: "追加内网 DNS 解析失败案例",
        proposed_folders: [],
        pages: [
          {
            path: "wiki/system-network/tls-dns-edge/internal-dns-failure.md",
            action: "create",
            type: "experience",
            title: "内网 *.internal 域名解析失败",
            reuse_reason: "独立故障域",
          },
        ],
      }),
      "```",
    ].join("\n");
    const plan = parseAnalysisPagePlan(raw);
    expect(plan.pages).toHaveLength(1);
    expect(plan.pages[0]?.path).toBe("wiki/system-network/tls-dns-edge/internal-dns-failure.md");
  });
});
