import { describe, expect, it } from "vitest"
import { folderLabel, formatFolderPathLabel, resolveUiLang } from "./folder-labels"

describe("resolveUiLang", () => {
  it("returns en only when ui_language is en, otherwise zh", () => {
    expect(resolveUiLang("en")).toBe("en")
    expect(resolveUiLang("zh")).toBe("zh")
    expect(resolveUiLang(undefined)).toBe("zh")
    expect(resolveUiLang(null)).toBe("zh")
    expect(resolveUiLang("")).toBe("zh")
  })
})

describe("folderLabel", () => {
  it("translates built-in folder segments according to UI language", () => {
    expect(folderLabel("ingest", "zh")).toBe("入库")
    expect(folderLabel("ingest", "en")).toBe("Ingest")
    expect(folderLabel("experience", "zh")).toBe("经验")
    expect(folderLabel("products", "zh")).toBe("产品与项目")
    expect(folderLabel("products", "en")).toBe("Products & Projects")
  })

  it("ignores default display_name equal to segment so localized label still applies", () => {
    expect(folderLabel("ingest", "zh", { display_name: "ingest" })).toBe("入库")
    expect(folderLabel("texts", "zh", { display_name: "Texts" })).toBe("文本")
    expect(folderLabel("ingest", "en", { display_name: "ingest" })).toBe("Ingest")
  })

  it("prefers explicit custom display_name over built-in mapping", () => {
    expect(folderLabel("products", "zh", { display_name: "自定产品" })).toBe("自定产品")
    expect(folderLabel("products", "en", { display_name: "Custom Products" })).toBe("Custom Products")
  })

  it("keeps unknown segments unchanged", () => {
    expect(folderLabel("2026-11", "zh")).toBe("2026-11")
    expect(folderLabel("llmwiki", "zh", { display_name: "llmwiki" })).toBe("llmwiki")
  })
})

describe("formatFolderPathLabel", () => {
  it("formats multi-level paths with folderMap overrides and built-in translations", () => {
    const folderMap = new Map([
      ["ingest", { display_name: "ingest" }],
      ["ingest/texts", { display_name: "texts" }],
      ["ingest/texts/2026-11", { display_name: "2026-11" }],
    ])
    expect(formatFolderPathLabel("ingest/texts/2026-11", "zh", folderMap)).toBe("入库 / 文本 / 2026-11")
    expect(formatFolderPathLabel("ingest/texts/2026-11", "en", folderMap)).toBe("Ingest / Texts / 2026-11")
  })
})
