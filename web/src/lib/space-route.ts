import type { SpaceSummary } from "@/types"

function normalizePathname(pathname: string): string {
  if (!pathname) return "/"
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname
  return trimmed || "/"
}

function stripSearchParams(pathname: string, search: string, keys: readonly string[]): string {
  const params = new URLSearchParams(search)
  for (const key of keys) params.delete(key)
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
      return stripSearchParams("/reviews", search, ["review"])
    }
    return null
  }

  if (normalized === "/jobs") {
    const params = new URLSearchParams(search)
    if (params.has("job")) {
      return stripSearchParams("/jobs", search, ["job"])
    }
    return null
  }

  if (normalized === "/timeline") {
    const params = new URLSearchParams(search)
    if (params.has("review") || params.has("change")) {
      return stripSearchParams("/timeline", search, ["review", "change"])
    }
    return null
  }

  if (normalized === "/space/settings") {
    const params = new URLSearchParams(search)
    if (params.has("space")) {
      return stripSearchParams("/space/settings", search, ["space"])
    }
    return null
  }

  return null
}

const SPACE_ISOLATED_PREFIXES = [
  "/mirror",
  "/wiki",
  "/archives",
  "/lint",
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

/** Attach or update `?space=<spaceId>` on an internal URL while preserving other query params and hash. */
export function withSpaceQuery(to: string, spaceId: string | undefined): string {
  const cleanSpace = (spaceId ?? "").trim()
  if (!cleanSpace) return to
  const hashIdx = to.indexOf("#")
  const hash = hashIdx >= 0 ? to.slice(hashIdx) : ""
  const withoutHash = hashIdx >= 0 ? to.slice(0, hashIdx) : to
  const qIdx = withoutHash.indexOf("?")
  const pathname = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash
  const params = new URLSearchParams(qIdx >= 0 ? withoutHash.slice(qIdx + 1) : "")
  params.set("space", cleanSpace)
  const qs = params.toString()
  return `${pathname}${qs ? `?${qs}` : ""}${hash}`
}

/** Compute the destination URL when switching space, keeping `?space=` synchronized on space-scoped routes. */
export function buildSpaceSwitchUrl(
  pathname: string,
  search: string,
  targetSpaceId: string,
  targetSpace?: Pick<SpaceSummary, "mirror_enabled">,
): string | null {
  const fallback = resolveSpaceSwitchTarget(pathname, search, targetSpace)
  const base = fallback ?? (search ? `${pathname}${search}` : pathname)
  const basePath = base.split("?")[0] ?? pathname
  const hasExistingSpaceParam = new URLSearchParams(search).has("space")
  if (isSpaceIsolatedRoute(basePath)) {
    const next = withSpaceQuery(base, targetSpaceId)
    return next === `${pathname}${search}` ? null : next
  }
  if (fallback !== null) return fallback
  if (hasExistingSpaceParam && normalizePathname(pathname) !== "/space/settings") {
    return withSpaceQuery(base, targetSpaceId)
  }
  return null
}

/** Build a deep link to a Wiki / Archive / Mirror search hit with space, query highlight, and optional section. */
export function buildSearchHitUrl(opts: {
  domain: "wiki" | "archives" | "mirror"
  id: string
  spaceId?: string | undefined
  query?: string | undefined
  section?: string | undefined
}): string {
  const encodedId = encodeURIComponent(opts.id)
  const basePath =
    opts.domain === "wiki"
      ? `/wiki/${encodedId}`
      : opts.domain === "archives"
        ? `/archives/${encodedId}`
        : `/mirror/item/${encodedId}`
  const params = new URLSearchParams()
  const space = (opts.spaceId ?? "").trim()
  if (space) params.set("space", space)
  const q = (opts.query ?? "").trim()
  if (q && (opts.domain === "wiki" || opts.domain === "archives")) {
    params.set("q", q)
  }
  const section = (opts.section ?? "").trim()
  if (section && opts.domain === "wiki") {
    params.set("section", section)
  }
  const qs = params.toString()
  return qs ? `${basePath}?${qs}` : basePath
}
