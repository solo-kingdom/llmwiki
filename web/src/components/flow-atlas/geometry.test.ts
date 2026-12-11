import { describe, expect, it } from "vitest"
import {
  autoEdgePoints,
  bestLabelPos,
  buildSymbolMatcher,
  classifyStepUseOp,
  computeServiceRect,
  countLines,
  deriveMainlineNodeIds,
  deriveNodeQuickMap,
  estTextWidth,
  fitTextToWidth,
  formatByteSize,
  parseInlineTokens,
  resolveEdgeMarkerId,
  roundedPolylinePath,
  sortLanesByNestingDepth,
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
    expect(quickMap.get("n1")).toEqual({ entities: [], configs: ["route_cfg"], enums: ["c1"] })

    const matcher = buildSymbolMatcher(spec.concepts)
    const segs = tokenizeWithSymbols("检查 OrderStatus 是否有效 (order_status)", matcher)
    const matchedIds = segs.filter((s) => s.conceptId).map((s) => s.conceptId)
    expect(matchedIds).toEqual(["c1", "c1"])
  })

  it("estimates CJK vs ASCII text width and fits long labels without overflow", () => {
    const cjkW = estTextWidth("中文服务名", 12)
    const asciiW = estTextWidth("abcde", 12)
    expect(cjkW).toBeGreaterThan(asciiW)

    const shortFit = fitTextToWidth("Short", 120, 12, 9.5)
    expect(shortFit).toEqual({ text: "Short", fontSize: 12, truncated: false })

    const longFit = fitTextToWidth("SuperLongServiceName · 超长中文服务名称溢出截断测试", 100, 12, 9.5)
    expect(longFit.truncated).toBe(true)
    expect(longFit.text.endsWith("…")).toBe(true)
    expect(estTextWidth(longFit.text, longFit.fontSize)).toBeLessThanOrEqual(101)
  })

  it("parses inline markdown tokens, formats byte sizes, and maps edge marker ids", () => {
    const tokens = parseInlineTokens("调用 `sync_job` 后 **落库**\n完成")
    expect(tokens).toEqual([
      { type: "text", value: "调用 " },
      { type: "code", value: "sync_job" },
      { type: "text", value: " 后 " },
      { type: "bold", value: "落库" },
      { type: "br" },
      { type: "text", value: "完成" },
    ])
    expect(formatByteSize("abc")).toBe("3 B")
    expect(formatByteSize("a".repeat(2048))).toBe("2.0 KB")
    expect(countLines("a\nb\nc")).toBe(3)
    expect(resolveEdgeMarkerId("#ea580c")).toBe("fa-arrow-orange")
    expect(resolveEdgeMarkerId("#0891b2")).toBe("fa-arrow-teal")
    expect(resolveEdgeMarkerId("#64748b")).toBe("fa-arrow")
  })

  it("merges quickEntities and flow[].uses[] into node quick refs", () => {
    const spec: FlowAtlasSpec = {
      meta: { title: "QuickDemo", width: 1200, height: 600 },
      configs: {
        pricing_cfg: { title: "pricing_cfg", source: "apollo", content: "{}" },
      },
      lanes: [],
      services: [],
      nodes: [
        {
          id: "n1",
          entity: "OrderService",
          name: "订单服务",
          kind: "process",
          lane: "",
          x: 50,
          y: 50,
          w: 180,
          h: 80,
          quickEntities: ["ent_order"],
          flow: [
            {
              text: "写入订单并读取计价配置",
              uses: [
                { kind: "entity", ref: "ent_item", op: "写入" },
                { kind: "config", ref: "pricing_cfg", op: "读取" },
                { kind: "enum", ref: "enum_pay", op: "映射" },
                { kind: "entity", ref: "ent_order", op: "更新" },
              ],
            },
          ],
        },
      ],
      edges: [],
      concepts: [
        { id: "ent_order", cat: "entity", name: "Order", nodes: ["n1"], desc: "订单" },
        { id: "ent_item", cat: "entity", name: "OrderItem", nodes: [], desc: "订单项" },
        { id: "enum_pay", cat: "enum", name: "PayChannel", nodes: [], desc: "支付渠道" },
      ],
    }

    const quickMap = deriveNodeQuickMap(spec)
    expect(quickMap.get("n1")).toEqual({
      entities: ["ent_order", "ent_item"],
      configs: ["pricing_cfg"],
      enums: ["enum_pay"],
    })
  })

  it("derives mainline nodes from explicit mainline flag or non-config fallback", () => {
    const baseSpec: FlowAtlasSpec = {
      meta: { title: "Mainline", width: 1200, height: 600 },
      configs: {},
      lanes: [],
      services: [],
      nodes: [
        { id: "n1", entity: "A", name: "A", kind: "process", lane: "", x: 0, y: 0, w: 120, h: 60 },
        { id: "n2", entity: "B", name: "B", kind: "config", lane: "", x: 0, y: 0, w: 120, h: 60 },
        { id: "n3", entity: "C", name: "C", kind: "entity", lane: "", x: 0, y: 0, w: 120, h: 60 },
      ],
      edges: [],
      concepts: [],
    }
    expect([...deriveMainlineNodeIds(baseSpec)]).toEqual(["n1", "n3"])

    const explicitSpec: FlowAtlasSpec = {
      ...baseSpec,
      nodes: [
        { ...baseSpec.nodes[0]!, mainline: true },
        { ...baseSpec.nodes[1]!, mainline: true },
        { ...baseSpec.nodes[2]!, mainline: false },
      ],
    }
    expect([...deriveMainlineNodeIds(explicitSpec)]).toEqual(["n1", "n2"])
  })

  it("classifies flow step use operations into write/map/read tones", () => {
    expect(classifyStepUseOp("写入")).toBe("write")
    expect(classifyStepUseOp("落库")).toBe("write")
    expect(classifyStepUseOp("发送")).toBe("write")
    expect(classifyStepUseOp("路由")).toBe("map")
    expect(classifyStepUseOp("映射")).toBe("map")
    expect(classifyStepUseOp("加权排序")).toBe("map")
    expect(classifyStepUseOp("读取")).toBe("read")
    expect(classifyStepUseOp(undefined)).toBe("read")
  })

  it("sorts nested architecture lanes outer-to-inner and resolves extended arrow colors", () => {
    const ordered = sortLanesByNestingDepth([
      { id: "sub", label: "SubZone", parent: "zone", x: 40, y: 80, w: 100, h: 100 },
      { id: "layer", label: "Layer", role: "layer", x: 0, y: 0, w: 600, h: 300 },
      { id: "zone", label: "Zone", role: "zone", parent: "layer", x: 20, y: 40, w: 300, h: 200 },
    ])
    expect(ordered.map((o) => [o.lane.id, o.depth])).toEqual([
      ["layer", 0],
      ["zone", 1],
      ["sub", 2],
    ])
    expect(resolveEdgeMarkerId("#16a34a")).toBe("fa-arrow-green")
    expect(resolveEdgeMarkerId("#7c3aed")).toBe("fa-arrow-purple")
    expect(resolveEdgeMarkerId("#db2777")).toBe("fa-arrow-pink")
  })
})
