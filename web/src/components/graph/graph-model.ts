import type { GraphEdge, GraphNode, GraphNodeDomain } from "@/types"

export type GraphColorMode = "type" | "folder" | "domain"

export function buildAdjacency(nodes: GraphNode[], edges: GraphEdge[]): ReadonlyMap<string, ReadonlySet<string>> {
  const adjacency = new Map<string, Set<string>>()
  for (const node of nodes) adjacency.set(node.id, new Set())
  for (const edge of edges) {
    adjacency.get(edge.source)?.add(edge.target)
    adjacency.get(edge.target)?.add(edge.source)
  }
  return adjacency
}

/** BFS neighborhood within `hops` (default 1, clamped 1..3) starting from `nodeId`. */
export function getNeighborhood(
  adjacency: ReadonlyMap<string, ReadonlySet<string>>,
  nodeId: string | null,
  hops = 1,
): ReadonlySet<string> {
  if (nodeId === null || !adjacency.has(nodeId)) return new Set()
  const maxHops = Math.max(1, Math.min(3, Math.floor(hops)))
  const visited = new Set<string>([nodeId])
  let frontier: string[] = [nodeId]
  for (let depth = 0; depth < maxHops && frontier.length > 0; depth += 1) {
    const nextFrontier: string[] = []
    for (const current of frontier) {
      for (const neighbor of adjacency.get(current) ?? []) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor)
          nextFrontier.push(neighbor)
        }
      }
    }
    frontier = nextFrontier
  }
  return visited
}

export function nodeDomainOf(node: Pick<GraphNode, "id" | "domain">): GraphNodeDomain {
  if (node.domain === "wiki" || node.domain === "mirror" || node.domain === "archive") {
    return node.domain
  }
  if (node.id.startsWith("mirror:")) return "mirror"
  if (node.id.startsWith("archive:")) return "archive"
  return "wiki"
}

export function topLevelFolderOf(node: Pick<GraphNode, "id" | "folder_path" | "domain">): string {
  const rawFolder = (node.folder_path ?? "").trim().replace(/^\/+|\/+$/g, "")
  if (rawFolder) {
    return rawFolder.split("/")[0] || ""
  }
  const domain = nodeDomainOf(node)
  if (domain === "wiki") {
    const stripped = node.id.replace(/^\/+/, "").replace(/^wiki\//i, "")
    const slash = stripped.indexOf("/")
    return slash > 0 ? stripped.slice(0, slash) : ""
  }
  return ""
}

export function listTopFolders(nodes: readonly GraphNode[]): Array<{ folder: string; count: number }> {
  const counts = new Map<string, number>()
  for (const node of nodes) {
    const top = topLevelFolderOf(node)
    if (!top) continue
    counts.set(top, (counts.get(top) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([folder, count]) => ({ folder, count }))
    .sort((a, b) => b.count - a.count || a.folder.localeCompare(b.folder))
}

export function folderColorIndex(folder: string, paletteSize = 8): number {
  if (!folder) return 0
  let hash = 2166136261
  for (let i = 0; i < folder.length; i += 1) {
    hash ^= folder.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) % Math.max(1, paletteSize)
}

export function nodeTargetRoute(node: Pick<GraphNode, "id" | "document_id" | "domain">): string {
  const domain = nodeDomainOf(node)
  if (domain === "mirror") return `/mirror/item/${encodeURIComponent(node.document_id)}`
  if (domain === "archive") return `/archives/${encodeURIComponent(node.document_id)}`
  return `/wiki/${encodeURIComponent(node.document_id)}`
}

export function filterGraphNodes(nodes: GraphNode[], query: string): GraphNode[] {
  const normalized = query.trim().toLocaleLowerCase()
  if (normalized === "") return nodes
  return nodes
    .map((node, index) => {
      const title = (node.title || node.id).toLocaleLowerCase()
      const path = node.id.toLocaleLowerCase()
      const folder = (node.folder_path ?? "").toLocaleLowerCase()
      const titleIndex = title.indexOf(normalized)
      const pathIndex = path.indexOf(normalized)
      const folderIndex = folder.indexOf(normalized)
      const rank =
        titleIndex === 0
          ? 0
          : titleIndex > 0
            ? 1
            : pathIndex >= 0
              ? 2
              : folderIndex >= 0
                ? 3
                : -1
      return { node, index, rank }
    })
    .filter((item) => item.rank >= 0)
    .sort((a, b) => a.rank - b.rank || b.node.link_count - a.node.link_count || a.index - b.index)
    .map((item) => item.node)
}

export function visibleGraphNodes(
  nodes: GraphNode[],
  neighborhood: ReadonlySet<string>,
  focused: boolean,
): GraphNode[] {
  return focused && neighborhood.size > 0 ? nodes.filter((node) => neighborhood.has(node.id)) : nodes
}

export function createOverviewEdges(nodes: GraphNode[], edges: GraphEdge[]): GraphEdge[] {
  if (nodes.length <= 80 || edges.length <= nodes.length) return edges
  const linkCounts = new Map(nodes.map((node) => [node.id, node.link_count]))
  const ranked = edges.map((edge, index) => ({
    edge,
    index,
    score: Math.log1p(linkCounts.get(edge.source) ?? 0) + Math.log1p(linkCounts.get(edge.target) ?? 0),
  })).sort((a, b) => b.score - a.score || a.index - b.index)
  const parent = new Map(nodes.map((node) => [node.id, node.id]))
  const find = (id: string): string => {
    const root = parent.get(id)
    if (root === undefined || root === id) return id
    const next = find(root)
    parent.set(id, next)
    return next
  }
  const selected = new Set<number>()
  for (const item of ranked) {
    const source = find(item.edge.source)
    const target = find(item.edge.target)
    if (source === target) continue
    parent.set(source, target)
    selected.add(item.index)
  }
  const extraBudget = Math.ceil(nodes.length * (nodes.length > 200 ? 0.2 : 0.35))
  let extras = 0
  for (const item of ranked) {
    if (extras >= extraBudget) break
    if (selected.has(item.index)) continue
    selected.add(item.index)
    extras++
  }
  return edges.filter((_, index) => selected.has(index))
}
