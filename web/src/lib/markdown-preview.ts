import type { MarkdownLinkPreview, MarkdownPreviewResolver } from "@/components/blocks/markdown"
import { statusEntry } from "@/lib/vocab"
import { parseBlueprintLinkTarget } from "@/lib/wiki-links"
import type { DocumentListItem, MirrorCategory, MirrorItemSummary } from "@/types"

const MIRROR_CATEGORY_LABELS: Record<MirrorCategory, string> = {
  canvas: "自由画布",
  architecture: "系统架构",
  flows: "业务流程",
  entities: "实体字典",
  enums: "枚举字典",
  configs: "配置资产",
  data: "数据血缘",
  interfaces: "接口契约",
}

const MIRROR_STATUS_LABELS: Record<string, string> = {
  verified: "已核实",
  draft: "草稿",
  deprecated: "已废弃",
}

function extractWikiDocIdFromHref(href: string): string | null {
  const m = /^\/wiki\/([^/?#]+)/.exec(href.trim())
  if (!m?.[1]) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return m[1]
  }
}

function extractMirrorItemIdFromHref(href: string): string | null {
  const m = /^\/mirror\/item\/([^/?#]+)/.exec(href.trim())
  if (!m?.[1]) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return m[1]
  }
}

export function createWikiLinkPreviewResolver(
  documents: readonly DocumentListItem[],
): MarkdownPreviewResolver {
  const byId = new Map<string, DocumentListItem>()
  for (const doc of documents) {
    if (doc.id) byId.set(doc.id, doc)
  }
  return (href: string): MarkdownLinkPreview | null => {
    const docId = extractWikiDocIdFromHref(href)
    if (!docId) return null
    const doc = byId.get(docId)
    if (!doc) return null
    const pageType = doc.page_type || "page"
    const typeLabel = statusEntry(pageType).label
    const statusLabel = doc.archived_at
      ? "已归档"
      : doc.page_status
        ? statusEntry(doc.page_status).label
        : undefined
    return {
      kind: "wiki",
      id: doc.id,
      title: doc.title || doc.filename,
      href,
      badge: typeLabel,
      status: statusLabel,
      verifiedAt: doc.last_verified || undefined,
      updatedAt: doc.updated_at || undefined,
      path: (doc.relative_path || doc.path || doc.filename).replace(/^wiki\//i, ""),
      metaLine: doc.confidence ? `置信度：${statusEntry(doc.confidence).label}` : undefined,
    }
  }
}

export function createBlueprintCardResolver(
  items: readonly MirrorItemSummary[],
): MarkdownPreviewResolver {
  const byId = new Map<string, MirrorItemSummary>()
  const byCatSlug = new Map<string, MirrorItemSummary>()
  for (const item of items) {
    if (item.id) byId.set(item.id, item)
    if (item.category && item.slug) {
      byCatSlug.set(`${item.category.toLowerCase()}/${item.slug.toLowerCase()}`, item)
    }
  }

  return (href: string): MarkdownLinkPreview | null => {
    let item: MirrorItemSummary | undefined
    const itemId = extractMirrorItemIdFromHref(href)
    if (itemId) {
      item = byId.get(itemId)
    } else {
      const parsed = parseBlueprintLinkTarget(href)
      if (parsed) {
        item = byCatSlug.get(`${parsed.category}/${parsed.slug}`)
      }
    }
    if (!item) return null
    return {
      kind: "blueprint",
      id: item.id,
      title: item.title || item.slug,
      href: href.startsWith("/") ? href : `/mirror/item/${encodeURIComponent(item.id)}`,
      category: item.category,
      categoryLabel: MIRROR_CATEGORY_LABELS[item.category] ?? item.category,
      status: MIRROR_STATUS_LABELS[item.status] ?? item.status,
      verifiedAt: item.verified_at || undefined,
      updatedAt: item.updated_at || undefined,
      path: `${item.category}/${item.slug}${item.folder_path ? ` · ${item.folder_path}` : ""}`,
      summary: item.plain || item.subtitle || undefined,
      tags: item.tags?.length ? item.tags : undefined,
      metaLine: item.source_ref ? `来源：${item.source_ref}` : undefined,
    }
  }
}
