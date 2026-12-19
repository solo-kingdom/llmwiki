import { describe, expect, it } from "vitest"
import {
  autoEdgePoints,
  autoLayoutFlowAtlasSpec,
  bestLabelPos,
  buildSymbolMatcher,
  classifyStepUseOp,
  collectCustomEdgeMarkers,
  computeServiceRect,
  countLines,
  deriveMainlineNodeIds,
  deriveNodeQuickMap,
  effectiveEdgeColor,
  estTextWidth,
  fitTextToWidth,
  formatByteSize,
  hasLaneDetail,
  parseInlineTokens,
  pickReadableFg,
  resolveEdgeMarkerId,
  roundedPolylinePath,
  sortContainersByDepth,
  sortLanesByNestingDepth,
  tokenizeWithSymbols,
  traceLineage,
} from "./geometry"
import type { FlowAtlasEdge, FlowAtlasNode, FlowAtlasSpec } from "@/types"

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

  it("traces upstream, downstream, and bidirectional lineage safely even with cycles", () => {
    const edges: FlowAtlasEdge[] = [
      { id: "e1", from: "n1", to: "n2" },
      { id: "e2", from: "n2", to: "n3" },
      { id: "e3", from: "n3", to: "n4" },
      { id: "e4", from: "n2", to: "n5" },
      { id: "e_cycle", from: "n4", to: "n2" },
    ]
    const up = traceLineage(edges, "n3", "up")
    expect([...up.nodeIds].sort()).toEqual(["n1", "n2", "n3", "n4"])
    expect(up.edgeIds.has("e2")).toBe(true)
    expect(up.edgeIds.has("e1")).toBe(true)

    const down = traceLineage(edges, "n3", "down")
    expect([...down.nodeIds].sort()).toEqual(["n2", "n3", "n4", "n5"])
    expect(down.edgeIds.has("e3")).toBe(true)
    expect(down.edgeIds.has("e_cycle")).toBe(true)
    expect(down.edgeIds.has("e4")).toBe(true)

    const both = traceLineage(edges, "n3", "both")
    expect([...both.nodeIds].sort()).toEqual(["n1", "n2", "n3", "n4", "n5"])
    expect(both.edgeIds.size).toBe(5)
  })

  it("sorts nested containers outer-before-inner and containers before leaves", () => {
    const nodes: FlowAtlasNode[] = [
      { id: "leaf_deep", entity: "L", name: "Leaf", kind: "process", lane: "l1", parent: "c_inner", x: 0, y: 0, w: 120, h: 60 },
      { id: "c_inner", entity: "CI", name: "Inner", kind: "process", lane: "l1", parent: "c_outer", container: true, x: 0, y: 0, w: 200, h: 120 },
      { id: "leaf_top", entity: "LT", name: "TopLeaf", kind: "entity", lane: "l1", x: 0, y: 0, w: 120, h: 60 },
      { id: "c_outer", entity: "CO", name: "Outer", kind: "process", lane: "l1", container: true, x: 0, y: 0, w: 300, h: 200 },
    ]
    const sorted = sortContainersByDepth(nodes)
    expect(sorted.map((n) => n.id)).toEqual(["c_outer", "c_inner", "leaf_top", "leaf_deep"])
  })

  it("resolves dynamic color markers and branchKind default colors", () => {
    const edges: FlowAtlasEdge[] = [
      { id: "e_legacy", from: "a", to: "b", color: "#ea580c" },
      { id: "e_custom", from: "a", to: "c", color: "#9333ea" },
      { id: "e_fallback", from: "b", to: "c", branchKind: "fallback" },
      { id: "e_error", from: "b", to: "d", branchKind: "error" },
      { id: "e_async", from: "c", to: "d", branchKind: "async" },
    ]
    expect(effectiveEdgeColor(edges[2]!)).toBe("#d97706")
    expect(effectiveEdgeColor(edges[3]!)).toBe("#e11d48")
    expect(effectiveEdgeColor(edges[4]!)).toBe("#0891b2")
    const customId = resolveEdgeMarkerId("#9333ea")
    expect(customId.startsWith("fa-arrow-c-")).toBe(true)
    const markers = collectCustomEdgeMarkers(edges)
    expect(markers.some((m) => m.id === customId && m.color === "#9333ea")).toBe(true)
    // Legacy orange does not emit a duplicate custom marker
    expect(markers.some((m) => m.id === "fa-arrow-orange")).toBe(false)
  })

  it("auto-layouts swimlanes and nested containers deterministically with zero leaf overlap", () => {
    const overlappingSpec: FlowAtlasSpec = {
      meta: { title: "AutoLayout", subtitle: "test", width: 800, height: 400 },
      configs: { cfg1: { title: "cfg1", source: "db", content: "{}" } },
      lanes: [
        { id: "lane_in", label: "接入域", x: 0, y: 0, w: 100, h: 100 },
        { id: "lane_core", label: "核心域", x: 0, y: 0, w: 100, h: 100 },
      ],
      services: [{ id: "svc_a", name: "svc-a", nodes: ["n_a", "n_b"] }],
      nodes: [
        // All stacked at (0,0) initially to force overlap resolution
        { id: "n_cfg", entity: "Cfg", name: "配置", kind: "config", lane: "lane_in", tier: "config", x: 0, y: 0, w: 180, h: 64 },
        { id: "n_a", entity: "Entry", name: "入口", kind: "process", lane: "lane_in", tier: "main", order: 1, x: 0, y: 0, w: 180, h: 72, icon: "gateway", metrics: { qps: "5k" } },
        { id: "n_b", entity: "Check", name: "校验", kind: "process", lane: "lane_in", tier: "main", order: 2, x: 0, y: 0, w: 180, h: 72 },
        { id: "c_box", entity: "Engine", name: "核心引擎", kind: "process", lane: "lane_core", container: true, x: 0, y: 0, w: 200, h: 120 },
        { id: "n_c1", entity: "Step1", name: "步骤一", kind: "process", lane: "lane_core", parent: "c_box", x: 0, y: 0, w: 180, h: 68 },
        { id: "n_c2", entity: "Step2", name: "步骤二", kind: "entity", lane: "lane_core", parent: "c_box", x: 0, y: 0, w: 180, h: 68 },
      ],
      edges: [
        { id: "e_ab", from: "n_a", to: "n_b", branchKind: "normal" },
        { id: "e_bc", from: "n_b", to: "n_c1", branchKind: "async" },
        { id: "e_c12", from: "n_c1", to: "n_c2", branchKind: "fallback" },
      ],
      concepts: [{ id: "c1", cat: "entity", name: "Entry", nodes: ["n_a"], desc: "入口" }],
    }

    const laid = autoLayoutFlowAtlasSpec(overlappingSpec)
    // Deterministic output on repeated runs
    expect(autoLayoutFlowAtlasSpec(overlappingSpec)).toEqual(laid)

    // Metadata, services, edges, concepts, configs, icon/metrics/branchKind preserved
    expect(laid.meta.title).toBe("AutoLayout")
    expect(laid.services).toHaveLength(1)
    expect(laid.services[0]).toMatchObject({ id: "svc_a", name: "svc-a", nodes: ["n_a", "n_b"] })
    expect(laid.services[0]?.w).toBeGreaterThan(0)
    expect(laid.services[0]?.h).toBeGreaterThan(0)
    expect(laid.concepts).toEqual(overlappingSpec.concepts)
    expect(laid.configs).toEqual(overlappingSpec.configs)
    expect(laid.edges.map((e) => e.branchKind)).toEqual(["normal", "async", "fallback"])
    const byId = new Map(laid.nodes.map((n) => [n.id, n]))
    expect(byId.get("n_a")?.icon).toBe("gateway")
    expect(byId.get("n_a")?.metrics).toEqual({ qps: "5k" })

    // Zero pairwise overlap among all leaf nodes
    const leaves = laid.nodes.filter((n) => !n.container)
    for (let i = 0; i < leaves.length; i += 1) {
      for (let j = i + 1; j < leaves.length; j += 1) {
        const a = leaves[i]!
        const b = leaves[j]!
        const overlaps = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
        expect(overlaps, `leaves ${a.id} and ${b.id} must not overlap`).toBe(false)
      }
    }

    // DAG topological column ordering: n_a -> n_b (x_b > x_a), n_c1 -> n_c2 (x_c2 > x_c1)
    expect(byId.get("n_b")!.x).toBeGreaterThan(byId.get("n_a")!.x)
    expect(byId.get("n_c2")!.x).toBeGreaterThan(byId.get("n_c1")!.x)

    // Container encloses its children
    const box = byId.get("c_box")!
    for (const childId of ["n_c1", "n_c2"]) {
      const child = byId.get(childId)!
      expect(child.x).toBeGreaterThanOrEqual(box.x)
      expect(child.y).toBeGreaterThanOrEqual(box.y)
      expect(child.x + child.w).toBeLessThanOrEqual(box.x + box.w)
      expect(child.y + child.h).toBeLessThanOrEqual(box.y + box.h)
    }

    // Lane 2 sits to the right of Lane 1 without overlap
    const laneIn = laid.lanes.find((l) => l.id === "lane_in")!
    const laneCore = laid.lanes.find((l) => l.id === "lane_core")!
    expect(laneCore.x).toBeGreaterThanOrEqual(laneIn.x + laneIn.w)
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

  it("picks readable foreground colors with WCAG contrast fallback for spine pills", () => {
    // Dark lane badgeBg + white badgeFg on light lane bg -> must fall back to readable dark badgeBg
    expect(pickReadableFg("#eff6ff", ["#ffffff", "#1d4ed8", "#93c5fd", "#1d4ed8"], "#1e293b", 3.0)).toBe("#1d4ed8")
    // Light lane badgeBg + dark badgeFg on light lane bg -> preserves badgeFg directly
    expect(pickReadableFg("#f0fdf4", ["#15803d", "#dcfce7", "#86efac", "#1d4ed8"], "#1e293b", 3.0)).toBe("#15803d")
    // All candidates low contrast -> uses fallback
    expect(pickReadableFg("#ffffff", ["#f8fafc", "#e2e8f0"], "#1e293b", 3.0)).toBe("#1e293b")
  })

  it("detects optional stage-detail fields on lanes via hasLaneDetail", () => {
    expect(hasLaneDetail(undefined)).toBe(false)
    expect(hasLaneDetail({ id: "l1", label: "Stage 1", x: 0, y: 0, w: 200, h: 200 })).toBe(false)
    expect(hasLaneDetail({ id: "l1", label: "Stage 1", plain: "   ", flow: [] })).toBe(false)
    expect(hasLaneDetail({ id: "l1", label: "Stage 1", plain: "Handles checkout" })).toBe(true)
    expect(hasLaneDetail({ id: "l1", label: "Stage 1", inputs: "OrderReq" })).toBe(true)
    expect(hasLaneDetail({ id: "l1", label: "Stage 1", flow: [{ text: "Step", nodeRef: "n1" }] })).toBe(true)
    expect(hasLaneDetail({ id: "l1", label: "Stage 1", stageCode: "S1" })).toBe(true)
  })

  it("registers space-separated and dotted-tail alias tokens in buildSymbolMatcher", () => {
    const matcher = buildSymbolMatcher([
      {
        id: "enum_src",
        cat: "enum",
        name: "RenderSourceType",
        alias: "SourceInfo.SourceType, AltSource",
        nodes: [],
        desc: "",
      },
      {
        id: "enum_fmt",
        cat: "enum",
        name: "FormatType",
        alias: "MaterialType MaterialTypeEnum",
        nodes: [],
        desc: "",
      },
    ])
    const segs = tokenizeWithSymbols("Check SourceType and MaterialTypeEnum here", matcher)
    expect(segs.some((s) => s.text === "SourceType" && s.conceptId === "enum_src")).toBe(true)
    expect(segs.some((s) => s.text === "MaterialTypeEnum" && s.conceptId === "enum_fmt")).toBe(true)
  })
})
