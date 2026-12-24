import { describe, expect, it } from "vitest"
import type { CanvasBody, CanvasHydratedResult } from "@/types"
import {
  COLLAPSED_BAR_H,
  COLLAPSED_SUBCANVAS_H,
  computeProjectedFreeCanvas,
} from "./free-canvas-projection"
import { buildEdgeCurve, edgeLabelOverlapsAnyRect } from "./free-canvas-geometry"

function sampleHydrated(): CanvasHydratedResult {
  return {
    depth: 2,
    truncated: false,
    total_resolved: 3,
    payload: { moduleKind: "project" },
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
        stats: { childCount: 2, nestedCount: 1, edgeCount: 1, groupCount: 0, ruleCount: 1, stepCount: 0 },
        payload: {
          moduleKind: "domain",
          tone: "sky",
          canvas: {
            gridSize: 12,
            defaultExpandDepth: 1,
            groups: [],
            nodes: [
              { id: "c-router", nodeType: "module", targetId: "m-router", displayMode: "card", x: 24, y: 24, w: 220, h: 72 },
              { id: "c-ledger", nodeType: "module", targetId: "m-ledger", displayMode: "card", x: 300, y: 24, w: 220, h: 72 },
            ],
            edges: [{ id: "ce1", from: "c-router", to: "c-ledger", edgeKind: "data", label: "Post" }],
          },
        },
      },
      "m-router": {
        id: "m-router",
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
        stats: { childCount: 1, nestedCount: 0, edgeCount: 0, groupCount: 0, ruleCount: 2, stepCount: 0 },
        payload: {
          moduleKind: "service",
          tone: "emerald",
          canvas: {
            gridSize: 12,
            defaultExpandDepth: 1,
            groups: [],
            nodes: [{ id: "g-note", nodeType: "note", title: "Routing Policy", body: "Prefer lowest fee", x: 24, y: 24, w: 220, h: 80 }],
            edges: [],
          },
        },
      },
      "m-ledger": {
        id: "m-ledger",
        slug: "ledger",
        title: "Ledger",
        subtitle: "",
        plain: "Double-entry ledger",
        folder_path: "commerce",
        status: "verified",
        source_ref: "",
        verified_at: "",
        tags: [],
        version: 1,
        stats: { childCount: 0, nestedCount: 0, edgeCount: 0, groupCount: 0, ruleCount: 1, stepCount: 0 },
        payload: { moduleKind: "data", tone: "orange" },
      },
    },
    mirror_items: {},
    wiki_docs: {},
    used_by: [],
  }
}

describe("free-canvas exploration projection", () => {
  const baseBody: CanvasBody = {
    gridSize: 12,
    defaultExpandDepth: 1,
    groups: [],
    nodes: [
      { id: "n-pay", nodeType: "module", targetId: "m-pay", displayMode: "nested", x: 40, y: 40, w: 256, h: 204 },
      { id: "n-right", nodeType: "module", targetId: "m-ledger", displayMode: "card", x: 348, y: 40, w: 240, h: 120 },
      { id: "n-note", nodeType: "note", title: "Key Rule", body: "Line one\nLine two\nLine three", x: 40, y: 280, w: 256, h: 180 },
    ],
    edges: [{ id: "e1", from: "n-pay", to: "n-right", label: "Settle", edgeKind: "flow" }],
  }

  it("folds all collapsible blocks to slim title bars by default", () => {
    const scene = computeProjectedFreeCanvas({
      rootItemId: "m-root",
      body: baseBody,
      hydrated: sampleHydrated(),
      blockExpandedMap: {},
      expandedSubcanvasIds: new Set(),
    })

    expect(scene.halos).toHaveLength(0)
    const pay = scene.nodes.find((n) => n.projId === "n-pay")!
    const right = scene.nodes.find((n) => n.projId === "n-right")!
    const note = scene.nodes.find((n) => n.projId === "n-note")!

    expect(pay.collapsed).toBe(true)
    expect(pay.hasSubcanvas).toBe(true)
    expect(pay.node.h).toBe(COLLAPSED_SUBCANVAS_H)

    expect(right.collapsed).toBe(true)
    expect(right.node.h).toBe(COLLAPSED_BAR_H)

    expect(note.collapsed).toBe(true)
    expect(note.node.h).toBe(COLLAPSED_BAR_H)
    // Legacy 240px dead gap between y=40 and y=280 is gently compressed
    expect(note.node.y - (pay.node.y + pay.node.h)).toBeLessThanOrEqual(48)
  })

  it("expands notes naturally (wide non-square) and expands sub-canvases inline while pushing right neighbors", () => {
    const scene = computeProjectedFreeCanvas({
      rootItemId: "m-root",
      body: baseBody,
      hydrated: sampleHydrated(),
      blockExpandedMap: { "n-note": true },
      expandedSubcanvasIds: new Set(["n-pay"]),
    })

    const note = scene.nodes.find((n) => n.projId === "n-note")!
    expect(note.collapsed).toBe(false)
    expect(note.node.w).toBeGreaterThan(note.node.h * 1.5)

    // Sub-canvas Payment Core expanded inline with halo + 2 children + branch edge + internal edge
    expect(scene.halos).toHaveLength(1)
    const halo = scene.halos[0]!
    expect(halo.parentProjId).toBe("n-pay")
    expect(scene.nodes.some((n) => n.projId === "n-pay::c-router")).toBe(true)
    expect(scene.nodes.some((n) => n.projId === "n-pay::c-ledger")).toBe(true)
    expect(scene.edges.some((e) => e.origin === "branch" && e.fromProjId === "n-pay")).toBe(true)
    expect(scene.edges.some((e) => e.origin === "inline_subcanvas")).toBe(true)

    // Neighbor to the right (`n-right`) is cleanly pushed past the expanded halo without overlap
    const right = scene.nodes.find((n) => n.projId === "n-right")!
    expect(right.node.x).toBeGreaterThanOrEqual(halo.x + halo.w + 40)
  })

  it("supports multi-level recursive inline sub-canvas expansion and prevents cycles", () => {
    const scene = computeProjectedFreeCanvas({
      rootItemId: "m-root",
      body: baseBody,
      hydrated: sampleHydrated(),
      blockExpandedMap: {},
      expandedSubcanvasIds: new Set(["n-pay", "n-pay::c-router"]),
    })

    expect(scene.halos).toHaveLength(2)
    expect(scene.nodes.some((n) => n.projId === "n-pay::c-router::g-note")).toBe(true)

    // Cycle safety: self-referencing root module never recurses infinitely
    const cyclic = computeProjectedFreeCanvas({
      rootItemId: "m-pay",
      body: baseBody,
      hydrated: sampleHydrated(),
      blockExpandedMap: {},
      expandedSubcanvasIds: new Set(["n-pay"]),
    })
    expect(cyclic.halos).toHaveLength(0)
  })

  it("detours long edges around blocking nodes and detects edge label overlaps", () => {
    const left = { x: 0, y: 100, w: 200, h: 40 }
    const middle = { x: 260, y: 95, w: 200, h: 50 }
    const right = { x: 520, y: 100, w: 200, h: 40 }

    const straight = buildEdgeCurve(left, right, {})
    const detoured = buildEdgeCurve(left, right, {}, [left, middle, right])
    expect(Math.abs(detoured.labelPos.y - 120)).toBeGreaterThan(20)
    expect(edgeLabelOverlapsAnyRect(straight.labelPos, "Blocked Label", [middle])).toBe(true)
    expect(edgeLabelOverlapsAnyRect(detoured.labelPos, "Clear Label", [middle])).toBe(false)
  })
})
