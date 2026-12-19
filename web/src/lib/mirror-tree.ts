import type { MirrorFolder, MirrorItemSummary } from "@/types"

export const MIRROR_TREE_ROOT = "__root__"

export interface MirrorTreeToggleEntry {
  open: boolean
  atRoute: string
}

export type MirrorTreeToggleMap = Record<string, MirrorTreeToggleEntry>

export function buildFlowHierarchy(flows: readonly MirrorItemSummary[]): Map<string, MirrorItemSummary[]> {
  const byParent = new Map<string, MirrorItemSummary[]>()
  const idSet = new Set(flows.map((f) => f.id))
  for (const f of flows) {
    const validParent = f.parent_flow_id && f.parent_flow_id !== f.id && idSet.has(f.parent_flow_id)
    const parentKey = validParent ? f.parent_flow_id! : MIRROR_TREE_ROOT
    const list = byParent.get(parentKey) ?? []
    list.push(f)
    byParent.set(parentKey, list)
  }
  return byParent
}

export function parentFolderPathOf(path: string): string {
  const idx = path.lastIndexOf("/")
  return idx < 0 ? "" : path.slice(0, idx)
}

export function buildMirrorFolderHierarchy(folders: readonly MirrorFolder[]) {
  const byParent = new Map<string, MirrorFolder[]>()
  const pathSet = new Set(folders.map((f) => f.path))
  for (const f of folders) {
    const rawParent = parentFolderPathOf(f.path)
    const parentKey = rawParent && pathSet.has(rawParent) ? rawParent : MIRROR_TREE_ROOT
    const list = byParent.get(parentKey) ?? []
    list.push(f)
    byParent.set(parentKey, list)
  }
  return { byParent, pathSet }
}

/**
 * Resolves whether a collapsible mirror tree node is open.
 * - Explicit toggle on the current route always wins (so users can collapse an ancestor of the active item).
 * - Navigating to a descendant auto-reveals ancestors collapsed on a previous route.
 * - Otherwise falls back to the stored toggle or `defaultOpen`.
 */
export function resolveTreeNodeOpen({
  entry,
  defaultOpen,
  isActiveAncestor,
  currentRouteKey,
}: {
  entry: MirrorTreeToggleEntry | undefined
  defaultOpen: boolean
  isActiveAncestor: boolean
  currentRouteKey: string
}): boolean {
  if (entry !== undefined) {
    if (isActiveAncestor && !entry.open && entry.atRoute !== currentRouteKey) {
      return true
    }
    return entry.open
  }
  return isActiveAncestor ? true : defaultOpen
}

export function toggleTreeNodeEntry(
  map: Readonly<MirrorTreeToggleMap>,
  key: string,
  currentlyOpen: boolean,
  currentRouteKey: string,
): MirrorTreeToggleMap {
  return {
    ...map,
    [key]: { open: !currentlyOpen, atRoute: currentRouteKey },
  }
}

export function getAtlasAncestorIds(
  items: readonly Pick<MirrorItemSummary, "id" | "parent_flow_id">[],
  targetId: string,
): string[] {
  const byId = new Map(items.map((item) => [item.id, item]))
  const ancestors: string[] = []
  const visited = new Set<string>([targetId])
  let cur = byId.get(targetId)?.parent_flow_id ?? null
  while (cur && !visited.has(cur) && byId.has(cur)) {
    visited.add(cur)
    ancestors.push(cur)
    cur = byId.get(cur)?.parent_flow_id ?? null
  }
  return ancestors
}

export function getFolderAncestorPaths(folderPath: string | null | undefined): string[] {
  if (!folderPath) return []
  const parts = folderPath.split("/").filter(Boolean)
  const paths: string[] = []
  let prefix = ""
  for (const part of parts) {
    prefix = prefix ? `${prefix}/${part}` : part
    paths.push(prefix)
  }
  return paths
}
