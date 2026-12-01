import * as React from "react"
import { Outlet } from "react-router"
import {
  BookOpenIcon,
  CircleHelpIcon,
  FolderArchiveIcon,
  HistoryIcon,
  LayersIcon,
  LayoutDashboardIcon,
  ListChecksIcon,
  LogOutIcon,
  MessageSquareIcon,
  NetworkIcon,
  ScrollTextIcon,
  SettingsIcon,
  type LucideIcon,
  type LucideProps,
} from "lucide-react"
import { AuthGate } from "@/components/auth-gate"
import { AppShell, type NavGroup } from "@/components/blocks/app-shell"
import { RowsSkeleton } from "@/components/blocks/state-boundary"
import { ThemeMenu } from "@/components/blocks/theme-menu"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar"
import { useAuth } from "@/context/auth-context"

function tinted(Icon: LucideIcon, tone: string): LucideIcon {
  const TintedIcon = React.forwardRef<SVGSVGElement, LucideProps>(({ className, ...props }, ref) => (
    <Icon ref={ref} {...props} className={className ? `${className} ${tone}` : tone} />
  ))
  TintedIcon.displayName = `Tinted(${Icon.displayName ?? Icon.name ?? "Icon"})`
  return TintedIcon
}

const nav: NavGroup[] = [
  {
    items: [
      { label: "看板", to: "/", icon: tinted(LayoutDashboardIcon, "llmwiki-tone-indigo") },
    ],
  },
  {
    label: "知识库",
    items: [
      { label: "Wiki", to: "/wiki", icon: tinted(BookOpenIcon, "llmwiki-tone-indigo") },
      { label: "档案", to: "/archives", icon: tinted(FolderArchiveIcon, "llmwiki-tone-teal") },
      { label: "图谱", to: "/wiki/graph", icon: tinted(NetworkIcon, "llmwiki-tone-violet") },
    ],
  },
  {
    label: "工作台",
    items: [
      { label: "对话", to: "/chat", icon: tinted(MessageSquareIcon, "llmwiki-tone-sky") },
      { label: "任务", to: "/jobs", icon: tinted(ListChecksIcon, "llmwiki-tone-emerald") },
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

function Brand() {
  // Brand is an identity asset, not a layout surface: the logo needs its own radius and the
  // collapsible-icon state needs raw group-data classes, so the layout-class rule is waived here.
  /* eslint-disable ui-template/no-layout-classes */
  return (
    <div className="flex min-w-0 items-center gap-2 px-2 py-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
      <img src="/icon.png" alt="" width={36} height={36} className="size-9 shrink-0 rounded-[9px] object-contain group-data-[collapsible=icon]:size-8" draggable={false} />
      <div className="flex min-w-0 flex-col group-data-[collapsible=icon]:hidden">
        <span className="truncate text-sm font-semibold">知林</span>
        <span className="truncate text-xs text-muted-foreground">知识库工作台</span>
      </div>
    </div>
  )
  /* eslint-enable ui-template/no-layout-classes */
}

function SpaceMenu() {
  const { visibleSpaces, activeSpaceId, activeSpace, switchSpace } = useAuth()
  if (visibleSpaces.length === 0) return null

  const mountedIds = activeSpace?.mounted_space_ids ?? []
  const activeLabel = activeSpace?.name ?? "选择空间"
  const tooltipLabel = mountedIds.length > 0 ? `${activeLabel}（挂载: ${mountedIds.join(", ")}）` : activeLabel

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
            <DropdownMenuRadioGroup value={activeSpaceId} onValueChange={switchSpace}>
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
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

function SidebarSessionFooter() {
  const { me, user, authRequired, isGlobalAdmin, visibleSpaces, logout } = useAuth()
  const identityLabel = user
    ? `${user.display_name || user.username} · ${user.role === "admin" ? "管理员" : "成员"}`
    : isGlobalAdmin
      ? "管理员 · 全空间"
      : `受限会话 · ${visibleSpaces.map((s) => s.id).join(" + ") || "无空间"}`
  const canLogout = authRequired || me?.auth_kind === "web_cookie"

  return (
    <>
      <div className="llmwiki-session-footer">
        <Badge variant={isGlobalAdmin ? "secondary" : "outline"} title={identityLabel}>
          {identityLabel}
        </Badge>
        {canLogout ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="退出登录"
            title="退出登录"
            onClick={() => void logout()}
          >
            <LogOutIcon />
          </Button>
        ) : null}
      </div>
      <div className="llmwiki-sidebar-footer-menus">
        <SpaceMenu />
        <ThemeMenu />
      </div>
    </>
  )
}

export function Root() {
  const { isLoading, authRequired, authenticated } = useAuth()
  if (isLoading) return <RowsSkeleton rows={6} />
  if (authRequired && !authenticated) return <AuthGate />
  return (
    <AppShell brand={<Brand />} nav={nav} footer={<SidebarSessionFooter />}>
      <Outlet />
    </AppShell>
  )
}
