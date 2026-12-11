import * as React from "react"
import { Outlet, useLocation, useNavigate } from "react-router"
import { useQuery } from "@tanstack/react-query"
import {
  BookOpenIcon,
  CircleHelpIcon,
  ClipboardCheckIcon,
  FolderArchiveIcon,
  HistoryIcon,
  LayersIcon,
  LayoutDashboardIcon,
  ListChecksIcon,
  LogOutIcon,
  MessageSquareIcon,
  NetworkIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  ScrollTextIcon,
  SettingsIcon,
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
import { Badge } from "@/components/ui/badge"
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
import { isPendingReview } from "@/lib/reviews"
import { isSpaceIsolatedRoute, resolveSpaceSwitchTarget } from "@/lib/space-route"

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
        { label: "空间设置", to: "/space/settings", icon: tinted(SlidersHorizontalIcon, "llmwiki-tone-emerald") },
      ],
    },
    {
      label: "工作台",
      items: [
        { label: "对话", to: "/chat", icon: tinted(MessageSquareIcon, "llmwiki-tone-sky") },
        { label: "任务", to: "/jobs", icon: tinted(ListChecksIcon, "llmwiki-tone-emerald") },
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
        { label: "时间线", to: "/timeline", icon: tinted(HistoryIcon, "llmwiki-tone-amber") },
        { label: "日志", to: "/logs", icon: tinted(ScrollTextIcon, "llmwiki-tone-cyan") },
      ],
    },
    {
      label: "系统",
      items: [
        { label: "设置", to: "/settings", icon: tinted(SettingsIcon, "llmwiki-tone-slate") },
        { label: "帮助", to: "/help", icon: tinted(CircleHelpIcon, "llmwiki-tone-rose") },
      ],
    },
  ]
}

function Brand() {
  return (
    <div className="flex min-w-0 items-center gap-2.5 px-2 py-1.5 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
      <img src="/icon.png" alt="" width={34} height={34} className="size-8.5 shrink-0 rounded-[9px] object-contain shadow-xs group-data-[collapsible=icon]:size-8" draggable={false} />
      <div className="flex min-w-0 flex-col group-data-[collapsible=icon]:hidden">
        <span className="truncate text-sm font-semibold tracking-[-0.01em]">知林</span>
        <span className="truncate text-[11.5px] text-muted-foreground">知识库工作台</span>
      </div>
    </div>
  )
}

function SpaceMenu() {
  const { visibleSpaces, activeSpaceId, activeSpace, switchSpace } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  if (visibleSpaces.length === 0) return null

  const mountedIds = activeSpace?.mounted_space_ids ?? []
  const activeLabel = activeSpace?.name ?? "选择空间"
  const tooltipLabel = mountedIds.length > 0 ? `${activeLabel}（挂载: ${mountedIds.join(", ")}）` : activeLabel

  const handleSwitchSpace = (nextSpaceId: string) => {
    if (!nextSpaceId || nextSpaceId === activeSpaceId) return
    const targetSpace = visibleSpaces.find((space) => space.id === nextSpaceId)
    const nextTarget = resolveSpaceSwitchTarget(location.pathname, location.search, targetSpace)
    switchSpace(nextSpaceId)
    if (nextTarget !== null) {
      void navigate(nextTarget, { replace: true })
    }
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton aria-label="切换知识空间" tooltip={tooltipLabel}>
              <LayersIcon />
              <span>{activeLabel}</span>
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start">
            <DropdownMenuRadioGroup value={activeSpaceId} onValueChange={handleSwitchSpace}>
              {visibleSpaces.map((space) => (
                <DropdownMenuRadioItem key={space.id} value={space.id}>
                  <span className="llmwiki-space-option">
                    <span>{space.name}</span>
                    {space.kind === "shared" ? <Badge variant="secondary">共享</Badge> : null}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            {mountedIds.length > 0 ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="llmwiki-space-mounts-hint">
                  挂载: {mountedIds.join(", ")}
                </DropdownMenuLabel>
              </>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate("/space/settings")}>
              <SlidersHorizontalIcon />
              当前空间设置
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

function SidebarToggleMenu() {
  const { state, isMobile, toggleSidebar } = useSidebar()
  const collapsed = !isMobile && state === "collapsed"
  const label = collapsed ? "展开侧边栏" : "收起侧边栏"
  const Icon = collapsed ? PanelLeftOpenIcon : PanelLeftCloseIcon

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          type="button"
          aria-label={label}
          tooltip={label}
          onClick={toggleSidebar}
        >
          <Icon />
          <span>{label}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

function UserMenu() {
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
            {user ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => navigate("/settings/account")}>
                  <UserCircleIcon />
                  个人账号
                </DropdownMenuItem>
              </>
            ) : null}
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

function SidebarSessionFooter() {
  return (
    <div className="llmwiki-sidebar-footer-menus">
      <SpaceMenu />
      <ThemeMenu />
      <SidebarToggleMenu />
      <UserMenu />
    </div>
  )
}

export function Root() {
  const { isLoading, authRequired, authenticated, activeSpaceId, activeSpace } = useAuth()
  const location = useLocation()
  const reviewsQuery = useQuery({
    queryKey: ["ingest-reviews", activeSpaceId],
    queryFn: listIngestReviews,
    enabled: !isLoading && (!authRequired || authenticated) && Boolean(activeSpaceId),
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
    <AppShell brand={<Brand />} nav={nav} footer={<SidebarSessionFooter />}>
      <Outlet key={outletKey} />
    </AppShell>
  )
}
