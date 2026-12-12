import { describe, expect, it } from "vitest"
import {
  SHORTCUT_GROUPS,
  formatShortcutCombo,
  formatShortcutKey,
  isEditableShortcutTarget,
  isMacPlatform,
  shouldOpenShortcutsDialog,
} from "./shortcuts"

describe("shortcuts helpers", () => {
  it("detects macOS vs non-macOS platforms", () => {
    expect(isMacPlatform("MacIntel")).toBe(true)
    expect(isMacPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X)")).toBe(true)
    expect(isMacPlatform("Win32")).toBe(false)
    expect(isMacPlatform("Linux x86_64")).toBe(false)
  })

  it("formats single keys and combos consistently across platforms", () => {
    expect(formatShortcutKey("mod", true)).toBe("⌘")
    expect(formatShortcutKey("mod", false)).toBe("Ctrl")
    expect(formatShortcutKey("esc", true)).toBe("Esc")

    expect(formatShortcutCombo(["mod", "K"], true)).toBe("⌘K")
    expect(formatShortcutCombo(["mod", "K"], false)).toBe("Ctrl+K")
    expect(formatShortcutCombo(["mod", "B"], true)).toBe("⌘B")
    expect(formatShortcutCombo(["mod", "B"], false)).toBe("Ctrl+B")
    expect(formatShortcutCombo(["?"], false)).toBe("?")
  })

  it("identifies editable targets and guards ? shortcut trigger", () => {
    expect(isEditableShortcutTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true)
    expect(isEditableShortcutTarget({ tagName: "textarea" } as unknown as EventTarget)).toBe(true)
    expect(isEditableShortcutTarget({ tagName: "SELECT" } as unknown as EventTarget)).toBe(true)
    expect(isEditableShortcutTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget)).toBe(true)
    expect(
      isEditableShortcutTarget({
        tagName: "SPAN",
        closest: (selector: string) => (selector.includes("contenteditable") ? {} : null),
      } as unknown as EventTarget),
    ).toBe(true)
    expect(isEditableShortcutTarget({ tagName: "BODY" } as unknown as EventTarget)).toBe(false)
    expect(isEditableShortcutTarget(null)).toBe(false)

    expect(shouldOpenShortcutsDialog({ key: "?", shiftKey: true, target: { tagName: "BODY" } as unknown as EventTarget })).toBe(true)
    expect(shouldOpenShortcutsDialog({ key: "?", target: { tagName: "INPUT" } as unknown as EventTarget })).toBe(false)
    expect(shouldOpenShortcutsDialog({ key: "?", isComposing: true })).toBe(false)
    expect(shouldOpenShortcutsDialog({ key: "?", keyCode: 229 })).toBe(false)
    expect(shouldOpenShortcutsDialog({ key: "?", ctrlKey: true })).toBe(false)
    expect(shouldOpenShortcutsDialog({ key: "?", metaKey: true })).toBe(false)
    expect(shouldOpenShortcutsDialog({ key: "k", metaKey: true })).toBe(false)
  })

  it("exposes grouped shortcut catalog covering global, wiki, and flow-atlas actions", () => {
    const ids = SHORTCUT_GROUPS.flatMap((group) => group.items.map((item) => item.id))
    expect(ids).toEqual(
      expect.arrayContaining([
        "global-search",
        "toggle-sidebar",
        "shortcuts-help",
        "wiki-edit",
        "wiki-save",
        "atlas-zoom-in",
        "atlas-zoom-out",
        "atlas-zoom-reset",
        "atlas-search",
      ]),
    )
  })
})
