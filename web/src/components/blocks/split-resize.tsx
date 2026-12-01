import * as React from "react"
import { cn } from "cn"
import {
  clampSideWidth,
  clearStoredSideWidth,
  effectiveMaxWidth,
  readStoredSideWidth,
  writeStoredSideWidth,
} from "@/lib/split-width"

export type UseResizableSideWidthOptions = {
  defaultWidth: number
  minWidth: number
  maxWidth: number
  containerWidth: number
  storageKey: string
  enabled: boolean
}

export function useResizableSideWidth({
  defaultWidth,
  minWidth,
  maxWidth,
  containerWidth,
  storageKey,
  enabled,
}: UseResizableSideWidthOptions) {
  const [preferredWidth, setPreferredWidth] = React.useState<number>(
    () => readStoredSideWidth(storageKey) ?? defaultWidth,
  )
  const [dragging, setDragging] = React.useState(false)
  const dragRef = React.useRef<{ startX: number; startWidth: number } | null>(null)
  const maxAllowed = effectiveMaxWidth(minWidth, maxWidth, containerWidth)
  const width = clampSideWidth(preferredWidth, minWidth, maxWidth, containerWidth)
  const latestWidthRef = React.useRef(width)
  latestWidthRef.current = width

  React.useEffect(() => {
    setPreferredWidth(readStoredSideWidth(storageKey) ?? defaultWidth)
  }, [storageKey, defaultWidth])

  React.useEffect(() => {
    if (!dragging) return
    const prevCursor = document.body.style.cursor
    const prevUserSelect = document.body.style.userSelect
    document.body.style.cursor = "col-resize"
    document.body.style.userSelect = "none"
    return () => {
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevUserSelect
    }
  }, [dragging])

  const reset = React.useCallback(() => {
    setPreferredWidth(defaultWidth)
    clearStoredSideWidth(storageKey)
  }, [defaultWidth, storageKey])

  const onPointerDown = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!enabled || event.button !== 0) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      const startWidth = latestWidthRef.current
      dragRef.current = { startX: event.clientX, startWidth }
      setDragging(true)
    },
    [enabled],
  )

  const onPointerMove = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current
      if (drag === null) return
      const next = clampSideWidth(
        drag.startWidth + (event.clientX - drag.startX),
        minWidth,
        maxWidth,
        containerWidth,
      )
      latestWidthRef.current = next
      setPreferredWidth(next)
    },
    [containerWidth, maxWidth, minWidth],
  )

  const finishDrag = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (dragRef.current === null) return
      dragRef.current = null
      setDragging(false)
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
      writeStoredSideWidth(storageKey, latestWidthRef.current)
    },
    [storageKey],
  )

  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (!enabled) return
      const step = event.shiftKey ? 40 : 16
      if (event.key === "ArrowLeft") {
        event.preventDefault()
        const next = clampSideWidth(latestWidthRef.current - step, minWidth, maxWidth, containerWidth)
        setPreferredWidth(next)
        writeStoredSideWidth(storageKey, next)
      } else if (event.key === "ArrowRight") {
        event.preventDefault()
        const next = clampSideWidth(latestWidthRef.current + step, minWidth, maxWidth, containerWidth)
        setPreferredWidth(next)
        writeStoredSideWidth(storageKey, next)
      } else if (event.key === "Home") {
        event.preventDefault()
        reset()
      }
    },
    [containerWidth, enabled, maxWidth, minWidth, reset, storageKey],
  )

  return {
    width,
    minWidth,
    maxWidth: maxAllowed,
    dragging,
    onPointerDown,
    onPointerMove,
    onPointerUp: finishDrag,
    onPointerCancel: finishDrag,
    onDoubleClick: reset,
    onKeyDown,
  }
}

export function SplitResizeHandle({
  label,
  width,
  minWidth,
  maxWidth,
  dragging,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onDoubleClick,
  onKeyDown,
}: {
  label: string
  width: number
  minWidth: number
  maxWidth: number
  dragging: boolean
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void
  onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => void
  onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => void
  onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => void
  onDoubleClick: () => void
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`调整${label}宽度`}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={width}
      tabIndex={0}
      data-slot="split-resize-handle"
      data-resizing={dragging ? "true" : undefined}
      title="拖拽调节宽度，双击恢复默认"
      style={{ left: `${width}px` }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      className="group/resize absolute inset-y-0 z-30 -ml-[3px] w-[7px] cursor-col-resize touch-none select-none outline-none"
    >
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-y-0 left-[2px] w-[2px] transition-colors duration-150",
          dragging
            ? "bg-primary"
            : "bg-transparent group-hover/resize:bg-primary/60 group-focus-visible/resize:bg-primary",
        )}
      />
    </div>
  )
}
