import { withSpaceQuery } from "@/lib/space-route"
import type { ArchiveFile, DocumentListItem, LintIssue, MirrorItemSummary } from "@/types"

export type LintDomain = "wiki" | "archives" | "mirror"

export interface LintFilterState {
  severity: "all" | "error" | "warning"
  domain: "all" | LintDomain
  code: string
  query: string
}

export interface LintSummaryCounts {
  total: number
  errors: number
  warnings: number
  byDomain: Record<LintDomain, number>
}

export interface LintRouteLookup {
  documents: ReadonlyArray<Pick<DocumentListItem, "id" | "relative_path" | "path" | "filename">>
  archiveFiles: ReadonlyArray<Pick<ArchiveFile, "id" | "relative_path" | "folder_path">>
  mirrorItems: ReadonlyArray<Pick<MirrorItemSummary, "id" | "category" | "slug">>
  spaceId?: string
}

export function classifyLintIssueDomain(issue: Pick<LintIssue, "path" | "code">): LintDomain {
  const p = (issue.path ?? "").trim().toLowerCase()
  const c = (issue.code ?? "").trim().toLowerCase()
  if (p.startsWith("mirror/") || c.startsWith("mirror_")) return "mirror"
  if (p.startsWith("archives/")) return "archives"
  return "wiki"
}

export function lintDomainLabel(domain: LintDomain): string {
  switch (domain) {
    case "wiki":
      return "Wiki"
    case "archives":
      return "档案"
    case "mirror":
      return "蓝图"
  }
}

const LINT_CODE_LABELS: Record<string, string> = {
  dead_link: "死链",
  ambiguous_link: "歧义链接",
  orphan_page: "孤立页面",
  archived_reference: "引用归档页",
  frontmatter_invalid: "Frontmatter 无效",
  missing_frontmatter: "缺少必填字段",
  type_dir_mismatch: "类型目录不匹配",
  misplaced_wiki_page: "页面位置不规范",
  duplicate_page: "疑似重复页",
  global_duplicate_page: "跨目录重复页",
  legacy_type_root: "旧类型根目录",
  folder_metadata_missing: "目录元数据缺失",
  folder_fanout: "目录扇出过高",
  topic_depth_exceeded: "目录层级超限",
  filename_noncanonical: "命名不规范",
  confidence_invalid: "置信度非法",
  confidence_missing: "缺少置信度",
  verification_missing: "缺少核实日期",
  date_invalid: "日期格式无效",
  review_overdue: "复审已逾期",
  sources_missing: "缺少来源",
  source_invalid: "来源引用失效",
  description_missing: "缺少摘要",
  symptoms_missing: "缺少现象词",
  experience_status_invalid: "经验状态无效",
  experience_shape_mismatch: "经验页结构不符",
  pattern_instances_insufficient: "模式案例不足",
  redaction_term_hit: "命中脱敏词",
  mirror_dangling_link: "蓝图悬空关联",
  mirror_dead_link: "蓝图失效关联",
  mirror_verification_overdue: "蓝图核验逾期",
  mirror_flow_dangling_ref: "蓝图图谱悬空引用",
  mirror_item_uncategorized: "蓝图条目未归类",
  mirror_folder_metadata_missing: "蓝图目录元数据缺失",
  mirror_orphan_folder: "蓝图未注册目录",
}

export function lintCodeLabel(code: string): string {
  return LINT_CODE_LABELS[code] ?? code
}

export function lintIssueKey(issue: LintIssue, index: number): string {
  return `${issue.severity}|${issue.code}|${issue.path}|${issue.line ?? ""}|${index}`
}

export function summarizeLintIssues(issues: readonly LintIssue[]): LintSummaryCounts {
  const byDomain: Record<LintDomain, number> = { wiki: 0, archives: 0, mirror: 0 }
  let errors = 0
  let warnings = 0
  for (const issue of issues) {
    if (issue.severity === "error") errors += 1
    else if (issue.severity === "warning") warnings += 1
    byDomain[classifyLintIssueDomain(issue)] += 1
  }
  return { total: issues.length, errors, warnings, byDomain }
}

export function filterLintIssues(
  issues: readonly LintIssue[],
  filters: LintFilterState,
): LintIssue[] {
  const q = filters.query.trim().toLowerCase()
  return issues.filter((issue) => {
    if (filters.severity !== "all" && issue.severity !== filters.severity) return false
    if (filters.domain !== "all" && classifyLintIssueDomain(issue) !== filters.domain) return false
    if (filters.code && filters.code !== "all" && issue.code !== filters.code) return false
    if (q) {
      const hay = `${issue.path} ${issue.code} ${lintCodeLabel(issue.code)} ${issue.message}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
}

export function resolveLintIssueTargetUrl(
  issue: Pick<LintIssue, "path" | "code">,
  lookup: LintRouteLookup,
): string | null {
  const rawPath = (issue.path ?? "").trim().replace(/^\/+/, "")
  if (!rawPath) return null
  const decorate = (to: string) => (lookup.spaceId ? withSpaceQuery(to, lookup.spaceId) : to)

  if (rawPath.startsWith("mirror/")) {
    const rest = rawPath.slice("mirror/".length)
    const slash = rest.indexOf("/")
    if (slash > 0) {
      const category = rest.slice(0, slash).toLowerCase()
      const tail = rest.slice(slash + 1).toLowerCase()
      const matched = lookup.mirrorItems.find(
        (m) => m.category.toLowerCase() === category && m.slug.toLowerCase() === tail,
      )
      if (matched) return decorate(`/mirror/item/${encodeURIComponent(matched.id)}`)
      return decorate(`/mirror/${encodeURIComponent(category)}`)
    }
    return decorate("/mirror")
  }

  if (rawPath.startsWith("archives/")) {
    const rest = rawPath.slice("archives/".length)
    const matchedFile = lookup.archiveFiles.find(
      (f) => f.relative_path.toLowerCase() === rest.toLowerCase(),
    )
    if (matchedFile) return decorate(`/archives/${encodeURIComponent(matchedFile.id)}`)
    return decorate(`/archives/folder/${rest}`)
  }

  const normalizedLower = rawPath.toLowerCase()
  const matchedDoc = lookup.documents.find((d) => {
    const rel = (d.relative_path || `${d.path.replace(/^\/+/, "")}${d.filename}`).toLowerCase()
    return rel === normalizedLower || rel === `wiki/${normalizedLower}`
  })
  if (matchedDoc) return decorate(`/wiki/${encodeURIComponent(matchedDoc.id)}`)
  if (rawPath.startsWith("wiki/") && !rawPath.endsWith(".md")) {
    return decorate(`/wiki/folder/${rawPath.slice("wiki/".length)}`)
  }
  return null
}

/** Build an actionable AI organize session initial prompt for selected lint issues. */
export function buildOrganizePromptForLintIssues(issues: readonly LintIssue[]): string {
  if (issues.length === 0) return ""
  const lines: string[] = [
    `请帮我针对以下 ${issues.length} 条知识库体检（Lint）问题进行逐项排查与治理修复，先核实相关页面/目录/蓝图现状并给出最小修复方案：`,
    "",
  ]
  issues.forEach((issue, idx) => {
    const domain = lintDomainLabel(classifyLintIssueDomain(issue))
    const sev = issue.severity === "error" ? "ERROR" : "WARN"
    const linePart = issue.line ? ` (L${issue.line})` : ""
    lines.push(
      `${idx + 1}. [${sev}][${domain}][${issue.code}] \`${issue.path}\`${linePart} — ${issue.message}`,
    )
  })
  lines.push("")
  lines.push("请优先修复死链、悬空蓝图关联与结构规范问题，并在变更前列出清晰计划。")
  return lines.join("\n")
}
