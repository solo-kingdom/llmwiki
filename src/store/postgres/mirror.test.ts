import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openStore } from "./db.js";
import type { Store } from "../interfaces.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("postgres mirror integration (migration v23)", () => {
  let pool: Pool;
  let rootStore: Store;
  const spaceId = `mirror-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl });
    rootStore = await openStore(pool);
    await rootStore.createSpace!({
      id: spaceId,
      name: "PG Mirror Integration",
      mirror_enabled: true,
    });
  });

  afterAll(async () => {
    if (!pool) return;
    await pool.query("DELETE FROM spaces WHERE id = $1", [spaceId]);
    await pool.end();
  });

  it("persists spaces.mirror_enabled, folders, items, hierarchical flows, search, and links", async () => {
    const space = await rootStore.getSpace!(spaceId);
    expect(space?.mirror_enabled).toBe(true);

    const db = rootStore.forSpace!(spaceId);

    // Folders
    const folder = await db.createMirrorFolder!("entities", "trade/order", "交易订单", "核心订单实体");
    expect(folder.path).toBe("trade/order");

    // Items + optimistic lock
    const entity = await db.createMirrorItem!({
      category: "entities",
      folder_path: "trade/order",
      slug: "order-draft",
      title: "OrderDraft",
      subtitle: "待支付订单",
      plain: "下单后生成的待支付订单实体",
      aliases: ["t_order"],
      status: "verified",
      verified_at: "2026-12-09",
      tags: ["trade"],
      payload: { kind: "domain", primaryKey: "order_id", fields: [{ name: "order_id", type: "int64", desc: "主键" }] },
    });
    expect(entity.version).toBe(1);

    const updated = await db.updateMirrorItem!(entity.id, {
      plain: "更新后的大白话",
      expected_version: 1,
    });
    expect(updated?.version).toBe(2);

    await expect(
      db.updateMirrorItem!(entity.id, { plain: "stale", expected_version: 1 }),
    ).rejects.toThrow(/version conflict/);

    const minimalDiagram = (title: string) => ({
      meta: { title, width: 1200, height: 600 },
      lanes: [{ id: "lane_main", label: "主干", x: 40, y: 80, w: 1120, h: 420 }],
      services: [],
      nodes: [
        { id: "n_a", entity: "CompA", name: "组件 A", kind: "entity", lane: "lane_main", x: 100, y: 180, w: 200, h: 80, plain: "上游组件" },
        { id: "n_b", entity: "CompB", name: "组件 B", kind: "process", lane: "lane_main", x: 420, y: 180, w: 200, h: 80, plain: "下游组件" },
      ],
      edges: [{ id: "e_ab", from: "n_a", to: "n_b", label: "调用" }],
      concepts: [],
    });

    // Hierarchical flows + breadcrumbs + cycle rejection
    const l0 = await db.createMirrorItem!({
      category: "flows",
      slug: "trade-l0",
      title: "交易主流程 L0",
      status: "verified",
      payload: { spec: minimalDiagram("L0") },
    });
    const l1 = await db.createMirrorItem!({
      category: "flows",
      slug: "trade-l1",
      title: "支付子流程 L1",
      parent_flow_id: l0.id,
      status: "verified",
      payload: { spec: minimalDiagram("L1") },
    });

    const crumbs = await db.getMirrorFlowBreadcrumbs!(l1.id);
    expect(crumbs.map((c) => c.slug)).toEqual(["trade-l0", "trade-l1"]);

    await expect(db.updateMirrorItem!(l0.id, { parent_flow_id: l1.id })).rejects.toThrow(/cycle/);

    // Auto-derived links + backlinks
    await db.syncAutoMirrorLinks!(l0.id, [
      { target_type: "mirror_item", target_id: entity.id, relation: "uses_entity", meta: { nodeId: "n_order" } },
    ]);
    const refs = await db.listMirrorLinks!(entity.id);
    expect(refs.incoming).toHaveLength(1);
    expect(refs.incoming[0]?.source_item_id).toBe(l0.id);

    // Search & overview & tree
    const hits = await db.searchMirrorItems!("OrderDraft");
    expect(hits.some((h) => h.item_id === entity.id)).toBe(true);
    // Exact title match receives +10 boost and preserves fractional score without integer truncation
    const exactHit = hits.find((h) => h.item_id === entity.id)!;
    expect(exactHit.score).toBeGreaterThanOrEqual(15);
    expect(exactHit.aliases).toEqual(["t_order"]);

    // Fractional score preservation on alias-only match (+3.5)
    const aliasHits = await db.searchMirrorItems!("t_order");
    const aliasHit = aliasHits.find((h) => h.item_id === entity.id)!;
    expect(aliasHit).toBeDefined();
    expect(aliasHit.score).toBeGreaterThan(3);
    expect(Number.isInteger(aliasHit.score)).toBe(false);

    // Chinese query hits materialized search_tsv
    const cjkHits = await db.searchMirrorItems!("更新后的大白话");
    expect(cjkHits.some((h) => h.item_id === entity.id)).toBe(true);

    // Hierarchical architecture Flow Atlas + breadcrumbs + cross-category parent rejection
    const archL0 = await db.createMirrorItem!({
      category: "architecture",
      slug: "system-arch-l0",
      title: "系统整体架构",
      plain: "L0 全景架构",
      status: "verified",
      payload: { spec: minimalDiagram("整体架构") },
    });
    const archL1 = await db.createMirrorItem!({
      category: "architecture",
      slug: "trade-arch-l1",
      title: "交易子域架构",
      plain: "L1 交易子域",
      parent_flow_id: archL0.id,
      status: "verified",
      payload: { spec: minimalDiagram("子域架构") },
    });
    const archCrumbs = await db.getMirrorFlowBreadcrumbs!(archL1.id);
    expect(archCrumbs.map((c) => c.slug)).toEqual(["system-arch-l0", "trade-arch-l1"]);
    await expect(db.updateMirrorItem!(archL0.id, { parent_flow_id: l0.id })).rejects.toThrow(/category/);

    // Mirror embeddings backfill candidate detection + vector similarity search
    const missing = await db.mirrorItemsMissingEmbedding!("test-embed-v1", 20);
    expect(missing.map((m) => m.item_id)).toEqual(expect.arrayContaining([entity.id, archL0.id, l0.id]));
    await db.storeMirrorEmbeddings!(
      missing.map((m) => ({
        item_id: m.item_id,
        space_id: spaceId,
        model: "test-embed-v1",
        dim: 3,
        content_hash: m.content_hash,
        embedding: m.item_id === archL0.id ? [1, 0, 0] : m.item_id === entity.id ? [0, 1, 0] : [0, 0, 1],
      })),
    );
    const missingAfter = await db.mirrorItemsMissingEmbedding!("test-embed-v1", 20, 3);
    expect(missingAfter).toHaveLength(0);

    // Dimension mismatch detection surfaces all 5 items when expectedDim changes (3 -> 4)
    const missingDimMismatch = await db.mirrorItemsMissingEmbedding!("test-embed-v1", 20, 4);
    expect(missingDimMismatch).toHaveLength(5);

    const vecHits = await db.searchMirrorVector!([0.98, 0.1, 0], "test-embed-v1", 5, { min_cosine: 0.7 });
    expect(vecHits[0]?.item_id).toBe(archL0.id);
    expect(vecHits[0]?.match_type).toBe("semantic");

    const overview = await db.getMirrorOverview!();
    expect(overview.total_items).toBe(5);
    expect(overview.categories.map((c) => c.category)).toEqual([
      "architecture",
      "flows",
      "entities",
      "enums",
      "configs",
      "data",
      "interfaces",
    ]);
    expect(overview.top_architectures?.map((a) => a.id)).toContain(archL0.id);
    expect(overview.top_flows.map((f) => f.id)).toContain(l0.id);

    const tree = await db.getMirrorTree!();
    expect(tree.folders.length).toBeGreaterThanOrEqual(2);
    expect(tree.items).toHaveLength(5);
  });
});
