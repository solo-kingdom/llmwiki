import { describe, expect, it, vi } from "vitest";
import { buildReopenedDocument } from "./archive.js";
import { buildRootOverviewData } from "./folder_overview.js";
import { rewriteReferenceEntryRawText } from "./link_rewriter.js";
import { lintDocuments, lintPages, type LintPageInput } from "./lint.js";
import {
  LINT_CODE_DEAD_LINK,
  LINT_CODE_EXPERIENCE_STATUS_INVALID,
  LINT_CODE_MIRROR_DANGLING_LINK,
  LINT_CODE_MIRROR_FLOW_DANGLING_REF,
  LINT_CODE_MIRROR_VERIFICATION_OVERDUE,
} from "./lint_types.js";
import { extractBlueprintLinks, isBlueprintLinkTarget, ReferenceParser } from "./references.js";
import { parseAnalysisPagePlan } from "../ingest/page_plan.js";
import { Pipeline } from "../ingest/pipeline.js";
import { composeSystemPrompt } from "../ingest/prompts.js";
import {
  downgradeUnresolvedInternalLinks,
  findCrossSpaceInternalLinks,
} from "../promote/sanitize.js";
import type { IngestRunner } from "../harness/ingest_runner.js";
import type { Store } from "../store/interfaces.js";
import type { Document, MirrorItem, MirrorItemSummary, Space, WikiFolderWithCounts } from "../store/types.js";

function makePage(relPath: string, content: string, extra: Partial<LintPageInput> = {}): LintPageInput {
  return {
    relPath,
    absPath: relPath,
    subdir: relPath.split("/")[1] ?? "",
    inTypedSubdir: false,
    isSystem: false,
    isMisplaced: false,
    content,
    ...extra,
  };
}

describe("S3.1 [[blueprint:...]] link extraction & ReferenceParser isolation", () => {
  it("extracts [[blueprint:...]] and [[mirror:...]] outside code fences and inline code", () => {
    const md = [
      "主体定义见 [[blueprint:entities/order]] 与 [[blueprint:configs/rate-limit|限流配置]]。",
      "兼容旧写法 [[mirror:flows/checkout-flow|下单链路]]。",
      "行内示例 `[[blueprint:entities/ignored-inline]]` 不提取。",
      "```markdown",
      "[[blueprint:entities/ignored-fence]]",
      "```",
      "~~~md",
      "[[mirror:enums/ignored-tilde]]",
      "~~~",
    ].join("\n");

    const links = extractBlueprintLinks(md);
    expect(links).toEqual([
      {
        category: "entities",
        slug: "order",
        label: "entities/order",
        raw: "[[blueprint:entities/order]]",
      },
      {
        category: "configs",
        slug: "rate-limit",
        label: "限流配置",
        raw: "[[blueprint:configs/rate-limit|限流配置]]",
      },
      {
        category: "flows",
        slug: "checkout-flow",
        label: "下单链路",
        raw: "[[mirror:flows/checkout-flow|下单链路]]",
      },
    ]);
    expect(isBlueprintLinkTarget("blueprint:entities/order")).toBe(true);
    expect(isBlueprintLinkTarget("mirror:flows/checkout")).toBe(true);
    expect(isBlueprintLinkTarget("engineering/guide")).toBe(false);
  });

  it("skips blueprint/mirror targets and fenced code blocks in ReferenceParser", () => {
    const parser = new ReferenceParser([
      { id: "d1", filename: "order.md", title: "Order", path: "/wiki/trade/" },
    ]);
    const refs = parser.parseReferences(
      [
        "参考 [[blueprint:entities/order]] 与 [[mirror:flows/order]]。",
        "```md",
        "[[order]]",
        "```",
        "正文引用 [[trade/order]]。",
      ].join("\n"),
      "/wiki/trade/guide.md",
    );
    expect(refs).toEqual([{ targetPath: "d1", refType: "links_to", page: null }]);
  });
});

describe("S3.1 Ingest blueprint awareness & anti-double-write", () => {
  it("injects anti-double-write contract when mirrorEnabled is true and parses optional mirror_refs", () => {
    const zhWithMirror = composeSystemPrompt("generation", {
      docLang: "zh",
      policies: { structurePolicyMode: "enforce", mirrorEnabled: true },
    });
    expect(zhWithMirror).toContain("三域防双写契约");
    expect(zhWithMirror).toContain("[[blueprint:<category>/<slug>]]");

    const enWithMirror = composeSystemPrompt("analysis", {
      docLang: "en",
      policies: { structurePolicyMode: "enforce", mirrorEnabled: true },
    });
    expect(enWithMirror).toContain("Three-Domain Anti-Double-Write Contract");
    expect(enWithMirror).toContain("mirror_refs");

    const withoutMirror = composeSystemPrompt("generation", {
      docLang: "zh",
      policies: { structurePolicyMode: "enforce", mirrorEnabled: false },
    });
    expect(withoutMirror).not.toContain("三域防双写契约");

    const plan = parseAnalysisPagePlan(
      JSON.stringify({
        summary: "记录订单超时排查经验",
        pages: [
          {
            path: "wiki/trade/checkout/order-timeout-pitfall.md",
            action: "create",
            type: "experience",
            title: "订单超时排查",
            reuse_reason: "新增独立故障经验",
            relations: [],
            mirror_refs: [
              "[[blueprint:entities/order|订单]]",
              "mirror:configs/timeout",
              "entities/order",
              "invalid-no-slash",
            ],
          },
        ],
      }),
    );
    expect(plan.pages[0]?.mirror_refs).toEqual(["entities/order", "configs/timeout"]);
  });

  it("injects related Mirror subset into analyze, generatePlan, and generate prompts when space mirror_enabled=true", async () => {
    const seenPrompts: Array<{ step: string; systemPrompt: string; userPrompt: string }> = [];
    const runner: IngestRunner = {
      kind: "harnix",
      runTextTurn: vi.fn(async (req) => {
        seenPrompts.push({ step: req.step, systemPrompt: req.systemPrompt, userPrompt: req.userPrompt });
        if (req.step === "analysis") {
          return {
            text: [
              "```json",
              JSON.stringify({
                summary: "更新订单结算说明",
                pages: [
                  {
                    path: "wiki/trade/checkout/order-guide.md",
                    action: "create",
                    type: "concept",
                    title: "订单结算指南",
                    reuse_reason: "新建结算说明",
                    relations: [],
                    mirror_refs: ["entities/order"],
                  },
                ],
              }),
              "```",
            ].join("\n"),
          };
        }
        if (req.step === "plan") {
          return {
            text: [
              "计划说明",
              "```json",
              JSON.stringify({
                summary: "计划",
                actions: [{ action: "create", path: "wiki/trade/checkout/order-guide.md", rationale: "r" }],
              }),
              "```",
            ].join("\n"),
          };
        }
        return {
          text: [
            "---FILE: wiki/trade/checkout/order-guide.md",
            "---",
            "title: 订单结算指南",
            "type: concept",
            "date: 2026-12-12",
            "confidence: medium",
            "description: 订单结算流程解读",
            "tags: [trade]",
            "---",
            "# 订单结算指南",
            "",
            "字段定义见 [[blueprint:entities/order]]。",
            "---END FILE---",
          ].join("\n"),
        };
      }),
      runStep: vi.fn(async (req) => {
        seenPrompts.push({ step: req.step, systemPrompt: req.systemPrompt, userPrompt: req.userPrompt });
        return { text: "" };
      }),
    };

    const space: Space = {
      id: "default",
      name: "Default",
      description: "",
      kind: "shared",
      visibility: "private",
      allow_public: false,
      owner_user_id: null,
      purpose: "",
      rules: "",
      prompts_step_appends: "",
      rules_supplement: "",
      structure_policy_mode: "legacy",
      open_auto_folder_domains: null,
      ingest_review_mode: "skip",
      archive_default_sync_policy: "manual",
      doc_language: "zh",
      mirror_enabled: true,
      storage_config: {},
      redaction_terms: [],
      notify_policy: "full",
      sort_order: 0,
      archived_at: "",
      created_at: "",
      updated_at: "",
    };

    const docsByPath = new Map<string, Document>();
    const store = {
      spaceId: "default",
      getSpace: vi.fn(async () => space),
      getConfig: vi.fn(async () => ""),
      listFolders: vi.fn(async () => []),
      listDocumentsFiltered: vi.fn(async () => [...docsByPath.values()]),
      getDocumentByRelativePath: vi.fn(async (p: string) => docsByPath.get(p) ?? null),
      applyChangeSet: vi.fn(async (_cs, writes) => {
        for (const w of writes) {
          if (w.document) docsByPath.set(w.relative_path, { ...w.document, id: w.document.id || "doc-1" });
        }
      }),
      replaceReferenceEntriesInTx: vi.fn(async () => undefined),
      replaceReferencesInTx: vi.fn(async () => undefined),
      listReferenceEntries: vi.fn(async () => []),
      searchMirrorItems: vi.fn(async () => [
        {
          item_id: "m-order",
          space_id: "default",
          category: "entities" as const,
          folder_path: "trade",
          slug: "order",
          title: "订单主表 Order",
          subtitle: "交易核心实体",
          plain: "包含 order_id, amount, status 字段",
          status: "verified" as const,
          tags: ["trade"],
          snippet: "order_id",
          score: 0.95,
          match_type: "keyword" as const,
        },
      ]),
      getMirrorItemBySlug: vi.fn(async () => ({
        id: "m-order",
        space_id: "default",
        category: "entities" as const,
        folder_path: "trade",
        slug: "order",
        title: "订单主表 Order",
        subtitle: "",
        plain: "",
        aliases: [],
        source_ref: "",
        status: "verified" as const,
        verified_at: "",
        tags: [],
        parent_flow_id: null,
        sort_order: 0,
        payload: {},
        markdown_body: "",
        version: 1,
        created_at: "",
        updated_at: "",
      })),
      syncWikiDocumentBlueprintLinks: vi.fn(async () => ({ added: 1, removed: 0 })),
      close: vi.fn(async () => undefined),
    } as unknown as Store;

    const pipeline = new Pipeline("", store, runner);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    pipeline.setDocLanguage("zh");

    const source = {
      canonicalPath: "order-notes.md",
      content: Buffer.from("订单结算时需校验 Order 主表状态。", "utf8"),
      kind: "text" as const,
    };

    const written = await pipeline.ingestNormalized(source);
    expect(written).toEqual(["wiki/trade/checkout/order-guide.md"]);
    const analysisCall = seenPrompts.find((p) => p.step === "analysis");
    const generationCall = seenPrompts.find((p) => p.step === "generation");
    expect(analysisCall?.systemPrompt).toContain("三域防双写契约");
    expect(analysisCall?.userPrompt).toContain("相关蓝图资产");
    expect(analysisCall?.userPrompt).toContain("entities/order");
    expect(generationCall?.userPrompt).toContain("相关蓝图资产");
    expect(store.syncWikiDocumentBlueprintLinks).toHaveBeenCalledWith(
      "doc-1",
      ["m-order"],
      { relation: "documented_by", note: "auto:wikilink" },
    );

    seenPrompts.length = 0;
    docsByPath.clear();
    await pipeline.planOnly(source, "");
    const planCall = seenPrompts.find((p) => p.step === "plan");
    expect(planCall?.userPrompt).toContain("相关蓝图资产");
    expect(planCall?.userPrompt).toContain("entities/order");
  });
});

describe("S3.2 rewriteReferenceEntryRawText", () => {
  it("rewrites moved paths in bare paths, wiki-prefixed paths, and wikilinks", () => {
    const rewrites = [{ oldRelPath: "wiki/old-dir/guide.md", newRelPath: "wiki/new-dir/guide.md" }];
    expect(rewriteReferenceEntryRawText("old-dir/guide.md", rewrites)).toEqual({
      rawText: "new-dir/guide.md",
      changed: true,
    });
    expect(rewriteReferenceEntryRawText("wiki/old-dir/guide", rewrites)).toEqual({
      rawText: "wiki/new-dir/guide",
      changed: true,
    });
    expect(rewriteReferenceEntryRawText("[[old-dir/guide|指南]]", rewrites)).toEqual({
      rawText: "[[new-dir/guide|指南]]",
      changed: true,
    });
    expect(rewriteReferenceEntryRawText("other/page.md", rewrites)).toEqual({
      rawText: "other/page.md",
      changed: false,
    });
  });
});

describe("S3.3 Three-domain Lint, folder_overview, archive reopen, and promote link checks", () => {
  it("skips fenced code blocks, reports unresolved referenceEntries, and flags dangling [[blueprint:...]] links", () => {
    const pages: LintPageInput[] = [
      makePage(
        "wiki/engineering/search/guide.md",
        [
          "---",
          "title: 检索指南",
          "type: concept",
          "date: 2026-12-01",
          "confidence: medium",
          "description: 检索说明",
          "---",
          "# 检索指南",
          "",
          "```md",
          "示例死链 [[not-a-real-page]] 与 [假链接](missing/file.md)",
          "```",
          "~~~markdown",
          "另一个示例 [[tilde-fence-missing]]",
          "~~~",
          "有效蓝图 [[blueprint:entities/order]] 与缺失蓝图 [[blueprint:entities/ghost]]。",
        ].join("\n"),
        {
          referenceEntries: [
            {
              kind: "related",
              rawText: "engineering/search/deleted-peer.md",
              targetDocumentId: "",
              annotation: "",
              position: 0,
              targetTitle: "",
              targetPath: "",
              targetFilename: "",
            },
          ],
        },
      ),
    ];

    const report = lintPages(pages, {
      today: "2026-12-12",
      mirrorSlugKeys: new Set(["entities/order"]),
    });

    const deadLinks = report.issues.filter((i) => i.code === LINT_CODE_DEAD_LINK);
    expect(deadLinks).toHaveLength(1);
    expect(deadLinks[0]?.message).toContain("engineering/search/deleted-peer.md");
    expect(deadLinks.some((i) => i.message.includes("not-a-real-page"))).toBe(false);
    expect(deadLinks.some((i) => i.message.includes("tilde-fence-missing"))).toBe(false);

    const danglingBp = report.issues.filter((i) => i.code === LINT_CODE_MIRROR_DANGLING_LINK);
    expect(danglingBp).toHaveLength(1);
    expect(danglingBp[0]?.severity).toBe("error");
    expect(danglingBp[0]?.message).toContain("[[blueprint:entities/ghost]]");
  });

  it("emits mirror_dangling_link, mirror_verification_overdue, and mirror_flow_dangling_ref in lintDocuments", async () => {
    const mirrorItems: MirrorItemSummary[] = [
      {
        id: "m-overdue",
        space_id: "default",
        category: "entities",
        folder_path: "trade",
        slug: "order",
        title: "订单实体",
        subtitle: "",
        plain: "",
        aliases: [],
        source_ref: "",
        status: "verified",
        verified_at: "2026-08-01",
        tags: [],
        parent_flow_id: null,
        sort_order: 0,
        version: 1,
        created_at: "2026-08-01 00:00:00",
        updated_at: "2026-08-01 00:00:00",
      },
      {
        id: "m-stale-draft",
        space_id: "default",
        category: "configs",
        folder_path: "trade",
        slug: "legacy-flag",
        title: "旧开关配置",
        subtitle: "",
        plain: "",
        aliases: [],
        source_ref: "",
        status: "draft",
        verified_at: "",
        tags: [],
        parent_flow_id: null,
        sort_order: 0,
        version: 1,
        created_at: "2026-10-01 00:00:00",
        updated_at: "2026-10-01 00:00:00",
      },
      {
        id: "m-flow",
        space_id: "default",
        category: "flows",
        folder_path: "",
        slug: "checkout-flow",
        title: "下单主流程",
        subtitle: "",
        plain: "",
        aliases: [],
        source_ref: "",
        status: "verified",
        verified_at: "2026-12-01",
        tags: [],
        parent_flow_id: null,
        sort_order: 0,
        version: 1,
        created_at: "2026-12-01 00:00:00",
        updated_at: "2026-12-01 00:00:00",
      },
    ];

    const fullFlow: MirrorItem = {
      ...mirrorItems[2]!,
      payload: {
        spec: {
          meta: { title: "下单主流程" },
          nodes: [
            { id: "n1", entity: "订单", refItemId: "m-overdue" },
            { id: "n2", entity: "已删配置", refItemId: "m-deleted-item" },
          ],
          edges: [],
          configs: {
            missing_cfg: { title: "缺失配置", refItemId: "m-missing-cfg" },
          },
          concepts: [],
        },
      },
      markdown_body: "",
    };

    const store = {
      spaceId: "default",
      listDocumentsWithContent: vi.fn(async () => []),
      listFolders: vi.fn(async () => []),
      listArchiveFolders: vi.fn(async () => []),
      listArchiveFiles: vi.fn(async () => []),
      getConfig: vi.fn(async () => ""),
      getSpace: vi.fn(async () => ({
        id: "default",
        mirror_enabled: true,
        structure_policy_mode: "legacy",
        redaction_terms: [],
      })),
      listMirrorFolders: vi.fn(async () => []),
      listMirrorItems: vi.fn(async () => mirrorItems),
      batchGetMirrorItems: vi.fn(async () => [fullFlow]),
      listMirrorDeadLinks: vi.fn(async () => [
        {
          id: "link-dead",
          source_item_id: "m-flow",
          source_category: "flows" as const,
          source_slug: "checkout-flow",
          source_title: "下单主流程",
          target_type: "wiki_document" as const,
          target_id: "doc-archived-or-deleted",
          relation: "documented_by",
          auto_derived: false,
        },
      ]),
    } as unknown as Store;

    const report = await lintDocuments(store, { today: "2026-12-12" });
    expect(
      report.issues.some(
        (i) => i.code === LINT_CODE_MIRROR_DANGLING_LINK && i.severity === "error" && i.path === "mirror/flows/checkout-flow",
      ),
    ).toBe(true);
    expect(
      report.issues.filter((i) => i.code === LINT_CODE_MIRROR_VERIFICATION_OVERDUE),
    ).toHaveLength(2);
    const flowDangling = report.issues.filter((i) => i.code === LINT_CODE_MIRROR_FLOW_DANGLING_REF);
    expect(flowDangling).toHaveLength(2);
    expect(flowDangling.every((i) => i.severity === "warning")).toBe(true);
  });

  it("ignores all legacy type roots in folder_overview buildRootOverviewData", () => {
    const mkFolder = (p: string): WikiFolderWithCounts => ({
      path: p,
      display_name: p,
      description: "",
      sort_order: 0,
      created_at: "",
      updated_at: "",
      direct_count: 1,
      total_count: 1,
    });
    const overview = buildRootOverviewData(
      [
        mkFolder("engineering"),
        mkFolder("synthesis"),
        mkFolder("comparisons"),
        mkFolder("queries"),
        mkFolder("experiences"),
        mkFolder("ledgers"),
        mkFolder("concepts"),
        mkFolder("entities"),
        mkFolder("devices"),
        mkFolder("sources"),
        mkFolder("templates"),
      ],
      [],
      "zh",
    );
    expect(overview.domains.map((d) => d.path)).toEqual(["engineering"]);
  });

  it("restores deprecated experience page status to active on reopen without lint errors", () => {
    const archivedExp: Document = {
      id: "doc-exp",
      user_id: "u1",
      filename: "timeout-pitfall.md",
      title: "超时踩坑",
      path: "/wiki/engineering/network/",
      relative_path: "wiki/engineering/network/timeout-pitfall.md",
      source_kind: "wiki",
      file_type: "md",
      file_size: 200,
      document_number: 1,
      status: "ready",
      page_count: 1,
      content: [
        "---",
        "title: 超时踩坑",
        "type: experience",
        "kind: pitfall",
        "status: deprecated",
        "confidence: medium",
        "date: 2026-10-01",
        "description: 连接池超时踩坑",
        "symptoms: [timeout]",
        "archived_at: 2026-11-01",
        "archive_reason: superseded",
        "---",
        "# 超时踩坑",
        "",
        "排查步骤。",
      ].join("\n"),
      tags: ["network"],
      date: "2026-10-01",
      metadata: "{}",
      error_message: "",
      version: 2,
      parser: "md",
      content_hash: "",
      stale_since: "",
      highlights: "[]",
      created_at: "",
      updated_at: "",
      page_type: "experience",
      page_status: "deprecated",
      archived_at: "2026-11-01",
      archive_reason: "superseded",
    };

    const reopened = buildReopenedDocument(archivedExp, { date: "2026-12-12", reason: "再次出现" });
    expect(reopened.archived_at).toBe("");
    expect(reopened.page_status).toBe("active");
    expect(reopened.content).toContain("status: active");

    const lintReport = lintPages([makePage(reopened.relative_path, reopened.content)], {
      today: "2026-12-12",
    });
    expect(lintReport.issues.some((i) => i.code === LINT_CODE_EXPERIENCE_STATUS_INVALID)).toBe(false);
  });

  it("detects cross-space internal links and downgrades unresolved links to plain text", () => {
    const targetParser = new ReferenceParser([
      { id: "t1", filename: "shared-guide.md", title: "共享指南", path: "/wiki/shared/" },
    ]);
    const content = [
      "参考 [[shared/shared-guide|共享指南]]、[[private/internal-runbook|内部手册]]、",
      "[[blueprint:entities/order|订单实体]] 与 [私有文档](private/secret.md)。",
      "```md",
      "[[private/in-code-block]]",
      "```",
    ].join("\n");

    const warnings = findCrossSpaceInternalLinks(content, "wiki/shared/doc.md", targetParser);
    expect(warnings.map((w) => w.target)).toEqual([
      "private/internal-runbook",
      "blueprint:entities/order",
      "private/secret.md",
    ]);

    const downgraded = downgradeUnresolvedInternalLinks(
      content,
      new Set(warnings.map((w) => w.raw)),
    );
    expect(downgraded).toContain("[[shared/shared-guide|共享指南]]");
    expect(downgraded).toContain("内部手册");
    expect(downgraded).not.toContain("[[private/internal-runbook");
    expect(downgraded).toContain("订单实体");
    expect(downgraded).not.toContain("[[blueprint:entities/order");
    expect(downgraded).toContain("私有文档");
    expect(downgraded).not.toContain("(private/secret.md)");
    expect(downgraded).toContain("[[private/in-code-block]]");
  });
});
