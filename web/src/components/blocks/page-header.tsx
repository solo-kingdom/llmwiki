/**
 * PageHeader — title, optional breadcrumbs, one primary action, up to two secondary actions.
 * Secondary actions fold into an overflow menu when the header container is narrow.
 */
import * as React from "react"
import { ArrowLeftIcon, MoreHorizontalIcon } from "lucide-react"
import { cn } from "cn"
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { AppLink } from "@/components/blocks/router"
import { useContainerWidth } from "@/components/blocks/use-container-width"
import { vocab } from "@/lib/vocab"

export type HeaderAction = {
  label: string
  icon?: React.ReactNode | undefined
  /** Icon-only rendering (label becomes aria-label + title). Use only when the icon is unambiguous
   *  (refresh, archive, export, more…); ambiguous custom actions keep icon + label. Requires `icon`. */
  iconOnly?: boolean | undefined
  onSelect: () => void
  destructive?: boolean | undefined
  disabled?: boolean | undefined
}

export function PageHeader({
  title, headingAs = "h1", icon, breadcrumbs = [], primary, actions = [], inlineMax = 2, sidebarTrigger = true, leading, toolbar, className,
}: {
  title: string
  /** Render the page header title as `<span>` when the main body already renders the page's sole `<h1>`. */
  headingAs?: "h1" | "span" | undefined
  /** Optional 16px leading icon beside the page title (for top-level or split detail headers). */
  icon?: React.ReactNode | undefined
  breadcrumbs?: { label: string; to: string }[] | undefined
  /** The single most important action (a <Button> or a link styled as one). */
  primary?: React.ReactNode | undefined
  /** At most `inlineMax` are shown inline on wide containers; the rest live in the overflow menu. */
  actions?: HeaderAction[] | undefined
  /** Inline budget for non-destructive actions (default 2). Raise only when the extra actions are iconOnly and
   *  unambiguous (a document reader's info/backlinks/history icons) — text actions stay at the default. */
  inlineMax?: number | undefined
  /** Render the shell's sidebar toggle (requires the shell's SidebarProvider). */
  sidebarTrigger?: boolean | undefined
  /** Rendered after the sidebar toggle, e.g. `<ListPaneTrigger />` of a ListDetailLayout. */
  leading?: React.ReactNode | undefined
  /** Optional filter/control toolbar embedded in the header; wraps onto a second row on narrow containers. */
  toolbar?: React.ReactNode | undefined
  className?: string | undefined
}) {
  const [ref, width] = useContainerWidth<HTMLElement>()
  const wide = width === 0 || width >= 560
  // destructive actions never sit inline: they always end the overflow menu
  const safe = actions.filter((action) => !action.destructive)
  const inline = wide ? safe.slice(0, inlineMax) : []
  const overflow = [...safe.slice(inline.length), ...actions.filter((action) => action.destructive)]
  const hasToolbar = toolbar !== undefined
  const hasTrailing = inline.length > 0 || overflow.length > 0 || primary !== undefined

  const trailingControls = (
    <>
      {inline.map((action) => (
        action.iconOnly === true && action.icon !== undefined ? (
          <Button key={action.label} variant="ghost" size="icon-sm" onClick={action.onSelect} disabled={action.disabled}
            aria-label={action.label} title={action.label}
            className={cn(action.destructive && "text-destructive hover:text-destructive")}>
            {action.icon}
          </Button>
        ) : (
          <Button key={action.label} variant="ghost" size="sm" onClick={action.onSelect} disabled={action.disabled}
            className={cn(action.destructive && "text-destructive hover:text-destructive")}>
            {action.icon}{action.label}
          </Button>
        )
      ))}
      {overflow.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={vocab.copy.more}><MoreHorizontalIcon /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {overflow.map((action) => (
              <DropdownMenuItem key={action.label} onSelect={action.onSelect} disabled={action.disabled} variant={action.destructive ? "destructive" : "default"}>
                {action.icon}{action.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {primary}
    </>
  )

  const parentCrumb = breadcrumbs.length > 0 ? breadcrumbs[breadcrumbs.length - 1] : undefined
  const HeadingTag = headingAs === "span" ? "span" : "h1"

  const breadcrumbBlock = (
    <Breadcrumb className={cn("min-w-0", !hasToolbar && "flex-1")}>
      <BreadcrumbList className="flex-nowrap">
        {parentCrumb !== undefined ? (
          <>
            <BreadcrumbItem className="inline-flex shrink-0 @lg/header:hidden">
              <BreadcrumbLink asChild>
                <AppLink
                  to={parentCrumb.to}
                  aria-label={`返回上级：${parentCrumb.label}`}
                  title={`返回 ${parentCrumb.label}`}
                  className="inline-flex h-6 max-w-32 items-center gap-1 rounded-md border border-border/75 bg-muted/45 px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <ArrowLeftIcon className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{parentCrumb.label}</span>
                </AppLink>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator
              className={cn(
                headingAs === "span" ? "hidden" : "inline-flex @lg/header:hidden",
              )}
            />
          </>
        ) : null}
        {breadcrumbs.map((crumb) => (
          <React.Fragment key={crumb.to}>
            <BreadcrumbItem className="hidden @lg/header:inline-flex">
              <BreadcrumbLink asChild><AppLink to={crumb.to} className="max-w-40 truncate">{crumb.label}</AppLink></BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator className="hidden @lg/header:inline-flex" />
          </React.Fragment>
        ))}
        <BreadcrumbItem
          className={cn(
            "min-w-0",
            headingAs === "span" && parentCrumb !== undefined && "hidden @lg/header:inline-flex",
          )}
        >
          <BreadcrumbPage>
            <HeadingTag className="inline-flex max-w-full min-w-0 items-center gap-1.5 text-sm font-medium [&_svg]:size-4 [&_svg]:shrink-0">
              {icon}
              <span className="truncate">{title}</span>
            </HeadingTag>
          </BreadcrumbPage>
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  )

  if (!hasToolbar) {
    return (
      <header ref={ref} className={cn("@container/header flex h-12 shrink-0 items-center gap-2 border-b border-border/80 bg-background/95 px-4 backdrop-blur-xs", className)}>
        {sidebarTrigger ? <SidebarTrigger className="-ml-1" /> : null}
        {leading}
        {breadcrumbBlock}
        {trailingControls}
      </header>
    )
  }

  return (
    <header ref={ref} className={cn("@container/header flex min-h-12 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border/80 bg-background/95 px-4 py-1.5 backdrop-blur-xs", className)}>
      <div className="order-1 flex min-w-0 flex-1 items-center gap-2 @3xl/header:flex-initial">
        {sidebarTrigger ? <SidebarTrigger className="-ml-1 shrink-0" /> : null}
        {leading}
        {breadcrumbBlock}
      </div>
      <div
        data-slot="page-header-toolbar"
        className="order-3 flex min-w-0 basis-full flex-wrap items-center gap-2 @3xl/header:order-2 @3xl/header:flex-1 @3xl/header:basis-auto @3xl/header:border-l @3xl/header:border-border/70 @3xl/header:pl-3 [&>[data-surface=toolbar]]:flex-1"
      >
        {toolbar}
      </div>
      {hasTrailing ? (
        <div className="order-2 flex shrink-0 items-center gap-1 @3xl/header:order-3">
          {trailingControls}
        </div>
      ) : null}
    </header>
  )
}
