import { describe, expect, it } from "vitest"
import {
  dashboardChangeTitle,
  dashboardFolderLabel,
  dashboardJobTitle,
  dashboardPageTitle,
  formatActivityDateLabel,
  nonZeroPageTypes,
} from "./dashboard"

describe("dashboard helpers", () => {
  it("formats page title and strips .md fallback", () => {
    expect(dashboardPageTitle({ title: "代理配置", filename: "proxy.md" })).toBe("代理配置")
    expect(dashboardPageTitle({ title: "", filename: "proxy.md" })).toBe("proxy")
    expect(dashboardPageTitle({ title: "", filename: "" })).toBe("未命名页面")
  })

  it("formats folder labels with custom names and zh fallback", () => {
    expect(dashboardFolderLabel("", "zh", {})).toBe("根目录")
    expect(dashboardFolderLabel("concepts", "zh", {})).toBe("概念")
    expect(dashboardFolderLabel("concepts", "en", {})).toBe("Concepts")
    expect(dashboardFolderLabel("custom-dir", "zh", { "custom-dir": "自定义目录" })).toBe("自定义目录")
  })

  it("formats change and job titles with sensible fallbacks", () => {
    expect(dashboardChangeTitle({ kind: "ingest", summary: "写入 2 页", source_filename: "a.md" })).toBe("写入 2 页")
    expect(dashboardChangeTitle({ kind: "ingest", summary: "", source_filename: "a.md" })).toBe("a.md")
    expect(dashboardChangeTitle({ kind: "ingest", summary: "", source_filename: "" })).toBe("摄入")

    expect(dashboardJobTitle({ source_path: "notes/a.md", source_ref: "", result_summary: "", input_type: "text" })).toBe(
      "notes/a.md",
    )
    expect(dashboardJobTitle({ source_path: "", source_ref: "", result_summary: "完成", input_type: "text" })).toBe(
      "完成",
    )
  })

  it("formats activity date and filters non-zero page types", () => {
    expect(formatActivityDateLabel("2026-12-01")).toBe("12/1")
    expect(nonZeroPageTypes({ concept: 5, entity: 0, experience: 8 })).toEqual([
      ["experience", 8],
      ["concept", 5],
    ])
  })
})
