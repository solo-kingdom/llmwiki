import { describe, expect, it } from "vitest"
import {
  autoEdgePoints,
  bestLabelPos,
  buildSymbolMatcher,
  computeServiceRect,
  deriveNodeQuickMap,
  roundedPolylinePath,
  tokenizeWithSymbols,
} from "./geometry"
import type { FlowAtlasNode, FlowAtlasSpec } from "@/types"

describe("flow-atlas geometry & symbol tokenizer", () => {
  it("computes rounded polyline path and orthogonal auto edges", () => {
    const pts = autoEdgePoints(
      { x: 100, y: 100, w: 200, h: 80 },
      { x: 420, y: 200, w: 200, h: 80 },
    )
    expect(pts.length).toBe(4)
    const d = roundedPolylinePath(pts, 12)
    expect(d).toContain("Q ")
    const mid = bestLabelPos(pts)
    expect(mid[0]).toBeGreaterThan(290)
  })

  it("computes service bounding envelope from member nodes", () => {
    const nodeMap = new Map<string, FlowAtlasNode>([
      ["n1", { id: "n1", entity: "A", name: "A", kind: "entity", lane: "l1", x: 100, y: 120, w: 180, h: 80 }],
      ["n2", { id: "n2", entity: "B", name: "B", kind: "process", lane: "l1", x: 340, y: 160, w: 200, h: 90 }],
    ])
    const rect = computeServiceRect({ id: "s1", name: "svc", nodes: ["n1", "n2"] }, nodeMap)
    expect(rect).toEqual({ x: 82, y: 86, w: 476, h: 182 })
  })

  it("derives node quick configs/enums and tokenizes symbols safely", () => {
    const spec: FlowAtlasSpec = {
      meta: { title: "Demo", width: 1200, height: 600 },
      configs: {
        route_cfg: { title: "route_cfg", source: "db", content: "{}" },
      },
      lanes: [],
      services: [],
      nodes: [
        { id: "n1", entity: "OrderDraft", name: "订单", kind: "entity", lane: "", x: 50, y: 50, w: 180, h: 80, configRef: "route_cfg" },
      ],
      edges: [],
      concepts: [
        { id: "c1", cat: "enum", name: "OrderStatus", alias: "order_status", nodes: ["n1"], desc: "状态" },
      ],
    }
    const quickMap = deriveNodeQuickMap(spec)
    expect(quickMap.get("n1")).toEqual({ configs: ["route_cfg"], enums: ["c1"] })

    const matcher = buildSymbolMatcher(spec.concepts)
    const segs = tokenizeWithSymbols("检查 OrderStatus 是否有效 (order_status)", matcher)
    const matchedIds = segs.filter((s) => s.conceptId).map((s) => s.conceptId)
    expect(matchedIds).toEqual(["c1", "c1"])
  })
})
