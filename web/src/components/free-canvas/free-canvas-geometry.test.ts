import { describe, expect, it } from "vitest"
import {
  buildEdgeCurve,
  buildFreeCanvasExportSvg,
  buildNextCanvasTrail,
  collectCanvasSearchEntries,
  computeCanvasBounds,
  computeFitTransform,
  computeNestedPreviewLayout,
  parseCanvasTrailParam,
  pickAutoPorts,
  resolveNodeVariant,
  snapToGrid,
  traceCanvasLineage,
} from "./free-canvas-geometry"
import type { CanvasEdge, CanvasHydratedResult, CanvasModulePayload, CanvasNode } from "@/types"

describe("free-canvas geometry helpers", () => {
  it("snaps coordinates to grid and computes bounding boxes & fit transforms", () => {
    expect(snapToGrid(19, 12)).toBe(24)
    expect(snapToGrid(13, 12)).toBe(12)

    const nodes: CanvasNode[] = [
      { id: "a", nodeType: "module", targetId: "m1", x: 100, y: 100, w: 260, h: 120 },
      { id: "b", nodeType: "module", targetId: "m2", x: 500, y: 300, w: 300, h: 200 },
    ]
    const bounds = computeCanvasBounds([], nodes)
    expect(bounds).toEqual({ x: 100, y: 100, w: 700, h: 400 })

    const fit = computeFitTransform(bounds, 1200, 720, 60)
    expect(fit.scale).toBeGreaterThan(0.5)
    expect(fit.scale).toBeLessThanOrEqual(1.25)
  })

  it("picks auto ports and builds valid cubic Bezier curves", () => {
    const left = { x: 0, y: 0, w: 240, h: 120 }
    const right = { x: 400, y: 20, w: 240, h: 120 }
    expect(pickAutoPorts(left, right)).toEqual({ fromSide: "right", toSide: "left" })

    const below = { x: 20, y: 320, w: 240, h: 120 }
    expect(pickAutoPorts(left, below)).toEqual({ fromSide: "bottom", toSide: "top" })

    const curve = buildEdgeCurve(left, right, {})
    expect(curve.path).toMatch(/^M 240\.0 60\.0 C /)
    expect(curve.labelPos.x).toBeCloseTo(320, 0)
    expect(curve.length).toBeGreaterThan(150)
  })

  it("resolves hybrid node variants with backward compatibility", () => {
    expect(resolveNodeVariant({ nodeType: "note", h: 108 })).toBe("note")
    expect(resolveNodeVariant({ nodeType: "module", displayMode: "nested", h: 200 })).toBe("panel")
    expect(resolveNodeVariant({ nodeType: "mirror_item", h: 108 })).toBe("pill")
    expect(resolveNodeVariant({ nodeType: "mirror_item", variant: "card", h: 88 })).toBe("card")
    expect(resolveNodeVariant({ nodeType: "wiki_document", h: 38 })).toBe("pill")
    expect(resolveNodeVariant({ nodeType: "module", displayMode: "card", variant: "pill", h: 40 })).toBe("pill")
    expect(resolveNodeVariant({ nodeType: "module", displayMode: "card", h: 48 })).toBe("pill")
    expect(resolveNodeVariant({ nodeType: "module", displayMode: "card", h: 96 })).toBe("card")
    expect(resolveNodeVariant({ nodeType: "module", displayMode: "nested", h: 200 }, "card")).toBe("card")
  })

  it("traces upstream, downstream, and bidirectional lineage across edges", () => {
    const edges: CanvasEdge[] = [
      { id: "e1", from: "a", to: "b" },
      { id: "e2", from: "b", to: "c" },
      { id: "e3", from: "c", to: "d" },
      { id: "e4", from: "x", to: "y" },
    ]
    const down = traceCanvasLineage(edges, "b", "down")
    expect([...down.nodeIds].sort()).toEqual(["b", "c", "d"])
    expect([...down.edgeIds].sort()).toEqual(["e2", "e3"])

    const up = traceCanvasLineage(edges, "c", "up")
    expect([...up.nodeIds].sort()).toEqual(["a", "b", "c"])
    expect([...up.edgeIds].sort()).toEqual(["e1", "e2"])

    const both = traceCanvasLineage(edges, "b", "both")
    expect([...both.nodeIds].sort()).toEqual(["a", "b", "c", "d"])
    expect(both.nodeIds.has("x")).toBe(false)
  })

  it("manages roaming drill-down trails without cycles or duplicates", () => {
    expect(parseCanvasTrailParam("root,mid,current,mid", "current")).toEqual(["root", "mid"])
    expect(buildNextCanvasTrail(["root"], "mid", "leaf")).toEqual(["root", "mid"])
    // Roaming back to an ancestor collapses the trail cleanly
    expect(buildNextCanvasTrail(["root", "mid"], "leaf", "root")).toEqual([])
    expect(buildNextCanvasTrail(["root", "mid"], "leaf", "mid")).toEqual(["root"])
  })

  it("indexes top-level and nested child modules for instant `/` search and exports standalone SVG", () => {
    const payload: CanvasModulePayload = {
      moduleKind: "project",
      canvas: {
        gridSize: 12,
        defaultExpandDepth: 1,
        groups: [{ id: "g1", title: "Trade Group", x: 0, y: 0, w: 600, h: 400 }],
        nodes: [
          { id: "n_pay", nodeType: "module", targetId: "m-pay", displayMode: "nested", x: 40, y: 60, w: 460, h: 280 },
        ],
        edges: [],
      },
    }
    const hydrated: CanvasHydratedResult = {
      depth: 2,
      truncated: false,
      total_resolved: 2,
      payload,
      modules: {
        "m-pay": {
          id: "m-pay",
          slug: "payment-core",
          title: "Payment Core",
          subtitle: "",
          plain: "Payment orchestration",
          folder_path: "commerce",
          status: "verified",
          source_ref: "",
          verified_at: "",
          tags: [],
          version: 1,
          stats: { childCount: 1, nestedCount: 0, edgeCount: 0, groupCount: 0, ruleCount: 0, stepCount: 0 },
          payload: {
            moduleKind: "domain",
            canvas: {
              gridSize: 12,
              defaultExpandDepth: 1,
              groups: [],
              nodes: [
                { id: "n_ch", nodeType: "module", targetId: "m-ch", displayMode: "card", x: 24, y: 24, w: 220, h: 100 },
              ],
              edges: [],
            },
          },
        },
        "m-ch": {
          id: "m-ch",
          slug: "channel-router",
          title: "Channel Router",
          subtitle: "",
          plain: "Route payment channels",
          folder_path: "commerce",
          status: "verified",
          source_ref: "",
          verified_at: "",
          tags: [],
          version: 1,
          stats: { childCount: 0, nestedCount: 0, edgeCount: 0, groupCount: 0, ruleCount: 1, stepCount: 0 },
          payload: { moduleKind: "capability" },
        },
      },
      mirror_items: {},
      wiki_docs: {},
      used_by: [],
    }

    const entries = collectCanvasSearchEntries(payload, hydrated)
    expect(entries.some((e) => e.kind === "nested_node" && e.title === "Channel Router" && e.focusNodeId === "n_pay")).toBe(true)

    const nestedFit = computeNestedPreviewLayout([], hydrated.modules["m-pay"]!.payload.canvas!.nodes, 440, 220)
    expect(nestedFit.scale).toBeGreaterThan(0.18)
    expect(nestedFit.scale).toBeLessThanOrEqual(0.85)

    const svg = buildFreeCanvasExportSvg("Trade Panorama", payload, hydrated, false)
    expect(svg).toContain("<svg")
    expect(svg).toContain("Trade Panorama")
    expect(svg).toContain("Payment Core")
  })
})
