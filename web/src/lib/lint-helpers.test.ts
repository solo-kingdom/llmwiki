import { describe, expect, it } from "vitest"
import {
  buildOrganizePromptForLintIssues,
  classifyLintIssueDomain,
  filterLintIssues,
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
]

describe("lint-helpers", () => {
  it("classifies issues across wiki, archives, and mirror domains and computes KPI summary", () => {
    expect(classifyLintIssueDomain(SAMPLE_ISSUES[0]!)).toBe("wiki")
    expect(classifyLintIssueDomain(SAMPLE_ISSUES[1]!)).toBe("mirror")
    expect(classifyLintIssueDomain(SAMPLE_ISSUES[2]!)).toBe("archives")
    expect(classifyLintIssueDomain(SAMPLE_ISSUES[3]!)).toBe("mirror")
    expect(
      classifyLintIssueDomain({ path: "wiki/products/a.md", code: "mirror_dangling_link" }),
    ).toBe("mirror")

    expect(summarizeLintIssues(SAMPLE_ISSUES)).toEqual({
      total: 4,
      errors: 2,
      warnings: 2,
      byDomain: { wiki: 1, archives: 1, mirror: 2 },
    })
  })

  it("filters issues by severity, domain, code, and keyword query", () => {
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

  it("resolves direct target routes for wiki, archive, and mirror lint issues", () => {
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

  it("builds a structured AI organize session prompt for selected issues", () => {
    expect(buildOrganizePromptForLintIssues([])).toBe("")
    const prompt = buildOrganizePromptForLintIssues([SAMPLE_ISSUES[0]!, SAMPLE_ISSUES[1]!])
    expect(prompt).toContain("2 条知识库体检（Lint）问题")
    expect(prompt).toContain("[ERROR][Wiki][dead_link]")
    expect(prompt).toContain("[ERROR][蓝图][mirror_dangling_link]")
    expect(prompt).toContain("wiki/engineering/search/guide.md")
    expect(prompt).toContain("mirror/flows/order-checkout")
  })

  it("provides human-readable labels and stable issue keys", () => {
    expect(lintDomainLabel("mirror")).toBe("蓝图")
    expect(lintCodeLabel("mirror_dangling_link")).toBe("蓝图悬空关联")
    expect(lintCodeLabel("mirror_flow_dangling_ref")).toBe("蓝图图谱悬空引用")
    expect(lintIssueKey(SAMPLE_ISSUES[0]!, 0)).not.toBe(lintIssueKey(SAMPLE_ISSUES[0]!, 1))
  })
})
