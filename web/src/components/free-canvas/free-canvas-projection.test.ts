import { describe, expect, it } from "vitest"
import type { CanvasBody, CanvasHydratedResult } from "@/types"
import {
  COLLAPSED_BAR_H,
  COLLAPSED_SUBCANVAS_H,
  computeProjectedFreeCanvas,
} from "./free-canvas-projection"
import {
  buildEdgeCurve,
  buildRoutedEdgeCurves,
  edgeLabelOverlapsAnyRect,
} from "./free-canvas-geometry"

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

  it("supports multi-branch downstream folding on root DAGs, cyclic graphs, and inside expanded sub-canvases", () => {
    const multiBranchBody: CanvasBody = {
      gridSize: 12,
      defaultExpandDepth: 1,
      groups: [],
      nodes: [
        { id: "n-hub", nodeType: "module", targetId: "m-pay", displayMode: "nested", x: 40, y: 40, w: 240, h: 40 },
        { id: "n-a", nodeType: "note", title: "Leaf A", body: "A", x: 360, y: 20, w: 220, h: 38 },
        { id: "n-b", nodeType: "note", title: "Leaf B", body: "B", x: 360, y: 76, w: 220, h: 38 },
        { id: "n-shared", nodeType: "note", title: "Shared", body: "S", x: 360, y: 132, w: 220, h: 38 },
        { id: "n-alt", nodeType: "note", title: "Alt Feeder", body: "F", x: 40, y: 132, w: 220, h: 38 },
      ],
      edges: [
        { id: "e1", from: "n-hub", to: "n-a", edgeKind: "flow" },
        { id: "e2", from: "n-hub", to: "n-b", edgeKind: "flow" },
        { id: "e3", from: "n-hub", to: "n-shared", edgeKind: "flow" },
        { id: "e4", from: "n-alt", to: "n-shared", edgeKind: "flow" },
      ],
    }

    // Expanded by default: hub has 3 outgoing branches, alt has 1 (not branch-collapsible)
    const open = computeProjectedFreeCanvas({
      rootItemId: "m-root",
      body: multiBranchBody,
      hydrated: sampleHydrated(),
      blockExpandedMap: {},
      expandedSubcanvasIds: new Set(),
      collapsedBranchIds: new Set(),
    })
    const openHub = open.nodes.find((n) => n.projId === "n-hub")!
    const openAlt = open.nodes.find((n) => n.projId === "n-alt")!
    expect(openHub.branchCollapsible).toBe(true)
    expect(openHub.branchCount).toBe(3)
    expect(openHub.branchCollapsed).toBe(false)
    expect(openAlt.branchCollapsible).toBe(false)

    // Fold hub's downstream branches: exclusive leaves A & B hide, shared leaf stays visible via Alt Feeder
    const folded = computeProjectedFreeCanvas({
      rootItemId: "m-root",
      body: multiBranchBody,
      hydrated: sampleHydrated(),
      blockExpandedMap: {},
      expandedSubcanvasIds: new Set(),
      collapsedBranchIds: new Set(["n-hub"]),
    })
    const foldedHub = folded.nodes.find((n) => n.projId === "n-hub")!
    expect(foldedHub.branchCollapsed).toBe(true)
    expect(foldedHub.hiddenBranchCount).toBe(3)
    expect(folded.nodes.some((n) => n.projId === "n-a")).toBe(false)
    expect(folded.nodes.some((n) => n.projId === "n-b")).toBe(false)
    expect(folded.nodes.some((n) => n.projId === "n-shared")).toBe(true)
    expect(folded.edges.some((e) => e.fromProjId === "n-hub")).toBe(false)
    expect(folded.edges.some((e) => e.fromProjId === "n-alt" && e.toProjId === "n-shared")).toBe(true)

    // Cyclic feedback graph retains its leftmost root when a sibling hub's branches are folded
    const cyclicBody: CanvasBody = {
      gridSize: 12,
      defaultExpandDepth: 1,
      groups: [],
      nodes: [
        { id: "c1", nodeType: "note", title: "Ctrl", body: "", x: 40, y: 40, w: 200, h: 38 },
        { id: "c2", nodeType: "note", title: "Adx", body: "", x: 320, y: 40, w: 200, h: 38 },
        { id: "inf", nodeType: "note", title: "Infra", body: "", x: 320, y: 140, w: 200, h: 38 },
        { id: "r1", nodeType: "note", title: "Ref 1", body: "", x: 620, y: 120, w: 200, h: 38 },
        { id: "r2", nodeType: "note", title: "Ref 2", body: "", x: 620, y: 176, w: 200, h: 38 },
      ],
      edges: [
        { id: "cy1", from: "c1", to: "c2" },
        { id: "cy2", from: "c2", to: "c1" },
        { id: "ir1", from: "inf", to: "r1" },
        { id: "ir2", from: "inf", to: "r2" },
      ],
    }
    const cyclicFolded = computeProjectedFreeCanvas({
      rootItemId: "m-root",
      body: cyclicBody,
      hydrated: sampleHydrated(),
      blockExpandedMap: {},
      expandedSubcanvasIds: new Set(),
      collapsedBranchIds: new Set(["inf"]),
    })
    expect(cyclicFolded.nodes.map((n) => n.projId).sort()).toEqual(["c1", "c2", "inf"])

    // Folding multi-branch node inside an inline-expanded sub-canvas shrinks the halo cleanly
    const hyd = sampleHydrated()
    hyd.modules["m-pay"]!.payload.canvas = {
      gridSize: 12,
      defaultExpandDepth: 1,
      groups: [],
      nodes: [
        { id: "c-router", nodeType: "module", targetId: "m-router", displayMode: "card", x: 24, y: 24, w: 220, h: 40 },
        { id: "c-ledger", nodeType: "module", targetId: "m-ledger", displayMode: "card", x: 300, y: 24, w: 220, h: 40 },
        { id: "c-audit", nodeType: "note", title: "Audit", body: "Log", x: 300, y: 80, w: 220, h: 38 },
      ],
      edges: [
        { id: "ce1", from: "c-router", to: "c-ledger", edgeKind: "data" },
        { id: "ce2", from: "c-router", to: "c-audit", edgeKind: "async" },
      ],
    }
    const subOpen = computeProjectedFreeCanvas({
      rootItemId: "m-root",
      body: baseBody,
      hydrated: hyd,
      blockExpandedMap: {},
      expandedSubcanvasIds: new Set(["n-pay"]),
    })
    const subFolded = computeProjectedFreeCanvas({
      rootItemId: "m-root",
      body: baseBody,
      hydrated: hyd,
      blockExpandedMap: {},
      expandedSubcanvasIds: new Set(["n-pay"]),
      collapsedBranchIds: new Set(["n-pay::c-router"]),
    })
    expect(subFolded.nodes.some((n) => n.projId === "n-pay::c-ledger")).toBe(false)
    expect(subFolded.nodes.some((n) => n.projId === "n-pay::c-audit")).toBe(false)
    expect(subFolded.halos[0]!.w).toBeLessThan(subOpen.halos[0]!.w - 150)
  })

  it("keeps staggered same-column nodes below an expanded sub-canvas in place instead of flinging them across the halo", () => {
    const staggeredBody: CanvasBody = {
      gridSize: 12,
      defaultExpandDepth: 1,
      groups: [],
      nodes: [
        { id: "n-trk", nodeType: "module", targetId: "m-pay", displayMode: "nested", x: 984, y: 48, w: 240, h: 40 },
        { id: "n-ref1", nodeType: "note", title: "Ref 1", body: "", x: 1044, y: 120, w: 244, h: 36 },
        { id: "n-ref2", nodeType: "note", title: "Ref 2", body: "", x: 1044, y: 168, w: 244, h: 36 },
      ],
      edges: [],
    }
    const scene = computeProjectedFreeCanvas({
      rootItemId: "m-root",
      body: staggeredBody,
      hydrated: sampleHydrated(),
      blockExpandedMap: {},
      expandedSubcanvasIds: new Set(["n-trk"]),
    })
    const halo = scene.halos[0]!
    const ref1 = scene.nodes.find((n) => n.projId === "n-ref1")!
    expect(ref1.node.x).toBe(1044)
    expect(halo.x).toBeGreaterThanOrEqual(ref1.node.x + ref1.node.w)
  })

  it("bundles forward fan-out on a shared stem, spreads fan-in targets, and routes blocked edges in separate lanes", () => {
    const src = { x: 0, y: 100, w: 200, h: 40 }
    const t1 = { x: 320, y: 20, w: 200, h: 40 }
    const t2 = { x: 320, y: 100, w: 200, h: 40 }
    const t3 = { x: 320, y: 180, w: 200, h: 40 }
    const bundled = buildRoutedEdgeCurves([
      { id: "b1", fromId: "s", toId: "t1", fromRect: src, toRect: t1, edge: {}, bundleScope: "root" },
      { id: "b2", fromId: "s", toId: "t2", fromRect: src, toRect: t2, edge: {}, bundleScope: "root" },
      { id: "b3", fromId: "s", toId: "t3", fromRect: src, toRect: t3, edge: {}, bundleScope: "root" },
    ])
    // All 3 leave the same right-center stem before splitting
    expect(bundled.get("b1")!.path).toMatch(/^M 200\.0 120\.0 L 236\.0 120\.0 C /)
    expect(bundled.get("b3")!.path).toMatch(/^M 200\.0 120\.0 L 236\.0 120\.0 C /)

    // Convergent fan-in targets receive strictly distinct y anchors
    const fanIn = buildRoutedEdgeCurves([
      { id: "i1", fromId: "s1", toId: "dst", fromRect: { x: 0, y: 20, w: 200, h: 40 }, toRect: t2, edge: {} },
      { id: "i2", fromId: "s2", toId: "dst", fromRect: { x: 0, y: 180, w: 200, h: 40 }, toRect: t2, edge: {} },
    ])
    expect(fanIn.get("i1")!.end.y).toBeLessThan(fanIn.get("i2")!.end.y - 4)

    // Multiple edges blocked by a large halo detour outside it on distinct parallel lanes
    const halo = { x: 260, y: 40, w: 340, h: 200 }
    const left1 = { x: 0, y: 110, w: 200, h: 40 }
    const left2 = { x: 0, y: 160, w: 200, h: 40 }
    const right1 = { x: 660, y: 110, w: 200, h: 40 }
    const right2 = { x: 660, y: 160, w: 200, h: 40 }
    const detours = buildRoutedEdgeCurves([
      { id: "d1", fromId: "l1", toId: "r1", fromRect: left1, toRect: right1, edge: {}, obstacles: [halo] },
      { id: "d2", fromId: "l2", toId: "r2", fromRect: left2, toRect: right2, edge: {}, obstacles: [halo] },
    ])
    const y1 = detours.get("d1")!.labelPos.y
    const y2 = detours.get("d2")!.labelPos.y
    expect(y1 < halo.y || y1 > halo.y + halo.h).toBe(true)
    expect(y2 < halo.y || y2 > halo.y + halo.h).toBe(true)
    expect(Math.abs(y1 - y2)).toBeGreaterThanOrEqual(10)
  })
})
