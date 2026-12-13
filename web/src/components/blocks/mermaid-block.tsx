/** MermaidBlock — lazy-loaded Mermaid diagram renderer with dark/light sync, pan/zoom, fullscreen, SVG export & streaming fallback. */
import * as React from "react"
import {
  AlertCircleIcon,
  CheckIcon,
  Code2Icon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  Maximize2Icon,
  RotateCcwIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

type MermaidModule = typeof import("mermaid").default

let mermaidPromise: Promise<MermaidModule> | null = null
let lastTheme: "dark" | "default" | null = null
let renderSeq = 0

async function loadMermaid(theme: "dark" | "default"): Promise<MermaidModule> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((mod) => mod.default)
  }
  const mermaid = await mermaidPromise
  if (lastTheme !== theme) {
    const isDark = theme === "dark"
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      themeVariables: isDark
        ? {
            darkMode: true,
            background: "transparent",
            fontSize: "14px",
            primaryColor: "#272b38",
            primaryBorderColor: "#8b80f0",
            primaryTextColor: "#f0f2f7",
            secondaryColor: "#212531",
            secondaryBorderColor: "#5c647a",
            secondaryTextColor: "#dde2ee",
            tertiaryColor: "#1d212b",
            tertiaryBorderColor: "#4b5266",
            tertiaryTextColor: "#cfd6e6",
            lineColor: "#a2acc0",
            textColor: "#eef1f7",
            actorBkg: "#272b38",
            actorBorder: "#8b80f0",
            actorTextColor: "#f0f2f7",
            actorLineColor: "#6e7791",
            signalColor: "#c5cde0",
            signalTextColor: "#f0f2f7",
            labelBoxBkgColor: "#272b38",
            labelBoxBorderColor: "#5c647a",
            labelTextColor: "#eef1f7",
            loopTextColor: "#eef1f7",
            noteBkgColor: "#2f2a4a",
            noteBorderColor: "#8b80f0",
            noteTextColor: "#f0f2f7",
            activationBorderColor: "#8b80f0",
            activationBkgColor: "#312d4e",
            sequenceNumberColor: "#16181f",
          }
        : {
            darkMode: false,
            background: "transparent",
            fontSize: "14px",
            primaryColor: "#f6f5ff",
            primaryBorderColor: "#5244bf",
            primaryTextColor: "#1c1b19",
            secondaryColor: "#faf9f7",
            secondaryBorderColor: "#b8b4ab",
            secondaryTextColor: "#2b2926",
            tertiaryColor: "#f3f1ed",
            tertiaryBorderColor: "#cfc9be",
            tertiaryTextColor: "#2b2926",
            lineColor: "#5c5a56",
            textColor: "#1c1b19",
            actorBkg: "#ffffff",
            actorBorder: "#5244bf",
            actorTextColor: "#1c1b19",
            actorLineColor: "#9c9992",
            signalColor: "#3e3c38",
            signalTextColor: "#1c1b19",
            labelBoxBkgColor: "#ffffff",
            labelBoxBorderColor: "#cfc9be",
            labelTextColor: "#1c1b19",
            loopTextColor: "#1c1b19",
            noteBkgColor: "#f3f0ff",
            noteBorderColor: "#5244bf",
            noteTextColor: "#1c1b19",
            activationBorderColor: "#5244bf",
            activationBkgColor: "#ece9ff",
            sequenceNumberColor: "#ffffff",
          },
      sequence: {
        useMaxWidth: true,
        actorMargin: 44,
        messageFontSize: 13,
        actorFontSize: 13,
        noteFontSize: 12,
      },
      flowchart: {
        useMaxWidth: true,
        htmlLabels: true,
      },
      fontFamily: '"Inter Variable", "PingFang SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, sans-serif',
      suppressErrorRendering: true,
    })
    lastTheme = theme
  }
  return mermaid
}

function readIsDark(): boolean {
  if (typeof document === "undefined") return false
  return document.documentElement.classList.contains("dark")
}

function useDocumentDarkMode(): boolean {
  const [isDark, setIsDark] = React.useState(readIsDark)

  React.useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return
    const sync = () => setIsDark(readIsDark())
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    })
    return () => observer.disconnect()
  }, [])

  return isDark
}

function cleanupMermaidArtifacts(renderId: string): void {
  if (typeof document === "undefined") return
  document.getElementById(renderId)?.remove()
  document.getElementById(`d${renderId}`)?.remove()
}

function downloadSvgContent(svgMarkup: string, filename = "diagram.svg"): void {
  const blob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export interface MermaidBlockProps {
  code: string
  className?: string | undefined
}

export function MermaidBlock({ code, className }: MermaidBlockProps) {
  const isDark = useDocumentDarkMode()
  const [viewMode, setViewMode] = React.useState<"diagram" | "source">("diagram")
  const [svg, setSvg] = React.useState<string>("")
  const [status, setStatus] = React.useState<"loading" | "ready" | "error">("loading")
  const [errorMessage, setErrorMessage] = React.useState<string>("")
  const [scale, setScale] = React.useState(1)
  const [pan, setPan] = React.useState({ x: 0, y: 0 })
  const [fullscreen, setFullscreen] = React.useState(false)
  const [modalScale, setModalScale] = React.useState(1)
  const [modalPan, setModalPan] = React.useState({ x: 0, y: 0 })
  const [copied, setCopied] = React.useState(false)
  const dragRef = React.useRef<{ startX: number; startY: number; ox: number; oy: number; target: "inline" | "modal" } | null>(null)
  const [draggingTarget, setDraggingTarget] = React.useState<"inline" | "modal" | null>(null)

  const trimmed = code.trim()
  const theme = isDark ? "dark" : "default"

  React.useEffect(() => {
    if (typeof window === "undefined") return
    if (!trimmed) {
      setSvg("")
      setStatus("error")
      setErrorMessage("空白 Mermaid 图表")
      return
    }

    let cancelled = false
    const timer = window.setTimeout(() => {
      void (async () => {
        const renderId = `llmwiki-mermaid-${++renderSeq}`
        try {
          const mermaid = await loadMermaid(theme)
          // Pre-validate syntax without emitting error SVG to DOM
          await mermaid.parse(trimmed, { suppressErrors: false })
          const rendered = await mermaid.render(renderId, trimmed)
          cleanupMermaidArtifacts(renderId)
          if (cancelled) return
          // Guard against Mermaid's built-in error bomb SVG sneaking into output
          if (!rendered.svg || rendered.svg.includes("aria-roledescription=\"error\"")) {
            setStatus("error")
            setErrorMessage("语法尚未完整或存在格式问题，已展示源码")
            return
          }
          setSvg(rendered.svg)
          setStatus("ready")
          setErrorMessage("")
        } catch (err) {
          cleanupMermaidArtifacts(renderId)
          if (cancelled) return
          const msg = err instanceof Error ? err.message : String(err)
          setStatus("error")
          setErrorMessage(msg.split("\n")[0]?.trim() || "语法尚未完整，已展示源码")
        }
      })()
    }, 220)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [trimmed, theme])

  const clampZoom = (v: number) => Math.max(0.35, Math.min(3.5, Math.round(v * 100) / 100))

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    })
  }

  const startDrag = (target: "inline" | "modal") => (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const origin = target === "modal" ? modalPan : pan
    setDraggingTarget(target)
    dragRef.current = { startX: event.clientX, startY: event.clientY, ox: origin.x, oy: origin.y, target }
  }

  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    const next = {
      x: drag.ox + (event.clientX - drag.startX),
      y: drag.oy + (event.clientY - drag.startY),
    }
    if (drag.target === "modal") setModalPan(next)
    else setPan(next)
  }

  const endDrag = () => {
    dragRef.current = null
    setDraggingTarget(null)
  }

  const showingDiagram = viewMode === "diagram" && svg !== "" && status !== "error"

  return (
    <div
      data-mermaid-block="true"
      className={cn(
        "llmwiki-mermaid-card my-3 overflow-hidden rounded-lg border border-border/80 bg-card/70",
        className,
      )}
    >
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-1.5 border-b border-border/70 bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground">
        <div className="flex items-center gap-1.5">
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground/85">
            mermaid
          </span>
          {status === "loading" && svg === "" ? (
            <span className="text-[11px] text-muted-foreground">渲染中…</span>
          ) : null}
          {status === "error" ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
              <AlertCircleIcon className="size-3 shrink-0" />
              <span>预览降级为源码</span>
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-0.5" role="toolbar" aria-label="Mermaid 工具栏">
          <button
            type="button"
            onClick={() => setViewMode((m) => (m === "diagram" ? "source" : "diagram"))}
            disabled={svg === ""}
            title={viewMode === "diagram" ? "查看源码" : "查看图表"}
            className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-muted hover:text-foreground disabled:opacity-45"
          >
            {viewMode === "diagram" ? <Code2Icon className="size-3.5" /> : <EyeIcon className="size-3.5" />}
            <span>{viewMode === "diagram" ? "源码" : "图表"}</span>
          </button>
          {showingDiagram ? (
            <>
              <button
                type="button"
                aria-label="缩小图表"
                title="缩小"
                onClick={() => setScale((s) => clampZoom(s / 1.2))}
                className="inline-flex size-6 items-center justify-center rounded hover:bg-muted hover:text-foreground"
              >
                <ZoomOutIcon className="size-3.5" />
              </button>
              <span className="min-w-9 text-center font-mono text-[11px] tabular-nums">
                {Math.round(scale * 100)}%
              </span>
              <button
                type="button"
                aria-label="放大图表"
                title="放大"
                onClick={() => setScale((s) => clampZoom(s * 1.2))}
                className="inline-flex size-6 items-center justify-center rounded hover:bg-muted hover:text-foreground"
              >
                <ZoomInIcon className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="重置视图"
                title="重置缩放与位置"
                onClick={() => {
                  setScale(1)
                  setPan({ x: 0, y: 0 })
                }}
                className="inline-flex size-6 items-center justify-center rounded hover:bg-muted hover:text-foreground"
              >
                <RotateCcwIcon className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="导出 SVG"
                title="导出 SVG"
                onClick={() => downloadSvgContent(svg, "mermaid-diagram.svg")}
                className="inline-flex size-6 items-center justify-center rounded hover:bg-muted hover:text-foreground"
              >
                <DownloadIcon className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="全屏预览"
                title="全屏预览"
                onClick={() => {
                  setModalScale(1)
                  setModalPan({ x: 0, y: 0 })
                  setFullscreen(true)
                }}
                className="inline-flex size-6 items-center justify-center rounded hover:bg-muted hover:text-foreground"
              >
                <Maximize2Icon className="size-3.5" />
              </button>
            </>
          ) : null}
          <button
            type="button"
            aria-label={copied ? "已复制源码" : "复制源码"}
            title={copied ? "已复制" : "复制源码"}
            onClick={handleCopy}
            className="inline-flex size-6 items-center justify-center rounded hover:bg-muted hover:text-foreground"
          >
            {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          </button>
        </div>
      </div>

      {showingDiagram ? (
        <div
          className={cn(
            "llmwiki-mermaid-stage relative flex min-h-40 max-h-[42rem] items-center justify-center overflow-hidden p-4 select-none",
            draggingTarget === "inline" ? "cursor-grabbing" : "cursor-grab",
          )}
          onWheel={(event) => {
            if (!event.ctrlKey && !event.metaKey) return
            event.preventDefault()
            setScale((s) => clampZoom(s * (event.deltaY < 0 ? 1.15 : 1 / 1.15)))
          }}
          onPointerDown={startDrag("inline")}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <div
            className="llmwiki-mermaid-svg w-full max-w-full transition-transform duration-75"
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`, transformOrigin: "center center" }}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
      ) : (
        <div className="p-3">
          {status === "error" && errorMessage ? (
            <div className="mb-2 flex items-start gap-1.5 rounded-md border border-border/70 bg-muted/50 px-2.5 py-1.5 text-xs text-muted-foreground">
              <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span className="min-w-0 break-words">
                Mermaid 语法暂未解析成功（流式输出尚未闭合或存在语法偏差）：{errorMessage}
              </span>
            </div>
          ) : null}
          <pre className="overflow-auto font-mono text-xs leading-5 text-foreground/90">
            <code>{code}</code>
          </pre>
        </div>
      )}

      <Dialog open={fullscreen} onOpenChange={setFullscreen}>
        <DialogContent className="flex max-h-[92vh] w-[94vw] max-w-6xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="flex flex-row items-center justify-between gap-2 border-b border-border/80 px-4 py-2.5 pr-12">
            <div>
              <DialogTitle className="text-sm font-medium">Mermaid 图表全屏预览</DialogTitle>
              <DialogDescription className="sr-only">支持滚轮缩放、拖拽平移与导出 SVG。</DialogDescription>
            </div>
            <div className="flex items-center gap-1">
              <Button type="button" size="icon-xs" variant="ghost" aria-label="缩小" onClick={() => setModalScale((s) => clampZoom(s / 1.2))}>
                <ZoomOutIcon />
              </Button>
              <span className="min-w-10 text-center font-mono text-xs tabular-nums text-muted-foreground">
                {Math.round(modalScale * 100)}%
              </span>
              <Button type="button" size="icon-xs" variant="ghost" aria-label="放大" onClick={() => setModalScale((s) => clampZoom(s * 1.2))}>
                <ZoomInIcon />
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="重置"
                onClick={() => {
                  setModalScale(1)
                  setModalPan({ x: 0, y: 0 })
                }}
              >
                <RotateCcwIcon />
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => downloadSvgContent(svg, "mermaid-diagram.svg")}
              >
                <DownloadIcon />
                <span>导出 SVG</span>
              </Button>
            </div>
          </DialogHeader>
          <div
            className={cn(
              "llmwiki-mermaid-stage relative flex min-h-[64vh] flex-1 items-center justify-center overflow-hidden p-6 select-none",
              draggingTarget === "modal" ? "cursor-grabbing" : "cursor-grab",
            )}
            onWheel={(event) => {
              event.preventDefault()
              setModalScale((s) => clampZoom(s * (event.deltaY < 0 ? 1.15 : 1 / 1.15)))
            }}
            onPointerDown={startDrag("modal")}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <div
              className="llmwiki-mermaid-svg transition-transform duration-75"
              style={{
                transform: `translate(${modalPan.x}px, ${modalPan.y}px) scale(${modalScale})`,
                transformOrigin: "center center",
              }}
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
