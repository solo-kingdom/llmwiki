import fs from "node:fs"
import path from "node:path"
import { expect, test, type Page } from "@playwright/test"

const sampleSpace = {
  id: "personal",
  name: "演示空间",
  description: "Free Canvas E2E verification space",
  kind: "private",
  visibility: "private",
  allow_public: false,
  mirror_enabled: true,
  sort_order: 0,
  role: "admin",
  mounted_space_ids: [],
}

const canvasFolders = [
  {
    id: "f-commerce",
    space_id: "personal",
    category: "canvas",
    path: "commerce",
    display_name: "电商交易项目",
    description: "电商交易域所有自由画布与子模块",
    sort_order: 1,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
  },
  {
    id: "f-commerce-checkout",
    space_id: "personal",
    category: "canvas",
    path: "commerce/checkout",
    display_name: "下单结算域",
    description: "下单、支付与记账核心模块",
    sort_order: 1,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
  },
  {
    id: "f-risk",
    space_id: "personal",
    category: "canvas",
    path: "risk-platform",
    display_name: "通用风控中台",
    description: "跨项目复用的实时风控能力模块",
    sort_order: 2,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
  },
]

const baseSummaries = [
  {
    id: "canvas-panorama",
    space_id: "personal",
    category: "canvas",
    folder_path: "",
    slug: "multi-project-panorama",
    title: "跨项目交易与风控全景",
    subtitle: "顶层跨项目入口",
    plain: "串联电商交易主链路与风控中台，展示从下单接单、风控拦截到支付清算的完整业务逻辑。",
    aliases: [],
    source_ref: "",
    status: "verified",
    verified_at: "2026-12-24",
    tags: ["panorama", "commerce", "risk"],
    parent_flow_id: null,
    sort_order: 1,
    version: 1,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-24T08:00:00Z",
  },
  {
    id: "canvas-order",
    space_id: "personal",
    category: "canvas",
    folder_path: "commerce/checkout",
    slug: "order-entry",
    title: "订单接入中心",
    subtitle: "Order Entry",
    plain: "负责幂等接单、库存预占与初始订单态落库。",
    aliases: [],
    source_ref: "commerce/order-service/handler.go",
    status: "verified",
    verified_at: "2026-12-24",
    tags: ["commerce"],
    parent_flow_id: null,
    sort_order: 1,
    version: 1,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-24T07:00:00Z",
  },
  {
    id: "canvas-payment",
    space_id: "personal",
    category: "canvas",
    folder_path: "commerce/checkout",
    slug: "payment-core",
    title: "支付清算核心",
    subtitle: "Payment Core",
    plain: "编排支付渠道路由、大额风控二次复核与账务清结算记账。",
    aliases: [],
    source_ref: "commerce/payment-core/orchestrator.go",
    status: "verified",
    verified_at: "2026-12-24",
    tags: ["commerce", "payment"],
    parent_flow_id: null,
    sort_order: 2,
    version: 1,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-24T07:30:00Z",
  },
  {
    id: "canvas-channel-router",
    space_id: "personal",
    category: "canvas",
    folder_path: "commerce/checkout",
    slug: "channel-router",
    title: "支付渠道路由",
    subtitle: "Channel Router",
    plain: "按费率、成功率与商户配额动态选择支付通道。",
    aliases: [],
    source_ref: "commerce/payment-core/router.go",
    status: "verified",
    verified_at: "2026-12-24",
    tags: ["payment"],
    parent_flow_id: null,
    sort_order: 3,
    version: 1,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-24T06:00:00Z",
  },
  {
    id: "canvas-ledger",
    space_id: "personal",
    category: "canvas",
    folder_path: "commerce/checkout",
    slug: "ledger-posting",
    title: "清结算账务记账",
    subtitle: "Ledger Posting",
    plain: "双分录记账并输出日终对账流水。",
    aliases: [],
    source_ref: "commerce/ledger/posting.go",
    status: "verified",
    verified_at: "2026-12-24",
    tags: ["ledger"],
    parent_flow_id: null,
    sort_order: 4,
    version: 1,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-24T06:10:00Z",
  },
  {
    id: "canvas-risk-shared",
    space_id: "personal",
    category: "canvas",
    folder_path: "risk-platform",
    slug: "risk-shared",
    title: "共享风控引擎",
    subtitle: "Risk Engine",
    plain: "跨项目共享实时风控评估能力，输出 PASS / CHALLENGE / REJECT 决策。",
    aliases: [],
    source_ref: "risk-platform/engine/evaluate.go",
    status: "verified",
    verified_at: "2026-12-24",
    tags: ["risk", "shared"],
    parent_flow_id: null,
    sort_order: 1,
    version: 1,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-24T06:20:00Z",
  },
  {
    id: "arch-main",
    space_id: "personal",
    category: "architecture",
    folder_path: "",
    slug: "platform-arch",
    title: "平台整体架构图",
    subtitle: "",
    plain: "服务分层拓扑图",
    aliases: [],
    source_ref: "",
    status: "verified",
    verified_at: "2026-12-24",
    tags: [],
    parent_flow_id: null,
    sort_order: 1,
    version: 1,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
  },
  {
    id: "ent-order",
    space_id: "personal",
    category: "entities",
    folder_path: "",
    slug: "order-record",
    title: "OrderRecord",
    subtitle: "订单核心实体",
    plain: "交易订单主记录",
    aliases: ["t_orders"],
    source_ref: "commerce/models/order.go",
    status: "verified",
    verified_at: "2026-12-24",
    tags: [],
    parent_flow_id: null,
    sort_order: 1,
    version: 1,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
  },
]

const payloadsById: Record<string, Record<string, unknown>> = {
  "canvas-panorama": {
    moduleKind: "project",
    tone: "indigo",
    owner: "platform-arch",
    metrics: { SLA: "99.95%", QPS: "3.2k" },
    logic: {
      summary: "跨电商交易与风控中台的端到端业务全景图：订单创建后先过共享风控初审，放行后进入嵌套展开的支付清算核心。",
      triggers: ["用户提交订单 HTTP POST /orders"],
      inputs: "OrderDraft + UserSession",
      outputs: "PaidOrder + SettlementLedger",
      rules: [
        {
          id: "r-pan-1",
          title: "风控前置强阻断",
          condition: "risk_decision == REJECT",
          action: "立即拒绝下单并释放预占库存，禁止进入支付环节",
          severity: "guard",
          tag: "安全",
        },
      ],
      steps: ["接单并幂等落库", "同步调用共享风控初审", "进入支付清算核心完成选路与记账"],
      pseudocode: "if risk.evaluate(order) != PASS:\n  release_stock(order)\n  return REJECT\nreturn payment_core.settle(order)",
      notes: ["共享风控引擎同时被顶层入口与支付清算核心复用"],
    },
    canvas: {
      gridSize: 12,
      defaultExpandDepth: 1,
      layoutMode: "hybrid",
      groups: [
        { id: "grp-commerce", title: "交易与风控核心链路", subtitle: "commerce · risk-platform", tone: "indigo", x: 36, y: 36, w: 804, h: 336 },
      ],
      nodes: [
        {
          id: "n-order",
          nodeType: "module",
          targetId: "canvas-order",
          targetCategory: "canvas",
          targetSlug: "order-entry",
          displayMode: "card",
          variant: "card",
          parentGroupId: "grp-commerce",
          roleLabel: "接单入口",
          x: 60,
          y: 96,
          w: 216,
          h: 82,
        },
        {
          id: "n-risk",
          nodeType: "module",
          targetId: "canvas-risk-shared",
          targetCategory: "canvas",
          targetSlug: "risk-shared",
          displayMode: "card",
          variant: "pill",
          parentGroupId: "grp-commerce",
          roleLabel: "下单前初审",
          localNote: "此环节仅做毫秒级规则拦截，不阻塞短信二次核验。",
          x: 336,
          y: 116,
          w: 196,
          h: 42,
        },
        {
          id: "n-payment",
          nodeType: "module",
          targetId: "canvas-payment",
          targetCategory: "canvas",
          targetSlug: "payment-core",
          displayMode: "nested",
          variant: "panel",
          parentGroupId: "grp-commerce",
          roleLabel: "资金清算",
          x: 588,
          y: 84,
          w: 228,
          h: 148,
        },
        {
          id: "n-note",
          nodeType: "note",
          variant: "note",
          title: "跨项目复用约定",
          body: "共享风控引擎在下单前与大额支付时各复用一次，源实体修改全图实时同步。",
          x: 60,
          y: 236,
          w: 224,
          h: 108,
        },
        {
          id: "n-ent",
          nodeType: "mirror_item",
          variant: "pill",
          targetId: "ent-order",
          targetCategory: "entities",
          targetSlug: "order-record",
          roleLabel: "主表状态",
          x: 888,
          y: 84,
          w: 212,
          h: 38,
        },
        {
          id: "n-arch",
          nodeType: "mirror_item",
          variant: "pill",
          targetId: "arch-main",
          targetCategory: "architecture",
          targetSlug: "platform-arch",
          roleLabel: "服务拓扑",
          x: 888,
          y: 142,
          w: 212,
          h: 38,
        },
        {
          id: "n-wiki",
          nodeType: "wiki_document",
          variant: "pill",
          targetId: "doc-guide",
          targetSlug: "payment-guide",
          roleLabel: "结算规范",
          x: 888,
          y: 200,
          w: 212,
          h: 38,
        },
      ],
      edges: [
        {
          id: "e1",
          from: "n-order",
          to: "n-risk",
          label: "初审校验",
          edgeKind: "sync",
          condition: "order.amount > 0",
          plain: "下单后同步请求风控引擎做设备与黑名单初审",
          dataContract: "RiskEvalRequest",
        },
        {
          id: "e2",
          from: "n-risk",
          to: "n-payment",
          label: "风控放行",
          edgeKind: "flow",
          condition: "decision == PASS",
          plain: "初审通过后携带签发令牌进入支付清算核心",
          dataContract: "RiskPassToken",
        },
        {
          id: "e3",
          from: "n-payment",
          to: "n-ent",
          label: "订单落库",
          edgeKind: "data",
          plain: "持久化待支付订单记录",
        },
        {
          id: "e4",
          from: "n-payment",
          to: "n-arch",
          edgeKind: "async",
          plain: "对应平台分层架构图",
        },
        {
          id: "e5",
          from: "n-payment",
          to: "n-wiki",
          edgeKind: "data",
          plain: "参考清结算对账规范文档",
        },
        {
          id: "e6",
          from: "n-order",
          to: "n-ent",
          label: "初始落单",
          edgeKind: "async",
          plain: "下单即写入订单主表初始态",
        },
      ],
    },
  },
  "canvas-order": {
    moduleKind: "domain",
    tone: "teal",
    owner: "commerce-team",
    logic: {
      summary: "承接客户端下单请求，完成幂等防重与库存预占。",
      triggers: ["POST /api/orders"],
      inputs: "CreateOrderReq",
      outputs: "OrderDraft",
      rules: [
        { id: "r-ord-1", title: "幂等键防重", condition: "idempotency_key exists", action: "直接返回已有订单号", severity: "key" },
        { id: "r-ord-2", title: "库存超时释放", condition: "unpaid > 15m", action: "自动关单并回补库存", severity: "guard" },
      ],
      steps: ["校验幂等键", "预占 SKU 库存", "写入待支付订单"],
    },
    canvas: { gridSize: 12, defaultExpandDepth: 1, groups: [], nodes: [], edges: [] },
  },
  "canvas-payment": {
    moduleKind: "capability",
    tone: "sky",
    owner: "payment-team",
    logic: {
      summary: "完成支付通道择优路由、大额二次风控复核及双分录账务记账。",
      triggers: ["PaymentRequested"],
      inputs: "RiskPassToken + OrderDraft",
      outputs: "PaymentReceipt + LedgerEntry",
      rules: [
        { id: "r-pay-1", title: "大额交易强制复核", condition: "amount >= 50000", action: "二次调用共享风控引擎触发强校验", severity: "guard" },
      ],
      steps: ["执行支付渠道路由", "大额交易二次复核", "提交账务双分录记账"],
    },
    canvas: {
      gridSize: 12,
      defaultExpandDepth: 1,
      groups: [],
      nodes: [
        {
          id: "p-router",
          nodeType: "module",
          targetId: "canvas-channel-router",
          targetCategory: "canvas",
          targetSlug: "channel-router",
          displayMode: "card",
          x: 36,
          y: 48,
          w: 228,
          h: 112,
        },
        {
          id: "p-risk",
          nodeType: "module",
          targetId: "canvas-risk-shared",
          targetCategory: "canvas",
          targetSlug: "risk-shared",
          displayMode: "card",
          roleLabel: "大额复核",
          x: 312,
          y: 48,
          w: 228,
          h: 112,
        },
        {
          id: "p-ledger",
          nodeType: "module",
          targetId: "canvas-ledger",
          targetCategory: "canvas",
          targetSlug: "ledger-posting",
          displayMode: "card",
          x: 588,
          y: 48,
          w: 228,
          h: 112,
        },
        {
          id: "p-guide-doc",
          nodeType: "wiki_document",
          variant: "pill",
          targetId: "doc-guide",
          targetSlug: "payment-guide",
          roleLabel: "对账规范",
          x: 588,
          y: 120,
          w: 228,
          h: 36,
        },
        {
          id: "p-audit-note",
          nodeType: "note",
          title: "清算对账边界",
          body: "T+1 双边核账留痕，异常挂账走风控复核。",
          x: 588,
          y: 180,
          w: 228,
          h: 84,
        },
      ],
      edges: [
        { id: "pe1", from: "p-router", to: "p-risk", label: "大额复核", edgeKind: "control", condition: "amount >= 50000" },
        { id: "pe2", from: "p-risk", to: "p-ledger", label: "扣款入账", edgeKind: "data" },
        { id: "pe3", from: "p-risk", to: "p-guide-doc", edgeKind: "async" },
        { id: "pe4", from: "p-risk", to: "p-audit-note", edgeKind: "async" },
      ],
    },
  },
  "canvas-channel-router": {
    moduleKind: "service",
    tone: "emerald",
    owner: "payment-team",
    logic: {
      summary: "根据实时成功率、手续费率和渠道熔断态动态选择支付通道。",
      rules: [
        {
          id: "r-rt-1",
          title: "按手续费与成功率加权选路",
          condition: "channel.health == UP",
          action: "优先选取综合得分最高的可用支付渠道",
          severity: "key",
        },
        {
          id: "r-rt-2",
          title: "渠道熔断自动切换",
          condition: "error_rate_1m > 5%",
          action: "将故障渠道摘除 5 分钟并平滑切至备用渠道",
          severity: "edge",
        },
      ],
      pseudocode: "candidates = filter(channels, healthy)\nreturn argmax(candidates, score(fee, success_rate))",
    },
    canvas: { gridSize: 12, defaultExpandDepth: 1, groups: [], nodes: [], edges: [] },
  },
  "canvas-ledger": {
    moduleKind: "data",
    tone: "orange",
    owner: "finance-team",
    logic: {
      summary: "借贷平衡双分录记账，保证每笔资金变动可追溯对账。",
      rules: [
        { id: "r-ldg-1", title: "借贷必相等校验", condition: "sum(debit) != sum(credit)", action: "拒绝入账并触发告警", severity: "guard" },
      ],
    },
    canvas: { gridSize: 12, defaultExpandDepth: 1, groups: [], nodes: [], edges: [] },
  },
  "canvas-risk-shared": {
    moduleKind: "service",
    tone: "amber",
    owner: "risk-team",
    logic: {
      summary: "跨业务线共享的实时风控决策引擎，统一管理黑白名单、频控与设备指纹规则。",
      triggers: ["下单前初审", "大额支付复核"],
      inputs: "RiskEvalRequest",
      outputs: "PASS | CHALLENGE | REJECT",
      rules: [
        { id: "r-rk-1", title: "黑名单即时拒单", condition: "device_in_blacklist", action: "返回 REJECT 并记录命中特征", severity: "guard" },
        { id: "r-rk-2", title: "异常高额触发验证", condition: "amount >= 50000", action: "返回 CHALLENGE 要求强核验", severity: "key" },
      ],
    },
    canvas: { gridSize: 12, defaultExpandDepth: 1, groups: [], nodes: [], edges: [] },
  },
}

const usedByMap: Record<string, Array<Record<string, unknown>>> = {
  "canvas-payment": [
    {
      link_id: "lnk-pan-pay",
      source_item_id: "canvas-panorama",
      source_category: "canvas",
      source_slug: "multi-project-panorama",
      source_title: "跨项目交易与风控全景",
      relation: "nests_module",
      node_id: "n-payment",
      display_mode: "nested",
      role_label: "资金清算",
    },
  ],
  "canvas-risk-shared": [
    {
      link_id: "lnk-pan-risk",
      source_item_id: "canvas-panorama",
      source_category: "canvas",
      source_slug: "multi-project-panorama",
      source_title: "跨项目交易与风控全景",
      relation: "references_module",
      node_id: "n-risk",
      display_mode: "card",
      role_label: "下单前初审",
    },
    {
      link_id: "lnk-pay-risk",
      source_item_id: "canvas-payment",
      source_category: "canvas",
      source_slug: "payment-core",
      source_title: "支付清算核心",
      relation: "references_module",
      node_id: "p-risk",
      display_mode: "card",
      role_label: "大额复核",
    },
  ],
  "canvas-channel-router": [
    {
      link_id: "lnk-pay-router",
      source_item_id: "canvas-payment",
      source_category: "canvas",
      source_slug: "payment-core",
      source_title: "支付清算核心",
      relation: "references_module",
      node_id: "p-router",
      display_mode: "card",
    },
  ],
}

function buildHydratedModule(id: string) {
  const sum = baseSummaries.find((s) => s.id === id)!
  const payload = payloadsById[id] as {
    logic?: { rules?: unknown[]; steps?: unknown[] }
    canvas?: { groups?: unknown[]; nodes?: Array<{ displayMode?: string }>; edges?: unknown[] }
  }
  const nodes = payload.canvas?.nodes ?? []
  return {
    id: sum.id,
    slug: sum.slug,
    title: sum.title,
    subtitle: sum.subtitle,
    plain: sum.plain,
    folder_path: sum.folder_path,
    status: sum.status,
    source_ref: sum.source_ref,
    verified_at: sum.verified_at,
    tags: sum.tags,
    version: sum.version,
    payload,
    stats: {
      childCount: nodes.length,
      nestedCount: nodes.filter((n) => n.displayMode === "nested").length,
      edgeCount: payload.canvas?.edges?.length ?? 0,
      groupCount: payload.canvas?.groups?.length ?? 0,
      ruleCount: payload.logic?.rules?.length ?? 0,
      stepCount: payload.logic?.steps?.length ?? 0,
    },
  }
}

function buildItemDetail(id: string, livePayloads: Record<string, Record<string, unknown>>, liveVersions: Record<string, number>) {
  const sum = baseSummaries.find((s) => s.id === id) ?? baseSummaries[0]!
  const payload = livePayloads[sum.id] ?? payloadsById[sum.id] ?? {}
  const version = liveVersions[sum.id] ?? sum.version
  if (sum.category !== "canvas") {
    return {
      ...sum,
      version,
      markdown_body: "",
      payload: { kind: "domain", primaryKey: "order_id", lifecycle: "", schemaCode: "", storage: [], fields: [] },
      references: { outgoing: [], incoming: [] },
    }
  }
  const modules: Record<string, ReturnType<typeof buildHydratedModule>> = {}
  for (const s of baseSummaries) {
    if (s.category === "canvas" && s.id !== sum.id) {
      modules[s.id] = buildHydratedModule(s.id)
    }
  }
  return {
    ...sum,
    version,
    markdown_body: "",
    payload,
    references: { outgoing: [], incoming: [] },
    canvas_hydrated: {
      depth: 2,
      truncated: false,
      total_resolved: Object.keys(modules).length,
      payload,
      modules,
      mirror_items: {
        "ent-order": {
          id: "ent-order",
          category: "entities",
          slug: "order-record",
          title: "OrderRecord",
          subtitle: "订单核心实体",
          plain: "交易订单主记录",
          status: "verified",
          source_ref: "commerce/models/order.go",
          aliases: ["t_orders"],
          payload: {},
        },
        "arch-main": {
          id: "arch-main",
          category: "architecture",
          slug: "platform-arch",
          title: "平台整体架构图",
          subtitle: "",
          plain: "服务分层拓扑图",
          status: "verified",
          source_ref: "",
          aliases: [],
          payload: {},
        },
      },
      wiki_docs: {
        "doc-guide": {
          id: "doc-guide",
          title: "清结算对账规范",
          relative_path: "wiki/commerce/settlement-guide.md",
          doc_type: "spec",
        },
      },
      used_by: usedByMap[sum.id] ?? [],
    },
  }
}

async function setupFreeCanvasRoutes(page: Page) {
  const livePayloads: Record<string, Record<string, unknown>> = structuredClone(payloadsById)
  const liveVersions: Record<string, number> = Object.fromEntries(baseSummaries.map((s) => [s.id, s.version]))
  const patchCalls: Array<{ id: string; body: Record<string, unknown> }> = []
  let layoutCallCount = 0

  await page.route("**/api/v1/**", async (route) => {
    const req = route.request()
    const url = req.url()
    const method = req.method()

    if (url.includes("/auth/me")) {
      return route.fulfill({
        json: {
          auth_required: false,
          authenticated: true,
          auth_kind: "none",
          is_global_admin: true,
          default_space_id: "personal",
          user: { id: "u1", username: "admin", display_name: "管理员", role: "admin" },
          visible_spaces: [sampleSpace],
          role_by_space: { personal: "admin" },
        },
      })
    }
    if (url.includes("/spaces/") && url.includes("/rules")) {
      return route.fulfill({
        json: {
          space_id: "personal",
          write_policies: { structure_policy_mode: "enforce", ingest_review_mode: "off", open_auto_folder_domains: [] },
        },
      })
    }
    if (url.includes("/spaces")) {
      return route.fulfill({ json: { spaces: [sampleSpace], items: [sampleSpace] } })
    }
    if (url.includes("/workspace")) {
      return route.fulfill({ json: { id: "ws1", name: "E2E", mirror_enabled: true } })
    }
    if (url.includes("/mirror/tree")) {
      return route.fulfill({ json: { space_id: "personal", folders: canvasFolders, items: baseSummaries } })
    }
    if (url.includes("/mirror/overview")) {
      return route.fulfill({
        json: {
          space_id: "personal",
          total_items: baseSummaries.length,
          verified_items: baseSummaries.length,
          categories: [
            { category: "canvas", group: "canvas", label: "画布", description: "", total: 6, verified: 6, draft: 0, deprecated: 0 },
            { category: "architecture", group: "atlas", label: "架构", description: "", total: 1, verified: 1, draft: 0, deprecated: 0 },
            { category: "entities", group: "registry", label: "实体", description: "", total: 1, verified: 1, draft: 0, deprecated: 0 },
          ],
          top_canvases: [baseSummaries[0]],
          top_architectures: [baseSummaries[6]],
          top_flows: [],
          recent_items: [baseSummaries[0], baseSummaries[2]],
          fixed_categories: [],
        },
      })
    }
    if (url.includes("/mirror/canvas/layout") && method === "POST") {
      layoutCallCount += 1
      const body = req.postDataJSON() as { payload?: Record<string, unknown> }
      return route.fulfill({
        json: {
          payload: body.payload ?? payloadsById["canvas-panorama"],
          layout_applied: true,
          validation: {
            valid: true,
            errors: [],
            warnings: [],
            stats: { nodes: 5, nestedNodes: 1, edges: 3, groups: 2, rules: 1, steps: 3 },
          },
        },
      })
    }
    const itemMatch = url.match(/\/mirror\/items\/([^/?]+)/)
    if (itemMatch) {
      const id = decodeURIComponent(itemMatch[1]!)
      if (method === "PATCH") {
        const body = req.postDataJSON() as Record<string, unknown>
        patchCalls.push({ id, body })
        if (body.payload && typeof body.payload === "object") {
          livePayloads[id] = body.payload as Record<string, unknown>
        }
        liveVersions[id] = (liveVersions[id] ?? 1) + 1
        return route.fulfill({ json: buildItemDetail(id, livePayloads, liveVersions) })
      }
      return route.fulfill({ json: buildItemDetail(id, livePayloads, liveVersions) })
    }
    return route.fulfill({ json: {} })
  })

  return {
    getPatchCalls: () => patchCalls,
    getLayoutCallCount: () => layoutCallCount,
  }
}

async function captureVisual(page: Page, name: string, dark = false) {
  const dir = process.env.FC_VISUAL_DIR
  if (!dir) return
  fs.mkdirSync(dir, { recursive: true })
  await page.evaluate((isDark) => {
    document.documentElement.classList.toggle("dark", isDark)
  }, dark)
  await page.waitForTimeout(160)
  await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: false })
}

test.describe("Mirror Free Canvas (canvas) E2E", () => {
  test("places Canvas first in Mirror, supports project grouping, inline nesting, lineage, search, roaming drill-down, and multi-parent used_by", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    })
    const page = await context.newPage()
    const consoleErrors: string[] = []
    page.on("pageerror", (err) => consoleErrors.push(err.message))
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text())
    })

    await setupFreeCanvasRoutes(page)

    // 1. Overview & sidebar ordering
    await page.goto("/mirror", { waitUntil: "networkidle" })
    const tree = page.getByRole("list", { name: "蓝图目录树" })
    await expect(tree).toBeVisible()

    // Canvas group appears FIRST before Flow Atlas
    const treeText = await tree.innerText()
    expect(treeText.indexOf("自由画布 · 业务探索")).toBeGreaterThan(-1)
    expect(treeText.indexOf("自由画布 · 业务探索")).toBeLessThan(treeText.indexOf("全景图谱 · Flow Atlas"))
    expect(treeText.indexOf("画布")).toBeLessThan(treeText.indexOf("架构"))

    // Multi-level project folder + root canvas entry visible in tree
    await expect(tree.locator("li > button", { hasText: "跨项目交易与风控全景" })).toBeVisible()
    await expect(tree.locator("li > button", { hasText: "电商交易项目" })).toBeVisible()
    await tree.locator("li > button", { hasText: "电商交易项目" }).click()
    await expect(tree.locator("li > button", { hasText: "下单结算域" })).toBeVisible()
    await tree.locator("li > button", { hasText: "下单结算域" }).click()
    await expect(tree.locator("li > button", { hasText: "支付清算核心" })).toBeVisible()

    // Overview leading Free Canvas section
    await expect(page.getByRole("heading", { name: "自由画布 · 业务探索" })).toBeVisible()
    await captureVisual(page, "overview-light", false)
    await captureVisual(page, "overview-dark", true)
    await page.evaluate(() => document.documentElement.classList.remove("dark"))

    // 2. Open root panorama canvas in Explore mode (all content blocks folded to slim title bars by default)
    await tree.locator("li > button", { hasText: "跨项目交易与风控全景" }).click()
    await expect(page).toHaveURL(/\/mirror\/item\/canvas-panorama/)
    const workbench = page.locator("[data-fc-workbench='1']")
    await expect(workbench).toBeVisible()

    // Sub-canvas and summary card start collapsed to slim horizontal bars; global note lives in top-right toolbar
    const paymentBar = workbench.locator("[data-fc-node='n-payment']")
    const orderBar = workbench.locator("[data-fc-node='n-order']")
    const riskBar = workbench.locator("[data-fc-node='n-risk']")
    await expect(paymentBar).toHaveAttribute("data-fc-variant", "bar")
    await expect(paymentBar).toHaveAttribute("data-fc-collapsed", "1")
    await expect(orderBar).toHaveAttribute("data-fc-collapsed", "1")
    await expect(workbench.locator("[data-fc-node='n-note']")).toHaveCount(0)
    await expect(workbench.locator("[data-fc-subcanvas-halo='n-payment']")).toHaveCount(0)

    // Slim mind-map pill & ref chip variants render compactly
    await expect(riskBar).toHaveAttribute("data-fc-variant", "pill")
    await expect(workbench.locator("[data-fc-node='n-wiki']")).toHaveAttribute("data-fc-variant", "pill")

    // Capture clean default-collapsed Explore view (zero detached notes floating on canvas)
    await captureVisual(page, "default-collapsed-light", false)
    await captureVisual(page, "default-collapsed-dark", true)
    await page.evaluate(() => document.documentElement.classList.remove("dark"))

    // 2a-0. Global sticky notes live in the top-right toolbar button -> click opens centered Notes Modal
    const globalNotesBtn = workbench.locator("[data-fc-global-notes-btn='1']")
    await expect(globalNotesBtn).toBeVisible()
    await expect(globalNotesBtn).toContainText("1")
    await globalNotesBtn.click()
    const notesDialog = page.locator("[data-fc-notes-dialog='1']")
    await expect(notesDialog).toBeVisible()
    await expect(notesDialog).toContainText("跨项目复用约定")
    await expect(notesDialog).toContainText("共享风控引擎在下单前与大额支付时各复用一次")
    await captureVisual(page, "global-notes-dialog-light", false)
    await page.keyboard.press("Escape")
    await expect(notesDialog).not.toBeVisible()

    // 2a-1. Logic block attached note icon (`n-risk` carries localNote) -> click opens block Notes Modal
    const riskNoteBtn = workbench.locator("[data-fc-note-btn='n-risk']")
    await expect(riskNoteBtn).toBeVisible()
    await riskNoteBtn.click()
    await expect(notesDialog).toBeVisible()
    await expect(notesDialog).toContainText("共享风控引擎")
    await expect(notesDialog).toContainText("毫秒级规则拦截")
    await page.keyboard.press("Escape")
    await expect(notesDialog).not.toBeVisible()

    // 2a-2. Unfold summary card in-place -> wide non-square card -> fold back
    await orderBar.getByRole("button", { name: "展开 订单接入中心" }).click()
    await expect(orderBar).toHaveAttribute("data-fc-collapsed", "0")
    await orderBar.getByRole("button", { name: "折叠 订单接入中心" }).click()
    await expect(orderBar).toHaveAttribute("data-fc-collapsed", "1")

    // 2a-3. Multi-branch downstream folding on `n-payment` (n-arch & n-wiki hide; shared `n-ent` AND edge `e3` stay intact!)
    const payBranchBtn = workbench.locator("[data-fc-branch-fold-btn='n-payment']")
    await expect(payBranchBtn).toBeVisible()
    await expect(payBranchBtn).toHaveAttribute("data-fc-branch-collapsed", "0")
    await payBranchBtn.click()
    await expect(payBranchBtn).toHaveAttribute("data-fc-branch-collapsed", "1")
    await expect(payBranchBtn).toHaveText("+2")
    await expect(workbench.locator("[data-fc-node='n-arch']")).toHaveCount(0)
    await expect(workbench.locator("[data-fc-node='n-wiki']")).toHaveCount(0)
    // Related visible block `n-ent` (also linked from `n-order`) AND its association edge `e3` from `n-payment` stay visible!
    await expect(workbench.locator("[data-fc-node='n-ent']")).toBeVisible()
    await expect(workbench.locator("[data-fc-edge='e3']")).toBeVisible()
    await expect(workbench.getByRole("button", { name: "展开分支（1）" })).toBeVisible()

    await captureVisual(page, "branch-folded-light", false)
    await captureVisual(page, "branch-folded-dark", true)
    await page.evaluate(() => document.documentElement.classList.remove("dark"))

    await payBranchBtn.click()
    await expect(payBranchBtn).toHaveAttribute("data-fc-branch-collapsed", "0")
    await expect(workbench.locator("[data-fc-node='n-arch']")).toBeVisible()
    await expect(workbench.locator("[data-fc-node='n-wiki']")).toBeVisible()

    // 2b. Expand sub-canvas inline on CURRENT canvas (ZERO route jump!)
    await paymentBar.getByRole("button", { name: "展开子画布 支付清算核心" }).click()
    await expect(page).toHaveURL(/\/mirror\/item\/canvas-panorama(?:\?|$)/)
    const halo = workbench.locator("[data-fc-subcanvas-halo='n-payment']")
    await expect(halo).toBeVisible()
    const inlineRouter = workbench.locator("[data-fc-node='n-payment::p-router']")
    const inlineLedger = workbench.locator("[data-fc-node='n-payment::p-ledger']")
    await expect(inlineRouter).toBeVisible()
    await expect(inlineLedger).toBeVisible()
    // Attached note `p-audit-note` does NOT float inside halo; appears as sticky-note icon on `p-risk`
    await expect(workbench.locator("[data-fc-node='n-payment::p-audit-note']")).toHaveCount(0)
    const inlineRiskNoteBtn = workbench.locator("[data-fc-note-btn='n-payment::p-risk']")
    await expect(inlineRiskNoteBtn).toBeVisible()
    await inlineRiskNoteBtn.click()
    await expect(notesDialog).toBeVisible()
    await expect(notesDialog).toContainText("清算对账边界")
    await page.keyboard.press("Escape")
    await expect(notesDialog).not.toBeVisible()

    // Right-side ref chip (`n-ent`) is cleanly pushed right of the expanded halo without overlap (after 180ms slide)
    await expect
      .poll(async () => {
        const hb = await halo.boundingBox()
        const eb = await workbench.locator("[data-fc-node='n-ent']").boundingBox()
        if (!hb || !eb) return -999
        return eb.x - (hb.x + hb.width)
      })
      .toBeGreaterThanOrEqual(-2)

    await captureVisual(page, "inline-expanded-light", false)
    await captureVisual(page, "inline-expanded-dark", true)
    await page.evaluate(() => document.documentElement.classList.remove("dark"))

    // 2b-2. Fold multi-branch downstream node INSIDE inline-expanded sub-canvas (`p-risk` -> p-ledger & p-guide-doc)
    const haloWidthBeforeFold = (await halo.boundingBox())!.width
    const inlineRiskBranchBtn = workbench.locator("[data-fc-branch-fold-btn='n-payment::p-risk']")
    await expect(inlineRiskBranchBtn).toBeVisible()
    await inlineRiskBranchBtn.click()
    await expect(inlineRiskBranchBtn).toHaveText("+2")
    await expect(inlineLedger).toHaveCount(0)
    await expect
      .poll(async () => {
        const hb = await halo.boundingBox()
        return hb ? haloWidthBeforeFold - hb.width : 0
      })
      .toBeGreaterThan(80)

    await captureVisual(page, "inline-branch-folded-light", false)
    await inlineRiskBranchBtn.click()
    await expect(inlineLedger).toBeVisible()

    // 2c. Click inline-expanded child -> compact bottom-right Quick Preview Card (non-blocking)
    await inlineRouter.click()
    const quickCard = page.getByLabel("节点简洁预览卡")
    await expect(quickCard).toBeVisible()
    await expect(quickCard).toContainText("支付渠道路由")
    await expect(quickCard).toContainText("按手续费与成功率加权选路")
    const quickBox = await quickCard.boundingBox()
    expect(quickBox).not.toBeNull()
    expect(quickBox!.width).toBeLessThanOrEqual(330)
    expect(quickBox!.height).toBeLessThanOrEqual(340)

    // Minimap shifts cleanly left of the quick card without overlapping
    await workbench.getByRole("button", { name: "切换鹰眼缩略图" }).click()
    const minimap = workbench.getByLabel("画布鹰眼缩略图")
    await expect(minimap).toBeVisible()
    const minimapBox = await minimap.boundingBox()
    expect(minimapBox).not.toBeNull()
    expect(minimapBox!.x + minimapBox!.width).toBeLessThanOrEqual(quickBox!.x + 2)
    await workbench.getByRole("button", { name: "切换鹰眼缩略图" }).click()

    await captureVisual(page, "inline-quick-card-light", false)
    await captureVisual(page, "inline-quick-card-dark", true)
    await page.evaluate(() => document.documentElement.classList.remove("dark"))

    // 2d. Click "查看详情" on quick card -> centered Detail Modal with full rules & pseudocode
    await quickCard.getByRole("button", { name: "查看详情" }).click()
    const detailDialog = page.locator("[data-fc-detail-dialog='1']")
    await expect(detailDialog).toBeVisible()
    await expect(detailDialog).toContainText("子画布节点详情")
    await expect(detailDialog).toContainText("按手续费与成功率加权选路")
    await expect(detailDialog).toContainText("渠道熔断自动切换")
    await expect(detailDialog).toContainText("argmax(candidates")

    await captureVisual(page, "inline-detail-dialog-light", false)
    await captureVisual(page, "inline-detail-dialog-dark", true)
    await page.evaluate(() => document.documentElement.classList.remove("dark"))

    await page.keyboard.press("Escape")
    await expect(detailDialog).not.toBeVisible()

    // Collapse inline sub-canvas cleanly via halo header button, bar chevron, QuickCard, and top HUD "全部折叠"
    // 1) Hover parent bar first (queues hover state update before click — catches React 19 async updater bug!)
    await paymentBar.hover()
    await paymentBar.getByRole("button", { name: "收起子画布 支付清算核心" }).click()
    await expect(halo).toHaveCount(0)
    await expect(paymentBar).toHaveAttribute("data-fc-collapsed", "1")

    // 2) Re-expand & collapse via halo header "收起 ×" button
    await paymentBar.getByRole("button", { name: "展开子画布 支付清算核心" }).click()
    await expect(halo).toBeVisible()
    await halo.getByRole("button", { name: "收起子画布 支付清算核心" }).click()
    await expect(halo).toHaveCount(0)
    await expect(paymentBar).toHaveAttribute("data-fc-collapsed", "1")

    // 3) Re-expand & collapse via top HUD "全部折叠" and verify leftmost node refits cleanly into view
    await paymentBar.getByRole("button", { name: "展开子画布 支付清算核心" }).click()
    await expect(halo).toBeVisible()
    await workbench.getByRole("button", { name: /全部折叠/ }).click()
    await expect(halo).toHaveCount(0)
    await expect
      .poll(async () => {
        const ob = await orderBar.boundingBox()
        return ob ? ob.x : -999
      })
      .toBeGreaterThan(0)

    // Lineage highlighting from Quick Card on shared risk node
    await workbench.locator("[data-fc-node='n-risk']").click()
    await expect(quickCard).toContainText("共享风控引擎")
    await quickCard.getByRole("button", { name: "链路追踪" }).click()
    await expect(workbench).toContainText("链路高亮（6 节点）")
    await workbench.getByRole("button", { name: "清除" }).click()
    await expect(workbench).not.toContainText("链路高亮")

    // Cross-nested `/` search finds nested child, auto-expands sub-canvas inline (no route jump), and opens Quick Card
    const searchInput = page.getByLabel("搜索画布节点与嵌套模块")
    await searchInput.click()
    await searchInput.fill("渠道路由")
    const listbox = page.getByRole("listbox", { name: "画布搜索结果" })
    await expect(listbox).toContainText("支付渠道路由")
    await expect(listbox).toContainText("嵌套于 支付清算核心")
    await listbox.getByRole("button", { name: /支付渠道路由/ }).click()
    await expect(page).toHaveURL(/\/mirror\/item\/canvas-panorama(?:\?|$)/)
    await expect(workbench.locator("[data-fc-subcanvas-halo='n-payment']")).toBeVisible()
    await expect(quickCard).toContainText("支付渠道路由")
    await expect(quickCard).toContainText("按手续费与成功率加权选路")

    // 3. Secondary standalone drill-down from Quick Card still supports roaming trail & multi-parent used_by
    await paymentBar.click()
    await quickCard.getByRole("button", { name: "独立打开" }).click()
    await expect(page).toHaveURL(/\/mirror\/item\/canvas-payment\?trail=canvas-panorama/)
    await expect(page.getByRole("navigation").getByRole("link", { name: "跨项目交易与风控全景" })).toBeVisible()

    // Drill down second hop via Quick Card to multi-parent shared risk module
    await workbench.locator("[data-fc-node='p-risk']").click()
    await page.getByLabel("节点简洁预览卡").getByRole("button", { name: "下钻" }).click()
    await expect(page).toHaveURL(/\/mirror\/item\/canvas-risk-shared\?trail=canvas-panorama%2Ccanvas-payment/)

    // Verify multi-parent `被引用` upstream switcher lists BOTH callers
    const usedByBtn = page.getByRole("button", { name: "被引用（2）" })
    await expect(usedByBtn).toBeVisible()
    await usedByBtn.click()
    await expect(page.getByRole("menuitem", { name: /跨项目交易与风控全景/ })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: /支付清算核心/ })).toBeVisible()

    await captureVisual(page, "drilldown-light", false)
    await captureVisual(page, "drilldown-dark", true)
    await page.evaluate(() => document.documentElement.classList.remove("dark"))
    await page.keyboard.press("Escape")

    // Return via dynamic roaming breadcrumb
    await page.getByRole("navigation").getByRole("link", { name: "跨项目交易与风控全景" }).click()
    await expect(page).toHaveURL(/\/mirror\/item\/canvas-panorama(?:\?|$)/)

    expect(consoleErrors).toEqual([])
    await context.close()
  })

  test("supports Edit mode toggling card/nested, adding notes, dragging, port-to-port connecting, auto-layout, and saving with expected_version", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    })
    const page = await context.newPage()
    const consoleErrors: string[] = []
    page.on("pageerror", (err) => consoleErrors.push(err.message))
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text())
    })

    const spy = await setupFreeCanvasRoutes(page)
    await page.goto("/mirror/item/canvas-panorama", { waitUntil: "networkidle" })

    const workbench = page.locator("[data-fc-workbench='1']")
    await expect(workbench).toBeVisible()

    // Expand a sub-canvas inline in Explore mode first, then switch into Edit mode (verifies zero child pollution)
    await workbench.locator("[data-fc-node='n-payment']").getByRole("button", { name: "展开子画布 支付清算核心" }).click()
    await expect(workbench.locator("[data-fc-subcanvas-halo='n-payment']")).toBeVisible()

    // Switch into Edit mode
    await workbench.getByRole("button", { name: "编辑", exact: true }).click()
    await expect(workbench.getByRole("button", { name: "引用", exact: true })).toBeVisible()
    await expect(workbench.getByRole("button", { name: "自动排布" })).toBeVisible()
    await expect(workbench.locator("[data-fc-subcanvas-halo='n-payment']")).toHaveCount(0)

    await captureVisual(page, "edit-light", false)
    await captureVisual(page, "edit-dark", true)
    await page.evaluate(() => document.documentElement.classList.remove("dark"))

    // 1. Toggle displayMode nested -> card -> nested
    const paymentNode = workbench.locator("[data-fc-node='n-payment']")
    await expect(paymentNode).toHaveAttribute("data-fc-display-mode", "nested")
    await paymentNode.getByRole("button", { name: "折叠为引用卡片" }).click()
    await expect(paymentNode).toHaveAttribute("data-fc-display-mode", "card")
    await paymentNode.getByRole("button", { name: "切换为原位嵌套容器" }).click()
    await expect(paymentNode).toHaveAttribute("data-fc-display-mode", "nested")

    // 2. Add a note node
    const beforeNodes = await workbench.locator("[data-fc-node]").count()
    await workbench.getByRole("button", { name: "便签" }).click()
    await expect(workbench.locator("[data-fc-node]")).toHaveCount(beforeNodes + 1)

    // 3. Port-to-port drag connect from n-order:bottom -> n-note:left
    const beforeEdges = await workbench.locator("[data-fc-edge]").count()
    const srcPort = workbench.locator("[data-fc-port='n-order:bottom']")
    const dstPort = workbench.locator("[data-fc-port='n-note:left']")
    await workbench.locator("[data-fc-node='n-order']").hover()
    const srcBox = await srcPort.boundingBox()
    const dstBox = await dstPort.boundingBox()
    expect(srcBox).not.toBeNull()
    expect(dstBox).not.toBeNull()
    await page.mouse.move(srcBox!.x + srcBox!.width / 2, srcBox!.y + srcBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(dstBox!.x + dstBox!.width / 2, dstBox!.y + dstBox!.height / 2, { steps: 6 })
    await page.mouse.up()
    await expect(workbench.locator("[data-fc-edge]")).toHaveCount(beforeEdges + 1)
    const editQuickCard = page.getByLabel("节点简洁预览卡")
    await expect(editQuickCard).toBeVisible()
    await editQuickCard.getByRole("button", { name: "编辑详情" }).click()
    const editDialog = page.locator("[data-fc-detail-dialog='1']")
    await expect(editDialog).toContainText("连线业务契约")
    await page.keyboard.press("Escape")
    await expect(editDialog).not.toBeVisible()

    // 4. Call server auto-layout
    await workbench.getByRole("button", { name: "自动排布" }).click()
    await expect.poll(() => spy.getLayoutCallCount()).toBe(1)

    // 5. Save and verify expected_version sent
    await workbench.getByRole("button", { name: "保存修改" }).click()
    await expect.poll(() => spy.getPatchCalls().length).toBe(1)
    const saved = spy.getPatchCalls()[0]!
    expect(saved.id).toBe("canvas-panorama")
    expect(saved.body.expected_version).toBe(1)
    const savedCanvas = (saved.body.payload as { canvas: { nodes: unknown[]; edges: unknown[] } }).canvas
    expect(savedCanvas.nodes.length).toBe(beforeNodes + 1)
    expect(savedCanvas.edges.length).toBe(beforeEdges + 1)

    expect(consoleErrors).toEqual([])
    await context.close()
  })
})
