import { describe, expect, it } from "vitest"
import {
  buildDistillMarkdown,
  deriveSessionTitleFromPrompt,
  isAbortError,
  normalizeChatMode,
  parseMessageWikiRefs,
  resolveMessageCitations,
  suggestDistillSlug,
  suggestDistillTitle,
} from "./chat-helpers"
import { buildWikiLinkIndex } from "./wiki-links"

describe("chat-helpers", () => {
  it("normalizes session modes and detects AbortError reliably", () => {
    expect(normalizeChatMode("qa")).toBe("qa")
    expect(normalizeChatMode("organize")).toBe("organize")
    expect(normalizeChatMode("unknown")).toBe("ingest")

    const err = new Error("Aborted")
    err.name = "AbortError"
    expect(isAbortError(err)).toBe(true)
    expect(isAbortError(new Error("network failed"))).toBe(false)
  })

  it("parses wiki_refs_json and merges streaming tool_reads & session references into citation chips", () => {
    const docs = [
      { id: "doc-1", filename: "search.md", title: "检索内核", relative_path: "wiki/arch/search.md" },
      { id: "doc-2", filename: "chunk.md", title: "切片策略", relative_path: "wiki/arch/chunk.md" },
    ]
    const linkIndex = buildWikiLinkIndex(docs)
    const titleById = new Map(docs.map((d) => [d.id, d.title]))

    const parsed = parseMessageWikiRefs({
      wiki_refs_json: JSON.stringify([
        { document_id: "doc-1", relative_path: "wiki/arch/search.md", title: "检索内核" },
      ]),
    })
    expect(parsed).toHaveLength(1)

    const citations = resolveMessageCitations(
      {
        wiki_refs_json: JSON.stringify([
          { document_id: "doc-1", relative_path: "wiki/arch/search.md", title: "检索内核" },
        ]),
        tool_reads: ["read_page · wiki/arch/chunk.md"],
        content: "结论基于检索内核与切片策略。",
      },
      linkIndex,
      titleById,
      [],
    )
    expect(citations.map((c) => c.documentId)).toEqual(["doc-1", "doc-2"])
  })

  it("generates distill title, ASCII kebab slug, reference footer, and session title", () => {
    expect(suggestDistillTitle("## 混合检索调优总结\n正文内容")).toBe("混合检索调优总结")
    expect(suggestDistillTitle("这是一段没有标题的回答内容")).toBe("这是一段没有标题的回答内容")
    expect(suggestDistillSlug("Hybrid Search Notes v2")).toBe("hybrid-search-notes-v2")
    expect(suggestDistillSlug("纯中文标题")).toMatch(/^chat-note-\d{8}$/)

    const md = buildDistillMarkdown("核心结论", [
      { documentId: "doc-1", title: "检索内核", relativePath: "wiki/arch/search.md" },
    ])
    expect(md).toContain("## 参考资料")
    expect(md).toContain("[[arch/search|检索内核]]")

    expect(deriveSessionTitleFromPrompt("   帮我梳理一下架构设计要点\n第二行  ")).toBe("帮我梳理一下架构设计要点")
  })
})
