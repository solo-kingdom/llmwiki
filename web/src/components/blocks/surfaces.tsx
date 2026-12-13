/**
 * Surfaces — the layout layer. Surfaces own every border, radius, padding, gap and divider; pages compose
 * them and never write those classes (lint: ui-template/no-layout-classes).
 *
 * Geometry contract (two radius levels, seams owned by containers):
 *   frame  — the AppShell canvas: radius-xl, fixed to the viewport (border, margin and radius always visible).
 *   scroll — html/body and the frame never scroll. The only scrollers are ScrollRegions declared by surfaces:
 *            Page (padded) = header + one main region; Split / SectionLayout = side + main; ListDetailLayout =
 *            pane + detail. Pages never add their own scroll containers. Regions are `relative` so absolutely
 *            positioned descendants (Radix hidden form inputs, popper anchors) overflow the region, not the frame.
 *   panel  — primary bordered container inside a page (Panel, DataTable frame, LogView): radius-xl;
 *            nested cards and sub-blocks use radius-lg. Flush children of a panel have no radius or border.
 *   seams  — a split draws its divider on the container edge, so it always runs from the header rule to the
 *            frame bottom. Siblings never draw borders toward each other.
 */
import * as React from "react"
import { ChevronRightIcon, FolderTreeIcon, PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react"
import { cn } from "cn"
import { useRegisterSecondaryMenu } from "@/components/blocks/app-shell"
import { PageHeader, type HeaderAction } from "@/components/blocks/page-header"
import { AppLink, useAppPathname } from "@/components/blocks/router"
import { SplitResizeHandle, useResizableSideWidth } from "@/components/blocks/split-resize"
import { useContainerWidth } from "@/components/blocks/use-container-width"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { readStoredSideCollapsed, SPLIT_SIDE_PRESETS, writeStoredSideCollapsed } from "@/lib/split-width"

type Width = "narrow" | "reading" | "form" | "full"
const maxWidth: Record<Width, string> = { narrow: "max-w-2xl", reading: "max-w-3xl", form: "max-w-4xl", full: "" }
const gapClass = { xs: "gap-1", sm: "gap-2", md: "gap-4", lg: "gap-6", xl: "gap-8" } as const
export type Gap = keyof typeof gapClass

/** Padded, width-limited content column. Used by Page (padded) and inside Split / SectionLayout content. */
export function Body({ width = "full", gap = "lg", align = "center", children }: { width?: Width | undefined; gap?: Gap | undefined; align?: "center" | "start" | undefined; children: React.ReactNode }) {
  return <div data-surface="body" className={cn("@container/page flex w-full min-w-0 flex-1 flex-col p-4 @3xl/page:p-6", align === "center" && "mx-auto", gapClass[gap], maxWidth[width])}>{children}</div>
}

/**
 * Page — fixed header + content. `padded` (default): one main ScrollRegion around a Body. `fill`: the content is a
 * full-bleed surface that declares its own regions (Split, SectionLayout, ListDetailLayout) or a conversation
 * (ScrollRegion + ComposerDock).
 */
export function Page({ title, headingAs = "h1", icon, breadcrumbs, primary, actions, inlineMax, leading, toolbar, width = "full", gap = "lg", layout = "padded", children }: {
  title: string
  /** Set to "span" when the page body already renders the sole `<h1>` heading. */
  headingAs?: "h1" | "span" | undefined
  icon?: React.ReactNode | undefined
  breadcrumbs?: { label: string; to: string }[] | undefined
  primary?: React.ReactNode | undefined
  actions?: HeaderAction[] | undefined
  /** Inline budget for header actions; see PageHeader (default 2, raise only for iconOnly actions). */
  inlineMax?: number | undefined
  leading?: React.ReactNode | undefined
  toolbar?: React.ReactNode | undefined
  width?: Width | undefined
  gap?: Gap | undefined
  layout?: "padded" | "fill" | undefined
  children: React.ReactNode
}) {
  return (
    <div data-surface="page" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageHeader title={title} headingAs={headingAs} icon={icon} breadcrumbs={breadcrumbs} primary={primary} actions={actions} inlineMax={inlineMax} leading={leading} toolbar={toolbar} />
      {layout === "padded"
        ? <ScrollRegion><Body width={width} gap={gap}>{children}</Body></ScrollRegion>
        : <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>}
    </div>
  )
}

/**
 * ScrollRegion — a declared scroller (the only kind there is). `follow` keeps the view pinned to the bottom while
 * content grows (streaming) unless the user scrolled up. Native scrollbars are hidden (`no-scrollbar`) so rules and
 * dividers reach the edge with 0px gutter; an overlay thumb appears on scroll/hover and fades after idle.
 */
function OverlayScrollbar({ targetRef }: { targetRef: React.RefObject<HTMLDivElement | null> }) {
  const [thumb, setThumb] = React.useState<{ height: number; top: number } | null>(null)
  const [active, setActive] = React.useState(false)
  const [hovering, setHovering] = React.useState(false)
  const [dragging, setDragging] = React.useState(false)
  const timerRef = React.useRef<number | undefined>(undefined)
  const dragRef = React.useRef<{ startY: number; startTop: number; track: number; maxScroll: number } | null>(null)

  React.useEffect(() => {
    const el = targetRef.current
    if (el === null) return
    if (typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(hover: none), (pointer: coarse)").matches) {
      return
    }
    const update = () => {
      const { scrollHeight, clientHeight, scrollTop } = el
      if (scrollHeight <= clientHeight + 1) {
        setThumb(null)
        return
      }
      const track = Math.max(0, clientHeight - 4)
      const height = Math.min(track, Math.max(24, Math.round((clientHeight / scrollHeight) * track)))
      const maxScroll = Math.max(1, scrollHeight - clientHeight)
      const maxTop = Math.max(0, track - height)
      const top = Math.min(maxTop, Math.max(0, Math.round((scrollTop / maxScroll) * maxTop)))
      setThumb({ height, top })
    }
    const onScroll = () => {
      update()
      setActive(true)
      window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setActive(false), 800)
    }
    update()
    const resize = new ResizeObserver(update)
    resize.observe(el)
    for (const child of Array.from(el.children)) resize.observe(child)
    const mutations = new MutationObserver(() => {
      resize.disconnect()
      resize.observe(el)
      for (const child of Array.from(el.children)) resize.observe(child)
      update()
    })
    mutations.observe(el, { childList: true })
    el.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      window.clearTimeout(timerRef.current)
      resize.disconnect()
      mutations.disconnect()
      el.removeEventListener("scroll", onScroll)
    }
  }, [targetRef])

  if (thumb === null) return null
  const visible = active || hovering || dragging
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const el = targetRef.current
    if (el === null) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const track = Math.max(1, el.clientHeight - 4 - thumb.height)
    dragRef.current = { startY: event.clientY, startTop: el.scrollTop, track, maxScroll: Math.max(1, el.scrollHeight - el.clientHeight) }
    setDragging(true)
  }
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    const el = targetRef.current
    if (drag === null || el === null) return
    el.scrollTop = drag.startTop + ((event.clientY - drag.startY) / drag.track) * drag.maxScroll
  }
  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current === null) return
    dragRef.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  return (
    <div
      aria-hidden="true"
      data-slot="scroll-rail"
      data-state={visible ? "visible" : "hidden"}
      onPointerEnter={() => setHovering(true)}
      onPointerLeave={() => setHovering(false)}
      className={cn(
        "pointer-events-auto absolute inset-y-0.5 right-0 z-20 w-2 select-none transition-opacity duration-200 motion-reduce:transition-none",
        visible ? "opacity-100" : "opacity-0",
      )}
    >
      <div
        data-slot="scroll-thumb"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        style={{ height: thumb.height, transform: `translateY(${thumb.top}px)` }}
        className={cn(
          "mx-auto w-1 rounded-full transition-colors duration-150",
          dragging ? "bg-foreground/45" : "bg-foreground/25 hover:bg-foreground/45",
        )}
      />
    </div>
  )
}

export function ScrollRegion({
  name = "main",
  label,
  follow = false,
  overflowX = false,
  role,
  ariaLive,
  scrollRef,
  onScroll,
  contentClassName,
  children,
}: {
  name?: string | undefined
  label?: string | undefined
  follow?: boolean | undefined
  overflowX?: boolean | undefined
  role?: React.AriaRole | undefined
  ariaLive?: "off" | "polite" | "assertive" | undefined
  scrollRef?: React.RefObject<HTMLDivElement | null> | undefined
  onScroll?: React.UIEventHandler<HTMLDivElement> | undefined
  contentClassName?: string | undefined
  children: React.ReactNode
}) {
  const internalRef = React.useRef<HTMLDivElement>(null)
  const targetRef = scrollRef ?? internalRef
  const pinned = React.useRef(true)
  React.useEffect(() => {
    const el = targetRef.current
    if (!follow || el === null) return
    const handleScroll = () => { pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }
    const toBottom = () => { if (pinned.current) el.scrollTop = el.scrollHeight }
    toBottom()
    const observer = new ResizeObserver(toBottom)
    for (const child of Array.from(el.children)) observer.observe(child)
    el.addEventListener("scroll", handleScroll, { passive: true })
    return () => { observer.disconnect(); el.removeEventListener("scroll", handleScroll) }
  }, [follow, targetRef])
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div
        ref={targetRef}
        data-scroll-region={name}
        onScroll={onScroll}
        role={role ?? (label !== undefined ? "region" : undefined)}
        aria-label={label}
        aria-live={ariaLive}
        tabIndex={label !== undefined ? 0 : undefined}
        className={cn(
          "no-scrollbar relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
          overflowX && "overflow-x-auto",
          contentClassName,
        )}
      >
        {children}
      </div>
      <OverlayScrollbar targetRef={targetRef} />
    </div>
  )
}

type SplitSideState = {
  hidden: boolean
  label: string
  open: () => void
}
const SplitSideContext = React.createContext<SplitSideState | null>(null)

/** Opens or expands the Split's side column; renders nothing while the side column is visible on desktop. */
export function SplitSideTrigger({ icon }: { icon?: "tree" | "panel" | undefined }) {
  const state = React.useContext(SplitSideContext)
  if (state === null || !state.hidden) return null
  const useTreeIcon =
    icon === "tree" ||
    (icon === undefined && /(目录|树|蓝图|档案|知识)/.test(state.label))
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={`展开${state.label}`}
      title={`展开${state.label}`}
      onClick={state.open}
      className="shrink-0 text-muted-foreground hover:text-foreground"
    >
      {useTreeIcon ? <FolderTreeIcon /> : <PanelLeftOpenIcon />}
    </Button>
  )
}

function CloseSheetOnRouteChange({ onNavigate }: { onNavigate: () => void }) {
  const pathname = useAppPathname()
  const prevRef = React.useRef(pathname)
  React.useEffect(() => {
    if (prevRef.current !== pathname) {
      prevRef.current = pathname
      onNavigate()
    }
  }, [pathname, onNavigate])
  return null
}

/**
 * Split — side column + main column, each its own scroll region, divider drawn by the container (full height,
 * meets the header rule above and the frame edge below). Below `collapseBelow` px it stacks (or becomes a Sheet
 * when `collapsible` is enabled).
 *
 * Independent dual-header mode: pass `sideTitle` (and optionally `sideActions` / `sideSubheader`), `collapsible`,
 * and `mainScroll={false}`, then place a `<Page leading={<SplitSideTrigger />} ...>` inside `children`. Both the
 * side column header and the main column PageHeader share the same 48px (`h-12`) rule and full-height divider.
 *
 * Padding contract: the side column carries `p-3`; the main column carries none. Content placed in `main`
 * must own its padding (a `Body`, or a full-bleed surface such as a canvas) — a bordered `Panel` dropped
 * straight into `main` puts its border against the divider and the header rule, reading as a double line.
 */
export function Split({
  side,
  sideHeader,
  sideTitle,
  sideActions,
  sideSubheader,
  sideLabel,
  sideWidth = "md",
  sidePosition = "start",
  collapseBelow = 720,
  collapsible = false,
  mainScroll = true,
  resizable,
  storageKey,
  children,
}: {
  side: React.ReactNode
  sideHeader?: React.ReactNode | undefined
  /** Independent 48px side header title slot (left side); aligns with PageHeader across the divider. */
  sideTitle?: React.ReactNode | undefined
  /** Independent 48px side header action slot (right side, before the collapse button). */
  sideActions?: React.ReactNode | undefined
  /** Optional fixed filter/tool strip below the side header and above the side scroll region. */
  sideSubheader?: React.ReactNode | undefined
  sideLabel: string
  sideWidth?: "sm" | "md" | "lg" | undefined
  /** "end" puts the side column after the main column (e.g. a document outline rail); stacked mode keeps side first. */
  sidePosition?: "start" | "end" | undefined
  collapseBelow?: number | undefined
  /** Allow collapsing the side column on desktop (and turn it into a Sheet below `collapseBelow`). */
  collapsible?: boolean | undefined
  /** When false, children manage their own header + ScrollRegion (e.g. a full `<Page>`). Default true. */
  mainScroll?: boolean | undefined
  resizable?: boolean | undefined
  storageKey?: string | undefined
  children: React.ReactNode
}) {
  const [ref, width] = useContainerWidth<HTMLDivElement>()
  const stacked = width > 0 && width < collapseBelow
  const end = sidePosition === "end" && !stacked
  const effectiveStorageKey = storageKey ?? sideLabel
  const [desktopCollapsed, setDesktopCollapsed] = React.useState<boolean>(
    () => (collapsible ? readStoredSideCollapsed(effectiveStorageKey) : false),
  )
  const [sheetOpen, setSheetOpen] = React.useState(false)

  React.useEffect(() => {
    if (!collapsible) return
    setDesktopCollapsed(readStoredSideCollapsed(effectiveStorageKey))
  }, [collapsible, effectiveStorageKey])

  const setCollapsed = React.useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setDesktopCollapsed((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next
        writeStoredSideCollapsed(effectiveStorageKey, resolved)
        return resolved
      })
    },
    [effectiveStorageKey],
  )

  const useSheet = collapsible && !end && stacked
  const sideHiddenDesktop = collapsible && !end && !stacked && desktopCollapsed
  const canResize = !stacked && !end && !sideHiddenDesktop && (resizable ?? true)
  const preset = SPLIT_SIDE_PRESETS[sideWidth]
  const resize = useResizableSideWidth({
    ...preset,
    containerWidth: width,
    storageKey: effectiveStorageKey,
    enabled: canResize,
  })
  const colsEnd = { sm: "grid-cols-[minmax(0,1fr)_12rem]", md: "grid-cols-[minmax(0,1fr)_14rem]", lg: "grid-cols-[minmax(0,1fr)_18rem]" }[sideWidth]

  const hasIndependentHeader = sideTitle !== undefined || sideActions !== undefined
  const renderSideBody = (inSheet: boolean) => (
    <>
      {hasIndependentHeader ? (
        <div
          data-surface="split-side-header"
          className={cn(
            "flex h-12 shrink-0 items-center gap-2 border-b bg-background px-3",
            inSheet && "pr-10",
          )}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2 text-sm font-semibold text-foreground [&_svg]:size-4 [&_svg]:shrink-0">
            {sideTitle}
          </div>
          {sideActions !== undefined || (collapsible && !inSheet) ? (
            <div className="flex shrink-0 items-center gap-0.5">
              {sideActions}
              {collapsible && !inSheet ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`收起${sideLabel}`}
                  title={`收起${sideLabel}`}
                  onClick={() => setCollapsed(true)}
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                >
                  <PanelLeftCloseIcon />
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : sideHeader !== undefined ? (
        <div data-surface="split-side-header" className="shrink-0 border-b p-3">{sideHeader}</div>
      ) : null}
      {sideSubheader !== undefined ? (
        <div data-surface="split-side-subheader" className="shrink-0 border-b px-3 py-2">{sideSubheader}</div>
      ) : null}
      <ScrollRegion name="side">
        <div className="p-3">{side}</div>
      </ScrollRegion>
    </>
  )

  const closeSheet = React.useCallback(() => setSheetOpen(false), [])
  const openSide = React.useCallback(() => {
    if (useSheet) setSheetOpen(true)
    else setCollapsed(false)
  }, [useSheet, setCollapsed])
  const toggleSide = React.useCallback(() => {
    if (useSheet) setSheetOpen((open) => !open)
    else setCollapsed((prev) => !prev)
  }, [useSheet, setCollapsed])

  useRegisterSecondaryMenu(collapsible && sidePosition !== "end", toggleSide)
  const sideState = React.useMemo<SplitSideState>(
    () => ({ hidden: useSheet || sideHiddenDesktop, label: sideLabel, open: openSide }),
    [useSheet, sideHiddenDesktop, sideLabel, openSide],
  )

  const useGrid = !stacked && !sideHiddenDesktop

  return (
    <SplitSideContext.Provider value={sideState}>
      <div
        ref={ref}
        data-surface="split"
        style={useGrid && !end ? { gridTemplateColumns: `${resize.width}px minmax(0, 1fr)` } : undefined}
        className={cn(
          "relative min-h-0 min-w-0 flex-1",
          useGrid
            ? cn("grid grid-rows-[minmax(0,1fr)]", end && colsEnd)
            : cn("flex flex-col", stacked && !useSheet && "divide-y"),
        )}
      >
        {useSheet ? (
          <>
            {sheetOpen ? <CloseSheetOnRouteChange onNavigate={closeSheet} /> : null}
            <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
              <SheetContent side="left" className="w-80 max-w-[85vw] gap-0 p-0">
                <SheetTitle className="sr-only">{sideLabel}</SheetTitle>
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{renderSideBody(true)}</div>
              </SheetContent>
            </Sheet>
          </>
        ) : sideHiddenDesktop ? null : (
          <aside
            data-surface="split-side"
            aria-label={sideLabel}
            className={cn(
              "flex min-w-0 flex-col overflow-hidden",
              stacked ? "max-h-[40%] shrink-0" : "h-full min-h-0",
              end ? "order-2 border-l" : (!stacked && "border-r"),
            )}
          >
            {renderSideBody(false)}
          </aside>
        )}
        {mainScroll ? (
          <div
            data-surface="split-main"
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
              useGrid && "h-full",
              end && "order-1",
              resize.dragging && "pointer-events-none select-none",
            )}
          >
            <ScrollRegion name="main">{children}</ScrollRegion>
          </div>
        ) : (
          <div
            data-surface="split-pane-main"
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
              useGrid && "h-full",
              end && "order-1",
              resize.dragging && "pointer-events-none select-none",
            )}
          >
            {children}
          </div>
        )}
        {canResize ? (
          <SplitResizeHandle
            label={sideLabel}
            width={resize.width}
            minWidth={resize.minWidth}
            maxWidth={resize.maxWidth}
            dragging={resize.dragging}
            onPointerDown={resize.onPointerDown}
            onPointerMove={resize.onPointerMove}
            onPointerUp={resize.onPointerUp}
            onPointerCancel={resize.onPointerCancel}
            onDoubleClick={resize.onDoubleClick}
            onKeyDown={resize.onKeyDown}
          />
        ) : null}
      </div>
    </SplitSideContext.Provider>
  )
}

/** Panel — a primary bordered region (radius-xl). Header row (title / description / actions) is separated by a rule. */
export function Panel({ title, description, actions, padding = "md", tone = "card", children }: {
  title?: React.ReactNode | undefined; description?: React.ReactNode | undefined; actions?: React.ReactNode | undefined
  /** "none" for flush content (tables, lists, logs) that runs to the panel edges. */
  padding?: "none" | "md" | undefined
  tone?: "card" | "muted" | undefined
  children: React.ReactNode
}) {
  const head = title !== undefined || description !== undefined || actions !== undefined
  return (
    <section data-surface="panel" className={cn("min-w-0 overflow-clip rounded-xl border border-border/85 shadow-xs", tone === "card" ? "bg-card" : "bg-muted/35 shadow-none")}>
      {head ? (
        <div className="flex min-w-0 items-center gap-3 border-b border-border/75 px-4 py-3">
          <div className="min-w-0 flex-1">
            {title !== undefined ? <h2 className="truncate text-sm font-semibold tracking-[-0.01em]">{title}</h2> : null}
            {description !== undefined ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
          </div>
          {actions !== undefined ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      <div className={cn("min-w-0", padding === "md" && "p-4")}>{children}</div>
    </section>
  )
}

/** Section — unbordered group with a heading; vertical rhythm comes from the parent Body/Stack gap. */
export function Section({ title, description, actions, gap = "md", size = "md", children }: {
  title: React.ReactNode; description?: React.ReactNode | undefined; actions?: React.ReactNode | undefined
  gap?: Gap | undefined
  /** "lg" for the top section of a page/settings tab. */
  size?: "md" | "lg" | undefined
  children: React.ReactNode
}) {
  return (
    <section data-surface="section" className={cn("flex min-w-0 flex-col", gapClass[gap])}>
      <div className="flex min-w-0 items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className={size === "lg" ? "text-base font-semibold" : "text-sm font-semibold"}>{title}</h2>
          {description !== undefined ? <p className={cn("text-muted-foreground", size === "lg" ? "mt-1 text-sm" : "mt-0.5 text-xs")}>{description}</p> : null}
        </div>
        {actions !== undefined ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  )
}

/** Stack — vertical (default) or horizontal group with a gap from the scale. The only way pages space things. */
export function Stack({ gap = "md", direction = "column", align, justify, wrap = false, grow = false, children }: {
  gap?: Gap | undefined; direction?: "column" | "row" | undefined; align?: "start" | "center" | "end" | "baseline" | undefined
  justify?: "start" | "between" | "end" | "center" | undefined; wrap?: boolean | undefined; grow?: boolean | undefined; children: React.ReactNode
}) {
  return (
    <div className={cn("flex min-w-0", direction === "column" ? "flex-col" : "flex-row", gapClass[gap], wrap && "flex-wrap", grow && "flex-1",
      align === "start" && "items-start", align === "center" && "items-center", align === "end" && "items-end", align === "baseline" && "items-baseline",
      justify === "between" && "justify-between", justify === "end" && "justify-end", justify === "center" && "justify-center")}>
      {children}
    </div>
  )
}

/** Toolbar — the row above a collection: filters left, actions right (`end`). Wraps on narrow containers. */
export function Toolbar({ children, end }: { children: React.ReactNode; end?: React.ReactNode | undefined }) {
  return (
    <div data-surface="toolbar" className="flex min-w-0 flex-wrap items-center gap-2">
      {children}
      {end !== undefined ? <div className="ml-auto flex flex-wrap items-center gap-2">{end}</div> : null}
    </div>
  )
}

export type PropertyItem = { label: string; value: React.ReactNode; mono?: boolean | undefined; wide?: boolean | undefined }

/** Properties — key/value list for detail pages (label muted, value foreground); falsy items are skipped. */
export function Properties({ items, columns = 1 }: { items: readonly (PropertyItem | false | null | undefined)[]; columns?: 1 | 2 | undefined }) {
  return (
    <dl className={cn("grid min-w-0 gap-x-8 gap-y-2.5 text-sm", columns === 2 && "@xl/page:grid-cols-2")}>
      {items.filter((item): item is PropertyItem => Boolean(item)).map((item) => (
        <div key={item.label} className={cn("grid min-w-0 grid-cols-[9rem_minmax(0,1fr)] gap-4", item.wide && "@xl/page:col-span-2")}>
          <dt className="truncate text-muted-foreground">{item.label}</dt>
          <dd className={cn("min-w-0", item.mono ? "font-mono text-xs leading-5 break-words" : "break-words")}>{item.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Inline — icon + text (or badge + text) on one line. */
export function Inline({ gap = "xs", wrap = false, children }: { gap?: "xs" | "sm" | undefined; wrap?: boolean | undefined; children: React.ReactNode }) {
  return <span className={cn("inline-flex min-w-0 items-center", gap === "xs" ? "gap-1.5" : "gap-2", wrap && "flex-wrap")}>{children}</span>
}

/** Grid — equal columns that collapse to one column on narrow containers (field pairs, choice cards). */
export function Grid({ columns = 2, gap = "md", children }: { columns?: 2 | 3 | undefined; gap?: Gap | undefined; children: React.ReactNode }) {
  return <div className={cn("grid min-w-0", gapClass[gap], columns === 2 ? "@xl/page:grid-cols-2" : "@xl/page:grid-cols-3")}>{children}</div>
}

/** Rows — a flush list of rows with rule dividers; put it in `<Panel padding="none">`. */
export function Rows({ label, children }: { label?: string | undefined; children: React.ReactNode }) {
  return <ul aria-label={label} className="min-w-0 divide-y">{children}</ul>
}
export function Row({ children }: { children: React.ReactNode }) {
  return <li className="flex min-w-0 items-center gap-3 px-4 py-2 text-sm">{children}</li>
}

/** NavList — a compact in-page navigation list (help contents, document outline, section menus).
 *  Rows read as table rows (dividers, 40px); navigation reads as menu items: no dividers, 30px rows,
 *  a leading 16px icon and hover/active surfaces — the same row height as the app sidebar.
 *  Active state is the tinted menu color without the sidebar's left bar. */
export function NavList({ label, children }: { label?: string | undefined; children: React.ReactNode }) {
  return <ul aria-label={label} className="flex min-w-0 flex-col gap-0.5">{children}</ul>
}
export function NavItem({ to, active = false, onSelect, icon, indent = false, depth, trailing, children }: {
  /** Renders a link (middle click / open in new tab work); takes precedence over `onSelect`. */
  to?: string | undefined
  active?: boolean | undefined
  /** Omit for a display-only entry (e.g. a document outline that cannot scroll yet). */
  onSelect?: (() => void) | undefined
  /** Leading 16px icon, same as sidebar items. */
  icon?: React.ReactNode | undefined
  /** Indent one level (document outlines: h3 entries under h2). */
  indent?: boolean | undefined
  /** Tree level (file trees: 0 root … 3). Overrides `indent`; deeper levels clamp at 3. */
  depth?: number | undefined
  /** Trailing element (type badge, count) pinned to the right edge. */
  trailing?: React.ReactNode | undefined
  children: React.ReactNode
}) {
  const interactive = to !== undefined || onSelect !== undefined
  const depthClass = depth === undefined
    ? (indent ? "pl-7" : undefined)
    : ["", "pl-7", "pl-11", "pl-14"][Math.max(0, Math.min(3, depth))]
  const classes = cn(
    "flex h-[var(--sidebar-row-height,30px)] w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground transition-colors [&_svg]:size-4 [&_svg]:shrink-0",
    depthClass,
    interactive && "hover:bg-menu-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
    active && "bg-menu-active font-semibold text-menu-active-foreground shadow-[inset_0_0_0_1px_var(--menu-active-border)] hover:bg-menu-active hover:text-menu-active-foreground [&_svg]:text-primary",
  )
  const body = (
    <>
      {icon}
      <span className="truncate">{children}</span>
      {trailing !== undefined ? <span className="ml-auto shrink-0">{trailing}</span> : null}
    </>
  )
  return (
    <li className="min-w-0">
      {to !== undefined ? (
        <AppLink to={to} aria-current={active ? "page" : undefined} className={classes}>{body}</AppLink>
      ) : onSelect === undefined ? (
        <div className={classes}>{body}</div>
      ) : (
        <button type="button" onClick={onSelect} aria-current={active ? "page" : undefined} className={classes}>{body}</button>
      )}
    </li>
  )
}

/** DisclosureRow — a Row that expands in place (assets, previews); content is separated by a rule. */
export function DisclosureRow({ summary, children }: { summary: React.ReactNode; children?: React.ReactNode | undefined }) {
  const [open, setOpen] = React.useState(false)
  if (children === undefined) return <Row>{summary}</Row>
  return (
    <li className="min-w-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex w-full min-w-0 items-center gap-3 px-4 py-2 text-left text-sm hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
        <ChevronRightIcon className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        {summary}
      </button>
      {open ? <div className="min-w-0 border-t px-4 py-3">{children}</div> : null}
    </li>
  )
}

/** Actions — a row of buttons (form footer, inline actions); `align="end"` for form submit rows. */
export function Actions({ align = "start", children }: { align?: "start" | "end" | "between" | undefined; children: React.ReactNode }) {
  return <div className={cn("flex min-w-0 flex-wrap items-center gap-2", align === "end" && "justify-end", align === "between" && "justify-between")}>{children}</div>
}

/** Centered — vertically centered column inside a Body (start screens: new conversation, onboarding). */
export function Centered({ title, description, children }: { title: string; description?: React.ReactNode | undefined; children?: React.ReactNode | undefined }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col justify-center gap-4 pb-24">
      <div className="text-center">
        <h2 className="text-lg font-semibold">{title}</h2>
        {description !== undefined ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </div>
  )
}
