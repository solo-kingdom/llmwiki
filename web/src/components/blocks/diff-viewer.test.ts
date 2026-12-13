import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
  DiffViewer,
  buildSplitRows,
  buildTextDiffModel,
  parseUnifiedDiff,
} from "./diff-viewer"

describe("DiffViewer helpers & rendering", () => {
  it("parses multi-file unified diff with additions, deletions, and line numbers", () => {
    const sample = [
      "diff --git a/wiki/guide.md b/wiki/guide.md",
      "--- a/wiki/guide.md",
      "+++ b/wiki/guide.md",
      "@@ -1,3 +1,4 @@",
      " # Guide",
      "-Old line",
      "+New line",
      "+Extra line",
      " End",
      "diff --git /dev/null b/wiki/new.md",
      "--- /dev/null",
      "+++ b/wiki/new.md",
      "@@ -0,0 +1,2 @@",
      "+# New",
      "+Body",
      "",
    ].join("\n")

    const files = parseUnifiedDiff(sample)
    expect(files).toHaveLength(2)
    expect(files[0]?.title).toBe("wiki/guide.md")
    expect(files[0]?.additions).toBe(2)
    expect(files[0]?.deletions).toBe(1)

    const delLine = files[0]?.lines.find((l) => l.kind === "del")
    const addLine = files[0]?.lines.find((l) => l.kind === "add")
    expect(delLine?.oldLine).toBe(2)
    expect(delLine?.newLine).toBeNull()
    expect(addLine?.oldLine).toBeNull()
    expect(addLine?.newLine).toBe(2)
    // Inline word highlight spans should exist on paired del/add lines
    expect(delLine?.spans?.some((s) => s.emphasis && s.text.includes("Old"))).toBe(true)
    expect(addLine?.spans?.some((s) => s.emphasis && s.text.includes("New"))).toBe(true)

    expect(files[1]?.title).toBe("wiki/new.md")
    expect(files[1]?.additions).toBe(2)
    expect(files[1]?.deletions).toBe(0)
  })

  it("computes text diff with long context folding and split alignment", () => {
    const oldLines = Array.from({ length: 20 }, (_, i) => `Line ${i + 1}`)
    const newLines = [...oldLines]
    newLines[10] = "Line 11 updated"

    const folded = buildTextDiffModel(oldLines.join("\n") + "\n", newLines.join("\n") + "\n", {
      title: "doc.md",
      contextLines: 2,
    })
    expect(folded.additions).toBe(1)
    expect(folded.deletions).toBe(1)
    expect(folded.lines.some((l) => l.kind === "hunk" && l.text.includes("省略"))).toBe(true)

    const splitRows = buildSplitRows(folded.lines)
    const pairedRow = splitRows.find((r) => r.left?.kind === "del" && r.right?.kind === "add")
    expect(pairedRow).toBeDefined()
    expect(pairedRow?.left?.oldLine).toBe(11)
    expect(pairedRow?.right?.newLine).toBe(11)
  })

  it("returns empty lines when oldText equals newText and renders empty state", () => {
    const same = buildTextDiffModel("same\ntext\n", "same\ntext\n")
    expect(same.lines).toHaveLength(0)

    const html = renderToStaticMarkup(
      React.createElement(DiffViewer, { oldText: "abc", newText: "abc", emptyMessage: "内容一致" }),
    )
    expect(html).toContain("内容一致")
  })

  it("renders unified and split modes cleanly via SSR", () => {
    const htmlUnified = renderToStaticMarkup(
      React.createElement(DiffViewer, { oldText: "a\nb\n", newText: "a\nc\n", title: "test.md" }),
    )
    expect(htmlUnified).toContain("test.md")
    expect(htmlUnified).toContain("+1")
    expect(htmlUnified).toContain("-1")
    expect(htmlUnified).toContain("llmwiki-diff-table--unified")

    const htmlSplit = renderToStaticMarkup(
      React.createElement(DiffViewer, {
        oldText: "a\nb\n",
        newText: "a\nc\n",
        title: "test.md",
        defaultMode: "split",
      }),
    )
    expect(htmlSplit).toContain("llmwiki-diff-table--split")
  })
})
