import { describe, expect, it } from "vitest"
import { ancestorFolderKeys, folderKey, resolveFolderRowClick } from "./tree-interaction"

describe("folderKey", () => {
  it("prefixes folder path", () => {
    expect(folderKey("ai-agent/models")).toBe("folder:ai-agent/models")
  })
})

describe("ancestorFolderKeys", () => {
  it("returns empty array for empty or undefined path", () => {
    expect(ancestorFolderKeys(undefined, true)).toEqual([])
    expect(ancestorFolderKeys("", true)).toEqual([])
    expect(ancestorFolderKeys("", false)).toEqual([])
  })

  it("includes self when includeSelf is true", () => {
    expect(ancestorFolderKeys("a", true)).toEqual(["folder:a"])
    expect(ancestorFolderKeys("a/b/c", true)).toEqual(["folder:a", "folder:a/b", "folder:a/b/c"])
  })

  it("returns only strict ancestors when includeSelf is false", () => {
    expect(ancestorFolderKeys("a", false)).toEqual([])
    expect(ancestorFolderKeys("a/b/c", false)).toEqual(["folder:a", "folder:a/b"])
  })
})

describe("resolveFolderRowClick", () => {
  it("selects without changing overrides when unselected and collapsed", () => {
    const res = resolveFolderRowClick({
      key: "folder:a",
      isSelected: false,
      isOpen: false,
      overrides: new Map(),
    })
    expect(res).toEqual({ action: "select", nextOverrides: null })
  })

  it("selects without changing overrides when unselected and explicitly expanded", () => {
    const overrides = new Map([["folder:a", true]])
    const res = resolveFolderRowClick({
      key: "folder:a",
      isSelected: false,
      isOpen: true,
      overrides,
    })
    expect(res).toEqual({ action: "select", nextOverrides: null })
  })

  it("pins open=true in overrides when unselected and only implicitly open", () => {
    const overrides = new Map([["folder:other", false]])
    const res = resolveFolderRowClick({
      key: "folder:a",
      isSelected: false,
      isOpen: true,
      overrides,
    })
    expect(res.action).toBe("select")
    expect(res.nextOverrides).toEqual(
      new Map([
        ["folder:other", false],
        ["folder:a", true],
      ]),
    )
  })

  it("expands when already selected and collapsed", () => {
    const res = resolveFolderRowClick({
      key: "folder:a",
      isSelected: true,
      isOpen: false,
      overrides: new Map(),
    })
    expect(res.action).toBe("toggle")
    expect(res.nextOverrides).toEqual(new Map([["folder:a", true]]))
  })

  it("collapses when already selected and expanded", () => {
    const res = resolveFolderRowClick({
      key: "folder:a",
      isSelected: true,
      isOpen: true,
      overrides: new Map([["folder:a", true]]),
    })
    expect(res.action).toBe("toggle")
    expect(res.nextOverrides).toEqual(new Map([["folder:a", false]]))
  })
})
