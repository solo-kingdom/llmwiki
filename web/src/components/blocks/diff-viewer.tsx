import * as React from "react"
import { diffLines, diffWordsWithSpace, parsePatch } from "diff"
import { ChevronDownIcon, ChevronRightIcon, Columns2Icon, Rows2Icon } from "lucide-react"
import { cn } from "cn"

export type DiffLineKind = "context" | "add" | "del" | "hunk"

export interface InlineDiffSpan {
  text: string
  emphasis: boolean
}

export interface DiffLine {
  kind: DiffLineKind
  oldLine: number | null
  newLine: number | null
  text: string
  spans?: InlineDiffSpan[]
}

export interface DiffSplitRow {
  left: DiffLine | null
  right: DiffLine | null
  isHunkHeader?: boolean
  hunkText?: string
}

export interface DiffFileModel {
  id: string
  title: string
  oldPath?: string
  newPath?: string
  additions: number
  deletions: number
  lines: DiffLine[]
}

function cleanDiffPath(raw: string | undefined): string {
  if (!raw) return ""
  const trimmed = raw.trim()
  if (trimmed === "/dev/null") return ""
  return trimmed.replace(/^[ab]\//, "")
}

function splitChangeLines(value: string): string[] {
  if (!value) return []
  const raw = value.split("\n")
  if (raw.length > 0 && raw[raw.length - 1] === "") {
    raw.pop()
  }
  return raw
}

/** Attach inline word-level highlight spans to consecutive paired del/add lines. */
function annotateWordDiffs(lines: DiffLine[]): DiffLine[] {
  const result = lines.map((line) => ({ ...line }))
  let i = 0
  while (i < result.length) {
    if (result[i]?.kind !== "del") {
      i += 1
      continue
    }
    const delStart = i
    while (i < result.length && result[i]?.kind === "del") i += 1
    const addStart = i
    while (i < result.length && result[i]?.kind === "add") i += 1
    const delCount = addStart - delStart
    const addCount = i - addStart
    const pairs = Math.min(delCount, addCount)
    for (let k = 0; k < pairs; k += 1) {
      const delLine = result[delStart + k]!
      const addLine = result[addStart + k]!
      if (delLine.text.length > 500 || addLine.text.length > 500) continue
      const changes = diffWordsWithSpace(delLine.text, addLine.text)
      const delSpans: InlineDiffSpan[] = []
      const addSpans: InlineDiffSpan[] = []
      for (const part of changes) {
        if (part.removed) {
          delSpans.push({ text: part.value, emphasis: true })
        } else if (part.added) {
          addSpans.push({ text: part.value, emphasis: true })
        } else {
          delSpans.push({ text: part.value, emphasis: false })
          addSpans.push({ text: part.value, emphasis: false })
        }
      }
      delLine.spans = delSpans
      addLine.spans = addSpans
    }
  }
  return result
}

/** Parse a unified diff string (single or multi-file) into structured file diff models. */
export function parseUnifiedDiff(unifiedDiff: string): DiffFileModel[] {
  if (!unifiedDiff.trim()) return []
  const patches = parsePatch(unifiedDiff)
  const files: DiffFileModel[] = []

  patches.forEach((patch, index) => {
    const oldPath = cleanDiffPath(patch.oldFileName)
    const newPath = cleanDiffPath(patch.newFileName)
    const title = newPath || oldPath || `文件 #${index + 1}`
    const lines: DiffLine[] = []
    let additions = 0
    let deletions = 0

    for (const hunk of patch.hunks) {
      lines.push({
        kind: "hunk",
        oldLine: null,
        newLine: null,
        text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      })
      let oldCursor = hunk.oldStart
      let newCursor = hunk.newStart
      for (const rawLine of hunk.lines) {
        if (rawLine.startsWith("\\")) continue
        const prefix = rawLine[0]
        const text = rawLine.slice(1)
        if (prefix === "+") {
          additions += 1
          lines.push({ kind: "add", oldLine: null, newLine: newCursor, text })
          newCursor += 1
        } else if (prefix === "-") {
          deletions += 1
          lines.push({ kind: "del", oldLine: oldCursor, newLine: null, text })
          oldCursor += 1
        } else {
          lines.push({
            kind: "context",
            oldLine: oldCursor,
            newLine: newCursor,
            text: prefix === " " ? text : rawLine,
          })
          oldCursor += 1
          newCursor += 1
        }
      }
    }

    if (lines.length === 0 && !oldPath && !newPath) return
    files.push({
      id: `${title}-${index}`,
      title,
      ...(oldPath ? { oldPath } : {}),
      ...(newPath ? { newPath } : {}),
      additions,
      deletions,
      lines: annotateWordDiffs(lines),
    })
  })

  return files
}

/** Build a structured DiffFileModel from two text strings using `diffLines`, folding long unchanged context. */
export function buildTextDiffModel(
  oldText: string,
  newText: string,
  options: { title?: string; contextLines?: number; showAllContext?: boolean } = {},
): DiffFileModel {
  const title = options.title || "内容对比"
  const contextLines = Math.max(0, options.contextLines ?? 3)
  const changes = diffLines(oldText, newText)
  const allLines: DiffLine[] = []
  let oldCursor = 1
  let newCursor = 1
  let additions = 0
  let deletions = 0

  for (const part of changes) {
    const partLines = splitChangeLines(part.value)
    for (const text of partLines) {
      if (part.added) {
        additions += 1
        allLines.push({ kind: "add", oldLine: null, newLine: newCursor, text })
        newCursor += 1
      } else if (part.removed) {
        deletions += 1
        allLines.push({ kind: "del", oldLine: oldCursor, newLine: null, text })
        oldCursor += 1
      } else {
        allLines.push({ kind: "context", oldLine: oldCursor, newLine: newCursor, text })
        oldCursor += 1
        newCursor += 1
      }
    }
  }

  if (additions === 0 && deletions === 0) {
    return { id: "text-diff", title, additions: 0, deletions: 0, lines: [] }
  }

  if (options.showAllContext) {
    return {
      id: "text-diff",
      title,
      additions,
      deletions,
      lines: annotateWordDiffs(allLines),
    }
  }

  // Collapse unchanged stretches longer than contextLines * 2 + 2 into hunk separators.
  const changeIndexes: number[] = []
  allLines.forEach((line, idx) => {
    if (line.kind !== "context") changeIndexes.push(idx)
  })
  const ranges: Array<{ start: number; end: number }> = []
  for (const idx of changeIndexes) {
    const start = Math.max(0, idx - contextLines)
    const end = Math.min(allLines.length - 1, idx + contextLines)
    const last = ranges[ranges.length - 1]
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end)
    } else {
      ranges.push({ start, end })
    }
  }

  const folded: DiffLine[] = []
  let prevEnd = -1
  for (const range of ranges) {
    const skipped = range.start - (prevEnd + 1)
    if (skipped > 0) {
      folded.push({
        kind: "hunk",
        oldLine: null,
        newLine: null,
        text: `⋯ 省略 ${skipped} 行未变更上下文 ⋯`,
      })
    }
    for (let i = range.start; i <= range.end; i += 1) {
      folded.push(allLines[i]!)
    }
    prevEnd = range.end
  }
  const trailingSkipped = allLines.length - 1 - prevEnd
  if (trailingSkipped > 0) {
    folded.push({
      kind: "hunk",
      oldLine: null,
      newLine: null,
      text: `⋯ 省略 ${trailingSkipped} 行未变更上下文 ⋯`,
    })
  }

  return {
    id: "text-diff",
    title,
    additions,
    deletions,
    lines: annotateWordDiffs(folded),
  }
}

/** Pair consecutive del/add runs side-by-side for Split view rendering. */
export function buildSplitRows(lines: DiffLine[]): DiffSplitRow[] {
  const rows: DiffSplitRow[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (line.kind === "hunk") {
      rows.push({ left: null, right: null, isHunkHeader: true, hunkText: line.text })
      i += 1
      continue
    }
    if (line.kind === "context") {
      rows.push({ left: line, right: line })
      i += 1
      continue
    }
    const dels: DiffLine[] = []
    const adds: DiffLine[] = []
    while (i < lines.length && lines[i]?.kind === "del") {
      dels.push(lines[i]!)
      i += 1
    }
    while (i < lines.length && lines[i]?.kind === "add") {
      adds.push(lines[i]!)
      i += 1
    }
    const count = Math.max(dels.length, adds.length)
    for (let k = 0; k < count; k += 1) {
      rows.push({
        left: dels[k] ?? null,
        right: adds[k] ?? null,
      })
    }
  }
  return rows
}

function DiffLineContent({ line }: { line: DiffLine }) {
  if (!line.spans || line.spans.length === 0) {
    return <>{line.text || " "}</>
  }
  const markClass = line.kind === "add" ? "llmwiki-diff-word-add" : "llmwiki-diff-word-del"
  return (
    <>
      {line.spans.map((span, idx) =>
        span.emphasis ? (
          <span key={idx} className={markClass}>
            {span.text}
          </span>
        ) : (
          <React.Fragment key={idx}>{span.text}</React.Fragment>
        ),
      )}
    </>
  )
}

export type DiffViewMode = "unified" | "split"

export interface DiffViewerProps {
  /** Preformatted unified diff text (supports multiple files). */
  unifiedDiff?: string
  /** Left/original text for live diff computation. */
  oldText?: string
  /** Right/updated text for live diff computation. */
  newText?: string
  /** Header title when comparing `oldText` and `newText`. */
  title?: string
  /** Initial layout mode ("unified" | "split"). */
  defaultMode?: DiffViewMode
  /** Max height of scrollable diff body (default: "30rem"). */
  maxHeight?: string
  /** Empty state message when no differences exist. */
  emptyMessage?: string
  className?: string
}

export function DiffViewer({
  unifiedDiff,
  oldText,
  newText,
  title,
  defaultMode = "unified",
  maxHeight = "30rem",
  emptyMessage = "没有差异",
  className,
}: DiffViewerProps) {
  const [mode, setMode] = React.useState<DiffViewMode>(defaultMode)
  const [showAllContext, setShowAllContext] = React.useState(false)
  const [collapsedFiles, setCollapsedFiles] = React.useState<Record<string, boolean>>({})

  const isTextMode = unifiedDiff === undefined && (oldText !== undefined || newText !== undefined)

  const files = React.useMemo<DiffFileModel[]>(() => {
    if (unifiedDiff !== undefined) {
      return parseUnifiedDiff(unifiedDiff)
    }
    if (oldText !== undefined || newText !== undefined) {
      const model = buildTextDiffModel(oldText ?? "", newText ?? "", {
        ...(title !== undefined ? { title } : {}),
        showAllContext,
      })
      return model.lines.length > 0 ? [model] : []
    }
    return []
  }, [unifiedDiff, oldText, newText, title, showAllContext])

  const totals = React.useMemo(() => {
    let additions = 0
    let deletions = 0
    for (const f of files) {
      additions += f.additions
      deletions += f.deletions
    }
    return { additions, deletions }
  }, [files])

  const toggleFile = React.useCallback((fileId: string) => {
    setCollapsedFiles((prev) => ({ ...prev, [fileId]: !prev[fileId] }))
  }, [])

  if (files.length === 0) {
    return (
      <div className={cn("llmwiki-diff-empty", className)} role="status">
        {emptyMessage}
      </div>
    )
  }

  return (
    <div className={cn("llmwiki-diff-root", className)}>
      <div className="llmwiki-diff-toolbar">
        <div className="llmwiki-diff-stats">
          <span className="text-muted-foreground">{files.length} 个文件</span>
          <span className="llmwiki-diff-stat-add">+{totals.additions}</span>
          <span className="llmwiki-diff-stat-del">-{totals.deletions}</span>
        </div>
        <div className="llmwiki-diff-toolbar-actions">
          {isTextMode ? (
            <button
              type="button"
              className="llmwiki-diff-mode-btn"
              data-active={showAllContext ? "true" : "false"}
              onClick={() => setShowAllContext((prev) => !prev)}
            >
              {showAllContext ? "折叠未变行" : "展开全文"}
            </button>
          ) : null}
          <div className="llmwiki-diff-mode-group" role="group" aria-label="Diff 视图模式">
            <button
              type="button"
              className="llmwiki-diff-mode-btn"
              data-active={mode === "unified" ? "true" : "false"}
              aria-pressed={mode === "unified"}
              onClick={() => setMode("unified")}
            >
              <Rows2Icon className="size-3.5" />
              <span>Unified</span>
            </button>
            <button
              type="button"
              className="llmwiki-diff-mode-btn"
              data-active={mode === "split" ? "true" : "false"}
              aria-pressed={mode === "split"}
              onClick={() => setMode("split")}
            >
              <Columns2Icon className="size-3.5" />
              <span>Split</span>
            </button>
          </div>
        </div>
      </div>

      <div className="llmwiki-diff-files" style={{ maxHeight }}>
        {files.map((file) => {
          const collapsed = Boolean(collapsedFiles[file.id])
          const splitRows = mode === "split" && !collapsed ? buildSplitRows(file.lines) : null
          return (
            <section key={file.id} className="llmwiki-diff-file">
              <button
                type="button"
                className="llmwiki-diff-file-header"
                aria-expanded={!collapsed}
                onClick={() => toggleFile(file.id)}
              >
                <span className="llmwiki-diff-file-title">
                  {collapsed ? (
                    <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate font-mono">{file.title}</span>
                </span>
                <span className="llmwiki-diff-file-counts">
                  <span className="llmwiki-diff-stat-add">+{file.additions}</span>
                  <span className="llmwiki-diff-stat-del">-{file.deletions}</span>
                </span>
              </button>

              {!collapsed ? (
                <div className="llmwiki-diff-scroll">
                  {mode === "unified" ? (
                    <div className="llmwiki-diff-table llmwiki-diff-table--unified" role="region" aria-label={file.title}>
                      {file.lines.map((line, idx) =>
                        line.kind === "hunk" ? (
                          <div key={idx} className="llmwiki-diff-hunk">
                            {line.text}
                          </div>
                        ) : (
                          <div key={idx} className={cn("llmwiki-diff-row", `llmwiki-diff-row--${line.kind}`)}>
                            <span className="llmwiki-diff-ln">{line.oldLine ?? ""}</span>
                            <span className="llmwiki-diff-ln">{line.newLine ?? ""}</span>
                            <span className="llmwiki-diff-sign" aria-hidden="true">
                              {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
                            </span>
                            <span className="llmwiki-diff-code">
                              <DiffLineContent line={line} />
                            </span>
                          </div>
                        ),
                      )}
                    </div>
                  ) : (
                    <div className="llmwiki-diff-table llmwiki-diff-table--split" role="region" aria-label={file.title}>
                      {(splitRows ?? []).map((row, idx) =>
                        row.isHunkHeader ? (
                          <div key={idx} className="llmwiki-diff-hunk llmwiki-diff-hunk--split">
                            {row.hunkText}
                          </div>
                        ) : (
                          <div key={idx} className="llmwiki-diff-split-row">
                            <div
                              className={cn(
                                "llmwiki-diff-split-cell",
                                row.left ? `llmwiki-diff-row--${row.left.kind}` : "llmwiki-diff-row--empty",
                              )}
                            >
                              <span className="llmwiki-diff-ln">{row.left?.oldLine ?? ""}</span>
                              <span className="llmwiki-diff-sign" aria-hidden="true">
                                {row.left?.kind === "del" ? "-" : " "}
                              </span>
                              <span className="llmwiki-diff-code">
                                {row.left ? <DiffLineContent line={row.left} /> : " "}
                              </span>
                            </div>
                            <div
                              className={cn(
                                "llmwiki-diff-split-cell",
                                row.right ? `llmwiki-diff-row--${row.right.kind}` : "llmwiki-diff-row--empty",
                              )}
                            >
                              <span className="llmwiki-diff-ln">{row.right?.newLine ?? ""}</span>
                              <span className="llmwiki-diff-sign" aria-hidden="true">
                                {row.right?.kind === "add" ? "+" : " "}
                              </span>
                              <span className="llmwiki-diff-code">
                                {row.right ? <DiffLineContent line={row.right} /> : " "}
                              </span>
                            </div>
                          </div>
                        ),
                      )}
                    </div>
                  )}
                </div>
              ) : null}
            </section>
          )
        })}
      </div>
    </div>
  )
}
