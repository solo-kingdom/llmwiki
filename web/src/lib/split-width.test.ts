import { beforeEach, describe, expect, it } from "vitest"
import {
  clampSideWidth,
  clearStoredSideWidth,
  effectiveMaxWidth,
  LIST_DETAIL_SIDE_PRESET,
  readStoredSideCollapsed,
  readStoredSideWidth,
  SPLIT_SIDE_PRESETS,
  storageKeyForSplit,
  storageKeyForSplitCollapsed,
  writeStoredSideCollapsed,
  writeStoredSideWidth,
} from "./split-width"

function createMockStorage() {
  const store = new Map<string, string>()
  return {
    getItem(key: string) {
      return store.get(key) ?? null
    },
    setItem(key: string, value: string) {
      store.set(key, value)
    },
    removeItem(key: string) {
      store.delete(key)
    },
  }
}

describe("split-width", () => {
  beforeEach(() => {
    const mockStorage = createMockStorage()
    Object.defineProperty(globalThis, "window", {
      value: { localStorage: mockStorage },
      configurable: true,
      writable: true,
    })
  })

  it("widens default presets over legacy 12rem/14rem/18rem/16rem widths", () => {
    expect(SPLIT_SIDE_PRESETS.sm.defaultWidth).toBe(224)
    expect(SPLIT_SIDE_PRESETS.md.defaultWidth).toBe(264)
    expect(SPLIT_SIDE_PRESETS.lg.defaultWidth).toBe(340)
    expect(LIST_DETAIL_SIDE_PRESET.defaultWidth).toBe(300)
  })

  it("caps effective max width to preserve MIN_MAIN_WIDTH when container is measured", () => {
    expect(effectiveMaxWidth(220, 560, 0)).toBe(560)
    expect(effectiveMaxWidth(220, 560, 1280)).toBe(560)
    expect(effectiveMaxWidth(220, 560, 800)).toBe(480)
    expect(effectiveMaxWidth(220, 560, 450)).toBe(220)
  })

  it("clamps and rounds side width within min and container-aware max", () => {
    expect(clampSideWidth(150.4, 220, 560, 1000)).toBe(220)
    expect(clampSideWidth(340.6, 220, 560, 1000)).toBe(341)
    expect(clampSideWidth(600, 220, 560, 800)).toBe(480)
  })

  it("persists, reads, validates, and clears stored widths", () => {
    expect(readStoredSideWidth("Wiki 页面")).toBeNull()

    writeStoredSideWidth("Wiki 页面", 412.6)
    expect(readStoredSideWidth("Wiki 页面")).toBe(413)

    window.localStorage.setItem(storageKeyForSplit("Wiki 页面"), "not-a-number")
    expect(readStoredSideWidth("Wiki 页面")).toBeNull()

    window.localStorage.setItem(storageKeyForSplit("Wiki 页面"), "-50")
    expect(readStoredSideWidth("Wiki 页面")).toBeNull()

    window.localStorage.setItem(storageKeyForSplit("Wiki 页面"), "0")
    expect(readStoredSideWidth("Wiki 页面")).toBeNull()

    clearStoredSideWidth("Wiki 页面")
    expect(readStoredSideWidth("Wiki 页面")).toBeNull()
  })

  it("persists and reads collapsed state", () => {
    expect(readStoredSideCollapsed("Wiki 页面")).toBe(false)

    writeStoredSideCollapsed("Wiki 页面", true)
    expect(window.localStorage.getItem(storageKeyForSplitCollapsed("Wiki 页面"))).toBe("1")
    expect(readStoredSideCollapsed("Wiki 页面")).toBe(true)

    writeStoredSideCollapsed("Wiki 页面", false)
    expect(window.localStorage.getItem(storageKeyForSplitCollapsed("Wiki 页面"))).toBeNull()
    expect(readStoredSideCollapsed("Wiki 页面")).toBe(false)
  })
})
