import type {
  IngestSessionMessage,
  SessionWikiReference,
  WikiRefPayload,
} from "@/types"
import { resolveWikiLinkTarget } from "@/lib/wiki-links"

export type ChatSessionMode = "qa" | "ingest" | "organize"

export const CHAT_MODE_OPTIONS: ReadonlyArray<{
  value: ChatSessionMode
  label: string
  description: string
}> = [
  { value: "qa", label: "问答", description: "基于知识库检索回答问题，不主动改写结构" },
  { value: "ingest", label: "摄入", description: "讨论并收集素材，归档时沉淀为知识页" },
  { value: "organize", label: "整理", description: "梳理主题结构、去重合并与补齐索引" },
]

export interface ChatStarterPrompt {
  id: string
  category: string
  title: string
  prompt: string
  mode: ChatSessionMode
}

export const CHAT_STARTER_PROMPTS: readonly ChatStarterPrompt[] = [
  {
    id: "qa",
    category: "问答",
    title: "查知识库并给出处",
    prompt: "帮我在当前知识库中检索最近的关键技术决策，并列出对应页面出处。",
    mode: "qa",
  },
  {
    id: "organize",
    category: "整理",
    title: "梳理主题目录结构",
    prompt: "帮我检查当前知识库的目录分布，指出可以归并或重新分类的主题页面。",
    mode: "organize",
  },
  {
    id: "summarize",
    category: "总结",
    title: "提炼核心结论成文档",
    prompt: "请帮我整理一份结构化笔记：先列出核心结论、关键约束和下一步行动，准备沉淀到 Wiki。",
    mode: "ingest",
  },
  {
    id: "gaps",
    category: "查缺",
    title: "排查过期与知识盲区",
    prompt: "检查当前空间中可能已过期、缺少来源引用或存在概念缺口的页面，并给出补充建议。",
    mode: "qa",
  },
]

export function normalizeChatMode(raw: string | undefined): ChatSessionMode {
  if (raw === "qa" || raw === "ingest" || raw === "organize") return raw
  return "ingest"
}

export function isAbortError(error: unknown): boolean {
  if (!error) return false
  if (error instanceof Error && error.name === "AbortError") return true
  if (typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError") {
    return true
  }
  const msg = error instanceof Error ? error.message : String(error)
  return /\babort(ed)?\b/i.test(msg)
}

/** Parse persisted `wiki_refs_json` safely into typed `WikiRefPayload[]`. */
export function parseMessageWikiRefs(message: Pick<IngestSessionMessage, "wiki_refs" | "wiki_refs_json">): WikiRefPayload[] {
  if (Array.isArray(message.wiki_refs) && message.wiki_refs.length > 0) {
    return message.wiki_refs
  }
  const raw = (message.wiki_refs_json ?? "").trim()
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: WikiRefPayload[] = []
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue
      const obj = entry as Record<string, unknown>
      const document_id = String(obj.document_id ?? obj.documentId ?? "").trim()
      const relative_path = String(obj.relative_path ?? obj.relativePath ?? "").trim()
      const title = String(obj.title ?? "").trim()
      if (document_id || relative_path) {
        out.push({ document_id, relative_path, title: title || relative_path })
      }
    }
    return out
  } catch {
    return []
  }
}

export interface ChatCitationChip {
  documentId: string
  title: string
  relativePath: string
}

/**
 * Resolve clickable Wiki citation chips for a message by merging:
 * 1. Explicit `message.wiki_refs` / `wiki_refs_json`
 * 2. Streaming `message.tool_reads` paths matched against `linkIndex`
 * 3. Optional persisted session `tool_read` references (for latest or assistant messages referencing them)
 */
export function resolveMessageCitations(
  message: Pick<IngestSessionMessage, "wiki_refs" | "wiki_refs_json" | "tool_reads" | "content">,
  linkIndex: ReadonlyMap<string, string>,
  docTitleById: ReadonlyMap<string, string>,
  sessionRefs: readonly SessionWikiReference[] = [],
  includeAllSessionToolReads = false,
): ChatCitationChip[] {
  const byId = new Map<string, ChatCitationChip>()

  const pushRef = (docId: string, title: string, relativePath: string) => {
    const cleanId = docId.trim()
    if (!cleanId || byId.has(cleanId)) return
    byId.set(cleanId, {
      documentId: cleanId,
      title: title.trim() || docTitleById.get(cleanId) || relativePath || cleanId,
      relativePath: relativePath.trim(),
    })
  }

  for (const ref of parseMessageWikiRefs(message)) {
    const resolvedId =
      ref.document_id ||
      (ref.relative_path ? resolveWikiLinkTarget(ref.relative_path, linkIndex)?.docId ?? "" : "")
    if (resolvedId) {
      pushRef(resolvedId, ref.title, ref.relative_path)
    }
  }

  for (const readEntry of message.tool_reads ?? []) {
    // tool_reads often look like `read_page · wiki/foo/bar.md` or raw path
    const detail = readEntry.includes("·") ? readEntry.split("·").slice(1).join("·").trim() : readEntry.trim()
    if (!detail) continue
    const resolved = resolveWikiLinkTarget(detail, linkIndex)
    if (resolved) {
      pushRef(resolved.docId, docTitleById.get(resolved.docId) ?? detail, detail)
    }
  }

  if (sessionRefs.length > 0) {
    const contentLower = (message.content ?? "").toLowerCase()
    for (const ref of sessionRefs) {
      if (byId.has(ref.document_id)) continue
      const relNoWiki = ref.relative_path.replace(/^wiki\//i, "").toLowerCase()
      const titleLower = (ref.title || "").trim().toLowerCase()
      const mentioned =
        (titleLower.length >= 2 && contentLower.includes(titleLower)) ||
        (relNoWiki.length >= 3 && contentLower.includes(relNoWiki))
      if (mentioned || (includeAllSessionToolReads && ref.source === "tool_read")) {
        pushRef(ref.document_id, ref.title, ref.relative_path)
      }
    }
  }

  return [...byId.values()]
}

/** Suggest a concise page title from an assistant message's first heading or opening line. */
export function suggestDistillTitle(content: string, fallback = "对话沉淀笔记"): string {
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim()
    if (!line) continue
    const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(line)
    if (heading?.[1]) {
      return heading[1].trim().slice(0, 64)
    }
    const plain = line.replace(/^[-*>\d.]+\s*/, "").replace(/[*_`[\]]/g, "").trim()
    if (plain) {
      return plain.length > 48 ? `${plain.slice(0, 48).trimEnd()}…` : plain
    }
  }
  return fallback
}

/** Derive an ASCII kebab-case slug suitable for wiki filenames; falls back to timestamped slug. */
export function suggestDistillSlug(title: string, fallbackPrefix = "chat-note"): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(ascii) && ascii.length >= 2) {
    return ascii
  }
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "")
  return `${fallbackPrefix}-${stamp}`
}

/** Format pre-filled markdown body for distilling an assistant answer into Wiki. */
export function buildDistillMarkdown(
  content: string,
  citations: readonly ChatCitationChip[],
): string {
  const cleanBody = content.trim()
  if (citations.length === 0) return cleanBody
  const alreadyHasRefs = /^##\s*(参考资料|相关页面|References)/m.test(cleanBody)
  if (alreadyHasRefs) return cleanBody
  const refLines = citations.map((c) => {
    const target = c.relativePath
      ? c.relativePath.replace(/^\/+/, "").replace(/^wiki\//i, "").replace(/\.md$/i, "")
      : c.title
    return `- [[${target}|${c.title}]]`
  })
  return `${cleanBody}\n\n## 参考资料\n\n${refLines.join("\n")}\n`
}

/** Build a short title for auto-created chat sessions from the first user prompt. */
export function deriveSessionTitleFromPrompt(prompt: string): string {
  const firstLine = prompt.trim().split("\n")[0]?.trim() ?? ""
  if (!firstLine) return "新对话"
  return firstLine.length > 28 ? `${firstLine.slice(0, 28).trimEnd()}…` : firstLine
}
