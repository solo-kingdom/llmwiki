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
  collectFlowSpecDrillDownSlugs,
  collectFlowSpecRefIds,
  extractDerivedLinksFromFlowSpec,
  hydrateFlowSpec,
} from "./flow_hydrator.js";
import { importFlowAtlasSpec, importFlowAtlasSpecBatch } from "./flow_importer.js";
import { validateFlowAtlasSpec, validateMirrorAtlasPayload } from "./flow_validator.js";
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
  it("defines 8 converged top-level categories (canvas first + 2 atlases + 5 registries) in canonical order", () => {
    expect(MIRROR_CATEGORIES.map((c) => c.key)).toEqual([
      "canvas",
      "architecture",
      "flows",
      "entities",
      "enums",
      "configs",
      "data",
      "interfaces",
    ]);
    expect(MIRROR_CATEGORIES.filter((c) => c.group === "canvas").map((c) => c.key)).toEqual([
      "canvas",
    ]);
    expect(MIRROR_CATEGORIES.filter((c) => c.group === "atlas").map((c) => c.key)).toEqual([
      "architecture",
      "flows",
    ]);
    expect(parseMirrorCategory("CANVAS")).toBe("canvas");
    expect(parseMirrorCategory("FLOWS")).toBe("flows");
    expect(parseMirrorCategory("architecture")).toBe("architecture");
    expect(() => parseMirrorCategory("identifiers")).toThrow();
    expect(() => parseMirrorCategory("rules")).toThrow();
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
  it("validates payloads for all 7 categories (architecture & flows share FlowAtlasSpec)", () => {
    expect(validateMirrorPayload("architecture", { spec: sampleOrderFlowSpec() })).toHaveProperty("spec");
    expect(
      validateMirrorPayload("entities", {
        storage: [{ layer: "MySQL", location: "trade.orders", pk: "order_id" }],
        fields: [{ name: "id", type: "int64" }],
      }),
    ).toMatchObject({
      kind: "domain",
      storage: [{ layer: "MySQL", location: "trade.orders", pk: "order_id" }],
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
    expect(validateMirrorPayload("flows", { spec: sampleOrderFlowSpec() })).toHaveProperty("spec");
    expect(() => validateMirrorPayload("architecture", {})).toThrow();
    expect(() => validateMirrorPayload("flows", {})).toThrow();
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

  it("enforces built-in flow-atlas checks (secrets, uses, quickEntities, quality warnings)", () => {
    const spec = sampleOrderFlowSpec();
    spec.configs!.payment_routing_rules!.content = '{"api_key": "super_real_secret_token_987654321"}';
    spec.nodes[0]!.quickEntities = ["missing_entity_ref"];
    spec.nodes[0]!.flow = [
      {
        depth: 0,
        text: "Step1 读取订单",
        uses: [{ kind: "config", ref: "missing_cfg_use", op: "读" }],
      },
      { depth: 2, text: "在迭代器回调内执行校验" },
    ];
    spec.services[0]!.name = "order-service / payment-service";
    spec.concepts.push({
      id: "c_bad_map_id",
      cat: "entity",
      name: "RuleGroupId",
      plain: "内存映射表 map[int64]bool",
      nodes: ["n_order_create"],
      desc: "map[int64]bool",
    });

    const res = validateFlowAtlasSpec(spec);
    expect(res.valid).toBe(false);
    const errCodes = res.errors.map((e) => e.code);
    expect(errCodes).toContain("SECRET_LEAK");
    expect(errCodes).toContain("DANGLING_QUICK_ENTITY");
    expect(errCodes).toContain("DANGLING_STEP_USE");

    const warnCodes = res.warnings.map((w) => w.code);
    expect(warnCodes).toContain("MIXED_DEPLOYED_SERVICES");
    expect(warnCodes).toContain("FLOW_DEPTH_JUMP");
    expect(warnCodes).toContain("GENERIC_STEP_LABEL");
    expect(warnCodes).toContain("REDUNDANT_ITERATOR_CALLBACK");
    expect(warnCodes).toContain("MAP_NAMED_AS_ID");

    const clean = sampleOrderFlowSpec();
    clean.configs!.payment_routing_rules!.content = '{"api_key": "<redacted>"}';
    expect(validateFlowAtlasSpec(clean).valid).toBe(true);
  });

  it("preserves meta.mode and logical layout hints and scopes flow[] warnings by mode", () => {
    const stdSpec = sampleOrderFlowSpec();
    stdSpec.meta.mode = "standard";
    stdSpec.nodes[2]!.col = 1;
    stdSpec.nodes[2]!.tier = "main";
    stdSpec.nodes[2]!.order = 0;
    delete stdSpec.nodes[2]!.flow;

    const parsed = validateMirrorPayload("flows", { spec: stdSpec }) as { spec: FlowAtlasSpec };
    expect(parsed.spec.meta.mode).toBe("standard");
    expect(parsed.spec.nodes[2]).toMatchObject({ col: 1, tier: "main", order: 0 });

    const stdCheck = validateFlowAtlasSpec(stdSpec);
    expect(stdCheck.valid).toBe(true);
    expect(stdCheck.warnings.map((w) => w.code)).not.toContain("MAINLINE_PROCESS_MISSING_FLOW");

    const deepSpec = sampleOrderFlowSpec();
    deepSpec.meta.mode = "deep";
    delete deepSpec.nodes[2]!.flow;
    const deepCheck = validateFlowAtlasSpec(deepSpec);
    expect(deepCheck.valid).toBe(true);
    expect(deepCheck.warnings.map((w) => w.code)).toContain("MAINLINE_PROCESS_MISSING_FLOW");
  });

  it("rejects empty shells, legacy node_legacy stubs, and isolated non-diagram specs while accepting layered architectures", () => {
    // 1. Missing spec in payload
    const missingSpec = validateMirrorAtlasPayload("architecture", {});
    expect(missingSpec.valid).toBe(false);
    expect(missingSpec.errors.map((e) => e.code)).toContain("ATLAS_SPEC_REQUIRED");

    // 2. Empty canvas
    const emptyCheck = validateFlowAtlasSpec(
      { meta: { title: "空架构", width: 1200, height: 500 }, lanes: [], services: [], nodes: [], edges: [], concepts: [] },
      { category: "architecture" },
    );
    expect(emptyCheck.valid).toBe(false);
    expect(emptyCheck.errors.map((e) => e.code)).toContain("ATLAS_NOT_A_DIAGRAM");

    // 3. Legacy single-node migration placeholder (migration v23 shape)
    const legacyStub = {
      meta: { title: "单服务卡片", width: 1200, height: 520 },
      lanes: [{ id: "lane_main", label: "service", x: 40, y: 80, w: 1120, h: 380 }],
      services: [],
      nodes: [
        { id: "node_legacy", entity: "order-service", name: "order-service", kind: "process", lane: "lane_main", x: 120, y: 160, w: 260, h: 84 },
      ],
      edges: [],
      concepts: [],
    };
    const legacyCheck = validateFlowAtlasSpec(legacyStub, { category: "architecture" });
    expect(legacyCheck.valid).toBe(false);
    expect(legacyCheck.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining(["ATLAS_LEGACY_PLACEHOLDER", "ATLAS_NOT_A_DIAGRAM"]),
    );

    // 4. Isolated nodes with no edges, no nesting, no multi-lane layering, and no service grouping
    const isolatedSpec = {
      meta: { title: "散卡片", width: 1200, height: 520 },
      lanes: [{ id: "lane_only", label: "默认", x: 40, y: 80, w: 1120, h: 380 }],
      services: [],
      nodes: [
        { id: "n1", entity: "A", name: "A", kind: "process", lane: "lane_only", x: 100, y: 160, w: 180, h: 80 },
        { id: "n2", entity: "B", name: "B", kind: "process", lane: "lane_only", x: 400, y: 160, w: 180, h: 80 },
      ],
      edges: [],
      concepts: [],
    };
    const isolatedArch = validateFlowAtlasSpec(isolatedSpec, { category: "architecture" });
    expect(isolatedArch.valid).toBe(false);
    expect(isolatedArch.errors.map((e) => e.code)).toContain("ATLAS_NO_TOPOLOGY_STRUCTURE");

    // 5. Static multi-lane layered architecture (no edges, 2 lanes with nodes across layers) is valid for architecture, rejected for flows
    const layeredArchSpec = {
      meta: { title: "系统分层架构", width: 1200, height: 520 },
      lanes: [
        { id: "lane_gw", label: "接入层", x: 40, y: 60, w: 1120, h: 180 },
        { id: "lane_core", label: "核心服务层", x: 40, y: 260, w: 1120, h: 180 },
      ],
      services: [],
      nodes: [
        { id: "n_gw", entity: "Gateway", name: "API 网关", kind: "hub", lane: "lane_gw", x: 100, y: 100, w: 200, h: 80, plain: "统一入口网关" },
        { id: "n_core", entity: "OrderCore", name: "订单核心", kind: "process", lane: "lane_core", x: 100, y: 300, w: 200, h: 80, plain: "订单主域服务" },
      ],
      edges: [],
      concepts: [],
    };
    expect(validateFlowAtlasSpec(layeredArchSpec, { category: "architecture" }).valid).toBe(true);
    const layeredAsFlow = validateFlowAtlasSpec(layeredArchSpec, { category: "flows" });
    expect(layeredAsFlow.valid).toBe(false);
    expect(layeredAsFlow.errors.map((e) => e.code)).toContain("ATLAS_NO_TOPOLOGY_STRUCTURE");

    // 6. Long narrative markdown_body with sparse diagram emits ATLAS_NARRATIVE_HEAVY warning
    const longMdCheck = validateFlowAtlasSpec(layeredArchSpec, {
      category: "architecture",
      markdownBody: "这是一篇很长的架构说明文档。".repeat(200),
    });
    expect(longMdCheck.valid).toBe(true);
    expect(longMdCheck.warnings.map((w) => w.code)).toContain("ATLAS_NARRATIVE_HEAVY");

    // 7. Single-lane step-heavy spec placed in architecture emits ARCHITECTURE_LOOKS_LIKE_FLOW warning
    const flowLikeInArch = {
      meta: { title: "疑似流程的步骤图", width: 1200, height: 520 },
      lanes: [{ id: "lane_1", label: "主干", x: 40, y: 80, w: 1120, h: 360 }],
      services: [],
      nodes: [
        {
          id: "n_s1",
          entity: "Parse",
          name: "解析请求",
          kind: "process",
          lane: "lane_1",
          x: 100,
          y: 160,
          w: 200,
          h: 80,
          flow: [{ depth: 0, text: "解析入参" }],
        },
        {
          id: "n_s2",
          entity: "Score",
          name: "排序打分",
          kind: "process",
          lane: "lane_1",
          x: 420,
          y: 160,
          w: 200,
          h: 80,
          pseudocode: "算法 Score() 结束算法",
        },
      ],
      edges: [{ id: "e_1", from: "n_s1", to: "n_s2" }],
      concepts: [],
    };
    const flowLikeCheck = validateFlowAtlasSpec(flowLikeInArch, { category: "architecture" });
    expect(flowLikeCheck.valid).toBe(true);
    expect(flowLikeCheck.warnings.map((w) => w.code)).toContain("ARCHITECTURE_LOOKS_LIKE_FLOW");
  });
});

describe("flow importer & hydrator", () => {
  it("supports dry_run preview, imports and deduplicates registry assets, supports architecture target, and hydrates live updates", async () => {
    const store = createInMemoryMirrorStore();
    const spec = sampleOrderFlowSpec();
    spec.concepts[0]!.storage = [{ layer: "MySQL", location: "trade.orders", pk: "order_id" }];
    spec.concepts[0]!.fields = [["order_id", "int64", "订单主键"]];

    const dry = await importFlowAtlasSpec(store, {
      spec,
      slug: "order-payment-e2e",
      folder_path: "trade",
      dry_run: true,
    });
    expect(dry.dry_run).toBe(true);
    expect(dry.validation.valid).toBe(true);
    expect(dry.summary.created).toBe(4);
    expect(store.items.size).toBe(0);

    const imported = await importFlowAtlasSpec(store, {
      spec,
      slug: "order-payment-e2e",
      folder_path: "trade",
    });
    expect(imported.dry_run).toBe(false);
    expect(imported.flow_item).toBeDefined();
    expect(imported.flow_item!.category).toBe("flows");
    const wiredSpec = imported.flow_item!.payload.spec as FlowAtlasSpec;
    expect(wiredSpec.services[0]?.refItemId).toBeUndefined();
    expect(wiredSpec.configs?.payment_routing_rules?.refItemId).toBeTruthy();
    expect(wiredSpec.concepts.find((c) => c.id === "c_order_status")?.refItemId).toBeTruthy();
    expect(wiredSpec.concepts.find((c) => c.cat === "id")?.refItemId).toBeUndefined();
    expect(wiredSpec.concepts.find((c) => c.cat === "transform")?.refItemId).toBeUndefined();

    const links = store.autoLinks.get(imported.flow_item!.id) ?? [];
    expect(links.length).toBeGreaterThanOrEqual(3);
    expect(extractDerivedLinksFromFlowSpec(wiredSpec).length).toBe(links.length);

    const archImport = await importFlowAtlasSpec(store, {
      spec,
      target_category: "architecture",
      slug: "trade-overall-arch",
      title: "交易系统整体架构",
      conflict_strategy: "reuse",
    });
    expect(archImport.flow_item?.category).toBe("architecture");
    expect(archImport.summary.reused).toBe(3);
    expect(archImport.summary.created).toBe(1);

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
    const entityConcept = wiredSpec.concepts.find((c) => c.refCategory === "entities");
    expect(entityConcept?.refItemId).toBeTruthy();
    await store.updateMirrorItem(entityConcept!.refItemId!, {
      markdown_body: "更新后的实体详细说明",
      payload: {
        kind: "domain",
        schemaCode: "struct OrderV2 { id: i64 }",
        storage: [{ layer: "Redis", location: "order:draft:{id}", pk: "id" }],
        fields: [{ name: "amount_cents", type: "int64", desc: "金额(分)" }],
      },
    });

    const archSpec = archImport.flow_item!.payload.spec as FlowAtlasSpec;
    archSpec.nodes[0]!.drillDownFlowId = imported.flow_item!.id;
    const refIds = collectFlowSpecRefIds(archSpec);
    expect(refIds).toContain(enumId);
    expect(refIds).toContain(imported.flow_item!.id);
    const hydrated = hydrateFlowSpec(archSpec, store.items);
    const hydratedEnum = hydrated.spec.concepts.find((c) => c.id === "c_order_status")!;
    expect(hydratedEnum.plain).toBe("更新后的订单主状态机大白话");
    expect(hydratedEnum.values).toHaveLength(3);
    expect(hydratedEnum.values![2]).toEqual(["3", "REFUNDED", "已退款"]);
    expect(hydrated.resolvedItems[enumId]?.slug).toBe("order-status");

    const hydratedEntity = hydrated.spec.concepts.find((c) => c.id === entityConcept!.id)!;
    expect(hydratedEntity.desc).toBe("更新后的实体详细说明");
    expect(hydratedEntity.code).toBe("struct OrderV2 { id: i64 }");
    expect(hydratedEntity.storage).toEqual([{ layer: "Redis", location: "order:draft:{id}", pk: "id" }]);
    expect(hydratedEntity.fields).toEqual([["amount_cents", "int64", "金额(分)"]]);
    expect(hydrated.drillDownFlows[imported.flow_item!.id]).toMatchObject({
      category: "flows",
      slug: "order-payment-e2e",
    });
  });

  it("accepts optional FlowAtlasNode icon/metrics and FlowAtlasEdge branchKind while rejecting invalid branchKind", () => {
    const spec = sampleOrderFlowSpec();
    // Legacy spec without icon/metrics/branchKind remains valid
    const legacyRes = validateMirrorPayload("flows", { spec });
    expect((legacyRes.spec as FlowAtlasSpec).nodes).toHaveLength(spec.nodes.length);

    // Enriched spec with icon, metrics, and all branchKind enum values
    const enrichedSpec: FlowAtlasSpec = {
      ...spec,
      nodes: spec.nodes.map((node, idx) =>
        idx === 0
          ? { ...node, icon: "database", metrics: { qps: "12k/s", p99: "18ms" } }
          : node,
      ),
      edges: [
        { ...spec.edges[0]!, branchKind: "fallback" },
        { ...spec.edges[1]!, branchKind: "async" },
        { id: "e_err", from: "n_order_draft", to: "n_pay_rule", branchKind: "error" },
      ],
    };
    const enrichedRes = validateMirrorPayload("flows", { spec: enrichedSpec });
    const parsedEnriched = enrichedRes.spec as FlowAtlasSpec;
    expect(parsedEnriched.nodes[0]?.icon).toBe("database");
    expect(parsedEnriched.nodes[0]?.metrics).toEqual({ qps: "12k/s", p99: "18ms" });
    expect(parsedEnriched.edges.map((e) => e.branchKind)).toEqual(["fallback", "async", "error"]);

    // Invalid branchKind is rejected by schema
    const invalidSpec = {
      ...spec,
      edges: [{ ...spec.edges[0]!, branchKind: "invalid_branch" }],
    };
    expect(() => validateMirrorPayload("flows", { spec: invalidSpec })).toThrow(/invalid flows payload/i);
  });

  it("preserves explicit plain, resolves drillDownFlowSlug & parent_flow_slug, supports batch flows[], and ignores embedded library repos in mixed-service check", async () => {
    const store = createInMemoryMirrorStore();

    // Embedded shared library in repo must NOT emit MIXED_DEPLOYED_SERVICES when svc.name is a single service
    const singleSvcSpec = sampleOrderFlowSpec();
    singleSvcSpec.services[0]!.name = "order-service";
    singleSvcSpec.services[0]!.repo = "services/order-service + libs/payment-client";
    const singleVal = validateFlowAtlasSpec(singleSvcSpec);
    expect(singleVal.valid).toBe(true);
    expect(singleVal.warnings.map((w) => w.code)).not.toContain("MIXED_DEPLOYED_SERVICES");

    // 1. Explicit plain preserved on create & update, fallback to subtitle when omitted
    const parentSpec = sampleOrderFlowSpec();
    parentSpec.nodes[0]!.drillDownFlowSlug = "checkout-detail-subflow";
    const childSpec = sampleOrderFlowSpec();
    childSpec.meta.title = "下单校验子流程";
    childSpec.meta.subtitle = "L1 细化校验步骤";

    const batchRes = await importFlowAtlasSpecBatch(store, [
      {
        spec: parentSpec,
        slug: "checkout-parent-flow",
        title: "结账主流程",
        plain: "自定义的 L0 结账主流程白话说明",
        folder_path: "trade",
        extract_assets: false,
      },
      {
        spec: childSpec,
        slug: "checkout-detail-subflow",
        title: "下单校验子流程",
        parent_flow_slug: "checkout-parent-flow",
        folder_path: "trade",
        extract_assets: false,
      },
    ]);
    expect(batchRes.valid).toBe(true);
    expect(batchRes.items).toHaveLength(2);
    const parentItem = batchRes.items[0]!.flow_item!;
    const childItem = batchRes.items[1]!.flow_item!;
    expect(parentItem.plain).toBe("自定义的 L0 结账主流程白话说明");
    expect(childItem.plain).toBe("L1 细化校验步骤");
    expect(childItem.parent_flow_id).toBe(parentItem.id);

    // Pass 2 resolved forward drillDownFlowSlug -> drillDownFlowId and synced drill_down mirror_links
    const persistedParentSpec = parentItem.payload.spec as FlowAtlasSpec;
    expect(persistedParentSpec.nodes[0]!.drillDownFlowId).toBe(childItem.id);
    expect(
      store.autoLinks.get(parentItem.id)?.some(
        (l) => l.relation === "drill_down" && l.target_id === childItem.id,
      ),
    ).toBe(true);

    // Re-importing without plain preserves existing plain; explicit plain updates it
    const reimportKeep = await importFlowAtlasSpec(store, {
      spec: parentSpec,
      slug: "checkout-parent-flow",
      extract_assets: false,
    });
    expect(reimportKeep.flow_item?.plain).toBe("自定义的 L0 结账主流程白话说明");
    const reimportUpdate = await importFlowAtlasSpec(store, {
      spec: parentSpec,
      slug: "checkout-parent-flow",
      plain: "更新后的 L0 结账说明",
      extract_assets: false,
    });
    expect(reimportUpdate.flow_item?.plain).toBe("更新后的 L0 结账说明");

    // 2. Lazy hydration via drillDownFlowSlug when L0 was imported before L1 (without drillDownFlowId persisted)
    const lazySpec = sampleOrderFlowSpec();
    lazySpec.nodes[0]!.drillDownFlowSlug = "checkout-detail-subflow";
    expect(collectFlowSpecDrillDownSlugs(lazySpec)).toEqual(["checkout-detail-subflow"]);
    const slugMap = new Map<string, MirrorItem>([["checkout-detail-subflow", childItem]]);
    const hydrated = hydrateFlowSpec(lazySpec, store.items, slugMap);
    expect(hydrated.spec.nodes[0]!.drillDownFlowId).toBe(childItem.id);
    expect(hydrated.drillDownFlows[childItem.id]?.slug).toBe("checkout-detail-subflow");
  });

  it("validates flow-atlas latest contract rules (uses[config] concept hint, long nospace token, sample secrets, quality & geometry warnings)", () => {
    const spec = sampleOrderFlowSpec();
    spec.meta.mode = "deep";
    spec.configs!.payment_routing_rules!.content = '{"endpoint":"https://example.com/v1"}\n...\n';
    spec.nodes[2]!.subtitle = "[待] 路由扣款";
    spec.nodes[2]!.pseudocode = "for k, v := range rules { return v }";
    spec.nodes[2]!.flow = [
      {
        depth: 0,
        tag: "超长宏",
        text: "展开超长无空格串 MACRO_VERY_LONG_PACKED_IDENTIFIER_WITHOUT_SPACES_0123456789 并检查路径 internal/order/create_handler_with_long_subpath.go:10-42 与 https://example.invalid/very/long/url/without/spaces/segment/1234567890",
        uses: [
          {
            kind: "config",
            ref: "c_pay_cfg",
            op: "读",
            note: "PACKED_NOTE_TOKEN_WITHOUT_ANY_WHITESPACE_OR_BREAK_0123456789",
          },
          {
            kind: "entity",
            ref: "c_order_entity",
            op: "读",
          },
        ],
        sample: {
          blocks: [
            {
              label: "泄露样例",
              code: "Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz123456",
            },
          ],
        },
      },
    ];
    spec.concepts!.push({
      id: "c_pay_status",
      cat: "enum",
      name: "PayStatus",
      alias: "pay/status.go:12",
      plain: "支付状态枚举",
      nodes: ["n_pay_exec"],
      desc: "支付侧状态",
      values: [
        ["0", "INIT", "初始"],
        ["1", "OK", "成功"],
      ],
    });
    // Force an edge crossing node n_pay_rule
    spec.edges![0]!.points = [
      [320, 160],
      [1160, 160],
    ];

    const res = validateFlowAtlasSpec(spec, { category: "flows" });
    expect(res.valid).toBe(false);
    const errCodes = res.errors.map((e) => e.code);
    expect(errCodes).toContain("DANGLING_STEP_USE");
    expect(res.errors.some((e) => e.code === "DANGLING_STEP_USE" && e.message.includes("points to a concept id"))).toBe(true);
    expect(errCodes).toContain("SECRET_LEAK");

    const warnCodes = res.warnings.map((w) => w.code);
    expect(warnCodes).toContain("LONG_NOSPACE_TOKEN");
    expect(warnCodes).toContain("MISSING_STEP_USE_NOTE");
    expect(warnCodes).toContain("PSEUDOCODE_LANG_NOISE");
    expect(warnCodes).toContain("FAKE_OR_TRUNCATED_CONFIG");
    expect(warnCodes).toContain("FORBIDDEN_CANVAS_BADGE");
    expect(warnCodes).toContain("CONCEPT_ALIAS_POLLUTION");
    expect(warnCodes).toContain("ENUM_NUMERIC_OVERLAP");
    expect(warnCodes).toContain("MAINLINE_PROCESS_MISSING_IO");
    expect(warnCodes).toContain("EDGE_CROSSES_NODE");
    // Ensure URL and plain file path did NOT trigger LONG_NOSPACE_TOKEN
    const longTokMsgs = res.warnings.filter((w) => w.code === "LONG_NOSPACE_TOKEN").map((w) => w.message);
    expect(longTokMsgs.every((m) => !m.includes("example.invalid") && !m.includes("internal/order"))).toBe(true);
  });
});
