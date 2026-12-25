import { describe, expect, it } from "vitest";
import {
  MAX_CANVAS_HYDRATE_ITEMS,
  collectCanvasPayloadRefs,
  detectCanvasNestingCycle,
  evaluateMirrorItemFolderPlacement,
  extractDerivedLinksFromCanvasPayload,
  extractNestedModuleTargets,
  hydrateCanvasItem,
  layoutCanvasPayload,
  needsCanvasAutoLayout,
  validateCanvasPayload,
  type CanvasModulePayload,
} from "./index.js";
import type { MirrorItem } from "../store/types.js";

function makeCanvasItem(
  id: string,
  slug: string,
  title: string,
  payload: CanvasModulePayload,
  folderPath = "commerce",
): MirrorItem {
  return {
    id,
    space_id: "default",
    category: "canvas",
    folder_path: folderPath,
    slug,
    title,
    subtitle: "",
    plain: `${title} plain summary`,
    aliases: [],
    source_ref: "",
    status: "verified",
    verified_at: "2026-12-24",
    tags: [],
    parent_flow_id: null,
    sort_order: 0,
    payload: payload as unknown as Record<string, unknown>,
    markdown_body: "",
    version: 1,
    created_at: "2026-12-24T00:00:00Z",
    updated_at: "2026-12-24T00:00:00Z",
  };
}

describe("canvas validator & cycle detection", () => {
  it("accepts atomic business module with logic only (no canvas nodes required)", () => {
    const res = validateCanvasPayload({
      moduleKind: "rule",
      owner: "risk-team",
      logic: {
        summary: "Evaluate order risk before payment capture.",
        triggers: ["OrderSubmitted"],
        inputs: "OrderDraft + UserProfile",
        outputs: "RiskDecision (PASS | REVIEW | REJECT)",
        rules: [
          {
            id: "r1",
            title: "High value review",
            condition: "amount > 50000",
            action: "Route to manual review queue",
            severity: "guard",
          },
        ],
      },
    });
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.stats.rules).toBe(1);
    expect(res.stats.nodes).toBe(0);

    const attachedNotePayload = {
      moduleKind: "domain" as const,
      canvas: {
        nodes: [
          { id: "n1", nodeType: "module" as const, targetSlug: "order-entry", x: 24, y: 24, w: 220, h: 40 },
          { id: "note1", nodeType: "note" as const, attachedToNodeId: "n1", title: "Guard", body: "Keep idempotent", x: 24, y: 84, w: 220, h: 64 },
        ],
        edges: [],
      },
    };
    const attachedNoteRes = validateCanvasPayload(attachedNotePayload);
    expect(attachedNoteRes.valid).toBe(true);
    const laidOutAttached = layoutCanvasPayload(attachedNotePayload, true);
    expect(laidOutAttached.canvas?.nodes.find((n) => n.id === "note1")?.attachedToNodeId).toBe("n1");
  });

  it("rejects self-reference, unknown edge endpoints, duplicate IDs, and plaintext secrets", () => {
    const res = validateCanvasPayload(
      {
        moduleKind: "domain",
        logic: {
          pseudocode: 'api_key = "sk-1234567890abcdefghijklmnop"',
        },
        canvas: {
          gridSize: 12,
          defaultExpandDepth: 1,
          groups: [],
          nodes: [
            {
              id: "n1",
              nodeType: "module",
              targetId: "mod-self",
              displayMode: "nested",
              x: 0,
              y: 0,
              w: 320,
              h: 200,
            },
            {
              id: "n1",
              nodeType: "module",
              targetSlug: "self-slug",
              displayMode: "card",
              x: 400,
              y: 0,
              w: 240,
              h: 120,
            },
          ],
          edges: [{ id: "e1", from: "n1", to: "missing-node" }],
        },
      },
      { selfId: "mod-self", selfSlug: "self-slug" },
    );
    expect(res.valid).toBe(false);
    const codes = res.errors.map((e) => e.code);
    expect(codes).toContain("CANVAS_SELF_REFERENCE");
    expect(codes).toContain("CANVAS_DUPLICATE_NODE_ID");
    expect(codes).toContain("CANVAS_UNKNOWN_EDGE_ENDPOINT");
    expect(codes).toContain("SECRET_LEAK");
  });

  it("detects direct and indirect nested cycles and returns human-readable cycle path", () => {
    const cycle = detectCanvasNestingCycle([
      { key: "a", label: "Order (order)", nestedTargets: ["b"] },
      { key: "b", label: "Payment (payment)", nestedTargets: ["c"] },
      { key: "c", label: "Settlement (settlement)", nestedTargets: ["a"] },
    ]);
    expect(cycle).toEqual([
      "Order (order)",
      "Payment (payment)",
      "Settlement (settlement)",
      "Order (order)",
    ]);

    const acyclic = detectCanvasNestingCycle([
      { key: "root", label: "Root", nestedTargets: ["a", "b"] },
      { key: "a", label: "A", nestedTargets: ["shared"] },
      { key: "b", label: "B", nestedTargets: ["shared"] },
      { key: "shared", label: "Shared", nestedTargets: [] },
    ]);
    expect(acyclic).toBeNull();
  });

  it("extracts only nested module targets for cycle checks while allowing card references", () => {
    const targets = extractNestedModuleTargets({
      moduleKind: "domain",
      canvas: {
        gridSize: 12,
        defaultExpandDepth: 1,
        groups: [],
        nodes: [
          { id: "n1", nodeType: "module", targetId: "m1", displayMode: "nested", x: 0, y: 0, w: 400, h: 260 },
          { id: "n2", nodeType: "module", targetId: "m2", displayMode: "card", x: 460, y: 0, w: 260, h: 120 },
        ],
        edges: [],
      },
    });
    expect(targets).toEqual(["m1"]);
  });
});

describe("canvas auto-layout", () => {
  it("materializes deterministic 12px-snapped coordinates with group enclosures and nested sizing", () => {
    const logical = {
      moduleKind: "project",
      canvas: {
        groups: [{ id: "g1", title: "Core Trade" }],
        nodes: [
          { id: "intake", nodeType: "module", targetSlug: "order-intake", displayMode: "card", parentGroupId: "g1" },
          { id: "pay", nodeType: "module", targetSlug: "payment-core", displayMode: "nested", parentGroupId: "g1" },
          { id: "ext", nodeType: "note", title: "External Settlement", body: "Async T+1 clearing" },
        ],
        edges: [
          { id: "e1", from: "intake", to: "pay", edgeKind: "sync", label: "Authorize" },
          { id: "e2", from: "pay", to: "ext", edgeKind: "async", label: "Settle" },
        ],
      },
    };
    expect(needsCanvasAutoLayout(logical)).toBe(true);
    const laidOut = layoutCanvasPayload(logical);
    expect(needsCanvasAutoLayout(laidOut)).toBe(false);
    expect(laidOut.canvas?.groups).toHaveLength(1);
    const g1 = laidOut.canvas!.groups[0]!;
    const intake = laidOut.canvas!.nodes.find((n) => n.id === "intake")!;
    const pay = laidOut.canvas!.nodes.find((n) => n.id === "pay")!;
    // Nested module gets larger default container than card
    expect(pay.w).toBeGreaterThan(intake.w);
    expect(pay.h).toBeGreaterThan(intake.h);
    // Topological order puts pay to the right of intake inside g1
    expect(pay.x).toBeGreaterThan(intake.x);
    // Group box strictly encloses its members
    expect(intake.x).toBeGreaterThanOrEqual(g1.x);
    expect(pay.x + pay.w).toBeLessThanOrEqual(g1.x + g1.w);
    expect(pay.y + pay.h).toBeLessThanOrEqual(g1.y + g1.h);
    // 12px grid snapped
    expect(intake.x % 12).toBe(0);
    expect(pay.x % 12).toBe(0);
    // Compact sizing keeps cards & nested panels lightweight
    expect(intake.w).toBeLessThanOrEqual(228);
    expect(intake.h).toBeLessThanOrEqual(84);
    expect(pay.w).toBeLessThanOrEqual(276);
  });

  it("supports slim mind-map pill nodes (h>=32), slim document chips, and vertically centered fan-out", () => {
    const logical = {
      moduleKind: "domain",
      canvas: {
        layoutMode: "mindmap",
        nodes: [
          { id: "root", nodeType: "module", targetSlug: "root-mod", variant: "pill" },
          { id: "b1", nodeType: "module", targetSlug: "branch-1", variant: "pill" },
          { id: "b2", nodeType: "module", targetSlug: "branch-2", variant: "pill" },
          { id: "doc1", nodeType: "wiki_document", targetId: "doc-1" },
          { id: "note1", nodeType: "note", title: "Tip", body: "Compact note", defaultCollapsed: true },
        ],
        edges: [
          { id: "e1", from: "root", to: "b1", edgeKind: "flow" },
          { id: "e2", from: "root", to: "b2", edgeKind: "flow" },
          { id: "e3", from: "b1", to: "doc1", edgeKind: "data" },
          { id: "e4", from: "b2", to: "note1", edgeKind: "control", dashed: true },
        ],
      },
    };
    const laidOut = layoutCanvasPayload(logical);
    const val = validateCanvasPayload(laidOut);
    expect(val.valid).toBe(true);
    const root = laidOut.canvas!.nodes.find((n) => n.id === "root")!;
    const b1 = laidOut.canvas!.nodes.find((n) => n.id === "b1")!;
    const b2 = laidOut.canvas!.nodes.find((n) => n.id === "b2")!;
    const doc1 = laidOut.canvas!.nodes.find((n) => n.id === "doc1")!;
    const note1 = laidOut.canvas!.nodes.find((n) => n.id === "note1")!;
    expect(root.h).toBeLessThanOrEqual(48);
    expect(doc1.h).toBeLessThanOrEqual(48);
    expect(note1.w).toBeGreaterThan(note1.h * 2);
    expect(note1.defaultCollapsed).toBe(true);
    expect(b1.x).toBeGreaterThan(root.x);
    expect(doc1.x).toBeGreaterThan(b1.x);
    expect(b2.y).toBeGreaterThanOrEqual(b1.y + b1.h);
  });
});

describe("canvas hydration, derived links & placement policy", () => {
  it("hydrates nested modules recursively up to clamped depth and extracts derived links", async () => {
    const leaf = makeCanvasItem("m-leaf", "channel-router", "Channel Router", {
      moduleKind: "service",
      logic: { summary: "Selects optimal payment channel" },
    });
    const mid = makeCanvasItem("m-mid", "payment-core", "Payment Core", {
      moduleKind: "domain",
      canvas: {
        gridSize: 12,
        defaultExpandDepth: 1,
        groups: [],
        nodes: [
          { id: "n-leaf", nodeType: "module", targetSlug: "channel-router", displayMode: "nested", x: 60, y: 60, w: 360, h: 220 },
        ],
        edges: [],
      },
    });
    const root = makeCanvasItem("m-root", "commerce-panorama", "Commerce Panorama", {
      moduleKind: "project",
      canvas: {
        gridSize: 12,
        defaultExpandDepth: 2,
        groups: [],
        nodes: [
          { id: "n-mid", nodeType: "module", targetId: "m-mid", displayMode: "nested", x: 60, y: 60, w: 480, h: 300, roleLabel: "Checkout Pay" },
          { id: "n-dict", nodeType: "mirror_item", targetId: "e-order", targetCategory: "entities", x: 600, y: 60, w: 240, h: 108 },
        ],
        edges: [{ id: "e1", from: "n-mid", to: "n-dict", edgeKind: "data", label: "Updates" }],
      },
    });
    const entityItem: MirrorItem = {
      ...leaf,
      id: "e-order",
      category: "entities",
      slug: "order-record",
      title: "OrderRecord",
      payload: { kind: "domain", storage: [], fields: [] },
    };

    const byId = new Map<string, MirrorItem>([
      [leaf.id, leaf],
      [mid.id, mid],
      [root.id, root],
      [entityItem.id, entityItem],
    ]);
    const bySlug = new Map<string, MirrorItem>([
      [`canvas/${leaf.slug}`, leaf],
      [`canvas/${mid.slug}`, mid],
      [`canvas/${root.slug}`, root],
    ]);

    const hydrated = await hydrateCanvasItem(
      root,
      {
        batchGetMirrorItems: async (ids) => ids.map((id) => byId.get(id)).filter((x): x is MirrorItem => Boolean(x)),
        getMirrorItemBySlug: async (cat, slug) => bySlug.get(`${cat}/${slug}`) ?? null,
      },
      { depth: 99 }, // clamped to 4
    );

    expect(hydrated.depth).toBe(4);
    expect(hydrated.truncated).toBe(false);
    expect(hydrated.modules["m-mid"]?.title).toBe("Payment Core");
    expect(hydrated.modules["m-leaf"]?.title).toBe("Channel Router");
    expect(hydrated.modules["m-mid"]?.payload.canvas?.nodes[0]?.targetId).toBe("m-leaf");
    expect(hydrated.mirror_items["e-order"]?.title).toBe("OrderRecord");

    const links = extractDerivedLinksFromCanvasPayload(root.payload as CanvasModulePayload);
    expect(links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target_type: "mirror_item", target_id: "m-mid", relation: "nests_module" }),
        expect.objectContaining({ target_type: "mirror_item", target_id: "e-order", relation: "uses_entity" }),
      ]),
    );
    expect(collectCanvasPayloadRefs(root.payload as CanvasModulePayload).moduleIds).toEqual(["m-mid"]);
  });

  it("caps hydration fan-out at MAX_CANVAS_HYDRATE_ITEMS and sets truncated=true", async () => {
    const manyNodes = Array.from({ length: MAX_CANVAS_HYDRATE_ITEMS + 25 }, (_, i) => ({
      id: `n-${i}`,
      nodeType: "module" as const,
      targetId: `m-${i}`,
      displayMode: "card" as const,
      x: i * 12,
      y: 0,
      w: 240,
      h: 120,
    }));
    const root = makeCanvasItem("m-root", "huge-root", "Huge Root", {
      moduleKind: "project",
      canvas: { gridSize: 12, defaultExpandDepth: 1, groups: [], nodes: manyNodes, edges: [] },
    });
    const byId = new Map<string, MirrorItem>(
      manyNodes.map((n) => [n.targetId!, makeCanvasItem(n.targetId!, n.targetId!, n.targetId!, { moduleKind: "capability" })]),
    );
    const hydrated = await hydrateCanvasItem(root, {
      batchGetMirrorItems: async (ids) => ids.map((id) => byId.get(id)).filter((x): x is MirrorItem => Boolean(x)),
    });
    expect(hydrated.truncated).toBe(true);
    expect(hydrated.total_resolved).toBe(MAX_CANVAS_HYDRATE_ITEMS);
  });

  it("allows empty folder_path for canvas root entries under enforce while rejecting unregistered folders", async () => {
    const rootPlacement = await evaluateMirrorItemFolderPlacement(null, {
      category: "canvas",
      folderPath: "",
      modeOverride: "enforce",
      knownFolders: [{ category: "canvas", path: "project-a", display_name: "项目 A" }],
    });
    expect(rootPlacement.folderPath).toBe("");

    const validGrouped = await evaluateMirrorItemFolderPlacement(null, {
      category: "canvas",
      folderPath: "project-a",
      modeOverride: "enforce",
      knownFolders: [{ category: "canvas", path: "project-a", display_name: "项目 A" }],
    });
    expect(validGrouped.folderPath).toBe("project-a");

    await expect(
      evaluateMirrorItemFolderPlacement(null, {
        category: "canvas",
        folderPath: "unregistered-project",
        modeOverride: "enforce",
        knownFolders: [{ category: "canvas", path: "project-a", display_name: "项目 A" }],
      }),
    ).rejects.toThrow(/not registered under enforce policy/);
  });
});
