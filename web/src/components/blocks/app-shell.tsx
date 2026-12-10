/**
 * AppShell — sidebar + inset canvas, exactly one viewport high (h-dvh, overflow hidden): the document, body and
 * canvas never scroll, so the canvas border, margin and radius are always visible. Scrolling happens only in the
 * ScrollRegions that surfaces declare inside the canvas (see blocks/surfaces). The inset is the `frame` surface.
 * Collapses to icons on desktop, to a sheet on mobile (shadcn Sidebar behavior).
 */
import * as React from "react"
import type { LucideIcon } from "lucide-react"
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader,
  SidebarInset, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarProvider, useSidebar,
} from "@/components/ui/sidebar"
import { AppLink, pickActive, useAppPathname } from "@/components/blocks/router"

export type NavItem = { label: string; to: string; icon: LucideIcon; badge?: React.ReactNode | undefined }
export type NavGroup = { label?: string | undefined; items: NavItem[] }

type SecondaryMenuEntry = { id: symbol; toggle: () => void }
type SecondaryMenuRegistry = {
  register: (id: symbol, toggle: () => void) => () => void
  toggle: () => boolean
}

const SecondaryMenuContext = React.createContext<SecondaryMenuRegistry | null>(null)

/**
 * Register the active route's collapsible secondary menu (e.g. Split / ListDetailLayout) so clicking
 * the already-active primary nav item toggles its visibility instead of re-navigating.
 */
export function useRegisterSecondaryMenu(enabled: boolean, toggle: () => void): void {
  const registry = React.useContext(SecondaryMenuContext)
  const toggleRef = React.useRef(toggle)

  React.useEffect(() => {
    toggleRef.current = toggle
  }, [toggle])

  React.useEffect(() => {
    if (!registry || !enabled) return
    const id = Symbol("secondary-menu")
    return registry.register(id, () => toggleRef.current())
  }, [registry, enabled])
}

function isPlainLeftClick(event: React.MouseEvent<HTMLAnchorElement>): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  )
}

function NavEntry({ item, active }: { item: NavItem; active: boolean }) {
  const Icon = item.icon
  const secondaryMenu = React.useContext(SecondaryMenuContext)
  const { isMobile, openMobile, setOpenMobile } = useSidebar()

  const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!active || !isPlainLeftClick(event)) return
    if (secondaryMenu?.toggle()) {
      event.preventDefault()
      if (isMobile && openMobile) setOpenMobile(false)
    }
  }

  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={item.label}>
        <AppLink to={item.to} aria-current={active ? "page" : undefined} onClick={handleClick}>
          <Icon /><span>{item.label}</span>
        </AppLink>
      </SidebarMenuButton>
      {item.badge !== undefined ? <SidebarMenuBadge>{item.badge}</SidebarMenuBadge> : null}
    </SidebarMenuItem>
  )
}

export function AppShell({ brand, nav, footer, children }: {
  /** Product mark + name, shown in the sidebar header. Keep it one line. */
  brand: React.ReactNode
  nav: NavGroup[]
  /** Account / settings / theme toggle. */
  footer?: React.ReactNode | undefined
  children: React.ReactNode
}) {
  // One best match across all groups: a parent item ("/wiki") and a child ("/wiki/graph") both prefix-match
  // the pathname, and only the most specific one may render as active.
  const activeTo = pickActive(useAppPathname(), nav.flatMap((group) => group.items.map((item) => item.to)))
  const secondaryMenuEntriesRef = React.useRef<SecondaryMenuEntry[]>([])
  const secondaryMenu = React.useMemo<SecondaryMenuRegistry>(() => ({
    register(id, toggle) {
      const entries = secondaryMenuEntriesRef.current
      const existing = entries.findIndex((entry) => entry.id === id)
      if (existing >= 0) entries[existing] = { id, toggle }
      else entries.push({ id, toggle })
      return () => {
        const current = secondaryMenuEntriesRef.current
        const index = current.findIndex((entry) => entry.id === id)
        if (index >= 0) current.splice(index, 1)
      }
    },
    toggle() {
      const entries = secondaryMenuEntriesRef.current
      const top = entries[entries.length - 1]
      if (!top) return false
      top.toggle()
      return true
    },
  }), [])

  return (
    <SecondaryMenuContext.Provider value={secondaryMenu}>
      <SidebarProvider className="h-dvh overflow-hidden bg-app-shell">
        <Sidebar variant="inset" collapsible="icon">
          <SidebarHeader>{brand}</SidebarHeader>
          <SidebarContent>
            {nav.map((group, index) => (
              <SidebarGroup key={group.label ?? index}>
                {group.label !== undefined ? <SidebarGroupLabel>{group.label}</SidebarGroupLabel> : null}
                <SidebarGroupContent>
                  <SidebarMenu>{group.items.map((item) => <NavEntry key={item.to} item={item} active={item.to === activeTo} />)}</SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            ))}
          </SidebarContent>
          {footer !== undefined ? <SidebarFooter>{footer}</SidebarFooter> : null}
        </Sidebar>
        <SidebarInset data-surface="frame" className="min-h-0 min-w-0 overflow-hidden md:border">{children}</SidebarInset>
      </SidebarProvider>
    </SecondaryMenuContext.Provider>
  )
}

/** Brand block for the sidebar header: product name and an optional secondary line. */
export function ShellBrand({ title, subtitle }: { title: string; subtitle?: string | undefined }) {
  return (
    <div className="flex min-w-0 flex-col px-2 py-1 group-data-[collapsible=icon]:hidden">
      <span className="truncate text-sm font-semibold">{title}</span>
      {subtitle !== undefined ? <span className="truncate text-xs text-muted-foreground">{subtitle}</span> : null}
    </div>
  )
}

/** Small status line for the sidebar footer (hidden when collapsed to icons). */
export function ShellNote({ children }: { children: React.ReactNode }) {
  return <div className="flex min-w-0 items-center gap-2 px-2 py-1 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">{children}</div>
}

