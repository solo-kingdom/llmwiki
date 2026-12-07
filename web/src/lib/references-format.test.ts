import { describe, expect, it } from "vitest"
import type { ArchiveSourceSummary, ReferenceEntry } from "@/types"
import { filterRedundantSourceEntries, parseInlineMarkdown } from "./references-format"

describe("parseInlineMarkdown", () => {
  it("renders inline code spans in source labels and annotations", () => {
    expect(parseInlineMarkdown("原始档案：`archives/sample-spec-v2.md`")).toEqual([
      { type: "text", text: "原始档案：" },
      { type: "code", text: "archives/sample-spec-v2.md" },
    ])

    expect(parseInlineMarkdown("补充 `AlphaGroup` 与 `BetaTree` 之间的关系")).toEqual([
      { type: "text", text: "补充 " },
      { type: "code", text: "AlphaGroup" },
      { type: "text", text: " 与 " },
      { type: "code", text: "BetaTree" },
      { type: "text", text: " 之间的关系" },
    ])
  })

  it("keeps underscore-delimited identifiers as plain text instead of italics", () => {
    expect(parseInlineMarkdown("table_events_offline_daily")).toEqual([
      { type: "text", text: "table_events_offline_daily" },
    ])
    expect(parseInlineMarkdown("`engine/rule_matcher.go:54-105`")).toEqual([
      { type: "code", text: "engine/rule_matcher.go:54-105" },
    ])
  })

  it("supports bold, italic, strikethrough, escapes, and http(s) links only", () => {
    expect(
      parseInlineMarkdown("**重要** *说明* ~~旧版~~ [文档](https://example.com/doc) \\`raw\\`"),
    ).toEqual([
      { type: "strong", text: "重要" },
      { type: "text", text: " " },
      { type: "em", text: "说明" },
      { type: "text", text: " " },
      { type: "del", text: "旧版" },
      { type: "text", text: " " },
      { type: "link", text: "文档", href: "https://example.com/doc" },
      { type: "text", text: " `raw`" },
    ])

    // Non-http(s) links and bare brackets stay plain text.
    expect(parseInlineMarkdown("[bad](javascript:alert(1)) and [note.md] — summary")).toEqual([
      { type: "text", text: "[bad](javascript:alert(1)) and [note.md] — summary" },
    ])
  })
})

describe("filterRedundantSourceEntries", () => {
  const archive = (id: string, relative_path: string): ArchiveSourceSummary => ({
    id,
    folder_path: relative_path.includes("/") ? relative_path.slice(0, relative_path.lastIndexOf("/")) : "",
    relative_path,
    filename: relative_path.split("/").pop() ?? relative_path,
    kind: "markdown",
    media_type: "text/markdown",
    size: 128,
    origin: "upload",
    relation: "source",
    created_at: "2026-01-01T00:00:00Z",
  })

  const source = (raw_text: string, overrides: Partial<ReferenceEntry> = {}): ReferenceEntry => ({
    kind: "source",
    raw_text,
    target_document_id: "",
    annotation: "",
    target_title: "",
    ...overrides,
  })

  it("drops bare unannotated filenames already covered by archiveSources", () => {
    const archives = [
      archive("a1", "guides/alpha/unit-spec.md"),
      archive("a2", "guides/alpha/flow-overview.md"),
    ]
    const sources = [
      source("`unit-spec.md`"),
      source("guides/alpha/unit-spec.md"),
      source("archives/guides/alpha/flow-overview.md"),
      source("`flow-overview.md` — 《架构口径说明》"),
      source("`unit-spec.md`", { annotation: "补充说明" }),
      source("`unit-spec.md`", { target_document_id: "doc-1", target_title: "Unit Spec" }),
      source("`other-file.md`"),
    ]

    const result = filterRedundantSourceEntries(sources, archives)
    expect(result.map((e) => e.raw_text)).toEqual([
      "`flow-overview.md` — 《架构口径说明》",
      "`unit-spec.md`",
      "`unit-spec.md`",
      "`other-file.md`",
    ])
  })

  it("does not drop ambiguous basenames when multiple archives share the same filename", () => {
    const archives = [
      archive("a1", "guides/v1/readme.md"),
      archive("a2", "guides/v2/readme.md"),
    ]
    const sources = [
      source("`readme.md`"),
      source("guides/v1/readme.md"),
    ]

    const result = filterRedundantSourceEntries(sources, archives)
    expect(result.map((e) => e.raw_text)).toEqual(["`readme.md`"])
  })
})
