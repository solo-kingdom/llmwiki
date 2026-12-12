import * as React from "react"
import { Outlet, useLocation, useNavigate } from "react-router"
import { useQuery } from "@tanstack/react-query"
import {
  BookOpenIcon,
  ChevronsUpDownIcon,
  CircleHelpIcon,
  ClipboardCheckIcon,
  FolderArchiveIcon,
  HistoryIcon,
  KeyboardIcon,
  LayersIcon,
  LayoutDashboardIcon,
  ListChecksIcon,
  LogOutIcon,
  MessageSquareIcon,
  NetworkIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  ScrollTextIcon,
  SearchIcon,
  SettingsIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  UserCircleIcon,
  type LucideIcon,
  type LucideProps,
} from "lucide-react"
import { AuthGate } from "@/components/auth-gate"
import { AppShell, type NavGroup } from "@/components/blocks/app-shell"
import { RowsSkeleton } from "@/components/blocks/state-boundary"
import { ThemeMenu } from "@/components/blocks/theme-menu"
import { GlobalSearchDialog } from "@/components/global-search-dialog"
import { ShortcutsDialog } from "@/components/shortcuts-dialog"
import { Badge } from "@/components/ui/badge"
import { Kbd } from "@/components/ui/kbd"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar"
import { useAuth } from "@/context/auth-context"
import { listIngestReviews } from "@/lib/api"
import { isImeComposingEvent } from "@/lib/global-search-helpers"
import { isPendingReview } from "@/lib/reviews"
import {
  GLOBAL_SEARCH_EVENT,
  SHORTCUTS_DIALOG_EVENT,
  formatShortcutCombo,
  isMacPlatform,
  shouldOpenShortcutsDialog,
} from "@/lib/shortcuts"
import { buildSpaceSwitchUrl, isSpaceIsolatedRoute, withSpaceQuery } from "@/lib/space-route"

function tinted(Icon: LucideIcon, tone: string): LucideIcon {
  const TintedIcon = React.forwardRef<SVGSVGElement, LucideProps>(({ className, ...props }, ref) => (
    <Icon ref={ref} {...props} className={className ? `${className} ${tone}` : tone} />
  ))
  TintedIcon.displayName = `Tinted(${Icon.displayName ?? Icon.name ?? "Icon"})`
  return TintedIcon
}

function buildNav(pendingReviews: number, mirrorEnabled: boolean): NavGroup[] {
  return [
    {
      items: [
        { label: "看板", to: "/", icon: tinted(LayoutDashboardIcon, "llmwiki-tone-indigo") },
      ],
    },
    {
      label: "知识库",
      items: [
        ...(mirrorEnabled
          ? [{ label: "蓝图", to: "/mirror", icon: tinted(SparklesIcon, "llmwiki-tone-violet") }]
          : []),
        { label: "知识", to: "/wiki", icon: tinted(BookOpenIcon, "llmwiki-tone-indigo") },
        { label: "档案", to: "/archives", icon: tinted(FolderArchiveIcon, "llmwiki-tone-teal") },
        { label: "图谱", to: "/wiki/graph", icon: tinted(NetworkIcon, "llmwiki-tone-violet") },
        { label: "体检", to: "/lint", icon: tinted(ShieldCheckIcon, "llmwiki-tone-emerald") },
      ],
    },
    {
      label: "工作台",
      items: [
        { label: "对话", to: "/chat", icon: tinted(MessageSquareIcon, "llmwiki-tone-sky") },
        {
          label: "评审",
          to: "/reviews",
          icon: tinted(ClipboardCheckIcon, "llmwiki-tone-amber"),
          badge: pendingReviews > 0 ? (
            <span className="llmwiki-tone-amber font-medium" aria-label={`${pendingReviews} 项待评审`}>
              {pendingReviews}
            </span>
          ) : undefined,
        },
        { label: "任务", to: "/jobs", icon: tinted(ListChecksIcon, "llmwiki-tone-emerald") },
      ],
    },
    {
      label: "系统",
      items: [
        { label: "时间线", to: "/timeline", icon: tinted(HistoryIcon, "llmwiki-tone-amber") },
        { label: "日志", to: "/logs", icon: tinted(ScrollTextIcon, "llmwiki-tone-cyan") },
        { label: "设置", to: "/settings", icon: tinted(SettingsIcon, "llmwiki-tone-slate") },
        { label: "帮助", to: "/help", icon: tinted(CircleHelpIcon, "llmwiki-tone-rose") },
      ],
    },
  ]
}

function SpaceSwitcher({ onSwitchSpace }: { onSwitchSpace: (nextSpaceId: string) => void }) {
  const { visibleSpaces, activeSpaceId, activeSpace, activeSpaceRole, isGlobalAdmin } = useAuth()
  const { state, isMobile } = useSidebar()
  const navigate = useNavigate()
  if (visibleSpaces.length === 0) return null

  const collapsed = !isMobile && state === "collapsed"
  const mountedIds = activeSpace?.mounted_space_ids ?? []
  const activeLabel = activeSpace?.name ?? "选择空间"
  const isShared = activeSpace?.kind === "shared"
  const isReadOnly = activeSpaceRole === "r" || activeSpace?.role === "r"
  const statusParts = [
    isShared ? "共享" : null,
    isReadOnly ? "只读" : null,
    mountedIds.length > 0 ? `挂载 ${mountedIds.length}` : null,
  ].filter((part): part is string => part !== null)
  const tooltipLabel =
    mountedIds.length > 0
      ? `${activeLabel}${statusParts.length > 0 ? ` · ${statusParts.join(" · ")}` : ""}（${mountedIds.join(", ")}）`
      : statusParts.length > 0
        ? `${activeLabel} · ${statusParts.join(" · ")}`
        : activeLabel

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              aria-label="切换知识空间"
              tooltip={tooltipLabel}
              className="llmwiki-space-switcher"
            >
              <LayersIcon className="llmwiki-tone-indigo" />
              <div className="flex min-w-0 flex-1 flex-col group-data-[collapsible=icon]:hidden">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-[13px] font-medium leading-tight text-foreground">
                    {activeLabel}
                  </span>
                  {isShared ? (
                    <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[10px]">共享</Badge>
                  ) : null}
                  {isReadOnly ? (
                    <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px]">只读</Badge>
                  ) : null}
                </div>
                {mountedIds.length > 0 ? (
                  <span className="truncate text-[10.5px] leading-tight text-muted-foreground">
                    挂载 {mountedIds.length} 个空间
                  </span>
                ) : null}
              </div>
              <ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted-foreground group-data-[collapsible=icon]:hidden" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side={collapsed ? "right" : "bottom"}
            align="start"
            className="min-w-56"
          >
            <DropdownMenuLabel>知识空间（{visibleSpaces.length}）</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={activeSpaceId} onValueChange={onSwitchSpace}>
              {visibleSpaces.map((space) => (
                <DropdownMenuRadioItem key={space.id} value={space.id}>
                  <span className="llmwiki-space-option">
                    <span className="truncate">{space.name}</span>
                    {space.kind === "shared" ? <Badge variant="secondary" className="h-4 px-1 text-[10px]">共享</Badge> : null}
                    {space.role === "r" ? <Badge variant="outline" className="h-4 px-1 text-[10px]">只读</Badge> : null}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            {mountedIds.length > 0 ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="llmwiki-space-mounts-hint">
                  已挂载：{mountedIds.join(", ")}
                </DropdownMenuLabel>
              </>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate("/space/settings")}>
              <SlidersHorizontalIcon />
              当前空间设置
            </DropdownMenuItem>
            {isGlobalAdmin ? (
              <DropdownMenuItem onSelect={() => navigate("/settings/spaces")}>
                <LayersIcon />
                管理全部空间
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

function Brand({
  isMac,
  onOpenSearch,
  onSwitchSpace,
}: {
  isMac: boolean
  onOpenSearch: () => void
  onSwitchSpace: (nextSpaceId: string) => void
}) {
  const searchShortcut = formatShortcutCombo(["mod", "K"], isMac)
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2.5 px-2 py-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
        <img
          src="/icon.png"
          alt=""
          width={32}
          height={32}
          className="size-8 shrink-0 rounded-[8px] object-contain shadow-xs"
          draggable={false}
        />
        <div className="flex min-w-0 flex-col group-data-[collapsible=icon]:hidden">
          <span className="truncate text-sm font-semibold tracking-[-0.01em]">知林</span>
          <span className="truncate text-[11px] text-muted-foreground">知识库工作台</span>
        </div>
      </div>
      <SpaceSwitcher onSwitchSpace={onSwitchSpace} />
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            type="button"
            aria-label="搜索或命令"
            tooltip={`搜索或命令 (${searchShortcut})`}
            className="llmwiki-sidebar-search-trigger"
            onClick={onOpenSearch}
          >
            <SearchIcon />
            <span className="min-w-0 flex-1 truncate text-left text-muted-foreground">搜索或命令</span>
            <Kbd className="group-data-[collapsible=icon]:hidden">{searchShortcut}</Kbd>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </div>
  )
}

function SidebarToggleMenu({ isMac }: { isMac: boolean }) {
  const { state, isMobile, toggleSidebar } = useSidebar()
  const collapsed = !isMobile && state === "collapsed"
  const shortcut = formatShortcutCombo(["mod", "B"], isMac)
  const label = collapsed ? "展开侧边栏" : "收起侧边栏"
  const Icon = collapsed ? PanelLeftOpenIcon : PanelLeftCloseIcon

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          type="button"
          aria-label={`${label} (${shortcut})`}
          tooltip={`${label} (${shortcut})`}
          onClick={toggleSidebar}
        >
          <Icon />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          <Kbd className="group-data-[collapsible=icon]:hidden">{shortcut}</Kbd>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

function UserMenu({ onOpenShortcuts }: { onOpenShortcuts: () => void }) {
  const { me, user, authRequired, isGlobalAdmin, visibleSpaces, logout } = useAuth()
  const navigate = useNavigate()
  const displayName = user
    ? (user.display_name || user.username)
    : isGlobalAdmin
      ? "管理员"
      : "受限会话"
  const identityLabel = user
    ? `${displayName} · ${user.role === "admin" ? "管理员" : "成员"}`
    : isGlobalAdmin
      ? "管理员 · 全空间"
      : `受限会话 · ${visibleSpaces.map((s) => s.id).join(" + ") || "无空间"}`
  const canLogout = authRequired || me?.auth_kind === "web_cookie"

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton aria-label="当前用户" tooltip={identityLabel}>
              <UserCircleIcon />
              <span>{displayName}</span>
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start">
            <DropdownMenuLabel>{identityLabel}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {user ? (
              <DropdownMenuItem onSelect={() => navigate("/settings/account")}>
                <UserCircleIcon />
                个人账号
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={onOpenShortcuts}>
              <KeyboardIcon />
              快捷键速查 (?)
            </DropdownMenuItem>
            {canLogout ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => void logout()}>
                  <LogOutIcon />
                  退出登录
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

function SidebarSessionFooter({
  isMac,
  onOpenShortcuts,
}: {
  isMac: boolean
  onOpenShortcuts: () => void
}) {
  return (
    <div className="llmwiki-sidebar-footer-menus">
      <ThemeMenu />
      <SidebarToggleMenu isMac={isMac} />
      <UserMenu onOpenShortcuts={onOpenShortcuts} />
    </div>
  )
}

export function Root() {
  const { isLoading, authRequired, authenticated, visibleSpaces, activeSpaceId, activeSpace, switchSpace } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const isMac = React.useMemo(() => isMacPlatform(), [])
  const [globalSearchOpen, setGlobalSearchOpen] = React.useState(false)
  const [shortcutsOpen, setShortcutsOpen] = React.useState(false)

  const urlSpaceId = React.useMemo(
    () => new URLSearchParams(location.search).get("space")?.trim() ?? "",
    [location.search],
  )
  const urlSpaceValid = Boolean(urlSpaceId && visibleSpaces.some((space) => space.id === urlSpaceId))
  const pendingUrlSpaceSync =
    !isLoading &&
    authenticated &&
    urlSpaceValid &&
    urlSpaceId !== activeSpaceId

  // Sync URL `?space=<id>` into active space context (supports shared deep links & browser Back/Forward).
  React.useEffect(() => {
    if (!pendingUrlSpaceSync) return
    switchSpace(urlSpaceId)
  }, [pendingUrlSpaceSync, urlSpaceId, switchSpace])

  // Stamp `?space=<activeSpaceId>` onto space-scoped routes when missing or invalid so browser history restores spaces cleanly.
  React.useEffect(() => {
    if (isLoading || !authenticated || !activeSpaceId) return
    if (urlSpaceValid) return
    if (!isSpaceIsolatedRoute(location.pathname)) return
    const nextUrl = withSpaceQuery(`${location.pathname}${location.search}${location.hash}`, activeSpaceId)
    const currentUrl = `${location.pathname}${location.search}${location.hash}`
    if (nextUrl !== currentUrl) {
      void navigate(nextUrl, { replace: true })
    }
  }, [isLoading, authenticated, activeSpaceId, urlSpaceValid, location.pathname, location.search, location.hash, navigate])

  // Global Cmd/Ctrl+K search shortcut, `?` shortcuts dialog, and cross-page custom triggers.
  React.useEffect(() => {
    if (isLoading || (authRequired && !authenticated)) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposingEvent(event)) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault()
        setShortcutsOpen(false)
        setGlobalSearchOpen((prev) => !prev)
        return
      }
      if (shouldOpenShortcutsDialog(event)) {
        event.preventDefault()
        setGlobalSearchOpen(false)
        setShortcutsOpen((prev) => !prev)
      }
    }
    const onOpenSearchEvent = () => {
      setShortcutsOpen(false)
      setGlobalSearchOpen(true)
    }
    const onOpenShortcutsEvent = () => {
      setGlobalSearchOpen(false)
      setShortcutsOpen(true)
    }
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener(GLOBAL_SEARCH_EVENT, onOpenSearchEvent)
    window.addEventListener(SHORTCUTS_DIALOG_EVENT, onOpenShortcutsEvent)
    return () => {
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener(GLOBAL_SEARCH_EVENT, onOpenSearchEvent)
      window.removeEventListener(SHORTCUTS_DIALOG_EVENT, onOpenShortcutsEvent)
    }
  }, [isLoading, authRequired, authenticated])

  const handleSwitchSpace = React.useCallback(
    (nextSpaceId: string) => {
      if (!nextSpaceId || nextSpaceId === activeSpaceId) return
      const targetSpace = visibleSpaces.find((space) => space.id === nextSpaceId)
      const nextTarget = buildSpaceSwitchUrl(location.pathname, location.search, nextSpaceId, targetSpace)
      switchSpace(nextSpaceId)
      if (nextTarget !== null) {
        void navigate(nextTarget, { replace: true })
      }
    },
    [activeSpaceId, visibleSpaces, location.pathname, location.search, switchSpace, navigate],
  )

  const reviewsQuery = useQuery({
    queryKey: ["ingest-reviews", activeSpaceId],
    queryFn: listIngestReviews,
    enabled: !isLoading && (!authRequired || authenticated) && Boolean(activeSpaceId) && !pendingUrlSpaceSync,
    staleTime: 30_000,
  })
  const pendingReviews = React.useMemo(
    () => (reviewsQuery.data ?? []).filter(isPendingReview).length,
    [reviewsQuery.data],
  )
  const mirrorEnabled = Boolean(activeSpace?.mirror_enabled)
  const nav = React.useMemo(
    () => buildNav(pendingReviews, mirrorEnabled),
    [pendingReviews, mirrorEnabled],
  )
  const outletKey = isSpaceIsolatedRoute(location.pathname) ? `space:${activeSpaceId}` : "global"
  if (isLoading) return <RowsSkeleton rows={6} />
  if (authRequired && !authenticated) return <AuthGate />
  return (
    <AppShell
      brand={
        <Brand
          isMac={isMac}
          onOpenSearch={() => setGlobalSearchOpen(true)}
          onSwitchSpace={handleSwitchSpace}
        />
      }
      nav={nav}
      footer={
        <SidebarSessionFooter
          isMac={isMac}
          onOpenShortcuts={() => setShortcutsOpen(true)}
        />
      }
    >
      {pendingUrlSpaceSync ? <RowsSkeleton rows={6} /> : <Outlet key={outletKey} />}
      <GlobalSearchDialog
        open={globalSearchOpen}
        onOpenChange={setGlobalSearchOpen}
        onSwitchSpace={handleSwitchSpace}
      />
      <ShortcutsDialog
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
      />
    </AppShell>
  )
}
