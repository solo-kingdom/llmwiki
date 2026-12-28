import { describe, expect, it } from "vitest";
import {
  extractFirstMarkdownH1,
  extractLinkTargets,
  lintDocuments,
  lintPages,
  resolveWikiTarget,
  type LintPageInput,
} from "./lint.js";
import {
  LINT_CODE_AMBIGUOUS_LINK,
  LINT_CODE_ARCHIVE_METADATA_INVALID,
  LINT_CODE_ARCHIVED_REFERENCE,
  LINT_CODE_CONFIDENCE_INVALID,
  LINT_CODE_CONFIDENCE_MISSING,
  LINT_CODE_DATE_INVALID,
  LINT_CODE_DEAD_LINK,
  LINT_CODE_EXPERIENCE_STATUS_INVALID,
  LINT_CODE_KIND_INVALID,
  LINT_CODE_MISSING_FRONTMATTER,
  LINT_CODE_ORPHAN_PAGE,
  LINT_CODE_PATTERN_INSTANCES_INSUFFICIENT,
  LINT_CODE_REVIEW_OVERDUE,
  LINT_CODE_SOURCE_INVALID,
  LINT_CODE_SOURCES_MISSING,
  LINT_CODE_SYMPTOMS_MISSING,
  LINT_CODE_VERIFICATION_MISSING,
} from "./lint_types.js";

const linkIndex = new Map<string, string>([
  ["wiki/entities/adam_foroughi.md", "wiki/entities/Adam_Foroughi.md"],
  ["wiki/entities/adam_foroughi", "wiki/entities/Adam_Foroughi.md"],
  ["adam_foroughi", "wiki/entities/Adam_Foroughi.md"],
  ["wiki/concepts/a_player文化.md", "wiki/concepts/A_Player文化.md"],
  ["wiki/concepts/a_player文化", "wiki/concepts/A_Player文化.md"],
  ["a_player文化", "wiki/concepts/A_Player文化.md"],
]);

describe("lint link targets", () => {
  it("strips the escaped pipe from generated index links", () => {
    expect(
      extractLinkTargets("[[entities/Adam_Foroughi\\|Adam Foroughi]]", "wiki/index.md"),
    ).toEqual(["entities/Adam_Foroughi"]);
  });

  it("resolves space/underscore variants to the canonical page path", () => {
    expect(resolveWikiTarget(linkIndex, "Adam Foroughi")).toBe("wiki/entities/Adam_Foroughi.md");
    expect(resolveWikiTarget(linkIndex, "entities/Adam Foroughi")).toBe("wiki/entities/Adam_Foroughi.md");
    expect(resolveWikiTarget(linkIndex, "concepts/A Player文化")).toBe("wiki/concepts/A_Player文化.md");
  });
});

function page(relPath: string, content: string, extra: Partial<LintPageInput> = {}): LintPageInput {
  const subdir = relPath.split("/")[1] ?? "";
  return {
    relPath,
    absPath: relPath,
    subdir,
    inTypedSubdir: true,
    isSystem: false,
    isMisplaced: false,
    content,
    ...extra,
  };
}

describe("lintPages wiki-data rules", () => {
  it("detects confidence, verification, date, kind, and experience status errors", () => {
    const pages: LintPageInput[] = [
      page(
        "wiki/experiences/bad-exp.md",
        [
          "---",
          "title: Bad Exp",
          "type: experience",
          "kind: unknown",
          "status: broken",
          "confidence: super",
          "date: 2026-02-30",
          "---",
          "Body",
        ].join("\n"),
      ),
      page(
        "wiki/experiences/high-unverified.md",
        [
          "---",
          "title: High Unverified",
          "type: experience",
          "kind: pitfall",
          "status: validated",
          "confidence: high",
          "date: 2026-11-20",
          "---",
          "Body",
        ].join("\n"),
      ),
      page(
        "wiki/ledgers/missing-status.md",
        ["---", "title: Ledger No Status", "type: ledger", "confidence: medium", "date: 2026-11-20", "---", "Body"].join(
          "\n",
        ),
      ),
    ];

    const report = lintPages(pages, { today: "2026-11-25" });
    const codes = report.issues.map((i) => i.code);
    expect(codes).toContain(LINT_CODE_KIND_INVALID);
    expect(codes).toContain(LINT_CODE_EXPERIENCE_STATUS_INVALID);
    expect(codes).toContain(LINT_CODE_CONFIDENCE_INVALID);
    expect(codes).toContain(LINT_CODE_DATE_INVALID);
    expect(codes).toContain(LINT_CODE_VERIFICATION_MISSING);
    expect(codes).toContain(LINT_CODE_MISSING_FRONTMATTER);
    expect(codes).toContain(LINT_CODE_SYMPTOMS_MISSING);
  });

  it("treats legacy pages missing confidence as warning (not error) and checks overdue/pattern/archive", () => {
    const pages: LintPageInput[] = [
      page(
        "wiki/concepts/legacy.md",
        ["---", "title: Legacy", "type: concept", "date: 2026-10-01", "description: legacy", "---", "[[pitfall-1]] [[old]]"].join("\n"),
        {
          referenceEntries: [
            {
              kind: "source",
              rawText: "src.md",
              targetDocumentId: "s1",
              annotation: "",
              position: 0,
              targetTitle: "Src",
              targetPath: "/wiki/sources/",
              targetFilename: "src.md",
            },
          ],
        },
      ),
      page(
        "wiki/experiences/pitfall-1.md",
        [
          "---",
          "title: Pitfall 1",
          "type: experience",
          "kind: pitfall",
          "status: validated",
          "confidence: high",
          "date: 2026-11-01",
          "last_verified: 2026-11-01",
          "review_after: 2026-11-10",
          "symptoms: [timeout]",
          "sources: [src.md]",
          "description: d",
          "---",
          "Body",
        ].join("\n"),
      ),
      page(
        "wiki/experiences/pattern-1.md",
        [
          "---",
          "title: Pattern 1",
          "type: experience",
          "kind: pattern",
          "status: draft",
          "confidence: medium",
          "date: 2026-11-20",
          "symptoms: [timeout]",
          "related: [pitfall-1]",
          "sources: [src.md]",
          "description: d",
          "---",
          "Body",
        ].join("\n"),
      ),
      page(
        "wiki/concepts/old.md",
        [
          "---",
          "title: Old",
          "type: concept",
          "confidence: medium",
          "date: 2026-11-01",
          "archived_at: 2026-11-15",
          "archive_reason: superseded",
          "sources: [src.md]",
          "description: old",
          "---",
          "[[orphan-target]]",
        ].join("\n"),
      ),
      page(
        "wiki/concepts/orphan-target.md",
        [
          "---",
          "title: Orphan Target",
          "type: concept",
          "confidence: medium",
          "date: 2026-11-01",
          "sources: [src.md]",
          "description: only linked from archived",
          "---",
          "Body",
        ].join("\n"),
      ),
      page(
        "wiki/sources/src.md",
        [
          "---",
          "title: Src",
          "type: source",
          "confidence: high",
          "last_verified: 2026-11-01",
          "origin: user-input",
          "captured_at: 2026-11-01",
          "date: 2026-11-01",
          "description: src",
          "---",
          "Summary",
        ].join("\n"),
      ),
    ];

    const report = lintPages(pages, { today: "2026-11-25" });
    const errors = report.issues.filter((i) => i.severity === "error");
    expect(errors).toEqual([]);

    const warnings = report.issues.filter((i) => i.severity === "warning");
    expect(warnings.some((w) => w.code === LINT_CODE_CONFIDENCE_MISSING && w.path === "wiki/concepts/legacy.md")).toBe(
      true,
    );
    expect(warnings.some((w) => w.code === LINT_CODE_REVIEW_OVERDUE)).toBe(false);
    expect(
      warnings.some(
        (w) => w.code === LINT_CODE_PATTERN_INSTANCES_INSUFFICIENT && w.path === "wiki/experiences/pattern-1.md",
      ),
    ).toBe(true);
    expect(warnings.some((w) => w.code === LINT_CODE_ARCHIVED_REFERENCE && w.path === "wiki/concepts/legacy.md")).toBe(
      true,
    );
    expect(warnings.some((w) => w.code === LINT_CODE_ORPHAN_PAGE && w.path === "wiki/concepts/orphan-target.md")).toBe(
      true,
    );

    expect(report.stats).toMatchObject({
      active: 5,
      archived: 1,
      draft: 1,
      validated: 1,
      deprecated: 0,
      review_overdue: 0,
    });
  });

  it("detects archive metadata errors and ambiguous links", () => {
    const pages: LintPageInput[] = [
      page(
        "wiki/A/dup.md",
        ["---", "title: Same", "type: concept", "confidence: medium", "date: 2026-11-20", "archive_reason: no-date", "---", "[[Same]]"].join(
          "\n",
        ),
      ),
      page(
        "wiki/B/dup.md",
        ["---", "title: Same", "type: concept", "confidence: medium", "date: 2026-11-20", "---", "Body"].join("\n"),
      ),
    ];
    const report = lintPages(pages, { today: "2026-11-25" });
    expect(report.issues.some((i) => i.code === LINT_CODE_ARCHIVE_METADATA_INVALID)).toBe(true);
    expect(report.issues.some((i) => i.code === LINT_CODE_AMBIGUOUS_LINK)).toBe(true);
  });
});


describe("lintPages pyramid structure", () => {
  it("detects global title, filename and alias duplicates across folders", () => {
    const pages = [
      page("wiki/A/组/MiniMax.md", "---\ntitle: MiniMax\ntype: entity\n---\n# MiniMax\n"),
      page("wiki/B/组/mini_max.md", "---\ntitle: 另一个对象\ntype: entity\naliases: [Mini Max]\n---\n# 另一个对象\n"),
    ];
    const report = lintPages(pages);
    const issues = report.issues.filter((issue) => issue.code === "global_duplicate_page");
    expect(issues).toHaveLength(2);
    expect(issues.every((issue) => issue.severity === "error")).toBe(true);
  });

  it("checks legacy roots, folder metadata, fanout and unapproved fourth-level folders", () => {
    const pages = [
      page("wiki/concepts/旧页面.md", "---\ntitle: 旧页面\ntype: concept\n---\n# 旧页面\n"),
      page("wiki/系统与网络/代理与DNS/子组/细分/页面.md", "---\ntitle: 页面\ntype: concept\n---\n# 页面\n"),
    ];
    const report = lintPages(pages, {
      structurePolicyMode: "enforce",
      folders: [
        { path: "系统与网络", display_name: "", description: "", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 1 },
        { path: "系统与网络/代理与DNS", display_name: "代理与 DNS", description: "边界", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 1 },
        { path: "系统与网络/代理与DNS/子组", display_name: "子组", description: "边界", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 1 },
        { path: "系统与网络/代理与DNS/子组/细分", display_name: "细分", description: "边界", sort_order: 0, created_at: "", updated_at: "", direct_count: 1, total_count: 1 },
      ],
    });
    expect(report.issues.some((issue) => issue.code === "legacy_type_root" && issue.severity === "error")).toBe(true);
    expect(report.issues.some((issue) => issue.code === "folder_metadata_missing")).toBe(true);
    expect(report.issues.some((issue) => issue.code === "topic_depth_exceeded")).toBe(true);
    expect(report.issues.some((issue) => issue.code === "folder_fanout")).toBe(true);
  });

  it("allows three-level topic folders without topic_depth_exceeded", () => {
    const pages = [
      page("wiki/commerce/order-sync/dataflow/a.md", "---\ntitle: A\ntype: synthesis\n---\n# A\n"),
      page("wiki/commerce/order-sync/dataflow/b.md", "---\ntitle: B\ntype: synthesis\n---\n# B\n"),
      page("wiki/commerce/order-sync/dataflow/c.md", "---\ntitle: C\ntype: synthesis\n---\n# C\n"),
    ];
    const report = lintPages(pages, {
      structurePolicyMode: "enforce",
      folders: [
        { path: "commerce", display_name: "交易域", description: "边界", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 3 },
        { path: "commerce/order-sync", display_name: "订单同步", description: "边界", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 3 },
        { path: "commerce/order-sync/dataflow", display_name: "同步数据流", description: "边界", sort_order: 0, created_at: "", updated_at: "", direct_count: 3, total_count: 3 },
      ],
    });
    expect(report.issues.some((issue) => issue.code === "topic_depth_exceeded")).toBe(false);
  });

  it("checks canonical filenames, title/H1 parity and experience-shaped concepts", () => {
    const report = lintPages([
      page(
        "wiki/产品与项目/llmwiki/Provider_协议.md",
        "---\ntitle: Provider 协议\ntype: concept\n---\n# 不同标题\n\n## 症状\nA\n## 最短判别\nB\n## 根因\nC\n## 验证\nD\n",
      ),
    ]);
    expect(report.issues.some((issue) => issue.code === "filename_noncanonical")).toBe(true);
    expect(report.issues.some((issue) => issue.code === "experience_shape_mismatch")).toBe(true);
  });

  it("allows mixed page types in one topic group", () => {
    const report = lintPages([
      page("wiki/A/组/对象.md", "---\ntitle: 对象\ntype: entity\n---\n# 对象\n"),
      page("wiki/A/组/机制.md", "---\ntitle: 机制\ntype: concept\n---\n# 机制\n"),
      page("wiki/A/组/故障.md", "---\ntitle: 故障\ntype: experience\n---\n# 故障\n"),
    ]);
    expect(report.issues.some((issue) => issue.message.includes("混有"))).toBe(false);
  });

  it("flags bare English slug display_name on wiki folders under report/enforce", () => {
    const pages = [
      page("wiki/ops/tooling/deploy.md", "---\ntitle: 发布工具\ntype: concept\n---\n# 发布工具\n"),
    ];
    const report = lintPages(pages, {
      structurePolicyMode: "enforce",
      folders: [
        { path: "ops", display_name: "ops", description: "边界", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 1 },
        { path: "ops/tooling", display_name: "研发与发布工具链", description: "边界", sort_order: 0, created_at: "", updated_at: "", direct_count: 1, total_count: 1 },
      ],
    });
    expect(
      report.issues.some((issue) => issue.code === "folder_metadata_missing" && issue.path === "wiki/ops"),
    ).toBe(true);
    expect(
      report.issues.some((issue) => issue.code === "folder_metadata_missing" && issue.path === "wiki/ops/tooling"),
    ).toBe(false);
  });

  it("ignores fenced code block headings and inline backticks when checking title vs H1", () => {
    const pages = [
      page(
        "wiki/ops/shell/bsd-sed.md",
        "---\ntitle: BSD sed\ntype: concept\n---\n# BSD `sed`\n\n## 定义\n说明\n",
      ),
      page(
        "wiki/ops/shell/code-fence-only.md",
        "---\ntitle: OpenSpec Archive\ntype: experience\nstatus: validated\nlast_verified: 2026-12-10\nreview_after: 2027-06-10\n---\n```markdown\n# <cap> Specification\n```\n\n## 现象\n说明\n",
      ),
    ];
    expect(extractFirstMarkdownH1(pages[1]!.content)).toBeUndefined();
    const report = lintPages(pages, { structurePolicyMode: "enforce" });
    expect(report.issues.filter((i) => i.code === "filename_noncanonical")).toEqual([]);
  });

  it("verifies archive sources, approves documented 4-level folders, and suppresses small-space fanout noise in lintDocuments", async () => {
    const mockStore = {
      spaceId: "dev",
      getSpace: async () => ({
        id: "dev",
        name: "Dev",
        structure_policy_mode: "enforce",
      }),
      getConfig: async () => "",
      listDocumentsWithContent: async () => [
        {
          id: "d1",
          source_kind: "wiki",
          relative_path: "wiki/ops/diag/err/detail/real-page.md",
          filename: "real-page.md",
          content: [
            "---",
            "title: 真实页面",
            "type: concept",
            "date: 2026-12-10",
            "confidence: medium",
            "description: ok",
            "sources:",
            "  - archive:ops/diag/source-note.md",
            "  - source-note.md",
            "---",
            "# 真实页面",
            "",
            "## 定义",
            "ok",
          ].join("\n"),
        },
        {
          id: "d2",
          source_kind: "wiki",
          relative_path: "wiki/ops/diag/err/detail/missing-archive.md",
          filename: "missing-archive.md",
          content: [
            "---",
            "title: 缺失档案",
            "type: concept",
            "date: 2026-12-10",
            "confidence: medium",
            "description: ok",
            "sources:",
            "  - archive:ops/diag/does-not-exist.md",
            "---",
            "# 缺失档案",
          ].join("\n"),
        },
      ],
      listFolders: async () => [
        { path: "ops", display_name: "运维", description: "收运维", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 2 },
        { path: "ops/diag", display_name: "排障", description: "收排障", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 2 },
        { path: "ops/diag/err", display_name: "错误", description: "收错误", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 2 },
        { path: "ops/diag/err/detail", display_name: "细分规则", description: "收细分规则", sort_order: 0, created_at: "", updated_at: "", direct_count: 2, total_count: 2 },
      ],
      listArchiveFolders: async () => [],
      listArchiveFiles: async () => [
        {
          id: "af1",
          relative_path: "ops/diag/source-note.md",
          filename: "source-note.md",
          deleted_at: "",
        },
      ],
      listReferenceEntries: async () => [],
      listSourceBlobs: async () => [],
    };

    const report = await lintDocuments(mockStore as never, { today: "2026-12-10" });
    expect(
      report.issues.some((i) => i.code === "source_invalid" && i.path === "wiki/ops/diag/err/detail/real-page.md"),
    ).toBe(false);
    expect(
      report.issues.some((i) => i.code === "source_invalid" && i.path === "wiki/ops/diag/err/detail/missing-archive.md"),
    ).toBe(true);
    expect(report.issues.some((i) => i.code === "topic_depth_exceeded")).toBe(false);
    expect(report.issues.some((i) => i.code === "folder_fanout")).toBe(false);
  });

  it("accepts repo: and mirror: sources and exempts mirror-linked synthesis pages from sources_missing", async () => {
    const pages: LintPageInput[] = [
      page(
        "wiki/services/order-e2e.md",
        [
          "---",
          "title: 订单端到端架构",
          "type: synthesis",
          "confidence: high",
          "date: 2026-12-12",
          "description: 源码与蓝图核实版",
          "sources:",
          "  - repo:my-org/order-service@a1b2c3d",
          "  - mirror:flows/order-payment-e2e",
          "---",
          "# 订单端到端架构",
        ].join("\n"),
      ),
      {
        ...page(
          "wiki/services/linked-synthesis.md",
          [
            "---",
            "title: 关联蓝图的综述页",
            "type: synthesis",
            "confidence: high",
            "date: 2026-12-12",
            "description: 通过 mirror_links 关联蓝图",
            "---",
            "# 关联蓝图的综述页",
          ].join("\n"),
        ),
        linkedToMirror: true,
      },
      page(
        "wiki/services/unlinked-synthesis.md",
        [
          "---",
          "title: 无来源综述页",
          "type: synthesis",
          "confidence: high",
          "date: 2026-12-12",
          "description: 既无 sources 也无蓝图关联",
          "---",
          "# 无来源综述页",
        ].join("\n"),
      ),
      page(
        "wiki/services/bad-refs.md",
        [
          "---",
          "title: 非法来源测试",
          "type: synthesis",
          "confidence: high",
          "date: 2026-12-12",
          "description: 测试非法 repo 和不存在的 mirror",
          "sources:",
          "  - repo:bad repo with spaces",
          "  - mirror:flows/does-not-exist",
          "  - mirror:unknowncat/foo",
          "---",
          "# 非法来源测试",
        ].join("\n"),
      ),
    ];

    const report = lintPages(pages, {
      today: "2026-12-12",
      mirrorItemKeys: new Set(["flows/order-payment-e2e"]),
    });

    expect(
      report.issues.filter((i) => i.path === "wiki/services/order-e2e.md" && (i.code === LINT_CODE_SOURCES_MISSING || i.code === LINT_CODE_SOURCE_INVALID)),
    ).toEqual([]);
    expect(
      report.issues.some((i) => i.path === "wiki/services/linked-synthesis.md" && i.code === LINT_CODE_SOURCES_MISSING),
    ).toBe(false);
    expect(
      report.issues.some((i) => i.path === "wiki/services/unlinked-synthesis.md" && i.code === LINT_CODE_SOURCES_MISSING),
    ).toBe(true);
    const badErrs = report.issues.filter((i) => i.path === "wiki/services/bad-refs.md" && i.code === LINT_CODE_SOURCE_INVALID);
    expect(badErrs).toHaveLength(3);
  });

  it("exempts origin=conversation synthesis pages from sources_missing and flags dead atlas drillDownFlowId", async () => {
    const mockStore = {
      spaceId: "work",
      getConfig: async (key: string) => (key === "structure_policy_mode" ? "enforce" : ""),
      getSpace: async () => ({ id: "work", mirror_enabled: true }),
      listDocumentsWithContent: async () => [
        {
          id: "syn-1",
          source_kind: "wiki",
          relative_path: "wiki/data-pipeline/warehouse/catalog.md",
          filename: "catalog.md",
          content: [
            "---",
            "title: 数仓总纲",
            "type: synthesis",
            "date: 2026-12-12",
            "confidence: high",
            "origin: conversation",
            "description: 源码实证总纲",
            "---",
            "# 数仓总纲",
          ].join("\n"),
        },
      ],
      listFolders: async () => [
        { path: "data-pipeline", display_name: "数据管道", description: "收数据管道", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 1 },
        { path: "data-pipeline/warehouse", display_name: "离线数仓", description: "收离线数仓", sort_order: 0, created_at: "", updated_at: "", direct_count: 1, total_count: 1 },
      ],
      listArchiveFolders: async () => [],
      listArchiveFiles: async () => [],
      listReferenceEntries: async () => [],
      listSourceBlobs: async () => [],
      listMirrorFolders: async () => [
        { id: "mf1", category: "entities", path: "dw", display_name: "数仓", description: "收数仓实体", sort_order: 0 },
      ],
      listMirrorItems: async () => [
        { id: "arch-1", category: "architecture", slug: "panorama", title: "全景", folder_path: "" },
        { id: "ent-1", category: "entities", slug: "dw-table", title: "数仓表", folder_path: "dw" },
      ],
      getMirrorItem: async (id: string) =>
        id === "arch-1"
          ? {
              id: "arch-1",
              category: "architecture",
              slug: "panorama",
              title: "全景",
              folder_path: "",
              payload: {
                spec: {
                  nodes: [
                    { id: "n1", entity: "DeadNode", drillDownFlowId: "missing-uuid" },
                    { id: "n2", entity: "NonAtlasNode", drillDownFlowId: "ent-1" },
                  ],
                },
              },
            }
          : null,
      listMirrorDeadLinks: async () => [],
    };

    const report = await lintDocuments(mockStore as never, { today: "2026-12-12" });
    expect(
      report.issues.some((i) => i.code === "sources_missing" && i.path === "wiki/data-pipeline/warehouse/catalog.md"),
    ).toBe(false);
    const mirrorDead = report.issues.filter((i) => i.code === "mirror_dead_link");
    expect(mirrorDead).toHaveLength(2);
    expect(mirrorDead.some((i) => i.message.includes("missing-uuid"))).toBe(true);
    expect(mirrorDead.some((i) => i.message.includes("非图谱条目"))).toBe(true);
  });

  it("treats document_archive_sources bindings as valid sources and avoids false sources_missing", async () => {
    const mockStore = {
      spaceId: "default",
      getConfig: async () => "",
      getSpace: async () => ({
        id: "default",
        structure_policy_mode: "enforce",
        mirror_enabled: false,
        redaction_terms: [],
      }),
      listDocumentsWithContent: async () => [
        {
          id: "d-bound",
          source_kind: "wiki",
          relative_path: "wiki/orders/checkout/bound-page.md",
          filename: "bound-page.md",
          content: [
            "---",
            "title: Bound Archive Page",
            "type: synthesis",
            "date: 2026-12-10",
            "confidence: high",
            "last_verified: 2026-12-10",
            "description: Page linked to an archive via document_archive_sources",
            "---",
            "# Bound Archive Page",
          ].join("\n"),
        },
        {
          id: "d-unbound",
          source_kind: "wiki",
          relative_path: "wiki/orders/checkout/unbound-page.md",
          filename: "unbound-page.md",
          content: [
            "---",
            "title: Unbound Page",
            "type: synthesis",
            "date: 2026-12-10",
            "confidence: high",
            "last_verified: 2026-12-10",
            "description: Page with no frontmatter sources and no archive links",
            "---",
            "# Unbound Page",
          ].join("\n"),
        },
      ],
      listFolders: async () => [
        { path: "orders", display_name: "订单", description: "收订单", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 2 },
        { path: "orders/checkout", display_name: "结账", description: "收结账", sort_order: 0, created_at: "", updated_at: "", direct_count: 2, total_count: 2 },
      ],
      listArchiveFolders: async () => [],
      listArchiveFiles: async () => [],
      listReferenceEntries: async () => [],
      listDocumentArchiveSources: async (docId: string) =>
        docId === "d-bound"
          ? [
              {
                id: "af-1",
                filename: "checkout-spec.md",
                folder_path: "orders/checkout",
                relative_path: "orders/checkout/checkout-spec.md",
                kind: "document",
                media_type: "text/markdown",
                size: 128,
                origin: "upload",
                relation: "source",
                created_at: "2026-12-10T00:00:00Z",
              },
            ]
          : [],
      listSourceBlobs: async () => [],
    };

    const report = await lintDocuments(mockStore as never, { today: "2026-12-10" });
    expect(
      report.issues.some((i) => i.code === "sources_missing" && i.path === "wiki/orders/checkout/bound-page.md"),
    ).toBe(false);
    expect(
      report.issues.some((i) => i.code === "sources_missing" && i.path === "wiki/orders/checkout/unbound-page.md"),
    ).toBe(true);
  });

  it("honors DB-bound targetDocumentId, skips external/plain-text citations, and checks review_after invariants", () => {
    const pages: LintPageInput[] = [
      page(
        "wiki/ai-agent/runtime/daemon.md",
        [
          "---",
          "title: Codex Daemon",
          "type: experience",
          "kind: practice",
          "status: validated",
          "confidence: high",
          "date: 2026-12-10",
          "last_verified: 2026-12-10",
          "description: Validated stable practice without review_after",
          "origin: conversation",
          "---",
          "# Codex Daemon",
        ].join("\n"),
        {
          id: "doc-daemon",
          referenceEntries: [
            {
              kind: "related",
              rawText: "旧标题带下划线_变体",
              targetDocumentId: "doc-target",
              annotation: "",
              position: 0,
              targetTitle: "进程环境快照",
              targetPath: "/wiki/system-network/os-processes/",
              targetFilename: "process-environment-snapshots.md",
            },
            {
              kind: "related",
              rawText: "已归档页",
              targetDocumentId: "doc-archived",
              annotation: "",
              position: 1,
              targetTitle: "Archived",
              targetPath: "/wiki/ai-agent/runtime/",
              targetFilename: "archived.md",
            },
            {
              kind: "source",
              rawText: "[issue #77247](https://github.com/anthropics/claude-code/issues/77247) — 外部证据",
              targetDocumentId: "",
              annotation: "",
              position: 2,
              targetTitle: "",
              targetPath: "",
              targetFilename: "",
            },
            {
              kind: "source",
              rawText: "20VC 播客，Adam Foroughi（2026-05-27）",
              targetDocumentId: "",
              annotation: "",
              position: 3,
              targetTitle: "",
              targetPath: "",
              targetFilename: "",
            },
            {
              kind: "related",
              rawText: "truly-nonexistent-page",
              targetDocumentId: "",
              annotation: "",
              position: 4,
              targetTitle: "",
              targetPath: "",
              targetFilename: "",
            },
          ],
        },
      ),
      page(
        "wiki/system-network/os-processes/process-environment-snapshots.md",
        [
          "---",
          "title: 进程环境快照",
          "type: concept",
          "confidence: medium",
          "date: 2026-12-10",
          "description: env snapshot",
          "origin: conversation",
          "---",
          "# 进程环境快照",
        ].join("\n"),
        { id: "doc-target" },
      ),
      page(
        "wiki/ai-agent/runtime/archived.md",
        [
          "---",
          "title: Archived",
          "type: concept",
          "confidence: medium",
          "date: 2026-12-01",
          "archived_at: 2026-12-05",
          "archive_reason: obsolete",
          "---",
          "# Archived",
        ].join("\n"),
        { id: "doc-archived" },
      ),
      page(
        "wiki/ai-agent/runtime/inverted-dates.md",
        [
          "---",
          "title: Inverted Dates",
          "type: experience",
          "kind: practice",
          "status: validated",
          "confidence: medium",
          "date: 2026-12-10",
          "last_verified: 2026-12-17",
          "review_after: 2026-05-18",
          "description: review_after before last_verified",
          "origin: conversation",
          "---",
          "# Inverted Dates",
        ].join("\n"),
        { id: "doc-inverted" },
      ),
    ];

    const report = lintPages(pages, { today: "2026-12-18" });
    // Validated practice without review_after is allowed (no verification_missing error)
    expect(
      report.issues.some((i) => i.code === LINT_CODE_VERIFICATION_MISSING && i.path === "wiki/ai-agent/runtime/daemon.md"),
    ).toBe(false);
    // Bound targetDocumentId counts as incoming edge (not orphan) and emits no dead_link
    expect(
      report.issues.some(
        (i) =>
          i.code === LINT_CODE_ORPHAN_PAGE &&
          i.path === "wiki/system-network/os-processes/process-environment-snapshots.md",
      ),
    ).toBe(false);
    const deadLinks = report.issues.filter((i) => i.code === LINT_CODE_DEAD_LINK);
    expect(deadLinks).toHaveLength(1);
    expect(deadLinks[0]?.message).toContain("truly-nonexistent-page");
    // Bound archived doc surfaces archived_reference warning instead of dead_link
    expect(
      report.issues.some((i) => i.code === LINT_CODE_ARCHIVED_REFERENCE && i.path === "wiki/ai-agent/runtime/daemon.md"),
    ).toBe(true);
    // Legacy review_after is retired and no longer triggers date_invalid or review_overdue
    expect(
      report.issues.some(
        (i) =>
          (i.code === LINT_CODE_DATE_INVALID || i.code === LINT_CODE_REVIEW_OVERDUE) &&
          i.path === "wiki/ai-agent/runtime/inverted-dates.md",
      ),
    ).toBe(false);
  });
});
