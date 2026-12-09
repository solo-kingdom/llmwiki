import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  MIRROR_CATEGORIES,
  buildMirrorSearchText,
  normalizeMirrorFolderPath,
  normalizeMirrorSlug,
  parseMirrorCategory,
  slugifyMirrorName,
} from "./categories.js";
import {
  collectFlowSpecRefIds,
  extractDerivedLinksFromFlowSpec,
  hydrateFlowSpec,
} from "./flow_hydrator.js";
import { importFlowAtlasSpec } from "./flow_importer.js";
import { validateFlowAtlasSpec } from "./flow_validator.js";
import { validateMirrorPayload, type FlowAtlasSpec } from "./payload_schema.js";
import type { MirrorFolder, MirrorItem, MirrorLinkTargetType } from "../store/types.js";

function sampleOrderFlowSpec(): FlowAtlasSpec {
  return {
    meta: {
      title: "订单与支付端到端全景",
      subtitle: "下单校验 → 支付路由 → 履约入账（脱敏示例）",
      width: 1680,
      height: 620,
    },
    configs: {
      payment_routing_rules: {
        title: "payment_routing_rules（支付渠道路由表）",
        source: "MySQL pay.config_rules (id=101)",
        verifiedAt: "2026-12-09",
        format: "json",
        content: '[{"channel":"wechat","weight":60},{"channel":"alipay","weight":40}]',
        note: "按权重分发至主备支付通道",
      },
    },
    spine: [
      { title: "阶段1 · 下单", sub: "校验与建单", lane: "lane_order" },
      { title: "阶段2 · 支付", sub: "路由与扣款", lane: "lane_pay" },
    ],
    lanes: [
      { id: "lane_order", label: "下单域", shortLabel: "下单", x: 40, y: 80, w: 720, h: 480 },
      { id: "lane_pay", label: "支付域", shortLabel: "支付", x: 800, y: 80, w: 820, h: 480 },
    ],
    services: [
      {
        id: "svc_order",
        name: "order-service",
        tag: "Go · 订单核心",
        repo: "github.com/example/order-service",
        desc: "负责订单创建、状态机推进与幂等校验",
        files: ["cmd/server/main.go", "internal/order/create.go"],
        nodes: ["n_order_draft"],
      },
      {
        id: "svc_pay",
        name: "payment-service",
        tag: "Go · 支付路由",
        repo: "github.com/example/payment-service",
        desc: "按路由配置选择渠道并执行扣款",
        nodes: ["n_pay_rule", "n_pay_exec"],
      },
    ],
    nodes: [
      {
        id: "n_order_draft",
        entity: "OrderDraft",
        name: "订单草稿",
        subtitle: "校验商品与库存",
        kind: "entity",
        lane: "lane_order",
        x: 100,
        y: 180,
        w: 220,
        h: 96,
        milestone: true,
        plain: "用户提交购物车后生成的待支付订单对象。",
      },
      {
        id: "n_pay_rule",
        entity: "PaymentRoutingConfig",
        name: "渠道路由配置",
        subtitle: "权重与降级策略",
        kind: "config",
        lane: "lane_pay",
        x: 860,
        y: 120,
        w: 220,
        h: 88,
        plain: "决定当前订单走哪条支付通道的动态权重配置。",
        configRef: "payment_routing_rules",
      },
      {
        id: "n_pay_exec",
        entity: "ExecutePayment",
        name: "执行扣款",
        subtitle: "路由并调用渠道",
        kind: "process",
        lane: "lane_pay",
        x: 1160,
        y: 180,
        w: 240,
        h: 96,
        plain: "根据路由配置挑选可用渠道发起扣款并更新订单状态。",
        quickConfigs: ["payment_routing_rules"],
        quickEnums: ["c_order_status"],
        flow: [
          { depth: 0, tag: "读配置", text: "加载 PaymentRoutingConfig 权重列表" },
          { depth: 1, tag: "分支", text: "主渠道熔断时自动降级到备用渠道" },
        ],
        pseudocode: "算法 ExecutePayment(OrderDraft)\n    返回 PaymentResult\n结束算法",
      },
    ],
    edges: [
      {
        id: "e_draft_to_pay",
        from: "n_order_draft",
        to: "n_pay_exec",
        label: "发起支付",
        plain: "订单创建成功后携带金额与币种触发支付流程。",
      },
      {
        id: "e_rule_to_pay",
        from: "n_pay_rule",
        to: "n_pay_exec",
        dashed: true,
      },
    ],
    concepts: [
      {
        id: "c_order_entity",
        cat: "entity",
        name: "OrderDraft",
        plain: "待支付订单核心实体",
        alias: "order_draft, t_order",
        source: "order-service/model/order.go",
        nodes: ["n_order_draft"],
        desc: "包含 order_id、amount_cents、currency、status 字段。",
      },
      {
        id: "c_order_id",
        cat: "id",
        name: "OrderId",
        plain: "全局唯一订单雪花编号",
        nodes: ["n_order_draft", "n_pay_exec"],
        desc: "64 位雪花 ID，跨下单与支付域作为幂等主键。",
      },
      {
        id: "c_order_status",
        cat: "enum",
        name: "OrderStatus",
        plain: "订单主状态机枚举",
        nodes: ["n_order_draft", "n_pay_exec"],
        desc: "控制下单到支付完成的状态流转。",
        values: [
          ["0", "CREATED", "已创建待支付"],
          ["1", "PAID", "已支付"],
          ["2", "CANCELLED", "已取消"],
        ],
      },
      {
        id: "c_pay_cfg",
        cat: "config",
        name: "PaymentRoutingConfig",
        plain: "支付通道权重配置",
        source: "MySQL pay.config_rules",
        nodes: ["n_pay_rule", "n_pay_exec"],
        desc: "实时读取的渠道权重表。",
        configRef: "payment_routing_rules",
      },
      {
        id: "c_route_rule",
        cat: "transform",
        name: "WeightedChannelPick",
        plain: "按渠道权重与健康度挑选支付通道",
        nodes: ["n_pay_exec"],
        desc: "过滤熔断渠道后按剩余权重做一致性选路。",
        fromTo: "OrderDraft + PaymentRoutingConfig -> ChannelCode",
        why: "避免单渠道故障导致支付转化率断崖下跌。",
      },
    ],
    logicExplainers: [
      {
        id: "tab_routing",
        tab: "1. 渠道路由与熔断",
        tldr: "先按配置权重选路，主通道异常立即无感切备通道。",
        jumps: [
          { type: "node", id: "n_pay_exec", label: "定位 ExecutePayment" },
          { type: "concept", id: "c_order_status", label: "查看 OrderStatus" },
        ],
      },
    ],
  };
}

function createInMemoryMirrorStore() {
  const items = new Map<string, MirrorItem>();
  const folders = new Map<string, MirrorFolder>();
  const autoLinks = new Map<
    string,
    Array<{ target_type: MirrorLinkTargetType; target_id: string; relation: string; meta?: Record<string, unknown> }>
  >();

  return {
    items,
    folders,
    autoLinks,
    async getMirrorItemBySlug(category: MirrorItem["category"], slug: string) {
      for (const item of items.values()) {
        if (item.category === category && item.slug === slug) return item;
      }
      return null;
    },
    async createMirrorFolder(category: MirrorFolder["category"], path: string) {
      const key = `${category}|${path}`;
      const existing = folders.get(key);
      if (existing) return existing;
      const folder: MirrorFolder = {
        id: randomUUID(),
        space_id: "default",
        category,
        path,
        display_name: "",
        description: "",
        sort_order: 0,
        created_at: "2026-12-09T00:00:00Z",
        updated_at: "2026-12-09T00:00:00Z",
      };
      folders.set(key, folder);
      return folder;
    },
    async createMirrorItem(input: {
      category: MirrorItem["category"];
      folder_path?: string;
      slug: string;
      title: string;
      subtitle?: string;
      plain?: string;
      aliases?: string[];
      source_ref?: string;
      status?: MirrorItem["status"];
      verified_at?: string;
      tags?: string[];
      parent_flow_id?: string | null;
      payload?: Record<string, unknown>;
      markdown_body?: string;
    }): Promise<MirrorItem> {
      const item: MirrorItem = {
        id: randomUUID(),
        space_id: "default",
        category: input.category,
        folder_path: input.folder_path ?? "",
        slug: input.slug,
        title: input.title,
        subtitle: input.subtitle ?? "",
        plain: input.plain ?? "",
        aliases: input.aliases ?? [],
        source_ref: input.source_ref ?? "",
        status: input.status ?? "draft",
        verified_at: input.verified_at ?? "",
        tags: input.tags ?? [],
        parent_flow_id: input.parent_flow_id ?? null,
        sort_order: 0,
        payload: input.payload ?? {},
        markdown_body: input.markdown_body ?? "",
        version: 1,
        created_at: "2026-12-09T00:00:00Z",
        updated_at: "2026-12-09T00:00:00Z",
      };
      items.set(item.id, item);
      return item;
    },
    async updateMirrorItem(id: string, patch: Partial<MirrorItem>): Promise<MirrorItem | null> {
      const cur = items.get(id);
      if (!cur) return null;
      const next: MirrorItem = {
        ...cur,
        ...patch,
        version: cur.version + 1,
      };
      items.set(id, next);
      return next;
    },
    async syncAutoMirrorLinks(
      sourceItemId: string,
      links: Array<{ target_type: MirrorLinkTargetType; target_id: string; relation: string; meta?: Record<string, unknown> }>,
    ) {
      autoLinks.set(sourceItemId, links);
    },
  };
}

describe("mirror categories & helpers", () => {
  it("defines 9 fixed top-level categories in canonical order", () => {
    expect(MIRROR_CATEGORIES.map((c) => c.key)).toEqual([
      "architecture",
      "entities",
      "identifiers",
      "enums",
      "configs",
      "data",
      "interfaces",
      "rules",
      "flows",
    ]);
    expect(parseMirrorCategory("FLOWS")).toBe("flows");
    expect(() => parseMirrorCategory("unknown")).toThrow();
  });

  it("normalizes slugs, paths, and search text", () => {
    expect(normalizeMirrorSlug("Order_Draft 1")).toBe("order_draft-1");
    expect(slugifyMirrorName("OrderDraft")).toBe("order-draft");
    expect(slugifyMirrorName("订单主流程", "flow")).toMatch(/^flow-[0-9a-f]{8}$/);
    expect(normalizeMirrorFolderPath("/trade//payment/")).toBe("trade/payment");
    expect(() => normalizeMirrorFolderPath("../escape")).toThrow();
    const text = buildMirrorSearchText({
      slug: "order-draft",
      title: "OrderDraft",
      plain: "待支付订单",
      aliases: ["t_order"],
      payload: { fields: [{ name: "amount_cents", desc: "金额分" }] },
    });
    expect(text).toContain("OrderDraft");
    expect(text).toContain("amount_cents");
  });
});

describe("mirror payload schemas", () => {
  it("validates payloads for all 9 categories", () => {
    expect(validateMirrorPayload("architecture", { kind: "service", repo: "org/repo" })).toMatchObject({
      kind: "service",
      repo: "org/repo",
    });
    expect(validateMirrorPayload("entities", { fields: [{ name: "id", type: "int64" }] })).toMatchObject({
      kind: "domain",
    });
    expect(validateMirrorPayload("identifiers", { kind: "id", format: "snowflake" })).toMatchObject({
      kind: "id",
    });
    expect(validateMirrorPayload("enums", { values: [{ value: "1", name: "PAID", desc: "已支付" }] })).toMatchObject({
      valueType: "int",
    });
    expect(validateMirrorPayload("configs", { format: "json", location: "db.cfg", content: "{}" })).toMatchObject({
      format: "json",
    });
    expect(validateMirrorPayload("data", { dataKind: "lineage", lineageRows: [{ field: "id" }] })).toMatchObject({
      dataKind: "lineage",
    });
    expect(validateMirrorPayload("interfaces", { protocol: "grpc", endpoint: "Order.Create" })).toMatchObject({
      protocol: "grpc",
    });
    expect(validateMirrorPayload("rules", { ruleKind: "formula", formula: "a + b" })).toMatchObject({
      ruleKind: "formula",
    });
    expect(validateMirrorPayload("flows", { spec: sampleOrderFlowSpec() })).toHaveProperty("spec");
    expect(() => validateMirrorPayload("enums", { valueType: "invalid" })).toThrow();
  });
});

describe("flow validator", () => {
  it("passes a valid FlowAtlasSpec", () => {
    const res = validateFlowAtlasSpec(sampleOrderFlowSpec());
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.stats).toMatchObject({
      lanes: 2,
      services: 2,
      nodes: 3,
      edges: 2,
      concepts: 5,
      configs: 1,
      logicExplainers: 1,
    });
  });

  it("catches overlapping nodes, dangling edges, dangling configs/enums, and invalid jumps", () => {
    const bad = sampleOrderFlowSpec();
    bad.nodes[1]!.x = bad.nodes[0]!.x + 10;
    bad.nodes[1]!.y = bad.nodes[0]!.y + 10;
    bad.edges.push({ id: "e_bad", from: "missing_src", to: "n_pay_exec" });
    bad.nodes[0]!.configRef = "missing_cfg";
    bad.nodes[0]!.quickEnums = ["missing_enum"];
    bad.logicExplainers![0]!.jumps!.push({ type: "node", id: "missing_node", label: "bad" });

    const res = validateFlowAtlasSpec(bad);
    expect(res.valid).toBe(false);
    const codes = res.errors.map((e) => e.code);
    expect(codes).toContain("NODE_OVERLAP");
    expect(codes).toContain("DANGLING_EDGE_FROM");
    expect(codes).toContain("DANGLING_CONFIG_REF");
    expect(codes).toContain("DANGLING_QUICK_ENUM");
    expect(codes).toContain("DANGLING_EXPLAINER_JUMP");
  });
});

describe("flow importer & hydrator", () => {
  it("supports dry_run preview, imports and deduplicates assets, wires refs, and hydrates live updates", async () => {
    const store = createInMemoryMirrorStore();
    const spec = sampleOrderFlowSpec();

    // 1. dry_run should not mutate store
    const dry = await importFlowAtlasSpec(store, {
      spec,
      slug: "order-payment-e2e",
      folder_path: "trade",
      dry_run: true,
    });
    expect(dry.dry_run).toBe(true);
    expect(dry.validation.valid).toBe(true);
    expect(dry.summary.created).toBeGreaterThanOrEqual(7);
    expect(store.items.size).toBe(0);

    // 2. Real import extracts services/configs/concepts and binds refItemId
    const imported = await importFlowAtlasSpec(store, {
      spec,
      slug: "order-payment-e2e",
      folder_path: "trade",
    });
    expect(imported.dry_run).toBe(false);
    expect(imported.flow_item).toBeDefined();
    expect(imported.flow_item!.category).toBe("flows");
    const wiredSpec = imported.flow_item!.payload.spec as FlowAtlasSpec;
    expect(wiredSpec.services[0]?.refItemId).toBeTruthy();
    expect(wiredSpec.configs?.payment_routing_rules?.refItemId).toBeTruthy();
    expect(wiredSpec.concepts.find((c) => c.id === "c_order_status")?.refItemId).toBeTruthy();

    // Auto-derived links were recorded
    const links = store.autoLinks.get(imported.flow_item!.id) ?? [];
    expect(links.length).toBeGreaterThanOrEqual(5);
    expect(extractDerivedLinksFromFlowSpec(wiredSpec).length).toBe(links.length);

    // 3. Second import with reuse deduplicates all extracted assets
    const second = await importFlowAtlasSpec(store, {
      spec,
      slug: "order-payment-e2e-v2",
      folder_path: "trade",
      conflict_strategy: "reuse",
    });
    expect(second.summary.reused).toBeGreaterThanOrEqual(6);
    expect(second.summary.created).toBe(1); // only the new flow item itself

    // 4. Updating the shared enum/config in Mirror live-hydrates into the Flow Atlas
    const enumId = wiredSpec.concepts.find((c) => c.id === "c_order_status")!.refItemId!;
    await store.updateMirrorItem(enumId, {
      plain: "更新后的订单主状态机大白话",
      payload: {
        valueType: "int",
        values: [
          { value: "0", name: "CREATED", desc: "新建", status: "active" },
          { value: "1", name: "PAID", desc: "已支付", status: "active" },
          { value: "3", name: "REFUNDED", desc: "已退款", status: "active" },
        ],
      },
    });
    const refIds = collectFlowSpecRefIds(wiredSpec);
    expect(refIds).toContain(enumId);
    const hydrated = hydrateFlowSpec(wiredSpec, store.items);
    const hydratedEnum = hydrated.spec.concepts.find((c) => c.id === "c_order_status")!;
    expect(hydratedEnum.plain).toBe("更新后的订单主状态机大白话");
    expect(hydratedEnum.values).toHaveLength(3);
    expect(hydratedEnum.values![2]).toEqual(["3", "REFUNDED", "已退款"]);
    expect(hydrated.resolvedItems[enumId]?.slug).toBe("order-status");

    // 5. Updating entity/identifier/rule markdown_body and code live-hydrates into concepts
    const entityConcept = wiredSpec.concepts.find((c) => c.refCategory === "entities");
    const idConcept = wiredSpec.concepts.find((c) => c.refCategory === "identifiers");
    const ruleConcept = wiredSpec.concepts.find((c) => c.refCategory === "rules");
    expect(entityConcept?.refItemId).toBeTruthy();
    expect(idConcept?.refItemId).toBeTruthy();
    expect(ruleConcept?.refItemId).toBeTruthy();

    await store.updateMirrorItem(entityConcept!.refItemId!, {
      markdown_body: "更新后的实体详细说明",
      payload: { kind: "domain", schemaCode: "struct OrderV2 { id: i64 }", fields: [] },
    });
    await store.updateMirrorItem(idConcept!.refItemId!, {
      markdown_body: "",
      payload: { kind: "id", mappingNotes: "雪花 ID v2 换算规则", confusionWarnings: [] },
    });
    await store.updateMirrorItem(ruleConcept!.refItemId!, {
      markdown_body: "更新后的规则说明",
      payload: { ruleKind: "transform", fromTo: "A -> B -> C", why: "新风控策略", pseudocode: "if amount > 100 { verify() }" },
    });

    const hydrated2 = hydrateFlowSpec(wiredSpec, store.items);
    const hEnt = hydrated2.spec.concepts.find((c) => c.id === entityConcept!.id)!;
    const hId = hydrated2.spec.concepts.find((c) => c.id === idConcept!.id)!;
    const hRule = hydrated2.spec.concepts.find((c) => c.id === ruleConcept!.id)!;
    expect(hEnt.desc).toBe("更新后的实体详细说明");
    expect(hEnt.code).toBe("struct OrderV2 { id: i64 }");
    expect(hId.desc).toBe("雪花 ID v2 换算规则");
    expect(hRule.desc).toBe("更新后的规则说明");
    expect(hRule.fromTo).toBe("A -> B -> C");
    expect(hRule.why).toBe("新风控策略");
    expect(hRule.code).toBe("if amount > 100 { verify() }");
  });
});
