/**
 * LogView — virtualized log/event stream: follow tail, wrap toggle, text filter, level colors.
 * Stays fast at 10k+ lines; structured payloads collapse by default.
 */
import * as React from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { ArrowDownToLineIcon, WrapTextIcon } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { formatDateTime } from "@/components/blocks/format"
import { ScrollRegion } from "@/components/blocks/surfaces"
import { useContainerWidth } from "@/components/blocks/use-container-width"

export type LogLine = { id: string; time?: string | number | undefined; level?: "debug" | "info" | "warn" | "error" | undefined; text: string; detail?: unknown | undefined }

const levelClass = { debug: "text-muted-foreground", info: "text-foreground", warn: "text-warning-foreground", error: "text-destructive" } as const

export function LogView({ lines, height = "28rem", follow: followDefault = true, filterPlaceholder = "过滤", className }: {
  lines: LogLine[]; height?: string | "fill" | undefined; follow?: boolean | undefined; filterPlaceholder?: string | undefined; className?: string | undefined
}) {
  const [filter, setFilter] = React.useState("")
  const [wrap, setWrap] = React.useState(false)
  const [follow, setFollow] = React.useState(followDefault)
  const [host, width] = useContainerWidth<HTMLDivElement>()
  const narrow = width > 0 && width < 768
  const wrapping = narrow || wrap
  const fill = height === "fill"
  const [open, setOpen] = React.useState<Set<string>>(() => new Set())
  const parent = React.useRef<HTMLDivElement | null>(null)
  const visible = React.useMemo(() => {
    const needle = filter.trim().toLowerCase()
    return needle === "" ? lines : lines.filter((line) => line.text.toLowerCase().includes(needle))
  }, [lines, filter])
  const virtualizer = useVirtualizer({ count: visible.length, getScrollElement: () => parent.current, estimateSize: () => 28, overscan: 20 })
  React.useEffect(() => { if (follow && visible.length > 0) virtualizer.scrollToIndex(visible.length - 1, { align: "end" }) }, [follow, visible.length, virtualizer])
  const onScroll = () => {
    const el = parent.current
    if (el !== null) setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 24)
  }
  const toggle = (id: string) => setOpen((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next })

  const logBody = (
    <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
      {virtualizer.getVirtualItems().map((item) => {
        const line = visible[item.index]
        if (line === undefined) return null
        const expanded = open.has(line.id)
        return (
          <div key={line.id} ref={virtualizer.measureElement} data-index={item.index} className="absolute inset-x-0 px-3 py-0.5 hover:bg-muted/45" style={{ transform: `translateY(${item.start}px)` }}>
            <div className={cn("flex items-center gap-3 leading-6", wrapping ? "whitespace-pre-wrap break-all" : "whitespace-pre")}>
              {line.time !== undefined ? <span className="shrink-0 text-muted-foreground tabular-nums">{formatDateTime(line.time, { timeStyle: "medium" })}</span> : null}
              <span className={cn("min-w-0", levelClass[line.level ?? "info"])}>{line.text}</span>
              {line.detail !== undefined ? (
                <button
                  type="button"
                  onClick={() => toggle(line.id)}
                  aria-label={expanded ? "收起日志详情" : "展开日志详情"}
                  title={expanded ? "收起详情" : "展开详情"}
                  className="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded-md border border-border/60 bg-muted/35 px-1.5 text-[11px] font-medium text-foreground/75 transition-colors hover:border-border hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  {expanded ? "收起" : "详情"}
                </button>
              ) : null}
            </div>
            {expanded ? <pre className="mt-1 mb-1.5 overflow-x-auto rounded-md border border-border/60 bg-muted/45 p-2.5 whitespace-pre">{JSON.stringify(line.detail, null, 2)}</pre> : null}
          </div>
        )
      })}
    </div>
  )

  return (
    <div ref={host} data-surface="panel" className={cn("flex min-w-0 flex-col overflow-clip rounded-xl border border-border/85 shadow-xs", fill && "min-h-0 flex-1", className)}>
      <div className="flex items-center gap-2 border-b border-border/75 bg-muted/30 px-3 py-2">
        <Input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={filterPlaceholder} aria-label={filterPlaceholder} className="h-7 max-w-64 bg-card" />
        <span className="flex-1 text-xs text-muted-foreground tabular-nums">{visible.length} / {lines.length}</span>
        <Button variant={wrapping ? "secondary" : "ghost"} size="icon-sm" aria-pressed={wrapping} aria-label="自动换行" title="自动换行" onClick={() => setWrap(!wrap)}><WrapTextIcon /></Button>
        <Button variant={follow ? "secondary" : "ghost"} size="icon-sm" aria-pressed={follow} aria-label="跟随最新" title="跟随最新" onClick={() => setFollow(!follow)}><ArrowDownToLineIcon /></Button>
      </div>
      {fill ? (
        <ScrollRegion
          name="logs"
          label="活动日志列表"
          role="log"
          ariaLive={follow ? "polite" : "off"}
          overflowX
          scrollRef={parent}
          onScroll={onScroll}
          contentClassName="bg-card/60 font-mono text-xs"
        >
          {logBody}
        </ScrollRegion>
      ) : (
        <div ref={parent} onScroll={onScroll} role="log" aria-live={follow ? "polite" : "off"} className="overflow-auto bg-card/60 font-mono text-xs" style={{ height }}>
          {logBody}
        </div>
      )}
    </div>
  )
}
