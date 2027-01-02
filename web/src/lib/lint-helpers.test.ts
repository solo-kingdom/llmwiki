import { describe, expect, it } from "vitest"
import {
  buildOrganizePromptForLintIssues,
  classifyLintIssueDomain,
  filterLintIssues,
  LINT_CODE_LABELS,
  lintCodeLabel,
  lintDomainLabel,
  lintIssueKey,
  resolveLintIssueTargetUrl,
  summarizeLintIssues,
} from "./lint-helpers"
import type { LintIssue } from "@/types"

const SAMPLE_ISSUES: LintIssue[] = [
  {
    severity: "error",
    code: "dead_link",
    path: "wiki/engineering/search/guide.md",
    message: '死链：目标不存在 "missing-doc"',
  },
  {
    severity: "error",
    code: "mirror_dangling_link",
    path: "mirror/flows/order-checkout",
    message: "蓝图条目存在悬空关联",
  },
  {
    severity: "warning",
    code: "folder_metadata_missing",
    path: "archives/legacy-dir",
    message: "档案目录缺少中文 display_name",
  },
  {
    severity: "warning",
    code: "mirror_verification_overdue",
    path: "mirror/entities/order",
    message: "蓝图条目核验已逾期",
  },
  {
    severity: "info",
    code: "title_h1_mismatch",
    path: "wiki/engineering/search/notes.md",
    message: "标题与 H1 存在轻微差异",
    domain: "wiki",
    target_type: "document",
    target_id: "doc-notes",
  },
]

describe("lint-helpers", () => {
  it("classifies issues across wiki, archives, and mirror domains and computes KPI summary including info", () => {
    expect(classifyLintIssueDomain(SAMPLE_ISSUES[0]!)).toBe("wiki")
    expect(classifyLintIssueDomain(SAMPLE_ISSUES[1]!)).toBe("mirror")
    expect(classifyLintIssueDomain(SAMPLE_ISSUES[2]!)).toBe("archives")
    expect(classifyLintIssueDomain(SAMPLE_ISSUES[3]!)).toBe("mirror")
    expect(classifyLintIssueDomain(SAMPLE_ISSUES[4]!)).toBe("wiki")
    expect(
      classifyLintIssueDomain({ path: "wiki/products/a.md", code: "mirror_dangling_link" }),
    ).toBe("mirror")
    expect(
      classifyLintIssueDomain({ path: "custom/path", code: "custom", domain: "archive" }),
    ).toBe("archives")
    expect(
      classifyLintIssueDomain({ path: "custom/path", code: "custom", domain: "mirror" }),
    ).toBe("mirror")

    expect(summarizeLintIssues(SAMPLE_ISSUES)).toEqual({
      total: 5,
      errors: 2,
      warnings: 2,
      infos: 1,
      byDomain: { wiki: 2, archives: 1, mirror: 2 },
    })
  })

  it("filters issues by severity (including info), domain, code, and keyword query", () => {
    expect(
      filterLintIssues(SAMPLE_ISSUES, {
        severity: "error",
        domain: "all",
        code: "all",
        query: "",
      }),
    ).toHaveLength(2)

    expect(
      filterLintIssues(SAMPLE_ISSUES, {
        severity: "info",
        domain: "all",
        code: "all",
        query: "",
      }),
    ).toEqual([SAMPLE_ISSUES[4]])

    expect(
      filterLintIssues(SAMPLE_ISSUES, {
        severity: "all",
        domain: "mirror",
        code: "mirror_verification_overdue",
        query: "",
      }),
    ).toEqual([SAMPLE_ISSUES[3]])

    expect(
      filterLintIssues(SAMPLE_ISSUES, {
        severity: "all",
        domain: "all",
        code: "all",
        query: "display_name",
      }),
    ).toEqual([SAMPLE_ISSUES[2]])
  })

  it("resolves O(1) target routes directly from target_type and target_id without lookup lists", () => {
    const lookup = { spaceId: "work" }

    expect(
      resolveLintIssueTargetUrl(
        {
          path: "wiki/ops/guide.md",
          code: "dead_link",
          domain: "wiki",
          target_type: "document",
          target_id: "doc-42",
        },
        lookup,
      ),
    ).toBe("/wiki/doc-42?space=work")

    expect(
      resolveLintIssueTargetUrl(
        {
          path: "wiki/ops/k8s",
          code: "folder_metadata_missing",
          domain: "wiki",
          target_type: "folder",
          target_id: "ops/k8s",
        },
        lookup,
      ),
    ).toBe("/wiki/folder/ops/k8s?space=work")

    expect(
      resolveLintIssueTargetUrl(
        {
          path: "mirror/flows/checkout",
          code: "mirror_flow_dangling_ref",
          domain: "mirror",
          target_type: "mirror_item",
          target_id: "mi-99",
        },
        lookup,
      ),
    ).toBe("/mirror/item/mi-99?space=work")

    expect(
      resolveLintIssueTargetUrl(
        {
          path: "mirror/entities/core",
          code: "mirror_folder_metadata_missing",
          domain: "mirror",
          target_type: "mirror_folder",
          target_id: "entities/core",
        },
        lookup,
      ),
    ).toBe("/mirror/entities?space=work")

    expect(
      resolveLintIssueTargetUrl(
        {
          path: "mirror/canvas",
          code: "mirror_canvas_cycle",
          domain: "mirror",
          target_type: "mirror_canvas",
          target_id: "canvas",
        },
        lookup,
      ),
    ).toBe("/mirror/canvas?space=work")

    expect(
      resolveLintIssueTargetUrl(
        {
          path: "archives/raw-notes",
          code: "folder_metadata_missing",
          domain: "archive",
          target_type: "archive_folder",
          target_id: "raw-notes",
        },
        lookup,
      ),
    ).toBe("/archives/folder/raw-notes?space=work")
  })

  it("falls back to path-based route resolution when target_id is absent", () => {
    const lookup = {
      spaceId: "work",
      documents: [
        {
          id: "doc-1",
          relative_path: "wiki/engineering/search/guide.md",
          path: "/wiki/engineering/search/",
          filename: "guide.md",
        },
      ],
      archiveFiles: [
        {
          id: "arc-1",
          relative_path: "inbox/spec.md",
          folder_path: "inbox",
        },
      ],
      mirrorItems: [
        {
          id: "m-1",
          category: "flows" as const,
          slug: "order-checkout",
        },
      ],
    }

    expect(resolveLintIssueTargetUrl(SAMPLE_ISSUES[0]!, lookup)).toBe("/wiki/doc-1?space=work")
    expect(resolveLintIssueTargetUrl(SAMPLE_ISSUES[1]!, lookup)).toBe("/mirror/item/m-1?space=work")
    expect(resolveLintIssueTargetUrl(SAMPLE_ISSUES[2]!, lookup)).toBe("/archives/folder/legacy-dir?space=work")
    expect(
      resolveLintIssueTargetUrl({ path: "archives/inbox/spec.md", code: "filename_noncanonical" }, lookup),
    ).toBe("/archives/arc-1?space=work")
    expect(resolveLintIssueTargetUrl(SAMPLE_ISSUES[3]!, lookup)).toBe("/mirror/entities?space=work")
  })

  it("builds a structured AI organize session prompt for selected issues including info severity", () => {
    expect(buildOrganizePromptForLintIssues([])).toBe("")
    const prompt = buildOrganizePromptForLintIssues([
      SAMPLE_ISSUES[0]!,
      SAMPLE_ISSUES[1]!,
      SAMPLE_ISSUES[4]!,
    ])
    expect(prompt).toContain("3 条知识库体检（Lint）问题")
    expect(prompt).toContain("[ERROR][Wiki][dead_link]")
    expect(prompt).toContain("[ERROR][蓝图][mirror_dangling_link]")
    expect(prompt).toContain("[INFO][Wiki][title_h1_mismatch]")
    expect(prompt).toContain("wiki/engineering/search/guide.md")
    expect(prompt).toContain("mirror/flows/order-checkout")
  })

  it("covers all backend lint rule codes with human-readable labels and stable issue keys", () => {
    const allBackendCodes = [
      "frontmatter_invalid",
      "dead_link",
      "ambiguous_link",
      "orphan_page",
      "missing_frontmatter",
      "type_dir_mismatch",
      "misplaced_wiki_page",
      "duplicate_page",
      "entity_concept_coupling",
      "confidence_invalid",
      "confidence_missing",
      "verification_missing",
      "date_invalid",
      "archive_metadata_invalid",
      "kind_invalid",
      "experience_status_invalid",
      "source_invalid",
      "sources_missing",
      "source_metadata_missing",
      "description_missing",
      "symptoms_missing",
      "pattern_instances_insufficient",
      "archived_reference",
      "legacy_type_root",
      "global_duplicate_page",
      "folder_metadata_missing",
      "folder_fanout",
      "topic_depth_exceeded",
      "filename_noncanonical",
      "title_h1_mismatch",
      "experience_shape_mismatch",
      "redaction_term_hit",
      "mirror_item_uncategorized",
      "mirror_folder_metadata_missing",
      "mirror_orphan_folder",
      "mirror_dead_link",
      "mirror_dangling_link",
      "mirror_verification_overdue",
      "mirror_flow_dangling_ref",
      "mirror_canvas_dangling_ref",
      "mirror_canvas_cycle",
    ]
    for (const code of allBackendCodes) {
      expect(LINT_CODE_LABELS[code], `missing label for ${code}`).toBeTruthy()
      expect(lintCodeLabel(code)).not.toBe(code)
    }

    expect(lintDomainLabel("mirror")).toBe("蓝图")
    expect(lintCodeLabel("title_h1_mismatch")).toBe("标题与 H1 不一致")
    expect(lintCodeLabel("mirror_canvas_cycle")).toBe("蓝图画布循环嵌套")
    expect(lintIssueKey(SAMPLE_ISSUES[0]!, 0)).not.toBe(lintIssueKey(SAMPLE_ISSUES[0]!, 1))
  })
})
