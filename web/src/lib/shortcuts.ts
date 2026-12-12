import { isImeComposingEvent } from "@/lib/global-search-helpers"

export const GLOBAL_SEARCH_EVENT = "llmwiki:open-global-search"
export const SHORTCUTS_DIALOG_EVENT = "llmwiki:open-shortcuts"

export type ShortcutToken = "mod" | "shift" | "alt" | "enter" | "esc" | (string & {})

export interface ShortcutEntry {
  id: string
  keys: readonly ShortcutToken[]
  label: string
  description?: string
}

export interface ShortcutGroup {
  id: string
  title: string
  items: readonly ShortcutEntry[]
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    id: "global",
    title: "全局导航",
    items: [
      { id: "global-search", keys: ["mod", "K"], label: "全局搜索与命令面板", description: "跨 Wiki、档案、蓝图与快捷动作检索" },
      { id: "toggle-sidebar", keys: ["mod", "B"], label: "展开 / 收起主侧边栏" },
      { id: "shortcuts-help", keys: ["?"], label: "打开快捷键速查表" },
      { id: "close-overlay", keys: ["esc"], label: "关闭当前弹窗或抽屉" },
    ],
  },
  {
    id: "wiki",
    title: "Wiki 阅读与编辑",
    items: [
      { id: "wiki-edit", keys: ["E"], label: "进入当前页面编辑模式", description: "仅可写空间有效" },
      { id: "wiki-save", keys: ["mod", "S"], label: "保存编辑内容", description: "支持并发版本冲突检测" },
    ],
  },
  {
    id: "flow-atlas",
    title: "蓝图 Flow Atlas 画布",
    items: [
      { id: "atlas-zoom-in", keys: ["+"], label: "放大画布" },
      { id: "atlas-zoom-out", keys: ["-"], label: "缩小画布" },
      { id: "atlas-zoom-reset", keys: ["0"], label: "适配视图 / 重置缩放" },
      { id: "atlas-search", keys: ["/"], label: "聚焦画布概念与节点搜索" },
      { id: "atlas-clear", keys: ["esc"], label: "清空画布高亮或退出全屏" },
    ],
  },
]

export function isMacPlatform(platformHint?: string): boolean {
  const hint =
    platformHint !== undefined
      ? platformHint
      : typeof navigator !== "undefined"
        ? `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`
        : ""
  return /(mac|iphone|ipad|ipod)/i.test(hint)
}

export function formatShortcutKey(token: ShortcutToken, isMac: boolean): string {
  switch (token) {
    case "mod":
      return isMac ? "⌘" : "Ctrl"
    case "shift":
      return isMac ? "⇧" : "Shift"
    case "alt":
      return isMac ? "⌥" : "Alt"
    case "enter":
      return "↵"
    case "esc":
      return "Esc"
    default:
      return token
  }
}

export function formatShortcutCombo(tokens: readonly ShortcutToken[], isMac: boolean): string {
  const formatted = tokens.map((token) => formatShortcutKey(token, isMac))
  return isMac ? formatted.join("") : formatted.join("+")
}

export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false
  const el = target as {
    tagName?: string
    isContentEditable?: boolean
    closest?: (selector: string) => unknown
  }
  const tag = (el.tagName ?? "").toUpperCase()
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true
  if (el.isContentEditable) return true
  if (typeof el.closest === "function") {
    if (el.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"]')) {
      return true
    }
  }
  return false
}

export interface ShortcutKeyEventLike {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  isComposing?: boolean
  keyCode?: number
  target?: EventTarget | null
}

export function shouldOpenShortcutsDialog(event: ShortcutKeyEventLike): boolean {
  if (isImeComposingEvent(event)) return false
  if (event.metaKey || event.ctrlKey || event.altKey) return false
  if (isEditableShortcutTarget(event.target ?? null)) return false
  return event.key === "?"
}

export function openGlobalSearch(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(GLOBAL_SEARCH_EVENT))
  }
}

export function openShortcutsDialog(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SHORTCUTS_DIALOG_EVENT))
  }
}
