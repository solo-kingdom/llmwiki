import {
  BarChart3Icon,
  CpuIcon,
  DatabaseIcon,
  HardDriveIcon,
  KeyRoundIcon,
  LayersIcon,
  PlugIcon,
  ScrollTextIcon,
  SettingsIcon,
  UserCircleIcon,
  UsersIcon,
} from "lucide-react"
import { Navigate, Outlet, useLocation } from "react-router"
import { pickActive } from "@/components/blocks/router"
import { SectionLayout, type SectionNavItem } from "@/components/blocks/section-nav"
import { ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { useApp } from "@/context/app-context"
import { useAuth } from "@/context/auth-context"
import { useDocumentTitle } from "@/lib/document-title"

/** One route per section; `/settings` redirects to the first (see main.tsx). */
export const SETTINGS_SECTIONS: SectionNavItem[] = [
  { group: "系统配置", label: "模型与 Harness", to: "/settings/models", icon: <CpuIcon className="llmwiki-tone-indigo" /> },
  { group: "系统配置", label: "摄入与检索", to: "/settings/ingest", icon: <DatabaseIcon className="llmwiki-tone-cyan" /> },
  { group: "系统配置", label: "全局通用规则", to: "/settings/rules", icon: <ScrollTextIcon className="llmwiki-tone-emerald" /> },
  { group: "系统配置", label: "存储", to: "/settings/storage", icon: <HardDriveIcon className="llmwiki-tone-teal" /> },
  { group: "系统配置", label: "外部集成", to: "/settings/integrations", icon: <PlugIcon className="llmwiki-tone-violet" /> },
  { group: "全局管理", label: "空间管理", to: "/settings/spaces", icon: <LayersIcon className="llmwiki-tone-teal" /> },
  { group: "全局管理", label: "用户管理", to: "/settings/users", icon: <UsersIcon className="llmwiki-tone-indigo" /> },
  { group: "全局管理", label: "访问控制", to: "/settings/access", icon: <KeyRoundIcon className="llmwiki-tone-amber" /> },
  { group: "全局管理", label: "接口统计", to: "/settings/api-stats", icon: <BarChart3Icon className="llmwiki-tone-indigo" /> },
  { group: "个人", label: "个人账号", to: "/settings/account", icon: <UserCircleIcon className="llmwiki-tone-sky" /> },
]

export function SettingsLayout() {
  const { settings, isLoading, error, refresh } = useApp()
  const { isGlobalAdmin, user } = useAuth()
  const location = useLocation()

  const visibleSections = isGlobalAdmin
    ? SETTINGS_SECTIONS.filter((item) => Boolean(user) || item.to !== "/settings/account")
    : SETTINGS_SECTIONS.filter((item) => item.to === "/settings/account")

  const activeSectionTo = pickActive(
    location.pathname,
    visibleSections.map((item) => item.to),
  )
  const activeSection = visibleSections.find((item) => item.to === activeSectionTo)
  useDocumentTitle(activeSection ? [activeSection.label, "设置"] : ["设置"])

  if (!isGlobalAdmin) {
    if (location.pathname === "/settings/rules") {
      return <Navigate to={`/space/settings?tab=rules${location.search ? `&${location.search.slice(1)}` : ""}`} replace />
    }
    if (user) {
      if (location.pathname !== "/settings/account") {
        return <Navigate to="/settings/account" replace />
      }
    } else {
      return <Navigate to="/space/settings" replace />
    }
  }

  if (isLoading) return <RowsSkeleton rows={10} />
  if (error) return <ErrorState error={error} onRetry={() => void refresh()} />
  if (settings === undefined) return <RowsSkeleton rows={10} />
  return (
    <SectionLayout
      title="设置"
      titleIcon={<SettingsIcon className="llmwiki-tone-slate" aria-hidden="true" />}
      items={visibleSections}
      label="设置分区"
      width="form"
      align="center"
    >
      <Outlet />
    </SectionLayout>
  )
}
