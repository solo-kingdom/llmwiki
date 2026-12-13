import { describe, expect, it } from "vitest"
import type { GraphEdge, GraphNode } from "@/types"
import {
  buildAdjacency,
  createOverviewEdges,
  filterGraphNodes,
  folderColorIndex,
  getNeighborhood,
  listTopFolders,
  nodeDomainOf,
  nodeTargetRoute,
  topLevelFolderOf,
  visibleGraphNodes,
} from "./graph-model"

const nodes: GraphNode[] = [
  { id: "wiki/a.md", document_id: "a", title: "Alpha", type: "concept", link_count: 3 },
  { id: "wiki/b.md", document_id: "b", title: "Beta", type: "entity", link_count: 8 },
  { id: "wiki/c.md", document_id: "c", title: "Alphabet", type: "page", link_count: 5 },
]
const edges: GraphEdge[] = [
  { source: "wiki/a.md", target: "wiki/b.md", type: "links_to" },
  { source: "wiki/b.md", target: "wiki/c.md", type: "links_to" },
]

describe("graph model", () => {
  it("builds an undirected one-hop neighborhood", () => {
    const adjacency = buildAdjacency(nodes, edges)
    expect([...getNeighborhood(adjacency, "wiki/b.md")].sort()).toEqual(["wiki/a.md", "wiki/b.md", "wiki/c.md"])
    expect([...getNeighborhood(adjacency, "wiki/a.md")].sort()).toEqual(["wiki/a.md", "wiki/b.md"])
    expect(getNeighborhood(adjacency, null).size).toBe(0)
  })

  it("ranks title prefix matches before path matches", () => {
    expect(filterGraphNodes(nodes, "alpha").map((node) => node.id)).toEqual(["wiki/c.md", "wiki/a.md"])
    expect(filterGraphNodes(nodes, "B.MD").map((node) => node.id)).toEqual(["wiki/b.md"])
    expect(filterGraphNodes(nodes, " ")).toEqual(nodes)
  })

  it("only narrows visible nodes in focus mode", () => {
    const neighborhood = getNeighborhood(buildAdjacency(nodes, edges), "wiki/a.md")
    expect(visibleGraphNodes(nodes, neighborhood, true).map((node) => node.id)).toEqual(["wiki/a.md", "wiki/b.md"])
    expect(visibleGraphNodes(nodes, neighborhood, false)).toEqual(nodes)
  })

  it("keeps a deterministic connected backbone for dense overviews", () => {
    const manyNodes = Array.from({ length: 120 }, (_, index) => ({
      ...nodes[0]!,
      id: `wiki/${index}.md`,
      link_count: 120 - index,
    }))
    const manyEdges: GraphEdge[] = manyNodes.slice(1).flatMap((node, index) => [
      { source: manyNodes[index]!.id, target: node.id, type: "links_to" },
      { source: manyNodes[0]!.id, target: node.id, type: "links_to" },
    ])
    const overview = createOverviewEdges(manyNodes, manyEdges)
    expect(overview.length).toBeGreaterThanOrEqual(119)
    expect(overview.length).toBeLessThan(manyEdges.length)
    expect(createOverviewEdges(manyNodes, manyEdges)).toEqual(overview)
    expect(createOverviewEdges(nodes, edges)).toEqual(edges)
  })

  it("supports 1/2/3-hop BFS neighborhood traversal", () => {
    const chainNodes: GraphNode[] = [
      { id: "wiki/n1.md", document_id: "1", title: "N1", type: "concept", link_count: 1 },
      { id: "wiki/n2.md", document_id: "2", title: "N2", type: "concept", link_count: 2 },
      { id: "wiki/n3.md", document_id: "3", title: "N3", type: "concept", link_count: 2 },
      { id: "wiki/n4.md", document_id: "4", title: "N4", type: "concept", link_count: 1 },
    ]
    const chainEdges: GraphEdge[] = [
      { source: "wiki/n1.md", target: "wiki/n2.md", type: "links_to" },
      { source: "wiki/n2.md", target: "wiki/n3.md", type: "links_to" },
      { source: "wiki/n3.md", target: "wiki/n4.md", type: "links_to" },
    ]
    const adj = buildAdjacency(chainNodes, chainEdges)
    expect([...getNeighborhood(adj, "wiki/n1.md", 1)].sort()).toEqual(["wiki/n1.md", "wiki/n2.md"])
    expect([...getNeighborhood(adj, "wiki/n1.md", 2)].sort()).toEqual(["wiki/n1.md", "wiki/n2.md", "wiki/n3.md"])
    expect([...getNeighborhood(adj, "wiki/n1.md", 3)].sort()).toEqual([
      "wiki/n1.md",
      "wiki/n2.md",
      "wiki/n3.md",
      "wiki/n4.md",
    ])
  })

  it("classifies three-domain nodes, extracts top folders, and builds domain routes", () => {
    const mixed: GraphNode[] = [
      { id: "wiki/concepts/auth/jwt.md", document_id: "doc-1", title: "JWT", type: "concept", link_count: 2, folder_path: "concepts/auth", domain: "wiki" },
      { id: "wiki/concepts/oauth.md", document_id: "doc-2", title: "OAuth", type: "concept", link_count: 1 },
      { id: "mirror:m-1", document_id: "m-1", title: "Login Flow", type: "flows", link_count: 3, folder_path: "auth" },
      { id: "archive:a-1", document_id: "a-1", title: "RFC.pdf", type: "pdf", link_count: 1, folder_path: "specs" },
    ]

    expect(nodeDomainOf(mixed[0]!)).toBe("wiki")
    expect(nodeDomainOf(mixed[2]!)).toBe("mirror")
    expect(nodeDomainOf(mixed[3]!)).toBe("archive")

    expect(topLevelFolderOf(mixed[0]!)).toBe("concepts")
    expect(topLevelFolderOf(mixed[1]!)).toBe("concepts")
    expect(topLevelFolderOf(mixed[2]!)).toBe("auth")

    expect(listTopFolders(mixed)).toEqual([
      { folder: "concepts", count: 2 },
      { folder: "auth", count: 1 },
      { folder: "specs", count: 1 },
    ])
    expect(folderColorIndex("concepts", 8)).toBeGreaterThanOrEqual(0)
    expect(folderColorIndex("concepts", 8)).toBeLessThan(8)

    expect(nodeTargetRoute(mixed[0]!)).toBe("/wiki/doc-1")
    expect(nodeTargetRoute(mixed[2]!)).toBe("/mirror/item/m-1")
    expect(nodeTargetRoute(mixed[3]!)).toBe("/archives/a-1")
  })
})
