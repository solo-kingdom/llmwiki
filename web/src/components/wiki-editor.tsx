import * as React from "react"
import { useBlocker } from "react-router"
import {
  AlertTriangleIcon,
  BoldIcon,
  Code2Icon,
  CodeIcon,
  Columns2Icon,
  EyeIcon,
  GitBranchIcon,
  Heading2Icon,
  Heading3Icon,
  Link2Icon,
  Loader2Icon,
  MessageSquareQuoteIcon,
  PencilIcon,
  RefreshCwIcon,
  SaveIcon,
  TableIcon,
  XIcon,
} from "lucide-react"
import { useConfirm } from "@/components/blocks/confirm"
import { Markdown, type MarkdownPreviewResolver } from "@/components/blocks/markdown"
import { ScrollRegion } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { isImeComposingEvent } from "@/lib/global-search-helpers"
import {
  detectWikilinkTrigger,
  prepareWikiMarkdown,
  type BlueprintLinkIndexItem,
} from "@/lib/wiki-links"
import type { Document, DocumentListItem } from "@/types"

export type WikiEditorMode = "edit" | "split" | "preview"

export interface WikiEditorProps {
  doc: Document
  documents: DocumentListItem[]
  linkIndex: ReadonlyMap<string, string>
  blueprintIndex?: ReadonlyMap<string, BlueprintLinkIndexItem>
  linkPreviewResolver?: MarkdownPreviewResolver | undefined
  blueprintCardResolver?: MarkdownPreviewResolver | undefined
  spaceId: string
  saving: boolean
  conflictInfo: { currentVersion?: number; expectedVersion?: number; message: string } | null
  onSave: (content: string, expectedVersion: number) => Promise<{ version: number } | void>
  onReloadLatest: () => Promise<{ content: string; version: number } | undefined>
  onExit: () => void
}

function insertAroundSelection(
  textarea: HTMLTextAreaElement,
  value: string,
  prefix: string,
  suffix: string,
  placeholder: string,
): { nextValue: string; nextStart: number; nextEnd: number } {
  const start = textarea.selectionStart
  const end = textarea.selectionEnd
  const selected = value.slice(start, end)
  const inner = selected || placeholder
  const nextValue = value.slice(0, start) + prefix + inner + suffix + value.slice(end)
  const nextStart = start + prefix.length
  const nextEnd = nextStart + inner.length
  return { nextValue, nextStart, nextEnd }
}

function insertBlockTemplate(
  textarea: HTMLTextAreaElement,
  value: string,
  template: string,
): { nextValue: string; nextPos: number } {
  const start = textarea.selectionStart
  const end = textarea.selectionEnd
  const before = value.slice(0, start)
  const after = value.slice(end)
  const leadingBreak = before.length > 0 && !before.endsWith("\n") ? "\n\n" : ""
  const trailingBreak = after.length > 0 && !after.startsWith("\n") ? "\n\n" : "\n"
  const inserted = `${leadingBreak}${template}${trailingBreak}`
  return {
    nextValue: before + inserted + after,
    nextPos: before.length + leadingBreak.length + template.length,
  }
}

export function WikiEditor({
  doc,
  documents,
  linkIndex,
  blueprintIndex,
  linkPreviewResolver,
  blueprintCardResolver,
  spaceId,
  saving,
  conflictInfo,
  onSave,
  onReloadLatest,
  onExit,
}: WikiEditorProps) {
  const confirm = useConfirm()
  const [draft, setDraft] = React.useState(doc.content ?? "")
  const [savedBaseline, setSavedBaseline] = React.useState(doc.content ?? "")
  const [baseVersion, setBaseVersion] = React.useState(doc.version)
  const [mode, setMode] = React.useState<WikiEditorMode>("split")
  const [cursorPos, setCursorPos] = React.useState(0)
  const [selectedSuggestionIndex, setSelectedSuggestionIndex] = React.useState(0)
  const [dismissedTriggerStart, setDismissedTriggerStart] = React.useState<number | null>(null)
  const textareaRef = React.useRef<HTMLTextAreaElement>(null)

  const isDirty = draft !== savedBaseline

  // Guard browser tab close / reload when there are unsaved changes.
  React.useEffect(() => {
    if (!isDirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", onBeforeUnload)
    return () => window.removeEventListener("beforeunload", onBeforeUnload)
  }, [isDirty])

  // Guard in-app route navigation (e.g. clicking another page in the sidebar) when dirty.
  const blocker = useBlocker(
    React.useCallback(
      ({ currentLocation, nextLocation }: { currentLocation: { pathname: string }; nextLocation: { pathname: string } }) =>
        isDirty && currentLocation.pathname !== nextLocation.pathname,
      [isDirty],
    ),
  )

  React.useEffect(() => {
    if (blocker.state !== "blocked") return
    let active = true
    void (async () => {
      const ok = await confirm({
        title: "放弃未保存的修改？",
        description: "当前页面尚有未保存的编辑，切换页面将丢失这些修改。",
        confirmLabel: "放弃并离开",
        destructive: true,
      })
      if (!active) return
      if (ok) blocker.proceed()
      else blocker.reset()
    })()
    return () => {
      active = false
    }
  }, [blocker, confirm])

  const handleSave = React.useCallback(async () => {
    if (saving) return
    try {
      const saved = await onSave(draft, baseVersion)
      setSavedBaseline(draft)
      if (saved && typeof saved.version === "number") {
        setBaseVersion(saved.version)
      }
    } catch {
      // Error feedback is handled by parent mutation; keep draft & baseVersion intact
    }
  }, [saving, onSave, draft, baseVersion])

  const handleExit = React.useCallback(async () => {
    if (isDirty) {
      const ok = await confirm({
        title: "放弃未保存的修改？",
        description: "退出编辑后未保存的内容将会丢失。",
        confirmLabel: "放弃修改",
        destructive: true,
      })
      if (!ok) return
    }
    onExit()
  }, [isDirty, confirm, onExit])

  const handleReload = React.useCallback(async () => {
    if (isDirty) {
      const ok = await confirm({
        title: "加载服务器最新版本？",
        description: "将覆盖当前编辑区的本地改动，建议先复制需要保留的内容。",
        confirmLabel: "加载最新",
        destructive: true,
      })
      if (!ok) return
    }
    const fresh = await onReloadLatest()
    if (fresh !== undefined) {
      setDraft(fresh.content)
      setSavedBaseline(fresh.content)
      setBaseVersion(fresh.version)
    }
  }, [isDirty, confirm, onReloadLatest])

  // Cmd/Ctrl+S save shortcut
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposingEvent(event)) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault()
        void handleSave()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [handleSave])

  // Wikilink `[[` autocomplete
  const rawTrigger = React.useMemo(() => detectWikilinkTrigger(draft, cursorPos), [draft, cursorPos])
  const activeTrigger =
    rawTrigger && rawTrigger.start !== dismissedTriggerStart ? rawTrigger : null

  const suggestions = React.useMemo(() => {
    if (!activeTrigger) return []
    const needle = activeTrigger.query.trim().toLowerCase()
    const filtered = documents.filter((item) => {
      if (item.id === doc.id) return false
      if (!needle) return true
      const title = (item.title || "").toLowerCase()
      const file = (item.filename || "").toLowerCase()
      const rel = (item.relative_path || "").toLowerCase()
      const aliases = (item.aliases ?? []).join(" ").toLowerCase()
      return (
        title.includes(needle) ||
        file.includes(needle) ||
        rel.includes(needle) ||
        aliases.includes(needle)
      )
    })
    return filtered.slice(0, 8)
  }, [activeTrigger, documents, doc.id])

  const clampedSuggestionIdx =
    suggestions.length > 0 ? Math.min(selectedSuggestionIndex, suggestions.length - 1) : 0

  const applyWikilinkSuggestion = React.useCallback(
    (item: DocumentListItem) => {
      if (!activeTrigger) return
      const targetPath = (item.relative_path || item.filename)
        .replace(/^\/+/, "")
        .replace(/^wiki\//i, "")
        .replace(/\.md$/i, "")
      const label = item.title || item.filename.replace(/\.md$/i, "")
      const snippet = targetPath.toLowerCase() === label.toLowerCase()
        ? `[[${label}]]`
        : `[[${targetPath}|${label}]]`
      const nextValue = draft.slice(0, activeTrigger.start) + snippet + draft.slice(cursorPos)
      const nextCursor = activeTrigger.start + snippet.length
      setDraft(nextValue)
      setCursorPos(nextCursor)
      setDismissedTriggerStart(null)
      setSelectedSuggestionIndex(0)
      window.requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el) return
        el.focus()
        el.setSelectionRange(nextCursor, nextCursor)
      })
    },
    [activeTrigger, draft, cursorPos],
  )

  const applyToolbarInline = (prefix: string, suffix: string, placeholder: string) => {
    const el = textareaRef.current
    if (!el) return
    const { nextValue, nextStart, nextEnd } = insertAroundSelection(el, draft, prefix, suffix, placeholder)
    setDraft(nextValue)
    setCursorPos(nextEnd)
    window.requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(nextStart, nextEnd)
    })
  }

  const applyToolbarBlock = (template: string) => {
    const el = textareaRef.current
    if (!el) return
    const { nextValue, nextPos } = insertBlockTemplate(el, draft, template)
    setDraft(nextValue)
    setCursorPos(nextPos)
    window.requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(nextPos, nextPos)
    })
  }

  const insertWikilinkStart = () => {
    const el = textareaRef.current
    if (!el) return
    const start = el.selectionStart
    const end = el.selectionEnd
    const selected = draft.slice(start, end)
    const nextValue = draft.slice(0, start) + `[[${selected}` + draft.slice(end)
    const nextPos = start + 2 + selected.length
    setDraft(nextValue)
    setCursorPos(nextPos)
    setDismissedTriggerStart(null)
    setSelectedSuggestionIndex(0)
    window.requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(nextPos, nextPos)
    })
  }

  const previewMarkdown = React.useMemo(
    () => prepareWikiMarkdown(draft, doc.title || doc.filename, linkIndex, spaceId, blueprintIndex),
    [draft, doc.title, doc.filename, linkIndex, spaceId, blueprintIndex],
  )

  return (
    <div className="llmwiki-editor-root">
      {/* Editor toolbar */}
      <div className="llmwiki-editor-toolbar">
        <div className="llmwiki-editor-toolbar-group" role="toolbar" aria-label="Markdown 快捷插入">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title="二级标题 (H2)"
            aria-label="二级标题"
            disabled={mode === "preview"}
            onClick={() => applyToolbarInline("## ", "", "二级标题")}
          >
            <Heading2Icon />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title="三级标题 (H3)"
            aria-label="三级标题"
            disabled={mode === "preview"}
            onClick={() => applyToolbarInline("### ", "", "三级标题")}
          >
            <Heading3Icon />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title="加粗"
            aria-label="加粗"
            disabled={mode === "preview"}
            onClick={() => applyToolbarInline("**", "**", "加粗文本")}
          >
            <BoldIcon />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title="行内代码"
            aria-label="行内代码"
            disabled={mode === "preview"}
            onClick={() => applyToolbarInline("`", "`", "code")}
          >
            <CodeIcon />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title="代码块"
            aria-label="代码块"
            disabled={mode === "preview"}
            onClick={() => applyToolbarBlock("```ts\n// code\n```")}
          >
            <Code2Icon />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title="插入 GFM 表格"
            aria-label="插入表格"
            disabled={mode === "preview"}
            onClick={() => applyToolbarBlock("| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |")}
          >
            <TableIcon />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title="插入 Callout 提示块"
            aria-label="插入提示块"
            disabled={mode === "preview"}
            onClick={() => applyToolbarBlock("> [!NOTE]\n> 在此输入关键提示或说明。")}
          >
            <MessageSquareQuoteIcon />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title="插入 Mermaid 图表"
            aria-label="插入 Mermaid 图表"
            disabled={mode === "preview"}
            onClick={() =>
              applyToolbarBlock("```mermaid\nflowchart LR\n  A[开始] --> B[处理] --> C[完成]\n```")
            }
          >
            <GitBranchIcon />
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            title="插入 Wiki 双链 [[页面]]"
            disabled={mode === "preview"}
            onClick={insertWikilinkStart}
          >
            <Link2Icon />
            <span>[[双链</span>
          </Button>
        </div>

        <div className="llmwiki-editor-toolbar-group">
          <div className="llmwiki-diff-mode-group" role="group" aria-label="编辑模式">
            <button
              type="button"
              className="llmwiki-diff-mode-btn"
              data-active={mode === "edit" ? "true" : "false"}
              aria-pressed={mode === "edit"}
              onClick={() => setMode("edit")}
            >
              <PencilIcon className="size-3" />
              <span>编辑</span>
            </button>
            <button
              type="button"
              className="llmwiki-diff-mode-btn"
              data-active={mode === "split" ? "true" : "false"}
              aria-pressed={mode === "split"}
              onClick={() => setMode("split")}
            >
              <Columns2Icon className="size-3" />
              <span>分屏</span>
            </button>
            <button
              type="button"
              className="llmwiki-diff-mode-btn"
              data-active={mode === "preview" ? "true" : "false"}
              aria-pressed={mode === "preview"}
              onClick={() => setMode("preview")}
            >
              <EyeIcon className="size-3" />
              <span>预览</span>
            </button>
          </div>
          {isDirty ? (
            <Badge variant="outline" className="text-[11px]">未保存</Badge>
          ) : (
            <Badge variant="secondary" className="text-[11px]">已同步 v{baseVersion}</Badge>
          )}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={saving}
            onClick={() => void handleExit()}
          >
            <XIcon />
            <span>退出</span>
          </Button>
          <Button
            type="button"
            size="xs"
            disabled={saving || !isDirty}
            title="保存 (⌘S / Ctrl+S)"
            onClick={() => void handleSave()}
          >
            {saving ? <Loader2Icon className="animate-spin" /> : <SaveIcon />}
            <span>保存</span>
          </Button>
        </div>
      </div>

      {/* Optimistic concurrency 409 conflict banner */}
      {conflictInfo ? (
        <div className="llmwiki-editor-conflict" role="alert">
          <AlertTriangleIcon className="size-4 shrink-0 llmwiki-tone-amber" aria-hidden="true" />
          <div className="min-w-0 flex-1 text-xs">
            <strong className="font-semibold text-foreground">版本冲突：</strong>
            <span>
              {conflictInfo.message}
              {conflictInfo.currentVersion !== undefined
                ? `（服务器当前版本 v${conflictInfo.currentVersion}，当前草稿基于 v${conflictInfo.expectedVersion ?? baseVersion}）`
                : ""}
            </span>
          </div>
          <Button type="button" size="xs" variant="outline" onClick={() => void handleReload()}>
            <RefreshCwIcon />
            <span>加载最新版</span>
          </Button>
        </div>
      ) : null}

      {/* Split / single editor & preview panes */}
      <div className="llmwiki-editor-panes" data-mode={mode}>
        {mode !== "preview" ? (
          <div className="llmwiki-editor-input-pane">
            <textarea
              ref={textareaRef}
              aria-label="编辑 Markdown 正文"
              className="llmwiki-editor-textarea"
              value={draft}
              spellCheck={false}
              onChange={(event) => {
                setDraft(event.target.value)
                setCursorPos(event.target.selectionStart)
                setDismissedTriggerStart(null)
                setSelectedSuggestionIndex(0)
              }}
              onSelect={(event) => {
                setCursorPos(event.currentTarget.selectionStart)
              }}
              onKeyDown={(event) => {
                if (isImeComposingEvent(event.nativeEvent)) return
                if (activeTrigger && suggestions.length > 0) {
                  if (event.key === "ArrowDown") {
                    event.preventDefault()
                    setSelectedSuggestionIndex((prev) => (prev + 1) % suggestions.length)
                    return
                  }
                  if (event.key === "ArrowUp") {
                    event.preventDefault()
                    setSelectedSuggestionIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length)
                    return
                  }
                  if (event.key === "Enter" || event.key === "Tab") {
                    event.preventDefault()
                    const picked = suggestions[clampedSuggestionIdx]
                    if (picked) applyWikilinkSuggestion(picked)
                    return
                  }
                  if (event.key === "Escape") {
                    event.preventDefault()
                    setDismissedTriggerStart(activeTrigger.start)
                    return
                  }
                }
                if (event.key === "Tab") {
                  event.preventDefault()
                  const el = event.currentTarget
                  const start = el.selectionStart
                  const end = el.selectionEnd
                  const nextValue = draft.slice(0, start) + "  " + draft.slice(end)
                  setDraft(nextValue)
                  setCursorPos(start + 2)
                  window.requestAnimationFrame(() => {
                    el.setSelectionRange(start + 2, start + 2)
                  })
                }
              }}
            />

            {activeTrigger && suggestions.length > 0 ? (
              <div
                className="llmwiki-wikilink-suggest"
                role="listbox"
                aria-label="插入 Wiki 双链建议"
              >
                <div className="llmwiki-wikilink-suggest-head">
                  <span>双链补全（↑↓ 选择，↵/Tab 插入，Esc 关闭）</span>
                </div>
                {suggestions.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={idx === clampedSuggestionIdx}
                    className="llmwiki-wikilink-suggest-item"
                    data-active={idx === clampedSuggestionIdx ? "true" : "false"}
                    onMouseDown={(e) => {
                      e.preventDefault()
                      applyWikilinkSuggestion(item)
                    }}
                  >
                    <span className="truncate font-medium text-foreground">
                      {item.title || item.filename}
                    </span>
                    <span className="truncate font-mono text-[11px] text-muted-foreground">
                      {(item.relative_path || item.filename).replace(/^wiki\//i, "")}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {mode !== "edit" ? (
          <div className="llmwiki-editor-preview-pane">
            <ScrollRegion name="editor-preview" label="实时预览">
              <div className="llmwiki-editor-preview-inner">
                <header className="mb-5 border-b border-border/70 pb-3">
                  <div className="text-xl font-semibold tracking-[-0.02em] text-foreground">
                    {doc.title || doc.filename}
                  </div>
                </header>
                <Markdown
                  linkPreviewResolver={linkPreviewResolver}
                  blueprintCardResolver={blueprintCardResolver}
                >
                  {previewMarkdown || "_（空页面）_"}
                </Markdown>
              </div>
            </ScrollRegion>
          </div>
        ) : null}
      </div>
    </div>
  )
}
