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
        stats: { childCount: 2, nestedCount: 0, edgeCount: 0, groupCount: 0, ruleCount: 2, stepCount: 0 },
        payload: {
          moduleKind: "service",
          tone: "emerald",
          canvas: {
            gridSize: 12,
            defaultExpandDepth: 1,
            groups: [],
            nodes: [
              { id: "g-step", nodeType: "module", targetId: "m-ledger", displayMode: "card", x: 24, y: 24, w: 220, h: 40 },
              { id: "g-note", nodeType: "note", title: "Routing Policy", body: "Prefer lowest fee", x: 24, y: 80, w: 220, h: 80 },
            ],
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

  it("folds logic blocks to slim bars, attaches owned notes as block icons, and moves global notes to toolbar", () => {
    const bodyWithNotes: CanvasBody = {
      gridSize: 12,
      defaultExpandDepth: 1,
      groups: [],
      nodes: [
        { id: "n-pay", nodeType: "module", targetId: "m-pay", displayMode: "nested", x: 40, y: 40, w: 256, h: 204 },
        { id: "n-right", nodeType: "module", targetId: "m-ledger", displayMode: "card", localNote: "Local check", x: 348, y: 40, w: 240, h: 120 },
        { id: "n-global-note", nodeType: "note", title: "Global Rule", body: "Line one\nLine two", x: 40, y: 280, w: 256, h: 180 },
        { id: "n-bound-note", nodeType: "note", attachedToNodeId: "n-pay", title: "Pay Bound Note", body: "Attached directly", x: 40, y: 360, w: 220, h: 90 },
        { id: "n-edge-note", nodeType: "note", title: "Ledger Edge Note", body: "Linked by single edge", x: 640, y: 40, w: 220, h: 90 },
      ],
      edges: [
        { id: "e1", from: "n-pay", to: "n-right", label: "Settle", edgeKind: "flow" },
        { id: "e-note", from: "n-right", to: "n-edge-note", edgeKind: "async" },
      ],
    }

    const scene = computeProjectedFreeCanvas({
      rootItemId: "m-root",
      body: bodyWithNotes,
      hydrated: sampleHydrated(),
      blockExpandedMap: {},
      expandedSubcanvasIds: new Set(),
    })

    // Zero floating note nodes on the Explore canvas
    expect(scene.nodes.some((n) => n.node.nodeType === "note")).toBe(false)
    expect(scene.halos).toHaveLength(0)

    // Unattached root note moved cleanly to globalNotes
    expect(scene.globalNotes).toHaveLength(1)
    expect(scene.globalNotes[0]!.title).toBe("Global Rule")

    // Logic blocks start collapsed and carry their attached notes
    const pay = scene.nodes.find((n) => n.projId === "n-pay")!
    const right = scene.nodes.find((n) => n.projId === "n-right")!
    expect(pay.collapsed).toBe(true)
    expect(pay.hasSubcanvas).toBe(true)
    expect(pay.node.h).toBe(COLLAPSED_SUBCANVAS_H)
    expect(pay.attachedNotes.map((n) => n.title)).toContain("Pay Bound Note")

    expect(right.collapsed).toBe(true)
    expect(right.node.h).toBe(COLLAPSED_BAR_H)
    expect(right.attachedNotes.map((n) => n.title)).toEqual(["局部说明", "Ledger Edge Note"])
    // Edge pointing to attached note is omitted since the note is now an icon on `n-right`
    expect(scene.edges.some((e) => e.id === "e-note")).toBe(false)
  })

  it("expands summary cards naturally and expands sub-canvases inline while pushing right neighbors", () => {
    const scene = computeProjectedFreeCanvas({
      rootItemId: "m-root",
      body: baseBody,
      hydrated: sampleHydrated(),
      blockExpandedMap: { "n-right": true },
      expandedSubcanvasIds: new Set(["n-pay"]),
    })

    // Unattached root note moved to globalNotes, not floating on canvas
    expect(scene.globalNotes.map((n) => n.title)).toContain("Key Rule")
    expect(scene.nodes.some((n) => n.projId === "n-note")).toBe(false)

    // Expanded summary card has wide non-square dimensions
    const right = scene.nodes.find((n) => n.projId === "n-right")!
    expect(right.collapsed).toBe(false)
    expect(right.node.w).toBeGreaterThan(right.node.h * 2)

    // Sub-canvas Payment Core expanded inline with halo + 2 children + branch edge + internal edge
    expect(scene.halos).toHaveLength(1)
    const halo = scene.halos[0]!
    expect(halo.parentProjId).toBe("n-pay")
    const routerChild = scene.nodes.find((n) => n.projId === "n-pay::c-router")!
    expect(routerChild).toBeDefined()
    // Unattached note `g-note` inside hydrated child module `m-router` attaches automatically to `c-router`
    expect(routerChild.attachedNotes.map((n) => n.title)).toContain("Routing Policy")
    expect(scene.nodes.some((n) => n.projId === "n-pay::c-ledger")).toBe(true)
    expect(scene.edges.some((e) => e.origin === "branch" && e.fromProjId === "n-pay")).toBe(true)
    expect(scene.edges.some((e) => e.origin === "inline_subcanvas")).toBe(true)

    // Neighbor to the right (`n-right`) is cleanly pushed past the expanded halo without overlap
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
    expect(scene.nodes.some((n) => n.projId === "n-pay::c-router::g-step")).toBe(true)
    // Child note `g-note` does not float detached inside the 2nd-level halo; it stays attached to `c-router`
    expect(scene.nodes.some((n) => n.projId === "n-pay::c-router::g-note")).toBe(false)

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

  it("preserves visible-to-visible edges and rolls up cross-boundary edges when folding multi-branch subtrees", () => {
    const multiBranchBody: CanvasBody = {
      gridSize: 12,
      defaultExpandDepth: 1,
      groups: [],
      nodes: [
        { id: "n-hub", nodeType: "module", targetId: "m-pay", displayMode: "nested", x: 40, y: 40, w: 240, h: 40 },
        { id: "n-a", nodeType: "mirror_item", targetId: "r-a", title: "Leaf A", x: 360, y: 20, w: 220, h: 36 },
        { id: "n-b", nodeType: "mirror_item", targetId: "r-b", title: "Leaf B", x: 360, y: 76, w: 220, h: 36 },
        { id: "n-shared", nodeType: "mirror_item", targetId: "r-s", title: "Shared", x: 360, y: 132, w: 220, h: 36 },
        { id: "n-alt", nodeType: "mirror_item", targetId: "r-f", title: "Alt Feeder", x: 40, y: 132, w: 220, h: 36 },
      ],
      edges: [
        { id: "e1", from: "n-hub", to: "n-a", edgeKind: "flow" },
        { id: "e2", from: "n-hub", to: "n-b", edgeKind: "flow" },
        { id: "e3", from: "n-hub", to: "n-shared", edgeKind: "flow", label: "Shared Link" },
        { id: "e4", from: "n-alt", to: "n-shared", edgeKind: "flow" },
      ],
    }

    // Expanded by default: hub has 3 outgoing branches (2 exclusive), alt has 1 (not branch-collapsible)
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

    // Fold hub: exclusive leaves A & B hide (+2), shared leaf stays visible AND direct edge n-hub -> n-shared stays intact!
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
    expect(foldedHub.hiddenBranchCount).toBe(2)
    expect(folded.nodes.some((n) => n.projId === "n-a")).toBe(false)
    expect(folded.nodes.some((n) => n.projId === "n-b")).toBe(false)
    expect(folded.nodes.some((n) => n.projId === "n-shared")).toBe(true)
    expect(folded.edges.some((e) => e.id === "e3" && e.fromProjId === "n-hub" && e.toProjId === "n-shared")).toBe(true)
    expect(folded.edges.some((e) => e.fromProjId === "n-alt" && e.toProjId === "n-shared")).toBe(true)

    // Cross-boundary rollup: folding `nearline` hides `dw` -> `mlops`, rolling up `dw -> ctrl` onto `nearline -> ctrl`
    const cyclicBody: CanvasBody = {
      gridSize: 12,
      defaultExpandDepth: 1,
      groups: [],
      nodes: [
        { id: "ctrl", nodeType: "mirror_item", targetId: "c1", title: "Ctrl", x: 40, y: 40, w: 200, h: 38 },
        { id: "adx", nodeType: "mirror_item", targetId: "c2", title: "Adx", x: 320, y: 40, w: 200, h: 38 },
        { id: "nearline", nodeType: "mirror_item", targetId: "c3", title: "Nearline", x: 320, y: 140, w: 200, h: 38 },
        { id: "dw", nodeType: "mirror_item", targetId: "c4", title: "DW", x: 620, y: 140, w: 200, h: 38 },
        { id: "mlops", nodeType: "mirror_item", targetId: "c5", title: "MLOps", x: 900, y: 140, w: 200, h: 38 },
      ],
      edges: [
        { id: "g1", from: "ctrl", to: "adx" },
        { id: "g2", from: "adx", to: "nearline" },
        { id: "g3", from: "nearline", to: "adx", label: "RUF回流" },
        { id: "g4", from: "nearline", to: "dw", label: "S3全量" },
        { id: "g5", from: "dw", to: "ctrl", label: "预算水位控量" },
        { id: "g6", from: "dw", to: "mlops", label: "DWD供数" },
      ],
    }
    const nearlineFolded = computeProjectedFreeCanvas({
      rootItemId: "m-root",
      body: cyclicBody,
      hydrated: sampleHydrated(),
      blockExpandedMap: {},
      expandedSubcanvasIds: new Set(),
      collapsedBranchIds: new Set(["nearline"]),
    })
    expect(nearlineFolded.nodes.map((n) => n.projId).sort()).toEqual(["adx", "ctrl", "nearline"])
    // Direct edge `nearline -> adx` preserved
    expect(nearlineFolded.edges.some((e) => e.id === "g3")).toBe(true)
    // Cross-boundary edge `dw -> ctrl` rolled up onto `nearline -> ctrl`
    const rollup = nearlineFolded.edges.find(
      (e) => e.origin === "rollup" && e.fromProjId === "nearline" && e.toProjId === "ctrl",
    )
    expect(rollup).toBeDefined()
    expect(rollup!.edge.label).toBe("预算水位控量")

    // Folding multi-branch node inside an inline-expanded sub-canvas shrinks the halo cleanly
    const hyd = sampleHydrated()
    hyd.modules["m-pay"]!.payload.canvas = {
      gridSize: 12,
      defaultExpandDepth: 1,
      groups: [],
      nodes: [
        { id: "c-router", nodeType: "module", targetId: "m-router", displayMode: "card", x: 24, y: 24, w: 220, h: 40 },
        { id: "c-ledger", nodeType: "module", targetId: "m-ledger", displayMode: "card", x: 300, y: 24, w: 220, h: 40 },
        { id: "c-doc", nodeType: "wiki_document", targetId: "w-1", title: "Audit Doc", x: 300, y: 80, w: 220, h: 36 },
      ],
      edges: [
        { id: "ce1", from: "c-router", to: "c-ledger", edgeKind: "data" },
        { id: "ce2", from: "c-router", to: "c-doc", edgeKind: "async" },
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
    expect(subFolded.nodes.some((n) => n.projId === "n-pay::c-doc")).toBe(false)
    expect(subFolded.halos[0]!.w).toBeLessThan(subOpen.halos[0]!.w - 150)
  })

  it("keeps staggered same-column nodes below an expanded sub-canvas in place instead of flinging them across the halo", () => {
    const staggeredBody: CanvasBody = {
      gridSize: 12,
      defaultExpandDepth: 1,
      groups: [],
      nodes: [
        { id: "n-trk", nodeType: "module", targetId: "m-pay", displayMode: "nested", x: 984, y: 48, w: 240, h: 40 },
        { id: "n-ref1", nodeType: "wiki_document", targetId: "w1", title: "Ref 1", x: 1044, y: 120, w: 244, h: 36 },
        { id: "n-ref2", nodeType: "wiki_document", targetId: "w2", title: "Ref 2", x: 1044, y: 168, w: 244, h: 36 },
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
