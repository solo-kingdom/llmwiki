import { describe, expect, it } from "vitest";
import {
  hasLaneDetail,
  importFlowAtlasSpec,
  laneBadgeRect,
  layoutAtlasSpec,
  needsAutoLayout,
  rectContains,
  rectsOverlap,
  validateFlowAtlasSpec,
  type FlowImportStore,
} from "./index.js";
import type { MirrorFolderWithCounts, MirrorItem } from "../store/types.js";

function buildLogicalFlowSpec() {
  return {
    meta: {
      title: "Checkout Payment Flow",
      subtitle: "End-to-end order to settlement",
      diagramType: "flow" as const,
      mode: "standard" as const,
    },
    spine: [
      { title: "1. Intake", sub: "Validate & create order", lane: "lane_intake" },
      { title: "2. Settlement", sub: "Charge & ledger write", lane: "lane_pay" },
    ],
    lanes: [
      { id: "lane_intake", label: "Order Intake", shortLabel: "Intake" },
      { id: "lane_pay", label: "Payment & Ledger", shortLabel: "Payment" },
    ],
    services: [
      { id: "svc_order", name: "order-service", nodes: ["OrderApi", "OrderValidator"] },
      { id: "svc_pay", name: "payment-service", nodes: ["PaymentGateway", "LedgerWriter"] },
    ],
    nodes: [
      {
        id: "OrderApi",
        entity: "OrderApi",
        name: "Order Ingress",
        subtitle: "HTTP POST /orders",
        kind: "process" as const,
        lane: "lane_intake",
        col: 0,
        tier: "main" as const,
        milestone: true,
        plain: "Receives checkout submissions and validates payload shape.",
        inputs: "HTTP checkout payload",
        outputs: "Normalized OrderRecord",
        flow: [{ depth: 0, text: "Validate order payload and assign OrderId" }],
      },
      {
        id: "OrderValidator",
        entity: "OrderValidator",
        name: "Inventory & Risk Check",
        subtitle: "Stock lock + fraud",
        kind: "process" as const,
        lane: "lane_intake",
        col: 1,
        tier: "main" as const,
        plain: "Reserves stock and runs fraud rules.",
      },
      {
        id: "PaymentGateway",
        entity: "PaymentGateway",
        name: "Payment Capture",
        subtitle: "PSP authorization",
        kind: "process" as const,
        lane: "lane_pay",
        col: 0,
        tier: "main" as const,
        milestone: true,
        plain: "Captures payment from external PSP.",
        inputs: "PaymentIntent",
        outputs: "PSP capture receipt",
        flow: [{ depth: 0, text: "Submit capture request to PSP and record receipt" }],
      },
      {
        id: "LedgerWriter",
        entity: "LedgerWriter",
        name: "Double-Entry Ledger",
        subtitle: "Append journal rows",
        kind: "hub" as const,
        lane: "lane_pay",
        col: 1,
        tier: "main" as const,
        plain: "Persists immutable settlement ledger entries.",
      },
    ],
    edges: [
      { id: "e1", from: "OrderApi", to: "OrderValidator", plain: "Passes normalized order" },
      { id: "e2", from: "OrderValidator", to: "PaymentGateway", label: "PaymentIntent", plain: "Initiates capture" },
      { id: "e3", from: "PaymentGateway", to: "LedgerWriter", plain: "Writes settlement record" },
    ],
    concepts: [
      {
        id: "ent_order",
        cat: "entity",
        name: "OrderRecord",
        plain: "Canonical checkout order record.",
        nodes: ["OrderApi", "OrderValidator"],
        desc: "Order aggregate persisted before payment capture.",
      },
    ],
  };
}

function buildLogicalArchSpec() {
  return {
    meta: {
      title: "Distributed Commerce System Architecture",
      subtitle: "Control Plane x Online / Nearline / Offline Layers x Shared Infra",
      diagramType: "architecture" as const,
      mode: "standard" as const,
    },
    lanes: [
      // Left sidebar spanning Online (band 0) and Nearline (band 1)
      {
        id: "zone_control",
        label: "Control Plane",
        shortLabel: "Control",
        subtitle: "Admin & Sync",
        role: "zone" as const,
        band: 0,
        col: 0,
        rowSpan: 2,
        direction: "vertical" as const,
        bg: "#f5f3ff",
        border: "#c4b5fd",
        badgeBg: "#ede9fe",
        badgeFg: "#5b21b6",
      },
      // Band 0, col 1: Online Layer containing 2 side-by-side domain zones
      {
        id: "layer_online",
        label: "Online Layer (ms)",
        shortLabel: "Online",
        subtitle: "Low-latency request serving",
        role: "layer" as const,
        band: 0,
        col: 1,
        direction: "horizontal" as const,
        bg: "#eff6ff",
        border: "#93c5fd",
        badgeBg: "#dbeafe",
        badgeFg: "#1d4ed8",
      },
      {
        id: "zone_edge",
        label: "Edge & Gateway Domain",
        shortLabel: "Edge",
        role: "zone" as const,
        parent: "layer_online",
        col: 0,
        bg: "#ffffff",
        border: "#bfdbfe",
      },
      {
        id: "zone_core",
        label: "Core Engine Domain",
        shortLabel: "Engine",
        role: "zone" as const,
        parent: "layer_online",
        col: 1,
        bg: "#ffffff",
        border: "#86efac",
      },
      // Band 1, col 1: Nearline Layer
      {
        id: "layer_nearline",
        label: "Nearline Layer (sec)",
        shortLabel: "Nearline",
        subtitle: "Streaming & real-time state",
        role: "layer" as const,
        band: 1,
        col: 1,
        direction: "horizontal" as const,
        bg: "#fff7ed",
        border: "#fdba74",
        badgeBg: "#ffedd5",
        badgeFg: "#c2410c",
      },
      // Band 2: Full-width Offline Layer containing 2 zones
      {
        id: "layer_offline",
        label: "Offline Warehouse & ML Layer (hr/day)",
        shortLabel: "Offline",
        role: "layer" as const,
        band: 2,
        direction: "horizontal" as const,
        bg: "#fdf2f8",
        border: "#f9a8d4",
        badgeBg: "#fce7f3",
        badgeFg: "#be185d",
      },
      {
        id: "zone_dw",
        label: "Data Warehouse & BI",
        shortLabel: "DW & BI",
        role: "zone" as const,
        parent: "layer_offline",
        col: 0,
      },
      {
        id: "zone_ml",
        label: "ML Training & Distribution",
        shortLabel: "MLOps",
        role: "zone" as const,
        parent: "layer_offline",
        col: 1,
      },
      // Bottom full-width infrastructure bar
      {
        id: "layer_infra",
        label: "Multi-Cloud K8s · Mesh · Observability Base",
        shortLabel: "Infra",
        role: "infra" as const,
        direction: "horizontal" as const,
        bg: "#f8fafc",
        border: "#cbd5e1",
        badgeBg: "#e2e8f0",
        badgeFg: "#334155",
      },
    ],
    services: [
      { id: "svc_engine", name: "core-engine", nodes: ["RecallNode", "RankNode"] },
    ],
    nodes: [
      {
        id: "AdminConsole",
        entity: "AdminConsole",
        name: "Operations Console",
        subtitle: "Campaign & Rules UI",
        kind: "process" as const,
        archRole: "control" as const,
        lane: "zone_control",
        row: 0,
        col: 0,
        plain: "Manages policies, catalog items, and rollout switches.",
      },
      {
        id: "ConfigStore",
        entity: "ConfigStore",
        name: "Online Config Hub",
        subtitle: "MySQL -> DocStore Sync",
        kind: "hub" as const,
        archRole: "storage" as const,
        lane: "zone_control",
        row: 1,
        col: 0,
        plain: "Materializes rules and catalog snapshots for online engines.",
      },
      {
        id: "EdgeGateway",
        entity: "EdgeGateway",
        name: "API Gateway",
        subtitle: "Auth · Rate Limit",
        kind: "process" as const,
        archRole: "entry" as const,
        lane: "zone_edge",
        row: 0,
        col: 0,
        milestone: true,
        plain: "Terminates external traffic and enriches request context.",
      },
      {
        id: "FeatureCache",
        entity: "FeatureCache",
        name: "Online Feature KV",
        subtitle: "Low-latency User KV",
        kind: "hub" as const,
        archRole: "storage" as const,
        lane: "zone_edge",
        row: 1,
        col: 0,
        plain: "Stores real-time and offline user feature vectors.",
      },
      {
        id: "RecallNode",
        entity: "RecallNode",
        name: "Candidate Recall",
        subtitle: "Inverted Index",
        kind: "process" as const,
        archRole: "engine" as const,
        lane: "zone_core",
        row: 0,
        col: 0,
        plain: "Retrieves top candidates from in-memory inverted indexes.",
      },
      {
        id: "RankNode",
        entity: "RankNode",
        name: "Model Ranker",
        subtitle: "Scoring & Pricing",
        kind: "process" as const,
        archRole: "engine" as const,
        lane: "zone_core",
        row: 0,
        col: 1,
        milestone: true,
        plain: "Scores candidates via model inference and produces final price.",
      },
      {
        id: "EventBus",
        entity: "EventBus",
        name: "Message Bus",
        subtitle: "Streaming Topics",
        kind: "hub" as const,
        archRole: "bus" as const,
        lane: "layer_nearline",
        col: 0,
        plain: "Buffers real-time serving and tracking events.",
      },
      {
        id: "StreamProcessor",
        entity: "StreamProcessor",
        name: "Flink Real-Time ETL",
        subtitle: "10s Budget · Real-Time KV",
        kind: "process" as const,
        archRole: "engine" as const,
        lane: "layer_nearline",
        col: 1,
        milestone: true,
        plain: "Computes real-time budget pacing and updates live features.",
      },
      {
        id: "OfflineDw",
        entity: "OfflineDw",
        name: "Batch Warehouse",
        subtitle: "ODS / DWD / DWS / ADS",
        kind: "process" as const,
        archRole: "storage" as const,
        lane: "zone_dw",
        col: 0,
        plain: "Builds authoritative analytical and billing tables.",
      },
      {
        id: "BiDashboard",
        entity: "BiDashboard",
        name: "BI & Settlement",
        subtitle: "OLAP + Finance",
        kind: "process" as const,
        archRole: "service" as const,
        lane: "zone_dw",
        col: 1,
        plain: "Serves interactive reporting and financial reconciliation.",
      },
      {
        id: "ModelTrainer",
        entity: "ModelTrainer",
        name: "Distributed Trainer",
        subtitle: "Samples -> Artifacts",
        kind: "process" as const,
        archRole: "engine" as const,
        lane: "zone_ml",
        col: 0,
        plain: "Trains ranking models on daily warehouse samples.",
      },
      {
        id: "ModelSync",
        entity: "ModelSync",
        name: "Model & Dict Dist",
        subtitle: "CAS Hot-Reload",
        kind: "hub" as const,
        archRole: "infra" as const,
        lane: "zone_ml",
        col: 1,
        plain: "Synchronizes models and lookup dictionaries to regional clusters.",
      },
      {
        id: "K8sMesh",
        entity: "K8sMesh",
        name: "Multi-Cloud K8s",
        subtitle: "GitOps · Service Mesh",
        kind: "hub" as const,
        archRole: "infra" as const,
        lane: "layer_infra",
        col: 0,
        plain: "Schedules workloads and manages service discovery across regions.",
      },
      {
        id: "ObservabilityStack",
        entity: "ObservabilityStack",
        name: "Metrics & Alerts",
        subtitle: "Prometheus · Grafana",
        kind: "hub" as const,
        archRole: "infra" as const,
        lane: "layer_infra",
        col: 1,
        plain: "Collects cluster and service telemetry with unified alerting.",
      },
    ],
    edges: [
      { id: "ae1", from: "AdminConsole", to: "ConfigStore", edgeKind: "control" as const, plain: "Persists rules" },
      { id: "ae2", from: "ConfigStore", to: "RecallNode", label: "60s Sync", dashed: true, edgeKind: "control" as const, plain: "Syncs index snapshots" },
      { id: "ae3", from: "EdgeGateway", to: "FeatureCache", bidirectional: true, edgeKind: "sync" as const, plain: "Reads user context" },
      { id: "ae4", from: "EdgeGateway", to: "RecallNode", label: "RPC", edgeKind: "sync" as const, plain: "Dispatches serving request" },
      { id: "ae5", from: "RecallNode", to: "RankNode", edgeKind: "sync" as const, plain: "Passes candidate set" },
      { id: "ae6", from: "EdgeGateway", to: "EventBus", edgeKind: "async" as const, plain: "Emits serving logs" },
      { id: "ae7", from: "EventBus", to: "StreamProcessor", edgeKind: "data" as const, plain: "Consumes live topics" },
      { id: "ae8", from: "StreamProcessor", to: "FeatureCache", label: "Live Features", dashed: true, edgeKind: "feedback" as const, plain: "Updates real-time KV" },
      { id: "ae9", from: "EventBus", to: "OfflineDw", edgeKind: "data" as const, plain: "Lands raw logs for batch ETL" },
      { id: "ae10", from: "OfflineDw", to: "BiDashboard", edgeKind: "data" as const, plain: "Publishes OLAP tables" },
      { id: "ae11", from: "OfflineDw", to: "ModelTrainer", label: "Training Samples", edgeKind: "data" as const, plain: "Builds feature samples" },
      { id: "ae12", from: "ModelTrainer", to: "ModelSync", edgeKind: "data" as const, plain: "Exports model artifacts" },
      { id: "ae13", from: "ModelSync", to: "RankNode", label: "Hot Swap", dashed: true, edgeKind: "feedback" as const, plain: "Distributes weights to online serving" },
    ],
    concepts: [
      {
        id: "ent_req",
        cat: "entity",
        name: "ServingRequest",
        plain: "Normalized inbound serving request.",
        nodes: ["EdgeGateway", "RecallNode", "RankNode"],
        desc: "Shared request envelope across online layers.",
      },
    ],
  };
}

describe("atlas_layout dual-engine deterministic layout & validation", () => {
  it("detects missing pixel geometry and auto-lays out logical 1D Flow Atlas cleanly", () => {
    const logical = buildLogicalFlowSpec();
    expect(needsAutoLayout(logical)).toBe(true);

    const laidOut = layoutAtlasSpec(logical);
    expect(needsAutoLayout(laidOut)).toBe(false);
    expect(laidOut.meta.width).toBeGreaterThan(600);
    expect(laidOut.meta.height).toBeGreaterThan(300);

    // Lanes flow strictly left -> right
    const intake = laidOut.lanes.find((l) => l.id === "lane_intake")!;
    const pay = laidOut.lanes.find((l) => l.id === "lane_pay")!;
    expect(intake.x + intake.w).toBeLessThan(pay.x);

    // Every edge gets materialized orthogonal points
    for (const e of laidOut.edges) {
      expect(e.points && e.points.length >= 2).toBe(true);
    }

    const validation = validateFlowAtlasSpec(laidOut, { category: "flows" });
    expect(validation.valid).toBe(true);
    expect(validation.diagramType).toBe("flow");
    expect(validation.errors).toEqual([]);
    expect(validation.warnings).toEqual([]);
  });

  it("auto-lays out 2D layered & nested-zone Architecture Atlas with clean sand-table geometry", () => {
    const logical = buildLogicalArchSpec();
    expect(needsAutoLayout(logical)).toBe(true);

    const laidOut = layoutAtlasSpec(logical);
    expect(needsAutoLayout(laidOut)).toBe(false);
    expect(laidOut.meta.diagramType).toBe("architecture");

    // Sand-table aspect ratio must stay compact (not a 4:1 linear ribbon)
    const ratio = laidOut.meta.width / laidOut.meta.height;
    expect(ratio).toBeGreaterThan(0.7);
    expect(ratio).toBeLessThan(2.6);

    const byId = new Map(laidOut.lanes.map((l) => [l.id, l]));
    const control = byId.get("zone_control")!;
    const online = byId.get("layer_online")!;
    const edgeZone = byId.get("zone_edge")!;
    const coreZone = byId.get("zone_core")!;
    const nearline = byId.get("layer_nearline")!;
    const offline = byId.get("layer_offline")!;
    const infra = byId.get("layer_infra")!;

    // Left sidebar sits left of Online & Nearline and spans vertically across both bands
    expect(control.x + control.w).toBeLessThan(online.x);
    expect(control.y).toBe(online.y);
    expect(control.y + control.h).toBe(nearline.y + nearline.h);

    // Horizontal bands stack strictly top -> bottom
    expect(online.y + online.h).toBeLessThan(nearline.y);
    expect(nearline.y + nearline.h).toBeLessThan(offline.y);
    expect(offline.y + offline.h).toBeLessThan(infra.y);

    // Nested child zones sit cleanly inside parent layer and side-by-side without overlap
    expect(rectContains(online, edgeZone)).toBe(true);
    expect(rectContains(online, coreZone)).toBe(true);
    expect(rectsOverlap(edgeZone, coreZone, 0)).toBe(false);
    expect(edgeZone.x + edgeZone.w).toBeLessThan(coreZone.x);

    // Zero leaf node overlaps and zero validation errors/warnings (milestone process nodes exempt from flow[])
    const validation = validateFlowAtlasSpec(laidOut, { category: "architecture" });
    expect(validation.valid).toBe(true);
    expect(validation.diagramType).toBe("architecture");
    expect(validation.errors).toEqual([]);
    expect(validation.warnings).toEqual([]);

    // No non-infra edge should escape above canvas top or cut across the bottom infra bar
    for (const e of laidOut.edges) {
      for (const [, py] of e.points ?? []) {
        expect(py, `edge ${e.id} escaped above diagram top`).toBeGreaterThanOrEqual(online.y - 6);
        expect(py, `edge ${e.id} crossed bottom infra bar`).toBeLessThanOrEqual(infra.y - 4);
      }
    }
  });

  it("routes same-zone vertical skips cleanly via local side rails without escaping top bounds", () => {
    const logical = {
      meta: { title: "Vertical Stack Skip", diagramType: "architecture" as const, mode: "standard" as const },
      lanes: [
        { id: "layer_top", label: "Service Tier", role: "layer" as const, band: 0, direction: "horizontal" as const },
        { id: "zone_stack", label: "Event Pipeline", subtitle: "3-stage fan-out", role: "zone" as const, parent: "layer_top", col: 0, direction: "vertical" as const },
        { id: "layer_base", label: "Infra Base", role: "infra" as const, band: 1, direction: "horizontal" as const },
      ],
      nodes: [
        { id: "Ingress", entity: "Ingress", name: "Edge Ingress", kind: "entity" as const, lane: "zone_stack", row: 0, col: 0, plain: "Entry point" },
        { id: "WorkerA", entity: "WorkerA", name: "Worker A", kind: "process" as const, lane: "zone_stack", row: 1, col: 0, plain: "Handles A" },
        { id: "WorkerB", entity: "WorkerB", name: "Worker B", kind: "process" as const, lane: "zone_stack", row: 2, col: 0, plain: "Handles B" },
        { id: "WorkerC", entity: "WorkerC", name: "Worker C", kind: "process" as const, lane: "zone_stack", row: 3, col: 0, plain: "Handles C" },
        { id: "ClusterBase", entity: "ClusterBase", name: "K8s Cluster", kind: "hub" as const, lane: "layer_base", row: 0, col: 0, plain: "Runtime base" },
      ],
      edges: [
        { id: "e_a", from: "Ingress", to: "WorkerA", label: "Path A" },
        { id: "e_b", from: "Ingress", to: "WorkerB", label: "Path B" },
        { id: "e_c", from: "Ingress", to: "WorkerC", label: "Path C" },
      ],
      services: [],
      concepts: [],
    };
    const laidOut = layoutAtlasSpec(logical, { force: true });
    const stackZone = laidOut.lanes.find((l) => l.id === "zone_stack")!;
    const baseLane = laidOut.lanes.find((l) => l.id === "layer_base")!;
    for (const e of laidOut.edges) {
      expect(e.points && e.points.length >= 2).toBe(true);
      for (const [, py] of e.points ?? []) {
        expect(py).toBeGreaterThanOrEqual(stackZone.y);
        expect(py).toBeLessThan(baseLane.y);
      }
    }
    const validation = validateFlowAtlasSpec(laidOut, { category: "architecture" });
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
  });

  it("enforces architecture-specific validation checks (dangling/cyclic parent, sibling overlap, wide ratio)", () => {
    const brokenParent = {
      meta: { title: "Bad Nesting", diagramType: "architecture" as const, width: 1200, height: 600 },
      lanes: [
        { id: "a", label: "A", parent: "b", x: 20, y: 20, w: 400, h: 200 },
        { id: "b", label: "B", parent: "a", x: 500, y: 20, w: 400, h: 200 },
        { id: "c", label: "C", parent: "missing_zone", x: 520, y: 40, w: 400, h: 200 },
      ],
      nodes: [
        { id: "n1", entity: "NodeOne", name: "N1", kind: "process" as const, lane: "a", x: 40, y: 60, w: 160, h: 60, plain: "Node 1" },
        { id: "n2", entity: "NodeTwo", name: "N2", kind: "process" as const, lane: "b", x: 540, y: 60, w: 160, h: 60, plain: "Node 2" },
      ],
      edges: [{ id: "e1", from: "n1", to: "n2" }],
      services: [],
      concepts: [],
    };
    const res = validateFlowAtlasSpec(brokenParent, { category: "architecture" });
    expect(res.valid).toBe(false);
    const codes = res.errors.map((e) => e.code);
    expect(codes).toContain("LANE_PARENT_CYCLE");
    expect(codes).toContain("DANGLING_LANE_PARENT");
    expect(codes).toContain("LANE_OVERLAP");

    const overlyWide = {
      meta: { title: "Ribbon Arch", diagramType: "architecture" as const, width: 4200, height: 900 },
      lanes: [
        { id: "l1", label: "L1", x: 20, y: 20, w: 1200, h: 800 },
        { id: "l2", label: "L2", x: 1300, y: 20, w: 1200, h: 800 },
        { id: "l3", label: "L3", x: 2600, y: 20, w: 1200, h: 800 },
      ],
      nodes: [
        { id: "n1", entity: "AlphaSvc", name: "A", kind: "process" as const, lane: "l1", x: 60, y: 100, w: 180, h: 68, plain: "Alpha" },
        { id: "n2", entity: "BetaSvc", name: "B", kind: "process" as const, lane: "l2", x: 1360, y: 100, w: 180, h: 68, plain: "Beta" },
      ],
      edges: [{ id: "e1", from: "n1", to: "n2" }],
      services: [],
      concepts: [],
    };
    const wideRes = validateFlowAtlasSpec(overlyWide, { category: "architecture" });
    expect(wideRes.valid).toBe(true);
    expect(wideRes.warnings.some((w) => w.code === "ARCH_ASPECT_TOO_WIDE")).toBe(true);
  });

  it("auto-lays out logical specs directly inside importFlowAtlasSpec", async () => {
    const items = new Map<string, MirrorItem>();
    const folders: MirrorFolderWithCounts[] = [
      {
        space_id: "default",
        category: "entities",
        path: "commerce",
        display_name: "电商域",
        description: "电商核心实体",
        sort_order: 0,
        created_at: "2026-12-11T00:00:00Z",
        updated_at: "2026-12-11T00:00:00Z",
        direct_count: 0,
        total_count: 0,
      },
    ];
    let seq = 0;
    const store: FlowImportStore = {
      spaceId: "default",
      listMirrorFolders: async () => folders,
      getMirrorItemBySlug: async (category, slug) => {
        for (const it of items.values()) {
          if (it.category === category && it.slug === slug) return it;
        }
        return null;
      },
      createMirrorItem: async (input) => {
        seq += 1;
        const item: MirrorItem = {
          id: `item-${seq}`,
          space_id: "default",
          category: input.category,
          folder_path: input.folder_path ?? "",
          slug: input.slug,
          title: input.title,
          subtitle: input.subtitle ?? "",
          plain: input.plain ?? "",
          aliases: input.aliases ?? [],
          source_ref: input.source_ref ?? "",
          status: input.status ?? "verified",
          verified_at: input.verified_at ?? "",
          tags: input.tags ?? [],
          parent_flow_id: input.parent_flow_id ?? null,
          sort_order: input.sort_order ?? 0,
          version: 1,
          created_at: "2026-12-11T00:00:00Z",
          updated_at: "2026-12-11T00:00:00Z",
          payload: input.payload ?? {},
          markdown_body: input.markdown_body ?? "",
        };
        items.set(item.id, item);
        return item;
      },
      updateMirrorItem: async (id, patch) => {
        const existing = items.get(id);
        if (!existing) return null;
        const next = { ...existing, ...patch, version: existing.version + 1 };
        items.set(id, next);
        return next;
      },
      syncAutoMirrorLinks: async () => 0,
      createMirrorFolder: async () => ({
        space_id: "default",
        category: "entities",
        path: "commerce",
        display_name: "电商域",
        description: "",
        sort_order: 0,
        created_at: "2026-12-11T00:00:00Z",
        updated_at: "2026-12-11T00:00:00Z",
      }),
    };

    const imported = await importFlowAtlasSpec(store, {
      spec: buildLogicalArchSpec(),
      target_category: "architecture",
      slug: "commerce-arch-panorama",
      folder_path: "commerce",
      dry_run: false,
    });
    expect(imported.validation.valid).toBe(true);
    expect(imported.layout_applied).toBe(true);
    expect(imported.flow_item?.category).toBe("architecture");
    const savedSpec = (imported.flow_item?.payload as { spec: { meta: { diagramType?: string; width: number } } }).spec;
    expect(savedSpec.meta.diagramType).toBe("architecture");
    expect(savedSpec.meta.width).toBeGreaterThan(800);
  });

  it("validates, lays out (pass-through), hydrates, and imports Wide Matrix Atlas (diagramType=matrix)", async () => {
    const matrixSpec = {
      meta: {
        title: "Order Fulfillment Logical Wide Matrix",
        subtitle: "Channel Input -> Allocation -> Settlement",
        diagramType: "matrix" as const,
        mode: "standard" as const,
      },
      configs: {
        routing_rules: {
          title: "Warehouse Routing Rules",
          source: "config/routing_rules.json",
          format: "json" as const,
          content: JSON.stringify([{ channel: "web", warehouse: "WH-EAST" }, { channel: "app", warehouse: "WH-WEST" }]),
        },
        settlement_policy: {
          title: "Settlement Policy",
          source: "config/settlement.json",
          format: "json" as const,
          content: JSON.stringify({ standard: { ttlDays: 7 }, digital: { ttlDays: 1 } }),
        },
      },
      concepts: [
        { id: "c_order", cat: "entity", name: "OrderDraft", plain: "Normalized customer order draft" },
      ],
      matrix: {
        mergeCols: [0],
        columns: [
          { id: "col_ch", num: "1", title: "Order Channel", entity: "OrderDraft", phase: "Intake", phaseTone: "indigo" as const },
          { id: "col_wh", num: "2", title: "Warehouse Split", entity: "FulfillmentPlan", phase: "Fulfillment", phaseTone: "emerald" as const },
          { id: "col_set", num: "3", title: "Settlement", entity: "LedgerEntry", phase: "Finance", phaseTone: "rose" as const },
        ],
        bridges: [
          {
            id: "br_route",
            afterCol: 0,
            short: "routing",
            hopTag: "1->2",
            fromLabel: "OrderDraft",
            toLabel: "FulfillmentPlan",
            title: "Route Order to Warehouse",
            rules: ["Match channel against routing_rules.json"],
            configKeys: ["routing_rules"],
          },
          {
            id: "br_settle",
            afterCol: 1,
            short: "settle",
            hopTag: "2->3",
            fromLabel: "FulfillmentPlan",
            toLabel: "LedgerEntry",
            title: "Post Settlement Ledger",
            rules: ["Apply settlement_policy TTL by fulfillment mode"],
            configKeys: ["settlement_policy"],
          },
        ],
        rows: [
          {
            id: "row_web_phys",
            group: "Physical",
            mergeKey: "web",
            cells: ["Web Storefront", "WH-EAST {{pool:skus}}", "T+7 Ledger"],
            bridgeNotes: { br_route: "Web physical orders route to WH-EAST." },
            pools: {
              skus: {
                label: "2 SKUs",
                title: "Eligible SKUs",
                headers: ["SKU", "Type"],
                rows: [["SKU-001", "Physical"], ["SKU-002", "Bundle"]],
              },
            },
            configMatchers: { routing_rules: ["web"], settlement_policy: ["standard"] },
          },
          {
            id: "row_legacy_dead",
            group: "Legacy",
            isDead: true,
            cells: ["Fax Order (Deprecated)", "-", "-"],
          },
        ],
        steps: [
          {
            id: "st_1",
            phase: "Intake",
            step: "1. Order Intake",
            entities: "Client -> OrderDraft",
            vars: "orderId",
            enumRefs: [{ id: "eg_ch", label: "ChannelEnum (2)" }],
            configKeys: ["routing_rules"],
          },
        ],
        enumGroups: [
          {
            id: "eg_ch",
            step: "1. Order Intake",
            title: "ChannelEnum",
            headers: ["Code", "Name"],
            rows: [["web", "Web Storefront"], ["app", "Mobile App"]],
          },
        ],
        linkage: {
          columns: [
            {
              id: "lc_ch",
              title: "Channel",
              entity: "OrderDraft",
              items: [{ id: "li_web", label: "web", configKeys: ["routing_rules"] }],
            },
            {
              id: "lc_wh",
              title: "Warehouse",
              entity: "FulfillmentPlan",
              items: [{ id: "li_east", label: "WH-EAST" }],
            },
          ],
          links: [{ from: "li_web", to: "li_east", role: "primary" as const }],
        },
      },
    };

    expect(needsAutoLayout(matrixSpec)).toBe(false);
    const laidOut = layoutAtlasSpec(matrixSpec, { force: true });
    expect(laidOut.meta.diagramType).toBe("matrix");
    expect(laidOut.matrix?.columns.length).toBe(3);

    const validation = validateFlowAtlasSpec(laidOut, { category: "flows" });
    expect(validation.valid).toBe(true);
    expect(validation.diagramType).toBe("matrix");
    expect(validation.errors).toEqual([]);
    expect(validation.warnings).toEqual([]);
    expect(validation.stats.nodes).toBe(3);
    expect(validation.stats.edges).toBe(2);
    expect(validation.stats.lanes).toBe(2);

    // Negative checks: dangling config, missing pool, cell count mismatch, secret leak
    const broken = JSON.parse(JSON.stringify(matrixSpec));
    broken.matrix.bridges[0].configKeys.push("missing_cfg");
    broken.matrix.rows[0].cells = ["only_one_cell"];
    broken.configs.routing_rules.content = '{"password": "supersecretpassword123"}';
    const brokenRes = validateFlowAtlasSpec(broken, { category: "flows" });
    expect(brokenRes.valid).toBe(false);
    const codes = new Set(brokenRes.errors.map((e) => e.code));
    expect(codes.has("DANGLING_CONFIG_REF")).toBe(true);
    expect(codes.has("MATRIX_CELL_COUNT_MISMATCH")).toBe(true);
    expect(codes.has("SECRET_LEAK")).toBe(true);

    // Import into Mirror store -> auto-extracts configs/entities & binds matrix column refItemId
    const items = new Map<string, MirrorItem>();
    let seq = 0;
    const store: FlowImportStore = {
      getMirrorItemBySlug: async (category, slug) => {
        for (const it of items.values()) {
          if (it.category === category && it.slug === slug) return it;
        }
        return null;
      },
      createMirrorItem: async (input) => {
        seq += 1;
        const item: MirrorItem = {
          id: `item-${seq}`,
          space_id: "default",
          category: input.category,
          folder_path: input.folder_path ?? "",
          slug: input.slug,
          title: input.title,
          subtitle: input.subtitle ?? "",
          plain: input.plain ?? "",
          aliases: input.aliases ?? [],
          source_ref: input.source_ref ?? "",
          status: input.status ?? "verified",
          verified_at: input.verified_at ?? "",
          tags: input.tags ?? [],
          parent_flow_id: input.parent_flow_id ?? null,
          sort_order: input.sort_order ?? 0,
          version: 1,
          created_at: "2026-12-16T00:00:00Z",
          updated_at: "2026-12-16T00:00:00Z",
          payload: input.payload ?? {},
          markdown_body: input.markdown_body ?? "",
        };
        items.set(item.id, item);
        return item;
      },
      updateMirrorItem: async (id, patch) => {
        const existing = items.get(id);
        if (!existing) return null;
        const next = { ...existing, ...patch, version: existing.version + 1 };
        items.set(id, next);
        return next;
      },
      syncAutoMirrorLinks: async () => 0,
      createMirrorFolder: async () => ({
        space_id: "default",
        category: "entities",
        path: "commerce",
        display_name: "电商域",
        description: "",
        sort_order: 0,
        created_at: "2026-12-16T00:00:00Z",
        updated_at: "2026-12-16T00:00:00Z",
      }),
    };

    const imported = await importFlowAtlasSpec(store, {
      spec: matrixSpec,
      target_category: "flows",
      slug: "order-fulfillment-wide-matrix",
      folder_path: "commerce",
      dry_run: false,
    });
    expect(imported.validation.valid).toBe(true);
    expect(imported.flow_item?.slug).toBe("order-fulfillment-wide-matrix");
    const savedSpec = (imported.flow_item?.payload as { spec: typeof matrixSpec & { matrix: { columns: Array<{ refItemId?: string }> } } }).spec;
    expect(savedSpec.meta.diagramType).toBe("matrix");
    expect(savedSpec.matrix.columns[0]?.refItemId).toBeTruthy();
  });

  it("defaults meta.diagramType to 'flow' when omitted in 1D layoutFlowAtlas", () => {
    const logical = {
      meta: { title: "Omitted DiagramType Flow" },
      lanes: [{ id: "l1", label: "Stage 1" }],
      nodes: [
        { id: "n1", entity: "OrderApi", name: "接单", kind: "process" as const, lane: "l1" },
        { id: "n2", entity: "OrderDb", name: "落库", kind: "entity" as const, lane: "l1" },
      ],
      edges: [{ id: "e1", from: "n1", to: "n2" }],
      services: [],
      concepts: [],
    };
    const laidOut = layoutAtlasSpec(logical);
    expect(laidOut.meta.diagramType).toBe("flow");
  });

  it("preserves lane stage-detail fields through auto-layout, widens badge rect, and validates lane flow nodeRef", () => {
    const logical = buildLogicalFlowSpec();
    const baseLane = logical.lanes[0]!;
    expect(hasLaneDetail(baseLane)).toBe(false);
    const minBadgeW = laneBadgeRect({ x: 0, y: 0, label: "Stage 1 · Order Intake" }).w;
    const detailedBadgeW = laneBadgeRect({
      x: 0,
      y: 0,
      label: "Stage 1 · Order Intake",
      plain: "Validates incoming requests.",
    }).w;
    expect(detailedBadgeW).toBe(minBadgeW + 24);

    const enriched = {
      ...logical,
      lanes: logical.lanes.map((l, idx) =>
        idx === 0
          ? {
              ...l,
              stageCode: "Stage 1",
              subtitle: "Request validation",
              plain: "Accepts checkout requests and emits validated drafts.",
              inputs: "Client checkout payload",
              outputs: "Validated OrderDraft",
              source: "order/service.go",
              flow: [
                {
                  depth: 0,
                  tag: "Validate",
                  text: "Validate payload and hand off to StockCheck",
                  nodeRef: logical.nodes[0]!.id,
                },
              ],
              pseudocode: "draft <- Validate(req)\nreturn draft",
              details: ["Rejects invalid quantities immediately"],
            }
          : l,
      ),
    };

    const laidOut = layoutAtlasSpec(enriched);
    const lane0 = laidOut.lanes[0]!;
    expect(hasLaneDetail(lane0)).toBe(true);
    expect(lane0.stageCode).toBe("Stage 1");
    expect(lane0.plain).toBe("Accepts checkout requests and emits validated drafts.");
    expect(lane0.flow?.length).toBe(1);

    const okVal = validateFlowAtlasSpec(laidOut, { category: "flows" });
    expect(okVal.valid).toBe(true);
    expect(okVal.errors).toEqual([]);

    const bad = {
      ...laidOut,
      lanes: laidOut.lanes.map((l, idx) =>
        idx === 0
          ? {
              ...l,
              flow: [{ depth: 0, tag: "Broken", text: "Points to missing node", nodeRef: "no_such_node" }],
            }
          : l,
      ),
    };
    const badVal = validateFlowAtlasSpec(bad, { category: "flows" });
    expect(badVal.valid).toBe(false);
    expect(badVal.errors.some((e) => e.code === "DANGLING_STEP_NODE_REF")).toBe(true);
  });
});
