/**
 * SectionNav — secondary navigation inside a page (settings sections, detail sub-pages).
 * Wide container: a vertical list beside the content (its own scroll region). Narrow: a single horizontally
 * scrolling row above it. The nav never scrolls separately from the page.
 */
import * as React from "react"
import { cn } from "cn"
import type { HeaderAction } from "@/components/blocks/page-header"
import { AppLink, pickActive, useAppPathname, useAppSearch, useIsActive } from "@/components/blocks/router"
import { useContainerWidth } from "@/components/blocks/use-container-width"
import { Body, Page, ScrollRegion, Split, SplitSideTrigger } from "@/components/blocks/surfaces"

export type SectionNavItem = {
  label: string
  to: string
  description?: string | undefined
  /** Optional group header label rendered above contiguous items sharing the same group. */
  group?: string | undefined
  /** Leading 16px icon, same as sidebar NavItem. Optional: text-only entries stay valid. */
  icon?: React.ReactNode | undefined
}

function Entry({ item, vertical, keepSearch }: { item: SectionNavItem; vertical: boolean; keepSearch: boolean }) {
  const active = useIsActive(item.to)
  const search = useAppSearch()
  const to = keepSearch && search !== "" && !item.to.includes("?") ? `${item.to}${search}` : item.to
  return (
    <AppLink to={to} aria-current={active ? "page" : undefined}
      className={cn("flex h-[var(--sidebar-row-height,32px)] shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-sm whitespace-nowrap transition-colors duration-150 hover:bg-menu-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none [&_svg]:size-4 [&_svg]:shrink-0",
        active ? "bg-menu-active font-semibold text-menu-active-foreground shadow-[inset_0_0_0_1px_var(--menu-active-border)] hover:bg-menu-active hover:text-menu-active-foreground [&_svg]:text-primary" : "text-muted-foreground", vertical && "w-full min-w-0")}>
      {item.icon}
      <span className={cn(vertical && "truncate")}>{item.label}</span>
    </AppLink>
  )
}

/**
 * SectionLayout — Split with the section nav as side column and a padded Body as content.
 *
 * When `title` is provided, renders the full-height independent dual-header split (side header + PageHeader on the
 * right column, collapsible on desktop and Sheet on narrow viewports) directly inside the shell frame.
 * Otherwise stays backwards-compatible inside an outer `<Page layout="fill">`.
 */
export function SectionLayout({
  title,
  titleIcon,
  pageTitle,
  pageIcon,
  pagePrimary,
  pageActions,
  items,
  label,
  width = "form",
  align = "start",
  children,
  breakpoint = 720,
  keepSearch = false,
  storageKey,
}: {
  /** Independent side header title (e.g. "设置", "帮助"). Enables dual-header full-height layout. */
  title?: string | undefined
  /** Optional leading 16px icon for the side header. */
  titleIcon?: React.ReactNode | undefined
  /** Optional explicit title for the right content header; defaults to the active section label. */
  pageTitle?: string | undefined
  /** Optional explicit icon for the right content header; defaults to the active section icon. */
  pageIcon?: React.ReactNode | undefined
  /** Right content header primary control (e.g. language switcher Tabs). */
  pagePrimary?: React.ReactNode | undefined
  /** Right content header actions. */
  pageActions?: HeaderAction[] | undefined
  items: SectionNavItem[]
  label: string
  width?: "narrow" | "reading" | "form" | "full" | undefined
  align?: "start" | "center" | undefined
  children: React.ReactNode
  breakpoint?: number | undefined
  /** Keep the current query string when switching sections (for example `?lang=en`). */
  keepSearch?: boolean | undefined
  storageKey?: string | undefined
}) {
  const pathname = useAppPathname()
  const [ref, measured] = useContainerWidth<HTMLDivElement>()
  const vertical = measured === 0 || measured >= breakpoint

  if (title !== undefined) {
    const activeTo = pickActive(pathname, items.map((item) => item.to))
    const activeItem = items.find((item) => item.to === activeTo)
    const resolvedTitle = pageTitle ?? activeItem?.label ?? title
    const resolvedIcon = pageIcon !== undefined ? pageIcon : activeItem?.icon
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Split
          sideLabel={label}
          sideWidth="sm"
          collapseBelow={breakpoint}
          storageKey={storageKey ?? label}
          collapsible
          mainScroll={false}
          sideTitle={(
            <>
              {titleIcon}
              <span className="truncate">{title}</span>
            </>
          )}
          side={
            <nav aria-label={label} className="flex flex-col gap-0.5">
              {items.map((item, index) => {
                const prevGroup = index > 0 ? items[index - 1]?.group : undefined
                const showGroupLabel = Boolean(item.group) && item.group !== prevGroup
                return (
                  <React.Fragment key={item.to}>
                    {showGroupLabel ? (
                      <div
                        className={cn(
                          "px-2.5 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground/80 select-none",
                          index === 0 ? "pt-1" : "pt-3.5",
                        )}
                      >
                        {item.group}
                      </div>
                    ) : null}
                    <Entry item={item} vertical keepSearch={keepSearch} />
                  </React.Fragment>
                )
              })}
            </nav>
          }
        >
          <Page
            title={resolvedTitle}
            icon={resolvedIcon}
            primary={pagePrimary}
            actions={pageActions}
            leading={<SplitSideTrigger />}
            layout="fill"
          >
            <div data-surface="split-main" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <ScrollRegion name="main">
                <Body width={width} align={align}>{children}</Body>
              </ScrollRegion>
            </div>
          </Page>
        </Split>
      </div>
    )
  }

  return (
    <div ref={ref} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <Split sideLabel={label} sideWidth="sm" collapseBelow={breakpoint} storageKey={storageKey ?? label} side={
        <nav aria-label={label} className={cn(vertical ? "flex flex-col gap-0.5" : "-mx-1 flex gap-1 overflow-x-auto px-1 [scrollbar-width:none]")}>
          {items.map((item) => <Entry key={item.to} item={item} vertical={vertical} keepSearch={keepSearch} />)}
        </nav>
      }>
        <Body width={width} align={align}>{children}</Body>
      </Split>
    </div>
  )
}
