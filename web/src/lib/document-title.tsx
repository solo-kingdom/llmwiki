import * as React from "react"
import { isSpaceIsolatedRoute } from "@/lib/space-route"

export const SITE_TITLE = "知林"
export const TITLE_SEPARATOR = " · "

export type DocumentTitleInput = string | readonly (string | null | undefined)[] | null | undefined

const MIRROR_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  canvas: "画布",
  architecture: "架构",
  flows: "流程",
  entities: "实体",
  enums: "枚举",
  configs: "配置",
  data: "数据",
  interfaces: "接口",
}

function normalizeSegment(raw: string | null | undefined): string {
  if (!raw) return ""
  return raw.replace(/\s+/g, " ").trim()
}

export function normalizeTitleParts(input: DocumentTitleInput): string[] {
  const rawList = typeof input === "string" ? [input] : (input ?? [])
  const result: string[] = []
  for (const item of rawList) {
    const clean = normalizeSegment(item)
    if (!clean) continue
    if (result[result.length - 1] === clean) continue
    result.push(clean)
  }
  return result
}

export function formatDocumentTitle(
  input: DocumentTitleInput,
  options?: {
    spaceName?: string | null | undefined
    siteTitle?: string | undefined
  },
): string {
  const siteTitle = normalizeSegment(options?.siteTitle ?? SITE_TITLE) || SITE_TITLE
  const parts = normalizeTitleParts(input).filter((part) => part !== siteTitle)
  const spaceName = normalizeSegment(options?.spaceName)
  if (spaceName && spaceName !== siteTitle && !parts.includes(spaceName)) {
    parts.push(spaceName)
  }
  if (parts.length === 0) return siteTitle
  return [...parts, siteTitle].join(TITLE_SEPARATOR)
}

function normalizePathname(pathname: string): string {
  if (!pathname) return "/"
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname
  return trimmed || "/"
}

export function isSpaceScopedTitleRoute(pathname: string): boolean {
  const normalized = normalizePathname(pathname)
  return isSpaceIsolatedRoute(normalized) || normalized === "/space/settings"
}

export function resolveRouteFallbackTitle(pathname: string): string[] {
  const normalized = normalizePathname(pathname)
  if (normalized === "/") return ["看板"]
  if (normalized === "/wiki") return ["知识总览"]
  if (normalized === "/wiki/graph") return ["知识图谱"]
  if (normalized.startsWith("/wiki/")) return ["知识"]
  if (normalized === "/mirror") return ["蓝图总览"]
  if (normalized.startsWith("/mirror/item/")) return ["蓝图"]
  if (normalized.startsWith("/mirror/")) {
    const category = normalized.slice("/mirror/".length).split("/")[0] ?? ""
    const label = MIRROR_CATEGORY_LABELS[category]
    return label ? [label, "蓝图"] : ["蓝图"]
  }
  if (normalized === "/archives" || normalized.startsWith("/archives/")) return ["档案"]
  if (normalized === "/chat" || normalized.startsWith("/chat/")) return ["对话"]
  if (normalized === "/jobs") return ["摄入任务"]
  if (normalized === "/lint") return ["知识体检"]
  if (normalized === "/timeline" || normalized === "/reviews" || normalized.startsWith("/reviews/")) return ["时间线"]
  if (normalized === "/logs") return ["活动日志"]
  if (normalized === "/space/settings") return ["空间设置"]
  if (normalized === "/settings" || normalized.startsWith("/settings/")) return ["设置"]
  if (normalized === "/help" || normalized.startsWith("/help/")) return ["帮助"]
  return ["页面不存在"]
}

type TitleOverrideEntry = {
  id: string
  parts: string[]
  includeSpace: boolean
}

type DocumentTitleContextValue = {
  upsertOverride: (entry: TitleOverrideEntry) => void
  removeOverride: (id: string) => void
}

const DocumentTitleContext = React.createContext<DocumentTitleContextValue | null>(null)

function sameParts(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function DocumentTitleProvider({
  fallback,
  spaceName,
  children,
}: {
  fallback: DocumentTitleInput
  spaceName?: string | null | undefined
  children: React.ReactNode
}) {
  const [overrides, setOverrides] = React.useState<TitleOverrideEntry[]>([])

  const upsertOverride = React.useCallback((entry: TitleOverrideEntry) => {
    setOverrides((prev) => {
      const idx = prev.findIndex((item) => item.id === entry.id)
      if (idx >= 0) {
        const current = prev[idx]!
        if (current.includeSpace === entry.includeSpace && sameParts(current.parts, entry.parts)) {
          return prev
        }
        const next = prev.slice()
        next[idx] = entry
        return next
      }
      return [...prev, entry]
    })
  }, [])

  const removeOverride = React.useCallback((id: string) => {
    setOverrides((prev) => {
      if (!prev.some((item) => item.id === id)) return prev
      return prev.filter((item) => item.id !== id)
    })
  }, [])

  const ctxValue = React.useMemo(
    () => ({ upsertOverride, removeOverride }),
    [upsertOverride, removeOverride],
  )

  const activeOverride = overrides.length > 0 ? overrides[overrides.length - 1] : null
  const formatted = React.useMemo(() => {
    const parts = activeOverride ? activeOverride.parts : fallback
    const effectiveSpace = activeOverride
      ? (activeOverride.includeSpace ? spaceName : null)
      : spaceName
    return formatDocumentTitle(parts, { spaceName: effectiveSpace })
  }, [activeOverride, fallback, spaceName])

  React.useEffect(() => {
    if (typeof document === "undefined") return
    document.title = formatted
  }, [formatted])

  return (
    <DocumentTitleContext.Provider value={ctxValue}>
      {children}
    </DocumentTitleContext.Provider>
  )
}

export function useDocumentTitle(
  input: DocumentTitleInput,
  options?: { includeSpace?: boolean | undefined },
): void {
  const ctx = React.useContext(DocumentTitleContext)
  const entryId = React.useId()
  const includeSpace = options?.includeSpace ?? true
  const partsKey = normalizeTitleParts(input).join("\0")

  React.useEffect(() => {
    const parts = partsKey ? partsKey.split("\0") : []
    if (ctx) {
      if (parts.length > 0) {
        ctx.upsertOverride({ id: entryId, parts, includeSpace })
      } else {
        ctx.removeOverride(entryId)
      }
      return
    }
    if (typeof document === "undefined" || parts.length === 0) return
    const nextTitle = formatDocumentTitle(parts)
    document.title = nextTitle
    return () => {
      if (document.title === nextTitle) {
        document.title = SITE_TITLE
      }
    }
  }, [ctx, entryId, includeSpace, partsKey])

  React.useEffect(() => {
    if (!ctx) return
    return () => {
      ctx.removeOverride(entryId)
    }
  }, [ctx, entryId])
}
