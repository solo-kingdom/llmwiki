import type { SpaceSummary } from "@/types"

function normalizePathname(pathname: string): string {
  if (!pathname) return "/"
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname
  return trimmed || "/"
}

function stripSearchParam(pathname: string, search: string, key: string): string {
  const params = new URLSearchParams(search)
  params.delete(key)
  const qs = params.toString()
  return qs ? `${pathname}?${qs}` : pathname
}

/**
 * When the user switches active space from the global switcher, routes that point at a
 * space-scoped resource ID or folder path become invalid (404) in the new space.
 * Returns the fallback route to navigate to, or `null` when the current URL can stay as-is.
 */
export function resolveSpaceSwitchTarget(
  pathname: string,
  search = "",
  targetSpace?: Pick<SpaceSummary, "mirror_enabled">,
): string | null {
  const normalized = normalizePathname(pathname)

  if (normalized === "/mirror/item" || normalized.startsWith("/mirror/item/")) {
    return "/mirror"
  }
  if (normalized.startsWith("/mirror/")) {
    return targetSpace !== undefined && !targetSpace.mirror_enabled ? "/mirror" : null
  }

  if (normalized === "/wiki/graph") {
    return null
  }
  if (normalized.startsWith("/wiki/")) {
    return "/wiki"
  }

  if (normalized.startsWith("/archives/")) {
    return "/archives"
  }

  if (normalized.startsWith("/chat/")) {
    return "/chat"
  }

  if (normalized === "/reviews" || normalized.startsWith("/reviews/")) {
    const params = new URLSearchParams(search)
    if (normalized !== "/reviews" || params.has("review")) {
      return stripSearchParam("/reviews", search, "review")
    }
    return null
  }

  if (normalized === "/timeline") {
    const params = new URLSearchParams(search)
    if (params.has("review")) {
      return stripSearchParam("/timeline", search, "review")
    }
    return null
  }

  if (normalized === "/space/settings") {
    const params = new URLSearchParams(search)
    if (params.has("space")) {
      return stripSearchParam("/space/settings", search, "space")
    }
    return null
  }

  return null
}

const SPACE_ISOLATED_PREFIXES = [
  "/mirror",
  "/wiki",
  "/archives",
  "/chat",
  "/jobs",
  "/reviews",
  "/timeline",
  "/logs",
] as const

/**
 * Routes whose internal page state (open detail sheets, dialogs, selections, drafts)
 * belongs strictly to the active space and should remount cleanly when activeSpaceId changes.
 */
export function isSpaceIsolatedRoute(pathname: string): boolean {
  const normalized = normalizePathname(pathname)
  return SPACE_ISOLATED_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  )
}
