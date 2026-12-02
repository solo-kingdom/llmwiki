import { describe, expect, it } from "vitest"
import { demoteHeadings, parseMarkdownFrontmatter, stripDuplicateTitle } from "./markdown-frontmatter"

describe("parseMarkdownFrontmatter", () => {
  it("extracts Chinese frontmatter fields and strips block from body", () => {
    const raw = [
      "---",
      "title: 多仓分支盘点与远端强推后的本地重置配方",
      "type: practice",
      "date: 2026-12-02",
      "confidence: high",
      "description: 2026-12-02 对 ~/code/repos 下 136 个仓库做分支盘点、合并预演与残留清理的配方，以及远端强制重写后「以远程为准」的安全重置步骤。",
      "---",
      "",
      "# 多仓分支盘点与远端强推后的本地重置配方",
      "",
      "## 结论与适用范围",
    ].join("\n")

    const parsed = parseMarkdownFrontmatter(raw)
    expect(parsed.title).toBe("多仓分支盘点与远端强推后的本地重置配方")
    expect(parsed.entries).toEqual([
      { key: "title", value: "多仓分支盘点与远端强推后的本地重置配方" },
      { key: "type", value: "practice" },
      { key: "date", value: "2026-12-02" },
      { key: "confidence", value: "high" },
      {
        key: "description",
        value:
          "2026-12-02 对 ~/code/repos 下 136 个仓库做分支盘点、合并预演与残留清理的配方，以及远端强制重写后「以远程为准」的安全重置步骤。",
      },
    ])
    expect(parsed.body).toBe("\n# 多仓分支盘点与远端强推后的本地重置配方\n\n## 结论与适用范围")
  })

  it("handles UTF-8 BOM, CRLF, empty frontmatter, and EOF closing", () => {
    const bomCrlf = "\uFEFF---\r\ntitle: \"Quoted: Title\"\r\n---\r\nBody line"
    const parsedBom = parseMarkdownFrontmatter(bomCrlf)
    expect(parsedBom.title).toBe("Quoted: Title")
    expect(parsedBom.body).toBe("Body line")

    const empty = "---\n---\nHello"
    const parsedEmpty = parseMarkdownFrontmatter(empty)
    expect(parsedEmpty.entries).toEqual([])
    expect(parsedEmpty.raw).toBe("")
    expect(parsedEmpty.body).toBe("Hello")

    const eofOnly = "---\ntitle: EOF Only\n---"
    const parsedEof = parseMarkdownFrontmatter(eofOnly)
    expect(parsedEof.title).toBe("EOF Only")
    expect(parsedEof.body).toBe("")
  })

  it("parses inline arrays, multi-line lists, and folded/literal blocks", () => {
    const raw = [
      "---",
      "title: Arrays and blocks",
      "tags: [git, \"multi repo\", cleanup]",
      "aliases:",
      "  - branch-audit",
      "  - force-push-reset",
      "summary: >",
      "  First line",
      "  second line",
      "notes: |",
      "  line 1",
      "  line 2",
      "---",
      "Content",
    ].join("\n")

    const parsed = parseMarkdownFrontmatter(raw)
    expect(parsed.entries).toEqual([
      { key: "title", value: "Arrays and blocks" },
      { key: "tags", value: "git, multi repo, cleanup" },
      { key: "aliases", value: "branch-audit, force-push-reset" },
      { key: "summary", value: "First line second line" },
      { key: "notes", value: "line 1\nline 2" },
    ])
    expect(parsed.body).toBe("Content")
  })

  it("does not swallow regular markdown starting with horizontal rules", () => {
    const raw = [
      "---",
      "",
      "Some paragraph between horizontal rules.",
      "",
      "---",
      "After rule",
    ].join("\n")

    const parsed = parseMarkdownFrontmatter(raw)
    expect(parsed.raw).toBeNull()
    expect(parsed.entries).toEqual([])
    expect(parsed.body).toBe(raw)
  })
})

describe("stripDuplicateTitle and demoteHeadings", () => {
  it("strips leading duplicate h1 matching title", () => {
    const body = "\n# 多仓分支盘点与远端强推后的本地重置配方\n\n## 结论与适用范围\n"
    expect(stripDuplicateTitle(body, "多仓分支盘点与远端强推后的本地重置配方")).toBe(
      "\n\n## 结论与适用范围\n",
    )
    expect(stripDuplicateTitle(body, "另一个标题")).toBe(body)
  })

  it("demotes markdown headings outside fenced code blocks", () => {
    const md = [
      "# H1",
      "## H2",
      "```bash",
      "# comment in bash",
      "## still comment",
      "```",
      "~~~md",
      "# fenced tilde",
      "~~~",
      "##### H5",
    ].join("\n")

    expect(demoteHeadings(md)).toBe(
      [
        "## H1",
        "### H2",
        "```bash",
        "# comment in bash",
        "## still comment",
        "```",
        "~~~md",
        "# fenced tilde",
        "~~~",
        "###### H5",
      ].join("\n"),
    )
  })
})
