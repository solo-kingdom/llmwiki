import type { UiLang } from "@/lib/folder-labels"
import type { DocumentListItem, OverviewFolderSummary } from "@/types"

export interface WikiPageTypeMeta {
  key: string
  zhLabel: string
  enLabel: string
  zhDesc: string
  enDesc: string
}

export const WIKI_PAGE_TYPE_LIST: readonly WikiPageTypeMeta[] = [
  {
    key: "experience",
    zhLabel: "经验",
    enLabel: "Experience",
    zhDesc: "排障复盘与实践经验",
    enDesc: "Troubleshooting & lessons",
  },
  {
    key: "concept",
    zhLabel: "概念",
    enLabel: "Concept",
    zhDesc: "核心原理与术语定义",
    enDesc: "Core principles & terms",
  },
  {
    key: "entity",
    zhLabel: "实体",
    enLabel: "Entity",
    zhDesc: "系统、服务与对象档案",
    enDesc: "Systems & domain objects",
  },
  {
    key: "synthesis",
    zhLabel: "综合",
    enLabel: "Synthesis",
    zhDesc: "跨来源专题综述与方案",
    enDesc: "Cross-source synthesis",
  },
  {
    key: "comparison",
    zhLabel: "对比",
    enLabel: "Comparison",
    zhDesc: "多方案权衡与选型对比",
    enDesc: "Trade-offs & evaluations",
  },
  {
    key: "ledger",
    zhLabel: "台账",
    enLabel: "Ledger",
    zhDesc: "结构化清单与台账明细",
    enDesc: "Structured inventories",
  },
  {
    key: "query",
    zhLabel: "问题",
    enLabel: "Query",
    zhDesc: "问答归档与调研结论",
    enDesc: "Archived Q&A & research",
  },
  {
    key: "page",
    zhLabel: "普通页面",
    enLabel: "Page",
    zhDesc: "常规知识笔记与说明",
    enDesc: "General wiki notes",
  },
] as const

const DOMAIN_TONE_CLASSES = [
  "llmwiki-tone-indigo",
  "llmwiki-tone-sky",
  "llmwiki-tone-violet",
  "llmwiki-tone-emerald",
  "llmwiki-tone-amber",
  "llmwiki-tone-teal",
  "llmwiki-tone-rose",
] as const

export function domainToneClass(index: number): string {
  const safeIdx = ((index % DOMAIN_TONE_CLASSES.length) + DOMAIN_TONE_CLASSES.length) % DOMAIN_TONE_CLASSES.length
  return DOMAIN_TONE_CLASSES[safeIdx]!
}

export interface WikiTypeStatItem {
  key: string
  label: string
  description: string
  count: number
}

function fallbackTypeCountsFromDocs(documents: readonly DocumentListItem[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const doc of documents) {
    if (doc.archived_at) continue
    const rel = (doc.relative_path ?? doc.path ?? "").replace(/^\/+/, "").toLowerCase()
    if (rel === "wiki/overview.md" || rel === "overview.md" || rel.endsWith("/_overview.md")) continue
    const raw = (doc.page_type ?? "").trim().toLowerCase() || "page"
    counts[raw] = (counts[raw] ?? 0) + 1
  }
  return counts
}

export function resolveWikiPageTypeStats(
  apiPageTypes: Record<string, number> | undefined,
  documents: readonly DocumentListItem[],
  lang: UiLang,
): WikiTypeStatItem[] {
  const counts = apiPageTypes && Object.keys(apiPageTypes).length > 0
    ? apiPageTypes
    : fallbackTypeCountsFromDocs(documents)

  const seen = new Set<string>()
  const out: WikiTypeStatItem[] = []

  for (const meta of WIKI_PAGE_TYPE_LIST) {
    const count = counts[meta.key] ?? 0
    seen.add(meta.key)
    if (count <= 0) continue
    out.push({
      key: meta.key,
      label: lang === "en" ? meta.enLabel : meta.zhLabel,
      description: lang === "en" ? meta.enDesc : meta.zhDesc,
      count,
    })
  }

  for (const [key, count] of Object.entries(counts)) {
    if (seen.has(key) || count <= 0) continue
    out.push({
      key,
      label: key,
      description: "",
      count,
    })
  }

  return out
}

export function previewChildFolders(
  children: readonly OverviewFolderSummary[],
  maxVisible = 3,
): { visible: OverviewFolderSummary[]; overflow: number } {
  if (children.length <= maxVisible) {
    return { visible: [...children], overflow: 0 }
  }
  return {
    visible: children.slice(0, maxVisible),
    overflow: children.length - maxVisible,
  }
}

export function filterAncestorBreadcrumbs(
  ancestors: ReadonlyArray<{ path: string; display_name: string }>,
  currentFolderPath: string,
): Array<{ label: string; to: string }> {
  const items: Array<{ label: string; to: string }> = [{ label: "知识", to: "/wiki" }]
  for (const anc of ancestors) {
    if (anc.path === currentFolderPath) continue
    items.push({ label: anc.display_name || anc.path, to: `/wiki/folder/${anc.path}` })
  }
  return items
}
