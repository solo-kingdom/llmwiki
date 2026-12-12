/** ImageLightbox — Radix Dialog lightbox for Markdown & Archive images with zoom, 1:1 reset, caption & Esc close. */
import * as React from "react"
import { DownloadIcon, ExternalLinkIcon, Maximize2Icon, RotateCcwIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

export interface ImageLightboxProps {
  src: string
  alt?: string | undefined
  caption?: string | undefined
  open: boolean
  onOpenChange: (open: boolean) => void
  downloadUrl?: string | undefined
}

const MIN_SCALE = 0.25
const MAX_SCALE = 4
const ZOOM_STEP = 1.25

function clampScale(value: number): number {
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round(value * 100) / 100))
}

export function ImageLightbox({
  src,
  alt,
  caption,
  open,
  onOpenChange,
  downloadUrl,
}: ImageLightboxProps) {
  const [scale, setScale] = React.useState(1)
  const [fitMode, setFitMode] = React.useState<"fit" | "actual">("fit")
  const [offset, setOffset] = React.useState({ x: 0, y: 0 })
  const dragRef = React.useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null)
  const [dragging, setDragging] = React.useState(false)

  const resetView = React.useCallback((nextMode: "fit" | "actual" = "fit") => {
    setFitMode(nextMode)
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [])

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (!next) {
        resetView("fit")
      }
      onOpenChange(next)
    },
    [onOpenChange, resetView],
  )

  const zoomIn = React.useCallback(() => {
    setFitMode("actual")
    setScale((prev) => clampScale(prev * ZOOM_STEP))
  }, [])

  const zoomOut = React.useCallback(() => {
    setFitMode("actual")
    setScale((prev) => clampScale(prev / ZOOM_STEP))
  }, [])

  const setActualOneToOne = React.useCallback(() => {
    setFitMode("actual")
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [])

  React.useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === "+" || event.key === "=") {
        event.preventDefault()
        zoomIn()
      } else if (event.key === "-") {
        event.preventDefault()
        zoomOut()
      } else if (event.key === "0") {
        event.preventDefault()
        resetView("fit")
      } else if (event.key === "1") {
        event.preventDefault()
        setActualOneToOne()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [open, zoomIn, zoomOut, resetView, setActualOneToOne])

  const label = caption || alt || "图片预览"

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[92vh] w-[92vw] max-w-5xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="flex flex-row items-center justify-between gap-2 border-b border-border/80 px-4 py-2.5 pr-12">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-sm font-medium">{label}</DialogTitle>
            <DialogDescription className="sr-only">图片灯箱预览，支持缩放、1:1 比例切换与 Esc 关闭。</DialogDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1" role="toolbar" aria-label="图片缩放工具栏">
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="缩小 (-)"
              title="缩小 (-)"
              onClick={zoomOut}
            >
              <ZoomOutIcon />
            </Button>
            <span className="min-w-11 text-center font-mono text-xs tabular-nums text-muted-foreground">
              {fitMode === "fit" ? "适应" : `${Math.round(scale * 100)}%`}
            </span>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="放大 (+)"
              title="放大 (+)"
              onClick={zoomIn}
            >
              <ZoomInIcon />
            </Button>
            <Button
              type="button"
              size="xs"
              variant={fitMode === "actual" && scale === 1 ? "secondary" : "ghost"}
              title="原始 1:1 比例 (1)"
              onClick={setActualOneToOne}
            >
              1:1
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant={fitMode === "fit" ? "secondary" : "ghost"}
              aria-label="适应视口 (0)"
              title="适应视口 (0)"
              onClick={() => resetView("fit")}
            >
              <RotateCcwIcon />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              asChild
              aria-label="新标签页打开"
              title="新标签页打开"
            >
              <a href={src} target="_blank" rel="noreferrer">
                <ExternalLinkIcon />
              </a>
            </Button>
            {downloadUrl ? (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                asChild
                aria-label="下载图片"
                title="下载图片"
              >
                <a href={downloadUrl} target="_blank" rel="noreferrer" download>
                  <DownloadIcon />
                </a>
              </Button>
            ) : null}
          </div>
        </DialogHeader>

        <div
          className={cn(
            "relative flex min-h-[260px] flex-1 items-center justify-center overflow-hidden bg-muted/35 p-4 select-none",
            fitMode === "actual" ? (dragging ? "cursor-grabbing" : "cursor-grab") : "cursor-zoom-in",
          )}
          onWheel={(event) => {
            event.preventDefault()
            setFitMode("actual")
            const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15
            setScale((prev) => clampScale(prev * factor))
          }}
          onDoubleClick={() => {
            if (fitMode === "fit") setActualOneToOne()
            else resetView("fit")
          }}
          onPointerDown={(event) => {
            if (fitMode !== "actual" || event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            setDragging(true)
            dragRef.current = {
              startX: event.clientX,
              startY: event.clientY,
              originX: offset.x,
              originY: offset.y,
            }
          }}
          onPointerMove={(event) => {
            if (!dragRef.current) return
            setOffset({
              x: dragRef.current.originX + (event.clientX - dragRef.current.startX),
              y: dragRef.current.originY + (event.clientY - dragRef.current.startY),
            })
          }}
          onPointerUp={() => {
            dragRef.current = null
            setDragging(false)
          }}
          onPointerCancel={() => {
            dragRef.current = null
            setDragging(false)
          }}
        >
          <img
            src={src}
            alt={alt ?? ""}
            draggable={false}
            style={
              fitMode === "actual"
                ? { transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`, transformOrigin: "center center" }
                : undefined
            }
            className={cn(
              "rounded-md transition-transform duration-75",
              fitMode === "fit" ? "max-h-[74vh] max-w-full object-contain" : "max-w-none object-none",
            )}
          />
        </div>

        {(caption || alt) ? (
          <div className="flex items-center justify-between gap-2 border-t border-border/70 bg-card/70 px-4 py-2 text-xs text-muted-foreground">
            <span className="truncate">{caption || alt}</span>
            <span className="shrink-0 text-[11px] opacity-75">滚轮缩放 · 双击切换 1:1 · Esc 关闭</span>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export function ClickableLightboxImage({
  src,
  alt,
  title,
  className,
  downloadUrl,
  ...rest
}: React.ComponentProps<"img"> & { downloadUrl?: string | undefined }) {
  const [open, setOpen] = React.useState(false)
  if (!src) return null

  return (
    <>
      <span className="group/img relative my-3 inline-block max-w-full align-top">
        <img
          {...rest}
          src={src}
          alt={alt ?? ""}
          title={title ?? alt}
          onClick={() => setOpen(true)}
          className={cn(
            "max-w-full cursor-zoom-in rounded-lg border border-border/70 bg-card/40 transition-shadow hover:shadow-md",
            className,
          )}
        />
        <button
          type="button"
          aria-label="放大查看图片"
          title="放大查看图片"
          onClick={() => setOpen(true)}
          className="absolute right-2 bottom-2 inline-flex size-7 items-center justify-center rounded-md border border-border/70 bg-background/85 text-foreground opacity-0 shadow-xs backdrop-blur-xs transition-opacity group-hover/img:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <Maximize2Icon className="size-3.5" />
        </button>
      </span>
      <ImageLightbox
        src={src}
        alt={alt}
        caption={title || alt}
        open={open}
        onOpenChange={setOpen}
        downloadUrl={downloadUrl}
      />
    </>
  )
}
