import * as React from "react"
import { ChevronDownIcon, ChevronRightIcon, CopyIcon, SearchIcon } from "lucide-react"
import { notify } from "@/components/blocks/notify"
import { prettyJson } from "./geometry"

interface JsonConfigViewerProps {
  title: string
  subtitle?: string | undefined
  content: string
  note?: string | undefined
  defaultOpen?: boolean | undefined
  openOnMount?: boolean | undefined
}

function tryParseJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = raw.trim()
  if (!trimmed || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) return { ok: false }
  try {
    return { ok: true, value: JSON.parse(trimmed) as unknown }
  } catch {
    return { ok: false }
  }
}

function scalarMatches(val: unknown, ql: string): boolean {
  if (!ql) return false
  if (val === null) return "null".includes(ql)
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return String(val).toLowerCase().includes(ql)
  }
  return false
}

function subtreeMatches(val: unknown, keyLabel: string | undefined, ql: string): boolean {
  if (!ql) return true
  if (keyLabel && keyLabel.toLowerCase().includes(ql)) return true
  if (val === null || typeof val !== "object") return scalarMatches(val, ql)
  if (Array.isArray(val)) {
    return val.some((item, idx) => subtreeMatches(item, `[${idx}]`, ql))
  }
  return Object.entries(val as Record<string, unknown>).some(([k, v]) => subtreeMatches(v, k, ql))
}

function previewSummary(val: unknown): string {
  if (Array.isArray(val)) return `Array(${val.length})`
  if (val && typeof val === "object") {
    const keys = Object.keys(val as Record<string, unknown>)
    const head = keys.slice(0, 3).join(", ")
    return `{ ${head}${keys.length > 3 ? `, …+${keys.length - 3}` : ""} }`
  }
  return String(val)
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const q = query.trim()
  if (!q) return <>{text}</>
  const lower = text.toLowerCase()
  const ql = q.toLowerCase()
  const parts: React.ReactNode[] = []
  let pos = 0
  let hitIdx = 0
  while (pos < text.length) {
    const found = lower.indexOf(ql, pos)
    if (found < 0) {
      parts.push(text.slice(pos))
      break
    }
    if (found > pos) parts.push(text.slice(pos, found))
    parts.push(
      <mark key={hitIdx} className="fa-jt-mark">
        {text.slice(found, found + q.length)}
      </mark>,
    )
    hitIdx += 1
    pos = found + q.length
  }
  return <>{parts}</>
}

interface JsonTreeNodeProps {
  value: unknown
  keyLabel?: string
  depth: number
  query: string
  onlyMatches: boolean
  expandEpoch: number
  expandMode: "default" | "all" | "none"
}

function JsonTreeNode({
  value,
  keyLabel,
  depth,
  query,
  onlyMatches,
  expandEpoch,
  expandMode,
}: JsonTreeNodeProps) {
  const ql = query.trim().toLowerCase()
  const isContainer = value !== null && typeof value === "object"
  const selfMatched = Boolean(ql) && subtreeMatches(value, keyLabel, ql)

  const defaultOpen =
    expandMode === "all" ? true : expandMode === "none" ? depth === 0 : depth < 2
  const [manualToggle, setManualToggle] = React.useState<{ epoch: number; open: boolean } | null>(null)
  const open =
    ql && selfMatched
      ? true
      : manualToggle?.epoch === expandEpoch
        ? manualToggle.open
        : defaultOpen

  if (onlyMatches && ql && !selfMatched) {
    return null
  }

  if (!isContainer) {
    const valClass =
      typeof value === "string"
        ? "fa-jt-str"
        : typeof value === "number"
          ? "fa-jt-num"
          : typeof value === "boolean"
            ? "fa-jt-bool"
            : "fa-jt-null"
    const rendered = typeof value === "string" ? JSON.stringify(value) : String(value)
    return (
      <div className="fa-jt-leaf">
        {keyLabel !== undefined ? (
          <span className="fa-jt-key">
            <HighlightedText text={keyLabel} query={query} />
            <span className="fa-jt-punct">: </span>
          </span>
        ) : null}
        <span className={valClass}>
          <HighlightedText text={rendered} query={query} />
        </span>
      </div>
    )
  }

  const entries: Array<[string, unknown]> = Array.isArray(value)
    ? value.map((item, idx) => [`[${idx}]`, item])
    : Object.entries(value as Record<string, unknown>)

  return (
    <div className="fa-jt-branch">
      <button
        type="button"
        className="fa-jt-toggle"
        onClick={() => setManualToggle({ epoch: expandEpoch, open: !open })}
        aria-expanded={open}
      >
        {open ? <ChevronDownIcon className="fa-jt-chev" /> : <ChevronRightIcon className="fa-jt-chev" />}
        {keyLabel !== undefined ? (
          <span className="fa-jt-key">
            <HighlightedText text={keyLabel} query={query} />
            <span className="fa-jt-punct">: </span>
          </span>
        ) : null}
        <span className="fa-jt-summary">{previewSummary(value)}</span>
      </button>
      {open ? (
        <div className="fa-jt-children">
          {entries.length === 0 ? (
            <div className="fa-jt-empty">{Array.isArray(value) ? "[]" : "{}"}</div>
          ) : (
            entries.map(([childKey, childVal]) => (
              <JsonTreeNode
                key={childKey}
                value={childVal}
                keyLabel={childKey}
                depth={depth + 1}
                query={query}
                onlyMatches={onlyMatches}
                expandEpoch={expandEpoch}
                expandMode={expandMode}
              />
            ))
          )}
        </div>
      ) : null}
    </div>
  )
}

export function JsonConfigViewer({
  title,
  subtitle,
  content,
  note,
  defaultOpen = false,
  openOnMount,
}: JsonConfigViewerProps) {
  const [open, setOpen] = React.useState(openOnMount ?? defaultOpen)
  const formatted = React.useMemo(() => prettyJson(content), [content])
  const lines = React.useMemo(() => (formatted ? formatted.split("\n") : []), [formatted])
  const parsedJson = React.useMemo(() => tryParseJson(formatted), [formatted])
  const isLargeJson = parsedJson.ok && lines.length > 16
  const isLargeText = !parsedJson.ok && lines.length > 16

  const [viewMode, setViewMode] = React.useState<"tree" | "raw">(isLargeJson ? "tree" : "raw")
  const [query, setQuery] = React.useState("")
  const [onlyMatches, setOnlyMatches] = React.useState(false)
  const [expandMode, setExpandMode] = React.useState<"default" | "all" | "none">("default")
  const [expandEpoch, setExpandEpoch] = React.useState(0)
  const [activeHitIdx, setActiveHitIdx] = React.useState(0)

  const matchingLineIndices = React.useMemo(() => {
    const ql = query.trim().toLowerCase()
    if (!ql) return []
    const hits: number[] = []
    lines.forEach((line, idx) => {
      if (line.toLowerCase().includes(ql)) hits.push(idx)
    })
    return hits
  }, [lines, query])

  const safeHitIdx =
    matchingLineIndices.length === 0 ? 0 : activeHitIdx % matchingLineIndices.length

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatted)
      notify.success("已复制到剪贴板")
    } catch {
      notify.error("复制失败")
    }
  }

  const showToolbar = isLargeJson || isLargeText || (parsedJson.ok && lines.length > 8)

  return (
    <div className="fa-fold-card">
      <div className="fa-fold-head">
        <button
          type="button"
          className="fa-fold-toggle"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          {open ? <ChevronDownIcon className="fa-jt-chev" /> : <ChevronRightIcon className="fa-jt-chev" />}
          <span className="fa-fold-title">{title}</span>
          {lines.length > 0 ? <span className="fa-fold-count">{lines.length} 行</span> : null}
        </button>
        <button type="button" className="fa-mini-btn" onClick={() => void handleCopy()}>
          <CopyIcon className="fa-mini-icon" />
          <span>复制</span>
        </button>
      </div>
      {open ? (
        <div className="fa-fold-body">
          {subtitle ? <div className="fa-fold-meta">{subtitle}</div> : null}
          {note ? <div className="fa-fold-meta">{note}</div> : null}
          {showToolbar ? (
            <div className="fa-cfg-toolbar">
              <div className="fa-cfg-search-wrap">
                <SearchIcon className="fa-cfg-search-ico" />
                <input
                  type="text"
                  className="fa-cfg-search-input"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    setActiveHitIdx(0)
                  }}
                  placeholder="快搜字段或值…"
                  aria-label="快搜配置字段或值"
                />
                {query.trim() ? (
                  <span className="fa-cfg-hit-count">
                    {matchingLineIndices.length} 处命中
                  </span>
                ) : null}
              </div>

              {parsedJson.ok ? (
                <div className="fa-cfg-actions">
                  {viewMode === "tree" ? (
                    <>
                      <button
                        type="button"
                        className={`fa-cfg-pill ${onlyMatches ? "is-active" : ""}`}
                        onClick={() => setOnlyMatches((v) => !v)}
                      >
                        仅看命中
                      </button>
                      <button
                        type="button"
                        className="fa-cfg-pill"
                        onClick={() => {
                          setExpandMode("all")
                          setExpandEpoch((n) => n + 1)
                        }}
                      >
                        全展
                      </button>
                      <button
                        type="button"
                        className="fa-cfg-pill"
                        onClick={() => {
                          setExpandMode("none")
                          setExpandEpoch((n) => n + 1)
                        }}
                      >
                        折叠
                      </button>
                    </>
                  ) : null}
                  <button
                    type="button"
                    className={`fa-cfg-pill ${viewMode === "tree" ? "is-active" : ""}`}
                    onClick={() => setViewMode((m) => (m === "tree" ? "raw" : "tree"))}
                  >
                    {viewMode === "tree" ? "切原文" : "切折叠树"}
                  </button>
                </div>
              ) : matchingLineIndices.length > 0 ? (
                <div className="fa-cfg-actions">
                  <button
                    type="button"
                    className="fa-cfg-pill"
                    onClick={() =>
                      setActiveHitIdx((prev) =>
                        (prev - 1 + matchingLineIndices.length) % matchingLineIndices.length,
                      )
                    }
                  >
                    上一处
                  </button>
                  <button
                    type="button"
                    className="fa-cfg-pill"
                    onClick={() =>
                      setActiveHitIdx((prev) => (prev + 1) % matchingLineIndices.length)
                    }
                  >
                    下一处 ({safeHitIdx + 1}/{matchingLineIndices.length})
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {parsedJson.ok && viewMode === "tree" ? (
            <div className="fa-json-tree">
              <JsonTreeNode
                value={parsedJson.value}
                depth={0}
                query={query}
                onlyMatches={onlyMatches}
                expandEpoch={expandEpoch}
                expandMode={expandMode}
              />
            </div>
          ) : (
            <pre className="fa-code-block">
              {query.trim()
                ? lines.map((line, idx) => {
                    const isFocused = matchingLineIndices[safeHitIdx] === idx
                    return (
                      <div key={idx} className={isFocused ? "fa-code-line-focus" : undefined}>
                        <HighlightedText text={line} query={query} />
                      </div>
                    )
                  })
                : formatted}
            </pre>
          )}
        </div>
      ) : null}
    </div>
  )
}
