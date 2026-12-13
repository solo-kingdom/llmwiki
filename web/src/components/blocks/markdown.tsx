/** Markdown — editorial reading typography with GFM, KaTeX math, GitHub Callouts, lazy Mermaid & Shiki code blocks, wikilink hover cards, inline blueprint cards, image lightbox, and interactive tables. Raw HTML is not rendered. */
import * as React from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import { useInRouterContext } from "react-router"
import rehypeKatex from "rehype-katex"
import remarkGfm from "remark-gfm"
import remarkMath from "remark-math"
import "katex/dist/katex.min.css"
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  InfoIcon,
  LightbulbIcon,
  Maximize2Icon,
  MessageSquareWarningIcon,
  ShieldAlertIcon,
  SparklesIcon,
} from "lucide-react"
import { cn } from "cn"
import { CodeBlock } from "@/components/blocks/code-block"
import { ClickableLightboxImage } from "@/components/blocks/image-lightbox"
import { MermaidBlock } from "@/components/blocks/mermaid-block"
import { AppLink } from "@/components/blocks/router"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"

export type CalloutKind = "note" | "tip" | "important" | "warning" | "caution"

export interface MarkdownLinkPreview {
  kind: "wiki" | "blueprint"
  id: string
  title: string
  href: string
  badge?: string | undefined
  category?: string | undefined
  categoryLabel?: string | undefined
  status?: string | undefined
  verifiedAt?: string | undefined
  updatedAt?: string | undefined
  path?: string | undefined
  summary?: string | undefined
  tags?: string[] | undefined
  metaLine?: string | undefined
}

export type MarkdownPreviewResolver = (href: string) => MarkdownLinkPreview | null

interface MarkdownContextValue {
  linkPreviewResolver?: MarkdownPreviewResolver | undefined
  blueprintCardResolver?: MarkdownPreviewResolver | undefined
}

const MarkdownContext = React.createContext<MarkdownContextValue>({})

/** react-markdown passes the hast `node`; it must not reach the DOM. */
function withoutNode<P extends { node?: unknown }>(props: P): Omit<P, "node"> {
  const rest: Partial<P> = { ...props }
  delete rest.node
  return rest as Omit<P, "node">
}

const ISO_DATE_CELL_RE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/
const EXTERNAL_HREF_RE = /^(?:https?:|mailto:|tel:)/i
const CALLOUT_HEADER_RE = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+([^\n]*))?(?:\n([\s\S]*))?$/i

const CALLOUT_META: Record<CalloutKind, { label: string; icon: React.ComponentType<{ className?: string }> }> = {
  note: { label: "说明", icon: InfoIcon },
  tip: { label: "技巧", icon: LightbulbIcon },
  important: { label: "重要", icon: MessageSquareWarningIcon },
  warning: { label: "警告", icon: AlertTriangleIcon },
  caution: { label: "注意", icon: ShieldAlertIcon },
}

export function parseCalloutMarker(text: string): { kind: CalloutKind; title?: string | undefined; rest: string } | null {
  const match = CALLOUT_HEADER_RE.exec(text)
  if (!match) return null
  const kind = match[1]!.toLowerCase() as CalloutKind
  const customTitle = match[2]?.trim() || undefined
  const rest = match[3] ?? ""
  return { kind, title: customTitle, rest }
}

function plainTextOf(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(plainTextOf).join("")
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return plainTextOf(node.props.children)
  }
  return ""
}

function escapeCsvCell(value: string): string {
  const clean = value.replace(/\r?\n/g, " ").trim()
  if (/[",]/.test(clean)) {
    return `"${clean.replace(/"/g, '""')}"`
  }
  return clean
}

export function tableToCsv(headers: string[], rows: string[][]): string {
  const lines: string[] = []
  if (headers.length > 0) lines.push(headers.map(escapeCsvCell).join(","))
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(","))
  }
  return lines.join("\n")
}

function compareCellValues(a: string, b: string): number {
  const ta = a.trim()
  const tb = b.trim()
  if (ta === tb) return 0
  if (ta === "") return 1
  if (tb === "") return -1

  // Numeric comparison (strip commas, %, currency prefixes)
  const numA = Number(ta.replace(/[,%\s¥$€]/g, ""))
  const numB = Number(tb.replace(/[,%\s¥$€]/g, ""))
  if (!Number.isNaN(numA) && !Number.isNaN(numB) && /\d/.test(ta) && /\d/.test(tb)) {
    return numA - numB
  }

  return ta.localeCompare(tb, "zh-Hans-CN", { numeric: true, sensitivity: "base" })
}

const LINK_CLASS =
  "text-primary underline decoration-primary/40 underline-offset-3 transition-colors hover:text-primary/80 hover:decoration-primary/80"

function PreviewHoverCardBody({ preview }: { preview: MarkdownLinkPreview }) {
  const isBlueprint = preview.kind === "blueprint"
  return (
    <div className="space-y-1.5 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {isBlueprint ? (
            <SparklesIcon className="size-3.5 shrink-0 llmwiki-tone-violet" />
          ) : (
            <BookOpenIcon className="size-3.5 shrink-0 llmwiki-tone-indigo" />
          )}
          <span className="truncate font-semibold text-foreground">{preview.title}</span>
        </div>
        {preview.badge || preview.categoryLabel ? (
          <Badge variant="secondary" className="h-4 shrink-0 px-1.5 text-[10px]">
            {preview.categoryLabel || preview.badge}
          </Badge>
        ) : null}
      </div>

      {preview.summary ? (
        <p className="line-clamp-3 text-[11.5px] leading-relaxed text-muted-foreground">{preview.summary}</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
        {preview.status ? (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10.5px] font-medium text-foreground/85">
            {preview.status}
          </span>
        ) : null}
        {preview.verifiedAt ? <span className="tabular-nums">核实于 {preview.verifiedAt}</span> : null}
        {!preview.verifiedAt && preview.updatedAt ? <span className="tabular-nums">更新 {preview.updatedAt.slice(0, 10)}</span> : null}
        {preview.metaLine ? <span>{preview.metaLine}</span> : null}
      </div>

      {preview.path ? (
        <div className="truncate font-mono text-[10.5px] text-muted-foreground/80">{preview.path}</div>
      ) : null}

      {preview.tags && preview.tags.length > 0 ? (
        <div className="flex flex-wrap gap-1 pt-0.5">
          {preview.tags.slice(0, 4).map((tag) => (
            <span key={tag} className="rounded bg-muted/80 px-1.5 py-0.5 text-[10px] text-muted-foreground">
              #{tag}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function InlineBlueprintCard({ preview }: { preview: MarkdownLinkPreview }) {
  const inRouter = useInRouterContext()
  const [expanded, setExpanded] = React.useState(false)
  const hasExtra = Boolean(preview.path || preview.verifiedAt || preview.metaLine || (preview.tags && preview.tags.length > 0))

  const titleLink = inRouter && preview.href.startsWith("/") ? (
    <AppLink to={preview.href} className="llmwiki-blueprint-card-link inline-flex items-center gap-1 font-semibold text-foreground hover:text-primary">
      <span className="truncate">{preview.title}</span>
      <ArrowUpRightIcon className="size-3.5 shrink-0 opacity-75" />
    </AppLink>
  ) : (
    <a href={preview.href} className="llmwiki-blueprint-card-link inline-flex items-center gap-1 font-semibold text-foreground hover:text-primary">
      <span className="truncate">{preview.title}</span>
      <ArrowUpRightIcon className="size-3.5 shrink-0 opacity-75" />
    </a>
  )

  return (
    <div data-blueprint-card={preview.id} className="llmwiki-blueprint-card my-3 rounded-lg border border-border/85 bg-card/75 px-3.5 py-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="llmwiki-icon-chip llmwiki-icon-chip--violet size-5">
              <SparklesIcon className="size-3" />
            </span>
            {preview.categoryLabel ? (
              <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">{preview.categoryLabel}</Badge>
            ) : null}
            {preview.status ? (
              <Badge variant="outline" className="h-5 px-1.5 text-[11px]">{preview.status}</Badge>
            ) : null}
            <div className="min-w-0 text-sm">{titleLink}</div>
          </div>
          {preview.summary ? (
            <p className="m-0 text-xs leading-relaxed text-muted-foreground">{preview.summary}</p>
          ) : null}
        </div>
        {hasExtra ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? "收起蓝图详情" : "展开蓝图详情"}
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {expanded ? <ChevronUpIcon className="size-3.5" /> : <ChevronDownIcon className="size-3.5" />}
          </button>
        ) : null}
      </div>

      {expanded && hasExtra ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
          {preview.path ? <span className="font-mono">{preview.path}</span> : null}
          {preview.verifiedAt ? <span className="tabular-nums">核实于 {preview.verifiedAt}</span> : null}
          {preview.metaLine ? <span>{preview.metaLine}</span> : null}
          {preview.tags?.map((tag) => (
            <span key={tag} className="rounded bg-muted px-1.5 py-0.5 text-[10px]">#{tag}</span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function MarkdownLink(raw: React.ComponentProps<"a"> & { node?: unknown }) {
  const { href, className, children, ...rest } = withoutNode(raw)
  const inRouter = useInRouterContext()
  const { linkPreviewResolver, blueprintCardResolver } = React.useContext(MarkdownContext)
  const mergedClass = cn(LINK_CLASS, className)

  if (!href) {
    return <a {...rest} className={mergedClass}>{children}</a>
  }
  if (EXTERNAL_HREF_RE.test(href)) {
    return <a {...rest} href={href} target="_blank" rel="noreferrer" className={mergedClass}>{children}</a>
  }
  if (href.startsWith("#")) {
    return <a {...rest} href={href} className={mergedClass}>{children}</a>
  }

  const bpPreview = blueprintCardResolver?.(href) ?? null
  if (bpPreview) {
    const pillClass = cn(
      "llmwiki-blueprint-pill inline-flex items-center gap-1 rounded-full border border-border/80 bg-muted/55 px-2 py-0.5 align-baseline text-[0.86em] font-medium text-foreground no-underline transition-colors hover:border-primary/50 hover:text-primary",
      className,
    )
    const linkEl = href.startsWith("/") && inRouter ? (
      <AppLink {...rest} to={href} className={pillClass} data-blueprint-pill={bpPreview.id}>
        <SparklesIcon className="size-3 shrink-0 llmwiki-tone-violet" aria-hidden="true" />
        <span>{children}</span>
      </AppLink>
    ) : (
      <a {...rest} href={href} className={pillClass} data-blueprint-pill={bpPreview.id}>
        <SparklesIcon className="size-3 shrink-0 llmwiki-tone-violet" aria-hidden="true" />
        <span>{children}</span>
      </a>
    )
    return (
      <HoverCard openDelay={180} closeDelay={120}>
        <HoverCardTrigger asChild>{linkEl}</HoverCardTrigger>
        <HoverCardContent align="start" className="w-72">
          <PreviewHoverCardBody preview={bpPreview} />
        </HoverCardContent>
      </HoverCard>
    )
  }

  const wikiPreview = linkPreviewResolver?.(href) ?? null
  const anchorEl = href.startsWith("/") && inRouter ? (
    <AppLink {...rest} to={href} className={mergedClass}>{children}</AppLink>
  ) : (
    <a {...rest} href={href} className={mergedClass}>{children}</a>
  )

  if (wikiPreview) {
    return (
      <HoverCard openDelay={200} closeDelay={120}>
        <HoverCardTrigger asChild>{anchorEl}</HoverCardTrigger>
        <HoverCardContent align="start" className="w-72">
          <PreviewHoverCardBody preview={wikiPreview} />
        </HoverCardContent>
      </HoverCard>
    )
  }

  return anchorEl
}

interface HastElementLike {
  type?: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastElementLike[]
  value?: string
}

function MarkdownParagraph(raw: React.ComponentProps<"p"> & { node?: unknown }) {
  const { blueprintCardResolver } = React.useContext(MarkdownContext)
  const hastNode = raw.node as HastElementLike | undefined

  if (blueprintCardResolver && hastNode?.children) {
    const significant = hastNode.children.filter((child) => {
      if (child.type === "text") return (child.value ?? "").trim().length > 0
      return true
    })
    if (significant.length === 1 && significant[0]?.type === "element" && significant[0].tagName === "a") {
      const href = typeof significant[0].properties?.href === "string" ? significant[0].properties.href : ""
      if (href) {
        const bp = blueprintCardResolver(href)
        if (bp) {
          return <InlineBlueprintCard preview={bp} />
        }
      }
    }
  }

  return <p {...withoutNode(raw)} />
}

function stripCalloutFromFirstParagraph(
  children: React.ReactNode,
): { kind: CalloutKind; title?: string | undefined; body: React.ReactNode[] } | null {
  const arr = React.Children.toArray(children)
  const firstIdx = arr.findIndex((item) => !(typeof item === "string" && item.trim() === ""))
  if (firstIdx < 0) return null
  const firstEl = arr[firstIdx]
  if (!React.isValidElement<{ children?: React.ReactNode }>(firstEl)) return null

  const pChildren = React.Children.toArray(firstEl.props.children)
  if (pChildren.length === 0) return null
  const head = pChildren[0]
  if (typeof head !== "string") return null

  const parsed = parseCalloutMarker(head)
  if (!parsed) return null

  const remainingInline: React.ReactNode[] = []
  if (parsed.rest.length > 0) {
    remainingInline.push(parsed.rest)
  }
  const tailInline = pChildren.slice(1)
  if (tailInline.length > 0) {
    // Drop a single leading <br /> if present immediately after `[!KIND]`
    const firstTail = tailInline[0]
    if (remainingInline.length === 0 && React.isValidElement(firstTail) && firstTail.type === "br") {
      remainingInline.push(...tailInline.slice(1))
    } else {
      remainingInline.push(...tailInline)
    }
  }

  const bodyNodes: React.ReactNode[] = []
  if (remainingInline.length > 0) {
    bodyNodes.push(React.cloneElement(firstEl, { key: "callout-first-p" }, remainingInline))
  }
  for (let i = firstIdx + 1; i < arr.length; i += 1) {
    bodyNodes.push(arr[i])
  }

  return {
    kind: parsed.kind,
    title: parsed.title,
    body: bodyNodes,
  }
}

function MarkdownBlockquote(raw: React.ComponentProps<"blockquote"> & { node?: unknown }) {
  const { children, className, ...props } = withoutNode(raw)
  const callout = stripCalloutFromFirstParagraph(children)

  if (!callout) {
    return <blockquote {...props} className={className}>{children}</blockquote>
  }

  const meta = CALLOUT_META[callout.kind]
  const Icon = meta.icon
  return (
    <aside
      data-callout={callout.kind}
      className={cn("llmwiki-callout", `llmwiki-callout--${callout.kind}`, className)}
    >
      <div className="llmwiki-callout-title">
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        <span>{callout.title || meta.label}</span>
      </div>
      {callout.body.length > 0 ? <div className="llmwiki-callout-body">{callout.body}</div> : null}
    </aside>
  )
}

interface ParsedTableCell {
  node: React.ReactNode
  text: string
  className?: string | undefined
}

interface ParsedTableData {
  headers: ParsedTableCell[]
  rows: ParsedTableCell[][]
}

function extractTableData(children: React.ReactNode): ParsedTableData | null {
  const headers: ParsedTableCell[] = []
  const rows: ParsedTableCell[][] = []

  const collectRowCells = (rowEl: React.ReactElement<{ children?: React.ReactNode }>): ParsedTableCell[] => {
    const cells: ParsedTableCell[] = []
    React.Children.forEach(rowEl.props.children, (cell) => {
      if (!React.isValidElement<{ children?: React.ReactNode; className?: string }>(cell)) return
      const content = cell.props.children
      cells.push({
        node: content,
        text: plainTextOf(content).trim(),
        className: cell.props.className,
      })
    })
    return cells
  }

  React.Children.forEach(children, (section) => {
    if (!React.isValidElement<{ children?: React.ReactNode }>(section)) return
    const tag = typeof section.type === "string" ? section.type : ""
    if (tag === "thead") {
      React.Children.forEach(section.props.children, (tr) => {
        if (headers.length === 0 && React.isValidElement<{ children?: React.ReactNode }>(tr)) {
          headers.push(...collectRowCells(tr))
        }
      })
    } else if (tag === "tbody") {
      React.Children.forEach(section.props.children, (tr) => {
        if (React.isValidElement<{ children?: React.ReactNode }>(tr)) {
          rows.push(collectRowCells(tr))
        }
      })
    }
  })

  if (headers.length === 0) return null
  return { headers, rows }
}

function MarkdownTable(raw: React.ComponentProps<"table"> & { node?: unknown }) {
  const { children, className, ...props } = withoutNode(raw)
  const parsed = React.useMemo(() => extractTableData(children), [children])
  const [sortState, setSortState] = React.useState<{ col: number; dir: "asc" | "desc" } | null>(null)
  const [copiedCsv, setCopiedCsv] = React.useState(false)
  const [expandedOpen, setExpandedOpen] = React.useState(false)

  const sortedRows = React.useMemo(() => {
    if (!parsed) return []
    if (!sortState) return parsed.rows
    const { col, dir } = sortState
    const copy = [...parsed.rows]
    copy.sort((a, b) => {
      const cmp = compareCellValues(a[col]?.text ?? "", b[col]?.text ?? "")
      return dir === "asc" ? cmp : -cmp
    })
    return copy
  }, [parsed, sortState])

  if (!parsed) {
    return (
      <div className="my-4 overflow-x-auto rounded-lg border border-border/85 bg-card/60">
        <table
          {...props}
          className={cn(
            "w-full border-collapse text-[13.5px] leading-6 [&_tbody_tr]:border-t [&_tbody_tr]:border-border/70 [&_tbody_tr:hover]:bg-muted/35 [&_td]:px-2.5 [&_td]:py-2 [&_td]:align-top sm:[&_td]:px-3 [&_td+td]:border-l [&_td+td]:border-border/50 [&_th]:bg-muted/55 [&_th]:px-2.5 [&_th]:py-2 [&_th]:text-left [&_th]:font-semibold [&_th]:whitespace-normal sm:[&_th]:px-3 sm:[&_th]:whitespace-nowrap [&_th]:text-foreground/90 [&_th+th]:border-l [&_th+th]:border-border/50",
            className,
          )}
        >
          {children}
        </table>
      </div>
    )
  }

  const toggleSort = (colIdx: number) => {
    setSortState((prev) => {
      if (!prev || prev.col !== colIdx) return { col: colIdx, dir: "asc" }
      if (prev.dir === "asc") return { col: colIdx, dir: "desc" }
      return null
    })
  }

  const copyCsv = () => {
    const csv = tableToCsv(
      parsed.headers.map((h) => h.text),
      sortedRows.map((row) => row.map((c) => c.text)),
    )
    void navigator.clipboard?.writeText(csv).then(() => {
      setCopiedCsv(true)
      window.setTimeout(() => setCopiedCsv(false), 1400)
    })
  }

  const renderTableElement = (extraClass?: string) => (
    <table
      {...props}
      className={cn(
        "w-full border-collapse text-[13.5px] leading-6 [&_tbody_tr]:border-t [&_tbody_tr]:border-border/70 [&_tbody_tr:hover]:bg-muted/35 [&_td]:px-2.5 [&_td]:py-2 [&_td]:align-top sm:[&_td]:px-3 [&_td+td]:border-l [&_td+td]:border-border/50 [&_th]:bg-muted/55 [&_th]:px-2.5 [&_th]:py-2 [&_th]:text-left [&_th]:font-semibold [&_th]:whitespace-normal sm:[&_th]:px-3 sm:[&_th]:whitespace-nowrap [&_th]:text-foreground/90 [&_th+th]:border-l [&_th+th]:border-border/50",
        className,
        extraClass,
      )}
    >
      <thead>
        <tr>
          {parsed.headers.map((h, idx) => {
            const activeDir = sortState?.col === idx ? sortState.dir : null
            return (
              <th key={idx} className={h.className}>
                <button
                  type="button"
                  onClick={() => toggleSort(idx)}
                  title="点击按此列排序"
                  className="inline-flex w-full items-center justify-between gap-1.5 text-left font-semibold text-foreground/90 hover:text-primary"
                >
                  <span>{h.node}</span>
                  <span className="shrink-0 opacity-65">
                    {activeDir === "asc" ? (
                      <ArrowUpIcon className="size-3 text-primary" />
                    ) : activeDir === "desc" ? (
                      <ArrowDownIcon className="size-3 text-primary" />
                    ) : (
                      <ArrowUpDownIcon className="size-3 opacity-45" />
                    )}
                  </span>
                </button>
              </th>
            )
          })}
        </tr>
      </thead>
      <tbody>
        {sortedRows.map((row, rowIdx) => (
          <tr key={rowIdx}>
            {row.map((cell, cellIdx) => {
              const isDate = ISO_DATE_CELL_RE.test(cell.text)
              return (
                <td
                  key={cellIdx}
                  className={cn(isDate ? "whitespace-nowrap tabular-nums" : "break-words", cell.className)}
                >
                  {cell.node}
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )

  return (
    <div data-markdown-table="true" className="my-4 overflow-hidden rounded-lg border border-border/85 bg-card/60">
      <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/35 px-2.5 py-1 text-[11px] text-muted-foreground">
        <span className="tabular-nums">
          {parsed.rows.length} 行 × {parsed.headers.length} 列
          {sortState ? ` · 已按「${parsed.headers[sortState.col]?.text || `第 ${sortState.col + 1} 列`}」${sortState.dir === "asc" ? "升序" : "降序"}` : ""}
        </span>
        <div className="flex items-center gap-1" role="toolbar" aria-label="表格操作工具条">
          <button
            type="button"
            onClick={copyCsv}
            className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-muted hover:text-foreground"
          >
            {copiedCsv ? <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" /> : <CopyIcon className="size-3" />}
            <span>{copiedCsv ? "已复制 CSV" : "复制 CSV"}</span>
          </button>
          <button
            type="button"
            onClick={() => setExpandedOpen(true)}
            className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-muted hover:text-foreground"
          >
            <Maximize2Icon className="size-3" />
            <span>放大查看</span>
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">{renderTableElement()}</div>

      <Dialog open={expandedOpen} onOpenChange={setExpandedOpen}>
        <DialogContent className="flex max-h-[90vh] w-[94vw] max-w-6xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="flex flex-row items-center justify-between gap-2 border-b border-border/80 px-4 py-2.5 pr-12">
            <div>
              <DialogTitle className="text-sm font-medium">
                宽表浏览（{parsed.rows.length} 行 × {parsed.headers.length} 列）
              </DialogTitle>
              <DialogDescription className="sr-only">支持点击列头排序与导出 CSV。</DialogDescription>
            </div>
            <Button type="button" size="xs" variant="outline" onClick={copyCsv}>
              {copiedCsv ? <CheckIcon /> : <CopyIcon />}
              <span>{copiedCsv ? "已复制 CSV" : "复制 CSV"}</span>
            </Button>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-auto p-4">{renderTableElement()}</div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

const components: Components = {
  a: MarkdownLink,
  p: MarkdownParagraph,
  blockquote: MarkdownBlockquote,
  img: (raw) => {
    const props = withoutNode(raw)
    return <ClickableLightboxImage {...props} />
  },
  code: (raw) => {
    const { className, children, ...props } = withoutNode(raw)
    const language = /language-(\S+)/.exec(className ?? "")?.[1]
    const text = String(children ?? "").replace(/\n$/, "")
    const block = language !== undefined || text.includes("\n")
    if (block && language?.toLowerCase() === "mermaid") {
      return <MermaidBlock code={text} />
    }
    return block ? (
      <CodeBlock code={text} {...(language !== undefined ? { language } : {})} />
    ) : (
      <code {...props} className="rounded-md border border-border/60 bg-muted/70 px-1.5 py-0.5 font-mono text-[0.84em] text-foreground">
        {children}
      </code>
    )
  },
  pre: ({ children }) => <>{children}</>,
  table: MarkdownTable,
  td: (raw) => {
    const { className, children, ...props } = withoutNode(raw)
    const text = plainTextOf(children).trim()
    const isDate = ISO_DATE_CELL_RE.test(text)
    return (
      <td
        {...props}
        className={cn(isDate ? "whitespace-nowrap tabular-nums" : "break-words", className)}
      >
        {children}
      </td>
    )
  },
}

export interface MarkdownProps {
  children: string
  className?: string | undefined
  linkPreviewResolver?: MarkdownPreviewResolver | undefined
  blueprintCardResolver?: MarkdownPreviewResolver | undefined
}

export function Markdown({
  children,
  className,
  linkPreviewResolver,
  blueprintCardResolver,
}: MarkdownProps) {
  const ctxValue = React.useMemo<MarkdownContextValue>(
    () => ({ linkPreviewResolver, blueprintCardResolver }),
    [linkPreviewResolver, blueprintCardResolver],
  )

  return (
    <MarkdownContext.Provider value={ctxValue}>
      <div
        data-prose
        className={cn(
          "w-full min-w-0 text-[15px] leading-[1.78] break-words text-foreground/92",
          "[&_blockquote]:my-4 [&_blockquote]:rounded-r-lg [&_blockquote]:border-l-[3px] [&_blockquote]:border-primary/45 [&_blockquote]:bg-muted/40 [&_blockquote]:py-2 [&_blockquote]:pr-4 [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground",
          "[&_h1]:mt-7 [&_h1]:mb-3 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-[-0.015em] [&_h1]:text-foreground",
          "[&_h2]:mt-7 [&_h2]:mb-3 [&_h2]:border-b [&_h2]:border-border/60 [&_h2]:pb-1.5 [&_h2]:text-[17px] [&_h2]:font-semibold [&_h2]:tracking-[-0.01em] [&_h2]:text-foreground",
          "[&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:text-[15.5px] [&_h3]:font-semibold [&_h3]:text-foreground",
          "[&_h4]:mt-4 [&_h4]:mb-1.5 [&_h4]:text-sm [&_h4]:font-semibold [&_h4]:text-foreground",
          "[&_hr]:my-6 [&_hr]:border-border/70",
          "[&_li]:my-1.5 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-3 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-5",
          "[&_strong]:font-semibold [&_strong]:text-foreground",
          className,
        )}
      >
        <ReactMarkdown
          skipHtml
          remarkPlugins={[remarkGfm, remarkMath]}
          rehypePlugins={[rehypeKatex]}
          components={components}
        >
          {children}
        </ReactMarkdown>
      </div>
    </MarkdownContext.Provider>
  )
}
